//! A workspace this device and the cloud both changed in ways Noticas can't combine on its own, as the web's
//! sync.js reviewCloud keeps it: sync stops, the board says edits need review, and the person chooses each change,
//! or the whole workspace to keep (sync-dialog.js showSyncDialog). The version not kept stays as a recovery copy.

use noticas_core::model::Workspace;
use noticas_core::workspace_merge::MergeIssue;
pub use noticas_remote::conflict_diff::{
    combine_by_choice, differences, workspace_summary_count as count, workspace_updated_at,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Issue {
    pub id: String,
    pub title: String,
    pub field: String,
    pub device: String,
    pub cloud: String,
}

impl From<&MergeIssue> for Issue {
    fn from(i: &MergeIssue) -> Self {
        Issue {
            id: i.id.clone(),
            title: i.title.clone(),
            field: i.field.clone(),
            device: i.device.clone(),
            cloud: i.cloud.clone(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Conflict {
    #[serde(default)]
    pub account_id: String,
    pub revision: String,
    pub generation: u64,
    pub workspace: Workspace,
    #[serde(default)]
    pub older: bool,
    #[serde(default)]
    pub first: bool,
    #[serde(default)]
    pub complex: bool,
    #[serde(default)]
    pub limit: Option<String>,
    /// The changes to choose, when Noticas can combine everything else.
    #[serde(default)]
    pub issues: Option<Vec<Issue>>,
    /// Choices made in an earlier round, by issue ID: "device", "cloud" or { "text": … }.
    #[serde(default)]
    pub choices: HashMap<String, Value>,
}

fn path(dir: &Path, account_id: &str) -> PathBuf {
    if account_id.is_empty() {
        dir.join("conflict.json")
    } else {
        dir.join(format!("conflict-{account_id}.json"))
    }
}

fn invalidate_cache(p: &Path) {
    if let Some(map) = crate::runtime::hold(&crate::runtime::runtime().conflict_cache).as_mut() {
        map.remove(p);
    }
}

fn read_cached(dir: &Path, account_id: &str) -> Option<Arc<Conflict>> {
    if account_id.is_empty() {
        return None;
    }
    let p = path(dir, account_id);
    let stamp = crate::store::file_stamp_opt(&p);
    if let Some(hit) = crate::runtime::hold(&crate::runtime::runtime().conflict_cache)
        .as_ref()
        .and_then(|map| map.get(&p))
        .filter(|(s, _)| *s == stamp)
        .map(|(_, val)| val.clone())
    {
        return hit;
    }
    let parsed = match stamp {
        None => None,
        Some(_) => fs::read_to_string(&p)
            .ok()
            .and_then(|s| serde_json::from_str::<Conflict>(&s).ok())
            .and_then(|mut c| {
                // TEMPORARY: a conflict kept when lists were for tasks or for notes (convert_workspace_notes_lists).
                noticas_core::model::convert_workspace_notes_lists(&mut c.workspace);
                (c.account_id == account_id).then(|| Arc::new(c))
            }),
    };
    let final_stamp = crate::store::file_stamp_opt(&p);
    if final_stamp == stamp {
        crate::runtime::hold(&crate::runtime::runtime().conflict_cache)
            .get_or_insert_with(HashMap::new)
            .insert(p, (stamp, parsed.clone()));
    }
    parsed
}

pub fn read(dir: &Path, account_id: &str) -> Option<Conflict> {
    read_cached(dir, account_id).map(|arc| (*arc).clone())
}

pub fn write(dir: &Path, c: &Conflict) -> Result<(), String> {
    if c.account_id.is_empty() {
        return Ok(());
    }
    let p = path(dir, &c.account_id);
    let s = serde_json::to_string(c).map_err(|e| e.to_string())?;
    let res = crate::write_atomic(&p, s.as_bytes());
    invalidate_cache(&p);
    res
}

pub fn clear(dir: &Path, account_id: &str) {
    let p = path(dir, account_id);
    let _ = fs::remove_file(&p);
    invalidate_cache(&p);
}

/// What the board response carries while a conflict waits: enough for the banner and the dialog.
pub fn summary(dir: &Path, account_id: Option<&str>, device: &Workspace) -> Value {
    let Some(id) = account_id else {
        return Value::Null;
    };
    let Some(c) = read_cached(dir, id) else {
        return Value::Null;
    };
    json!({
        "older": c.older,
        "first": c.first,
        "complex": c.complex,
        "limit": c.limit,
        "issues": c.issues,
        "deviceCount": count(device),
        "cloudCount": count(&c.workspace),
        "deviceUpdatedAt": workspace_updated_at(device),
        "cloudUpdatedAt": workspace_updated_at(&c.workspace),
        "differences": if c.issues.is_some() { Vec::new() } else { differences(device, &c.workspace) },
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use noticas_core::model::initial_state;

    #[test]
    fn differences_say_what_each_side_has() {
        let cloud = initial_state(Some("me"));
        let mut device = cloud.clone();
        device.categories[0].lists[0].tasks[0].title = "Changed here".into();
        device.categories[0].name = "Renamed".into();
        let d = differences(&device, &cloud);
        assert!(d
            .iter()
            .any(|x| x["context"] == "Category · Name" && x["device"] == "Renamed"));
        assert!(d
            .iter()
            .any(|x| x["device"].as_str().unwrap().starts_with("Title: Changed here")));
        assert!(differences(&cloud, &cloud).is_empty());
        assert!(count(&cloud).contains("categories"));
    }

    #[test]
    fn a_conflict_kept_from_a_notes_list_reads_as_notes() {
        let dir = std::env::temp_dir().join(format!(
            "noticas-conflict-{}",
            noticas_core::seeded::random_uuid()
        ));
        fs::create_dir_all(&dir).unwrap();
        let mut current = initial_state(Some("me"));
        let mut ws = serde_json::to_value(&current).unwrap();
        ws["categories"][0]["lists"][0]["kind"] = json!("notes");
        let c = json!({ "account_id": "me", "revision": "r1", "generation": 1, "workspace": ws });
        fs::write(path(&dir, "me"), c.to_string()).unwrap();
        let read_back = read(&dir, "me").unwrap();
        noticas_core::model::convert_workspace_notes_lists(&mut current);
        for t in &mut current.categories[0].lists[0].tasks {
            noticas_core::model::mark_note(t);
        }
        current.version = read_back.workspace.version;
        assert!(differences(&read_back.workspace, &current).is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn count_skips_shared_list_tasks() {
        let mut device = initial_state(Some("me"));
        let mut shared = device.categories[0].lists[0].clone();
        shared.id = "shared-list".into();
        shared.shared_id = Some("s1".into());
        device.categories[0].lists.push(shared);

        let mut cloud = device.clone();
        cloud.categories[0].lists.last_mut().unwrap().tasks.clear();

        assert_eq!(count(&device), count(&cloud));
    }
}
