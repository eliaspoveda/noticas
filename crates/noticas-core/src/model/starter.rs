use super::types::{Category, Item, List, Workspace};
use super::version::stamp_version;
use crate::error::{CoreError, CoreResult};
use crate::seeded::{random_uuid, starter_image, SeededWords};
use serde::Deserialize;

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
