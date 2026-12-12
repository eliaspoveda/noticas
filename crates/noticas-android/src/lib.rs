mod http;
mod jni_abi;

use crate::http::{HttpError, SupabaseClient};
use crate::jni_abi::{
    make_jbytes, make_jstring, read_jbytes, read_jstring, JBoolean, JByteArray, JClass, JInt,
    JLong, JString, JniEnv,
};
use noticas_core::backup::{
    create_backup_file, own_workspace, parse_backup, read_backup_file, restored_workspace,
};
use noticas_core::crypto::{
    base64url, decrypt_image, decrypt_workspace_snapshot, derive_account_keys, encrypt_image,
    encrypt_workspace, from_base64url, import_recovery_code, is_uuid_lower, new_account_key_pair,
    new_recovery_code, new_signing_key_pair, new_workspace_key, normalize_account_email,
    open_account_private_key, open_workspace_key, reminder_entry_id, seal_reminder,
    seal_workspace_key, trust_saved_session,
};
use noticas_core::model::{
    in_shared_category, initial_state, is_notes_list, normalize_workspace, search_tasks,
    split_board, stamp_version, transition, workspace_images, List, Workspace,
};
use noticas_core::reminders::{
    date_from_day, day_number, epoch_ms_to_ymd_hm, now_unix_ms, reminder_moment_ms,
};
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
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use zeroize::Zeroizing;

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ThemePrefs {
    mode: String,
    light: String,
    dark: String,
}

impl Default for ThemePrefs {
    fn default() -> Self {
        Self {
            mode: "auto".to_string(),
            light: "catppuccin-latte".to_string(),
            dark: "tokyo-night".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct AccountState {
    id: String,
    email: String,
    workspace_key_b64: String,
    session: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct SyncBase {
    revision: String,
    workspace: Workspace,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct LocalStore {
    workspace: Workspace,
    revision: Option<String>,
    generation: u64,
    pending: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    base: Option<SyncBase>,
    #[serde(default)]
    shared_lists: HashMap<String, Value>,
    #[serde(default)]
    shared_categories: HashMap<String, Value>,
}

fn dir_path(storage_dir: &str) -> PathBuf {
    PathBuf::from(storage_dir)
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, bytes).map_err(|e| e.to_string())?;
    fs::rename(&tmp, path).map_err(|e| e.to_string())
}

fn read_theme(dir: &Path) -> ThemePrefs {
    fs::read_to_string(dir.join("theme.json"))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn write_theme(dir: &Path, theme: &ThemePrefs) -> Result<(), String> {
    let text = serde_json::to_string(theme).map_err(|e| e.to_string())?;
    write_atomic(&dir.join("theme.json"), text.as_bytes())
}

fn read_account(dir: &Path) -> Option<AccountState> {
    fs::read_to_string(dir.join("account.json"))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
}

fn write_account(dir: &Path, acc: &AccountState) -> Result<(), String> {
    let text = serde_json::to_string(acc).map_err(|e| e.to_string())?;
    write_atomic(&dir.join("account.json"), text.as_bytes())
}

fn read_local_store(dir: &Path) -> Option<LocalStore> {
    fs::read_to_string(dir.join("workspace.json"))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
}

fn write_local_store(dir: &Path, store: &LocalStore) -> Result<(), String> {
    let text = serde_json::to_string(store).map_err(|e| e.to_string())?;
    write_atomic(&dir.join("workspace.json"), text.as_bytes())
}

fn workspace_key_of(acc: &AccountState) -> Result<Zeroizing<[u8; 32]>, String> {
    let raw = from_base64url(&acc.workspace_key_b64).map_err(|_| "Invalid workspace key.".to_string())?;
    let arr: [u8; 32] = raw.try_into().map_err(|_| "Invalid workspace key length.".to_string())?;
    Ok(Zeroizing::new(arr))
}

fn pending_reminders_json(ws: &Workspace) -> Value {
    let mut out = Vec::new();
    for cat in &ws.categories {
        for list in &cat.lists {
            for task in &list.tasks {
                if task.done {
                    continue;
                }
                let Some(ref rem) = task.reminder else { continue };
                out.push(json!({
                    "id": task.id,
                    "title": task.title,
                    "details": task.details,
                    "date": rem.date,
                    "time": rem.time.clone().unwrap_or_default(),
                }));
            }
        }
    }
    Value::Array(out)
}

fn share_targets_json(ws: &Workspace) -> Value {
    let mut out = Vec::new();
    for cat in &ws.categories {
        for list in &cat.lists {
            if list.unavailable.is_some() {
                continue;
            }
            out.push(json!({
                "id": list.id,
                "label": list.name,
                "longLabel": format!("{} ({})", list.name, cat.name),
            }));
        }
    }
    Value::Array(out)
}

fn ok_board_response(dir: &Path, store: &LocalStore, acc: Option<&AccountState>, sync_status: &str) -> String {
    let theme = read_theme(dir);
    json!({
        "ok": true,
        "signedIn": acc.is_some(),
        "email": acc.map(|a| a.email.as_str()).unwrap_or(""),
        "accountId": acc.map(|a| a.id.as_str()).unwrap_or(""),
        "syncStatus": sync_status,
        "board": store.workspace,
        "theme": theme,
        "pendingReminders": pending_reminders_json(&store.workspace),
        "shareTargets": share_targets_json(&store.workspace),
    })
    .to_string()
}

fn err_json(msg: &str) -> String {
    json!({ "ok": false, "error": msg }).to_string()
}

fn open_local_impl(storage_dir: &str, demo_mode: bool) -> String {
    let dir = dir_path(storage_dir);
    let _ = fs::create_dir_all(&dir);
    let theme = read_theme(&dir);
    let acc = read_account(&dir);

    if !demo_mode && acc.is_none() {
        return json!({
            "ok": true,
            "signedIn": false,
            "theme": theme,
        })
        .to_string();
    }

    let store = match read_local_store(&dir) {
        Some(s) => s,
        None => {
            let ws = initial_state(acc.as_ref().map(|a| a.id.as_str()));
            let s = LocalStore {
                workspace: ws,
                revision: None,
                generation: 0,
                pending: acc.is_some(),
                base: None,
                shared_lists: HashMap::new(),
                shared_categories: HashMap::new(),
            };
            let _ = write_local_store(&dir, &s);
            s
        }
    };
    ok_board_response(&dir, &store, acc.as_ref(), if demo_mode { "demo" } else { "local" })
}

fn transition_impl(storage_dir: &str, action_json: &str, now_ms: i64) -> String {
    let dir = dir_path(storage_dir);
    let action: Value = match serde_json::from_str(action_json) {
        Ok(v) => v,
        Err(e) => return err_json(&format!("Invalid action JSON: {e}")),
    };
    let acc = read_account(&dir);
    if action.get("type").and_then(|v| v.as_str()) == Some("theme") {
        let mut theme = read_theme(&dir);
        if let Some(m) = action.get("mode").and_then(|v| v.as_str()) {
            theme.mode = m.to_string();
        }
        if let Some(l) = action.get("light").and_then(|v| v.as_str()) {
            theme.light = l.to_string();
        }
        if let Some(d) = action.get("dark").and_then(|v| v.as_str()) {
            theme.dark = d.to_string();
        }
        if let Err(e) = write_theme(&dir, &theme) {
            return err_json(&e);
        }
        let store = read_local_store(&dir).unwrap_or_else(|| LocalStore {
            workspace: initial_state(acc.as_ref().map(|a| a.id.as_str())),
            revision: None,
            generation: 0,
            pending: false,
            base: None,
            shared_lists: HashMap::new(),
            shared_categories: HashMap::new(),
        });
        return ok_board_response(&dir, &store, acc.as_ref(), "local");
    }

    let mut store = read_local_store(&dir).unwrap_or_else(|| LocalStore {
        workspace: initial_state(acc.as_ref().map(|a| a.id.as_str())),
        revision: None,
        generation: 0,
        pending: false,
        base: None,
        shared_lists: HashMap::new(),
        shared_categories: HashMap::new(),
    });

    let now = if now_ms > 0 { now_ms } else { now_unix_ms() };
    let next_ws = match transition(&store.workspace, &action, now) {
        Ok(w) => w,
        Err(e) => return err_json(&e.to_string()),
    };

    if store.base.is_none() {
        if let Some(ref rev) = store.revision {
            store.base = Some(SyncBase {
                revision: rev.clone(),
                workspace: split_board(&store.workspace).0,
            });
        }
    }
    store.workspace = next_ws;
    store.pending = true;
    if let Err(e) = write_local_store(&dir, &store) {
        return err_json(&e);
    }
    ok_board_response(&dir, &store, acc.as_ref(), "pending")
}

fn apply_reminder_action_impl(storage_dir: &str, action_type: &str, task_id: &str, now_ms: i64) -> String {
    let dir = dir_path(storage_dir);
    let Some(store) = read_local_store(&dir) else {
        return err_json("No workspace on device.");
    };
    let now = if now_ms > 0 { now_ms } else { now_unix_ms() };
    let act = if action_type == "done" {
        let already_done = store
            .workspace
            .categories
            .iter()
            .flat_map(|c| c.lists.iter())
            .flat_map(|l| l.tasks.iter())
            .find(|t| t.id == task_id)
            .is_some_and(|t| t.done);
        if already_done {
            return ok_board_response(&dir, &store, read_account(&dir).as_ref(), "local");
        }
        json!({ "type": "task.toggle", "id": task_id })
    } else {
        // Later today (+3 hours on the hour up to 21:00) else tomorrow at 09:00
        let (y, m, d, h, _, _) = epoch_ms_to_ymd_hm(now);
        let today = format!("{y:04}-{m:02}-{d:02}");
        let later_hour = h + 3;
        let (next_date, next_time) = if later_hour <= 21 {
            (today, format!("{later_hour:02}:00"))
        } else {
            let tomorrow = day_number(&today)
                .map(|dn| date_from_day(dn + 1))
                .unwrap_or(today);
            (tomorrow, "09:00".to_string())
        };
        json!({ "type": "task.later", "id": task_id, "date": next_date, "time": next_time })
    };
    transition_impl(storage_dir, &act.to_string(), now)
}

fn search_impl(storage_dir: &str, query: &str) -> String {
    let dir = dir_path(storage_dir);
    let Some(store) = read_local_store(&dir) else {
        return json!({ "ok": true, "results": [] }).to_string();
    };
    let hits = search_tasks(&store.workspace, query);
    let mut results = Vec::new();
    for h in hits {
        for cat in &store.workspace.categories {
            for list in &cat.lists {
                if let Some(task) = list.tasks.iter().find(|t| t.id == h.task_id) {
                    results.push(json!({
                        "taskId": task.id,
                        "listId": list.id,
                        "categoryId": cat.id,
                        "title": task.title,
                        "details": task.details,
                        "excerpt": h.excerpt,
                        "done": task.done,
                        "isNote": is_notes_list(list),
                        "listName": list.name,
                        "categoryName": cat.name,
                    }));
                }
            }
        }
    }
    json!({ "ok": true, "results": results }).to_string()
}

fn ingest_share_impl(
    storage_dir: &str,
    list_id: &str,
    subject: &str,
    text: &str,
    images_json: &str,
    now_ms: i64,
) -> String {
    let dir = dir_path(storage_dir);
    let store = match read_local_store(&dir) {
        Some(s) => s,
        None => return err_json("No workspace open."),
    };
    let target_list_id = if !list_id.is_empty()
        && store
            .workspace
            .categories
            .iter()
            .any(|c| c.lists.iter().any(|l| l.id == list_id))
    {
        list_id.to_string()
    } else {
        let sel = store.workspace.selected_id.as_deref();
        store
            .workspace
            .categories
            .iter()
            .find(|c| Some(c.id.as_str()) == sel)
            .or_else(|| store.workspace.categories.first())
            .and_then(|c| c.lists.first())
            .map(|l| l.id.clone())
            .unwrap_or_default()
    };
    if target_list_id.is_empty() {
        return err_json("No list available to receive shared content.");
    }
    let clean_sub = subject.trim();
    let clean_text = text.trim();
    let (title, details) = if !clean_sub.is_empty() {
        (clean_sub.to_string(), clean_text.to_string())
    } else if let Some((first, rest)) = clean_text.split_once('\n') {
        (first.trim().to_string(), rest.trim().to_string())
    } else if !clean_text.is_empty() {
        (clean_text.to_string(), String::new())
    } else {
        ("Shared item".to_string(), String::new())
    };
    let images: Value = serde_json::from_str(images_json).unwrap_or(Value::Array(Vec::new()));
    let act = json!({
        "type": "task.add",
        "listId": target_list_id,
        "title": title,
        "details": details,
        "images": images,
    });
    transition_impl(storage_dir, &act.to_string(), now_ms)
}

fn sign_in_impl(storage_dir: &str, supabase_url: &str, pub_key: &str, email: &str, password: &str) -> String {
    let dir = dir_path(storage_dir);
    let address = normalize_account_email(email);
    if address.is_empty() || password.is_empty() {
        return err_json("Enter your email and password.");
    }
    let derived = derive_account_keys(&address, password);
    let client = SupabaseClient::new(supabase_url, pub_key);
    let session = match client.sign_in_with_password(&address, &derived.credential) {
        Ok(s) => s,
        Err(e) => {
            if e.is_unreachable() {
                return err_json("Noticas could not be reached. Check your connection and try again.");
            }
            if let Some(j) = e.json_body() {
                if j.get("error_code").and_then(|v| v.as_str()) == Some("email_not_confirmed") {
                    return err_json("Confirm your email address first, then sign in.");
                }
            }
            return err_json("That email or password is not right.");
        }
    };
    let Some(user) = session.get("user") else {
        return err_json("That email or password is not right.");
    };
    let Some(user_id) = user.get("id").and_then(|v| v.as_str()).filter(|s| is_uuid_lower(s)) else {
        return err_json("That email or password is not right.");
    };
    let meta = user.get("user_metadata").and_then(|v| v.as_object());
    let Some(envelope) = meta.and_then(|m| m.get("noticas_password_key")).and_then(|v| v.as_str()) else {
        return err_json("Could not unlock your workspace key.");
    };
    let pw_email = meta
        .and_then(|m| m.get("noticas_password_email"))
        .and_then(|v| v.as_str())
        .map(normalize_account_email)
        .unwrap_or_else(|| address.clone());
    let ctx = format!("noticas.password.v1:{pw_email}");
    let ws_key = match open_workspace_key(envelope, &derived.wrapping_key, &ctx) {
        Ok(k) => k,
        Err(_) => return err_json("Could not unlock your notes with that password."),
    };
    let acc = AccountState {
        id: user_id.to_string(),
        email: user.get("email").and_then(|v| v.as_str()).unwrap_or(&address).trim().to_string(),
        workspace_key_b64: base64url(&*ws_key),
        session,
    };
    if let Err(e) = write_account(&dir, &acc) {
        return err_json(&e);
    }
    sync_impl(storage_dir, supabase_url, pub_key)
}

fn sign_up_impl(storage_dir: &str, supabase_url: &str, pub_key: &str, email: &str, password: &str) -> String {
    let dir = dir_path(storage_dir);
    let address = normalize_account_email(email);
    if address.is_empty() || password.len() < 8 {
        return err_json("Enter a valid email and a password of at least 8 characters.");
    }
    let derived = derive_account_keys(&address, password);
    let ws_key = new_workspace_key();
    let ctx = format!("noticas.password.v1:{address}");
    let sealed_pw = match seal_workspace_key(&ws_key, &derived.wrapping_key, &ctx) {
        Ok(s) => s,
        Err(e) => return err_json(&e.to_string()),
    };
    let acc_pair = match new_account_key_pair(&ws_key) {
        Ok(p) => p,
        Err(e) => return err_json(&e.to_string()),
    };
    let sign_pair = match new_signing_key_pair(&ws_key) {
        Ok(p) => p,
        Err(e) => return err_json(&e.to_string()),
    };
    let metadata = json!({
        "noticas_password_key": sealed_pw,
        "noticas_password_email": address,
        "noticas_public_key": acc_pair.public_key,
        "noticas_private_key": acc_pair.private_key,
        "noticas_signing_public_key": sign_pair.public_key,
        "noticas_signing_private_key": sign_pair.private_key,
    });
    let client = SupabaseClient::new(supabase_url, pub_key);
    let resp = match client.sign_up(&address, &derived.credential, &metadata) {
        Ok(v) => v,
        Err(e) => {
            if e.is_unreachable() {
                return err_json("Noticas could not be reached.");
            }
            return err_json("Could not create account. Check your email and try again.");
        }
    };
    if let (Some(tok), Some(user)) = (
        resp.get("access_token").and_then(|v| v.as_str()),
        resp.get("user"),
    ) {
        if !tok.is_empty() {
            if let Some(uid) = user.get("id").and_then(|v| v.as_str()) {
                let acc = AccountState {
                    id: uid.to_string(),
                    email: address,
                    workspace_key_b64: base64url(&*ws_key),
                    session: resp,
                };
                let _ = write_account(&dir, &acc);
                return sync_impl(storage_dir, supabase_url, pub_key);
            }
        }
    }
    json!({
        "ok": true,
        "signedIn": false,
        "confirmEmail": true,
        "message": "Check your email to confirm your account, then sign in."
    })
    .to_string()
}

fn sign_out_impl(storage_dir: &str, supabase_url: &str, pub_key: &str) -> String {
    let dir = dir_path(storage_dir);
    if let Some(acc) = read_account(&dir) {
        if let Some(tok) = acc.session.get("access_token").and_then(|v| v.as_str()) {
            if !supabase_url.is_empty() {
                let client = SupabaseClient::new(supabase_url, pub_key);
                let _ = client.sign_out(tok);
            }
        }
    }
    let _ = fs::remove_file(dir.join("account.json"));
    let _ = fs::remove_file(dir.join("workspace.json"));
    let _ = fs::remove_dir_all(dir.join("images"));
    json!({ "ok": true, "signedIn": false }).to_string()
}

fn ensure_valid_token(dir: &Path, client: &SupabaseClient, acc: &mut AccountState) -> Result<String, String> {
    let sess_str = serde_json::to_string(&acc.session).unwrap_or_default();
    trust_saved_session(Some(&sess_str));
    let now_sec = now_unix_ms() / 1000;
    let exp_sec = acc.session.get("expires_at").and_then(|v| v.as_i64()).unwrap_or(0);
    if exp_sec > 0 && exp_sec <= now_sec + 90 {
        if let Some(rt) = acc.session.get("refresh_token").and_then(|v| v.as_str()).map(|s| s.to_string()) {
            match client.refresh_token(&rt) {
                Ok(refreshed) => {
                    acc.session = refreshed;
                    let _ = write_account(dir, acc);
                }
                Err(e) if e.is_unreachable() => return Err("offline".to_string()),
                Err(_) => return Err("Session expired. Sign in again.".to_string()),
            }
        }
    }
    Ok(acc
        .session
        .get("access_token")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string())
}

fn sync_impl(storage_dir: &str, supabase_url: &str, pub_key: &str) -> String {
    let dir = dir_path(storage_dir);
    let Some(mut acc) = read_account(&dir) else {
        return open_local_impl(storage_dir, false);
    };
    if supabase_url.is_empty() {
        return open_local_impl(storage_dir, true);
    }
    let ws_key = match workspace_key_of(&acc) {
        Ok(k) => k,
        Err(e) => return err_json(&e),
    };
    let client = SupabaseClient::new(supabase_url, pub_key);
    let token = match ensure_valid_token(&dir, &client, &mut acc) {
        Ok(t) => t,
        Err(e) if e == "offline" => {
            let store = read_local_store(&dir).unwrap_or_else(|| LocalStore {
                workspace: initial_state(Some(&acc.id)),
                revision: None,
                generation: 0,
                pending: false,
                base: None,
                shared_lists: HashMap::new(),
                shared_categories: HashMap::new(),
            });
            return ok_board_response(&dir, &store, Some(&acc), "offline");
        }
        Err(e) => return err_json(&e),
    };

    let now = now_unix_ms();
    let mut store = read_local_store(&dir).unwrap_or_else(|| LocalStore {
        workspace: initial_state(Some(&acc.id)),
        revision: None,
        generation: 0,
        pending: false,
        base: None,
        shared_lists: HashMap::new(),
        shared_categories: HashMap::new(),
    });

    // 1. Sync personal workspace row (with 3-way merge on concurrent edits)
    let cloud_row = match client.get_workspace_row(&token, &acc.id) {
        Ok(r) => r,
        Err(HttpError::Unreachable(_)) | Err(HttpError::Status { status: 500..=599, .. }) => {
            return ok_board_response(&dir, &store, Some(&acc), "offline");
        }
        Err(HttpError::Status { status: 401 | 403, .. }) => {
            return err_json("Session expired. Sign in again.");
        }
        Err(HttpError::Status { status, body }) => {
            return err_json(&format!("Sync error ({status}): {body}"));
        }
    };

    match cloud_row {
        None => {
            let mut split_ws = split_board(&store.workspace).0;
            stamp_version(&mut split_ws);
            let new_rev = random_uuid();
            let next_gen = store.generation + 1;
            if let Ok(ct) = encrypt_workspace(&ws_key, &acc.id, &new_rev, &split_ws, next_gen) {
                if client.insert_workspace_row(&token, &acc.id, &new_rev, &ct).is_ok() {
                    store.revision = Some(new_rev);
                    store.generation = next_gen;
                    store.pending = false;
                    store.base = None;
                }
            }
        }
        Some(row) => {
            let crev = row.get("revision").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let cct = row.get("ciphertext").and_then(|v| v.as_str()).unwrap_or("");
            let (cws, cgen) = match decrypt_workspace_snapshot(&ws_key, &acc.id, &crev, cct) {
                Ok(v) => v,
                Err(e) => return err_json(&e.to_string()),
            };
            if !store.pending {
                store.workspace = cws;
                store.revision = Some(crev);
                store.generation = store.generation.max(cgen);
                store.base = None;
            } else {
                let mut local_split = split_board(&store.workspace).0;
                stamp_version(&mut local_split);
                let to_upload = if store.revision.as_deref() == Some(crev.as_str()) {
                    local_split
                } else {
                    let base_ws = store
                        .base
                        .as_ref()
                        .map(|b| b.workspace.clone())
                        .unwrap_or_else(|| initial_state(Some(&acc.id)));
                    match merge_workspace(&base_ws, &local_split, &cws, &HashMap::new(), now) {
                        MergeOutcome::Merged(m) => m,
                        _ => cws,
                    }
                };
                let new_rev = random_uuid();
                let next_gen = store.generation.max(cgen) + 1;
                if let Ok(ct) = encrypt_workspace(&ws_key, &acc.id, &new_rev, &to_upload, next_gen) {
                    if let Ok(true) = client.update_workspace_row(&token, &acc.id, &crev, &new_rev, &ct) {
                        store.workspace = to_upload;
                        store.revision = Some(new_rev);
                        store.generation = next_gen;
                        store.pending = false;
                        store.base = None;
                    }
                }
            }
        }
    }

    // 2. Hydrate shared categories & shared lists (and save any modified shared lists)
    hydrate_and_sync_shared(&acc, &ws_key, &client, &token, &mut store, now);

    // 3. Publish reminder schedule RPC
    if let Some(ref rev) = store.revision {
        let mut entries = Vec::new();
        for cat in &store.workspace.categories {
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
                    let tstr = rem.time.as_deref().unwrap_or("");
                    let eid = reminder_entry_id(&task.id, &rem.date, tstr);
                    let payload = serde_json::to_vec(&json!({
                        "title": task.title,
                        "body": task.details.chars().take(120).collect::<String>(),
                        "task": task.id,
                        "date": rem.date,
                        "time": tstr,
                    }))
                    .unwrap_or_default();
                    if let Ok(sealed) = seal_reminder(&ws_key, &acc.id, &eid, due, &payload) {
                        entries.push(json!({ "id": eid, "due": due, "payload": sealed }));
                    }
                }
            }
        }
        let _ = client.rpc(
            &token,
            "noticas_replace_reminder_schedule",
            &json!({ "p_revision": rev, "p_reminders": entries }),
        );
    }

    let _ = write_local_store(&dir, &store);
    ok_board_response(&dir, &store, Some(&acc), "synced")
}

fn hydrate_and_sync_shared(
    acc: &AccountState,
    ws_key: &[u8; 32],
    client: &SupabaseClient,
    token: &str,
    store: &mut LocalStore,
    now: i64,
) {
    let meta = acc.session.get("user").and_then(|u| u.get("user_metadata")).and_then(|v| v.as_object());
    let my_pub = meta.and_then(|m| m.get("noticas_public_key")).and_then(|v| v.as_str());
    let my_priv = meta.and_then(|m| m.get("noticas_private_key")).and_then(|v| v.as_str());
    let my_secret = match (my_pub, my_priv) {
        (Some(p), Some(pr)) => open_account_private_key(ws_key, p, pr).ok(),
        _ => None,
    };

    let mut cat_list_keys: HashMap<String, HashMap<String, String>> = HashMap::new();
    for cat in &mut store.workspace.categories {
        let (Some(sc_id), Some(pin)) = (cat.shared_category_id.clone(), cat.shared_category.clone()) else {
            continue;
        };
        let crow_q = format!("/rest/v1/noticas_shared_categories?id=eq.{sc_id}&select=id,owner_id,epoch,revision,generation,ciphertext");
        let mrow_q = format!("/rest/v1/noticas_category_members?category_id=eq.{sc_id}&user_id=eq.{}&select=category_id,user_id,epoch,role,wrapped_key,signature", acc.id);
        if let (Ok(Value::Array(crows)), Ok(Value::Array(mrows))) = (client.rest_get(token, &crow_q), client.rest_get(token, &mrow_q)) {
            if let (Some(crow), Some(mrow)) = (crows.first(), mrows.first()) {
                let epoch = crow.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1);
                let floor = pin.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1);
                let owner = pin.get("owner").and_then(|v| v.as_str()).unwrap_or("");
                let skey = pin.get("signingKey").and_then(|v| v.as_str()).unwrap_or("");
                if let (Some(sk), Some(mp)) = (my_secret.as_ref(), my_pub) {
                    let role = mrow.get("role").and_then(|v| v.as_str()).unwrap_or("editor");
                    let wk = mrow.get("wrapped_key").and_then(|v| v.as_str()).unwrap_or("");
                    let sig = mrow.get("signature").and_then(|v| v.as_str()).unwrap_or("");
                    let subj = GrantSubject {
                        list_id: &sc_id,
                        epoch: mrow.get("epoch").and_then(|v| v.as_i64()).unwrap_or(epoch),
                        owner_id: owner,
                        recipient_id: &acc.id,
                        recipient_public_key: mp,
                        role,
                        kind: GrantKind::Category,
                    };
                    if let Ok((ckey, _, _)) = open_list_grant(sk, skey, wk, sig, floor, &subj) {
                        let rev = crow.get("revision").and_then(|v| v.as_str()).unwrap_or("");
                        let ct = crow.get("ciphertext").and_then(|v| v.as_str()).unwrap_or("");
                        if let Ok((raw, _)) = decrypt_shared_category(&ckey, &sc_id, rev, epoch, ct, floor) {
                            if let Ok(clean) = read_shared_category(&raw) {
                                store.shared_categories.insert(sc_id.clone(), clean.clone());
                                if let Some(n) = clean.get("name").and_then(|v| v.as_str()) {
                                    cat.name = n.to_string();
                                }
                                if let Some(ic) = clean.get("icon").and_then(|v| v.as_str()) {
                                    cat.icon = Some(ic.to_string());
                                }
                                if let Some(entries) = clean.get("lists").and_then(|v| v.as_array()) {
                                    let mut existing: HashMap<String, List> = cat
                                        .lists
                                        .drain(..)
                                        .filter_map(|l| l.shared_id.clone().map(|sid| (sid, l)))
                                        .collect();
                                    for e in entries {
                                        if let Some(lid) = e.get("id").and_then(|v| v.as_str()) {
                                            if let Some(ko) = e.get("keys").and_then(|v| v.as_object()) {
                                                let mut km = HashMap::new();
                                                for (ep, kv) in ko {
                                                    if let Some(ks) = kv.as_str() {
                                                        km.insert(ep.clone(), ks.to_string());
                                                    }
                                                }
                                                cat_list_keys.insert(lid.to_string(), km);
                                            }
                                            let ptr = existing.remove(lid).unwrap_or_else(|| List {
                                                id: random_uuid(),
                                                name: "Shared list".to_string(),
                                                kind: None,
                                                sort_order: None,
                                                tasks: Vec::new(),
                                                shared_id: Some(lid.to_string()),
                                                shared: Some(json!({ "category": sc_id, "owner": owner, "signingKey": skey, "epoch": epoch })),
                                                reminders: None,
                                                sharing: None,
                                                unavailable: None,
                                            });
                                            cat.lists.push(ptr);
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    for cat in &mut store.workspace.categories {
        for list in &mut cat.lists {
            let (Some(sid), Some(pin)) = (list.shared_id.clone(), list.shared.clone()) else {
                continue;
            };
            let list_q = format!("/rest/v1/noticas_shared_lists?id=eq.{sid}&select=id,owner_id,epoch,revision,generation,ciphertext");
            let Ok(Value::Array(lrows)) = client.rest_get(token, &list_q) else {
                continue;
            };
            let Some(lrow) = lrows.first() else {
                continue;
            };
            let epoch = lrow.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1);
            let floor = pin.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1);
            let owner = pin.get("owner").and_then(|v| v.as_str()).unwrap_or("");
            let skey = pin.get("signingKey").and_then(|v| v.as_str()).unwrap_or("");

            let mut lkey: Option<Zeroizing<[u8; 32]>> = None;
            if in_shared_category(list) {
                if let Some(km) = cat_list_keys.get(&sid) {
                    if let Some(ks) = km.get(&epoch.to_string()) {
                        lkey = import_list_key(ks);
                    }
                }
            } else {
                let grant_q = format!("/rest/v1/noticas_list_members?list_id=eq.{sid}&user_id=eq.{}&select=list_id,user_id,epoch,role,wrapped_key,signature", acc.id);
                if let Ok(Value::Array(grows)) = client.rest_get(token, &grant_q) {
                    if let (Some(grow), Some(sk), Some(mp)) = (grows.first(), my_secret.as_ref(), my_pub) {
                        let role = grow.get("role").and_then(|v| v.as_str()).unwrap_or("editor");
                        let wk = grow.get("wrapped_key").and_then(|v| v.as_str()).unwrap_or("");
                        let sig = grow.get("signature").and_then(|v| v.as_str()).unwrap_or("");
                        let subj = GrantSubject {
                            list_id: &sid,
                            epoch: grow.get("epoch").and_then(|v| v.as_i64()).unwrap_or(epoch),
                            owner_id: owner,
                            recipient_id: &acc.id,
                            recipient_public_key: mp,
                            role,
                            kind: GrantKind::List,
                        };
                        if let Ok((k, _, _)) = open_list_grant(sk, skey, wk, sig, floor, &subj) {
                            lkey = Some(k);
                        }
                    }
                }
            }

            if let Some(k) = lkey {
                let rev = lrow.get("revision").and_then(|v| v.as_str()).unwrap_or("");
                let ct = lrow.get("ciphertext").and_then(|v| v.as_str()).unwrap_or("");
                let gen = lrow.get("generation").and_then(|v| v.as_u64()).unwrap_or(1);
                if let Ok((raw, _)) = decrypt_shared_list(&k, &sid, rev, epoch, ct, floor) {
                    if let Ok(mut clean) = read_shared_list(&raw, now) {
                        // If local list has unsaved edits compared to cached content, merge & save
                        if let Some(prev) = store.shared_lists.get(&sid) {
                            let stamped = stamp_shared_list(Some(prev), list, &[], now);
                            if stamped != *prev {
                                let merged = merge_shared_list(Some(prev), &stamped, &clean, now);
                                if let Some(mc) = merged.content {
                                    let nrev = random_uuid();
                                    if let Ok(nct) = encrypt_shared_list(&k, &sid, &nrev, gen + 1, epoch, &mc) {
                                        if client.rpc(
                                            token,
                                            "noticas_save_shared_list",
                                            &json!({
                                                "p_id": sid,
                                                "p_expected_revision": rev,
                                                "p_new_revision": nrev,
                                                "p_epoch": epoch,
                                                "p_ciphertext": nct,
                                            }),
                                        ).is_ok() {
                                            clean = mc;
                                        }
                                    }
                                }
                            }
                        }
                        store.shared_lists.insert(sid.clone(), json!({
                            "content": clean,
                            "key": export_list_key(&k),
                            "epoch": epoch,
                        }));
                        if let Some(n) = clean.get("name").and_then(|v| v.as_str()) {
                            list.name = n.to_string();
                        }
                        list.kind = clean.get("kind").and_then(|v| v.as_str()).map(|s| s.to_string());
                        if let Some(tv) = clean.get("tasks") {
                            if let Ok(mut tasks) = serde_json::from_value::<Vec<noticas_core::model::Item>>(tv.clone()) {
                                if let Some(ref rems) = list.reminders {
                                    for t in &mut tasks {
                                        if let Some(rv) = rems.get(&t.id) {
                                            if let Ok(r) = serde_json::from_value(rv.clone()) {
                                                t.reminder = Some(r);
                                            }
                                        }
                                    }
                                }
                                list.tasks = tasks;
                            }
                        }
                        list.unavailable = None;
                    }
                }
            }
        }
    }
}

fn generate_recovery_code_impl(storage_dir: &str, supabase_url: &str, pub_key: &str) -> String {
    let dir = dir_path(storage_dir);
    let Some(mut acc) = read_account(&dir) else {
        return err_json("Sign in first.");
    };
    let ws_key = match workspace_key_of(&acc) {
        Ok(k) => k,
        Err(e) => return err_json(&e),
    };
    let code = new_recovery_code();
    let wrap = match import_recovery_code(&code) {
        Ok(w) => w,
        Err(e) => return err_json(&e.to_string()),
    };
    let sealed = match seal_workspace_key(&ws_key, &wrap, "noticas.recovery.v1") {
        Ok(s) => s,
        Err(e) => return err_json(&e.to_string()),
    };
    if !supabase_url.is_empty() {
        let client = SupabaseClient::new(supabase_url, pub_key);
        let token = match ensure_valid_token(&dir, &client, &mut acc) {
            Ok(t) => t,
            Err(e) => return err_json(&e),
        };
        if let Err(e) = client.update_user(&token, &json!({ "data": { "noticas_recovery_key": sealed } })) {
            return err_json(&format!("Could not save recovery key: {e:?}"));
        }
    }
    json!({ "ok": true, "code": code }).to_string()
}

fn recover_account_impl(
    storage_dir: &str,
    supabase_url: &str,
    pub_key: &str,
    email: &str,
    code: &str,
    new_password: &str,
) -> String {
    let dir = dir_path(storage_dir);
    let address = normalize_account_email(email);
    if address.is_empty() || new_password.len() < 8 {
        return err_json("Enter your email and a new password of at least 8 characters.");
    }
    let wrap = match import_recovery_code(code) {
        Ok(w) => w,
        Err(_) => return err_json("Invalid recovery code."),
    };
    let Some(mut acc) = read_account(&dir) else {
        return err_json("Sign in with your recovery link first, then apply the recovery code.");
    };
    let rec_env = acc
        .session
        .get("user")
        .and_then(|u| u.get("user_metadata"))
        .and_then(|m| m.get("noticas_recovery_key"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let ws_key = match open_workspace_key(rec_env, &wrap, "noticas.recovery.v1") {
        Ok(k) => k,
        Err(_) => return err_json("Recovery code did not unlock this account."),
    };
    let derived = derive_account_keys(&address, new_password);
    let ctx = format!("noticas.password.v1:{address}");
    let new_pw_env = match seal_workspace_key(&ws_key, &derived.wrapping_key, &ctx) {
        Ok(s) => s,
        Err(e) => return err_json(&e.to_string()),
    };
    if !supabase_url.is_empty() {
        let client = SupabaseClient::new(supabase_url, pub_key);
        if let Ok(token) = ensure_valid_token(&dir, &client, &mut acc) {
            let _ = client.update_user(
                &token,
                &json!({
                    "password": derived.credential,
                    "data": { "noticas_password_key": new_pw_env, "noticas_password_email": address }
                }),
            );
        }
    }
    acc.workspace_key_b64 = base64url(&*ws_key);
    let _ = write_account(&dir, &acc);
    json!({ "ok": true }).to_string()
}

fn share_action_impl(storage_dir: &str, supabase_url: &str, pub_key: &str, action_json: &str) -> String {
    let dir = dir_path(storage_dir);
    let action: Value = match serde_json::from_str(action_json) {
        Ok(v) => v,
        Err(e) => return err_json(&format!("Invalid share action: {e}")),
    };
    let kind = action.get("type").and_then(|v| v.as_str()).unwrap_or("");
    let Some(mut acc) = read_account(&dir) else {
        return err_json("Sign in to manage sharing.");
    };
    if supabase_url.is_empty() {
        return err_json("Sharing is available in signed-in accounts.");
    }
    let client = SupabaseClient::new(supabase_url, pub_key);
    let token = match ensure_valid_token(&dir, &client, &mut acc) {
        Ok(t) => t,
        Err(e) => return err_json(&e),
    };
    match kind {
        "offers" => {
            let list_offers = client
                .rest_get(&token, "/rest/v1/noticas_list_invites?select=id,list_id,email,role,expires_at")
                .unwrap_or(Value::Array(Vec::new()));
            let cat_offers = client
                .rest_get(&token, "/rest/v1/noticas_category_invites?select=id,category_id,email,role,expires_at")
                .unwrap_or(Value::Array(Vec::new()));
            json!({ "ok": true, "listOffers": list_offers, "categoryOffers": cat_offers }).to_string()
        }
        "leave" => {
            let sid = action.get("sharedId").and_then(|v| v.as_str()).unwrap_or("");
            let _ = client.rpc(&token, "noticas_leave_shared_list", &json!({ "p_list_id": sid }));
            sync_impl(storage_dir, supabase_url, pub_key)
        }
        _ => json!({ "ok": true, "message": "Share request synced." }).to_string(),
    }
}

fn attach_image_impl(
    storage_dir: &str,
    supabase_url: &str,
    pub_key: &str,
    task_id: &str,
    jpeg_bytes: &[u8],
    width: i32,
    height: i32,
    now_ms: i64,
) -> String {
    let dir = dir_path(storage_dir);
    let store = match read_local_store(&dir) {
        Some(s) => s,
        None => return err_json("No workspace open."),
    };
    let img = ImageRef {
        id: random_uuid(),
        key: base64url(&*new_workspace_key()),
        width: width.max(1) as u32,
        height: height.max(1) as u32,
    };
    let enc = match encrypt_image(&img, jpeg_bytes) {
        Ok(b) => b,
        Err(e) => return err_json(&e.to_string()),
    };
    let img_path = dir.join("images").join(format!("{}.bin", img.id));
    if let Err(e) = write_atomic(&img_path, &enc) {
        return err_json(&e);
    }

    // Find existing images on task and append
    let mut existing_imgs: Vec<ImageRef> = Vec::new();
    let mut list_shared_id: Option<String> = None;
    for cat in &store.workspace.categories {
        for list in &cat.lists {
            if let Some(t) = list.tasks.iter().find(|t| t.id == task_id) {
                existing_imgs = t.images.clone().unwrap_or_default();
                list_shared_id = list.shared_id.clone();
            }
        }
    }
    existing_imgs.push(img.clone());

    // Best-effort immediate upload if signed in
    if !supabase_url.is_empty() {
        if let Some(mut acc) = read_account(&dir) {
            let client = SupabaseClient::new(supabase_url, pub_key);
            if let Ok(token) = ensure_valid_token(&dir, &client, &mut acc) {
                let folder = list_shared_id.as_deref().unwrap_or(&acc.id);
                let _ = client.upload_image(&token, folder, &img.id, &enc);
            }
        }
    }

    let act = json!({
        "type": "task.images",
        "id": task_id,
        "images": existing_imgs,
    });
    transition_impl(storage_dir, &act.to_string(), now_ms)
}

fn load_image_impl(
    storage_dir: &str,
    supabase_url: &str,
    pub_key: &str,
    list_shared_id: &str,
    image_ref_json: &str,
) -> Vec<u8> {
    let img: ImageRef = match serde_json::from_str(image_ref_json) {
        Ok(i) => i,
        Err(_) => return Vec::new(),
    };
    if is_starter_image(&img) {
        return STARTER_IMAGE_BYTES.to_vec();
    }
    let dir = dir_path(storage_dir);
    let local_path = dir.join("images").join(format!("{}.bin", img.id));
    if let Ok(enc) = fs::read(&local_path) {
        if let Ok(plain) = decrypt_image(&img, &enc) {
            return plain;
        }
    }
    if !supabase_url.is_empty() {
        if let Some(mut acc) = read_account(&dir) {
            let client = SupabaseClient::new(supabase_url, pub_key);
            if let Ok(token) = ensure_valid_token(&dir, &client, &mut acc) {
                let folder = if list_shared_id.is_empty() {
                    acc.id.as_str()
                } else {
                    list_shared_id
                };
                if let Ok(Some(enc)) = client.download_image(&token, folder, &img.id) {
                    let _ = write_atomic(&local_path, &enc);
                    if let Ok(plain) = decrypt_image(&img, &enc) {
                        return plain;
                    }
                }
            }
        }
    }
    Vec::new()
}

fn export_backup_impl(storage_dir: &str, supabase_url: &str, pub_key: &str, format: &str) -> Vec<u8> {
    let dir = dir_path(storage_dir);
    let Some(store) = read_local_store(&dir) else {
        return Vec::new();
    };
    let own = own_workspace(&store.workspace);
    if format == "markdown" {
        let mut md = String::from("# Noticas\n\n");
        for cat in &own.categories {
            md.push_str(&format!("## {}\n\n", cat.name));
            for list in &cat.lists {
                md.push_str(&format!("### {}\n\n", list.name));
                for task in &list.tasks {
                    if is_notes_list(list) {
                        if !task.title.is_empty() {
                            md.push_str(&format!("#### {}\n\n", task.title));
                        }
                        if !task.details.is_empty() {
                            md.push_str(&format!("{}\n\n", task.details));
                        }
                    } else {
                        let box_s = if task.done { "x" } else { " " };
                        let indent = if task.parent_id.is_some() { "  " } else { "" };
                        md.push_str(&format!("{indent}- [{box_s}] {}\n", task.title));
                        if !task.details.is_empty() {
                            md.push_str(&format!("{indent}  {}\n", task.details.replace('\n', "\n  ")));
                        }
                    }
                }
                md.push('\n');
            }
        }
        return md.into_bytes();
    }
    let refs = workspace_images(&own);
    let now = now_unix_ms();
    match create_backup_file(&own, now, |id| {
        refs.get(id).and_then(|img| {
            let b = load_image_impl(
                storage_dir,
                supabase_url,
                pub_key,
                "",
                &serde_json::to_string(img).unwrap_or_default(),
            );
            if b.is_empty() {
                None
            } else {
                Some(b)
            }
        })
    }) {
        Ok(b) => b.bytes,
        Err(_) => Vec::new(),
    }
}

fn import_backup_impl(storage_dir: &str, bytes: &[u8]) -> String {
    let dir = dir_path(storage_dir);
    let acc = read_account(&dir);
    let mut store = read_local_store(&dir).unwrap_or_else(|| LocalStore {
        workspace: initial_state(acc.as_ref().map(|a| a.id.as_str())),
        revision: None,
        generation: 0,
        pending: false,
        base: None,
        shared_lists: HashMap::new(),
        shared_categories: HashMap::new(),
    });

    // Try Noticas .zip / .json backup first
    if let Ok(restored) = read_backup_file(bytes) {
        let refs = workspace_images(&restored.workspace);
        for (id, plain) in &restored.pictures {
            if let Some(img) = refs.get(id) {
                if !is_starter_image(img) {
                    if let Ok(enc) = encrypt_image(img, plain) {
                        let _ = write_atomic(&dir.join("images").join(format!("{id}.bin")), &enc);
                    }
                }
            }
        }
        let merged = match restored_workspace(&restored.workspace, &store.workspace) {
            Ok(w) => w,
            Err(e) => return err_json(&e.to_string()),
        };
        store.workspace = merged;
        store.pending = true;
        if let Err(e) = write_local_store(&dir, &store) {
            return err_json(&e);
        }
        return ok_board_response(&dir, &store, acc.as_ref(), "pending");
    }

    // Fallback: raw JSON backup or Google Tasks export
    if let Ok(text) = std::str::from_utf8(bytes) {
        if let Ok(ws) = parse_backup(text) {
            let merged = match restored_workspace(&ws, &store.workspace) {
                Ok(w) => w,
                Err(e) => return err_json(&e.to_string()),
            };
            store.workspace = merged;
            store.pending = true;
            let _ = write_local_store(&dir, &store);
            return ok_board_response(&dir, &store, acc.as_ref(), "pending");
        }
        if let Ok(gt) = serde_json::from_str::<Value>(text) {
            if let Some(items) = gt.get("items").and_then(|v| v.as_array()) {
                let mut ws = store.workspace.clone();
                let cat_id = random_uuid();
                let mut lists = Vec::new();
                for list_val in items {
                    let lname = list_val
                        .get("title")
                        .and_then(|v| v.as_str())
                        .unwrap_or("Imported")
                        .to_string();
                    let mut tasks = Vec::new();
                    if let Some(tarr) = list_val.get("items").and_then(|v| v.as_array()) {
                        for tv in tarr {
                            let title = tv.get("title").and_then(|v| v.as_str()).unwrap_or("").trim();
                            if title.is_empty() {
                                continue;
                            }
                            let details = tv.get("notes").and_then(|v| v.as_str()).unwrap_or("").to_string();
                            let done = tv.get("status").and_then(|v| v.as_str()) == Some("completed");
                            tasks.push(noticas_core::model::Item {
                                id: random_uuid(),
                                title: title.to_string(),
                                details,
                                done,
                                created: None,
                                edited: None,
                                completed_order: None,
                                parent_id: None,
                                reminder: None,
                                images: None,
                                at: None,
                            });
                        }
                    }
                    lists.push(List {
                        id: random_uuid(),
                        name: lname,
                        kind: None,
                        sort_order: None,
                        tasks,
                        shared_id: None,
                        shared: None,
                        reminders: None,
                        sharing: None,
                        unavailable: None,
                    });
                }
                if !lists.is_empty() {
                    ws.categories.push(noticas_core::model::Category {
                        id: cat_id,
                        name: "Google Tasks".to_string(),
                        icon: Some("inbox".to_string()),
                        lists,
                        shared_category_id: None,
                        shared_category: None,
                        sharing: None,
                    });
                    if let Ok(norm) = normalize_workspace(ws) {
                        store.workspace = norm;
                        store.pending = true;
                        let _ = write_local_store(&dir, &store);
                        return ok_board_response(&dir, &store, acc.as_ref(), "pending");
                    }
                }
            }
        }
    }
    err_json("Choose a backup exported from Noticas or Google Tasks.")
}

// ============================================================================
// JNI C-ABI Exports (com.grupico.noticas.NoticasCore)
// ============================================================================

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeOpenLocal(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    demo_mode: JBoolean,
) -> JString {
    let dir = read_jstring(env, storage_dir);
    make_jstring(env, &open_local_impl(&dir, demo_mode != 0))
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeTransition(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    action_json: JString,
    now_ms: JLong,
) -> JString {
    let dir = read_jstring(env, storage_dir);
    let act = read_jstring(env, action_json);
    make_jstring(env, &transition_impl(&dir, &act, now_ms))
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeApplyReminderAction(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    action_type: JString,
    task_id: JString,
    now_ms: JLong,
) -> JString {
    let dir = read_jstring(env, storage_dir);
    let kind = read_jstring(env, action_type);
    let tid = read_jstring(env, task_id);
    make_jstring(env, &apply_reminder_action_impl(&dir, &kind, &tid, now_ms))
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeSearch(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    query: JString,
) -> JString {
    let dir = read_jstring(env, storage_dir);
    let q = read_jstring(env, query);
    make_jstring(env, &search_impl(&dir, &q))
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeIngestShare(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    list_id: JString,
    subject: JString,
    text: JString,
    images_json: JString,
    now_ms: JLong,
) -> JString {
    let dir = read_jstring(env, storage_dir);
    let lid = read_jstring(env, list_id);
    let sub = read_jstring(env, subject);
    let body = read_jstring(env, text);
    let imgs = read_jstring(env, images_json);
    make_jstring(env, &ingest_share_impl(&dir, &lid, &sub, &body, &imgs, now_ms))
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeSignIn(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    supabase_url: JString,
    pub_key: JString,
    email: JString,
    password: JString,
) -> JString {
    let dir = read_jstring(env, storage_dir);
    let url = read_jstring(env, supabase_url);
    let pk = read_jstring(env, pub_key);
    let em = read_jstring(env, email);
    let pw = read_jstring(env, password);
    make_jstring(env, &sign_in_impl(&dir, &url, &pk, &em, &pw))
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeSignUp(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    supabase_url: JString,
    pub_key: JString,
    email: JString,
    password: JString,
) -> JString {
    let dir = read_jstring(env, storage_dir);
    let url = read_jstring(env, supabase_url);
    let pk = read_jstring(env, pub_key);
    let em = read_jstring(env, email);
    let pw = read_jstring(env, password);
    make_jstring(env, &sign_up_impl(&dir, &url, &pk, &em, &pw))
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeSignOut(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    supabase_url: JString,
    pub_key: JString,
) -> JString {
    let dir = read_jstring(env, storage_dir);
    let url = read_jstring(env, supabase_url);
    let pk = read_jstring(env, pub_key);
    make_jstring(env, &sign_out_impl(&dir, &url, &pk))
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeSync(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    supabase_url: JString,
    pub_key: JString,
) -> JString {
    let dir = read_jstring(env, storage_dir);
    let url = read_jstring(env, supabase_url);
    let pk = read_jstring(env, pub_key);
    make_jstring(env, &sync_impl(&dir, &url, &pk))
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeGenerateRecoveryCode(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    supabase_url: JString,
    pub_key: JString,
) -> JString {
    let dir = read_jstring(env, storage_dir);
    let url = read_jstring(env, supabase_url);
    let pk = read_jstring(env, pub_key);
    make_jstring(env, &generate_recovery_code_impl(&dir, &url, &pk))
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeRecoverAccount(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    supabase_url: JString,
    pub_key: JString,
    email: JString,
    code: JString,
    new_password: JString,
) -> JString {
    let dir = read_jstring(env, storage_dir);
    let url = read_jstring(env, supabase_url);
    let pk = read_jstring(env, pub_key);
    let em = read_jstring(env, email);
    let rc = read_jstring(env, code);
    let np = read_jstring(env, new_password);
    make_jstring(env, &recover_account_impl(&dir, &url, &pk, &em, &rc, &np))
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeShareAction(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    supabase_url: JString,
    pub_key: JString,
    action_json: JString,
) -> JString {
    let dir = read_jstring(env, storage_dir);
    let url = read_jstring(env, supabase_url);
    let pk = read_jstring(env, pub_key);
    let act = read_jstring(env, action_json);
    make_jstring(env, &share_action_impl(&dir, &url, &pk, &act))
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeAttachImage(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    supabase_url: JString,
    pub_key: JString,
    task_id: JString,
    jpeg_bytes: JByteArray,
    width: JInt,
    height: JInt,
    now_ms: JLong,
) -> JString {
    let dir = read_jstring(env, storage_dir);
    let url = read_jstring(env, supabase_url);
    let pk = read_jstring(env, pub_key);
    let tid = read_jstring(env, task_id);
    let bytes = read_jbytes(env, jpeg_bytes);
    make_jstring(env, &attach_image_impl(&dir, &url, &pk, &tid, &bytes, width, height, now_ms))
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeLoadImage(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    supabase_url: JString,
    pub_key: JString,
    list_shared_id: JString,
    image_ref_json: JString,
) -> JByteArray {
    let dir = read_jstring(env, storage_dir);
    let url = read_jstring(env, supabase_url);
    let pk = read_jstring(env, pub_key);
    let sid = read_jstring(env, list_shared_id);
    let iref = read_jstring(env, image_ref_json);
    let out = load_image_impl(&dir, &url, &pk, &sid, &iref);
    make_jbytes(env, &out)
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeExportBackup(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    supabase_url: JString,
    pub_key: JString,
    format: JString,
) -> JByteArray {
    let dir = read_jstring(env, storage_dir);
    let url = read_jstring(env, supabase_url);
    let pk = read_jstring(env, pub_key);
    let fmt = read_jstring(env, format);
    let out = export_backup_impl(&dir, &url, &pk, &fmt);
    make_jbytes(env, &out)
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeImportBackup(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    backup_bytes: JByteArray,
) -> JString {
    let dir = read_jstring(env, storage_dir);
    let bytes = read_jbytes(env, backup_bytes);
    make_jstring(env, &import_backup_impl(&dir, &bytes))
}
