//! A workspace this device and the cloud both changed in ways Noticas can't combine on its own, as the web's
//! sync.js reviewCloud keeps it: sync stops, the board says edits need review, and the person chooses each change,
//! or the whole workspace to keep (sync-dialog.js showSyncDialog). The version not kept stays as a recovery copy.

use noticas_core::error::CoreError;
use noticas_core::model::{fit_workspace_limits, is_note, item_name, stamp_version, validate_state, Category, Item, List, Workspace};
use noticas_core::workspace_merge::{MergeIssue, MergeOutcome};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Issue {
    pub id: String,
    pub title: String,
    pub field: String,
    pub device: String,
    pub cloud: String,
}

impl From<&MergeIssue> for Issue {
    fn from(i: &MergeIssue) -> Self {
        Issue { id: i.id.clone(), title: i.title.clone(), field: i.field.clone(), device: i.device.clone(), cloud: i.cloud.clone() }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Conflict {
    #[serde(default)]
    pub account_id: String,
    pub revision: String,
    pub generation: u64,
    pub workspace: Workspace,
    #[serde(default)]
    pub older: bool,
    #[serde(default)]
    pub first: bool,
    #[serde(default)]
    pub complex: bool,
    #[serde(default)]
    pub limit: Option<String>,
    /// The changes to choose, when Noticas can combine everything else.
    #[serde(default)]
    pub issues: Option<Vec<Issue>>,
    /// Choices made in an earlier round, by issue ID: "device", "cloud" or { "text": … }.
    #[serde(default)]
    pub choices: HashMap<String, Value>,
}

fn path(dir: &Path, account_id: &str) -> PathBuf {
    if account_id.is_empty() {
        dir.join("conflict.json")
    } else {
        dir.join(format!("conflict-{account_id}.json"))
    }
}

fn invalidate_cache(p: &Path) {
    if let Some(map) = crate::runtime::hold(&crate::runtime::runtime().conflict_cache).as_mut() {
        map.remove(p);
    }
}

fn read_cached(dir: &Path, account_id: &str) -> Option<Arc<Conflict>> {
    if account_id.is_empty() {
        return None;
    }
    let p = path(dir, account_id);
    let stamp = crate::store::file_stamp_opt(&p);
    if let Some(hit) = crate::runtime::hold(&crate::runtime::runtime().conflict_cache)
        .as_ref()
        .and_then(|map| map.get(&p))
        .filter(|(s, _)| *s == stamp)
        .map(|(_, val)| val.clone())
    {
        return hit;
    }
    let parsed = match stamp {
        None => None,
        Some(_) => fs::read_to_string(&p)
            .ok()
            .and_then(|s| serde_json::from_str::<Conflict>(&s).ok())
            .and_then(|mut c| {
                // TEMPORARY: a conflict kept when lists were for tasks or for notes (convert_workspace_notes_lists).
                noticas_core::model::convert_workspace_notes_lists(&mut c.workspace);
                (c.account_id == account_id).then(|| Arc::new(c))
            }),
    };
    let final_stamp = crate::store::file_stamp_opt(&p);
    if final_stamp == stamp {
        crate::runtime::hold(&crate::runtime::runtime().conflict_cache)
            .get_or_insert_with(HashMap::new)
            .insert(p, (stamp, parsed.clone()));
    }
    parsed
}

pub fn read(dir: &Path, account_id: &str) -> Option<Conflict> {
    read_cached(dir, account_id).map(|arc| (*arc).clone())
}

pub fn write(dir: &Path, c: &Conflict) -> Result<(), String> {
    if c.account_id.is_empty() {
        return Ok(());
    }
    let p = path(dir, &c.account_id);
    let s = serde_json::to_string(c).map_err(|e| e.to_string())?;
    let res = crate::write_atomic(&p, s.as_bytes());
    invalidate_cache(&p);
    res
}

pub fn clear(dir: &Path, account_id: &str) {
    let p = path(dir, account_id);
    let _ = fs::remove_file(&p);
    invalidate_cache(&p);
}

fn task_count(c: &Category) -> usize {
    c.lists.iter().filter(|l| l.shared_id.is_none()).map(|l| l.tasks.len()).sum()
}

fn plural(n: usize, one: &str, many: &str) -> String {
    format!("{n} {}", if n == 1 { one } else { many })
}

/// "2 categories, 14 tasks", as the web's count().
pub fn count(ws: &Workspace) -> String {
    let tasks: usize = ws.categories.iter().map(task_count).sum();
    format!("{}, {}", plural(ws.categories.len(), "category", "categories"), plural(tasks, "task", "tasks"))
}

fn describe_category(c: &Category) -> String {
    if c.lists.is_empty() {
        return "Empty category".into();
    }
    format!("{}, {}", plural(c.lists.len(), "list", "lists"), plural(task_count(c), "item", "items"))
}

fn describe_list(l: &List) -> String {
    if l.shared_id.is_some() {
        return "Shared list".into();
    }
    let notes = l.tasks.iter().filter(|t| is_note(t)).count();
    let tasks = l.tasks.len() - notes;
    match (tasks, notes) {
        (0, 0) => "Empty list".into(),
        (t, 0) => plural(t, "task", "tasks"),
        (0, n) => plural(n, "note", "notes"),
        (t, n) => format!("{}, {}", plural(t, "task", "tasks"), plural(n, "note", "notes")),
    }
}

fn reminder_value(t: &Item) -> Option<Value> {
    let mut v = serde_json::to_value(t.reminder.as_ref()?).ok()?;
    if let Some(o) = v.as_object_mut() {
        o.remove("next");
    }
    Some(v)
}

fn describe_reminder(r: Option<&Value>) -> String {
    let Some(r) = r else { return "No reminder".into() };
    let mut parts: Vec<String> = Vec::new();
    for k in ["date", "time"] {
        if let Some(s) = r.get(k).and_then(|v| v.as_str()) {
            if !s.is_empty() {
                parts.push(s.to_string());
            }
        }
    }
    if let Some(rep) = r.get("repeat").filter(|v| !v.is_null()) {
        let every = rep.get("every").map(|v| v.to_string()).unwrap_or_default();
        let unit = rep.get("unit").and_then(|v| v.as_str()).unwrap_or("");
        parts.push(format!("repeats every {every} {unit}"));
    }
    parts.join(" ")
}

fn images_len(t: &Item) -> usize {
    t.images.as_ref().map_or(0, |v| v.len())
}

fn describe_images(n: usize) -> String {
    match n {
        0 => "No images".into(),
        1 => "1 image".into(),
        n => format!("{n} images"),
    }
}

fn image_ids(t: &Item) -> Vec<String> {
    t.images.as_ref().map(|v| v.iter().map(|i| i.id.clone()).collect()).unwrap_or_default()
}

fn describe_item(t: &Item) -> String {
    let mut parts: Vec<String> = Vec::new();
    if !t.title.is_empty() {
        parts.push(t.title.clone());
    }
    if !t.details.is_empty() {
        parts.push(t.details.clone());
    }
    if t.done {
        parts.push("Completed".into());
    }
    if t.reminder.is_some() {
        parts.push(format!("Reminder: {}", describe_reminder(reminder_value(t).as_ref())));
    }
    if images_len(t) > 0 {
        parts.push(describe_images(images_len(t)));
    }
    if parts.is_empty() { "Empty".into() } else { parts.join("\n") }
}

struct Index<'a> {
    categories: HashMap<&'a str, &'a Category>,
    lists: HashMap<&'a str, (&'a List, &'a Category)>,
    tasks: HashMap<&'a str, (&'a Item, &'a List, &'a Category)>,
    order: (Vec<&'a str>, Vec<&'a str>, Vec<&'a str>),
}

fn index(ws: &Workspace) -> Index<'_> {
    let mut ix = Index { categories: HashMap::new(), lists: HashMap::new(), tasks: HashMap::new(), order: (vec![], vec![], vec![]) };
    for c in &ws.categories {
        ix.categories.insert(&c.id, c);
        ix.order.0.push(&c.id);
        for l in &c.lists {
            ix.lists.insert(&l.id, (l, c));
            ix.order.1.push(&l.id);
            if l.shared_id.is_some() {
                continue;
            }
            for t in &l.tasks {
                ix.tasks.insert(&t.id, (t, l, c));
                ix.order.2.push(&t.id);
            }
        }
    }
    ix
}

fn ids<'a>(a: &[&'a str], b: &[&'a str]) -> Vec<&'a str> {
    let mut seen = HashSet::new();
    a.iter().chain(b.iter()).filter(|id| seen.insert(**id)).copied().collect()
}

/// When a workspace was last changed, in Unix ms: its own `updatedAt` when present, or the latest timestamp
/// found on its items, categories, lists or trash as a fallback for older snapshots.
pub fn workspace_updated_at(ws: &Workspace) -> Option<i64> {
    if let Some(t) = ws.extra.get("updatedAt").and_then(|v| v.as_i64()).filter(|&t| t > 0) {
        return Some(t);
    }
    let mut latest = 0i64;
    let mut check = |v: Option<i64>| {
        if let Some(t) = v {
            if t > latest {
                latest = t;
            }
        }
    };
    for c in &ws.categories {
        check(c.archived_at);
        for l in &c.lists {
            check(l.archived_at);
            if l.shared_id.is_some() {
                continue;
            }
            for t in &l.tasks {
                check(t.edited);
                check(t.created);
            }
        }
    }
    for entry in &ws.trash {
        check(entry.deleted);
    }
    (latest > 0).then_some(latest)
}

/// The web's workspaceDifferences: what differs between the two copies, said for a person.
/// Each entry carries a stable `id` (`cat:<id>`, `list:<id>`, `task:<id>`) that `combine_by_choice` accepts.
pub fn differences(device: &Workspace, cloud: &Workspace) -> Vec<Value> {
    let d = index(device);
    let c = index(cloud);
    let mut out = Vec::new();
    let diff = |id: String, title: &str, context: String, dev: String, cld: String| {
        json!({ "id": id, "title": title, "context": context, "device": dev, "cloud": cld })
    };

    for id in ids(&d.order.0, &c.order.0) {
        match (d.categories.get(id), c.categories.get(id)) {
            (Some(dv), None) => out.push(diff(format!("cat:{id}"), &dv.name, "Category".into(), describe_category(dv), "Not in cloud".into())),
            (None, Some(cl)) => out.push(diff(format!("cat:{id}"), &cl.name, "Category".into(), "Not on this device".into(), describe_category(cl))),
            (Some(dv), Some(cl)) if dv.name != cl.name => {
                out.push(diff(format!("cat:{id}"), &dv.name, "Category · Name".into(), dv.name.clone(), cl.name.clone()))
            }
            _ => {}
        }
    }

    for id in ids(&d.order.1, &c.order.1) {
        match (d.lists.get(id), c.lists.get(id)) {
            (Some((l, cat)), None) => {
                if c.categories.contains_key(cat.id.as_str()) {
                    out.push(diff(format!("list:{id}"), &l.name, format!("{} · List", cat.name), describe_list(l), "Not in cloud".into()));
                }
            }
            (None, Some((l, cat))) => {
                if d.categories.contains_key(cat.id.as_str()) {
                    out.push(diff(format!("list:{id}"), &l.name, format!("{} · List", cat.name), "Not on this device".into(), describe_list(l)));
                }
            }
            (Some((dl, dc)), Some((cl, cc))) => {
                let (mut dp, mut cp) = (Vec::new(), Vec::new());
                if dl.name != cl.name {
                    dp.push(format!("Name: {}", dl.name));
                    cp.push(format!("Name: {}", cl.name));
                }
                if dc.id != cc.id {
                    dp.push(format!("Category: {}", dc.name));
                    cp.push(format!("Category: {}", cc.name));
                }
                if !dp.is_empty() {
                    out.push(diff(format!("list:{id}"), &dl.name, format!("{} · List", dc.name), dp.join("\n"), cp.join("\n")));
                }
            }
            _ => {}
        }
    }

    for id in ids(&d.order.2, &c.order.2) {
        match (d.tasks.get(id), c.tasks.get(id)) {
            (Some((t, l, cat)), None) => {
                if c.lists.contains_key(l.id.as_str()) {
                    out.push(diff(format!("task:{id}"), &item_name(t), format!("{} › {}", cat.name, l.name), describe_item(t), "Not in cloud".into()));
                }
            }
            (None, Some((t, l, cat))) => {
                if d.lists.contains_key(l.id.as_str()) {
                    out.push(diff(format!("task:{id}"), &item_name(t), format!("{} › {}", cat.name, l.name), "Not on this device".into(), describe_item(t)));
                }
            }
            (Some((dt, dl, dc)), Some((ct, cl, cc))) => {
                let (mut dp, mut cp) = (Vec::new(), Vec::new());
                if dl.id != cl.id {
                    dp.push(format!("List: {} › {}", dc.name, dl.name));
                    cp.push(format!("List: {} › {}", cc.name, cl.name));
                }
                if is_note(dt) != is_note(ct) {
                    dp.push(if is_note(dt) { "Note" } else { "Task" }.into());
                    cp.push(if is_note(ct) { "Note" } else { "Task" }.into());
                }
                let or_empty = |s: &str| if s.is_empty() { "Empty".to_string() } else { s.to_string() };
                if dt.title != ct.title {
                    dp.push(format!("Title: {}", or_empty(&dt.title)));
                    cp.push(format!("Title: {}", or_empty(&ct.title)));
                }
                if dt.details != ct.details {
                    dp.push(format!("Details: {}", or_empty(&dt.details)));
                    cp.push(format!("Details: {}", or_empty(&ct.details)));
                }
                if dt.done != ct.done {
                    dp.push(if dt.done { "Completed" } else { "Open" }.into());
                    cp.push(if ct.done { "Completed" } else { "Open" }.into());
                }
                let (dr, cr) = (reminder_value(dt), reminder_value(ct));
                if dr != cr {
                    dp.push(format!("Reminder: {}", describe_reminder(dr.as_ref())));
                    cp.push(format!("Reminder: {}", describe_reminder(cr.as_ref())));
                }
                if image_ids(dt) != image_ids(ct) {
                    dp.push(describe_images(images_len(dt)));
                    cp.push(describe_images(images_len(ct)));
                }
                if dt.parent_id != ct.parent_id {
                    dp.push(if dt.parent_id.is_some() { "Subtask" } else { "Top-level task" }.into());
                    cp.push(if ct.parent_id.is_some() { "Subtask" } else { "Top-level task" }.into());
                }
                if !dp.is_empty() {
                    let name = { let n = item_name(dt); if n.is_empty() { item_name(ct) } else { n } };
                    out.push(diff(format!("task:{id}"), &name, format!("{} › {}", dc.name, dl.name), dp.join("\n"), cp.join("\n")));
                }
            }
            _ => {}
        }
    }
    out
}

/// Combines `device` and `cloud` workspaces using per-difference choices (`"device"` or `"cloud"`)
/// keyed by the diff IDs returned by `differences`.
pub fn combine_by_choice(
    device: &Workspace,
    cloud: &Workspace,
    choices: &HashMap<String, String>,
    now: i64,
) -> MergeOutcome {
    let pick_cloud = |key: &str| choices.get(key).map(|s| s.as_str()) == Some("cloud");
    let mut result = device.clone();
    let dev_ix = index(device);
    let cld_ix = index(cloud);

    // 1. Categories
    result.categories.retain(|cat| {
        cld_ix.categories.contains_key(cat.id.as_str()) || !pick_cloud(&format!("cat:{}", cat.id))
    });
    for cld_cat in &cloud.categories {
        let key = format!("cat:{}", cld_cat.id);
        if !dev_ix.categories.contains_key(cld_cat.id.as_str()) {
            if pick_cloud(&key) {
                result.categories.push(cld_cat.clone());
            }
        } else if pick_cloud(&key) {
            if let Some(target) = result.categories.iter_mut().find(|c| c.id == cld_cat.id) {
                target.name = cld_cat.name.clone();
                target.icon = cld_cat.icon.clone();
                target.archived_at = cld_cat.archived_at;
            }
        }
    }

    // 2. Lists
    for cat in &mut result.categories {
        let cat_id = cat.id.clone();
        cat.lists.retain(|list| {
            if !dev_ix.lists.contains_key(list.id.as_str()) || cld_ix.lists.contains_key(list.id.as_str()) {
                return true;
            }
            if !cld_ix.categories.contains_key(cat_id.as_str()) {
                return true;
            }
            !pick_cloud(&format!("list:{}", list.id))
        });
    }
    let mut existing_lists: HashSet<String> = result
        .categories
        .iter()
        .flat_map(|c| c.lists.iter().map(|l| l.id.clone()))
        .collect();
    for cld_cat in &cloud.categories {
        for cld_list in &cld_cat.lists {
            let key = format!("list:{}", cld_list.id);
            if !dev_ix.lists.contains_key(cld_list.id.as_str()) {
                if dev_ix.categories.contains_key(cld_cat.id.as_str())
                    && pick_cloud(&key)
                    && !existing_lists.contains(&cld_list.id)
                {
                    if let Some(dest) = result.categories.iter_mut().find(|c| c.id == cld_cat.id) {
                        dest.lists.push(cld_list.clone());
                        existing_lists.insert(cld_list.id.clone());
                    }
                }
            } else if pick_cloud(&key) {
                let mut found: Option<(usize, usize)> = None;
                for (ci, c) in result.categories.iter().enumerate() {
                    if let Some(li) = c.lists.iter().position(|l| l.id == cld_list.id) {
                        found = Some((ci, li));
                        break;
                    }
                }
                if let Some((ci, li)) = found {
                    let target = &mut result.categories[ci].lists[li];
                    target.name = cld_list.name.clone();
                    target.sort_order = cld_list.sort_order.clone();
                    target.archived_at = cld_list.archived_at;
                    let dest_ci = result.categories.iter().position(|c| c.id == cld_cat.id);
                    if let Some(dci) = dest_ci {
                        if dci != ci {
                            let moved = result.categories[ci].lists.remove(li);
                            result.categories[dci].lists.push(moved);
                        }
                    }
                }
            }
        }
    }

    // 3. Tasks/Notes
    for cat in &mut result.categories {
        for list in &mut cat.lists {
            if list.shared_id.is_some() {
                continue;
            }
            let list_id = list.id.clone();
            list.tasks.retain(|task| {
                if !dev_ix.tasks.contains_key(task.id.as_str()) || cld_ix.tasks.contains_key(task.id.as_str()) {
                    return true;
                }
                if !cld_ix.lists.contains_key(list_id.as_str()) {
                    return true;
                }
                !pick_cloud(&format!("task:{}", task.id))
            });
        }
    }
    let mut existing_tasks: HashSet<String> = result
        .categories
        .iter()
        .flat_map(|c| c.lists.iter().flat_map(|l| l.tasks.iter().map(|t| t.id.clone())))
        .collect();
    for cld_cat in &cloud.categories {
        for cld_list in &cld_cat.lists {
            if cld_list.shared_id.is_some() {
                continue;
            }
            for cld_task in &cld_list.tasks {
                let key = format!("task:{}", cld_task.id);
                if !dev_ix.tasks.contains_key(cld_task.id.as_str()) {
                    if dev_ix.lists.contains_key(cld_list.id.as_str())
                        && pick_cloud(&key)
                        && !existing_tasks.contains(&cld_task.id)
                    {
                        'add: for c in &mut result.categories {
                            for l in &mut c.lists {
                                if l.id == cld_list.id && l.shared_id.is_none() {
                                    l.tasks.push(cld_task.clone());
                                    existing_tasks.insert(cld_task.id.clone());
                                    break 'add;
                                }
                            }
                        }
                    }
                } else if pick_cloud(&key) {
                    let mut found: Option<(usize, usize, usize)> = None;
                    'find: for (ci, c) in result.categories.iter().enumerate() {
                        for (li, l) in c.lists.iter().enumerate() {
                            if l.shared_id.is_some() {
                                continue;
                            }
                            if let Some(ti) = l.tasks.iter().position(|t| t.id == cld_task.id) {
                                found = Some((ci, li, ti));
                                break 'find;
                            }
                        }
                    }
                    if let Some((ci, li, ti)) = found {
                        let mut dest: Option<(usize, usize)> = None;
                        'dest: for (dci, c) in result.categories.iter().enumerate() {
                            for (dli, l) in c.lists.iter().enumerate() {
                                if l.id == cld_list.id && l.shared_id.is_none() {
                                    dest = Some((dci, dli));
                                    break 'dest;
                                }
                            }
                        }
                        if let Some((dci, dli)) = dest {
                            if (dci, dli) != (ci, li) {
                                result.categories[ci].lists[li].tasks.remove(ti);
                                result.categories[dci].lists[dli].tasks.push(cld_task.clone());
                            } else {
                                result.categories[ci].lists[li].tasks[ti] = cld_task.clone();
                            }
                        } else {
                            result.categories[ci].lists[li].tasks[ti] = cld_task.clone();
                        }
                    }
                }
            }
        }
    }

    // 4. Repair dangling or note parentId references.
    for cat in &mut result.categories {
        for list in &mut cat.lists {
            if list.shared_id.is_some() {
                continue;
            }
            let valid_parents: HashSet<String> = list
                .tasks
                .iter()
                .filter(|t| !is_note(t))
                .map(|t| t.id.clone())
                .collect();
            for task in &mut list.tasks {
                if let Some(ref pid) = task.parent_id {
                    if !valid_parents.contains(pid) || pid == &task.id {
                        task.parent_id = None;
                    }
                }
            }
        }
    }

    // 5. Deduplicate live IDs out of trash, keep valid selected_id, and stamp updatedAt.
    let mut live_ids: HashSet<String> = HashSet::new();
    for cat in &result.categories {
        live_ids.insert(cat.id.clone());
        for list in &cat.lists {
            live_ids.insert(list.id.clone());
            for task in &list.tasks {
                live_ids.insert(task.id.clone());
            }
        }
    }
    result.trash.retain(|entry| {
        entry
            .entity
            .get("id")
            .and_then(|v| v.as_str())
            .is_none_or(|id| !live_ids.contains(id))
    });
    if !result
        .selected_id
        .as_deref()
        .is_some_and(|sid| result.categories.iter().any(|c| c.id == sid))
    {
        result.selected_id = result.categories.first().map(|c| c.id.clone());
    }
    let latest = workspace_updated_at(device)
        .into_iter()
        .chain(workspace_updated_at(cloud))
        .chain(std::iter::once(now))
        .max()
        .unwrap_or(now);
    result.extra.insert("updatedAt".into(), Value::Number(latest.into()));

    if let Err(err) = fit_workspace_limits(&mut result, now) {
        return match err {
            CoreError::WorkspaceLimit(d) => MergeOutcome::Limit(d.message),
            _ => MergeOutcome::Unmergeable,
        };
    }
    stamp_version(&mut result);
    if validate_state(&result) {
        MergeOutcome::Merged(result)
    } else {
        MergeOutcome::Unmergeable
    }
}

/// What the board response carries while a conflict waits: enough for the banner and the dialog.
pub fn summary(dir: &Path, account_id: Option<&str>, device: &Workspace) -> Value {
    let Some(id) = account_id else { return Value::Null };
    let Some(c) = read_cached(dir, id) else { return Value::Null };
    json!({
        "older": c.older,
        "first": c.first,
        "complex": c.complex,
        "limit": c.limit,
        "issues": c.issues,
        "deviceCount": count(device),
        "cloudCount": count(&c.workspace),
        "deviceUpdatedAt": workspace_updated_at(device),
        "cloudUpdatedAt": workspace_updated_at(&c.workspace),
        "differences": if c.issues.is_some() { Vec::new() } else { differences(device, &c.workspace) },
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use noticas_core::model::initial_state;

    #[test]
    fn differences_say_what_each_side_has() {
        let cloud = initial_state(Some("me"));
        let mut device = cloud.clone();
        device.categories[0].lists[0].tasks[0].title = "Changed here".into();
        device.categories[0].name = "Renamed".into();
        let d = differences(&device, &cloud);
        assert!(d.iter().any(|x| x["context"] == "Category · Name" && x["device"] == "Renamed"));
        assert!(d.iter().any(|x| x["device"].as_str().unwrap().starts_with("Title: Changed here")));
        assert!(differences(&cloud, &cloud).is_empty());
        assert!(count(&cloud).contains("categories"));
    }

    #[test]
    fn a_conflict_kept_from_a_notes_list_reads_as_notes() {
        let dir = std::env::temp_dir().join(format!("noticas-conflict-{}", noticas_core::seeded::random_uuid()));
        fs::create_dir_all(&dir).unwrap();
        let mut current = initial_state(Some("me"));
        let mut ws = serde_json::to_value(&current).unwrap();
        ws["categories"][0]["lists"][0]["kind"] = json!("notes");
        let c = json!({ "account_id": "me", "revision": "r1", "generation": 1, "workspace": ws });
        fs::write(path(&dir, "me"), c.to_string()).unwrap();
        let read_back = read(&dir, "me").unwrap();
        noticas_core::model::convert_workspace_notes_lists(&mut current);
        for t in &mut current.categories[0].lists[0].tasks {
            noticas_core::model::mark_note(t);
        }
        current.version = read_back.workspace.version;
        assert!(differences(&read_back.workspace, &current).is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn count_skips_shared_list_tasks() {
        let mut device = initial_state(Some("me"));
        let mut shared = device.categories[0].lists[0].clone();
        shared.id = "shared-list".into();
        shared.shared_id = Some("s1".into());
        device.categories[0].lists.push(shared);

        let mut cloud = device.clone();
        cloud.categories[0].lists.last_mut().unwrap().tasks.clear();

        assert_eq!(count(&device), count(&cloud));
    }
}
