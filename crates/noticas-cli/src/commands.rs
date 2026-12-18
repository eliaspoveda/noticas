use crate::format::{
    describe_category, describe_list, describe_shared_list, describe_single_item,
    describe_trash_entry, describe_workspace, pick, short_ids, short_of, FormatAbout, SHARED_NOTE,
    USAGES,
};
use crate::local_time::wall_clock_ms;
use noticas_core::crypto::trusted_stamp;
use noticas_core::model::{
    group_tasks, is_note, is_shared_category, is_shared_list, search_tasks,
    suggest_category_icon, task_children, transition, Category, Item, List, Workspace,
    CATEGORY_ICONS, TRASH_DAYS, TRASH_LIMIT,
};
use noticas_core::reminders::{
    is_valid_date, is_valid_reminder, is_valid_time, now_unix_ms, Reminder,
};
use noticas_core::seeded::random_uuid;
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};

pub struct ExecContext {
    pub scope: Option<Vec<String>>,
    pub names: HashMap<String, String>,
    pub about: FormatAbout,
}

pub struct ExecResult {
    pub state: Workspace,
    pub output: Value,
    pub changed: bool,
}

#[derive(Default)]
struct ParsedArgs {
    positionals: Vec<String>,
    flags: HashMap<String, bool>,
    values: HashMap<String, String>,
}

fn parse_args(
    args: &[String],
    bool_opts: &[&str],
    val_opts: &[&str],
    usage: &str,
) -> Result<ParsedArgs, String> {
    let mut out = ParsedArgs::default();
    let mut i = 0;
    let mut end_opts = false;
    while i < args.len() {
        let a = &args[i];
        if !end_opts && a == "--" {
            end_opts = true;
            i += 1;
            continue;
        }
        if !end_opts && a.starts_with("--") {
            let opt = &a[2..];
            if bool_opts.contains(&opt) {
                out.flags.insert(opt.to_string(), true);
                i += 1;
                continue;
            }
            if val_opts.contains(&opt) {
                if i + 1 >= args.len() {
                    return Err(format!("Option '--{opt}' argument missing Usage: noticas {usage}"));
                }
                out.values.insert(opt.to_string(), args[i + 1].clone());
                i += 2;
                continue;
            }
            return Err(format!("Unknown option '--{opt}' Usage: noticas {usage}"));
        }
        out.positionals.push(a.clone());
        i += 1;
    }
    Ok(out)
}

fn resolve_ref<'a>(s: &'a str, names: &'a HashMap<String, String>) -> Result<&'a str, String> {
    if let Some(alias) = s.strip_prefix('@') {
        names
            .get(alias)
            .map(|v| v.as_str())
            .ok_or_else(|| format!("No earlier command named anything \"@{alias}\"."))
    } else {
        Ok(s)
    }
}

fn visible_categories<'a>(ws: &'a Workspace, scope: &Option<Vec<String>>) -> Vec<&'a Category> {
    match scope {
        None => ws.categories.iter().collect(),
        Some(allowed) => ws
            .categories
            .iter()
            .filter(|c| allowed.contains(&c.id))
            .collect(),
    }
}

fn is_viewer_of(list: &List, about: &FormatAbout) -> bool {
    if let Some(ref sid) = list.shared_id {
        if let Some(role) = about.roles.get(sid) {
            return role == "viewer";
        }
    }
    list.shared
        .as_ref()
        .and_then(|s| s.get("viewer"))
        .and_then(|v| v.as_bool())
        == Some(true)
}

fn check_shared_list_editable(
    list: &List,
    ids: &HashMap<String, String>,
    about: &FormatAbout,
    allow_viewer: bool,
) -> Result<(), String> {
    if list.unavailable.is_some() {
        let sid = short_of(ids, &list.id);
        return Err(format!(
            "The shared list {sid} isn’t available on this computer right now, so it can’t be changed. Try again later, or open it in the Noticas app."
        ));
    }
    if !allow_viewer && is_viewer_of(list, about) {
        let sid = short_of(ids, &list.id);
        return Err(format!(
            "The shared list {sid} was shared with you to view only, so its tasks and notes can’t be changed. Your own reminders on its tasks can."
        ));
    }
    Ok(())
}

fn parse_weekday(part: &str) -> Option<u8> {
    let trimmed = part.trim();
    if trimmed.len() == 1 && trimmed.as_bytes()[0].is_ascii_digit() {
        let n = trimmed.as_bytes()[0] - b'0';
        if n <= 6 {
            return Some(n);
        }
    }
    let lower = trimmed.to_ascii_lowercase();
    let prefix = if lower.len() >= 3 { &lower[..3] } else { &lower };
    match prefix {
        "sun" => Some(0),
        "mon" => Some(1),
        "tue" => Some(2),
        "wed" => Some(3),
        "thu" => Some(4),
        "fri" => Some(5),
        "sat" => Some(6),
        _ => None,
    }
}

fn build_reminder_value(
    date: &str,
    time: Option<&str>,
    parsed: &ParsedArgs,
    shared_list_short: Option<&str>,
) -> Result<Value, String> {
    if !is_valid_date(date) {
        return Err("Write the reminder date as YYYY-MM-DD.".to_string());
    }
    if let Some(t) = time {
        if !is_valid_time(t) {
            return Err("Give the time as HH:MM.".to_string());
        }
    }
    let has_repeat = parsed.values.contains_key("every")
        || parsed.values.contains_key("unit")
        || parsed.values.contains_key("weekdays")
        || parsed.values.contains_key("until")
        || parsed.values.contains_key("count");
    let mut rem = Map::new();
    rem.insert("date".to_string(), Value::String(date.to_string()));
    if let Some(t) = time {
        rem.insert("time".to_string(), Value::String(t.to_string()));
    }
    if has_repeat {
        if let Some(sid) = shared_list_short {
            return Err(format!(
                "A reminder on a task in a shared list is yours alone and doesn’t repeat, so the shared list {sid} can’t hold a repeating one. Give it a date without --every, --unit, --weekdays, --until or --count."
            ));
        }
        let every: u32 = match parsed.values.get("every") {
            Some(s) => s
                .parse()
                .ok()
                .filter(|&n| (1..=999).contains(&n))
                .ok_or("--every takes a whole number from 1 to 999.")?,
            None => 1,
        };
        let has_wd = parsed.values.contains_key("weekdays");
        let unit = match parsed.values.get("unit").map(|s| s.as_str()) {
            Some(u) if matches!(u, "day" | "week" | "month" | "year") => u,
            Some(_) => return Err("Give --unit as day, week, month or year.".to_string()),
            None => {
                if has_wd {
                    "week"
                } else {
                    "day"
                }
            }
        };
        let mut rep = Map::new();
        rep.insert("every".to_string(), Value::from(every));
        rep.insert("unit".to_string(), Value::String(unit.to_string()));
        if let Some(wd_str) = parsed.values.get("weekdays") {
            if unit != "week" {
                return Err("--weekdays only applies when repeating weekly (--unit week).".to_string());
            }
            let mut wds = Vec::new();
            let mut seen = HashSet::new();
            for part in wd_str.split(',') {
                let d = parse_weekday(part)
                    .ok_or("--weekdays takes days such as mon,wed,fri.")?;
                if !seen.insert(d) {
                    return Err("--weekdays cannot repeat the same day twice.".to_string());
                }
                wds.push(d);
            }
            if wds.is_empty() {
                return Err("--weekdays takes days such as mon,wed,fri.".to_string());
            }
            rep.insert("weekdays".to_string(), serde_json::to_value(wds).unwrap());
        }
        if let Some(until) = parsed.values.get("until") {
            if !is_valid_date(until) {
                return Err("Write --until as YYYY-MM-DD.".to_string());
            }
            rep.insert("until".to_string(), Value::String(until.clone()));
        }
        if let Some(cnt) = parsed.values.get("count") {
            let c: u32 = cnt
                .parse()
                .ok()
                .filter(|&n| (1..=999).contains(&n))
                .ok_or("--count takes a whole number from 1 to 999.")?;
            rep.insert("count".to_string(), Value::from(c));
        }
        rem.insert("repeat".to_string(), Value::Object(rep));
    }
    let val = Value::Object(rem);
    let valid = serde_json::from_value::<Reminder>(val.clone())
        .map(|r| is_valid_reminder(&r))
        .unwrap_or(false);
    if !valid {
        return Err("Invalid reminder.".to_string());
    }
    Ok(val)
}

fn chosen_place(p: &ParsedArgs) -> Result<Option<&'static str>, String> {
    let mut chosen = Vec::new();
    if p.values.contains_key("before") {
        chosen.push("before");
    }
    if p.values.contains_key("after") {
        chosen.push("after");
    }
    if p.flags.contains_key("first") {
        chosen.push("first");
    }
    if p.flags.contains_key("last") {
        chosen.push("last");
    }
    if chosen.len() > 1 {
        return Err("Choose one of --before, --after, --first and --last.".to_string());
    }
    Ok(chosen.into_iter().next())
}

fn find_usage<'a>(prefix: &'a str) -> &'a str {
    USAGES
        .iter()
        .copied()
        .find(|u| u.starts_with(prefix))
        .unwrap_or(prefix)
}

fn apply_preserving_selection(state: &Workspace, action: &Value, now: i64) -> Result<Workspace, String> {
    let selected = state.selected_id.clone();
    let mut next = transition(state, action, now).map_err(|e| e.to_string())?;
    if next.selected_id != selected {
        if let Some(ref sel) = selected {
            if next.categories.iter().any(|c| &c.id == sel) {
                next.selected_id = selected;
            }
        }
    }
    Ok(next)
}

fn delete_output(before: &Workspace, after: &Workspace) -> Value {
    let kept: HashSet<&str> = after
        .trash
        .iter()
        .filter_map(|e| e.entity.get("id").and_then(|v| v.as_str()))
        .collect();
    let dropped = before
        .trash
        .iter()
        .filter(|e| {
            e.entity
                .get("id")
                .and_then(|v| v.as_str())
                .is_some_and(|id| !kept.contains(id))
        })
        .count();
    let mut obj = Map::new();
    obj.insert("deleted".to_string(), Value::Bool(true));
    obj.insert(
        "restoreWith".to_string(),
        Value::String("noticas restore".to_string()),
    );
    if dropped > 0 {
        let who = if dropped == 1 {
            "The oldest one was".to_string()
        } else {
            format!("The {dropped} oldest were")
        };
        obj.insert(
            "note".to_string(),
            Value::String(format!(
                "The trash keeps deletions for {TRASH_DAYS} days, up to the last {TRASH_LIMIT}. {who} removed for good to make room."
            )),
        );
    }
    Value::Object(obj)
}

#[allow(clippy::too_many_arguments)]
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
        *l
    } else if let Some((l, _)) = under {
        l
    } else if let Some((l, _)) = beside {
        l
    } else {
        *src_list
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

    let anchor: Option<&Item> = beside.map(|(_, t)| t);
    if let Some(anc) = anchor {
        if !others.iter().any(|o| o.id == anc.id) {
            return Err(format!(
                "--{} takes another task or note in the list it is moving to.",
                where_opt.unwrap()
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
            return Err(format!("--{} takes an open task.", where_opt.unwrap()));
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
                    "--{} takes one of that task’s subtasks.",
                    where_opt.unwrap()
                ));
            }
        }
        let start = others.iter().position(|o| o.id == par.id).unwrap() + 1;
        let mut end = start;
        while end < others.len()
            && (grouped.get(&others[end].id).map(|s| s.as_str()) == Some(par.id.as_str())
                || others[end].done)
        {
            end += 1;
        }
        let to_idx = if anchor.is_some() {
            index_among(where_opt.unwrap(), anchor)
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
        return Err(format!("--{} takes an open task.", where_opt.unwrap()));
    }
    let mut to_idx = index_among(where_opt.unwrap_or("first"), anchor);
    if where_opt == Some("after") {
        let anc_id = anchor.unwrap().id.as_str();
        while to_idx < others.len()
            && (grouped.get(&others[to_idx].id).map(|s| s.as_str()) == Some(anc_id)
                || others[to_idx].done)
        {
            to_idx += 1;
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

pub fn execute(state: &Workspace, argv: &[String], ctx: &mut ExecContext) -> Result<ExecResult, String> {
    if argv.is_empty() {
        return Err("Unknown command \"\". Run `noticas help` for the list.".to_string());
    }
    let two = if argv.len() >= 2 {
        format!("{} {}", argv[0], argv[1])
    } else {
        String::new()
    };
    let (cmd, rest): (&str, &[String]) = match two.as_str() {
        "category add" | "category edit" | "category move" | "category archive" | "category unarchive" | "category delete"
        | "list add" | "list edit" | "list move" | "list archive" | "list unarchive" | "list delete" | "list clear-completed"
        | "task add" | "task edit" | "task done" | "task reopen" | "task remind" | "task move"
        | "task delete" | "task to-note" | "note add" | "note edit" | "note move" | "note delete"
        | "note to-task" => {
            (two.as_str(), &argv[2..])
        }
        _ => match argv[0].as_str() {
            "show" | "search" | "trash" | "restore" => (argv[0].as_str(), &argv[1..]),
            _ => {
                let shown = argv.iter().take(2).cloned().collect::<Vec<_>>().join(" ");
                return Err(format!("Unknown command \"{shown}\". Run `noticas help` for the list."));
            }
        },
    };

    let usage = find_usage(cmd);
    let ids = short_ids(state);
    let vis_cats = visible_categories(state, &ctx.scope);
    let now = trusted_stamp(now_unix_ms());

    let all_cats: Vec<(String, &Category)> = vis_cats.iter().map(|c| (c.id.clone(), *c)).collect();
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

    match cmd {
        "show" => {
            let p = parse_args(rest, &["completed", "brief"], &[], usage)?;
            if p.positionals.len() > 1 {
                return Err(format!("Usage: noticas {usage}"));
            }
            let completed = *p.flags.get("completed").unwrap_or(&false);
            let brief = *p.flags.get("brief").unwrap_or(&false);
            if p.positionals.is_empty() {
                let out = describe_workspace(&vis_cats, &ids, completed, brief, &ctx.about);
                return Ok(ExecResult {
                    state: state.clone(),
                    output: out,
                    changed: false,
                });
            }
            let r = resolve_ref(&p.positionals[0], &ctx.names)?;
            let mut any: Vec<(String, u8)> = Vec::new();
            for (id, _) in &all_cats {
                any.push((id.clone(), 0));
            }
            for (id, _) in &all_lists {
                any.push((id.clone(), 1));
            }
            for (id, _) in &all_items {
                any.push((id.clone(), 2));
            }
            let (full_id, kind) = pick(&any, r, "category, list, task or note")?;
            let out = match *kind {
                0 => {
                    let (_, cat) = all_cats.iter().find(|(id, _)| id == full_id).unwrap();
                    let mut v = describe_category(cat, &ids, completed, brief, &ctx.about);
                    if is_shared_category(cat) || cat.lists.iter().any(is_shared_list) {
                        if let Some(obj) = v.as_object_mut() {
                            obj.insert("note".to_string(), Value::String(SHARED_NOTE.to_string()));
                        }
                    }
                    v
                }
                1 => {
                    let (_, (cat, list)) = all_lists.iter().find(|(id, _)| id == full_id).unwrap();
                    let mut v = describe_list(list, &ids, completed, brief, &ctx.about);
                    if let Some(obj) = v.as_object_mut() {
                        if is_shared_list(list) {
                            obj.insert("note".to_string(), Value::String(SHARED_NOTE.to_string()));
                        }
                        obj.insert(
                            "category".to_string(),
                            json!({ "id": short_of(&ids, &cat.id), "name": cat.name }),
                        );
                    }
                    v
                }
                _ => {
                    let (_, (cat, list, item)) = all_items.iter().find(|(id, _)| id == full_id).unwrap();
                    describe_single_item(item, list, cat, &ids, &ctx.about)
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
                    obj.insert("id".to_string(), Value::String(short_of(&ids, &item.id)));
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
                    lobj.insert("id".to_string(), Value::String(short_of(&ids, &list.id)));
                    lobj.insert("name".to_string(), Value::String(list.name.clone()));
                    if let Some(sh) = describe_shared_list(list, &ctx.about) {
                        lobj.insert("shared".to_string(), sh);
                    }
                    obj.insert("list".to_string(), Value::Object(lobj));
                    obj.insert(
                        "category".to_string(),
                        json!({ "id": short_of(&ids, &cat.id), "name": cat.name }),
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
                .map(|e| describe_trash_entry(e, state, &ids))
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
                let last = visible_trash.last().unwrap();
                if last.1.shared.is_some() {
                    let sid = short_of(&ids, &last.0);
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
                            let scid = short_of(&ids, &cat.id);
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
                    check_shared_list_editable(list, &ids, &ctx.about, false)?;
                }
            }
            let next = apply_preserving_selection(state, &json!({ "type": "undo", "id": target_id }), now)?;
            Ok(ExecResult {
                output: json!({ "restored": short_of(&ids, &target_id) }),
                state: next,
                changed: true,
            })
        }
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
            let (cid, cat) = pick(&all_cats, r, "category")?;
            if is_shared_category(cat) {
                let scid = short_of(&ids, cid);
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
            let (cid, _) = pick(&all_cats, r, "category")?;
            let mut act = Map::new();
            act.insert("type".to_string(), Value::String("category.move".to_string()));
            act.insert("id".to_string(), Value::String(cid.clone()));
            match where_val {
                "before" => {
                    let br = resolve_ref(&p.values["before"], &ctx.names)?;
                    let (bid, _) = pick(&all_cats, br, "category")?;
                    if bid == cid {
                        return Err("--before takes another category.".to_string());
                    }
                    act.insert("before".to_string(), Value::String(bid.clone()));
                }
                "after" => {
                    let ar = resolve_ref(&p.values["after"], &ctx.names)?;
                    let (aid, _) = pick(&all_cats, ar, "category")?;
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
            let (cid, _) = pick(&all_cats, r, "category")?;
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
            let (cid, cat) = pick(&all_cats, r, "category")?;
            if is_shared_category(cat) {
                let scid = short_of(&ids, cid);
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
        "list add" => {
            let p = parse_args(rest, &[], &["as"], usage)?;
            if p.positionals.len() != 2 {
                return Err(format!("Usage: noticas {usage}"));
            }
            let cr = resolve_ref(&p.positionals[0], &ctx.names)?;
            let (cid, cat) = pick(&all_cats, cr, "category")?;
            if is_shared_category(cat) {
                let scid = short_of(&ids, cid);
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
            let (lid, (cat, list)) = pick(&all_lists, lr, "list")?;
            if is_shared_category(cat) && p.values.contains_key("name") {
                let scid = short_of(&ids, &cat.id);
                return Err(format!(
                    "The shared category {scid} is shared with other people, so here only the tasks and notes in its lists can be changed. Rename it, and add, rename, move or reorder its lists, in the Noticas app."
                ));
            }
            if is_shared_list(list) && p.values.contains_key("name") {
                check_shared_list_editable(list, &ids, &ctx.about, false)?;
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
            let (lid, (cat, _)) = pick(&all_lists, lr, "list")?;
            let anchor: Option<(&Category, &List)> = match where_opt {
                Some("before") => {
                    let br = resolve_ref(&p.values["before"], &ctx.names)?;
                    let (_, cl) = pick(&all_lists, br, "list")?;
                    Some(*cl)
                }
                Some("after") => {
                    let ar = resolve_ref(&p.values["after"], &ctx.names)?;
                    let (_, cl) = pick(&all_lists, ar, "list")?;
                    Some(*cl)
                }
                _ => None,
            };
            let dest_cat: &Category = if let Some(c) = p.values.get("category") {
                let cr = resolve_ref(c, &ctx.names)?;
                let (_, tcat) = pick(&all_cats, cr, "category")?;
                *tcat
            } else if let Some((ac, _)) = anchor {
                ac
            } else {
                *cat
            };
            if is_shared_category(cat) {
                let scid = short_of(&ids, &cat.id);
                return Err(format!(
                    "The shared category {scid} is shared with other people, so here only the tasks and notes in its lists can be changed. Rename it, and add, rename, move or reorder its lists, in the Noticas app."
                ));
            }
            if is_shared_category(dest_cat) {
                let scid = short_of(&ids, &dest_cat.id);
                return Err(format!(
                    "The shared category {scid} is shared with other people, so here only the tasks and notes in its lists can be changed. Rename it, and add, rename, move or reorder its lists, in the Noticas app."
                ));
            }
            if let Some((ac, al)) = anchor {
                if al.id == *lid || ac.id != dest_cat.id {
                    return Err(format!(
                        "--{} takes another list in the category it is moving to.",
                        where_opt.unwrap()
                    ));
                }
            }
            let mut act = Map::new();
            act.insert("type".to_string(), Value::String("list.move".to_string()));
            act.insert("id".to_string(), Value::String(lid.clone()));
            act.insert("categoryId".to_string(), Value::String(dest_cat.id.clone()));
            match where_opt {
                Some("before") => {
                    act.insert("before".to_string(), Value::String(anchor.unwrap().1.id.clone()));
                }
                Some("after") => {
                    act.insert("after".to_string(), Value::String(anchor.unwrap().1.id.clone()));
                }
                Some("first") => {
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
            let (lid, _) = pick(&all_lists, lr, "list")?;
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
            let (lid, (cat, list)) = pick(&all_lists, lr, "list")?;
            if is_shared_category(cat) {
                let scid = short_of(&ids, &cat.id);
                return Err(format!(
                    "The shared category {scid} is shared with other people, so here only the tasks and notes in its lists can be changed. Rename it, and add, rename, move or reorder its lists, in the Noticas app."
                ));
            }
            if is_shared_list(list) {
                let sid = short_of(&ids, lid);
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
            let (lid, (_, list)) = pick(&all_lists, lr, "list")?;
            if is_shared_list(list) {
                check_shared_list_editable(list, &ids, &ctx.about, false)?;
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
                let (pid, (_, list, parent)) = pick(&all_items, pr, "task or note")?;
                if is_note(parent) {
                    return Err("Notes have no subtasks.".to_string());
                }
                if parent.parent_id.is_some() {
                    return Err("A subtask cannot have subtasks of its own.".to_string());
                }
                if is_shared_list(list) {
                    check_shared_list_editable(list, &ids, &ctx.about, false)?;
                }
                let reminder = if let Some(d) = p.values.get("date") {
                    let shared_short = if is_shared_list(list) {
                        Some(short_of(&ids, &list.id))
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
                let (lid, (_, list)) = pick(&all_lists, lr, "list")?;
                if is_shared_list(list) {
                    check_shared_list_editable(list, &ids, &ctx.about, false)?;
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
                    if has_rem_opts {
                        return Err("Notes have no reminders.".to_string());
                    }
                    if title.trim().is_empty() && details.trim().is_empty() {
                        return Err("Give the note a title or --details.".to_string());
                    }
                } else if title.trim().is_empty() {
                    return Err("Give the task a title.".to_string());
                }
                let reminder = if let Some(d) = p.values.get("date") {
                    let shared_short = if is_shared_list(list) {
                        Some(short_of(&ids, lid))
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
                    cur = move_item_in_state(&cur, &new_id, &p, where_opt, ctx, &cur_ids, now)?;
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
            let (tid, (_, list, _)) = pick(&all_items, r, "task or note")?;
            if is_shared_list(list) {
                check_shared_list_editable(list, &ids, &ctx.about, false)?;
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
            let (tid, (_, list, item)) = pick(&all_items, r, "task or note")?;
            if is_note(item) {
                return Err("Notes cannot be completed.".to_string());
            }
            if is_shared_list(list) {
                check_shared_list_editable(list, &ids, &ctx.about, false)?;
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
        "task remind" => {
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
            let (tid, (_, list, item)) = pick(&all_items, r, "task or note")?;
            if is_note(item) {
                return Err("Notes have no reminders.".to_string());
            }
            if is_shared_list(list) {
                check_shared_list_editable(list, &ids, &ctx.about, true)?;
            }
            let rem_val = if clear {
                Value::Null
            } else {
                let shared_short = if is_shared_list(list) {
                    Some(short_of(&ids, &list.id))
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
        // Turns a task into a note, or a note into a task, where it is. A task's reminder goes and its subtasks stay
        // as tasks of their own; an untitled note takes the first line of its text as its title.
        "task to-note" | "note to-task" => {
            let p = parse_args(rest, &[], &[], usage)?;
            if p.positionals.len() != 1 {
                return Err(format!("Usage: noticas {usage}"));
            }
            let r = resolve_ref(&p.positionals[0], &ctx.names)?;
            let (tid, (_, list, item)) = pick(&all_items, r, "task or note")?;
            let to_note = cmd == "task to-note";
            if is_shared_list(list) {
                check_shared_list_editable(list, &ids, &ctx.about, false)?;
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
            let (tid, (_, _, item)) = pick(&all_items, r, "task or note")?;
            let had_repeat = item
                .reminder
                .as_ref()
                .and_then(|rem| rem.repeat.as_ref())
                .is_some();
            let next = move_item_in_state(state, tid, &p, where_opt, ctx, &ids, now)?;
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
                json!({ "ok": true, "note": "Its reminder no longer repeats: a reminder on a task in a shared list is yours alone." })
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
            let (tid, (_, list, _)) = pick(&all_items, r, "task or note")?;
            if is_shared_list(list) {
                check_shared_list_editable(list, &ids, &ctx.about, false)?;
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
