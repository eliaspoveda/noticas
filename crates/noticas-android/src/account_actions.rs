use crate::auth::{kept_paths, password_email_of, remove_kept_paths, sign_out_impl, valid_token};
use crate::runtime::{hold, runtime};
use crate::store::{
    begin_long, err_json, invalidate_store_cache, ok_board_response,
    read_local_store_locked, update_account, AccountState, LocalStore,
};
use noticas_core::crypto::{
    derive_account_keys, import_recovery_code, new_recovery_code, normalize_account_email,
    open_workspace_key, seal_workspace_key,
};
use noticas_core::model::initial_state;
use noticas_remote::{is_api_key_401, HttpError, RemoteError, SupabaseClient};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::Path;

fn is_jwt_401(e: &HttpError) -> bool {
    matches!(e, HttpError::Status { status: 401, .. }) && !is_api_key_401(e)
}

/// Handles self-service account actions (recovery status/rotation, display name, password, email change,
/// account deletion). Returns `Some(Ok(json_response))` when handled, `Some(Err(RemoteError::Unauthorized))`
/// when the caller should refresh the access token and retry, or `None` to fall through to sharing actions.
#[allow(clippy::too_many_arguments)]
pub(crate) fn try_handle_account_action(
    storage_dir: &str,
    supabase_url: &str,
    pub_key: &str,
    dir: &Path,
    acc: &mut AccountState,
    ws_key: &[u8; 32],
    client: &SupabaseClient,
    token: &str,
    action: &Value,
    kind: &str,
) -> Option<Result<String, RemoteError>> {
    if kind == "account_recovery_status" {
        // `known` says the server answered; the board's reminder (recovery-reminder.js) needs to be sure there is none.
        let found = match client.get_recovery_code(token, &acc.id) {
            Err(e) if is_jwt_401(&e) => return Some(Err(RemoteError::from_http(&e))),
            other => other,
        };
        let has = found.as_ref().ok().and_then(|f| f.as_ref()).is_some();
        let created_at = client
            .get_user(token)
            .ok()
            .and_then(|u| u.get("created_at").and_then(|v| v.as_str()).map(str::to_string))
            .unwrap_or_default();
        return Some(Ok(
            json!({ "ok": true, "hasRecoveryCode": has, "known": found.is_ok(), "createdAt": created_at })
                .to_string(),
        ));
    }
    if kind == "account_set_name" {
        let raw_name = action.get("name").and_then(|v| v.as_str()).unwrap_or("");
        let Some(trimmed) = noticas_core::crypto::account_name(raw_name) else {
            return Some(Ok(err_json(
                "Use a name of up to 50 characters, without links, email addresses or phone numbers.",
            )));
        };
        let current_name = acc
            .session
            .get("user")
            .and_then(|u| u.get("user_metadata"))
            .and_then(|m| m.get("noticas_name"))
            .and_then(|v| v.as_str())
            .unwrap_or("");
        if trimmed != current_name {
            if let Err(e) =
                client.update_user(token, &json!({ "data": { "noticas_name": trimmed } }))
            {
                if is_jwt_401(&e) {
                    return Some(Err(RemoteError::from_http(&e)));
                }
                if e.is_unreachable() {
                    return Some(Ok(err_json("Connect to the internet to save your name.")));
                }
                if matches!(&e, HttpError::Status { status: 429, .. }) {
                    return Some(Ok(err_json("Too many requests. Wait a moment and try again.")));
                }
                return Some(Ok(err_json("Couldn’t save your name. Try again.")));
            }
            let _ = update_account(dir, acc, |a| {
                if let Some(user_obj) = a.session.get_mut("user").and_then(|v| v.as_object_mut()) {
                    let meta = user_obj.entry("user_metadata").or_insert_with(|| json!({}));
                    if let Some(m) = meta.as_object_mut() {
                        m.insert("noticas_name".to_string(), Value::String(trimmed.clone()));
                    }
                }
            });
        }
        let store = read_local_store_locked(dir).unwrap_or_else(|| LocalStore {
            workspace: initial_state(Some(&acc.id)),
            revision: None,
            generation: 0,
            pending: false,
            started_blank: false,
            base: None,
            shared_lists: HashMap::new(),
            shared_categories: HashMap::new(),
            stamp: Default::default(),
        });
        return Some(Ok(ok_board_response(dir, &store, Some(acc), "synced")));
    }
    if kind == "account_change_password" {
        let current_pw = action
            .get("currentPassword")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let new_pw = action
            .get("newPassword")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let n = new_pw.chars().count();
        if n < crate::auth::MIN_PASSWORD_LEN {
            return Some(Ok(err_json(&format!(
                "Use at least {} characters. This one has {n}.",
                crate::auth::MIN_PASSWORD_LEN
            ))));
        }
        let pw_email = password_email_of(acc);
        let old_derived = derive_account_keys(&pw_email, current_pw);
        let reauth = match client.sign_in_with_password(&pw_email, &old_derived.credential) {
            Ok(s) => s,
            Err(e) => {
                if e.is_unreachable() {
                    return Some(Ok(err_json(
                        "Couldn’t change your password. Check your connection and try again.",
                    )));
                }
                if matches!(&e, HttpError::Status { status: 429, .. }) {
                    return Some(Ok(err_json("Too many requests. Wait a moment and try again.")));
                }
                return Some(Ok(err_json("Incorrect password.")));
            }
        };
        let reauth_uid = reauth
            .get("user")
            .and_then(|u| u.get("id"))
            .and_then(|v| v.as_str());
        if let Some(rtok) = reauth.get("access_token").and_then(|v| v.as_str()) {
            let _ = client.sign_out(rtok);
        }
        if reauth_uid != Some(acc.id.as_str()) {
            return Some(Ok(err_json("Incorrect password.")));
        }
        let address = normalize_account_email(&acc.email);
        let new_derived = derive_account_keys(&address, new_pw);
        let ctx = format!("noticas.password.v1:{address}");
        let new_sealed = match seal_workspace_key(ws_key, &new_derived.wrapping_key, &ctx) {
            Ok(s) => s,
            Err(e) => return Some(Ok(err_json(&e.to_string()))),
        };
        let update_payload = json!({
            "password": new_derived.credential,
            "current_password": old_derived.credential,
            "data": { "noticas_password_key": new_sealed, "noticas_password_email": address }
        });
        let mut update_res = client.update_user(token, &update_payload);
        if matches!(&update_res, Err(e) if is_jwt_401(e)) {
            if let Ok(fresh_tok) = valid_token(dir, client, acc, true) {
                update_res = client.update_user(&fresh_tok, &update_payload);
            }
        }
        if let Err(e) = update_res {
            if matches!(&e, HttpError::Status { status: 429, .. }) {
                return Some(Ok(err_json("Too many requests. Wait a moment and try again.")));
            }
            let code = e.json_body().and_then(|j| {
                j.get("error_code")
                    .or_else(|| j.get("code"))
                    .and_then(|v| v.as_str())
                    .map(str::to_string)
            });
            return Some(Ok(err_json(match code.as_deref() {
                Some("current_password_invalid") => "Incorrect password.",
                Some("same_password") => "Choose a different password from your current one.",
                Some("weak_password") => "That password is too weak. Choose a stronger one.",
                Some("session_not_found" | "session_expired") => {
                    "Sign in again before changing your password."
                }
                _ if is_jwt_401(&e) => "Sign in again before changing your password.",
                _ => "Couldn’t change your password. Check your connection and try again.",
            })));
        }
        if let Ok(fresh) = client.sign_in_with_password(&address, &new_derived.credential) {
            let _ = update_account(dir, acc, |a| a.session = fresh.clone());
        }
        return Some(Ok(json!({ "ok": true }).to_string()));
    }
    // Recovery code: made here and shown first, saved only once the person says they kept it.
    if kind == "recovery_prepare" {
        let code = new_recovery_code();
        let wrap = match import_recovery_code(&code) {
            Ok(w) => w,
            Err(_) => {
                return Some(Ok(err_json(
                    "Couldn’t create a recovery code. Sign in again on this device and try again.",
                )))
            }
        };
        let ctx = format!("noticas.recovery.v1:{}", acc.id);
        return Some(Ok(match seal_workspace_key(ws_key, &wrap, &ctx) {
            Ok(envelope) => json!({ "ok": true, "code": code, "envelope": envelope }).to_string(),
            Err(_) => err_json(
                "Couldn’t create a recovery code. Sign in again on this device and try again.",
            ),
        }));
    }
    if kind == "recovery_save" {
        let envelope = action.get("envelope").and_then(|v| v.as_str()).unwrap_or("");
        let has_previous = action.get("previous").is_some();
        if has_previous {
            let previous = action.get("previous").and_then(|v| v.as_str());
            return match client.save_recovery_code_cas(token, &acc.id, envelope, previous) {
                Ok(true) => Some(Ok(json!({ "ok": true }).to_string())),
                Ok(false) => Some(Ok(err_json(
                    "Another device changed your recovery code. Close this dialog and create a new one.",
                ))),
                Err(e) if is_jwt_401(&e) => Some(Err(RemoteError::from_http(&e))),
                Err(_) => Some(Ok(err_json(
                    "Couldn’t save your recovery code. Check your connection and try again.",
                ))),
            };
        }
        return match client.save_recovery_code(token, &acc.id, envelope) {
            Ok(()) => Some(Ok(json!({ "ok": true }).to_string())),
            Err(e) if is_jwt_401(&e) => Some(Err(RemoteError::from_http(&e))),
            Err(HttpError::Status { status: 409, .. }) => Some(Ok(err_json(
                "Another device changed your recovery code. Close this dialog and create a new one.",
            ))),
            Err(_) => Some(Ok(err_json(
                "Couldn’t save your recovery code. Check your connection and try again.",
            ))),
        };
    }
    // Resetting from Settings: the code goes out first, so a failure leaves the person signed in.
    if kind == "account_reset_password" {
        let email = normalize_account_email(&acc.email);
        if let Err(e) = client.auth_post("/auth/v1/recover", &json!({ "email": email })) {
            let limited = matches!(&e, HttpError::Status { status: 429, .. });
            return Some(Ok(err_json(if limited {
                "Too many requests. Wait a moment and try again."
            } else {
                "Couldn’t change your password. Check your connection and try again."
            })));
        }
        let out = sign_out_impl(storage_dir, supabase_url, pub_key);
        let mut v: Value = serde_json::from_str(&out)
            .unwrap_or_else(|_| json!({ "ok": true, "signedIn": false }));
        v["pendingCode"] = json!(email);
        return Some(Ok(v.to_string()));
    }
    // The email change (auth.js requestEmailChange): the sign-in credential and the password envelope come from the
    // address, so the new one's are made first and saved once both codes are confirmed.
    if kind == "email_change_request" {
        let current = normalize_account_email(&acc.email);
        let next = normalize_account_email(
            action.get("email").and_then(|v| v.as_str()).unwrap_or(""),
        );
        let password = action
            .get("password")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        if next == current {
            return Some(Ok(err_json("Enter a different email from your current one.")));
        }
        let pw_email = password_email_of(acc);
        let derived = derive_account_keys(&pw_email, password);
        let reauth = match client.sign_in_with_password(&pw_email, &derived.credential) {
            Ok(s) => s,
            Err(e) => {
                if e.is_unreachable() {
                    return Some(Ok(err_json(
                        "Couldn’t change your email. Check your connection and try again.",
                    )));
                }
                if matches!(&e, HttpError::Status { status: 429, .. }) {
                    return Some(Ok(err_json("Too many requests. Wait a moment and try again.")));
                }
                return Some(Ok(err_json("Incorrect password.")));
            }
        };
        let reauth_uid = reauth
            .get("user")
            .and_then(|u| u.get("id"))
            .and_then(|v| v.as_str());
        if let Some(rtok) = reauth.get("access_token").and_then(|v| v.as_str()) {
            let _ = client.sign_out(rtok);
        }
        if reauth_uid != Some(acc.id.as_str()) {
            return Some(Ok(err_json("Incorrect password.")));
        }
        let next_derived = derive_account_keys(&next, password);
        let sealed = match seal_workspace_key(
            ws_key,
            &next_derived.wrapping_key,
            &format!("noticas.password.v1:{next}"),
        ) {
            Ok(s) => s,
            Err(e) => return Some(Ok(err_json(&e.to_string()))),
        };
        let update_payload = json!({ "email": next, "data": { "noticas_password_email": pw_email } });
        let mut update_res = client.update_user(token, &update_payload);
        if matches!(&update_res, Err(e) if is_jwt_401(e)) {
            if let Ok(fresh_tok) = valid_token(dir, client, acc, true) {
                update_res = client.update_user(&fresh_tok, &update_payload);
            }
        }
        if let Err(e) = update_res {
            let limited = matches!(&e, HttpError::Status { status: 429, .. });
            return Some(Ok(err_json(if limited {
                "Too many requests. Wait a moment and try again."
            } else {
                "Couldn’t change your email. Check your connection and try again."
            })));
        }
        return Some(Ok(
            json!({ "ok": true, "pending": {
                "current": current, "email": next, "currentPassword": derived.credential,
                "credentials": { "password": next_derived.credential,
                    "data": { "noticas_password_key": sealed, "noticas_password_email": next } },
                "confirmed": []
            } })
            .to_string(),
        ));
    }
    if kind == "email_change_confirm" {
        let mut pending = action.get("pending").cloned().unwrap_or(Value::Null);
        let codes = action.get("codes").cloned().unwrap_or(Value::Null);
        let current = pending
            .get("current")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let next = pending
            .get("email")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let mut confirmed: Vec<String> = pending
            .get("confirmed")
            .and_then(|v| v.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|x| x.as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default();
        let answer = |pending: &Value, error: Option<&str>| {
            let mut v = json!({ "ok": error.is_none(), "pending": pending });
            if let Some(e) = error {
                v["error"] = json!(e);
            }
            v.to_string()
        };
        for address in [current.clone(), next.clone()] {
            if confirmed.contains(&address) {
                continue;
            }
            let code = codes
                .get(&address)
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            match client.auth_post(
                "/auth/v1/verify",
                &json!({ "type": "email_change", "email": address, "token": code }),
            ) {
                Ok(_) => {
                    confirmed.push(address.clone());
                    pending["confirmed"] = json!(confirmed);
                }
                Err(e) => {
                    let msg = if matches!(&e, HttpError::Status { status: 429, .. }) {
                        "Too many requests. Wait a moment and try again."
                    } else if e.is_unreachable() {
                        "Couldn’t change your email. Check your connection and try again."
                    } else {
                        "This code is incorrect or has expired. Check the code or request a new one."
                    };
                    return Some(Ok(answer(&pending, Some(msg))));
                }
            }
        }
        let mut active_token = token.to_string();
        let mut user_res = client.get_user(&active_token);
        if matches!(&user_res, Err(e) if is_jwt_401(e)) {
            if let Ok(fresh_tok) = valid_token(dir, client, acc, true) {
                active_token = fresh_tok;
                user_res = client.get_user(&active_token);
            }
        }
        let user = match user_res {
            Ok(u) => u,
            Err(e) if e.is_unreachable() => {
                return Some(Ok(answer(
                    &pending,
                    Some("Couldn’t change your email. Check your connection and try again."),
                )))
            }
            Err(_) => {
                return Some(Ok(answer(
                    &pending,
                    Some("Sign in again before changing your email."),
                )))
            }
        };
        if user.get("id").and_then(|v| v.as_str()) != Some(acc.id.as_str()) {
            return Some(Ok(answer(
                &pending,
                Some("Sign in again before changing your email."),
            )));
        }
        if user
            .get("email")
            .and_then(|v| v.as_str())
            .map(normalize_account_email)
            .as_deref()
            != Some(next.as_str())
        {
            return Some(Ok(answer(
                &pending,
                Some("Couldn’t change your email. Check your connection and try again."),
            )));
        }
        let _ = update_account(dir, acc, |a| {
            a.email = next.clone();
            if let Some(obj) = a.session.as_object_mut() {
                obj.insert("user".into(), user.clone());
            }
        });
        let mut payload = pending.get("credentials").cloned().unwrap_or(json!({}));
        payload["current_password"] = pending
            .get("currentPassword")
            .cloned()
            .unwrap_or(Value::Null);
        let mut upd = client.update_user(&active_token, &payload);
        if matches!(&upd, Err(e) if is_jwt_401(e)) {
            if let Ok(fresh_tok) = valid_token(dir, client, acc, true) {
                upd = client.update_user(&fresh_tok, &payload);
            }
        }
        if upd.is_err() {
            let mut v: Value = serde_json::from_str(&answer(
                &pending,
                Some("Couldn’t change your email. Check your connection and try again."),
            ))
            .unwrap_or_else(|_| json!({ "ok": false, "pending": pending }));
            v["unfinished"] = json!(true);
            return Some(Ok(v.to_string()));
        }
        let cred = payload
            .get("password")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        if let Ok(fresh) = client.sign_in_with_password(&next, &cred) {
            let _ = update_account(dir, acc, |a| a.session = fresh.clone());
        }
        return Some(Ok(json!({ "ok": true, "email": next }).to_string()));
    }
    // The email changed but its sign-in details weren't saved: the password opens the envelope for the old address.
    if kind == "email_change_finish" {
        let password = action
            .get("password")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let user = match client.get_user(token) {
            Ok(u) => u,
            Err(e) if is_jwt_401(&e) => return Some(Err(RemoteError::from_http(&e))),
            Err(e) if e.is_unreachable() => {
                return Some(Ok(err_json(
                    "Couldn’t change your email. Check your connection and try again.",
                )))
            }
            Err(_) => {
                return Some(Ok(err_json("Sign in again before changing your email.")));
            }
        };
        if user.get("id").and_then(|v| v.as_str()) != Some(acc.id.as_str()) {
            return Some(Ok(err_json("Sign in again before changing your email.")));
        }
        let email = user
            .get("email")
            .and_then(|v| v.as_str())
            .map(normalize_account_email)
            .unwrap_or_default();
        let meta = user.get("user_metadata");
        let previous = meta
            .and_then(|m| m.get("noticas_password_email"))
            .and_then(|v| v.as_str())
            .map(normalize_account_email)
            .unwrap_or_else(|| email.clone());
        if previous == email {
            if !email.is_empty() && email != acc.email {
                let _ = update_account(dir, acc, |a| a.email = email.clone());
            }
            return Some(Ok(json!({ "ok": true, "email": email }).to_string()));
        }
        let derived = derive_account_keys(&previous, password);
        let envelope = meta
            .and_then(|m| m.get("noticas_password_key"))
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let key = match open_workspace_key(
            envelope,
            &derived.wrapping_key,
            &format!("noticas.password.v1:{previous}"),
        ) {
            Ok(k) => k,
            Err(_) => return Some(Ok(err_json("Incorrect password."))),
        };
        let next_derived = derive_account_keys(&email, password);
        let sealed = match seal_workspace_key(
            &key,
            &next_derived.wrapping_key,
            &format!("noticas.password.v1:{email}"),
        ) {
            Ok(s) => s,
            Err(e) => return Some(Ok(err_json(&e.to_string()))),
        };
        let upd_payload = json!({
            "password": next_derived.credential,
            "current_password": derived.credential,
            "data": { "noticas_password_key": sealed, "noticas_password_email": email },
        });
        let mut upd_res = client.update_user(token, &upd_payload);
        if matches!(&upd_res, Err(e) if is_jwt_401(e)) {
            if let Ok(fresh_tok) = valid_token(dir, client, acc, true) {
                upd_res = client.update_user(&fresh_tok, &upd_payload);
            }
        }
        if upd_res.is_err() {
            return Some(Ok(err_json(
                "Couldn’t change your email. Check your connection and try again.",
            )));
        }
        let fresh = client
            .sign_in_with_password(&email, &next_derived.credential)
            .ok();
        let _ = update_account(dir, acc, |a| {
            a.email = email.clone();
            if let Some(ref s) = fresh {
                a.session = s.clone();
            }
        });
        return Some(Ok(json!({ "ok": true, "email": email }).to_string()));
    }
    // Whether the email changed without its sign-in details (emailChangeUnfinished).
    if kind == "account_email_status" {
        let user = match client.get_user(token) {
            Ok(u) => u,
            Err(e) if is_jwt_401(&e) => return Some(Err(RemoteError::from_http(&e))),
            Err(e) => return Some(Err(RemoteError::from_http(&e))),
        };
        let email = user
            .get("email")
            .and_then(|v| v.as_str())
            .map(normalize_account_email)
            .unwrap_or_default();
        let meta = user.get("user_metadata");
        let has_key = meta.and_then(|m| m.get("noticas_password_key")).is_some();
        let previous = meta
            .and_then(|m| m.get("noticas_password_email"))
            .and_then(|v| v.as_str())
            .map(normalize_account_email)
            .unwrap_or_else(|| email.clone());
        if !email.is_empty() && email != acc.email {
            let _ = update_account(dir, acc, |a| a.email = email.clone());
        }
        return Some(Ok(
            json!({ "ok": true, "email": email, "unfinished": has_key && previous != email })
                .to_string(),
        ));
    }
    if kind == "account_delete" {
        let pw = action
            .get("password")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let pw_email = password_email_of(acc);
        let derived = derive_account_keys(&pw_email, pw);
        let fresh = match client.sign_in_with_password(&pw_email, &derived.credential) {
            Ok(s) => s,
            Err(e) if e.is_unreachable() => {
                return Some(Ok(err_json(
                    "Couldn’t delete your account. Check your connection and try again.",
                )))
            }
            Err(HttpError::Status { status: 429, .. }) => {
                return Some(Ok(err_json("Too many requests. Wait a moment and try again.")))
            }
            Err(_) => return Some(Ok(err_json("Incorrect password."))),
        };
        let fresh_tok = fresh
            .get("access_token")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let fresh_uid = fresh
            .get("user")
            .and_then(|u| u.get("id"))
            .and_then(|v| v.as_str());
        if fresh_tok.is_empty() || fresh_uid != Some(acc.id.as_str()) {
            if !fresh_tok.is_empty() {
                let _ = client.sign_out(fresh_tok);
            }
            return Some(Ok(err_json("Incorrect password.")));
        }
        return Some(Ok(match client.invoke_function(fresh_tok, "delete-account", &json!({})) {
            Ok(resp) if resp.get("deleted").and_then(|v| v.as_bool()) == Some(true) => {
                let _round = begin_long();
                let _acc_guard = runtime().hold_account_lock();
                let _store = hold(&runtime().store_lock);
                crate::conflict::clear(dir, &acc.id);
                crate::conflict::clear(dir, "");
                remove_kept_paths(&kept_paths(dir, &acc.id));
                crate::keystore::remove_device_key(dir, &acc.id);
                let _ = fs::remove_file(dir.join(format!("recoveries-{}.json", acc.id)));
                let _ = fs::remove_file(dir.join("account.json"));
                let _ = fs::remove_file(dir.join("workspace.json"));
                let _ = fs::remove_file(dir.join("sync_base.json"));
                invalidate_store_cache(dir);
                let _ = fs::remove_file(dir.join("reminders_published"));
                crate::images::forget(dir);
                let _ = fs::remove_dir_all(dir.join("images"));
                runtime().reset_for_account_exit(dir);
                json!({ "ok": true, "signedIn": false }).to_string()
            }
            Ok(_) => {
                let _ = client.sign_out(fresh_tok);
                err_json("Could not delete account. Please try again.")
            }
            Err(e) => {
                let _ = client.sign_out(fresh_tok);
                if e.is_unreachable() {
                    err_json("Couldn’t delete your account. Check your connection and try again.")
                } else if let HttpError::Status { status: 403, .. } = &e {
                    let code = e.json_body().and_then(|j| {
                        j.get("code")
                            .or_else(|| j.get("error_code"))
                            .and_then(|v| v.as_str())
                            .map(str::to_string)
                    });
                    if code.as_deref() == Some("password_changed_recently") {
                        err_json("You changed your password recently. Wait a moment before deleting your account.")
                    } else {
                        err_json("Sign in again before deleting your account.")
                    }
                } else if matches!(&e, HttpError::Status { status: 401 | 403, .. }) {
                    err_json("Sign in again before deleting your account.")
                } else {
                    err_json("Could not delete account. Please try again.")
                }
            }
        }));
    }
    None
}
