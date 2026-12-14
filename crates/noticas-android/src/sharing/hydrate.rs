use super::handover::follow_handovers;
use super::rotation::{
    removing_ids, rotate_shared_category_key, rotate_shared_list_key, rotation_may_run,
};
use super::{
    copy_task_images, find_cat_by_shared_id, gone_message, open_account_key_bundle,
    open_category_grant_for_acc, open_my_list_grant, own_reminders_map, push_notice,
    AccountKeyBundle, LocalSharedSnapshot, MAX_CAS_RETRIES, MAX_LISTS_PER_CATEGORY,
};
use crate::http::SupabaseClient;
use crate::{AccountState, LocalStore};
use noticas_core::model::{in_shared_category, is_shared_category, Item, List, TrashEntry};
use noticas_core::seeded::random_uuid;
use noticas_core::shared_crypto::{
    category_list_id, decrypt_shared_category, decrypt_shared_list, encrypt_shared_category,
    encrypt_shared_list, export_list_key, import_list_key, new_list_key, open_list_grant,
    GrantKind, GrantSubject,
};
use noticas_core::shared_list::{
    merge_shared_list, read_shared_category, read_shared_list, shared_list_fits, stamp_shared_list,
};
use noticas_remote::{check_cas_rpc, is_category_limit_error, CasSaveResult};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use zeroize::Zeroizing;

fn fetch_category_rows(
    client: &SupabaseClient,
    token: &str,
    sc_id: &str,
) -> Option<HashMap<String, bool>> {
    let q = format!(
        "/rest/v1/noticas_shared_lists?category_id=eq.{sc_id}&select=id,epoch,revision,deleted_at"
    );
    match client.rest_get(token, &q) {
        Ok(Value::Array(arr)) => Some(
            arr.into_iter()
                .filter_map(|r| {
                    let id = r.get("id").and_then(|v| v.as_str())?.to_string();
                    let is_deleted = r.get("deleted_at").is_some_and(|v| !v.is_null());
                    Some((id, is_deleted))
                })
                .collect(),
        ),
        _ => None,
    }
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
    let cat = store.workspace.categories.remove(index);
    let owner = cat
        .shared_category
        .as_ref()
        .and_then(|p| p.get("owner"))
        .and_then(|v| v.as_str())
        == Some(acc.id.as_str());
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
    list.kind = content
        .get("kind")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    if let Some(tv) = content.get("tasks") {
        if let Ok(mut tasks) = serde_json::from_value::<Vec<Item>>(tv.clone()) {
            if let Some(ref rems) = list.reminders {
                for t in &mut tasks {
                    if let Some(rv) = rems.get(&t.id) {
                        if let Ok(r) = serde_json::from_value(rv.clone()) {
                            t.reminder = Some(r);
                        }
                    }
                }
            }
            list.tasks = tasks;
        }
    }
    list.unavailable = None;
}

#[allow(clippy::too_many_arguments)]
pub fn hydrate_and_sync_shared(
    dir: &Path,
    acc: &AccountState,
    ws_key: &[u8; 32],
    client: &SupabaseClient,
    token: &str,
    store: &mut LocalStore,
    snapshot: &LocalSharedSnapshot,
    now: i64,
) -> bool {
    hydrate_and_sync_shared_with_confirmed(dir, acc, ws_key, client, token, store, snapshot, now).0
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn hydrate_and_sync_shared_with_confirmed(
    dir: &Path,
    acc: &AccountState,
    ws_key: &[u8; 32],
    client: &SupabaseClient,
    token: &str,
    store: &mut LocalStore,
    snapshot: &LocalSharedSnapshot,
    now: i64,
) -> (bool, HashSet<String>) {
    let Ok(keys) = open_account_key_bundle(acc, ws_key) else {
        return (false, HashSet::new());
    };

    // Pass 1: Hydrate and propagate edits for shared categories
    let cat_state = hydrate_shared_categories(dir, acc, &keys, client, token, store, snapshot, now);

    // Pass 2: Fetch list directory & hydrate/3-way-merge all shared lists
    let list_state = hydrate_shared_lists(
        dir,
        acc,
        &keys,
        client,
        token,
        store,
        snapshot,
        &cat_state.cat_list_keys,
        &cat_state.cat_epochs,
        now,
    );

    // Pass 3: Reconcile trash, overflow/beside lists, gone lists/categories, and key rotations
    reconcile_hydration_outcomes(acc, &keys, client, token, store, cat_state, list_state, now)
}

struct CategoryHydrationState {
    cat_list_keys: HashMap<String, HashMap<String, String>>,
    cat_epochs: HashMap<String, i64>,
    category_rotations: Vec<(String, Vec<String>)>,
    gone_categories: Vec<String>,
    workspace_dirty: bool,
}

#[allow(clippy::too_many_arguments)]
fn hydrate_shared_categories(
    dir: &Path,
    acc: &AccountState,
    keys: &AccountKeyBundle,
    client: &SupabaseClient,
    token: &str,
    store: &mut LocalStore,
    snapshot: &LocalSharedSnapshot,
    now: i64,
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
            dir,
            acc,
            keys,
            client,
            token,
            store,
            snapshot,
            &sc_id,
            now,
            &mut state,
        );
    }
    state
}

#[allow(clippy::too_many_arguments)]
fn hydrate_single_shared_category(
    dir: &Path,
    acc: &AccountState,
    keys: &AccountKeyBundle,
    client: &SupabaseClient,
    token: &str,
    store: &mut LocalStore,
    snapshot: &LocalSharedSnapshot,
    sc_id: &str,
    now: i64,
    state: &mut CategoryHydrationState,
) {
    let Some(cat_idx) = store
        .workspace
        .categories
        .iter()
        .position(|c| c.shared_category_id.as_deref() == Some(sc_id))
    else {
        return;
    };
    let Some(pin) = store.workspace.categories[cat_idx].shared_category.clone() else {
        return;
    };
    let crow_q = format!(
        "/rest/v1/noticas_shared_categories?id=eq.{sc_id}&select=id,owner_id,epoch,revision,generation,ciphertext,rotation_due"
    );
    let mrow_q = format!(
        "/rest/v1/noticas_category_members?category_id=eq.{sc_id}&user_id=eq.{}&select=category_id,user_id,epoch,role,wrapped_key,signature,accepted_at",
        acc.id
    );
    let (Ok(Value::Array(crows)), Ok(Value::Array(mrows))) =
        (client.rest_get(token, &crow_q), client.rest_get(token, &mrow_q))
    else {
        return;
    };
    let (Some(crow), Some(mrow)) = (crows.first(), mrows.first()) else {
        // The server answered with no row or no grant: the category is gone for this account, deleted or
        // this account taken out of it (shared-categories.js refresh → lost).
        state.gone_categories.push(sc_id.to_string());
        return;
    };

    let mut epoch = crow.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1);
    let mut floor = pin.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1);
    let owner = pin.get("owner").and_then(|v| v.as_str()).unwrap_or("");
    // Someone went from a category of this account's (the server marks it), or the record says someone is to
    // be removed: it gets a new key, with them left out (shared-categories.js considerRotation).
    if owner == acc.id {
        let removed = removing_ids(&pin);
        let due = crow.get("rotation_due").and_then(|v| v.as_bool()) == Some(true)
            || !removed.is_empty();
        if due && rotation_may_run(sc_id, now) {
            state.category_rotations.push((sc_id.to_string(), removed));
        }
    }
    let skey = pin.get("signingKey").and_then(|v| v.as_str()).unwrap_or("");
    let role = mrow.get("role").and_then(|v| v.as_str()).unwrap_or("editor");
    let wk = mrow
        .get("wrapped_key")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let sig = mrow.get("signature").and_then(|v| v.as_str()).unwrap_or("");
    let subj = GrantSubject {
        list_id: sc_id,
        epoch: mrow.get("epoch").and_then(|v| v.as_i64()).unwrap_or(epoch),
        owner_id: owner,
        recipient_id: &acc.id,
        recipient_public_key: &keys.public_key,
        role,
        kind: GrantKind::Category,
    };
    let Ok((mut ckey, _, _)) = open_list_grant(&keys.private_key, skey, wk, sig, floor, &subj)
    else {
        return;
    };
    if epoch > floor {
        if let Some(p) = store.workspace.categories[cat_idx]
            .shared_category
            .as_mut()
            .and_then(|v| v.as_object_mut())
        {
            p.insert("epoch".to_string(), Value::from(epoch));
            state.workspace_dirty = true;
        }
        floor = epoch;
    }
    state.cat_epochs.insert(sc_id.to_string(), epoch);
    let mut rev = crow
        .get("revision")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let mut gen = crow.get("generation").and_then(|v| v.as_u64()).unwrap_or(1);
    let ct = crow.get("ciphertext").and_then(|v| v.as_str()).unwrap_or("");
    let Ok((raw, dec_gen)) = decrypt_shared_category(&ckey, sc_id, &rev, epoch, ct, floor) else {
        return;
    };
    gen = gen.max(dec_gen);
    let Ok(mut clean) = read_shared_category(&raw) else {
        return;
    };

    // Fetch all list rows for this category (live and soft-deleted) before promoting local lists so a
    // soft-deleted row from the past 30 days is never collided with.
    let (mut cat_rows, cat_rows_ok) = match fetch_category_rows(client, token, sc_id) {
        Some(m) => (m, true),
        None => (HashMap::new(), false),
    };

    let mut had_cat_edits = false;
    let mut cat_save_failed = false;
    let mut nl007_orig_ids: HashSet<String> = HashSet::new();

    // Propagate local shared-category rename/icon/order or newly added lists
    if let Some((loc_name, loc_icon, _loc_order, new_own_lists)) = snapshot.categories.get(sc_id) {
        let cat_edit_res = sync_and_promote_category_edits(
            dir,
            acc,
            keys,
            client,
            token,
            store,
            cat_idx,
            sc_id,
            owner,
            skey,
            loc_name,
            loc_icon.as_deref(),
            new_own_lists,
            cat_rows_ok,
            &mut cat_rows,
            &mut ckey,
            &mut epoch,
            &mut floor,
            &mut rev,
            &mut gen,
            &mut clean,
            now,
            state,
        );
        had_cat_edits = cat_edit_res.had_cat_edits;
        cat_save_failed = cat_edit_res.cat_save_failed;
        nl007_orig_ids = cat_edit_res.nl007_orig_ids;
    }

    reconcile_category_pointers(
        store,
        cat_idx,
        sc_id,
        owner,
        skey,
        &clean,
        &cat_rows,
        had_cat_edits,
        cat_save_failed,
        &nl007_orig_ids,
        now,
        state,
    );
    let _ = (rev, gen);
}

struct CategoryEditResult {
    had_cat_edits: bool,
    cat_save_failed: bool,
    nl007_orig_ids: HashSet<String>,
}

#[allow(clippy::too_many_arguments)]
fn sync_and_promote_category_edits(
    dir: &Path,
    acc: &AccountState,
    keys: &AccountKeyBundle,
    client: &SupabaseClient,
    token: &str,
    store: &mut LocalStore,
    cat_idx: usize,
    sc_id: &str,
    owner: &str,
    skey: &str,
    loc_name: &str,
    loc_icon: Option<&str>,
    new_own_lists: &[List],
    cat_rows_ok: bool,
    cat_rows: &mut HashMap<String, bool>,
    ckey: &mut Zeroizing<[u8; 32]>,
    epoch: &mut i64,
    floor: &mut i64,
    rev: &mut String,
    gen: &mut u64,
    clean: &mut Value,
    now: i64,
    state: &mut CategoryHydrationState,
) -> CategoryEditResult {
    let prev_cached = store.shared_categories.get(sc_id).cloned();
    let prev_name = prev_cached
        .as_ref()
        .and_then(|v| v.get("name"))
        .and_then(|v| v.as_str());
    let prev_icon = prev_cached
        .as_ref()
        .and_then(|v| v.get("icon"))
        .and_then(|v| v.as_str());
    let mut final_promoted: Vec<(String, String, Value, Zeroizing<[u8; 32]>, List)> = Vec::new();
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

        // Promote newly added personal lists or retry already-recorded entries missing server list rows.
        let mut promoted_lists: Vec<(String, String, Value, Zeroizing<[u8; 32]>, List)> =
            Vec::new();
        if cat_rows_ok {
            for own_list in new_own_lists {
                let Some(sid) =
                    pick_promoted_category_list_id(sc_id, &own_list.id, &trial, cat_rows)
                else {
                    continue;
                };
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
                        arr.push(json!({
                            "id": sid,
                            "at": now,
                            "keys": { ep_str: nk_str }
                        }));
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
        let Ok(nct) = encrypt_shared_category(ckey, sc_id, &nrev, ngen, *epoch, &trial) else {
            cat_save_failed = true;
            break;
        };
        match check_cas_rpc(client.rpc(
            token,
            "noticas_save_shared_category",
            &json!({
                "p_id": sc_id,
                "p_expected_revision": *rev,
                "p_new_revision": nrev,
                "p_epoch": *epoch,
                "p_ciphertext": nct,
            }),
        )) {
            Ok(CasSaveResult::Saved) => {
                *clean = trial;
                *rev = nrev;
                *gen = ngen;
                final_promoted = promoted_lists;
                break;
            }
            Ok(CasSaveResult::Conflict(saved)) => {
                if attempt + 1 >= MAX_CAS_RETRIES {
                    cat_save_failed = true;
                    break;
                }
                let new_ep = saved.get("epoch").and_then(|v| v.as_i64()).unwrap_or(*epoch);
                let new_rev = saved
                    .get("revision")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let new_gen = saved
                    .get("generation")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(*gen);
                let new_ct = saved
                    .get("ciphertext")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                if new_ep > *epoch {
                    let Some((nk, _)) = open_category_grant_for_acc(
                        acc, keys, client, token, sc_id, owner, skey, *floor, new_ep,
                    ) else {
                        cat_save_failed = true;
                        break;
                    };
                    *ckey = nk;
                    *epoch = new_ep;
                    *floor = new_ep;
                    state.cat_epochs.insert(sc_id.to_string(), *epoch);
                    if let Some(p) = store.workspace.categories[cat_idx]
                        .shared_category
                        .as_mut()
                        .and_then(|v| v.as_object_mut())
                    {
                        p.insert("epoch".to_string(), Value::from(*epoch));
                        state.workspace_dirty = true;
                    }
                }
                let Ok((sraw, sdec_gen)) =
                    decrypt_shared_category(ckey, sc_id, &new_rev, *epoch, new_ct, *floor)
                else {
                    cat_save_failed = true;
                    break;
                };
                let Ok(sclean) = read_shared_category(&sraw) else {
                    cat_save_failed = true;
                    break;
                };
                *clean = sclean;
                *rev = new_rev;
                *gen = new_gen.max(sdec_gen);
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
                        slot.shared = Some(json!({
                            "category": sc_id,
                            "owner": owner,
                            "signingKey": skey,
                            "epoch": 1,
                        }));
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

#[allow(clippy::too_many_arguments)]
fn reconcile_category_pointers(
    store: &mut LocalStore,
    cat_idx: usize,
    sc_id: &str,
    owner: &str,
    skey: &str,
    clean: &Value,
    cat_rows: &HashMap<String, bool>,
    had_cat_edits: bool,
    cat_save_failed: bool,
    nl007_orig_ids: &HashSet<String>,
    now: i64,
    state: &mut CategoryHydrationState,
) {
    let live_cat_rows: HashSet<String> = cat_rows
        .iter()
        .filter_map(|(id, is_deleted)| (!*is_deleted).then(|| id.clone()))
        .collect();

    if !cat_save_failed || !had_cat_edits {
        store.shared_categories.insert(sc_id.to_string(), clean.clone());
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
                    if !live_cat_rows.is_empty() && !live_cat_rows.contains(lid) {
                        continue;
                    }
                    let ptr = existing.remove(lid).unwrap_or_else(|| {
                        state.workspace_dirty = true;
                        List {
                            id: random_uuid(),
                            name: "Shared list".to_string(),
                            kind: None,
                            sort_order: None,
                            tasks: Vec::new(),
                            shared_id: Some(lid.to_string()),
                            shared: Some(json!({
                                "category": sc_id,
                                "owner": owner,
                                "signingKey": skey,
                                "epoch": 1,
                            })),
                            reminders: None,
                            sharing: None,
                            unavailable: None,
                            ..Default::default()
                        }
                    });
                    cat.lists.push(ptr);
                }
            }
            // Preserve any unpromoted local lists up to the category cap; overflow lists are set aside cleanly.
            for l in remaining_own {
                if !nl007_orig_ids.contains(&l.id) && cat.lists.len() < MAX_LISTS_PER_CATEGORY {
                    cat.lists.push(l);
                } else {
                    aside_lists.push(l);
                }
            }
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
    confirmed_lists: HashSet<String>,
    workspace_dirty: bool,
}

#[allow(clippy::too_many_arguments)]
fn hydrate_shared_lists(
    dir: &Path,
    acc: &AccountState,
    keys: &AccountKeyBundle,
    client: &SupabaseClient,
    token: &str,
    store: &mut LocalStore,
    snapshot: &LocalSharedSnapshot,
    cat_list_keys: &HashMap<String, HashMap<String, String>>,
    cat_epochs: &HashMap<String, i64>,
    now: i64,
) -> ListHydrationState {
    let mut state = ListHydrationState {
        needs_rotation_after_handover: Vec::new(),
        list_rotations: Vec::new(),
        gone_lists: Vec::new(),
        beside_lists: Vec::new(),
        shown_trash: Vec::new(),
        confirmed_lists: HashSet::new(),
        workspace_dirty: false,
    };

    // One look at every shared list this account can open: its owner, key epoch, revision and whether its key is
    // due for a change, without contents (shared-lists.js fetchHeads). A list's contents are read only when its
    // revision or epoch moved, or this device has changes to send. Unanswered, each list is read on its own.
    let heads: Option<HashMap<String, Value>> = match client.rest_get(
        token,
        "/rest/v1/noticas_shared_lists?select=id,owner_id,epoch,revision,rotation_due",
    ) {
        Ok(Value::Array(rows)) => Some(
            rows.into_iter()
                .filter_map(|r| Some((r.get("id")?.as_str()?.to_string(), r)))
                .collect(),
        ),
        _ => None,
    };

    for cat in &mut store.workspace.categories {
        let cat_id = cat.id.clone();
        for list in &mut cat.lists {
            hydrate_single_shared_list(
                dir,
                acc,
                keys,
                client,
                token,
                &mut store.shared_lists,
                snapshot,
                cat_list_keys,
                cat_epochs,
                &heads,
                &cat_id,
                list,
                now,
                &mut state,
            );
        }
    }

    state
}

#[allow(clippy::too_many_arguments)]
fn hydrate_single_shared_list(
    dir: &Path,
    acc: &AccountState,
    keys: &AccountKeyBundle,
    client: &SupabaseClient,
    token: &str,
    shared_lists: &mut HashMap<String, Value>,
    snapshot: &LocalSharedSnapshot,
    cat_list_keys: &HashMap<String, HashMap<String, String>>,
    cat_epochs: &HashMap<String, i64>,
    heads: &Option<HashMap<String, Value>>,
    cat_id: &str,
    list: &mut List,
    now: i64,
    state: &mut ListHydrationState,
) {
    let (Some(sid), Some(mut pin)) = (list.shared_id.clone(), list.shared.clone()) else {
        return;
    };
    let list_q = format!(
        "/rest/v1/noticas_shared_lists?id=eq.{sid}&select=id,owner_id,epoch,revision,generation,ciphertext,rotation_due"
    );
    let lrows: Vec<Value> = match heads {
        Some(h) => h.get(&sid).cloned().into_iter().collect(),
        None => match client.rest_get(token, &list_q) {
            Ok(Value::Array(rows)) => rows,
            _ => return,
        },
    };
    let Some(lrow) = lrows.first() else {
        handle_gone_shared_list(
            dir,
            acc,
            client,
            token,
            shared_lists,
            snapshot,
            list,
            &sid,
            &pin,
            now,
            state,
        );
        return;
    };

    let epoch = lrow.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1);
    let row_owner = lrow.get("owner_id").and_then(|v| v.as_str()).unwrap_or("");
    let in_cat = in_shared_category(list);
    // Someone went from a list of this account's (the server marks it), or the record says someone is to be
    // removed: it gets a new key with them left out, so they can't read what is written from now on
    // (shared-lists.js considerRotation). A list in a shared category changes key with its category.
    if !in_cat
        && row_owner == acc.id
        && pin.get("owner").and_then(|v| v.as_str()) == Some(acc.id.as_str())
    {
        let removed = removing_ids(&pin);
        let due = lrow.get("rotation_due").and_then(|v| v.as_bool()) == Some(true)
            || !removed.is_empty();
        if due && rotation_may_run(&sid, now) {
            state.list_rotations.push((sid.clone(), removed));
        }
    }

    if !in_cat
        && !apply_list_handover(
            acc,
            client,
            token,
            &sid,
            row_owner,
            epoch,
            &mut pin,
            list,
            state,
        )
    {
        return;
    }

    let floor = if in_cat {
        1
    } else {
        pin.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1)
    };

    // Nothing moved since this device last read the list, and it has nothing to send: its last copy stands,
    // with no grant, download or decrypt.
    let head_rev = lrow.get("revision").and_then(|v| v.as_str()).unwrap_or("");
    let resave = in_cat && {
        let sc_id = pin.get("category").and_then(|v| v.as_str()).unwrap_or("");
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
    let full_row: Value;
    let lrow: &Value = if heads.is_some() {
        match client.rest_get(token, &list_q) {
            Ok(Value::Array(rows)) if !rows.is_empty() => {
                full_row = rows.into_iter().next().unwrap_or(Value::Null);
                &full_row
            }
            _ => return,
        }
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
    } else if let Some((k, g_epoch, role)) =
        open_my_list_grant(acc, keys, client, token, &sid, &pin, epoch)
    {
        lkey = Some(k);
        my_role = role.clone();
        if g_epoch > floor {
            if let Some(obj) = pin.as_object_mut() {
                obj.insert("epoch".to_string(), Value::from(g_epoch));
                list.shared = Some(pin.clone());
                state.workspace_dirty = true;
            }
        }
        let is_viewer = role == "viewer";
        let was_viewer = pin.get("viewer").and_then(|v| v.as_bool()).unwrap_or(false);
        if is_viewer != was_viewer {
            if let Some(obj) = pin.as_object_mut() {
                if is_viewer {
                    obj.insert("viewer".to_string(), Value::Bool(true));
                } else {
                    obj.remove("viewer");
                }
                list.shared = Some(pin.clone());
                state.workspace_dirty = true;
            }
        }
    }

    let Some(k) = lkey else {
        list.unavailable = Some("grant".to_string());
        return;
    };

    let mut rev = lrow
        .get("revision")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let ct = lrow.get("ciphertext").and_then(|v| v.as_str()).unwrap_or("");
    let gen = lrow.get("generation").and_then(|v| v.as_u64()).unwrap_or(1);
    let mut floor = floor;
    let mut row_epoch = epoch;
    let Ok((raw, dec_gen)) = decrypt_shared_list(&k, &sid, &rev, row_epoch, ct, floor) else {
        list.unavailable = Some("decrypt".to_string());
        return;
    };
    let mut cur_gen = gen.max(dec_gen);
    let Ok(mut clean) = read_shared_list(&raw, now) else {
        list.unavailable = Some("invalid".to_string());
        return;
    };
    let mut synced_rev = rev.clone();

    // Determine save key/epoch (if list is in a shared category at a higher epoch, save under category epoch)
    let (mut save_epoch, mut save_key) = if in_cat {
        let sc_id = pin.get("category").and_then(|v| v.as_str()).unwrap_or("");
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
    let mut clash_entries: HashSet<String> = HashSet::new();
    let can_write = my_role != "viewer";

    if can_write {
        if let (Some(prev), Some((local_list, local_trash))) = (prev_content, snapshot.lists.get(&sid))
        {
            let ok = merge_and_save_shared_list(
                dir,
                acc,
                keys,
                client,
                token,
                cat_list_keys,
                in_cat,
                &sid,
                &k,
                prev,
                local_list,
                local_trash,
                &shown_name,
                &mut pin,
                list,
                &mut floor,
                &mut row_epoch,
                &mut rev,
                &mut synced_rev,
                &mut cur_gen,
                &mut save_epoch,
                &mut save_key,
                &mut clean,
                &mut clash_entries,
                now,
                state,
            );
            if !ok {
                // Leave store.shared_lists and list.tasks untouched so local edits retry cleanly next sync.
                return;
            }
        }
    }

    emit_post_merge_notices(
        dir,
        acc,
        snapshot,
        &sid,
        &prev_copy,
        &prev_tasks,
        &clash_entries,
        &shown_name,
        list,
        &clean,
        now,
    );

    state
        .shown_trash
        .push((sid.clone(), shared_trash_entries(&clean, cat_id, &list.id, &sid)));
    // A list saved here under a newer epoch than the server's head is read again next time.
    shared_lists.insert(
        sid.clone(),
        json!({
            "content": clean,
            "key": export_list_key(&save_key),
            "epoch": save_epoch,
            "revision": if save_epoch == row_epoch { synced_rev } else { String::new() },
        }),
    );
    show_shared_content(list, &clean);
    state.confirmed_lists.insert(sid);
}

#[allow(clippy::too_many_arguments)]
fn handle_gone_shared_list(
    dir: &Path,
    acc: &AccountState,
    client: &SupabaseClient,
    token: &str,
    shared_lists: &HashMap<String, Value>,
    snapshot: &LocalSharedSnapshot,
    list: &mut List,
    sid: &str,
    pin: &Value,
    now: i64,
    state: &mut ListHydrationState,
) {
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
    let own = pin.get("owner").and_then(|v| v.as_str()) == Some(acc.id.as_str());
    let taker = pin
        .get("members")
        .and_then(|m| m.as_array())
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
    if let Some(msg) = gone_message(&list.name, own, reason, &taker, kept) {
        push_notice(json!({ "message": msg, "copies": kept }));
    }
    state.gone_lists.push(list.id.clone());
}

#[allow(clippy::too_many_arguments)]
fn apply_list_handover(
    acc: &AccountState,
    client: &SupabaseClient,
    token: &str,
    sid: &str,
    row_owner: &str,
    epoch: i64,
    pin: &mut Value,
    list: &mut List,
    state: &mut ListHydrationState,
) -> bool {
    let pinned_owner = pin.get("owner").and_then(|v| v.as_str()).unwrap_or("");
    if row_owner.is_empty() || row_owner == pinned_owner {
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
        if let Some(obj) = new_pin.as_object_mut() {
            obj.insert("members".to_string(), Value::Array(filtered));
            obj.remove("email");
            obj.remove("viewer");
        }
        if new_pin
            .get("handedOver")
            .and_then(|h| h.get("epoch"))
            .and_then(|v| v.as_i64())
            .is_some_and(|he| epoch <= he)
        {
            state.needs_rotation_after_handover.push(sid.to_string());
        }
    } else if let Some(heir) = members.iter().find(|m| m.id == row_owner) {
        if let Some(obj) = new_pin.as_object_mut() {
            obj.insert("email".to_string(), Value::String(heir.email.clone()));
            obj.remove("members");
        }
    }
    *pin = new_pin.clone();
    list.shared = Some(new_pin);
    state.workspace_dirty = true;
    true
}

#[allow(clippy::too_many_arguments)]
fn merge_and_save_shared_list(
    dir: &Path,
    acc: &AccountState,
    keys: &AccountKeyBundle,
    client: &SupabaseClient,
    token: &str,
    cat_list_keys: &HashMap<String, HashMap<String, String>>,
    in_cat: bool,
    sid: &str,
    k: &Zeroizing<[u8; 32]>,
    prev: &Value,
    local_list: &List,
    local_trash: &[TrashEntry],
    shown_name: &str,
    pin: &mut Value,
    list: &mut List,
    floor: &mut i64,
    row_epoch: &mut i64,
    rev: &mut String,
    synced_rev: &mut String,
    cur_gen: &mut u64,
    save_epoch: &mut i64,
    save_key: &mut Zeroizing<[u8; 32]>,
    clean: &mut Value,
    clash_entries: &mut HashSet<String>,
    now: i64,
    state: &mut ListHydrationState,
) -> bool {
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
            let Ok(nct) = encrypt_shared_list(save_key, sid, &nrev, ngen, *save_epoch, mc) else {
                save_succeeded = false;
                break;
            };
            match check_cas_rpc(client.rpc(
                token,
                "noticas_save_shared_list",
                &json!({
                    "p_id": sid,
                    "p_expected_revision": *rev,
                    "p_new_revision": nrev,
                    "p_epoch": *save_epoch,
                    "p_ciphertext": nct,
                }),
            )) {
                Ok(CasSaveResult::Saved) => {
                    *clean = mc.clone();
                    *synced_rev = nrev;
                    *cur_gen = ngen;
                    final_merged = Some(merged);
                    break;
                }
                Ok(CasSaveResult::Conflict(saved)) => {
                    if attempt + 1 >= MAX_CAS_RETRIES {
                        save_succeeded = false;
                        break;
                    }
                    let new_ep = saved
                        .get("epoch")
                        .and_then(|v| v.as_i64())
                        .unwrap_or(*row_epoch);
                    let new_rev = saved
                        .get("revision")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    let new_gen = saved
                        .get("generation")
                        .and_then(|v| v.as_u64())
                        .unwrap_or(*cur_gen);
                    let new_ct = saved
                        .get("ciphertext")
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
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
                        open_my_list_grant(acc, keys, client, token, sid, pin, new_ep).map(
                            |(dk, g_ep, _)| {
                                if g_ep > *floor {
                                    *floor = g_ep;
                                    if let Some(obj) = pin.as_object_mut() {
                                        obj.insert("epoch".to_string(), Value::from(g_ep));
                                        list.shared = Some(pin.clone());
                                        state.workspace_dirty = true;
                                    }
                                }
                                dk
                            },
                        )
                    };
                    let Some(dk) = dk else {
                        save_succeeded = false;
                        break;
                    };
                    let Ok((sraw, sdec_gen)) =
                        decrypt_shared_list(&dk, sid, &new_rev, new_ep, new_ct, *floor)
                    else {
                        save_succeeded = false;
                        break;
                    };
                    let Ok(sclean) = read_shared_list(&sraw, now) else {
                        save_succeeded = false;
                        break;
                    };
                    *rev = new_rev;
                    *row_epoch = new_ep;
                    *cur_gen = new_gen.max(sdec_gen);
                    *clean = sclean;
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
                    kind: list.kind.clone(),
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

#[allow(clippy::too_many_arguments)]
fn emit_post_merge_notices(
    dir: &Path,
    acc: &AccountState,
    snapshot: &LocalSharedSnapshot,
    sid: &str,
    prev_copy: &Option<Value>,
    prev_tasks: &[String],
    clash_entries: &HashSet<String>,
    shown_name: &str,
    list: &List,
    clean: &Value,
    now: i64,
) {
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

#[allow(clippy::too_many_arguments)]
fn reconcile_hydration_outcomes(
    acc: &AccountState,
    keys: &AccountKeyBundle,
    client: &SupabaseClient,
    token: &str,
    store: &mut LocalStore,
    cat_state: CategoryHydrationState,
    mut list_state: ListHydrationState,
    now: i64,
) -> (bool, HashSet<String>) {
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
        if rotate_shared_list_key(acc, keys, client, token, store, &sid, &[], now).is_ok() {
            workspace_dirty = true;
            list_state.confirmed_lists.remove(&sid);
        }
    }
    for (sid, removed) in list_state.list_rotations {
        if rotate_shared_list_key(acc, keys, client, token, store, &sid, &removed, now).is_ok() {
            workspace_dirty = true;
            list_state.confirmed_lists.remove(&sid);
        }
    }
    for sc_id in cat_state.gone_categories {
        workspace_dirty |= category_lost(client, token, store, acc, &sc_id);
    }
    for (sc_id, removed) in cat_state.category_rotations {
        if rotate_shared_category_key(acc, keys, client, token, store, &sc_id, &removed, now)
            .is_ok()
        {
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
