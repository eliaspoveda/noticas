use crate::auth::{ensure_account_key_pairs, ensure_valid_token, valid_token};
use noticas_remote::{
    is_api_key_401, seal_planned_reminders, HttpError, RemoteError, SupabaseClient, SyncHeads,
};
use crate::runtime::{hold, runtime};
use crate::store::{
    begin_long, commit_store, commit_store_if_changed, dir_path, err_json, load_image_impl,
    local_unreadable, ok_board_response, open_local_impl, read_account, read_for_long,
    read_local_store_locked, set_sync_trouble,
    workspace_key_of, write_atomic, write_local_store, AccountState, LocalStore, SyncBase,
    SESSION_ENDED, SYNC_PAUSED,
};
use noticas_core::backup::{
    backup_images, create_backup_file_with_shared, own_workspace, shared_lists_for_backup,
};
use noticas_core::crypto::{
    decrypt_workspace_snapshot, encrypt_workspace, trusted_stamp,
};
use noticas_core::model::{empty_state, initial_state, same_workspace_contents, split_board, stamp_version, List, Workspace};
use noticas_core::reminders::now_unix_ms;
use noticas_core::seeded::random_uuid;
use noticas_core::workspace_merge::{merge_workspace, MergeChoice, MergeOutcome};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::Path;

/// The person's answer to a sync conflict (sync.js resolve and resolveMerge): the version not kept, or both
/// originals when changes were chosen one by one, stay as recovery copies on this device.
pub(crate) fn resolve_conflict(dir: &Path, store: &mut LocalStore, acc: Option<&AccountState>, action: &Value, now: i64) -> String {
    const CHANGED: &str = "The workspace changed. Close this dialog and review the changes again.";
    let (Some(a), Some(mut c)) = (acc, crate::conflict::read(dir, acc.as_ref().map(|x| x.id.as_str()).unwrap_or(""))) else {
        return err_json(CHANGED);
    };
    let device_ws = split_board(&store.workspace).0;
    let previous = store.workspace.clone();
    let action_type = action.get("type").and_then(|v| v.as_str()).unwrap_or("");
    if action_type == "sync.resolve" {
        let choice = action.get("choice").and_then(|v| v.as_str()).unwrap_or("");
        if choice == "cloud" {
            let id = random_uuid();
            if !crate::recovery::keep_workspace(dir, &a.id, "device", &id, &device_ws, now, Some("conflict-cloud")) {
                return err_json("There is no space for the recovery copy. Download the backups below and free some site storage before continuing.");
            }
            let mut ws = c.workspace.clone();
            carry_shared_contents(&previous, &mut ws);
            keep_choice(&store.workspace, &mut ws);
            store.workspace = ws;
            store.revision = Some(c.revision.clone());
            store.generation = c.generation;
            store.pending = false;
            store.started_blank = false;
            store.base = None;
        } else if choice == "device" {
            if !crate::recovery::keep_workspace(dir, &a.id, "cloud", &c.revision, &c.workspace, now, Some("conflict-device")) {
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
    } else if action_type == "sync.resolveDiffs" {
        let given = action.get("choices").and_then(|v| v.as_object()).cloned().unwrap_or_default();
        let choices: HashMap<String, String> = given
            .into_iter()
            .filter_map(|(k, v)| v.as_str().map(|s| (k, s.to_string())))
            .collect();
        if !choices.is_empty() && choices.values().all(|v| v == "device") {
            return resolve_conflict(dir, store, acc, &json!({ "type": "sync.resolve", "choice": "device" }), now);
        }
        if !choices.is_empty() && choices.values().all(|v| v == "cloud") {
            return resolve_conflict(dir, store, acc, &json!({ "type": "sync.resolve", "choice": "cloud" }), now);
        }
        match crate::conflict::combine_by_choice(&device_ws, &c.workspace, &choices, now) {
            MergeOutcome::Merged(mut merged) => {
                let pending_id = random_uuid();
                if !crate::recovery::keep_workspace(dir, &a.id, "device", &pending_id, &device_ws, now, Some("conflict-merge"))
                    || !crate::recovery::keep_workspace(dir, &a.id, "cloud", &c.revision, &c.workspace, now, Some("conflict-merge"))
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
            MergeOutcome::Limit(l) => {
                c.limit = Some(l);
                c.account_id = a.id.clone();
                let _ = crate::conflict::write(dir, &c);
                return ok_board_response(dir, store, acc, "conflict");
            }
            _ => return err_json(CHANGED),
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
            .or_else(|| {
                store.revision.is_none().then(|| {
                    if store.started_blank {
                        empty_state()
                    } else {
                        initial_state(Some(&a.id))
                    }
                })
            });
        let Some(base) = base else { return err_json(CHANGED) };
        match merge_workspace(&base, &device_ws, &c.workspace, &choices, now) {
            MergeOutcome::Merged(mut merged) => {
                let pending_id = random_uuid();
                if !crate::recovery::keep_workspace(dir, &a.id, "device", &pending_id, &device_ws, now, Some("conflict-merge"))
                    || !crate::recovery::keep_workspace(dir, &a.id, "cloud", &c.revision, &c.workspace, now, Some("conflict-merge"))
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
                let _ = crate::conflict::write(dir, &c);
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
    if read_account(&dir).is_none_or(|cur| cur.id != acc.id) {
        return json!({ "ok": true }).to_string();
    }
    let Some(mut store) = read_for_long(&dir) else {
        return json!({ "ok": false }).to_string();
    };
    if crate::conflict::read(&dir, &acc.id).is_some() {
        return json!({ "ok": true }).to_string();
    }
    let confirmed_lists = runtime().last_confirmed_lists();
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
        Err(e) if e.is_offline_or_unavailable() => {
            let store = read_local_store_locked(&dir).unwrap_or_else(|| LocalStore {
                workspace: initial_state(Some(&acc.id)),
                revision: None,
                generation: 0,
                pending: false,
                started_blank: false,
                base: None,
                shared_lists: HashMap::new(),
                shared_categories: HashMap::new(),
                stamp: Default::default(),
            });
            return ok_board_response(&dir, &store, Some(&acc), "offline");
        }
        Err(_) => {
            if read_account(&dir).is_none_or(|cur| cur.id != acc.id) {
                return open_local_impl(storage_dir, false);
            }
            set_sync_trouble(Some((SESSION_ENDED.to_string(), true)));
            let store = read_local_store_locked(&dir).unwrap_or_else(|| LocalStore {
                workspace: initial_state(Some(&acc.id)),
                revision: None,
                generation: 0,
                pending: false,
                started_blank: false,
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
    if read_account(&dir).is_none_or(|cur| cur.id != acc.id) {
        drop(_round);
        return open_local_impl(storage_dir, false);
    }
    if crate::local_mode::is_local_mode(&dir) {
        let _store = hold(&runtime().store_lock);
        crate::local_mode::migrate_local_workspace_to_account_locked(&dir, &acc.id, false, now);
    }
    let read = read_for_long(&dir);
    if read.is_none() && local_unreadable().is_some() {
        // Nothing is synced while this device's copy can't be read: a fresh workspace would overwrite it.
        let blank = LocalStore {
            workspace: initial_state(Some(&acc.id)),
            revision: None,
            generation: 0,
            pending: false,
            started_blank: false,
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
        started_blank: false,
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
    match client.fetch_sync_heads(&token) {
        Ok(h) => prefetched_heads = h,
        Err(HttpError::Status { status: 401, .. }) => {
            match valid_token(&dir, &client, &mut acc, true) {
                Ok(t) => {
                    token = t;
                    match client.fetch_sync_heads(&token) {
                        Ok(h) => prefetched_heads = h,
                        Err(HttpError::Unreachable(_)) => prefetched_err = Some(SyncRowError::Offline),
                        Err(HttpError::Status { status: 429 | 500..=599, .. }) => prefetched_err = Some(SyncRowError::ServerDown),
                        Err(HttpError::Status { status: 401, .. }) => prefetched_err = Some(SyncRowError::Unauthorized),
                        Err(_) => {}
                    }
                }
                Err(e) if e.is_offline_or_unavailable() => prefetched_err = Some(SyncRowError::Offline),
                Err(_) => prefetched_err = Some(SyncRowError::Unauthorized),
            }
        }
        Err(HttpError::Unreachable(_)) => prefetched_err = Some(SyncRowError::Offline),
        Err(HttpError::Status { status: 429 | 500..=599, .. }) => prefetched_err = Some(SyncRowError::ServerDown),
        Err(_) => {}
    }

    let (prefetched_ws_rev, prefetched_shared) = match prefetched_heads {
        Some(heads) => (
            Some(heads.workspace_revision),
            Some((heads.shared_categories, heads.shared_lists)),
        ),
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
            Err(e) if e.is_offline_or_unavailable() => first = Err(SyncRowError::Offline),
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
            if let Err(e) = crate::conflict::write(&dir, &c) {
                set_sync_trouble(Some((format!("Could not save sync review: {e}"), false)));
            }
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
    let pre_shared_base = store
        .base
        .is_none()
        .then(|| store.revision.as_ref().map(|rev| SyncBase { revision: rev.clone(), workspace: split_board(&store.workspace).0 }))
        .flatten();
    let (mut shared_dirty, mut confirmed_lists) = crate::sharing::hydrate_and_sync_shared_with_heads(
        &share_session,
        &mut store,
        &local_shared_snap,
        now,
        prefetched_shared,
    );
    shared_dirty |= crate::sharing::follow_up_handovers(&share_session, &mut store, &mut confirmed_lists, now);
    let mut follow_up_conflict = false;
    if shared_dirty {
        if store.base.is_none() {
            store.base = pre_shared_base;
        }
        store.pending = true;
        if let Err(err) = sync_workspace_row(&acc, &ws_key, &client, &token, &mut store, now) {
            match err {
                SyncRowError::Conflict(c) => {
                    let mut c = *c;
                    c.account_id = acc.id.clone();
                    if let Err(e) = crate::conflict::write(&dir, &c) {
                        set_sync_trouble(Some((format!("Could not save sync review: {e}"), false)));
                    }
                    follow_up_conflict = true;
                }
                SyncRowError::Unauthorized => set_sync_trouble(Some((SESSION_ENDED.to_string(), true))),
                SyncRowError::Fatal(msg) => set_sync_trouble(Some((msg, false))),
                SyncRowError::Offline | SyncRowError::ServerDown => {}
            }
        }
    }
    runtime().set_last_confirmed_lists(confirmed_lists.clone());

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
            if let Err(e) = commit_store(&dir, &mut store) {
                set_sync_trouble(Some((format!("Could not save synced workspace: {e}"), false)));
                return ok_board_response(&dir, &store, Some(&acc), "error");
            }
        }
    } else if let Some(ref before) = before_sync {
        committed = match commit_store_if_changed(&dir, &mut store, before) {
            Ok(changed) => changed,
            Err(e) => {
                set_sync_trouble(Some((format!("Could not save synced workspace: {e}"), false)));
                return ok_board_response(&dir, &store, Some(&acc), "error");
            }
        };
    } else if let Err(e) = commit_store(&dir, &mut store) {
        set_sync_trouble(Some((format!("Could not save synced workspace: {e}"), false)));
        return ok_board_response(&dir, &store, Some(&acc), "error");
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
        let waiting_images = crate::images::waiting(&dir) > 0;
        let needs_maintenance = !runtime().last_maintenance_matches(&dir, store.revision.as_deref())
            || waiting_images;
        return json!({
            "ok": true,
            "signedIn": true,
            "unchanged": true,
            "needsMaintenance": needs_maintenance,
            "syncStatus": "synced",
            "hasPendingSync": waiting_images,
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
    let pre_upkeep_base = store
        .base
        .is_none()
        .then(|| store.revision.as_ref().map(|rev| SyncBase { revision: rev.clone(), workspace: split_board(&store.workspace).0 }))
        .flatten();
    if !*follow_up_conflict
        && crate::sharing::owner_upkeep(dir, acc, ws_key, client, token, store, now)
    {
        if store.base.is_none() {
            store.base = pre_upkeep_base;
        }
        store.pending = true;
        if let Err(err) = sync_workspace_row(acc, ws_key, client, token, store, now) {
            match err {
                SyncRowError::Conflict(c) => {
                    let mut c = *c;
                    c.account_id = acc.id.clone();
                    let _ = crate::conflict::write(dir, &c);
                    *follow_up_conflict = true;
                }
                SyncRowError::Unauthorized => set_sync_trouble(Some((SESSION_ENDED.to_string(), true))),
                SyncRowError::Fatal(msg) => set_sync_trouble(Some((msg, false))),
                SyncRowError::Offline | SyncRowError::ServerDown => {}
            }
        }
    }

    // 3. Publish reminder schedule RPC, only when it differs from the last one published from here.
    let mut reminders_ok = true;
    if let Some(ref rev) = store.revision {
        let schedule = seal_planned_reminders(ws_key, &acc.id, &store.workspace, now);
        let published = dir.join("reminders_published");
        if std::fs::read_to_string(&published).ok().as_deref() != Some(schedule.fingerprint.as_str()) {
            // The server answers false when the workspace moved on meanwhile: the schedule is sent again next time.
            if matches!(
                client.replace_reminder_schedule(token, rev, &schedule.entries),
                Ok(true)
            ) {
                let _ = write_atomic(&published, schedule.fingerprint.as_bytes());
            } else {
                reminders_ok = false;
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
    if !store.pending && !*follow_up_conflict && reminders_ok {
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
                            store.started_blank = false;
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
                        store.started_blank = false;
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
                    store.started_blank = false;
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
                            .or_else(|| {
                                store.revision.is_none().then(|| {
                                    if store.started_blank {
                                        empty_state()
                                    } else {
                                        initial_state(Some(&acc.id))
                                    }
                                })
                            });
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
                                    store.started_blank = false;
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
                            store.started_blank = false;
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
    Err(SyncRowError::ServerDown)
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
    let mut token = match ensure_valid_token(&dir, &client, &mut acc) {
        Ok(t) => t,
        Err(e) => return err_json(&e.user_share_message()),
    };
    let kind = action.get("type").and_then(|v| v.as_str()).unwrap_or("");
    if let Some(account_res) = crate::account_actions::try_handle_account_action(
        storage_dir,
        supabase_url,
        pub_key,
        &dir,
        &mut acc,
        &ws_key,
        &client,
        &token,
        &action,
        kind,
    ) {
        return match account_res {
            Ok(resp) => resp,
            Err(RemoteError::Unauthorized(_)) => match valid_token(&dir, &client, &mut acc, true) {
                Ok(fresh_token) => match crate::account_actions::try_handle_account_action(
                    storage_dir,
                    supabase_url,
                    pub_key,
                    &dir,
                    &mut acc,
                    &ws_key,
                    &client,
                    &fresh_token,
                    &action,
                    kind,
                ) {
                    Some(Ok(resp)) => resp,
                    Some(Err(e)) => err_json(&e.user_share_message()),
                    None => err_json("Sharing action failed. Please try again."),
                },
                Err(e) => err_json(&e.user_share_message()),
            },
            Err(e) => err_json(&e.user_share_message()),
        };
    }
    if let Err(RemoteError::Unauthorized(_)) =
        ensure_account_key_pairs(&dir, &client, &token, &mut acc, &ws_key)
    {
        if let Ok(fresh_token) = valid_token(&dir, &client, &mut acc, true) {
            token = fresh_token;
            let _ = ensure_account_key_pairs(&dir, &client, &token, &mut acc, &ws_key);
        }
    }
    let _round = begin_long();
    if read_account(&dir).is_none_or(|cur| cur.id != acc.id) {
        return err_json("Sign in to manage sharing.");
    }
    let mut store = read_for_long(&dir).unwrap_or_else(|| LocalStore {
        workspace: initial_state(Some(&acc.id)),
        revision: None,
        generation: 0,
        pending: false,
        started_blank: false,
        base: None,
        shared_lists: HashMap::new(),
        shared_categories: HashMap::new(),
        stamp: Default::default(),
    });
    let before_attempt = store.clone();
    let mut res = crate::sharing::execute_share_action_typed(
        &dir, &acc, &ws_key, &client, &token, &mut store, &action,
    );
    // Retry once with a freshly refreshed token when the action failed due to an expired/rejected JWT.
    if matches!(res, Err(RemoteError::Unauthorized(_))) {
        if let Ok(fresh_token) = valid_token(&dir, &client, &mut acc, true) {
            token = fresh_token;
            store = before_attempt;
            let _ = ensure_account_key_pairs(&dir, &client, &token, &mut acc, &ws_key);
            res = crate::sharing::execute_share_action_typed(
                &dir, &acc, &ws_key, &client, &token, &mut store, &action,
            );
        }
    }
    match res {
        Ok(val) => {
            let action_ok = val.get("ok").and_then(Value::as_bool).unwrap_or(false);
            if action_ok {
                if let Err(e) = commit_store(&dir, &mut store) {
                    return err_json(&format!("Could not save changes on this device: {e}"));
                }
            }
            val.to_string()
        }
        Err(err) => err_json(&err.user_share_message()),
    }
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

/// The bytes of images the signed-in account keeps on the server (or on this device in local mode), for the Storage page.
pub(crate) fn image_usage_impl(storage_dir: &str, supabase_url: &str, pub_key: &str) -> String {
    let dir = dir_path(storage_dir);
    let Some(mut acc) = read_account(&dir) else {
        if crate::local_mode::is_local_mode(&dir) {
            return json!({ "ok": true, "used": crate::images::local_usage(&dir) }).to_string();
        }
        return err_json("Sign in first.");
    };
    if supabase_url.is_empty() {
        return err_json("Images stay on this device.");
    }
    let client = SupabaseClient::new(supabase_url, pub_key);
    let token = match ensure_valid_token(&dir, &client, &mut acc) {
        Ok(t) => t,
        Err(e) => return err_json(&e.user_share_message()),
    };
    let mut res = client.rpc(&token, "noticas_image_bytes", &json!({}));
    if matches!(&res, Err(e) if matches!(e, HttpError::Status { status: 401, .. }) && !is_api_key_401(e)) {
        if let Ok(fresh) = valid_token(&dir, &client, &mut acc, true) {
            res = client.rpc(&fresh, "noticas_image_bytes", &json!({}));
        }
    }
    match res {
        Ok(v) => {
            let used = v.as_f64().or_else(|| v.as_str().and_then(|s| s.parse().ok())).unwrap_or(0.0);
            json!({ "ok": true, "used": used.max(0.0) as u64 }).to_string()
        }
        Err(e) if e.is_unreachable() => err_json("Check your connection and try again."),
        Err(e) if matches!(&e, HttpError::Status { status: 401, .. }) && !is_api_key_401(&e) => {
            err_json(&RemoteError::from_http(&e).user_share_message())
        }
        Err(_) => err_json("Could not check image storage."),
    }
}

