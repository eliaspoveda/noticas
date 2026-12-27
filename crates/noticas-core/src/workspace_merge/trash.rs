use super::index::{display_name, json_same, Record, Side, WorkspaceIndex};
use super::order::merge_order;
use super::{choose_issue, MergeChoice, MergeIssue};
use crate::model::{trash_expired, TrashEntry, Workspace, TRASH_LIMIT};
use std::collections::{HashMap, HashSet};

pub(super) fn make_trash_map(
    ws: &Workspace,
    now_ms: i64,
) -> (Vec<String>, HashMap<String, TrashEntry>) {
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
                if l.get("tasks")
                    .and_then(|v| v.as_array())
                    .is_some_and(|tasks| {
                        tasks
                            .iter()
                            .any(|t| t.get("id").and_then(|x| x.as_str()) == Some(id))
                    })
                {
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

pub(super) struct MergedTrash {
    pub trash_map: HashMap<String, TrashEntry>,
    pub trash_order: Vec<String>,
}

#[allow(clippy::too_many_arguments)]
pub(super) fn merge_trash_entries(
    base_trash_order: &[String],
    base_trash: &HashMap<String, TrashEntry>,
    dev_trash_order: &[String],
    dev_trash: &HashMap<String, TrashEntry>,
    cloud_trash_order: &[String],
    cloud_trash: &HashMap<String, TrashEntry>,
    original: &WorkspaceIndex,
    records: &HashMap<String, Record>,
    overrides: &HashMap<String, Side>,
    choices: &HashMap<String, MergeChoice>,
    issues: &mut Vec<MergeIssue>,
) -> MergedTrash {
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
        let Some(any_entry) = current.or(latest).or(previous) else {
            continue;
        };
        let title = display_name(&any_entry.entity);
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
            if json_same(c_val.as_ref(), l_val.as_ref())
                || json_same(l_val.as_ref(), p_val.as_ref())
            {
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
                    choices,
                    MergeIssue {
                        id: format!("trash:{id}"),
                        title,
                        field: "Undo history".to_string(),
                        device: describe_trash(current),
                        cloud: describe_trash(latest),
                    },
                    issues,
                ) {
                    MergeChoice::Cloud => latest.cloned(),
                    _ => current.cloned(),
                }
            }
        };
        if let Some(e) = entry {
            trash_keys_order.push(id.clone());
            trash_map.insert(id.clone(), prune_restored_children(&e, records));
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
            .find(|k| {
                trash_map
                    .get(k.as_str())
                    .is_some_and(|e| holder_of(e, &nid).as_str() != before_parent.unwrap_or(""))
            })
            .unwrap_or(&keys[0])
            .clone();
        for k in &keys {
            if k != &keep {
                if let Some(existing) = trash_map.get(k) {
                    let updated = without_nested(existing, &nid);
                    trash_map.insert(k.clone(), updated);
                }
            }
        }
    }
    let all_nested: HashSet<String> = trash_map.values().flat_map(nested_ids).collect();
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
            device: t1
                .iter()
                .filter_map(|id| trash_map.get(id))
                .map(|e| display_name(&e.entity))
                .collect::<Vec<_>>()
                .join("\n"),
            cloud: t2
                .iter()
                .filter_map(|id| trash_map.get(id))
                .map(|e| display_name(&e.entity))
                .collect::<Vec<_>>()
                .join("\n"),
        };
        if let Some(c) = choices.get(&issue.id) {
            c.clone()
        } else {
            issues.push(issue);
            MergeChoice::Device
        }
    });

    MergedTrash {
        trash_map,
        trash_order,
    }
}

pub(super) fn finalize_undo_entries(
    merged_trash: &MergedTrash,
    records: &HashMap<String, Record>,
) -> Vec<TrashEntry> {
    let start_idx = merged_trash.trash_order.len().saturating_sub(TRASH_LIMIT);
    merged_trash.trash_order[start_idx..]
        .iter()
        .filter_map(|id| {
            let mut entry = merged_trash.trash_map.get(id)?.clone();
            if entry.kind == "task" {
                if let Some(ref lid) = entry.list_id {
                    let cat_id = records
                        .get(lid)
                        .and_then(|r| r.parent.clone())
                        .or_else(|| {
                            merged_trash
                                .trash_map
                                .get(lid)
                                .and_then(|e| e.category_id.clone())
                        });
                    if let Some(cid) = cat_id {
                        entry.category_id = Some(cid);
                    }
                }
            }
            Some(entry)
        })
        .collect()
}

pub(super) fn position_undo_entries(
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
        let side =
            (device_trash.contains_key(eid) as u8) + 2 * (cloud_trash.contains_key(eid) as u8);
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
            let Some(eid) = entry
                .entity
                .get("id")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
            else {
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
            let before = pos.and_then(|p| {
                previous[..p]
                    .iter()
                    .rev()
                    .find(|id| current_set.contains(*id))
            });
            let index = if let Some(n) = next {
                current.iter().position(|x| x == n).unwrap_or(entry.index)
            } else if let Some(b) = before {
                current
                    .iter()
                    .position(|x| x == b)
                    .map(|i| i + 1)
                    .unwrap_or(entry.index)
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
