use super::index::{display_name, Record, WorkspaceIndex};
use super::{MergeChoice, MergeIssue};
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};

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

pub(super) fn merge_order<F>(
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

pub(super) fn validate_and_group_hierarchy(
    record_keys_order: &[String],
    records: &HashMap<String, Record>,
) -> Option<HashMap<Option<String>, Vec<String>>> {
    let mut groups: HashMap<Option<String>, Vec<String>> = HashMap::new();
    groups.insert(None, Vec::new());
    for id in record_keys_order {
        let rec = records.get(id)?;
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
            return None;
        }
        groups.entry(rec.parent.clone()).or_default().push(id.clone());
    }
    Some(groups)
}

#[allow(clippy::too_many_arguments)]
pub(super) fn build_children(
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
            .map(|v| {
                v.iter()
                    .filter(|id| included.contains(id.as_str()))
                    .cloned()
                    .collect()
            })
            .unwrap_or_default()
    };
    let o0 = filter_order(original);
    let o1 = filter_order(local);
    let o2 = filter_order(remote);
    let label = match &parent {
        None => "Categories".to_string(),
        Some(pid) => records
            .get(pid)
            .map(|r| display_name(&Value::Object(r.fields.clone())))
            .unwrap_or_default(),
    };
    let describe = |order: &[String]| -> String {
        order
            .iter()
            .filter_map(|id| records.get(id))
            .map(|r| display_name(&Value::Object(r.fields.clone())))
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
        .filter_map(|id| {
            let rec = records.get(&id)?;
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
            Some(Value::Object(obj))
        })
        .collect()
}
