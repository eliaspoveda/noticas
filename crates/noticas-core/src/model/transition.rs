use super::types::*;
use super::validation::{
    check_item_limits, fit_workspace_limits, is_valid_icon, normalize_workspace, validate_state,
};
use crate::error::{CoreError, CoreResult};
use crate::reminders::{
    is_valid_date, is_valid_time, later_reminder, next_reminder, normalize_reminder, own_reminder,
    series_reminder, Reminder,
};
use crate::seeded::{random_uuid, ImageRef};
use crate::unicode_tables::js_trim;
use serde_json::Value;
use std::collections::HashSet;

/// Applies a high-level workspace transition action (JSON object matching `packages/core/src/model.js:transition`).
pub fn transition(current: &Workspace, action: &Value, now_ms: i64) -> CoreResult<Workspace> {
    let kind = action
        .get("type")
        .and_then(|v| v.as_str())
        .ok_or_else(|| CoreError::InvalidInput("Missing action type.".to_string()))?;
    let mut next = current.clone();

    match kind {
        "haptics" => {
            if let Some(enabled) = action.get("enabled").and_then(|v| v.as_bool()) {
                next.haptics = enabled;
            }
        }
        "category.select" => {
            if let Some(id) = action.get("id").and_then(|v| v.as_str()) {
                if next.categories.iter().any(|c| c.id == id) {
                    next.selected_id = Some(id.to_string());
                }
            }
        }
        "category.add" => {
            let name = js_trim(action.get("name").and_then(|v| v.as_str()).unwrap_or("")).to_string();
            if name.is_empty() || utf16_len(&name) > CATEGORY_NAME_LIMIT {
                return Err(CoreError::InvalidInput("Invalid category name.".to_string()));
            }
            let id = action
                .get("id")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(random_uuid);
            let icon = action
                .get("icon")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .or_else(|| Some(suggest_category_icon(&name).to_string()));
            next.categories.push(Category {
                id: id.clone(),
                name,
                icon,
                lists: Vec::new(),
                shared_category_id: None,
                shared_category: None,
                sharing: None,
                ..Default::default()
            });
            next.selected_id = Some(id);
        }
        "category.import" => {
            let Some(arr) = action.get("categories").and_then(|v| v.as_array()) else {
                return Err(CoreError::InvalidInput("These lists could not be imported.".to_string()));
            };
            let mut imported: Vec<Category> = Vec::with_capacity(arr.len());
            for val in arr {
                let cat: Category = serde_json::from_value(val.clone())
                    .map_err(|_| CoreError::InvalidInput("These lists could not be imported.".to_string()))?;
                imported.push(cat);
            }
            if let Some(first) = imported.first() {
                next.selected_id = Some(first.id.clone());
            }
            next.categories.extend(imported);
            if !validate_state(&next) {
                return Err(CoreError::InvalidInput("These lists could not be imported.".to_string()));
            }
        }
        "category.rename" => {
            let id = action.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let cat = next
                .categories
                .iter_mut()
                .find(|c| c.id == id)
                .ok_or_else(|| CoreError::NotFound("Category not found.".to_string()))?;
            if let Some(name) = action.get("name").and_then(|v| v.as_str()) {
                let t = js_trim(name).to_string();
                if t.is_empty() || utf16_len(&t) > CATEGORY_NAME_LIMIT {
                    return Err(CoreError::InvalidInput("Invalid category name.".to_string()));
                }
                cat.name = t;
            }
            if let Some(icon) = action.get("icon").and_then(|v| v.as_str()) {
                if !is_valid_icon(icon) {
                    return Err(CoreError::InvalidInput("Invalid icon.".to_string()));
                }
                cat.icon = Some(icon.to_string());
            }
        }
        "category.archive" => {
            let id = action.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let idx = next
                .categories
                .iter()
                .position(|c| c.id == id)
                .ok_or_else(|| CoreError::NotFound("Category not found.".to_string()))?;
            if !is_archived_category(&next.categories[idx]) {
                if !next.categories.iter().enumerate().any(|(i, c)| i != idx && !is_archived_category(c)) {
                    return Err(CoreError::InvalidInput(
                        "Keep at least one category that isn’t archived.".to_string(),
                    ));
                }
                next.categories[idx].archived_at = Some(now_ms);
                // Archiving a category absorbs any lists archived inside it so unarchiving brings them all back.
                for list in &mut next.categories[idx].lists {
                    list.archived_at = None;
                }
                // The open category, archived, gives way to the one beside it among those still shown.
                if next.selected_id.as_deref() == Some(id) {
                    let after = next.categories[idx + 1..].iter().find(|c| !is_archived_category(c));
                    let before = next.categories[..idx].iter().rev().find(|c| !is_archived_category(c));
                    next.selected_id = after.or(before).map(|c| c.id.clone());
                }
            }
        }
        "category.unarchive" => {
            let id = action.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let cat = next
                .categories
                .iter_mut()
                .find(|c| c.id == id)
                .ok_or_else(|| CoreError::NotFound("Category not found.".to_string()))?;
            cat.archived_at = None;
            for list in &mut cat.lists {
                list.archived_at = None;
            }
        }
        "category.move" => {
            let id = action.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let from = next
                .categories
                .iter()
                .position(|c| c.id == id)
                .ok_or_else(|| CoreError::NotFound("Category not found.".to_string()))?;
            let cat = next.categories.remove(from);
            let to = if let Some(idx) = action.get("toIndex").and_then(|v| v.as_u64()) {
                (idx as usize).min(next.categories.len())
            } else if let Some(before) = action.get("before").and_then(|v| v.as_str()) {
                next.categories
                    .iter()
                    .position(|c| c.id == before)
                    .unwrap_or(next.categories.len())
            } else if let Some(after) = action.get("after").and_then(|v| v.as_str()) {
                next.categories
                    .iter()
                    .position(|c| c.id == after)
                    .map(|i| i + 1)
                    .unwrap_or(next.categories.len())
            } else if action.get("first").and_then(|v| v.as_bool()) == Some(true) {
                0
            } else {
                next.categories.len()
            };
            next.categories.insert(to, cat);
        }
        "category.delete" => {
            let id = action.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let idx = next
                .categories
                .iter()
                .position(|c| c.id == id)
                .ok_or_else(|| CoreError::NotFound("Category not found.".to_string()))?;
            if is_shared_category(&next.categories[idx])
                || next.categories[idx].lists.iter().any(is_shared_list)
            {
                return Err(CoreError::InvalidInput(
                    "Cannot delete a shared category or a category holding a shared list.".to_string(),
                ));
            }
            let mut removed = next.categories.remove(idx);
            // A deleted category comes back from the trash as one in use.
            removed.archived_at = None;
            for list in &mut removed.lists {
                list.archived_at = None;
            }
            let entity = serde_json::to_value(&removed)
                .map_err(|_| CoreError::InvalidInput("Serialize failed.".to_string()))?;
            next.trash.push(TrashEntry {
                kind: "category".to_string(),
                entity,
                index: idx,
                category_id: None,
                list_id: None,
                children: None,
                deleted: Some(now_ms),
                shared: None,
                replaced: None,
                ..Default::default()
            });
            if next.selected_id.as_deref() == Some(id) {
                next.selected_id = next
                    .categories
                    .iter()
                    .skip(idx)
                    .find(|c| !is_archived_category(c))
                    .or_else(|| next.categories[..idx].iter().rev().find(|c| !is_archived_category(c)))
                    .or_else(|| next.categories.get(idx))
                    .or_else(|| next.categories.last())
                    .map(|c| c.id.clone());
            }
        }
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
            let list = find_list_mut(&mut next, id)?;
            ensure_available(list)?;
            list.name = name;
        }
        "list.sort" => {
            let id = action.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let sort = action.get("sortOrder").and_then(|v| v.as_str()).unwrap_or("manual");
            let list = find_list_mut(&mut next, id)?;
            list.sort_order = match sort {
                "name" => Some("name".to_string()),
                "reminder" => Some("reminder".to_string()),
                _ => None,
            };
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
            if !is_archived_category(&next.categories[ci]) && !is_archived_list(&next.categories[ci].lists[li]) {
                next.categories[ci].lists[li].archived_at = Some(now_ms);
            }
        }
        "list.unarchive" => {
            let id = action.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let list = find_list_mut(&mut next, id)?;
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
            let list = find_list_mut(&mut next, id)?;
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
            let list = find_list_mut(&mut next, id)?;
            ensure_available(list)?;
            let mut present: HashSet<String> = list.tasks.iter().map(|t| t.id.clone()).collect();
            for entry in items {
                let Some(index) = entry.get("index").and_then(|v| v.as_u64()) else { continue };
                let Some(task) = entry.get("task").and_then(|v| serde_json::from_value::<Item>(v.clone()).ok()) else {
                    continue;
                };
                if present.contains(&task.id) {
                    continue;
                }
                let at = (index as usize).min(list.tasks.len());
                present.insert(task.id.clone());
                list.tasks.insert(at, task);
            }
            if !validate_state(&next) {
                return Err(CoreError::InvalidInput("Those tasks could not be put back.".to_string()));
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
        "task.add" => {
            let list_id = action.get("listId").and_then(|v| v.as_str()).unwrap_or("");
            let list = find_list_mut(&mut next, list_id)?;
            ensure_available(list)?;
            // Any list holds tasks and notes: `"kind": "note"` adds a note, anything else a task.
            let notes = action.get("kind").and_then(|v| v.as_str()) == Some("note");
            let mut title = js_trim(&one_line(action.get("title").and_then(|v| v.as_str()).unwrap_or(""))).to_string();
            let details = js_trim(action.get("details").and_then(|v| v.as_str()).unwrap_or("")).to_string();
            let images: Option<Vec<ImageRef>> = match action.get("images") {
                None | Some(Value::Null) => None,
                Some(v) => {
                    let parsed: Vec<ImageRef> = serde_json::from_value(v.clone())
                        .map_err(|_| CoreError::InvalidInput("Invalid images.".to_string()))?;
                    if parsed.len() > MAX_IMAGES_PER_ITEM {
                        return Err(CoreError::InvalidInput("Too many images on this item.".to_string()));
                    }
                    if parsed.is_empty() { None } else { Some(parsed) }
                }
            };
            if notes {
                if title.is_empty() && details.is_empty() && images.is_none() {
                    return Err(CoreError::InvalidInput("Give the note a title or details.".to_string()));
                }
            } else if title.is_empty() {
                // A task with images needs no title (model.js newTaskTitle):
                // one image is called Image, two or more are called "<n> images".
                let Some(ref imgs) = images else {
                    return Err(CoreError::InvalidInput("Give the task a title.".to_string()));
                };
                title = if imgs.len() > 1 {
                    format!("{} images", imgs.len())
                } else {
                    "Image".to_string()
                };
            }
            check_item_limits(&title, &details, notes)?;
            let reminder: Option<Reminder> = match action.get("reminder") {
                Some(v) if !v.is_null() => {
                    let parsed: Reminder = serde_json::from_value(v.clone())
                        .map_err(|_| CoreError::InvalidInput("Invalid reminder.".to_string()))?;
                    let norm = normalize_reminder(&parsed)
                        .ok_or_else(|| CoreError::InvalidInput("Invalid reminder.".to_string()))?;
                    Some(if is_shared_list(list) { own_reminder(&norm) } else { norm })
                }
                _ => None,
            };
            let id = action
                .get("id")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(random_uuid);
            let item = Item {
                id,
                kind: notes.then(|| "note".to_string()),
                title,
                details,
                done: false,
                created: if notes { Some(now_ms) } else { None },
                edited: if notes { Some(now_ms) } else { None },
                completed_order: None,
                parent_id: None,
                reminder,
                images,
                at: None,
                ..Default::default()
            };
            let pos = if let Some(before) = action.get("before").and_then(|v| v.as_str()) {
                list.tasks.iter().position(|t| t.id == before).unwrap_or(0)
            } else if let Some(after) = action.get("after").and_then(|v| v.as_str()) {
                list.tasks.iter().position(|t| t.id == after).map(|i| i + 1).unwrap_or(list.tasks.len())
            } else if action.get("last").and_then(|v| v.as_bool()) == Some(true) {
                list.tasks.len()
            } else {
                0
            };
            list.tasks.insert(pos, item);
        }
        "task.subtask.add" => {
            let list_id = action.get("listId").and_then(|v| v.as_str()).unwrap_or("");
            let parent_id = action.get("parentId").and_then(|v| v.as_str()).unwrap_or("");
            let list = find_list_mut(&mut next, list_id)?;
            ensure_available(list)?;
            let p_idx = list
                .tasks
                .iter()
                .position(|t| t.id == parent_id)
                .ok_or_else(|| CoreError::NotFound("Parent task not found.".to_string()))?;
            if is_note(&list.tasks[p_idx]) {
                return Err(CoreError::InvalidInput("Notes have no subtasks.".to_string()));
            }
            if list.tasks[p_idx].parent_id.is_some() {
                return Err(CoreError::InvalidInput(
                    "A subtask cannot have subtasks of its own.".to_string(),
                ));
            }
            let title = js_trim(&one_line(action.get("title").and_then(|v| v.as_str()).unwrap_or(""))).to_string();
            let details = js_trim(action.get("details").and_then(|v| v.as_str()).unwrap_or("")).to_string();
            if title.is_empty() {
                return Err(CoreError::InvalidInput("Give the subtask a title.".to_string()));
            }
            check_item_limits(&title, &details, false)?;
            let id = action
                .get("id")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(random_uuid);
            let mut insert_at = p_idx + 1;
            while insert_at < list.tasks.len()
                && list.tasks[insert_at].parent_id.as_deref() == Some(parent_id)
            {
                insert_at += 1;
            }
            list.tasks.insert(
                insert_at,
                Item {
                    id,
                    title,
                    details,
                    done: false,
                    created: None,
                    edited: None,
                    completed_order: None,
                    parent_id: Some(parent_id.to_string()),
                    reminder: None,
                    images: None,
                    at: None,
                    ..Default::default()
                },
            );
        }
        "task.edit" => {
            let task_id = action.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let (list, tidx) = find_task_mut(&mut next, task_id)?;
            ensure_available(list)?;
            let notes = is_note(&list.tasks[tidx]);
            let mut next_title = list.tasks[tidx].title.clone();
            let mut next_details = list.tasks[tidx].details.clone();
            if let Some(title_raw) = action.get("title").and_then(|v| v.as_str()) {
                next_title = js_trim(&one_line(title_raw)).to_string();
                if !notes && next_title.is_empty() {
                    return Err(CoreError::InvalidInput("Give the task a title.".to_string()));
                }
            }
            if let Some(details_raw) = action.get("details").and_then(|v| v.as_str()) {
                next_details = js_trim(details_raw).to_string();
            }
            let has_images = list.tasks[tidx].images.as_ref().is_some_and(|v| !v.is_empty());
            if notes && next_title.is_empty() && next_details.is_empty() && !has_images {
                return Err(CoreError::InvalidInput("Give the note a title or details.".to_string()));
            }
            check_item_limits(&next_title, &next_details, notes)?;
            let mut changed = false;
            if list.tasks[tidx].title != next_title {
                list.tasks[tidx].title = next_title;
                changed = true;
            }
            if list.tasks[tidx].details != next_details {
                list.tasks[tidx].details = next_details;
                changed = true;
            }
            if notes && changed {
                list.tasks[tidx].edited = Some(now_ms);
            }
        }
        "task.images" => {
            let task_id = action.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let add_img: Option<ImageRef> = match action.get("add") {
                None | Some(Value::Null) => None,
                Some(v) => Some(
                    serde_json::from_value(v.clone())
                        .map_err(|_| CoreError::InvalidInput("Invalid image.".to_string()))?,
                ),
            };
            let remove_id = action
                .get("removeId")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty());
            let given_imgs: Option<Vec<ImageRef>> = match action.get("images") {
                None | Some(Value::Null) => None,
                Some(v) => {
                    let parsed: Vec<ImageRef> = serde_json::from_value(v.clone())
                        .map_err(|_| CoreError::InvalidInput("Invalid images.".to_string()))?;
                    if parsed.len() > MAX_IMAGES_PER_ITEM {
                        return Err(CoreError::InvalidInput("Too many images on this item.".to_string()));
                    }
                    Some(parsed)
                }
            };
            let (list, tidx) = find_task_mut(&mut next, task_id)?;
            ensure_available(list)?;
            let imgs: Vec<ImageRef> = if let Some(added) = add_img {
                let mut cur = list.tasks[tidx].images.clone().unwrap_or_default();
                if !cur.iter().any(|x| x.id == added.id) {
                    if cur.len() >= MAX_IMAGES_PER_ITEM {
                        return Err(CoreError::InvalidInput("Too many images on this item.".to_string()));
                    }
                    // Undo puts a removed image back where it was; a new one goes last.
                    let at = action.get("index").and_then(|v| v.as_u64()).map_or(cur.len(), |i| cur.len().min(i as usize));
                    cur.insert(at, added);
                }
                cur
            } else if let Some(rem_id) = remove_id {
                let mut cur = list.tasks[tidx].images.clone().unwrap_or_default();
                cur.retain(|x| x.id != rem_id);
                cur
            } else {
                given_imgs.unwrap_or_default()
            };
            let notes = is_note(&list.tasks[tidx]);
            if imgs.is_empty()
                && notes
                && js_trim(&list.tasks[tidx].title).is_empty()
                && js_trim(&list.tasks[tidx].details).is_empty()
            {
                return Err(CoreError::InvalidInput("Cannot leave a note empty.".to_string()));
            }
            list.tasks[tidx].images = if imgs.is_empty() { None } else { Some(imgs) };
            if notes {
                list.tasks[tidx].edited = Some(now_ms);
            }
        }
        "task.reminder" => {
            let task_id = action.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let (list, tidx) = find_task_mut(&mut next, task_id)?;
            let shared = is_shared_list(list);
            let rem = match action.get("reminder") {
                Some(v) if !v.is_null() => {
                    let parsed: Reminder = serde_json::from_value(v.clone())
                        .map_err(|_| CoreError::InvalidInput("Invalid reminder.".to_string()))?;
                    let norm = normalize_reminder(&parsed)
                        .ok_or_else(|| CoreError::InvalidInput("Invalid reminder.".to_string()))?;
                    Some(if shared { own_reminder(&norm) } else { norm })
                }
                _ => None,
            };
            list.tasks[tidx].reminder = rem;
        }
        "task.later" => {
            let task_id = action.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let date = action.get("date").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let raw_time = action.get("time");
            let time = match raw_time {
                None | Some(Value::Null) => None,
                Some(Value::String(s)) if s.is_empty() => None,
                Some(Value::String(s)) if is_valid_time(s) => Some(s.clone()),
                Some(_) => {
                    return Err(CoreError::InvalidInput(
                        "Choose a valid reminder date and time.".to_string(),
                    ));
                }
            };
            if !is_valid_date(&date) {
                return Err(CoreError::InvalidInput(
                    "Choose a valid reminder date and time.".to_string(),
                ));
            }
            let (list, tidx) = find_task_mut(&mut next, task_id)?;
            ensure_available(list)?;
            if !list.tasks[tidx].done {
                if let Some(ref existing) = list.tasks[tidx].reminder {
                    list.tasks[tidx].reminder = Some(later_reminder(existing, date, time));
                }
            }
        }
        // A note can't be completed, so Done on its reminder takes it off, or moves a repeating one on to its next time.
        "task.reminder-done" => {
            let task_id = action.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let (list, tidx) = find_task_mut(&mut next, task_id)?;
            if is_note(&list.tasks[tidx]) {
                let local_now_ms = action.get("localNowMs").and_then(|v| v.as_i64()).unwrap_or(now_ms);
                let item = &mut list.tasks[tidx];
                item.reminder = item.reminder.as_ref().and_then(|r| next_reminder(r, local_now_ms));
            }
        }
        "task.toggle" => {
            let task_id = action.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let (list, tidx) = find_task_mut(&mut next, task_id)?;
            ensure_available(list)?;
            if is_note(&list.tasks[tidx]) {
                return Err(CoreError::InvalidInput("Notes cannot be completed.".to_string()));
            }
            clear_detached_parents(&mut list.tasks);
            let completing = !list.tasks[tidx].done;
            let local_now_ms = action
                .get("localNowMs")
                .and_then(|v| v.as_i64())
                .unwrap_or(now_ms);
            let tid = list.tasks[tidx].id.clone();
            if completing {
                let mut group_ids = vec![tid.clone()];
                let child_ids: HashSet<String> = task_children(&list.tasks, &tid)
                    .into_iter()
                    .map(|t| t.id.clone())
                    .collect();
                let child_indices: Vec<usize> = list
                    .tasks
                    .iter()
                    .enumerate()
                    .filter(|(_, t)| child_ids.contains(&t.id))
                    .map(|(i, _)| i)
                    .collect();
                for &ci in &child_indices {
                    group_ids.push(list.tasks[ci].id.clone());
                }
                let spawned_rem = list.tasks[tidx]
                    .reminder
                    .as_ref()
                    .and_then(|r| next_reminder(r, local_now_ms));
                if let Some(ref rem) = list.tasks[tidx].reminder {
                    list.tasks[tidx].reminder = Some(series_reminder(rem));
                }
                list.tasks[tidx].done = true;
                for &ci in &child_indices {
                    list.tasks[ci].done = true;
                }
                prepend_completed_tasks(&mut list.tasks, &group_ids);
                if let Some(next_rem) = spawned_rem {
                    let copy_id = action
                        .get("nextId")
                        .and_then(|v| v.as_str())
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                        .unwrap_or_else(random_uuid);
                    let given_child_ids: Option<Vec<String>> = action
                        .get("nextSubtaskIds")
                        .and_then(|v| v.as_array())
                        .map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect());
                    let mut copy = list.tasks[tidx].clone();
                    copy.id = copy_id.clone();
                    copy.done = false;
                    copy.completed_order = None;
                    copy.reminder = Some(next_rem);
                    copy.at = None;
                    let mut copies = vec![copy];
                    for (idx, &ci) in child_indices.iter().enumerate() {
                        let mut c = list.tasks[ci].clone();
                        c.id = given_child_ids
                            .as_ref()
                            .and_then(|ids| ids.get(idx))
                            .filter(|s| !s.is_empty())
                            .cloned()
                            .unwrap_or_else(random_uuid);
                        c.done = false;
                        c.completed_order = None;
                        c.reminder = None;
                        c.at = None;
                        c.parent_id = Some(copy_id.clone());
                        copies.push(c);
                    }
                    if let Some(ref mut rem) = list.tasks[tidx].reminder {
                        rem.next = Some(copy_id);
                    }
                    let insert_pos = tidx;
                    for (offset, c) in copies.into_iter().enumerate() {
                        list.tasks.insert(insert_pos + offset, c);
                    }
                }
            } else {
                // Reopening. A done parent has every subtask done, so reopening one of them reopens the parent as
                // well; reopening a parent reopens its subtasks (model.js task.toggle). Undo supplies the IDs that
                // were open before completion.
                let child_ids: HashSet<String> = task_children(&list.tasks, &tid)
                    .into_iter()
                    .map(|t| t.id.clone())
                    .collect();
                let reopen_ids: Option<Vec<String>> = action
                    .get("reopenSubtaskIds")
                    .and_then(|v| v.as_array())
                    .map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect());
                list.tasks[tidx].done = false;
                list.tasks[tidx].completed_order = None;
                let parent_id = list.tasks[tidx].parent_id.clone();
                withdraw_next_occurrence(&mut list.tasks, tidx, local_now_ms);
                if let Some(pid) = parent_id {
                    if let Some(pidx) = list.tasks.iter().position(|t| t.id == pid && t.done) {
                        list.tasks[pidx].done = false;
                        list.tasks[pidx].completed_order = None;
                        withdraw_next_occurrence(&mut list.tasks, pidx, local_now_ms);
                    }
                }
                for t in list.tasks.iter_mut() {
                    if !child_ids.contains(&t.id) {
                        continue;
                    }
                    if reopen_ids.as_ref().is_some_and(|ids| !ids.contains(&t.id)) {
                        continue;
                    }
                    t.done = false;
                    t.completed_order = None;
                }
                clear_detached_parents(&mut list.tasks);
            }
        }
        // Turns a task into a note or a note into a task, where it is (model.js setItemKind).
        "task.kind" => {
            let task_id = action.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let note = match action.get("kind").and_then(|v| v.as_str()) {
                Some("note") => true,
                Some("task") => false,
                _ => return Err(CoreError::InvalidInput("Choose task or note.".to_string())),
            };
            let (list, tidx) = find_task_mut(&mut next, task_id)?;
            ensure_available(list)?;
            set_item_kind(&mut list.tasks, tidx, note, now_ms);
        }
        "task.delete" => {
            let task_id = action.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let mut found = None;
            for (ci, cat) in next.categories.iter().enumerate() {
                for (li, list) in cat.lists.iter().enumerate() {
                    if let Some(ti) = list.tasks.iter().position(|t| t.id == task_id) {
                        found = Some((ci, li, ti, cat.id.clone(), list.id.clone(), list.shared_id.clone()));
                        break;
                    }
                }
            }
            let (ci, li, ti, cat_id, list_id, shared_id) =
                found.ok_or_else(|| CoreError::NotFound("Task not found.".to_string()))?;
            ensure_available(&next.categories[ci].lists[li])?;
            clear_detached_parents(&mut next.categories[ci].lists[li].tasks);
            let child_ids: HashSet<String> = task_children(&next.categories[ci].lists[li].tasks, task_id)
                .into_iter()
                .map(|t| t.id.clone())
                .collect();
            let removed = next.categories[ci].lists[li].tasks.remove(ti);
            let mut children = Vec::new();
            let mut kept = Vec::with_capacity(next.categories[ci].lists[li].tasks.len());
            for t in next.categories[ci].lists[li].tasks.drain(..) {
                if child_ids.contains(&t.id) {
                    children.push(t);
                } else {
                    kept.push(t);
                }
            }
            next.categories[ci].lists[li].tasks = kept;
            let entity = serde_json::to_value(&removed)
                .map_err(|_| CoreError::InvalidInput("Serialize failed.".to_string()))?;
            next.trash.push(TrashEntry {
                kind: "task".to_string(),
                entity,
                index: ti,
                category_id: Some(cat_id),
                list_id: Some(list_id),
                children: if children.is_empty() { None } else { Some(children) },
                deleted: Some(now_ms),
                shared: shared_id,
                replaced: None,
                ..Default::default()
            });
        }
        "task.move" => {
            let task_id = action.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let mut found = None;
            for (ci, cat) in next.categories.iter().enumerate() {
                for (li, list) in cat.lists.iter().enumerate() {
                    if let Some(ti) = list.tasks.iter().position(|t| t.id == task_id) {
                        found = Some((ci, li, ti));
                        break;
                    }
                }
            }
            let (ci, li, ti) = found.ok_or_else(|| CoreError::NotFound("Task not found.".to_string()))?;
            ensure_available(&next.categories[ci].lists[li])?;
            let target_list_id = action
                .get("listId")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(|| next.categories[ci].lists[li].id.clone());
            if let Ok(dest) = find_list_mut(&mut next, &target_list_id) {
                ensure_available(dest)?;
                clear_detached_parents(&mut dest.tasks);
            } else {
                return Err(CoreError::NotFound("List not found.".to_string()));
            }
            clear_detached_parents(&mut next.categories[ci].lists[li].tasks);
            // A subtask put in another place under the parent it has stays there: one of the two may be completed, and
            // then they aren't in the same visible group.
            let same_parent = next.categories[ci].lists[li].id == target_list_id
                && action
                    .get("parentId")
                    .and_then(|v| v.as_str())
                    .is_some_and(|p| next.categories[ci].lists[li].tasks[ti].parent_id.as_deref() == Some(p));
            let child_ids: HashSet<String> = task_children(&next.categories[ci].lists[li].tasks, task_id)
                .into_iter()
                .map(|t| t.id.clone())
                .collect();
            let mut item = next.categories[ci].lists[li].tasks.remove(ti);
            let mut children = Vec::new();
            let mut kept = Vec::new();
            for t in next.categories[ci].lists[li].tasks.drain(..) {
                if child_ids.contains(&t.id) {
                    children.push(t);
                } else {
                    kept.push(t);
                }
            }
            next.categories[ci].lists[li].tasks = kept;

            let target_list = find_list_mut(&mut next, &target_list_id)?;
            let target_shared = is_shared_list(target_list);
            let note = is_note(&item);
            if note {
                // A note has no nesting.
                item.parent_id = None;
            } else if let Some(parent_id) = action.get("parentId").and_then(|v| v.as_str()) {
                // A task goes under a task, never under a note.
                let under_note = target_list.tasks.iter().any(|t| t.id == parent_id && is_note(t));
                item.parent_id = if parent_id.is_empty() || under_note {
                    None
                } else {
                    Some(parent_id.to_string())
                };
            } else if action.get("parentId").is_some_and(|v| v.is_null()) {
                item.parent_id = None;
            }
            if target_shared {
                if let Some(ref rem) = item.reminder {
                    item.reminder = Some(own_reminder(rem));
                }
            }
            let mut moving = vec![item];
            moving.extend(children);

            let pos = if let Some(to_idx) = action.get("toIndex").and_then(|v| v.as_u64()) {
                (to_idx as usize).min(target_list.tasks.len())
            } else if let Some(before) = action.get("before").and_then(|v| v.as_str()) {
                target_list.tasks.iter().position(|t| t.id == before).unwrap_or(0)
            } else if let Some(after) = action.get("after").and_then(|v| v.as_str()) {
                target_list
                    .tasks
                    .iter()
                    .position(|t| t.id == after)
                    .map(|i| i + 1)
                    .unwrap_or(target_list.tasks.len())
            } else if action.get("last").and_then(|v| v.as_bool()) == Some(true) {
                target_list.tasks.len()
            } else {
                0
            };
            let moved_id = moving[0].id.clone();
            let moved_has_parent = moving[0].parent_id.is_some();
            for (offset, m) in moving.into_iter().enumerate() {
                target_list.tasks.insert(pos + offset, m);
            }
            // A completed task's place among the completed comes from when it was completed, not from where it is put, so
            // it can go under any task that takes subtasks, when asked to.
            let tasks = &target_list.tasks;
            let joins = action.get("parentId").and_then(|v| v.as_str()).is_some_and(|pid| {
                pid != moved_id
                    && tasks.iter().any(|t| t.id == moved_id && t.done)
                    && tasks.iter().any(|p| {
                        p.id == pid && !tasks.iter().any(|t| p.parent_id.as_deref() == Some(t.id.as_str()))
                    })
                    && task_children(tasks, &moved_id).is_empty()
            });
            if moved_has_parent && !same_parent && !joins && !group_tasks(tasks).parents.contains_key(&moved_id) {
                if let Some(m) = target_list.tasks.iter_mut().find(|t| t.id == moved_id) {
                    m.parent_id = None;
                }
            }
            if note {
                // A note goes wherever it is put, except between a task and its open subtasks: it goes after them.
                let tasks = &mut target_list.tasks;
                let at = pos;
                let mut after = at;
                if at + 1 < tasks.len() {
                    let task_pos: std::collections::HashMap<&str, usize> = tasks
                        .iter()
                        .enumerate()
                        .map(|(i, t)| (t.id.as_str(), i))
                        .collect();
                    for (i, task) in tasks.iter().enumerate().skip(at + 1) {
                        if task.done {
                            continue;
                        }
                        let parent_at = task
                            .parent_id
                            .as_deref()
                            .and_then(|p| task_pos.get(p).copied());
                        match parent_at {
                            Some(p) if p <= at => after = i,
                            _ => break,
                        }
                    }
                }
                if after > at {
                    let n = tasks.remove(at);
                    tasks.insert(after, n);
                }
            }
        }
        "undo" => {
            let entry_idx = if let Some(id) = action.get("id").and_then(|v| v.as_str()) {
                next.trash
                    .iter()
                    .rposition(|e| e.entity.get("id").and_then(|v| v.as_str()) == Some(id))
                    .ok_or_else(|| CoreError::NotFound("Trash entry not found.".to_string()))?
            } else {
                next.trash
                    .len()
                    .checked_sub(1)
                    .ok_or_else(|| CoreError::NotFound("The trash is empty.".to_string()))?
            };
            let mut entry = next.trash.remove(entry_idx);
            if let Some(ref sid) = entry.shared {
                if next.categories.iter().any(|c| {
                    c.lists
                        .iter()
                        .any(|l| l.shared_id.as_deref() == Some(sid.as_str()) && l.unavailable.is_some())
                }) {
                    return Err(CoreError::InvalidInput(
                        "This shared list is unavailable right now.".to_string(),
                    ));
                }
            }
            if let Some(rep) = entry.replaced.take() {
                // A text that lost a clash in a shared list goes back into the item it was the text of, in place of
                // the text there now (model.js undo); `values` gives other text instead, as when both are kept.
                let rid = rep.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let field = rep.get("field").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let list_id = entry.list_id.clone().unwrap_or_default();
                if let Ok(list) = find_list_mut(&mut next, &list_id) {
                    if let Some(live) = list.tasks.iter_mut().find(|t| t.id == rid) {
                        let notes = is_note(live);
                        let mut title = live.title.clone();
                        let mut details = live.details.clone();
                        let given = action.get("values").and_then(|v| v.as_object()).cloned();
                        let pick = |k: &str| -> Option<String> {
                            match &given {
                                Some(g) => g.get(k).and_then(|v| v.as_str()).map(str::to_string),
                                None if k == field => entry.entity.get(k).and_then(|v| v.as_str()).map(str::to_string),
                                None => None,
                            }
                        };
                        if let Some(t) = pick("title") {
                            title = t;
                        }
                        if let Some(d) = pick("details") {
                            details = d;
                        }
                        let title = js_trim(&one_line(&title)).to_string();
                        let details = js_trim(&details).to_string();
                        let has_image = live.images.as_ref().is_some_and(|i| !i.is_empty());
                        let valid = if notes { !(title.is_empty() && details.is_empty() && !has_image) } else { !title.is_empty() };
                        if !valid || title.encode_utf16().count() > TITLE_LIMIT || details.encode_utf16().count() > DETAILS_LIMIT {
                            return Err(CoreError::InvalidInput(if notes {
                                "Write a note of up to 10,000 characters, with a title of up to 1,024.".to_string()
                            } else {
                                "Add a title (up to 1,024 characters) and details (up to 10,000 characters).".to_string()
                            }));
                        }
                        if title != live.title || details != live.details {
                            live.title = title;
                            live.details = details;
                            if notes {
                                live.edited = Some(now_ms);
                            }
                        }
                        fit_workspace_limits(&mut next, now_ms)?;
                        stamp_version(&mut next);
                        return normalize_workspace(next);
                    }
                }
                // The item is gone: the text comes back as an item of its own.
            }
            match entry.kind.as_str() {
                "category" => {
                    let mut cat: Category = serde_json::from_value(entry.entity)
                        .map_err(|_| CoreError::InvalidInput("Invalid trash category.".to_string()))?;
                    cat.archived_at = None;
                    for list in &mut cat.lists {
                        list.archived_at = None;
                    }
                    let mut index = entry.index as isize;
                    for later in &mut next.trash[entry_idx..] {
                        if later.kind == "category" {
                            if (later.index as isize) < index {
                                index -= 1;
                            } else {
                                later.index += 1;
                            }
                        }
                    }
                    let pos = (index.max(0) as usize).min(next.categories.len());
                    next.categories.insert(pos, cat);
                }
                "list" => {
                    let mut list: List = serde_json::from_value(entry.entity)
                        .map_err(|_| CoreError::InvalidInput("Invalid trash list.".to_string()))?;
                    list.archived_at = None;
                    let cat_id = entry.category_id.as_deref().unwrap_or("");
                    let cat_idx = next
                        .categories
                        .iter()
                        .position(|c| c.id == cat_id)
                        .ok_or_else(|| {
                            CoreError::NotFound("Restore the containing category or list first.".to_string())
                        })?;
                    let mut index = entry.index as isize;
                    for later in &mut next.trash[entry_idx..] {
                        if later.kind == "list" && later.category_id == entry.category_id {
                            if (later.index as isize) < index {
                                index -= 1;
                            } else {
                                later.index += 1;
                            }
                        }
                    }
                    let cat = &mut next.categories[cat_idx];
                    let pos = (index.max(0) as usize).min(cat.lists.len());
                    cat.lists.insert(pos, list);
                }
                "task" => {
                    let item: Item = serde_json::from_value(entry.entity)
                        .map_err(|_| CoreError::InvalidInput("Invalid trash task.".to_string()))?;
                    let cat_id = entry.category_id.as_deref();
                    let list_id = entry.list_id.as_deref().unwrap_or("");
                    let loc = next.categories.iter().enumerate().find_map(|(ci, c)| {
                        if let Some(cid) = cat_id {
                            if c.id != cid {
                                return None;
                            }
                        }
                        c.lists.iter().position(|l| l.id == list_id).map(|li| (ci, li))
                    });
                    let Some((ci, li)) = loc else {
                        return Err(CoreError::NotFound(
                            "Restore the containing category or list first.".to_string(),
                        ));
                    };
                    let mut restored = Vec::with_capacity(
                        1 + entry.children.as_ref().map(|c| c.len()).unwrap_or(0),
                    );
                    restored.push(item);
                    if let Some(children) = entry.children {
                        restored.extend(children);
                    }
                    let restored_len = restored.len();
                    let mut index = entry.index as isize;
                    for later in &mut next.trash[entry_idx..] {
                        if later.kind == "task"
                            && later.category_id == entry.category_id
                            && later.list_id == entry.list_id
                        {
                            if (later.index as isize) < index {
                                index -= 1 + later.children.as_ref().map(|c| c.len()).unwrap_or(0) as isize;
                            } else {
                                later.index += restored_len;
                            }
                        }
                    }
                    let list = &mut next.categories[ci].lists[li];
                    ensure_available(list)?;
                    let pos = (index.max(0) as usize).min(list.tasks.len());
                    for (i, r) in restored.into_iter().enumerate() {
                        list.tasks.insert((pos + i).min(list.tasks.len()), r);
                    }
                    // Each item comes back in the form of its own kind, and a subtask whose parent has become a note
                    // stands alone.
                    fit_items(&mut list.tasks, now_ms);
                }
                _ => return Err(CoreError::InvalidInput("Unknown trash kind.".to_string())),
            }
        }
        "trash.purge" => {
            let owned: HashSet<String> = action
                .get("owned")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default();
            let can_purge = |e: &TrashEntry| -> bool {
                match &e.shared {
                    None => true,
                    Some(sid) => owned.contains(sid),
                }
            };
            if let Some(id) = action.get("id").and_then(|v| v.as_str()) {
                if let Some(target) = next
                    .trash
                    .iter()
                    .find(|e| e.entity.get("id").and_then(|v| v.as_str()) == Some(id))
                {
                    if can_purge(target) {
                        let mut purged_ids = HashSet::new();
                        purged_ids.insert(id.to_string());
                        loop {
                            let before = purged_ids.len();
                            for e in &next.trash {
                                if !can_purge(e) {
                                    continue;
                                }
                                let parent_purged = e
                                    .category_id
                                    .as_deref()
                                    .is_some_and(|cid| purged_ids.contains(cid))
                                    || e.list_id
                                        .as_deref()
                                        .is_some_and(|lid| purged_ids.contains(lid));
                                if parent_purged {
                                    if let Some(eid) = e.entity.get("id").and_then(|v| v.as_str()) {
                                        purged_ids.insert(eid.to_string());
                                    }
                                }
                            }
                            if purged_ids.len() == before {
                                break;
                            }
                        }
                        next.trash.retain(|e| {
                            !e.entity
                                .get("id")
                                .and_then(|v| v.as_str())
                                .is_some_and(|eid| purged_ids.contains(eid))
                        });
                    }
                }
            } else {
                next.trash.retain(|e| !can_purge(e));
            }
        }
        _ => {
            return Err(CoreError::InvalidInput(format!(
                "Unsupported action type: {kind}"
            )));
        }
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

fn withdraw_next_occurrence(tasks: &mut Vec<Item>, tidx: usize, local_now_ms: i64) {
    let next_id = match tasks[tidx].reminder.as_ref().and_then(|r| r.next.clone()) {
        Some(id) => id,
        None => return,
    };
    if let Some(rem) = tasks[tidx].reminder.as_mut() {
        rem.next = None;
    }
    let series_rem = match tasks[tidx].reminder.clone() {
        Some(r) => r,
        None => return,
    };
    let copy_untouched = if let Some(cidx) = tasks.iter().position(|t| t.id == next_id) {
        let item_id = tasks[tidx].id.as_str();
        let orig_children: Vec<&Item> = tasks
            .iter()
            .filter(|t| t.parent_id.as_deref() == Some(item_id))
            .collect();
        let copies: Vec<&Item> = tasks
            .iter()
            .filter(|t| t.parent_id.as_deref() == Some(next_id.as_str()))
            .collect();
        let reminder_untouched = tasks[cidx].reminder.as_ref().is_some_and(|cr| {
            cr.next.is_none()
                && cr.occurrence.is_none()
                && series_rem.repeat.is_some()
                && (next_reminder(&series_rem, local_now_ms).as_ref() == Some(cr)
                    || next_reminder(&series_rem, 0).as_ref() == Some(cr))
        });
        let subtasks_untouched = copies.len() == orig_children.len()
            && copies.iter().zip(orig_children.iter()).all(|(child, orig)| {
                !child.done
                    && child.title == orig.title
                    && child.details == orig.details
                    && child.images == orig.images
                    && child.reminder.is_none()
            });
        !tasks[cidx].done
            && tasks[cidx].title == tasks[tidx].title
            && tasks[cidx].details == tasks[tidx].details
            && tasks[cidx].parent_id == tasks[tidx].parent_id
            && tasks[cidx].images == tasks[tidx].images
            && reminder_untouched
            && subtasks_untouched
    } else {
        false
    };
    if copy_untouched {
        tasks.retain(|t| t.id != next_id && t.parent_id.as_deref() != Some(next_id.as_str()));
    } else if let Some(rem) = tasks[tidx].reminder.as_mut() {
        rem.repeat = None;
        rem.occurrence = None;
    }
}

fn ensure_available(list: &List) -> CoreResult<()> {
    if list.unavailable.is_some() {
        return Err(CoreError::InvalidInput(
            "This shared list is unavailable right now.".to_string(),
        ));
    }
    Ok(())
}

fn find_list_mut<'a>(ws: &'a mut Workspace, list_id: &str) -> CoreResult<&'a mut List> {
    for cat in &mut ws.categories {
        for list in &mut cat.lists {
            if list.id == list_id {
                return Ok(list);
            }
        }
    }
    Err(CoreError::NotFound("List not found.".to_string()))
}

fn find_task_mut<'a>(ws: &'a mut Workspace, task_id: &str) -> CoreResult<(&'a mut List, usize)> {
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
