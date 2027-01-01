use super::{
    write_atomic, write_atomic_opts, FileStamp, LocalStore, SyncBase, MAX_CACHED_STORES,
    SAVED_BY_NEWER, SAVED_UNREADABLE,
};
use crate::runtime::{hold, runtime};
use noticas_core::model::Workspace;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::Arc;

pub(crate) fn set_local_unreadable(why: Option<&'static str>) {
    runtime().set_local_unreadable(why);
}

pub(crate) fn local_unreadable() -> Option<&'static str> {
    runtime().local_unreadable()
}

pub(crate) fn set_sync_trouble(t: Option<(String, bool)>) {
    runtime().set_sync_trouble(t);
}

pub(crate) fn sync_trouble() -> Option<(String, bool)> {
    runtime().sync_trouble()
}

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
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    started_blank: bool,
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

pub(super) fn store_content_eq(a: &LocalStore, b: &LocalStore) -> bool {
    a.revision == b.revision
        && a.generation == b.generation
        && a.pending == b.pending
        && a.started_blank == b.started_blank
        && a.base == b.base
        && a.shared_lists == b.shared_lists
        && a.shared_categories == b.shared_categories
        && a.workspace == b.workspace
}

pub(crate) fn read_local_store_locked(dir: &Path) -> Option<LocalStore> {
    let _l = hold(&runtime().store_lock);
    read_local_store(dir)
}

pub(super) fn read_local_store_arc_locked(dir: &Path) -> Option<Arc<LocalStore>> {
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
            invalidate_store_cache_key(&key);
            set_local_unreadable(None);
            return None;
        }
        Err(_) => {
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
            store
                .stamp
                .set(runtime().store_stamp.load(Ordering::SeqCst));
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
            set_local_unreadable(Some(if newer {
                SAVED_BY_NEWER
            } else {
                SAVED_UNREADABLE
            }));
            None
        }
    }
}

fn write_local_store_disk(
    dir: &Path,
    store: &LocalStore,
    fsync_file: bool,
) -> Result<(PathBuf, PathBuf), String> {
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
        started_blank: store.started_blank,
        shared_lists: &store.shared_lists,
        shared_categories: &store.shared_categories,
    };
    serde_json::to_writer(&mut buf, &disk).map_err(|e| e.to_string())?;
    write_atomic_opts(&ws_path, &buf, fsync_file)?;
    store
        .stamp
        .set(runtime().store_stamp.fetch_add(1, Ordering::SeqCst) + 1);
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

fn write_local_store_with_durability(
    dir: &Path,
    store: &LocalStore,
    fsync_file: bool,
) -> Result<(), String> {
    let (ws_path, final_key) = write_local_store_disk(dir, store, fsync_file)?;
    cache_saved_store(&ws_path, final_key, Arc::new(store.clone()));
    Ok(())
}

pub(super) fn write_local_store_owned(
    dir: &Path,
    store: LocalStore,
    fsync_file: bool,
) -> Result<Arc<LocalStore>, String> {
    let (ws_path, final_key) = write_local_store_disk(dir, &store, fsync_file)?;
    let arc = Arc::new(store);
    cache_saved_store(&ws_path, final_key, Arc::clone(&arc));
    Ok(arc)
}
