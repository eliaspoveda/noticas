// Port of packages/core/src/markdown-export.js (+ reminderText from packages/board/src/backups.js).
// Produces a .zip archive of Markdown files for Obsidian, Notion, Bear, Logseq, etc., with JPEGs in `images/`.
use crate::backup::zip_files;
use crate::error::CoreResult;
use crate::model::{group_tasks, is_note, utf16_len, Item, List, Workspace};
use crate::reminders::{Reminder, Repeat};
use crate::seeded::{is_starter_image, ImageRef, STARTER_IMAGE_BYTES};
use std::collections::{HashMap, HashSet};

const NAME_LIMIT: usize = 80;
const IMAGES_FOLDER: &str = "images";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MarkdownFile {
    pub name: String,
    pub text: String,
}

#[derive(Debug, Clone)]
pub struct MarkdownExportOutput {
    pub bytes: Vec<u8>,
    pub files: usize,
    pub images: usize,
    pub missing: usize,
    pub unavailable: usize,
}

fn is_forbidden_filename_char(c: char) -> bool {
    let u = c as u32;
    u <= 0x1f
        || u == 0x7f
        || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
}

fn is_windows_device_name(s: &str) -> bool {
    let lower = s.to_ascii_lowercase();
    if matches!(lower.as_str(), "con" | "prn" | "aux" | "nul") {
        return true;
    }
    let bytes = lower.as_bytes();
    if bytes.len() == 4 && bytes[3].is_ascii_digit() {
        return &bytes[..3] == b"com" || &bytes[..3] == b"lpt";
    }
    false
}

/// A name every system accepts as a file or folder: no separators or characters Windows refuses,
/// no leading or trailing dots or spaces, and none of the names Windows keeps for devices.
pub fn file_name(name: &str, fallback: &str) -> String {
    // Replace runs of forbidden chars with a single space, collapse whitespace runs to ' ', trim.
    let mut cleaned = String::with_capacity(name.len());
    let mut prev_space = false;
    for c in name.chars() {
        if is_forbidden_filename_char(c) || c.is_whitespace() {
            if !prev_space {
                cleaned.push(' ');
                prev_space = true;
            }
        } else {
            cleaned.push(c);
            prev_space = false;
        }
    }
    let mut clean = cleaned
        .trim_matches(|c: char| c == '.' || c.is_whitespace())
        .to_string();

    if utf16_len(&clean) > NAME_LIMIT {
        let mut units = 0usize;
        let mut cut = 0usize;
        for (idx, ch) in clean.char_indices() {
            let w = ch.len_utf16();
            if units + w > NAME_LIMIT {
                break;
            }
            units += w;
            cut = idx + ch.len_utf8();
        }
        clean = clean[..cut]
            .trim_end_matches(|c: char| c == '.' || c.is_whitespace())
            .to_string();
    }

    if clean.is_empty() {
        fallback.to_string()
    } else if is_windows_device_name(&clean) {
        format!("{clean} (1)")
    } else {
        clean
    }
}

struct Namer {
    used: HashSet<String>,
}

impl Namer {
    fn new() -> Self {
        Self {
            used: HashSet::new(),
        }
    }

    fn next(&mut self, name: &str, extensions: &[&str]) -> String {
        let exts: &[&str] = if extensions.is_empty() {
            &[""]
        } else {
            extensions
        };
        let mut n = 1usize;
        loop {
            let candidate = if n == 1 {
                name.to_string()
            } else {
                format!("{name} {n}")
            };
            let taken: Vec<String> = exts
                .iter()
                .map(|ext| format!("{candidate}{ext}").to_lowercase())
                .collect();
            if taken.iter().all(|each| !self.used.contains(each)) {
                for each in taken {
                    self.used.insert(each);
                }
                return candidate;
            }
            n += 1;
        }
    }
}

/// Text placed where Markdown would read it as formatting, such as a task's title, keeps its characters as typed.
fn inline(text: &str) -> String {
    let mut escaped = String::with_capacity(text.len());
    for c in text.chars() {
        if matches!(c, '\\' | '`' | '*' | '_' | '[' | ']' | '<' | '>') {
            escaped.push('\\');
        }
        escaped.push(c);
    }
    // Replace \s*\n\s* with a single space.
    let mut out = String::with_capacity(escaped.len());
    let chars: Vec<char> = escaped.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '\n' {
            while out.chars().last().is_some_and(|c| c.is_whitespace()) {
                out.pop();
            }
            out.push(' ');
            i += 1;
            while i < chars.len() && chars[i].is_whitespace() {
                i += 1;
            }
        } else {
            out.push(chars[i]);
            i += 1;
        }
    }
    out
}

/// Matches `^\s*(?:[-*+]|\d+[.)])\s`.
fn list_item(line: &str) -> bool {
    let rest = line.trim_start();
    let mut chars = rest.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    if matches!(first, '-' | '*' | '+') {
        return chars.next().is_some_and(|c| c.is_whitespace());
    }
    if first.is_ascii_digit() {
        let mut next = chars.next();
        while let Some(c) = next {
            if c.is_ascii_digit() {
                next = chars.next();
            } else if matches!(c, '.' | ')') {
                return chars.next().is_some_and(|w| w.is_whitespace());
            } else {
                return false;
            }
        }
    }
    false
}

/// Lines Markdown would turn into a heading, quote, divider or checkbox show as typed, as they do in Noticas.
fn literal_line(line: &str) -> String {
    let mut s = line.to_string();

    // 1. ^(\s*)(#{1,6}(?:\s|$)|>) -> $1\$2
    {
        let leading_len = s.len() - s.trim_start().len();
        let rest = &s[leading_len..];
        if rest.starts_with('>') {
            s.insert(leading_len, '\\');
        } else if rest.starts_with('#') {
            let hashes = rest.bytes().take_while(|&b| b == b'#').count();
            if (1..=6).contains(&hashes) {
                let after = &rest[hashes..];
                if after.is_empty() || after.chars().next().is_some_and(|c| c.is_whitespace()) {
                    s.insert(leading_len, '\\');
                }
            }
        }
    }

    // 2. ^(\s*)([-*_=])((?:\s*\2){2,}\s*)$ -> $1\$2$3
    {
        let leading_len = s.len() - s.trim_start().len();
        let rest = &s[leading_len..];
        if let Some(first) = rest.chars().next() {
            if matches!(first, '-' | '*' | '_' | '=') {
                let mut count = 0usize;
                let mut all_valid = true;
                for c in rest.chars() {
                    if c == first {
                        count += 1;
                    } else if !c.is_whitespace() {
                        all_valid = false;
                        break;
                    }
                }
                if all_valid && count >= 3 {
                    s.insert(leading_len, '\\');
                }
            }
        }
    }

    // 3. ^(\s*[-*+]\s+)\[([ xX])\] -> $1\[$2]
    {
        let leading_len = s.len() - s.trim_start().len();
        let rest = &s[leading_len..];
        let mut chars = rest.char_indices();
        if let Some((_, marker)) = chars.next() {
            if matches!(marker, '-' | '*' | '+') {
                let after_marker = &rest[marker.len_utf8()..];
                let ws_len = after_marker.len() - after_marker.trim_start().len();
                if ws_len > 0 {
                    let bracket_offset = leading_len + marker.len_utf8() + ws_len;
                    let after_ws = &s[bracket_offset..];
                    let ab = after_ws.as_bytes();
                    if ab.len() >= 3
                        && ab[0] == b'['
                        && matches!(ab[1], b' ' | b'x' | b'X')
                        && ab[2] == b']'
                    {
                        s.insert(bracket_offset, '\\');
                    }
                }
            }
        }
    }

    // 4. Escape scriptable Markdown link schemes (`](\s*<?(?:javascript|vbscript|data):` -> `]\(...`).
    if s.contains("](") {
        let mut out = String::with_capacity(s.len() + 4);
        let mut i = 0;
        while i < s.len() {
            if s[i..].starts_with("](") {
                let after_paren = &s[i + 2..];
                let ws_len = after_paren.len() - after_paren.trim_start().len();
                let mut rest = &after_paren[ws_len..];
                if let Some(stripped) = rest.strip_prefix('<') {
                    rest = stripped;
                }
                let lower: String = rest.chars().take(11).flat_map(|c| c.to_lowercase()).collect();
                if lower.starts_with("javascript:")
                    || lower.starts_with("vbscript:")
                    || lower.starts_with("data:")
                {
                    out.push_str("]\\(");
                    i += 2;
                    continue;
                }
            }
            let ch = s[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
        s = out;
    }

    // 5. Escape raw HTML tags (`<(?=[a-zA-Z!/])` -> `\<`) so plain text stays plain text in Markdown viewers.
    if s.contains('<') {
        let bytes = s.as_bytes();
        let mut out = String::with_capacity(s.len() + 8);
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i] == b'<'
                && i + 1 < bytes.len()
                && (bytes[i + 1].is_ascii_alphabetic() || bytes[i + 1] == b'!' || bytes[i + 1] == b'/')
            {
                out.push('\\');
                out.push('<');
                i += 1;
            } else {
                let ch = s[i..].chars().next().unwrap();
                out.push(ch);
                i += ch.len_utf8();
            }
        }
        s = out;
    }

    s
}

fn replace_bullet_prefix(line: &str) -> String {
    let leading_len = line.len() - line.trim_start().len();
    let rest = &line[leading_len..];
    if let Some(after) = rest.strip_prefix("• ") {
        format!("{}- {after}", &line[..leading_len])
    } else {
        line.to_string()
    }
}

fn text_lines(text: &str) -> Vec<String> {
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    normalized
        .trim()
        .split('\n')
        .map(|line| {
            let replaced = replace_bullet_prefix(line);
            literal_line(replaced.trim_end())
        })
        .collect()
}

fn with_breaks(lines: Vec<String>) -> Vec<String> {
    let mut out = Vec::with_capacity(lines.len());
    for i in 0..lines.len() {
        let line = &lines[i];
        let next = lines.get(i + 1);
        match next {
            None => out.push(line.clone()),
            Some(n) if line.is_empty() || n.is_empty() || list_item(n) => out.push(line.clone()),
            Some(_) => {
                if list_item(line) {
                    out.push(line.clone());
                    out.push(String::new());
                } else {
                    out.push(format!("{line}  "));
                }
            }
        }
    }
    out
}

fn paragraphs(text: &str) -> Vec<String> {
    with_breaks(text_lines(text))
}

fn image_lines(item: &Item, up: &str) -> Vec<String> {
    item.images
        .as_deref()
        .unwrap_or(&[])
        .iter()
        .map(|img| format!("![]({up}{IMAGES_FOLDER}/{}.jpg)", img.id))
        .collect()
}

/// Plain ISO date and optional time, matching `plainReminder` in `markdown-export.js`.
pub fn plain_reminder(reminder: &Reminder) -> String {
    match &reminder.time {
        Some(t) if !t.is_empty() => format!("{} {t}", reminder.date),
        _ => reminder.date.clone(),
    }
}

fn weekday_name(day: u8, short: bool) -> &'static str {
    match (day, short) {
        (0, false) => "Sunday",
        (1, false) => "Monday",
        (2, false) => "Tuesday",
        (3, false) => "Wednesday",
        (4, false) => "Thursday",
        (5, false) => "Friday",
        (6, false) => "Saturday",
        (0, true) => "Sun",
        (1, true) => "Mon",
        (2, true) => "Tue",
        (3, true) => "Wed",
        (4, true) => "Thu",
        (5, true) => "Fri",
        (6, true) => "Sat",
        _ => "",
    }
}

fn describe_repeat(repeat: &Repeat) -> String {
    let days = if repeat.unit == "week" {
        if let Some(ref wd) = repeat.weekdays {
            if !wd.is_empty() {
                if wd.len() == 7 {
                    " on every day".to_string()
                } else {
                    let short = wd.len() > 2;
                    let names: Vec<&str> = wd.iter().map(|&d| weekday_name(d, short)).collect();
                    format!(" on {}", names.join(", "))
                }
            } else {
                String::new()
            }
        } else {
            String::new()
        }
    } else {
        String::new()
    };

    if repeat.every == 1 && days.is_empty() {
        return match repeat.unit.as_str() {
            "day" => "Daily".to_string(),
            "week" => "Weekly".to_string(),
            "month" => "Monthly".to_string(),
            "year" => "Yearly".to_string(),
            other => format!("Every {other}"),
        };
    }

    if repeat.every == 1 {
        format!("Every {}{days}", repeat.unit)
    } else {
        format!("Every {} {}s{days}", repeat.every, repeat.unit)
    }
}

/// Full reminder description with repeat cadence, matching `reminderText` in `packages/board/src/backups.js`.
pub fn describe_reminder_text(reminder: &Reminder) -> String {
    let base = plain_reminder(reminder);
    let Some(ref rep) = reminder.repeat else {
        return base;
    };
    let until = if let Some(ref u) = rep.until {
        format!(", until {u}")
    } else if let Some(c) = rep.count {
        format!(", {c} {}", if c == 1 { "time" } else { "times" })
    } else {
        String::new()
    };
    format!("{base} ({}{until})", describe_repeat(rep))
}

fn task_lines<F>(task: &Item, depth: usize, describe_reminder: &F) -> Vec<String>
where
    F: Fn(&Reminder) -> String,
{
    let indent = "  ".repeat(depth);
    let mut raw_body = Vec::new();
    if !task.details.trim().is_empty() {
        raw_body.extend(text_lines(&task.details));
    }
    if let Some(ref rem) = task.reminder {
        raw_body.push(format!("Reminder: {}", describe_reminder(rem)));
    }
    raw_body.extend(image_lines(task, "../"));
    let body = with_breaks(raw_body);

    let trailing = if body
        .first()
        .is_some_and(|first| !first.is_empty() && !list_item(first))
    {
        "  "
    } else {
        ""
    };
    let title = format!(
        "{indent}- [{}] {}{trailing}",
        if task.done { "x" } else { " " },
        inline(task.title.trim())
    );
    let mut out = Vec::with_capacity(1 + body.len());
    out.push(title);
    for line in body {
        if line.is_empty() {
            out.push(String::new());
        } else {
            out.push(format!("{indent}  {line}"));
        }
    }
    out
}

fn tasks_file<F>(list: &List, tasks: &[Item], describe_reminder: &F) -> String
where
    F: Fn(&Reminder) -> String,
{
    let grouped = group_tasks(tasks);
    let mut lines = vec![format!("# {}", inline(list.name.trim())), String::new()];
    for task in grouped.active.into_iter().chain(grouped.completed) {
        let depth = if grouped.parents.contains_key(&task.id) {
            1
        } else {
            0
        };
        lines.extend(task_lines(task, depth, describe_reminder));
    }
    let joined = lines.join("\n");
    format!("{}\n", joined.trim_end())
}

fn note_name(note: &Item) -> String {
    let t = note.title.trim();
    if !t.is_empty() {
        return t.to_string();
    }
    let first = note
        .details
        .trim()
        .split('\n')
        .next()
        .unwrap_or("");
    let rest = first.trim_start();
    rest.strip_prefix("• ").unwrap_or(first).trim().to_string()
}

fn note_file<F>(note: &Item, describe_reminder: &F) -> String
where
    F: Fn(&Reminder) -> String,
{
    let mut lines = Vec::new();
    if !note.title.trim().is_empty() {
        lines.push(format!("# {}", inline(note.title.trim())));
        lines.push(String::new());
    }
    if !note.details.trim().is_empty() {
        lines.extend(paragraphs(&note.details));
        lines.push(String::new());
    }
    if let Some(ref rem) = note.reminder {
        lines.push(format!("Reminder: {}", describe_reminder(rem)));
        lines.push(String::new());
    }
    for line in image_lines(note, "../../") {
        lines.push(line);
        lines.push(String::new());
    }
    let joined = lines.join("\n");
    format!("{}\n", joined.trim_end())
}

/// Every image the lists refer to, without those in Recently deleted or unavailable shared lists.
fn exported_images(workspace: &Workspace) -> Vec<ImageRef> {
    let mut seen: HashMap<String, usize> = HashMap::new();
    let mut out: Vec<ImageRef> = Vec::new();
    for category in &workspace.categories {
        for list in &category.lists {
            if list.unavailable.is_some() {
                continue;
            }
            for item in &list.tasks {
                for image in item.images.as_deref().unwrap_or(&[]) {
                    if let Some(&idx) = seen.get(&image.id) {
                        out[idx] = image.clone();
                    } else {
                        seen.insert(image.id.clone(), out.len());
                        out.push(image.clone());
                    }
                }
            }
        }
    }
    out
}

/// The Markdown files for a workspace, as paths and text, without the pictures.
pub fn markdown_files<F>(workspace: &Workspace, describe_reminder: F) -> Vec<MarkdownFile>
where
    F: Fn(&Reminder) -> String,
{
    let mut files = Vec::new();
    let mut category_namer = Namer::new();
    category_namer.next(IMAGES_FOLDER, &[""]);

    for category in &workspace.categories {
        let raw_folder = if category.archived_at.is_some() {
            format!("{} (archived)", category.name)
        } else {
            category.name.clone()
        };
        let folder = category_namer.next(&file_name(&raw_folder, "Category"), &[""]);
        let mut list_namer = Namer::new();
        for list in &category.lists {
            if list.unavailable.is_some() {
                continue;
            }
            let notes: Vec<Item> = list.tasks.iter().filter(|i| is_note(i)).cloned().collect();
            let tasks: Vec<Item> = list.tasks.iter().filter(|i| !is_note(i)).cloned().collect();
            let raw_list = if category.archived_at.is_none() && list.archived_at.is_some() {
                format!("{} (archived)", list.name)
            } else {
                list.name.clone()
            };
            let base = list_namer.next(&file_name(&raw_list, "List"), &[".md", ""]);
            if !tasks.is_empty() || notes.is_empty() {
                files.push(MarkdownFile {
                    name: format!("{folder}/{base}.md"),
                    text: tasks_file(list, &tasks, &describe_reminder),
                });
            }
            if notes.is_empty() {
                continue;
            }
            let mut note_namer = Namer::new();
            for note in &notes {
                let n = note_namer.next(&file_name(&note_name(note), "Note"), &[".md"]);
                files.push(MarkdownFile {
                    name: format!("{folder}/{base}/{n}.md"),
                    text: note_file(note, &describe_reminder),
                });
            }
        }
    }
    files
}

/// Creates a .zip of a workspace as Markdown files + JPEGs in `images/`.
pub fn create_markdown_export<R, F>(
    workspace: &Workspace,
    now_ms: i64,
    describe_reminder: R,
    mut load_image: F,
) -> CoreResult<MarkdownExportOutput>
where
    R: Fn(&Reminder) -> String,
    F: FnMut(&ImageRef) -> Option<Vec<u8>>,
{
    let md_files = markdown_files(workspace, describe_reminder);
    let mut owned_entries: Vec<(String, Vec<u8>)> = md_files
        .into_iter()
        .map(|f| (f.name, f.text.into_bytes()))
        .collect();

    let images = exported_images(workspace);
    let mut missing = 0usize;
    for image in &images {
        let data = if is_starter_image(image) {
            Some(STARTER_IMAGE_BYTES.to_vec())
        } else {
            load_image(image)
        };
        if let Some(bytes) = data {
            owned_entries.push((format!("{IMAGES_FOLDER}/{}.jpg", image.id), bytes));
        } else {
            missing += 1;
        }
    }

    let unavailable: usize = workspace
        .categories
        .iter()
        .map(|c| c.lists.iter().filter(|l| l.unavailable.is_some()).count())
        .sum();

    let slices: Vec<(&str, &[u8])> = owned_entries
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_slice()))
        .collect();
    let bytes = zip_files(&slices, now_ms)?;
    Ok(MarkdownExportOutput {
        bytes,
        files: owned_entries.len(),
        images: images.len() - missing,
        missing,
        unavailable,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backup::{extract_zip_entry, list_zip_entries};
    use crate::model::{transition, Category};
    use crate::seeded::random_uuid;

    fn make_image(width: u32, height: u32) -> ImageRef {
        ImageRef {
            id: random_uuid(),
            key: crate::crypto::base64url(&[9u8; 32]),
            width,
            height,
        }
    }
    use serde_json::json;

    fn example_workspace() -> Workspace {
        Workspace {
            version: 1,
            selected_id: Some("work".to_string()),
            haptics: false,
            categories: vec![
                Category {
                    id: "work".to_string(),
                    name: "Work".to_string(),
                    icon: None,
                    lists: vec![
                        List {
                            id: "today".to_string(),
                            name: "Today".to_string(),
                            tasks: vec![
                                Item {
                                    id: "draft".to_string(),
                                    title: "Draft the brief".to_string(),
                                    details: "Start with the outline".to_string(),
                                    done: false,
                                    ..Default::default()
                                },
                                Item {
                                    id: "review".to_string(),
                                    title: "Review the brief".to_string(),
                                    details: String::new(),
                                    done: true,
                                    completed_order: Some(1),
                                    ..Default::default()
                                },
                            ],
                            ..Default::default()
                        },
                        List {
                            id: "ideas".to_string(),
                            name: "Ideas".to_string(),
                            tasks: vec![],
                            ..Default::default()
                        },
                        List {
                            id: "later".to_string(),
                            name: "Later".to_string(),
                            tasks: vec![],
                            ..Default::default()
                        },
                    ],
                    ..Default::default()
                },
                Category {
                    id: "personal".to_string(),
                    name: "Personal".to_string(),
                    icon: None,
                    lists: vec![List {
                        id: "home".to_string(),
                        name: "Home".to_string(),
                        tasks: vec![],
                        ..Default::default()
                    }],
                    ..Default::default()
                },
            ],
            trash: vec![],
            extra: Default::default(),
        }
    }

    fn file_text<'a>(files: &'a [MarkdownFile], name: &str) -> Option<&'a str> {
        files.iter().find(|f| f.name == name).map(|f| f.text.as_str())
    }

    #[test]
    fn tasks_list_is_checklist_with_subtasks_details_and_completed_last() {
        let mut state = example_workspace();
        state = transition(
            &state,
            &json!({ "type": "task.subtask.add", "categoryId": "work", "listId": "today", "parentId": "draft", "id": "outline", "title": "Write the *outline*" }),
            100,
        )
        .unwrap();
        state = transition(
            &state,
            &json!({ "type": "task.reminder", "categoryId": "work", "listId": "today", "id": "draft", "reminder": { "date": "2026-12-08", "time": "09:30" } }),
            200,
        )
        .unwrap();
        let files = markdown_files(&state, plain_reminder);
        let names: Vec<&str> = files.iter().map(|f| f.name.as_str()).collect();
        assert_eq!(names, vec!["Work/Today.md", "Work/Ideas.md", "Work/Later.md", "Personal/Home.md"]);
        assert_eq!(
            file_text(&files, "Work/Today.md").unwrap(),
            [
                "# Today",
                "",
                "- [ ] Draft the brief  ",
                "  Start with the outline  ",
                "  Reminder: 2026-12-08 09:30",
                "  - [ ] Write the \\*outline\\*",
                "- [x] Review the brief",
                "",
            ]
            .join("\n")
        );
        assert_eq!(file_text(&files, "Work/Later.md").unwrap(), "# Later\n");
    }

    #[test]
    fn task_title_details_and_reminder_stay_on_own_lines() {
        let mut state = example_workspace();
        state = transition(
            &state,
            &json!({ "type": "task.add", "categoryId": "personal", "listId": "home", "id": "shop", "title": "Shop", "details": "Buy:\n• milk" }),
            100,
        )
        .unwrap();
        state = transition(
            &state,
            &json!({ "type": "task.reminder", "categoryId": "personal", "listId": "home", "id": "shop", "reminder": { "date": "2026-12-08" } }),
            200,
        )
        .unwrap();
        state = transition(
            &state,
            &json!({ "type": "task.add", "categoryId": "personal", "listId": "home", "id": "list-first", "title": "Pack", "details": "• socks" }),
            300,
        )
        .unwrap();
        let files = markdown_files(&state, plain_reminder);
        let home = file_text(&files, "Personal/Home.md").unwrap();
        assert!(home.contains("- [ ] Pack\n  - socks\n"));
        assert!(home.contains("- [ ] Shop  \n  Buy:\n  - milk\n\n  Reminder: 2026-12-08\n"));
    }

    #[test]
    fn literal_markdown_lines_are_escaped() {
        let details = "# Not a heading\n#hashtag\n> not a quote\n---\nfoo\n===\n- [ ] not a box\n• [x] nor this\n- a bullet\n* another";
        let mut state = transition(
            &example_workspace(),
            &json!({ "type": "list.add", "categoryId": "personal", "id": "journal", "name": "Journal" }),
            100,
        )
        .unwrap();
        state = transition(
            &state,
            &json!({ "type": "task.add", "categoryId": "personal", "listId": "journal", "id": "n1", "kind": "note", "title": "Raw", "details": details }),
            200,
        )
        .unwrap();
        state = transition(
            &state,
            &json!({ "type": "task.add", "categoryId": "personal", "listId": "home", "id": "t1", "title": "Task", "details": "> quoted" }),
            300,
        )
        .unwrap();
        let files = markdown_files(&state, plain_reminder);
        assert_eq!(
            file_text(&files, "Personal/Journal/Raw.md").unwrap(),
            [
                "# Raw",
                "",
                "\\# Not a heading  ",
                "#hashtag  ",
                "\\> not a quote  ",
                "\\---  ",
                "foo  ",
                "\\===",
                "- \\[ ] not a box",
                "- \\[x] nor this",
                "- a bullet",
                "* another",
                "",
            ]
            .join("\n")
        );
        assert!(file_text(&files, "Personal/Home.md")
            .unwrap()
            .contains("- [ ] Task  \n  \\> quoted\n"));
    }

    #[test]
    fn notes_are_exported_as_folder_with_unique_names() {
        let mut state = example_workspace();
        state = transition(
            &state,
            &json!({ "type": "list.add", "categoryId": "personal", "id": "journal", "name": "Journal" }),
            100,
        )
        .unwrap();
        state = transition(
            &state,
            &json!({ "type": "task.add", "categoryId": "personal", "listId": "journal", "id": "n1", "kind": "note", "title": "Trip", "details": "Pack:\n• socks\n• map\nThen leave\nearly" }),
            200,
        )
        .unwrap();
        state = transition(
            &state,
            &json!({ "type": "task.add", "categoryId": "personal", "listId": "journal", "id": "n2", "kind": "note", "title": "", "details": "An idea: what/if?\nmore" }),
            300,
        )
        .unwrap();
        state = transition(
            &state,
            &json!({ "type": "task.add", "categoryId": "personal", "listId": "journal", "id": "n3", "kind": "note", "title": "trip", "details": "Again" }),
            400,
        )
        .unwrap();
        let files = markdown_files(&state, plain_reminder);
        let notes: Vec<&str> = files
            .iter()
            .filter(|f| f.name.starts_with("Personal/Journal/"))
            .map(|f| f.name.as_str())
            .collect();
        assert_eq!(
            notes,
            vec![
                "Personal/Journal/trip.md",
                "Personal/Journal/An idea what if.md",
                "Personal/Journal/Trip 2.md",
            ]
        );
        assert_eq!(
            file_text(&files, "Personal/Journal/An idea what if.md").unwrap(),
            "An idea: what/if?  \nmore\n"
        );
        assert_eq!(
            file_text(&files, "Personal/Journal/Trip 2.md").unwrap(),
            "# Trip\n\nPack:\n- socks\n- map\n\nThen leave  \nearly\n"
        );
        assert!(file_text(&files, "Personal/Journal.md").is_none());
    }

    #[test]
    fn file_names_are_sanitized_and_deduplicated() {
        assert_eq!(file_name("a/b: c?", "X"), "a b c");
        assert_eq!(file_name(" ..hidden. ", "X"), "hidden");
        assert_eq!(file_name("***", "X"), "X");
        assert_eq!(file_name("CON", "X"), "CON (1)");

        let mut state = example_workspace();
        for (id, name) in [("images", "Images"), ("work2", "work")] {
            state = transition(&state, &json!({ "type": "category.add", "id": id, "name": name }), 100).unwrap();
            state = transition(&state, &json!({ "type": "list.add", "categoryId": id, "id": format!("{id}-list"), "name": "Today" }), 200).unwrap();
        }
        let mut folders = Vec::new();
        for f in markdown_files(&state, plain_reminder) {
            let root = f.name.split('/').next().unwrap().to_string();
            if !folders.contains(&root) {
                folders.push(root);
            }
        }
        assert_eq!(folders, vec!["Work", "Personal", "Images 2", "work 2"]);
    }

    #[test]
    fn zip_holds_markdown_and_pictures_and_skips_unavailable_shared_lists() {
        let a = make_image(800, 600);
        let b = make_image(600, 800);
        let mut state = example_workspace();
        state.categories[0].lists[0].tasks[0].images = Some(vec![a.clone(), b.clone()]);
        state.categories[1].lists.push(List {
            id: "trip".to_string(),
            name: "Trip".to_string(),
            shared_id: Some("shared-2".to_string()),
            unavailable: Some("loading".to_string()),
            tasks: vec![],
            ..Default::default()
        });

        let out = create_markdown_export(&state, 1_700_000_000_000, describe_reminder_text, |img| {
            if img.id == a.id {
                Some(vec![0xff, 0xd8, 1])
            } else {
                None
            }
        })
        .unwrap();
        assert_eq!((out.images, out.missing, out.unavailable), (1, 1, 1));
        let entries = list_zip_entries(&out.bytes).unwrap();
        assert!(entries.iter().any(|e| e.name == format!("images/{}.jpg", a.id)));
        assert!(!entries.iter().any(|e| e.name == format!("images/{}.jpg", b.id)));
        assert!(!entries.iter().any(|e| e.name == "Personal/Trip.md"));
        let today_entry = entries.iter().find(|e| e.name == "Work/Today.md").unwrap();
        let today = String::from_utf8(extract_zip_entry(&out.bytes, today_entry, 65536).unwrap()).unwrap();
        assert!(today.contains(&format!("  ![](../images/{}.jpg)", a.id)));
    }

    #[test]
    fn reminder_text_formats_date_time_and_repeat() {
        assert_eq!(
            describe_reminder_text(&Reminder {
                date: "2026-12-08".to_string(),
                time: None,
                repeat: None,
                occurrence: None,
                next: None,
            }),
            "2026-12-08"
        );
        assert_eq!(
            describe_reminder_text(&Reminder {
                date: "2026-12-08".to_string(),
                time: Some("07:00".to_string()),
                repeat: Some(Repeat {
                    every: 1,
                    unit: "week".to_string(),
                    weekdays: None,
                    start: None,
                    until: None,
                    count: None,
                }),
                occurrence: None,
                next: None,
            }),
            "2026-12-08 07:00 (Weekly)"
        );
        assert_eq!(
            describe_reminder_text(&Reminder {
                date: "2026-12-08".to_string(),
                time: None,
                repeat: Some(Repeat {
                    every: 2,
                    unit: "day".to_string(),
                    weekdays: None,
                    start: None,
                    until: Some("2027-01-01".to_string()),
                    count: None,
                }),
                occurrence: None,
                next: None,
            }),
            "2026-12-08 (Every 2 days, until 2027-01-01)"
        );
    }

    #[test]
    fn raw_html_and_scriptable_links_in_details_are_escaped() {
        assert_eq!(literal_line("a < b and 1 < 2"), "a < b and 1 < 2");
        assert_eq!(literal_line("<script>alert(1)</script>"), "\\<script>alert(1)\\</script>");
        assert_eq!(literal_line("<img src=x onerror=alert(1)>"), "\\<img src=x onerror=alert(1)>");
        assert_eq!(literal_line("[click](javascript:alert(1))"), "[click]\\(javascript:alert(1))");
        assert_eq!(literal_line("[pic](<data:text/html,hi>)"), "[pic]\\(\\<data:text/html,hi>)");
        assert_eq!(literal_line("[ok](https://noticas.org)"), "[ok](https://noticas.org)");
    }
}
