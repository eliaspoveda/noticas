use crate::files::write_private_file;
use serde_json::{Map, Value};
use std::fs;
#[cfg(target_os = "linux")]
use std::io::Write;
use std::path::{Path, PathBuf};
#[cfg(target_os = "linux")]
use std::process::{Command, Stdio};

#[cfg(any(target_os = "windows", test))]
const WIN_CHUNK_PREFIX: &[u8] = b"\x00noticas-chunks:";
#[cfg(any(target_os = "windows", test))]
const WIN_CHUNK_SIZE: usize = 2000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SecretBackend {
    Keyring,
    File,
}

impl SecretBackend {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Keyring => "keyring",
            Self::File => "file",
        }
    }

    pub fn from_str(s: &str) -> Self {
        if s == "keyring" {
            Self::Keyring
        } else {
            Self::File
        }
    }

    pub fn keyring_label() -> &'static str {
        #[cfg(target_os = "macos")]
        {
            "the macOS Keychain"
        }
        #[cfg(target_os = "windows")]
        {
            "Windows Credential Manager"
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            "the desktop keyring"
        }
    }
}

pub struct SecretStore {
    folder: PathBuf,
    backend: SecretBackend,
}

impl SecretStore {
    pub fn new(folder: &Path, backend: SecretBackend) -> Self {
        Self {
            folder: folder.to_path_buf(),
            backend,
        }
    }

    pub fn backend(&self) -> SecretBackend {
        self.backend
    }

    pub fn choose(folder: &Path) -> Self {
        let force_file = std::env::var("NOTICAS_SECRETS").ok().as_deref() == Some("file");
        let supports_keyring = cfg!(any(
            target_os = "linux",
            target_os = "macos",
            target_os = "windows"
        ));
        if !force_file && supports_keyring {
            let kr = Self::new(folder, SecretBackend::Keyring);
            if kr.set("check", "ok").is_ok()
                && kr.get("check").ok().flatten().as_deref() == Some("ok")
            {
                let _ = kr.remove("check");
                return kr;
            }
            let _ = kr.remove("check");
        }
        Self::new(folder, SecretBackend::File)
    }

    fn file_path(&self) -> PathBuf {
        self.folder.join("secrets.json")
    }

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    fn entry_user(&self, name: &str) -> String {
        format!("{}::{name}", self.folder.to_string_lossy())
    }

    pub fn file_stamp(&self) -> Option<(std::time::SystemTime, u64)> {
        match self.backend {
            SecretBackend::File => {
                let meta = fs::metadata(self.file_path()).ok()?;
                Some((meta.modified().ok()?, meta.len()))
            }
            SecretBackend::Keyring => None,
        }
    }

    fn read_file_map(&self) -> Map<String, Value> {
        let Ok(text) = fs::read_to_string(self.file_path()) else {
            return Map::new();
        };
        serde_json::from_str(&text).unwrap_or_default()
    }

    fn write_file_map(&self, map: &Map<String, Value>) -> Result<(), String> {
        let text = serde_json::to_string(map).map_err(|e| e.to_string())?;
        write_private_file(&self.file_path(), &text)
    }

    pub fn get(&self, name: &str) -> Result<Option<String>, String> {
        match self.backend {
            SecretBackend::File => Ok(self
                .read_file_map()
                .get(name)
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())),
            SecretBackend::Keyring => self.keyring_get(name),
        }
    }

    pub fn set(&self, name: &str, value: &str) -> Result<(), String> {
        match self.backend {
            SecretBackend::File => {
                let mut map = self.read_file_map();
                map.insert(name.to_string(), Value::String(value.to_string()));
                self.write_file_map(&map)
            }
            SecretBackend::Keyring => self.keyring_set(name, value),
        }
    }

    pub fn remove(&self, name: &str) -> Result<(), String> {
        match self.backend {
            SecretBackend::File => {
                let mut map = self.read_file_map();
                if map.remove(name).is_some() {
                    self.write_file_map(&map)?;
                }
                Ok(())
            }
            SecretBackend::Keyring => self.keyring_remove(name),
        }
    }

    #[cfg(target_os = "linux")]
    fn keyring_get(&self, name: &str) -> Result<Option<String>, String> {
        let folder_str = self.folder.to_string_lossy();
        let out = Command::new("secret-tool")
            .args([
                "lookup",
                "application",
                "noticas-cli",
                "folder",
                &folder_str,
                "name",
                name,
            ])
            .output()
            .map_err(|e| format!("The keyring could not be read: {e}"))?;
        if out.status.success() {
            Ok(Some(String::from_utf8_lossy(&out.stdout).into_owned()))
        } else {
            let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
            if stderr.is_empty() {
                Ok(None)
            } else {
                Err(format!("The keyring could not be read: {stderr}"))
            }
        }
    }

    #[cfg(target_os = "linux")]
    fn keyring_set(&self, name: &str, value: &str) -> Result<(), String> {
        let folder_str = self.folder.to_string_lossy();
        let mut child = Command::new("secret-tool")
            .args([
                "store",
                "--label",
                &format!("Noticas CLI ({name})"),
                "application",
                "noticas-cli",
                "folder",
                &folder_str,
                "name",
                name,
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("The keyring could not be written: {e}"))?;
        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(value.as_bytes());
        }
        let out = child
            .wait_with_output()
            .map_err(|e| format!("The keyring could not be written: {e}"))?;
        if out.status.success() {
            Ok(())
        } else {
            Err(format!(
                "The keyring could not be written: {}",
                String::from_utf8_lossy(&out.stderr).trim()
            ))
        }
    }

    #[cfg(target_os = "linux")]
    fn keyring_remove(&self, name: &str) -> Result<(), String> {
        let folder_str = self.folder.to_string_lossy();
        let _ = Command::new("secret-tool")
            .args([
                "clear",
                "application",
                "noticas-cli",
                "folder",
                &folder_str,
                "name",
                name,
            ])
            .output();
        Ok(())
    }

    #[cfg(target_os = "macos")]
    fn keyring_entry(&self, name: &str) -> Result<keyring::Entry, String> {
        keyring::Entry::new("noticas-cli", &self.entry_user(name))
            .map_err(|e| format!("The macOS Keychain could not be opened: {e}"))
    }

    #[cfg(target_os = "macos")]
    fn keyring_get(&self, name: &str) -> Result<Option<String>, String> {
        let entry = self.keyring_entry(name)?;
        match entry.get_secret() {
            Ok(bytes) => String::from_utf8(bytes)
                .map(Some)
                .map_err(|e| format!("The macOS Keychain returned invalid UTF-8: {e}")),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(format!("The macOS Keychain could not be read: {e}")),
        }
    }

    #[cfg(target_os = "macos")]
    fn keyring_set(&self, name: &str, value: &str) -> Result<(), String> {
        let entry = self.keyring_entry(name)?;
        entry
            .set_secret(value.as_bytes())
            .map_err(|e| format!("The macOS Keychain could not be written: {e}"))
    }

    #[cfg(target_os = "macos")]
    fn keyring_remove(&self, name: &str) -> Result<(), String> {
        let entry = self.keyring_entry(name)?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(format!("The macOS Keychain could not be cleared: {e}")),
        }
    }

    #[cfg(target_os = "windows")]
    fn keyring_entry(&self, key: &str) -> Result<keyring::Entry, String> {
        keyring::Entry::new("noticas-cli", &self.entry_user(key))
            .map_err(|e| format!("Windows Credential Manager could not be opened: {e}"))
    }

    #[cfg(target_os = "windows")]
    fn win_get_raw(&self, key: &str) -> Result<Option<Vec<u8>>, String> {
        let entry = self.keyring_entry(key)?;
        match entry.get_secret() {
            Ok(bytes) => Ok(Some(bytes)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(format!(
                "Windows Credential Manager could not be read: {e}"
            )),
        }
    }

    #[cfg(target_os = "windows")]
    fn win_set_raw(&self, key: &str, bytes: &[u8]) -> Result<(), String> {
        let entry = self.keyring_entry(key)?;
        entry.set_secret(bytes).map_err(|e| {
            format!("Windows Credential Manager could not be written: {e}")
        })
    }

    #[cfg(target_os = "windows")]
    fn win_delete_raw(&self, key: &str) {
        if let Ok(entry) = self.keyring_entry(key) {
            let _ = entry.delete_credential();
        }
    }

    #[cfg(target_os = "windows")]
    fn keyring_get(&self, name: &str) -> Result<Option<String>, String> {
        let Some(raw) = self.win_get_raw(name)? else {
            return Ok(None);
        };
        if let Some(count) = parse_chunk_header(&raw) {
            let mut full = Vec::with_capacity(count * WIN_CHUNK_SIZE);
            for i in 0..count {
                let chunk_key = format!("{name}#{i}");
                let Some(part) = self.win_get_raw(&chunk_key)? else {
                    return Ok(None);
                };
                full.extend_from_slice(&part);
            }
            String::from_utf8(full)
                .map(Some)
                .map_err(|e| format!("Windows Credential Manager returned invalid UTF-8: {e}"))
        } else {
            String::from_utf8(raw)
                .map(Some)
                .map_err(|e| format!("Windows Credential Manager returned invalid UTF-8: {e}"))
        }
    }

    #[cfg(target_os = "windows")]
    fn keyring_set(&self, name: &str, value: &str) -> Result<(), String> {
        let prev_chunks = self
            .win_get_raw(name)
            .ok()
            .flatten()
            .and_then(|raw| parse_chunk_header(&raw))
            .unwrap_or(0);
        let bytes = value.as_bytes();
        let new_chunks = split_chunks(bytes);
        match new_chunks {
            None => {
                self.win_set_raw(name, bytes)?;
                for i in 0..prev_chunks {
                    self.win_delete_raw(&format!("{name}#{i}"));
                }
            }
            Some((header, parts)) => {
                for (i, part) in parts.iter().enumerate() {
                    self.win_set_raw(&format!("{name}#{i}"), part)?;
                }
                self.win_set_raw(name, &header)?;
                for i in parts.len()..prev_chunks {
                    self.win_delete_raw(&format!("{name}#{i}"));
                }
            }
        }
        Ok(())
    }

    #[cfg(target_os = "windows")]
    fn keyring_remove(&self, name: &str) -> Result<(), String> {
        if let Ok(Some(raw)) = self.win_get_raw(name) {
            if let Some(count) = parse_chunk_header(&raw) {
                for i in 0..count {
                    self.win_delete_raw(&format!("{name}#{i}"));
                }
            }
        }
        self.win_delete_raw(name);
        Ok(())
    }

    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
    fn keyring_get(&self, _name: &str) -> Result<Option<String>, String> {
        Err("No keyring is available on this system.".to_string())
    }

    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
    fn keyring_set(&self, _name: &str, _value: &str) -> Result<(), String> {
        Err("No keyring is available on this system.".to_string())
    }

    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
    fn keyring_remove(&self, _name: &str) -> Result<(), String> {
        Ok(())
    }
}

#[cfg(any(target_os = "windows", test))]
fn parse_chunk_header(raw: &[u8]) -> Option<usize> {
    let rest = raw.strip_prefix(WIN_CHUNK_PREFIX)?;
    std::str::from_utf8(rest).ok()?.parse::<usize>().ok()
}

#[cfg(any(target_os = "windows", test))]
fn split_chunks(bytes: &[u8]) -> Option<(Vec<u8>, Vec<&[u8]>)> {
    if bytes.len() <= WIN_CHUNK_SIZE && !bytes.starts_with(WIN_CHUNK_PREFIX) {
        return None;
    }
    let parts: Vec<&[u8]> = bytes.chunks(WIN_CHUNK_SIZE).collect();
    let mut header = Vec::with_capacity(WIN_CHUNK_PREFIX.len() + 8);
    header.extend_from_slice(WIN_CHUNK_PREFIX);
    header.extend_from_slice(parts.len().to_string().as_bytes());
    Some((header, parts))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_chunking_round_trips_large_secrets() {
        assert!(split_chunks(b"short-key").is_none());

        let big = "a".repeat(WIN_CHUNK_SIZE * 2 + 123);
        let (header, parts) = split_chunks(big.as_bytes()).expect("large value must chunk");
        assert_eq!(parse_chunk_header(&header), Some(3));
        assert_eq!(parts.len(), 3);
        assert!(parts.iter().all(|p| p.len() <= WIN_CHUNK_SIZE));
        let joined: Vec<u8> = parts.into_iter().flatten().copied().collect();
        assert_eq!(joined, big.as_bytes());
    }

    #[test]
    fn windows_chunking_escapes_magic_prefix() {
        let tricky = b"\x00noticas-chunks:99";
        let (header, parts) = split_chunks(tricky).expect("prefix collision must chunk");
        assert_eq!(parse_chunk_header(&header), Some(1));
        assert_eq!(parts, vec![tricky.as_slice()]);
    }
}
