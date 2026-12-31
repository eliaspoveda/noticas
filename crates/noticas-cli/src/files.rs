use noticas_core::seeded::random_uuid;
use noticas_remote::{write_atomic_opts, write_atomic_private_bytes, AtomicWriteOptions};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs::{self, OpenOptions, TryLockError};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::thread;
use std::time::{Duration, Instant};

pub const BACKUPS_KEPT: usize = 20;

pub fn home_folder() -> PathBuf {
    if let Ok(h) = std::env::var("NOTICAS_HOME") {
        if !h.is_empty() {
            return PathBuf::from(h);
        }
    }
    #[cfg(target_os = "windows")]
    {
        for var in ["LOCALAPPDATA", "APPDATA", "USERPROFILE"] {
            if let Ok(dir) = std::env::var(var) {
                if !dir.is_empty() {
                    return PathBuf::from(dir).join("noticas-cli");
                }
            }
        }
        return PathBuf::from(".").join("noticas-cli");
    }
    #[cfg(target_os = "macos")]
    {
        if let Ok(xdg) = std::env::var("XDG_DATA_HOME") {
            if !xdg.is_empty() {
                return PathBuf::from(xdg).join("noticas-cli");
            }
        }
        let home = std::env::var("HOME").unwrap_or_else(|_| ".".to_string());
        return PathBuf::from(home).join("Library/Application Support/noticas-cli");
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        if let Ok(xdg) = std::env::var("XDG_DATA_HOME") {
            if !xdg.is_empty() {
                return PathBuf::from(xdg).join("noticas-cli");
            }
        }
        let home = std::env::var("HOME").unwrap_or_else(|_| ".".to_string());
        PathBuf::from(home).join(".local/share/noticas-cli")
    }
}

pub fn ensure_private_dir(path: &Path) -> Result<(), String> {
    noticas_remote::ensure_private_dir(path)
}

pub fn write_private_bytes(path: &Path, bytes: &[u8]) -> Result<(), String> {
    write_atomic_private_bytes(path, bytes)
        .map_err(|e| format!("Could not save {}: {e}", path.display()))
}

pub fn write_output_bytes(path: &Path, bytes: &[u8]) -> Result<(), String> {
    write_atomic_opts(
        path,
        bytes,
        AtomicWriteOptions {
            fsync: true,
            mode: Some(0o600),
            private_parent_dir: false,
        },
    )
    .map_err(|e| format!("Could not save {}: {e}", path.display()))
}

pub fn write_private_file(path: &Path, text: &str) -> Result<(), String> {
    write_private_bytes(path, text.as_bytes())
}

pub fn encode_key_component(key: &str) -> String {
    let mut out = String::with_capacity(key.len());
    for b in key.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

pub struct FolderLock {
    _file: fs::File,
}

impl FolderLock {
    pub fn acquire(folder: &Path, patience_ms: u64) -> Result<Self, String> {
        ensure_private_dir(folder)?;
        let path = folder.join("lock");
        let mut opts = OpenOptions::new();
        opts.read(true).write(true).create(true).truncate(false);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut file = opts
            .open(&path)
            .map_err(|e| format!("Could not lock folder: {e}"))?;
        let start = Instant::now();
        loop {
            match file.try_lock() {
                Ok(()) => {
                    let _ = file.set_len(0);
                    let _ = file.write_all(std::process::id().to_string().as_bytes());
                    return Ok(Self { _file: file });
                }
                Err(TryLockError::WouldBlock) => {
                    if start.elapsed().as_millis() as u64 >= patience_ms {
                        return Err(
                            "Another Noticas command is still running. Try again when it has finished."
                                .to_string(),
                        );
                    }
                    thread::sleep(Duration::from_millis(50));
                }
                Err(TryLockError::Error(err)) => {
                    return Err(format!("Could not lock folder: {err}"));
                }
            }
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ScopeConfig {
    pub categories: Option<Vec<String>>,
    #[serde(rename = "sharedLists", default, skip_serializing_if = "is_false")]
    pub shared_lists: bool,
}

fn is_false(b: &bool) -> bool {
    !*b
}

pub fn read_scope_config(folder: &Path) -> Result<ScopeConfig, String> {
    let path = folder.join("scope.json");
    let text = match fs::read_to_string(&path) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(ScopeConfig::default()),
        Err(e) => return Err(format!("Could not read {}: {e}", path.display())),
    };
    serde_json::from_str(&text)
        .map_err(|e| format!("Could not read {}: {e}. Fix it or run `noticas scope set <category>...` to replace it.", path.display()))
}

pub fn write_scope_config(folder: &Path, cfg: &ScopeConfig) -> Result<(), String> {
    let path = folder.join("scope.json");
    if cfg.categories.is_none() && !cfg.shared_lists {
        let _ = fs::remove_file(&path);
        return Ok(());
    }
    let json = serde_json::to_string(cfg).map_err(|e| e.to_string())?;
    write_private_file(&path, &json)
}

pub fn read_workspace_kv(folder: &Path, key: &str) -> Option<String> {
    let path = folder.join("workspace").join(encode_key_component(key));
    fs::read_to_string(path).ok()
}

pub fn write_workspace_kv(folder: &Path, key: &str, value: &str) -> Result<(), String> {
    let path = folder.join("workspace").join(encode_key_component(key));
    write_private_file(&path, value)
}

pub fn remove_workspace_kv_prefix(folder: &Path, prefix: &str) {
    let dir = folder.join("workspace");
    let enc_prefix = encode_key_component(prefix);
    if let Ok(entries) = fs::read_dir(&dir) {
        for e in entries.flatten() {
            if e.file_name().to_string_lossy().starts_with(&enc_prefix) {
                let _ = fs::remove_file(e.path());
            }
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecordEnvelope {
    pub stamp: String,
    pub record: Value,
}

pub struct FileRecordStore {
    dir: PathBuf,
}

impl FileRecordStore {
    pub fn new(folder: &Path) -> Self {
        Self {
            dir: folder.join("lists"),
        }
    }

    fn path_of(&self, id: &str) -> PathBuf {
        self.dir.join(format!("{}.json", encode_key_component(id)))
    }

    pub fn get(&self, id: &str) -> Option<RecordEnvelope> {
        let text = fs::read_to_string(self.path_of(id)).ok()?;
        serde_json::from_str(&text).ok()
    }

    pub fn put(&self, id: &str, record: Value, expected_stamp: Option<&str>) -> Result<Option<String>, String> {
        let current = self.get(id);
        let current_stamp = current.as_ref().map(|e| e.stamp.as_str());
        if current_stamp != expected_stamp {
            return Ok(None);
        }
        let next_stamp = random_uuid();
        let env = RecordEnvelope {
            stamp: next_stamp.clone(),
            record,
        };
        let text = serde_json::to_string(&env).map_err(|e| e.to_string())?;
        write_private_file(&self.path_of(id), &text)?;
        Ok(Some(next_stamp))
    }

    pub fn remove(&self, id: &str) {
        let _ = fs::remove_file(self.path_of(id));
    }
}

pub fn save_rolling_backup(folder: &Path, suffix: Option<&str>, content: &str, now_ms: i64) -> Result<PathBuf, String> {
    let dir = folder.join("backups");
    ensure_private_dir(&dir)?;
    let (y, m, d, h, min, s) = noticas_core::reminders::epoch_ms_to_ymd_hm(now_ms);
    let ms = now_ms.rem_euclid(1000);
    let stamp = format!("{y:04}-{m:02}-{d:02}T{h:02}-{min:02}-{s:02}-{ms:03}Z");
    let stem = match suffix {
        Some(suf) => format!("{stamp}-{suf}"),
        None => stamp,
    };
    let mut path = dir.join(format!("{stem}.json"));
    let mut n = 2usize;
    while path.exists() {
        path = dir.join(format!("{stem}-{n}.json"));
        n += 1;
    }
    write_private_file(&path, content)?;

    // Only prune routine pre-change backups; suffixed rescue copies (e.g. -not-uploaded,
    // -before-cloud-rollback) must stay until the user removes them.
    if suffix.is_none() {
        if let Ok(entries) = fs::read_dir(&dir) {
            let mut names: Vec<String> = entries
                .flatten()
                .filter_map(|e| {
                    let s = e.file_name().to_string_lossy().into_owned();
                    if is_routine_backup_name(&s) { Some(s) } else { None }
                })
                .collect();
            names.sort();
            if names.len() > BACKUPS_KEPT {
                for old in &names[..names.len() - BACKUPS_KEPT] {
                    let _ = fs::remove_file(dir.join(old));
                }
            }
        }
    }
    Ok(path)
}

fn is_routine_backup_name(name: &str) -> bool {
    let Some(stem) = name.strip_suffix(".json") else {
        return false;
    };
    // Routine backups are `YYYY-MM-DDTHH-MM-SS-mmmZ` (24 chars), optionally followed by `-<n>`.
    if stem.len() < 24 || stem.as_bytes()[23] != b'Z' {
        return false;
    }
    match &stem[24..] {
        "" => true,
        rest => rest
            .strip_prefix('-')
            .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn save_rolling_backup_disambiguates_same_timestamp_collisions() {
        let tmp = std::env::temp_dir().join(format!("noticas-backup-collide-{}", random_uuid()));
        let p1 = save_rolling_backup(&tmp, Some("not-uploaded"), "{\"a\":1}", 1_700_000_000_123).unwrap();
        let p2 = save_rolling_backup(&tmp, Some("not-uploaded"), "{\"a\":2}", 1_700_000_000_123).unwrap();
        let p3 = save_rolling_backup(&tmp, Some("not-uploaded"), "{\"a\":3}", 1_700_000_000_123).unwrap();
        assert_ne!(p1, p2);
        assert_ne!(p2, p3);
        assert_eq!(fs::read_to_string(&p1).unwrap(), "{\"a\":1}");
        assert_eq!(fs::read_to_string(&p2).unwrap(), "{\"a\":2}");
        assert_eq!(fs::read_to_string(&p3).unwrap(), "{\"a\":3}");
        assert!(p2.file_name().unwrap().to_string_lossy().ends_with("-not-uploaded-2.json"));
        assert!(p3.file_name().unwrap().to_string_lossy().ends_with("-not-uploaded-3.json"));
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn routine_backups_do_not_evict_rescue_copies() {
        let tmp = std::env::temp_dir().join(format!("noticas-backup-rescue-{}", random_uuid()));
        let rescue = save_rolling_backup(&tmp, Some("not-uploaded"), "{\"rescue\":true}", 1_700_000_000_000).unwrap();
        for i in 1..=(BACKUPS_KEPT + 5) {
            save_rolling_backup(&tmp, None, "{}", 1_700_000_000_000 + (i as i64) * 1000).unwrap();
        }
        assert!(rescue.exists(), "rescue copy must survive routine backup pruning");
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn read_scope_config_rejects_corrupt_file() {
        let tmp = std::env::temp_dir().join(format!("noticas-scope-corrupt-{}", random_uuid()));
        ensure_private_dir(&tmp).unwrap();
        // Missing file -> unrestricted default
        let default_cfg = read_scope_config(&tmp).unwrap();
        assert!(default_cfg.categories.is_none());
        assert!(!default_cfg.shared_lists);
        // Truncated/corrupt file -> error
        fs::write(tmp.join("scope.json"), "{\"categories\": [\"abc\"").unwrap();
        assert!(read_scope_config(&tmp).is_err());
        let _ = fs::remove_dir_all(&tmp);
    }
}
