// Port of packages/core/src/google-keep.js.
// Imports from a Google Takeout export of Google Keep (.zip or a single Keep .json file)
// into new "Google Keep" Noticas categories.
use crate::backup::{
    encode_workspace_data, extract_zip_entry, is_zip, list_zip_entries, serialize_backup,
};
use crate::error::{CoreError, CoreResult, WorkspaceLimitDetail};
use crate::model::{
    has_list_title_text, one_line, transition, utf16_len, Category, Item, List, Workspace,
    CATEGORY_NAME_LIMIT, DETAILS_LIMIT, LIST_NAME_LIMIT, MAX_IMAGES_PER_ITEM, TITLE_LIMIT,
};
use crate::reminders::now_unix_ms;
use crate::seeded::{random_uuid, ImageRef};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use unicode_normalization::UnicodeNormalization;

pub const MAX_GOOGLE_KEEP_FILE_BYTES: usize = 128 * 1024 * 1024;
pub const MAX_GOOGLE_KEEP_JSON_BYTES: usize = 4 * 1024 * 1024;
pub const MAX_GOOGLE_KEEP_TOTAL_JSON_BYTES: usize = 64 * 1024 * 1024;
pub const MAX_GOOGLE_KEEP_JSON_ENTRIES: usize = 10_000;
pub const MAX_GOOGLE_KEEP_IMAGE_BYTES: usize = 20 * 1024 * 1024;
pub const GOOGLE_KEEP_CATEGORY: &str = "Google Keep";
pub const KEEP_UNLABELED_LIST: &str = "Notes";
pub const KEEP_ARCHIVE_LIST: &str = "Archive from Keep";
pub const LISTS_PER_CATEGORY: usize = 30;
pub const MAX_CATEGORIES: usize = 25;
pub const TASKS_PER_LIST: usize = 500;
pub const TASKS_PER_WORKSPACE: usize = 2000;
const MAX_SAFE_INT: i64 = 9_007_199_254_740_991;

const KEEP_SCHEMA_KEYS: &[&str] = &[
    "textContent",
    "listContent",
    "isTrashed",
    "isArchived",
    "isPinned",
    "userEditedTimestampUsec",
    "createdTimestampUsec",
    "color",
    "attachments",
    "labels",
    "annotations",
];

fn not_google_keep() -> CoreError {
    CoreError::GoogleKeepFile(
        "This isn’t a Google Keep export. Choose the .zip file from Google Takeout, or a Keep .json file."
            .to_string(),
    )
}

fn limit_err(message: impl Into<String>) -> CoreError {
    CoreError::workspace_limit(WorkspaceLimitDetail {
        message: message.into(),
        code: None,
        shared: None,
        list_id: None,
        list_name: None,
        shared_list: None,
        category_name: None,
    })
}

fn format_with_commas(n: usize) -> String {
    let s = n.to_string();
    let bytes = s.as_bytes();
    let mut out = String::with_capacity(s.len() + s.len() / 3);
    for (i, &b) in bytes.iter().enumerate() {
        if i > 0 && (bytes.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(b as char);
    }
    out
}

fn plural(n: usize, one: &str, many: &str) -> String {
    format!("{} {}", format_with_commas(n), if n == 1 { one } else { many })
}

fn shorten(value: &str, limit: usize) -> String {
    if utf16_len(value) <= limit {
        return value.to_string();
    }
    let max_units = limit.saturating_sub(1);
    let mut units = 0usize;
    let mut cut = 0usize;
    for (idx, ch) in value.char_indices() {
        let w = ch.len_utf16();
        if units + w > max_units {
            break;
        }
        units += w;
        cut = idx + ch.len_utf8();
    }
    format!("{}…", value[..cut].trim_end())
}

fn clean(value: Option<&Value>) -> String {
    value
        .and_then(|v| v.as_str())
        .map(|s| s.replace("\r\n", "\n").replace('\r', "\n").trim().to_string())
        .unwrap_or_default()
}

fn collapse_spaces(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn usec_to_ms(value: Option<&Value>) -> Option<i64> {
    let n = match value? {
        Value::Number(num) => num.as_i64().or_else(|| num.as_f64().map(|f| f as i64))?,
        Value::String(s) => s.trim().parse::<i64>().ok()?,
        _ => return None,
    };
    if n <= 0 {
        return None;
    }
    let ms = n / 1000;
    if ms > 0 && ms <= MAX_SAFE_INT {
        Some(ms)
    } else {
        None
    }
}

fn normalize_path(path: &str) -> String {
    path.replace('\\', "/").trim_start_matches('/').to_string()
}

fn dir_of(path: &str) -> String {
    let norm = normalize_path(path);
    match norm.rfind('/') {
        Some(idx) => norm[..=idx].to_string(),
        None => String::new(),
    }
}

fn base_of(path: &str) -> String {
    let norm = normalize_path(path);
    match norm.rfind('/') {
        Some(idx) => norm[idx + 1..].to_string(),
        None => norm,
    }
}

fn jpeg_variants(name: &str) -> Vec<String> {
    let lower = name.to_ascii_lowercase();
    if let Some(stem) = lower.strip_suffix(".jpeg") {
        vec![lower.clone(), format!("{stem}.jpg")]
    } else if let Some(stem) = lower.strip_suffix(".jpg") {
        vec![lower.clone(), format!("{stem}.jpeg")]
    } else {
        vec![lower]
    }
}

fn is_image_attachment(file_path: &str, mimetype: &str) -> bool {
    let mime = mimetype.trim().to_ascii_lowercase();
    if !mime.is_empty() {
        return mime.starts_with("image/");
    }
    let lower = file_path.trim().to_ascii_lowercase();
    lower.ends_with(".jpg")
        || lower.ends_with(".jpeg")
        || lower.ends_with(".png")
        || lower.ends_with(".webp")
        || lower.ends_with(".gif")
}

fn is_http_url(s: &str) -> bool {
    let lower = s.to_ascii_lowercase();
    let Some(rest) = lower
        .strip_prefix("https://")
        .or_else(|| lower.strip_prefix("http://"))
    else {
        return false;
    };
    !rest.is_empty() && !s.chars().any(|c| c.is_whitespace())
}

fn is_keep_dir_json(name: &str) -> bool {
    let lower = normalize_path(name).to_ascii_lowercase();
    if !lower.ends_with(".json") {
        return false;
    }
    if let Some(rest) = lower.strip_prefix("keep/") {
        return !rest.contains('/');
    }
    if let Some(pos) = lower.find("/keep/") {
        return !lower[pos + 6..].contains('/');
    }
    false
}

fn is_fallback_json(name: &str) -> bool {
    let lower = normalize_path(name).to_ascii_lowercase();
    lower.ends_with(".json")
        && lower != "tasks.json"
        && !lower.ends_with("/tasks.json")
        && lower != "archive_browser.json"
        && !lower.ends_with("/archive_browser.json")
}

fn is_keep_object(value: &Value) -> bool {
    let Some(obj) = value.as_object() else {
        return false;
    };
    KEEP_SCHEMA_KEYS.iter().any(|k| obj.contains_key(*k))
}

fn annotation_lines(note: &Value, title: &str, details: &str) -> Vec<String> {
    let Some(anns) = note.get("annotations").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let existing = format!("{title}\n{details}");
    let mut seen: HashSet<String> = HashSet::new();
    let mut lines = Vec::new();
    for ann in anns {
        let Some(url) = ann.get("url").and_then(|v| v.as_str()).map(str::trim) else {
            continue;
        };
        if !is_http_url(url) || !seen.insert(url.to_string()) || existing.contains(url) {
            continue;
        }
        let label = one_line(&clean(ann.get("title")));
        if !label.is_empty() && label != url {
            lines.push(format!("{label}: {url}"));
        } else {
            lines.push(url.to_string());
        }
    }
    lines
}

fn list_name_of(raw: &str) -> String {
    let cleaned = collapse_spaces(raw);
    let base = if has_list_title_text(&cleaned) {
        cleaned
    } else if !cleaned.is_empty() {
        format!("{cleaned} Untitled list")
    } else {
        "Untitled list".to_string()
    };
    shorten(&base, LIST_NAME_LIMIT)
}

#[derive(Debug, Clone)]
pub struct ParsedKeepItem {
    pub id: String,
    pub is_note: bool,
    pub title: String,
    pub details: String,
    pub done: bool,
    pub parent_id: Option<String>,
    pub created: Option<i64>,
    pub edited: Option<i64>,
    pub completed_at: i64,
    /// Exact zip entry names for image attachments belonging to this item.
    pub attachment_entries: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct ParsedKeepList {
    pub name: String,
    pub groups: Vec<Vec<ParsedKeepItem>>,
}

#[derive(Debug, Clone)]
pub struct ParsedGoogleKeep {
    pub lists: Vec<ParsedKeepList>,
    pub image_count: usize,
    pub skipped_attachments: usize,
    /// Ordered unique zip entry names of all image attachments referenced by parsed items.
    pub image_entries: Vec<String>,
}

struct KeepNoteEntry {
    json: String,
    dir: String,
}

struct KeepBucket {
    name: String,
    rank: u8,
    groups: Vec<KeepGroup>,
}

struct KeepGroup {
    pinned: bool,
    sort_time: i64,
    items: Vec<ParsedKeepItem>,
}

fn fold_label_key(s: &str) -> String {
    s.nfd()
        .filter(|c| {
            !matches!(
                *c as u32,
                0x0300..=0x036F | 0x1AB0..=0x1AFF | 0x1DC0..=0x1DFF | 0x20D0..=0x20FF | 0xFE20..=0xFE2F
            )
        })
        .flat_map(char::to_lowercase)
        .collect()
}

fn compare_label_names(a: &str, b: &str) -> std::cmp::Ordering {
    fold_label_key(a)
        .cmp(&fold_label_key(b))
        .then_with(|| a.to_lowercase().cmp(&b.to_lowercase()))
        .then_with(|| a.cmp(b))
}

/// Reads and parses a Google Keep Takeout `.zip` or single Keep `.json` file.
pub fn parse_google_keep_bytes(bytes: &[u8]) -> CoreResult<ParsedGoogleKeep> {
    if bytes.len() > MAX_GOOGLE_KEEP_FILE_BYTES {
        return Err(CoreError::GoogleKeepFile(
            "Choose a file of 128 MB or smaller.".to_string(),
        ));
    }

    let mut notes: Vec<KeepNoteEntry> = Vec::new();
    let mut by_path: HashMap<String, String> = HashMap::new();
    let mut by_base: HashMap<String, String> = HashMap::new();

    if is_zip(bytes) {
        let entries = list_zip_entries(bytes).map_err(|_| not_google_keep())?;
        let usable: Vec<_> = entries
            .into_iter()
            .filter(|e| {
                let norm = normalize_path(&e.name);
                !norm.is_empty()
                    && !norm.ends_with('/')
                    && !norm.to_ascii_lowercase().starts_with("__macosx/")
                    && !norm.to_ascii_lowercase().contains("/__macosx/")
            })
            .collect();

        let keep_dir_jsons: Vec<_> = usable
            .iter()
            .filter(|e| is_keep_dir_json(&e.name))
            .collect();
        let json_entries: Vec<_> = if !keep_dir_jsons.is_empty() {
            keep_dir_jsons
        } else {
            usable.iter().filter(|e| is_fallback_json(&e.name)).collect()
        };

        if json_entries.is_empty() {
            return Err(CoreError::GoogleKeepFile(
                "This .zip has no Google Keep notes in it. In Google Takeout, select Keep and export again."
                    .to_string(),
            ));
        }

        for entry in &usable {
            let norm = normalize_path(&entry.name);
            let lower = norm.to_ascii_lowercase();
            if lower.ends_with(".json") || lower.ends_with(".html") || lower.ends_with(".htm") {
                continue;
            }
            by_path.entry(lower).or_insert_with(|| entry.name.clone());
            let base = base_of(&norm).to_ascii_lowercase();
            if !base.is_empty() {
                by_base.entry(base).or_insert_with(|| entry.name.clone());
            }
        }

        if json_entries.len() > MAX_GOOGLE_KEEP_JSON_ENTRIES {
            return Err(CoreError::GoogleKeepFile(
                "The Google Takeout file could not be opened. Download it again and try once more."
                    .to_string(),
            ));
        }

        let mut total_json_bytes: usize = 0;
        for entry in json_entries {
            let remaining = MAX_GOOGLE_KEEP_TOTAL_JSON_BYTES.saturating_sub(total_json_bytes);
            if remaining == 0 {
                return Err(CoreError::GoogleKeepFile(
                    "The Google Takeout file could not be opened. Download it again and try once more."
                        .to_string(),
                ));
            }
            let cap = MAX_GOOGLE_KEEP_JSON_BYTES.min(remaining);
            let data = extract_zip_entry(bytes, entry, cap).map_err(|_| {
                CoreError::GoogleKeepFile(
                    "The Google Takeout file could not be opened. Download it again and try once more."
                        .to_string(),
                )
            })?;
            total_json_bytes = total_json_bytes.saturating_add(data.len());
            notes.push(KeepNoteEntry {
                json: String::from_utf8_lossy(&data).into_owned(),
                dir: dir_of(&entry.name),
            });
        }
    } else {
        notes.push(KeepNoteEntry {
            json: String::from_utf8_lossy(bytes).into_owned(),
            dir: String::new(),
        });
    }

    let find_attachment = |dir: &str, file_path: &str| -> Option<String> {
        let rel = normalize_path(file_path);
        if rel.is_empty() {
            return None;
        }
        let full = format!("{dir}{rel}");
        for cand in jpeg_variants(&full) {
            if let Some(hit) = by_path.get(&cand) {
                return Some(hit.clone());
            }
        }
        for cand in jpeg_variants(&rel) {
            if let Some(hit) = by_path.get(&cand) {
                return Some(hit.clone());
            }
        }
        let base = base_of(&rel);
        for cand in jpeg_variants(&base) {
            if let Some(hit) = by_base.get(&cand) {
                return Some(hit.clone());
            }
        }
        None
    };

    let mut valid_keep_count = 0usize;
    let mut skipped_attachments = 0usize;
    let mut image_count = 0usize;
    let mut image_entries: Vec<String> = Vec::new();
    let mut seen_image_entries: HashSet<String> = HashSet::new();
    let mut buckets: HashMap<String, KeepBucket> = HashMap::new();

    for entry in notes {
        let Ok(note) = serde_json::from_str::<Value>(&entry.json) else {
            continue;
        };
        if !is_keep_object(&note) {
            continue;
        }
        valid_keep_count += 1;
        if note.get("isTrashed").and_then(|v| v.as_bool()) == Some(true) {
            continue;
        }

        let archived = note.get("isArchived").and_then(|v| v.as_bool()) == Some(true);
        let pinned = note.get("isPinned").and_then(|v| v.as_bool()) == Some(true);
        let created = usec_to_ms(note.get("createdTimestampUsec"));
        let edited = usec_to_ms(note.get("userEditedTimestampUsec"));
        let sort_time = edited.or(created).unwrap_or(0);

        let mut attachment_entries: Vec<String> = Vec::new();
        if let Some(atts) = note.get("attachments").and_then(|v| v.as_array()) {
            for att in atts {
                let file_path = att
                    .get("filePath")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .unwrap_or("");
                let mimetype = att
                    .get("mimetype")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .unwrap_or("");
                if file_path.is_empty() {
                    continue;
                }
                if !is_image_attachment(file_path, mimetype) {
                    skipped_attachments += 1;
                    continue;
                }
                let Some(zip_entry_name) = find_attachment(&entry.dir, file_path) else {
                    skipped_attachments += 1;
                    continue;
                };
                if attachment_entries.len() < MAX_IMAGES_PER_ITEM {
                    if seen_image_entries.insert(zip_entry_name.clone()) {
                        image_entries.push(zip_entry_name.clone());
                    }
                    attachment_entries.push(zip_entry_name);
                } else {
                    skipped_attachments += 1;
                }
            }
        }

        let labels: Vec<String> = note
            .get("labels")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .map(|l| collapse_spaces(&clean(l.get("name"))))
                    .filter(|s| !s.is_empty())
                    .collect()
            })
            .unwrap_or_default();

        let (bucket_key, bucket_name, rank) = if archived {
            (
                "__archive__".to_string(),
                KEEP_ARCHIVE_LIST.to_string(),
                2u8,
            )
        } else if let Some(first_label) = labels.first() {
            let name = list_name_of(first_label);
            let lower = name.to_lowercase();
            if lower == KEEP_UNLABELED_LIST.to_lowercase() {
                (
                    "__unlabeled__".to_string(),
                    KEEP_UNLABELED_LIST.to_string(),
                    0u8,
                )
            } else if lower == KEEP_ARCHIVE_LIST.to_lowercase() {
                (
                    "__archive__".to_string(),
                    KEEP_ARCHIVE_LIST.to_string(),
                    2u8,
                )
            } else {
                (format!("label:{lower}"), name, 1u8)
            }
        } else {
            (
                "__unlabeled__".to_string(),
                KEEP_UNLABELED_LIST.to_string(),
                0u8,
            )
        };

        let checklist_items: Vec<(String, bool)> = note
            .get("listContent")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|item| {
                        let text = one_line(&clean(item.get("text")));
                        if text.is_empty() {
                            return None;
                        }
                        let done = item.get("isChecked").and_then(|v| v.as_bool()) == Some(true);
                        Some((text, done))
                    })
                    .collect()
            })
            .unwrap_or_default();

        if !checklist_items.is_empty() {
            let raw_title = one_line(&clean(note.get("title")));
            let mut parent_title = if raw_title.is_empty() {
                "Untitled checklist".to_string()
            } else {
                raw_title
            };
            let mut parent_details = clean(note.get("textContent"));
            if utf16_len(&parent_title) > TITLE_LIMIT {
                parent_details = if parent_details.is_empty() {
                    parent_title.clone()
                } else {
                    format!("{parent_title}\n\n{parent_details}")
                };
                parent_title = shorten(&parent_title, TITLE_LIMIT);
            }
            let links = annotation_lines(&note, &parent_title, &parent_details);
            let mut parts = Vec::new();
            if !parent_details.is_empty() {
                parts.push(parent_details);
            }
            parts.extend(links);
            parent_details = shorten(&parts.join("\n\n"), DETAILS_LIMIT);

            let parent_id = random_uuid();
            let all_done = checklist_items.iter().all(|(_, d)| *d);
            image_count += attachment_entries.len();

            let mut items = Vec::with_capacity(1 + checklist_items.len());
            items.push(ParsedKeepItem {
                id: parent_id.clone(),
                is_note: false,
                title: parent_title,
                details: parent_details,
                done: all_done,
                parent_id: None,
                created,
                edited,
                completed_at: if all_done { sort_time } else { 0 },
                attachment_entries,
            });
            for (text, done) in checklist_items {
                let (title, details) = if utf16_len(&text) > TITLE_LIMIT {
                    (shorten(&text, TITLE_LIMIT), shorten(&text, DETAILS_LIMIT))
                } else {
                    (text, String::new())
                };
                items.push(ParsedKeepItem {
                    id: random_uuid(),
                    is_note: false,
                    title,
                    details,
                    done,
                    parent_id: Some(parent_id.clone()),
                    created: None,
                    edited: None,
                    completed_at: if done { sort_time } else { 0 },
                    attachment_entries: Vec::new(),
                });
            }

            let bucket = buckets.entry(bucket_key).or_insert_with(|| KeepBucket {
                name: bucket_name,
                rank,
                groups: Vec::new(),
            });
            bucket.groups.push(KeepGroup {
                pinned,
                sort_time,
                items,
            });
            continue;
        }

        // Regular text/image note.
        let mut title = one_line(&clean(note.get("title")));
        let mut details = clean(note.get("textContent"));
        if utf16_len(&title) > TITLE_LIMIT {
            details = if details.is_empty() {
                title.clone()
            } else {
                format!("{title}\n\n{details}")
            };
            title = shorten(&title, TITLE_LIMIT);
        }
        let links = annotation_lines(&note, &title, &details);
        let mut parts = Vec::new();
        if !details.is_empty() {
            parts.push(details);
        }
        parts.extend(links);
        details = shorten(&parts.join("\n\n"), DETAILS_LIMIT);

        if title.is_empty() && details.is_empty() && attachment_entries.is_empty() {
            continue;
        }

        image_count += attachment_entries.len();
        let bucket = buckets.entry(bucket_key).or_insert_with(|| KeepBucket {
            name: bucket_name,
            rank,
            groups: Vec::new(),
        });
        bucket.groups.push(KeepGroup {
            pinned,
            sort_time,
            items: vec![ParsedKeepItem {
                id: random_uuid(),
                is_note: true,
                title,
                details,
                done: false,
                parent_id: None,
                created,
                edited,
                completed_at: 0,
                attachment_entries,
            }],
        });
    }

    if valid_keep_count == 0 {
        return Err(not_google_keep());
    }

    let mut bucket_vec: Vec<KeepBucket> = buckets
        .into_values()
        .filter(|b| !b.groups.is_empty())
        .collect();
    bucket_vec.sort_by(|a, b| {
        a.rank
            .cmp(&b.rank)
            .then_with(|| compare_label_names(&a.name, &b.name))
    });

    let lists: Vec<ParsedKeepList> = bucket_vec
        .into_iter()
        .map(|mut b| {
            b.groups.sort_by(|a, b| {
                b.pinned
                    .cmp(&a.pinned)
                    .then_with(|| b.sort_time.cmp(&a.sort_time))
            });
            ParsedKeepList {
                name: b.name,
                groups: b.groups.into_iter().map(|g| g.items).collect(),
            }
        })
        .collect();

    if lists.is_empty() {
        return Err(CoreError::GoogleKeepFile(
            "This export has no notes or tasks to import.".to_string(),
        ));
    }

    Ok(ParsedGoogleKeep {
        lists,
        image_count,
        skipped_attachments,
        image_entries,
    })
}

struct CompletedUnit {
    at: i64,
    task_ids: Vec<String>,
}

fn completed_units(groups: &[Vec<ParsedKeepItem>]) -> Vec<CompletedUnit> {
    let mut units = Vec::new();
    for group in groups {
        let Some((root, subtasks)) = group.split_first() else {
            continue;
        };
        if root.done {
            let mut ids = vec![root.id.clone()];
            for t in subtasks {
                if t.done {
                    ids.push(t.id.clone());
                }
            }
            units.push(CompletedUnit {
                at: root.completed_at,
                task_ids: ids,
            });
        }
        for t in subtasks {
            if t.done && !root.done {
                units.push(CompletedUnit {
                    at: t.completed_at,
                    task_ids: vec![t.id.clone()],
                });
            }
        }
    }
    units.sort_by_key(|u| std::cmp::Reverse(u.at));
    units
}

fn resolve_item_images(
    item: &ParsedKeepItem,
    stored_by_entry: Option<&HashMap<String, ImageRef>>,
) -> Option<Vec<ImageRef>> {
    if item.attachment_entries.is_empty() {
        return None;
    }
    let refs: Vec<ImageRef> = match stored_by_entry {
        Some(map) => {
            let mut seen = HashSet::new();
            item.attachment_entries
                .iter()
                .filter_map(|e| map.get(e))
                .filter(|r| seen.insert(r.id.clone()))
                .cloned()
                .collect()
        }
        None => item
            .attachment_entries
            .iter()
            .map(|_| ImageRef {
                id: random_uuid(),
                key: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA".to_string(),
                width: 1,
                height: 1,
            })
            .collect(),
    };
    if refs.is_empty() {
        None
    } else {
        Some(refs)
    }
}

fn list_items(
    groups: &[Vec<ParsedKeepItem>],
    left_out: &HashSet<String>,
    stored_by_entry: Option<&HashMap<String, ImageRef>>,
) -> Vec<Item> {
    let left_out_roots: HashSet<&str> = groups
        .iter()
        .filter_map(|g| g.first())
        .filter(|root| left_out.contains(&root.id))
        .map(|root| root.id.as_str())
        .collect();

    let mut tasks: Vec<Item> = Vec::new();
    for group in groups {
        for t in group {
            if left_out.contains(&t.id) {
                continue;
            }
            let images = resolve_item_images(t, stored_by_entry);
            if t.is_note && t.title.is_empty() && t.details.is_empty() && images.is_none() {
                continue;
            }
            let parent_id = t
                .parent_id
                .as_ref()
                .filter(|pid| !left_out_roots.contains(pid.as_str()))
                .cloned();
            tasks.push(Item {
                id: t.id.clone(),
                kind: if t.is_note {
                    Some("note".to_string())
                } else {
                    None
                },
                title: t.title.clone(),
                details: t.details.clone(),
                done: t.done,
                created: t.created,
                edited: t.edited,
                parent_id,
                images,
                ..Default::default()
            });
        }
    }

    let order: Vec<String> = completed_units(groups)
        .into_iter()
        .flat_map(|u| u.task_ids.into_iter())
        .filter(|id| !left_out.contains(id))
        .collect();
    let total = order.len() as i64;
    let order_map: HashMap<&str, i64> = order
        .iter()
        .enumerate()
        .map(|(i, id)| (id.as_str(), total - i as i64))
        .collect();
    for task in &mut tasks {
        if let Some(&ord) = order_map.get(task.id.as_str()) {
            task.completed_order = Some(ord);
        }
    }
    tasks
}

#[derive(Debug, Clone)]
pub struct GoogleKeepImportResult {
    pub workspace: Workspace,
    pub categories: Vec<Category>,
    pub lists: usize,
    pub notes: usize,
    pub tasks: usize,
    pub completed: usize,
    pub images: usize,
    pub left_out: usize,
    pub skipped_attachments: usize,
}

/// Adds the parsed Google Keep lists to the workspace in one or more new "Google Keep" categories.
/// When `stored_by_entry` is `None` (preview/plan mode), placeholder `ImageRef`s are synthesized so
/// image-only notes pass validation and size estimates account for image metadata.
pub fn import_google_keep(
    workspace: &Workspace,
    parsed: &ParsedGoogleKeep,
    stored_by_entry: Option<&HashMap<String, ImageRef>>,
) -> CoreResult<GoogleKeepImportResult> {
    let lists: Vec<ParsedKeepList> = parsed
        .lists
        .iter()
        .map(|l| ParsedKeepList {
            name: l.name.clone(),
            groups: l
                .groups
                .iter()
                .filter(|g| {
                    let Some(root) = g.first() else {
                        return false;
                    };
                    !(root.is_note
                        && root.title.is_empty()
                        && root.details.is_empty() && resolve_item_images(root, stored_by_entry).is_none())
                })
                .cloned()
                .collect(),
        })
        .filter(|l| !l.groups.is_empty())
        .collect();

    if lists.is_empty() {
        return Err(CoreError::GoogleKeepFile(
            "This export has no notes or tasks to import.".to_string(),
        ));
    }

    let existing_open: usize = workspace
        .categories
        .iter()
        .map(|c| {
            c.lists
                .iter()
                .map(|l| {
                    if l.shared_id.is_some() {
                        0
                    } else {
                        l.tasks.iter().filter(|t| !t.done).count()
                    }
                })
                .sum::<usize>()
        })
        .sum();

    let category_count = 1.max(lists.len().div_ceil(LISTS_PER_CATEGORY));
    if workspace.categories.len() + category_count > MAX_CATEGORIES {
        let excess = workspace.categories.len() + category_count - MAX_CATEGORIES;
        return Err(limit_err(format!(
            "You can have up to {MAX_CATEGORIES} categories. Delete {} to make room for Google Keep.",
            plural(excess, "category", "categories")
        )));
    }

    for list in &lists {
        let open = list
            .groups
            .iter()
            .flat_map(|g| g.iter())
            .filter(|t| !t.done)
            .count();
        if open > TASKS_PER_LIST {
            return Err(limit_err(format!(
                "“{}” has {}. A Noticas list can have up to {TASKS_PER_LIST} open tasks and notes.",
                list.name,
                plural(open, "open item", "open items")
            )));
        }
    }

    let all_groups: Vec<Vec<ParsedKeepItem>> = lists
        .iter()
        .flat_map(|l| l.groups.iter().cloned())
        .collect();
    let room = TASKS_PER_WORKSPACE.saturating_sub(existing_open);
    let open = all_groups
        .iter()
        .flat_map(|g| g.iter())
        .filter(|t| !t.done)
        .count();
    if open > room {
        return Err(limit_err(format!(
            "Google Keep has {}, and Noticas has room for {}: it holds up to {} open tasks and notes in all. Complete or delete some and try again.",
            plural(open, "open item", "open items"),
            plural(room, "more open item", "more open items"),
            format_with_commas(TASKS_PER_WORKSPACE)
        )));
    }

    let base_taken: HashSet<String> = workspace
        .categories
        .iter()
        .map(|c| c.name.to_lowercase())
        .collect();

    let mut left_out: HashSet<String> = HashSet::new();
    let now = now_unix_ms();

    loop {
        let mut taken = base_taken.clone();
        let mut next_category_name = || -> String {
            let mut n = 1usize;
            loop {
                let name = if n == 1 {
                    GOOGLE_KEEP_CATEGORY.to_string()
                } else {
                    format!("{GOOGLE_KEEP_CATEGORY} {n}")
                };
                let key = name.to_lowercase();
                if !taken.contains(&key) && utf16_len(&name) <= CATEGORY_NAME_LIMIT {
                    taken.insert(key);
                    return name;
                }
                n += 1;
            }
        };

        let categories: Vec<Category> = (0..category_count)
            .map(|idx| {
                let start = idx * LISTS_PER_CATEGORY;
                let end = (start + LISTS_PER_CATEGORY).min(lists.len());
                let cat_lists = lists[start..end]
                    .iter()
                    .map(|l| List {
                        id: random_uuid(),
                        name: l.name.clone(),
                        tasks: list_items(&l.groups, &left_out, stored_by_entry),
                        ..Default::default()
                    })
                    .collect();
                Category {
                    id: random_uuid(),
                    name: next_category_name(),
                    icon: None,
                    lists: cat_lists,
                    ..Default::default()
                }
            })
            .collect();

        let action = json!({
            "type": "category.import",
            "categories": categories,
        });
        let attempt = transition(workspace, &action, now).and_then(|next| {
            let serialized = serialize_backup(&next)?;
            encode_workspace_data(&serialized)?;
            Ok(next)
        });

        match attempt {
            Ok(next) => {
                let imported_lists: usize = categories.iter().map(|c| c.lists.len()).sum();
                let mut notes = 0usize;
                let mut tasks = 0usize;
                let mut completed = 0usize;
                let mut images = 0usize;
                for c in &categories {
                    for l in &c.lists {
                        for item in &l.tasks {
                            if item.kind.as_deref() == Some("note") {
                                notes += 1;
                            } else {
                                tasks += 1;
                            }
                            if item.done {
                                completed += 1;
                            }
                            if let Some(ref imgs) = item.images {
                                images += imgs.len();
                            }
                        }
                    }
                }
                return Ok(GoogleKeepImportResult {
                    workspace: next,
                    categories,
                    lists: imported_lists,
                    notes,
                    tasks,
                    completed,
                    images,
                    left_out: left_out.len(),
                    skipped_attachments: parsed.skipped_attachments,
                });
            }
            Err(CoreError::WorkspaceLimit(ref d)) if d.code.as_deref() == Some("size") => {
                let units: Vec<CompletedUnit> = completed_units(&all_groups)
                    .into_iter()
                    .filter(|u| !u.task_ids.iter().any(|id| left_out.contains(id)))
                    .collect();
                if units.is_empty() {
                    return Err(limit_err(
                        "Google Keep doesn’t fit: Noticas would be too full. Delete some tasks, notes or lists and try again.",
                    ));
                }
                let total_remaining: usize = units.iter().map(|u| u.task_ids.len()).sum();
                let mut excess = total_remaining.div_ceil(4);
                for unit in units.into_iter().rev() {
                    if excess == 0 {
                        break;
                    }
                    if unit.task_ids.iter().any(|id| left_out.contains(id)) {
                        continue;
                    }
                    let count = unit.task_ids.len();
                    for id in unit.task_ids {
                        left_out.insert(id);
                    }
                    excess = excess.saturating_sub(count);
                }
            }
            Err(e) => return Err(e),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backup::zip_files;
    use crate::model::sample_board;

    fn make_zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
        zip_files(entries, 1_700_000_000_000).unwrap()
    }

    #[test]
    fn imports_notes_checklists_labels_archive_and_images() {
        let note_json = serde_json::json!({
            "title": "Trip ideas",
            "textContent": "Visit Kyoto",
            "isPinned": true,
            "isArchived": false,
            "isTrashed": false,
            "labels": [{ "name": "Travel" }, { "name": "IgnoredSecond" }],
            "annotations": [{ "title": "Japan Guide", "url": "https://www.japan-guide.com" }],
            "attachments": [
                { "filePath": "photo.jpeg", "mimetype": "image/jpeg" },
                { "filePath": "voice.3gp", "mimetype": "audio/3gp" }
            ],
            "createdTimestampUsec": 1700000000000000_i64,
            "userEditedTimestampUsec": 1700000500000000_i64
        });
        let checklist_json = serde_json::json!({
            "title": "Groceries",
            "listContent": [
                { "text": "Milk", "isChecked": false },
                { "text": "Eggs", "isChecked": true }
            ],
            "isPinned": false,
            "isArchived": false,
            "isTrashed": false,
            "userEditedTimestampUsec": 1700000100000000_i64
        });
        let archived_json = serde_json::json!({
            "title": "Old note",
            "textContent": "Kept for later",
            "isArchived": true,
            "isTrashed": false
        });
        let trashed_json = serde_json::json!({
            "title": "Deleted",
            "textContent": "Should not import",
            "isTrashed": true
        });

        let zip_bytes = make_zip(&[
            ("Takeout/Keep/Trip.json", note_json.to_string().as_bytes()),
            ("Takeout/Keep/photo.jpg", b"fake-jpeg-bytes"),
            ("Takeout/Keep/voice.3gp", b"fake-audio"),
            ("Takeout/Keep/Groceries.json", checklist_json.to_string().as_bytes()),
            ("Takeout/Keep/Old.json", archived_json.to_string().as_bytes()),
            ("Takeout/Keep/Trash.json", trashed_json.to_string().as_bytes()),
        ]);

        let parsed = parse_google_keep_bytes(&zip_bytes).unwrap();
        assert_eq!(parsed.lists.len(), 3);
        assert_eq!(parsed.lists[0].name, "Notes");
        assert_eq!(parsed.lists[1].name, "Travel");
        assert_eq!(parsed.lists[2].name, "Archive from Keep");
        assert_eq!(parsed.image_count, 1);
        assert_eq!(parsed.skipped_attachments, 1);
        assert_eq!(parsed.image_entries, vec!["Takeout/Keep/photo.jpg"]);

        let ws = sample_board(None);
        let mut stored = HashMap::new();
        stored.insert(
            "Takeout/Keep/photo.jpg".to_string(),
            ImageRef {
                id: random_uuid(),
                key: "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB".to_string(),
                width: 800,
                height: 600,
            },
        );
        let res = import_google_keep(&ws, &parsed, Some(&stored)).unwrap();
        assert_eq!(res.lists, 3);
        assert_eq!(res.notes, 2);
        assert_eq!(res.tasks, 3); // Groceries parent + 2 subtasks
        assert_eq!(res.completed, 1); // Eggs
        assert_eq!(res.images, 1);
        assert_eq!(res.categories[0].name, "Google Keep");

        let travel = &res.categories[0].lists[1];
        assert_eq!(travel.tasks[0].kind.as_deref(), Some("note"));
        assert!(travel.tasks[0].details.contains("Japan Guide: https://www.japan-guide.com"));
        assert_eq!(travel.tasks[0].images.as_ref().unwrap().len(), 1);
        assert_eq!(travel.tasks[0].created, Some(1700000000000));
        assert_eq!(travel.tasks[0].edited, Some(1700000500000));
    }

    #[test]
    fn merges_notes_and_archive_labels_into_default_lists() {
        let unlabeled = serde_json::json!({
            "title": "Unlabeled note",
            "textContent": "Plain",
            "isArchived": false,
            "isTrashed": false
        });
        let labeled_notes = serde_json::json!({
            "title": "Labeled note",
            "textContent": "In Notes label",
            "labels": [{ "name": "Notes" }],
            "isArchived": false,
            "isTrashed": false
        });
        let labeled_archive = serde_json::json!({
            "title": "Labeled archive",
            "textContent": "In Archive label",
            "labels": [{ "name": "Archive from Keep" }],
            "isArchived": false,
            "isTrashed": false
        });
        let archived = serde_json::json!({
            "title": "Archived note",
            "textContent": "Actually archived",
            "isArchived": true,
            "isTrashed": false
        });
        let zip_bytes = make_zip(&[
            ("Takeout/Keep/a.json", unlabeled.to_string().as_bytes()),
            ("Takeout/Keep/b.json", labeled_notes.to_string().as_bytes()),
            ("Takeout/Keep/c.json", labeled_archive.to_string().as_bytes()),
            ("Takeout/Keep/d.json", archived.to_string().as_bytes()),
        ]);
        let parsed = parse_google_keep_bytes(&zip_bytes).unwrap();
        assert_eq!(parsed.lists.len(), 2);
        assert_eq!(parsed.lists[0].name, "Notes");
        assert_eq!(parsed.lists[0].groups.len(), 2);
        assert_eq!(parsed.lists[1].name, "Archive from Keep");
        assert_eq!(parsed.lists[1].groups.len(), 2);
    }

    #[test]
    fn sorts_mixed_case_and_accented_labels_like_web() {
        let make = |label: &str| {
            serde_json::json!({
                "title": label,
                "textContent": "body",
                "labels": [{ "name": label }],
                "isArchived": false,
                "isTrashed": false
            })
            .to_string()
        };
        let work = make("Work");
        let groceries = make("groceries");
        let arbol = make("Árbol");
        let zip_bytes = make_zip(&[
            ("Takeout/Keep/1.json", work.as_bytes()),
            ("Takeout/Keep/2.json", groceries.as_bytes()),
            ("Takeout/Keep/3.json", arbol.as_bytes()),
        ]);
        let parsed = parse_google_keep_bytes(&zip_bytes).unwrap();
        let names: Vec<&str> = parsed.lists.iter().map(|l| l.name.as_str()).collect();
        assert_eq!(names, vec!["Árbol", "groceries", "Work"]);
    }
}
