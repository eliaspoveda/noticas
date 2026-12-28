use super::index::{json_same, Record, Side, WorkspaceIndex};
use crate::reminders::{next_reminder, Reminder};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

pub(super) fn deduplicate_repeating_occurrences(
    ids: &[String],
    original: &WorkspaceIndex,
    local: &WorkspaceIndex,
    remote: &WorkspaceIndex,
    overrides: &HashMap<String, Side>,
    moved_out: &HashMap<String, Record>,
) -> (HashMap<String, String>, HashSet<String>) {
    let mut next_copies: HashMap<String, String> = HashMap::new();
    let mut duplicates: HashSet<String> = HashSet::new();
    for id in ids {
        let (Some(from_dev), Some(from_cloud)) = (local.records.get(id), remote.records.get(id))
        else {
            continue;
        };
        let mine = from_dev
            .fields
            .get("reminder")
            .and_then(|r| r.get("next"))
            .and_then(|v| v.as_str());
        let theirs = from_cloud
            .fields
            .get("reminder")
            .and_then(|r| r.get("next"))
            .and_then(|v| v.as_str());
        let (Some(mine), Some(theirs)) = (mine, theirs) else {
            continue;
        };
        if mine == theirs || overrides.contains_key(id) || moved_out.contains_key(id) {
            continue;
        }
        let matches_spawned_reminder =
            |task_rem_val: Option<&Value>,
             copy_rem_val: Option<&Value>,
             other_rem_val: Option<&Value>|
             -> bool {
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
        let cloud_copy_rem = remote
            .records
            .get(theirs)
            .and_then(|r| r.fields.get("reminder"));
        let Some((dev_ids, dev_untouched)) = copy_of(local, from_dev, mine, cloud_copy_rem) else {
            continue;
        };
        let Some((cloud_ids, cloud_untouched)) = copy_of(remote, from_cloud, theirs, dev_copy_rem)
        else {
            continue;
        };
        if local.records.contains_key(theirs) || remote.records.contains_key(mine) {
            continue;
        }
        let task_edited_from_base = |idx: &WorkspaceIndex, task: &Record| -> bool {
            let Some(before_task) = original.records.get(id) else {
                return false;
            };
            if task.fields.get("title") != before_task.fields.get("title")
                || task.fields.get("details") != before_task.fields.get("details")
                || !json_same(task.fields.get("images"), before_task.fields.get("images"))
            {
                return true;
            }
            let before_kids: Vec<&String> = original
                .orders
                .get(&before_task.parent)
                .map(|ord| {
                    ord.iter()
                        .filter(|c| {
                            original
                                .records
                                .get(c.as_str())
                                .and_then(|r| r.fields.get("parentId"))
                                .and_then(|v| v.as_str())
                                == Some(id.as_str())
                        })
                        .collect()
                })
                .unwrap_or_default();
            let now_kids: Vec<&String> = idx
                .orders
                .get(&task.parent)
                .map(|ord| {
                    ord.iter()
                        .filter(|c| {
                            idx.records
                                .get(c.as_str())
                                .and_then(|r| r.fields.get("parentId"))
                                .and_then(|v| v.as_str())
                                == Some(id.as_str())
                        })
                        .collect()
                })
                .unwrap_or_default();
            if before_kids.len() != now_kids.len() {
                return true;
            }
            now_kids.iter().zip(before_kids.iter()).any(|(cid, bcid)| {
                if cid != bcid {
                    return true;
                }
                match (original.records.get(cid.as_str()), idx.records.get(cid.as_str())) {
                    (Some(bc), Some(nc)) => {
                        bc.fields.get("title") != nc.fields.get("title")
                            || bc.fields.get("details") != nc.fields.get("details")
                            || !json_same(bc.fields.get("images"), nc.fields.get("images"))
                    }
                    _ => true,
                }
            })
        };
        let (drop_dev, drop_cloud) = if cloud_untouched && dev_untouched {
            let dev_edited = task_edited_from_base(local, from_dev);
            let cloud_edited = task_edited_from_base(remote, from_cloud);
            if dev_edited && cloud_edited {
                (false, false)
            } else if cloud_edited && !dev_edited {
                (true, false)
            } else {
                (false, true)
            }
        } else {
            (dev_untouched && !cloud_untouched, cloud_untouched)
        };
        if drop_dev {
            for cid in dev_ids {
                duplicates.insert(cid);
            }
            next_copies.insert(id.clone(), theirs.to_string());
        } else if drop_cloud {
            for cid in cloud_ids {
                duplicates.insert(cid);
            }
            next_copies.insert(id.clone(), mine.to_string());
        } else {
            next_copies.insert(id.clone(), mine.to_string());
        }
    }
    (next_copies, duplicates)
}
