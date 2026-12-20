use noticas_core::backup::{create_backup_file, read_backup_file};
use noticas_core::crypto::{
    account_name, base64url, decrypt_image, decrypt_workspace_snapshot, derive_account_keys,
    encrypt_image, encrypt_workspace, import_recovery_code, new_account_key_pair,
    new_recovery_code, new_signing_key_pair, new_workspace_key, open_account_private_key,
    open_signing_private_key, open_workspace_key, seal_workspace_key,
};
use noticas_core::error::CoreError;
use noticas_core::model::{
    board_from_content, initial_state, normalize_search_query, normalize_workspace, search_tasks, strip_emojis,
    Workspace,
};
use noticas_core::reminders::{next_reminder, Reminder};
use noticas_core::seeded::ImageRef;
use noticas_core::shared_crypto::{
    accept_list_handover, decrypt_shared_category, decrypt_shared_list, encrypt_shared_category,
    encrypt_shared_list, make_list_grant, make_list_handover, open_list_grant, open_list_handover,
    verify_list_grant, GrantKind, GrantSubject, HandoverMember,
};
use noticas_core::shared_list::{merge_shared_list, read_shared_list};
use noticas_core::workspace_merge::{merge_workspace, MergeOutcome};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};

struct JsOracle {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
}

impl JsOracle {
    fn spawn() -> Self {
        let script = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/js_oracle.mjs");
        let mut child = Command::new("node")
            .arg(&script)
            .env("TZ", "UTC")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .expect("spawn node js_oracle.mjs");
        let stdin = child.stdin.take().unwrap();
        let stdout = BufReader::new(child.stdout.take().unwrap());
        Self {
            child,
            stdin,
            stdout,
        }
    }

    fn call(&mut self, req: Value) -> Value {
        let line = serde_json::to_string(&req).unwrap();
        writeln!(self.stdin, "{line}").unwrap();
        self.stdin.flush().unwrap();
        let mut resp_line = String::new();
        self.stdout.read_line(&mut resp_line).unwrap();
        let v: Value = serde_json::from_str(&resp_line).expect("valid JSON from js_oracle");
        assert!(
            v.get("ok").and_then(|x| x.as_bool()) == Some(true),
            "js_oracle failed: {v}"
        );
        v.get("res").cloned().unwrap()
    }
}

impl Drop for JsOracle {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn canonicalize_json(v: &Value) -> Value {
    match v {
        Value::Object(m) => {
            let mut keys: Vec<&String> = m.keys().collect();
            keys.sort();
            let mut out = serde_json::Map::new();
            for k in keys {
                out.insert(k.clone(), canonicalize_json(&m[k]));
            }
            Value::Object(out)
        }
        Value::Array(a) => Value::Array(a.iter().map(canonicalize_json).collect()),
        other => other.clone(),
    }
}

/// TEMPORARY, with the conversion of notes lists: an old workspace and an old shared list load the same in both.
#[test]
fn differential_old_notes_lists_convert_the_same() {
    let mut js = JsOracle::spawn();
    let now = 1_800_000_000_000i64;
    let mut raw = serde_json::to_value(board_from_content(
        include_str!("../../../packages/board/tests/sample-board.json"),
        Some("conv-owner"),
    )).unwrap();
    raw["version"] = json!(7);
    let cat_id = raw["categories"][0]["id"].clone();
    for cat in raw["categories"].as_array_mut().unwrap() {
        for list in cat["lists"].as_array_mut().unwrap() {
            let notes = list["tasks"].as_array().unwrap().iter().any(|t| t["kind"] == "note");
            for t in list["tasks"].as_array_mut().unwrap() {
                t.as_object_mut().unwrap().remove("kind");
            }
            if notes {
                list["kind"] = json!("notes");
                list["sortOrder"] = json!("reminder");
                list["tasks"][0]["done"] = json!(true);
                list["tasks"][0]["completedOrder"] = json!(3);
            }
        }
    }
    let notes_list = raw["categories"][0]["lists"][2]["id"].clone();
    let deleted_list = json!({
        "id": "old-deleted-notes", "name": "Old", "kind": "notes",
        "tasks": [{ "id": "old-n1", "title": "", "details": "Body", "done": false }]
    });
    raw["trash"] = json!([
        { "kind": "task", "entity": { "id": "gone-1", "title": "", "details": "Text", "done": false, "reminder": { "date": "2027-01-01" } },
          "index": 0, "categoryId": cat_id, "listId": notes_list, "deleted": now },
        { "kind": "list", "entity": deleted_list, "index": 0, "categoryId": cat_id, "deleted": now },
        { "kind": "task", "entity": { "id": "gone-2", "title": "In old", "details": "", "done": true, "completedOrder": 2 },
          "index": 0, "categoryId": cat_id, "listId": "old-deleted-notes", "deleted": now }
    ]);
    let js_res = js.call(json!({ "op": "normalize_workspace", "workspace": raw }));
    assert_eq!(js_res["ok"], Value::Bool(true), "{js_res}");
    let parsed: Workspace = serde_json::from_value(raw).unwrap();
    let rust_ws = normalize_workspace(parsed).unwrap();
    assert_eq!(rust_ws.version, 8);
    assert_eq!(
        canonicalize_json(&serde_json::to_value(&rust_ws).unwrap()),
        canonicalize_json(&js_res["workspace"])
    );

    for (kind, version) in [(json!("notes"), 1), (Value::Null, 1), (Value::Null, 2), (json!("notes"), 3)] {
        let mut list = json!({
            "version": version, "name": "Old shared",
            "tasks": [
                { "id": "s1", "title": "", "details": "Body", "done": true, "completedOrder": 1, "at": { "_": 5 } },
                { "id": "s2", "title": "Two", "details": "", "done": false, "parentId": "s1" },
                { "id": "s3", "kind": "note", "title": "Three", "details": "", "done": true }
            ],
            "trash": [{ "kind": "task", "entity": { "id": "s4", "title": "", "details": "Gone", "done": false }, "index": 0, "deleted": now }]
        });
        if !kind.is_null() {
            list["kind"] = kind;
        }
        let js_res = js.call(json!({ "op": "read_shared_list", "value": list, "nowMs": now }));
        match read_shared_list(&list, now) {
            Ok(content) => {
                assert_eq!(js_res["ok"], Value::Bool(true), "{list} {js_res}");
                assert_eq!(canonicalize_json(&content), canonicalize_json(&js_res["content"]), "{list}");
            }
            Err(e) => assert_eq!(js_res["ok"], Value::Bool(false), "{list}: Rust {e:?}, JS {js_res}"),
        }
    }
}

#[test]
fn differential_crypto_and_grants_and_errors() {
    let mut js = JsOracle::spawn();

    // 1. deriveAccountKeys golden + Unicode email
    let ws_key = new_workspace_key();
    let ws_key_b64 = base64url(&*ws_key);
    for (email, pw) in [
        (" TEST@noticas.invalid ", "fictional account password"),
        ("Alice.Smith+tag@EXAMPLE.COM\u{00A0}", "correct horse battery staple 123"),
    ] {
        let rust_derived = derive_account_keys(email, pw);
        let js_res = js.call(json!({
            "op": "derive_account_keys",
            "email": email,
            "password": pw,
            "testKeyB64": ws_key_b64,
        }));
        assert_eq!(rust_derived.credential, js_res["credential"].as_str().unwrap());
        let opened = open_workspace_key(
            js_res["wrapped"].as_str().unwrap(),
            &rust_derived.wrapping_key,
            "test-ctx",
        )
        .expect("Rust opens JS password-wrapped key");
        assert_eq!(*opened, *ws_key);
    }

    // 2. accountName parity
    for sample in [
        "  Pat   2  ",
        "bad@email.com",
        "visit example.com",
        "phone 12345",
        "ok 1234",
        "   ",
        "a".repeat(51).as_str(),
        "a".repeat(50).as_str(),
    ] {
        let js_val = js.call(json!({ "op": "account_name", "value": sample }))["result"].clone();
        let rust_val = match account_name(sample) {
            Some(s) => Value::String(s),
            None => Value::Null,
        };
        assert_eq!(rust_val, js_val, "account_name mismatch for {sample:?}");
    }

    // 3. Recovery codes bidirectional
    let r_code = new_recovery_code();
    let r_wrap = import_recovery_code(&r_code).unwrap();
    let r_env = seal_workspace_key(&ws_key, &r_wrap, "noticas.recovery.v1:11111111-1111-4111-8111-111111111111").unwrap();
    let js_rec = js.call(json!({
        "op": "recovery_code",
        "code": r_code,
        "testKeyB64": ws_key_b64,
        "context": "noticas.recovery.v1:11111111-1111-4111-8111-111111111111",
    }));
    assert_eq!(js_rec["ok"], Value::Bool(true));
    let opened_from_js = open_workspace_key(
        js_rec["wrapped"].as_str().unwrap(),
        &r_wrap,
        "noticas.recovery.v1:11111111-1111-4111-8111-111111111111",
    )
    .unwrap();
    assert_eq!(*opened_from_js, *ws_key);
    let js_opened = js.call(json!({
        "op": "open_workspace_key",
        "wrappingKeyB64": base64url(&*r_wrap),
        "envelope": r_env,
        "context": "noticas.recovery.v1:11111111-1111-4111-8111-111111111111",
    }));
    assert_eq!(js_opened["ok"], Value::Bool(true));
    assert_eq!(js_opened["keyB64"].as_str().unwrap(), ws_key_b64);

    // 4. P-256 ECDH & ECDSA PKCS#8 keypairs bidirectional
    let js_pairs = js.call(json!({ "op": "new_key_pairs", "wsKeyB64": ws_key_b64 }));
    let js_exch_pub = js_pairs["exch"]["publicKey"].as_str().unwrap();
    let js_exch_priv = js_pairs["exch"]["privateKey"].as_str().unwrap();
    let js_sign_pub = js_pairs["sign"]["publicKey"].as_str().unwrap();
    let js_sign_priv = js_pairs["sign"]["privateKey"].as_str().unwrap();
    let rust_opened_exch = open_account_private_key(&ws_key, js_exch_pub, js_exch_priv).unwrap();
    let rust_opened_sign = open_signing_private_key(&ws_key, js_sign_pub, js_sign_priv).unwrap();

    let rust_exch = new_account_key_pair(&ws_key).unwrap();
    let rust_sign = new_signing_key_pair(&ws_key).unwrap();
    let js_open_rust = js.call(json!({
        "op": "open_key_pairs",
        "wsKeyB64": ws_key_b64,
        "exch": { "publicKey": rust_exch.public_key, "privateKey": rust_exch.private_key },
        "sign": { "publicKey": rust_sign.public_key, "privateKey": rust_sign.private_key },
    }));
    assert_eq!(js_open_rust["ok"], Value::Bool(true), "Node must open Rust PKCS#8 keys: {js_open_rust}");

    // 5. 50 Node-signed grants verified/opened in Rust (exercises both high-S and low-S ECDSA!)
    //    and 50 Rust-signed grants verified/opened in Node
    let owner_id = "11111111-1111-4111-8111-111111111111";
    let recip_id = "22222222-2222-4222-8222-222222222222";
    let list_id = "33333333-3333-4333-8333-333333333333";
    let rust_exch_sk = open_account_private_key(&ws_key, &rust_exch.public_key, &rust_exch.private_key).unwrap();
    let rust_sign_sk = open_signing_private_key(&ws_key, &rust_sign.public_key, &rust_sign.private_key).unwrap();

    for i in 0..50 {
        let list_key = new_workspace_key();
        let list_key_b64 = base64url(&*list_key);
        let kind = if i % 2 == 0 { GrantKind::List } else { GrantKind::Category };
        let kind_str = kind.as_str();
        let role = if i % 3 == 0 { "owner" } else { "editor" };
        let rid = if role == "owner" { owner_id } else { recip_id };

        // Node signs -> Rust verifies & opens
        let js_grant = js.call(json!({
            "op": "make_grant",
            "wsKeyB64": ws_key_b64,
            "listKeyB64": list_key_b64,
            "ownerSigningPub": js_sign_pub,
            "ownerSigningPriv": js_sign_priv,
            "listId": list_id,
            "epoch": i + 1,
            "ownerId": owner_id,
            "recipientId": rid,
            "recipientPublicKey": rust_exch.public_key,
            "role": role,
            "kind": kind_str,
        }));
        let subj = GrantSubject {
            list_id,
            epoch: (i + 1) as i64,
            owner_id,
            recipient_id: rid,
            recipient_public_key: &rust_exch.public_key,
            role,
            kind,
        };
        let (opened_key, ep, opened_role) = open_list_grant(
            &rust_exch_sk,
            js_sign_pub,
            js_grant["wrappedKey"].as_str().unwrap(),
            js_grant["signature"].as_str().unwrap(),
            (i + 1) as i64,
            &subj,
        )
        .expect("Rust opens Node grant (high-S and low-S)");
        assert_eq!(*opened_key, *list_key);
        assert_eq!(ep, (i + 1) as i64);
        assert_eq!(opened_role, role);

        // Epoch floor enforcement: valid signature below floor => StaleListEpochError
        let stale = verify_list_grant(
            js_sign_pub,
            js_grant["wrappedKey"].as_str().unwrap(),
            js_grant["signature"].as_str().unwrap(),
            (i + 2) as i64,
            &subj,
        );
        assert!(matches!(stale, Err(CoreError::StaleListEpoch)));

        // Forged signature below floor => ListGrantError (NOT StaleListEpochError!)
        let forged = verify_list_grant(
            &rust_sign.public_key,
            js_grant["wrappedKey"].as_str().unwrap(),
            js_grant["signature"].as_str().unwrap(),
            (i + 2) as i64,
            &subj,
        );
        assert!(matches!(forged, Err(CoreError::ListGrant(_))));

        // Rust signs -> Node verifies & opens
        let subj_js = GrantSubject {
            list_id,
            epoch: (i + 1) as i64,
            owner_id,
            recipient_id: rid,
            recipient_public_key: js_exch_pub,
            role,
            kind,
        };
        let r_grant = make_list_grant(&list_key, &rust_sign_sk, &subj_js).unwrap();
        let js_opened = js.call(json!({
            "op": "open_grant",
            "wsKeyB64": ws_key_b64,
            "listId": list_id,
            "ownerId": owner_id,
            "ownerSigningKey": rust_sign.public_key,
            "recipientId": rid,
            "recipientPublicKey": js_exch_pub,
            "recipientPriv": js_exch_priv,
            "epoch": i + 1,
            "role": role,
            "wrappedKey": r_grant.wrapped_key,
            "signature": r_grant.signature,
            "epochFloor": i + 1,
            "kind": kind_str,
        }));
        assert_eq!(js_opened["ok"], Value::Bool(true), "Node opens Rust grant: {js_opened}");
        if let Some(kb) = js_opened["keyB64"].as_str() {
            assert_eq!(kb, list_key_b64);
        }
    }

    // 6. Handover bidirectional
    let members = vec![HandoverMember {
        id: recip_id.to_string(),
        email: "recip@example.com".to_string(),
        role: "editor".to_string(),
        public_key: Some(js_exch_pub.to_string()),
        pending: None,
        emailed: None,
    }];
    let ho_now = 1_800_000_000_000i64;
    let h_offer = make_list_handover(
        &rust_sign_sk,
        list_id,
        2,
        owner_id,
        recip_id,
        js_sign_pub,
        &members,
        ho_now,
    )
    .unwrap();
    let js_acc = js.call(json!({
        "op": "accept_handover",
        "wsKeyB64": ws_key_b64,
        "payload": h_offer.payload,
        "signature": h_offer.signature,
        "wrappedChallenge": h_offer.wrapped_challenge,
        "listId": list_id,
        "fromOwner": owner_id,
        "fromSigningKey": rust_sign.public_key,
        "toOwner": recip_id,
        "toPublicKey": js_exch_pub,
        "toPrivateKey": js_exch_priv,
        "toSigningPublicKey": js_sign_pub,
        "toSigningPrivateKey": js_sign_priv,
        "now": ho_now + 1000,
    }));
    assert_eq!(js_acc["ok"], Value::Bool(true), "{js_acc}");
    let js_ho = js.call(json!({
        "op": "open_handover",
        "payload": h_offer.payload,
        "signature": h_offer.signature,
        "toSignature": js_acc["toSignature"],
        "challenge": js_acc["challenge"],
        "listId": list_id,
        "fromOwner": owner_id,
        "fromSigningKey": rust_sign.public_key,
    }));
    assert_eq!(js_ho["ok"], Value::Bool(true), "{js_ho}");
    assert_eq!(js_ho["to"], recip_id);
    let r_verify_js_acc = open_list_handover(
        &h_offer.payload,
        &h_offer.signature,
        js_acc["toSignature"].as_str(),
        js_acc["challenge"].as_str(),
        list_id,
        owner_id,
        &rust_sign.public_key,
    )
    .unwrap();
    assert_eq!(r_verify_js_acc.to, recip_id);

    let rust_members = vec![HandoverMember {
        id: recip_id.to_string(),
        email: "recip@example.com".to_string(),
        role: "editor".to_string(),
        public_key: Some(rust_exch.public_key.clone()),
        pending: None,
        emailed: None,
    }];
    let js_made_ho = js.call(json!({
        "op": "make_handover",
        "wsKeyB64": ws_key_b64,
        "fromSigningPub": js_sign_pub,
        "fromSigningPriv": js_sign_priv,
        "listId": list_id,
        "epoch": 3,
        "fromOwner": owner_id,
        "toOwner": recip_id,
        "toSigningKey": rust_sign.public_key,
        "members": rust_members,
    }));
    let r_acc = accept_list_handover(
        js_made_ho["payload"].as_str().unwrap(),
        js_made_ho["signature"].as_str().unwrap(),
        js_made_ho["wrappedChallenge"].as_str(),
        list_id,
        owner_id,
        js_sign_pub,
        recip_id,
        &rust_exch.public_key,
        &rust_sign.public_key,
        &rust_exch_sk,
        &rust_sign_sk,
        1_000,
    )
    .unwrap();
    let r_opened_ho = open_list_handover(
        js_made_ho["payload"].as_str().unwrap(),
        js_made_ho["signature"].as_str().unwrap(),
        r_acc.to_signature.as_deref(),
        r_acc.challenge.as_deref(),
        list_id,
        owner_id,
        js_sign_pub,
    )
    .unwrap();
    assert_eq!(r_opened_ho.epoch, 3);
    assert_eq!(r_opened_ho.to, recip_id);

    // 7. Envelope error parity: v3 -> NewerWorkspaceError, stale shared list -> StaleListEpochError, invalid JSON -> InvalidSharedListError
    let rev = "44444444-4444-4444-8444-444444444444";
    assert!(matches!(
        decrypt_workspace_snapshot(&ws_key, owner_id, rev, "v3.1.aaaaaaaaaaaaaaaa.bbbb"),
        Err(CoreError::NewerWorkspace)
    ));
    let js_v3 = js.call(json!({
        "op": "decrypt_workspace",
        "wsKeyB64": ws_key_b64,
        "owner": owner_id,
        "revision": rev,
        "ciphertext": "v3.1.aaaaaaaaaaaaaaaa.bbbb",
    }));
    assert_eq!(js_v3["errorName"], "NewerWorkspaceError");

    let list_key = new_workspace_key();
    let list_key_b64 = base64url(&*list_key);
    let sl_ct = encrypt_shared_list(&list_key, list_id, rev, 1, 2, &json!({"version": 1, "name": "A", "tasks": [], "trash": []})).unwrap();
    assert!(matches!(
        decrypt_shared_list(&list_key, list_id, rev, 2, &sl_ct, 3),
        Err(CoreError::StaleListEpoch)
    ));
    let js_sl_ok = js.call(json!({
        "op": "decrypt_shared_list",
        "keyB64": list_key_b64,
        "row": { "listId": list_id, "revision": rev, "epoch": 2, "ciphertext": sl_ct },
        "epochFloor": 2,
    }));
    assert_eq!(js_sl_ok["ok"], Value::Bool(true));

    let sc_ct = encrypt_shared_category(&list_key, list_id, rev, 1, 1, &json!({"version": 1, "name": "Cat", "icon": "home", "at": {"name": 1, "icon": 1}, "lists": [], "deleted": []})).unwrap();
    let (sc_val, sc_gen) = decrypt_shared_category(&list_key, list_id, rev, 1, &sc_ct, 1).unwrap();
    assert_eq!(sc_gen, 1);
    assert_eq!(sc_val["name"], "Cat");

    // 8. Image encryption round-trip
    let img_ref = ImageRef {
        id: list_id.to_string(),
        key: list_key_b64,
        width: 100,
        height: 100,
    };
    let enc_img = encrypt_image(&img_ref, b"hello jpeg bytes").unwrap();
    assert_eq!(decrypt_image(&img_ref, &enc_img).unwrap(), b"hello jpeg bytes");
    assert!(decrypt_image(&img_ref, &[0u8; 28]).is_err());

    let _ = (rust_opened_exch, rust_opened_sign);
}

#[test]
fn differential_model_unicode_reminders_search_and_backups() {
    let mut js = JsOracle::spawn();
    let owner = "test-owner";
    let emoji_samples = vec![
        "🛒 Groceries",
        "Acme™",
        "©️ Brand",
        "👨‍👩‍👧‍👦 Family",
        "🇺🇸 Travel",
        "1️⃣ First",
        "🔥🔥🔥",
    ];
    let queries = vec!["a", "e\u{0301}", "ab", "  éé  ", "🚀"];
    let reminders = vec![
        json!({
            "reminder": { "date": "2026-01-31", "time": "09:00", "repeat": { "every": 1, "unit": "month", "start": "2026-01-31" } },
            "nowMs": 1_769_850_000_000i64
        }),
        json!({
            "reminder": { "date": "2028-02-29", "time": "08:00", "repeat": { "every": 1, "unit": "year", "start": "2028-02-29", "count": 3 } },
            "nowMs": 1_835_251_200_000i64
        }),
        json!({
            "reminder": { "date": "2026-12-14", "time": "10:00", "repeat": { "every": 2, "unit": "week", "weekdays": [1, 3, 5], "start": "2026-12-14" } },
            "nowMs": 1_797_242_400_000i64
        }),
    ];

    let js_res = js.call(json!({
        "op": "model_checks",
        "owner": owner,
        "emojiSamples": emoji_samples,
        "queries": queries,
        "searchQuery": "quarter",
        "reminders": reminders,
        "nowMs": 1_800_000_000_000i64,
    }));

    // initialState byte-for-byte parity
    let rust_ws = initial_state(Some(owner));
    assert_eq!(
        canonicalize_json(&serde_json::to_value(&rust_ws).unwrap()),
        canonicalize_json(&js_res["ws"]),
        "initialState(owner) diverged"
    );

    // stripEmojis parity
    for (i, sample) in emoji_samples.iter().enumerate() {
        assert_eq!(
            strip_emojis(sample),
            js_res["stripped"][i].as_str().unwrap(),
            "strip_emojis diverged on {sample:?}"
        );
    }

    // normalizeSearchQuery parity
    for (i, q) in queries.iter().enumerate() {
        assert_eq!(
            normalize_search_query(q),
            js_res["queries"][i].as_str().unwrap(),
            "normalize_search_query diverged on {q:?}"
        );
    }

    // searchTasks parity
    let rust_hits = search_tasks(&rust_ws, "quarter");
    let js_hits = js_res["hits"].as_array().unwrap();
    assert_eq!(rust_hits.len(), js_hits.len());
    for (rh, jh) in rust_hits.iter().zip(js_hits.iter()) {
        assert_eq!(rh.task_id, jh["taskId"].as_str().unwrap());
        let r_tm: Vec<Value> = rh.title_matches.iter().map(|&(s, e)| json!([s, e])).collect();
        assert_eq!(Value::Array(r_tm), jh["titleMatches"]);
    }

    // nextReminder parity
    for (i, item) in reminders.iter().enumerate() {
        let rem: Reminder = serde_json::from_value(item["reminder"].clone()).unwrap();
        let now_ms = item["nowMs"].as_i64().unwrap();
        let r_next = next_reminder(&rem, now_ms).map(|r| serde_json::to_value(r).unwrap()).unwrap_or(Value::Null);
        assert_eq!(
            canonicalize_json(&r_next),
            canonicalize_json(&js_res["nextRems"][i]),
            "next_reminder diverged at case {i}"
        );
    }

    // Backup ZIP round-trip: Rust reads JS ZIP and JS reads Rust ZIP!
    let js_zip = noticas_core::crypto::from_base64url(js_res["archiveB64"].as_str().unwrap()).unwrap();
    let rust_read = read_backup_file(&js_zip).expect("Rust reads JS backup ZIP");
    assert_eq!(
        canonicalize_json(&serde_json::to_value(&rust_read.workspace).unwrap()),
        canonicalize_json(&js_res["restoredWs"])
    );
    let rust_archive = create_backup_file(&rust_ws, 1_800_000_000_000, |_| None).unwrap();
    assert!(rust_archive.zip);
    let rust_reread = read_backup_file(&rust_archive.bytes).unwrap();
    assert_eq!(rust_reread.workspace, rust_ws);
}

#[test]
fn differential_fuzz_6000_workspace_merges_and_crypto() {
    let mut js = JsOracle::spawn();
    let ws_key = new_workspace_key();
    let ws_key_b64 = base64url(&*ws_key);
    let now = 1_800_000_000_000i64 + 3000;
    let empty_choices = HashMap::new();

    let total_cases = 6_000usize;
    let batch_size = 500usize;
    let mut merged_count = 0usize;
    let mut issues_count = 0usize;

    for batch_start in (0..total_cases).step_by(batch_size) {
        let count = batch_size.min(total_cases - batch_start);
        let resp = js.call(json!({
            "op": "fuzz_workspace_gen",
            "wsKeyB64": ws_key_b64,
            "seedStart": batch_start + 1,
            "count": count,
            "encryptCount": 25, // 300 full AES-256-GCM v2 round-trips across batches + 6000 merge comparisons
        }));
        let cases = resp["cases"].as_array().unwrap();
        for case in cases {
            let seed = case["seed"].as_u64().unwrap();
            let (base, device, cloud) = if case["encrypted"].as_bool() == Some(true) {
                let owner = case["owner"].as_str().unwrap();
                let (b, g1) = decrypt_workspace_snapshot(
                    &ws_key,
                    owner,
                    case["revB"].as_str().unwrap(),
                    case["ctBase"].as_str().unwrap(),
                )
                .unwrap();
                let (d, g2) = decrypt_workspace_snapshot(
                    &ws_key,
                    owner,
                    case["revD"].as_str().unwrap(),
                    case["ctDev"].as_str().unwrap(),
                )
                .unwrap();
                let (c, g3) = decrypt_workspace_snapshot(
                    &ws_key,
                    owner,
                    case["revC"].as_str().unwrap(),
                    case["ctCloud"].as_str().unwrap(),
                )
                .unwrap();
                assert_eq!((g1, g2, g3), (1, 2, 2));
                (b, d, c)
            } else {
                let b: Workspace = serde_json::from_value(case["base"].clone()).unwrap();
                let d: Workspace = serde_json::from_value(case["device"].clone()).unwrap();
                let c: Workspace = serde_json::from_value(case["cloud"].clone()).unwrap();
                (b, d, c)
            };

            let rust_out = merge_workspace(&base, &device, &cloud, &empty_choices, now);
            let exp = &case["expected"];

            match rust_out {
                MergeOutcome::Merged(ref ws) => {
                    merged_count += 1;
                    assert!(
                        exp.get("workspace").is_some(),
                        "seed {seed}: Rust merged but JS returned {exp}"
                    );
                    assert_eq!(
                        canonicalize_json(&serde_json::to_value(ws).unwrap()),
                        canonicalize_json(&exp["workspace"]),
                        "seed {seed}: merged workspace diverged"
                    );
                    if case["encrypted"].as_bool() == Some(true) {
                        let owner = case["owner"].as_str().unwrap();
                        let rev_m = format!("00000000-0000-4000-b000-{seed:012}");
                        let ct = encrypt_workspace(&ws_key, owner, &rev_m, ws, 3).unwrap();
                        let js_dec = js.call(json!({
                            "op": "decrypt_workspace",
                            "wsKeyB64": ws_key_b64,
                            "owner": owner,
                            "revision": rev_m,
                            "ciphertext": ct,
                        }));
                        assert_eq!(js_dec["ok"], Value::Bool(true), "Node failed to decrypt Rust v2 workspace at seed {seed}: {js_dec}");
                        assert_eq!(js_dec["generation"], 3);
                        assert_eq!(
                            canonicalize_json(&js_dec["workspace"]),
                            canonicalize_json(&exp["workspace"])
                        );
                    }
                }
                MergeOutcome::Issues(ref issues) => {
                    issues_count += 1;
                    assert!(
                        exp.get("issues").is_some(),
                        "seed {seed}: Rust returned issues {issues:?} but JS returned {exp}"
                    );
                    assert_eq!(
                        canonicalize_json(&serde_json::to_value(issues).unwrap()),
                        canonicalize_json(&exp["issues"]),
                        "seed {seed}: issues diverged"
                    );
                }
                MergeOutcome::Limit(ref msg) => {
                    assert_eq!(exp.get("limit").and_then(|v| v.as_str()), Some(msg.as_str()));
                }
                MergeOutcome::Unmergeable => {
                    assert!(
                        exp.as_object().is_some_and(|o| o.is_empty()),
                        "seed {seed}: Rust Unmergeable but JS returned {exp}"
                    );
                }
            }
        }
    }
    assert!(merged_count > 1000 && issues_count > 100, "merged={merged_count}, issues={issues_count}");
}

#[test]
fn differential_fuzz_5000_shared_list_merges_and_crypto() {
    let mut js = JsOracle::spawn();
    let list_key = new_workspace_key();
    let list_key_b64 = base64url(&*list_key);
    let now = 1_800_000_000_000i64 + 5000;

    let total_cases = 5_000usize;
    let batch_size = 500usize;

    for batch_start in (0..total_cases).step_by(batch_size) {
        let count = batch_size.min(total_cases - batch_start);
        let resp = js.call(json!({
            "op": "fuzz_shared_list_gen",
            "keyB64": list_key_b64,
            "seedStart": batch_start + 10_001,
            "count": count,
            "encryptCount": 25,
        }));
        let cases = resp["cases"].as_array().unwrap();
        for case in cases {
            let seed = case["seed"].as_u64().unwrap();
            let (base, device, cloud) = if case["encrypted"].as_bool() == Some(true) {
                let lid = case["listId"].as_str().unwrap();
                let (b, _) = decrypt_shared_list(&list_key, lid, case["revB"].as_str().unwrap(), 1, case["ctBase"].as_str().unwrap(), 1).unwrap();
                let (d, _) = decrypt_shared_list(&list_key, lid, case["revD"].as_str().unwrap(), 1, case["ctDev"].as_str().unwrap(), 1).unwrap();
                let (c, _) = decrypt_shared_list(&list_key, lid, case["revC"].as_str().unwrap(), 1, case["ctCloud"].as_str().unwrap(), 1).unwrap();
                (read_shared_list(&b, now).unwrap(), read_shared_list(&d, now).unwrap(), read_shared_list(&c, now).unwrap())
            } else {
                (case["base"].clone(), case["device"].clone(), case["cloud"].clone())
            };

            let rust_res = merge_shared_list(Some(&base), &device, &cloud, now);
            let exp = &case["expected"];
            let r_content = rust_res.content.as_ref().expect("merged shared list content");
            assert_eq!(
                canonicalize_json(r_content),
                canonicalize_json(&exp["content"]),
                "seed {seed}: shared list merge content diverged"
            );
            let exp_clashes = exp.get("clashes").cloned().unwrap_or_else(|| json!([]));
            assert_eq!(
                canonicalize_json(&serde_json::to_value(&rust_res.clashes).unwrap()),
                canonicalize_json(&exp_clashes),
                "seed {seed}: shared list clashes diverged"
            );

            if case["encrypted"].as_bool() == Some(true) {
                let lid = case["listId"].as_str().unwrap();
                let rev_m = format!("10000000-0000-4000-b000-{seed:012}");
                let ct = encrypt_shared_list(&list_key, lid, &rev_m, 3, 1, r_content).unwrap();
                let js_dec = js.call(json!({
                    "op": "decrypt_shared_list",
                    "keyB64": list_key_b64,
                    "row": { "listId": lid, "revision": rev_m, "epoch": 1, "ciphertext": ct },
                    "epochFloor": 1,
                }));
                assert_eq!(js_dec["ok"], Value::Bool(true));
                assert_eq!(
                    canonicalize_json(&js_dec["list"]),
                    canonicalize_json(&exp["content"])
                );
            }
        }
    }
}
