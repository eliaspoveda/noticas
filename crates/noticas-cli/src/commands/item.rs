use super::{
    apply_preserving_selection, build_reminder_value, check_shared_list_editable, chosen_place,
    delete_output, parse_args, resolve_ref, visible_categories, CmdEnv, ExecContext,
    ExecResult, ParsedArgs,
};
use crate::format::{pick, short_ids, short_of};
use noticas_core::model::{
    group_tasks, is_note, is_shared_list, task_children, Category, Item, List, Workspace,
};
use noticas_core::seeded::random_uuid;
use noticas_remote::local_time::wall_clock_ms;
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};

fn move_item_in_state(
    state: &Workspace,
    task_id: &str,
    p: &ParsedArgs,
    where_opt: Option<&str>,
    ctx: &ExecContext,
    ids: &HashMap<String, String>,
    now: i64,
) -> Result<Workspace, String> {
    let vis_cats = visible_categories(state, &ctx.scope);
    let all_lists: Vec<(String, (&Category, &List))> = vis_cats
        .iter()
        .flat_map(|c| c.lists.iter().map(move |l| (l.id.clone(), (*c, l))))
        .collect();
    let all_items: Vec<(String, (&Category, &List, &Item))> = vis_cats
        .iter()
        .flat_map(|c| {
            c.lists
                .iter()
                .flat_map(move |l| l.tasks.iter().map(move |t| (t.id.clone(), (*c, l, t))))
        })
        .collect();

    let (_, (_, src_list, task)) = all_items
        .iter()
        .find(|(id, _)| id == task_id)
        .ok_or_else(|| "Task not found.".to_string())?;
    if is_shared_list(src_list) {
        check_shared_list_editable(src_list, ids, &ctx.about, false)?;
    }

    let beside: Option<(&List, &Item)> = match where_opt {
        Some("before") => {
            let br = resolve_ref(&p.values["before"], &ctx.names)?;
            let (_, (_, l, t)) = pick(&all_items, br, "task or note")?;
            Some((*l, *t))
        }
        Some("after") => {
            let ar = resolve_ref(&p.values["after"], &ctx.names)?;
            let (_, (_, l, t)) = pick(&all_items, ar, "task or note")?;
            Some((*l, *t))
        }
        _ => None,
    };
    let under: Option<(&List, &Item)> = if let Some(pref) = p.values.get("subtask-of") {
        let pr = resolve_ref(pref, &ctx.names)?;
        let (_, (_, l, t)) = pick(&all_items, pr, "task or note")?;
        Some((*l, *t))
    } else {
        None
    };

    let target_list: &List = if let Some(lref) = p.values.get("list") {
        let lr = resolve_ref(lref, &ctx.names)?;
        let (_, (_, l)) = pick(&all_lists, lr, "list")?;
        l
    } else if let Some((l, _)) = under {
        l
    } else if let Some((l, _)) = beside {
        l
    } else {
        src_list
    };

    if is_shared_list(target_list) {
        check_shared_list_editable(target_list, ids, &ctx.about, false)?;
    }

    let children = task_children(&src_list.tasks, &task.id);
    let moving_ids: HashSet<&str> = std::iter::once(task.id.as_str())
        .chain(children.iter().map(|c| c.id.as_str()))
        .collect();
    let others: Vec<&Item> = target_list
        .tasks
        .iter()
        .filter(|other| !moving_ids.contains(other.id.as_str()))
        .collect();

    let where_flag = where_opt.unwrap_or("position");
    let anchor: Option<&Item> = beside.map(|(_, t)| t);
    if let Some(anc) = anchor {
        if !others.iter().any(|o| o.id == anc.id) {
            return Err(format!(
                "--{where_flag} takes another task or note in the list it is moving to."
            ));
        }
    }

    let index_among = |w: &str, anc: Option<&Item>| -> usize {
        if w == "first" {
            return 0;
        }
        if w == "last" {
            return others.len();
        }
        let idx = anc
            .and_then(|a| others.iter().position(|o| o.id == a.id))
            .unwrap_or(0);
        if w == "before" {
            idx
        } else {
            idx + 1
        }
    };

    // A note goes wherever it is put, as a note: it has no nesting, and one put between a task and its subtasks goes
    // after them.
    if is_note(task) {
        if under.is_some() {
            return Err("Notes have no subtasks.".to_string());
        }
        if anchor.is_some_and(|a| a.done) {
            return Err(format!("--{where_flag} takes an open task."));
        }
        let to_idx = index_among(where_opt.unwrap_or("first"), anchor);
        return apply_preserving_selection(
            state,
            &json!({
                "type": "task.move",
                "id": task.id,
                "listId": target_list.id,
                "parentId": Value::Null,
                "toIndex": to_idx,
            }),
            now,
        );
    }

    if task.done {
        if where_opt.is_some() || under.is_some() {
            return Err("Completed tasks are listed by when they were completed. Reopen the task to place it.".to_string());
        }
        return apply_preserving_selection(
            state,
            &json!({
                "type": "task.move",
                "id": task.id,
                "listId": target_list.id,
                "parentId": Value::Null,
                "toIndex": 0,
            }),
            now,
        );
    }

    let others_owned: Vec<Item> = others.iter().map(|i| (*i).clone()).collect();
    let grouped = group_tasks(&others_owned).parents;

    let mut parent: Option<&Item> = None;
    if let Some((_, u)) = under {
        parent = Some(u);
    } else if let Some(anc) = anchor {
        if let Some(pid) = grouped.get(&anc.id) {
            parent = others.iter().copied().find(|o| &o.id == pid);
        }
    }

    if let Some(par) = parent {
        if is_note(par) {
            return Err("Notes have no subtasks: a task goes under a task.".to_string());
        }
        if !others.iter().any(|o| o.id == par.id) {
            return Err("A subtask goes under a task in the list it is moving to.".to_string());
        }
        if par.done || grouped.contains_key(&par.id) {
            return Err("Subtasks go under an open task that is not a subtask itself.".to_string());
        }
        if children.iter().any(|c| !c.done) {
            return Err("A task with open subtasks cannot become a subtask. Move them out first.".to_string());
        }
        if let Some(anc) = anchor {
            if grouped.get(&anc.id).map(|s| s.as_str()) != Some(par.id.as_str()) {
                return Err(format!(
                    "--{where_flag} takes one of that task’s subtasks."
                ));
            }
        }
        let start = others
            .iter()
            .position(|o| o.id == par.id)
            .ok_or_else(|| "A subtask goes under a task in the list it is moving to.".to_string())?
            + 1;
        let mut end = start;
        while end < others.len()
            && (grouped.get(&others[end].id).map(|s| s.as_str()) == Some(par.id.as_str())
                || others[end].done)
        {
            end += 1;
        }
        let to_idx = if anchor.is_some() {
            index_among(where_flag, anchor)
        } else if where_opt == Some("first") {
            start
        } else {
            end
        };
        let mut next = apply_preserving_selection(
            state,
            &json!({
                "type": "task.move",
                "id": task.id,
                "listId": target_list.id,
                "parentId": par.id,
                "toIndex": to_idx,
            }),
            now,
        )?;
        // Re-parent any completed subtasks that moved along with `task` to `par.id`
        if !children.is_empty() {
            let child_ids: HashSet<&str> = children.iter().map(|c| c.id.as_str()).collect();
            for cat in &mut next.categories {
                for l in &mut cat.lists {
                    if l.id == target_list.id {
                        for t in &mut l.tasks {
                            if child_ids.contains(t.id.as_str()) {
                                t.parent_id = Some(par.id.clone());
                            }
                        }
                    }
                }
            }
        }
        return Ok(next);
    }

    if anchor.is_some_and(|a| a.done) {
        return Err(format!("--{where_flag} takes an open task."));
    }
    let mut to_idx = index_among(where_opt.unwrap_or("first"), anchor);
    if where_opt == Some("after") {
        if let Some(anc) = anchor {
            let anc_id = anc.id.as_str();
            while to_idx < others.len()
                && (grouped.get(&others[to_idx].id).map(|s| s.as_str()) == Some(anc_id)
                    || others[to_idx].done)
            {
                to_idx += 1;
            }
        }
    }
    apply_preserving_selection(
        state,
        &json!({
            "type": "task.move",
            "id": task.id,
            "listId": target_list.id,
            "parentId": Value::Null,
            "toIndex": to_idx,
        }),
        now,
    )
}


pub(super) fn run(env: CmdEnv<'_>) -> Result<ExecResult, String> {
    let CmdEnv { state, ctx, cmd, rest, usage, now, ids, all_lists, all_items, .. } = env;
    match cmd {
        "task add" | "note add" => {
            let p = parse_args(
                rest,
                &["first", "last"],
                &[
                    "subtask-of",
                    "details",
                    "date",
                    "time",
                    "every",
                    "unit",
                    "weekdays",
                    "until",
                    "count",
                    "before",
                    "after",
                    "as",
                ],
                usage,
            )?;
            if cmd == "note add" && p.values.contains_key("subtask-of") {
                return Err("Notes have no subtasks.".to_string());
            }
            let where_opt = chosen_place(&p)?;
            let new_id = random_uuid();
            let next = if let Some(parent_ref) = p.values.get("subtask-of") {
                if p.positionals.len() != 1 {
                    return Err("Give the subtask’s title: noticas task add --subtask-of <task> <title>".to_string());
                }
                let pr = resolve_ref(parent_ref, &ctx.names)?;
                let (pid, (_, list, parent)) = pick(all_items, pr, "task or note")?;
                if is_note(parent) {
                    return Err("Notes have no subtasks.".to_string());
                }
                if parent.parent_id.is_some() {
                    return Err("A subtask cannot have subtasks of its own.".to_string());
                }
                if is_shared_list(list) {
                    check_shared_list_editable(list, ids, &ctx.about, false)?;
                }
                let reminder = if let Some(d) = p.values.get("date") {
                    let shared_short = if is_shared_list(list) {
                        Some(short_of(ids, &list.id))
                    } else {
                        None
                    };
                    Some(build_reminder_value(
                        d,
                        p.values.get("time").map(|s| s.as_str()),
                        &p,
                        shared_short.as_deref(),
                    )?)
                } else if p.values.contains_key("time")
                    || p.values.contains_key("every")
                    || p.values.contains_key("unit")
                    || p.values.contains_key("weekdays")
                    || p.values.contains_key("until")
                    || p.values.contains_key("count")
                {
                    return Err("A reminder needs a date, as YYYY-MM-DD.".to_string());
                } else {
                    None
                };
                let mut cur = apply_preserving_selection(
                    state,
                    &json!({
                        "type": "task.subtask.add",
                        "listId": list.id,
                        "parentId": pid,
                        "id": new_id,
                        "title": p.positionals[0],
                        "details": p.values.get("details").cloned().unwrap_or_default(),
                    }),
                    now,
                )?;
                if let Some(rem) = reminder {
                    cur = apply_preserving_selection(
                        &cur,
                        &json!({ "type": "task.reminder", "id": new_id, "reminder": rem }),
                        now,
                    )?;
                }
                if where_opt.is_some() {
                    let cur_ids = short_ids(&cur);
                    cur = move_item_in_state(&cur, &new_id, &p, where_opt, ctx, &cur_ids, now)?;
                }
                cur
            } else {
                if p.positionals.is_empty() {
                    return Err(format!("Say which list: noticas {cmd} <list> <title>"));
                }
                let lr = resolve_ref(&p.positionals[0], &ctx.names)?;
                let (lid, (_, list)) = pick(all_lists, lr, "list")?;
                if is_shared_list(list) {
                    check_shared_list_editable(list, ids, &ctx.about, false)?;
                }
                // Any list holds tasks and notes: the command says which this is.
                let notes = cmd == "note add";
                let title = p.positionals.get(1).cloned().unwrap_or_default();
                let details = p.values.get("details").cloned().unwrap_or_default();
                let has_rem_opts = p.values.contains_key("date")
                    || p.values.contains_key("time")
                    || p.values.contains_key("every")
                    || p.values.contains_key("unit")
                    || p.values.contains_key("weekdays")
                    || p.values.contains_key("until")
                    || p.values.contains_key("count");
                if notes {
                    if title.trim().is_empty() && details.trim().is_empty() {
                        return Err("Give the note a title or --details.".to_string());
                    }
                } else if title.trim().is_empty() {
                    return Err("Give the task a title.".to_string());
                }
                let reminder = if let Some(d) = p.values.get("date") {
                    let shared_short = if is_shared_list(list) {
                        Some(short_of(ids, lid))
                    } else {
                        None
                    };
                    Some(build_reminder_value(
                        d,
                        p.values.get("time").map(|s| s.as_str()),
                        &p,
                        shared_short.as_deref(),
                    )?)
                } else if has_rem_opts {
                    return Err("A reminder needs a date, as YYYY-MM-DD.".to_string());
                } else {
                    None
                };
                let mut act = Map::new();
                act.insert("type".to_string(), Value::String("task.add".to_string()));
                act.insert("listId".to_string(), Value::String(lid.clone()));
                act.insert("id".to_string(), Value::String(new_id.clone()));
                act.insert("title".to_string(), Value::String(title));
                act.insert("details".to_string(), Value::String(details));
                if notes {
                    act.insert("kind".to_string(), Value::String("note".to_string()));
                }
                if let Some(rem) = reminder {
                    act.insert("reminder".to_string(), rem);
                }
                let mut cur = apply_preserving_selection(state, &Value::Object(act), now)?;
                if where_opt.is_some() && where_opt != Some("first") {
                    let cur_ids = short_ids(&cur);
                    let mut p_move = p.clone();
                    p_move.values.insert("list".to_string(), lid.clone());
                    cur = move_item_in_state(&cur, &new_id, &p_move, where_opt, ctx, &cur_ids, now)?;
                }
                cur
            };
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
        "task edit" | "note edit" => {
            let p = parse_args(rest, &[], &["title", "details"], usage)?;
            if p.positionals.len() != 1 {
                return Err(format!("Usage: noticas {usage}"));
            }
            if !p.values.contains_key("title") && !p.values.contains_key("details") {
                return Err("Give a new --title or --details.".to_string());
            }
            let r = resolve_ref(&p.positionals[0], &ctx.names)?;
            let (tid, (_, list, _)) = pick(all_items, r, "task or note")?;
            if is_shared_list(list) {
                check_shared_list_editable(list, ids, &ctx.about, false)?;
            }
            let mut act = Map::new();
            act.insert("type".to_string(), Value::String("task.edit".to_string()));
            act.insert("id".to_string(), Value::String(tid.clone()));
            if let Some(t) = p.values.get("title") {
                act.insert("title".to_string(), Value::String(t.clone()));
            }
            if let Some(d) = p.values.get("details") {
                act.insert("details".to_string(), Value::String(d.clone()));
            }
            let next = apply_preserving_selection(state, &Value::Object(act), now)?;
            Ok(ExecResult {
                state: next,
                output: json!({ "ok": true }),
                changed: true,
            })
        }
        "task done" | "task reopen" => {
            let p = parse_args(rest, &[], &[], usage)?;
            if p.positionals.len() != 1 {
                return Err(format!("Usage: noticas {usage}"));
            }
            let r = resolve_ref(&p.positionals[0], &ctx.names)?;
            let (tid, (_, list, item)) = pick(all_items, r, "task or note")?;
            if is_note(item) {
                return Err("Notes cannot be completed.".to_string());
            }
            if is_shared_list(list) {
                check_shared_list_editable(list, ids, &ctx.about, false)?;
            }
            let want_done = cmd == "task done";
            if item.done == want_done {
                return Ok(ExecResult {
                    state: state.clone(),
                    output: json!({ "ok": true }),
                    changed: false,
                });
            }
            let toggle = json!({ "type": "task.toggle", "id": tid, "localNowMs": wall_clock_ms(now) });
            let next = apply_preserving_selection(state, &toggle, now)?;
            Ok(ExecResult {
                state: next,
                output: json!({ "ok": true }),
                changed: true,
            })
        }
        "task remind" | "note remind" => {
            let p = parse_args(
                rest,
                &["clear"],
                &["every", "unit", "weekdays", "until", "count"],
                usage,
            )?;
            if p.positionals.is_empty() || p.positionals.len() > 3 {
                return Err(format!("Usage: noticas {usage}"));
            }
            let clear = *p.flags.get("clear").unwrap_or(&false);
            let has_date = p.positionals.len() >= 2;
            if clear == has_date {
                return Err("Give a date as YYYY-MM-DD, or --clear to remove the reminder.".to_string());
            }
            let r = resolve_ref(&p.positionals[0], &ctx.names)?;
            let (tid, (_, list, _)) = pick(all_items, r, "task or note")?;
            if is_shared_list(list) {
                check_shared_list_editable(list, ids, &ctx.about, true)?;
            }
            let rem_val = if clear {
                Value::Null
            } else {
                let shared_short = if is_shared_list(list) {
                    Some(short_of(ids, &list.id))
                } else {
                    None
                };
                build_reminder_value(
                    &p.positionals[1],
                    p.positionals.get(2).map(|s| s.as_str()),
                    &p,
                    shared_short.as_deref(),
                )?
            };
            let next = apply_preserving_selection(
                state,
                &json!({ "type": "task.reminder", "id": tid, "reminder": rem_val }),
                now,
            )?;
            Ok(ExecResult {
                state: next,
                output: json!({ "ok": true }),
                changed: true,
            })
        }
        // Turns a task into a note, or a note into a task, where it is. An open one's reminder stays, and a task's
        // subtasks stay as tasks of their own; an untitled note takes the first line of its text as its title.
        "task to-note" | "note to-task" => {
            let p = parse_args(rest, &[], &[], usage)?;
            if p.positionals.len() != 1 {
                return Err(format!("Usage: noticas {usage}"));
            }
            let r = resolve_ref(&p.positionals[0], &ctx.names)?;
            let (tid, (_, list, item)) = pick(all_items, r, "task or note")?;
            let to_note = cmd == "task to-note";
            if is_shared_list(list) {
                check_shared_list_editable(list, ids, &ctx.about, false)?;
            }
            if is_note(item) == to_note {
                return Ok(ExecResult {
                    state: state.clone(),
                    output: json!({ "ok": true }),
                    changed: false,
                });
            }
            let next = apply_preserving_selection(
                state,
                &json!({ "type": "task.kind", "id": tid, "kind": if to_note { "note" } else { "task" } }),
                now,
            )?;
            Ok(ExecResult {
                state: next,
                output: json!({ "ok": true }),
                changed: true,
            })
        }
        "task move" | "note move" => {
            let notes = cmd == "note move";
            let p = parse_args(rest, &["first", "last"], &["list", "subtask-of", "before", "after"], usage)?;
            if p.positionals.len() != 1 {
                return Err(format!("Usage: noticas {usage}"));
            }
            if notes && p.values.contains_key("subtask-of") {
                return Err("Notes have no subtasks.".to_string());
            }
            let where_opt = chosen_place(&p)?;
            if where_opt.is_none()
                && !p.values.contains_key("list")
                && !p.values.contains_key("subtask-of")
            {
                return Err(if notes {
                    "Say where: --list <id>, --before <id>, --after <id>, --first or --last.".to_string()
                } else {
                    "Say where: --list <id>, --subtask-of <task>, --before <id>, --after <id>, --first or --last."
                        .to_string()
                });
            }
            let r = resolve_ref(&p.positionals[0], &ctx.names)?;
            let (tid, (_, _, item)) = pick(all_items, r, "task or note")?;
            let had_repeat = item
                .reminder
                .as_ref()
                .and_then(|rem| rem.repeat.as_ref())
                .is_some();
            let next = move_item_in_state(state, tid, &p, where_opt, ctx, ids, now)?;
            let landed_shared_no_repeat = next
                .categories
                .iter()
                .flat_map(|c| c.lists.iter())
                .find_map(|l| {
                    l.tasks.iter().find(|t| &t.id == tid).map(|t| {
                        is_shared_list(l)
                            && t.reminder
                                .as_ref()
                                .and_then(|rem| rem.repeat.as_ref())
                                .is_none()
                    })
                })
                .unwrap_or(false);
            let out = if had_repeat && landed_shared_no_repeat {
                json!({ "ok": true, "note": "Its reminder no longer repeats: a reminder in a shared list is yours alone." })
            } else {
                json!({ "ok": true })
            };
            Ok(ExecResult {
                state: next,
                output: out,
                changed: true,
            })
        }
        "task delete" | "note delete" => {
            let p = parse_args(rest, &[], &[], usage)?;
            if p.positionals.len() != 1 {
                return Err(format!("Usage: noticas {usage}"));
            }
            let r = resolve_ref(&p.positionals[0], &ctx.names)?;
            let (tid, (_, list, _)) = pick(all_items, r, "task or note")?;
            if is_shared_list(list) {
                check_shared_list_editable(list, ids, &ctx.about, false)?;
            }
            let next = apply_preserving_selection(state, &json!({ "type": "task.delete", "id": tid }), now)?;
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
