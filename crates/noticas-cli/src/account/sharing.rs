use super::AccountMeta;
use crate::files::{save_rolling_backup, FileRecordStore};
use crate::format::{short_ids, short_of, UNAVAILABLE_MSG};
use crate::supabase::SupabaseClient;
use noticas_core::backup::serialize_backup;
use noticas_core::crypto::{open_account_private_key, trusted_stamp};
use noticas_core::model::{
    assert_workspace_limits, in_shared_category, is_shared_category, is_shared_list,
    put_in_their_places, stamp_version, validate_state, Category, Item, List, TrashEntry, Workspace,
    LISTS_PER_CATEGORY_LIMIT,
};
use noticas_core::reminders::now_unix_ms;
use noticas_core::seeded::random_uuid;
use noticas_core::shared_crypto::{export_list_key, import_list_key};
use noticas_core::shared_list::{merge_shared_list, read_shared_list};
use noticas_remote::{
    cas_save_shared_list, decrypt_and_read_category_row, decrypt_and_read_list_row,
    is_not_allowed_error, open_category_grant_from_row, open_list_grant_from_row, CasSaveParams,
    CasSaveResult, CategoryGrantOpen, ListGrantOpen, MemberIdentity, SharedCategoryRow,
    SharedListRow, SharedPin,
};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use zeroize::Zeroizing;

pub(super) struct SyncContext<'a> {
    pub folder: &'a Path,
    pub account: &'a AccountMeta,
    pub client: &'a SupabaseClient,
    pub token: &'a str,
    pub session_user: &'a Value,
    pub workspace_key: &'a [u8; 32],
}

#[derive(Default)]
pub(super) struct HydratedSharedState {
    pub keys: HashMap<String, (Zeroizing<[u8; 32]>, i64)>,
    pub save_keys: HashMap<String, (Zeroizing<[u8; 32]>, i64)>,
    pub cat_list_keys: HashMap<String, HashMap<String, String>>,
    pub rows: HashMap<String, Value>,
    pub contents: HashMap<String, Value>,
    pub roles: HashMap<String, String>,
}

pub(super) struct SharedRecordMeta<'a> {
    pub revision: &'a str,
    pub generation: u64,
    pub epoch: i64,
    pub role: &'a Option<String>,
    pub key: &'a [u8; 32],
}

pub(super) struct OverflowRescue<'a> {
    pub sid: &'a str,
    pub short_lid: &'a str,
    pub cloud_content: &'a Value,
    pub overflow: &'a [Item],
    pub now: i64,
}

pub(super) struct SharedListSaveRequest<'a> {
    pub sid: &'a str,
    pub short_lid: &'a str,
    pub row_key: &'a [u8; 32],
    pub row_epoch: i64,
    pub save_key: &'a [u8; 32],
    pub save_epoch: i64,
    pub cat_list_keys: Option<&'a HashMap<String, String>>,
    pub floor: i64,
    pub expected_rev: &'a str,
    pub expected_gen: u64,
    pub base_for_merge: Option<&'a Value>,
    pub to_upload: &'a Value,
    pub orig_pending: &'a Value,
    pub now: i64,
}

pub(super) enum SharedSaveOutcome {
    Saved {
        content: Value,
        revision: String,
        generation: u64,
        epoch: i64,
        key: Zeroizing<[u8; 32]>,
        overflow: Vec<Item>,
        clashes: usize,
        retried: bool,
    },
    PendingKept {
        message: String,
    },
    Refused42501,
    LostAdoptCloud {
        cloud: Value,
        revision: String,
        generation: u64,
        epoch: i64,
        key: Zeroizing<[u8; 32]>,
        overflow: Vec<Item>,
        backup_path: String,
    },
}

fn backup_list_as_not_uploaded(
    folder: &Path,
    short_lid: &str,
    name: &str,
    mut items: Vec<Item>,
    now: i64,
) -> String {
    let ids: HashSet<String> = items.iter().map(|i| i.id.clone()).collect();
    for item in &mut items {
        item.at = None;
        if let Some(ref pid) = item.parent_id {
            if !ids.contains(pid) {
                item.parent_id = None;
            }
        }
    }
    let list_name = if name.trim().is_empty() {
        "Shared list".to_string()
    } else {
        name.chars().take(40).collect()
    };
    let mut ws = Workspace {
        version: 1,
        selected_id: None,
        haptics: false,
        categories: vec![Category {
            id: random_uuid(),
            name: list_name.clone(),
            icon: None,
            shared_category_id: None,
            shared_category: None,
            sharing: None,
            lists: vec![List {
                id: random_uuid(),
                name: list_name,
                sort_order: None,
                tasks: items,
                shared_id: None,
                shared: None,
                reminders: None,
                sharing: None,
                unavailable: None,
                ..Default::default()
            }],
            ..Default::default()
        }],
        trash: Vec::new(),
        ..Default::default()
    };
    noticas_core::model::stamp_version(&mut ws);
    let raw = serialize_backup(&ws).unwrap_or_default();
    let clean_id: String = short_lid
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(16)
        .collect();
    let suffix = if clean_id.is_empty() {
        "not-uploaded".to_string()
    } else {
        format!("list-{clean_id}-not-uploaded")
    };
    save_rolling_backup(folder, Some(&suffix), &raw, now)
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default()
}

fn backup_shared_value_as_not_uploaded(
    folder: &Path,
    short_lid: &str,
    content: &Value,
    now: i64,
) -> String {
    let name = content
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or(short_lid);
    let mut tasks: Vec<Item> = content
        .get("tasks")
        .cloned()
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default();
    // TEMPORARY: contents saved when a list was for tasks or for notes (convert_workspace_notes_lists).
    if content.get("kind").and_then(|v| v.as_str()) == Some("notes") {
        for item in &mut tasks {
            noticas_core::model::mark_note(item);
        }
    }
    backup_list_as_not_uploaded(folder, short_lid, name, tasks, now)
}

pub(super) fn rescue_shared_overflow(
    folder: &Path,
    rescue: &OverflowRescue<'_>,
    board: &mut Workspace,
    notices: &mut Vec<String>,
) -> bool {
    if rescue.overflow.is_empty() {
        return false;
    }
    let mut clean_items: Vec<Item> = rescue.overflow.to_vec();
    let ids: HashSet<String> = clean_items.iter().map(|i| i.id.clone()).collect();
    let mut ptr_name = None;
    let mut ptr_reminders = None;
    let mut ptr_loc = None;
    for (ci, cat) in board.categories.iter().enumerate() {
        if let Some(li) = cat
            .lists
            .iter()
            .position(|l| l.shared_id.as_deref() == Some(rescue.sid))
        {
            ptr_name = Some(cat.lists[li].name.clone());
            ptr_reminders = cat.lists[li].reminders.clone();
            ptr_loc = Some((ci, li));
            break;
        }
    }
    for item in &mut clean_items {
        item.at = None;
        if let Some(ref pid) = item.parent_id {
            if !ids.contains(pid) {
                item.parent_id = None;
            }
        }
        if item.reminder.is_none() {
            if let Some(ref rems) = ptr_reminders {
                if let Some(rval) = rems.get(&item.id) {
                    if let Ok(r) = serde_json::from_value(rval.clone()) {
                        item.reminder = Some(r);
                    }
                }
            }
        }
    }
    noticas_core::model::fit_items(&mut clean_items, rescue.now);
    let list_name = ptr_name
        .filter(|n| !n.trim().is_empty())
        .or_else(|| {
            rescue
                .cloud_content
                .get("name")
                .and_then(|v| v.as_str())
                .map(str::to_string)
        })
        .filter(|n| !n.trim().is_empty())
        .unwrap_or_else(|| "Shared list".to_string());
    let count = clean_items.len();
    let beside = List {
        id: random_uuid(),
        name: list_name.clone(),
        sort_order: None,
        tasks: clean_items.clone(),
        shared_id: None,
        shared: None,
        reminders: None,
        sharing: None,
        unavailable: None,
        ..Default::default()
    };

    let snapshot = board.clone();
    if let Some((ci, li)) = ptr_loc {
        if let Some(cloud_tasks_val) = rescue.cloud_content.get("tasks") {
            if let Ok(mut cloud_tasks) =
                serde_json::from_value::<Vec<Item>>(cloud_tasks_val.clone())
            {
                if let Some(ref rems) = ptr_reminders {
                    for t in &mut cloud_tasks {
                        if let Some(rval) = rems.get(&t.id) {
                            if let Ok(r) = serde_json::from_value(rval.clone()) {
                                t.reminder = Some(r);
                            }
                        }
                    }
                }
                board.categories[ci].lists[li].tasks = cloud_tasks;
            }
        }
    }
    let clean_snapshot = board.clone();
    let mut placed = false;
    if let Some((ci, li)) = ptr_loc {
        if !is_shared_category(&board.categories[ci])
            && board.categories[ci].lists.len() < LISTS_PER_CATEGORY_LIMIT
        {
            board.categories[ci].lists.insert(li + 1, beside.clone());
            if assert_workspace_limits(board).is_ok() && validate_state(board) {
                placed = true;
            } else {
                *board = clean_snapshot.clone();
            }
        }
    }
    if !placed {
        for ci in 0..board.categories.len() {
            if !is_shared_category(&board.categories[ci])
                && board.categories[ci].lists.len() < LISTS_PER_CATEGORY_LIMIT
            {
                board.categories[ci].lists.push(beside.clone());
                if assert_workspace_limits(board).is_ok() && validate_state(board) {
                    placed = true;
                    break;
                }
                *board = clean_snapshot.clone();
            }
        }
    }
    if !placed {
        *board = snapshot;
    }
    if placed {
        notices.push(format!(
            "The shared list {} did not have room for {count} added item(s), so they were put in a personal list named “{list_name}” instead.",
            rescue.short_lid
        ));
        true
    } else {
        let path = backup_list_as_not_uploaded(
            folder,
            rescue.short_lid,
            &list_name,
            clean_items,
            rescue.now,
        );
        notices.push(format!(
            "The shared list {} did not have room for {count} added item(s) and the workspace could not add another list, so they were saved in {path}.",
            rescue.short_lid
        ));
        false
    }
}

pub(super) fn put_clean_shared_record(
    store: &FileRecordStore,
    sid: &str,
    content: &Value,
    meta: &SharedRecordMeta<'_>,
) {
    let prev_stamp = store.get(sid).map(|e| e.stamp);
    let _ = store.put(
        sid,
        json!({
            "content": content,
            "revision": meta.revision,
            "generation": meta.generation,
            "epoch": meta.epoch,
            "role": meta.role,
            "key": export_list_key(meta.key),
        }),
        prev_stamp.as_deref(),
    );
}

pub(super) fn put_pending_shared_record(
    store: &FileRecordStore,
    sid: &str,
    prev_content: &Value,
    pending: &Value,
    meta: &SharedRecordMeta<'_>,
) {
    let prev_stamp = store.get(sid).map(|e| e.stamp);
    let _ = store.put(
        sid,
        json!({
            "content": prev_content,
            "base": prev_content,
            "pending": pending,
            "revision": meta.revision,
            "generation": meta.generation,
            "epoch": meta.epoch,
            "role": meta.role,
            "key": export_list_key(meta.key),
        }),
        prev_stamp.as_deref(),
    );
}

pub(super) fn save_shared_list_with_retry(
    client: &SupabaseClient,
    token: &str,
    folder: &Path,
    req: &SharedListSaveRequest<'_>,
) -> SharedSaveOutcome {
    let waiting_note = format!(
        "The change to the shared list {} is saved on this computer and uploads with the next command.",
        req.short_lid
    );
    let retry_later_note = format!(
        "The change to the shared list {} is saved on this computer, but the server did not take it now. It is tried again with the next command.",
        req.short_lid
    );

    let new_rev = random_uuid();
    let Ok(cas_res) = cas_save_shared_list(
        client,
        token,
        &CasSaveParams {
            id: req.sid,
            expected_revision: req.expected_rev,
            new_revision: &new_rev,
            save_epoch: req.save_epoch,
            next_generation: req.expected_gen + 1,
            save_key: req.save_key,
            content: req.to_upload,
        },
    ) else {
        return SharedSaveOutcome::PendingKept {
            message: retry_later_note,
        };
    };
    match cas_res {
        Ok(CasSaveResult::Saved) => SharedSaveOutcome::Saved {
            content: req.to_upload.clone(),
            revision: new_rev,
            generation: req.expected_gen + 1,
            epoch: req.save_epoch,
            key: Zeroizing::new(*req.save_key),
            overflow: Vec::new(),
            clashes: 0,
            retried: false,
        },
        Ok(CasSaveResult::Conflict(crow_val)) => {
            let Some(crow) = SharedListRow::from_value(&crow_val) else {
                return SharedSaveOutcome::PendingKept {
                    message: retry_later_note,
                };
            };
            let cep = crow.epoch.unwrap_or(req.row_epoch);
            let ck: Option<Zeroizing<[u8; 32]>> = if cep == req.save_epoch {
                Some(Zeroizing::new(*req.save_key))
            } else if cep == req.row_epoch {
                Some(Zeroizing::new(*req.row_key))
            } else {
                req.cat_list_keys
                    .and_then(|km| km.get(&cep.to_string()))
                    .and_then(|ks| import_list_key(ks))
            };
            let Some(ref ck) = ck else {
                return SharedSaveOutcome::PendingKept {
                    message: retry_later_note,
                };
            };
            let Some(dec) =
                decrypt_and_read_list_row(ck, req.sid, &crow, req.row_epoch, req.floor, req.now)
            else {
                return SharedSaveOutcome::PendingKept {
                    message: retry_later_note,
                };
            };
            let crev = dec.revision;
            let cgen = crow
                .generation
                .map(|g| g.max(dec.generation))
                .unwrap_or_else(|| dec.generation.max(req.expected_gen + 1));
            let clean_cloud = dec.content;
            let merged = merge_shared_list(req.base_for_merge, req.orig_pending, &clean_cloud, req.now);
            let clashes = merged.clashes.len();
            let Some(mc) = merged.content else {
                let backup_path = backup_shared_value_as_not_uploaded(
                    folder,
                    req.short_lid,
                    req.orig_pending,
                    req.now,
                );
                return SharedSaveOutcome::LostAdoptCloud {
                    cloud: clean_cloud,
                    revision: crev,
                    generation: cgen,
                    epoch: cep,
                    key: ck.clone(),
                    overflow: merged.overflow,
                    backup_path,
                };
            };
            if mc == clean_cloud && req.save_epoch <= cep {
                return SharedSaveOutcome::Saved {
                    content: clean_cloud,
                    revision: crev,
                    generation: cgen,
                    epoch: cep,
                    key: ck.clone(),
                    overflow: merged.overflow,
                    clashes,
                    retried: true,
                };
            }
            let rrev = random_uuid();
            let Ok(retry_res) = cas_save_shared_list(
                client,
                token,
                &CasSaveParams {
                    id: req.sid,
                    expected_revision: &crev,
                    new_revision: &rrev,
                    save_epoch: req.save_epoch,
                    next_generation: cgen + 1,
                    save_key: req.save_key,
                    content: &mc,
                },
            ) else {
                return SharedSaveOutcome::PendingKept {
                    message: retry_later_note,
                };
            };
            match retry_res {
                Ok(CasSaveResult::Saved) => SharedSaveOutcome::Saved {
                    content: mc,
                    revision: rrev,
                    generation: cgen + 1,
                    epoch: req.save_epoch,
                    key: Zeroizing::new(*req.save_key),
                    overflow: merged.overflow,
                    clashes,
                    retried: true,
                },
                Ok(CasSaveResult::Conflict(_)) => SharedSaveOutcome::PendingKept {
                    message: waiting_note,
                },
                Err(ref e) if is_not_allowed_error(e) => SharedSaveOutcome::Refused42501,
                Err(e) => SharedSaveOutcome::PendingKept {
                    message: if e.is_unreachable() {
                        waiting_note
                    } else {
                        retry_later_note
                    },
                },
            }
        }
        Err(ref e) if is_not_allowed_error(e) => SharedSaveOutcome::Refused42501,
        Err(e) => SharedSaveOutcome::PendingKept {
            message: if e.is_unreachable() {
                waiting_note
            } else {
                retry_later_note
            },
        },
    }
}

#[derive(Default)]
struct SharedCategoryMeta {
    list_keys: HashMap<String, HashMap<String, String>>,
    epochs: HashMap<String, i64>,
    aside_lists: Vec<(String, List)>,
}

struct SharedListRef {
    board_list_id: String,
    sid: String,
    pin: SharedPin,
    in_cat: bool,
}

struct ListHydrationEnv<'a> {
    ctx: &'a SyncContext<'a>,
    store: &'a FileRecordStore,
    identity: Option<&'a MemberIdentity<'a>>,
    cat_list_keys: &'a HashMap<String, HashMap<String, String>>,
    cat_epochs: &'a HashMap<String, i64>,
    ids_snapshot: &'a HashMap<String, String>,
    synced: bool,
    now: i64,
}

struct ListHydrationState<'a> {
    workspace: &'a mut Workspace,
    out: &'a mut HydratedSharedState,
    notices: &'a mut Vec<String>,
    rescue_ws_changed: &'a mut bool,
    stuck_sids: &'a mut HashSet<String>,
}

struct CachedSharedList {
    record: Option<Value>,
    content: Option<Value>,
    role: Option<String>,
    key: Option<Zeroizing<[u8; 32]>>,
    epoch: i64,
    pending: Option<Value>,
}

struct PendingFlushContext<'a> {
    list_ref: &'a SharedListRef,
    short_lid: &'a str,
    lrow: &'a SharedListRow,
    lrow_val: &'a Value,
    row_key: &'a [u8; 32],
    row_epoch: i64,
    save_key: Zeroizing<[u8; 32]>,
    save_epoch: i64,
    cached: Option<&'a Value>,
    role: &'a Option<String>,
}

enum PendingPreMerge {
    Ready {
        to_upload: Value,
        pre_overflow: Vec<Item>,
    },
    Done,
}

enum PendingFlushOutcome {
    Done,
    RefusedReadCloud,
}

fn resolve_category_key(
    ctx: &SyncContext<'_>,
    identity: Option<&MemberIdentity<'_>>,
    sc_id: &str,
    pin: &SharedPin,
    epoch: i64,
    cached: Option<&Value>,
) -> Option<Zeroizing<[u8; 32]>> {
    let cached_epoch = cached.and_then(|r| r.get("epoch")).and_then(|v| v.as_i64());
    let cached_key = cached
        .and_then(|r| r.get("key"))
        .and_then(|v| v.as_str())
        .and_then(import_list_key);
    if cached_epoch == Some(epoch) {
        if let Some(k) = cached_key {
            return Some(k);
        }
    }
    if let Ok(mrows) =
        ctx.client
            .get_category_members(ctx.token, Some(sc_id), Some(&ctx.account.id))
    {
        if let Some(mrow) = mrows.into_iter().next() {
            if let Some(identity) = identity {
                if let Some((k, _, _)) = open_category_grant_from_row(
                    identity,
                    &CategoryGrantOpen {
                        category_id: sc_id,
                        owner_id: &pin.owner,
                        signing_key: &pin.signing_key,
                        floor: pin.epoch,
                        fallback_epoch: epoch,
                    },
                    &mrow,
                ) {
                    return Some(k);
                }
            }
        }
    }
    cached_key
}

fn fetch_shared_category_content(
    ctx: &SyncContext<'_>,
    store: &FileRecordStore,
    identity: Option<&MemberIdentity<'_>>,
    sc_id: &str,
    pin: &SharedPin,
    cached: Option<&Value>,
) -> Option<(i64, Value)> {
    let crow = ctx
        .client
        .get_shared_categories(ctx.token, Some(std::slice::from_ref(&sc_id.to_string())))
        .ok()?
        .into_iter()
        .next()?;
    let epoch = crow.epoch.unwrap_or(1);
    let ckey = resolve_category_key(ctx, identity, sc_id, pin, epoch, cached)?;
    let dec = decrypt_and_read_category_row(&ckey, sc_id, &crow, epoch, pin.epoch)?;

    let rec_name = format!("category.{sc_id}");
    let prev_stamp = store.get(&rec_name).map(|e| e.stamp);
    let _ = store.put(
        &rec_name,
        json!({
            "content": dec.content,
            "revision": dec.revision,
            "generation": dec.generation,
            "epoch": dec.epoch,
            "key": export_list_key(&ckey),
        }),
        prev_stamp.as_deref(),
    );
    Some((dec.epoch, dec.content))
}

fn reconcile_shared_category_lists(
    cat: &mut Category,
    sc_id: &str,
    pin: &SharedPin,
    cc: &Value,
    meta: &mut SharedCategoryMeta,
) {
    let Some(entries) = cc.get("lists").and_then(|v| v.as_array()) else {
        return;
    };
    let before: Vec<String> = cat.lists.iter().map(|l| l.id.clone()).collect();
    let mut existing: HashMap<String, List> = HashMap::new();
    let mut personal_unpromoted: Vec<List> = Vec::new();
    for l in cat.lists.drain(..) {
        if let Some(ref sid) = l.shared_id {
            existing.insert(sid.clone(), l);
        } else {
            personal_unpromoted.push(l);
        }
    }
    for entry in entries {
        let Some(lid) = entry.get("id").and_then(|v| v.as_str()) else {
            continue;
        };
        if let Some(keys_obj) = entry.get("keys").and_then(|v| v.as_object()) {
            let mut kmap = HashMap::new();
            for (ep, kv) in keys_obj {
                if let Some(ks) = kv.as_str() {
                    kmap.insert(ep.clone(), ks.to_string());
                }
            }
            meta.list_keys.insert(lid.to_string(), kmap);
        }
        let list_ptr = existing.remove(lid).unwrap_or_else(|| List {
            id: random_uuid(),
            name: "Shared list".to_string(),
            sort_order: None,
            tasks: Vec::new(),
            shared_id: Some(lid.to_string()),
            shared: Some(
                SharedPin {
                    owner: pin.owner.clone(),
                    signing_key: pin.signing_key.clone(),
                    epoch: 1,
                    members: None,
                    viewer: None,
                    category: Some(sc_id.to_string()),
                    handed_over: None,
                    extra: Default::default(),
                }
                .to_value(),
            ),
            reminders: None,
            sharing: None,
            unavailable: None,
            ..Default::default()
        });
        cat.lists.push(list_ptr);
    }
    let room = LISTS_PER_CATEGORY_LIMIT.saturating_sub(cat.lists.len());
    let mut overflow = if personal_unpromoted.len() > room {
        personal_unpromoted.split_off(room)
    } else {
        Vec::new()
    };
    put_in_their_places(&before, &mut cat.lists, personal_unpromoted);
    for extra in overflow.drain(..) {
        meta.aside_lists.push((cat.id.clone(), extra));
    }
}

fn hydrate_single_shared_category(
    ctx: &SyncContext<'_>,
    store: &FileRecordStore,
    identity: Option<&MemberIdentity<'_>>,
    cat: &mut Category,
    synced: bool,
    cat_heads: Option<&HashMap<String, SharedCategoryRow>>,
    meta: &mut SharedCategoryMeta,
) {
    let (Some(sc_id), Some(pin)) = (
        cat.shared_category_id.clone(),
        cat.shared_category.as_ref().and_then(SharedPin::from_value),
    ) else {
        return;
    };
    let rec_name = format!("category.{sc_id}");
    let cached = store.get(&rec_name).map(|e| e.record);
    let mut cat_content = cached.as_ref().and_then(|r| r.get("content")).cloned();
    let mut cat_epoch = cached
        .as_ref()
        .and_then(|r| r.get("epoch"))
        .and_then(|v| v.as_i64())
        .unwrap_or(pin.epoch);

    if synced {
        let should_fetch = match cat_heads {
            Some(heads) => match heads.get(&sc_id) {
                Some(head) => {
                    let head_rev = head.revision.as_deref().unwrap_or("");
                    let head_ep = head.epoch.unwrap_or(1);
                    let cached_rev = cached
                        .as_ref()
                        .and_then(|r| r.get("revision"))
                        .and_then(|v| v.as_str());
                    let cached_ep = cached
                        .as_ref()
                        .and_then(|r| r.get("epoch"))
                        .and_then(|v| v.as_i64());
                    let has_key = cached.as_ref().and_then(|r| r.get("key")).is_some();
                    let cache_hit = !head_rev.is_empty()
                        && cached_rev == Some(head_rev)
                        && cached_ep == Some(head_ep)
                        && cat_content.is_some()
                        && has_key;
                    !cache_hit
                }
                None => {
                    cat_content = None;
                    false
                }
            },
            None => true,
        };
        if should_fetch {
            if let Some((ep, content)) =
                fetch_shared_category_content(ctx, store, identity, &sc_id, &pin, cached.as_ref())
            {
                cat_epoch = ep;
                cat_content = Some(content);
            } else {
                cat_content = None;
            }
        }
    }

    let Some(ref cc) = cat_content else {
        return;
    };
    meta.epochs.insert(sc_id.clone(), cat_epoch);
    if let Some(name) = cc.get("name").and_then(|v| v.as_str()) {
        cat.name = name.to_string();
    }
    if let Some(ic) = cc.get("icon").and_then(|v| v.as_str()) {
        cat.icon = Some(ic.to_string());
    }
    reconcile_shared_category_lists(cat, &sc_id, &pin, cc, meta);
}

fn hydrate_shared_categories(
    ctx: &SyncContext<'_>,
    store: &FileRecordStore,
    identity: Option<&MemberIdentity<'_>>,
    workspace: &mut Workspace,
    synced: bool,
    cat_heads: Option<&HashMap<String, SharedCategoryRow>>,
) -> SharedCategoryMeta {
    let mut meta = SharedCategoryMeta::default();
    for cat in &mut workspace.categories {
        hydrate_single_shared_category(ctx, store, identity, cat, synced, cat_heads, &mut meta);
    }
    meta
}

fn rescue_aside_category_lists(workspace: &mut Workspace, aside_lists: Vec<(String, List)>) {
    if aside_lists.is_empty() {
        return;
    }
    let now_aside = trusted_stamp(now_unix_ms());
    for (src_cat_id, list) in aside_lists {
        let mut placed = false;
        for target_cat in &mut workspace.categories {
            if !is_shared_category(target_cat)
                && target_cat.lists.len() < LISTS_PER_CATEGORY_LIMIT
            {
                target_cat.lists.push(list.clone());
                placed = true;
                break;
            }
        }
        if !placed {
            let entity = serde_json::to_value(&list).unwrap_or(Value::Null);
            workspace.trash.push(TrashEntry {
                kind: "list".to_string(),
                entity,
                index: 0,
                category_id: Some(src_cat_id),
                list_id: None,
                children: None,
                deleted: Some(now_aside),
                shared: None,
                replaced: None,
                ..Default::default()
            });
        }
    }
}

fn collect_shared_list_refs(workspace: &Workspace) -> Vec<SharedListRef> {
    let mut shared_refs = Vec::new();
    for cat in &workspace.categories {
        for list in &cat.lists {
            if let (Some(sid), Some(pin)) = (
                &list.shared_id,
                list.shared.as_ref().and_then(SharedPin::from_value),
            ) {
                shared_refs.push(SharedListRef {
                    board_list_id: list.id.clone(),
                    sid: sid.clone(),
                    pin,
                    in_cat: in_shared_category(list),
                });
            }
        }
    }
    shared_refs
}

fn load_cached_shared_list(
    store: &FileRecordStore,
    sid: &str,
    pin: &SharedPin,
    now: i64,
) -> CachedSharedList {
    // What this computer kept of a shared list is used only when it reads as a shared list. The folder may hold
    // records another Noticas wrote, as the Node command line did, whose `pending` is a revision and not content:
    // sent as content, it once replaced every list of a shared category with `null`.
    // TEMPORARY: what was kept when a list was for tasks or for notes is converted (convert_shared_list_content).
    let readable = |value: Option<&Value>| {
        value.filter(|v| read_shared_list(v, now).is_ok()).cloned().map(|mut v| {
            noticas_core::shared_list::convert_shared_list_content(&mut v);
            v
        })
    };
    let record = store.get(sid).map(|e| e.record);
    let content = readable(record.as_ref().and_then(|r| r.get("content")));
    let mut role = record
        .as_ref()
        .and_then(|r| r.get("role"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    if role.is_none() && pin.is_viewer() {
        role = Some("viewer".to_string());
    }
    let key = record
        .as_ref()
        .and_then(|r| r.get("key"))
        .and_then(|v| v.as_str())
        .and_then(import_list_key);
    let epoch = record
        .as_ref()
        .and_then(|r| r.get("epoch"))
        .and_then(|v| v.as_i64())
        .unwrap_or(pin.epoch);
    let pending = readable(record.as_ref().and_then(|r| r.get("pending")));
    CachedSharedList {
        record,
        content,
        role,
        key,
        epoch,
        pending,
    }
}

fn shared_list_floor(env: &ListHydrationEnv<'_>, list_ref: &SharedListRef) -> i64 {
    if list_ref.in_cat {
        let sc_id = list_ref.pin.category.as_deref().unwrap_or("");
        env.cat_list_keys
            .get(&list_ref.sid)
            .and_then(|km| km.keys().filter_map(|k| k.parse::<i64>().ok()).min())
            .or_else(|| env.cat_epochs.get(sc_id).copied())
            .unwrap_or(list_ref.pin.epoch.max(1))
    } else {
        list_ref.pin.epoch
    }
}

fn resolve_cloud_list_key(
    env: &ListHydrationEnv<'_>,
    list_ref: &SharedListRef,
    epoch: i64,
    cached_epoch: i64,
    cached_key: Option<Zeroizing<[u8; 32]>>,
    cached_role: &mut Option<String>,
) -> Option<Zeroizing<[u8; 32]>> {
    let mut list_key = cached_key;
    if list_ref.in_cat {
        let resolved = if let Some(kmap) = env.cat_list_keys.get(&list_ref.sid) {
            kmap.get(&epoch.to_string())
                .and_then(|ks| import_list_key(ks))
        } else if epoch == cached_epoch {
            list_key
        } else {
            None
        };
        if cached_role.is_none() {
            *cached_role = Some("editor".to_string());
        }
        return resolved;
    }

    if epoch == cached_epoch && list_key.is_some() && cached_role.is_some() {
        return list_key;
    }

    let Ok(grows) = env.ctx.client.get_list_members(
        env.ctx.token,
        Some(&list_ref.sid),
        Some(&env.ctx.account.id),
    ) else {
        return list_key;
    };
    let Some(grow) = grows.into_iter().next() else {
        return list_key;
    };
    if let Some(identity) = env.identity {
        if let Some((k, _, verified_role)) = open_list_grant_from_row(
            identity,
            &ListGrantOpen {
                list_id: &list_ref.sid,
                pin: &list_ref.pin,
                fallback_epoch: epoch,
            },
            &grow,
        ) {
            *cached_role = Some(verified_role);
            list_key = Some(k);
        }
    }
    list_key
}

fn resolve_save_key(
    env: &ListHydrationEnv<'_>,
    list_ref: &SharedListRef,
    base_epoch: i64,
    base_key: &Zeroizing<[u8; 32]>,
) -> (i64, Zeroizing<[u8; 32]>) {
    if list_ref.in_cat {
        let sc_id = list_ref.pin.category.as_deref().unwrap_or("");
        let target_ep = env.cat_epochs.get(sc_id).copied().unwrap_or(base_epoch);
        if target_ep > base_epoch {
            if let Some(nk) = env
                .cat_list_keys
                .get(&list_ref.sid)
                .and_then(|km| km.get(&target_ep.to_string()))
                .and_then(|ks| import_list_key(ks))
            {
                return (target_ep, nk);
            }
        }
    }
    (base_epoch, base_key.clone())
}

fn with_updated_row_meta(lrow_val: &Value, rev: &str, gen: u64, epoch: i64) -> Value {
    let mut updated_row = lrow_val.clone();
    if let Some(o) = updated_row.as_object_mut() {
        o.insert("revision".to_string(), Value::String(rev.to_string()));
        o.insert("generation".to_string(), Value::from(gen));
        o.insert("epoch".to_string(), Value::from(epoch));
    }
    updated_row
}

fn commit_clean_shared_list(
    store: &FileRecordStore,
    sid: &str,
    content: Value,
    meta: &SharedRecordMeta<'_>,
    out: &mut HydratedSharedState,
) {
    put_clean_shared_record(store, sid, &content, meta);
    out.keys
        .insert(sid.to_string(), (Zeroizing::new(*meta.key), meta.epoch));
    if let Some(r) = meta.role.clone() {
        out.roles.insert(sid.to_string(), r);
    }
    out.contents.insert(sid.to_string(), content);
}

fn prepare_pending_upload(
    env: &ListHydrationEnv<'_>,
    flush: &PendingFlushContext<'_>,
    pend: &Value,
    state: &mut ListHydrationState<'_>,
) -> PendingPreMerge {
    let sid = &flush.list_ref.sid;
    let rev = flush.lrow.revision.as_deref().unwrap_or("");
    let gen = flush.lrow.generation.unwrap_or(1);
    let cached_rev = flush
        .cached
        .and_then(|r| r.get("revision"))
        .and_then(|v| v.as_str());
    let cached_gen = flush
        .cached
        .and_then(|r| r.get("generation"))
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    let cached_base = flush.cached.and_then(|r| r.get("base"));

    if cached_rev == Some(rev) || gen < cached_gen {
        return PendingPreMerge::Ready {
            to_upload: pend.clone(),
            pre_overflow: Vec::new(),
        };
    }

    let floor = shared_list_floor(env, flush.list_ref);
    let Some(dec) = decrypt_and_read_list_row(
        flush.row_key,
        sid,
        flush.lrow,
        flush.row_epoch,
        floor,
        env.now,
    ) else {
        state.stuck_sids.insert(sid.clone());
        return PendingPreMerge::Done;
    };
    let clean_cloud = dec.content;
    let pre_merged = merge_shared_list(cached_base, pend, &clean_cloud, env.now);
    if !pre_merged.clashes.is_empty() {
        state.notices.push(format!(
            "Someone else changed the same item in the shared list {} while your edit was waiting, so your text was kept in the trash to restore.",
            flush.short_lid
        ));
    }

    let meta = SharedRecordMeta {
        revision: rev,
        generation: gen,
        epoch: flush.row_epoch,
        role: flush.role,
        key: flush.row_key,
    };
    match pre_merged.content {
        None => {
            let bpath = backup_shared_value_as_not_uploaded(
                env.ctx.folder,
                flush.short_lid,
                pend,
                env.now,
            );
            state.notices.push(format!(
                "The waiting change to the shared list {} could not be combined with changes made since, so it was not kept. This computer’s copy is in {bpath}.",
                flush.short_lid
            ));
            let rescue = OverflowRescue {
                sid,
                short_lid: flush.short_lid,
                cloud_content: &clean_cloud,
                overflow: &pre_merged.overflow,
                now: env.now,
            };
            if rescue_shared_overflow(env.ctx.folder, &rescue, state.workspace, state.notices) {
                *state.rescue_ws_changed = true;
            }
            commit_clean_shared_list(env.store, sid, clean_cloud, &meta, state.out);
            PendingPreMerge::Done
        }
        Some(mc) if mc == clean_cloud && flush.save_epoch <= flush.row_epoch => {
            let rescue = OverflowRescue {
                sid,
                short_lid: flush.short_lid,
                cloud_content: &clean_cloud,
                overflow: &pre_merged.overflow,
                now: env.now,
            };
            if rescue_shared_overflow(env.ctx.folder, &rescue, state.workspace, state.notices) {
                *state.rescue_ws_changed = true;
            }
            commit_clean_shared_list(env.store, sid, clean_cloud, &meta, state.out);
            PendingPreMerge::Done
        }
        Some(mc) => PendingPreMerge::Ready {
            to_upload: mc,
            pre_overflow: pre_merged.overflow,
        },
    }
}

fn flush_pending_shared_list(
    env: &ListHydrationEnv<'_>,
    flush: &PendingFlushContext<'_>,
    pend: Value,
    state: &mut ListHydrationState<'_>,
) -> PendingFlushOutcome {
    let PendingPreMerge::Ready {
        to_upload,
        pre_overflow,
    } = prepare_pending_upload(env, flush, &pend, state)
    else {
        return PendingFlushOutcome::Done;
    };

    let sid = &flush.list_ref.sid;
    let rev = flush.lrow.revision.as_deref().unwrap_or("");
    let gen = flush.lrow.generation.unwrap_or(1);
    let floor = shared_list_floor(env, flush.list_ref);
    let save_req = SharedListSaveRequest {
        sid,
        short_lid: flush.short_lid,
        row_key: flush.row_key,
        row_epoch: flush.row_epoch,
        save_key: &flush.save_key,
        save_epoch: flush.save_epoch,
        cat_list_keys: env.cat_list_keys.get(sid),
        floor,
        expected_rev: rev,
        expected_gen: gen,
        base_for_merge: flush.cached.and_then(|r| r.get("base")),
        to_upload: &to_upload,
        orig_pending: &pend,
        now: env.now,
    };

    match save_shared_list_with_retry(env.ctx.client, env.ctx.token, env.ctx.folder, &save_req) {
        SharedSaveOutcome::Saved {
            content: saved_c,
            revision: saved_rev,
            generation: saved_gen,
            epoch: saved_epoch,
            key: saved_key,
            overflow,
            clashes,
            retried,
        } => {
            let final_overflow = if retried { overflow } else { pre_overflow };
            if clashes > 0 {
                state.notices.push(format!(
                    "Someone else changed the same item in the shared list {} while your edit was waiting, so your text was kept in the trash to restore.",
                    flush.short_lid
                ));
            }
            let rescue = OverflowRescue {
                sid,
                short_lid: flush.short_lid,
                cloud_content: &saved_c,
                overflow: &final_overflow,
                now: env.now,
            };
            if rescue_shared_overflow(env.ctx.folder, &rescue, state.workspace, state.notices) {
                *state.rescue_ws_changed = true;
            }
            state.out.rows.insert(
                sid.clone(),
                with_updated_row_meta(flush.lrow_val, &saved_rev, saved_gen, saved_epoch),
            );
            let meta = SharedRecordMeta {
                revision: &saved_rev,
                generation: saved_gen,
                epoch: saved_epoch,
                role: flush.role,
                key: &saved_key,
            };
            commit_clean_shared_list(env.store, sid, saved_c, &meta, state.out);
            state
                .out
                .save_keys
                .insert(sid.clone(), (saved_key, saved_epoch));
            PendingFlushOutcome::Done
        }
        SharedSaveOutcome::LostAdoptCloud {
            cloud,
            revision: saved_rev,
            generation: saved_gen,
            epoch: adopted_ep,
            key: adopted_key,
            overflow,
            backup_path,
        } => {
            state.notices.push(format!(
                "The waiting change to the shared list {} could not be combined with changes made since, so it was not kept. This computer’s copy is in {backup_path}.",
                flush.short_lid
            ));
            let rescue = OverflowRescue {
                sid,
                short_lid: flush.short_lid,
                cloud_content: &cloud,
                overflow: &overflow,
                now: env.now,
            };
            if rescue_shared_overflow(env.ctx.folder, &rescue, state.workspace, state.notices) {
                *state.rescue_ws_changed = true;
            }
            state.out.rows.insert(
                sid.clone(),
                with_updated_row_meta(flush.lrow_val, &saved_rev, saved_gen, adopted_ep),
            );
            let meta = SharedRecordMeta {
                revision: &saved_rev,
                generation: saved_gen,
                epoch: adopted_ep,
                role: flush.role,
                key: &adopted_key,
            };
            commit_clean_shared_list(env.store, sid, cloud, &meta, state.out);
            PendingFlushOutcome::Done
        }
        SharedSaveOutcome::PendingKept { .. } => {
            // Preserve existing pending + base record untouched and mark list unavailable
            state.stuck_sids.insert(sid.clone());
            PendingFlushOutcome::Done
        }
        SharedSaveOutcome::Refused42501 => {
            let bpath = backup_shared_value_as_not_uploaded(
                env.ctx.folder,
                flush.short_lid,
                &pend,
                env.now,
            );
            env.store.remove(sid);
            state.notices.push(format!(
                "The server refused the changes to the shared list {} that earlier commands left waiting on this computer, so they are not in the list. This computer’s copy is in {bpath}. The list is read again with the next command.",
                flush.short_lid
            ));
            PendingFlushOutcome::RefusedReadCloud
        }
    }
}

fn is_safe_query_id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 80
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// Hydrates a single shared list from the cloud when online. Returns `true` if
/// hydration for this list is already complete (skipping cached-state fallback).
fn hydrate_cloud_shared_list(
    env: &ListHydrationEnv<'_>,
    list_ref: &SharedListRef,
    cached: &mut CachedSharedList,
    prefetched_row: Option<&Value>,
    state: &mut ListHydrationState<'_>,
) -> bool {
    if !env.synced {
        return false;
    }
    let sid = &list_ref.sid;
    let fetched_val: Value;
    let lrow_val: &Value = if let Some(row) = prefetched_row {
        row
    } else {
        let list_q = format!(
            "/rest/v1/noticas_shared_lists?id=eq.{sid}&select=id,owner_id,epoch,revision,generation,ciphertext"
        );
        let Ok(Value::Array(lrows)) = env.ctx.client.rest_get(env.ctx.token, &list_q) else {
            return false;
        };
        let Some(first) = lrows.into_iter().next() else {
            cached.content = None;
            return false;
        };
        fetched_val = first;
        &fetched_val
    };
    let Some(lrow) = SharedListRow::from_value(lrow_val) else {
        return true;
    };
    state.out.rows.insert(sid.clone(), lrow_val.clone());

    let cached_epoch = cached.epoch;
    let epoch = lrow.epoch.unwrap_or(1);
    cached.epoch = epoch;
    cached.key = resolve_cloud_list_key(
        env,
        list_ref,
        epoch,
        cached_epoch,
        cached.key.take(),
        &mut cached.role,
    );

    let Some(ref k) = cached.key else {
        cached.content = None;
        return false;
    };
    let short = short_of(env.ids_snapshot, &list_ref.board_list_id);
    let (save_epoch, save_key) = resolve_save_key(env, list_ref, epoch, k);
    state
        .out
        .save_keys
        .insert(sid.clone(), (save_key.clone(), save_epoch));

    // First flush any pending local change from an earlier command
    if let Some(pend) = cached.pending.take() {
        let flush = PendingFlushContext {
            list_ref,
            short_lid: &short,
            lrow: &lrow,
            lrow_val,
            row_key: k,
            row_epoch: epoch,
            save_key,
            save_epoch,
            cached: cached.record.as_ref(),
            role: &cached.role,
        };
        if matches!(
            flush_pending_shared_list(env, &flush, pend, state),
            PendingFlushOutcome::Done
        ) {
            return true;
        }
    }

    // The server's copy decides: one that can't be opened or read leaves the list unavailable,
    // never shown or saved from what this computer kept.
    cached.content = None;
    let floor = shared_list_floor(env, list_ref);
    if let Some(dec) =
        decrypt_and_read_list_row(k, sid, &lrow, epoch, floor, env.now)
    {
        state.out.keys.insert(sid.clone(), (k.clone(), dec.epoch));
        cached.content = Some(dec.content.clone());
        let meta = SharedRecordMeta {
            revision: &dec.revision,
            generation: dec.generation,
            epoch: dec.epoch,
            role: &cached.role,
            key: k,
        };
        put_clean_shared_record(env.store, sid, &dec.content, &meta);
    }
    false
}

fn populate_hydrated_list_state(
    env: &ListHydrationEnv<'_>,
    list_ref: &SharedListRef,
    cached: CachedSharedList,
    state: &mut ListHydrationState<'_>,
) {
    let sid = &list_ref.sid;
    if let Some(k) = cached.key {
        state
            .out
            .keys
            .entry(sid.clone())
            .or_insert((k.clone(), cached.epoch));
        let (save_ep, save_k) = resolve_save_key(env, list_ref, cached.epoch, &k);
        state
            .out
            .save_keys
            .entry(sid.clone())
            .or_insert((save_k, save_ep));
    }
    if let Some(r) = cached.role {
        state.out.roles.insert(sid.clone(), r);
    }
    if !state.stuck_sids.contains(sid) {
        if let Some(c) = cached.content {
            state.out.contents.insert(sid.clone(), c);
        }
    }
}

fn hydrate_shared_lists(
    env: &ListHydrationEnv<'_>,
    shared_refs: &[SharedListRef],
    list_heads: Option<&HashMap<String, SharedListRow>>,
    state: &mut ListHydrationState<'_>,
) {
    let mut cached_lists: Vec<CachedSharedList> = Vec::with_capacity(shared_refs.len());
    let mut cache_hits: Vec<bool> = Vec::with_capacity(shared_refs.len());
    let mut need_full: Vec<String> = Vec::new();

    for list_ref in shared_refs {
        let cached = load_cached_shared_list(env.store, &list_ref.sid, &list_ref.pin, env.now);
        let is_hit = if env.synced {
            if let Some(heads) = list_heads {
                match heads.get(&list_ref.sid) {
                    Some(head) => {
                        let head_rev = head.revision.as_deref().unwrap_or("");
                        let head_epoch = head.epoch.unwrap_or(1);
                        let resave = list_ref.in_cat && {
                            let sc_id = list_ref.pin.category.as_deref().unwrap_or("");
                            env.cat_epochs.get(sc_id).is_some_and(|t| *t > head_epoch)
                        };
                        let cached_rev = cached
                            .record
                            .as_ref()
                            .and_then(|r| r.get("revision"))
                            .and_then(|v| v.as_str());
                        !resave
                            && cached.pending.is_none()
                            && cached.content.is_some()
                            && cached.key.is_some()
                            && !head_rev.is_empty()
                            && cached_rev == Some(head_rev)
                            && cached.epoch == head_epoch
                    }
                    None => false,
                }
            } else {
                false
            }
        } else {
            false
        };
        if env.synced && !is_hit {
            let should_fetch = list_heads
                .map(|h| h.contains_key(&list_ref.sid))
                .unwrap_or(true);
            if should_fetch && is_safe_query_id(&list_ref.sid) {
                need_full.push(list_ref.sid.clone());
            }
        }
        cache_hits.push(is_hit);
        cached_lists.push(cached);
    }

    let full_rows: HashMap<String, Value> = if env.synced && need_full.len() > 1 {
        let q = format!(
            "/rest/v1/noticas_shared_lists?id=in.({})&select=id,owner_id,epoch,revision,generation,ciphertext",
            need_full.join(",")
        );
        match env.ctx.client.rest_get(env.ctx.token, &q) {
            Ok(Value::Array(rows)) => rows
                .into_iter()
                .filter_map(|r| {
                    let id = r.get("id")?.as_str()?.to_string();
                    Some((id, r))
                })
                .collect(),
            _ => HashMap::new(),
        }
    } else {
        HashMap::new()
    };

    for ((list_ref, mut cached), is_hit) in shared_refs
        .iter()
        .zip(cached_lists)
        .zip(cache_hits)
    {
        if is_hit {
            if let Some(head) = list_heads.and_then(|h| h.get(&list_ref.sid)) {
                let cached_gen = cached
                    .record
                    .as_ref()
                    .and_then(|r| r.get("generation"))
                    .and_then(|v| v.as_u64())
                    .unwrap_or(1);
                state.out.rows.insert(
                    list_ref.sid.clone(),
                    json!({
                        "id": list_ref.sid,
                        "owner_id": head.owner_id,
                        "epoch": head.epoch.unwrap_or(cached.epoch),
                        "revision": head.revision,
                        "generation": cached_gen,
                    }),
                );
            }
            populate_hydrated_list_state(env, list_ref, cached, state);
            continue;
        }
        if env.synced && list_heads.is_some_and(|h| !h.contains_key(&list_ref.sid)) {
            cached.content = None;
            populate_hydrated_list_state(env, list_ref, cached, state);
            continue;
        }
        let prefetched = full_rows.get(&list_ref.sid);
        if hydrate_cloud_shared_list(env, list_ref, &mut cached, prefetched, state) {
            continue;
        }
        populate_hydrated_list_state(env, list_ref, cached, state);
    }
}

fn apply_hydrated_content_to_list(
    cat_id: &str,
    sid: &str,
    list: &mut List,
    content: &Value,
    shared_trash: &mut Vec<TrashEntry>,
) {
    noticas_remote::shared_board::apply_shared_list_to_pointer(list, content);
    shared_trash.extend(noticas_remote::shared_board::shared_trash_entries(
        content, cat_id, &list.id, sid,
    ));
}

fn apply_hydrated_shared_lists_to_workspace(
    workspace: &mut Workspace,
    contents: &HashMap<String, Value>,
    stuck_sids: &HashSet<String>,
) {
    let mut shared_trash: Vec<TrashEntry> = Vec::new();
    for cat in &mut workspace.categories {
        let cat_id = cat.id.clone();
        for list in &mut cat.lists {
            let Some(sid) = list.shared_id.clone() else {
                continue;
            };
            if stuck_sids.contains(&sid) {
                list.tasks = Vec::new();
                list.unavailable = Some(UNAVAILABLE_MSG.to_string());
                continue;
            }
            if let Some(content) = contents.get(&sid) {
                apply_hydrated_content_to_list(&cat_id, &sid, list, content, &mut shared_trash);
            } else {
                list.tasks = Vec::new();
                list.unavailable = Some(UNAVAILABLE_MSG.to_string());
            }
        }
    }
    if !shared_trash.is_empty() {
        workspace.trash.retain(|e| e.shared.is_none());
        workspace.trash.extend(shared_trash);
        workspace.trash.sort_by_key(|e| e.deleted.unwrap_or(0));
    }
}

pub(super) fn hydrate_shared_state(
    ctx: &SyncContext<'_>,
    workspace: &mut Workspace,
    synced: bool,
    cat_heads: Option<&HashMap<String, SharedCategoryRow>>,
    list_heads: Option<&HashMap<String, SharedListRow>>,
    notices: &mut Vec<String>,
    rescue_ws_changed: &mut bool,
) -> HydratedSharedState {
    let mut out = HydratedSharedState::default();
    let store = FileRecordStore::new(ctx.folder);
    let meta = ctx
        .session_user
        .get("user_metadata")
        .and_then(|v| v.as_object());
    let my_pub = meta
        .and_then(|m| m.get("noticas_public_key"))
        .and_then(|v| v.as_str());
    let my_priv = meta
        .and_then(|m| m.get("noticas_private_key"))
        .and_then(|v| v.as_str());
    let my_secret = match (my_pub, my_priv) {
        (Some(p), Some(pr)) => open_account_private_key(ctx.workspace_key, p, pr).ok(),
        _ => None,
    };
    let identity = match (my_pub, my_secret.as_ref()) {
        (Some(public_key), Some(private_key)) => Some(MemberIdentity {
            user_id: &ctx.account.id,
            public_key,
            private_key,
        }),
        _ => None,
    };

    // 1. Hydrate shared categories first so we collect list keys and epochs from each category's content
    let cat_meta = hydrate_shared_categories(
        ctx,
        &store,
        identity.as_ref(),
        workspace,
        synced,
        cat_heads,
    );
    rescue_aside_category_lists(workspace, cat_meta.aside_lists);

    // 2. Collect and hydrate all shared lists (standalone + inside shared categories)
    let ids_snapshot = short_ids(workspace);
    let shared_refs = collect_shared_list_refs(workspace);
    if shared_refs.is_empty() {
        return out;
    }

    let now = trusted_stamp(now_unix_ms());
    let mut stuck_sids = HashSet::new();
    let env = ListHydrationEnv {
        ctx,
        store: &store,
        identity: identity.as_ref(),
        cat_list_keys: &cat_meta.list_keys,
        cat_epochs: &cat_meta.epochs,
        ids_snapshot: &ids_snapshot,
        synced,
        now,
    };
    let mut state = ListHydrationState {
        workspace,
        out: &mut out,
        notices,
        rescue_ws_changed,
        stuck_sids: &mut stuck_sids,
    };
    hydrate_shared_lists(&env, &shared_refs, list_heads, &mut state);
    out.cat_list_keys = cat_meta.list_keys;

    // 3. Populate hydrated list tasks and name and surface shared-list deleted items into board trash
    apply_hydrated_shared_lists_to_workspace(workspace, &out.contents, &stuck_sids);

    out
}

pub fn without_shared_lists(ws: &Workspace) -> Workspace {
    let mut out = ws.clone();
    out.categories.retain(|c| !is_shared_category(c));
    for cat in &mut out.categories {
        cat.lists.retain(|l| !is_shared_list(l));
    }
    out.trash.retain(|e| e.shared.is_none());
    out
}

pub fn with_shared_lists(edited: &Workspace, full: &Workspace) -> Result<Workspace, String> {
    let mut out = edited.clone();
    for orig_cat in &full.categories {
        if is_shared_category(orig_cat) {
            continue;
        }
        let hidden_shared: Vec<(usize, List)> = orig_cat
            .lists
            .iter()
            .enumerate()
            .filter(|(_, l)| is_shared_list(l))
            .map(|(i, l)| (i, l.clone()))
            .collect();
        if hidden_shared.is_empty() {
            continue;
        }
        let Some(target_cat) = out.categories.iter_mut().find(|c| c.id == orig_cat.id) else {
            return Err(format!(
                "“{}” holds a list you share with other people, so it can’t be deleted here. Move the shared list to another category in the Noticas app first.",
                orig_cat.name
            ));
        };
        if target_cat.lists.len() + hidden_shared.len() > LISTS_PER_CATEGORY_LIMIT {
            return Err(format!(
                "“{}” has no room for another list: it also holds the lists you share with other people, which aren’t shown here.",
                target_cat.name
            ));
        }
        for (idx, list) in hidden_shared {
            let pos = idx.min(target_cat.lists.len());
            target_cat.lists.insert(pos, list);
        }
    }
    for (ci, orig_cat) in full.categories.iter().enumerate() {
        if is_shared_category(orig_cat) {
            let pos = ci.min(out.categories.len());
            out.categories.insert(pos, orig_cat.clone());
        }
    }
    for entry in &full.trash {
        if entry.shared.is_some() {
            out.trash.push(entry.clone());
        }
    }
    stamp_version(&mut out);
    assert_workspace_limits(&out).map_err(|e| e.to_string())?;
    if !validate_state(&out) {
        return Err("The workspace is not valid. Nothing was changed.".to_string());
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use noticas_core::crypto::base64url;
    use noticas_core::shared_crypto::encrypt_shared_list;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::thread;

    #[test]
    fn conflict_merge_matching_higher_epoch_cloud_returns_cloud_epoch_and_key() {
        let sid = "11111111-1111-4111-8111-111111111111";
        let old_rev = "22222222-2222-4222-8222-222222222222";
        let cloud_rev = "33333333-3333-4333-8333-333333333333";
        let key_ep1 = [1u8; 32];
        let key_ep2 = [2u8; 32];
        let raw_content = json!({
            "version": 1,
            "name": "Groceries",
            "tasks": [{ "id": "t1", "title": "Milk", "details": "", "done": false }],
            "trash": []
        });
        let content =
            noticas_core::shared_list::read_shared_list(&raw_content, 1_800_000_000_000).unwrap();
        let cloud_ct = encrypt_shared_list(&key_ep2, sid, cloud_rev, 2, 2, &content).unwrap();
        let conflict_body = json!([{
            "id": sid,
            "owner_id": "44444444-4444-4444-8444-444444444444",
            "epoch": 2,
            "revision": cloud_rev,
            "generation": 2,
            "ciphertext": cloud_ct,
        }])
        .to_string();

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let body_clone = conflict_body.clone();
        thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                // Drain headers and Content-Length body so Winsock does not
                // send TCP RST when the socket closes with unread bytes.
                let mut raw = Vec::new();
                let mut chunk = [0u8; 4096];
                let mut header_end = None;
                let mut content_len = 0usize;
                while let Ok(n) = stream.read(&mut chunk) {
                    if n == 0 {
                        break;
                    }
                    raw.extend_from_slice(&chunk[..n]);
                    if header_end.is_none() {
                        if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                            let end = pos + 4;
                            header_end = Some(end);
                            let headers = String::from_utf8_lossy(&raw[..end]);
                            for line in headers.lines() {
                                if let Some((k, v)) = line.split_once(':') {
                                    if k.eq_ignore_ascii_case("content-length") {
                                        content_len = v.trim().parse().unwrap_or(0);
                                    }
                                }
                            }
                        }
                    }
                    if header_end.is_some_and(|end| raw.len() >= end + content_len) {
                        break;
                    }
                }
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body_clone.len(),
                    body_clone
                );
                let _ = stream.write_all(resp.as_bytes());
                let _ = stream.flush();
                let _ = stream.shutdown(std::net::Shutdown::Write);
            }
        });

        let client = SupabaseClient::new(&format!("http://{addr}"), "test-key");
        let mut cat_keys = HashMap::new();
        cat_keys.insert("1".to_string(), base64url(&key_ep1));
        cat_keys.insert("2".to_string(), base64url(&key_ep2));
        let req = SharedListSaveRequest {
            sid,
            short_lid: "groc",
            expected_rev: old_rev,
            expected_gen: 1,
            row_epoch: 1,
            save_epoch: 1,
            floor: 1,
            row_key: &key_ep1,
            save_key: &key_ep1,
            cat_list_keys: Some(&cat_keys),
            base_for_merge: Some(&content),
            to_upload: &content,
            orig_pending: &content,
            now: 1_800_000_000_000,
        };

        let tmp = std::env::temp_dir().join("noticas-cli-epoch-merge-test");
        match save_shared_list_with_retry(&client, "tok", &tmp, &req) {
            SharedSaveOutcome::Saved {
                revision,
                generation,
                epoch,
                key,
                retried,
                ..
            } => {
                assert_eq!(revision, cloud_rev);
                assert_eq!(generation, 2);
                assert_eq!(epoch, 2, "must return the higher cloud epoch");
                assert_eq!(*key, key_ep2, "must return the higher cloud epoch key");
                assert!(retried);
            }
            _ => panic!("expected SharedSaveOutcome::Saved"),
        }
    }
}
