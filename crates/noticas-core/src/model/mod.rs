pub mod transition;
pub mod types;
pub mod validation;

pub use transition::*;
pub use types::*;
pub use validation::*;

#[cfg(test)]
use crate::seeded::ImageRef;

#[cfg(test)]
mod replaced_undo_tests {
    use super::*;
    use serde_json::json;

    fn with_replaced(field: &str, lost: &str) -> (Workspace, String) {
        let mut ws = initial_state(Some("me"));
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
        let ws = initial_state(Some("me"));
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
            let mut ws = initial_state(Some("me"));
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
        let mut ws = initial_state(Some(owner));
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
            kind: None,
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
        let mut ws = initial_state(Some(owner));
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
            kind: None,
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
        let mut ws = initial_state(Some(owner));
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
    fn undo_task_applies_fit_to_list_after_kind_conversion() {
        let now = 1_800_000_000_000i64;
        let mut ws = initial_state(Some("me"));
        let notes_id = ws.categories[0].lists[2].id.clone();
        ws = transition(&ws, &json!({
            "type": "task.add",
            "listId": notes_id,
            "id": "untitled-note",
            "title": "",
            "details": "First line becomes title\nSecond line stays"
        }), now).unwrap();
        ws = transition(&ws, &json!({ "type": "task.delete", "id": "untitled-note" }), now + 1).unwrap();
        ws = transition(&ws, &json!({ "type": "list.kind", "id": notes_id, "kind": "tasks" }), now + 2).unwrap();

        let restored = transition(&ws, &json!({ "type": "undo", "id": "untitled-note" }), now + 3)
            .expect("restoring an untitled note into a converted task list must fit_to_list cleanly");
        let list = restored.categories[0].lists.iter().find(|l| l.id == notes_id).unwrap();
        let item = list.tasks.iter().find(|t| t.id == "untitled-note").unwrap();
        assert_eq!(item.title, "First line becomes title");
        assert_eq!(item.details, "Second line stays");
        assert!(validate_state(&restored));
    }

    #[test]
    fn task_add_edit_subtask_reject_oversized_text_and_invalid_reminder() {
        let now = 1_800_000_000_000i64;
        let ws = initial_state(Some("me"));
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
        let base = initial_state(Some("me"));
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
        let ws = initial_state(Some("me"));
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

        // Removing the last image on an otherwise empty note is still rejected.
        let notes_id = next.categories[0].lists[2].id.clone();
        let note_only_img = transition(&next, &json!({
            "type": "task.add",
            "listId": notes_id,
            "id": "photo-only",
            "title": "",
            "details": "",
            "images": [img1.clone()]
        }), now + 2).unwrap();
        assert!(transition(&note_only_img, &json!({ "type": "task.images", "id": "photo-only", "removeId": img1.id }), now + 3).is_err());
    }
}
