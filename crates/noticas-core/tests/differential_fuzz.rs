use noticas_core::backup::{create_backup_file, read_backup_file};
use noticas_core::crypto::{
    account_name, base64url, decrypt_image, decrypt_workspace_snapshot, derive_account_keys,
    encrypt_image, encrypt_workspace, import_recovery_code, new_account_key_pair,
    new_recovery_code, new_signing_key_pair, new_workspace_key, open_account_private_key,
    open_signing_private_key, open_workspace_key, seal_reminder, seal_workspace_key,
};
use noticas_core::error::CoreError;
use noticas_core::model::{
    board_from_content, initial_state, normalize_search_query, normalize_workspace, search_tasks, strip_emojis,
    Category, Item, List, Workspace,
};
use noticas_core::reminders::{next_reminder, planned_reminders, reminder_moment_ms, Reminder};
use noticas_core::seeded::ImageRef;
use noticas_core::shared_crypto::{
    accept_list_handover, decrypt_shared_category, decrypt_shared_list, encrypt_shared_category,
    encrypt_shared_list, make_list_grant, make_list_handover, open_list_grant, open_list_handover,
    verify_list_grant, GrantKind, GrantSubject, HandoverMember,
};
use noticas_core::shared_list::{merge_shared_list, read_shared_category, read_shared_list, stamp_shared_list};
use noticas_core::workspace_merge::{merge_workspace, MergeChoice, MergeIssue, MergeOutcome};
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

    let sc_content = json!({"version": 1, "name": "Cat", "icon": "home", "at": {"name": 1, "icon": 1}, "lists": [], "deleted": []});
    let sc_ct = encrypt_shared_category(&list_key, list_id, rev, 1, 1, &sc_content).unwrap();
    let (sc_val, sc_gen) = decrypt_shared_category(&list_key, list_id, rev, 1, &sc_ct, 1).unwrap();
    assert_eq!(sc_gen, 1);
    assert_eq!(sc_val["name"], "Cat");

    // Bidirectional shared-category crypto (Rust -> JS and JS -> Rust)
    let js_sc_dec = js.call(json!({
        "op": "decrypt_shared_category",
        "keyB64": list_key_b64,
        "row": { "categoryId": list_id, "revision": rev, "epoch": 1, "ciphertext": sc_ct },
        "epochFloor": 1,
    }));
    assert_eq!(js_sc_dec["ok"], Value::Bool(true));
    assert_eq!(js_sc_dec["content"]["name"], "Cat");
    let js_sc_enc = js.call(json!({
        "op": "encrypt_shared_category",
        "keyB64": list_key_b64,
        "version": { "categoryId": list_id, "revision": rev, "generation": 2, "epoch": 3 },
        "content": sc_content,
    }));
    let js_sc_ct = js_sc_enc["ciphertext"].as_str().unwrap();
    let (rs_sc_val, rs_sc_gen) = decrypt_shared_category(&list_key, list_id, rev, 3, js_sc_ct, 3).unwrap();
    assert_eq!(rs_sc_gen, 2);
    assert_eq!(rs_sc_val["name"], "Cat");

    // 8. Image encryption round-trip (Rust <-> JS)
    let img_ref = ImageRef {
        id: list_id.to_string(),
        key: list_key_b64.clone(),
        width: 100,
        height: 100,
    };
    let enc_img = encrypt_image(&img_ref, b"hello jpeg bytes").unwrap();
    assert_eq!(decrypt_image(&img_ref, &enc_img).unwrap(), b"hello jpeg bytes");
    assert!(decrypt_image(&img_ref, &[0u8; 28]).is_err());

    let img_ref_json = json!({ "id": img_ref.id, "key": img_ref.key, "width": img_ref.width, "height": img_ref.height });
    let js_img_dec = js.call(json!({
        "op": "decrypt_image",
        "imageRef": img_ref_json,
        "cipherB64": base64url(&enc_img),
    }));
    assert_eq!(js_img_dec["ok"], Value::Bool(true));
    assert_eq!(
        noticas_core::crypto::from_base64url(js_img_dec["bytesB64"].as_str().unwrap()).unwrap(),
        b"hello jpeg bytes"
    );
    let js_img_enc = js.call(json!({
        "op": "encrypt_image",
        "imageRef": img_ref_json,
        "plainB64": base64url(b"from js image bytes"),
    }));
    let js_cipher = noticas_core::crypto::from_base64url(js_img_enc["bytesB64"].as_str().unwrap()).unwrap();
    assert_eq!(decrypt_image(&img_ref, &js_cipher).unwrap(), b"from js image bytes");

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
        json!({
            "reminder": { "date": "2026-12-01", "time": "09:00", "repeat": { "every": 1, "unit": "week", "weekdays": [5], "start": "2027-01-15" } },
            "nowMs": 1_796_119_200_000i64
        }),
    ];

    let js_res = js.call(json!({
        "op": "model_checks",
        "owner": owner,
        "emojiSamples": emoji_samples,
        "queries": queries,
        "searchQuery": "reminders",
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

    // searchTasks parity (including excerpt and excerpt_matches)
    let rust_hits = search_tasks(&rust_ws, "reminders");
    let js_hits = js_res["hits"].as_array().unwrap();
    assert!(!rust_hits.is_empty(), "expected non-empty search hits");
    assert_eq!(rust_hits.len(), js_hits.len());
    for (rh, jh) in rust_hits.iter().zip(js_hits.iter()) {
        assert_eq!(rh.task_id, jh["taskId"].as_str().unwrap());
        let r_tm: Vec<Value> = rh.title_matches.iter().map(|&(s, e)| json!([s, e])).collect();
        assert_eq!(Value::Array(r_tm), jh["titleMatches"]);
        assert_eq!(rh.excerpt, jh["excerpt"].as_str().unwrap());
        let r_em: Vec<Value> = rh.excerpt_matches.iter().map(|&(s, e)| json!([s, e])).collect();
        assert_eq!(Value::Array(r_em), jh["excerptMatches"]);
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
    let mut backup_ws = rust_ws.clone();
    backup_ws.categories[0].lists[0].tasks[0].images = Some(vec![noticas_core::seeded::starter_image(Some(owner))]);
    let js_zip = noticas_core::crypto::from_base64url(js_res["archiveB64"].as_str().unwrap()).unwrap();
    let rust_read = read_backup_file(&js_zip).expect("Rust reads JS backup ZIP");
    assert_eq!(
        canonicalize_json(&serde_json::to_value(&rust_read.workspace).unwrap()),
        canonicalize_json(&js_res["restoredWs"])
    );
    let rust_archive = create_backup_file(&backup_ws, 1_800_000_000_000, |_| None).unwrap();
    assert!(rust_archive.zip);
    let rust_reread = read_backup_file(&rust_archive.bytes).unwrap();
    assert_eq!(rust_reread.workspace, backup_ws);
}

fn assert_merge_outcome_eq(rust_out: &MergeOutcome, exp: &Value, ctx: &str) {
    match rust_out {
        MergeOutcome::Merged(ref ws) => {
            assert!(
                exp.get("workspace").is_some(),
                "{ctx}: Rust merged but JS returned {exp}"
            );
            assert_eq!(
                canonicalize_json(&serde_json::to_value(ws).unwrap()),
                canonicalize_json(&exp["workspace"]),
                "{ctx}: merged workspace diverged"
            );
        }
        MergeOutcome::Issues(ref issues) => {
            assert!(
                exp.get("issues").is_some(),
                "{ctx}: Rust returned issues {issues:?} but JS returned {exp}"
            );
            assert_eq!(
                canonicalize_json(&serde_json::to_value(issues).unwrap()),
                canonicalize_json(&exp["issues"]),
                "{ctx}: issues diverged"
            );
        }
        MergeOutcome::Limit(ref msg) => {
            assert_eq!(
                exp.get("limit").and_then(|v| v.as_str()),
                Some(msg.as_str()),
                "{ctx}: limit diverged"
            );
        }
        MergeOutcome::Unmergeable => {
            assert!(
                exp.as_object().is_some_and(|o| o.is_empty()),
                "{ctx}: Rust Unmergeable but JS returned {exp}"
            );
        }
    }
}

fn slice_utf16_prefix(s: &str, max_u16: usize) -> String {
    let units: Vec<u16> = s.encode_utf16().collect();
    let end = max_u16.min(units.len());
    String::from_utf16_lossy(&units[..end])
}

fn choose_for_strategy_rust(
    issue: &MergeIssue,
    idx: usize,
    round: usize,
    strategy: &str,
    details_text_used: &mut usize,
) -> MergeChoice {
    match strategy {
        "device" => MergeChoice::Device,
        "cloud" => MergeChoice::Cloud,
        _ => {
            if issue.id.starts_with("field:") && issue.id.ends_with(":details") {
                *details_text_used += 1;
                let dev_part = slice_utf16_prefix(&issue.device, 120);
                let cld_part = slice_utf16_prefix(&issue.cloud, 120);
                MergeChoice::DetailsText(format!("Merged details r{round}: {dev_part} | {cld_part}"))
            } else if (idx + round).is_multiple_of(2) {
                MergeChoice::Device
            } else {
                MergeChoice::Cloud
            }
        }
    }
}

fn verify_multi_round_resolutions(
    base: &Workspace,
    device: &Workspace,
    cloud: &Workspace,
    now_ms: i64,
    js_resolutions: &Value,
    ctx: &str,
) -> (usize, usize) {
    let mut multi_round_count = 0usize;
    let mut details_text_used = 0usize;
    for strategy in ["device", "cloud", "mixed"] {
        let js_rounds = js_resolutions[strategy]
            .as_array()
            .unwrap_or_else(|| panic!("{ctx}: missing JS rounds for {strategy}"));
        let mut choices: HashMap<String, MergeChoice> = HashMap::new();
        let mut rust_rounds = Vec::new();
        for round in 0..10 {
            let out = merge_workspace(base, device, cloud, &choices, now_ms);
            let next_issues = match &out {
                MergeOutcome::Issues(iss) => Some(iss.clone()),
                _ => None,
            };
            rust_rounds.push(out);
            let Some(iss) = next_issues else { break };
            for (idx, issue) in iss.iter().enumerate() {
                let c = choose_for_strategy_rust(issue, idx, round, strategy, &mut details_text_used);
                choices.insert(issue.id.clone(), c);
            }
        }
        if rust_rounds.len() > 2 {
            multi_round_count += 1;
        }
        assert_eq!(
            rust_rounds.len(),
            js_rounds.len(),
            "{ctx} ({strategy}): round count mismatch: Rust={} JS={}",
            rust_rounds.len(),
            js_rounds.len()
        );
        for (r_idx, (r_out, j_out)) in rust_rounds.iter().zip(js_rounds.iter()).enumerate() {
            assert_merge_outcome_eq(r_out, j_out, &format!("{ctx} ({strategy} round {r_idx})"));
        }
    }
    (multi_round_count, details_text_used)
}

fn workspace_task_titles(ws: &Workspace) -> HashMap<String, (String, String, bool)> {
    let mut map = HashMap::new();
    for cat in &ws.categories {
        for list in &cat.lists {
            for t in &list.tasks {
                map.insert(t.id.clone(), (t.title.clone(), t.details.clone(), t.done));
            }
        }
    }
    map
}

fn workspace_positions(ws: &Workspace) -> HashMap<String, (String, usize)> {
    let mut map = HashMap::new();
    for cat in &ws.categories {
        for (li, list) in cat.lists.iter().enumerate() {
            map.insert(format!("L:{}", list.id), (cat.id.clone(), li));
            for (ti, t) in list.tasks.iter().enumerate() {
                map.insert(format!("T:{}", t.id), (list.id.clone(), ti));
            }
        }
    }
    map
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
    let mut edited_cases = 0usize;
    let mut moved_cases = 0usize;
    let mut completed_cases = 0usize;
    let mut trashed_cases = 0usize;
    let mut archived_cases = 0usize;
    let mut multi_round_count = 0usize;
    let mut details_text_used = 0usize;

    for batch_start in (0..total_cases).step_by(batch_size) {
        let count = batch_size.min(total_cases - batch_start);
        let resp = js.call(json!({
            "op": "fuzz_workspace_gen",
            "wsKeyB64": ws_key_b64,
            "seedStart": batch_start + 1,
            "count": count,
            "encryptCount": 25,
            "resolveIssuesLimit": 250,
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

            // Track mutation coverage to ensure mutateWorkspace is genuinely exercising transitions!
            let base_tasks = workspace_task_titles(&base);
            let dev_tasks = workspace_task_titles(&device);
            let cld_tasks = workspace_task_titles(&cloud);
            if base_tasks.iter().any(|(id, (bt, bd, _))| {
                dev_tasks.get(id).is_some_and(|(dt, dd, _)| dt != bt || dd != bd)
                    || cld_tasks.get(id).is_some_and(|(ct, cd, _)| ct != bt || cd != bd)
            }) {
                edited_cases += 1;
            }
            if base_tasks.iter().any(|(id, (_, _, bdone))| {
                dev_tasks.get(id).is_some_and(|(_, _, ddone)| ddone != bdone)
                    || cld_tasks.get(id).is_some_and(|(_, _, cdone)| cdone != bdone)
            }) {
                completed_cases += 1;
            }
            let base_pos = workspace_positions(&base);
            let dev_pos = workspace_positions(&device);
            let cld_pos = workspace_positions(&cloud);
            if base_pos.iter().any(|(k, bp)| {
                dev_pos.get(k).is_some_and(|dp| dp != bp)
                    || cld_pos.get(k).is_some_and(|cp| cp != bp)
            }) {
                moved_cases += 1;
            }
            if !device.trash.is_empty() || !cloud.trash.is_empty() {
                trashed_cases += 1;
            }
            if device.categories.iter().any(|c| c.archived_at.is_some() || c.lists.iter().any(|l| l.archived_at.is_some()))
                || cloud.categories.iter().any(|c| c.archived_at.is_some() || c.lists.iter().any(|l| l.archived_at.is_some()))
            {
                archived_cases += 1;
            }

            let rust_out = merge_workspace(&base, &device, &cloud, &empty_choices, now);
            let exp = &case["expected"];
            assert_merge_outcome_eq(&rust_out, exp, &format!("seed {seed}"));

            match rust_out {
                MergeOutcome::Merged(ref ws) => {
                    merged_count += 1;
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
                MergeOutcome::Issues(_) => {
                    issues_count += 1;
                    if !case["resolutions"].is_null() {
                        let (mr, dt) = verify_multi_round_resolutions(
                            &base,
                            &device,
                            &cloud,
                            now,
                            &case["resolutions"],
                            &format!("seed {seed}"),
                        );
                        multi_round_count += mr;
                        details_text_used += dt;
                    }
                }
                MergeOutcome::Limit(_) | MergeOutcome::Unmergeable => {}
            }
        }
    }

    // Explicit multi-round cascading conflict test (Round 1: delete:<list> vs edits inside list;
    // Round 2 after keeping list: field:<task>:details + order:<list> + haptics conflicts!)
    {
        let mut base = initial_state(Some("multi-round-owner"));
        let cat_id = base.categories[0].id.clone();
        let list_id = base.categories[0].lists[0].id.clone();
        let t0 = base.categories[0].lists[0].tasks[0].id.clone();
        let t_last = base.categories[0].lists[0].tasks.last().unwrap().id.clone();

        // Device edits t0 details + reorders list; Cloud deletes the list (Round 1 = delete:<list>),
        // AND in another list both edit details + reorder + toggle haptics!
        let list2_id = base.categories[0].lists[1].id.clone();
        base = noticas_core::model::transition(
            &base,
            &json!({ "type": "task.add", "listId": list2_id, "title": "List 2 task" }),
            now - 300,
        )
        .unwrap();
        let t2_0 = base.categories[0].lists[1].tasks[0].id.clone();
        let mut dev = noticas_core::model::transition(
            &base,
            &json!({ "type": "task.edit", "id": t0, "details": "Device details inside deleted list" }),
            now - 200,
        )
        .unwrap();
        dev = noticas_core::model::transition(
            &dev,
            &json!({ "type": "task.edit", "id": t2_0, "details": "Device details in list 2" }),
            now - 190,
        )
        .unwrap();
        dev = noticas_core::model::transition(
            &dev,
            &json!({ "type": "task.move", "id": t_last, "listId": list_id, "toIndex": 0 }),
            now - 180,
        )
        .unwrap();
        dev = noticas_core::model::transition(&dev, &json!({ "type": "haptics", "enabled": false }), now - 170).unwrap();

        let mut cld = noticas_core::model::transition(
            &base,
            &json!({ "type": "list.delete", "categoryId": cat_id, "id": list_id }),
            now - 160,
        )
        .unwrap();
        cld = noticas_core::model::transition(
            &cld,
            &json!({ "type": "task.edit", "id": t2_0, "details": "Cloud details in list 2" }),
            now - 150,
        )
        .unwrap();
        let _ = list2_id;

        let js_multi = js.call(json!({
            "op": "resolve_workspace_issues_batch",
            "cases": [{ "base": base, "device": dev, "cloud": cld, "nowMs": now }],
        }));
        let (mr, dt) = verify_multi_round_resolutions(
            &base,
            &dev,
            &cld,
            now,
            &js_multi["results"][0],
            "explicit-multi-round",
        );
        multi_round_count += mr;
        details_text_used += dt;
    }

    assert!(
        merged_count > 1000 && issues_count > 500,
        "merged={merged_count}, issues={issues_count}"
    );
    assert!(
        edited_cases > 500 && moved_cases > 500 && completed_cases > 500 && trashed_cases > 500 && archived_cases > 200,
        "mutation coverage too low: edited={edited_cases}, moved={moved_cases}, completed={completed_cases}, trashed={trashed_cases}, archived={archived_cases}"
    );
    assert!(
        multi_round_count > 5 && details_text_used > 10,
        "choice resolution coverage too low: multi_round={multi_round_count}, details_text={details_text_used}"
    );
}

#[test]
fn differential_fuzz_5000_shared_list_merges_and_crypto() {
    let mut js = JsOracle::spawn();
    let list_key = new_workspace_key();
    let list_key_b64 = base64url(&*list_key);
    let now = 1_800_000_000_000i64 + 5000;

    let total_cases = 5_000usize;
    let batch_size = 500usize;
    let mut two_way_count = 0usize;
    let mut image_cases = 0usize;
    let mut capped_10_images = 0usize;
    let mut clash_cases = 0usize;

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
            let two_way = case["twoWay"].as_bool() == Some(true);
            if two_way {
                two_way_count += 1;
            }
            let (base, device, cloud) = if case["encrypted"].as_bool() == Some(true) {
                let lid = case["listId"].as_str().unwrap();
                let (b, _) = decrypt_shared_list(&list_key, lid, case["revB"].as_str().unwrap(), 1, case["ctBase"].as_str().unwrap(), 1).unwrap();
                let (d, _) = decrypt_shared_list(&list_key, lid, case["revD"].as_str().unwrap(), 1, case["ctDev"].as_str().unwrap(), 1).unwrap();
                let (c, _) = decrypt_shared_list(&list_key, lid, case["revC"].as_str().unwrap(), 1, case["ctCloud"].as_str().unwrap(), 1).unwrap();
                (read_shared_list(&b, now).unwrap(), read_shared_list(&d, now).unwrap(), read_shared_list(&c, now).unwrap())
            } else {
                (case["base"].clone(), case["device"].clone(), case["cloud"].clone())
            };

            let rust_res = merge_shared_list(if two_way { None } else { Some(&base) }, &device, &cloud, now);
            let exp = &case["expected"];
            match (&rust_res.content, exp.get("content")) {
                (Some(r_content), Some(j_content)) if !j_content.is_null() => {
                    assert_eq!(
                        canonicalize_json(r_content),
                        canonicalize_json(j_content),
                        "seed {seed}: shared list merge content diverged"
                    );
                    if let Some(tasks) = r_content["tasks"].as_array() {
                        for t in tasks {
                            if let Some(imgs) = t.get("images").and_then(|v| v.as_array()) {
                                image_cases += 1;
                                if imgs.len() == 10 {
                                    capped_10_images += 1;
                                }
                            }
                        }
                    }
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
                            canonicalize_json(j_content)
                        );
                    }
                }
                (None, Some(Value::Null)) | (None, None) => {}
                (r, j) => panic!("seed {seed}: shared list content presence diverged: Rust={r:?} JS={j:?}"),
            }
            let exp_clashes = exp.get("clashes").cloned().unwrap_or_else(|| json!([]));
            if !rust_res.clashes.is_empty() {
                clash_cases += 1;
            }
            assert_eq!(
                canonicalize_json(&serde_json::to_value(&rust_res.clashes).unwrap()),
                canonicalize_json(&exp_clashes),
                "seed {seed}: shared list clashes diverged"
            );
            let exp_overflow = exp.get("overflow").cloned().unwrap_or_else(|| json!([]));
            assert_eq!(
                canonicalize_json(&serde_json::to_value(&rust_res.overflow).unwrap()),
                canonicalize_json(&exp_overflow),
                "seed {seed}: shared list overflow diverged"
            );
        }
    }
    assert!(
        two_way_count >= 900 && image_cases > 500 && capped_10_images > 10 && clash_cases > 100,
        "shared list fuzz coverage: two_way={two_way_count}, images={image_cases}, capped10={capped_10_images}, clashes={clash_cases}"
    );
}

#[test]
fn differential_transitions_markdown_choices_and_two_way_shared_merge() {
    let mut js = JsOracle::spawn();
    let owner = "diff-owner";
    let steps = vec![
        (json!({ "type": "category.add", "id": "cat-work", "name": "Work", "icon": "briefcase" }), 1_800_000_000_100i64),
        (json!({ "type": "category.add", "id": "cat-noicon", "name": "Later" }), 1_800_000_000_150),
        (json!({ "type": "category.select", "categoryId": "cat-work", "id": "cat-work" }), 1_800_000_000_180),
        (json!({ "type": "list.add", "categoryId": "cat-work", "id": "list-sprint", "name": "Sprint" }), 1_800_000_000_200),
        (json!({ "type": "list.sort", "categoryId": "cat-work", "listId": "list-sprint", "id": "list-sprint", "sortOrder": "reminder" }), 1_800_000_000_220),
        (json!({ "type": "list.sort", "categoryId": "cat-work", "listId": "list-sprint", "id": "list-sprint", "sortOrder": "manual" }), 1_800_000_000_250),
        (json!({ "type": "task.add", "categoryId": "cat-work", "listId": "list-sprint", "id": "t1", "title": "Ship it", "details": "Check parity" }), 1_800_000_000_300),
        (json!({ "type": "task.add", "categoryId": "cat-work", "listId": "list-sprint", "id": "n1", "kind": "note", "title": "Notes", "details": "Line 1\nLine 2" }), 1_800_000_000_400),
        (json!({ "type": "task.toggle", "categoryId": "cat-work", "listId": "list-sprint", "taskId": "t1", "id": "t1" }), 1_800_000_000_500),
        (json!({ "type": "task.edit", "categoryId": "cat-work", "listId": "list-sprint", "taskId": "t1", "id": "t1", "title": "Shipped", "details": "Verified" }), 1_800_000_000_600),
        (json!({ "type": "task.kind", "categoryId": "cat-work", "listId": "list-sprint", "taskId": "n1", "id": "n1", "kind": "task" }), 1_800_000_000_700),
        (json!({ "type": "list.rename", "categoryId": "cat-work", "listId": "list-sprint", "id": "list-sprint", "name": "Sprint 2" }), 1_800_000_000_800),
        (json!({ "type": "category.rename", "categoryId": "cat-work", "id": "cat-work", "name": "Work Items" }), 1_800_000_000_900),
        (json!({ "type": "task.delete", "categoryId": "cat-work", "listId": "list-sprint", "taskId": "t1", "id": "t1" }), 1_800_000_000_920),
        (json!({ "type": "category.select", "categoryId": "cat-noicon", "id": "cat-noicon" }), 1_800_000_000_940),
        (json!({ "type": "undo", "deletedId": "t1" }), 1_800_000_000_960),
    ];

    let mut rs_ws = initial_state(Some(owner));
    for (action, now_ms) in &steps {
        rs_ws = noticas_core::model::transition(&rs_ws, action, *now_ms).unwrap();
    }
    let js_steps: Vec<Value> = steps
        .iter()
        .map(|(a, ms)| json!({ "action": a, "nowMs": ms }))
        .collect();
    let js_res = js.call(json!({
        "op": "transition_sequence",
        "owner": owner,
        "steps": js_steps,
    }));
    assert_eq!(js_res["valid"], Value::Bool(true));
    assert!(noticas_core::model::validate_state(&rs_ws));
    assert_eq!(
        canonicalize_json(&serde_json::to_value(&rs_ws).unwrap()),
        canonicalize_json(&js_res["workspace"]),
        "transition sequence diverged between Rust and JS"
    );

    // Markdown export parity
    let rs_md = noticas_core::markdown_export::markdown_files(&rs_ws, |_| String::new());
    let js_md = js.call(json!({ "op": "markdown_export", "workspace": rs_ws }));
    let rs_md_val: Vec<Value> = rs_md
        .iter()
        .map(|file| json!({ "name": file.name, "text": file.text }))
        .collect();
    assert_eq!(
        canonicalize_json(&Value::Array(rs_md_val)),
        canonicalize_json(&js_md["files"]),
        "markdown_files diverged between Rust and JS"
    );

    // 3-way workspace merge with explicit user choices
    let base = initial_state(Some(owner));
    let dev = noticas_core::model::transition(
        &base,
        &json!({ "type": "category.rename", "categoryId": base.categories[0].id, "id": base.categories[0].id, "name": "Device Name" }),
        1_800_000_001_000,
    ).unwrap();
    let cld = noticas_core::model::transition(
        &base,
        &json!({ "type": "category.rename", "categoryId": base.categories[0].id, "id": base.categories[0].id, "name": "Cloud Name" }),
        1_800_000_001_500,
    ).unwrap();
    let conflict_res = merge_workspace(&base, &dev, &cld, &HashMap::new(), 1_800_000_002_000);
    let MergeOutcome::Issues(issues) = conflict_res else {
        panic!("expected conflict on category rename");
    };
    let issue_id = issues[0].id.clone();
    for (rs_choice, js_choice) in [
        (MergeChoice::Device, json!("device")),
        (MergeChoice::Cloud, json!("cloud")),
    ] {
        let mut rs_choices = HashMap::new();
        rs_choices.insert(issue_id.clone(), rs_choice);
        let rs_merged = merge_workspace(&base, &dev, &cld, &rs_choices, 1_800_000_002_000);
        let MergeOutcome::Merged(rs_out) = rs_merged else {
            panic!("expected resolved merge");
        };
        let js_merged = js.call(json!({
            "op": "merge_workspace_choices",
            "base": base,
            "device": dev,
            "cloud": cld,
            "choices": { &issue_id: js_choice },
            "nowMs": 1_800_000_002_000i64,
        }));
        assert!(
            js_merged.get("workspace").is_some(),
            "expected merged workspace from JS, got {js_merged}"
        );
        assert_eq!(
            canonicalize_json(&serde_json::to_value(&rs_out).unwrap()),
            canonicalize_json(&js_merged["workspace"]),
            "resolved merge diverged for choice {js_choice}"
        );
    }

    // 2-way shared list merge (base = None)
    let dev_sl = noticas_core::shared_list::stamp_shared_list(None, &rs_ws.categories[0].lists[0], &[], 1_800_000_002_000);
    let cld_sl = noticas_core::shared_list::stamp_shared_list(None, &base.categories[0].lists[0], &[], 1_800_000_002_500);
    let rs_two = merge_shared_list(None, &dev_sl, &cld_sl, 1_800_000_003_000);
    let js_two = js.call(json!({
        "op": "merge_shared_list_two_way",
        "device": dev_sl,
        "cloud": cld_sl,
        "nowMs": 1_800_000_003_000i64,
    }));
    assert_eq!(
        canonicalize_json(&serde_json::to_value(&rs_two.content).unwrap()),
        canonicalize_json(&js_two["content"]),
        "2-way shared list merge diverged between Rust and JS"
    );
}

#[test]
fn differential_importers_and_image_backups() {
    let mut js = JsOracle::spawn();

    // 1. Google Tasks import parity
    let gtasks_json = serde_json::to_string(&json!({
        "kind": "tasks#taskLists",
        "items": [
            {
                "title": "Errands",
                "items": [
                    {
                        "id": "p1",
                        "title": "Buy groceries",
                        "notes": "Remember reusable bags",
                        "status": "needsAction",
                        "position": "00000000000000000001",
                        "due": "2027-06-15T00:00:00.000Z"
                    },
                    {
                        "id": "c1",
                        "parent": "p1",
                        "title": "Milk",
                        "status": "needsAction",
                        "position": "00000000000000000001"
                    },
                    {
                        "id": "d1",
                        "title": "Paid bill",
                        "status": "completed",
                        "completed": "2026-12-01T10:00:00.000Z",
                        "position": "00000000000000000002"
                    }
                ]
            }
        ]
    }))
    .unwrap();
    let rs_gt = noticas_core::google_tasks::parse_google_tasks(&gtasks_json, 0).unwrap();
    let rs_gt_val: Value = Value::Array(
        rs_gt
            .iter()
            .map(|l| {
                json!({
                    "name": l.name,
                    "groups": l.groups.iter().map(|g| {
                        g.iter().map(|t| json!({
                            "title": t.title,
                            "details": t.details,
                            "done": t.done,
                            "isSubtask": t.parent_id.is_some(),
                            "reminder": t.reminder,
                        })).collect::<Vec<_>>()
                    }).collect::<Vec<_>>(),
                })
            })
            .collect(),
    );
    let js_gt = js.call(json!({ "op": "parse_google_tasks", "json": gtasks_json }));
    assert_eq!(
        canonicalize_json(&rs_gt_val),
        canonicalize_json(&js_gt["lists"]),
        "parse_google_tasks diverged between Rust and JS"
    );

    // 2. Google Keep import parity (single note JSON & checklist JSON)
    let keep_note = serde_json::to_string(&json!({
        "title": "Trip Ideas",
        "textContent": "Pack sunscreen\nBook train",
        "isTrashed": false,
        "isArchived": false,
        "isPinned": true,
        "createdTimestampUsec": 1_750_000_000_000_000i64,
        "userEditedTimestampUsec": 1_750_000_060_000_000i64,
        "labels": [{ "name": "Travel" }]
    }))
    .unwrap();
    let keep_list = serde_json::to_string(&json!({
        "title": "Packing",
        "listContent": [
            { "text": "Passport", "isChecked": false },
            { "text": "Charger", "isChecked": true }
        ],
        "isTrashed": false,
        "isArchived": false,
        "isPinned": false,
        "createdTimestampUsec": 1_750_000_010_000_000i64,
        "userEditedTimestampUsec": 1_750_000_020_000_000i64,
        "labels": [{ "name": "Travel" }]
    }))
    .unwrap();
    let keep_zip = noticas_core::backup::zip_files(
        &[
            ("Takeout/Keep/trip.json", keep_note.as_bytes()),
            ("Takeout/Keep/packing.json", keep_list.as_bytes()),
        ],
        1_800_000_000_000,
    )
    .unwrap();
    let rs_keep = noticas_core::google_keep::parse_google_keep_bytes(&keep_zip).unwrap();
    let rs_keep_val: Value = Value::Array(
        rs_keep
            .lists
            .iter()
            .map(|l| {
                json!({
                    "name": l.name,
                    "groups": l.groups.iter().map(|g| {
                        g.iter().map(|item| json!({
                            "isNote": item.is_note,
                            "title": item.title,
                            "details": item.details,
                            "done": item.done,
                            "isSubtask": item.parent_id.is_some(),
                            "created": item.created,
                            "edited": item.edited,
                        })).collect::<Vec<_>>()
                    }).collect::<Vec<_>>(),
                })
            })
            .collect(),
    );
    let js_keep = js.call(json!({
        "op": "parse_google_keep",
        "notes": [keep_note, keep_list],
    }));
    assert_eq!(rs_keep.image_count, js_keep["imageCount"].as_u64().unwrap() as usize);
    assert_eq!(rs_keep.skipped_attachments, js_keep["skippedAttachments"].as_u64().unwrap() as usize);
    assert_eq!(
        canonicalize_json(&rs_keep_val),
        canonicalize_json(&js_keep["lists"]),
        "parse_google_keep diverged between Rust and JS"
    );

    // 3. Bidirectional backup ZIP round-trip with custom image AND shared list
    let owner_id = "11111111-1111-4111-8111-111111111111";
    let signing_key = format!("v1.{}", "A".repeat(87));
    let img_id = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    let img_key = base64url(&*new_workspace_key());
    let img_bytes = b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00\xff\xd9";
    let mut ws = initial_state(Some(owner_id));
    ws.categories[0].lists[0].tasks[0].images = Some(vec![ImageRef {
        id: img_id.to_string(),
        key: img_key,
        width: 16,
        height: 16,
    }]);
    let shared_id = "22222222-2222-4222-8222-222222222222";
    let shared_list_id = "33333333-3333-4333-8333-333333333333";
    ws.categories[0].lists.push(noticas_core::model::List {
        id: shared_list_id.to_string(),
        name: "Shared Team List".to_string(),
        shared_id: Some(shared_id.to_string()),
        shared: Some(json!({ "owner": owner_id, "signingKey": signing_key, "epoch": 1 })),
        ..Default::default()
    });
    let shared_backup = json!([
        {
            "id": shared_id,
            "name": "Shared Team List",
            "tasks": [{ "id": "st-1", "title": "Shared item", "details": "", "done": false }],
            "trash": [],
        }
    ]);

    // Rust -> JS
    let rs_arch = create_backup_file(&ws, 1_800_000_000_000, |id| {
        if id == img_id {
            Some(img_bytes.to_vec())
        } else {
            None
        }
    })
    .unwrap();
    assert!(rs_arch.zip);
    assert!(rs_arch.images >= 1);
    let js_read = js.call(json!({
        "op": "read_backup_file",
        "archiveB64": base64url(&rs_arch.bytes),
    }));
    assert_eq!(
        canonicalize_json(&serde_json::to_value(&ws).unwrap()),
        canonicalize_json(&js_read["workspace"]),
        "JS read Rust image backup workspace mismatch"
    );
    assert_eq!(
        js_read["images"][img_id].as_str().unwrap(),
        base64url(img_bytes),
        "JS read Rust image backup bytes mismatch"
    );

    // JS -> Rust (with shared list)
    let js_arch = js.call(json!({
        "op": "backup_roundtrip_with_image",
        "workspace": ws,
        "imageId": img_id,
        "imageB64": base64url(img_bytes),
        "shared": shared_backup,
        "nowMs": 1_800_000_000_000i64,
    }));
    assert_eq!(js_arch["zip"], Value::Bool(true));
    assert!(js_arch["images"].as_u64().unwrap() >= 1);
    let js_arch_bytes = noticas_core::crypto::from_base64url(js_arch["archiveB64"].as_str().unwrap()).unwrap();
    let rs_read = read_backup_file(&js_arch_bytes).unwrap();
    assert_eq!(rs_read.workspace, ws, "Rust read JS image backup workspace mismatch");
    let rs_img = rs_read.pictures.get(img_id).expect("missing image in Rust backup read");
    assert_eq!(rs_img.as_slice(), img_bytes, "Rust read JS image backup bytes mismatch");
}

#[test]
fn differential_shared_list_overflow_shedding_category_reminders_and_search() {
    let mut js = JsOracle::spawn();
    let now = 1_800_000_000_000i64;

    // 1. Shared-list near-500-item overflow, byte-cap trash shedding + clash filtering, and 2-way merges
    let mut sl_cases = Vec::new();

    // Case A: 499-item base, cloud adds 1 (hits 500), device adds 3 new items -> returns cloud + 3 overflow items
    let crowded_tasks: Vec<Value> = (0..499)
        .map(|i| json!({ "id": format!("t{i}"), "title": format!("Item {i}"), "details": "", "done": false }))
        .collect();
    let crowded_base = read_shared_list(
        &json!({ "version": 1, "name": "Crowded", "tasks": crowded_tasks, "trash": [] }),
        now,
    )
    .unwrap();
    let mut c_tasks = crowded_tasks.clone();
    c_tasks.push(json!({ "id": "cld-500", "title": "Cloud 500", "details": "", "done": false }));
    let c_list: List = serde_json::from_value(json!({ "id": "l", "name": "Crowded", "tasks": c_tasks })).unwrap();
    let cloud_500 = stamp_shared_list(Some(&crowded_base), &c_list, &[], now + 10);

    let mut d_tasks = crowded_tasks.clone();
    for k in 0..3 {
        d_tasks.push(json!({ "id": format!("dev-extra-{k}"), "title": format!("Extra {k}"), "details": "overflow", "done": false }));
    }
    let d_list: List = serde_json::from_value(json!({ "id": "l", "name": "Crowded", "tasks": d_tasks })).unwrap();
    let dev_overflow = stamp_shared_list(Some(&crowded_base), &d_list, &[], now + 20);
    sl_cases.push((Some(crowded_base.clone()), dev_overflow.clone(), cloud_500.clone()));
    // Also 2-way (`base = None`) on the crowded 500 + extra list:
    // Wait: in 2-way (`base = None`), all 499 items exist in both `device` and `cloud` so `remote.has(id)` is true,
    // leaving only `dev-extra-0..2` as `overflow`!
    sl_cases.push((None, dev_overflow, cloud_500.clone()));

    // Case B: 499-item base, device edits an existing item AND adds a new item -> content: None, overflow: []
    let mut d_edit_tasks = crowded_tasks;
    d_edit_tasks[0] = json!({ "id": "t0", "title": "Edited t0", "details": "changed", "done": false });
    d_edit_tasks.push(json!({ "id": "dev-extra-edit", "title": "Extra", "details": "", "done": false }));
    let d_edit_list: List = serde_json::from_value(json!({ "id": "l", "name": "Crowded", "tasks": d_edit_tasks })).unwrap();
    let dev_edit_overflow = stamp_shared_list(Some(&crowded_base), &d_edit_list, &[], now + 25);
    sl_cases.push((Some(crowded_base), dev_edit_overflow, cloud_500));

    // Case C: Byte-cap trash shedding + text clash where oldest trash (including trashed notes) is shed
    let big = "x".repeat(9_000);
    let byte_base_tasks: Vec<Value> = (0..38)
        .map(|i| json!({ "id": format!("b{i}"), "title": format!("Big {i}"), "details": big, "done": false }))
        .collect();
    let trashed_notes: Vec<Value> = (0..4)
        .map(|i| {
            json!({
                "kind": "task",
                "entity": { "id": format!("trashed-note-{i}"), "kind": "note", "title": "", "details": "y".repeat(9_000), "done": false },
                "index": 0,
                "deleted": now - 5_000 + (i as i64) * 10
            })
        })
        .collect();
    let byte_base = read_shared_list(
        &json!({ "version": 2, "name": "NearByteCap", "tasks": byte_base_tasks, "trash": trashed_notes }),
        now,
    )
    .unwrap();
    let mut byte_dev_tasks = byte_base_tasks.clone();
    byte_dev_tasks[0]["details"] = json!(format!("Device clash {}", "d".repeat(9_000)));
    let byte_dev_list: List = serde_json::from_value(json!({ "id": "l", "name": "NearByteCap", "tasks": byte_dev_tasks })).unwrap();
    let byte_dev = stamp_shared_list(
        Some(&byte_base),
        &byte_dev_list,
        &serde_json::from_value::<Vec<noticas_core::model::TrashEntry>>(byte_base["trash"].clone()).unwrap(),
        now + 10,
    );
    let mut byte_cld_tasks = byte_base_tasks;
    byte_cld_tasks[0]["details"] = json!(format!("Cloud clash {}", "c".repeat(9_000)));
    let byte_cld_list: List = serde_json::from_value(json!({ "id": "l", "name": "NearByteCap", "tasks": byte_cld_tasks })).unwrap();
    let byte_cld = stamp_shared_list(
        Some(&byte_base),
        &byte_cld_list,
        &serde_json::from_value::<Vec<noticas_core::model::TrashEntry>>(byte_base["trash"].clone()).unwrap(),
        now + 20,
    );
    sl_cases.push((Some(byte_base), byte_dev, byte_cld));

    let js_sl_req: Vec<Value> = sl_cases
        .iter()
        .map(|(b, d, c)| json!({ "base": b, "device": d, "cloud": c, "nowMs": now + 100 }))
        .collect();
    let js_sl_res = js.call(json!({ "op": "merge_shared_list_batch", "cases": js_sl_req }));
    let js_sl_arr = js_sl_res["results"].as_array().unwrap();
    let mut saw_overflow = false;
    let mut saw_none = false;
    for (idx, ((b, d, c), j_exp)) in sl_cases.iter().zip(js_sl_arr.iter()).enumerate() {
        let r_out = merge_shared_list(b.as_ref(), d, c, now + 100);
        match (&r_out.content, j_exp.get("content")) {
            (Some(rc), Some(jc)) if !jc.is_null() => {
                assert_eq!(canonicalize_json(rc), canonicalize_json(jc), "sl_case {idx} content mismatch");
            }
            (None, Some(Value::Null)) | (None, None) => {
                saw_none = true;
            }
            (r, j) => panic!("sl_case {idx} content presence mismatch: {r:?} vs {j:?}"),
        }
        if !r_out.overflow.is_empty() {
            saw_overflow = true;
        }
        assert_eq!(
            canonicalize_json(&serde_json::to_value(&r_out.overflow).unwrap()),
            canonicalize_json(&j_exp.get("overflow").cloned().unwrap_or_else(|| json!([]))),
            "sl_case {idx} overflow mismatch"
        );
        assert_eq!(
            canonicalize_json(&serde_json::to_value(&r_out.clashes).unwrap()),
            canonicalize_json(&j_exp.get("clashes").cloned().unwrap_or_else(|| json!([]))),
            "sl_case {idx} clashes mismatch"
        );
    }
    assert!(saw_overflow && saw_none);

    // 2. read_shared_category parity across non-objects, malformed keys, >3 epochs, duplicate UUIDs, long UTF-16 names, version > 1
    let valid_k1 = "A".repeat(43);
    let valid_k2 = "b".repeat(43);
    let valid_k3 = "9".repeat(43);
    let valid_k4 = "-".repeat(43);
    let valid_k5 = "_".repeat(43);
    let u1 = "11111111-1111-4111-8111-111111111111";
    let u2 = "22222222-2222-4222-8222-222222222222";
    let u3 = "33333333-3333-4333-8333-333333333333";

    let mut over_30_lists = Vec::new();
    for i in 0..35 {
        over_30_lists.push(json!({
            "id": format!("00000000-0000-4000-8000-{i:012}"),
            "at": i * 10,
            "keys": { "1": valid_k1 }
        }));
    }

    let sc_inputs = vec![
        Value::Null,
        json!(42),
        json!("not-an-object"),
        json!([1, 2, 3]),
        json!({}),
        json!({ "version": 2, "name": "Newer" }),
        json!({ "version": 99, "name": "Future" }),
        json!({ "version": 0, "name": "   ", "icon": "x".repeat(65), "at": { "name": -5, "icon": "bad" } }),
        // >3 epochs + malformed epochs/keys + duplicate live/deleted UUIDs + uppercase UUID
        json!({
            "version": 1,
            "name": "Team Category",
            "icon": "briefcase",
            "at": { "name": 12345, "icon": 0, "extra": 999 },
            "extraTop": true,
            "lists": [
                {
                    "id": u1,
                    "at": 500,
                    "keys": {
                        "0": valid_k1,
                        "-1": valid_k1,
                        "10000000000": valid_k1,
                        "abc": valid_k1,
                        "1": valid_k1,
                        "2": valid_k2,
                        "10": valid_k3,
                        "5": valid_k4,
                        "99": valid_k5,
                        "3": "short",
                        "4": "+".repeat(43),
                        "6": 12345
                    }
                },
                { "id": u1, "at": 999, "keys": { "1": valid_k2 } },
                { "id": "11111111-1111-4111-8111-11111111111A", "at": 10, "keys": {} },
                { "id": u2, "at": -10, "keys": "not-obj" }
            ],
            "deleted": [
                { "id": u1, "at": 2000, "keys": { "1": valid_k1 } },
                { "id": u3, "at": 700, "keys": { "7": valid_k1 } },
                { "id": u3, "at": 800, "keys": { "8": valid_k2 } }
            ]
        }),
        // Long UTF-16 names: >400 ASCII, astral emoji straddling index 399..401, ZWJ family emoji straddling 395..406, NFD accents
        json!({ "version": 1, "name": "a".repeat(450) }),
        json!({ "version": 1, "name": format!("{}🚀trailing", "a".repeat(399)) }),
        json!({ "version": 1, "name": format!("{}👨‍👩‍👧‍👦trailing", "a".repeat(395)) }),
        json!({ "version": 1, "name": "e\u{0301}".repeat(250) }),
        json!({ "version": 1, "name": "Many lists", "lists": over_30_lists, "deleted": over_30_lists }),
    ];

    let js_sc_res = js.call(json!({ "op": "read_shared_category_batch", "inputs": sc_inputs }));
    let js_sc_arr = js_sc_res["results"].as_array().unwrap();
    for (idx, (inp, j_res)) in sc_inputs.iter().zip(js_sc_arr.iter()).enumerate() {
        match read_shared_category(inp) {
            Ok(r_val) => {
                assert_eq!(j_res["ok"], Value::Bool(true), "sc case {idx} ({inp}): Rust Ok, JS {j_res}");
                assert_eq!(
                    canonicalize_json(&r_val),
                    canonicalize_json(&j_res["content"]),
                    "sc case {idx} ({inp}) diverged"
                );
            }
            Err(e) => {
                assert_eq!(j_res["ok"], Value::Bool(false), "sc case {idx} ({inp}): Rust Err({e}), JS {j_res}");
                assert_eq!(e, CoreError::NewerWorkspace, "sc case {idx} must return NewerWorkspace");
                assert_eq!(j_res["errorName"].as_str(), Some("NewerWorkspaceError"));
                assert_eq!(
                    j_res["errorMessage"].as_str(),
                    Some("This shared category was saved by a newer Noticas.")
                );
            }
        }
    }

    // 3. planned_reminders + seal_reminder vs JS pendingReminders / reminderSchedule + WebCrypto decryption
    let ws_key = new_workspace_key();
    let ws_key_b64 = base64url(&*ws_key);
    let owner = "11111111-1111-4111-8111-111111111111";
    let sched_now = noticas_core::reminders::ymd_hm_to_epoch_ms(2026, 11, 20, 12, 0);
    let fake_img = ImageRef {
        id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee".to_string(),
        key: ws_key_b64.clone(),
        width: 100,
        height: 100,
    };
    let rem_ws = Workspace {
        version: 11,
        selected_id: Some("cat-active".to_string()),
        haptics: true,
        categories: vec![
            Category {
                id: "cat-active".to_string(),
                name: "Active".to_string(),
                lists: vec![
                    List {
                        id: "list-active".to_string(),
                        name: "Inbox".to_string(),
                        tasks: vec![
                            Item {
                                id: "due-soon".to_string(),
                                title: "Call dentist".to_string(),
                                details: "Bring insurance card".to_string(),
                                reminder: Some(serde_json::from_value(json!({ "date": "2026-11-21", "time": "09:30" })).unwrap()),
                                ..Default::default()
                            },
                            Item {
                                id: "default-time".to_string(),
                                title: "🦊".repeat(150),
                                details: "é".repeat(200),
                                reminder: Some(serde_json::from_value(json!({ "date": "2026-11-22" })).unwrap()),
                                ..Default::default()
                            },
                            Item {
                                id: "untitled-note".to_string(),
                                kind: Some("note".to_string()),
                                title: String::new(),
                                details: "First note line\nSecond note line\nThird line".to_string(),
                                created: Some(1000),
                                edited: Some(1000),
                                reminder: Some(serde_json::from_value(json!({ "date": "2026-11-21", "time": "09:30" })).unwrap()),
                                ..Default::default()
                            },
                            Item {
                                id: "image-only-note".to_string(),
                                kind: Some("note".to_string()),
                                title: String::new(),
                                details: String::new(),
                                images: Some(vec![fake_img]),
                                created: Some(1000),
                                edited: Some(1000),
                                reminder: Some(serde_json::from_value(json!({ "date": "2026-11-23", "time": "18:00" })).unwrap()),
                                ..Default::default()
                            },
                            Item {
                                id: "past-task".to_string(),
                                title: "Already due".to_string(),
                                reminder: Some(serde_json::from_value(json!({ "date": "2026-11-20", "time": "12:00" })).unwrap()),
                                ..Default::default()
                            },
                            Item {
                                id: "done-task".to_string(),
                                title: "Completed".to_string(),
                                done: true,
                                completed_order: Some(1),
                                reminder: Some(serde_json::from_value(json!({ "date": "2026-11-25", "time": "10:00" })).unwrap()),
                                ..Default::default()
                            },
                        ],
                        ..Default::default()
                    },
                    List {
                        id: "list-archived".to_string(),
                        name: "Archived List".to_string(),
                        archived_at: Some(1000),
                        tasks: vec![Item {
                            id: "in-archived-list".to_string(),
                            title: "Hidden".to_string(),
                            reminder: Some(serde_json::from_value(json!({ "date": "2026-11-25", "time": "10:00" })).unwrap()),
                            ..Default::default()
                        }],
                        ..Default::default()
                    },
                ],
                ..Default::default()
            },
            Category {
                id: "cat-archived".to_string(),
                name: "Archived Cat".to_string(),
                archived_at: Some(1000),
                lists: vec![List {
                    id: "list-in-arch-cat".to_string(),
                    name: "Inside".to_string(),
                    tasks: vec![Item {
                        id: "in-archived-cat".to_string(),
                        title: "Hidden 2".to_string(),
                        reminder: Some(serde_json::from_value(json!({ "date": "2026-11-25", "time": "10:00" })).unwrap()),
                        ..Default::default()
                    }],
                    ..Default::default()
                }],
                ..Default::default()
            },
        ],
        trash: Vec::new(),
        ..Default::default()
    };
    assert!(noticas_core::model::validate_state(&rem_ws));

    let rust_planned = planned_reminders(&rem_ws, sched_now, reminder_moment_ms);
    assert_eq!(rust_planned.len(), 4);
    let rust_sealed: Vec<Value> = rust_planned
        .iter()
        .map(|p| {
            let sealed = seal_reminder(&ws_key, owner, &p.id, p.due, &p.payload).unwrap();
            json!({ "id": p.id, "due": p.due, "payload": sealed })
        })
        .collect();

    let js_rem = js.call(json!({
        "op": "reminder_schedule_parity",
        "workspace": rem_ws,
        "wsKeyB64": ws_key_b64,
        "owner": owner,
        "nowMs": sched_now,
        "rustSealed": rust_sealed,
    }));
    assert_eq!(
        canonicalize_json(&js_rem["rustOpened"]),
        canonicalize_json(&js_rem["jsOpened"]),
        "planned_reminders + seal_reminder diverged from JS reminderSchedule"
    );

    // 4. search_tasks excerpt & excerpt_matches parity with NFD/NFC accents and astral emojis
    let search_ws = Workspace {
        version: 8,
        selected_id: Some("sc-1".to_string()),
        haptics: true,
        categories: vec![Category {
            id: "sc-1".to_string(),
            name: "Search".to_string(),
            lists: vec![List {
                id: "sl-1".to_string(),
                name: "Corpus".to_string(),
                tasks: vec![
                    // NFD accents in title & details
                    Item {
                        id: "nfd-cafe".to_string(),
                        title: "Visiter le cafe\u{0301} re\u{0301}tro".to_string(),
                        details: format!(
                            "{} avant le re\u{0301}sume\u{0301} na\u{00EF}f et apre\u{0300}s {}",
                            "intro ".repeat(8),
                            "fin ".repeat(45)
                        ),
                        ..Default::default()
                    },
                    // Astral emojis right around start (matchStart - 16) and end (start + 160), no spaces in emoji run!
                    Item {
                        id: "emoji-window".to_string(),
                        title: "Rocket launch 🚀 plan".to_string(),
                        details: format!(
                            "{}targetword{}🚀trailing",
                            "🚀".repeat(12), // 24 UTF-16 code units before targetword -> matchStart=24, start=24-16=8 (even) or odd!
                            "x".repeat(149)  // puts 🚀 right across index start + 160!
                        ),
                        ..Default::default()
                    },
                    // Odd UTF-16 offset before astral emoji run so start = matchStart - 16 lands ON a low surrogate (0xDC00..0xDFFF)!
                    Item {
                        id: "emoji-odd-surrogate".to_string(),
                        title: "Surrogate boundary".to_string(),
                        details: format!(
                            "a{}needle{}🦊end",
                            "🚀".repeat(12), // 1 + 24 = 25 -> matchStart = 25, 25 - 16 = 9 (LOW surrogate of 4th 🚀 at 7..9!)
                            "b".repeat(153)  // puts 🦊 across end = start + 160!
                        ),
                        ..Default::default()
                    },
                    // Title-only match with astral emoji straddling UTF-16 index 159..161 in details!
                    Item {
                        id: "title-only-emoji-160".to_string(),
                        title: "UniqueTitleHit".to_string(),
                        details: format!("{}🚀{}", "z".repeat(159), "w".repeat(30)),
                        ..Default::default()
                    },
                    // ZWJ family emojis + multi-word out-of-order search
                    Item {
                        id: "zwj-multi".to_string(),
                        kind: Some("note".to_string()),
                        title: "👨‍👩‍👧‍👦 Family reunion Crème Brûlée".to_string(),
                        details: "Bring crème brûlée 🇺🇸 and 🚀 fireworks for the family reunion!".to_string(),
                        created: Some(1000),
                        edited: Some(1000),
                        ..Default::default()
                    },
                    // Whole-word ranking & quoted exact-word search corpus
                    Item {
                        id: "star-start".to_string(),
                        title: "Start blog".to_string(),
                        details: String::new(),
                        ..Default::default()
                    },
                    Item {
                        id: "star-rock".to_string(),
                        title: "Paternity leave rockstar".to_string(),
                        details: String::new(),
                        ..Default::default()
                    },
                    Item {
                        id: "star-both".to_string(),
                        title: "Start the star project".to_string(),
                        details: "Start early, then find the star at night".to_string(),
                        ..Default::default()
                    },
                    Item {
                        id: "star-phrase".to_string(),
                        title: "Watch Star Wars".to_string(),
                        details: String::new(),
                        ..Default::default()
                    },
                    Item {
                        id: "star-warship".to_string(),
                        title: "Star warship".to_string(),
                        details: String::new(),
                        ..Default::default()
                    },
                    Item {
                        id: "star-exact".to_string(),
                        title: "Star".to_string(),
                        details: String::new(),
                        ..Default::default()
                    },
                ],
                ..Default::default()
            }],
            ..Default::default()
        }],
        trash: Vec::new(),
        ..Default::default()
    };
    assert!(noticas_core::model::validate_state(&search_ws));

    let search_queries = vec![
        "café",
        "cafe\u{0301}",
        "\"cafe\"",
        "résumé",
        "re\u{0301}sume\u{0301} naif",
        "naif retro",
        "targetword",
        "needle",
        "UniqueTitleHit",
        "🚀",
        "creme brulee",
        "fireworks family",
        "🇺🇸 🚀",
        "star",
        "\"star\"",
        "\u{201C}star\u{201D}",
        "\"star wars\"",
        "\"star\" wars",
        "\"\"",
        "\"   \"",
    ];
    let js_search = js.call(json!({
        "op": "search_tasks_batch",
        "workspace": search_ws,
        "queries": search_queries,
    }));
    let js_search_arr = js_search["results"].as_array().unwrap();
    for (q, j_hits_val) in search_queries.iter().zip(js_search_arr.iter()) {
        let r_hits = search_tasks(&search_ws, q);
        let j_hits = j_hits_val.as_array().unwrap();
        assert_eq!(
            r_hits.len(),
            j_hits.len(),
            "query {q:?}: hit count mismatch: Rust={} JS={}",
            r_hits.len(),
            j_hits.len()
        );
        for (rh, jh) in r_hits.iter().zip(j_hits.iter()) {
            assert_eq!(rh.category_id, jh["categoryId"].as_str().unwrap(), "query {q:?}");
            assert_eq!(rh.list_id, jh["listId"].as_str().unwrap(), "query {q:?}");
            assert_eq!(rh.task_id, jh["taskId"].as_str().unwrap(), "query {q:?}");
            assert_eq!(rh.title, jh["title"].as_str().unwrap(), "query {q:?}");
            assert_eq!(rh.excerpt, jh["excerpt"].as_str().unwrap(), "query {q:?} excerpt diverged on task {}", rh.task_id);
            let r_tm: Vec<Value> = rh.title_matches.iter().map(|&(s, e)| json!([s, e])).collect();
            assert_eq!(Value::Array(r_tm), jh["titleMatches"], "query {q:?} titleMatches diverged on task {}", rh.task_id);
            let r_em: Vec<Value> = rh.excerpt_matches.iter().map(|&(s, e)| json!([s, e])).collect();
            assert_eq!(Value::Array(r_em), jh["excerptMatches"], "query {q:?} excerptMatches diverged on task {}", rh.task_id);
        }
    }
}

#[test]
fn differential_edge_cases_shared_reminders_trash_undo_imports() {
    let mut js = JsOracle::spawn();
    let owner = "edge-owner";
    let base_now = 1_800_000_000_000i64;
    let day_ms = 86_400_000i64;

    // 1. Multi-step transition parity: subtasks, repeating reminders (leap year / month-end),
    //    trash/restore of task+subtasks, list, and category, archive/unarchive, trash delete & empty.
    let steps = vec![
        (json!({ "type": "category.add", "id": "c-edge", "name": "Edge Cases", "icon": "star" }), base_now + 100),
        (json!({ "type": "list.add", "categoryId": "c-edge", "id": "l-rem", "name": "Reminders" }), base_now + 200),
        (json!({ "type": "list.add", "categoryId": "c-edge", "id": "l-trash", "name": "Trash Bin" }), base_now + 300),
        // Parent + subtasks
        (json!({ "type": "task.add", "categoryId": "c-edge", "listId": "l-trash", "id": "p-1", "title": "Parent" }), base_now + 400),
        (json!({ "type": "task.subtask.add", "categoryId": "c-edge", "listId": "l-trash", "taskId": "p-1", "parentId": "p-1", "id": "sub-1", "title": "Child 1" }), base_now + 500),
        (json!({ "type": "task.subtask.add", "categoryId": "c-edge", "listId": "l-trash", "taskId": "p-1", "parentId": "p-1", "id": "sub-2", "title": "Child 2" }), base_now + 600),
        // Delete parent (takes subtasks into trash) -> restore via undo
        (json!({ "type": "task.delete", "categoryId": "c-edge", "listId": "l-trash", "taskId": "p-1", "id": "p-1" }), base_now + 700),
        (json!({ "type": "undo", "deletedId": "p-1" }), base_now + 800),
        // Delete entire list -> restore via undo
        (json!({ "type": "list.delete", "categoryId": "c-edge", "listId": "l-trash", "id": "l-trash" }), base_now + 900),
        (json!({ "type": "undo", "deletedId": "l-trash" }), base_now + 1000),
        // Archive & unarchive list and category
        (json!({ "type": "list.archive", "categoryId": "c-edge", "listId": "l-trash", "id": "l-trash" }), base_now + 1100),
        (json!({ "type": "list.unarchive", "categoryId": "c-edge", "listId": "l-trash", "id": "l-trash" }), base_now + 1200),
        (json!({ "type": "category.archive", "categoryId": "c-edge", "id": "c-edge" }), base_now + 1300),
        (json!({ "type": "category.unarchive", "categoryId": "c-edge", "id": "c-edge" }), base_now + 1400),
        // Delete category -> restore via undo
        (json!({ "type": "category.delete", "categoryId": "c-edge", "id": "c-edge" }), base_now + 1500),
        (json!({ "type": "undo", "deletedId": "c-edge" }), base_now + 1600),
        // Repeating task across month-end & leap-year boundaries
        (json!({
            "type": "task.add", "categoryId": "c-edge", "listId": "l-rem", "id": "rep-leap",
            "title": "Monthly Jan 31",
            "reminder": { "date": "2024-01-31", "time": "09:00", "repeat": { "every": 1, "unit": "month", "start": "2024-01-31" } }
        }), base_now + 1700),
        (json!({
            "type": "task.toggle", "categoryId": "c-edge", "listId": "l-rem", "taskId": "rep-leap", "id": "rep-leap",
            "nextId": "rep-leap-2", "now": "2024-01-31T10:00:00Z"
        }), base_now + 1800),
        (json!({
            "type": "task.toggle", "categoryId": "c-edge", "listId": "l-rem", "taskId": "rep-leap-2", "id": "rep-leap-2",
            "nextId": "rep-leap-3", "now": "2024-02-29T10:00:00Z"
        }), base_now + 1900),
        // Yearly leap-day repeat
        (json!({
            "type": "task.add", "categoryId": "c-edge", "listId": "l-rem", "id": "rep-year",
            "title": "Leap day",
            "reminder": { "date": "2024-02-29", "repeat": { "every": 1, "unit": "year", "start": "2024-02-29" } }
        }), base_now + 2000),
        (json!({
            "type": "task.toggle", "categoryId": "c-edge", "listId": "l-rem", "taskId": "rep-year", "id": "rep-year",
            "nextId": "rep-year-2", "now": "2024-02-29T12:00:00Z"
        }), base_now + 2100),
        // Delete a task, advance time past 30-day trash expiry, and delete another task
        (json!({ "type": "task.delete", "categoryId": "c-edge", "listId": "l-trash", "taskId": "sub-2", "id": "sub-2" }), base_now + 2200),
        (json!({ "type": "task.delete", "categoryId": "c-edge", "listId": "l-trash", "taskId": "sub-1", "id": "sub-1" }), base_now + 31 * day_ms),
        // Permanently remove one trash entry, then empty trash
        (json!({ "type": "trash.purge", "id": "sub-1", "deletedId": "sub-1" }), base_now + 31 * day_ms + 100),
        (json!({ "type": "task.delete", "categoryId": "c-edge", "listId": "l-trash", "taskId": "p-1", "id": "p-1" }), base_now + 31 * day_ms + 200),
        (json!({ "type": "trash.purge" }), base_now + 31 * day_ms + 300),
    ];

    let mut rs_ws = initial_state(Some(owner));
    for (idx, (action, now_ms)) in steps.iter().enumerate() {
        rs_ws = noticas_core::model::transition(&rs_ws, action, *now_ms)
            .unwrap_or_else(|e| panic!("Rust transition step {idx} ({action}) failed: {e}"));
    }
    let js_steps: Vec<Value> = steps
        .iter()
        .map(|(a, ms)| json!({ "action": a, "nowMs": ms }))
        .collect();
    let js_res = js.call(json!({
        "op": "transition_sequence",
        "owner": owner,
        "steps": js_steps,
    }));
    assert_eq!(js_res["valid"], Value::Bool(true));
    assert!(noticas_core::model::validate_state(&rs_ws));
    assert_eq!(
        canonicalize_json(&serde_json::to_value(&rs_ws).unwrap()),
        canonicalize_json(&js_res["workspace"]),
        "edge-case transition sequence diverged between Rust and JS"
    );

    // 2. Shared list edge cases: clash with replaced-text trash entry, concurrent note/task conversion,
    //    image unioning, subtask survival when parent deleted, and clock skew stamping.
    let img_a = json!({ "id": "00000000-0000-4000-8000-000000000001", "key": "k".repeat(43), "width": 100, "height": 100 });
    let img_b = json!({ "id": "00000000-0000-4000-8000-000000000002", "key": "m".repeat(43), "width": 200, "height": 150 });
    let sl_base = json!({
        "version": 1,
        "name": "Shared Edge",
        "tasks": [
            { "id": "t-clash", "title": "Original", "details": "Base details", "done": false, "at": { "_": 1000 } },
            { "id": "t-parent", "title": "Parent", "details": "", "done": false, "at": { "_": 1000 } },
            { "id": "t-child", "title": "Child", "details": "", "done": false, "parentId": "t-parent", "at": { "_": 1000 } },
            { "id": "t-img", "title": "Photo", "details": "", "done": false, "at": { "_": 1000 } },
        ],
        "trash": []
    });
    let sl_dev = json!({
        "version": 1,
        "name": "Shared Edge",
        "tasks": [
            { "id": "t-clash", "title": "Device Title", "details": "Device details", "done": false, "at": { "_": 1000, "title": 2000, "details": 1500 } },
            { "id": "t-child", "title": "Child Edited", "details": "", "done": false, "parentId": "t-parent", "at": { "_": 1000, "title": 2500 } },
            { "id": "t-img", "title": "Photo", "details": "", "done": false, "images": [img_a], "at": { "_": 1000, "images": 2000 } },
        ],
        "trash": [
            { "kind": "task", "entity": { "id": "t-parent", "title": "Parent", "details": "", "done": false, "at": { "_": 1000 } }, "index": 1, "deleted": 2100 }
        ]
    });
    let sl_cloud = json!({
        "version": 2,
        "name": "Shared Edge Renamed",
        "at": { "name": 2600 },
        "tasks": [
            { "id": "t-clash", "kind": "note", "title": "Cloud Title", "details": "Cloud details", "done": false, "at": { "_": 1000, "kind": 2200, "title": 1900, "details": 2300 } },
            { "id": "t-parent", "title": "Parent", "details": "", "done": false, "at": { "_": 1000 } },
            { "id": "t-child", "title": "Child", "details": "", "done": false, "parentId": "t-parent", "at": { "_": 1000 } },
            { "id": "t-img", "title": "Photo", "details": "", "done": false, "images": [img_b], "at": { "_": 1000, "images": 2100 } },
        ],
        "trash": []
    });
    let sl_cases = vec![
        json!({ "base": sl_base, "device": sl_dev, "cloud": sl_cloud, "nowMs": 3000 }),
        json!({ "base": sl_base, "device": sl_cloud, "cloud": sl_dev, "nowMs": 3000 }),
    ];
    let js_sl_res = js.call(json!({ "op": "merge_shared_list_batch", "cases": sl_cases }));
    let js_sl_arr = js_sl_res["results"].as_array().unwrap();
    for (idx, (c, j_res)) in sl_cases.iter().zip(js_sl_arr.iter()).enumerate() {
        let r_res = merge_shared_list(Some(&c["base"]), &c["device"], &c["cloud"], 3000);
        let mut r_map = serde_json::Map::new();
        r_map.insert("content".to_string(), r_res.content.unwrap_or(Value::Null));
        if !r_res.clashes.is_empty() {
            r_map.insert("clashes".to_string(), serde_json::to_value(&r_res.clashes).unwrap());
        }
        if !r_res.overflow.is_empty() {
            r_map.insert("overflow".to_string(), serde_json::to_value(&r_res.overflow).unwrap());
        }
        let r_val = Value::Object(r_map);
        assert_eq!(
            canonicalize_json(&r_val),
            canonicalize_json(j_res),
            "shared list edge-case merge {idx} diverged between Rust and JS"
        );
    }

    // 3. Google Tasks edge-case import parity: cycle in parent links, untitled parent with child,
    //    non-http links dropped, duplicate/missing positions.
    let gtasks_edge = serde_json::to_string(&json!({
        "items": [
            {
                "title": "Edge Import",
                "items": [
                    { "id": "cyc-a", "title": "Cycle A", "parent": "cyc-b", "status": "needsAction", "position": "0001" },
                    { "id": "cyc-b", "title": "Cycle B", "parent": "cyc-a", "status": "needsAction", "position": "0002" },
                    { "id": "self-p", "title": "Self Parent", "parent": "self-p", "status": "needsAction", "position": "0003" },
                    { "id": "untitled-p", "title": "", "notes": "", "status": "needsAction", "position": "0004" },
                    { "id": "rescued", "title": "Rescued", "parent": "untitled-p", "status": "needsAction", "position": "0001",
                      "links": [
                          { "description": "Bad JS", "link": "javascript:alert(1)" },
                          { "description": "Short HTTP", "link": "http://x" },
                          { "description": "Good", "link": "https://noticas.org" }
                      ]
                    },
                    { "title": "Idless subtask", "parent": "rescued", "status": "needsAction", "position": "0001" },
                    { "id": "dup-p", "title": "Dup parent", "status": "needsAction", "position": "0005" },
                    { "id": "dup-c1", "title": "First child", "parent": "dup-p", "status": "needsAction", "position": "0001" },
                    { "id": "dup-id", "title": "Grandchild wins DFS", "parent": "dup-c1", "status": "needsAction", "position": "0001" },
                    { "id": "dup-id", "title": "Later sibling skipped", "parent": "dup-p", "status": "needsAction", "position": "0002" },
                    { "id": "hidden-t", "title": "Hidden", "hidden": true, "status": "needsAction" },
                    { "id": "deleted-t", "title": "Deleted", "deleted": true, "status": "needsAction" }
                ]
            }
        ]
    }))
    .unwrap();
    let rs_gt = noticas_core::google_tasks::parse_google_tasks(&gtasks_edge, 0).unwrap();
    let rs_gt_val: Value = Value::Array(
        rs_gt
            .iter()
            .map(|l| {
                json!({
                    "name": l.name,
                    "groups": l.groups.iter().map(|g| {
                        g.iter().map(|t| json!({
                            "title": t.title,
                            "details": t.details,
                            "done": t.done,
                            "isSubtask": t.parent_id.is_some(),
                            "reminder": t.reminder,
                        })).collect::<Vec<_>>()
                    }).collect::<Vec<_>>(),
                })
            })
            .collect(),
    );
    let js_gt = js.call(json!({ "op": "parse_google_tasks", "json": gtasks_edge }));
    assert_eq!(
        canonicalize_json(&rs_gt_val),
        canonicalize_json(&js_gt["lists"]),
        "edge-case parse_google_tasks diverged between Rust and JS"
    );

    // 4. Google Keep edge-case import parity: checklist, archived, trashed, duplicate/non-http annotations
    let keep_edge = serde_json::to_string(&json!({
        "title": "Packing",
        "listContent": [
            { "text": "Passport", "isChecked": true },
            { "text": "Charger", "isChecked": false },
            { "text": "   ", "isChecked": false }
        ],
        "labels": [{ "name": "Travel" }, { "name": "2027" }],
        "annotations": [
            { "title": "Short", "url": "http://x" },
            { "title": "Site", "url": "https://noticas.org" },
            { "title": "Dup", "url": "https://noticas.org" },
            { "title": "Bad", "url": "javascript:alert(1)" }
        ],
        "isPinned": true,
        "isArchived": false,
        "isTrashed": false,
        "createdTimestampUsec": 1_700_000_000_000_000i64,
        "userEditedTimestampUsec": 1_700_000_001_000_000i64
    }))
    .unwrap();
    let keep_zip = noticas_core::backup::zip_files(
        &[("Takeout/Keep/packing.json", keep_edge.as_bytes())],
        base_now,
    )
    .unwrap();
    let rs_keep = noticas_core::google_keep::parse_google_keep_bytes(&keep_zip).unwrap();
    let rs_keep_val: Value = Value::Array(
        rs_keep
            .lists
            .iter()
            .map(|l| {
                json!({
                    "name": l.name,
                    "groups": l.groups.iter().map(|g| {
                        g.iter().map(|item| json!({
                            "isNote": item.is_note,
                            "title": item.title,
                            "details": item.details,
                            "done": item.done,
                            "isSubtask": item.parent_id.is_some(),
                            "created": item.created,
                            "edited": item.edited,
                        })).collect::<Vec<_>>()
                    }).collect::<Vec<_>>(),
                })
            })
            .collect(),
    );
    let js_keep = js.call(json!({ "op": "parse_google_keep", "notes": [keep_edge] }));
    assert_eq!(
        canonicalize_json(&rs_keep_val),
        canonicalize_json(&js_keep["lists"]),
        "edge-case parse_google_keep diverged between Rust and JS"
    );
}

#[test]
fn differential_strict_base64url_envelope_validation() {
    let mut js = JsOracle::spawn();
    let ws_key = new_workspace_key();
    let ws_key_b64 = base64url(&*ws_key);
    let owner = "11111111-1111-4111-8111-111111111111";
    let rev = "22222222-2222-4222-8222-222222222222";
    let list_id = "33333333-3333-4333-8333-333333333333";

    let ws = initial_state(Some(owner));
    let ws_ct = encrypt_workspace(&ws_key, owner, rev, &ws, 1).unwrap();
    let ws_parts: Vec<&str> = ws_ct.split('.').collect();
    let pad = |s: &str| {
        if s.len().is_multiple_of(4) {
            format!("{s}==")
        } else {
            format!("{s}{}", "=".repeat(4 - (s.len() % 4)))
        }
    };
    let iv11_padded = "AAAAAAAAAAAAAAA=";
    let iv_ws = format!("{} ", &ws_parts[2][..15]);

    for bad_ct in [
        format!("v2.1.{iv11_padded}.{}", ws_parts[3]),
        format!("v2.1.{iv_ws}.{}", ws_parts[3]),
        format!("v2.1.{}.{}", ws_parts[2], pad(ws_parts[3])),
        format!("v2.1.{}.{} {}", ws_parts[2], &ws_parts[3][..4], &ws_parts[3][4..]),
    ] {
        assert!(
            decrypt_workspace_snapshot(&ws_key, owner, rev, &bad_ct).is_err(),
            "Rust should reject malformed workspace envelope: {bad_ct}"
        );
        let js_res = js.call(json!({
            "op": "decrypt_workspace",
            "wsKeyB64": ws_key_b64,
            "owner": owner,
            "revision": rev,
            "ciphertext": bad_ct,
        }));
        assert_eq!(js_res["ok"], Value::Bool(false), "JS should reject malformed workspace envelope: {bad_ct}");
        assert_eq!(js_res["errorMessage"].as_str(), Some("Unrecognized encrypted workspace."));
    }

    let list_ct = encrypt_shared_list(
        &ws_key,
        list_id,
        rev,
        1,
        1,
        &json!({ "version": 1, "name": "L", "tasks": [], "trash": [] }),
    )
    .unwrap();
    let l_parts: Vec<&str> = list_ct.split('.').collect();
    for bad_ct in [
        format!("v2.1.{iv11_padded}.{}", l_parts[3]),
        format!("v2.1.{}.{}", l_parts[2], pad(l_parts[3])),
    ] {
        assert!(decrypt_shared_list(&ws_key, list_id, rev, 1, &bad_ct, 1).is_err());
        let js_res = js.call(json!({
            "op": "decrypt_shared_list",
            "keyB64": ws_key_b64,
            "row": { "listId": list_id, "revision": rev, "epoch": 1, "ciphertext": bad_ct },
            "epochFloor": 1,
        }));
        assert_eq!(js_res["ok"], Value::Bool(false));
        assert_eq!(js_res["errorMessage"].as_str(), Some("Unrecognized encrypted shared list."));
    }

    let cat_ct = encrypt_shared_category(
        &ws_key,
        list_id,
        rev,
        1,
        1,
        &json!({ "version": 1, "name": "C", "icon": null, "at": { "name": 1, "icon": 1 }, "lists": [], "deleted": [] }),
    )
    .unwrap();
    let c_parts: Vec<&str> = cat_ct.split('.').collect();
    for bad_ct in [
        format!("v2.1.{iv11_padded}.{}", c_parts[3]),
        format!("v2.1.{}.{}", c_parts[2], pad(c_parts[3])),
    ] {
        assert_eq!(
            decrypt_shared_category(&ws_key, list_id, rev, 1, &bad_ct, 1),
            Err(CoreError::InvalidSharedList),
            "Rust decrypt_shared_category must return InvalidSharedList for malformed envelope"
        );
        let js_res = js.call(json!({
            "op": "decrypt_shared_category",
            "keyB64": ws_key_b64,
            "row": { "categoryId": list_id, "revision": rev, "epoch": 1, "ciphertext": bad_ct },
            "epochFloor": 1,
        }));
        assert_eq!(js_res["ok"], Value::Bool(false));
        assert_eq!(js_res["errorName"].as_str(), Some("InvalidSharedListError"));
        assert_eq!(js_res["errorMessage"].as_str(), Some("Unrecognized encrypted shared category."));
    }

    // Handover parity: reject `"pending": null` on a member and unsafe-integer `expiresAt`.
    let from_sign = new_signing_key_pair(&ws_key).unwrap();
    let from_sign_sk = open_signing_private_key(&ws_key, &from_sign.public_key, &from_sign.private_key).unwrap();
    let to_exch = new_account_key_pair(&ws_key).unwrap();
    let to_sign = new_signing_key_pair(&ws_key).unwrap();
    let from_owner = owner;
    let to_owner = "44444444-4444-4444-8444-444444444444";
    for bad_payload in [
        serde_json::to_string(&json!({
            "v": 1,
            "list": list_id,
            "epoch": 1,
            "from": from_owner,
            "to": to_owner,
            "signingKey": to_sign.public_key,
            "members": [{
                "id": to_owner,
                "email": "heir@example.com",
                "role": "editor",
                "publicKey": to_exch.public_key,
                "pending": null
            }]
        })).unwrap(),
        serde_json::to_string(&json!({
            "v": 2,
            "list": list_id,
            "epoch": 1,
            "from": from_owner,
            "to": to_owner,
            "signingKey": to_sign.public_key,
            "expiresAt": 9_007_199_254_740_992i64,
            "challengeHash": "A".repeat(43),
            "members": [{
                "id": to_owner,
                "email": "heir@example.com",
                "role": "editor",
                "publicKey": to_exch.public_key
            }]
        })).unwrap(),
    ] {
        let sig = noticas_core::shared_crypto::sign_p256_sha256(
            &from_sign_sk,
            format!("noticas.list-handover.signature.v1\n{bad_payload}").as_bytes(),
        );
        assert!(
            matches!(
                noticas_core::shared_crypto::open_list_handover_request(
                    &bad_payload, &sig, list_id, from_owner, &from_sign.public_key
                ),
                Err(CoreError::ListGrant(_))
            ),
            "Rust must reject malformed handover payload: {bad_payload}"
        );
        let js_res = js.call(json!({
            "op": "open_handover",
            "payload": bad_payload,
            "signature": sig,
            "listId": list_id,
            "fromOwner": from_owner,
            "fromSigningKey": from_sign.public_key,
            "requireAcceptance": false,
        }));
        assert_eq!(js_res["ok"], Value::Bool(false), "JS must reject malformed handover payload: {bad_payload}");
        assert_eq!(js_res["errorName"].as_str(), Some("ListGrantError"));
    }
}

#[test]
fn differential_shared_list_merge_non_ascii_clash_id_does_not_panic() {
    let mut js = JsOracle::spawn();
    let now = 1_800_000_000_000i64;
    // Leading ASCII byte + 25 3-byte UTF-8 chars (76 bytes) so byte index 60 lands mid-codepoint.
    let multibyte_id = format!("a{}", "あ".repeat(25));
    assert!(multibyte_id.len() > 60 && !multibyte_id.is_char_boundary(60));
    let base = json!({
        "version": 1, "name": "Shared", "trash": [],
        "tasks": [{ "id": multibyte_id, "title": "Base", "details": "", "done": false, "at": { "_": 100 } }]
    });
    let device = json!({
        "version": 1, "name": "Shared", "trash": [],
        "tasks": [{ "id": multibyte_id, "title": "Mine", "details": "", "done": false, "at": { "_": 100, "title": 200 } }]
    });
    let cloud = json!({
        "version": 1, "name": "Shared", "trash": [],
        "tasks": [{ "id": multibyte_id, "title": "Theirs", "details": "", "done": false, "at": { "_": 100, "title": 300 } }]
    });
    let rs = merge_shared_list(Some(&base), &device, &cloud, now);
    let js_res = js.call(json!({
        "op": "merge_shared_list_batch",
        "cases": [{ "base": base, "device": device, "cloud": cloud, "nowMs": now }],
    }));
    // Both reject the non-ASCII ID at validateList without panicking.
    assert!(rs.content.is_none());
    assert!(js_res["results"][0]["content"].is_null());
}

#[test]
fn differential_workspace_merge_omits_non_positive_updated_at() {
    let mut js = JsOracle::spawn();
    let now = 1_800_000_000_000i64;
    let base = initial_state(Some("updated-at-merge-owner"));
    let task_id = base.categories[0].lists[0].tasks[0].id.clone();

    let mut device = noticas_core::model::transition(
        &base,
        &json!({ "type": "task.edit", "id": task_id, "title": "Device edit", "details": "" }),
        now,
    )
    .unwrap();
    device.extra.insert("updatedAt".into(), json!(0));
    let cloud = base.clone();

    let MergeOutcome::Merged(rs_ws) = merge_workspace(&base, &device, &cloud, &HashMap::new(), now + 10)
    else {
        panic!("expected Rust merge_workspace to succeed when device has updatedAt: 0");
    };
    assert!(
        !rs_ws.extra.contains_key("updatedAt"),
        "non-positive updatedAt must be omitted"
    );

    let js_res = js.call(json!({
        "op": "merge_workspace_choices",
        "base": base,
        "device": device,
        "cloud": cloud,
        "choices": {},
        "nowMs": now + 10,
    }));
    assert_eq!(
        canonicalize_json(&serde_json::to_value(&rs_ws).unwrap()),
        canonicalize_json(&js_res["workspace"]),
        "workspace merge with updatedAt: 0 diverged between Rust and JS"
    );
}

#[test]
fn differential_search_tasks_folds_special_characters_identically() {
    let mut js = JsOracle::spawn();
    let ws = Workspace {
        version: 1,
        selected_id: Some("c1".into()),
        haptics: true,
        categories: vec![Category {
            id: "c1".into(),
            name: "Fold".into(),
            lists: vec![List {
                id: "l1".into(),
                name: "Items".into(),
                tasks: vec![
                    Item {
                        id: "t-german".into(),
                        title: "Große Straße".into(),
                        details: "Adresse: Hauptstraße 42, GROẞE".into(),
                        ..Default::default()
                    },
                    Item {
                        id: "t-apostrophe".into(),
                        title: "Don\u{2019}t forget".into(),
                        details: "It\u{2018}s O\u{02BC}Connor\u{2019}s key".into(),
                        ..Default::default()
                    },
                    Item {
                        id: "t-nordic".into(),
                        title: "Søren & Øresund".into(),
                        details: "Visit Łódź and Đồng Nai".into(),
                        ..Default::default()
                    },
                ],
                ..Default::default()
            }],
            ..Default::default()
        }],
        trash: vec![],
        ..Default::default()
    };

    let queries = [
        "Straße", "strasse", "grosse", "GROẞE",
        "don't", "don\u{2019}t", "o'connor", "it's",
        "soren", "Søren", "oresund", "lodz", "Łódź", "dong", "Đồng",
    ];
    let js_res = js.call(json!({
        "op": "search_tasks_batch",
        "workspace": ws,
        "queries": queries,
    }));
    let js_arr = js_res["results"].as_array().unwrap();
    for (q, js_hits) in queries.iter().zip(js_arr.iter()) {
        let rs_hits: Vec<Value> = search_tasks(&ws, q)
            .into_iter()
            .map(|h| {
                json!({
                    "categoryId": h.category_id,
                    "listId": h.list_id,
                    "taskId": h.task_id,
                    "title": h.title,
                    "excerpt": h.excerpt,
                    "titleMatches": h.title_matches,
                    "excerptMatches": h.excerpt_matches,
                })
            })
            .collect();
        assert!(!rs_hits.is_empty(), "expected non-empty hits for query {q:?}");
        assert_eq!(
            canonicalize_json(&Value::Array(rs_hits)),
            canonicalize_json(js_hits),
            "search_tasks diverged between Rust and JS for query {q:?}"
        );
    }
}
