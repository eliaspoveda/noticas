//! Pictures still to be sent to the server (image-library.js upload): a picture added here, or one that moved into
//! another folder (from this account's lists into a shared list's, or back), waits in a queue beside the workspace
//! until the server has it in that folder. Each sync works through the queue, so a picture added offline, or refused
//! for a moment, goes up later instead of staying on this device alone.

use crate::http::{HttpError, SupabaseClient};
use crate::AccountState;
use noticas_core::model::{Item, Workspace};
use noticas_core::seeded::{is_starter_image, ImageRef};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{BTreeSet, HashMap};
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

/// The account's image storage (images.js IMAGE_QUOTA_BYTES), the mark past which it is nearly full, and the most
/// files it may hold.
pub(crate) const IMAGE_QUOTA_BYTES: u64 = 100 * 1024 * 1024;
const IMAGE_NEARLY_FULL_BYTES: u64 = IMAGE_QUOTA_BYTES * 9 / 10;
const MAX_IMAGE_FILES: u64 = 2000;

const QUEUE_FILE: &str = "image_uploads.json";
const WARNED_FILE: &str = "image_nearly_full_warned";

// A full storage is said once until a picture goes up again (reportFull's toldFull / toldSharedFull).
static TOLD_FULL: AtomicBool = AtomicBool::new(false);
static TOLD_SHARED_FULL: AtomicBool = AtomicBool::new(false);

/// A picture owed to a folder: `folder` is a shared list's ID, or empty for this account's own folder.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, PartialOrd, Ord, Debug)]
pub(crate) struct Owed {
    pub(crate) id: String,
    #[serde(default)]
    pub(crate) folder: String,
}

/// Every picture on the board with the folders its file belongs in: a shared list's own, and this account's for
/// its own lists and Recently deleted.
pub(crate) fn placed(ws: &Workspace) -> HashMap<String, (ImageRef, BTreeSet<String>)> {
    let mut map: HashMap<String, (ImageRef, BTreeSet<String>)> = HashMap::new();
    let mut add = |items: &[Item], folder: &str| {
        for item in items {
            for img in item.images.iter().flatten() {
                if is_starter_image(img) {
                    continue;
                }
                map.entry(img.id.clone())
                    .or_insert_with(|| (img.clone(), BTreeSet::new()))
                    .1
                    .insert(folder.to_string());
            }
        }
    };
    for cat in &ws.categories {
        for list in &cat.lists {
            add(&list.tasks, list.shared_id.as_deref().unwrap_or(""));
        }
    }
    for entry in &ws.trash {
        if entry.kind == "task" {
            if let Ok(item) = serde_json::from_value::<Item>(entry.entity.clone()) {
                add(&[item], "");
            }
            if let Some(ref children) = entry.children {
                add(children, "");
            }
        } else if let Ok(list) = serde_json::from_value::<noticas_core::model::List>(entry.entity.clone()) {
            add(&list.tasks, "");
        } else if let Some(lists) = entry.entity.get("lists").and_then(|v| v.as_array()) {
            for l in lists {
                if let Ok(list) = serde_json::from_value::<noticas_core::model::List>(l.clone()) {
                    add(&list.tasks, "");
                }
            }
        }
    }
    map
}

fn read_queue(dir: &Path) -> Vec<Owed> {
    fs::read_to_string(dir.join(QUEUE_FILE))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn write_queue(dir: &Path, queue: &[Owed]) {
    if queue.is_empty() {
        let _ = fs::remove_file(dir.join(QUEUE_FILE));
    } else if let Ok(text) = serde_json::to_string(queue) {
        let _ = crate::write_atomic(&dir.join(QUEUE_FILE), text.as_bytes());
    }
}

/// How many pictures wait to go up, for the board's offline notice.
pub(crate) fn waiting(dir: &Path) -> usize {
    read_queue(dir).len()
}

/// Forgets the queue, as on signing out.
pub(crate) fn forget(dir: &Path) {
    let _ = fs::remove_file(dir.join(QUEUE_FILE));
    let _ = fs::remove_file(dir.join(WARNED_FILE));
    TOLD_FULL.store(false, Ordering::Relaxed);
    TOLD_SHARED_FULL.store(false, Ordering::Relaxed);
}

/// Queues what a change made here owes the server: each picture in a folder it wasn't in before, as a picture just
/// added, or one that moved between this account's lists and a shared list.
pub(crate) fn note_change(dir: &Path, before: &Workspace, after: &Workspace) {
    let was = placed(before);
    let now = placed(after);
    let mut queue = read_queue(dir);
    let mut changed = false;
    for (id, (_, folders)) in &now {
        let old = was.get(id).map(|(_, f)| f);
        for folder in folders {
            if old.is_some_and(|f| f.contains(folder)) {
                continue;
            }
            let owed = Owed { id: id.clone(), folder: folder.clone() };
            if !queue.contains(&owed) {
                queue.push(owed);
                changed = true;
            }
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

fn send_one(
    dir: &Path,
    client: &SupabaseClient,
    token: &str,
    acc: &AccountState,
    img: &ImageRef,
    folders: &BTreeSet<String>,
    to: &str,
) -> Sent {
    let folder_name = |f: &str| if f.is_empty() { acc.id.clone() } else { f.to_string() };
    let local = fs::read(dir.join("images").join(format!("{}.bin", img.id))).ok();
    let bytes = match local {
        Some(b) => b,
        None => {
            // A picture this device doesn't hold is copied from a folder that has it, as image-library.js place.
            let mut found = None;
            let mut sources: Vec<String> = folders.iter().filter(|f| f.as_str() != to).cloned().collect();
            if !sources.iter().any(|f| f.is_empty()) && !to.is_empty() {
                sources.push(String::new());
            }
            for from in sources {
                match client.download_image(token, &folder_name(&from), &img.id) {
                    Ok(Some(b)) => {
                        found = Some(b);
                        break;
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
                .rpc(token, "noticas_image_files", &json!({}))
                .ok()
                .and_then(|v| v.as_f64().or_else(|| v.as_str().and_then(|s| s.parse().ok())))
                .map(|n| n as u64);
            let full = used.is_some_and(|u| u >= IMAGE_QUOTA_BYTES) || files.is_some_and(|n| n >= MAX_IMAGE_FILES);
            Sent::Refused { full }
        }
    }
}

/// The bytes of pictures the account keeps on the server, when it answers.
pub(crate) fn usage(client: &SupabaseClient, token: &str) -> Option<u64> {
    let v = client.rpc(token, "noticas_image_bytes", &json!({})).ok()?;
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
    let queue = read_queue(dir);
    if queue.is_empty() {
        return;
    }
    let on_board = placed(ws);
    let mut left = Vec::new();
    let mut sent_own = false;
    let mut offline = false;
    for owed in queue {
        // Owed only while the board still has the picture in that folder.
        let Some((img, folders)) = on_board.get(&owed.id) else { continue };
        if !folders.contains(&owed.folder) {
            continue;
        }
        if offline {
            left.push(owed);
            continue;
        }
        match send_one(dir, client, token, acc, img, folders, &owed.folder) {
            Sent::Done => {
                if owed.folder.is_empty() {
                    sent_own = true;
                    TOLD_FULL.store(false, Ordering::Relaxed);
                } else {
                    TOLD_SHARED_FULL.store(false, Ordering::Relaxed);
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
                    let told = if shared { &TOLD_SHARED_FULL } else { &TOLD_FULL };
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
    write_queue(dir, &left);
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
    fn a_picture_added_or_moved_into_a_shared_list_is_queued_for_its_folder() {
        let dir = std::env::temp_dir().join(format!("noticas-img-{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        forget(&dir);
        let before = initial_state(Some("u"));
        let mut after = before.clone();
        with_image(&mut after, 0, "img-1");
        note_change(&dir, &before, &after);
        assert_eq!(read_queue(&dir), vec![Owed { id: "img-1".into(), folder: String::new() }]);

        // Moved to a shared list: owed there too.
        let mut shared = after.clone();
        shared.categories[0].lists[0].shared_id = Some("s-1".into());
        note_change(&dir, &after, &shared);
        assert!(read_queue(&dir).contains(&Owed { id: "img-1".into(), folder: "s-1".into() }));
        assert_eq!(waiting(&dir), 2);
        forget(&dir);
        let _ = fs::remove_dir_all(&dir);
    }
}
