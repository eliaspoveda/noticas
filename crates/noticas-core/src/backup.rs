use crate::crypto::{is_uuid_lower, MAX_WORKSPACE_BYTES};
use crate::error::{CoreError, CoreResult, WorkspaceLimitDetail};
use crate::model::{
    group_tasks, is_note, is_shared_category, is_shared_list, normalize_workspace,
    stamp_version, workspace_images, Category, List, TrashEntry, Workspace, WORKSPACE_VERSION,
};
use crate::reminders::epoch_ms_to_ymd_hm;
use crate::seeded::{is_starter_image, STARTER_IMAGE_BYTES};
use flate2::read::DeflateDecoder;
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};
use std::io::Read;

pub const BACKUP_FORMAT: &str = "noticas-backup";
pub const BACKUP_VERSION: u64 = 1;
pub const MAX_IMAGE_BYTES: usize = 1_000_000;
pub const BASE_BACKUP_JSON_BYTES: usize = 4 * 1024 * 1024;
pub const MAX_SHARED_BACKUP_ENTRY_BYTES: usize = 512 * 1024;
pub const MAX_BACKUP_JSON_INFLATE: usize = 128 * 1024 * 1024;

/// Maximum UTF-8 JSON bytes allowed for a backup carrying `shared_count` shared lists.
pub fn backup_json_limit(shared_count: usize) -> usize {
    MAX_BACKUP_JSON_INFLATE.min(
        BASE_BACKUP_JSON_BYTES
            .saturating_add(shared_count.saturating_mul(MAX_SHARED_BACKUP_ENTRY_BYTES)),
    )
}

pub fn encode_workspace_data(text: &str) -> CoreResult<Vec<u8>> {
    if text.len() > MAX_WORKSPACE_BYTES {
        return Err(CoreError::WorkspaceLimit(WorkspaceLimitDetail::size()));
    }
    Ok(text.as_bytes().to_vec())
}

fn to_wire_category(cat: &mut Value) {
    if let Some(obj) = cat.as_object_mut() {
        if let Some(lists) = obj.remove("lists") {
            obj.insert("columns".to_string(), lists);
        }
    }
}

fn from_wire_category(cat: &mut Value) {
    if let Some(obj) = cat.as_object_mut() {
        if let Some(cols) = obj.remove("columns") {
            obj.insert("lists".to_string(), cols);
        }
    }
}

/// Computes the exact serialized byte length of `serialize_backup(workspace)` without allocating
/// an intermediate `serde_json::Value` tree or output `String`.
pub fn serialized_backup_len(workspace: &Workspace) -> CoreResult<usize> {
    struct ByteCounter(usize);
    impl std::io::Write for ByteCounter {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0 += buf.len();
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    let mut counter = ByteCounter(0);
    serde_json::to_writer(&mut counter, workspace)
        .map_err(|_| CoreError::InvalidInput("Failed to serialize workspace.".to_string()))?;

    // Envelope: `{"format":"noticas-backup","version":1,"workspace":` (51 bytes) + `}` (1 byte) = 52 bytes.
    // Every Category renames `"lists"` (5) -> `"columns"` (7) = +2 bytes.
    let mut total = counter.0 + 52 + workspace.categories.len() * 2;
    let mut needs_exact_fallback = workspace
        .categories
        .iter()
        .any(|c| c.extra.contains_key("columns"));
    for entry in &workspace.trash {
        match entry.kind.as_str() {
            "category" => {
                if let Some(obj) = entry.entity.as_object() {
                    if obj.contains_key("columns") {
                        needs_exact_fallback = true;
                        break;
                    }
                    if obj.contains_key("lists") {
                        total += 2;
                    }
                }
            }
            "list" => {
                // `"list"` (4) -> `"column"` (6)
                total += 2;
            }
            "task" => {
                if entry.list_id.is_some() {
                    if entry.extra.contains_key("columnId") {
                        needs_exact_fallback = true;
                        break;
                    }
                    // `"listId"` (6) -> `"columnId"` (8)
                    total += 2;
                }
            }
            _ => {}
        }
    }

    if needs_exact_fallback || total + 256 >= MAX_WORKSPACE_BYTES {
        return Ok(serialize_backup(workspace)?.len());
    }
    Ok(total)
}

/// Serializes a workspace into the `noticas-backup` v1 JSON envelope with legacy `columns`/`column`/`columnId` wire keys.
pub fn serialize_backup(workspace: &Workspace) -> CoreResult<String> {
    serialize_backup_with_shared(workspace, &[])
}

/// A backup with the shared lists it keeps beside the workspace (`shared_lists_for_backup`), under `shared`, which
/// an older Noticas ignores. With none it is the plain backup.
pub fn serialize_backup_with_shared(workspace: &Workspace, shared: &[Value]) -> CoreResult<String> {
    let mut ws_val = serde_json::to_value(workspace)
        .map_err(|_| CoreError::InvalidInput("Failed to serialize workspace.".to_string()))?;
    if let Some(obj) = ws_val.as_object_mut() {
        if let Some(cats) = obj.get_mut("categories").and_then(|v| v.as_array_mut()) {
            for cat in cats {
                to_wire_category(cat);
            }
        }
        if let Some(trash) = obj.get_mut("trash").and_then(|v| v.as_array_mut()) {
            for entry in trash {
                if let Some(eobj) = entry.as_object_mut() {
                    match eobj.get("kind").and_then(|v| v.as_str()) {
                        Some("category") => {
                            if let Some(ent) = eobj.get_mut("entity") {
                                to_wire_category(ent);
                            }
                        }
                        Some("list") => {
                            eobj.insert("kind".to_string(), Value::String("column".to_string()));
                        }
                        Some("task") => {
                            if let Some(lid) = eobj.remove("listId") {
                                eobj.insert("columnId".to_string(), lid);
                            }
                        }
                        _ => {}
                    }
                }
            }
        }
    }
    let mut envelope = Map::new();
    envelope.insert("format".to_string(), Value::String(BACKUP_FORMAT.to_string()));
    envelope.insert("version".to_string(), Value::from(BACKUP_VERSION));
    envelope.insert("workspace".to_string(), ws_val);
    if !shared.is_empty() {
        envelope.insert("shared".to_string(), Value::Array(shared.to_vec()));
    }
    let raw = serde_json::to_string(&Value::Object(envelope))
        .map_err(|_| CoreError::InvalidInput("Failed to serialize backup.".to_string()))?;
    if raw.len() > backup_json_limit(shared.len()) {
        return Err(CoreError::WorkspaceLimit(WorkspaceLimitDetail::size()));
    }
    Ok(raw)
}

/// Parses a `noticas-backup` v1 JSON envelope, translating legacy `columns`/`column`/`columnId` keys back to `lists`/`list`/`listId`.
pub fn parse_backup(raw: &str) -> CoreResult<Workspace> {
    parse_backup_with_shared(raw).map(|(workspace, _)| workspace)
}

/// A backup's workspace and the shared lists it keeps beside it, each checked as any list is; an entry that fails
/// is left out. The workspace has its own size limit; the shared lists count only towards the backup's.
pub fn parse_backup_with_shared(raw: &str) -> CoreResult<(Workspace, Vec<Value>)> {
    if raw.len() > MAX_BACKUP_JSON_INFLATE {
        return Err(CoreError::WorkspaceLimit(WorkspaceLimitDetail::size()));
    }
    let mut parsed: Value =
        serde_json::from_str(raw).map_err(|_| CoreError::InvalidInput("Invalid backup JSON.".to_string()))?;
    let Some(obj) = parsed.as_object_mut() else {
        return Err(CoreError::InvalidInput("Invalid backup format.".to_string()));
    };
    if obj.get("format").and_then(|v| v.as_str()) != Some(BACKUP_FORMAT) {
        return Err(CoreError::InvalidInput("Choose a backup exported from Noticas.".to_string()));
    }
    let Some(ver) = obj.get("version").and_then(|v| v.as_u64()) else {
        return Err(CoreError::InvalidInput("Invalid backup version.".to_string()));
    };
    if ver > BACKUP_VERSION {
        return Err(CoreError::NewerWorkspace);
    }
    if ver != BACKUP_VERSION {
        return Err(CoreError::InvalidInput("Unsupported backup version.".to_string()));
    }
    let Some(mut ws_val) = obj.remove("workspace") else {
        return Err(CoreError::InvalidInput("Missing workspace in backup.".to_string()));
    };
    // Without shared lists the backup's text is measured as it always was; with them, the text it would be without.
    let shared_val = obj.remove("shared");
    match &shared_val {
        None => {
            let _ = encode_workspace_data(raw)?;
        }
        Some(_) => {
            let mut rest = obj.clone();
            rest.insert("workspace".to_string(), ws_val.clone());
            let _ = encode_workspace_data(&Value::Object(rest).to_string())?;
        }
    }
    let shared = read_shared_backup_lists(shared_val.as_ref());
    if raw.len() > backup_json_limit(shared.len()) {
        return Err(CoreError::WorkspaceLimit(WorkspaceLimitDetail::size()));
    }
    if let Some(ws_ver) = ws_val.get("version").and_then(|v| v.as_u64()) {
        if ws_ver > WORKSPACE_VERSION {
            return Err(CoreError::NewerWorkspace);
        }
    }
    if let Some(wobj) = ws_val.as_object_mut() {
        if let Some(cats) = wobj.get_mut("categories").and_then(|v| v.as_array_mut()) {
            for cat in cats {
                from_wire_category(cat);
            }
        }
        if let Some(trash) = wobj.get_mut("trash").and_then(|v| v.as_array_mut()) {
            for entry in trash {
                if let Some(eobj) = entry.as_object_mut() {
                    match eobj.get("kind").and_then(|v| v.as_str()) {
                        Some("category") => {
                            if let Some(ent) = eobj.get_mut("entity") {
                                from_wire_category(ent);
                            }
                        }
                        Some("column") => {
                            eobj.insert("kind".to_string(), Value::String("list".to_string()));
                        }
                        Some("task") => {
                            if let Some(cid) = eobj.remove("columnId") {
                                eobj.insert("listId".to_string(), cid);
                            }
                        }
                        _ => {}
                    }
                }
            }
        }
    }
    let ws: Workspace = serde_json::from_value(ws_val)
        .map_err(|_| CoreError::InvalidInput("Invalid workspace in backup.".to_string()))?;
    Ok((normalize_workspace(ws)?, shared))
}

/// Strips shared categories, shared list pointers, shared trash entries, and sharing lifecycle notes before user backup export.
pub fn own_workspace(workspace: &Workspace) -> Workspace {
    let mut out = workspace.clone();
    out.categories.retain(|c| !is_shared_category(c));
    for cat in &mut out.categories {
        cat.sharing = None;
        cat.lists.retain(|l| !is_shared_list(l));
        for list in &mut cat.lists {
            list.sharing = None;
        }
    }
    let without_list_note = |val: &mut Value| {
        if let Some(obj) = val.as_object_mut() {
            if obj.get("sharedId").is_none() {
                obj.remove("sharing");
            }
        }
    };
    out.trash.retain(|e| e.shared.is_none());
    for entry in &mut out.trash {
        match entry.kind.as_str() {
            "list" => without_list_note(&mut entry.entity),
            "category" => {
                if let Some(obj) = entry.entity.as_object_mut() {
                    obj.remove("sharing");
                    if let Some(lists) = obj.get_mut("lists").and_then(|v| v.as_array_mut()) {
                        lists.retain(|l| l.get("sharedId").and_then(|v| v.as_str()).is_none());
                        for l in lists.iter_mut() {
                            without_list_note(l);
                        }
                    }
                }
            }
            _ => {}
        }
    }
    if !out
        .selected_id
        .as_deref()
        .is_some_and(|sid| out.categories.iter().any(|c| c.id == sid))
    {
        out.selected_id = out.categories.first().map(|c| c.id.clone());
    }
    stamp_version(&mut out);
    out
}

fn category_is_unsharing(cat: &Category) -> bool {
    !is_shared_category(cat)
        && cat.sharing.as_ref().is_some_and(|s| {
            s.get("hold").and_then(|v| v.as_bool()) == Some(true)
                && s.get("id").and_then(|v| v.as_str()).is_some()
        })
}

fn list_val_holds_note(val: &Value) -> bool {
    val.get("sharing").is_some_and(|s| !s.is_null())
        && val.get("sharedId").and_then(|v| v.as_str()).is_none()
}

fn entry_holds_note(entry: &TrashEntry) -> bool {
    match entry.kind.as_str() {
        "list" => list_val_holds_note(&entry.entity),
        "category" => {
            entry.entity.get("sharing").is_some_and(|s| !s.is_null())
                || entry
                    .entity
                    .get("lists")
                    .and_then(|v| v.as_array())
                    .is_some_and(|ls| ls.iter().any(list_val_holds_note))
        }
        _ => false,
    }
}

fn ids_of_list(list: &List) -> Vec<String> {
    let mut out = Vec::with_capacity(1 + list.tasks.len());
    out.push(list.id.clone());
    out.extend(list.tasks.iter().map(|t| t.id.clone()));
    out
}

fn ids_of_list_val(val: &Value) -> Vec<String> {
    let mut out = Vec::new();
    if let Some(id) = val.get("id").and_then(|v| v.as_str()) {
        out.push(id.to_string());
    }
    if let Some(tasks) = val.get("tasks").and_then(|v| v.as_array()) {
        for t in tasks {
            if let Some(id) = t.get("id").and_then(|v| v.as_str()) {
                out.push(id.to_string());
            }
        }
    }
    out
}

fn ids_of_entry(entry: &TrashEntry) -> Vec<String> {
    match entry.kind.as_str() {
        "category" => {
            let mut out = Vec::new();
            if let Some(id) = entry.entity.get("id").and_then(|v| v.as_str()) {
                out.push(id.to_string());
            }
            if let Some(lists) = entry.entity.get("lists").and_then(|v| v.as_array()) {
                for l in lists {
                    out.extend(ids_of_list_val(l));
                }
            }
            out
        }
        "list" => ids_of_list_val(&entry.entity),
        _ => {
            let mut out = Vec::new();
            if let Some(id) = entry.entity.get("id").and_then(|v| v.as_str()) {
                out.push(id.to_string());
            }
            if let Some(ch) = &entry.children {
                for c in ch {
                    out.push(c.id.clone());
                }
            }
            out
        }
    }
}

/// Merges a restored personal backup with live shared categories/lists from `current`.
pub fn restored_workspace(backup: &Workspace, current: &Workspace) -> CoreResult<Workspace> {
    let mut restored = own_workspace(backup);
    let whole = |cat: &Category| is_shared_category(cat) || category_is_unsharing(cat);

    let shared_categories: Vec<(usize, Category)> = current
        .categories
        .iter()
        .enumerate()
        .filter(|(_, cat)| whole(cat))
        .map(|(idx, cat)| (idx, cat.clone()))
        .collect();

    let mut staying: Vec<(Category, Vec<(usize, List)>)> = Vec::new();
    for cat in &current.categories {
        if whole(cat) {
            continue;
        }
        let lists: Vec<(usize, List)> = cat
            .lists
            .iter()
            .enumerate()
            .filter(|(_, l)| is_shared_list(l) || l.sharing.is_some())
            .map(|(idx, l)| (idx, l.clone()))
            .collect();
        if !lists.is_empty() {
            staying.push((cat.clone(), lists));
        }
    }

    let kept: Vec<TrashEntry> = current
        .trash
        .iter()
        .filter(|e| e.shared.is_some() || entry_holds_note(e))
        .cloned()
        .collect();

    if staying.is_empty() && kept.is_empty() && shared_categories.is_empty() {
        return normalize_workspace(restored);
    }

    let mut taken: HashSet<String> = HashSet::new();
    for (_, cat) in &shared_categories {
        taken.insert(cat.id.clone());
        for l in &cat.lists {
            if is_shared_list(l) {
                taken.insert(l.id.clone());
            } else {
                taken.extend(ids_of_list(l));
            }
        }
    }
    for (_, lists) in &staying {
        for (_, l) in lists {
            if is_shared_list(l) {
                taken.insert(l.id.clone());
            } else {
                taken.extend(ids_of_list(l));
            }
        }
    }
    for entry in &kept {
        if entry.shared.is_none() {
            taken.extend(ids_of_entry(entry));
        }
    }

    let mut moved_cats: HashMap<String, String> = HashMap::new();
    let mut moved_lists: HashMap<String, String> = HashMap::new();
    let fresh_list = |list: List, moved_lists: &mut HashMap<String, String>| -> List {
        if !ids_of_list(&list).iter().any(|id| taken.contains(id)) {
            return list;
        }
        let new_list_id = crate::seeded::random_uuid();
        moved_lists.insert(list.id.clone(), new_list_id.clone());
        let task_ids: HashMap<String, String> = list
            .tasks
            .iter()
            .map(|item| (item.id.clone(), crate::seeded::random_uuid()))
            .collect();
        let tasks = list
            .tasks
            .into_iter()
            .map(|mut item| {
                if let Some(new_id) = task_ids.get(&item.id) {
                    item.id = new_id.clone();
                }
                if let Some(ref pid) = item.parent_id {
                    if let Some(new_pid) = task_ids.get(pid) {
                        item.parent_id = Some(new_pid.clone());
                    }
                }
                if let Some(ref mut rem) = item.reminder {
                    if let Some(ref next_id) = rem.next {
                        if let Some(new_next) = task_ids.get(next_id) {
                            rem.next = Some(new_next.clone());
                        }
                    }
                }
                item
            })
            .collect();
        List {
            id: new_list_id,
            tasks,
            ..list
        }
    };

    let mut categories: Vec<Category> = restored
        .categories
        .into_iter()
        .map(|mut cat| {
            cat.lists = cat
                .lists
                .into_iter()
                .map(|l| fresh_list(l, &mut moved_lists))
                .collect();
            if taken.contains(&cat.id) {
                let new_cat_id = crate::seeded::random_uuid();
                moved_cats.insert(cat.id.clone(), new_cat_id.clone());
                cat.id = new_cat_id;
            }
            cat
        })
        .collect();

    if categories.is_empty() && !staying.is_empty() {
        categories.push(Category {
            id: staying[0].0.id.clone(),
            name: staying[0].0.name.clone(),
            icon: None,
            lists: Vec::new(),
            shared_category_id: None,
            shared_category: None,
            sharing: None,
            ..Default::default()
        });
    }

    for (stay_cat, lists) in staying {
        let tidx = categories
            .iter()
            .position(|c| c.id == stay_cat.id)
            .unwrap_or(0);
        let tc = &mut categories[tidx];
        if tc.lists.len() + lists.len() > crate::model::LISTS_PER_CATEGORY_LIMIT {
            return Err(CoreError::InvalidInput(
                "This backup can’t be restored beside the lists you share with other people: a category would hold more than 30 lists. Nothing was changed."
                    .to_string(),
            ));
        }
        for (idx, list) in lists {
            let pos = idx.min(tc.lists.len());
            tc.lists.insert(pos, list);
        }
    }

    for (idx, cat) in shared_categories {
        let pos = idx.min(categories.len());
        categories.insert(pos, cat);
    }

    let mut trash: Vec<TrashEntry> = restored
        .trash
        .into_iter()
        .filter(|entry| !ids_of_entry(entry).iter().any(|id| taken.contains(id)))
        .map(|mut entry| {
            if entry.kind == "task" {
                if let Some(ref lid) = entry.list_id {
                    if let Some(new_lid) = moved_lists.get(lid) {
                        entry.list_id = Some(new_lid.clone());
                    }
                }
            }
            if entry.kind == "task" || entry.kind == "list" {
                if let Some(ref cid) = entry.category_id {
                    if let Some(new_cid) = moved_cats.get(cid) {
                        entry.category_id = Some(new_cid.clone());
                    }
                }
            }
            entry
        })
        .collect();
    trash.extend(kept);
    trash.sort_by_key(|e| e.deleted.unwrap_or(0));

    let selected_id = restored
        .selected_id
        .and_then(|sid| moved_cats.get(&sid).cloned().or(Some(sid)))
        .filter(|sid| categories.iter().any(|c| &c.id == sid))
        .or_else(|| categories.first().map(|c| c.id.clone()));

    restored.categories = categories;
    restored.trash = trash;
    restored.selected_id = selected_id;
    stamp_version(&mut restored);
    normalize_workspace(restored)
}

pub fn is_zip(bytes: &[u8]) -> bool {
    bytes.len() >= 2 && bytes[0] == 0x50 && bytes[1] == 0x4b
}

/// Standard ZIP32 Store-only writer matching `packages/core/src/backup-archive.js:zipFiles`.
pub fn zip_files(entries: &[(&str, &[u8])], now_ms: i64) -> CoreResult<Vec<u8>> {
    if entries.len() > 0xffff {
        return Err(CoreError::Zip("Too many files for a ZIP archive.".to_string()));
    }
    let (year, month, day, hour, minute, second) = epoch_ms_to_ymd_hm(now_ms);
    let dos_time: u16 = ((hour as u16) << 11) | ((minute as u16) << 5) | ((second as u16) >> 1);
    let dos_date: u16 = (((year.max(1980) - 1980) as u16) << 9) | ((month as u16) << 5) | (day as u16);

    let mut out = Vec::new();
    let mut central = Vec::new();
    for &(name, data) in entries {
        let name_bytes = name.as_bytes();
        if name_bytes.len() > 0xffff || data.len() > 0xffff_ffff {
            return Err(CoreError::Zip("File too large for ZIP32.".to_string()));
        }
        let offset = out.len();
        if offset > 0xffff_ffff {
            return Err(CoreError::Zip("ZIP archive exceeds 4 GiB.".to_string()));
        }
        let crc = crc32fast::hash(data);
        let size = data.len() as u32;
        let nlen = name_bytes.len() as u16;

        // Local file header (30 bytes)
        out.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes()); // version needed
        out.extend_from_slice(&0x0800u16.to_le_bytes()); // UTF-8
        out.extend_from_slice(&0u16.to_le_bytes()); // method 0 = Store
        out.extend_from_slice(&dos_time.to_le_bytes());
        out.extend_from_slice(&dos_date.to_le_bytes());
        out.extend_from_slice(&crc.to_le_bytes());
        out.extend_from_slice(&size.to_le_bytes());
        out.extend_from_slice(&size.to_le_bytes());
        out.extend_from_slice(&nlen.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes()); // extra len
        out.extend_from_slice(name_bytes);
        out.extend_from_slice(data);

        // Central directory header (46 bytes)
        central.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes()); // version made by
        central.extend_from_slice(&20u16.to_le_bytes()); // version needed
        central.extend_from_slice(&0x0800u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&dos_time.to_le_bytes());
        central.extend_from_slice(&dos_date.to_le_bytes());
        central.extend_from_slice(&crc.to_le_bytes());
        central.extend_from_slice(&size.to_le_bytes());
        central.extend_from_slice(&size.to_le_bytes());
        central.extend_from_slice(&nlen.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes()); // extra
        central.extend_from_slice(&0u16.to_le_bytes()); // comment
        central.extend_from_slice(&0u16.to_le_bytes()); // disk
        central.extend_from_slice(&0u16.to_le_bytes()); // internal attrs
        central.extend_from_slice(&0u32.to_le_bytes()); // external attrs
        central.extend_from_slice(&(offset as u32).to_le_bytes());
        central.extend_from_slice(name_bytes);
    }

    let cd_offset = out.len();
    if cd_offset + central.len() + 22 > 0xffff_ffff {
        return Err(CoreError::Zip("ZIP archive exceeds 4 GiB.".to_string()));
    }
    out.extend_from_slice(&central);

    // EOCD (22 bytes)
    let count = entries.len() as u16;
    out.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes()); // disk numbers
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&(central.len() as u32).to_le_bytes());
    out.extend_from_slice(&(cd_offset as u32).to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    Ok(out)
}

#[derive(Debug, Clone)]
pub struct ZipEntryInfo {
    pub name: String,
    pub method: u16,
    pub crc: u32,
    pub compressed_size: usize,
    pub uncompressed_size: usize,
    pub local_offset: usize,
}

fn read_u16_le(b: &[u8], off: usize) -> CoreResult<u16> {
    b.get(off..off + 2)
        .and_then(|s| s.try_into().ok())
        .map(u16::from_le_bytes)
        .ok_or_else(|| CoreError::Zip("Truncated ZIP archive.".to_string()))
}

fn read_u32_le(b: &[u8], off: usize) -> CoreResult<u32> {
    b.get(off..off + 4)
        .and_then(|s| s.try_into().ok())
        .map(u32::from_le_bytes)
        .ok_or_else(|| CoreError::Zip("Truncated ZIP archive.".to_string()))
}

pub fn list_zip_entries(bytes: &[u8]) -> CoreResult<Vec<ZipEntryInfo>> {
    if bytes.len() < 22 {
        return Err(CoreError::Zip("Not a valid ZIP archive.".to_string()));
    }
    let min_pos = bytes.len().saturating_sub(65557);
    let mut eocd_pos = None;
    for pos in (min_pos..=bytes.len() - 22).rev() {
        if bytes[pos..pos + 4] == 0x0605_4b50u32.to_le_bytes() {
            eocd_pos = Some(pos);
            break;
        }
    }
    let eocd = eocd_pos.ok_or_else(|| CoreError::Zip("ZIP end-of-central-directory not found.".to_string()))?;
    let count = read_u16_le(bytes, eocd + 10)? as usize;
    let cd_offset = read_u32_le(bytes, eocd + 16)? as usize;

    let mut pos = cd_offset;
    let mut entries = Vec::with_capacity(count);
    for _ in 0..count {
        if read_u32_le(bytes, pos)? != 0x0201_4b50 {
            return Err(CoreError::Zip("Invalid ZIP central directory header.".to_string()));
        }
        let method = read_u16_le(bytes, pos + 10)?;
        let crc = read_u32_le(bytes, pos + 16)?;
        let compressed_size = read_u32_le(bytes, pos + 20)? as usize;
        let uncompressed_size = read_u32_le(bytes, pos + 24)? as usize;
        let nlen = read_u16_le(bytes, pos + 28)? as usize;
        let extra_len = read_u16_le(bytes, pos + 30)? as usize;
        let comment_len = read_u16_le(bytes, pos + 32)? as usize;
        let local_offset = read_u32_le(bytes, pos + 42)? as usize;
        let name_slice = bytes
            .get(pos + 46..pos + 46 + nlen)
            .ok_or_else(|| CoreError::Zip("Truncated ZIP entry name.".to_string()))?;
        let name = String::from_utf8_lossy(name_slice).into_owned();
        entries.push(ZipEntryInfo {
            name,
            method,
            crc,
            compressed_size,
            uncompressed_size,
            local_offset,
        });
        pos += 46 + nlen + extra_len + comment_len;
    }
    Ok(entries)
}

pub fn extract_zip_entry(bytes: &[u8], entry: &ZipEntryInfo, max_bytes: usize) -> CoreResult<Vec<u8>> {
    if entry.uncompressed_size > max_bytes {
        return Err(CoreError::Zip("ZIP entry exceeds size limit.".to_string()));
    }
    let off = entry.local_offset;
    if read_u32_le(bytes, off)? != 0x0403_4b50 {
        return Err(CoreError::Zip("Invalid ZIP local file header.".to_string()));
    }
    let nlen = read_u16_le(bytes, off + 26)? as usize;
    let extra_len = read_u16_le(bytes, off + 28)? as usize;
    let data_start = off + 30 + nlen + extra_len;
    let comp = bytes
        .get(data_start..data_start + entry.compressed_size)
        .ok_or_else(|| CoreError::Zip("Truncated ZIP entry data.".to_string()))?;

    let plain = match entry.method {
        0 => comp.to_vec(),
        8 => {
            let mut decoder = DeflateDecoder::new(comp);
            let mut out = Vec::new();
            let mut buf = [0u8; 8192];
            loop {
                let n = decoder
                    .read(&mut buf)
                    .map_err(|_| CoreError::Zip("Failed to deflate ZIP entry.".to_string()))?;
                if n == 0 {
                    break;
                }
                if out.len() + n > max_bytes {
                    return Err(CoreError::Zip("ZIP entry exceeds size limit.".to_string()));
                }
                out.extend_from_slice(&buf[..n]);
            }
            out
        }
        _ => return Err(CoreError::Zip("Unsupported ZIP compression method.".to_string())),
    };

    if crc32fast::hash(&plain) != entry.crc {
        return Err(CoreError::Zip("ZIP entry CRC mismatch.".to_string()));
    }
    Ok(plain)
}

pub struct BackupFileOutput {
    pub bytes: Vec<u8>,
    pub zip: bool,
    pub images: usize,
    pub missing: usize,
}

pub fn create_backup_file<F>(workspace: &Workspace, now_ms: i64, load_image: F) -> CoreResult<BackupFileOutput>
where
    F: FnMut(&str) -> Option<Vec<u8>>,
{
    create_backup_file_with_shared(workspace, &[], now_ms, load_image)
}

/// A backup file that keeps `shared` beside the workspace, with the pictures of both.
pub fn create_backup_file_with_shared<F>(workspace: &Workspace, shared: &[Value], now_ms: i64, mut load_image: F) -> CoreResult<BackupFileOutput>
where
    F: FnMut(&str) -> Option<Vec<u8>>,
{
    let json = serialize_backup_with_shared(workspace, shared)?;
    let refs = backup_images(workspace, shared);
    if refs.is_empty() {
        return Ok(BackupFileOutput {
            bytes: json.into_bytes(),
            zip: false,
            images: 0,
            missing: 0,
        });
    }
    let mut owned_entries: Vec<(String, Vec<u8>)> = vec![("noticas-backup.json".to_string(), json.into_bytes())];
    let mut ids: Vec<&String> = refs.keys().collect();
    ids.sort();
    let mut images = 0usize;
    let mut missing = 0usize;
    for id in ids {
        let img_ref = &refs[id];
        let data = if is_starter_image(img_ref) {
            Some(STARTER_IMAGE_BYTES.to_vec())
        } else {
            load_image(id)
        };
        if let Some(bytes) = data {
            owned_entries.push((format!("images/{id}.jpg"), bytes));
            images += 1;
        } else {
            missing += 1;
        }
    }
    let slices: Vec<(&str, &[u8])> = owned_entries
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_slice()))
        .collect();
    let zip_bytes = zip_files(&slices, now_ms)?;
    Ok(BackupFileOutput {
        bytes: zip_bytes,
        zip: true,
        images,
        missing,
    })
}

pub struct RestoredBackupFile {
    pub workspace: Workspace,
    /// The shared lists the backup keeps beside the workspace (`read_shared_backup_lists`).
    pub shared: Vec<Value>,
    pub pictures: HashMap<String, Vec<u8>>,
}

pub fn read_backup_file(bytes: &[u8]) -> CoreResult<RestoredBackupFile> {
    if !is_zip(bytes) {
        let text = String::from_utf8(bytes.to_vec())
            .map_err(|_| CoreError::InvalidInput("Choose a backup exported from Noticas.".to_string()))?;
        let (workspace, shared) = parse_backup_with_shared(&text)?;
        return Ok(RestoredBackupFile {
            workspace,
            shared,
            pictures: HashMap::new(),
        });
    }
    let entries = list_zip_entries(bytes)?;
    let json_entry = entries
        .iter()
        .filter(|e| e.name == "noticas-backup.json" || e.name.ends_with("/noticas-backup.json"))
        .min_by_key(|e| e.name.len())
        .ok_or_else(|| CoreError::InvalidInput("Choose a backup exported from Noticas.".to_string()))?;
    let json_bytes = extract_zip_entry(bytes, json_entry, MAX_BACKUP_JSON_INFLATE)?;
    let json_text = String::from_utf8(json_bytes)
        .map_err(|_| CoreError::InvalidInput("The backup file could not be read.".to_string()))?;
    let (workspace, shared) = parse_backup_with_shared(&json_text)?;
    let folder = &json_entry.name[..json_entry.name.len() - "noticas-backup.json".len()];
    let refs = backup_images(&workspace, &shared);
    let mut pictures = HashMap::new();
    for entry in &entries {
        if !entry.name.starts_with(folder) {
            continue;
        }
        let rel = &entry.name[folder.len()..];
        let img_part = if let Some(s) = rel.strip_prefix("images/") {
            Some(s)
        } else {
            rel.rsplit_once("/images/").map(|(_, s)| s)
        };
        let Some(fname) = img_part else { continue };
        let Some(id) = fname.strip_suffix(".jpg") else {
            continue;
        };
        if !is_uuid_lower(id) || !refs.contains_key(id) {
            continue;
        }
        if entry.uncompressed_size == 0 || entry.uncompressed_size > MAX_IMAGE_BYTES {
            continue;
        }
        if let Ok(data) = extract_zip_entry(bytes, entry, MAX_IMAGE_BYTES) {
            if !data.is_empty() && data.len() <= MAX_IMAGE_BYTES {
                pictures.insert(id.to_string(), data);
            }
        }
    }
    Ok(RestoredBackupFile {
        workspace,
        shared,
        pictures,
    })
}

fn sanitize_md_filename(name: &str, fallback: &str) -> String {
    let mut clean = String::new();
    let mut in_space = false;
    for c in name.chars() {
        let bad = (c as u32) < 0x20 || c == '\x7f' || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|');
        if bad || c.is_whitespace() {
            if !in_space && !clean.is_empty() {
                clean.push(' ');
                in_space = true;
            }
        } else {
            clean.push(c);
            in_space = false;
        }
    }
    let trimmed = clean.trim_matches(|c: char| c == '.' || c.is_whitespace());
    let cut = crate::model::truncate_utf16(trimmed, 80);
    let final_name = cut.trim_matches(|c: char| c == '.' || c.is_whitespace());
    if final_name.is_empty() {
        return fallback.to_string();
    }
    let lower = final_name.to_ascii_lowercase();
    if matches!(lower.as_str(), "con" | "prn" | "aux" | "nul")
        || ((lower.starts_with("com") || lower.starts_with("lpt"))
            && lower.len() == 4
            && lower.as_bytes()[3].is_ascii_digit())
    {
        return format!("{final_name} (1)");
    }
    final_name.to_string()
}

fn md_inline(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '\r' | '\n' => out.push(' '),
            '\\' | '`' | '*' | '_' | '[' | ']' | '<' | '>' => {
                out.push('\\');
                out.push(c);
            }
            _ => out.push(c),
        }
    }
    out
}

pub fn export_markdown_zip<F>(workspace: &Workspace, now_ms: i64, mut load_image: F) -> CoreResult<Vec<u8>>
where
    F: FnMut(&str) -> Option<Vec<u8>>,
{
    let mut files: Vec<(String, Vec<u8>)> = Vec::new();
    let mut used_cats: HashSet<String> = HashSet::from(["images".to_string()]);
    let mut used_images: HashMap<String, Vec<u8>> = HashMap::new();

    for cat in &workspace.categories {
        let base_cat = sanitize_md_filename(&cat.name, "Category");
        let cat_dir = unique_name(&mut used_cats, &base_cat);
        let mut used_lists: HashSet<String> = HashSet::new();

        for list in &cat.lists {
            if list.unavailable.is_some() {
                continue;
            }
            // A list's tasks are one file and its notes a folder of the same name, which no other list's file or
            // folder may take (markdown-export.js).
            let base_list = sanitize_md_filename(&list.name, "List");
            let notes: Vec<&crate::model::Item> = list.tasks.iter().filter(|t| is_note(t)).collect();
            let tasks: Vec<crate::model::Item> = list.tasks.iter().filter(|t| !is_note(t)).cloned().collect();
            let base = unique_name_with(&mut used_lists, &base_list, &[".md", ""]);
            if !tasks.is_empty() || notes.is_empty() {
                let mut md = format!("# {}\n\n", md_inline(&list.name));
                let grouped = group_tasks(&tasks);
                for item in grouped.active.into_iter().chain(grouped.completed.into_iter()) {
                    let indent = if grouped.parents.contains_key(&item.id) {
                        "  "
                    } else {
                        ""
                    };
                    let mark = if item.done { "x" } else { " " };
                    md.push_str(&format!("{indent}- [{mark}] {}\n", md_inline(&item.title)));
                    if !item.details.is_empty() {
                        for line in item.details.lines() {
                            let converted = if let Some(rest) = line.strip_prefix("• ") {
                                format!("- {rest}")
                            } else {
                                line.to_string()
                            };
                            md.push_str(&format!("{indent}  {converted}\n"));
                        }
                    }
                    if let Some(ref rem) = item.reminder {
                        if let Some(ref t) = rem.time {
                            md.push_str(&format!("{indent}  Reminder: {} {t}\n", rem.date));
                        } else {
                            md.push_str(&format!("{indent}  Reminder: {}\n", rem.date));
                        }
                    }
                    if let Some(ref imgs) = item.images {
                        for img in imgs {
                            if !used_images.contains_key(&img.id) {
                                let data = if is_starter_image(img) {
                                    Some(STARTER_IMAGE_BYTES.to_vec())
                                } else {
                                    load_image(&img.id)
                                };
                                if let Some(b) = data {
                                    used_images.insert(img.id.clone(), b);
                                }
                            }
                            if used_images.contains_key(&img.id) {
                                md.push_str(&format!("{indent}  ![](../images/{}.jpg)\n", img.id));
                            }
                        }
                    }
                }
                files.push((format!("{cat_dir}/{base}.md"), md.into_bytes()));
            }
            if !notes.is_empty() {
                let mut used_notes: HashSet<String> = HashSet::new();
                for note in &notes {
                    let base_note = sanitize_md_filename(&crate::model::item_name(note), "Note");
                    let note_name = unique_name(&mut used_notes, &base_note);
                    let mut md = String::new();
                    if !note.title.is_empty() {
                        md.push_str(&format!("# {}\n\n", md_inline(&note.title)));
                    }
                    if !note.details.is_empty() {
                        md.push_str(&note.details);
                        md.push('\n');
                    }
                    if let Some(ref imgs) = note.images {
                        for img in imgs {
                            if !used_images.contains_key(&img.id) {
                                let data = if is_starter_image(img) {
                                    Some(STARTER_IMAGE_BYTES.to_vec())
                                } else {
                                    load_image(&img.id)
                                };
                                if let Some(b) = data {
                                    used_images.insert(img.id.clone(), b);
                                }
                            }
                            if used_images.contains_key(&img.id) {
                                md.push_str(&format!("\n![](../../images/{}.jpg)\n", img.id));
                            }
                        }
                    }
                    files.push((format!("{cat_dir}/{base}/{note_name}.md"), md.into_bytes()));
                }
            }
        }
    }

    let mut img_keys: Vec<String> = used_images.keys().cloned().collect();
    img_keys.sort();
    for id in img_keys {
        if let Some(b) = used_images.remove(&id) {
            files.push((format!("images/{id}.jpg"), b));
        }
    }
    let slices: Vec<(&str, &[u8])> = files.iter().map(|(k, v)| (k.as_str(), v.as_slice())).collect();
    zip_files(&slices, now_ms)
}

/// A name free with each of `extensions`, taking it with all of them (markdown-export.js namer).
fn unique_name_with(used: &mut HashSet<String>, base: &str, extensions: &[&str]) -> String {
    let mut n = 1usize;
    loop {
        let candidate = if n == 1 { base.to_string() } else { format!("{base} {n}") };
        let taken: Vec<String> = extensions.iter().map(|e| format!("{candidate}{e}").to_lowercase()).collect();
        if taken.iter().all(|t| !used.contains(t)) {
            used.extend(taken);
            return candidate;
        }
        n += 1;
    }
}

fn unique_name(used: &mut HashSet<String>, base: &str) -> String {
    if used.insert(base.to_lowercase()) {
        return base.to_string();
    }
    let mut n = 2usize;
    loop {
        let candidate = format!("{base} {n}");
        if used.insert(candidate.to_lowercase()) {
            return candidate;
        }
        n += 1;
    }
}

#[cfg(test)]
mod backup_len_tests {
    use super::*;
    use crate::model::{initial_state, transition};
    use serde_json::json;

    #[test]
    fn serialized_backup_len_matches_serialize_backup_exactly() {
        let mut ws = initial_state(Some("me"));
        assert_eq!(serialized_backup_len(&ws).unwrap(), serialize_backup(&ws).unwrap().len());

        // Exercise task, list, and category trash entries as well
        let task_id = ws.categories[0].lists[0].tasks[0].id.clone();
        ws = transition(&ws, &json!({ "type": "task.delete", "id": task_id }), 100).unwrap();
        assert_eq!(serialized_backup_len(&ws).unwrap(), serialize_backup(&ws).unwrap().len());

        let list_id = ws.categories[0].lists[1].id.clone();
        ws = transition(&ws, &json!({ "type": "list.delete", "id": list_id }), 200).unwrap();
        assert_eq!(serialized_backup_len(&ws).unwrap(), serialize_backup(&ws).unwrap().len());

        let cat_id = ws.categories[2].id.clone();
        ws = transition(&ws, &json!({ "type": "category.delete", "id": cat_id }), 300).unwrap();
        assert_eq!(serialized_backup_len(&ws).unwrap(), serialize_backup(&ws).unwrap().len());
    }
}

// The shared lists in a backup, as `packages/core/src/backup-shared.js` keeps them: beside the person's own
// workspace, the shared lists the device could read, each with its name, kind, category and items. A restore never
// changes a shared list: each comes back as a list of the person's own named "… (from backup)", with new IDs,
// unless the shared list is on the board holding the same items.
pub const FROM_BACKUP: &str = " (from backup)";
const MAX_SHARED_IN_BACKUP: usize = 1000;

fn without_stamps(tasks: &[crate::model::Item]) -> Vec<crate::model::Item> {
    tasks
        .iter()
        .map(|t| {
            let mut t = t.clone();
            t.at = None;
            t
        })
        .collect()
}

/// The shared lists of a board, as a backup keeps them. A list that hasn't loaded has nothing to keep.
pub fn shared_lists_for_backup(board: &Workspace) -> Vec<Value> {
    let mut out = Vec::new();
    for cat in &board.categories {
        for list in &cat.lists {
            if !is_shared_list(list) || list.unavailable.is_some() {
                continue;
            }
            let mut entry = Map::new();
            entry.insert("sharedId".to_string(), Value::String(list.shared_id.clone().unwrap_or_default()));
            entry.insert("name".to_string(), Value::String(list.name.clone()));
            entry.insert("category".to_string(), Value::String(cat.name.clone()));
            entry.insert("tasks".to_string(), serde_json::to_value(without_stamps(&list.tasks)).unwrap_or(Value::Array(Vec::new())));
            out.push(Value::Object(entry));
        }
    }
    out
}

/// A backup's `shared` value as this Noticas can use it: the entries that pass the rules every list follows.
pub fn read_shared_backup_lists(value: Option<&Value>) -> Vec<Value> {
    let Some(arr) = value.and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in arr.iter().take(MAX_SHARED_IN_BACKUP) {
        let Some(obj) = entry.as_object() else { continue };
        let Some(name) = obj.get("name").and_then(|v| v.as_str()) else { continue };
        let Some(mut tasks) = obj.get("tasks").and_then(|v| serde_json::from_value::<Vec<crate::model::Item>>(v.clone()).ok()) else {
            continue;
        };
        // TEMPORARY: a backup made when lists were for tasks or for notes (convert_workspace_notes_lists).
        if obj.get("kind").and_then(|v| v.as_str()) == Some("notes") {
            for item in &mut tasks {
                crate::model::mark_note(item);
            }
        }
        let name = if name.trim().is_empty() { "List" } else { name };
        let list = List {
            id: crate::seeded::random_uuid(),
            name: crate::model::truncate_utf16(name, crate::model::LIST_NAME_LIMIT),
            sort_order: None,
            tasks: without_stamps(&tasks),
            shared_id: None,
            shared: None,
            reminders: None,
            sharing: None,
            unavailable: None,
            ..Default::default()
        };
        if !crate::model::validate_list(&list, &mut HashSet::new()) {
            continue;
        }
        let mut clean = Map::new();
        if let Some(sid) = obj.get("sharedId").and_then(|v| v.as_str()) {
            clean.insert("sharedId".to_string(), Value::String(sid.to_string()));
        }
        clean.insert("name".to_string(), Value::String(name.to_string()));
        clean.insert(
            "category".to_string(),
            Value::String(obj.get("category").and_then(|v| v.as_str()).unwrap_or("").to_string()),
        );
        clean.insert("tasks".to_string(), serde_json::to_value(&list.tasks).unwrap_or(Value::Array(Vec::new())));
        out.push(Value::Object(clean));
    }
    out
}

/// The images a backup refers to: the workspace's and those of the shared lists it keeps.
pub fn backup_images(workspace: &Workspace, shared: &[Value]) -> HashMap<String, crate::seeded::ImageRef> {
    let mut refs = workspace_images(workspace);
    for entry in shared {
        let tasks = entry.get("tasks").and_then(|v| serde_json::from_value::<Vec<crate::model::Item>>(v.clone()).ok()).unwrap_or_default();
        for task in tasks {
            for img in task.images.unwrap_or_default() {
                refs.insert(img.id.clone(), img);
            }
        }
    }
    refs
}

fn from_backup_name(name: &str) -> String {
    let mut base: Vec<char> = name.trim().chars().collect();
    let suffix = crate::model::utf16_len(FROM_BACKUP);
    while !base.is_empty() && crate::model::utf16_len(&base.iter().collect::<String>()) + suffix > crate::model::LIST_NAME_LIMIT {
        base.pop();
    }
    let base: String = base.into_iter().collect::<String>().trim_end().to_string();
    format!("{}{FROM_BACKUP}", if base.is_empty() { "List" } else { &base })
}

fn own_copy(entry: &Value) -> Option<List> {
    let tasks: Vec<crate::model::Item> = serde_json::from_value(entry.get("tasks")?.clone()).ok()?;
    let ids: HashMap<String, String> = tasks.iter().map(|t| (t.id.clone(), crate::seeded::random_uuid())).collect();
    let tasks = tasks
        .into_iter()
        .map(|mut t| {
            t.id = ids[&t.id].clone();
            t.parent_id = t.parent_id.and_then(|p| ids.get(&p).cloned());
            if let Some(r) = t.reminder.as_mut() {
                if let Some(next) = r.next.as_ref().and_then(|n| ids.get(n)) {
                    r.next = Some(next.clone());
                }
            }
            t
        })
        .collect();
    Some(List {
        id: crate::seeded::random_uuid(),
        name: from_backup_name(entry.get("name")?.as_str()?),
        sort_order: None,
        tasks,
        shared_id: None,
        shared: None,
        reminders: None,
        sharing: None,
        unavailable: None,
        ..Default::default()
    })
}

fn fits(workspace: &Workspace) -> bool {
    crate::model::validate_state(workspace) && crate::model::assert_workspace_limits(workspace).is_ok()
}

/// The restored workspace with the backup's shared lists added as lists of the person's own: each in the person's
/// category of the same name, else a new category of that name, else the first category with room. `board` is the
/// board as it stands, whose shared lists say what needs no copy. Returns the workspace, how many lists were added
/// and how many didn't fit.
pub fn with_backup_shared_lists(workspace: Workspace, shared: &[Value], board: &Workspace) -> (Workspace, usize, usize) {
    let mut live: HashMap<String, Value> = HashMap::new();
    for cat in &board.categories {
        for list in &cat.lists {
            if let (true, None, Some(sid)) = (is_shared_list(list), &list.unavailable, &list.shared_id) {
                live.insert(sid.clone(), serde_json::to_value(without_stamps(&list.tasks)).unwrap_or(Value::Null));
            }
        }
    }
    let mut next = workspace;
    let (mut added, mut skipped) = (0, 0);
    for entry in shared {
        let sid = entry.get("sharedId").and_then(|v| v.as_str());
        if let (Some(sid), Some(tasks)) = (sid, entry.get("tasks")) {
            if live.get(sid) == Some(tasks) {
                continue;
            }
        }
        let Some(list) = own_copy(entry) else {
            skipped += 1;
            continue;
        };
        let name = entry.get("category").and_then(|v| v.as_str()).unwrap_or("");
        let name = crate::model::truncate_utf16(name.trim(), crate::model::CATEGORY_NAME_LIMIT).trim().to_string();
        let own: Vec<usize> = (0..next.categories.len()).filter(|&i| !is_shared_category(&next.categories[i])).collect();
        let named = own.iter().copied().find(|&i| next.categories[i].name == name);
        let mut tries: Vec<Workspace> = Vec::new();
        let into = |ws: &Workspace, i: usize| {
            let mut ws = ws.clone();
            ws.categories[i].lists.push(list.clone());
            ws
        };
        if let Some(i) = named {
            tries.push(into(&next, i));
        } else if !name.is_empty() {
            let mut ws = next.clone();
            ws.categories.push(Category {
                id: crate::seeded::random_uuid(),
                name: name.clone(),
                icon: None,
                lists: vec![list.clone()],
                shared_category_id: None,
                shared_category: None,
                sharing: None,
                ..Default::default()
            });
            tries.push(ws);
        }
        for &i in &own {
            if Some(i) != named {
                tries.push(into(&next, i));
            }
        }
        match tries.into_iter().find(fits) {
            Some(ws) => {
                next = ws;
                added += 1;
            }
            None => skipped += 1,
        }
    }
    stamp_version(&mut next);
    (next, added, skipped)
}
