use noticas_core::seeded::random_uuid;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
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
    if let Ok(xdg) = std::env::var("XDG_DATA_HOME") {
        if !xdg.is_empty() {
            return PathBuf::from(xdg).join("noticas-cli");
        }
    }
    let home = std::env::var("HOME").unwrap_or_else(|_| ".".to_string());
    PathBuf::from(home).join(".local/share/noticas-cli")
}

pub fn ensure_private_dir(path: &Path) -> Result<(), String> {
    fs::create_dir_all(path).map_err(|e| format!("Could not create folder {}: {e}", path.display()))?;
    let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o700));
    Ok(())
}

static NEXT_PRIVATE_TMP: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

pub fn write_private_bytes(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            ensure_private_dir(parent)?;
        }
    }
    let pid = std::process::id();
    let seq = NEXT_PRIVATE_TMP.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let tmp = PathBuf::from(format!("{}.{pid}.{seq}.tmp", path.display()));
    let mut f = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&tmp)
        .map_err(|e| format!("Could not write {}: {e}", path.display()))?;
    if let Err(e) = f.write_all(bytes).and_then(|()| f.sync_all()) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("Could not write {}: {e}", path.display()));
    }
    drop(f);
    let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("Could not save {}: {e}", path.display())
    })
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

fn pid_is_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    // SAFETY: kill(pid, 0) checks process existence without sending a signal.
    let rc = unsafe { libc::kill(pid as libc::pid_t, 0) };
    if rc == 0 {
        return true;
    }
    let err = std::io::Error::last_os_error().raw_os_error().unwrap_or(0);
    err == libc::EPERM
}

pub struct FolderLock {
    path: PathBuf,
}

impl FolderLock {
    pub fn acquire(folder: &Path, patience_ms: u64) -> Result<Self, String> {
        ensure_private_dir(folder)?;
        let path = folder.join("lock");
        let start = Instant::now();
        let pid_str = std::process::id().to_string();
        loop {
            match OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(&path)
            {
                Ok(mut f) => {
                    let _ = f.write_all(pid_str.as_bytes());
                    return Ok(Self { path });
                }
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                    let content = fs::read_to_string(&path).unwrap_or_default();
                    let owner = content.trim().parse::<u32>().unwrap_or(0);
                    let elapsed = start.elapsed().as_millis() as u64;
                    if (owner > 0 && !pid_is_alive(owner)) || (owner == 0 && elapsed > 2000) {
                        let _ = fs::remove_file(&path);
                        continue;
                    }
                    if elapsed >= patience_ms {
                        return Err(
                            "Another Noticas command is still running. Try again when it has finished."
                                .to_string(),
                        );
                    }
                    thread::sleep(Duration::from_millis(100));
                }
                Err(e) => return Err(format!("Could not lock folder: {e}")),
            }
        }
    }
}

impl Drop for FolderLock {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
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

pub fn read_scope_config(folder: &Path) -> ScopeConfig {
    let path = folder.join("scope.json");
    let Ok(text) = fs::read_to_string(&path) else {
        return ScopeConfig::default();
    };
    serde_json::from_str(&text).unwrap_or_default()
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
    let name = match suffix {
        Some(suf) => format!("{stamp}-{suf}.json"),
        None => format!("{stamp}.json"),
    };
    let path = dir.join(name);
    write_private_file(&path, content)?;

    if let Ok(entries) = fs::read_dir(&dir) {
        let mut names: Vec<String> = entries
            .flatten()
            .filter_map(|e| {
                let s = e.file_name().to_string_lossy().into_owned();
                if s.ends_with(".json") { Some(s) } else { None }
            })
            .collect();
        names.sort();
        if names.len() > BACKUPS_KEPT {
            for old in &names[..names.len() - BACKUPS_KEPT] {
                let _ = fs::remove_file(dir.join(old));
            }
        }
    }
    Ok(path)
}
