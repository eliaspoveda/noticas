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
    copy_task_images_typed, empty_image_folder, open_account_key_bundle,
    open_category_grant_for_acc, sync_and_return_board, sync_and_return_board_from,
    sync_workspace_now, try_open_category_grant_for_acc, RemoteCtx, ShareCtx, ShareSession,
};
use crate::{AccountState, LocalStore};
use noticas_core::crypto::trusted_stamp;
use noticas_core::model::{in_shared_category, Category, Item, List, TrashEntry, Workspace};
use noticas_core::reminders::now_unix_ms;
use noticas_core::seeded::random_uuid;
use noticas_core::shared_crypto::{decrypt_shared_list, import_list_key};
use noticas_remote::shared_board::{
    capture_local_shared_snapshot, cat_pin, collect_workspace_ids_except, find_cat_by_shared_id,
    find_cat_by_shared_id_mut, find_list_by_shared_id, list_pin, own_reminders_map,
    strip_at_and_apply_reminders, LocalSharedSnapshot, MAX_LISTS_PER_CATEGORY,
};
use noticas_remote::{
    cas_save_shared_category, decrypt_and_read_category_row, timestamp_ms, CasSaveParams,
    CasSaveResult, CategoryGrantOpen, RemoteError, ShareAction, SharedCategoryRow, SharedListRow,
    SupabaseClient, MAX_CAS_RETRIES,
};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::Path;

struct StoreRollback {
    workspace: Workspace,
    pending: bool,
    shared_lists: HashMap<String, Value>,
    shared_categories: HashMap<String, Value>,
}

impl StoreRollback {
    fn capture(store: &LocalStore) -> Self {
        Self {
            workspace: store.workspace.clone(),
            pending: store.pending,
            shared_lists: store.shared_lists.clone(),
            shared_categories: store.shared_categories.clone(),
        }
    }

    fn restore(self, store: &mut LocalStore) {
        store.workspace = self.workspace;
        store.pending = self.pending;
        store.shared_lists = self.shared_lists;
        store.shared_categories = self.shared_categories;
    }
}

pub fn parse_share_action(action: &Value) -> Result<ShareAction, String> {
    if !action.is_object() {
        return Err("Invalid sharing action: expected JSON object.".to_string());
    }
    let kind = action.get("type").and_then(|v| v.as_str()).unwrap_or("");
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
    serde_json::from_value::<ShareAction>(cleaned).map_err(|e| {
        let msg = e.to_string();
        if msg.starts_with("unknown variant") || msg.contains("missing field `type`") {
            format!("Unknown sharing action: {kind}")
        } else {
            format!("Invalid sharing action '{kind}': {msg}")
        }
    })
}

#[cfg(test)]
pub fn execute_share_action(
    dir: &Path,
    acc: &AccountState,
    ws_key: &[u8; 32],
    client: &SupabaseClient,
    token: &str,
    store: &mut LocalStore,
    action: &Value,
) -> String {
    match execute_share_action_typed(dir, acc, ws_key, client, token, store, action) {
        Ok(val) => val.to_string(),
        Err(err) => crate::store::err_json(&err.user_share_message()),
    }
}

pub(crate) fn execute_share_action_typed(
    dir: &Path,
    acc: &AccountState,
    ws_key: &[u8; 32],
    client: &SupabaseClient,
    token: &str,
    store: &mut LocalStore,
    action: &Value,
) -> Result<Value, RemoteError> {
    let keys = open_account_key_bundle(acc, ws_key).map_err(RemoteError::Core)?;
    let now = trusted_stamp(now_unix_ms());
    let parsed = parse_share_action(action).map_err(RemoteError::protocol_msg)?;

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
        } => move_out_category_list(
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
) -> Result<Value, RemoteError> {
    let acc_id = &session.acc.id;
    let client = session.client;
    let token = session.token;
    let Some(list) = find_list_by_shared_id(&store.workspace, sid).cloned() else {
        return Err(RemoteError::protocol_msg("Shared list not found."));
    };
    if in_shared_category(&list) {
        return Err(RemoteError::protocol_msg(
            "Leave the shared category to leave this list.",
        ));
    }
    if list_pin(&list).is_some_and(|p| p.owner == *acc_id) {
        return Err(RemoteError::protocol_msg(
            "Owners cannot leave a shared list. Stop sharing or transfer ownership instead.",
        ));
    }
    let snap = capture_local_shared_snapshot(&store.workspace);
    let _ = hydrate_and_sync_shared(session, store, &snap, now);

    client
        .rpc(token, "noticas_leave_list", &json!({ "p_list_id": sid }))
        .map_err(|e| RemoteError::from_http(&e))?;
    for cat in &mut store.workspace.categories {
        cat.lists.retain(|l| l.shared_id.as_deref() != Some(sid));
    }
    store
        .workspace
        .trash
        .retain(|e| e.shared.as_deref() != Some(sid));
    store.shared_lists.remove(sid);
    store.pending = true;
    Ok(sync_and_return_board(session, store, &[]))
}

pub(super) fn handle_unshare_or_delete_list(
    session: &ShareSession<'_>,
    store: &mut LocalStore,
    sid: &str,
    delete_for_everyone: bool,
    now: i64,
) -> Result<Value, RemoteError> {
    let acc_id = &session.acc.id;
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
        return Err(RemoteError::protocol_msg("Shared list not found."));
    };
    let list = store.workspace.categories[ci].lists[li].clone();
    if in_shared_category(&list) {
        return Err(RemoteError::protocol_msg(
            "Manage sharing from the shared category.",
        ));
    }
    if list_pin(&list).is_none_or(|p| p.owner != *acc_id) {
        return Err(RemoteError::protocol_msg(
            "Only the owner can perform this action.",
        ));
    }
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
        return Err(RemoteError::protocol_msg("Shared list not found."));
    };
    let latest_list = store.workspace.categories[ci].lists[li].clone();
    if in_shared_category(&latest_list) {
        return Err(RemoteError::protocol_msg(
            "Manage sharing from the shared category.",
        ));
    }
    if list_pin(&latest_list).is_none_or(|p| p.owner != *acc_id) {
        return Err(RemoteError::protocol_msg(
            "Only the owner can perform this action.",
        ));
    }

    copy_task_images_typed(
        session.dir,
        client,
        token,
        &latest_list.tasks,
        sid,
        acc_id,
        delete_for_everyone,
    )?;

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

    let before = StoreRollback::capture(store);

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

    let others = capture_local_shared_snapshot(&store.workspace);
    if let Err(e) = sync_workspace_now(session.acc, session.ws_key, client, token, store, now) {
        before.restore(store);
        return Err(e);
    }
    if let Err(e) = client.rpc(token, "noticas_delete_shared_list", &json!({ "p_id": sid })) {
        before.restore(store);
        store.pending = true;
        return Err(RemoteError::from_http(&e));
    }
    empty_image_folder(client, token, sid);
    Ok(sync_and_return_board_from(session, store, others, &[]))
}

fn handle_leave_category(
    session: &ShareSession<'_>,
    store: &mut LocalStore,
    sc_id: &str,
    now: i64,
) -> Result<Value, RemoteError> {
    let acc_id = &session.acc.id;
    let client = session.client;
    let token = session.token;
    let Some(ci) = store
        .workspace
        .categories
        .iter()
        .position(|c| c.shared_category_id.as_deref() == Some(sc_id))
    else {
        return Err(RemoteError::protocol_msg("Shared category not found."));
    };
    if cat_pin(&store.workspace.categories[ci]).is_some_and(|p| p.owner == *acc_id) {
        return Err(RemoteError::protocol_msg(
            "Owners cannot leave a shared category. Stop sharing or delete it instead.",
        ));
    }
    let snap = capture_local_shared_snapshot(&store.workspace);
    let _ = hydrate_and_sync_shared(session, store, &snap, now);

    client
        .rpc(
            token,
            "noticas_leave_category",
            &json!({ "p_category_id": sc_id }),
        )
        .map_err(|e| RemoteError::from_http(&e))?;
    let removed = store.workspace.categories.remove(ci);
    for l in &removed.lists {
        if let Some(ref sid) = l.shared_id {
            store.shared_lists.remove(sid);
        } else if let Some(target) = store.workspace.categories.iter_mut().find(|c| {
            c.shared_category_id.is_none()
                && c.archived_at.is_none()
                && c.lists.len() < MAX_LISTS_PER_CATEGORY
        }) {
            target.lists.push(l.clone());
        }
    }
    store.shared_categories.remove(sc_id);
    if store.workspace.selected_id.as_deref() == Some(removed.id.as_str()) {
        let next_sel = store
            .workspace
            .categories
            .get(ci)
            .or_else(|| store.workspace.categories.last())
            .map(|c| c.id.clone());
        store.workspace.selected_id = next_sel;
    }
    store.pending = true;
    Ok(sync_and_return_board(session, store, &[]))
}

pub(super) fn handle_unshare_or_delete_category(
    session: &ShareSession<'_>,
    store: &mut LocalStore,
    sc_id: &str,
    delete_for_everyone: bool,
    now: i64,
) -> Result<Value, RemoteError> {
    let acc_id = &session.acc.id;
    let client = session.client;
    let token = session.token;
    let Some(ci) = store
        .workspace
        .categories
        .iter()
        .position(|c| c.shared_category_id.as_deref() == Some(sc_id))
    else {
        return Err(RemoteError::protocol_msg("Shared category not found."));
    };
    if cat_pin(&store.workspace.categories[ci]).is_none_or(|p| p.owner != *acc_id) {
        return Err(RemoteError::protocol_msg(
            "Only the owner can perform this action.",
        ));
    }
    let snap = capture_local_shared_snapshot(&store.workspace);
    let _ = hydrate_and_sync_shared(session, store, &snap, now);

    let Some(ci) = store
        .workspace
        .categories
        .iter()
        .position(|c| c.shared_category_id.as_deref() == Some(sc_id))
    else {
        return Err(RemoteError::protocol_msg("Shared category not found."));
    };
    if cat_pin(&store.workspace.categories[ci]).is_none_or(|p| p.owner != *acc_id) {
        return Err(RemoteError::protocol_msg(
            "Only the owner can perform this action.",
        ));
    }

    let cat = store.workspace.categories[ci].clone();
    for l in &cat.lists {
        if let Some(ref sid) = l.shared_id {
            copy_task_images_typed(
                session.dir,
                client,
                token,
                &l.tasks,
                sid,
                acc_id,
                delete_for_everyone,
            )?;
        }
    }

    let before = StoreRollback::capture(store);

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
            let next_sel = store
                .workspace
                .categories
                .get(ci)
                .or_else(|| store.workspace.categories.last())
                .map(|c| c.id.clone());
            store.workspace.selected_id = next_sel;
        }
    } else {
        store.workspace.categories[ci] = personal_cat;
    }
    store.shared_categories.remove(sc_id);
    store.pending = true;

    let others = capture_local_shared_snapshot(&store.workspace);
    if let Err(e) = sync_workspace_now(session.acc, session.ws_key, client, token, store, now) {
        before.restore(store);
        return Err(e);
    }
    if let Err(e) = client.rpc(
        token,
        "noticas_delete_shared_category",
        &json!({ "p_id": sc_id }),
    ) {
        before.restore(store);
        store.pending = true;
        return Err(RemoteError::from_http(&e));
    }
    for sid in &sids_to_empty {
        empty_image_folder(client, token, sid);
    }
    Ok(sync_and_return_board_from(session, store, others, &[]))
}

fn handle_delete_category_list(
    session: &ShareSession<'_>,
    store: &mut LocalStore,
    sc_id: &str,
    sid: &str,
) -> Result<Value, RemoteError> {
    session
        .client
        .rpc(
            session.token,
            "noticas_delete_category_list",
            &json!({ "p_list_id": sid }),
        )
        .map_err(|e| RemoteError::from_http(&e))?;
    if let Some(cat_mut) = find_cat_by_shared_id_mut(&mut store.workspace, sc_id) {
        cat_mut.lists.retain(|l| l.shared_id.as_deref() != Some(sid));
    }
    store.shared_lists.remove(sid);
    store.pending = true;
    Ok(sync_and_return_board(session, store, &[]))
}

#[cfg(test)]
pub(super) fn handle_move_out_category_list(
    session: &ShareSession<'_>,
    store: &mut LocalStore,
    sc_id: &str,
    sid: &str,
    to_category_id: &str,
    index: Option<usize>,
) -> String {
    match move_out_category_list(session, store, sc_id, sid, to_category_id, index) {
        Ok(v) => v.to_string(),
        Err(e) => crate::store::err_json(&e.user_share_message()),
    }
}

fn move_out_category_list(
    session: &ShareSession<'_>,
    store: &mut LocalStore,
    sc_id: &str,
    sid: &str,
    to_category_id: &str,
    index: Option<usize>,
) -> Result<Value, RemoteError> {
    let acc_id = &session.acc.id;
    let client = session.client;
    let token = session.token;

    let Some(list) = find_cat_by_shared_id(&store.workspace, sc_id)
        .and_then(|c| c.lists.iter().find(|l| l.shared_id.as_deref() == Some(sid)))
        .cloned()
    else {
        return Err(RemoteError::protocol_msg(
            "Shared list not found in this category.",
        ));
    };
    if list.unavailable.is_some() {
        return Err(RemoteError::protocol_msg(
            "This list isn’t ready to move yet.",
        ));
    }
    let Some(dest_idx) = store
        .workspace
        .categories
        .iter()
        .position(|c| c.id == to_category_id)
    else {
        return Err(RemoteError::protocol_msg(
            "Destination category not found.",
        ));
    };
    if store.workspace.categories[dest_idx]
        .shared_category_id
        .as_deref()
        == Some(sc_id)
    {
        return Err(RemoteError::protocol_msg(
            "This list is already in that category.",
        ));
    }
    if store.workspace.categories[dest_idx].lists.len() >= MAX_LISTS_PER_CATEGORY {
        return Err(RemoteError::protocol_msg(
            "That category already has 30 lists.",
        ));
    }

    copy_task_images_typed(session.dir, client, token, &list.tasks, sid, acc_id, true)?;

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

    let before = StoreRollback::capture(store);

    {
        let dest_lists = &mut store.workspace.categories[dest_idx].lists;
        let insert_at = index.unwrap_or(dest_lists.len()).min(dest_lists.len());
        dest_lists.insert(insert_at, own);
    }

    if let Err(e) = client.rpc(
        token,
        "noticas_delete_category_list",
        &json!({ "p_list_id": sid }),
    ) {
        before.restore(store);
        return Err(RemoteError::from_http(&e));
    }

    if let Some(cat_mut) = find_cat_by_shared_id_mut(&mut store.workspace, sc_id) {
        cat_mut.lists.retain(|l| l.shared_id.as_deref() != Some(sid));
    }
    store.shared_lists.remove(sid);
    store.pending = true;
    Ok(sync_and_return_board(
        session,
        store,
        &[("listId", Value::String(own_id))],
    ))
}

fn fresh_id(given: &mut HashMap<String, String>, id: &str) -> String {
    given.entry(id.to_string()).or_insert_with(random_uuid).clone()
}

fn with_fresh_ids(list: &List, given: &mut HashMap<String, String>) -> Vec<Item> {
    let mut tasks =
        strip_at_and_apply_reminders(&list.tasks, list.reminders.as_ref(), &HashSet::new());
    for t in &mut tasks {
        t.id = fresh_id(given, &t.id);
        t.parent_id = t.parent_id.as_ref().map(|id| fresh_id(given, id));
    }
    tasks
}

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

fn handle_move_list_into_category(
    session: &ShareSession<'_>,
    store: &mut LocalStore,
    sid: &str,
    sc_id: &str,
    index: Option<usize>,
    now: i64,
) -> Result<Value, RemoteError> {
    let (acc_id, client, token) = (&session.acc.id, session.client, session.token);
    let owned = |store: &LocalStore| -> Result<List, RemoteError> {
        let list = find_list_by_shared_id(&store.workspace, sid)
            .ok_or_else(|| RemoteError::protocol_msg("Shared list not found."))?;
        if in_shared_category(list) {
            return Err(RemoteError::protocol_msg(
                "This list is already in a shared category.",
            ));
        }
        if list_pin(list).is_none_or(|p| p.owner != *acc_id) {
            return Err(RemoteError::protocol_msg(
                "Only the owner can perform this action.",
            ));
        }
        Ok(list.clone())
    };
    owned(store)?;
    let snap = capture_local_shared_snapshot(&store.workspace);
    let _ = hydrate_and_sync_shared(session, store, &snap, now);
    let list = match owned(store) {
        Ok(l) if l.unavailable.is_none() => l,
        Ok(_) => {
            return Err(RemoteError::protocol_msg(
                "This list isn’t ready to move yet.",
            ))
        }
        Err(e) => return Err(e),
    };
    match find_cat_by_shared_id(&store.workspace, sc_id) {
        None => {
            return Err(RemoteError::protocol_msg(
                "Destination category not found.",
            ))
        }
        Some(c) if c.lists.len() >= MAX_LISTS_PER_CATEGORY => {
            return Err(RemoteError::protocol_msg(
                "That category already has 30 lists.",
            ))
        }
        Some(_) => {}
    }
    copy_task_images_typed(session.dir, client, token, &list.tasks, sid, acc_id, true)?;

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
    if let Err(e) = sync_workspace_now(session.acc, session.ws_key, client, token, store, now) {
        take_copy_back(store);
        let snap = LocalSharedSnapshot {
            categories: capture_local_shared_snapshot(&store.workspace).categories,
            ..snap
        };
        let _ = hydrate_and_sync_shared(session, store, &snap, now);
        let _ = crate::commit_store(session.dir, store);
        return Err(e);
    }

    let _ = hydrate_and_sync_shared(session, store, &snap, now);
    let copy_sid = find_cat_by_shared_id(&store.workspace, sc_id)
        .and_then(|c| c.lists.iter().find(|l| l.id == own_id))
        .and_then(|l| l.shared_id.clone());

    let undo = |store: &mut LocalStore, err: RemoteError| -> Result<Value, RemoteError> {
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
        Err(err)
    };

    let Some(new_sid) = copy_sid.clone() else {
        return undo(
            store,
            RemoteError::protocol_msg(
                "The list couldn’t be added to the shared category. Check your connection and try again.",
            ),
        );
    };
    let latest = match owned(store) {
        Ok(l) if l.unavailable.is_none() => l,
        Ok(_) => {
            return undo(
                store,
                RemoteError::protocol_msg("This list isn’t ready to move yet."),
            )
        }
        Err(e) => return undo(store, e),
    };
    if let Err(e) =
        copy_task_images_typed(session.dir, client, token, &latest.tasks, sid, &new_sid, false)
    {
        return undo(store, e);
    }

    if let Err(e) = client.rpc(token, "noticas_delete_shared_list", &json!({ "p_id": sid })) {
        let row = client.rest_get(
            token,
            &format!("/rest/v1/noticas_shared_lists?id=eq.{sid}&select=id"),
        );
        match row
            .ok()
            .and_then(|v| v.as_array().map(|rows| rows.is_empty()))
        {
            Some(true) => {}
            Some(false) => return undo(store, RemoteError::from_http(&e)),
            None => {
                let _ = sync_and_return_board(session, store, &[]);
                return Err(RemoteError::protocol_msg(
                    "The list is in the shared category, but couldn’t be removed from where it was. Check your connection, then delete the old one.",
                ));
            }
        }
    }
    empty_image_folder(client, token, sid);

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
    Ok(sync_and_return_board(
        session,
        store,
        &[("listId", Value::String(own_id))],
    ))
}

fn handle_category_deleted_lists(
    ctx: &RemoteCtx<'_>,
    store: &LocalStore,
    sc_id: &str,
) -> Result<Value, RemoteError> {
    let client = ctx.client;
    let token = ctx.token;
    let Some(cat) = find_cat_by_shared_id(&store.workspace, sc_id) else {
        return Err(RemoteError::protocol_msg("Shared category not found."));
    };
    let Some(pin) = cat_pin(cat) else {
        return Err(RemoteError::protocol_msg(
            "Missing shared category metadata.",
        ));
    };

    let crow = client
        .rest_get(
            token,
            &format!(
                "/rest/v1/noticas_shared_categories?id=eq.{sc_id}&select=id,owner_id,epoch,revision,generation,ciphertext,rotation_due"
            ),
        )
        .map_err(|e| RemoteError::from_http(&e))
        .and_then(|v| {
            SharedCategoryRow::vec_from_value(v)
                .and_then(|mut rows| rows.pop())
                .ok_or_else(|| RemoteError::protocol_msg("Shared category not found."))
        })?;
    let epoch = crow.epoch.unwrap_or(pin.epoch);
    let floor = pin.epoch;
    let Some((ckey, _)) = try_open_category_grant_for_acc(
        ctx,
        &CategoryGrantOpen {
            category_id: sc_id,
            owner_id: &pin.owner,
            signing_key: &pin.signing_key,
            floor,
            fallback_epoch: epoch,
        },
    )?
    else {
        return Err(RemoteError::protocol_msg(
            "Could not open shared category key.",
        ));
    };
    let Some(dec_cat) = decrypt_and_read_category_row(&ckey, sc_id, &crow, epoch, floor) else {
        return Err(RemoteError::protocol_msg(
            "Could not read shared category.",
        ));
    };

    let deleted_rows = client
        .get_deleted_category_lists(token, sc_id)
        .map_err(|e| RemoteError::from_http(&e))?;
    let row_by_id: HashMap<String, SharedListRow> = deleted_rows
        .into_iter()
        .filter_map(|r| Some((r.id.clone()?, r)))
        .collect();

    let mut found: Vec<Value> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    fn key_for_entry<'a>(entry: &'a Value, row_epoch_str: &str) -> Option<&'a str> {
        entry
            .get("keys")
            .and_then(|k| k.get(row_epoch_str))
            .and_then(|v| v.as_str())
            .or_else(|| entry.get("key").and_then(|v| v.as_str()))
    }
    let entries_iter = dec_cat
        .content
        .get("deleted")
        .and_then(|v| v.as_array())
        .into_iter()
        .flatten()
        .chain(
            dec_cat
                .content
                .get("lists")
                .and_then(|v| v.as_array())
                .into_iter()
                .flatten(),
        );
    for entry in entries_iter {
        let Some(lid) = entry.get("id").and_then(|v| v.as_str()) else {
            continue;
        };
        if !seen.insert(lid.to_string()) {
            continue;
        }
        let Some(row) = row_by_id.get(lid) else {
            continue;
        };
        let mut name = "List".to_string();
        let row_epoch = row.epoch.unwrap_or(1);
        let row_epoch_str = row_epoch.to_string();
        let key_str = key_for_entry(entry, &row_epoch_str).or_else(|| {
            dec_cat
                .content
                .get("lists")
                .and_then(|v| v.as_array())
                .and_then(|arr| {
                    arr.iter()
                        .find(|e| e.get("id").and_then(|v| v.as_str()) == Some(lid))
                })
                .and_then(|e| key_for_entry(e, &row_epoch_str))
        });
        if let (Some(ks), Some(rev), Some(ct)) =
            (key_str, row.revision.as_deref(), row.ciphertext.as_deref())
        {
            if let Some(lkey) = import_list_key(ks) {
                if let Ok((plain, _)) =
                    decrypt_shared_list(&lkey, lid, rev, row_epoch, ct, row_epoch)
                {
                    let parsed_name = plain
                        .get("name")
                        .and_then(|v| v.as_str())
                        .or_else(|| {
                            plain
                                .get("list")
                                .and_then(|l| l.get("name"))
                                .and_then(|v| v.as_str())
                        });
                    if let Some(n) = parsed_name.filter(|s| !s.trim().is_empty()) {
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

    Ok(json!({
        "ok": true,
        "isOwner": pin.owner == ctx.acc.id,
        "lists": found,
    }))
}

fn handle_restore_category_list(
    session: &ShareSession<'_>,
    store: &mut LocalStore,
    _sc_id: &str,
    sid: &str,
) -> Result<Value, RemoteError> {
    session
        .client
        .rpc(
            session.token,
            "noticas_restore_category_list",
            &json!({ "p_list_id": sid }),
        )
        .map_err(|e| RemoteError::from_http(&e))?;
    Ok(sync_and_return_board(session, store, &[]))
}

fn handle_purge_category_list(
    ctx: &ShareCtx<'_>,
    store: &LocalStore,
    sc_id: &str,
    sid: &str,
) -> Result<Value, RemoteError> {
    let client = ctx.client;
    let token = ctx.token;
    let Some(cat) = find_cat_by_shared_id(&store.workspace, sc_id) else {
        return Err(RemoteError::protocol_msg("Shared category not found."));
    };
    let Some(pin) = cat_pin(cat) else {
        return Err(RemoteError::protocol_msg(
            "Missing shared category metadata.",
        ));
    };
    if pin.owner != ctx.acc.id {
        return Err(RemoteError::protocol_msg(
            "Only the owner can delete a list forever.",
        ));
    }

    client
        .rpc(
            token,
            "noticas_purge_category_list",
            &json!({ "p_list_id": sid }),
        )
        .map_err(|e| RemoteError::from_http(&e))?;
    empty_image_folder(client, token, sid);

    let remote = ctx.remote();
    for _ in 0..MAX_CAS_RETRIES {
        let Ok(v) = client.rest_get(
            token,
            &format!(
                "/rest/v1/noticas_shared_categories?id=eq.{sc_id}&select=id,owner_id,epoch,revision,generation,ciphertext,rotation_due"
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
        let mut removed_any = false;
        for field in ["deleted", "lists"] {
            if let Some(arr) = next.get_mut(field).and_then(|v| v.as_array_mut()) {
                let before_len = arr.len();
                arr.retain(|e| e.get("id").and_then(|v| v.as_str()) != Some(sid));
                if arr.len() != before_len {
                    removed_any = true;
                }
            }
        }
        if !removed_any {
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

    Ok(json!({ "ok": true }))
}

fn handle_account_delete_preflight(
    ctx: &RemoteCtx<'_>,
    store: &LocalStore,
) -> Result<Value, RemoteError> {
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
        Err(e) => return Err(RemoteError::from_http(&e)),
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

    Ok(json!({
        "ok": true,
        "ownedIds": owned_ids,
        "acceptedHandovers": accepted_handovers,
    }))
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
    fn parse_share_action_rejects_unknown_type_and_bad_shapes() {
        let err = parse_share_action(&json!({ "type": "nonexistent_action" }))
            .expect_err("unknown action should fail");
        assert_eq!(err, "Unknown sharing action: nonexistent_action");

        let err_unnamed = parse_share_action(&json!({
            "type": "accept_offer",
            "sharedId": "s-1",
            "unnamed": "yes"
        }))
        .expect_err("non-bool unnamed should fail");
        assert!(err_unnamed.starts_with("Invalid sharing action 'accept_offer':"));

        let err_non_obj = parse_share_action(&json!(["not", "an", "object"]))
            .expect_err("non-object should fail");
        assert_eq!(
            err_non_obj,
            "Invalid sharing action: expected JSON object."
        );
    }
}
