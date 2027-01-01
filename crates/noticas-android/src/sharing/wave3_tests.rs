use super::*;
use crate::{AccountState, LocalStore};
use noticas_core::crypto::{base64url, new_account_key_pair, new_signing_key_pair, new_workspace_key};
use noticas_core::model::{initial_state, Category, Item, List};
use noticas_core::shared_crypto::{
    category_list_id, encrypt_shared_category, encrypt_shared_list, export_list_key,
    make_list_grant, new_list_key, GrantKind, GrantSubject,
};
use noticas_core::shared_list::{stamp_shared_list, SHARED_CATEGORY_VERSION};
use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::{Arc, Mutex};

struct TestAccount {
    acc: AccountState,
    ws_key: [u8; 32],
    keys: AccountKeyBundle,
}

fn make_account(id: &str, email: &str) -> TestAccount {
    let ws_key = *new_workspace_key();
    let acc_pair = new_account_key_pair(&ws_key).unwrap();
    let sign_pair = new_signing_key_pair(&ws_key).unwrap();
    let acc = AccountState {
        id: id.to_string(),
        email: email.to_string(),
        workspace_key_b64: base64url(&ws_key),
        workspace_key_wrapped: None,
        session: json!({
            "access_token": format!("tok-{id}"),
            "user": {
                "id": id,
                "email": email,
                "user_metadata": {
                    "noticas_public_key": acc_pair.public_key,
                    "noticas_private_key": acc_pair.private_key,
                    "noticas_signing_public_key": sign_pair.public_key,
                    "noticas_signing_private_key": sign_pair.private_key,
                }
            }
        }),
    };
    let keys = open_account_key_bundle(&acc, &ws_key).unwrap();
    TestAccount { acc, ws_key, keys }
}

fn spawn_mock<F>(handler: F) -> String
where
    F: Fn(&str, &str, &str) -> (u16, String) + Send + Sync + 'static,
{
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
                let req = String::from_utf8_lossy(&raw);
                let first_line = req.lines().next().unwrap_or("");
                let mut parts = first_line.split_whitespace();
                let method = parts.next().unwrap_or("GET");
                let path = parts.next().unwrap_or("/");
                let body = header_end.and_then(|he| req.get(he..)).unwrap_or("");
                let (status, resp_body) = handler(method, path, body);
                let hdr = format!(
                    "HTTP/1.1 {status} OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    resp_body.len()
                );
                let _ = stream.write_all(hdr.as_bytes());
                let _ = stream.write_all(resp_body.as_bytes());
            });
        }
    });
    format!("http://{addr}")
}

fn make_item(id: &str, title: &str) -> Item {
    serde_json::from_value(json!({ "id": id, "title": title, "details": "", "done": false })).unwrap()
}

#[test]
fn bug18_save_shared_list_cas_conflict_remerges_and_error_preserves_local_edits() {
    let _serial = crate::hold_test_serial();
    let alice_id = "11111111-1111-4111-8111-111111111111";
    let bob_id = "22222222-2222-4222-8222-222222222222";
    let sid = "33333333-3333-4333-8333-333333333333";
    let alice = make_account(alice_id, "alice@test.local");
    let bob = make_account(bob_id, "bob@test.local");
    let now = 1_800_000_000_000i64;

    let (lkey, epoch) = new_list_key(1).unwrap();
    let grant = make_list_grant(
        &lkey,
        &alice.keys.signing_key,
        &GrantSubject {
            list_id: sid,
            epoch,
            owner_id: alice_id,
            recipient_id: alice_id,
            recipient_public_key: &alice.keys.public_key,
            role: "owner",
            kind: GrantKind::List,
        },
    )
    .unwrap();

    let base_list = List {
        id: "l-local".into(),
        name: "Groceries".into(),
        sort_order: None,
        tasks: vec![make_item("t-base", "Milk")],
        shared_id: Some(sid.into()),
        shared: None,
        reminders: None,
        sharing: None,
        unavailable: None,
        ..Default::default()
    };
    let v1_content = stamp_shared_list(None, &base_list, &[], now);

    // Collaborator Bob saved v2 concurrently with task "Eggs"
    let mut bob_list = base_list.clone();
    bob_list.tasks.push(make_item("t-bob", "Eggs"));
    let v2_content = stamp_shared_list(Some(&v1_content), &bob_list, &[], now + 100);
    let rev_v1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
    let rev_v2 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
    let ct_v1 = encrypt_shared_list(&lkey, sid, rev_v1, 1, epoch, &v1_content).unwrap();
    let ct_v2 = encrypt_shared_list(&lkey, sid, rev_v2, 2, epoch, &v2_content).unwrap();

    #[derive(Clone)]
    struct ServerState {
        row: Value,
        save_calls: usize,
        force_500: bool,
    }

    let srv_state = Arc::new(Mutex::new(ServerState {
        row: json!({
            "id": sid,
            "owner_id": alice_id,
            "epoch": epoch,
            "revision": rev_v1,
            "generation": 1,
            "ciphertext": ct_v1,
            "rotation_due": false
        }),
        save_calls: 0,
        force_500: false,
    }));
    let srv_h = Arc::clone(&srv_state);
    let grant_json = json!([{
        "list_id": sid,
        "user_id": alice_id,
        "epoch": epoch,
        "role": "owner",
        "wrapped_key": grant.wrapped_key,
        "signature": grant.signature,
        "accepted_at": "2026-01-01T00:00:00Z"
    }]);
    let rev_v2_srv = rev_v2.to_string();
    let ct_v2_srv = ct_v2.clone();

    let base_url = spawn_mock(move |method, path, body| {
        let mut st = srv_h.lock().unwrap();
        if method == "GET" && path.starts_with("/rest/v1/noticas_shared_lists") {
            return (200, json!([st.row]).to_string());
        }
        if method == "GET" && path.starts_with("/rest/v1/noticas_list_members") {
            return (200, grant_json.to_string());
        }
        if method == "POST" && path == "/rest/v1/rpc/noticas_save_shared_list" {
            st.save_calls += 1;
            if st.force_500 {
                return (500, json!({ "message": "transient error" }).to_string());
            }
            let p: Value = serde_json::from_str(body).unwrap();
            // Simulate Bob sneaking in v2 right before Alice's first save attempt!
            if st.save_calls == 1 && st.row["revision"] == rev_v1 {
                st.row["revision"] = json!(rev_v2_srv);
                st.row["generation"] = json!(2);
                st.row["ciphertext"] = json!(ct_v2_srv);
                return (200, json!([st.row]).to_string());
            }
            if st.row["revision"] != p["p_expected_revision"] {
                return (200, json!([st.row]).to_string());
            }
            st.row["revision"] = p["p_new_revision"].clone();
            st.row["epoch"] = p["p_epoch"].clone();
            st.row["generation"] = json!(st.row["generation"].as_u64().unwrap_or(1) + 1);
            st.row["ciphertext"] = p["p_ciphertext"].clone();
            return (200, "[]".to_string());
        }
        (200, "[]".to_string())
    });

    let dir = std::env::temp_dir().join(format!("noticas-bug18-{}", random_uuid()));
    fs::create_dir_all(&dir).unwrap();
    let client = SupabaseClient::new(&base_url, "key");

    // Part A: Transient 500 error must NOT wipe Alice's local edit
    let mut ws_a = initial_state(Some(alice_id));
    let mut alice_list = base_list.clone();
    alice_list.shared = Some(json!({
        "owner": alice_id,
        "signingKey": alice.keys.signing_public_key,
        "epoch": epoch,
        "members": [{ "id": bob_id, "email": "bob@test.local", "role": "editor", "publicKey": bob.keys.public_key }],
    }));
    alice_list.tasks.push(make_item("t-alice", "Bread"));
    ws_a.categories[0].lists = vec![alice_list];

    let mut store = LocalStore {
        workspace: ws_a,
        revision: Some("ws-r1".into()),
        generation: 1,
        pending: false,
        started_blank: false,
        base: None,
        shared_lists: HashMap::from([(
            sid.to_string(),
            json!({
                "content": v1_content,
                "key": export_list_key(&lkey),
                "epoch": epoch,
                "revision": "stale-rev",
            }),
        )]),
        shared_categories: HashMap::new(),
        stamp: Default::default(),
    };

    let session = ShareSession {
        dir: &dir,
        acc: &alice.acc,
        ws_key: &alice.ws_key,
        client: &client,
        token: "tok",
    };
    srv_state.lock().unwrap().force_500 = true;
    let snap1 = capture_local_shared_snapshot(&store.workspace);
    hydrate_and_sync_shared(&session, &mut store, &snap1, now + 200);
    assert!(
        store.workspace.categories[0].lists[0].tasks.iter().any(|t| t.id == "t-alice"),
        "Bug 18: 500 error on noticas_save_shared_list must NOT wipe Alice's local edit"
    );
    assert_eq!(
        store.shared_lists[sid]["content"], v1_content,
        "Bug 18: failed save must leave merge base untouched"
    );

    // Part B: Next sync succeeds after CAS conflict [v2] by re-merging Alice's Bread + Bob's Eggs!
    {
        let mut st = srv_state.lock().unwrap();
        st.force_500 = false;
        st.save_calls = 0;
    }
    let snap2 = capture_local_shared_snapshot(&store.workspace);
    hydrate_and_sync_shared(&session, &mut store, &snap2, now + 300);

    let local_ids: Vec<&str> = store.workspace.categories[0].lists[0]
        .tasks
        .iter()
        .map(|t| t.id.as_str())
        .collect();
    assert!(local_ids.contains(&"t-alice"), "Alice's Bread must survive CAS retry: {local_ids:?}");
    assert!(local_ids.contains(&"t-bob"), "Bob's Eggs must survive CAS retry: {local_ids:?}");

    let srv_row = srv_state.lock().unwrap().row.clone();
    let (raw, _) = noticas_core::shared_crypto::decrypt_shared_list(
        &lkey,
        sid,
        srv_row["revision"].as_str().unwrap(),
        epoch,
        srv_row["ciphertext"].as_str().unwrap(),
        1,
    )
    .unwrap();
    let srv_content = noticas_core::shared_list::read_shared_list(&raw, now + 300).unwrap();
    let srv_ids: Vec<&str> = srv_content["tasks"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|t| t["id"].as_str())
        .collect();
    assert!(srv_ids.contains(&"t-alice"), "Server must hold Alice's Bread: {srv_ids:?}");
    assert!(srv_ids.contains(&"t-bob"), "Server must hold Bob's Eggs: {srv_ids:?}");

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn bug19_and_20_rotate_list_key_handles_cas_conflict_and_preserves_merge_base() {
    let _serial = crate::hold_test_serial();
    let alice_id = "11111111-1111-4111-8111-111111111111";
    let bob_id = "22222222-2222-4222-8222-222222222222";
    let carol_id = "44444444-4444-4444-8444-444444444444";
    let sid = "33333333-3333-4333-8333-333333333333";
    let alice = make_account(alice_id, "alice@test.local");
    let bob = make_account(bob_id, "bob@test.local");
    let carol = make_account(carol_id, "carol@test.local");
    let now = 1_800_000_000_000i64;

    let (lkey, epoch) = new_list_key(1).unwrap();
    let grant_alice = make_list_grant(
        &lkey,
        &alice.keys.signing_key,
        &GrantSubject {
            list_id: sid,
            epoch,
            owner_id: alice_id,
            recipient_id: alice_id,
            recipient_public_key: &alice.keys.public_key,
            role: "owner",
            kind: GrantKind::List,
        },
    )
    .unwrap();

    let base_list = List {
        id: "l-local".into(),
        name: "Shared".into(),
        sort_order: None,
        tasks: vec![make_item("t-1", "Initial")],
        shared_id: Some(sid.into()),
        shared: Some(json!({
            "owner": alice_id,
            "signingKey": alice.keys.signing_public_key,
            "epoch": epoch,
            "members": [
                { "id": bob_id, "email": "bob@test.local", "role": "editor", "publicKey": bob.keys.public_key },
                { "id": carol_id, "email": "carol@test.local", "role": "viewer", "publicKey": carol.keys.public_key }
            ],
        })),
        reminders: None,
        sharing: None,
        unavailable: None,
        ..Default::default()
    };
    let v1_content = stamp_shared_list(None, &base_list, &[], now);
    let mut v2_list = base_list.clone();
    v2_list.tasks.push(make_item("t-bob-v2", "Bob's new task"));
    let v2_content = stamp_shared_list(Some(&v1_content), &v2_list, &[], now + 50);

    let rev_v1 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1";
    let rev_v2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2";
    let ct_v1 = encrypt_shared_list(&lkey, sid, rev_v1, 1, epoch, &v1_content).unwrap();
    let ct_v2 = encrypt_shared_list(&lkey, sid, rev_v2, 2, epoch, &v2_content).unwrap();

    struct RotSrv {
        row: Value,
        members: Vec<Value>,
        rot_calls: usize,
        always_conflict: bool,
    }
    let srv = Arc::new(Mutex::new(RotSrv {
        row: json!({
            "id": sid,
            "owner_id": alice_id,
            "epoch": 1,
            "revision": rev_v1,
            "generation": 1,
            "ciphertext": ct_v1,
            "rotation_due": false
        }),
        members: vec![
            json!({ "list_id": sid, "user_id": alice_id, "epoch": 1, "role": "owner", "wrapped_key": grant_alice.wrapped_key, "signature": grant_alice.signature, "accepted_at": "2026-01-01T00:00:00Z" }),
            json!({ "list_id": sid, "user_id": bob_id, "epoch": 1, "role": "editor", "wrapped_key": "w", "signature": "s", "accepted_at": "2026-01-01T00:00:00Z" }),
            json!({ "list_id": sid, "user_id": carol_id, "epoch": 1, "role": "viewer", "wrapped_key": "w", "signature": "s", "accepted_at": "2026-01-01T00:00:00Z" }),
        ],
        rot_calls: 0,
        always_conflict: true,
    }));
    let srv_h = Arc::clone(&srv);
    let rev_v2_srv = rev_v2.to_string();
    let ct_v2_srv = ct_v2.clone();

    let base_url = spawn_mock(move |method, path, body| {
        let mut st = srv_h.lock().unwrap();
        if method == "GET" && path.starts_with("/rest/v1/noticas_shared_lists") {
            return (200, json!([st.row]).to_string());
        }
        if method == "GET" && path.starts_with("/rest/v1/noticas_list_members") {
            if path.contains("user_id=eq.") {
                return (200, json!([st.members[0]]).to_string());
            }
            return (200, Value::Array(st.members.clone()).to_string());
        }
        if method == "POST" && path == "/rest/v1/rpc/noticas_rotate_list_key" {
            st.rot_calls += 1;
            if st.always_conflict {
                st.row["revision"] = json!(rev_v2_srv);
                st.row["generation"] = json!(2);
                st.row["ciphertext"] = json!(ct_v2_srv);
                return (200, json!([st.row]).to_string());
            }
            let p: Value = serde_json::from_str(body).unwrap();
            if st.rot_calls == 1 || st.row["revision"] != p["p_expected_revision"] {
                st.row["revision"] = json!(rev_v2_srv);
                st.row["generation"] = json!(2);
                st.row["ciphertext"] = json!(ct_v2_srv);
                return (200, json!([st.row]).to_string());
            }
            let new_ep = p["p_new_epoch"].as_i64().unwrap();
            st.row["revision"] = p["p_new_revision"].clone();
            st.row["epoch"] = json!(new_ep);
            st.row["generation"] = json!(st.row["generation"].as_u64().unwrap_or(1) + 1);
            st.row["ciphertext"] = p["p_ciphertext"].clone();
            if let Some(rem) = p["p_removed"].as_array() {
                let rids: Vec<&str> = rem.iter().filter_map(|v| v.as_str()).collect();
                st.members.retain(|m| !rids.contains(&m["user_id"].as_str().unwrap_or("")));
            }
            if let Some(grants) = p["p_grants"].as_array() {
                for g in grants {
                    let uid = g["user_id"].as_str().unwrap();
                    for m in &mut st.members {
                        if m["user_id"] == uid {
                            m["epoch"] = json!(new_ep);
                            m["wrapped_key"] = g["wrapped_key"].clone();
                            m["signature"] = g["signature"].clone();
                        }
                    }
                }
            }
            return (200, "[]".to_string());
        }
        (200, "[]".to_string())
    });

    let dir = std::env::temp_dir().join(format!("noticas-bug19-20-{}", random_uuid()));
    fs::create_dir_all(&dir).unwrap();
    let client = SupabaseClient::new(&base_url, "key");

    let mut ws = initial_state(Some(alice_id));
    ws.categories[0].lists = vec![base_list];
    let mut store = LocalStore {
        workspace: ws,
        revision: Some("ws-1".into()),
        generation: 1,
        pending: false,
        started_blank: false,
        base: None,
        shared_lists: HashMap::from([(
            sid.to_string(),
            json!({
                "content": v1_content,
                "key": export_list_key(&lkey),
                "epoch": 1,
                "revision": rev_v1,
            }),
        )]),
        shared_categories: HashMap::new(),
        stamp: Default::default(),
    };

    // Bug 19: Persistent CAS conflict must return Err and NOT advance pin.epoch (which would lock owner out via epoch_floor!)
    let res_fail = rotate_shared_list_key(
        &RemoteCtx {
            acc: &alice.acc,
            keys: &alice.keys,
            client: &client,
            token: "tok",
            now: now + 100,
        },
        &mut store,
        sid,
        &[carol_id.to_string()],
    );
    assert!(res_fail.is_err(), "Bug 19: exhausted CAS conflicts on rotate_list_key must return Err");
    assert_eq!(
        store.workspace.categories[0].lists[0].shared.as_ref().unwrap()["epoch"],
        1,
        "Bug 19: failed rotation must NOT bump pin.epoch and lock owner out"
    );

    // Bug 19 + 20: Reset server back to rev_v1, then on first rotate attempt Bob concurrently lands v2 (CAS conflict);
    // retry succeeds at epoch 2 WITH v2, AND store.shared_lists[sid].content stays v1 (matching store.workspace)
    // so the subsequent hydrate_and_sync_shared does NOT delete Bob's v2 task!
    {
        let mut st = srv.lock().unwrap();
        st.always_conflict = false;
        st.rot_calls = 0;
        st.row["revision"] = json!(rev_v1);
        st.row["generation"] = json!(1);
        st.row["ciphertext"] = json!(ct_v1);
    }
    let res_ok = rotate_shared_list_key(
        &RemoteCtx {
            acc: &alice.acc,
            keys: &alice.keys,
            client: &client,
            token: "tok",
            now: now + 200,
        },
        &mut store,
        sid,
        &[carol_id.to_string()],
    );
    assert_eq!(res_ok, Ok(2), "Bug 19: CAS conflict on rotate_list_key must retry and succeed at epoch 2");
    assert_eq!(
        store.shared_lists[sid]["content"], v1_content,
        "Bug 20: rotate_shared_list_key must NOT advance shared_lists cache to v2 while workspace stays at v1"
    );

    let snap = capture_local_shared_snapshot(&store.workspace);
    let session = ShareSession {
        dir: &dir,
        acc: &alice.acc,
        ws_key: &alice.ws_key,
        client: &client,
        token: "tok",
    };
    hydrate_and_sync_shared(&session, &mut store, &snap, now + 300);
    let ids: Vec<&str> = store.workspace.categories[0].lists[0]
        .tasks
        .iter()
        .map(|t| t.id.as_str())
        .collect();
    assert!(ids.contains(&"t-bob-v2"), "Bug 20: Bob's task from v2 must NOT be deleted on next sync: {ids:?}");

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn bug20_rotate_category_key_preserves_merge_base_with_concurrent_rename() {
    let _serial = crate::hold_test_serial();
    let alice_id = "11111111-1111-4111-8111-111111111111";
    let carol_id = "44444444-4444-4444-8444-444444444444";
    let sc_id = "55555555-5555-4555-8555-555555555555";
    let alice = make_account(alice_id, "alice@test.local");
    let carol = make_account(carol_id, "carol@test.local");
    let now = 1_800_000_000_000i64;

    let (ckey, epoch) = new_list_key(1).unwrap();
    let grant_alice = make_list_grant(
        &ckey,
        &alice.keys.signing_key,
        &GrantSubject {
            list_id: sc_id,
            epoch,
            owner_id: alice_id,
            recipient_id: alice_id,
            recipient_public_key: &alice.keys.public_key,
            role: "owner",
            kind: GrantKind::Category,
        },
    )
    .unwrap();

    let v1_cat = json!({
        "version": SHARED_CATEGORY_VERSION,
        "name": "Team v1",
        "icon": "briefcase",
        "at": { "name": now, "icon": now },
        "lists": [],
        "deleted": []
    });
    let v2_cat = json!({
        "version": SHARED_CATEGORY_VERSION,
        "name": "Team Renamed by Bob",
        "icon": "briefcase",
        "at": { "name": now + 50, "icon": now },
        "lists": [],
        "deleted": []
    });
    let rev_v1 = "cccccccc-cccc-4ccc-8ccc-ccccccccccc1";
    let rev_v2 = "cccccccc-cccc-4ccc-8ccc-ccccccccccc2";
    let ct_v1 = encrypt_shared_category(&ckey, sc_id, rev_v1, 1, epoch, &v1_cat).unwrap();
    let ct_v2 = encrypt_shared_category(&ckey, sc_id, rev_v2, 2, epoch, &v2_cat).unwrap();

    struct CatRotSrv {
        row: Value,
        members: Vec<Value>,
        rot_calls: usize,
    }
    let srv = Arc::new(Mutex::new(CatRotSrv {
        row: json!({
            "id": sc_id,
            "owner_id": alice_id,
            "epoch": 1,
            "revision": rev_v1,
            "generation": 1,
            "ciphertext": ct_v1,
            "rotation_due": false
        }),
        members: vec![
            json!({ "category_id": sc_id, "user_id": alice_id, "epoch": 1, "role": "owner", "wrapped_key": grant_alice.wrapped_key, "signature": grant_alice.signature, "accepted_at": "2026-01-01T00:00:00Z" }),
            json!({ "category_id": sc_id, "user_id": carol_id, "epoch": 1, "role": "editor", "wrapped_key": "w", "signature": "s", "accepted_at": "2026-01-01T00:00:00Z" }),
        ],
        rot_calls: 0,
    }));
    let srv_h = Arc::clone(&srv);
    let rev_v2_srv = rev_v2.to_string();
    let ct_v2_srv = ct_v2.clone();

    let base_url = spawn_mock(move |method, path, body| {
        let mut st = srv_h.lock().unwrap();
        if method == "GET" && path.starts_with("/rest/v1/noticas_shared_categories") {
            return (200, json!([st.row]).to_string());
        }
        if method == "GET" && path.starts_with("/rest/v1/noticas_category_members") {
            if path.contains("user_id=eq.") {
                return (200, json!([st.members[0]]).to_string());
            }
            return (200, Value::Array(st.members.clone()).to_string());
        }
        if method == "POST" && path == "/rest/v1/rpc/noticas_rotate_category_key" {
            st.rot_calls += 1;
            if st.rot_calls == 1 && st.row["revision"] == rev_v1 {
                st.row["revision"] = json!(rev_v2_srv);
                st.row["generation"] = json!(2);
                st.row["ciphertext"] = json!(ct_v2_srv);
                return (200, json!([st.row]).to_string());
            }
            let p: Value = serde_json::from_str(body).unwrap();
            let new_ep = p["p_new_epoch"].as_i64().unwrap();
            st.row["revision"] = p["p_new_revision"].clone();
            st.row["epoch"] = json!(new_ep);
            st.row["generation"] = json!(st.row["generation"].as_u64().unwrap_or(1) + 1);
            st.row["ciphertext"] = p["p_ciphertext"].clone();
            if let Some(grants) = p["p_grants"].as_array() {
                for g in grants {
                    let uid = g["user_id"].as_str().unwrap();
                    for m in &mut st.members {
                        if m["user_id"] == uid {
                            m["epoch"] = json!(new_ep);
                            m["wrapped_key"] = g["wrapped_key"].clone();
                            m["signature"] = g["signature"].clone();
                        }
                    }
                }
            }
            return (200, "[]".to_string());
        }
        (200, "[]".to_string())
    });

    let dir = std::env::temp_dir().join(format!("noticas-bug20-cat-{}", random_uuid()));
    fs::create_dir_all(&dir).unwrap();
    let client = SupabaseClient::new(&base_url, "key");

    let mut ws = initial_state(Some(alice_id));
    ws.categories[0] = Category {
        id: "cat-1".into(),
        name: "Team v1".into(),
        icon: Some("briefcase".into()),
        lists: vec![],
        shared_category_id: Some(sc_id.into()),
        shared_category: Some(json!({
            "owner": alice_id,
            "signingKey": alice.keys.signing_public_key,
            "epoch": 1,
            "members": [{ "id": carol_id, "email": "carol@test.local", "publicKey": carol.keys.public_key }]
        })),
        sharing: None,
        ..Default::default()
    };

    let mut store = LocalStore {
        workspace: ws,
        revision: Some("ws-1".into()),
        generation: 1,
        pending: false,
        started_blank: false,
        base: None,
        shared_lists: HashMap::new(),
        shared_categories: HashMap::from([(sc_id.to_string(), v1_cat.clone())]),
        stamp: Default::default(),
    };

    let res = rotate_shared_category_key(
        &RemoteCtx {
            acc: &alice.acc,
            keys: &alice.keys,
            client: &client,
            token: "tok",
            now: now + 100,
        },
        &mut store,
        sc_id,
        &[carol_id.to_string()],
    );
    assert_eq!(res, Ok(2), "Bug 19: category rotate CAS conflict must retry and succeed");

    let snap = capture_local_shared_snapshot(&store.workspace);
    let session = ShareSession {
        dir: &dir,
        acc: &alice.acc,
        ws_key: &alice.ws_key,
        client: &client,
        token: "tok",
    };
    hydrate_and_sync_shared(&session, &mut store, &snap, now + 200);
    assert_eq!(
        store.workspace.categories[0].name, "Team Renamed by Bob",
        "Bug 20: category rename by Bob must NOT be reverted to Team v1"
    );

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn bug21_shared_category_cas_conflict_retry_create_and_30_list_cap_set_aside() {
    let _serial = crate::hold_test_serial();
    let alice_id = "11111111-1111-4111-8111-111111111111";
    let sc_id = "66666666-6666-4666-8666-666666666666";
    let alice = make_account(alice_id, "alice@test.local");
    let now = 1_800_000_000_000i64;

    let (ckey, epoch) = new_list_key(1).unwrap();
    let grant = make_list_grant(
        &ckey,
        &alice.keys.signing_key,
        &GrantSubject {
            list_id: sc_id,
            epoch,
            owner_id: alice_id,
            recipient_id: alice_id,
            recipient_public_key: &alice.keys.public_key,
            role: "owner",
            kind: GrantKind::Category,
        },
    )
    .unwrap();

    // Scenario 1: CAS conflict on noticas_save_shared_category while promoting local list
    // Scenario 2: already_in clean["lists"] missing from server rows retries create_category_list
    let own_list_id = "own-list-1";
    let pre_sid = category_list_id(sc_id, "own-pre-list");
    let (pre_lkey, _) = new_list_key(1).unwrap();
    let pre_list = List {
        id: "own-pre-list".into(),
        name: "Stranded List".into(),
        sort_order: None,
        tasks: vec![make_item("t-stranded", "Keep me")],
        shared_id: None,
        shared: None,
        reminders: None,
        sharing: None,
        unavailable: None,
        ..Default::default()
    };
    let cat_v1 = json!({
        "version": SHARED_CATEGORY_VERSION,
        "name": "Shared Cat",
        "icon": "home",
        "at": { "name": now, "icon": now },
        "lists": [{ "id": pre_sid, "at": now, "keys": { "1": export_list_key(&pre_lkey) } }],
        "deleted": []
    });
    let cat_v2 = json!({
        "version": SHARED_CATEGORY_VERSION,
        "name": "Shared Cat v2",
        "icon": "home",
        "at": { "name": now + 10, "icon": now },
        "lists": [{ "id": pre_sid, "at": now, "keys": { "1": export_list_key(&pre_lkey) } }],
        "deleted": []
    });
    let rev_v1 = "dddddddd-dddd-4ddd-8ddd-ddddddddddd1";
    let rev_v2 = "dddddddd-dddd-4ddd-8ddd-ddddddddddd2";
    let ct_v1 = encrypt_shared_category(&ckey, sc_id, rev_v1, 1, epoch, &cat_v1).unwrap();
    let ct_v2 = encrypt_shared_category(&ckey, sc_id, rev_v2, 2, epoch, &cat_v2).unwrap();

    struct CatSrv {
        cat_row: Value,
        list_rows: Vec<Value>,
        save_calls: usize,
    }
    let srv = Arc::new(Mutex::new(CatSrv {
        cat_row: json!({
            "id": sc_id,
            "owner_id": alice_id,
            "epoch": 1,
            "revision": rev_v1,
            "generation": 1,
            "ciphertext": ct_v1,
            "rotation_due": false
        }),
        list_rows: Vec::new(),
        save_calls: 0,
    }));
    let srv_h = Arc::clone(&srv);
    let grant_json = json!([{
        "category_id": sc_id,
        "user_id": alice_id,
        "epoch": 1,
        "role": "owner",
        "wrapped_key": grant.wrapped_key,
        "signature": grant.signature,
        "accepted_at": "2026-01-01T00:00:00Z"
    }]);
    let rev_v2_srv = rev_v2.to_string();
    let ct_v2_srv = ct_v2.clone();

    let base_url = spawn_mock(move |method, path, body| {
        let mut st = srv_h.lock().unwrap();
        if method == "GET" && path.starts_with("/rest/v1/noticas_shared_categories") {
            return (200, json!([st.cat_row]).to_string());
        }
        if method == "GET" && path.starts_with("/rest/v1/noticas_category_members") {
            return (200, grant_json.to_string());
        }
        if method == "GET" && path.starts_with("/rest/v1/noticas_shared_lists") {
            if let Some(q_id) = path.split("?id=eq.").nth(1).and_then(|s| s.split('&').next()) {
                let found: Vec<Value> = st.list_rows.iter().filter(|r| r["id"] == q_id).cloned().collect();
                return (200, Value::Array(found).to_string());
            }
            return (200, Value::Array(st.list_rows.clone()).to_string());
        }
        if method == "POST" && path == "/rest/v1/rpc/noticas_save_shared_category" {
            st.save_calls += 1;
            if st.save_calls == 1 && st.cat_row["revision"] == rev_v1 {
                st.cat_row["revision"] = json!(rev_v2_srv);
                st.cat_row["generation"] = json!(2);
                st.cat_row["ciphertext"] = json!(ct_v2_srv);
                return (200, json!([st.cat_row]).to_string());
            }
            let p: Value = serde_json::from_str(body).unwrap();
            if st.cat_row["revision"] != p["p_expected_revision"] {
                return (200, json!([st.cat_row]).to_string());
            }
            st.cat_row["revision"] = p["p_new_revision"].clone();
            st.cat_row["generation"] = json!(st.cat_row["generation"].as_u64().unwrap_or(1) + 1);
            st.cat_row["ciphertext"] = p["p_ciphertext"].clone();
            return (200, "[]".to_string());
        }
        if method == "POST" && path == "/rest/v1/rpc/noticas_create_category_list" {
            let p: Value = serde_json::from_str(body).unwrap();
            let lid = p["p_list_id"].as_str().unwrap().to_string();
            st.list_rows.push(json!({
                "id": lid,
                "category_id": sc_id,
                "owner_id": alice_id,
                "epoch": p["p_epoch"],
                "revision": p["p_revision"],
                "generation": 1,
                "ciphertext": p["p_ciphertext"],
                "rotation_due": false,
                "deleted_at": Value::Null
            }));
            return (200, "null".to_string());
        }
        (200, "[]".to_string())
    });

    let dir = std::env::temp_dir().join(format!("noticas-bug21-{}", random_uuid()));
    fs::create_dir_all(&dir).unwrap();
    let client = SupabaseClient::new(&base_url, "key");

    let mut ws = initial_state(Some(alice_id));
    let new_own = List {
        id: own_list_id.into(),
        name: "New List".into(),
        sort_order: None,
        tasks: vec![make_item("t-new", "Promoted task")],
        shared_id: None,
        shared: None,
        reminders: None,
        sharing: None,
        unavailable: None,
        ..Default::default()
    };
    let shared_cat = Category {
        id: "cat-shared".into(),
        name: "Shared Cat".into(),
        icon: Some("home".into()),
        lists: vec![pre_list, new_own],
        shared_category_id: Some(sc_id.into()),
        shared_category: Some(json!({
            "owner": alice_id,
            "signingKey": alice.keys.signing_public_key,
            "epoch": 1,
            "members": []
        })),
        sharing: None,
        ..Default::default()
    };
    ws.categories.push(shared_cat);

    let mut store = LocalStore {
        workspace: ws,
        revision: Some("ws-1".into()),
        generation: 1,
        pending: false,
        started_blank: false,
        base: None,
        shared_lists: HashMap::new(),
        shared_categories: HashMap::from([(sc_id.to_string(), cat_v1)]),
        stamp: Default::default(),
    };

    let session = ShareSession {
        dir: &dir,
        acc: &alice.acc,
        ws_key: &alice.ws_key,
        client: &client,
        token: "tok",
    };
    let snap = capture_local_shared_snapshot(&store.workspace);
    hydrate_and_sync_shared(&session, &mut store, &snap, now + 100);

    let shared_c = store.workspace.categories.iter().find(|c| c.shared_category_id.as_deref() == Some(sc_id)).unwrap();
    assert_eq!(shared_c.lists.len(), 2, "both already_in retry and CAS-retried new list must be present");
    assert!(shared_c.lists.iter().all(|l| l.shared_id.is_some()), "both lists promoted with shared_id");
    assert_eq!(srv.lock().unwrap().list_rows.len(), 2, "both lists created on server");

    // Scenario 3: 30-list cap sets overflow local lists aside into personal category instead of dropping them!
    let mut full_lists_meta = Vec::new();
    {
        let mut st = srv.lock().unwrap();
        st.list_rows.clear();
        for i in 0..MAX_LISTS_PER_CATEGORY {
            let lid = format!("77777777-7777-4777-8777-{i:012x}");
            let (lk, _) = new_list_key(1).unwrap();
            let lcontent = json!({ "name": format!("Cap {i}"), "tasks": [], "trash": [] });
            let lrev = format!("88888888-8888-4888-8888-{i:012x}");
            let lct = encrypt_shared_list(&lk, &lid, &lrev, 1, 1, &lcontent).unwrap();
            full_lists_meta.push(json!({ "id": lid, "at": now, "keys": { "1": export_list_key(&lk) } }));
            st.list_rows.push(json!({
                "id": lid,
                "category_id": sc_id,
                "owner_id": alice_id,
                "epoch": 1,
                "revision": lrev,
                "generation": 1,
                "ciphertext": lct,
                "rotation_due": false,
                "deleted_at": Value::Null
            }));
        }
        let full_cat = json!({
            "version": SHARED_CATEGORY_VERSION,
            "name": "Full Cat",
            "icon": "home",
            "at": { "name": now, "icon": now },
            "lists": full_lists_meta,
            "deleted": []
        });
        let f_rev = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1";
        st.cat_row["revision"] = json!(f_rev);
        st.cat_row["generation"] = json!(10);
        st.cat_row["ciphertext"] = json!(encrypt_shared_category(&ckey, sc_id, f_rev, 10, 1, &full_cat).unwrap());
    }

    let mut ws3 = initial_state(Some(alice_id));
    let overflow_list = List {
        id: "overflow-local-1".into(),
        name: "Do Not Drop Me".into(),
        sort_order: None,
        tasks: vec![make_item("t-overflow", "Important offline item")],
        shared_id: None,
        shared: None,
        reminders: None,
        sharing: None,
        unavailable: None,
        ..Default::default()
    };
    ws3.categories.push(Category {
        id: "cat-shared-full".into(),
        name: "Full Cat".into(),
        icon: Some("home".into()),
        lists: vec![overflow_list],
        shared_category_id: Some(sc_id.into()),
        shared_category: Some(json!({
            "owner": alice_id,
            "signingKey": alice.keys.signing_public_key,
            "epoch": 1,
            "members": []
        })),
        sharing: None,
        ..Default::default()
    });
    let mut store3 = LocalStore {
        workspace: ws3,
        revision: Some("ws-3".into()),
        generation: 1,
        pending: false,
        started_blank: false,
        base: None,
        shared_lists: HashMap::new(),
        shared_categories: HashMap::new(),
        stamp: Default::default(),
    };
    let _ = take_gone_notices();
    let snap3 = capture_local_shared_snapshot(&store3.workspace);
    hydrate_and_sync_shared(&session, &mut store3, &snap3, now + 400);

    let moved_to_personal = store3
        .workspace
        .categories
        .iter()
        .filter(|c| !is_shared_category(c))
        .any(|c| c.lists.iter().any(|l| l.id == "overflow-local-1" && l.tasks.iter().any(|t| t.id == "t-overflow")));
    assert!(moved_to_personal, "Bug 21: overflow local list at 30-list cap must be set aside into personal category, not dropped");
    assert!(!take_gone_notices().is_empty(), "Bug 21: user should receive a notice when list is set aside");

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn a_list_moves_from_one_shared_category_into_another() {
    let _serial = crate::hold_test_serial();
    let alice_id = "11111111-1111-4111-8111-111111111111";
    let home_id = "66666666-6666-4666-8666-666666666661";
    let work_id = "66666666-6666-4666-8666-666666666662";
    let sid = "77777777-7777-4777-8777-777777777771";
    let alice = make_account(alice_id, "alice@test.local");
    let now = 1_800_000_000_000i64;
    let (lkey, _) = new_list_key(1).unwrap();
    let chores = json!({ "name": "Chores", "tasks": [], "trash": [] });
    let rev = "88888888-8888-4888-8888-888888888881";
    let pin = json!({ "owner": alice_id, "signingKey": alice.keys.signing_public_key, "epoch": 1, "members": [] });

    // Home holds Chores, and Work is empty.
    let mut cats = Vec::new();
    let mut grants = Vec::new();
    let mut contents = HashMap::new();
    for (id, name, lists) in [
        (home_id, "Home", json!([{ "id": sid, "at": now, "keys": { "1": export_list_key(&lkey) } }])),
        (work_id, "Work", json!([])),
    ] {
        let (ckey, epoch) = new_list_key(1).unwrap();
        let grant = make_list_grant(
            &ckey,
            &alice.keys.signing_key,
            &GrantSubject {
                list_id: id,
                epoch,
                owner_id: alice_id,
                recipient_id: alice_id,
                recipient_public_key: &alice.keys.public_key,
                role: "owner",
                kind: GrantKind::Category,
            },
        )
        .unwrap();
        let content = json!({
            "version": SHARED_CATEGORY_VERSION, "name": name, "icon": "home",
            "at": { "name": now, "icon": now }, "lists": lists, "deleted": []
        });
        let revision = random_uuid();
        cats.push(json!({
            "id": id, "owner_id": alice_id, "epoch": 1, "revision": revision, "generation": 1,
            "ciphertext": encrypt_shared_category(&ckey, id, &revision, 1, epoch, &content).unwrap(),
            "rotation_due": false
        }));
        grants.push(json!({
            "category_id": id, "user_id": alice_id, "epoch": 1, "role": "owner",
            "wrapped_key": grant.wrapped_key, "signature": grant.signature, "accepted_at": "2026-01-01T00:00:00Z"
        }));
        contents.insert(id.to_string(), content);
    }
    let rows = vec![json!({
        "id": sid, "category_id": home_id, "owner_id": alice_id, "epoch": 1, "revision": rev, "generation": 1,
        "ciphertext": encrypt_shared_list(&lkey, sid, rev, 1, 1, &chores).unwrap(),
        "rotation_due": false, "deleted_at": Value::Null
    })];
    struct Srv {
        cats: Vec<Value>,
        rows: Vec<Value>,
        refuse: bool,
    }
    let srv = Arc::new(Mutex::new(Srv { cats, rows, refuse: true }));
    let srv_h = Arc::clone(&srv);
    let base_url = spawn_mock(move |method, path, body| {
        let mut st = srv_h.lock().unwrap();
        let named = |row: &Value, field: &str| row[field].as_str().is_some_and(|id| path.contains(id));
        let found = |rows: &[Value], fields: &[&str]| {
            let found: Vec<&Value> = rows.iter().filter(|row| fields.iter().any(|f| named(row, f))).collect();
            (200, json!(found).to_string())
        };
        if method == "GET" && path.starts_with("/rest/v1/noticas_shared_categories") {
            return found(&st.cats, &["id"]);
        }
        if method == "GET" && path.starts_with("/rest/v1/noticas_category_members") {
            return found(&grants, &["category_id"]);
        }
        if method == "GET" && path.starts_with("/rest/v1/noticas_shared_lists") {
            return found(&st.rows, &["id", "category_id"]);
        }
        let p: Value = serde_json::from_str(body).unwrap_or(Value::Null);
        if path == "/rest/v1/rpc/noticas_save_shared_category" {
            let cat = st.cats.iter_mut().find(|c| c["id"] == p["p_id"]).unwrap();
            if cat["revision"] != p["p_expected_revision"] {
                return (200, json!([cat]).to_string());
            }
            cat["revision"] = p["p_new_revision"].clone();
            cat["generation"] = json!(cat["generation"].as_u64().unwrap() + 1);
            cat["ciphertext"] = p["p_ciphertext"].clone();
        }
        if path == "/rest/v1/rpc/noticas_create_category_list" {
            st.rows.push(json!({
                "id": p["p_list_id"], "category_id": p["p_category_id"], "owner_id": alice_id, "epoch": p["p_epoch"],
                "revision": p["p_revision"], "generation": 1, "ciphertext": p["p_ciphertext"],
                "rotation_due": false, "deleted_at": Value::Null
            }));
            return (200, "null".to_string());
        }
        if path == "/rest/v1/rpc/noticas_delete_category_list" {
            if st.refuse {
                return (400, json!({ "code": "P0001", "message": "refused" }).to_string());
            }
            let row = st.rows.iter_mut().find(|r| r["id"] == p["p_list_id"]).unwrap();
            row["deleted_at"] = json!("2027-01-15T00:00:00Z");
            return (200, "null".to_string());
        }
        (200, "[]".to_string())
    });

    let dir = std::env::temp_dir().join(format!("noticas-between-{}", random_uuid()));
    fs::create_dir_all(&dir).unwrap();
    let client = SupabaseClient::new(&base_url, "key");
    let mut ws = initial_state(Some(alice_id));
    for (id, sc_id, name, lists) in [
        ("home", home_id, "Home", vec![List {
            id: "chores".into(),
            name: "Chores".into(),
            tasks: vec![make_item("dishes", "Dishes")],
            shared_id: Some(sid.into()),
            shared: Some(json!({
                "owner": alice_id, "signingKey": alice.keys.signing_public_key, "epoch": 1, "category": home_id
            })),
            ..Default::default()
        }]),
        ("work", work_id, "Work", vec![]),
    ] {
        ws.categories.push(Category {
            id: id.into(),
            name: name.into(),
            icon: Some("home".into()),
            lists,
            shared_category_id: Some(sc_id.into()),
            shared_category: Some(pin.clone()),
            ..Default::default()
        });
    }
    let mut store = LocalStore {
        workspace: ws,
        revision: Some("ws-1".into()),
        generation: 1,
        pending: false,
        started_blank: false,
        base: None,
        shared_lists: HashMap::new(),
        shared_categories: contents,
        stamp: Default::default(),
    };
    let session = ShareSession { dir: &dir, acc: &alice.acc, ws_key: &alice.ws_key, client: &client, token: "tok" };
    let lists_of = |store: &LocalStore, id: &str| {
        store.workspace.categories.iter().find(|c| c.id == id).unwrap().lists.clone()
    };
    let go = |store: &mut LocalStore, to: &str| {
        super::actions::handle_move_out_category_list(&session, store, home_id, sid, to, None)
    };

    // To where it already is, and with the delete refused, nothing moves.
    assert!(go(&mut store, "home").contains("already in that category"));
    assert!(go(&mut store, "work").contains("\"ok\":false"));
    assert_eq!(lists_of(&store, "home").len(), 1);
    assert!(lists_of(&store, "work").is_empty());
    assert_eq!(srv.lock().unwrap().rows.len(), 1);

    srv.lock().unwrap().refuse = false;
    let answer = go(&mut store, "work");
    assert!(answer.contains("\"ok\":true"), "{answer}");
    assert!(lists_of(&store, "home").is_empty());
    let moved = lists_of(&store, "work");
    assert_eq!(moved.len(), 1);
    assert_eq!(moved[0].name, "Chores");
    assert_eq!(moved[0].tasks[0].title, "Dishes");
    let moved_sid = moved[0].shared_id.as_deref().expect("the copy is shared with everyone in Work");
    assert_ne!(moved_sid, sid);
    let st = srv.lock().unwrap();
    assert!(!st.rows[0]["deleted_at"].is_null(), "Chores is deleted in Home");
    assert_eq!(st.rows[1]["id"], moved_sid);
    assert_eq!(st.rows[1]["category_id"], work_id);
    let _ = fs::remove_dir_all(&dir);
}

/// Alice shares Books on its own with Bob, who is in Home, and Carol, who isn't.
#[test]
fn a_list_shared_on_its_own_moves_into_a_shared_category() {
    let _serial = crate::hold_test_serial();
    let alice_id = "11111111-1111-4111-8111-111111111111";
    let bob_id = "22222222-2222-4222-8222-222222222222";
    let carol_id = "33333333-3333-4333-8333-333333333333";
    let home_id = "66666666-6666-4666-8666-666666666661";
    let sid = "77777777-7777-4777-8777-777777777771";
    let alice = make_account(alice_id, "alice@test.local");
    let now = 1_800_000_000_000i64;
    let (lkey, _) = new_list_key(1).unwrap();
    let (ckey, _) = new_list_key(1).unwrap();
    let rev = "88888888-8888-4888-8888-888888888881";
    let books = List { id: "books".into(), name: "Books".into(), tasks: vec![make_item("dune", "Dune")], ..Default::default() };
    let content = stamp_shared_list(None, &books, &[], now);
    let cat = json!({
        "version": SHARED_CATEGORY_VERSION, "name": "Home", "icon": "home",
        "at": { "name": now, "icon": now }, "lists": [], "deleted": []
    });
    let grant = |key: &[u8; 32], id: &str, kind: GrantKind| {
        make_list_grant(
            key,
            &alice.keys.signing_key,
            &GrantSubject {
                list_id: id,
                epoch: 1,
                owner_id: alice_id,
                recipient_id: alice_id,
                recipient_public_key: &alice.keys.public_key,
                role: "owner",
                kind,
            },
        )
        .unwrap()
    };
    let (lg, cg) = (grant(&lkey, sid, GrantKind::List), grant(&ckey, home_id, GrantKind::Category));
    let at = "2026-01-01T00:00:00Z";
    let list_grants = vec![
        json!({ "list_id": sid, "user_id": alice_id, "epoch": 1, "role": "owner", "wrapped_key": lg.wrapped_key, "signature": lg.signature, "accepted_at": at }),
        json!({ "list_id": sid, "user_id": bob_id, "epoch": 1, "role": "editor", "accepted_at": at }),
        json!({ "list_id": sid, "user_id": carol_id, "epoch": 1, "role": "editor", "accepted_at": at }),
    ];
    let cat_grants = vec![
        json!({ "category_id": home_id, "user_id": alice_id, "epoch": 1, "role": "owner", "wrapped_key": cg.wrapped_key, "signature": cg.signature, "accepted_at": at }),
        json!({ "category_id": home_id, "user_id": bob_id, "epoch": 1, "role": "editor", "accepted_at": at }),
    ];
    #[derive(Default)]
    struct Srv {
        cat: Value,
        workspace: Option<Value>,
        rows: Vec<Value>,
        calls: Vec<String>,
        refuse: &'static str,
        members_down: bool,
    }
    let srv = Arc::new(Mutex::new(Srv {
        cat: json!({
            "id": home_id, "owner_id": alice_id, "epoch": 1, "revision": rev, "generation": 1,
            "ciphertext": encrypt_shared_category(&ckey, home_id, rev, 1, 1, &cat).unwrap(), "rotation_due": false
        }),
        rows: vec![json!({
            "id": sid, "category_id": Value::Null, "owner_id": alice_id, "epoch": 1, "revision": rev, "generation": 1,
            "ciphertext": encrypt_shared_list(&lkey, sid, rev, 1, 1, &content).unwrap(),
            "rotation_due": false, "deleted_at": Value::Null
        })],
        ..Default::default()
    }));
    let srv_h = Arc::clone(&srv);
    let base_url = spawn_mock(move |method, path, body| {
        let mut st = srv_h.lock().unwrap();
        let found = |rows: &[Value], fields: &[&str]| {
            // A query that names no ID asks for every row.
            let named = [sid, home_id].iter().any(|id| path.contains(id)) || path.contains("=eq.");
            let found: Vec<&Value> = rows
                .iter()
                .filter(|row| !named || fields.iter().any(|f| row[*f].as_str().is_some_and(|id| path.contains(id))))
                .filter(|row| !path.contains("user_id=eq.") || row["user_id"].as_str().is_some_and(|id| path.contains(id)))
                .collect();
            (200, json!(found).to_string())
        };
        if method == "GET" && path.starts_with("/rest/v1/noticas_shared_categories") {
            return found(std::slice::from_ref(&st.cat), &["id"]);
        }
        if method == "GET" && path.starts_with("/rest/v1/noticas_category_members") {
            return if st.members_down { (503, String::new()) } else { found(&cat_grants, &["category_id"]) };
        }
        if method == "GET" && path.starts_with("/rest/v1/noticas_list_members") {
            return found(&list_grants, &["list_id"]);
        }
        if method == "GET" && path.starts_with("/rest/v1/noticas_shared_lists") {
            return found(&st.rows, &["id", "category_id"]);
        }
        let p: Value = serde_json::from_str(body).unwrap_or(Value::Null);
        if path.starts_with("/rest/v1/noticas_workspaces") {
            if method != "GET" {
                st.workspace = Some(json!({ "revision": p["revision"], "ciphertext": p["ciphertext"] }));
            }
            return (200, json!(st.workspace.iter().collect::<Vec<_>>()).to_string());
        }
        let Some(rpc) = path.strip_prefix("/rest/v1/rpc/") else {
            return (200, "[]".to_string());
        };
        st.calls.push(rpc.to_string());
        if st.refuse == rpc {
            return (400, json!({ "code": "P0001", "message": "refused" }).to_string());
        }
        match rpc {
            "noticas_save_shared_category" => {
                if st.cat["revision"] != p["p_expected_revision"] {
                    return (200, json!([st.cat]).to_string());
                }
                st.cat["revision"] = p["p_new_revision"].clone();
                st.cat["generation"] = json!(st.cat["generation"].as_u64().unwrap() + 1);
                st.cat["ciphertext"] = p["p_ciphertext"].clone();
            }
            "noticas_create_category_list" => st.rows.push(json!({
                "id": p["p_list_id"], "category_id": p["p_category_id"], "owner_id": alice_id, "epoch": p["p_epoch"],
                "revision": p["p_revision"], "generation": 1, "ciphertext": p["p_ciphertext"],
                "rotation_due": false, "deleted_at": Value::Null
            })),
            "noticas_delete_category_list" => {
                let row = st.rows.iter_mut().find(|r| r["id"] == p["p_list_id"]).unwrap();
                row["deleted_at"] = json!("2027-01-15T00:00:00Z");
            }
            "noticas_delete_shared_list" => st.rows.retain(|r| r["id"] != p["p_id"]),
            _ => {}
        }
        (200, "[]".to_string())
    });

    let dir = std::env::temp_dir().join(format!("noticas-into-{}", random_uuid()));
    fs::create_dir_all(&dir).unwrap();
    let client = SupabaseClient::new(&base_url, "key");
    let signing = &alice.keys.signing_public_key;
    let mut ws = initial_state(Some(alice_id));
    ws.categories.push(Category {
        id: "own".into(),
        name: "Own".into(),
        icon: Some("home".into()),
        lists: vec![List {
            id: "books".into(),
            name: "Books".into(),
            tasks: vec![make_item("dune", "Dune")],
            shared_id: Some(sid.into()),
            shared: Some(json!({ "owner": alice_id, "signingKey": signing, "epoch": 1, "members": [
                { "id": bob_id, "email": "bob@test.local", "role": "editor" },
                { "id": carol_id, "email": "carol@test.local", "role": "editor" }
            ] })),
            ..Default::default()
        }],
        ..Default::default()
    });
    ws.categories.push(Category {
        id: "home".into(),
        name: "Home".into(),
        icon: Some("home".into()),
        shared_category_id: Some(home_id.into()),
        shared_category: Some(json!({ "owner": alice_id, "signingKey": signing, "epoch": 1, "members": [] })),
        ..Default::default()
    });
    let mut store = LocalStore {
        workspace: ws,
        revision: None,
        generation: 0,
        pending: false,
        started_blank: false,
        base: None,
        shared_lists: HashMap::new(),
        shared_categories: HashMap::from([(home_id.to_string(), cat)]),
        stamp: Default::default(),
    };
    let act = |store: &mut LocalStore, kind: &str| -> Value {
        let action = json!({ "type": kind, "sharedId": sid, "sharedCategoryId": home_id });
        let answer = super::actions::execute_share_action(
            &dir, &alice.acc, &alice.ws_key, &client, "tok", store, &action,
        );
        serde_json::from_str(&answer).unwrap()
    };
    let lists_of = |store: &LocalStore, id: &str| {
        store.workspace.categories.iter().find(|c| c.id == id).unwrap().lists.clone()
    };

    // Carol isn't in Home. Without an answer from the server nobody is said to be safe.
    let left = act(&mut store, "list_left_out");
    assert_eq!(left["sure"], true, "{left}");
    assert_eq!(left["people"].as_array().unwrap().len(), 1, "{left}");
    assert_eq!(left["people"][0]["email"], "carol@test.local");
    srv.lock().unwrap().members_down = true;
    assert_eq!(act(&mut store, "list_left_out")["ok"], false);
    srv.lock().unwrap().members_down = false;

    // Refused at either step, the list stays where it is, with everyone on it.
    for refuse in ["noticas_create_category_list", "noticas_delete_shared_list"] {
        srv.lock().unwrap().refuse = refuse;
        let answer = act(&mut store, "move_list_into_category");
        assert_eq!(answer["ok"], false, "{refuse}: {answer}");
        let own = lists_of(&store, "own");
        assert_eq!(own.len(), 1, "{refuse}");
        assert_eq!(own[0].shared_id.as_deref(), Some(sid), "{refuse}");
        assert_eq!(own[0].tasks.len(), 1, "{refuse}");
        assert_eq!(own[0].unavailable, None, "{refuse}");
        assert!(lists_of(&store, "home").is_empty(), "{refuse}");
        let mut st = srv.lock().unwrap();
        let calls = std::mem::take(&mut st.calls);
        assert!(calls.iter().any(|c| c == refuse), "{refuse} was never asked for: {calls:?} {answer}");
        assert!(st.rows.iter().any(|r| r["id"] == sid), "{refuse}");
        assert!(st.rows.iter().all(|r| r["id"] == sid || !r["deleted_at"].is_null()), "{refuse}");
    }

    srv.lock().unwrap().refuse = "";
    srv.lock().unwrap().calls.clear();
    let answer = act(&mut store, "move_list_into_category");
    assert_eq!(answer["ok"], true, "{answer}");
    assert!(lists_of(&store, "own").is_empty());
    let moved = lists_of(&store, "home");
    assert_eq!(moved.len(), 1);
    assert_eq!(moved[0].name, "Books");
    assert_eq!(moved[0].tasks[0].title, "Dune");
    let new_sid = moved[0].shared_id.clone().expect("the list is shared through Home");
    // Both lists can be on one board for a while, so the tasks don't keep their IDs.
    assert_ne!(moved[0].tasks[0].id, "dune");
    // What someone else on the old list is told once it is gone.
    let into = |name: &str, titles: &[&str]| {
        let titles: Vec<String> = titles.iter().map(|t| t.to_string()).collect();
        super::hydrate::moved_into(&store.workspace, name, &titles)
    };
    assert_eq!(into("Books", &["Dune", "Emma"]).as_deref(), Some("Home"));
    assert_eq!(into("Books", &["Emma", "Ulysses", "Dubliners"]), None);
    assert_eq!(into("Films", &["Dune"]), None);
    assert_ne!(new_sid, sid);
    let st = srv.lock().unwrap();
    assert!(st.rows.iter().all(|r| r["id"] != sid));
    assert!(st.rows.iter().any(|r| r["id"] == new_sid && r["deleted_at"].is_null()));
    let nth = |name: &str| st.calls.iter().position(|c| c == name).unwrap();
    assert!(nth("noticas_create_category_list") < nth("noticas_delete_shared_list"));
    let _ = fs::remove_dir_all(&dir);
}

const HANDOVER_SID: &str = "77777777-7777-4777-8777-777777777779";

/// The board of `me`, with Groceries, which `owner` shares, at key version 2.
fn store_with_groceries(me: &TestAccount, owner: &TestAccount, members: Option<Value>) -> LocalStore {
    let mut pin = json!({ "owner": owner.acc.id, "signingKey": owner.keys.signing_public_key, "epoch": 2 });
    if let Some(members) = members {
        pin["members"] = members;
    }
    let mut ws = initial_state(Some(&me.acc.id));
    ws.categories.push(Category {
        id: "home".into(),
        name: "Home".into(),
        lists: vec![List {
            id: "groceries".into(),
            name: "Groceries".into(),
            shared_id: Some(HANDOVER_SID.into()),
            shared: Some(pin),
            ..Default::default()
        }],
        ..Default::default()
    });
    LocalStore {
        workspace: ws,
        revision: Some("ws-1".into()),
        generation: 1,
        pending: false,
        started_blank: false,
        base: None,
        shared_lists: HashMap::from([(HANDOVER_SID.to_string(), json!({ "epoch": 2 }))]),
        shared_categories: HashMap::new(),
        stamp: Default::default(),
    }
}

/// The row of a request to take over Groceries, with a yes on it, whose handover names `people`.
fn accepted_request(from: &TestAccount, to: &TestAccount, epoch: i64, people: &[&TestAccount], now: i64) -> Value {
    let members: Vec<_> = people
        .iter()
        .map(|p| serde_json::from_value(member(p)).unwrap())
        .collect();
    let offer = noticas_core::shared_crypto::make_list_handover(
        &from.keys.signing_key, HANDOVER_SID, epoch, &from.acc.id, &to.acc.id, &to.keys.signing_public_key, &members, now,
    )
    .unwrap();
    json!({
        "list_id": HANDOVER_SID, "from_owner": from.acc.id, "to_user": to.acc.id, "epoch": epoch,
        "payload": offer.payload, "signature": offer.signature, "wrapped_challenge": offer.wrapped_challenge,
        "expires_at": "2027-01-20T00:00:00Z", "accepted_at": "2027-01-14T00:00:00Z", "declined_at": Value::Null
    })
}

fn member(who: &TestAccount) -> Value {
    json!({ "id": who.acc.id, "email": who.acc.email, "role": "editor", "publicKey": who.keys.public_key })
}

#[test]
fn an_owner_signs_a_handover_again_once_the_list_has_moved_on() {
    let _serial = crate::hold_test_serial();
    let now = 1_800_000_000_000i64;
    let pat = make_account("11111111-1111-4111-8111-1111111111a1", "pat@test.local");
    let sam = make_account("22222222-2222-4222-8222-2222222222a2", "sam@test.local");
    let kim = make_account("33333333-3333-4333-8333-3333333333a3", "kim@test.local");
    let (key, _) = new_list_key(2).unwrap();
    let grant = make_list_grant(
        &key,
        &pat.keys.signing_key,
        &GrantSubject {
            list_id: HANDOVER_SID,
            epoch: 2,
            owner_id: &pat.acc.id,
            recipient_id: &pat.acc.id,
            recipient_public_key: &pat.keys.public_key,
            role: "owner",
            kind: GrantKind::List,
        },
    )
    .unwrap();
    let grant = json!([{
        "list_id": HANDOVER_SID, "user_id": pat.acc.id, "epoch": 2, "role": "owner", "wrapped_key": grant.wrapped_key,
        "signature": grant.signature, "accepted_at": "2026-01-01T00:00:00Z"
    }]);
    let heirs = json!([{ "user_id": sam.acc.id, "signing_key": sam.keys.signing_public_key }]);
    // Kim was on the list when Sam was asked, and has left since, which changed the key.
    let request = Arc::new(Mutex::new(accepted_request(&pat, &sam, 1, &[&sam, &kim], now)));
    let asked: Arc<Mutex<Vec<Value>>> = Arc::default();
    let (request_h, asked_h) = (Arc::clone(&request), Arc::clone(&asked));
    let base_url = spawn_mock(move |_, path, body| {
        if path.starts_with("/rest/v1/noticas_list_handover_requests") {
            return (200, json!([*request_h.lock().unwrap()]).to_string());
        }
        if path.starts_with("/rest/v1/noticas_list_members") {
            return (200, grant.to_string());
        }
        if path == "/rest/v1/rpc/noticas_list_heir" {
            return (200, heirs.to_string());
        }
        if path == "/rest/v1/rpc/noticas_ask_to_take_list" {
            let p: Value = serde_json::from_str(body).unwrap();
            let mut row = request_h.lock().unwrap();
            for (field, sent) in [("epoch", "p_epoch"), ("payload", "p_payload"), ("signature", "p_signature"), ("wrapped_challenge", "p_wrapped_challenge")] {
                row[field] = p[sent].clone();
            }
            asked_h.lock().unwrap().push(p);
            return (200, "null".to_string());
        }
        (200, "[]".to_string())
    });
    let dir = std::env::temp_dir();
    let client = SupabaseClient::new(&base_url, "key");
    let session = ShareSession { dir: &dir, acc: &pat.acc, ws_key: &pat.ws_key, client: &client, token: "tok" };
    let mut store = store_with_groceries(&pat, &pat, Some(json!([member(&sam)])));

    // A list this device couldn't bring in step with the server is not at rest.
    follow_up_handovers(&session, &mut store, &mut HashSet::new(), now);
    assert!(asked.lock().unwrap().is_empty());

    let mut confirmed = HashSet::from([HANDOVER_SID.to_string()]);
    assert!(!follow_up_handovers(&session, &mut store, &mut confirmed, now + 61_000));
    {
        let asked = asked.lock().unwrap();
        assert_eq!(asked.len(), 1);
        assert_eq!((&asked[0]["p_renew"], &asked[0]["p_epoch"], &asked[0]["p_to"]), (&json!(true), &json!(2), &json!(sam.acc.id)));
        let handover = noticas_core::shared_crypto::open_list_handover_request(
            asked[0]["p_payload"].as_str().unwrap(), asked[0]["p_signature"].as_str().unwrap(), HANDOVER_SID, &pat.acc.id, &pat.keys.signing_public_key,
        )
        .unwrap();
        assert_eq!(handover.members.iter().map(|m| m.email.as_str()).collect::<Vec<_>>(), ["sam@test.local"]);
    }
    // The list hasn't moved on from this one, so it stands.
    follow_up_handovers(&session, &mut store, &mut confirmed, now + 122_000);
    assert_eq!(asked.lock().unwrap().len(), 1);
}

#[test]
fn a_waiting_yes_is_sent_again_for_the_newer_handover_and_the_list_becomes_this_accounts() {
    let _serial = crate::hold_test_serial();
    let _ = take_gone_notices();
    let now = 1_800_000_000_000i64;
    let pat = make_account("11111111-1111-4111-8111-1111111111b1", "pat@test.local");
    let sam = make_account("22222222-2222-4222-8222-2222222222b2", "sam@test.local");
    let kim = make_account("33333333-3333-4333-8333-3333333333b3", "kim@test.local");
    struct Srv {
        request: Value,
        answer: (u16, Value),
        yeses: Vec<Value>,
    }
    let srv = Arc::new(Mutex::new(Srv {
        request: accepted_request(&pat, &sam, 2, &[&sam, &kim], now),
        answer: (200, json!("waiting")),
        yeses: Vec::new(),
    }));
    let srv_h = Arc::clone(&srv);
    let base_url = spawn_mock(move |_, path, body| {
        let mut st = srv_h.lock().unwrap();
        if path.starts_with("/rest/v1/noticas_list_handover_requests") {
            return (200, json!([st.request]).to_string());
        }
        if path == "/rest/v1/rpc/noticas_answer_list_handover" {
            st.yeses.push(serde_json::from_str(body).unwrap());
            return (st.answer.0, st.answer.1.to_string());
        }
        (200, "[]".to_string())
    });
    let dir = std::env::temp_dir();
    let client = SupabaseClient::new(&base_url, "key");
    let session = ShareSession { dir: &dir, acc: &sam.acc, ws_key: &sam.ws_key, client: &client, token: "tok" };
    let mut store = store_with_groceries(&sam, &pat, None);
    let mut minute = 0;
    let mut look = |store: &mut LocalStore| {
        minute += 1;
        follow_up_handovers(&session, store, &mut HashSet::from([HANDOVER_SID.to_string()]), now + minute * 61_000)
    };

    // A yes the server took for this handover is not given to it again.
    look(&mut store);
    look(&mut store);
    assert_eq!(srv.lock().unwrap().yeses.len(), 1);

    // One nobody but the owner could have signed is never answered.
    srv.lock().unwrap().request = {
        let mut forged = accepted_request(&kim, &sam, 2, &[&sam], now);
        forged["from_owner"] = json!(pat.acc.id);
        forged
    };
    look(&mut store);
    assert_eq!(srv.lock().unwrap().yeses.len(), 1);

    // The owner's device signs again, but Sam's storage is full: he is told once, and it is tried again.
    {
        let mut st = srv.lock().unwrap();
        st.request = accepted_request(&pat, &sam, 2, &[&sam], now);
        st.answer = (400, json!({ "code": "NL005", "message": "Image storage is full" }));
    }
    look(&mut store);
    assert!(!look(&mut store));
    assert_eq!(srv.lock().unwrap().yeses.len(), 3);
    let told = take_gone_notices();
    assert_eq!(told.len(), 1, "{told:?}");
    assert!(told[0]["message"].as_str().unwrap().contains("“Groceries”"));

    // He makes room, and it goes through by itself.
    srv.lock().unwrap().answer = (200, json!("taken"));
    assert!(look(&mut store));
    let st = srv.lock().unwrap();
    let yes = st.yeses.last().unwrap();
    assert_eq!(yes["p_signature"], st.request["signature"]);
    assert!(yes["p_challenge"].is_string() && yes["p_to_signature"].is_string());
    let pin = list_pin(find_list_by_shared_id(&store.workspace, HANDOVER_SID).unwrap()).unwrap();
    assert_eq!((pin.owner.as_str(), pin.handed_over.unwrap().owner.as_str()), (sam.acc.id.as_str(), pat.acc.id.as_str()));
    assert!(store.pending);
}

#[test]
fn category_deleted_lists_and_purge_use_valid_schema_keys_map_and_list_name() {
    let _serial = crate::hold_test_serial();
    let owner_id = "11111111-1111-4111-8111-111111111111";
    let sc_id = "44444444-4444-4444-8444-444444444444";
    let lid_deleted = "55555555-5555-4555-8555-555555555555";
    let lid_in_lists = "66666666-6666-4666-8666-666666666666";
    let owner = make_account(owner_id, "owner@test.local");
    let now = 1_800_000_000_000i64;

    let (ckey, epoch) = new_list_key(1).unwrap();
    let cgrant = make_list_grant(
        &ckey,
        &owner.keys.signing_key,
        &GrantSubject {
            list_id: sc_id,
            epoch,
            owner_id,
            recipient_id: owner_id,
            recipient_public_key: &owner.keys.public_key,
            role: "owner",
            kind: GrantKind::Category,
        },
    )
    .unwrap();

    let (lkey1, _) = new_list_key(1).unwrap();
    let (lkey2, _) = new_list_key(1).unwrap();
    let list1 = List {
        id: "local-1".to_string(),
        name: "Archived Groceries".to_string(),
        tasks: vec![make_item("t1", "Milk")],
        ..Default::default()
    };
    let list2 = List {
        id: "local-2".to_string(),
        name: "Soft Deleted Packing".to_string(),
        tasks: vec![make_item("t2", "Passport")],
        ..Default::default()
    };
    let lrev1 = random_uuid();
    let lrev2 = random_uuid();
    let crev1 = random_uuid();
    let lct1 = encrypt_shared_list(
        &lkey1,
        lid_deleted,
        &lrev1,
        1,
        1,
        &stamp_shared_list(None, &list1, &[], now),
    )
    .unwrap();
    let lct2 = encrypt_shared_list(
        &lkey2,
        lid_in_lists,
        &lrev2,
        1,
        1,
        &stamp_shared_list(None, &list2, &[], now),
    )
    .unwrap();

    let cat_content = json!({
        "version": SHARED_CATEGORY_VERSION,
        "name": "Home",
        "icon": null,
        "at": { "name": now, "icon": now },
        "lists": [
            { "id": lid_in_lists, "at": now, "keys": { "1": export_list_key(&lkey2) } }
        ],
        "deleted": [
            { "id": lid_deleted, "at": now, "keys": { "1": export_list_key(&lkey1) } }
        ]
    });
    let cat_ct = encrypt_shared_category(&ckey, sc_id, &crev1, 1, 1, &cat_content).unwrap();

    let saved_cat_ct = Arc::new(Mutex::new(None::<(String, String)>));
    let saved_cat_ct_srv = Arc::clone(&saved_cat_ct);
    let purged_ids = Arc::new(Mutex::new(Vec::<String>::new()));
    let purged_ids_srv = Arc::clone(&purged_ids);

    let base_url = spawn_mock(move |_method, path, body| {
        if path.contains("rotation_due_at") {
            return (
                400,
                json!({ "code": "42703", "message": "column noticas_shared_categories.rotation_due_at does not exist" }).to_string(),
            );
        }
        if path.starts_with("/rest/v1/noticas_shared_categories") {
            return (
                200,
                json!([{
                    "id": sc_id,
                    "owner_id": owner_id,
                    "epoch": 1,
                    "revision": crev1,
                    "generation": 1,
                    "ciphertext": cat_ct,
                    "rotation_due": false
                }])
                .to_string(),
            );
        }
        if path.starts_with("/rest/v1/noticas_category_members") {
            return (
                200,
                json!([{
                    "category_id": sc_id,
                    "user_id": owner_id,
                    "epoch": 1,
                    "role": "owner",
                    "wrapped_key": cgrant.wrapped_key,
                    "signature": cgrant.signature,
                    "accepted_at": "2026-12-01T00:00:00Z"
                }])
                .to_string(),
            );
        }
        if path.starts_with("/rest/v1/noticas_shared_lists") {
            return (
                200,
                json!([
                    {
                        "id": lid_deleted,
                        "owner_id": owner_id,
                        "epoch": 1,
                        "revision": lrev1,
                        "generation": 1,
                        "ciphertext": lct1,
                        "category_id": sc_id,
                        "deleted_at": "2026-12-20T12:00:00Z"
                    },
                    {
                        "id": lid_in_lists,
                        "owner_id": owner_id,
                        "epoch": 1,
                        "revision": lrev2,
                        "generation": 1,
                        "ciphertext": lct2,
                        "category_id": sc_id,
                        "deleted_at": "2026-12-21T12:00:00Z"
                    }
                ])
                .to_string(),
            );
        }
        if path == "/rest/v1/rpc/noticas_purge_category_list" {
            let v: Value = serde_json::from_str(body).unwrap();
            purged_ids_srv
                .lock()
                .unwrap()
                .push(v["p_list_id"].as_str().unwrap().to_string());
            return (200, "null".to_string());
        }
        if path == "/rest/v1/rpc/noticas_save_shared_category" {
            let v: Value = serde_json::from_str(body).unwrap();
            *saved_cat_ct_srv.lock().unwrap() = Some((
                v["p_new_revision"].as_str().unwrap().to_string(),
                v["p_ciphertext"].as_str().unwrap().to_string(),
            ));
            return (200, json!({ "saved": true }).to_string());
        }
        (200, "[]".to_string())
    });

    let mut ws = initial_state(Some(owner_id));
    ws.categories.push(Category {
        id: "cat-shared".to_string(),
        name: "Home".to_string(),
        shared_category_id: Some(sc_id.to_string()),
        shared_category: Some(json!({
            "owner": owner_id,
            "signingKey": owner.keys.signing_public_key,
            "epoch": 1,
            "members": []
        })),
        ..Default::default()
    });
    let mut store = LocalStore {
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
    let dir = std::env::temp_dir().join(format!("noticas-cat-del-{}", random_uuid()));
    let _ = fs::create_dir_all(&dir);
    let client = SupabaseClient::new(&base_url, "key");

    let listed: Value = serde_json::from_str(&actions::execute_share_action(
        &dir,
        &owner.acc,
        &owner.ws_key,
        &client,
        "tok",
        &mut store,
        &json!({ "type": "category_deleted_lists", "sharedCategoryId": sc_id }),
    ))
    .unwrap();
    assert_eq!(listed["ok"], json!(true), "got: {listed}");
    let items = listed["lists"].as_array().unwrap();
    assert_eq!(items.len(), 2, "must include deleted lists from both deleted and lists arrays");
    assert!(items.iter().any(|i| i["id"] == lid_deleted && i["name"] == "Archived Groceries"));
    assert!(items.iter().any(|i| i["id"] == lid_in_lists && i["name"] == "Soft Deleted Packing"));

    let purged: Value = serde_json::from_str(&actions::execute_share_action(
        &dir,
        &owner.acc,
        &owner.ws_key,
        &client,
        "tok",
        &mut store,
        &json!({ "type": "purge_category_list", "sharedCategoryId": sc_id, "sharedId": lid_deleted }),
    ))
    .unwrap();
    assert_eq!(purged["ok"], json!(true), "got: {purged}");
    assert_eq!(purged_ids.lock().unwrap().as_slice(), &[lid_deleted]);

    let (new_rev, new_ct) = saved_cat_ct
        .lock()
        .unwrap()
        .clone()
        .expect("purge must save updated category content with purged list removed");
    let (plain_cat, _) =
        noticas_core::shared_crypto::decrypt_shared_category(&ckey, sc_id, &new_rev, 1, &new_ct, 1)
            .unwrap();
    assert!(
        plain_cat["deleted"]
            .as_array()
            .unwrap()
            .iter()
            .all(|e| e["id"] != lid_deleted),
        "purged list ID must be removed from category deleted array"
    );

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn sync_and_return_board_reports_pending_on_failure_and_persists_conflict() {
    let _serial = crate::hold_test_serial();
    let owner_id = "11111111-1111-4111-8111-111111111111";
    let owner = make_account(owner_id, "owner@test.local");
    let dir = std::env::temp_dir().join(format!("noticas-share-sync-status-{}", random_uuid()));
    fs::create_dir_all(&dir).unwrap();

    // 1. Server returns 500 on workspace sync: response must report "pending", not "synced".
    let fail_url = spawn_mock(|_method, path, _body| {
        if path.starts_with("/rest/v1/noticas_workspaces") {
            return (500, json!({ "message": "temporary outage" }).to_string());
        }
        (200, "[]".to_string())
    });
    let fail_client = SupabaseClient::new(&fail_url, "key");
    let session = ShareSession {
        dir: &dir,
        acc: &owner.acc,
        ws_key: &owner.ws_key,
        client: &fail_client,
        token: "tok",
    };
    let mut store = LocalStore {
        workspace: initial_state(Some(owner_id)),
        revision: Some(random_uuid()),
        generation: 2,
        pending: true,
        started_blank: false,
        base: None,
        shared_lists: HashMap::new(),
        shared_categories: HashMap::new(),
        stamp: Default::default(),
    };
    let res_pending = sync_and_return_board(&session, &mut store, &[]);
    assert_eq!(res_pending["syncStatus"], json!("pending"));
    assert_eq!(res_pending["hasPendingSync"], json!(true));

    // 2. Server returns a conflicting cloud workspace (different rev, no merge base):
    // response must persist conflict and report "conflict".
    let cloud_rev = random_uuid();
    let mut cloud_ws = initial_state(Some(owner_id));
    cloud_ws.categories[0].name = "Cloud Changed".to_string();
    let cloud_ct =
        noticas_core::crypto::encrypt_workspace(&owner.ws_key, owner_id, &cloud_rev, &cloud_ws, 3)
            .unwrap();
    let conflict_url = spawn_mock(move |_method, path, _body| {
        if path.starts_with("/rest/v1/noticas_workspaces") {
            return (
                200,
                json!([{
                    "revision": cloud_rev,
                    "ciphertext": cloud_ct
                }])
                .to_string(),
            );
        }
        (200, "[]".to_string())
    });
    let conflict_client = SupabaseClient::new(&conflict_url, "key");
    let session_conflict = ShareSession {
        dir: &dir,
        acc: &owner.acc,
        ws_key: &owner.ws_key,
        client: &conflict_client,
        token: "tok",
    };
    let res_conflict = sync_and_return_board(&session_conflict, &mut store, &[]);
    assert_eq!(res_conflict["syncStatus"], json!("conflict"));
    assert!(
        !res_conflict["conflict"].is_null(),
        "conflict summary must be included in board response"
    );
    assert!(
        crate::conflict::read(&dir, owner_id).is_some(),
        "conflict must be persisted to disk"
    );

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn accept_offer_rejects_mismatched_pinned_owner_signing_key() {
    let _serial = crate::hold_test_serial();
    let owner_id = "11111111-1111-4111-8111-111111111111";
    let recipient_id = "22222222-2222-4222-8222-222222222222";
    let existing_sid = "33333333-3333-4333-8333-333333333333";
    let new_sid = "44444444-4444-4444-8444-444444444444";

    let real_owner = make_account(owner_id, "owner@test.local");
    let spoofed_owner = make_account(owner_id, "owner@test.local");
    let recipient = make_account(recipient_id, "recipient@test.local");

    let (lkey, epoch) = new_list_key(1).unwrap();
    let spoofed_grant = make_list_grant(
        &lkey,
        &spoofed_owner.keys.signing_key,
        &GrantSubject {
            list_id: new_sid,
            epoch,
            owner_id,
            recipient_id,
            recipient_public_key: &recipient.keys.public_key,
            role: "editor",
            kind: GrantKind::List,
        },
    )
    .unwrap();
    let lrev = random_uuid();
    let list_content = stamp_shared_list(
        None,
        &List {
            id: "tmp".to_string(),
            name: "Spoofed".to_string(),
            ..Default::default()
        },
        &[],
        1_800_000_000_000,
    );
    let lct = encrypt_shared_list(&lkey, new_sid, &lrev, 1, epoch, &list_content).unwrap();
    let spoofed_skey = spoofed_owner.keys.signing_public_key.clone();

    let base_url = spawn_mock(move |_method, path, _body| {
        if path.starts_with("/rest/v1/noticas_list_members") {
            return (
                200,
                json!([{
                    "list_id": new_sid,
                    "user_id": recipient_id,
                    "epoch": epoch,
                    "role": "editor",
                    "wrapped_key": spoofed_grant.wrapped_key,
                    "signature": spoofed_grant.signature
                }])
                .to_string(),
            );
        }
        if path.starts_with("/rest/v1/noticas_shared_lists") {
            return (
                200,
                json!([{
                    "id": new_sid,
                    "owner_id": owner_id,
                    "epoch": epoch,
                    "revision": lrev,
                    "ciphertext": lct
                }])
                .to_string(),
            );
        }
        if path == "/rest/v1/rpc/noticas_list_owner_signing_key" {
            return (200, json!(spoofed_skey).to_string());
        }
        (200, "[]".to_string())
    });

    // Recipient already has an existing shared list pinning real_owner's signing key.
    let mut ws = initial_state(Some(recipient_id));
    ws.categories[0].lists.push(List {
        id: "pinned-local".to_string(),
        name: "Existing".to_string(),
        shared_id: Some(existing_sid.to_string()),
        shared: Some(json!({
            "owner": owner_id,
            "signingKey": real_owner.keys.signing_public_key,
            "epoch": 1
        })),
        ..Default::default()
    });
    let mut store = LocalStore {
        workspace: ws,
        revision: Some(random_uuid()),
        generation: 1,
        pending: false,
        started_blank: false,
        base: None,
        shared_lists: HashMap::new(),
        shared_categories: HashMap::new(),
        stamp: Default::default(),
    };
    let dir = std::env::temp_dir().join(format!("noticas-tofu-accept-{}", random_uuid()));
    fs::create_dir_all(&dir).unwrap();
    let client = SupabaseClient::new(&base_url, "key");

    let res: Value = serde_json::from_str(&actions::execute_share_action(
        &dir,
        &recipient.acc,
        &recipient.ws_key,
        &client,
        "tok",
        &mut store,
        &json!({
            "type": "accept_offer",
            "offerKind": "list",
            "sharedId": new_sid,
            "unnamed": false
        }),
    ))
    .unwrap();
    assert_eq!(res["ok"], json!(false), "must reject offer with mismatched pinned signing key");
    assert!(
        find_list_by_shared_id(&store.workspace, new_sid).is_none(),
        "rejected offer must not be added to workspace"
    );

    let _ = fs::remove_dir_all(&dir);
}
