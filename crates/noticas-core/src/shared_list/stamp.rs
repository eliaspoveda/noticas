use super::{item_to_field_map, shared_list_version, strip_shared_trash_entry, time_of_field};
use crate::model::{Item, List, TrashEntry};
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};

/// Stamps per-field monotonic LWW timestamps on a shared list content object (`shared-list.js:stampSharedList`).
pub fn stamp_shared_list(
    previous: Option<&Value>,
    next_list: &List,
    trash: &[TrashEntry],
    now_ms: i64,
) -> Value {
    let prev_obj = previous.and_then(|v| v.as_object());
    let prev_at = prev_obj.and_then(|o| o.get("at")).and_then(|v| v.as_object());
    let prev_name = prev_obj.and_then(|o| o.get("name")).and_then(|v| v.as_str());

    let mut list_at = prev_at.cloned();
    if previous.is_some() && prev_name != Some(next_list.name.as_str()) {
        let m = list_at.get_or_insert_with(Map::new);
        let old = m.get("name").and_then(|v| v.as_i64()).unwrap_or(0);
        m.insert("name".to_string(), Value::from(now_ms.max(old + 1)));
    }

    let mut prev_tasks: HashMap<String, Item> = HashMap::new();
    if let Some(arr) = prev_obj.and_then(|o| o.get("tasks")).and_then(|v| v.as_array()) {
        for t in arr {
            if let Ok(item) = serde_json::from_value::<Item>(t.clone()) {
                prev_tasks.insert(item.id.clone(), item);
            }
        }
    }

    let mut stamped_tasks = Vec::with_capacity(next_list.tasks.len());
    for task in &next_list.tasks {
        let mut item = task.clone();
        item.reminder = None;
        if let Some(old) = prev_tasks.get(&item.id) {
            let mut at = old.at.clone();
            let old_map = item_to_field_map(old);
            let new_map = item_to_field_map(&item);
            let mut keys: HashSet<&str> = HashSet::new();
            for k in old_map.keys().chain(new_map.keys()) {
                if k != "id" && k != "at" {
                    keys.insert(k.as_str());
                }
            }
            for k in keys {
                if old_map.get(k) != new_map.get(k) {
                    let prev_t = time_of_field(old, k);
                    at.get_or_insert_with(Map::new)
                        .insert(k.to_string(), Value::from(now_ms.max(prev_t + 1)));
                }
            }
            item.at = at;
        } else {
            let mut at = Map::new();
            at.insert("_".to_string(), Value::from(now_ms));
            item.at = Some(at);
        }
        stamped_tasks.push(item);
    }

    let known = ["version", "name", "kind", "tasks", "trash", "at"];
    let mut out = Map::new();
    if let Some(po) = prev_obj {
        for (k, v) in po {
            if !known.contains(&k.as_str()) {
                out.insert(k.clone(), v.clone());
            }
        }
    }
    let clean_trash: Vec<TrashEntry> = trash.iter().map(strip_shared_trash_entry).collect();
    out.insert(
        "version".to_string(),
        Value::from(shared_list_version(&stamped_tasks, &clean_trash)),
    );
    out.insert("name".to_string(), Value::String(next_list.name.clone()));
    out.insert(
        "tasks".to_string(),
        serde_json::to_value(&stamped_tasks).unwrap_or(Value::Array(Vec::new())),
    );
    out.insert(
        "trash".to_string(),
        serde_json::to_value(&clean_trash).unwrap_or(Value::Array(Vec::new())),
    );
    if let Some(at) = list_at {
        if !at.is_empty() {
            out.insert("at".to_string(), Value::Object(at));
        }
    }
    Value::Object(out)
}
