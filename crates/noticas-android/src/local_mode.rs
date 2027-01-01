use crate::auth::{kept_paths, remove_kept_paths, KeptPaths};
use crate::runtime::{hold, runtime};
use crate::store::{
    begin_long, dir_path, err_json, invalidate_store_cache, ok_board_response,
    ok_board_response_with_local_images, read_account, read_local_store, read_theme, write_atomic,
    write_local_store, LocalStore,
};
use noticas_core::model::{
    empty_state, has_local_user_content, initial_state, prune_untouched_starter, workspace_images,
};
use noticas_core::seeded::is_starter_image;
use noticas_core::workspace_merge::{merge_workspace, MergeOutcome};
use serde_json::json;
use std::collections::HashMap;
use std::fs;
use std::path::Path;

const LOCAL_MODE_FILE: &str = "local_mode";

pub(crate) fn is_local_mode(dir: &Path) -> bool {
    dir.join(LOCAL_MODE_FILE).exists()
}

pub(crate) fn enable_local_mode_marker(dir: &Path) -> Result<(), String> {
    write_atomic(&dir.join(LOCAL_MODE_FILE), b"1")
}

pub(crate) fn disable_local_mode_marker(dir: &Path) {
    let _ = fs::remove_file(dir.join(LOCAL_MODE_FILE));
}

pub(crate) fn enable_local_mode_impl(storage_dir: &str) -> String {
    let dir = dir_path(storage_dir);
    let _store = hold(&runtime().store_lock);
    let _ = fs::create_dir_all(&dir);
    if let Some(acc) = read_account(&dir) {
        let store = read_local_store(&dir).unwrap_or_else(|| LocalStore {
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
        return ok_board_response(&dir, &store, Some(&acc), "local");
    }
    if let Err(e) = enable_local_mode_marker(&dir) {
        return err_json(&e);
    }
    let store = match read_local_store(&dir) {
        Some(s) => s,
        None => {
            let s = LocalStore {
                workspace: initial_state(Some("local")),
                revision: None,
                generation: 0,
                pending: false,
                started_blank: false,
                base: None,
                shared_lists: HashMap::new(),
                shared_categories: HashMap::new(),
                stamp: Default::default(),
            };
            if let Err(e) = write_local_store(&dir, &s) {
                return err_json(&e);
            }
            s
        }
    };
    ok_board_response_with_local_images(
        &dir,
        &store,
        None,
        "local",
        read_theme(&dir),
        Some(crate::images::local_usage(&dir)),
    )
}

pub(crate) fn clear_local_workspace_impl(storage_dir: &str) -> String {
    let dir = dir_path(storage_dir);
    let _round = begin_long();
    let _store = hold(&runtime().store_lock);
    if read_account(&dir).is_some() {
        return err_json("Sign out before deleting local data.");
    }
    disable_local_mode_marker(&dir);
    let _ = fs::remove_file(dir.join("workspace.json"));
    let _ = fs::remove_file(dir.join("sync_base.json"));
    let _ = fs::remove_file(dir.join("reminders_published"));
    crate::images::forget(&dir);
    let _ = fs::remove_dir_all(dir.join("images"));
    crate::conflict::clear(&dir, "");
    invalidate_store_cache(&dir);
    runtime().reset_for_account_exit(&dir);
    let theme = read_theme(&dir);
    json!({
        "ok": true,
        "signedIn": false,
        "localMode": false,
        "theme": theme,
    })
    .to_string()
}

fn restore_kept_or_clean(dir: &Path, kept: &KeptPaths) {
    let _ = fs::remove_file(dir.join("workspace.json"));
    let _ = fs::remove_file(dir.join("sync_base.json"));
    let _ = fs::remove_dir_all(dir.join("images"));
    let _ = fs::remove_file(crate::images::queue_path(dir));
    if kept.workspace.exists() && fs::rename(&kept.workspace, dir.join("workspace.json")).is_ok() {
        let _ = fs::rename(&kept.images, dir.join("images"));
        let _ = fs::rename(&kept.uploads, crate::images::queue_path(dir));
    }
    invalidate_store_cache(dir);
    disable_local_mode_marker(dir);
}

fn copy_dir_missing(src: &Path, dst: &Path) {
    let Ok(entries) = fs::read_dir(src) else {
        return;
    };
    let _ = fs::create_dir_all(dst);
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let target = dst.join(entry.file_name());
        if !target.exists() {
            let _ = fs::copy(&path, &target);
        }
    }
}

/// Migrates a local-mode workspace (and its referenced non-starter images) into `acc_id`,
/// or restores `kept-<acc_id>` when not coming from local mode.
///
/// Caller MUST hold `store_lock` (and `begin_long()` when called from auth).
/// Idempotent: if a crash happens after `account.json` is written and before `local_mode` is
/// removed, calling this again on startup finishes the migration cleanly.
pub(crate) fn migrate_local_workspace_to_account_locked(
    dir: &Path,
    acc_id: &str,
    from_sign_up: bool,
    now: i64,
) {
    let kept = kept_paths(dir, acc_id);
    if !is_local_mode(dir) {
        // Normal sign-in: changes this account left unsynced when it signed out come back and sync.
        if kept.workspace.exists() {
            let _ = fs::remove_dir_all(dir.join("images"));
            let _ = fs::remove_file(crate::images::queue_path(dir));
            if fs::rename(&kept.workspace, dir.join("workspace.json")).is_ok() {
                let _ = fs::rename(&kept.images, dir.join("images"));
                let _ = fs::rename(&kept.uploads, crate::images::queue_path(dir));
                invalidate_store_cache(dir);
            }
        }
        return;
    }

    let Some(local_store) = read_local_store(dir) else {
        restore_kept_or_clean(dir, &kept);
        return;
    };
    if !has_local_user_content(&local_store.workspace) {
        restore_kept_or_clean(dir, &kept);
        return;
    }
    let Some(target_ws) = (if from_sign_up {
        Some(local_store.workspace)
    } else {
        prune_untouched_starter(&local_store.workspace)
    }) else {
        restore_kept_or_clean(dir, &kept);
        return;
    };

    // Collect referenced non-starter image IDs that exist locally on disk.
    let local_img_ids: Vec<String> = workspace_images(&target_ws)
        .values()
        .filter(|img| !is_starter_image(img))
        .filter(|img| dir.join("images").join(format!("{}.bin", img.id)).exists())
        .map(|img| img.id.clone())
        .collect();

    if kept.workspace.exists() {
        let Ok(raw) = fs::read_to_string(&kept.workspace) else {
            restore_kept_or_clean(dir, &kept);
            return;
        };
        let Ok(mut cached) = serde_json::from_str::<LocalStore>(&raw) else {
            restore_kept_or_clean(dir, &kept);
            return;
        };
        noticas_core::model::convert_workspace_notes_lists(&mut cached.workspace);
        match merge_workspace(&empty_state(), &target_ws, &cached.workspace, &HashMap::new(), now) {
            MergeOutcome::Merged(merged) => {
                // Keep local images on disk and add any kept account images alongside them.
                copy_dir_missing(&kept.images, &dir.join("images"));
                if let Ok(qraw) = fs::read_to_string(&kept.uploads) {
                    if let Ok(prev_owed) = serde_json::from_str::<Vec<crate::images::Owed>>(&qraw) {
                        for owed in prev_owed {
                            let _ = crate::images::enqueue_owed(dir, &owed.id, &owed.folder);
                        }
                    }
                }
                for id in &local_img_ids {
                    if crate::images::enqueue_owed(dir, id, "").is_err() {
                        return;
                    }
                }
                cached.workspace = merged;
                cached.pending = true;
                if write_local_store(dir, &cached).is_ok() {
                    remove_kept_paths(&kept);
                    disable_local_mode_marker(dir);
                }
            }
            _ => {
                // Workspace limit or non-mergeable state: preserve cached account safely.
                restore_kept_or_clean(dir, &kept);
            }
        }
        return;
    }

    for id in &local_img_ids {
        if crate::images::enqueue_owed(dir, id, "").is_err() {
            return;
        }
    }
    let next_store = LocalStore {
        workspace: target_ws,
        revision: None,
        generation: 0,
        pending: true,
        started_blank: true,
        base: None,
        shared_lists: HashMap::new(),
        shared_categories: HashMap::new(),
        stamp: Default::default(),
    };
    if write_local_store(dir, &next_store).is_ok() {
        disable_local_mode_marker(dir);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{open_local_impl, transition_impl};
    use noticas_core::crypto::encrypt_image;
    use noticas_core::seeded::{random_uuid, ImageRef};
    use serde_json::Value;

    fn temp_dir(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("noticas-local-{name}-{}", random_uuid()));
        let _ = fs::create_dir_all(&dir);
        dir
    }

    #[test]
    fn enable_open_edit_and_clear_local_mode() {
        let _serial = crate::hold_test_serial();
        let dir = temp_dir("lifecycle");
        let path = dir.to_str().unwrap();

        // Initially logged out and not in local mode.
        let initial: Value = serde_json::from_str(&open_local_impl(path, false)).unwrap();
        assert_eq!(initial["ok"], true);
        assert_eq!(initial["signedIn"], false);
        assert_eq!(initial["localMode"], false);

        // Enable local mode.
        let enabled: Value = serde_json::from_str(&enable_local_mode_impl(path)).unwrap();
        assert_eq!(enabled["ok"], true);
        assert_eq!(enabled["signedIn"], false);
        assert_eq!(enabled["localMode"], true);
        assert_eq!(enabled["localOwnItemCount"], 0);
        assert_eq!(enabled["hasLocalUserContent"], false);
        assert_eq!(enabled["importPromptEligible"], true);

        // Add 3 own items and verify backup nudge count + user content flag.
        let list_id = enabled["board"]["categories"][0]["lists"][0]["id"]
            .as_str()
            .unwrap()
            .to_string();
        for i in 1..=3 {
            let act = json!({
                "type": "task.add",
                "listId": list_id,
                "title": format!("Local task {i}"),
            });
            let res: Value = serde_json::from_str(&transition_impl(path, &act.to_string(), 1000 + i)).unwrap();
            assert_eq!(res["ok"], true);
            assert_eq!(res["localMode"], true);
            assert_eq!(res["localOwnItemCount"], i);
            assert_eq!(res["hasLocalUserContent"], true);
        }

        // Clear local data returns to logged-out state.
        let cleared: Value = serde_json::from_str(&clear_local_workspace_impl(path)).unwrap();
        assert_eq!(cleared["ok"], true);
        assert_eq!(cleared["signedIn"], false);
        assert_eq!(cleared["localMode"], false);
        assert!(!is_local_mode(&dir));
        assert!(!dir.join("workspace.json").exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn migrate_sign_up_vs_sign_in_and_kept_cache() {
        let _serial = crate::hold_test_serial();
        let acc_id = "11111111-1111-4111-8111-111111111111";

        // 1. Sign-up carries full local workspace + queues non-starter image.
        let dir1 = temp_dir("signup");
        let path1 = dir1.to_str().unwrap();
        let opened: Value = serde_json::from_str(&enable_local_mode_impl(path1)).unwrap();
        let list_id = opened["board"]["categories"][0]["lists"][0]["id"].as_str().unwrap().to_string();
        let img = ImageRef {
            id: random_uuid(),
            key: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA".into(),
            width: 10,
            height: 10,
        };
        let enc = encrypt_image(&img, b"fake-jpeg").unwrap();
        fs::create_dir_all(dir1.join("images")).unwrap();
        fs::write(dir1.join("images").join(format!("{}.bin", img.id)), &enc).unwrap();
        let act = json!({
            "type": "task.add",
            "listId": list_id,
            "title": "My signup task",
            "images": [img],
        });
        let _ = transition_impl(path1, &act.to_string(), 2000);
        {
            let _store = hold(&runtime().store_lock);
            migrate_local_workspace_to_account_locked(&dir1, acc_id, true, 3000);
        }
        assert!(!is_local_mode(&dir1));
        let migrated1 = read_local_store(&dir1).unwrap();
        assert!(migrated1.started_blank);
        assert!(migrated1.pending);
        assert_eq!(migrated1.workspace.categories.len(), initial_state(Some("local")).categories.len());
        assert_eq!(crate::images::waiting(&dir1), 1);
        let _ = fs::remove_dir_all(&dir1);

        // 2. Sign-in with untouched starter skips migration and clears local workspace.
        let dir2 = temp_dir("signin-untouched");
        let path2 = dir2.to_str().unwrap();
        let _ = enable_local_mode_impl(path2);
        {
            let _store = hold(&runtime().store_lock);
            migrate_local_workspace_to_account_locked(&dir2, acc_id, false, 3000);
        }
        assert!(!is_local_mode(&dir2));
        assert!(read_local_store(&dir2).is_none());
        let _ = fs::remove_dir_all(&dir2);

        // 3. Sign-in with user edits prunes untouched starter and merges into existing kept-<id> cache.
        let dir3 = temp_dir("signin-kept");
        let path3 = dir3.to_str().unwrap();
        let opened3: Value = serde_json::from_str(&enable_local_mode_impl(path3)).unwrap();
        let list_id3 = opened3["board"]["categories"][0]["lists"][0]["id"].as_str().unwrap().to_string();
        let act3 = json!({ "type": "task.add", "listId": list_id3, "title": "Local edit" });
        let _ = transition_impl(path3, &act3.to_string(), 2000);

        let mut cached_ws = initial_state(Some(acc_id));
        cached_ws.categories[0].lists[0].tasks.push(noticas_core::model::Item {
            id: "cached-task-1".into(),
            title: "Cached account task".into(),
            ..Default::default()
        });
        let cached_store = LocalStore {
            workspace: cached_ws,
            revision: Some("rev-1".into()),
            generation: 5,
            pending: true,
            started_blank: false,
            base: None,
            shared_lists: HashMap::new(),
            shared_categories: HashMap::new(),
            stamp: Default::default(),
        };
        let kept = kept_paths(&dir3, acc_id);
        fs::write(&kept.workspace, serde_json::to_vec(&cached_store).unwrap()).unwrap();

        {
            let _store = hold(&runtime().store_lock);
            migrate_local_workspace_to_account_locked(&dir3, acc_id, false, 4000);
        }
        assert!(!is_local_mode(&dir3));
        assert!(!kept.workspace.exists());
        let merged3 = read_local_store(&dir3).unwrap();
        assert_eq!(merged3.revision.as_deref(), Some("rev-1"));
        assert!(merged3.pending);
        let all_titles: Vec<&str> = merged3
            .workspace
            .categories
            .iter()
            .flat_map(|c| c.lists.iter())
            .flat_map(|l| l.tasks.iter())
            .map(|t| t.title.as_str())
            .collect();
        assert!(all_titles.contains(&"Local edit"));
        assert!(all_titles.contains(&"Cached account task"));
        let _ = fs::remove_dir_all(&dir3);
    }

    #[test]
    fn local_image_usage_cleanup_on_trash_purge_and_backup_restore() {
        let _serial = crate::hold_test_serial();
        let dir = temp_dir("img-usage");
        let path = dir.to_str().unwrap();

        let opened: Value = serde_json::from_str(&enable_local_mode_impl(path)).unwrap();
        assert_eq!(opened["localImageBytes"], 0);
        let usage0: Value = serde_json::from_str(&crate::sync::image_usage_impl(path, "", "")).unwrap();
        assert_eq!(usage0["ok"], true);
        assert_eq!(usage0["used"], 0);

        // Add task and attach an image.
        let list_id = opened["board"]["categories"][0]["lists"][0]["id"]
            .as_str()
            .unwrap()
            .to_string();
        let added: Value = serde_json::from_str(&transition_impl(
            path,
            &json!({ "type": "task.add", "listId": list_id, "title": "Photo task" }).to_string(),
            1000,
        ))
        .unwrap();
        let task_id = added["board"]["categories"][0]["lists"][0]["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["title"] == "Photo task")
            .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_string();

        let attached: Value = serde_json::from_str(&crate::store::attach_image_impl(
            path,
            &task_id,
            b"fake-jpeg-payload-bytes",
            32,
            32,
            1001,
        ))
        .unwrap();
        assert_eq!(attached["ok"], true);
        let used_after_add = attached["localImageBytes"].as_u64().unwrap();
        assert!(used_after_add > 0);

        // Export a clean backup BEFORE deleting, then delete task -> still counted while in trash.
        let backup = crate::sync::export_backup_impl(path, "", "", "backup");
        assert!(!backup.is_empty());

        let deleted: Value = serde_json::from_str(&transition_impl(
            path,
            &json!({ "type": "task.delete", "id": task_id }).to_string(),
            1002,
        ))
        .unwrap();
        assert!(deleted.get("localImageBytes").is_none());
        let usage_in_trash: Value =
            serde_json::from_str(&crate::sync::image_usage_impl(path, "", "")).unwrap();
        assert_eq!(usage_in_trash["used"].as_u64().unwrap(), used_after_add);

        // Emptying trash immediately removes the unreferenced image and updates usage to 0.
        let purged: Value = serde_json::from_str(&transition_impl(
            path,
            &json!({ "type": "trash.purge" }).to_string(),
            1003,
        ))
        .unwrap();
        assert_eq!(purged["ok"], true);
        assert_eq!(purged["localImageBytes"], 0);
        let usage_after_purge: Value =
            serde_json::from_str(&crate::sync::image_usage_impl(path, "", "")).unwrap();
        assert_eq!(usage_after_purge["used"], 0);

        // Restoring the backup brings the image back and updates localImageBytes immediately.
        let restored: Value =
            serde_json::from_str(&crate::store::import_backup_impl(path, &backup)).unwrap();
        assert_eq!(restored["ok"], true);
        assert_eq!(restored["localImageBytes"].as_u64().unwrap(), used_after_add);

        let _ = fs::remove_dir_all(&dir);
    }
}
