mod deletion;
mod fields;
mod index;
mod order;
mod repeating;
mod trash;

pub use order::place_missing;

use crate::error::CoreError;
use crate::model::{
    fit_items, fit_workspace_limits, stamp_version, validate_state, Category, Workspace,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MergeIssue {
    pub id: String,
    pub title: String,
    pub field: String,
    pub device: String,
    pub cloud: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MergeChoice {
    Device,
    Cloud,
    DetailsText(String),
}

#[derive(Debug, Clone, PartialEq)]
pub enum MergeOutcome {
    Merged(Workspace),
    Issues(Vec<MergeIssue>),
    Limit(String),
    Unmergeable,
}

pub(super) fn choose_issue(
    choices: &HashMap<String, MergeChoice>,
    issue: MergeIssue,
    issues: &mut Vec<MergeIssue>,
) -> MergeChoice {
    if let Some(c) = choices.get(&issue.id) {
        return c.clone();
    }
    issues.push(issue);
    MergeChoice::Device
}

/// Exact port of `packages/core/src/workspace-merge.js:mergeWorkspace`.
pub fn merge_workspace(
    base: &Workspace,
    device: &Workspace,
    cloud: &Workspace,
    choices: &HashMap<String, MergeChoice>,
    now_ms: i64,
) -> MergeOutcome {
    let original = index::index_workspace(base);
    let local = index::index_workspace(device);
    let remote = index::index_workspace(cloud);
    let ids = index::collect_record_ids(&original, &local, &remote);

    let (base_trash_order, base_trash) = trash::make_trash_map(base, now_ms);
    let (dev_trash_order, dev_trash) = trash::make_trash_map(device, now_ms);
    let (cloud_trash_order, cloud_trash) = trash::make_trash_map(cloud, now_ms);

    let mut issues: Vec<MergeIssue> = Vec::new();

    // Phase 1: Container Deletion vs Modification
    let Some(del) = deletion::resolve_container_deletions(
        &ids,
        &original,
        &local,
        &remote,
        &dev_trash,
        &cloud_trash,
        choices,
        &mut issues,
    ) else {
        return MergeOutcome::Unmergeable;
    };
    if !issues.is_empty() {
        return MergeOutcome::Issues(issues);
    }

    // Phase 2: Duplicate repeating task `reminder.next` deduplication
    let (next_copies, duplicates) = repeating::deduplicate_repeating_occurrences(
        &ids,
        &original,
        &local,
        &remote,
        &del.overrides,
        &del.moved_out,
    );

    // Phase 3: Record & Field Merging
    let Some((mut records, record_keys_order)) = fields::merge_records(
        &ids,
        &original,
        &local,
        &remote,
        &del.overrides,
        &del.moved_out,
        &next_copies,
        &duplicates,
        choices,
        &mut issues,
    ) else {
        return MergeOutcome::Unmergeable;
    };
    if !issues.is_empty() {
        return MergeOutcome::Issues(issues);
    }

    // A subtask added on one device while another device moved its parent follows the parent to the new list.
    for _ in 0..8 {
        let reparent_lists: Vec<(String, Option<String>)> = records
            .iter()
            .filter_map(|(id, rec)| {
                if rec.kind != "task" || original.records.contains_key(id) {
                    return None;
                }
                let pid = rec.fields.get("parentId").and_then(|v| v.as_str())?;
                let creator = if local.records.contains_key(id) {
                    &local
                } else {
                    &remote
                };
                if creator.records.get(pid).map(|r| &r.parent)
                    != creator.records.get(id).map(|r| &r.parent)
                {
                    return None;
                }
                let parent_task = records.get(pid)?;
                if parent_task.kind == "task" && parent_task.parent != rec.parent {
                    Some((id.clone(), parent_task.parent.clone()))
                } else {
                    None
                }
            })
            .collect();
        if reparent_lists.is_empty() {
            break;
        }
        for (id, new_list) in reparent_lists {
            if let Some(rec) = records.get_mut(&id) {
                rec.parent = new_list;
            }
        }
    }

    // Phase 4: Hierarchy Validation & Relative Order Topological Sort
    let Some(groups) = order::validate_and_group_hierarchy(&record_keys_order, &records) else {
        return MergeOutcome::Unmergeable;
    };
    let mut merged_orders: HashMap<Option<String>, Vec<String>> = HashMap::new();
    let categories_val = order::build_children(
        None,
        &groups,
        &records,
        &original,
        &local,
        &remote,
        choices,
        &mut issues,
        &mut merged_orders,
    );

    // Phase 5: Trash & Haptics Merging
    let merged_trash = trash::merge_trash_entries(
        &base_trash_order,
        &base_trash,
        &dev_trash_order,
        &dev_trash,
        &cloud_trash_order,
        &cloud_trash,
        &original,
        &records,
        &del.overrides,
        choices,
        &mut issues,
    );

    let haptics = if device.haptics == cloud.haptics || cloud.haptics == base.haptics {
        device.haptics
    } else if device.haptics == base.haptics {
        cloud.haptics
    } else {
        match choose_issue(
            choices,
            MergeIssue {
                id: "haptics".to_string(),
                title: "Settings".to_string(),
                field: "Haptic feedback".to_string(),
                device: device.haptics.to_string(),
                cloud: cloud.haptics.to_string(),
            },
            &mut issues,
        ) {
            MergeChoice::Cloud => cloud.haptics,
            _ => device.haptics,
        }
    };

    if !issues.is_empty() {
        return MergeOutcome::Issues(issues);
    }

    let undo_entries = trash::finalize_undo_entries(&merged_trash, &records);
    let Ok(mut categories) = serde_json::from_value::<Vec<Category>>(Value::Array(categories_val))
    else {
        return MergeOutcome::Unmergeable;
    };
    for cat in &mut categories {
        for list in &mut cat.lists {
            // Each item takes the form of its kind, whichever device turned it into a note or a task.
            fit_items(&mut list.tasks, now_ms);
        }
    }
    let selected_id = match &device.selected_id {
        Some(sid) if records.contains_key(sid) => Some(sid.clone()),
        _ => categories.first().map(|c| c.id.clone()),
    };
    let positioned_trash = trash::position_undo_entries(
        undo_entries,
        &mut merged_orders,
        &original,
        &dev_trash,
        &cloud_trash,
    );

    let mut extra = device.extra.clone();
    for (k, cv) in &cloud.extra {
        let bv = base.extra.get(k);
        let dv = device.extra.get(k);
        if dv == bv {
            extra.insert(k.clone(), cv.clone());
        }
    }
    for k in base.extra.keys() {
        if !cloud.extra.contains_key(k) && device.extra.get(k) == base.extra.get(k) {
            extra.remove(k);
        }
    }
    extra.remove("updatedAt");
    let dev_upd = device
        .extra
        .get("updatedAt")
        .and_then(|v| v.as_i64())
        .filter(|&t| t > 0);
    let cld_upd = cloud
        .extra
        .get("updatedAt")
        .and_then(|v| v.as_i64())
        .filter(|&t| t > 0);
    if let Some(latest) = dev_upd.into_iter().chain(cld_upd).max() {
        extra.insert("updatedAt".into(), Value::Number(latest.into()));
    }

    let mut workspace = Workspace {
        version: device.version,
        categories,
        selected_id,
        haptics,
        trash: positioned_trash,
        extra,
    };

    if let Err(err) = fit_workspace_limits(&mut workspace, now_ms) {
        return match err {
            CoreError::WorkspaceLimit(d) => MergeOutcome::Limit(d.message),
            _ => MergeOutcome::Unmergeable,
        };
    }
    stamp_version(&mut workspace);
    if validate_state(&workspace) {
        MergeOutcome::Merged(workspace)
    } else {
        MergeOutcome::Unmergeable
    }
}

#[cfg(test)]
mod repeat_merge_tests {
    use super::*;
    use crate::model::{sample_board, transition};
    use serde_json::json;

    #[test]
    fn merge_workspace_preserves_modified_or_moved_repeating_copies() {
        let now_ms = crate::reminders::ymd_hm_to_epoch_ms(2026, 12, 6, 10, 0);
        let repeat = json!({ "every": 1, "unit": "week" });
        let img = json!({
            "id": "22222222-2222-4222-8222-222222222222",
            "key": "k".repeat(43),
            "width": 100,
            "height": 100
        });
        let mut base = sample_board(Some("me"));
        let list0 = base.categories[0].lists[0].id.clone();
        let list1 = base.categories[0].lists[1].id.clone();
        base.categories[0].lists[0].tasks.clear();
        base = transition(
            &base,
            &json!({
                "type": "task.add", "listId": list0, "id": "draft", "title": "Draft",
                "reminder": { "date": "2026-12-01", "time": "09:00", "repeat": repeat }
            }),
            now_ms,
        )
        .unwrap();
        base = transition(
            &base,
            &json!({
                "type": "task.subtask.add", "listId": list0, "parentId": "draft", "id": "sub-0", "title": "Step"
            }),
            now_ms,
        )
        .unwrap();

        let phone = transition(
            &base,
            &json!({
                "type": "task.toggle", "id": "draft", "nextId": "next-phone", "nextSubtaskIds": ["sub-phone"]
            }),
            now_ms,
        )
        .unwrap();
        let laptop = transition(
            &base,
            &json!({
                "type": "task.toggle", "id": "draft", "nextId": "next-laptop", "nextSubtaskIds": ["sub-laptop"]
            }),
            now_ms,
        )
        .unwrap();

        // 1. Cloud copy with image survives.
        let with_img = transition(
            &laptop,
            &json!({ "type": "task.images", "id": "next-laptop", "images": [img] }),
            now_ms,
        )
        .unwrap();
        let MergeOutcome::Merged(m1) =
            merge_workspace(&base, &phone, &with_img, &HashMap::new(), now_ms)
        else {
            panic!("expected merge")
        };
        assert!(m1.categories[0].lists[0].tasks.iter().any(|t| t.id == "next-laptop"
            && t.images.as_ref().is_some_and(|v| v.len() == 1)));

        // 2. Cloud copy with edited subtask survives.
        let with_sub = transition(
            &laptop,
            &json!({ "type": "task.edit", "id": "sub-laptop", "title": "Edited step", "details": "" }),
            now_ms,
        )
        .unwrap();
        let MergeOutcome::Merged(m2) =
            merge_workspace(&base, &phone, &with_sub, &HashMap::new(), now_ms)
        else {
            panic!("expected merge")
        };
        assert!(m2.categories[0].lists[0]
            .tasks
            .iter()
            .any(|t| t.id == "sub-laptop" && t.title == "Edited step"));

        // 3. Cloud copy with edited reminder survives.
        let with_rem = transition(
            &laptop,
            &json!({
                "type": "task.reminder", "id": "next-laptop",
                "reminder": { "date": "2026-12-15", "time": "14:00", "repeat": repeat }
            }),
            now_ms,
        )
        .unwrap();
        let MergeOutcome::Merged(m3) =
            merge_workspace(&base, &phone, &with_rem, &HashMap::new(), now_ms)
        else {
            panic!("expected merge")
        };
        assert!(m3.categories[0].lists[0].tasks.iter().any(|t| t.id == "next-laptop"
            && t.reminder.as_ref().and_then(|r| r.time.as_deref()) == Some("14:00")));

        // 4. Cloud copy moved to another list survives in the destination list.
        let moved = transition(
            &laptop,
            &json!({ "type": "task.move", "id": "next-laptop", "listId": list1, "index": 0 }),
            now_ms,
        )
        .unwrap();
        let MergeOutcome::Merged(m4) =
            merge_workspace(&base, &phone, &moved, &HashMap::new(), now_ms)
        else {
            panic!("expected merge")
        };
        assert!(m4.categories[0].lists[1]
            .tasks
            .iter()
            .any(|t| t.id == "next-laptop"));
    }

    #[test]
    fn merge_workspace_preserves_deleted_task_from_moved_out_list_and_fits_notes_conversion() {
        let now_ms = crate::reminders::ymd_hm_to_epoch_ms(2026, 12, 6, 10, 0);
        let base = sample_board(None);
        let c0 = base.categories[0].id.clone();
        let c1 = base.categories[1].id.clone();
        let l0 = base.categories[0].lists[0].id.clone();
        let t0 = base.categories[0].lists[0].tasks[0].id.clone();

        let moved = transition(
            &base,
            &json!({ "type": "list.move", "id": l0, "categoryId": c1, "index": 0 }),
            now_ms,
        )
        .unwrap();
        let moved_and_deleted =
            transition(&moved, &json!({ "type": "task.delete", "id": t0 }), now_ms).unwrap();
        let deleted_cat =
            transition(&base, &json!({ "type": "category.delete", "id": c0 }), now_ms).unwrap();

        let mut choices = HashMap::new();
        choices.insert(format!("delete:{c0}"), MergeChoice::Cloud);
        let MergeOutcome::Merged(m1) =
            merge_workspace(&base, &moved_and_deleted, &deleted_cat, &choices, now_ms)
        else {
            panic!("expected merged workspace when cloud deletes category and device moves+deletes");
        };
        let entry = m1
            .trash
            .iter()
            .find(|e| e.entity.get("id").and_then(|v| v.as_str()) == Some(t0.as_str()))
            .expect("task in standalone trash");
        assert_eq!(entry.category_id.as_deref(), Some(c1.as_str()));
        assert_eq!(entry.list_id.as_deref(), Some(l0.as_str()));
        let after_cat_undo = transition(&m1, &json!({ "type": "undo" }), now_ms).unwrap();
        let undone = transition(&after_cat_undo, &json!({ "type": "undo" }), now_ms).unwrap();
        let moved_list = undone
            .categories
            .iter()
            .find(|c| c.id == c1)
            .unwrap()
            .lists
            .iter()
            .find(|l| l.id == l0)
            .unwrap();
        assert!(moved_list.tasks.iter().any(|t| t.id == t0));

        // Reverse sides
        let mut choices_rev = HashMap::new();
        choices_rev.insert(format!("delete:{c0}"), MergeChoice::Device);
        let MergeOutcome::Merged(m2) =
            merge_workspace(&base, &deleted_cat, &moved_and_deleted, &choices_rev, now_ms)
        else {
            panic!("expected merged workspace when device deletes category and cloud moves+deletes");
        };
        assert!(m2
            .trash
            .iter()
            .any(|e| e.entity.get("id").and_then(|v| v.as_str()) == Some(t0.as_str())));

        // One device turns a note into a task while the other leaves it untitled: the merged item is a task, titled
        // by the first line of its text.
        let note = base.categories[0].lists[2].tasks[0].id.clone();
        let to_task = transition(
            &base,
            &json!({ "type": "task.kind", "id": note, "kind": "task" }),
            now_ms,
        )
        .unwrap();
        let untitled = transition(
            &base,
            &json!({
                "type": "task.edit", "id": note, "title": "", "details": "Untitled line\nMore body"
            }),
            now_ms,
        )
        .unwrap();
        let MergeOutcome::Merged(m3) =
            merge_workspace(&base, &to_task, &untitled, &HashMap::new(), now_ms)
        else {
            panic!("expected note->task + untitled note to merge cleanly");
        };
        let converted = m3.categories[0].lists[2]
            .tasks
            .iter()
            .find(|t| t.id == note)
            .expect("note converted");
        assert_eq!(converted.kind, None);
        assert_eq!(converted.title, "Untitled line");
        assert_eq!(converted.details, "More body");
        assert_eq!(converted.created, None);
    }
}
