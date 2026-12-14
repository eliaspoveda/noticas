pub use noticas_remote::{
    HttpError, SupabaseClient, DEFAULT_PUBLISHABLE_KEY, DEFAULT_SUPABASE_URL,
};
use std::time::Duration;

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

    pub fn client(&self) -> SupabaseClient {
        SupabaseClient::with_timeout(
            &self.supabase_url,
            &self.publishable_key,
            Duration::from_secs(12),
        )
    }
}
