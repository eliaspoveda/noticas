use crate::auth::{
    ensure_account_key_pairs, ensure_valid_token, kept_paths, password_email_of,
    remove_kept_paths, sign_out_impl, valid_token,
};
use crate::http::{HttpError, SupabaseClient};
use crate::runtime::{hold, runtime};
use crate::store::{
    begin_long, commit_store, commit_store_if_changed, dir_path, err_json, invalidate_store_cache, load_image_impl,
    local_unreadable, ok_board_response, open_local_impl, read_account, read_for_long,
    read_local_store_locked, set_sync_trouble, update_account,
    workspace_key_of, write_atomic, write_local_store, AccountState, LocalStore, SyncBase,
    SESSION_ENDED, SYNC_PAUSED,
};
use noticas_core::backup::{
    backup_images, create_backup_file_with_shared, own_workspace, shared_lists_for_backup,
};
use noticas_core::crypto::{
    decrypt_workspace_snapshot, derive_account_keys, encrypt_workspace, import_recovery_code,
    new_recovery_code, normalize_account_email, open_workspace_key, reminder_entry_id,
    seal_reminder, seal_workspace_key, trusted_stamp,
};
use noticas_core::model::{initial_state, split_board, stamp_version, List, Workspace};
use noticas_core::reminders::{now_unix_ms, reminder_moment_ms};
use noticas_core::seeded::random_uuid;
use noticas_core::workspace_merge::{merge_workspace, MergeChoice, MergeOutcome};
use noticas_remote::{SharedCategoryRow, SharedListRow};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;
use std::sync::{Mutex, OnceLock};

/// The person's answer to a sync conflict (sync.js resolve and resolveMerge): the version not kept, or both
/// originals when changes were chosen one by one, stay as recovery copies on this device.
pub(crate) fn resolve_conflict(dir: &Path, store: &mut LocalStore, acc: Option<&AccountState>, action: &Value, now: i64) -> String {
    const CHANGED: &str = "The workspace changed. Close this dialog and review the changes again.";
    let (Some(a), Some(mut c)) = (acc, crate::conflict::read(dir, acc.as_ref().map(|x| x.id.as_str()).unwrap_or(""))) else {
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
    ok_board_response(dir, store, acc, if store.pending { "pending" } else { "synced" })
}

#[cfg(unix)]
#[repr(C)]
struct LibcTm {
    tm_sec: std::ffi::c_int,
    tm_min: std::ffi::c_int,
    tm_hour: std::ffi::c_int,
    tm_mday: std::ffi::c_int,
    tm_mon: std::ffi::c_int,
    tm_year: std::ffi::c_int,
    tm_wday: std::ffi::c_int,
    tm_yday: std::ffi::c_int,
    tm_isdst: std::ffi::c_int,
    tm_gmtoff: std::ffi::c_long,
    tm_zone: *const std::ffi::c_char,
}

#[cfg(unix)]
unsafe extern "C" {
    fn localtime_r(timep: *const std::ffi::c_long, result: *mut LibcTm) -> *mut LibcTm;
    fn mktime(tm: *mut LibcTm) -> std::ffi::c_long;
}

/// Converts a UTC epoch millisecond timestamp into a wall-clock-shifted millisecond value
/// in the device's local timezone (so `epoch_ms_to_ymd_hm` and `next_reminder` operate on local time).
pub(crate) fn local_wall_clock_ms(utc_ms: i64) -> i64 {
    #[cfg(unix)]
    {
        #[allow(irrefutable_let_patterns)]
        if let Ok(secs) = std::ffi::c_long::try_from(utc_ms.div_euclid(1000)) {
            let mut tm = LibcTm {
                tm_sec: 0, tm_min: 0, tm_hour: 0, tm_mday: 0, tm_mon: 0, tm_year: 0,
                tm_wday: 0, tm_yday: 0, tm_isdst: 0, tm_gmtoff: 0, tm_zone: std::ptr::null(),
            };
            let ptr = unsafe { localtime_r(&secs, &mut tm) };
            if !ptr.is_null() {
                return utc_ms + (tm.tm_gmtoff as i64) * 1000;
            }
        }
    }
    utc_ms
}

/// Converts a local wall-clock reminder `(YYYY-MM-DD, HH:MM)` into UTC epoch milliseconds
/// using the device's local timezone rules (including DST), matching JS `new Date(y, m - 1, d, h, min)`.
pub(crate) fn local_reminder_moment_ms(date: &str, time: Option<&str>) -> Option<i64> {
    #[cfg(unix)]
    {
        let parts: Vec<&str> = date.split('-').collect();
        if parts.len() != 3 {
            return None;
        }
        let y: i32 = parts[0].parse().ok()?;
        let m: i32 = parts[1].parse().ok()?;
        let d: i32 = parts[2].parse().ok()?;
        let (h, min) = match time {
            Some(t) if !t.is_empty() => {
                let tp: Vec<&str> = t.split(':').collect();
                if tp.len() != 2 {
                    return None;
                }
                (tp[0].parse::<i32>().ok()?, tp[1].parse::<i32>().ok()?)
            }
            _ => (9, 0),
        };
        let mut tm = LibcTm {
            tm_sec: 0,
            tm_min: min,
            tm_hour: h,
            tm_mday: d,
            tm_mon: m - 1,
            tm_year: y - 1900,
            tm_wday: 0,
            tm_yday: 0,
            tm_isdst: -1,
            tm_gmtoff: 0,
            tm_zone: std::ptr::null(),
        };
        let secs = unsafe { mktime(&mut tm) } as i64;
        if secs != -1 {
            return Some(secs * 1000);
        }
    }
    reminder_moment_ms(date, time)
}

fn truncate_with_ellipsis(s: &str, max_chars: usize) -> String {
    let mut chars = s.chars();
    let mut out = String::new();
    for _ in 0..max_chars {
        match chars.next() {
            Some(c) => out.push(c),
            None => return out,
        }
    }
    if chars.next().is_some() {
        out.pop();
        out.push('…');
    }
    out
}

fn same_workspace_contents(a: &Workspace, b: &Workspace) -> bool {
    a.categories == b.categories && a.trash == b.trash && a.haptics == b.haptics
}

type SyncHeads = (
    Option<String>,
    HashMap<String, SharedCategoryRow>,
    HashMap<String, SharedListRow>,
);

static SYNC_HEADS_UNSUPPORTED: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
static LAST_CONFIRMED_LISTS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

fn fetch_sync_heads(client: &SupabaseClient, token: &str) -> Result<Option<SyncHeads>, HttpError> {
    let unsupported = SYNC_HEADS_UNSUPPORTED.get_or_init(|| Mutex::new(HashSet::new()));
    if unsupported
        .lock()
        .map(|s| s.contains(&client.base_url))
        .unwrap_or(false)
    {
        return Ok(None);
    }
    match client.rpc(token, "noticas_sync_heads", &json!({})) {
        Ok(Value::Object(obj)) if obj.contains_key("workspace_revision") => {
            let ws_rev = obj
                .get("workspace_revision")
                .and_then(|v| v.as_str())
                .map(str::to_string);
            let cat_heads = obj
                .get("shared_categories")
                .cloned()
                .and_then(SharedCategoryRow::vec_from_value)
                .unwrap_or_default()
                .into_iter()
                .filter_map(|r| Some((r.id.clone()?, r)))
                .collect();
            let list_heads = obj
                .get("shared_lists")
                .cloned()
                .and_then(SharedListRow::vec_from_value)
                .unwrap_or_default()
                .into_iter()
                .filter_map(|r| Some((r.id.clone()?, r)))
                .collect();
            Ok(Some((ws_rev, cat_heads, list_heads)))
        }
        Ok(_) => {
            if let Ok(mut s) = unsupported.lock() {
                s.insert(client.base_url.clone());
            }
            Ok(None)
        }
        Err(HttpError::Status { status: 404, .. }) => {
            if let Ok(mut s) = unsupported.lock() {
                s.insert(client.base_url.clone());
            }
            Ok(None)
        }
        Err(HttpError::Status { ref body, .. })
            if body.contains("42883") || body.contains("PGRST202") =>
        {
            if let Ok(mut s) = unsupported.lock() {
                s.insert(client.base_url.clone());
            }
            Ok(None)
        }
        Err(e) => Err(e),
    }
}

pub(crate) fn sync_impl(storage_dir: &str, supabase_url: &str, pub_key: &str) -> String {
    sync_core(storage_dir, supabase_url, pub_key, true)
}

/// Fast board sync: syncs personal workspace + shared categories/lists and returns immediately so the UI
/// does not wait on background upkeep, reminder publishing, or image uploads/cleanup.
pub(crate) fn sync_board_impl(storage_dir: &str, supabase_url: &str, pub_key: &str) -> String {
    sync_core(storage_dir, supabase_url, pub_key, false)
}

/// Runs post-sync maintenance (owner upkeep, reminder schedule RPC, pending image uploads, daily image cleanup)
/// in the background after `sync_board_impl` has already updated the board.
pub(crate) fn sync_maintenance_impl(storage_dir: &str, supabase_url: &str, pub_key: &str) -> String {
    let dir = dir_path(storage_dir);
    let Some(mut acc) = read_account(&dir) else {
        return json!({ "ok": true }).to_string();
    };
    if supabase_url.is_empty() {
        return json!({ "ok": true }).to_string();
    }
    let Ok(ws_key) = workspace_key_of(&acc) else {
        return json!({ "ok": false }).to_string();
    };
    let client = SupabaseClient::new(supabase_url, pub_key);
    let Ok(token) = ensure_valid_token(&dir, &client, &mut acc) else {
        return json!({ "ok": false }).to_string();
    };
    let now = trusted_stamp(now_unix_ms());
    let _round = begin_long();
    let Some(mut store) = read_for_long(&dir) else {
        return json!({ "ok": false }).to_string();
    };
    if crate::conflict::read(&dir, &acc.id).is_some() {
        return json!({ "ok": true }).to_string();
    }
    let confirmed_lists = LAST_CONFIRMED_LISTS
        .get_or_init(|| Mutex::new(HashSet::new()))
        .lock()
        .map(|s| s.clone())
        .unwrap_or_default();
    let before_maint = store.clone();
    let mut follow_up_conflict = false;
    run_sync_maintenance(
        &dir,
        &acc,
        &ws_key,
        &client,
        &token,
        &mut store,
        &confirmed_lists,
        now,
        &mut follow_up_conflict,
        Some(&before_maint),
    );
    if hold(&runtime().journal).as_ref().is_some_and(|j| !j.is_empty()) {
        let _ = commit_store(&dir, &mut store);
    }
    json!({ "ok": true }).to_string()
}

fn sync_core(
    storage_dir: &str,
    supabase_url: &str,
    pub_key: &str,
    run_maintenance: bool,
) -> String {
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
    let had_disk_store = read.is_some();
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
    let before_sync = had_disk_store.then(|| store.clone());

    // Short-circuit while a conflict is waiting for the person, as on the web (sync.js run).
    if crate::conflict::read(&dir, &acc.id).is_some() {
        return ok_board_response(&dir, &store, Some(&acc), "conflict");
    }

    // Snapshot local shared-list tasks and shared-category edits BEFORE syncing the personal workspace row
    // (which strips shared list tasks via split_board).
    let local_shared_snap = crate::sharing::capture_local_shared_snapshot(&store.workspace);

    // 0. Fetch workspace revision + shared category/list heads in one round-trip when supported.
    let mut prefetched_heads: Option<SyncHeads> = None;
    let mut prefetched_err: Option<SyncRowError> = None;
    match fetch_sync_heads(&client, &token) {
        Ok(h) => prefetched_heads = h,
        Err(HttpError::Status { status: 401, .. }) => {
            match valid_token(&dir, &client, &mut acc, true) {
                Ok(t) => {
                    token = t;
                    match fetch_sync_heads(&client, &token) {
                        Ok(h) => prefetched_heads = h,
                        Err(HttpError::Unreachable(_)) => prefetched_err = Some(SyncRowError::Offline),
                        Err(HttpError::Status { status: 429 | 500..=599, .. }) => prefetched_err = Some(SyncRowError::ServerDown),
                        Err(HttpError::Status { status: 401, .. }) => prefetched_err = Some(SyncRowError::Unauthorized),
                        Err(_) => {}
                    }
                }
                Err(e) if e == "offline" => prefetched_err = Some(SyncRowError::Offline),
                Err(_) => prefetched_err = Some(SyncRowError::Unauthorized),
            }
        }
        Err(HttpError::Unreachable(_)) => prefetched_err = Some(SyncRowError::Offline),
        Err(HttpError::Status { status: 429 | 500..=599, .. }) => prefetched_err = Some(SyncRowError::ServerDown),
        Err(_) => {}
    }

    let (prefetched_ws_rev, prefetched_shared) = match prefetched_heads {
        Some((ws_rev, cat_heads, list_heads)) => (Some(ws_rev), Some((cat_heads, list_heads))),
        None => (None, None),
    };

    // 1. Sync personal workspace row (with 3-way merge on concurrent edits)
    let mut first = match prefetched_err {
        Some(err) => Err(err),
        None => sync_workspace_row_with_rev(
            &acc,
            &ws_key,
            &client,
            &token,
            &mut store,
            now,
            prefetched_ws_rev,
        ),
    };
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
            return ok_board_response(&dir, &store, Some(&acc), "error");
        }
        Err(SyncRowError::Fatal(msg)) => {
            set_sync_trouble(Some((msg, false)));
            return ok_board_response(&dir, &store, Some(&acc), "error");
        }
        Err(SyncRowError::Conflict(c)) => {
            // Choices made in an earlier round of the same review carry over only for the same cloud revision.
            let mut c = *c;
            c.account_id = acc.id.clone();
            if let Some(prev) = crate::conflict::read(&dir, &acc.id) {
                if prev.revision == c.revision {
                    c.choices = prev.choices;
                }
            }
            crate::conflict::write(&dir, &c);
            // The shared lists wait for the workspace, as on the web.
            return ok_board_response(&dir, &store, Some(&acc), "conflict");
        }
    }

    // Ensure account exchange + signing key pairs exist (e.g. for accounts created on Web before signing keys existed).
    let _ = ensure_account_key_pairs(&dir, &client, &token, &mut acc, &ws_key);

    // 2. Hydrate shared categories & shared lists (and save any modified shared lists / categories)
    let share_session = crate::sharing::ShareSession {
        dir: &dir,
        acc: &acc,
        ws_key: &ws_key,
        client: &client,
        token: &token,
    };
    let (shared_dirty, confirmed_lists) = crate::sharing::hydrate_and_sync_shared_with_heads(
        &share_session,
        &mut store,
        &local_shared_snap,
        now,
        prefetched_shared,
    );
    let mut follow_up_conflict = false;
    if shared_dirty {
        store.pending = true;
        if let Err(err) = sync_workspace_row(&acc, &ws_key, &client, &token, &mut store, now) {
            match err {
                SyncRowError::Conflict(c) => {
                    let mut c = *c;
                    c.account_id = acc.id.clone();
                    crate::conflict::write(&dir, &c);
                    follow_up_conflict = true;
                }
                SyncRowError::Unauthorized => set_sync_trouble(Some((SESSION_ENDED.to_string(), true))),
                SyncRowError::Fatal(msg) => set_sync_trouble(Some((msg, false))),
                SyncRowError::Offline | SyncRowError::ServerDown => {}
            }
        }
    }
    if let Ok(mut guard) = LAST_CONFIRMED_LISTS
        .get_or_init(|| Mutex::new(HashSet::new()))
        .lock()
    {
        *guard = confirmed_lists.clone();
    }

    let mut committed = true;
    if run_maintenance {
        run_sync_maintenance(
            &dir,
            &acc,
            &ws_key,
            &client,
            &token,
            &mut store,
            &confirmed_lists,
            now,
            &mut follow_up_conflict,
            before_sync.as_ref(),
        );
        // Fold in any edits made while pictures were uploading or tidying.
        if hold(&runtime().journal).as_ref().is_some_and(|j| !j.is_empty()) {
            let _ = commit_store(&dir, &mut store);
        }
    } else if let Some(ref before) = before_sync {
        committed = commit_store_if_changed(&dir, &mut store, before).unwrap_or(true);
    } else {
        let _ = commit_store(&dir, &mut store);
    }
    if follow_up_conflict {
        return ok_board_response(&dir, &store, Some(&acc), "conflict");
    }
    if !run_maintenance
        && !committed
        && !store.pending
        && !runtime().has_gone_notices()
        && crate::conflict::read(&dir, &acc.id).is_none()
    {
        let needs_maintenance = !runtime().last_maintenance_matches(&dir, store.revision.as_deref())
            || crate::images::waiting(&dir) > 0;
        return json!({
            "ok": true,
            "signedIn": true,
            "unchanged": true,
            "needsMaintenance": needs_maintenance,
            "syncStatus": "synced",
            "hasPendingSync": false,
            "syncError": "",
            "sessionEnded": false,
        })
        .to_string();
    }
    // "Synced" only once this device's changes are in the cloud.
    ok_board_response(&dir, &store, Some(&acc), if store.pending { "pending" } else { "synced" })
}

#[allow(clippy::too_many_arguments)]
fn run_sync_maintenance(
    dir: &Path,
    acc: &AccountState,
    ws_key: &[u8; 32],
    client: &SupabaseClient,
    token: &str,
    store: &mut LocalStore,
    confirmed_lists: &HashSet<String>,
    now: i64,
    follow_up_conflict: &mut bool,
    before_commit: Option<&LocalStore>,
) {
    // 2b. The owner's upkeep of the lists it shares.
    if !*follow_up_conflict
        && crate::sharing::owner_upkeep(dir, acc, ws_key, client, token, store, now)
    {
        store.pending = true;
        if let Err(err) = sync_workspace_row(acc, ws_key, client, token, store, now) {
            match err {
                SyncRowError::Conflict(c) => {
                    let mut c = *c;
                    c.account_id = acc.id.clone();
                    crate::conflict::write(dir, &c);
                    *follow_up_conflict = true;
                }
                SyncRowError::Unauthorized => set_sync_trouble(Some((SESSION_ENDED.to_string(), true))),
                SyncRowError::Fatal(msg) => set_sync_trouble(Some((msg, false))),
                SyncRowError::Offline | SyncRowError::ServerDown => {}
            }
        }
    }

    // 3. Publish reminder schedule RPC, only when it differs from the last one published from here.
    if let Some(ref rev) = store.revision {
        let mut planned = Vec::new();
        for cat in &store.workspace.categories {
            if cat.archived_at.is_some() {
                continue;
            }
            for list in &cat.lists {
                if list.archived_at.is_some() {
                    continue;
                }
                for task in &list.tasks {
                    if task.done {
                        continue;
                    }
                    let Some(ref rem) = task.reminder else { continue };
                    let Some(due) = local_reminder_moment_ms(&rem.date, rem.time.as_deref()) else {
                        continue;
                    };
                    if due <= now {
                        continue;
                    }
                    let tstr = rem.time.as_deref().unwrap_or("");
                    let eid = reminder_entry_id(&task.id, &rem.date, tstr);
                    let (title, body) = noticas_core::model::reminder_text(task);
                    let payload = serde_json::to_vec(&json!({
                        "title": truncate_with_ellipsis(&title, 120),
                        "body": truncate_with_ellipsis(&body, 120),
                        "task": task.id,
                        "date": rem.date,
                        "time": tstr,
                    }))
                    .unwrap_or_default();
                    planned.push((due, eid, payload));
                }
            }
        }
        planned.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
        let fingerprint = {
            use std::hash::{Hash, Hasher};
            let mut h = std::collections::hash_map::DefaultHasher::new();
            planned.hash(&mut h);
            format!("{:016x}", h.finish())
        };
        let published = dir.join("reminders_published");
        if std::fs::read_to_string(&published).ok().as_deref() != Some(fingerprint.as_str()) {
            let entries: Vec<Value> = planned
                .iter()
                .filter_map(|(due, eid, payload)| {
                    seal_reminder(ws_key, &acc.id, eid, *due, payload)
                        .ok()
                        .map(|sealed| json!({ "id": eid, "due": due, "payload": sealed }))
                })
                .collect();
            let sent = client.rpc(
                token,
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
    if let Some(before) = before_commit {
        let _ = commit_store_if_changed(dir, store, before);
    } else {
        let _ = commit_store(dir, store);
    }

    // 4. Pictures still owed to the server.
    crate::images::upload_pending(dir, acc, client, token, &store.workspace);
    // 5. Once a day, the picture folders are tidied against the board — only once the workspace is settled.
    if !store.pending && !*follow_up_conflict {
        crate::images::collect(dir, acc, client, token, store, confirmed_lists, now);
    }
    if !store.pending && !*follow_up_conflict {
        runtime().note_maintenance_rev(dir, store.revision.as_deref());
    }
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
pub(crate) fn carry_shared_contents(prev: &Workspace, next: &mut Workspace) {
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
    sync_workspace_row_with_rev(acc, ws_key, client, token, store, now, None)
}

fn sync_workspace_row_with_rev(
    acc: &AccountState,
    ws_key: &[u8; 32],
    client: &SupabaseClient,
    token: &str,
    store: &mut LocalStore,
    now: i64,
    mut prefetched_rev: Option<Option<String>>,
) -> Result<(), SyncRowError> {
    fn row_error(e: HttpError) -> SyncRowError {
        match e {
            HttpError::Unreachable(_) => SyncRowError::Offline,
            HttpError::Status { status: 429 | 500..=599, .. } => SyncRowError::ServerDown,
            HttpError::Status { status: 401, .. } => SyncRowError::Unauthorized,
            HttpError::Status { status, body } => {
                if body.contains("23514") || body.contains("noticas_workspaces_ciphertext_size") {
                    SyncRowError::Fatal("This workspace is too large to sync. Delete some completed tasks or old items in Recently Deleted.".to_string())
                } else {
                    SyncRowError::Fatal(format!("Sync error ({status})."))
                }
            }
        }
    }

    fn encrypt_err(e: noticas_core::error::CoreError) -> SyncRowError {
        match e {
            noticas_core::error::CoreError::WorkspaceLimit(_) => {
                SyncRowError::Fatal("This workspace is too large to sync. Delete some completed tasks or old items in Recently Deleted.".to_string())
            }
            _ => SyncRowError::Fatal("Your changes couldn’t be encrypted, so they stay on this device for now.".to_string()),
        }
    }

    // Saving loses to another device's save at most a few times in a row; then the next sync tries again.
    for _ in 0..3 {
        // First only the cloud's revision, as sync.js remoteRevision: when it is the one this device holds, the
        // copy is neither downloaded nor decrypted. Nothing changed anywhere ends the check there; a change made
        // here goes straight up.
        let cloud_rev = match prefetched_rev.take() {
            Some(rev) => rev,
            None => client.get_workspace_revision(token, &acc.id).map_err(row_error)?,
        };
        let known_newer = runtime().newer_cloud();
        if known_newer.is_some() && known_newer == cloud_rev {
            return Err(SyncRowError::Fatal(SYNC_PAUSED.to_string()));
        }
        if let (Some(crev), Some(lrev)) = (cloud_rev.as_deref(), store.revision.as_deref()) {
            if crev == lrev && !crev.is_empty() {
                if !store.pending {
                    return Ok(());
                }
                // Recover missing merge base before attempting PATCH so a lost race can still auto-merge.
                if store.base.is_none() {
                    if let Ok(Some(row)) = client.get_workspace_row(token, &acc.id) {
                        let rrev = row.get("revision").and_then(|v| v.as_str()).unwrap_or("");
                        let rct = row.get("ciphertext").and_then(|v| v.as_str()).unwrap_or("");
                        if rrev == crev {
                            if let Ok((bws, bgen)) = decrypt_workspace_snapshot(ws_key, &acc.id, rrev, rct) {
                                store.base = Some(SyncBase { revision: rrev.to_string(), workspace: bws });
                                store.generation = store.generation.max(bgen);
                            }
                        }
                    }
                }
                let mut local_split = split_board(&store.workspace).0;
                stamp_version(&mut local_split);
                let crev = crev.to_string();
                let new_rev = random_uuid();
                let next_gen = store.generation + 1;
                match encrypt_workspace(ws_key, &acc.id, &new_rev, &local_split, next_gen) {
                    Ok(ct) => match client.update_workspace_row(token, &acc.id, &crev, &new_rev, &ct) {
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
                    },
                    Err(e) => return Err(encrypt_err(e)),
                }
            }
        }

        let cloud_row = client.get_workspace_row(token, &acc.id).map_err(row_error)?;

        match cloud_row {
            None => {
                if store.revision.is_some() {
                    return Err(SyncRowError::Fatal(
                        "The synced workspace is missing from the cloud. Export this device's copy to keep it safe.".to_string(),
                    ));
                }
                let mut split_ws = split_board(&store.workspace).0;
                stamp_version(&mut split_ws);
                let new_rev = random_uuid();
                let next_gen = store.generation + 1;
                let ct = encrypt_workspace(ws_key, &acc.id, &new_rev, &split_ws, next_gen).map_err(encrypt_err)?;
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
                        runtime().set_newer_cloud(Some(crev.clone()));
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
                            Some(MergeOutcome::Merged(m)) => {
                                if same_workspace_contents(&m, &cws) {
                                    let mut applied = cws;
                                    carry_shared_contents(&store.workspace, &mut applied);
                                    keep_choice(&store.workspace, &mut applied);
                                    store.workspace = applied;
                                    store.revision = Some(crev);
                                    store.generation = store.generation.max(cgen);
                                    store.pending = false;
                                    store.base = None;
                                    return Ok(());
                                }
                                m
                            }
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
                    let ct = encrypt_workspace(ws_key, &acc.id, &new_rev, &to_upload, next_gen).map_err(encrypt_err)?;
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

pub(crate) fn share_action_impl(storage_dir: &str, supabase_url: &str, pub_key: &str, action_json: &str) -> String {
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
        let current_name = acc
            .session
            .get("user")
            .and_then(|u| u.get("user_metadata"))
            .and_then(|m| m.get("noticas_name"))
            .and_then(|v| v.as_str())
            .unwrap_or("");
        if trimmed != current_name {
            if let Err(e) = client.update_user(&token, &json!({ "data": { "noticas_name": trimmed } })) {
                if e.is_unreachable() {
                    return err_json("Connect to the internet to save your name.");
                }
                if matches!(&e, HttpError::Status { status: 429, .. }) {
                    return err_json("Too many requests. Wait a moment and try again.");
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
        }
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
        let reauth = match client.sign_in_with_password(&pw_email, &old_derived.credential) {
            Ok(s) => s,
            Err(e) => {
                if e.is_unreachable() {
                    return err_json("Couldn’t change your password. Check your connection and try again.");
                }
                if matches!(&e, HttpError::Status { status: 429, .. }) {
                    return err_json("Too many requests. Wait a moment and try again.");
                }
                return err_json("Incorrect password.");
            }
        };
        let reauth_uid = reauth.get("user").and_then(|u| u.get("id")).and_then(|v| v.as_str());
        if let Some(rtok) = reauth.get("access_token").and_then(|v| v.as_str()) {
            let _ = client.sign_out(rtok);
        }
        if reauth_uid != Some(acc.id.as_str()) {
            return err_json("Incorrect password.");
        }
        let address = normalize_account_email(&acc.email);
        let new_derived = derive_account_keys(&address, new_pw);
        let ctx = format!("noticas.password.v1:{address}");
        let new_sealed = match seal_workspace_key(&ws_key, &new_derived.wrapping_key, &ctx) {
            Ok(s) => s,
            Err(e) => return err_json(&e.to_string()),
        };
        if let Err(e) = client.update_user(
            &token,
            &json!({
                "password": new_derived.credential,
                "current_password": old_derived.credential,
                "data": { "noticas_password_key": new_sealed, "noticas_password_email": address }
            }),
        ) {
            if matches!(&e, HttpError::Status { status: 429, .. }) {
                return err_json("Too many requests. Wait a moment and try again.");
            }
            let code = e.json_body().and_then(|j| {
                j.get("error_code").or_else(|| j.get("code")).and_then(|v| v.as_str()).map(str::to_string)
            });
            return err_json(match code.as_deref() {
                Some("current_password_invalid") => "Incorrect password.",
                Some("same_password") => "Choose a different password from your current one.",
                Some("weak_password") => "That password is too weak. Choose a stronger one.",
                Some("session_not_found" | "session_expired") => "Sign in again before changing your password.",
                _ => "Couldn’t change your password. Check your connection and try again.",
            });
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
        let has_previous = action.get("previous").is_some();
        if has_previous {
            let previous = action.get("previous").and_then(|v| v.as_str());
            return match client.save_recovery_code_cas(&token, &acc.id, envelope, previous) {
                Ok(true) => json!({ "ok": true }).to_string(),
                Ok(false) => err_json("Another device changed your recovery code. Close this dialog and create a new one."),
                Err(_) => err_json("Couldn’t save your recovery code. Check your connection and try again."),
            };
        }
        return match client.save_recovery_code(&token, &acc.id, envelope) {
            Ok(()) => json!({ "ok": true }).to_string(),
            Err(HttpError::Status { status: 409, .. }) => {
                err_json("Another device changed your recovery code. Close this dialog and create a new one.")
            }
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
        let reauth = match client.sign_in_with_password(&pw_email, &derived.credential) {
            Ok(s) => s,
            Err(e) => {
                if e.is_unreachable() {
                    return err_json("Couldn’t change your email. Check your connection and try again.");
                }
                if matches!(&e, HttpError::Status { status: 429, .. }) {
                    return err_json("Too many requests. Wait a moment and try again.");
                }
                return err_json("Incorrect password.");
            }
        };
        let reauth_uid = reauth.get("user").and_then(|u| u.get("id")).and_then(|v| v.as_str());
        if let Some(rtok) = reauth.get("access_token").and_then(|v| v.as_str()) {
            let _ = client.sign_out(rtok);
        }
        if reauth_uid != Some(acc.id.as_str()) {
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
            Err(e) if e.is_unreachable() => return answer(&pending, Some("Couldn’t change your email. Check your connection and try again.")),
            Err(_) => return answer(&pending, Some("Sign in again before changing your email.")),
        };
        if user.get("id").and_then(|v| v.as_str()) != Some(acc.id.as_str()) {
            return answer(&pending, Some("Sign in again before changing your email."));
        }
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
            Err(e) if e.is_unreachable() => return err_json("Couldn’t change your email. Check your connection and try again."),
            Err(_) => return err_json("Sign in again before changing your email."),
        };
        if user.get("id").and_then(|v| v.as_str()) != Some(acc.id.as_str()) {
            return err_json("Sign in again before changing your email.");
        }
        let email = user.get("email").and_then(|v| v.as_str()).map(normalize_account_email).unwrap_or_default();
        let meta = user.get("user_metadata");
        let previous = meta.and_then(|m| m.get("noticas_password_email")).and_then(|v| v.as_str())
            .map(normalize_account_email).unwrap_or_else(|| email.clone());
        if previous == email {
            if !email.is_empty() && email != acc.email {
                let _ = update_account(&dir, &mut acc, |a| a.email = email.clone());
            }
            return json!({ "ok": true, "email": email }).to_string();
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
            Err(HttpError::Status { status: 429, .. }) => return err_json("Too many requests. Wait a moment and try again."),
            Err(_) => return err_json("Incorrect password."),
        };
        let fresh_tok = fresh.get("access_token").and_then(|v| v.as_str()).unwrap_or("");
        let fresh_uid = fresh.get("user").and_then(|u| u.get("id")).and_then(|v| v.as_str());
        if fresh_tok.is_empty() || fresh_uid != Some(acc.id.as_str()) {
            if !fresh_tok.is_empty() {
                let _ = client.sign_out(fresh_tok);
            }
            return err_json("Incorrect password.");
        }
        match client.invoke_function(fresh_tok, "delete-account", &json!({})) {
            Ok(resp) if resp.get("deleted").and_then(|v| v.as_bool()) == Some(true) => {
                let _store = hold(&runtime().store_lock);
                crate::conflict::clear(&dir, &acc.id);
                crate::conflict::clear(&dir, "");
                remove_kept_paths(&kept_paths(&dir, &acc.id));
                crate::keystore::remove_device_key(&dir, &acc.id);
                let _ = fs::remove_file(dir.join(format!("recoveries-{}.json", acc.id)));
                let _ = fs::remove_file(dir.join("account.json"));
                let _ = fs::remove_file(dir.join("workspace.json"));
                let _ = fs::remove_file(dir.join("sync_base.json"));
                invalidate_store_cache(&dir);
                let _ = fs::remove_file(dir.join("reminders_published"));
                crate::images::forget(&dir);
                let _ = fs::remove_dir_all(dir.join("images"));
                runtime().reset_for_account_exit(&dir);
                return json!({ "ok": true, "signedIn": false }).to_string();
            }
            Ok(_) => {
                let _ = client.sign_out(fresh_tok);
                return err_json("Could not delete account. Please try again.");
            }
            Err(e) => {
                let _ = client.sign_out(fresh_tok);
                if e.is_unreachable() {
                    return err_json("Couldn’t delete your account. Check your connection and try again.");
                }
                if let HttpError::Status { status: 403, .. } = &e {
                    let code = e.json_body().and_then(|j| {
                        j.get("code").or_else(|| j.get("error_code")).and_then(|v| v.as_str()).map(str::to_string)
                    });
                    if code.as_deref() == Some("password_changed_recently") {
                        return err_json("You changed your password recently. Wait a moment before deleting your account.");
                    }
                }
                if matches!(&e, HttpError::Status { status: 401 | 403, .. }) {
                    return err_json("Sign in again before deleting your account.");
                }
                return err_json("Could not delete account. Please try again.");
            }
        }
    }
    let _ = ensure_account_key_pairs(&dir, &client, &token, &mut acc, &ws_key);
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
    let mut res = crate::sharing::execute_share_action(&dir, &acc, &ws_key, &client, &token, &mut store, &action);
    // Retry once with a freshly refreshed token if the session was rejected as expired.
    if res.contains("Session expired") || res.contains("401") {
        if let Ok(fresh_token) = valid_token(&dir, &client, &mut acc, true) {
            let _ = ensure_account_key_pairs(&dir, &client, &fresh_token, &mut acc, &ws_key);
            res = crate::sharing::execute_share_action(&dir, &acc, &ws_key, &client, &fresh_token, &mut store, &action);
        }
    }
    let action_ok = serde_json::from_str::<Value>(&res)
        .ok()
        .and_then(|v| v.get("ok").and_then(|b| b.as_bool()))
        .unwrap_or(false);
    if action_ok {
        let _ = commit_store(&dir, &mut store);
    }
    res
}

pub(crate) fn export_backup_impl(storage_dir: &str, supabase_url: &str, pub_key: &str, format: &str) -> Vec<u8> {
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
                stamp_version(&mut ws);
                ws
            }
            _ => return Vec::new(),
        };
    }
    if format == "markdown" {
        let mut folders_by_id: HashMap<String, Vec<String>> = HashMap::new();
        for (id, (_, dirs)) in crate::images::placed(&store.workspace) {
            let entry = folders_by_id.entry(id).or_default();
            for f in dirs {
                if !entry.contains(&f) {
                    entry.push(f);
                }
            }
        }
        let now = now_unix_ms();
        return match noticas_core::markdown_export::create_markdown_export(
            &store.workspace,
            now,
            noticas_core::markdown_export::describe_reminder_text,
            |img| {
                let img_json = serde_json::to_string(img).unwrap_or_default();
                let candidates: &[String] = folders_by_id
                    .get(&img.id)
                    .map(|v| v.as_slice())
                    .unwrap_or(&[]);
                for folder in candidates
                    .iter()
                    .map(String::as_str)
                    .chain(candidates.is_empty().then_some(""))
                {
                    let b = load_image_impl(storage_dir, supabase_url, pub_key, folder, &img_json);
                    if !b.is_empty() {
                        return Some(b);
                    }
                }
                None
            },
        ) {
            Ok(out) => out.bytes,
            Err(_) => Vec::new(),
        };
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

/// The bytes of images the signed-in account keeps on the server (images.js usage), for the Storage page.
pub(crate) fn image_usage_impl(storage_dir: &str, supabase_url: &str, pub_key: &str) -> String {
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

