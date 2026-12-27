use super::types::*;
use crate::crypto::{
    is_account_public_key, is_b64url_chars, is_uuid_lower, trusted_time, MAX_WORKSPACE_BYTES,
};
use crate::error::{CoreError, CoreResult, WorkspaceLimitDetail};
use crate::reminders::{is_valid_id, is_valid_reminder, Reminder};
use crate::seeded::ImageRef;
use crate::shared_crypto::is_epoch;
use crate::unicode_tables::js_trim;
use serde_json::Value;
use std::collections::{HashMap, HashSet};

pub fn trash_expired(entry: &TrashEntry, now_ms: i64) -> bool {
    match entry.deleted {
        Some(deleted) => deleted <= trusted_time(now_ms) - TRASH_KEPT_MS,
        None => false,
    }
}

pub fn is_valid_icon(icon: &str) -> bool {
    let b = icon.as_bytes();
    if b.is_empty() || b.len() > 32 || !b[0].is_ascii_lowercase() {
        return false;
    }
    b[1..]
        .iter()
        .all(|&c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
}

pub fn is_valid_image_ref(img: &ImageRef) -> bool {
    is_uuid_lower(&img.id)
        && img.key.len() == 43
        && is_b64url_chars(&img.key)
        && (1..=20_000).contains(&img.width)
        && (1..=20_000).contains(&img.height)
}

struct SeenIds<'a> {
    borrowed: HashSet<&'a str>,
    owned: HashSet<String>,
}

impl<'a> SeenIds<'a> {
    fn with_capacity(cap: usize) -> Self {
        Self {
            borrowed: HashSet::with_capacity(cap),
            owned: HashSet::new(),
        }
    }

    fn insert_ref(&mut self, id: &'a str) -> bool {
        if self.owned.contains(id) {
            return false;
        }
        self.borrowed.insert(id)
    }

    fn insert_owned(&mut self, id: String) -> bool {
        if self.borrowed.contains(id.as_str()) {
            return false;
        }
        self.owned.insert(id)
    }
}

fn validate_item_fields(item: &Item, allow_untitled: bool) -> bool {
    if item.kind.as_deref().is_some_and(|k| k != "note") {
        return false;
    }
    if (item.title.len() > TITLE_LIMIT && utf16_len(&item.title) > TITLE_LIMIT)
        || (item.details.len() > DETAILS_LIMIT && utf16_len(&item.details) > DETAILS_LIMIT)
    {
        return false;
    }
    if let Some(ref imgs) = item.images {
        if imgs.is_empty() || imgs.len() > MAX_IMAGES_PER_ITEM {
            return false;
        }
        let mut img_ids = HashSet::with_capacity(imgs.len());
        for img in imgs {
            if !is_valid_image_ref(img) || !img_ids.insert(img.id.as_str()) {
                return false;
            }
        }
    }
    // A note may have no title, as long as it has text or images; a task always has one. `allow_untitled` lets any
    // item go without, as a deleted one may.
    let has_content = if allow_untitled || is_note(item) {
        !js_trim(&item.title).is_empty()
            || !js_trim(&item.details).is_empty()
            || item.images.is_some()
    } else {
        !js_trim(&item.title).is_empty()
    };
    if !has_content {
        return false;
    }
    const MAX_SAFE_INT: i64 = 9_007_199_254_740_991;
    if let Some(c) = item.created {
        if c <= 0 || c > MAX_SAFE_INT {
            return false;
        }
    }
    if let Some(e) = item.edited {
        if e <= 0 || e > MAX_SAFE_INT {
            return false;
        }
    }
    if let Some(co) = item.completed_order {
        if co <= 0 || co > MAX_SAFE_INT {
            return false;
        }
    }
    if let Some(ref pid) = item.parent_id {
        if !is_valid_id(pid) || pid == &item.id {
            return false;
        }
    }
    if let Some(ref rem) = item.reminder {
        if !is_valid_reminder(rem) {
            return false;
        }
    }
    true
}

fn validate_item(item: &Item, allow_untitled: bool, seen: &mut HashSet<String>) -> bool {
    if !is_valid_id(&item.id) || !seen.insert(item.id.clone()) {
        return false;
    }
    validate_item_fields(item, allow_untitled)
}

fn validate_item_ref<'a>(item: &'a Item, allow_untitled: bool, seen: &mut SeenIds<'a>) -> bool {
    if !is_valid_id(&item.id) || !seen.insert_ref(&item.id) {
        return false;
    }
    validate_item_fields(item, allow_untitled)
}

fn validate_item_owned(item: &Item, allow_untitled: bool, seen: &mut SeenIds<'_>) -> bool {
    if !is_valid_id(&item.id) || !seen.insert_owned(item.id.clone()) {
        return false;
    }
    validate_item_fields(item, allow_untitled)
}

fn validate_shared_pin(v: &Value) -> bool {
    let Some(obj) = v.as_object() else {
        return false;
    };
    let owner_ok = obj.get("owner").and_then(|x| x.as_str()).is_some_and(is_uuid_lower);
    let key_ok = obj
        .get("signingKey")
        .and_then(|x| x.as_str())
        .is_some_and(is_account_public_key);
    let epoch_ok = obj.get("epoch").and_then(|x| x.as_i64()).is_some_and(is_epoch);
    if !owner_ok || !key_ok || !epoch_ok {
        return false;
    }
    if let Some(m) = obj.get("members") {
        if !m.is_array() {
            return false;
        }
    }
    if let Some(viewer) = obj.get("viewer") {
        if viewer.as_bool() != Some(true) {
            return false;
        }
    }
    if let Some(cat) = obj.get("category") {
        if !cat.as_str().is_some_and(is_uuid_lower) {
            return false;
        }
    }
    if let Some(ho) = obj.get("handedOver") {
        let Some(ho_obj) = ho.as_object() else {
            return false;
        };
        if !ho_obj.get("owner").and_then(|x| x.as_str()).is_some_and(is_uuid_lower)
            || !ho_obj
                .get("signingKey")
                .and_then(|x| x.as_str())
                .is_some_and(is_account_public_key)
            || !ho_obj.get("epoch").and_then(|x| x.as_i64()).is_some_and(is_epoch)
        {
            return false;
        }
    }
    true
}

fn validate_list_header(list: &List) -> bool {
    if js_trim(&list.name).is_empty()
        || (list.name.len() > LIST_NAME_LIMIT && utf16_len(&list.name) > LIST_NAME_LIMIT)
    {
        return false;
    }
    // A list has no kind of its own any more: its items each have theirs.
    if list.extra.contains_key("kind") {
        return false;
    }
    let item_count = if is_shared_list(list) {
        list.tasks.len()
    } else {
        list.tasks.iter().filter(|t| !t.done).count()
    };
    if item_count > LIST_ITEM_LIMIT {
        return false;
    }
    if let Some(ref s) = list.sort_order {
        if !matches!(s.as_str(), "manual" | "name" | "reminder") {
            return false;
        }
    }
    // A time, as JavaScript keeps it: a whole number of milliseconds no larger than Number.MAX_SAFE_INTEGER.
    if list.archived_at.is_some_and(|at| !(1..=9_007_199_254_740_991).contains(&at)) {
        return false;
    }
    if let Some(ref sid) = list.shared_id {
        if !is_uuid_lower(sid) {
            return false;
        }
        if !list.shared.as_ref().is_some_and(validate_shared_pin) {
            return false;
        }
    }
    if let Some(ref rems) = list.reminders {
        for (tid, rval) in rems {
            if !is_valid_id(tid) {
                return false;
            }
            let Ok(r) = serde_json::from_value::<Reminder>(rval.clone()) else {
                return false;
            };
            if !is_valid_reminder(&r) {
                return false;
            }
        }
    }
    true
}

pub fn validate_list(list: &List, seen: &mut HashSet<String>) -> bool {
    if !is_valid_id(&list.id) || !seen.insert(list.id.clone()) || !validate_list_header(list) {
        return false;
    }
    for task in &list.tasks {
        if !validate_item(task, false, seen) {
            return false;
        }
    }
    true
}

fn validate_list_ref<'a>(list: &'a List, seen: &mut SeenIds<'a>) -> bool {
    if !is_valid_id(&list.id) || !seen.insert_ref(&list.id) || !validate_list_header(list) {
        return false;
    }
    for task in &list.tasks {
        if !validate_item_ref(task, false, seen) {
            return false;
        }
    }
    true
}

fn validate_list_owned(list: &List, seen: &mut SeenIds<'_>) -> bool {
    if !is_valid_id(&list.id) || !seen.insert_owned(list.id.clone()) || !validate_list_header(list) {
        return false;
    }
    for task in &list.tasks {
        if !validate_item_owned(task, false, seen) {
            return false;
        }
    }
    true
}

fn validate_category_header(cat: &Category) -> bool {
    if js_trim(&cat.name).is_empty()
        || (cat.name.len() > CATEGORY_NAME_LIMIT && utf16_len(&cat.name) > CATEGORY_NAME_LIMIT)
    {
        return false;
    }
    if let Some(ref icon) = cat.icon {
        if !is_valid_icon(icon) {
            return false;
        }
    }
    // A time, as JavaScript keeps it: a whole number of milliseconds no larger than Number.MAX_SAFE_INTEGER.
    if cat.archived_at.is_some_and(|at| !(1..=9_007_199_254_740_991).contains(&at)) {
        return false;
    }
    if cat.lists.len() > LISTS_PER_CATEGORY_LIMIT {
        return false;
    }
    if let Some(ref scid) = cat.shared_category_id {
        if !is_uuid_lower(scid) || !cat.shared_category.as_ref().is_some_and(validate_shared_pin) {
            return false;
        }
        for l in &cat.lists {
            if l.shared_id.is_some() {
                let list_cat = l
                    .shared
                    .as_ref()
                    .and_then(|s| s.get("category"))
                    .and_then(|c| c.as_str());
                if list_cat != Some(scid.as_str()) {
                    return false;
                }
            }
        }
    } else {
        for l in &cat.lists {
            if l.shared
                .as_ref()
                .and_then(|s| s.get("category"))
                .is_some_and(|v| !v.is_null())
            {
                return false;
            }
        }
    }
    true
}

pub fn validate_category(cat: &Category, seen: &mut HashSet<String>) -> bool {
    if !is_valid_id(&cat.id) || !seen.insert(cat.id.clone()) || !validate_category_header(cat) {
        return false;
    }
    for list in &cat.lists {
        if !validate_list(list, seen) {
            return false;
        }
    }
    true
}

fn validate_category_ref<'a>(cat: &'a Category, seen: &mut SeenIds<'a>) -> bool {
    if !is_valid_id(&cat.id) || !seen.insert_ref(&cat.id) || !validate_category_header(cat) {
        return false;
    }
    for list in &cat.lists {
        if !validate_list_ref(list, seen) {
            return false;
        }
    }
    true
}

fn validate_category_owned(cat: &Category, seen: &mut SeenIds<'_>) -> bool {
    if !is_valid_id(&cat.id) || !seen.insert_owned(cat.id.clone()) || !validate_category_header(cat) {
        return false;
    }
    for list in &cat.lists {
        if !validate_list_owned(list, seen) {
            return false;
        }
    }
    true
}

pub fn validate_state(workspace: &Workspace) -> bool {
    if workspace.version < 1 || workspace.version > WORKSPACE_VERSION {
        return false;
    }
    if workspace.categories.len() > CATEGORY_LIMIT {
        return false;
    }
    if let Some(updated_at) = workspace.extra.get("updatedAt") {
        if !updated_at
            .as_i64()
            .is_some_and(|at| (1..=9_007_199_254_740_991).contains(&at))
        {
            return false;
        }
    }
    let mut personal_open = 0usize;
    for cat in &workspace.categories {
        for list in &cat.lists {
            if !is_shared_list(list) {
                personal_open += list.tasks.iter().filter(|t| !t.done).count();
                if personal_open > TOTAL_ITEM_LIMIT {
                    return false;
                }
            }
        }
    }
    let id_count: usize = workspace
        .categories
        .iter()
        .map(|c| 1 + c.lists.iter().map(|l| 1 + l.tasks.len()).sum::<usize>())
        .sum();
    let mut seen = SeenIds::with_capacity(id_count);
    for cat in &workspace.categories {
        if !validate_category_ref(cat, &mut seen) {
            return false;
        }
    }
    if workspace.trash.is_empty() {
        return true;
    }
    let mut trash_counts: HashMap<Option<&str>, usize> = HashMap::new();
    for entry in &workspace.trash {
        let cnt = trash_counts.entry(entry.shared.as_deref()).or_insert(0);
        *cnt += 1;
        if *cnt > TRASH_LIMIT {
            return false;
        }
        if let Some(del) = entry.deleted {
            if del <= 0 || del > 9_007_199_254_740_991 {
                return false;
            }
        }
        if entry.shared.is_some() && entry.kind != "task" {
            return false;
        }
        if let Some(ref rep) = entry.replaced {
            if entry.kind != "task"
                || !rep.get("id").is_some_and(|v| v.is_string())
                || !matches!(rep.get("field").and_then(|v| v.as_str()), Some("title" | "details"))
            {
                return false;
            }
        }
        match entry.kind.as_str() {
            "category" => {
                let Ok(cat) = serde_json::from_value::<Category>(entry.entity.clone()) else {
                    return false;
                };
                if !validate_category_owned(&cat, &mut seen) {
                    return false;
                }
            }
            "list" => {
                if entry.category_id.is_none() {
                    return false;
                }
                let Ok(list) = serde_json::from_value::<List>(entry.entity.clone()) else {
                    return false;
                };
                if !validate_list_owned(&list, &mut seen) {
                    return false;
                }
            }
            "task" => {
                if entry.category_id.is_none() || entry.list_id.is_none() {
                    return false;
                }
                let Ok(item) = serde_json::from_value::<Item>(entry.entity.clone()) else {
                    return false;
                };
                let root_id = item.id.clone();
                if !validate_item_owned(&item, true, &mut seen) {
                    return false;
                }
                if let Some(ref children) = entry.children {
                    for child in children {
                        if child.parent_id.as_deref() != Some(root_id.as_str()) {
                            return false;
                        }
                        if !validate_item_ref(child, false, &mut seen) {
                            return false;
                        }
                    }
                }
            }
            _ => return false,
        }
    }
    true
}

pub fn assert_workspace_limits(workspace: &Workspace) -> CoreResult<()> {
    if workspace.categories.len() > CATEGORY_LIMIT {
        return Err(CoreError::workspace_limit(WorkspaceLimitDetail {
            message: format!("You can have up to {CATEGORY_LIMIT} categories."),
            code: Some("categories".to_string()),
            shared: None,
            list_id: None,
            list_name: None,
            shared_list: None,
            category_name: None,
        }));
    }
    let mut personal_open = 0usize;
    for cat in &workspace.categories {
        if cat.lists.len() > LISTS_PER_CATEGORY_LIMIT {
            return Err(CoreError::workspace_limit(WorkspaceLimitDetail {
                message: format!("“{}” can have up to {LISTS_PER_CATEGORY_LIMIT} lists.", cat.name),
                code: Some("lists".to_string()),
                shared: None,
                list_id: None,
                list_name: None,
                    shared_list: None,
                category_name: Some(cat.name.clone()),
            }));
        }
        for list in &cat.lists {
            let shared = is_shared_list(list);
            let count = if shared {
                list.tasks.len()
            } else {
                list.tasks.iter().filter(|t| !t.done).count()
            };
            if count > LIST_ITEM_LIMIT {
                let message = if shared {
                    format!(
                        "“{}” is shared and can have up to {LIST_ITEM_LIMIT} tasks and notes, completed tasks included. Delete some to make room.",
                        list.name
                    )
                } else {
                    format!(
                        "“{}” can have up to {LIST_ITEM_LIMIT} open tasks and notes. Complete, move or delete some to make room.",
                        list.name
                    )
                };
                return Err(CoreError::workspace_limit(WorkspaceLimitDetail {
                    message,
                    code: Some("list".to_string()),
                    shared: list.shared_id.clone(),
                    list_id: Some(list.id.clone()),
                    list_name: Some(list.name.clone()),
                    shared_list: Some(shared),
                    category_name: None,
                }));
            }
            if !shared {
                personal_open += count;
            }
        }
    }
    if personal_open > TOTAL_ITEM_LIMIT {
        return Err(CoreError::workspace_limit(WorkspaceLimitDetail {
            message: "Noticas can hold up to 2,000 open tasks and notes. Complete or delete some to make room.".to_string(),
            code: Some("total".to_string()),
            shared: None,
            list_id: None,
            list_name: None,
            shared_list: None,
            category_name: None,
        }));
    }
    let has_shared = workspace
        .categories
        .iter()
        .any(|c| is_shared_category(c) || c.lists.iter().any(is_shared_list))
        || workspace.trash.iter().any(|e| e.shared.is_some());
    if !has_shared {
        if !personal_fits_fast_bound(workspace)
            && crate::backup::serialized_backup_len(workspace)? > MAX_WORKSPACE_BYTES
        {
            return Err(CoreError::workspace_limit(WorkspaceLimitDetail::size()));
        }
        return Ok(());
    }
    let (personal, shared_lists) = split_board(workspace);
    if !personal_fits_fast_bound(&personal)
        && crate::backup::serialized_backup_len(&personal)? > MAX_WORKSPACE_BYTES
    {
        return Err(CoreError::workspace_limit(WorkspaceLimitDetail::size()));
    }
    for (sid, list) in &shared_lists {
        let content = crate::shared_list::shared_list_content(list, &workspace.trash);
        let bytes = serde_json::to_string(&content)
            .map_err(|e| CoreError::InvalidInput(e.to_string()))?
            .len();
        if bytes > crate::shared_crypto::MAX_SHARED_LIST_BYTES {
            return Err(CoreError::workspace_limit(
                WorkspaceLimitDetail::shared_list_size(Some(sid.clone())),
            ));
        }
    }
    Ok(())
}

/// Conservative upper bound on `serialized_backup_len(workspace)`.
/// Returns `true` only when the exact serialized backup length is mathematically guaranteed to be
/// `<= MAX_WORKSPACE_BYTES`. Any unknown `extra` fields, non-empty `trash`, or `at` maps fall back
/// to `false` so exact `serialized_backup_len` is used.
fn personal_fits_fast_bound(workspace: &Workspace) -> bool {
    if !workspace.extra.is_empty() || !workspace.trash.is_empty() {
        return false;
    }
    // Backup envelope + Workspace top-level fields + selectedId.
    let mut upper: usize = 512 + workspace.selected_id.as_deref().map_or(0, |s| s.len() * 6);
    for cat in &workspace.categories {
        if !cat.extra.is_empty() || cat.shared_category.is_some() || cat.sharing.is_some() {
            return false;
        }
        upper = upper.saturating_add(
            256 + cat.id.len() * 6
                + cat.name.len() * 6
                + cat.icon.as_deref().map_or(0, |s| s.len() * 6),
        );
        for list in &cat.lists {
            if !list.extra.is_empty()
                || list.shared.is_some()
                || list.sharing.is_some()
                || list.reminders.is_some()
            {
                return false;
            }
            upper = upper.saturating_add(256 + list.id.len() * 6 + list.name.len() * 6);
            for item in &list.tasks {
                if !item.extra.is_empty() || item.at.is_some() {
                    return false;
                }
                upper = upper.saturating_add(
                    320 + item.id.len() * 6
                        + item.title.len() * 6
                        + item.details.len() * 6
                        + item.parent_id.as_deref().map_or(0, |s| s.len() * 6)
                        + item.images.as_ref().map_or(0, |v| v.len() * 256)
                        + item.reminder.as_ref().map_or(0, |_| 256),
                );
                if upper > MAX_WORKSPACE_BYTES {
                    return false;
                }
            }
        }
    }
    upper <= MAX_WORKSPACE_BYTES
}

/// Drops expired trash, enforces 200-per-scope cap, and greedily sheds oldest trash entries to fit `MAX_WORKSPACE_BYTES` / `MAX_SHARED_LIST_BYTES`.
pub fn fit_workspace_limits(workspace: &mut Workspace, now_ms: i64) -> CoreResult<Vec<TrashEntry>> {
    if !workspace.trash.is_empty() {
        // 1. Filter expired and cap per shared scope to last TRASH_LIMIT
        let mut buckets: HashMap<Option<String>, Vec<usize>> = HashMap::new();
        for (idx, entry) in workspace.trash.iter().enumerate() {
            if !trash_expired(entry, now_ms) {
                buckets.entry(entry.shared.clone()).or_default().push(idx);
            }
        }
        let mut keep = HashSet::new();
        for indices in buckets.values() {
            let start = indices.len().saturating_sub(TRASH_LIMIT);
            for &idx in &indices[start..] {
                keep.insert(idx);
            }
        }
        if keep.len() < workspace.trash.len() {
            let mut new_trash = Vec::with_capacity(keep.len());
            for (idx, entry) in workspace.trash.drain(..).enumerate() {
                if keep.contains(&idx) {
                    new_trash.push(entry);
                }
            }
            workspace.trash = new_trash;
        }
    }

    let mut dropped_for_size = Vec::new();
    loop {
        match assert_workspace_limits(workspace) {
            Ok(()) => return Ok(dropped_for_size),
            Err(CoreError::WorkspaceLimit(ref d))
                if d.code.as_deref() == Some("size") || d.code.as_deref() == Some("shared-size") =>
            {
                let target_shared = d.shared.clone();
                let has_any = workspace.trash.iter().any(|e| e.shared == target_shared);
                if !has_any {
                    return Err(CoreError::WorkspaceLimit(d.clone()));
                }
                let (personal, shared_lists) = split_board(workspace);
                let (current_bytes, limit_bytes) = if let Some(ref sid) = target_shared {
                    let bytes = shared_lists
                        .get(sid)
                        .map(|list| {
                            let content =
                                crate::shared_list::shared_list_content(list, &workspace.trash);
                            serde_json::to_string(&content)
                                .map(|s| s.len())
                                .unwrap_or(0)
                        })
                        .unwrap_or(0);
                    (bytes, crate::shared_crypto::MAX_SHARED_LIST_BYTES)
                } else {
                    (
                        crate::backup::serialized_backup_len(&personal)?,
                        MAX_WORKSPACE_BYTES,
                    )
                };
                let mut excess = current_bytes.saturating_sub(limit_bytes) as isize;
                let mut dropped_any = false;
                let mut remaining = Vec::with_capacity(workspace.trash.len());
                for entry in workspace.trash.drain(..) {
                    if (!dropped_any || excess > 0) && entry.shared == target_shared {
                        let entry_bytes =
                            serde_json::to_string(&entry).map(|s| s.len()).unwrap_or(0) as isize + 1;
                        excess -= entry_bytes;
                        dropped_any = true;
                        dropped_for_size.push(entry);
                    } else {
                        remaining.push(entry);
                    }
                }
                workspace.trash = remaining;
            }
            Err(e) => return Err(e),
        }
    }
}

pub fn normalize_workspace(mut workspace: Workspace) -> CoreResult<Workspace> {
    if workspace.version > WORKSPACE_VERSION {
        return Err(CoreError::NewerWorkspace);
    }
    if !workspace
        .selected_id
        .as_deref()
        .is_some_and(|sid| workspace.categories.iter().any(|c| c.id == sid))
    {
        workspace.selected_id = workspace.categories.first().map(|c| c.id.clone());
    }
    // TEMPORARY: lists once were for tasks or for notes (convert_workspace_notes_lists).
    convert_workspace_notes_lists(&mut workspace);
    assert_workspace_limits(&workspace)?;
    if !validate_state(&workspace) {
        return Err(CoreError::InvalidInput("Invalid workspace state.".to_string()));
    }
    Ok(workspace)
}

pub(super) fn check_item_limits(title: &str, details: &str, notes: bool) -> CoreResult<()> {
    if utf16_len(title) > TITLE_LIMIT || utf16_len(details) > DETAILS_LIMIT {
        return Err(CoreError::InvalidInput(if notes {
            "Write a note of up to 10,000 characters, with a title of up to 1,024.".to_string()
        } else {
            "Add a title (up to 1,024 characters) and details (up to 10,000 characters)."
                .to_string()
        }));
    }
    Ok(())
}
