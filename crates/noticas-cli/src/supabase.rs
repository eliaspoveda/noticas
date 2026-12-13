use serde_json::{json, Value};
use std::time::Duration;
use ureq::tls::{RootCerts, TlsConfig, TlsProvider};
use ureq::Agent;

pub const DEFAULT_SUPABASE_URL: &str = "https://yvvuhiqhqhaafekhdxvv.supabase.co";
pub const DEFAULT_PUBLISHABLE_KEY: &str = "sb_publishable_1IXdS2GHEdHYpt0cuL-2ng_K4SY3xhM";

#[derive(Debug, Clone)]
pub struct ServerConfig {
    pub supabase_url: String,
    pub publishable_key: String,
}

impl ServerConfig {
    pub fn from_env() -> Result<Self, String> {
        let url = std::env::var("NOTICAS_SUPABASE_URL").ok().filter(|s| !s.is_empty());
        let key = std::env::var("NOTICAS_PUBLISHABLE_KEY").ok().filter(|s| !s.is_empty());
        match (url, key) {
            (Some(u), Some(k)) => Ok(Self {
                supabase_url: u.trim_end_matches('/').to_string(),
                publishable_key: k,
            }),
            (None, None) => Ok(Self {
                supabase_url: DEFAULT_SUPABASE_URL.to_string(),
                publishable_key: DEFAULT_PUBLISHABLE_KEY.to_string(),
            }),
            _ => Err(
                "Set both NOTICAS_SUPABASE_URL and NOTICAS_PUBLISHABLE_KEY, or neither."
                    .to_string(),
            ),
        }
    }
}

#[derive(Debug)]
pub enum HttpError {
    #[allow(dead_code)]
    Unreachable(String),
    Status { status: u16, body: String },
}

impl HttpError {
    pub fn is_unreachable(&self) -> bool {
        match self {
            Self::Unreachable(_) => true,
            Self::Status { status, .. } => *status >= 500 || *status == 0,
        }
    }

    pub fn json_body(&self) -> Option<Value> {
        match self {
            Self::Status { body, .. } => serde_json::from_str(body).ok(),
            Self::Unreachable(_) => None,
        }
    }
}

pub struct SupabaseClient {
    agent: Agent,
    pub base_url: String,
    pub apikey: String,
}

impl SupabaseClient {
    pub fn new(config: &ServerConfig) -> Self {
        let base_url = config.supabase_url.trim_end_matches('/').to_string();
        let mut builder = Agent::config_builder()
            .timeout_global(Some(Duration::from_secs(12)))
            .http_status_as_error(false);
        if base_url.starts_with("https://") {
            let _ = rustls::crypto::CryptoProvider::install_default(
                oxitls_rustcrypto_provider::provider(),
            );
            let tls = TlsConfig::builder()
                .provider(TlsProvider::Rustls)
                .root_certs(RootCerts::WebPki)
                .build();
            builder = builder.tls_config(tls);
        }
        Self {
            agent: Agent::new_with_config(builder.build()),
            base_url,
            apikey: config.publishable_key.clone(),
        }
    }

    fn send_json(
        &self,
        method: &str,
        path: &str,
        bearer: Option<&str>,
        body: Option<&Value>,
        extra_headers: &[(&str, &str)],
    ) -> Result<(u16, String), HttpError> {
        let url = format!("{}{path}", self.base_url);
        let auth = format!("Bearer {}", bearer.unwrap_or(&self.apikey));
        let resp = match method {
            "GET" => {
                let mut req = self.agent.get(&url).header("apikey", &self.apikey).header("Authorization", &auth);
                for &(k, v) in extra_headers {
                    req = req.header(k, v);
                }
                req.call()
            }
            "POST" => {
                let mut req = self.agent.post(&url).header("apikey", &self.apikey).header("Authorization", &auth).header("Content-Type", "application/json");
                for &(k, v) in extra_headers {
                    req = req.header(k, v);
                }
                let payload = body.map(|v| serde_json::to_string(v).unwrap_or_default()).unwrap_or_else(|| "{}".to_string());
                req.send(payload.as_bytes())
            }
            "PATCH" => {
                let mut req = self.agent.patch(&url).header("apikey", &self.apikey).header("Authorization", &auth).header("Content-Type", "application/json");
                for &(k, v) in extra_headers {
                    req = req.header(k, v);
                }
                let payload = body.map(|v| serde_json::to_string(v).unwrap_or_default()).unwrap_or_else(|| "{}".to_string());
                req.send(payload.as_bytes())
            }
            _ => return Err(HttpError::Unreachable("Unsupported HTTP method".to_string())),
        };
        let mut resp = resp.map_err(|e| HttpError::Unreachable(e.to_string()))?;
        let status = resp.status().as_u16();
        let text = resp
            .body_mut()
            .read_to_string()
            .map_err(|e| HttpError::Unreachable(e.to_string()))?;
        if status >= 400 {
            return Err(HttpError::Status { status, body: text });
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

    pub fn sign_out(&self, access_token: &str) -> Result<(), HttpError> {
        let _ = self.send_json("POST", "/auth/v1/logout?scope=local", Some(access_token), None, &[]);
        Ok(())
    }

    pub fn get_workspace_row(&self, token: &str, user_id: &str) -> Result<Option<Value>, HttpError> {
        let path = format!("/rest/v1/noticas_workspaces?user_id=eq.{user_id}&select=revision,ciphertext");
        let (_, text) = self.send_json("GET", &path, Some(token), None, &[])?;
        let arr: Vec<Value> = serde_json::from_str(&text).unwrap_or_default();
        Ok(arr.into_iter().next())
    }

    pub fn insert_workspace_row(
        &self,
        token: &str,
        user_id: &str,
        revision: &str,
        ciphertext: &str,
    ) -> Result<(), HttpError> {
        self.send_json(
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
        let arr: Vec<Value> = serde_json::from_str(&text).unwrap_or_default();
        Ok(!arr.is_empty())
    }

    pub fn rest_get(&self, token: &str, query_path: &str) -> Result<Value, HttpError> {
        let (_, text) = self.send_json("GET", query_path, Some(token), None, &[])?;
        serde_json::from_str(&text).map_err(|e| HttpError::Unreachable(e.to_string()))
    }

    pub fn rpc(&self, token: &str, name: &str, params: &Value) -> Result<Value, HttpError> {
        let path = format!("/rest/v1/rpc/{name}");
        let (_, text) = self.send_json("POST", &path, Some(token), Some(params), &[])?;
        if text.trim().is_empty() {
            return Ok(Value::Null);
        }
        serde_json::from_str(&text).map_err(|_| Value::String(text)).or_else(|v| Ok(v))
    }

    pub fn download_image(&self, token: &str, folder: &str, image_id: &str) -> Result<Option<Vec<u8>>, HttpError> {
        let url = format!("{}/storage/v1/object/noticas-images/{folder}/{image_id}", self.base_url);
        let auth = format!("Bearer {token}");
        let mut resp = self
            .agent
            .get(&url)
            .header("apikey", &self.apikey)
            .header("Authorization", &auth)
            .call()
            .map_err(|e| HttpError::Unreachable(e.to_string()))?;
        let status = resp.status().as_u16();
        if status == 400 || status == 404 {
            return Ok(None);
        }
        if status >= 400 {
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
        let url = format!("{}/storage/v1/object/noticas-images/{folder}/{image_id}", self.base_url);
        let auth = format!("Bearer {token}");
        let mut resp = self
            .agent
            .post(&url)
            .header("apikey", &self.apikey)
            .header("Authorization", &auth)
            .header("Content-Type", "application/octet-stream")
            .header("Cache-Control", "31536000")
            .header("x-upsert", "false")
            .send(encrypted_bytes)
            .map_err(|e| HttpError::Unreachable(e.to_string()))?;
        let status = resp.status().as_u16();
        if status == 409 {
            return Ok(());
        }
        if status >= 400 {
            let body = resp.body_mut().read_to_string().unwrap_or_default();
            if body.to_lowercase().contains("exists") {
                return Ok(());
            }
            return Err(HttpError::Status { status, body });
        }
        Ok(())
    }
    pub fn list_images(&self, token: &str, folder: &str) -> Result<Vec<String>, HttpError> {
        let (_, text) = self.send_json(
            "POST",
            "/storage/v1/object/list/noticas-images",
            Some(token),
            Some(&json!({ "prefix": folder, "limit": 2000 })),
            &[],
        )?;
        let arr: Vec<Value> = serde_json::from_str(&text).unwrap_or_default();
        Ok(arr
            .into_iter()
            .filter_map(|v| v.get("name").and_then(|n| n.as_str()).map(|s| s.to_string()))
            .collect())
    }
}
