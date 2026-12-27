use super::{ensure_available, find_list_mut};
use crate::error::{CoreError, CoreResult};
use crate::model::types::{
    fit_items, is_note, one_line, stamp_version, Category, Item, List, TrashEntry, Workspace,
    DETAILS_LIMIT, TITLE_LIMIT,
};
use crate::model::validation::{fit_workspace_limits, normalize_workspace};
use crate::unicode_tables::js_trim;
use serde_json::Value;
use std::collections::HashSet;

pub(super) fn apply(
    next: &mut Workspace,
    kind: &str,
    action: &Value,
    now_ms: i64,
) -> CoreResult<Option<Workspace>> {
    match kind {
        "undo" => {
            let entry_idx = if let Some(id) = action
                .get("id")
                .or_else(|| action.get("deletedId"))
                .and_then(|v| v.as_str())
            {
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
                if let Ok(list) = find_list_mut(next, &list_id) {
                    if let Some(live) = list.tasks.iter_mut().find(|t| t.id == rid) {
                        let notes = is_note(live);
                        let mut title = live.title.clone();
                        let mut details = live.details.clone();
                        let given = action.get("values").and_then(|v| v.as_object()).cloned();
                        let pick = |k: &str| -> Option<String> {
                            match &given {
                                Some(g) => g.get(k).and_then(|v| v.as_str()).map(str::to_string),
                                None if k == field => {
                                    entry.entity.get(k).and_then(|v| v.as_str()).map(str::to_string)
                                }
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
                        let valid = if notes {
                            !(title.is_empty() && details.is_empty() && !has_image)
                        } else {
                            !title.is_empty()
                        };
                        if !valid
                            || title.encode_utf16().count() > TITLE_LIMIT
                            || details.encode_utf16().count() > DETAILS_LIMIT
                        {
                            return Err(CoreError::InvalidInput(if notes {
                                "Write a note of up to 10,000 characters, with a title of up to 1,024."
                                    .to_string()
                            } else {
                                "Add a title (up to 1,024 characters) and details (up to 10,000 characters)."
                                    .to_string()
                            }));
                        }
                        if title != live.title || details != live.details {
                            live.title = title;
                            live.details = details;
                            if notes {
                                live.edited = Some(now_ms);
                            }
                        }
                        fit_workspace_limits(next, now_ms)?;
                        stamp_version(next);
                        return normalize_workspace(next.clone()).map(Some);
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
                    let restored_id = cat.id.clone();
                    let pos = (index.max(0) as usize).min(next.categories.len());
                    next.categories.insert(pos, cat);
                    next.selected_id = Some(restored_id);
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
                            CoreError::NotFound(
                                "Restore the containing category or list first.".to_string(),
                            )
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
                    let selected_cat_id = next.categories[cat_idx].id.clone();
                    let cat = &mut next.categories[cat_idx];
                    let pos = (index.max(0) as usize).min(cat.lists.len());
                    cat.lists.insert(pos, list);
                    next.selected_id = Some(selected_cat_id);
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
                    let selected_cat_id = next.categories[ci].id.clone();
                    let list = &mut next.categories[ci].lists[li];
                    ensure_available(list)?;
                    let pos = (index.max(0) as usize).min(list.tasks.len());
                    for (i, r) in restored.into_iter().enumerate() {
                        list.tasks.insert((pos + i).min(list.tasks.len()), r);
                    }
                    // Each item comes back in the form of its own kind, and a subtask whose parent has become a note
                    // stands alone.
                    fit_items(&mut list.tasks, now_ms);
                    next.selected_id = Some(selected_cat_id);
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
            if let Some(id) = action
                .get("id")
                .or_else(|| action.get("deletedId"))
                .and_then(|v| v.as_str())
            {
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
    Ok(None)
}
