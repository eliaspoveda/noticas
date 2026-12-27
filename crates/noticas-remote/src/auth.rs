use crate::client::{HttpError, SupabaseClient};
use crate::error::{RemoteError, SESSION_EXPIRED_MSG};
use crate::helpers::{
    open_account_key_bundle_from_session, revoke_session, AccountKeyBundle,
};
use noticas_core::crypto::{
    derive_account_keys, from_base64url, is_uuid_lower, new_account_key_pair,
    new_signing_key_pair, new_workspace_key, normalize_account_email, open_workspace_key,
    seal_workspace_key, trust_saved_session, trust_session_token,
};
use serde_json::{json, Value};
use zeroize::Zeroizing;

pub const MIN_PASSWORD_LEN: usize = 12;
pub const TOKEN_REFRESH_LEAD_SECONDS: i64 = 90;

pub struct AuthenticatedAccount {
    pub user_id: String,
    pub email: String,
    pub workspace_key: Zeroizing<[u8; 32]>,
    pub session: Value,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PasswordAuthError {
    MissingCredentials,
    Unreachable,
    ApiKeyUnavailable,
    RateLimited,
    EmailNotConfirmed { email: String },
    InvalidCredentials,
    MissingPasswordEnvelope,
    UnlockFailed,
}

pub fn is_api_key_401(e: &HttpError) -> bool {
    matches!(
        e,
        HttpError::Status { status: 401, body } if body.to_ascii_lowercase().contains("api key")
    )
}

/// Normalizes email, derives PBKDF2/HKDF credentials, signs in against Supabase GoTrue, and
/// unlocks the E2EE workspace key from `user_metadata.noticas_password_key`.
/// If session validation or workspace-key decryption fails after GoTrue returns a session,
/// immediately revokes the session on the server before returning `Err`.
pub fn authenticate_with_password(
    client: &SupabaseClient,
    email: &str,
    password: &str,
) -> Result<AuthenticatedAccount, PasswordAuthError> {
    let address = normalize_account_email(email);
    if address.is_empty() || password.is_empty() {
        return Err(PasswordAuthError::MissingCredentials);
    }
    let derived = derive_account_keys(&address, password);
    let session = match client.sign_in_with_password(&address, &derived.credential) {
        Ok(s) => s,
        Err(e) => {
            if e.is_unreachable() {
                return Err(PasswordAuthError::Unreachable);
            }
            if is_api_key_401(&e) {
                return Err(PasswordAuthError::ApiKeyUnavailable);
            }
            if matches!(&e, HttpError::Status { status: 429, .. }) {
                return Err(PasswordAuthError::RateLimited);
            }
            if let Some(j) = e.json_body() {
                let code = j
                    .get("error_code")
                    .or_else(|| j.get("code"))
                    .and_then(|v| v.as_str());
                if code == Some("email_not_confirmed") {
                    return Err(PasswordAuthError::EmailNotConfirmed { email: address });
                }
            }
            return Err(PasswordAuthError::InvalidCredentials);
        }
    };

    let Some(user) = session.get("user") else {
        revoke_session(client, &session);
        return Err(PasswordAuthError::InvalidCredentials);
    };
    if user.get("is_anonymous").and_then(|v| v.as_bool()) == Some(true) {
        revoke_session(client, &session);
        return Err(PasswordAuthError::InvalidCredentials);
    }
    let Some(user_id) = user
        .get("id")
        .and_then(|v| v.as_str())
        .filter(|s| is_uuid_lower(s))
    else {
        revoke_session(client, &session);
        return Err(PasswordAuthError::InvalidCredentials);
    };
    let meta = user.get("user_metadata").and_then(|v| v.as_object());
    let Some(envelope) = meta
        .and_then(|m| m.get("noticas_password_key"))
        .and_then(|v| v.as_str())
    else {
        revoke_session(client, &session);
        return Err(PasswordAuthError::MissingPasswordEnvelope);
    };
    let pw_email = meta
        .and_then(|m| m.get("noticas_password_email"))
        .and_then(|v| v.as_str())
        .map(normalize_account_email)
        .unwrap_or_else(|| address.clone());
    let ctx = format!("noticas.password.v1:{pw_email}");
    let workspace_key = match open_workspace_key(envelope, &derived.wrapping_key, &ctx) {
        Ok(k) => k,
        Err(_) => {
            revoke_session(client, &session);
            return Err(PasswordAuthError::UnlockFailed);
        }
    };
    let resolved_email = user
        .get("email")
        .and_then(|v| v.as_str())
        .unwrap_or(&address)
        .trim()
        .to_string();

    Ok(AuthenticatedAccount {
        user_id: user_id.to_string(),
        email: resolved_email,
        workspace_key,
        session,
    })
}

/// Returns the email address used to derive the account's password envelope.
pub fn password_email_from_session(session: &Value, fallback_email: &str) -> String {
    session
        .get("user")
        .and_then(|u| u.get("user_metadata"))
        .and_then(|m| m.get("noticas_password_email"))
        .and_then(|v| v.as_str())
        .map(normalize_account_email)
        .unwrap_or_else(|| normalize_account_email(fallback_email))
}

/// Generates fresh account credentials and sealed E2EE key metadata for a new account.
pub fn new_account_metadata(address: &str, password: &str) -> Result<(String, Value), String> {
    let derived = derive_account_keys(address, password);
    let ws_key = new_workspace_key();
    let ctx = format!("noticas.password.v1:{address}");
    let sealed_pw =
        seal_workspace_key(&ws_key, &derived.wrapping_key, &ctx).map_err(|e| e.to_string())?;
    let acc_pair = new_account_key_pair(&ws_key).map_err(|e| e.to_string())?;
    let sign_pair = new_signing_key_pair(&ws_key).map_err(|e| e.to_string())?;
    Ok((
        derived.credential.clone(),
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

/// Extracts a session's expiry timestamp in Unix seconds from `expires_at` or the JWT `exp` claim.
pub fn session_expires_at_sec(session: &Value) -> i64 {
    let jwt_exp = session
        .get("access_token")
        .and_then(|v| v.as_str())
        .and_then(|tok| tok.split('.').nth(1))
        .and_then(|p| from_base64url(p).ok())
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        .and_then(|v| v.get("exp").and_then(|e| e.as_i64()));
    session
        .get("expires_at")
        .and_then(|v| v.as_i64())
        .filter(|&e| e > 0)
        .or(jwt_exp)
        .unwrap_or(0)
}

/// Returns true if `session` has a known expiry within `TOKEN_REFRESH_LEAD_SECONDS` (90s) of `now_sec`.
pub fn session_needs_refresh(session: &Value, now_sec: i64) -> bool {
    let exp_sec = session_expires_at_sec(session);
    exp_sec > 0 && exp_sec <= now_sec + TOKEN_REFRESH_LEAD_SECONDS
}

#[derive(Debug, Clone, PartialEq)]
pub enum SessionRefreshOutcome {
    Valid(String),
    Refreshed {
        session: Value,
        access_token: String,
    },
}

impl SessionRefreshOutcome {
    pub fn access_token(&self) -> &str {
        match self {
            SessionRefreshOutcome::Valid(t) => t,
            SessionRefreshOutcome::Refreshed { access_token, .. } => access_token,
        }
    }
}

/// Checks whether `session`'s access token is within 90s of expiry (or `force` is true),
/// refreshing via `refresh_token` if needed and updating trusted session time.
pub fn refresh_session_if_needed(
    client: &SupabaseClient,
    session: &Value,
    now_ms: i64,
    force: bool,
) -> Result<SessionRefreshOutcome, RemoteError> {
    let sess_str = serde_json::to_string(session).unwrap_or_default();
    trust_saved_session(Some(&sess_str));
    let now_sec = now_ms / 1000;
    if force || session_needs_refresh(session, now_sec) {
        if let Some(rt) = session
            .get("refresh_token")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
        {
            match client.refresh_token(rt) {
                Ok(refreshed) => {
                    let refreshed_str = serde_json::to_string(&refreshed).unwrap_or_default();
                    trust_saved_session(Some(&refreshed_str));
                    let tok = refreshed
                        .get("access_token")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    trust_session_token(&tok);
                    return Ok(SessionRefreshOutcome::Refreshed {
                        session: refreshed,
                        access_token: tok,
                    });
                }
                Err(e) if e.is_unreachable() => return Err(RemoteError::from_http(&e)),
                Err(_) => return Err(RemoteError::Unauthorized(SESSION_EXPIRED_MSG.to_string())),
            }
        } else if force {
            return Err(RemoteError::Unauthorized(SESSION_EXPIRED_MSG.to_string()));
        }
    }
    let tok = session
        .get("access_token")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    trust_session_token(&tok);
    Ok(SessionRefreshOutcome::Valid(tok))
}

/// Ensures the signed-in account has E2EE exchange and signing key pairs in `session`,
/// generating and saving them via `noticas_save_account_key_pairs` if missing.
/// Returns `(bundle, updated_key_fields)` where `updated_key_fields` is `Some(row)` when
/// `session`'s `user.user_metadata` was populated and should be persisted by the caller.
pub fn ensure_account_key_pairs(
    client: &SupabaseClient,
    token: &str,
    session: &mut Value,
    ws_key: &[u8; 32],
) -> Result<(AccountKeyBundle, Option<Value>), RemoteError> {
    if let Ok(bundle) = open_account_key_bundle_from_session(session, ws_key) {
        return Ok((bundle, None));
    }
    let exchange = new_account_key_pair(ws_key).map_err(RemoteError::from)?;
    let signing = new_signing_key_pair(ws_key).map_err(RemoteError::from)?;
    let data = client
        .rpc(
            token,
            "noticas_save_account_key_pairs",
            &json!({
                "p_public_key": exchange.public_key,
                "p_private_key": exchange.private_key,
                "p_signing_public_key": signing.public_key,
                "p_signing_private_key": signing.private_key,
            }),
        )
        .map_err(|e| RemoteError::from_http(&e))?;
    let row = if data.is_array() {
        data.get(0).cloned().unwrap_or(Value::Null)
    } else {
        data
    };
    apply_saved_key_pair_fields(session, &row);
    let bundle =
        open_account_key_bundle_from_session(session, ws_key).map_err(RemoteError::Core)?;
    Ok((bundle, Some(row)))
}

pub fn apply_saved_key_pair_fields(session: &mut Value, row: &Value) {
    let fields = [
        "noticas_public_key",
        "noticas_private_key",
        "noticas_signing_public_key",
        "noticas_signing_private_key",
    ];
    if let Some(user_obj) = session.get_mut("user").and_then(|v| v.as_object_mut()) {
        let meta = user_obj.entry("user_metadata").or_insert_with(|| json!({}));
        if let Some(m) = meta.as_object_mut() {
            for f in fields {
                if let Some(val) = row.get(f).and_then(|v| v.as_str()) {
                    m.insert(f.to_string(), Value::String(val.to_string()));
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use noticas_core::crypto::base64url;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::{Arc, Mutex};

    fn spawn_server(
        handler: impl Fn(&str, &str) -> (u16, String) + Send + Sync + 'static,
    ) -> (SupabaseClient, Arc<Mutex<Vec<String>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let seen_srv = Arc::clone(&seen);
        let handler = Arc::new(handler);
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let mut stream = stream;
                let mut buf = [0u8; 4096];
                let n = stream.read(&mut buf).unwrap_or(0);
                if n == 0 {
                    continue;
                }
                let req = String::from_utf8_lossy(&buf[..n]);
                let first = req.lines().next().unwrap_or("");
                let mut parts = first.split_whitespace();
                let m = parts.next().unwrap_or("");
                let p = parts.next().unwrap_or("");
                seen_srv.lock().unwrap().push(format!("{m} {p}"));
                let (status, body) = handler(m, p);
                let resp = format!(
                    "HTTP/1.1 {status} OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(resp.as_bytes());
            }
        });
        (SupabaseClient::new(&format!("http://{addr}"), "anon"), seen)
    }

    #[test]
    fn authenticate_with_password_revokes_session_when_unlock_fails() {
        let (client, seen) = spawn_server(|_, path| {
            if path.starts_with("/auth/v1/token") {
                return (
                    200,
                    json!({
                        "access_token": "tok-1",
                        "user": {
                            "id": "11111111-1111-4111-8111-111111111111",
                            "email": "a@example.com",
                            "user_metadata": {
                                "noticas_password_key": "v1.invalid.envelope"
                            }
                        }
                    })
                    .to_string(),
                );
            }
            (200, "{}".to_string())
        });
        let res = authenticate_with_password(&client, "a@example.com", "wrong-password-123");
        assert!(matches!(res, Err(PasswordAuthError::UnlockFailed)));
        assert!(seen
            .lock()
            .unwrap()
            .iter()
            .any(|r| r.contains("/auth/v1/logout")));
    }

    #[test]
    fn refresh_session_if_needed_detects_jwt_exp_within_90s() {
        let now_ms = 1_800_000_000_000i64;
        let exp_soon = (now_ms / 1000) + 45;
        let jwt = format!(
            "{}.{}.sig",
            base64url(br#"{"alg":"HS256"}"#),
            base64url(format!(r#"{{"exp":{exp_soon}}}"#).as_bytes())
        );
        let session = json!({
            "access_token": jwt,
            "refresh_token": "rt-1",
        });
        assert!(session_needs_refresh(&session, now_ms / 1000));

        let (client, seen) = spawn_server(|_, path| {
            if path.contains("grant_type=refresh_token") {
                return (
                    200,
                    json!({
                        "access_token": "fresh-tok",
                        "refresh_token": "rt-2",
                        "expires_at": 1_800_003_600i64,
                    })
                    .to_string(),
                );
            }
            (400, "{}".to_string())
        });
        let out = refresh_session_if_needed(&client, &session, now_ms, false).unwrap();
        assert_eq!(out.access_token(), "fresh-tok");
        assert!(matches!(out, SessionRefreshOutcome::Refreshed { .. }));
        assert_eq!(seen.lock().unwrap().len(), 1);
    }
}
