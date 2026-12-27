use super::{ensure_available, find_list_mut};
use crate::error::{CoreError, CoreResult};
use crate::model::types::{
    has_list_title_text, is_archived_category, is_archived_list, is_shared_category,
    is_shared_list, utf16_len, Item, List, TrashEntry, Workspace, LIST_NAME_LIMIT,
};
use crate::model::validation::validate_state;
use crate::seeded::random_uuid;
use crate::unicode_tables::js_trim;
use serde_json::Value;
use std::collections::HashSet;

pub(super) fn apply(next: &mut Workspace, kind: &str, action: &Value, now_ms: i64) -> CoreResult<()> {
    match kind {
        "list.add" => {
            let cat_id = action.get("categoryId").and_then(|v| v.as_str()).unwrap_or("");
            let name = js_trim(action.get("name").and_then(|v| v.as_str()).unwrap_or("")).to_string();
            if name.is_empty() || utf16_len(&name) > LIST_NAME_LIMIT {
                return Err(CoreError::InvalidInput("Invalid list name.".to_string()));
            }
            if !has_list_title_text(&name) {
                return Err(CoreError::InvalidInput(
                    "Include at least one character besides emojis.".to_string(),
                ));
            }
            let cat = next
                .categories
                .iter_mut()
                .find(|c| c.id == cat_id)
                .ok_or_else(|| CoreError::NotFound("Category not found.".to_string()))?;
            let id = action
                .get("id")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(random_uuid);
            cat.lists.push(List {
                id,
                name,
                sort_order: None,
                tasks: Vec::new(),
                shared_id: None,
                shared: None,
                reminders: None,
                sharing: None,
                unavailable: None,
                ..Default::default()
            });
        }
        "list.rename" => {
            let id = action.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let name = js_trim(action.get("name").and_then(|v| v.as_str()).unwrap_or("")).to_string();
            if name.is_empty() || utf16_len(&name) > LIST_NAME_LIMIT {
                return Err(CoreError::InvalidInput("Invalid list name.".to_string()));
            }
            if !has_list_title_text(&name) {
                return Err(CoreError::InvalidInput(
                    "Include at least one character besides emojis.".to_string(),
                ));
            }
            let list = find_list_mut(next, id)?;
            ensure_available(list)?;
            list.name = name;
        }
        "list.sort" => {
            let id = action
                .get("id")
                .or_else(|| action.get("listId"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let list = find_list_mut(next, id)?;
            match action.get("sortOrder").and_then(|v| v.as_str()) {
                Some(s @ ("manual" | "name" | "reminder")) => {
                    list.sort_order = Some(s.to_string());
                }
                None => {
                    list.sort_order = Some("manual".to_string());
                }
                Some(_) => {}
            }
        }
        "list.archive" => {
            let id = action.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let mut found = None;
            for (ci, cat) in next.categories.iter().enumerate() {
                if let Some(li) = cat.lists.iter().position(|l| l.id == id) {
                    found = Some((ci, li));
                    break;
                }
            }
            let (ci, li) = found.ok_or_else(|| CoreError::NotFound("List not found.".to_string()))?;
            if !is_archived_category(&next.categories[ci])
                && !is_archived_list(&next.categories[ci].lists[li])
            {
                next.categories[ci].lists[li].archived_at = Some(now_ms);
            }
        }
        "list.unarchive" => {
            let id = action.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let list = find_list_mut(next, id)?;
            list.archived_at = None;
        }
        "list.delete" => {
            let id = action.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let mut found = None;
            for (ci, cat) in next.categories.iter().enumerate() {
                if let Some(li) = cat.lists.iter().position(|l| l.id == id) {
                    found = Some((ci, li, cat.id.clone()));
                    break;
                }
            }
            let (ci, li, cat_id) =
                found.ok_or_else(|| CoreError::NotFound("List not found.".to_string()))?;
            if is_shared_list(&next.categories[ci].lists[li]) {
                return Err(CoreError::InvalidInput(
                    "Cannot delete a shared list here.".to_string(),
                ));
            }
            let mut removed = next.categories[ci].lists.remove(li);
            removed.archived_at = None;
            let entity = serde_json::to_value(&removed)
                .map_err(|_| CoreError::InvalidInput("Serialize failed.".to_string()))?;
            next.trash.push(TrashEntry {
                kind: "list".to_string(),
                entity,
                index: li,
                category_id: Some(cat_id),
                list_id: None,
                children: None,
                deleted: Some(now_ms),
                shared: None,
                replaced: None,
                ..Default::default()
            });
        }
        "list.delete-completed" => {
            let id = action.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let list = find_list_mut(next, id)?;
            ensure_available(list)?;
            list.tasks.retain(|t| !t.done);
        }
        "list.restore-completed" => {
            // Undo for Delete completed tasks puts saved copies back where each was, `items` being
            // { index, task } in order (core/src/model.js).
            let id = action.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let items = action
                .get("items")
                .and_then(|v| v.as_array())
                .cloned()
                .ok_or_else(|| CoreError::InvalidInput("Missing items.".to_string()))?;
            let list = find_list_mut(next, id)?;
            ensure_available(list)?;
            let mut present: HashSet<String> = list.tasks.iter().map(|t| t.id.clone()).collect();
            for entry in items {
                let Some(index) = entry.get("index").and_then(|v| v.as_u64()) else {
                    continue;
                };
                let Some(task) = entry
                    .get("task")
                    .and_then(|v| serde_json::from_value::<Item>(v.clone()).ok())
                else {
                    continue;
                };
                if present.contains(&task.id) {
                    continue;
                }
                let at = (index as usize).min(list.tasks.len());
                present.insert(task.id.clone());
                list.tasks.insert(at, task);
            }
            if !validate_state(next) {
                return Err(CoreError::InvalidInput(
                    "Those tasks could not be put back.".to_string(),
                ));
            }
        }
        "workspace.delete-completed" => {
            for cat in &mut next.categories {
                for list in &mut cat.lists {
                    if !is_shared_list(list) {
                        list.tasks.retain(|t| !t.done);
                    }
                }
            }
        }
        "list.move" => {
            let id = action
                .get("id")
                .or_else(|| action.get("listId"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let mut found = None;
            for (ci, cat) in next.categories.iter().enumerate() {
                if let Some(li) = cat.lists.iter().position(|l| l.id == id) {
                    found = Some((ci, li));
                    break;
                }
            }
            let (ci, li) = found.ok_or_else(|| CoreError::NotFound("List not found.".to_string()))?;
            let target_cat_id = action
                .get("toCategoryId")
                .or_else(|| action.get("categoryId"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(|| next.categories[ci].id.clone());
            let target_ci = next
                .categories
                .iter()
                .position(|c| c.id == target_cat_id)
                .ok_or_else(|| CoreError::NotFound("Category not found.".to_string()))?;
            if ci != target_ci {
                if is_shared_category(&next.categories[ci]) {
                    return Err(CoreError::InvalidInput(
                        "Cannot move a list out of a shared category.".to_string(),
                    ));
                }
                if is_shared_category(&next.categories[target_ci])
                    && is_shared_list(&next.categories[ci].lists[li])
                {
                    return Err(CoreError::InvalidInput(
                        "Cannot move a shared list into a shared category.".to_string(),
                    ));
                }
            }
            let mut list = next.categories[ci].lists.remove(li);
            if is_archived_category(&next.categories[target_ci]) {
                list.archived_at = None;
            }
            let lists = &mut next.categories[target_ci].lists;
            let pos = if let Some(index) = action.get("index").and_then(|v| v.as_i64()) {
                (index.max(0) as usize).min(lists.len())
            } else if let Some(before) = action.get("before").and_then(|v| v.as_str()) {
                lists.iter().position(|l| l.id == before).unwrap_or(lists.len())
            } else if let Some(after) = action.get("after").and_then(|v| v.as_str()) {
                lists.iter().position(|l| l.id == after).map(|i| i + 1).unwrap_or(lists.len())
            } else if action.get("first").and_then(|v| v.as_bool()) == Some(true) {
                0
            } else {
                lists.len()
            };
            lists.insert(pos, list);
            if action.get("selectDestination").and_then(|v| v.as_bool()) == Some(true) {
                next.selected_id = Some(target_cat_id.clone());
            }
            for entry in &mut next.trash {
                if entry.kind == "task" && entry.list_id.as_deref() == Some(id) {
                    entry.category_id = Some(target_cat_id.clone());
                }
            }
        }
        _ => {
            return Err(CoreError::InvalidInput(format!(
                "Unsupported action type: {kind}"
            )));
        }
    }
    Ok(())
}
