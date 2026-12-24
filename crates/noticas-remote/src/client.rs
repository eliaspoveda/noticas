use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime};
use ureq::tls::{RootCerts, TlsConfig, TlsProvider};
use ureq::Agent;

fn is_safe_segment(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 80
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

const MAX_POOL_WALL_IDLE: Duration = Duration::from_secs(15);

type AgentPool = HashMap<(u128, bool), (Agent, SystemTime)>;

static AGENT_POOL: OnceLock<Mutex<AgentPool>> = OnceLock::new();

/// Drops all cached HTTP/TLS agents so the next request opens a fresh socket.
/// Called after mobile sleep/backgrounding, network/VPN switches, or a broken pooled socket.
pub fn reset_connection_pool() {
    if let Some(pool) = AGENT_POOL.get() {
        if let Ok(mut guard) = pool.lock() {
            guard.clear();
        }
    }
}

fn is_stale_connection_error(err: &ureq::Error) -> bool {
    match err {
        ureq::Error::Io(io) => matches!(
            io.kind(),
            std::io::ErrorKind::BrokenPipe
                | std::io::ErrorKind::ConnectionReset
                | std::io::ErrorKind::ConnectionAborted
                | std::io::ErrorKind::UnexpectedEof
                | std::io::ErrorKind::NotConnected
        ),
        ureq::Error::ConnectionFailed | ureq::Error::Rustls(_) | ureq::Error::Tls(_) => true,
        _ => false,
    }
}

fn shared_agent(timeout: Duration, is_https: bool) -> Agent {
    let pool = AGENT_POOL.get_or_init(|| Mutex::new(HashMap::new()));
    let key = (timeout.as_millis(), is_https);
    let now = SystemTime::now();
    if let Ok(mut guard) = pool.lock() {
        if let Some((existing, last_used)) = guard.get_mut(&key) {
            // Wall-clock check catches device sleep/Doze where CLOCK_MONOTONIC pauses.
            let fresh = now
                .duration_since(*last_used)
                .map(|elapsed| elapsed < MAX_POOL_WALL_IDLE)
                .unwrap_or(false);
            if fresh {
                *last_used = now;
                return existing.clone();
            }
            guard.remove(&key);
        }
    }
    let mut builder = Agent::config_builder()
        .timeout_global(Some(timeout))
        .max_redirects(0)
        .http_status_as_error(false);
    if is_https {
        let _ = rustls::crypto::CryptoProvider::install_default(
            oxitls_rustcrypto_provider::provider(),
        );
        let tls = TlsConfig::builder()
            .provider(TlsProvider::Rustls)
            .root_certs(RootCerts::WebPki)
            .build();
        builder = builder.tls_config(tls).https_only(true);
    }
    let agent = Agent::new_with_config(builder.build());
    if let Ok(mut guard) = pool.lock() {
        guard
            .entry(key)
            .or_insert_with(|| (agent.clone(), now))
            .0
            .clone()
    } else {
        agent
    }
}

pub const DEFAULT_SUPABASE_URL: &str = "https://yvvuhiqhqhaafekhdxvv.supabase.co";
pub const DEFAULT_PUBLISHABLE_KEY: &str = "sb_publishable_1IXdS2GHEdHYpt0cuL-2ng_K4SY3xhM";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HttpError {
    Unreachable(String),
    Status { status: u16, body: String },
}

impl HttpError {
    pub fn is_unreachable(&self) -> bool {
        match self {
            HttpError::Unreachable(_) => true,
            HttpError::Status { status, .. } => *status >= 500 || *status == 0,
        }
    }

    pub fn json_body(&self) -> Option<Value> {
        match self {
            HttpError::Status { body, .. } => serde_json::from_str(body).ok(),
            HttpError::Unreachable(_) => None,
        }
    }
}

pub struct SupabaseClient {
    timeout: Duration,
    is_https: bool,
    pub base_url: String,
    pub apikey: String,
}

impl SupabaseClient {
    pub fn new(base_url: &str, apikey: &str) -> Self {
        Self::with_timeout(base_url, apikey, Duration::from_secs(15))
    }

    pub fn with_timeout(base_url: &str, apikey: &str, timeout: Duration) -> Self {
        let base_url = base_url.trim_end_matches('/').to_string();
        let is_https = base_url.starts_with("https://");
        Self {
            timeout,
            is_https,
            base_url,
            apikey: apikey.to_string(),
        }
    }

    fn agent(&self) -> Agent {
        shared_agent(self.timeout, self.is_https)
    }

    fn send_json(
        &self,
        method: &str,
        path: &str,
        bearer: Option<&str>,
        body: Option<&Value>,
        extra_headers: &[(&str, &str)],
    ) -> Result<(u16, String), HttpError> {
        let retry_on_stale = matches!(method, "GET" | "PUT" | "DELETE");
        self.send_json_with_retry(method, path, bearer, body, extra_headers, retry_on_stale)
    }

    fn send_json_with_retry(
        &self,
        method: &str,
        path: &str,
        bearer: Option<&str>,
        body: Option<&Value>,
        extra_headers: &[(&str, &str)],
        retry_on_stale: bool,
    ) -> Result<(u16, String), HttpError> {
        match self.send_json_once(method, path, bearer, body, extra_headers) {
            Ok(ok) => Ok(ok),
            Err((err, is_stale)) => {
                if is_stale {
                    reset_connection_pool();
                    if retry_on_stale {
                        return self
                            .send_json_once(method, path, bearer, body, extra_headers)
                            .map_err(|(e, _)| e);
                    }
                }
                Err(err)
            }
        }
    }

    fn send_json_once(
        &self,
        method: &str,
        path: &str,
        bearer: Option<&str>,
        body: Option<&Value>,
        extra_headers: &[(&str, &str)],
    ) -> Result<(u16, String), (HttpError, bool)> {
        let agent = self.agent();
        let url = format!("{}{}", self.base_url, path);
        let auth_val = bearer.map(|t| format!("Bearer {t}"));
        let map_transport = |e: ureq::Error| {
            let stale = is_stale_connection_error(&e);
            (HttpError::Unreachable(e.to_string()), stale)
        };
        let mut resp = match method {
            "GET" => {
                let mut r = agent.get(&url).header("apikey", &self.apikey);
                if let Some(ref a) = auth_val {
                    r = r.header("Authorization", a);
                }
                for (k, v) in extra_headers {
                    r = r.header(*k, *v);
                }
                r.call().map_err(map_transport)?
            }
            "POST" => {
                let mut r = agent
                    .post(&url)
                    .header("apikey", &self.apikey)
                    .header("Content-Type", "application/json");
                if let Some(ref a) = auth_val {
                    r = r.header("Authorization", a);
                }
                for (k, v) in extra_headers {
                    r = r.header(*k, *v);
                }
                let payload = body
                    .map(|v| serde_json::to_string(v).unwrap_or_else(|_| "{}".to_string()))
                    .unwrap_or_else(|| "{}".to_string());
                r.send(payload.as_bytes()).map_err(map_transport)?
            }
            "PATCH" => {
                let mut r = agent
                    .patch(&url)
                    .header("apikey", &self.apikey)
                    .header("Content-Type", "application/json");
                if let Some(ref a) = auth_val {
                    r = r.header("Authorization", a);
                }
                for (k, v) in extra_headers {
                    r = r.header(*k, *v);
                }
                let payload = body
                    .map(|v| serde_json::to_string(v).unwrap_or_else(|_| "{}".to_string()))
                    .unwrap_or_else(|| "{}".to_string());
                r.send(payload.as_bytes()).map_err(map_transport)?
            }
            "PUT" => {
                let mut r = agent
                    .put(&url)
                    .header("apikey", &self.apikey)
                    .header("Content-Type", "application/json");
                if let Some(ref a) = auth_val {
                    r = r.header("Authorization", a);
                }
                for (k, v) in extra_headers {
                    r = r.header(*k, *v);
                }
                let payload = body
                    .map(|v| serde_json::to_string(v).unwrap_or_else(|_| "{}".to_string()))
                    .unwrap_or_else(|| "{}".to_string());
                r.send(payload.as_bytes()).map_err(map_transport)?
            }
            "DELETE" => {
                let mut r = agent.delete(&url).header("apikey", &self.apikey);
                if let Some(ref a) = auth_val {
                    r = r.header("Authorization", a);
                }
                for (k, v) in extra_headers {
                    r = r.header(*k, *v);
                }
                if let Some(b) = body {
                    let payload = serde_json::to_string(b).unwrap_or_else(|_| "{}".to_string());
                    r.header("Content-Type", "application/json")
                        .force_send_body()
                        .send(payload.as_bytes())
                        .map_err(map_transport)?
                } else {
                    r.call().map_err(map_transport)?
                }
            }
            _ => return Err((HttpError::Unreachable("unsupported method".to_string()), false)),
        };
        let status = resp.status().as_u16();
        let text = resp
            .body_mut()
            .read_to_string()
            .map_err(map_transport)?;
        if !(200..300).contains(&status) {
            return Err((HttpError::Status { status, body: text }, false));
        }
        Ok((status, text))
    }

    pub fn sign_in_with_password(&self, email: &str, password: &str) -> Result<Value, HttpError> {
        let (_, text) = self.send_json(
            "POST",
            "/auth/v1/token?grant_type=password",
            None,
            Some(&json!({ "email": email, "password": password })),
            &[],
        )?;
        serde_json::from_str(&text).map_err(|e| HttpError::Unreachable(e.to_string()))
    }

    pub fn sign_up(&self, email: &str, password: &str, data: &Value) -> Result<Value, HttpError> {
        let (_, text) = self.send_json(
            "POST",
            "/auth/v1/signup",
            None,
            Some(&json!({ "email": email, "password": password, "data": data })),
            &[],
        )?;
        serde_json::from_str(&text).map_err(|e| HttpError::Unreachable(e.to_string()))
    }

    /// POST to an auth endpoint without a session, such as /auth/v1/verify, /resend or /recover.
    pub fn auth_post(&self, path: &str, body: &Value) -> Result<Value, HttpError> {
        let (_, text) = self.send_json("POST", path, None, Some(body), &[])?;
        if text.trim().is_empty() {
            return Ok(Value::Null);
        }
        serde_json::from_str(&text).map_err(|e| HttpError::Unreachable(e.to_string()))
    }

    pub fn get_user(&self, token: &str) -> Result<Value, HttpError> {
        let (_, text) = self.send_json("GET", "/auth/v1/user", Some(token), None, &[])?;
        serde_json::from_str(&text).map_err(|e| HttpError::Unreachable(e.to_string()))
    }

    pub fn update_user(&self, token: &str, payload: &Value) -> Result<Value, HttpError> {
        let (_, text) = self.send_json("PUT", "/auth/v1/user", Some(token), Some(payload), &[])?;
        serde_json::from_str(&text).map_err(|e| HttpError::Unreachable(e.to_string()))
    }

    pub fn refresh_token(&self, refresh_token: &str) -> Result<Value, HttpError> {
        let (_, text) = self.send_json(
            "POST",
            "/auth/v1/token?grant_type=refresh_token",
            None,
            Some(&json!({ "refresh_token": refresh_token })),
            &[],
        )?;
        serde_json::from_str(&text).map_err(|e| HttpError::Unreachable(e.to_string()))
    }

    pub fn sign_out(&self, token: &str) -> Result<(), HttpError> {
        let _ = self.send_json("POST", "/auth/v1/logout?scope=local", Some(token), None, &[])?;
        Ok(())
    }

    pub fn get_workspace_row(&self, token: &str, user_id: &str) -> Result<Option<Value>, HttpError> {
        if !is_safe_segment(user_id) {
            return Err(HttpError::Unreachable("Invalid user ID.".to_string()));
        }
        let path = format!(
            "/rest/v1/noticas_workspaces?user_id=eq.{user_id}&select=user_id,revision,ciphertext"
        );
        let (_, text) = self.send_json("GET", &path, Some(token), None, &[])?;
        let arr: Vec<Value> =
            serde_json::from_str(&text).map_err(|e| HttpError::Unreachable(e.to_string()))?;
        Ok(arr.into_iter().next())
    }

    /// Only the cloud copy's revision: a few bytes, enough to tell whether it changed (sync.js remoteRevision).
    /// `Ok(None)` when there is no row.
    pub fn get_workspace_revision(
        &self,
        token: &str,
        user_id: &str,
    ) -> Result<Option<String>, HttpError> {
        if !is_safe_segment(user_id) {
            return Err(HttpError::Unreachable("Invalid user ID.".to_string()));
        }
        let path = format!("/rest/v1/noticas_workspaces?user_id=eq.{user_id}&select=revision");
        let (_, text) = self.send_json("GET", &path, Some(token), None, &[])?;
        let arr: Vec<Value> =
            serde_json::from_str(&text).map_err(|e| HttpError::Unreachable(e.to_string()))?;
        Ok(arr
            .into_iter()
            .next()
            .map(|row| row.get("revision").and_then(|v| v.as_str()).unwrap_or("").to_string()))
    }

    pub fn insert_workspace_row(
        &self,
        token: &str,
        user_id: &str,
        revision: &str,
        ciphertext: &str,
    ) -> Result<(), HttpError> {
        let _ = self.send_json(
            "POST",
            "/rest/v1/noticas_workspaces",
            Some(token),
            Some(&json!({ "user_id": user_id, "revision": revision, "ciphertext": ciphertext })),
            &[("Prefer", "return=minimal")],
        )?;
        Ok(())
    }

    pub fn update_workspace_row(
        &self,
        token: &str,
        user_id: &str,
        expected_revision: &str,
        new_revision: &str,
        ciphertext: &str,
    ) -> Result<bool, HttpError> {
        if !is_safe_segment(user_id) || !is_safe_segment(expected_revision) {
            return Err(HttpError::Unreachable("Invalid workspace identifier.".to_string()));
        }
        let path = format!(
            "/rest/v1/noticas_workspaces?user_id=eq.{user_id}&revision=eq.{expected_revision}&select=revision"
        );
        let (_, text) = self.send_json(
            "PATCH",
            &path,
            Some(token),
            Some(&json!({ "revision": new_revision, "ciphertext": ciphertext })),
            &[("Prefer", "return=representation")],
        )?;
        let arr: Vec<Value> =
            serde_json::from_str(&text).map_err(|e| HttpError::Unreachable(e.to_string()))?;
        Ok(!arr.is_empty())
    }

    pub fn rest_get(&self, token: &str, query_path: &str) -> Result<Value, HttpError> {
        let (_, text) = self.send_json("GET", query_path, Some(token), None, &[])?;
        serde_json::from_str(&text).map_err(|e| HttpError::Unreachable(e.to_string()))
    }

    pub fn get_recovery_code(
        &self,
        token: &str,
        user_id: &str,
    ) -> Result<Option<String>, HttpError> {
        if !is_safe_segment(user_id) {
            return Err(HttpError::Unreachable("Invalid user ID.".to_string()));
        }
        let path =
            format!("/rest/v1/noticas_recovery_codes?user_id=eq.{user_id}&select=wrapped_key");
        let (_, text) = self.send_json("GET", &path, Some(token), None, &[])?;
        let arr: Vec<Value> =
            serde_json::from_str(&text).map_err(|e| HttpError::Unreachable(e.to_string()))?;
        Ok(arr
            .into_iter()
            .next()
            .and_then(|v| v.get("wrapped_key").and_then(|k| k.as_str()).map(|s| s.to_string())))
    }

    pub fn save_recovery_code(
        &self,
        token: &str,
        user_id: &str,
        wrapped_key: &str,
    ) -> Result<(), HttpError> {
        let existing = self.get_recovery_code(token, user_id)?;
        let saved = self.save_recovery_code_cas(token, user_id, wrapped_key, existing.as_deref())?;
        if !saved {
            return Err(HttpError::Status {
                status: 409,
                body: "Recovery code was changed by another device.".to_string(),
            });
        }
        Ok(())
    }

    /// Saves a recovery code using compare-and-swap against `previous`, matching Web's
    /// `saveRecoveryCode`: returns `Ok(true)` when saved, `Ok(false)` when another device changed it.
    pub fn save_recovery_code_cas(
        &self,
        token: &str,
        user_id: &str,
        wrapped_key: &str,
        previous: Option<&str>,
    ) -> Result<bool, HttpError> {
        if !is_safe_segment(user_id) {
            return Err(HttpError::Unreachable("Invalid user ID.".to_string()));
        }
        if let Some(prev) = previous {
            let mut encoded = String::with_capacity(prev.len());
            for b in prev.bytes() {
                if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
                    encoded.push(b as char);
                } else {
                    encoded.push_str(&format!("%{b:02X}"));
                }
            }
            let path = format!(
                "/rest/v1/noticas_recovery_codes?user_id=eq.{user_id}&wrapped_key=eq.{encoded}&select=user_id"
            );
            let (_, text) = self.send_json(
                "PATCH",
                &path,
                Some(token),
                Some(&json!({ "wrapped_key": wrapped_key })),
                &[("Prefer", "return=representation")],
            )?;
            let arr: Vec<Value> =
                serde_json::from_str(&text).map_err(|e| HttpError::Unreachable(e.to_string()))?;
            Ok(!arr.is_empty())
        } else {
            match self.send_json(
                "POST",
                "/rest/v1/noticas_recovery_codes",
                Some(token),
                Some(&json!({ "user_id": user_id, "wrapped_key": wrapped_key })),
                &[("Prefer", "return=minimal")],
            ) {
                Ok(_) => Ok(true),
                Err(HttpError::Status { status: 409, .. }) => Ok(false),
                Err(e) => Err(e),
            }
        }
    }

    pub fn rpc(&self, token: &str, name: &str, params: &Value) -> Result<Value, HttpError> {
        self.rpc_with_retry(token, name, params, false)
    }

    /// Calls a read-only/idempotent RPC, retrying once on a fresh socket if a pooled connection was dropped.
    pub fn rpc_read(&self, token: &str, name: &str, params: &Value) -> Result<Value, HttpError> {
        self.rpc_with_retry(token, name, params, true)
    }

    fn rpc_with_retry(
        &self,
        token: &str,
        name: &str,
        params: &Value,
        retry_on_stale: bool,
    ) -> Result<Value, HttpError> {
        if !is_safe_segment(name) {
            return Err(HttpError::Unreachable("Invalid RPC name.".to_string()));
        }
        let path = format!("/rest/v1/rpc/{name}");
        let (_, text) = self.send_json_with_retry("POST", &path, Some(token), Some(params), &[], retry_on_stale)?;
        if text.trim().is_empty() {
            return Ok(Value::Null);
        }
        Ok(serde_json::from_str(&text).unwrap_or(Value::String(text)))
    }

    pub fn download_image(
        &self,
        token: &str,
        folder: &str,
        image_id: &str,
    ) -> Result<Option<Vec<u8>>, HttpError> {
        if !is_safe_segment(folder) || !is_safe_segment(image_id) {
            return Err(HttpError::Unreachable("Invalid image storage path.".to_string()));
        }
        let url = format!("{}/storage/v1/object/noticas-images/{folder}/{image_id}", self.base_url);
        let auth = format!("Bearer {token}");
        let call = || {
            self.agent()
                .get(&url)
                .header("apikey", &self.apikey)
                .header("Authorization", &auth)
                .call()
        };
        let mut resp = match call() {
            Ok(r) => r,
            Err(e) if is_stale_connection_error(&e) => {
                reset_connection_pool();
                call().map_err(|e2| HttpError::Unreachable(e2.to_string()))?
            }
            Err(e) => return Err(HttpError::Unreachable(e.to_string())),
        };
        let status = resp.status().as_u16();
        if status == 400 || status == 404 {
            return Ok(None);
        }
        if !(200..300).contains(&status) {
            let body = resp.body_mut().read_to_string().unwrap_or_default();
            return Err(HttpError::Status { status, body });
        }
        let bytes = resp
            .body_mut()
            .read_to_vec()
            .map_err(|e| HttpError::Unreachable(e.to_string()))?;
        Ok(Some(bytes))
    }

    pub fn upload_image(
        &self,
        token: &str,
        folder: &str,
        image_id: &str,
        encrypted_bytes: &[u8],
    ) -> Result<(), HttpError> {
        if !is_safe_segment(folder) || !is_safe_segment(image_id) {
            return Err(HttpError::Unreachable("Invalid image storage path.".to_string()));
        }
        let url = format!("{}/storage/v1/object/noticas-images/{folder}/{image_id}", self.base_url);
        let auth = format!("Bearer {token}");
        let mut resp = self
            .agent()
            .post(&url)
            .header("apikey", &self.apikey)
            .header("Authorization", &auth)
            .header("Content-Type", "application/octet-stream")
            .header("Cache-Control", "max-age=31536000")
            .header("x-upsert", "false")
            .send(encrypted_bytes)
            .map_err(|e| {
                if is_stale_connection_error(&e) {
                    reset_connection_pool();
                }
                HttpError::Unreachable(e.to_string())
            })?;
        let status = resp.status().as_u16();
        if status == 409 {
            return Ok(());
        }
        if !(200..300).contains(&status) {
            let body = resp.body_mut().read_to_string().unwrap_or_default();
            if status == 400 && body.to_lowercase().contains("exists") {
                return Ok(());
            }
            return Err(HttpError::Status { status, body });
        }
        Ok(())
    }

    pub fn invoke_function(
        &self,
        token: &str,
        name: &str,
        body: &Value,
    ) -> Result<Value, HttpError> {
        if !is_safe_segment(name) {
            return Err(HttpError::Unreachable("Invalid function name.".to_string()));
        }
        let path = format!("/functions/v1/{name}");
        let (_, text) = self.send_json("POST", &path, Some(token), Some(body), &[])?;
        if text.trim().is_empty() {
            return Ok(Value::Null);
        }
        Ok(serde_json::from_str(&text).unwrap_or(Value::Null))
    }

    /// The picture files in a folder with when each was uploaded (ms; 0 when the server doesn't say).
    pub fn list_image_files(
        &self,
        token: &str,
        folder: &str,
    ) -> Result<Vec<(String, Option<String>)>, HttpError> {
        let mut out = Vec::new();
        let mut offset = 0usize;
        loop {
            let (_, text) = self.send_json(
                "POST",
                "/storage/v1/object/list/noticas-images",
                Some(token),
                Some(&json!({
                    "prefix": folder,
                    "limit": 1000,
                    "offset": offset,
                    "sortBy": { "column": "name", "order": "asc" }
                })),
                &[],
            )?;
            let arr: Vec<Value> =
                serde_json::from_str(&text).map_err(|e| HttpError::Unreachable(e.to_string()))?;
            let count = arr.len();
            for item in arr {
                if let Some(name) = item.get("name").and_then(|v| v.as_str()) {
                    if !name.is_empty() {
                        let created = item.get("created_at").and_then(|v| v.as_str()).map(str::to_string);
                        out.push((name.to_string(), created));
                    }
                }
            }
            if count < 1000 {
                break;
            }
            offset += 1000;
        }
        Ok(out)
    }

    pub fn list_images(&self, token: &str, folder: &str) -> Result<Vec<String>, HttpError> {
        Ok(self
            .list_image_files(token, folder)?
            .into_iter()
            .map(|(name, _)| name)
            .collect())
    }

    pub fn remove_images(&self, token: &str, paths: &[String]) -> Result<(), HttpError> {
        for chunk in paths.chunks(100) {
            let _ = self.send_json(
                "DELETE",
                "/storage/v1/object/noticas-images",
                Some(token),
                Some(&json!({ "prefixes": chunk })),
                &[],
            )?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod security_tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    #[test]
    fn rejects_path_traversal_and_query_injection() {
        let client = SupabaseClient::new("http://127.0.0.1:1", "anon");
        assert!(client.download_image("tok", "../other", "img-1").is_err());
        assert!(client.download_image("tok", "folder", "../secret").is_err());
        assert!(client.upload_image("tok", "folder/sub", "img-1", b"x").is_err());
        assert!(client.get_workspace_row("tok", "123&or=(user_id.neq.0)").is_err());
        assert!(client.update_workspace_row("tok", "user-1", "rev&eq=1", "rev-2", "ct").is_err());
    }

    #[test]
    fn does_not_follow_http_redirects() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut buf = [0u8; 1024];
                let _ = stream.read(&mut buf);
                let resp = "HTTP/1.1 307 Temporary Redirect\r\nLocation: http://127.0.0.1:1/steal\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                let _ = stream.write_all(resp.as_bytes());
            }
        });
        let client = SupabaseClient::new(&format!("http://{addr}"), "anon");
        let res = client.get_workspace_row("tok", "11111111-1111-4111-8111-111111111111");
        let _ = handle.join();
        assert!(matches!(res, Err(HttpError::Status { status: 307, .. })));
    }

    #[test]
    fn rejects_invalid_path_segments_on_recovery_rpc_and_functions() {
        let client = SupabaseClient::new("http://127.0.0.1:1", "anon");
        assert!(client.save_recovery_code_cas("tok", "../evil", "wk", Some("p")).is_err());
        assert!(client.rpc("tok", "../evil", &json!({})).is_err());
        assert!(client.invoke_function("tok", "fn/sub", &json!({})).is_err());
    }

    #[test]
    fn rejects_malformed_json_and_500_exists_body() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = std::thread::spawn(move || {
            for body in [
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 10\r\nConnection: close\r\n\r\nnot-a-json",
                "HTTP/1.1 500 Internal Server Error\r\nContent-Length: 20\r\nConnection: close\r\n\r\nerror already exists",
            ] {
                if let Ok((mut stream, _)) = listener.accept() {
                    let mut buf = [0u8; 1024];
                    let _ = stream.read(&mut buf);
                    let _ = stream.write_all(body.as_bytes());
                }
            }
        });
        let client = SupabaseClient::new(&format!("http://{addr}"), "anon");
        let r1 = client.get_workspace_row("tok", "11111111-1111-4111-8111-111111111111");
        let r2 = client.upload_image("tok", "11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", b"x");
        let _ = handle.join();
        assert!(matches!(r1, Err(HttpError::Unreachable(_))));
        assert!(matches!(r2, Err(HttpError::Status { status: 500, .. })));
    }

    #[test]
    fn rpc_read_retries_once_when_pooled_connection_was_dropped() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = std::thread::spawn(move || {
            // Connection 1: answer first request with keep-alive, then drop the idle socket.
            if let Ok((mut s1, _)) = listener.accept() {
                let mut buf = [0u8; 2048];
                let _ = s1.read(&mut buf);
                let body = r#"{"workspace_revision":"r1"}"#;
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: keep-alive\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = s1.write_all(resp.as_bytes());
                let _ = s1.flush();
                // Wait briefly so ureq returns the socket to the idle pool, then close it.
                std::thread::sleep(Duration::from_millis(50));
                drop(s1);
            }
            // Connection 2: serves the retry after the stale pooled socket fails.
            if let Ok((mut s2, _)) = listener.accept() {
                let mut buf = [0u8; 2048];
                let _ = s2.read(&mut buf);
                let body = r#"{"workspace_revision":"r2"}"#;
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = s2.write_all(resp.as_bytes());
                let _ = s2.flush();
            }
        });

        reset_connection_pool();
        let client = SupabaseClient::new(&format!("http://{addr}"), "anon");
        let first = client.rpc_read("tok", "noticas_sync_heads", &json!({})).unwrap();
        assert_eq!(first["workspace_revision"], "r1");
        // Wait for the server to close the idle socket while ureq still thinks it's fresh.
        std::thread::sleep(Duration::from_millis(100));
        let second = client.rpc_read("tok", "noticas_sync_heads", &json!({})).unwrap();
        assert_eq!(second["workspace_revision"], "r2");
        let _ = handle.join();
    }

    #[test]
    fn reset_connection_pool_evicts_cached_agents() {
        let client = SupabaseClient::new("http://127.0.0.1:1", "anon");
        let _ = client.agent();
        assert!(AGENT_POOL.get().and_then(|p| p.lock().ok()).is_some_and(|g| !g.is_empty()));
        reset_connection_pool();
        assert!(AGENT_POOL.get().and_then(|p| p.lock().ok()).is_some_and(|g| g.is_empty()));
    }
}
