use super::index::{
    display_name, inside, is_pointer, json_same, unchanged, Record, Side, WorkspaceIndex,
};
use super::{choose_issue, MergeChoice, MergeIssue};
use crate::model::TrashEntry;
use serde_json::Value;
use std::collections::HashMap;

pub(super) struct DeletionPhase {
    pub overrides: HashMap<String, Side>,
    pub moved_out: HashMap<String, Record>,
}

#[allow(clippy::too_many_arguments)]
pub(super) fn resolve_container_deletions(
    ids: &[String],
    original: &WorkspaceIndex,
    local: &WorkspaceIndex,
    remote: &WorkspaceIndex,
    dev_trash: &HashMap<String, TrashEntry>,
    cloud_trash: &HashMap<String, TrashEntry>,
    choices: &HashMap<String, MergeChoice>,
    issues: &mut Vec<MergeIssue>,
) -> Option<DeletionPhase> {
    let mut overrides: HashMap<String, Side> = HashMap::new();
    let mut moved_out: HashMap<String, Record> = HashMap::new();
    for id in ids {
        let Some(before) = original.records.get(id) else {
            continue;
        };
        let from_dev = local.records.get(id);
        let from_cloud = remote.records.get(id);
        if from_dev.is_some() == from_cloud.is_some()
            || overrides.contains_key(id)
            || moved_out.contains_key(id)
        {
            continue;
        }
        let (surviving_side, surviving_idx, deleted_side, deleted_idx, deleted_trash) =
            if from_dev.is_some() {
                (Side::Local, local, Side::Remote, remote, cloud_trash)
            } else {
                (Side::Remote, remote, Side::Local, local, dev_trash)
            };
        if unchanged(original, surviving_idx, id) {
            continue;
        }
        let Some(survivor) = from_dev.or(from_cloud) else {
            continue;
        };
        if is_pointer(before) && !is_pointer(survivor) {
            overrides.insert(id.clone(), surviving_side);
            continue;
        }
        if is_pointer(survivor) {
            overrides.insert(
                id.clone(),
                if is_pointer(before) {
                    deleted_side
                } else {
                    surviving_side
                },
            );
            continue;
        }

        let changed_names: Vec<String> = ids
            .iter()
            .filter_map(|affected| {
                if !inside(surviving_idx, affected, id) {
                    return None;
                }
                let b = original.records.get(affected.as_str());
                let a = surviving_idx.records.get(affected.as_str())?;
                if b.map(|x| &x.parent) != Some(&a.parent)
                    || !json_same(
                        b.map(|x| Value::Object(x.fields.clone())).as_ref(),
                        Some(&Value::Object(a.fields.clone())),
                    )
                {
                    Some(display_name(&a.item))
                } else {
                    None
                }
            })
            .collect();
        let details = if survivor.kind == "task" {
            survivor
                .item
                .get("details")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string()
        } else {
            changed_names.join("\n")
        };
        let kept = if details.is_empty() {
            format!("Keep {} and its changes", survivor.kind)
        } else {
            format!("Keep {} and its changes\n\n{details}", survivor.kind)
        };
        let removed = format!("Delete {}", survivor.kind);
        let choice = choose_issue(
            choices,
            MergeIssue {
                id: format!("delete:{id}"),
                title: display_name(&survivor.item),
                field: "Deletion".to_string(),
                device: if from_dev.is_some() {
                    kept.clone()
                } else {
                    removed.clone()
                },
                cloud: if from_cloud.is_some() { kept } else { removed },
            },
            issues,
        );
        let source_side = match choice {
            MergeChoice::Cloud => Side::Remote,
            _ => Side::Local,
        };
        for affected in ids {
            if affected != id {
                let still_inside = inside(surviving_idx, affected, id);
                if !still_inside && !inside(original, affected, id) {
                    continue;
                }
                if deleted_idx.records.contains_key(affected)
                    && (source_side == surviving_side || !still_inside)
                {
                    continue;
                }
                if source_side == deleted_side && !still_inside {
                    if let Some(moved) = surviving_idx.records.get(affected) {
                        if !deleted_trash.contains_key(affected) {
                            moved_out.insert(affected.clone(), moved.clone());
                        }
                    }
                    continue;
                }
            }
            if let Some(&prev) = overrides.get(affected) {
                if prev != source_side {
                    return None;
                }
            }
            overrides.insert(affected.clone(), source_side);
        }
    }
    Some(DeletionPhase {
        overrides,
        moved_out,
    })
}
