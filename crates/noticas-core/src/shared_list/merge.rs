use super::{
    item_to_field_map, json_newer, shared_list_fits, shared_list_version, time_of_field,
    to_radix36, validate_list_standalone,
};
use crate::model::{fit_items, slice_utf16, trash_expired, Item, TrashEntry, MAX_IMAGES_PER_ITEM, TRASH_LIMIT};
use crate::unicode_tables::js_trim;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};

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
    let dev_map: HashMap<String, Item> =
        dev_list.iter().cloned().map(|i| (i.id.clone(), i)).collect();
    let cloud_map: HashMap<String, Item> =
        cloud_list.iter().cloned().map(|i| (i.id.clone(), i)).collect();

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

    let trashed_children = |content: &Value| -> HashMap<String, Item> {
        let mut map = HashMap::new();
        for entry in extract_trash(content) {
            for child in entry.children.unwrap_or_default() {
                map.insert(child.id.clone(), child);
            }
        }
        map
    };
    let local_trashed_children = trashed_children(device);
    let remote_trashed_children = trashed_children(cloud);

    for id in &all_ids {
        let before = base_tasks.get(id);
        let mine = dev_map.get(id);
        let theirs = cloud_map.get(id);
        let (eff_mine, eff_theirs) = match (mine, theirs) {
            (Some(m), None) => {
                let keep = before.is_none() || before.is_some_and(|b| items_edited(m, b));
                let rt = if keep {
                    remote_trashed_children
                        .get(id)
                        .filter(|t| before.is_some_and(|b| items_edited(t, b)))
                } else {
                    None
                };
                (Some(m), rt)
            }
            (None, Some(t)) => {
                let keep = before.is_none() || before.is_some_and(|b| items_edited(t, b));
                let lt = if keep {
                    local_trashed_children
                        .get(id)
                        .filter(|m| before.is_some_and(|b| items_edited(m, b)))
                } else {
                    None
                };
                (lt, Some(t))
            }
            other => other,
        };
        match (eff_mine, eff_theirs) {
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

    // If a parent task survived an edit-vs-delete conflict, keep its subtasks from the surviving side
    // unless they were deleted individually (as their own trash entry) on the other side.
    let dev_trash_top_ids: HashSet<String> = extract_trash(device)
        .iter()
        .filter_map(|e| e.entity.get("id").and_then(|v| v.as_str()).map(String::from))
        .collect();
    let cloud_trash_top_ids: HashSet<String> = extract_trash(cloud)
        .iter()
        .filter_map(|e| e.entity.get("id").and_then(|v| v.as_str()).map(String::from))
        .collect();
    let rescued: Vec<(String, Item)> = all_ids
        .iter()
        .filter(|id| !merged_map.contains_key(id.as_str()) && base_tasks.contains_key(id.as_str()))
        .filter_map(|id| match (dev_map.get(id), cloud_map.get(id)) {
            (Some(m), None) => {
                let pid = m.parent_id.as_deref()?;
                if merged_map.contains_key(pid)
                    && !cloud_map.contains_key(pid)
                    && !cloud_trash_top_ids.contains(id)
                {
                    Some((id.clone(), (*m).clone()))
                } else {
                    None
                }
            }
            (None, Some(t)) => {
                let pid = t.parent_id.as_deref()?;
                if merged_map.contains_key(pid)
                    && !dev_map.contains_key(pid)
                    && !dev_trash_top_ids.contains(id)
                {
                    Some((id.clone(), (*t).clone()))
                } else {
                    None
                }
            }
            _ => None,
        })
        .collect();
    for (id, item) in rescued {
        merged_map.insert(id, item);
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

    let get_at = |v: &Value, f: &str| {
        v.get("at")
            .and_then(|a| a.get(f))
            .and_then(|x| x.as_i64())
            .unwrap_or(0)
    };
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
        let prefix = slice_utf16(&clash.id, 0, 60);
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
        if eid.is_empty() || trash_expired(&entry, now_ms) {
            continue;
        }
        if seen_trash.contains(&eid) {
            if let Some(ch) = entry.children.take() {
                for child in ch {
                    if seen_trash.insert(child.id.clone()) {
                        if let Ok(ent) = serde_json::to_value(&child) {
                            final_trash.push(TrashEntry {
                                kind: "task".to_string(),
                                entity: ent,
                                index: entry.index,
                                category_id: None,
                                list_id: None,
                                children: None,
                                deleted: entry.deleted,
                                shared: None,
                                replaced: None,
                                ..Default::default()
                            });
                        }
                    }
                }
            }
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
    out.insert(
        "tasks".to_string(),
        serde_json::to_value(&merged_tasks).unwrap_or_else(|_| Value::Array(Vec::new())),
    );
    out.insert(
        "trash".to_string(),
        serde_json::to_value(&final_trash).unwrap_or_else(|_| Value::Array(Vec::new())),
    );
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
        out.insert(
            "trash".to_string(),
            serde_json::to_value(&final_trash).unwrap_or_else(|_| Value::Array(Vec::new())),
        );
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
