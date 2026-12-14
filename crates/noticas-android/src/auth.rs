use crate::http::{HttpError, SupabaseClient};
use crate::runtime::{hold, runtime};
use crate::store::{
    dir_path, err_json, invalidate_store_cache, local_unreadable, read_account, read_local_store,
    set_local_unreadable, set_sync_trouble, update_account, workspace_key_of, write_account,
    AccountState, begin_long,
};
use crate::sync::sync_impl;
use noticas_core::crypto::{
    base64url, derive_account_keys, import_recovery_code, is_uuid_lower, new_account_key_pair,
    new_recovery_code, new_signing_key_pair, new_workspace_key, normalize_account_email,
    open_workspace_key, seal_workspace_key, trust_saved_session,
};
use noticas_core::reminders::now_unix_ms;
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};

pub(crate) fn sign_in_impl(storage_dir: &str, supabase_url: &str, pub_key: &str, email: &str, password: &str) -> String {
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
                return err_json("Couldn’t reach Noticas sign-in. Check your connection and try again.");
            }
            if let Some(j) = e.json_body() {
                if j.get("error_code").and_then(|v| v.as_str()) == Some("email_not_confirmed") {
                    // The board asks for the code sent to the address, as the web's sign-in does.
                    return json!({ "ok": false, "confirmEmail": true, "email": address }).to_string();
                }
            }
            return err_json("Sign-in failed. Check your email and password.");
        }
    };
    let Some(user) = session.get("user") else {
        return err_json("Sign-in failed. Check your email and password.");
    };
    let Some(user_id) = user.get("id").and_then(|v| v.as_str()).filter(|s| is_uuid_lower(s)) else {
        return err_json("Sign-in failed. Check your email and password.");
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
    // Changes this account left unsynced when it signed out here come back and sync now.
    let kept = kept_paths(&dir, &acc.id);
    if kept.workspace.exists() {
        let _store = hold(&runtime().store_lock);
        let _ = fs::remove_dir_all(dir.join("images"));
        let _ = fs::remove_file(crate::images::queue_path(&dir));
        if fs::rename(&kept.workspace, dir.join("workspace.json")).is_ok() {
            let _ = fs::rename(&kept.images, dir.join("images"));
            let _ = fs::rename(&kept.uploads, crate::images::queue_path(&dir));
            invalidate_store_cache(&dir);
        }
    }
    sync_impl(storage_dir, supabase_url, pub_key)
}

pub(crate) fn sign_up_impl(storage_dir: &str, supabase_url: &str, pub_key: &str, email: &str, password: &str) -> String {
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
            let code = e.json_body().and_then(|j| {
                j.get("error_code").or_else(|| j.get("code")).and_then(|v| v.as_str()).map(str::to_string)
            });
            if !matches!(code.as_deref(), Some("user_already_exists") | Some("email_exists")) {
                return err_json("Something went wrong. Try again.");
            }
            Value::Null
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

/// The address the account's password envelope was made with.
pub(crate) fn password_email_of(acc: &AccountState) -> String {
    acc.session
        .get("user")
        .and_then(|u| u.get("user_metadata"))
        .and_then(|m| m.get("noticas_password_email"))
        .and_then(|v| v.as_str())
        .map(normalize_account_email)
        .unwrap_or_else(|| normalize_account_email(&acc.email))
}

/// Fresh keys for an account: a workspace key sealed under the password, and the account and signing key pairs.
fn new_account_metadata(address: &str, password: &str) -> Result<(String, Value), String> {
    let derived = derive_account_keys(address, password);
    let ws_key = new_workspace_key();
    let ctx = format!("noticas.password.v1:{address}");
    let sealed_pw = seal_workspace_key(&ws_key, &derived.wrapping_key, &ctx).map_err(|e| e.to_string())?;
    let acc_pair = new_account_key_pair(&ws_key).map_err(|e| e.to_string())?;
    let sign_pair = new_signing_key_pair(&ws_key).map_err(|e| e.to_string())?;
    Ok((
        derived.credential,
        json!({
            "noticas_password_key": sealed_pw,
            "noticas_password_email": address,
            "noticas_public_key": acc_pair.public_key,
            "noticas_private_key": acc_pair.private_key,
            "noticas_signing_public_key": sign_pair.public_key,
            "noticas_signing_private_key": sign_pair.private_key,
        }),
    ))
}

fn auth_error(e: &HttpError, fallback: &str) -> String {
    if e.is_unreachable() {
        return err_json("Couldn’t reach Noticas sign-in. Check your connection and try again.");
    }
    err_json(fallback)
}

/// The steps of the web's email-code screens (self-service-auth.js): verifying a sign-up or reset code, sending
/// codes, and saving the password that follows one. A verified code's session goes back to the board, which keeps
/// it only while its screen is open, and comes back with the next step.
pub(crate) fn auth_step_impl(storage_dir: &str, supabase_url: &str, pub_key: &str, step_json: &str) -> String {
    const CODE_REJECTED: &str = "This code is incorrect or has expired. Check the code or request a new one.";
    const FAILED: &str = "Something went wrong. Try again.";
    let step: Value = match serde_json::from_str(step_json) {
        Ok(v) => v,
        Err(e) => return err_json(&format!("Invalid step: {e}")),
    };
    let field = |k: &str| step.get(k).and_then(|v| v.as_str()).unwrap_or("").to_string();
    let address = normalize_account_email(&field("email"));
    let client = SupabaseClient::new(supabase_url, pub_key);
    let session_token = |s: &Value| s.get("access_token").and_then(|v| v.as_str()).unwrap_or("").to_string();
    match field("type").as_str() {
        "resend_signup" => match client.auth_post("/auth/v1/resend", &json!({ "type": "signup", "email": address })) {
            Ok(_) => json!({ "ok": true }).to_string(),
            Err(e) => {
                let code = e.json_body().and_then(|j| j.get("error_code").and_then(|v| v.as_str()).map(str::to_string));
                if code.as_deref() == Some("user_not_found") { json!({ "ok": true }).to_string() } else { auth_error(&e, FAILED) }
            }
        },
        "send_reset" => match client.auth_post("/auth/v1/recover", &json!({ "email": address })) {
            Ok(_) => json!({ "ok": true }).to_string(),
            Err(e) => auth_error(&e, FAILED),
        },
        kind @ ("verify_signup" | "verify_recovery") => {
            let otp_type = if kind == "verify_signup" { "signup" } else { "recovery" };
            let session = match client.auth_post(
                "/auth/v1/verify",
                &json!({ "type": otp_type, "email": address, "token": field("code").trim() }),
            ) {
                Ok(s) if !session_token(&s).is_empty() => s,
                Ok(_) => return err_json(CODE_REJECTED),
                Err(e) => return auth_error(&e, CODE_REJECTED),
            };
            // Read from the server: the answer to the code can show the account as it was before it.
            let user = client.get_user(&session_token(&session)).unwrap_or_else(|_| session.get("user").cloned().unwrap_or(Value::Null));
            let has_key = user.get("user_metadata").and_then(|m| m.get("noticas_password_key")).and_then(|v| v.as_str()).is_some();
            let password = field("password");
            if kind == "verify_signup" && password.chars().count() >= 15 {
                return claim_and_sign_in(storage_dir, supabase_url, pub_key, &client, &session, &user, &address, &password);
            }
            json!({ "ok": true, "session": session, "hasPasswordKey": has_key }).to_string()
        }
        // A verified sign-up that still has no password of its own.
        "first_password" => {
            let session = step.get("session").cloned().unwrap_or(Value::Null);
            let user = client.get_user(&session_token(&session)).unwrap_or(Value::Null);
            claim_and_sign_in(storage_dir, supabase_url, pub_key, &client, &session, &user, &address, &field("password"))
        }
        // choosePassword: a new password after a reset code, keeping the notes with the recovery code.
        "reset_password" => {
            let session = step.get("session").cloned().unwrap_or(Value::Null);
            let token = session_token(&session);
            let user = match client.get_user(&token) {
                Ok(u) => u,
                Err(e) => return auth_error(&e, "This password reset has expired. Return to sign in and request a new code."),
            };
            let user_id = user.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let email = user.get("email").and_then(|v| v.as_str()).map(normalize_account_email).unwrap_or(address.clone());
            let password = field("password");
            let code = field("recoveryCode");
            let mut key = None;
            if !code.trim().is_empty() {
                let wrap = match import_recovery_code(code.trim()) {
                    Ok(w) => w,
                    Err(_) => return err_json("That recovery code couldn’t unlock your notes. Check the code and try again."),
                };
                let env = match client.get_recovery_code(&token, &user_id) {
                    Ok(Some(w)) => w,
                    Ok(None) => return err_json("That recovery code couldn’t unlock your notes. Check the code and try again."),
                    Err(_) => return err_json("Couldn’t check your recovery code. Check your connection and try again."),
                };
                let owner_ctx = format!("noticas.recovery.v1:{user_id}");
                match open_workspace_key(&env, &wrap, &owner_ctx).or_else(|_| open_workspace_key(&env, &wrap, "noticas.recovery.v1")) {
                    Ok(k) => key = Some(k),
                    Err(_) => return err_json("That recovery code couldn’t unlock your notes. Check the code and try again."),
                }
            }
            let account_only = step.get("accountOnly").and_then(|v| v.as_bool()).unwrap_or(false);
            if key.is_none() && !account_only {
                return err_json("Enter your recovery code or choose to reset sign-in only.");
            }
            let derived = derive_account_keys(&email, &password);
            let mut payload = json!({ "password": derived.credential });
            if let Some(k) = &key {
                let ctx = format!("noticas.password.v1:{email}");
                let sealed = match seal_workspace_key(k, &derived.wrapping_key, &ctx) {
                    Ok(s) => s,
                    Err(e) => return err_json(&e.to_string()),
                };
                payload["data"] = json!({ "noticas_password_key": sealed, "noticas_password_email": email });
            }
            if let Err(e) = client.update_user(&token, &payload) {
                return auth_error(&e, "This password reset has expired. Return to sign in and request a new code.");
            }
            let _ = client.sign_out(&token);
            let notice = if key.is_some() {
                "Password updated. Sign in with your new password."
            } else {
                "Your sign-in password changed. To recover your notes, reset your password from a device that can still open them or use your recovery code."
            };
            json!({ "ok": true, "notice": notice, "email": email }).to_string()
        }
        // sharedListsAtStake: what "Delete account and start over" takes with it, as the server counts it.
        "shared_stake" => {
            let session = step.get("session").cloned().unwrap_or(Value::Null);
            match client.rpc(&session_token(&session), "noticas_account_shared_lists", &json!({})) {
                Ok(v) => {
                    let row = if v.is_array() { v.get(0).cloned().unwrap_or(Value::Null) } else { v };
                    if row.is_object() { json!({ "ok": true, "stake": row }).to_string() } else { json!({ "ok": true }).to_string() }
                }
                Err(_) => json!({ "ok": true }).to_string(),
            }
        }
        "start_over" => {
            let session = step.get("session").cloned().unwrap_or(Value::Null);
            let token = session_token(&session);
            match client.invoke_function(&token, "delete-account", &json!({})) {
                Ok(resp) if resp.get("deleted").and_then(|v| v.as_bool()) == Some(true) => {
                    json!({ "ok": true, "notice": "Your Noticas account was deleted.", "email": address }).to_string()
                }
                Ok(_) => err_json(FAILED),
                Err(e) => auth_error(&e, FAILED),
            }
        }
        "discard" => {
            let session = step.get("session").cloned().unwrap_or(Value::Null);
            let token = session_token(&session);
            if !token.is_empty() {
                let _ = client.sign_out(&token);
            }
            json!({ "ok": true }).to_string()
        }
        other => err_json(&format!("Unknown step: {other}")),
    }
}

/// claimAccount: whoever proved the address saves their password and keys on it, unless it already opens with this
/// password, then the account opens here as a sign-in does.
#[allow(clippy::too_many_arguments)]
fn claim_and_sign_in(
    storage_dir: &str, supabase_url: &str, pub_key: &str, client: &SupabaseClient,
    session: &Value, user: &Value, address: &str, password: &str,
) -> String {
    let token = session.get("access_token").and_then(|v| v.as_str()).unwrap_or("");
    let derived = derive_account_keys(address, password);
    let meta = user.get("user_metadata");
    let opens = meta
        .and_then(|m| m.get("noticas_password_key"))
        .and_then(|v| v.as_str())
        .map(|env| {
            let pw_email = meta
                .and_then(|m| m.get("noticas_password_email"))
                .and_then(|v| v.as_str())
                .map(normalize_account_email)
                .unwrap_or_else(|| address.to_string());
            open_workspace_key(env, &derived.wrapping_key, &format!("noticas.password.v1:{pw_email}")).is_ok()
        })
        .unwrap_or(false);
    if !opens {
        let (credential, mut data) = match new_account_metadata(address, password) {
            Ok(v) => v,
            Err(e) => return err_json(&e),
        };
        data["noticas_name"] = Value::Null;
        if let Err(e) = client.update_user(token, &json!({ "password": credential, "data": data })) {
            return auth_error(&e, "Couldn’t finish creating your account. Check your connection and try again.");
        }
    }
    let _ = client.sign_out(token);
    let result = sign_in_impl(storage_dir, supabase_url, pub_key, address, password);
    let ok = serde_json::from_str::<Value>(&result).ok().and_then(|v| v.get("ok").and_then(|b| b.as_bool())).unwrap_or(false);
    if ok {
        return result;
    }
    // The password is saved, so signing in works even though the account couldn't open here.
    json!({ "ok": true, "signedIn": false, "notice": "Email verified. Sign in to open your workspace.", "email": address }).to_string()
}

/// Where an account's unsynced copy waits after signing out, as the web keeps it: it syncs when that account
/// signs in here again.
pub(crate) struct KeptPaths {
    pub(crate) workspace: PathBuf,
    pub(crate) images: PathBuf,
    pub(crate) uploads: PathBuf,
}

pub(crate) fn kept_paths(dir: &Path, account_id: &str) -> KeptPaths {
    KeptPaths {
        workspace: dir.join(format!("kept-{account_id}.json")),
        images: dir.join(format!("kept-{account_id}-images")),
        uploads: dir.join(format!("kept-{account_id}-uploads.json")),
    }
}

pub(crate) fn remove_kept_paths(kept: &KeptPaths) {
    let _ = fs::remove_file(&kept.workspace);
    let _ = fs::remove_dir_all(&kept.images);
    let _ = fs::remove_file(&kept.uploads);
}

pub(crate) fn sign_out_impl(storage_dir: &str, supabase_url: &str, pub_key: &str) -> String {
    let dir = dir_path(storage_dir);
    let _round = begin_long();
    let _store = hold(&runtime().store_lock);
    if let Some(acc) = read_account(&dir) {
        if let Some(tok) = acc.session.get("access_token").and_then(|v| v.as_str()) {
            if !supabase_url.is_empty() {
                let client = SupabaseClient::new(supabase_url, pub_key);
                let _ = client.sign_out(tok);
            }
        }
        // Unsent changes, queued image uploads, or an unreadable copy are kept for the next sign-in to this account.
        let unsent = read_local_store(&dir).is_some_and(|s| s.pending)
            || local_unreadable().is_some()
            || crate::images::waiting(&dir) > 0;
        if is_uuid_lower(&acc.id) && unsent {
            let kept = kept_paths(&dir, &acc.id);
            let _ = fs::remove_dir_all(&kept.images);
            let _ = fs::remove_file(&kept.uploads);
            if fs::rename(dir.join("workspace.json"), &kept.workspace).is_ok() {
                let _ = fs::rename(dir.join("images"), &kept.images);
                let _ = fs::rename(crate::images::queue_path(&dir), &kept.uploads);
            }
        }
        crate::conflict::clear(&dir, &acc.id);
    }
    crate::conflict::clear(&dir, "");
    let _ = fs::remove_file(dir.join("account.json"));
    let _ = fs::remove_file(dir.join("workspace.json"));
    invalidate_store_cache(&dir);
    let _ = fs::remove_file(dir.join("reminders_published"));
    crate::images::forget(&dir);
    let _ = fs::remove_dir_all(dir.join("images"));
    set_local_unreadable(None);
    set_sync_trouble(None);
    runtime().set_newer_cloud(None);
    json!({ "ok": true, "signedIn": false }).to_string()
}

pub(crate) fn ensure_valid_token(dir: &Path, client: &SupabaseClient, acc: &mut AccountState) -> Result<String, String> {
    valid_token(dir, client, acc, false)
}

/// The session's access token, refreshed first when it is about to run out, or when `force`: the server turned it
/// down before its time.
pub(crate) fn valid_token(dir: &Path, client: &SupabaseClient, acc: &mut AccountState, force: bool) -> Result<String, String> {
    let sess_str = serde_json::to_string(&acc.session).unwrap_or_default();
    trust_saved_session(Some(&sess_str));
    let now_sec = now_unix_ms() / 1000;
    let exp_sec = acc.session.get("expires_at").and_then(|v| v.as_i64()).unwrap_or(0);
    if force || (exp_sec > 0 && exp_sec <= now_sec + 90) {
        if let Some(rt) = acc.session.get("refresh_token").and_then(|v| v.as_str()).map(|s| s.to_string()) {
            match client.refresh_token(&rt) {
                Ok(refreshed) => {
                    let _ = update_account(dir, acc, |a| a.session = refreshed.clone());
                }
                Err(e) if e.is_unreachable() => return Err("offline".to_string()),
                Err(_) => return Err("Session expired. Sign in again.".to_string()),
            }
        }
    }
    let tok = acc
        .session
        .get("access_token")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    noticas_core::crypto::trust_session_token(&tok);
    Ok(tok)
}

pub(crate) fn generate_recovery_code_impl(storage_dir: &str, supabase_url: &str, pub_key: &str) -> String {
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
    let ctx = format!("noticas.recovery.v1:{}", acc.id);
    let sealed = match seal_workspace_key(&ws_key, &wrap, &ctx) {
        Ok(s) => s,
        Err(e) => return err_json(&e.to_string()),
    };
    if !supabase_url.is_empty() {
        let client = SupabaseClient::new(supabase_url, pub_key);
        let token = match ensure_valid_token(&dir, &client, &mut acc) {
            Ok(t) => t,
            Err(e) => return err_json(&e),
        };
        if let Err(e) = client.save_recovery_code(&token, &acc.id, &sealed) {
            return err_json(&format!("Could not save recovery key: {e:?}"));
        }
    }
    json!({ "ok": true, "code": code }).to_string()
}

pub(crate) fn recover_account_impl(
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
    let mut rec_env = String::new();
    if !supabase_url.is_empty() {
        let client = SupabaseClient::new(supabase_url, pub_key);
        if let Ok(token) = ensure_valid_token(&dir, &client, &mut acc) {
            if let Ok(Some(w)) = client.get_recovery_code(&token, &acc.id) {
                rec_env = w;
            }
        }
    }
    if rec_env.is_empty() {
        rec_env = acc
            .session
            .get("user")
            .and_then(|u| u.get("user_metadata"))
            .and_then(|m| m.get("noticas_recovery_key"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
    }
    let owner_ctx = format!("noticas.recovery.v1:{}", acc.id);
    let ws_key = match open_workspace_key(&rec_env, &wrap, &owner_ctx)
        .or_else(|_| open_workspace_key(&rec_env, &wrap, "noticas.recovery.v1"))
    {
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

