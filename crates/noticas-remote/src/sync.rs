use crate::client::{HttpError, SupabaseClient};
use crate::helpers::check_cas_rpc;
use crate::wire::CasSaveResult;
use noticas_core::shared_crypto::{
    decrypt_shared_category, decrypt_shared_list, encrypt_shared_category, encrypt_shared_list,
};
use noticas_core::shared_list::{read_shared_category, read_shared_list};
use serde_json::{json, Value};

pub const MAX_CAS_RETRIES: usize = 5;

#[derive(Debug, Clone, PartialEq)]
pub struct DecryptedRow {
    pub content: Value,
    pub revision: String,
    pub generation: u64,
    pub epoch: i64,
}

pub fn decrypt_and_read_list_row(
    key: &[u8; 32],
    list_id: &str,
    row: &Value,
    fallback_epoch: i64,
    floor: i64,
    now_ms: i64,
) -> Option<DecryptedRow> {
    let revision = row
        .get("revision")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let ct = row.get("ciphertext").and_then(|v| v.as_str()).unwrap_or("");
    let epoch = row
        .get("epoch")
        .and_then(|v| v.as_i64())
        .unwrap_or(fallback_epoch);
    let row_gen = row.get("generation").and_then(|v| v.as_u64()).unwrap_or(0);
    let (raw, dec_gen) = decrypt_shared_list(key, list_id, &revision, epoch, ct, floor).ok()?;
    let content = read_shared_list(&raw, now_ms).ok()?;
    Some(DecryptedRow {
        content,
        revision,
        generation: row_gen.max(dec_gen),
        epoch,
    })
}

pub fn decrypt_and_read_category_row(
    key: &[u8; 32],
    category_id: &str,
    row: &Value,
    fallback_epoch: i64,
    floor: i64,
) -> Option<DecryptedRow> {
    let revision = row
        .get("revision")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let ct = row.get("ciphertext").and_then(|v| v.as_str()).unwrap_or("");
    let epoch = row
        .get("epoch")
        .and_then(|v| v.as_i64())
        .unwrap_or(fallback_epoch);
    let row_gen = row.get("generation").and_then(|v| v.as_u64()).unwrap_or(0);
    let (raw, dec_gen) =
        decrypt_shared_category(key, category_id, &revision, epoch, ct, floor).ok()?;
    let content = read_shared_category(&raw).ok()?;
    Some(DecryptedRow {
        content,
        revision,
        generation: row_gen.max(dec_gen),
        epoch,
    })
}

#[allow(clippy::too_many_arguments)]
pub fn cas_save_shared_list(
    client: &SupabaseClient,
    token: &str,
    list_id: &str,
    expected_revision: &str,
    new_revision: &str,
    save_epoch: i64,
    next_generation: u64,
    save_key: &[u8; 32],
    content: &Value,
) -> Result<Result<CasSaveResult, HttpError>, String> {
    let ct = encrypt_shared_list(
        save_key,
        list_id,
        new_revision,
        next_generation,
        save_epoch,
        content,
    )
    .map_err(|e| e.to_string())?;
    Ok(check_cas_rpc(client.rpc(
        token,
        "noticas_save_shared_list",
        &json!({
            "p_id": list_id,
            "p_expected_revision": expected_revision,
            "p_new_revision": new_revision,
            "p_epoch": save_epoch,
            "p_ciphertext": ct,
        }),
    )))
}

#[allow(clippy::too_many_arguments)]
pub fn cas_save_shared_category(
    client: &SupabaseClient,
    token: &str,
    category_id: &str,
    expected_revision: &str,
    new_revision: &str,
    save_epoch: i64,
    next_generation: u64,
    save_key: &[u8; 32],
    content: &Value,
) -> Result<Result<CasSaveResult, HttpError>, String> {
    let ct = encrypt_shared_category(
        save_key,
        category_id,
        new_revision,
        next_generation,
        save_epoch,
        content,
    )
    .map_err(|e| e.to_string())?;
    Ok(check_cas_rpc(client.rpc(
        token,
        "noticas_save_shared_category",
        &json!({
            "p_id": category_id,
            "p_expected_revision": expected_revision,
            "p_new_revision": new_revision,
            "p_epoch": save_epoch,
            "p_ciphertext": ct,
        }),
    )))
}
