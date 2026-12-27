use super::*;
use crate::model::{Item, List, TrashEntry, MAX_IMAGES_PER_ITEM};
use serde_json::{json, Value};

fn make_item(id: &str, details: &str) -> Value {
    json!({ "id": id, "title": id, "details": details, "done": false })
}

#[test]
fn overflow_with_edited_existing_items_returns_none_content() {
    let now = 1_800_000_000_000i64;
    let big = "x".repeat(9_000);
    let base_tasks: Vec<Value> = (0..20).map(|i| make_item(&format!("a{i}"), &big)).collect();
    let base = json!({ "version": 1, "name": "Groceries", "tasks": base_tasks, "trash": [] });

    let mut cloud_tasks = base_tasks.clone();
    for i in 0..23 {
        cloud_tasks.push(make_item(&format!("c{i}"), &big));
    }
    let cloud_list: List =
        serde_json::from_value(json!({ "id": "l", "name": "Groceries", "tasks": cloud_tasks })).unwrap();
    let cloud = stamp_shared_list(Some(&base), &cloud_list, &[], now + 5);

    // Device only edits existing items (growing details past 384 KiB).
    let big_edit = "e".repeat(10_000);
    let mut dev_tasks = base_tasks.clone();
    for (i, slot) in dev_tasks.iter_mut().take(10).enumerate() {
        *slot = make_item(&format!("a{i}"), &big_edit);
    }
    let dev_list: List =
        serde_json::from_value(json!({ "id": "l", "name": "Groceries", "tasks": dev_tasks })).unwrap();
    let device = stamp_shared_list(Some(&base), &dev_list, &[], now + 6);

    let merged = merge_shared_list(Some(&base), &device, &cloud, now + 10);
    assert!(
        merged.content.is_none(),
        "existing-item edits overflowing must return content: None"
    );
    assert!(merged.overflow.is_empty());

    // Crowded 500-item list: editing an existing item + adding a new item returns content: None.
    let crowded_tasks: Vec<Value> = (0..499).map(|i| make_item(&format!("t{i}"), "")).collect();
    let crowded = json!({ "version": 1, "name": "Groceries", "tasks": crowded_tasks, "trash": [] });
    let mut c1_tasks = crowded_tasks.clone();
    c1_tasks.push(make_item("theirs", ""));
    let c1_list: List =
        serde_json::from_value(json!({ "id": "l", "name": "Groceries", "tasks": c1_tasks })).unwrap();
    let cloud_one = stamp_shared_list(Some(&crowded), &c1_list, &[], now + 5);

    let mut d1_tasks = crowded_tasks.clone();
    d1_tasks[0] = json!({ "id": "t0", "title": "Edited!", "details": "", "done": false });
    d1_tasks.push(make_item("mine", ""));
    let d1_list: List =
        serde_json::from_value(json!({ "id": "l", "name": "Groceries", "tasks": d1_tasks })).unwrap();
    let dev_edited = stamp_shared_list(Some(&crowded), &d1_list, &[], now + 6);

    let merged2 = merge_shared_list(Some(&crowded), &dev_edited, &cloud_one, now + 10);
    assert!(merged2.content.is_none());
    assert!(merged2.overflow.is_empty());

    // Purely newly added items without existing edits still return content: Some(cloud) + overflow.
    let mut d2_tasks = crowded_tasks;
    d2_tasks.push(make_item("only-added", ""));
    let d2_list: List =
        serde_json::from_value(json!({ "id": "l", "name": "Groceries", "tasks": d2_tasks })).unwrap();
    let dev_added_only = stamp_shared_list(Some(&crowded), &d2_list, &[], now + 6);
    let merged3 = merge_shared_list(Some(&crowded), &dev_added_only, &cloud_one, now + 10);
    assert_eq!(merged3.content.as_ref(), Some(&cloud_one));
    assert_eq!(merged3.overflow.len(), 1);
    assert_eq!(merged3.overflow[0].id, "only-added");
}

#[test]
fn shedding_the_only_trashed_note_leaves_version_one() {
    let now = 1_800_000_000_000i64;
    let big = "x".repeat(9_000);
    let tasks: Vec<Value> = (0..40).map(|i| make_item(&format!("a{i}"), &big)).collect();
    let note = json!({ "id": "n1", "kind": "note", "title": "", "details": "y".repeat(40_000), "done": false });
    let content = json!({
        "version": 2, "name": "Groceries", "tasks": tasks,
        "trash": [{ "kind": "task", "entity": note, "deleted": now - 1_000 }],
    });
    assert!(!shared_list_fits(&content));
    let merged = merge_shared_list(Some(&content), &content, &content, now);
    let out = merged.content.expect("fits once the trash is shed");
    assert_eq!(out["trash"].as_array().map(|a| a.len()), Some(0));
    assert_eq!(out["version"], json!(1));
}

#[test]
fn stamp_shared_list_strips_board_metadata_and_reminders_from_trash() {
    let now = 1_800_000_000_000i64;
    let sid = "11111111-1111-4111-8111-111111111111";
    let prev = json!({
        "version": 1,
        "name": "Groceries",
        "tasks": [{ "id": "t1", "title": "Milk", "details": "", "done": false, "at": { "_": now } }],
        "trash": [{
            "kind": "task",
            "entity": { "id": "d1", "title": "Deleted", "details": "", "done": false },
            "index": 0,
            "deleted": now
        }]
    });
    let board_list = List {
        id: "board-list".to_string(),
        name: "Groceries".to_string(),
        sort_order: None,
        tasks: vec![Item {
            id: "t1".to_string(),
            title: "Milk".to_string(),
            details: String::new(),
            done: false,
            created: None,
            edited: None,
            completed_order: None,
            parent_id: None,
            reminder: Some(serde_json::from_value(json!({ "date": "2031-05-06" })).unwrap()),
            images: None,
            at: None,
            ..Default::default()
        }],
        shared_id: Some(sid.to_string()),
        shared: None,
        reminders: None,
        sharing: None,
        unavailable: None,
        ..Default::default()
    };
    let board_trash = vec![TrashEntry {
        kind: "task".to_string(),
        entity: json!({
            "id": "d1",
            "title": "Deleted",
            "details": "",
            "done": false,
            "reminder": { "date": "2031-05-07" }
        }),
        index: 0,
        category_id: Some("cat-1".to_string()),
        list_id: Some("board-list".to_string()),
        children: Some(vec![Item {
            id: "c1".to_string(),
            title: "Sub".to_string(),
            details: String::new(),
            done: false,
            created: None,
            edited: None,
            completed_order: None,
            parent_id: Some("d1".to_string()),
            reminder: Some(serde_json::from_value(json!({ "date": "2031-05-08" })).unwrap()),
            images: None,
            at: None,
            ..Default::default()
        }]),
        deleted: Some(now),
        shared: Some(sid.to_string()),
        replaced: None,
        ..Default::default()
    }];
    let stamped = stamp_shared_list(Some(&prev), &board_list, &board_trash, now + 10);
    let trash_entry = &stamped["trash"][0];
    assert!(trash_entry.get("categoryId").is_none());
    assert!(trash_entry.get("listId").is_none());
    assert!(trash_entry.get("shared").is_none());
    assert!(trash_entry["entity"].get("reminder").is_none());
    assert!(trash_entry["children"][0].get("reminder").is_none());

    // When trash matches previous (without children), stamped equals prev cleanly
    let clean_board_trash = vec![TrashEntry {
        kind: "task".to_string(),
        entity: json!({ "id": "d1", "title": "Deleted", "details": "", "done": false }),
        index: 0,
        category_id: Some("cat-1".to_string()),
        list_id: Some("board-list".to_string()),
        children: None,
        deleted: Some(now),
        shared: Some(sid.to_string()),
        replaced: None,
        ..Default::default()
    }];
    let stamped_same = stamp_shared_list(Some(&prev), &board_list, &clean_board_trash, now + 10);
    assert_eq!(stamped_same, prev);
}

#[test]
fn merge_shared_list_unions_concurrent_images() {
    let now = 1_800_000_000_000i64;
    let img = |id: &str| {
        json!({
            "id": id,
            "key": "k".repeat(43),
            "width": 100,
            "height": 100
        })
    };
    let i0 = img("00000000-0000-4000-8000-000000000000");
    let i1 = img("00000000-0000-4000-8000-000000000001");
    let i2 = img("00000000-0000-4000-8000-000000000002");

    let base = json!({
        "version": 1,
        "name": "Groceries",
        "tasks": [{ "id": "milk", "title": "milk", "details": "", "done": false, "images": [i0], "at": { "_": now } }],
        "trash": []
    });
    let device_add = json!({
        "version": 1,
        "name": "Groceries",
        "tasks": [{ "id": "milk", "title": "milk", "details": "", "done": false, "images": [i0, i1], "at": { "_": now, "images": now + 10 } }],
        "trash": []
    });
    let cloud_add = json!({
        "version": 1,
        "name": "Groceries",
        "tasks": [{ "id": "milk", "title": "milk", "details": "", "done": false, "images": [i0, i2], "at": { "_": now, "images": now + 20 } }],
        "trash": []
    });
    let m1 = merge_shared_list(Some(&base), &device_add, &cloud_add, now + 30);
    let m2 = merge_shared_list(Some(&base), &cloud_add, &device_add, now + 30);
    let imgs1: Vec<String> = m1.content.as_ref().unwrap()["tasks"][0]["images"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| x["id"].as_str().unwrap().to_string())
        .collect();
    let imgs2: Vec<String> = m2.content.as_ref().unwrap()["tasks"][0]["images"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| x["id"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(
        imgs1,
        vec![
            "00000000-0000-4000-8000-000000000000",
            "00000000-0000-4000-8000-000000000002",
            "00000000-0000-4000-8000-000000000001",
        ]
    );
    assert_eq!(imgs1, imgs2);

    // One deletes base photo while the other adds a new photo
    let device_del = json!({
        "version": 1,
        "name": "Groceries",
        "tasks": [{ "id": "milk", "title": "milk", "details": "", "done": false, "at": { "_": now, "images": now + 10 } }],
        "trash": []
    });
    let m3 = merge_shared_list(Some(&base), &device_del, &cloud_add, now + 30);
    let imgs3 = m3.content.as_ref().unwrap()["tasks"][0]["images"]
        .as_array()
        .unwrap();
    assert_eq!(imgs3.len(), 1);
    assert_eq!(imgs3[0]["id"], "00000000-0000-4000-8000-000000000002");

    // Cap at MAX_IMAGES_PER_ITEM
    let empty_base = json!({
        "version": 1, "name": "Groceries",
        "tasks": [{ "id": "milk", "title": "milk", "details": "", "done": false, "at": { "_": now } }],
        "trash": []
    });
    let make_imgs = |prefix: u8| -> Vec<Value> {
        (0..6)
            .map(|n| img(&format!("{prefix}0000000-0000-4000-8000-00000000000{n}")))
            .collect()
    };
    let dev_many = json!({
        "version": 1, "name": "Groceries",
        "tasks": [{ "id": "milk", "title": "milk", "details": "", "done": false, "images": make_imgs(1), "at": { "_": now, "images": now + 10 } }],
        "trash": []
    });
    let cloud_many = json!({
        "version": 1, "name": "Groceries",
        "tasks": [{ "id": "milk", "title": "milk", "details": "", "done": false, "images": make_imgs(2), "at": { "_": now, "images": now + 20 } }],
        "trash": []
    });
    let capped = merge_shared_list(Some(&empty_base), &dev_many, &cloud_many, now + 30);
    assert_eq!(
        capped.content.as_ref().unwrap()["tasks"][0]["images"]
            .as_array()
            .unwrap()
            .len(),
        MAX_IMAGES_PER_ITEM
    );
}
