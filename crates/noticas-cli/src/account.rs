use crate::files::{
    ensure_private_dir, read_scope_config, read_workspace_kv, remove_workspace_kv_prefix,
    save_rolling_backup, write_private_file, write_workspace_kv, FileRecordStore,
};
use crate::format::{short_ids, short_of, FormatAbout, UNAVAILABLE_MSG};
use crate::secrets::{SecretBackend, SecretStore};
use crate::supabase::{HttpError, ServerConfig, SupabaseClient};
use noticas_core::backup::{
    own_workspace, restored_workspace, serialize_backup, serialize_backup_with_shared,
    shared_lists_for_backup,
};
use noticas_core::crypto::{
    base64url, decrypt_image, decrypt_workspace_snapshot, derive_account_keys, encrypt_image,
    encrypt_workspace, from_base64url, is_uuid_lower, normalize_account_email,
    open_account_private_key, open_workspace_key, reminder_entry_id, seal_reminder,
    trust_saved_session, trusted_stamp,
};
use noticas_core::error::CoreError;
use noticas_core::model::{
    assert_workspace_limits, in_shared_category, initial_state, is_shared_category,
    is_shared_list, split_board, stamp_version, validate_state, Category, Item, List, TrashEntry,
    Workspace, LISTS_PER_CATEGORY_LIMIT,
};
use noticas_core::reminders::{now_unix_ms, reminder_moment_ms};
use noticas_core::seeded::{is_starter_image, random_uuid, ImageRef, STARTER_IMAGE_BYTES};
use noticas_core::shared_crypto::{
    decrypt_shared_category, decrypt_shared_list, encrypt_shared_list, export_list_key,
    import_list_key, open_list_grant, GrantKind, GrantSubject,
};
use noticas_core::shared_list::{
    merge_shared_list, read_shared_category, read_shared_list, stamp_shared_list,
};
use noticas_core::workspace_merge::{merge_workspace, MergeOutcome};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::path::Path;
use zeroize::Zeroizing;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AccountMeta {
    pub id: String,
    pub email: String,
    pub secrets: String,
    #[serde(rename = "supabaseUrl")]
    pub supabase_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncRecord {
    pub workspace: Workspace,
    pub revision: Option<String>,
    pub generation: u64,
    pub pending: Option<String>,
    pub sent: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base: Option<SyncBase>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncBase {
    pub revision: String,
    pub workspace: Workspace,
}

pub fn read_account(folder: &Path) -> Option<AccountMeta> {
    let text = fs::read_to_string(folder.join("account.json")).ok()?;
    serde_json::from_str(&text).ok()
}

pub fn forget_folder(folder: &Path) {
    if let Some(acc) = read_account(folder) {
        let store = SecretStore::new(folder, SecretBackend::from_str(&acc.secrets));
        for key in ["workspace-key", "session", "session-user", "session-code-verifier"] {
            let _ = store.remove(key);
        }
    }
    for name in ["account.json", "secrets.json", "scope.json"] {
        let _ = fs::remove_file(folder.join(name));
    }
    for dir in ["workspace", "lists", "backups"] {
        let _ = fs::remove_dir_all(folder.join(dir));
    }
}

pub fn sign_in(
    folder: &Path,
    config: &ServerConfig,
    email: &str,
    password: &str,
) -> Result<(AccountMeta, String), String> {
    let address = normalize_account_email(email);
    if address.is_empty() || password.is_empty() {
        return Err("Enter the email and password of your Noticas account.".to_string());
    }
    let derived = derive_account_keys(&address, password);
    let client = SupabaseClient::new(config);
    let session = match client.sign_in_with_password(&address, &derived.credential) {
        Ok(s) => s,
        Err(e) => {
            if e.is_unreachable() {
                return Err("Noticas could not be reached. Check your connection and try again.".to_string());
            }
            if let Some(j) = e.json_body() {
                if j.get("error_code").and_then(|v| v.as_str()) == Some("email_not_confirmed")
                    || j.get("code").and_then(|v| v.as_str()) == Some("email_not_confirmed")
                {
                    return Err("This account’s email is not confirmed yet. Finish creating the account in Noticas, then sign in here.".to_string());
                }
            }
            return Err("That email or password is not right.".to_string());
        }
    };

    let user = session.get("user").ok_or("That email or password is not right.")?;
    let user_id = user
        .get("id")
        .and_then(|v| v.as_str())
        .filter(|s| is_uuid_lower(s))
        .ok_or("That email or password is not right.")?;
    if user.get("is_anonymous").and_then(|v| v.as_bool()) == Some(true) {
        return Err("That email or password is not right.".to_string());
    }
    let meta = user.get("user_metadata").and_then(|v| v.as_object());
    let envelope = meta
        .and_then(|m| m.get("noticas_password_key"))
        .and_then(|v| v.as_str())
        .ok_or("The account’s notes could not be unlocked with that password. Sign in to Noticas in the app first.")?;
    let pw_email = meta
        .and_then(|m| m.get("noticas_password_email"))
        .and_then(|v| v.as_str())
        .map(normalize_account_email)
        .unwrap_or_else(|| address.clone());
    let ctx = format!("noticas.password.v1:{pw_email}");
    let ws_key = open_workspace_key(envelope, &derived.wrapping_key, &ctx)
        .map_err(|_| "The account’s notes could not be unlocked with that password. Sign in to Noticas in the app first.".to_string())?;

    if let Some(prev) = read_account(folder) {
        if prev.id != user_id || prev.supabase_url != config.supabase_url {
            forget_folder(folder);
        }
    }
    ensure_private_dir(folder)?;
    let store = SecretStore::choose(folder);
    store.set("workspace-key", &base64url(&*ws_key))?;
    store.set("session", &serde_json::to_string(&session).map_err(|e| e.to_string())?)?;

    let account = AccountMeta {
        id: user_id.to_string(),
        email: user
            .get("email")
            .and_then(|v| v.as_str())
            .unwrap_or(&address)
            .trim()
            .to_string(),
        secrets: store.backend().as_str().to_string(),
        supabase_url: config.supabase_url.clone(),
    };
    write_private_file(
        &folder.join("account.json"),
        &serde_json::to_string(&account).map_err(|e| e.to_string())?,
    )?;
    let key_kept_in = match store.backend() {
        SecretBackend::Keyring => "the desktop keyring".to_string(),
        SecretBackend::File => folder.join("secrets.json").to_string_lossy().into_owned(),
    };
    Ok((account, key_kept_in))
}

pub fn sign_out(folder: &Path, config: &ServerConfig) -> bool {
    let Some(acc) = read_account(folder) else {
        return false;
    };
    let store = SecretStore::new(folder, SecretBackend::from_str(&acc.secrets));
    if let Ok(Some(sess_raw)) = store.get("session") {
        if let Ok(sess) = serde_json::from_str::<Value>(&sess_raw) {
            if let Some(tok) = sess.get("access_token").and_then(|v| v.as_str()) {
                let client = SupabaseClient::new(config);
                let _ = client.sign_out(tok);
            }
        }
    }
    forget_folder(folder);
    true
}

pub struct OpenWorkspace {
    pub account: AccountMeta,
    pub client: SupabaseClient,
    pub access_token: String,
    pub workspace_key: Zeroizing<[u8; 32]>,
    pub sync_record: SyncRecord,
    pub synced: bool,
    pub shared_list_keys: HashMap<String, (Zeroizing<[u8; 32]>, i64)>,
    pub shared_list_save_keys: HashMap<String, (Zeroizing<[u8; 32]>, i64)>,
    pub category_list_keys: HashMap<String, HashMap<String, String>>,
    pub shared_list_rows: HashMap<String, Value>,
    pub shared_list_contents: HashMap<String, Value>,
    pub shared_list_roles: HashMap<String, String>,
    pub notices: Vec<String>,
}

fn sync_kv_key(owner: &str) -> String {
    format!("noticas.account.{owner}.sync.v1")
}

fn is_not_allowed_error(err: &HttpError) -> bool {
    if let Some(j) = err.json_body() {
        if j.get("code").and_then(|v| v.as_str()) == Some("42501") {
            return true;
        }
    }
    false
}

fn pending_reminder_signature(ws: &Workspace) -> Vec<(String, String, String, String, String)> {
    let now = now_unix_ms();
    let mut out = Vec::new();
    for cat in &ws.categories {
        for list in &cat.lists {
            for task in &list.tasks {
                if task.done {
                    continue;
                }
                let Some(ref rem) = task.reminder else { continue };
                let Some(due) = reminder_moment_ms(&rem.date, rem.time.as_deref()) else {
                    continue;
                };
                if due <= now {
                    continue;
                }
                out.push((
                    task.id.clone(),
                    task.title.clone(),
                    task.details.clone(),
                    rem.date.clone(),
                    rem.time.clone().unwrap_or_default(),
                ));
            }
        }
    }
    out
}

pub fn open_workspace(folder: &Path, config: &ServerConfig) -> Result<OpenWorkspace, String> {
    let account = read_account(folder)
        .ok_or_else(|| "You are not signed in. Run `noticas login` to sign in.".to_string())?;
    if account.supabase_url != config.supabase_url {
        return Err("This folder is signed in to another server. Run `noticas login` to sign in.".to_string());
    }
    let store = SecretStore::new(folder, SecretBackend::from_str(&account.secrets));
    let key_b64 = store
        .get("workspace-key")?
        .ok_or_else(|| "The workspace key is missing from this computer. Run `noticas login` to sign in.".to_string())?;
    let key_vec = from_base64url(&key_b64)
        .map_err(|_| "Your sign-in has expired. Run `noticas login` to sign in.".to_string())?;
    let key_arr: [u8; 32] = key_vec
        .try_into()
        .map_err(|_| "Your sign-in has expired. Run `noticas login` to sign in.".to_string())?;
    let workspace_key = Zeroizing::new(key_arr);

    let sess_raw = store
        .get("session")?
        .ok_or_else(|| "Your sign-in has expired. Run `noticas login` to sign in.".to_string())?;
    trust_saved_session(Some(&sess_raw));
    let mut session: Value = serde_json::from_str(&sess_raw)
        .map_err(|_| "Your sign-in has expired. Run `noticas login` to sign in.".to_string())?;
    if session.get("user").and_then(|u| u.get("id")).and_then(|v| v.as_str()) != Some(account.id.as_str()) {
        return Err("Your sign-in has expired. Run `noticas login` to sign in.".to_string());
    }

    let client = SupabaseClient::new(config);
    let now_sec = now_unix_ms() / 1000;
    let exp_sec = session
        .get("expires_at")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let mut reachable = true;
    if exp_sec > 0 && exp_sec <= now_sec + 90 {
        if let Some(rt) = session.get("refresh_token").and_then(|v| v.as_str()).map(|s| s.to_string()) {
            match client.refresh_token(&rt) {
                Ok(refreshed) => {
                    session = refreshed;
                    let s_str = serde_json::to_string(&session).map_err(|e| e.to_string())?;
                    trust_saved_session(Some(&s_str));
                    let _ = store.set("session", &s_str);
                }
                Err(e) if e.is_unreachable() => {
                    reachable = false;
                }
                Err(_) => {
                    return Err("Your sign-in has expired. Run `noticas login` to sign in.".to_string());
                }
            }
        }
    }

    let access_token = session
        .get("access_token")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let session_user = session.get("user").cloned().unwrap_or(Value::Null);

    let kv_key = sync_kv_key(&account.id);
    let local_rec: Option<SyncRecord> = read_workspace_kv(folder, &kv_key)
        .and_then(|s| serde_json::from_str(&s).ok());
    let mut notices = Vec::new();
    let mut synced = false;

    let mut sync_record = if reachable {
        match client.get_workspace_row(&access_token, &account.id) {
            Ok(Some(row)) => {
                synced = true;
                let cloud_rev = row.get("revision").and_then(|v| v.as_str()).unwrap_or("").to_string();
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
                        if rec.revision.as_deref() == Some(cloud_rev.as_str()) {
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
                            );
                            save_sync_record(folder, &account.id, &next_rec)?;
                            next_rec
                        } else {
                            let base_ws = rec
                                .base
                                .as_ref()
                                .map(|b| b.workspace.clone())
                                .unwrap_or_else(|| initial_state(Some(&account.id)));
                            match merge_workspace(&base_ws, &rec.workspace, &cloud_ws, &HashMap::new(), trusted_stamp(now_unix_ms())) {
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
                                    );
                                    save_sync_record(folder, &account.id, &next_rec)?;
                                    next_rec
                                }
                            }
                        }
                    }
                }
            }
            Ok(None) => {
                synced = true;
                let mut rec = local_rec.unwrap_or_else(|| SyncRecord {
                    workspace: noticas_core::model::initial_state(Some(&account.id)),
                    revision: None,
                    generation: 0,
                    pending: Some(random_uuid()),
                    sent: None,
                    base: None,
                });
                if rec.revision.is_none() {
                    match upload_workspace_change(&client, &access_token, &account.id, &workspace_key, &mut rec) {
                        Ok(()) => {}
                        Err(WorkspaceUploadError::Http(HttpError::Status { status: 401 | 403, .. })) => {
                            return Err("Your sign-in has expired. Run `noticas login` to sign in.".to_string());
                        }
                        Err(WorkspaceUploadError::Http(HttpError::Unreachable(_)))
                        | Err(WorkspaceUploadError::Http(HttpError::Status { status: 500..=599, .. }))
                        | Err(WorkspaceUploadError::Http(HttpError::Status { status: 409, .. })) => {
                            synced = false;
                        }
                        Err(WorkspaceUploadError::Http(HttpError::Status { status, body })) => {
                            return Err(format!("Noticas answered {status}: {body}"));
                        }
                        Err(WorkspaceUploadError::Limit(msg)) | Err(WorkspaceUploadError::Local(msg)) => {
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
            Err(HttpError::Status { status: 401 | 403, .. }) => {
                return Err("Your sign-in has expired. Run `noticas login` to sign in.".to_string());
            }
            Err(HttpError::Status { status, body }) => {
                return Err(format!("Noticas answered {status}: {body}"));
            }
        }
    } else {
        local_rec.ok_or_else(|| {
            "Noticas could not be reached. The workspace has not been downloaded to this computer yet.".to_string()
        })?
    };

    let mut shared_list_keys = HashMap::new();
    let mut shared_list_save_keys = HashMap::new();
    let mut category_list_keys = HashMap::new();
    let mut shared_list_rows = HashMap::new();
    let mut shared_list_contents = HashMap::new();
    let mut shared_list_roles = HashMap::new();
    let rescue_base = sync_record.base.clone().or_else(|| {
        sync_record.revision.as_ref().map(|rev| SyncBase {
            revision: rev.clone(),
            workspace: sync_record.workspace.clone(),
        })
    });
    let mut rescue_ws_changed = false;
    hydrate_shared_state(
        folder,
        &account,
        &client,
        &access_token,
        &session_user,
        &workspace_key,
        &mut sync_record.workspace,
        synced,
        &mut shared_list_keys,
        &mut shared_list_save_keys,
        &mut category_list_keys,
        &mut shared_list_rows,
        &mut shared_list_contents,
        &mut shared_list_roles,
        &mut notices,
        &mut rescue_ws_changed,
    );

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
        shared_list_keys,
        shared_list_save_keys,
        category_list_keys,
        shared_list_rows,
        shared_list_contents,
        shared_list_roles,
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

fn adopt_cloud_after_conflict(
    folder: &Path,
    owner: &str,
    local_ws: &Workspace,
    cloud_ws: Workspace,
    cloud_rev: String,
    generation: u64,
    notices: &mut Vec<String>,
) -> SyncRecord {
    let kv_key = sync_kv_key(owner);
    let backup_json = serialize_backup(&own_workspace(local_ws)).unwrap_or_default();
    let backup_path = save_rolling_backup(
        folder,
        Some("not-uploaded"),
        &backup_json,
        trusted_stamp(now_unix_ms()),
    )
    .map(|p| p.to_string_lossy().into_owned())
    .unwrap_or_default();
    notices.push(format!(
        "A change that an earlier command left waiting on this computer could not be combined with changes made on another device since, so it was not kept. Run that command again. This computer’s copy from before is in {backup_path}."
    ));
    remove_workspace_kv_prefix(folder, &format!("{kv_key}.recovery."));
    SyncRecord {
        workspace: cloud_ws,
        revision: Some(cloud_rev),
        generation,
        pending: None,
        sent: None,
        base: None,
    }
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
    let ct = encrypt_workspace(key, owner, &new_rev, &rec.workspace, next_gen).map_err(|e| match e {
        CoreError::WorkspaceLimit(_) => WorkspaceUploadError::Limit(e.to_string()),
        other => WorkspaceUploadError::Local(other.to_string()),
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
                    let cct = row
                        .get("ciphertext")
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    let (cws, cgen) = decrypt_workspace_snapshot(key, owner, &crev, cct)
                        .map_err(|e| e.to_string())?;
                    if rec.revision.is_some() && rec.base.is_none() {
                        *rec = adopt_cloud_after_conflict(
                            folder,
                            owner,
                            &rec.workspace,
                            cws,
                            crev,
                            rec.generation.max(cgen),
                            notices,
                        );
                        save_sync_record(folder, owner, rec)?;
                        return Ok(true);
                    }
                    let base_ws = rec
                        .base
                        .as_ref()
                        .map(|b| b.workspace.clone())
                        .unwrap_or_else(|| initial_state(Some(owner)));
                    match merge_workspace(&base_ws, &rec.workspace, &cws, &HashMap::new(), trusted_stamp(now_unix_ms())) {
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
                            );
                            save_sync_record(folder, owner, rec)?;
                            Ok(true)
                        }
                    }
                }
                Ok(None)
                | Err(HttpError::Unreachable(_))
                | Err(HttpError::Status { status: 500..=599, .. }) => {
                    save_sync_record(folder, owner, rec)?;
                    Ok(false)
                }
                Err(HttpError::Status {
                    status: 401 | 403,
                    ..
                }) => Err("Your sign-in has expired. Run `noticas login` to sign in.".to_string()),
                Err(HttpError::Status { status, body }) => {
                    Err(format!("Noticas answered {status}: {body}"))
                }
            }
        }
        Err(WorkspaceUploadError::Http(HttpError::Status {
            status: 401 | 403,
            ..
        })) => Err("Your sign-in has expired. Run `noticas login` to sign in.".to_string()),
        Err(WorkspaceUploadError::Http(HttpError::Unreachable(_)))
        | Err(WorkspaceUploadError::Http(HttpError::Status { status: 500..=599, .. })) => {
            save_sync_record(folder, owner, rec)?;
            Ok(false)
        }
        Err(WorkspaceUploadError::Http(HttpError::Status { status, body })) => {
            Err(format!("Noticas answered {status}: {body}"))
        }
        Err(WorkspaceUploadError::Limit(msg)) | Err(WorkspaceUploadError::Local(msg)) => Err(msg),
    }
}

#[allow(clippy::too_many_arguments)]
fn backup_list_as_not_uploaded(
    folder: &Path,
    name: &str,
    kind: Option<&str>,
    mut items: Vec<Item>,
    now: i64,
) -> String {
    let ids: HashSet<String> = items.iter().map(|i| i.id.clone()).collect();
    for item in &mut items {
        item.at = None;
        if let Some(ref pid) = item.parent_id {
            if !ids.contains(pid) {
                item.parent_id = None;
            }
        }
    }
    let list_name = if name.trim().is_empty() {
        "Shared list".to_string()
    } else {
        name.chars().take(40).collect()
    };
    let ws = Workspace {
        version: noticas_core::model::WORKSPACE_VERSION,
        selected_id: None,
        haptics: false,
        categories: vec![Category {
            id: random_uuid(),
            name: list_name.clone(),
            icon: None,
            shared_category_id: None,
            shared_category: None,
            sharing: None,
            lists: vec![List {
                id: random_uuid(),
                name: list_name,
                kind: kind.map(str::to_string),
                sort_order: None,
                tasks: items,
                shared_id: None,
                shared: None,
                reminders: None,
                sharing: None,
                unavailable: None,
                ..Default::default()
            }],
            ..Default::default()
        }],
        trash: Vec::new(),
        ..Default::default()
    };
    let raw = serialize_backup(&ws).unwrap_or_default();
    save_rolling_backup(folder, Some("not-uploaded"), &raw, now)
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default()
}

fn backup_shared_value_as_not_uploaded(
    folder: &Path,
    fallback_name: &str,
    content: &Value,
    now: i64,
) -> String {
    let name = content
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or(fallback_name);
    let kind = content
        .get("kind")
        .and_then(|v| v.as_str())
        .filter(|k| *k == "notes");
    let tasks: Vec<Item> = content
        .get("tasks")
        .cloned()
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default();
    backup_list_as_not_uploaded(folder, name, kind, tasks, now)
}

#[allow(clippy::too_many_arguments)]
fn rescue_shared_overflow(
    folder: &Path,
    sid: &str,
    short_lid: &str,
    cloud_content: &Value,
    overflow: &[Item],
    board: &mut Workspace,
    now: i64,
    notices: &mut Vec<String>,
) -> bool {
    if overflow.is_empty() {
        return false;
    }
    let mut clean_items: Vec<Item> = overflow.to_vec();
    let ids: HashSet<String> = clean_items.iter().map(|i| i.id.clone()).collect();
    let mut ptr_name = None;
    let mut ptr_reminders = None;
    let mut ptr_loc = None;
    for (ci, cat) in board.categories.iter().enumerate() {
        if let Some(li) = cat.lists.iter().position(|l| l.shared_id.as_deref() == Some(sid)) {
            ptr_name = Some(cat.lists[li].name.clone());
            ptr_reminders = cat.lists[li].reminders.clone();
            ptr_loc = Some((ci, li));
            break;
        }
    }
    let kind = cloud_content
        .get("kind")
        .and_then(|v| v.as_str())
        .filter(|k| *k == "notes")
        .map(str::to_string);
    let is_notes = kind.as_deref() == Some("notes");
    for item in &mut clean_items {
        item.at = None;
        if let Some(ref pid) = item.parent_id {
            if !ids.contains(pid) {
                item.parent_id = None;
            }
        }
        if !is_notes && item.reminder.is_none() {
            if let Some(ref rems) = ptr_reminders {
                if let Some(rval) = rems.get(&item.id) {
                    if let Ok(r) = serde_json::from_value(rval.clone()) {
                        item.reminder = Some(r);
                    }
                }
            }
        }
    }
    noticas_core::model::fit_to_list(is_notes, &mut clean_items, now);
    let list_name = ptr_name
        .filter(|n| !n.trim().is_empty())
        .or_else(|| {
            cloud_content
                .get("name")
                .and_then(|v| v.as_str())
                .map(str::to_string)
        })
        .filter(|n| !n.trim().is_empty())
        .unwrap_or_else(|| "Shared list".to_string());
    let count = clean_items.len();
    let beside = List {
        id: random_uuid(),
        name: list_name.clone(),
        kind: kind.clone(),
        sort_order: None,
        tasks: clean_items.clone(),
        shared_id: None,
        shared: None,
        reminders: None,
        sharing: None,
        unavailable: None,
        ..Default::default()
    };

    let snapshot = board.clone();
    if let Some((ci, li)) = ptr_loc {
        if let Some(cloud_tasks_val) = cloud_content.get("tasks") {
            if let Ok(mut cloud_tasks) = serde_json::from_value::<Vec<Item>>(cloud_tasks_val.clone())
            {
                if let Some(ref rems) = ptr_reminders {
                    for t in &mut cloud_tasks {
                        if let Some(rval) = rems.get(&t.id) {
                            if let Ok(r) = serde_json::from_value(rval.clone()) {
                                t.reminder = Some(r);
                            }
                        }
                    }
                }
                board.categories[ci].lists[li].tasks = cloud_tasks;
            }
        }
    }
    let clean_snapshot = board.clone();
    let mut placed = false;
    if let Some((ci, li)) = ptr_loc {
        if !is_shared_category(&board.categories[ci])
            && board.categories[ci].lists.len() < LISTS_PER_CATEGORY_LIMIT
        {
            board.categories[ci].lists.insert(li + 1, beside.clone());
            if assert_workspace_limits(board).is_ok() && validate_state(board) {
                placed = true;
            } else {
                *board = clean_snapshot.clone();
            }
        }
    }
    if !placed {
        for ci in 0..board.categories.len() {
            if !is_shared_category(&board.categories[ci])
                && board.categories[ci].lists.len() < LISTS_PER_CATEGORY_LIMIT
            {
                board.categories[ci].lists.push(beside.clone());
                if assert_workspace_limits(board).is_ok() && validate_state(board) {
                    placed = true;
                    break;
                }
                *board = clean_snapshot.clone();
            }
        }
    }
    if !placed {
        *board = snapshot;
    }
    if placed {
        notices.push(format!(
            "The shared list {short_lid} did not have room for {count} added item(s), so they were put in a personal list named “{list_name}” instead."
        ));
        true
    } else {
        let path = backup_list_as_not_uploaded(
            folder,
            &list_name,
            kind.as_deref(),
            clean_items,
            now,
        );
        notices.push(format!(
            "The shared list {short_lid} did not have room for {count} added item(s) and the workspace could not add another list, so they were saved in {path}."
        ));
        false
    }
}

#[allow(clippy::too_many_arguments)]
fn put_clean_shared_record(
    store: &FileRecordStore,
    sid: &str,
    content: &Value,
    revision: &str,
    generation: u64,
    epoch: i64,
    role: &Option<String>,
    key: &[u8; 32],
) {
    let prev_stamp = store.get(sid).map(|e| e.stamp);
    let _ = store.put(
        sid,
        json!({
            "content": content,
            "revision": revision,
            "generation": generation,
            "epoch": epoch,
            "role": role,
            "key": export_list_key(key),
        }),
        prev_stamp.as_deref(),
    );
}

#[allow(clippy::too_many_arguments)]
fn put_pending_shared_record(
    store: &FileRecordStore,
    sid: &str,
    prev_content: &Value,
    pending: &Value,
    revision: &str,
    generation: u64,
    epoch: i64,
    role: &Option<String>,
    key: &[u8; 32],
) {
    let prev_stamp = store.get(sid).map(|e| e.stamp);
    let _ = store.put(
        sid,
        json!({
            "content": prev_content,
            "base": prev_content,
            "pending": pending,
            "revision": revision,
            "generation": generation,
            "epoch": epoch,
            "role": role,
            "key": export_list_key(key),
        }),
        prev_stamp.as_deref(),
    );
}

enum SharedSaveOutcome {
    Saved {
        content: Value,
        revision: String,
        generation: u64,
        overflow: Vec<Item>,
        clashes: usize,
        retried: bool,
    },
    PendingKept {
        message: String,
    },
    Refused42501,
    LostAdoptCloud {
        cloud: Value,
        revision: String,
        generation: u64,
        epoch: i64,
        key: Zeroizing<[u8; 32]>,
        overflow: Vec<Item>,
        backup_path: String,
    },
}

#[allow(clippy::too_many_arguments)]
fn save_shared_list_with_retry(
    client: &SupabaseClient,
    token: &str,
    folder: &Path,
    sid: &str,
    short_lid: &str,
    row_key: &[u8; 32],
    row_epoch: i64,
    save_key: &[u8; 32],
    save_epoch: i64,
    cat_list_keys: Option<&HashMap<String, String>>,
    floor: i64,
    expected_rev: &str,
    expected_gen: u64,
    base_for_merge: Option<&Value>,
    to_upload: &Value,
    orig_pending: &Value,
    now: i64,
) -> SharedSaveOutcome {
    let waiting_note = format!(
        "The change to the shared list {short_lid} is saved on this computer and uploads with the next command."
    );
    let retry_later_note = format!(
        "The change to the shared list {short_lid} is saved on this computer, but the server did not take it now. It is tried again with the next command."
    );

    let new_rev = random_uuid();
    let Ok(pct) = encrypt_shared_list(save_key, sid, &new_rev, expected_gen + 1, save_epoch, to_upload) else {
        return SharedSaveOutcome::PendingKept {
            message: retry_later_note,
        };
    };
    match client.rpc(
        token,
        "noticas_save_shared_list",
        &json!({
            "p_id": sid,
            "p_expected_revision": expected_rev,
            "p_new_revision": new_rev,
            "p_epoch": save_epoch,
            "p_ciphertext": pct,
        }),
    ) {
        Ok(Value::Array(rows)) if rows.is_empty() => SharedSaveOutcome::Saved {
            content: to_upload.clone(),
            revision: new_rev,
            generation: expected_gen + 1,
            overflow: Vec::new(),
            clashes: 0,
            retried: false,
        },
        Ok(Value::Array(conflict_rows)) => {
            let crow = &conflict_rows[0];
            let crev = crow.get("revision").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let cct = crow.get("ciphertext").and_then(|v| v.as_str()).unwrap_or("");
            let cep = crow.get("epoch").and_then(|v| v.as_i64()).unwrap_or(row_epoch);
            let cgen = crow
                .get("generation")
                .and_then(|v| v.as_u64())
                .unwrap_or(expected_gen + 1);
            let ck: Option<Zeroizing<[u8; 32]>> = if cep == save_epoch {
                Some(Zeroizing::new(*save_key))
            } else if cep == row_epoch {
                Some(Zeroizing::new(*row_key))
            } else {
                cat_list_keys
                    .and_then(|km| km.get(&cep.to_string()))
                    .and_then(|ks| import_list_key(ks))
            };
            let Some(ref ck) = ck else {
                return SharedSaveOutcome::PendingKept {
                    message: retry_later_note,
                };
            };
            let Ok((raw_cloud, _)) = decrypt_shared_list(ck, sid, &crev, cep, cct, floor) else {
                return SharedSaveOutcome::PendingKept {
                    message: retry_later_note,
                };
            };
            let Ok(clean_cloud) = read_shared_list(&raw_cloud, now) else {
                return SharedSaveOutcome::PendingKept {
                    message: retry_later_note,
                };
            };
            let merged = merge_shared_list(base_for_merge, orig_pending, &clean_cloud, now);
            let clashes = merged.clashes.len();
            let Some(mc) = merged.content else {
                let backup_path =
                    backup_shared_value_as_not_uploaded(folder, short_lid, orig_pending, now);
                return SharedSaveOutcome::LostAdoptCloud {
                    cloud: clean_cloud,
                    revision: crev,
                    generation: cgen,
                    epoch: cep,
                    key: ck.clone(),
                    overflow: merged.overflow,
                    backup_path,
                };
            };
            if mc == clean_cloud && save_epoch <= cep {
                return SharedSaveOutcome::Saved {
                    content: clean_cloud,
                    revision: crev,
                    generation: cgen,
                    overflow: merged.overflow,
                    clashes,
                    retried: true,
                };
            }
            let rrev = random_uuid();
            let Ok(rct) = encrypt_shared_list(save_key, sid, &rrev, cgen + 1, save_epoch, &mc) else {
                return SharedSaveOutcome::PendingKept {
                    message: retry_later_note,
                };
            };
            match client.rpc(
                token,
                "noticas_save_shared_list",
                &json!({
                    "p_id": sid,
                    "p_expected_revision": crev,
                    "p_new_revision": rrev,
                    "p_epoch": save_epoch,
                    "p_ciphertext": rct,
                }),
            ) {
                Ok(Value::Array(rrows)) if rrows.is_empty() => SharedSaveOutcome::Saved {
                    content: mc,
                    revision: rrev,
                    generation: cgen + 1,
                    overflow: merged.overflow,
                    clashes,
                    retried: true,
                },
                Ok(_) => SharedSaveOutcome::PendingKept {
                    message: waiting_note,
                },
                Err(ref e) if is_not_allowed_error(e) => SharedSaveOutcome::Refused42501,
                Err(e) => SharedSaveOutcome::PendingKept {
                    message: if e.is_unreachable() {
                        waiting_note
                    } else {
                        retry_later_note
                    },
                },
            }
        }
        Ok(_) => SharedSaveOutcome::PendingKept {
            message: retry_later_note,
        },
        Err(ref e) if is_not_allowed_error(e) => SharedSaveOutcome::Refused42501,
        Err(e) => SharedSaveOutcome::PendingKept {
            message: if e.is_unreachable() {
                waiting_note
            } else {
                retry_later_note
            },
        },
    }
}

#[allow(clippy::too_many_arguments)]
fn hydrate_shared_state(
    folder: &Path,
    account: &AccountMeta,
    client: &SupabaseClient,
    token: &str,
    session_user: &Value,
    workspace_key: &[u8; 32],
    workspace: &mut Workspace,
    synced: bool,
    keys_out: &mut HashMap<String, (Zeroizing<[u8; 32]>, i64)>,
    save_keys_out: &mut HashMap<String, (Zeroizing<[u8; 32]>, i64)>,
    cat_list_keys_out: &mut HashMap<String, HashMap<String, String>>,
    rows_out: &mut HashMap<String, Value>,
    contents_out: &mut HashMap<String, Value>,
    roles_out: &mut HashMap<String, String>,
    notices: &mut Vec<String>,
    rescue_ws_changed: &mut bool,
) {
    let store = FileRecordStore::new(folder);
    let meta = session_user.get("user_metadata").and_then(|v| v.as_object());
    let my_pub = meta.and_then(|m| m.get("noticas_public_key")).and_then(|v| v.as_str());
    let my_priv = meta.and_then(|m| m.get("noticas_private_key")).and_then(|v| v.as_str());
    let my_secret = match (my_pub, my_priv) {
        (Some(p), Some(pr)) => open_account_private_key(workspace_key, p, pr).ok(),
        _ => None,
    };

    // 1. Hydrate shared categories first so we collect list keys and epochs from each category's content
    let mut category_list_keys: HashMap<String, HashMap<String, String>> = HashMap::new();
    let mut cat_epochs: HashMap<String, i64> = HashMap::new();
    let mut aside_lists: Vec<(String, List)> = Vec::new();
    for cat in &mut workspace.categories {
        let (Some(sc_id), Some(pin)) = (cat.shared_category_id.clone(), cat.shared_category.clone()) else {
            continue;
        };
        let rec_name = format!("category.{sc_id}");
        let cached = store.get(&rec_name).map(|e| e.record);
        let mut cat_content = cached.as_ref().and_then(|r| r.get("content")).cloned();
        let mut cat_epoch = cached
            .as_ref()
            .and_then(|r| r.get("epoch"))
            .and_then(|v| v.as_i64())
            .unwrap_or_else(|| pin.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1));

        if synced {
            let crow_q = format!("/rest/v1/noticas_shared_categories?id=eq.{sc_id}&select=id,owner_id,epoch,revision,generation,ciphertext");
            let mrow_q = format!("/rest/v1/noticas_category_members?category_id=eq.{sc_id}&user_id=eq.{}&select=category_id,user_id,epoch,role,wrapped_key,signature", account.id);
            if let Ok(Value::Array(crows)) = client.rest_get(token, &crow_q) {
                if let Some(crow) = crows.first() {
                    let epoch = crow.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1);
                    let floor = pin.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1);
                    let owner = pin.get("owner").and_then(|v| v.as_str()).unwrap_or("");
                    let signing_key = pin.get("signingKey").and_then(|v| v.as_str()).unwrap_or("");
                    let mut ckey: Option<Zeroizing<[u8; 32]>> = None;

                    if let Ok(Value::Array(mrows)) = client.rest_get(token, &mrow_q) {
                        if let Some(mrow) = mrows.first() {
                            if let (Some(sk), Some(mp)) = (my_secret.as_ref(), my_pub) {
                                let role = mrow.get("role").and_then(|v| v.as_str()).unwrap_or("editor");
                                let wk = mrow.get("wrapped_key").and_then(|v| v.as_str()).unwrap_or("");
                                let sig = mrow.get("signature").and_then(|v| v.as_str()).unwrap_or("");
                                let g_epoch = mrow.get("epoch").and_then(|v| v.as_i64()).unwrap_or(epoch);
                                let subj = GrantSubject {
                                    list_id: &sc_id,
                                    epoch: g_epoch,
                                    owner_id: owner,
                                    recipient_id: &account.id,
                                    recipient_public_key: mp,
                                    role,
                                    kind: GrantKind::Category,
                                };
                                if let Ok((k, _, _)) = open_list_grant(sk, signing_key, wk, sig, floor, &subj) {
                                    ckey = Some(k);
                                }
                            }
                        }
                    }
                    if ckey.is_none() {
                        if let Some(kstr) = cached.as_ref().and_then(|r| r.get("key")).and_then(|v| v.as_str()) {
                            ckey = import_list_key(kstr);
                        }
                    }
                    if let Some(k) = ckey {
                        let rev = crow.get("revision").and_then(|v| v.as_str()).unwrap_or("");
                        let ct = crow.get("ciphertext").and_then(|v| v.as_str()).unwrap_or("");
                        if let Ok((raw_val, gen)) = decrypt_shared_category(&k, &sc_id, rev, epoch, ct, floor) {
                            if let Ok(clean) = read_shared_category(&raw_val) {
                                cat_epoch = epoch;
                                cat_content = Some(clean.clone());
                                let prev_stamp = store.get(&rec_name).map(|e| e.stamp);
                                let _ = store.put(
                                    &rec_name,
                                    json!({
                                        "content": clean,
                                        "revision": rev,
                                        "generation": gen,
                                        "epoch": epoch,
                                        "key": export_list_key(&k),
                                    }),
                                    prev_stamp.as_deref(),
                                );
                            }
                        }
                    }
                }
            }
        }

        if let Some(ref cc) = cat_content {
            cat_epochs.insert(sc_id.clone(), cat_epoch);
            if let Some(name) = cc.get("name").and_then(|v| v.as_str()) {
                cat.name = name.to_string();
            }
            if let Some(ic) = cc.get("icon").and_then(|v| v.as_str()) {
                cat.icon = Some(ic.to_string());
            }
            if let Some(entries) = cc.get("lists").and_then(|v| v.as_array()) {
                let mut existing: HashMap<String, List> = HashMap::new();
                let mut personal_unpromoted: Vec<List> = Vec::new();
                for l in cat.lists.drain(..) {
                    if let Some(ref sid) = l.shared_id {
                        existing.insert(sid.clone(), l);
                    } else {
                        personal_unpromoted.push(l);
                    }
                }
                for entry in entries {
                    let Some(lid) = entry.get("id").and_then(|v| v.as_str()) else {
                        continue;
                    };
                    if let Some(keys_obj) = entry.get("keys").and_then(|v| v.as_object()) {
                        let mut kmap = HashMap::new();
                        for (ep, kv) in keys_obj {
                            if let Some(ks) = kv.as_str() {
                                kmap.insert(ep.clone(), ks.to_string());
                            }
                        }
                        category_list_keys.insert(lid.to_string(), kmap);
                    }
                    let list_ptr = existing.remove(lid).unwrap_or_else(|| List {
                        id: random_uuid(),
                        name: "Shared list".to_string(),
                        kind: None,
                        sort_order: None,
                        tasks: Vec::new(),
                        shared_id: Some(lid.to_string()),
                        shared: Some(json!({
                            "category": sc_id,
                            "owner": pin.get("owner").and_then(|v| v.as_str()).unwrap_or(""),
                            "signingKey": pin.get("signingKey").and_then(|v| v.as_str()).unwrap_or(""),
                            "epoch": cat_epoch,
                        })),
                        reminders: None,
                        sharing: None,
                        unavailable: None,
                        ..Default::default()
                    });
                    cat.lists.push(list_ptr);
                }
                let room = LISTS_PER_CATEGORY_LIMIT.saturating_sub(cat.lists.len());
                let mut overflow = if personal_unpromoted.len() > room {
                    personal_unpromoted.split_off(room)
                } else {
                    Vec::new()
                };
                cat.lists.extend(personal_unpromoted);
                for extra in overflow.drain(..) {
                    aside_lists.push((cat.id.clone(), extra));
                }
            }
        }
    }
    if !aside_lists.is_empty() {
        let now_aside = trusted_stamp(now_unix_ms());
        for (src_cat_id, list) in aside_lists {
            let mut placed = false;
            for target_cat in &mut workspace.categories {
                if !is_shared_category(target_cat)
                    && target_cat.lists.len() < LISTS_PER_CATEGORY_LIMIT
                {
                    target_cat.lists.push(list.clone());
                    placed = true;
                    break;
                }
            }
            if !placed {
                let entity = serde_json::to_value(&list).unwrap_or(Value::Null);
                workspace.trash.push(TrashEntry {
                    kind: "list".to_string(),
                    entity,
                    index: 0,
                    category_id: Some(src_cat_id),
                    list_id: None,
                    children: None,
                    deleted: Some(now_aside),
                    shared: None,
                    replaced: None,
                    ..Default::default()
                });
            }
        }
    }

    // 2. Collect all shared lists (standalone + inside shared categories)
    let ids_snapshot = short_ids(workspace);
    let mut shared_refs: Vec<(String, String, Value, bool)> = Vec::new();
    for cat in &workspace.categories {
        for list in &cat.lists {
            if let (Some(sid), Some(pin)) = (&list.shared_id, &list.shared) {
                shared_refs.push((list.id.clone(), sid.clone(), pin.clone(), in_shared_category(list)));
            }
        }
    }
    if shared_refs.is_empty() {
        return;
    }

    let now = trusted_stamp(now_unix_ms());
    let mut stuck_sids: HashSet<String> = HashSet::new();

    // What this computer kept of a shared list is used only when it reads as a shared list. The folder may hold
    // records another Noticas wrote, as the Node command line did, whose `pending` is a revision and not content:
    // sent as content, it once replaced every list of a shared category with `null`.
    let readable = |value: Option<&Value>| value.filter(|v| read_shared_list(v, now).is_ok()).cloned();
    for (board_list_id, sid, pin, in_cat) in &shared_refs {
        let cached = store.get(sid).map(|e| e.record);
        let mut content = readable(cached.as_ref().and_then(|r| r.get("content")));
        let mut cached_role = cached
            .as_ref()
            .and_then(|r| r.get("role"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        if cached_role.is_none()
            && pin.get("viewer").and_then(|v| v.as_bool()) == Some(true)
        {
            cached_role = Some("viewer".to_string());
        }
        let mut list_key: Option<Zeroizing<[u8; 32]>> = cached
            .as_ref()
            .and_then(|r| r.get("key"))
            .and_then(|v| v.as_str())
            .and_then(import_list_key);
        let mut epoch_val = cached
            .as_ref()
            .and_then(|r| r.get("epoch"))
            .and_then(|v| v.as_i64())
            .unwrap_or_else(|| pin.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1));

        let mut pending_content = readable(cached.as_ref().and_then(|r| r.get("pending")));

        if synced {
            let list_q = format!("/rest/v1/noticas_shared_lists?id=eq.{sid}&select=id,owner_id,epoch,revision,generation,ciphertext");
            if let Ok(Value::Array(lrows)) = client.rest_get(token, &list_q) {
                if let Some(lrow) = lrows.first() {
                    rows_out.insert(sid.clone(), lrow.clone());
                    let epoch = lrow.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1);
                    epoch_val = epoch;
                    let floor = pin.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1);
                    let owner = pin.get("owner").and_then(|v| v.as_str()).unwrap_or("");
                    let signing_key = pin.get("signingKey").and_then(|v| v.as_str()).unwrap_or("");

                    if *in_cat {
                        if let Some(kmap) = category_list_keys.get(sid) {
                            if let Some(ks) = kmap.get(&epoch.to_string()) {
                                if let Some(k) = import_list_key(ks) {
                                    list_key = Some(k);
                                }
                            }
                        }
                        if cached_role.is_none() {
                            cached_role = Some("editor".to_string());
                        }
                    } else {
                        let grant_q = format!("/rest/v1/noticas_list_members?list_id=eq.{sid}&user_id=eq.{}&select=list_id,user_id,epoch,role,wrapped_key,signature", account.id);
                        if let Ok(Value::Array(grows)) = client.rest_get(token, &grant_q) {
                            if let Some(grow) = grows.first() {
                                let role = grow.get("role").and_then(|v| v.as_str()).unwrap_or("editor");
                                cached_role = Some(role.to_string());
                                if let (Some(sk), Some(mp)) = (my_secret.as_ref(), my_pub) {
                                    let wk = grow.get("wrapped_key").and_then(|v| v.as_str()).unwrap_or("");
                                    let sig = grow.get("signature").and_then(|v| v.as_str()).unwrap_or("");
                                    let g_epoch = grow.get("epoch").and_then(|v| v.as_i64()).unwrap_or(epoch);
                                    let subj = GrantSubject {
                                        list_id: sid,
                                        epoch: g_epoch,
                                        owner_id: owner,
                                        recipient_id: &account.id,
                                        recipient_public_key: mp,
                                        role,
                                        kind: GrantKind::List,
                                    };
                                    if let Ok((k, _, _)) = open_list_grant(sk, signing_key, wk, sig, floor, &subj) {
                                        list_key = Some(k);
                                    }
                                }
                            }
                        }
                    }

                    if let Some(ref k) = list_key {
                        let rev = lrow.get("revision").and_then(|v| v.as_str()).unwrap_or("");
                        let ct = lrow.get("ciphertext").and_then(|v| v.as_str()).unwrap_or("");
                        let gen = lrow.get("generation").and_then(|v| v.as_u64()).unwrap_or(1);
                        let short = short_of(&ids_snapshot, board_list_id);
                        let (save_epoch, save_key) = if *in_cat {
                            let sc_id = pin.get("category").and_then(|v| v.as_str()).unwrap_or("");
                            let target_ep = cat_epochs.get(sc_id).copied().unwrap_or(epoch);
                            if target_ep > epoch {
                                if let Some(nk) = category_list_keys
                                    .get(sid)
                                    .and_then(|km| km.get(&target_ep.to_string()))
                                    .and_then(|ks| import_list_key(ks))
                                {
                                    (target_ep, nk)
                                } else {
                                    (epoch, k.clone())
                                }
                            } else {
                                (epoch, k.clone())
                            }
                        } else {
                            (epoch, k.clone())
                        };
                        save_keys_out.insert(sid.clone(), (save_key.clone(), save_epoch));

                        // First flush any pending local change from an earlier command
                        if let Some(pend) = pending_content.take() {
                            let cached_rev = cached
                                .as_ref()
                                .and_then(|r| r.get("revision"))
                                .and_then(|v| v.as_str());
                            let cached_gen = cached
                                .as_ref()
                                .and_then(|r| r.get("generation"))
                                .and_then(|v| v.as_u64())
                                .unwrap_or(0);
                            let cached_base = cached.as_ref().and_then(|r| r.get("base"));

                            let mut pre_overflow: Vec<Item> = Vec::new();
                            let mut to_upload = pend.clone();
                            let mut handled_already = false;

                            if cached_rev != Some(rev) && gen >= cached_gen {
                                let Ok((raw_cloud, _)) =
                                    decrypt_shared_list(k, sid, rev, epoch, ct, floor)
                                else {
                                    stuck_sids.insert(sid.clone());
                                    continue;
                                };
                                let Ok(clean_cloud) = read_shared_list(&raw_cloud, now) else {
                                    stuck_sids.insert(sid.clone());
                                    continue;
                                };
                                let pre_merged =
                                    merge_shared_list(cached_base, &pend, &clean_cloud, now);
                                if !pre_merged.clashes.is_empty() {
                                    notices.push(format!(
                                        "Someone else changed the same item in the shared list {short} while your edit was waiting, so your text was kept in the trash to restore."
                                    ));
                                }
                                match pre_merged.content {
                                    None => {
                                        let bpath = backup_shared_value_as_not_uploaded(
                                            folder, &short, &pend, now,
                                        );
                                        notices.push(format!(
                                            "The waiting change to the shared list {short} could not be combined with changes made since, so it was not kept. This computer’s copy is in {bpath}."
                                        ));
                                        if rescue_shared_overflow(
                                            folder,
                                            sid,
                                            &short,
                                            &clean_cloud,
                                            &pre_merged.overflow,
                                            workspace,
                                            now,
                                            notices,
                                        ) {
                                            *rescue_ws_changed = true;
                                        }
                                        put_clean_shared_record(
                                            &store,
                                            sid,
                                            &clean_cloud,
                                            rev,
                                            gen,
                                            epoch,
                                            &cached_role,
                                            k,
                                        );
                                        keys_out.insert(sid.clone(), (k.clone(), epoch));
                                        if let Some(r) = cached_role.clone() {
                                            roles_out.insert(sid.clone(), r);
                                        }
                                        contents_out.insert(sid.clone(), clean_cloud);
                                        handled_already = true;
                                    }
                                    Some(mc) if mc == clean_cloud && save_epoch <= epoch => {
                                        if rescue_shared_overflow(
                                            folder,
                                            sid,
                                            &short,
                                            &clean_cloud,
                                            &pre_merged.overflow,
                                            workspace,
                                            now,
                                            notices,
                                        ) {
                                            *rescue_ws_changed = true;
                                        }
                                        put_clean_shared_record(
                                            &store,
                                            sid,
                                            &clean_cloud,
                                            rev,
                                            gen,
                                            epoch,
                                            &cached_role,
                                            k,
                                        );
                                        keys_out.insert(sid.clone(), (k.clone(), epoch));
                                        if let Some(r) = cached_role.clone() {
                                            roles_out.insert(sid.clone(), r);
                                        }
                                        contents_out.insert(sid.clone(), clean_cloud);
                                        handled_already = true;
                                    }
                                    Some(mc) => {
                                        pre_overflow = pre_merged.overflow;
                                        to_upload = mc;
                                    }
                                }
                            }
                            if handled_already {
                                continue;
                            }

                            match save_shared_list_with_retry(
                                client,
                                token,
                                folder,
                                sid,
                                &short,
                                k,
                                epoch,
                                &save_key,
                                save_epoch,
                                category_list_keys.get(sid),
                                floor,
                                rev,
                                gen,
                                cached_base,
                                &to_upload,
                                &pend,
                                now,
                            ) {
                                SharedSaveOutcome::Saved {
                                    content: saved_c,
                                    revision: saved_rev,
                                    generation: saved_gen,
                                    overflow,
                                    clashes,
                                    retried,
                                } => {
                                    let final_overflow =
                                        if retried { overflow } else { pre_overflow };
                                    if clashes > 0 {
                                        notices.push(format!(
                                            "Someone else changed the same item in the shared list {short} while your edit was waiting, so your text was kept in the trash to restore."
                                        ));
                                    }
                                    if rescue_shared_overflow(
                                        folder,
                                        sid,
                                        &short,
                                        &saved_c,
                                        &final_overflow,
                                        workspace,
                                        now,
                                        notices,
                                    ) {
                                        *rescue_ws_changed = true;
                                    }
                                    let mut updated_row = lrow.clone();
                                    if let Some(o) = updated_row.as_object_mut() {
                                        o.insert("revision".to_string(), Value::String(saved_rev.clone()));
                                        o.insert("generation".to_string(), Value::from(saved_gen));
                                        o.insert("epoch".to_string(), Value::from(save_epoch));
                                    }
                                    rows_out.insert(sid.clone(), updated_row);
                                    put_clean_shared_record(
                                        &store,
                                        sid,
                                        &saved_c,
                                        &saved_rev,
                                        saved_gen,
                                        save_epoch,
                                        &cached_role,
                                        &save_key,
                                    );
                                    keys_out.insert(sid.clone(), (save_key.clone(), save_epoch));
                                    save_keys_out.insert(sid.clone(), (save_key, save_epoch));
                                    if let Some(r) = cached_role.clone() {
                                        roles_out.insert(sid.clone(), r);
                                    }
                                    contents_out.insert(sid.clone(), saved_c);
                                    continue;
                                }
                                SharedSaveOutcome::LostAdoptCloud {
                                    cloud,
                                    revision: saved_rev,
                                    generation: saved_gen,
                                    epoch: adopted_ep,
                                    key: adopted_key,
                                    overflow,
                                    backup_path,
                                } => {
                                    notices.push(format!(
                                        "The waiting change to the shared list {short} could not be combined with changes made since, so it was not kept. This computer’s copy is in {backup_path}."
                                    ));
                                    if rescue_shared_overflow(
                                        folder,
                                        sid,
                                        &short,
                                        &cloud,
                                        &overflow,
                                        workspace,
                                        now,
                                        notices,
                                    ) {
                                        *rescue_ws_changed = true;
                                    }
                                    let mut updated_row = lrow.clone();
                                    if let Some(o) = updated_row.as_object_mut() {
                                        o.insert("revision".to_string(), Value::String(saved_rev.clone()));
                                        o.insert("generation".to_string(), Value::from(saved_gen));
                                        o.insert("epoch".to_string(), Value::from(adopted_ep));
                                    }
                                    rows_out.insert(sid.clone(), updated_row);
                                    put_clean_shared_record(
                                        &store,
                                        sid,
                                        &cloud,
                                        &saved_rev,
                                        saved_gen,
                                        adopted_ep,
                                        &cached_role,
                                        &adopted_key,
                                    );
                                    keys_out.insert(sid.clone(), (adopted_key, adopted_ep));
                                    if let Some(r) = cached_role.clone() {
                                        roles_out.insert(sid.clone(), r);
                                    }
                                    contents_out.insert(sid.clone(), cloud);
                                    continue;
                                }
                                SharedSaveOutcome::PendingKept { .. } => {
                                    // Preserve existing pending + base record untouched and mark list unavailable
                                    stuck_sids.insert(sid.clone());
                                    continue;
                                }
                                SharedSaveOutcome::Refused42501 => {
                                    store.remove(sid);
                                    notices.push(format!(
                                        "The server refused the changes to the shared list {short} that earlier commands left waiting on this computer, so they are not in the list. The list is read again with the next command."
                                    ));
                                }
                            }
                        }

                        // The server's copy decides: one that can't be opened or read leaves the list unavailable,
                        // never shown or saved from what this computer kept.
                        content = None;
                        if let Ok((raw_val, dgen)) = decrypt_shared_list(k, sid, rev, epoch, ct, floor) {
                            if let Ok(clean) = read_shared_list(&raw_val, now) {
                                keys_out.insert(sid.clone(), (k.clone(), epoch));
                                content = Some(clean.clone());
                                put_clean_shared_record(
                                    &store,
                                    sid,
                                    &clean,
                                    rev,
                                    dgen,
                                    epoch,
                                    &cached_role,
                                    k,
                                );
                            }
                        }
                    }
                }
            }
        }

        if let Some(k) = list_key {
            keys_out.entry(sid.clone()).or_insert((k.clone(), epoch_val));
            if *in_cat {
                let sc_id = pin.get("category").and_then(|v| v.as_str()).unwrap_or("");
                let target_ep = cat_epochs.get(sc_id).copied().unwrap_or(epoch_val);
                if target_ep > epoch_val {
                    if let Some(nk) = category_list_keys
                        .get(sid)
                        .and_then(|km| km.get(&target_ep.to_string()))
                        .and_then(|ks| import_list_key(ks))
                    {
                        save_keys_out.entry(sid.clone()).or_insert((nk, target_ep));
                    }
                }
            }
            save_keys_out.entry(sid.clone()).or_insert((k, epoch_val));
        }
        if let Some(r) = cached_role {
            roles_out.insert(sid.clone(), r);
        }
        if !stuck_sids.contains(sid) {
            if let Some(c) = content {
                contents_out.insert(sid.clone(), c);
            }
        }
    }
    *cat_list_keys_out = category_list_keys;

    // 3. Populate hydrated list tasks/name/kind and surface shared-list deleted items into board trash
    let mut shared_trash: Vec<TrashEntry> = Vec::new();
    for cat in &mut workspace.categories {
        let cat_id = cat.id.clone();
        for list in &mut cat.lists {
            if let Some(ref sid) = list.shared_id {
                if stuck_sids.contains(sid) {
                    list.tasks = Vec::new();
                    list.unavailable = Some(UNAVAILABLE_MSG.to_string());
                    continue;
                }
                if let Some(content) = contents_out.get(sid) {
                    if let Some(name) = content.get("name").and_then(|v| v.as_str()) {
                        list.name = name.to_string();
                    }
                    list.kind = content.get("kind").and_then(|v| v.as_str()).map(|s| s.to_string());
                    if let Some(tasks_val) = content.get("tasks") {
                        if let Ok(mut tasks) = serde_json::from_value::<Vec<noticas_core::model::Item>>(tasks_val.clone()) {
                            if let Some(ref rems) = list.reminders {
                                for task in &mut tasks {
                                    if let Some(rval) = rems.get(&task.id) {
                                        if let Ok(r) = serde_json::from_value(rval.clone()) {
                                            task.reminder = Some(r);
                                        }
                                    }
                                }
                            }
                            list.tasks = tasks;
                        }
                    }
                    if let Some(del_arr) = content.get("trash").and_then(|v| v.as_array()) {
                        for d in del_arr {
                            if let Some(ent) = d.get("entity") {
                                let children = d
                                    .get("children")
                                    .and_then(|c| serde_json::from_value(c.clone()).ok());
                                let deleted = d.get("deleted").and_then(|v| v.as_i64());
                                let index = d.get("index").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
                                shared_trash.push(TrashEntry {
                                    kind: "task".to_string(),
                                    entity: ent.clone(),
                                    index,
                                    category_id: Some(cat_id.clone()),
                                    list_id: Some(list.id.clone()),
                                    children,
                                    deleted,
                                    shared: Some(sid.clone()),
                                    replaced: d.get("replaced").cloned(),
                                    ..Default::default()
                                });
                            }
                        }
                    }
                    list.unavailable = None;
                } else {
                    list.tasks = Vec::new();
                    list.unavailable = Some(UNAVAILABLE_MSG.to_string());
                }
            }
        }
    }
    if !shared_trash.is_empty() {
        workspace.trash.retain(|e| e.shared.is_none());
        workspace.trash.extend(shared_trash);
        workspace.trash.sort_by_key(|e| e.deleted.unwrap_or(0));
    }
}

pub fn without_shared_lists(ws: &Workspace) -> Workspace {
    let mut out = ws.clone();
    out.categories.retain(|c| !is_shared_category(c));
    for cat in &mut out.categories {
        cat.lists.retain(|l| !is_shared_list(l));
    }
    out.trash.retain(|e| e.shared.is_none());
    out
}

pub fn with_shared_lists(edited: &Workspace, full: &Workspace) -> Result<Workspace, String> {
    let mut out = edited.clone();
    for orig_cat in &full.categories {
        if is_shared_category(orig_cat) {
            continue;
        }
        let hidden_shared: Vec<(usize, List)> = orig_cat
            .lists
            .iter()
            .enumerate()
            .filter(|(_, l)| is_shared_list(l))
            .map(|(i, l)| (i, l.clone()))
            .collect();
        if hidden_shared.is_empty() {
            continue;
        }
        let Some(target_cat) = out.categories.iter_mut().find(|c| c.id == orig_cat.id) else {
            return Err(format!(
                "“{}” holds a list you share with other people, so it can’t be deleted here. Move the shared list to another category in the Noticas app first.",
                orig_cat.name
            ));
        };
        if target_cat.lists.len() + hidden_shared.len() > LISTS_PER_CATEGORY_LIMIT {
            return Err(format!(
                "“{}” has no room for another list: it also holds the lists you share with other people, which aren’t shown here.",
                target_cat.name
            ));
        }
        for (idx, list) in hidden_shared {
            let pos = idx.min(target_cat.lists.len());
            target_cat.lists.insert(pos, list);
        }
    }
    for (ci, orig_cat) in full.categories.iter().enumerate() {
        if is_shared_category(orig_cat) {
            let pos = ci.min(out.categories.len());
            out.categories.insert(pos, orig_cat.clone());
        }
    }
    for entry in &full.trash {
        if entry.shared.is_some() {
            out.trash.push(entry.clone());
        }
    }
    stamp_version(&mut out);
    assert_workspace_limits(&out).map_err(|e| e.to_string())?;
    if !validate_state(&out) {
        return Err("The workspace is not valid. Nothing was changed.".to_string());
    }
    Ok(out)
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

    pub fn visible_workspace(&self, folder: &Path) -> Workspace {
        let scope = read_scope_config(folder);
        if scope.shared_lists {
            self.sync_record.workspace.clone()
        } else {
            without_shared_lists(&self.sync_record.workspace)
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

    pub fn download_image_bytes(&self, list_shared_id: Option<&str>, img: &ImageRef) -> Result<Option<Vec<u8>>, String> {
        if is_starter_image(img) {
            return Ok(Some(STARTER_IMAGE_BYTES.to_vec()));
        }
        if !self.synced {
            return Err("Noticas could not be reached. The images are kept on the server.".to_string());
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
            Err(HttpError::Status { status, body }) => Err(format!("Could not download image ({status}): {body}")),
        }
    }

    pub fn upload_image_bytes(&self, list_shared_id: Option<&str>, img: &ImageRef, plain: &[u8]) -> Result<(), String> {
        if is_starter_image(img) {
            return Ok(());
        }
        if !self.synced {
            return Err("Noticas could not be reached. Nothing was changed.".to_string());
        }
        let enc = encrypt_image(img, plain).map_err(|e| e.to_string())?;
        let folder = list_shared_id.unwrap_or(&self.account.id);
        match self.client.upload_image(&self.access_token, folder, &img.id, &enc) {
            Ok(()) => Ok(()),
            Err(HttpError::Status { status: 403, .. }) => {
                Err("Image storage is full. Nothing was restored.".to_string())
            }
            Err(HttpError::Unreachable(_)) | Err(HttpError::Status { status: 500..=599, .. }) => {
                Err("Noticas could not be reached. Nothing was changed.".to_string())
            }
            Err(HttpError::Status { status, body }) => Err(format!("Could not upload image ({status}): {body}")),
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
                        match self.client.download_image(&self.access_token, src_name, &img_id) {
                            Ok(Some(bytes)) => {
                                raw = Some(bytes);
                                break;
                            }
                            Ok(None) => break,
                            Err(e) => {
                                let retryable = matches!(
                                    &e,
                                    HttpError::Unreachable(_) | HttpError::Status { status: 500..=599, .. }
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
                    if matches!(self.client.download_image(&self.access_token, dest_name, &img_id), Ok(Some(_))) {
                        continue;
                    }
                    return Err(format!(
                        "Could not move picture {img_id} because it is not on the server yet. Nothing was changed."
                    ));
                };
                match self.client.upload_image(&self.access_token, dest_name, &img_id, &bytes) {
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

    #[allow(clippy::too_many_arguments)]
    fn commit_workspace_target(
        &mut self,
        folder: &Path,
        prev_split: &Workspace,
        next_full: &Workspace,
        is_blocked: bool,
        now: i64,
        sync_notes: &mut Vec<String>,
        workspace_offline: &mut bool,
    ) -> Result<CommitWsResult, String> {
        let mut next_split = split_board(next_full).0;
        stamp_version(&mut next_split);

        let saved_rec = self.sync_record.clone();
        if self.sync_record.pending.is_none() || self.sync_record.base.is_none() {
            self.sync_record.base = self.sync_record.revision.clone().map(|rev| SyncBase {
                revision: rev,
                workspace: prev_split.clone(),
            });
        }
        self.sync_record.workspace = next_split;
        self.sync_record.pending = Some(random_uuid());

        if is_blocked {
            save_sync_record(folder, &self.account.id, &self.sync_record)?;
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
                    save_sync_record(folder, &self.account.id, &self.sync_record)?;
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
                            if self.sync_record.revision.is_some() && self.sync_record.base.is_none()
                            {
                                self.sync_record = SyncRecord {
                                    workspace: cws,
                                    revision: Some(crev),
                                    generation: self.sync_record.generation.max(cgen),
                                    pending: None,
                                    sent: None,
                                    base: None,
                                };
                                save_sync_record(folder, &self.account.id, &self.sync_record)?;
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
                                now,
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
                                        folder,
                                        &self.account.id,
                                        &self.sync_record,
                                    )?;
                                    return Err("The workspace was changed on another device at the same moment, in a way that could not be combined. Nothing was changed here. Run the command again.".to_string());
                                }
                            }
                        }
                        Ok(None) => {
                            self.sync_record = saved_rec;
                            return Err("The workspace was changed on another device at the same moment, in a way that could not be combined. Nothing was changed here. Run the command again.".to_string());
                        }
                        Err(HttpError::Unreachable(_))
                        | Err(HttpError::Status {
                            status: 500..=599, ..
                        }) => {
                            save_sync_record(folder, &self.account.id, &self.sync_record)?;
                            *workspace_offline = true;
                            sync_notes.push("Noticas could not be reached. The change is saved on this computer and uploads with the next command.".to_string());
                            return Ok(CommitWsResult::OfflineTransient);
                        }
                        Err(HttpError::Status {
                            status: 401 | 403, ..
                        }) => {
                            self.sync_record = saved_rec;
                            return Err("Your sign-in has expired. Run `noticas login` to sign in.".to_string());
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
                    save_sync_record(folder, &self.account.id, &self.sync_record)?;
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

    pub fn commit(&mut self, folder: &Path, next_visible: Workspace, restoring: bool) -> Result<Option<String>, String> {
        if !self.synced {
            return Err("Noticas could not be reached. Nothing was changed.".to_string());
        }
        let scope = read_scope_config(folder);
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
        let pre_shared = if scope.shared_lists { shared_lists_for_backup(&prev_board) } else { Vec::new() };
        let pre_backup = serialize_backup_with_shared(&own_workspace(&prev_board), &pre_shared).map_err(|e| e.to_string())?;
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
                    let floor = list
                        .shared
                        .as_ref()
                        .and_then(|s| s.get("epoch"))
                        .and_then(|v| v.as_i64())
                        .unwrap_or(epoch);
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

        for target in ordered_targets {
            match target {
                ContainerTarget::Shared(sid) => {
                    let Some(ps) = pending_map.remove(&sid) else {
                        continue;
                    };
                    let role = self.shared_list_roles.get(&sid).cloned();
                    if blocked_downstream.contains(&ContainerTarget::Shared(sid.clone())) {
                        put_pending_shared_record(
                            &store,
                            &sid,
                            &ps.prev_content,
                            &ps.stamped,
                            &ps.expected_rev,
                            ps.expected_gen,
                            ps.row_epoch,
                            &role,
                            &ps.row_key,
                        );
                        sync_notes.push(format!(
                            "The change to the shared list {} is saved on this computer and uploads with the next command.",
                            ps.short_lid
                        ));
                        mark_downstream(&edges, &ContainerTarget::Shared(sid), &mut blocked_downstream);
                        continue;
                    }
                    match save_shared_list_with_retry(
                        &self.client,
                        &self.access_token,
                        folder,
                        &sid,
                        &ps.short_lid,
                        &ps.row_key,
                        ps.row_epoch,
                        &ps.save_key,
                        ps.save_epoch,
                        self.category_list_keys.get(&sid),
                        ps.floor,
                        &ps.expected_rev,
                        ps.expected_gen,
                        Some(&ps.prev_content),
                        &ps.stamped,
                        &ps.stamped,
                        now,
                    ) {
                        SharedSaveOutcome::Saved {
                            content,
                            revision,
                            generation,
                            overflow,
                            clashes,
                            ..
                        } => {
                            self.shared_list_contents.insert(sid.clone(), content.clone());
                            self.shared_list_keys.insert(sid.clone(), (ps.save_key.clone(), ps.save_epoch));
                            self.shared_list_save_keys.insert(sid.clone(), (ps.save_key.clone(), ps.save_epoch));
                            let entry = self
                                .shared_list_rows
                                .entry(sid.clone())
                                .or_insert_with(|| json!({}));
                            if let Some(o) = entry.as_object_mut() {
                                o.insert("revision".to_string(), Value::String(revision.clone()));
                                o.insert("generation".to_string(), Value::from(generation));
                                o.insert("epoch".to_string(), Value::from(ps.save_epoch));
                            }
                            put_clean_shared_record(
                                &store,
                                &sid,
                                &content,
                                &revision,
                                generation,
                                ps.save_epoch,
                                &role,
                                &ps.save_key,
                            );
                            if clashes > 0 {
                                sync_notes.push(format!(
                                    "Someone else changed the same item in the shared list {} while your edit was applying, so your text was kept in the trash to restore.",
                                    ps.short_lid
                                ));
                            }
                            if rescue_shared_overflow(
                                folder,
                                &sid,
                                &ps.short_lid,
                                &content,
                                &overflow,
                                &mut next_full,
                                now,
                                &mut sync_notes,
                            ) {
                                workspace_dirty_from_overflow = true;
                            }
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
                            put_clean_shared_record(
                                &store,
                                &sid,
                                &cloud,
                                &revision,
                                generation,
                                adopted_ep,
                                &role,
                                &adopted_key,
                            );
                            if rescue_shared_overflow(
                                folder,
                                &sid,
                                &ps.short_lid,
                                &cloud,
                                &overflow,
                                &mut next_full,
                                now,
                                &mut sync_notes,
                            ) {
                                let base_ref = ws_uploaded_split.as_ref().unwrap_or(&prev_split);
                                let _ = self.commit_workspace_target(
                                    folder,
                                    base_ref,
                                    &next_full,
                                    false,
                                    now,
                                    &mut sync_notes,
                                    &mut workspace_offline,
                                );
                            }
                            return Err(format!(
                                "The shared list {} was changed on another device at the same moment, in a way that could not be combined. This computer’s copy is in {backup_path}. Run the command again.",
                                ps.short_lid
                            ));
                        }
                        SharedSaveOutcome::PendingKept { message } => {
                            put_pending_shared_record(
                                &store,
                                &sid,
                                &ps.prev_content,
                                &ps.stamped,
                                &ps.expected_rev,
                                ps.expected_gen,
                                ps.row_epoch,
                                &role,
                                &ps.row_key,
                            );
                            sync_notes.push(message);
                            mark_downstream(
                                &edges,
                                &ContainerTarget::Shared(sid),
                                &mut blocked_downstream,
                            );
                        }
                        SharedSaveOutcome::Refused42501 => {
                            store.remove(&sid);
                            return Err(format!(
                                "The server refused the change to the shared list {}, so it was not made. Anything else the command changed was saved.",
                                ps.short_lid
                            ));
                        }
                    }
                }
                ContainerTarget::Workspace => {
                    let res = self.commit_workspace_target(
                        folder,
                        &prev_split,
                        &next_full,
                        blocked_downstream.contains(&ContainerTarget::Workspace),
                        now,
                        &mut sync_notes,
                        &mut workspace_offline,
                    )?;
                    match res {
                        CommitWsResult::Uploaded => {
                            ws_uploaded_split = Some(self.sync_record.workspace.clone());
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
            self.commit_workspace_target(
                folder,
                base_split,
                &next_full,
                false,
                now,
                &mut sync_notes,
                &mut workspace_offline,
            )?;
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
        let now = now_unix_ms();
        let Some(ref rev) = self.sync_record.revision else {
            return;
        };
        let mut entries = Vec::new();
        for cat in &board.categories {
            for list in &cat.lists {
                for task in &list.tasks {
                    if task.done {
                        continue;
                    }
                    let Some(ref rem) = task.reminder else { continue };
                    let Some(due) = reminder_moment_ms(&rem.date, rem.time.as_deref()) else {
                        continue;
                    };
                    if due <= now {
                        continue;
                    }
                    let time_str = rem.time.as_deref().unwrap_or("");
                    let eid = reminder_entry_id(&task.id, &rem.date, time_str);
                    let payload_json = serde_json::to_vec(&json!({
                        "title": task.title,
                        "body": task.details.chars().take(120).collect::<String>(),
                        "task": task.id,
                        "date": rem.date,
                        "time": time_str,
                    }))
                    .unwrap_or_default();
                    if let Ok(sealed) = seal_reminder(&self.workspace_key, &self.account.id, &eid, due, &payload_json) {
                        entries.push(json!({ "id": eid, "due": due, "payload": sealed }));
                    }
                }
            }
        }
        let _ = self.client.rpc(
            &self.access_token,
            "noticas_replace_reminder_schedule",
            &json!({ "p_revision": rev, "p_reminders": entries }),
        );
    }
}
