use super::rotation::{removing_ids, rotation_may_run};
use super::{
    cat_pin, copy_task_images, open_category_grant_for_acc, own_reminders_map, push_notice,
    LocalCategorySnapshot, LocalSharedSnapshot, ShareCtx, MAX_CAS_RETRIES, MAX_LISTS_PER_CATEGORY,
};
use crate::{AccountState, LocalStore};
use noticas_core::model::{is_shared_category, put_in_their_places, List, TrashEntry};
use noticas_core::seeded::random_uuid;
use noticas_core::shared_crypto::{
    category_list_id, encrypt_shared_list, export_list_key, import_list_key, new_list_key,
};
use noticas_core::shared_list::{shared_list_fits, stamp_shared_list};
use noticas_remote::{
    cas_save_shared_category, decrypt_and_read_category_row, is_category_limit_error,
    open_category_grant_from_row, CasSaveParams, CasSaveResult, CategoryGrantOpen,
    CategoryMemberRow, SharedCategoryRow, SharedListRow, SharedPin, SupabaseClient,
};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use zeroize::Zeroizing;

type PromotedCategoryList = (String, String, Value, Zeroizing<[u8; 32]>, List);

fn fetch_category_rows(
    client: &SupabaseClient,
    token: &str,
    sc_id: &str,
) -> Option<HashMap<String, bool>> {
    let q = format!(
        "/rest/v1/noticas_shared_lists?category_id=eq.{sc_id}&select=id,epoch,revision,deleted_at"
    );
    let rows = client
        .rest_get(token, &q)
        .ok()
        .and_then(SharedListRow::vec_from_value)?;
    Some(
        rows.into_iter()
            .filter_map(|r| {
                let is_deleted = r.is_deleted();
                Some((r.id?, is_deleted))
            })
            .collect(),
    )
}

fn category_list_aside_message(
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

pub(super) fn set_aside_category_lists(
    store: &mut LocalStore,
    cat_idx: usize,
    lists: Vec<List>,
    now: i64,
) -> bool {
    if lists.is_empty() {
        return false;
    }
    let Some(shared_cat) = store.workspace.categories.get(cat_idx) else {
        return false;
    };
    let sc_cat_id = shared_cat.id.clone();
    let cat_display_name = shared_cat.name.clone();
    let shared_len = shared_cat.lists.len();
    for list in lists {
        let list_name = list.name.clone();
        let home_idx = store
            .workspace
            .categories
            .iter()
            .position(|c| !is_shared_category(c) && c.lists.len() < MAX_LISTS_PER_CATEGORY);
        let home_name = if let Some(hi) = home_idx {
            let name = store.workspace.categories[hi].name.clone();
            store.workspace.categories[hi].lists.push(list);
            Some(name)
        } else {
            let entity = serde_json::to_value(&list).unwrap_or(Value::Null);
            store.workspace.trash.push(TrashEntry {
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
        push_notice(json!({
            "message": category_list_aside_message(&cat_display_name, &list_name, home_name.as_deref()),
        }));
    }
    true
}

/// Picks the shared list ID for promoting a personal list into a shared category.
/// Normally deterministic (`category_list_id(sc_id, own_list_id)`), but when that ID collides with a
/// soft-deleted list in `clean["deleted"]` or a soft-deleted server row (`cat_rows[id] == true`),
/// mints a fresh UUID so re-adding a list within 30 days cannot collide with the soft-deleted row.
/// Returns `None` when the list is already present in `clean["lists"]` AND has a live server row.
/// When it is in `clean["lists"]` (`already_in`) but missing from `cat_rows`, returns `Some(candidate)`
/// so creation can be retried using the key already recorded in `clean["lists"]`.
pub(super) fn pick_promoted_category_list_id(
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

/// A shared category gone for this account leaves the board, and the person is told why from the server's note,
/// which is then cleared (shared-categories.js lost). When it was the open category, the one that takes its place
/// is open. Returns whether the board changed.
pub(super) fn category_lost(
    client: &SupabaseClient,
    token: &str,
    store: &mut LocalStore,
    acc: &AccountState,
    sc_id: &str,
) -> bool {
    let Some(index) = store
        .workspace
        .categories
        .iter()
        .position(|c| c.shared_category_id.as_deref() == Some(sc_id))
    else {
        return false;
    };
    let notes = client
        .rest_get(
            token,
            &format!("/rest/v1/noticas_category_notices?category_id=eq.{sc_id}&select=reason"),
        )
        .ok()
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default();
    let mut cat = store.workspace.categories.remove(index);
    let unpromoted: Vec<List> = cat
        .lists
        .iter()
        .filter(|l| l.shared_id.is_none())
        .cloned()
        .collect();
    if !unpromoted.is_empty() {
        for rescued in unpromoted {
            if let Some(target) = store.workspace.categories.iter_mut().find(|c| {
                c.shared_category_id.is_none()
                    && c.archived_at.is_none()
                    && c.lists.len() < MAX_LISTS_PER_CATEGORY
            }) {
                target.lists.push(rescued);
            }
        }
        cat.lists.retain(|l| l.shared_id.is_some());
    }
    let owner = cat_pin(&cat).is_some_and(|p| p.owner == acc.id);
    let reason = notes
        .first()
        .and_then(|n| n.get("reason"))
        .and_then(|v| v.as_str())
        .unwrap_or(if owner { "category_deleted" } else { "removed" })
        .to_string();
    if store.workspace.selected_id.as_deref() == Some(cat.id.as_str()) {
        let cats = &store.workspace.categories;
        store.workspace.selected_id = cats.get(index).or(cats.last()).map(|c| c.id.clone());
    }
    for list in &cat.lists {
        if let Some(sid) = &list.shared_id {
            store.shared_lists.remove(sid);
        }
    }
    store.shared_categories.remove(sc_id);
    if !owner {
        let name = &cat.name;
        let message = match reason.as_str() {
            "removed" => format!("“{name}” is no longer shared with you."),
            "owner_deleted" => {
                format!("“{name}” is gone, because the person who shared it deleted their account.")
            }
            _ => format!("“{name}” was deleted by the person who shared it."),
        };
        push_notice(json!({ "message": message }));
    }
    if !notes.is_empty() {
        let _ = client.rpc(
            token,
            "noticas_clear_category_notice",
            &json!({ "p_category_id": sc_id }),
        );
    }
    true
}

pub(super) struct CategoryHydrationState {
    pub(super) cat_list_keys: HashMap<String, HashMap<String, String>>,
    pub(super) cat_epochs: HashMap<String, i64>,
    pub(super) category_rotations: Vec<(String, Vec<String>)>,
    pub(super) gone_categories: Vec<String>,
    pub(super) workspace_dirty: bool,
}

struct CategoryMeta<'a> {
    cat_idx: usize,
    sc_id: &'a str,
    owner: &'a str,
    skey: &'a str,
}

struct CategoryRowState {
    pub(super) cat_rows_ok: bool,
    pub(super) cat_rows: HashMap<String, bool>,
    ckey: Zeroizing<[u8; 32]>,
    epoch: i64,
    floor: i64,
    rev: String,
    gen: u64,
    clean: Value,
}

fn category_has_local_edits(
    cached: &Value,
    local: Option<&LocalCategorySnapshot>,
) -> bool {
    let Some((loc_name, loc_icon, loc_order, new_own_lists)) = local else {
        return false;
    };
    if !new_own_lists.is_empty() {
        return true;
    }
    let prev_name = cached.get("name").and_then(|v| v.as_str());
    if prev_name.is_some() && prev_name != Some(loc_name.as_str()) {
        return true;
    }
    let prev_icon = cached.get("icon").and_then(|v| v.as_str());
    if prev_icon != loc_icon.as_deref() && (prev_icon.is_some() || loc_icon.is_some()) {
        return true;
    }
    let prev_order: Vec<&str> = cached
        .get("lists")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|e| e.get("id").and_then(|v| v.as_str()))
                .collect()
        })
        .unwrap_or_default();
    if !prev_order.is_empty() && loc_order.len() == prev_order.len() {
        let same_order = loc_order
            .iter()
            .zip(prev_order.iter())
            .all(|(a, b)| a.as_str() == *b);
        if !same_order {
            return true;
        }
    }
    false
}

pub(super) fn hydrate_shared_categories(
    ctx: &ShareCtx<'_>,
    store: &mut LocalStore,
    snapshot: &LocalSharedSnapshot,
    cat_heads: &Option<HashMap<String, SharedCategoryRow>>,
    list_heads: &Option<HashMap<String, SharedListRow>>,
) -> CategoryHydrationState {
    let mut state = CategoryHydrationState {
        cat_list_keys: HashMap::new(),
        cat_epochs: HashMap::new(),
        category_rotations: Vec::new(),
        gone_categories: Vec::new(),
        workspace_dirty: false,
    };
    let sc_ids: Vec<String> = store
        .workspace
        .categories
        .iter()
        .filter_map(|c| c.shared_category_id.clone())
        .collect();

    for sc_id in sc_ids {
        hydrate_single_shared_category(
            ctx,
            store,
            snapshot,
            &sc_id,
            cat_heads,
            list_heads,
            &mut state,
        );
    }
    state
}

fn hydrate_single_shared_category(
    ctx: &ShareCtx<'_>,
    store: &mut LocalStore,
    snapshot: &LocalSharedSnapshot,
    sc_id: &str,
    cat_heads: &Option<HashMap<String, SharedCategoryRow>>,
    list_heads: &Option<HashMap<String, SharedListRow>>,
    state: &mut CategoryHydrationState,
) {
    let acc = ctx.acc;
    let client = ctx.client;
    let token = ctx.token;
    let now = ctx.now;
    let Some(cat_idx) = store
        .workspace
        .categories
        .iter()
        .position(|c| c.shared_category_id.as_deref() == Some(sc_id))
    else {
        return;
    };
    let Some(mut pin) = cat_pin(&store.workspace.categories[cat_idx]) else {
        return;
    };

    // Fast path: when heads-only check says nothing moved on the server and there are no local category edits,
    // reuse the cached decrypted category content without fetching ciphertext or member grants.
    if let Some(heads) = cat_heads {
        let Some(head) = heads.get(sc_id) else {
            state.gone_categories.push(sc_id.to_string());
            return;
        };
        let head_epoch = head.epoch.unwrap_or(1);
        let head_rev = head.revision.as_deref().unwrap_or("");
        if pin.owner == acc.id {
            let removed = removing_ids(&pin);
            let due = head.is_rotation_due() || !removed.is_empty();
            if due && rotation_may_run(sc_id, now) {
                state.category_rotations.push((sc_id.to_string(), removed));
            }
        }
        if head.owner_id.as_deref() == Some(pin.owner.as_str())
            && head_epoch >= pin.epoch
            && !head_rev.is_empty()
        {
            if let (Some(cached), Some(lh)) = (store.shared_categories.get(sc_id).cloned(), list_heads)
            {
                let cached_rev = cached.get("_rev").and_then(|v| v.as_str()).unwrap_or("");
                let cached_epoch = cached.get("_epoch").and_then(|v| v.as_i64()).unwrap_or(0);
                if cached_rev == head_rev
                    && cached_epoch == head_epoch
                    && !category_has_local_edits(&cached, snapshot.categories.get(sc_id))
                {
                    let cat_rows: HashMap<String, bool> = lh
                        .iter()
                        .filter(|(_, r)| r.category_id.as_deref() == Some(sc_id))
                        .map(|(id, r)| (id.clone(), r.is_deleted()))
                        .collect();
                    state.cat_epochs.insert(sc_id.to_string(), head_epoch);
                    let meta = CategoryMeta {
                        cat_idx,
                        sc_id,
                        owner: &pin.owner,
                        skey: &pin.signing_key,
                    };
                    let row = CategoryRowState {
                        cat_rows_ok: true,
                        cat_rows,
                        ckey: Zeroizing::new([0u8; 32]),
                        epoch: head_epoch,
                        floor: pin.epoch,
                        rev: head_rev.to_string(),
                        gen: 1,
                        clean: cached,
                    };
                    let edit_res = CategoryEditResult {
                        had_cat_edits: false,
                        cat_save_failed: false,
                        nl007_orig_ids: HashSet::new(),
                    };
                    reconcile_category_pointers(store, &meta, &row, &edit_res, now, state);
                    return;
                }
            }
        }
    }
    let crow_q = format!(
        "/rest/v1/noticas_shared_categories?id=eq.{sc_id}&select=id,owner_id,epoch,revision,generation,ciphertext,rotation_due"
    );
    let mrow_q = format!(
        "/rest/v1/noticas_category_members?category_id=eq.{sc_id}&user_id=eq.{}&select=category_id,user_id,epoch,role,wrapped_key,signature,accepted_at",
        acc.id
    );
    let (Some(crows), Some(mrows)) = (
        client
            .rest_get(token, &crow_q)
            .ok()
            .and_then(SharedCategoryRow::vec_from_value),
        client
            .rest_get(token, &mrow_q)
            .ok()
            .and_then(CategoryMemberRow::vec_from_value),
    ) else {
        return;
    };
    let (Some(crow), Some(mrow)) = (crows.first(), mrows.first()) else {
        // The server answered with no row or no grant: the category is gone for this account, deleted or
        // this account taken out of it (shared-categories.js refresh → lost).
        state.gone_categories.push(sc_id.to_string());
        return;
    };

    let epoch = crow.epoch.unwrap_or(1);
    let mut floor = pin.epoch;
    // Someone went from a category of this account's (the server marks it), or the record says someone is to
    // be removed: it gets a new key, with them left out (shared-categories.js considerRotation).
    if pin.owner == acc.id {
        let removed = removing_ids(&pin);
        let due = crow.is_rotation_due() || !removed.is_empty();
        if due && rotation_may_run(sc_id, now) {
            state.category_rotations.push((sc_id.to_string(), removed));
        }
    }
    let Some((ckey, _, _)) = open_category_grant_from_row(
        &ctx.member_identity(),
        &CategoryGrantOpen {
            category_id: sc_id,
            owner_id: &pin.owner,
            signing_key: &pin.signing_key,
            floor,
            fallback_epoch: epoch,
        },
        mrow,
    ) else {
        return;
    };
    if epoch > floor {
        pin.epoch = epoch;
        store.workspace.categories[cat_idx].shared_category = Some(pin.to_value());
        state.workspace_dirty = true;
        floor = epoch;
    }
    state.cat_epochs.insert(sc_id.to_string(), epoch);
    let Some(dec_cat) = decrypt_and_read_category_row(&ckey, sc_id, crow, epoch, floor) else {
        return;
    };

    // Fetch all list rows for this category (live and soft-deleted) before promoting local lists so a
    // soft-deleted row from the past 30 days is never collided with.
    let (cat_rows, cat_rows_ok) = match fetch_category_rows(client, token, sc_id) {
        Some(m) => (m, true),
        None => (HashMap::new(), false),
    };

    let meta = CategoryMeta {
        cat_idx,
        sc_id,
        owner: &pin.owner,
        skey: &pin.signing_key,
    };
    let mut row = CategoryRowState {
        cat_rows_ok,
        cat_rows,
        ckey,
        epoch,
        floor,
        rev: dec_cat.revision,
        gen: dec_cat.generation.max(1),
        clean: dec_cat.content,
    };

    // Propagate local shared-category rename/icon/order or newly added lists
    let edit_res = if let Some(local) = snapshot.categories.get(sc_id) {
        sync_and_promote_category_edits(ctx, store, &meta, local, &mut row, state)
    } else {
        CategoryEditResult {
            had_cat_edits: false,
            cat_save_failed: false,
            nl007_orig_ids: HashSet::new(),
        }
    };

    reconcile_category_pointers(store, &meta, &row, &edit_res, now, state);
}

struct CategoryEditResult {
    had_cat_edits: bool,
    cat_save_failed: bool,
    nl007_orig_ids: HashSet<String>,
}

fn sync_and_promote_category_edits(
    ctx: &ShareCtx<'_>,
    store: &mut LocalStore,
    meta: &CategoryMeta<'_>,
    local: &LocalCategorySnapshot,
    row: &mut CategoryRowState,
    state: &mut CategoryHydrationState,
) -> CategoryEditResult {
    let dir = ctx.dir;
    let acc = ctx.acc;
    let client = ctx.client;
    let token = ctx.token;
    let now = ctx.now;
    let cat_idx = meta.cat_idx;
    let sc_id = meta.sc_id;
    let owner = meta.owner;
    let skey = meta.skey;
    let (loc_name, loc_icon, loc_order, new_own_lists) = local;
    let loc_name = loc_name.as_str();
    let loc_icon = loc_icon.as_deref();
    let cat_rows_ok = row.cat_rows_ok;
    let cat_rows = &mut row.cat_rows;
    let ckey = &mut row.ckey;
    let epoch = &mut row.epoch;
    let floor = &mut row.floor;
    let rev = &mut row.rev;
    let gen = &mut row.gen;
    let clean = &mut row.clean;
    let prev_cached = store.shared_categories.get(sc_id).cloned();
    let prev_name = prev_cached
        .as_ref()
        .and_then(|v| v.get("name"))
        .and_then(|v| v.as_str());
    let prev_icon = prev_cached
        .as_ref()
        .and_then(|v| v.get("icon"))
        .and_then(|v| v.as_str());
    let prev_order: Vec<String> = prev_cached
        .as_ref()
        .and_then(|v| v.get("lists"))
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|e| e.get("id").and_then(|v| v.as_str()).map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    let mut final_promoted: Vec<PromotedCategoryList> = Vec::new();
    let mut had_cat_edits = false;
    let mut cat_save_failed = false;
    let mut nl007_orig_ids: HashSet<String> = HashSet::new();

    for attempt in 0..MAX_CAS_RETRIES {
        let mut trial = clean.clone();
        let mut cat_changed = false;
        if prev_name.is_some() && prev_name != Some(loc_name) {
            if let Some(obj) = trial.as_object_mut() {
                obj.insert("name".to_string(), Value::String(loc_name.to_string()));
                if let Some(at) = obj.get_mut("at").and_then(|v| v.as_object_mut()) {
                    at.insert("name".to_string(), Value::from(now));
                }
                cat_changed = true;
            }
        }
        if prev_cached.is_some() && prev_icon != loc_icon {
            if let Some(obj) = trial.as_object_mut() {
                obj.insert(
                    "icon".to_string(),
                    loc_icon
                        .map(|s| Value::String(s.to_string()))
                        .unwrap_or(Value::Null),
                );
                if let Some(at) = obj.get_mut("at").and_then(|v| v.as_object_mut()) {
                    at.insert("icon".to_string(), Value::from(now));
                }
                cat_changed = true;
            }
        }

        if prev_cached.is_some() && !loc_order.is_empty() && loc_order != &prev_order {
            if let Some(arr) = trial.get_mut("lists").and_then(|v| v.as_array_mut()) {
                let before_ids: Vec<String> = arr
                    .iter()
                    .filter_map(|e| e.get("id").and_then(|v| v.as_str()).map(str::to_string))
                    .collect();
                let mut by_id: HashMap<String, Value> = arr
                    .drain(..)
                    .filter_map(|e| {
                        let id = e.get("id").and_then(|v| v.as_str()).map(str::to_string)?;
                        Some((id, e))
                    })
                    .collect();
                let mut reordered = Vec::with_capacity(by_id.len());
                for id in loc_order {
                    if let Some(entry) = by_id.remove(id) {
                        reordered.push(entry);
                    }
                }
                for id in &before_ids {
                    if let Some(entry) = by_id.remove(id) {
                        reordered.push(entry);
                    }
                }
                let after_ids: Vec<String> = reordered
                    .iter()
                    .filter_map(|e| e.get("id").and_then(|v| v.as_str()).map(str::to_string))
                    .collect();
                *arr = reordered;
                if after_ids != before_ids {
                    cat_changed = true;
                }
            }
        }

        // Promote newly added personal lists or retry already-recorded entries missing server list rows.
        let mut promoted_lists: Vec<PromotedCategoryList> = Vec::new();
        // The board's lists in order, each by the ID it has in the category's content.
        let mut board: Vec<(String, Option<String>)> = store.workspace.categories[cat_idx]
            .lists
            .iter()
            .map(|l| (l.id.clone(), l.shared_id.clone()))
            .collect();
        if cat_rows_ok {
            for own_list in new_own_lists {
                let Some(sid) =
                    pick_promoted_category_list_id(sc_id, &own_list.id, &trial, cat_rows)
                else {
                    continue;
                };
                if let Some(slot) = board.iter_mut().find(|(id, _)| *id == own_list.id) {
                    slot.1 = Some(sid.clone());
                }
                let content = stamp_shared_list(None, own_list, &[], now);
                if !shared_list_fits(&content) {
                    continue;
                }
                let ep_str = epoch.to_string();
                let existing_idx = trial
                    .get("lists")
                    .and_then(|v| v.as_array())
                    .and_then(|arr| {
                        arr.iter()
                            .position(|e| e.get("id").and_then(|v| v.as_str()) == Some(sid.as_str()))
                    });

                let lkey = if let Some(idx) = existing_idx {
                    let existing_k = trial["lists"][idx]
                        .get("keys")
                        .and_then(|v| v.get(&ep_str))
                        .and_then(|v| v.as_str())
                        .and_then(import_list_key);
                    if let Some(k) = existing_k {
                        k
                    } else if let Ok((nk, _)) = new_list_key(*epoch) {
                        let nk_str = export_list_key(&nk);
                        if let Some(entry_obj) = trial["lists"][idx].as_object_mut() {
                            let keys_val = entry_obj.entry("keys").or_insert_with(|| json!({}));
                            if let Some(km) = keys_val.as_object_mut() {
                                km.insert(ep_str, Value::String(nk_str));
                            }
                            cat_changed = true;
                        }
                        nk
                    } else {
                        continue;
                    }
                } else {
                    let has_room = trial
                        .get("lists")
                        .and_then(|v| v.as_array())
                        .is_some_and(|arr| arr.len() < MAX_LISTS_PER_CATEGORY);
                    if !has_room {
                        continue;
                    }
                    let Ok((nk, _)) = new_list_key(*epoch) else {
                        continue;
                    };
                    let nk_str = export_list_key(&nk);
                    if let Some(arr) = trial.get_mut("lists").and_then(|v| v.as_array_mut()) {
                        // Where the person put it: after the nearest list ahead of it that is there (lists.js placeIn).
                        let at = match board.iter().position(|(id, _)| *id == own_list.id) {
                            Some(index) => board[..index]
                                .iter()
                                .rev()
                                .filter_map(|(_, ahead)| ahead.as_deref())
                                .find_map(|ahead| {
                                    arr.iter().position(|e| {
                                        e.get("id").and_then(|v| v.as_str()) == Some(ahead)
                                    })
                                })
                                .map_or(0, |i| i + 1),
                            None => arr.len(),
                        };
                        arr.insert(
                            at,
                            json!({
                                "id": sid,
                                "at": now,
                                "keys": { ep_str: nk_str }
                            }),
                        );
                        cat_changed = true;
                    }
                    nk
                };
                promoted_lists.push((own_list.id.clone(), sid, content, lkey, own_list.clone()));
            }
        }

        if !cat_changed {
            *clean = trial;
            final_promoted = promoted_lists;
            break;
        }

        had_cat_edits = true;
        let nrev = random_uuid();
        let ngen = *gen + 1;
        let Ok(cas_res) = cas_save_shared_category(
            client,
            token,
            &CasSaveParams {
                id: sc_id,
                expected_revision: rev,
                new_revision: &nrev,
                save_epoch: *epoch,
                next_generation: ngen,
                save_key: ckey,
                content: &trial,
            },
        ) else {
            cat_save_failed = true;
            break;
        };
        match cas_res {
            Ok(CasSaveResult::Saved) => {
                *clean = trial;
                *rev = nrev;
                *gen = ngen;
                final_promoted = promoted_lists;
                break;
            }
            Ok(CasSaveResult::Conflict(saved_val)) => {
                if attempt + 1 >= MAX_CAS_RETRIES {
                    cat_save_failed = true;
                    break;
                }
                let Some(saved) = SharedCategoryRow::from_value(&saved_val) else {
                    cat_save_failed = true;
                    break;
                };
                let new_ep = saved.epoch.unwrap_or(*epoch);
                if new_ep > *epoch {
                    let Some((nk, _)) = open_category_grant_for_acc(
                        &ctx.remote(),
                        &CategoryGrantOpen {
                            category_id: sc_id,
                            owner_id: owner,
                            signing_key: skey,
                            floor: *floor,
                            fallback_epoch: new_ep,
                        },
                    ) else {
                        cat_save_failed = true;
                        break;
                    };
                    *ckey = nk;
                    *epoch = new_ep;
                    *floor = new_ep;
                    state.cat_epochs.insert(sc_id.to_string(), *epoch);
                    if let Some(mut cur_pin) = cat_pin(&store.workspace.categories[cat_idx]) {
                        cur_pin.epoch = *epoch;
                        store.workspace.categories[cat_idx].shared_category =
                            Some(cur_pin.to_value());
                        state.workspace_dirty = true;
                    }
                }
                let Some(dec) =
                    decrypt_and_read_category_row(ckey, sc_id, &saved, *epoch, *floor)
                else {
                    cat_save_failed = true;
                    break;
                };
                *clean = dec.content;
                *rev = dec.revision;
                *gen = (*gen).max(dec.generation);
                if let Some(rows_now) = fetch_category_rows(client, token, sc_id) {
                    *cat_rows = rows_now;
                }
            }
            Err(_) => {
                cat_save_failed = true;
                break;
            }
        }
    }

    if !cat_save_failed {
        for (orig_id, sid, content, lkey, own_list) in final_promoted {
            let lrev = random_uuid();
            let Ok(lct) = encrypt_shared_list(&lkey, &sid, &lrev, 1, *epoch, &content) else {
                continue;
            };
            match client.rpc(
                token,
                "noticas_create_category_list",
                &json!({
                    "p_category_id": sc_id,
                    "p_list_id": sid,
                    "p_revision": lrev,
                    "p_epoch": *epoch,
                    "p_ciphertext": lct,
                }),
            ) {
                Ok(_) => {
                    cat_rows.insert(sid.clone(), false);
                    let _ =
                        copy_task_images(dir, client, token, &own_list.tasks, &acc.id, &sid, false);
                    store.shared_lists.insert(
                        sid.clone(),
                        json!({
                            "content": content,
                            "key": export_list_key(&lkey),
                            "epoch": *epoch,
                        }),
                    );
                    let cat = &mut store.workspace.categories[cat_idx];
                    let rems = own_reminders_map(&own_list.tasks);
                    if let Some(slot) = cat.lists.iter_mut().find(|l| l.id == orig_id) {
                        slot.shared_id = Some(sid.clone());
                        slot.shared = Some(
                            SharedPin {
                                owner: owner.to_string(),
                                signing_key: skey.to_string(),
                                epoch: 1,
                                members: None,
                                viewer: None,
                                category: Some(sc_id.to_string()),
                                handed_over: None,
                                extra: Default::default(),
                            }
                            .to_value(),
                        );
                        slot.reminders = rems;
                    }
                    state.workspace_dirty = true;
                }
                Err(e) if is_category_limit_error(&e) => {
                    nl007_orig_ids.insert(orig_id);
                    break;
                }
                Err(_) => {}
            }
        }
    }

    CategoryEditResult {
        had_cat_edits,
        cat_save_failed,
        nl007_orig_ids,
    }
}

fn reconcile_category_pointers(
    store: &mut LocalStore,
    meta: &CategoryMeta<'_>,
    row: &CategoryRowState,
    edit_res: &CategoryEditResult,
    now: i64,
    state: &mut CategoryHydrationState,
) {
    let cat_idx = meta.cat_idx;
    let sc_id = meta.sc_id;
    let owner = meta.owner;
    let skey = meta.skey;
    let clean = &row.clean;
    let cat_rows = &row.cat_rows;
    let had_cat_edits = edit_res.had_cat_edits;
    let cat_save_failed = edit_res.cat_save_failed;
    let nl007_orig_ids = &edit_res.nl007_orig_ids;
    let live_cat_rows: HashSet<String> = cat_rows
        .iter()
        .filter(|&(_, is_deleted)| !*is_deleted)
        .map(|(id, _)| id.clone())
        .collect();

    if !cat_save_failed || !had_cat_edits {
        let mut cached = clean.clone();
        if let Some(obj) = cached.as_object_mut() {
            obj.insert("_rev".to_string(), Value::String(row.rev.clone()));
            obj.insert("_epoch".to_string(), json!(row.epoch));
        }
        store.shared_categories.insert(sc_id.to_string(), cached);
    }
    let mut aside_lists: Vec<List> = Vec::new();
    {
        let cat = &mut store.workspace.categories[cat_idx];
        if !cat_save_failed || !had_cat_edits {
            if let Some(n) = clean.get("name").and_then(|v| v.as_str()) {
                if cat.name != n {
                    cat.name = n.to_string();
                    state.workspace_dirty = true;
                }
            }
            if let Some(ic) = clean.get("icon").and_then(|v| v.as_str()) {
                if cat.icon.as_deref() != Some(ic) {
                    cat.icon = Some(ic.to_string());
                    state.workspace_dirty = true;
                }
            }
        }
        if let Some(entries) = clean.get("lists").and_then(|v| v.as_array()) {
            let before: Vec<String> = cat.lists.iter().map(|l| l.id.clone()).collect();
            let mut existing: HashMap<String, List> = HashMap::new();
            let mut remaining_own: Vec<List> = Vec::new();
            for l in cat.lists.drain(..) {
                if let Some(sid) = l.shared_id.clone() {
                    existing.insert(sid, l);
                } else {
                    remaining_own.push(l);
                }
            }
            for e in entries {
                if let Some(lid) = e.get("id").and_then(|v| v.as_str()) {
                    if let Some(ko) = e.get("keys").and_then(|v| v.as_object()) {
                        let mut km = HashMap::new();
                        for (ep, kv) in ko {
                            if let Some(ks) = kv.as_str() {
                                km.insert(ep.clone(), ks.to_string());
                            }
                        }
                        state.cat_list_keys.insert(lid.to_string(), km);
                    }
                    // When the rows could be read, a list without a live one is gone, the category's last list too.
                    if row.cat_rows_ok && !live_cat_rows.contains(lid) {
                        continue;
                    }
                    let ptr = existing.remove(lid).unwrap_or_else(|| {
                        state.workspace_dirty = true;
                        List {
                            id: random_uuid(),
                            name: "Shared list".to_string(),
                            sort_order: None,
                            tasks: Vec::new(),
                            shared_id: Some(lid.to_string()),
                            shared: Some(
                                SharedPin {
                                    owner: owner.to_string(),
                                    signing_key: skey.to_string(),
                                    epoch: 1,
                                    members: None,
                                    viewer: None,
                                    category: Some(sc_id.to_string()),
                                    handed_over: None,
                                    extra: Default::default(),
                                }
                                .to_value(),
                            ),
                            reminders: None,
                            sharing: None,
                            unavailable: None,
                            ..Default::default()
                        }
                    });
                    cat.lists.push(ptr);
                }
            }
            // Preserve any unpromoted local lists, where they were put, up to the category cap; overflow lists are
            // set aside cleanly.
            let mut kept: Vec<List> = Vec::new();
            for l in remaining_own {
                if !nl007_orig_ids.contains(&l.id)
                    && cat.lists.len() + kept.len() < MAX_LISTS_PER_CATEGORY
                {
                    kept.push(l);
                } else {
                    aside_lists.push(l);
                }
            }
            put_in_their_places(&before, &mut cat.lists, kept);
        }
    }
    state.workspace_dirty |= set_aside_category_lists(store, cat_idx, aside_lists, now);
}

