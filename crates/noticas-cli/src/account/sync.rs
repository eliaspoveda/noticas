use super::auth::{unlock_and_refresh_session_cached, UnlockedSecretsCache};
use super::sharing::{
    hydrate_shared_state, put_clean_shared_record, put_pending_shared_record,
    rescue_shared_overflow, save_shared_list_with_retry, with_shared_lists, without_shared_lists,
    HydratedSharedState, OverflowRescue, SharedListSaveRequest, SharedRecordMeta,
    SharedSaveOutcome, SyncContext,
};
use noticas_remote::{seal_planned_reminders, SyncHeads};
use super::{OpenWorkspace, SyncBase, SyncRecord};
use crate::files::{
    read_scope_config, read_workspace_kv, remove_workspace_kv_prefix, save_rolling_backup,
    write_workspace_kv, FileRecordStore,
};
use crate::format::{short_ids, short_of, FormatAbout};
use noticas_remote::local_time::reminder_due_ms;
use crate::supabase::{HttpError, ServerConfig, SupabaseClient};
use noticas_core::backup::{
    own_workspace, restored_workspace, serialize_backup, serialize_backup_with_shared,
    shared_lists_for_backup,
};
use noticas_core::crypto::{
    decrypt_image, decrypt_workspace_snapshot, encrypt_image, encrypt_workspace, trusted_stamp,
};
use noticas_core::error::CoreError;
use noticas_core::model::{
    assert_workspace_limits, in_shared_category, initial_state, is_shared_list, split_board,
    stamp_version, validate_state, Workspace,
};
use noticas_core::reminders::now_unix_ms;
use noticas_core::seeded::{is_starter_image, random_uuid, ImageRef, STARTER_IMAGE_BYTES};
use noticas_core::shared_list::stamp_shared_list;
use noticas_core::workspace_merge::{merge_workspace, MergeOutcome};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::Path;
use zeroize::Zeroizing;

fn sync_kv_key(owner: &str) -> String {
    format!("noticas.account.{owner}.sync.v1")
}

fn pending_reminder_signature(ws: &Workspace) -> Vec<(String, String, String, String, String)> {
    let now = now_unix_ms();
    let mut out = Vec::new();
    for cat in &ws.categories {
        // An archived category's reminders wait until it is unarchived.
        if cat.archived_at.is_some() {
            continue;
        }
        for list in &cat.lists {
            if list.archived_at.is_some() {
                continue;
            }
            for task in &list.tasks {
                if task.done {
                    continue;
                }
                let Some(ref rem) = task.reminder else { continue };
                let Some(due) = reminder_due_ms(&rem.date, rem.time.as_deref()) else {
                    continue;
                };
                if due <= now {
                    continue;
                }
                let (title, details) = noticas_core::model::reminder_text(task);
                out.push((
                    task.id.clone(),
                    title,
                    details,
                    rem.date.clone(),
                    rem.time.clone().unwrap_or_default(),
                ));
            }
        }
    }
    out
}

pub struct OpenOptions<'a> {
    pub secrets_cache: Option<&'a mut UnlockedSecretsCache>,
    pub hydrate_shared: bool,
}

impl Default for OpenOptions<'_> {
    fn default() -> Self {
        Self {
            secrets_cache: None,
            hydrate_shared: true,
        }
    }
}

pub fn open_workspace(folder: &Path, config: &ServerConfig) -> Result<OpenWorkspace, String> {
    open_workspace_with_options(folder, config, OpenOptions::default())
}

pub fn open_workspace_with_options(
    folder: &Path,
    config: &ServerConfig,
    mut opts: OpenOptions<'_>,
) -> Result<OpenWorkspace, String> {
    let unlocked = unlock_and_refresh_session_cached(folder, config, opts.secrets_cache.as_deref_mut())?;
    let account = unlocked.account;
    let client = unlocked.client;
    let access_token = unlocked.access_token;
    let session_user = unlocked.session_user;
    let workspace_key = unlocked.workspace_key;
    let reachable = unlocked.reachable;

    let kv_key = sync_kv_key(&account.id);
    let mut local_rec: Option<SyncRecord> =
        read_workspace_kv(folder, &kv_key).and_then(|s| serde_json::from_str(&s).ok());
    // TEMPORARY: lists once were for tasks or for notes (convert_workspace_notes_lists).
    if let Some(rec) = local_rec.as_mut() {
        noticas_core::model::convert_workspace_notes_lists(&mut rec.workspace);
        if let Some(base) = rec.base.as_mut() {
            noticas_core::model::convert_workspace_notes_lists(&mut base.workspace);
        }
    }
    let mut notices = Vec::new();
    let mut synced = false;
    let mut sync_heads: Option<SyncHeads> = None;
    let mut heads_failed_offline = false;

    if reachable {
        match client.fetch_sync_heads(&access_token) {
            Ok(heads) => sync_heads = heads,
            Err(HttpError::Unreachable(_)) | Err(HttpError::Status { status: 500..=599, .. }) => {
                heads_failed_offline = true;
            }
            Err(HttpError::Status {
                status: 401 | 403, ..
            }) => {
                if let Some(c) = opts.secrets_cache.as_deref_mut() {
                    c.invalidate();
                }
                return Err("Your sign-in has expired. Run `noticas login` to sign in.".to_string());
            }
            Err(HttpError::Status { status, body }) => {
                return Err(format!("Noticas answered {status}: {body}"));
            }
        }
    }

    let ws_fast_rec = if sync_heads.as_ref().is_some_and(|h| {
        h.workspace_revision.is_some()
            && local_rec.as_ref().is_some_and(|rec| {
                rec.pending.is_none()
                    && rec.revision.as_deref() == h.workspace_revision.as_deref()
            })
    }) {
        local_rec.take()
    } else {
        None
    };

    let mut sync_record = if reachable && !heads_failed_offline {
        if let Some(rec) = ws_fast_rec {
            synced = true;
            rec
        } else {
            match client.get_workspace_row(&access_token, &account.id) {
            Ok(Some(row)) => {
                synced = true;
                let cloud_rev = row
                    .get("revision")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let cloud_ct = row.get("ciphertext").and_then(|v| v.as_str()).unwrap_or("");
                let (cloud_ws, cloud_gen) =
                    decrypt_workspace_snapshot(&workspace_key, &account.id, &cloud_rev, cloud_ct)
                        .map_err(|e| e.to_string())?;
                match local_rec {
                    None => {
                        let rec = SyncRecord {
                            workspace: cloud_ws,
                            revision: Some(cloud_rev),
                            generation: cloud_gen,
                            pending: None,
                            sent: None,
                            base: None,
                        };
                        save_sync_record(folder, &account.id, &rec)?;
                        rec
                    }
                    Some(mut rec) => {
                        if cloud_gen < rec.generation {
                            adopt_cloud_rollback_with_notice(
                                folder,
                                &account.id,
                                &rec,
                                (cloud_ws, cloud_rev, cloud_gen),
                                &mut notices,
                            )?
                        } else if rec.revision.as_deref() == Some(cloud_rev.as_str()) {
                            rec.generation = rec.generation.max(cloud_gen);
                            if rec.pending.is_some() {
                                if rec.base.is_none() {
                                    rec.base = Some(SyncBase {
                                        revision: cloud_rev,
                                        workspace: cloud_ws,
                                    });
                                }
                                if !upload_workspace_with_retry(
                                    folder,
                                    &client,
                                    &access_token,
                                    &account.id,
                                    &workspace_key,
                                    &mut rec,
                                    &mut notices,
                                )? {
                                    synced = false;
                                }
                            } else {
                                rec.workspace = cloud_ws;
                                rec.base = None;
                                save_sync_record(folder, &account.id, &rec)?;
                            }
                            rec
                        } else if rec.pending.is_none() {
                            rec.workspace = cloud_ws;
                            rec.revision = Some(cloud_rev);
                            rec.generation = rec.generation.max(cloud_gen);
                            rec.base = None;
                            save_sync_record(folder, &account.id, &rec)?;
                            rec
                        } else if rec.revision.is_some() && rec.base.is_none() {
                            // Never fabricate initial_state when a synced revision already existed without a confirmed base.
                            let next_rec = adopt_cloud_after_conflict(
                                folder,
                                &account.id,
                                &rec.workspace,
                                cloud_ws,
                                cloud_rev,
                                rec.generation.max(cloud_gen),
                                &mut notices,
                            )?;
                            save_sync_record(folder, &account.id, &next_rec)?;
                            next_rec
                        } else {
                            let base_ws = rec
                                .base
                                .as_ref()
                                .map(|b| b.workspace.clone())
                                .unwrap_or_else(|| initial_state(Some(&account.id)));
                            match merge_workspace(
                                &base_ws,
                                &rec.workspace,
                                &cloud_ws,
                                &HashMap::new(),
                                trusted_stamp(now_unix_ms()),
                            ) {
                                MergeOutcome::Merged(merged) => {
                                    rec.workspace = merged;
                                    rec.revision = Some(cloud_rev.clone());
                                    rec.generation = rec.generation.max(cloud_gen);
                                    rec.base = Some(SyncBase {
                                        revision: cloud_rev,
                                        workspace: cloud_ws,
                                    });
                                    if !upload_workspace_with_retry(
                                        folder,
                                        &client,
                                        &access_token,
                                        &account.id,
                                        &workspace_key,
                                        &mut rec,
                                        &mut notices,
                                    )? {
                                        synced = false;
                                    }
                                    rec
                                }
                                _ => {
                                    let next_rec = adopt_cloud_after_conflict(
                                        folder,
                                        &account.id,
                                        &rec.workspace,
                                        cloud_ws,
                                        cloud_rev,
                                        rec.generation.max(cloud_gen),
                                        &mut notices,
                                    )?;
                                    save_sync_record(folder, &account.id, &next_rec)?;
                                    next_rec
                                }
                            }
                        }
                    }
                }
            }
            Ok(None) => {
                if let Some(ref rec) = local_rec {
                    if rec.revision.is_some() {
                        return Err(missing_cloud_workspace_error(
                            folder,
                            &rec.workspace,
                            rec.generation,
                        ));
                    }
                }
                synced = true;
                let mut rec = local_rec.unwrap_or_else(|| SyncRecord {
                    workspace: initial_state(Some(&account.id)),
                    revision: None,
                    generation: 0,
                    pending: Some(random_uuid()),
                    sent: None,
                    base: None,
                });
                if rec.revision.is_none() {
                    match upload_workspace_change(
                        &client,
                        &access_token,
                        &account.id,
                        &workspace_key,
                        &mut rec,
                    ) {
                        Ok(()) => {}
                        Err(WorkspaceUploadError::Http(HttpError::Status {
                            status: 401 | 403,
                            ..
                        })) => {
                            if let Some(c) = opts.secrets_cache.as_deref_mut() {
                                c.invalidate();
                            }
                            return Err(
                                "Your sign-in has expired. Run `noticas login` to sign in."
                                    .to_string(),
                            );
                        }
                        Err(WorkspaceUploadError::Http(HttpError::Unreachable(_)))
                        | Err(WorkspaceUploadError::Http(HttpError::Status {
                            status: 500..=599,
                            ..
                        }))
                        | Err(WorkspaceUploadError::Http(HttpError::Status {
                            status: 409, ..
                        })) => {
                            synced = false;
                        }
                        Err(WorkspaceUploadError::Http(HttpError::Status { status, body })) => {
                            return Err(format!("Noticas answered {status}: {body}"));
                        }
                        Err(WorkspaceUploadError::Limit(msg))
                        | Err(WorkspaceUploadError::Local(msg)) => {
                            return Err(msg);
                        }
                    }
                }
                save_sync_record(folder, &account.id, &rec)?;
                rec
            }
            Err(HttpError::Unreachable(_)) | Err(HttpError::Status { status: 500..=599, .. }) => {
                local_rec.ok_or_else(|| {
                    "Noticas could not be reached. The workspace has not been downloaded to this computer yet.".to_string()
                })?
            }
            Err(HttpError::Status {
                status: 401 | 403, ..
            }) => {
                if let Some(c) = opts.secrets_cache.as_deref_mut() {
                    c.invalidate();
                }
                return Err("Your sign-in has expired. Run `noticas login` to sign in.".to_string());
            }
            Err(HttpError::Status { status, body }) => {
                return Err(format!("Noticas answered {status}: {body}"));
            }
            }
        }
    } else {
        local_rec.ok_or_else(|| {
            "Noticas could not be reached. The workspace has not been downloaded to this computer yet.".to_string()
        })?
    };

    let rescue_base = sync_record.base.clone().or_else(|| {
        sync_record.revision.as_ref().map(|rev| SyncBase {
            revision: rev.clone(),
            workspace: sync_record.workspace.clone(),
        })
    });
    let mut rescue_ws_changed = false;
    let shared_state = if opts.hydrate_shared {
        let sync_ctx = SyncContext {
            folder,
            account: &account,
            client: &client,
            token: &access_token,
            session_user: &session_user,
            workspace_key: &workspace_key,
        };
        hydrate_shared_state(
            &sync_ctx,
            &mut sync_record.workspace,
            synced,
            sync_heads.as_ref().map(|h| &h.shared_categories),
            sync_heads.as_ref().map(|h| &h.shared_lists),
            &mut notices,
            &mut rescue_ws_changed,
        )
    } else {
        HydratedSharedState::default()
    };

    if rescue_ws_changed {
        let mut save_rec = sync_record.clone();
        let mut split_ws = split_board(&sync_record.workspace).0;
        stamp_version(&mut split_ws);
        if save_rec.base.is_none() {
            save_rec.base = rescue_base;
        }
        if save_rec.pending.is_none() {
            save_rec.pending = Some(random_uuid());
        }
        save_rec.workspace = split_ws;
        if synced {
            match upload_workspace_with_retry(
                folder,
                &client,
                &access_token,
                &account.id,
                &workspace_key,
                &mut save_rec,
                &mut notices,
            ) {
                Ok(true) => {
                    sync_record.revision = save_rec.revision;
                    sync_record.generation = save_rec.generation;
                    sync_record.pending = save_rec.pending;
                    sync_record.sent = save_rec.sent;
                    sync_record.base = save_rec.base;
                }
                Ok(false) => {
                    sync_record.revision = save_rec.revision;
                    sync_record.generation = save_rec.generation;
                    sync_record.pending = save_rec.pending;
                    sync_record.sent = save_rec.sent;
                    sync_record.base = save_rec.base;
                    synced = false;
                }
                Err(_) => {
                    let _ = save_sync_record(folder, &account.id, &save_rec);
                }
            }
        } else {
            let _ = save_sync_record(folder, &account.id, &save_rec);
        }
    }

    Ok(OpenWorkspace {
        account,
        client,
        access_token,
        workspace_key,
        sync_record,
        synced,
        shared_list_keys: shared_state.keys,
        shared_list_save_keys: shared_state.save_keys,
        category_list_keys: shared_state.cat_list_keys,
        shared_list_rows: shared_state.rows,
        shared_list_contents: shared_state.contents,
        shared_list_roles: shared_state.roles,
        notices,
    })
}

fn save_sync_record(folder: &Path, owner: &str, rec: &SyncRecord) -> Result<(), String> {
    let text = serde_json::to_string(rec).map_err(|e| e.to_string())?;
    write_workspace_kv(folder, &sync_kv_key(owner), &text)
}

enum WorkspaceUploadError {
    Http(HttpError),
    Limit(String),
    Local(String),
}

fn save_rollback_backup(
    folder: &Path,
    local_ws: &Workspace,
    reuse_identical: bool,
) -> Result<String, String> {
    let backup_json = serialize_backup(&own_workspace(local_ws))
        .map_err(|e| format!("Could not serialize local backup: {e}"))?;
    if reuse_identical {
        let dir = folder.join("backups");
        if let Ok(entries) = std::fs::read_dir(&dir) {
            let mut names: Vec<String> = entries
                .flatten()
                .filter_map(|e| {
                    let s = e.file_name().to_string_lossy().into_owned();
                    if s.contains("-before-cloud-rollback") && s.ends_with(".json") {
                        Some(s)
                    } else {
                        None
                    }
                })
                .collect();
            names.sort();
            if let Some(latest) = names.last() {
                let candidate = dir.join(latest);
                if std::fs::read_to_string(&candidate).ok().as_deref() == Some(backup_json.as_str())
                {
                    return Ok(candidate.to_string_lossy().into_owned());
                }
            }
        }
    }
    save_rolling_backup(
        folder,
        Some("before-cloud-rollback"),
        &backup_json,
        trusted_stamp(now_unix_ms()),
    )
    .map(|p| p.to_string_lossy().into_owned())
}

fn adopt_cloud_rollback_with_notice(
    folder: &Path,
    owner: &str,
    rec: &SyncRecord,
    cloud: (Workspace, String, u64),
    notices: &mut Vec<String>,
) -> Result<SyncRecord, String> {
    let (cloud_ws, cloud_rev, cloud_gen) = cloud;
    let local_gen = rec.generation;
    let backup_path = save_rollback_backup(folder, &rec.workspace, false)?;
    remove_workspace_kv_prefix(folder, &format!("{}.recovery.", sync_kv_key(owner)));
    notices.push(format!(
        "The cloud had an older snapshot of the workspace (generation {cloud_gen}, local was {local_gen}). This computer's newer copy was saved in {backup_path} before adopting the cloud copy."
    ));
    let next_rec = SyncRecord {
        workspace: cloud_ws,
        revision: Some(cloud_rev),
        generation: cloud_gen,
        pending: None,
        sent: None,
        base: None,
    };
    save_sync_record(folder, owner, &next_rec)?;
    Ok(next_rec)
}

fn missing_cloud_workspace_error(folder: &Path, local_ws: &Workspace, local_gen: u64) -> String {
    match save_rollback_backup(folder, local_ws, true) {
        Ok(backup_path) => format!(
            "The synced workspace is missing from the server (this computer holds generation {local_gen}). Syncing was stopped so newer tasks and notes are not lost. This computer's copy is saved in {backup_path}."
        ),
        Err(e) => format!(
            "The synced workspace is missing from the server (this computer holds generation {local_gen}). Syncing was stopped so newer tasks and notes are not lost. (Could not also write a backup file: {e})"
        ),
    }
}

fn adopt_cloud_after_conflict(
    folder: &Path,
    owner: &str,
    local_ws: &Workspace,
    cloud_ws: Workspace,
    cloud_rev: String,
    generation: u64,
    notices: &mut Vec<String>,
) -> Result<SyncRecord, String> {
    let kv_key = sync_kv_key(owner);
    let backup_json = serialize_backup(&own_workspace(local_ws))
        .map_err(|e| format!("Could not save a safety copy of this computer’s version before adopting the cloud copy: {e}"))?;
    let backup_path = save_rolling_backup(
        folder,
        Some("not-uploaded"),
        &backup_json,
        trusted_stamp(now_unix_ms()),
    )
    .map_err(|e| format!("Could not save a safety copy of this computer’s version before adopting the cloud copy: {e}"))?
    .to_string_lossy()
    .into_owned();
    notices.push(format!(
        "A change that an earlier command left waiting on this computer could not be combined with changes made on another device since, so it was not kept. Run that command again. This computer’s copy from before is in {backup_path}."
    ));
    remove_workspace_kv_prefix(folder, &format!("{kv_key}.recovery."));
    Ok(SyncRecord {
        workspace: cloud_ws,
        revision: Some(cloud_rev),
        generation,
        pending: None,
        sent: None,
        base: None,
    })
}

fn upload_workspace_change(
    client: &SupabaseClient,
    token: &str,
    owner: &str,
    key: &[u8; 32],
    rec: &mut SyncRecord,
) -> Result<(), WorkspaceUploadError> {
    let new_rev = random_uuid();
    let next_gen = rec.generation + 1;
    let ct = encrypt_workspace(key, owner, &new_rev, &rec.workspace, next_gen).map_err(|e| {
        match e {
            CoreError::WorkspaceLimit(_) => WorkspaceUploadError::Limit(e.to_string()),
            other => WorkspaceUploadError::Local(other.to_string()),
        }
    })?;
    match rec.revision.as_deref() {
        None => {
            client
                .insert_workspace_row(token, owner, &new_rev, &ct)
                .map_err(WorkspaceUploadError::Http)?;
        }
        Some(prev_rev) => {
            let ok = client
                .update_workspace_row(token, owner, prev_rev, &new_rev, &ct)
                .map_err(WorkspaceUploadError::Http)?;
            if !ok {
                return Err(WorkspaceUploadError::Http(HttpError::Status {
                    status: 409,
                    body: "conflict".to_string(),
                }));
            }
        }
    }
    rec.revision = Some(new_rev);
    rec.generation = next_gen;
    rec.pending = None;
    rec.sent = None;
    rec.base = None;
    Ok(())
}

fn upload_workspace_with_retry(
    folder: &Path,
    client: &SupabaseClient,
    token: &str,
    owner: &str,
    key: &[u8; 32],
    rec: &mut SyncRecord,
    notices: &mut Vec<String>,
) -> Result<bool, String> {
    match upload_workspace_change(client, token, owner, key, rec) {
        Ok(()) => {
            save_sync_record(folder, owner, rec)?;
            Ok(true)
        }
        Err(WorkspaceUploadError::Http(HttpError::Status { status: 409, .. })) => {
            match client.get_workspace_row(token, owner) {
                Ok(Some(row)) => {
                    let crev = row
                        .get("revision")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    let cct = row.get("ciphertext").and_then(|v| v.as_str()).unwrap_or("");
                    let (cws, cgen) = decrypt_workspace_snapshot(key, owner, &crev, cct)
                        .map_err(|e| e.to_string())?;
                    if cgen < rec.generation {
                        *rec = adopt_cloud_rollback_with_notice(
                            folder,
                            owner,
                            rec,
                            (cws, crev, cgen),
                            notices,
                        )?;
                        return Ok(true);
                    }
                    if rec.revision.is_some() && rec.base.is_none() {
                        *rec = adopt_cloud_after_conflict(
                            folder,
                            owner,
                            &rec.workspace,
                            cws,
                            crev,
                            rec.generation.max(cgen),
                            notices,
                        )?;
                        save_sync_record(folder, owner, rec)?;
                        return Ok(true);
                    }
                    let base_ws = rec
                        .base
                        .as_ref()
                        .map(|b| b.workspace.clone())
                        .unwrap_or_else(|| initial_state(Some(owner)));
                    match merge_workspace(
                        &base_ws,
                        &rec.workspace,
                        &cws,
                        &HashMap::new(),
                        trusted_stamp(now_unix_ms()),
                    ) {
                        MergeOutcome::Merged(merged) => {
                            rec.workspace = merged;
                            rec.revision = Some(crev.clone());
                            rec.generation = rec.generation.max(cgen);
                            rec.base = Some(SyncBase {
                                revision: crev.clone(),
                                workspace: cws.clone(),
                            });
                            match upload_workspace_change(client, token, owner, key, rec) {
                                Ok(()) => {
                                    save_sync_record(folder, owner, rec)?;
                                    Ok(true)
                                }
                                Err(WorkspaceUploadError::Http(HttpError::Status {
                                    status: 401 | 403,
                                    ..
                                })) => Err(
                                    "Your sign-in has expired. Run `noticas login` to sign in."
                                        .to_string(),
                                ),
                                Err(WorkspaceUploadError::Http(HttpError::Status {
                                    status: 409,
                                    ..
                                }))
                                | Err(WorkspaceUploadError::Http(HttpError::Unreachable(_)))
                                | Err(WorkspaceUploadError::Http(HttpError::Status {
                                    status: 500..=599,
                                    ..
                                })) => {
                                    save_sync_record(folder, owner, rec)?;
                                    Ok(false)
                                }
                                Err(WorkspaceUploadError::Http(HttpError::Status {
                                    status,
                                    body,
                                })) => Err(format!("Noticas answered {status}: {body}")),
                                Err(WorkspaceUploadError::Limit(msg))
                                | Err(WorkspaceUploadError::Local(msg)) => Err(msg),
                            }
                        }
                        _ => {
                            *rec = adopt_cloud_after_conflict(
                                folder,
                                owner,
                                &rec.workspace,
                                cws,
                                crev,
                                rec.generation.max(cgen),
                                notices,
                            )?;
                            save_sync_record(folder, owner, rec)?;
                            Ok(true)
                        }
                    }
                }
                Ok(None) if rec.revision.is_some() => {
                    save_sync_record(folder, owner, rec)?;
                    Err(missing_cloud_workspace_error(
                        folder,
                        &rec.workspace,
                        rec.generation,
                    ))
                }
                Ok(None)
                | Err(HttpError::Unreachable(_))
                | Err(HttpError::Status {
                    status: 500..=599, ..
                }) => {
                    save_sync_record(folder, owner, rec)?;
                    Ok(false)
                }
                Err(HttpError::Status {
                    status: 401 | 403, ..
                }) => Err("Your sign-in has expired. Run `noticas login` to sign in.".to_string()),
                Err(HttpError::Status { status, body }) => {
                    Err(format!("Noticas answered {status}: {body}"))
                }
            }
        }
        Err(WorkspaceUploadError::Http(HttpError::Status {
            status: 401 | 403, ..
        })) => Err("Your sign-in has expired. Run `noticas login` to sign in.".to_string()),
        Err(WorkspaceUploadError::Http(HttpError::Unreachable(_)))
        | Err(WorkspaceUploadError::Http(HttpError::Status {
            status: 500..=599, ..
        })) => {
            save_sync_record(folder, owner, rec)?;
            Ok(false)
        }
        Err(WorkspaceUploadError::Http(HttpError::Status { status, body })) => {
            Err(format!("Noticas answered {status}: {body}"))
        }
        Err(WorkspaceUploadError::Limit(msg)) | Err(WorkspaceUploadError::Local(msg)) => Err(msg),
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
enum ContainerTarget {
    Workspace,
    Shared(String),
}

struct PendingSharedSave {
    sid: String,
    short_lid: String,
    row_key: Zeroizing<[u8; 32]>,
    row_epoch: i64,
    save_key: Zeroizing<[u8; 32]>,
    save_epoch: i64,
    floor: i64,
    prev_content: Value,
    stamped: Value,
    expected_rev: String,
    expected_gen: u64,
}

enum CommitWsResult {
    Uploaded,
    OfflineTransient,
    OfflineBlocked,
}

struct WorkspaceCommitTarget<'a> {
    folder: &'a Path,
    prev_split: &'a Workspace,
    next_full: &'a Workspace,
    is_blocked: bool,
    now: i64,
}

fn collect_task_containers(ws: &Workspace) -> HashMap<String, ContainerTarget> {
    let mut map = HashMap::new();
    for cat in &ws.categories {
        for list in &cat.lists {
            let target = match list.shared_id {
                Some(ref sid) => ContainerTarget::Shared(sid.clone()),
                None => ContainerTarget::Workspace,
            };
            for task in &list.tasks {
                map.insert(task.id.clone(), target.clone());
            }
        }
    }
    map
}

fn ordered_upload_targets(
    prev_board: &Workspace,
    next_full: &Workspace,
    to_save: &[PendingSharedSave],
    ws_changed: bool,
) -> (
    Vec<ContainerTarget>,
    HashMap<ContainerTarget, Vec<ContainerTarget>>,
) {
    let mut active: Vec<ContainerTarget> = to_save
        .iter()
        .map(|s| ContainerTarget::Shared(s.sid.clone()))
        .collect();
    if ws_changed {
        active.push(ContainerTarget::Workspace);
    }
    let active_set: HashSet<ContainerTarget> = active.iter().cloned().collect();
    let prev_locs = collect_task_containers(prev_board);
    let next_locs = collect_task_containers(next_full);

    let mut edges: HashMap<ContainerTarget, Vec<ContainerTarget>> = HashMap::new();
    let mut indegree: HashMap<ContainerTarget, usize> =
        active.iter().map(|t| (t.clone(), 0)).collect();

    for (tid, dst) in &next_locs {
        let Some(src) = prev_locs.get(tid) else {
            continue;
        };
        if src == dst || !active_set.contains(dst) || !active_set.contains(src) {
            continue;
        }
        // Upload destination `dst` BEFORE source `src`.
        let list = edges.entry(dst.clone()).or_default();
        if !list.contains(src) {
            list.push(src.clone());
            *indegree.entry(src.clone()).or_insert(0) += 1;
        }
    }

    let mut queue: VecDeque<ContainerTarget> = active
        .iter()
        .filter(|t| indegree.get(*t).copied().unwrap_or(0) == 0)
        .cloned()
        .collect();
    let mut ordered = Vec::with_capacity(active.len());
    let mut visited: HashSet<ContainerTarget> = HashSet::new();

    while let Some(node) = queue.pop_front() {
        if !visited.insert(node.clone()) {
            continue;
        }
        ordered.push(node.clone());
        if let Some(children) = edges.get(&node) {
            for dep in children {
                if let Some(deg) = indegree.get_mut(dep) {
                    *deg = deg.saturating_sub(1);
                    if *deg == 0 {
                        queue.push_back(dep.clone());
                    }
                }
            }
        }
    }
    for t in active {
        if visited.insert(t.clone()) {
            ordered.push(t);
        }
    }
    (ordered, edges)
}

fn mark_downstream(
    edges: &HashMap<ContainerTarget, Vec<ContainerTarget>>,
    start: &ContainerTarget,
    blocked: &mut HashSet<ContainerTarget>,
) {
    let mut q = VecDeque::new();
    if let Some(children) = edges.get(start) {
        for c in children {
            if blocked.insert(c.clone()) {
                q.push_back(c.clone());
            }
        }
    }
    while let Some(cur) = q.pop_front() {
        if let Some(children) = edges.get(&cur) {
            for c in children {
                if blocked.insert(c.clone()) {
                    q.push_back(c.clone());
                }
            }
        }
    }
}

fn board_image_folders(ws: &Workspace) -> HashMap<String, Vec<Option<String>>> {
    let mut map: HashMap<String, Vec<Option<String>>> = HashMap::new();
    for cat in &ws.categories {
        for list in &cat.lists {
            let folder = list.shared_id.clone();
            for task in &list.tasks {
                if let Some(ref imgs) = task.images {
                    for img in imgs {
                        if is_starter_image(img) {
                            continue;
                        }
                        let entry = map.entry(img.id.clone()).or_default();
                        if !entry.contains(&folder) {
                            entry.push(folder.clone());
                        }
                    }
                }
            }
        }
    }
    map
}

impl OpenWorkspace {
    pub fn format_about(&self) -> FormatAbout {
        FormatAbout {
            account_id: self.account.id.clone(),
            roles: self.shared_list_roles.clone(),
        }
    }

    pub fn shared_lists_count(&self) -> usize {
        self.sync_record
            .workspace
            .categories
            .iter()
            .flat_map(|c| c.lists.iter())
            .filter(|l| is_shared_list(l))
            .count()
    }

    pub fn visible_workspace(&self, folder: &Path) -> Result<Workspace, String> {
        let scope = read_scope_config(folder)?;
        if scope.shared_lists {
            Ok(self.sync_record.workspace.clone())
        } else {
            Ok(without_shared_lists(&self.sync_record.workspace))
        }
    }

    pub fn list_uploaded_images(&self) -> Result<HashSet<String>, String> {
        if !self.synced {
            return Err("Noticas could not be reached. Nothing was changed.".to_string());
        }
        self.client
            .list_images(&self.access_token, &self.account.id)
            .map(|v| v.into_iter().collect())
            .map_err(|_| "Noticas could not be reached. Nothing was changed.".to_string())
    }

    pub fn download_image_bytes(
        &self,
        list_shared_id: Option<&str>,
        img: &ImageRef,
    ) -> Result<Option<Vec<u8>>, String> {
        if is_starter_image(img) {
            return Ok(Some(STARTER_IMAGE_BYTES.to_vec()));
        }
        if !self.synced {
            return Err(
                "Noticas could not be reached. The images are kept on the server.".to_string(),
            );
        }
        let folder = list_shared_id.unwrap_or(&self.account.id);
        match self.client.download_image(&self.access_token, folder, &img.id) {
            Ok(Some(enc)) => decrypt_image(img, &enc)
                .map(Some)
                .map_err(|e| format!("Could not decrypt image: {e}")),
            Ok(None) => Ok(None),
            Err(HttpError::Unreachable(_)) | Err(HttpError::Status { status: 500..=599, .. }) => {
                Err("Noticas could not be reached. The images are kept on the server.".to_string())
            }
            Err(HttpError::Status { status, body }) => {
                Err(format!("Could not download image ({status}): {body}"))
            }
        }
    }

    pub fn upload_image_bytes(
        &self,
        list_shared_id: Option<&str>,
        img: &ImageRef,
        plain: &[u8],
    ) -> Result<(), String> {
        if is_starter_image(img) {
            return Ok(());
        }
        if !self.synced {
            return Err("Noticas could not be reached. Nothing was changed.".to_string());
        }
        let enc = encrypt_image(img, plain).map_err(|e| e.to_string())?;
        let folder = list_shared_id.unwrap_or(&self.account.id);
        match self
            .client
            .upload_image(&self.access_token, folder, &img.id, &enc)
        {
            Ok(()) => Ok(()),
            Err(HttpError::Status { status: 403, .. }) => {
                Err("Image storage is full. Nothing was restored.".to_string())
            }
            Err(HttpError::Unreachable(_)) | Err(HttpError::Status { status: 500..=599, .. }) => {
                Err("Noticas could not be reached. Nothing was changed.".to_string())
            }
            Err(HttpError::Status { status, body }) => {
                Err(format!("Could not upload image ({status}): {body}"))
            }
        }
    }

    fn copy_moved_images(&self, before: &Workspace, after: &Workspace) -> Result<(), String> {
        let was = board_image_folders(before);
        let now_map = board_image_folders(after);
        for (img_id, dest_folders) in now_map {
            let Some(src_folders) = was.get(&img_id) else {
                continue;
            };
            for dest in dest_folders {
                if src_folders.contains(&dest) {
                    continue;
                }
                let mut raw: Option<Vec<u8>> = None;
                let mut last_err: Option<HttpError> = None;
                for src in src_folders {
                    let src_name = src.as_deref().unwrap_or(&self.account.id);
                    for attempt in 0..2 {
                        match self
                            .client
                            .download_image(&self.access_token, src_name, &img_id)
                        {
                            Ok(Some(bytes)) => {
                                raw = Some(bytes);
                                break;
                            }
                            Ok(None) => break,
                            Err(e) => {
                                let retryable = matches!(
                                    &e,
                                    HttpError::Unreachable(_)
                                        | HttpError::Status {
                                            status: 500..=599, ..
                                        }
                                );
                                last_err = Some(e);
                                if !retryable || attempt == 1 {
                                    break;
                                }
                            }
                        }
                    }
                    if raw.is_some() {
                        break;
                    }
                }
                let dest_name = dest.as_deref().unwrap_or(&self.account.id);
                let Some(bytes) = raw else {
                    if let Some(err) = last_err {
                        return Err(match err {
                            HttpError::Status { status, body } => {
                                format!("Could not move image {img_id} ({status}): {body}")
                            }
                            HttpError::Unreachable(_) => {
                                "Noticas could not be reached. Nothing was changed.".to_string()
                            }
                        });
                    }
                    if matches!(
                        self.client
                            .download_image(&self.access_token, dest_name, &img_id),
                        Ok(Some(_))
                    ) {
                        continue;
                    }
                    return Err(format!(
                        "Could not move picture {img_id} because it is not on the server yet. Nothing was changed."
                    ));
                };
                match self
                    .client
                    .upload_image(&self.access_token, dest_name, &img_id, &bytes)
                {
                    Ok(()) => {}
                    Err(HttpError::Status { status: 403, .. }) => {
                        return Err("Image storage is full, so the pictures can’t move with it. Nothing was changed.".to_string());
                    }
                    Err(_) => {
                        return Err("Noticas could not be reached. Nothing was changed.".to_string());
                    }
                }
            }
        }
        Ok(())
    }

    fn commit_workspace_target(
        &mut self,
        target: &WorkspaceCommitTarget<'_>,
        sync_notes: &mut Vec<String>,
        workspace_offline: &mut bool,
    ) -> Result<CommitWsResult, String> {
        let mut next_split = split_board(target.next_full).0;
        stamp_version(&mut next_split);

        let saved_rec = self.sync_record.clone();
        if self.sync_record.pending.is_none() || self.sync_record.base.is_none() {
            self.sync_record.base = self.sync_record.revision.clone().map(|rev| SyncBase {
                revision: rev,
                workspace: target.prev_split.clone(),
            });
        }
        self.sync_record.workspace = next_split;
        self.sync_record.pending = Some(random_uuid());

        if target.is_blocked {
            save_sync_record(target.folder, &self.account.id, &self.sync_record)?;
            *workspace_offline = true;
            sync_notes.push("Noticas could not be reached. The change is saved on this computer and uploads with the next command.".to_string());
            return Ok(CommitWsResult::OfflineBlocked);
        }

        for attempt in 0..2 {
            match upload_workspace_change(
                &self.client,
                &self.access_token,
                &self.account.id,
                &self.workspace_key,
                &mut self.sync_record,
            ) {
                Ok(()) => {
                    save_sync_record(target.folder, &self.account.id, &self.sync_record)?;
                    return Ok(CommitWsResult::Uploaded);
                }
                Err(WorkspaceUploadError::Http(HttpError::Status { status: 409, .. }))
                    if attempt == 0 =>
                {
                    match self
                        .client
                        .get_workspace_row(&self.access_token, &self.account.id)
                    {
                        Ok(Some(row)) => {
                            let crev = row
                                .get("revision")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string();
                            let cct = row
                                .get("ciphertext")
                                .and_then(|v| v.as_str())
                                .unwrap_or("");
                            let (cws, cgen) = decrypt_workspace_snapshot(
                                &self.workspace_key,
                                &self.account.id,
                                &crev,
                                cct,
                            )
                            .map_err(|e| {
                                self.sync_record = saved_rec.clone();
                                e.to_string()
                            })?;
                            if cgen < saved_rec.generation {
                                let local_gen = saved_rec.generation;
                                let backup_path =
                                    save_rollback_backup(target.folder, &saved_rec.workspace, false)?;
                                remove_workspace_kv_prefix(
                                    target.folder,
                                    &format!("{}.recovery.", sync_kv_key(&self.account.id)),
                                );
                                self.sync_record = SyncRecord {
                                    workspace: cws,
                                    revision: Some(crev),
                                    generation: cgen,
                                    pending: None,
                                    sent: None,
                                    base: None,
                                };
                                save_sync_record(
                                    target.folder,
                                    &self.account.id,
                                    &self.sync_record,
                                )?;
                                return Err(format!(
                                    "The cloud had an older snapshot of the workspace (generation {cgen}, local was {local_gen}), so this change was not applied. This computer's newer copy was saved in {backup_path} before adopting the cloud copy. Run the command again."
                                ));
                            }
                            if self.sync_record.revision.is_some()
                                && self.sync_record.base.is_none()
                            {
                                self.sync_record = SyncRecord {
                                    workspace: cws,
                                    revision: Some(crev),
                                    generation: self.sync_record.generation.max(cgen),
                                    pending: None,
                                    sent: None,
                                    base: None,
                                };
                                save_sync_record(
                                    target.folder,
                                    &self.account.id,
                                    &self.sync_record,
                                )?;
                                return Err("The workspace was changed on another device at the same moment, in a way that could not be combined. Nothing was changed here. Run the command again.".to_string());
                            }
                            let base_ws = self
                                .sync_record
                                .base
                                .as_ref()
                                .map(|b| b.workspace.clone())
                                .unwrap_or_else(|| initial_state(Some(&self.account.id)));
                            match merge_workspace(
                                &base_ws,
                                &self.sync_record.workspace,
                                &cws,
                                &HashMap::new(),
                                target.now,
                            ) {
                                MergeOutcome::Merged(merged) => {
                                    self.sync_record.workspace = merged;
                                    self.sync_record.revision = Some(crev.clone());
                                    self.sync_record.generation =
                                        self.sync_record.generation.max(cgen);
                                    self.sync_record.base = Some(SyncBase {
                                        revision: crev,
                                        workspace: cws,
                                    });
                                    continue;
                                }
                                _ => {
                                    self.sync_record = SyncRecord {
                                        workspace: cws,
                                        revision: Some(crev),
                                        generation: self.sync_record.generation.max(cgen),
                                        pending: None,
                                        sent: None,
                                        base: None,
                                    };
                                    save_sync_record(
                                        target.folder,
                                        &self.account.id,
                                        &self.sync_record,
                                    )?;
                                    return Err("The workspace was changed on another device at the same moment, in a way that could not be combined. Nothing was changed here. Run the command again.".to_string());
                                }
                            }
                        }
                        Ok(None) => {
                            self.sync_record = saved_rec;
                            if self.sync_record.revision.is_some() {
                                return Err(missing_cloud_workspace_error(
                                    target.folder,
                                    &self.sync_record.workspace,
                                    self.sync_record.generation,
                                ));
                            }
                            return Err("The workspace was changed on another device at the same moment, in a way that could not be combined. Nothing was changed here. Run the command again.".to_string());
                        }
                        Err(HttpError::Unreachable(_))
                        | Err(HttpError::Status {
                            status: 500..=599, ..
                        }) => {
                            save_sync_record(target.folder, &self.account.id, &self.sync_record)?;
                            *workspace_offline = true;
                            sync_notes.push("Noticas could not be reached. The change is saved on this computer and uploads with the next command.".to_string());
                            return Ok(CommitWsResult::OfflineTransient);
                        }
                        Err(HttpError::Status {
                            status: 401 | 403, ..
                        }) => {
                            self.sync_record = saved_rec;
                            return Err(
                                "Your sign-in has expired. Run `noticas login` to sign in."
                                    .to_string(),
                            );
                        }
                        Err(HttpError::Status { status, body }) => {
                            self.sync_record = saved_rec;
                            return Err(format!("Could not save workspace ({status}): {body}"));
                        }
                    }
                }
                Err(WorkspaceUploadError::Http(HttpError::Status { status: 409, .. })) => {
                    self.sync_record = saved_rec;
                    return Err("The workspace was changed on another device at the same moment, in a way that could not be combined. Nothing was changed here. Run the command again.".to_string());
                }
                Err(WorkspaceUploadError::Http(HttpError::Unreachable(_)))
                | Err(WorkspaceUploadError::Http(HttpError::Status {
                    status: 500..=599, ..
                })) => {
                    save_sync_record(target.folder, &self.account.id, &self.sync_record)?;
                    *workspace_offline = true;
                    sync_notes.push("Noticas could not be reached. The change is saved on this computer and uploads with the next command.".to_string());
                    return Ok(CommitWsResult::OfflineTransient);
                }
                Err(WorkspaceUploadError::Limit(msg)) | Err(WorkspaceUploadError::Local(msg)) => {
                    self.sync_record = saved_rec;
                    return Err(msg);
                }
                Err(WorkspaceUploadError::Http(HttpError::Status {
                    status: 401 | 403, ..
                })) => {
                    self.sync_record = saved_rec;
                    return Err(
                        "Your sign-in has expired. Run `noticas login` to sign in.".to_string(),
                    );
                }
                Err(WorkspaceUploadError::Http(HttpError::Status { status, body })) => {
                    self.sync_record = saved_rec;
                    return Err(format!("Could not save workspace ({status}): {body}"));
                }
            }
        }
        self.sync_record = saved_rec;
        Err("The workspace was changed on another device at the same moment, in a way that could not be combined. Nothing was changed here. Run the command again.".to_string())
    }

    pub fn commit(
        &mut self,
        folder: &Path,
        next_visible: Workspace,
        restoring: bool,
    ) -> Result<Option<String>, String> {
        if !self.synced {
            return Err("Noticas could not be reached. Nothing was changed.".to_string());
        }
        let scope = read_scope_config(folder)?;
        let prev_board = self.sync_record.workspace.clone();
        let prev_rems = pending_reminder_signature(&prev_board);

        let mut next_full = if restoring {
            restored_workspace(&next_visible, &prev_board).map_err(|e| e.to_string())?
        } else if scope.shared_lists {
            next_visible
        } else {
            with_shared_lists(&next_visible, &prev_board)?
        };

        assert_workspace_limits(&next_full).map_err(|e| e.to_string())?;
        if !validate_state(&next_full) {
            return Err("The workspace is not valid. Nothing was changed.".to_string());
        }

        if scope.shared_lists && !restoring {
            self.copy_moved_images(&prev_board, &next_full)?;
        }

        // Rolling pre-change backup
        let now = trusted_stamp(now_unix_ms());
        // With scope shared on, the copy from before a change keeps the shared lists too, as the apps' backups do.
        let pre_shared = if scope.shared_lists {
            shared_lists_for_backup(&prev_board)
        } else {
            Vec::new()
        };
        let pre_backup = serialize_backup_with_shared(&own_workspace(&prev_board), &pre_shared)
            .map_err(|e| e.to_string())?;
        let _ = save_rolling_backup(folder, None, &pre_backup, now);

        let ids_map = short_ids(&next_full);
        let store = FileRecordStore::new(folder);
        let mut sync_notes: Vec<String> = Vec::new();

        // Collect modified writable shared lists (never during backup restore or for view-only lists)
        let mut to_save: Vec<PendingSharedSave> = Vec::new();
        if scope.shared_lists && !restoring {
            for cat in &next_full.categories {
                for list in &cat.lists {
                    let Some(ref sid) = list.shared_id else {
                        continue;
                    };
                    if list.unavailable.is_some() {
                        continue;
                    }
                    let is_viewer = self
                        .shared_list_roles
                        .get(sid)
                        .map(|r| r == "viewer")
                        .unwrap_or(false)
                        || list
                            .shared
                            .as_ref()
                            .and_then(|s| s.get("viewer"))
                            .and_then(|v| v.as_bool())
                            == Some(true);
                    if is_viewer {
                        continue;
                    }
                    let (Some((lkey, epoch)), Some(prev_content)) = (
                        self.shared_list_keys.get(sid).cloned(),
                        self.shared_list_contents.get(sid).cloned(),
                    ) else {
                        continue;
                    };
                    let (save_key, save_epoch) = self
                        .shared_list_save_keys
                        .get(sid)
                        .cloned()
                        .unwrap_or_else(|| (lkey.clone(), epoch));
                    let list_trash: Vec<_> = next_full
                        .trash
                        .iter()
                        .filter(|e| e.shared.as_deref() == Some(sid.as_str()))
                        .cloned()
                        .collect();
                    let stamped = stamp_shared_list(Some(&prev_content), list, &list_trash, now);
                    if stamped == prev_content {
                        continue;
                    }
                    let row = self.shared_list_rows.get(sid);
                    let expected_rev = row
                        .and_then(|r| r.get("revision"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    let expected_gen = row
                        .and_then(|r| r.get("generation"))
                        .and_then(|v| v.as_u64())
                        .unwrap_or(1);
                    let floor = if in_shared_category(list) {
                        self.category_list_keys
                            .get(sid)
                            .and_then(|km| km.keys().filter_map(|k| k.parse::<i64>().ok()).min())
                            .unwrap_or(1)
                    } else {
                        list.shared
                            .as_ref()
                            .and_then(|s| s.get("epoch"))
                            .and_then(|v| v.as_i64())
                            .unwrap_or(epoch)
                    };
                    let short_lid = short_of(&ids_map, &list.id);
                    to_save.push(PendingSharedSave {
                        sid: sid.clone(),
                        short_lid,
                        row_key: lkey,
                        row_epoch: epoch,
                        save_key,
                        save_epoch,
                        floor,
                        prev_content,
                        stamped,
                        expected_rev,
                        expected_gen,
                    });
                }
            }
        }

        let prev_split = split_board(&prev_board).0;
        let mut initial_next_split = split_board(&next_full).0;
        stamp_version(&mut initial_next_split);
        let ws_initially_changed = restoring || prev_split != initial_next_split;

        let (ordered_targets, edges) =
            ordered_upload_targets(&prev_board, &next_full, &to_save, ws_initially_changed);
        let mut pending_map: HashMap<String, PendingSharedSave> =
            to_save.into_iter().map(|s| (s.sid.clone(), s)).collect();
        let mut blocked_downstream: HashSet<ContainerTarget> = HashSet::new();
        let mut workspace_offline = false;
        let mut workspace_dirty_from_overflow = false;
        let mut ws_uploaded_split: Option<Workspace> = None;
        let mut any_saved = false;

        for target in ordered_targets {
            match target {
                ContainerTarget::Shared(sid) => {
                    let Some(ps) = pending_map.remove(&sid) else {
                        continue;
                    };
                    let role = self.shared_list_roles.get(&sid).cloned();
                    if blocked_downstream.contains(&ContainerTarget::Shared(sid.clone())) {
                        let meta = SharedRecordMeta {
                            revision: &ps.expected_rev,
                            generation: ps.expected_gen,
                            epoch: ps.row_epoch,
                            role: &role,
                            key: &ps.row_key,
                        };
                        put_pending_shared_record(&store, &sid, &ps.prev_content, &ps.stamped, &meta);
                        sync_notes.push(format!(
                            "The change to the shared list {} is saved on this computer and uploads with the next command.",
                            ps.short_lid
                        ));
                        mark_downstream(
                            &edges,
                            &ContainerTarget::Shared(sid),
                            &mut blocked_downstream,
                        );
                        continue;
                    }
                    let save_req = SharedListSaveRequest {
                        sid: &sid,
                        short_lid: &ps.short_lid,
                        row_key: &ps.row_key,
                        row_epoch: ps.row_epoch,
                        save_key: &ps.save_key,
                        save_epoch: ps.save_epoch,
                        cat_list_keys: self.category_list_keys.get(&sid),
                        floor: ps.floor,
                        expected_rev: &ps.expected_rev,
                        expected_gen: ps.expected_gen,
                        base_for_merge: Some(&ps.prev_content),
                        to_upload: &ps.stamped,
                        orig_pending: &ps.stamped,
                        now,
                    };
                    match save_shared_list_with_retry(&self.client, &self.access_token, folder, &save_req) {
                        SharedSaveOutcome::Saved {
                            content,
                            revision,
                            generation,
                            epoch: saved_epoch,
                            key: saved_key,
                            overflow,
                            clashes,
                            ..
                        } => {
                            self.shared_list_contents
                                .insert(sid.clone(), content.clone());
                            self.shared_list_keys
                                .insert(sid.clone(), (saved_key.clone(), saved_epoch));
                            self.shared_list_save_keys
                                .insert(sid.clone(), (saved_key.clone(), saved_epoch));
                            let entry = self
                                .shared_list_rows
                                .entry(sid.clone())
                                .or_insert_with(|| json!({}));
                            if let Some(o) = entry.as_object_mut() {
                                o.insert("revision".to_string(), Value::String(revision.clone()));
                                o.insert("generation".to_string(), Value::from(generation));
                                o.insert("epoch".to_string(), Value::from(saved_epoch));
                            }
                            let meta = SharedRecordMeta {
                                revision: &revision,
                                generation,
                                epoch: saved_epoch,
                                role: &role,
                                key: &saved_key,
                            };
                            put_clean_shared_record(&store, &sid, &content, &meta);
                            if clashes > 0 {
                                sync_notes.push(format!(
                                    "Someone else changed the same item in the shared list {} while your edit was applying, so your text was kept in the trash to restore.",
                                    ps.short_lid
                                ));
                            }
                            let rescue = OverflowRescue {
                                sid: &sid,
                                short_lid: &ps.short_lid,
                                cloud_content: &content,
                                overflow: &overflow,
                                now,
                            };
                            if rescue_shared_overflow(folder, &rescue, &mut next_full, &mut sync_notes) {
                                workspace_dirty_from_overflow = true;
                            }
                            any_saved = true;
                        }
                        SharedSaveOutcome::LostAdoptCloud {
                            cloud,
                            revision,
                            generation,
                            epoch: adopted_ep,
                            key: adopted_key,
                            overflow,
                            backup_path,
                        } => {
                            self.shared_list_contents.insert(sid.clone(), cloud.clone());
                            let meta = SharedRecordMeta {
                                revision: &revision,
                                generation,
                                epoch: adopted_ep,
                                role: &role,
                                key: &adopted_key,
                            };
                            put_clean_shared_record(&store, &sid, &cloud, &meta);
                            let rescue = OverflowRescue {
                                sid: &sid,
                                short_lid: &ps.short_lid,
                                cloud_content: &cloud,
                                overflow: &overflow,
                                now,
                            };
                            if rescue_shared_overflow(folder, &rescue, &mut next_full, &mut sync_notes) {
                                let base_ref = ws_uploaded_split.as_ref().unwrap_or(&prev_split);
                                let ws_target = WorkspaceCommitTarget {
                                    folder,
                                    prev_split: base_ref,
                                    next_full: &next_full,
                                    is_blocked: false,
                                    now,
                                };
                                let _ = self.commit_workspace_target(
                                    &ws_target,
                                    &mut sync_notes,
                                    &mut workspace_offline,
                                );
                            }
                            let tail = if any_saved {
                                "Earlier changes in this command were already saved; check the board before retrying."
                            } else {
                                "Run the command again."
                            };
                            return Err(format!(
                                "The shared list {} was changed on another device at the same moment, in a way that could not be combined. This computer’s copy is in {backup_path}. {tail}",
                                ps.short_lid
                            ));
                        }
                        SharedSaveOutcome::PendingKept { message } => {
                            let meta = SharedRecordMeta {
                                revision: &ps.expected_rev,
                                generation: ps.expected_gen,
                                epoch: ps.row_epoch,
                                role: &role,
                                key: &ps.row_key,
                            };
                            put_pending_shared_record(&store, &sid, &ps.prev_content, &ps.stamped, &meta);
                            sync_notes.push(message);
                            mark_downstream(
                                &edges,
                                &ContainerTarget::Shared(sid),
                                &mut blocked_downstream,
                            );
                        }
                        SharedSaveOutcome::Refused42501 => {
                            store.remove(&sid);
                            let tail = if any_saved {
                                "Earlier changes in this command were saved, but remaining changes were not."
                            } else {
                                "Remaining changes were not saved."
                            };
                            return Err(format!(
                                "The server refused the change to the shared list {}, so it was not made. {tail}",
                                ps.short_lid
                            ));
                        }
                    }
                }
                ContainerTarget::Workspace => {
                    let ws_target = WorkspaceCommitTarget {
                        folder,
                        prev_split: &prev_split,
                        next_full: &next_full,
                        is_blocked: blocked_downstream.contains(&ContainerTarget::Workspace),
                        now,
                    };
                    let res = self.commit_workspace_target(
                        &ws_target,
                        &mut sync_notes,
                        &mut workspace_offline,
                    )?;
                    match res {
                        CommitWsResult::Uploaded => {
                            ws_uploaded_split = Some(self.sync_record.workspace.clone());
                            any_saved = true;
                        }
                        CommitWsResult::OfflineTransient | CommitWsResult::OfflineBlocked => {
                            mark_downstream(
                                &edges,
                                &ContainerTarget::Workspace,
                                &mut blocked_downstream,
                            );
                        }
                    }
                }
            }
        }

        if workspace_dirty_from_overflow {
            let base_split = ws_uploaded_split.as_ref().unwrap_or(&prev_split);
            let ws_target = WorkspaceCommitTarget {
                folder,
                prev_split: base_split,
                next_full: &next_full,
                is_blocked: false,
                now,
            };
            self.commit_workspace_target(&ws_target, &mut sync_notes, &mut workspace_offline)?;
        }

        // 3. Publish reminder schedule if reminders changed on the full board (own + shared lists)
        let next_rems = pending_reminder_signature(&next_full);
        if !workspace_offline && prev_rems != next_rems {
            self.publish_reminders_for(&next_full);
        }

        if sync_notes.is_empty() {
            Ok(None)
        } else {
            Ok(Some(sync_notes.join(" ")))
        }
    }

    fn publish_reminders_for(&self, board: &Workspace) {
        let Some(ref rev) = self.sync_record.revision else {
            return;
        };
        let schedule =
            seal_planned_reminders(&self.workspace_key, &self.account.id, board, now_unix_ms());
        let _ = self
            .client
            .replace_reminder_schedule(&self.access_token, rev, &schedule.entries);
    }
}
