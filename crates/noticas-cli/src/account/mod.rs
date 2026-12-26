mod auth;
mod sharing;
mod sync;

use crate::supabase::SupabaseClient;
use noticas_core::model::Workspace;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use zeroize::Zeroizing;

pub use auth::{read_account, sign_in, sign_out, UnlockedSecretsCache};
pub use sync::{open_workspace, open_workspace_with_options, OpenOptions};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AccountMeta {
    pub id: String,
    pub email: String,
    pub secrets: String,
    #[serde(rename = "supabaseUrl")]
    pub supabase_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncRecord {
    pub workspace: Workspace,
    pub revision: Option<String>,
    pub generation: u64,
    pub pending: Option<String>,
    pub sent: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base: Option<SyncBase>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncBase {
    pub revision: String,
    pub workspace: Workspace,
}

pub struct OpenWorkspace {
    pub account: AccountMeta,
    pub client: SupabaseClient,
    pub access_token: String,
    pub workspace_key: Zeroizing<[u8; 32]>,
    pub sync_record: SyncRecord,
    pub synced: bool,
    pub shared_list_keys: HashMap<String, (Zeroizing<[u8; 32]>, i64)>,
    pub shared_list_save_keys: HashMap<String, (Zeroizing<[u8; 32]>, i64)>,
    pub category_list_keys: HashMap<String, HashMap<String, String>>,
    pub shared_list_rows: HashMap<String, Value>,
    pub shared_list_contents: HashMap<String, Value>,
    pub shared_list_roles: HashMap<String, String>,
    pub notices: Vec<String>,
}
