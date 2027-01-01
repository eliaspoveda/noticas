use super::{
    apply_preserving_selection, check_shared_list_editable, parse_args, resolve_ref, CmdEnv,
    ExecResult,
};
use crate::format::{
    describe_category, describe_list, describe_shared_list, describe_single_item,
    describe_trash_entry, describe_workspace, pick, short_of, ShowOptions, SHARED_NOTE,
};
use noticas_core::model::{
    is_note, is_shared_category, is_shared_list, search_tasks, Workspace,
};
use serde_json::{json, Map, Value};

pub(super) fn run(env: CmdEnv<'_>) -> Result<ExecResult, String> {
    let CmdEnv { state, ctx, cmd, rest, usage, now, ids, vis_cats, all_cats, all_lists, all_items } = env;
    match cmd {
        "show" => {
            let p = parse_args(rest, &["completed", "brief", "outline"], &[], usage)?;
            if p.positionals.len() > 1 {
                return Err(format!("Usage: noticas {usage}"));
            }
            let opts = ShowOptions {
                completed: *p.flags.get("completed").unwrap_or(&false),
                brief: *p.flags.get("brief").unwrap_or(&false),
                outline: *p.flags.get("outline").unwrap_or(&false),
            };
            if p.positionals.is_empty() {
                let out = describe_workspace(vis_cats, ids, opts, &ctx.about);
                return Ok(ExecResult {
                    state: state.clone(),
                    output: out,
                    changed: false,
                });
            }
            let r = resolve_ref(&p.positionals[0], &ctx.names)?;
            let mut any: Vec<(String, u8)> = Vec::new();
            for (id, _) in all_cats {
                any.push((id.clone(), 0));
            }
            for (id, _) in all_lists {
                any.push((id.clone(), 1));
            }
            for (id, _) in all_items {
                any.push((id.clone(), 2));
            }
            let (full_id, kind) = pick(&any, r, "category, list, task or note")?;
            let out = match *kind {
                0 => {
                    let (_, cat) = all_cats
                        .iter()
                        .find(|(id, _)| id == full_id)
                        .ok_or_else(|| "Category not found.".to_string())?;
                    let mut v = describe_category(cat, ids, opts, &ctx.about);
                    if is_shared_category(cat) || cat.lists.iter().any(is_shared_list) {
                        if let Some(obj) = v.as_object_mut() {
                            obj.insert("note".to_string(), Value::String(SHARED_NOTE.to_string()));
                        }
                    }
                    v
                }
                1 => {
                    let (_, (cat, list)) = all_lists
                        .iter()
                        .find(|(id, _)| id == full_id)
                        .ok_or_else(|| "List not found.".to_string())?;
                    let mut v = describe_list(list, ids, opts, &ctx.about);
                    if let Some(obj) = v.as_object_mut() {
                        if is_shared_list(list) {
                            obj.insert("note".to_string(), Value::String(SHARED_NOTE.to_string()));
                        }
                        obj.insert(
                            "category".to_string(),
                            json!({ "id": short_of(ids, &cat.id), "name": cat.name }),
                        );
                    }
                    v
                }
                _ => {
                    if opts.outline {
                        return Err(
                            "--outline applies to the workspace, a category, or a list, not a single task or note."
                                .to_string(),
                        );
                    }
                    let (_, (cat, list, item)) = all_items
                        .iter()
                        .find(|(id, _)| id == full_id)
                        .ok_or_else(|| "Item not found.".to_string())?;
                    describe_single_item(item, list, cat, ids, &ctx.about)
                }
            };
            Ok(ExecResult {
                state: state.clone(),
                output: out,
                changed: false,
            })
        }
        "search" => {
            let p = parse_args(rest, &[], &[], usage)?;
            if p.positionals.is_empty() {
                return Err(format!("Usage: noticas {usage}"));
            }
            let query = p.positionals.join(" ");
            let scoped_ws = Workspace {
                version: state.version,
                categories: vis_cats.iter().map(|c| (*c).clone()).collect(),
                selected_id: state.selected_id.clone(),
                haptics: state.haptics,
                trash: Vec::new(),
                ..Default::default()
            };
            let hits = search_tasks(&scoped_ws, &query);
            let out: Vec<Value> = hits
                .into_iter()
                .filter_map(|h| {
                    let (_, (cat, list, item)) = all_items.iter().find(|(id, _)| id == &h.task_id)?;
                    let mut obj = Map::new();
                    obj.insert("id".to_string(), Value::String(short_of(ids, &item.id)));
                    // As `show` reports it.
                    let kind = if is_note(item) { "note" } else { "task" };
                    obj.insert("kind".to_string(), Value::String(kind.to_string()));
                    if !item.title.is_empty() {
                        obj.insert("title".to_string(), Value::String(item.title.clone()));
                    }
                    if !h.excerpt.is_empty() {
                        obj.insert("excerpt".to_string(), Value::String(h.excerpt));
                    }
                    if item.done {
                        obj.insert("done".to_string(), Value::Bool(true));
                    }
                    let mut lobj = Map::new();
                    lobj.insert("id".to_string(), Value::String(short_of(ids, &list.id)));
                    lobj.insert("name".to_string(), Value::String(list.name.clone()));
                    if let Some(sh) = describe_shared_list(list, &ctx.about) {
                        lobj.insert("shared".to_string(), sh);
                    }
                    obj.insert("list".to_string(), Value::Object(lobj));
                    obj.insert(
                        "category".to_string(),
                        json!({ "id": short_of(ids, &cat.id), "name": cat.name }),
                    );
                    Some(Value::Object(obj))
                })
                .collect();
            Ok(ExecResult {
                state: state.clone(),
                output: Value::Array(out),
                changed: false,
            })
        }
        "trash" => {
            let p = parse_args(rest, &[], &[], usage)?;
            if !p.positionals.is_empty() {
                return Err(format!("Usage: noticas {usage}"));
            }
            let out: Vec<Value> = state
                .trash
                .iter()
                .rev()
                .filter(|e| {
                    let Some(ref allowed) = ctx.scope else {
                        return true;
                    };
                    if e.kind == "category" {
                        e.entity
                            .get("id")
                            .and_then(|v| v.as_str())
                            .is_some_and(|id| allowed.iter().any(|a| a == id))
                    } else {
                        e.category_id
                            .as_deref()
                            .is_some_and(|cid| allowed.iter().any(|a| a == cid))
                    }
                })
                .map(|e| describe_trash_entry(e, vis_cats, ids))
                .collect();
            Ok(ExecResult {
                state: state.clone(),
                output: Value::Array(out),
                changed: false,
            })
        }
        "restore" => {
            let p = parse_args(rest, &[], &[], usage)?;
            if p.positionals.len() > 1 {
                return Err(format!("Usage: noticas {usage}"));
            }
            let visible_trash: Vec<(String, &noticas_core::model::TrashEntry)> = state
                .trash
                .iter()
                .filter(|e| {
                    let Some(ref allowed) = ctx.scope else {
                        return true;
                    };
                    if e.kind == "category" {
                        e.entity
                            .get("id")
                            .and_then(|v| v.as_str())
                            .is_some_and(|id| allowed.iter().any(|a| a == id))
                    } else {
                        e.category_id
                            .as_deref()
                            .is_some_and(|cid| allowed.iter().any(|a| a == cid))
                    }
                })
                .filter_map(|e| {
                    let id = e.entity.get("id").and_then(|v| v.as_str())?.to_string();
                    Some((id, e))
                })
                .collect();
            if visible_trash.is_empty() {
                return Err("The trash is empty.".to_string());
            }
            let (target_id, entry) = if p.positionals.is_empty() {
                let last = visible_trash
                    .last()
                    .ok_or_else(|| "The trash is empty.".to_string())?;
                if last.1.shared.is_some() {
                    let sid = short_of(ids, &last.0);
                    return Err(format!(
                        "The latest deletion is from a shared list, where someone else may have deleted it. To restore it, give its ID: `noticas restore {sid}`."
                    ));
                }
                (last.0.clone(), last.1)
            } else {
                let r = resolve_ref(&p.positionals[0], &ctx.names)?;
                let picked = pick(&visible_trash, r, "deleted item")?;
                (picked.0.clone(), picked.1)
            };
            // Refuse restoring a deleted list into a shared category
            if entry.kind == "list" {
                if let Some(ref cid) = entry.category_id {
                    if let Some(cat) = state.categories.iter().find(|c| &c.id == cid) {
                        if is_shared_category(cat) {
                            let scid = short_of(ids, &cat.id);
                            return Err(format!(
                                "The shared category {scid} is shared with other people, so here only the tasks and notes in its lists can be changed. Rename it, and add, rename, move or reorder its lists, in the Noticas app."
                            ));
                        }
                    }
                }
            }
            if let Some(ref sid) = entry.shared {
                if let Some(list) = state
                    .categories
                    .iter()
                    .flat_map(|c| c.lists.iter())
                    .find(|l| l.shared_id.as_deref() == Some(sid.as_str()))
                {
                    check_shared_list_editable(list, ids, &ctx.about, false)?;
                }
            }
            let next = apply_preserving_selection(state, &json!({ "type": "undo", "id": target_id }), now)?;
            Ok(ExecResult {
                output: json!({ "restored": short_of(ids, &target_id) }),
                state: next,
                changed: true,
            })
        }
        _ => Err(format!("Unknown command \"{cmd}\". Run `noticas help` for the list.")),
    }
}
