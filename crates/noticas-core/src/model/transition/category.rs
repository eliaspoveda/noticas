use crate::error::{CoreError, CoreResult};
use crate::model::types::{
    is_archived_category, is_shared_category, is_shared_list, utf16_len, Category, TrashEntry,
    Workspace, CATEGORY_NAME_LIMIT,
};
use crate::model::validation::{is_valid_icon, validate_state};
use crate::seeded::random_uuid;
use crate::unicode_tables::js_trim;
use serde_json::Value;

pub(super) fn apply(next: &mut Workspace, kind: &str, action: &Value, now_ms: i64) -> CoreResult<()> {
    match kind {
        "category.select" => {
            if let Some(id) = action
                .get("id")
                .or_else(|| action.get("categoryId"))
                .and_then(|v| v.as_str())
            {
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
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string())
                .unwrap_or_else(random_uuid);
            let icon = match action.get("icon") {
                None | Some(Value::Null) => None,
                Some(Value::String(s)) if is_valid_icon(s) => Some(s.clone()),
                Some(_) => {
                    return Err(CoreError::InvalidInput(
                        "Choose an icon from the list.".to_string(),
                    ));
                }
            };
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
            if !validate_state(next) {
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
                if !next
                    .categories
                    .iter()
                    .enumerate()
                    .any(|(i, c)| i != idx && !is_archived_category(c))
                {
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
        _ => {
            return Err(CoreError::InvalidInput(format!(
                "Unsupported action type: {kind}"
            )));
        }
    }
    Ok(())
}
