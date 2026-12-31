use super::text::{safe_cut_utf16, slice_utf16, truncate_utf16, utf16_len};
use super::types::{
    is_note, is_shared_list, reminder_key, Category, Item, List, TrashEntry, Workspace, TITLE_LIMIT,
};
use super::version::stamp_version;
use crate::reminders::own_reminder;
use crate::seeded::ImageRef;
use crate::unicode_tables::js_trim;
use serde_json::Value;
use std::collections::{HashMap, HashSet};

/// Puts each of `own` back among `lists` where it stands in `before` (list IDs, in order): after the nearest list
/// ahead of it there that is among them, or first when none is (helpers.js inTheirPlaces).
pub fn put_in_their_places(before: &[String], lists: &mut Vec<List>, own: Vec<List>) {
    for list in own {
        let index = before.iter().position(|id| *id == list.id).unwrap_or(0);
        let at = before[..index]
            .iter()
            .rev()
            .find_map(|ahead| lists.iter().position(|l| l.id == *ahead))
            .map_or(0, |i| i + 1);
        lists.insert(at, list);
    }
}

pub fn task_children<'a>(tasks: &'a [Item], parent_id: &str) -> Vec<&'a Item> {
    let parents = group_tasks(tasks).parents;
    tasks
        .iter()
        .filter(|t| {
            t.parent_id.as_deref() == Some(parent_id)
                && (t.done || parents.get(&t.id).map(String::as_str) == Some(parent_id))
        })
        .collect()
}

/// An open task separated from its open (or missing) parent is already shown at the top level; drop the stale link
/// before a later move, completion, or deletion can put them back together and silently re-adopt it.
pub fn clear_detached_parents(tasks: &mut [Item]) {
    let parents = group_tasks(tasks).parents;
    let done_by_id: HashMap<String, bool> = tasks.iter().map(|t| (t.id.clone(), t.done)).collect();
    for task in tasks.iter_mut() {
        if task.done || parents.contains_key(&task.id) {
            continue;
        }
        if let Some(ref pid) = task.parent_id {
            if !done_by_id.get(pid).copied().unwrap_or(false) {
                task.parent_id = None;
            }
        }
    }
}

/// An item's reminder as a shared list's pointer keeps it: marked as a note's, since the workspace holds it apart from
/// the note (model.js pointerReminder; see version 11 there).
pub fn pointer_reminder(item: &Item) -> Option<Value> {
    let mut value = serde_json::to_value(own_reminder(item.reminder.as_ref()?)).ok()?;
    if is_note(item) {
        value.as_object_mut()?.insert("note".to_string(), Value::Bool(true));
    }
    Some(value)
}

/// What a reminder's notification says. A note without a title goes by the first line of its text, with the rest under
/// it (reminders.js reminderText).
pub fn reminder_text(item: &Item) -> (String, String) {
    if !item.title.is_empty() {
        return (item.title.clone(), item.details.clone());
    }
    let trimmed = js_trim(&item.details);
    let (first, rest) = match trimmed.split_once('\n') {
        Some((f, r)) => (js_trim(f), js_trim(r)),
        None => (js_trim(trimmed), ""),
    };
    let title = if first.is_empty() {
        "Image".to_string()
    } else {
        first.to_string()
    };
    (title, rest.to_string())
}

pub fn split_board(board: &Workspace) -> (Workspace, HashMap<String, List>) {
    let mut lists_out = HashMap::new();
    let mut ws = board.clone();
    for cat in &mut ws.categories {
        for list in &mut cat.lists {
            if !is_shared_list(list) {
                continue;
            }
            if list.unavailable.is_some() {
                list.tasks = Vec::new();
                list.unavailable = None;
                continue;
            }
            if let Some(ref sid) = list.shared_id {
                lists_out.insert(sid.clone(), list.clone());
            }
            let mut rems = serde_json::Map::new();
            for t in &list.tasks {
                if !t.done {
                    if let Some(v) = pointer_reminder(t) {
                        rems.insert(t.id.clone(), v);
                    }
                }
            }
            list.reminders = if rems.is_empty() { None } else { Some(rems) };
            list.tasks = Vec::new();
            list.unavailable = None;
        }
    }
    ws.trash.retain(|e| e.shared.is_none());
    stamp_version(&mut ws);
    (ws, lists_out)
}

pub fn item_name(item: &Item) -> String {
    if !item.title.is_empty() {
        return item.title.clone();
    }
    let first = js_trim(&item.details)
        .split('\n')
        .next()
        .map(js_trim)
        .unwrap_or("");
    if !first.is_empty() {
        return first.to_string();
    }
    if item.images.as_ref().is_some_and(|v| !v.is_empty()) {
        return "Image".to_string();
    }
    String::new()
}

pub fn has_images(workspace: &Workspace) -> bool {
    for cat in &workspace.categories {
        for list in &cat.lists {
            for task in &list.tasks {
                if task.images.as_ref().is_some_and(|v| !v.is_empty()) {
                    return true;
                }
            }
        }
    }
    for entry in &workspace.trash {
        if trash_entry_has_images(entry) {
            return true;
        }
    }
    false
}

fn trash_entry_has_images(entry: &TrashEntry) -> bool {
    match entry.kind.as_str() {
        "task" => {
            if entry
                .entity
                .get("images")
                .and_then(|v| v.as_array())
                .is_some_and(|a| !a.is_empty())
            {
                return true;
            }
            if let Some(ref children) = entry.children {
                if children
                    .iter()
                    .any(|c| c.images.as_ref().is_some_and(|v| !v.is_empty()))
                {
                    return true;
                }
            }
            false
        }
        "list" => entry
            .entity
            .get("tasks")
            .and_then(|v| v.as_array())
            .is_some_and(|tasks| {
                tasks.iter().any(|t| {
                    t.get("images")
                        .and_then(|v| v.as_array())
                        .is_some_and(|a| !a.is_empty())
                })
            }),
        "category" => entry
            .entity
            .get("lists")
            .and_then(|v| v.as_array())
            .is_some_and(|lists| {
                lists.iter().any(|l| {
                    l.get("tasks")
                        .and_then(|v| v.as_array())
                        .is_some_and(|tasks| {
                            tasks.iter().any(|t| {
                                t.get("images")
                                    .and_then(|v| v.as_array())
                                    .is_some_and(|a| !a.is_empty())
                            })
                        })
                })
            }),
        _ => false,
    }
}

pub fn workspace_images(workspace: &Workspace) -> HashMap<String, ImageRef> {
    let mut map = HashMap::new();
    let mut add_items = |items: &[Item]| {
        for item in items {
            if let Some(ref imgs) = item.images {
                for img in imgs {
                    map.entry(img.id.clone()).or_insert_with(|| img.clone());
                }
            }
        }
    };
    for cat in &workspace.categories {
        for list in &cat.lists {
            add_items(&list.tasks);
        }
    }
    for entry in &workspace.trash {
        match entry.kind.as_str() {
            "task" => {
                if let Ok(item) = serde_json::from_value::<Item>(entry.entity.clone()) {
                    add_items(&[item]);
                }
                if let Some(ref children) = entry.children {
                    add_items(children);
                }
            }
            "list" => {
                if let Ok(list) = serde_json::from_value::<List>(entry.entity.clone()) {
                    add_items(&list.tasks);
                }
            }
            "category" => {
                if let Ok(cat) = serde_json::from_value::<Category>(entry.entity.clone()) {
                    for list in &cat.lists {
                        add_items(&list.tasks);
                    }
                }
            }
            _ => {}
        }
    }
    map
}

pub struct GroupedTasks<'a> {
    pub active: Vec<&'a Item>,
    pub completed: Vec<&'a Item>,
    pub parents: HashMap<String, String>,
}

pub fn group_tasks(tasks: &[Item]) -> GroupedTasks<'_> {
    let active: Vec<&Item> = tasks.iter().filter(|t| !t.done).collect();
    let mut completed: Vec<&Item> = tasks.iter().filter(|t| t.done).collect();
    completed.sort_by_key(|a| std::cmp::Reverse(a.completed_order.unwrap_or(0)));
    let mut parents = HashMap::new();
    for section in [&active, &completed] {
        let mut root: Option<&str> = None;
        for task in section {
            if let Some(r) = root {
                if task.parent_id.as_deref() == Some(r) {
                    parents.insert(task.id.clone(), r.to_string());
                    continue;
                }
            }
            // A note is never a parent.
            root = if is_note(task) { None } else { Some(task.id.as_str()) };
        }
    }
    GroupedTasks {
        active,
        completed,
        parents,
    }
}

fn natural_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    let mut ai = a.chars().peekable();
    let mut bi = b.chars().peekable();
    loop {
        match (ai.peek().copied(), bi.peek().copied()) {
            (None, None) => return std::cmp::Ordering::Equal,
            (None, Some(_)) => return std::cmp::Ordering::Less,
            (Some(_), None) => return std::cmp::Ordering::Greater,
            (Some(ac), Some(bc)) if ac.is_ascii_digit() && bc.is_ascii_digit() => {
                let mut a_digits = String::new();
                while let Some(&c) = ai.peek() {
                    if c.is_ascii_digit() {
                        a_digits.push(c);
                        ai.next();
                    } else {
                        break;
                    }
                }
                let mut b_digits = String::new();
                while let Some(&c) = bi.peek() {
                    if c.is_ascii_digit() {
                        b_digits.push(c);
                        bi.next();
                    } else {
                        break;
                    }
                }
                let a_trim = a_digits.trim_start_matches('0');
                let b_trim = b_digits.trim_start_matches('0');
                let ord = a_trim.len().cmp(&b_trim.len()).then_with(|| a_trim.cmp(b_trim));
                if ord != std::cmp::Ordering::Equal {
                    return ord;
                }
            }
            (Some(ac), Some(bc)) => {
                ai.next();
                bi.next();
                let ord = ac.cmp(&bc);
                if ord != std::cmp::Ordering::Equal {
                    return ord;
                }
            }
        }
    }
}

pub fn sorted_task_groups<'a>(tasks: &'a [Item], sort_order: &str) -> GroupedTasks<'a> {
    let grouped = group_tasks(tasks);
    if sort_order == "manual" {
        return grouped;
    }
    // Group active tasks into (root, children) units and sort roots (and children within each root)
    // Sorted, a list shows its open tasks first and its notes after them, each sorted (model.js sortedTaskGroups).
    let notes: Vec<&Item> = grouped.active.iter().copied().filter(|t| is_note(t)).collect();
    let mut units: Vec<(&Item, Vec<&Item>)> = Vec::new();
    for task in grouped.active.iter().filter(|t| !is_note(t)) {
        if grouped.parents.contains_key(&task.id) {
            if let Some(last) = units.last_mut() {
                last.1.push(*task);
            }
        } else {
            units.push((*task, Vec::new()));
        }
    }
    type KeyedTask<'a> = (&'a Item, String);
    type KeyedUnit<'a> = (&'a Item, String, Vec<KeyedTask<'a>>);
    let mut keyed_units: Vec<KeyedUnit<'_>> = units
        .into_iter()
        .map(|(root, subs)| {
            let rk = item_name(root).to_lowercase();
            let ksubs = subs
                .into_iter()
                .map(|s| {
                    let sk = item_name(s).to_lowercase();
                    (s, sk)
                })
                .collect();
            (root, rk, ksubs)
        })
        .collect();
    let cmp_keyed = |a: &Item, ak: &str, b: &Item, bk: &str| -> std::cmp::Ordering {
        if sort_order == "reminder" {
            match (&a.reminder, &b.reminder) {
                (Some(ra), Some(rb)) => reminder_key(ra).cmp(&reminder_key(rb)),
                (Some(_), None) => std::cmp::Ordering::Less,
                (None, Some(_)) => std::cmp::Ordering::Greater,
                (None, None) => std::cmp::Ordering::Equal,
            }
        } else {
            natural_cmp(ak, bk)
        }
    };
    keyed_units.sort_by(|(a, ak, _), (b, bk, _)| cmp_keyed(a, ak, b, bk));
    let mut active = Vec::with_capacity(grouped.active.len());
    for (root, _, mut subs) in keyed_units {
        subs.sort_by(|(a, ak), (b, bk)| cmp_keyed(a, ak, b, bk));
        active.push(root);
        for (s, _) in subs {
            active.push(s);
        }
    }
    let mut keyed_notes: Vec<(&Item, String)> = notes
        .into_iter()
        .map(|n| {
            let nk = item_name(n).to_lowercase();
            (n, nk)
        })
        .collect();
    keyed_notes.sort_by(|(a, ak), (b, bk)| cmp_keyed(a, ak, b, bk));
    for (n, _) in keyed_notes {
        active.push(n);
    }
    let completed = if sort_order == "name" {
        // Sort completed tasks by name as well, keeping subtask blocks under their parent (model.js).
        let mut comp_units: Vec<KeyedUnit<'_>> = Vec::new();
        for task in &grouped.completed {
            if grouped.parents.contains_key(&task.id) {
                if let Some(last) = comp_units.last_mut() {
                    last.2.push((*task, item_name(task).to_lowercase()));
                    continue;
                }
            }
            comp_units.push((*task, item_name(task).to_lowercase(), Vec::new()));
        }
        comp_units.sort_by(|(_, ak, _), (_, bk, _)| natural_cmp(ak, bk));
        let mut sorted_comp = Vec::with_capacity(grouped.completed.len());
        for (root, _, mut subs) in comp_units {
            subs.sort_by(|(_, ak), (_, bk)| natural_cmp(ak, bk));
            sorted_comp.push(root);
            for (s, _) in subs {
                sorted_comp.push(s);
            }
        }
        sorted_comp
    } else {
        grouped.completed
    };
    GroupedTasks {
        active,
        completed,
        parents: grouped.parents,
    }
}

pub fn prepend_completed_tasks(tasks: &mut [Item], group_ids: &[String]) {
    let group_set: HashSet<&str> = group_ids.iter().map(|s| s.as_str()).collect();
    let mut other_completed: Vec<usize> = tasks
        .iter()
        .enumerate()
        .filter(|(_, t)| t.done && !group_set.contains(t.id.as_str()))
        .map(|(i, _)| i)
        .collect();
    other_completed.sort_by(|&a, &b| {
        tasks[b]
            .completed_order
            .unwrap_or(0)
            .cmp(&tasks[a].completed_order.unwrap_or(0))
    });
    let first_order = other_completed
        .first()
        .and_then(|&i| tasks[i].completed_order)
        .unwrap_or(0);
    let max_safe: i64 = 9_007_199_254_740_991;
    let group_positions: Vec<(usize, usize)> = {
        let mut group_idx: HashMap<&str, usize> = HashMap::with_capacity(group_ids.len());
        for (i, t) in tasks.iter().enumerate() {
            if group_set.contains(t.id.as_str()) {
                group_idx.insert(t.id.as_str(), i);
            }
        }
        group_ids
            .iter()
            .enumerate()
            .filter_map(|(pos, gid)| group_idx.get(gid.as_str()).map(|&idx| (pos, idx)))
            .collect()
    };
    if first_order > max_safe - group_ids.len() as i64 {
        let total = (group_ids.len() + other_completed.len()) as i64;
        let mut pos = 0i64;
        for (_, idx) in group_positions {
            tasks[idx].completed_order = Some(total - pos);
            pos += 1;
        }
        for idx in other_completed {
            tasks[idx].completed_order = Some(total - pos);
            pos += 1;
        }
    } else {
        let n = group_ids.len() as i64;
        for (i, idx) in group_positions {
            tasks[idx].completed_order = Some(first_order + n - i as i64);
        }
    }
}

fn has_next(item: &Item) -> bool {
    item.reminder.as_ref().is_some_and(|r| r.next.is_some())
}

pub fn to_note(item: &mut Item, now_ms: i64) {
    // A completed task's reminder has been and gone, so only an open one's stays.
    if item.done || has_next(item) {
        item.reminder = None;
    }
    item.kind = Some("note".to_string());
    item.done = false;
    item.completed_order = None;
    item.parent_id = None;
    if item.created.is_none() {
        item.created = Some(now_ms);
    }
    if item.edited.is_none() {
        item.edited = Some(now_ms);
    }
}

fn strip_leading_bullet(s: &str) -> &str {
    let rest = s
        .strip_prefix('•')
        .or_else(|| s.strip_prefix('-'))
        .or_else(|| s.strip_prefix('*'));
    if let Some(after) = rest {
        let trimmed = after.trim_start();
        if trimmed.len() < after.len() {
            return trimmed;
        }
    }
    s
}

pub fn to_task(item: &mut Item) {
    item.kind = None;
    item.created = None;
    item.edited = None;
    if js_trim(&item.title).is_empty() {
        let trimmed = js_trim(&item.details).to_string();
        let mut lines = trimmed.split('\n');
        let first = strip_leading_bullet(js_trim(lines.next().unwrap_or(""))).to_string();
        let rest: Vec<&str> = lines.collect();
        let mut title = first;
        let mut overflow = String::new();
        if utf16_len(&title) > TITLE_LIMIT {
            let prefix = truncate_utf16(&title, TITLE_LIMIT);
            let cut_u16 = prefix
                .rfind(' ')
                .map(|byte_idx| utf16_len(&prefix[..byte_idx]))
                .filter(|&u| u > 0)
                .unwrap_or_else(|| safe_cut_utf16(&title, TITLE_LIMIT));
            overflow = js_trim(&slice_utf16(&title, cut_u16, utf16_len(&title))).to_string();
            title = js_trim(&slice_utf16(&title, 0, cut_u16)).to_string();
        }
        item.title = if title.is_empty() {
            "Image".to_string()
        } else {
            title
        };
        let mut detail_parts = Vec::new();
        if !overflow.is_empty() {
            detail_parts.push(overflow.as_str());
        }
        for r in rest {
            detail_parts.push(r);
        }
        item.details = js_trim(&detail_parts.join("\n")).to_string();
    }
}

/// Gives each item the form of its kind: a note loses what only a task has, and a task what only a note has. A task
/// whose parent is a note stands on its own. `items` is a whole list's (model.js fitItems).
pub fn fit_items(items: &mut [Item], now_ms: i64) {
    for item in items.iter_mut() {
        if is_note(item) {
            if item.done || item.completed_order.is_some() || has_next(item) || item.parent_id.is_some() {
                to_note(item, now_ms);
            }
        } else if item.kind.is_some()
            || item.created.is_some()
            || item.edited.is_some()
            || js_trim(&item.title).is_empty()
        {
            to_task(item);
        }
    }
    let notes: HashSet<String> = items.iter().filter(|i| is_note(i)).map(|i| i.id.clone()).collect();
    for item in items.iter_mut() {
        if item.parent_id.as_ref().is_some_and(|p| notes.contains(p)) {
            item.parent_id = None;
        }
    }
}

/// Turns the task at `index` into a note or the note into a task, in place (model.js setItemKind). An open one's
/// reminder stays with it, and a task's subtasks stay where they are as tasks of their own.
pub fn set_item_kind(tasks: &mut [Item], index: usize, note: bool, now_ms: i64) {
    let Some(target) = tasks.get(index) else {
        return;
    };
    if note {
        if is_note(target) {
            return;
        }
        let id = target.id.clone();
        let was_subtask_of = target.parent_id.clone();
        for child in tasks.iter_mut() {
            if child.parent_id.as_deref() == Some(id.as_str()) {
                child.parent_id = None;
            }
        }
        if let Some(item) = tasks.get_mut(index) {
            to_note(item, now_ms);
            if !js_trim(&item.title).is_empty()
                && js_trim(&item.details).is_empty()
                && item.images.as_ref().is_none_or(|imgs| imgs.is_empty())
            {
                item.details = js_trim(&item.title).to_string();
                item.title.clear();
            }
            item.created = Some(now_ms);
            item.edited = Some(now_ms);
        }
        if let Some(parent_id) = was_subtask_of {
            let mut after = index;
            while after + 1 < tasks.len()
                && tasks[after + 1].parent_id.as_deref() == Some(parent_id.as_str())
            {
                after += 1;
            }
            if after > index {
                tasks[index..=after].rotate_left(1);
            }
        }
    } else if is_note(target) {
        if let Some(item) = tasks.get_mut(index) {
            to_task(item);
        }
    }
}
