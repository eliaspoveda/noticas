use super::{
    begin_long, dir_path, err_json, invalidate_store_cache, ok_board_response,
    read_account, read_local_store_locked, write_atomic, write_local_store,
    AccountState, LocalStore,
};
use crate::runtime::{hold, runtime};
use noticas_core::backup::{
    backup_images, read_backup_file, restored_workspace, with_backup_shared_lists,
    RestoredBackupFile,
};
use noticas_core::crypto::encrypt_image;
use noticas_core::model::{initial_state, is_note};
use noticas_core::seeded::{is_starter_image, ImageRef};
use serde_json::json;
use std::collections::HashMap;
use std::path::Path;

/// Restores a Noticas backup, replacing the workspace. Nothing else is read as one: a Google Tasks export goes
/// through `import_google_tasks_impl`, which adds its lists beside the person's own.
pub(crate) fn import_backup_impl(storage_dir: &str, bytes: &[u8]) -> String {
    import_impl(storage_dir, bytes, false, 0)
}

/// Adds the lists of a Google Tasks export (Takeout .zip or Tasks.json) in a new category, beside the person's own.
/// A Noticas backup chosen here is refused rather than restored, since restoring replaces the workspace.
pub(crate) fn import_google_tasks_impl(storage_dir: &str, bytes: &[u8]) -> String {
    import_google_tasks_with_tz_impl(storage_dir, bytes, 0)
}

pub(crate) fn import_google_tasks_with_tz_impl(storage_dir: &str, bytes: &[u8], tz_offset_minutes: i32) -> String {
    import_impl(storage_dir, bytes, true, tz_offset_minutes)
}

/// Previews a Google Keep import (.zip or single .json) against the current workspace without saving anything:
/// returns `{ ok, lists, notes, tasks, completed, images, leftOut, skippedAttachments, imageEntries }` or `{ ok: false, error }`.
pub(crate) fn plan_google_keep_impl(storage_dir: &str, bytes: &[u8]) -> String {
    let dir = dir_path(storage_dir);
    let acc = read_account(&dir);
    let ws = read_local_store_locked(&dir)
        .map(|s| s.workspace)
        .unwrap_or_else(|| initial_state(acc.as_ref().map(|a| a.id.as_str())));
    let parsed = match noticas_core::google_keep::parse_google_keep_bytes(bytes) {
        Ok(p) => p,
        Err(e) => return err_json(&e.to_string()),
    };
    match noticas_core::google_keep::import_google_keep(&ws, &parsed, None) {
        Ok(plan) => json!({
            "ok": true,
            "lists": plan.lists,
            "notes": plan.notes,
            "tasks": plan.tasks,
            "completed": plan.completed,
            "images": plan.images,
            "leftOut": plan.left_out,
            "skippedAttachments": plan.skipped_attachments,
            "imageEntries": parsed.image_entries,
        })
        .to_string(),
        Err(e) => err_json(&e.to_string()),
    }
}

/// Adds a Google Keep export (.zip or single .json) in a new category, attaching any images already stored by the
/// caller in `stored_images_json` (a JSON object mapping zip entry name -> ImageRef).
pub(crate) fn import_google_keep_impl(
    storage_dir: &str,
    bytes: &[u8],
    stored_images_json: &str,
) -> String {
    let dir = dir_path(storage_dir);
    let _round = begin_long();
    let _store = hold(&runtime().store_lock);
    invalidate_store_cache(&dir);
    let acc = read_account(&dir);
    let owner = acc
        .as_ref()
        .map(|a| a.id.as_str())
        .or_else(|| crate::local_mode::is_local_mode(&dir).then_some("local"));
    let mut store = super::read_local_store(&dir).unwrap_or_else(|| LocalStore {
        workspace: initial_state(owner),
        revision: None,
        generation: 0,
        pending: false,
        started_blank: false,
        base: None,
        shared_lists: HashMap::new(),
        shared_categories: HashMap::new(),
        stamp: Default::default(),
    });
    let parsed = match noticas_core::google_keep::parse_google_keep_bytes(bytes) {
        Ok(p) => p,
        Err(e) => return err_json(&e.to_string()),
    };
    let stored_map: HashMap<String, ImageRef> = if stored_images_json.trim().is_empty() {
        HashMap::new()
    } else {
        serde_json::from_str(stored_images_json).unwrap_or_default()
    };
    let result = match noticas_core::google_keep::import_google_keep(&store.workspace, &parsed, Some(&stored_map)) {
        Ok(r) => r,
        Err(e) => return err_json(&e.to_string()),
    };
    let imported_lists = result.lists;
    let imported_items = result.notes + result.tasks;
    crate::images::note_change(&dir, &store.workspace, &result.workspace);
    store.workspace = result.workspace;
    store.pending = true;
    if let Err(e) = write_local_store(&dir, &store) {
        return err_json(&e);
    }
    let local_img_bytes = if acc.is_none() && crate::local_mode::is_local_mode(&dir) {
        crate::images::collect_local(&dir, &store.workspace, noticas_core::reminders::now_unix_ms(), true);
        crate::images::check_local_nearly_full(&dir);
        Some(crate::images::local_usage(&dir))
    } else {
        None
    };
    let raw = if local_img_bytes.is_some() {
        super::ok_board_response_with_local_images(
            &dir,
            &store,
            acc.as_ref(),
            "pending",
            super::read_theme(&dir),
            local_img_bytes,
        )
    } else {
        ok_board_response(&dir, &store, acc.as_ref(), "pending")
    };
    if let Ok(mut obj) = serde_json::from_str::<serde_json::Value>(&raw) {
        if let Some(map) = obj.as_object_mut() {
            map.insert(
                "imported".to_string(),
                json!({ "lists": imported_lists, "items": imported_items }),
            );
            return obj.to_string();
        }
    }
    raw
}

/// Previews a Google Tasks import (.zip or Tasks.json) against the current workspace without saving anything:
/// returns `{ ok, lists, tasks, completed, leftOut }` or `{ ok: false, error }`.
pub(crate) fn plan_google_tasks_impl(storage_dir: &str, bytes: &[u8], tz_offset_minutes: i32) -> String {
    let dir = dir_path(storage_dir);
    let acc = read_account(&dir);
    let ws = read_local_store_locked(&dir)
        .map(|s| s.workspace)
        .unwrap_or_else(|| initial_state(acc.as_ref().map(|a| a.id.as_str())));
    let text = match noticas_core::google_tasks::read_google_tasks_file(bytes) {
        Ok(t) => t,
        Err(e) => return err_json(&e.to_string()),
    };
    let lists = match noticas_core::google_tasks::parse_google_tasks(&text, tz_offset_minutes) {
        Ok(l) => l,
        Err(e) => return err_json(&e.to_string()),
    };
    match noticas_core::google_tasks::import_google_tasks(&ws, &lists) {
        Ok(plan) => json!({
            "ok": true,
            "lists": plan.lists,
            "tasks": plan.tasks,
            "completed": plan.completed,
            "leftOut": plan.left_out,
        })
        .to_string(),
        Err(e) => err_json(&e.to_string()),
    }
}

/// What a Noticas backup holds, for the person to see before restoring it replaces their workspace: its lists,
/// tasks and notes, the shared lists kept beside them, and its pictures. Reads the file only; nothing is saved.
pub(crate) fn backup_summary_impl(bytes: &[u8]) -> String {
    match read_backup_file(bytes) {
        Ok(restored) => {
            let (mut lists, mut tasks, mut notes) = (0, 0, 0);
            for category in &restored.workspace.categories {
                for list in &category.lists {
                    lists += 1;
                    for item in &list.tasks {
                        if is_note(item) { notes += 1 } else { tasks += 1 }
                    }
                }
            }
            let total_images = noticas_core::backup::backup_images(&restored.workspace, &restored.shared).len();
            serde_json::json!({
                "ok": true,
                "categories": restored.workspace.categories.len(),
                "lists": lists,
                "tasks": tasks,
                "notes": notes,
                "shared": restored.shared.len(),
                "images": total_images,
                "pictures": restored.pictures.len(),
            })
            .to_string()
        }
        Err(e) => err_json(&e.to_string()),
    }
}

fn import_impl(storage_dir: &str, bytes: &[u8], google_tasks: bool, tz_offset_minutes: i32) -> String {
    let dir = dir_path(storage_dir);
    let _round = begin_long();
    let _store = hold(&runtime().store_lock);
    invalidate_store_cache(&dir);
    let acc = read_account(&dir);
    let owner = acc
        .as_ref()
        .map(|a| a.id.as_str())
        .or_else(|| crate::local_mode::is_local_mode(&dir).then_some("local"));
    let mut store = super::read_local_store(&dir).unwrap_or_else(|| LocalStore {
        workspace: initial_state(owner),
        revision: None,
        generation: 0,
        pending: false,
        started_blank: false,
        base: None,
        shared_lists: HashMap::new(),
        shared_categories: HashMap::new(),
        stamp: Default::default(),
    });

    if !google_tasks {
        return match read_backup_file(bytes) {
            Ok(restored) => restore_backup(&dir, &mut store, acc.as_ref(), restored),
            Err(e) => err_json(&e.to_string()),
        };
    }

    let text = match noticas_core::google_tasks::read_google_tasks_file(bytes) {
        Ok(t) => t,
        Err(e) => return err_json(&e.to_string()),
    };
    let parsed = match noticas_core::google_tasks::parse_google_tasks(&text, tz_offset_minutes) {
        Ok(l) => l,
        Err(e) => return err_json(&e.to_string()),
    };
    let result = match noticas_core::google_tasks::import_google_tasks(&store.workspace, &parsed) {
        Ok(r) => r,
        Err(e) => return err_json(&e.to_string()),
    };
    crate::images::note_change(&dir, &store.workspace, &result.workspace);
    store.workspace = result.workspace;
    store.pending = true;
    if let Err(e) = write_local_store(&dir, &store) {
        return err_json(&e);
    }
    ok_board_response(&dir, &store, acc.as_ref(), "pending")
}

fn restore_backup(dir: &Path, store: &mut LocalStore, acc: Option<&AccountState>, restored: RestoredBackupFile) -> String {
    let refs = backup_images(&restored.workspace, &restored.shared);
    for (id, plain) in &restored.pictures {
        if let Some(img) = refs.get(id) {
            if !is_starter_image(img) {
                if let Ok(enc) = encrypt_image(img, plain) {
                    let _ = write_atomic(&dir.join("images").join(format!("{id}.bin")), &enc);
                }
            }
        }
    }
    let merged = match restored_workspace(&restored.workspace, &store.workspace) {
        Ok(w) => w,
        Err(e) => return err_json(&e.to_string()),
    };
    // The shared lists the backup keeps come back as lists of the person's own, never into the shared lists.
    let (merged, _, _) = with_backup_shared_lists(merged, &restored.shared, &store.workspace);
    crate::images::note_change(dir, &store.workspace, &merged);
    store.workspace = merged;
    store.pending = true;
    if let Err(e) = write_local_store(dir, store) {
        return err_json(&e);
    }
    if acc.is_none() && crate::local_mode::is_local_mode(dir) {
        crate::images::collect_local(dir, &store.workspace, noticas_core::reminders::now_unix_ms(), true);
        crate::images::check_local_nearly_full(dir);
        return super::ok_board_response_with_local_images(
            dir,
            store,
            acc,
            "pending",
            super::read_theme(dir),
            Some(crate::images::local_usage(dir)),
        );
    }
    ok_board_response(dir, store, acc, "pending")
}

