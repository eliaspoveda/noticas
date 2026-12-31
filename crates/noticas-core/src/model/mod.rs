pub mod board;
pub mod search;
pub mod starter;
pub mod text;
pub mod transition;
pub mod types;
pub mod validation;
pub mod version;

pub use transition::*;
pub use types::*;
pub use validation::*;

#[cfg(test)]
use crate::seeded::ImageRef;

/// A board with content for tests that need one, which stays the same when the starter board changes.
#[cfg(test)]
pub(crate) fn sample_board(owner: Option<&str>) -> Workspace {
    board_from_content(include_str!("../../../../packages/board/tests/sample-board.json"), owner)
}

#[cfg(test)]
mod replaced_undo_tests {
    use super::*;
    use serde_json::json;

    fn with_replaced(field: &str, lost: &str) -> (Workspace, String) {
        let mut ws = sample_board(Some("me"));
        let cat = ws.categories[0].id.clone();
        let list = ws.categories[0].lists[0].id.clone();
        let task = ws.categories[0].lists[0].tasks[0].clone();
        let mut entity = json!({ "id": "lost-1", "title": "", "details": "", "done": false });
        entity[field] = json!(lost);
        ws.trash.push(TrashEntry {
            kind: "task".into(),
            entity,
            index: 0,
            category_id: Some(cat),
            list_id: Some(list),
            children: None,
            deleted: Some(1),
            shared: None,
            replaced: Some(json!({ "id": task.id, "field": field, "at": 1 })),
            ..Default::default()
        });
        (ws, task.id)
    }

    #[test]
    fn replaced_text_goes_back_into_its_item() {
        let (ws, id) = with_replaced("title", "Their title");
        let next = transition(&ws, &json!({ "type": "undo", "id": "lost-1" }), 10).unwrap();
        let t = next.categories[0].lists[0].tasks.iter().find(|t| t.id == id).unwrap();
        assert_eq!(t.title, "Their title");
        assert!(next.trash.is_empty());
        assert_eq!(next.categories[0].lists[0].tasks.len(), ws.categories[0].lists[0].tasks.len());
    }

    #[test]
    fn both_kept_puts_the_given_details() {
        let (ws, id) = with_replaced("details", "Theirs");
        let next = transition(&ws, &json!({ "type": "undo", "id": "lost-1", "values": { "details": "  Mine\n\nTheirs " } }), 10).unwrap();
        let t = next.categories[0].lists[0].tasks.iter().find(|t| t.id == id).unwrap();
        assert_eq!(t.details, "Mine\n\nTheirs");
    }
}

#[cfg(test)]
mod toggle_parent_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_parent_ticks_and_reopens_with_all_its_subtasks() {
        let ws = sample_board(Some("me"));
        let parent = ws.categories[0].lists[0].tasks[0].id.clone();
        let children: Vec<String> = ws.categories[0].lists[0].tasks.iter()
            .filter(|t| t.parent_id.as_deref() == Some(parent.as_str())).map(|t| t.id.clone()).collect();
        assert!(children.len() >= 2);
        // One subtask already done: ticking the parent takes it along too.
        let ws = transition(&ws, &json!({ "type": "task.toggle", "id": children[0] }), 1).unwrap();
        let done = transition(&ws, &json!({ "type": "task.toggle", "id": parent }), 2).unwrap();
        assert!(done.categories[0].lists[0].tasks.iter().all(|t| t.done));
        let open = transition(&done, &json!({ "type": "task.toggle", "id": parent }), 3).unwrap();
        assert!(open.categories[0].lists[0].tasks.iter().all(|t| !t.done));
    }

    #[test]
    fn detached_open_task_with_stale_parent_id_is_not_treated_as_child() {
        let mut ws = sample_board(Some("me"));
        let list_id = ws.categories[0].lists[0].id.clone();
        ws.categories[0].lists[0].tasks = vec![
            Item { id: "parent".into(), title: "Parent".into(), ..Default::default() },
            Item { id: "done-child".into(), title: "Done".into(), done: true, completed_order: Some(1), parent_id: Some("parent".into()), ..Default::default() },
            Item { id: "other".into(), title: "Between".into(), ..Default::default() },
            Item { id: "detached".into(), title: "Detached".into(), parent_id: Some("parent".into()), ..Default::default() },
        ];
        assert_eq!(
            task_children(&ws.categories[0].lists[0].tasks, "parent")
                .iter()
                .map(|t| t.id.as_str())
                .collect::<Vec<_>>(),
            vec!["done-child"]
        );

        let moved = transition(&ws, &json!({ "type": "task.move", "id": "parent", "toListId": list_id, "toIndex": 2 }), 1).unwrap();
        let open_ids: Vec<&str> = moved.categories[0].lists[0].tasks.iter().filter(|t| !t.done).map(|t| t.id.as_str()).collect();
        assert_eq!(open_ids, vec!["other", "detached", "parent"]);

        // Moving the old parent directly above the detached task, or removing the task between them, never re-adopts it.
        let moved_above = transition(&ws, &json!({ "type": "task.move", "id": "parent", "toListId": list_id, "toIndex": 1 }), 1).unwrap();
        assert!(!group_tasks(&moved_above.categories[0].lists[0].tasks).parents.contains_key("detached"));

        let between_deleted = transition(&ws, &json!({ "type": "task.delete", "id": "other" }), 1).unwrap();
        assert!(!group_tasks(&between_deleted.categories[0].lists[0].tasks).parents.contains_key("detached"));

        let between_done = transition(&ws, &json!({ "type": "task.toggle", "id": "other" }), 1).unwrap();
        assert!(!group_tasks(&between_done.categories[0].lists[0].tasks).parents.contains_key("detached"));

        let toggled = transition(&ws, &json!({ "type": "task.toggle", "id": "parent" }), 2).unwrap();
        assert!(!toggled.categories[0].lists[0].tasks.iter().find(|t| t.id == "detached").unwrap().done);

        let deleted = transition(&ws, &json!({ "type": "task.delete", "id": "parent" }), 3).unwrap();
        let remaining: Vec<&str> = deleted.categories[0].lists[0].tasks.iter().map(|t| t.id.as_str()).collect();
        assert_eq!(remaining, vec!["other", "detached"]);
    }

    #[test]
    fn withdraw_next_occurrence_preserves_images_subtasks_and_reminder_edits() {
        let base_now = crate::reminders::ymd_hm_to_epoch_ms(2026, 12, 8, 12, 0);
        let img = json!({
            "id": "11111111-1111-4111-8111-111111111111",
            "key": "k".repeat(43),
            "width": 100,
            "height": 100
        });
        let repeat = json!({ "every": 1, "unit": "week" });
        let make_done = || {
            let mut ws = sample_board(Some("me"));
            let list_id = ws.categories[0].lists[0].id.clone();
            ws.categories[0].lists[0].tasks.clear();
            ws = transition(&ws, &json!({
                "type": "task.add", "listId": list_id, "id": "t1", "title": "Water",
                "reminder": { "date": "2026-12-08", "time": "09:00", "repeat": repeat }
            }), base_now).unwrap();
            ws = transition(&ws, &json!({
                "type": "task.subtask.add", "listId": list_id, "parentId": "t1", "id": "s1", "title": "Step 1"
            }), base_now).unwrap();
            ws = transition(&ws, &json!({
                "type": "task.toggle", "id": "t1", "nextId": "t2", "nextSubtaskIds": ["s2"]
            }), base_now).unwrap();
            (ws, list_id)
        };

        // Untouched next occurrence IS withdrawn on reopen.
        let (done, _) = make_done();
        let reopened = transition(&done, &json!({ "type": "task.toggle", "id": "t1" }), base_now).unwrap();
        assert!(!reopened.categories[0].lists[0].tasks.iter().any(|t| t.id == "t2"));

        // Attached image on next occurrence => kept on reopen.
        let (done, _) = make_done();
        let with_img = transition(&done, &json!({ "type": "task.images", "id": "t2", "images": [img.clone()] }), base_now).unwrap();
        let reopened = transition(&with_img, &json!({ "type": "task.toggle", "id": "t1" }), base_now).unwrap();
        assert!(reopened.categories[0].lists[0].tasks.iter().any(|t| t.id == "t2"));

        // Added subtask on next occurrence => kept on reopen.
        let (done, list_id) = make_done();
        let with_sub = transition(&done, &json!({ "type": "task.subtask.add", "listId": list_id, "parentId": "t2", "id": "s-extra", "title": "Extra" }), base_now).unwrap();
        let reopened = transition(&with_sub, &json!({ "type": "task.toggle", "id": "t1" }), base_now).unwrap();
        assert!(reopened.categories[0].lists[0].tasks.iter().any(|t| t.id == "t2"));
        assert!(reopened.categories[0].lists[0].tasks.iter().any(|t| t.id == "s-extra"));

        // Edited subtask text on next occurrence => kept on reopen.
        let (done, _) = make_done();
        let edited_sub = transition(&done, &json!({ "type": "task.edit", "id": "s2", "title": "Step 1 edited", "details": "" }), base_now).unwrap();
        let reopened = transition(&edited_sub, &json!({ "type": "task.toggle", "id": "t1" }), base_now).unwrap();
        assert!(reopened.categories[0].lists[0].tasks.iter().any(|t| t.id == "s2"));

        // Edited reminder on next occurrence => kept on reopen.
        let (done, _) = make_done();
        let edited_rem = transition(&done, &json!({
            "type": "task.reminder", "id": "t2",
            "reminder": { "date": "2026-12-22", "time": "14:00", "repeat": repeat }
        }), base_now).unwrap();
        let reopened = transition(&edited_rem, &json!({ "type": "task.toggle", "id": "t1" }), base_now).unwrap();
        assert!(reopened.categories[0].lists[0].tasks.iter().any(|t| t.id == "t2"));
    }
}

#[cfg(test)]
mod wave4_core_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn shared_lists_do_not_count_toward_personal_workspace_byte_cap_or_purge_personal_trash() {
        let now = 1_800_000_000_000i64;
        let sid = "11111111-1111-4111-8111-111111111111";
        let owner = "22222222-2222-4222-8222-222222222222";
        let mut ws = sample_board(Some(owner));
        let cat_id = ws.categories[0].id.clone();
        let personal_list_id = ws.categories[0].lists[0].id.clone();

        // ~650 KB personal items + ~120 KB personal trash (< 1 MiB personal total)
        let big = "p".repeat(8_000);
        for i in 0..80 {
            ws.categories[0].lists[0].tasks.push(Item {
                id: format!("pt-{i}"),
                title: format!("Personal {i}"),
                details: big.clone(),
                done: false,
                created: None,
                edited: None,
                completed_order: None,
                parent_id: None,
                reminder: None,
                images: None,
                at: None,
                ..Default::default()
            });
        }
        for i in 0..15 {
            ws.trash.push(TrashEntry {
                kind: "task".to_string(),
                entity: json!({ "id": format!("ptrash-{i}"), "title": format!("Trashed {i}"), "details": big, "done": false }),
                index: 0,
                category_id: Some(cat_id.clone()),
                list_id: Some(personal_list_id.clone()),
                children: None,
                deleted: Some(now - 1000),
                shared: None,
                replaced: None,
                ..Default::default()
            });
        }

        // + ~320 KB hydrated shared list (< 384 KiB shared cap, but combined > 1 MiB)
        let sbig = "s".repeat(8_000);
        let shared_tasks: Vec<Item> = (0..38)
            .map(|i| Item {
                id: format!("st-{i}"),
                title: format!("Shared {i}"),
                details: sbig.clone(),
                done: false,
                created: None,
                edited: None,
                completed_order: None,
                parent_id: None,
                reminder: None,
                images: None,
                at: None,
                ..Default::default()
            })
            .collect();
        let shared_list = List {
            id: "shared-ptr-1".to_string(),
            name: "Shared".to_string(),
            sort_order: None,
            tasks: shared_tasks,
            shared_id: Some(sid.to_string()),
            shared: Some(json!({
                "owner": owner,
                "signingKey": format!("v1.{}", "A".repeat(87)),
                "epoch": 1
            })),
            reminders: None,
            sharing: None,
            unavailable: None,
            ..Default::default()
        };
        ws.categories[0].lists.push(shared_list);

        assert_workspace_limits(&ws).expect("personal + shared within individual caps must pass");
        let dropped = fit_workspace_limits(&mut ws, now).expect("fit_workspace_limits should succeed");
        assert!(dropped.is_empty(), "personal trash must not be purged because of hydrated shared list");
        assert_eq!(ws.trash.len(), 15);
    }

    #[test]
    fn shared_list_exceeding_shared_bytes_errors_with_shared_size_and_only_sheds_its_own_trash() {
        let now = 1_800_000_000_000i64;
        let sid = "11111111-1111-4111-8111-111111111111";
        let owner = "22222222-2222-4222-8222-222222222222";
        let mut ws = sample_board(Some(owner));
        let cat_id = ws.categories[0].id.clone();
        let personal_list_id = ws.categories[0].lists[0].id.clone();

        // Personal trash entry must stay untouched
        ws.trash.push(TrashEntry {
            kind: "task".to_string(),
            entity: json!({ "id": "keep-personal", "title": "Keep personal", "details": "", "done": false }),
            index: 0,
            category_id: Some(cat_id.clone()),
            list_id: Some(personal_list_id),
            children: None,
            deleted: Some(now - 1000),
            shared: None,
            replaced: None,
            ..Default::default()
        });

        let sbig = "s".repeat(9_000);
        let shared_tasks: Vec<Item> = (0..40)
            .map(|i| Item {
                id: format!("st-{i}"),
                title: format!("Shared {i}"),
                details: sbig.clone(),
                done: false,
                created: None,
                edited: None,
                completed_order: None,
                parent_id: None,
                reminder: None,
                images: None,
                at: None,
                ..Default::default()
            })
            .collect();
        ws.categories[0].lists.push(List {
            id: "shared-ptr-1".to_string(),
            name: "Shared".to_string(),
            sort_order: None,
            tasks: shared_tasks,
            shared_id: Some(sid.to_string()),
            shared: Some(json!({
                "owner": owner,
                "signingKey": format!("v1.{}", "A".repeat(87)),
                "epoch": 1
            })),
            reminders: None,
            sharing: None,
            unavailable: None,
            ..Default::default()
        });
        for i in 0..5 {
            ws.trash.push(TrashEntry {
                kind: "task".to_string(),
                entity: json!({ "id": format!("strash-{i}"), "title": format!("Shared trash {i}"), "details": sbig, "done": false }),
                index: 0,
                category_id: Some(cat_id.clone()),
                list_id: Some("shared-ptr-1".to_string()),
                children: None,
                deleted: Some(now - 500 + i as i64),
                shared: Some(sid.to_string()),
                replaced: None,
                ..Default::default()
            });
        }

        let err = assert_workspace_limits(&ws).unwrap_err();
        assert_eq!(err.error_code(), Some("shared-size"));

        let dropped = fit_workspace_limits(&mut ws, now).unwrap();
        assert!(!dropped.is_empty());
        assert!(dropped.iter().all(|e| e.shared.as_deref() == Some(sid)));
        assert!(ws.trash.iter().any(|e| e.shared.is_none()), "personal trash stays intact");
    }

    #[test]
    fn undo_orphaned_list_errors_instead_of_restoring_into_shared_category_zero() {
        let now = 1_800_000_000_000i64;
        let owner = "22222222-2222-4222-8222-222222222222";
        let sc_id = "33333333-3333-4333-8333-333333333333";
        let mut ws = sample_board(Some(owner));
        // Make categories[0] a shared category
        ws.categories[0].shared_category_id = Some(sc_id.to_string());
        ws.categories[0].shared_category = Some(json!({
            "owner": owner,
            "signingKey": format!("v1.{}", "A".repeat(87)),
            "epoch": 1
        }));
        ws.categories[0].lists.clear();

        let personal_cat_id = ws.categories[1].id.clone();
        let personal_list_id = ws.categories[1].lists[0].id.clone();
        ws = transition(&ws, &json!({ "type": "list.delete", "id": personal_list_id }), now).unwrap();
        ws = transition(&ws, &json!({ "type": "category.delete", "id": personal_cat_id }), now + 1).unwrap();

        let err = transition(&ws, &json!({ "type": "undo", "id": personal_list_id }), now + 2).unwrap_err();
        assert!(err.to_string().contains("Restore the containing category or list first"), "got: {err}");
    }

    #[test]
    fn a_task_with_an_image_needs_no_title() {
        let now = 1_700_000_000_000;
        let ws = sample_board(Some("22222222-2222-4222-8222-222222222222"));
        let list_id = ws.categories[0].lists[0].id.clone();
        let image = json!({ "id": "00000000-0000-4000-8000-000000000001", "key": "k".repeat(43), "width": 200, "height": 100 });
        let second = json!({ "id": "00000000-0000-4000-8000-000000000002", "key": "m".repeat(43), "width": 200, "height": 100 });
        let added = transition(&ws, &json!({ "type": "task.add", "id": "photo", "listId": list_id, "title": " ", "images": [image] }), now).unwrap();
        let photo = added.categories[0].lists[0].tasks.iter().find(|t| t.id == "photo").unwrap();
        assert_eq!(photo.title, "Image");
        assert!(validate_state(&added));
        let added_two = transition(&ws, &json!({ "type": "task.add", "id": "photos", "listId": list_id, "title": " ", "images": [image, second] }), now).unwrap();
        let photos = added_two.categories[0].lists[0].tasks.iter().find(|t| t.id == "photos").unwrap();
        assert_eq!(photos.title, "2 images");
        assert!(validate_state(&added_two));
        assert!(transition(&ws, &json!({ "type": "task.add", "listId": list_id, "title": "", "details": "Only text" }), now).is_err());
    }

    #[test]
    fn lists_on_their_way_into_a_shared_category_stay_where_they_were_put() {
        let list = |id: &str| List { id: id.to_string(), ..Default::default() };
        let before = ["films", "a", "books", "games", "b"].map(str::to_string);
        let mut lists = vec![list("a"), list("b"), list("new")];
        put_in_their_places(&before, &mut lists, vec![list("films"), list("books"), list("games")]);
        let order: Vec<&str> = lists.iter().map(|l| l.id.as_str()).collect();
        assert_eq!(order, ["films", "a", "books", "games", "b", "new"]);
    }

    #[test]
    fn undo_restores_an_untitled_note_as_a_note_in_any_list() {
        let now = 1_800_000_000_000i64;
        let mut ws = sample_board(Some("me"));
        let tasks_id = ws.categories[0].lists[0].id.clone();
        ws = transition(&ws, &json!({
            "type": "task.add",
            "listId": tasks_id,
            "kind": "note",
            "id": "untitled-note",
            "title": "",
            "details": "First line\nSecond line"
        }), now).unwrap();
        assert_eq!(ws.version, 8);
        ws = transition(&ws, &json!({ "type": "task.delete", "id": "untitled-note" }), now + 1).unwrap();
        let restored = transition(&ws, &json!({ "type": "undo", "id": "untitled-note" }), now + 3).unwrap();
        let list = restored.categories[0].lists.iter().find(|l| l.id == tasks_id).unwrap();
        let item = list.tasks.iter().find(|t| t.id == "untitled-note").unwrap();
        assert!(is_note(item));
        assert_eq!(item.title, "");
        assert_eq!(item.created, Some(now));
        assert!(validate_state(&restored));
    }

    #[test]
    fn emptying_the_trash_takes_a_shared_lists_deletions_only_when_it_is_named_as_owned() {
        let now = 1_800_000_000_000i64;
        let mut ws = sample_board(Some("me"));
        let list_id = ws.categories[0].lists[0].id.clone();
        ws.trash.clear();
        for id in ["own", "mine", "theirs"] {
            ws = transition(&ws, &json!({ "type": "task.add", "listId": list_id, "id": id, "title": id }), now).unwrap();
            ws = transition(&ws, &json!({ "type": "task.delete", "id": id }), now).unwrap();
        }
        ws.trash[1].shared = Some("s-mine".to_string());
        ws.trash[2].shared = Some("s-theirs".to_string());
        let left = |action: serde_json::Value| -> Vec<String> {
            transition(&ws, &action, now).unwrap().trash.iter().map(|e| e.entity["id"].as_str().unwrap().to_string()).collect()
        };
        assert_eq!(left(json!({ "type": "trash.purge" })), ["mine", "theirs"]);
        assert_eq!(left(json!({ "type": "trash.purge", "owned": ["s-mine"] })), ["theirs"]);
        assert_eq!(left(json!({ "type": "trash.purge", "owned": ["s-mine"], "id": "mine" })), ["own", "theirs"]);
        assert_eq!(left(json!({ "type": "trash.purge", "owned": ["s-mine"], "id": "theirs" })), ["own", "mine", "theirs"]);
    }

    #[test]
    fn task_kind_turns_items_into_each_other_in_place() {
        let now = 1_800_000_000_000i64;
        let ws = sample_board(Some("me"));
        let list = &ws.categories[0].lists[0];
        let (list_id, parent, child) = (list.id.clone(), list.tasks[0].id.clone(), list.tasks[1].id.clone());
        let ws = transition(&ws, &json!({ "type": "task.reminder", "id": parent, "reminder": { "date": "2027-01-01" } }), now).unwrap();

        // Task -> note: the reminder stays, and so do the subtasks, where they are as tasks of their own.
        let noted = transition(&ws, &json!({ "type": "task.kind", "id": parent, "kind": "note" }), now + 1).unwrap();
        let tasks = &noted.categories[0].lists[0].tasks;
        assert!(is_note(&tasks[0]));
        assert_eq!(tasks[0].reminder.as_ref().unwrap().date, "2027-01-01");
        assert_eq!((tasks[0].created, tasks[0].edited), (Some(now + 1), Some(now + 1)));
        assert_eq!(tasks[1].id, child);
        assert_eq!(tasks[1].parent_id, None);
        assert_eq!(noted.version, 11);
        assert!(group_tasks(tasks).parents.is_empty());

        // A note can't take subtasks or completion.
        assert!(transition(&noted, &json!({ "type": "task.subtask.add", "listId": list_id, "parentId": parent, "title": "x" }), now).is_err());
        assert!(transition(&noted, &json!({ "type": "task.toggle", "id": parent }), now).is_err());

        // Its reminder goes once done, and a repeating one moves on to its next time.
        let done = transition(&noted, &json!({ "type": "task.reminder-done", "id": parent }), now).unwrap();
        assert_eq!(done.categories[0].lists[0].tasks[0].reminder, None);
        assert_eq!(done.version, 8);
        let daily = json!({ "date": "2027-01-01", "repeat": { "every": 1, "unit": "day" } });
        let daily = transition(&noted, &json!({ "type": "task.reminder", "id": parent, "reminder": daily }), now).unwrap();
        let next = transition(&daily, &json!({ "type": "task.reminder-done", "id": parent }), now).unwrap();
        assert!(next.categories[0].lists[0].tasks[0].reminder.as_ref().unwrap().date.as_str() > "2027-01-01");

        // Note -> task, an untitled one taking the first line of its text, and an image-only one "Image".
        let blank = transition(&noted, &json!({ "type": "task.edit", "id": parent, "title": "", "details": "Line one\nLine two" }), now + 2).unwrap();
        let tasked = transition(&blank, &json!({ "type": "task.kind", "id": parent, "kind": "task" }), now + 3).unwrap();
        let t = &tasked.categories[0].lists[0].tasks[0];
        assert!(!is_note(t));
        assert_eq!((t.title.as_str(), t.details.as_str()), ("Line one", "Line two"));
        assert_eq!((t.created, t.edited), (None, None));
        assert_eq!(tasked.version, 8, "the starter's other notes still need version 8");
    }

    #[test]
    fn moving_a_note_between_a_task_and_its_subtasks_puts_it_after_them() {
        let now = 1_800_000_000_000i64;
        let ws = sample_board(Some("me"));
        let list_id = ws.categories[0].lists[0].id.clone();
        let parent = ws.categories[0].lists[0].tasks[0].id.clone();
        let ws = transition(&ws, &json!({ "type": "task.add", "listId": list_id, "kind": "note", "id": "n1", "title": "Note", "last": true }), now).unwrap();
        let moved = transition(&ws, &json!({ "type": "task.move", "id": "n1", "listId": list_id, "toIndex": 1 }), now).unwrap();
        let ids: Vec<&str> = moved.categories[0].lists[0].tasks.iter().map(|t| t.id.as_str()).collect();
        assert_eq!(ids[4], "n1");
        // A task can't be put under a note.
        let under = transition(&moved, &json!({ "type": "task.move", "id": parent, "listId": list_id, "parentId": "n1", "last": true }), now).unwrap();
        let p = under.categories[0].lists[0].tasks.iter().find(|t| t.id == parent).unwrap();
        assert_eq!(p.parent_id, None);
        // Moving into another list keeps the kind.
        let other = ws.categories[0].lists[1].id.clone();
        let across = transition(&ws, &json!({ "type": "task.move", "id": "n1", "listId": other }), now).unwrap();
        assert!(is_note(&across.categories[0].lists[1].tasks[0]));
    }

    #[test]
    fn a_subtask_moved_under_its_own_parent_stays_its_subtask() {
        let now = 1_800_000_000_000i64;
        let ws = sample_board(Some("me"));
        let list_id = ws.categories[0].lists[0].id.clone();
        let mut ws = transition(&ws, &json!({ "type": "task.add", "listId": list_id, "id": "p", "title": "Parent", "first": true }), now).unwrap();
        for action in [
            json!({ "type": "task.subtask.add", "listId": list_id, "parentId": "p", "id": "ticked", "title": "Ticked" }),
            json!({ "type": "task.toggle", "id": "ticked" }),
            json!({ "type": "task.subtask.add", "listId": list_id, "parentId": "p", "id": "new", "title": "New" }),
        ] {
            ws = transition(&ws, &action, now).unwrap();
        }
        // A completed subtask put below an open one (the task page's drag).
        let moved = transition(&ws, &json!({ "type": "task.move", "id": "ticked", "listId": list_id, "parentId": "p", "after": "new" }), now).unwrap();
        let children: Vec<&str> = moved.categories[0].lists[0]
            .tasks
            .iter()
            .filter(|t| t.parent_id.as_deref() == Some("p"))
            .map(|t| t.id.as_str())
            .collect();
        assert_eq!(children, ["new", "ticked"]);
        // Taken out from under it, it is a task of its own.
        let out = transition(&moved, &json!({ "type": "task.move", "id": "new", "listId": list_id, "last": true }), now).unwrap();
        assert_eq!(out.categories[0].lists[0].tasks.iter().find(|t| t.id == "new").unwrap().parent_id, None);
    }

    // What Android's Undo sends after a task is turned into a note (MainActivity kindRestore).
    #[test]
    fn undoing_a_turn_into_a_note_gives_back_completed_subtasks() {
        let now = 1_800_000_000_000i64;
        let start = sample_board(Some("me"));
        let l = start.categories[0].lists[0].id.clone();
        let run = |ws: &Workspace, actions: &[serde_json::Value]| {
            actions.iter().fold(ws.clone(), |ws, action| transition(&ws, action, now).unwrap())
        };
        let toggle = |id: &str| json!({ "type": "task.toggle", "id": id });
        let kind = |id: &str, kind: &str| json!({ "type": "task.kind", "id": id, "kind": kind });
        let under = |id: &str, after: &str| json!({ "type": "task.move", "id": id, "listId": l, "parentId": "p", "after": after });
        let parent_of = |ws: &Workspace, id: &str| ws.categories[0].lists[0].tasks.iter().find(|t| t.id == id).unwrap().parent_id.clone();
        let ws = run(&start, &[
            json!({ "type": "task.add", "listId": l, "id": "p", "title": "Parent", "first": true }),
            json!({ "type": "task.subtask.add", "listId": l, "parentId": "p", "id": "a", "title": "A" }),
            json!({ "type": "task.subtask.add", "listId": l, "parentId": "p", "id": "b", "title": "B" }),
            json!({ "type": "task.add", "listId": l, "id": "other", "title": "Other", "last": true }),
            toggle("a"),
        ]);
        // An open task with a completed subtask.
        let undone = run(&ws, &[kind("p", "note"), kind("p", "task"), under("a", "p"), under("b", "a")]);
        assert_eq!((parent_of(&undone, "a").as_deref(), parent_of(&undone, "b").as_deref()), (Some("p"), Some("p")));
        // A completed task, with another completed since: its subtasks come back grouped under it.
        let ws = run(&ws, &[toggle("p"), toggle("other")]);
        let undone = run(&ws, &[kind("p", "note"), kind("p", "task"), under("a", "p"), under("b", "a"), toggle("p")]);
        let parents = group_tasks(&undone.categories[0].lists[0].tasks).parents;
        assert!(parents.contains_key("a") && parents.contains_key("b"));
        // A completed subtask.
        let undone = run(&ws, &[kind("a", "note"), kind("a", "task"), toggle("a"), under("a", "p")]);
        assert_eq!(parent_of(&undone, "a").as_deref(), Some("p"));
        // Tasks still nest one level deep.
        let nested = run(&ws, &[json!({ "type": "task.move", "id": "other", "listId": l, "parentId": "a", "after": "a" })]);
        assert_eq!(parent_of(&nested, "other"), None);
    }

    #[test]
    fn old_notes_lists_are_converted_on_load() {
        let ws = sample_board(Some("me"));
        let mut raw = serde_json::to_value(&ws).unwrap();
        raw["version"] = json!(7);
        let list = &mut raw["categories"][0]["lists"][2];
        list["kind"] = json!("notes");
        list["sortOrder"] = json!("reminder");
        for t in list["tasks"].as_array_mut().unwrap() {
            t.as_object_mut().unwrap().remove("kind");
            t["done"] = json!(true);
        }
        let list_id = list["id"].clone();
        raw["trash"] = json!([{
            "kind": "task", "entity": { "id": "gone", "title": "", "details": "Body", "done": false, "reminder": { "date": "2027-01-01" } },
            "index": 0, "categoryId": raw["categories"][0]["id"], "listId": list_id, "deleted": 1
        }]);
        let parsed: Workspace = serde_json::from_value(raw).unwrap();
        assert!(!validate_state(&parsed));
        let ws = normalize_workspace(parsed).unwrap();
        let list = &ws.categories[0].lists[2];
        assert!(list.extra.get("kind").is_none());
        assert_eq!(list.sort_order, None);
        assert!(list.tasks.iter().all(|t| is_note(t) && !t.done && t.created.is_none()));
        assert_eq!(ws.trash[0].entity["kind"], json!("note"));
        assert!(ws.trash[0].entity.get("reminder").is_none());
        assert_eq!(ws.version, 8);
    }

    #[test]
    fn task_add_edit_subtask_reject_oversized_text_and_invalid_reminder() {
        let now = 1_800_000_000_000i64;
        let ws = sample_board(Some("me"));
        let list_id = ws.categories[0].lists[0].id.clone();
        let task_id = ws.categories[0].lists[0].tasks[0].id.clone();
        let long_title = "t".repeat(TITLE_LIMIT + 1);
        let long_details = "d".repeat(DETAILS_LIMIT + 1);

        assert!(transition(&ws, &json!({ "type": "task.add", "listId": list_id, "title": long_title }), now).is_err());
        assert!(transition(&ws, &json!({ "type": "task.add", "listId": list_id, "title": "Ok", "details": long_details }), now).is_err());
        assert!(transition(&ws, &json!({ "type": "task.subtask.add", "listId": list_id, "parentId": task_id, "title": long_title }), now).is_err());
        assert!(transition(&ws, &json!({ "type": "task.subtask.add", "listId": list_id, "parentId": task_id, "title": "Ok", "details": long_details }), now).is_err());
        assert!(transition(&ws, &json!({ "type": "task.edit", "id": task_id, "title": long_title }), now).is_err());
        assert!(transition(&ws, &json!({ "type": "task.edit", "id": task_id, "details": long_details }), now).is_err());

        // Invalid reminder (every = 1000 > 999) must error rather than silently dropping the reminder
        assert!(transition(&ws, &json!({
            "type": "task.add",
            "listId": list_id,
            "title": "Pay rent",
            "reminder": { "date": "2027-01-01", "repeat": { "every": 1000, "unit": "day" } }
        }), now).is_err());
        assert!(transition(&ws, &json!({
            "type": "task.add",
            "listId": list_id,
            "title": "Pay rent",
            "reminder": { "date": "2027-01-01", "repeat": { "every": 1, "unit": "day", "weekdays": [1] } }
        }), now).is_err());
    }

    #[test]
    fn unknown_fields_survive_serde_and_transition() {
        let now = 1_800_000_000_000i64;
        let base = sample_board(Some("me"));
        let mut raw = serde_json::to_value(&base).unwrap();
        raw["futureWorkspaceFlag"] = json!(true);
        raw["categories"][0]["futureCatTag"] = json!("vip");
        raw["categories"][0]["lists"][0]["futureListPref"] = json!({ "density": "compact" });
        raw["categories"][0]["lists"][0]["tasks"][0]["futureItemMeta"] = json!(42);
        raw["trash"] = json!([{
            "kind": "task",
            "entity": { "id": "t-extra", "title": "Gone", "details": "", "done": false },
            "index": 0,
            "categoryId": raw["categories"][0]["id"],
            "listId": raw["categories"][0]["lists"][0]["id"],
            "deleted": now,
            "futureTrashTag": "v8"
        }]);

        let ws: Workspace = serde_json::from_value(raw).unwrap();
        let next = transition(&ws, &json!({ "type": "task.edit", "id": ws.categories[0].lists[0].tasks[0].id, "title": "Updated" }), now + 1).unwrap();
        let out = serde_json::to_value(&next).unwrap();
        assert_eq!(out["futureWorkspaceFlag"], json!(true));
        assert_eq!(out["categories"][0]["futureCatTag"], json!("vip"));
        assert_eq!(out["categories"][0]["lists"][0]["futureListPref"], json!({ "density": "compact" }));
        assert_eq!(out["categories"][0]["lists"][0]["tasks"][0]["futureItemMeta"], json!(42));
        assert_eq!(out["trash"][0]["futureTrashTag"], json!("v8"));
        assert_eq!(
            crate::backup::serialized_backup_len(&next).unwrap(),
            crate::backup::serialize_backup(&next).unwrap().len()
        );
    }

    #[test]
    fn task_images_remove_id_preserves_concurrently_added_images() {
        let now = 1_800_000_000_000i64;
        let ws = sample_board(Some("me"));
        let task_id = ws.categories[0].lists[0].tasks[0].id.clone();
        let img1 = ImageRef {
            id: "11111111-1111-4111-8111-111111111111".into(),
            key: crate::crypto::base64url(&[1u8; 32]),
            width: 100,
            height: 100,
        };
        let img2 = ImageRef {
            id: "22222222-2222-4222-8222-222222222222".into(),
            key: crate::crypto::base64url(&[2u8; 32]),
            width: 200,
            height: 200,
        };
        let ws = transition(&ws, &json!({ "type": "task.images", "id": task_id, "images": [img1.clone(), img2.clone()] }), now).unwrap();
        let next = transition(&ws, &json!({ "type": "task.images", "id": task_id, "removeId": img1.id }), now + 1).unwrap();
        let imgs = next.categories[0].lists[0].tasks[0].images.as_ref().unwrap();
        assert_eq!(imgs.len(), 1);
        assert_eq!(imgs[0].id, img2.id);

        // Undo puts it back where it was; without a place, or one past the end, it goes last.
        for (index, order) in [(Some(0), [&img1.id, &img2.id]), (Some(9), [&img2.id, &img1.id]), (None, [&img2.id, &img1.id])] {
            let mut add = json!({ "type": "task.images", "id": task_id, "add": img1.clone() });
            if let Some(index) = index {
                add["index"] = json!(index);
            }
            let restored = transition(&next, &add, now + 2).unwrap();
            let ids: Vec<_> = restored.categories[0].lists[0].tasks[0].images.as_ref().unwrap().iter().map(|i| &i.id).collect();
            assert_eq!(ids, order);
        }

        // Removing the last image on an otherwise empty note is still rejected.
        let notes_id = next.categories[0].lists[2].id.clone();
        let note_only_img = transition(&next, &json!({
            "type": "task.add",
            "listId": notes_id,
            "kind": "note",
            "id": "photo-only",
            "title": "",
            "details": "",
            "images": [img1.clone()]
        }), now + 2).unwrap();
        assert!(transition(&note_only_img, &json!({ "type": "task.images", "id": "photo-only", "removeId": img1.id }), now + 3).is_err());
    }
}

#[cfg(test)]
mod archived_category_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn archiving_keeps_a_category_in_place_moves_the_selection_and_asks_for_version_9() {
        let now = 1_800_000_000_000i64;
        let ws = sample_board(Some("me"));
        let ids: Vec<String> = ws.categories.iter().map(|c| c.id.clone()).collect();
        let archived = transition(&ws, &json!({ "type": "category.archive", "id": ids[0] }), now).unwrap();
        assert_eq!(archived.categories[0].archived_at, Some(now));
        assert_eq!(archived.categories.iter().map(|c| c.id.clone()).collect::<Vec<_>>(), ids);
        assert_eq!(archived.selected_id.as_deref(), Some(ids[1].as_str()));
        assert_eq!(archived.version, 9);
        assert!(validate_state(&archived));
        let json = serde_json::to_value(&archived).unwrap();
        assert_eq!(json["categories"][0]["archivedAt"], json!(now));

        let back = transition(&archived, &json!({ "type": "category.unarchive", "id": ids[0] }), now + 1).unwrap();
        assert_eq!(back.categories[0].archived_at, None);
        assert!(back.version < 9);
    }

    #[test]
    fn the_last_category_in_use_cannot_be_archived_and_a_deleted_one_comes_back_in_use() {
        let now = 1_800_000_000_000i64;
        let mut ws = sample_board(Some("me"));
        let ids: Vec<String> = ws.categories.iter().map(|c| c.id.clone()).collect();
        ws = transition(&ws, &json!({ "type": "category.archive", "id": ids[1] }), now).unwrap();
        ws = transition(&ws, &json!({ "type": "category.archive", "id": ids[2] }), now).unwrap();
        assert!(transition(&ws, &json!({ "type": "category.archive", "id": ids[0] }), now).is_err());

        ws = transition(&ws, &json!({ "type": "category.delete", "id": ids[1] }), now + 1).unwrap();
        assert!(ws.trash.last().unwrap().entity.get("archivedAt").is_none());
        ws = transition(&ws, &json!({ "type": "undo", "id": ids[1] }), now + 2).unwrap();
        let restored = ws.categories.iter().find(|c| c.id == ids[1]).unwrap();
        assert_eq!(restored.archived_at, None);
    }

    #[test]
    fn archiving_a_list_asks_for_version_10_and_category_archive_absorbs_it() {
        let now = 1_800_000_000_000i64;
        let ws = sample_board(Some("me"));
        let cat_id = ws.categories[1].id.clone();
        let list_id = ws.categories[1].lists[0].id.clone();

        let archived = transition(&ws, &json!({ "type": "list.archive", "id": list_id }), now).unwrap();
        assert_eq!(archived.categories[1].lists[0].archived_at, Some(now));
        assert_eq!(archived.version, 10);
        assert!(validate_state(&archived));

        // Archiving the category absorbs the archived list, and unarchiving brings all lists back.
        let cat_archived = transition(&archived, &json!({ "type": "category.archive", "id": cat_id }), now + 1).unwrap();
        assert_eq!(cat_archived.categories[1].archived_at, Some(now + 1));
        assert_eq!(cat_archived.categories[1].lists[0].archived_at, None);
        assert_eq!(cat_archived.version, 9);

        let cat_back = transition(&cat_archived, &json!({ "type": "category.unarchive", "id": cat_id }), now + 2).unwrap();
        assert_eq!(cat_back.categories[1].archived_at, None);
        assert_eq!(cat_back.categories[1].lists[0].archived_at, None);
        assert!(cat_back.version < 9);

        // Deleting an archived list clears archivedAt in trash.
        let deleted = transition(&archived, &json!({ "type": "list.delete", "id": list_id }), now + 3).unwrap();
        assert!(deleted.trash.last().unwrap().entity.get("archivedAt").is_none());
        assert!(deleted.version < 10);
    }

    #[test]
    fn turning_a_title_only_task_without_images_into_a_note_moves_title_to_details() {
        let now = 1_800_000_000_000i64;
        let ws = sample_board(Some("me"));
        let list_id = ws.categories[0].lists[0].id.clone();
        let added = transition(
            &ws,
            &json!({ "type": "task.add", "id": "tonly", "listId": list_id, "title": "Quick thought", "details": "" }),
            now,
        )
        .unwrap();
        let noted = transition(&added, &json!({ "type": "task.kind", "id": "tonly", "kind": "note" }), now + 1).unwrap();
        let note = noted.categories[0].lists[0].tasks.iter().find(|t| t.id == "tonly").unwrap();
        assert_eq!(note.kind.as_deref(), Some("note"));
        assert_eq!(note.title, "");
        assert_eq!(note.details, "Quick thought");

        let back = transition(&noted, &json!({ "type": "task.kind", "id": "tonly", "kind": "task" }), now + 2).unwrap();
        let task = back.categories[0].lists[0].tasks.iter().find(|t| t.id == "tonly").unwrap();
        assert_eq!(task.kind, None);
        assert_eq!(task.title, "Quick thought");
        assert_eq!(task.details, "");
    }
}
