use super::board::workspace_images;
use super::types::{Category, Item, List, Workspace};
use super::validation::normalize_workspace;
use super::version::stamp_version;
use crate::error::{CoreError, CoreResult};
use crate::seeded::{is_starter_image, random_uuid, starter_image, SeededWords};
use serde::Deserialize;
use std::collections::{HashMap, HashSet};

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
pub fn try_board_from_content(content: &str, owner: Option<&str>) -> CoreResult<Workspace> {
    let content: BoardContent = serde_json::from_str(content)
        .map_err(|e| CoreError::InvalidInput(format!("Invalid board content: {e}")))?;
    if content.next_id < 1 {
        return Err(CoreError::InvalidInput(
            "Board content next_id must be >= 1.".to_string(),
        ));
    }
    let mut seeded = owner
        .filter(|s| !s.is_empty())
        .map(|o| SeededWords::new(&format!("noticas.starter.v1:{o}")));
    let ids: Vec<String> = (1..content.next_id)
        .map(|_| seeded.as_mut().map_or_else(random_uuid, |words| words.next_uuid()))
        .collect();
    let id_of = |number: usize| -> CoreResult<String> {
        ids.get(number.wrapping_sub(1))
            .filter(|_| number >= 1)
            .cloned()
            .ok_or_else(|| CoreError::InvalidInput(format!("Board content ID {number} out of range.")))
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
/// owner's seeded IDs it takes. Falls back to an empty default workspace instead of panicking on malformed input.
pub fn board_from_content(content: &str, owner: Option<&str>) -> Workspace {
    try_board_from_content(content, owner).unwrap_or_default()
}

/// The workspace a new account starts with, whose content is `packages/core/src/starter.json`.
pub fn initial_state(owner: Option<&str>) -> Workspace {
    board_from_content(STARTER_CONTENT, owner)
}

/// An empty workspace with no categories or trash, used as the 3-way merge base when combining
/// a local-mode workspace into an existing account (`packages/core/src/core.js:emptyState`).
pub fn empty_state() -> Workspace {
    let mut ws = Workspace {
        version: 2,
        selected_id: None,
        categories: Vec::new(),
        haptics: true,
        trash: Vec::new(),
        ..Default::default()
    };
    stamp_version(&mut ws);
    ws
}

/// Whether two workspaces hold the same user-visible content (categories, trash, haptics),
/// ignoring transient selection and `updatedAt` timestamps.
pub fn same_workspace_contents(a: &Workspace, b: &Workspace) -> bool {
    a.categories == b.categories && a.trash == b.trash && a.haptics == b.haptics
}

/// Whether a local workspace has anything worth carrying into an account (differs from the
/// untouched `"local"` starter board). Mirrors `packages/board/src/local-mode.js:hasLocalUserContent`.
pub fn has_local_user_content(ws: &Workspace) -> bool {
    if !ws.trash.is_empty() {
        return true;
    }
    if workspace_images(ws)
        .values()
        .any(|image| !is_starter_image(image))
    {
        return true;
    }
    !same_workspace_contents(ws, &initial_state(Some("local")))
}

/// Drops untouched starter items, lists, and categories from a local workspace before combining it
/// with an existing account, so signing into an existing account never duplicates the starter board.
/// Any starter item/list/category the person edited, or any item they added, is kept (along with
/// any parent task referenced by a kept subtask). Returns `None` when nothing user-authored remains.
/// Mirrors `packages/board/src/local-mode.js:pruneUntouchedStarter`.
pub fn prune_untouched_starter(ws: &Workspace) -> Option<Workspace> {
    let starter = initial_state(Some("local"));
    let mut starter_cats: HashMap<&str, &Category> = HashMap::new();
    let mut starter_lists: HashMap<&str, &List> = HashMap::new();
    let mut starter_tasks: HashMap<&str, &Item> = HashMap::new();
    for cat in &starter.categories {
        starter_cats.insert(cat.id.as_str(), cat);
        for list in &cat.lists {
            starter_lists.insert(list.id.as_str(), list);
            for task in &list.tasks {
                starter_tasks.insert(task.id.as_str(), task);
            }
        }
    }

    let is_untouched_task = |task: &Item| -> bool {
        starter_tasks
            .get(task.id.as_str())
            .is_some_and(|base| *base == task)
    };
    let list_meta_unchanged = |list: &List| -> bool {
        starter_lists.get(list.id.as_str()).is_some_and(|base| {
            base.name == list.name
                && base.sort_order == list.sort_order
                && base.archived_at == list.archived_at
        })
    };
    let cat_meta_unchanged = |cat: &Category| -> bool {
        starter_cats.get(cat.id.as_str()).is_some_and(|base| {
            base.name == cat.name
                && base.icon == cat.icon
                && base.archived_at == cat.archived_at
        })
    };

    let mut categories: Vec<Category> = Vec::new();
    for cat in &ws.categories {
        let mut lists: Vec<List> = Vec::new();
        for list in &cat.lists {
            let mut kept_ids: HashSet<&str> = HashSet::new();
            for task in &list.tasks {
                if !is_untouched_task(task) {
                    kept_ids.insert(task.id.as_str());
                }
            }
            for task in &list.tasks {
                if let Some(ref pid) = task.parent_id {
                    if kept_ids.contains(task.id.as_str()) {
                        kept_ids.insert(pid.as_str());
                    }
                }
            }
            let tasks: Vec<Item> = list
                .tasks
                .iter()
                .filter(|task| kept_ids.contains(task.id.as_str()))
                .cloned()
                .collect();
            if !tasks.is_empty() || !list_meta_unchanged(list) {
                let mut kept_list = list.clone();
                kept_list.tasks = tasks;
                lists.push(kept_list);
            }
        }
        if !lists.is_empty() || !cat_meta_unchanged(cat) {
            let mut kept_cat = cat.clone();
            kept_cat.lists = lists;
            categories.push(kept_cat);
        }
    }

    let trash = ws.trash.clone();
    if categories.is_empty() && trash.is_empty() {
        return None;
    }

    let selected_id = ws
        .selected_id
        .as_ref()
        .filter(|sel| categories.iter().any(|c| &c.id == *sel))
        .cloned()
        .or_else(|| categories.first().map(|c| c.id.clone()));

    let mut pruned = Workspace {
        version: ws.version,
        selected_id,
        categories,
        haptics: ws.haptics,
        trash,
        extra: ws.extra.clone(),
    };
    if let Ok(normalized) = normalize_workspace(pruned.clone()) {
        pruned = normalized;
    }
    stamp_version(&mut pruned);
    Some(pruned)
}

/// How many own (non-starter) tasks or notes an account can have before the first-board welcome
/// steps aside. Mirrors `packages/board/src/welcome.js`.
pub const IMPORT_PROMPT_MAX_OWN_ITEMS: usize = 3;

/// Counts tasks and notes in `ws` that were not part of `owner`'s seeded starter board.
pub fn own_item_count(ws: &Workspace, owner: &str) -> usize {
    if owner.is_empty() {
        return 0;
    }
    let starter: std::collections::HashSet<String> = initial_state(Some(owner))
        .categories
        .into_iter()
        .flat_map(|cat| cat.lists.into_iter())
        .flat_map(|list| list.tasks.into_iter())
        .map(|task| task.id)
        .collect();
    ws.categories
        .iter()
        .flat_map(|cat| cat.lists.iter())
        .flat_map(|list| list.tasks.iter())
        .filter(|task| !starter.contains(&task.id))
        .count()
}

fn starter_item_count() -> usize {
    static COUNT: std::sync::OnceLock<usize> = std::sync::OnceLock::new();
    *COUNT.get_or_init(|| {
        initial_state(None)
            .categories
            .iter()
            .flat_map(|cat| cat.lists.iter())
            .map(|list| list.tasks.len())
            .sum()
    })
}

/// Whether `ws` looks like a new account's first board that should be offered the Google Tasks /
/// Google Keep import card (ignoring per-device dismissal, which the app checks locally).
pub fn import_prompt_eligible(ws: &Workspace, owner: &str) -> bool {
    if owner.is_empty() {
        return false;
    }
    let mut total_items = 0usize;
    for cat in &ws.categories {
        if cat.shared_category_id.is_some() {
            return false;
        }
        for list in &cat.lists {
            if list.shared_id.is_some() {
                return false;
            }
            total_items += list.tasks.len();
        }
    }
    if total_items >= starter_item_count() + IMPORT_PROMPT_MAX_OWN_ITEMS {
        return false;
    }
    own_item_count(ws, owner) < IMPORT_PROMPT_MAX_OWN_ITEMS
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn import_prompt_eligibility_excludes_starter_items_and_caps_own_items() {
        let owner = "account-1";
        let mut ws = initial_state(Some(owner));
        assert_eq!(own_item_count(&ws, owner), 0);
        assert!(import_prompt_eligible(&ws, owner));
        assert!(!import_prompt_eligible(&ws, ""));

        for i in 1..IMPORT_PROMPT_MAX_OWN_ITEMS {
            ws.categories[0].lists[0].tasks.push(Item {
                id: format!("own-{i}"),
                title: format!("Task {i}"),
                ..Default::default()
            });
            assert_eq!(own_item_count(&ws, owner), i);
            assert!(import_prompt_eligible(&ws, owner));
        }

        ws.categories[0].lists[0].tasks.push(Item {
            id: format!("own-{IMPORT_PROMPT_MAX_OWN_ITEMS}"),
            title: "Third task".to_string(),
            ..Default::default()
        });
        assert_eq!(own_item_count(&ws, owner), IMPORT_PROMPT_MAX_OWN_ITEMS);
        assert!(!import_prompt_eligible(&ws, owner));

        let mut with_shared_list = initial_state(Some(owner));
        with_shared_list.categories[0].lists[0].shared_id = Some("shared-1".to_string());
        assert!(!import_prompt_eligible(&with_shared_list, owner));

        let mut with_shared_cat = initial_state(Some(owner));
        with_shared_cat.categories[0].shared_category_id = Some("shared-cat-1".to_string());
        assert!(!import_prompt_eligible(&with_shared_cat, owner));
    }

    #[test]
    fn has_local_user_content_and_prune_untouched_starter() {
        let mut ws = initial_state(Some("local"));
        assert!(!has_local_user_content(&ws));
        assert!(prune_untouched_starter(&ws).is_none());

        // Changing only selected_id does not count as user content.
        ws.selected_id = Some(ws.categories[1].id.clone());
        assert!(!has_local_user_content(&ws));
        assert!(prune_untouched_starter(&ws).is_none());

        // Adding a custom task keeps only that task, its list, and its category.
        let mut added = initial_state(Some("local"));
        added.categories[0].lists[0].tasks.push(Item {
            id: "user-task-1".to_string(),
            title: "Buy milk".to_string(),
            ..Default::default()
        });
        assert!(has_local_user_content(&added));
        let pruned = prune_untouched_starter(&added).expect("should keep user task");
        assert_eq!(pruned.categories.len(), 1);
        assert_eq!(pruned.categories[0].lists.len(), 1);
        assert_eq!(pruned.categories[0].lists[0].tasks.len(), 1);
        assert_eq!(pruned.categories[0].lists[0].tasks[0].id, "user-task-1");

        // Adding a subtask under an untouched starter parent keeps the parent too.
        let mut with_sub = initial_state(Some("local"));
        let parent_id = with_sub.categories[0].lists[0].tasks[0].id.clone();
        with_sub.categories[0].lists[0].tasks.push(Item {
            id: "user-sub-1".to_string(),
            title: "Subtask".to_string(),
            parent_id: Some(parent_id.clone()),
            ..Default::default()
        });
        let pruned_sub = prune_untouched_starter(&with_sub).expect("should keep subtask + parent");
        let kept_ids: Vec<&str> = pruned_sub.categories[0].lists[0]
            .tasks
            .iter()
            .map(|t| t.id.as_str())
            .collect();
        assert!(kept_ids.contains(&parent_id.as_str()));
        assert!(kept_ids.contains(&"user-sub-1"));

        // Renaming a starter category keeps it even with no edited tasks.
        let mut renamed = initial_state(Some("local"));
        renamed.categories[0].name = "My Home".to_string();
        let pruned_cat = prune_untouched_starter(&renamed).expect("should keep renamed category");
        assert_eq!(pruned_cat.categories.len(), 1);
        assert_eq!(pruned_cat.categories[0].name, "My Home");
        assert!(pruned_cat.categories[0].lists.is_empty());
    }
}
