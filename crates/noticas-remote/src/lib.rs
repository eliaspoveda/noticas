pub mod client;
pub mod helpers;
pub mod wire;

pub use client::{HttpError, SupabaseClient, DEFAULT_PUBLISHABLE_KEY, DEFAULT_SUPABASE_URL};
pub use helpers::{
    check_cas_rpc, format_share_http_error, is_category_limit_error, is_not_allowed_error,
    is_retryable_rotation_error, open_account_key_bundle_from_session, open_member_category_grant,
    open_member_list_grant, timestamp_ms, AccountKeyBundle,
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
    fn partial_wire_rows_deserialize_cleanly() {
        let list_row: SharedListRow =
            serde_json::from_value(json!({ "id": "l1", "deleted_at": null })).unwrap();
        assert_eq!(list_row.id.as_deref(), Some("l1"));
        assert_eq!(list_row.epoch, None);
        assert_eq!(list_row.deleted_at, None);

        let cat_row: SharedCategoryRow =
            serde_json::from_value(json!({ "id": "c1", "rotation_due": true })).unwrap();
        assert_eq!(cat_row.id.as_deref(), Some("c1"));
        assert_eq!(cat_row.rotation_due, Some(true));

        let lm_row: ListMemberRow =
            serde_json::from_value(json!({ "user_id": "u1" })).unwrap();
        assert_eq!(lm_row.user_id.as_deref(), Some("u1"));
        assert_eq!(lm_row.accepted_at, None);

        let cm_row: CategoryMemberRow =
            serde_json::from_value(json!({ "category_id": "c1", "role": "editor" })).unwrap();
        assert_eq!(cm_row.category_id.as_deref(), Some("c1"));
        assert_eq!(cm_row.role.as_deref(), Some("editor"));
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
}
