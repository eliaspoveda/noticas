use crate::files::write_private_file;
use serde_json::{Map, Value};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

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
        if !force_file && cfg!(target_os = "linux") {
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
            SecretBackend::Keyring => {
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
        }
    }

    pub fn set(&self, name: &str, value: &str) -> Result<(), String> {
        match self.backend {
            SecretBackend::File => {
                let mut map = self.read_file_map();
                map.insert(name.to_string(), Value::String(value.to_string()));
                self.write_file_map(&map)
            }
            SecretBackend::Keyring => {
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
            SecretBackend::Keyring => {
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
        }
    }
}
