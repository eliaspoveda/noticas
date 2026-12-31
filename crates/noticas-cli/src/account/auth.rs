use super::AccountMeta;
use crate::files::{ensure_private_dir, write_private_file};
use crate::secrets::{SecretBackend, SecretStore};
use crate::supabase::{ServerConfig, SupabaseClient};
use noticas_core::crypto::{base64url, from_base64url, trust_saved_session};
use noticas_core::reminders::now_unix_ms;
use noticas_remote::{
    authenticate_with_password, refresh_session_if_needed, revoke_session, session_needs_refresh,
    PasswordAuthError, RemoteError, SessionRefreshOutcome,
};
use serde_json::Value;
use std::fs;
use std::path::Path;
use zeroize::Zeroizing;

#[derive(Default)]
pub struct UnlockedSecretsCache {
    account_id: Option<String>,
    supabase_url: Option<String>,
    secrets_backend: Option<SecretBackend>,
    secrets_stamp: Option<(std::time::SystemTime, u64)>,
    workspace_key: Option<Zeroizing<[u8; 32]>>,
    session_raw: Option<Zeroizing<String>>,
}

impl UnlockedSecretsCache {
    pub fn invalidate(&mut self) {
        self.account_id = None;
        self.supabase_url = None;
        self.secrets_backend = None;
        self.secrets_stamp = None;
        self.workspace_key = None;
        self.session_raw = None;
    }

    fn get_cached(
        &self,
        account_id: &str,
        supabase_url: &str,
        backend: SecretBackend,
        current_stamp: Option<(std::time::SystemTime, u64)>,
    ) -> Option<(Zeroizing<[u8; 32]>, String)> {
        if self.account_id.as_deref() != Some(account_id)
            || self.supabase_url.as_deref() != Some(supabase_url)
            || self.secrets_backend != Some(backend)
        {
            return None;
        }
        if backend == SecretBackend::File && self.secrets_stamp != current_stamp {
            return None;
        }
        match (&self.workspace_key, &self.session_raw) {
            (Some(wk), Some(sr)) => Some((wk.clone(), sr.to_string())),
            _ => None,
        }
    }

    fn store(
        &mut self,
        account_id: &str,
        supabase_url: &str,
        backend: SecretBackend,
        stamp: Option<(std::time::SystemTime, u64)>,
        key: [u8; 32],
        session_raw: String,
    ) {
        self.account_id = Some(account_id.to_string());
        self.supabase_url = Some(supabase_url.to_string());
        self.secrets_backend = Some(backend);
        self.secrets_stamp = stamp;
        self.workspace_key = Some(Zeroizing::new(key));
        self.session_raw = Some(Zeroizing::new(session_raw));
    }

    fn update_session(
        &mut self,
        session_raw: String,
        stamp: Option<(std::time::SystemTime, u64)>,
    ) {
        self.session_raw = Some(Zeroizing::new(session_raw));
        self.secrets_stamp = stamp;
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
    let client = config.client();
    let authed = authenticate_with_password(&client, email, password).map_err(|err| match err {
        PasswordAuthError::MissingCredentials => {
            "Enter the email and password of your Noticas account.".to_string()
        }
        PasswordAuthError::Unreachable => {
            "Noticas could not be reached. Check your connection and try again.".to_string()
        }
        PasswordAuthError::ApiKeyUnavailable => {
            "Noticas sign-in isn’t available right now. Try again later.".to_string()
        }
        PasswordAuthError::RateLimited => {
            "Too many requests. Wait a moment and try again.".to_string()
        }
        PasswordAuthError::EmailNotConfirmed { .. } => {
            "This account’s email is not confirmed yet. Finish creating the account in Noticas, then sign in here.".to_string()
        }
        PasswordAuthError::InvalidCredentials => "That email or password is not right.".to_string(),
        PasswordAuthError::MissingPasswordEnvelope | PasswordAuthError::UnlockFailed => {
            "The account’s notes could not be unlocked with that password. Sign in to Noticas in the app first.".to_string()
        }
    })?;

    let persist = || -> Result<(AccountMeta, String), String> {
        let same_account = read_account(folder).filter(|prev| {
            prev.id == authed.user_id && prev.supabase_url == config.supabase_url
        });
        if same_account.is_none() {
            forget_folder(folder);
        }
        ensure_private_dir(folder)?;
        let store = SecretStore::choose(folder);
        if let Some(prev) = same_account {
            let prev_backend = SecretBackend::from_str(&prev.secrets);
            if prev_backend != store.backend() {
                let old_store = SecretStore::new(folder, prev_backend);
                let _ = old_store.remove("workspace-key");
                let _ = old_store.remove("session");
            }
        }
        store.set("workspace-key", &base64url(&*authed.workspace_key))?;
        store.set(
            "session",
            &serde_json::to_string(&authed.session).map_err(|e| e.to_string())?,
        )?;

        let account = AccountMeta {
            id: authed.user_id,
            email: authed.email,
            secrets: store.backend().as_str().to_string(),
            supabase_url: config.supabase_url.clone(),
        };
        write_private_file(
            &folder.join("account.json"),
            &serde_json::to_string(&account).map_err(|e| e.to_string())?,
        )?;
        let key_kept_in = match store.backend() {
            SecretBackend::Keyring => SecretBackend::keyring_label().to_string(),
            SecretBackend::File => folder.join("secrets.json").to_string_lossy().into_owned(),
        };
        Ok((account, key_kept_in))
    };

    match persist() {
        Ok(result) => Ok(result),
        Err(err) => {
            revoke_session(&client, &authed.session);
            Err(err)
        }
    }
}

pub fn sign_out(folder: &Path, config: &ServerConfig) -> bool {
    let Some(acc) = read_account(folder) else {
        return false;
    };
    let store = SecretStore::new(folder, SecretBackend::from_str(&acc.secrets));
    if acc.supabase_url == config.supabase_url {
        if let Ok(Some(sess_raw)) = store.get("session") {
            if let Ok(sess) = serde_json::from_str::<Value>(&sess_raw) {
                if let Some(tok) = sess.get("access_token").and_then(|v| v.as_str()) {
                    let client = config.client();
                    let _ = client.sign_out(tok);
                }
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
    let Some(account) = read_account(folder) else {
        if let Some(c) = cache.as_deref_mut() {
            c.invalidate();
        }
        return Err("You are not signed in. Run `noticas login` to sign in.".to_string());
    };
    if account.supabase_url != config.supabase_url {
        if let Some(c) = cache.as_deref_mut() {
            c.invalidate();
        }
        return Err(
            "This folder is signed in to another server. Run `noticas login` to sign in."
                .to_string(),
        );
    }
    let backend = SecretBackend::from_str(&account.secrets);
    let store = SecretStore::new(folder, backend);
    let current_stamp = store.file_stamp();
    let cached_pair = cache
        .as_deref()
        .and_then(|c| c.get_cached(&account.id, &config.supabase_url, backend, current_stamp));
    let used_cached_session = cached_pair.is_some();
    let (workspace_key, mut sess_raw) = if let Some(pair) = cached_pair {
        pair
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
    if !used_cached_session {
        if let Some(c) = cache.as_deref_mut() {
            c.store(
                &account.id,
                &config.supabase_url,
                backend,
                store.file_stamp(),
                *workspace_key,
                sess_raw.clone(),
            );
        }
    }
    trust_saved_session(Some(&sess_raw));
    let mut session: Value = serde_json::from_str(&sess_raw).map_err(|_| {
        if let Some(c) = cache.as_deref_mut() {
            c.invalidate();
        }
        "Your sign-in has expired. Run `noticas login` to sign in.".to_string()
    })?;
    if session
        .get("user")
        .and_then(|u| u.get("id"))
        .and_then(|v| v.as_str())
        != Some(account.id.as_str())
    {
        if let Some(c) = cache.as_deref_mut() {
            c.invalidate();
        }
        return Err("Your sign-in has expired. Run `noticas login` to sign in.".to_string());
    }

    let client = config.client();
    let now_ms = now_unix_ms();
    let now_sec = now_ms / 1000;
    if used_cached_session && session_needs_refresh(&session, now_sec) {
        if let Some(disk_raw) = store.get("session")? {
            if disk_raw != sess_raw {
                if let Ok(disk_sess) = serde_json::from_str::<Value>(&disk_raw) {
                    if disk_sess
                        .get("user")
                        .and_then(|u| u.get("id"))
                        .and_then(|v| v.as_str())
                        == Some(account.id.as_str())
                    {
                        sess_raw = disk_raw;
                        session = disk_sess;
                        trust_saved_session(Some(&sess_raw));
                        let fresh_stamp = store.file_stamp();
                        if let Some(c) = cache.as_deref_mut() {
                            c.update_session(sess_raw, fresh_stamp);
                        }
                    }
                }
            }
        }
    }
    let mut reachable = true;
    let access_token = match refresh_session_if_needed(&client, &session, now_ms, false) {
        Ok(SessionRefreshOutcome::Valid(tok)) => tok,
        Ok(SessionRefreshOutcome::Refreshed {
            session: refreshed,
            access_token: tok,
        }) => {
            session = refreshed;
            let s_str = serde_json::to_string(&session).map_err(|e| e.to_string())?;
            if let Some(c) = cache.as_deref_mut() {
                c.update_session(s_str.clone(), None);
            }
            store.set("session", &s_str)?;
            let new_stamp = store.file_stamp();
            if let Some(c) = cache {
                c.update_session(s_str, new_stamp);
            }
            tok
        }
        Err(RemoteError::Offline(_)) | Err(RemoteError::ServerUnavailable { .. }) => {
            reachable = false;
            session
                .get("access_token")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string()
        }
        Err(_) => {
            if let Some(c) = cache {
                c.invalidate();
            }
            return Err("Your sign-in has expired. Run `noticas login` to sign in.".to_string());
        }
    };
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
                let mut raw = Vec::new();
                let mut chunk = [0u8; 4096];
                let mut header_end = None;
                let mut content_len = 0usize;
                while let Ok(n) = stream.read(&mut chunk) {
                    if n == 0 {
                        break;
                    }
                    raw.extend_from_slice(&chunk[..n]);
                    if header_end.is_none() {
                        if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                            let end = pos + 4;
                            header_end = Some(end);
                            let headers = String::from_utf8_lossy(&raw[..end]);
                            for line in headers.lines() {
                                if let Some((k, v)) = line.split_once(':') {
                                    if k.eq_ignore_ascii_case("content-length") {
                                        content_len = v.trim().parse().unwrap_or(0);
                                    }
                                }
                            }
                        }
                    }
                    if header_end.is_some_and(|end| raw.len() >= end + content_len) {
                        break;
                    }
                }
                if raw.is_empty() {
                    continue;
                }
                let req = String::from_utf8_lossy(&raw);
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
                let _ = stream.flush();
                let _ = stream.shutdown(std::net::Shutdown::Write);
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

    #[test]
    fn cached_unlock_reloads_expiring_session_from_store_instead_of_replaying_refresh_token() {
        let (cfg, seen) = mock_server(|_method, path| {
            if path.contains("refresh_token") {
                return (400, json!({ "error": "invalid_grant" }).to_string());
            }
            (200, "{}".to_string())
        });
        let tmp = std::env::temp_dir().join(format!("noticas-cli-cache-race-{}", now_unix_ms()));
        ensure_private_dir(&tmp).unwrap();
        let uid = "11111111-1111-4111-8111-111111111111";
        let acc = AccountMeta {
            id: uid.to_string(),
            email: "a@example.com".to_string(),
            secrets: "file".to_string(),
            supabase_url: cfg.supabase_url.clone(),
        };
        write_private_file(&tmp.join("account.json"), &serde_json::to_string(&acc).unwrap()).unwrap();
        let store = SecretStore::new(&tmp, SecretBackend::File);
        store.set("workspace-key", &base64url(&[7u8; 32])).unwrap();
        let now_sec = now_unix_ms() / 1000;
        let expiring = json!({
            "access_token": "tok-old",
            "refresh_token": "rt-consumed",
            "expires_at": now_sec + 30,
            "user": { "id": uid }
        })
        .to_string();
        let refreshed_by_peer = json!({
            "access_token": "tok-peer",
            "refresh_token": "rt-fresh",
            "expires_at": now_sec + 3600,
            "user": { "id": uid }
        })
        .to_string();
        store.set("session", &refreshed_by_peer).unwrap();

        // Simulate cache holding `expiring` even with matching file_stamp (e.g. keyring or same-tick write)
        let mut cache = UnlockedSecretsCache::default();
        cache.store(
            uid,
            &cfg.supabase_url,
            SecretBackend::File,
            store.file_stamp(),
            [7u8; 32],
            expiring,
        );

        let unlocked = unlock_and_refresh_session_cached(&tmp, &cfg, Some(&mut cache)).unwrap();
        let _ = fs::remove_dir_all(&tmp);
        assert_eq!(unlocked.access_token, "tok-peer");
        assert!(
            !seen.lock().unwrap().iter().any(|r| r.contains("refresh_token")),
            "must adopt peer-refreshed session without replaying consumed refresh_token"
        );
    }

    #[test]
    fn sign_out_does_not_send_token_to_mismatched_server() {
        let (other_cfg, seen) = mock_server(|_method, _path| (204, String::new()));
        let tmp = std::env::temp_dir().join(format!("noticas-cli-signout-mismatch-{}", now_unix_ms()));
        ensure_private_dir(&tmp).unwrap();
        let uid = "11111111-1111-4111-8111-111111111111";
        let acc = AccountMeta {
            id: uid.to_string(),
            email: "a@example.com".to_string(),
            secrets: "file".to_string(),
            supabase_url: "http://127.0.0.1:54321".to_string(),
        };
        write_private_file(&tmp.join("account.json"), &serde_json::to_string(&acc).unwrap()).unwrap();
        let store = SecretStore::new(&tmp, SecretBackend::File);
        store
            .set(
                "session",
                &json!({ "access_token": "tok-local-only", "user": { "id": uid } }).to_string(),
            )
            .unwrap();

        assert!(sign_out(&tmp, &other_cfg));
        assert!(read_account(&tmp).is_none(), "local account state must still be cleared");
        assert!(
            seen.lock().unwrap().is_empty(),
            "bearer token must not be sent to a mismatched server URL"
        );
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn cached_unlock_invalidates_cache_on_logout_or_server_mismatch() {
        let (cfg, _seen) = mock_server(|_method, _path| (200, "{}".to_string()));
        let tmp = std::env::temp_dir().join(format!("noticas-cli-cache-inv-{}", now_unix_ms()));
        ensure_private_dir(&tmp).unwrap();
        let uid = "11111111-1111-4111-8111-111111111111";

        let mut cache = UnlockedSecretsCache::default();
        cache.store(
            uid,
            &cfg.supabase_url,
            SecretBackend::Keyring,
            None,
            [9u8; 32],
            json!({ "access_token": "tok-stale" }).to_string(),
        );
        assert!(cache.get_cached(uid, &cfg.supabase_url, SecretBackend::Keyring, None).is_some());

        // Missing account.json (after logout) must invalidate the in-memory cache.
        let err = unlock_and_refresh_session_cached(&tmp, &cfg, Some(&mut cache))
            .err()
            .expect("expected error");
        assert!(err.contains("not signed in"));
        assert!(
            cache.get_cached(uid, &cfg.supabase_url, SecretBackend::Keyring, None).is_none(),
            "cache must be invalidated when account.json is missing"
        );

        // Server URL mismatch must also invalidate the in-memory cache.
        let acc = AccountMeta {
            id: uid.to_string(),
            email: "a@example.com".to_string(),
            secrets: "keyring".to_string(),
            supabase_url: "https://other.example".to_string(),
        };
        write_private_file(&tmp.join("account.json"), &serde_json::to_string(&acc).unwrap()).unwrap();
        cache.store(
            uid,
            &cfg.supabase_url,
            SecretBackend::Keyring,
            None,
            [9u8; 32],
            json!({ "access_token": "tok-stale" }).to_string(),
        );
        let err2 = unlock_and_refresh_session_cached(&tmp, &cfg, Some(&mut cache))
            .err()
            .expect("expected error");
        assert!(err2.contains("another server"));
        assert!(
            cache.get_cached(uid, &cfg.supabase_url, SecretBackend::Keyring, None).is_none(),
            "cache must be invalidated on server URL mismatch"
        );
        let _ = fs::remove_dir_all(&tmp);
    }
}
