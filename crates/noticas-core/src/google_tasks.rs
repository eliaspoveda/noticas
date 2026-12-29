// Port of packages/core/src/google-tasks.js.
// Imports from a Google Takeout export of Google Tasks (.zip or Tasks.json) into new Noticas categories.
use crate::backup::{
    encode_workspace_data, extract_zip_entry, is_zip, list_zip_entries, serialize_backup,
};
use crate::error::{CoreError, CoreResult, WorkspaceLimitDetail};
use crate::model::{
    has_list_title_text, one_line, transition, utf16_len, Category, Item, List, Workspace,
    CATEGORY_NAME_LIMIT, DETAILS_LIMIT, LIST_NAME_LIMIT, TITLE_LIMIT,
};
use crate::reminders::{days_from_ymd, epoch_ms_to_ymd_hm, is_valid_date, now_unix_ms, Reminder};
use crate::seeded::random_uuid;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

pub const MAX_GOOGLE_TASKS_FILE_BYTES: usize = 32 * 1024 * 1024;
pub const MAX_GOOGLE_TASKS_JSON_BYTES: usize = 64 * 1024 * 1024;
pub const GOOGLE_TASKS_CATEGORY: &str = "Google Tasks";
pub const LISTS_PER_CATEGORY: usize = 30;
pub const MAX_CATEGORIES: usize = 25;
pub const TASKS_PER_LIST: usize = 500;
pub const TASKS_PER_WORKSPACE: usize = 2000;

fn not_google_tasks() -> CoreError {
    CoreError::GoogleTasksFile(
        "This isn’t a Google Tasks export. Choose the .zip file from Google Takeout, or the Tasks.json inside it."
            .to_string(),
    )
}

fn limit_err(message: impl Into<String>) -> CoreError {
    CoreError::workspace_limit(WorkspaceLimitDetail {
        message: message.into(),
        code: None,
        shared: None,
        list_id: None,
        list_name: None,
        shared_list: None,
        category_name: None,
    })
}

fn format_with_commas(n: usize) -> String {
    let s = n.to_string();
    let bytes = s.as_bytes();
    let mut out = String::with_capacity(s.len() + s.len() / 3);
    for (i, &b) in bytes.iter().enumerate() {
        if i > 0 && (bytes.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(b as char);
    }
    out
}

fn plural(n: usize, one: &str, many: &str) -> String {
    format!("{} {}", format_with_commas(n), if n == 1 { one } else { many })
}

fn shorten(value: &str, limit: usize) -> String {
    if utf16_len(value) <= limit {
        return value.to_string();
    }
    let max_units = limit.saturating_sub(1);
    let mut units = 0usize;
    let mut cut = 0usize;
    for (idx, ch) in value.char_indices() {
        let w = ch.len_utf16();
        if units + w > max_units {
            break;
        }
        units += w;
        cut = idx + ch.len_utf8();
    }
    format!("{}…", value[..cut].trim_end())
}

fn clean(value: Option<&Value>) -> String {
    value
        .and_then(|v| v.as_str())
        .map(|s| s.replace("\r\n", "\n").replace('\r', "\n").trim().to_string())
        .unwrap_or_default()
}

/// Parses an ISO 8601 / RFC 3339 timestamp string into UTC epoch milliseconds (0 if invalid).
fn parse_iso_timestamp_ms(s: &str) -> i64 {
    let s = s.trim();
    if !s.is_ascii() || s.len() < 10 {
        return 0;
    }
    let date_part = &s[..10];
    let b = date_part.as_bytes();
    if b[4] != b'-' || b[7] != b'-' {
        return 0;
    }
    let (Ok(year), Ok(month), Ok(day)) = (
        date_part[0..4].parse::<i32>(),
        date_part[5..7].parse::<u32>(),
        date_part[8..10].parse::<u32>(),
    ) else {
        return 0;
    };
    if !is_valid_date(date_part) {
        return 0;
    }
    let days = days_from_ymd(year, month, day);
    if s.len() == 10 {
        return days * 86_400_000;
    }
    let sep = s.as_bytes()[10];
    if sep != b'T' && sep != b't' && sep != b' ' {
        return 0;
    }
    let rest = &s[11..];
    if rest.len() < 5 || rest.as_bytes()[2] != b':' {
        return 0;
    }
    let (Ok(hour), Ok(minute)) = (rest[0..2].parse::<u32>(), rest[3..5].parse::<u32>()) else {
        return 0;
    };
    if hour > 23 || minute > 59 {
        return 0;
    }
    let mut pos = 5usize;
    let mut second = 0u32;
    let mut millis = 0u32;
    if pos < rest.len() && rest.as_bytes()[pos] == b':' {
        if pos + 3 > rest.len() {
            return 0;
        }
        let Ok(sec) = rest[pos + 1..pos + 3].parse::<u32>() else {
            return 0;
        };
        if sec > 59 {
            return 0;
        }
        second = sec;
        pos += 3;
        if pos < rest.len() && rest.as_bytes()[pos] == b'.' {
            pos += 1;
            let frac_start = pos;
            while pos < rest.len() && rest.as_bytes()[pos].is_ascii_digit() {
                pos += 1;
            }
            let frac = &rest[frac_start..pos];
            if !frac.is_empty() {
                let mut padded = [b'0'; 3];
                for (i, &c) in frac.as_bytes().iter().take(3).enumerate() {
                    padded[i] = c;
                }
                millis = std::str::from_utf8(&padded)
                    .ok()
                    .and_then(|v| v.parse::<u32>().ok())
                    .unwrap_or(0);
            }
        }
    }
    let tz = &rest[pos..];
    let offset_secs: i64 = if tz.is_empty() || tz == "Z" || tz == "z" {
        0
    } else if tz.starts_with('+') || tz.starts_with('-') {
        let sign: i64 = if tz.starts_with('-') { -1 } else { 1 };
        let digits = &tz[1..];
        let (th, tm) = if digits.len() == 5 && digits.as_bytes()[2] == b':' {
            let (Ok(h), Ok(m)) = (digits[0..2].parse::<i64>(), digits[3..5].parse::<i64>()) else {
                return 0;
            };
            (h, m)
        } else if digits.len() == 4 {
            let (Ok(h), Ok(m)) = (digits[0..2].parse::<i64>(), digits[2..4].parse::<i64>()) else {
                return 0;
            };
            (h, m)
        } else {
            return 0;
        };
        if th > 23 || tm > 59 {
            return 0;
        }
        sign * (th * 3600 + tm * 60)
    } else {
        return 0;
    };

    let secs = days * 86_400 + (hour as i64) * 3600 + (minute as i64) * 60 + (second as i64)
        - offset_secs;
    secs * 1000 + (millis as i64)
}

fn time_of(value: Option<&Value>) -> i64 {
    value
        .and_then(|v| v.as_str())
        .map(parse_iso_timestamp_ms)
        .unwrap_or(0)
}

fn is_tasks_json_entry(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower == "tasks.json" || lower.ends_with("/tasks.json")
}

/// Extracts the Tasks.json text from a Takeout .zip, or returns the UTF-8 text when it is JSON directly.
pub fn read_google_tasks_file(bytes: &[u8]) -> CoreResult<String> {
    if bytes.len() > MAX_GOOGLE_TASKS_FILE_BYTES {
        return Err(CoreError::GoogleTasksFile(
            "Choose a file of 32 MB or smaller.".to_string(),
        ));
    }
    if is_zip(bytes) {
        let entries = list_zip_entries(bytes).map_err(|_| not_google_tasks())?;
        let entry = entries
            .iter()
            .find(|e| is_tasks_json_entry(&e.name))
            .ok_or_else(|| {
                CoreError::GoogleTasksFile(
                    "This .zip has no Google Tasks in it. In Google Takeout, select Tasks and export again."
                        .to_string(),
                )
            })?;
        let data = extract_zip_entry(bytes, entry, MAX_GOOGLE_TASKS_JSON_BYTES).map_err(|_| {
            CoreError::GoogleTasksFile(
                "The Google Takeout file could not be opened. Download it again and try once more."
                    .to_string(),
            )
        })?;
        Ok(String::from_utf8_lossy(&data).into_owned())
    } else {
        Ok(String::from_utf8_lossy(bytes).into_owned())
    }
}

fn reminder_of(task: &Value, tz_offset_minutes: i32) -> Option<Reminder> {
    if let Some(times) = task.get("scheduled_time").and_then(|v| v.as_array()) {
        let chosen = times
            .iter()
            .find(|entry| entry.get("current").and_then(|v| v.as_bool()) == Some(true))
            .or_else(|| times.first());
        let start = chosen.and_then(|e| e.get("start")).map(|v| time_of(Some(v))).unwrap_or(0);
        if start != 0 {
            let local_ms = start + (tz_offset_minutes as i64) * 60_000;
            let (y, m, d, h, min, _) = epoch_ms_to_ymd_hm(local_ms);
            return Some(Reminder {
                date: format!("{y:04}-{m:02}-{d:02}"),
                time: Some(format!("{h:02}:{min:02}")),
                repeat: None,
                occurrence: None,
                next: None,
            });
        }
    }
    if let Some(due) = task.get("due").and_then(|v| v.as_str()) {
        if let Some(date) = due.get(..10) {
            if is_valid_date(date) {
                return Some(Reminder {
                    date: date.to_string(),
                    time: None,
                    repeat: None,
                    occurrence: None,
                    next: None,
                });
            }
        }
    }
    None
}

fn is_http_url(s: &str) -> bool {
    let lower = s.to_ascii_lowercase();
    (lower.starts_with("http://") || lower.starts_with("https://"))
        && s.len() > 8
        && !s.chars().any(|c| c.is_whitespace())
}

fn task_fields(task: &Value) -> Option<(String, String)> {
    let mut title = one_line(&clean(task.get("title")));
    let mut details = clean(task.get("notes"));
    if title.is_empty() && !details.is_empty() {
        let mut lines = details.split('\n');
        title = lines.next().unwrap_or("").trim().to_string();
        details = lines.collect::<Vec<_>>().join("\n").trim().to_string();
    }
    if title.is_empty() {
        return None;
    }
    if utf16_len(&title) > TITLE_LIMIT {
        details = if details.is_empty() {
            title.clone()
        } else {
            format!("{title}\n\n{details}")
        };
        title = shorten(&title, TITLE_LIMIT);
    }
    let mut parts: Vec<String> = Vec::new();
    if !details.is_empty() {
        parts.push(details);
    }
    if let Some(links) = task.get("links").and_then(|v| v.as_array()) {
        for link in links {
            if let Some(url) = link.get("link").and_then(|v| v.as_str()) {
                if is_http_url(url) {
                    let desc = clean(link.get("description"));
                    if !desc.is_empty() {
                        parts.push(format!("{desc}: {url}"));
                    } else {
                        parts.push(url.to_string());
                    }
                }
            }
        }
    }
    let final_details = shorten(&parts.join("\n\n"), DETAILS_LIMIT);
    Some((title, final_details))
}

#[derive(Debug, Clone)]
pub struct ParsedGoogleTask {
    pub id: String,
    pub title: String,
    pub details: String,
    pub done: bool,
    pub parent_id: Option<String>,
    pub reminder: Option<Reminder>,
    pub completed_at: i64,
}

#[derive(Debug, Clone)]
pub struct ParsedGoogleList {
    pub name: String,
    pub groups: Vec<Vec<ParsedGoogleTask>>,
}

fn convert_task(
    task: &Value,
    id: String,
    parent_id: Option<String>,
    tz_offset_minutes: i32,
) -> Option<ParsedGoogleTask> {
    let (title, details) = task_fields(task)?;
    let done = task.get("status").and_then(|v| v.as_str()) == Some("completed");
    let reminder = if done {
        None
    } else {
        reminder_of(task, tz_offset_minutes)
    };
    let completed_at = if done {
        let c = time_of(task.get("completed"));
        if c != 0 {
            c
        } else {
            time_of(task.get("updated"))
        }
    } else {
        0
    };
    Some(ParsedGoogleTask {
        id,
        title,
        details,
        done,
        parent_id,
        reminder,
        completed_at,
    })
}

fn task_position(task: &Value) -> &str {
    task.get("position").and_then(|v| v.as_str()).unwrap_or("")
}

fn task_id_str(task: &Value) -> Option<&str> {
    task.get("id")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
}

fn task_parent_str(task: &Value) -> Option<&str> {
    task.get("parent")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
}

fn collapse_spaces(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Parses Takeout's Tasks.json into lists of task groups, in Google's order.
pub fn parse_google_tasks(json_text: &str, tz_offset_minutes: i32) -> CoreResult<Vec<ParsedGoogleList>> {
    let data: Value = serde_json::from_str(json_text).map_err(|_| not_google_tasks())?;
    let Some(source_lists) = data.get("items").and_then(|v| v.as_array()) else {
        return Err(not_google_tasks());
    };
    for list in source_lists {
        let Some(obj) = list.as_object() else {
            return Err(not_google_tasks());
        };
        if let Some(items_val) = obj.get("items") {
            if !items_val.is_array() {
                return Err(not_google_tasks());
            }
        }
    }
    if source_lists.is_empty() {
        return Err(CoreError::GoogleTasksFile(
            "This export has no task lists.".to_string(),
        ));
    }

    let mut out = Vec::with_capacity(source_lists.len());
    for source in source_lists {
        let items: Vec<&Value> = source
            .get("items")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter(|t| {
                        t.is_object()
                            && t.get("deleted").and_then(|v| v.as_bool()) != Some(true)
                            && t.get("hidden").and_then(|v| v.as_bool()) != Some(true)
                    })
                    .collect()
            })
            .unwrap_or_default();

        let ids: HashSet<&str> = items.iter().filter_map(|t| task_id_str(t)).collect();
        let is_child = |task: &Value| -> bool {
            if let Some(p) = task_parent_str(task) {
                task_id_str(task) != Some(p) && ids.contains(p)
            } else {
                false
            }
        };

        let mut children: HashMap<&str, Vec<&Value>> = HashMap::new();
        for &task in &items {
            if !is_child(task) {
                continue;
            }
            if let Some(p) = task_parent_str(task) {
                children.entry(p).or_default().push(task);
            }
        }

        let mut visited: HashSet<String> = HashSet::new();

        fn flatten_descendants<'a>(
            parent_task: &'a Value,
            group_parent_id: &str,
            children: &HashMap<&'a str, Vec<&'a Value>>,
            visited: &mut HashSet<String>,
            tz_offset_minutes: i32,
        ) -> Vec<ParsedGoogleTask> {
            let mut result = Vec::new();
            let mut stack: Vec<&'a Value> = vec![parent_task];
            while let Some(curr) = stack.pop() {
                let Some(pid) = task_id_str(curr) else {
                    continue;
                };
                let mut kids = children.get(pid).cloned().unwrap_or_default();
                kids.sort_by(|a, b| task_position(a).cmp(task_position(b)));
                // Push children in reverse order so the first child is popped first (pre-order traversal).
                let mut to_push = Vec::with_capacity(kids.len());
                for child in kids {
                    if let Some(cid) = task_id_str(child) {
                        if !visited.insert(cid.to_string()) {
                            continue;
                        }
                    }
                    to_push.push(child);
                }
                for child in to_push.into_iter().rev() {
                    stack.push(child);
                }
                if !std::ptr::eq(curr, parent_task) {
                    if let Some(converted) = convert_task(
                        curr,
                        random_uuid(),
                        Some(group_parent_id.to_string()),
                        tz_offset_minutes,
                    ) {
                        result.push(converted);
                    }
                }
            }
            result
        }

        fn build_groups<'a>(
            root_task: &'a Value,
            children: &HashMap<&'a str, Vec<&'a Value>>,
            visited: &mut HashSet<String>,
            tz_offset_minutes: i32,
        ) -> Vec<Vec<ParsedGoogleTask>> {
            let mut rescued = Vec::new();
            let mut stack: Vec<&'a Value> = vec![root_task];
            while let Some(task) = stack.pop() {
                if let Some(tid) = task_id_str(task) {
                    if !visited.insert(tid.to_string()) {
                        continue;
                    }
                }
                let id = random_uuid();
                if let Some(parent) = convert_task(task, id.clone(), None, tz_offset_minutes) {
                    let mut group = vec![parent];
                    group.extend(flatten_descendants(
                        task,
                        &id,
                        children,
                        visited,
                        tz_offset_minutes,
                    ));
                    rescued.push(group);
                    continue;
                }
                let Some(tid) = task_id_str(task) else {
                    continue;
                };
                let mut kids = children.get(tid).cloned().unwrap_or_default();
                kids.sort_by(|a, b| task_position(a).cmp(task_position(b)));
                for child in kids.into_iter().rev() {
                    stack.push(child);
                }
            }
            rescued
        }

        let mut roots: Vec<&Value> = items.into_iter().filter(|t| !is_child(t)).collect();
        roots.sort_by(|a, b| task_position(a).cmp(task_position(b)));
        let mut groups = Vec::new();
        for root in roots {
            groups.extend(build_groups(root, &children, &mut visited, tz_offset_minutes));
        }

        let raw_name = collapse_spaces(&clean(source.get("title")));
        let base_name = if has_list_title_text(&raw_name) {
            raw_name
        } else if !raw_name.is_empty() {
            format!("{raw_name} Untitled list")
        } else {
            "Untitled list".to_string()
        };
        out.push(ParsedGoogleList {
            name: shorten(&base_name, LIST_NAME_LIMIT),
            groups,
        });
    }
    Ok(out)
}

struct CompletedUnit {
    at: i64,
    task_ids: Vec<String>,
}

fn completed_units(groups: &[Vec<ParsedGoogleTask>]) -> Vec<CompletedUnit> {
    let mut units = Vec::new();
    for group in groups {
        let Some((root, subtasks)) = group.split_first() else {
            continue;
        };
        if root.done {
            let mut ids = vec![root.id.clone()];
            for t in subtasks {
                if t.done {
                    ids.push(t.id.clone());
                }
            }
            units.push(CompletedUnit {
                at: root.completed_at,
                task_ids: ids,
            });
        }
        for t in subtasks {
            if t.done && !root.done {
                units.push(CompletedUnit {
                    at: t.completed_at,
                    task_ids: vec![t.id.clone()],
                });
            }
        }
    }
    units.sort_by_key(|u| std::cmp::Reverse(u.at));
    units
}

fn list_tasks(groups: &[Vec<ParsedGoogleTask>], left_out: &HashSet<String>) -> Vec<Item> {
    let left_out_roots: HashSet<&str> = groups
        .iter()
        .filter_map(|g| g.first())
        .filter(|root| left_out.contains(&root.id))
        .map(|root| root.id.as_str())
        .collect();

    let mut tasks: Vec<Item> = groups
        .iter()
        .flat_map(|g| g.iter())
        .filter(|t| !left_out.contains(&t.id))
        .map(|t| {
            let parent_id = t
                .parent_id
                .as_ref()
                .filter(|pid| !left_out_roots.contains(pid.as_str()))
                .cloned();
            Item {
                id: t.id.clone(),
                title: t.title.clone(),
                details: t.details.clone(),
                done: t.done,
                parent_id,
                reminder: t.reminder.clone(),
                ..Default::default()
            }
        })
        .collect();

    let order: Vec<String> = completed_units(groups)
        .into_iter()
        .flat_map(|u| u.task_ids.into_iter())
        .filter(|id| !left_out.contains(id))
        .collect();
    let total = order.len() as i64;
    let order_map: HashMap<&str, i64> = order
        .iter()
        .enumerate()
        .map(|(i, id)| (id.as_str(), total - i as i64))
        .collect();
    for task in &mut tasks {
        if let Some(&ord) = order_map.get(task.id.as_str()) {
            task.completed_order = Some(ord);
        }
    }
    tasks
}

#[derive(Debug, Clone)]
pub struct GoogleTasksImportResult {
    pub workspace: Workspace,
    pub categories: Vec<Category>,
    pub lists: usize,
    pub tasks: usize,
    pub completed: usize,
    pub left_out: usize,
}

/// Adds the parsed Google Tasks lists to the workspace in one or more new "Google Tasks" categories.
/// Only open tasks count toward workspace limits; when the serialized workspace exceeds 1 MiB,
/// the oldest completed task units are shed until it fits.
pub fn import_google_tasks(
    workspace: &Workspace,
    lists: &[ParsedGoogleList],
) -> CoreResult<GoogleTasksImportResult> {
    let existing_tasks: usize = workspace
        .categories
        .iter()
        .map(|c| {
            c.lists
                .iter()
                .map(|l| {
                    if l.shared_id.is_some() {
                        0
                    } else {
                        l.tasks.iter().filter(|t| !t.done).count()
                    }
                })
                .sum::<usize>()
        })
        .sum();

    let category_count = 1.max(lists.len().div_ceil(LISTS_PER_CATEGORY));
    if workspace.categories.len() + category_count > MAX_CATEGORIES {
        let excess = workspace.categories.len() + category_count - MAX_CATEGORIES;
        return Err(limit_err(format!(
            "You can have up to {MAX_CATEGORIES} categories. Delete {} to make room for Google Tasks.",
            plural(excess, "category", "categories")
        )));
    }

    for list in lists {
        let open = list
            .groups
            .iter()
            .flat_map(|g| g.iter())
            .filter(|t| !t.done)
            .count();
        if open > TASKS_PER_LIST {
            return Err(limit_err(format!(
                "“{}” has {}. A Noticas list can have up to {TASKS_PER_LIST} open tasks.",
                list.name,
                plural(open, "open task", "open tasks")
            )));
        }
    }

    let all_groups: Vec<Vec<ParsedGoogleTask>> = lists
        .iter()
        .flat_map(|l| l.groups.iter().cloned())
        .collect();
    let room = TASKS_PER_WORKSPACE.saturating_sub(existing_tasks);
    let open = all_groups
        .iter()
        .flat_map(|g| g.iter())
        .filter(|t| !t.done)
        .count();
    if open > room {
        return Err(limit_err(format!(
            "Google Tasks has {}, and Noticas has room for {}: it holds up to {} open tasks and notes in all. Complete or delete some and try again.",
            plural(open, "open task", "open tasks"),
            plural(room, "more open task", "more open tasks"),
            format_with_commas(TASKS_PER_WORKSPACE)
        )));
    }

    let base_taken: HashSet<String> = workspace
        .categories
        .iter()
        .map(|c| c.name.to_lowercase())
        .collect();

    let mut left_out: HashSet<String> = HashSet::new();
    let now = now_unix_ms();

    loop {
        let mut taken = base_taken.clone();
        let mut next_category_name = || -> String {
            let mut n = 1usize;
            loop {
                let name = if n == 1 {
                    GOOGLE_TASKS_CATEGORY.to_string()
                } else {
                    format!("{GOOGLE_TASKS_CATEGORY} {n}")
                };
                let key = name.to_lowercase();
                if !taken.contains(&key) && utf16_len(&name) <= CATEGORY_NAME_LIMIT {
                    taken.insert(key);
                    return name;
                }
                n += 1;
            }
        };

        let categories: Vec<Category> = (0..category_count)
            .map(|idx| {
                let start = idx * LISTS_PER_CATEGORY;
                let end = (start + LISTS_PER_CATEGORY).min(lists.len());
                let cat_lists = lists[start..end]
                    .iter()
                    .map(|l| List {
                        id: random_uuid(),
                        name: l.name.clone(),
                        tasks: list_tasks(&l.groups, &left_out),
                        ..Default::default()
                    })
                    .collect();
                Category {
                    id: random_uuid(),
                    name: next_category_name(),
                    icon: None,
                    lists: cat_lists,
                    ..Default::default()
                }
            })
            .collect();

        let action = json!({
            "type": "category.import",
            "categories": categories,
        });
        let attempt = transition(workspace, &action, now)
            .and_then(|next| {
                let serialized = serialize_backup(&next)?;
                encode_workspace_data(&serialized)?;
                Ok(next)
            });

        match attempt {
            Ok(next) => {
                let imported_lists: usize = categories.iter().map(|c| c.lists.len()).sum();
                let imported_tasks: usize = categories
                    .iter()
                    .flat_map(|c| c.lists.iter())
                    .map(|l| l.tasks.len())
                    .sum();
                let completed: usize = categories
                    .iter()
                    .flat_map(|c| c.lists.iter())
                    .flat_map(|l| l.tasks.iter())
                    .filter(|t| t.done)
                    .count();
                return Ok(GoogleTasksImportResult {
                    workspace: next,
                    categories,
                    lists: imported_lists,
                    tasks: imported_tasks,
                    completed,
                    left_out: left_out.len(),
                });
            }
            Err(CoreError::WorkspaceLimit(ref d)) if d.code.as_deref() == Some("size") => {
                let units: Vec<CompletedUnit> = completed_units(&all_groups)
                    .into_iter()
                    .filter(|u| !u.task_ids.iter().any(|id| left_out.contains(id)))
                    .collect();
                if units.is_empty() {
                    return Err(limit_err(
                        "Google Tasks doesn’t fit: Noticas would be too full. Delete some tasks, notes or lists and try again.",
                    ));
                }
                let remaining_tasks: usize = units.iter().map(|u| u.task_ids.len()).sum();
                let mut excess = remaining_tasks.div_ceil(4);
                for unit in units.into_iter().rev() {
                    if excess == 0 {
                        break;
                    }
                    if unit.task_ids.iter().any(|id| left_out.contains(id)) {
                        continue;
                    }
                    let count = unit.task_ids.len();
                    for id in unit.task_ids {
                        left_out.insert(id);
                    }
                    excess = excess.saturating_sub(count);
                }
            }
            Err(e) => return Err(e),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backup::zip_files;
    use crate::model::{group_tasks, sample_board, validate_state};

    fn export_of(lists: Vec<(&str, Vec<Value>)>) -> String {
        let items: Vec<Value> = lists
            .into_iter()
            .map(|(title, tasks)| json!({ "kind": "tasks#tasks", "title": title, "items": tasks }))
            .collect();
        json!({ "kind": "tasks#taskLists", "items": items }).to_string()
    }

    fn open_task(title: &str, extra: Value) -> Value {
        let mut obj = json!({ "id": title, "title": title, "status": "needsAction" });
        if let Some(m) = extra.as_object() {
            for (k, v) in m {
                obj[k] = v.clone();
            }
        }
        obj
    }

    fn done_task(title: &str, completed: &str, extra: Value) -> Value {
        let mut obj = json!({ "id": title, "title": title, "status": "completed", "completed": completed });
        if let Some(m) = extra.as_object() {
            for (k, v) in m {
                obj[k] = v.clone();
            }
        }
        obj
    }

    #[test]
    fn imports_in_google_order_with_subtasks_reminders_and_completed_tasks() {
        let raw = export_of(vec![
            (
                "My Tasks",
                vec![
                    open_task("Buy milk", json!({ "position": "2", "due": "2026-12-03T00:00:00.000Z", "notes": "Oat\r\nor soy" })),
                    open_task("Pick a gift", json!({ "position": "1", "parent": "Buy milk" })),
                    done_task("Call the bank", "2026-11-01T10:00:00Z", json!({ "position": "0" })),
                    done_task("Find the card", "2026-11-01T09:00:00Z", json!({ "parent": "Call the bank" })),
                    done_task("Pay rent", "2026-11-20T10:00:00Z", json!({ "position": "3" })),
                    open_task("Hidden", json!({ "hidden": true })),
                    open_task("Deleted", json!({ "deleted": true })),
                    open_task("   ", json!({})),
                    open_task("", json!({ "notes": "Note title\nThe rest", "position": "9" })),
                ],
            ),
            ("A list name that runs well over forty characters long", vec![]),
        ]);

        let ws = sample_board(None);
        let parsed = parse_google_tasks(&raw, 0).unwrap();
        let res = import_google_tasks(&ws, &parsed).unwrap();
        assert!(validate_state(&res.workspace));
        assert_eq!(res.workspace.categories.len(), ws.categories.len() + 1);
        assert_eq!(res.workspace.selected_id.as_deref(), Some(res.categories[0].id.as_str()));
        assert_eq!(res.categories[0].name, "Google Tasks");
        let list_names: Vec<&str> = res.categories[0].lists.iter().map(|l| l.name.as_str()).collect();
        assert_eq!(list_names, vec!["My Tasks", "A list name that runs well over forty c…"]);
        assert_eq!((res.lists, res.tasks, res.completed, res.left_out), (2, 6, 3, 0));

        let tasks = &res.categories[0].lists[0].tasks;
        let grouped = group_tasks(tasks);
        let active_titles: Vec<&str> = grouped.active.iter().map(|t| t.title.as_str()).collect();
        let completed_titles: Vec<&str> = grouped.completed.iter().map(|t| t.title.as_str()).collect();
        assert_eq!(active_titles, vec!["Buy milk", "Pick a gift", "Note title"]);
        assert_eq!(completed_titles, vec!["Pay rent", "Call the bank", "Find the card"]);
        let buy_milk = tasks.iter().find(|t| t.title == "Buy milk").unwrap();
        let pick_gift = tasks.iter().find(|t| t.title == "Pick a gift").unwrap();
        assert_eq!(grouped.parents.get(&pick_gift.id).map(String::as_str), Some(buy_milk.id.as_str()));
        assert_eq!(buy_milk.reminder.as_ref().map(|r| r.date.as_str()), Some("2026-12-03"));
        assert_eq!(buy_milk.details, "Oat\nor soy");
    }

    #[test]
    fn long_titles_and_links_are_preserved_and_non_http_links_dropped() {
        let long = "A".repeat(1100);
        let raw = export_of(vec![(
            "Inbox",
            vec![open_task(
                &long,
                json!({
                    "notes": "Note",
                    "links": [
                        { "type": "email", "description": "Re: invoice", "link": "https://mail.google.com/mail/#all/1" },
                        { "link": "javascript:alert(1)" }
                    ]
                }),
            )],
        )]);
        let res = import_google_tasks(&sample_board(None), &parse_google_tasks(&raw, 0).unwrap()).unwrap();
        let task = &res.categories[0].lists[0].tasks[0];
        assert_eq!(utf16_len(&task.title), 1024);
        assert_eq!(task.details, format!("{long}\n\nNote\n\nRe: invoice: https://mail.google.com/mail/#all/1"));
    }

    #[test]
    fn sheds_oldest_completed_tasks_when_exceeding_1mib_and_promotes_open_subtasks() {
        let notes = "x".repeat(10_000);
        let mut tasks = vec![
            done_task("Old", "2020-01-01T00:00:00Z", json!({})),
            open_task("Still open", json!({ "parent": "Old" })),
        ];
        for n in 0..120 {
            let day = (n % 28) + 1;
            let month = (n / 28) + 1;
            tasks.push(done_task(
                &format!("Done {n}"),
                &format!("2026-{month:02}-{day:02}T00:00:00Z"),
                json!({ "notes": notes }),
            ));
        }
        let raw = export_of(vec![("Big", tasks)]);
        let res = import_google_tasks(&sample_board(None), &parse_google_tasks(&raw, 0).unwrap()).unwrap();
        assert!(res.left_out > 0);
        let imported = &res.categories[0].lists[0].tasks;
        assert!(!imported.iter().any(|t| t.title == "Old"));
        let still_open = imported.iter().find(|t| t.title == "Still open").unwrap();
        assert!(still_open.parent_id.is_none());
        assert!(validate_state(&res.workspace));
    }

    #[test]
    fn reads_takeout_zip_and_rejects_non_google_tasks() {
        let raw = export_of(vec![("My Tasks", vec![open_task("From the zip", json!({}))])]);
        let zip = zip_files(&[("Takeout/Tasks/Tasks.json", raw.as_bytes())], 1_700_000_000_000).unwrap();
        assert_eq!(read_google_tasks_file(&zip).unwrap(), raw);
        assert_eq!(read_google_tasks_file(raw.as_bytes()).unwrap(), raw);

        let wrong_zip = zip_files(&[("Takeout/Mail/All.mbox", b"x")], 1_700_000_000_000).unwrap();
        assert!(read_google_tasks_file(&wrong_zip).unwrap_err().to_string().contains("no Google Tasks"));

        for bad in ["not json", "{}", r#"{"items":[{"items":"nope"}]}"#, r#"{"format":"noticas-backup"}"#] {
            assert!(matches!(parse_google_tasks(bad, 0), Err(CoreError::GoogleTasksFile(_))));
        }
    }

    #[test]
    fn rescues_subtasks_of_untitled_parents_and_flattens_deep_subtasks() {
        let payload = json!({
            "items": [{
                "title": "Work",
                "items": [
                    { "id": "empty-root", "title": "   ", "position": "0000" },
                    { "id": "rescued", "title": "Rescued child", "parent": "empty-root", "position": "0001" },
                    { "id": "rescued-grand", "title": "Rescued grandchild", "parent": "rescued", "position": "0002" },
                    { "id": "top", "title": "Top task", "position": "0010" },
                    { "id": "sub", "title": "Subtask", "parent": "top", "position": "0001" },
                    { "id": "grand", "title": "Grandchild", "parent": "sub", "position": "0002" },
                    { "id": "great", "title": "Great-grandchild", "parent": "grand", "position": "0003" },
                    { "id": "empty-sub", "title": "", "parent": "top", "position": "0004" },
                    { "id": "under-empty-sub", "title": "Under empty sub", "parent": "empty-sub", "position": "0001" }
                ]
            }]
        })
        .to_string();

        let res = import_google_tasks(&sample_board(None), &parse_google_tasks(&payload, 0).unwrap()).unwrap();
        let imported = &res.categories[0].lists[0].tasks;
        let rescued_id = imported[0].id.as_str();
        let top_id = imported[2].id.as_str();
        let pairs: Vec<(&str, Option<&str>)> = imported
            .iter()
            .map(|t| (t.title.as_str(), t.parent_id.as_deref()))
            .collect();
        assert_eq!(
            pairs,
            vec![
                ("Rescued child", None),
                ("Rescued grandchild", Some(rescued_id)),
                ("Top task", None),
                ("Subtask", Some(top_id)),
                ("Grandchild", Some(top_id)),
                ("Great-grandchild", Some(top_id)),
                ("Under empty sub", Some(top_id)),
            ]
        );
        assert!(validate_state(&res.workspace));
    }

    #[test]
    fn scheduled_time_converts_with_tz_offset() {
        let raw = export_of(vec![(
            "Timed",
            vec![open_task(
                "Meeting",
                json!({
                    "scheduled_time": [
                        { "start": "2026-12-08T14:30:00Z", "current": true }
                    ]
                }),
            )],
        )]);
        let parsed = parse_google_tasks(&raw, -300).unwrap();
        let task = &parsed[0].groups[0][0];
        let rem = task.reminder.as_ref().unwrap();
        assert_eq!(rem.date, "2026-12-08");
        assert_eq!(rem.time.as_deref(), Some("09:30"));
    }

    #[test]
    fn non_ascii_timestamps_do_not_panic() {
        assert_eq!(parse_iso_timestamp_ms("2026-12-08😀T14:30:00Z"), 0);
        assert_eq!(parse_iso_timestamp_ms("😀😀😀😀😀😀"), 0);
        assert_eq!(parse_iso_timestamp_ms("2026-12-08T14:30:00+😀0:00"), 0);
        let raw = export_of(vec![(
            "Unicode",
            vec![open_task(
                "Safe",
                json!({
                    "updated": "2026-12-08😀T14:30:00Z",
                    "scheduled_time": [{ "start": "😀😀😀😀😀😀", "current": true }]
                }),
            )],
        )]);
        let parsed = parse_google_tasks(&raw, 0).unwrap();
        assert_eq!(parsed[0].groups[0][0].title, "Safe");
        assert!(parsed[0].groups[0][0].reminder.is_none());
    }
}
