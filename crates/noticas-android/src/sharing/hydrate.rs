use super::rotation::{rotate_shared_category_key, rotate_shared_list_key};
use super::{
    find_cat_by_shared_id, gone_message, open_account_key_bundle, push_notice,
    LocalSharedSnapshot, RemoteCtx, ShareCtx, ShareSession,
};
use crate::LocalStore;
use noticas_core::model::{Item, List, TrashEntry};
use noticas_remote::{SharedCategoryRow, SharedListRow};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

pub(super) use super::hydrate_categories::{category_lost, hydrate_shared_categories};
use super::hydrate_categories::CategoryHydrationState;
pub(super) use super::hydrate_lists::{hydrate_shared_lists, moved_into, PostMergeNoticeCtx};
use super::hydrate_lists::ListHydrationState;
#[cfg(test)]
pub(super) use super::hydrate_categories::pick_promoted_category_list_id;

/// A shared list's deletions as the board's Recently deleted holds them.
pub(super) fn shared_trash_entries(
    content: &Value,
    cat_id: &str,
    list_id: &str,
    sid: &str,
) -> Vec<TrashEntry> {
    content
        .get("trash")
        .and_then(|t| serde_json::from_value::<Vec<TrashEntry>>(t.clone()).ok())
        .unwrap_or_default()
        .into_iter()
        .map(|mut e| {
            e.category_id = Some(cat_id.to_string());
            e.list_id = Some(list_id.to_string());
            e.shared = Some(sid.to_string());
            e
        })
        .collect()
}

/// Puts a shared list's contents on its pointer on the board, with this account's own reminders on its tasks.
pub(super) fn show_shared_content(list: &mut List, content: &Value) {
    if let Some(n) = content.get("name").and_then(|v| v.as_str()) {
        list.name = n.to_string();
    }
    // TEMPORARY, with convert_workspace_notes_lists: a pointer saved before lists held both kept the list's kind.
    list.extra.remove("kind");
    if let Some(tv) = content.get("tasks") {
        if let Ok(mut tasks) = serde_json::from_value::<Vec<Item>>(tv.clone()) {
            if let Some(ref mut rems) = list.reminders {
                // Drop personal reminders for tasks that were removed or completed remotely.
                let active_task_ids: HashSet<&str> = tasks
                    .iter()
                    .filter(|t| !t.done)
                    .map(|t| t.id.as_str())
                    .collect();
                rems.retain(|id, _| active_task_ids.contains(id.as_str()));
                for t in &mut tasks {
                    if let Some(rv) = rems.get(&t.id) {
                        if let Ok(r) = serde_json::from_value(rv.clone()) {
                            t.reminder = Some(r);
                        }
                    }
                }
                if rems.is_empty() {
                    list.reminders = None;
                }
            }
            list.tasks = tasks;
        }
    }
    list.unavailable = None;
}

pub fn hydrate_and_sync_shared(
    session: &ShareSession<'_>,
    store: &mut LocalStore,
    snapshot: &LocalSharedSnapshot,
    now: i64,
) -> bool {
    hydrate_and_sync_shared_with_confirmed(session, store, snapshot, now).0
}

pub(crate) fn hydrate_and_sync_shared_with_confirmed(
    session: &ShareSession<'_>,
    store: &mut LocalStore,
    snapshot: &LocalSharedSnapshot,
    now: i64,
) -> (bool, HashSet<String>) {
    hydrate_and_sync_shared_with_heads(session, store, snapshot, now, None)
}

pub(crate) fn hydrate_and_sync_shared_with_heads(
    session: &ShareSession<'_>,
    store: &mut LocalStore,
    snapshot: &LocalSharedSnapshot,
    now: i64,
    prefetched: Option<(
        HashMap<String, SharedCategoryRow>,
        HashMap<String, SharedListRow>,
    )>,
) -> (bool, HashSet<String>) {
    let Ok(keys) = open_account_key_bundle(session.acc, session.ws_key) else {
        return (false, HashSet::new());
    };
    let ctx = ShareCtx {
        dir: session.dir,
        acc: session.acc,
        ws_key: session.ws_key,
        keys: &keys,
        client: session.client,
        token: session.token,
        now,
    };

    let sc_ids: Vec<String> = store
        .workspace
        .categories
        .iter()
        .filter_map(|c| c.shared_category_id.clone())
        .collect();
    let has_shared_cats = !sc_ids.is_empty();
    let has_shared_lists = store
        .workspace
        .categories
        .iter()
        .any(|c| c.lists.iter().any(|l| l.shared_id.is_some()));

    let (cat_heads, list_heads) = match prefetched {
        Some((ch, lh)) => (Some(ch), Some(lh)),
        None => {
            let ch = if has_shared_cats {
                let q = format!(
                    "/rest/v1/noticas_shared_categories?id=in.({})&select=id,owner_id,epoch,revision,rotation_due",
                    sc_ids.join(",")
                );
                ctx.client
                    .rest_get(ctx.token, &q)
                    .ok()
                    .and_then(SharedCategoryRow::vec_from_value)
                    .map(|rows| {
                        rows.into_iter()
                            .filter_map(|r| Some((r.id.clone()?, r)))
                            .collect::<HashMap<String, SharedCategoryRow>>()
                    })
            } else {
                None
            };
            let lh = if has_shared_cats || has_shared_lists {
                ctx.client
                    .rest_get(
                        ctx.token,
                        "/rest/v1/noticas_shared_lists?select=id,owner_id,epoch,revision,rotation_due,category_id,deleted_at",
                    )
                    .ok()
                    .and_then(SharedListRow::vec_from_value)
                    .map(|rows| {
                        rows.into_iter()
                            .filter_map(|r| Some((r.id.clone()?, r)))
                            .collect::<HashMap<String, SharedListRow>>()
                    })
            } else {
                None
            };
            (ch, lh)
        }
    };

    // Pass 1: Hydrate and propagate edits for shared categories
    let cat_state = hydrate_shared_categories(&ctx, store, snapshot, &cat_heads, &list_heads);

    // Pass 2: Fetch list directory & hydrate/3-way-merge all shared lists
    let list_state = hydrate_shared_lists(&ctx, store, snapshot, &cat_state, list_heads);

    // Pass 3: Reconcile trash, overflow/beside lists, gone lists/categories, and key rotations
    reconcile_hydration_outcomes(&ctx.remote(), store, cat_state, list_state)
}


pub(super) fn emit_post_merge_notices(
    ctx: &ShareCtx<'_>,
    info: &PostMergeNoticeCtx<'_>,
    list: &List,
    clean: &Value,
) {
    let dir = ctx.dir;
    let acc = ctx.acc;
    let now = ctx.now;
    let snapshot = info.snapshot;
    let sid = info.sid;
    let prev_copy = info.prev_copy;
    let prev_tasks = info.prev_tasks;
    let clash_entries = info.clash_entries;
    let shown_name = info.shown_name;
    // Text of this device's that a newer edit made elsewhere replaced: it waits in Recently deleted, and the
    // person is told (shared-lists.js ownReplaced). A clash this device found itself has been said already.
    if let (Some(prev), Some((local, _))) = (prev_copy, snapshot.lists.get(sid)) {
        let had: HashSet<&str> = prev
            .get("trash")
            .and_then(|t| t.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|e| {
                        e.get("entity")
                            .and_then(|x| x.get("id"))
                            .and_then(|v| v.as_str())
                    })
                    .collect()
            })
            .unwrap_or_default();
        let arrived: Vec<String> = clean
            .get("trash")
            .and_then(|t| t.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|e| {
                        let rep = e.get("replaced")?;
                        let eid = e.get("entity")?.get("id")?.as_str()?;
                        if had.contains(eid) || clash_entries.contains(eid) {
                            return None;
                        }
                        let item = rep.get("id")?.as_str()?;
                        let field = rep.get("field")?.as_str()?;
                        let lost = e.get("entity")?.get(field)?.as_str()?;
                        let mine = local.tasks.iter().find(|t| t.id == item)?;
                        let wrote = if field == "title" {
                            &mine.title
                        } else {
                            &mine.details
                        };
                        (wrote == lost && !lost.trim().is_empty()).then(|| eid.to_string())
                    })
                    .collect()
            })
            .unwrap_or_default();
        if let Some(first) = arrived.first() {
            push_notice(json!({
                "message": format!("Your edit in “{shown_name}” was replaced by a newer one. You can get it back."),
                "replaced": first,
            }));
        }
    }
    // A change that takes away more than the list's trash can hold: the copy from before it is kept first.
    if let Some(prev) = prev_copy {
        let stays: HashSet<&str> = clean
            .get("tasks")
            .and_then(|t| t.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|x| x.get("id").and_then(|v| v.as_str()))
                    .collect()
            })
            .unwrap_or_default();
        if prev_tasks
            .iter()
            .filter(|id| !stays.contains(id.as_str()))
            .count()
            > noticas_core::model::TRASH_LIMIT
        {
            if let Ok(tasks) =
                serde_json::from_value::<Vec<Item>>(prev.get("tasks").cloned().unwrap_or(Value::Null))
            {
                let mut before = list.clone();
                before.tasks = tasks;
                let _ = crate::recovery::keep(dir, &acc.id, &before, now);
            }
            push_notice(json!({
                "message": format!("Many items were removed from “{shown_name}”. A copy from before is in Recovery copies.")
            }));
        }
    }
}

fn reconcile_hydration_outcomes(
    ctx: &RemoteCtx<'_>,
    store: &mut LocalStore,
    cat_state: CategoryHydrationState,
    mut list_state: ListHydrationState,
) -> (bool, HashSet<String>) {
    let acc = ctx.acc;
    let client = ctx.client;
    let token = ctx.token;
    let mut workspace_dirty = cat_state.workspace_dirty || list_state.workspace_dirty;

    if !list_state.shown_trash.is_empty() {
        let shown: HashSet<&str> = list_state
            .shown_trash
            .iter()
            .map(|(sid, _)| sid.as_str())
            .collect();
        let mut trash: Vec<TrashEntry> = store
            .workspace
            .trash
            .iter()
            .filter(|e| e.shared.as_deref().is_none_or(|sid| !shown.contains(sid)))
            .cloned()
            .collect();
        for (_, entries) in &list_state.shown_trash {
            trash.extend(entries.iter().cloned());
        }
        trash.sort_by_key(|e| e.deleted.unwrap_or(0));
        if trash != store.workspace.trash {
            store.workspace.trash = trash;
            workspace_dirty = true;
        }
    }
    for (next_to, beside) in list_state.beside_lists {
        if let Some(cat) = store
            .workspace
            .categories
            .iter_mut()
            .find(|c| c.lists.iter().any(|l| l.id == next_to))
        {
            let at = cat
                .lists
                .iter()
                .position(|l| l.id == next_to)
                .map_or(cat.lists.len(), |i| i + 1);
            cat.lists.insert(at, beside);
            workspace_dirty = true;
        }
    }
    for (name, titles) in &list_state.deleted_by_owner {
        let message = match moved_into(&store.workspace, name, titles) {
            Some(category) => Some(format!(
                "“{name}” moved into “{category}”, which is shared with you too."
            )),
            None => gone_message(name, false, "list_deleted", "", false),
        };
        if let Some(msg) = message {
            push_notice(json!({ "message": msg, "copies": false }));
        }
    }
    if !list_state.gone_lists.is_empty() {
        for cat in &mut store.workspace.categories {
            cat.lists.retain(|l| {
                let gone = list_state.gone_lists.contains(&l.id);
                if gone {
                    if let Some(sid) = &l.shared_id {
                        store.shared_lists.remove(sid);
                        store
                            .workspace
                            .trash
                            .retain(|e| e.shared.as_deref() != Some(sid.as_str()));
                    }
                }
                !gone
            });
        }
        workspace_dirty = true;
    }

    for sid in list_state.needs_rotation_after_handover {
        if rotate_shared_list_key(ctx, store, &sid, &[]).is_ok() {
            workspace_dirty = true;
            list_state.confirmed_lists.remove(&sid);
        }
    }
    for (sid, removed) in list_state.list_rotations {
        if rotate_shared_list_key(ctx, store, &sid, &removed).is_ok() {
            workspace_dirty = true;
            list_state.confirmed_lists.remove(&sid);
        }
    }
    for sc_id in cat_state.gone_categories {
        workspace_dirty |= category_lost(client, token, store, acc, &sc_id);
    }
    for (sc_id, removed) in cat_state.category_rotations {
        if rotate_shared_category_key(ctx, store, &sc_id, &removed).is_ok() {
            workspace_dirty = true;
            if let Some(cat) = find_cat_by_shared_id(&store.workspace, &sc_id) {
                for l in &cat.lists {
                    if let Some(ref sid) = l.shared_id {
                        list_state.confirmed_lists.remove(sid);
                    }
                }
            }
        }
    }

    (workspace_dirty, list_state.confirmed_lists)
}
