mod account;
mod actions;
mod board_response;
mod cache;
mod import_export;
mod journal;
mod theme;

pub(crate) use account::{
    read_account, update_account, workspace_key_of, write_account, AccountState,
};
pub(crate) use actions::{
    apply_reminder_action_impl, attach_image_impl, ingest_share_impl, load_image_impl,
    open_local_impl, search_impl, store_image_impl, transition_impl,
};
pub(crate) use board_response::{err_json, ok_board_response, ok_board_response_with_local_images};
#[cfg(test)]
pub(crate) use cache::clear_store_cache;
pub(crate) use cache::{
    invalidate_store_cache, local_unreadable, read_local_store, read_local_store_locked,
    set_sync_trouble, sync_trouble, write_local_store,
};
pub(crate) use import_export::{
    backup_summary_impl, import_backup_impl, import_google_keep_impl, import_google_tasks_impl,
    import_google_tasks_with_tz_impl, plan_google_keep_impl, plan_google_tasks_impl,
};
pub(crate) use journal::{begin_long, commit_store, commit_store_if_changed, read_for_long};
pub(crate) use theme::{read_theme, ThemePrefs};

use noticas_core::model::Workspace;
use noticas_remote::atomic_fs::{self, AtomicWriteOptions};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

pub(super) const MAX_CACHED_STORES: usize = 16;

// Why this device's saved copy can't be opened, while it can't: it is then left as it is (sync.js readOnly), never
// written over, uploaded or replaced by a fresh workspace.
pub(crate) const SAVED_UNREADABLE: &str =
    "Saved data could not be read. Your workspace has been left on this device.";
pub(crate) const SAVED_BY_NEWER: &str =
    "This workspace was saved by a newer version of Noticas. Update Noticas on this device to open it. Your workspace has been left on this device.";

// What stopped the last sync, shown as a lasting notice until a sync goes through (app.js attentionNotice), in place
// of the same message as a toast every 20 seconds. `ended` asks the person to sign in again.
pub(crate) const SYNC_PAUSED: &str =
    "Sync is paused because another device uses a newer version of Noticas. Update Noticas on this device to resume. Your changes here are kept.";
pub(crate) const SESSION_ENDED: &str =
    "This session has ended. Sign in again to use this account. Your changes here are kept.";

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
    /// True when this store was seeded from a migrated local-mode workspace: the first sync with
    /// an existing cloud account 3-way merges using `empty_state()` as base instead of `initial_state(acc.id)`.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub(crate) started_blank: bool,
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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct FileStamp {
    pub(super) len: u64,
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
    pub(super) fn from_meta(meta: &fs::Metadata) -> Self {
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

pub(crate) fn dir_path(storage_dir: &str) -> PathBuf {
    PathBuf::from(storage_dir)
}

pub(crate) fn file_stamp_opt(path: &Path) -> Option<FileStamp> {
    fs::metadata(path).ok().map(|m| FileStamp::from_meta(&m))
}

pub(crate) fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    atomic_fs::write_atomic_bytes(path, bytes)
}

pub(super) fn write_atomic_opts(path: &Path, bytes: &[u8], fsync_file: bool) -> Result<(), String> {
    atomic_fs::write_atomic_opts(
        path,
        bytes,
        AtomicWriteOptions {
            fsync: fsync_file,
            mode: None,
            private_parent_dir: false,
        },
    )
}
