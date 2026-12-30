use super::{file_stamp_opt, write_atomic, MAX_CACHED_STORES};
use crate::runtime::{hold, runtime};
use noticas_core::crypto::from_base64url;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::path::Path;
use zeroize::Zeroizing;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct AccountState {
    pub(crate) id: String,
    pub(crate) email: String,
    /// Legacy plaintext field accepted on read for one-time migration to Android Keystore; never serialized.
    #[serde(default, skip_serializing)]
    pub(crate) workspace_key_b64: String,
    /// Android Keystore AES-256-GCM wrapped workspace key ("ks1.<b64url>").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) workspace_key_wrapped: Option<String>,
    pub(crate) session: Value,
}

fn hold_account_lock() -> std::sync::MutexGuard<'static, ()> {
    runtime().hold_account_lock()
}

fn ensure_wrapped_account(dir: &Path, acc: &mut AccountState) -> Result<bool, String> {
    if acc.workspace_key_wrapped.is_none() && !acc.workspace_key_b64.is_empty() {
        let raw = from_base64url(&acc.workspace_key_b64)
            .map_err(|_| "Invalid workspace key.".to_string())?;
        let arr: [u8; 32] = raw
            .try_into()
            .map_err(|_| "Invalid workspace key length.".to_string())?;
        let wrapped = crate::keystore::remember_device_key(dir, &acc.id, &arr)?;
        acc.workspace_key_wrapped = Some(wrapped);
        acc.workspace_key_b64.clear();
        return Ok(true);
    }
    if let Some(ref wrapped) = acc.workspace_key_wrapped {
        if crate::keystore::device_key_path(dir, &acc.id).is_some_and(|p| !p.exists()) {
            let _ = crate::keystore::remember_wrapped_device_key(dir, &acc.id, wrapped);
        }
    }
    Ok(false)
}

pub(crate) fn read_account(dir: &Path) -> Option<AccountState> {
    let _guard = hold_account_lock();
    let p = dir.join("account.json");
    let mut stamp = file_stamp_opt(&p);
    {
        let cguard = hold(&runtime().account_cache);
        if let Some((cached_stamp, acc)) = cguard.as_ref().and_then(|m| m.get(dir)) {
            if *cached_stamp == stamp {
                return acc.clone();
            }
        }
    }
    let mut acc: Option<AccountState> = if stamp.is_some() {
        fs::read_to_string(&p)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
    } else {
        None
    };
    if let Some(ref mut a) = acc {
        if let Ok(true) = ensure_wrapped_account(dir, a) {
            if let Ok(text) = serde_json::to_string(a) {
                if write_atomic(&p, text.as_bytes()).is_ok() {
                    stamp = file_stamp_opt(&p);
                }
            }
        }
        if let Some(tok) = a.session.get("access_token").and_then(|v| v.as_str()) {
            noticas_core::crypto::trust_session_token(tok);
        }
    }
    let mut cguard = hold(&runtime().account_cache);
    let map = cguard.get_or_insert_with(HashMap::new);
    if !map.contains_key(dir) && map.len() >= MAX_CACHED_STORES {
        if let Some(evict) = map.keys().next().cloned() {
            map.remove(&evict);
        }
    }
    map.insert(dir.to_path_buf(), (stamp, acc.clone()));
    acc
}

pub(crate) fn write_account(dir: &Path, acc: &AccountState) -> Result<(), String> {
    let _guard = hold_account_lock();
    let mut disk_acc = acc.clone();
    let _ = ensure_wrapped_account(dir, &mut disk_acc)?;
    if let Some(ref wrapped) = disk_acc.workspace_key_wrapped {
        let _ = crate::keystore::remember_wrapped_device_key(dir, &disk_acc.id, wrapped);
    }
    let text = serde_json::to_string(&disk_acc).map_err(|e| e.to_string())?;
    let p = dir.join("account.json");
    write_atomic(&p, text.as_bytes())?;
    let stamp = file_stamp_opt(&p);
    let mut cguard = hold(&runtime().account_cache);
    let map = cguard.get_or_insert_with(HashMap::new);
    map.insert(dir.to_path_buf(), (stamp, Some(disk_acc)));
    Ok(())
}

pub(crate) fn update_account<F>(
    dir: &Path,
    fallback: &mut AccountState,
    mutate: F,
) -> Result<(), String>
where
    F: FnOnce(&mut AccountState),
{
    let _guard = hold_account_lock();
    let p = dir.join("account.json");
    let mut latest: AccountState = fs::read_to_string(&p)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .ok_or_else(|| "Account is no longer signed in.".to_string())?;
    if latest.id != fallback.id {
        return Err("Active account changed.".to_string());
    }
    mutate(&mut latest);
    let _ = ensure_wrapped_account(dir, &mut latest)?;
    *fallback = latest.clone();
    let text = serde_json::to_string(&latest).map_err(|e| e.to_string())?;
    write_atomic(&p, text.as_bytes())?;
    let stamp = file_stamp_opt(&p);
    let mut cguard = hold(&runtime().account_cache);
    let map = cguard.get_or_insert_with(HashMap::new);
    map.insert(dir.to_path_buf(), (stamp, Some(latest)));
    Ok(())
}

pub(crate) fn workspace_key_of(acc: &AccountState) -> Result<Zeroizing<[u8; 32]>, String> {
    if let Some(ref wrapped) = acc.workspace_key_wrapped {
        {
            let guard = hold(&runtime().workspace_key_cache);
            if let Some((cached_id, cached_wrapped, cached_key)) = guard.as_ref() {
                if cached_id == &acc.id && cached_wrapped == wrapped {
                    return Ok(Zeroizing::new(**cached_key));
                }
            }
        }
        let key = crate::keystore::unwrap_workspace_key(&acc.id, wrapped)?;
        *hold(&runtime().workspace_key_cache) =
            Some((acc.id.clone(), wrapped.clone(), Zeroizing::new(*key)));
        return Ok(key);
    }
    let raw = from_base64url(&acc.workspace_key_b64)
        .map_err(|_| "Invalid workspace key.".to_string())?;
    let arr: [u8; 32] = raw
        .try_into()
        .map_err(|_| "Invalid workspace key length.".to_string())?;
    Ok(Zeroizing::new(arr))
}
