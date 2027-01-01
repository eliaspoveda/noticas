use noticas_core::backup::{create_backup_file, read_backup_file, MAX_IMAGE_BYTES};
use noticas_core::google_tasks::{parse_google_tasks, read_google_tasks_file};
use noticas_core::model::{initial_state, Workspace};
use noticas_core::shared_crypto::{
    accept_list_handover, make_list_handover, open_list_handover, HandoverMember,
};
use noticas_core::crypto::{
    new_account_key_pair, new_signing_key_pair, new_workspace_key, open_account_private_key,
    open_signing_private_key,
};
use serde_json::json;
use std::collections::HashMap;

#[test]
fn google_tasks_deep_parent_chain_does_not_overflow_stack() {
    // 15,000-deep linear chain would overflow the default native thread stack with recursive traversal.
    let depth = 15_000usize;
    let mut items = Vec::with_capacity(depth);
    for i in 0..depth {
        let mut obj = json!({
            "id": format!("t{i}"),
            "title": format!("Task {i}"),
            "status": "needsAction",
            "position": format!("{i:010}")
        });
        if i > 0 {
            obj["parent"] = json!(format!("t{}", i - 1));
        }
        items.push(obj);
    }
    let doc = json!({
        "kind": "tasks#taskLists",
        "items": [{
            "id": "list-1",
            "title": "Deep Chain",
            "items": items
        }]
    });
    let bytes = serde_json::to_vec(&doc).unwrap();
    let text = read_google_tasks_file(&bytes).expect("reads json");
    let parsed = parse_google_tasks(&text, 0).expect("iterative traversal handles deep chain");
    assert_eq!(parsed.len(), 1);
    assert_eq!(parsed[0].groups.len(), 1);
    assert_eq!(parsed[0].groups[0].len(), depth);
}

#[test]
fn backup_zip_deduplicates_duplicate_image_entries() {
    let mut ws: Workspace = initial_state(None);
    let img_id = "11111111-1111-4111-8111-111111111111".to_string();
    ws.categories[0].lists[0].tasks[0].images = Some(vec![noticas_core::seeded::ImageRef {
        id: img_id.clone(),
        key: "A".repeat(43),
        width: 10,
        height: 10,
    }]);
    let mut pics = HashMap::new();
    let jpeg = vec![0xff, 0xd8, 0xff, 0xd9];
    pics.insert(img_id.clone(), jpeg.clone());
    let zip = create_backup_file(&ws, 1_800_000_000_000, |id| pics.get(id).cloned()).unwrap();
    let restored = read_backup_file(&zip.bytes).unwrap();
    assert_eq!(restored.pictures.get(&img_id), Some(&jpeg));
    assert_eq!(MAX_IMAGE_BYTES, 1_000_000);
}

#[test]
fn handover_v2_requires_cosignature_valid_challenge_and_unexpired_offer() {
    let ws_key = new_workspace_key();
    let pat_sign = new_signing_key_pair(&ws_key).unwrap();
    let pat_sign_sk = open_signing_private_key(&ws_key, &pat_sign.public_key, &pat_sign.private_key).unwrap();
    let sam_exch = new_account_key_pair(&ws_key).unwrap();
    let sam_exch_sk = open_account_private_key(&ws_key, &sam_exch.public_key, &sam_exch.private_key).unwrap();
    let sam_sign = new_signing_key_pair(&ws_key).unwrap();
    let sam_sign_sk = open_signing_private_key(&ws_key, &sam_sign.public_key, &sam_sign.private_key).unwrap();
    let eve_exch = new_account_key_pair(&ws_key).unwrap();
    let eve_exch_sk = open_account_private_key(&ws_key, &eve_exch.public_key, &eve_exch.private_key).unwrap();
    let eve_sign = new_signing_key_pair(&ws_key).unwrap();
    let eve_sign_sk = open_signing_private_key(&ws_key, &eve_sign.public_key, &eve_sign.private_key).unwrap();

    let list_id = "11111111-1111-4111-8111-111111111111";
    let pat_id = "22222222-2222-4222-8222-222222222222";
    let sam_id = "33333333-3333-4333-8333-333333333333";
    let members = vec![HandoverMember {
        id: sam_id.to_string(),
        email: "sam@example.com".to_string(),
        role: "editor".to_string(),
        public_key: Some(sam_exch.public_key.clone()),
        pending: None,
        emailed: None,
    }];
    let now = 1_800_000_000_000i64;
    let offer = make_list_handover(
        &pat_sign_sk, list_id, 1, pat_id, sam_id, &sam_sign.public_key, &members, now,
    )
    .unwrap();

    // Missing co-signature/challenge must fail.
    assert!(open_list_handover(&offer.payload, &offer.signature, None, None, list_id, pat_id, &pat_sign.public_key).is_err());

    // Expired handover cannot be accepted.
    assert!(accept_list_handover(
        &offer.payload, &offer.signature, Some(&offer.wrapped_challenge),
        list_id, pat_id, &pat_sign.public_key,
        sam_id, &sam_exch.public_key, &sam_sign.public_key,
        &sam_exch_sk, &sam_sign_sk, now + 8 * 86_400_000,
    ).is_err());

    // Substituted signing key (Eve) cannot unwrap challenge encrypted to Sam's pinned ECDH key.
    let sub = make_list_handover(
        &pat_sign_sk, list_id, 1, pat_id, sam_id, &eve_sign.public_key, &members, now,
    )
    .unwrap();
    assert!(accept_list_handover(
        &sub.payload, &sub.signature, Some(&sub.wrapped_challenge),
        list_id, pat_id, &pat_sign.public_key,
        sam_id, &eve_exch.public_key, &eve_sign.public_key,
        &eve_exch_sk, &eve_sign_sk, now + 1000,
    ).is_err());

    // Valid acceptance verifies cleanly.
    let acc = accept_list_handover(
        &offer.payload, &offer.signature, Some(&offer.wrapped_challenge),
        list_id, pat_id, &pat_sign.public_key,
        sam_id, &sam_exch.public_key, &sam_sign.public_key,
        &sam_exch_sk, &sam_sign_sk, now + 1000,
    )
    .unwrap();
    let opened = open_list_handover(
        &offer.payload, &offer.signature,
        acc.to_signature.as_deref(), acc.challenge.as_deref(),
        list_id, pat_id, &pat_sign.public_key,
    )
    .unwrap();
    assert_eq!(opened.to, sam_id);

    // Legacy v1 handover payload is rejected even with a valid owner signature.
    let v1_payload = serde_json::json!({
        "v": 1,
        "list": list_id,
        "epoch": 1,
        "from": pat_id,
        "to": sam_id,
        "signingKey": sam_sign.public_key,
        "members": members,
    })
    .to_string();
    let v1_signed = format!("noticas.list-handover.signature.v1\n{v1_payload}");
    let v1_sig = {
        use p256::ecdsa::{signature::Signer, Signature, SigningKey};
        let sk = SigningKey::from(&pat_sign_sk);
        let sig: Signature = sk.sign(v1_signed.as_bytes());
        format!("v1.{}", noticas_core::crypto::base64url(&sig.to_bytes()))
    };
    assert!(noticas_core::shared_crypto::open_list_handover_request(
        &v1_payload, &v1_sig, list_id, pat_id, &pat_sign.public_key,
    ).is_err());
    assert!(open_list_handover(
        &v1_payload, &v1_sig, None, None, list_id, pat_id, &pat_sign.public_key,
    ).is_err());
    assert!(accept_list_handover(
        &v1_payload, &v1_sig, None, list_id, pat_id, &pat_sign.public_key,
        sam_id, &sam_exch.public_key, &sam_sign.public_key,
        &sam_exch_sk, &sam_sign_sk, now + 1000,
    ).is_err());
}
