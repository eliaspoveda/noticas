mod board_response;
mod import_export;

pub(crate) use board_response::{
    err_json, ok_board_response,
};
use board_response::{ok_board_response_with_theme, ok_meta_response, ok_meta_response_with_theme};
pub(crate) use import_export::{
    backup_summary_impl, import_backup_impl, import_google_keep_impl, import_google_tasks_impl,
    import_google_tasks_with_tz_impl, plan_google_keep_impl, plan_google_tasks_impl,
};

use crate::auth::ensure_valid_token;
use noticas_remote::SupabaseClient;
use crate::runtime::{hold, runtime};
use crate::sync::resolve_conflict;
use noticas_core::backup::restored_workspace;
use noticas_core::crypto::{
    base64url, decrypt_image, encrypt_image, from_base64url, new_workspace_key, trusted_stamp,
};
use noticas_core::model::{
    assert_workspace_limits, initial_state, is_note, is_shared_category,
    search_tasks, split_board, stamp_version, transition, validate_state, List, Workspace,
};
use noticas_core::reminders::{date_from_day, day_number, epoch_ms_to_ymd_hm, now_unix_ms};
use noticas_core::seeded::{is_starter_image, random_uuid, ImageRef, STARTER_IMAGE_BYTES};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use zeroize::Zeroizing;

#[derive(Debug, Default)]
pub(crate) struct SyncStamp(AtomicU64);

impl SyncStamp {
    #[inline]
    pub(crate) fn get(&self) -> u64 {
        self.0.load(Ordering::Relaxed)
    }

    #[inline]
    pub(crate) fn set(&self, v: u64) {
        self.0.store(v, Ordering::Relaxed);
    }
}

impl Clone for SyncStamp {
    fn clone(&self) -> Self {
        Self(AtomicU64::new(self.get()))
    }
}

const THEME_PREFS_VERSION: u8 = 2;

fn default_theme_version() -> u8 {
    1
}

fn default_corners() -> String {
    "theme".to_string()
}

fn default_font() -> String {
    "theme".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct ThemePrefs {
    #[serde(default = "default_theme_version")]
    version: u8,
    mode: String,
    light: String,
    dark: String,
    #[serde(default = "default_corners")]
    corners: String,
    #[serde(default = "default_font")]
    font: String,
}

impl Default for ThemePrefs {
    fn default() -> Self {
        Self {
            version: THEME_PREFS_VERSION,
            mode: "auto".to_string(),
            light: "noticas-light".to_string(),
            dark: "noticas-dark".to_string(),
            corners: default_corners(),
            font: default_font(),
        }
    }
}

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

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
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
    pub(crate) stamp: SyncStamp,
}

pub(crate) fn dir_path(storage_dir: &str) -> PathBuf {
    PathBuf::from(storage_dir)
}

fn hold_account_lock() -> std::sync::MutexGuard<'static, ()> {
    runtime().hold_account_lock()
}

pub(crate) fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    write_atomic_opts(path, bytes, true)
}

fn write_atomic_opts(path: &Path, bytes: &[u8], fsync_file: bool) -> Result<(), String> {
    use std::io::Write;
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() && !parent.exists() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
    }
    let seq = runtime().next_atomic_tmp_seq();
    let tmp = PathBuf::from(format!("{}.{}.{seq}.tmp", path.display(), std::process::id()));
    let write_res = (|| -> Result<(), std::io::Error> {
        let mut f = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp)?;
        f.write_all(bytes)?;
        if fsync_file {
            f.sync_all()?;
        }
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
    #[cfg(unix)]
    if fsync_file {
        if let Some(parent) = path.parent() {
            let dir_path = if parent.as_os_str().is_empty() {
                Path::new(".")
            } else {
                parent
            };
            if let Ok(dir) = fs::File::open(dir_path) {
                let _ = dir.sync_all();
            }
        }
    }
    Ok(())
}

pub(crate) fn file_stamp_opt(path: &Path) -> Option<FileStamp> {
    fs::metadata(path).ok().map(|m| FileStamp::from_meta(&m))
}

fn read_theme(dir: &Path) -> ThemePrefs {
    let p = dir.join("theme.json");
    let stamp = file_stamp_opt(&p);
    {
        let guard = hold(&runtime().theme_cache);
        if let Some((cached_stamp, prefs)) = guard.as_ref().and_then(|m| m.get(dir)) {
            if *cached_stamp == stamp {
                return prefs.clone();
            }
        }
    }
    let mut prefs = if stamp.is_some() {
        fs::read_to_string(&p)
            .ok()
            .and_then(|s| serde_json::from_str::<ThemePrefs>(&s).ok())
            .unwrap_or_default()
    } else {
        ThemePrefs::default()
    };
    if prefs.version < THEME_PREFS_VERSION {
        let defaults = ThemePrefs::default();
        prefs.light = defaults.light;
        prefs.dark = defaults.dark;
        prefs.corners = defaults.corners;
        prefs.font = defaults.font;
        prefs.version = THEME_PREFS_VERSION;
    }
    let mut guard = hold(&runtime().theme_cache);
    let map = guard.get_or_insert_with(HashMap::new);
    if !map.contains_key(dir) && map.len() >= MAX_CACHED_STORES {
        if let Some(evict) = map.keys().next().cloned() {
            map.remove(&evict);
        }
    }
    map.insert(dir.to_path_buf(), (stamp, prefs.clone()));
    prefs
}

fn write_theme(dir: &Path, theme: &ThemePrefs) -> Result<(), String> {
    let text = serde_json::to_string(theme).map_err(|e| e.to_string())?;
    let p = dir.join("theme.json");
    write_atomic(&p, text.as_bytes())?;
    let stamp = file_stamp_opt(&p);
    let mut guard = hold(&runtime().theme_cache);
    let map = guard.get_or_insert_with(HashMap::new);
    map.insert(dir.to_path_buf(), (stamp, theme.clone()));
    Ok(())
}

fn ensure_wrapped_account(dir: &Path, acc: &mut AccountState) -> Result<bool, String> {
    if acc.workspace_key_wrapped.is_none() && !acc.workspace_key_b64.is_empty() {
        let raw = from_base64url(&acc.workspace_key_b64).map_err(|_| "Invalid workspace key.".to_string())?;
        let arr: [u8; 32] = raw.try_into().map_err(|_| "Invalid workspace key length.".to_string())?;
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

pub(crate) fn update_account<F>(dir: &Path, fallback: &mut AccountState, mutate: F) -> Result<(), String>
where
    F: FnOnce(&mut AccountState),
{
    let _guard = hold_account_lock();
    let p = dir.join("account.json");
    let mut latest = fs::read_to_string(&p)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_else(|| fallback.clone());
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

// Why this device's saved copy can't be opened, while it can't: it is then left as it is (sync.js readOnly), never
// written over, uploaded or replaced by a fresh workspace.
pub(crate) const SAVED_UNREADABLE: &str = "Saved data could not be read. Your workspace has been left on this device.";
pub(crate) const SAVED_BY_NEWER: &str =
    "This workspace was saved by a newer version of Noticas. Update Noticas on this device to open it. Your workspace has been left on this device.";

pub(crate) fn set_local_unreadable(why: Option<&'static str>) {
    runtime().set_local_unreadable(why);
}

pub(crate) fn local_unreadable() -> Option<&'static str> {
    runtime().local_unreadable()
}

// What stopped the last sync, shown as a lasting notice until a sync goes through (app.js attentionNotice), in place
// of the same message as a toast every 20 seconds. `ended` asks the person to sign in again.
pub(crate) const SYNC_PAUSED: &str =
    "Sync is paused because another device uses a newer version of Noticas. Update Noticas on this device to resume. Your changes here are kept.";
pub(crate) const SESSION_ENDED: &str = "This session has ended. Sign in again to use this account. Your changes here are kept.";

pub(crate) fn set_sync_trouble(t: Option<(String, bool)>) {
    runtime().set_sync_trouble(t);
}

pub(crate) fn sync_trouble() -> Option<(String, bool)> {
    runtime().sync_trouble()
}

// Edits don't wait for a sync (sync.js keeps the device's record apart from the network). A sync, or a sharing
// action, reads this device's copy, works with the server for as long as it takes, and saves its result; edits
// made meanwhile are saved at once as usual, and also noted here, to be made again on top of that result when it is
// saved. STORE_LOCK keeps each read-and-save whole; LONG_GATE lets one such network round run at a time, and holds
// back what can't be made again on top of it (resolving a conflict, a recovery copy, a backup, signing out).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct FileStamp {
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

fn canonical_dir(dir: &Path) -> PathBuf {
    {
        let guard = hold(&runtime().canonical_dirs);
        if let Some(cached) = guard.as_ref().and_then(|m| m.get(dir)) {
            return cached.clone();
        }
    }
    let resolved = fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf());
    if resolved.exists() {
        let mut guard = hold(&runtime().canonical_dirs);
        let map = guard.get_or_insert_with(HashMap::new);
        if !map.contains_key(dir) && map.len() >= MAX_CACHED_STORES * 2 {
            map.clear();
        }
        map.insert(dir.to_path_buf(), resolved.clone());
    }
    resolved
}

fn invalidate_store_cache_key(key: &Path) {
    if let Some(map) = hold(&runtime().store_cache).as_mut() {
        map.remove(key);
    }
}

pub(crate) fn invalidate_store_cache(dir: &Path) {
    let key = canonical_dir(dir);
    if let Some(map) = hold(&runtime().store_cache).as_mut() {
        map.remove(&key);
        map.remove(dir);
    }
    if let Some(map) = hold(&runtime().canonical_dirs).as_mut() {
        map.remove(dir);
    }
}

fn put_cached_store_arc(key: PathBuf, file_stamp: FileStamp, store: Arc<LocalStore>) {
    let mut guard = hold(&runtime().store_cache);
    let map = guard.get_or_insert_with(HashMap::new);
    if !map.contains_key(&key) && map.len() >= MAX_CACHED_STORES {
        if let Some(evict) = map.keys().next().cloned() {
            map.remove(&evict);
        }
    }
    map.insert(key, (file_stamp, store));
}

#[cfg(test)]
pub(crate) fn clear_store_cache() {
    if let Some(map) = hold(&runtime().store_cache).as_mut() {
        map.clear();
    }
    if let Some(map) = hold(&runtime().canonical_dirs).as_mut() {
        map.clear();
    }
    if let Some(map) = hold(&runtime().theme_cache).as_mut() {
        map.clear();
    }
    if let Some(map) = hold(&runtime().account_cache).as_mut() {
        map.clear();
    }
    if let Some(map) = hold(&runtime().synced_base_rev).as_mut() {
        map.clear();
    }
}

#[derive(Serialize)]
struct DiskLocalStore<'a> {
    workspace: &'a Workspace,
    revision: &'a Option<String>,
    generation: u64,
    pending: bool,
    shared_lists: &'a HashMap<String, Value>,
    shared_categories: &'a HashMap<String, Value>,
}

fn sync_base_file(dir: &Path, key: &Path, base: Option<&SyncBase>) -> Result<(), String> {
    let base_path = dir.join("sync_base.json");
    match base {
        Some(b) => {
            let already_saved = {
                let guard = hold(&runtime().synced_base_rev);
                guard
                    .as_ref()
                    .and_then(|m| m.get(key))
                    .is_some_and(|r| r == &b.revision)
            } && base_path.exists();
            if !already_saved {
                let bytes = serde_json::to_vec(b).map_err(|e| e.to_string())?;
                write_atomic(&base_path, &bytes)?;
                let mut guard = hold(&runtime().synced_base_rev);
                guard
                    .get_or_insert_with(HashMap::new)
                    .insert(key.to_path_buf(), b.revision.clone());
            }
        }
        None => {
            let had_cached = {
                let mut guard = hold(&runtime().synced_base_rev);
                guard.as_mut().and_then(|m| m.remove(key)).is_some()
            };
            if had_cached || base_path.exists() {
                let _ = fs::remove_file(&base_path);
            }
        }
    }
    Ok(())
}

fn same_except_selected(a: &Workspace, b: &Workspace) -> bool {
    a.version == b.version
        && a.haptics == b.haptics
        && a.categories == b.categories
        && a.trash == b.trash
}

/// A network round with this device's copy: while it lasts, edits are noted to be made again on its result.
pub(crate) struct LongRound {
    _gate: std::sync::MutexGuard<'static, ()>,
}

impl Drop for LongRound {
    fn drop(&mut self) {
        *hold(&runtime().journal) = None;
    }
}

pub(crate) fn begin_long() -> LongRound {
    LongRound { _gate: hold(&runtime().long_gate) }
}

/// This device's copy as a network round starts with it: edits from here on are noted.
pub(crate) fn read_for_long(dir: &Path) -> Option<LocalStore> {
    let _l = hold(&runtime().store_lock);
    *hold(&runtime().journal) = Some(Vec::new());
    read_local_store(dir)
}

fn note_edit(action: &Value, now: i64) {
    if let Some(j) = hold(&runtime().journal).as_mut() {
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
        if !crate::recovery::keep_workspace(dir, &acc.id, "device", &rev, &split_board(ws).0, now, Some("sync-replay")) {
            return Err("Could not save a recovery copy of changes made during sync.".to_string());
        }
    }
    Ok(())
}

pub(crate) fn store_content_eq(a: &LocalStore, b: &LocalStore) -> bool {
    a.revision == b.revision
        && a.generation == b.generation
        && a.pending == b.pending
        && a.base == b.base
        && a.shared_lists == b.shared_lists
        && a.shared_categories == b.shared_categories
        && a.workspace == b.workspace
}

/// Saves a network round's copy, with the edits made since it read this device's copy made again on top.
pub(crate) fn commit_store(dir: &Path, store: &mut LocalStore) -> Result<(), String> {
    commit_store_inner(dir, store, None).map(|_| ())
}

/// Saves only when `store` differs from `before` or the edit journal received edits during the round.
/// Returns `Ok(true)` if `workspace.json` was written, `Ok(false)` if unchanged.
pub(crate) fn commit_store_if_changed(
    dir: &Path,
    store: &mut LocalStore,
    before: &LocalStore,
) -> Result<bool, String> {
    commit_store_inner(dir, store, Some(before))
}

fn commit_store_inner(
    dir: &Path,
    store: &mut LocalStore,
    before_opt: Option<&LocalStore>,
) -> Result<bool, String> {
    let _l = hold(&runtime().store_lock);
    let edits: Vec<(Value, i64)> = hold(&runtime().journal).as_mut().map(std::mem::take).unwrap_or_default();
    if edits.is_empty() {
        if let Some(before) = before_opt {
            if store_content_eq(store, before) {
                return Ok(false);
            }
        }
    }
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
    write_local_store(dir, store)?;
    Ok(true)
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

pub(crate) fn read_local_store_locked(dir: &Path) -> Option<LocalStore> {
    let _l = hold(&runtime().store_lock);
    read_local_store(dir)
}

fn read_local_store_arc_locked(dir: &Path) -> Option<Arc<LocalStore>> {
    let _l = hold(&runtime().store_lock);
    read_local_store_arc(dir)
}

pub(crate) fn read_local_store(dir: &Path) -> Option<LocalStore> {
    read_local_store_arc(dir).map(|a| (*a).clone())
}

pub(crate) fn read_local_store_arc(dir: &Path) -> Option<Arc<LocalStore>> {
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
        let guard = hold(&runtime().store_cache);
        if let Some((cached_stamp, cached_store)) = guard.as_ref().and_then(|m| m.get(&key)) {
            if *cached_stamp == file_stamp {
                set_local_unreadable(None);
                cached_store
                    .stamp
                    .set(runtime().store_stamp.load(Ordering::SeqCst));
                return Some(Arc::clone(cached_store));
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
        Ok(mut store) => {
            // TEMPORARY: lists once were for tasks or for notes (convert_workspace_notes_lists).
            noticas_core::model::convert_workspace_notes_lists(&mut store.workspace);
            if store.base.is_none() {
                let base_path = dir.join("sync_base.json");
                if let Ok(base_text) = fs::read_to_string(&base_path) {
                    if let Ok(base) = serde_json::from_str::<SyncBase>(&base_text) {
                        store.base = Some(base);
                    }
                }
            }
            if let Some(base) = store.base.as_mut() {
                noticas_core::model::convert_workspace_notes_lists(&mut base.workspace);
            }
            for saved in store.shared_lists.values_mut() {
                if let Some(content) = saved.get_mut("content") {
                    noticas_core::shared_list::convert_shared_list_content(content);
                }
            }
            set_local_unreadable(None);
            store.stamp.set(runtime().store_stamp.load(Ordering::SeqCst));
            let arc = Arc::new(store);
            put_cached_store_arc(key, file_stamp, Arc::clone(&arc));
            Some(arc)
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

fn write_local_store_disk(dir: &Path, store: &LocalStore, fsync_file: bool) -> Result<(PathBuf, PathBuf), String> {
    if let Some(why) = local_unreadable() {
        return Err(why.to_string());
    }
    let ws_path = dir.join("workspace.json");
    let key = canonical_dir(dir);
    let hint = {
        let guard = hold(&runtime().store_cache);
        guard
            .as_ref()
            .and_then(|m| m.get(&key))
            .map(|(st, _)| st.len as usize + 512)
            .unwrap_or(4096)
    };
    sync_base_file(dir, &key, store.base.as_ref())?;
    let mut buf = Vec::with_capacity(hint);
    let disk = DiskLocalStore {
        workspace: &store.workspace,
        revision: &store.revision,
        generation: store.generation,
        pending: store.pending,
        shared_lists: &store.shared_lists,
        shared_categories: &store.shared_categories,
    };
    serde_json::to_writer(&mut buf, &disk).map_err(|e| e.to_string())?;
    write_atomic_opts(&ws_path, &buf, fsync_file)?;
    store.stamp.set(runtime().store_stamp.fetch_add(1, Ordering::SeqCst) + 1);
    let final_key = canonical_dir(dir);
    Ok((ws_path, final_key))
}

fn cache_saved_store(ws_path: &Path, final_key: PathBuf, arc: Arc<LocalStore>) {
    if let Ok(meta) = fs::metadata(ws_path) {
        put_cached_store_arc(final_key, FileStamp::from_meta(&meta), arc);
    } else {
        invalidate_store_cache_key(&final_key);
    }
}

pub(crate) fn write_local_store(dir: &Path, store: &LocalStore) -> Result<(), String> {
    write_local_store_with_durability(dir, store, true)
}

fn write_local_store_with_durability(dir: &Path, store: &LocalStore, fsync_file: bool) -> Result<(), String> {
    let (ws_path, final_key) = write_local_store_disk(dir, store, fsync_file)?;
    cache_saved_store(&ws_path, final_key, Arc::new(store.clone()));
    Ok(())
}

fn write_local_store_owned(dir: &Path, store: LocalStore, fsync_file: bool) -> Result<Arc<LocalStore>, String> {
    let (ws_path, final_key) = write_local_store_disk(dir, &store, fsync_file)?;
    let arc = Arc::new(store);
    cache_saved_store(&ws_path, final_key, Arc::clone(&arc));
    Ok(arc)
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
        *hold(&runtime().workspace_key_cache) = Some((acc.id.clone(), wrapped.clone(), Zeroizing::new(*key)));
        return Ok(key);
    }
    let raw = from_base64url(&acc.workspace_key_b64).map_err(|_| "Invalid workspace key.".to_string())?;
    let arr: [u8; 32] = raw.try_into().map_err(|_| "Invalid workspace key length.".to_string())?;
    Ok(Zeroizing::new(arr))
}


pub(crate) fn open_local_impl(storage_dir: &str, demo_mode: bool) -> String {
    let dir = dir_path(storage_dir);
    let _store = hold(&runtime().store_lock);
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

    let store = match read_local_store_arc(&dir) {
        Some(s) => s,
        None => {
            let ws = initial_state(acc.as_ref().map(|a| a.id.as_str()));
            let s = LocalStore {
                workspace: ws,
                revision: None,
                generation: 0,
                pending: false,
                base: None,
                shared_lists: HashMap::new(),
                shared_categories: HashMap::new(),
                stamp: Default::default(),
            };
            match write_local_store_owned(&dir, s, true) {
                Ok(arc) => arc,
                Err(_) => Arc::new(LocalStore {
                    workspace: initial_state(acc.as_ref().map(|a| a.id.as_str())),
                    revision: None,
                    generation: 0,
                    pending: false,
                    base: None,
                    shared_lists: HashMap::new(),
                    shared_categories: HashMap::new(),
                    stamp: Default::default(),
                }),
            }
        }
    };
    ok_board_response_with_theme(&dir, &store, acc.as_ref(), if demo_mode { "demo" } else { "local" }, theme)
}

pub(crate) fn transition_impl(storage_dir: &str, action_json: &str, now_ms: i64) -> String {
    let dir = dir_path(storage_dir);
    let mut action: Value = match serde_json::from_str(action_json) {
        Ok(v) => v,
        Err(e) => return err_json(&format!("Invalid action JSON: {e}")),
    };
    let kind_of = action
        .get("type")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    // What can't be made again on top of a sync's result waits for it.
    let _gate = matches!(
        kind_of.as_str(),
        "sync.resolve" | "sync.resolveMerge" | "sync.resolveDiffs" | "recovery.restore" | "recovery.remove" | "recovery.add"
    )
    .then(|| hold(&runtime().long_gate));
    let _store = hold(&runtime().store_lock);
    transition_action_locked(&dir, &mut action, &kind_of, now_ms)
}

fn transition_action_locked(dir: &Path, action: &mut Value, kind_of: &str, now_ms: i64) -> String {
    let acc = read_account(dir);
    if action.get("type").and_then(|v| v.as_str()) == Some("theme") {
        let mut theme = read_theme(dir);
        if let Some(m) = action.get("mode").and_then(|v| v.as_str()) {
            theme.mode = m.to_string();
        }
        if let Some(l) = action.get("light").and_then(|v| v.as_str()) {
            theme.light = l.to_string();
        }
        if let Some(d) = action.get("dark").and_then(|v| v.as_str()) {
            theme.dark = d.to_string();
        }
        if let Some(c) = action.get("corners").and_then(|v| v.as_str()) {
            if matches!(c, "theme" | "sharp" | "rounded" | "rounder") {
                theme.corners = c.to_string();
            }
        }
        if let Some(f) = action.get("font").and_then(|v| v.as_str()) {
            if matches!(f, "theme" | "mono" | "sans") {
                theme.font = f.to_string();
            }
        }
        if let Err(e) = write_theme(dir, &theme) {
            return err_json(&e);
        }
        let store = read_local_store_arc(dir).unwrap_or_else(|| {
            Arc::new(LocalStore {
                workspace: initial_state(acc.as_ref().map(|a| a.id.as_str())),
                revision: None,
                generation: 0,
                pending: false,
                base: None,
                shared_lists: HashMap::new(),
                shared_categories: HashMap::new(),
                stamp: Default::default(),
            })
        });
        return ok_meta_response_with_theme(dir, &store, acc.as_ref(), "local", theme);
    }

    // Fast path for `category.select` when trash is empty and version is current:
    // avoids full workspace clone, validation, size check, deep PartialEq, fsync, and full board serialization.
    if kind_of == "category.select" {
        if let Some(existing) = read_local_store_arc(dir) {
            if existing.workspace.trash.is_empty()
                && (1..=noticas_core::model::WORKSPACE_VERSION).contains(&existing.workspace.version)
            {
                let target_id = action.get("id").and_then(|v| v.as_str());
                let valid_target = target_id
                    .filter(|id| existing.workspace.categories.iter().any(|c| c.id == *id));
                let now = trusted_stamp(if now_ms > 0 { now_ms } else { now_unix_ms() });
                if valid_target.is_none()
                    || existing.workspace.selected_id.as_deref() == valid_target
                {
                    note_edit(action, now);
                    return ok_meta_response(dir, &existing, acc.as_ref(), "unchanged");
                }
                let mut next_store = (*existing).clone();
                next_store.workspace.selected_id = valid_target.map(str::to_string);
                let saved = match write_local_store_owned(dir, next_store, false) {
                    Ok(arc) => arc,
                    Err(e) => return err_json(&e),
                };
                note_edit(action, now);
                return ok_meta_response(dir, &saved, acc.as_ref(), "unchanged");
            }
        }
    }

    let mut store = read_local_store(dir).unwrap_or_else(|| LocalStore {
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
    if kind == "sync.resolve" || kind == "sync.resolveMerge" || kind == "sync.resolveDiffs" {
        return resolve_conflict(dir, &mut store, acc.as_ref(), action, now);
    }
    if kind == "recovery.restore" {
        // As restoring a backup: the copy replaces this device's own lists; shared lists stay.
        let (Some(a), Some(id)) = (acc.as_ref(), action.get("id").and_then(|v| v.as_str())) else {
            return err_json("This backup couldn’t be read.");
        };
        let Some(ws) = crate::recovery::find(dir, &a.id, id).and_then(|c| c.workspace) else {
            return err_json("This backup couldn’t be read.");
        };
        let restored = match restored_workspace(&ws, &store.workspace) {
            Ok(w) => w,
            Err(e) => return err_json(&e.to_string()),
        };
        crate::images::note_change(dir, &store.workspace, &restored);
        store.workspace = restored;
        store.pending = true;
        if let Err(e) = write_local_store(dir, &store) {
            return err_json(&e);
        }
        return ok_board_response(dir, &store, acc.as_ref(), "pending");
    }
    if kind == "recovery.remove" {
        let (Some(a), Some(id)) = (acc.as_ref(), action.get("id").and_then(|v| v.as_str())) else {
            return err_json("Couldn’t remove the recovery copy. Try again.");
        };
        if !crate::recovery::remove(dir, &a.id, id) {
            return err_json("Couldn’t remove the recovery copy. Try again.");
        }
        return ok_board_response(dir, &store, acc.as_ref(), "local");
    }
    if kind == "recovery.add" {
        // As the web's addRecoveredList: the copy goes into the category that is open as a list of the person's
        // own, and is let go of once the list is on the board.
        let (Some(a), Some(id)) = (acc.as_ref(), action.get("id").and_then(|v| v.as_str())) else {
            return err_json("Couldn’t add this list. Try again.");
        };
        let Some(copy) = crate::recovery::find(dir, &a.id, id) else {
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
        crate::images::note_change(dir, &store.workspace, &next_ws);
        store.workspace = next_ws;
        store.pending = true;
        if let Err(e) = write_local_store(dir, &store) {
            return err_json(&e);
        }
        let _ = crate::recovery::remove(dir, &a.id, id);
        return ok_board_response(dir, &store, acc.as_ref(), "pending");
    }
    stamp_replay_ids(&store.workspace, action);
    if matches!(action.get("type").and_then(|v| v.as_str()), Some("task.toggle" | "task.reminder-done"))
        && action.get("localNowMs").is_none()
    {
        if let Some(obj) = action.as_object_mut() {
            obj.insert("localNowMs".to_string(), Value::Number(noticas_remote::local_time::wall_clock_ms(now).into()));
        }
    }
    let kind = action.get("type").and_then(|v| v.as_str()).unwrap_or("");
    let next_ws = match transition(&store.workspace, action, now) {
        Ok(w) => w,
        Err(e) => return err_json(&e.to_string()),
    };
    // Which category is open is this device's own choice: it is saved here but sends nothing (sync.js
    // saveWorkspace preferenceOnly), so another device's choice never moves this one.
    if kind == "category.select" && same_except_selected(&next_ws, &store.workspace) {
        store.workspace = next_ws;
        let saved = match write_local_store_owned(dir, store, false) {
            Ok(arc) => arc,
            Err(e) => return err_json(&e),
        };
        note_edit(action, now);
        return ok_meta_response(dir, &saved, acc.as_ref(), "unchanged");
    }

    if store.base.is_none() {
        if let Some(ref rev) = store.revision {
            store.base = Some(SyncBase {
                revision: rev.clone(),
                workspace: split_board(&store.workspace).0,
            });
        }
    }
    if action_may_add_or_move_images(kind) {
        crate::images::note_change(dir, &store.workspace, &next_ws);
    }
    let mut next_ws = next_ws;
    next_ws.extra.insert("updatedAt".into(), Value::Number(now.into()));
    store.workspace = next_ws;
    store.pending = true;
    let saved = match write_local_store_owned(dir, store, true) {
        Ok(arc) => arc,
        Err(e) => return err_json(&e),
    };
    note_edit(action, now);
    if kind == "haptics" {
        return ok_meta_response(dir, &saved, acc.as_ref(), "pending");
    }
    ok_board_response(dir, &saved, acc.as_ref(), "pending")
}

#[inline]
fn action_may_add_or_move_images(kind: &str) -> bool {
    !matches!(
        kind,
        "category.select"
            | "haptics"
            | "task.toggle"
            | "task.later"
            | "task.reminder"
            | "task.reminder-done"
            | "task.delete"
            | "list.rename"
            | "list.sort"
            | "list.delete"
            | "category.rename"
            | "category.archive"
            | "category.unarchive"
            | "category.move"
            | "category.delete"
            | "trash.purge"
    )
}

pub(crate) fn apply_reminder_action_impl(storage_dir: &str, action_type: &str, task_id: &str, now_ms: i64) -> String {
    let dir = dir_path(storage_dir);
    let _store = hold(&runtime().store_lock);
    let Some(store) = read_local_store(&dir) else {
        return err_json("No workspace on device.");
    };
    let now = if now_ms > 0 { now_ms } else { now_unix_ms() };
    let parts: Vec<&str> = action_type.split('|').collect();
    let kind = parts.first().copied().unwrap_or(action_type);
    let current_task = store
        .workspace
        .categories
        .iter()
        .flat_map(|c| c.lists.iter())
        .flat_map(|l| l.tasks.iter())
        .find(|t| t.id == task_id);

    // Optional stale-reminder guard: "done|expDate|expTime" or "later|nextDate|nextTime|expDate|expTime"
    let expected = if kind == "done" && parts.len() >= 3 {
        Some((parts[1], parts[2]))
    } else if kind == "later" && parts.len() >= 5 {
        Some((parts[3], parts[4]))
    } else {
        None
    };
    if let Some((exp_date, exp_time)) = expected {
        if !exp_date.is_empty() {
            let matches_current = current_task
                .and_then(|t| t.reminder.as_ref())
                .is_some_and(|r| r.date == exp_date && r.time.as_deref().unwrap_or("") == exp_time);
            if !matches_current {
                return ok_board_response(&dir, &store, read_account(&dir).as_ref(), "local");
            }
        }
    }

    let mut act = if kind == "done" {
        if current_task.is_some_and(|t| t.done) {
            return ok_board_response(&dir, &store, read_account(&dir).as_ref(), "local");
        }
        if current_task.is_some_and(is_note) {
            json!({ "type": "task.reminder-done", "id": task_id, "localNowMs": noticas_remote::local_time::wall_clock_ms(now) })
        } else {
            json!({ "type": "task.toggle", "id": task_id })
        }
    } else if kind == "later" && parts.len() >= 3 && !parts[1].is_empty() {
        let next_date = parts[1].to_string();
        let next_time = if parts[2].is_empty() { Value::Null } else { Value::String(parts[2].to_string()) };
        json!({ "type": "task.later", "id": task_id, "date": next_date, "time": next_time })
    } else {
        // Fallback when caller did not provide local date/time: compute +3h up to 21:00 else tomorrow 09:00 in local time.
        let local_now = noticas_remote::local_time::wall_clock_ms(now);
        let (y, m, d, h, _, _) = epoch_ms_to_ymd_hm(local_now);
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
    let kind_of = act.get("type").and_then(|v| v.as_str()).unwrap_or("").to_string();
    transition_action_locked(&dir, &mut act, &kind_of, now)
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

pub(crate) fn search_impl(storage_dir: &str, query: &str) -> String {
    let dir = dir_path(storage_dir);
    let Some(store) = read_local_store_arc_locked(&dir) else {
        return "{\"ok\":true,\"results\":[]}".to_string();
    };
    let hits = search_tasks(&store.workspace, query);
    if hits.is_empty() {
        return "{\"ok\":true,\"results\":[]}".to_string();
    }
    let mut results = Vec::with_capacity(hits.len());
    if hits.len() <= 32 {
        for h in hits {
            if let Some(cat) = store.workspace.categories.iter().find(|c| c.id == h.category_id) {
                if let Some(list) = cat.lists.iter().find(|l| l.id == h.list_id) {
                    if let Some(task) = list.tasks.iter().find(|t| t.id == h.task_id) {
                        results.push(SearchResultItem {
                            task_id: &task.id,
                            list_id: &list.id,
                            category_id: &cat.id,
                            title: &task.title,
                            details: &task.details,
                            excerpt: h.excerpt,
                            done: task.done,
                            is_note: is_note(task),
                            list_name: &list.name,
                            category_name: &cat.name,
                        });
                    }
                }
            }
        }
    } else {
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
                for task in &list.tasks {
                    index.entry(task.id.as_str()).or_insert((task, list, cat, is_note(task)));
                }
            }
        }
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
    }
    serde_json::to_string(&SearchResponse { ok: true, results })
        .unwrap_or_else(|_| "{\"ok\":true,\"results\":[]}".to_string())
}

pub(crate) fn ingest_share_impl(
    storage_dir: &str,
    list_id: &str,
    subject: &str,
    text: &str,
    images_json: &str,
    now_ms: i64,
) -> String {
    let dir = dir_path(storage_dir);
    let _store = hold(&runtime().store_lock);
    let store = match read_local_store(&dir) {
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
    let mut act = json!({
        "type": "task.add",
        "listId": target_list_id,
        "title": title,
        "details": details,
        "images": images,
    });
    transition_action_locked(&dir, &mut act, "task.add", now_ms)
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
pub(crate) fn store_image_impl(storage_dir: &str, jpeg_bytes: &[u8], width: i32, height: i32) -> String {
    match store_image(storage_dir, jpeg_bytes, width, height) {
        Ok(img) => json!({ "ok": true, "image": img }).to_string(),
        Err(e) => err_json(&e),
    }
}

pub(crate) fn attach_image_impl(
    storage_dir: &str,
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
    let act = json!({
        "type": "task.images",
        "id": task_id,
        "add": img,
    });
    transition_impl(storage_dir, &act.to_string(), now_ms)
}

pub(crate) fn load_image_impl(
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
    if !noticas_core::crypto::is_uuid_lower(&img.id)
        || (!list_shared_id.is_empty() && !noticas_core::crypto::is_uuid_lower(list_shared_id))
    {
        return Vec::new();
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
                let primary = if list_shared_id.is_empty() {
                    acc.id.clone()
                } else {
                    list_shared_id.to_string()
                };
                let mut candidates = vec![primary];
                if let Some(store) = read_local_store_locked(&dir) {
                    let on_board = crate::images::placed(&store.workspace);
                    if let Some((_, folders)) = on_board.get(&img.id) {
                        for f in folders {
                            let remote_folder = if f.is_empty() { acc.id.clone() } else { f.clone() };
                            if !candidates.contains(&remote_folder) {
                                candidates.push(remote_folder);
                            }
                        }
                    }
                }
                if !candidates.contains(&acc.id) {
                    candidates.push(acc.id.clone());
                }
                for folder in &candidates {
                    if let Ok(Some(enc)) = client.download_image(&token, folder, &img.id) {
                        if let Ok(plain) = decrypt_image(&img, &enc) {
                            let _ = write_atomic(&local_path, &enc);
                            return plain;
                        }
                    }
                }
            }
        }
    }
    Vec::new()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("noticas-theme-test-{label}-{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn v1_theme_prefs_migrate_to_noticas_defaults_and_keep_mode() {
        let dir = temp_dir("migrate");
        fs::write(
            dir.join("theme.json"),
            r#"{"mode":"dark","light":"rose-pine","dark":"gruvbox","corners":"sharp","font":"mono"}"#,
        )
        .unwrap();

        let migrated = read_theme(&dir);
        assert_eq!(migrated.version, THEME_PREFS_VERSION);
        assert_eq!(migrated.mode, "dark");
        assert_eq!(migrated.light, "noticas-light");
        assert_eq!(migrated.dark, "noticas-dark");
        assert_eq!(migrated.corners, "theme");
        assert_eq!(migrated.font, "theme");

        // Subsequent appearance selection persists as v2 and is no longer reset.
        let res = transition_impl(
            dir.to_str().unwrap(),
            r#"{"type":"theme","mode":"dark","light":"noticas-light","dark":"gruvbox","corners":"sharp","font":"mono"}"#,
            0,
        );
        let parsed: Value = serde_json::from_str(&res).unwrap();
        assert_eq!(parsed["theme"]["dark"], "gruvbox");
        assert_eq!(parsed["theme"]["corners"], "sharp");
        assert_eq!(parsed["theme"]["font"], "mono");

        // Clear cache and re-read from disk to confirm persistence.
        hold(&runtime().theme_cache).as_mut().map(|m| m.remove(&dir));
        let reloaded = read_theme(&dir);
        assert_eq!(reloaded.version, THEME_PREFS_VERSION);
        assert_eq!(reloaded.mode, "dark");
        assert_eq!(reloaded.dark, "gruvbox");
        assert_eq!(reloaded.corners, "sharp");
        assert_eq!(reloaded.font, "mono");

        // Every corners choice is kept, and an unknown one leaves the last in place.
        for (sent, kept) in [("rounded", "rounded"), ("rounder", "rounder"), ("square", "rounder")] {
            transition_impl(
                dir.to_str().unwrap(),
                &format!(r#"{{"type":"theme","corners":"{sent}"}}"#),
                0,
            );
            hold(&runtime().theme_cache).as_mut().map(|m| m.remove(&dir));
            assert_eq!(read_theme(&dir).corners, kept);
        }

        let _ = fs::remove_dir_all(&dir);
    }
}

