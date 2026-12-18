use super::handover::follow_handovers;
use super::rotation::{
    removing_ids, rotate_shared_category_key, rotate_shared_list_key, rotation_may_run,
};
use super::{
    cat_pin, copy_task_images, find_cat_by_shared_id, gone_message, list_pin,
    open_account_key_bundle, open_category_grant_for_acc, open_my_list_grant, own_reminders_map,
    push_notice, LocalCategorySnapshot, LocalSharedSnapshot, RemoteCtx, ShareCtx, ShareSession,
    MAX_CAS_RETRIES, MAX_LISTS_PER_CATEGORY,
};
use crate::http::SupabaseClient;
use crate::{AccountState, LocalStore};
use noticas_core::model::{
    in_shared_category, is_shared_category, put_in_their_places, Item, List, TrashEntry, Workspace,
};
use noticas_core::seeded::random_uuid;
use noticas_core::shared_crypto::{
    category_list_id, decrypt_shared_list, encrypt_shared_list, export_list_key, import_list_key,
    new_list_key,
};
use noticas_core::shared_list::{
    merge_shared_list, read_shared_list, shared_list_fits, stamp_shared_list,
};
use noticas_remote::{
    cas_save_shared_category, cas_save_shared_list, decrypt_and_read_category_row,
    decrypt_and_read_list_row, is_category_limit_error, open_category_grant_from_row,
    CasSaveParams, CasSaveResult, CategoryGrantOpen, CategoryMemberRow, SharedCategoryRow,
    SharedListRow, SharedPin,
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

fn set_aside_category_lists(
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
fn category_lost(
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

/// A shared list's deletions as the board's Recently deleted holds them.
fn shared_trash_entries(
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

/// Puts a shared list's contents on its pointer on the board, with this account's own reminders on its tasks.
fn show_shared_content(list: &mut List, content: &Value) {
    if let Some(n) = content.get("name").and_then(|v| v.as_str()) {
        list.name = n.to_string();
    }
    // TEMPORARY, with convert_workspace_notes_lists: a pointer saved before lists held both kept the list's kind.
    list.extra.remove("kind");
    if let Some(tv) = content.get("tasks") {
        if let Ok(mut tasks) = serde_json::from_value::<Vec<Item>>(tv.clone()) {
            if let Some(ref mut rems) = list.reminders {
                // Drop personal reminders for tasks that were removed, completed, or converted to notes remotely.
                let active_task_ids: HashSet<&str> = tasks
                    .iter()
                    .filter(|t| !t.done && !noticas_core::model::is_note(t))
                    .map(|t| t.id.as_str())
                    .collect();
                rems.retain(|id, _| active_task_ids.contains(id.as_str()));
                for t in &mut tasks {
                    // A note has no reminder (model.js fillSharedList).
                    if noticas_core::model::is_note(t) {
                        continue;
                    }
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

pub fn hydrate_and_sync_shared(
    session: &ShareSession<'_>,
    store: &mut LocalStore,
    snapshot: &LocalSharedSnapshot,
    now: i64,
) -> bool {
    hydrate_and_sync_shared_with_confirmed(session, store, snapshot, now).0
}

pub(crate) fn hydrate_and_sync_shared_with_confirmed(
    session: &ShareSession<'_>,
    store: &mut LocalStore,
    snapshot: &LocalSharedSnapshot,
    now: i64,
) -> (bool, HashSet<String>) {
    hydrate_and_sync_shared_with_heads(session, store, snapshot, now, None)
}

pub(crate) fn hydrate_and_sync_shared_with_heads(
    session: &ShareSession<'_>,
    store: &mut LocalStore,
    snapshot: &LocalSharedSnapshot,
    now: i64,
    prefetched: Option<(
        HashMap<String, SharedCategoryRow>,
        HashMap<String, SharedListRow>,
    )>,
) -> (bool, HashSet<String>) {
    let Ok(keys) = open_account_key_bundle(session.acc, session.ws_key) else {
        return (false, HashSet::new());
    };
    let ctx = ShareCtx {
        dir: session.dir,
        acc: session.acc,
        ws_key: session.ws_key,
        keys: &keys,
        client: session.client,
        token: session.token,
        now,
    };

    let sc_ids: Vec<String> = store
        .workspace
        .categories
        .iter()
        .filter_map(|c| c.shared_category_id.clone())
        .collect();
    let has_shared_cats = !sc_ids.is_empty();
    let has_shared_lists = store
        .workspace
        .categories
        .iter()
        .any(|c| c.lists.iter().any(|l| l.shared_id.is_some()));

    let (cat_heads, list_heads) = match prefetched {
        Some((ch, lh)) => (Some(ch), Some(lh)),
        None => {
            let ch = if has_shared_cats {
                let q = format!(
                    "/rest/v1/noticas_shared_categories?id=in.({})&select=id,owner_id,epoch,revision,rotation_due",
                    sc_ids.join(",")
                );
                ctx.client
                    .rest_get(ctx.token, &q)
                    .ok()
                    .and_then(SharedCategoryRow::vec_from_value)
                    .map(|rows| {
                        rows.into_iter()
                            .filter_map(|r| Some((r.id.clone()?, r)))
                            .collect::<HashMap<String, SharedCategoryRow>>()
                    })
            } else {
                None
            };
            let lh = if has_shared_cats || has_shared_lists {
                ctx.client
                    .rest_get(
                        ctx.token,
                        "/rest/v1/noticas_shared_lists?select=id,owner_id,epoch,revision,rotation_due,category_id,deleted_at",
                    )
                    .ok()
                    .and_then(SharedListRow::vec_from_value)
                    .map(|rows| {
                        rows.into_iter()
                            .filter_map(|r| Some((r.id.clone()?, r)))
                            .collect::<HashMap<String, SharedListRow>>()
                    })
            } else {
                None
            };
            (ch, lh)
        }
    };

    // Pass 1: Hydrate and propagate edits for shared categories
    let cat_state = hydrate_shared_categories(&ctx, store, snapshot, &cat_heads, &list_heads);

    // Pass 2: Fetch list directory & hydrate/3-way-merge all shared lists
    let list_state = hydrate_shared_lists(&ctx, store, snapshot, &cat_state, list_heads);

    // Pass 3: Reconcile trash, overflow/beside lists, gone lists/categories, and key rotations
    reconcile_hydration_outcomes(&ctx.remote(), store, cat_state, list_state)
}

struct CategoryHydrationState {
    cat_list_keys: HashMap<String, HashMap<String, String>>,
    cat_epochs: HashMap<String, i64>,
    category_rotations: Vec<(String, Vec<String>)>,
    gone_categories: Vec<String>,
    workspace_dirty: bool,
}

struct CategoryMeta<'a> {
    cat_idx: usize,
    sc_id: &'a str,
    owner: &'a str,
    skey: &'a str,
}

struct CategoryRowState {
    cat_rows_ok: bool,
    cat_rows: HashMap<String, bool>,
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

fn hydrate_shared_categories(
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

struct ListHydrationState {
    needs_rotation_after_handover: Vec<String>,
    list_rotations: Vec<(String, Vec<String>)>,
    gone_lists: Vec<String>,
    beside_lists: Vec<(String, List)>,
    shown_trash: Vec<(String, Vec<TrashEntry>)>,
    /// Lists shared with this person that were deleted for everyone: the name and the tasks' titles.
    deleted_by_owner: Vec<(String, Vec<String>)>,
    confirmed_lists: HashSet<String>,
    workspace_dirty: bool,
}

struct ListHydrationEnv<'a> {
    snapshot: &'a LocalSharedSnapshot,
    cat_list_keys: &'a HashMap<String, HashMap<String, String>>,
    cat_epochs: &'a HashMap<String, i64>,
    heads: &'a Option<HashMap<String, SharedListRow>>,
    full_rows: &'a HashMap<String, SharedListRow>,
}

struct ListMergeInput<'a> {
    cat_list_keys: &'a HashMap<String, HashMap<String, String>>,
    in_cat: bool,
    sid: &'a str,
    k: &'a Zeroizing<[u8; 32]>,
    prev: &'a Value,
    local_list: &'a List,
    local_trash: &'a [TrashEntry],
    shown_name: &'a str,
}

struct ListMergeCursor {
    pin: SharedPin,
    floor: i64,
    row_epoch: i64,
    rev: String,
    synced_rev: String,
    cur_gen: u64,
    save_epoch: i64,
    save_key: Zeroizing<[u8; 32]>,
    clean: Value,
    clash_entries: HashSet<String>,
}

struct PostMergeNoticeCtx<'a> {
    snapshot: &'a LocalSharedSnapshot,
    sid: &'a str,
    prev_copy: &'a Option<Value>,
    prev_tasks: &'a [String],
    clash_entries: &'a HashSet<String>,
    shown_name: &'a str,
}

fn hydrate_shared_lists(
    ctx: &ShareCtx<'_>,
    store: &mut LocalStore,
    snapshot: &LocalSharedSnapshot,
    cat_state: &CategoryHydrationState,
    heads: Option<HashMap<String, SharedListRow>>,
) -> ListHydrationState {
    let mut state = ListHydrationState {
        needs_rotation_after_handover: Vec::new(),
        list_rotations: Vec::new(),
        gone_lists: Vec::new(),
        beside_lists: Vec::new(),
        shown_trash: Vec::new(),
        deleted_by_owner: Vec::new(),
        confirmed_lists: HashSet::new(),
        workspace_dirty: false,
    };

    // Pre-fetch all changed shared lists in a single batched `id=in.(...)` query when more than one needs
    // its full ciphertext row, avoiding N serial round-trips on mobile networks.
    let mut need_full: Vec<String> = Vec::new();
    if let Some(ref h) = heads {
        for cat in &store.workspace.categories {
            for list in &cat.lists {
                let (Some(sid), Some(pin)) = (list.shared_id.as_deref(), list_pin(list)) else {
                    continue;
                };
                let Some(lrow) = h.get(sid) else { continue };
                let epoch = lrow.epoch.unwrap_or(1);
                let head_rev = lrow.revision.as_deref().unwrap_or("");
                let in_cat = in_shared_category(list);
                let resave = in_cat && {
                    let sc_id = pin.category.as_deref().unwrap_or("");
                    cat_state.cat_epochs.get(sc_id).is_some_and(|t| *t > epoch)
                };
                let kept_ok = !resave
                    && store.shared_lists.get(sid).is_some_and(|v| {
                        v.get("revision").and_then(|r| r.as_str()) == Some(head_rev)
                            && !head_rev.is_empty()
                            && v.get("epoch").and_then(|e| e.as_i64()) == Some(epoch)
                            && v.get("key").is_some()
                            && v.get("content").is_some()
                            && !snapshot.lists.get(sid).is_some_and(|(l, t)| {
                                let content = v.get("content").cloned().unwrap_or(Value::Null);
                                stamp_shared_list(Some(&content), l, t, ctx.now) != content
                            })
                    });
                if !kept_ok {
                    need_full.push(sid.to_string());
                }
            }
        }
    }
    let full_rows: HashMap<String, SharedListRow> = if need_full.len() > 1 {
        let q = format!(
            "/rest/v1/noticas_shared_lists?id=in.({})&select=id,owner_id,epoch,revision,generation,ciphertext,rotation_due",
            need_full.join(",")
        );
        ctx.client
            .rest_get(ctx.token, &q)
            .ok()
            .and_then(SharedListRow::vec_from_value)
            .map(|rows| {
                rows.into_iter()
                    .filter_map(|r| Some((r.id.clone()?, r)))
                    .collect()
            })
            .unwrap_or_default()
    } else {
        HashMap::new()
    };

    let env = ListHydrationEnv {
        snapshot,
        cat_list_keys: &cat_state.cat_list_keys,
        cat_epochs: &cat_state.cat_epochs,
        heads: &heads,
        full_rows: &full_rows,
    };

    // Hydrate the active category first so the focused view's shared lists settle earliest.
    let selected_id = store.workspace.selected_id.clone();
    let mut cat_indices: Vec<usize> = (0..store.workspace.categories.len()).collect();
    if let Some(ref sel) = selected_id {
        if let Some(pos) = cat_indices
            .iter()
            .position(|&i| store.workspace.categories[i].id == *sel)
        {
            let focused = cat_indices.remove(pos);
            cat_indices.insert(0, focused);
        }
    }
    for ci in cat_indices {
        let cat_id = store.workspace.categories[ci].id.clone();
        for list in &mut store.workspace.categories[ci].lists {
            hydrate_single_shared_list(ctx, &mut store.shared_lists, &env, &cat_id, list, &mut state);
        }
    }

    state
}

fn hydrate_single_shared_list(
    ctx: &ShareCtx<'_>,
    shared_lists: &mut HashMap<String, Value>,
    env: &ListHydrationEnv<'_>,
    cat_id: &str,
    list: &mut List,
    state: &mut ListHydrationState,
) {
    let acc = ctx.acc;
    let client = ctx.client;
    let token = ctx.token;
    let now = ctx.now;
    let snapshot = env.snapshot;
    let cat_list_keys = env.cat_list_keys;
    let cat_epochs = env.cat_epochs;
    let heads = env.heads;
    let (Some(sid), Some(mut pin)) = (list.shared_id.clone(), list_pin(list)) else {
        return;
    };
    let list_q = format!(
        "/rest/v1/noticas_shared_lists?id=eq.{sid}&select=id,owner_id,epoch,revision,generation,ciphertext,rotation_due"
    );
    let lrows: Vec<SharedListRow> = match heads {
        Some(h) => h.get(&sid).cloned().into_iter().collect(),
        None => match client
            .rest_get(token, &list_q)
            .ok()
            .and_then(SharedListRow::vec_from_value)
        {
            Some(rows) => rows,
            None => return,
        },
    };
    let Some(lrow) = lrows.first() else {
        handle_gone_shared_list(ctx, shared_lists, snapshot, list, &sid, &pin, state);
        return;
    };

    let epoch = lrow.epoch.unwrap_or(1);
    let row_owner = lrow.owner_id.as_deref().unwrap_or("");
    let in_cat = in_shared_category(list);
    // Someone went from a list of this account's (the server marks it), or the record says someone is to be
    // removed: it gets a new key with them left out, so they can't read what is written from now on
    // (shared-lists.js considerRotation). A list in a shared category changes key with its category.
    if !in_cat && row_owner == acc.id && pin.owner == acc.id {
        let removed = removing_ids(&pin);
        let due = lrow.is_rotation_due() || !removed.is_empty();
        if due && rotation_may_run(&sid, now) {
            state.list_rotations.push((sid.clone(), removed));
        }
    }

    if !in_cat && !apply_list_handover(ctx, &sid, row_owner, epoch, &mut pin, list, state) {
        return;
    }

    let floor = if in_cat {
        let sc_id = pin.category.as_deref().unwrap_or("");
        cat_list_keys
            .get(&sid)
            .and_then(|km| km.keys().filter_map(|k| k.parse::<i64>().ok()).min())
            .or_else(|| cat_epochs.get(sc_id).copied())
            .unwrap_or(pin.epoch.max(1))
    } else {
        pin.epoch
    };

    // Nothing moved since this device last read the list, and it has nothing to send: its last copy stands,
    // with no grant, download or decrypt.
    let head_rev = lrow.revision.as_deref().unwrap_or("");
    let resave = in_cat && {
        let sc_id = pin.category.as_deref().unwrap_or("");
        cat_epochs.get(sc_id).is_some_and(|t| *t > epoch)
    };
    let kept = shared_lists.get(&sid).filter(|v| {
        v.get("revision").and_then(|r| r.as_str()) == Some(head_rev)
            && !head_rev.is_empty()
            && v.get("epoch").and_then(|e| e.as_i64()) == Some(epoch)
            && v.get("key").is_some()
            && v.get("content").is_some()
    });
    if let (Some(kept), false) = (kept, resave) {
        let content = kept.get("content").cloned().unwrap_or(Value::Null);
        let unsent = snapshot
            .lists
            .get(&sid)
            .is_some_and(|(l, t)| stamp_shared_list(Some(&content), l, t, now) != content);
        if !unsent {
            state
                .shown_trash
                .push((sid.clone(), shared_trash_entries(&content, cat_id, &list.id, &sid)));
            show_shared_content(list, &content);
            state.confirmed_lists.insert(sid);
            return;
        }
    }

    // The full row, when the look at every list gave only its head.
    let full_row: SharedListRow;
    let lrow: &SharedListRow = if let Some(batched) = env.full_rows.get(&sid) {
        batched
    } else if heads.is_some() {
        let Some(row) = client
            .rest_get(token, &list_q)
            .ok()
            .and_then(SharedListRow::vec_from_value)
            .and_then(|rows| rows.into_iter().next())
        else {
            return;
        };
        full_row = row;
        &full_row
    } else {
        lrow
    };

    let mut lkey: Option<Zeroizing<[u8; 32]>> = None;
    let mut my_role = "editor".to_string();
    if in_cat {
        if let Some(km) = cat_list_keys.get(&sid) {
            if let Some(ks) = km.get(&epoch.to_string()) {
                lkey = import_list_key(ks);
            }
        }
    } else if let Some((k, g_epoch, role)) = open_my_list_grant(&ctx.remote(), &sid, &pin, epoch) {
        lkey = Some(k);
        my_role = role.clone();
        if g_epoch > floor {
            pin.epoch = g_epoch;
            list.shared = Some(pin.to_value());
            state.workspace_dirty = true;
        }
        let is_viewer = role == "viewer";
        if is_viewer != pin.is_viewer() {
            pin.viewer = is_viewer.then_some(true);
            list.shared = Some(pin.to_value());
            state.workspace_dirty = true;
        }
    }

    let Some(k) = lkey else {
        list.unavailable = Some("grant".to_string());
        return;
    };

    let rev = lrow.revision.clone().unwrap_or_default();
    let ct = lrow.ciphertext.as_deref().unwrap_or("");
    let gen = lrow.generation.unwrap_or(1);
    let row_epoch = epoch;
    let Ok((raw, dec_gen)) = decrypt_shared_list(&k, &sid, &rev, row_epoch, ct, floor) else {
        list.unavailable = Some("decrypt".to_string());
        return;
    };
    let cur_gen = gen.max(dec_gen);
    let Ok(clean) = read_shared_list(&raw, now) else {
        list.unavailable = Some("invalid".to_string());
        return;
    };
    let synced_rev = rev.clone();

    // Determine save key/epoch (if list is in a shared category at a higher epoch, save under category epoch)
    let (save_epoch, save_key) = if in_cat {
        let sc_id = pin.category.as_deref().unwrap_or("");
        let target_ep = cat_epochs.get(sc_id).copied().unwrap_or(row_epoch);
        if target_ep > row_epoch {
            if let Some(nk) = cat_list_keys
                .get(&sid)
                .and_then(|km| km.get(&target_ep.to_string()))
                .and_then(|ks| import_list_key(ks))
            {
                (target_ep, nk)
            } else {
                (row_epoch, k.clone())
            }
        } else {
            (row_epoch, k.clone())
        }
    } else {
        (row_epoch, k.clone())
    };

    // Merge & upload local edits captured BEFORE workspace sync stripped pointer tasks!
    let prev_content = shared_lists
        .get(&sid)
        .map(|v| v.get("content").unwrap_or(v));
    let prev_tasks: Vec<String> = prev_content
        .and_then(|v| v.get("tasks"))
        .and_then(|t| t.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|x| x.get("id").and_then(|v| v.as_str()).map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    let prev_copy: Option<Value> = prev_content.cloned();
    let shown_name = list.name.clone();
    let can_write = my_role != "viewer";
    let mut cursor = ListMergeCursor {
        pin,
        floor,
        row_epoch,
        rev,
        synced_rev,
        cur_gen,
        save_epoch,
        save_key,
        clean,
        clash_entries: HashSet::new(),
    };

    if can_write {
        if let (Some(prev), Some((local_list, local_trash))) = (prev_content, snapshot.lists.get(&sid))
        {
            let input = ListMergeInput {
                cat_list_keys,
                in_cat,
                sid: &sid,
                k: &k,
                prev,
                local_list,
                local_trash,
                shown_name: &shown_name,
            };
            let ok = merge_and_save_shared_list(ctx, &input, list, &mut cursor, state);
            if !ok {
                // Leave store.shared_lists and list.tasks untouched so local edits retry cleanly next sync.
                return;
            }
        }
    }

    emit_post_merge_notices(
        ctx,
        &PostMergeNoticeCtx {
            snapshot,
            sid: &sid,
            prev_copy: &prev_copy,
            prev_tasks: &prev_tasks,
            clash_entries: &cursor.clash_entries,
            shown_name: &shown_name,
        },
        list,
        &cursor.clean,
    );

    state
        .shown_trash
        .push((sid.clone(), shared_trash_entries(&cursor.clean, cat_id, &list.id, &sid)));
    // A list saved here under a newer epoch than the server's head is read again next time.
    shared_lists.insert(
        sid.clone(),
        json!({
            "content": cursor.clean,
            "key": export_list_key(&cursor.save_key),
            "epoch": cursor.save_epoch,
            "revision": if cursor.save_epoch == cursor.row_epoch { cursor.synced_rev } else { String::new() },
        }),
    );
    show_shared_content(list, &cursor.clean);
    state.confirmed_lists.insert(sid);
}

/// The shared category on this board that a list deleted for everyone was moved into: the copy there has the list's
/// name and, where it had any, at least half of its tasks (recovery.js movedInto).
pub(super) fn moved_into(ws: &Workspace, name: &str, titles: &[String]) -> Option<String> {
    let same = |l: &List| {
        l.shared_id.is_some()
            && l.unavailable.is_none()
            && l.name == name
            && if titles.is_empty() {
                l.tasks.is_empty()
            } else {
                titles.iter().filter(|t| l.tasks.iter().any(|i| i.title == **t)).count() * 2
                    >= titles.len()
            }
    };
    ws.categories
        .iter()
        .find(|c| c.shared_category_id.is_some() && c.lists.iter().any(same))
        .map(|c| c.name.clone())
}

fn handle_gone_shared_list(
    ctx: &ShareCtx<'_>,
    shared_lists: &HashMap<String, Value>,
    snapshot: &LocalSharedSnapshot,
    list: &mut List,
    sid: &str,
    pin: &SharedPin,
    state: &mut ListHydrationState,
) {
    let dir = ctx.dir;
    let acc = ctx.acc;
    let client = ctx.client;
    let token = ctx.token;
    let now = ctx.now;
    if in_shared_category(list) {
        list.unavailable = Some("gone".to_string());
        return;
    }
    // As the web's shared-lists gone(): the list goes from the board, and the server's note says why.
    let note = client
        .rest_get(
            token,
            &format!(
                "/rest/v1/noticas_list_notices?list_id=eq.{sid}&user_id=eq.{}&select=reason,other_user",
                acc.id
            ),
        )
        .ok()
        .and_then(|v| v.as_array().and_then(|a| a.first().cloned()));
    if note.is_some() {
        let _ = client.rpc(token, "noticas_clear_list_notice", &json!({ "p_list_id": sid }));
    }
    let reason = note
        .as_ref()
        .and_then(|n| n.get("reason"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let other = note
        .as_ref()
        .and_then(|n| n.get("other_user"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let own = pin.owner == acc.id;
    let taker = pin
        .members
        .as_deref()
        .and_then(|m| {
            m.iter()
                .find(|x| x.get("id").and_then(|v| v.as_str()) == Some(other))
        })
        .and_then(|x| x.get("email").and_then(|v| v.as_str()))
        .unwrap_or("")
        .to_string();
    // What this device changed in a list of its own and never sent is kept as a recovery copy
    // (shared-lists.js gone()); of a list shared with this person nothing is kept.
    let unsent = own
        && match (
            shared_lists
                .get(sid)
                .map(|v| v.get("content").unwrap_or(v)),
            snapshot.lists.get(sid),
        ) {
            (Some(prev), Some((local, trash))) => {
                stamp_shared_list(Some(prev), local, trash, now) != *prev
            }
            _ => false,
        };
    let kept = unsent
        && snapshot
            .lists
            .get(sid)
            .is_some_and(|(local, _)| crate::recovery::keep(dir, &acc.id, local, now));
    if !own && reason == "list_deleted" {
        // It may have moved into a shared category, which can be told once every list has been read.
        let local = snapshot.lists.get(sid).map_or(&*list, |(local, _)| local);
        let titles = local.tasks.iter().map(|t| t.title.clone()).collect();
        state.deleted_by_owner.push((list.name.clone(), titles));
    } else if let Some(msg) = gone_message(&list.name, own, reason, &taker, kept) {
        push_notice(json!({ "message": msg, "copies": kept }));
    }
    state.gone_lists.push(list.id.clone());
}

fn apply_list_handover(
    ctx: &ShareCtx<'_>,
    sid: &str,
    row_owner: &str,
    epoch: i64,
    pin: &mut SharedPin,
    list: &mut List,
    state: &mut ListHydrationState,
) -> bool {
    let acc = ctx.acc;
    let client = ctx.client;
    let token = ctx.token;
    if row_owner.is_empty() || row_owner == pin.owner {
        return true;
    }
    let Some((mut new_pin, members)) = follow_handovers(client, token, sid, pin, row_owner) else {
        list.unavailable = Some("grant".to_string());
        return false;
    };
    if row_owner == acc.id {
        let filtered: Vec<Value> = members
            .iter()
            .filter(|m| m.id != acc.id)
            .filter_map(|m| serde_json::to_value(m).ok())
            .collect();
        new_pin.members = Some(filtered);
        new_pin.extra.remove("email");
        new_pin.viewer = None;
        if new_pin
            .handed_over
            .as_ref()
            .is_some_and(|h| epoch <= h.epoch)
        {
            state.needs_rotation_after_handover.push(sid.to_string());
        }
    } else if let Some(heir) = members.iter().find(|m| m.id == row_owner) {
        new_pin
            .extra
            .insert("email".to_string(), Value::String(heir.email.clone()));
        new_pin.members = None;
    }
    *pin = new_pin;
    list.shared = Some(pin.to_value());
    state.workspace_dirty = true;
    true
}

fn merge_and_save_shared_list(
    ctx: &ShareCtx<'_>,
    input: &ListMergeInput<'_>,
    list: &mut List,
    cur: &mut ListMergeCursor,
    state: &mut ListHydrationState,
) -> bool {
    let dir = ctx.dir;
    let acc = ctx.acc;
    let client = ctx.client;
    let token = ctx.token;
    let now = ctx.now;
    let cat_list_keys = input.cat_list_keys;
    let in_cat = input.in_cat;
    let sid = input.sid;
    let k = input.k;
    let prev = input.prev;
    let local_list = input.local_list;
    let local_trash = input.local_trash;
    let shown_name = input.shown_name;
    let pin = &mut cur.pin;
    let floor = &mut cur.floor;
    let row_epoch = &mut cur.row_epoch;
    let rev = &mut cur.rev;
    let synced_rev = &mut cur.synced_rev;
    let cur_gen = &mut cur.cur_gen;
    let save_epoch = &mut cur.save_epoch;
    let save_key = &mut cur.save_key;
    let clean = &mut cur.clean;
    let clash_entries = &mut cur.clash_entries;
    let stamped = stamp_shared_list(Some(prev), local_list, local_trash, now);
    if stamped == *prev && *save_epoch <= *row_epoch {
        return true;
    }

    let mut save_succeeded = true;
    let mut final_merged = None;
    for attempt in 0..MAX_CAS_RETRIES {
        let merged = merge_shared_list(Some(prev), &stamped, clean, now);
        if let Some(mc) = merged
            .content
            .as_ref()
            .filter(|mc| **mc != *clean || *save_epoch > *row_epoch)
        {
            let nrev = random_uuid();
            let ngen = *cur_gen + 1;
            let Ok(cas_res) = cas_save_shared_list(
                client,
                token,
                &CasSaveParams {
                    id: sid,
                    expected_revision: rev,
                    new_revision: &nrev,
                    save_epoch: *save_epoch,
                    next_generation: ngen,
                    save_key,
                    content: mc,
                },
            ) else {
                save_succeeded = false;
                break;
            };
            match cas_res {
                Ok(CasSaveResult::Saved) => {
                    *clean = mc.clone();
                    *synced_rev = nrev;
                    *cur_gen = ngen;
                    final_merged = Some(merged);
                    break;
                }
                Ok(CasSaveResult::Conflict(saved_val)) => {
                    if attempt + 1 >= MAX_CAS_RETRIES {
                        save_succeeded = false;
                        break;
                    }
                    let Some(saved) = SharedListRow::from_value(&saved_val) else {
                        save_succeeded = false;
                        break;
                    };
                    let new_ep = saved.epoch.unwrap_or(*row_epoch);
                    let dk = if in_cat {
                        cat_list_keys
                            .get(sid)
                            .and_then(|km| km.get(&new_ep.to_string()))
                            .and_then(|ks| import_list_key(ks))
                            .or_else(|| (new_ep == *save_epoch).then(|| save_key.clone()))
                            .or_else(|| (new_ep == *row_epoch).then(|| k.clone()))
                    } else if new_ep == *save_epoch {
                        Some(save_key.clone())
                    } else if new_ep == *row_epoch {
                        Some(k.clone())
                    } else {
                        open_my_list_grant(&ctx.remote(), sid, pin, new_ep).map(|(dk, g_ep, _)| {
                            if g_ep > *floor {
                                *floor = g_ep;
                                pin.epoch = g_ep;
                                list.shared = Some(pin.to_value());
                                state.workspace_dirty = true;
                            }
                            dk
                        })
                    };
                    let Some(dk) = dk else {
                        save_succeeded = false;
                        break;
                    };
                    let Some(dec) =
                        decrypt_and_read_list_row(&dk, sid, &saved, *row_epoch, *floor, now)
                    else {
                        save_succeeded = false;
                        break;
                    };
                    *rev = dec.revision;
                    *row_epoch = dec.epoch;
                    *cur_gen = (*cur_gen).max(dec.generation);
                    *clean = dec.content;
                    *synced_rev = rev.clone();
                    if *row_epoch > *save_epoch {
                        *save_epoch = *row_epoch;
                        *save_key = dk;
                    }
                }
                Err(_) => {
                    save_succeeded = false;
                    break;
                }
            }
        } else {
            final_merged = Some(merged);
            break;
        }
    }

    if !save_succeeded {
        return false;
    }

    if let Some(merged) = final_merged {
        // What a merge left out is not dropped without a word (shared-lists.js settle).
        clash_entries.extend(merged.clashes.iter().map(|c| c.entry.clone()));
        if !merged.clashes.is_empty() {
            push_notice(json!({
                "message": format!("You and someone else edited the same text at the same time, in “{shown_name}”."),
                "review": merged.clashes.iter().map(|c| json!({ "entry": c.entry, "kept": c.kept })).collect::<Vec<_>>(),
            }));
        }
        if !merged.overflow.is_empty() {
            let ids: HashSet<&str> = merged.overflow.iter().map(|t| t.id.as_str()).collect();
            let tasks: Vec<Item> = merged
                .overflow
                .iter()
                .map(|t| {
                    let mut t = t.clone();
                    t.at = None;
                    if t.parent_id.as_deref().is_some_and(|p| !ids.contains(p)) {
                        t.parent_id = None;
                    }
                    t
                })
                .collect();
            let n = tasks.len();
            state.beside_lists.push((
                list.id.clone(),
                List {
                    id: random_uuid(),
                    name: shown_name.to_string(),
                    sort_order: None,
                    tasks,
                    shared_id: None,
                    shared: None,
                    reminders: None,
                    sharing: None,
                    unavailable: None,
                    ..Default::default()
                },
            ));
            push_notice(json!({
                "message": format!(
                    "“{shown_name}” is full. {} in a list of your own next to it.",
                    if n == 1 {
                        "The item you added is".to_string()
                    } else {
                        format!("The {n} items you added are")
                    }
                )
            }));
        }
        if merged.content.is_none() {
            let _ = crate::recovery::keep(dir, &acc.id, local_list, now);
            push_notice(json!({
                "message": format!(
                    "Your changes to “{shown_name}” couldn’t be combined with the others’. Your version is in Recovery copies."
                )
            }));
        }
    }

    true
}

fn emit_post_merge_notices(
    ctx: &ShareCtx<'_>,
    info: &PostMergeNoticeCtx<'_>,
    list: &List,
    clean: &Value,
) {
    let dir = ctx.dir;
    let acc = ctx.acc;
    let now = ctx.now;
    let snapshot = info.snapshot;
    let sid = info.sid;
    let prev_copy = info.prev_copy;
    let prev_tasks = info.prev_tasks;
    let clash_entries = info.clash_entries;
    let shown_name = info.shown_name;
    // Text of this device's that a newer edit made elsewhere replaced: it waits in Recently deleted, and the
    // person is told (shared-lists.js ownReplaced). A clash this device found itself has been said already.
    if let (Some(prev), Some((local, _))) = (prev_copy, snapshot.lists.get(sid)) {
        let had: HashSet<&str> = prev
            .get("trash")
            .and_then(|t| t.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|e| {
                        e.get("entity")
                            .and_then(|x| x.get("id"))
                            .and_then(|v| v.as_str())
                    })
                    .collect()
            })
            .unwrap_or_default();
        let arrived: Vec<String> = clean
            .get("trash")
            .and_then(|t| t.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|e| {
                        let rep = e.get("replaced")?;
                        let eid = e.get("entity")?.get("id")?.as_str()?;
                        if had.contains(eid) || clash_entries.contains(eid) {
                            return None;
                        }
                        let item = rep.get("id")?.as_str()?;
                        let field = rep.get("field")?.as_str()?;
                        let lost = e.get("entity")?.get(field)?.as_str()?;
                        let mine = local.tasks.iter().find(|t| t.id == item)?;
                        let wrote = if field == "title" {
                            &mine.title
                        } else {
                            &mine.details
                        };
                        (wrote == lost && !lost.trim().is_empty()).then(|| eid.to_string())
                    })
                    .collect()
            })
            .unwrap_or_default();
        if let Some(first) = arrived.first() {
            push_notice(json!({
                "message": format!("Your edit in “{shown_name}” was replaced by a newer one. You can get it back."),
                "replaced": first,
            }));
        }
    }
    // A change that takes away more than the list's trash can hold: the copy from before it is kept first.
    if let Some(prev) = prev_copy {
        let stays: HashSet<&str> = clean
            .get("tasks")
            .and_then(|t| t.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|x| x.get("id").and_then(|v| v.as_str()))
                    .collect()
            })
            .unwrap_or_default();
        if prev_tasks
            .iter()
            .filter(|id| !stays.contains(id.as_str()))
            .count()
            > noticas_core::model::TRASH_LIMIT
        {
            if let Ok(tasks) =
                serde_json::from_value::<Vec<Item>>(prev.get("tasks").cloned().unwrap_or(Value::Null))
            {
                let mut before = list.clone();
                before.tasks = tasks;
                let _ = crate::recovery::keep(dir, &acc.id, &before, now);
            }
            push_notice(json!({
                "message": format!("Many items were removed from “{shown_name}”. A copy from before is in Recovery copies.")
            }));
        }
    }
}

fn reconcile_hydration_outcomes(
    ctx: &RemoteCtx<'_>,
    store: &mut LocalStore,
    cat_state: CategoryHydrationState,
    mut list_state: ListHydrationState,
) -> (bool, HashSet<String>) {
    let acc = ctx.acc;
    let client = ctx.client;
    let token = ctx.token;
    let mut workspace_dirty = cat_state.workspace_dirty || list_state.workspace_dirty;

    if !list_state.shown_trash.is_empty() {
        let shown: HashSet<&str> = list_state
            .shown_trash
            .iter()
            .map(|(sid, _)| sid.as_str())
            .collect();
        let mut trash: Vec<TrashEntry> = store
            .workspace
            .trash
            .iter()
            .filter(|e| e.shared.as_deref().is_none_or(|sid| !shown.contains(sid)))
            .cloned()
            .collect();
        for (_, entries) in &list_state.shown_trash {
            trash.extend(entries.iter().cloned());
        }
        trash.sort_by_key(|e| e.deleted.unwrap_or(0));
        if trash != store.workspace.trash {
            store.workspace.trash = trash;
            workspace_dirty = true;
        }
    }
    for (next_to, beside) in list_state.beside_lists {
        if let Some(cat) = store
            .workspace
            .categories
            .iter_mut()
            .find(|c| c.lists.iter().any(|l| l.id == next_to))
        {
            let at = cat
                .lists
                .iter()
                .position(|l| l.id == next_to)
                .map_or(cat.lists.len(), |i| i + 1);
            cat.lists.insert(at, beside);
            workspace_dirty = true;
        }
    }
    for (name, titles) in &list_state.deleted_by_owner {
        let message = match moved_into(&store.workspace, name, titles) {
            Some(category) => Some(format!(
                "“{name}” moved into “{category}”, which is shared with you too."
            )),
            None => gone_message(name, false, "list_deleted", "", false),
        };
        if let Some(msg) = message {
            push_notice(json!({ "message": msg, "copies": false }));
        }
    }
    if !list_state.gone_lists.is_empty() {
        for cat in &mut store.workspace.categories {
            cat.lists.retain(|l| {
                let gone = list_state.gone_lists.contains(&l.id);
                if gone {
                    if let Some(sid) = &l.shared_id {
                        store.shared_lists.remove(sid);
                        store
                            .workspace
                            .trash
                            .retain(|e| e.shared.as_deref() != Some(sid.as_str()));
                    }
                }
                !gone
            });
        }
        workspace_dirty = true;
    }

    for sid in list_state.needs_rotation_after_handover {
        if rotate_shared_list_key(ctx, store, &sid, &[]).is_ok() {
            workspace_dirty = true;
            list_state.confirmed_lists.remove(&sid);
        }
    }
    for (sid, removed) in list_state.list_rotations {
        if rotate_shared_list_key(ctx, store, &sid, &removed).is_ok() {
            workspace_dirty = true;
            list_state.confirmed_lists.remove(&sid);
        }
    }
    for sc_id in cat_state.gone_categories {
        workspace_dirty |= category_lost(client, token, store, acc, &sc_id);
    }
    for (sc_id, removed) in cat_state.category_rotations {
        if rotate_shared_category_key(ctx, store, &sc_id, &removed).is_ok() {
            workspace_dirty = true;
            if let Some(cat) = find_cat_by_shared_id(&store.workspace, &sc_id) {
                for l in &cat.lists {
                    if let Some(ref sid) = l.shared_id {
                        list_state.confirmed_lists.remove(sid);
                    }
                }
            }
        }
    }

    (workspace_dirty, list_state.confirmed_lists)
}
