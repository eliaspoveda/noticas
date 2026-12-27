pub mod api;
pub mod atomic_fs;
pub mod auth;
pub mod client;
pub mod conflict_diff;
pub mod error;
pub mod helpers;
pub mod local_time;
pub mod shared_board;
pub mod sync;
pub mod wire;

pub use api::{
    clear_sync_heads_unsupported_cache, is_sync_heads_url_unsupported,
    mark_sync_heads_url_unsupported, seal_planned_reminders, SealedReminderSchedule, SyncHeads,
};
pub use atomic_fs::{
    ensure_private_dir, write_atomic_bytes, write_atomic_opts, write_atomic_private_bytes,
    AtomicWriteOptions,
};
pub use auth::{
    authenticate_with_password, ensure_account_key_pairs, is_api_key_401, new_account_metadata,
    password_email_from_session, refresh_session_if_needed, session_expires_at_sec,
    session_needs_refresh, AuthenticatedAccount, PasswordAuthError, SessionRefreshOutcome,
    MIN_PASSWORD_LEN, TOKEN_REFRESH_LEAD_SECONDS,
};
pub use client::{
    reset_connection_pool, HttpError, SupabaseClient, DEFAULT_PUBLISHABLE_KEY, DEFAULT_SUPABASE_URL,
};
pub use error::{
    map_share_domain_code, RemoteError, RATE_LIMITED_MSG, SESSION_EXPIRED_MSG,
    SHARE_ACTION_FAILED_MSG, UNREACHABLE_SHARE_MSG,
};
pub use helpers::{
    check_cas_rpc, format_share_http_error, is_category_limit_error, is_not_allowed_error,
    is_retryable_rotation_error, open_account_key_bundle_from_session,
    open_category_grant_from_row, open_list_grant_from_row, open_member_category_grant,
    open_member_list_grant, revoke_session, timestamp_ms, try_open_member_category_grant,
    try_open_member_list_grant, AccountKeyBundle, CategoryGrantOpen, ListGrantOpen,
    MemberIdentity,
};
pub use sync::{
    cas_save_shared_category, cas_save_shared_list, decrypt_and_read_category_row,
    decrypt_and_read_list_row, CasSaveParams, DecryptedRow, MAX_CAS_RETRIES,
};
pub use wire::{
    CasSaveResult, CategoryMemberRow, HandedOverPin, ListMemberRow, ShareAction,
    SharedCategoryRow, SharedListRow, SharedPin,
};

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    #[test]
    fn timestamp_ms_parses_postgres_timestamps() {
        assert_eq!(timestamp_ms("1970-01-01T00:00:00+00:00"), Some(0));
        assert_eq!(timestamp_ms("2026-12-13T14:20:00.5+00:00"), Some(1_797_171_600_500));
        assert_eq!(timestamp_ms("2026-12-13T15:20:00+01:00"), Some(1_797_171_600_000));
        assert_eq!(timestamp_ms("2026-12-13T14:20:00Z"), Some(1_797_171_600_000));
        assert_eq!(timestamp_ms("2026-12-13 14:20:00.123456+00"), Some(1_797_171_600_123));
        assert_eq!(timestamp_ms("2026-12-13T09:20:00-05:00"), Some(1_797_171_600_000));
        assert_eq!(timestamp_ms("not-a-timestamp"), None);
    }

    #[test]
    fn check_cas_rpc_handles_saved_conflict_and_errors() {
        assert_eq!(check_cas_rpc(Ok(json!([]))), Ok(CasSaveResult::Saved));
        assert_eq!(
            check_cas_rpc(Ok(json!([{ "revision": "rev2", "epoch": 3 }]))),
            Ok(CasSaveResult::Conflict(json!({ "revision": "rev2", "epoch": 3 })))
        );
        assert!(matches!(
            check_cas_rpc(Ok(json!({ "unexpected": true }))),
            Err(HttpError::Status { status: 500, .. })
        ));
        let err = HttpError::Status {
            status: 400,
            body: r#"{"code":"NS001"}"#.to_string(),
        };
        assert_eq!(check_cas_rpc(Err(err.clone())), Err(err));
    }

    #[test]
    fn format_share_http_error_maps_codes_and_fallbacks() {
        assert_eq!(
            format_share_http_error(&HttpError::Unreachable("timeout".into())),
            "Noticas could not be reached. Check your connection and try again."
        );
        assert_eq!(
            format_share_http_error(&HttpError::Status { status: 503, body: String::new() }),
            "Noticas could not be reached. Check your connection and try again."
        );
        assert_eq!(
            format_share_http_error(&HttpError::Status {
                status: 400,
                body: r#"{"code":"NL007"}"#.into()
            }),
            "This shared category already has 30 lists."
        );
        assert_eq!(
            format_share_http_error(&HttpError::Status {
                status: 400,
                body: r#"{"code":"NS005"}"#.into()
            }),
            "That invite or request is no longer open."
        );
        assert_eq!(
            format_share_http_error(&HttpError::Status {
                status: 400,
                body: r#"{"code":"22023"}"#.into()
            }),
            "That invite or request is no longer open."
        );
        assert_eq!(
            format_share_http_error(&HttpError::Status {
                status: 403,
                body: r#"{"code":"42501"}"#.into()
            }),
            "Only the owner can perform this action."
        );
        assert_eq!(
            format_share_http_error(&HttpError::Status {
                status: 400,
                body: r#"{"message":"Custom server message"}"#.into()
            }),
            "Custom server message"
        );
        assert_eq!(
            format_share_http_error(&HttpError::Status {
                status: 400,
                body: "plain text".into()
            }),
            "Sharing action failed. Please try again."
        );
        assert_eq!(
            format_share_http_error(&HttpError::Status {
                status: 401,
                body: "plain text".into()
            }),
            "Session expired. Sign in again."
        );
        assert_eq!(
            format_share_http_error(&HttpError::Status {
                status: 401,
                body: r#"{"message":"Unauthorized"}"#.into()
            }),
            "Session expired. Sign in again."
        );
    }

    #[test]
    fn error_predicates_match_expected_codes() {
        let ns001 = HttpError::Status { status: 400, body: r#"{"code":"NS001"}"#.into() };
        let nl007 = HttpError::Status { status: 400, body: r#"{"code":"NL007"}"#.into() };
        let denied = HttpError::Status { status: 403, body: r#"{"code":"42501"}"#.into() };
        let zero = HttpError::Status { status: 0, body: String::new() };

        assert!(is_retryable_rotation_error(&ns001));
        assert!(!is_retryable_rotation_error(&nl007));
        assert!(is_category_limit_error(&nl007));
        assert!(!is_category_limit_error(&ns001));
        assert!(is_not_allowed_error(&denied));
        assert!(!is_not_allowed_error(&ns001));
        assert!(zero.is_unreachable());
    }

    #[test]
    fn shared_pin_round_trips_and_omits_non_true_viewer() {
        let raw = json!({
            "owner": "owner-1",
            "signingKey": "sk-1",
            "epoch": 2,
            "members": [{ "id": "m-1", "email": "a@example.com" }],
            "viewer": false,
            "category": "cat-1",
            "handedOver": {
                "owner": "prev-owner",
                "signingKey": "prev-sk",
                "epoch": 2
            },
            "customFlag": "keep-me"
        });
        let pin = SharedPin::from_value(&raw).expect("valid SharedPin");
        assert_eq!(pin.signer_for_epoch(2), ("prev-owner", "prev-sk"));
        assert_eq!(pin.signer_for_epoch(3), ("owner-1", "sk-1"));

        let serialized = pin.to_value();
        assert!(serialized.get("viewer").is_none(), "viewer: false must be omitted");
        assert_eq!(serialized.get("customFlag"), Some(&json!("keep-me")));

        let mut viewer_pin = pin.clone();
        viewer_pin.viewer = None;
        assert!(viewer_pin.to_value().get("viewer").is_none());

        viewer_pin.viewer = Some(true);
        assert_eq!(viewer_pin.to_value().get("viewer"), Some(&json!(true)));
    }

    #[test]
    fn partial_shared_pin_deserializes_with_defaults() {
        let minimal = SharedPin::from_value(&json!({})).expect("empty object should deserialize");
        assert_eq!(minimal.owner, "");
        assert_eq!(minimal.signing_key, "");
        assert_eq!(minimal.epoch, 1);
        assert!(!minimal.is_viewer());
        assert!(minimal.to_value().get("viewer").is_none());

        let partial_handed = SharedPin::from_value(&json!({
            "handedOver": {}
        }))
        .expect("partial handedOver should deserialize");
        let h = partial_handed.handed_over.as_ref().unwrap();
        assert_eq!(h.owner, "");
        assert_eq!(h.signing_key, "");
        assert_eq!(h.epoch, 1);
    }

    #[test]
    fn partial_wire_rows_deserialize_cleanly() {
        let list_row = SharedListRow::from_value(&json!({ "id": "l1", "deleted_at": null }))
            .expect("valid SharedListRow");
        assert_eq!(list_row.id.as_deref(), Some("l1"));
        assert_eq!(list_row.epoch, None);
        assert!(!list_row.is_deleted());
        assert!(!list_row.is_rotation_due());

        let cat_row = SharedCategoryRow::from_value(&json!({ "owner_id": "u1", "rotation_due": true }))
            .expect("valid SharedCategoryRow");
        assert_eq!(cat_row.owner_id.as_deref(), Some("u1"));
        assert!(cat_row.is_rotation_due());

        let lm_row = ListMemberRow::from_value(&json!({ "user_id": "u1" }))
            .expect("valid ListMemberRow");
        assert_eq!(lm_row.user_id.as_deref(), Some("u1"));
        assert!(!lm_row.is_accepted());

        let cm_row = CategoryMemberRow::from_value(&json!({
            "category_id": "c1",
            "role": "editor",
            "accepted_at": "2026-12-13T14:20:00Z"
        }))
        .expect("valid CategoryMemberRow");
        assert_eq!(cm_row.category_id.as_deref(), Some("c1"));
        assert_eq!(cm_row.role.as_deref(), Some("editor"));
        assert!(cm_row.is_accepted());
    }

    #[test]
    fn all_20_share_action_variants_deserialize() {
        let cases: Vec<(Value, ShareAction)> = vec![
            (json!({ "type": "offers" }), ShareAction::Offers),
            (
                json!({ "type": "share_list", "listId": "l1", "email": "a@b.c" }),
                ShareAction::ShareList {
                    list_id: "l1".into(),
                    email: "a@b.c".into(),
                    role: "editor".into(),
                },
            ),
            (
                json!({ "type": "invite_list", "sharedId": "s1", "email": "a@b.c", "role": "viewer" }),
                ShareAction::InviteList {
                    shared_id: "s1".into(),
                    email: "a@b.c".into(),
                    role: "viewer".into(),
                },
            ),
            (
                json!({ "type": "list_members", "sharedId": "s1" }),
                ShareAction::ListMembers { shared_id: "s1".into() },
            ),
            (
                json!({ "type": "remove_list_member", "sharedId": "s1", "memberId": "m1" }),
                ShareAction::RemoveListMember { shared_id: "s1".into(), member_id: "m1".into() },
            ),
            (
                json!({ "type": "leave_list", "sharedId": "s1" }),
                ShareAction::LeaveList { shared_id: "s1".into() },
            ),
            (
                json!({ "type": "unshare_list", "sharedId": "s1" }),
                ShareAction::UnshareList { shared_id: "s1".into() },
            ),
            (
                json!({ "type": "delete_shared_list", "sharedId": "s1" }),
                ShareAction::DeleteSharedList { shared_id: "s1".into() },
            ),
            (
                json!({ "type": "request_handover", "sharedId": "s1", "toUserId": "u2" }),
                ShareAction::RequestHandover { shared_id: "s1".into(), to_user_id: "u2".into() },
            ),
            (
                json!({ "type": "withdraw_handover", "sharedId": "s1" }),
                ShareAction::WithdrawHandover { shared_id: "s1".into() },
            ),
            (
                json!({ "type": "accept_offer", "sharedId": "s1", "unnamed": true }),
                ShareAction::AcceptOffer {
                    offer_kind: "list".into(),
                    shared_id: "s1".into(),
                    category_id: String::new(),
                    shared_category_id: String::new(),
                    unnamed: true,
                },
            ),
            (
                json!({ "type": "decline_offer", "offerKind": "category", "sharedCategoryId": "c1" }),
                ShareAction::DeclineOffer {
                    offer_kind: "category".into(),
                    shared_id: String::new(),
                    category_id: String::new(),
                    shared_category_id: "c1".into(),
                },
            ),
            (
                json!({ "type": "share_category", "categoryId": "c1", "email": "a@b.c" }),
                ShareAction::ShareCategory { category_id: "c1".into(), email: "a@b.c".into() },
            ),
            (
                json!({ "type": "invite_category", "categoryId": "c1", "email": "a@b.c" }),
                ShareAction::InviteCategory {
                    shared_category_id: "c1".into(),
                    email: "a@b.c".into(),
                },
            ),
            (
                json!({ "type": "category_members", "sharedCategoryId": "c1" }),
                ShareAction::CategoryMembers { shared_category_id: "c1".into() },
            ),
            (
                json!({ "type": "remove_category_member", "sharedCategoryId": "c1", "memberId": "m1" }),
                ShareAction::RemoveCategoryMember {
                    shared_category_id: "c1".into(),
                    member_id: "m1".into(),
                },
            ),
            (
                json!({ "type": "leave_category", "sharedCategoryId": "c1" }),
                ShareAction::LeaveCategory { shared_category_id: "c1".into() },
            ),
            (
                json!({ "type": "unshare_category", "sharedCategoryId": "c1" }),
                ShareAction::UnshareCategory { shared_category_id: "c1".into() },
            ),
            (
                json!({ "type": "delete_shared_category", "sharedCategoryId": "c1" }),
                ShareAction::DeleteSharedCategory { shared_category_id: "c1".into() },
            ),
            (
                json!({ "type": "delete_category_list", "sharedCategoryId": "c1", "sharedId": "s1" }),
                ShareAction::DeleteCategoryList {
                    shared_category_id: "c1".into(),
                    shared_id: "s1".into(),
                },
            ),
        ];
        assert_eq!(cases.len(), 20);
        for (input, expected) in cases {
            let parsed: ShareAction = serde_json::from_value(input).unwrap();
            assert_eq!(parsed, expected);
        }
    }

    #[test]
    fn open_list_grant_from_row_handles_normal_and_handed_over_pins() {
        use noticas_core::crypto::{
            new_account_key_pair, new_signing_key_pair, new_workspace_key,
            open_account_private_key, open_signing_private_key,
        };
        use noticas_core::shared_crypto::{make_list_grant, new_list_key, GrantKind, GrantSubject};

        let owner_ws = new_workspace_key();
        let owner_sign_pair = new_signing_key_pair(&owner_ws).unwrap();
        let owner_sign_sk = open_signing_private_key(
            &owner_ws,
            &owner_sign_pair.public_key,
            &owner_sign_pair.private_key,
        )
        .unwrap();

        let prev_ws = new_workspace_key();
        let prev_sign_pair = new_signing_key_pair(&prev_ws).unwrap();
        let prev_sign_sk = open_signing_private_key(
            &prev_ws,
            &prev_sign_pair.public_key,
            &prev_sign_pair.private_key,
        )
        .unwrap();

        let member_ws = new_workspace_key();
        let member_acc_pair = new_account_key_pair(&member_ws).unwrap();
        let member_sk = open_account_private_key(
            &member_ws,
            &member_acc_pair.public_key,
            &member_acc_pair.private_key,
        )
        .unwrap();

        let list_id = "11111111-1111-4111-8111-111111111111";
        let owner_id = "22222222-2222-4222-8222-222222222222";
        let prev_owner_id = "33333333-3333-4333-8333-333333333333";
        let member_id = "44444444-4444-4444-8444-444444444444";

        let (lkey, _) = new_list_key(2).unwrap();

        // Normal pin (epoch 2 signed by current owner)
        let normal_subj = GrantSubject {
            list_id,
            epoch: 2,
            owner_id,
            recipient_id: member_id,
            recipient_public_key: &member_acc_pair.public_key,
            role: "editor",
            kind: GrantKind::List,
        };
        let grant = make_list_grant(&lkey, &owner_sign_sk, &normal_subj).unwrap();
        let mrow = ListMemberRow::from_value(&json!({
            "epoch": 2,
            "role": "editor",
            "wrapped_key": grant.wrapped_key,
            "signature": grant.signature,
        }))
        .unwrap();
        let pin = SharedPin::from_value(&json!({
            "owner": owner_id,
            "signingKey": owner_sign_pair.public_key,
            "epoch": 2,
        }))
        .unwrap();

        let member = MemberIdentity {
            user_id: member_id,
            public_key: &member_acc_pair.public_key,
            private_key: &member_sk,
        };
        let (opened_key, opened_epoch, opened_role) = open_list_grant_from_row(
            &member,
            &ListGrantOpen {
                list_id,
                pin: &pin,
                fallback_epoch: 1,
            },
            &mrow,
        )
        .expect("normal list grant should open");
        assert_eq!(*opened_key, *lkey);
        assert_eq!(opened_epoch, 2);
        assert_eq!(opened_role, "editor");

        // Floor higher than grant epoch must fail
        let high_floor_pin = SharedPin::from_value(&json!({
            "owner": owner_id,
            "signingKey": owner_sign_pair.public_key,
            "epoch": 3,
        }))
        .unwrap();
        assert!(open_list_grant_from_row(
            &member,
            &ListGrantOpen {
                list_id,
                pin: &high_floor_pin,
                fallback_epoch: 1,
            },
            &mrow,
        )
        .is_none());

        // Handed-over pin: epoch 2 signed by previous owner
        let handed_subj = GrantSubject {
            list_id,
            epoch: 2,
            owner_id: prev_owner_id,
            recipient_id: member_id,
            recipient_public_key: &member_acc_pair.public_key,
            role: "viewer",
            kind: GrantKind::List,
        };
        let handed_grant = make_list_grant(&lkey, &prev_sign_sk, &handed_subj).unwrap();
        let handed_mrow = ListMemberRow::from_value(&json!({
            "epoch": 2,
            "role": "viewer",
            "wrapped_key": handed_grant.wrapped_key,
            "signature": handed_grant.signature,
        }))
        .unwrap();
        let handed_pin = SharedPin::from_value(&json!({
            "owner": owner_id,
            "signingKey": owner_sign_pair.public_key,
            "epoch": 2,
            "handedOver": {
                "owner": prev_owner_id,
                "signingKey": prev_sign_pair.public_key,
                "epoch": 2,
            }
        }))
        .unwrap();
        let (h_key, h_ep, h_role) = open_list_grant_from_row(
            &member,
            &ListGrantOpen {
                list_id,
                pin: &handed_pin,
                fallback_epoch: 1,
            },
            &handed_mrow,
        )
        .expect("handed-over list grant should open");
        assert_eq!(*h_key, *lkey);
        assert_eq!(h_ep, 2);
        assert_eq!(h_role, "viewer");
    }

    #[test]
    fn open_category_grant_from_row_verifies_and_respects_floor() {
        use noticas_core::crypto::{
            new_account_key_pair, new_signing_key_pair, new_workspace_key,
            open_account_private_key, open_signing_private_key,
        };
        use noticas_core::shared_crypto::{make_list_grant, new_list_key, GrantKind, GrantSubject};

        let owner_ws = new_workspace_key();
        let owner_sign_pair = new_signing_key_pair(&owner_ws).unwrap();
        let owner_sign_sk = open_signing_private_key(
            &owner_ws,
            &owner_sign_pair.public_key,
            &owner_sign_pair.private_key,
        )
        .unwrap();

        let member_ws = new_workspace_key();
        let member_acc_pair = new_account_key_pair(&member_ws).unwrap();
        let member_sk = open_account_private_key(
            &member_ws,
            &member_acc_pair.public_key,
            &member_acc_pair.private_key,
        )
        .unwrap();

        let cat_id = "55555555-5555-4555-8555-555555555555";
        let owner_id = "66666666-6666-4666-8666-666666666666";
        let member_id = "77777777-7777-4777-8777-777777777777";
        let (ckey, _) = new_list_key(3).unwrap();

        let subj = GrantSubject {
            list_id: cat_id,
            epoch: 3,
            owner_id,
            recipient_id: member_id,
            recipient_public_key: &member_acc_pair.public_key,
            role: "editor",
            kind: GrantKind::Category,
        };
        let grant = make_list_grant(&ckey, &owner_sign_sk, &subj).unwrap();
        let mrow = CategoryMemberRow::from_value(&json!({
            "role": "editor",
            "wrapped_key": grant.wrapped_key,
            "signature": grant.signature,
        }))
        .unwrap();

        // Uses fallback_epoch when mrow omits epoch
        let member = MemberIdentity {
            user_id: member_id,
            public_key: &member_acc_pair.public_key,
            private_key: &member_sk,
        };
        let (opened_key, opened_epoch, opened_role) = open_category_grant_from_row(
            &member,
            &CategoryGrantOpen {
                category_id: cat_id,
                owner_id,
                signing_key: &owner_sign_pair.public_key,
                floor: 2,
                fallback_epoch: 3,
            },
            &mrow,
        )
        .expect("category grant should open");
        assert_eq!(*opened_key, *ckey);
        assert_eq!(opened_epoch, 3);
        assert_eq!(opened_role, "editor");

        // Floor > grant epoch must reject
        assert!(open_category_grant_from_row(
            &member,
            &CategoryGrantOpen {
                category_id: cat_id,
                owner_id,
                signing_key: &owner_sign_pair.public_key,
                floor: 4,
                fallback_epoch: 3,
            },
            &mrow,
        )
        .is_none());
    }

    #[test]
    fn decrypt_and_read_list_row_round_trips_and_rejects_bad_inputs() {
        use noticas_core::shared_crypto::{encrypt_shared_list, new_list_key};

        let list_id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
        let rev = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
        let (key, _) = new_list_key(2).unwrap();
        let (wrong_key, _) = new_list_key(2).unwrap();
        let now_ms = 1_700_000_000_000i64;
        let payload = json!({
            "version": 1,
            "name": "Groceries",
            "tasks": [],
            "trash": [],
        });
        let ct = encrypt_shared_list(&key, list_id, rev, 4, 2, &payload).unwrap();
        let row = SharedListRow::from_value(&json!({
            "revision": rev,
            "epoch": 2,
            "generation": 6,
            "ciphertext": ct,
        }))
        .unwrap();

        let dec = decrypt_and_read_list_row(&key, list_id, &row, 1, 2, now_ms)
            .expect("list row should decrypt and read");
        assert_eq!(dec.revision, rev);
        assert_eq!(dec.epoch, 2);
        assert_eq!(dec.generation, 6); // max(row_gen=6, dec_gen=4)
        assert_eq!(dec.content.get("name").and_then(|v| v.as_str()), Some("Groceries"));

        // Wrong key or higher floor returns None
        assert!(decrypt_and_read_list_row(&wrong_key, list_id, &row, 1, 2, now_ms).is_none());
        assert!(decrypt_and_read_list_row(&key, list_id, &row, 1, 3, now_ms).is_none());
    }

    #[test]
    fn decrypt_and_read_category_row_round_trips_and_rejects_bad_inputs() {
        use noticas_core::shared_crypto::{encrypt_shared_category, new_list_key};

        let cat_id = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
        let rev = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
        let (key, _) = new_list_key(2).unwrap();
        let (wrong_key, _) = new_list_key(2).unwrap();
        let payload = json!({
            "version": 1,
            "name": "Shared Work",
            "lists": [],
        });
        let ct = encrypt_shared_category(&key, cat_id, rev, 5, 2, &payload).unwrap();
        let row = SharedCategoryRow::from_value(&json!({
            "revision": rev,
            "epoch": 2,
            "ciphertext": ct,
        }))
        .unwrap();

        let dec = decrypt_and_read_category_row(&key, cat_id, &row, 1, 2)
            .expect("category row should decrypt and read");
        assert_eq!(dec.revision, rev);
        assert_eq!(dec.epoch, 2);
        assert_eq!(dec.generation, 5); // falls back to dec_gen when row lacks generation
        assert_eq!(dec.content.get("name").and_then(|v| v.as_str()), Some("Shared Work"));

        // Wrong key or higher floor returns None
        assert!(decrypt_and_read_category_row(&wrong_key, cat_id, &row, 1, 2).is_none());
        assert!(decrypt_and_read_category_row(&key, cat_id, &row, 1, 3).is_none());
    }
}
