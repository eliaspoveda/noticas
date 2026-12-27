pub mod category;
pub mod merge;
pub mod read;
pub mod stamp;
#[cfg(test)]
mod tests;

pub use category::*;
pub use merge::*;
pub use read::*;
pub use stamp::*;

use crate::model::{
    is_note, mark_note_value, validate_state, Category, Item, List, TrashEntry, Workspace,
    LIST_ITEM_LIMIT,
};
use crate::shared_crypto::MAX_SHARED_LIST_BYTES;
use serde_json::{Map, Value};
use std::cmp::Ordering;

/// The newest shape of a shared list's contents this Noticas reads. Version 2 added notes among tasks: an older
/// Noticas would turn a note in a list of tasks into a task, so a shared list says it is version 2 while it holds a
/// note, in its items or its trash, and version 1 otherwise.
pub const SHARED_LIST_VERSION: u64 = 2;
pub const SHARED_CATEGORY_VERSION: u64 = 1;

/// The version a shared list's contents need for what they hold (model.js sharedListVersion).
pub fn shared_list_version(tasks: &[Item], trash: &[TrashEntry]) -> u64 {
    if tasks.iter().any(is_note)
        || trash
            .iter()
            .any(|e| e.entity.get("kind").and_then(|v| v.as_str()) == Some("note"))
    {
        2
    } else {
        1
    }
}

/// TEMPORARY, with `convert_workspace_notes_lists`: turns saved contents of a shared list that was for notes into
/// a plain list whose items are marked as notes, for contents kept on a device without being read again. Returns
/// whether anything changed.
pub fn convert_shared_list_content(content: &mut Value) -> bool {
    let Some(obj) = content.as_object_mut() else {
        return false;
    };
    if obj.get("kind").and_then(|v| v.as_str()) != Some("notes") {
        return false;
    }
    obj.remove("kind");
    if let Some(tasks) = obj.get_mut("tasks").and_then(|v| v.as_array_mut()) {
        for item in tasks {
            mark_note_value(item);
        }
    }
    if let Some(trash) = obj.get_mut("trash").and_then(|v| v.as_array_mut()) {
        for entry in trash {
            if let Some(entity) = entry.get_mut("entity") {
                mark_note_value(entity);
            }
        }
    }
    let note = |v: &Value| v.get("kind").and_then(|k| k.as_str()) == Some("note");
    let holds_note = obj
        .get("tasks")
        .and_then(|v| v.as_array())
        .is_some_and(|a| a.iter().any(note))
        || obj
            .get("trash")
            .and_then(|v| v.as_array())
            .is_some_and(|a| a.iter().any(|e| e.get("entity").is_some_and(note)));
    obj.insert(
        "version".to_string(),
        Value::from(if holds_note { 2 } else { 1 }),
    );
    true
}

pub fn to_radix36(mut n: u64) -> String {
    if n == 0 {
        return "0".to_string();
    }
    const DIGITS: &[char] = &[
        '0', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h',
        'i', 'j', 'k', 'l', 'm', 'n', 'o', 'p', 'q', 'r', 's', 't', 'u', 'v', 'w', 'x', 'y', 'z',
    ];
    let mut buf = Vec::new();
    while n > 0 {
        buf.push(DIGITS[(n % 36) as usize]);
        n /= 36;
    }
    buf.into_iter().rev().collect()
}

/// UTF-16 lexicographic comparison matching JavaScript `<` / `>` string ordering!
pub fn cmp_utf16(a: &str, b: &str) -> Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

pub fn json_newer(mine: Option<&Value>, mine_at: i64, theirs: Option<&Value>, theirs_at: i64) -> bool {
    if mine_at != theirs_at {
        return mine_at > theirs_at;
    }
    let m_str = serde_json::to_string(mine.unwrap_or(&Value::Null)).unwrap_or_default();
    let t_str = serde_json::to_string(theirs.unwrap_or(&Value::Null)).unwrap_or_default();
    cmp_utf16(&m_str, &t_str) == Ordering::Greater
}

pub(super) fn time_of_field(item: &Item, field: &str) -> i64 {
    let Some(ref at) = item.at else {
        return 0;
    };
    at.get(field)
        .and_then(|v| v.as_i64())
        .or_else(|| at.get("_").and_then(|v| v.as_i64()))
        .unwrap_or(0)
}

pub(super) fn item_to_field_map(item: &Item) -> Map<String, Value> {
    match serde_json::to_value(item) {
        Ok(Value::Object(mut m)) => {
            m.remove("reminder");
            m
        }
        _ => Map::new(),
    }
}

pub(super) fn strip_shared_trash_entry(entry: &TrashEntry) -> TrashEntry {
    let mut cleaned = entry.clone();
    cleaned.category_id = None;
    cleaned.list_id = None;
    cleaned.shared = None;
    if let Value::Object(ref mut m) = cleaned.entity {
        m.remove("reminder");
    }
    if let Some(ref mut children) = cleaned.children {
        for child in children {
            child.reminder = None;
        }
    }
    cleaned
}

/// Builds an unstamped shared-list content payload matching JS `model.js:sharedListContent`.
pub fn shared_list_content(list: &List, trash: &[TrashEntry]) -> Value {
    let tasks: Vec<Item> = list
        .tasks
        .iter()
        .map(|t| {
            let mut item = t.clone();
            item.reminder = None;
            item
        })
        .collect();
    let sid = list.shared_id.as_deref();
    let list_trash: Vec<TrashEntry> = match sid {
        Some(sid) => trash
            .iter()
            .filter(|e| e.shared.as_deref() == Some(sid))
            .map(strip_shared_trash_entry)
            .collect(),
        None => Vec::new(),
    };
    let mut out = Map::new();
    out.insert(
        "version".to_string(),
        Value::from(shared_list_version(&tasks, &list_trash)),
    );
    out.insert("name".to_string(), Value::String(list.name.clone()));
    out.insert(
        "tasks".to_string(),
        serde_json::to_value(&tasks).unwrap_or(Value::Array(Vec::new())),
    );
    out.insert(
        "trash".to_string(),
        serde_json::to_value(&list_trash).unwrap_or(Value::Array(Vec::new())),
    );
    Value::Object(out)
}

pub fn shared_list_fits(content: &Value) -> bool {
    let len = content
        .get("tasks")
        .and_then(|v| v.as_array())
        .map(|a| a.len())
        .unwrap_or(usize::MAX);
    if len > LIST_ITEM_LIMIT {
        return false;
    }
    let Ok(text) = serde_json::to_string(content) else {
        return false;
    };
    text.len() <= MAX_SHARED_LIST_BYTES
}

pub fn validate_list_standalone(name: &str, tasks: &[Item], trash: &[TrashEntry]) -> bool {
    let cat_id = "shared-cat-validate".to_string();
    let list_id = "list".to_string();
    let ws = Workspace {
        version: 1,
        selected_id: None,
        haptics: true,
        categories: vec![Category {
            id: cat_id.clone(),
            name: "Shared".to_string(),
            icon: None,
            lists: vec![List {
                id: list_id.clone(),
                name: name.to_string(),
                sort_order: None,
                tasks: tasks.to_vec(),
                shared_id: None,
                shared: None,
                reminders: None,
                sharing: None,
                unavailable: None,
                ..Default::default()
            }],
            shared_category_id: None,
            shared_category: None,
            sharing: None,
            ..Default::default()
        }],
        trash: trash
            .iter()
            .cloned()
            .map(|mut e| {
                e.category_id = Some(cat_id.clone());
                e.list_id = Some(list_id.clone());
                e
            })
            .collect(),
        ..Default::default()
    };
    validate_state(&ws)
}
