use super::{shared_list_fits, shared_list_version, validate_list_standalone, SHARED_LIST_VERSION};
use crate::error::{CoreError, CoreResult};
use crate::model::{
    fit_items, mark_note, mark_note_value, trash_expired, utf16_len, Item, TrashEntry,
    LIST_ITEM_LIMIT, LIST_NAME_LIMIT, TRASH_LIMIT,
};
use crate::unicode_tables::js_trim;
use serde_json::{Map, Value};

fn clamp_times(val: Option<&Value>, now_ms: i64) -> Option<Map<String, Value>> {
    let obj = val?.as_object()?;
    let mut at = Map::new();
    for (k, v) in obj {
        if let Some(t) = v.as_i64() {
            if t >= 0 {
                at.insert(k.clone(), Value::from(t.min(now_ms)));
            }
        }
    }
    if at.is_empty() {
        None
    } else {
        Some(at)
    }
}

fn read_item_val(val: &Value, now_ms: i64) -> CoreResult<Item> {
    let Some(obj) = val.as_object() else {
        return Err(CoreError::InvalidSharedList);
    };
    if !obj.get("title").is_some_and(|v| v.is_string())
        || !obj.get("details").is_some_and(|v| v.is_string())
    {
        return Err(CoreError::InvalidSharedList);
    }
    let mut clean = obj.clone();
    clean.remove("reminder");
    let at = clamp_times(clean.remove("at").as_ref(), now_ms);
    if let Some(a) = at {
        clean.insert("at".to_string(), Value::Object(a));
    }
    serde_json::from_value::<Item>(Value::Object(clean)).map_err(|_| CoreError::InvalidSharedList)
}

fn read_replaced(val: Option<&Value>, now_ms: i64) -> Option<Value> {
    let obj = val?.as_object()?;
    let id = obj.get("id")?.as_str()?;
    let field = obj.get("field")?.as_str()?;
    if !matches!(field, "title" | "details") {
        return None;
    }
    let mut out = Map::new();
    out.insert("id".to_string(), Value::String(id.to_string()));
    out.insert("field".to_string(), Value::String(field.to_string()));
    if let Some(t) = obj.get("at").and_then(|v| v.as_i64()) {
        if t >= 0 {
            out.insert("at".to_string(), Value::from(t.min(now_ms)));
        }
    }
    Some(Value::Object(out))
}

/// Exact port of `packages/core/src/shared-list.js:readSharedList`.
pub fn read_shared_list(raw: &Value, now_ms: i64) -> CoreResult<Value> {
    let Some(obj) = raw.as_object() else {
        return Err(CoreError::InvalidSharedList);
    };
    let ver = obj.get("version").and_then(|v| v.as_u64()).unwrap_or(0);
    if ver > SHARED_LIST_VERSION {
        return Err(CoreError::NewerWorkspace);
    }
    let Some(name) = obj.get("name").and_then(|v| v.as_str()) else {
        return Err(CoreError::InvalidSharedList);
    };
    let kind = obj.get("kind").and_then(|v| v.as_str());
    // Any version up to this Noticas's own is read; `kind` was a list's, when a list was for tasks or for notes.
    if ver < 1
        || js_trim(name).is_empty()
        || utf16_len(name) > LIST_NAME_LIMIT
        || (obj.contains_key("kind") && kind != Some("notes"))
    {
        return Err(CoreError::InvalidSharedList);
    }
    let Some(raw_tasks) = obj.get("tasks").and_then(|v| v.as_array()) else {
        return Err(CoreError::InvalidSharedList);
    };
    let Some(raw_trash) = obj.get("trash").and_then(|v| v.as_array()) else {
        return Err(CoreError::InvalidSharedList);
    };
    if raw_tasks.len() > LIST_ITEM_LIMIT {
        return Err(CoreError::InvalidSharedList);
    }
    let mut tasks = Vec::with_capacity(raw_tasks.len());
    for t in raw_tasks {
        tasks.push(read_item_val(t, now_ms)?);
    }

    let mut trash = Vec::new();
    for entry in raw_trash {
        let Some(eobj) = entry.as_object() else {
            return Err(CoreError::InvalidSharedList);
        };
        if eobj.get("kind").and_then(|v| v.as_str()) != Some("task") {
            return Err(CoreError::InvalidSharedList);
        }
        let Some(ent_val) = eobj.get("entity") else {
            return Err(CoreError::InvalidSharedList);
        };
        let item = read_item_val(ent_val, now_ms)?;
        let Some(index) = eobj.get("index").and_then(|v| v.as_u64()) else {
            return Err(CoreError::InvalidSharedList);
        };
        let children = match eobj.get("children") {
            None => None,
            Some(cv) => {
                let Some(arr) = cv.as_array() else {
                    return Err(CoreError::InvalidSharedList);
                };
                if arr.is_empty() {
                    None
                } else {
                    let mut ch = Vec::with_capacity(arr.len());
                    for c in arr {
                        ch.push(read_item_val(c, now_ms)?);
                    }
                    Some(ch)
                }
            }
        };
        let deleted = eobj.get("deleted").and_then(|v| v.as_i64());
        let replaced = read_replaced(eobj.get("replaced"), now_ms);
        let te = TrashEntry {
            kind: "task".to_string(),
            entity: serde_json::to_value(&item).map_err(|_| CoreError::InvalidSharedList)?,
            index: index as usize,
            category_id: None,
            list_id: None,
            children,
            deleted,
            shared: None,
            replaced,
            ..Default::default()
        };
        if !trash_expired(&te, now_ms) {
            trash.push(te);
        }
    }
    if trash.len() > TRASH_LIMIT {
        trash = trash.split_off(trash.len() - TRASH_LIMIT);
    }
    // TEMPORARY: a list that was for notes has its items marked as notes (convert_workspace_notes_lists).
    if kind == Some("notes") {
        for item in &mut tasks {
            mark_note(item);
        }
        for entry in &mut trash {
            mark_note_value(&mut entry.entity);
        }
    }
    // An item that doesn't fit its kind, as a completed note, takes its kind's form.
    fit_items(&mut tasks, now_ms);
    if !validate_list_standalone(name, &tasks, &trash) {
        return Err(CoreError::InvalidSharedList);
    }

    let known = ["version", "name", "kind", "tasks", "trash", "at"];
    let mut out = Map::new();
    for (k, v) in obj {
        if !known.contains(&k.as_str()) {
            out.insert(k.clone(), v.clone());
        }
    }
    out.insert(
        "version".to_string(),
        Value::from(shared_list_version(&tasks, &trash)),
    );
    out.insert("name".to_string(), Value::String(name.to_string()));
    out.insert(
        "tasks".to_string(),
        serde_json::to_value(&tasks).map_err(|_| CoreError::InvalidSharedList)?,
    );
    out.insert(
        "trash".to_string(),
        serde_json::to_value(&trash).map_err(|_| CoreError::InvalidSharedList)?,
    );
    if let Some(at) = clamp_times(obj.get("at"), now_ms) {
        out.insert("at".to_string(), Value::Object(at));
    }
    let val = Value::Object(out);
    if !shared_list_fits(&val) {
        return Err(CoreError::InvalidSharedList);
    }
    Ok(val)
}
