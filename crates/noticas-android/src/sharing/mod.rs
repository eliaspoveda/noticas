mod actions;
mod handover;
mod hydrate;
mod invites;
mod offers;
mod rotation;

#[cfg(test)]
mod chrono_tests;
#[cfg(test)]
mod wave3_tests;

use crate::http::{HttpError, SupabaseClient};
use crate::{ok_board_response, sync_workspace_row, AccountState, LocalStore};
use noticas_core::crypto::trusted_stamp;
use noticas_core::model::{is_shared_list, Category, Item, List, TrashEntry, Workspace};
use noticas_core::reminders::now_unix_ms;
use noticas_core::seeded::{is_starter_image, random_uuid};
use noticas_remote::{
    open_account_key_bundle_from_session, open_member_category_grant, open_member_list_grant,
    CategoryGrantOpen, ListGrantOpen, MemberIdentity, SharedPin,
};
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;
use zeroize::Zeroizing;

pub use actions::execute_share_action;
pub use hydrate::hydrate_and_sync_shared;
pub(crate) use hydrate::hydrate_and_sync_shared_with_confirmed;
pub(crate) use noticas_remote::timestamp_ms;
pub use noticas_remote::{format_share_http_error, AccountKeyBundle};
pub(crate) use rotation::owner_upkeep;

#[cfg(test)]
use hydrate::pick_promoted_category_list_id;
#[cfg(test)]
use noticas_core::model::is_shared_category;
#[cfg(test)]
use rotation::{rotate_shared_category_key, rotate_shared_list_key};
#[cfg(test)]
use serde_json::json;

pub(super) const MAX_LISTS_PER_CATEGORY: usize = 30;
pub(super) const MAX_CATEGORIES: usize = 25;
pub(super) use noticas_remote::MAX_CAS_RETRIES;
// How long a change of key that didn't go through waits before a sync tries it again (shared-lists.js ROTATE_AGAIN).
pub(super) const ROTATE_AGAIN_MS: i64 = 10_000;

#[derive(Clone, Copy)]
pub struct ShareSession<'a> {
    pub dir: &'a Path,
    pub acc: &'a AccountState,
    pub ws_key: &'a [u8; 32],
    pub client: &'a SupabaseClient,
    pub token: &'a str,
}

#[derive(Clone, Copy)]
pub(super) struct ShareCtx<'a> {
    pub dir: &'a Path,
    pub acc: &'a AccountState,
    pub ws_key: &'a [u8; 32],
    pub keys: &'a AccountKeyBundle,
    pub client: &'a SupabaseClient,
    pub token: &'a str,
    pub now: i64,
}

#[derive(Clone, Copy)]
pub(super) struct RemoteCtx<'a> {
    pub acc: &'a AccountState,
    pub keys: &'a AccountKeyBundle,
    pub client: &'a SupabaseClient,
    pub token: &'a str,
    pub now: i64,
}

impl<'a> ShareCtx<'a> {
    pub(super) fn session(&self) -> ShareSession<'a> {
        ShareSession {
            dir: self.dir,
            acc: self.acc,
            ws_key: self.ws_key,
            client: self.client,
            token: self.token,
        }
    }

    pub(super) fn remote(&self) -> RemoteCtx<'a> {
        RemoteCtx {
            acc: self.acc,
            keys: self.keys,
            client: self.client,
            token: self.token,
            now: self.now,
        }
    }

    pub(super) fn member_identity(&self) -> MemberIdentity<'a> {
        MemberIdentity {
            user_id: &self.acc.id,
            public_key: &self.keys.public_key,
            private_key: &self.keys.private_key,
        }
    }
}

impl<'a> RemoteCtx<'a> {
    pub(super) fn member_identity(&self) -> MemberIdentity<'a> {
        MemberIdentity {
            user_id: &self.acc.id,
            public_key: &self.keys.public_key,
            private_key: &self.keys.private_key,
        }
    }
}

pub fn open_account_key_bundle(
    acc: &AccountState,
    ws_key: &[u8; 32],
) -> Result<AccountKeyBundle, String> {
    open_account_key_bundle_from_session(&acc.session, ws_key)
}

/// What the board says when a shared list goes from it (the web's sharedListNotice), taken by the next board
/// response as its `notices`.
/// Each is `{ "message", "copies" }`: `copies` when a recovery copy was kept, for the toast's Show.
pub(crate) fn push_notice(n: Value) {
    crate::runtime::runtime().push_notice(n);
}

pub(crate) fn take_gone_notices() -> Vec<Value> {
    crate::runtime::runtime().take_gone_notices()
}

/// The web's words for a shared list that went from the board, from the server's note of why.
/// `kept` says this device's unsent changes to a list of this account's own were kept as a recovery copy.
pub(super) fn gone_message(
    name: &str,
    own: bool,
    reason: &str,
    taker: &str,
    kept: bool,
) -> Option<String> {
    const KEPT: &str = " A copy with the changes this device had not sent is in Recovery copies.";
    if own {
        // A list this account owns goes from its board when someone took it over, or another of its devices
        // deleted it or took it back, which needs no word unless changes of this device's were kept.
        if reason == "handed_over" {
            return Some(format!(
                "{} took over “{name}”, so it is no longer on your board.{}",
                if taker.is_empty() { "Someone" } else { taker },
                if kept { KEPT } else { "" }
            ));
        }
        return kept.then(|| format!("You no longer have access to “{name}”.{KEPT}"));
    }
    Some(match reason {
        "list_deleted" => format!("“{name}” was deleted by the person who shared it."),
        "removed" => format!("“{name}” is no longer shared with you."),
        "owner_deleted" => {
            format!("“{name}” is gone, because the person who shared it deleted their account.")
        }
        _ => format!("You no longer have access to “{name}”."),
    })
}

pub type LocalCategorySnapshot = (String, Option<String>, Vec<String>, Vec<List>);

pub struct LocalSharedSnapshot {
    pub lists: HashMap<String, (List, Vec<TrashEntry>)>,
    pub categories: HashMap<String, LocalCategorySnapshot>,
}

pub fn capture_local_shared_snapshot(ws: &Workspace) -> LocalSharedSnapshot {
    let mut lists = HashMap::new();
    for cat in &ws.categories {
        for list in &cat.lists {
            if let Some(ref sid) = list.shared_id {
                // As saved in the shared list itself (model.js sharedListContent): without the board's own fields,
                // and a reminder is the person's own, also on a task they deleted.
                let trash: Vec<TrashEntry> = ws
                    .trash
                    .iter()
                    .filter(|e| e.shared.as_deref() == Some(sid.as_str()))
                    .map(|e| {
                        let mut e = e.clone();
                        e.category_id = None;
                        e.list_id = None;
                        e.shared = None;
                        if let Some(o) = e.entity.as_object_mut() {
                            o.remove("reminder");
                        }
                        if let Some(ch) = e.children.as_mut() {
                            for c in ch {
                                c.reminder = None;
                            }
                        }
                        e
                    })
                    .collect();
                lists.insert(sid.clone(), (list.clone(), trash));
            }
        }
    }
    let mut categories = HashMap::new();
    for cat in &ws.categories {
        if let Some(ref sc_id) = cat.shared_category_id {
            let order: Vec<String> = cat
                .lists
                .iter()
                .filter_map(|l| l.shared_id.clone())
                .collect();
            let new_own: Vec<List> = cat
                .lists
                .iter()
                .filter(|l| !is_shared_list(l))
                .cloned()
                .collect();
            categories.insert(
                sc_id.clone(),
                (cat.name.clone(), cat.icon.clone(), order, new_own),
            );
        }
    }
    LocalSharedSnapshot { lists, categories }
}

pub(super) fn own_reminders_map(tasks: &[Item]) -> Option<Map<String, Value>> {
    let mut map = Map::new();
    for t in tasks {
        if t.done {
            continue;
        }
        if let Some(ref rem) = t.reminder {
            let mut ro = Map::new();
            ro.insert("date".to_string(), Value::String(rem.date.clone()));
            if let Some(ref tm) = rem.time {
                if !tm.is_empty() {
                    ro.insert("time".to_string(), Value::String(tm.clone()));
                }
            }
            map.insert(t.id.clone(), Value::Object(ro));
        }
    }
    if map.is_empty() {
        None
    } else {
        Some(map)
    }
}

pub(super) fn strip_at_and_apply_reminders(
    tasks: &[Item],
    reminders: Option<&Map<String, Value>>,
    taken_ids: &HashSet<String>,
) -> Vec<Item> {
    let needs_rename = tasks.iter().any(|t| taken_ids.contains(&t.id));
    let id_map: HashMap<String, String> = tasks
        .iter()
        .map(|t| {
            let nid = if needs_rename {
                random_uuid()
            } else {
                t.id.clone()
            };
            (t.id.clone(), nid)
        })
        .collect();
    tasks
        .iter()
        .map(|t| {
            let mut copy = t.clone();
            copy.at = None;
            copy.id = id_map.get(&t.id).cloned().unwrap_or_else(|| t.id.clone());
            copy.parent_id = t
                .parent_id
                .as_ref()
                .and_then(|pid| id_map.get(pid).cloned());
            if !copy.done {
                if let Some(rems) = reminders {
                    if let Some(rv) = rems.get(&t.id) {
                        if let Ok(r) = serde_json::from_value(rv.clone()) {
                            copy.reminder = Some(r);
                        }
                    }
                }
            }
            copy
        })
        .collect()
}

pub(super) fn collect_workspace_ids_except(
    ws: &Workspace,
    except_list_id: &str,
    except_shared_id: &str,
) -> HashSet<String> {
    let mut taken = HashSet::new();
    for cat in &ws.categories {
        taken.insert(cat.id.clone());
        for list in &cat.lists {
            if list.id != except_list_id {
                taken.insert(list.id.clone());
                for t in &list.tasks {
                    taken.insert(t.id.clone());
                }
            }
        }
    }
    for entry in &ws.trash {
        if entry.shared.as_deref() == Some(except_shared_id) {
            continue;
        }
        if let Some(id) = entry.entity.get("id").and_then(|v| v.as_str()) {
            taken.insert(id.to_string());
        }
        if let Some(ref ch) = entry.children {
            for c in ch {
                taken.insert(c.id.clone());
            }
        }
    }
    taken
}

pub(super) fn format_sync_row_error(e: &crate::SyncRowError) -> String {
    match e {
        crate::SyncRowError::Offline => "Check your connection and try again.".to_string(),
        crate::SyncRowError::ServerDown => {
            "Noticas could not be reached. Try again in a moment.".to_string()
        }
        crate::SyncRowError::Unauthorized => "Session expired. Sign in again.".to_string(),
        crate::SyncRowError::Conflict(_) => {
            "Resolve workspace sync conflicts before removing this shared item.".to_string()
        }
        crate::SyncRowError::Fatal(msg) => msg.clone(),
    }
}

pub(super) fn copy_task_images(
    dir: &Path,
    client: &SupabaseClient,
    token: &str,
    tasks: &[Item],
    from_folder: &str,
    to_folder: &str,
    queue_on_quota: bool,
) -> Result<(), String> {
    for task in tasks {
        let Some(ref imgs) = task.images else {
            continue;
        };
        for img in imgs {
            if is_starter_image(img) {
                continue;
            }
            let local_path = dir.join("images").join(format!("{}.bin", img.id));
            let bytes = match fs::read(&local_path) {
                Ok(b) => b,
                Err(_) => match client.download_image(token, from_folder, &img.id) {
                    Ok(Some(b)) => {
                        crate::write_atomic(&local_path, &b)?;
                        b
                    }
                    Ok(None) => continue,
                    Err(e) => return Err(format_share_http_error(&e)),
                },
            };
            match client.upload_image(token, to_folder, &img.id, &bytes) {
                Ok(()) => {}
                Err(HttpError::Status { status, ref body })
                    if queue_on_quota
                        && (status == 403 || body.to_lowercase().contains("row-level security")) =>
                {
                    // Downloaded bytes are already persisted at `local_path`; queue for personal upload retry.
                    crate::images::enqueue_owed(dir, &img.id, "")?;
                }
                Err(e) => return Err(format_share_http_error(&e)),
            }
        }
    }
    Ok(())
}

pub(super) fn empty_image_folder(client: &SupabaseClient, token: &str, folder: &str) {
    if let Ok(names) = client.list_images(token, folder) {
        if !names.is_empty() {
            let paths: Vec<String> = names.into_iter().map(|n| format!("{folder}/{n}")).collect();
            let _ = client.remove_images(token, &paths);
        }
    }
}

pub(super) fn find_list_by_shared_id_mut<'a>(
    ws: &'a mut Workspace,
    sid: &str,
) -> Option<&'a mut List> {
    for cat in &mut ws.categories {
        for list in &mut cat.lists {
            if list.shared_id.as_deref() == Some(sid) {
                return Some(list);
            }
        }
    }
    None
}

pub(super) fn find_list_by_shared_id<'a>(ws: &'a Workspace, sid: &str) -> Option<&'a List> {
    for cat in &ws.categories {
        for list in &cat.lists {
            if list.shared_id.as_deref() == Some(sid) {
                return Some(list);
            }
        }
    }
    None
}

pub(super) fn find_cat_by_shared_id_mut<'a>(
    ws: &'a mut Workspace,
    sc_id: &str,
) -> Option<&'a mut Category> {
    ws.categories
        .iter_mut()
        .find(|c| c.shared_category_id.as_deref() == Some(sc_id))
}

pub(super) fn find_cat_by_shared_id<'a>(ws: &'a Workspace, sc_id: &str) -> Option<&'a Category> {
    ws.categories
        .iter()
        .find(|c| c.shared_category_id.as_deref() == Some(sc_id))
}

pub(super) fn list_pin(list: &List) -> Option<SharedPin> {
    list.shared.as_ref().and_then(SharedPin::from_value)
}

pub(super) fn cat_pin(cat: &Category) -> Option<SharedPin> {
    cat.shared_category.as_ref().and_then(SharedPin::from_value)
}

pub(super) fn open_my_list_grant(
    ctx: &RemoteCtx<'_>,
    sid: &str,
    pin: &SharedPin,
    expected_epoch: i64,
) -> Option<(Zeroizing<[u8; 32]>, i64, String)> {
    open_member_list_grant(
        ctx.client,
        ctx.token,
        &ctx.member_identity(),
        &ListGrantOpen {
            list_id: sid,
            pin,
            fallback_epoch: expected_epoch,
        },
        true,
    )
}

pub(super) fn open_category_grant_for_acc(
    ctx: &RemoteCtx<'_>,
    grant: &CategoryGrantOpen<'_>,
) -> Option<(Zeroizing<[u8; 32]>, i64)> {
    open_member_category_grant(ctx.client, ctx.token, &ctx.member_identity(), grant, false)
        .map(|(k, e, _)| (k, e))
}

pub(super) fn sync_and_return_board(
    session: &ShareSession<'_>,
    store: &mut LocalStore,
    extra: &[(&str, Value)],
) -> String {
    let snap = capture_local_shared_snapshot(&store.workspace);
    sync_and_return_board_from(session, store, snap, extra)
}

/// As sync_and_return_board, with the shared lists as they were before the workspace was last uploaded. Uploading
/// it leaves shared lists without their tasks in the store, so a snapshot taken after that would read as every task
/// of every other shared list deleted, and push those lists empty.
pub(super) fn sync_and_return_board_from(
    session: &ShareSession<'_>,
    store: &mut LocalStore,
    snap: LocalSharedSnapshot,
    extra: &[(&str, Value)],
) -> String {
    let now = trusted_stamp(now_unix_ms());
    let _ = sync_workspace_row(
        session.acc,
        session.ws_key,
        session.client,
        session.token,
        store,
        now,
    );
    let dirty = hydrate_and_sync_shared(session, store, &snap, now);
    if dirty {
        store.pending = true;
        let _ = sync_workspace_row(
            session.acc,
            session.ws_key,
            session.client,
            session.token,
            store,
            now,
        );
    }
    let _ = crate::commit_store(session.dir, store);
    let base = ok_board_response(session.dir, store, Some(session.acc), "synced");
    if extra.is_empty() {
        return base;
    }
    if let Ok(mut val) = serde_json::from_str::<Value>(&base) {
        if let Some(obj) = val.as_object_mut() {
            for (k, v) in extra {
                obj.insert((*k).to_string(), v.clone());
            }
        }
        return val.to_string();
    }
    base
}
