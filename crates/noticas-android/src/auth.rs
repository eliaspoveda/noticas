use noticas_remote::{
    authenticate_with_password, is_api_key_401, new_account_metadata, password_email_from_session,
    refresh_session_if_needed, revoke_session, session_needs_refresh, HttpError, PasswordAuthError,
    RemoteError, SessionRefreshOutcome, SupabaseClient,
};
pub(crate) use noticas_remote::MIN_PASSWORD_LEN;
use crate::runtime::{hold, runtime};
use crate::store::{
    dir_path, err_json, invalidate_store_cache, local_unreadable, read_account, read_local_store,
    update_account, workspace_key_of, write_account, AccountState, begin_long,
};
use crate::sync::sync_impl;
use noticas_core::crypto::{
    base64url, derive_account_keys, import_recovery_code, is_account_public_key, is_uuid_lower,
    new_account_key_pair, new_recovery_code, new_workspace_key, normalize_account_email,
    open_workspace_key, seal_workspace_key, trust_saved_session, trust_session_token,
};
use noticas_core::reminders::now_unix_ms;
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};

pub(crate) fn ensure_account_key_pairs(
    dir: &Path,
    client: &SupabaseClient,
    token: &str,
    acc: &mut AccountState,
    ws_key: &[u8; 32],
) -> Result<noticas_remote::AccountKeyBundle, RemoteError> {
    let mut session_copy = acc.session.clone();
    let (bundle, saved_row) =
        noticas_remote::ensure_account_key_pairs(client, token, &mut session_copy, ws_key)?;
    if let Some(row) = saved_row {
        let _ = update_account(dir, acc, |a| {
            noticas_remote::auth::apply_saved_key_pair_fields(&mut a.session, &row);
        });
    }
    Ok(bundle)
}

pub(crate) fn sign_in_impl(storage_dir: &str, supabase_url: &str, pub_key: &str, email: &str, password: &str) -> String {
    sign_in_inner(storage_dir, supabase_url, pub_key, email, password, false)
}

fn sign_in_inner(storage_dir: &str, supabase_url: &str, pub_key: &str, email: &str, password: &str, from_sign_up: bool) -> String {
    let dir = dir_path(storage_dir);
    let client = SupabaseClient::new(supabase_url, pub_key);
    let authenticated = match authenticate_with_password(&client, email, password) {
        Ok(a) => a,
        Err(PasswordAuthError::MissingCredentials) => {
            return err_json("Enter your email and password.");
        }
        Err(PasswordAuthError::Unreachable) => {
            return json!({
                "ok": false,
                "error": "Couldn’t reach Noticas sign-in. Check your connection and try again.",
                "keepPassword": true,
            })
            .to_string();
        }
        Err(PasswordAuthError::ApiKeyUnavailable) => {
            return json!({
                "ok": false,
                "error": "Noticas sign-in isn’t available right now. Try again later.",
                "keepPassword": true,
            })
            .to_string();
        }
        Err(PasswordAuthError::RateLimited) => {
            return json!({
                "ok": false,
                "error": "Too many requests. Wait a moment and try again.",
                "keepPassword": true,
            })
            .to_string();
        }
        Err(PasswordAuthError::EmailNotConfirmed { email: address }) => {
            return json!({ "ok": false, "confirmEmail": true, "email": address }).to_string();
        }
        Err(PasswordAuthError::InvalidCredentials) => {
            return err_json("Sign-in failed. Check your email and password.");
        }
        Err(PasswordAuthError::MissingPasswordEnvelope) => {
            return err_json("Could not unlock your workspace key.");
        }
        Err(PasswordAuthError::UnlockFailed) => {
            return err_json("Could not unlock your tasks and notes with that password.");
        }
    };
    let wrapped_key = match crate::keystore::remember_device_key(
        &dir,
        &authenticated.user_id,
        &authenticated.workspace_key,
    ) {
        Ok(w) => w,
        Err(e) => {
            revoke_session(&client, &authenticated.session);
            return err_json(&e);
        }
    };
    let acc = AccountState {
        id: authenticated.user_id,
        email: authenticated.email,
        workspace_key_b64: String::new(),
        workspace_key_wrapped: Some(wrapped_key),
        session: authenticated.session.clone(),
    };
    {
        let _round = begin_long();
        if let Err(e) = write_account(&dir, &acc) {
            revoke_session(&client, &authenticated.session);
            return err_json(&e);
        }
        let _store = hold(&runtime().store_lock);
        crate::local_mode::migrate_local_workspace_to_account_locked(
            &dir,
            &acc.id,
            from_sign_up,
            now_unix_ms(),
        );
    }
    sync_impl(storage_dir, supabase_url, pub_key)
}

pub(crate) fn sign_up_impl(_storage_dir: &str, supabase_url: &str, pub_key: &str, email: &str, password: &str) -> String {
    let address = normalize_account_email(email);
    if address.is_empty() {
        return err_json("Enter a valid email address.");
    }
    let (credential, metadata) = if password.is_empty() {
        // Email-first sign-up: send a random throwaway password and no keys. The server clears it when the email is
        // confirmed, and the verified session sets the user's real password and keys on the next step.
        // Prefixed with "Na1!" so it always satisfies strict uppercase/lowercase/digit/symbol password policies.
        (format!("Na1!{}", base64url(&*new_workspace_key())), json!({}))
    } else {
        if password.chars().count() < MIN_PASSWORD_LEN {
            return err_json(&format!(
                "Enter a valid email and a password of at least {MIN_PASSWORD_LEN} characters."
            ));
        }
        match new_account_metadata(&address, password) {
            Ok(pair) => pair,
            Err(e) => return err_json(&e),
        }
    };
    let client = SupabaseClient::new(supabase_url, pub_key);
    let resp = match client.sign_up(&address, &credential, &metadata) {
        Ok(v) => v,
        Err(e) => {
            if e.is_unreachable() {
                return err_json("Noticas could not be reached.");
            }
            if is_api_key_401(&e) {
                return err_json("Noticas sign-in isn’t available right now. Try again later.");
            }
            if matches!(&e, HttpError::Status { status: 429, .. }) {
                return err_json("Too many requests. Wait a moment and try again.");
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
    if let Some(tok) = resp.get("access_token").and_then(|v| v.as_str()) {
        if !tok.is_empty() {
            // Email confirmation is required: never accept an immediate unconfirmed session.
            let _ = client.sign_out(tok);
            return err_json("Something went wrong. Try again.");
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
    password_email_from_session(&acc.session, &acc.email)
}

fn auth_error_message(e: &HttpError) -> &'static str {
    if e.is_unreachable() {
        return "Couldn’t reach Noticas sign-in. Check your connection and try again.";
    }
    if is_api_key_401(e) {
        return "Noticas sign-in isn’t available right now. Try again later.";
    }
    if matches!(e, HttpError::Status { status: 429, .. }) {
        return "Too many requests. Wait a moment and try again.";
    }
    ""
}

fn auth_error(e: &HttpError, fallback: &str) -> String {
    let msg = auth_error_message(e);
    err_json(if msg.is_empty() { fallback } else { msg })
}

fn auth_session_error(e: &HttpError, fallback: &str, session: &Value) -> String {
    let msg = auth_error_message(e);
    json!({
        "ok": false,
        "error": if msg.is_empty() { fallback } else { msg },
        "session": session,
    })
    .to_string()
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
            let code: String = field("code").chars().filter(|c| !c.is_whitespace()).collect();
            let session = match client.auth_post(
                "/auth/v1/verify",
                &json!({ "type": otp_type, "email": address, "token": code }),
            ) {
                Ok(s) if !session_token(&s).is_empty() => s,
                Ok(_) => return err_json(CODE_REJECTED),
                Err(e) => return auth_error(&e, CODE_REJECTED),
            };
            // Read from the server: the answer to the code can show the account as it was before it.
            let user = match client.get_user(&session_token(&session)) {
                Ok(u) => u,
                Err(e) => {
                    revoke_session(&client, &session);
                    return auth_error(&e, FAILED);
                }
            };
            let has_key = user.get("user_metadata").and_then(|m| m.get("noticas_password_key")).and_then(|v| v.as_str()).is_some();
            let user_id = user.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let trusted_device = kind == "verify_recovery"
                && crate::keystore::read_trusted_device_key(&dir_path(storage_dir), user_id).is_some();
            let has_recovery = if kind == "verify_recovery" && has_key && !trusted_device {
                match client.get_recovery_code(&session_token(&session), user_id) {
                    Ok(None) => false,
                    Ok(Some(_)) | Err(_) => true,
                }
            } else {
                true
            };
            let password = field("password");
            if kind == "verify_signup" && password.chars().count() >= MIN_PASSWORD_LEN {
                return claim_and_sign_in(storage_dir, supabase_url, pub_key, &client, &session, &user, &address, &password, None);
            }
            json!({ "ok": true, "session": session, "hasPasswordKey": has_key, "trustedDevice": trusted_device, "hasRecovery": has_recovery }).to_string()
        }
        // A verified sign-up (or recovery for an account without a password envelope) that still has no password of its own.
        "first_password" => {
            let password = field("password");
            let n = password.chars().count();
            if n < MIN_PASSWORD_LEN {
                return err_json(&format!("Use at least {MIN_PASSWORD_LEN} characters. This one has {n}."));
            }
            let session = step.get("session").cloned().unwrap_or(Value::Null);
            let user = match client.get_user(&session_token(&session)) {
                Ok(u) => u,
                Err(e) => return auth_error(&e, FAILED),
            };
            let user_id = user.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let trusted = match crate::keystore::lookup_trusted_device_key(&dir_path(storage_dir), user_id) {
                crate::keystore::TrustedKeyLookup::Found(key) => Some(key),
                crate::keystore::TrustedKeyLookup::Missing => None,
                crate::keystore::TrustedKeyLookup::Failed => {
                    return err_json("Could not unlock this device's saved key. Try again before resetting your password.");
                }
            };
            claim_and_sign_in(
                storage_dir,
                supabase_url,
                pub_key,
                &client,
                &session,
                &user,
                &address,
                &password,
                trusted.as_deref(),
            )
        }
        // choosePassword: a new password after a reset code, keeping the notes with this device's trusted key or recovery code.
        "reset_password" => {
            let password = field("password");
            let n = password.chars().count();
            if n < MIN_PASSWORD_LEN {
                return err_json(&format!("Use at least {MIN_PASSWORD_LEN} characters. This one has {n}."));
            }
            let session = step.get("session").cloned().unwrap_or(Value::Null);
            let token = session_token(&session);
            let user = match client.get_user(&token) {
                Ok(u) => u,
                Err(e) => return auth_error(&e, "This password reset has expired. Return to sign in and request a new code."),
            };
            let user_id = user.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let email = user.get("email").and_then(|v| v.as_str()).map(normalize_account_email).unwrap_or(address.clone());
            let code = field("recoveryCode");
            let mut key = crate::keystore::read_trusted_device_key(&dir_path(storage_dir), &user_id);
            if !code.trim().is_empty() {
                let wrap = match import_recovery_code(code.trim()) {
                    Ok(w) => w,
                    Err(_) => return err_json("That recovery code couldn’t unlock your tasks and notes. Check the code and try again."),
                };
                let env = match client.get_recovery_code(&token, &user_id) {
                    Ok(Some(w)) => w,
                    Ok(None) => return err_json("That recovery code couldn’t unlock your tasks and notes. Check the code and try again."),
                    Err(_) => return err_json("Couldn’t check your recovery code. Check your connection and try again."),
                };
                let owner_ctx = format!("noticas.recovery.v1:{user_id}");
                match open_workspace_key(&env, &wrap, &owner_ctx).or_else(|_| open_workspace_key(&env, &wrap, "noticas.recovery.v1")) {
                    Ok(k) => key = Some(k),
                    Err(_) => return err_json("That recovery code couldn’t unlock your tasks and notes. Check the code and try again."),
                }
            }
            let Some(k) = key else {
                return err_json("Enter your recovery code.");
            };
            let derived = derive_account_keys(&email, &password);
            let ctx = format!("noticas.password.v1:{email}");
            let sealed = match seal_workspace_key(&k, &derived.wrapping_key, &ctx) {
                Ok(s) => s,
                Err(e) => return err_json(&e.to_string()),
            };
            let payload = json!({
                "password": derived.credential,
                "data": { "noticas_password_key": sealed, "noticas_password_email": email },
            });
            if let Err(e) = client.update_user(&token, &payload) {
                let code = e.json_body().and_then(|j| {
                    j.get("error_code").or_else(|| j.get("code")).and_then(|v| v.as_str()).map(str::to_string)
                });
                if code.as_deref() == Some("same_password") {
                    return err_json("Choose a different password from your current one.");
                }
                if code.as_deref() == Some("weak_password") {
                    return err_json("That password is too weak. Choose a stronger one.");
                }
                return auth_error(&e, "This password reset has expired. Return to sign in and request a new code.");
            }
            let _ = client.sign_out(&token);
            json!({ "ok": true, "notice": "Password updated. Sign in with your new password.", "email": email }).to_string()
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
            let uid = session
                .get("user")
                .and_then(|u| u.get("id"))
                .and_then(|v| v.as_str())
                .filter(|s| is_uuid_lower(s))
                .map(str::to_string);
            match client.invoke_function(&token, "delete-account", &json!({})) {
                Ok(resp) if resp.get("deleted").and_then(|v| v.as_bool()) == Some(true) => {
                    if let Some(ref id) = uid {
                        let dir = dir_path(storage_dir);
                        remove_kept_paths(&kept_paths(&dir, id));
                        crate::keystore::remove_device_key(&dir, id);
                        crate::conflict::clear(&dir, id);
                        let _ = fs::remove_file(dir.join(format!("recoveries-{id}.json")));
                    }
                    json!({ "ok": true, "notice": "Your Noticas account was deleted.", "email": address }).to_string()
                }
                Ok(_) => err_json(FAILED),
                Err(e) => {
                    if let HttpError::Status { status: 403, .. } = &e {
                        let code = e.json_body().and_then(|j| {
                            j.get("code").or_else(|| j.get("error_code")).and_then(|v| v.as_str()).map(str::to_string)
                        });
                        if code.as_deref() == Some("password_changed_recently") {
                            return err_json("You changed your password recently. Wait a moment before deleting your account.");
                        }
                    }
                    if matches!(&e, HttpError::Status { status: 401 | 403, .. }) {
                        return err_json("This session has expired. Return to sign in and request a new code.");
                    }
                    auth_error(&e, FAILED)
                }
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
    trusted: Option<&[u8; 32]>,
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
    let confirmed_user = if !opens {
        let (credential, data) = if let Some(trusted_key) = trusted {
            let ctx = format!("noticas.password.v1:{address}");
            let sealed_pw = match seal_workspace_key(trusted_key, &derived.wrapping_key, &ctx) {
                Ok(s) => s,
                Err(e) => return json!({ "ok": false, "error": e.to_string(), "session": session }).to_string(),
            };
            let mut d = json!({
                "noticas_password_key": sealed_pw,
                "noticas_password_email": address,
            });
            let has_pub = meta
                .and_then(|m| m.get("noticas_public_key"))
                .and_then(|v| v.as_str())
                .is_some_and(is_account_public_key);
            if !has_pub {
                let acc_pair = match new_account_key_pair(trusted_key) {
                    Ok(p) => p,
                    Err(e) => return json!({ "ok": false, "error": e.to_string(), "session": session }).to_string(),
                };
                d["noticas_public_key"] = Value::String(acc_pair.public_key);
                d["noticas_private_key"] = Value::String(acc_pair.private_key);
            }
            (derived.credential.clone(), d)
        } else {
            let (cred, mut d) = match new_account_metadata(address, password) {
                Ok(v) => v,
                Err(e) => return json!({ "ok": false, "error": e, "session": session }).to_string(),
            };
            d["noticas_name"] = Value::Null;
            (cred, d)
        };
        const CLAIM_FAILED: &str = "Couldn’t finish creating your account. Check your connection and try again.";
        if let Err(e) = client.update_user(token, &json!({ "password": credential, "data": data })) {
            let code = e.json_body().and_then(|j| {
                j.get("error_code").or_else(|| j.get("code")).and_then(|v| v.as_str()).map(str::to_string)
            });
            if code.as_deref() == Some("same_password") {
                if let Err(e2) = client.update_user(token, &json!({ "data": data })) {
                    return auth_session_error(&e2, CLAIM_FAILED, session);
                }
            } else {
                return auth_session_error(&e, CLAIM_FAILED, session);
            }
        }
        // Re-read the user to verify the metadata landed (matching Web's holdsCredentials check).
        let expected = data.get("noticas_password_key").and_then(|v| v.as_str());
        let mut fresh_user = match client.get_user(token) {
            Ok(u) => u,
            Err(e) => return auth_session_error(&e, CLAIM_FAILED, session),
        };
        let holds = |u: &Value| {
            let actual = u
                .get("user_metadata")
                .and_then(|m| m.get("noticas_password_key"))
                .and_then(|v| v.as_str());
            expected.is_some() && actual == expected
        };
        if !holds(&fresh_user) {
            if let Err(e) = client.update_user(token, &json!({ "data": data })) {
                return auth_session_error(&e, CLAIM_FAILED, session);
            }
            fresh_user = match client.get_user(token) {
                Ok(u) => u,
                Err(e) => return auth_session_error(&e, CLAIM_FAILED, session),
            };
            if !holds(&fresh_user) {
                return json!({ "ok": false, "error": CLAIM_FAILED, "session": session }).to_string();
            }
        }
        Some(fresh_user)
    } else {
        client.get_user(token).ok()
    };
    // Reuse the verified OTP session directly (avoiding a redundant sign-out + sign-in + PBKDF2).
    if let Some(confirmed_user) = confirmed_user {
        let anon = confirmed_user.get("is_anonymous").and_then(|v| v.as_bool()) == Some(true);
        if !anon {
            if let Some(uid) = confirmed_user.get("id").and_then(|v| v.as_str()).filter(|s| is_uuid_lower(s)) {
                let meta = confirmed_user.get("user_metadata").and_then(|v| v.as_object());
                if let Some(envelope) = meta.and_then(|m| m.get("noticas_password_key")).and_then(|v| v.as_str()) {
                    let pw_email = meta
                        .and_then(|m| m.get("noticas_password_email"))
                        .and_then(|v| v.as_str())
                        .map(normalize_account_email)
                        .unwrap_or_else(|| address.to_string());
                    let ctx = format!("noticas.password.v1:{pw_email}");
                    if let Ok(ws_key) = open_workspace_key(envelope, &derived.wrapping_key, &ctx) {
                        let mut sess = session.clone();
                        if let Some(obj) = sess.as_object_mut() {
                            obj.insert("user".to_string(), confirmed_user.clone());
                        }
                        let dir = dir_path(storage_dir);
                        if let Ok(wrapped_key) = crate::keystore::remember_device_key(&dir, uid, &ws_key) {
                            let acc = AccountState {
                                id: uid.to_string(),
                                email: confirmed_user
                                    .get("email")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or(address)
                                    .trim()
                                    .to_string(),
                                workspace_key_b64: String::new(),
                                workspace_key_wrapped: Some(wrapped_key),
                                session: sess,
                            };
                            let wrote = {
                                let _round = begin_long();
                                if write_account(&dir, &acc).is_ok() {
                                    let _store = hold(&runtime().store_lock);
                                    crate::local_mode::migrate_local_workspace_to_account_locked(
                                        &dir,
                                        &acc.id,
                                        !opens,
                                        now_unix_ms(),
                                    );
                                    true
                                } else {
                                    false
                                }
                            };
                            if wrote {
                                return sync_impl(storage_dir, supabase_url, pub_key);
                            }
                        }
                    }
                }
            }
        }
    }
    let _ = client.sign_out(token);
    let result = sign_in_inner(storage_dir, supabase_url, pub_key, address, password, !opens);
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
    // Revoke the session over the network before taking store_lock so a slow timeout cannot freeze UI edits.
    if !supabase_url.is_empty() {
        if let Some(acc) = read_account(&dir) {
            if let Some(tok) = acc.session.get("access_token").and_then(|v| v.as_str()) {
                let client = SupabaseClient::new(supabase_url, pub_key);
                let _ = client.sign_out(tok);
            }
        }
    }
    let _round = begin_long();
    let _store = hold(&runtime().store_lock);
    if let Some(acc) = read_account(&dir) {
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
    // account.json is removed on sign-out, while the per-account Keystore-wrapped device key
    // (`device-key-<id>.key`) is intentionally retained so password reset on this trusted device
    // can still recover notes (cleared only on account deletion).
    let _ = fs::remove_file(dir.join("account.json"));
    let _ = fs::remove_file(dir.join("workspace.json"));
    let _ = fs::remove_file(dir.join("sync_base.json"));
    invalidate_store_cache(&dir);
    let _ = fs::remove_file(dir.join("reminders_published"));
    crate::images::forget(&dir);
    let _ = fs::remove_dir_all(dir.join("images"));
    runtime().reset_for_account_exit(&dir);
    json!({ "ok": true, "signedIn": false }).to_string()
}

pub(crate) fn ensure_valid_token(
    dir: &Path,
    client: &SupabaseClient,
    acc: &mut AccountState,
) -> Result<String, RemoteError> {
    valid_token(dir, client, acc, false)
}

/// The session's access token, refreshed first when it is about to run out, or when `force`: the server turned it
/// down before its time.
pub(crate) fn valid_token(
    dir: &Path,
    client: &SupabaseClient,
    acc: &mut AccountState,
    force: bool,
) -> Result<String, RemoteError> {
    let sess_str = serde_json::to_string(&acc.session).unwrap_or_default();
    trust_saved_session(Some(&sess_str));
    let now_ms = now_unix_ms();
    if force || session_needs_refresh(&acc.session, now_ms / 1000) {
        let _refresh = hold(&runtime().refresh_lock);
        // Another thread may have already rotated the single-use refresh token while we waited for the lock,
        // or the user may have signed out / switched accounts.
        match read_account(dir) {
            Some(latest) if latest.id == acc.id => {
                let latest_tok = latest
                    .session
                    .get("access_token")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let cur_tok = acc
                    .session
                    .get("access_token")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                if !latest_tok.is_empty() && latest_tok != cur_tok {
                    acc.session = latest.session;
                    if !session_needs_refresh(&acc.session, now_unix_ms() / 1000) {
                        trust_session_token(&latest_tok);
                        return Ok(latest_tok);
                    }
                }
            }
            _ => {
                return Err(RemoteError::Unauthorized("Session ended.".to_string()));
            }
        }
        match refresh_session_if_needed(client, &acc.session, now_unix_ms(), force)? {
            SessionRefreshOutcome::Refreshed {
                session,
                access_token,
            } => {
                if update_account(dir, acc, |a| a.session = session.clone()).is_err() {
                    return Err(RemoteError::Unauthorized("Session ended.".to_string()));
                }
                return Ok(access_token);
            }
            SessionRefreshOutcome::Valid(tok) => return Ok(tok),
        }
    }
    let out = refresh_session_if_needed(client, &acc.session, now_ms, false)?;
    Ok(out.access_token().to_string())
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
            Err(e) => return err_json(&e.user_share_message()),
        };
        let mut res = client.save_recovery_code(&token, &acc.id, &sealed);
        if matches!(&res, Err(HttpError::Status { status: 401, .. })) {
            if let Ok(fresh) = valid_token(&dir, &client, &mut acc, true) {
                res = client.save_recovery_code(&fresh, &acc.id, &sealed);
            }
        }
        if let Err(e) = res {
            if e.is_unreachable() {
                return err_json("Couldn’t save your recovery code. Check your connection and try again.");
            }
            return err_json("Couldn’t save your recovery code. Try again.");
        }
    }
    json!({ "ok": true, "code": code }).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::{Arc, Mutex};
    use std::thread;

    fn mock_server(
        handler: impl Fn(&str, &str) -> (u16, String) + Send + Sync + 'static,
    ) -> (String, Arc<Mutex<Vec<String>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let seen = Arc::new(Mutex::new(Vec::<String>::new()));
        let seen_bg = Arc::clone(&seen);
        let handler = Arc::new(handler);
        thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let mut stream = stream;
                let mut buf = [0u8; 8192];
                let n = stream.read(&mut buf).unwrap_or(0);
                if n == 0 {
                    continue;
                }
                let req = String::from_utf8_lossy(&buf[..n]);
                let first = req.lines().next().unwrap_or("");
                let mut parts = first.split_whitespace();
                let method = parts.next().unwrap_or("");
                let path = parts.next().unwrap_or("");
                seen_bg.lock().unwrap().push(format!("{method} {path}"));
                let (status, body) = handler(method, path);
                let resp = format!(
                    "HTTP/1.1 {status} OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(resp.as_bytes());
            }
        });
        (format!("http://{addr}"), seen)
    }

    #[test]
    fn sign_up_rejects_and_revokes_immediate_session() {
        let (url, seen) = mock_server(|_method, path| {
            if path.starts_with("/auth/v1/signup") {
                return (
                    200,
                    json!({
                        "access_token": "tok-immediate",
                        "user": { "id": "11111111-1111-4111-8111-111111111111", "email": "a@example.com" }
                    })
                    .to_string(),
                );
            }
            (204, String::new())
        });
        let tmp = std::env::temp_dir().join(format!("noticas-signup-test-{}", now_unix_ms()));
        let _ = fs::create_dir_all(&tmp);
        let res: Value = serde_json::from_str(&sign_up_impl(
            tmp.to_str().unwrap(),
            &url,
            "sb_publishable_test",
            "a@example.com",
            "a very long test password",
        ))
        .unwrap();
        let _ = fs::remove_dir_all(&tmp);
        assert_eq!(res.get("ok").and_then(|v| v.as_bool()), Some(false));
        assert!(seen.lock().unwrap().iter().any(|r| r.contains("/auth/v1/logout")));
    }

    #[test]
    fn verify_signup_returns_session_when_claim_update_fails() {
        let (url, _seen) = mock_server(|method, path| {
            if path.starts_with("/auth/v1/verify") {
                return (
                    200,
                    json!({
                        "access_token": "tok-verified",
                        "user": { "id": "11111111-1111-4111-8111-111111111111", "email": "a@example.com", "user_metadata": {} }
                    })
                    .to_string(),
                );
            }
            if method == "GET" && path.starts_with("/auth/v1/user") {
                return (
                    200,
                    json!({ "id": "11111111-1111-4111-8111-111111111111", "email": "a@example.com", "user_metadata": {} })
                        .to_string(),
                );
            }
            if method == "PUT" && path.starts_with("/auth/v1/user") {
                return (500, json!({ "error": "boom" }).to_string());
            }
            (200, "{}".to_string())
        });
        let tmp = std::env::temp_dir().join(format!("noticas-verify-test-{}", now_unix_ms()));
        let _ = fs::create_dir_all(&tmp);
        let step = json!({
            "type": "verify_signup",
            "email": "a@example.com",
            "code": " 1234 5678 ",
            "password": "a very long test password",
        })
        .to_string();
        let res: Value = serde_json::from_str(&auth_step_impl(
            tmp.to_str().unwrap(),
            &url,
            "sb_publishable_test",
            &step,
        ))
        .unwrap();
        let _ = fs::remove_dir_all(&tmp);
        assert_eq!(res.get("ok").and_then(|v| v.as_bool()), Some(false));
        assert_eq!(
            res.get("session")
                .and_then(|s| s.get("access_token"))
                .and_then(|v| v.as_str()),
            Some("tok-verified")
        );
    }

    #[test]
    fn sign_in_keeps_password_on_rate_limit() {
        let (url, _seen) = mock_server(|_method, _path| (429, json!({ "message": "rate limit" }).to_string()));
        let tmp = std::env::temp_dir().join(format!("noticas-signin-429-{}", now_unix_ms()));
        let _ = fs::create_dir_all(&tmp);
        let res: Value = serde_json::from_str(&sign_in_impl(
            tmp.to_str().unwrap(),
            &url,
            "sb_publishable_test",
            "a@example.com",
            "a very long test password",
        ))
        .unwrap();
        let _ = fs::remove_dir_all(&tmp);
        assert_eq!(res.get("ok").and_then(|v| v.as_bool()), Some(false));
        assert_eq!(res.get("keepPassword").and_then(|v| v.as_bool()), Some(true));
    }

    #[test]
    fn sign_up_supports_email_first_without_password() {
        let (url, seen) = mock_server(|_method, path| {
            if path.starts_with("/auth/v1/signup") {
                return (
                    200,
                    json!({ "id": "11111111-1111-4111-8111-111111111111", "email": "new@example.com" }).to_string(),
                );
            }
            (200, "{}".to_string())
        });
        let tmp = std::env::temp_dir().join(format!("noticas-signup-email-first-{}", now_unix_ms()));
        let _ = fs::create_dir_all(&tmp);
        let res: Value = serde_json::from_str(&sign_up_impl(
            tmp.to_str().unwrap(),
            &url,
            "sb_publishable_test",
            "new@example.com",
            "",
        ))
        .unwrap();
        let _ = fs::remove_dir_all(&tmp);
        assert_eq!(res.get("ok").and_then(|v| v.as_bool()), Some(true));
        assert_eq!(res.get("confirmEmail").and_then(|v| v.as_bool()), Some(true));
        assert!(seen.lock().unwrap().iter().any(|r| r.contains("/auth/v1/signup")));
    }

    #[test]
    fn sign_up_enforces_twelve_char_minimum_when_password_given() {
        let res: Value = serde_json::from_str(&sign_up_impl(
            "/tmp",
            "http://127.0.0.1:1",
            "sb_publishable_test",
            "new@example.com",
            "elevenchars",
        ))
        .unwrap();
        assert_eq!(res.get("ok").and_then(|v| v.as_bool()), Some(false));
        assert!(res.get("error").and_then(|v| v.as_str()).unwrap_or("").contains("12 characters"));
    }
}

