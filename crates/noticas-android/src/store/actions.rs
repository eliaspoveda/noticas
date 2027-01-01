use super::account::read_account;
use super::board_response::{
    err_json, ok_board_response, ok_board_response_with_local_images, ok_meta_response,
    ok_meta_response_with_theme,
};
use super::cache::{
    read_local_store, read_local_store_arc, read_local_store_arc_locked, read_local_store_locked,
    write_local_store, write_local_store_owned,
};
use super::journal::{note_edit, same_except_selected, stamp_replay_ids};
use super::theme::{
    is_valid_corners, is_valid_font, is_valid_mode, read_theme, write_theme,
};
use super::{dir_path, write_atomic, LocalStore, SyncBase};
use crate::auth::{ensure_valid_token, valid_token};
use crate::runtime::{hold, runtime};
use crate::sync::resolve_conflict;
use noticas_core::backup::restored_workspace;
use noticas_core::crypto::{
    base64url, decrypt_image, encrypt_image, new_workspace_key, trusted_stamp,
};
use noticas_core::model::{
    assert_workspace_limits, initial_state, is_note, is_shared_category, search_tasks, split_board,
    stamp_version, transition, validate_state, List,
};
use noticas_core::reminders::{date_from_day, day_number, epoch_ms_to_ymd_hm, now_unix_ms};
use noticas_core::seeded::{is_starter_image, random_uuid, ImageRef, STARTER_IMAGE_BYTES};
use noticas_remote::{HttpError, SupabaseClient};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::sync::Arc;

pub(crate) fn open_local_impl(storage_dir: &str, demo_mode: bool) -> String {
    let dir = dir_path(storage_dir);
    let _store = hold(&runtime().store_lock);
    let _ = fs::create_dir_all(&dir);
    let theme = read_theme(&dir);
    let acc = read_account(&dir);
    if let Some(ref a) = acc {
        if crate::local_mode::is_local_mode(&dir) {
            // Finish an interrupted local-mode -> account migration idempotently.
            crate::local_mode::migrate_local_workspace_to_account_locked(&dir, &a.id, false, now_unix_ms());
        }
    }
    let local_mode = !demo_mode && acc.is_none() && crate::local_mode::is_local_mode(&dir);

    if !demo_mode && acc.is_none() && !local_mode {
        return json!({
            "ok": true,
            "signedIn": false,
            "localMode": false,
            "theme": theme,
        })
        .to_string();
    }

    let owner = acc
        .as_ref()
        .map(|a| a.id.as_str())
        .or_else(|| local_mode.then_some("local"));
    let store = match read_local_store_arc(&dir) {
        Some(s) => s,
        None => {
            let ws = initial_state(owner);
            let s = LocalStore {
                workspace: ws,
                revision: None,
                generation: 0,
                pending: false,
                started_blank: false,
                base: None,
                shared_lists: HashMap::new(),
                shared_categories: HashMap::new(),
                stamp: Default::default(),
            };
            match write_local_store_owned(&dir, s, true) {
                Ok(arc) => arc,
                Err(_) => Arc::new(LocalStore {
                    workspace: initial_state(owner),
                    revision: None,
                    generation: 0,
                    pending: false,
                    started_blank: false,
                    base: None,
                    shared_lists: HashMap::new(),
                    shared_categories: HashMap::new(),
                    stamp: Default::default(),
                }),
            }
        }
    };
    let local_img_bytes = if local_mode {
        crate::images::collect_local(&dir, &store.workspace, now_unix_ms(), false);
        Some(crate::images::local_usage(&dir))
    } else {
        None
    };
    ok_board_response_with_local_images(
        &dir,
        &store,
        acc.as_ref(),
        if demo_mode { "demo" } else { "local" },
        theme,
        local_img_bytes,
    )
}

pub(crate) fn transition_impl(storage_dir: &str, action_json: &str, now_ms: i64) -> String {
    let dir = dir_path(storage_dir);
    let mut action: Value = match serde_json::from_str(action_json) {
        Ok(v) => v,
        Err(e) => return err_json(&format!("Invalid action JSON: {e}")),
    };
    let kind_of = action
        .get("type")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let _gate = matches!(
        kind_of.as_str(),
        "sync.resolve"
            | "sync.resolveMerge"
            | "sync.resolveDiffs"
            | "recovery.restore"
            | "recovery.remove"
            | "recovery.add"
    )
    .then(|| hold(&runtime().long_gate));
    let _store = hold(&runtime().store_lock);
    transition_action_locked(&dir, &mut action, &kind_of, now_ms)
}

fn transition_action_locked(dir: &Path, action: &mut Value, kind_of: &str, now_ms: i64) -> String {
    let acc = read_account(dir);
    if action.get("type").and_then(|v| v.as_str()) == Some("theme") {
        let mut theme = read_theme(dir);
        if let Some(m) = action.get("mode").and_then(|v| v.as_str()) {
            if is_valid_mode(m) {
                theme.mode = m.to_string();
            }
        }
        if let Some(l) = action.get("light").and_then(|v| v.as_str()) {
            theme.light = l.to_string();
        }
        if let Some(d) = action.get("dark").and_then(|v| v.as_str()) {
            theme.dark = d.to_string();
        }
        if let Some(c) = action.get("corners").and_then(|v| v.as_str()) {
            if is_valid_corners(c) {
                theme.corners = c.to_string();
            }
        }
        if let Some(f) = action.get("font").and_then(|v| v.as_str()) {
            if is_valid_font(f) {
                theme.font = f.to_string();
            }
        }
        if let Err(e) = write_theme(dir, &theme) {
            return err_json(&e);
        }
        let fallback_owner = acc
            .as_ref()
            .map(|a| a.id.as_str())
            .or_else(|| crate::local_mode::is_local_mode(dir).then_some("local"));
        let store = read_local_store_arc(dir).unwrap_or_else(|| {
            Arc::new(LocalStore {
                workspace: initial_state(fallback_owner),
                revision: None,
                generation: 0,
                pending: false,
                started_blank: false,
                base: None,
                shared_lists: HashMap::new(),
                shared_categories: HashMap::new(),
                stamp: Default::default(),
            })
        });
        return ok_meta_response_with_theme(dir, &store, acc.as_ref(), "local", theme);
    }

    if kind_of == "category.select" {
        if let Some(existing) = read_local_store_arc(dir) {
            if existing.workspace.trash.is_empty()
                && (1..=noticas_core::model::WORKSPACE_VERSION).contains(&existing.workspace.version)
            {
                let target_id = action.get("id").and_then(|v| v.as_str());
                let valid_target = target_id
                    .filter(|id| existing.workspace.categories.iter().any(|c| c.id == *id));
                let now = trusted_stamp(if now_ms > 0 { now_ms } else { now_unix_ms() });
                if valid_target.is_none()
                    || existing.workspace.selected_id.as_deref() == valid_target
                {
                    note_edit(action, now);
                    return ok_meta_response(dir, &existing, acc.as_ref(), "unchanged");
                }
                let mut next_store = (*existing).clone();
                next_store.workspace.selected_id = valid_target.map(str::to_string);
                let saved = match write_local_store_owned(dir, next_store, false) {
                    Ok(arc) => arc,
                    Err(e) => return err_json(&e),
                };
                note_edit(action, now);
                return ok_meta_response(dir, &saved, acc.as_ref(), "unchanged");
            }
        }
    }

    let fallback_owner = acc
        .as_ref()
        .map(|a| a.id.as_str())
        .or_else(|| crate::local_mode::is_local_mode(dir).then_some("local"));
    let mut store = read_local_store(dir).unwrap_or_else(|| LocalStore {
        workspace: initial_state(fallback_owner),
        revision: None,
        generation: 0,
        pending: false,
        started_blank: false,
        base: None,
        shared_lists: HashMap::new(),
        shared_categories: HashMap::new(),
        stamp: Default::default(),
    });

    let now = trusted_stamp(if now_ms > 0 { now_ms } else { now_unix_ms() });
    let kind = action.get("type").and_then(|v| v.as_str()).unwrap_or("");
    if kind == "sync.resolve" || kind == "sync.resolveMerge" || kind == "sync.resolveDiffs" {
        return resolve_conflict(dir, &mut store, acc.as_ref(), action, now);
    }
    if kind == "recovery.restore" {
        let (Some(a), Some(id)) = (acc.as_ref(), action.get("id").and_then(|v| v.as_str())) else {
            return err_json("This backup couldn’t be read.");
        };
        let Some(ws) = crate::recovery::find(dir, &a.id, id).and_then(|c| c.workspace) else {
            return err_json("This backup couldn’t be read.");
        };
        let restored = match restored_workspace(&ws, &store.workspace) {
            Ok(w) => w,
            Err(e) => return err_json(&e.to_string()),
        };
        crate::images::note_change(dir, &store.workspace, &restored);
        store.workspace = restored;
        store.pending = true;
        if let Err(e) = write_local_store(dir, &store) {
            return err_json(&e);
        }
        return ok_board_response(dir, &store, acc.as_ref(), "pending");
    }
    if kind == "recovery.remove" {
        let (Some(a), Some(id)) = (acc.as_ref(), action.get("id").and_then(|v| v.as_str())) else {
            return err_json("Couldn’t remove the recovery copy. Try again.");
        };
        if !crate::recovery::remove(dir, &a.id, id) {
            return err_json("Couldn’t remove the recovery copy. Try again.");
        }
        return ok_board_response(dir, &store, acc.as_ref(), "local");
    }
    if kind == "recovery.add" {
        let (Some(a), Some(id)) = (acc.as_ref(), action.get("id").and_then(|v| v.as_str())) else {
            return err_json("Couldn’t add this list. Try again.");
        };
        let Some(copy) = crate::recovery::find(dir, &a.id, id) else {
            return err_json("Couldn’t add this list. Try again.");
        };
        let cat_id = action
            .get("categoryId")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let Some(ci) = store
            .workspace
            .categories
            .iter()
            .position(|c| c.id == cat_id && !is_shared_category(c))
            .or_else(|| {
                store
                    .workspace
                    .categories
                    .iter()
                    .position(|c| !is_shared_category(c))
            })
        else {
            return err_json("Add a category first, then add this list to it.");
        };
        if store.base.is_none() {
            if let Some(ref rev) = store.revision {
                store.base = Some(SyncBase {
                    revision: rev.clone(),
                    workspace: split_board(&store.workspace).0,
                });
            }
        }
        let Some(list) = crate::recovery::as_own_list(&copy) else {
            return err_json("This copy holds no list.");
        };
        let mut next_ws = store.workspace.clone();
        next_ws.categories[ci].lists.push(list);
        stamp_version(&mut next_ws);
        if let Err(e) = assert_workspace_limits(&next_ws) {
            return err_json(&e.to_string());
        }
        if !validate_state(&next_ws) {
            return err_json("Couldn’t add this list.");
        }
        crate::images::note_change(dir, &store.workspace, &next_ws);
        store.workspace = next_ws;
        store.pending = true;
        if let Err(e) = write_local_store(dir, &store) {
            return err_json(&e);
        }
        let _ = crate::recovery::remove(dir, &a.id, id);
        return ok_board_response(dir, &store, acc.as_ref(), "pending");
    }
    stamp_replay_ids(&store.workspace, action);
    if matches!(
        action.get("type").and_then(|v| v.as_str()),
        Some("task.toggle" | "task.reminder-done")
    ) && action.get("localNowMs").is_none()
    {
        if let Some(obj) = action.as_object_mut() {
            obj.insert(
                "localNowMs".to_string(),
                Value::Number(noticas_remote::local_time::wall_clock_ms(now).into()),
            );
        }
    }
    let kind = action.get("type").and_then(|v| v.as_str()).unwrap_or("");
    let next_ws = match transition(&store.workspace, action, now) {
        Ok(w) => w,
        Err(e) => return err_json(&e.to_string()),
    };
    if kind == "category.select" && same_except_selected(&next_ws, &store.workspace) {
        store.workspace = next_ws;
        let saved = match write_local_store_owned(dir, store, false) {
            Ok(arc) => arc,
            Err(e) => return err_json(&e),
        };
        note_edit(action, now);
        return ok_meta_response(dir, &saved, acc.as_ref(), "unchanged");
    }

    if store.base.is_none() {
        if let Some(ref rev) = store.revision {
            store.base = Some(SyncBase {
                revision: rev.clone(),
                workspace: split_board(&store.workspace).0,
            });
        }
    }
    if action_may_add_or_move_images(kind) {
        crate::images::note_change(dir, &store.workspace, &next_ws);
    }
    let mut next_ws = next_ws;
    next_ws
        .extra
        .insert("updatedAt".into(), Value::Number(now.into()));
    store.workspace = next_ws;
    store.pending = true;
    let saved = match write_local_store_owned(dir, store, true) {
        Ok(arc) => arc,
        Err(e) => return err_json(&e),
    };
    let mut local_img_bytes = None;
    if acc.is_none() && crate::local_mode::is_local_mode(dir) {
        if matches!(kind, "trash.purge" | "list.delete-completed" | "workspace.delete-completed") {
            crate::images::collect_local(dir, &saved.workspace, now, true);
            local_img_bytes = Some(crate::images::local_usage(dir));
        } else if kind == "task.images"
            || (kind == "task.add"
                && action
                    .get("images")
                    .and_then(|v| v.as_array())
                    .is_some_and(|a| !a.is_empty()))
        {
            local_img_bytes = Some(crate::images::local_usage(dir));
        }
    }
    note_edit(action, now);
    if kind == "haptics" {
        return ok_meta_response(dir, &saved, acc.as_ref(), "pending");
    }
    if local_img_bytes.is_some() {
        return ok_board_response_with_local_images(
            dir,
            &saved,
            acc.as_ref(),
            "pending",
            read_theme(dir),
            local_img_bytes,
        );
    }
    ok_board_response(dir, &saved, acc.as_ref(), "pending")
}

#[inline]
fn action_may_add_or_move_images(kind: &str) -> bool {
    !matches!(
        kind,
        "category.select"
            | "haptics"
            | "task.toggle"
            | "task.later"
            | "task.reminder"
            | "task.reminder-done"
            | "task.delete"
            | "list.rename"
            | "list.sort"
            | "list.delete"
            | "category.rename"
            | "category.archive"
            | "category.unarchive"
            | "category.move"
            | "category.delete"
            | "trash.purge"
    )
}

pub(crate) fn apply_reminder_action_impl(
    storage_dir: &str,
    action_type: &str,
    task_id: &str,
    now_ms: i64,
) -> String {
    let dir = dir_path(storage_dir);
    let _store = hold(&runtime().store_lock);
    let Some(store) = read_local_store(&dir) else {
        return err_json("No workspace on device.");
    };
    let now = if now_ms > 0 { now_ms } else { now_unix_ms() };
    let parts: Vec<&str> = action_type.split('|').collect();
    let kind = parts.first().copied().unwrap_or(action_type);
    let current_task = store
        .workspace
        .categories
        .iter()
        .flat_map(|c| c.lists.iter())
        .flat_map(|l| l.tasks.iter())
        .find(|t| t.id == task_id);

    let expected = if kind == "done" && parts.len() >= 3 {
        Some((parts[1], parts[2]))
    } else if kind == "later" && parts.len() >= 5 {
        Some((parts[3], parts[4]))
    } else {
        None
    };
    if let Some((exp_date, exp_time)) = expected {
        if !exp_date.is_empty() {
            let matches_current = current_task
                .and_then(|t| t.reminder.as_ref())
                .is_some_and(|r| {
                    r.date == exp_date && r.time.as_deref().unwrap_or("") == exp_time
                });
            if !matches_current {
                return ok_board_response(&dir, &store, read_account(&dir).as_ref(), "local");
            }
        }
    }

    let mut act = if kind == "done" {
        if current_task.is_some_and(|t| t.done) {
            return ok_board_response(&dir, &store, read_account(&dir).as_ref(), "local");
        }
        if current_task.is_some_and(is_note) {
            json!({ "type": "task.reminder-done", "id": task_id, "localNowMs": noticas_remote::local_time::wall_clock_ms(now) })
        } else {
            json!({ "type": "task.toggle", "id": task_id })
        }
    } else if kind == "later" && parts.len() >= 3 && !parts[1].is_empty() {
        let next_date = parts[1].to_string();
        let next_time = if parts[2].is_empty() {
            Value::Null
        } else {
            Value::String(parts[2].to_string())
        };
        json!({ "type": "task.later", "id": task_id, "date": next_date, "time": next_time })
    } else {
        let local_now = noticas_remote::local_time::wall_clock_ms(now);
        let (y, m, d, h, _, _) = epoch_ms_to_ymd_hm(local_now);
        let today = format!("{y:04}-{m:02}-{d:02}");
        let later_hour = h + 3;
        let (next_date, next_time) = if later_hour <= 21 {
            (today, format!("{later_hour:02}:00"))
        } else {
            let tomorrow = day_number(&today)
                .map(|dn| date_from_day(dn + 1))
                .unwrap_or(today);
            (tomorrow, "09:00".to_string())
        };
        json!({ "type": "task.later", "id": task_id, "date": next_date, "time": next_time })
    };
    let kind_of = act
        .get("type")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    transition_action_locked(&dir, &mut act, &kind_of, now)
}

#[derive(Serialize)]
struct SearchResultItem<'a> {
    #[serde(rename = "taskId")]
    task_id: &'a str,
    #[serde(rename = "listId")]
    list_id: &'a str,
    #[serde(rename = "categoryId")]
    category_id: &'a str,
    title: &'a str,
    details: &'a str,
    excerpt: String,
    done: bool,
    #[serde(rename = "isNote")]
    is_note: bool,
    #[serde(rename = "listName")]
    list_name: &'a str,
    #[serde(rename = "categoryName")]
    category_name: &'a str,
    #[serde(rename = "titleMatches")]
    title_matches: Vec<(usize, usize)>,
    #[serde(rename = "excerptMatches")]
    excerpt_matches: Vec<(usize, usize)>,
}

#[derive(Serialize)]
struct SearchResponse<'a> {
    ok: bool,
    results: Vec<SearchResultItem<'a>>,
}

pub(crate) fn search_impl(storage_dir: &str, query: &str) -> String {
    let dir = dir_path(storage_dir);
    let Some(store) = read_local_store_arc_locked(&dir) else {
        return "{\"ok\":true,\"results\":[]}".to_string();
    };
    let hits = search_tasks(&store.workspace, query);
    if hits.is_empty() {
        return "{\"ok\":true,\"results\":[]}".to_string();
    }
    let mut results = Vec::with_capacity(hits.len());
    if hits.len() <= 32 {
        for h in hits {
            if let Some(cat) = store
                .workspace
                .categories
                .iter()
                .find(|c| c.id == h.category_id)
            {
                if let Some(list) = cat.lists.iter().find(|l| l.id == h.list_id) {
                    if let Some(task) = list.tasks.iter().find(|t| t.id == h.task_id) {
                        results.push(SearchResultItem {
                            task_id: &task.id,
                            list_id: &list.id,
                            category_id: &cat.id,
                            title: &task.title,
                            details: &task.details,
                            excerpt: h.excerpt,
                            done: task.done,
                            is_note: is_note(task),
                            list_name: &list.name,
                            category_name: &cat.name,
                            title_matches: h.title_matches,
                            excerpt_matches: h.excerpt_matches,
                        });
                    }
                }
            }
        }
    } else {
        let total_tasks: usize = store
            .workspace
            .categories
            .iter()
            .flat_map(|c| c.lists.iter())
            .map(|l| l.tasks.len())
            .sum();
        let mut index: HashMap<
            &str,
            (&noticas_core::model::Item, &List, &noticas_core::model::Category, bool),
        > = HashMap::with_capacity(total_tasks);
        for cat in &store.workspace.categories {
            for list in &cat.lists {
                for task in &list.tasks {
                    index
                        .entry(task.id.as_str())
                        .or_insert((task, list, cat, is_note(task)));
                }
            }
        }
        for h in hits {
            if let Some(&(task, list, cat, is_note)) = index.get(h.task_id.as_str()) {
                results.push(SearchResultItem {
                    task_id: &task.id,
                    list_id: &list.id,
                    category_id: &cat.id,
                    title: &task.title,
                    details: &task.details,
                    excerpt: h.excerpt,
                    done: task.done,
                    is_note,
                    list_name: &list.name,
                    category_name: &cat.name,
                    title_matches: h.title_matches,
                    excerpt_matches: h.excerpt_matches,
                });
            }
        }
    }
    serde_json::to_string(&SearchResponse { ok: true, results })
        .unwrap_or_else(|_| "{\"ok\":true,\"results\":[]}".to_string())
}

pub(crate) fn ingest_share_impl(
    storage_dir: &str,
    list_id: &str,
    subject: &str,
    text: &str,
    images_json: &str,
    now_ms: i64,
) -> String {
    let dir = dir_path(storage_dir);
    let _store = hold(&runtime().store_lock);
    let store = match read_local_store(&dir) {
        Some(s) => s,
        None => return err_json("No workspace open."),
    };
    let target_list_id = if !list_id.is_empty()
        && store
            .workspace
            .categories
            .iter()
            .any(|c| c.lists.iter().any(|l| l.id == list_id))
    {
        list_id.to_string()
    } else {
        let sel = store.workspace.selected_id.as_deref();
        store
            .workspace
            .categories
            .iter()
            .find(|c| Some(c.id.as_str()) == sel)
            .or_else(|| store.workspace.categories.first())
            .and_then(|c| c.lists.first())
            .map(|l| l.id.clone())
            .unwrap_or_default()
    };
    if target_list_id.is_empty() {
        return err_json("No list available to receive shared content.");
    }
    let clean_sub = subject.trim();
    let clean_text = text.trim();
    let (title, details) = if !clean_sub.is_empty() {
        (clean_sub.to_string(), clean_text.to_string())
    } else if let Some((first, rest)) = clean_text.split_once('\n') {
        (first.trim().to_string(), rest.trim().to_string())
    } else if !clean_text.is_empty() {
        (clean_text.to_string(), String::new())
    } else {
        ("Shared item".to_string(), String::new())
    };
    let images: Value = serde_json::from_str(images_json).unwrap_or(Value::Array(Vec::new()));
    let mut act = json!({
        "type": "task.add",
        "listId": target_list_id,
        "title": title,
        "details": details,
        "images": images,
    });
    transition_action_locked(&dir, &mut act, "task.add", now_ms)
}

enum StoreImageError {
    QuotaFull(String),
    Other(String),
}

fn store_image(
    storage_dir: &str,
    jpeg_bytes: &[u8],
    width: i32,
    height: i32,
) -> Result<ImageRef, StoreImageError> {
    let dir = dir_path(storage_dir);
    if read_local_store_locked(&dir).is_none() {
        return Err(StoreImageError::Other("No workspace open.".to_string()));
    }
    let img = ImageRef {
        id: random_uuid(),
        key: base64url(&*new_workspace_key()),
        width: width.max(1) as u32,
        height: height.max(1) as u32,
    };
    let enc = encrypt_image(&img, jpeg_bytes).map_err(|e| StoreImageError::Other(e.to_string()))?;
    let is_local = read_account(&dir).is_none() && crate::local_mode::is_local_mode(&dir);
    if is_local {
        if let Err(msg) = crate::images::check_local_quota(&dir, enc.len() as u64) {
            return Err(StoreImageError::QuotaFull(msg));
        }
    }
    let img_path = dir.join("images").join(format!("{}.bin", img.id));
    write_atomic(&img_path, &enc).map_err(StoreImageError::Other)?;
    if is_local {
        crate::images::check_local_nearly_full(&dir);
    }
    Ok(img)
}

pub(crate) fn store_image_impl(
    storage_dir: &str,
    jpeg_bytes: &[u8],
    width: i32,
    height: i32,
) -> String {
    match store_image(storage_dir, jpeg_bytes, width, height) {
        Ok(img) => json!({ "ok": true, "image": img }).to_string(),
        Err(StoreImageError::QuotaFull(e)) => json!({ "ok": false, "error": e, "quotaFull": true }).to_string(),
        Err(StoreImageError::Other(e)) => err_json(&e),
    }
}

pub(crate) fn attach_image_impl(
    storage_dir: &str,
    task_id: &str,
    jpeg_bytes: &[u8],
    width: i32,
    height: i32,
    now_ms: i64,
) -> String {
    let img = match store_image(storage_dir, jpeg_bytes, width, height) {
        Ok(img) => img,
        Err(StoreImageError::QuotaFull(e)) => {
            return json!({ "ok": false, "error": e, "quotaFull": true }).to_string()
        }
        Err(StoreImageError::Other(e)) => return err_json(&e),
    };
    let act = json!({
        "type": "task.images",
        "id": task_id,
        "add": img,
    });
    transition_impl(storage_dir, &act.to_string(), now_ms)
}

pub(crate) fn load_image_impl(
    storage_dir: &str,
    supabase_url: &str,
    pub_key: &str,
    list_shared_id: &str,
    image_ref_json: &str,
) -> Vec<u8> {
    let img: ImageRef = match serde_json::from_str(image_ref_json) {
        Ok(i) => i,
        Err(_) => return Vec::new(),
    };
    if is_starter_image(&img) {
        return STARTER_IMAGE_BYTES.to_vec();
    }
    if !noticas_core::crypto::is_uuid_lower(&img.id)
        || (!list_shared_id.is_empty() && !noticas_core::crypto::is_uuid_lower(list_shared_id))
    {
        return Vec::new();
    }
    let dir = dir_path(storage_dir);
    let local_path = dir.join("images").join(format!("{}.bin", img.id));
    if let Ok(enc) = fs::read(&local_path) {
        if let Ok(plain) = decrypt_image(&img, &enc) {
            return plain;
        }
    }
    if !supabase_url.is_empty() {
        if let Some(mut acc) = read_account(&dir) {
            let client = SupabaseClient::new(supabase_url, pub_key);
            if let Ok(mut token) = ensure_valid_token(&dir, &client, &mut acc) {
                let primary = if list_shared_id.is_empty() {
                    acc.id.clone()
                } else {
                    list_shared_id.to_string()
                };
                let mut candidates = vec![primary];
                if let Some(store) = read_local_store_locked(&dir) {
                    let on_board = crate::images::placed(&store.workspace);
                    if let Some((_, folders)) = on_board.get(&img.id) {
                        for f in folders {
                            let remote_folder = if f.is_empty() {
                                acc.id.clone()
                            } else {
                                f.clone()
                            };
                            if !candidates.contains(&remote_folder) {
                                candidates.push(remote_folder);
                            }
                        }
                    }
                }
                if !candidates.contains(&acc.id) {
                    candidates.push(acc.id.clone());
                }
                let mut refreshed = false;
                for folder in &candidates {
                    let mut dl = client.download_image(&token, folder, &img.id);
                    if !refreshed && matches!(dl, Err(HttpError::Status { status: 401, .. })) {
                        refreshed = true;
                        if let Ok(fresh) = valid_token(&dir, &client, &mut acc, true) {
                            token = fresh;
                            dl = client.download_image(&token, folder, &img.id);
                        }
                    }
                    if let Ok(Some(enc)) = dl {
                        if let Ok(plain) = decrypt_image(&img, &enc) {
                            let _ = write_atomic(&local_path, &enc);
                            return plain;
                        }
                    }
                }
            }
        }
    }
    Vec::new()
}
