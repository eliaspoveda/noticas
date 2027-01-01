use crate::auth::*;
use noticas_remote::SupabaseClient;
use crate::runtime::{hold, runtime};
use crate::store::*;
use crate::sync::*;
use crate::TEST_SERIAL;
use noticas_core::backup::read_backup_file;
use noticas_core::crypto::{
    base64url, derive_account_keys, encrypt_image, new_account_key_pair, new_signing_key_pair,
    new_workspace_key, seal_workspace_key,
};
use noticas_core::model::{initial_state, split_board, List};
use noticas_core::reminders::now_unix_ms;
use noticas_core::seeded::{random_uuid, ImageRef};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use zeroize::Zeroizing;


#[test]
fn an_edit_made_during_a_sync_is_made_again_on_its_result() {
    let _serial = hold(&TEST_SERIAL);
    let dir = std::env::temp_dir().join(format!("noticas-journal-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    let ws = initial_state(Some("me"));
    let list_id = ws.categories[0].lists[0].id.clone();
    let start = LocalStore {
        workspace: ws.clone(),
        revision: Some("r1".to_string()),
        generation: 1,
        pending: false,
        started_blank: false,
        base: None,
        shared_lists: HashMap::new(),
        shared_categories: HashMap::new(),
        stamp: Default::default(),
    };
    write_local_store(&dir, &start).unwrap();
    let round = begin_long();
    let mut synced = read_for_long(&dir).unwrap();
    // An edit while the round works with the server.
    let action = json!({ "type": "task.add", "listId": list_id, "title": "Made meanwhile", "id": "t-meanwhile" });
    let edited = transition_impl(dir.to_str().unwrap(), &action.to_string(), 5);
    assert!(edited.contains("Made meanwhile"));
    let edited_stamp = read_local_store(&dir).unwrap().stamp.get();
    // The round's result: the cloud renamed the category.
    synced.workspace.categories[0].name = "From the cloud".to_string();
    synced.revision = Some("r2".to_string());
    commit_store(&dir, &mut synced).unwrap();
    drop(round);
    let saved = read_local_store(&dir).unwrap();
    assert_eq!(saved.workspace.categories[0].name, "From the cloud");
    assert!(saved.workspace.categories[0].lists[0].tasks.iter().any(|t| t.title == "Made meanwhile"));
    assert!(saved.pending, "the edit is still to be sent");
    assert_eq!(saved.base.as_ref().map(|b| b.revision.as_str()), Some("r2"));
    assert!(synced.stamp.get() > edited_stamp, "the round's board is newer than the edit's");
    // After the round, edits aren't noted any more.
    assert!(hold(&runtime().journal).is_none());
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn creating_a_list_and_adding_a_task_during_a_sync_keeps_both_on_replay() {
    let _serial = hold(&TEST_SERIAL);
    let dir = std::env::temp_dir().join(format!("noticas-replay-ids-{}", random_uuid()));
    fs::create_dir_all(&dir).unwrap();
    let ws = initial_state(Some("me"));
    let cat_id = ws.categories[0].id.clone();
    let start = LocalStore {
        workspace: ws.clone(),
        revision: Some("r1".to_string()),
        generation: 1,
        pending: false,
        started_blank: false,
        base: None,
        shared_lists: HashMap::new(),
        shared_categories: HashMap::new(),
        stamp: Default::default(),
    };
    write_local_store(&dir, &start).unwrap();

    let round = begin_long();
    let mut synced = read_for_long(&dir).unwrap();

    // Create a list WITHOUT passing an explicit ID.
    let list_resp: Value = serde_json::from_str(&transition_impl(
        dir.to_str().unwrap(),
        &json!({ "type": "list.add", "categoryId": cat_id, "name": "During sync" }).to_string(),
        10,
    ))
    .unwrap();
    assert_eq!(list_resp["ok"], true);
    let new_list_id = list_resp["board"]["categories"][0]["lists"]
        .as_array()
        .unwrap()
        .iter()
        .find(|l| l["name"] == "During sync")
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();

    // Add a task WITHOUT an explicit ID into that new list, then toggle it done.
    let task_resp: Value = serde_json::from_str(&transition_impl(
        dir.to_str().unwrap(),
        &json!({ "type": "task.add", "listId": new_list_id, "title": "Follow-up task" }).to_string(),
        11,
    ))
    .unwrap();
    assert_eq!(task_resp["ok"], true);
    let new_task_id = task_resp["board"]["categories"][0]["lists"]
        .as_array()
        .unwrap()
        .iter()
        .find(|l| l["id"] == new_list_id)
        .unwrap()["tasks"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let toggle_resp: Value = serde_json::from_str(&transition_impl(
        dir.to_str().unwrap(),
        &json!({ "type": "task.toggle", "id": new_task_id }).to_string(),
        12,
    ))
    .unwrap();
    assert_eq!(toggle_resp["ok"], true);

    // Cloud concurrently renamed the category; replay must keep the exact list/task IDs and completion state.
    synced.workspace.categories[0].name = "From the cloud".to_string();
    synced.revision = Some("r2".to_string());
    commit_store(&dir, &mut synced).unwrap();
    drop(round);

    let saved = read_local_store_locked(&dir).unwrap();
    assert_eq!(saved.workspace.categories[0].name, "From the cloud");
    let list = saved.workspace.categories[0]
        .lists
        .iter()
        .find(|l| l.id == new_list_id)
        .expect("new list kept exact ID after replay");
    let task = list
        .tasks
        .iter()
        .find(|t| t.id == new_task_id)
        .expect("follow-up task kept exact ID after replay");
    assert!(task.done, "follow-up toggle survived replay");
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn attaching_a_picture_during_a_sync_keeps_upload_queued_and_preserves_cloud_picture() {
    let _serial = hold(&TEST_SERIAL);
    let dir = std::env::temp_dir().join(format!("noticas-replay-img-{}", random_uuid()));
    fs::create_dir_all(&dir).unwrap();
    let ws = initial_state(Some("me"));
    let task_id = ws.categories[0].lists[0].tasks[0].id.clone();
    let start = LocalStore {
        workspace: ws.clone(),
        revision: Some("r1".to_string()),
        generation: 1,
        pending: false,
        started_blank: false,
        base: None,
        shared_lists: HashMap::new(),
        shared_categories: HashMap::new(),
        stamp: Default::default(),
    };
    write_local_store(&dir, &start).unwrap();

    let round = begin_long();
    let mut synced = read_for_long(&dir).unwrap();

    // Attach a local picture while the sync is in flight.
    let attach_resp: Value = serde_json::from_str(&attach_image_impl(
        dir.to_str().unwrap(),
        &task_id,
        &[1, 2, 3, 4],
        64,
        64,
        20,
    ))
    .unwrap();
    assert_eq!(attach_resp["ok"], true);
    assert_eq!(crate::images::waiting(&dir), 1);

    // Concurrently, the cloud copy added another picture to the same task.
    let cloud_img = ImageRef {
        id: "11111111-1111-4111-8111-111111111111".to_string(),
        key: base64url(&[9u8; 32]),
        width: 32,
        height: 32,
    };
    let mut cloud_imgs = synced.workspace.categories[0].lists[0].tasks[0]
        .images
        .clone()
        .unwrap_or_default();
    cloud_imgs.push(cloud_img.clone());
    synced.workspace.categories[0].lists[0].tasks[0].images = Some(cloud_imgs);
    synced.revision = Some("r2".to_string());

    // Commit BEFORE upload_pending (as sync_impl now does): both pictures survive and upload stays queued offline.
    commit_store(&dir, &mut synced).unwrap();
    let acc = AccountState {
        id: "22222222-2222-4222-8222-222222222222".to_string(),
        email: "me@noticas.test".to_string(),
        workspace_key_b64: base64url(&[7u8; 32]),
        workspace_key_wrapped: None,
        session: json!({}),
    };
    let offline_client = SupabaseClient::new("http://127.0.0.1:1", "k");
    crate::images::upload_pending(&dir, &acc, &offline_client, "tok", &synced.workspace);
    drop(round);

    let saved = read_local_store_locked(&dir).unwrap();
    let imgs = saved.workspace.categories[0].lists[0].tasks[0]
        .images
        .as_ref()
        .expect("task keeps images");
    assert!(imgs.iter().any(|i| i.id == cloud_img.id), "cloud picture preserved");
    assert!(imgs.len() >= 2, "local picture appended alongside cloud picture");
    assert!(crate::images::waiting(&dir) >= 1, "local picture remains queued after offline upload_pending");
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn shared_list_keeps_its_tasks_through_the_workspace_row() {
    let mut local = initial_state(Some("me"));
    let list = &mut local.categories[0].lists[0];
    list.shared_id = Some("s1".to_string());
    list.shared = Some(json!({ "owner": "other", "epoch": 1 }));
    assert!(!list.tasks.is_empty(), "the starter list has tasks to keep");
    let tasks = list.tasks.clone();
    let (mut cloud, _) = split_board(&local);
    assert!(cloud.categories[0].lists[0].tasks.is_empty());
    carry_shared_contents(&local, &mut cloud);
    assert_eq!(cloud.categories[0].lists[0].tasks.len(), tasks.len());
    // An own list is the cloud's to say.
    assert_eq!(cloud.categories[0].lists[1].tasks.len(), local.categories[0].lists[1].tasks.len());
}

#[test]
fn store_cache_stays_coherent_across_external_writes_deletes_and_newer_versions() {
    let _serial = hold(&TEST_SERIAL);
    let dir = std::env::temp_dir().join(format!("noticas-cache-coh-{}", random_uuid()));
    fs::create_dir_all(&dir).unwrap();
    let dir_str = dir.to_string_lossy().to_string();

    // Populate cache via open_local
    let resp1: Value = serde_json::from_str(&open_local_impl(&dir_str, true)).unwrap();
    assert_eq!(resp1["ok"], true);
    let list_id = resp1["board"]["categories"][0]["lists"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();

    // Mutate through transition_impl (write-through cache update)
    let added: Value = serde_json::from_str(&transition_impl(
        &dir_str,
        &json!({ "type": "task.add", "listId": list_id, "id": "cache-t1", "title": "Cached Title" }).to_string(),
        100,
    ))
    .unwrap();
    assert_eq!(added["ok"], true);

    // External write directly to workspace.json (bypassing Rust API)
    let mut raw_store: Value =
        serde_json::from_str(&fs::read_to_string(dir.join("workspace.json")).unwrap()).unwrap();
    raw_store["workspace"]["categories"][0]["lists"][0]["tasks"][0]["title"] =
        json!("Externally Modified Title XYZ");
    fs::write(dir.join("workspace.json"), serde_json::to_string(&raw_store).unwrap()).unwrap();

    // Search and open_local must immediately observe the external modification
    let search_resp: Value =
        serde_json::from_str(&search_impl(&dir_str, "Externally Modified Title XYZ")).unwrap();
    assert_eq!(search_resp["results"].as_array().unwrap().len(), 1);
    let open_after_ext: Value = serde_json::from_str(&open_local_impl(&dir_str, true)).unwrap();
    assert_eq!(
        open_after_ext["board"]["categories"][0]["lists"][0]["tasks"][0]["title"],
        "Externally Modified Title XYZ"
    );

    // Newer version (valid schema) must report SAVED_BY_NEWER
    raw_store["workspace"]["version"] = json!(noticas_core::model::WORKSPACE_VERSION + 5);
    fs::write(dir.join("workspace.json"), serde_json::to_string(&raw_store).unwrap()).unwrap();
    assert!(read_local_store_locked(&dir).is_none());
    assert_eq!(local_unreadable(), Some(SAVED_BY_NEWER));

    // Newer version (incompatible schema) must also report SAVED_BY_NEWER via single-pass fallback
    let bad_newer = json!({ "workspace": { "version": noticas_core::model::WORKSPACE_VERSION + 9, "categories": "not-an-array" } });
    fs::write(dir.join("workspace.json"), bad_newer.to_string()).unwrap();
    assert!(read_local_store_locked(&dir).is_none());
    assert_eq!(local_unreadable(), Some(SAVED_BY_NEWER));

    // Corrupt JSON must report SAVED_UNREADABLE
    fs::write(dir.join("workspace.json"), "{not-valid-json").unwrap();
    assert!(read_local_store_locked(&dir).is_none());
    assert_eq!(local_unreadable(), Some(SAVED_UNREADABLE));

    // External deletion clears cache and unreadable state
    fs::remove_file(dir.join("workspace.json")).unwrap();
    assert!(read_local_store_locked(&dir).is_none());
    assert_eq!(local_unreadable(), None);

    let _ = fs::remove_dir_all(&dir);
}

fn make_jwt(now_ms: i64) -> String {
    let exp_sec = (now_ms + 3_600_000) / 1000;
    let hdr = base64url(br#"{"alg":"HS256","typ":"JWT"}"#);
    let claims = base64url(format!(r#"{{"exp":{exp_sec}}}"#).as_bytes());
    format!("{hdr}.{claims}.sig")
}

fn make_test_account(id: &str, email: &str, password: &str, now_ms: i64) -> (AccountState, Zeroizing<[u8; 32]>) {
    let derived = derive_account_keys(email, password);
    let ws_key = new_workspace_key();
    let ctx = format!("noticas.password.v1:{email}");
    let sealed_pw = seal_workspace_key(&ws_key, &derived.wrapping_key, &ctx).unwrap();
    let acc_pair = new_account_key_pair(&ws_key).unwrap();
    let sign_pair = new_signing_key_pair(&ws_key).unwrap();
    let jwt = make_jwt(now_ms);
    let session = json!({
        "access_token": jwt,
        "refresh_token": "refresh-tok",
        "user": {
            "id": id,
            "email": email,
            "user_metadata": {
                "noticas_password_key": sealed_pw,
                "noticas_password_email": email,
                "noticas_public_key": acc_pair.public_key,
                "noticas_private_key": acc_pair.private_key,
                "noticas_signing_public_key": sign_pair.public_key,
                "noticas_signing_private_key": sign_pair.private_key,
            }
        }
    });
    let acc = AccountState {
        id: id.to_string(),
        email: email.to_string(),
        workspace_key_b64: base64url(&*ws_key),
        workspace_key_wrapped: None,
        session,
    };
    (acc, ws_key)
}

fn spawn_bin_mock<F>(handler: F) -> String
where
    F: Fn(&str, &str, &[u8]) -> (u16, &'static str, Vec<u8>) + Send + Sync + 'static,
{
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::Arc;
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let handler = Arc::new(handler);
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let handler = Arc::clone(&handler);
            std::thread::spawn(move || {
                let mut stream = stream;
                let mut raw = Vec::new();
                let mut buf = [0u8; 4096];
                let mut header_end = None;
                let mut content_len = 0usize;
                loop {
                    let n = stream.read(&mut buf).unwrap_or(0);
                    if n == 0 {
                        break;
                    }
                    raw.extend_from_slice(&buf[..n]);
                    if header_end.is_none() {
                        if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                            header_end = Some(pos + 4);
                            let hdr_str = String::from_utf8_lossy(&raw[..pos]);
                            for line in hdr_str.lines() {
                                if let Some(rest) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                                    content_len = rest.trim().parse().unwrap_or(0);
                                }
                            }
                        }
                    }
                    if let Some(he) = header_end {
                        if raw.len() >= he + content_len {
                            break;
                        }
                    }
                }
                let req_head = String::from_utf8_lossy(&raw[..header_end.unwrap_or(raw.len())]);
                let first_line = req_head.lines().next().unwrap_or("");
                let mut parts = first_line.split_whitespace();
                let method = parts.next().unwrap_or("GET");
                let path = parts.next().unwrap_or("/");
                let body = header_end.and_then(|he| raw.get(he..)).unwrap_or(&[]);
                let (status, ctype, resp_body) = handler(method, path, body);
                let hdr = format!(
                    "HTTP/1.1 {status} OK\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    resp_body.len()
                );
                let _ = stream.write_all(hdr.as_bytes());
                let _ = stream.write_all(&resp_body);
            });
        }
    });
    format!("http://{addr}")
}

#[test]
fn bug22_unreadable_workspace_is_not_cleared_or_overwritten() {
    let _serial = hold(&TEST_SERIAL);
    let dir = std::env::temp_dir().join(format!("noticas-bug22-{}", random_uuid()));
    fs::create_dir_all(&dir).unwrap();
    let dir_str = dir.to_string_lossy().to_string();
    let ws_path = dir.join("workspace.json");

    // 1. Invalid UTF-8 bytes in workspace.json must set SAVED_UNREADABLE and NOT be overwritten by open_local_impl.
    let invalid_bytes = b"\xff\xfe\x00\x80not-utf8";
    fs::write(&ws_path, invalid_bytes).unwrap();
    assert!(read_local_store_locked(&dir).is_none());
    assert_eq!(local_unreadable(), Some(SAVED_UNREADABLE));
    let opened: Value = serde_json::from_str(&open_local_impl(&dir_str, true)).unwrap();
    assert_eq!(opened["ok"], true);
    assert_eq!(
        fs::read(&ws_path).unwrap(),
        invalid_bytes,
        "open_local_impl must not overwrite unreadable workspace.json"
    );

    // 2. Non-NotFound read error (e.g. EISDIR or unreadable permission) must also set SAVED_UNREADABLE.
    fs::remove_file(&ws_path).unwrap();
    fs::create_dir(&ws_path).unwrap();
    assert!(read_local_store_locked(&dir).is_none());
    assert_eq!(local_unreadable(), Some(SAVED_UNREADABLE));

    // External deletion (NotFound) clears unreadable state.
    fs::remove_dir(&ws_path).unwrap();
    assert!(read_local_store_locked(&dir).is_none());
    assert_eq!(local_unreadable(), None);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn bug24_sign_out_preserves_pending_image_uploads_and_sign_in_restores_them() {
    let _serial = hold(&TEST_SERIAL);
    let dir = std::env::temp_dir().join(format!("noticas-bug24-{}", random_uuid()));
    fs::create_dir_all(dir.join("images")).unwrap();
    let dir_str = dir.to_string_lossy().to_string();
    let now = now_unix_ms();
    let acc_id = "22222222-2222-4222-8222-222222222222";
    let (acc, _ws_key) = make_test_account(acc_id, "me@noticas.test", "secret-pass-123", now);
    write_account(&dir, &acc).unwrap();

    let img = ImageRef {
        id: "aaaa1111-1111-4111-8111-111111111111".to_string(),
        key: base64url(&[5u8; 32]),
        width: 32,
        height: 32,
    };
    let enc_bytes = encrypt_image(&img, b"queued-picture-bytes").unwrap();
    fs::write(dir.join("images").join(format!("{}.bin", img.id)), &enc_bytes).unwrap();
    let mut ws = initial_state(Some(acc_id));
    ws.categories[0].lists[0].tasks[0].images = Some(vec![img.clone()]);
    let store = LocalStore {
        workspace: ws,
        revision: Some("r1".to_string()),
        generation: 1,
        pending: false, // Workspace row already synced, ONLY image upload is pending!
        started_blank: false,
        base: None,
        shared_lists: HashMap::new(),
        shared_categories: HashMap::new(),
        stamp: Default::default(),
    };
    write_local_store(&dir, &store).unwrap();
    crate::images::enqueue_owed(&dir, &img.id, "").unwrap();
    assert_eq!(crate::images::waiting(&dir), 1);

    let uploaded: std::sync::Arc<std::sync::Mutex<Vec<String>>> = Default::default();
    let uploaded_srv = std::sync::Arc::clone(&uploaded);
    let session_srv = acc.session.clone();
    let mock_url = spawn_bin_mock(move |method, path, _body| {
        if method == "POST" && path == "/auth/v1/logout" {
            return (200, "application/json", b"{}".to_vec());
        }
        if method == "POST" && path.starts_with("/auth/v1/token") {
            return (200, "application/json", session_srv.to_string().into_bytes());
        }
        if method == "GET" && path.starts_with("/rest/v1/noticas_workspaces") {
            return (200, "application/json", br#"[{"revision":"r1"}]"#.to_vec());
        }
        if method == "POST" && path.starts_with("/storage/v1/object/noticas-images/") {
            uploaded_srv.lock().unwrap().push(path.to_string());
            return (200, "application/json", b"{}".to_vec());
        }
        if method == "POST" && path == "/storage/v1/object/list/noticas-images" {
            let items: Vec<Value> = uploaded_srv
                .lock()
                .unwrap()
                .iter()
                .filter_map(|p| p.rsplit('/').next())
                .map(|name| json!({ "name": name, "created_at": "2026-12-13T12:00:00Z" }))
                .collect();
            return (200, "application/json", Value::Array(items).to_string().into_bytes());
        }
        if method == "POST" && path == "/rest/v1/rpc/noticas_replace_reminder_schedule" {
            return (200, "application/json", b"true".to_vec());
        }
        if method == "GET" && path.starts_with("/rest/v1/") {
            return (200, "application/json", b"[]".to_vec());
        }
        (200, "application/json", b"{}".to_vec())
    });

    let out: Value = serde_json::from_str(&sign_out_impl(&dir_str, &mock_url, "k")).unwrap();
    assert_eq!(out["ok"], true);

    let kept = kept_paths(&dir, acc_id);
    assert!(kept.workspace.exists(), "kept workspace must be saved on sign out when image uploads are pending");
    assert!(
        kept.images.join(format!("{}.bin", img.id)).exists(),
        "kept images directory must preserve queued .bin on sign out"
    );
    assert!(kept.uploads.exists(), "kept uploads queue must be preserved on sign out");

    let re_in: Value = serde_json::from_str(&sign_in_impl(
        &dir_str,
        &mock_url,
        "k",
        "me@noticas.test",
        "secret-pass-123",
    ))
    .unwrap();
    assert_eq!(re_in["ok"], true);
    let expected_path = format!("/storage/v1/object/noticas-images/{acc_id}/{}", img.id);
    assert!(
        uploaded.lock().unwrap().iter().any(|p| p == &expected_path),
        "signing back in must restore image_uploads.json and upload queued image"
    );
    assert_eq!(crate::images::waiting(&dir), 0);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn bug25_sync_skips_clear_folder_for_unconfirmed_shared_list() {
    let _serial = hold(&TEST_SERIAL);
    let dir = std::env::temp_dir().join(format!("noticas-bug25-{}", random_uuid()));
    fs::create_dir_all(dir.join("images")).unwrap();
    let dir_str = dir.to_string_lossy().to_string();
    let now = now_unix_ms();
    let acc_id = "22222222-2222-4222-8222-222222222222";
    let collab_id = "33333333-3333-4333-8333-333333333333";
    let sid = "44444444-4444-4444-8444-444444444444";
    let cloud_only_img = "55555555-5555-4555-8555-555555555555";
    let (acc, _ws_key) = make_test_account(acc_id, "me@noticas.test", "secret-pass-123", now);
    write_account(&dir, &acc).unwrap();

    let mut ws = initial_state(Some(acc_id));
    ws.categories[0].lists[0].shared_id = Some(sid.to_string());
    ws.categories[0].lists[0].shared = Some(json!({
        "owner": acc_id,
        "epoch": 1,
        "members": [{ "id": collab_id, "email": "b@noticas.test" }],
    }));
    ws.categories[0].lists[0].tasks.clear();

    // Stale cached snapshot has NO images, while server has moved to r2 with a collaborator's image.
    let mut shared_lists = HashMap::new();
    shared_lists.insert(
        sid.to_string(),
        json!({
            "revision": "r1",
            "epoch": 1,
            "generation": 1,
            "content": { "tasks": [], "trash": [] },
        }),
    );
    let store = LocalStore {
        workspace: ws,
        revision: Some("w1".to_string()),
        generation: 1,
        pending: false,
        started_blank: false,
        base: None,
        shared_lists,
        shared_categories: HashMap::new(),
        stamp: Default::default(),
    };
    write_local_store(&dir, &store).unwrap();

    let deleted_prefixes: std::sync::Arc<std::sync::Mutex<Vec<String>>> = Default::default();
    let deleted_srv = std::sync::Arc::clone(&deleted_prefixes);
    let sid_owned = sid.to_string();
    let acc_owned = acc_id.to_string();
    let mock_url = spawn_bin_mock(move |method, path, body| {
        if method == "GET" && path.starts_with("/rest/v1/noticas_workspaces") {
            return (200, "application/json", br#"[{"revision":"w1"}]"#.to_vec());
        }
        if method == "GET" && path == "/rest/v1/noticas_shared_lists?select=id,owner_id,epoch,revision,rotation_due"
        {
            // Tell client server moved to r2, forcing full list fetch.
            return (
                200,
                "application/json",
                json!([{ "id": sid_owned, "owner_id": acc_owned, "epoch": 1, "revision": "r2", "rotation_due": false }])
                    .to_string()
                    .into_bytes(),
            );
        }
        if method == "GET" && path.starts_with("/rest/v1/noticas_shared_lists?id=eq.") {
            // Full shared-list fetch fails cleanly (500): list is unconfirmed in this sync!
            return (500, "application/json", br#"{"error":"boom"}"#.to_vec());
        }
        if method == "POST" && path == "/storage/v1/object/list/noticas-images" {
            let req: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
            if req.get("prefix").and_then(|v| v.as_str()) == Some(sid_owned.as_str()) {
                return (
                    200,
                    "application/json",
                    json!([{ "name": cloud_only_img, "created_at": "2020-01-01T00:00:00Z" }])
                        .to_string()
                        .into_bytes(),
                );
            }
            return (200, "application/json", b"[]".to_vec());
        }
        if method == "DELETE" && path == "/storage/v1/object/noticas-images" {
            if let Ok(v) = serde_json::from_slice::<Value>(body) {
                if let Some(arr) = v.get("prefixes").and_then(|p| p.as_array()) {
                    let mut lock = deleted_srv.lock().unwrap();
                    for p in arr {
                        if let Some(s) = p.as_str() {
                            lock.push(s.to_string());
                        }
                    }
                }
            }
            return (200, "application/json", b"[]".to_vec());
        }
        if method == "POST" && path == "/rest/v1/rpc/noticas_replace_reminder_schedule" {
            return (200, "application/json", b"true".to_vec());
        }
        if method == "GET" && path.starts_with("/rest/v1/") {
            return (200, "application/json", b"[]".to_vec());
        }
        (200, "application/json", b"{}".to_vec())
    });

    let synced: Value = serde_json::from_str(&sync_impl(&dir_str, &mock_url, "k")).unwrap();
    assert_eq!(synced["ok"], true);
    let removed = deleted_prefixes.lock().unwrap().clone();
    assert!(
        removed.is_empty(),
        "images::collect must NOT delete storage objects for unconfirmed shared list {sid}, removed={removed:?}"
    );

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn bug26_commit_store_preserves_failed_journal_edits_and_surfaces_notice() {
    let _serial = hold(&TEST_SERIAL);
    let _ = crate::sharing::take_gone_notices();
    let dir = std::env::temp_dir().join(format!("noticas-bug26a-{}", random_uuid()));
    fs::create_dir_all(&dir).unwrap();
    let dir_str = dir.to_string_lossy().to_string();
    let now = now_unix_ms();
    let acc_id = "22222222-2222-4222-8222-222222222222";
    let (acc, _ws_key) = make_test_account(acc_id, "me@noticas.test", "secret-pass-123", now);
    write_account(&dir, &acc).unwrap();

    let ws = initial_state(Some(acc_id));
    let target_list_id = ws.categories[0].lists[0].id.clone();
    let target_task_id = ws.categories[0].lists[0].tasks[0].id.clone();
    let start = LocalStore {
        workspace: ws.clone(),
        revision: Some("r1".to_string()),
        generation: 1,
        pending: false,
        started_blank: false,
        base: None,
        shared_lists: HashMap::new(),
        shared_categories: HashMap::new(),
        stamp: Default::default(),
    };
    write_local_store(&dir, &start).unwrap();

    let round = begin_long();
    let mut synced = read_for_long(&dir).unwrap();

    // While sync is in flight, the user edits a task in target_list_id.
    let edit_resp: Value = serde_json::from_str(&transition_impl(
        &dir_str,
        &json!({ "type": "task.edit", "id": target_task_id, "title": "Edited In-Flight Title" }).to_string(),
        20,
    ))
    .unwrap();
    assert_eq!(edit_resp["ok"], true);

    // Concurrently, the cloud deleted that task before returning synced workspace.
    synced.workspace.categories[0].lists[0].tasks.retain(|t| t.id != target_task_id);
    synced.revision = Some("r2".to_string());
    commit_store(&dir, &mut synced).unwrap();
    drop(round);

    let copies = crate::recovery::summaries(&dir, acc_id);
    assert!(
        !copies.is_empty(),
        "failed journal replay must keep a recovery copy of the affected list before overwriting"
    );
    let preserved = crate::recovery::find(&dir, acc_id, copies[0]["id"].as_str().unwrap()).unwrap();
    let list = preserved.list.expect("list recovery kept");
    assert_eq!(list.id, target_list_id);
    assert!(
        list.tasks.iter().any(|t| t.title == "Edited In-Flight Title"),
        "recovery copy must retain the edited task that failed replay"
    );
    let notices = crate::sharing::take_gone_notices();
    assert!(
        notices.iter().any(|n| n.get("copies").and_then(|v| v.as_bool()) == Some(true)),
        "failed journal replay must push a user-visible notice with copies=true: {notices:?}"
    );

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn bug26_sign_out_and_account_delete_clear_conflict() {
    let _serial = hold(&TEST_SERIAL);
    let dir = std::env::temp_dir().join(format!("noticas-bug26b-{}", random_uuid()));
    fs::create_dir_all(&dir).unwrap();
    let dir_str = dir.to_string_lossy().to_string();
    let now = now_unix_ms();
    let acc_id = "22222222-2222-4222-8222-222222222222";
    let (acc, _ws_key) = make_test_account(acc_id, "me@noticas.test", "secret-pass-123", now);
    write_account(&dir, &acc).unwrap();

    let ws = initial_state(Some(acc_id));
    let conflict_val = crate::conflict::Conflict {
        account_id: acc_id.to_string(),
        revision: "r9".to_string(),
        generation: 2,
        workspace: ws,
        older: false,
        first: false,
        complex: true,
        limit: None,
        issues: None,
        choices: HashMap::new(),
    };
    let _ = crate::conflict::write(&dir, &conflict_val);
    assert!(crate::conflict::read(&dir, acc_id).is_some());
    assert!(
        crate::conflict::read(&dir, "33333333-3333-4333-8333-333333333333").is_none(),
        "conflict state must be scoped per account_id"
    );

    let session_srv = acc.session.clone();
    let mock_url = spawn_bin_mock(move |method, path, _body| {
        if method == "POST" && path == "/auth/v1/logout" {
            return (200, "application/json", b"{}".to_vec());
        }
        if method == "POST" && path.starts_with("/auth/v1/token") {
            return (200, "application/json", session_srv.to_string().into_bytes());
        }
        if method == "POST" && path == "/functions/v1/delete-account" {
            return (200, "application/json", br#"{"deleted":true}"#.to_vec());
        }
        (200, "application/json", b"{}".to_vec())
    });

    let out: Value = serde_json::from_str(&sign_out_impl(&dir_str, &mock_url, "k")).unwrap();
    assert_eq!(out["ok"], true);
    assert!(
        crate::conflict::read(&dir, acc_id).is_none(),
        "sign_out_impl must clear conflict state"
    );

    // Also test account_delete clears conflict state.
    write_account(&dir, &acc).unwrap();
    let _ = crate::conflict::write(&dir, &conflict_val);
    assert!(crate::conflict::read(&dir, acc_id).is_some());
    let del: Value = serde_json::from_str(&share_action_impl(
        &dir_str,
        &mock_url,
        "k",
        &json!({ "type": "account_delete", "password": "secret-pass-123" }).to_string(),
    ))
    .unwrap();
    assert_eq!(del["ok"], true);
    assert!(
        crate::conflict::read(&dir, acc_id).is_none(),
        "account_delete must clear conflict state"
    );

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn bug27_export_backup_downloads_uncached_shared_list_image() {
    let _serial = hold(&TEST_SERIAL);
    let dir = std::env::temp_dir().join(format!("noticas-bug27-{}", random_uuid()));
    fs::create_dir_all(dir.join("images")).unwrap();
    let dir_str = dir.to_string_lossy().to_string();
    let now = now_unix_ms();
    let acc_id = "22222222-2222-4222-8222-222222222222";
    let sid = "66666666-6666-4666-8666-666666666666";
    let img_id = "77777777-7777-4777-8777-777777777777";
    let (acc, _ws_key) = make_test_account(acc_id, "me@noticas.test", "secret-pass-123", now);
    write_account(&dir, &acc).unwrap();

    let img = ImageRef {
        id: img_id.to_string(),
        key: base64url(&[8u8; 32]),
        width: 64,
        height: 64,
    };
    let plain_img = b"uncached-shared-jpeg-payload";
    let enc_img = encrypt_image(&img, plain_img).unwrap();

    let mut ws = initial_state(Some(acc_id));
    ws.categories[0].lists[0].shared_id = Some(sid.to_string());
    ws.categories[0].lists[0].shared = Some(json!({ "owner": acc_id, "epoch": 1 }));
    ws.categories[0].lists[0].tasks[0].images = Some(vec![img.clone()]);
    let store = LocalStore {
        workspace: ws,
        revision: Some("r1".to_string()),
        generation: 1,
        pending: false,
        started_blank: false,
        base: None,
        shared_lists: HashMap::new(),
        shared_categories: HashMap::new(),
        stamp: Default::default(),
    };
    write_local_store(&dir, &store).unwrap();
    // Deliberately do NOT write dir/images/{img_id}.bin locally: force remote fetch!

    let expected_path = format!("/storage/v1/object/noticas-images/{sid}/{img_id}");
    let enc_srv = enc_img.clone();
    let mock_url = spawn_bin_mock(move |method, path, _body| {
        if method == "GET" && path == expected_path {
            return (200, "application/octet-stream", enc_srv.clone());
        }
        (404, "application/json", b"{}".to_vec())
    });

    let backup_bytes = export_backup_impl(&dir_str, &mock_url, "k", "backup");
    assert!(!backup_bytes.is_empty(), "backup file must be produced");
    let parsed = read_backup_file(&backup_bytes).unwrap();
    assert_eq!(
        parsed.pictures.get(img_id).map(|v| v.as_slice()),
        Some(plain_img.as_slice()),
        "export_backup_impl must fetch uncached shared-list images using their list_shared_id folder"
    );

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn wave4_recovery_add_excludes_shared_categories_and_resolves_conflict_with_fresh_ids() {
    let _serial = hold(&TEST_SERIAL);
    let dir = std::env::temp_dir().join(format!("noticas-android-wave4-{}", random_uuid()));
    fs::create_dir_all(&dir).unwrap();
    let owner = "11111111-1111-4111-8111-111111111111";
    let sc_id = "22222222-2222-4222-8222-222222222222";
    let shared_cid = "33333333-3333-4333-8333-333333333333";
    let acc = AccountState {
        id: owner.into(),
        email: "a@test.local".into(),
        workspace_key_b64: base64url(&*new_workspace_key()),
        workspace_key_wrapped: None,
        session: json!({ "access_token": "tok" }),
    };
    write_account(&dir, &acc).unwrap();

    let mut ws = initial_state(Some(owner));
    let personal_cid = ws.categories[0].id.clone();
    ws.categories[0].id = shared_cid.into();
    ws.categories[0].shared_category_id = Some(sc_id.into());
    ws.categories[0].shared_category = Some(json!({
        "owner": owner,
        "signingKey": format!("v1.{}", "A".repeat(87)),
        "epoch": 1
    }));
    ws.categories[0].lists.clear();
    ws.categories[1].id = personal_cid.clone();
    ws.selected_id = Some(shared_cid.into());

    let store = LocalStore {
        workspace: ws,
        revision: Some("rev-same".into()),
        generation: 1,
        pending: false,
        started_blank: false,
        base: None,
        shared_lists: HashMap::new(),
        shared_categories: HashMap::new(),
        stamp: Default::default(),
    };
    write_local_store(&dir, &store).unwrap();

    let kept_list = List {
        id: "rec-list-1".into(),
        name: "Recovered".into(),
        sort_order: None,
        tasks: vec![],
        shared_id: None,
        shared: None,
        reminders: None,
        sharing: None,
        unavailable: None,
        ..Default::default()
    };
    assert!(crate::recovery::keep(&dir, owner, &kept_list, 1_800_000_000_000));
    let copy_id = crate::recovery::read(&dir, owner)[0].id.clone();
    let resp: Value = serde_json::from_str(&transition_impl(
        &dir.to_string_lossy(),
        &json!({ "type": "recovery.add", "id": copy_id, "categoryId": shared_cid }).to_string(),
        1_800_000_000_100,
    ))
    .unwrap();
    assert_eq!(resp["ok"], json!(true));
    let after = read_local_store(&dir).unwrap();
    assert!(after.workspace.categories[0].lists.is_empty(), "shared category must not receive recovery list");
    assert!(after.workspace.categories[1].lists.iter().any(|l| l.name == "Recovered"));

    // resolve_conflict("cloud") twice on same base revision keeps distinct recovery copies.
    for step in 0..2 {
        let mut st = read_local_store(&dir).unwrap();
        st.revision = Some("rev-same".into());
        write_local_store(&dir, &st).unwrap();
        let _ = crate::conflict::write(
            &dir,
            &crate::conflict::Conflict {
                account_id: owner.into(),
                revision: format!("cloud-rev-{step}"),
                generation: 2 + step as u64,
                workspace: initial_state(Some(owner)),
                older: false,
                first: false,
                complex: true,
                limit: None,
                issues: None,
                choices: HashMap::new(),
            },
        );
        let res: Value = serde_json::from_str(&transition_impl(
            &dir.to_string_lossy(),
            &json!({ "type": "sync.resolve", "choice": "cloud" }).to_string(),
            1_800_000_001_000 + step as i64,
        ))
        .unwrap();
        assert_eq!(res["ok"], json!(true));
    }
    assert_eq!(crate::recovery::read(&dir, owner).len(), 2);

    // Concurrent write_account + update_account calls do not lose updates or produce corrupt JSON.
    std::thread::scope(|s| {
        for t in 0..8 {
            let d = &dir;
            let a = &acc;
            s.spawn(move || {
                for iter in 0..10 {
                    let mut next = a.clone();
                    let _ = update_account(d, &mut next, |cur| {
                        cur.session["marker"] = json!(format!("{t}-{iter}"));
                    });
                }
            });
        }
    });
    let latest = read_account(&dir).expect("concurrent writes leave valid JSON");
    assert!(latest.session.get("marker").and_then(|v| v.as_str()).is_some());

    // Restoring a backup and importing from Google Tasks both propagate write_local_store failures.
    use std::os::unix::fs::PermissionsExt;
    let ro_dir = dir.join("readonly");
    fs::create_dir_all(&ro_dir).unwrap();
    let ro_store = LocalStore {
        workspace: initial_state(Some(owner)),
        revision: Some("rev-ro".into()),
        generation: 1,
        pending: false,
        started_blank: false,
        base: None,
        shared_lists: HashMap::new(),
        shared_categories: HashMap::new(),
        stamp: Default::default(),
    };
    write_local_store(&ro_dir, &ro_store).unwrap();
    fs::set_permissions(&ro_dir, fs::Permissions::from_mode(0o555)).unwrap();
    let backup_json = noticas_core::backup::serialize_backup(&ro_store.workspace).unwrap();
    let r_json: Value = serde_json::from_str(&import_backup_impl(&ro_dir.to_string_lossy(), backup_json.as_bytes())).unwrap();
    assert_eq!(r_json["ok"], json!(false));
    let gt_json = json!({ "items": [{ "title": "Tasks", "items": [{ "title": "One", "status": "needsAction" }] }] }).to_string();
    let r_gt: Value = serde_json::from_str(&import_google_tasks_impl(&ro_dir.to_string_lossy(), gt_json.as_bytes())).unwrap();
    assert_eq!(r_gt["ok"], json!(false));
    fs::set_permissions(&ro_dir, fs::Permissions::from_mode(0o755)).unwrap();

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn google_tasks_import_never_restores_a_backup_and_restore_never_takes_google_tasks() {
    let _serial = hold(&TEST_SERIAL);
    let dir = std::env::temp_dir().join(format!("noticas-import-kinds-{}", random_uuid()));
    fs::create_dir_all(&dir).unwrap();
    let dir_str = dir.to_string_lossy().to_string();
    let mut workspace = initial_state(None);
    workspace.categories[0].name = "Mine".into();
    let store = LocalStore {
        workspace: workspace.clone(),
        revision: None,
        generation: 0,
        pending: false,
        started_blank: false,
        base: None,
        shared_lists: HashMap::new(),
        shared_categories: HashMap::new(),
        stamp: Default::default(),
    };
    write_local_store(&dir, &store).unwrap();
    let categories = || read_local_store(&dir).unwrap().workspace.categories.iter().map(|c| c.name.clone()).collect::<Vec<_>>();
    let before = categories();

    // A Noticas backup chosen from Import from Google Tasks is refused, and the workspace stays as it was.
    let mut other = initial_state(None);
    other.categories.truncate(1);
    other.categories[0].name = "From the backup".into();
    let backup = noticas_core::backup::serialize_backup(&other).unwrap();
    let refused: Value = serde_json::from_str(&import_google_tasks_impl(&dir_str, backup.as_bytes())).unwrap();
    assert_eq!(refused["ok"], json!(false));
    assert_eq!(categories(), before);

    // A Google Tasks export chosen from Restore from backup is refused too.
    let gt = json!({ "items": [{ "title": "Errands", "items": [{ "title": "Milk", "status": "needsAction" }] }] }).to_string();
    let refused: Value = serde_json::from_str(&import_backup_impl(&dir_str, gt.as_bytes())).unwrap();
    assert_eq!(refused["ok"], json!(false));
    assert_eq!(categories(), before);

    // Each goes through where it belongs: the export's lists are added beside the person's own.
    let added: Value = serde_json::from_str(&import_google_tasks_impl(&dir_str, gt.as_bytes())).unwrap();
    assert_eq!(added["ok"], json!(true));
    let after = categories();
    assert_eq!(&after[..before.len()], &before[..]);
    assert_eq!(after.last().map(String::as_str), Some("Google Tasks"));

    // The summary reads a backup without saving it.
    let summary: Value = serde_json::from_str(&backup_summary_impl(backup.as_bytes())).unwrap();
    assert_eq!(summary["ok"], json!(true));
    assert_eq!(summary["categories"], json!(1));
    assert_eq!(categories(), after);
    let not_a_backup: Value = serde_json::from_str(&backup_summary_impl(gt.as_bytes())).unwrap();
    assert_eq!(not_a_backup["ok"], json!(false));

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn keystore_wraps_account_key_migrates_legacy_retains_across_signout_and_clears_on_delete() {
    let _serial = hold(&TEST_SERIAL);
    let dir = std::env::temp_dir().join(format!("noticas-keystore-test-{}", random_uuid()));
    fs::create_dir_all(&dir).unwrap();
    let dir_str = dir.to_string_lossy().to_string();
    let uid = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    let ws_key = *new_workspace_key();
    let ws_key_b64 = base64url(&ws_key);

    // 1. Legacy plaintext account.json is migrated in-place to Keystore-wrapped on read.
    let legacy = json!({
        "id": uid,
        "email": "ks@noticas.test",
        "workspace_key_b64": ws_key_b64,
        "session": { "access_token": "tok-1" }
    });
    fs::write(dir.join("account.json"), legacy.to_string()).unwrap();
    clear_store_cache();

    let loaded = read_account(&dir).unwrap();
    assert!(loaded.workspace_key_wrapped.as_deref().is_some_and(|s| s.starts_with("ks1.")));
    assert_eq!(*workspace_key_of(&loaded).unwrap(), ws_key);
    let raw_disk = fs::read_to_string(dir.join("account.json")).unwrap();
    assert!(!raw_disk.contains(&ws_key_b64), "account.json must not contain plaintext workspace_key_b64");
    assert!(raw_disk.contains("workspace_key_wrapped"));

    // 2. Sign-out removes account.json but RETAINS the per-account Keystore-wrapped device key.
    let out: Value = serde_json::from_str(&crate::auth::sign_out_impl(&dir_str, "", "")).unwrap();
    assert_eq!(out["ok"], json!(true));
    assert!(!dir.join("account.json").exists());
    let retained = crate::keystore::read_trusted_device_key(&dir, uid).unwrap();
    assert_eq!(*retained, ws_key);

    // 3. Trusted-device password reset (verify_recovery + reset_password) recovers the workspace key without a recovery code.
    let updated_payload = std::sync::Arc::new(std::sync::Mutex::new(Value::Null));
    let updated_payload_srv = std::sync::Arc::clone(&updated_payload);
    let mock_url = spawn_bin_mock(move |method, path, body| {
        let body_str = std::str::from_utf8(body).unwrap_or("");
        if method == "POST" && path == "/auth/v1/verify" {
            return (200, "application/json", json!({
                "access_token": "rec-tok",
                "user": { "id": uid, "email": "ks@noticas.test" }
            }).to_string().into_bytes());
        }
        if method == "GET" && path == "/auth/v1/user" {
            return (200, "application/json", json!({
                "id": uid,
                "email": "ks@noticas.test",
                "user_metadata": { "noticas_password_key": "v1.old.envelope" }
            }).to_string().into_bytes());
        }
        if method == "PUT" && path == "/auth/v1/user" {
            if let Ok(v) = serde_json::from_str::<Value>(body_str) {
                *updated_payload_srv.lock().unwrap() = v;
            }
            return (200, "application/json", json!({ "id": uid, "email": "ks@noticas.test" }).to_string().into_bytes());
        }
        if method == "POST" && path == "/functions/v1/delete-account" {
            return (200, "application/json", json!({ "deleted": true }).to_string().into_bytes());
        }
        (200, "application/json", json!({}).to_string().into_bytes())
    });

    let verified: Value = serde_json::from_str(&crate::auth::auth_step_impl(
        &dir_str,
        &mock_url,
        "k",
        &json!({ "type": "verify_recovery", "email": "ks@noticas.test", "code": "123456" }).to_string(),
    ))
    .unwrap();
    assert_eq!(verified["ok"], json!(true));
    assert_eq!(verified["hasPasswordKey"], json!(true));
    assert_eq!(verified["trustedDevice"], json!(true));

    let new_pw = "brand-new-strong-password-123";
    let reset: Value = serde_json::from_str(&crate::auth::auth_step_impl(
        &dir_str,
        &mock_url,
        "k",
        &json!({
            "type": "reset_password",
            "email": "ks@noticas.test",
            "password": new_pw,
            "session": verified["session"],
            "recoveryCode": ""
        })
        .to_string(),
    ))
    .unwrap();
    assert_eq!(reset["ok"], json!(true));
    let put = updated_payload.lock().unwrap().clone();
    let new_env = put["data"]["noticas_password_key"].as_str().unwrap();
    let derived = noticas_core::crypto::derive_account_keys("ks@noticas.test", new_pw);
    let reopened = noticas_core::crypto::open_workspace_key(
        new_env,
        &derived.wrapping_key,
        "noticas.password.v1:ks@noticas.test",
    )
    .unwrap();
    assert_eq!(*reopened, ws_key, "reset_password must re-wrap the retained trusted device key");

    // 4. Account deletion (start_over) clears the per-account device key.
    let deleted: Value = serde_json::from_str(&crate::auth::auth_step_impl(
        &dir_str,
        &mock_url,
        "k",
        &json!({ "type": "start_over", "email": "ks@noticas.test", "session": verified["session"] }).to_string(),
    ))
    .unwrap();
    assert_eq!(deleted["ok"], json!(true));
    assert!(crate::keystore::read_trusted_device_key(&dir, uid).is_none());

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn markdown_export_produces_zip_with_folders_and_images_and_google_tasks_plans_zip() {
    let _serial = hold(&TEST_SERIAL);
    let dir = std::env::temp_dir().join(format!("noticas-md-gt-test-{}", random_uuid()));
    fs::create_dir_all(&dir).unwrap();
    let dir_str = dir.to_string_lossy().to_string();

    let opened: Value = serde_json::from_str(&crate::store::open_local_impl(&dir_str, true)).unwrap();
    assert_eq!(opened["ok"], json!(true));
    let zip_bytes = crate::sync::export_backup_impl(&dir_str, "", "", "markdown");
    assert!(noticas_core::backup::is_zip(&zip_bytes), "markdown export must be a .zip");
    let entries = noticas_core::backup::list_zip_entries(&zip_bytes).unwrap();
    assert!(entries.iter().any(|e| e.name.ends_with(".md")));

    // Google Tasks .zip preview (plan) does not mutate workspace; import does.
    let gt_json = json!({
        "items": [{
            "title": "Takeout List",
            "items": [
                { "id": "p1", "title": "Parent", "status": "needsAction", "position": "1" },
                { "id": "c1", "title": "Subtask", "status": "needsAction", "parent": "p1", "position": "1" },
                { "id": "d1", "title": "Done item", "status": "completed", "completed": "2026-11-01T10:00:00Z", "position": "2" }
            ]
        }]
    })
    .to_string();
    let gt_zip = noticas_core::backup::zip_files(
        &[("Takeout/Tasks/Tasks.json", gt_json.as_bytes())],
        1_700_000_000_000,
    )
    .unwrap();

    let before_cats = read_local_store(&dir).unwrap().workspace.categories.len();
    let plan: Value = serde_json::from_str(&crate::store::plan_google_tasks_impl(&dir_str, &gt_zip, 0)).unwrap();
    assert_eq!(plan["ok"], json!(true));
    assert_eq!(plan["lists"], json!(1));
    assert_eq!(plan["tasks"], json!(3));
    assert_eq!(plan["completed"], json!(1));
    assert_eq!(plan["leftOut"], json!(0));
    assert_eq!(read_local_store(&dir).unwrap().workspace.categories.len(), before_cats);

    let imported: Value = serde_json::from_str(&import_google_tasks_impl(&dir_str, &gt_zip)).unwrap();
    assert_eq!(imported["ok"], json!(true));
    assert_eq!(read_local_store(&dir).unwrap().workspace.categories.len(), before_cats + 1);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn update_account_and_valid_token_reject_signed_out_or_switched_account() {
    let _serial = hold(&TEST_SERIAL);
    let dir = std::env::temp_dir().join(format!("noticas-acc-race-{}", random_uuid()));
    fs::create_dir_all(&dir).unwrap();

    let key_a = *new_workspace_key();
    let key_b = *new_workspace_key();
    let mut acc_a = AccountState {
        id: "11111111-1111-4111-8111-111111111111".to_string(),
        email: "alice@noticas.test".to_string(),
        workspace_key_b64: base64url(&key_a),
        workspace_key_wrapped: None,
        session: json!({
            "access_token": "tok-a-old",
            "refresh_token": "ref-a",
            "expires_at": 1
        }),
    };
    let acc_b = AccountState {
        id: "22222222-2222-4222-8222-222222222222".to_string(),
        email: "bob@noticas.test".to_string(),
        workspace_key_b64: base64url(&key_b),
        workspace_key_wrapped: None,
        session: json!({
            "access_token": "tok-b-fresh",
            "refresh_token": "ref-b",
            "expires_at": 9_999_999_999i64
        }),
    };

    // 1. After sign-out removes account.json, update_account must not resurrect Account A.
    write_account(&dir, &acc_a).unwrap();
    let _ = fs::remove_file(dir.join("account.json"));
    runtime().reset_for_account_exit(&dir);
    assert!(update_account(&dir, &mut acc_a, |a| {
        a.session = json!({ "access_token": "tok-a-resurrected" });
    })
    .is_err());
    assert!(
        !dir.join("account.json").exists(),
        "update_account must not resurrect account.json after sign-out"
    );

    // 2. After switching to Account B, Account A's update_account must not overwrite Account B's session.
    write_account(&dir, &acc_b).unwrap();
    assert!(update_account(&dir, &mut acc_a, |a| {
        a.session = json!({ "access_token": "tok-a-corrupted" });
    })
    .is_err());
    let on_disk = read_account(&dir).expect("Account B must remain on disk");
    assert_eq!(on_disk.id, acc_b.id);
    assert_eq!(
        on_disk.session.get("access_token").and_then(|v| v.as_str()),
        Some("tok-b-fresh"),
        "Account B's session must not be overwritten by Account A"
    );

    // 3. valid_token for stale Account A must not adopt Account B's token from disk.
    let client = SupabaseClient::new("http://127.0.0.1:1", "pk");
    let res = valid_token(&dir, &client, &mut acc_a, true);
    assert!(
        res.is_err(),
        "valid_token for stale Account A must fail instead of adopting Account B's session"
    );
    assert_eq!(
        acc_a.session.get("access_token").and_then(|v| v.as_str()),
        Some("tok-a-old")
    );

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn sync_and_share_abort_cleanly_when_account_signs_out_or_switches_before_long_round() {
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::{Arc, Barrier};

    let _serial = hold(&TEST_SERIAL);
    let dir = std::env::temp_dir().join(format!("noticas-sync-signout-race-{}", random_uuid()));
    fs::create_dir_all(&dir).unwrap();
    let dir_str = dir.to_string_lossy().to_string();

    let key_a = *new_workspace_key();
    let acc_pair_a = new_account_key_pair(&key_a).unwrap();
    let sign_pair_a = new_signing_key_pair(&key_a).unwrap();
    let acc_a = AccountState {
        id: "11111111-1111-4111-8111-111111111111".to_string(),
        email: "alice@noticas.test".to_string(),
        workspace_key_b64: base64url(&key_a),
        workspace_key_wrapped: None,
        session: json!({
            "access_token": "tok-a-valid",
            "refresh_token": "ref-a",
            "expires_at": 9_999_999_999i64,
            "user": {
                "id": "11111111-1111-4111-8111-111111111111",
                "email": "alice@noticas.test",
                "user_metadata": {
                    "noticas_public_key": acc_pair_a.public_key,
                    "noticas_private_key": acc_pair_a.private_key,
                    "noticas_signing_public_key": sign_pair_a.public_key,
                    "noticas_signing_private_key": sign_pair_a.private_key,
                }
            }
        }),
    };

    // Mock server that pauses on token refresh or workspace GET if ever called.
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let url = format!("http://{addr}");
    let hit_workspace = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let hit_ws_srv = Arc::clone(&hit_workspace);
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let mut stream = stream;
            let mut buf = [0u8; 4096];
            let n = stream.read(&mut buf).unwrap_or(0);
            let req = String::from_utf8_lossy(&buf[..n]);
            let first = req.lines().next().unwrap_or("");
            if first.contains("noticas_workspaces") || first.contains("noticas_sync_heads") {
                hit_ws_srv.store(true, std::sync::atomic::Ordering::SeqCst);
            }
            let body = "[]";
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = stream.write_all(resp.as_bytes());
        }
    });

    // Hold long_gate while sync_board_impl starts with Account A, then remove Account A before releasing long_gate.
    write_account(&dir, &acc_a).unwrap();
    let mut ws_a = initial_state(Some(&acc_a.id));
    ws_a.categories[0].name = "Alice Cat".to_string();
    write_local_store(
        &dir,
        &LocalStore {
            workspace: ws_a,
            revision: Some("rev-a".to_string()),
            generation: 1,
            pending: false,
            started_blank: false,
            base: None,
            shared_lists: HashMap::new(),
            shared_categories: HashMap::new(),
            stamp: Default::default(),
        },
    )
    .unwrap();

    let started = Arc::new(Barrier::new(2));
    let started_bg = Arc::clone(&started);
    let dir_bg = dir_str.clone();
    let url_bg = url.clone();

    let gate = begin_long();
    let sync_handle = std::thread::spawn(move || {
        started_bg.wait();
        sync_board_impl(&dir_bg, &url_bg, "pk")
    });
    started.wait();
    // Give sync_board_impl a moment to read Account A and block on begin_long().
    std::thread::sleep(std::time::Duration::from_millis(50));
    // Simulate sign-out completing while holding long_gate (removing account.json and workspace.json).
    let _ = fs::remove_file(dir.join("account.json"));
    let _ = fs::remove_file(dir.join("workspace.json"));
    invalidate_store_cache(&dir);
    runtime().reset_for_account_exit(&dir);
    drop(gate);

    let sync_res: Value = serde_json::from_str(&sync_handle.join().unwrap()).unwrap();
    assert_eq!(sync_res["ok"], json!(true));
    assert_eq!(
        sync_res["signedIn"],
        json!(false),
        "sync that raced with sign-out must return signed-out state"
    );
    assert!(
        !dir.join("workspace.json").exists(),
        "sync that raced with sign-out must not write workspace.json back to disk"
    );
    assert!(
        !hit_workspace.load(std::sync::atomic::Ordering::SeqCst),
        "aborted sync must not contact cloud workspace endpoints"
    );

    // Same check for share_action_impl racing with sign-out before begin_long().
    write_account(&dir, &acc_a).unwrap();
    let started2 = Arc::new(Barrier::new(2));
    let started2_bg = Arc::clone(&started2);
    let dir_bg2 = dir_str.clone();
    let url_bg2 = url.clone();
    let gate2 = begin_long();
    let share_handle = std::thread::spawn(move || {
        started2_bg.wait();
        share_action_impl(&dir_bg2, &url_bg2, "pk", r#"{"type":"offers"}"#)
    });
    started2.wait();
    std::thread::sleep(std::time::Duration::from_millis(50));
    let _ = fs::remove_file(dir.join("account.json"));
    let _ = fs::remove_file(dir.join("workspace.json"));
    invalidate_store_cache(&dir);
    runtime().reset_for_account_exit(&dir);
    drop(gate2);

    let share_res: Value = serde_json::from_str(&share_handle.join().unwrap()).unwrap();
    assert_eq!(share_res["ok"], json!(false));
    assert!(
        !dir.join("workspace.json").exists(),
        "share action that raced with sign-out must not write workspace.json"
    );

    let _ = fs::remove_dir_all(&dir);
}
