use crate::conflict::Conflict;
use crate::recovery::RecoverySummary;
use crate::store::{AccountState, FileStamp, LocalStore, ThemePrefs};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use zeroize::Zeroizing;

type StoreCacheMap = HashMap<PathBuf, (FileStamp, Arc<LocalStore>)>;
type ThemeCacheMap = HashMap<PathBuf, (Option<FileStamp>, ThemePrefs)>;
type AccountCacheMap = HashMap<PathBuf, (Option<FileStamp>, Option<AccountState>)>;
type RecoverySummaryCacheMap = HashMap<PathBuf, (Option<FileStamp>, Vec<RecoverySummary>)>;
type ConflictCacheMap = HashMap<PathBuf, (Option<FileStamp>, Option<Arc<Conflict>>)>;
type CachedWorkspaceKey = (String, String, Zeroizing<[u8; 32]>);

/// Consolidated process-global synchronization and runtime state for the Android JNI bridge.
///
/// Each field keeps its own `Mutex` or `Atomic*` rather than wrapping the whole struct in an
/// outer `Mutex`, preserving the exact lock-ordering and concurrency behavior of the original
/// statics.
pub struct RuntimeState {
    // From lib.rs (account / atomic file writes)
    pub(crate) account_lock: Mutex<()>,
    pub(crate) refresh_lock: Mutex<()>,
    pub(crate) recovery_lock: Mutex<()>,
    pub(crate) next_atomic_tmp: AtomicU64,

    // From lib.rs (local readability & sync status notices)
    local_unreadable: Mutex<Option<&'static str>>,
    sync_trouble: Mutex<Option<(String, bool)>>,
    newer_cloud: Mutex<Option<String>>,

    // From lib.rs (store locking, long-round journal, stamp & cache)
    pub(crate) store_lock: Mutex<()>,
    pub(crate) long_gate: Mutex<()>,
    pub(crate) journal: Mutex<Option<Vec<(Value, i64)>>>,
    pub(crate) store_stamp: AtomicU64,
    pub(crate) store_cache: Mutex<Option<StoreCacheMap>>,
    pub(crate) canonical_dirs: Mutex<Option<HashMap<PathBuf, PathBuf>>>,
    pub(crate) theme_cache: Mutex<Option<ThemeCacheMap>>,
    pub(crate) account_cache: Mutex<Option<AccountCacheMap>>,
    pub(crate) recovery_summary_cache: Mutex<Option<RecoverySummaryCacheMap>>,
    pub(crate) conflict_cache: Mutex<Option<ConflictCacheMap>>,
    pub(crate) synced_base_rev: Mutex<Option<HashMap<PathBuf, String>>>,
    pub(crate) workspace_key_cache: Mutex<Option<CachedWorkspaceKey>>,
    pub(crate) last_maintenance_rev: Mutex<Option<HashMap<PathBuf, String>>>,

    // From sharing/ (board notices & background job throttling)
    gone_notices: Mutex<Vec<Value>>,
    last_rotation: Mutex<Option<HashMap<String, i64>>>,
    sync_heads_unsupported: Mutex<Option<HashSet<String>>>,
    last_confirmed_lists: Mutex<Option<HashSet<String>>>,
    answered_handovers: Mutex<Option<HashMap<String, String>>>,

    // From images.rs (storage full notifications & upload queue lock)
    pub(crate) told_full: AtomicBool,
    pub(crate) told_shared_full: AtomicBool,
    pub(crate) queue_lock: Mutex<()>,
}

impl RuntimeState {
    pub const fn new() -> Self {
        Self {
            account_lock: Mutex::new(()),
            refresh_lock: Mutex::new(()),
            recovery_lock: Mutex::new(()),
            next_atomic_tmp: AtomicU64::new(0),
            local_unreadable: Mutex::new(None),
            sync_trouble: Mutex::new(None),
            newer_cloud: Mutex::new(None),
            store_lock: Mutex::new(()),
            long_gate: Mutex::new(()),
            journal: Mutex::new(None),
            store_stamp: AtomicU64::new(0),
            store_cache: Mutex::new(None),
            canonical_dirs: Mutex::new(None),
            theme_cache: Mutex::new(None),
            account_cache: Mutex::new(None),
            recovery_summary_cache: Mutex::new(None),
            conflict_cache: Mutex::new(None),
            synced_base_rev: Mutex::new(None),
            workspace_key_cache: Mutex::new(None),
            last_maintenance_rev: Mutex::new(None),
            gone_notices: Mutex::new(Vec::new()),
            last_rotation: Mutex::new(None),
            sync_heads_unsupported: Mutex::new(None),
            last_confirmed_lists: Mutex::new(None),
            answered_handovers: Mutex::new(None),
            told_full: AtomicBool::new(false),
            told_shared_full: AtomicBool::new(false),
            queue_lock: Mutex::new(()),
        }
    }

    pub(crate) fn hold_account_lock(&self) -> MutexGuard<'_, ()> {
        hold(&self.account_lock)
    }

    pub(crate) fn next_atomic_tmp_seq(&self) -> u64 {
        self.next_atomic_tmp.fetch_add(1, Ordering::Relaxed)
    }

    pub(crate) fn set_local_unreadable(&self, why: Option<&'static str>) {
        *hold(&self.local_unreadable) = why;
    }

    pub(crate) fn local_unreadable(&self) -> Option<&'static str> {
        *hold(&self.local_unreadable)
    }

    pub(crate) fn set_sync_trouble(&self, t: Option<(String, bool)>) {
        *hold(&self.sync_trouble) = t;
    }

    pub(crate) fn sync_trouble(&self) -> Option<(String, bool)> {
        hold(&self.sync_trouble).clone()
    }

    pub(crate) fn set_newer_cloud(&self, rev: Option<String>) {
        *hold(&self.newer_cloud) = rev;
    }

    pub(crate) fn newer_cloud(&self) -> Option<String> {
        hold(&self.newer_cloud).clone()
    }

    pub(crate) fn push_notice(&self, n: Value) {
        hold(&self.gone_notices).push(n);
    }

    pub(crate) fn take_gone_notices(&self) -> Vec<Value> {
        std::mem::take(&mut *hold(&self.gone_notices))
    }

    pub(crate) fn has_gone_notices(&self) -> bool {
        !hold(&self.gone_notices).is_empty()
    }

    pub(crate) fn last_maintenance_matches(&self, dir: &std::path::Path, rev: Option<&str>) -> bool {
        let Some(rev) = rev else { return false };
        hold(&self.last_maintenance_rev)
            .as_ref()
            .and_then(|m| m.get(dir))
            .is_some_and(|r| r == rev)
    }

    pub(crate) fn note_maintenance_rev(&self, dir: &std::path::Path, rev: Option<&str>) {
        let Some(rev) = rev else { return };
        let mut guard = hold(&self.last_maintenance_rev);
        guard
            .get_or_insert_with(HashMap::new)
            .insert(dir.to_path_buf(), rev.to_string());
    }

    /// Whether the background job `key` may run now, at most once every `every` ms, noting the run.
    pub(crate) fn may_run(&self, key: &str, every: i64, now: i64) -> bool {
        let mut guard = hold(&self.last_rotation);
        let map = guard.get_or_insert_with(HashMap::new);
        if map.get(key).is_some_and(|t| now - t < every) {
            return false;
        }
        map.insert(key.to_string(), now);
        true
    }

    /// Notes that the server took a yes to the handover with this signature, so it isn't given to it again.
    pub(crate) fn note_handover_answered(&self, sid: &str, signature: &str) {
        hold(&self.answered_handovers)
            .get_or_insert_with(HashMap::new)
            .insert(sid.to_string(), signature.to_string());
    }

    pub(crate) fn handover_answered(&self, sid: &str, signature: &str) -> bool {
        hold(&self.answered_handovers)
            .as_ref()
            .and_then(|m| m.get(sid))
            .is_some_and(|s| s == signature)
    }

    pub(crate) fn is_sync_heads_unsupported(&self, base_url: &str) -> bool {
        hold(&self.sync_heads_unsupported)
            .as_ref()
            .is_some_and(|s| s.contains(base_url))
    }

    pub(crate) fn mark_sync_heads_unsupported(&self, base_url: &str) {
        hold(&self.sync_heads_unsupported)
            .get_or_insert_with(HashSet::new)
            .insert(base_url.to_string());
    }

    pub(crate) fn set_last_confirmed_lists(&self, lists: HashSet<String>) {
        *hold(&self.last_confirmed_lists) = Some(lists);
    }

    pub(crate) fn last_confirmed_lists(&self) -> HashSet<String> {
        hold(&self.last_confirmed_lists).clone().unwrap_or_default()
    }

    pub(crate) fn reset_for_account_exit(&self, dir: &std::path::Path) {
        self.set_local_unreadable(None);
        self.set_sync_trouble(None);
        self.set_newer_cloud(None);
        let _ = self.take_gone_notices();
        self.reset_image_full_flags();
        if let Some(map) = hold(&self.synced_base_rev).as_mut() {
            map.remove(dir);
        }
        if let Some(map) = hold(&self.account_cache).as_mut() {
            map.remove(dir);
        }
        if let Some(map) = hold(&self.last_maintenance_rev).as_mut() {
            map.remove(dir);
        }
        *hold(&self.workspace_key_cache) = None;
        *hold(&self.sync_heads_unsupported) = None;
        *hold(&self.last_confirmed_lists) = None;
        noticas_core::crypto::reset_trusted_time();
    }

    pub(crate) fn hold_queue_lock(&self) -> MutexGuard<'_, ()> {
        hold(&self.queue_lock)
    }

    pub(crate) fn reset_image_full_flags(&self) {
        self.told_full.store(false, Ordering::Relaxed);
        self.told_shared_full.store(false, Ordering::Relaxed);
    }

    pub(crate) fn told_full_flag(&self, shared: bool) -> &AtomicBool {
        if shared {
            &self.told_shared_full
        } else {
            &self.told_full
        }
    }
}

static RUNTIME: RuntimeState = RuntimeState::new();

pub(crate) fn runtime() -> &'static RuntimeState {
    &RUNTIME
}

pub(crate) fn hold<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn independent_runtime_instances_do_not_leak_state() {
        let rt_a = RuntimeState::new();
        let rt_b = RuntimeState::new();

        // Notices are isolated per instance.
        rt_a.push_notice(json!({ "message": "from-a" }));
        assert!(rt_b.take_gone_notices().is_empty());
        assert_eq!(rt_a.take_gone_notices(), vec![json!({ "message": "from-a" })]);
        assert!(rt_a.take_gone_notices().is_empty());

        // Rotation / background job throttling timestamps are isolated.
        assert!(rt_a.may_run("rot:list-1", 10_000, 1_000));
        assert!(!rt_a.may_run("rot:list-1", 10_000, 5_000));
        assert!(rt_b.may_run("rot:list-1", 10_000, 5_000));

        // local_unreadable does not leak across instances.
        rt_a.set_local_unreadable(Some("corrupt"));
        assert_eq!(rt_a.local_unreadable(), Some("corrupt"));
        assert_eq!(rt_b.local_unreadable(), None);

        // sync_trouble and newer_cloud do not leak across instances.
        rt_a.set_sync_trouble(Some(("trouble".to_string(), true)));
        rt_a.set_newer_cloud(Some("rev-99".to_string()));
        assert_eq!(rt_b.sync_trouble(), None);
        assert_eq!(rt_b.newer_cloud(), None);

        // Image full flags are isolated per instance.
        rt_a.told_full_flag(false).store(true, Ordering::Relaxed);
        rt_a.told_full_flag(true).store(true, Ordering::Relaxed);
        assert!(!rt_b.told_full_flag(false).load(Ordering::Relaxed));
        assert!(!rt_b.told_full_flag(true).load(Ordering::Relaxed));
        rt_a.reset_image_full_flags();
        assert!(!rt_a.told_full_flag(false).load(Ordering::Relaxed));
        assert!(!rt_a.told_full_flag(true).load(Ordering::Relaxed));

        // Maintenance revision tracking & workspace key cache clear on account exit.
        let dir = PathBuf::from("/tmp/noticas-rt-test");
        assert!(!rt_a.last_maintenance_matches(&dir, Some("rev-1")));
        rt_a.note_maintenance_rev(&dir, Some("rev-1"));
        assert!(rt_a.last_maintenance_matches(&dir, Some("rev-1")));
        assert!(!rt_a.last_maintenance_matches(&dir, Some("rev-2")));
        *hold(&rt_a.workspace_key_cache) = Some((
            "acc-1".to_string(),
            "wrapped-1".to_string(),
            Zeroizing::new([7u8; 32]),
        ));
        rt_a.reset_for_account_exit(&dir);
        assert!(!rt_a.last_maintenance_matches(&dir, Some("rev-1")));
        assert!(hold(&rt_a.workspace_key_cache).is_none());
    }
}
