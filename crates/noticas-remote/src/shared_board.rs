use crate::wire::SharedPin;
use noticas_core::model::{
    is_shared_category, is_shared_list, Category, Item, List, TrashEntry, Workspace,
};
use noticas_core::seeded::{is_starter_image, random_uuid, ImageRef};
use noticas_core::shared_crypto::category_list_id;
use serde_json::{Map, Value};
use std::collections::{BTreeSet, HashMap, HashSet};

pub const MAX_LISTS_PER_CATEGORY: usize = 30;
pub const MAX_CATEGORIES: usize = 25;

pub type LocalCategorySnapshot = (String, Option<String>, Vec<String>, Vec<List>);

#[derive(Debug, Clone, Default)]
pub struct LocalSharedSnapshot {
    pub lists: HashMap<String, (List, Vec<TrashEntry>)>,
    pub categories: HashMap<String, LocalCategorySnapshot>,
}

pub fn capture_local_shared_snapshot(ws: &Workspace) -> LocalSharedSnapshot {
    let mut lists = HashMap::new();
    for cat in &ws.categories {
        for list in &cat.lists {
            if let Some(ref sid) = list.shared_id {
                let trash: Vec<TrashEntry> = ws
                    .trash
                    .iter()
                    .filter(|e| e.shared.as_deref() == Some(sid.as_str()))
                    .map(|e| {
                        let mut e = e.clone();
                        e.category_id = None;
                        e.list_id = None;
                        e.shared = None;
                        if let Some(o) = e.entity.as_object_mut() {
                            o.remove("reminder");
                        }
                        if let Some(ch) = e.children.as_mut() {
                            for c in ch {
                                c.reminder = None;
                            }
                        }
                        e
                    })
                    .collect();
                lists.insert(sid.clone(), (list.clone(), trash));
            }
        }
    }
    let mut categories = HashMap::new();
    for cat in &ws.categories {
        if let Some(ref sc_id) = cat.shared_category_id {
            let order: Vec<String> = cat
                .lists
                .iter()
                .filter_map(|l| l.shared_id.clone())
                .collect();
            let new_own: Vec<List> = cat
                .lists
                .iter()
                .filter(|l| !is_shared_list(l))
                .cloned()
                .collect();
            categories.insert(
                sc_id.clone(),
                (cat.name.clone(), cat.icon.clone(), order, new_own),
            );
        }
    }
    LocalSharedSnapshot { lists, categories }
}

pub fn find_list_by_shared_id_mut<'a>(ws: &'a mut Workspace, sid: &str) -> Option<&'a mut List> {
    for cat in &mut ws.categories {
        for list in &mut cat.lists {
            if list.shared_id.as_deref() == Some(sid) {
                return Some(list);
            }
        }
    }
    None
}

pub fn find_list_by_shared_id<'a>(ws: &'a Workspace, sid: &str) -> Option<&'a List> {
    for cat in &ws.categories {
        for list in &cat.lists {
            if list.shared_id.as_deref() == Some(sid) {
                return Some(list);
            }
        }
    }
    None
}

pub fn find_cat_by_shared_id_mut<'a>(
    ws: &'a mut Workspace,
    sc_id: &str,
) -> Option<&'a mut Category> {
    ws.categories
        .iter_mut()
        .find(|c| c.shared_category_id.as_deref() == Some(sc_id))
}

pub fn find_cat_by_shared_id<'a>(ws: &'a Workspace, sc_id: &str) -> Option<&'a Category> {
    ws.categories
        .iter()
        .find(|c| c.shared_category_id.as_deref() == Some(sc_id))
}

pub fn list_pin(list: &List) -> Option<SharedPin> {
    list.shared.as_ref().and_then(SharedPin::from_value)
}

pub fn cat_pin(cat: &Category) -> Option<SharedPin> {
    cat.shared_category.as_ref().and_then(SharedPin::from_value)
}

/// Projects decrypted shared-list `content` onto its workspace pointer `list`, preserving
/// active personal reminders stored on the pointer and clearing `unavailable`.
pub fn apply_shared_list_to_pointer(list: &mut List, content: &Value) {
    if let Some(n) = content.get("name").and_then(|v| v.as_str()) {
        list.name = n.to_string();
    }
    // TEMPORARY, with convert_workspace_notes_lists: a pointer saved before lists held both kept the list's kind.
    list.extra.remove("kind");
    if let Some(tv) = content.get("tasks") {
        if let Ok(mut tasks) = serde_json::from_value::<Vec<Item>>(tv.clone()) {
            if let Some(ref mut rems) = list.reminders {
                let active_task_ids: HashSet<&str> = tasks
                    .iter()
                    .filter(|t| !t.done)
                    .map(|t| t.id.as_str())
                    .collect();
                rems.retain(|id, _| active_task_ids.contains(id.as_str()));
                for t in &mut tasks {
                    if let Some(rv) = rems.get(&t.id) {
                        if let Ok(r) = serde_json::from_value(rv.clone()) {
                            t.reminder = Some(r);
                        }
                    }
                }
                if rems.is_empty() {
                    list.reminders = None;
                }
            }
            list.tasks = tasks;
        }
    }
    list.unavailable = None;
}

/// Extracts a shared list's `trash` array tagged with `category_id`, `list_id`, and `shared`
/// for display in the board's Recently Deleted view.
pub fn shared_trash_entries(
    content: &Value,
    cat_id: &str,
    list_id: &str,
    sid: &str,
) -> Vec<TrashEntry> {
    content
        .get("trash")
        .and_then(|t| serde_json::from_value::<Vec<TrashEntry>>(t.clone()).ok())
        .unwrap_or_default()
        .into_iter()
        .map(|mut e| {
            e.category_id = Some(cat_id.to_string());
            e.list_id = Some(list_id.to_string());
            e.shared = Some(sid.to_string());
            e
        })
        .collect()
}

/// Replaces trash entries on `board` for all shared list IDs in `shown_trash`, sorting by `deleted`
/// timestamp. Returns `true` if `board.trash` changed.
pub fn replace_shared_trash_on_board(
    board: &mut Workspace,
    shown_trash: &[(String, Vec<TrashEntry>)],
) -> bool {
    if shown_trash.is_empty() {
        return false;
    }
    let shown: HashSet<&str> = shown_trash.iter().map(|(sid, _)| sid.as_str()).collect();
    let mut trash: Vec<TrashEntry> = board
        .trash
        .iter()
        .filter(|e| e.shared.as_deref().is_none_or(|sid| !shown.contains(sid)))
        .cloned()
        .collect();
    for (_, entries) in shown_trash {
        trash.extend(entries.iter().cloned());
    }
    trash.sort_by_key(|e| e.deleted.unwrap_or(0));
    if trash != board.trash {
        board.trash = trash;
        true
    } else {
        false
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AsidePlacement {
    pub category_name: String,
    pub list_name: String,
    /// `Some(home_category_name)` when placed into a personal category with room, or `None` when placed in `trash`.
    pub home_category_name: Option<String>,
}

impl AsidePlacement {
    pub fn notice_message(&self) -> String {
        category_list_aside_message(
            &self.category_name,
            &self.list_name,
            self.home_category_name.as_deref(),
        )
    }
}

pub fn category_list_aside_message(
    category_name: &str,
    list_name: &str,
    home_name: Option<&str>,
) -> String {
    let where_to = match home_name {
        Some(name) => format!("It is in “{name}” now."),
        None => {
            "It is in Recently deleted, where you can restore it once the category has room."
                .to_string()
        }
    };
    format!(
        "“{category_name}” already holds {MAX_LISTS_PER_CATEGORY} lists, so “{list_name}” wasn’t shared. {where_to}"
    )
}

/// Relocates unpromoted lists that exceeded a shared category's 30-list cap into the first personal
/// category with room, or into `board.trash` when all personal categories are full.
pub fn place_aside_category_lists(
    board: &mut Workspace,
    cat_idx: usize,
    lists: Vec<List>,
    now: i64,
) -> Vec<AsidePlacement> {
    if lists.is_empty() {
        return Vec::new();
    }
    let Some(shared_cat) = board.categories.get(cat_idx) else {
        return Vec::new();
    };
    let sc_cat_id = shared_cat.id.clone();
    let cat_display_name = shared_cat.name.clone();
    let shared_len = shared_cat.lists.len();
    let mut placements = Vec::with_capacity(lists.len());
    for list in lists {
        let list_name = list.name.clone();
        let home_idx = board
            .categories
            .iter()
            .position(|c| !is_shared_category(c) && c.lists.len() < MAX_LISTS_PER_CATEGORY);
        let home_category_name = if let Some(hi) = home_idx {
            let name = board.categories[hi].name.clone();
            board.categories[hi].lists.push(list);
            Some(name)
        } else {
            let entity = serde_json::to_value(&list).unwrap_or(Value::Null);
            board.trash.push(TrashEntry {
                kind: "list".to_string(),
                entity,
                index: shared_len,
                category_id: Some(sc_cat_id.clone()),
                list_id: None,
                deleted: Some(now),
                children: None,
                shared: None,
                replaced: None,
                ..Default::default()
            });
            None
        };
        placements.push(AsidePlacement {
            category_name: cat_display_name.clone(),
            list_name,
            home_category_name,
        });
    }
    placements
}

pub fn own_reminders_map(tasks: &[Item]) -> Option<Map<String, Value>> {
    let mut map = Map::new();
    for t in tasks {
        if t.done {
            continue;
        }
        if let Some(value) = noticas_core::model::pointer_reminder(t) {
            map.insert(t.id.clone(), value);
        }
    }
    if map.is_empty() {
        None
    } else {
        Some(map)
    }
}

pub fn strip_at_and_apply_reminders(
    tasks: &[Item],
    reminders: Option<&Map<String, Value>>,
    taken_ids: &HashSet<String>,
) -> Vec<Item> {
    let needs_rename = tasks.iter().any(|t| taken_ids.contains(&t.id));
    let id_map: HashMap<String, String> = tasks
        .iter()
        .map(|t| {
            let nid = if needs_rename {
                random_uuid()
            } else {
                t.id.clone()
            };
            (t.id.clone(), nid)
        })
        .collect();
    tasks
        .iter()
        .map(|t| {
            let mut copy = t.clone();
            copy.at = None;
            copy.id = id_map.get(&t.id).cloned().unwrap_or_else(|| t.id.clone());
            copy.parent_id = t
                .parent_id
                .as_ref()
                .and_then(|pid| id_map.get(pid).cloned());
            if !copy.done {
                if let Some(rems) = reminders {
                    if let Some(rv) = rems.get(&t.id) {
                        if let Ok(r) = serde_json::from_value(rv.clone()) {
                            copy.reminder = Some(r);
                        }
                    }
                }
            }
            copy
        })
        .collect()
}

pub fn collect_workspace_ids_except(
    ws: &Workspace,
    except_list_id: &str,
    except_shared_id: &str,
) -> HashSet<String> {
    let mut taken = HashSet::new();
    for cat in &ws.categories {
        taken.insert(cat.id.clone());
        for list in &cat.lists {
            if list.id != except_list_id {
                taken.insert(list.id.clone());
                for t in &list.tasks {
                    taken.insert(t.id.clone());
                }
            }
        }
    }
    for entry in &ws.trash {
        if entry.shared.as_deref() == Some(except_shared_id) {
            continue;
        }
        if let Some(id) = entry.entity.get("id").and_then(|v| v.as_str()) {
            taken.insert(id.to_string());
        }
        if let Some(ref ch) = entry.children {
            for c in ch {
                taken.insert(c.id.clone());
            }
        }
    }
    taken
}

/// Trust-On-First-Use (TOFU) check verifying `pub_key` matches any non-pending member entry
/// already pinned in `ws` for `user_id` or `email`.
pub fn check_tofu_public_key(
    ws: &Workspace,
    user_id: &str,
    email: &str,
    pub_key: &str,
) -> Result<(), String> {
    for cat in &ws.categories {
        if let Some(members) = cat_pin(cat).and_then(|p| p.members) {
            for m in members {
                if m.get("pending").is_some_and(|v| !v.is_null()) {
                    continue;
                }
                let same_id = m.get("id").and_then(|v| v.as_str()) == Some(user_id);
                let same_em = m.get("email").and_then(|v| v.as_str()) == Some(email);
                if (same_id || same_em)
                    && m.get("publicKey").and_then(|v| v.as_str()) != Some(pub_key)
                {
                    return Err(
                        "That person's encryption key changed. Verify with them before sharing."
                            .to_string(),
                    );
                }
            }
        }
        for list in &cat.lists {
            if let Some(members) = list_pin(list).and_then(|p| p.members) {
                for m in members {
                    if m.get("pending").is_some_and(|v| !v.is_null()) {
                        continue;
                    }
                    let same_id = m.get("id").and_then(|v| v.as_str()) == Some(user_id);
                    let same_em = m.get("email").and_then(|v| v.as_str()) == Some(email);
                    if (same_id || same_em)
                        && m.get("publicKey").and_then(|v| v.as_str()) != Some(pub_key)
                    {
                        return Err(
                            "That person's encryption key changed. Verify with them before sharing."
                                .to_string(),
                        );
                    }
                }
            }
        }
    }
    Ok(())
}

/// Looks up an already-pinned owner signing public key for `owner_id` on `ws` (TOFU verification for incoming offers).
pub fn known_owner_signing_key(ws: &Workspace, owner_id: &str) -> Option<String> {
    for cat in &ws.categories {
        if let Some(pin) = cat_pin(cat) {
            if pin.owner == owner_id && !pin.signing_key.is_empty() {
                return Some(pin.signing_key);
            }
        }
        for list in &cat.lists {
            if let Some(pin) = list_pin(list) {
                if pin.owner == owner_id && !pin.signing_key.is_empty() {
                    return Some(pin.signing_key);
                }
            }
        }
    }
    None
}

/// Maps every non-starter `ImageRef` on `ws` (across live lists and trash) to its `ImageRef` and
/// the set of storage folder keys (`""` for personal storage, or `<shared_id>` for a shared list).
pub fn board_image_placements(ws: &Workspace) -> HashMap<String, (ImageRef, BTreeSet<String>)> {
    let mut map: HashMap<String, (ImageRef, BTreeSet<String>)> = HashMap::new();
    let mut add = |items: &[Item], folder: &str| {
        for item in items {
            for img in item.images.iter().flatten() {
                if is_starter_image(img) {
                    continue;
                }
                map.entry(img.id.clone())
                    .or_insert_with(|| (img.clone(), BTreeSet::new()))
                    .1
                    .insert(folder.to_string());
            }
        }
    };
    for cat in &ws.categories {
        for list in &cat.lists {
            add(&list.tasks, list.shared_id.as_deref().unwrap_or(""));
        }
    }
    for entry in &ws.trash {
        if entry.kind == "task" {
            let folder = entry.shared.as_deref().unwrap_or("");
            if let Ok(item) = serde_json::from_value::<Item>(entry.entity.clone()) {
                add(&[item], folder);
            }
            if let Some(ref children) = entry.children {
                add(children, folder);
            }
        } else if let Ok(list) = serde_json::from_value::<List>(entry.entity.clone()) {
            add(&list.tasks, "");
        } else if let Some(lists) = entry.entity.get("lists").and_then(|v| v.as_array()) {
            for l in lists {
                if let Ok(list) = serde_json::from_value::<List>(l.clone()) {
                    add(&list.tasks, "");
                }
            }
        }
    }
    map
}

/// Picks the shared list ID for promoting a personal list into a shared category, avoiding
/// collisions with soft-deleted entries in `clean["deleted"]` or soft-deleted server rows.
pub fn pick_promoted_category_list_id(
    sc_id: &str,
    own_list_id: &str,
    clean: &Value,
    cat_rows: &HashMap<String, bool>,
) -> Option<String> {
    let in_arr = |field: &str, id: &str| {
        clean
            .get(field)
            .and_then(|v| v.as_array())
            .is_some_and(|arr| {
                arr.iter()
                    .any(|e| e.get("id").and_then(|v| v.as_str()) == Some(id))
            })
    };
    let candidate = category_list_id(sc_id, own_list_id);
    let on_server = cat_rows.get(&candidate).copied();
    let is_deleted = in_arr("deleted", &candidate) || on_server == Some(true);
    if !is_deleted {
        if in_arr("lists", &candidate) && on_server == Some(false) {
            return None;
        }
        return Some(candidate);
    }
    loop {
        let fresh = random_uuid();
        if !in_arr("lists", &fresh) && !in_arr("deleted", &fresh) && !cat_rows.contains_key(&fresh)
        {
            return Some(fresh);
        }
    }
}

/// Detects if a shared list deleted for everyone was moved into a shared category also on `ws`.
pub fn moved_into(ws: &Workspace, name: &str, titles: &[String]) -> Option<String> {
    let same = |l: &List| {
        l.shared_id.is_some()
            && l.unavailable.is_none()
            && l.name == name
            && if titles.is_empty() {
                l.tasks.is_empty()
            } else {
                titles
                    .iter()
                    .filter(|t| l.tasks.iter().any(|i| i.title == **t))
                    .count()
                    * 2
                    >= titles.len()
            }
    };
    ws.categories
        .iter()
        .find(|c| c.shared_category_id.is_some() && c.lists.iter().any(same))
        .map(|c| c.name.clone())
}

/// Formats the user-facing notice message when a shared list leaves the board.
pub fn gone_message(
    name: &str,
    own: bool,
    reason: &str,
    taker: &str,
    kept: bool,
) -> Option<String> {
    const KEPT: &str = " A copy with the changes this device had not sent is in Recovery copies.";
    if own {
        if reason == "handed_over" {
            return Some(format!(
                "{} took over “{name}”, so it is no longer on your board.{}",
                if taker.is_empty() { "Someone" } else { taker },
                if kept { KEPT } else { "" }
            ));
        }
        return kept.then(|| format!("You no longer have access to “{name}”.{KEPT}"));
    }
    Some(match reason {
        "list_deleted" => format!("“{name}” was deleted by the person who shared it."),
        "removed" => format!("“{name}” is no longer shared with you."),
        "owner_deleted" => {
            format!("“{name}” is gone, because the person who shared it deleted their account.")
        }
        _ => format!("You no longer have access to “{name}”."),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use noticas_core::model::initial_state;
    use serde_json::json;

    #[test]
    fn tofu_and_known_owner_signing_key_verify_pinned_keys() {
        let mut ws = initial_state(Some("owner-1"));
        ws.categories[0].lists[0].shared_id = Some("sid-1".into());
        ws.categories[0].lists[0].shared = Some(json!({
            "owner": "owner-2",
            "signingKey": "sk-owner-2",
            "epoch": 1,
            "members": [
                { "id": "u-bob", "email": "bob@example.com", "publicKey": "pk-bob" },
                { "id": "invite:carol@example.com", "email": "carol@example.com", "pending": 123 }
            ]
        }));

        assert_eq!(
            known_owner_signing_key(&ws, "owner-2").as_deref(),
            Some("sk-owner-2")
        );
        assert_eq!(known_owner_signing_key(&ws, "unknown"), None);

        assert!(check_tofu_public_key(&ws, "u-bob", "bob@example.com", "pk-bob").is_ok());
        assert!(check_tofu_public_key(&ws, "u-bob", "bob@example.com", "pk-tampered").is_err());
        // Pending invite without publicKey must not block TOFU when user creates account
        assert!(check_tofu_public_key(&ws, "u-carol", "carol@example.com", "pk-carol").is_ok());
    }

    #[test]
    fn apply_shared_list_to_pointer_and_board_image_placements_work() {
        let mut ws = initial_state(Some("me"));
        let img = ImageRef {
            id: "11111111-1111-4111-8111-111111111111".into(),
            key: "k".repeat(43),
            width: 100,
            height: 80,
        };
        ws.categories[0].lists[0].shared_id = Some("sid-1".into());
        let mut rem_map = Map::new();
        rem_map.insert("t-open".into(), json!({ "date": "2032-05-01", "time": "09:00" }));
        rem_map.insert("t-gone".into(), json!({ "date": "2032-05-02" }));
        ws.categories[0].lists[0].reminders = Some(rem_map);

        let content = json!({
            "name": "Hydrated Name",
            "tasks": [
                { "id": "t-open", "title": "Active", "details": "", "done": false, "images": [img] }
            ],
            "trash": [
                { "kind": "task", "index": 0, "deleted": 500, "entity": { "id": "t-del", "title": "Deleted", "details": "", "done": false } }
            ]
        });
        apply_shared_list_to_pointer(&mut ws.categories[0].lists[0], &content);
        assert_eq!(ws.categories[0].lists[0].name, "Hydrated Name");
        assert!(ws.categories[0].lists[0].tasks[0].reminder.is_some());
        assert!(!ws.categories[0].lists[0]
            .reminders
            .as_ref()
            .unwrap()
            .contains_key("t-gone"));

        let entries = shared_trash_entries(&content, "cat-1", "list-1", "sid-1");
        assert!(replace_shared_trash_on_board(
            &mut ws,
            &[("sid-1".to_string(), entries)]
        ));
        assert!(ws.trash.iter().any(|e| e.shared.as_deref() == Some("sid-1")));

        let placements = board_image_placements(&ws);
        assert!(placements["11111111-1111-4111-8111-111111111111"]
            .1
            .contains("sid-1"));
    }
}
