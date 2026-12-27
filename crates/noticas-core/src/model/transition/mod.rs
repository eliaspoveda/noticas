mod category;
mod item;
mod list;
mod trash;

use super::types::{is_shared_list, stamp_version, List, Workspace};
use super::validation::{fit_workspace_limits, validate_state};
use crate::error::{CoreError, CoreResult};
use crate::reminders::own_reminder;
use serde_json::Value;

/// Applies a high-level workspace transition action (JSON object matching `packages/core/src/model.js:transition`).
pub fn transition(current: &Workspace, action: &Value, now_ms: i64) -> CoreResult<Workspace> {
    let kind = action
        .get("type")
        .and_then(|v| v.as_str())
        .ok_or_else(|| CoreError::InvalidInput("Missing action type.".to_string()))?;
    let mut next = current.clone();

    if kind == "haptics" {
        if let Some(enabled) = action.get("enabled").and_then(|v| v.as_bool()) {
            next.haptics = enabled;
        }
    } else if kind.starts_with("category.") {
        category::apply(&mut next, kind, action, now_ms)?;
    } else if kind.starts_with("list.") || kind == "workspace.delete-completed" {
        list::apply(&mut next, kind, action, now_ms)?;
    } else if kind.starts_with("task.") {
        item::apply(&mut next, kind, action, now_ms)?;
    } else if kind == "undo" || kind == "trash.purge" {
        if let Some(early) = trash::apply(&mut next, kind, action, now_ms)? {
            return Ok(early);
        }
    } else {
        return Err(CoreError::InvalidInput(format!(
            "Unsupported action type: {kind}"
        )));
    }

    for cat in &mut next.categories {
        for list in &mut cat.lists {
            if is_shared_list(list) {
                for task in &mut list.tasks {
                    if let Some(ref rem) = task.reminder {
                        task.reminder = Some(own_reminder(rem));
                    }
                }
            }
        }
    }
    if !next
        .selected_id
        .as_deref()
        .is_some_and(|sid| next.categories.iter().any(|c| c.id == sid))
    {
        next.selected_id = next.categories.first().map(|c| c.id.clone());
    }
    stamp_version(&mut next);
    fit_workspace_limits(&mut next, now_ms)?;
    if !validate_state(&next) {
        return Err(CoreError::InvalidInput("Invalid workspace state.".to_string()));
    }
    Ok(next)
}

pub(super) fn ensure_available(list: &List) -> CoreResult<()> {
    if list.unavailable.is_some() {
        return Err(CoreError::InvalidInput(
            "This shared list is unavailable right now.".to_string(),
        ));
    }
    Ok(())
}

pub(super) fn find_list_mut<'a>(ws: &'a mut Workspace, list_id: &str) -> CoreResult<&'a mut List> {
    for cat in &mut ws.categories {
        for list in &mut cat.lists {
            if list.id == list_id {
                return Ok(list);
            }
        }
    }
    Err(CoreError::NotFound("List not found.".to_string()))
}

pub(super) fn find_task_mut<'a>(ws: &'a mut Workspace, task_id: &str) -> CoreResult<(&'a mut List, usize)> {
    for cat in &mut ws.categories {
        for list in &mut cat.lists {
            if let Some(idx) = list.tasks.iter().position(|t| t.id == task_id) {
                return Ok((list, idx));
            }
        }
    }
    Err(CoreError::NotFound("Task not found.".to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::initial_state;
    use serde_json::json;

    #[test]
    fn list_move_selects_destination_and_undo_restores_original_index() {
        let now = 1_800_000_000_000i64;
        let mut base = initial_state(None);
        assert!(base.categories.len() >= 2);
        let from_cat_id = base.categories[0].id.clone();
        base = transition(
            &base,
            &json!({ "type": "list.add", "categoryId": from_cat_id, "name": "Extra" }),
            now,
        )
        .expect("list.add succeeds");
        assert!(base.categories[0].lists.len() >= 3);

        let to_cat_id = base.categories[1].id.clone();
        let original_ids: Vec<String> = base.categories[0].lists.iter().map(|l| l.id.clone()).collect();
        let first_list_id = original_ids[0].clone();

        let moved = transition(
            &base,
            &json!({
                "type": "list.move",
                "id": first_list_id,
                "categoryId": to_cat_id,
                "selectDestination": true,
            }),
            now,
        )
        .expect("forward list.move succeeds");

        assert_eq!(moved.selected_id.as_deref(), Some(to_cat_id.as_str()));
        assert_eq!(
            moved.categories[0].lists.iter().map(|l| l.id.clone()).collect::<Vec<_>>(),
            original_ids[1..].to_vec()
        );
        assert_eq!(
            moved.categories[1].lists.last().map(|l| l.id.as_str()),
            Some(first_list_id.as_str())
        );

        let undone = transition(
            &moved,
            &json!({
                "type": "list.move",
                "id": first_list_id,
                "categoryId": from_cat_id,
                "index": 0,
                "selectDestination": true,
            }),
            now + 1000,
        )
        .expect("undo list.move succeeds");

        assert_eq!(undone.selected_id.as_deref(), Some(from_cat_id.as_str()));
        assert_eq!(
            undone.categories[0].lists.iter().map(|l| l.id.clone()).collect::<Vec<_>>(),
            original_ids
        );
    }
}
