use crate::model::Workspace;
use crate::unicode_tables::js_trim;
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Side {
    Local,
    Remote,
}

#[derive(Debug, Clone)]
pub(super) struct Record {
    pub item: Value,
    pub fields: Map<String, Value>,
    pub parent: Option<String>,
    pub kind: String, // "category" | "list" | "task"
}

pub(super) struct WorkspaceIndex {
    pub records: HashMap<String, Record>,
    pub record_order: Vec<String>,
    pub orders: HashMap<Option<String>, Vec<String>>,
}

pub(super) fn json_same(a: Option<&Value>, b: Option<&Value>) -> bool {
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

pub(super) fn display_name(obj: &Value) -> String {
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

pub(super) fn is_pointer(rec: &Record) -> bool {
    (rec.kind == "list" && rec.fields.contains_key("sharedId"))
        || (rec.kind == "category" && rec.fields.contains_key("sharedCategoryId"))
}

pub(super) fn index_workspace(workspace: &Workspace) -> WorkspaceIndex {
    let mut records = HashMap::new();
    let mut record_order = Vec::new();
    let mut orders = HashMap::new();
    let ws_val = serde_json::to_value(workspace).unwrap_or(Value::Null);
    if let Some(cats) = ws_val.get("categories").and_then(|v| v.as_array()) {
        visit_items(
            cats,
            None,
            "category",
            Some("lists"),
            &mut records,
            &mut record_order,
            &mut orders,
        );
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
        let Some(obj) = item.as_object() else {
            continue;
        };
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
                visit_items(
                    lists,
                    Some(id.clone()),
                    "list",
                    Some("tasks"),
                    records,
                    record_order,
                    orders,
                );
            }
        } else if kind == "list" {
            if let Some(tasks) = obj.get("tasks").and_then(|v| v.as_array()) {
                visit_items(tasks, Some(id.clone()), "task", None, records, record_order, orders);
            }
        }
    }
}

pub(super) fn collect_record_ids(
    original: &WorkspaceIndex,
    local: &WorkspaceIndex,
    remote: &WorkspaceIndex,
) -> Vec<String> {
    let mut ids = Vec::new();
    let mut seen = HashSet::new();
    for id in original
        .record_order
        .iter()
        .chain(local.record_order.iter())
        .chain(remote.record_order.iter())
    {
        if seen.insert(id.clone()) {
            ids.push(id.clone());
        }
    }
    ids
}

pub(super) fn inside(index: &WorkspaceIndex, id: &str, root: &str) -> bool {
    let mut cur = index.records.get(id).and_then(|r| r.parent.as_deref());
    while let Some(p) = cur {
        if p == root {
            return true;
        }
        cur = index.records.get(p).and_then(|r| r.parent.as_deref());
    }
    false
}

pub(super) fn unchanged(before: &WorkspaceIndex, after: &WorkspaceIndex, id: &str) -> bool {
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
    let positions: HashMap<&str, usize> =
        current.iter().enumerate().map(|(i, s)| (s.as_str(), i)).collect();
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
