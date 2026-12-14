use super::AccountMeta;
use crate::files::{save_rolling_backup, FileRecordStore};
use crate::format::{short_ids, short_of, UNAVAILABLE_MSG};
use crate::supabase::SupabaseClient;
use noticas_core::backup::serialize_backup;
use noticas_core::crypto::{open_account_private_key, trusted_stamp};
use noticas_core::model::{
    assert_workspace_limits, in_shared_category, is_shared_category, is_shared_list,
    stamp_version, validate_state, Category, Item, List, TrashEntry, Workspace,
    LISTS_PER_CATEGORY_LIMIT,
};
use noticas_core::reminders::now_unix_ms;
use noticas_core::seeded::random_uuid;
use noticas_core::shared_crypto::{export_list_key, import_list_key};
use noticas_core::shared_list::{merge_shared_list, read_shared_list};
use noticas_remote::{
    cas_save_shared_list, decrypt_and_read_category_row, decrypt_and_read_list_row,
    is_not_allowed_error, open_category_grant_from_row, open_list_grant_from_row, CasSaveParams,
    CasSaveResult, CategoryGrantOpen, CategoryMemberRow, ListGrantOpen, ListMemberRow,
    MemberIdentity, SharedCategoryRow, SharedListRow, SharedPin,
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
    name: &str,
    kind: Option<&str>,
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
    let ws = Workspace {
        version: noticas_core::model::WORKSPACE_VERSION,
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
                kind: kind.map(str::to_string),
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
    let raw = serialize_backup(&ws).unwrap_or_default();
    save_rolling_backup(folder, Some("not-uploaded"), &raw, now)
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default()
}

fn backup_shared_value_as_not_uploaded(
    folder: &Path,
    fallback_name: &str,
    content: &Value,
    now: i64,
) -> String {
    let name = content
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or(fallback_name);
    let kind = content
        .get("kind")
        .and_then(|v| v.as_str())
        .filter(|k| *k == "notes");
    let tasks: Vec<Item> = content
        .get("tasks")
        .cloned()
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default();
    backup_list_as_not_uploaded(folder, name, kind, tasks, now)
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
    let kind = rescue
        .cloud_content
        .get("kind")
        .and_then(|v| v.as_str())
        .filter(|k| *k == "notes")
        .map(str::to_string);
    let is_notes = kind.as_deref() == Some("notes");
    for item in &mut clean_items {
        item.at = None;
        if let Some(ref pid) = item.parent_id {
            if !ids.contains(pid) {
                item.parent_id = None;
            }
        }
        if !is_notes && item.reminder.is_none() {
            if let Some(ref rems) = ptr_reminders {
                if let Some(rval) = rems.get(&item.id) {
                    if let Ok(r) = serde_json::from_value(rval.clone()) {
                        item.reminder = Some(r);
                    }
                }
            }
        }
    }
    noticas_core::model::fit_to_list(is_notes, &mut clean_items, rescue.now);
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
        kind: kind.clone(),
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
            &list_name,
            kind.as_deref(),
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

pub(super) fn hydrate_shared_state(
    ctx: &SyncContext<'_>,
    workspace: &mut Workspace,
    synced: bool,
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

    // 1. Hydrate shared categories first so we collect list keys and epochs from each category's content
    let mut category_list_keys: HashMap<String, HashMap<String, String>> = HashMap::new();
    let mut cat_epochs: HashMap<String, i64> = HashMap::new();
    let mut aside_lists: Vec<(String, List)> = Vec::new();
    for cat in &mut workspace.categories {
        let (Some(sc_id), Some(pin)) = (
            cat.shared_category_id.clone(),
            cat.shared_category.as_ref().and_then(SharedPin::from_value),
        ) else {
            continue;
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
            let crow_q = format!(
                "/rest/v1/noticas_shared_categories?id=eq.{sc_id}&select=id,owner_id,epoch,revision,generation,ciphertext"
            );
            let mrow_q = format!(
                "/rest/v1/noticas_category_members?category_id=eq.{sc_id}&user_id=eq.{}&select=category_id,user_id,epoch,role,wrapped_key,signature",
                ctx.account.id
            );
            if let Ok(raw_crows) = ctx.client.rest_get(ctx.token, &crow_q) {
                if let Some(crow) = SharedCategoryRow::vec_from_value(raw_crows)
                    .and_then(|v| v.into_iter().next())
                {
                    let epoch = crow.epoch.unwrap_or(1);
                    let floor = pin.epoch;
                    let mut ckey: Option<Zeroizing<[u8; 32]>> = None;

                    if let Ok(raw_mrows) = ctx.client.rest_get(ctx.token, &mrow_q) {
                        if let Some(mrow) = CategoryMemberRow::vec_from_value(raw_mrows)
                            .and_then(|v| v.into_iter().next())
                        {
                            if let (Some(sk), Some(mp)) = (my_secret.as_ref(), my_pub) {
                                if let Some((k, _, _)) = open_category_grant_from_row(
                                    &MemberIdentity {
                                        user_id: &ctx.account.id,
                                        public_key: mp,
                                        private_key: sk,
                                    },
                                    &CategoryGrantOpen {
                                        category_id: &sc_id,
                                        owner_id: &pin.owner,
                                        signing_key: &pin.signing_key,
                                        floor,
                                        fallback_epoch: epoch,
                                    },
                                    &mrow,
                                ) {
                                    ckey = Some(k);
                                }
                            }
                        }
                    }
                    if ckey.is_none() {
                        if let Some(kstr) = cached
                            .as_ref()
                            .and_then(|r| r.get("key"))
                            .and_then(|v| v.as_str())
                        {
                            ckey = import_list_key(kstr);
                        }
                    }
                    if let Some(k) = ckey {
                        if let Some(dec) =
                            decrypt_and_read_category_row(&k, &sc_id, &crow, epoch, floor)
                        {
                            cat_epoch = dec.epoch;
                            cat_content = Some(dec.content.clone());
                            let prev_stamp = store.get(&rec_name).map(|e| e.stamp);
                            let _ = store.put(
                                &rec_name,
                                json!({
                                    "content": dec.content,
                                    "revision": dec.revision,
                                    "generation": dec.generation,
                                    "epoch": dec.epoch,
                                    "key": export_list_key(&k),
                                }),
                                prev_stamp.as_deref(),
                            );
                        }
                    }
                }
            }
        }

        if let Some(ref cc) = cat_content {
            cat_epochs.insert(sc_id.clone(), cat_epoch);
            if let Some(name) = cc.get("name").and_then(|v| v.as_str()) {
                cat.name = name.to_string();
            }
            if let Some(ic) = cc.get("icon").and_then(|v| v.as_str()) {
                cat.icon = Some(ic.to_string());
            }
            if let Some(entries) = cc.get("lists").and_then(|v| v.as_array()) {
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
                        category_list_keys.insert(lid.to_string(), kmap);
                    }
                    let list_ptr = existing.remove(lid).unwrap_or_else(|| List {
                        id: random_uuid(),
                        name: "Shared list".to_string(),
                        kind: None,
                        sort_order: None,
                        tasks: Vec::new(),
                        shared_id: Some(lid.to_string()),
                        shared: Some(
                            SharedPin {
                                owner: pin.owner.clone(),
                                signing_key: pin.signing_key.clone(),
                                epoch: cat_epoch,
                                members: None,
                                viewer: None,
                                category: Some(sc_id.clone()),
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
                cat.lists.extend(personal_unpromoted);
                for extra in overflow.drain(..) {
                    aside_lists.push((cat.id.clone(), extra));
                }
            }
        }
    }
    if !aside_lists.is_empty() {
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

    // 2. Collect all shared lists (standalone + inside shared categories)
    let ids_snapshot = short_ids(workspace);
    let mut shared_refs: Vec<(String, String, SharedPin, bool)> = Vec::new();
    for cat in &workspace.categories {
        for list in &cat.lists {
            if let (Some(sid), Some(pin)) = (
                &list.shared_id,
                list.shared.as_ref().and_then(SharedPin::from_value),
            ) {
                shared_refs.push((list.id.clone(), sid.clone(), pin, in_shared_category(list)));
            }
        }
    }
    if shared_refs.is_empty() {
        return out;
    }

    let now = trusted_stamp(now_unix_ms());
    let mut stuck_sids: HashSet<String> = HashSet::new();

    // What this computer kept of a shared list is used only when it reads as a shared list. The folder may hold
    // records another Noticas wrote, as the Node command line did, whose `pending` is a revision and not content:
    // sent as content, it once replaced every list of a shared category with `null`.
    let readable = |value: Option<&Value>| value.filter(|v| read_shared_list(v, now).is_ok()).cloned();
    for (board_list_id, sid, pin, in_cat) in &shared_refs {
        let cached = store.get(sid).map(|e| e.record);
        let mut content = readable(cached.as_ref().and_then(|r| r.get("content")));
        let mut cached_role = cached
            .as_ref()
            .and_then(|r| r.get("role"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        if cached_role.is_none() && pin.is_viewer() {
            cached_role = Some("viewer".to_string());
        }
        let mut list_key: Option<Zeroizing<[u8; 32]>> = cached
            .as_ref()
            .and_then(|r| r.get("key"))
            .and_then(|v| v.as_str())
            .and_then(import_list_key);
        let mut epoch_val = cached
            .as_ref()
            .and_then(|r| r.get("epoch"))
            .and_then(|v| v.as_i64())
            .unwrap_or(pin.epoch);

        let mut pending_content = readable(cached.as_ref().and_then(|r| r.get("pending")));

        if synced {
            let list_q = format!(
                "/rest/v1/noticas_shared_lists?id=eq.{sid}&select=id,owner_id,epoch,revision,generation,ciphertext"
            );
            if let Ok(Value::Array(lrows)) = ctx.client.rest_get(ctx.token, &list_q) {
                if let Some(lrow_val) = lrows.first() {
                    let Some(lrow) = SharedListRow::from_value(lrow_val) else {
                        continue;
                    };
                    out.rows.insert(sid.clone(), lrow_val.clone());
                    let epoch = lrow.epoch.unwrap_or(1);
                    epoch_val = epoch;
                    let floor = pin.epoch;

                    if *in_cat {
                        if let Some(kmap) = category_list_keys.get(sid) {
                            if let Some(ks) = kmap.get(&epoch.to_string()) {
                                if let Some(k) = import_list_key(ks) {
                                    list_key = Some(k);
                                }
                            }
                        }
                        if cached_role.is_none() {
                            cached_role = Some("editor".to_string());
                        }
                    } else {
                        let grant_q = format!(
                            "/rest/v1/noticas_list_members?list_id=eq.{sid}&user_id=eq.{}&select=list_id,user_id,epoch,role,wrapped_key,signature",
                            ctx.account.id
                        );
                        if let Ok(raw_grows) = ctx.client.rest_get(ctx.token, &grant_q) {
                            if let Some(grow) = ListMemberRow::vec_from_value(raw_grows)
                                .and_then(|v| v.into_iter().next())
                            {
                                let role = grow.role.as_deref().unwrap_or("editor");
                                cached_role = Some(role.to_string());
                                if let (Some(sk), Some(mp)) = (my_secret.as_ref(), my_pub) {
                                    if let Some((k, _, _)) = open_list_grant_from_row(
                                        &MemberIdentity {
                                            user_id: &ctx.account.id,
                                            public_key: mp,
                                            private_key: sk,
                                        },
                                        &ListGrantOpen {
                                            list_id: sid,
                                            pin,
                                            fallback_epoch: epoch,
                                        },
                                        &grow,
                                    ) {
                                        list_key = Some(k);
                                    }
                                }
                            }
                        }
                    }

                    if let Some(ref k) = list_key {
                        let rev = lrow.revision.as_deref().unwrap_or("");
                        let gen = lrow.generation.unwrap_or(1);
                        let short = short_of(&ids_snapshot, board_list_id);
                        let (save_epoch, save_key) = if *in_cat {
                            let sc_id = pin.category.as_deref().unwrap_or("");
                            let target_ep = cat_epochs.get(sc_id).copied().unwrap_or(epoch);
                            if target_ep > epoch {
                                if let Some(nk) = category_list_keys
                                    .get(sid)
                                    .and_then(|km| km.get(&target_ep.to_string()))
                                    .and_then(|ks| import_list_key(ks))
                                {
                                    (target_ep, nk)
                                } else {
                                    (epoch, k.clone())
                                }
                            } else {
                                (epoch, k.clone())
                            }
                        } else {
                            (epoch, k.clone())
                        };
                        out.save_keys
                            .insert(sid.clone(), (save_key.clone(), save_epoch));

                        // First flush any pending local change from an earlier command
                        if let Some(pend) = pending_content.take() {
                            let cached_rev = cached
                                .as_ref()
                                .and_then(|r| r.get("revision"))
                                .and_then(|v| v.as_str());
                            let cached_gen = cached
                                .as_ref()
                                .and_then(|r| r.get("generation"))
                                .and_then(|v| v.as_u64())
                                .unwrap_or(0);
                            let cached_base = cached.as_ref().and_then(|r| r.get("base"));

                            let mut pre_overflow: Vec<Item> = Vec::new();
                            let mut to_upload = pend.clone();
                            let mut handled_already = false;

                            if cached_rev != Some(rev) && gen >= cached_gen {
                                let Some(dec) =
                                    decrypt_and_read_list_row(k, sid, &lrow, epoch, floor, now)
                                else {
                                    stuck_sids.insert(sid.clone());
                                    continue;
                                };
                                let clean_cloud = dec.content;
                                let pre_merged =
                                    merge_shared_list(cached_base, &pend, &clean_cloud, now);
                                if !pre_merged.clashes.is_empty() {
                                    notices.push(format!(
                                        "Someone else changed the same item in the shared list {short} while your edit was waiting, so your text was kept in the trash to restore."
                                    ));
                                }
                                match pre_merged.content {
                                    None => {
                                        let bpath = backup_shared_value_as_not_uploaded(
                                            ctx.folder, &short, &pend, now,
                                        );
                                        notices.push(format!(
                                            "The waiting change to the shared list {short} could not be combined with changes made since, so it was not kept. This computer’s copy is in {bpath}."
                                        ));
                                        let rescue = OverflowRescue {
                                            sid,
                                            short_lid: &short,
                                            cloud_content: &clean_cloud,
                                            overflow: &pre_merged.overflow,
                                            now,
                                        };
                                        if rescue_shared_overflow(
                                            ctx.folder, &rescue, workspace, notices,
                                        ) {
                                            *rescue_ws_changed = true;
                                        }
                                        let meta = SharedRecordMeta {
                                            revision: rev,
                                            generation: gen,
                                            epoch,
                                            role: &cached_role,
                                            key: k,
                                        };
                                        put_clean_shared_record(&store, sid, &clean_cloud, &meta);
                                        out.keys.insert(sid.clone(), (k.clone(), epoch));
                                        if let Some(r) = cached_role.clone() {
                                            out.roles.insert(sid.clone(), r);
                                        }
                                        out.contents.insert(sid.clone(), clean_cloud);
                                        handled_already = true;
                                    }
                                    Some(mc) if mc == clean_cloud && save_epoch <= epoch => {
                                        let rescue = OverflowRescue {
                                            sid,
                                            short_lid: &short,
                                            cloud_content: &clean_cloud,
                                            overflow: &pre_merged.overflow,
                                            now,
                                        };
                                        if rescue_shared_overflow(
                                            ctx.folder, &rescue, workspace, notices,
                                        ) {
                                            *rescue_ws_changed = true;
                                        }
                                        let meta = SharedRecordMeta {
                                            revision: rev,
                                            generation: gen,
                                            epoch,
                                            role: &cached_role,
                                            key: k,
                                        };
                                        put_clean_shared_record(&store, sid, &clean_cloud, &meta);
                                        out.keys.insert(sid.clone(), (k.clone(), epoch));
                                        if let Some(r) = cached_role.clone() {
                                            out.roles.insert(sid.clone(), r);
                                        }
                                        out.contents.insert(sid.clone(), clean_cloud);
                                        handled_already = true;
                                    }
                                    Some(mc) => {
                                        pre_overflow = pre_merged.overflow;
                                        to_upload = mc;
                                    }
                                }
                            }
                            if handled_already {
                                continue;
                            }

                            let save_req = SharedListSaveRequest {
                                sid,
                                short_lid: &short,
                                row_key: k,
                                row_epoch: epoch,
                                save_key: &save_key,
                                save_epoch,
                                cat_list_keys: category_list_keys.get(sid),
                                floor,
                                expected_rev: rev,
                                expected_gen: gen,
                                base_for_merge: cached_base,
                                to_upload: &to_upload,
                                orig_pending: &pend,
                                now,
                            };
                            match save_shared_list_with_retry(
                                ctx.client,
                                ctx.token,
                                ctx.folder,
                                &save_req,
                            ) {
                                SharedSaveOutcome::Saved {
                                    content: saved_c,
                                    revision: saved_rev,
                                    generation: saved_gen,
                                    overflow,
                                    clashes,
                                    retried,
                                } => {
                                    let final_overflow =
                                        if retried { overflow } else { pre_overflow };
                                    if clashes > 0 {
                                        notices.push(format!(
                                            "Someone else changed the same item in the shared list {short} while your edit was waiting, so your text was kept in the trash to restore."
                                        ));
                                    }
                                    let rescue = OverflowRescue {
                                        sid,
                                        short_lid: &short,
                                        cloud_content: &saved_c,
                                        overflow: &final_overflow,
                                        now,
                                    };
                                    if rescue_shared_overflow(
                                        ctx.folder, &rescue, workspace, notices,
                                    ) {
                                        *rescue_ws_changed = true;
                                    }
                                    let mut updated_row = lrow_val.clone();
                                    if let Some(o) = updated_row.as_object_mut() {
                                        o.insert(
                                            "revision".to_string(),
                                            Value::String(saved_rev.clone()),
                                        );
                                        o.insert(
                                            "generation".to_string(),
                                            Value::from(saved_gen),
                                        );
                                        o.insert("epoch".to_string(), Value::from(save_epoch));
                                    }
                                    out.rows.insert(sid.clone(), updated_row);
                                    let meta = SharedRecordMeta {
                                        revision: &saved_rev,
                                        generation: saved_gen,
                                        epoch: save_epoch,
                                        role: &cached_role,
                                        key: &save_key,
                                    };
                                    put_clean_shared_record(&store, sid, &saved_c, &meta);
                                    out.keys
                                        .insert(sid.clone(), (save_key.clone(), save_epoch));
                                    out.save_keys.insert(sid.clone(), (save_key, save_epoch));
                                    if let Some(r) = cached_role.clone() {
                                        out.roles.insert(sid.clone(), r);
                                    }
                                    out.contents.insert(sid.clone(), saved_c);
                                    continue;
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
                                    notices.push(format!(
                                        "The waiting change to the shared list {short} could not be combined with changes made since, so it was not kept. This computer’s copy is in {backup_path}."
                                    ));
                                    let rescue = OverflowRescue {
                                        sid,
                                        short_lid: &short,
                                        cloud_content: &cloud,
                                        overflow: &overflow,
                                        now,
                                    };
                                    if rescue_shared_overflow(
                                        ctx.folder, &rescue, workspace, notices,
                                    ) {
                                        *rescue_ws_changed = true;
                                    }
                                    let mut updated_row = lrow_val.clone();
                                    if let Some(o) = updated_row.as_object_mut() {
                                        o.insert(
                                            "revision".to_string(),
                                            Value::String(saved_rev.clone()),
                                        );
                                        o.insert(
                                            "generation".to_string(),
                                            Value::from(saved_gen),
                                        );
                                        o.insert("epoch".to_string(), Value::from(adopted_ep));
                                    }
                                    out.rows.insert(sid.clone(), updated_row);
                                    let meta = SharedRecordMeta {
                                        revision: &saved_rev,
                                        generation: saved_gen,
                                        epoch: adopted_ep,
                                        role: &cached_role,
                                        key: &adopted_key,
                                    };
                                    put_clean_shared_record(&store, sid, &cloud, &meta);
                                    out.keys.insert(sid.clone(), (adopted_key, adopted_ep));
                                    if let Some(r) = cached_role.clone() {
                                        out.roles.insert(sid.clone(), r);
                                    }
                                    out.contents.insert(sid.clone(), cloud);
                                    continue;
                                }
                                SharedSaveOutcome::PendingKept { .. } => {
                                    // Preserve existing pending + base record untouched and mark list unavailable
                                    stuck_sids.insert(sid.clone());
                                    continue;
                                }
                                SharedSaveOutcome::Refused42501 => {
                                    store.remove(sid);
                                    notices.push(format!(
                                        "The server refused the changes to the shared list {short} that earlier commands left waiting on this computer, so they are not in the list. The list is read again with the next command."
                                    ));
                                }
                            }
                        }

                        // The server's copy decides: one that can't be opened or read leaves the list unavailable,
                        // never shown or saved from what this computer kept.
                        content = None;
                        if let Some(dec) =
                            decrypt_and_read_list_row(k, sid, &lrow, epoch, floor, now)
                        {
                            out.keys.insert(sid.clone(), (k.clone(), dec.epoch));
                            content = Some(dec.content.clone());
                            let meta = SharedRecordMeta {
                                revision: &dec.revision,
                                generation: dec.generation,
                                epoch: dec.epoch,
                                role: &cached_role,
                                key: k,
                            };
                            put_clean_shared_record(&store, sid, &dec.content, &meta);
                        }
                    }
                }
            }
        }

        if let Some(k) = list_key {
            out.keys.entry(sid.clone()).or_insert((k.clone(), epoch_val));
            if *in_cat {
                let sc_id = pin.category.as_deref().unwrap_or("");
                let target_ep = cat_epochs.get(sc_id).copied().unwrap_or(epoch_val);
                if target_ep > epoch_val {
                    if let Some(nk) = category_list_keys
                        .get(sid)
                        .and_then(|km| km.get(&target_ep.to_string()))
                        .and_then(|ks| import_list_key(ks))
                    {
                        out.save_keys.entry(sid.clone()).or_insert((nk, target_ep));
                    }
                }
            }
            out.save_keys.entry(sid.clone()).or_insert((k, epoch_val));
        }
        if let Some(r) = cached_role {
            out.roles.insert(sid.clone(), r);
        }
        if !stuck_sids.contains(sid) {
            if let Some(c) = content {
                out.contents.insert(sid.clone(), c);
            }
        }
    }
    out.cat_list_keys = category_list_keys;

    // 3. Populate hydrated list tasks/name/kind and surface shared-list deleted items into board trash
    let mut shared_trash: Vec<TrashEntry> = Vec::new();
    for cat in &mut workspace.categories {
        let cat_id = cat.id.clone();
        for list in &mut cat.lists {
            if let Some(ref sid) = list.shared_id {
                if stuck_sids.contains(sid) {
                    list.tasks = Vec::new();
                    list.unavailable = Some(UNAVAILABLE_MSG.to_string());
                    continue;
                }
                if let Some(content) = out.contents.get(sid) {
                    if let Some(name) = content.get("name").and_then(|v| v.as_str()) {
                        list.name = name.to_string();
                    }
                    list.kind = content
                        .get("kind")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string());
                    if let Some(tasks_val) = content.get("tasks") {
                        if let Ok(mut tasks) =
                            serde_json::from_value::<Vec<Item>>(tasks_val.clone())
                        {
                            if let Some(ref rems) = list.reminders {
                                for task in &mut tasks {
                                    if let Some(rval) = rems.get(&task.id) {
                                        if let Ok(r) = serde_json::from_value(rval.clone()) {
                                            task.reminder = Some(r);
                                        }
                                    }
                                }
                            }
                            list.tasks = tasks;
                        }
                    }
                    if let Some(del_arr) = content.get("trash").and_then(|v| v.as_array()) {
                        for d in del_arr {
                            if let Some(ent) = d.get("entity") {
                                let children = d
                                    .get("children")
                                    .and_then(|c| serde_json::from_value(c.clone()).ok());
                                let deleted = d.get("deleted").and_then(|v| v.as_i64());
                                let index =
                                    d.get("index").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
                                shared_trash.push(TrashEntry {
                                    kind: "task".to_string(),
                                    entity: ent.clone(),
                                    index,
                                    category_id: Some(cat_id.clone()),
                                    list_id: Some(list.id.clone()),
                                    children,
                                    deleted,
                                    shared: Some(sid.clone()),
                                    replaced: d.get("replaced").cloned(),
                                    ..Default::default()
                                });
                            }
                        }
                    }
                    list.unavailable = None;
                } else {
                    list.tasks = Vec::new();
                    list.unavailable = Some(UNAVAILABLE_MSG.to_string());
                }
            }
        }
    }
    if !shared_trash.is_empty() {
        workspace.trash.retain(|e| e.shared.is_none());
        workspace.trash.extend(shared_trash);
        workspace.trash.sort_by_key(|e| e.deleted.unwrap_or(0));
    }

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
