use super::AccountMeta;
use crate::files::{ensure_private_dir, write_private_file};
use crate::secrets::{SecretBackend, SecretStore};
use crate::supabase::{HttpError, ServerConfig, SupabaseClient};
use noticas_remote::revoke_session;
use noticas_core::crypto::{
    base64url, derive_account_keys, from_base64url, is_uuid_lower, normalize_account_email,
    open_workspace_key, trust_saved_session,
};
use noticas_core::reminders::now_unix_ms;
use serde_json::Value;
use std::fs;
use std::path::Path;
use zeroize::Zeroizing;

#[derive(Default)]
pub struct UnlockedSecretsCache {
    account_id: Option<String>,
    supabase_url: Option<String>,
    workspace_key: Option<Zeroizing<[u8; 32]>>,
    session_raw: Option<Zeroizing<String>>,
    sync_heads_unsupported_url: Option<String>,
}

impl UnlockedSecretsCache {
    pub fn is_sync_heads_unsupported(&self, url: &str) -> bool {
        self.sync_heads_unsupported_url.as_deref() == Some(url)
    }

    pub fn mark_sync_heads_unsupported(&mut self, url: &str) {
        self.sync_heads_unsupported_url = Some(url.to_string());
    }

    fn matches(&self, account_id: &str, supabase_url: &str) -> bool {
        self.account_id.as_deref() == Some(account_id)
            && self.supabase_url.as_deref() == Some(supabase_url)
            && self.workspace_key.is_some()
            && self.session_raw.is_some()
    }

    fn store(&mut self, account_id: &str, supabase_url: &str, key: [u8; 32], session_raw: String) {
        self.account_id = Some(account_id.to_string());
        self.supabase_url = Some(supabase_url.to_string());
        self.workspace_key = Some(Zeroizing::new(key));
        self.session_raw = Some(Zeroizing::new(session_raw));
    }

    fn update_session(&mut self, session_raw: String) {
        self.session_raw = Some(Zeroizing::new(session_raw));
    }
}

pub struct UnlockedSession {
    pub account: AccountMeta,
    pub client: SupabaseClient,
    pub access_token: String,
    pub session_user: Value,
    pub workspace_key: Zeroizing<[u8; 32]>,
    pub reachable: bool,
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
    let client = config.client();
    let session = match client.sign_in_with_password(&address, &derived.credential) {
        Ok(s) => s,
        Err(e) => {
            if e.is_unreachable() {
                return Err(
                    "Noticas could not be reached. Check your connection and try again.".to_string(),
                );
            }
            if matches!(&e, HttpError::Status { status: 401, body } if body.to_ascii_lowercase().contains("api key")) {
                return Err("Noticas sign-in isn’t available right now. Try again later.".to_string());
            }
            if matches!(&e, HttpError::Status { status: 429, .. }) {
                return Err("Too many requests. Wait a moment and try again.".to_string());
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

    let finish = || -> Result<(AccountMeta, String), String> {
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
        store.set(
            "session",
            &serde_json::to_string(&session).map_err(|e| e.to_string())?,
        )?;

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
    };

    match finish() {
        Ok(result) => Ok(result),
        Err(err) => {
            revoke_session(&client, &session);
            Err(err)
        }
    }
}

pub fn sign_out(folder: &Path, config: &ServerConfig) -> bool {
    let Some(acc) = read_account(folder) else {
        return false;
    };
    let store = SecretStore::new(folder, SecretBackend::from_str(&acc.secrets));
    if let Ok(Some(sess_raw)) = store.get("session") {
        if let Ok(sess) = serde_json::from_str::<Value>(&sess_raw) {
            if let Some(tok) = sess.get("access_token").and_then(|v| v.as_str()) {
                let client = config.client();
                let _ = client.sign_out(tok);
            }
        }
    }
    forget_folder(folder);
    true
}

pub(super) fn unlock_and_refresh_session_cached(
    folder: &Path,
    config: &ServerConfig,
    mut cache: Option<&mut UnlockedSecretsCache>,
) -> Result<UnlockedSession, String> {
    let account = read_account(folder)
        .ok_or_else(|| "You are not signed in. Run `noticas login` to sign in.".to_string())?;
    if account.supabase_url != config.supabase_url {
        return Err(
            "This folder is signed in to another server. Run `noticas login` to sign in."
                .to_string(),
        );
    }
    let store = SecretStore::new(folder, SecretBackend::from_str(&account.secrets));
    let (workspace_key, sess_raw) = if let Some(ref c) = cache {
        if c.matches(&account.id, &config.supabase_url) {
            (
                c.workspace_key.as_ref().unwrap().clone(),
                c.session_raw.as_ref().unwrap().to_string(),
            )
        } else {
            let key_b64 = store.get("workspace-key")?.ok_or_else(|| {
                "The workspace key is missing from this computer. Run `noticas login` to sign in."
                    .to_string()
            })?;
            let key_vec = from_base64url(&key_b64).map_err(|_| {
                "Your sign-in has expired. Run `noticas login` to sign in.".to_string()
            })?;
            let key_arr: [u8; 32] = key_vec.try_into().map_err(|_| {
                "Your sign-in has expired. Run `noticas login` to sign in.".to_string()
            })?;
            let s = store.get("session")?.ok_or_else(|| {
                "Your sign-in has expired. Run `noticas login` to sign in.".to_string()
            })?;
            (Zeroizing::new(key_arr), s)
        }
    } else {
        let key_b64 = store.get("workspace-key")?.ok_or_else(|| {
            "The workspace key is missing from this computer. Run `noticas login` to sign in."
                .to_string()
        })?;
        let key_vec = from_base64url(&key_b64)
            .map_err(|_| "Your sign-in has expired. Run `noticas login` to sign in.".to_string())?;
        let key_arr: [u8; 32] = key_vec
            .try_into()
            .map_err(|_| "Your sign-in has expired. Run `noticas login` to sign in.".to_string())?;
        let s = store
            .get("session")?
            .ok_or_else(|| "Your sign-in has expired. Run `noticas login` to sign in.".to_string())?;
        (Zeroizing::new(key_arr), s)
    };
    if let Some(c) = cache.as_deref_mut() {
        if !c.matches(&account.id, &config.supabase_url) {
            c.store(&account.id, &config.supabase_url, *workspace_key, sess_raw.clone());
        }
    }
    trust_saved_session(Some(&sess_raw));
    let mut session: Value = serde_json::from_str(&sess_raw)
        .map_err(|_| "Your sign-in has expired. Run `noticas login` to sign in.".to_string())?;
    if session
        .get("user")
        .and_then(|u| u.get("id"))
        .and_then(|v| v.as_str())
        != Some(account.id.as_str())
    {
        return Err("Your sign-in has expired. Run `noticas login` to sign in.".to_string());
    }

    let client = config.client();
    let now_sec = now_unix_ms() / 1000;
    let exp_sec = session
        .get("expires_at")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let mut reachable = true;
    if exp_sec > 0 && exp_sec <= now_sec + 90 {
        if let Some(rt) = session
            .get("refresh_token")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
        {
            match client.refresh_token(&rt) {
                Ok(refreshed) => {
                    session = refreshed;
                    let s_str = serde_json::to_string(&session).map_err(|e| e.to_string())?;
                    trust_saved_session(Some(&s_str));
                    let _ = store.set("session", &s_str);
                    if let Some(c) = cache {
                        c.update_session(s_str);
                    }
                }
                Err(e) if e.is_unreachable() => {
                    reachable = false;
                }
                Err(_) => {
                    return Err(
                        "Your sign-in has expired. Run `noticas login` to sign in.".to_string()
                    );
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

    Ok(UnlockedSession {
        account,
        client,
        access_token,
        session_user,
        workspace_key,
        reachable,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::{Arc, Mutex};
    use std::thread;

    fn mock_server(
        handler: impl Fn(&str, &str) -> (u16, String) + Send + Sync + 'static,
    ) -> (ServerConfig, Arc<Mutex<Vec<String>>>) {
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
        (
            ServerConfig {
                supabase_url: format!("http://{addr}"),
                publishable_key: "sb_publishable_test".to_string(),
            },
            seen,
        )
    }

    #[test]
    fn sign_in_revokes_session_when_workspace_key_cannot_unlock() {
        let (cfg, seen) = mock_server(|_method, path| {
            if path.starts_with("/auth/v1/token") {
                return (
                    200,
                    json!({
                        "access_token": "tok-orphan",
                        "user": { "id": "11111111-1111-4111-8111-111111111111", "email": "a@example.com", "user_metadata": {} }
                    })
                    .to_string(),
                );
            }
            (204, String::new())
        });
        let tmp = std::env::temp_dir().join(format!("noticas-cli-revoke-{}", now_unix_ms()));
        let err = sign_in(&tmp, &cfg, "a@example.com", "a very long test password").unwrap_err();
        let _ = fs::remove_dir_all(&tmp);
        assert!(err.contains("could not be unlocked"));
        assert!(seen.lock().unwrap().iter().any(|r| r.contains("/auth/v1/logout")));
    }

    #[test]
    fn sign_in_reports_rate_limit_separately_from_bad_password() {
        let (cfg, _seen) = mock_server(|_method, _path| (429, json!({ "message": "rate limit" }).to_string()));
        let tmp = std::env::temp_dir().join(format!("noticas-cli-429-{}", now_unix_ms()));
        let err = sign_in(&tmp, &cfg, "a@example.com", "a very long test password").unwrap_err();
        let _ = fs::remove_dir_all(&tmp);
        assert!(err.contains("Too many requests"));
    }
}
