use crate::crypto::is_uuid_lower;
use crate::error::{CoreError, CoreResult};
use crate::model::{
    fit_items, is_note, mark_note, mark_note_value, trash_expired, truncate_utf16, utf16_len, validate_state, Category,
    Item, List, TrashEntry, Workspace, LIST_ITEM_LIMIT, LIST_NAME_LIMIT, MAX_IMAGES_PER_ITEM,
    TRASH_LIMIT,
};
use crate::shared_crypto::MAX_SHARED_LIST_BYTES;
use crate::unicode_tables::js_trim;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

/// The newest shape of a shared list's contents this Noticas reads. Version 2 added notes among tasks: an older
/// Noticas would turn a note in a list of tasks into a task, so a shared list says it is version 2 while it holds a
/// note, in its items or its trash, and version 1 otherwise.
pub const SHARED_LIST_VERSION: u64 = 2;
pub const SHARED_CATEGORY_VERSION: u64 = 1;

/// The version a shared list's contents need for what they hold (model.js sharedListVersion).
pub fn shared_list_version(tasks: &[Item], trash: &[TrashEntry]) -> u64 {
    if tasks.iter().any(is_note)
        || trash.iter().any(|e| e.entity.get("kind").and_then(|v| v.as_str()) == Some("note"))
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
    let holds_note = obj.get("tasks").and_then(|v| v.as_array()).is_some_and(|a| a.iter().any(note))
        || obj
            .get("trash")
            .and_then(|v| v.as_array())
            .is_some_and(|a| a.iter().any(|e| e.get("entity").is_some_and(note)));
    obj.insert("version".to_string(), Value::from(if holds_note { 2 } else { 1 }));
    true
}

pub fn to_radix36(mut n: u64) -> String {
    if n == 0 {
        return "0".to_string();
    }
    const DIGITS: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let mut buf = Vec::new();
    while n > 0 {
        buf.push(DIGITS[(n % 36) as usize]);
        n /= 36;
    }
    buf.reverse();
    String::from_utf8(buf).unwrap()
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

fn merge_images_values(
    before: Option<&Value>,
    mine: Option<&Value>,
    theirs: Option<&Value>,
    mine_at: i64,
    theirs_at: i64,
) -> Option<Value> {
    let as_list = |v: Option<&Value>| -> Vec<Value> {
        v.and_then(|x| x.as_array()).cloned().unwrap_or_default()
    };
    let id_of = |img: &Value| -> Option<String> {
        img.get("id").and_then(|x| x.as_str()).map(|s| s.to_string())
    };
    let b_list = as_list(before);
    let m_list = as_list(mine);
    let t_list = as_list(theirs);
    let before_ids: HashSet<String> = b_list.iter().filter_map(id_of).collect();
    let mine_ids: HashSet<String> = m_list.iter().filter_map(id_of).collect();
    let theirs_ids: HashSet<String> = t_list.iter().filter_map(id_of).collect();
    let ordered: Vec<Value> = if json_newer(mine, mine_at, theirs, theirs_at) {
        m_list.into_iter().chain(t_list).collect()
    } else {
        t_list.into_iter().chain(m_list).collect()
    };
    let mut seen: HashSet<String> = HashSet::new();
    let mut out: Vec<Value> = Vec::new();
    for img in ordered {
        let Some(iid) = id_of(&img) else {
            continue;
        };
        let keep = !before_ids.contains(&iid)
            || (mine_ids.contains(&iid) && theirs_ids.contains(&iid));
        if !keep || !seen.insert(iid) {
            continue;
        }
        out.push(img);
        if out.len() >= MAX_IMAGES_PER_ITEM {
            break;
        }
    }
    if out.is_empty() {
        None
    } else {
        Some(Value::Array(out))
    }
}

fn time_of_field(item: &Item, field: &str) -> i64 {
    let Some(ref at) = item.at else {
        return 0;
    };
    at.get(field)
        .and_then(|v| v.as_i64())
        .or_else(|| at.get("_").and_then(|v| v.as_i64()))
        .unwrap_or(0)
}

fn item_to_field_map(item: &Item) -> Map<String, Value> {
    match serde_json::to_value(item) {
        Ok(Value::Object(mut m)) => {
            m.remove("reminder");
            m
        }
        _ => Map::new(),
    }
}

fn strip_shared_trash_entry(entry: &TrashEntry) -> TrashEntry {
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
    out.insert("version".to_string(), Value::from(shared_list_version(&tasks, &list_trash)));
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
            entity: serde_json::to_value(&item).unwrap(),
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
    out.insert("version".to_string(), Value::from(shared_list_version(&tasks, &trash)));
    out.insert("name".to_string(), Value::String(name.to_string()));
    out.insert("tasks".to_string(), serde_json::to_value(&tasks).unwrap());
    out.insert("trash".to_string(), serde_json::to_value(&trash).unwrap());
    if let Some(at) = clamp_times(obj.get("at"), now_ms) {
        out.insert("at".to_string(), Value::Object(at));
    }
    let val = Value::Object(out);
    if !shared_list_fits(&val) {
        return Err(CoreError::InvalidSharedList);
    }
    Ok(val)
}

/// Stamps per-field monotonic LWW timestamps on a shared list content object (`shared-list.js:stampSharedList`).
pub fn stamp_shared_list(previous: Option<&Value>, next_list: &List, trash: &[TrashEntry], now_ms: i64) -> Value {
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

fn items_edited(side: &Item, base: &Item) -> bool {
    let mut a = item_to_field_map(side);
    let mut b = item_to_field_map(base);
    a.remove("at");
    b.remove("at");
    a != b
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SharedListClash {
    pub id: String,
    pub field: String,
    pub kept: String,
    pub mine: String,
    pub theirs: String,
    pub entry: String,
}

pub struct MergedSharedList {
    pub content: Option<Value>,
    pub clashes: Vec<SharedListClash>,
    pub overflow: Vec<Item>,
}

/// Exact port of `packages/core/src/shared-list.js:mergeSharedList`.
pub fn merge_shared_list(
    base: Option<&Value>,
    device: &Value,
    cloud: &Value,
    now_ms: i64,
) -> MergedSharedList {
    let extract_tasks = |v: &Value| -> Vec<Item> {
        v.get("tasks")
            .and_then(|t| t.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|x| serde_json::from_value::<Item>(x.clone()).ok())
                    .collect()
            })
            .unwrap_or_default()
    };
    let extract_trash = |v: &Value| -> Vec<TrashEntry> {
        v.get("trash")
            .and_then(|t| t.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|x| serde_json::from_value::<TrashEntry>(x.clone()).ok())
                    .collect()
            })
            .unwrap_or_default()
    };

    let base_tasks: HashMap<String, Item> = base
        .map(extract_tasks)
        .unwrap_or_default()
        .into_iter()
        .map(|i| (i.id.clone(), i))
        .collect();
    let dev_list = extract_tasks(device);
    let cloud_list = extract_tasks(cloud);
    let dev_map: HashMap<String, Item> = dev_list.iter().cloned().map(|i| (i.id.clone(), i)).collect();
    let cloud_map: HashMap<String, Item> = cloud_list.iter().cloned().map(|i| (i.id.clone(), i)).collect();

    let mut all_ids: Vec<String> = Vec::new();
    let mut seen_ids: HashSet<String> = HashSet::new();
    for id in cloud_list.iter().chain(dev_list.iter()).map(|i| &i.id) {
        if seen_ids.insert(id.clone()) {
            all_ids.push(id.clone());
        }
    }

    let mut merged_map: HashMap<String, Item> = HashMap::new();
    struct PendingClash {
        id: String,
        field: String,
        kept: &'static str,
        mine: String,
        theirs: String,
        at: i64,
        entry: String,
    }
    let mut clashes: Vec<PendingClash> = Vec::new();

    for id in &all_ids {
        let before = base_tasks.get(id);
        let mine = dev_map.get(id);
        let theirs = cloud_map.get(id);
        match (mine, theirs) {
            (Some(m), Some(t)) => {
                let m_fields = item_to_field_map(m);
                let t_fields = item_to_field_map(t);
                let b_fields = before.map(item_to_field_map);
                let mut out_fields = Map::new();
                out_fields.insert("id".to_string(), Value::String(id.clone()));

                let born = t
                    .at
                    .as_ref()
                    .and_then(|a| a.get("_"))
                    .and_then(|v| v.as_i64())
                    .or_else(|| m.at.as_ref().and_then(|a| a.get("_")).and_then(|v| v.as_i64()));
                let mut out_at = Map::new();
                if let Some(b) = born {
                    out_at.insert("_".to_string(), Value::from(b));
                }

                let mut fkeys: Vec<String> = Vec::new();
                let mut seen_fk: HashSet<String> = HashSet::new();
                for k in t_fields.keys().chain(m_fields.keys()) {
                    if k != "id" && k != "at" && seen_fk.insert(k.clone()) {
                        fkeys.push(k.clone());
                    }
                }
                for field in fkeys {
                    let mv = m_fields.get(&field);
                    let tv = t_fields.get(&field);
                    let bv = b_fields.as_ref().and_then(|bm| bm.get(&field));
                    if field == "images"
                        && mv != tv
                        && !(b_fields.is_some() && mv == bv)
                        && !(b_fields.is_some() && tv == bv)
                    {
                        let mat = time_of_field(m, &field);
                        let tat = time_of_field(t, &field);
                        if let Some(merged_imgs) = merge_images_values(bv, mv, tv, mat, tat) {
                            out_fields.insert(field.clone(), merged_imgs);
                        }
                        let time = mat.max(tat);
                        if time != born.unwrap_or(0) {
                            out_at.insert(field.clone(), Value::from(time));
                        }
                        continue;
                    }
                    let mut from_mine = false;
                    if mv != tv && !(b_fields.is_some() && mv == bv) {
                        if b_fields.is_some() && tv == bv {
                            from_mine = true;
                        } else {
                            let mat = time_of_field(m, &field);
                            let tat = time_of_field(t, &field);
                            if json_newer(mv, mat, tv, tat) {
                                from_mine = true;
                            }
                            let lost_val = if from_mine { tv } else { mv };
                            let lost_at = if from_mine { tat } else { mat };
                            if matches!(field.as_str(), "title" | "details") {
                                if let Some(Value::String(lost_text)) = lost_val {
                                    if !js_trim(lost_text).is_empty() {
                                        clashes.push(PendingClash {
                                            id: id.clone(),
                                            field: field.clone(),
                                            kept: if from_mine { "mine" } else { "theirs" },
                                            mine: mv
                                                .and_then(|v| v.as_str())
                                                .unwrap_or("")
                                                .to_string(),
                                            theirs: tv
                                                .and_then(|v| v.as_str())
                                                .unwrap_or("")
                                                .to_string(),
                                            at: lost_at,
                                            entry: String::new(),
                                        });
                                    }
                                }
                            }
                        }
                    }
                    let chosen_val = if from_mine { mv } else { tv };
                    let chosen_item = if from_mine { m } else { t };
                    if let Some(v) = chosen_val {
                        out_fields.insert(field.clone(), v.clone());
                    }
                    let time = time_of_field(chosen_item, &field);
                    if time != born.unwrap_or(0) {
                        out_at.insert(field.clone(), Value::from(time));
                    }
                }
                if !out_at.is_empty() {
                    out_fields.insert("at".to_string(), Value::Object(out_at));
                }
                if let Ok(item) = serde_json::from_value::<Item>(Value::Object(out_fields)) {
                    merged_map.insert(id.clone(), item);
                }
            }
            (Some(m), None) => {
                if before.is_none() || before.is_some_and(|b| items_edited(m, b)) {
                    merged_map.insert(id.clone(), m.clone());
                }
            }
            (None, Some(t)) => {
                if before.is_none() || before.is_some_and(|b| items_edited(t, b)) {
                    merged_map.insert(id.clone(), t.clone());
                }
            }
            (None, None) => {}
        }
    }

    let dev_order: Vec<String> = dev_list
        .iter()
        .filter(|i| merged_map.contains_key(&i.id))
        .map(|i| i.id.clone())
        .collect();
    let cloud_order: Vec<String> = cloud_list
        .iter()
        .filter(|i| merged_map.contains_key(&i.id))
        .map(|i| i.id.clone())
        .collect();
    let base_order: Vec<String> = base
        .map(extract_tasks)
        .unwrap_or_default()
        .into_iter()
        .filter(|i| merged_map.contains_key(&i.id))
        .map(|i| i.id)
        .collect();
    let dev_set: HashSet<&str> = dev_order.iter().map(|s| s.as_str()).collect();
    let cloud_set: HashSet<&str> = cloud_order.iter().map(|s| s.as_str()).collect();
    let everywhere_set: HashSet<&str> = base_order
        .iter()
        .filter(|id| dev_set.contains(id.as_str()) && cloud_set.contains(id.as_str()))
        .map(|s| s.as_str())
        .collect();
    let base_e: Vec<&str> = base_order
        .iter()
        .filter(|id| everywhere_set.contains(id.as_str()))
        .map(|s| s.as_str())
        .collect();
    let dev_e: Vec<&str> = dev_order
        .iter()
        .filter(|id| everywhere_set.contains(id.as_str()))
        .map(|s| s.as_str())
        .collect();
    let cloud_e: Vec<&str> = cloud_order
        .iter()
        .filter(|id| everywhere_set.contains(id.as_str()))
        .map(|s| s.as_str())
        .collect();

    let final_order = if dev_e != base_e && cloud_e == base_e {
        crate::workspace_merge::place_missing(&dev_order, &cloud_order)
    } else {
        crate::workspace_merge::place_missing(&cloud_order, &dev_order)
    };

    let live_ids: HashSet<String> = final_order.iter().cloned().collect();
    let mut merged_tasks: Vec<Item> = final_order
        .iter()
        .filter_map(|id| merged_map.remove(id))
        .map(|mut item| {
            if let Some(ref pid) = item.parent_id {
                if !live_ids.contains(pid) {
                    item.parent_id = None;
                    if let Some(ref mut at) = item.at {
                        at.remove("parentId");
                    }
                }
            }
            item
        })
        .collect();

    let get_at = |v: &Value, f: &str| v.get("at").and_then(|a| a.get(f)).and_then(|x| x.as_i64()).unwrap_or(0);
    let mut name = cloud.get("name").cloned();
    let mut at_map: Option<Map<String, Value>> = cloud.get("at").and_then(|v| v.as_object()).cloned();

    let dev_name = device.get("name");
    let cloud_name = cloud.get("name");
    let base_name = base.and_then(|b| b.get("name"));
    if dev_name != cloud_name
        && !(base.is_some() && dev_name == base_name)
        && ((base.is_some() && cloud_name == base_name)
            || json_newer(dev_name, get_at(device, "name"), cloud_name, get_at(cloud, "name")))
    {
        name = dev_name.cloned();
        at_map
            .get_or_insert_with(Map::new)
            .insert("name".to_string(), Value::from(get_at(device, "name")));
    }

    fit_items(&mut merged_tasks, now_ms);

    // Trash merge
    let trash_id = |e: &TrashEntry| -> String {
        e.entity
            .get("id")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string()
    };
    let base_trash_ids: HashSet<String> = base
        .map(extract_trash)
        .unwrap_or_default()
        .iter()
        .map(&trash_id)
        .collect();
    let dev_trash = extract_trash(device);
    let dev_trash_ids: HashSet<String> = dev_trash.iter().map(&trash_id).collect();
    let cloud_trash = extract_trash(cloud);
    let cloud_trash_ids: HashSet<String> = cloud_trash.iter().map(&trash_id).collect();

    let mut kept: Vec<TrashEntry> = Vec::new();
    for e in cloud_trash {
        let eid = trash_id(&e);
        if base.is_none() || !base_trash_ids.contains(&eid) || dev_trash_ids.contains(&eid) {
            kept.push(e);
        }
    }
    for e in dev_trash {
        let eid = trash_id(&e);
        if !cloud_trash_ids.contains(&eid) && !base_trash_ids.contains(&eid) {
            kept.push(e);
        }
    }

    // Add clash entries using merged item's title and index, without categoryId/listId
    for clash in &mut clashes {
        let Some(pos) = merged_tasks.iter().position(|t| t.id == clash.id) else {
            continue;
        };
        let item = &merged_tasks[pos];
        let text = if clash.kept == "mine" {
            clash.theirs.clone()
        } else {
            clash.mine.clone()
        };
        let prefix = &clash.id[..clash.id.len().min(60)];
        clash.entry = format!(
            "{prefix}-{}{}",
            &clash.field[..1],
            to_radix36(clash.at.max(0) as u64)
        );
        if kept.iter().any(|e| trash_id(e) == clash.entry) {
            continue;
        }
        let mut ent = Map::new();
        ent.insert("id".to_string(), Value::String(clash.entry.clone()));
        ent.insert(
            "title".to_string(),
            Value::String(if clash.field == "title" {
                text.clone()
            } else {
                item.title.clone()
            }),
        );
        ent.insert(
            "details".to_string(),
            Value::String(if clash.field == "details" {
                text
            } else {
                String::new()
            }),
        );
        ent.insert("done".to_string(), Value::Bool(false));
        let mut rep = Map::new();
        rep.insert("id".to_string(), Value::String(clash.id.clone()));
        rep.insert("field".to_string(), Value::String(clash.field.clone()));
        rep.insert("at".to_string(), Value::from(clash.at));
        kept.push(TrashEntry {
            kind: "task".to_string(),
            entity: Value::Object(ent),
            index: pos,
            category_id: None,
            list_id: None,
            children: None,
            deleted: Some(now_ms),
            shared: None,
            replaced: Some(Value::Object(rep)),
            ..Default::default()
        });
    }

    let mut indexed_kept: Vec<(usize, TrashEntry)> = kept.into_iter().enumerate().collect();
    indexed_kept.sort_by_key(|(idx, e)| (e.deleted.unwrap_or(0), *idx));

    let mut seen_trash: HashSet<String> = live_ids.clone();
    let mut final_trash: Vec<TrashEntry> = Vec::new();
    for (_, mut entry) in indexed_kept {
        let eid = trash_id(&entry);
        if eid.is_empty() || seen_trash.contains(&eid) || trash_expired(&entry, now_ms) {
            continue;
        }
        seen_trash.insert(eid);
        if let Some(ch) = entry.children.take() {
            let filtered: Vec<Item> = ch
                .into_iter()
                .filter(|c| seen_trash.insert(c.id.clone()))
                .collect();
            if !filtered.is_empty() {
                entry.children = Some(filtered);
            }
        }
        final_trash.push(entry);
    }
    if final_trash.len() > TRASH_LIMIT {
        final_trash = final_trash.split_off(final_trash.len() - TRASH_LIMIT);
    }

    let mut out = cloud.as_object().cloned().unwrap_or_default();
    out.remove("at");
    out.remove("kind");
    out.insert(
        "version".to_string(),
        Value::from(shared_list_version(&merged_tasks, &final_trash)),
    );
    if let Some(nv) = name {
        out.insert("name".to_string(), nv);
    }
    out.insert("tasks".to_string(), serde_json::to_value(&merged_tasks).unwrap());
    out.insert("trash".to_string(), serde_json::to_value(&final_trash).unwrap());
    if let Some(at) = at_map {
        if !at.is_empty() {
            out.insert("at".to_string(), Value::Object(at));
        }
    }

    // Shed oldest 25% trash while over byte limit
    loop {
        let candidate = Value::Object(out.clone());
        if shared_list_fits(&candidate) || final_trash.is_empty() {
            break;
        }
        let drop_n = final_trash.len().div_ceil(4);
        final_trash.drain(0..drop_n);
        out.insert("trash".to_string(), serde_json::to_value(&final_trash).unwrap());
    }
    // The version says what is written: shedding the only trashed note leaves a list of tasks.
    out.insert(
        "version".to_string(),
        Value::from(shared_list_version(&merged_tasks, &final_trash)),
    );

    let final_val = Value::Object(out);
    if !shared_list_fits(&final_val) {
        let edited_existing = dev_list.iter().any(|item| {
            let before = base_tasks.get(&item.id);
            let theirs = cloud_map.get(&item.id);
            if before.is_none() && theirs.is_none() {
                return false;
            }
            let changed_locally = match before {
                Some(b) => items_edited(item, b),
                None => true,
            };
            changed_locally && theirs.is_none_or(|t| items_edited(item, t))
        });
        let edited_meta = final_val.get("name") != cloud_name;
        let overflow: Vec<Item> = dev_list
            .into_iter()
            .filter(|t| !base_tasks.contains_key(&t.id) && !cloud_map.contains_key(&t.id))
            .collect();
        if overflow.is_empty() || edited_existing || edited_meta {
            return MergedSharedList {
                content: None,
                clashes: Vec::new(),
                overflow: Vec::new(),
            };
        }
        return MergedSharedList {
            content: Some(cloud.clone()),
            clashes: Vec::new(),
            overflow,
        };
    }

    let final_name = final_val.get("name").and_then(|v| v.as_str()).unwrap_or("");
    if !validate_list_standalone(final_name, &merged_tasks, &final_trash) {
        return MergedSharedList {
            content: None,
            clashes: Vec::new(),
            overflow: Vec::new(),
        };
    }

    let held: HashSet<String> = final_trash.iter().map(&trash_id).collect();
    let asked: Vec<SharedListClash> = clashes
        .into_iter()
        .filter(|c| held.contains(&c.entry))
        .map(|c| SharedListClash {
            id: c.id,
            field: c.field,
            kept: c.kept.to_string(),
            mine: c.mine,
            theirs: c.theirs,
            entry: c.entry,
        })
        .collect();

    MergedSharedList {
        content: Some(final_val),
        clashes: asked,
        overflow: Vec::new(),
    }
}

fn is_category_list_key(s: &str) -> bool {
    s.len() == 43
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn read_category_keys(value: Option<&Value>) -> serde_json::Map<String, Value> {
    let Some(obj) = value.and_then(|v| v.as_object()) else {
        return serde_json::Map::new();
    };
    let mut epochs: Vec<(u64, &str, &str)> = obj
        .iter()
        .filter_map(|(k, v)| {
            if k.is_empty() || k.len() > 10 || k.starts_with('0') || !k.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            let n = k.parse::<u64>().ok()?;
            let s = v.as_str()?;
            if !is_category_list_key(s) {
                return None;
            }
            Some((n, k.as_str(), s))
        })
        .collect();
    epochs.sort_by_key(|a| std::cmp::Reverse(a.0));
    epochs.truncate(3);
    let mut out = serde_json::Map::new();
    for (_, k, v) in epochs {
        out.insert(k.to_string(), Value::String(v.to_string()));
    }
    out
}

fn read_category_time(value: Option<&Value>) -> Value {
    match value {
        Some(Value::Number(n)) if n.as_f64().is_some_and(|f| f.is_finite() && f >= 0.0) => {
            Value::Number(n.clone())
        }
        _ => Value::Number(0.into()),
    }
}

fn read_category_entries(value: Option<&Value>, limit: usize, seen: &mut HashSet<String>) -> Vec<Value> {
    let Some(arr) = value.and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut entries = Vec::new();
    for entry in arr {
        let Some(obj) = entry.as_object() else {
            continue;
        };
        let Some(id) = obj.get("id").and_then(|v| v.as_str()) else {
            continue;
        };
        if !is_uuid_lower(id) || !seen.insert(id.to_string()) {
            continue;
        }
        let mut out = serde_json::Map::new();
        out.insert("id".to_string(), Value::String(id.to_string()));
        out.insert("at".to_string(), read_category_time(obj.get("at")));
        out.insert("keys".to_string(), Value::Object(read_category_keys(obj.get("keys"))));
        entries.push(Value::Object(out));
        if entries.len() >= limit {
            break;
        }
    }
    entries
}

pub fn read_shared_category(raw: &Value) -> CoreResult<Value> {
    let Some(obj) = raw.as_object() else {
        return Err(CoreError::InvalidSharedList);
    };
    if let Some(ver) = obj.get("version").and_then(|v| v.as_u64()) {
        if ver > SHARED_CATEGORY_VERSION {
            return Err(CoreError::InvalidInput(
                "This shared category was saved by a newer Noticas.".to_string(),
            ));
        }
    }
    let name = obj
        .get("name")
        .and_then(|v| v.as_str())
        .filter(|s| !js_trim(s).is_empty())
        .map(|s| truncate_utf16(s, 400))
        .unwrap_or_else(|| "Shared category".to_string());
    let icon = obj
        .get("icon")
        .and_then(|v| v.as_str())
        .filter(|s| utf16_len(s) <= 64)
        .map(|s| Value::String(s.to_string()))
        .unwrap_or(Value::Null);
    let at_obj = obj.get("at").and_then(|v| v.as_object());
    let mut at = serde_json::Map::new();
    at.insert("name".to_string(), read_category_time(at_obj.and_then(|a| a.get("name"))));
    at.insert("icon".to_string(), read_category_time(at_obj.and_then(|a| a.get("icon"))));
    let mut seen = HashSet::new();
    let lists = read_category_entries(obj.get("lists"), 30, &mut seen);
    let deleted = read_category_entries(obj.get("deleted"), 30, &mut seen);
    let mut out = serde_json::Map::new();
    out.insert("version".to_string(), Value::Number(SHARED_CATEGORY_VERSION.into()));
    out.insert("name".to_string(), Value::String(name));
    out.insert("icon".to_string(), icon);
    out.insert("at".to_string(), Value::Object(at));
    out.insert("lists".to_string(), Value::Array(lists));
    out.insert("deleted".to_string(), Value::Array(deleted));
    Ok(Value::Object(out))
}

#[cfg(test)]
mod overflow_tests {
    use super::*;
    use serde_json::json;

    fn make_item(id: &str, details: &str) -> Value {
        json!({ "id": id, "title": id, "details": details, "done": false })
    }

    #[test]
    fn overflow_with_edited_existing_items_returns_none_content() {
        let now = 1_800_000_000_000i64;
        let big = "x".repeat(9_000);
        let base_tasks: Vec<Value> = (0..20).map(|i| make_item(&format!("a{i}"), &big)).collect();
        let base = json!({ "version": 1, "name": "Groceries", "tasks": base_tasks, "trash": [] });

        let mut cloud_tasks = base_tasks.clone();
        for i in 0..23 {
            cloud_tasks.push(make_item(&format!("c{i}"), &big));
        }
        let cloud_list: List = serde_json::from_value(json!({ "id": "l", "name": "Groceries", "tasks": cloud_tasks })).unwrap();
        let cloud = stamp_shared_list(Some(&base), &cloud_list, &[], now + 5);

        // Device only edits existing items (growing details past 384 KiB).
        let big_edit = "e".repeat(10_000);
        let mut dev_tasks = base_tasks.clone();
        for (i, slot) in dev_tasks.iter_mut().take(10).enumerate() {
            *slot = make_item(&format!("a{i}"), &big_edit);
        }
        let dev_list: List = serde_json::from_value(json!({ "id": "l", "name": "Groceries", "tasks": dev_tasks })).unwrap();
        let device = stamp_shared_list(Some(&base), &dev_list, &[], now + 6);

        let merged = merge_shared_list(Some(&base), &device, &cloud, now + 10);
        assert!(merged.content.is_none(), "existing-item edits overflowing must return content: None");
        assert!(merged.overflow.is_empty());

        // Crowded 500-item list: editing an existing item + adding a new item returns content: None.
        let crowded_tasks: Vec<Value> = (0..499).map(|i| make_item(&format!("t{i}"), "")).collect();
        let crowded = json!({ "version": 1, "name": "Groceries", "tasks": crowded_tasks, "trash": [] });
        let mut c1_tasks = crowded_tasks.clone();
        c1_tasks.push(make_item("theirs", ""));
        let c1_list: List = serde_json::from_value(json!({ "id": "l", "name": "Groceries", "tasks": c1_tasks })).unwrap();
        let cloud_one = stamp_shared_list(Some(&crowded), &c1_list, &[], now + 5);

        let mut d1_tasks = crowded_tasks.clone();
        d1_tasks[0] = json!({ "id": "t0", "title": "Edited!", "details": "", "done": false });
        d1_tasks.push(make_item("mine", ""));
        let d1_list: List = serde_json::from_value(json!({ "id": "l", "name": "Groceries", "tasks": d1_tasks })).unwrap();
        let dev_edited = stamp_shared_list(Some(&crowded), &d1_list, &[], now + 6);

        let merged2 = merge_shared_list(Some(&crowded), &dev_edited, &cloud_one, now + 10);
        assert!(merged2.content.is_none());
        assert!(merged2.overflow.is_empty());

        // Purely newly added items without existing edits still return content: Some(cloud) + overflow.
        let mut d2_tasks = crowded_tasks;
        d2_tasks.push(make_item("only-added", ""));
        let d2_list: List = serde_json::from_value(json!({ "id": "l", "name": "Groceries", "tasks": d2_tasks })).unwrap();
        let dev_added_only = stamp_shared_list(Some(&crowded), &d2_list, &[], now + 6);
        let merged3 = merge_shared_list(Some(&crowded), &dev_added_only, &cloud_one, now + 10);
        assert_eq!(merged3.content.as_ref(), Some(&cloud_one));
        assert_eq!(merged3.overflow.len(), 1);
        assert_eq!(merged3.overflow[0].id, "only-added");
    }

    #[test]
    fn shedding_the_only_trashed_note_leaves_version_one() {
        let now = 1_800_000_000_000i64;
        let big = "x".repeat(9_000);
        let tasks: Vec<Value> = (0..40).map(|i| make_item(&format!("a{i}"), &big)).collect();
        let note = json!({ "id": "n1", "kind": "note", "title": "", "details": "y".repeat(40_000), "done": false });
        let content = json!({
            "version": 2, "name": "Groceries", "tasks": tasks,
            "trash": [{ "kind": "task", "entity": note, "deleted": now - 1_000 }],
        });
        assert!(!shared_list_fits(&content));
        let merged = merge_shared_list(Some(&content), &content, &content, now);
        let out = merged.content.expect("fits once the trash is shed");
        assert_eq!(out["trash"].as_array().map(|a| a.len()), Some(0));
        assert_eq!(out["version"], json!(1));
    }

    #[test]
    fn stamp_shared_list_strips_board_metadata_and_reminders_from_trash() {
        let now = 1_800_000_000_000i64;
        let sid = "11111111-1111-4111-8111-111111111111";
        let prev = json!({
            "version": 1,
            "name": "Groceries",
            "tasks": [{ "id": "t1", "title": "Milk", "details": "", "done": false, "at": { "_": now } }],
            "trash": [{
                "kind": "task",
                "entity": { "id": "d1", "title": "Deleted", "details": "", "done": false },
                "index": 0,
                "deleted": now
            }]
        });
        let board_list = List {
            id: "board-list".to_string(),
            name: "Groceries".to_string(),
            sort_order: None,
            tasks: vec![Item {
                id: "t1".to_string(),
                title: "Milk".to_string(),
                details: String::new(),
                done: false,
                created: None,
                edited: None,
                completed_order: None,
                parent_id: None,
                reminder: Some(serde_json::from_value(json!({ "date": "2031-05-06" })).unwrap()),
                images: None,
                at: None,
                ..Default::default()
            }],
            shared_id: Some(sid.to_string()),
            shared: None,
            reminders: None,
            sharing: None,
            unavailable: None,
            ..Default::default()
        };
        let board_trash = vec![TrashEntry {
            kind: "task".to_string(),
            entity: json!({
                "id": "d1",
                "title": "Deleted",
                "details": "",
                "done": false,
                "reminder": { "date": "2031-05-07" }
            }),
            index: 0,
            category_id: Some("cat-1".to_string()),
            list_id: Some("board-list".to_string()),
            children: Some(vec![Item {
                id: "c1".to_string(),
                title: "Sub".to_string(),
                details: String::new(),
                done: false,
                created: None,
                edited: None,
                completed_order: None,
                parent_id: Some("d1".to_string()),
                reminder: Some(serde_json::from_value(json!({ "date": "2031-05-08" })).unwrap()),
                images: None,
                at: None,
                ..Default::default()
            }]),
            deleted: Some(now),
            shared: Some(sid.to_string()),
            replaced: None,
            ..Default::default()
        }];
        let stamped = stamp_shared_list(Some(&prev), &board_list, &board_trash, now + 10);
        let trash_entry = &stamped["trash"][0];
        assert!(trash_entry.get("categoryId").is_none());
        assert!(trash_entry.get("listId").is_none());
        assert!(trash_entry.get("shared").is_none());
        assert!(trash_entry["entity"].get("reminder").is_none());
        assert!(trash_entry["children"][0].get("reminder").is_none());

        // When trash matches previous (without children), stamped equals prev cleanly
        let clean_board_trash = vec![TrashEntry {
            kind: "task".to_string(),
            entity: json!({ "id": "d1", "title": "Deleted", "details": "", "done": false }),
            index: 0,
            category_id: Some("cat-1".to_string()),
            list_id: Some("board-list".to_string()),
            children: None,
            deleted: Some(now),
            shared: Some(sid.to_string()),
            replaced: None,
            ..Default::default()
        }];
        let stamped_same = stamp_shared_list(Some(&prev), &board_list, &clean_board_trash, now + 10);
        assert_eq!(stamped_same, prev);
    }

    #[test]
    fn merge_shared_list_unions_concurrent_images() {
        let now = 1_800_000_000_000i64;
        let img = |id: &str| {
            json!({
                "id": id,
                "key": "k".repeat(43),
                "width": 100,
                "height": 100
            })
        };
        let i0 = img("00000000-0000-4000-8000-000000000000");
        let i1 = img("00000000-0000-4000-8000-000000000001");
        let i2 = img("00000000-0000-4000-8000-000000000002");

        let base = json!({
            "version": 1,
            "name": "Groceries",
            "tasks": [{ "id": "milk", "title": "milk", "details": "", "done": false, "images": [i0], "at": { "_": now } }],
            "trash": []
        });
        let device_add = json!({
            "version": 1,
            "name": "Groceries",
            "tasks": [{ "id": "milk", "title": "milk", "details": "", "done": false, "images": [i0, i1], "at": { "_": now, "images": now + 10 } }],
            "trash": []
        });
        let cloud_add = json!({
            "version": 1,
            "name": "Groceries",
            "tasks": [{ "id": "milk", "title": "milk", "details": "", "done": false, "images": [i0, i2], "at": { "_": now, "images": now + 20 } }],
            "trash": []
        });
        let m1 = merge_shared_list(Some(&base), &device_add, &cloud_add, now + 30);
        let m2 = merge_shared_list(Some(&base), &cloud_add, &device_add, now + 30);
        let imgs1: Vec<String> = m1.content.as_ref().unwrap()["tasks"][0]["images"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| x["id"].as_str().unwrap().to_string())
            .collect();
        let imgs2: Vec<String> = m2.content.as_ref().unwrap()["tasks"][0]["images"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| x["id"].as_str().unwrap().to_string())
            .collect();
        assert_eq!(imgs1, vec![
            "00000000-0000-4000-8000-000000000000",
            "00000000-0000-4000-8000-000000000002",
            "00000000-0000-4000-8000-000000000001",
        ]);
        assert_eq!(imgs1, imgs2);

        // One deletes base photo while the other adds a new photo
        let device_del = json!({
            "version": 1,
            "name": "Groceries",
            "tasks": [{ "id": "milk", "title": "milk", "details": "", "done": false, "at": { "_": now, "images": now + 10 } }],
            "trash": []
        });
        let m3 = merge_shared_list(Some(&base), &device_del, &cloud_add, now + 30);
        let imgs3 = m3.content.as_ref().unwrap()["tasks"][0]["images"].as_array().unwrap();
        assert_eq!(imgs3.len(), 1);
        assert_eq!(imgs3[0]["id"], "00000000-0000-4000-8000-000000000002");

        // Cap at MAX_IMAGES_PER_ITEM
        let empty_base = json!({
            "version": 1, "name": "Groceries",
            "tasks": [{ "id": "milk", "title": "milk", "details": "", "done": false, "at": { "_": now } }],
            "trash": []
        });
        let make_imgs = |prefix: u8| -> Vec<Value> {
            (0..6).map(|n| img(&format!("{prefix}0000000-0000-4000-8000-00000000000{n}"))).collect()
        };
        let dev_many = json!({
            "version": 1, "name": "Groceries",
            "tasks": [{ "id": "milk", "title": "milk", "details": "", "done": false, "images": make_imgs(1), "at": { "_": now, "images": now + 10 } }],
            "trash": []
        });
        let cloud_many = json!({
            "version": 1, "name": "Groceries",
            "tasks": [{ "id": "milk", "title": "milk", "details": "", "done": false, "images": make_imgs(2), "at": { "_": now, "images": now + 20 } }],
            "trash": []
        });
        let capped = merge_shared_list(Some(&empty_base), &dev_many, &cloud_many, now + 30);
        assert_eq!(capped.content.as_ref().unwrap()["tasks"][0]["images"].as_array().unwrap().len(), MAX_IMAGES_PER_ITEM);
    }
}
