use super::{ensure_available, find_list_mut, find_task_mut};
use crate::error::{CoreError, CoreResult};
use crate::model::types::{
    clear_detached_parents, group_tasks, is_note, is_shared_list, one_line,
    prepend_completed_tasks, set_item_kind, task_children, Item, TrashEntry, Workspace,
    MAX_IMAGES_PER_ITEM,
};
use crate::model::validation::check_item_limits;
use crate::reminders::{
    is_valid_date, is_valid_time, later_reminder, next_reminder, normalize_reminder, own_reminder,
    series_reminder, Reminder,
};
use crate::seeded::{random_uuid, ImageRef};
use crate::unicode_tables::js_trim;
use serde_json::Value;
use std::collections::{HashMap, HashSet};

pub(super) fn apply(next: &mut Workspace, kind: &str, action: &Value, now_ms: i64) -> CoreResult<()> {
    match kind {
        "task.add" => {
            let list_id = action.get("listId").and_then(|v| v.as_str()).unwrap_or("");
            let list = find_list_mut(next, list_id)?;
            ensure_available(list)?;
            // Any list holds tasks and notes: `"kind": "note"` adds a note, anything else a task.
            let notes = action.get("kind").and_then(|v| v.as_str()) == Some("note");
            let mut title =
                js_trim(&one_line(action.get("title").and_then(|v| v.as_str()).unwrap_or(""))).to_string();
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
            let list = find_list_mut(next, list_id)?;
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
            let title =
                js_trim(&one_line(action.get("title").and_then(|v| v.as_str()).unwrap_or(""))).to_string();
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
            let (list, tidx) = find_task_mut(next, task_id)?;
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
            let (list, tidx) = find_task_mut(next, task_id)?;
            ensure_available(list)?;
            let imgs: Vec<ImageRef> = if let Some(added) = add_img {
                let mut cur = list.tasks[tidx].images.clone().unwrap_or_default();
                if !cur.iter().any(|x| x.id == added.id) {
                    if cur.len() >= MAX_IMAGES_PER_ITEM {
                        return Err(CoreError::InvalidInput("Too many images on this item.".to_string()));
                    }
                    // Undo puts a removed image back where it was; a new one goes last.
                    let at = action
                        .get("index")
                        .and_then(|v| v.as_u64())
                        .map_or(cur.len(), |i| cur.len().min(i as usize));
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
            let (list, tidx) = find_task_mut(next, task_id)?;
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
            let (list, tidx) = find_task_mut(next, task_id)?;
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
            let (list, tidx) = find_task_mut(next, task_id)?;
            if is_note(&list.tasks[tidx]) {
                let local_now_ms = action.get("localNowMs").and_then(|v| v.as_i64()).unwrap_or(now_ms);
                let item = &mut list.tasks[tidx];
                item.reminder = item.reminder.as_ref().and_then(|r| next_reminder(r, local_now_ms));
            }
        }
        "task.toggle" => {
            let task_id = action.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let (list, tidx) = find_task_mut(next, task_id)?;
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
            let (list, tidx) = find_task_mut(next, task_id)?;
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
            if let Ok(dest) = find_list_mut(next, &target_list_id) {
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
                    .is_some_and(|p| {
                        next.categories[ci].lists[li].tasks[ti].parent_id.as_deref() == Some(p)
                    });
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

            let target_list = find_list_mut(next, &target_list_id)?;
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
            if moved_has_parent
                && !same_parent
                && !joins
                && !group_tasks(tasks).parents.contains_key(&moved_id)
            {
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
                    let task_pos: HashMap<&str, usize> = tasks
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
        _ => {
            return Err(CoreError::InvalidInput(format!(
                "Unsupported action type: {kind}"
            )));
        }
    }
    Ok(())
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
