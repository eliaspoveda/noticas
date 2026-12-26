use crate::error::CoreError;
use crate::model::{
    fit_items, fit_workspace_limits, stamp_version, trash_expired, validate_state, TrashEntry,
    Workspace, TRASH_LIMIT,
};
use crate::reminders::{next_reminder, Reminder};
use crate::unicode_tables::js_trim;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MergeIssue {
    pub id: String,
    pub title: String,
    pub field: String,
    pub device: String,
    pub cloud: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MergeChoice {
    Device,
    Cloud,
    DetailsText(String),
}

#[derive(Debug, Clone, PartialEq)]
pub enum MergeOutcome {
    Merged(Workspace),
    Issues(Vec<MergeIssue>),
    Limit(String),
    Unmergeable,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Side {
    Local,
    Remote,
}

#[derive(Debug, Clone)]
struct Record {
    item: Value,
    fields: Map<String, Value>,
    parent: Option<String>,
    kind: String, // "category" | "list" | "task"
}

struct WorkspaceIndex {
    records: HashMap<String, Record>,
    record_order: Vec<String>,
    orders: HashMap<Option<String>, Vec<String>>,
}

fn json_same(a: Option<&Value>, b: Option<&Value>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(va), Some(vb)) => {
            va == vb
                || serde_json::to_string(va).unwrap_or_default()
                    == serde_json::to_string(vb).unwrap_or_default()
        }
        _ => false,
    }
}

fn display_name(obj: &Value) -> String {
    if let Some(n) = obj.get("name").and_then(|v| v.as_str()) {
        return n.to_string();
    }
    if let Some(t) = obj.get("title").and_then(|v| v.as_str()) {
        if !t.is_empty() {
            return t.to_string();
        }
    }
    if let Some(d) = obj.get("details").and_then(|v| v.as_str()) {
        let first = js_trim(d).split('\n').next().map(js_trim).unwrap_or("");
        if !first.is_empty() {
            return first.to_string();
        }
    }
    if obj
        .get("images")
        .and_then(|v| v.as_array())
        .is_some_and(|a| !a.is_empty())
    {
        return "Image".to_string();
    }
    String::new()
}

fn display_val(v: Option<&Value>) -> String {
    match v {
        None => "undefined".to_string(),
        Some(Value::Null) => "null".to_string(),
        Some(Value::Bool(b)) => b.to_string(),
        Some(Value::Number(n)) => n.to_string(),
        Some(Value::String(s)) => s.clone(),
        Some(other) => other.to_string(),
    }
}

fn describe_images(v: Option<&Value>) -> String {
    let len = v.and_then(|x| x.as_array()).map(|a| a.len()).unwrap_or(0);
    if len == 0 {
        "No images".to_string()
    } else if len == 1 {
        "1 image".to_string()
    } else {
        format!("{len} images")
    }
}

fn describe_kind(v: Option<&Value>) -> String {
    if v.and_then(|x| x.as_str()) == Some("note") { "Note" } else { "Task" }.to_string()
}

fn describe_reminder(v: Option<&Value>) -> String {
    let Some(obj) = v.and_then(|x| x.as_object()) else {
        return "No reminder".to_string();
    };
    let mut parts = Vec::new();
    if let Some(d) = obj.get("date").and_then(|x| x.as_str()) {
        if !d.is_empty() {
            parts.push(d.to_string());
        }
    }
    if let Some(t) = obj.get("time").and_then(|x| x.as_str()) {
        if !t.is_empty() {
            parts.push(t.to_string());
        }
    }
    if let Some(rep) = obj.get("repeat").and_then(|x| x.as_object()) {
        let every = rep.get("every").and_then(|x| x.as_u64()).unwrap_or(1);
        let unit = rep.get("unit").and_then(|x| x.as_str()).unwrap_or("day");
        parts.push(format!("repeats every {every} {unit}"));
    }
    parts.join(" ")
}

fn without_next(v: Option<&Value>) -> Option<Value> {
    let val = v?;
    if let Some(obj) = val.as_object() {
        let mut copy = obj.clone();
        copy.remove("next");
        Some(Value::Object(copy))
    } else {
        Some(val.clone())
    }
}

fn merge_stamp(previous: Option<&Value>, current: Option<&Value>, latest: Option<&Value>) -> Option<Value> {
    if current == latest || latest == previous {
        return current.cloned();
    }
    if current == previous {
        return latest.cloned();
    }
    let c = current.and_then(|v| v.as_i64()).unwrap_or(0);
    let l = latest.and_then(|v| v.as_i64()).unwrap_or(0);
    let m = c.max(l);
    if m == 0 {
        None
    } else {
        Some(Value::from(m))
    }
}

fn settle(previous: Option<&Value>, current: Option<&Value>, latest: Option<&Value>) -> Option<Value> {
    if json_same(current, latest) || json_same(latest, previous) || !json_same(current, previous) {
        current.cloned()
    } else {
        latest.cloned()
    }
}

fn settle_each(
    previous: Option<&Map<String, Value>>,
    current: Option<&Map<String, Value>>,
    latest: Option<&Map<String, Value>>,
) -> Map<String, Value> {
    let mut keys = Vec::new();
    let mut seen = HashSet::new();
    if let Some(m) = current {
        for k in m.keys() {
            if seen.insert(k.clone()) {
                keys.push(k.clone());
            }
        }
    }
    if let Some(m) = latest {
        for k in m.keys() {
            if seen.insert(k.clone()) {
                keys.push(k.clone());
            }
        }
    }
    let mut merged = Map::new();
    for key in keys {
        let p = previous.and_then(|m| m.get(&key));
        let c = current.and_then(|m| m.get(&key));
        let l = latest.and_then(|m| m.get(&key));
        if let Some(v) = settle(p, c, l) {
            merged.insert(key, v);
        }
    }
    merged
}

fn by_id_map(v: Option<&Value>) -> Map<String, Value> {
    let mut m = Map::new();
    if let Some(arr) = v.and_then(|x| x.as_array()) {
        for entry in arr {
            if let Some(id) = entry.get("id").and_then(|x| x.as_str()) {
                m.insert(id.to_string(), entry.clone());
            }
        }
    }
    m
}

fn handed_at(pins: &Map<String, Value>) -> i64 {
    pins.get("handedOver")
        .and_then(|h| h.get("epoch"))
        .and_then(|e| e.as_i64())
        .unwrap_or(0)
}

fn merge_pins(previous: Option<&Value>, current: Option<&Value>, latest: Option<&Value>) -> Option<Value> {
    let (Some(cur_obj), Some(lat_obj)) = (current.and_then(|v| v.as_object()), latest.and_then(|v| v.as_object())) else {
        return current.or(latest).cloned();
    };
    let cur_epoch = cur_obj.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1);
    let lat_epoch = lat_obj.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1);
    let max_epoch = cur_epoch.max(lat_epoch);
    if handed_at(cur_obj) != handed_at(lat_obj) {
        let mut winner = if handed_at(cur_obj) > handed_at(lat_obj) {
            cur_obj.clone()
        } else {
            lat_obj.clone()
        };
        winner.insert("epoch".to_string(), Value::from(max_epoch));
        return Some(Value::Object(winner));
    }
    let mut pins = lat_obj.clone();
    for (k, v) in cur_obj {
        pins.insert(k.clone(), v.clone());
    }
    pins.insert("epoch".to_string(), Value::from(max_epoch));
    if cur_obj.contains_key("members") || lat_obj.contains_key("members") {
        let prev_m = by_id_map(previous.and_then(|v| v.get("members")));
        let cur_m = by_id_map(cur_obj.get("members"));
        let lat_m = by_id_map(lat_obj.get("members"));
        let settled = settle_each(Some(&prev_m), Some(&cur_m), Some(&lat_m));
        pins.insert("members".to_string(), Value::Array(settled.into_values().collect()));
    }
    let viewer = settle(
        previous.and_then(|v| v.get("viewer")),
        cur_obj.get("viewer"),
        lat_obj.get("viewer"),
    );
    if viewer.as_ref().and_then(|v| v.as_bool()) == Some(true) {
        pins.insert("viewer".to_string(), Value::Bool(true));
    } else {
        pins.remove("viewer");
    }
    Some(Value::Object(pins))
}

fn merge_own_reminders(previous: Option<&Value>, current: Option<&Value>, latest: Option<&Value>) -> Option<Value> {
    let merged = settle_each(
        previous.and_then(|v| v.as_object()),
        current.and_then(|v| v.as_object()),
        latest.and_then(|v| v.as_object()),
    );
    if merged.is_empty() {
        None
    } else {
        Some(Value::Object(merged))
    }
}

fn is_pointer(rec: &Record) -> bool {
    (rec.kind == "list" && rec.fields.contains_key("sharedId"))
        || (rec.kind == "category" && rec.fields.contains_key("sharedCategoryId"))
}

fn index_workspace(workspace: &Workspace) -> WorkspaceIndex {
    let mut records = HashMap::new();
    let mut record_order = Vec::new();
    let mut orders = HashMap::new();
    let ws_val = serde_json::to_value(workspace).unwrap_or(Value::Null);
    if let Some(cats) = ws_val.get("categories").and_then(|v| v.as_array()) {
        visit_items(cats, None, "category", Some("lists"), &mut records, &mut record_order, &mut orders);
    } else {
        orders.insert(None, Vec::new());
    }
    WorkspaceIndex {
        records,
        record_order,
        orders,
    }
}

fn visit_items(
    items: &[Value],
    parent: Option<String>,
    kind: &str,
    child_key: Option<&str>,
    records: &mut HashMap<String, Record>,
    record_order: &mut Vec<String>,
    orders: &mut HashMap<Option<String>, Vec<String>>,
) {
    let ids: Vec<String> = items
        .iter()
        .filter_map(|i| i.get("id").and_then(|v| v.as_str()).map(|s| s.to_string()))
        .collect();
    orders.insert(parent.clone(), ids);
    for item in items {
        let Some(obj) = item.as_object() else { continue };
        let Some(id) = obj.get("id").and_then(|v| v.as_str()).map(|s| s.to_string()) else {
            continue;
        };
        let mut fields = obj.clone();
        fields.remove("id");
        if let Some(ck) = child_key {
            fields.remove(ck);
        }
        record_order.push(id.clone());
        records.insert(
            id.clone(),
            Record {
                item: item.clone(),
                fields,
                parent: parent.clone(),
                kind: kind.to_string(),
            },
        );
        if kind == "category" {
            if let Some(lists) = obj.get("lists").and_then(|v| v.as_array()) {
                visit_items(lists, Some(id.clone()), "list", Some("tasks"), records, record_order, orders);
            }
        } else if kind == "list" {
            if let Some(tasks) = obj.get("tasks").and_then(|v| v.as_array()) {
                visit_items(tasks, Some(id.clone()), "task", None, records, record_order, orders);
            }
        }
    }
}

fn inside(index: &WorkspaceIndex, id: &str, root: &str) -> bool {
    let mut cur = index.records.get(id).and_then(|r| r.parent.as_deref());
    while let Some(p) = cur {
        if p == root {
            return true;
        }
        cur = index.records.get(p).and_then(|r| r.parent.as_deref());
    }
    false
}

fn unchanged(before: &WorkspaceIndex, after: &WorkspaceIndex, id: &str) -> bool {
    let (Some(orig), Some(edited)) = (before.records.get(id), after.records.get(id)) else {
        return false;
    };
    if orig.parent != edited.parent || !json_same(Some(&orig.item), Some(&edited.item)) {
        return false;
    }
    let Some(previous) = before.orders.get(&orig.parent) else {
        return false;
    };
    let Some(current) = after.orders.get(&edited.parent) else {
        return false;
    };
    let positions: HashMap<&str, usize> = current.iter().enumerate().map(|(i, s)| (s.as_str(), i)).collect();
    let Some(&position) = positions.get(id) else {
        return false;
    };
    let Some(prev_pos) = previous.iter().position(|s| s == id) else {
        return false;
    };
    previous.iter().enumerate().all(|(i, item)| {
        positions
            .get(item.as_str())
            .is_none_or(|&pos| (i < prev_pos) == (pos < position))
    })
}

pub fn place_missing(order: &[String], other: &[String]) -> Vec<String> {
    let mut present: HashSet<String> = order.iter().cloned().collect();
    let mut result = order.to_vec();
    let mut anchor: Option<&str> = None;
    for id in other {
        if !present.contains(id) {
            let index = match anchor {
                None => 0,
                Some(a) => result.iter().position(|x| x == a).map(|p| p + 1).unwrap_or(0),
            };
            result.insert(index, id.clone());
            present.insert(id.clone());
        }
        anchor = Some(id.as_str());
    }
    result
}

fn merge_order<F>(
    base: &[String],
    device: &[String],
    cloud: &[String],
    ids: &[String],
    mut choose: F,
) -> Vec<String>
where
    F: FnMut() -> MergeChoice,
{
    if device.len() == ids.len() && (device == cloud || base == cloud) {
        return device.to_vec();
    }
    if cloud.len() == ids.len() && base == device {
        return cloud.to_vec();
    }

    fn to_pos(arr: &[String]) -> HashMap<&str, usize> {
        arr.iter().enumerate().map(|(i, s)| (s.as_str(), i)).collect()
    }
    let base_pos = to_pos(base);
    let dev_pos = to_pos(device);
    let cloud_pos = to_pos(cloud);
    let before = |map: &HashMap<&str, usize>, a: &str, b: &str| -> Option<bool> {
        Some(*map.get(a)? < *map.get(b)?)
    };
    // Returns: Some(Some(true)) => a before b, Some(Some(false)) => b before a,
    // Some(None) => undefined, None => conflict (null in JS)
    let preference = |a: &str, b: &str| -> Option<Option<bool>> {
        let previous = before(&base_pos, a, b);
        let local = before(&dev_pos, a, b);
        let remote = before(&cloud_pos, a, b);
        if local == remote || remote.is_none() {
            return Some(local);
        }
        if local.is_none() || local == previous {
            return Some(remote);
        }
        if remote == previous {
            return Some(local);
        }
        None
    };

    let mut chosen_order = || -> Vec<String> {
        if matches!(choose(), MergeChoice::Cloud) {
            place_missing(cloud, device)
        } else {
            place_missing(device, cloud)
        }
    };

    if ids.len() > 1000 {
        return chosen_order();
    }

    let mut incoming: Vec<i32> = vec![0; ids.len()];
    for i in 0..ids.len() {
        for j in (i + 1)..ids.len() {
            match preference(&ids[i], &ids[j]) {
                None => return chosen_order(),
                Some(Some(true)) => incoming[j] += 1,
                Some(Some(false)) => incoming[i] += 1,
                Some(None) => {}
            }
        }
    }
    let mut result = Vec::with_capacity(ids.len());
    while result.len() < ids.len() {
        let Some(next) = incoming.iter().position(|&v| v == 0) else {
            return chosen_order();
        };
        incoming[next] = -1;
        result.push(ids[next].clone());
        for i in 0..ids.len() {
            if incoming[i] > 0 && preference(&ids[next], &ids[i]) == Some(Some(true)) {
                incoming[i] -= 1;
            }
        }
    }
    result
}

fn nested_ids(entry: &TrashEntry) -> Vec<String> {
    match entry.kind.as_str() {
        "task" => entry
            .children
            .as_ref()
            .map(|c| c.iter().map(|t| t.id.clone()).collect())
            .unwrap_or_default(),
        "list" => entry
            .entity
            .get("tasks")
            .and_then(|v| v.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|t| t.get("id").and_then(|x| x.as_str()).map(|s| s.to_string()))
                    .collect()
            })
            .unwrap_or_default(),
        "category" => {
            let mut out = Vec::new();
            if let Some(lists) = entry.entity.get("lists").and_then(|v| v.as_array()) {
                for l in lists {
                    if let Some(lid) = l.get("id").and_then(|x| x.as_str()) {
                        out.push(lid.to_string());
                    }
                    if let Some(tasks) = l.get("tasks").and_then(|v| v.as_array()) {
                        for t in tasks {
                            if let Some(tid) = t.get("id").and_then(|x| x.as_str()) {
                                out.push(tid.to_string());
                            }
                        }
                    }
                }
            }
            out
        }
        _ => Vec::new(),
    }
}

fn holder_of(entry: &TrashEntry, id: &str) -> String {
    if entry.kind == "category" {
        if let Some(lists) = entry.entity.get("lists").and_then(|v| v.as_array()) {
            for l in lists {
                if l.get("tasks").and_then(|v| v.as_array()).is_some_and(|tasks| {
                    tasks
                        .iter()
                        .any(|t| t.get("id").and_then(|x| x.as_str()) == Some(id))
                }) {
                    if let Some(lid) = l.get("id").and_then(|x| x.as_str()) {
                        return lid.to_string();
                    }
                }
            }
        }
    }
    entry
        .entity
        .get("id")
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .to_string()
}

fn without_nested(entry: &TrashEntry, id: &str) -> TrashEntry {
    let mut out = entry.clone();
    match out.kind.as_str() {
        "task" => {
            if let Some(ref mut ch) = out.children {
                ch.retain(|t| t.id != id);
                if ch.is_empty() {
                    out.children = None;
                }
            }
        }
        "list" => {
            if let Some(tasks) = out.entity.get_mut("tasks").and_then(|v| v.as_array_mut()) {
                tasks.retain(|t| t.get("id").and_then(|x| x.as_str()) != Some(id));
            }
        }
        "category" => {
            if let Some(lists) = out.entity.get_mut("lists").and_then(|v| v.as_array_mut()) {
                lists.retain(|l| l.get("id").and_then(|x| x.as_str()) != Some(id));
                for l in lists.iter_mut() {
                    if let Some(tasks) = l.get_mut("tasks").and_then(|v| v.as_array_mut()) {
                        tasks.retain(|t| t.get("id").and_then(|x| x.as_str()) != Some(id));
                    }
                }
            }
        }
        _ => {}
    }
    out
}

fn prune_restored_children(entry: &TrashEntry, records: &HashMap<String, Record>) -> TrashEntry {
    let mut out = entry.clone();
    match out.kind.as_str() {
        "task" => {
            if let Some(ref mut ch) = out.children {
                ch.retain(|t| !records.contains_key(&t.id));
                if ch.is_empty() {
                    out.children = None;
                }
            }
        }
        "list" => {
            if let Some(tasks) = out.entity.get_mut("tasks").and_then(|v| v.as_array_mut()) {
                tasks.retain(|t| {
                    t.get("id")
                        .and_then(|x| x.as_str())
                        .is_none_or(|id| !records.contains_key(id))
                });
            }
        }
        "category" => {
            if let Some(lists) = out.entity.get_mut("lists").and_then(|v| v.as_array_mut()) {
                lists.retain(|l| {
                    l.get("id")
                        .and_then(|x| x.as_str())
                        .is_none_or(|id| !records.contains_key(id))
                });
                for l in lists.iter_mut() {
                    if let Some(tasks) = l.get_mut("tasks").and_then(|v| v.as_array_mut()) {
                        tasks.retain(|t| {
                            t.get("id")
                                .and_then(|x| x.as_str())
                                .is_none_or(|id| !records.contains_key(id))
                        });
                    }
                }
            }
        }
        _ => {}
    }
    out
}

fn nested_summary(entry: &TrashEntry) -> Option<String> {
    if entry.kind == "list" {
        let tasks = entry.entity.get("tasks").and_then(|v| v.as_array())?;
        if tasks.is_empty() {
            return Some("No tasks".to_string());
        }
        let names: Vec<String> = tasks.iter().map(display_name).collect();
        return Some(format!("Tasks: {}", names.join(", ")));
    }
    if entry.kind == "category" {
        let lists = entry.entity.get("lists").and_then(|v| v.as_array())?;
        if lists.is_empty() {
            return Some("No lists".to_string());
        }
        let names: Vec<String> = lists.iter().map(display_name).collect();
        return Some(format!("Lists: {}", names.join(", ")));
    }
    None
}

fn position_undo_entries(
    entries: Vec<TrashEntry>,
    orders: &mut HashMap<Option<String>, Vec<String>>,
    original: &WorkspaceIndex,
    device_trash: &HashMap<String, TrashEntry>,
    cloud_trash: &HashMap<String, TrashEntry>,
) -> Vec<TrashEntry> {
    let mut edited_parents: HashMap<Option<String>, u8> = HashMap::new();
    for entry in &entries {
        let Some(eid) = entry.entity.get("id").and_then(|v| v.as_str()) else {
            continue;
        };
        let Some(rec) = original.records.get(eid) else {
            continue;
        };
        if !orders.contains_key(&rec.parent) {
            continue;
        }
        let side = (device_trash.contains_key(eid) as u8) + 2 * (cloud_trash.contains_key(eid) as u8);
        if side == 1 || side == 2 {
            *edited_parents.entry(rec.parent.clone()).or_insert(0) |= side;
        }
    }
    let mut order_sets: HashMap<Option<String>, HashSet<String>> = HashMap::new();
    let mut rev: Vec<TrashEntry> = entries
        .into_iter()
        .rev()
        .map(|mut entry| {
            let parent = match entry.kind.as_str() {
                "task" => entry.list_id.clone(),
                "list" => entry.category_id.clone(),
                _ => None,
            };
            if edited_parents.get(&parent).copied() != Some(3) {
                return entry;
            }
            let Some(eid) = entry.entity.get("id").and_then(|v| v.as_str()).map(|s| s.to_string()) else {
                return entry;
            };
            let Some(current) = orders.get_mut(&parent) else {
                return entry;
            };
            let Some(previous) = original.orders.get(&parent) else {
                return entry;
            };
            let current_set = order_sets
                .entry(parent)
                .or_insert_with(|| current.iter().cloned().collect());
            let pos = previous.iter().position(|x| x == &eid);
            let next = pos.and_then(|p| previous[p + 1..].iter().find(|id| current_set.contains(*id)));
            let before = pos.and_then(|p| previous[..p].iter().rev().find(|id| current_set.contains(*id)));
            let index = if let Some(n) = next {
                current.iter().position(|x| x == n).unwrap_or(entry.index)
            } else if let Some(b) = before {
                current.iter().position(|x| x == b).map(|i| i + 1).unwrap_or(entry.index)
            } else {
                entry.index
            };
            current.insert(index.min(current.len()), eid.clone());
            current_set.insert(eid);
            entry.index = index;
            entry
        })
        .collect();
    rev.reverse();
    rev
}

fn field_display_name(field: &str) -> &str {
    match field {
        "name" => "Name",
        "kind" => "Kind",
        "title" => "Title",
        "details" => "Details",
        "done" => "Completion",
        "parent" => "Location",
        "reminder" => "Reminder",
        "icon" => "Icon",
        "images" => "Images",
        other => other,
    }
}

/// Exact port of `packages/core/src/workspace-merge.js:mergeWorkspace`.
pub fn merge_workspace(
    base: &Workspace,
    device: &Workspace,
    cloud: &Workspace,
    choices: &HashMap<String, MergeChoice>,
    now_ms: i64,
) -> MergeOutcome {
    let original = index_workspace(base);
    let local = index_workspace(device);
    let remote = index_workspace(cloud);

    let mut ids = Vec::new();
    let mut seen_ids = HashSet::new();
    for id in original
        .record_order
        .iter()
        .chain(local.record_order.iter())
        .chain(remote.record_order.iter())
    {
        if seen_ids.insert(id.clone()) {
            ids.push(id.clone());
        }
    }

    let make_trash_map = |ws: &Workspace| -> (Vec<String>, HashMap<String, TrashEntry>) {
        let mut order = Vec::new();
        let mut map = HashMap::new();
        for entry in &ws.trash {
            if !trash_expired(entry, now_ms) {
                if let Some(eid) = entry.entity.get("id").and_then(|v| v.as_str()) {
                    let k = eid.to_string();
                    if !map.contains_key(&k) {
                        order.push(k.clone());
                    }
                    map.insert(k, entry.clone());
                }
            }
        }
        (order, map)
    };
    let (base_trash_order, base_trash) = make_trash_map(base);
    let (dev_trash_order, dev_trash) = make_trash_map(device);
    let (cloud_trash_order, cloud_trash) = make_trash_map(cloud);

    let mut issues: Vec<MergeIssue> = Vec::new();
    let choose_issue = |issue: MergeIssue, issues: &mut Vec<MergeIssue>| -> MergeChoice {
        if let Some(c) = choices.get(&issue.id) {
            return c.clone();
        }
        issues.push(issue);
        MergeChoice::Device
    };

    // Phase 1: Container Deletion vs Modification
    let mut overrides: HashMap<String, Side> = HashMap::new();
    let mut moved_out: HashMap<String, Record> = HashMap::new();
    for id in &ids {
        let before = original.records.get(id);
        let from_dev = local.records.get(id);
        let from_cloud = remote.records.get(id);
        if before.is_none()
            || from_dev.is_some() == from_cloud.is_some()
            || overrides.contains_key(id)
            || moved_out.contains_key(id)
        {
            continue;
        }
        let before = before.unwrap();
        let (surviving_side, surviving_idx, deleted_side, deleted_idx, deleted_trash) =
            if from_dev.is_some() {
                (Side::Local, &local, Side::Remote, &remote, &cloud_trash)
            } else {
                (Side::Remote, &remote, Side::Local, &local, &dev_trash)
            };
        if unchanged(&original, surviving_idx, id) {
            continue;
        }
        let survivor = from_dev.or(from_cloud).unwrap();
        if is_pointer(before) && !is_pointer(survivor) {
            overrides.insert(id.clone(), surviving_side);
            continue;
        }
        if is_pointer(survivor) {
            overrides.insert(
                id.clone(),
                if is_pointer(before) {
                    deleted_side
                } else {
                    surviving_side
                },
            );
            continue;
        }

        let changed_names: Vec<String> = ids
            .iter()
            .filter(|affected| {
                if !inside(surviving_idx, affected, id) {
                    return false;
                }
                let b = original.records.get(affected.as_str());
                let a = surviving_idx.records.get(affected.as_str()).unwrap();
                b.map(|x| &x.parent) != Some(&a.parent)
                    || !json_same(
                        b.map(|x| Value::Object(x.fields.clone())).as_ref(),
                        Some(&Value::Object(a.fields.clone())),
                    )
            })
            .map(|affected| display_name(&surviving_idx.records[affected].item))
            .collect();
        let details = if survivor.kind == "task" {
            survivor
                .item
                .get("details")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string()
        } else {
            changed_names.join("\n")
        };
        let kept = if details.is_empty() {
            format!("Keep {} and its changes", survivor.kind)
        } else {
            format!("Keep {} and its changes\n\n{details}", survivor.kind)
        };
        let removed = format!("Delete {}", survivor.kind);
        let choice = choose_issue(
            MergeIssue {
                id: format!("delete:{id}"),
                title: display_name(&survivor.item),
                field: "Deletion".to_string(),
                device: if from_dev.is_some() {
                    kept.clone()
                } else {
                    removed.clone()
                },
                cloud: if from_cloud.is_some() { kept } else { removed },
            },
            &mut issues,
        );
        let source_side = match choice {
            MergeChoice::Cloud => Side::Remote,
            _ => Side::Local,
        };
        for affected in &ids {
            if affected != id {
                let still_inside = inside(surviving_idx, affected, id);
                if !still_inside && !inside(&original, affected, id) {
                    continue;
                }
                if deleted_idx.records.contains_key(affected)
                    && (source_side == surviving_side || !still_inside)
                {
                    continue;
                }
                if source_side == deleted_side && !still_inside {
                    if let Some(moved) = surviving_idx.records.get(affected) {
                        if !deleted_trash.contains_key(affected) {
                            moved_out.insert(affected.clone(), moved.clone());
                        }
                    }
                    continue;
                }
            }
            if let Some(&prev) = overrides.get(affected) {
                if prev != source_side {
                    return MergeOutcome::Unmergeable;
                }
            }
            overrides.insert(affected.clone(), source_side);
        }
    }
    if !issues.is_empty() {
        return MergeOutcome::Issues(issues);
    }

    // Phase 2: Duplicate repeating task `reminder.next` deduplication
    let mut next_copies: HashMap<String, String> = HashMap::new();
    let mut duplicates: HashSet<String> = HashSet::new();
    for id in &ids {
        let from_dev = local.records.get(id);
        let from_cloud = remote.records.get(id);
        let mine = from_dev
            .and_then(|r| r.fields.get("reminder"))
            .and_then(|r| r.get("next"))
            .and_then(|v| v.as_str());
        let theirs = from_cloud
            .and_then(|r| r.fields.get("reminder"))
            .and_then(|r| r.get("next"))
            .and_then(|v| v.as_str());
        let (Some(mine), Some(theirs)) = (mine, theirs) else {
            continue;
        };
        if mine == theirs || overrides.contains_key(id) || moved_out.contains_key(id) {
            continue;
        }
        let matches_spawned_reminder =
            |task_rem_val: Option<&Value>, copy_rem_val: Option<&Value>, other_rem_val: Option<&Value>| -> bool {
                let (Some(trv), Some(crv)) = (task_rem_val, copy_rem_val) else {
                    return false;
                };
                let (Ok(mut task_rem), Ok(copy_rem)) = (
                    serde_json::from_value::<Reminder>(trv.clone()),
                    serde_json::from_value::<Reminder>(crv.clone()),
                ) else {
                    return false;
                };
                task_rem.next = None;
                let Some(ref tr_rep) = task_rem.repeat else {
                    return false;
                };
                if copy_rem.next.is_some() || copy_rem.occurrence.is_some() {
                    return false;
                }
                if copy_rem.time != task_rem.time {
                    return false;
                }
                if tr_rep.count.is_some_and(|c| c <= 1) {
                    return false;
                }
                let mut expected_rep = tr_rep.clone();
                if expected_rep.start.is_none() {
                    expected_rep.start = Some(task_rem.date.clone());
                }
                if let Some(c) = expected_rep.count {
                    expected_rep.count = Some(c - 1);
                }
                if copy_rem.repeat.as_ref() != Some(&expected_rep) {
                    return false;
                }
                if copy_rem.date <= task_rem.date {
                    return false;
                }
                if let Some(ref until) = tr_rep.until {
                    if copy_rem.date > *until {
                        return false;
                    }
                }
                let other_matches = other_rem_val
                    .and_then(|v| serde_json::from_value::<Reminder>(v.clone()).ok())
                    .is_some_and(|or| or == copy_rem);
                other_matches || next_reminder(&task_rem, 0).as_ref() == Some(&copy_rem)
            };
        let copy_of = |idx: &WorkspaceIndex,
                       task: &Record,
                       copy_id: &str,
                       other_copy_rem: Option<&Value>|
         -> Option<(Vec<String>, bool)> {
            if original.records.contains_key(copy_id) || overrides.contains_key(copy_id) {
                return None;
            }
            let copy = idx.records.get(copy_id)?;
            if copy.kind != "task" {
                return None;
            }
            let children: Vec<String> = idx
                .orders
                .get(&copy.parent)?
                .iter()
                .filter(|child| {
                    idx.records
                        .get(child.as_str())
                        .and_then(|r| r.fields.get("parentId"))
                        .and_then(|v| v.as_str())
                        == Some(copy_id)
                })
                .cloned()
                .collect();
            let orig_children: Vec<String> = idx
                .orders
                .get(&task.parent)
                .map(|ord| {
                    ord.iter()
                        .filter(|child| {
                            idx.records
                                .get(child.as_str())
                                .and_then(|r| r.fields.get("parentId"))
                                .and_then(|v| v.as_str())
                                == Some(id.as_str())
                        })
                        .cloned()
                        .collect()
                })
                .unwrap_or_default();
            let subtasks_untouched = children.len() == orig_children.len()
                && children.iter().zip(orig_children.iter()).all(|(c, o)| {
                    if original.records.contains_key(c) {
                        return false;
                    }
                    let (Some(cr), Some(or)) = (idx.records.get(c), idx.records.get(o)) else {
                        return false;
                    };
                    cr.fields.get("done").and_then(|v| v.as_bool()) != Some(true)
                        && cr.fields.get("title") == or.fields.get("title")
                        && cr.fields.get("details") == or.fields.get("details")
                        && json_same(cr.fields.get("images"), or.fields.get("images"))
                        && cr.fields.get("reminder").is_none()
                });
            let untouched = copy.parent == task.parent
                && copy.fields.get("parentId") == task.fields.get("parentId")
                && copy.fields.get("done").and_then(|v| v.as_bool()) != Some(true)
                && copy.fields.get("title") == task.fields.get("title")
                && copy.fields.get("details") == task.fields.get("details")
                && json_same(copy.fields.get("images"), task.fields.get("images"))
                && matches_spawned_reminder(
                    task.fields.get("reminder"),
                    copy.fields.get("reminder"),
                    other_copy_rem,
                )
                && subtasks_untouched;
            let mut all = vec![copy_id.to_string()];
            all.extend(children);
            Some((all, untouched))
        };
        let dev_copy_rem = local.records.get(mine).and_then(|r| r.fields.get("reminder"));
        let cloud_copy_rem = remote.records.get(theirs).and_then(|r| r.fields.get("reminder"));
        let Some((dev_ids, dev_untouched)) = copy_of(&local, from_dev.unwrap(), mine, cloud_copy_rem) else {
            continue;
        };
        let Some((cloud_ids, cloud_untouched)) = copy_of(&remote, from_cloud.unwrap(), theirs, dev_copy_rem) else {
            continue;
        };
        if local.records.contains_key(theirs) || remote.records.contains_key(mine) {
            continue;
        }
        if cloud_untouched {
            for cid in cloud_ids {
                duplicates.insert(cid);
            }
            next_copies.insert(id.clone(), mine.to_string());
        } else if dev_untouched {
            for cid in dev_ids {
                duplicates.insert(cid);
            }
            next_copies.insert(id.clone(), theirs.to_string());
        } else {
            next_copies.insert(id.clone(), mine.to_string());
        }
    }

    // Phase 3: Record & Field Merging
    let mut records: HashMap<String, Record> = HashMap::new();
    let mut record_keys_order: Vec<String> = Vec::new();

    for id in &ids {
        if duplicates.contains(id) {
            continue;
        }
        let before = original.records.get(id);
        let from_dev = local.records.get(id);
        let from_cloud = remote.records.get(id);
        let merged_rec: Option<Record> = if let Some(&side) = overrides.get(id) {
            match side {
                Side::Local => local.records.get(id).cloned(),
                Side::Remote => remote.records.get(id).cloned(),
            }
        } else if let Some(moved) = moved_out.get(id) {
            Some(moved.clone())
        } else if let (Some(fd), Some(fc)) = (from_dev, from_cloud) {
            if fd.kind != fc.kind || before.is_some_and(|b| b.kind != fd.kind) {
                return MergeOutcome::Unmergeable;
            }
            let title = display_name(&fd.item);
            let parent = {
                let p_prev = before.map(|b| &b.parent);
                if fd.parent == fc.parent || p_prev == Some(&fc.parent) {
                    fd.parent.clone()
                } else if p_prev == Some(&fd.parent) {
                    fc.parent.clone()
                } else {
                    let parent_label = |pid: &Option<String>| -> String {
                        pid.as_deref()
                            .and_then(|p| local.records.get(p).or_else(|| remote.records.get(p)))
                            .map(|r| display_name(&r.item))
                            .unwrap_or_else(|| "Workspace".to_string())
                    };
                    match choose_issue(
                        MergeIssue {
                            id: format!("parent:{id}"),
                            title: title.clone(),
                            field: "Location".to_string(),
                            device: parent_label(&fd.parent),
                            cloud: parent_label(&fc.parent),
                        },
                        &mut issues,
                    ) {
                        MergeChoice::Cloud => fc.parent.clone(),
                        _ => fd.parent.clone(),
                    }
                }
            };

            let mut fkeys = Vec::new();
            let mut seen_fk = HashSet::new();
            for k in fd.fields.keys().chain(fc.fields.keys()) {
                if seen_fk.insert(k.clone()) {
                    fkeys.push(k.clone());
                }
            }
            let pointer = is_pointer(fd) || is_pointer(fc);
            let mut fields = Map::new();
            for field in fkeys {
                let prev = before.and_then(|b| b.fields.get(&field));
                let curr = fd.fields.get(&field);
                let lat = fc.fields.get(&field);
                // When a category was archived merges like a note's times: the later stands, and nobody is asked.
                let merged_val = if field == "created" || field == "edited" || field == "completedOrder" || field == "archivedAt" {
                    merge_stamp(prev, curr, lat)
                } else if pointer {
                    if (fd.kind == "category" && field == "sharedCategory")
                        || (fd.kind == "list" && field == "shared")
                    {
                        merge_pins(prev, curr, lat)
                    } else if fd.kind == "list" && field == "reminders" {
                        merge_own_reminders(prev, curr, lat)
                    } else {
                        settle(prev, curr, lat)
                    }
                } else if field == "sharing" {
                    settle(prev, curr, lat)
                } else if field == "reminder" {
                    let p_wn = without_next(prev);
                    let c_wn = without_next(curr);
                    let l_wn = without_next(lat);
                    let rem_base = if json_same(c_wn.as_ref(), l_wn.as_ref())
                        || json_same(l_wn.as_ref(), p_wn.as_ref())
                    {
                        c_wn
                    } else if json_same(c_wn.as_ref(), p_wn.as_ref()) {
                        l_wn
                    } else {
                        match choose_issue(
                            MergeIssue {
                                id: format!("field:{id}:reminder"),
                                title: title.clone(),
                                field: "Reminder".to_string(),
                                device: describe_reminder(c_wn.as_ref()),
                                cloud: describe_reminder(l_wn.as_ref()),
                            },
                            &mut issues,
                        ) {
                            MergeChoice::Cloud => l_wn,
                            _ => c_wn,
                        }
                    };
                    rem_base.map(|mut rb| {
                        let next_id = next_copies.get(id).cloned().or_else(|| {
                            settle(
                                prev.and_then(|r| r.get("next")),
                                curr.and_then(|r| r.get("next")),
                                lat.and_then(|r| r.get("next")),
                            )
                            .and_then(|v| v.as_str().map(|s| s.to_string()))
                        });
                        if let (Some(nid), Some(obj)) = (next_id, rb.as_object_mut()) {
                            obj.insert("next".to_string(), Value::String(nid));
                        }
                        rb
                    })
                } else if json_same(curr, lat) || json_same(lat, prev) {
                    curr.cloned()
                } else if json_same(curr, prev) {
                    lat.cloned()
                } else {
                    let fname = field_display_name(&field).to_string();
                    let dev_disp = if field == "images" {
                        describe_images(curr)
                    } else if field == "kind" {
                        describe_kind(curr)
                    } else {
                        display_val(curr)
                    };
                    let cloud_disp = if field == "images" {
                        describe_images(lat)
                    } else if field == "kind" {
                        describe_kind(lat)
                    } else {
                        display_val(lat)
                    };
                    match choose_issue(
                        MergeIssue {
                            id: format!("field:{id}:{field}"),
                            title: title.clone(),
                            field: fname.clone(),
                            device: dev_disp,
                            cloud: cloud_disp,
                        },
                        &mut issues,
                    ) {
                        MergeChoice::DetailsText(text) if fname == "Details" => {
                            Some(Value::String(text))
                        }
                        MergeChoice::Cloud => lat.cloned(),
                        _ => curr.cloned(),
                    }
                };
                if let Some(mv) = merged_val {
                    fields.insert(field, mv);
                }
            }
            if fields.get("done").and_then(|v| v.as_bool()) == Some(false)
                && fd.fields.get("completedOrder") != fc.fields.get("completedOrder")
            {
                fields.remove("completedOrder");
            }
            Some(Record {
                item: fd.item.clone(),
                fields,
                parent,
                kind: fd.kind.clone(),
            })
        } else if before.is_none() {
            from_dev.or(from_cloud).cloned()
        } else {
            None
        };

        if let Some(rec) = merged_rec {
            record_keys_order.push(id.clone());
            records.insert(id.clone(), rec);
        }
    }
    if !issues.is_empty() {
        return MergeOutcome::Issues(issues);
    }

    // Phase 4: Hierarchy Validation & Relative Order Topological Sort
    let mut groups: HashMap<Option<String>, Vec<String>> = HashMap::new();
    groups.insert(None, Vec::new());
    for id in &record_keys_order {
        let rec = &records[id];
        let parent_ok = if rec.kind == "category" {
            rec.parent.is_none()
        } else {
            let expected = if rec.kind == "list" { "category" } else { "list" };
            rec.parent
                .as_deref()
                .and_then(|p| records.get(p))
                .is_some_and(|pr| pr.kind == expected)
        };
        if !parent_ok {
            return MergeOutcome::Unmergeable;
        }
        groups.entry(rec.parent.clone()).or_default().push(id.clone());
    }

    let mut merged_orders: HashMap<Option<String>, Vec<String>> = HashMap::new();
    #[allow(clippy::too_many_arguments)]
    fn build_children(
        parent: Option<String>,
        groups: &HashMap<Option<String>, Vec<String>>,
        records: &HashMap<String, Record>,
        original: &WorkspaceIndex,
        local: &WorkspaceIndex,
        remote: &WorkspaceIndex,
        choices: &HashMap<String, MergeChoice>,
        issues: &mut Vec<MergeIssue>,
        merged_orders: &mut HashMap<Option<String>, Vec<String>>,
    ) -> Vec<Value> {
        let group = groups.get(&parent).cloned().unwrap_or_default();
        let included: HashSet<&str> = group.iter().map(|s| s.as_str()).collect();
        let filter_order = |idx: &WorkspaceIndex| -> Vec<String> {
            idx.orders
                .get(&parent)
                .map(|v| v.iter().filter(|id| included.contains(id.as_str())).cloned().collect())
                .unwrap_or_default()
        };
        let o0 = filter_order(original);
        let o1 = filter_order(local);
        let o2 = filter_order(remote);
        let label = match &parent {
            None => "Categories".to_string(),
            Some(pid) => display_name(&Value::Object(records[pid].fields.clone())),
        };
        let describe = |order: &[String]| -> String {
            order
                .iter()
                .map(|id| display_name(&Value::Object(records[id].fields.clone())))
                .collect::<Vec<_>>()
                .join("\n")
        };
        let issue_id = match &parent {
            None => "order:null".to_string(),
            Some(pid) => format!("order:{pid}"),
        };
        let order = merge_order(&o0, &o1, &o2, &group, || {
            let issue = MergeIssue {
                id: issue_id.clone(),
                title: label.clone(),
                field: "Order".to_string(),
                device: describe(&o1),
                cloud: describe(&o2),
            };
            if let Some(c) = choices.get(&issue.id) {
                c.clone()
            } else {
                issues.push(issue);
                MergeChoice::Device
            }
        });
        merged_orders.insert(parent.clone(), order.clone());
        order
            .into_iter()
            .map(|id| {
                let rec = &records[&id];
                let mut obj = Map::new();
                obj.insert("id".to_string(), Value::String(id.clone()));
                for (k, v) in &rec.fields {
                    obj.insert(k.clone(), v.clone());
                }
                if rec.kind == "category" {
                    let lists = build_children(
                        Some(id.clone()),
                        groups,
                        records,
                        original,
                        local,
                        remote,
                        choices,
                        issues,
                        merged_orders,
                    );
                    obj.insert("lists".to_string(), Value::Array(lists));
                } else if rec.kind == "list" {
                    let tasks = build_children(
                        Some(id.clone()),
                        groups,
                        records,
                        original,
                        local,
                        remote,
                        choices,
                        issues,
                        merged_orders,
                    );
                    obj.insert("tasks".to_string(), Value::Array(tasks));
                }
                Value::Object(obj)
            })
            .collect()
    }

    let categories_val = build_children(
        None,
        &groups,
        &records,
        &original,
        &local,
        &remote,
        choices,
        &mut issues,
        &mut merged_orders,
    );

    // Phase 5: Trash & Haptics Merging
    let mut all_trash_ids = Vec::new();
    let mut seen_tids = HashSet::new();
    for id in base_trash_order
        .iter()
        .chain(dev_trash_order.iter())
        .chain(cloud_trash_order.iter())
    {
        if seen_tids.insert(id.clone()) {
            all_trash_ids.push(id.clone());
        }
    }

    let mut trash_map: HashMap<String, TrashEntry> = HashMap::new();
    let mut trash_keys_order: Vec<String> = Vec::new();
    for id in &all_trash_ids {
        if records.contains_key(id) {
            continue;
        }
        let previous = base_trash.get(id);
        let current = dev_trash.get(id);
        let latest = cloud_trash.get(id);
        let title = display_name(&current.or(latest).or(previous).unwrap().entity);
        let same_deletion = match (current, latest) {
            (Some(c), Some(l)) => {
                c.kind == l.kind
                    && c.list_id == l.list_id
                    && (c.kind != "list" || c.category_id == l.category_id)
                    && json_same(Some(&c.entity), Some(&l.entity))
            }
            _ => false,
        };
        let entry: Option<TrashEntry> = if let Some(&side) = overrides.get(id) {
            match side {
                Side::Local => current.cloned(),
                Side::Remote => latest.cloned(),
            }
        } else if same_deletion {
            let c_val = serde_json::to_value(current).ok();
            let p_val = serde_json::to_value(previous).ok();
            if json_same(c_val.as_ref(), p_val.as_ref()) {
                latest.cloned()
            } else {
                current.cloned()
            }
        } else {
            let p_val = previous.and_then(|e| serde_json::to_value(e).ok());
            let c_val = current.and_then(|e| serde_json::to_value(e).ok());
            let l_val = latest.and_then(|e| serde_json::to_value(e).ok());
            if json_same(c_val.as_ref(), l_val.as_ref()) || json_same(l_val.as_ref(), p_val.as_ref()) {
                current.cloned()
            } else if json_same(c_val.as_ref(), p_val.as_ref()) {
                latest.cloned()
            } else {
                let describe_trash = |item: Option<&TrashEntry>| -> String {
                    let Some(e) = item else {
                        return "Remove from undo history".to_string();
                    };
                    let mut lines = vec![
                        format!("Keep deleted {} in undo history", e.kind),
                        e.entity
                            .get("details")
                            .and_then(|v| v.as_str())
                            .map(|s| s.to_string())
                            .unwrap_or_else(|| display_name(&e.entity)),
                    ];
                    if let Some(ns) = nested_summary(e) {
                        lines.push(ns);
                    }
                    lines.join("\n")
                };
                match choose_issue(
                    MergeIssue {
                        id: format!("trash:{id}"),
                        title,
                        field: "Undo history".to_string(),
                        device: describe_trash(current),
                        cloud: describe_trash(latest),
                    },
                    &mut issues,
                ) {
                    MergeChoice::Cloud => latest.cloned(),
                    _ => current.cloned(),
                }
            }
        };
        if let Some(e) = entry {
            trash_keys_order.push(id.clone());
            trash_map.insert(id.clone(), prune_restored_children(&e, &records));
        }
    }

    // keepNestedOnce
    let mut holders: HashMap<String, Vec<String>> = HashMap::new();
    for key in &trash_keys_order {
        if let Some(entry) = trash_map.get(key) {
            for nid in nested_ids(entry) {
                holders.entry(nid).or_default().push(key.clone());
            }
        }
    }
    for (nid, keys) in holders {
        if keys.len() < 2 {
            continue;
        }
        let before_parent = original.records.get(&nid).and_then(|r| r.parent.as_deref());
        let keep = keys
            .iter()
            .find(|k| holder_of(&trash_map[k.as_str()], &nid).as_str() != before_parent.unwrap_or(""))
            .unwrap_or(&keys[0])
            .clone();
        for k in &keys {
            if k != &keep {
                let updated = without_nested(&trash_map[k], &nid);
                trash_map.insert(k.clone(), updated);
            }
        }
    }
    let all_nested: HashSet<String> = trash_map
        .values()
        .flat_map(nested_ids)
        .collect();
    for nid in all_nested {
        trash_map.remove(&nid);
    }
    trash_keys_order.retain(|k| trash_map.contains_key(k));

    let t0: Vec<String> = base_trash_order
        .iter()
        .filter(|id| trash_map.contains_key(id.as_str()))
        .cloned()
        .collect();
    let t1: Vec<String> = dev_trash_order
        .iter()
        .filter(|id| trash_map.contains_key(id.as_str()))
        .cloned()
        .collect();
    let t2: Vec<String> = cloud_trash_order
        .iter()
        .filter(|id| trash_map.contains_key(id.as_str()))
        .cloned()
        .collect();
    let trash_order = merge_order(&t0, &t1, &t2, &trash_keys_order, || {
        let issue = MergeIssue {
            id: "trash:order".to_string(),
            title: "Undo history".to_string(),
            field: "Order".to_string(),
            device: t1.iter().map(|id| display_name(&trash_map[id].entity)).collect::<Vec<_>>().join("\n"),
            cloud: t2.iter().map(|id| display_name(&trash_map[id].entity)).collect::<Vec<_>>().join("\n"),
        };
        if let Some(c) = choices.get(&issue.id) {
            c.clone()
        } else {
            issues.push(issue);
            MergeChoice::Device
        }
    });

    let haptics = if device.haptics == cloud.haptics || cloud.haptics == base.haptics {
        device.haptics
    } else if device.haptics == base.haptics {
        cloud.haptics
    } else {
        match choose_issue(
            MergeIssue {
                id: "haptics".to_string(),
                title: "Settings".to_string(),
                field: "Haptic feedback".to_string(),
                device: device.haptics.to_string(),
                cloud: cloud.haptics.to_string(),
            },
            &mut issues,
        ) {
            MergeChoice::Cloud => cloud.haptics,
            _ => device.haptics,
        }
    };

    if !issues.is_empty() {
        return MergeOutcome::Issues(issues);
    }

    let start_idx = trash_order.len().saturating_sub(TRASH_LIMIT);
    let undo_entries: Vec<TrashEntry> = trash_order[start_idx..]
        .iter()
        .map(|id| {
            let mut entry = trash_map[id].clone();
            if entry.kind == "task" {
                if let Some(ref lid) = entry.list_id {
                    let cat_id = records
                        .get(lid)
                        .and_then(|r| r.parent.clone())
                        .or_else(|| trash_map.get(lid).and_then(|e| e.category_id.clone()));
                    if let Some(cid) = cat_id {
                        entry.category_id = Some(cid);
                    }
                }
            }
            entry
        })
        .collect();

    let Ok(mut categories) = serde_json::from_value::<Vec<crate::model::Category>>(Value::Array(categories_val)) else {
        return MergeOutcome::Unmergeable;
    };
    for cat in &mut categories {
        for list in &mut cat.lists {
            // Each item takes the form of its kind, whichever device turned it into a note or a task.
            fit_items(&mut list.tasks, now_ms);
        }
    }
    let selected_id = match &device.selected_id {
        Some(sid) if records.contains_key(sid) => Some(sid.clone()),
        _ => categories.first().map(|c| c.id.clone()),
    };
    let positioned_trash = position_undo_entries(
        undo_entries,
        &mut merged_orders,
        &original,
        &dev_trash,
        &cloud_trash,
    );

    let mut extra = device.extra.clone();
    for (k, cv) in &cloud.extra {
        let bv = base.extra.get(k);
        let dv = device.extra.get(k);
        if dv == bv {
            extra.insert(k.clone(), cv.clone());
        }
    }
    for k in base.extra.keys() {
        if !cloud.extra.contains_key(k) && device.extra.get(k) == base.extra.get(k) {
            extra.remove(k);
        }
    }
    let dev_upd = device.extra.get("updatedAt").and_then(|v| v.as_i64()).filter(|&t| t > 0);
    let cld_upd = cloud.extra.get("updatedAt").and_then(|v| v.as_i64()).filter(|&t| t > 0);
    if let Some(latest) = dev_upd.into_iter().chain(cld_upd).max() {
        extra.insert("updatedAt".into(), Value::Number(latest.into()));
    }

    let mut workspace = Workspace {
        version: device.version,
        categories,
        selected_id,
        haptics,
        trash: positioned_trash,
        extra,
    };

    if let Err(err) = fit_workspace_limits(&mut workspace, now_ms) {
        return match err {
            CoreError::WorkspaceLimit(d) => MergeOutcome::Limit(d.message),
            _ => MergeOutcome::Unmergeable,
        };
    }
    stamp_version(&mut workspace);
    if validate_state(&workspace) {
        MergeOutcome::Merged(workspace)
    } else {
        MergeOutcome::Unmergeable
    }
}

#[cfg(test)]
mod repeat_merge_tests {
    use super::*;
    use crate::model::{sample_board, transition};
    use serde_json::json;

    #[test]
    fn merge_workspace_preserves_modified_or_moved_repeating_copies() {
        let now_ms = crate::reminders::ymd_hm_to_epoch_ms(2026, 12, 6, 10, 0);
        let repeat = json!({ "every": 1, "unit": "week" });
        let img = json!({
            "id": "22222222-2222-4222-8222-222222222222",
            "key": "k".repeat(43),
            "width": 100,
            "height": 100
        });
        let mut base = sample_board(Some("me"));
        let list0 = base.categories[0].lists[0].id.clone();
        let list1 = base.categories[0].lists[1].id.clone();
        base.categories[0].lists[0].tasks.clear();
        base = transition(&base, &json!({
            "type": "task.add", "listId": list0, "id": "draft", "title": "Draft",
            "reminder": { "date": "2026-12-01", "time": "09:00", "repeat": repeat }
        }), now_ms).unwrap();
        base = transition(&base, &json!({
            "type": "task.subtask.add", "listId": list0, "parentId": "draft", "id": "sub-0", "title": "Step"
        }), now_ms).unwrap();

        let phone = transition(&base, &json!({
            "type": "task.toggle", "id": "draft", "nextId": "next-phone", "nextSubtaskIds": ["sub-phone"]
        }), now_ms).unwrap();
        let laptop = transition(&base, &json!({
            "type": "task.toggle", "id": "draft", "nextId": "next-laptop", "nextSubtaskIds": ["sub-laptop"]
        }), now_ms).unwrap();

        // 1. Cloud copy with image survives.
        let with_img = transition(&laptop, &json!({ "type": "task.images", "id": "next-laptop", "images": [img] }), now_ms).unwrap();
        let MergeOutcome::Merged(m1) = merge_workspace(&base, &phone, &with_img, &HashMap::new(), now_ms) else { panic!("expected merge") };
        assert!(m1.categories[0].lists[0].tasks.iter().any(|t| t.id == "next-laptop" && t.images.as_ref().is_some_and(|v| v.len() == 1)));

        // 2. Cloud copy with edited subtask survives.
        let with_sub = transition(&laptop, &json!({ "type": "task.edit", "id": "sub-laptop", "title": "Edited step", "details": "" }), now_ms).unwrap();
        let MergeOutcome::Merged(m2) = merge_workspace(&base, &phone, &with_sub, &HashMap::new(), now_ms) else { panic!("expected merge") };
        assert!(m2.categories[0].lists[0].tasks.iter().any(|t| t.id == "sub-laptop" && t.title == "Edited step"));

        // 3. Cloud copy with edited reminder survives.
        let with_rem = transition(&laptop, &json!({
            "type": "task.reminder", "id": "next-laptop",
            "reminder": { "date": "2026-12-15", "time": "14:00", "repeat": repeat }
        }), now_ms).unwrap();
        let MergeOutcome::Merged(m3) = merge_workspace(&base, &phone, &with_rem, &HashMap::new(), now_ms) else { panic!("expected merge") };
        assert!(m3.categories[0].lists[0].tasks.iter().any(|t| t.id == "next-laptop" && t.reminder.as_ref().and_then(|r| r.time.as_deref()) == Some("14:00")));

        // 4. Cloud copy moved to another list survives in the destination list.
        let moved = transition(&laptop, &json!({ "type": "task.move", "id": "next-laptop", "listId": list1, "index": 0 }), now_ms).unwrap();
        let MergeOutcome::Merged(m4) = merge_workspace(&base, &phone, &moved, &HashMap::new(), now_ms) else { panic!("expected merge") };
        assert!(m4.categories[0].lists[1].tasks.iter().any(|t| t.id == "next-laptop"));
    }

    #[test]
    fn merge_workspace_preserves_deleted_task_from_moved_out_list_and_fits_notes_conversion() {
        let now_ms = crate::reminders::ymd_hm_to_epoch_ms(2026, 12, 6, 10, 0);
        let base = sample_board(None);
        let c0 = base.categories[0].id.clone();
        let c1 = base.categories[1].id.clone();
        let l0 = base.categories[0].lists[0].id.clone();
        let t0 = base.categories[0].lists[0].tasks[0].id.clone();

        let moved = transition(&base, &json!({ "type": "list.move", "id": l0, "categoryId": c1, "index": 0 }), now_ms).unwrap();
        let moved_and_deleted = transition(&moved, &json!({ "type": "task.delete", "id": t0 }), now_ms).unwrap();
        let deleted_cat = transition(&base, &json!({ "type": "category.delete", "id": c0 }), now_ms).unwrap();

        let mut choices = HashMap::new();
        choices.insert(format!("delete:{c0}"), MergeChoice::Cloud);
        let MergeOutcome::Merged(m1) = merge_workspace(&base, &moved_and_deleted, &deleted_cat, &choices, now_ms) else {
            panic!("expected merged workspace when cloud deletes category and device moves+deletes");
        };
        let entry = m1.trash.iter().find(|e| e.entity.get("id").and_then(|v| v.as_str()) == Some(t0.as_str())).expect("task in standalone trash");
        assert_eq!(entry.category_id.as_deref(), Some(c1.as_str()));
        assert_eq!(entry.list_id.as_deref(), Some(l0.as_str()));
        let after_cat_undo = transition(&m1, &json!({ "type": "undo" }), now_ms).unwrap();
        let undone = transition(&after_cat_undo, &json!({ "type": "undo" }), now_ms).unwrap();
        let moved_list = undone.categories.iter().find(|c| c.id == c1).unwrap().lists.iter().find(|l| l.id == l0).unwrap();
        assert!(moved_list.tasks.iter().any(|t| t.id == t0));

        // Reverse sides
        let mut choices_rev = HashMap::new();
        choices_rev.insert(format!("delete:{c0}"), MergeChoice::Device);
        let MergeOutcome::Merged(m2) = merge_workspace(&base, &deleted_cat, &moved_and_deleted, &choices_rev, now_ms) else {
            panic!("expected merged workspace when device deletes category and cloud moves+deletes");
        };
        assert!(m2.trash.iter().any(|e| e.entity.get("id").and_then(|v| v.as_str()) == Some(t0.as_str())));

        // One device turns a note into a task while the other leaves it untitled: the merged item is a task, titled
        // by the first line of its text.
        let note = base.categories[0].lists[2].tasks[0].id.clone();
        let to_task = transition(&base, &json!({ "type": "task.kind", "id": note, "kind": "task" }), now_ms).unwrap();
        let untitled = transition(&base, &json!({
            "type": "task.edit", "id": note, "title": "", "details": "Untitled line\nMore body"
        }), now_ms).unwrap();
        let MergeOutcome::Merged(m3) = merge_workspace(&base, &to_task, &untitled, &HashMap::new(), now_ms) else {
            panic!("expected note->task + untitled note to merge cleanly");
        };
        let converted = m3.categories[0].lists[2].tasks.iter().find(|t| t.id == note).expect("note converted");
        assert_eq!(converted.kind, None);
        assert_eq!(converted.title, "Untitled line");
        assert_eq!(converted.details, "More body");
        assert_eq!(converted.created, None);
    }
}
