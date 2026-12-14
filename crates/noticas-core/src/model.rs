use crate::crypto::{
    is_account_public_key, is_b64url_chars, is_uuid_lower, trusted_time, MAX_WORKSPACE_BYTES,
};
use crate::error::{CoreError, CoreResult, WorkspaceLimitDetail};
use crate::reminders::{
    is_valid_date, is_valid_id, is_valid_reminder, is_valid_time, later_reminder, next_reminder,
    normalize_reminder, own_reminder, series_reminder, Reminder, DEFAULT_REMINDER_TIME,
};
use crate::seeded::{random_uuid, starter_image, ImageRef, SeededWords};
use crate::shared_crypto::is_epoch;
use crate::unicode_tables::{
    is_emoji_modifier, is_extended_pictographic, is_js_whitespace, is_regional_indicator, js_trim,
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};
use unicode_normalization::UnicodeNormalization;
use unicode_segmentation::UnicodeSegmentation;

pub const WORKSPACE_VERSION: u64 = 7;
pub const CATEGORY_NAME_LIMIT: usize = 24;
pub const LIST_NAME_LIMIT: usize = 40;
pub const TITLE_LIMIT: usize = 1024;
pub const DETAILS_LIMIT: usize = 10_000;
pub const CATEGORY_LIMIT: usize = 25;
pub const LISTS_PER_CATEGORY_LIMIT: usize = 30;
pub const LIST_ITEM_LIMIT: usize = 500;
pub const TOTAL_ITEM_LIMIT: usize = 2000;
pub const TRASH_LIMIT: usize = 200;
pub const TRASH_DAYS: i64 = 30;
pub const TRASH_KEPT_MS: i64 = TRASH_DAYS * 24 * 60 * 60 * 1000;
pub const MAX_IMAGES_PER_ITEM: usize = 10;

pub const CATEGORY_ICONS: &[&str] = &[
    "home", "briefcase", "cart", "book", "idea", "star", "heart", "suitcase", "car", "dumbbell",
    "food", "coffee", "music", "camera", "film", "game", "gift", "money", "school", "code",
    "palette", "leaf", "paw", "wrench", "calendar", "people", "health", "flag", "mail", "plane",
    "globe", "mountain", "umbrella", "bike", "ball", "pill", "phone", "chat", "tag", "chart",
    "target", "clipboard", "pencil", "lock", "key", "cloud", "folder",
];

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct Workspace {
    pub version: u64,
    pub categories: Vec<Category>,
    #[serde(rename = "selectedId")]
    pub selected_id: Option<String>,
    pub haptics: bool,
    pub trash: Vec<TrashEntry>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct Category {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    pub lists: Vec<List>,
    #[serde(rename = "sharedCategoryId", skip_serializing_if = "Option::is_none")]
    pub shared_category_id: Option<String>,
    #[serde(rename = "sharedCategory", skip_serializing_if = "Option::is_none")]
    pub shared_category: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sharing: Option<Value>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct List {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(rename = "sortOrder", skip_serializing_if = "Option::is_none")]
    pub sort_order: Option<String>,
    pub tasks: Vec<Item>,
    #[serde(rename = "sharedId", skip_serializing_if = "Option::is_none")]
    pub shared_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shared: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reminders: Option<Map<String, Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sharing: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unavailable: Option<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct Item {
    pub id: String,
    pub title: String,
    pub details: String,
    pub done: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub created: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub edited: Option<i64>,
    #[serde(rename = "completedOrder", skip_serializing_if = "Option::is_none")]
    pub completed_order: Option<i64>,
    #[serde(rename = "parentId", skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reminder: Option<Reminder>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub images: Option<Vec<ImageRef>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub at: Option<Map<String, Value>>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct TrashEntry {
    pub kind: String,
    pub entity: Value,
    pub index: usize,
    #[serde(rename = "categoryId", skip_serializing_if = "Option::is_none")]
    pub category_id: Option<String>,
    #[serde(rename = "listId", skip_serializing_if = "Option::is_none")]
    pub list_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub children: Option<Vec<Item>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub deleted: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shared: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub replaced: Option<Value>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

pub fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// Slices `text` at a grapheme cluster boundary whose cumulative UTF-16 length is `<= limit` (matching `model.js:safeCut`).
pub fn safe_cut_utf16(text: &str, limit: usize) -> usize {
    let total = utf16_len(text);
    if total <= limit {
        return total;
    }
    let mut end = 0usize;
    let mut pos = 0usize;
    for g in text.graphemes(true) {
        let next = pos + utf16_len(g);
        if next > limit {
            break;
        }
        end = next;
        pos = next;
    }
    if end > 0 {
        return end;
    }
    // Fallback: avoid splitting a UTF-16 surrogate pair
    let units: Vec<u16> = text.encode_utf16().collect();
    if limit > 0 && limit <= units.len() && (0xD800..=0xDBFF).contains(&units[limit - 1]) {
        limit - 1
    } else {
        limit.min(units.len())
    }
}

pub fn slice_utf16(text: &str, start_u16: usize, end_u16: usize) -> String {
    let units: Vec<u16> = text.encode_utf16().collect();
    let s = start_u16.min(units.len());
    let e = end_u16.min(units.len()).max(s);
    String::from_utf16_lossy(&units[s..e])
}

pub fn truncate_utf16(text: &str, limit: usize) -> String {
    if utf16_len(text) <= limit {
        return text.to_string();
    }
    let cut = safe_cut_utf16(text, limit);
    slice_utf16(text, 0, cut)
}

pub fn one_line(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let chars: Vec<char> = text.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let mut j = i;
        let mut has_newline = false;
        while j < chars.len() && is_js_whitespace(chars[j]) {
            if chars[j] == '\r' || chars[j] == '\n' {
                has_newline = true;
            }
            j += 1;
        }
        if has_newline {
            out.push(' ');
            i = j;
        } else {
            out.push(chars[i]);
            i += 1;
        }
    }
    js_trim(&out).to_string()
}

fn match_emoji_unit(chars: &[char], idx: usize) -> Option<usize> {
    let n = chars.len();
    if idx >= n {
        return None;
    }
    let c = chars[idx];
    // 1. \p{RI}+
    if is_regional_indicator(c) {
        let mut j = idx + 1;
        while j < n && is_regional_indicator(chars[j]) {
            j += 1;
        }
        return Some(j);
    }
    // 2. [#*0-9]\uFE0F?\u20E3
    if matches!(c, '#' | '*' | '0'..='9') {
        let mut j = idx + 1;
        if j < n && chars[j] == '\u{FE0F}' {
            j += 1;
        }
        if j < n && chars[j] == '\u{20E3}' {
            return Some(j + 1);
        }
    }
    // 3. (?:(?![©®™])\p{Extended_Pictographic}|[©®™]\uFE0F)(?:[\uFE0E\uFE0F]|\p{Emoji_Modifier}|[\u{E0020}-\u{E007E}]+\u{E007F})*
    let mut j = if matches!(c, '\u{00A9}' | '\u{00AE}' | '\u{2122}') {
        if idx + 1 < n && chars[idx + 1] == '\u{FE0F}' {
            idx + 2
        } else {
            return None;
        }
    } else if is_extended_pictographic(c) {
        idx + 1
    } else {
        return None;
    };

    loop {
        if j < n && (chars[j] == '\u{FE0E}' || chars[j] == '\u{FE0F}' || is_emoji_modifier(chars[j])) {
            j += 1;
            continue;
        }
        if j < n && ('\u{E0020}'..='\u{E007E}').contains(&chars[j]) {
            let mut k = j;
            while k < n && ('\u{E0020}'..='\u{E007E}').contains(&chars[k]) {
                k += 1;
            }
            if k < n && chars[k] == '\u{E007F}' {
                j = k + 1;
                continue;
            }
        }
        break;
    }
    Some(j)
}

/// Exact port of `packages/core/src/model.js:stripEmojis`.
pub fn strip_emojis(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let n = chars.len();
    let mut stripped = String::with_capacity(text.len());
    let mut i = 0;
    while i < n {
        if let Some(mut j) = match_emoji_unit(&chars, i) {
            // Consume ZWJ chains: (?:\u200D<emoji_unit>)*
            while j < n && chars[j] == '\u{200D}' {
                if let Some(next_j) = match_emoji_unit(&chars, j + 1) {
                    j = next_j;
                } else {
                    break;
                }
            }
            i = j;
        } else if matches!(chars[i], '\u{FE0E}' | '\u{FE0F}' | '\u{200D}') {
            i += 1;
        } else {
            stripped.push(chars[i]);
            i += 1;
        }
    }
    // Collapse whitespace runs to single ASCII space & trim
    let mut out = String::with_capacity(stripped.len());
    let mut in_space = false;
    for c in js_trim(&stripped).chars() {
        if is_js_whitespace(c) {
            if !in_space {
                out.push(' ');
                in_space = true;
            }
        } else {
            out.push(c);
            in_space = false;
        }
    }
    out
}

pub fn has_list_title_text(name: &str) -> bool {
    !strip_emojis(name).is_empty()
}

pub fn list_tab_label(name: &str) -> String {
    let s = strip_emojis(name);
    if s.is_empty() {
        js_trim(name).to_string()
    } else {
        s
    }
}

pub fn normalize_search_query(query: &str) -> String {
    let term: String = js_trim(query).nfc().collect();
    if term.graphemes(true).count() < 2 {
        String::new()
    } else {
        term
    }
}

pub fn is_notes_list(list: &List) -> bool {
    list.kind.as_deref() == Some("notes")
}

pub fn is_shared_list(list: &List) -> bool {
    list.shared_id.is_some()
}

pub fn in_shared_category(list: &List) -> bool {
    is_shared_list(list)
        && list
            .shared
            .as_ref()
            .and_then(|s| s.get("category"))
            .and_then(|v| v.as_str())
            .is_some()
}

pub fn is_shared_category(cat: &Category) -> bool {
    cat.shared_category_id.is_some()
}

pub fn task_children<'a>(tasks: &'a [Item], parent_id: &str) -> Vec<&'a Item> {
    tasks
        .iter()
        .filter(|t| t.parent_id.as_deref() == Some(parent_id))
        .collect()
}

pub fn split_board(board: &Workspace) -> (Workspace, HashMap<String, List>) {
    let mut lists_out = HashMap::new();
    let mut ws = board.clone();
    for cat in &mut ws.categories {
        for list in &mut cat.lists {
            if !is_shared_list(list) {
                continue;
            }
            if list.unavailable.is_some() {
                list.tasks = Vec::new();
                list.unavailable = None;
                continue;
            }
            if let Some(ref sid) = list.shared_id {
                lists_out.insert(sid.clone(), list.clone());
            }
            let mut rems = serde_json::Map::new();
            for t in &list.tasks {
                if !t.done {
                    if let Some(ref r) = t.reminder {
                        let own = own_reminder(r);
                        if let Ok(v) = serde_json::to_value(&own) {
                            rems.insert(t.id.clone(), v);
                        }
                    }
                }
            }
            list.reminders = if rems.is_empty() { None } else { Some(rems) };
            list.tasks = Vec::new();
            list.unavailable = None;
        }
    }
    ws.trash.retain(|e| e.shared.is_none());
    stamp_version(&mut ws);
    (ws, lists_out)
}

pub fn sort_order_of(list: &List) -> &'static str {
    match list.sort_order.as_deref() {
        Some("name") => "name",
        Some("reminder") if !is_notes_list(list) => "reminder",
        _ => "manual",
    }
}

pub fn item_name(item: &Item) -> String {
    if !item.title.is_empty() {
        return item.title.clone();
    }
    let first = js_trim(&item.details)
        .split('\n')
        .next()
        .map(js_trim)
        .unwrap_or("");
    if !first.is_empty() {
        return first.to_string();
    }
    if item.images.as_ref().is_some_and(|v| !v.is_empty()) {
        return "Image".to_string();
    }
    String::new()
}

pub fn has_images(workspace: &Workspace) -> bool {
    for cat in &workspace.categories {
        for list in &cat.lists {
            for task in &list.tasks {
                if task.images.as_ref().is_some_and(|v| !v.is_empty()) {
                    return true;
                }
            }
        }
    }
    for entry in &workspace.trash {
        if trash_entry_has_images(entry) {
            return true;
        }
    }
    false
}

fn trash_entry_has_images(entry: &TrashEntry) -> bool {
    match entry.kind.as_str() {
        "task" => {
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
                    .any(|c| c.images.as_ref().is_some_and(|v| !v.is_empty()))
                {
                    return true;
                }
            }
            false
        }
        "list" => entry
            .entity
            .get("tasks")
            .and_then(|v| v.as_array())
            .is_some_and(|tasks| {
                tasks.iter().any(|t| {
                    t.get("images")
                        .and_then(|v| v.as_array())
                        .is_some_and(|a| !a.is_empty())
                })
            }),
        "category" => entry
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
            }),
        _ => false,
    }
}

pub fn workspace_images(workspace: &Workspace) -> HashMap<String, ImageRef> {
    let mut map = HashMap::new();
    let mut add_items = |items: &[Item]| {
        for item in items {
            if let Some(ref imgs) = item.images {
                for img in imgs {
                    map.entry(img.id.clone()).or_insert_with(|| img.clone());
                }
            }
        }
    };
    for cat in &workspace.categories {
        for list in &cat.lists {
            add_items(&list.tasks);
        }
    }
    for entry in &workspace.trash {
        match entry.kind.as_str() {
            "task" => {
                if let Ok(item) = serde_json::from_value::<Item>(entry.entity.clone()) {
                    add_items(&[item]);
                }
                if let Some(ref children) = entry.children {
                    add_items(children);
                }
            }
            "list" => {
                if let Ok(list) = serde_json::from_value::<List>(entry.entity.clone()) {
                    add_items(&list.tasks);
                }
            }
            "category" => {
                if let Ok(cat) = serde_json::from_value::<Category>(entry.entity.clone()) {
                    for list in &cat.lists {
                        add_items(&list.tasks);
                    }
                }
            }
            _ => {}
        }
    }
    map
}

/// Exact port of `packages/core/src/model.js:stampVersion`.
pub fn stamp_version(workspace: &mut Workspace) {
    if workspace.categories.iter().any(is_shared_category) {
        workspace.version = 7;
        return;
    }
    let has_occurrence = workspace.categories.iter().any(|c| {
        c.lists.iter().any(|l| {
            l.tasks
                .iter()
                .any(|t| t.reminder.as_ref().and_then(|r| r.occurrence.as_ref()).is_some())
        })
    }) || workspace.trash.iter().any(|e| match e.kind.as_str() {
        "task" => {
            e.entity
                .get("reminder")
                .and_then(|r| r.get("occurrence"))
                .is_some_and(|v| !v.is_null())
                || e.children.as_ref().is_some_and(|ch| {
                    ch.iter()
                        .any(|c| c.reminder.as_ref().and_then(|r| r.occurrence.as_ref()).is_some())
                })
        }
        "list" => e
            .entity
            .get("tasks")
            .and_then(|t| t.as_array())
            .is_some_and(|tasks| {
                tasks.iter().any(|t| {
                    t.get("reminder")
                        .and_then(|r| r.get("occurrence"))
                        .is_some_and(|v| !v.is_null())
                })
            }),
        "category" => e
            .entity
            .get("lists")
            .and_then(|l| l.as_array())
            .is_some_and(|lists| {
                lists.iter().any(|l| {
                    l.get("tasks")
                        .and_then(|t| t.as_array())
                        .is_some_and(|tasks| {
                            tasks.iter().any(|t| {
                                t.get("reminder")
                                    .and_then(|r| r.get("occurrence"))
                                    .is_some_and(|v| !v.is_null())
                            })
                        })
                })
            }),
        _ => false,
    });
    if has_occurrence {
        workspace.version = 6;
        return;
    }

    let has_reminder_sort = workspace
        .categories
        .iter()
        .any(|c| c.lists.iter().any(|l| l.sort_order.as_deref() == Some("reminder")))
        || workspace.trash.iter().any(|e| match e.kind.as_str() {
            "list" => e.entity.get("sortOrder").and_then(|v| v.as_str()) == Some("reminder"),
            "category" => e
                .entity
                .get("lists")
                .and_then(|l| l.as_array())
                .is_some_and(|lists| {
                    lists
                        .iter()
                        .any(|l| l.get("sortOrder").and_then(|v| v.as_str()) == Some("reminder"))
                }),
            _ => false,
        });
    if has_reminder_sort {
        workspace.version = 5;
        return;
    }

    let mut personal_total = 0usize;
    let mut over_old_limit = false;
    for cat in &workspace.categories {
        for list in &cat.lists {
            if list.tasks.len() > LIST_ITEM_LIMIT {
                over_old_limit = true;
            }
            if !is_shared_list(list) {
                personal_total += list.tasks.len();
            }
        }
    }
    if personal_total > TOTAL_ITEM_LIMIT {
        over_old_limit = true;
    }
    if !over_old_limit {
        for e in &workspace.trash {
            match e.kind.as_str() {
                "list" => {
                    if e.entity
                        .get("tasks")
                        .and_then(|t| t.as_array())
                        .is_some_and(|a| a.len() > LIST_ITEM_LIMIT)
                    {
                        over_old_limit = true;
                        break;
                    }
                }
                "category" => {
                    if e.entity
                        .get("lists")
                        .and_then(|l| l.as_array())
                        .is_some_and(|lists| {
                            lists.iter().any(|l| {
                                l.get("tasks")
                                    .and_then(|t| t.as_array())
                                    .is_some_and(|a| a.len() > LIST_ITEM_LIMIT)
                            })
                        })
                    {
                        over_old_limit = true;
                        break;
                    }
                }
                _ => {}
            }
        }
    }
    if over_old_limit {
        workspace.version = 4;
        return;
    }
    if workspace
        .categories
        .iter()
        .any(|c| c.lists.iter().any(is_shared_list))
    {
        workspace.version = 3;
        return;
    }
    if has_images(workspace) {
        workspace.version = 2;
        return;
    }
    workspace.version = 1;
}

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

fn validate_item(item: &Item, allow_untitled: bool, seen: &mut HashSet<String>) -> bool {
    if !is_valid_id(&item.id) || !seen.insert(item.id.clone()) {
        return false;
    }
    if utf16_len(&item.title) > TITLE_LIMIT || utf16_len(&item.details) > DETAILS_LIMIT {
        return false;
    }
    if let Some(ref imgs) = item.images {
        if imgs.is_empty() || imgs.len() > MAX_IMAGES_PER_ITEM {
            return false;
        }
        let mut img_ids = HashSet::new();
        for img in imgs {
            if !is_valid_image_ref(img) || !img_ids.insert(img.id.as_str()) {
                return false;
            }
        }
    }
    let has_content = if allow_untitled {
        !js_trim(&item.title).is_empty()
            || !js_trim(&item.details).is_empty()
            || item.images.is_some()
    } else {
        !js_trim(&item.title).is_empty()
    };
    if !has_content {
        return false;
    }
    if let Some(c) = item.created {
        if c <= 0 {
            return false;
        }
    }
    if let Some(e) = item.edited {
        if e <= 0 {
            return false;
        }
    }
    if let Some(co) = item.completed_order {
        if co <= 0 {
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

pub fn validate_list(list: &List, seen: &mut HashSet<String>) -> bool {
    if !is_valid_id(&list.id) || !seen.insert(list.id.clone()) {
        return false;
    }
    if js_trim(&list.name).is_empty() || utf16_len(&list.name) > LIST_NAME_LIMIT {
        return false;
    }
    if let Some(ref k) = list.kind {
        if k != "notes" {
            return false;
        }
    }
    if let Some(ref s) = list.sort_order {
        if !matches!(s.as_str(), "manual" | "name" | "reminder") {
            return false;
        }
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
    let notes = is_notes_list(list);
    for task in &list.tasks {
        if !validate_item(task, notes, seen) {
            return false;
        }
    }
    true
}

pub fn validate_category(cat: &Category, seen: &mut HashSet<String>) -> bool {
    if !is_valid_id(&cat.id) || !seen.insert(cat.id.clone()) {
        return false;
    }
    if js_trim(&cat.name).is_empty() || utf16_len(&cat.name) > CATEGORY_NAME_LIMIT {
        return false;
    }
    if let Some(ref icon) = cat.icon {
        if !is_valid_icon(icon) {
            return false;
        }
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
    for list in &cat.lists {
        if !validate_list(list, seen) {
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
    let mut seen = HashSet::new();
    for cat in &workspace.categories {
        if !validate_category(cat, &mut seen) {
            return false;
        }
    }
    let mut trash_counts: HashMap<Option<&str>, usize> = HashMap::new();
    for entry in &workspace.trash {
        let cnt = trash_counts.entry(entry.shared.as_deref()).or_insert(0);
        *cnt += 1;
        if *cnt > TRASH_LIMIT {
            return false;
        }
        if let Some(del) = entry.deleted {
            if del <= 0 {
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
                if !validate_category(&cat, &mut seen) {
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
                if !validate_list(&list, &mut seen) {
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
                if !validate_item(&item, true, &mut seen) {
                    return false;
                }
                if let Some(ref children) = entry.children {
                    for child in children {
                        if child.parent_id.as_deref() != Some(root_id.as_str()) {
                            return false;
                        }
                        if !validate_item(child, false, &mut seen) {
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
        return Err(CoreError::WorkspaceLimit(WorkspaceLimitDetail {
            message: format!("You can have up to {CATEGORY_LIMIT} categories."),
            code: Some("categories".to_string()),
            shared: None,
            list_id: None,
            list_name: None,
            notes: None,
            shared_list: None,
            category_name: None,
        }));
    }
    let mut personal_open = 0usize;
    for cat in &workspace.categories {
        if cat.lists.len() > LISTS_PER_CATEGORY_LIMIT {
            return Err(CoreError::WorkspaceLimit(WorkspaceLimitDetail {
                message: format!("“{}” can have up to {LISTS_PER_CATEGORY_LIMIT} lists.", cat.name),
                code: Some("lists".to_string()),
                shared: None,
                list_id: None,
                list_name: None,
                notes: None,
                shared_list: None,
                category_name: Some(cat.name.clone()),
            }));
        }
        for list in &cat.lists {
            let shared = is_shared_list(list);
            let notes = is_notes_list(list);
            let count = if shared {
                list.tasks.len()
            } else {
                list.tasks.iter().filter(|t| !t.done).count()
            };
            if count > LIST_ITEM_LIMIT {
                let message = if shared && notes {
                    format!(
                        "“{}” is shared and can have up to {LIST_ITEM_LIMIT} notes. Delete some to make room.",
                        list.name
                    )
                } else if shared {
                    format!(
                        "“{}” is shared and can have up to {LIST_ITEM_LIMIT} tasks, completed ones included. Delete some of its completed tasks to make room.",
                        list.name
                    )
                } else if notes {
                    format!(
                        "“{}” can have up to {LIST_ITEM_LIMIT} notes. Move or delete some to make room.",
                        list.name
                    )
                } else {
                    format!(
                        "“{}” can have up to {LIST_ITEM_LIMIT} open tasks. Complete, move or delete some to make room.",
                        list.name
                    )
                };
                return Err(CoreError::WorkspaceLimit(WorkspaceLimitDetail {
                    message,
                    code: Some("list".to_string()),
                    shared: list.shared_id.clone(),
                    list_id: Some(list.id.clone()),
                    list_name: Some(list.name.clone()),
                    notes: Some(notes),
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
        return Err(CoreError::WorkspaceLimit(WorkspaceLimitDetail {
            message: "Noticas can hold up to 2,000 open tasks and notes. Complete or delete some to make room.".to_string(),
            code: Some("total".to_string()),
            shared: None,
            list_id: None,
            list_name: None,
            notes: None,
            shared_list: None,
            category_name: None,
        }));
    }
    let (personal, shared_lists) = split_board(workspace);
    if crate::backup::serialized_backup_len(&personal)? > MAX_WORKSPACE_BYTES {
        return Err(CoreError::WorkspaceLimit(WorkspaceLimitDetail::size()));
    }
    for (sid, list) in &shared_lists {
        let content = crate::shared_list::shared_list_content(list, &workspace.trash);
        let bytes = serde_json::to_string(&content)
            .map_err(|e| CoreError::InvalidInput(e.to_string()))?
            .len();
        if bytes > crate::shared_crypto::MAX_SHARED_LIST_BYTES {
            return Err(CoreError::WorkspaceLimit(
                WorkspaceLimitDetail::shared_list_size(Some(sid.clone())),
            ));
        }
    }
    Ok(())
}

/// Drops expired trash, enforces 200-per-scope cap, and greedily sheds oldest trash entries to fit `MAX_WORKSPACE_BYTES` / `MAX_SHARED_LIST_BYTES`.
pub fn fit_workspace_limits(workspace: &mut Workspace, now_ms: i64) -> CoreResult<Vec<TrashEntry>> {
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
    let mut new_trash = Vec::with_capacity(keep.len());
    for (idx, entry) in workspace.trash.drain(..).enumerate() {
        if keep.contains(&idx) {
            new_trash.push(entry);
        }
    }
    workspace.trash = new_trash;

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
    assert_workspace_limits(&workspace)?;
    if !validate_state(&workspace) {
        return Err(CoreError::InvalidInput("Invalid workspace state.".to_string()));
    }
    Ok(workspace)
}

/// Exact port of `packages/core/src/model.js:initialState(owner)` preserving all 55 historical UUID draws!
pub fn initial_state(owner: Option<&str>) -> Workspace {
    let mut seeded = owner
        .filter(|s| !s.is_empty())
        .map(|o| SeededWords::new(&format!("noticas.starter.v1:{o}")));
    let mut id = || -> String {
        match seeded.as_mut() {
            Some(gen) => gen.next_uuid(),
            None => random_uuid(),
        }
    };

    // Draws 1..=9
    let personal = id();
    let personal_todo = id();
    let shopping = id();
    let work = id();
    let work_todo = id();
    let _6 = id();
    let _7 = id();
    let _8 = id();
    let _9 = id();
    // Draw 10
    let personal_notes_id = id();
    // Draws 11..=15 (discarded historical lesson UUIDs)
    for _ in 0..5 {
        let _ = id();
    }
    // Draws 16..=19
    let tour = id();
    let tour_s1 = id();
    let tour_s2 = id();
    let tour_s3 = id();
    // Draw 20
    let work_notes_id = id();
    // Draws 21..=26
    let review = id();
    let review_s1 = id();
    let review_s2 = id();
    let review_s3 = id();
    let reply_sam = id();
    let order_charger = id();
    // Draws 27..=28
    let kickoff = id();
    let wifi = id();
    // Draw 29
    let flowers = id();
    // Draws 30..=38
    let cake = id();
    let cake_s1 = id();
    let cake_s2 = id();
    let cake_s3 = id();
    let cake_s4 = id();
    let cake_s5 = id();
    let bread = id();
    let beer = id();
    let pizzas = id();
    // Draw 39
    let sherlock = id();
    // Draws 40..=43
    let trip = id();
    let packing_id = id();
    let booking_id = id();
    let trip_notes_id = id();
    // Draws 44..=50
    let toiletries = id();
    let toil_s1 = id();
    let toil_s2 = id();
    let toil_s3 = id();
    let passport = id();
    let phone_charger = id();
    let travel_adapter = id();
    // Draws 51..=53
    let flights = id();
    let hotel = id();
    let airport = id();
    // Draws 54..=55
    let flight_details = id();
    let hotel_miramar = id();

    let mk_task = |tid: String, title: &str, parent_id: Option<&str>| Item {
        id: tid,
        title: title.to_string(),
        details: String::new(),
        done: false,
        created: None,
        edited: None,
        completed_order: None,
        parent_id: parent_id.map(|s| s.to_string()),
        reminder: None,
        images: None,
        at: None,
        ..Default::default()
    };
    let mk_note = |nid: String, title: &str, details: &str, images: Option<Vec<ImageRef>>| Item {
        id: nid,
        title: title.to_string(),
        details: details.to_string(),
        done: false,
        created: None,
        edited: None,
        completed_order: None,
        parent_id: None,
        reminder: None,
        images,
        at: None,
        ..Default::default()
    };

    let mut ws = Workspace {
        version: 2,
        categories: vec![
            Category {
                id: personal.clone(),
                name: "Personal".to_string(),
                icon: Some("home".to_string()),
                lists: vec![
                    List {
                        id: personal_todo,
                        name: "Tasks".to_string(),
                        kind: None,
                        sort_order: None,
                        tasks: vec![
                            mk_task(tour.clone(), "Tick this task to mark it as completed", None),
                            mk_task(tour_s1, "Drag and drop any list or task to reorder it", Some(&tour)),
                            mk_task(tour_s2, "Add reminders or images to any task or note", Some(&tour)),
                            mk_task(tour_s3, "Delete these when you’re done", Some(&tour)),
                        ],
                        shared_id: None,
                        shared: None,
                        reminders: None,
                        sharing: None,
                        unavailable: None,
                        ..Default::default()
                    },
                    List {
                        id: shopping,
                        name: "Shopping List".to_string(),
                        kind: None,
                        sort_order: None,
                        tasks: vec![
                            mk_task(cake.clone(), "Cake", None),
                            mk_task(cake_s1, "Flour", Some(&cake)),
                            mk_task(cake_s2, "Sugar", Some(&cake)),
                            mk_task(cake_s3, "Milk", Some(&cake)),
                            mk_task(cake_s4, "Eggs", Some(&cake)),
                            mk_task(cake_s5, "Chocolate", Some(&cake)),
                            mk_task(bread, "Bread", None),
                            mk_task(beer, "Beer", None),
                            mk_task(pizzas, "Pizzas", None),
                        ],
                        shared_id: None,
                        shared: None,
                        reminders: None,
                        sharing: None,
                        unavailable: None,
                        ..Default::default()
                    },
                    List {
                        id: personal_notes_id,
                        name: "Notes".to_string(),
                        kind: Some("notes".to_string()),
                        sort_order: None,
                        tasks: vec![
                            mk_note(sherlock, "Sherlock Holmes address", "221B Baker Street, London", None),
                            mk_note(
                                flowers,
                                "Grandma’s favourite flowers",
                                "Michaelmas daisy",
                                Some(vec![starter_image(owner)]),
                            ),
                        ],
                        shared_id: None,
                        shared: None,
                        reminders: None,
                        sharing: None,
                        unavailable: None,
                        ..Default::default()
                    },
                ],
                shared_category_id: None,
                shared_category: None,
                sharing: None,
                ..Default::default()
            },
            Category {
                id: work,
                name: "Work".to_string(),
                icon: Some("briefcase".to_string()),
                lists: vec![
                    List {
                        id: work_todo,
                        name: "Tasks".to_string(),
                        kind: None,
                        sort_order: None,
                        tasks: vec![
                            mk_task(review.clone(), "Prepare the quarterly review", None),
                            mk_task(review_s1, "Gather this quarter’s numbers", Some(&review)),
                            mk_task(review_s2, "Draft the slides", Some(&review)),
                            mk_task(review_s3, "Book a meeting room", Some(&review)),
                            mk_task(reply_sam, "Reply to Sam about the budget", None),
                            mk_task(order_charger, "Order a new laptop charger", None),
                        ],
                        shared_id: None,
                        shared: None,
                        reminders: None,
                        sharing: None,
                        unavailable: None,
                        ..Default::default()
                    },
                    List {
                        id: work_notes_id,
                        name: "Notes".to_string(),
                        kind: Some("notes".to_string()),
                        sort_order: None,
                        tasks: vec![
                            mk_note(
                                kickoff,
                                "Kickoff with the design team",
                                "- Launch moves to spring\n- Sam owns the budget\n- Next check-in on Thursday",
                                None,
                            ),
                            mk_note(
                                wifi,
                                "Visitor Wi-Fi",
                                "Network: Office-Guest\nThe password is on the reception desk.",
                                None,
                            ),
                        ],
                        shared_id: None,
                        shared: None,
                        reminders: None,
                        sharing: None,
                        unavailable: None,
                        ..Default::default()
                    },
                ],
                shared_category_id: None,
                shared_category: None,
                sharing: None,
                ..Default::default()
            },
            Category {
                id: trip,
                name: "Trip".to_string(),
                icon: Some("plane".to_string()),
                lists: vec![
                    List {
                        id: packing_id,
                        name: "Packing".to_string(),
                        kind: None,
                        sort_order: None,
                        tasks: vec![
                            mk_task(toiletries.clone(), "Toiletries", None),
                            mk_task(toil_s1, "Toothbrush", Some(&toiletries)),
                            mk_task(toil_s2, "Sunscreen", Some(&toiletries)),
                            mk_task(toil_s3, "Shampoo", Some(&toiletries)),
                            mk_task(passport, "Passport", None),
                            mk_task(phone_charger, "Phone charger", None),
                            mk_task(travel_adapter, "Travel adapter", None),
                        ],
                        shared_id: None,
                        shared: None,
                        reminders: None,
                        sharing: None,
                        unavailable: None,
                        ..Default::default()
                    },
                    List {
                        id: booking_id,
                        name: "To book".to_string(),
                        kind: None,
                        sort_order: None,
                        tasks: vec![
                            mk_task(flights, "Flights", None),
                            mk_task(hotel, "Hotel", None),
                            mk_task(airport, "Airport transfer", None),
                        ],
                        shared_id: None,
                        shared: None,
                        reminders: None,
                        sharing: None,
                        unavailable: None,
                        ..Default::default()
                    },
                    List {
                        id: trip_notes_id,
                        name: "Notes".to_string(),
                        kind: Some("notes".to_string()),
                        sort_order: None,
                        tasks: vec![
                            mk_note(
                                flight_details,
                                "Flight details",
                                "Flight NT 482, seat 14A\nCheck-in closes 45 minutes before departure.",
                                None,
                            ),
                            mk_note(
                                hotel_miramar,
                                "Hotel Miramar",
                                "12 Harbour Road\nCheck-in from 3 pm.",
                                None,
                            ),
                        ],
                        shared_id: None,
                        shared: None,
                        reminders: None,
                        sharing: None,
                        unavailable: None,
                        ..Default::default()
                    },
                ],
                shared_category_id: None,
                shared_category: None,
                sharing: None,
                ..Default::default()
            },
        ],
        selected_id: Some(personal),
        haptics: true,
        trash: Vec::new(),
        ..Default::default()
    };
    stamp_version(&mut ws);
    ws
}

pub struct GroupedTasks<'a> {
    pub active: Vec<&'a Item>,
    pub completed: Vec<&'a Item>,
    pub parents: HashMap<String, String>,
}

pub fn group_tasks(tasks: &[Item]) -> GroupedTasks<'_> {
    let active: Vec<&Item> = tasks.iter().filter(|t| !t.done).collect();
    let mut completed: Vec<&Item> = tasks.iter().filter(|t| t.done).collect();
    completed.sort_by(|a, b| b.completed_order.unwrap_or(0).cmp(&a.completed_order.unwrap_or(0)));
    let mut parents = HashMap::new();
    for section in [&active, &completed] {
        let mut root: Option<&str> = None;
        for task in section {
            if let Some(r) = root {
                if task.parent_id.as_deref() == Some(r) {
                    parents.insert(task.id.clone(), r.to_string());
                    continue;
                }
            }
            root = Some(task.id.as_str());
        }
    }
    GroupedTasks {
        active,
        completed,
        parents,
    }
}

pub fn sorted_task_groups<'a>(tasks: &'a [Item], sort_order: &str) -> GroupedTasks<'a> {
    let grouped = group_tasks(tasks);
    if sort_order == "manual" {
        return grouped;
    }
    // Group active tasks into (root, children) units and sort roots (and children within each root)
    let mut units: Vec<(&Item, Vec<&Item>)> = Vec::new();
    for task in &grouped.active {
        if grouped.parents.contains_key(&task.id) {
            if let Some(last) = units.last_mut() {
                last.1.push(*task);
            }
        } else {
            units.push((*task, Vec::new()));
        }
    }
    let cmp_items = |a: &Item, b: &Item| -> std::cmp::Ordering {
        if sort_order == "reminder" {
            match (&a.reminder, &b.reminder) {
                (Some(ra), Some(rb)) => reminder_key(ra)
                    .cmp(&reminder_key(rb))
                    .then_with(|| item_name(a).to_lowercase().cmp(&item_name(b).to_lowercase())),
                (Some(_), None) => std::cmp::Ordering::Less,
                (None, Some(_)) => std::cmp::Ordering::Greater,
                (None, None) => item_name(a).to_lowercase().cmp(&item_name(b).to_lowercase()),
            }
        } else {
            item_name(a).to_lowercase().cmp(&item_name(b).to_lowercase())
        }
    };
    units.sort_by(|(a, _), (b, _)| cmp_items(a, b));
    let mut active = Vec::with_capacity(grouped.active.len());
    for (root, mut subs) in units {
        subs.sort_by(|a, b| cmp_items(a, b));
        active.push(root);
        active.extend(subs);
    }
    GroupedTasks {
        active,
        completed: grouped.completed,
        parents: grouped.parents,
    }
}

pub fn prepend_completed_tasks(tasks: &mut [Item], group_ids: &[String]) {
    let group_set: HashSet<&str> = group_ids.iter().map(|s| s.as_str()).collect();
    let mut other_completed: Vec<usize> = tasks
        .iter()
        .enumerate()
        .filter(|(_, t)| t.done && !group_set.contains(t.id.as_str()))
        .map(|(i, _)| i)
        .collect();
    other_completed.sort_by(|&a, &b| {
        tasks[b]
            .completed_order
            .unwrap_or(0)
            .cmp(&tasks[a].completed_order.unwrap_or(0))
    });
    let first_order = other_completed
        .first()
        .and_then(|&i| tasks[i].completed_order)
        .unwrap_or(0);
    let max_safe: i64 = 9_007_199_254_740_991;
    if first_order > max_safe - group_ids.len() as i64 {
        let total = (group_ids.len() + other_completed.len()) as i64;
        let mut pos = 0i64;
        for gid in group_ids {
            if let Some(t) = tasks.iter_mut().find(|t| &t.id == gid) {
                t.completed_order = Some(total - pos);
                pos += 1;
            }
        }
        for idx in other_completed {
            tasks[idx].completed_order = Some(total - pos);
            pos += 1;
        }
    } else {
        let n = group_ids.len() as i64;
        for (i, gid) in group_ids.iter().enumerate() {
            if let Some(t) = tasks.iter_mut().find(|t| &t.id == gid) {
                t.completed_order = Some(first_order + n - i as i64);
            }
        }
    }
}

pub fn to_note(item: &mut Item, now_ms: i64) {
    item.done = false;
    item.completed_order = None;
    item.reminder = None;
    item.parent_id = None;
    if item.created.is_none() {
        item.created = Some(now_ms);
    }
    if item.edited.is_none() {
        item.edited = Some(now_ms);
    }
}

pub fn to_task(item: &mut Item) {
    item.created = None;
    item.edited = None;
    if js_trim(&item.title).is_empty() {
        let trimmed = js_trim(&item.details).to_string();
        let mut lines = trimmed.split('\n');
        let first = js_trim(lines.next().unwrap_or("")).to_string();
        let rest: Vec<&str> = lines.collect();
        let mut title = first;
        let mut overflow = String::new();
        if utf16_len(&title) > TITLE_LIMIT {
            let prefix = truncate_utf16(&title, TITLE_LIMIT);
            let cut_u16 = prefix
                .rfind(' ')
                .map(|byte_idx| utf16_len(&prefix[..byte_idx]))
                .filter(|&u| u > 0)
                .unwrap_or_else(|| safe_cut_utf16(&title, TITLE_LIMIT));
            overflow = js_trim(&slice_utf16(&title, cut_u16, utf16_len(&title))).to_string();
            title = js_trim(&slice_utf16(&title, 0, cut_u16)).to_string();
        }
        item.title = if title.is_empty() {
            "Image".to_string()
        } else {
            title
        };
        let mut detail_parts = Vec::new();
        if !overflow.is_empty() {
            detail_parts.push(overflow.as_str());
        }
        for r in rest {
            detail_parts.push(r);
        }
        item.details = js_trim(&detail_parts.join("\n")).to_string();
    }
}

pub fn fit_to_list(notes: bool, tasks: &mut [Item], now_ms: i64) {
    for item in tasks.iter_mut() {
        if notes {
            to_note(item, now_ms);
        } else {
            to_task(item);
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SearchHit {
    pub category_id: String,
    pub list_id: String,
    pub task_id: String,
    pub rank: u8,
    pub title: String,
    pub excerpt: String,
    pub title_matches: Vec<(usize, usize)>,
    pub excerpt_matches: Vec<(usize, usize)>,
}

fn find_word_matches_utf16_lower(lower: &str, word_vecs: &[Vec<char>]) -> Vec<(usize, usize)> {
    let lower_chars: Vec<char> = lower.chars().collect();
    let mut u16_offsets = Vec::with_capacity(lower_chars.len() + 1);
    let mut acc = 0usize;
    for &c in &lower_chars {
        u16_offsets.push(acc);
        acc += c.len_utf16();
    }
    u16_offsets.push(acc);

    let mut ranges = Vec::new();
    for w_chars in word_vecs {
        if w_chars.is_empty() || w_chars.len() > lower_chars.len() {
            continue;
        }
        let mut i = 0;
        while i + w_chars.len() <= lower_chars.len() {
            if lower_chars[i..i + w_chars.len()] == w_chars[..] {
                ranges.push((u16_offsets[i], u16_offsets[i + w_chars.len()]));
                i += w_chars.len();
            } else {
                i += 1;
            }
        }
    }
    ranges.sort_by_key(|&(s, e)| (s, e));
    let mut merged: Vec<(usize, usize)> = Vec::new();
    for (s, e) in ranges {
        if let Some(last) = merged.last_mut() {
            if s <= last.1 {
                if e > last.1 {
                    last.1 = e;
                }
                continue;
            }
        }
        merged.push((s, e));
    }
    merged
}

fn find_phrase_utf16_lower(lower: &str, word_vecs: &[Vec<char>]) -> Option<(usize, usize)> {
    if word_vecs.is_empty() {
        return None;
    }
    let chars: Vec<char> = lower.chars().collect();
    let mut u16_offsets = Vec::with_capacity(chars.len() + 1);
    let mut acc = 0usize;
    for &c in &chars {
        u16_offsets.push(acc);
        acc += c.len_utf16();
    }
    u16_offsets.push(acc);

    for start in 0..chars.len() {
        let mut pos = start;
        let mut ok = true;
        for (wi, wv) in word_vecs.iter().enumerate() {
            if wi > 0 {
                let ws_start = pos;
                while pos < chars.len() && is_js_whitespace(chars[pos]) {
                    pos += 1;
                }
                if pos == ws_start {
                    ok = false;
                    break;
                }
            }
            if pos + wv.len() > chars.len() || chars[pos..pos + wv.len()] != wv[..] {
                ok = false;
                break;
            }
            pos += wv.len();
        }
        if ok {
            return Some((u16_offsets[start], u16_offsets[pos]));
        }
    }
    None
}

fn nfc_cow(s: &str) -> std::borrow::Cow<'_, str> {
    if s.is_ascii() {
        std::borrow::Cow::Borrowed(s)
    } else {
        std::borrow::Cow::Owned(s.nfc().collect())
    }
}

/// Exact port of `packages/core/src/model.js:searchTasks`.
pub fn search_tasks(workspace: &Workspace, query: &str) -> Vec<SearchHit> {
    let term = normalize_search_query(query);
    if term.is_empty() {
        return Vec::new();
    }
    let raw_words: Vec<String> = term
        .split(is_js_whitespace)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_lowercase())
        .collect();
    let mut unique_words: Vec<String> = Vec::new();
    for w in &raw_words {
        if !unique_words.contains(w) {
            unique_words.push(w.clone());
        }
    }
    let raw_word_vecs: Vec<Vec<char>> = raw_words.iter().map(|w| w.chars().collect()).collect();
    let unique_word_vecs: Vec<Vec<char>> = unique_words.iter().map(|w| w.chars().collect()).collect();

    let mut hits = Vec::new();
    for cat in &workspace.categories {
        for list in &cat.lists {
            for task in &list.tasks {
                let title_nfc = nfc_cow(&task.title);
                let title_lower = if title_nfc.is_ascii() {
                    title_nfc.to_ascii_lowercase()
                } else {
                    title_nfc.to_lowercase()
                };
                let all_in_title = unique_words.iter().all(|w| title_lower.contains(w.as_str()));

                let details_nfc = nfc_cow(&task.details);
                let details_lower = if details_nfc.is_ascii() {
                    details_nfc.to_ascii_lowercase()
                } else {
                    details_nfc.to_lowercase()
                };
                let all_anywhere = all_in_title
                    || unique_words
                        .iter()
                        .all(|w| title_lower.contains(w.as_str()) || details_lower.contains(w.as_str()));
                if !all_anywhere {
                    continue;
                }

                let title_phrase = if all_in_title {
                    find_phrase_utf16_lower(&title_lower, &raw_word_vecs)
                } else {
                    None
                };
                let all_in_details = unique_words.iter().all(|w| details_lower.contains(w.as_str()));
                let details_phrase = if all_in_details {
                    find_phrase_utf16_lower(&details_lower, &raw_word_vecs)
                } else {
                    None
                };

                let title_u16_len = utf16_len(&title_nfc);
                let rank = if title_phrase == Some((0, title_u16_len)) && title_u16_len > 0 {
                    0
                } else if title_phrase.is_some_and(|(s, _)| s == 0) {
                    1
                } else if title_phrase.is_some() {
                    2
                } else if all_in_title {
                    3
                } else if details_phrase.is_some() {
                    4
                } else {
                    5
                };

                let title_matches = find_word_matches_utf16_lower(&title_lower, &unique_word_vecs);
                let details_matches_all = find_word_matches_utf16_lower(&details_lower, &unique_word_vecs);
                let first_match = details_phrase.or_else(|| details_matches_all.first().copied());

                let (excerpt, excerpt_matches) = if details_nfc.is_empty() {
                    (String::new(), Vec::new())
                } else if let Some((m_start, m_end)) = first_match {
                    let details_u16: Vec<u16> = details_nfc.encode_utf16().collect();
                    let dlen = details_u16.len();
                    let mut start = m_start.saturating_sub(16);
                    if start > 0 {
                        let prev_ch = char::from_u32(details_u16[start - 1] as u32);
                        if !prev_ch.is_some_and(is_js_whitespace) {
                            let between = slice_utf16(&details_nfc, start, m_start);
                            let mut seen_non_ws = false;
                            let mut adv_u16 = 0usize;
                            let mut in_ws = false;
                            for c in between.chars() {
                                if !seen_non_ws {
                                    if !is_js_whitespace(c) {
                                        seen_non_ws = true;
                                        adv_u16 += c.len_utf16();
                                    } else {
                                        break;
                                    }
                                } else if !in_ws {
                                    if is_js_whitespace(c) {
                                        in_ws = true;
                                        adv_u16 += c.len_utf16();
                                    } else {
                                        adv_u16 += c.len_utf16();
                                    }
                                } else if is_js_whitespace(c) {
                                    adv_u16 += c.len_utf16();
                                } else {
                                    break;
                                }
                            }
                            if in_ws {
                                start += adv_u16;
                            }
                        }
                    }
                    let mut end = (start + 160).max(m_end).min(dlen);
                    if start > 0 && start < dlen && (0xDC00..=0xDFFF).contains(&details_u16[start]) {
                        start += 1;
                    }
                    if end > start && end < dlen && (0xD800..=0xDBFF).contains(&details_u16[end - 1]) {
                        end -= 1;
                    }
                    let preview = slice_utf16(&details_nfc, start, end);
                    let preview_lower = if preview.is_ascii() {
                        preview.to_ascii_lowercase()
                    } else {
                        preview.to_lowercase()
                    };
                    let mut em = find_word_matches_utf16_lower(&preview_lower, &unique_word_vecs);
                    let lead = if start > 0 { "…" } else { "" };
                    let trail = if end < dlen { "…" } else { "" };
                    if start > 0 {
                        for (s, e) in &mut em {
                            *s += 1;
                            *e += 1;
                        }
                    }
                    (format!("{lead}{preview}{trail}"), em)
                } else {
                    let dlen = utf16_len(&details_nfc);
                    let end = safe_cut_utf16(&details_nfc, 160);
                    let preview = slice_utf16(&details_nfc, 0, end);
                    let trail = if end < dlen { "…" } else { "" };
                    (format!("{preview}{trail}"), Vec::new())
                };

                hits.push(SearchHit {
                    category_id: cat.id.clone(),
                    list_id: list.id.clone(),
                    task_id: task.id.clone(),
                    rank,
                    title: title_nfc.into_owned(),
                    excerpt,
                    title_matches,
                    excerpt_matches,
                });
            }
        }
    }
    hits.sort_by_key(|h| h.rank);
    hits
}

pub fn suggest_category_icon(name: &str) -> &'static str {
    let lower = name.to_lowercase();
    let pairs: &[(&[&str], &str)] = &[
        (&["home", "house", "personal", "family"], "home"),
        (&["work", "office", "job", "career", "client"], "briefcase"),
        (&["shop", "grocer", "buy", "store", "market"], "cart"),
        (&["book", "read", "study", "learn"], "book"),
        (&["idea", "brain", "think"], "idea"),
        (&["trip", "travel", "flight", "vacation", "holiday"], "plane"),
        (&["gym", "workout", "fitness", "exercise", "run"], "dumbbell"),
        (&["food", "recipe", "cook", "meal", "dinner"], "food"),
        (&["code", "dev", "tech", "software", "hack"], "code"),
        (&["money", "finance", "budget", "bank", "bill"], "money"),
        (&["health", "doctor", "med", "clinic"], "health"),
        (&["music", "song", "band", "guitar"], "music"),
        (&["pet", "dog", "cat"], "paw"),
        (&["school", "class", "uni", "college"], "school"),
        (&["car", "auto", "drive"], "car"),
        (&["gift", "birthday", "party"], "gift"),
        (&["movie", "film", "watch", "tv"], "film"),
        (&["game", "play"], "game"),
        (&["garden", "plant", "nature"], "leaf"),
    ];
    for &(keywords, icon) in pairs {
        if keywords.iter().any(|k| lower.contains(k)) {
            return icon;
        }
    }
    "folder"
}

/// Parses incoming shared text (e.g. from Android ACTION_SEND) into `{ title, details }`.
pub fn parse_shared_task(text: &str) -> (String, String) {
    let trimmed = js_trim(text);
    if trimmed.is_empty() {
        return (String::new(), String::new());
    }
    let lines: Vec<&str> = trimmed.lines().map(js_trim).filter(|l| !l.is_empty()).collect();
    if lines.len() == 1 && (lines[0].starts_with("http://") || lines[0].starts_with("https://")) {
        let url = lines[0];
        let is_x = url.contains("://x.com/") || url.contains("://twitter.com/");
        let title = if is_x {
            String::new()
        } else {
            url.split("://")
                .nth(1)
                .unwrap_or(url)
                .split('/')
                .next()
                .unwrap_or("")
                .trim_start_matches("www.")
                .to_string()
        };
        return (truncate_utf16(&title, TITLE_LIMIT), truncate_utf16(url, DETAILS_LIMIT));
    }
    let first = one_line(lines[0]);
    let rest = if lines.len() > 1 {
        lines[1..].join("\n")
    } else {
        String::new()
    };
    (
        truncate_utf16(&first, TITLE_LIMIT),
        truncate_utf16(&rest, DETAILS_LIMIT),
    )
}

/// Applies a high-level workspace transition action (JSON object matching `packages/core/src/model.js:transition`).
fn check_item_limits(title: &str, details: &str, notes: bool) -> CoreResult<()> {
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

pub fn transition(current: &Workspace, action: &Value, now_ms: i64) -> CoreResult<Workspace> {
    let kind = action
        .get("type")
        .and_then(|v| v.as_str())
        .ok_or_else(|| CoreError::InvalidInput("Missing action type.".to_string()))?;
    let mut next = current.clone();

    match kind {
        "haptics" => {
            if let Some(enabled) = action.get("enabled").and_then(|v| v.as_bool()) {
                next.haptics = enabled;
            }
        }
        "category.select" => {
            if let Some(id) = action.get("id").and_then(|v| v.as_str()) {
                if next.categories.iter().any(|c| c.id == id) {
                    next.selected_id = Some(id.to_string());
                }
            }
        }
        "category.add" => {
            let name = js_trim(action.get("name").and_then(|v| v.as_str()).unwrap_or("")).to_string();
            if name.is_empty() || utf16_len(&name) > CATEGORY_NAME_LIMIT {
                return Err(CoreError::InvalidInput("Invalid category name.".to_string()));
            }
            let id = action
                .get("id")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(random_uuid);
            let icon = action
                .get("icon")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .or_else(|| Some(suggest_category_icon(&name).to_string()));
            next.categories.push(Category {
                id: id.clone(),
                name,
                icon,
                lists: Vec::new(),
                shared_category_id: None,
                shared_category: None,
                sharing: None,
                ..Default::default()
            });
            next.selected_id = Some(id);
        }
        "category.rename" => {
            let id = action.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let cat = next
                .categories
                .iter_mut()
                .find(|c| c.id == id)
                .ok_or_else(|| CoreError::NotFound("Category not found.".to_string()))?;
            if let Some(name) = action.get("name").and_then(|v| v.as_str()) {
                let t = js_trim(name).to_string();
                if t.is_empty() || utf16_len(&t) > CATEGORY_NAME_LIMIT {
                    return Err(CoreError::InvalidInput("Invalid category name.".to_string()));
                }
                cat.name = t;
            }
            if let Some(icon) = action.get("icon").and_then(|v| v.as_str()) {
                if !is_valid_icon(icon) {
                    return Err(CoreError::InvalidInput("Invalid icon.".to_string()));
                }
                cat.icon = Some(icon.to_string());
            }
        }
        "category.move" => {
            let id = action.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let from = next
                .categories
                .iter()
                .position(|c| c.id == id)
                .ok_or_else(|| CoreError::NotFound("Category not found.".to_string()))?;
            let cat = next.categories.remove(from);
            let to = if let Some(idx) = action.get("toIndex").and_then(|v| v.as_u64()) {
                (idx as usize).min(next.categories.len())
            } else if let Some(before) = action.get("before").and_then(|v| v.as_str()) {
                next.categories
                    .iter()
                    .position(|c| c.id == before)
                    .unwrap_or(next.categories.len())
            } else if let Some(after) = action.get("after").and_then(|v| v.as_str()) {
                next.categories
                    .iter()
                    .position(|c| c.id == after)
                    .map(|i| i + 1)
                    .unwrap_or(next.categories.len())
            } else if action.get("first").and_then(|v| v.as_bool()) == Some(true) {
                0
            } else {
                next.categories.len()
            };
            next.categories.insert(to, cat);
        }
        "category.delete" => {
            let id = action.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let idx = next
                .categories
                .iter()
                .position(|c| c.id == id)
                .ok_or_else(|| CoreError::NotFound("Category not found.".to_string()))?;
            if is_shared_category(&next.categories[idx])
                || next.categories[idx].lists.iter().any(is_shared_list)
            {
                return Err(CoreError::InvalidInput(
                    "Cannot delete a shared category or a category holding a shared list.".to_string(),
                ));
            }
            let removed = next.categories.remove(idx);
            let entity = serde_json::to_value(&removed)
                .map_err(|_| CoreError::InvalidInput("Serialize failed.".to_string()))?;
            next.trash.push(TrashEntry {
                kind: "category".to_string(),
                entity,
                index: idx,
                category_id: None,
                list_id: None,
                children: None,
                deleted: Some(now_ms),
                shared: None,
                replaced: None,
                ..Default::default()
            });
            if next.selected_id.as_deref() == Some(id) {
                next.selected_id = next.categories.first().map(|c| c.id.clone());
            }
        }
        "list.add" => {
            let cat_id = action.get("categoryId").and_then(|v| v.as_str()).unwrap_or("");
            let name = js_trim(action.get("name").and_then(|v| v.as_str()).unwrap_or("")).to_string();
            if name.is_empty() || utf16_len(&name) > LIST_NAME_LIMIT {
                return Err(CoreError::InvalidInput("Invalid list name.".to_string()));
            }
            if !has_list_title_text(&name) {
                return Err(CoreError::InvalidInput(
                    "Include at least one character besides emojis.".to_string(),
                ));
            }
            let cat = next
                .categories
                .iter_mut()
                .find(|c| c.id == cat_id)
                .ok_or_else(|| CoreError::NotFound("Category not found.".to_string()))?;
            let id = action
                .get("id")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(random_uuid);
            let list_kind = match action.get("kind").and_then(|v| v.as_str()) {
                Some("notes") => Some("notes".to_string()),
                _ => None,
            };
            cat.lists.push(List {
                id,
                name,
                kind: list_kind,
                sort_order: None,
                tasks: Vec::new(),
                shared_id: None,
                shared: None,
                reminders: None,
                sharing: None,
                unavailable: None,
                ..Default::default()
            });
        }
        "list.rename" => {
            let id = action.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let name = js_trim(action.get("name").and_then(|v| v.as_str()).unwrap_or("")).to_string();
            if name.is_empty() || utf16_len(&name) > LIST_NAME_LIMIT {
                return Err(CoreError::InvalidInput("Invalid list name.".to_string()));
            }
            if !has_list_title_text(&name) {
                return Err(CoreError::InvalidInput(
                    "Include at least one character besides emojis.".to_string(),
                ));
            }
            let list = find_list_mut(&mut next, id)?;
            list.name = name;
        }
        "list.kind" => {
            let id = action.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let notes = action.get("kind").and_then(|v| v.as_str()) == Some("notes");
            let list = find_list_mut(&mut next, id)?;
            list.kind = if notes { Some("notes".to_string()) } else { None };
            if notes && list.sort_order.as_deref() == Some("reminder") {
                list.sort_order = None;
            }
            fit_to_list(notes, &mut list.tasks, now_ms);
        }
        "list.sort" => {
            let id = action.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let sort = action.get("sortOrder").and_then(|v| v.as_str()).unwrap_or("manual");
            let list = find_list_mut(&mut next, id)?;
            if sort == "reminder" && is_notes_list(list) {
                return Err(CoreError::InvalidInput(
                    "Notes have no reminders.".to_string(),
                ));
            }
            list.sort_order = match sort {
                "name" => Some("name".to_string()),
                "reminder" => Some("reminder".to_string()),
                _ => None,
            };
        }
        "list.delete" => {
            let id = action.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let mut found = None;
            for (ci, cat) in next.categories.iter().enumerate() {
                if let Some(li) = cat.lists.iter().position(|l| l.id == id) {
                    found = Some((ci, li, cat.id.clone()));
                    break;
                }
            }
            let (ci, li, cat_id) =
                found.ok_or_else(|| CoreError::NotFound("List not found.".to_string()))?;
            if is_shared_list(&next.categories[ci].lists[li]) {
                return Err(CoreError::InvalidInput(
                    "Cannot delete a shared list here.".to_string(),
                ));
            }
            let removed = next.categories[ci].lists.remove(li);
            let entity = serde_json::to_value(&removed)
                .map_err(|_| CoreError::InvalidInput("Serialize failed.".to_string()))?;
            next.trash.push(TrashEntry {
                kind: "list".to_string(),
                entity,
                index: li,
                category_id: Some(cat_id),
                list_id: None,
                children: None,
                deleted: Some(now_ms),
                shared: None,
                replaced: None,
                ..Default::default()
            });
        }
        "list.delete-completed" => {
            let id = action.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let list = find_list_mut(&mut next, id)?;
            list.tasks.retain(|t| !t.done);
        }
        "list.restore-completed" => {
            // Undo for Delete completed tasks puts saved copies back where each was, `items` being
            // { index, task } in order (core/src/model.js).
            let id = action.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let items = action
                .get("items")
                .and_then(|v| v.as_array())
                .cloned()
                .ok_or_else(|| CoreError::InvalidInput("Missing items.".to_string()))?;
            let list = find_list_mut(&mut next, id)?;
            let mut present: HashSet<String> = list.tasks.iter().map(|t| t.id.clone()).collect();
            for entry in items {
                let Some(index) = entry.get("index").and_then(|v| v.as_u64()) else { continue };
                let Some(task) = entry.get("task").and_then(|v| serde_json::from_value::<Item>(v.clone()).ok()) else {
                    continue;
                };
                if present.contains(&task.id) {
                    continue;
                }
                let at = (index as usize).min(list.tasks.len());
                present.insert(task.id.clone());
                list.tasks.insert(at, task);
            }
            if !validate_state(&next) {
                return Err(CoreError::InvalidInput("Those tasks could not be put back.".to_string()));
            }
        }
        "workspace.delete-completed" => {
            for cat in &mut next.categories {
                for list in &mut cat.lists {
                    if !is_shared_list(list) {
                        list.tasks.retain(|t| !t.done);
                    }
                }
            }
        }
        "list.move" => {
            let id = action.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let mut found = None;
            for (ci, cat) in next.categories.iter().enumerate() {
                if let Some(li) = cat.lists.iter().position(|l| l.id == id) {
                    found = Some((ci, li));
                    break;
                }
            }
            let (ci, li) = found.ok_or_else(|| CoreError::NotFound("List not found.".to_string()))?;
            let list = next.categories[ci].lists.remove(li);
            let target_cat_id = action
                .get("categoryId")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(|| next.categories[ci].id.clone());
            let target_ci = next
                .categories
                .iter()
                .position(|c| c.id == target_cat_id)
                .ok_or_else(|| CoreError::NotFound("Category not found.".to_string()))?;
            let lists = &mut next.categories[target_ci].lists;
            let pos = if let Some(before) = action.get("before").and_then(|v| v.as_str()) {
                lists.iter().position(|l| l.id == before).unwrap_or(lists.len())
            } else if let Some(after) = action.get("after").and_then(|v| v.as_str()) {
                lists.iter().position(|l| l.id == after).map(|i| i + 1).unwrap_or(lists.len())
            } else if action.get("first").and_then(|v| v.as_bool()) == Some(true) {
                0
            } else {
                lists.len()
            };
            lists.insert(pos, list);
            for entry in &mut next.trash {
                if entry.kind == "task" && entry.list_id.as_deref() == Some(id) {
                    entry.category_id = Some(target_cat_id.clone());
                }
            }
        }
        "task.add" => {
            let list_id = action.get("listId").and_then(|v| v.as_str()).unwrap_or("");
            let list = find_list_mut(&mut next, list_id)?;
            let notes = is_notes_list(list);
            let title = js_trim(&one_line(action.get("title").and_then(|v| v.as_str()).unwrap_or(""))).to_string();
            let details = js_trim(action.get("details").and_then(|v| v.as_str()).unwrap_or("")).to_string();
            let images: Option<Vec<ImageRef>> = action
                .get("images")
                .and_then(|v| serde_json::from_value(v.clone()).ok())
                .filter(|v: &Vec<ImageRef>| !v.is_empty());
            if notes {
                if title.is_empty() && details.is_empty() && images.is_none() {
                    return Err(CoreError::InvalidInput("Give the note a title or details.".to_string()));
                }
            } else if title.is_empty() {
                return Err(CoreError::InvalidInput("Give the task a title.".to_string()));
            }
            check_item_limits(&title, &details, notes)?;
            let reminder: Option<Reminder> = match action.get("reminder") {
                Some(v) if !v.is_null() && !notes => {
                    let parsed: Reminder = serde_json::from_value(v.clone())
                        .map_err(|_| CoreError::InvalidInput("Invalid reminder.".to_string()))?;
                    let norm = normalize_reminder(&parsed)
                        .ok_or_else(|| CoreError::InvalidInput("Invalid reminder.".to_string()))?;
                    Some(if is_shared_list(list) { own_reminder(&norm) } else { norm })
                }
                _ => None,
            };
            let id = action
                .get("id")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(random_uuid);
            let item = Item {
                id,
                title,
                details,
                done: false,
                created: if notes { Some(now_ms) } else { None },
                edited: if notes { Some(now_ms) } else { None },
                completed_order: None,
                parent_id: None,
                reminder,
                images,
                at: None,
                ..Default::default()
            };
            let pos = if let Some(before) = action.get("before").and_then(|v| v.as_str()) {
                list.tasks.iter().position(|t| t.id == before).unwrap_or(0)
            } else if let Some(after) = action.get("after").and_then(|v| v.as_str()) {
                list.tasks.iter().position(|t| t.id == after).map(|i| i + 1).unwrap_or(list.tasks.len())
            } else if action.get("last").and_then(|v| v.as_bool()) == Some(true) {
                list.tasks.len()
            } else {
                0
            };
            list.tasks.insert(pos, item);
        }
        "task.subtask.add" => {
            let list_id = action.get("listId").and_then(|v| v.as_str()).unwrap_or("");
            let parent_id = action.get("parentId").and_then(|v| v.as_str()).unwrap_or("");
            let list = find_list_mut(&mut next, list_id)?;
            if is_notes_list(list) {
                return Err(CoreError::InvalidInput("Notes have no subtasks.".to_string()));
            }
            let p_idx = list
                .tasks
                .iter()
                .position(|t| t.id == parent_id)
                .ok_or_else(|| CoreError::NotFound("Parent task not found.".to_string()))?;
            if list.tasks[p_idx].parent_id.is_some() {
                return Err(CoreError::InvalidInput(
                    "A subtask cannot have subtasks of its own.".to_string(),
                ));
            }
            let title = js_trim(&one_line(action.get("title").and_then(|v| v.as_str()).unwrap_or(""))).to_string();
            let details = js_trim(action.get("details").and_then(|v| v.as_str()).unwrap_or("")).to_string();
            if title.is_empty() {
                return Err(CoreError::InvalidInput("Give the subtask a title.".to_string()));
            }
            check_item_limits(&title, &details, false)?;
            let id = action
                .get("id")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(random_uuid);
            let mut insert_at = p_idx + 1;
            while insert_at < list.tasks.len()
                && list.tasks[insert_at].parent_id.as_deref() == Some(parent_id)
            {
                insert_at += 1;
            }
            list.tasks.insert(
                insert_at,
                Item {
                    id,
                    title,
                    details,
                    done: false,
                    created: None,
                    edited: None,
                    completed_order: None,
                    parent_id: Some(parent_id.to_string()),
                    reminder: None,
                    images: None,
                    at: None,
                    ..Default::default()
                },
            );
        }
        "task.edit" => {
            let task_id = action.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let (list, tidx) = find_task_mut(&mut next, task_id)?;
            let notes = is_notes_list(list);
            let mut next_title = list.tasks[tidx].title.clone();
            let mut next_details = list.tasks[tidx].details.clone();
            if let Some(title_raw) = action.get("title").and_then(|v| v.as_str()) {
                next_title = js_trim(&one_line(title_raw)).to_string();
                if !notes && next_title.is_empty() {
                    return Err(CoreError::InvalidInput("Give the task a title.".to_string()));
                }
            }
            if let Some(details_raw) = action.get("details").and_then(|v| v.as_str()) {
                next_details = js_trim(details_raw).to_string();
            }
            let has_images = list.tasks[tidx].images.as_ref().is_some_and(|v| !v.is_empty());
            if notes && next_title.is_empty() && next_details.is_empty() && !has_images {
                return Err(CoreError::InvalidInput("Give the note a title or details.".to_string()));
            }
            check_item_limits(&next_title, &next_details, notes)?;
            let mut changed = false;
            if list.tasks[tidx].title != next_title {
                list.tasks[tidx].title = next_title;
                changed = true;
            }
            if list.tasks[tidx].details != next_details {
                list.tasks[tidx].details = next_details;
                changed = true;
            }
            if notes && changed {
                list.tasks[tidx].edited = Some(now_ms);
            }
        }
        "task.images" => {
            let task_id = action.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let add_img: Option<ImageRef> = action
                .get("add")
                .and_then(|v| serde_json::from_value(v.clone()).ok());
            let remove_id = action
                .get("removeId")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty());
            let given_imgs: Vec<ImageRef> = action
                .get("images")
                .and_then(|v| serde_json::from_value(v.clone()).ok())
                .unwrap_or_default();
            let (list, tidx) = find_task_mut(&mut next, task_id)?;
            let imgs: Vec<ImageRef> = if let Some(added) = add_img {
                let mut cur = list.tasks[tidx].images.clone().unwrap_or_default();
                if !cur.iter().any(|x| x.id == added.id) {
                    if cur.len() >= MAX_IMAGES_PER_ITEM {
                        return Err(CoreError::InvalidInput("Too many images on this item.".to_string()));
                    }
                    cur.push(added);
                }
                cur
            } else if let Some(rem_id) = remove_id {
                let mut cur = list.tasks[tidx].images.clone().unwrap_or_default();
                cur.retain(|x| x.id != rem_id);
                cur
            } else {
                given_imgs
            };
            let notes = is_notes_list(list);
            if imgs.is_empty()
                && notes
                && js_trim(&list.tasks[tidx].title).is_empty()
                && js_trim(&list.tasks[tidx].details).is_empty()
            {
                return Err(CoreError::InvalidInput("Cannot leave a note empty.".to_string()));
            }
            list.tasks[tidx].images = if imgs.is_empty() { None } else { Some(imgs) };
            if notes {
                list.tasks[tidx].edited = Some(now_ms);
            }
        }
        "task.reminder" => {
            let task_id = action.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let (list, tidx) = find_task_mut(&mut next, task_id)?;
            if is_notes_list(list) {
                return Err(CoreError::InvalidInput("Notes have no reminders.".to_string()));
            }
            let shared = is_shared_list(list);
            let rem = match action.get("reminder") {
                Some(v) if !v.is_null() => {
                    let parsed: Reminder = serde_json::from_value(v.clone())
                        .map_err(|_| CoreError::InvalidInput("Invalid reminder.".to_string()))?;
                    let norm = normalize_reminder(&parsed)
                        .ok_or_else(|| CoreError::InvalidInput("Invalid reminder.".to_string()))?;
                    Some(if shared { own_reminder(&norm) } else { norm })
                }
                _ => None,
            };
            list.tasks[tidx].reminder = rem;
        }
        "task.later" => {
            let task_id = action.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let date = action.get("date").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let raw_time = action.get("time");
            let time = match raw_time {
                None | Some(Value::Null) => None,
                Some(Value::String(s)) if s.is_empty() => None,
                Some(Value::String(s)) if is_valid_time(s) => Some(s.clone()),
                Some(_) => {
                    return Err(CoreError::InvalidInput(
                        "Choose a valid reminder date and time.".to_string(),
                    ));
                }
            };
            if !is_valid_date(&date) {
                return Err(CoreError::InvalidInput(
                    "Choose a valid reminder date and time.".to_string(),
                ));
            }
            let (list, tidx) = find_task_mut(&mut next, task_id)?;
            if is_notes_list(list) {
                return Err(CoreError::InvalidInput("Notes have no reminders.".to_string()));
            }
            if let Some(ref existing) = list.tasks[tidx].reminder {
                list.tasks[tidx].reminder = Some(later_reminder(existing, date, time));
            } else {
                list.tasks[tidx].reminder = Some(Reminder {
                    date,
                    time,
                    repeat: None,
                    occurrence: None,
                    next: None,
                });
            }
        }
        "task.toggle" => {
            let task_id = action.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let (list, tidx) = find_task_mut(&mut next, task_id)?;
            if is_notes_list(list) {
                return Err(CoreError::InvalidInput("Notes cannot be completed.".to_string()));
            }
            let completing = !list.tasks[tidx].done;
            let tid = list.tasks[tidx].id.clone();
            if completing {
                let mut group_ids = vec![tid.clone()];
                let child_indices: Vec<usize> = list
                    .tasks
                    .iter()
                    .enumerate()
                    .filter(|(_, t)| t.parent_id.as_deref() == Some(tid.as_str()))
                    .map(|(i, _)| i)
                    .collect();
                for &ci in &child_indices {
                    group_ids.push(list.tasks[ci].id.clone());
                }
                let spawned_rem = list.tasks[tidx]
                    .reminder
                    .as_ref()
                    .and_then(|r| next_reminder(r, now_ms));
                if let Some(ref rem) = list.tasks[tidx].reminder {
                    list.tasks[tidx].reminder = Some(series_reminder(rem));
                }
                list.tasks[tidx].done = true;
                for &ci in &child_indices {
                    list.tasks[ci].done = true;
                }
                prepend_completed_tasks(&mut list.tasks, &group_ids);
                if let Some(next_rem) = spawned_rem {
                    let copy_id = action
                        .get("nextId")
                        .and_then(|v| v.as_str())
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                        .unwrap_or_else(random_uuid);
                    let given_child_ids: Option<Vec<String>> = action
                        .get("nextSubtaskIds")
                        .and_then(|v| v.as_array())
                        .map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect());
                    let mut copy = list.tasks[tidx].clone();
                    copy.id = copy_id.clone();
                    copy.done = false;
                    copy.completed_order = None;
                    copy.reminder = Some(next_rem);
                    let mut copies = vec![copy];
                    for (idx, &ci) in child_indices.iter().enumerate() {
                        let mut c = list.tasks[ci].clone();
                        c.id = given_child_ids
                            .as_ref()
                            .and_then(|ids| ids.get(idx))
                            .filter(|s| !s.is_empty())
                            .cloned()
                            .unwrap_or_else(random_uuid);
                        c.done = false;
                        c.completed_order = None;
                        c.reminder = None;
                        c.parent_id = Some(copy_id.clone());
                        copies.push(c);
                    }
                    if let Some(ref mut rem) = list.tasks[tidx].reminder {
                        rem.next = Some(copy_id);
                    }
                    let insert_pos = tidx;
                    for (offset, c) in copies.into_iter().enumerate() {
                        list.tasks.insert(insert_pos + offset, c);
                    }
                }
            } else {
                // Reopening. A done parent has every subtask done, so reopening one of them reopens the parent as
                // well; reopening a parent reopens its subtasks (model.js task.toggle). Undo supplies the IDs that
                // were open before completion.
                let reopen_ids: Option<Vec<String>> = action
                    .get("reopenSubtaskIds")
                    .and_then(|v| v.as_array())
                    .map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect());
                list.tasks[tidx].done = false;
                list.tasks[tidx].completed_order = None;
                let parent_id = list.tasks[tidx].parent_id.clone();
                withdraw_next_occurrence(&mut list.tasks, tidx, now_ms);
                if let Some(pid) = parent_id {
                    if let Some(pidx) = list.tasks.iter().position(|t| t.id == pid && t.done) {
                        list.tasks[pidx].done = false;
                        list.tasks[pidx].completed_order = None;
                        withdraw_next_occurrence(&mut list.tasks, pidx, now_ms);
                    }
                }
                for t in list.tasks.iter_mut() {
                    if t.parent_id.as_deref() != Some(tid.as_str()) {
                        continue;
                    }
                    if reopen_ids.as_ref().is_some_and(|ids| !ids.contains(&t.id)) {
                        continue;
                    }
                    t.done = false;
                    t.completed_order = None;
                }
            }
        }
        "task.delete" => {
            let task_id = action.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let mut found = None;
            for (ci, cat) in next.categories.iter().enumerate() {
                for (li, list) in cat.lists.iter().enumerate() {
                    if let Some(ti) = list.tasks.iter().position(|t| t.id == task_id) {
                        found = Some((ci, li, ti, cat.id.clone(), list.id.clone(), list.shared_id.clone()));
                        break;
                    }
                }
            }
            let (ci, li, ti, cat_id, list_id, shared_id) =
                found.ok_or_else(|| CoreError::NotFound("Task not found.".to_string()))?;
            let removed = next.categories[ci].lists[li].tasks.remove(ti);
            let mut children = Vec::new();
            let mut kept = Vec::with_capacity(next.categories[ci].lists[li].tasks.len());
            for t in next.categories[ci].lists[li].tasks.drain(..) {
                if t.parent_id.as_deref() == Some(task_id) {
                    children.push(t);
                } else {
                    kept.push(t);
                }
            }
            next.categories[ci].lists[li].tasks = kept;
            let entity = serde_json::to_value(&removed)
                .map_err(|_| CoreError::InvalidInput("Serialize failed.".to_string()))?;
            next.trash.push(TrashEntry {
                kind: "task".to_string(),
                entity,
                index: ti,
                category_id: Some(cat_id),
                list_id: Some(list_id),
                children: if children.is_empty() { None } else { Some(children) },
                deleted: Some(now_ms),
                shared: shared_id,
                replaced: None,
                ..Default::default()
            });
        }
        "task.move" => {
            let task_id = action.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let mut found = None;
            for (ci, cat) in next.categories.iter().enumerate() {
                for (li, list) in cat.lists.iter().enumerate() {
                    if let Some(ti) = list.tasks.iter().position(|t| t.id == task_id) {
                        found = Some((ci, li, ti));
                        break;
                    }
                }
            }
            let (ci, li, ti) = found.ok_or_else(|| CoreError::NotFound("Task not found.".to_string()))?;
            let mut item = next.categories[ci].lists[li].tasks.remove(ti);
            let mut children = Vec::new();
            let mut kept = Vec::new();
            for t in next.categories[ci].lists[li].tasks.drain(..) {
                if t.parent_id.as_deref() == Some(task_id) {
                    children.push(t);
                } else {
                    kept.push(t);
                }
            }
            next.categories[ci].lists[li].tasks = kept;

            let target_list_id = action
                .get("listId")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(|| next.categories[ci].lists[li].id.clone());
            let target_list = find_list_mut(&mut next, &target_list_id)?;
            let target_notes = is_notes_list(target_list);
            let target_shared = is_shared_list(target_list);
            if let Some(parent_id) = action.get("parentId").and_then(|v| v.as_str()) {
                if target_notes {
                    return Err(CoreError::InvalidInput("Notes have no subtasks.".to_string()));
                }
                item.parent_id = if parent_id.is_empty() {
                    None
                } else {
                    Some(parent_id.to_string())
                };
            } else if action.get("parentId").is_some_and(|v| v.is_null()) {
                item.parent_id = None;
            }
            if target_shared {
                if let Some(ref rem) = item.reminder {
                    item.reminder = Some(own_reminder(rem));
                }
            }
            let mut moving = vec![item];
            moving.extend(children);
            fit_to_list(target_notes, &mut moving, now_ms);

            let pos = if let Some(to_idx) = action.get("toIndex").and_then(|v| v.as_u64()) {
                (to_idx as usize).min(target_list.tasks.len())
            } else if let Some(before) = action.get("before").and_then(|v| v.as_str()) {
                target_list.tasks.iter().position(|t| t.id == before).unwrap_or(0)
            } else if let Some(after) = action.get("after").and_then(|v| v.as_str()) {
                target_list
                    .tasks
                    .iter()
                    .position(|t| t.id == after)
                    .map(|i| i + 1)
                    .unwrap_or(target_list.tasks.len())
            } else if action.get("last").and_then(|v| v.as_bool()) == Some(true) {
                target_list.tasks.len()
            } else {
                0
            };
            for (offset, m) in moving.into_iter().enumerate() {
                target_list.tasks.insert(pos + offset, m);
            }
        }
        "undo" => {
            let entry_idx = if let Some(id) = action.get("id").and_then(|v| v.as_str()) {
                next.trash
                    .iter()
                    .rposition(|e| e.entity.get("id").and_then(|v| v.as_str()) == Some(id))
                    .ok_or_else(|| CoreError::NotFound("Trash entry not found.".to_string()))?
            } else {
                next.trash
                    .len()
                    .checked_sub(1)
                    .ok_or_else(|| CoreError::NotFound("The trash is empty.".to_string()))?
            };
            let mut entry = next.trash.remove(entry_idx);
            if let Some(rep) = entry.replaced.take() {
                // A text that lost a clash in a shared list goes back into the item it was the text of, in place of
                // the text there now (model.js undo); `values` gives other text instead, as when both are kept.
                let rid = rep.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let field = rep.get("field").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let list_id = entry.list_id.clone().unwrap_or_default();
                if let Ok(list) = find_list_mut(&mut next, &list_id) {
                    let notes = is_notes_list(list);
                    if let Some(live) = list.tasks.iter_mut().find(|t| t.id == rid) {
                        let mut title = live.title.clone();
                        let mut details = live.details.clone();
                        let given = action.get("values").and_then(|v| v.as_object()).cloned();
                        let pick = |k: &str| -> Option<String> {
                            match &given {
                                Some(g) => g.get(k).and_then(|v| v.as_str()).map(str::to_string),
                                None if k == field => entry.entity.get(k).and_then(|v| v.as_str()).map(str::to_string),
                                None => None,
                            }
                        };
                        if let Some(t) = pick("title") {
                            title = t;
                        }
                        if let Some(d) = pick("details") {
                            details = d;
                        }
                        let title = js_trim(&one_line(&title)).to_string();
                        let details = js_trim(&details).to_string();
                        let has_image = live.images.as_ref().is_some_and(|i| !i.is_empty());
                        let valid = if notes { !(title.is_empty() && details.is_empty() && !has_image) } else { !title.is_empty() };
                        if !valid || title.encode_utf16().count() > TITLE_LIMIT || details.encode_utf16().count() > DETAILS_LIMIT {
                            return Err(CoreError::InvalidInput(if notes {
                                "Write a note of up to 10,000 characters, with a title of up to 1,024.".to_string()
                            } else {
                                "Add a title (up to 1,024 characters) and details (up to 10,000 characters).".to_string()
                            }));
                        }
                        if title != live.title || details != live.details {
                            live.title = title;
                            live.details = details;
                            if notes {
                                live.edited = Some(now_ms);
                            }
                        }
                        fit_workspace_limits(&mut next, now_ms)?;
                        stamp_version(&mut next);
                        return normalize_workspace(next);
                    }
                }
                // The item is gone: the text comes back as an item of its own.
            }
            match entry.kind.as_str() {
                "category" => {
                    let cat: Category = serde_json::from_value(entry.entity)
                        .map_err(|_| CoreError::InvalidInput("Invalid trash category.".to_string()))?;
                    let mut index = entry.index as isize;
                    for later in &mut next.trash[entry_idx..] {
                        if later.kind == "category" {
                            if (later.index as isize) < index {
                                index -= 1;
                            } else {
                                later.index += 1;
                            }
                        }
                    }
                    let pos = (index.max(0) as usize).min(next.categories.len());
                    next.categories.insert(pos, cat);
                }
                "list" => {
                    let list: List = serde_json::from_value(entry.entity)
                        .map_err(|_| CoreError::InvalidInput("Invalid trash list.".to_string()))?;
                    let cat_id = entry.category_id.as_deref().unwrap_or("");
                    let cat_idx = next
                        .categories
                        .iter()
                        .position(|c| c.id == cat_id)
                        .ok_or_else(|| {
                            CoreError::NotFound("Restore the containing category or list first.".to_string())
                        })?;
                    let mut index = entry.index as isize;
                    for later in &mut next.trash[entry_idx..] {
                        if later.kind == "list" && later.category_id == entry.category_id {
                            if (later.index as isize) < index {
                                index -= 1;
                            } else {
                                later.index += 1;
                            }
                        }
                    }
                    let cat = &mut next.categories[cat_idx];
                    let pos = (index.max(0) as usize).min(cat.lists.len());
                    cat.lists.insert(pos, list);
                }
                "task" => {
                    let item: Item = serde_json::from_value(entry.entity)
                        .map_err(|_| CoreError::InvalidInput("Invalid trash task.".to_string()))?;
                    let cat_id = entry.category_id.as_deref();
                    let list_id = entry.list_id.as_deref().unwrap_or("");
                    let loc = next.categories.iter().enumerate().find_map(|(ci, c)| {
                        if let Some(cid) = cat_id {
                            if c.id != cid {
                                return None;
                            }
                        }
                        c.lists.iter().position(|l| l.id == list_id).map(|li| (ci, li))
                    });
                    let Some((ci, li)) = loc else {
                        return Err(CoreError::NotFound(
                            "Restore the containing category or list first.".to_string(),
                        ));
                    };
                    let mut restored = Vec::with_capacity(
                        1 + entry.children.as_ref().map(|c| c.len()).unwrap_or(0),
                    );
                    restored.push(item);
                    if let Some(children) = entry.children {
                        restored.extend(children);
                    }
                    let restored_len = restored.len();
                    let mut index = entry.index as isize;
                    for later in &mut next.trash[entry_idx..] {
                        if later.kind == "task"
                            && later.category_id == entry.category_id
                            && later.list_id == entry.list_id
                        {
                            if (later.index as isize) < index {
                                index -= 1 + later.children.as_ref().map(|c| c.len()).unwrap_or(0) as isize;
                            } else {
                                later.index += restored_len;
                            }
                        }
                    }
                    let list = &mut next.categories[ci].lists[li];
                    let notes = is_notes_list(list);
                    fit_to_list(notes, &mut restored, now_ms);
                    let pos = (index.max(0) as usize).min(list.tasks.len());
                    for (i, r) in restored.into_iter().enumerate() {
                        list.tasks.insert((pos + i).min(list.tasks.len()), r);
                    }
                }
                _ => return Err(CoreError::InvalidInput("Unknown trash kind.".to_string())),
            }
        }
        "trash.purge" => {
            if let Some(id) = action.get("id").and_then(|v| v.as_str()) {
                next.trash
                    .retain(|e| e.entity.get("id").and_then(|v| v.as_str()) != Some(id));
            } else {
                next.trash.retain(|e| e.shared.is_some());
            }
        }
        _ => {
            return Err(CoreError::InvalidInput(format!(
                "Unsupported action type: {kind}"
            )));
        }
    }

    if !next
        .selected_id
        .as_deref()
        .is_some_and(|sid| next.categories.iter().any(|c| c.id == sid))
    {
        next.selected_id = next.categories.first().map(|c| c.id.clone());
    }
    stamp_version(&mut next);
    fit_workspace_limits(&mut next, now_ms)?;
    if !validate_state(&next) {
        return Err(CoreError::InvalidInput("Invalid workspace state.".to_string()));
    }
    Ok(next)
}

fn withdraw_next_occurrence(tasks: &mut Vec<Item>, tidx: usize, now_ms: i64) {
    let next_id = match tasks[tidx].reminder.as_ref().and_then(|r| r.next.clone()) {
        Some(id) => id,
        None => return,
    };
    if let Some(rem) = tasks[tidx].reminder.as_mut() {
        rem.next = None;
    }
    let series_rem = match tasks[tidx].reminder.clone() {
        Some(r) => r,
        None => return,
    };
    let copy_untouched = if let Some(cidx) = tasks.iter().position(|t| t.id == next_id) {
        let item_id = tasks[tidx].id.as_str();
        let orig_children: Vec<&Item> = tasks
            .iter()
            .filter(|t| t.parent_id.as_deref() == Some(item_id))
            .collect();
        let copies: Vec<&Item> = tasks
            .iter()
            .filter(|t| t.parent_id.as_deref() == Some(next_id.as_str()))
            .collect();
        let reminder_untouched = tasks[cidx].reminder.as_ref().is_some_and(|cr| {
            cr.next.is_none()
                && cr.occurrence.is_none()
                && series_rem.repeat.is_some()
                && (next_reminder(&series_rem, now_ms).as_ref() == Some(cr)
                    || next_reminder(&series_rem, 0).as_ref() == Some(cr))
        });
        let subtasks_untouched = copies.len() == orig_children.len()
            && copies.iter().zip(orig_children.iter()).all(|(child, orig)| {
                !child.done
                    && child.title == orig.title
                    && child.details == orig.details
                    && child.images == orig.images
                    && child.reminder.is_none()
            });
        !tasks[cidx].done
            && tasks[cidx].title == tasks[tidx].title
            && tasks[cidx].details == tasks[tidx].details
            && tasks[cidx].parent_id == tasks[tidx].parent_id
            && tasks[cidx].images == tasks[tidx].images
            && reminder_untouched
            && subtasks_untouched
    } else {
        false
    };
    if copy_untouched {
        tasks.retain(|t| t.id != next_id && t.parent_id.as_deref() != Some(next_id.as_str()));
    } else if let Some(rem) = tasks[tidx].reminder.as_mut() {
        rem.repeat = None;
        rem.occurrence = None;
    }
}

fn find_list_mut<'a>(ws: &'a mut Workspace, list_id: &str) -> CoreResult<&'a mut List> {
    for cat in &mut ws.categories {
        for list in &mut cat.lists {
            if list.id == list_id {
                return Ok(list);
            }
        }
    }
    Err(CoreError::NotFound("List not found.".to_string()))
}

fn find_task_mut<'a>(ws: &'a mut Workspace, task_id: &str) -> CoreResult<(&'a mut List, usize)> {
    for cat in &mut ws.categories {
        for list in &mut cat.lists {
            if let Some(idx) = list.tasks.iter().position(|t| t.id == task_id) {
                return Ok((list, idx));
            }
        }
    }
    Err(CoreError::NotFound("Task not found.".to_string()))
}

pub fn reminder_key(r: &Reminder) -> String {
    format!("{}T{}", r.date, r.time.as_deref().unwrap_or(DEFAULT_REMINDER_TIME))
}

#[cfg(test)]
mod replaced_undo_tests {
    use super::*;
    use serde_json::json;

    fn with_replaced(field: &str, lost: &str) -> (Workspace, String) {
        let mut ws = initial_state(Some("me"));
        let cat = ws.categories[0].id.clone();
        let list = ws.categories[0].lists[0].id.clone();
        let task = ws.categories[0].lists[0].tasks[0].clone();
        let mut entity = json!({ "id": "lost-1", "title": "", "details": "", "done": false });
        entity[field] = json!(lost);
        ws.trash.push(TrashEntry {
            kind: "task".into(),
            entity,
            index: 0,
            category_id: Some(cat),
            list_id: Some(list),
            children: None,
            deleted: Some(1),
            shared: None,
            replaced: Some(json!({ "id": task.id, "field": field, "at": 1 })),
            ..Default::default()
        });
        (ws, task.id)
    }

    #[test]
    fn replaced_text_goes_back_into_its_item() {
        let (ws, id) = with_replaced("title", "Their title");
        let next = transition(&ws, &json!({ "type": "undo", "id": "lost-1" }), 10).unwrap();
        let t = next.categories[0].lists[0].tasks.iter().find(|t| t.id == id).unwrap();
        assert_eq!(t.title, "Their title");
        assert!(next.trash.is_empty());
        assert_eq!(next.categories[0].lists[0].tasks.len(), ws.categories[0].lists[0].tasks.len());
    }

    #[test]
    fn both_kept_puts_the_given_details() {
        let (ws, id) = with_replaced("details", "Theirs");
        let next = transition(&ws, &json!({ "type": "undo", "id": "lost-1", "values": { "details": "  Mine\n\nTheirs " } }), 10).unwrap();
        let t = next.categories[0].lists[0].tasks.iter().find(|t| t.id == id).unwrap();
        assert_eq!(t.details, "Mine\n\nTheirs");
    }
}

#[cfg(test)]
mod toggle_parent_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_parent_ticks_and_reopens_with_all_its_subtasks() {
        let ws = initial_state(Some("me"));
        let parent = ws.categories[0].lists[0].tasks[0].id.clone();
        let children: Vec<String> = ws.categories[0].lists[0].tasks.iter()
            .filter(|t| t.parent_id.as_deref() == Some(parent.as_str())).map(|t| t.id.clone()).collect();
        assert!(children.len() >= 2);
        // One subtask already done: ticking the parent takes it along too.
        let ws = transition(&ws, &json!({ "type": "task.toggle", "id": children[0] }), 1).unwrap();
        let done = transition(&ws, &json!({ "type": "task.toggle", "id": parent }), 2).unwrap();
        assert!(done.categories[0].lists[0].tasks.iter().all(|t| t.done));
        let open = transition(&done, &json!({ "type": "task.toggle", "id": parent }), 3).unwrap();
        assert!(open.categories[0].lists[0].tasks.iter().all(|t| !t.done));
    }

    #[test]
    fn withdraw_next_occurrence_preserves_images_subtasks_and_reminder_edits() {
        let base_now = crate::reminders::ymd_hm_to_epoch_ms(2026, 12, 8, 12, 0);
        let img = json!({
            "id": "11111111-1111-4111-8111-111111111111",
            "key": "k".repeat(43),
            "width": 100,
            "height": 100
        });
        let repeat = json!({ "every": 1, "unit": "week" });
        let make_done = || {
            let mut ws = initial_state(Some("me"));
            let list_id = ws.categories[0].lists[0].id.clone();
            ws.categories[0].lists[0].tasks.clear();
            ws = transition(&ws, &json!({
                "type": "task.add", "listId": list_id, "id": "t1", "title": "Water",
                "reminder": { "date": "2026-12-08", "time": "09:00", "repeat": repeat }
            }), base_now).unwrap();
            ws = transition(&ws, &json!({
                "type": "task.subtask.add", "listId": list_id, "parentId": "t1", "id": "s1", "title": "Step 1"
            }), base_now).unwrap();
            ws = transition(&ws, &json!({
                "type": "task.toggle", "id": "t1", "nextId": "t2", "nextSubtaskIds": ["s2"]
            }), base_now).unwrap();
            (ws, list_id)
        };

        // Untouched next occurrence IS withdrawn on reopen.
        let (done, _) = make_done();
        let reopened = transition(&done, &json!({ "type": "task.toggle", "id": "t1" }), base_now).unwrap();
        assert!(!reopened.categories[0].lists[0].tasks.iter().any(|t| t.id == "t2"));

        // Attached image on next occurrence => kept on reopen.
        let (done, _) = make_done();
        let with_img = transition(&done, &json!({ "type": "task.images", "id": "t2", "images": [img.clone()] }), base_now).unwrap();
        let reopened = transition(&with_img, &json!({ "type": "task.toggle", "id": "t1" }), base_now).unwrap();
        assert!(reopened.categories[0].lists[0].tasks.iter().any(|t| t.id == "t2"));

        // Added subtask on next occurrence => kept on reopen.
        let (done, list_id) = make_done();
        let with_sub = transition(&done, &json!({ "type": "task.subtask.add", "listId": list_id, "parentId": "t2", "id": "s-extra", "title": "Extra" }), base_now).unwrap();
        let reopened = transition(&with_sub, &json!({ "type": "task.toggle", "id": "t1" }), base_now).unwrap();
        assert!(reopened.categories[0].lists[0].tasks.iter().any(|t| t.id == "t2"));
        assert!(reopened.categories[0].lists[0].tasks.iter().any(|t| t.id == "s-extra"));

        // Edited subtask text on next occurrence => kept on reopen.
        let (done, _) = make_done();
        let edited_sub = transition(&done, &json!({ "type": "task.edit", "id": "s2", "title": "Step 1 edited", "details": "" }), base_now).unwrap();
        let reopened = transition(&edited_sub, &json!({ "type": "task.toggle", "id": "t1" }), base_now).unwrap();
        assert!(reopened.categories[0].lists[0].tasks.iter().any(|t| t.id == "s2"));

        // Edited reminder on next occurrence => kept on reopen.
        let (done, _) = make_done();
        let edited_rem = transition(&done, &json!({
            "type": "task.reminder", "id": "t2",
            "reminder": { "date": "2026-12-22", "time": "14:00", "repeat": repeat }
        }), base_now).unwrap();
        let reopened = transition(&edited_rem, &json!({ "type": "task.toggle", "id": "t1" }), base_now).unwrap();
        assert!(reopened.categories[0].lists[0].tasks.iter().any(|t| t.id == "t2"));
    }
}

#[cfg(test)]
mod wave4_core_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn shared_lists_do_not_count_toward_personal_workspace_byte_cap_or_purge_personal_trash() {
        let now = 1_800_000_000_000i64;
        let sid = "11111111-1111-4111-8111-111111111111";
        let owner = "22222222-2222-4222-8222-222222222222";
        let mut ws = initial_state(Some(owner));
        let cat_id = ws.categories[0].id.clone();
        let personal_list_id = ws.categories[0].lists[0].id.clone();

        // ~650 KB personal items + ~120 KB personal trash (< 1 MiB personal total)
        let big = "p".repeat(8_000);
        for i in 0..80 {
            ws.categories[0].lists[0].tasks.push(Item {
                id: format!("pt-{i}"),
                title: format!("Personal {i}"),
                details: big.clone(),
                done: false,
                created: None,
                edited: None,
                completed_order: None,
                parent_id: None,
                reminder: None,
                images: None,
                at: None,
                ..Default::default()
            });
        }
        for i in 0..15 {
            ws.trash.push(TrashEntry {
                kind: "task".to_string(),
                entity: json!({ "id": format!("ptrash-{i}"), "title": format!("Trashed {i}"), "details": big, "done": false }),
                index: 0,
                category_id: Some(cat_id.clone()),
                list_id: Some(personal_list_id.clone()),
                children: None,
                deleted: Some(now - 1000),
                shared: None,
                replaced: None,
                ..Default::default()
            });
        }

        // + ~320 KB hydrated shared list (< 384 KiB shared cap, but combined > 1 MiB)
        let sbig = "s".repeat(8_000);
        let shared_tasks: Vec<Item> = (0..38)
            .map(|i| Item {
                id: format!("st-{i}"),
                title: format!("Shared {i}"),
                details: sbig.clone(),
                done: false,
                created: None,
                edited: None,
                completed_order: None,
                parent_id: None,
                reminder: None,
                images: None,
                at: None,
                ..Default::default()
            })
            .collect();
        let shared_list = List {
            id: "shared-ptr-1".to_string(),
            name: "Shared".to_string(),
            kind: None,
            sort_order: None,
            tasks: shared_tasks,
            shared_id: Some(sid.to_string()),
            shared: Some(json!({
                "owner": owner,
                "signingKey": format!("v1.{}", "A".repeat(87)),
                "epoch": 1
            })),
            reminders: None,
            sharing: None,
            unavailable: None,
            ..Default::default()
        };
        ws.categories[0].lists.push(shared_list);

        assert_workspace_limits(&ws).expect("personal + shared within individual caps must pass");
        let dropped = fit_workspace_limits(&mut ws, now).expect("fit_workspace_limits should succeed");
        assert!(dropped.is_empty(), "personal trash must not be purged because of hydrated shared list");
        assert_eq!(ws.trash.len(), 15);
    }

    #[test]
    fn shared_list_exceeding_shared_bytes_errors_with_shared_size_and_only_sheds_its_own_trash() {
        let now = 1_800_000_000_000i64;
        let sid = "11111111-1111-4111-8111-111111111111";
        let owner = "22222222-2222-4222-8222-222222222222";
        let mut ws = initial_state(Some(owner));
        let cat_id = ws.categories[0].id.clone();
        let personal_list_id = ws.categories[0].lists[0].id.clone();

        // Personal trash entry must stay untouched
        ws.trash.push(TrashEntry {
            kind: "task".to_string(),
            entity: json!({ "id": "keep-personal", "title": "Keep personal", "details": "", "done": false }),
            index: 0,
            category_id: Some(cat_id.clone()),
            list_id: Some(personal_list_id),
            children: None,
            deleted: Some(now - 1000),
            shared: None,
            replaced: None,
            ..Default::default()
        });

        let sbig = "s".repeat(9_000);
        let shared_tasks: Vec<Item> = (0..40)
            .map(|i| Item {
                id: format!("st-{i}"),
                title: format!("Shared {i}"),
                details: sbig.clone(),
                done: false,
                created: None,
                edited: None,
                completed_order: None,
                parent_id: None,
                reminder: None,
                images: None,
                at: None,
                ..Default::default()
            })
            .collect();
        ws.categories[0].lists.push(List {
            id: "shared-ptr-1".to_string(),
            name: "Shared".to_string(),
            kind: None,
            sort_order: None,
            tasks: shared_tasks,
            shared_id: Some(sid.to_string()),
            shared: Some(json!({
                "owner": owner,
                "signingKey": format!("v1.{}", "A".repeat(87)),
                "epoch": 1
            })),
            reminders: None,
            sharing: None,
            unavailable: None,
            ..Default::default()
        });
        for i in 0..5 {
            ws.trash.push(TrashEntry {
                kind: "task".to_string(),
                entity: json!({ "id": format!("strash-{i}"), "title": format!("Shared trash {i}"), "details": sbig, "done": false }),
                index: 0,
                category_id: Some(cat_id.clone()),
                list_id: Some("shared-ptr-1".to_string()),
                children: None,
                deleted: Some(now - 500 + i as i64),
                shared: Some(sid.to_string()),
                replaced: None,
                ..Default::default()
            });
        }

        let err = assert_workspace_limits(&ws).unwrap_err();
        assert_eq!(err.error_code(), Some("shared-size"));

        let dropped = fit_workspace_limits(&mut ws, now).unwrap();
        assert!(!dropped.is_empty());
        assert!(dropped.iter().all(|e| e.shared.as_deref() == Some(sid)));
        assert!(ws.trash.iter().any(|e| e.shared.is_none()), "personal trash stays intact");
    }

    #[test]
    fn undo_orphaned_list_errors_instead_of_restoring_into_shared_category_zero() {
        let now = 1_800_000_000_000i64;
        let owner = "22222222-2222-4222-8222-222222222222";
        let sc_id = "33333333-3333-4333-8333-333333333333";
        let mut ws = initial_state(Some(owner));
        // Make categories[0] a shared category
        ws.categories[0].shared_category_id = Some(sc_id.to_string());
        ws.categories[0].shared_category = Some(json!({
            "owner": owner,
            "signingKey": format!("v1.{}", "A".repeat(87)),
            "epoch": 1
        }));
        ws.categories[0].lists.clear();

        let personal_cat_id = ws.categories[1].id.clone();
        let personal_list_id = ws.categories[1].lists[0].id.clone();
        ws = transition(&ws, &json!({ "type": "list.delete", "id": personal_list_id }), now).unwrap();
        ws = transition(&ws, &json!({ "type": "category.delete", "id": personal_cat_id }), now + 1).unwrap();

        let err = transition(&ws, &json!({ "type": "undo", "id": personal_list_id }), now + 2).unwrap_err();
        assert!(err.to_string().contains("Restore the containing category or list first"), "got: {err}");
    }

    #[test]
    fn undo_task_applies_fit_to_list_after_kind_conversion() {
        let now = 1_800_000_000_000i64;
        let mut ws = initial_state(Some("me"));
        let notes_id = ws.categories[0].lists[2].id.clone();
        ws = transition(&ws, &json!({
            "type": "task.add",
            "listId": notes_id,
            "id": "untitled-note",
            "title": "",
            "details": "First line becomes title\nSecond line stays"
        }), now).unwrap();
        ws = transition(&ws, &json!({ "type": "task.delete", "id": "untitled-note" }), now + 1).unwrap();
        ws = transition(&ws, &json!({ "type": "list.kind", "id": notes_id, "kind": "tasks" }), now + 2).unwrap();

        let restored = transition(&ws, &json!({ "type": "undo", "id": "untitled-note" }), now + 3)
            .expect("restoring an untitled note into a converted task list must fit_to_list cleanly");
        let list = restored.categories[0].lists.iter().find(|l| l.id == notes_id).unwrap();
        let item = list.tasks.iter().find(|t| t.id == "untitled-note").unwrap();
        assert_eq!(item.title, "First line becomes title");
        assert_eq!(item.details, "Second line stays");
        assert!(validate_state(&restored));
    }

    #[test]
    fn task_add_edit_subtask_reject_oversized_text_and_invalid_reminder() {
        let now = 1_800_000_000_000i64;
        let ws = initial_state(Some("me"));
        let list_id = ws.categories[0].lists[0].id.clone();
        let task_id = ws.categories[0].lists[0].tasks[0].id.clone();
        let long_title = "t".repeat(TITLE_LIMIT + 1);
        let long_details = "d".repeat(DETAILS_LIMIT + 1);

        assert!(transition(&ws, &json!({ "type": "task.add", "listId": list_id, "title": long_title }), now).is_err());
        assert!(transition(&ws, &json!({ "type": "task.add", "listId": list_id, "title": "Ok", "details": long_details }), now).is_err());
        assert!(transition(&ws, &json!({ "type": "task.subtask.add", "listId": list_id, "parentId": task_id, "title": long_title }), now).is_err());
        assert!(transition(&ws, &json!({ "type": "task.subtask.add", "listId": list_id, "parentId": task_id, "title": "Ok", "details": long_details }), now).is_err());
        assert!(transition(&ws, &json!({ "type": "task.edit", "id": task_id, "title": long_title }), now).is_err());
        assert!(transition(&ws, &json!({ "type": "task.edit", "id": task_id, "details": long_details }), now).is_err());

        // Invalid reminder (every = 1000 > 999) must error rather than silently dropping the reminder
        assert!(transition(&ws, &json!({
            "type": "task.add",
            "listId": list_id,
            "title": "Pay rent",
            "reminder": { "date": "2027-01-01", "repeat": { "every": 1000, "unit": "day" } }
        }), now).is_err());
        assert!(transition(&ws, &json!({
            "type": "task.add",
            "listId": list_id,
            "title": "Pay rent",
            "reminder": { "date": "2027-01-01", "repeat": { "every": 1, "unit": "day", "weekdays": [1] } }
        }), now).is_err());
    }

    #[test]
    fn unknown_fields_survive_serde_and_transition() {
        let now = 1_800_000_000_000i64;
        let base = initial_state(Some("me"));
        let mut raw = serde_json::to_value(&base).unwrap();
        raw["futureWorkspaceFlag"] = json!(true);
        raw["categories"][0]["futureCatTag"] = json!("vip");
        raw["categories"][0]["lists"][0]["futureListPref"] = json!({ "density": "compact" });
        raw["categories"][0]["lists"][0]["tasks"][0]["futureItemMeta"] = json!(42);
        raw["trash"] = json!([{
            "kind": "task",
            "entity": { "id": "t-extra", "title": "Gone", "details": "", "done": false },
            "index": 0,
            "categoryId": raw["categories"][0]["id"],
            "listId": raw["categories"][0]["lists"][0]["id"],
            "deleted": now,
            "futureTrashTag": "v8"
        }]);

        let ws: Workspace = serde_json::from_value(raw).unwrap();
        let next = transition(&ws, &json!({ "type": "task.edit", "id": ws.categories[0].lists[0].tasks[0].id, "title": "Updated" }), now + 1).unwrap();
        let out = serde_json::to_value(&next).unwrap();
        assert_eq!(out["futureWorkspaceFlag"], json!(true));
        assert_eq!(out["categories"][0]["futureCatTag"], json!("vip"));
        assert_eq!(out["categories"][0]["lists"][0]["futureListPref"], json!({ "density": "compact" }));
        assert_eq!(out["categories"][0]["lists"][0]["tasks"][0]["futureItemMeta"], json!(42));
        assert_eq!(out["trash"][0]["futureTrashTag"], json!("v8"));
        assert_eq!(
            crate::backup::serialized_backup_len(&next).unwrap(),
            crate::backup::serialize_backup(&next).unwrap().len()
        );
    }

    #[test]
    fn task_images_remove_id_preserves_concurrently_added_images() {
        let now = 1_800_000_000_000i64;
        let ws = initial_state(Some("me"));
        let task_id = ws.categories[0].lists[0].tasks[0].id.clone();
        let img1 = ImageRef {
            id: "11111111-1111-4111-8111-111111111111".into(),
            key: crate::crypto::base64url(&[1u8; 32]),
            width: 100,
            height: 100,
        };
        let img2 = ImageRef {
            id: "22222222-2222-4222-8222-222222222222".into(),
            key: crate::crypto::base64url(&[2u8; 32]),
            width: 200,
            height: 200,
        };
        let ws = transition(&ws, &json!({ "type": "task.images", "id": task_id, "images": [img1.clone(), img2.clone()] }), now).unwrap();
        let next = transition(&ws, &json!({ "type": "task.images", "id": task_id, "removeId": img1.id }), now + 1).unwrap();
        let imgs = next.categories[0].lists[0].tasks[0].images.as_ref().unwrap();
        assert_eq!(imgs.len(), 1);
        assert_eq!(imgs[0].id, img2.id);

        // Removing the last image on an otherwise empty note is still rejected.
        let notes_id = next.categories[0].lists[2].id.clone();
        let note_only_img = transition(&next, &json!({
            "type": "task.add",
            "listId": notes_id,
            "id": "photo-only",
            "title": "",
            "details": "",
            "images": [img1.clone()]
        }), now + 2).unwrap();
        assert!(transition(&note_only_img, &json!({ "type": "task.images", "id": "photo-only", "removeId": img1.id }), now + 3).is_err());
    }
}
