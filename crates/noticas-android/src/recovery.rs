//! Recovery copies of shared lists, as the web keeps them (shared-lists.js keepCopy, sync-dialog.js
//! showRecoveryCopies): when a list this person owns goes from the board while this device still had changes to it
//! that it never sent, those changes are kept here, beside the workspace, for the person to put back on the board
//! as a list of their own, download, or remove. They stay on this device only.

use noticas_core::model::{List, Workspace};
use noticas_core::seeded::random_uuid;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecoveryCopy {
    pub id: String,
    /// "list" for a shared list's copy; "device" or "cloud" for a whole workspace kept from a sync conflict.
    #[serde(default = "list_side")]
    pub side: String,
    #[serde(default)]
    pub name: String,
    #[serde(rename = "savedAt")]
    pub saved_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub list: Option<List>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace: Option<Workspace>,
}

fn list_side() -> String {
    "list".to_string()
}

fn path(dir: &Path, account: &str) -> PathBuf {
    dir.join(format!("recoveries-{account}.json"))
}

fn normalize_copies(copies: &mut [RecoveryCopy]) {
    // TEMPORARY: copies kept when lists were for tasks or for notes (convert_workspace_notes_lists).
    for copy in copies {
        if let Some(list) = copy.list.as_mut() {
            noticas_core::model::convert_notes_list(list);
        }
        if let Some(ws) = copy.workspace.as_mut() {
            noticas_core::model::convert_workspace_notes_lists(ws);
        }
    }
}

fn try_read_unlocked(dir: &Path, account: &str) -> Result<Vec<RecoveryCopy>, String> {
    let text = match fs::read_to_string(path(dir, account)) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e.to_string()),
    };
    let mut copies: Vec<RecoveryCopy> = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    normalize_copies(&mut copies);
    Ok(copies)
}

pub fn read(dir: &Path, account: &str) -> Vec<RecoveryCopy> {
    let _guard = crate::runtime::hold(&crate::runtime::runtime().recovery_lock);
    try_read_unlocked(dir, account).unwrap_or_default()
}

fn write(dir: &Path, account: &str, copies: &[RecoveryCopy]) -> bool {
    let p = path(dir, account);
    if copies.is_empty() {
        return fs::remove_file(&p).is_ok() || !p.exists();
    }
    let Ok(s) = serde_json::to_string(copies) else { return false };
    crate::write_atomic(&p, s.as_bytes()).is_ok()
}

/// Keeps a copy of the list as this device has it. False when it couldn't be written.
pub fn keep(dir: &Path, account: &str, list: &List, now: i64) -> bool {
    let _guard = crate::runtime::hold(&crate::runtime::runtime().recovery_lock);
    let Ok(mut copies) = try_read_unlocked(dir, account) else {
        return false;
    };
    let mut kept = list.clone();
    kept.shared_id = None;
    kept.shared = None;
    kept.sharing = None;
    kept.unavailable = None;
    copies.push(RecoveryCopy {
        id: random_uuid(),
        side: list_side(),
        name: list.name.clone(),
        saved_at: now,
        list: Some(kept),
        workspace: None,
    });
    write(dir, account, &copies)
}

/// Keeps a whole workspace, the side of a sync conflict that wasn't kept (sync.js archive). One copy per side and
/// revision: keeping the same one again changes nothing.
pub fn keep_workspace(dir: &Path, account: &str, side: &str, revision: &str, ws: &Workspace, now: i64) -> bool {
    let _guard = crate::runtime::hold(&crate::runtime::runtime().recovery_lock);
    let Ok(mut copies) = try_read_unlocked(dir, account) else {
        return false;
    };
    let id = format!("{side}.{revision}");
    if copies.iter().any(|c| c.id == id) {
        return true;
    }
    copies.push(RecoveryCopy {
        id,
        side: side.to_string(),
        name: String::new(),
        saved_at: now,
        list: None,
        workspace: Some(ws.clone()),
    });
    write(dir, account, &copies)
}

/// What the Recovery copies page lists, newest first.
/// Parses only metadata fields so full recovery workspaces/lists are not deserialized on every board response.
pub fn summaries(dir: &Path, account: &str) -> Vec<Value> {
    #[derive(Deserialize)]
    struct SummaryProbe {
        id: String,
        #[serde(default = "list_side")]
        side: String,
        #[serde(default)]
        name: String,
        #[serde(rename = "savedAt")]
        saved_at: i64,
    }
    let Ok(text) = fs::read_to_string(path(dir, account)) else {
        return Vec::new();
    };
    let mut copies: Vec<SummaryProbe> = serde_json::from_str(&text).unwrap_or_default();
    copies.sort_by_key(|a| std::cmp::Reverse(a.saved_at));
    copies
        .iter()
        .map(|c| json!({ "id": c.id, "name": c.name, "savedAt": c.saved_at, "side": c.side }))
        .collect()
}

pub fn find(dir: &Path, account: &str, id: &str) -> Option<RecoveryCopy> {
    read(dir, account).into_iter().find(|c| c.id == id)
}

pub fn remove(dir: &Path, account: &str, id: &str) -> bool {
    let _guard = crate::runtime::hold(&crate::runtime::runtime().recovery_lock);
    let Ok(mut copies) = try_read_unlocked(dir, account) else {
        return false;
    };
    let before = copies.len();
    copies.retain(|c| c.id != id);
    before == copies.len() || write(dir, account, &copies)
}

/// The copy as a list of the person's own, with new IDs, as the web's listFromCopy makes it.
pub fn as_own_list(copy: &RecoveryCopy) -> Option<List> {
    let source = copy.list.as_ref()?;
    let ids: HashMap<String, String> = source.tasks.iter().map(|t| (t.id.clone(), random_uuid())).collect();
    let mut list = source.clone();
    list.id = random_uuid();
    list.name = if copy.name.trim().is_empty() { "List".to_string() } else { copy.name.clone() };
    list.reminders = None;
    for t in &mut list.tasks {
        t.id = ids[&t.id].clone();
        t.parent_id = t.parent_id.as_ref().and_then(|p| ids.get(p).cloned());
    }
    Some(list)
}

#[cfg(test)]
mod tests {
    use super::*;
    use noticas_core::model::initial_state;

    #[test]
    fn a_copy_goes_back_as_a_list_of_ones_own() {
        let dir = std::env::temp_dir().join(format!("noticas-recovery-{}", random_uuid()));
        fs::create_dir_all(&dir).unwrap();
        let mut list = initial_state(Some("me")).categories[0].lists[0].clone();
        list.shared_id = Some("s1".into());
        assert!(keep(&dir, "me", &list, 5));
        let all = summaries(&dir, "me");
        assert_eq!(all.len(), 1);
        let id = all[0]["id"].as_str().unwrap().to_string();
        let copy = find(&dir, "me", &id).unwrap();
        let own = as_own_list(&copy).unwrap();
        assert!(own.shared_id.is_none());
        assert_ne!(own.id, list.id);
        assert_eq!(own.tasks.len(), list.tasks.len());
        assert!(own.tasks.iter().all(|t| list.tasks.iter().all(|o| o.id != t.id)));
        assert!(remove(&dir, "me", &id));
        assert!(summaries(&dir, "me").is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_copy_kept_from_a_notes_list_comes_back_as_notes() {
        let dir = std::env::temp_dir().join(format!("noticas-recovery-{}", random_uuid()));
        fs::create_dir_all(&dir).unwrap();
        let mut list = initial_state(Some("me")).categories[0].lists[0].clone();
        assert!(!list.tasks.is_empty());
        list.extra.insert("kind".into(), json!("notes"));
        let ws = initial_state(Some("me"));
        let mut ws_value = serde_json::to_value(&ws).unwrap();
        ws_value["categories"][0]["lists"][0]["kind"] = json!("notes");
        let old_ws: Workspace = serde_json::from_value(ws_value).unwrap();
        assert!(keep(&dir, "me", &list, 5));
        assert!(keep_workspace(&dir, "me", "device", "r1", &old_ws, 6));
        for copy in read(&dir, "me") {
            let l = copy.list.as_ref().unwrap_or_else(|| &copy.workspace.as_ref().unwrap().categories[0].lists[0]);
            assert!(!l.extra.contains_key("kind"));
            assert!(l.tasks.iter().all(noticas_core::model::is_note));
        }
        let _ = fs::remove_dir_all(&dir);
    }
}
