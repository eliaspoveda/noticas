use super::index::{display_name, is_pointer, json_same, Record, Side, WorkspaceIndex};
use super::{choose_issue, MergeChoice, MergeIssue};
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};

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
    if v.and_then(|x| x.as_str()) == Some("note") {
        "Note"
    } else {
        "Task"
    }
    .to_string()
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

fn merge_stamp(
    previous: Option<&Value>,
    current: Option<&Value>,
    latest: Option<&Value>,
) -> Option<Value> {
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

pub(super) fn settle(
    previous: Option<&Value>,
    current: Option<&Value>,
    latest: Option<&Value>,
) -> Option<Value> {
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

fn merge_pins(
    previous: Option<&Value>,
    current: Option<&Value>,
    latest: Option<&Value>,
) -> Option<Value> {
    let (Some(cur_obj), Some(lat_obj)) = (
        current.and_then(|v| v.as_object()),
        latest.and_then(|v| v.as_object()),
    ) else {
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
        pins.insert(
            "members".to_string(),
            Value::Array(settled.into_values().collect()),
        );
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

fn merge_own_reminders(
    previous: Option<&Value>,
    current: Option<&Value>,
    latest: Option<&Value>,
) -> Option<Value> {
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

fn field_order_rank(field: &str) -> Option<usize> {
    match field {
        "name" => Some(0),
        "icon" => Some(1),
        "sortOrder" => Some(2),
        "archivedAt" => Some(3),
        "kind" => Some(4),
        "title" => Some(5),
        "details" => Some(6),
        "done" => Some(7),
        "completedOrder" => Some(8),
        "parentId" => Some(9),
        "reminder" => Some(10),
        "images" => Some(11),
        "created" => Some(12),
        "edited" => Some(13),
        "sharedId" => Some(14),
        "shared" => Some(15),
        "reminders" => Some(16),
        "sharedCategoryId" => Some(17),
        "sharedCategory" => Some(18),
        "sharing" => Some(19),
        "unavailable" => Some(20),
        _ => None,
    }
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

#[allow(clippy::too_many_arguments)]
pub(super) fn merge_records(
    ids: &[String],
    original: &WorkspaceIndex,
    local: &WorkspaceIndex,
    remote: &WorkspaceIndex,
    overrides: &HashMap<String, Side>,
    moved_out: &HashMap<String, Record>,
    next_copies: &HashMap<String, String>,
    duplicates: &HashSet<String>,
    choices: &HashMap<String, MergeChoice>,
    issues: &mut Vec<MergeIssue>,
) -> Option<(HashMap<String, Record>, Vec<String>)> {
    let mut records: HashMap<String, Record> = HashMap::new();
    let mut record_keys_order: Vec<String> = Vec::new();

    for id in ids {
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
                return None;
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
                        choices,
                        MergeIssue {
                            id: format!("parent:{id}"),
                            title: title.clone(),
                            field: "Location".to_string(),
                            device: parent_label(&fd.parent),
                            cloud: parent_label(&fc.parent),
                        },
                        issues,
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
            fkeys.sort_by(|a, b| match (field_order_rank(a), field_order_rank(b)) {
                (Some(ra), Some(rb)) => ra.cmp(&rb),
                (Some(_), None) => std::cmp::Ordering::Less,
                (None, Some(_)) => std::cmp::Ordering::Greater,
                (None, None) => crate::shared_list::cmp_utf16(a, b),
            });
            let pointer = is_pointer(fd) || is_pointer(fc);
            let mut fields = Map::new();
            for field in fkeys {
                let prev = before.and_then(|b| b.fields.get(&field));
                let curr = fd.fields.get(&field);
                let lat = fc.fields.get(&field);
                // When a category was archived merges like a note's times: the later stands, and nobody is asked.
                let merged_val = if field == "created"
                    || field == "edited"
                    || field == "completedOrder"
                    || field == "archivedAt"
                {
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
                            choices,
                            MergeIssue {
                                id: format!("field:{id}:reminder"),
                                title: title.clone(),
                                field: "Reminder".to_string(),
                                device: describe_reminder(c_wn.as_ref()),
                                cloud: describe_reminder(l_wn.as_ref()),
                            },
                            issues,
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
                        choices,
                        MergeIssue {
                            id: format!("field:{id}:{field}"),
                            title: title.clone(),
                            field: fname.clone(),
                            device: dev_disp,
                            cloud: cloud_disp,
                        },
                        issues,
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

    Some((records, record_keys_order))
}
