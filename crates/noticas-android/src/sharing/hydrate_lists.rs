use super::handover::follow_handovers;
use super::hydrate::{emit_post_merge_notices, shared_trash_entries, show_shared_content};
use super::hydrate_categories::CategoryHydrationState;
use super::rotation::{removing_ids, rotation_may_run};
use super::{
    gone_message, list_pin, open_my_list_grant, push_notice, LocalSharedSnapshot, ShareCtx,
    MAX_CAS_RETRIES,
};
use crate::LocalStore;
use noticas_core::model::{in_shared_category, Item, List, TrashEntry, Workspace};
use noticas_core::seeded::random_uuid;
use noticas_core::shared_crypto::{decrypt_shared_list, export_list_key, import_list_key};
use noticas_core::shared_list::{merge_shared_list, read_shared_list, stamp_shared_list};
use noticas_remote::{
    cas_save_shared_list, decrypt_and_read_list_row, CasSaveParams, CasSaveResult, SharedListRow,
    SharedPin,
};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use zeroize::Zeroizing;

pub(super) struct ListHydrationState {
    pub(super) needs_rotation_after_handover: Vec<String>,
    pub(super) list_rotations: Vec<(String, Vec<String>)>,
    pub(super) gone_lists: Vec<String>,
    pub(super) beside_lists: Vec<(String, List)>,
    pub(super) shown_trash: Vec<(String, Vec<TrashEntry>)>,
    /// Lists shared with this person that were deleted for everyone: the name and the tasks' titles.
    pub(super) deleted_by_owner: Vec<(String, Vec<String>)>,
    pub(super) confirmed_lists: HashSet<String>,
    pub(super) workspace_dirty: bool,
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

pub(super) struct PostMergeNoticeCtx<'a> {
    pub(super) snapshot: &'a LocalSharedSnapshot,
    pub(super) sid: &'a str,
    pub(super) prev_copy: &'a Option<Value>,
    pub(super) prev_tasks: &'a [String],
    pub(super) clash_entries: &'a HashSet<String>,
    pub(super) shown_name: &'a str,
}

pub(super) fn hydrate_shared_lists(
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

