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

pub const WORKSPACE_VERSION: u64 = 11;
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
    let parents = group_tasks(tasks).parents;
    tasks
        .iter()
        .filter(|t| {
            t.parent_id.as_deref() == Some(parent_id)
                && (t.done || parents.get(&t.id).map(String::as_str) == Some(parent_id))
        })
        .collect()
}

/// An open task separated from its open (or missing) parent is already shown at the top level; drop the stale link
/// before a later move, completion, or deletion can put them back together and silently re-adopt it.
pub fn clear_detached_parents(tasks: &mut [Item]) {
    let parents = group_tasks(tasks).parents;
    let done_by_id: HashMap<String, bool> = tasks.iter().map(|t| (t.id.clone(), t.done)).collect();
    for task in tasks.iter_mut() {
        if task.done || parents.contains_key(&task.id) {
            continue;
        }
        if let Some(ref pid) = task.parent_id {
            if !done_by_id.get(pid).copied().unwrap_or(false) {
                task.parent_id = None;
            }
        }
    }
}

/// An item's reminder as a shared list's pointer keeps it: marked as a note's, since the workspace holds it apart from
/// the note (model.js pointerReminder; see version 11 there).
pub fn pointer_reminder(item: &Item) -> Option<Value> {
    let mut value = serde_json::to_value(own_reminder(item.reminder.as_ref()?)).ok()?;
    if is_note(item) {
        value.as_object_mut()?.insert("note".to_string(), Value::Bool(true));
    }
    Some(value)
}

/// What a reminder's notification says. A note without a title goes by the first line of its text, with the rest under
/// it (reminders.js reminderText).
pub fn reminder_text(item: &Item) -> (String, String) {
    if !item.title.is_empty() {
        return (item.title.clone(), item.details.clone());
    }
    let rest = js_trim(&item.details).split_once('\n').map_or("", |(_, rest)| js_trim(rest));
    (item_name(item), rest.to_string())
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
                    if let Some(v) = pointer_reminder(t) {
                        rems.insert(t.id.clone(), v);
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

fn value_list_reminds_of_note(list: &Value) -> bool {
    list.get("tasks")
        .and_then(|t| t.as_array())
        .is_some_and(|tasks| tasks.iter().any(value_reminds_of_note))
        || list
            .get("reminders")
            .and_then(|r| r.as_object())
            .is_some_and(|rems| rems.values().any(is_note_reminder))
}

fn value_reminds_of_note(v: &Value) -> bool {
    value_is_note(v) && v.get("reminder").is_some_and(|r| !r.is_null())
}

/// Whether a reminder in a shared list's pointer is for a note.
fn is_note_reminder(reminder: &Value) -> bool {
    reminder.get("note").and_then(|n| n.as_bool()) == Some(true)
}

/// Whether a note has a reminder, in a list, in the trash or in a shared list's pointer (model.js holdsNoteReminder).
fn holds_note_reminder(workspace: &Workspace) -> bool {
    workspace.categories.iter().any(|c| {
        c.lists.iter().any(|l| {
            l.tasks.iter().any(|t| t.reminder.is_some() && is_note(t))
                || l.reminders.as_ref().is_some_and(|rems| rems.values().any(is_note_reminder))
        })
    }) || workspace.trash.iter().any(|e| match e.kind.as_str() {
        "task" => value_reminds_of_note(&e.entity),
        "list" => value_list_reminds_of_note(&e.entity),
        "category" => e
            .entity
            .get("lists")
            .and_then(|l| l.as_array())
            .is_some_and(|lists| lists.iter().any(value_list_reminds_of_note)),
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
    if holds_note_reminder(workspace) {
        workspace.version = 11;
        return;
    }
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
                "category"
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
                    => {
                        over_old_limit = true;
                        break;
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


/// The board a new account starts with, shared with the web app.
const STARTER_CONTENT: &str = include_str!("../../../../packages/core/src/starter.json");

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BoardContent {
    next_id: usize,
    categories: Vec<CategoryContent>,
}

#[derive(Deserialize)]
struct CategoryContent {
    id: usize,
    name: String,
    icon: String,
    lists: Vec<ListContent>,
}

#[derive(Deserialize)]
struct ListContent {
    id: usize,
    name: String,
    items: Vec<ItemContent>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ItemContent {
    id: usize,
    #[serde(default)]
    note: bool,
    title: String,
    #[serde(default)]
    details: String,
    #[serde(default)]
    picture: bool,
    #[serde(default)]
    subtasks: Vec<SubtaskContent>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SubtaskContent {
    id: usize,
    title: String,
    #[serde(default)]
    details: String,
}

/// Fallible version of `board_from_content`: validates JSON and ID indices instead of panicking.
pub fn try_board_from_content(content: &str, owner: Option<&str>) -> crate::error::CoreResult<Workspace> {
    let content: BoardContent = serde_json::from_str(content)
        .map_err(|e| crate::error::CoreError::InvalidInput(format!("Invalid board content: {e}")))?;
    if content.next_id < 1 {
        return Err(crate::error::CoreError::InvalidInput("Board content next_id must be >= 1.".to_string()));
    }
    let mut seeded = owner
        .filter(|s| !s.is_empty())
        .map(|o| SeededWords::new(&format!("noticas.starter.v1:{o}")));
    let ids: Vec<String> = (1..content.next_id)
        .map(|_| seeded.as_mut().map_or_else(random_uuid, |words| words.next_uuid()))
        .collect();
    let id_of = |number: usize| -> crate::error::CoreResult<String> {
        ids.get(number.wrapping_sub(1))
            .filter(|_| number >= 1)
            .cloned()
            .ok_or_else(|| crate::error::CoreError::InvalidInput(format!("Board content ID {number} out of range.")))
    };
    let mut categories = Vec::with_capacity(content.categories.len());
    for category in &content.categories {
        let mut lists = Vec::with_capacity(category.lists.len());
        for list in &category.lists {
            let mut tasks = Vec::new();
            for item in &list.items {
                let parent_id = id_of(item.id)?;
                tasks.push(Item {
                    id: parent_id.clone(),
                    kind: item.note.then(|| "note".to_string()),
                    title: item.title.clone(),
                    details: item.details.clone(),
                    images: item.picture.then(|| vec![starter_image(owner)]),
                    ..Default::default()
                });
                for child in &item.subtasks {
                    tasks.push(Item {
                        id: id_of(child.id)?,
                        title: child.title.clone(),
                        details: child.details.clone(),
                        parent_id: Some(parent_id.clone()),
                        ..Default::default()
                    });
                }
            }
            lists.push(List {
                id: id_of(list.id)?,
                name: list.name.clone(),
                tasks,
                ..Default::default()
            });
        }
        categories.push(Category {
            id: id_of(category.id)?,
            name: category.name.clone(),
            icon: Some(category.icon.clone()),
            lists,
            ..Default::default()
        });
    }
    let mut ws = Workspace {
        version: 2,
        selected_id: categories.first().map(|category| category.id.clone()),
        categories,
        haptics: true,
        trash: Vec::new(),
        ..Default::default()
    };
    stamp_version(&mut ws);
    Ok(ws)
}

/// Exact port of `packages/core/src/model.js:boardFromContent(content, owner)`: an item's number says which of the
/// owner's seeded IDs it takes. The content ships with the app, so one that can't be read is a mistake in the build.
pub fn board_from_content(content: &str, owner: Option<&str>) -> Workspace {
    try_board_from_content(content, owner).expect("bundled board content")
}

/// The workspace a new account starts with, whose content is `packages/core/src/starter.json`.
pub fn initial_state(owner: Option<&str>) -> Workspace {
    board_from_content(STARTER_CONTENT, owner)
}

pub struct GroupedTasks<'a> {
    pub active: Vec<&'a Item>,
    pub completed: Vec<&'a Item>,
    pub parents: HashMap<String, String>,
}

pub fn group_tasks(tasks: &[Item]) -> GroupedTasks<'_> {
    let active: Vec<&Item> = tasks.iter().filter(|t| !t.done).collect();
    let mut completed: Vec<&Item> = tasks.iter().filter(|t| t.done).collect();
    completed.sort_by_key(|a| std::cmp::Reverse(a.completed_order.unwrap_or(0)));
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
    // Sorted, a list shows its open tasks first and its notes after them, each sorted (model.js sortedTaskGroups).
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
    type KeyedTask<'a> = (&'a Item, String);
    type KeyedUnit<'a> = (&'a Item, String, Vec<KeyedTask<'a>>);
    let mut keyed_units: Vec<KeyedUnit<'_>> = units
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
    let mut keyed_notes: Vec<(&Item, String)> = notes
        .into_iter()
        .map(|n| {
            let nk = item_name(n).to_lowercase();
            (n, nk)
        })
        .collect();
    keyed_notes.sort_by(|(a, ak), (b, bk)| cmp_keyed(a, ak, b, bk));
    for (n, _) in keyed_notes {
        active.push(n);
    }
    let completed = if sort_order == "name" {
        // Sort completed tasks by name as well, keeping subtask blocks under their parent (model.js).
        let mut comp_units: Vec<KeyedUnit<'_>> = Vec::new();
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

fn has_next(item: &Item) -> bool {
    item.reminder.as_ref().is_some_and(|r| r.next.is_some())
}

pub fn to_note(item: &mut Item, now_ms: i64) {
    // A completed task's reminder has been and gone, so only an open one's stays.
    if item.done || has_next(item) {
        item.reminder = None;
    }
    item.kind = Some("note".to_string());
    item.done = false;
    item.completed_order = None;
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
            if item.done || item.completed_order.is_some() || has_next(item) || item.parent_id.is_some() {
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

/// Turns the task at `index` into a note or the note into a task, in place (model.js setItemKind). An open one's
/// reminder stays with it, and a task's subtasks stay where they are as tasks of their own.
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

#[inline]
fn is_combining_diacritic(c: char) -> bool {
    matches!(
        c as u32,
        0x0300..=0x036F | 0x1AB0..=0x1AFF | 0x1DC0..=0x1DFF | 0x20D0..=0x20FF | 0xFE20..=0xFE2F
    )
}

fn fold_accents_lower(s: &str) -> String {
    if s.is_ascii() {
        return s.to_ascii_lowercase();
    }
    let mut out = String::with_capacity(s.len());
    for c in s.nfd() {
        if !is_combining_diacritic(c) {
            for lc in c.to_lowercase() {
                out.push(lc);
            }
        }
    }
    out
}

struct FoldedSearchText {
    lower: String,
    chars: Vec<char>,
    orig_starts: Vec<usize>,
    orig_ends: Vec<usize>,
}

fn fold_search_text(nfc: &str) -> FoldedSearchText {
    if nfc.is_ascii() {
        let lower = nfc.to_ascii_lowercase();
        let chars: Vec<char> = lower.chars().collect();
        let orig_starts: Vec<usize> = (0..chars.len()).collect();
        let orig_ends: Vec<usize> = (1..=chars.len()).collect();
        return FoldedSearchText {
            lower,
            chars,
            orig_starts,
            orig_ends,
        };
    }
    let mut lower = String::with_capacity(nfc.len());
    let mut chars = Vec::with_capacity(nfc.len());
    let mut orig_starts = Vec::with_capacity(nfc.len());
    let mut orig_ends = Vec::with_capacity(nfc.len());
    let mut u16_pos = 0usize;
    for ch in nfc.chars() {
        let start = u16_pos;
        let end = u16_pos + ch.len_utf16();
        u16_pos = end;
        let mut emitted = false;
        for dc in ch.nfd() {
            if is_combining_diacritic(dc) {
                continue;
            }
            for lc in dc.to_lowercase() {
                lower.push(lc);
                chars.push(lc);
                orig_starts.push(start);
                orig_ends.push(end);
                emitted = true;
            }
        }
        if !emitted {
            if let Some(last_end) = orig_ends.last_mut() {
                *last_end = end;
            }
        }
    }
    FoldedSearchText {
        lower,
        chars,
        orig_starts,
        orig_ends,
    }
}

fn find_word_matches_folded(folded: &FoldedSearchText, word_vecs: &[Vec<char>]) -> Vec<(usize, usize)> {
    let lower_chars = &folded.chars;

    let mut ranges = Vec::new();
    for w_chars in word_vecs {
        if w_chars.is_empty() || w_chars.len() > lower_chars.len() {
            continue;
        }
        let mut i = 0;
        while i + w_chars.len() <= lower_chars.len() {
            if lower_chars[i..i + w_chars.len()] == w_chars[..] {
                ranges.push((folded.orig_starts[i], folded.orig_ends[i + w_chars.len() - 1]));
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

fn find_phrase_folded(folded: &FoldedSearchText, word_vecs: &[Vec<char>]) -> Option<(usize, usize)> {
    if word_vecs.is_empty() {
        return None;
    }
    let chars = &folded.chars;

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
        if ok && pos > start {
            return Some((folded.orig_starts[start], folded.orig_ends[pos - 1]));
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
    let folded_term = fold_accents_lower(&term);
    let raw_words: Vec<String> = folded_term
        .split(is_js_whitespace)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .collect();
    if raw_words.is_empty() {
        return Vec::new();
    }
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
                let title_folded = fold_search_text(&title_nfc);
                let all_in_title = unique_words.iter().all(|w| title_folded.lower.contains(w.as_str()));

                let details_empty = task.details.is_empty();
                let (details_nfc, details_folded) = if details_empty {
                    (
                        std::borrow::Cow::Borrowed(""),
                        FoldedSearchText {
                            lower: String::new(),
                            chars: Vec::new(),
                            orig_starts: Vec::new(),
                            orig_ends: Vec::new(),
                        },
                    )
                } else {
                    let dn = nfc_cow(&task.details);
                    let df = fold_search_text(&dn);
                    (dn, df)
                };
                let all_anywhere = all_in_title
                    || (!details_empty
                        && unique_words.iter().all(|w| {
                            title_folded.lower.contains(w.as_str())
                                || details_folded.lower.contains(w.as_str())
                        }));
                if !all_anywhere {
                    continue;
                }

                let title_phrase = if all_in_title {
                    find_phrase_folded(&title_folded, &raw_word_vecs)
                } else {
                    None
                };
                let all_in_details = !details_empty
                    && unique_words.iter().all(|w| details_folded.lower.contains(w.as_str()));
                let details_phrase = if all_in_details {
                    find_phrase_folded(&details_folded, &raw_word_vecs)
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

                let title_matches = find_word_matches_folded(&title_folded, &unique_word_vecs);
                let details_matches_all = if details_empty {
                    Vec::new()
                } else {
                    find_word_matches_folded(&details_folded, &unique_word_vecs)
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
                    let preview_folded = fold_search_text(&preview);
                    let mut em = find_word_matches_folded(&preview_folded, &unique_word_vecs);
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
