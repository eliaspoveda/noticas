mod category;
mod inspect;
mod item;
mod list;

use crate::format::{short_ids, short_of, FormatAbout, USAGES};
use noticas_core::crypto::trusted_stamp;
use noticas_core::model::{transition, Category, Item, List, Workspace, TRASH_DAYS, TRASH_LIMIT};
use noticas_core::reminders::{
    is_valid_date, is_valid_reminder, is_valid_time, now_unix_ms, Reminder,
};
use serde_json::{Map, Value};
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

#[derive(Clone, Default)]
pub(super) struct ParsedArgs {
    positionals: Vec<String>,
    flags: HashMap<String, bool>,
    values: HashMap<String, String>,
}

pub(super) fn parse_args(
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

pub(super) fn resolve_ref<'a>(s: &'a str, names: &'a HashMap<String, String>) -> Result<&'a str, String> {
    if let Some(alias) = s.strip_prefix('@') {
        names
            .get(alias)
            .map(|v| v.as_str())
            .ok_or_else(|| format!("No earlier command named anything \"@{alias}\"."))
    } else {
        Ok(s)
    }
}

pub(crate) fn visible_categories<'a>(ws: &'a Workspace, scope: &Option<Vec<String>>) -> Vec<&'a Category> {
    match scope {
        None => ws.categories.iter().collect(),
        Some(allowed) => ws
            .categories
            .iter()
            .filter(|c| allowed.contains(&c.id))
            .collect(),
    }
}

pub(super) fn is_viewer_of(list: &List, about: &FormatAbout) -> bool {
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

pub(super) fn check_shared_list_editable(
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
    match lower.as_str() {
        "sun" | "sunday" => Some(0),
        "mon" | "monday" => Some(1),
        "tue" | "tues" | "tuesday" => Some(2),
        "wed" | "wednesday" => Some(3),
        "thu" | "thur" | "thurs" | "thursday" => Some(4),
        "fri" | "friday" => Some(5),
        "sat" | "saturday" => Some(6),
        _ => None,
    }
}

pub(super) fn build_reminder_value(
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
            rep.insert("weekdays".to_string(), Value::Array(wds.into_iter().map(Value::from).collect()));
        }
        if parsed.values.contains_key("until") && parsed.values.contains_key("count") {
            return Err("Give either --until or --count, not both.".to_string());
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

pub(super) fn chosen_place(p: &ParsedArgs) -> Result<Option<&'static str>, String> {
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

fn find_usage(prefix: &str) -> &str {
    USAGES
        .iter()
        .copied()
        .find(|u| u.starts_with(prefix))
        .unwrap_or(prefix)
}

pub(super) fn apply_preserving_selection(state: &Workspace, action: &Value, now: i64) -> Result<Workspace, String> {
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

pub(super) fn delete_output(before: &Workspace, after: &Workspace) -> Value {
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
pub(super) struct CmdEnv<'a> {
    pub state: &'a Workspace,
    pub ctx: &'a mut ExecContext,
    pub cmd: &'a str,
    pub rest: &'a [String],
    pub usage: &'a str,
    pub now: i64,
    pub ids: &'a HashMap<String, String>,
    pub vis_cats: &'a [&'a Category],
    pub all_cats: &'a [(String, &'a Category)],
    pub all_lists: &'a [(String, (&'a Category, &'a List))],
    pub all_items: &'a [(String, (&'a Category, &'a List, &'a Item))],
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
        | "task delete" | "task to-note" | "note add" | "note remind" | "note edit" | "note move" | "note delete"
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

    let env = CmdEnv {
        state,
        ctx,
        cmd,
        rest,
        usage,
        now,
        ids: &ids,
        vis_cats: &vis_cats,
        all_cats: &all_cats,
        all_lists: &all_lists,
        all_items: &all_items,
    };
    match cmd {
        "show" | "search" | "trash" | "restore" => inspect::run(env),
        c if c.starts_with("category ") => category::run(env),
        c if c.starts_with("list ") => list::run(env),
        c if c.starts_with("task ") || c.starts_with("note ") => item::run(env),
        _ => Err(format!("Unknown command \"{cmd}\". Run `noticas help` for the list.")),
    }
}
