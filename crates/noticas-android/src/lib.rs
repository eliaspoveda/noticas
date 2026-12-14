mod http;
mod jni_abi;
mod conflict;
mod recovery;
mod sharing;
mod images;

use crate::http::{HttpError, SupabaseClient};
use crate::jni_abi::{
    make_jbytes, make_jstring, read_jbytes, read_jstring, JBoolean, JByteArray, JClass, JInt,
    JLong, JString, JniEnv,
};
use noticas_core::backup::{
    backup_images, create_backup_file_with_shared, own_workspace, parse_backup_with_shared, read_backup_file, restored_workspace,
    shared_lists_for_backup, with_backup_shared_lists,
};
use noticas_core::crypto::{
    base64url, decrypt_image, decrypt_workspace_snapshot, derive_account_keys, encrypt_image,
    encrypt_workspace, from_base64url, import_recovery_code, is_uuid_lower, new_account_key_pair,
    new_recovery_code, new_signing_key_pair, new_workspace_key, normalize_account_email,
    open_workspace_key, reminder_entry_id, seal_reminder, seal_workspace_key, trust_saved_session,
    trusted_stamp,
};
use noticas_core::model::{
    assert_workspace_limits, initial_state, is_notes_list, is_shared_category, normalize_workspace,
    search_tasks, split_board, stamp_version, transition, validate_state, List, Workspace,
};
use noticas_core::reminders::{
    date_from_day, day_number, epoch_ms_to_ymd_hm, now_unix_ms, reminder_moment_ms,
};
use noticas_core::seeded::{is_starter_image, random_uuid, ImageRef, STARTER_IMAGE_BYTES};
use noticas_core::workspace_merge::{merge_workspace, MergeChoice, MergeOutcome};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use zeroize::Zeroizing;

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ThemePrefs {
    mode: String,
    light: String,
    dark: String,
}

impl Default for ThemePrefs {
    fn default() -> Self {
        Self {
            mode: "auto".to_string(),
            light: "catppuccin-latte".to_string(),
            dark: "tokyo-night".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct AccountState {
    pub(crate) id: String,
    pub(crate) email: String,
    pub(crate) workspace_key_b64: String,
    pub(crate) session: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct SyncBase {
    pub(crate) revision: String,
    pub(crate) workspace: Workspace,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct LocalStore {
    pub(crate) workspace: Workspace,
    pub(crate) revision: Option<String>,
    pub(crate) generation: u64,
    pub(crate) pending: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) base: Option<SyncBase>,
    #[serde(default)]
    pub(crate) shared_lists: HashMap<String, Value>,
    #[serde(default)]
    pub(crate) shared_categories: HashMap<String, Value>,
    /// Which save of this device's copy this is, counted from the app's start: a board from an older one is never
    /// shown over a newer one.
    #[serde(skip)]
    pub(crate) stamp: std::cell::Cell<u64>,
}

fn dir_path(storage_dir: &str) -> PathBuf {
    PathBuf::from(storage_dir)
}

static ACCOUNT_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
static NEXT_ATOMIC_TMP: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

fn hold_account_lock() -> std::sync::MutexGuard<'static, ()> {
    ACCOUNT_LOCK.lock().unwrap_or_else(|e| e.into_inner())
}

pub(crate) fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write;
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
    }
    let seq = NEXT_ATOMIC_TMP.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let tmp = PathBuf::from(format!("{}.{}.{seq}.tmp", path.display(), std::process::id()));
    let write_res = (|| -> Result<(), std::io::Error> {
        let mut f = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        Ok(())
    })();
    if let Err(e) = write_res {
        let _ = fs::remove_file(&tmp);
        return Err(e.to_string());
    }
    if let Err(e) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(e.to_string());
    }
    if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
        if let Ok(d) = fs::File::open(parent) {
            let _ = d.sync_all();
        }
    }
    Ok(())
}

fn read_theme(dir: &Path) -> ThemePrefs {
    fs::read_to_string(dir.join("theme.json"))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn write_theme(dir: &Path, theme: &ThemePrefs) -> Result<(), String> {
    let text = serde_json::to_string(theme).map_err(|e| e.to_string())?;
    write_atomic(&dir.join("theme.json"), text.as_bytes())
}

fn read_account(dir: &Path) -> Option<AccountState> {
    let _guard = hold_account_lock();
    fs::read_to_string(dir.join("account.json"))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
}

fn write_account(dir: &Path, acc: &AccountState) -> Result<(), String> {
    let _guard = hold_account_lock();
    let text = serde_json::to_string(acc).map_err(|e| e.to_string())?;
    write_atomic(&dir.join("account.json"), text.as_bytes())
}

fn update_account<F>(dir: &Path, fallback: &mut AccountState, mutate: F) -> Result<(), String>
where
    F: FnOnce(&mut AccountState),
{
    let _guard = hold_account_lock();
    let mut latest = fs::read_to_string(dir.join("account.json"))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_else(|| fallback.clone());
    mutate(&mut latest);
    *fallback = latest.clone();
    let text = serde_json::to_string(&latest).map_err(|e| e.to_string())?;
    write_atomic(&dir.join("account.json"), text.as_bytes())
}

// Why this device's saved copy can't be opened, while it can't: it is then left as it is (sync.js readOnly), never
// written over, uploaded or replaced by a fresh workspace.
static LOCAL_UNREADABLE: std::sync::Mutex<Option<&'static str>> = std::sync::Mutex::new(None);
const SAVED_UNREADABLE: &str = "Saved data could not be read. Your workspace has been left on this device.";
const SAVED_BY_NEWER: &str =
    "This workspace was saved by a newer version of Noticas. Update Noticas on this device to open it. Your workspace has been left on this device.";

fn set_local_unreadable(why: Option<&'static str>) {
    if let Ok(mut v) = LOCAL_UNREADABLE.lock() {
        *v = why;
    }
}

pub(crate) fn local_unreadable() -> Option<&'static str> {
    LOCAL_UNREADABLE.lock().ok().and_then(|v| *v)
}

// What stopped the last sync, shown as a lasting notice until a sync goes through (app.js attentionNotice), in place
// of the same message as a toast every 20 seconds. `ended` asks the person to sign in again.
static SYNC_TROUBLE: std::sync::Mutex<Option<(String, bool)>> = std::sync::Mutex::new(None);
// The cloud revision another device saved with a newer version of Noticas: it isn't downloaded again until the
// cloud moves on, since this version can't read it (sync.js pausedForRelease).
static NEWER_CLOUD: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);
const SYNC_PAUSED: &str =
    "Sync is paused because another device uses a newer version of Noticas. Update Noticas on this device to resume. Your changes here are kept.";
const SESSION_ENDED: &str = "This session has ended. Sign in again to use this account. Your changes here are kept.";

fn set_sync_trouble(t: Option<(String, bool)>) {
    if let Ok(mut v) = SYNC_TROUBLE.lock() {
        *v = t;
    }
}

fn sync_trouble() -> Option<(String, bool)> {
    SYNC_TROUBLE.lock().ok().and_then(|v| v.clone())
}

// Edits don't wait for a sync (sync.js keeps the device's record apart from the network). A sync, or a sharing
// action, reads this device's copy, works with the server for as long as it takes, and saves its result; edits
// made meanwhile are saved at once as usual, and also noted here, to be made again on top of that result when it is
// saved. STORE_LOCK keeps each read-and-save whole; LONG_GATE lets one such network round run at a time, and holds
// back what can't be made again on top of it (resolving a conflict, a recovery copy, a backup, signing out).
static STORE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
static LONG_GATE: std::sync::Mutex<()> = std::sync::Mutex::new(());
static JOURNAL: std::sync::Mutex<Option<Vec<(Value, i64)>>> = std::sync::Mutex::new(None);
static STORE_STAMP: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct FileStamp {
    len: u64,
    modified: Option<std::time::SystemTime>,
    #[cfg(unix)]
    dev: u64,
    #[cfg(unix)]
    ino: u64,
    #[cfg(unix)]
    ctime: i64,
    #[cfg(unix)]
    ctime_nsec: i64,
}

impl FileStamp {
    fn from_meta(meta: &fs::Metadata) -> Self {
        #[cfg(unix)]
        use std::os::unix::fs::MetadataExt;
        Self {
            len: meta.len(),
            modified: meta.modified().ok(),
            #[cfg(unix)]
            dev: meta.dev(),
            #[cfg(unix)]
            ino: meta.ino(),
            #[cfg(unix)]
            ctime: meta.ctime(),
            #[cfg(unix)]
            ctime_nsec: meta.ctime_nsec(),
        }
    }
}

const MAX_CACHED_STORES: usize = 16;
static STORE_CACHE: std::sync::Mutex<Option<HashMap<PathBuf, (FileStamp, LocalStore)>>> =
    std::sync::Mutex::new(None);

fn canonical_dir(dir: &Path) -> PathBuf {
    fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf())
}

fn invalidate_store_cache_key(key: &Path) {
    if let Some(map) = hold(&STORE_CACHE).as_mut() {
        map.remove(key);
    }
}

fn invalidate_store_cache(dir: &Path) {
    let key = canonical_dir(dir);
    if let Some(map) = hold(&STORE_CACHE).as_mut() {
        map.remove(&key);
        map.remove(dir);
    }
}

fn put_cached_store(key: PathBuf, file_stamp: FileStamp, store: &LocalStore) {
    let mut guard = hold(&STORE_CACHE);
    let map = guard.get_or_insert_with(HashMap::new);
    if !map.contains_key(&key) && map.len() >= MAX_CACHED_STORES {
        if let Some(evict) = map.keys().next().cloned() {
            map.remove(&evict);
        }
    }
    map.insert(key, (file_stamp, store.clone()));
}

#[cfg(test)]
fn clear_store_cache() {
    if let Some(map) = hold(&STORE_CACHE).as_mut() {
        map.clear();
    }
}

fn same_except_selected(a: &Workspace, b: &Workspace) -> bool {
    a.version == b.version
        && a.haptics == b.haptics
        && a.categories == b.categories
        && a.trash == b.trash
}

fn hold<T>(m: &'static std::sync::Mutex<T>) -> std::sync::MutexGuard<'static, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// A network round with this device's copy: while it lasts, edits are noted to be made again on its result.
pub(crate) struct LongRound {
    _gate: std::sync::MutexGuard<'static, ()>,
}

impl Drop for LongRound {
    fn drop(&mut self) {
        *hold(&JOURNAL) = None;
    }
}

pub(crate) fn begin_long() -> LongRound {
    LongRound { _gate: hold(&LONG_GATE) }
}

/// This device's copy as a network round starts with it: edits from here on are noted.
pub(crate) fn read_for_long(dir: &Path) -> Option<LocalStore> {
    let _l = hold(&STORE_LOCK);
    *hold(&JOURNAL) = Some(Vec::new());
    read_local_store(dir)
}

fn note_edit(action: &Value, now: i64) {
    if let Some(j) = hold(&JOURNAL).as_mut() {
        j.push((action.clone(), now));
    }
}

fn collect_action_ids(action: &Value) -> Vec<&str> {
    ["listId", "targetListId", "id", "parentId", "targetCategoryId", "categoryId"]
        .into_iter()
        .filter_map(|k| action.get(k).and_then(|v| v.as_str()).filter(|s| !s.is_empty()))
        .collect()
}

fn affected_lists_for_action<'a>(ws: &'a Workspace, action: &Value) -> Vec<&'a List> {
    let ids = collect_action_ids(action);
    if ids.is_empty() {
        return Vec::new();
    }
    let mut lists = Vec::new();
    for cat in &ws.categories {
        let cat_hit = ids.iter().any(|id| *id == cat.id);
        for list in &cat.lists {
            let list_hit = cat_hit
                || ids.iter().any(|id| *id == list.id)
                || list.tasks.iter().any(|t| ids.iter().any(|id| *id == t.id));
            if list_hit {
                lists.push(list);
            }
        }
    }
    lists
}

fn preserve_failed_replay_edits(dir: &Path, disk_ws: Option<&Workspace>, failed: &[Value]) -> Result<(), String> {
    let acc = read_account(dir).ok_or_else(|| "Cannot save recovery copy without an active account.".to_string())?;
    let ws = disk_ws.ok_or_else(|| "Cannot save recovery copy: previous local workspace is missing.".to_string())?;
    let now = trusted_stamp(now_unix_ms());
    let mut seen_list_ids: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut kept_any = false;
    for action in failed {
        for list in affected_lists_for_action(ws, action) {
            if seen_list_ids.insert(list.id.clone()) {
                if !crate::recovery::keep(dir, &acc.id, list, now) {
                    return Err("Could not save a recovery copy of changes made during sync.".to_string());
                }
                kept_any = true;
            }
        }
    }
    if !kept_any {
        let rev = random_uuid();
        if !crate::recovery::keep_workspace(dir, &acc.id, "device", &rev, &split_board(ws).0, now) {
            return Err("Could not save a recovery copy of changes made during sync.".to_string());
        }
    }
    Ok(())
}

/// Saves a network round's copy, with the edits made since it read this device's copy made again on top.
pub(crate) fn commit_store(dir: &Path, store: &mut LocalStore) -> Result<(), String> {
    let _l = hold(&STORE_LOCK);
    let edits: Vec<(Value, i64)> = hold(&JOURNAL).as_mut().map(std::mem::take).unwrap_or_default();
    if !edits.is_empty() {
        let disk_before = read_local_store(dir);
        let before = store.workspace.clone();
        let mut ws = before.clone();
        let mut failed: Vec<Value> = Vec::new();
        for (action, now) in &edits {
            match transition(&ws, action, *now) {
                Ok(next) => ws = next,
                Err(_) => {
                    if action.get("type").and_then(|v| v.as_str()) != Some("category.select") {
                        failed.push(action.clone());
                    }
                }
            }
        }
        if !failed.is_empty() {
            if let Err(why) = preserve_failed_replay_edits(dir, disk_before.as_ref().map(|s| &s.workspace), &failed) {
                crate::sharing::push_notice(json!({
                    "message": "Changes made during sync could not be applied, and a recovery copy could not be saved. Your previous device workspace has been left untouched.",
                    "copies": false,
                }));
                return Err(why);
            }
            crate::sharing::push_notice(json!({
                "message": "Some changes made during sync could not be applied automatically. A copy from your device was saved in Recovery copies.",
                "copies": true,
            }));
        }
        // Which category is open is saved but sends nothing.
        if !same_except_selected(&ws, &before) {
            if store.base.is_none() {
                if let Some(rev) = &store.revision {
                    store.base = Some(SyncBase { revision: rev.clone(), workspace: split_board(&before).0 });
                }
            }
            crate::images::note_change(dir, &before, &ws);
            store.pending = true;
        }
        store.workspace = ws;
    }
    write_local_store(dir, store)
}

/// Gives an action that makes new items its IDs up front, so making it again on top of a sync's result gives the
/// same items the same IDs for any edits that followed.
fn stamp_replay_ids(ws: &Workspace, action: &mut Value) {
    let Some(obj) = action.as_object_mut() else { return };
    let kind = obj.get("type").and_then(|v| v.as_str()).unwrap_or("");
    match kind {
        "category.add" | "list.add" | "task.add" | "task.subtask.add" => {
            let missing = obj.get("id").and_then(|v| v.as_str()).unwrap_or("").is_empty();
            if missing {
                obj.insert("id".to_string(), Value::String(random_uuid()));
            }
        }
        "task.toggle" => {
            let tid = obj.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
            if !tid.is_empty() {
                for cat in &ws.categories {
                    for list in &cat.lists {
                        if let Some(t) = list.tasks.iter().find(|t| t.id == tid) {
                            if !t.done && t.reminder.is_some() {
                                if obj.get("nextId").and_then(|v| v.as_str()).unwrap_or("").is_empty() {
                                    obj.insert("nextId".to_string(), Value::String(random_uuid()));
                                }
                                if obj.get("nextSubtaskIds").is_none() {
                                    let n = list.tasks.iter().filter(|c| c.parent_id.as_deref() == Some(tid.as_str())).count();
                                    if n > 0 {
                                        let ids: Vec<Value> = (0..n).map(|_| Value::String(random_uuid())).collect();
                                        obj.insert("nextSubtaskIds".to_string(), Value::Array(ids));
                                    }
                                }
                            }
                            return;
                        }
                    }
                }
            }
        }
        _ => {}
    }
}

fn read_local_store_locked(dir: &Path) -> Option<LocalStore> {
    let _l = hold(&STORE_LOCK);
    read_local_store(dir)
}

fn read_local_store(dir: &Path) -> Option<LocalStore> {
    let ws_path = dir.join("workspace.json");
    let key = canonical_dir(dir);
    let meta = match fs::metadata(&ws_path) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            // No saved copy: a fresh one may be started.
            invalidate_store_cache_key(&key);
            set_local_unreadable(None);
            return None;
        }
        Err(_) => {
            // Permission, I/O, or path error: keep local_unreadable armed so callers never overwrite.
            invalidate_store_cache_key(&key);
            set_local_unreadable(Some(SAVED_UNREADABLE));
            return None;
        }
    };
    let file_stamp = FileStamp::from_meta(&meta);
    {
        let guard = hold(&STORE_CACHE);
        if let Some((cached_stamp, cached_store)) = guard.as_ref().and_then(|m| m.get(&key)) {
            if *cached_stamp == file_stamp {
                set_local_unreadable(None);
                let store = cached_store.clone();
                store.stamp.set(STORE_STAMP.load(std::sync::atomic::Ordering::SeqCst));
                return Some(store);
            }
        }
    }

    let Ok(text) = fs::read_to_string(&ws_path) else {
        invalidate_store_cache_key(&key);
        set_local_unreadable(Some(SAVED_UNREADABLE));
        return None;
    };
    match serde_json::from_str::<LocalStore>(&text) {
        Ok(store) if store.workspace.version > noticas_core::model::WORKSPACE_VERSION => {
            invalidate_store_cache_key(&key);
            set_local_unreadable(Some(SAVED_BY_NEWER));
            None
        }
        Ok(store) => {
            set_local_unreadable(None);
            store.stamp.set(STORE_STAMP.load(std::sync::atomic::Ordering::SeqCst));
            put_cached_store(key, file_stamp, &store);
            Some(store)
        }
        Err(_) => {
            invalidate_store_cache_key(&key);
            #[derive(Deserialize)]
            struct WorkspaceVersionProbe {
                version: Option<u64>,
            }
            #[derive(Deserialize)]
            struct VersionProbe {
                workspace: Option<WorkspaceVersionProbe>,
            }
            let newer = serde_json::from_str::<VersionProbe>(&text)
                .ok()
                .and_then(|p| p.workspace?.version)
                .is_some_and(|v| v > noticas_core::model::WORKSPACE_VERSION);
            set_local_unreadable(Some(if newer { SAVED_BY_NEWER } else { SAVED_UNREADABLE }));
            None
        }
    }
}

pub(crate) fn write_local_store(dir: &Path, store: &LocalStore) -> Result<(), String> {
    if let Some(why) = local_unreadable() {
        return Err(why.to_string());
    }
    let ws_path = dir.join("workspace.json");
    let key = canonical_dir(dir);
    let hint = {
        let guard = hold(&STORE_CACHE);
        guard
            .as_ref()
            .and_then(|m| m.get(&key))
            .map(|(st, _)| st.len as usize + 512)
            .unwrap_or(4096)
    };
    let mut buf = Vec::with_capacity(hint);
    serde_json::to_writer(&mut buf, store).map_err(|e| e.to_string())?;
    write_atomic(&ws_path, &buf)?;
    store.stamp.set(STORE_STAMP.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1);
    let final_key = canonical_dir(dir);
    if let Ok(meta) = fs::metadata(&ws_path) {
        put_cached_store(final_key, FileStamp::from_meta(&meta), store);
    } else {
        invalidate_store_cache_key(&final_key);
    }
    Ok(())
}

fn workspace_key_of(acc: &AccountState) -> Result<Zeroizing<[u8; 32]>, String> {
    let raw = from_base64url(&acc.workspace_key_b64).map_err(|_| "Invalid workspace key.".to_string())?;
    let arr: [u8; 32] = raw.try_into().map_err(|_| "Invalid workspace key length.".to_string())?;
    Ok(Zeroizing::new(arr))
}

#[derive(Serialize)]
struct PendingReminderItem<'a> {
    id: &'a str,
    title: &'a str,
    details: &'a str,
    date: &'a str,
    time: &'a str,
}

#[derive(Serialize)]
struct ShareTargetItem<'a> {
    id: &'a str,
    label: &'a str,
    #[serde(rename = "longLabel")]
    long_label: String,
}

#[derive(Serialize)]
struct BoardResponse<'a> {
    ok: bool,
    #[serde(rename = "signedIn")]
    signed_in: bool,
    email: &'a str,
    #[serde(rename = "accountName")]
    account_name: &'a str,
    #[serde(rename = "accountId")]
    account_id: &'a str,
    #[serde(rename = "hasPendingSync")]
    has_pending_sync: bool,
    stamp: u64,
    #[serde(rename = "syncStatus")]
    sync_status: &'a str,
    #[serde(rename = "syncError")]
    sync_error: String,
    #[serde(rename = "sessionEnded")]
    session_ended: bool,
    board: &'a Workspace,
    theme: ThemePrefs,
    #[serde(rename = "pendingReminders")]
    pending_reminders: Vec<PendingReminderItem<'a>>,
    #[serde(rename = "shareTargets")]
    share_targets: Vec<ShareTargetItem<'a>>,
    notices: Vec<Value>,
    recoveries: Vec<Value>,
    conflict: Value,
}

fn pending_reminders_list(ws: &Workspace) -> Vec<PendingReminderItem<'_>> {
    let mut out = Vec::new();
    for cat in &ws.categories {
        for list in &cat.lists {
            for task in &list.tasks {
                if task.done {
                    continue;
                }
                let Some(ref rem) = task.reminder else { continue };
                out.push(PendingReminderItem {
                    id: &task.id,
                    title: &task.title,
                    details: &task.details,
                    date: &rem.date,
                    time: rem.time.as_deref().unwrap_or(""),
                });
            }
        }
    }
    out
}

fn share_targets_list(ws: &Workspace) -> Vec<ShareTargetItem<'_>> {
    let mut out = Vec::new();
    for cat in &ws.categories {
        for list in &cat.lists {
            if list.unavailable.is_some() {
                continue;
            }
            out.push(ShareTargetItem {
                id: &list.id,
                label: &list.name,
                long_label: format!("{} ({})", list.name, cat.name),
            });
        }
    }
    out
}

fn ok_board_response_with_theme(
    dir: &Path,
    store: &LocalStore,
    acc: Option<&AccountState>,
    sync_status: &str,
    theme: ThemePrefs,
) -> String {
    let account_name = acc
        .and_then(|a| a.session.get("user"))
        .and_then(|u| u.get("user_metadata"))
        .and_then(|m| m.get("noticas_name"))
        .and_then(|v| v.as_str())
        .map(|s| s.trim())
        .unwrap_or("");
    let unreadable = local_unreadable();
    let trouble = sync_trouble();
    let effective_status = if unreadable.is_some() || trouble.is_some() {
        "error"
    } else {
        sync_status
    };
    let session_ended = unreadable.is_none() && trouble.as_ref().is_some_and(|t| t.1);
    let sync_error = unreadable
        .map(str::to_string)
        .or_else(|| trouble.map(|t| t.0))
        .unwrap_or_default();
    let resp = BoardResponse {
        ok: true,
        signed_in: acc.is_some(),
        email: acc.map(|a| a.email.as_str()).unwrap_or(""),
        account_name,
        account_id: acc.map(|a| a.id.as_str()).unwrap_or(""),
        // Pictures waiting to go up keep the offline notice up, like changes that haven't synced.
        has_pending_sync: store.pending || crate::images::waiting(dir) > 0,
        stamp: store.stamp.get(),
        sync_status: effective_status,
        sync_error,
        session_ended,
        board: &store.workspace,
        theme,
        pending_reminders: pending_reminders_list(&store.workspace),
        share_targets: share_targets_list(&store.workspace),
        notices: crate::sharing::take_gone_notices(),
        recoveries: acc.map(|a| crate::recovery::summaries(dir, &a.id)).unwrap_or_default(),
        conflict: crate::conflict::summary(dir, acc.map(|a| a.id.as_str()), &store.workspace),
    };
    serde_json::to_string(&resp).unwrap_or_else(|_| err_json("Failed to serialize board response."))
}

pub(crate) fn ok_board_response(dir: &Path, store: &LocalStore, acc: Option<&AccountState>, sync_status: &str) -> String {
    ok_board_response_with_theme(dir, store, acc, sync_status, read_theme(dir))
}

pub(crate) fn err_json(msg: &str) -> String {
    json!({ "ok": false, "error": msg }).to_string()
}

fn open_local_impl(storage_dir: &str, demo_mode: bool) -> String {
    let dir = dir_path(storage_dir);
    let _store = hold(&STORE_LOCK);
    let _ = fs::create_dir_all(&dir);
    let theme = read_theme(&dir);
    let acc = read_account(&dir);

    if !demo_mode && acc.is_none() {
        return json!({
            "ok": true,
            "signedIn": false,
            "theme": theme,
        })
        .to_string();
    }

    let store = match read_local_store(&dir) {
        Some(s) => s,
        None => {
            let ws = initial_state(acc.as_ref().map(|a| a.id.as_str()));
            let s = LocalStore {
                workspace: ws,
                revision: None,
                generation: 0,
                pending: acc.is_some() && local_unreadable().is_none(),
                base: None,
                shared_lists: HashMap::new(),
                shared_categories: HashMap::new(),
                stamp: Default::default(),
            };
            let _ = write_local_store(&dir, &s);
            s
        }
    };
    ok_board_response_with_theme(&dir, &store, acc.as_ref(), if demo_mode { "demo" } else { "local" }, theme)
}

fn transition_impl(storage_dir: &str, action_json: &str, now_ms: i64) -> String {
    let dir = dir_path(storage_dir);
    let mut action: Value = match serde_json::from_str(action_json) {
        Ok(v) => v,
        Err(e) => return err_json(&format!("Invalid action JSON: {e}")),
    };
    let kind_of = action
        .get("type")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    // What can't be made again on top of a sync's result waits for it.
    let _gate = matches!(
        kind_of,
        "sync.resolve" | "sync.resolveMerge" | "recovery.restore" | "recovery.remove" | "recovery.add"
    )
    .then(|| hold(&LONG_GATE));
    let _store = hold(&STORE_LOCK);
    let acc = read_account(&dir);
    if action.get("type").and_then(|v| v.as_str()) == Some("theme") {
        let mut theme = read_theme(&dir);
        if let Some(m) = action.get("mode").and_then(|v| v.as_str()) {
            theme.mode = m.to_string();
        }
        if let Some(l) = action.get("light").and_then(|v| v.as_str()) {
            theme.light = l.to_string();
        }
        if let Some(d) = action.get("dark").and_then(|v| v.as_str()) {
            theme.dark = d.to_string();
        }
        if let Err(e) = write_theme(&dir, &theme) {
            return err_json(&e);
        }
        let store = read_local_store(&dir).unwrap_or_else(|| LocalStore {
            workspace: initial_state(acc.as_ref().map(|a| a.id.as_str())),
            revision: None,
            generation: 0,
            pending: false,
            base: None,
            shared_lists: HashMap::new(),
            shared_categories: HashMap::new(),
            stamp: Default::default(),
        });
        return ok_board_response_with_theme(&dir, &store, acc.as_ref(), "local", theme);
    }

    let mut store = read_local_store(&dir).unwrap_or_else(|| LocalStore {
        workspace: initial_state(acc.as_ref().map(|a| a.id.as_str())),
        revision: None,
        generation: 0,
        pending: false,
        base: None,
        shared_lists: HashMap::new(),
        shared_categories: HashMap::new(),
        stamp: Default::default(),
    });

    let now = trusted_stamp(if now_ms > 0 { now_ms } else { now_unix_ms() });
    let kind = action.get("type").and_then(|v| v.as_str()).unwrap_or("");
    if kind == "sync.resolve" || kind == "sync.resolveMerge" {
        return resolve_conflict(&dir, &mut store, acc.as_ref(), &action, now);
    }
    if kind == "recovery.restore" {
        // As restoring a backup: the copy replaces this device's own lists; shared lists stay.
        let (Some(a), Some(id)) = (acc.as_ref(), action.get("id").and_then(|v| v.as_str())) else {
            return err_json("This backup couldn’t be read.");
        };
        let Some(ws) = crate::recovery::find(&dir, &a.id, id).and_then(|c| c.workspace) else {
            return err_json("This backup couldn’t be read.");
        };
        let restored = match restored_workspace(&ws, &store.workspace) {
            Ok(w) => w,
            Err(e) => return err_json(&e.to_string()),
        };
        crate::images::note_change(&dir, &store.workspace, &restored);
        store.workspace = restored;
        store.pending = true;
        if let Err(e) = write_local_store(&dir, &store) {
            return err_json(&e);
        }
        return ok_board_response(&dir, &store, acc.as_ref(), "pending");
    }
    if kind == "recovery.remove" {
        let (Some(a), Some(id)) = (acc.as_ref(), action.get("id").and_then(|v| v.as_str())) else {
            return err_json("Couldn’t remove the recovery copy. Try again.");
        };
        if !crate::recovery::remove(&dir, &a.id, id) {
            return err_json("Couldn’t remove the recovery copy. Try again.");
        }
        return ok_board_response(&dir, &store, acc.as_ref(), "local");
    }
    if kind == "recovery.add" {
        // As the web's addRecoveredList: the copy goes into the category that is open as a list of the person's
        // own, and is let go of once the list is on the board.
        let (Some(a), Some(id)) = (acc.as_ref(), action.get("id").and_then(|v| v.as_str())) else {
            return err_json("Couldn’t add this list. Try again.");
        };
        let Some(copy) = crate::recovery::find(&dir, &a.id, id) else {
            return err_json("Couldn’t add this list. Try again.");
        };
        let cat_id = action.get("categoryId").and_then(|v| v.as_str()).unwrap_or("");
        let Some(ci) = store
            .workspace
            .categories
            .iter()
            .position(|c| c.id == cat_id && !is_shared_category(c))
            .or_else(|| {
                store
                    .workspace
                    .categories
                    .iter()
                    .position(|c| !is_shared_category(c))
            })
        else {
            return err_json("Add a category first, then add this list to it.");
        };
        if store.base.is_none() {
            if let Some(ref rev) = store.revision {
                store.base = Some(SyncBase { revision: rev.clone(), workspace: split_board(&store.workspace).0 });
            }
        }
        let Some(list) = crate::recovery::as_own_list(&copy) else {
            return err_json("This copy holds no list.");
        };
        let mut next_ws = store.workspace.clone();
        next_ws.categories[ci].lists.push(list);
        stamp_version(&mut next_ws);
        if let Err(e) = assert_workspace_limits(&next_ws) {
            return err_json(&e.to_string());
        }
        if !validate_state(&next_ws) {
            return err_json("Couldn’t add this list.");
        }
        crate::images::note_change(&dir, &store.workspace, &next_ws);
        store.workspace = next_ws;
        store.pending = true;
        if let Err(e) = write_local_store(&dir, &store) {
            return err_json(&e);
        }
        let _ = crate::recovery::remove(&dir, &a.id, id);
        return ok_board_response(&dir, &store, acc.as_ref(), "pending");
    }
    stamp_replay_ids(&store.workspace, &mut action);
    let next_ws = match transition(&store.workspace, &action, now) {
        Ok(w) => w,
        Err(e) => return err_json(&e.to_string()),
    };
    // Which category is open is this device's own choice: it is saved here but sends nothing (sync.js
    // saveWorkspace preferenceOnly), so another device's choice never moves this one.
    if same_except_selected(&next_ws, &store.workspace) {
        store.workspace = next_ws;
        if let Err(e) = write_local_store(&dir, &store) {
            return err_json(&e);
        }
        note_edit(&action, now);
        return ok_board_response(&dir, &store, acc.as_ref(), "unchanged");
    }

    if store.base.is_none() {
        if let Some(ref rev) = store.revision {
            store.base = Some(SyncBase {
                revision: rev.clone(),
                workspace: split_board(&store.workspace).0,
            });
        }
    }
    crate::images::note_change(&dir, &store.workspace, &next_ws);
    store.workspace = next_ws;
    store.pending = true;
    if let Err(e) = write_local_store(&dir, &store) {
        return err_json(&e);
    }
    note_edit(&action, now);
    ok_board_response(&dir, &store, acc.as_ref(), "pending")
}

/// The person's answer to a sync conflict (sync.js resolve and resolveMerge): the version not kept, or both
/// originals when changes were chosen one by one, stay as recovery copies on this device.
fn resolve_conflict(dir: &Path, store: &mut LocalStore, acc: Option<&AccountState>, action: &Value, now: i64) -> String {
    const CHANGED: &str = "The workspace changed. Close this dialog and review the changes again.";
    let (Some(a), Some(mut c)) = (acc, crate::conflict::read(dir, &acc.as_ref().map(|x| x.id.as_str()).unwrap_or(""))) else {
        return err_json(CHANGED);
    };
    let device_ws = split_board(&store.workspace).0;
    let previous = store.workspace.clone();
    if action.get("type").and_then(|v| v.as_str()) == Some("sync.resolve") {
        let choice = action.get("choice").and_then(|v| v.as_str()).unwrap_or("");
        if choice == "cloud" {
            let id = random_uuid();
            if !crate::recovery::keep_workspace(dir, &a.id, "device", &id, &device_ws, now) {
                return err_json("There is no space for the recovery copy. Download the backups below and free some site storage before continuing.");
            }
            let mut ws = c.workspace.clone();
            carry_shared_contents(&previous, &mut ws);
            keep_choice(&store.workspace, &mut ws);
            store.workspace = ws;
            store.revision = Some(c.revision.clone());
            store.generation = c.generation;
            store.pending = false;
            store.base = None;
        } else if choice == "device" {
            if !crate::recovery::keep_workspace(dir, &a.id, "cloud", &c.revision, &c.workspace, now) {
                return err_json("There is no space for the recovery copy. Download the backups below and free some site storage before continuing.");
            }
            // The upload must be newer than both copies.
            store.generation = store.generation.max(c.generation);
            store.base = Some(SyncBase { revision: c.revision.clone(), workspace: c.workspace.clone() });
            store.revision = Some(c.revision.clone());
            store.pending = true;
        } else {
            return err_json(CHANGED);
        }
    } else {
        let mut choices: HashMap<String, MergeChoice> = HashMap::new();
        let given = action.get("choices").and_then(|v| v.as_object()).cloned().unwrap_or_default();
        for (k, v) in c.choices.iter().chain(given.iter()) {
            let choice = match v {
                Value::String(s) if s == "device" => MergeChoice::Device,
                Value::String(s) if s == "cloud" => MergeChoice::Cloud,
                Value::Object(o) => MergeChoice::DetailsText(o.get("text").and_then(|t| t.as_str()).unwrap_or("").trim().to_string()),
                _ => continue,
            };
            choices.insert(k.clone(), choice);
        }
        for (k, v) in given {
            c.choices.insert(k, v);
        }
        let base = store
            .base
            .as_ref()
            .map(|b| b.workspace.clone())
            .or_else(|| store.revision.is_none().then(|| initial_state(Some(&a.id))));
        let Some(base) = base else { return err_json(CHANGED) };
        match merge_workspace(&base, &device_ws, &c.workspace, &choices, now) {
            MergeOutcome::Merged(mut merged) => {
                let pending_id = random_uuid();
                if !crate::recovery::keep_workspace(dir, &a.id, "device", &pending_id, &device_ws, now)
                    || !crate::recovery::keep_workspace(dir, &a.id, "cloud", &c.revision, &c.workspace, now)
                {
                    return err_json("There is no space for the recovery copies. Download both versions and free some site storage before continuing.");
                }
                carry_shared_contents(&previous, &mut merged);
                keep_choice(&store.workspace, &mut merged);
                store.workspace = merged;
                store.generation = store.generation.max(c.generation);
                store.base = Some(SyncBase { revision: c.revision.clone(), workspace: c.workspace.clone() });
                store.revision = Some(c.revision.clone());
                store.pending = true;
            }
            other => {
                // Another round: what is left to choose, or a whole-workspace choice.
                c.issues = match &other {
                    MergeOutcome::Issues(i) => Some(i.iter().map(crate::conflict::Issue::from).collect()),
                    _ => None,
                };
                c.limit = match &other {
                    MergeOutcome::Limit(l) => Some(l.clone()),
                    _ => None,
                };
                c.complex = c.issues.is_none() && c.limit.is_none();
                c.account_id = a.id.clone();
                crate::conflict::write(dir, &c);
                return ok_board_response(dir, store, acc, "conflict");
            }
        }
    }
    crate::conflict::clear(dir, &a.id);
    if let Err(e) = write_local_store(dir, store) {
        return err_json(&e);
    }
    ok_board_response(dir, store, acc, "pending")
}

fn apply_reminder_action_impl(storage_dir: &str, action_type: &str, task_id: &str, now_ms: i64) -> String {
    let dir = dir_path(storage_dir);
    let Some(store) = read_local_store_locked(&dir) else {
        return err_json("No workspace on device.");
    };
    let now = if now_ms > 0 { now_ms } else { now_unix_ms() };
    let act = if action_type == "done" {
        let already_done = store
            .workspace
            .categories
            .iter()
            .flat_map(|c| c.lists.iter())
            .flat_map(|l| l.tasks.iter())
            .find(|t| t.id == task_id)
            .is_some_and(|t| t.done);
        if already_done {
            return ok_board_response(&dir, &store, read_account(&dir).as_ref(), "local");
        }
        json!({ "type": "task.toggle", "id": task_id })
    } else {
        // Later today (+3 hours on the hour up to 21:00) else tomorrow at 09:00
        let (y, m, d, h, _, _) = epoch_ms_to_ymd_hm(now);
        let today = format!("{y:04}-{m:02}-{d:02}");
        let later_hour = h + 3;
        let (next_date, next_time) = if later_hour <= 21 {
            (today, format!("{later_hour:02}:00"))
        } else {
            let tomorrow = day_number(&today)
                .map(|dn| date_from_day(dn + 1))
                .unwrap_or(today);
            (tomorrow, "09:00".to_string())
        };
        json!({ "type": "task.later", "id": task_id, "date": next_date, "time": next_time })
    };
    transition_impl(storage_dir, &act.to_string(), now)
}

#[derive(Serialize)]
struct SearchResultItem<'a> {
    #[serde(rename = "taskId")]
    task_id: &'a str,
    #[serde(rename = "listId")]
    list_id: &'a str,
    #[serde(rename = "categoryId")]
    category_id: &'a str,
    title: &'a str,
    details: &'a str,
    excerpt: String,
    done: bool,
    #[serde(rename = "isNote")]
    is_note: bool,
    #[serde(rename = "listName")]
    list_name: &'a str,
    #[serde(rename = "categoryName")]
    category_name: &'a str,
}

#[derive(Serialize)]
struct SearchResponse<'a> {
    ok: bool,
    results: Vec<SearchResultItem<'a>>,
}

fn search_impl(storage_dir: &str, query: &str) -> String {
    let dir = dir_path(storage_dir);
    let Some(store) = read_local_store_locked(&dir) else {
        return "{\"ok\":true,\"results\":[]}".to_string();
    };
    let hits = search_tasks(&store.workspace, query);
    if hits.is_empty() {
        return "{\"ok\":true,\"results\":[]}".to_string();
    }
    let total_tasks: usize = store
        .workspace
        .categories
        .iter()
        .flat_map(|c| c.lists.iter())
        .map(|l| l.tasks.len())
        .sum();
    let mut index: HashMap<&str, (&noticas_core::model::Item, &List, &noticas_core::model::Category, bool)> =
        HashMap::with_capacity(total_tasks);
    for cat in &store.workspace.categories {
        for list in &cat.lists {
            let is_note = is_notes_list(list);
            for task in &list.tasks {
                index.entry(task.id.as_str()).or_insert((task, list, cat, is_note));
            }
        }
    }
    let mut results = Vec::with_capacity(hits.len());
    for h in hits {
        if let Some(&(task, list, cat, is_note)) = index.get(h.task_id.as_str()) {
            results.push(SearchResultItem {
                task_id: &task.id,
                list_id: &list.id,
                category_id: &cat.id,
                title: &task.title,
                details: &task.details,
                excerpt: h.excerpt,
                done: task.done,
                is_note,
                list_name: &list.name,
                category_name: &cat.name,
            });
        }
    }
    serde_json::to_string(&SearchResponse { ok: true, results })
        .unwrap_or_else(|_| "{\"ok\":true,\"results\":[]}".to_string())
}

fn ingest_share_impl(
    storage_dir: &str,
    list_id: &str,
    subject: &str,
    text: &str,
    images_json: &str,
    now_ms: i64,
) -> String {
    let dir = dir_path(storage_dir);
    let store = match read_local_store_locked(&dir) {
        Some(s) => s,
        None => return err_json("No workspace open."),
    };
    let target_list_id = if !list_id.is_empty()
        && store
            .workspace
            .categories
            .iter()
            .any(|c| c.lists.iter().any(|l| l.id == list_id))
    {
        list_id.to_string()
    } else {
        let sel = store.workspace.selected_id.as_deref();
        store
            .workspace
            .categories
            .iter()
            .find(|c| Some(c.id.as_str()) == sel)
            .or_else(|| store.workspace.categories.first())
            .and_then(|c| c.lists.first())
            .map(|l| l.id.clone())
            .unwrap_or_default()
    };
    if target_list_id.is_empty() {
        return err_json("No list available to receive shared content.");
    }
    let clean_sub = subject.trim();
    let clean_text = text.trim();
    let (title, details) = if !clean_sub.is_empty() {
        (clean_sub.to_string(), clean_text.to_string())
    } else if let Some((first, rest)) = clean_text.split_once('\n') {
        (first.trim().to_string(), rest.trim().to_string())
    } else if !clean_text.is_empty() {
        (clean_text.to_string(), String::new())
    } else {
        ("Shared item".to_string(), String::new())
    };
    let images: Value = serde_json::from_str(images_json).unwrap_or(Value::Array(Vec::new()));
    let act = json!({
        "type": "task.add",
        "listId": target_list_id,
        "title": title,
        "details": details,
        "images": images,
    });
    transition_impl(storage_dir, &act.to_string(), now_ms)
}

fn sign_in_impl(storage_dir: &str, supabase_url: &str, pub_key: &str, email: &str, password: &str) -> String {
    let dir = dir_path(storage_dir);
    let address = normalize_account_email(email);
    if address.is_empty() || password.is_empty() {
        return err_json("Enter your email and password.");
    }
    let derived = derive_account_keys(&address, password);
    let client = SupabaseClient::new(supabase_url, pub_key);
    let session = match client.sign_in_with_password(&address, &derived.credential) {
        Ok(s) => s,
        Err(e) => {
            if e.is_unreachable() {
                return err_json("Couldn’t reach Noticas sign-in. Check your connection and try again.");
            }
            if let Some(j) = e.json_body() {
                if j.get("error_code").and_then(|v| v.as_str()) == Some("email_not_confirmed") {
                    // The board asks for the code sent to the address, as the web's sign-in does.
                    return json!({ "ok": false, "confirmEmail": true, "email": address }).to_string();
                }
            }
            return err_json("Sign-in failed. Check your email and password.");
        }
    };
    let Some(user) = session.get("user") else {
        return err_json("Sign-in failed. Check your email and password.");
    };
    let Some(user_id) = user.get("id").and_then(|v| v.as_str()).filter(|s| is_uuid_lower(s)) else {
        return err_json("Sign-in failed. Check your email and password.");
    };
    let meta = user.get("user_metadata").and_then(|v| v.as_object());
    let Some(envelope) = meta.and_then(|m| m.get("noticas_password_key")).and_then(|v| v.as_str()) else {
        return err_json("Could not unlock your workspace key.");
    };
    let pw_email = meta
        .and_then(|m| m.get("noticas_password_email"))
        .and_then(|v| v.as_str())
        .map(normalize_account_email)
        .unwrap_or_else(|| address.clone());
    let ctx = format!("noticas.password.v1:{pw_email}");
    let ws_key = match open_workspace_key(envelope, &derived.wrapping_key, &ctx) {
        Ok(k) => k,
        Err(_) => return err_json("Could not unlock your notes with that password."),
    };
    let acc = AccountState {
        id: user_id.to_string(),
        email: user.get("email").and_then(|v| v.as_str()).unwrap_or(&address).trim().to_string(),
        workspace_key_b64: base64url(&*ws_key),
        session,
    };
    if let Err(e) = write_account(&dir, &acc) {
        return err_json(&e);
    }
    // Changes this account left unsynced when it signed out here come back and sync now.
    let kept = kept_paths(&dir, &acc.id);
    if kept.workspace.exists() {
        let _store = hold(&STORE_LOCK);
        let _ = fs::remove_dir_all(dir.join("images"));
        let _ = fs::remove_file(crate::images::queue_path(&dir));
        if fs::rename(&kept.workspace, dir.join("workspace.json")).is_ok() {
            let _ = fs::rename(&kept.images, dir.join("images"));
            let _ = fs::rename(&kept.uploads, crate::images::queue_path(&dir));
            invalidate_store_cache(&dir);
        }
    }
    sync_impl(storage_dir, supabase_url, pub_key)
}

fn sign_up_impl(storage_dir: &str, supabase_url: &str, pub_key: &str, email: &str, password: &str) -> String {
    let dir = dir_path(storage_dir);
    let address = normalize_account_email(email);
    if address.is_empty() || password.len() < 8 {
        return err_json("Enter a valid email and a password of at least 8 characters.");
    }
    let derived = derive_account_keys(&address, password);
    let ws_key = new_workspace_key();
    let ctx = format!("noticas.password.v1:{address}");
    let sealed_pw = match seal_workspace_key(&ws_key, &derived.wrapping_key, &ctx) {
        Ok(s) => s,
        Err(e) => return err_json(&e.to_string()),
    };
    let acc_pair = match new_account_key_pair(&ws_key) {
        Ok(p) => p,
        Err(e) => return err_json(&e.to_string()),
    };
    let sign_pair = match new_signing_key_pair(&ws_key) {
        Ok(p) => p,
        Err(e) => return err_json(&e.to_string()),
    };
    let metadata = json!({
        "noticas_password_key": sealed_pw,
        "noticas_password_email": address,
        "noticas_public_key": acc_pair.public_key,
        "noticas_private_key": acc_pair.private_key,
        "noticas_signing_public_key": sign_pair.public_key,
        "noticas_signing_private_key": sign_pair.private_key,
    });
    let client = SupabaseClient::new(supabase_url, pub_key);
    let resp = match client.sign_up(&address, &derived.credential, &metadata) {
        Ok(v) => v,
        Err(e) => {
            if e.is_unreachable() {
                return err_json("Noticas could not be reached.");
            }
            let code = e.json_body().and_then(|j| {
                j.get("error_code").or_else(|| j.get("code")).and_then(|v| v.as_str()).map(str::to_string)
            });
            if !matches!(code.as_deref(), Some("user_already_exists") | Some("email_exists")) {
                return err_json("Something went wrong. Try again.");
            }
            Value::Null
        }
    };
    if let (Some(tok), Some(user)) = (
        resp.get("access_token").and_then(|v| v.as_str()),
        resp.get("user"),
    ) {
        if !tok.is_empty() {
            if let Some(uid) = user.get("id").and_then(|v| v.as_str()) {
                let acc = AccountState {
                    id: uid.to_string(),
                    email: address,
                    workspace_key_b64: base64url(&*ws_key),
                    session: resp,
                };
                let _ = write_account(&dir, &acc);
                return sync_impl(storage_dir, supabase_url, pub_key);
            }
        }
    }
    json!({
        "ok": true,
        "signedIn": false,
        "confirmEmail": true,
        "message": "Check your email to confirm your account, then sign in."
    })
    .to_string()
}

/// The address the account's password envelope was made with.
fn password_email_of(acc: &AccountState) -> String {
    acc.session
        .get("user")
        .and_then(|u| u.get("user_metadata"))
        .and_then(|m| m.get("noticas_password_email"))
        .and_then(|v| v.as_str())
        .map(normalize_account_email)
        .unwrap_or_else(|| normalize_account_email(&acc.email))
}

/// Fresh keys for an account: a workspace key sealed under the password, and the account and signing key pairs.
fn new_account_metadata(address: &str, password: &str) -> Result<(String, Value), String> {
    let derived = derive_account_keys(address, password);
    let ws_key = new_workspace_key();
    let ctx = format!("noticas.password.v1:{address}");
    let sealed_pw = seal_workspace_key(&ws_key, &derived.wrapping_key, &ctx).map_err(|e| e.to_string())?;
    let acc_pair = new_account_key_pair(&ws_key).map_err(|e| e.to_string())?;
    let sign_pair = new_signing_key_pair(&ws_key).map_err(|e| e.to_string())?;
    Ok((
        derived.credential,
        json!({
            "noticas_password_key": sealed_pw,
            "noticas_password_email": address,
            "noticas_public_key": acc_pair.public_key,
            "noticas_private_key": acc_pair.private_key,
            "noticas_signing_public_key": sign_pair.public_key,
            "noticas_signing_private_key": sign_pair.private_key,
        }),
    ))
}

fn auth_error(e: &http::HttpError, fallback: &str) -> String {
    if e.is_unreachable() {
        return err_json("Couldn’t reach Noticas sign-in. Check your connection and try again.");
    }
    err_json(fallback)
}

/// The steps of the web's email-code screens (self-service-auth.js): verifying a sign-up or reset code, sending
/// codes, and saving the password that follows one. A verified code's session goes back to the board, which keeps
/// it only while its screen is open, and comes back with the next step.
fn auth_step_impl(storage_dir: &str, supabase_url: &str, pub_key: &str, step_json: &str) -> String {
    const CODE_REJECTED: &str = "This code is incorrect or has expired. Check the code or request a new one.";
    const FAILED: &str = "Something went wrong. Try again.";
    let step: Value = match serde_json::from_str(step_json) {
        Ok(v) => v,
        Err(e) => return err_json(&format!("Invalid step: {e}")),
    };
    let field = |k: &str| step.get(k).and_then(|v| v.as_str()).unwrap_or("").to_string();
    let address = normalize_account_email(&field("email"));
    let client = SupabaseClient::new(supabase_url, pub_key);
    let session_token = |s: &Value| s.get("access_token").and_then(|v| v.as_str()).unwrap_or("").to_string();
    match field("type").as_str() {
        "resend_signup" => match client.auth_post("/auth/v1/resend", &json!({ "type": "signup", "email": address })) {
            Ok(_) => json!({ "ok": true }).to_string(),
            Err(e) => {
                let code = e.json_body().and_then(|j| j.get("error_code").and_then(|v| v.as_str()).map(str::to_string));
                if code.as_deref() == Some("user_not_found") { json!({ "ok": true }).to_string() } else { auth_error(&e, FAILED) }
            }
        },
        "send_reset" => match client.auth_post("/auth/v1/recover", &json!({ "email": address })) {
            Ok(_) => json!({ "ok": true }).to_string(),
            Err(e) => auth_error(&e, FAILED),
        },
        kind @ ("verify_signup" | "verify_recovery") => {
            let otp_type = if kind == "verify_signup" { "signup" } else { "recovery" };
            let session = match client.auth_post(
                "/auth/v1/verify",
                &json!({ "type": otp_type, "email": address, "token": field("code").trim() }),
            ) {
                Ok(s) if !session_token(&s).is_empty() => s,
                Ok(_) => return err_json(CODE_REJECTED),
                Err(e) => return auth_error(&e, CODE_REJECTED),
            };
            // Read from the server: the answer to the code can show the account as it was before it.
            let user = client.get_user(&session_token(&session)).unwrap_or_else(|_| session.get("user").cloned().unwrap_or(Value::Null));
            let has_key = user.get("user_metadata").and_then(|m| m.get("noticas_password_key")).and_then(|v| v.as_str()).is_some();
            let password = field("password");
            if kind == "verify_signup" && password.chars().count() >= 15 {
                return claim_and_sign_in(storage_dir, supabase_url, pub_key, &client, &session, &user, &address, &password);
            }
            json!({ "ok": true, "session": session, "hasPasswordKey": has_key }).to_string()
        }
        // A verified sign-up that still has no password of its own.
        "first_password" => {
            let session = step.get("session").cloned().unwrap_or(Value::Null);
            let user = client.get_user(&session_token(&session)).unwrap_or(Value::Null);
            claim_and_sign_in(storage_dir, supabase_url, pub_key, &client, &session, &user, &address, &field("password"))
        }
        // choosePassword: a new password after a reset code, keeping the notes with the recovery code.
        "reset_password" => {
            let session = step.get("session").cloned().unwrap_or(Value::Null);
            let token = session_token(&session);
            let user = match client.get_user(&token) {
                Ok(u) => u,
                Err(e) => return auth_error(&e, "This password reset has expired. Return to sign in and request a new code."),
            };
            let user_id = user.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let email = user.get("email").and_then(|v| v.as_str()).map(normalize_account_email).unwrap_or(address.clone());
            let password = field("password");
            let code = field("recoveryCode");
            let mut key = None;
            if !code.trim().is_empty() {
                let wrap = match import_recovery_code(code.trim()) {
                    Ok(w) => w,
                    Err(_) => return err_json("That recovery code couldn’t unlock your notes. Check the code and try again."),
                };
                let env = match client.get_recovery_code(&token, &user_id) {
                    Ok(Some(w)) => w,
                    Ok(None) => return err_json("That recovery code couldn’t unlock your notes. Check the code and try again."),
                    Err(_) => return err_json("Couldn’t check your recovery code. Check your connection and try again."),
                };
                let owner_ctx = format!("noticas.recovery.v1:{user_id}");
                match open_workspace_key(&env, &wrap, &owner_ctx).or_else(|_| open_workspace_key(&env, &wrap, "noticas.recovery.v1")) {
                    Ok(k) => key = Some(k),
                    Err(_) => return err_json("That recovery code couldn’t unlock your notes. Check the code and try again."),
                }
            }
            let account_only = step.get("accountOnly").and_then(|v| v.as_bool()).unwrap_or(false);
            if key.is_none() && !account_only {
                return err_json("Enter your recovery code or choose to reset sign-in only.");
            }
            let derived = derive_account_keys(&email, &password);
            let mut payload = json!({ "password": derived.credential });
            if let Some(k) = &key {
                let ctx = format!("noticas.password.v1:{email}");
                let sealed = match seal_workspace_key(k, &derived.wrapping_key, &ctx) {
                    Ok(s) => s,
                    Err(e) => return err_json(&e.to_string()),
                };
                payload["data"] = json!({ "noticas_password_key": sealed, "noticas_password_email": email });
            }
            if let Err(e) = client.update_user(&token, &payload) {
                return auth_error(&e, "This password reset has expired. Return to sign in and request a new code.");
            }
            let _ = client.sign_out(&token);
            let notice = if key.is_some() {
                "Password updated. Sign in with your new password."
            } else {
                "Your sign-in password changed. To recover your notes, reset your password from a device that can still open them or use your recovery code."
            };
            json!({ "ok": true, "notice": notice, "email": email }).to_string()
        }
        // sharedListsAtStake: what "Delete account and start over" takes with it, as the server counts it.
        "shared_stake" => {
            let session = step.get("session").cloned().unwrap_or(Value::Null);
            match client.rpc(&session_token(&session), "noticas_account_shared_lists", &json!({})) {
                Ok(v) => {
                    let row = if v.is_array() { v.get(0).cloned().unwrap_or(Value::Null) } else { v };
                    if row.is_object() { json!({ "ok": true, "stake": row }).to_string() } else { json!({ "ok": true }).to_string() }
                }
                Err(_) => json!({ "ok": true }).to_string(),
            }
        }
        "start_over" => {
            let session = step.get("session").cloned().unwrap_or(Value::Null);
            let token = session_token(&session);
            match client.invoke_function(&token, "delete-account", &json!({})) {
                Ok(resp) if resp.get("deleted").and_then(|v| v.as_bool()) == Some(true) => {
                    json!({ "ok": true, "notice": "Your Noticas account was deleted.", "email": address }).to_string()
                }
                Ok(_) => err_json(FAILED),
                Err(e) => auth_error(&e, FAILED),
            }
        }
        "discard" => {
            let session = step.get("session").cloned().unwrap_or(Value::Null);
            let token = session_token(&session);
            if !token.is_empty() {
                let _ = client.sign_out(&token);
            }
            json!({ "ok": true }).to_string()
        }
        other => err_json(&format!("Unknown step: {other}")),
    }
}

/// claimAccount: whoever proved the address saves their password and keys on it, unless it already opens with this
/// password, then the account opens here as a sign-in does.
#[allow(clippy::too_many_arguments)]
fn claim_and_sign_in(
    storage_dir: &str, supabase_url: &str, pub_key: &str, client: &SupabaseClient,
    session: &Value, user: &Value, address: &str, password: &str,
) -> String {
    let token = session.get("access_token").and_then(|v| v.as_str()).unwrap_or("");
    let derived = derive_account_keys(address, password);
    let meta = user.get("user_metadata");
    let opens = meta
        .and_then(|m| m.get("noticas_password_key"))
        .and_then(|v| v.as_str())
        .map(|env| {
            let pw_email = meta
                .and_then(|m| m.get("noticas_password_email"))
                .and_then(|v| v.as_str())
                .map(normalize_account_email)
                .unwrap_or_else(|| address.to_string());
            open_workspace_key(env, &derived.wrapping_key, &format!("noticas.password.v1:{pw_email}")).is_ok()
        })
        .unwrap_or(false);
    if !opens {
        let (credential, mut data) = match new_account_metadata(address, password) {
            Ok(v) => v,
            Err(e) => return err_json(&e),
        };
        data["noticas_name"] = Value::Null;
        if let Err(e) = client.update_user(token, &json!({ "password": credential, "data": data })) {
            return auth_error(&e, "Couldn’t finish creating your account. Check your connection and try again.");
        }
    }
    let _ = client.sign_out(token);
    let result = sign_in_impl(storage_dir, supabase_url, pub_key, address, password);
    let ok = serde_json::from_str::<Value>(&result).ok().and_then(|v| v.get("ok").and_then(|b| b.as_bool())).unwrap_or(false);
    if ok {
        return result;
    }
    // The password is saved, so signing in works even though the account couldn't open here.
    json!({ "ok": true, "signedIn": false, "notice": "Email verified. Sign in to open your workspace.", "email": address }).to_string()
}

/// Where an account's unsynced copy waits after signing out, as the web keeps it: it syncs when that account
/// signs in here again.
struct KeptPaths {
    workspace: PathBuf,
    images: PathBuf,
    uploads: PathBuf,
}

fn kept_paths(dir: &Path, account_id: &str) -> KeptPaths {
    KeptPaths {
        workspace: dir.join(format!("kept-{account_id}.json")),
        images: dir.join(format!("kept-{account_id}-images")),
        uploads: dir.join(format!("kept-{account_id}-uploads.json")),
    }
}

fn remove_kept_paths(kept: &KeptPaths) {
    let _ = fs::remove_file(&kept.workspace);
    let _ = fs::remove_dir_all(&kept.images);
    let _ = fs::remove_file(&kept.uploads);
}

fn sign_out_impl(storage_dir: &str, supabase_url: &str, pub_key: &str) -> String {
    let dir = dir_path(storage_dir);
    let _round = begin_long();
    let _store = hold(&STORE_LOCK);
    if let Some(acc) = read_account(&dir) {
        if let Some(tok) = acc.session.get("access_token").and_then(|v| v.as_str()) {
            if !supabase_url.is_empty() {
                let client = SupabaseClient::new(supabase_url, pub_key);
                let _ = client.sign_out(tok);
            }
        }
        // Unsent changes, queued image uploads, or an unreadable copy are kept for the next sign-in to this account.
        let unsent = read_local_store(&dir).is_some_and(|s| s.pending)
            || local_unreadable().is_some()
            || crate::images::waiting(&dir) > 0;
        if is_uuid_lower(&acc.id) && unsent {
            let kept = kept_paths(&dir, &acc.id);
            let _ = fs::remove_dir_all(&kept.images);
            let _ = fs::remove_file(&kept.uploads);
            if fs::rename(dir.join("workspace.json"), &kept.workspace).is_ok() {
                let _ = fs::rename(dir.join("images"), &kept.images);
                let _ = fs::rename(crate::images::queue_path(&dir), &kept.uploads);
            }
        }
        crate::conflict::clear(&dir, &acc.id);
    }
    crate::conflict::clear(&dir, "");
    let _ = fs::remove_file(dir.join("account.json"));
    let _ = fs::remove_file(dir.join("workspace.json"));
    invalidate_store_cache(&dir);
    let _ = fs::remove_file(dir.join("reminders_published"));
    crate::images::forget(&dir);
    let _ = fs::remove_dir_all(dir.join("images"));
    set_local_unreadable(None);
    set_sync_trouble(None);
    if let Ok(mut v) = NEWER_CLOUD.lock() {
        *v = None;
    }
    json!({ "ok": true, "signedIn": false }).to_string()
}

fn ensure_valid_token(dir: &Path, client: &SupabaseClient, acc: &mut AccountState) -> Result<String, String> {
    valid_token(dir, client, acc, false)
}

/// The session's access token, refreshed first when it is about to run out, or when `force`: the server turned it
/// down before its time.
fn valid_token(dir: &Path, client: &SupabaseClient, acc: &mut AccountState, force: bool) -> Result<String, String> {
    let sess_str = serde_json::to_string(&acc.session).unwrap_or_default();
    trust_saved_session(Some(&sess_str));
    let now_sec = now_unix_ms() / 1000;
    let exp_sec = acc.session.get("expires_at").and_then(|v| v.as_i64()).unwrap_or(0);
    if force || (exp_sec > 0 && exp_sec <= now_sec + 90) {
        if let Some(rt) = acc.session.get("refresh_token").and_then(|v| v.as_str()).map(|s| s.to_string()) {
            match client.refresh_token(&rt) {
                Ok(refreshed) => {
                    let _ = update_account(dir, acc, |a| a.session = refreshed.clone());
                }
                Err(e) if e.is_unreachable() => return Err("offline".to_string()),
                Err(_) => return Err("Session expired. Sign in again.".to_string()),
            }
        }
    }
    let tok = acc
        .session
        .get("access_token")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    noticas_core::crypto::trust_session_token(&tok);
    Ok(tok)
}

fn sync_impl(storage_dir: &str, supabase_url: &str, pub_key: &str) -> String {
    let dir = dir_path(storage_dir);
    let Some(mut acc) = read_account(&dir) else {
        return open_local_impl(storage_dir, false);
    };
    if supabase_url.is_empty() {
        return open_local_impl(storage_dir, true);
    }
    let ws_key = match workspace_key_of(&acc) {
        Ok(k) => k,
        Err(e) => return err_json(&e),
    };
    let client = SupabaseClient::new(supabase_url, pub_key);
    let mut token = match ensure_valid_token(&dir, &client, &mut acc) {
        Ok(t) => t,
        Err(e) if e == "offline" => {
            let store = read_local_store_locked(&dir).unwrap_or_else(|| LocalStore {
                workspace: initial_state(Some(&acc.id)),
                revision: None,
                generation: 0,
                pending: false,
                base: None,
                shared_lists: HashMap::new(),
                shared_categories: HashMap::new(),
                stamp: Default::default(),
            });
            return ok_board_response(&dir, &store, Some(&acc), "offline");
        }
        Err(_) => {
            set_sync_trouble(Some((SESSION_ENDED.to_string(), true)));
            let store = read_local_store_locked(&dir).unwrap_or_else(|| LocalStore {
                workspace: initial_state(Some(&acc.id)),
                revision: None,
                generation: 0,
                pending: false,
                base: None,
                shared_lists: HashMap::new(),
                shared_categories: HashMap::new(),
                stamp: Default::default(),
            });
            return ok_board_response(&dir, &store, Some(&acc), "error");
        }
    };

    let now = trusted_stamp(now_unix_ms());
    let _round = begin_long();
    let read = read_for_long(&dir);
    if read.is_none() && local_unreadable().is_some() {
        // Nothing is synced while this device's copy can't be read: a fresh workspace would overwrite it.
        let blank = LocalStore {
            workspace: initial_state(Some(&acc.id)),
            revision: None,
            generation: 0,
            pending: false,
            base: None,
            shared_lists: HashMap::new(),
            shared_categories: HashMap::new(),
            stamp: Default::default(),
        };
        return ok_board_response(&dir, &blank, Some(&acc), "error");
    }
    let mut store = read.unwrap_or_else(|| LocalStore {
        workspace: initial_state(Some(&acc.id)),
        revision: None,
        generation: 0,
        pending: false,
        base: None,
        shared_lists: HashMap::new(),
        shared_categories: HashMap::new(),
        stamp: Default::default(),
    });

    // Snapshot local shared-list tasks and shared-category edits BEFORE syncing the personal workspace row
    // (which strips shared list tasks via split_board).
    let local_shared_snap = sharing::capture_local_shared_snapshot(&store.workspace);

    // 1. Sync personal workspace row (with 3-way merge on concurrent edits)
    let mut first = sync_workspace_row(&acc, &ws_key, &client, &token, &mut store, now);
    if matches!(first, Err(SyncRowError::Unauthorized)) {
        // Turned down before its time: the session is refreshed once and the sync tried again.
        match valid_token(&dir, &client, &mut acc, true) {
            Ok(t) => {
                token = t;
                first = sync_workspace_row(&acc, &ws_key, &client, &token, &mut store, now);
            }
            Err(e) if e == "offline" => first = Err(SyncRowError::Offline),
            Err(_) => first = Err(SyncRowError::Unauthorized),
        }
    }
    match first {
        Ok(()) => {
            crate::conflict::clear(&dir, &acc.id);
            set_sync_trouble(None);
        }
        Err(SyncRowError::Offline) => {
            return ok_board_response(&dir, &store, Some(&acc), "offline");
        }
        Err(SyncRowError::ServerDown) => {
            return ok_board_response(&dir, &store, Some(&acc), "unavailable");
        }
        Err(SyncRowError::Unauthorized) => {
            set_sync_trouble(Some((SESSION_ENDED.to_string(), true)));
            let _ = commit_store(&dir, &mut store);
            return ok_board_response(&dir, &store, Some(&acc), "error");
        }
        Err(SyncRowError::Fatal(msg)) => {
            set_sync_trouble(Some((msg, false)));
            let _ = commit_store(&dir, &mut store);
            return ok_board_response(&dir, &store, Some(&acc), "error");
        }
        Err(SyncRowError::Conflict(c)) => {
            // Choices made in an earlier round of the same review carry over.
            let mut c = *c;
            c.account_id = acc.id.clone();
            if let Some(prev) = crate::conflict::read(&dir, &acc.id) {
                c.choices = prev.choices;
            }
            crate::conflict::write(&dir, &c);
            // The shared lists wait for the workspace, as on the web.
            let _ = commit_store(&dir, &mut store);
            return ok_board_response(&dir, &store, Some(&acc), "conflict");
        }
    }

    // 2. Hydrate shared categories & shared lists (and save any modified shared lists / categories)
    let (shared_dirty, confirmed_lists) = sharing::hydrate_and_sync_shared_with_confirmed(
        &dir,
        &acc,
        &ws_key,
        &client,
        &token,
        &mut store,
        &local_shared_snap,
        now,
    );
    if shared_dirty {
        store.pending = true;
        let _ = sync_workspace_row(&acc, &ws_key, &client, &token, &mut store, now);
    }
    // 2b. The owner's upkeep of the lists it shares.
    if sharing::owner_upkeep(&dir, &acc, &ws_key, &client, &token, &mut store, now) {
        store.pending = true;
        let _ = sync_workspace_row(&acc, &ws_key, &client, &token, &mut store, now);
    }

    // 3. Publish reminder schedule RPC, only when it differs from the last one published from here.
    if let Some(ref rev) = store.revision {
        let mut planned = Vec::new();
        for cat in &store.workspace.categories {
            for list in &cat.lists {
                for task in &list.tasks {
                    if task.done {
                        continue;
                    }
                    let Some(ref rem) = task.reminder else { continue };
                    let Some(due) = reminder_moment_ms(&rem.date, rem.time.as_deref()) else {
                        continue;
                    };
                    if due <= now {
                        continue;
                    }
                    let tstr = rem.time.as_deref().unwrap_or("");
                    let eid = reminder_entry_id(&task.id, &rem.date, tstr);
                    let payload = serde_json::to_vec(&json!({
                        "title": task.title,
                        "body": task.details.chars().take(120).collect::<String>(),
                        "task": task.id,
                        "date": rem.date,
                        "time": tstr,
                    }))
                    .unwrap_or_default();
                    planned.push((eid, due, payload));
                }
            }
        }
        let fingerprint = {
            use std::hash::{Hash, Hasher};
            let mut h = std::collections::hash_map::DefaultHasher::new();
            rev.hash(&mut h);
            planned.hash(&mut h);
            format!("{:016x}", h.finish())
        };
        let published = dir.join("reminders_published");
        if std::fs::read_to_string(&published).ok().as_deref() != Some(fingerprint.as_str()) {
            let entries: Vec<Value> = planned
                .iter()
                .filter_map(|(eid, due, payload)| {
                    seal_reminder(&ws_key, &acc.id, eid, *due, payload)
                        .ok()
                        .map(|sealed| json!({ "id": eid, "due": due, "payload": sealed }))
                })
                .collect();
            let sent = client.rpc(
                &token,
                "noticas_replace_reminder_schedule",
                &json!({ "p_revision": rev, "p_reminders": entries }),
            );
            // The server answers false when the workspace moved on meanwhile: the schedule is sent again next time.
            if matches!(sent, Ok(Value::Bool(true))) {
                let _ = write_atomic(&published, fingerprint.as_bytes());
            }
        }
    }

    // Commit before uploading/tidying pictures so any picture added during this sync is already on `store.workspace`
    // and stays queued instead of being treated as removed.
    let _ = commit_store(&dir, &mut store);

    // 4. Pictures still owed to the server.
    crate::images::upload_pending(&dir, &acc, &client, &token, &store.workspace);
    // 5. Once a day, the picture folders are tidied against the board.
    crate::images::collect(&dir, &acc, &client, &token, &store, &confirmed_lists, now);

    // Fold in any edits made while pictures were uploading or tidying.
    if hold(&JOURNAL).as_ref().is_some_and(|j| !j.is_empty()) {
        let _ = commit_store(&dir, &mut store);
    }
    // "Synced" only once this device's changes are in the cloud.
    ok_board_response(&dir, &store, Some(&acc), if store.pending { "pending" } else { "synced" })
}

pub(crate) enum SyncRowError {
    /// No connection.
    Offline,
    /// Connected, but the server isn't answering properly.
    ServerDown,
    /// The server turned the session down.
    Unauthorized,
    Fatal(String),
    /// This device and the cloud changed in ways that need the person (sync.js reviewCloud).
    Conflict(Box<crate::conflict::Conflict>),
}

/// A workspace from the cloud, or merged with it, keeps the category this device has open while that category is
/// still there (sync.js apply).
fn keep_choice(here: &Workspace, next: &mut Workspace) {
    if let Some(sel) = &here.selected_id {
        if next.categories.iter().any(|c| &c.id == sel) {
            next.selected_id = Some(sel.clone());
        }
    }
}

/// The workspace row holds shared lists only as pointers, so the copy that comes back from it has none of
/// their tasks. The device's copy keeps them: a shared list left empty here would read, at the next sync, as
/// every task deleted on this device, and be saved empty for everyone on it whenever the list couldn't be read
/// back in between (offline, a key not yet granted).
fn carry_shared_contents(prev: &Workspace, next: &mut Workspace) {
    let mut held: HashMap<&str, &List> = HashMap::new();
    for cat in &prev.categories {
        for list in &cat.lists {
            if let Some(sid) = list.shared_id.as_deref() {
                held.insert(sid, list);
            }
        }
    }
    let mut kept: Vec<String> = Vec::new();
    for cat in &mut next.categories {
        for list in &mut cat.lists {
            let Some(sid) = list.shared_id.clone() else { continue };
            if let Some(old) = held.get(sid.as_str()) {
                if list.tasks.is_empty() {
                    list.tasks = old.tasks.clone();
                }
                kept.push(sid);
            }
        }
    }
    for e in &prev.trash {
        if let Some(sid) = e.shared.as_deref() {
            if kept.iter().any(|k| k == sid) && !next.trash.iter().any(|n| n.shared.as_deref() == Some(sid) && n.entity == e.entity) {
                next.trash.push(e.clone());
            }
        }
    }
}

pub(crate) fn sync_workspace_row(
    acc: &AccountState,
    ws_key: &[u8; 32],
    client: &SupabaseClient,
    token: &str,
    store: &mut LocalStore,
    now: i64,
) -> Result<(), SyncRowError> {
    fn row_error(e: HttpError) -> SyncRowError {
        match e {
            HttpError::Unreachable(_) => SyncRowError::Offline,
            HttpError::Status { status: 500..=599, .. } => SyncRowError::ServerDown,
            HttpError::Status { status: 401, .. } => SyncRowError::Unauthorized,
            HttpError::Status { status, body } => SyncRowError::Fatal(format!("Sync error ({status}): {body}")),
        }
    }

    fn cant_encrypt() -> SyncRowError {
        SyncRowError::Fatal("Your changes couldn’t be encrypted, so they stay on this device for now.".to_string())
    }

    // Saving loses to another device's save at most a few times in a row; then the next sync tries again.
    for _ in 0..3 {
        // First only the cloud's revision, as sync.js remoteRevision: when it is the one this device holds, the
        // copy is neither downloaded nor decrypted. Nothing changed anywhere ends the check there; a change made
        // here goes straight up.
        let cloud_rev = client.get_workspace_revision(token, &acc.id).map_err(row_error)?;
        let known_newer = NEWER_CLOUD.lock().ok().and_then(|v| v.clone());
        if known_newer.is_some() && known_newer == cloud_rev {
            return Err(SyncRowError::Fatal(SYNC_PAUSED.to_string()));
        }
        if let (Some(crev), Some(lrev)) = (cloud_rev.as_deref(), store.revision.as_deref()) {
            if crev == lrev && !crev.is_empty() {
                if !store.pending {
                    return Ok(());
                }
                let mut local_split = split_board(&store.workspace).0;
                stamp_version(&mut local_split);
                let crev = crev.to_string();
                let new_rev = random_uuid();
                let next_gen = store.generation + 1;
                if let Ok(ct) = encrypt_workspace(ws_key, &acc.id, &new_rev, &local_split, next_gen) {
                    match client.update_workspace_row(token, &acc.id, &crev, &new_rev, &ct) {
                        Ok(true) => {
                            let mut to_upload = local_split;
                            carry_shared_contents(&store.workspace, &mut to_upload);
                            keep_choice(&store.workspace, &mut to_upload);
                            store.workspace = to_upload;
                            store.revision = Some(new_rev);
                            store.generation = next_gen;
                            store.pending = false;
                            store.base = None;
                            return Ok(());
                        }
                        // Another device saved in between: the full round below merges with its copy.
                        Ok(false) => {}
                        Err(e) => return Err(row_error(e)),
                    }
                } else {
                    return Err(cant_encrypt());
                }
            }
        }

        let cloud_row = client.get_workspace_row(token, &acc.id).map_err(row_error)?;

        match cloud_row {
            None => {
                let mut split_ws = split_board(&store.workspace).0;
                stamp_version(&mut split_ws);
                let new_rev = random_uuid();
                let next_gen = store.generation + 1;
                let ct = encrypt_workspace(ws_key, &acc.id, &new_rev, &split_ws, next_gen).map_err(|_| cant_encrypt())?;
                match client.insert_workspace_row(token, &acc.id, &new_rev, &ct) {
                    Ok(_) => {
                        store.revision = Some(new_rev);
                        store.generation = next_gen;
                        store.pending = false;
                        store.base = None;
                        return Ok(());
                    }
                    // Another device made the row first: its copy is read and merged at once.
                    Err(HttpError::Status { status: 409, .. }) => continue,
                    Err(e) => return Err(row_error(e)),
                }
            }
            Some(row) => {
                let crev = row.get("revision").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let cct = row.get("ciphertext").and_then(|v| v.as_str()).unwrap_or("");
                let (cws, cgen) = match decrypt_workspace_snapshot(ws_key, &acc.id, &crev, cct) {
                    Ok(v) => v,
                    Err(noticas_core::error::CoreError::NewerWorkspace) => {
                        if let Ok(mut v) = NEWER_CLOUD.lock() {
                            *v = Some(crev.clone());
                        }
                        return Err(SyncRowError::Fatal(SYNC_PAUSED.to_string()));
                    }
                    Err(e) => return Err(SyncRowError::Fatal(e.to_string())),
                };
                // A cloud copy older than one this device has seen is reviewed, not applied: newer tasks would look
                // deleted (sync.js: `record.pending || generation < record.generation` goes to reviewCloud).
                if !store.pending && cgen >= store.generation {
                    let mut cws = cws;
                    carry_shared_contents(&store.workspace, &mut cws);
                    keep_choice(&store.workspace, &mut cws);
                    store.workspace = cws;
                    store.revision = Some(crev);
                    store.generation = store.generation.max(cgen);
                    store.base = None;
                    return Ok(());
                } else {
                    let mut local_split = split_board(&store.workspace).0;
                    stamp_version(&mut local_split);
                    let to_upload = if store.revision.as_deref() == Some(crev.as_str()) {
                        local_split
                    } else {
                        // As the web's reviewCloud: a cloud copy older than one this device has seen is never merged
                        // (newer tasks would look deleted), nor one with no version both started from; and what
                        // can't be combined waits for the person instead of the cloud's copy replacing this device's.
                        let older = cgen < store.generation;
                        let base_ws = store
                            .base
                            .as_ref()
                            .map(|b| b.workspace.clone())
                            .or_else(|| store.revision.is_none().then(|| initial_state(Some(&acc.id))));
                        let outcome = match (&base_ws, older) {
                            (Some(b), false) => Some(merge_workspace(b, &local_split, &cws, &HashMap::new(), now)),
                            _ => None,
                        };
                        match outcome {
                            Some(MergeOutcome::Merged(m)) => m,
                            other => {
                                let (issues, limit) = match &other {
                                    Some(MergeOutcome::Issues(i)) => (Some(i.iter().map(crate::conflict::Issue::from).collect()), None),
                                    Some(MergeOutcome::Limit(l)) => (None, Some(l.clone())),
                                    _ => (None, None),
                                };
                                let complex = other.is_some() && issues.is_none() && limit.is_none();
                                return Err(SyncRowError::Conflict(Box::new(crate::conflict::Conflict {
                                    account_id: acc.id.clone(),
                                    revision: crev,
                                    generation: cgen,
                                    workspace: cws,
                                    older,
                                    first: store.revision.is_none(),
                                    complex,
                                    limit,
                                    issues,
                                    choices: HashMap::new(),
                                })));
                            }
                        }
                    };
                    let new_rev = random_uuid();
                    let next_gen = store.generation.max(cgen) + 1;
                    let ct = encrypt_workspace(ws_key, &acc.id, &new_rev, &to_upload, next_gen).map_err(|_| cant_encrypt())?;
                    match client.update_workspace_row(token, &acc.id, &crev, &new_rev, &ct) {
                        Ok(true) => {
                            let mut to_upload = to_upload;
                            carry_shared_contents(&store.workspace, &mut to_upload);
                            keep_choice(&store.workspace, &mut to_upload);
                            store.workspace = to_upload;
                            store.revision = Some(new_rev);
                            store.generation = next_gen;
                            store.pending = false;
                            store.base = None;
                            return Ok(());
                        }
                        // Another device saved in between: its copy is read and merged at once (sync.js retries).
                        Ok(false) => continue,
                        Err(e) => return Err(row_error(e)),
                    }
                }
            }
        }
    }
    Ok(())
}

fn generate_recovery_code_impl(storage_dir: &str, supabase_url: &str, pub_key: &str) -> String {
    let dir = dir_path(storage_dir);
    let Some(mut acc) = read_account(&dir) else {
        return err_json("Sign in first.");
    };
    let ws_key = match workspace_key_of(&acc) {
        Ok(k) => k,
        Err(e) => return err_json(&e),
    };
    let code = new_recovery_code();
    let wrap = match import_recovery_code(&code) {
        Ok(w) => w,
        Err(e) => return err_json(&e.to_string()),
    };
    let ctx = format!("noticas.recovery.v1:{}", acc.id);
    let sealed = match seal_workspace_key(&ws_key, &wrap, &ctx) {
        Ok(s) => s,
        Err(e) => return err_json(&e.to_string()),
    };
    if !supabase_url.is_empty() {
        let client = SupabaseClient::new(supabase_url, pub_key);
        let token = match ensure_valid_token(&dir, &client, &mut acc) {
            Ok(t) => t,
            Err(e) => return err_json(&e),
        };
        if let Err(e) = client.save_recovery_code(&token, &acc.id, &sealed) {
            return err_json(&format!("Could not save recovery key: {e:?}"));
        }
    }
    json!({ "ok": true, "code": code }).to_string()
}

fn recover_account_impl(
    storage_dir: &str,
    supabase_url: &str,
    pub_key: &str,
    email: &str,
    code: &str,
    new_password: &str,
) -> String {
    let dir = dir_path(storage_dir);
    let address = normalize_account_email(email);
    if address.is_empty() || new_password.len() < 8 {
        return err_json("Enter your email and a new password of at least 8 characters.");
    }
    let wrap = match import_recovery_code(code) {
        Ok(w) => w,
        Err(_) => return err_json("Invalid recovery code."),
    };
    let Some(mut acc) = read_account(&dir) else {
        return err_json("Sign in with your recovery link first, then apply the recovery code.");
    };
    let mut rec_env = String::new();
    if !supabase_url.is_empty() {
        let client = SupabaseClient::new(supabase_url, pub_key);
        if let Ok(token) = ensure_valid_token(&dir, &client, &mut acc) {
            if let Ok(Some(w)) = client.get_recovery_code(&token, &acc.id) {
                rec_env = w;
            }
        }
    }
    if rec_env.is_empty() {
        rec_env = acc
            .session
            .get("user")
            .and_then(|u| u.get("user_metadata"))
            .and_then(|m| m.get("noticas_recovery_key"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
    }
    let owner_ctx = format!("noticas.recovery.v1:{}", acc.id);
    let ws_key = match open_workspace_key(&rec_env, &wrap, &owner_ctx)
        .or_else(|_| open_workspace_key(&rec_env, &wrap, "noticas.recovery.v1"))
    {
        Ok(k) => k,
        Err(_) => return err_json("Recovery code did not unlock this account."),
    };
    let derived = derive_account_keys(&address, new_password);
    let ctx = format!("noticas.password.v1:{address}");
    let new_pw_env = match seal_workspace_key(&ws_key, &derived.wrapping_key, &ctx) {
        Ok(s) => s,
        Err(e) => return err_json(&e.to_string()),
    };
    if !supabase_url.is_empty() {
        let client = SupabaseClient::new(supabase_url, pub_key);
        if let Ok(token) = ensure_valid_token(&dir, &client, &mut acc) {
            let _ = client.update_user(
                &token,
                &json!({
                    "password": derived.credential,
                    "data": { "noticas_password_key": new_pw_env, "noticas_password_email": address }
                }),
            );
        }
    }
    acc.workspace_key_b64 = base64url(&*ws_key);
    let _ = write_account(&dir, &acc);
    json!({ "ok": true }).to_string()
}

fn share_action_impl(storage_dir: &str, supabase_url: &str, pub_key: &str, action_json: &str) -> String {
    let dir = dir_path(storage_dir);
    let action: Value = match serde_json::from_str(action_json) {
        Ok(v) => v,
        Err(e) => return err_json(&format!("Invalid share action: {e}")),
    };
    let Some(mut acc) = read_account(&dir) else {
        return err_json("Sign in to manage sharing.");
    };
    if supabase_url.is_empty() {
        return err_json("Sharing is available in signed-in accounts.");
    }
    let ws_key = match workspace_key_of(&acc) {
        Ok(k) => k,
        Err(e) => return err_json(&e),
    };
    let client = SupabaseClient::new(supabase_url, pub_key);
    let token = match ensure_valid_token(&dir, &client, &mut acc) {
        Ok(t) => t,
        Err(e) => return err_json(&e),
    };
    let kind = action.get("type").and_then(|v| v.as_str()).unwrap_or("");
    if kind == "account_recovery_status" {
        // `known` says the server answered; the board's reminder (recovery-reminder.js) needs to be sure there is none.
        let found = client.get_recovery_code(&token, &acc.id);
        let has = found.as_ref().ok().and_then(|f| f.as_ref()).is_some();
        let created_at = client
            .get_user(&token)
            .ok()
            .and_then(|u| u.get("created_at").and_then(|v| v.as_str()).map(str::to_string))
            .unwrap_or_default();
        return json!({ "ok": true, "hasRecoveryCode": has, "known": found.is_ok(), "createdAt": created_at }).to_string();
    }
    if kind == "account_set_name" {
        let raw_name = action.get("name").and_then(|v| v.as_str()).unwrap_or("");
        let Some(trimmed) = noticas_core::crypto::account_name(raw_name) else {
            return err_json("Use a name of up to 50 characters, without links, email addresses or phone numbers.");
        };
        if let Err(e) = client.update_user(&token, &json!({ "data": { "noticas_name": trimmed } })) {
            if e.is_unreachable() {
                return err_json("Connect to the internet to save your name.");
            }
            return err_json("Couldn’t save your name. Try again.");
        }
        let _ = update_account(&dir, &mut acc, |a| {
            if let Some(user_obj) = a.session.get_mut("user").and_then(|v| v.as_object_mut()) {
                let meta = user_obj.entry("user_metadata").or_insert_with(|| json!({}));
                if let Some(m) = meta.as_object_mut() {
                    m.insert("noticas_name".to_string(), Value::String(trimmed.clone()));
                }
            }
        });
        let store = read_local_store_locked(&dir).unwrap_or_else(|| LocalStore {
            workspace: initial_state(Some(&acc.id)),
            revision: None,
            generation: 0,
            pending: false,
            base: None,
            shared_lists: HashMap::new(),
            shared_categories: HashMap::new(),
            stamp: Default::default(),
        });
        return ok_board_response(&dir, &store, Some(&acc), "synced");
    }
    if kind == "account_change_password" {
        let current_pw = action.get("currentPassword").and_then(|v| v.as_str()).unwrap_or("");
        let new_pw = action.get("newPassword").and_then(|v| v.as_str()).unwrap_or("");
        let n = new_pw.chars().count();
        if n < 15 {
            return err_json(&format!("Use at least 15 characters. This one has {n}."));
        }
        let pw_email = password_email_of(&acc);
        let old_derived = derive_account_keys(&pw_email, current_pw);
        if let Err(e) = client.sign_in_with_password(&pw_email, &old_derived.credential) {
            if e.is_unreachable() {
                return err_json("Couldn’t change your password. Check your connection and try again.");
            }
            return err_json("Incorrect password.");
        }
        let address = normalize_account_email(&acc.email);
        let new_derived = derive_account_keys(&address, new_pw);
        let ctx = format!("noticas.password.v1:{address}");
        let new_sealed = match seal_workspace_key(&ws_key, &new_derived.wrapping_key, &ctx) {
            Ok(s) => s,
            Err(e) => return err_json(&e.to_string()),
        };
        if client.update_user(
            &token,
            &json!({
                "password": new_derived.credential,
                "current_password": old_derived.credential,
                "data": { "noticas_password_key": new_sealed, "noticas_password_email": address }
            }),
        ).is_err() {
            return err_json("Couldn’t change your password. Check your connection and try again.");
        }
        if let Ok(fresh) = client.sign_in_with_password(&address, &new_derived.credential) {
            let _ = update_account(&dir, &mut acc, |a| a.session = fresh.clone());
        }
        return json!({ "ok": true }).to_string();
    }
    // Recovery code: made here and shown first, saved only once the person says they kept it.
    if kind == "recovery_prepare" {
        let code = new_recovery_code();
        let wrap = match import_recovery_code(&code) {
            Ok(w) => w,
            Err(_) => return err_json("Couldn’t create a recovery code. Sign in again on this device and try again."),
        };
        let ctx = format!("noticas.recovery.v1:{}", acc.id);
        return match seal_workspace_key(&ws_key, &wrap, &ctx) {
            Ok(envelope) => json!({ "ok": true, "code": code, "envelope": envelope }).to_string(),
            Err(_) => err_json("Couldn’t create a recovery code. Sign in again on this device and try again."),
        };
    }
    if kind == "recovery_save" {
        let envelope = action.get("envelope").and_then(|v| v.as_str()).unwrap_or("");
        return match client.save_recovery_code(&token, &acc.id, envelope) {
            Ok(()) => json!({ "ok": true }).to_string(),
            Err(_) => err_json("Couldn’t save your recovery code. Check your connection and try again."),
        };
    }
    // Resetting from Settings: the code goes out first, so a failure leaves the person signed in.
    if kind == "account_reset_password" {
        let email = normalize_account_email(&acc.email);
        if let Err(e) = client.auth_post("/auth/v1/recover", &json!({ "email": email })) {
            let limited = matches!(&e, HttpError::Status { status: 429, .. });
            return err_json(if limited { "Too many requests. Wait a moment and try again." }
                else { "Couldn’t change your password. Check your connection and try again." });
        }
        let out = sign_out_impl(storage_dir, supabase_url, pub_key);
        let mut v: Value = serde_json::from_str(&out).unwrap_or_else(|_| json!({ "ok": true, "signedIn": false }));
        v["pendingCode"] = json!(email);
        return v.to_string();
    }
    // The email change (auth.js requestEmailChange): the sign-in credential and the password envelope come from the
    // address, so the new one's are made first and saved once both codes are confirmed.
    if kind == "email_change_request" {
        let current = normalize_account_email(&acc.email);
        let next = normalize_account_email(action.get("email").and_then(|v| v.as_str()).unwrap_or(""));
        let password = action.get("password").and_then(|v| v.as_str()).unwrap_or("");
        if next == current {
            return err_json("Enter a different email from your current one.");
        }
        let pw_email = password_email_of(&acc);
        let derived = derive_account_keys(&pw_email, password);
        if let Err(e) = client.sign_in_with_password(&pw_email, &derived.credential) {
            if e.is_unreachable() {
                return err_json("Couldn’t change your email. Check your connection and try again.");
            }
            return err_json("Incorrect password.");
        }
        let next_derived = derive_account_keys(&next, password);
        let sealed = match seal_workspace_key(&ws_key, &next_derived.wrapping_key, &format!("noticas.password.v1:{next}")) {
            Ok(s) => s,
            Err(e) => return err_json(&e.to_string()),
        };
        if let Err(e) = client.update_user(&token, &json!({ "email": next, "data": { "noticas_password_email": pw_email } })) {
            let limited = matches!(&e, HttpError::Status { status: 429, .. });
            return err_json(if limited { "Too many requests. Wait a moment and try again." }
                else { "Couldn’t change your email. Check your connection and try again." });
        }
        return json!({ "ok": true, "pending": {
            "current": current, "email": next, "currentPassword": derived.credential,
            "credentials": { "password": next_derived.credential,
                "data": { "noticas_password_key": sealed, "noticas_password_email": next } },
            "confirmed": []
        } }).to_string();
    }
    if kind == "email_change_confirm" {
        let mut pending = action.get("pending").cloned().unwrap_or(Value::Null);
        let codes = action.get("codes").cloned().unwrap_or(Value::Null);
        let current = pending.get("current").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let next = pending.get("email").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let mut confirmed: Vec<String> = pending.get("confirmed").and_then(|v| v.as_array())
            .map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()).unwrap_or_default();
        let answer = |pending: &Value, error: Option<&str>| {
            let mut v = json!({ "ok": error.is_none(), "pending": pending });
            if let Some(e) = error { v["error"] = json!(e); }
            v.to_string()
        };
        for address in [current.clone(), next.clone()] {
            if confirmed.contains(&address) { continue; }
            let code = codes.get(&address).and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
            match client.auth_post("/auth/v1/verify", &json!({ "type": "email_change", "email": address, "token": code })) {
                Ok(_) => {
                    confirmed.push(address.clone());
                    pending["confirmed"] = json!(confirmed);
                }
                Err(e) => {
                    let msg = if matches!(&e, HttpError::Status { status: 429, .. }) { "Too many requests. Wait a moment and try again." }
                        else if e.is_unreachable() { "Couldn’t change your email. Check your connection and try again." }
                        else { "This code is incorrect or has expired. Check the code or request a new one." };
                    return answer(&pending, Some(msg));
                }
            }
        }
        let user = match client.get_user(&token) {
            Ok(u) => u,
            Err(_) => return answer(&pending, Some("Sign in again before changing your email.")),
        };
        if user.get("email").and_then(|v| v.as_str()).map(normalize_account_email).as_deref() != Some(next.as_str()) {
            return answer(&pending, Some("Couldn’t change your email. Check your connection and try again."));
        }
        let _ = update_account(&dir, &mut acc, |a| {
            a.email = next.clone();
            if let Some(obj) = a.session.as_object_mut() {
                obj.insert("user".into(), user.clone());
            }
        });
        let mut payload = pending.get("credentials").cloned().unwrap_or(json!({}));
        payload["current_password"] = pending.get("currentPassword").cloned().unwrap_or(Value::Null);
        if client.update_user(&token, &payload).is_err() {
            let mut v: Value = serde_json::from_str(&answer(&pending, Some("Couldn’t change your email. Check your connection and try again."))).unwrap();
            v["unfinished"] = json!(true);
            return v.to_string();
        }
        let cred = payload.get("password").and_then(|v| v.as_str()).unwrap_or("").to_string();
        if let Ok(fresh) = client.sign_in_with_password(&next, &cred) {
            let _ = update_account(&dir, &mut acc, |a| a.session = fresh.clone());
        }
        return json!({ "ok": true, "email": next }).to_string();
    }
    // The email changed but its sign-in details weren't saved: the password opens the envelope for the old address.
    if kind == "email_change_finish" {
        let password = action.get("password").and_then(|v| v.as_str()).unwrap_or("");
        let user = match client.get_user(&token) {
            Ok(u) => u,
            Err(_) => return err_json("Sign in again before changing your email."),
        };
        let email = user.get("email").and_then(|v| v.as_str()).map(normalize_account_email).unwrap_or_default();
        let meta = user.get("user_metadata");
        let previous = meta.and_then(|m| m.get("noticas_password_email")).and_then(|v| v.as_str())
            .map(normalize_account_email).unwrap_or_else(|| email.clone());
        if previous == email {
            return json!({ "ok": true }).to_string();
        }
        let derived = derive_account_keys(&previous, password);
        let envelope = meta.and_then(|m| m.get("noticas_password_key")).and_then(|v| v.as_str()).unwrap_or("");
        let key = match open_workspace_key(envelope, &derived.wrapping_key, &format!("noticas.password.v1:{previous}")) {
            Ok(k) => k,
            Err(_) => return err_json("Incorrect password."),
        };
        let next_derived = derive_account_keys(&email, password);
        let sealed = match seal_workspace_key(&key, &next_derived.wrapping_key, &format!("noticas.password.v1:{email}")) {
            Ok(s) => s,
            Err(e) => return err_json(&e.to_string()),
        };
        if client.update_user(&token, &json!({ "password": next_derived.credential, "current_password": derived.credential,
            "data": { "noticas_password_key": sealed, "noticas_password_email": email } })).is_err() {
            return err_json("Couldn’t change your email. Check your connection and try again.");
        }
        let fresh = client.sign_in_with_password(&email, &next_derived.credential).ok();
        let _ = update_account(&dir, &mut acc, |a| {
            a.email = email.clone();
            if let Some(ref s) = fresh {
                a.session = s.clone();
            }
        });
        return json!({ "ok": true, "email": email }).to_string();
    }
    // Whether the email changed without its sign-in details (emailChangeUnfinished).
    if kind == "account_email_status" {
        let Ok(user) = client.get_user(&token) else { return err_json("offline"); };
        let email = user.get("email").and_then(|v| v.as_str()).map(normalize_account_email).unwrap_or_default();
        let meta = user.get("user_metadata");
        let has_key = meta.and_then(|m| m.get("noticas_password_key")).is_some();
        let previous = meta.and_then(|m| m.get("noticas_password_email")).and_then(|v| v.as_str())
            .map(normalize_account_email).unwrap_or_else(|| email.clone());
        if !email.is_empty() && email != acc.email {
            let _ = update_account(&dir, &mut acc, |a| a.email = email.clone());
        }
        return json!({ "ok": true, "email": email, "unfinished": has_key && previous != email }).to_string();
    }
    if kind == "account_delete" {
        let pw = action.get("password").and_then(|v| v.as_str()).unwrap_or("");
        let pw_email = password_email_of(&acc);
        let derived = derive_account_keys(&pw_email, pw);
        let fresh = match client.sign_in_with_password(&pw_email, &derived.credential) {
            Ok(s) => s,
            Err(e) if e.is_unreachable() => return err_json("Couldn’t delete your account. Check your connection and try again."),
            Err(_) => return err_json("Incorrect password."),
        };
        let fresh_tok = fresh
            .get("access_token")
            .and_then(|v| v.as_str())
            .unwrap_or(&token);
        match client.invoke_function(fresh_tok, "delete-account", &json!({})) {
            Ok(resp) if resp.get("deleted").and_then(|v| v.as_bool()) == Some(true) => {
                let _store = hold(&STORE_LOCK);
                crate::conflict::clear(&dir, &acc.id);
                crate::conflict::clear(&dir, "");
                remove_kept_paths(&kept_paths(&dir, &acc.id));
                let _ = fs::remove_file(dir.join("account.json"));
                let _ = fs::remove_file(dir.join("workspace.json"));
                invalidate_store_cache(&dir);
                let _ = fs::remove_file(dir.join("reminders_published"));
                crate::images::forget(&dir);
                let _ = fs::remove_dir_all(dir.join("images"));
                set_local_unreadable(None);
                set_sync_trouble(None);
                if let Ok(mut v) = NEWER_CLOUD.lock() {
                    *v = None;
                }
                return json!({ "ok": true, "signedIn": false }).to_string();
            }
            Ok(_) => return err_json("Could not delete account. Please try again."),
            Err(e) => return err_json(&format!("Could not delete account: {e:?}")),
        }
    }
    let _round = begin_long();
    let mut store = read_for_long(&dir).unwrap_or_else(|| LocalStore {
        workspace: initial_state(Some(&acc.id)),
        revision: None,
        generation: 0,
        pending: false,
        base: None,
        shared_lists: HashMap::new(),
        shared_categories: HashMap::new(),
        stamp: Default::default(),
    });
    let res = sharing::execute_share_action(&dir, &acc, &ws_key, &client, &token, &mut store, &action);
    let action_ok = serde_json::from_str::<Value>(&res)
        .ok()
        .and_then(|v| v.get("ok").and_then(|b| b.as_bool()))
        .unwrap_or(false);
    if action_ok {
        let _ = commit_store(&dir, &mut store);
    }
    res
}

/// Keeps a picture on this device as a new image, encrypted with a key of its own, and returns its reference. It is
/// uploaded once the workspace refers to it.
fn store_image(storage_dir: &str, jpeg_bytes: &[u8], width: i32, height: i32) -> Result<ImageRef, String> {
    let dir = dir_path(storage_dir);
    if read_local_store_locked(&dir).is_none() {
        return Err("No workspace open.".to_string());
    }
    let img = ImageRef {
        id: random_uuid(),
        key: base64url(&*new_workspace_key()),
        width: width.max(1) as u32,
        height: height.max(1) as u32,
    };
    let enc = encrypt_image(&img, jpeg_bytes).map_err(|e| e.to_string())?;
    let img_path = dir.join("images").join(format!("{}.bin", img.id));
    write_atomic(&img_path, &enc)?;
    Ok(img)
}

/// An edited picture, kept as a new image that the app then puts in the old one's place with `task.images`: a
/// picture never changes once stored.
fn store_image_impl(storage_dir: &str, jpeg_bytes: &[u8], width: i32, height: i32) -> String {
    match store_image(storage_dir, jpeg_bytes, width, height) {
        Ok(img) => json!({ "ok": true, "image": img }).to_string(),
        Err(e) => err_json(&e),
    }
}

fn attach_image_impl(
    storage_dir: &str,
    supabase_url: &str,
    pub_key: &str,
    task_id: &str,
    jpeg_bytes: &[u8],
    width: i32,
    height: i32,
    now_ms: i64,
) -> String {
    let img = match store_image(storage_dir, jpeg_bytes, width, height) {
        Ok(img) => img,
        Err(e) => return err_json(&e),
    };

    // The picture goes up with the sync that follows, from the queue the change below adds it to, and again at
    // each sync until the server has it. Using `"add"` appends atomically under STORE_LOCK and on replay.
    let _ = (supabase_url, pub_key);

    let act = json!({
        "type": "task.images",
        "id": task_id,
        "add": img,
    });
    transition_impl(storage_dir, &act.to_string(), now_ms)
}

fn load_image_impl(
    storage_dir: &str,
    supabase_url: &str,
    pub_key: &str,
    list_shared_id: &str,
    image_ref_json: &str,
) -> Vec<u8> {
    let img: ImageRef = match serde_json::from_str(image_ref_json) {
        Ok(i) => i,
        Err(_) => return Vec::new(),
    };
    if is_starter_image(&img) {
        return STARTER_IMAGE_BYTES.to_vec();
    }
    let dir = dir_path(storage_dir);
    let local_path = dir.join("images").join(format!("{}.bin", img.id));
    if let Ok(enc) = fs::read(&local_path) {
        if let Ok(plain) = decrypt_image(&img, &enc) {
            return plain;
        }
    }
    if !supabase_url.is_empty() {
        if let Some(mut acc) = read_account(&dir) {
            let client = SupabaseClient::new(supabase_url, pub_key);
            if let Ok(token) = ensure_valid_token(&dir, &client, &mut acc) {
                let folder = if list_shared_id.is_empty() {
                    acc.id.as_str()
                } else {
                    list_shared_id
                };
                if let Ok(Some(enc)) = client.download_image(&token, folder, &img.id) {
                    let _ = write_atomic(&local_path, &enc);
                    if let Ok(plain) = decrypt_image(&img, &enc) {
                        return plain;
                    }
                }
            }
        }
    }
    Vec::new()
}

fn export_backup_impl(storage_dir: &str, supabase_url: &str, pub_key: &str, format: &str) -> Vec<u8> {
    let dir = dir_path(storage_dir);
    let Some(store) = read_local_store_locked(&dir) else {
        return Vec::new();
    };
    let mut own = own_workspace(&store.workspace);
    // A backup keeps the board's shared lists beside the person's own; a copy of a conflict or a recovery doesn't.
    let mut shared = shared_lists_for_backup(&store.workspace);
    if format.starts_with("conflict:") || format.starts_with("recovery:") {
        shared.clear();
    }
    if let Some(side) = format.strip_prefix("conflict:") {
        // Either copy of a sync conflict, as the web's Export device copy and Export cloud copy.
        if side == "cloud" {
            let Some(acc) = read_account(&dir) else { return Vec::new() };
            let Some(c) = crate::conflict::read(&dir, &acc.id) else { return Vec::new() };
            own = own_workspace(&c.workspace);
        }
    }
    if let Some(id) = format.strip_prefix("recovery:") {
        // A recovery copy downloads as a backup holding that one list, as the web's backups.downloadCopy does.
        let Some(acc) = read_account(&dir) else { return Vec::new() };
        let Some(copy) = crate::recovery::find(&dir, &acc.id, id) else { return Vec::new() };
        own = match (&copy.workspace, crate::recovery::as_own_list(&copy)) {
            (Some(ws), _) => own_workspace(ws),
            (None, Some(list)) => {
                let mut ws = initial_state(Some(&acc.id));
                ws.categories.truncate(1);
                ws.categories[0].name = "Recovery copies".to_string();
                ws.categories[0].lists = vec![list];
                ws.trash.clear();
                ws
            }
            _ => return Vec::new(),
        };
    }
    if format == "markdown" {
        let mut md = String::from("# Noticas\n\n");
        for cat in &own.categories {
            md.push_str(&format!("## {}\n\n", cat.name));
            for list in &cat.lists {
                md.push_str(&format!("### {}\n\n", list.name));
                for task in &list.tasks {
                    if is_notes_list(list) {
                        if !task.title.is_empty() {
                            md.push_str(&format!("#### {}\n\n", task.title));
                        }
                        if !task.details.is_empty() {
                            md.push_str(&format!("{}\n\n", task.details));
                        }
                    } else {
                        let box_s = if task.done { "x" } else { " " };
                        let indent = if task.parent_id.is_some() { "  " } else { "" };
                        md.push_str(&format!("{indent}- [{box_s}] {}\n", task.title));
                        if !task.details.is_empty() {
                            md.push_str(&format!("{indent}  {}\n", task.details.replace('\n', "\n  ")));
                        }
                    }
                }
                md.push('\n');
            }
        }
        return md.into_bytes();
    }
    let refs = backup_images(&own, &shared);
    let mut folders_by_id: HashMap<String, Vec<String>> = HashMap::new();
    for (id, (_, dirs)) in crate::images::placed(&own) {
        let entry = folders_by_id.entry(id).or_default();
        for f in dirs {
            if !entry.contains(&f) {
                entry.push(f);
            }
        }
    }
    for s in &shared {
        let Some(sid) = s.get("sharedId").and_then(|v| v.as_str()).filter(|x| !x.is_empty()) else {
            continue;
        };
        for task in s.get("tasks").and_then(|v| v.as_array()).into_iter().flatten() {
            for img in task.get("images").and_then(|v| v.as_array()).into_iter().flatten() {
                if let Some(id) = img.get("id").and_then(|v| v.as_str()) {
                    let entry = folders_by_id.entry(id.to_string()).or_default();
                    if !entry.iter().any(|f| f == sid) {
                        entry.push(sid.to_string());
                    }
                }
            }
        }
    }
    let now = now_unix_ms();
    match create_backup_file_with_shared(&own, &shared, now, |id| {
        refs.get(id).and_then(|img| {
            let img_json = serde_json::to_string(img).unwrap_or_default();
            let candidates: &[String] = folders_by_id.get(id).map(|v| v.as_slice()).unwrap_or(&[]);
            for folder in candidates.iter().map(String::as_str).chain(candidates.is_empty().then_some("")) {
                let b = load_image_impl(storage_dir, supabase_url, pub_key, folder, &img_json);
                if !b.is_empty() {
                    return Some(b);
                }
            }
            None
        })
    }) {
        Ok(b) => b.bytes,
        Err(_) => Vec::new(),
    }
}

fn import_backup_impl(storage_dir: &str, bytes: &[u8]) -> String {
    let dir = dir_path(storage_dir);
    let _round = begin_long();
    let _store = hold(&STORE_LOCK);
    invalidate_store_cache(&dir);
    let acc = read_account(&dir);
    let mut store = read_local_store(&dir).unwrap_or_else(|| LocalStore {
        workspace: initial_state(acc.as_ref().map(|a| a.id.as_str())),
        revision: None,
        generation: 0,
        pending: false,
        base: None,
        shared_lists: HashMap::new(),
        shared_categories: HashMap::new(),
        stamp: Default::default(),
    });

    // Try Noticas .zip / .json backup first
    if let Ok(restored) = read_backup_file(bytes) {
        let refs = backup_images(&restored.workspace, &restored.shared);
        for (id, plain) in &restored.pictures {
            if let Some(img) = refs.get(id) {
                if !is_starter_image(img) {
                    if let Ok(enc) = encrypt_image(img, plain) {
                        let _ = write_atomic(&dir.join("images").join(format!("{id}.bin")), &enc);
                    }
                }
            }
        }
        let merged = match restored_workspace(&restored.workspace, &store.workspace) {
            Ok(w) => w,
            Err(e) => return err_json(&e.to_string()),
        };
        // The shared lists the backup keeps come back as lists of the person's own, never into the shared lists.
        let (merged, _, _) = with_backup_shared_lists(merged, &restored.shared, &store.workspace);
        crate::images::note_change(&dir, &store.workspace, &merged);
        store.workspace = merged;
        store.pending = true;
        if let Err(e) = write_local_store(&dir, &store) {
            return err_json(&e);
        }
        return ok_board_response(&dir, &store, acc.as_ref(), "pending");
    }

    // Fallback: raw JSON backup or Google Tasks export
    if let Ok(text) = std::str::from_utf8(bytes) {
        if let Ok((ws, shared)) = parse_backup_with_shared(text) {
            let merged = match restored_workspace(&ws, &store.workspace) {
                Ok(w) => w,
                Err(e) => return err_json(&e.to_string()),
            };
            let (merged, _, _) = with_backup_shared_lists(merged, &shared, &store.workspace);
            crate::images::note_change(&dir, &store.workspace, &merged);
            store.workspace = merged;
            store.pending = true;
            if let Err(e) = write_local_store(&dir, &store) {
                return err_json(&e);
            }
            return ok_board_response(&dir, &store, acc.as_ref(), "pending");
        }
        if let Ok(gt) = serde_json::from_str::<Value>(text) {
            if let Some(items) = gt.get("items").and_then(|v| v.as_array()) {
                let mut ws = store.workspace.clone();
                let cat_id = random_uuid();
                let mut lists = Vec::new();
                for list_val in items {
                    let lname = list_val
                        .get("title")
                        .and_then(|v| v.as_str())
                        .unwrap_or("Imported")
                        .to_string();
                    let mut tasks = Vec::new();
                    if let Some(tarr) = list_val.get("items").and_then(|v| v.as_array()) {
                        for tv in tarr {
                            let title = tv.get("title").and_then(|v| v.as_str()).unwrap_or("").trim();
                            if title.is_empty() {
                                continue;
                            }
                            let details = tv.get("notes").and_then(|v| v.as_str()).unwrap_or("").to_string();
                            let done = tv.get("status").and_then(|v| v.as_str()) == Some("completed");
                            tasks.push(noticas_core::model::Item {
                                id: random_uuid(),
                                title: title.to_string(),
                                details,
                                done,
                                created: None,
                                edited: None,
                                completed_order: None,
                                parent_id: None,
                                reminder: None,
                                images: None,
                                at: None,
                                ..Default::default()
                            });
                        }
                    }
                    lists.push(List {
                        id: random_uuid(),
                        name: lname,
                        kind: None,
                        sort_order: None,
                        tasks,
                        shared_id: None,
                        shared: None,
                        reminders: None,
                        sharing: None,
                        unavailable: None,
                        ..Default::default()
                    });
                }
                if !lists.is_empty() {
                    ws.categories.push(noticas_core::model::Category {
                        id: cat_id,
                        name: "Google Tasks".to_string(),
                        icon: Some("inbox".to_string()),
                        lists,
                        shared_category_id: None,
                        shared_category: None,
                        sharing: None,
                        ..Default::default()
                    });
                    if let Ok(norm) = normalize_workspace(ws) {
                        crate::images::note_change(&dir, &store.workspace, &norm);
                        store.workspace = norm;
                        store.pending = true;
                        if let Err(e) = write_local_store(&dir, &store) {
                            return err_json(&e);
                        }
                        return ok_board_response(&dir, &store, acc.as_ref(), "pending");
                    }
                }
            }
        }
    }
    err_json("Choose a backup exported from Noticas or Google Tasks.")
}

// ============================================================================
// JNI C-ABI Exports (com.grupico.noticas.NoticasCore)
// ============================================================================

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeOpenLocal(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    demo_mode: JBoolean,
) -> JString {
    let dir = read_jstring(env, storage_dir);
    make_jstring(env, &open_local_impl(&dir, demo_mode != 0))
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeTransition(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    action_json: JString,
    now_ms: JLong,
) -> JString {
    let dir = read_jstring(env, storage_dir);
    let act = read_jstring(env, action_json);
    make_jstring(env, &transition_impl(&dir, &act, now_ms))
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeApplyReminderAction(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    action_type: JString,
    task_id: JString,
    now_ms: JLong,
) -> JString {
    let dir = read_jstring(env, storage_dir);
    let kind = read_jstring(env, action_type);
    let tid = read_jstring(env, task_id);
    make_jstring(env, &apply_reminder_action_impl(&dir, &kind, &tid, now_ms))
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeSearch(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    query: JString,
) -> JString {
    let dir = read_jstring(env, storage_dir);
    let q = read_jstring(env, query);
    make_jstring(env, &search_impl(&dir, &q))
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeIngestShare(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    list_id: JString,
    subject: JString,
    text: JString,
    images_json: JString,
    now_ms: JLong,
) -> JString {
    let dir = read_jstring(env, storage_dir);
    let lid = read_jstring(env, list_id);
    let sub = read_jstring(env, subject);
    let body = read_jstring(env, text);
    let imgs = read_jstring(env, images_json);
    make_jstring(env, &ingest_share_impl(&dir, &lid, &sub, &body, &imgs, now_ms))
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeSignIn(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    supabase_url: JString,
    pub_key: JString,
    email: JString,
    password: JString,
) -> JString {
    let dir = read_jstring(env, storage_dir);
    let url = read_jstring(env, supabase_url);
    let pk = read_jstring(env, pub_key);
    let em = read_jstring(env, email);
    let pw = read_jstring(env, password);
    make_jstring(env, &sign_in_impl(&dir, &url, &pk, &em, &pw))
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeSignUp(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    supabase_url: JString,
    pub_key: JString,
    email: JString,
    password: JString,
) -> JString {
    let dir = read_jstring(env, storage_dir);
    let url = read_jstring(env, supabase_url);
    let pk = read_jstring(env, pub_key);
    let em = read_jstring(env, email);
    let pw = read_jstring(env, password);
    make_jstring(env, &sign_up_impl(&dir, &url, &pk, &em, &pw))
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeAuthStep(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    supabase_url: JString,
    pub_key: JString,
    step_json: JString,
) -> JString {
    let dir = read_jstring(env, storage_dir);
    let url = read_jstring(env, supabase_url);
    let pk = read_jstring(env, pub_key);
    let step = read_jstring(env, step_json);
    make_jstring(env, &auth_step_impl(&dir, &url, &pk, &step))
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeSignOut(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    supabase_url: JString,
    pub_key: JString,
) -> JString {
    let dir = read_jstring(env, storage_dir);
    let url = read_jstring(env, supabase_url);
    let pk = read_jstring(env, pub_key);
    make_jstring(env, &sign_out_impl(&dir, &url, &pk))
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeSync(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    supabase_url: JString,
    pub_key: JString,
) -> JString {
    let dir = read_jstring(env, storage_dir);
    let url = read_jstring(env, supabase_url);
    let pk = read_jstring(env, pub_key);
    make_jstring(env, &sync_impl(&dir, &url, &pk))
}

/// The bytes of images the signed-in account keeps on the server (images.js usage), for the Storage page.
fn image_usage_impl(storage_dir: &str, supabase_url: &str, pub_key: &str) -> String {
    let dir = dir_path(storage_dir);
    let Some(mut acc) = read_account(&dir) else {
        return err_json("Sign in first.");
    };
    if supabase_url.is_empty() {
        return err_json("Images stay on this device.");
    }
    let client = SupabaseClient::new(supabase_url, pub_key);
    let token = match ensure_valid_token(&dir, &client, &mut acc) {
        Ok(t) => t,
        Err(e) => return err_json(&e),
    };
    match client.rpc(&token, "noticas_image_bytes", &json!({})) {
        Ok(v) => {
            let used = v.as_f64().or_else(|| v.as_str().and_then(|s| s.parse().ok())).unwrap_or(0.0);
            json!({ "ok": true, "used": used.max(0.0) as u64 }).to_string()
        }
        Err(e) => err_json(&format!("{e:?}")),
    }
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeImageUsage(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    supabase_url: JString,
    pub_key: JString,
) -> JString {
    let dir = read_jstring(env, storage_dir);
    let url = read_jstring(env, supabase_url);
    let pk = read_jstring(env, pub_key);
    make_jstring(env, &image_usage_impl(&dir, &url, &pk))
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeGenerateRecoveryCode(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    supabase_url: JString,
    pub_key: JString,
) -> JString {
    let dir = read_jstring(env, storage_dir);
    let url = read_jstring(env, supabase_url);
    let pk = read_jstring(env, pub_key);
    make_jstring(env, &generate_recovery_code_impl(&dir, &url, &pk))
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeRecoverAccount(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    supabase_url: JString,
    pub_key: JString,
    email: JString,
    code: JString,
    new_password: JString,
) -> JString {
    let dir = read_jstring(env, storage_dir);
    let url = read_jstring(env, supabase_url);
    let pk = read_jstring(env, pub_key);
    let em = read_jstring(env, email);
    let rc = read_jstring(env, code);
    let np = read_jstring(env, new_password);
    make_jstring(env, &recover_account_impl(&dir, &url, &pk, &em, &rc, &np))
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeShareAction(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    supabase_url: JString,
    pub_key: JString,
    action_json: JString,
) -> JString {
    let dir = read_jstring(env, storage_dir);
    let url = read_jstring(env, supabase_url);
    let pk = read_jstring(env, pub_key);
    let act = read_jstring(env, action_json);
    make_jstring(env, &share_action_impl(&dir, &url, &pk, &act))
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeStoreImage(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    jpeg_bytes: JByteArray,
    width: JInt,
    height: JInt,
) -> JString {
    let dir = read_jstring(env, storage_dir);
    let bytes = read_jbytes(env, jpeg_bytes);
    make_jstring(env, &store_image_impl(&dir, &bytes, width, height))
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeAttachImage(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    supabase_url: JString,
    pub_key: JString,
    task_id: JString,
    jpeg_bytes: JByteArray,
    width: JInt,
    height: JInt,
    now_ms: JLong,
) -> JString {
    let dir = read_jstring(env, storage_dir);
    let url = read_jstring(env, supabase_url);
    let pk = read_jstring(env, pub_key);
    let tid = read_jstring(env, task_id);
    let bytes = read_jbytes(env, jpeg_bytes);
    make_jstring(env, &attach_image_impl(&dir, &url, &pk, &tid, &bytes, width, height, now_ms))
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeLoadImage(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    supabase_url: JString,
    pub_key: JString,
    list_shared_id: JString,
    image_ref_json: JString,
) -> JByteArray {
    let dir = read_jstring(env, storage_dir);
    let url = read_jstring(env, supabase_url);
    let pk = read_jstring(env, pub_key);
    let sid = read_jstring(env, list_shared_id);
    let iref = read_jstring(env, image_ref_json);
    let out = load_image_impl(&dir, &url, &pk, &sid, &iref);
    make_jbytes(env, &out)
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeExportBackup(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    supabase_url: JString,
    pub_key: JString,
    format: JString,
) -> JByteArray {
    let dir = read_jstring(env, storage_dir);
    let url = read_jstring(env, supabase_url);
    let pk = read_jstring(env, pub_key);
    let fmt = read_jstring(env, format);
    let out = export_backup_impl(&dir, &url, &pk, &fmt);
    make_jbytes(env, &out)
}

#[no_mangle]
pub unsafe extern "system" fn Java_com_grupico_noticas_NoticasCore_nativeImportBackup(
    env: JniEnv,
    _cls: JClass,
    storage_dir: JString,
    backup_bytes: JByteArray,
) -> JString {
    let dir = read_jstring(env, storage_dir);
    let bytes = read_jbytes(env, backup_bytes);
    make_jstring(env, &import_backup_impl(&dir, &bytes))
}

// Serialize tests that inspect process-global state (JOURNAL/LONG_GATE/GONE_NOTICES/LAST_ROTATION)
// under cargo's parallel test runner.
#[cfg(test)]
pub(crate) static TEST_SERIAL: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[cfg(test)]
pub(crate) fn hold_test_serial() -> std::sync::MutexGuard<'static, ()> {
    hold(&TEST_SERIAL)
}

#[cfg(test)]
mod carry_tests {
    use super::*;

    #[test]
    fn an_edit_made_during_a_sync_is_made_again_on_its_result() {
        let _serial = hold(&TEST_SERIAL);
        let dir = std::env::temp_dir().join(format!("noticas-journal-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let ws = initial_state(Some("me"));
        let list_id = ws.categories[0].lists[0].id.clone();
        let start = LocalStore {
            workspace: ws.clone(),
            revision: Some("r1".to_string()),
            generation: 1,
            pending: false,
            base: None,
            shared_lists: HashMap::new(),
            shared_categories: HashMap::new(),
            stamp: Default::default(),
        };
        write_local_store(&dir, &start).unwrap();
        let round = begin_long();
        let mut synced = read_for_long(&dir).unwrap();
        // An edit while the round works with the server.
        let action = json!({ "type": "task.add", "listId": list_id, "title": "Made meanwhile", "id": "t-meanwhile" });
        let edited = transition_impl(dir.to_str().unwrap(), &action.to_string(), 5);
        assert!(edited.contains("Made meanwhile"));
        let edited_stamp = read_local_store(&dir).unwrap().stamp.get();
        // The round's result: the cloud renamed the category.
        synced.workspace.categories[0].name = "From the cloud".to_string();
        synced.revision = Some("r2".to_string());
        commit_store(&dir, &mut synced).unwrap();
        drop(round);
        let saved = read_local_store(&dir).unwrap();
        assert_eq!(saved.workspace.categories[0].name, "From the cloud");
        assert!(saved.workspace.categories[0].lists[0].tasks.iter().any(|t| t.title == "Made meanwhile"));
        assert!(saved.pending, "the edit is still to be sent");
        assert_eq!(saved.base.as_ref().map(|b| b.revision.as_str()), Some("r2"));
        assert!(synced.stamp.get() > edited_stamp, "the round's board is newer than the edit's");
        // After the round, edits aren't noted any more.
        assert!(hold(&JOURNAL).is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn creating_a_list_and_adding_a_task_during_a_sync_keeps_both_on_replay() {
        let _serial = hold(&TEST_SERIAL);
        let dir = std::env::temp_dir().join(format!("noticas-replay-ids-{}", random_uuid()));
        fs::create_dir_all(&dir).unwrap();
        let ws = initial_state(Some("me"));
        let cat_id = ws.categories[0].id.clone();
        let start = LocalStore {
            workspace: ws.clone(),
            revision: Some("r1".to_string()),
            generation: 1,
            pending: false,
            base: None,
            shared_lists: HashMap::new(),
            shared_categories: HashMap::new(),
            stamp: Default::default(),
        };
        write_local_store(&dir, &start).unwrap();

        let round = begin_long();
        let mut synced = read_for_long(&dir).unwrap();

        // Create a list WITHOUT passing an explicit ID.
        let list_resp: Value = serde_json::from_str(&transition_impl(
            dir.to_str().unwrap(),
            &json!({ "type": "list.add", "categoryId": cat_id, "name": "During sync" }).to_string(),
            10,
        ))
        .unwrap();
        assert_eq!(list_resp["ok"], true);
        let new_list_id = list_resp["board"]["categories"][0]["lists"]
            .as_array()
            .unwrap()
            .iter()
            .find(|l| l["name"] == "During sync")
            .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_string();

        // Add a task WITHOUT an explicit ID into that new list, then toggle it done.
        let task_resp: Value = serde_json::from_str(&transition_impl(
            dir.to_str().unwrap(),
            &json!({ "type": "task.add", "listId": new_list_id, "title": "Follow-up task" }).to_string(),
            11,
        ))
        .unwrap();
        assert_eq!(task_resp["ok"], true);
        let new_task_id = task_resp["board"]["categories"][0]["lists"]
            .as_array()
            .unwrap()
            .iter()
            .find(|l| l["id"] == new_list_id)
            .unwrap()["tasks"][0]["id"]
            .as_str()
            .unwrap()
            .to_string();
        let toggle_resp: Value = serde_json::from_str(&transition_impl(
            dir.to_str().unwrap(),
            &json!({ "type": "task.toggle", "id": new_task_id }).to_string(),
            12,
        ))
        .unwrap();
        assert_eq!(toggle_resp["ok"], true);

        // Cloud concurrently renamed the category; replay must keep the exact list/task IDs and completion state.
        synced.workspace.categories[0].name = "From the cloud".to_string();
        synced.revision = Some("r2".to_string());
        commit_store(&dir, &mut synced).unwrap();
        drop(round);

        let saved = read_local_store_locked(&dir).unwrap();
        assert_eq!(saved.workspace.categories[0].name, "From the cloud");
        let list = saved.workspace.categories[0]
            .lists
            .iter()
            .find(|l| l.id == new_list_id)
            .expect("new list kept exact ID after replay");
        let task = list
            .tasks
            .iter()
            .find(|t| t.id == new_task_id)
            .expect("follow-up task kept exact ID after replay");
        assert!(task.done, "follow-up toggle survived replay");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn attaching_a_picture_during_a_sync_keeps_upload_queued_and_preserves_cloud_picture() {
        let _serial = hold(&TEST_SERIAL);
        let dir = std::env::temp_dir().join(format!("noticas-replay-img-{}", random_uuid()));
        fs::create_dir_all(&dir).unwrap();
        let ws = initial_state(Some("me"));
        let task_id = ws.categories[0].lists[0].tasks[0].id.clone();
        let start = LocalStore {
            workspace: ws.clone(),
            revision: Some("r1".to_string()),
            generation: 1,
            pending: false,
            base: None,
            shared_lists: HashMap::new(),
            shared_categories: HashMap::new(),
            stamp: Default::default(),
        };
        write_local_store(&dir, &start).unwrap();

        let round = begin_long();
        let mut synced = read_for_long(&dir).unwrap();

        // Attach a local picture while the sync is in flight.
        let attach_resp: Value = serde_json::from_str(&attach_image_impl(
            dir.to_str().unwrap(),
            "",
            "",
            &task_id,
            &[1, 2, 3, 4],
            64,
            64,
            20,
        ))
        .unwrap();
        assert_eq!(attach_resp["ok"], true);
        assert_eq!(crate::images::waiting(&dir), 1);

        // Concurrently, the cloud copy added another picture to the same task.
        let cloud_img = ImageRef {
            id: "11111111-1111-4111-8111-111111111111".to_string(),
            key: base64url(&[9u8; 32]),
            width: 32,
            height: 32,
        };
        let mut cloud_imgs = synced.workspace.categories[0].lists[0].tasks[0]
            .images
            .clone()
            .unwrap_or_default();
        cloud_imgs.push(cloud_img.clone());
        synced.workspace.categories[0].lists[0].tasks[0].images = Some(cloud_imgs);
        synced.revision = Some("r2".to_string());

        // Commit BEFORE upload_pending (as sync_impl now does): both pictures survive and upload stays queued offline.
        commit_store(&dir, &mut synced).unwrap();
        let acc = AccountState {
            id: "22222222-2222-4222-8222-222222222222".to_string(),
            email: "me@noticas.test".to_string(),
            workspace_key_b64: base64url(&[7u8; 32]),
            session: json!({}),
        };
        let offline_client = SupabaseClient::new("http://127.0.0.1:1", "k");
        crate::images::upload_pending(&dir, &acc, &offline_client, "tok", &synced.workspace);
        drop(round);

        let saved = read_local_store_locked(&dir).unwrap();
        let imgs = saved.workspace.categories[0].lists[0].tasks[0]
            .images
            .as_ref()
            .expect("task keeps images");
        assert!(imgs.iter().any(|i| i.id == cloud_img.id), "cloud picture preserved");
        assert!(imgs.len() >= 2, "local picture appended alongside cloud picture");
        assert!(crate::images::waiting(&dir) >= 1, "local picture remains queued after offline upload_pending");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn shared_list_keeps_its_tasks_through_the_workspace_row() {
        let mut local = initial_state(Some("me"));
        let list = &mut local.categories[0].lists[0];
        list.shared_id = Some("s1".to_string());
        list.shared = Some(json!({ "owner": "other", "epoch": 1 }));
        assert!(!list.tasks.is_empty(), "the starter list has tasks to keep");
        let tasks = list.tasks.clone();
        let (mut cloud, _) = split_board(&local);
        assert!(cloud.categories[0].lists[0].tasks.is_empty());
        carry_shared_contents(&local, &mut cloud);
        assert_eq!(cloud.categories[0].lists[0].tasks.len(), tasks.len());
        // An own list is the cloud's to say.
        assert_eq!(cloud.categories[0].lists[1].tasks.len(), local.categories[0].lists[1].tasks.len());
    }

    #[test]
    fn store_cache_stays_coherent_across_external_writes_deletes_and_newer_versions() {
        let _serial = hold(&TEST_SERIAL);
        let dir = std::env::temp_dir().join(format!("noticas-cache-coh-{}", random_uuid()));
        fs::create_dir_all(&dir).unwrap();
        let dir_str = dir.to_string_lossy().to_string();

        // Populate cache via open_local
        let resp1: Value = serde_json::from_str(&open_local_impl(&dir_str, true)).unwrap();
        assert_eq!(resp1["ok"], true);
        let list_id = resp1["board"]["categories"][0]["lists"][0]["id"]
            .as_str()
            .unwrap()
            .to_string();

        // Mutate through transition_impl (write-through cache update)
        let added: Value = serde_json::from_str(&transition_impl(
            &dir_str,
            &json!({ "type": "task.add", "listId": list_id, "id": "cache-t1", "title": "Cached Title" }).to_string(),
            100,
        ))
        .unwrap();
        assert_eq!(added["ok"], true);

        // External write directly to workspace.json (bypassing Rust API)
        let mut raw_store: Value =
            serde_json::from_str(&fs::read_to_string(dir.join("workspace.json")).unwrap()).unwrap();
        raw_store["workspace"]["categories"][0]["lists"][0]["tasks"][0]["title"] =
            json!("Externally Modified Title XYZ");
        fs::write(dir.join("workspace.json"), serde_json::to_string(&raw_store).unwrap()).unwrap();

        // Search and open_local must immediately observe the external modification
        let search_resp: Value =
            serde_json::from_str(&search_impl(&dir_str, "Externally Modified Title XYZ")).unwrap();
        assert_eq!(search_resp["results"].as_array().unwrap().len(), 1);
        let open_after_ext: Value = serde_json::from_str(&open_local_impl(&dir_str, true)).unwrap();
        assert_eq!(
            open_after_ext["board"]["categories"][0]["lists"][0]["tasks"][0]["title"],
            "Externally Modified Title XYZ"
        );

        // Newer version (valid schema) must report SAVED_BY_NEWER
        raw_store["workspace"]["version"] = json!(noticas_core::model::WORKSPACE_VERSION + 5);
        fs::write(dir.join("workspace.json"), serde_json::to_string(&raw_store).unwrap()).unwrap();
        assert!(read_local_store_locked(&dir).is_none());
        assert_eq!(local_unreadable(), Some(SAVED_BY_NEWER));

        // Newer version (incompatible schema) must also report SAVED_BY_NEWER via single-pass fallback
        let bad_newer = json!({ "workspace": { "version": noticas_core::model::WORKSPACE_VERSION + 9, "categories": "not-an-array" } });
        fs::write(dir.join("workspace.json"), bad_newer.to_string()).unwrap();
        assert!(read_local_store_locked(&dir).is_none());
        assert_eq!(local_unreadable(), Some(SAVED_BY_NEWER));

        // Corrupt JSON must report SAVED_UNREADABLE
        fs::write(dir.join("workspace.json"), "{not-valid-json").unwrap();
        assert!(read_local_store_locked(&dir).is_none());
        assert_eq!(local_unreadable(), Some(SAVED_UNREADABLE));

        // External deletion clears cache and unreadable state
        fs::remove_file(dir.join("workspace.json")).unwrap();
        assert!(read_local_store_locked(&dir).is_none());
        assert_eq!(local_unreadable(), None);

        let _ = fs::remove_dir_all(&dir);
    }

    fn make_jwt(now_ms: i64) -> String {
        let exp_sec = (now_ms + 3_600_000) / 1000;
        let hdr = base64url(br#"{"alg":"HS256","typ":"JWT"}"#);
        let claims = base64url(format!(r#"{{"exp":{exp_sec}}}"#).as_bytes());
        format!("{hdr}.{claims}.sig")
    }

    fn make_test_account(id: &str, email: &str, password: &str, now_ms: i64) -> (AccountState, Zeroizing<[u8; 32]>) {
        let derived = derive_account_keys(email, password);
        let ws_key = new_workspace_key();
        let ctx = format!("noticas.password.v1:{email}");
        let sealed_pw = seal_workspace_key(&ws_key, &derived.wrapping_key, &ctx).unwrap();
        let acc_pair = new_account_key_pair(&ws_key).unwrap();
        let sign_pair = new_signing_key_pair(&ws_key).unwrap();
        let jwt = make_jwt(now_ms);
        let session = json!({
            "access_token": jwt,
            "refresh_token": "refresh-tok",
            "user": {
                "id": id,
                "email": email,
                "user_metadata": {
                    "noticas_password_key": sealed_pw,
                    "noticas_password_email": email,
                    "noticas_public_key": acc_pair.public_key,
                    "noticas_private_key": acc_pair.private_key,
                    "noticas_signing_public_key": sign_pair.public_key,
                    "noticas_signing_private_key": sign_pair.private_key,
                }
            }
        });
        let acc = AccountState {
            id: id.to_string(),
            email: email.to_string(),
            workspace_key_b64: base64url(&*ws_key),
            session,
        };
        (acc, ws_key)
    }

    fn spawn_bin_mock<F>(handler: F) -> String
    where
        F: Fn(&str, &str, &[u8]) -> (u16, &'static str, Vec<u8>) + Send + Sync + 'static,
    {
        use std::io::{Read, Write};
        use std::net::TcpListener;
        use std::sync::Arc;
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let handler = Arc::new(handler);
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let handler = Arc::clone(&handler);
                std::thread::spawn(move || {
                    let mut stream = stream;
                    let mut raw = Vec::new();
                    let mut buf = [0u8; 4096];
                    let mut header_end = None;
                    let mut content_len = 0usize;
                    loop {
                        let n = stream.read(&mut buf).unwrap_or(0);
                        if n == 0 {
                            break;
                        }
                        raw.extend_from_slice(&buf[..n]);
                        if header_end.is_none() {
                            if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                                header_end = Some(pos + 4);
                                let hdr_str = String::from_utf8_lossy(&raw[..pos]);
                                for line in hdr_str.lines() {
                                    if let Some(rest) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                                        content_len = rest.trim().parse().unwrap_or(0);
                                    }
                                }
                            }
                        }
                        if let Some(he) = header_end {
                            if raw.len() >= he + content_len {
                                break;
                            }
                        }
                    }
                    let req_head = String::from_utf8_lossy(&raw[..header_end.unwrap_or(raw.len())]);
                    let first_line = req_head.lines().next().unwrap_or("");
                    let mut parts = first_line.split_whitespace();
                    let method = parts.next().unwrap_or("GET");
                    let path = parts.next().unwrap_or("/");
                    let body = header_end.and_then(|he| raw.get(he..)).unwrap_or(&[]);
                    let (status, ctype, resp_body) = handler(method, path, body);
                    let hdr = format!(
                        "HTTP/1.1 {status} OK\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        resp_body.len()
                    );
                    let _ = stream.write_all(hdr.as_bytes());
                    let _ = stream.write_all(&resp_body);
                });
            }
        });
        format!("http://{addr}")
    }

    #[test]
    fn bug22_unreadable_workspace_is_not_cleared_or_overwritten() {
        let _serial = hold(&TEST_SERIAL);
        let dir = std::env::temp_dir().join(format!("noticas-bug22-{}", random_uuid()));
        fs::create_dir_all(&dir).unwrap();
        let dir_str = dir.to_string_lossy().to_string();
        let ws_path = dir.join("workspace.json");

        // 1. Invalid UTF-8 bytes in workspace.json must set SAVED_UNREADABLE and NOT be overwritten by open_local_impl.
        let invalid_bytes = b"\xff\xfe\x00\x80not-utf8";
        fs::write(&ws_path, invalid_bytes).unwrap();
        assert!(read_local_store_locked(&dir).is_none());
        assert_eq!(local_unreadable(), Some(SAVED_UNREADABLE));
        let opened: Value = serde_json::from_str(&open_local_impl(&dir_str, true)).unwrap();
        assert_eq!(opened["ok"], true);
        assert_eq!(
            fs::read(&ws_path).unwrap(),
            invalid_bytes,
            "open_local_impl must not overwrite unreadable workspace.json"
        );

        // 2. Non-NotFound read error (e.g. EISDIR or unreadable permission) must also set SAVED_UNREADABLE.
        fs::remove_file(&ws_path).unwrap();
        fs::create_dir(&ws_path).unwrap();
        assert!(read_local_store_locked(&dir).is_none());
        assert_eq!(local_unreadable(), Some(SAVED_UNREADABLE));

        // External deletion (NotFound) clears unreadable state.
        fs::remove_dir(&ws_path).unwrap();
        assert!(read_local_store_locked(&dir).is_none());
        assert_eq!(local_unreadable(), None);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn bug24_sign_out_preserves_pending_image_uploads_and_sign_in_restores_them() {
        let _serial = hold(&TEST_SERIAL);
        let dir = std::env::temp_dir().join(format!("noticas-bug24-{}", random_uuid()));
        fs::create_dir_all(dir.join("images")).unwrap();
        let dir_str = dir.to_string_lossy().to_string();
        let now = now_unix_ms();
        let acc_id = "22222222-2222-4222-8222-222222222222";
        let (acc, _ws_key) = make_test_account(acc_id, "me@noticas.test", "secret-pass-123", now);
        write_account(&dir, &acc).unwrap();

        let img = ImageRef {
            id: "aaaa1111-1111-4111-8111-111111111111".to_string(),
            key: base64url(&[5u8; 32]),
            width: 32,
            height: 32,
        };
        let enc_bytes = encrypt_image(&img, b"queued-picture-bytes").unwrap();
        fs::write(dir.join("images").join(format!("{}.bin", img.id)), &enc_bytes).unwrap();
        let mut ws = initial_state(Some(acc_id));
        ws.categories[0].lists[0].tasks[0].images = Some(vec![img.clone()]);
        let store = LocalStore {
            workspace: ws,
            revision: Some("r1".to_string()),
            generation: 1,
            pending: false, // Workspace row already synced, ONLY image upload is pending!
            base: None,
            shared_lists: HashMap::new(),
            shared_categories: HashMap::new(),
            stamp: Default::default(),
        };
        write_local_store(&dir, &store).unwrap();
        crate::images::enqueue_owed(&dir, &img.id, "").unwrap();
        assert_eq!(crate::images::waiting(&dir), 1);

        let uploaded: std::sync::Arc<std::sync::Mutex<Vec<String>>> = Default::default();
        let uploaded_srv = std::sync::Arc::clone(&uploaded);
        let session_srv = acc.session.clone();
        let mock_url = spawn_bin_mock(move |method, path, _body| {
            if method == "POST" && path == "/auth/v1/logout" {
                return (200, "application/json", b"{}".to_vec());
            }
            if method == "POST" && path.starts_with("/auth/v1/token") {
                return (200, "application/json", session_srv.to_string().into_bytes());
            }
            if method == "GET" && path.starts_with("/rest/v1/noticas_workspaces") {
                return (200, "application/json", br#"[{"revision":"r1"}]"#.to_vec());
            }
            if method == "POST" && path.starts_with("/storage/v1/object/noticas-images/") {
                uploaded_srv.lock().unwrap().push(path.to_string());
                return (200, "application/json", b"{}".to_vec());
            }
            if method == "POST" && path == "/storage/v1/object/list/noticas-images" {
                let items: Vec<Value> = uploaded_srv
                    .lock()
                    .unwrap()
                    .iter()
                    .filter_map(|p| p.rsplit('/').next())
                    .map(|name| json!({ "name": name, "created_at": "2026-12-13T12:00:00Z" }))
                    .collect();
                return (200, "application/json", Value::Array(items).to_string().into_bytes());
            }
            if method == "POST" && path == "/rest/v1/rpc/noticas_replace_reminder_schedule" {
                return (200, "application/json", b"true".to_vec());
            }
            if method == "GET" && path.starts_with("/rest/v1/") {
                return (200, "application/json", b"[]".to_vec());
            }
            (200, "application/json", b"{}".to_vec())
        });

        let out: Value = serde_json::from_str(&sign_out_impl(&dir_str, &mock_url, "k")).unwrap();
        assert_eq!(out["ok"], true);

        let kept = kept_paths(&dir, acc_id);
        assert!(kept.workspace.exists(), "kept workspace must be saved on sign out when image uploads are pending");
        assert!(
            kept.images.join(format!("{}.bin", img.id)).exists(),
            "kept images directory must preserve queued .bin on sign out"
        );
        assert!(kept.uploads.exists(), "kept uploads queue must be preserved on sign out");

        let re_in: Value = serde_json::from_str(&sign_in_impl(
            &dir_str,
            &mock_url,
            "k",
            "me@noticas.test",
            "secret-pass-123",
        ))
        .unwrap();
        assert_eq!(re_in["ok"], true);
        let expected_path = format!("/storage/v1/object/noticas-images/{acc_id}/{}", img.id);
        assert!(
            uploaded.lock().unwrap().iter().any(|p| p == &expected_path),
            "signing back in must restore image_uploads.json and upload queued image"
        );
        assert_eq!(crate::images::waiting(&dir), 0);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn bug25_sync_skips_clear_folder_for_unconfirmed_shared_list() {
        let _serial = hold(&TEST_SERIAL);
        let dir = std::env::temp_dir().join(format!("noticas-bug25-{}", random_uuid()));
        fs::create_dir_all(dir.join("images")).unwrap();
        let dir_str = dir.to_string_lossy().to_string();
        let now = now_unix_ms();
        let acc_id = "22222222-2222-4222-8222-222222222222";
        let collab_id = "33333333-3333-4333-8333-333333333333";
        let sid = "44444444-4444-4444-8444-444444444444";
        let cloud_only_img = "55555555-5555-4555-8555-555555555555";
        let (acc, _ws_key) = make_test_account(acc_id, "me@noticas.test", "secret-pass-123", now);
        write_account(&dir, &acc).unwrap();

        let mut ws = initial_state(Some(acc_id));
        ws.categories[0].lists[0].shared_id = Some(sid.to_string());
        ws.categories[0].lists[0].shared = Some(json!({
            "owner": acc_id,
            "epoch": 1,
            "members": [{ "id": collab_id, "email": "b@noticas.test" }],
        }));
        ws.categories[0].lists[0].tasks.clear();

        // Stale cached snapshot has NO images, while server has moved to r2 with a collaborator's image.
        let mut shared_lists = HashMap::new();
        shared_lists.insert(
            sid.to_string(),
            json!({
                "revision": "r1",
                "epoch": 1,
                "generation": 1,
                "content": { "tasks": [], "trash": [] },
            }),
        );
        let store = LocalStore {
            workspace: ws,
            revision: Some("w1".to_string()),
            generation: 1,
            pending: false,
            base: None,
            shared_lists,
            shared_categories: HashMap::new(),
            stamp: Default::default(),
        };
        write_local_store(&dir, &store).unwrap();

        let deleted_prefixes: std::sync::Arc<std::sync::Mutex<Vec<String>>> = Default::default();
        let deleted_srv = std::sync::Arc::clone(&deleted_prefixes);
        let sid_owned = sid.to_string();
        let acc_owned = acc_id.to_string();
        let mock_url = spawn_bin_mock(move |method, path, body| {
            if method == "GET" && path.starts_with("/rest/v1/noticas_workspaces") {
                return (200, "application/json", br#"[{"revision":"w1"}]"#.to_vec());
            }
            if method == "GET" && path == "/rest/v1/noticas_shared_lists?select=id,owner_id,epoch,revision,rotation_due"
            {
                // Tell client server moved to r2, forcing full list fetch.
                return (
                    200,
                    "application/json",
                    json!([{ "id": sid_owned, "owner_id": acc_owned, "epoch": 1, "revision": "r2", "rotation_due": false }])
                        .to_string()
                        .into_bytes(),
                );
            }
            if method == "GET" && path.starts_with("/rest/v1/noticas_shared_lists?id=eq.") {
                // Full shared-list fetch fails cleanly (500): list is unconfirmed in this sync!
                return (500, "application/json", br#"{"error":"boom"}"#.to_vec());
            }
            if method == "POST" && path == "/storage/v1/object/list/noticas-images" {
                let req: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
                if req.get("prefix").and_then(|v| v.as_str()) == Some(sid_owned.as_str()) {
                    return (
                        200,
                        "application/json",
                        json!([{ "name": cloud_only_img, "created_at": "2020-01-01T00:00:00Z" }])
                            .to_string()
                            .into_bytes(),
                    );
                }
                return (200, "application/json", b"[]".to_vec());
            }
            if method == "DELETE" && path == "/storage/v1/object/noticas-images" {
                if let Ok(v) = serde_json::from_slice::<Value>(body) {
                    if let Some(arr) = v.get("prefixes").and_then(|p| p.as_array()) {
                        let mut lock = deleted_srv.lock().unwrap();
                        for p in arr {
                            if let Some(s) = p.as_str() {
                                lock.push(s.to_string());
                            }
                        }
                    }
                }
                return (200, "application/json", b"[]".to_vec());
            }
            if method == "POST" && path == "/rest/v1/rpc/noticas_replace_reminder_schedule" {
                return (200, "application/json", b"true".to_vec());
            }
            if method == "GET" && path.starts_with("/rest/v1/") {
                return (200, "application/json", b"[]".to_vec());
            }
            (200, "application/json", b"{}".to_vec())
        });

        let synced: Value = serde_json::from_str(&sync_impl(&dir_str, &mock_url, "k")).unwrap();
        assert_eq!(synced["ok"], true);
        let removed = deleted_prefixes.lock().unwrap().clone();
        assert!(
            removed.is_empty(),
            "images::collect must NOT delete storage objects for unconfirmed shared list {sid}, removed={removed:?}"
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn bug26_commit_store_preserves_failed_journal_edits_and_surfaces_notice() {
        let _serial = hold(&TEST_SERIAL);
        let _ = crate::sharing::take_gone_notices();
        let dir = std::env::temp_dir().join(format!("noticas-bug26a-{}", random_uuid()));
        fs::create_dir_all(&dir).unwrap();
        let dir_str = dir.to_string_lossy().to_string();
        let now = now_unix_ms();
        let acc_id = "22222222-2222-4222-8222-222222222222";
        let (acc, _ws_key) = make_test_account(acc_id, "me@noticas.test", "secret-pass-123", now);
        write_account(&dir, &acc).unwrap();

        let ws = initial_state(Some(acc_id));
        let target_list_id = ws.categories[0].lists[0].id.clone();
        let target_task_id = ws.categories[0].lists[0].tasks[0].id.clone();
        let start = LocalStore {
            workspace: ws.clone(),
            revision: Some("r1".to_string()),
            generation: 1,
            pending: false,
            base: None,
            shared_lists: HashMap::new(),
            shared_categories: HashMap::new(),
            stamp: Default::default(),
        };
        write_local_store(&dir, &start).unwrap();

        let round = begin_long();
        let mut synced = read_for_long(&dir).unwrap();

        // While sync is in flight, the user edits a task in target_list_id.
        let edit_resp: Value = serde_json::from_str(&transition_impl(
            &dir_str,
            &json!({ "type": "task.edit", "id": target_task_id, "title": "Edited In-Flight Title" }).to_string(),
            20,
        ))
        .unwrap();
        assert_eq!(edit_resp["ok"], true);

        // Concurrently, the cloud deleted that task before returning synced workspace.
        synced.workspace.categories[0].lists[0].tasks.retain(|t| t.id != target_task_id);
        synced.revision = Some("r2".to_string());
        commit_store(&dir, &mut synced).unwrap();
        drop(round);

        let copies = crate::recovery::summaries(&dir, acc_id);
        assert!(
            !copies.is_empty(),
            "failed journal replay must keep a recovery copy of the affected list before overwriting"
        );
        let preserved = crate::recovery::find(&dir, acc_id, copies[0]["id"].as_str().unwrap()).unwrap();
        let list = preserved.list.expect("list recovery kept");
        assert_eq!(list.id, target_list_id);
        assert!(
            list.tasks.iter().any(|t| t.title == "Edited In-Flight Title"),
            "recovery copy must retain the edited task that failed replay"
        );
        let notices = crate::sharing::take_gone_notices();
        assert!(
            notices.iter().any(|n| n.get("copies").and_then(|v| v.as_bool()) == Some(true)),
            "failed journal replay must push a user-visible notice with copies=true: {notices:?}"
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn bug26_sign_out_and_account_delete_clear_conflict() {
        let _serial = hold(&TEST_SERIAL);
        let dir = std::env::temp_dir().join(format!("noticas-bug26b-{}", random_uuid()));
        fs::create_dir_all(&dir).unwrap();
        let dir_str = dir.to_string_lossy().to_string();
        let now = now_unix_ms();
        let acc_id = "22222222-2222-4222-8222-222222222222";
        let (acc, _ws_key) = make_test_account(acc_id, "me@noticas.test", "secret-pass-123", now);
        write_account(&dir, &acc).unwrap();

        let ws = initial_state(Some(acc_id));
        let conflict_val = crate::conflict::Conflict {
            account_id: acc_id.to_string(),
            revision: "r9".to_string(),
            generation: 2,
            workspace: ws,
            older: false,
            first: false,
            complex: true,
            limit: None,
            issues: None,
            choices: HashMap::new(),
        };
        crate::conflict::write(&dir, &conflict_val);
        assert!(crate::conflict::read(&dir, acc_id).is_some());
        assert!(
            crate::conflict::read(&dir, "33333333-3333-4333-8333-333333333333").is_none(),
            "conflict state must be scoped per account_id"
        );

        let session_srv = acc.session.clone();
        let mock_url = spawn_bin_mock(move |method, path, _body| {
            if method == "POST" && path == "/auth/v1/logout" {
                return (200, "application/json", b"{}".to_vec());
            }
            if method == "POST" && path.starts_with("/auth/v1/token") {
                return (200, "application/json", session_srv.to_string().into_bytes());
            }
            if method == "POST" && path == "/functions/v1/delete-account" {
                return (200, "application/json", br#"{"deleted":true}"#.to_vec());
            }
            (200, "application/json", b"{}".to_vec())
        });

        let out: Value = serde_json::from_str(&sign_out_impl(&dir_str, &mock_url, "k")).unwrap();
        assert_eq!(out["ok"], true);
        assert!(
            crate::conflict::read(&dir, acc_id).is_none(),
            "sign_out_impl must clear conflict state"
        );

        // Also test account_delete clears conflict state.
        write_account(&dir, &acc).unwrap();
        crate::conflict::write(&dir, &conflict_val);
        assert!(crate::conflict::read(&dir, acc_id).is_some());
        let del: Value = serde_json::from_str(&share_action_impl(
            &dir_str,
            &mock_url,
            "k",
            &json!({ "type": "account_delete", "password": "secret-pass-123" }).to_string(),
        ))
        .unwrap();
        assert_eq!(del["ok"], true);
        assert!(
            crate::conflict::read(&dir, acc_id).is_none(),
            "account_delete must clear conflict state"
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn bug27_export_backup_downloads_uncached_shared_list_image() {
        let _serial = hold(&TEST_SERIAL);
        let dir = std::env::temp_dir().join(format!("noticas-bug27-{}", random_uuid()));
        fs::create_dir_all(dir.join("images")).unwrap();
        let dir_str = dir.to_string_lossy().to_string();
        let now = now_unix_ms();
        let acc_id = "22222222-2222-4222-8222-222222222222";
        let sid = "66666666-6666-4666-8666-666666666666";
        let img_id = "77777777-7777-4777-8777-777777777777";
        let (acc, _ws_key) = make_test_account(acc_id, "me@noticas.test", "secret-pass-123", now);
        write_account(&dir, &acc).unwrap();

        let img = ImageRef {
            id: img_id.to_string(),
            key: base64url(&[8u8; 32]),
            width: 64,
            height: 64,
        };
        let plain_img = b"uncached-shared-jpeg-payload";
        let enc_img = encrypt_image(&img, plain_img).unwrap();

        let mut ws = initial_state(Some(acc_id));
        ws.categories[0].lists[0].shared_id = Some(sid.to_string());
        ws.categories[0].lists[0].shared = Some(json!({ "owner": acc_id, "epoch": 1 }));
        ws.categories[0].lists[0].tasks[0].images = Some(vec![img.clone()]);
        let store = LocalStore {
            workspace: ws,
            revision: Some("r1".to_string()),
            generation: 1,
            pending: false,
            base: None,
            shared_lists: HashMap::new(),
            shared_categories: HashMap::new(),
            stamp: Default::default(),
        };
        write_local_store(&dir, &store).unwrap();
        // Deliberately do NOT write dir/images/{img_id}.bin locally: force remote fetch!

        let expected_path = format!("/storage/v1/object/noticas-images/{sid}/{img_id}");
        let enc_srv = enc_img.clone();
        let mock_url = spawn_bin_mock(move |method, path, _body| {
            if method == "GET" && path == expected_path {
                return (200, "application/octet-stream", enc_srv.clone());
            }
            (404, "application/json", b"{}".to_vec())
        });

        let backup_bytes = export_backup_impl(&dir_str, &mock_url, "k", "backup");
        assert!(!backup_bytes.is_empty(), "backup file must be produced");
        let parsed = read_backup_file(&backup_bytes).unwrap();
        assert_eq!(
            parsed.pictures.get(img_id).map(|v| v.as_slice()),
            Some(plain_img.as_slice()),
            "export_backup_impl must fetch uncached shared-list images using their list_shared_id folder"
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn wave4_recovery_add_excludes_shared_categories_and_resolves_conflict_with_fresh_ids() {
        let _serial = hold(&TEST_SERIAL);
        let dir = std::env::temp_dir().join(format!("noticas-android-wave4-{}", random_uuid()));
        fs::create_dir_all(&dir).unwrap();
        let owner = "11111111-1111-4111-8111-111111111111";
        let sc_id = "22222222-2222-4222-8222-222222222222";
        let shared_cid = "33333333-3333-4333-8333-333333333333";
        let acc = AccountState {
            id: owner.into(),
            email: "a@test.local".into(),
            workspace_key_b64: base64url(&*new_workspace_key()),
            session: json!({ "access_token": "tok" }),
        };
        write_account(&dir, &acc).unwrap();

        let mut ws = initial_state(Some(owner));
        let personal_cid = ws.categories[0].id.clone();
        ws.categories[0].id = shared_cid.into();
        ws.categories[0].shared_category_id = Some(sc_id.into());
        ws.categories[0].shared_category = Some(json!({
            "owner": owner,
            "signingKey": format!("v1.{}", "A".repeat(87)),
            "epoch": 1
        }));
        ws.categories[0].lists.clear();
        ws.categories[1].id = personal_cid.clone();
        ws.selected_id = Some(shared_cid.into());

        let store = LocalStore {
            workspace: ws,
            revision: Some("rev-same".into()),
            generation: 1,
            pending: false,
            base: None,
            shared_lists: HashMap::new(),
            shared_categories: HashMap::new(),
            stamp: Default::default(),
        };
        write_local_store(&dir, &store).unwrap();

        let kept_list = List {
            id: "rec-list-1".into(),
            name: "Recovered".into(),
            kind: None,
            sort_order: None,
            tasks: vec![],
            shared_id: None,
            shared: None,
            reminders: None,
            sharing: None,
            unavailable: None,
            ..Default::default()
        };
        assert!(crate::recovery::keep(&dir, owner, &kept_list, 1_800_000_000_000));
        let copy_id = crate::recovery::read(&dir, owner)[0].id.clone();
        let resp: Value = serde_json::from_str(&transition_impl(
            &dir.to_string_lossy(),
            &json!({ "type": "recovery.add", "id": copy_id, "categoryId": shared_cid }).to_string(),
            1_800_000_000_100,
        ))
        .unwrap();
        assert_eq!(resp["ok"], json!(true));
        let after = read_local_store(&dir).unwrap();
        assert!(after.workspace.categories[0].lists.is_empty(), "shared category must not receive recovery list");
        assert!(after.workspace.categories[1].lists.iter().any(|l| l.name == "Recovered"));

        // resolve_conflict("cloud") twice on same base revision keeps distinct recovery copies.
        for step in 0..2 {
            let mut st = read_local_store(&dir).unwrap();
            st.revision = Some("rev-same".into());
            write_local_store(&dir, &st).unwrap();
            crate::conflict::write(
                &dir,
                &crate::conflict::Conflict {
                    account_id: owner.into(),
                    revision: format!("cloud-rev-{step}"),
                    generation: 2 + step as u64,
                    workspace: initial_state(Some(owner)),
                    older: false,
                    first: false,
                    complex: true,
                    limit: None,
                    issues: None,
                    choices: HashMap::new(),
                },
            );
            let res: Value = serde_json::from_str(&transition_impl(
                &dir.to_string_lossy(),
                &json!({ "type": "sync.resolve", "choice": "cloud" }).to_string(),
                1_800_000_001_000 + step as i64,
            ))
            .unwrap();
            assert_eq!(res["ok"], json!(true));
        }
        assert_eq!(crate::recovery::read(&dir, owner).len(), 2);

        // Concurrent write_account + update_account calls do not lose updates or produce corrupt JSON.
        std::thread::scope(|s| {
            for t in 0..8 {
                let d = &dir;
                let a = &acc;
                s.spawn(move || {
                    for iter in 0..10 {
                        let mut next = a.clone();
                        let _ = update_account(d, &mut next, |cur| {
                            cur.session["marker"] = json!(format!("{t}-{iter}"));
                        });
                    }
                });
            }
        });
        let latest = read_account(&dir).expect("concurrent writes leave valid JSON");
        assert!(latest.session.get("marker").and_then(|v| v.as_str()).is_some());

        // import_backup_impl propagates write_local_store failures on both JSON backup and Google Tasks branches.
        use std::os::unix::fs::PermissionsExt;
        let ro_dir = dir.join("readonly");
        fs::create_dir_all(&ro_dir).unwrap();
        let ro_store = LocalStore {
            workspace: initial_state(Some(owner)),
            revision: Some("rev-ro".into()),
            generation: 1,
            pending: false,
            base: None,
            shared_lists: HashMap::new(),
            shared_categories: HashMap::new(),
            stamp: Default::default(),
        };
        write_local_store(&ro_dir, &ro_store).unwrap();
        fs::set_permissions(&ro_dir, fs::Permissions::from_mode(0o555)).unwrap();
        let backup_json = noticas_core::backup::serialize_backup(&ro_store.workspace).unwrap();
        let r_json: Value = serde_json::from_str(&import_backup_impl(&ro_dir.to_string_lossy(), backup_json.as_bytes())).unwrap();
        assert_eq!(r_json["ok"], json!(false));
        let gt_json = json!({ "items": [{ "title": "Tasks", "items": [{ "title": "One", "status": "needsAction" }] }] }).to_string();
        let r_gt: Value = serde_json::from_str(&import_backup_impl(&ro_dir.to_string_lossy(), gt_json.as_bytes())).unwrap();
        assert_eq!(r_gt["ok"], json!(false));
        fs::set_permissions(&ro_dir, fs::Permissions::from_mode(0o755)).unwrap();

        let _ = fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod bench_tests {
    use super::*;
    use noticas_core::model::{Category, Item, WORKSPACE_VERSION};
    use noticas_core::reminders::{Reminder, Repeat};
    use std::time::Instant;

    fn bench_uuid(idx: usize) -> String {
        format!("00000000-0000-4000-8000-{idx:012x}")
    }

    pub(crate) fn build_large_fixture_workspace() -> (Workspace, Vec<String>, String, String, String, String) {
        let cat_specs = [
            ("Personal", "home"),
            ("Work", "briefcase"),
            ("Engineering", "code"),
            ("Product", "target"),
            ("Travel", "plane"),
        ];
        let mut next_id = 1usize;
        let mut alloc_id = || {
            let id = bench_uuid(next_id);
            next_id += 1;
            id
        };

        let mut categories = Vec::with_capacity(5);
        let mut category_ids = Vec::with_capacity(5);
        let mut first_task_list_id = String::new();
        let mut second_task_list_id = String::new();
        let mut toggle_task_id = String::new();
        let mut move_task_id = String::new();
        let mut global_item = 0usize;

        for (ci, (cat_name, icon)) in cat_specs.iter().enumerate() {
            let cid = alloc_id();
            category_ids.push(cid.clone());
            let mut lists = Vec::with_capacity(4);
            for li in 0..4 {
                let lid = alloc_id();
                let is_notes = li == 3;
                if ci == 0 && li == 0 {
                    first_task_list_id = lid.clone();
                } else if ci == 0 && li == 1 {
                    second_task_list_id = lid.clone();
                }
                let list_name = if is_notes {
                    format!("{cat_name} Notes")
                } else {
                    format!("{cat_name} List {}", li + 1)
                };

                let mut tasks = Vec::with_capacity(50);
                if is_notes {
                    for ni in 0..50 {
                        global_item += 1;
                        let nid = alloc_id();
                        let selective = if global_item % 83 == 0 { " quantum-ledger" } else { "" };
                        let broad = if global_item % 4 == 0 { " roadmap" } else { "" };
                        tasks.push(Item {
                            id: nid,
                            title: format!("Note {ci}-{ni}: Architecture summary{selective}"),
                            details: format!(
                                "Detailed project notes for {cat_name} item {ni}.{broad} Includes UTF-16 check 🚀 and café notes.\n- Review metrics\n- Verify sync compatibility"
                            ),
                            done: false,
                            created: Some(1_790_000_000_000 + (global_item as i64) * 1000),
                            edited: Some(1_790_000_000_000 + (global_item as i64) * 1000),
                            completed_order: None,
                            parent_id: None,
                            reminder: None,
                            images: None,
                            at: None,
                            ..Default::default()
                        });
                    }
                } else {
                    // 50 tasks per task list:
                    // - 36 open tasks structured as 12 parents (each with 2 subtasks) = 36 items
                    // - 14 completed tasks (top-level) = 14 items
                    // Total = 50 items per list.
                    let mut completed_ord = 1i64;
                    for gi in 0..12 {
                        global_item += 1;
                        let pid = alloc_id();
                        if ci == 0 && li == 0 && gi == 0 {
                            toggle_task_id = pid.clone();
                        }
                        if ci == 0 && li == 0 && gi == 1 {
                            move_task_id = pid.clone();
                        }
                        let selective = if global_item % 83 == 0 { " quantum-ledger" } else { "" };
                        let broad = if global_item % 4 == 0 { " roadmap" } else { "" };
                        let reminder = if gi % 3 == 0 {
                            Some(Reminder {
                                date: format!("2031-06-{:02}", 10 + (gi % 18)),
                                time: Some("09:30".to_string()),
                                repeat: if gi % 6 == 0 {
                                    Some(Repeat {
                                        every: 1,
                                        unit: "week".to_string(),
                                        weekdays: None,
                                        start: None,
                                        until: None,
                                        count: None,
                                    })
                                } else {
                                    None
                                },
                                occurrence: None,
                                next: None,
                            })
                        } else {
                            None
                        };
                        tasks.push(Item {
                            id: pid.clone(),
                            title: format!("Task {ci}-{li}-{gi}: Deliver milestone{selective}"),
                            details: format!("Context for {cat_name} list {li} group {gi}.{broad} Follow up with team."),
                            done: false,
                            created: None,
                            edited: None,
                            completed_order: None,
                            parent_id: None,
                            reminder,
                            images: None,
                            at: None,
                            ..Default::default()
                        });
                        for si in 0..2 {
                            global_item += 1;
                            let sid = alloc_id();
                            let sub_broad = if global_item % 4 == 0 { " roadmap" } else { "" };
                            tasks.push(Item {
                                id: sid,
                                title: format!("Subtask {si} for group {gi}"),
                                details: format!("Subtask detail step {si}.{sub_broad}"),
                                done: false,
                                created: None,
                                edited: None,
                                completed_order: None,
                                parent_id: Some(pid.clone()),
                                reminder: None,
                                images: None,
                                at: None,
                                ..Default::default()
                            });
                        }
                    }
                    for di in 0..14 {
                        global_item += 1;
                        let did = alloc_id();
                        let selective = if global_item % 83 == 0 { " quantum-ledger" } else { "" };
                        let broad = if global_item % 4 == 0 { " roadmap" } else { "" };
                        tasks.push(Item {
                            id: did,
                            title: format!("Completed {ci}-{li}-{di}: Archived item{selective}"),
                            details: format!("Finished work record {di}.{broad}"),
                            done: true,
                            created: None,
                            edited: None,
                            completed_order: Some(completed_ord),
                            parent_id: None,
                            reminder: None,
                            images: None,
                            at: None,
                            ..Default::default()
                        });
                        completed_ord += 1;
                    }
                }

                lists.push(List {
                    id: lid,
                    name: list_name,
                    kind: if is_notes { Some("notes".to_string()) } else { None },
                    sort_order: None,
                    tasks,
                    shared_id: None,
                    shared: None,
                    reminders: None,
                    sharing: None,
                    unavailable: None,
                    ..Default::default()
                });
            }
            categories.push(Category {
                id: cid,
                name: (*cat_name).to_string(),
                icon: Some((*icon).to_string()),
                lists,
                shared_category_id: None,
                shared_category: None,
                sharing: None,
                ..Default::default()
            });
        }

        let ws = Workspace {
            version: WORKSPACE_VERSION,
            categories,
            selected_id: Some(category_ids[0].clone()),
            haptics: true,
            trash: Vec::new(),
            ..Default::default()
        };
        let ws = normalize_workspace(ws).expect("large benchmark fixture must be valid");
        (ws, category_ids, first_task_list_id, second_task_list_id, toggle_task_id, move_task_id)
    }

    fn percentile_ms(samples_ns: &mut [u128], pct: f64) -> f64 {
        samples_ns.sort_unstable();
        let idx = (((samples_ns.len() - 1) as f64) * pct).round() as usize;
        samples_ns[idx] as f64 / 1_000_000.0
    }

    fn measure<F: FnMut(usize)>(warmup: usize, iters: usize, mut f: F) -> (f64, f64) {
        for i in 0..warmup {
            f(i);
        }
        let mut samples = Vec::with_capacity(iters);
        for i in 0..iters {
            let t0 = Instant::now();
            f(warmup + i);
            samples.push(t0.elapsed().as_nanos());
        }
        let med = percentile_ms(&mut samples, 0.50);
        let p95 = percentile_ms(&mut samples, 0.95);
        (med, p95)
    }

    #[test]
    #[ignore]
    fn bench_android_hot_paths() {
        let dir = std::env::temp_dir().join(format!("noticas-bench-{}", random_uuid()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let dir_str = dir.to_string_lossy().to_string();

        let (ws, cat_ids, list0, list1, toggle_id, move_id) = build_large_fixture_workspace();
        let total_tasks: usize = ws
            .categories
            .iter()
            .flat_map(|c| c.lists.iter())
            .map(|l| l.tasks.len())
            .sum();
        assert_eq!(ws.categories.len(), 5);
        assert_eq!(ws.categories.iter().map(|c| c.lists.len()).sum::<usize>(), 20);
        assert_eq!(total_tasks, 1000);

        let base_store = LocalStore {
            workspace: ws,
            revision: Some("rev-bench-1".to_string()),
            generation: 1,
            pending: false,
            base: None,
            shared_lists: HashMap::new(),
            shared_categories: HashMap::new(),
            stamp: Default::default(),
        };
        write_local_store(&dir, &base_store).unwrap();
        let ws_bytes = fs::metadata(dir.join("workspace.json")).unwrap().len();

        if let Ok(dump_path) = std::env::var("NOTICAS_DUMP_FIXTURE") {
            if !dump_path.is_empty() {
                if let Some(parent) = Path::new(&dump_path).parent() {
                    let _ = fs::create_dir_all(parent);
                }
                fs::copy(dir.join("workspace.json"), &dump_path).unwrap();
            }
        }

        let warmup = 10;
        let iters = 60;
        let base_now = 1_800_000_000_000i64;

        // 1. open_local (cold: uncached disk read + parse)
        let (open_cold_med, open_cold_p95) = measure(warmup, iters, |_| {
            clear_store_cache();
            let resp = open_local_impl(&dir_str, true);
            assert!(resp.starts_with("{\"ok\":true"));
        });

        // 2. open_local (warm: validated in-memory LocalStore cache)
        let (open_warm_med, open_warm_p95) = measure(warmup, iters, |_| {
            let resp = open_local_impl(&dir_str, true);
            assert!(resp.starts_with("{\"ok\":true"));
        });

        // 3. transition: task.toggle
        let toggle_act = json!({ "type": "task.toggle", "id": toggle_id }).to_string();
        let (toggle_med, toggle_p95) = measure(warmup, iters, |i| {
            let resp = transition_impl(&dir_str, &toggle_act, base_now + (i as i64) * 10);
            assert!(resp.starts_with("{\"ok\":true"));
        });

        // 4. transition: task.add (resetting store outside timed window to keep exact 1,000-item fixture)
        for i in 0..warmup {
            write_local_store(&dir, &base_store).unwrap();
            let add_act = json!({
                "type": "task.add",
                "listId": list0,
                "id": format!("bench-add-warm-{i}"),
                "title": "Benchmark added task",
                "details": "Added during warmup"
            })
            .to_string();
            let resp = transition_impl(&dir_str, &add_act, base_now + (i as i64) * 10);
            assert!(resp.starts_with("{\"ok\":true"));
        }
        let mut add_samples = Vec::with_capacity(iters);
        for i in 0..iters {
            write_local_store(&dir, &base_store).unwrap();
            let add_act = json!({
                "type": "task.add",
                "listId": list0,
                "id": format!("bench-add-{i}"),
                "title": "Benchmark added task",
                "details": "Added during timed iteration"
            })
            .to_string();
            let t0 = Instant::now();
            let resp = transition_impl(&dir_str, &add_act, base_now + (i as i64) * 10);
            add_samples.push(t0.elapsed().as_nanos());
            assert!(resp.starts_with("{\"ok\":true"));
        }
        let add_med = percentile_ms(&mut add_samples, 0.50);
        let add_p95 = percentile_ms(&mut add_samples, 0.95);

        // Restore exact 1,000-item store before remaining benchmarks
        write_local_store(&dir, &base_store).unwrap();

        // 5. transition: category.select
        let cat_acts: Vec<String> = cat_ids
            .iter()
            .map(|id| json!({ "type": "category.select", "id": id }).to_string())
            .collect();
        let (catsel_med, catsel_p95) = measure(warmup, iters, |i| {
            let resp = transition_impl(&dir_str, &cat_acts[i % cat_acts.len()], base_now + (i as i64) * 10);
            assert!(resp.starts_with("{\"ok\":true"));
        });

        // 6. transition: task.move (alternating between list0 and list1)
        let move_to_1 = json!({ "type": "task.move", "id": move_id, "listId": list1, "first": true }).to_string();
        let move_to_0 = json!({ "type": "task.move", "id": move_id, "listId": list0, "first": true }).to_string();
        let (move_med, move_p95) = measure(warmup, iters, |i| {
            let act = if i % 2 == 0 { &move_to_1 } else { &move_to_0 };
            let resp = transition_impl(&dir_str, act, base_now + (i as i64) * 10);
            assert!(resp.starts_with("{\"ok\":true"));
        });

        // 7. search (selective: ~12 hits)
        let selective_resp: Value = serde_json::from_str(&search_impl(&dir_str, "quantum-ledger")).unwrap();
        let selective_hits = selective_resp["results"].as_array().unwrap().len();
        assert!(selective_hits >= 5 && selective_hits <= 30, "unexpected selective hits: {selective_hits}");
        let (search_sel_med, search_sel_p95) = measure(warmup, iters, |_| {
            let resp = search_impl(&dir_str, "quantum-ledger");
            assert!(resp.starts_with("{\"ok\":true"));
        });

        // 8. search (broad: ~250 hits)
        let broad_resp: Value = serde_json::from_str(&search_impl(&dir_str, "roadmap")).unwrap();
        let broad_hits = broad_resp["results"].as_array().unwrap().len();
        assert!(broad_hits >= 150, "unexpected broad hits: {broad_hits}");
        let (search_broad_med, search_broad_p95) = measure(warmup, iters, |_| {
            let resp = search_impl(&dir_str, "roadmap");
            assert!(resp.starts_with("{\"ok\":true"));
        });

        println!("\n=== Noticas Android Rust Hot-Path Benchmark ===");
        println!("Fixture: 5 categories, 20 lists, 1,000 items ({ws_bytes} bytes workspace.json), {warmup} warmup + {iters} timed iters");
        println!("| Operation | Median (ms) | p95 (ms) |");
        println!("|---|---:|---:|");
        println!("| `open_local` (cold) | {open_cold_med:.3} | {open_cold_p95:.3} |");
        println!("| `open_local` (warm) | {open_warm_med:.3} | {open_warm_p95:.3} |");
        println!("| `transition` (`task.toggle`) | {toggle_med:.3} | {toggle_p95:.3} |");
        println!("| `transition` (`task.add`) | {add_med:.3} | {add_p95:.3} |");
        println!("| `transition` (`category.select`) | {catsel_med:.3} | {catsel_p95:.3} |");
        println!("| `transition` (`task.move`) | {move_med:.3} | {move_p95:.3} |");
        println!("| `search` (selective, {selective_hits} hits) | {search_sel_med:.3} | {search_sel_p95:.3} |");
        println!("| `search` (broad, {broad_hits} hits) | {search_broad_med:.3} | {search_broad_p95:.3} |");

        let _ = fs::remove_dir_all(&dir);
    }
}
