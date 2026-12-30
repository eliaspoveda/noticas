mod actions;
mod handover;
mod hydrate;
mod hydrate_categories;
mod hydrate_lists;
mod invites;
mod offers;
mod rotation;

#[cfg(test)]
mod chrono_tests;
#[cfg(test)]
mod wave3_tests;

use crate::{ok_board_response, sync_workspace_row, AccountState, LocalStore, SyncRowError};
use noticas_core::crypto::trusted_stamp;
use noticas_core::model::Item;
use noticas_core::reminders::now_unix_ms;
use noticas_core::seeded::is_starter_image;
use noticas_remote::helpers::OpenedMemberGrant;
use noticas_remote::{
    open_account_key_bundle_from_session, open_member_category_grant, open_member_list_grant,
    try_open_member_category_grant, try_open_member_list_grant, CategoryGrantOpen, HttpError,
    ListGrantOpen, MemberIdentity, RemoteError, SharedPin, SupabaseClient,
};
use serde_json::{json, Value};
use std::fs;
use std::path::Path;
use zeroize::Zeroizing;

pub(crate) use actions::execute_share_action_typed;
pub(crate) use handover::follow_up_handovers;
#[cfg(test)]
pub use hydrate::hydrate_and_sync_shared;
pub(crate) use hydrate::hydrate_and_sync_shared_with_heads;
pub use noticas_remote::shared_board::{capture_local_shared_snapshot, LocalSharedSnapshot};
pub(crate) use noticas_remote::timestamp_ms;
pub use noticas_remote::AccountKeyBundle;
pub(crate) use rotation::owner_upkeep;
#[cfg(test)]
use rotation::{rotate_shared_category_key, rotate_shared_list_key};

#[cfg(test)]
use noticas_core::model::is_shared_category;
#[cfg(test)]
use noticas_core::seeded::random_uuid;
#[cfg(test)]
use noticas_remote::shared_board::{
    find_list_by_shared_id, list_pin, pick_promoted_category_list_id, MAX_LISTS_PER_CATEGORY,
};
#[cfg(test)]
use std::collections::{HashMap, HashSet};

pub(super) const ROTATE_AGAIN_MS: i64 = 10_000;

#[derive(Clone, Copy)]
pub struct ShareSession<'a> {
    pub dir: &'a Path,
    pub acc: &'a AccountState,
    pub ws_key: &'a [u8; 32],
    pub client: &'a SupabaseClient,
    pub token: &'a str,
}

#[derive(Clone, Copy)]
pub(super) struct ShareCtx<'a> {
    pub dir: &'a Path,
    pub acc: &'a AccountState,
    pub ws_key: &'a [u8; 32],
    pub keys: &'a AccountKeyBundle,
    pub client: &'a SupabaseClient,
    pub token: &'a str,
    pub now: i64,
}

#[derive(Clone, Copy)]
pub(super) struct RemoteCtx<'a> {
    pub acc: &'a AccountState,
    pub keys: &'a AccountKeyBundle,
    pub client: &'a SupabaseClient,
    pub token: &'a str,
    pub now: i64,
}

impl<'a> ShareSession<'a> {
    pub(super) fn open_key_bundle(&self) -> Result<AccountKeyBundle, String> {
        open_account_key_bundle(self.acc, self.ws_key)
    }
}

impl<'a> ShareCtx<'a> {
    pub(super) fn session(&self) -> ShareSession<'a> {
        ShareSession {
            dir: self.dir,
            acc: self.acc,
            ws_key: self.ws_key,
            client: self.client,
            token: self.token,
        }
    }

    pub(super) fn remote(&self) -> RemoteCtx<'a> {
        RemoteCtx {
            acc: self.acc,
            keys: self.keys,
            client: self.client,
            token: self.token,
            now: self.now,
        }
    }

    pub(super) fn member_identity(&self) -> MemberIdentity<'a> {
        MemberIdentity {
            user_id: &self.acc.id,
            public_key: &self.keys.public_key,
            private_key: &self.keys.private_key,
        }
    }
}

impl<'a> RemoteCtx<'a> {
    pub(super) fn member_identity(&self) -> MemberIdentity<'a> {
        MemberIdentity {
            user_id: &self.acc.id,
            public_key: &self.keys.public_key,
            private_key: &self.keys.private_key,
        }
    }
}

pub fn open_account_key_bundle(
    acc: &AccountState,
    ws_key: &[u8; 32],
) -> Result<AccountKeyBundle, String> {
    open_account_key_bundle_from_session(&acc.session, ws_key)
}

pub(crate) fn push_notice(n: Value) {
    crate::runtime::runtime().push_notice(n);
}

pub(crate) fn take_gone_notices() -> Vec<Value> {
    crate::runtime::runtime().take_gone_notices()
}

pub(super) fn may_run(key: &str, every_ms: i64, now_ms: i64) -> bool {
    crate::runtime::runtime().may_run(key, every_ms, now_ms)
}

pub(super) fn empty_image_folder(client: &SupabaseClient, token: &str, folder: &str) {
    if let Ok(names) = client.list_images(token, folder) {
        if !names.is_empty() {
            let paths: Vec<String> = names.into_iter().map(|n| format!("{folder}/{n}")).collect();
            let _ = client.remove_images(token, &paths);
        }
    }
}

pub(super) fn copy_task_images_typed(
    dir: &Path,
    client: &SupabaseClient,
    token: &str,
    tasks: &[Item],
    from_folder: &str,
    to_folder: &str,
    queue_on_quota: bool,
) -> Result<(), RemoteError> {
    for task in tasks {
        let Some(ref imgs) = task.images else {
            continue;
        };
        for img in imgs {
            if is_starter_image(img) {
                continue;
            }
            let local_path = dir.join("images").join(format!("{}.bin", img.id));
            let bytes = match fs::read(&local_path) {
                Ok(b) => b,
                Err(_) => match client.download_image(token, from_folder, &img.id) {
                    Ok(Some(b)) => {
                        crate::write_atomic(&local_path, &b).map_err(RemoteError::Core)?;
                        b
                    }
                    Ok(None) => continue,
                    Err(e) => return Err(RemoteError::from_http(&e)),
                },
            };
            match client.upload_image(token, to_folder, &img.id, &bytes) {
                Ok(()) => {}
                Err(HttpError::Status { status, ref body })
                    if queue_on_quota
                        && (status == 403 || body.to_lowercase().contains("row-level security")) =>
                {
                    crate::images::enqueue_owed(dir, &img.id, "").map_err(RemoteError::Core)?;
                }
                Err(e) => return Err(RemoteError::from_http(&e)),
            }
        }
    }
    Ok(())
}

#[cfg(test)]
pub(super) fn copy_task_images(
    dir: &Path,
    client: &SupabaseClient,
    token: &str,
    tasks: &[Item],
    from_folder: &str,
    to_folder: &str,
    queue_on_quota: bool,
) -> Result<(), String> {
    copy_task_images_typed(
        dir,
        client,
        token,
        tasks,
        from_folder,
        to_folder,
        queue_on_quota,
    )
    .map_err(|e| e.user_share_message())
}

pub(super) fn sync_workspace_now(
    acc: &AccountState,
    ws_key: &[u8; 32],
    client: &SupabaseClient,
    token: &str,
    store: &mut LocalStore,
    now_ms: i64,
) -> Result<(), RemoteError> {
    match sync_workspace_row(acc, ws_key, client, token, store, now_ms) {
        Ok(()) => Ok(()),
        Err(SyncRowError::Offline) => {
            Err(RemoteError::protocol_msg("Check your connection and try again."))
        }
        Err(SyncRowError::ServerDown) => Err(RemoteError::protocol_msg(
            "Noticas could not be reached. Try again in a moment.",
        )),
        Err(SyncRowError::Unauthorized) => Err(RemoteError::Unauthorized(
            "Session expired. Sign in again.".to_string(),
        )),
        Err(SyncRowError::Conflict(_)) => Err(RemoteError::Conflict(
            "Resolve workspace sync conflicts before removing this shared item.".to_string(),
        )),
        Err(SyncRowError::Fatal(msg)) => Err(RemoteError::protocol_msg(msg)),
    }
}

pub(super) type OpenedSharedKey = (Zeroizing<[u8; 32]>, i64);

pub(super) fn open_my_list_grant(
    ctx: &RemoteCtx<'_>,
    sid: &str,
    pin: &SharedPin,
    expected_epoch: i64,
) -> Option<(Zeroizing<[u8; 32]>, i64, String)> {
    open_member_list_grant(
        ctx.client,
        ctx.token,
        &ctx.member_identity(),
        &ListGrantOpen {
            list_id: sid,
            pin,
            fallback_epoch: expected_epoch,
        },
        true,
    )
}

pub(super) fn try_open_my_list_grant(
    ctx: &RemoteCtx<'_>,
    sid: &str,
    pin: &SharedPin,
    expected_epoch: i64,
) -> Result<Option<OpenedMemberGrant>, RemoteError> {
    try_open_member_list_grant(
        ctx.client,
        ctx.token,
        &ctx.member_identity(),
        &ListGrantOpen {
            list_id: sid,
            pin,
            fallback_epoch: expected_epoch,
        },
        true,
    )
}

pub(super) fn open_category_grant_for_acc(
    ctx: &RemoteCtx<'_>,
    grant: &CategoryGrantOpen<'_>,
) -> Option<OpenedSharedKey> {
    open_member_category_grant(ctx.client, ctx.token, &ctx.member_identity(), grant, false)
        .map(|(k, e, _)| (k, e))
}

pub(super) fn try_open_category_grant_for_acc(
    ctx: &RemoteCtx<'_>,
    grant: &CategoryGrantOpen<'_>,
) -> Result<Option<OpenedSharedKey>, RemoteError> {
    try_open_member_category_grant(ctx.client, ctx.token, &ctx.member_identity(), grant, false)
        .map(|opt| opt.map(|(k, e, _)| (k, e)))
}

pub(super) fn sync_and_return_board(
    session: &ShareSession<'_>,
    store: &mut LocalStore,
    extra: &[(&str, Value)],
) -> Value {
    let snap = capture_local_shared_snapshot(&store.workspace);
    sync_and_return_board_from(session, store, snap, extra)
}

pub(super) fn sync_and_return_board_from(
    session: &ShareSession<'_>,
    store: &mut LocalStore,
    snap: LocalSharedSnapshot,
    extra: &[(&str, Value)],
) -> Value {
    let now = trusted_stamp(now_unix_ms());
    let mut has_conflict = false;
    match sync_workspace_row(
        session.acc,
        session.ws_key,
        session.client,
        session.token,
        store,
        now,
    ) {
        Ok(()) => crate::conflict::clear(session.dir, &session.acc.id),
        Err(SyncRowError::Conflict(mut c)) => {
            c.account_id = session.acc.id.clone();
            let _ = crate::conflict::write(session.dir, &c);
            has_conflict = true;
        }
        Err(_) => {}
    }
    if !has_conflict {
        let dirty = hydrate::hydrate_and_sync_shared(session, store, &snap, now);
        if dirty {
            store.pending = true;
            match sync_workspace_row(
                session.acc,
                session.ws_key,
                session.client,
                session.token,
                store,
                now,
            ) {
                Ok(()) => crate::conflict::clear(session.dir, &session.acc.id),
                Err(SyncRowError::Conflict(mut c)) => {
                    c.account_id = session.acc.id.clone();
                    let _ = crate::conflict::write(session.dir, &c);
                    has_conflict = true;
                }
                Err(_) => {}
            }
        }
    }
    let _ = crate::commit_store(session.dir, store);
    let sync_status =
        if has_conflict || crate::conflict::read(session.dir, &session.acc.id).is_some() {
            "conflict"
        } else if store.pending {
            "pending"
        } else {
            "synced"
        };
    let base = ok_board_response(session.dir, store, Some(session.acc), sync_status);
    let mut val: Value = serde_json::from_str(&base).unwrap_or_else(|_| json!({ "ok": true }));
    if !extra.is_empty() {
        if let Some(obj) = val.as_object_mut() {
            for (k, v) in extra {
                obj.insert((*k).to_string(), v.clone());
            }
        }
    }
    val
}
