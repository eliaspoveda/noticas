use super::handover::{handle_request_handover, handle_withdraw_handover};
use super::hydrate::hydrate_and_sync_shared;
use super::invites::{
    handle_category_members, handle_invite_category, handle_invite_list, handle_list_members,
    handle_remove_category_member, handle_remove_list_member, handle_share_category,
    handle_share_list,
};
use super::offers::{handle_accept_offer, handle_decline_offer, handle_offers};
use super::{
    capture_local_shared_snapshot, collect_workspace_ids_except, copy_task_images,
    empty_image_folder, find_cat_by_shared_id_mut, find_list_by_shared_id, format_share_http_error,
    format_sync_row_error, open_account_key_bundle, strip_at_and_apply_reminders,
    sync_and_return_board, sync_and_return_board_from,
};
use crate::http::SupabaseClient;
use crate::{err_json, sync_workspace_row, AccountState, LocalStore};
use noticas_core::crypto::trusted_stamp;
use noticas_core::model::{in_shared_category, Category, List, TrashEntry};
use noticas_core::reminders::now_unix_ms;
use noticas_remote::ShareAction;
use serde_json::{json, Value};
use std::path::Path;

fn is_known_share_action_type(kind: &str) -> bool {
    matches!(
        kind,
        "offers"
            | "share_list"
            | "invite_list"
            | "list_members"
            | "remove_list_member"
            | "leave_list"
            | "unshare_list"
            | "delete_shared_list"
            | "request_handover"
            | "withdraw_handover"
            | "accept_offer"
            | "decline_offer"
            | "share_category"
            | "invite_category"
            | "category_members"
            | "remove_category_member"
            | "leave_category"
            | "unshare_category"
            | "delete_shared_category"
            | "delete_category_list"
    )
}

fn parse_share_action(action: &Value) -> Result<ShareAction, String> {
    if !action.is_object() {
        return Err("Invalid sharing action: expected JSON object.".to_string());
    }
    let kind = action.get("type").and_then(|v| v.as_str()).unwrap_or("");
    if !is_known_share_action_type(kind) {
        return Err(format!("Unknown sharing action: {kind}"));
    }
    let mut cleaned = action.clone();
    if let Some(obj) = cleaned.as_object_mut() {
        obj.retain(|_, v| !v.is_null());
        if matches!(
            kind,
            "invite_category"
                | "category_members"
                | "remove_category_member"
                | "leave_category"
                | "unshare_category"
                | "delete_shared_category"
        ) {
            match obj.get("sharedCategoryId") {
                Some(Value::String(s)) if !s.is_empty() => {
                    obj.remove("categoryId");
                }
                Some(Value::String(_)) => {
                    if obj.contains_key("categoryId") {
                        obj.remove("sharedCategoryId");
                    }
                }
                Some(_) => {
                    obj.remove("categoryId");
                }
                None => {}
            }
        }
    }
    serde_json::from_value::<ShareAction>(cleaned)
        .map_err(|e| format!("Invalid sharing action '{kind}': {e}"))
}

pub fn execute_share_action(
    dir: &Path,
    acc: &AccountState,
    ws_key: &[u8; 32],
    client: &SupabaseClient,
    token: &str,
    store: &mut LocalStore,
    action: &Value,
) -> String {
    let keys = match open_account_key_bundle(acc, ws_key) {
        Ok(k) => k,
        Err(e) => return err_json(&e),
    };
    let now = trusted_stamp(now_unix_ms());

    let parsed = match parse_share_action(action) {
        Ok(p) => p,
        Err(msg) => return err_json(&msg),
    };

    match parsed {
        ShareAction::Offers => handle_offers(dir, acc, ws_key, &keys, client, token, store, now),

        ShareAction::ShareList {
            list_id,
            email,
            role,
        } => handle_share_list(
            dir, acc, ws_key, &keys, client, token, store, &list_id, &email, &role, now,
        ),

        ShareAction::InviteList {
            shared_id,
            email,
            role,
        } => handle_invite_list(
            dir, acc, ws_key, &keys, client, token, store, &shared_id, &email, &role, now,
        ),

        ShareAction::ListMembers { shared_id } => {
            handle_list_members(acc, &keys, client, token, store, &shared_id, now)
        }

        ShareAction::RemoveListMember {
            shared_id,
            member_id,
        } => handle_remove_list_member(
            dir, acc, ws_key, &keys, client, token, store, &shared_id, &member_id, now,
        ),

        ShareAction::LeaveList { shared_id } => {
            handle_leave_list(dir, acc, ws_key, client, token, store, &shared_id, now)
        }

        ShareAction::UnshareList { shared_id } => handle_unshare_or_delete_list(
            dir, acc, ws_key, client, token, store, &shared_id, false, now,
        ),

        ShareAction::DeleteSharedList { shared_id } => handle_unshare_or_delete_list(
            dir, acc, ws_key, client, token, store, &shared_id, true, now,
        ),

        ShareAction::RequestHandover {
            shared_id,
            to_user_id,
        } => handle_request_handover(
            dir, acc, ws_key, &keys, client, token, store, &shared_id, &to_user_id, now,
        ),

        ShareAction::WithdrawHandover { shared_id } => {
            handle_withdraw_handover(client, token, &shared_id)
        }

        ShareAction::AcceptOffer {
            offer_kind,
            shared_id,
            category_id,
            shared_category_id,
            unnamed,
        } => handle_accept_offer(
            dir,
            acc,
            ws_key,
            &keys,
            client,
            token,
            store,
            &offer_kind,
            &shared_id,
            &category_id,
            &shared_category_id,
            unnamed,
            now,
        ),

        ShareAction::DeclineOffer {
            offer_kind,
            shared_id,
            category_id,
            shared_category_id,
        } => handle_decline_offer(
            client,
            token,
            &offer_kind,
            &shared_id,
            &category_id,
            &shared_category_id,
        ),

        ShareAction::ShareCategory { category_id, email } => handle_share_category(
            dir, acc, ws_key, &keys, client, token, store, &category_id, &email, now,
        ),

        ShareAction::InviteCategory {
            shared_category_id,
            email,
        } => handle_invite_category(
            dir,
            acc,
            ws_key,
            &keys,
            client,
            token,
            store,
            &shared_category_id,
            &email,
            now,
        ),

        ShareAction::CategoryMembers { shared_category_id } => {
            handle_category_members(acc, &keys, client, token, store, &shared_category_id, now)
        }

        ShareAction::RemoveCategoryMember {
            shared_category_id,
            member_id,
        } => handle_remove_category_member(
            dir,
            acc,
            ws_key,
            &keys,
            client,
            token,
            store,
            &shared_category_id,
            &member_id,
            now,
        ),

        ShareAction::LeaveCategory { shared_category_id } => handle_leave_category(
            dir,
            acc,
            ws_key,
            client,
            token,
            store,
            &shared_category_id,
            now,
        ),

        ShareAction::UnshareCategory { shared_category_id } => handle_unshare_or_delete_category(
            dir,
            acc,
            ws_key,
            client,
            token,
            store,
            &shared_category_id,
            false,
            now,
        ),

        ShareAction::DeleteSharedCategory { shared_category_id } => {
            handle_unshare_or_delete_category(
                dir,
                acc,
                ws_key,
                client,
                token,
                store,
                &shared_category_id,
                true,
                now,
            )
        }

        ShareAction::DeleteCategoryList {
            shared_category_id,
            shared_id,
        } => handle_delete_category_list(
            dir,
            acc,
            ws_key,
            client,
            token,
            store,
            &shared_category_id,
            &shared_id,
        ),
    }
}

#[allow(clippy::too_many_arguments)]
fn handle_leave_list(
    dir: &Path,
    acc: &AccountState,
    ws_key: &[u8; 32],
    client: &SupabaseClient,
    token: &str,
    store: &mut LocalStore,
    sid: &str,
    now: i64,
) -> String {
    let Some(list) = find_list_by_shared_id(&store.workspace, sid).cloned() else {
        return err_json("Shared list not found.");
    };
    if in_shared_category(&list) {
        return err_json("Leave the shared category to leave this list.");
    }
    if list
        .shared
        .as_ref()
        .and_then(|p| p.get("owner"))
        .and_then(|v| v.as_str())
        == Some(acc.id.as_str())
    {
        return err_json(
            "Owners cannot leave a shared list. Stop sharing or transfer ownership instead.",
        );
    }
    // Flush local edits first
    let snap = capture_local_shared_snapshot(&store.workspace);
    let _ = hydrate_and_sync_shared(dir, acc, ws_key, client, token, store, &snap, now);

    if let Err(e) = client.rpc(token, "noticas_leave_list", &json!({ "p_list_id": sid })) {
        return err_json(&format_share_http_error(&e));
    }
    for cat in &mut store.workspace.categories {
        cat.lists.retain(|l| l.shared_id.as_deref() != Some(sid));
    }
    store
        .workspace
        .trash
        .retain(|e| e.shared.as_deref() != Some(sid));
    store.shared_lists.remove(sid);
    store.pending = true;
    sync_and_return_board(dir, acc, ws_key, client, token, store, &[])
}

#[allow(clippy::too_many_arguments)]
pub(super) fn handle_unshare_or_delete_list(
    dir: &Path,
    acc: &AccountState,
    ws_key: &[u8; 32],
    client: &SupabaseClient,
    token: &str,
    store: &mut LocalStore,
    sid: &str,
    delete_for_everyone: bool,
    now: i64,
) -> String {
    let pos = store
        .workspace
        .categories
        .iter()
        .enumerate()
        .find_map(|(ci, c)| {
            c.lists
                .iter()
                .position(|l| l.shared_id.as_deref() == Some(sid))
                .map(|li| (ci, li))
        });
    let Some((ci, li)) = pos else {
        return err_json("Shared list not found.");
    };
    let list = store.workspace.categories[ci].lists[li].clone();
    if in_shared_category(&list) {
        return err_json("Manage sharing from the shared category.");
    }
    if list
        .shared
        .as_ref()
        .and_then(|p| p.get("owner"))
        .and_then(|v| v.as_str())
        != Some(acc.id.as_str())
    {
        return err_json("Only the owner can perform this action.");
    }
    // Hydrate latest before taking back / deleting, then re-locate by sharedId so stale indices
    // captured before hydration can never corrupt another list or panic.
    let snap = capture_local_shared_snapshot(&store.workspace);
    let _ = hydrate_and_sync_shared(dir, acc, ws_key, client, token, store, &snap, now);
    let Some((ci, li)) = store
        .workspace
        .categories
        .iter()
        .enumerate()
        .find_map(|(ci, c)| {
            c.lists
                .iter()
                .position(|l| l.shared_id.as_deref() == Some(sid))
                .map(|li| (ci, li))
        })
    else {
        return err_json("Shared list not found.");
    };
    let latest_list = store.workspace.categories[ci].lists[li].clone();
    if in_shared_category(&latest_list) {
        return err_json("Manage sharing from the shared category.");
    }
    if latest_list
        .shared
        .as_ref()
        .and_then(|p| p.get("owner"))
        .and_then(|v| v.as_str())
        != Some(acc.id.as_str())
    {
        return err_json("Only the owner can perform this action.");
    }

    if let Err(msg) = copy_task_images(
        dir,
        client,
        token,
        &latest_list.tasks,
        sid,
        &acc.id,
        delete_for_everyone,
    ) {
        return err_json(&msg);
    }
    let taken = collect_workspace_ids_except(&store.workspace, &latest_list.id, sid);
    let personal_tasks = strip_at_and_apply_reminders(
        &latest_list.tasks,
        latest_list.reminders.as_ref(),
        &taken,
    );
    let personal_list = List {
        id: latest_list.id.clone(),
        name: latest_list.name.clone(),
        kind: latest_list.kind.clone(),
        sort_order: latest_list.sort_order.clone(),
        tasks: personal_tasks,
        shared_id: None,
        shared: None,
        reminders: None,
        sharing: None,
        unavailable: None,
        ..Default::default()
    };

    let before_ws = store.workspace.clone();
    let before_sl = store.shared_lists.clone();
    let before_pending = store.pending;

    if delete_for_everyone {
        let cat_id = store.workspace.categories[ci].id.clone();
        store.workspace.categories[ci].lists.remove(li);
        if let Ok(ent) = serde_json::to_value(&personal_list) {
            store.workspace.trash.push(TrashEntry {
                kind: "list".to_string(),
                entity: ent,
                index: li,
                category_id: Some(cat_id),
                list_id: None,
                children: None,
                deleted: Some(now),
                shared: None,
                replaced: None,
                ..Default::default()
            });
        }
    } else {
        store.workspace.categories[ci].lists[li] = personal_list;
    }
    store
        .workspace
        .trash
        .retain(|e| e.shared.as_deref() != Some(sid));
    store.shared_lists.remove(sid);
    store.pending = true;

    // Upload workspace first so the owner never loses data, then delete the DB row BEFORE best-effort
    // storage cleanup. Never delete server state or wipe images if workspace upload fails.
    let others = capture_local_shared_snapshot(&store.workspace);
    if let Err(e) = sync_workspace_row(acc, ws_key, client, token, store, now) {
        store.workspace = before_ws;
        store.shared_lists = before_sl;
        store.pending = before_pending;
        return err_json(&format_sync_row_error(&e));
    }
    if let Err(e) = client.rpc(
        token,
        "noticas_delete_shared_list",
        &json!({ "p_id": sid }),
    ) {
        store.workspace = before_ws;
        store.shared_lists = before_sl;
        store.pending = true;
        return err_json(&format_share_http_error(&e));
    }
    empty_image_folder(client, token, sid);
    sync_and_return_board_from(dir, acc, ws_key, client, token, store, others, &[])
}

#[allow(clippy::too_many_arguments)]
fn handle_leave_category(
    dir: &Path,
    acc: &AccountState,
    ws_key: &[u8; 32],
    client: &SupabaseClient,
    token: &str,
    store: &mut LocalStore,
    sc_id: &str,
    now: i64,
) -> String {
    let Some(ci) = store
        .workspace
        .categories
        .iter()
        .position(|c| c.shared_category_id.as_deref() == Some(sc_id))
    else {
        return err_json("Shared category not found.");
    };
    if store.workspace.categories[ci]
        .shared_category
        .as_ref()
        .and_then(|p| p.get("owner"))
        .and_then(|v| v.as_str())
        == Some(acc.id.as_str())
    {
        return err_json("Owners cannot leave a shared category. Stop sharing or delete it instead.");
    }
    let snap = capture_local_shared_snapshot(&store.workspace);
    let _ = hydrate_and_sync_shared(dir, acc, ws_key, client, token, store, &snap, now);

    if let Err(e) = client.rpc(
        token,
        "noticas_leave_category",
        &json!({ "p_category_id": sc_id }),
    ) {
        return err_json(&format_share_http_error(&e));
    }
    let removed = store.workspace.categories.remove(ci);
    for l in &removed.lists {
        if let Some(ref sid) = l.shared_id {
            store.shared_lists.remove(sid);
        }
    }
    store.shared_categories.remove(sc_id);
    if store.workspace.selected_id.as_deref() == Some(removed.id.as_str()) {
        store.workspace.selected_id = store
            .workspace
            .categories
            .get(ci)
            .or_else(|| store.workspace.categories.last())
            .map(|c| c.id.clone());
    }
    store.pending = true;
    sync_and_return_board(dir, acc, ws_key, client, token, store, &[])
}

#[allow(clippy::too_many_arguments)]
pub(super) fn handle_unshare_or_delete_category(
    dir: &Path,
    acc: &AccountState,
    ws_key: &[u8; 32],
    client: &SupabaseClient,
    token: &str,
    store: &mut LocalStore,
    sc_id: &str,
    delete_for_everyone: bool,
    now: i64,
) -> String {
    let Some(ci) = store
        .workspace
        .categories
        .iter()
        .position(|c| c.shared_category_id.as_deref() == Some(sc_id))
    else {
        return err_json("Shared category not found.");
    };
    if store.workspace.categories[ci]
        .shared_category
        .as_ref()
        .and_then(|p| p.get("owner"))
        .and_then(|v| v.as_str())
        != Some(acc.id.as_str())
    {
        return err_json("Only the owner can perform this action.");
    }
    let snap = capture_local_shared_snapshot(&store.workspace);
    let _ = hydrate_and_sync_shared(dir, acc, ws_key, client, token, store, &snap, now);

    // Re-locate category by shared_category_id after hydration so stale indices can never be used.
    let Some(ci) = store
        .workspace
        .categories
        .iter()
        .position(|c| c.shared_category_id.as_deref() == Some(sc_id))
    else {
        return err_json("Shared category not found.");
    };
    if store.workspace.categories[ci]
        .shared_category
        .as_ref()
        .and_then(|p| p.get("owner"))
        .and_then(|v| v.as_str())
        != Some(acc.id.as_str())
    {
        return err_json("Only the owner can perform this action.");
    }

    let cat = store.workspace.categories[ci].clone();
    // Copy all images before mutating workspace or deleting anything on the server.
    for l in &cat.lists {
        if let Some(ref sid) = l.shared_id {
            if let Err(msg) = copy_task_images(
                dir,
                client,
                token,
                &l.tasks,
                sid,
                &acc.id,
                delete_for_everyone,
            ) {
                return err_json(&msg);
            }
        }
    }

    let before_ws = store.workspace.clone();
    let before_sl = store.shared_lists.clone();
    let before_sc = store.shared_categories.clone();
    let before_pending = store.pending;

    let mut sids_to_empty: Vec<String> = Vec::new();
    let mut personal_lists: Vec<List> = Vec::new();
    let mut taken = collect_workspace_ids_except(&store.workspace, "", "");
    for l in &cat.lists {
        if let Some(ref sid) = l.shared_id {
            sids_to_empty.push(sid.clone());
            store.shared_lists.remove(sid);
        }
        let ptasks = strip_at_and_apply_reminders(&l.tasks, l.reminders.as_ref(), &taken);
        for t in &ptasks {
            taken.insert(t.id.clone());
        }
        personal_lists.push(List {
            id: l.id.clone(),
            name: l.name.clone(),
            kind: l.kind.clone(),
            sort_order: l.sort_order.clone(),
            tasks: ptasks,
            shared_id: None,
            shared: None,
            reminders: None,
            sharing: None,
            unavailable: None,
            ..Default::default()
        });
    }
    let personal_cat = Category {
        id: cat.id.clone(),
        name: cat.name.clone(),
        icon: cat.icon.clone(),
        lists: personal_lists,
        shared_category_id: None,
        shared_category: None,
        sharing: None,
        ..Default::default()
    };

    if delete_for_everyone {
        store.workspace.categories.remove(ci);
        if let Ok(ent) = serde_json::to_value(&personal_cat) {
            store.workspace.trash.push(TrashEntry {
                kind: "category".to_string(),
                entity: ent,
                index: ci,
                category_id: None,
                list_id: None,
                children: None,
                deleted: Some(now),
                shared: None,
                replaced: None,
                ..Default::default()
            });
        }
        if store.workspace.selected_id.as_deref() == Some(cat.id.as_str()) {
            store.workspace.selected_id = store
                .workspace
                .categories
                .get(ci)
                .or_else(|| store.workspace.categories.last())
                .map(|c| c.id.clone());
        }
    } else {
        store.workspace.categories[ci] = personal_cat;
    }
    store.shared_categories.remove(sc_id);
    store.pending = true;

    // The other shared lists are read before the upload strips their tasks (sync_and_return_board_from).
    let others = capture_local_shared_snapshot(&store.workspace);
    if let Err(e) = sync_workspace_row(acc, ws_key, client, token, store, now) {
        store.workspace = before_ws;
        store.shared_lists = before_sl;
        store.shared_categories = before_sc;
        store.pending = before_pending;
        return err_json(&format_sync_row_error(&e));
    }
    if let Err(e) = client.rpc(
        token,
        "noticas_delete_shared_category",
        &json!({ "p_id": sc_id }),
    ) {
        store.workspace = before_ws;
        store.shared_lists = before_sl;
        store.shared_categories = before_sc;
        store.pending = true;
        return err_json(&format_share_http_error(&e));
    }
    for sid in &sids_to_empty {
        empty_image_folder(client, token, sid);
    }
    sync_and_return_board_from(dir, acc, ws_key, client, token, store, others, &[])
}

#[allow(clippy::too_many_arguments)]
fn handle_delete_category_list(
    dir: &Path,
    acc: &AccountState,
    ws_key: &[u8; 32],
    client: &SupabaseClient,
    token: &str,
    store: &mut LocalStore,
    sc_id: &str,
    sid: &str,
) -> String {
    if let Err(e) = client.rpc(
        token,
        "noticas_delete_category_list",
        &json!({ "p_list_id": sid }),
    ) {
        return err_json(&format_share_http_error(&e));
    }
    if let Some(cat_mut) = find_cat_by_shared_id_mut(&mut store.workspace, sc_id) {
        cat_mut.lists.retain(|l| l.shared_id.as_deref() != Some(sid));
    }
    store.shared_lists.remove(sid);
    store.pending = true;
    sync_and_return_board(dir, acc, ws_key, client, token, store, &[])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_share_action_strips_nulls_and_applies_defaults() {
        let parsed = parse_share_action(&json!({
            "type": "accept_offer",
            "offerKind": null,
            "sharedId": "sid-1",
            "categoryId": null,
            "sharedCategoryId": null,
            "unnamed": null
        }))
        .expect("should parse with nulls stripped");
        assert_eq!(
            parsed,
            ShareAction::AcceptOffer {
                offer_kind: "list".to_string(),
                shared_id: "sid-1".to_string(),
                category_id: String::new(),
                shared_category_id: String::new(),
                unnamed: false,
            }
        );

        let parsed_share = parse_share_action(&json!({
            "type": "share_list",
            "listId": "l-1",
            "email": "a@example.com",
            "role": null
        }))
        .expect("should default role to editor");
        assert_eq!(
            parsed_share,
            ShareAction::ShareList {
                list_id: "l-1".to_string(),
                email: "a@example.com".to_string(),
                role: "editor".to_string(),
            }
        );
    }

    #[test]
    fn parse_share_action_falls_back_to_category_id_when_shared_category_id_is_empty() {
        let parsed = parse_share_action(&json!({
            "type": "unshare_category",
            "sharedCategoryId": "",
            "categoryId": "cat-1"
        }))
        .expect("should fall back to categoryId");
        assert_eq!(
            parsed,
            ShareAction::UnshareCategory {
                shared_category_id: "cat-1".to_string(),
            }
        );
    }

    #[test]
    fn parse_share_action_prefers_non_empty_shared_category_id_over_category_id() {
        let parsed = parse_share_action(&json!({
            "type": "invite_category",
            "sharedCategoryId": "sc-1",
            "categoryId": "cat-1",
            "email": "user@example.com"
        }))
        .expect("should prefer sharedCategoryId");
        assert_eq!(
            parsed,
            ShareAction::InviteCategory {
                shared_category_id: "sc-1".to_string(),
                email: "user@example.com".to_string(),
            }
        );
    }

    #[test]
    fn parse_share_action_rejects_unknown_type() {
        let err = parse_share_action(&json!({ "type": "nonexistent_action" }))
            .expect_err("unknown action should fail");
        assert_eq!(err, "Unknown sharing action: nonexistent_action");
    }

    #[test]
    fn parse_share_action_reports_invalid_field_types_for_known_actions() {
        let err_unnamed = parse_share_action(&json!({
            "type": "accept_offer",
            "sharedId": "s-1",
            "unnamed": "yes"
        }))
        .expect_err("non-bool unnamed should fail");
        assert!(
            err_unnamed.starts_with("Invalid sharing action 'accept_offer':"),
            "unexpected error: {err_unnamed}"
        );

        let err_shared_id = parse_share_action(&json!({
            "type": "leave_list",
            "sharedId": 123
        }))
        .expect_err("non-string sharedId should fail");
        assert!(
            err_shared_id.starts_with("Invalid sharing action 'leave_list':"),
            "unexpected error: {err_shared_id}"
        );

        let err_cat_id = parse_share_action(&json!({
            "type": "unshare_category",
            "sharedCategoryId": 42,
            "categoryId": "cat-1"
        }))
        .expect_err("non-string sharedCategoryId should fail");
        assert!(
            err_cat_id.starts_with("Invalid sharing action 'unshare_category':"),
            "unexpected error: {err_cat_id}"
        );
        assert!(
            !err_cat_id.contains("duplicate field"),
            "should report malformed type, not duplicate field: {err_cat_id}"
        );

        let err_non_obj = parse_share_action(&json!(["not", "an", "object"]))
            .expect_err("non-object should fail");
        assert_eq!(
            err_non_obj,
            "Invalid sharing action: expected JSON object."
        );
    }
}
