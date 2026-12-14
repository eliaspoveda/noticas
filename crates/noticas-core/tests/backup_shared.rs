use noticas_core::backup::{
    create_backup_file_with_shared, own_workspace, parse_backup_with_shared, read_backup_file, restored_workspace,
    serialize_backup_with_shared, shared_lists_for_backup, with_backup_shared_lists, FROM_BACKUP,
};
use noticas_core::CoreError;
use noticas_core::model::{initial_state, validate_state, Category, Item, List};
use serde_json::json;

const OWNER: &str = "11111111-1111-4111-8111-111111111111";
const SHARED: &str = "22222222-2222-4222-8222-222222222222";
const CATEGORY: &str = "33333333-3333-4333-8333-333333333333";

fn item(id: &str, parent: Option<&str>) -> Item {
    serde_json::from_value(json!({ "id": id, "title": id, "details": "", "done": false })).map(|mut i: Item| {
        i.parent_id = parent.map(str::to_string);
        i
    }).unwrap()
}

fn board(tasks: Vec<Item>) -> noticas_core::model::Workspace {
    let key = format!("v1.{}", "A".repeat(87));
    let mut ws = initial_state(Some(OWNER));
    ws.categories.push(Category {
        id: "family".into(),
        name: "Family".into(),
        icon: None,
        lists: vec![List {
            id: "pointer".into(),
            name: "Baby".into(),
            kind: None,
            sort_order: None,
            tasks,
            shared_id: Some(SHARED.into()),
            shared: Some(json!({ "owner": OWNER, "signingKey": key, "epoch": 1, "category": CATEGORY })),
            reminders: None,
            sharing: None,
            unavailable: None,
        }],
        shared_category_id: Some(CATEGORY.into()),
        shared_category: Some(json!({ "owner": OWNER, "signingKey": key, "epoch": 1 })),
        sharing: None,
    });
    ws
}

#[test]
fn a_lost_shared_list_comes_back_from_a_backup_as_a_list_of_ones_own() {
    let before = board(vec![item("a", None), item("b", Some("a"))]);
    let shared = shared_lists_for_backup(&before);
    assert_eq!(shared.len(), 1);
    let file = create_backup_file_with_shared(&own_workspace(&before), &shared, 0, |_| None).unwrap();
    let backup = read_backup_file(&file.bytes).unwrap();
    assert_eq!(backup.shared.len(), 1);

    let now = board(Vec::new());
    let restored = restored_workspace(&backup.workspace, &now).unwrap();
    let (ws, added, skipped) = with_backup_shared_lists(restored, &backup.shared, &now);
    assert_eq!((added, skipped), (1, 0));
    assert!(validate_state(&ws));
    let shared_cat = ws.categories.iter().find(|c| c.shared_category_id.is_some()).unwrap();
    assert!(shared_cat.lists[0].tasks.is_empty(), "the shared list is left as it is");
    let copy = ws.categories.iter().find(|c| c.name == "Family" && c.shared_category_id.is_none()).unwrap().lists[0].clone();
    assert_eq!(copy.name, format!("Baby{FROM_BACKUP}"));
    assert!(copy.shared_id.is_none());
    assert_eq!(copy.tasks.iter().map(|t| t.title.as_str()).collect::<Vec<_>>(), ["a", "b"]);
    assert_ne!(copy.tasks[0].id, "a");
    assert_eq!(copy.tasks[1].parent_id.as_deref(), Some(copy.tasks[0].id.as_str()));
}

#[test]
fn a_shared_list_still_holding_the_same_items_needs_no_copy() {
    let before = board(vec![item("a", None)]);
    let shared = shared_lists_for_backup(&before);
    let restored = restored_workspace(&own_workspace(&before), &before).unwrap();
    let (_, added, _) = with_backup_shared_lists(restored, &shared, &before);
    assert_eq!(added, 0);
}

#[test]
fn a_backup_larger_than_4_mib_with_shared_lists_exports_and_restores_symmetrically() {
    let before = board(vec![]);
    let own = own_workspace(&before);
    let details = "x".repeat(3500);
    let shared: Vec<_> = (0..15)
        .map(|list_index| {
            let tasks: Vec<_> = (0..100)
                .map(|task_index| {
                    json!({
                        "id": format!("10000000-0000-4000-8000-{:012}", list_index * 100 + task_index),
                        "title": format!("Task {task_index}"),
                        "details": details,
                        "done": false,
                    })
                })
                .collect();
            json!({
                "name": format!("Shared {list_index}"),
                "category": "Personal",
                "tasks": tasks,
            })
        })
        .collect();

    let raw = serialize_backup_with_shared(&own, &shared).unwrap();
    assert!(raw.len() > 4 * 1024 * 1024, "fixture exceeds legacy 4 MiB cap");
    let (parsed_ws, parsed_shared) = parse_backup_with_shared(&raw).unwrap();
    assert_eq!(parsed_shared.len(), 15);
    assert!(validate_state(&parsed_ws));

    let archive = create_backup_file_with_shared(&own, &shared, 1_800_000_000_000, |_| None).unwrap();
    let restored = read_backup_file(&archive.bytes).unwrap();
    assert_eq!(restored.shared.len(), 15);
    assert!(validate_state(&restored.workspace));

    // Untrusted JSON > 4 MiB with 0 valid shared entries must still be rejected.
    let mut envelope: serde_json::Map<String, serde_json::Value> =
        serde_json::from_str(&serialize_backup_with_shared(&own, &[]).unwrap()).unwrap();
    envelope.insert(
        "shared".to_string(),
        json!([{ "name": "Bad", "tasks": [{ "id": 1 }] }, "y".repeat(4_500_000)]),
    );
    let bogus = serde_json::to_string(&envelope).unwrap();
    assert!(matches!(parse_backup_with_shared(&bogus), Err(CoreError::WorkspaceLimit(_))));

    // Oversized backup exceeding scaled limit for its shared list count is rejected on export and import.
    let huge_shared = vec![json!({
        "name": "Too Big",
        "category": "Personal",
        "tasks": (0..495)
            .map(|task_index| json!({
                "id": format!("20000000-0000-4000-8000-{:012}", task_index),
                "title": format!("Task {task_index}"),
                "details": "z".repeat(9800),
                "done": false,
            }))
            .collect::<Vec<_>>(),
    })];
    assert!(matches!(
        serialize_backup_with_shared(&own, &huge_shared),
        Err(CoreError::WorkspaceLimit(_))
    ));
    let mut oversized_env: serde_json::Map<String, serde_json::Value> =
        serde_json::from_str(&serialize_backup_with_shared(&own, &[]).unwrap()).unwrap();
    oversized_env.insert("shared".to_string(), serde_json::Value::Array(huge_shared));
    let oversized_raw = serde_json::to_string(&oversized_env).unwrap();
    assert!(matches!(
        parse_backup_with_shared(&oversized_raw),
        Err(CoreError::WorkspaceLimit(_))
    ));
}
