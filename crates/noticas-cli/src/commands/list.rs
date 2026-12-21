use super::{
    apply_preserving_selection, check_shared_list_editable, chosen_place, delete_output,
    parse_args, resolve_ref, CmdEnv, ExecResult,
};
use crate::format::{pick, short_ids, short_of};
use noticas_core::model::{is_shared_category, is_shared_list, Category, List};
use noticas_core::seeded::random_uuid;
use serde_json::{json, Map, Value};

pub(super) fn run(env: CmdEnv<'_>) -> Result<ExecResult, String> {
    let CmdEnv { state, ctx, cmd, rest, usage, now, ids, all_cats, all_lists, .. } = env;
    match cmd {
        "list add" => {
            let p = parse_args(rest, &[], &["as"], usage)?;
            if p.positionals.len() != 2 {
                return Err(format!("Usage: noticas {usage}"));
            }
            let cr = resolve_ref(&p.positionals[0], &ctx.names)?;
            let (cid, cat) = pick(all_cats, cr, "category")?;
            if is_shared_category(cat) {
                let scid = short_of(ids, cid);
                return Err(format!(
                    "The shared category {scid} is shared with other people, so here only the tasks and notes in its lists can be changed. Rename it, and add, rename, move or reorder its lists, in the Noticas app."
                ));
            }
            let new_id = random_uuid();
            let next = apply_preserving_selection(
                state,
                &json!({ "type": "list.add", "categoryId": cid, "id": new_id, "name": p.positionals[1] }),
                now,
            )?;
            if let Some(alias) = p.values.get("as") {
                ctx.names.insert(alias.clone(), new_id.clone());
            }
            let next_ids = short_ids(&next);
            Ok(ExecResult {
                output: json!({ "id": short_of(&next_ids, &new_id) }),
                state: next,
                changed: true,
            })
        }
        "list edit" => {
            let p = parse_args(rest, &[], &["name", "sort"], usage)?;
            if p.positionals.len() != 1 {
                return Err(format!("Usage: noticas {usage}"));
            }
            if !p.values.contains_key("name") && !p.values.contains_key("sort") {
                return Err("Give a new --name or --sort.".to_string());
            }
            let lr = resolve_ref(&p.positionals[0], &ctx.names)?;
            let (lid, (cat, list)) = pick(all_lists, lr, "list")?;
            if is_shared_category(cat) && p.values.contains_key("name") {
                let scid = short_of(ids, &cat.id);
                return Err(format!(
                    "The shared category {scid} is shared with other people, so here only the tasks and notes in its lists can be changed. Rename it, and add, rename, move or reorder its lists, in the Noticas app."
                ));
            }
            if is_shared_list(list) && p.values.contains_key("name") {
                check_shared_list_editable(list, ids, &ctx.about, false)?;
            }
            let mut next = state.clone();
            if let Some(name) = p.values.get("name") {
                next = apply_preserving_selection(&next, &json!({ "type": "list.rename", "id": lid, "name": name }), now)?;
            }
            if let Some(sort) = p.values.get("sort") {
                if !matches!(sort.as_str(), "manual" | "name" | "reminder") {
                    return Err("--sort is manual, name or reminder.".to_string());
                }
                next = apply_preserving_selection(&next, &json!({ "type": "list.sort", "id": lid, "sortOrder": sort }), now)?;
            }
            Ok(ExecResult {
                state: next,
                output: json!({ "ok": true }),
                changed: true,
            })
        }
        "list move" => {
            let p = parse_args(rest, &["first", "last"], &["category", "before", "after"], usage)?;
            if p.positionals.len() != 1 {
                return Err(format!("Usage: noticas {usage}"));
            }
            let where_opt = chosen_place(&p)?;
            if where_opt.is_none() && !p.values.contains_key("category") {
                return Err("Say where: --category <id>, --before <id>, --after <id>, --first or --last.".to_string());
            }
            let lr = resolve_ref(&p.positionals[0], &ctx.names)?;
            let (lid, (cat, _)) = pick(all_lists, lr, "list")?;
            let anchor: Option<(&Category, &List)> = match where_opt {
                Some("before") => {
                    let br = resolve_ref(&p.values["before"], &ctx.names)?;
                    let (_, cl) = pick(all_lists, br, "list")?;
                    Some(*cl)
                }
                Some("after") => {
                    let ar = resolve_ref(&p.values["after"], &ctx.names)?;
                    let (_, cl) = pick(all_lists, ar, "list")?;
                    Some(*cl)
                }
                _ => None,
            };
            let dest_cat: &Category = if let Some(c) = p.values.get("category") {
                let cr = resolve_ref(c, &ctx.names)?;
                let (_, tcat) = pick(all_cats, cr, "category")?;
                tcat
            } else if let Some((ac, _)) = anchor {
                ac
            } else {
                cat
            };
            if is_shared_category(cat) {
                let scid = short_of(ids, &cat.id);
                return Err(format!(
                    "The shared category {scid} is shared with other people, so here only the tasks and notes in its lists can be changed. Rename it, and add, rename, move or reorder its lists, in the Noticas app."
                ));
            }
            if is_shared_category(dest_cat) {
                let scid = short_of(ids, &dest_cat.id);
                return Err(format!(
                    "The shared category {scid} is shared with other people, so here only the tasks and notes in its lists can be changed. Rename it, and add, rename, move or reorder its lists, in the Noticas app."
                ));
            }
            let where_flag = where_opt.unwrap_or("position");
            if let Some((ac, al)) = anchor {
                if al.id == *lid || ac.id != dest_cat.id {
                    return Err(format!(
                        "--{where_flag} takes another list in the category it is moving to."
                    ));
                }
            }
            let mut act = Map::new();
            act.insert("type".to_string(), Value::String("list.move".to_string()));
            act.insert("id".to_string(), Value::String(lid.clone()));
            act.insert("categoryId".to_string(), Value::String(dest_cat.id.clone()));
            match (where_opt, anchor) {
                (Some("before"), Some((_, al))) => {
                    act.insert("before".to_string(), Value::String(al.id.clone()));
                }
                (Some("after"), Some((_, al))) => {
                    act.insert("after".to_string(), Value::String(al.id.clone()));
                }
                (Some("first"), _) => {
                    act.insert("first".to_string(), Value::Bool(true));
                }
                _ => {
                    act.insert("last".to_string(), Value::Bool(true));
                }
            }
            let next = apply_preserving_selection(state, &Value::Object(act), now)?;
            Ok(ExecResult {
                state: next,
                output: json!({ "ok": true }),
                changed: true,
            })
        }
        "list archive" | "list unarchive" => {
            let p = parse_args(rest, &[], &[], usage)?;
            if p.positionals.len() != 1 {
                return Err(format!("Usage: noticas {usage}"));
            }
            let lr = resolve_ref(&p.positionals[0], &ctx.names)?;
            let (lid, _) = pick(all_lists, lr, "list")?;
            // Archiving is the person's own, so a shared list can be archived too: it hides it for them alone.
            let action = json!({ "type": if cmd == "list archive" { "list.archive" } else { "list.unarchive" }, "id": lid });
            let next = apply_preserving_selection(state, &action, now)?;
            Ok(ExecResult {
                state: next,
                output: json!({ "ok": true }),
                changed: true,
            })
        }
        "list delete" => {
            let p = parse_args(rest, &[], &[], usage)?;
            if p.positionals.len() != 1 {
                return Err(format!("Usage: noticas {usage}"));
            }
            let lr = resolve_ref(&p.positionals[0], &ctx.names)?;
            let (lid, (cat, list)) = pick(all_lists, lr, "list")?;
            if is_shared_category(cat) {
                let scid = short_of(ids, &cat.id);
                return Err(format!(
                    "The shared category {scid} is shared with other people, so here only the tasks and notes in its lists can be changed. Rename it, and add, rename, move or reorder its lists, in the Noticas app."
                ));
            }
            if is_shared_list(list) {
                let sid = short_of(ids, lid);
                return Err(format!(
                    "The shared list {sid} is shared with other people, so it can only be deleted or left in the Noticas app."
                ));
            }
            let next = apply_preserving_selection(state, &json!({ "type": "list.delete", "id": lid }), now)?;
            let out = delete_output(state, &next);
            Ok(ExecResult {
                state: next,
                output: out,
                changed: true,
            })
        }
        "list clear-completed" => {
            let p = parse_args(rest, &[], &[], usage)?;
            if p.positionals.len() != 1 {
                return Err(format!("Usage: noticas {usage}"));
            }
            let lr = resolve_ref(&p.positionals[0], &ctx.names)?;
            let (lid, (_, list)) = pick(all_lists, lr, "list")?;
            if is_shared_list(list) {
                check_shared_list_editable(list, ids, &ctx.about, false)?;
            }
            let removed = list.tasks.iter().filter(|t| t.done).count();
            let next = if removed > 0 {
                apply_preserving_selection(state, &json!({ "type": "list.delete-completed", "id": lid }), now)?
            } else {
                state.clone()
            };
            let mut out = Map::new();
            out.insert("removed".to_string(), Value::from(removed));
            if removed > 0 {
                let note = if is_shared_list(list) {
                    "Completed tasks are removed for good, for everyone on the list, not moved to the trash."
                } else {
                    "Completed tasks are removed for good, not moved to the trash."
                };
                out.insert("note".to_string(), Value::String(note.to_string()));
            }
            Ok(ExecResult {
                state: next,
                output: Value::Object(out),
                changed: removed > 0,
            })
        }
        _ => Err(format!("Unknown command \"{cmd}\". Run `noticas help` for the list.")),
    }
}
