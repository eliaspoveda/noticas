//! Pictures still to be sent to the server (image-library.js upload): a picture added here, or one that moved into
//! another folder (from this account's lists into a shared list's, or back), waits in a queue beside the workspace
//! until the server has it in that folder. Each sync works through the queue, so a picture added offline, or refused
//! for a moment, goes up later instead of staying on this device alone.

use crate::AccountState;
#[cfg(test)]
use noticas_core::model::Item;
use noticas_core::model::Workspace;
use noticas_core::seeded::{is_starter_image, ImageRef};
pub(crate) use noticas_remote::shared_board::board_image_placements as placed;
use noticas_remote::{HttpError, SupabaseClient};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeSet, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;

/// The account's image storage (images.js IMAGE_QUOTA_BYTES), the mark past which it is nearly full, and the most
/// files it may hold.
pub(crate) const IMAGE_QUOTA_BYTES: u64 = 100 * 1024 * 1024;
pub(crate) const IMAGE_NEARLY_FULL_BYTES: u64 = IMAGE_QUOTA_BYTES * 9 / 10;
pub(crate) const MAX_IMAGE_FILES: u64 = 2000;
pub(crate) const LOCAL_IMAGES_FULL_ERROR: &str =
    "Image storage is full. Remove images you no longer need from your notes and tasks. A removed image frees its space once it leaves Recently deleted.";

const QUEUE_FILE: &str = "image_uploads.json";
const COLLECTED_FILE: &str = "images_collected";
// How often the folders are tidied, and how old a file nothing refers to must be before it goes (image-library.js
// COLLECT_EVERY_MS, images.js UNREFERENCED_IMAGE_MS): another device may refer to it in a change not yet synced.
const COLLECT_EVERY_MS: i64 = 24 * 60 * 60 * 1000;
const UNREFERENCED_IMAGE_MS: i64 = 24 * 60 * 60 * 1000;
const WARNED_FILE: &str = "image_nearly_full_warned";

/// A picture owed to a folder: `folder` is a shared list's ID, or empty for this account's own folder.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Debug)]
pub(crate) struct Owed {
    pub(crate) id: String,
    #[serde(default)]
    pub(crate) folder: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) from: Option<String>,
}

// Edits add to the queue while a sync works through it, so each change to it reads it afresh under this lock.
fn queue_lock() -> std::sync::MutexGuard<'static, ()> {
    crate::runtime::runtime().hold_queue_lock()
}

pub(crate) fn queue_path(dir: &Path) -> PathBuf {
    dir.join(QUEUE_FILE)
}

fn read_queue(dir: &Path) -> Vec<Owed> {
    fs::read_to_string(queue_path(dir))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn write_queue(dir: &Path, queue: &[Owed]) {
    if queue.is_empty() {
        let _ = fs::remove_file(queue_path(dir));
    } else if let Ok(text) = serde_json::to_string(queue) {
        let _ = crate::write_atomic(&queue_path(dir), text.as_bytes());
    }
}

/// How many pictures wait to go up, for the board's offline notice.
pub(crate) fn waiting(dir: &Path) -> usize {
    read_queue(dir).len()
}

/// Persists a single owed image upload in the queue, failing if the queue cannot be saved to disk.
pub(crate) fn enqueue_owed(dir: &Path, id: &str, folder: &str) -> Result<(), String> {
    let _q = queue_lock();
    let mut queue = read_queue(dir);
    let owed = Owed { id: id.to_string(), folder: folder.to_string(), from: None };
    if !queue.iter().any(|e| e.id == owed.id && e.folder == owed.folder) {
        queue.push(owed);
        let text = serde_json::to_string(&queue).map_err(|e| e.to_string())?;
        crate::write_atomic(&queue_path(dir), text.as_bytes())?;
    }
    Ok(())
}

/// Forgets the queue, as on signing out.
pub(crate) fn forget(dir: &Path) {
    let _ = fs::remove_file(queue_path(dir));
    let _ = fs::remove_file(dir.join(WARNED_FILE));
    let _ = fs::remove_file(dir.join(COLLECTED_FILE));
    crate::runtime::runtime().reset_image_full_flags();
}

fn has_non_starter_images(ws: &Workspace) -> bool {
    for cat in &ws.categories {
        for list in &cat.lists {
            for item in &list.tasks {
                if item.images.iter().flatten().any(|img| !is_starter_image(img)) {
                    return true;
                }
            }
        }
    }
    for entry in &ws.trash {
        if entry.kind == "task" {
            if entry
                .entity
                .get("images")
                .and_then(|v| v.as_array())
                .is_some_and(|a| !a.is_empty())
            {
                return true;
            }
            if let Some(ref children) = entry.children {
                if children
                    .iter()
                    .any(|c| c.images.iter().flatten().any(|img| !is_starter_image(img)))
                {
                    return true;
                }
            }
        } else if entry.kind == "list" {
            if entry
                .entity
                .get("tasks")
                .and_then(|v| v.as_array())
                .is_some_and(|tasks| {
                    tasks.iter().any(|t| {
                        t.get("images")
                            .and_then(|v| v.as_array())
                            .is_some_and(|a| !a.is_empty())
                    })
                })
            {
                return true;
            }
        } else if entry.kind == "category"
            && entry
                .entity
                .get("lists")
                .and_then(|v| v.as_array())
                .is_some_and(|lists| {
                    lists.iter().any(|l| {
                        l.get("tasks")
                            .and_then(|v| v.as_array())
                            .is_some_and(|tasks| {
                                tasks.iter().any(|t| {
                                    t.get("images")
                                        .and_then(|v| v.as_array())
                                        .is_some_and(|a| !a.is_empty())
                                })
                            })
                    })
                })
            {
                return true;
            }
    }
    false
}

/// Queues what a change made here owes the server: each picture in a folder it wasn't in before, as a picture just
/// added, or one that moved between this account's lists and a shared list.
pub(crate) fn note_change(dir: &Path, before: &Workspace, after: &Workspace) {
    if !has_non_starter_images(after) {
        return;
    }
    let now = placed(after);
    if now.is_empty() {
        return;
    }
    let was = placed(before);
    let mut newly_owed: Vec<Owed> = Vec::new();
    for (id, (_, folders)) in &now {
        let old = was.get(id).map(|(_, f)| f);
        let from_hint = old.and_then(|f| f.iter().next().cloned());
        for folder in folders {
            if old.is_some_and(|f| f.contains(folder)) {
                continue;
            }
            newly_owed.push(Owed {
                id: id.clone(),
                folder: folder.clone(),
                from: from_hint.clone().filter(|f| f != folder),
            });
        }
    }
    if newly_owed.is_empty() {
        return;
    }
    let _q = queue_lock();
    let mut queue = read_queue(dir);
    let mut changed = false;
    for owed in newly_owed {
        if !queue.iter().any(|e| e.id == owed.id && e.folder == owed.folder) {
            queue.push(owed);
            changed = true;
        }
    }
    if changed {
        write_queue(dir, &queue);
    }
}

enum Sent {
    Done,
    /// The server or the network didn't answer: the rest wait for the next sync.
    Offline,
    /// The storage rules refused it: the folder's storage is full, or the server says no for now.
    Refused { full: bool },
    /// No copy anywhere to send.
    Lost,
}

#[allow(clippy::too_many_arguments)]
fn send_one(
    dir: &Path,
    client: &SupabaseClient,
    token: &str,
    acc: &AccountState,
    img: &ImageRef,
    folders: &BTreeSet<String>,
    to: &str,
    from_hint: Option<&str>,
) -> Sent {
    let folder_name = |f: &str| if f.is_empty() { acc.id.clone() } else { f.to_string() };
    let local = fs::read(dir.join("images").join(format!("{}.bin", img.id))).ok();
    let bytes = match local {
        Some(b) => b,
        None => {
            // A picture this device doesn't hold is copied from a folder that has it, as image-library.js place.
            let mut found = None;
            let mut sources: Vec<String> = Vec::new();
            if let Some(fh) = from_hint {
                if fh != to {
                    sources.push(fh.to_string());
                }
            }
            for f in folders {
                if f.as_str() != to && !sources.contains(f) {
                    sources.push(f.clone());
                }
            }
            if !sources.iter().any(|f| f.is_empty()) && !to.is_empty() {
                sources.push(String::new());
            }
            for from in sources {
                match client.download_image(token, &folder_name(&from), &img.id) {
                    Ok(Some(b)) => {
                        if noticas_core::crypto::decrypt_image(img, &b).is_ok() {
                            found = Some(b);
                            break;
                        }
                    }
                    Ok(None) => {}
                    Err(_) => return Sent::Offline,
                }
            }
            match found {
                Some(b) => {
                    let _ = crate::write_atomic(&dir.join("images").join(format!("{}.bin", img.id)), &b);
                    b
                }
                None => return Sent::Lost,
            }
        }
    };
    match client.upload_image(token, &folder_name(to), &img.id, &bytes) {
        Ok(()) => Sent::Done,
        Err(HttpError::Unreachable(_)) | Err(HttpError::Status { status: 500..=599, .. }) => Sent::Offline,
        Err(HttpError::Status { status, body }) => {
            // The storage rules refuse a new file both when the quota is reached and when the session may not
            // write there (images.js upload).
            let refused = status == 403 || body.to_lowercase().contains("row-level security");
            if !refused {
                return Sent::Refused { full: false };
            }
            // A shared list's folder takes an editor's files until its owner's storage is full, which only the
            // owner can measure.
            if !to.is_empty() {
                return Sent::Refused { full: true };
            }
            let used = usage(client, token);
            let files = client
                .rpc_read(token, "noticas_image_files", &json!({}))
                .ok()
                .and_then(|v| v.as_f64().or_else(|| v.as_str().and_then(|s| s.parse().ok())))
                .map(|n| n as u64);
            let full = used.is_some_and(|u| {
                u >= IMAGE_QUOTA_BYTES
                    || u.saturating_add(bytes.len() as u64) > IMAGE_QUOTA_BYTES
            }) || files.is_some_and(|n| n >= MAX_IMAGE_FILES);
            Sent::Refused { full }
        }
    }
}

/// Total encrypted image bytes and file count stored on this device in `dir/images/`.
pub(crate) fn local_stats(dir: &Path) -> (u64, u64) {
    let Ok(entries) = fs::read_dir(dir.join("images")) else {
        return (0, 0);
    };
    let mut bytes = 0u64;
    let mut count = 0u64;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let Some(id) = name.strip_suffix(".bin") else {
            continue;
        };
        if !is_image_name(id) {
            continue;
        }
        if let Ok(meta) = entry.metadata() {
            if meta.is_file() {
                bytes = bytes.saturating_add(meta.len());
                count = count.saturating_add(1);
            }
        }
    }
    (bytes, count)
}

/// Total encrypted image bytes stored on this device, clearing the nearly-full warning marker
/// when usage drops below 90% of `IMAGE_QUOTA_BYTES`.
pub(crate) fn local_usage(dir: &Path) -> u64 {
    let (used, _) = local_stats(dir);
    if used < IMAGE_NEARLY_FULL_BYTES {
        let _ = fs::remove_file(dir.join(WARNED_FILE));
    }
    used
}

/// Checks whether adding an image of `incoming_bytes` fits within the local-mode image quota
/// (matching synced accounts: 100 MiB and 2,000 files).
pub(crate) fn check_local_quota(dir: &Path, incoming_bytes: u64) -> Result<(u64, u64), String> {
    check_local_quota_with_limits(dir, incoming_bytes, IMAGE_QUOTA_BYTES, MAX_IMAGE_FILES)
}

fn check_local_quota_with_limits(
    dir: &Path,
    incoming_bytes: u64,
    quota_bytes: u64,
    max_files: u64,
) -> Result<(u64, u64), String> {
    let (bytes, count) = local_stats(dir);
    if count >= max_files
        || bytes >= quota_bytes
        || bytes.saturating_add(incoming_bytes) > quota_bytes
    {
        return Err(LOCAL_IMAGES_FULL_ERROR.to_string());
    }
    Ok((bytes, count))
}

/// Updates the nearly-full warning marker for local mode and pushes a board notice once when
/// local image usage crosses 90% of `IMAGE_QUOTA_BYTES`.
pub(crate) fn check_local_nearly_full(dir: &Path) {
    let (used, _) = local_stats(dir);
    let warned = dir.join(WARNED_FILE);
    if used < IMAGE_NEARLY_FULL_BYTES {
        let _ = fs::remove_file(&warned);
    } else if !warned.exists() {
        let _ = crate::write_atomic(&warned, b"1");
        if used < IMAGE_QUOTA_BYTES {
            crate::sharing::push_notice(json!({ "message": format!(
                "Image storage is almost full: {} of {} used. Remove images you no longer need to make room.",
                megabytes(used), megabytes(IMAGE_QUOTA_BYTES)
            ) }));
        }
    }
}

/// Tidies unreferenced local image files in `dir/images/` against `ws` (including trash).
/// When `force` is true (trash purge, delete completed, backup restore, Google Keep import),
/// unreferenced files are removed immediately so the storage meter updates right away.
/// When `force` is false (startup), only files older than 24 hours are removed.
pub(crate) fn collect_local(dir: &Path, ws: &Workspace, now: i64, force: bool) {
    let on_board = placed(ws);
    if let Ok(entries) = fs::read_dir(dir.join("images")) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            let Some(id) = name.strip_suffix(".bin") else {
                continue;
            };
            if !is_image_name(id) || on_board.contains_key(id) {
                continue;
            }
            let remove = force
                || entry
                    .metadata()
                    .ok()
                    .and_then(|m| m.modified().ok())
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .is_some_and(|d| (d.as_millis() as i64) <= now - UNREFERENCED_IMAGE_MS);
            if remove {
                let _ = fs::remove_file(entry.path());
            }
        }
    }
    if local_stats(dir).0 < IMAGE_NEARLY_FULL_BYTES {
        let _ = fs::remove_file(dir.join(WARNED_FILE));
    }
}

/// The bytes of pictures the account keeps on the server, when it answers.
pub(crate) fn usage(client: &SupabaseClient, token: &str) -> Option<u64> {
    let v = client.rpc_read(token, "noticas_image_bytes", &json!({})).ok()?;
    v.as_f64().or_else(|| v.as_str().and_then(|s| s.parse().ok())).map(|n| n.max(0.0) as u64)
}

fn megabytes(bytes: u64) -> String {
    let value = bytes as f64 / (1024.0 * 1024.0);
    if value == 0.0 {
        "0 MB".to_string()
    } else if value < 0.1 {
        "0.1 MB".to_string()
    } else if value < 10.0 {
        format!("{} MB", (value * 10.0).round() / 10.0)
    } else {
        format!("{} MB", value.round())
    }
}

/// Sends what the queue holds. Run at the end of each sync, with the board just synced.
pub(crate) fn upload_pending(dir: &Path, acc: &AccountState, client: &SupabaseClient, token: &str, ws: &Workspace) {
    // Snapshot the queue and on-disk workspace together under store_lock -> queue_lock so an image
    // attached right after commit is never seen in the queue without also being present on `ws`.
    let (queue, latest_ws) = {
        let _s = crate::runtime::hold(&crate::runtime::runtime().store_lock);
        let q = {
            let _q = queue_lock();
            read_queue(dir)
        };
        if q.is_empty() {
            return;
        }
        (q, crate::store::read_local_store(dir).map(|s| s.workspace))
    };
    let ws = latest_ws.as_ref().unwrap_or(ws);
    let on_board = placed(ws);
    let unavailable_folders: HashSet<String> = ws
        .categories
        .iter()
        .flat_map(|c| c.lists.iter())
        .filter(|l| l.unavailable.is_some())
        .filter_map(|l| l.shared_id.clone())
        .collect();
    let mut left = Vec::new();
    let read = queue.clone();
    let mut sent_own = false;
    let mut offline = false;
    for owed in queue {
        // Owed only while the board still has the picture in that folder, unless that shared list is unavailable.
        let Some((img, folders)) = on_board.get(&owed.id) else {
            if !owed.folder.is_empty() && unavailable_folders.contains(&owed.folder) {
                left.push(owed);
            }
            continue;
        };
        if !folders.contains(&owed.folder) {
            if !owed.folder.is_empty() && unavailable_folders.contains(&owed.folder) {
                left.push(owed);
            }
            continue;
        }
        if offline {
            left.push(owed);
            continue;
        }
        match send_one(dir, client, token, acc, img, folders, &owed.folder, owed.from.as_deref()) {
            Sent::Done => {
                if owed.folder.is_empty() {
                    sent_own = true;
                    crate::runtime::runtime().told_full.store(false, Ordering::Relaxed);
                } else {
                    crate::runtime::runtime().told_shared_full.store(false, Ordering::Relaxed);
                }
            }
            Sent::Lost => {}
            Sent::Offline => {
                offline = true;
                left.push(owed);
            }
            Sent::Refused { full } => {
                if full {
                    let shared = !owed.folder.is_empty();
                    let told = crate::runtime::runtime().told_full_flag(shared);
                    if !told.swap(true, Ordering::Relaxed) {
                        crate::sharing::push_notice(json!({ "message": if shared {
                            "The image storage of this shared list’s owner is full. New images stay on this device until the owner frees space."
                        } else {
                            "Image storage is full. New images stay on this device until you remove others from your notes and tasks. A removed image frees its space once it leaves Recently deleted."
                        } }));
                    }
                }
                left.push(owed);
            }
        }
    }
    // What was handled goes from the queue as it is now: pictures added meanwhile stay.
    {
        let _q = queue_lock();
        let now_queued = read_queue(dir);
        let left_set: HashSet<&Owed> = left.iter().collect();
        let handled: HashSet<&Owed> = read.iter().filter(|o| !left_set.contains(o)).collect();
        let next: Vec<Owed> = now_queued
            .into_iter()
            .filter(|o| !handled.contains(o))
            .collect();
        write_queue(dir, &next);
    }
    // After pictures went up, says once that the storage is nearly full (image-library.js checkNearlyFull).
    if sent_own {
        if let Some(used) = usage(client, token) {
            let warned = dir.join(WARNED_FILE);
            if used < IMAGE_NEARLY_FULL_BYTES {
                let _ = fs::remove_file(&warned);
            } else if !warned.exists() {
                let _ = crate::write_atomic(&warned, b"1");
                if used < IMAGE_QUOTA_BYTES {
                    crate::sharing::push_notice(json!({ "message": format!(
                        "Image storage is almost full: {} of {} used. Remove images you no longer need to make room.",
                        megabytes(used), megabytes(IMAGE_QUOTA_BYTES)
                    ) }));
                }
            }
        }
    }
}

fn is_image_name(name: &str) -> bool {
    noticas_core::crypto::is_uuid_lower(name)
}

/// Tidies a folder against what refers to it: files nothing refers to go once a day old, and files the server lost
/// that this device holds are queued to go up again (image-library.js clearFolder). Errors leave it for next time.
#[allow(clippy::too_many_arguments)]
fn clear_folder(
    dir: &Path,
    client: &SupabaseClient,
    token: &str,
    server_folder: &str,
    queue_folder: &str,
    referenced: &BTreeSet<String>,
    spared: &BTreeSet<String>,
    now: i64,
) -> bool {
    let Ok(files) = client.list_image_files(token, server_folder) else { return false };
    noticas_core::crypto::trust_session_token(token);
    let cutoff = noticas_core::crypto::trusted_time(now) - UNREFERENCED_IMAGE_MS;
    let files: Vec<(String, i64)> = files
        .into_iter()
        .filter(|(n, _)| is_image_name(n))
        .map(|(n, c)| {
            let at = c.as_deref().and_then(crate::sharing::timestamp_ms).unwrap_or(now);
            (n, at)
        })
        .collect();
    let present: BTreeSet<&str> = files.iter().map(|(n, _)| n.as_str()).collect();
    let remove: Vec<String> = files
        .iter()
        .filter(|(n, at)| !referenced.contains(n) && !spared.contains(n) && *at <= cutoff)
        .map(|(n, _)| format!("{server_folder}/{n}"))
        .collect();
    if !remove.is_empty() && client.remove_images(token, &remove).is_err() {
        return false;
    }
    let _q = queue_lock();
    let mut queue = read_queue(dir);
    let mut changed = false;
    for id in referenced {
        if present.contains(id.as_str()) || !dir.join("images").join(format!("{id}.bin")).exists() {
            continue;
        }
        let owed = Owed { id: id.clone(), folder: queue_folder.to_string(), from: None };
        if !queue.iter().any(|e| e.id == owed.id && e.folder == owed.folder) {
            queue.push(owed);
            changed = true;
        }
    }
    if changed {
        write_queue(dir, &queue);
    }
    true
}

/// Once a day, with the workspace just confirmed to be the cloud's and nothing waiting to go up: the account's
/// folder and each shared list's it can edit are tidied, and this device's copies of pictures nothing refers to
/// any more, a day old, are removed (image-library.js collect and collectList). Pictures in recovery copies stay.
pub(crate) fn collect(
    dir: &Path,
    acc: &AccountState,
    client: &SupabaseClient,
    token: &str,
    store: &crate::LocalStore,
    confirmed_lists: &HashSet<String>,
    now: i64,
) {
    if store.pending || store.revision.is_none() {
        return;
    }
    let last: i64 = fs::read_to_string(dir.join(COLLECTED_FILE)).ok().and_then(|s| s.trim().parse().ok()).unwrap_or(0);
    if now - last < COLLECT_EVERY_MS {
        return;
    }
    let mut spared = BTreeSet::new();
    for owed in read_queue(dir) {
        spared.insert(owed.id);
    }
    for copy in crate::recovery::read(dir, &acc.id) {
        if let Some(ws) = &copy.workspace {
            spared.extend(placed(ws).into_keys());
        }
        if let Some(list) = &copy.list {
            for img in list.tasks.iter().flat_map(|t| t.images.iter().flatten()) {
                spared.insert(img.id.clone());
            }
        }
    }
    let on_board = placed(&store.workspace);
    let own: BTreeSet<String> =
        on_board.iter().filter(|(_, (_, f))| f.contains("")).map(|(id, _)| id.clone()).collect();
    if !clear_folder(dir, client, token, &acc.id, "", &own, &spared, now) {
        return;
    }
    // Each shared list this account can edit, from its contents as this device and the server both hold them.
    for cat in &store.workspace.categories {
        for list in &cat.lists {
            let (Some(sid), Some(pin)) = (&list.shared_id, &list.shared) else { continue };
            if list.unavailable.is_some()
                || pin.get("viewer").and_then(|v| v.as_bool()) == Some(true)
                || !confirmed_lists.contains(sid)
            {
                continue;
            }
            let Some(content) = store.shared_lists.get(sid).and_then(|v| v.get("content")) else { continue };
            let mut referenced = BTreeSet::new();
            let tasks = content.get("tasks").and_then(|v| v.as_array()).cloned().unwrap_or_default();
            let trash = content.get("trash").and_then(|v| v.as_array()).cloned().unwrap_or_default();
            let items = tasks.into_iter().chain(trash.into_iter().flat_map(|e| {
                let mut v = vec![e.get("entity").cloned().unwrap_or(Value::Null)];
                v.extend(e.get("children").and_then(|c| c.as_array()).cloned().unwrap_or_default());
                v
            }));
            for item in items {
                for img in item.get("images").and_then(|v| v.as_array()).into_iter().flatten() {
                    if let Ok(img) = serde_json::from_value::<ImageRef>(img.clone()) {
                        if !is_starter_image(&img) {
                            referenced.insert(img.id);
                        }
                    }
                }
            }
            clear_folder(dir, client, token, sid, sid, &referenced, &spared, now);
        }
    }
    // This device's copies: while a shared list can't be shown or wasn't confirmed in this round,
    // nothing says which pictures it holds, so all local copies stay.
    let hidden = store.workspace.categories.iter().any(|c| {
        c.lists.iter().any(|l| {
            l.unavailable.is_some()
                || l.shared_id.as_deref().is_some_and(|sid| !confirmed_lists.contains(sid))
        })
    });
    if !hidden {
        if let Ok(entries) = fs::read_dir(dir.join("images")) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_string();
                let Some(id) = name.strip_suffix(".bin") else { continue };
                if on_board.contains_key(id) || spared.contains(id) {
                    continue;
                }
                let old = entry
                    .metadata()
                    .ok()
                    .and_then(|m| m.modified().ok())
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .is_some_and(|d| (d.as_millis() as i64) <= now - UNREFERENCED_IMAGE_MS);
                if old {
                    let _ = fs::remove_file(entry.path());
                }
            }
        }
    }
    let _ = crate::write_atomic(&dir.join(COLLECTED_FILE), now.to_string().as_bytes());
}

#[cfg(test)]
mod tests {
    use super::*;
    use noticas_core::model::initial_state;

    fn with_image(ws: &mut Workspace, list: usize, img: &str) {
        let l = &mut ws.categories[0].lists[list];
        let mut item: Item = serde_json::from_value(json!({ "id": format!("t-{img}"), "title": "T", "details": "", "done": false })).unwrap();
        item.images = Some(vec![ImageRef { id: img.to_string(), key: "k".into(), width: 1, height: 1 }]);
        l.tasks.push(item);
    }

    #[test]
    fn only_picture_files_are_tidied() {
        assert!(is_image_name("5926a7ed-1602-4b49-b662-457886a7f60e"));
        assert!(!is_image_name(".emptyFolderPlaceholder"));
        assert!(!is_image_name("5926A7ED-1602-4b49-b662-457886a7f60e"));
    }

    #[test]
    fn a_picture_added_or_moved_into_a_shared_list_is_queued_for_its_folder() {
        let dir = std::env::temp_dir().join(format!("noticas-img-{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        forget(&dir);
        let before = initial_state(Some("u"));
        let mut after = before.clone();
        with_image(&mut after, 0, "img-1");
        note_change(&dir, &before, &after);
        assert_eq!(read_queue(&dir), vec![Owed { id: "img-1".into(), folder: String::new(), from: None }]);

        // Moved to a shared list: owed there too (with `from` pointing to personal folder "").
        let mut shared = after.clone();
        shared.categories[0].lists[0].shared_id = Some("s-1".into());
        note_change(&dir, &after, &shared);
        assert!(read_queue(&dir).contains(&Owed { id: "img-1".into(), folder: "s-1".into(), from: Some(String::new()) }));
        assert_eq!(waiting(&dir), 2);
        forget(&dir);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn clear_folder_uses_trusted_time_so_clock_ahead_device_does_not_delete_fresh_images() {
        use base64::Engine;
        use std::io::{Read, Write};
        use std::net::TcpListener;
        use std::sync::{Arc, Mutex};

        noticas_core::crypto::reset_trusted_time();
        let fresh_id = "11111111-1111-4111-8111-111111111111";
        let old_id = "22222222-2222-4222-8222-222222222222";
        // Real server time: 2026-12-13T12:00:00Z = 1_797_163_200_000 ms
        let server_now_ms: i64 = 1_797_163_200_000;
        let exp_sec = (server_now_ms + 3_600_000) / 1000;
        let b64 = |s: &str| base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(s.as_bytes());
        let jwt = format!(
            "{}.{}.sig",
            b64(r#"{"alg":"HS256"}"#),
            b64(&format!(r#"{{"exp":{exp_sec}}}"#))
        );

        let removed: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let removed_srv = Arc::clone(&removed);
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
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
                let req = String::from_utf8_lossy(&raw);
                let first_line = req.lines().next().unwrap_or("");
                let body = if first_line.starts_with("POST /storage/v1/object/list/noticas-images") {
                    json!([
                        { "name": fresh_id, "created_at": "2026-12-13T12:00:00Z" },
                        { "name": old_id, "created_at": "2026-12-11T12:00:00Z" }
                    ])
                    .to_string()
                } else if first_line.starts_with("DELETE /storage/v1/object/noticas-images") {
                    if let Some((_, payload)) = req.split_once("\r\n\r\n") {
                        if let Ok(v) = serde_json::from_str::<Value>(payload) {
                            if let Some(arr) = v.get("prefixes").and_then(|p| p.as_array()) {
                                let mut lock = removed_srv.lock().unwrap();
                                for p in arr {
                                    if let Some(s) = p.as_str() {
                                        lock.push(s.to_string());
                                    }
                                }
                            }
                        }
                    }
                    "[]".to_string()
                } else {
                    "[]".to_string()
                };
                let hdr = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(hdr.as_bytes());
                let _ = stream.write_all(body.as_bytes());
            }
        });

        let dir = std::env::temp_dir().join(format!("noticas-clock-ahead-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let client = SupabaseClient::new(&format!("http://{addr}"), "key");

        // Local device clock is 48 hours ahead of real server time.
        let clock_ahead = server_now_ms + 2 * UNREFERENCED_IMAGE_MS;
        let ok = clear_folder(
            &dir,
            &client,
            &jwt,
            "folder-1",
            "",
            &BTreeSet::new(),
            &BTreeSet::new(),
            clock_ahead,
        );
        noticas_core::crypto::reset_trusted_time();
        let _ = fs::remove_dir_all(&dir);

        assert!(ok);
        let deleted = removed.lock().unwrap().clone();
        assert_eq!(
            deleted,
            vec![format!("folder-1/{old_id}")],
            "clock-ahead device must not delete freshly uploaded image"
        );
    }

    #[test]
    fn upload_403_marks_full_when_used_plus_file_bytes_exceeds_quota() {
        use std::io::{Read, Write};
        use std::net::TcpListener;

        let dir = std::env::temp_dir().join(format!("noticas-img-403-{}", noticas_core::seeded::random_uuid()));
        let id = "11111111-1111-4111-8111-111111111111";
        let payload = vec![7u8; 64];
        fs::create_dir_all(dir.join("images")).unwrap();
        fs::write(dir.join("images").join(format!("{id}.bin")), &payload).unwrap();

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            for _ in 0..3 {
                let (mut stream, _) = listener.accept().unwrap();
                let mut buf = [0u8; 4096];
                let n = stream.read(&mut buf).unwrap();
                let req = String::from_utf8_lossy(&buf[..n]);
                let first = req.lines().next().unwrap_or("");
                let (status, body) = if first.contains("/storage/v1/object/noticas-images/") {
                    ("403 Forbidden", r#"{"message":"new row violates row-level security policy"}"#.to_string())
                } else if first.contains("/rest/v1/rpc/noticas_image_bytes") {
                    ("200 OK", format!("{}", IMAGE_QUOTA_BYTES - 10))
                } else {
                    ("200 OK", "1".to_string())
                };
                let resp = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                stream.write_all(resp.as_bytes()).unwrap();
            }
        });

        let client = SupabaseClient::new(&format!("http://{addr}"), "anon");
        let acc = AccountState {
            id: "acc-1".into(),
            email: "a@test.local".into(),
            workspace_key_b64: String::new(),
            workspace_key_wrapped: None,
            session: json!({}),
        };
        let img = ImageRef { id: id.into(), key: "k".into(), width: 1, height: 1 };
        let folders = BTreeSet::from([String::new()]);
        let sent = send_one(&dir, &client, "tok", &acc, &img, &folders, "", None);
        assert!(matches!(sent, Sent::Refused { full: true }));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn local_quota_enforces_bytes_and_file_count_limits() {
        let dir = std::env::temp_dir().join(format!("noticas-local-quota-{}", noticas_core::seeded::random_uuid()));
        fs::create_dir_all(dir.join("images")).unwrap();
        let id1 = noticas_core::seeded::random_uuid();
        let id2 = noticas_core::seeded::random_uuid();
        fs::write(dir.join("images").join(format!("{id1}.bin")), vec![1u8; 60]).unwrap();
        fs::write(dir.join("images").join(format!("{id2}.bin")), vec![2u8; 40]).unwrap();
        // Non-UUID files are ignored.
        fs::write(dir.join("images").join("junk.bin"), vec![3u8; 999]).unwrap();

        assert_eq!(local_stats(&dir), (100, 2));
        // Fits within 150 bytes / 3 files.
        assert!(check_local_quota_with_limits(&dir, 50, 150, 3).is_ok());
        // Exceeds byte cap.
        let err_bytes = check_local_quota_with_limits(&dir, 51, 150, 10).unwrap_err();
        assert_eq!(err_bytes, LOCAL_IMAGES_FULL_ERROR);
        // Exceeds file count cap.
        let err_count = check_local_quota_with_limits(&dir, 1, 10_000, 2).unwrap_err();
        assert_eq!(err_count, LOCAL_IMAGES_FULL_ERROR);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn collect_local_respects_force_and_preserves_referenced_images() {
        let dir = std::env::temp_dir().join(format!("noticas-local-collect-{}", noticas_core::seeded::random_uuid()));
        fs::create_dir_all(dir.join("images")).unwrap();
        let kept_id = noticas_core::seeded::random_uuid();
        let orphan_id = noticas_core::seeded::random_uuid();
        fs::write(dir.join("images").join(format!("{kept_id}.bin")), vec![1u8; 32]).unwrap();
        fs::write(dir.join("images").join(format!("{orphan_id}.bin")), vec![2u8; 48]).unwrap();

        let mut ws = initial_state(Some("local"));
        with_image(&mut ws, 0, &kept_id);

        let now = noticas_core::reminders::now_unix_ms();
        // Non-forced startup cleanup leaves fresh (<24h) unreferenced image intact.
        collect_local(&dir, &ws, now, false);
        assert_eq!(local_stats(&dir), (80, 2));

        // Forced cleanup (trash purge / restore) removes unreferenced image immediately while keeping referenced one.
        collect_local(&dir, &ws, now, true);
        assert_eq!(local_stats(&dir), (32, 1));
        assert!(dir.join("images").join(format!("{kept_id}.bin")).exists());
        assert!(!dir.join("images").join(format!("{orphan_id}.bin")).exists());

        let _ = fs::remove_dir_all(&dir);
    }
}
