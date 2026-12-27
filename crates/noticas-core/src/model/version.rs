use super::board::has_images;
use super::types::{
    is_archived_category, is_archived_list, is_note, is_shared_category, is_shared_list, Item,
    List, Workspace, LIST_ITEM_LIMIT, TOTAL_ITEM_LIMIT,
};
use serde_json::Value;
use std::collections::HashSet;

fn value_is_note(v: &Value) -> bool {
    v.get("kind").and_then(|k| k.as_str()) == Some("note")
}

fn value_list_holds_note(list: &Value) -> bool {
    list.get("tasks")
        .and_then(|t| t.as_array())
        .is_some_and(|tasks| tasks.iter().any(value_is_note))
}

/// Whether a workspace holds a note, in a list or in the trash (model.js holdsNote).
fn holds_note(workspace: &Workspace) -> bool {
    workspace
        .categories
        .iter()
        .any(|c| c.lists.iter().any(|l| l.tasks.iter().any(is_note)))
        || workspace.trash.iter().any(|e| match e.kind.as_str() {
            "task" => value_is_note(&e.entity),
            "list" => value_list_holds_note(&e.entity),
            "category" => e
                .entity
                .get("lists")
                .and_then(|l| l.as_array())
                .is_some_and(|lists| lists.iter().any(value_list_holds_note)),
            _ => false,
        })
}

fn value_list_reminds_of_note(list: &Value) -> bool {
    list.get("tasks")
        .and_then(|t| t.as_array())
        .is_some_and(|tasks| tasks.iter().any(value_reminds_of_note))
        || list
            .get("reminders")
            .and_then(|r| r.as_object())
            .is_some_and(|rems| rems.values().any(is_note_reminder))
}

fn value_reminds_of_note(v: &Value) -> bool {
    value_is_note(v) && v.get("reminder").is_some_and(|r| !r.is_null())
}

/// Whether a reminder in a shared list's pointer is for a note.
fn is_note_reminder(reminder: &Value) -> bool {
    reminder.get("note").and_then(|n| n.as_bool()) == Some(true)
}

/// Whether a note has a reminder, in a list, in the trash or in a shared list's pointer (model.js holdsNoteReminder).
fn holds_note_reminder(workspace: &Workspace) -> bool {
    workspace.categories.iter().any(|c| {
        c.lists.iter().any(|l| {
            l.tasks.iter().any(|t| t.reminder.is_some() && is_note(t))
                || l.reminders.as_ref().is_some_and(|rems| rems.values().any(is_note_reminder))
        })
    }) || workspace.trash.iter().any(|e| match e.kind.as_str() {
        "task" => value_reminds_of_note(&e.entity),
        "list" => value_list_reminds_of_note(&e.entity),
        "category" => e
            .entity
            .get("lists")
            .and_then(|l| l.as_array())
            .is_some_and(|lists| lists.iter().any(value_list_reminds_of_note)),
        _ => false,
    })
}

/// Exact port of `packages/core/src/model.js:stampVersion`.
pub fn stamp_version(workspace: &mut Workspace) {
    if holds_note_reminder(workspace) {
        workspace.version = 11;
        return;
    }
    if workspace.categories.iter().any(|c| c.lists.iter().any(is_archived_list)) {
        workspace.version = 10;
        return;
    }
    if workspace.categories.iter().any(is_archived_category) {
        workspace.version = 9;
        return;
    }
    if holds_note(workspace) {
        workspace.version = 8;
        return;
    }
    if workspace.categories.iter().any(is_shared_category) {
        workspace.version = 7;
        return;
    }
    let has_occurrence = workspace.categories.iter().any(|c| {
        c.lists.iter().any(|l| {
            l.tasks
                .iter()
                .any(|t| t.reminder.as_ref().and_then(|r| r.occurrence.as_ref()).is_some())
        })
    }) || workspace.trash.iter().any(|e| match e.kind.as_str() {
        "task" => {
            e.entity
                .get("reminder")
                .and_then(|r| r.get("occurrence"))
                .is_some_and(|v| !v.is_null())
                || e.children.as_ref().is_some_and(|ch| {
                    ch.iter()
                        .any(|c| c.reminder.as_ref().and_then(|r| r.occurrence.as_ref()).is_some())
                })
        }
        "list" => e
            .entity
            .get("tasks")
            .and_then(|t| t.as_array())
            .is_some_and(|tasks| {
                tasks.iter().any(|t| {
                    t.get("reminder")
                        .and_then(|r| r.get("occurrence"))
                        .is_some_and(|v| !v.is_null())
                })
            }),
        "category" => e
            .entity
            .get("lists")
            .and_then(|l| l.as_array())
            .is_some_and(|lists| {
                lists.iter().any(|l| {
                    l.get("tasks")
                        .and_then(|t| t.as_array())
                        .is_some_and(|tasks| {
                            tasks.iter().any(|t| {
                                t.get("reminder")
                                    .and_then(|r| r.get("occurrence"))
                                    .is_some_and(|v| !v.is_null())
                            })
                        })
                })
            }),
        _ => false,
    });
    if has_occurrence {
        workspace.version = 6;
        return;
    }

    let has_reminder_sort = workspace
        .categories
        .iter()
        .any(|c| c.lists.iter().any(|l| l.sort_order.as_deref() == Some("reminder")))
        || workspace.trash.iter().any(|e| match e.kind.as_str() {
            "list" => e.entity.get("sortOrder").and_then(|v| v.as_str()) == Some("reminder"),
            "category" => e
                .entity
                .get("lists")
                .and_then(|l| l.as_array())
                .is_some_and(|lists| {
                    lists
                        .iter()
                        .any(|l| l.get("sortOrder").and_then(|v| v.as_str()) == Some("reminder"))
                }),
            _ => false,
        });
    if has_reminder_sort {
        workspace.version = 5;
        return;
    }

    let mut personal_total = 0usize;
    let mut over_old_limit = false;
    for cat in &workspace.categories {
        for list in &cat.lists {
            if list.tasks.len() > LIST_ITEM_LIMIT {
                over_old_limit = true;
            }
            if !is_shared_list(list) {
                personal_total += list.tasks.len();
            }
        }
    }
    if personal_total > TOTAL_ITEM_LIMIT {
        over_old_limit = true;
    }
    if !over_old_limit {
        for e in &workspace.trash {
            match e.kind.as_str() {
                "list" => {
                    if e.entity
                        .get("tasks")
                        .and_then(|t| t.as_array())
                        .is_some_and(|a| a.len() > LIST_ITEM_LIMIT)
                    {
                        over_old_limit = true;
                        break;
                    }
                }
                "category"
                    if e.entity
                        .get("lists")
                        .and_then(|l| l.as_array())
                        .is_some_and(|lists| {
                            lists.iter().any(|l| {
                                l.get("tasks")
                                    .and_then(|t| t.as_array())
                                    .is_some_and(|a| a.len() > LIST_ITEM_LIMIT)
                            })
                        })
                    => {
                        over_old_limit = true;
                        break;
                    }
                _ => {}
            }
        }
    }
    if over_old_limit {
        workspace.version = 4;
        return;
    }
    if workspace
        .categories
        .iter()
        .any(|c| c.lists.iter().any(is_shared_list))
    {
        workspace.version = 3;
        return;
    }
    if has_images(workspace) {
        workspace.version = 2;
        return;
    }
    workspace.version = 1;
}

// TEMPORARY: lists were once for tasks or for notes, a notes list marked `kind: "notes"` and its items unmarked.
// These turn every such list into a plain one whose items are marked as notes, in the workspace, its trash, the
// contents of shared lists and the shared lists of backups (model.js convertNotesLists). Remove them, with every
// caller, once every account and shared list has been saved by a Noticas that has them (workspace version 8, shared
// list version 2), as the plan for mixed lists says.

/// TEMPORARY (see above): marks one item, as JSON, as a note.
pub fn mark_note_value(item: &mut Value) {
    let Some(obj) = item.as_object_mut() else {
        return;
    };
    obj.insert("kind".to_string(), Value::String("note".to_string()));
    obj.insert("done".to_string(), Value::Bool(false));
    obj.remove("completedOrder");
    obj.remove("reminder");
    obj.remove("parentId");
}

/// TEMPORARY (see above): marks one item as a note, without inventing its times.
pub fn mark_note(item: &mut Item) {
    item.kind = Some("note".to_string());
    item.done = false;
    item.completed_order = None;
    item.reminder = None;
    item.parent_id = None;
}

/// TEMPORARY (see above): converts a list given as JSON. Returns its ID when it was a notes list.
pub fn convert_notes_list_value(list: &mut Value) -> Option<String> {
    let obj = list.as_object_mut()?;
    if obj.get("kind").and_then(|v| v.as_str()) != Some("notes") {
        return None;
    }
    obj.remove("kind");
    if obj.get("sortOrder").and_then(|v| v.as_str()) == Some("reminder") {
        obj.remove("sortOrder");
    }
    if let Some(tasks) = obj.get_mut("tasks").and_then(|v| v.as_array_mut()) {
        for item in tasks {
            mark_note_value(item);
        }
    }
    Some(obj.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string())
}

/// TEMPORARY (see above): converts a typed list, whose old kind is kept in `extra`. Returns whether it was a notes
/// list.
pub fn convert_notes_list(list: &mut List) -> bool {
    if list.extra.get("kind").and_then(|v| v.as_str()) != Some("notes") {
        return false;
    }
    list.extra.remove("kind");
    if list.sort_order.as_deref() == Some("reminder") {
        list.sort_order = None;
    }
    for item in &mut list.tasks {
        mark_note(item);
    }
    true
}

/// TEMPORARY (see above): the same for a whole workspace, its trash included, re-stamping its version when anything
/// changed (model.js convertWorkspaceNotesLists).
pub fn convert_workspace_notes_lists(workspace: &mut Workspace) {
    let mut notes_lists: HashSet<String> = HashSet::new();
    for cat in &mut workspace.categories {
        for list in &mut cat.lists {
            if convert_notes_list(list) {
                notes_lists.insert(list.id.clone());
            }
        }
    }
    for entry in &mut workspace.trash {
        match entry.kind.as_str() {
            "list" => notes_lists.extend(convert_notes_list_value(&mut entry.entity)),
            "category" => {
                if let Some(lists) = entry.entity.get_mut("lists").and_then(|v| v.as_array_mut()) {
                    for list in lists {
                        notes_lists.extend(convert_notes_list_value(list));
                    }
                }
            }
            _ => {}
        }
    }
    // Deleted items keep their list's kind through `listId`.
    for entry in &mut workspace.trash {
        if entry.kind == "task" && entry.list_id.as_ref().is_some_and(|l| notes_lists.contains(l)) {
            mark_note_value(&mut entry.entity);
        }
    }
    if !notes_lists.is_empty() {
        stamp_version(workspace);
    }
}
