pub use super::{board::*, search::*, starter::*, text::*, version::*};
use crate::reminders::{Reminder, DEFAULT_REMINDER_TIME};
use crate::seeded::ImageRef;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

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

// @generated:category-icons:start
pub const CATEGORY_ICONS: &[&str] = &[
    "folder", "check", "inbox", "home", "briefcase", "cart", "bag", "book",
    "idea", "sparkle", "star", "heart", "smile", "baby", "suitcase", "car",
    "train", "plane", "bike", "compass", "map", "globe", "mountain", "tent",
    "umbrella", "anchor", "dumbbell", "ball", "food", "coffee", "cake", "wine",
    "music", "headphones", "mic", "camera", "image", "film", "game", "puzzle",
    "ticket", "gift", "balloon", "trophy", "crown", "diamond", "money", "wallet",
    "school", "flask", "code", "monitor", "palette", "brush", "scissors", "leaf",
    "flower", "tree", "paw", "wrench", "hammer", "broom", "shirt", "bed",
    "box", "archive", "calendar", "clock", "bell", "health", "pill", "flag",
    "target", "rocket", "mail", "phone", "chat", "megaphone", "tag", "chart",
    "clipboard", "file", "pencil", "bookmark", "pin", "lock", "key", "shield",
    "gear", "cloud", "droplet", "snowflake", "bolt", "flame", "sun", "moon",
];
// @generated:category-icons:end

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

/// A list holds tasks and notes in one order; a note is marked `kind: "note"` and an item without a kind is a task
/// (model.js isNote).
pub fn is_note(item: &Item) -> bool {
    item.kind.as_deref() == Some("note")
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

/// Whether a category is archived (model.js isArchivedCategory).
pub fn is_archived_category(category: &Category) -> bool {
    category.archived_at.is_some()
}

/// Whether a list is archived on its own (model.js isArchivedList).
pub fn is_archived_list(list: &List) -> bool {
    list.archived_at.is_some()
}

pub fn sort_order_of(list: &List) -> &'static str {
    match list.sort_order.as_deref() {
        Some("name") => "name",
        Some("reminder") => "reminder",
        _ => "manual",
    }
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
