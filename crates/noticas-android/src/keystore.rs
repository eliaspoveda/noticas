// Android Keystore key wrapping and per-account trusted device key storage.
// Mirrors Web's IndexedDB wrapped device key (`rememberDeviceKey` / `trustedDeviceKey` / `removeDeviceKey`
// in `packages/core/src/auth-core.js`):
// - `account.json` stores `workspace_key_wrapped` ("ks1.<b64url>") instead of plaintext `workspace_key_b64`.
// - A per-account Keystore-wrapped device key (`device-key-<account_id>.key`) is retained across sign-out
//   and cleared only when the account is deleted, so password reset on a trusted device can recover notes.
use crate::jni_abi::{jni_keystore_unwrap, jni_keystore_wrap};
use crate::store::write_atomic;
use noticas_core::crypto::{base64url, from_base64url, is_uuid_lower};
use std::fs;
use std::path::{Path, PathBuf};
use zeroize::Zeroizing;

const ENVELOPE_PREFIX: &str = "ks1.";

fn aad_for(account_id: &str) -> String {
    format!("noticas.keystore.v1:{account_id}")
}

pub(crate) fn device_key_path(dir: &Path, account_id: &str) -> Option<PathBuf> {
    if !is_uuid_lower(account_id) {
        return None;
    }
    Some(dir.join(format!("device-key-{account_id}.key")))
}

#[cfg(test)]
fn test_keystore_key() -> &'static [u8; 32] {
    use std::sync::OnceLock;
    static KEY: OnceLock<[u8; 32]> = OnceLock::new();
    KEY.get_or_init(|| *noticas_core::crypto::new_workspace_key())
}

pub(crate) fn wrap_workspace_key(account_id: &str, key: &[u8; 32]) -> Result<String, String> {
    let aad = aad_for(account_id);
    if let Some(wrapped) = jni_keystore_wrap(key, aad.as_bytes()) {
        return Ok(format!("{ENVELOPE_PREFIX}{}", base64url(&wrapped)));
    }
    #[cfg(test)]
    {
        let sealed = noticas_core::crypto::seal_workspace_key(key, test_keystore_key(), &aad)
            .map_err(|e| e.to_string())?;
        Ok(format!("{ENVELOPE_PREFIX}{}", base64url(sealed.as_bytes())))
    }
    #[cfg(not(test))]
    {
        Err("Android Keystore is unavailable.".to_string())
    }
}

pub(crate) fn unwrap_workspace_key(account_id: &str, envelope: &str) -> Result<Zeroizing<[u8; 32]>, String> {
    let payload = envelope
        .trim()
        .strip_prefix(ENVELOPE_PREFIX)
        .ok_or_else(|| "Invalid wrapped workspace key.".to_string())?;
    let wrapped = from_base64url(payload).map_err(|_| "Invalid wrapped workspace key.".to_string())?;
    let aad = aad_for(account_id);
    if let Some(plain) = jni_keystore_unwrap(&wrapped, aad.as_bytes()).map(Zeroizing::new) {
        let mut arr = Zeroizing::new([0u8; 32]);
        if plain.len() != 32 {
            return Err("Invalid workspace key length.".to_string());
        }
        arr.copy_from_slice(&plain);
        return Ok(arr);
    }
    #[cfg(test)]
    {
        let sealed = std::str::from_utf8(&wrapped).map_err(|_| "Invalid wrapped workspace key.".to_string())?;
        noticas_core::crypto::open_workspace_key(sealed, test_keystore_key(), &aad)
            .map_err(|_| "Could not unwrap workspace key.".to_string())
    }
    #[cfg(not(test))]
    {
        Err("Could not unwrap workspace key.".to_string())
    }
}

/// Persists a Keystore-wrapped device key for `account_id` that survives sign-out.
pub(crate) fn remember_device_key(dir: &Path, account_id: &str, key: &[u8; 32]) -> Result<String, String> {
    let wrapped = wrap_workspace_key(account_id, key)?;
    if let Some(path) = device_key_path(dir, account_id) {
        write_atomic(&path, wrapped.as_bytes())?;
    }
    Ok(wrapped)
}

/// Persists an already-wrapped Keystore envelope for `account_id` without re-wrapping.
pub(crate) fn remember_wrapped_device_key(dir: &Path, account_id: &str, wrapped: &str) -> Result<(), String> {
    if let Some(path) = device_key_path(dir, account_id) {
        write_atomic(&path, wrapped.as_bytes())?;
    }
    Ok(())
}

/// Outcome of reading the per-account trusted device key, distinguishing a missing file
/// from a transient read/Keystore unwrap failure.
pub(crate) enum TrustedKeyLookup {
    Found(Zeroizing<[u8; 32]>),
    Missing,
    Failed,
}

pub(crate) fn lookup_trusted_device_key(dir: &Path, account_id: &str) -> TrustedKeyLookup {
    let Some(path) = device_key_path(dir, account_id) else {
        return TrustedKeyLookup::Missing;
    };
    let text = match fs::read_to_string(&path) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return TrustedKeyLookup::Missing,
        Err(_) => return TrustedKeyLookup::Failed,
    };
    match unwrap_workspace_key(account_id, &text) {
        Ok(key) => TrustedKeyLookup::Found(key),
        Err(_) => TrustedKeyLookup::Failed,
    }
}

/// Reads and unwraps the per-account trusted device key, if this device holds one.
pub(crate) fn read_trusted_device_key(dir: &Path, account_id: &str) -> Option<Zeroizing<[u8; 32]>> {
    match lookup_trusted_device_key(dir, account_id) {
        TrustedKeyLookup::Found(key) => Some(key),
        TrustedKeyLookup::Missing | TrustedKeyLookup::Failed => None,
    }
}

/// Removes the per-account trusted device key (called only on account deletion).
pub(crate) fn remove_device_key(dir: &Path, account_id: &str) {
    if let Some(path) = device_key_path(dir, account_id) {
        let _ = fs::remove_file(path);
    }
}
