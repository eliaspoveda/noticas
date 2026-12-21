use super::{
    apply_preserving_selection, chosen_place, delete_output, parse_args, resolve_ref, CmdEnv,
    ExecResult,
};
use crate::format::{pick, short_ids, short_of};
use noticas_core::model::{
    is_shared_category, is_shared_list, suggest_category_icon, transition, CATEGORY_ICONS,
};
use noticas_core::seeded::random_uuid;
use serde_json::{json, Map, Value};

pub(super) fn run(env: CmdEnv<'_>) -> Result<ExecResult, String> {
    let CmdEnv { state, ctx, cmd, rest, usage, now, ids, all_cats, .. } = env;
    match cmd {
        "category add" => {
            let p = parse_args(rest, &[], &["icon", "as"], usage)?;
            if p.positionals.len() != 1 {
                return Err(format!("Usage: noticas {usage}"));
            }
            let name = &p.positionals[0];
            let icon = if let Some(ic) = p.values.get("icon") {
                if !CATEGORY_ICONS.contains(&ic.as_str()) {
                    return Err(format!("Choose an icon from: {}.", CATEGORY_ICONS.join(", ")));
                }
                ic.clone()
            } else {
                suggest_category_icon(name).to_string()
            };
            let new_id = random_uuid();
            let next = apply_preserving_selection(
                state,
                &json!({ "type": "category.add", "id": new_id, "name": name, "icon": icon }),
                now,
            )?;
            if let Some(ref mut allowed) = ctx.scope {
                allowed.push(new_id.clone());
            }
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
        "category edit" => {
            let p = parse_args(rest, &[], &["name", "icon"], usage)?;
            if p.positionals.len() != 1 {
                return Err(format!("Usage: noticas {usage}"));
            }
            if !p.values.contains_key("name") && !p.values.contains_key("icon") {
                return Err("Give a new --name or --icon.".to_string());
            }
            let r = resolve_ref(&p.positionals[0], &ctx.names)?;
            let (cid, cat) = pick(all_cats, r, "category")?;
            if is_shared_category(cat) {
                let scid = short_of(ids, cid);
                return Err(format!(
                    "The shared category {scid} is shared with other people, so here only the tasks and notes in its lists can be changed. Rename it, and add, rename, move or reorder its lists, in the Noticas app."
                ));
            }
            let mut act = Map::new();
            act.insert("type".to_string(), Value::String("category.rename".to_string()));
            act.insert("id".to_string(), Value::String(cid.clone()));
            if let Some(n) = p.values.get("name") {
                act.insert("name".to_string(), Value::String(n.clone()));
            }
            if let Some(ic) = p.values.get("icon") {
                if !CATEGORY_ICONS.contains(&ic.as_str()) {
                    return Err(format!("Choose an icon from: {}.", CATEGORY_ICONS.join(", ")));
                }
                act.insert("icon".to_string(), Value::String(ic.clone()));
            }
            let next = apply_preserving_selection(state, &Value::Object(act), now)?;
            Ok(ExecResult {
                state: next,
                output: json!({ "ok": true }),
                changed: true,
            })
        }
        "category move" => {
            let p = parse_args(rest, &["first", "last"], &["before", "after"], usage)?;
            if p.positionals.len() != 1 {
                return Err(format!("Usage: noticas {usage}"));
            }
            let Some(where_val) = chosen_place(&p)? else {
                return Err("Say where: --before <id>, --after <id>, --first or --last.".to_string());
            };
            let r = resolve_ref(&p.positionals[0], &ctx.names)?;
            let (cid, _) = pick(all_cats, r, "category")?;
            let mut act = Map::new();
            act.insert("type".to_string(), Value::String("category.move".to_string()));
            act.insert("id".to_string(), Value::String(cid.clone()));
            match where_val {
                "before" => {
                    let br = resolve_ref(&p.values["before"], &ctx.names)?;
                    let (bid, _) = pick(all_cats, br, "category")?;
                    if bid == cid {
                        return Err("--before takes another category.".to_string());
                    }
                    act.insert("before".to_string(), Value::String(bid.clone()));
                }
                "after" => {
                    let ar = resolve_ref(&p.values["after"], &ctx.names)?;
                    let (aid, _) = pick(all_cats, ar, "category")?;
                    if aid == cid {
                        return Err("--after takes another category.".to_string());
                    }
                    act.insert("after".to_string(), Value::String(aid.clone()));
                }
                "first" => {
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
        "category archive" | "category unarchive" => {
            let p = parse_args(rest, &[], &[], usage)?;
            if p.positionals.len() != 1 {
                return Err(format!("Usage: noticas {usage}"));
            }
            let r = resolve_ref(&p.positionals[0], &ctx.names)?;
            let (cid, _) = pick(all_cats, r, "category")?;
            // Archiving is the person's own, so a shared category can be archived too: it hides it for them alone.
            // The open category, archived, gives way to the one beside it, as in the app.
            let action = json!({ "type": if cmd == "category archive" { "category.archive" } else { "category.unarchive" }, "id": cid });
            let next = if cmd == "category archive" {
                transition(state, &action, now).map_err(|e| e.to_string())?
            } else {
                apply_preserving_selection(state, &action, now)?
            };
            Ok(ExecResult {
                state: next,
                output: json!({ "ok": true }),
                changed: true,
            })
        }
        "category delete" => {
            let p = parse_args(rest, &[], &[], usage)?;
            if p.positionals.len() != 1 {
                return Err(format!("Usage: noticas {usage}"));
            }
            let r = resolve_ref(&p.positionals[0], &ctx.names)?;
            let (cid, cat) = pick(all_cats, r, "category")?;
            if is_shared_category(cat) {
                let scid = short_of(ids, cid);
                return Err(format!(
                    "The shared category {scid} is shared with other people, so it can’t be deleted here. Delete it in the Noticas app, for you or for everyone."
                ));
            }
            if cat.lists.iter().any(is_shared_list) {
                return Err(format!(
                    "“{}” holds a list you share with other people, so it can’t be deleted here. Move the shared list to another category first, or delete the category in the Noticas app, which asks what happens to each shared list.",
                    cat.name
                ));
            }
            let next = apply_preserving_selection(state, &json!({ "type": "category.delete", "id": cid }), now)?;
            let out = delete_output(state, &next);
            Ok(ExecResult {
                state: next,
                output: out,
                changed: true,
            })
        }
        _ => Err(format!("Unknown command \"{cmd}\". Run `noticas help` for the list.")),
    }
}
