use super::account::read_account;
use super::cache::{read_local_store, store_content_eq, write_local_store};
use super::{LocalStore, SyncBase};
use crate::runtime::{hold, runtime};
use noticas_core::crypto::trusted_stamp;
use noticas_core::model::{split_board, transition, List, Workspace};
use noticas_core::reminders::now_unix_ms;
use noticas_core::seeded::random_uuid;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::path::Path;

pub(super) fn same_except_selected(a: &Workspace, b: &Workspace) -> bool {
    a.version == b.version
        && a.haptics == b.haptics
        && a.categories == b.categories
        && a.trash == b.trash
}

/// A network round with this device's copy: while it lasts, edits are noted to be made again on its result.
pub(crate) struct LongRound {
    _gate: std::sync::MutexGuard<'static, ()>,
}

impl Drop for LongRound {
    fn drop(&mut self) {
        *hold(&runtime().journal) = None;
    }
}

pub(crate) fn begin_long() -> LongRound {
    LongRound {
        _gate: hold(&runtime().long_gate),
    }
}

/// This device's copy as a network round starts with it: edits from here on are noted.
pub(crate) fn read_for_long(dir: &Path) -> Option<LocalStore> {
    let _l = hold(&runtime().store_lock);
    *hold(&runtime().journal) = Some(Vec::new());
    read_local_store(dir)
}

pub(super) fn note_edit(action: &Value, now: i64) {
    if let Some(j) = hold(&runtime().journal).as_mut() {
        j.push((action.clone(), now));
    }
}

fn collect_action_ids(action: &Value) -> Vec<&str> {
    [
        "listId",
        "targetListId",
        "id",
        "parentId",
        "targetCategoryId",
        "categoryId",
    ]
    .into_iter()
    .filter_map(|k| action.get(k).and_then(|v| v.as_str()).filter(|s| !s.is_empty()))
    .collect()
}

fn affected_lists_for_action<'a>(ws: &'a Workspace, action: &Value) -> Vec<&'a List> {
    let ids = collect_action_ids(action);
    if ids.is_empty() {
        return Vec::new();
    }
    let mut lists = Vec::new();
    for cat in &ws.categories {
        let cat_hit = ids.iter().any(|id| *id == cat.id);
        for list in &cat.lists {
            let list_hit = cat_hit
                || ids.iter().any(|id| *id == list.id)
                || list.tasks.iter().any(|t| ids.iter().any(|id| *id == t.id));
            if list_hit {
                lists.push(list);
            }
        }
    }
    lists
}

fn preserve_failed_replay_edits(
    dir: &Path,
    disk_ws: Option<&Workspace>,
    failed: &[Value],
) -> Result<(), String> {
    let acc = read_account(dir)
        .ok_or_else(|| "Cannot save recovery copy without an active account.".to_string())?;
    let ws = disk_ws.ok_or_else(|| {
        "Cannot save recovery copy: previous local workspace is missing.".to_string()
    })?;
    let now = trusted_stamp(now_unix_ms());
    let mut seen_list_ids: HashSet<String> = HashSet::new();
    let mut kept_any = false;
    for action in failed {
        for list in affected_lists_for_action(ws, action) {
            if seen_list_ids.insert(list.id.clone()) {
                if !crate::recovery::keep(dir, &acc.id, list, now) {
                    return Err(
                        "Could not save a recovery copy of changes made during sync.".to_string(),
                    );
                }
                kept_any = true;
            }
        }
    }
    if !kept_any {
        let rev = random_uuid();
        if !crate::recovery::keep_workspace(
            dir,
            &acc.id,
            "device",
            &rev,
            &split_board(ws).0,
            now,
            Some("sync-replay"),
        ) {
            return Err("Could not save a recovery copy of changes made during sync.".to_string());
        }
    }
    Ok(())
}

/// Saves a network round's copy, with the edits made since it read this device's copy made again on top.
pub(crate) fn commit_store(dir: &Path, store: &mut LocalStore) -> Result<(), String> {
    commit_store_inner(dir, store, None).map(|_| ())
}

/// Saves only when `store` differs from `before` or the edit journal received edits during the round.
/// Returns `Ok(true)` if `workspace.json` was written, `Ok(false)` if unchanged.
pub(crate) fn commit_store_if_changed(
    dir: &Path,
    store: &mut LocalStore,
    before: &LocalStore,
) -> Result<bool, String> {
    commit_store_inner(dir, store, Some(before))
}

fn commit_store_inner(
    dir: &Path,
    store: &mut LocalStore,
    before_opt: Option<&LocalStore>,
) -> Result<bool, String> {
    let _l = hold(&runtime().store_lock);
    let edits: Vec<(Value, i64)> = hold(&runtime().journal)
        .as_mut()
        .map(std::mem::take)
        .unwrap_or_default();
    if edits.is_empty() {
        if let Some(before) = before_opt {
            if store_content_eq(store, before) {
                return Ok(false);
            }
        }
    }
    if !edits.is_empty() {
        let disk_before = read_local_store(dir);
        let before = store.workspace.clone();
        let mut ws = before.clone();
        let mut failed: Vec<Value> = Vec::new();
        for (action, now) in &edits {
            match transition(&ws, action, *now) {
                Ok(next) => ws = next,
                Err(_) => {
                    if action.get("type").and_then(|v| v.as_str()) != Some("category.select") {
                        failed.push(action.clone());
                    }
                }
            }
        }
        if !failed.is_empty() {
            if let Err(why) = preserve_failed_replay_edits(
                dir,
                disk_before.as_ref().map(|s| &s.workspace),
                &failed,
            ) {
                crate::sharing::push_notice(json!({
                    "message": "Changes made during sync could not be applied, and a recovery copy could not be saved. Your previous device workspace has been left untouched.",
                    "copies": false,
                }));
                return Err(why);
            }
            crate::sharing::push_notice(json!({
                "message": "Some changes made during sync could not be applied automatically. A copy from your device was saved in Recovery copies.",
                "copies": true,
            }));
        }
        if !same_except_selected(&ws, &before) {
            if store.base.is_none() {
                if let Some(rev) = &store.revision {
                    store.base = Some(SyncBase {
                        revision: rev.clone(),
                        workspace: split_board(&before).0,
                    });
                }
            }
            crate::images::note_change(dir, &before, &ws);
            store.pending = true;
        }
        store.workspace = ws;
    }
    write_local_store(dir, store)?;
    Ok(true)
}

/// Gives an action that makes new items its IDs up front, so making it again on top of a sync's result gives the
/// same items the same IDs for any edits that followed.
pub(super) fn stamp_replay_ids(ws: &Workspace, action: &mut Value) {
    let Some(obj) = action.as_object_mut() else {
        return;
    };
    let kind = obj.get("type").and_then(|v| v.as_str()).unwrap_or("");
    match kind {
        "category.add" | "list.add" | "task.add" | "task.subtask.add" => {
            let missing = obj.get("id").and_then(|v| v.as_str()).unwrap_or("").is_empty();
            if missing {
                obj.insert("id".to_string(), Value::String(random_uuid()));
            }
        }
        "task.toggle" => {
            let tid = obj
                .get("id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            if !tid.is_empty() {
                for cat in &ws.categories {
                    for list in &cat.lists {
                        if let Some(t) = list.tasks.iter().find(|t| t.id == tid) {
                            if !t.done && t.reminder.is_some() {
                                if obj
                                    .get("nextId")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("")
                                    .is_empty()
                                {
                                    obj.insert("nextId".to_string(), Value::String(random_uuid()));
                                }
                                if obj.get("nextSubtaskIds").is_none() {
                                    let n = list
                                        .tasks
                                        .iter()
                                        .filter(|c| c.parent_id.as_deref() == Some(tid.as_str()))
                                        .count();
                                    if n > 0 {
                                        let ids: Vec<Value> =
                                            (0..n).map(|_| Value::String(random_uuid())).collect();
                                        obj.insert("nextSubtaskIds".to_string(), Value::Array(ids));
                                    }
                                }
                            }
                            return;
                        }
                    }
                }
            }
        }
        _ => {}
    }
}
