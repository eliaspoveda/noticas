use super::handover::{handle_request_handover, handle_withdraw_handover};
use super::hydrate::hydrate_and_sync_shared;
use super::invites::{
    handle_category_members, handle_invite_category, handle_invite_list, handle_list_left_out,
    handle_list_members, handle_remove_category_member, handle_remove_list_member,
    handle_share_category, handle_share_list,
};
use super::offers::{
    handle_accept_offer, handle_block_sender, handle_blocked_senders, handle_decline_offer,
    handle_offers, handle_unblock_sender, AcceptOfferReq,
};
use super::{
    capture_local_shared_snapshot, cat_pin, collect_workspace_ids_except, copy_task_images,
    empty_image_folder, find_cat_by_shared_id, find_cat_by_shared_id_mut, find_list_by_shared_id,
    format_share_http_error, format_sync_row_error, list_pin, open_account_key_bundle,
    open_category_grant_for_acc, own_reminders_map, strip_at_and_apply_reminders,
    sync_and_return_board, sync_and_return_board_from, timestamp_ms, LocalSharedSnapshot, ShareCtx,
    ShareSession,
    MAX_CAS_RETRIES, MAX_LISTS_PER_CATEGORY,
};
use crate::http::SupabaseClient;
use crate::{err_json, sync_workspace_row, AccountState, LocalStore};
use noticas_core::crypto::trusted_stamp;
use noticas_core::model::{in_shared_category, Category, Item, List, TrashEntry};
use noticas_core::reminders::now_unix_ms;
use noticas_core::seeded::random_uuid;
use noticas_core::shared_crypto::{decrypt_shared_list, import_list_key};
use noticas_remote::{
    cas_save_shared_category, decrypt_and_read_category_row, CasSaveParams, CasSaveResult,
    CategoryGrantOpen, ShareAction, SharedCategoryRow, SharedListRow,
};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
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
            | "block_sender"
            | "unblock_sender"
            | "blocked_senders"
            | "share_category"
            | "invite_category"
            | "category_members"
            | "remove_category_member"
            | "leave_category"
            | "unshare_category"
            | "delete_shared_category"
            | "delete_category_list"
            | "move_out_category_list"
            | "list_left_out"
            | "move_list_into_category"
            | "category_deleted_lists"
            | "restore_category_list"
            | "purge_category_list"
            | "account_delete_preflight"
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
                | "move_out_category_list"
                | "category_deleted_lists"
                | "restore_category_list"
                | "purge_category_list"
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

    let ctx = ShareCtx {
        dir,
        acc,
        ws_key,
        keys: &keys,
        client,
        token,
        now,
    };
    let session = ctx.session();
    let remote = ctx.remote();

    match parsed {
        ShareAction::Offers => handle_offers(&ctx, store),

        ShareAction::ShareList {
            list_id,
            email,
            role,
        } => handle_share_list(&ctx, store, &list_id, &email, &role),

        ShareAction::InviteList {
            shared_id,
            email,
            role,
        } => handle_invite_list(&ctx, store, &shared_id, &email, &role),

        ShareAction::ListMembers { shared_id } => handle_list_members(&remote, store, &shared_id),

        ShareAction::RemoveListMember {
            shared_id,
            member_id,
        } => handle_remove_list_member(&ctx, store, &shared_id, &member_id),

        ShareAction::LeaveList { shared_id } => handle_leave_list(&session, store, &shared_id, now),

        ShareAction::UnshareList { shared_id } => {
            handle_unshare_or_delete_list(&session, store, &shared_id, false, now)
        }

        ShareAction::DeleteSharedList { shared_id } => {
            handle_unshare_or_delete_list(&session, store, &shared_id, true, now)
        }

        ShareAction::RequestHandover {
            shared_id,
            to_user_id,
        } => handle_request_handover(&ctx, store, &shared_id, &to_user_id),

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
            &ctx,
            store,
            &AcceptOfferReq {
                offer_kind: &offer_kind,
                shared_id: &shared_id,
                category_id: &category_id,
                shared_category_id: &shared_category_id,
                unnamed,
            },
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

        ShareAction::BlockSender { sender_id } => handle_block_sender(client, token, &sender_id),

        ShareAction::UnblockSender { sender_id } => {
            handle_unblock_sender(client, token, &sender_id)
        }

        ShareAction::BlockedSenders => handle_blocked_senders(client, token),

        ShareAction::ShareCategory { category_id, email } => {
            handle_share_category(&ctx, store, &category_id, &email)
        }

        ShareAction::InviteCategory {
            shared_category_id,
            email,
        } => handle_invite_category(&ctx, store, &shared_category_id, &email),

        ShareAction::CategoryMembers { shared_category_id } => {
            handle_category_members(&remote, store, &shared_category_id)
        }

        ShareAction::RemoveCategoryMember {
            shared_category_id,
            member_id,
        } => handle_remove_category_member(&ctx, store, &shared_category_id, &member_id),

        ShareAction::LeaveCategory { shared_category_id } => {
            handle_leave_category(&session, store, &shared_category_id, now)
        }

        ShareAction::UnshareCategory { shared_category_id } => {
            handle_unshare_or_delete_category(&session, store, &shared_category_id, false, now)
        }

        ShareAction::DeleteSharedCategory { shared_category_id } => {
            handle_unshare_or_delete_category(&session, store, &shared_category_id, true, now)
        }

        ShareAction::DeleteCategoryList {
            shared_category_id,
            shared_id,
        } => handle_delete_category_list(&session, store, &shared_category_id, &shared_id),

        ShareAction::MoveOutCategoryList {
            shared_category_id,
            shared_id,
            to_category_id,
            index,
        } => handle_move_out_category_list(
            &session,
            store,
            &shared_category_id,
            &shared_id,
            &to_category_id,
            index,
        ),

        ShareAction::ListLeftOut {
            shared_id,
            shared_category_id,
        } => handle_list_left_out(&remote, store, &shared_id, &shared_category_id),

        ShareAction::MoveListIntoCategory {
            shared_id,
            shared_category_id,
            index,
        } => handle_move_list_into_category(
            &session,
            store,
            &shared_id,
            &shared_category_id,
            index,
            now,
        ),

        ShareAction::CategoryDeletedLists { shared_category_id } => {
            handle_category_deleted_lists(&remote, store, &shared_category_id)
        }

        ShareAction::RestoreCategoryList {
            shared_category_id,
            shared_id,
        } => handle_restore_category_list(&session, store, &shared_category_id, &shared_id),

        ShareAction::PurgeCategoryList {
            shared_category_id,
            shared_id,
        } => handle_purge_category_list(&ctx, store, &shared_category_id, &shared_id),

        ShareAction::AccountDeletePreflight => handle_account_delete_preflight(&remote, store),
    }
}

fn handle_leave_list(
    session: &ShareSession<'_>,
    store: &mut LocalStore,
    sid: &str,
    now: i64,
) -> String {
    let acc = session.acc;
    let client = session.client;
    let token = session.token;
    let Some(list) = find_list_by_shared_id(&store.workspace, sid).cloned() else {
        return err_json("Shared list not found.");
    };
    if in_shared_category(&list) {
        return err_json("Leave the shared category to leave this list.");
    }
    if list_pin(&list).is_some_and(|p| p.owner == acc.id) {
        return err_json(
            "Owners cannot leave a shared list. Stop sharing or transfer ownership instead.",
        );
    }
    // Flush local edits first
    let snap = capture_local_shared_snapshot(&store.workspace);
    let _ = hydrate_and_sync_shared(session, store, &snap, now);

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
    sync_and_return_board(session, store, &[])
}

pub(super) fn handle_unshare_or_delete_list(
    session: &ShareSession<'_>,
    store: &mut LocalStore,
    sid: &str,
    delete_for_everyone: bool,
    now: i64,
) -> String {
    let dir = session.dir;
    let acc = session.acc;
    let ws_key = session.ws_key;
    let client = session.client;
    let token = session.token;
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
    if list_pin(&list).is_none_or(|p| p.owner != acc.id) {
        return err_json("Only the owner can perform this action.");
    }
    // Hydrate latest before taking back / deleting, then re-locate by sharedId so stale indices
    // captured before hydration can never corrupt another list or panic.
    let snap = capture_local_shared_snapshot(&store.workspace);
    let _ = hydrate_and_sync_shared(session, store, &snap, now);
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
    if list_pin(&latest_list).is_none_or(|p| p.owner != acc.id) {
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
        store
            .workspace
            .trash
            .retain(|e| e.shared.as_deref() != Some(sid));
    } else {
        let new_list_id = personal_list.id.clone();
        let cat_id = store.workspace.categories[ci].id.clone();
        store.workspace.categories[ci].lists[li] = personal_list;
        // Preserve the shared list's task trash as personal trash when taking back/unsharing.
        for e in &mut store.workspace.trash {
            if e.shared.as_deref() == Some(sid) {
                e.shared = None;
                e.list_id = Some(new_list_id.clone());
                e.category_id = Some(cat_id.clone());
            }
        }
    }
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
    sync_and_return_board_from(session, store, others, &[])
}

fn handle_leave_category(
    session: &ShareSession<'_>,
    store: &mut LocalStore,
    sc_id: &str,
    now: i64,
) -> String {
    let acc = session.acc;
    let client = session.client;
    let token = session.token;
    let Some(ci) = store
        .workspace
        .categories
        .iter()
        .position(|c| c.shared_category_id.as_deref() == Some(sc_id))
    else {
        return err_json("Shared category not found.");
    };
    if cat_pin(&store.workspace.categories[ci]).is_some_and(|p| p.owner == acc.id) {
        return err_json("Owners cannot leave a shared category. Stop sharing or delete it instead.");
    }
    let snap = capture_local_shared_snapshot(&store.workspace);
    let _ = hydrate_and_sync_shared(session, store, &snap, now);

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
        } else if let Some(target) = store.workspace.categories.iter_mut().find(|c| {
            c.shared_category_id.is_none()
                && c.archived_at.is_none()
                && c.lists.len() < super::MAX_LISTS_PER_CATEGORY
        }) {
            target.lists.push(l.clone());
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
    sync_and_return_board(session, store, &[])
}

pub(super) fn handle_unshare_or_delete_category(
    session: &ShareSession<'_>,
    store: &mut LocalStore,
    sc_id: &str,
    delete_for_everyone: bool,
    now: i64,
) -> String {
    let dir = session.dir;
    let acc = session.acc;
    let ws_key = session.ws_key;
    let client = session.client;
    let token = session.token;
    let Some(ci) = store
        .workspace
        .categories
        .iter()
        .position(|c| c.shared_category_id.as_deref() == Some(sc_id))
    else {
        return err_json("Shared category not found.");
    };
    if cat_pin(&store.workspace.categories[ci]).is_none_or(|p| p.owner != acc.id) {
        return err_json("Only the owner can perform this action.");
    }
    let snap = capture_local_shared_snapshot(&store.workspace);
    let _ = hydrate_and_sync_shared(session, store, &snap, now);

    // Re-locate category by shared_category_id after hydration so stale indices can never be used.
    let Some(ci) = store
        .workspace
        .categories
        .iter()
        .position(|c| c.shared_category_id.as_deref() == Some(sc_id))
    else {
        return err_json("Shared category not found.");
    };
    if cat_pin(&store.workspace.categories[ci]).is_none_or(|p| p.owner != acc.id) {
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
    sync_and_return_board_from(session, store, others, &[])
}

fn handle_delete_category_list(
    session: &ShareSession<'_>,
    store: &mut LocalStore,
    sc_id: &str,
    sid: &str,
) -> String {
    if let Err(e) = session.client.rpc(
        session.token,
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
    sync_and_return_board(session, store, &[])
}

pub(super) fn handle_move_out_category_list(
    session: &ShareSession<'_>,
    store: &mut LocalStore,
    sc_id: &str,
    sid: &str,
    to_category_id: &str,
    index: Option<usize>,
) -> String {
    let dir = session.dir;
    let acc = session.acc;
    let client = session.client;
    let token = session.token;

    let Some(list) = find_cat_by_shared_id(&store.workspace, sc_id)
        .and_then(|c| c.lists.iter().find(|l| l.shared_id.as_deref() == Some(sid)))
        .cloned()
    else {
        return err_json("Shared list not found in this category.");
    };
    if list.unavailable.is_some() {
        return err_json("This list isn’t ready to move yet.");
    }
    let Some(dest_idx) = store
        .workspace
        .categories
        .iter()
        .position(|c| c.id == to_category_id)
    else {
        return err_json("Destination category not found.");
    };
    // Into another shared category the copy starts as this person's own too: the sync below brings it in, as it
    // does any list of theirs (lists.js moveOut).
    if store.workspace.categories[dest_idx]
        .shared_category_id
        .as_deref()
        == Some(sc_id)
    {
        return err_json("This list is already in that category.");
    }
    if store.workspace.categories[dest_idx].lists.len() >= MAX_LISTS_PER_CATEGORY {
        return err_json("That category already has 30 lists.");
    }

    if let Err(e) = copy_task_images(dir, client, token, &list.tasks, sid, &acc.id, true) {
        return err_json(&e);
    }

    let taken = collect_workspace_ids_except(&store.workspace, &list.id, sid);
    let reminders = own_reminders_map(&list.tasks);
    let own_id = random_uuid();
    let own = List {
        id: own_id.clone(),
        name: list.name.clone(),
        tasks: strip_at_and_apply_reminders(&list.tasks, reminders.as_ref(), &taken),
        sort_order: list.sort_order.clone(),
        archived_at: None,
        shared_id: None,
        shared: None,
        unavailable: None,
        reminders: None,
        sharing: None,
        extra: Default::default(),
    };

    let before_ws = store.workspace.clone();
    let before_sl = store.shared_lists.clone();
    let before_pending = store.pending;

    let dest_lists = &mut store.workspace.categories[dest_idx].lists;
    let insert_at = index.unwrap_or(dest_lists.len()).min(dest_lists.len());
    dest_lists.insert(insert_at, own);

    if let Err(e) = client.rpc(
        token,
        "noticas_delete_category_list",
        &json!({ "p_list_id": sid }),
    ) {
        store.workspace = before_ws;
        store.shared_lists = before_sl;
        store.pending = before_pending;
        return err_json(&format_share_http_error(&e));
    }

    if let Some(cat_mut) = find_cat_by_shared_id_mut(&mut store.workspace, sc_id) {
        cat_mut.lists.retain(|l| l.shared_id.as_deref() != Some(sid));
    }
    store.shared_lists.remove(sid);
    store.pending = true;
    sync_and_return_board(session, store, &[("listId", Value::String(own_id))])
}

/// The new ID `id` goes by, the same each time it is asked for.
fn fresh_id(given: &mut HashMap<String, String>, id: &str) -> String {
    given.entry(id.to_string()).or_insert_with(random_uuid).clone()
}

/// A shared list's tasks as this person's own, with their reminders, under new IDs.
fn with_fresh_ids(list: &List, given: &mut HashMap<String, String>) -> Vec<Item> {
    let mut tasks =
        strip_at_and_apply_reminders(&list.tasks, list.reminders.as_ref(), &HashSet::new());
    for t in &mut tasks {
        t.id = fresh_id(given, &t.id);
        t.parent_id = t.parent_id.as_ref().map(|id| fresh_id(given, id));
    }
    tasks
}

/// What changed in a list's tasks between `before` and `after`, applied to `tasks`, the copy made of `before`.
fn carry_changes(tasks: &mut Vec<Item>, before: &[Item], after: &[Item]) {
    tasks.retain(|t| after.iter().any(|a| a.id == t.id) || !before.iter().any(|b| b.id == t.id));
    for (i, item) in after.iter().enumerate() {
        if before.iter().any(|b| b == item) {
            continue;
        }
        match tasks.iter_mut().find(|t| t.id == item.id) {
            Some(slot) => *slot = item.clone(),
            None => tasks.insert(i.min(tasks.len()), item.clone()),
        }
    }
}

/// Moves a list this account owns, and shares on its own, into the shared category `sc_id`, at `index` or at the
/// end (shared-lists/invites.js moveIntoCategory). It goes into the category as a copy first, and only once the
/// server has that is the list itself deleted for everyone on it, so a move that stops in between leaves the list
/// in both places and never in none.
pub(super) fn handle_move_list_into_category(
    session: &ShareSession<'_>,
    store: &mut LocalStore,
    sid: &str,
    sc_id: &str,
    index: Option<usize>,
    now: i64,
) -> String {
    let (dir, acc, client, token) = (session.dir, session.acc, session.client, session.token);
    let owned = |store: &LocalStore| -> Result<List, String> {
        let list = find_list_by_shared_id(&store.workspace, sid).ok_or("Shared list not found.")?;
        if in_shared_category(list) {
            return Err("This list is already in a shared category.".to_string());
        }
        if list_pin(list).is_none_or(|p| p.owner != acc.id) {
            return Err("Only the owner can perform this action.".to_string());
        }
        Ok(list.clone())
    };
    if let Err(e) = owned(store) {
        return err_json(&e);
    }
    let snap = capture_local_shared_snapshot(&store.workspace);
    let _ = hydrate_and_sync_shared(session, store, &snap, now);
    let list = match owned(store) {
        Ok(l) if l.unavailable.is_none() => l,
        Ok(_) => return err_json("This list isn’t ready to move yet."),
        Err(e) => return err_json(&e),
    };
    match find_cat_by_shared_id(&store.workspace, sc_id) {
        None => return err_json("Destination category not found."),
        Some(c) if c.lists.len() >= MAX_LISTS_PER_CATEGORY => {
            return err_json("That category already has 30 lists.")
        }
        Some(_) => {}
    }
    if let Err(e) = copy_task_images(dir, client, token, &list.tasks, sid, &acc.id, true) {
        return err_json(&e);
    }

    // The copy's items get IDs of their own: for a while, or for longer if this stops in between, both lists are on
    // the boards of the people in both, and a board where one ID is two things can't be changed.
    let mut given = HashMap::new();
    let own_id = random_uuid();
    let own = List {
        id: own_id.clone(),
        name: list.name.clone(),
        tasks: with_fresh_ids(&list, &mut given),
        sort_order: list.sort_order.clone(),
        ..Default::default()
    };
    let copied = own.tasks.clone();

    // Placing the copy is taken back by removing it, so nothing else that was synced meanwhile is undone.
    let take_copy_back = |store: &mut LocalStore| {
        for cat in &mut store.workspace.categories {
            cat.lists.retain(|l| l.id != own_id);
        }
        store.pending = true;
    };
    if let Some(cat) = find_cat_by_shared_id_mut(&mut store.workspace, sc_id) {
        let at = index.unwrap_or(cat.lists.len()).min(cat.lists.len());
        cat.lists.insert(at, own);
    }
    store.pending = true;
    let snap = capture_local_shared_snapshot(&store.workspace);
    if let Err(e) = sync_workspace_row(acc, session.ws_key, client, token, store, now) {
        take_copy_back(store);
        // Uploading may have left shared lists without their tasks: they come back from before it.
        let snap = LocalSharedSnapshot {
            categories: capture_local_shared_snapshot(&store.workspace).categories,
            ..snap
        };
        let _ = hydrate_and_sync_shared(session, store, &snap, now);
        let _ = crate::commit_store(dir, store);
        return err_json(&format_sync_row_error(&e));
    }
    // The category takes the copy in as it does any list of this person's own.
    let _ = hydrate_and_sync_shared(session, store, &snap, now);
    let copy_sid = find_cat_by_shared_id(&store.workspace, sc_id)
        .and_then(|c| c.lists.iter().find(|l| l.id == own_id))
        .and_then(|l| l.shared_id.clone());

    // Takes the copy out again, for everyone in the category too when it had reached them.
    let undo = |store: &mut LocalStore, message: &str| {
        if let Some(copy) = &copy_sid {
            let _ = client.rpc(
                token,
                "noticas_delete_category_list",
                &json!({ "p_list_id": copy }),
            );
            store.shared_lists.remove(copy);
        }
        take_copy_back(store);
        let _ = sync_and_return_board(session, store, &[]);
        err_json(message)
    };
    let Some(new_sid) = copy_sid.clone() else {
        return undo(
            store,
            "The list couldn’t be added to the shared category. Check your connection and try again.",
        );
    };
    let latest = match owned(store) {
        Ok(l) if l.unavailable.is_none() => l,
        Ok(_) => return undo(store, "This list isn’t ready to move yet."),
        Err(e) => return undo(store, &e),
    };
    // The list's folder goes with the list, so the category's has every picture before that.
    if let Err(e) = copy_task_images(dir, client, token, &latest.tasks, sid, &new_sid, false) {
        return undo(store, &e);
    }

    if let Err(e) = client.rpc(token, "noticas_delete_shared_list", &json!({ "p_id": sid })) {
        // An answer that was lost may hide a delete that went through, and then the copy is all there is.
        let row = client.rest_get(
            token,
            &format!("/rest/v1/noticas_shared_lists?id=eq.{sid}&select=id"),
        );
        match row
            .ok()
            .and_then(|v| v.as_array().map(|rows| rows.is_empty()))
        {
            Some(true) => {}
            Some(false) => return undo(store, &format_share_http_error(&e)),
            None => {
                let _ = sync_and_return_board(session, store, &[]);
                return err_json(
                    "The list is in the shared category, but couldn’t be removed from where it was. Check your connection, then delete the old one.",
                );
            }
        }
    }
    empty_image_folder(client, token, sid);

    // What someone changed in the list while it was moving goes into it where it is now.
    let after = with_fresh_ids(&latest, &mut given);
    let mut dest_id = None;
    if let Some(cat) = find_cat_by_shared_id_mut(&mut store.workspace, sc_id) {
        dest_id = Some(cat.id.clone());
        if let Some(copy) = cat.lists.iter_mut().find(|l| l.id == own_id) {
            if after != copied {
                carry_changes(&mut copy.tasks, &copied, &after);
            }
        }
    }
    for cat in &mut store.workspace.categories {
        cat.lists.retain(|l| l.shared_id.as_deref() != Some(sid));
    }
    // What was deleted inside the list can still be restored, into the list where it is now.
    for e in &mut store.workspace.trash {
        if e.shared.as_deref() == Some(sid) {
            e.shared = None;
            e.list_id = Some(own_id.clone());
            e.category_id = dest_id.clone();
            if let Some(entity) = e.entity.as_object_mut() {
                for field in ["id", "parentId"] {
                    if let Some(Value::String(id)) = entity.get_mut(field) {
                        *id = fresh_id(&mut given, id);
                    }
                }
            }
            for child in e.children.iter_mut().flatten() {
                child.id = fresh_id(&mut given, &child.id);
                child.parent_id = child.parent_id.as_ref().map(|id| fresh_id(&mut given, id));
            }
        }
    }
    store.shared_lists.remove(sid);
    store.pending = true;
    sync_and_return_board(session, store, &[("listId", Value::String(own_id.clone()))])
}

fn handle_category_deleted_lists(
    ctx: &super::RemoteCtx<'_>,
    store: &LocalStore,
    sc_id: &str,
) -> String {
    let client = ctx.client;
    let token = ctx.token;
    let Some(cat) = find_cat_by_shared_id(&store.workspace, sc_id) else {
        return err_json("Shared category not found.");
    };
    let Some(pin) = cat_pin(cat) else {
        return err_json("Missing shared category metadata.");
    };

    let crow = match client
        .rest_get(
            token,
            &format!(
                "/rest/v1/noticas_shared_categories?id=eq.{sc_id}&select=id,owner_id,epoch,revision,ciphertext,rotation_due_at"
            ),
        )
        .map_err(|e| format_share_http_error(&e))
        .and_then(|v| {
            SharedCategoryRow::vec_from_value(v)
                .and_then(|mut rows| rows.pop())
                .ok_or_else(|| "Shared category not found.".to_string())
        }) {
        Ok(r) => r,
        Err(e) => return err_json(&e),
    };
    let epoch = crow.epoch.unwrap_or(pin.epoch);
    let floor = pin.epoch;
    let Some((ckey, _)) = open_category_grant_for_acc(
        ctx,
        &CategoryGrantOpen {
            category_id: sc_id,
            owner_id: &pin.owner,
            signing_key: &pin.signing_key,
            floor,
            fallback_epoch: epoch,
        },
    ) else {
        return err_json("Could not open shared category key.");
    };
    let Some(dec_cat) = decrypt_and_read_category_row(&ckey, sc_id, &crow, epoch, floor) else {
        return err_json("Could not read shared category.");
    };

    let deleted_rows = match client.rest_get(
        token,
        &format!(
            "/rest/v1/noticas_shared_lists?category_id=eq.{sc_id}&deleted_at=not.is.null&select=id,epoch,revision,ciphertext,deleted_at"
        ),
    ) {
        Ok(v) => SharedListRow::vec_from_value(v).unwrap_or_default(),
        Err(e) => return err_json(&format_share_http_error(&e)),
    };
    let row_by_id: HashMap<String, SharedListRow> = deleted_rows
        .into_iter()
        .filter_map(|r| Some((r.id.clone()?, r)))
        .collect();

    let mut found: Vec<Value> = Vec::new();
    if let Some(entries) = dec_cat.content.get("deleted").and_then(|v| v.as_array()) {
        for entry in entries {
            let Some(lid) = entry.get("id").and_then(|v| v.as_str()) else {
                continue;
            };
            let Some(row) = row_by_id.get(lid) else {
                continue;
            };
            let mut name = "List".to_string();
            let key_str = entry
                .get("key")
                .and_then(|v| v.as_str())
                .or_else(|| {
                    dec_cat
                        .content
                        .get("lists")
                        .and_then(|v| v.as_array())
                        .and_then(|arr| {
                            arr.iter()
                                .find(|e| e.get("id").and_then(|v| v.as_str()) == Some(lid))
                        })
                        .and_then(|e| e.get("key").and_then(|v| v.as_str()))
                });
            if let (Some(ks), Some(rev), Some(ct)) =
                (key_str, row.revision.as_deref(), row.ciphertext.as_deref())
            {
                if let Some(lkey) = import_list_key(ks) {
                    let row_epoch = row.epoch.unwrap_or(1);
                    if let Ok((plain, _)) =
                        decrypt_shared_list(&lkey, lid, rev, row_epoch, ct, row_epoch)
                    {
                        if let Some(n) = plain
                            .get("list")
                            .and_then(|l| l.get("name"))
                            .and_then(|v| v.as_str())
                        {
                            name = n.chars().take(100).collect();
                        }
                    }
                }
            }
            let deleted_ms = row
                .deleted_at
                .as_deref()
                .and_then(timestamp_ms)
                .or_else(|| entry.get("at").and_then(|v| v.as_i64()))
                .unwrap_or(0);
            found.push(json!({
                "id": lid,
                "name": name,
                "deleted": deleted_ms,
            }));
        }
    }

    json!({
        "ok": true,
        "isOwner": pin.owner == ctx.acc.id,
        "lists": found,
    })
    .to_string()
}

fn handle_restore_category_list(
    session: &ShareSession<'_>,
    store: &mut LocalStore,
    _sc_id: &str,
    sid: &str,
) -> String {
    if let Err(e) = session.client.rpc(
        session.token,
        "noticas_restore_category_list",
        &json!({ "p_list_id": sid }),
    ) {
        return err_json(&format_share_http_error(&e));
    }
    sync_and_return_board(session, store, &[])
}

fn handle_purge_category_list(
    ctx: &ShareCtx<'_>,
    store: &LocalStore,
    sc_id: &str,
    sid: &str,
) -> String {
    let client = ctx.client;
    let token = ctx.token;
    let Some(cat) = find_cat_by_shared_id(&store.workspace, sc_id) else {
        return err_json("Shared category not found.");
    };
    let Some(pin) = cat_pin(cat) else {
        return err_json("Missing shared category metadata.");
    };
    if pin.owner != ctx.acc.id {
        return err_json("Only the owner can delete a list forever.");
    }

    if let Err(e) = client.rpc(
        token,
        "noticas_purge_category_list",
        &json!({ "p_list_id": sid }),
    ) {
        return err_json(&format_share_http_error(&e));
    }
    empty_image_folder(client, token, sid);

    // Best-effort remove the purged ID from the category's encrypted `deleted` array.
    let remote = ctx.remote();
    for _ in 0..MAX_CAS_RETRIES {
        let Ok(v) = client.rest_get(
            token,
            &format!(
                "/rest/v1/noticas_shared_categories?id=eq.{sc_id}&select=id,owner_id,epoch,revision,ciphertext,rotation_due_at"
            ),
        ) else {
            break;
        };
        let Some(crow) = SharedCategoryRow::vec_from_value(v).and_then(|mut r| r.pop()) else {
            break;
        };
        let epoch = crow.epoch.unwrap_or(pin.epoch);
        let floor = pin.epoch;
        let Some((ckey, _)) = open_category_grant_for_acc(
            &remote,
            &CategoryGrantOpen {
                category_id: sc_id,
                owner_id: &pin.owner,
                signing_key: &pin.signing_key,
                floor,
                fallback_epoch: epoch,
            },
        ) else {
            break;
        };
        let Some(dec_cat) = decrypt_and_read_category_row(&ckey, sc_id, &crow, epoch, floor) else {
            break;
        };
        let mut next = dec_cat.content.clone();
        if let Some(arr) = next.get_mut("deleted").and_then(|v| v.as_array_mut()) {
            let before_len = arr.len();
            arr.retain(|e| e.get("id").and_then(|v| v.as_str()) != Some(sid));
            if arr.len() == before_len {
                break;
            }
        } else {
            break;
        }
        let nrev = random_uuid();
        let ngen = dec_cat.generation + 1;
        let Ok(cas) = cas_save_shared_category(
            client,
            token,
            &CasSaveParams {
                id: sc_id,
                expected_revision: &dec_cat.revision,
                new_revision: &nrev,
                save_epoch: epoch,
                next_generation: ngen,
                save_key: &ckey,
                content: &next,
            },
        ) else {
            break;
        };
        if matches!(cas, Ok(CasSaveResult::Saved)) {
            break;
        }
    }

    json!({ "ok": true }).to_string()
}

fn handle_account_delete_preflight(ctx: &super::RemoteCtx<'_>, store: &LocalStore) -> String {
    let client = ctx.client;
    let token = ctx.token;
    let me = &ctx.acc.id;
    let now = ctx.now;

    let owned_ids: Vec<String> = match client.rest_get(
        token,
        &format!("/rest/v1/noticas_shared_lists?owner_id=eq.{me}&category_id=is.null&select=id"),
    ) {
        Ok(Value::Array(rows)) => rows
            .into_iter()
            .filter_map(|r| r.get("id").and_then(|v| v.as_str()).map(|s| s.to_string()))
            .collect(),
        Err(e) => return err_json(&format_share_http_error(&e)),
        _ => Vec::new(),
    };

    let mut accepted_handovers: Vec<Value> = Vec::new();
    if let Ok(Value::Array(reqs)) = client.rest_get(
        token,
        &format!(
            "/rest/v1/noticas_list_handover_requests?from_owner=eq.{me}&accepted_at=not.is.null&declined_at=is.null&select=list_id,to_user,expires_at,accepted_at"
        ),
    ) {
        for r in reqs {
            if r.get("expires_at")
                .and_then(|v| v.as_str())
                .and_then(timestamp_ms)
                .is_some_and(|exp| exp <= now)
            {
                continue;
            }
            let sid = r.get("list_id").and_then(|v| v.as_str()).unwrap_or("");
            let to_uid = r.get("to_user").and_then(|v| v.as_str()).unwrap_or("");
            let list = find_list_by_shared_id(&store.workspace, sid);
            let list_name = list.map(|l| l.name.as_str()).unwrap_or("List");
            let to_email = list
                .and_then(list_pin)
                .and_then(|p| p.members)
                .and_then(|arr| {
                    arr.into_iter().find_map(|m| {
                        (m.get("id").and_then(|v| v.as_str()) == Some(to_uid))
                            .then(|| m.get("email").and_then(|v| v.as_str()).map(|s| s.to_string()))
                            .flatten()
                    })
                })
                .unwrap_or_default();
            accepted_handovers.push(json!({
                "sharedId": sid,
                "listName": list_name,
                "toUser": to_uid,
                "toEmail": to_email,
            }));
        }
    }

    json!({
        "ok": true,
        "ownedIds": owned_ids,
        "acceptedHandovers": accepted_handovers,
    })
    .to_string()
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

    #[test]
    fn parse_share_action_handles_shared_category_ops_and_preflight() {
        assert_eq!(
            parse_share_action(&json!({
                "type": "move_out_category_list",
                "sharedCategoryId": "sc-1",
                "sharedId": "sl-1",
                "toCategoryId": "cat-2",
                "index": 1
            }))
            .unwrap(),
            ShareAction::MoveOutCategoryList {
                shared_category_id: "sc-1".to_string(),
                shared_id: "sl-1".to_string(),
                to_category_id: "cat-2".to_string(),
                index: Some(1),
            }
        );
        assert_eq!(
            parse_share_action(&json!({
                "type": "category_deleted_lists",
                "sharedCategoryId": "sc-1"
            }))
            .unwrap(),
            ShareAction::CategoryDeletedLists {
                shared_category_id: "sc-1".to_string(),
            }
        );
        assert_eq!(
            parse_share_action(&json!({
                "type": "restore_category_list",
                "sharedCategoryId": "sc-1",
                "sharedId": "sl-1"
            }))
            .unwrap(),
            ShareAction::RestoreCategoryList {
                shared_category_id: "sc-1".to_string(),
                shared_id: "sl-1".to_string(),
            }
        );
        assert_eq!(
            parse_share_action(&json!({
                "type": "purge_category_list",
                "sharedCategoryId": "sc-1",
                "sharedId": "sl-1"
            }))
            .unwrap(),
            ShareAction::PurgeCategoryList {
                shared_category_id: "sc-1".to_string(),
                shared_id: "sl-1".to_string(),
            }
        );
        assert_eq!(
            parse_share_action(&json!({ "type": "account_delete_preflight" })).unwrap(),
            ShareAction::AccountDeletePreflight
        );
    }
}
