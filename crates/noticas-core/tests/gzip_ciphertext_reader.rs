use flate2::write::GzEncoder;
use flate2::Compression;
use noticas_core::backup::{encode_workspace_data, serialize_backup};
use noticas_core::crypto::{
    aes_gcm_decrypt, aes_gcm_encrypt, base64url, decrypt_workspace_snapshot, encrypt_workspace,
    from_base64url, is_gzip, random_iv, GZIP_DECOMPRESS_HEADROOM, MAX_WORKSPACE_BYTES,
};
use noticas_core::error::CoreError;
use noticas_core::model::{initial_state, Category, Item, List, Workspace};
use noticas_core::shared_crypto::{
    decrypt_shared_category, decrypt_shared_list, encrypt_shared_category, encrypt_shared_list,
    MAX_SHARED_CATEGORY_BYTES, MAX_SHARED_LIST_BYTES,
};
use serde_json::json;
use std::io::Write;

const OWNER: &str = "11111111-1111-4111-8111-111111111111";
const REVISION: &str = "22222222-2222-4222-8222-222222222222";
const LIST_ID: &str = "33333333-3333-4333-8333-333333333333";
const CAT_ID: &str = "44444444-4444-4444-8444-444444444444";

fn gzip_bytes(raw: &[u8]) -> Vec<u8> {
    let mut enc = GzEncoder::new(Vec::new(), Compression::default());
    enc.write_all(raw).unwrap();
    enc.finish().unwrap()
}

fn raw_encrypt_v2(key: &[u8; 32], gen: u64, aad: &str, plaintext: &[u8]) -> String {
    let iv = random_iv();
    let ct = aes_gcm_encrypt(key, &iv, aad.as_bytes(), plaintext).unwrap();
    format!("v2.{gen}.{}.{}", base64url(&iv), base64url(&ct))
}

fn raw_decrypt_v2(key: &[u8; 32], aad: &str, ciphertext: &str) -> Vec<u8> {
    let parts: Vec<&str> = ciphertext.split('.').collect();
    let iv: [u8; 12] = from_base64url(parts[2]).unwrap().try_into().unwrap();
    let payload = from_base64url(parts[3]).unwrap();
    aes_gcm_decrypt(key, &iv, aad.as_bytes(), &payload).unwrap()
}

fn big_workspace() -> Workspace {
    let mut ws = initial_state(None);
    let tasks: Vec<Item> = (0..120)
        .map(|i| Item {
            id: format!("t-{i}"),
            title: format!("Task number {i}"),
            details: "Repeated workspace details for gzip reader verification. ".repeat(3),
            done: false,
            ..Default::default()
        })
        .collect();
    ws.categories = vec![Category {
        id: "cat-1".into(),
        name: "Work".into(),
        lists: vec![List {
            id: "list-1".into(),
            name: "Main".into(),
            tasks,
            ..Default::default()
        }],
        ..Default::default()
    }];
    ws.selected_id = Some("cat-1".into());
    ws
}

#[test]
fn reader_accepts_gzipped_and_uncompressed_while_writers_stay_uncompressed() {
    let key = [0x42u8; 32];
    let ws = big_workspace();

    // Phase B: writers emit gzip-compressed plaintext for payloads >= 512 B.
    let ws_ct = encrypt_workspace(&key, OWNER, REVISION, &ws, 2).unwrap();
    let ws_raw = raw_decrypt_v2(&key, &format!("noticas.v2:{OWNER}:{REVISION}:2"), &ws_ct);
    assert!(is_gzip(&ws_raw), "Phase B writer should gzip-compress large workspaces");

    // Reader opens gzipped workspace snapshot.
    let ws_json = encode_workspace_data(&serialize_backup(&ws).unwrap()).unwrap();
    let gz_ws_ct = raw_encrypt_v2(&key, 3, &format!("noticas.v2:{OWNER}:{REVISION}:3"), &gzip_bytes(&ws_json));
    let (opened_ws, gen) = decrypt_workspace_snapshot(&key, OWNER, REVISION, &gz_ws_ct).unwrap();
    assert_eq!(gen, 3);
    assert_eq!(opened_ws.categories[0].lists[0].tasks.len(), 120);

    // Oversized gzip workspace bomb is rejected.
    let bomb_ws = gzip_bytes(&vec![b'a'; MAX_WORKSPACE_BYTES + GZIP_DECOMPRESS_HEADROOM + 1024]);
    let bomb_ws_ct = raw_encrypt_v2(&key, 3, &format!("noticas.v2:{OWNER}:{REVISION}:3"), &bomb_ws);
    assert!(matches!(
        decrypt_workspace_snapshot(&key, OWNER, REVISION, &bomb_ws_ct),
        Err(CoreError::WorkspaceLimit(_))
    ));

    // Shared list: writer uncompressed, reader accepts gzipped & rejects bomb.
    let list = json!({
        "name": "Shared",
        "tasks": (0..60).map(|i| json!({ "id": format!("s-{i}"), "title": format!("Item {i}"), "details": "repeat ".repeat(10) })).collect::<Vec<_>>(),
    });
    let list_ct = encrypt_shared_list(&key, LIST_ID, REVISION, 1, 1, &list).unwrap();
    assert!(is_gzip(&raw_decrypt_v2(&key, &format!("noticas.shared-list.v1:{LIST_ID}:{REVISION}:1:1"), &list_ct)));

    let gz_list_ct = raw_encrypt_v2(
        &key,
        2,
        &format!("noticas.shared-list.v1:{LIST_ID}:{REVISION}:2:1"),
        &gzip_bytes(serde_json::to_string(&list).unwrap().as_bytes()),
    );
    let (opened_list, gen) = decrypt_shared_list(&key, LIST_ID, REVISION, 1, &gz_list_ct, 1).unwrap();
    assert_eq!(gen, 2);
    assert_eq!(opened_list, list);

    let bomb_list = gzip_bytes(&vec![b'b'; MAX_SHARED_LIST_BYTES + GZIP_DECOMPRESS_HEADROOM + 1024]);
    let bomb_list_ct = raw_encrypt_v2(&key, 2, &format!("noticas.shared-list.v1:{LIST_ID}:{REVISION}:2:1"), &bomb_list);
    assert!(matches!(
        decrypt_shared_list(&key, LIST_ID, REVISION, 1, &bomb_list_ct, 1),
        Err(CoreError::WorkspaceLimit(_))
    ));

    // Shared category: writer uncompressed, reader accepts gzipped & rejects bomb.
    let cat = json!({
        "name": "Shared Category",
        "lists": (0..25).map(|i| (format!("l-{i}"), json!({ "key": "k".repeat(43) }))).collect::<serde_json::Map<String, serde_json::Value>>(),
    });
    let cat_ct = encrypt_shared_category(&key, CAT_ID, REVISION, 1, 1, &cat).unwrap();
    assert!(is_gzip(&raw_decrypt_v2(&key, &format!("noticas.shared-category.v1:{CAT_ID}:{REVISION}:1:1"), &cat_ct)));

    let gz_cat_ct = raw_encrypt_v2(
        &key,
        2,
        &format!("noticas.shared-category.v1:{CAT_ID}:{REVISION}:2:1"),
        &gzip_bytes(serde_json::to_string(&cat).unwrap().as_bytes()),
    );
    let (opened_cat, gen) = decrypt_shared_category(&key, CAT_ID, REVISION, 1, &gz_cat_ct, 1).unwrap();
    assert_eq!(gen, 2);
    assert_eq!(opened_cat, cat);

    let bomb_cat = gzip_bytes(&vec![b'c'; MAX_SHARED_CATEGORY_BYTES + GZIP_DECOMPRESS_HEADROOM + 1024]);
    let bomb_cat_ct = raw_encrypt_v2(&key, 2, &format!("noticas.shared-category.v1:{CAT_ID}:{REVISION}:2:1"), &bomb_cat);
    assert!(matches!(
        decrypt_shared_category(&key, CAT_ID, REVISION, 1, &bomb_cat_ct, 1),
        Err(CoreError::InvalidSharedList)
    ));
}
