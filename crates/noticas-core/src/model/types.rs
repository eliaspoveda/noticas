use crate::reminders::{own_reminder, Reminder, DEFAULT_REMINDER_TIME};
use crate::seeded::{random_uuid, starter_image, ImageRef, SeededWords};
use crate::unicode_tables::{
    is_emoji_modifier, is_extended_pictographic, is_js_whitespace, is_regional_indicator, js_trim,
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};
use unicode_normalization::UnicodeNormalization;
use unicode_segmentation::UnicodeSegmentation;

pub const WORKSPACE_VERSION: u64 = 10;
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
    "home", "briefcase", "cart", "book", "idea", "star", "heart", "smile", "baby", "suitcase",
    "car", "train", "dumbbell", "food", "coffee", "cake", "music", "headphones", "camera", "film",
    "game", "puzzle", "gift", "balloon", "money", "school", "code", "palette", "scissors", "leaf",
    "flower", "tree", "paw", "wrench", "broom", "shirt", "bed", "box", "calendar", "health", "flag",
    "trophy", "rocket", "mail", "plane", "map", "globe", "mountain", "tent", "umbrella", "anchor",
    "bike", "ball", "pill", "phone", "chat", "tag", "chart", "target", "clipboard", "pencil",
    "lock", "key", "shield", "cloud", "bolt", "flame", "clock", "sun", "moon", "folder",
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
    /// When the category was archived: out of sight, kept whole, still counted (model.js isArchivedCategory).
    #[serde(rename = "archivedAt", skip_serializing_if = "Option::is_none")]
    pub archived_at: Option<i64>,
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
    #[serde(rename = "sortOrder", skip_serializing_if = "Option::is_none")]
    pub sort_order: Option<String>,
    /// When the list was archived on its own: out of sight, kept whole, still counted (model.js isArchivedList).
    #[serde(rename = "archivedAt", skip_serializing_if = "Option::is_none")]
    pub archived_at: Option<i64>,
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
    /// `Some("note")` for a note; a task has no kind (model.js isNote).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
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

pub fn normalize_search_query(query: &str) -> String {
    let term: String = js_trim(query).nfc().collect();
    if term.graphemes(true).count() < 2 {
        String::new()
    } else {
        term
    }
}

/// A list holds tasks and notes in one order; a note is marked `kind: "note"` and an item without a kind is a task
/// (model.js isNote).
pub fn is_note(item: &Item) -> bool {
    item.kind.as_deref() == Some("note")
}

pub fn is_shared_list(list: &List) -> bool {
    list.shared_id.is_some()
}

/// Puts each of `own` back among `lists` where it stands in `before` (list IDs, in order): after the nearest list
/// ahead of it there that is among them, or first when none is (helpers.js inTheirPlaces).
pub fn put_in_their_places(before: &[String], lists: &mut Vec<List>, own: Vec<List>) {
    for list in own {
        let index = before.iter().position(|id| *id == list.id).unwrap_or(0);
        let at = before[..index]
            .iter()
            .rev()
            .find_map(|ahead| lists.iter().position(|l| l.id == *ahead))
            .map_or(0, |i| i + 1);
        lists.insert(at, list);
    }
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
        Some("reminder") => "reminder",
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

fn value_is_note(v: &Value) -> bool {
    v.get("kind").and_then(|k| k.as_str()) == Some("note")
}

fn value_list_holds_note(list: &Value) -> bool {
    list.get("tasks")
        .and_then(|t| t.as_array())
        .is_some_and(|tasks| tasks.iter().any(value_is_note))
}

/// Whether a workspace holds a note, in a list or in the trash (model.js holdsNote).
fn holds_note(workspace: &Workspace) -> bool {
    workspace
        .categories
        .iter()
        .any(|c| c.lists.iter().any(|l| l.tasks.iter().any(is_note)))
        || workspace.trash.iter().any(|e| match e.kind.as_str() {
            "task" => value_is_note(&e.entity),
            "list" => value_list_holds_note(&e.entity),
            "category" => e
                .entity
                .get("lists")
                .and_then(|l| l.as_array())
                .is_some_and(|lists| lists.iter().any(value_list_holds_note)),
            _ => false,
        })
}

/// Whether a category is archived (model.js isArchivedCategory).
pub fn is_archived_category(category: &Category) -> bool {
    category.archived_at.is_some()
}

/// Whether a list is archived on its own (model.js isArchivedList).
pub fn is_archived_list(list: &List) -> bool {
    list.archived_at.is_some()
}

/// Exact port of `packages/core/src/model.js:stampVersion`.
pub fn stamp_version(workspace: &mut Workspace) {
    if workspace.categories.iter().any(|c| c.lists.iter().any(is_archived_list)) {
        workspace.version = 10;
        return;
    }
    if workspace.categories.iter().any(is_archived_category) {
        workspace.version = 9;
        return;
    }
    if holds_note(workspace) {
        workspace.version = 8;
        return;
    }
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
        kind: Some("note".to_string()),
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
            // A note is never a parent.
            root = if is_note(task) { None } else { Some(task.id.as_str()) };
        }
    }
    GroupedTasks {
        active,
        completed,
        parents,
    }
}

fn natural_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    let mut ai = a.chars().peekable();
    let mut bi = b.chars().peekable();
    loop {
        match (ai.peek().copied(), bi.peek().copied()) {
            (None, None) => return std::cmp::Ordering::Equal,
            (None, Some(_)) => return std::cmp::Ordering::Less,
            (Some(_), None) => return std::cmp::Ordering::Greater,
            (Some(ac), Some(bc)) if ac.is_ascii_digit() && bc.is_ascii_digit() => {
                let mut a_digits = String::new();
                while let Some(&c) = ai.peek() {
                    if c.is_ascii_digit() {
                        a_digits.push(c);
                        ai.next();
                    } else {
                        break;
                    }
                }
                let mut b_digits = String::new();
                while let Some(&c) = bi.peek() {
                    if c.is_ascii_digit() {
                        b_digits.push(c);
                        bi.next();
                    } else {
                        break;
                    }
                }
                let a_trim = a_digits.trim_start_matches('0');
                let b_trim = b_digits.trim_start_matches('0');
                let ord = a_trim.len().cmp(&b_trim.len()).then_with(|| a_trim.cmp(b_trim));
                if ord != std::cmp::Ordering::Equal {
                    return ord;
                }
            }
            (Some(ac), Some(bc)) => {
                ai.next();
                bi.next();
                let ord = ac.cmp(&bc);
                if ord != std::cmp::Ordering::Equal {
                    return ord;
                }
            }
        }
    }
}

pub fn sorted_task_groups<'a>(tasks: &'a [Item], sort_order: &str) -> GroupedTasks<'a> {
    let grouped = group_tasks(tasks);
    if sort_order == "manual" {
        return grouped;
    }
    // Group active tasks into (root, children) units and sort roots (and children within each root)
    // Sorted, a list shows its open tasks first and its notes after them: by name the notes are sorted too, by
    // reminder they keep their own order (model.js sortedTaskGroups).
    let notes: Vec<&Item> = grouped.active.iter().copied().filter(|t| is_note(t)).collect();
    let mut units: Vec<(&Item, Vec<&Item>)> = Vec::new();
    for task in grouped.active.iter().filter(|t| !is_note(t)) {
        if grouped.parents.contains_key(&task.id) {
            if let Some(last) = units.last_mut() {
                last.1.push(*task);
            }
        } else {
            units.push((*task, Vec::new()));
        }
    }
    let mut keyed_units: Vec<(&Item, String, Vec<(&Item, String)>)> = units
        .into_iter()
        .map(|(root, subs)| {
            let rk = item_name(root).to_lowercase();
            let ksubs = subs
                .into_iter()
                .map(|s| {
                    let sk = item_name(s).to_lowercase();
                    (s, sk)
                })
                .collect();
            (root, rk, ksubs)
        })
        .collect();
    let cmp_keyed = |a: &Item, ak: &str, b: &Item, bk: &str| -> std::cmp::Ordering {
        if sort_order == "reminder" {
            match (&a.reminder, &b.reminder) {
                (Some(ra), Some(rb)) => reminder_key(ra).cmp(&reminder_key(rb)),
                (Some(_), None) => std::cmp::Ordering::Less,
                (None, Some(_)) => std::cmp::Ordering::Greater,
                (None, None) => std::cmp::Ordering::Equal,
            }
        } else {
            natural_cmp(ak, bk)
        }
    };
    keyed_units.sort_by(|(a, ak, _), (b, bk, _)| cmp_keyed(a, ak, b, bk));
    let mut active = Vec::with_capacity(grouped.active.len());
    for (root, _, mut subs) in keyed_units {
        subs.sort_by(|(a, ak), (b, bk)| cmp_keyed(a, ak, b, bk));
        active.push(root);
        for (s, _) in subs {
            active.push(s);
        }
    }
    let completed = if sort_order == "name" {
        let mut keyed_notes: Vec<(&Item, String)> = notes
            .into_iter()
            .map(|n| {
                let nk = item_name(n).to_lowercase();
                (n, nk)
            })
            .collect();
        keyed_notes.sort_by(|(_, ak), (_, bk)| natural_cmp(ak, bk));
        for (n, _) in keyed_notes {
            active.push(n);
        }
        // Sort completed tasks by name as well, keeping subtask blocks under their parent (model.js).
        let mut comp_units: Vec<(&Item, String, Vec<(&Item, String)>)> = Vec::new();
        for task in &grouped.completed {
            if grouped.parents.contains_key(&task.id) {
                if let Some(last) = comp_units.last_mut() {
                    last.2.push((*task, item_name(task).to_lowercase()));
                    continue;
                }
            }
            comp_units.push((*task, item_name(task).to_lowercase(), Vec::new()));
        }
        comp_units.sort_by(|(_, ak, _), (_, bk, _)| natural_cmp(ak, bk));
        let mut sorted_comp = Vec::with_capacity(grouped.completed.len());
        for (root, _, mut subs) in comp_units {
            subs.sort_by(|(_, ak), (_, bk)| natural_cmp(ak, bk));
            sorted_comp.push(root);
            for (s, _) in subs {
                sorted_comp.push(s);
            }
        }
        sorted_comp
    } else {
        active.extend(notes);
        grouped.completed
    };
    GroupedTasks {
        active,
        completed,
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
    let group_positions: Vec<(usize, usize)> = {
        let mut group_idx: HashMap<&str, usize> = HashMap::with_capacity(group_ids.len());
        for (i, t) in tasks.iter().enumerate() {
            if group_set.contains(t.id.as_str()) {
                group_idx.insert(t.id.as_str(), i);
            }
        }
        group_ids
            .iter()
            .enumerate()
            .filter_map(|(pos, gid)| group_idx.get(gid.as_str()).map(|&idx| (pos, idx)))
            .collect()
    };
    if first_order > max_safe - group_ids.len() as i64 {
        let total = (group_ids.len() + other_completed.len()) as i64;
        let mut pos = 0i64;
        for (_, idx) in group_positions {
            tasks[idx].completed_order = Some(total - pos);
            pos += 1;
        }
        for idx in other_completed {
            tasks[idx].completed_order = Some(total - pos);
            pos += 1;
        }
    } else {
        let n = group_ids.len() as i64;
        for (i, idx) in group_positions {
            tasks[idx].completed_order = Some(first_order + n - i as i64);
        }
    }
}

pub fn to_note(item: &mut Item, now_ms: i64) {
    item.kind = Some("note".to_string());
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
    item.kind = None;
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

/// Gives each item the form of its kind: a note loses what only a task has, and a task what only a note has. A task
/// whose parent is a note stands on its own. `items` is a whole list's (model.js fitItems).
pub fn fit_items(items: &mut [Item], now_ms: i64) {
    for item in items.iter_mut() {
        if is_note(item) {
            if item.done || item.completed_order.is_some() || item.reminder.is_some() || item.parent_id.is_some() {
                to_note(item, now_ms);
            }
        } else if item.kind.is_some()
            || item.created.is_some()
            || item.edited.is_some()
            || js_trim(&item.title).is_empty()
        {
            to_task(item);
        }
    }
    let notes: HashSet<String> = items.iter().filter(|i| is_note(i)).map(|i| i.id.clone()).collect();
    for item in items.iter_mut() {
        if item.parent_id.as_ref().is_some_and(|p| notes.contains(p)) {
            item.parent_id = None;
        }
    }
}

/// Turns the task at `index` into a note or the note into a task, in place (model.js setItemKind). A task's reminder
/// goes with it, and its subtasks stay where they are as tasks of their own.
pub fn set_item_kind(tasks: &mut [Item], index: usize, note: bool, now_ms: i64) {
    if note {
        if is_note(&tasks[index]) {
            return;
        }
        let id = tasks[index].id.clone();
        for child in tasks.iter_mut() {
            if child.parent_id.as_deref() == Some(id.as_str()) {
                child.parent_id = None;
            }
        }
        let item = &mut tasks[index];
        to_note(item, now_ms);
        item.created = Some(now_ms);
        item.edited = Some(now_ms);
    } else if is_note(&tasks[index]) {
        to_task(&mut tasks[index]);
    }
}

// TEMPORARY: lists were once for tasks or for notes, a notes list marked `kind: "notes"` and its items unmarked.
// These turn every such list into a plain one whose items are marked as notes, in the workspace, its trash, the
// contents of shared lists and the shared lists of backups (model.js convertNotesLists). Remove them, with every
// caller, once every account and shared list has been saved by a Noticas that has them (workspace version 8, shared
// list version 2), as the plan for mixed lists says.

/// TEMPORARY (see above): marks one item, as JSON, as a note.
pub fn mark_note_value(item: &mut Value) {
    let Some(obj) = item.as_object_mut() else {
        return;
    };
    obj.insert("kind".to_string(), Value::String("note".to_string()));
    obj.insert("done".to_string(), Value::Bool(false));
    obj.remove("completedOrder");
    obj.remove("reminder");
    obj.remove("parentId");
}

/// TEMPORARY (see above): marks one item as a note, without inventing its times.
pub fn mark_note(item: &mut Item) {
    item.kind = Some("note".to_string());
    item.done = false;
    item.completed_order = None;
    item.reminder = None;
    item.parent_id = None;
}

/// TEMPORARY (see above): converts a list given as JSON. Returns its ID when it was a notes list.
pub fn convert_notes_list_value(list: &mut Value) -> Option<String> {
    let obj = list.as_object_mut()?;
    if obj.get("kind").and_then(|v| v.as_str()) != Some("notes") {
        return None;
    }
    obj.remove("kind");
    if obj.get("sortOrder").and_then(|v| v.as_str()) == Some("reminder") {
        obj.remove("sortOrder");
    }
    if let Some(tasks) = obj.get_mut("tasks").and_then(|v| v.as_array_mut()) {
        for item in tasks {
            mark_note_value(item);
        }
    }
    Some(obj.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string())
}

/// TEMPORARY (see above): converts a typed list, whose old kind is kept in `extra`. Returns whether it was a notes
/// list.
pub fn convert_notes_list(list: &mut List) -> bool {
    if list.extra.get("kind").and_then(|v| v.as_str()) != Some("notes") {
        return false;
    }
    list.extra.remove("kind");
    if list.sort_order.as_deref() == Some("reminder") {
        list.sort_order = None;
    }
    for item in &mut list.tasks {
        mark_note(item);
    }
    true
}

/// TEMPORARY (see above): the same for a whole workspace, its trash included, re-stamping its version when anything
/// changed (model.js convertWorkspaceNotesLists).
pub fn convert_workspace_notes_lists(workspace: &mut Workspace) {
    let mut notes_lists: HashSet<String> = HashSet::new();
    for cat in &mut workspace.categories {
        for list in &mut cat.lists {
            if convert_notes_list(list) {
                notes_lists.insert(list.id.clone());
            }
        }
    }
    for entry in &mut workspace.trash {
        match entry.kind.as_str() {
            "list" => notes_lists.extend(convert_notes_list_value(&mut entry.entity)),
            "category" => {
                if let Some(lists) = entry.entity.get_mut("lists").and_then(|v| v.as_array_mut()) {
                    for list in lists {
                        notes_lists.extend(convert_notes_list_value(list));
                    }
                }
            }
            _ => {}
        }
    }
    // Deleted items keep their list's kind through `listId`.
    for entry in &mut workspace.trash {
        if entry.kind == "task" && entry.list_id.as_ref().is_some_and(|l| notes_lists.contains(l)) {
            mark_note_value(&mut entry.entity);
        }
    }
    if !notes_lists.is_empty() {
        stamp_version(workspace);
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

#[inline]
fn contains_ascii_ignore_case(haystack: &str, needle_lower_ascii: &str) -> bool {
    let hb = haystack.as_bytes();
    let nb = needle_lower_ascii.as_bytes();
    if nb.is_empty() {
        return true;
    }
    if nb.len() > hb.len() {
        return false;
    }
    let first = nb[0];
    let last_start = hb.len() - nb.len();
    let mut i = 0;
    while i <= last_start {
        if hb[i].to_ascii_lowercase() == first {
            let mut matched = true;
            let mut j = 1;
            while j < nb.len() {
                if hb[i + j].to_ascii_lowercase() != nb[j] {
                    matched = false;
                    break;
                }
                j += 1;
            }
            if matched {
                return true;
            }
        }
        i += 1;
    }
    false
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
    let all_words_ascii = unique_words.iter().all(|w| w.is_ascii());
    let raw_word_vecs: Vec<Vec<char>> = raw_words.iter().map(|w| w.chars().collect()).collect();
    let unique_word_vecs: Vec<Vec<char>> = unique_words.iter().map(|w| w.chars().collect()).collect();

    let mut hits = Vec::new();
    for cat in &workspace.categories {
        for list in &cat.lists {
            for task in &list.tasks {
                // Zero-allocation fast reject for ASCII tasks + ASCII queries.
                if all_words_ascii && task.title.is_ascii() && task.details.is_ascii() {
                    let all_in_title = unique_words
                        .iter()
                        .all(|w| contains_ascii_ignore_case(&task.title, w));
                    if !all_in_title {
                        if task.details.is_empty() {
                            continue;
                        }
                        let all_anywhere = unique_words.iter().all(|w| {
                            contains_ascii_ignore_case(&task.title, w)
                                || contains_ascii_ignore_case(&task.details, w)
                        });
                        if !all_anywhere {
                            continue;
                        }
                    }
                }

                let title_nfc = nfc_cow(&task.title);
                let title_lower = if title_nfc.is_ascii() {
                    title_nfc.to_ascii_lowercase()
                } else {
                    title_nfc.to_lowercase()
                };
                let all_in_title = unique_words.iter().all(|w| title_lower.contains(w.as_str()));

                let details_empty = task.details.is_empty();
                let (details_nfc, details_lower) = if details_empty {
                    (std::borrow::Cow::Borrowed(""), String::new())
                } else {
                    let dn = nfc_cow(&task.details);
                    let dl = if dn.is_ascii() {
                        dn.to_ascii_lowercase()
                    } else {
                        dn.to_lowercase()
                    };
                    (dn, dl)
                };
                let all_anywhere = all_in_title
                    || (!details_empty
                        && unique_words
                            .iter()
                            .all(|w| title_lower.contains(w.as_str()) || details_lower.contains(w.as_str())));
                if !all_anywhere {
                    continue;
                }

                let title_phrase = if all_in_title {
                    find_phrase_utf16_lower(&title_lower, &raw_word_vecs)
                } else {
                    None
                };
                let all_in_details = !details_empty
                    && unique_words.iter().all(|w| details_lower.contains(w.as_str()));
                let details_phrase = if all_in_details {
                    find_phrase_utf16_lower(&details_lower, &raw_word_vecs)
                } else {
                    None
                };

                let title_u16_len = if title_nfc.is_ascii() {
                    title_nfc.len()
                } else {
                    utf16_len(&title_nfc)
                };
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
                let details_matches_all = if details_empty {
                    Vec::new()
                } else {
                    find_word_matches_utf16_lower(&details_lower, &unique_word_vecs)
                };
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
                            let between = String::from_utf16_lossy(&details_u16[start..m_start]);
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
                    let preview = String::from_utf16_lossy(&details_u16[start..end]);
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

pub fn reminder_key(r: &Reminder) -> String {
    format!("{}T{}", r.date, r.time.as_deref().unwrap_or(DEFAULT_REMINDER_TIME))
}
