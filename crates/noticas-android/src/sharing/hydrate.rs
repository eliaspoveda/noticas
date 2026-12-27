use super::hydrate_categories::{category_lost, hydrate_shared_categories, CategoryHydrationState};
use super::hydrate_lists::{hydrate_shared_lists, ListHydrationState, PostMergeNoticeCtx};
use super::rotation::{rotate_shared_category_key, rotate_shared_list_key};
use super::{push_notice, RemoteCtx, ShareCtx, ShareSession};
use crate::LocalStore;
use noticas_core::model::{Item, List};
pub(super) use noticas_remote::shared_board::moved_into;
use noticas_remote::shared_board::{
    find_cat_by_shared_id, gone_message, replace_shared_trash_on_board, LocalSharedSnapshot,
};
use noticas_remote::{SharedCategoryRow, SharedListRow};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

pub fn hydrate_and_sync_shared(
    session: &ShareSession<'_>,
    store: &mut LocalStore,
    snapshot: &LocalSharedSnapshot,
    now: i64,
) -> bool {
    hydrate_and_sync_shared_with_heads(session, store, snapshot, now, None).0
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
    let Ok(keys) = session.open_key_bundle() else {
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
                ctx.client
                    .get_shared_category_heads(ctx.token, &sc_ids)
                    .ok()
            } else {
                None
            };
            let lh = if has_shared_cats || has_shared_lists {
                ctx.client.get_shared_list_heads(ctx.token).ok()
            } else {
                None
            };
            (ch, lh)
        }
    };

    let cat_state = hydrate_shared_categories(&ctx, store, snapshot, &cat_heads, &list_heads);
    let list_state = hydrate_shared_lists(&ctx, store, snapshot, &cat_state, list_heads);
    reconcile_hydration_outcomes(&ctx.remote(), store, cat_state, list_state)
}

pub(super) fn emit_post_merge_notices(
    ctx: &ShareCtx<'_>,
    info: &PostMergeNoticeCtx<'_>,
    list: &List,
    clean: &Value,
) {
    let now = ctx.now;
    let snapshot = info.snapshot;
    let sid = info.sid;
    let prev_copy = info.prev_copy;
    let prev_tasks = info.prev_tasks;
    let clash_entries = info.clash_entries;
    let shown_name = info.shown_name;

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
            if let Ok(tasks) = serde_json::from_value::<Vec<Item>>(
                prev.get("tasks").cloned().unwrap_or(Value::Null),
            ) {
                let mut before = list.clone();
                before.tasks = tasks;
                let _ = crate::recovery::keep(ctx.dir, &ctx.acc.id, &before, now);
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
    let mut workspace_dirty = cat_state.workspace_dirty || list_state.workspace_dirty;

    if replace_shared_trash_on_board(&mut store.workspace, &list_state.shown_trash) {
        workspace_dirty = true;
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
        let mut removed_sids: Vec<String> = Vec::new();
        for cat in &mut store.workspace.categories {
            cat.lists.retain(|l| {
                let gone = list_state.gone_lists.contains(&l.id);
                if gone {
                    if let Some(sid) = &l.shared_id {
                        removed_sids.push(sid.clone());
                    }
                }
                !gone
            });
        }
        for sid in removed_sids {
            store.shared_lists.remove(&sid);
            store
                .workspace
                .trash
                .retain(|e| e.shared.as_deref() != Some(sid.as_str()));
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
        workspace_dirty |= category_lost(ctx.client, ctx.token, store, &ctx.acc.id, &sc_id);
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
