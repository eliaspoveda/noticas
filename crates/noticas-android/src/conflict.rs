//! A workspace this device and the cloud both changed in ways Noticas can't combine on its own, as the web's
//! sync.js reviewCloud keeps it: sync stops, the board says edits need review, and the person chooses each change,
//! or the whole workspace to keep (sync-dialog.js showSyncDialog). The version not kept stays as a recovery copy.

use noticas_core::model::{is_note, item_name, Category, Item, List, Workspace};
use noticas_core::workspace_merge::MergeIssue;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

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

pub fn read(dir: &Path, account_id: &str) -> Option<Conflict> {
    if account_id.is_empty() {
        return None;
    }
    let mut c: Conflict = fs::read_to_string(path(dir, account_id))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())?;
    // TEMPORARY: a conflict kept when lists were for tasks or for notes (convert_workspace_notes_lists).
    noticas_core::model::convert_workspace_notes_lists(&mut c.workspace);
    (c.account_id == account_id).then_some(c)
}

pub fn write(dir: &Path, c: &Conflict) -> Result<(), String> {
    if c.account_id.is_empty() {
        return Ok(());
    }
    let s = serde_json::to_string(c).map_err(|e| e.to_string())?;
    crate::write_atomic(&path(dir, &c.account_id), s.as_bytes())
}

pub fn clear(dir: &Path, account_id: &str) {
    let _ = fs::remove_file(path(dir, account_id));
}

fn task_count(c: &Category) -> usize {
    c.lists.iter().map(|l| l.tasks.len()).sum()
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

/// The web's workspaceDifferences: what differs between the two copies, said for a person.
pub fn differences(device: &Workspace, cloud: &Workspace) -> Vec<Value> {
    let d = index(device);
    let c = index(cloud);
    let mut out = Vec::new();
    let diff = |title: &str, context: String, dev: String, cld: String| json!({ "title": title, "context": context, "device": dev, "cloud": cld });

    for id in ids(&d.order.0, &c.order.0) {
        match (d.categories.get(id), c.categories.get(id)) {
            (Some(dv), None) => out.push(diff(&dv.name, "Category".into(), describe_category(dv), "Not in cloud".into())),
            (None, Some(cl)) => out.push(diff(&cl.name, "Category".into(), "Not on this device".into(), describe_category(cl))),
            (Some(dv), Some(cl)) if dv.name != cl.name => {
                out.push(diff(&dv.name, "Category · Name".into(), dv.name.clone(), cl.name.clone()))
            }
            _ => {}
        }
    }

    for id in ids(&d.order.1, &c.order.1) {
        match (d.lists.get(id), c.lists.get(id)) {
            (Some((l, cat)), None) => {
                if c.categories.contains_key(cat.id.as_str()) {
                    out.push(diff(&l.name, format!("{} · List", cat.name), describe_list(l), "Not in cloud".into()));
                }
            }
            (None, Some((l, cat))) => {
                if d.categories.contains_key(cat.id.as_str()) {
                    out.push(diff(&l.name, format!("{} · List", cat.name), "Not on this device".into(), describe_list(l)));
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
                    out.push(diff(&dl.name, format!("{} · List", dc.name), dp.join("\n"), cp.join("\n")));
                }
            }
            _ => {}
        }
    }

    for id in ids(&d.order.2, &c.order.2) {
        match (d.tasks.get(id), c.tasks.get(id)) {
            (Some((t, l, cat)), None) => {
                if c.lists.contains_key(l.id.as_str()) {
                    out.push(diff(&item_name(t), format!("{} › {}", cat.name, l.name), describe_item(t), "Not in cloud".into()));
                }
            }
            (None, Some((t, l, cat))) => {
                if d.lists.contains_key(l.id.as_str()) {
                    out.push(diff(&item_name(t), format!("{} › {}", cat.name, l.name), "Not on this device".into(), describe_item(t)));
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
                    out.push(diff(&name, format!("{} › {}", dc.name, dl.name), dp.join("\n"), cp.join("\n")));
                }
            }
            _ => {}
        }
    }
    out
}

/// What the board response carries while a conflict waits: enough for the banner and the dialog.
pub fn summary(dir: &Path, account_id: Option<&str>, device: &Workspace) -> Value {
    let Some(id) = account_id else { return Value::Null };
    let Some(c) = read(dir, id) else { return Value::Null };
    json!({
        "older": c.older,
        "first": c.first,
        "complex": c.complex,
        "limit": c.limit,
        "issues": c.issues,
        "deviceCount": count(device),
        "cloudCount": count(&c.workspace),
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
}
