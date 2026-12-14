use crate::http::{HttpError, SupabaseClient};
use crate::{
    err_json, ok_board_response, sync_workspace_row, AccountState, LocalStore,
};
use noticas_core::crypto::{
    is_account_public_key, is_uuid_lower, normalize_account_email, open_account_private_key,
    open_signing_private_key, trusted_stamp,
};
use noticas_core::model::{
    in_shared_category, is_shared_category, is_shared_list, Category, Item, List, TrashEntry,
    Workspace,
};
use noticas_core::reminders::now_unix_ms;
use noticas_core::seeded::{is_starter_image, random_uuid};
use noticas_core::shared_crypto::{
    category_list_id, decrypt_shared_category, decrypt_shared_list, encrypt_shared_category,
    encrypt_shared_list, export_list_key, import_list_key, make_list_grant, make_list_handover,
    new_list_key, open_list_grant, open_list_handover, verify_list_grant, GrantKind, GrantSubject,
    HandoverMember,
};
use noticas_core::shared_list::{
    merge_shared_list, read_shared_category, read_shared_list, shared_list_fits, stamp_shared_list,
    SHARED_CATEGORY_VERSION,
};
use p256::SecretKey;
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;
use zeroize::Zeroizing;

const MAX_LISTS_PER_CATEGORY: usize = 30;
const MAX_CATEGORIES: usize = 25;
const MAX_CAS_RETRIES: usize = 5;

pub struct AccountKeyBundle {
    pub public_key: String,
    pub private_key: SecretKey,
    pub signing_public_key: String,
    pub signing_key: SecretKey,
}

pub fn open_account_key_bundle(
    acc: &AccountState,
    ws_key: &[u8; 32],
) -> Result<AccountKeyBundle, String> {
    let meta = acc
        .session
        .get("user")
        .and_then(|u| u.get("user_metadata"))
        .and_then(|v| v.as_object())
        .ok_or_else(|| "Account encryption keys are missing.".to_string())?;
    let public_key = meta
        .get("noticas_public_key")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Account public key is missing.".to_string())?
        .to_string();
    let private_enc = meta
        .get("noticas_private_key")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Account private key is missing.".to_string())?;
    let signing_public_key = meta
        .get("noticas_signing_public_key")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Account signing public key is missing.".to_string())?
        .to_string();
    let signing_enc = meta
        .get("noticas_signing_private_key")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Account signing private key is missing.".to_string())?;
    let private_key = open_account_private_key(ws_key, &public_key, private_enc)
        .map_err(|_| "Could not unlock account private key.".to_string())?;
    let signing_key = open_signing_private_key(ws_key, &signing_public_key, signing_enc)
        .map_err(|_| "Could not unlock account signing key.".to_string())?;
    Ok(AccountKeyBundle {
        public_key,
        private_key,
        signing_public_key,
        signing_key,
    })
}

pub fn format_share_http_error(err: &HttpError) -> String {
    if err.is_unreachable() {
        return "Noticas could not be reached. Check your connection and try again.".to_string();
    }
    if let Some(j) = err.json_body() {
        let code = j.get("code").and_then(|v| v.as_str()).unwrap_or("");
        let mapped = match code {
            "NL001" => Some("You have reached the limit on shared lists you can own."),
            "NL002" => Some("This shared list or category already has the maximum number of people."),
            "NL003" => Some("Too many open invites. Wait or cancel an existing invite first."),
            "NL004" => Some("You have reached the limit on shared lists you can join."),
            "NL005" => Some("Not enough room for that shared list."),
            "NL006" => Some("You have reached the limit on shared categories you can own."),
            "NL007" => Some("This shared category already has 30 lists."),
            "NL008" => Some("This shared category's deleted lists are full."),
            "NS001" => Some("The shared list changed while updating. Please try again."),
            "NS002" => Some("Could not remove shared images yet. Please try again."),
            "NS003" => Some("That person can no longer take over this list."),
            "NS005" | "22023" => Some("That invite or request is no longer open."),
            "23505" => Some("That person is already invited or on this list."),
            "42501" => Some("Only the owner can perform this action."),
            _ => None,
        };
        if let Some(m) = mapped {
            return m.to_string();
        }
        if let Some(msg) = j.get("message").and_then(|v| v.as_str()) {
            if !msg.is_empty() {
                return msg.to_string();
            }
        }
    }
    "Sharing action failed. Please try again.".to_string()
}

/// What the board says when a shared list goes from it (the web's sharedListNotice), taken by the next board
/// response as its `notices`.
/// Each is `{ "message", "copies" }`: `copies` when a recovery copy was kept, for the toast's Show.
static GONE_NOTICES: std::sync::Mutex<Vec<Value>> = std::sync::Mutex::new(Vec::new());

pub(crate) fn push_notice(n: Value) {
    if let Ok(mut v) = GONE_NOTICES.lock() {
        v.push(n);
    }
}

pub(crate) fn take_gone_notices() -> Vec<Value> {
    GONE_NOTICES.lock().map(|mut v| std::mem::take(&mut *v)).unwrap_or_default()
}

/// The web's words for a shared list that went from the board, from the server's note of why.
/// `kept` says this device's unsent changes to a list of this account's own were kept as a recovery copy.
fn gone_message(name: &str, own: bool, reason: &str, taker: &str, kept: bool) -> Option<String> {
    const KEPT: &str = " A copy with the changes this device had not sent is in Recovery copies.";
    if own {
        // A list this account owns goes from its board when someone took it over, or another of its devices
        // deleted it or took it back, which needs no word unless changes of this device's were kept.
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
        "owner_deleted" => format!("“{name}” is gone, because the person who shared it deleted their account."),
        _ => format!("You no longer have access to “{name}”."),
    })
}

pub struct LocalSharedSnapshot {
    pub lists: HashMap<String, (List, Vec<TrashEntry>)>,
    pub categories: HashMap<String, (String, Option<String>, Vec<String>, Vec<List>)>,
}

pub fn capture_local_shared_snapshot(ws: &Workspace) -> LocalSharedSnapshot {
    let mut lists = HashMap::new();
    for cat in &ws.categories {
        for list in &cat.lists {
            if let Some(ref sid) = list.shared_id {
                // As saved in the shared list itself (model.js sharedListContent): without the board's own fields,
                // and a reminder is the person's own, also on a task they deleted.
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

fn own_reminders_map(tasks: &[Item]) -> Option<Map<String, Value>> {
    let mut map = Map::new();
    for t in tasks {
        if t.done {
            continue;
        }
        if let Some(ref rem) = t.reminder {
            let mut ro = Map::new();
            ro.insert("date".to_string(), Value::String(rem.date.clone()));
            if let Some(ref tm) = rem.time {
                if !tm.is_empty() {
                    ro.insert("time".to_string(), Value::String(tm.clone()));
                }
            }
            map.insert(t.id.clone(), Value::Object(ro));
        }
    }
    if map.is_empty() {
        None
    } else {
        Some(map)
    }
}

fn strip_at_and_apply_reminders(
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
            copy.parent_id = t.parent_id.as_ref().and_then(|pid| id_map.get(pid).cloned());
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

fn collect_workspace_ids_except(ws: &Workspace, except_list_id: &str, except_shared_id: &str) -> HashSet<String> {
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

fn format_sync_row_error(e: &crate::SyncRowError) -> String {
    match e {
        crate::SyncRowError::Offline => "Check your connection and try again.".to_string(),
        crate::SyncRowError::ServerDown => "Noticas could not be reached. Try again in a moment.".to_string(),
        crate::SyncRowError::Unauthorized => "Session expired. Sign in again.".to_string(),
        crate::SyncRowError::Conflict(_) => "Resolve workspace sync conflicts before removing this shared item.".to_string(),
        crate::SyncRowError::Fatal(msg) => msg.clone(),
    }
}

fn copy_task_images(
    dir: &Path,
    client: &SupabaseClient,
    token: &str,
    tasks: &[Item],
    from_folder: &str,
    to_folder: &str,
    queue_on_quota: bool,
) -> Result<(), String> {
    for task in tasks {
        let Some(ref imgs) = task.images else { continue };
        for img in imgs {
            if is_starter_image(img) {
                continue;
            }
            let local_path = dir.join("images").join(format!("{}.bin", img.id));
            let bytes = match fs::read(&local_path) {
                Ok(b) => b,
                Err(_) => match client.download_image(token, from_folder, &img.id) {
                    Ok(Some(b)) => {
                        crate::write_atomic(&local_path, &b)?;
                        b
                    }
                    Ok(None) => continue,
                    Err(e) => return Err(format_share_http_error(&e)),
                },
            };
            match client.upload_image(token, to_folder, &img.id, &bytes) {
                Ok(()) => {}
                Err(HttpError::Status { status, ref body })
                    if queue_on_quota
                        && (status == 403 || body.to_lowercase().contains("row-level security")) =>
                {
                    // Downloaded bytes are already persisted at `local_path`; queue for personal upload retry.
                    crate::images::enqueue_owed(dir, &img.id, "")?;
                }
                Err(e) => return Err(format_share_http_error(&e)),
            }
        }
    }
    Ok(())
}

fn empty_image_folder(client: &SupabaseClient, token: &str, folder: &str) {
    if let Ok(names) = client.list_images(token, folder) {
        if !names.is_empty() {
            let paths: Vec<String> = names.into_iter().map(|n| format!("{folder}/{n}")).collect();
            let _ = client.remove_images(token, &paths);
        }
    }
}

fn find_list_by_shared_id_mut<'a>(ws: &'a mut Workspace, sid: &str) -> Option<&'a mut List> {
    for cat in &mut ws.categories {
        for list in &mut cat.lists {
            if list.shared_id.as_deref() == Some(sid) {
                return Some(list);
            }
        }
    }
    None
}

fn find_list_by_shared_id<'a>(ws: &'a Workspace, sid: &str) -> Option<&'a List> {
    for cat in &ws.categories {
        for list in &cat.lists {
            if list.shared_id.as_deref() == Some(sid) {
                return Some(list);
            }
        }
    }
    None
}

fn find_cat_by_shared_id_mut<'a>(ws: &'a mut Workspace, sc_id: &str) -> Option<&'a mut Category> {
    ws.categories
        .iter_mut()
        .find(|c| c.shared_category_id.as_deref() == Some(sc_id))
}

fn find_cat_by_shared_id<'a>(ws: &'a Workspace, sc_id: &str) -> Option<&'a Category> {
    ws.categories
        .iter()
        .find(|c| c.shared_category_id.as_deref() == Some(sc_id))
}

fn follow_handovers(
    client: &SupabaseClient,
    token: &str,
    sid: &str,
    pin: &Value,
    target_owner: &str,
) -> Option<(Value, Vec<HandoverMember>)> {
    let q = format!(
        "/rest/v1/noticas_list_handovers?list_id=eq.{sid}&select=epoch,from_owner,to_owner,payload,signature"
    );
    let Value::Array(rows) = client.rest_get(token, &q).ok()? else {
        return None;
    };
    let mut cur_owner = pin.get("owner").and_then(|v| v.as_str())?.to_string();
    let mut cur_skey = pin.get("signingKey").and_then(|v| v.as_str())?.to_string();
    let mut cur_epoch = pin.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1);
    let mut after = cur_epoch - 1;
    let mut last_handed: Option<Value> = None;
    let mut members: Vec<HandoverMember> = Vec::new();
    let mut steps = 0usize;

    while cur_owner != target_owner {
        let mut candidates: Vec<&Value> = rows
            .iter()
            .filter(|r| {
                r.get("from_owner").and_then(|v| v.as_str()) == Some(cur_owner.as_str())
                    && r.get("epoch").and_then(|v| v.as_i64()).unwrap_or(0) > after
            })
            .collect();
        candidates.sort_by_key(|r| r.get("epoch").and_then(|v| v.as_i64()).unwrap_or(0));
        let next = *candidates.first()?;
        if steps >= rows.len() {
            return None;
        }
        steps += 1;
        let payload = next.get("payload").and_then(|v| v.as_str())?;
        let signature = next.get("signature").and_then(|v| v.as_str())?;
        let next_epoch = next.get("epoch").and_then(|v| v.as_i64())?;
        let next_to = next.get("to_owner").and_then(|v| v.as_str())?;
        let handover = open_list_handover(payload, signature, sid, &cur_owner, &cur_skey).ok()?;
        if handover.epoch != next_epoch || handover.to != next_to {
            return None;
        }
        last_handed = Some(json!({
            "owner": cur_owner,
            "signingKey": cur_skey,
            "epoch": handover.epoch,
        }));
        after = handover.epoch;
        cur_owner = handover.to;
        cur_skey = handover.signing_key;
        cur_epoch = cur_epoch.max(handover.epoch);
        members = handover.members;
    }

    let mut new_pin = pin.as_object().cloned().unwrap_or_default();
    new_pin.insert("owner".to_string(), Value::String(cur_owner));
    new_pin.insert("signingKey".to_string(), Value::String(cur_skey));
    new_pin.insert("epoch".to_string(), Value::from(cur_epoch));
    if let Some(h) = last_handed {
        new_pin.insert("handedOver".to_string(), h);
    }
    Some((Value::Object(new_pin), members))
}

fn open_my_list_grant(
    acc: &AccountState,
    keys: &AccountKeyBundle,
    client: &SupabaseClient,
    token: &str,
    sid: &str,
    pin: &Value,
    expected_epoch: i64,
) -> Option<(Zeroizing<[u8; 32]>, i64, String)> {
    let grant_q = format!(
        "/rest/v1/noticas_list_members?list_id=eq.{sid}&user_id=eq.{}&select=list_id,user_id,epoch,role,wrapped_key,signature,accepted_at",
        acc.id
    );
    let Value::Array(grows) = client.rest_get(token, &grant_q).ok()? else {
        return None;
    };
    let grow = grows.first()?;
    let g_epoch = grow.get("epoch").and_then(|v| v.as_i64()).unwrap_or(expected_epoch);
    let role = grow.get("role").and_then(|v| v.as_str()).unwrap_or("editor");
    let wk = grow.get("wrapped_key").and_then(|v| v.as_str()).unwrap_or("");
    let sig = grow.get("signature").and_then(|v| v.as_str()).unwrap_or("");
    let floor = pin.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1);

    let handed = pin.get("handedOver");
    let (signer_owner, signer_key) = if handed
        .and_then(|h| h.get("epoch"))
        .and_then(|v| v.as_i64())
        == Some(g_epoch)
    {
        (
            handed
                .and_then(|h| h.get("owner"))
                .and_then(|v| v.as_str())
                .unwrap_or(""),
            handed
                .and_then(|h| h.get("signingKey"))
                .and_then(|v| v.as_str())
                .unwrap_or(""),
        )
    } else {
        (
            pin.get("owner").and_then(|v| v.as_str()).unwrap_or(""),
            pin.get("signingKey").and_then(|v| v.as_str()).unwrap_or(""),
        )
    };

    let subj = GrantSubject {
        list_id: sid,
        epoch: g_epoch,
        owner_id: signer_owner,
        recipient_id: &acc.id,
        recipient_public_key: &keys.public_key,
        role,
        kind: GrantKind::List,
    };
    let opened = open_list_grant(&keys.private_key, signer_key, wk, sig, floor, &subj).ok()?;
    if grow.get("accepted_at").is_none_or(|v| v.is_null()) {
        let _ = client.rpc(
            token,
            "noticas_respond_to_invite",
            &json!({ "p_list_id": sid, "p_accept": true }),
        );
    }
    Some(opened)
}

// How long a change of key that didn't go through waits before a sync tries it again (shared-lists.js ROTATE_AGAIN).
const ROTATE_AGAIN_MS: i64 = 10_000;
static LAST_ROTATION: std::sync::Mutex<Option<HashMap<String, i64>>> = std::sync::Mutex::new(None);

/// Whether a change of key for `id` may be tried now, noting the try.
fn rotation_may_run(id: &str, now: i64) -> bool {
    may_run(id, ROTATE_AGAIN_MS, now)
}

/// Whether the background job `key` may run now, at most once every `every` ms, noting the run.
fn may_run(key: &str, every: i64, now: i64) -> bool {
    let Ok(mut guard) = LAST_ROTATION.lock() else { return true };
    let map = guard.get_or_insert_with(HashMap::new);
    if map.get(key).is_some_and(|t| now - t < every) {
        return false;
    }
    map.insert(key.to_string(), now);
    true
}

/// Milliseconds since 1970 of a timestamp as Postgres sends it, such as `2026-12-13T14:20:00.123456+00:00`.
pub(crate) fn timestamp_ms(t: &str) -> Option<i64> {
    chrono_ms(t)
}

fn chrono_ms(t: &str) -> Option<i64> {
    let b = t.as_bytes();
    let num = |a: usize, n: usize| -> Option<i64> { t.get(a..a + n)?.parse().ok() };
    let (y, mo, d) = (num(0, 4)?, num(5, 2)?, num(8, 2)?);
    if b.get(4) != Some(&b'-') || !matches!(b.get(10), Some(b'T') | Some(b' ')) {
        return None;
    }
    let (h, mi, sec) = (num(11, 2)?, num(14, 2)?, num(17, 2)?);
    let mut i = 19;
    let mut frac_ms = 0i64;
    if b.get(i) == Some(&b'.') {
        let start = i + 1;
        i = start;
        while b.get(i).is_some_and(|c| c.is_ascii_digit()) {
            i += 1;
        }
        let digits = &t[start..i];
        let first3: String = digits.chars().chain("000".chars()).take(3).collect();
        frac_ms = first3.parse().ok()?;
    }
    let offset_min = match b.get(i) {
        None | Some(b'Z') => 0,
        Some(sign @ (b'+' | b'-')) => {
            let oh = num(i + 1, 2)?;
            let om = if b.get(i + 3) == Some(&b':') { num(i + 4, 2)? } else { num(i + 3, 2).unwrap_or(0) };
            let m = oh * 60 + om;
            if *sign == b'-' { -m } else { m }
        }
        _ => return None,
    };
    // Days from the civil date (Howard Hinnant's algorithm).
    let y2 = if mo <= 2 { y - 1 } else { y };
    let era = y2.div_euclid(400);
    let yoe = y2 - era * 400;
    let mp = (mo + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    Some(((days * 86_400 + h * 3600 + mi * 60 + sec - offset_min * 60) * 1000) + frac_ms)
}

#[cfg(test)]
mod chrono_tests {
    #[test]
    fn reads_postgres_timestamps() {
        assert_eq!(super::chrono_ms("1970-01-01T00:00:00+00:00"), Some(0));
        assert_eq!(super::chrono_ms("2026-12-13T14:20:00.5+00:00"), Some(1_797_171_600_500));
        assert_eq!(super::chrono_ms("2026-12-13T15:20:00+01:00"), Some(1_797_171_600_000));
        assert_eq!(super::chrono_ms("2026-12-13T14:20:00Z"), Some(1_797_171_600_000));
    }

    #[test]
    fn pick_promoted_category_list_id_avoids_soft_deleted_collisions() {
        use serde_json::json;
        use std::collections::HashMap;
        let sc_id = "11111111-1111-4111-8111-111111111111";
        let own_id = "chores";
        let deterministic = noticas_core::shared_crypto::category_list_id(sc_id, own_id);

        // Fresh category: deterministic ID is chosen.
        let clean = json!({ "lists": [], "deleted": [] });
        assert_eq!(
            super::pick_promoted_category_list_id(sc_id, own_id, &clean, &HashMap::new()),
            Some(deterministic.clone())
        );

        // Already live in category lists: returns None (skip duplicate promotion).
        let live_clean = json!({ "lists": [{ "id": deterministic }], "deleted": [] });
        let mut live_rows = HashMap::new();
        live_rows.insert(deterministic.clone(), false);
        assert_eq!(
            super::pick_promoted_category_list_id(sc_id, own_id, &live_clean, &live_rows),
            None
        );

        // Soft-deleted in clean["deleted"]: mints a fresh UUID distinct from deterministic ID.
        let deleted_clean = json!({ "lists": [], "deleted": [{ "id": deterministic }] });
        let fresh1 = super::pick_promoted_category_list_id(sc_id, own_id, &deleted_clean, &HashMap::new())
            .expect("should mint fresh ID when soft-deleted in category content");
        assert_ne!(fresh1, deterministic);

        // Soft-deleted on server row (even if not yet in clean["deleted"]): mints a fresh UUID.
        let mut deleted_rows = HashMap::new();
        deleted_rows.insert(deterministic.clone(), true);
        let fresh2 = super::pick_promoted_category_list_id(sc_id, own_id, &clean, &deleted_rows)
            .expect("should mint fresh ID when soft-deleted on server");
        assert_ne!(fresh2, deterministic);
    }

    #[test]
    fn copy_task_images_persists_locally_propagates_errors_and_queues_on_quota() {
        let _serial = crate::hold_test_serial();
        use noticas_core::model::Item;
        use noticas_core::seeded::ImageRef;
        use serde_json::json;
        use std::io::{Read, Write};
        use std::net::TcpListener;
        use std::sync::{Arc, Mutex};

        let img_id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
        let payload = b"encrypted-image-bytes-demo".to_vec();
        let mode = Arc::new(Mutex::new("quota"));
        let mode_srv = Arc::clone(&mode);
        let payload_srv = payload.clone();

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let mut stream = stream;
                let mut buf = [0u8; 4096];
                let n = stream.read(&mut buf).unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let first_line = req.lines().next().unwrap_or("");
                let cur_mode = *mode_srv.lock().unwrap();
                let (status, body): (&str, Vec<u8>) = if first_line.starts_with("GET /storage/v1/object/noticas-images/") {
                    if cur_mode == "dl_fail" {
                        ("500 Internal Server Error", b"{\"message\":\"boom\"}".to_vec())
                    } else {
                        ("200 OK", payload_srv.clone())
                    }
                } else if first_line.starts_with("POST /storage/v1/object/noticas-images/") {
                    if cur_mode == "quota" {
                        ("403 Forbidden", b"{\"message\":\"new row violates row-level security policy\"}".to_vec())
                    } else if cur_mode == "up_fail" {
                        ("500 Internal Server Error", b"{\"message\":\"storage down\"}".to_vec())
                    } else {
                        ("200 OK", b"{}".to_vec())
                    }
                } else {
                    ("200 OK", b"[]".to_vec())
                };
                let hdr = format!(
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(hdr.as_bytes());
                let _ = stream.write_all(&body);
            }
        });

        let dir = std::env::temp_dir().join(format!("noticas-copy-img-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        crate::images::forget(&dir);

        let client = crate::http::SupabaseClient::new(&format!("http://{addr}"), "key");
        let mut item: Item = serde_json::from_value(json!({
            "id": "t1", "title": "Photo", "details": "", "done": false
        }))
        .unwrap();
        item.images = Some(vec![ImageRef {
            id: img_id.to_string(),
            key: "k".repeat(43),
            width: 100,
            height: 100,
        }]);

        // 1. Download error propagates instead of being silently ignored.
        *mode.lock().unwrap() = "dl_fail";
        assert!(super::copy_task_images(&dir, &client, "tok", &[item.clone()], "shared-1", "owner-1", true).is_err());

        // 2. Quota 403 with queue_on_quota = false fails (for unshare/take-back).
        *mode.lock().unwrap() = "quota";
        assert!(super::copy_task_images(&dir, &client, "tok", &[item.clone()], "shared-1", "owner-1", false).is_err());
        // Local encrypted copy was still persisted to disk before upload failed.
        assert_eq!(std::fs::read(dir.join("images").join(format!("{img_id}.bin"))).unwrap(), payload);

        // 3. Quota 403 with queue_on_quota = true (delete_for_everyone) persists locally AND queues upload.
        assert!(super::copy_task_images(&dir, &client, "tok", &[item.clone()], "shared-1", "owner-1", true).is_ok());
        assert_eq!(crate::images::waiting(&dir), 1);

        // 4. Non-quota 500 upload failure propagates even with queue_on_quota = true.
        *mode.lock().unwrap() = "up_fail";
        assert!(super::copy_task_images(&dir, &client, "tok", &[item], "shared-1", "owner-1", true).is_err());

        crate::images::forget(&dir);
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod wave3_tests {
    use super::*;
    use crate::{AccountState, LocalStore};
    use noticas_core::crypto::{base64url, new_account_key_pair, new_signing_key_pair, new_workspace_key};
    use noticas_core::model::{initial_state, Category, Item, List};
    use noticas_core::shared_crypto::{
        category_list_id, encrypt_shared_category, encrypt_shared_list, export_list_key,
        make_list_grant, new_list_key, GrantKind, GrantSubject,
    };
    use noticas_core::shared_list::{stamp_shared_list, SHARED_CATEGORY_VERSION};
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::{Arc, Mutex};

    struct TestAccount {
        acc: AccountState,
        ws_key: [u8; 32],
        keys: AccountKeyBundle,
    }

    fn make_account(id: &str, email: &str) -> TestAccount {
        let ws_key = *new_workspace_key();
        let acc_pair = new_account_key_pair(&ws_key).unwrap();
        let sign_pair = new_signing_key_pair(&ws_key).unwrap();
        let acc = AccountState {
            id: id.to_string(),
            email: email.to_string(),
            workspace_key_b64: base64url(&ws_key),
            session: json!({
                "access_token": format!("tok-{id}"),
                "user": {
                    "id": id,
                    "email": email,
                    "user_metadata": {
                        "noticas_public_key": acc_pair.public_key,
                        "noticas_private_key": acc_pair.private_key,
                        "noticas_signing_public_key": sign_pair.public_key,
                        "noticas_signing_private_key": sign_pair.private_key,
                    }
                }
            }),
        };
        let keys = open_account_key_bundle(&acc, &ws_key).unwrap();
        TestAccount { acc, ws_key, keys }
    }

    fn spawn_mock<F>(handler: F) -> String
    where
        F: Fn(&str, &str, &str) -> (u16, String) + Send + Sync + 'static,
    {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let handler = Arc::new(handler);
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let handler = Arc::clone(&handler);
                std::thread::spawn(move || {
                    let mut stream = stream;
                    let mut raw = Vec::new();
                    let mut buf = [0u8; 4096];
                    let mut header_end = None;
                    let mut content_len = 0usize;
                    loop {
                        let n = stream.read(&mut buf).unwrap_or(0);
                        if n == 0 {
                            break;
                        }
                        raw.extend_from_slice(&buf[..n]);
                        if header_end.is_none() {
                            if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                                header_end = Some(pos + 4);
                                let hdr_str = String::from_utf8_lossy(&raw[..pos]);
                                for line in hdr_str.lines() {
                                    if let Some(rest) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                                        content_len = rest.trim().parse().unwrap_or(0);
                                    }
                                }
                            }
                        }
                        if let Some(he) = header_end {
                            if raw.len() >= he + content_len {
                                break;
                            }
                        }
                    }
                    let req = String::from_utf8_lossy(&raw);
                    let first_line = req.lines().next().unwrap_or("");
                    let mut parts = first_line.split_whitespace();
                    let method = parts.next().unwrap_or("GET");
                    let path = parts.next().unwrap_or("/");
                    let body = header_end.and_then(|he| req.get(he..)).unwrap_or("");
                    let (status, resp_body) = handler(method, path, body);
                    let hdr = format!(
                        "HTTP/1.1 {status} OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        resp_body.len()
                    );
                    let _ = stream.write_all(hdr.as_bytes());
                    let _ = stream.write_all(resp_body.as_bytes());
                });
            }
        });
        format!("http://{addr}")
    }

    fn make_item(id: &str, title: &str) -> Item {
        serde_json::from_value(json!({ "id": id, "title": title, "details": "", "done": false })).unwrap()
    }

    #[test]
    fn bug18_save_shared_list_cas_conflict_remerges_and_error_preserves_local_edits() {
        let _serial = crate::hold_test_serial();
        let alice_id = "11111111-1111-4111-8111-111111111111";
        let bob_id = "22222222-2222-4222-8222-222222222222";
        let sid = "33333333-3333-4333-8333-333333333333";
        let alice = make_account(alice_id, "alice@test.local");
        let bob = make_account(bob_id, "bob@test.local");
        let now = 1_800_000_000_000i64;

        let (lkey, epoch) = new_list_key(1).unwrap();
        let grant = make_list_grant(
            &lkey,
            &alice.keys.signing_key,
            &GrantSubject {
                list_id: sid,
                epoch,
                owner_id: alice_id,
                recipient_id: alice_id,
                recipient_public_key: &alice.keys.public_key,
                role: "owner",
                kind: GrantKind::List,
            },
        )
        .unwrap();

        let base_list = List {
            id: "l-local".into(),
            name: "Groceries".into(),
            kind: None,
            sort_order: None,
            tasks: vec![make_item("t-base", "Milk")],
            shared_id: Some(sid.into()),
            shared: None,
            reminders: None,
            sharing: None,
            unavailable: None,
            ..Default::default()
        };
        let v1_content = stamp_shared_list(None, &base_list, &[], now);

        // Collaborator Bob saved v2 concurrently with task "Eggs"
        let mut bob_list = base_list.clone();
        bob_list.tasks.push(make_item("t-bob", "Eggs"));
        let v2_content = stamp_shared_list(Some(&v1_content), &bob_list, &[], now + 100);
        let rev_v1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
        let rev_v2 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
        let ct_v1 = encrypt_shared_list(&lkey, sid, rev_v1, 1, epoch, &v1_content).unwrap();
        let ct_v2 = encrypt_shared_list(&lkey, sid, rev_v2, 2, epoch, &v2_content).unwrap();

        #[derive(Clone)]
        struct ServerState {
            row: Value,
            save_calls: usize,
            force_500: bool,
        }

        let srv_state = Arc::new(Mutex::new(ServerState {
            row: json!({
                "id": sid,
                "owner_id": alice_id,
                "epoch": epoch,
                "revision": rev_v1,
                "generation": 1,
                "ciphertext": ct_v1,
                "rotation_due": false
            }),
            save_calls: 0,
            force_500: false,
        }));
        let srv_h = Arc::clone(&srv_state);
        let grant_json = json!([{
            "list_id": sid,
            "user_id": alice_id,
            "epoch": epoch,
            "role": "owner",
            "wrapped_key": grant.wrapped_key,
            "signature": grant.signature,
            "accepted_at": "2026-01-01T00:00:00Z"
        }]);
        let rev_v2_srv = rev_v2.to_string();
        let ct_v2_srv = ct_v2.clone();

        let base_url = spawn_mock(move |method, path, body| {
            let mut st = srv_h.lock().unwrap();
            if method == "GET" && path.starts_with("/rest/v1/noticas_shared_lists") {
                return (200, json!([st.row]).to_string());
            }
            if method == "GET" && path.starts_with("/rest/v1/noticas_list_members") {
                return (200, grant_json.to_string());
            }
            if method == "POST" && path == "/rest/v1/rpc/noticas_save_shared_list" {
                st.save_calls += 1;
                if st.force_500 {
                    return (500, json!({ "message": "transient error" }).to_string());
                }
                let p: Value = serde_json::from_str(body).unwrap();
                // Simulate Bob sneaking in v2 right before Alice's first save attempt!
                if st.save_calls == 1 && st.row["revision"] == rev_v1 {
                    st.row["revision"] = json!(rev_v2_srv);
                    st.row["generation"] = json!(2);
                    st.row["ciphertext"] = json!(ct_v2_srv);
                    return (200, json!([st.row]).to_string());
                }
                if st.row["revision"] != p["p_expected_revision"] {
                    return (200, json!([st.row]).to_string());
                }
                st.row["revision"] = p["p_new_revision"].clone();
                st.row["epoch"] = p["p_epoch"].clone();
                st.row["generation"] = json!(st.row["generation"].as_u64().unwrap_or(1) + 1);
                st.row["ciphertext"] = p["p_ciphertext"].clone();
                return (200, "[]".to_string());
            }
            (200, "[]".to_string())
        });

        let dir = std::env::temp_dir().join(format!("noticas-bug18-{}", random_uuid()));
        fs::create_dir_all(&dir).unwrap();
        let client = SupabaseClient::new(&base_url, "key");

        // Part A: Transient 500 error must NOT wipe Alice's local edit
        let mut ws_a = initial_state(Some(alice_id));
        let mut alice_list = base_list.clone();
        alice_list.shared = Some(json!({
            "owner": alice_id,
            "signingKey": alice.keys.signing_public_key,
            "epoch": epoch,
            "members": [{ "id": bob_id, "email": "bob@test.local", "role": "editor", "publicKey": bob.keys.public_key }],
        }));
        alice_list.tasks.push(make_item("t-alice", "Bread"));
        ws_a.categories[0].lists = vec![alice_list];

        let mut store = LocalStore {
            workspace: ws_a,
            revision: Some("ws-r1".into()),
            generation: 1,
            pending: false,
            base: None,
            shared_lists: HashMap::from([(
                sid.to_string(),
                json!({
                    "content": v1_content,
                    "key": export_list_key(&lkey),
                    "epoch": epoch,
                    "revision": "stale-rev",
                }),
            )]),
            shared_categories: HashMap::new(),
            stamp: Default::default(),
        };

        srv_state.lock().unwrap().force_500 = true;
        let snap1 = capture_local_shared_snapshot(&store.workspace);
        hydrate_and_sync_shared(&dir, &alice.acc, &alice.ws_key, &client, "tok", &mut store, &snap1, now + 200);
        assert!(
            store.workspace.categories[0].lists[0].tasks.iter().any(|t| t.id == "t-alice"),
            "Bug 18: 500 error on noticas_save_shared_list must NOT wipe Alice's local edit"
        );
        assert_eq!(
            store.shared_lists[sid]["content"], v1_content,
            "Bug 18: failed save must leave merge base untouched"
        );

        // Part B: Next sync succeeds after CAS conflict [v2] by re-merging Alice's Bread + Bob's Eggs!
        {
            let mut st = srv_state.lock().unwrap();
            st.force_500 = false;
            st.save_calls = 0;
        }
        let snap2 = capture_local_shared_snapshot(&store.workspace);
        hydrate_and_sync_shared(&dir, &alice.acc, &alice.ws_key, &client, "tok", &mut store, &snap2, now + 300);

        let local_ids: Vec<&str> = store.workspace.categories[0].lists[0]
            .tasks
            .iter()
            .map(|t| t.id.as_str())
            .collect();
        assert!(local_ids.contains(&"t-alice"), "Alice's Bread must survive CAS retry: {local_ids:?}");
        assert!(local_ids.contains(&"t-bob"), "Bob's Eggs must survive CAS retry: {local_ids:?}");

        let srv_row = srv_state.lock().unwrap().row.clone();
        let (raw, _) = noticas_core::shared_crypto::decrypt_shared_list(
            &lkey,
            sid,
            srv_row["revision"].as_str().unwrap(),
            epoch,
            srv_row["ciphertext"].as_str().unwrap(),
            1,
        )
        .unwrap();
        let srv_content = noticas_core::shared_list::read_shared_list(&raw, now + 300).unwrap();
        let srv_ids: Vec<&str> = srv_content["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|t| t["id"].as_str())
            .collect();
        assert!(srv_ids.contains(&"t-alice"), "Server must hold Alice's Bread: {srv_ids:?}");
        assert!(srv_ids.contains(&"t-bob"), "Server must hold Bob's Eggs: {srv_ids:?}");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn bug19_and_20_rotate_list_key_handles_cas_conflict_and_preserves_merge_base() {
        let _serial = crate::hold_test_serial();
        let alice_id = "11111111-1111-4111-8111-111111111111";
        let bob_id = "22222222-2222-4222-8222-222222222222";
        let carol_id = "44444444-4444-4444-8444-444444444444";
        let sid = "33333333-3333-4333-8333-333333333333";
        let alice = make_account(alice_id, "alice@test.local");
        let bob = make_account(bob_id, "bob@test.local");
        let carol = make_account(carol_id, "carol@test.local");
        let now = 1_800_000_000_000i64;

        let (lkey, epoch) = new_list_key(1).unwrap();
        let grant_alice = make_list_grant(
            &lkey,
            &alice.keys.signing_key,
            &GrantSubject {
                list_id: sid,
                epoch,
                owner_id: alice_id,
                recipient_id: alice_id,
                recipient_public_key: &alice.keys.public_key,
                role: "owner",
                kind: GrantKind::List,
            },
        )
        .unwrap();

        let base_list = List {
            id: "l-local".into(),
            name: "Shared".into(),
            kind: None,
            sort_order: None,
            tasks: vec![make_item("t-1", "Initial")],
            shared_id: Some(sid.into()),
            shared: Some(json!({
                "owner": alice_id,
                "signingKey": alice.keys.signing_public_key,
                "epoch": epoch,
                "members": [
                    { "id": bob_id, "email": "bob@test.local", "role": "editor", "publicKey": bob.keys.public_key },
                    { "id": carol_id, "email": "carol@test.local", "role": "viewer", "publicKey": carol.keys.public_key }
                ],
            })),
            reminders: None,
            sharing: None,
            unavailable: None,
            ..Default::default()
        };
        let v1_content = stamp_shared_list(None, &base_list, &[], now);
        let mut v2_list = base_list.clone();
        v2_list.tasks.push(make_item("t-bob-v2", "Bob's new task"));
        let v2_content = stamp_shared_list(Some(&v1_content), &v2_list, &[], now + 50);

        let rev_v1 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1";
        let rev_v2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2";
        let ct_v1 = encrypt_shared_list(&lkey, sid, rev_v1, 1, epoch, &v1_content).unwrap();
        let ct_v2 = encrypt_shared_list(&lkey, sid, rev_v2, 2, epoch, &v2_content).unwrap();

        struct RotSrv {
            row: Value,
            members: Vec<Value>,
            rot_calls: usize,
            always_conflict: bool,
        }
        let srv = Arc::new(Mutex::new(RotSrv {
            row: json!({
                "id": sid,
                "owner_id": alice_id,
                "epoch": 1,
                "revision": rev_v1,
                "generation": 1,
                "ciphertext": ct_v1,
                "rotation_due": false
            }),
            members: vec![
                json!({ "list_id": sid, "user_id": alice_id, "epoch": 1, "role": "owner", "wrapped_key": grant_alice.wrapped_key, "signature": grant_alice.signature, "accepted_at": "2026-01-01T00:00:00Z" }),
                json!({ "list_id": sid, "user_id": bob_id, "epoch": 1, "role": "editor", "wrapped_key": "w", "signature": "s", "accepted_at": "2026-01-01T00:00:00Z" }),
                json!({ "list_id": sid, "user_id": carol_id, "epoch": 1, "role": "viewer", "wrapped_key": "w", "signature": "s", "accepted_at": "2026-01-01T00:00:00Z" }),
            ],
            rot_calls: 0,
            always_conflict: true,
        }));
        let srv_h = Arc::clone(&srv);
        let rev_v2_srv = rev_v2.to_string();
        let ct_v2_srv = ct_v2.clone();

        let base_url = spawn_mock(move |method, path, body| {
            let mut st = srv_h.lock().unwrap();
            if method == "GET" && path.starts_with("/rest/v1/noticas_shared_lists") {
                return (200, json!([st.row]).to_string());
            }
            if method == "GET" && path.starts_with("/rest/v1/noticas_list_members") {
                if path.contains("user_id=eq.") {
                    return (200, json!([st.members[0]]).to_string());
                }
                return (200, Value::Array(st.members.clone()).to_string());
            }
            if method == "POST" && path == "/rest/v1/rpc/noticas_rotate_list_key" {
                st.rot_calls += 1;
                if st.always_conflict {
                    st.row["revision"] = json!(rev_v2_srv);
                    st.row["generation"] = json!(2);
                    st.row["ciphertext"] = json!(ct_v2_srv);
                    return (200, json!([st.row]).to_string());
                }
                let p: Value = serde_json::from_str(body).unwrap();
                if st.rot_calls == 1 || st.row["revision"] != p["p_expected_revision"] {
                    st.row["revision"] = json!(rev_v2_srv);
                    st.row["generation"] = json!(2);
                    st.row["ciphertext"] = json!(ct_v2_srv);
                    return (200, json!([st.row]).to_string());
                }
                let new_ep = p["p_new_epoch"].as_i64().unwrap();
                st.row["revision"] = p["p_new_revision"].clone();
                st.row["epoch"] = json!(new_ep);
                st.row["generation"] = json!(st.row["generation"].as_u64().unwrap_or(1) + 1);
                st.row["ciphertext"] = p["p_ciphertext"].clone();
                if let Some(rem) = p["p_removed"].as_array() {
                    let rids: Vec<&str> = rem.iter().filter_map(|v| v.as_str()).collect();
                    st.members.retain(|m| !rids.contains(&m["user_id"].as_str().unwrap_or("")));
                }
                if let Some(grants) = p["p_grants"].as_array() {
                    for g in grants {
                        let uid = g["user_id"].as_str().unwrap();
                        for m in &mut st.members {
                            if m["user_id"] == uid {
                                m["epoch"] = json!(new_ep);
                                m["wrapped_key"] = g["wrapped_key"].clone();
                                m["signature"] = g["signature"].clone();
                            }
                        }
                    }
                }
                return (200, "[]".to_string());
            }
            (200, "[]".to_string())
        });

        let dir = std::env::temp_dir().join(format!("noticas-bug19-20-{}", random_uuid()));
        fs::create_dir_all(&dir).unwrap();
        let client = SupabaseClient::new(&base_url, "key");

        let mut ws = initial_state(Some(alice_id));
        ws.categories[0].lists = vec![base_list];
        let mut store = LocalStore {
            workspace: ws,
            revision: Some("ws-1".into()),
            generation: 1,
            pending: false,
            base: None,
            shared_lists: HashMap::from([(
                sid.to_string(),
                json!({
                    "content": v1_content,
                    "key": export_list_key(&lkey),
                    "epoch": 1,
                    "revision": rev_v1,
                }),
            )]),
            shared_categories: HashMap::new(),
            stamp: Default::default(),
        };

        // Bug 19: Persistent CAS conflict must return Err and NOT advance pin.epoch (which would lock owner out via epoch_floor!)
        let res_fail = rotate_shared_list_key(
            &alice.acc,
            &alice.keys,
            &client,
            "tok",
            &mut store,
            sid,
            &[carol_id.to_string()],
            now + 100,
        );
        assert!(res_fail.is_err(), "Bug 19: exhausted CAS conflicts on rotate_list_key must return Err");
        assert_eq!(
            store.workspace.categories[0].lists[0].shared.as_ref().unwrap()["epoch"],
            1,
            "Bug 19: failed rotation must NOT bump pin.epoch and lock owner out"
        );

        // Bug 19 + 20: Reset server back to rev_v1, then on first rotate attempt Bob concurrently lands v2 (CAS conflict);
        // retry succeeds at epoch 2 WITH v2, AND store.shared_lists[sid].content stays v1 (matching store.workspace)
        // so the subsequent hydrate_and_sync_shared does NOT delete Bob's v2 task!
        {
            let mut st = srv.lock().unwrap();
            st.always_conflict = false;
            st.rot_calls = 0;
            st.row["revision"] = json!(rev_v1);
            st.row["generation"] = json!(1);
            st.row["ciphertext"] = json!(ct_v1);
        }
        let res_ok = rotate_shared_list_key(
            &alice.acc,
            &alice.keys,
            &client,
            "tok",
            &mut store,
            sid,
            &[carol_id.to_string()],
            now + 200,
        );
        assert_eq!(res_ok, Ok(2), "Bug 19: CAS conflict on rotate_list_key must retry and succeed at epoch 2");
        assert_eq!(
            store.shared_lists[sid]["content"], v1_content,
            "Bug 20: rotate_shared_list_key must NOT advance shared_lists cache to v2 while workspace stays at v1"
        );

        let snap = capture_local_shared_snapshot(&store.workspace);
        hydrate_and_sync_shared(&dir, &alice.acc, &alice.ws_key, &client, "tok", &mut store, &snap, now + 300);
        let ids: Vec<&str> = store.workspace.categories[0].lists[0]
            .tasks
            .iter()
            .map(|t| t.id.as_str())
            .collect();
        assert!(ids.contains(&"t-bob-v2"), "Bug 20: Bob's task from v2 must NOT be deleted on next sync: {ids:?}");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn bug20_rotate_category_key_preserves_merge_base_with_concurrent_rename() {
        let _serial = crate::hold_test_serial();
        let alice_id = "11111111-1111-4111-8111-111111111111";
        let carol_id = "44444444-4444-4444-8444-444444444444";
        let sc_id = "55555555-5555-4555-8555-555555555555";
        let alice = make_account(alice_id, "alice@test.local");
        let carol = make_account(carol_id, "carol@test.local");
        let now = 1_800_000_000_000i64;

        let (ckey, epoch) = new_list_key(1).unwrap();
        let grant_alice = make_list_grant(
            &ckey,
            &alice.keys.signing_key,
            &GrantSubject {
                list_id: sc_id,
                epoch,
                owner_id: alice_id,
                recipient_id: alice_id,
                recipient_public_key: &alice.keys.public_key,
                role: "owner",
                kind: GrantKind::Category,
            },
        )
        .unwrap();

        let v1_cat = json!({
            "version": SHARED_CATEGORY_VERSION,
            "name": "Team v1",
            "icon": "briefcase",
            "at": { "name": now, "icon": now },
            "lists": [],
            "deleted": []
        });
        let v2_cat = json!({
            "version": SHARED_CATEGORY_VERSION,
            "name": "Team Renamed by Bob",
            "icon": "briefcase",
            "at": { "name": now + 50, "icon": now },
            "lists": [],
            "deleted": []
        });
        let rev_v1 = "cccccccc-cccc-4ccc-8ccc-ccccccccccc1";
        let rev_v2 = "cccccccc-cccc-4ccc-8ccc-ccccccccccc2";
        let ct_v1 = encrypt_shared_category(&ckey, sc_id, rev_v1, 1, epoch, &v1_cat).unwrap();
        let ct_v2 = encrypt_shared_category(&ckey, sc_id, rev_v2, 2, epoch, &v2_cat).unwrap();

        struct CatRotSrv {
            row: Value,
            members: Vec<Value>,
            rot_calls: usize,
        }
        let srv = Arc::new(Mutex::new(CatRotSrv {
            row: json!({
                "id": sc_id,
                "owner_id": alice_id,
                "epoch": 1,
                "revision": rev_v1,
                "generation": 1,
                "ciphertext": ct_v1,
                "rotation_due": false
            }),
            members: vec![
                json!({ "category_id": sc_id, "user_id": alice_id, "epoch": 1, "role": "owner", "wrapped_key": grant_alice.wrapped_key, "signature": grant_alice.signature, "accepted_at": "2026-01-01T00:00:00Z" }),
                json!({ "category_id": sc_id, "user_id": carol_id, "epoch": 1, "role": "editor", "wrapped_key": "w", "signature": "s", "accepted_at": "2026-01-01T00:00:00Z" }),
            ],
            rot_calls: 0,
        }));
        let srv_h = Arc::clone(&srv);
        let rev_v2_srv = rev_v2.to_string();
        let ct_v2_srv = ct_v2.clone();

        let base_url = spawn_mock(move |method, path, body| {
            let mut st = srv_h.lock().unwrap();
            if method == "GET" && path.starts_with("/rest/v1/noticas_shared_categories") {
                return (200, json!([st.row]).to_string());
            }
            if method == "GET" && path.starts_with("/rest/v1/noticas_category_members") {
                if path.contains("user_id=eq.") {
                    return (200, json!([st.members[0]]).to_string());
                }
                return (200, Value::Array(st.members.clone()).to_string());
            }
            if method == "POST" && path == "/rest/v1/rpc/noticas_rotate_category_key" {
                st.rot_calls += 1;
                if st.rot_calls == 1 && st.row["revision"] == rev_v1 {
                    st.row["revision"] = json!(rev_v2_srv);
                    st.row["generation"] = json!(2);
                    st.row["ciphertext"] = json!(ct_v2_srv);
                    return (200, json!([st.row]).to_string());
                }
                let p: Value = serde_json::from_str(body).unwrap();
                let new_ep = p["p_new_epoch"].as_i64().unwrap();
                st.row["revision"] = p["p_new_revision"].clone();
                st.row["epoch"] = json!(new_ep);
                st.row["generation"] = json!(st.row["generation"].as_u64().unwrap_or(1) + 1);
                st.row["ciphertext"] = p["p_ciphertext"].clone();
                if let Some(grants) = p["p_grants"].as_array() {
                    for g in grants {
                        let uid = g["user_id"].as_str().unwrap();
                        for m in &mut st.members {
                            if m["user_id"] == uid {
                                m["epoch"] = json!(new_ep);
                                m["wrapped_key"] = g["wrapped_key"].clone();
                                m["signature"] = g["signature"].clone();
                            }
                        }
                    }
                }
                return (200, "[]".to_string());
            }
            (200, "[]".to_string())
        });

        let dir = std::env::temp_dir().join(format!("noticas-bug20-cat-{}", random_uuid()));
        fs::create_dir_all(&dir).unwrap();
        let client = SupabaseClient::new(&base_url, "key");

        let mut ws = initial_state(Some(alice_id));
        ws.categories[0] = Category {
            id: "cat-1".into(),
            name: "Team v1".into(),
            icon: Some("briefcase".into()),
            lists: vec![],
            shared_category_id: Some(sc_id.into()),
            shared_category: Some(json!({
                "owner": alice_id,
                "signingKey": alice.keys.signing_public_key,
                "epoch": 1,
                "members": [{ "id": carol_id, "email": "carol@test.local", "publicKey": carol.keys.public_key }]
            })),
            sharing: None,
            ..Default::default()
        };

        let mut store = LocalStore {
            workspace: ws,
            revision: Some("ws-1".into()),
            generation: 1,
            pending: false,
            base: None,
            shared_lists: HashMap::new(),
            shared_categories: HashMap::from([(sc_id.to_string(), v1_cat.clone())]),
            stamp: Default::default(),
        };

        let res = rotate_shared_category_key(
            &alice.acc,
            &alice.keys,
            &client,
            "tok",
            &mut store,
            sc_id,
            &[carol_id.to_string()],
            now + 100,
        );
        assert_eq!(res, Ok(2), "Bug 19: category rotate CAS conflict must retry and succeed");

        let snap = capture_local_shared_snapshot(&store.workspace);
        hydrate_and_sync_shared(&dir, &alice.acc, &alice.ws_key, &client, "tok", &mut store, &snap, now + 200);
        assert_eq!(
            store.workspace.categories[0].name, "Team Renamed by Bob",
            "Bug 20: category rename by Bob must NOT be reverted to Team v1"
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn bug21_shared_category_cas_conflict_retry_create_and_30_list_cap_set_aside() {
        let _serial = crate::hold_test_serial();
        let alice_id = "11111111-1111-4111-8111-111111111111";
        let sc_id = "66666666-6666-4666-8666-666666666666";
        let alice = make_account(alice_id, "alice@test.local");
        let now = 1_800_000_000_000i64;

        let (ckey, epoch) = new_list_key(1).unwrap();
        let grant = make_list_grant(
            &ckey,
            &alice.keys.signing_key,
            &GrantSubject {
                list_id: sc_id,
                epoch,
                owner_id: alice_id,
                recipient_id: alice_id,
                recipient_public_key: &alice.keys.public_key,
                role: "owner",
                kind: GrantKind::Category,
            },
        )
        .unwrap();

        // Scenario 1: CAS conflict on noticas_save_shared_category while promoting local list
        // Scenario 2: already_in clean["lists"] missing from server rows retries create_category_list
        let own_list_id = "own-list-1";
        let pre_sid = category_list_id(sc_id, "own-pre-list");
        let (pre_lkey, _) = new_list_key(1).unwrap();
        let pre_list = List {
            id: "own-pre-list".into(),
            name: "Stranded List".into(),
            kind: None,
            sort_order: None,
            tasks: vec![make_item("t-stranded", "Keep me")],
            shared_id: None,
            shared: None,
            reminders: None,
            sharing: None,
            unavailable: None,
            ..Default::default()
        };
        let cat_v1 = json!({
            "version": SHARED_CATEGORY_VERSION,
            "name": "Shared Cat",
            "icon": "home",
            "at": { "name": now, "icon": now },
            "lists": [{ "id": pre_sid, "at": now, "keys": { "1": export_list_key(&pre_lkey) } }],
            "deleted": []
        });
        let cat_v2 = json!({
            "version": SHARED_CATEGORY_VERSION,
            "name": "Shared Cat v2",
            "icon": "home",
            "at": { "name": now + 10, "icon": now },
            "lists": [{ "id": pre_sid, "at": now, "keys": { "1": export_list_key(&pre_lkey) } }],
            "deleted": []
        });
        let rev_v1 = "dddddddd-dddd-4ddd-8ddd-ddddddddddd1";
        let rev_v2 = "dddddddd-dddd-4ddd-8ddd-ddddddddddd2";
        let ct_v1 = encrypt_shared_category(&ckey, sc_id, rev_v1, 1, epoch, &cat_v1).unwrap();
        let ct_v2 = encrypt_shared_category(&ckey, sc_id, rev_v2, 2, epoch, &cat_v2).unwrap();

        struct CatSrv {
            cat_row: Value,
            list_rows: Vec<Value>,
            save_calls: usize,
        }
        let srv = Arc::new(Mutex::new(CatSrv {
            cat_row: json!({
                "id": sc_id,
                "owner_id": alice_id,
                "epoch": 1,
                "revision": rev_v1,
                "generation": 1,
                "ciphertext": ct_v1,
                "rotation_due": false
            }),
            list_rows: Vec::new(),
            save_calls: 0,
        }));
        let srv_h = Arc::clone(&srv);
        let grant_json = json!([{
            "category_id": sc_id,
            "user_id": alice_id,
            "epoch": 1,
            "role": "owner",
            "wrapped_key": grant.wrapped_key,
            "signature": grant.signature,
            "accepted_at": "2026-01-01T00:00:00Z"
        }]);
        let rev_v2_srv = rev_v2.to_string();
        let ct_v2_srv = ct_v2.clone();

        let base_url = spawn_mock(move |method, path, body| {
            let mut st = srv_h.lock().unwrap();
            if method == "GET" && path.starts_with("/rest/v1/noticas_shared_categories") {
                return (200, json!([st.cat_row]).to_string());
            }
            if method == "GET" && path.starts_with("/rest/v1/noticas_category_members") {
                return (200, grant_json.to_string());
            }
            if method == "GET" && path.starts_with("/rest/v1/noticas_shared_lists") {
                if let Some(q_id) = path.split("id=eq.").nth(1).and_then(|s| s.split('&').next()) {
                    let found: Vec<Value> = st.list_rows.iter().filter(|r| r["id"] == q_id).cloned().collect();
                    return (200, Value::Array(found).to_string());
                }
                return (200, Value::Array(st.list_rows.clone()).to_string());
            }
            if method == "POST" && path == "/rest/v1/rpc/noticas_save_shared_category" {
                st.save_calls += 1;
                if st.save_calls == 1 && st.cat_row["revision"] == rev_v1 {
                    st.cat_row["revision"] = json!(rev_v2_srv);
                    st.cat_row["generation"] = json!(2);
                    st.cat_row["ciphertext"] = json!(ct_v2_srv);
                    return (200, json!([st.cat_row]).to_string());
                }
                let p: Value = serde_json::from_str(body).unwrap();
                if st.cat_row["revision"] != p["p_expected_revision"] {
                    return (200, json!([st.cat_row]).to_string());
                }
                st.cat_row["revision"] = p["p_new_revision"].clone();
                st.cat_row["generation"] = json!(st.cat_row["generation"].as_u64().unwrap_or(1) + 1);
                st.cat_row["ciphertext"] = p["p_ciphertext"].clone();
                return (200, "[]".to_string());
            }
            if method == "POST" && path == "/rest/v1/rpc/noticas_create_category_list" {
                let p: Value = serde_json::from_str(body).unwrap();
                let lid = p["p_list_id"].as_str().unwrap().to_string();
                st.list_rows.push(json!({
                    "id": lid,
                    "category_id": sc_id,
                    "owner_id": alice_id,
                    "epoch": p["p_epoch"],
                    "revision": p["p_revision"],
                    "generation": 1,
                    "ciphertext": p["p_ciphertext"],
                    "rotation_due": false,
                    "deleted_at": Value::Null
                }));
                return (200, "null".to_string());
            }
            (200, "[]".to_string())
        });

        let dir = std::env::temp_dir().join(format!("noticas-bug21-{}", random_uuid()));
        fs::create_dir_all(&dir).unwrap();
        let client = SupabaseClient::new(&base_url, "key");

        let mut ws = initial_state(Some(alice_id));
        let new_own = List {
            id: own_list_id.into(),
            name: "New List".into(),
            kind: None,
            sort_order: None,
            tasks: vec![make_item("t-new", "Promoted task")],
            shared_id: None,
            shared: None,
            reminders: None,
            sharing: None,
            unavailable: None,
            ..Default::default()
        };
        let shared_cat = Category {
            id: "cat-shared".into(),
            name: "Shared Cat".into(),
            icon: Some("home".into()),
            lists: vec![pre_list, new_own],
            shared_category_id: Some(sc_id.into()),
            shared_category: Some(json!({
                "owner": alice_id,
                "signingKey": alice.keys.signing_public_key,
                "epoch": 1,
                "members": []
            })),
            sharing: None,
            ..Default::default()
        };
        ws.categories.push(shared_cat);

        let mut store = LocalStore {
            workspace: ws,
            revision: Some("ws-1".into()),
            generation: 1,
            pending: false,
            base: None,
            shared_lists: HashMap::new(),
            shared_categories: HashMap::from([(sc_id.to_string(), cat_v1)]),
            stamp: Default::default(),
        };

        let snap = capture_local_shared_snapshot(&store.workspace);
        hydrate_and_sync_shared(&dir, &alice.acc, &alice.ws_key, &client, "tok", &mut store, &snap, now + 100);

        let shared_c = store.workspace.categories.iter().find(|c| c.shared_category_id.as_deref() == Some(sc_id)).unwrap();
        assert_eq!(shared_c.lists.len(), 2, "both already_in retry and CAS-retried new list must be present");
        assert!(shared_c.lists.iter().all(|l| l.shared_id.is_some()), "both lists promoted with shared_id");
        assert_eq!(srv.lock().unwrap().list_rows.len(), 2, "both lists created on server");

        // Scenario 3: 30-list cap sets overflow local lists aside into personal category instead of dropping them!
        let mut full_lists_meta = Vec::new();
        {
            let mut st = srv.lock().unwrap();
            st.list_rows.clear();
            for i in 0..MAX_LISTS_PER_CATEGORY {
                let lid = format!("77777777-7777-4777-8777-{i:012x}");
                let (lk, _) = new_list_key(1).unwrap();
                let lcontent = json!({ "name": format!("Cap {i}"), "tasks": [], "trash": [] });
                let lrev = format!("88888888-8888-4888-8888-{i:012x}");
                let lct = encrypt_shared_list(&lk, &lid, &lrev, 1, 1, &lcontent).unwrap();
                full_lists_meta.push(json!({ "id": lid, "at": now, "keys": { "1": export_list_key(&lk) } }));
                st.list_rows.push(json!({
                    "id": lid,
                    "category_id": sc_id,
                    "owner_id": alice_id,
                    "epoch": 1,
                    "revision": lrev,
                    "generation": 1,
                    "ciphertext": lct,
                    "rotation_due": false,
                    "deleted_at": Value::Null
                }));
            }
            let full_cat = json!({
                "version": SHARED_CATEGORY_VERSION,
                "name": "Full Cat",
                "icon": "home",
                "at": { "name": now, "icon": now },
                "lists": full_lists_meta,
                "deleted": []
            });
            let f_rev = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1";
            st.cat_row["revision"] = json!(f_rev);
            st.cat_row["generation"] = json!(10);
            st.cat_row["ciphertext"] = json!(encrypt_shared_category(&ckey, sc_id, f_rev, 10, 1, &full_cat).unwrap());
        }

        let mut ws3 = initial_state(Some(alice_id));
        let overflow_list = List {
            id: "overflow-local-1".into(),
            name: "Do Not Drop Me".into(),
            kind: None,
            sort_order: None,
            tasks: vec![make_item("t-overflow", "Important offline item")],
            shared_id: None,
            shared: None,
            reminders: None,
            sharing: None,
            unavailable: None,
            ..Default::default()
        };
        ws3.categories.push(Category {
            id: "cat-shared-full".into(),
            name: "Full Cat".into(),
            icon: Some("home".into()),
            lists: vec![overflow_list],
            shared_category_id: Some(sc_id.into()),
            shared_category: Some(json!({
                "owner": alice_id,
                "signingKey": alice.keys.signing_public_key,
                "epoch": 1,
                "members": []
            })),
            sharing: None,
            ..Default::default()
        });
        let mut store3 = LocalStore {
            workspace: ws3,
            revision: Some("ws-3".into()),
            generation: 1,
            pending: false,
            base: None,
            shared_lists: HashMap::new(),
            shared_categories: HashMap::new(),
            stamp: Default::default(),
        };
        let _ = take_gone_notices();
        let snap3 = capture_local_shared_snapshot(&store3.workspace);
        hydrate_and_sync_shared(&dir, &alice.acc, &alice.ws_key, &client, "tok", &mut store3, &snap3, now + 400);

        let moved_to_personal = store3
            .workspace
            .categories
            .iter()
            .filter(|c| !is_shared_category(c))
            .any(|c| c.lists.iter().any(|l| l.id == "overflow-local-1" && l.tasks.iter().any(|t| t.id == "t-overflow")));
        assert!(moved_to_personal, "Bug 21: overflow local list at 30-list cap must be set aside into personal category, not dropped");
        assert!(!take_gone_notices().is_empty(), "Bug 21: user should receive a notice when list is set aside");

        let _ = fs::remove_dir_all(&dir);
    }
}


enum CasSaveResult {
    Saved,
    Conflict(Value),
}

fn check_cas_rpc(res: Result<Value, HttpError>) -> Result<CasSaveResult, HttpError> {
    match res {
        Ok(Value::Array(mut rows)) => {
            if rows.is_empty() {
                Ok(CasSaveResult::Saved)
            } else {
                Ok(CasSaveResult::Conflict(rows.swap_remove(0)))
            }
        }
        Ok(_) => Err(HttpError::Status {
            status: 500,
            body: "Unexpected response from save RPC.".to_string(),
        }),
        Err(e) => Err(e),
    }
}

fn is_retryable_rotation_error(e: &HttpError) -> bool {
    matches!(e, HttpError::Status { body, .. } if body.contains("NS001"))
}

fn is_category_limit_error(e: &HttpError) -> bool {
    matches!(e, HttpError::Status { body, .. } if body.contains("NL007"))
}

fn fetch_category_rows(client: &SupabaseClient, token: &str, sc_id: &str) -> Option<HashMap<String, bool>> {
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

fn open_category_grant_for_acc(
    acc: &AccountState,
    keys: &AccountKeyBundle,
    client: &SupabaseClient,
    token: &str,
    sc_id: &str,
    owner: &str,
    skey: &str,
    floor: i64,
    fallback_epoch: i64,
) -> Option<(Zeroizing<[u8; 32]>, i64)> {
    let mrow_q = format!(
        "/rest/v1/noticas_category_members?category_id=eq.{sc_id}&user_id=eq.{}&select=epoch,role,wrapped_key,signature",
        acc.id
    );
    let Ok(Value::Array(mrows)) = client.rest_get(token, &mrow_q) else {
        return None;
    };
    let mrow = mrows.first()?;
    let g_epoch = mrow.get("epoch").and_then(|v| v.as_i64()).unwrap_or(fallback_epoch);
    let role = mrow.get("role").and_then(|v| v.as_str()).unwrap_or("editor");
    let wk = mrow.get("wrapped_key").and_then(|v| v.as_str()).unwrap_or("");
    let sig = mrow.get("signature").and_then(|v| v.as_str()).unwrap_or("");
    open_list_grant(
        &keys.private_key,
        skey,
        wk,
        sig,
        floor,
        &GrantSubject {
            list_id: sc_id,
            epoch: g_epoch,
            owner_id: owner,
            recipient_id: &acc.id,
            recipient_public_key: &keys.public_key,
            role,
            kind: GrantKind::Category,
        },
    )
    .ok()
    .map(|(k, _, _)| (k, g_epoch))
}

fn category_list_aside_message(category_name: &str, list_name: &str, home_name: Option<&str>) -> String {
    let where_to = match home_name {
        Some(name) => format!("It is in “{name}” now."),
        None => "It is in Recently deleted, where you can restore it once the category has room.".to_string(),
    };
    format!("“{category_name}” already holds {MAX_LISTS_PER_CATEGORY} lists, so “{list_name}” wasn’t shared. {where_to}")
}

fn set_aside_category_lists(store: &mut LocalStore, cat_idx: usize, lists: Vec<List>, now: i64) -> bool {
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
fn pick_promoted_category_list_id(
    sc_id: &str,
    own_list_id: &str,
    clean: &Value,
    cat_rows: &HashMap<String, bool>,
) -> Option<String> {
    let in_arr = |field: &str, id: &str| {
        clean
            .get(field)
            .and_then(|v| v.as_array())
            .is_some_and(|arr| arr.iter().any(|e| e.get("id").and_then(|v| v.as_str()) == Some(id)))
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
        if !in_arr("lists", &fresh) && !in_arr("deleted", &fresh) && !cat_rows.contains_key(&fresh) {
            return Some(fresh);
        }
    }
}

// How often an owner's device looks at invites still waiting for an account (shared-lists.js ASK_AGAIN), and
// checks its record of a list's people against the server (RECORD_AGAIN).
const ASK_AGAIN_MS: i64 = 60_000;
const RECORD_AGAIN_MS: i64 = 5 * 60_000;

/// The owner's background upkeep of the lists it shares, after each sync's look at them: invites to addresses that
/// have since got an account become grants, people the record lost are put back, and a list nobody else is on
/// any more is taken back as the owner's own (shared-lists.js considerInvites, considerRecord, takeBack).
/// Returns whether the workspace changed.
pub(crate) fn owner_upkeep(
    dir: &Path,
    acc: &AccountState,
    ws_key: &[u8; 32],
    client: &SupabaseClient,
    token: &str,
    store: &mut LocalStore,
    now: i64,
) -> bool {
    let Ok(keys) = open_account_key_bundle(acc, ws_key) else {
        return false;
    };
    let owned: Vec<(String, Value)> = store
        .workspace
        .categories
        .iter()
        .flat_map(|c| c.lists.iter())
        .filter(|l| !in_shared_category(l))
        .filter_map(|l| Some((l.shared_id.clone()?, l.shared.clone()?)))
        .filter(|(_, pin)| pin.get("owner").and_then(|v| v.as_str()) == Some(acc.id.as_str()))
        .collect();
    let mut dirty = false;
    let mut take_back = Vec::new();
    for (sid, pin) in owned {
        let members = pin.get("members").and_then(|v| v.as_array());
        // Taken back once everyone has gone: a list whose key never changed was just shared and waits for its
        // first person.
        let left_alone = pin.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1) > 1;
        if left_alone && members.is_some_and(|m| m.is_empty()) {
            if may_run(&format!("back:{sid}"), ROTATE_AGAIN_MS, now) {
                take_back.push(sid);
            }
            continue;
        }
        let waiting = members.is_some_and(|ms| {
            ms.iter().any(|m| {
                m.get("pending").is_some_and(|v| !v.is_null()) && m.get("removing").is_none_or(|v| v.is_null())
            })
        });
        let ask = waiting && may_run(&format!("ask:{sid}"), ASK_AGAIN_MS, now);
        let record = may_run(&format!("record:{sid}"), RECORD_AGAIN_MS, now);
        if ask || record {
            let before = find_list_by_shared_id(&store.workspace, &sid).and_then(|l| l.shared.clone());
            let _ = settle_owned_list(acc, &keys, client, token, store, &sid, &pin, now, ask);
            let after = find_list_by_shared_id(&store.workspace, &sid).and_then(|l| l.shared.clone());
            dirty |= before != after;
        }
    }
    // A request to take over a list of this account's that was declined or ran out is ended, and the person is told
    // the list is still theirs (shared-lists.js considerHandover).
    let owned_sids: HashSet<String> = store
        .workspace
        .categories
        .iter()
        .flat_map(|c| c.lists.iter())
        .filter(|l| l.shared.as_ref().and_then(|p| p.get("owner")).and_then(|v| v.as_str()) == Some(acc.id.as_str()))
        .filter_map(|l| l.shared_id.clone())
        .collect();
    if !owned_sids.is_empty() && may_run("handovers", ASK_AGAIN_MS, now) {
        let q = format!(
            "/rest/v1/noticas_list_handover_requests?from_owner=eq.{}&select=list_id,to_user,expires_at,declined_at",
            acc.id
        );
        if let Ok(Value::Array(rows)) = client.rest_get(token, &q) {
            for row in rows {
                let sid = row.get("list_id").and_then(|v| v.as_str()).unwrap_or("");
                if !owned_sids.contains(sid) {
                    continue;
                }
                let declined = row.get("declined_at").is_some_and(|v| !v.is_null());
                let expires = row
                    .get("expires_at")
                    .and_then(|v| v.as_str())
                    .and_then(|t| chrono_ms(t))
                    .unwrap_or(i64::MAX);
                if !declined && expires > now {
                    continue;
                }
                let ended = client.rpc(token, "noticas_withdraw_list_handover", &json!({ "p_list_id": sid, "p_ended": true }));
                if ended.ok().and_then(|v| v.as_bool()) != Some(true) {
                    continue;
                }
                let to = row.get("to_user").and_then(|v| v.as_str()).unwrap_or("");
                let list = find_list_by_shared_id(&store.workspace, sid);
                let name = list.map(|l| l.name.clone()).unwrap_or_default();
                let who = list
                    .and_then(|l| l.shared.as_ref())
                    .and_then(|p| p.get("members"))
                    .and_then(|v| v.as_array())
                    .and_then(|ms| ms.iter().find(|m| m.get("id").and_then(|v| v.as_str()) == Some(to)))
                    .and_then(|m| m.get("email").and_then(|v| v.as_str()))
                    .filter(|e| !e.is_empty())
                    .unwrap_or("The person you asked")
                    .to_string();
                let message = if declined {
                    format!("{who} said no to taking over “{name}”. It is still yours.")
                } else {
                    format!("{who} didn’t answer in time about taking over “{name}”. It is still yours.")
                };
                push_notice(json!({ "message": message }));
            }
        }
    }

    // Shared categories of this account's: invites still waiting for an account become grants, and a category
    // nobody else is in any more is taken back (shared-categories.js settle).
    let owned_cats: Vec<(String, Value)> = store
        .workspace
        .categories
        .iter()
        .filter_map(|c| Some((c.shared_category_id.clone()?, c.shared_category.clone()?)))
        .filter(|(_, pin)| pin.get("owner").and_then(|v| v.as_str()) == Some(acc.id.as_str()))
        .collect();
    for (sc_id, pin) in owned_cats {
        let members = pin.get("members").and_then(|v| v.as_array()).cloned();
        let left_alone = pin.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1) > 1;
        if left_alone && members.as_ref().is_some_and(|m| m.is_empty()) {
            if !may_run(&format!("back:{sc_id}"), ROTATE_AGAIN_MS, now) {
                continue;
            }
            let rows = client.rest_get(
                token,
                &format!("/rest/v1/noticas_category_members?category_id=eq.{sc_id}&select=user_id"),
            );
            let Ok(Value::Array(rows)) = rows else { continue };
            if rows.iter().any(|r| r.get("user_id").and_then(|v| v.as_str()) != Some(acc.id.as_str())) {
                continue;
            }
            let res = execute_share_action(
                dir, acc, ws_key, client, token, store,
                &json!({ "type": "unshare_category", "sharedCategoryId": sc_id }),
            );
            dirty |= serde_json::from_str::<Value>(&res).ok().and_then(|v| v.get("ok")?.as_bool()) == Some(true);
            continue;
        }
        let waiting: Vec<String> = members
            .unwrap_or_default()
            .iter()
            .filter(|m| m.get("pending").is_some_and(|v| !v.is_null()) && m.get("removing").is_none_or(|v| v.is_null()))
            .filter_map(|m| m.get("email").and_then(|v| v.as_str()).map(str::to_string))
            .collect();
        if !waiting.is_empty() && may_run(&format!("ask:{sc_id}"), ASK_AGAIN_MS, now) {
            let before = find_cat_by_shared_id(&store.workspace, &sc_id).and_then(|c| c.shared_category.clone());
            for em in waiting {
                let _ = invite_to_category_helper(acc, &keys, client, token, store, &sc_id, &em, now);
            }
            let after = find_cat_by_shared_id(&store.workspace, &sc_id).and_then(|c| c.shared_category.clone());
            dirty |= before != after;
        }
    }
    for sid in take_back {
        // Only when the server, too, shows nobody but the owner on it.
        let rows = client.rest_get(token, &format!("/rest/v1/noticas_list_members?list_id=eq.{sid}&select=user_id"));
        let Ok(Value::Array(rows)) = rows else { continue };
        if rows.iter().any(|r| r.get("user_id").and_then(|v| v.as_str()) != Some(acc.id.as_str())) {
            continue;
        }
        let res = execute_share_action(dir, acc, ws_key, client, token, store, &json!({ "type": "unshare_list", "sharedId": sid }));
        dirty |= serde_json::from_str::<Value>(&res).ok().and_then(|v| v.get("ok")?.as_bool()) == Some(true);
    }
    dirty
}

/// The people the owner's record marks as being removed (`removing`), whom a change of key leaves out.
fn removing_ids(pin: &Value) -> Vec<String> {
    pin.get("members")
        .and_then(|v| v.as_array())
        .map(|ms| {
            ms.iter()
                .filter(|m| m.get("removing").is_some_and(|v| !v.is_null()))
                .filter_map(|m| m.get("id").and_then(|v| v.as_str()).map(str::to_string))
                .collect()
        })
        .unwrap_or_default()
}

/// A shared category gone for this account leaves the board, and the person is told why from the server's note,
/// which is then cleared (shared-categories.js lost). When it was the open category, the one that takes its place
/// is open. Returns whether the board changed.
fn category_lost(client: &SupabaseClient, token: &str, store: &mut LocalStore, acc: &AccountState, sc_id: &str) -> bool {
    let Some(index) = store.workspace.categories.iter().position(|c| c.shared_category_id.as_deref() == Some(sc_id)) else {
        return false;
    };
    let notes = client
        .rest_get(token, &format!("/rest/v1/noticas_category_notices?category_id=eq.{sc_id}&select=reason"))
        .ok()
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default();
    let cat = store.workspace.categories.remove(index);
    let owner = cat.shared_category.as_ref().and_then(|p| p.get("owner")).and_then(|v| v.as_str()) == Some(acc.id.as_str());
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
            "owner_deleted" => format!("“{name}” is gone, because the person who shared it deleted their account."),
            _ => format!("“{name}” was deleted by the person who shared it."),
        };
        push_notice(json!({ "message": message }));
    }
    if !notes.is_empty() {
        let _ = client.rpc(token, "noticas_clear_category_notice", &json!({ "p_category_id": sc_id }));
    }
    true
}

/// A shared list's deletions as the board's Recently deleted holds them.
fn shared_trash_entries(content: &Value, cat_id: &str, list_id: &str, sid: &str) -> Vec<TrashEntry> {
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
    list.kind = content.get("kind").and_then(|v| v.as_str()).map(|s| s.to_string());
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
    let mut workspace_dirty = false;
    let mut confirmed_lists: HashSet<String> = HashSet::new();

    // 1. Hydrate and propagate edits for shared categories
    let mut cat_list_keys: HashMap<String, HashMap<String, String>> = HashMap::new();
    let mut cat_epochs: HashMap<String, i64> = HashMap::new();
    let mut category_rotations: Vec<(String, Vec<String>)> = Vec::new();
    let mut gone_categories: Vec<String> = Vec::new();
    let sc_ids: Vec<String> = store
        .workspace
        .categories
        .iter()
        .filter_map(|c| c.shared_category_id.clone())
        .collect();

    for sc_id in sc_ids {
        let Some(cat_idx) = store
            .workspace
            .categories
            .iter()
            .position(|c| c.shared_category_id.as_deref() == Some(sc_id.as_str()))
        else {
            continue;
        };
        let Some(pin) = store.workspace.categories[cat_idx].shared_category.clone() else {
            continue;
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
            continue;
        };
        let (Some(crow), Some(mrow)) = (crows.first(), mrows.first()) else {
            // The server answered with no row or no grant: the category is gone for this account, deleted or
            // this account taken out of it (shared-categories.js refresh → lost).
            gone_categories.push(sc_id.clone());
            continue;
        };
        let mut epoch = crow.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1);
        let mut floor = pin.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1);
        let owner = pin.get("owner").and_then(|v| v.as_str()).unwrap_or("");
        // Someone went from a category of this account's (the server marks it), or the record says someone is to
        // be removed: it gets a new key, with them left out (shared-categories.js considerRotation).
        if owner == acc.id {
            let removed = removing_ids(&pin);
            let due = crow.get("rotation_due").and_then(|v| v.as_bool()) == Some(true) || !removed.is_empty();
            if due && rotation_may_run(&sc_id, now) {
                category_rotations.push((sc_id.clone(), removed));
            }
        }
        let skey = pin.get("signingKey").and_then(|v| v.as_str()).unwrap_or("");
        let role = mrow.get("role").and_then(|v| v.as_str()).unwrap_or("editor");
        let wk = mrow.get("wrapped_key").and_then(|v| v.as_str()).unwrap_or("");
        let sig = mrow.get("signature").and_then(|v| v.as_str()).unwrap_or("");
        let subj = GrantSubject {
            list_id: &sc_id,
            epoch: mrow.get("epoch").and_then(|v| v.as_i64()).unwrap_or(epoch),
            owner_id: owner,
            recipient_id: &acc.id,
            recipient_public_key: &keys.public_key,
            role,
            kind: GrantKind::Category,
        };
        let Ok((mut ckey, _, _)) = open_list_grant(&keys.private_key, skey, wk, sig, floor, &subj) else {
            continue;
        };
        if epoch > floor {
            if let Some(p) = store.workspace.categories[cat_idx]
                .shared_category
                .as_mut()
                .and_then(|v| v.as_object_mut())
            {
                p.insert("epoch".to_string(), Value::from(epoch));
                workspace_dirty = true;
            }
            floor = epoch;
        }
        cat_epochs.insert(sc_id.clone(), epoch);
        let mut rev = crow.get("revision").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let mut gen = crow.get("generation").and_then(|v| v.as_u64()).unwrap_or(1);
        let ct = crow.get("ciphertext").and_then(|v| v.as_str()).unwrap_or("");
        let Ok((raw, dec_gen)) = decrypt_shared_category(&ckey, &sc_id, &rev, epoch, ct, floor) else {
            continue;
        };
        gen = gen.max(dec_gen);
        let Ok(mut clean) = read_shared_category(&raw) else {
            continue;
        };

        // Fetch all list rows for this category (live and soft-deleted) before promoting local lists so a
        // soft-deleted row from the past 30 days is never collided with.
        let (mut cat_rows, cat_rows_ok) = match fetch_category_rows(client, token, &sc_id) {
            Some(m) => (m, true),
            None => (HashMap::new(), false),
        };

        let mut had_cat_edits = false;
        let mut cat_save_failed = false;
        let mut nl007_orig_ids: HashSet<String> = HashSet::new();

        // Propagate local shared-category rename/icon/order or newly added lists
        if let Some((loc_name, loc_icon, _loc_order, new_own_lists)) = snapshot.categories.get(&sc_id) {
            let prev_cached = store.shared_categories.get(&sc_id).cloned();
            let prev_name = prev_cached.as_ref().and_then(|v| v.get("name")).and_then(|v| v.as_str());
            let prev_icon = prev_cached.as_ref().and_then(|v| v.get("icon")).and_then(|v| v.as_str());
            let mut final_promoted: Vec<(String, String, Value, Zeroizing<[u8; 32]>, List)> = Vec::new();

            for attempt in 0..MAX_CAS_RETRIES {
                let mut trial = clean.clone();
                let mut cat_changed = false;
                if prev_name.is_some() && prev_name != Some(loc_name.as_str()) {
                    if let Some(obj) = trial.as_object_mut() {
                        obj.insert("name".to_string(), Value::String(loc_name.clone()));
                        if let Some(at) = obj.get_mut("at").and_then(|v| v.as_object_mut()) {
                            at.insert("name".to_string(), Value::from(now));
                        }
                        cat_changed = true;
                    }
                }
                if prev_cached.is_some() && prev_icon != loc_icon.as_deref() {
                    if let Some(obj) = trial.as_object_mut() {
                        obj.insert(
                            "icon".to_string(),
                            loc_icon.as_ref().map(|s| Value::String(s.clone())).unwrap_or(Value::Null),
                        );
                        if let Some(at) = obj.get_mut("at").and_then(|v| v.as_object_mut()) {
                            at.insert("icon".to_string(), Value::from(now));
                        }
                        cat_changed = true;
                    }
                }

                // Promote newly added personal lists or retry already-recorded entries missing server list rows.
                let mut promoted_lists: Vec<(String, String, Value, Zeroizing<[u8; 32]>, List)> = Vec::new();
                if cat_rows_ok {
                    for own_list in new_own_lists {
                        let Some(sid) = pick_promoted_category_list_id(&sc_id, &own_list.id, &trial, &cat_rows) else {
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
                            .and_then(|arr| arr.iter().position(|e| e.get("id").and_then(|v| v.as_str()) == Some(sid.as_str())));

                        let lkey = if let Some(idx) = existing_idx {
                            let existing_k = trial["lists"][idx]
                                .get("keys")
                                .and_then(|v| v.get(&ep_str))
                                .and_then(|v| v.as_str())
                                .and_then(import_list_key);
                            if let Some(k) = existing_k {
                                k
                            } else if let Ok((nk, _)) = new_list_key(epoch) {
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
                            let Ok((nk, _)) = new_list_key(epoch) else { continue };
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
                    clean = trial;
                    final_promoted = promoted_lists;
                    break;
                }

                had_cat_edits = true;
                let nrev = random_uuid();
                let ngen = gen + 1;
                let Ok(nct) = encrypt_shared_category(&ckey, &sc_id, &nrev, ngen, epoch, &trial) else {
                    cat_save_failed = true;
                    break;
                };
                match check_cas_rpc(client.rpc(
                    token,
                    "noticas_save_shared_category",
                    &json!({
                        "p_id": sc_id,
                        "p_expected_revision": rev,
                        "p_new_revision": nrev,
                        "p_epoch": epoch,
                        "p_ciphertext": nct,
                    }),
                )) {
                    Ok(CasSaveResult::Saved) => {
                        clean = trial;
                        rev = nrev;
                        gen = ngen;
                        final_promoted = promoted_lists;
                        break;
                    }
                    Ok(CasSaveResult::Conflict(saved)) => {
                        if attempt + 1 >= MAX_CAS_RETRIES {
                            cat_save_failed = true;
                            break;
                        }
                        let new_ep = saved.get("epoch").and_then(|v| v.as_i64()).unwrap_or(epoch);
                        let new_rev = saved.get("revision").and_then(|v| v.as_str()).unwrap_or("").to_string();
                        let new_gen = saved.get("generation").and_then(|v| v.as_u64()).unwrap_or(gen);
                        let new_ct = saved.get("ciphertext").and_then(|v| v.as_str()).unwrap_or("");
                        if new_ep > epoch {
                            let Some((nk, _)) = open_category_grant_for_acc(
                                acc, &keys, client, token, &sc_id, owner, skey, floor, new_ep,
                            ) else {
                                cat_save_failed = true;
                                break;
                            };
                            ckey = nk;
                            epoch = new_ep;
                            floor = new_ep;
                            cat_epochs.insert(sc_id.clone(), epoch);
                            if let Some(p) = store.workspace.categories[cat_idx]
                                .shared_category
                                .as_mut()
                                .and_then(|v| v.as_object_mut())
                            {
                                p.insert("epoch".to_string(), Value::from(epoch));
                                workspace_dirty = true;
                            }
                        }
                        let Ok((sraw, sdec_gen)) = decrypt_shared_category(&ckey, &sc_id, &new_rev, epoch, new_ct, floor) else {
                            cat_save_failed = true;
                            break;
                        };
                        let Ok(sclean) = read_shared_category(&sraw) else {
                            cat_save_failed = true;
                            break;
                        };
                        clean = sclean;
                        rev = new_rev;
                        gen = new_gen.max(sdec_gen);
                        if let Some(rows_now) = fetch_category_rows(client, token, &sc_id) {
                            cat_rows = rows_now;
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
                    let Ok(lct) = encrypt_shared_list(&lkey, &sid, &lrev, 1, epoch, &content) else {
                        continue;
                    };
                    match client.rpc(
                        token,
                        "noticas_create_category_list",
                        &json!({
                            "p_category_id": sc_id,
                            "p_list_id": sid,
                            "p_revision": lrev,
                            "p_epoch": epoch,
                            "p_ciphertext": lct,
                        }),
                    ) {
                        Ok(_) => {
                            cat_rows.insert(sid.clone(), false);
                            let _ = copy_task_images(dir, client, token, &own_list.tasks, &acc.id, &sid, false);
                            store.shared_lists.insert(
                                sid.clone(),
                                json!({
                                    "content": content,
                                    "key": export_list_key(&lkey),
                                    "epoch": epoch,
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
                            workspace_dirty = true;
                        }
                        Err(e) if is_category_limit_error(&e) => {
                            nl007_orig_ids.insert(orig_id);
                            break;
                        }
                        Err(_) => {}
                    }
                }
            }
        }

        let live_cat_rows: HashSet<String> = cat_rows
            .iter()
            .filter_map(|(id, is_deleted)| (!*is_deleted).then(|| id.clone()))
            .collect();

        if !cat_save_failed || !had_cat_edits {
            store.shared_categories.insert(sc_id.clone(), clean.clone());
        }
        let mut aside_lists: Vec<List> = Vec::new();
        {
            let cat = &mut store.workspace.categories[cat_idx];
            if !cat_save_failed || !had_cat_edits {
                if let Some(n) = clean.get("name").and_then(|v| v.as_str()) {
                    if cat.name != n {
                        cat.name = n.to_string();
                        workspace_dirty = true;
                    }
                }
                if let Some(ic) = clean.get("icon").and_then(|v| v.as_str()) {
                    if cat.icon.as_deref() != Some(ic) {
                        cat.icon = Some(ic.to_string());
                        workspace_dirty = true;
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
                            cat_list_keys.insert(lid.to_string(), km);
                        }
                        if !live_cat_rows.is_empty() && !live_cat_rows.contains(lid) {
                            continue;
                        }
                        let ptr = existing.remove(lid).unwrap_or_else(|| {
                            workspace_dirty = true;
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
        workspace_dirty |= set_aside_category_lists(store, cat_idx, aside_lists, now);
        let _ = (rev, gen);
    }

    // 2. Hydrate & 3-way merge all shared lists
    let mut needs_rotation_after_handover: Vec<String> = Vec::new();
    let mut list_rotations: Vec<(String, Vec<String>)> = Vec::new();
    let mut gone_lists: Vec<String> = Vec::new();
    // Lists of the person's own to go beside a full shared list, with what didn't fit (settle() on the web).
    let mut beside_lists: Vec<(String, List)> = Vec::new();
    // Each shown shared list's deletions, as the board's Recently deleted holds them (shared-lists.js board()).
    let mut shown_trash: Vec<(String, Vec<TrashEntry>)> = Vec::new();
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
            let (Some(sid), Some(mut pin)) = (list.shared_id.clone(), list.shared.clone()) else {
                continue;
            };
            let list_q = format!(
                "/rest/v1/noticas_shared_lists?id=eq.{sid}&select=id,owner_id,epoch,revision,generation,ciphertext,rotation_due"
            );
            let lrows: Vec<Value> = match &heads {
                Some(h) => h.get(&sid).cloned().into_iter().collect(),
                None => match client.rest_get(token, &list_q) {
                    Ok(Value::Array(rows)) => rows,
                    _ => continue,
                },
            };
            let Some(lrow) = lrows.first() else {
                if in_shared_category(list) {
                    list.unavailable = Some("gone".to_string());
                    continue;
                }
                // As the web's shared-lists gone(): the list goes from the board, and the server's note says why.
                let note = client
                    .rest_get(
                        token,
                        &format!("/rest/v1/noticas_list_notices?list_id=eq.{sid}&user_id=eq.{}&select=reason,other_user", acc.id),
                    )
                    .ok()
                    .and_then(|v| v.as_array().and_then(|a| a.first().cloned()));
                if note.is_some() {
                    let _ = client.rpc(token, "noticas_clear_list_notice", &json!({ "p_list_id": sid }));
                }
                let reason = note.as_ref().and_then(|n| n.get("reason")).and_then(|v| v.as_str()).unwrap_or("");
                let other = note.as_ref().and_then(|n| n.get("other_user")).and_then(|v| v.as_str()).unwrap_or("");
                let own = pin.get("owner").and_then(|v| v.as_str()) == Some(acc.id.as_str());
                let taker = pin
                    .get("members")
                    .and_then(|m| m.as_array())
                    .and_then(|m| m.iter().find(|x| x.get("id").and_then(|v| v.as_str()) == Some(other)))
                    .and_then(|x| x.get("email").and_then(|v| v.as_str()))
                    .unwrap_or("")
                    .to_string();
                // What this device changed in a list of its own and never sent is kept as a recovery copy
                // (shared-lists.js gone()); of a list shared with this person nothing is kept.
                let unsent = own
                    && match (store.shared_lists.get(&sid).map(|v| v.get("content").unwrap_or(v)), snapshot.lists.get(&sid)) {
                        (Some(prev), Some((local, trash))) => stamp_shared_list(Some(prev), local, trash, now) != *prev,
                        _ => false,
                    };
                let kept = unsent
                    && snapshot
                        .lists
                        .get(&sid)
                        .is_some_and(|(local, _)| crate::recovery::keep(dir, &acc.id, local, now));
                if let Some(msg) = gone_message(&list.name, own, reason, &taker, kept) {
                    if let Ok(mut v) = GONE_NOTICES.lock() {
                        v.push(json!({ "message": msg, "copies": kept }));
                    }
                }
                gone_lists.push(list.id.clone());
                continue;
            };
            let epoch = lrow.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1);
            let row_owner = lrow.get("owner_id").and_then(|v| v.as_str()).unwrap_or("");
            let in_cat = in_shared_category(list);
            // Someone went from a list of this account's (the server marks it), or the record says someone is to be
            // removed: it gets a new key with them left out, so they can't read what is written from now on
            // (shared-lists.js considerRotation). A list in a shared category changes key with its category.
            if !in_cat && row_owner == acc.id && pin.get("owner").and_then(|v| v.as_str()) == Some(acc.id.as_str()) {
                let removed = removing_ids(&pin);
                let due = lrow.get("rotation_due").and_then(|v| v.as_bool()) == Some(true) || !removed.is_empty();
                if due && rotation_may_run(&sid, now) {
                    list_rotations.push((sid.clone(), removed));
                }
            }

            if !in_cat {
                let pinned_owner = pin.get("owner").and_then(|v| v.as_str()).unwrap_or("");
                if !row_owner.is_empty() && row_owner != pinned_owner {
                    if let Some((mut new_pin, members)) =
                        follow_handovers(client, token, &sid, &pin, row_owner)
                    {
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
                                needs_rotation_after_handover.push(sid.clone());
                            }
                        } else if let Some(heir) = members.iter().find(|m| m.id == row_owner) {
                            if let Some(obj) = new_pin.as_object_mut() {
                                obj.insert("email".to_string(), Value::String(heir.email.clone()));
                                obj.remove("members");
                            }
                        }
                        pin = new_pin.clone();
                        list.shared = Some(new_pin);
                        workspace_dirty = true;
                    } else {
                        list.unavailable = Some("grant".to_string());
                        continue;
                    }
                }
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
            let kept = store.shared_lists.get(&sid).filter(|v| {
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
                    shown_trash.push((sid.clone(), shared_trash_entries(&content, &cat_id, &list.id, &sid)));
                    show_shared_content(list, &content);
                    confirmed_lists.insert(sid.clone());
                    continue;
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
                    _ => continue,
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
                open_my_list_grant(acc, &keys, client, token, &sid, &pin, epoch)
            {
                lkey = Some(k);
                my_role = role.clone();
                if g_epoch > floor {
                    if let Some(obj) = pin.as_object_mut() {
                        obj.insert("epoch".to_string(), Value::from(g_epoch));
                        list.shared = Some(pin.clone());
                        workspace_dirty = true;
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
                        workspace_dirty = true;
                    }
                }
            }

            let Some(k) = lkey else {
                list.unavailable = Some("grant".to_string());
                continue;
            };

            let mut rev = lrow.get("revision").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let ct = lrow.get("ciphertext").and_then(|v| v.as_str()).unwrap_or("");
            let gen = lrow.get("generation").and_then(|v| v.as_u64()).unwrap_or(1);
            let mut floor = floor;
            let mut row_epoch = epoch;
            let Ok((raw, dec_gen)) = decrypt_shared_list(&k, &sid, &rev, row_epoch, ct, floor) else {
                list.unavailable = Some("decrypt".to_string());
                continue;
            };
            let mut cur_gen = gen.max(dec_gen);
            let Ok(mut clean) = read_shared_list(&raw, now) else {
                list.unavailable = Some("invalid".to_string());
                continue;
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
            let prev_content = store
                .shared_lists
                .get(&sid)
                .map(|v| v.get("content").unwrap_or(v));
            let prev_tasks: Vec<String> = prev_content
                .and_then(|v| v.get("tasks"))
                .and_then(|t| t.as_array())
                .map(|a| a.iter().filter_map(|x| x.get("id").and_then(|v| v.as_str()).map(str::to_string)).collect())
                .unwrap_or_default();
            let prev_copy: Option<Value> = prev_content.cloned();
            let shown_name = list.name.clone();
            let mut clash_entries: HashSet<String> = HashSet::new();
            let mut save_succeeded = true;
            let mut final_merged = None;
            let can_write = my_role != "viewer";
            if can_write {
                if let (Some(prev), Some((local_list, local_trash))) =
                    (prev_content, snapshot.lists.get(&sid))
                {
                    let stamped = stamp_shared_list(Some(prev), local_list, local_trash, now);
                    if stamped != *prev || save_epoch > row_epoch {
                        for attempt in 0..MAX_CAS_RETRIES {
                            let merged = merge_shared_list(Some(prev), &stamped, &clean, now);
                            if let Some(mc) = merged.content.as_ref().filter(|mc| **mc != clean || save_epoch > row_epoch) {
                                let nrev = random_uuid();
                                let ngen = cur_gen + 1;
                                let Ok(nct) = encrypt_shared_list(&save_key, &sid, &nrev, ngen, save_epoch, mc) else {
                                    save_succeeded = false;
                                    break;
                                };
                                match check_cas_rpc(client.rpc(
                                    token,
                                    "noticas_save_shared_list",
                                    &json!({
                                        "p_id": sid,
                                        "p_expected_revision": rev,
                                        "p_new_revision": nrev,
                                        "p_epoch": save_epoch,
                                        "p_ciphertext": nct,
                                    }),
                                )) {
                                    Ok(CasSaveResult::Saved) => {
                                        clean = mc.clone();
                                        synced_rev = nrev;
                                        cur_gen = ngen;
                                        final_merged = Some(merged);
                                        break;
                                    }
                                    Ok(CasSaveResult::Conflict(saved)) => {
                                        if attempt + 1 >= MAX_CAS_RETRIES {
                                            save_succeeded = false;
                                            break;
                                        }
                                        let new_ep = saved.get("epoch").and_then(|v| v.as_i64()).unwrap_or(row_epoch);
                                        let new_rev = saved.get("revision").and_then(|v| v.as_str()).unwrap_or("").to_string();
                                        let new_gen = saved.get("generation").and_then(|v| v.as_u64()).unwrap_or(cur_gen);
                                        let new_ct = saved.get("ciphertext").and_then(|v| v.as_str()).unwrap_or("");
                                        let dk = if in_cat {
                                            cat_list_keys
                                                .get(&sid)
                                                .and_then(|km| km.get(&new_ep.to_string()))
                                                .and_then(|ks| import_list_key(ks))
                                                .or_else(|| (new_ep == save_epoch).then(|| save_key.clone()))
                                                .or_else(|| (new_ep == row_epoch).then(|| k.clone()))
                                        } else if new_ep == save_epoch {
                                            Some(save_key.clone())
                                        } else if new_ep == row_epoch {
                                            Some(k.clone())
                                        } else {
                                            open_my_list_grant(acc, &keys, client, token, &sid, &pin, new_ep)
                                                .map(|(dk, g_ep, _)| {
                                                    if g_ep > floor {
                                                        floor = g_ep;
                                                        if let Some(obj) = pin.as_object_mut() {
                                                            obj.insert("epoch".to_string(), Value::from(g_ep));
                                                            list.shared = Some(pin.clone());
                                                            workspace_dirty = true;
                                                        }
                                                    }
                                                    dk
                                                })
                                        };
                                        let Some(dk) = dk else {
                                            save_succeeded = false;
                                            break;
                                        };
                                        let Ok((sraw, sdec_gen)) = decrypt_shared_list(&dk, &sid, &new_rev, new_ep, new_ct, floor) else {
                                            save_succeeded = false;
                                            break;
                                        };
                                        let Ok(sclean) = read_shared_list(&sraw, now) else {
                                            save_succeeded = false;
                                            break;
                                        };
                                        rev = new_rev;
                                        row_epoch = new_ep;
                                        cur_gen = new_gen.max(sdec_gen);
                                        clean = sclean;
                                        synced_rev = rev.clone();
                                        if row_epoch > save_epoch {
                                            save_epoch = row_epoch;
                                            save_key = dk;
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
                            // Leave store.shared_lists and list.tasks untouched so local edits retry cleanly next sync.
                            continue;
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
                                beside_lists.push((
                                    list.id.clone(),
                                    List {
                                        id: random_uuid(),
                                        name: shown_name.clone(),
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
                                push_notice(json!({ "message": format!("“{shown_name}” is full. {} in a list of your own next to it.",
                                    if n == 1 { "The item you added is".to_string() } else { format!("The {n} items you added are") }) }));
                            }
                            if merged.content.is_none() {
                                let _ = crate::recovery::keep(dir, &acc.id, local_list, now);
                                push_notice(json!({ "message": format!("Your changes to “{shown_name}” couldn’t be combined with the others’. Your version is in Recovery copies.") }));
                            }
                        }
                    }
                }
            }

            // Text of this device's that a newer edit made elsewhere replaced: it waits in Recently deleted, and the
            // person is told (shared-lists.js ownReplaced). A clash this device found itself has been said already.
            if let (Some(prev), Some((local, _))) = (&prev_copy, snapshot.lists.get(&sid)) {
                let had: HashSet<&str> = prev
                    .get("trash")
                    .and_then(|t| t.as_array())
                    .map(|a| a.iter().filter_map(|e| e.get("entity").and_then(|x| x.get("id")).and_then(|v| v.as_str())).collect())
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
                                let wrote = if field == "title" { &mine.title } else { &mine.details };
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
            if let Some(prev) = &prev_copy {
                let stays: HashSet<&str> = clean
                    .get("tasks")
                    .and_then(|t| t.as_array())
                    .map(|a| a.iter().filter_map(|x| x.get("id").and_then(|v| v.as_str())).collect())
                    .unwrap_or_default();
                if prev_tasks.iter().filter(|id| !stays.contains(id.as_str())).count() > noticas_core::model::TRASH_LIMIT {
                    if let Ok(tasks) = serde_json::from_value::<Vec<Item>>(prev.get("tasks").cloned().unwrap_or(Value::Null)) {
                        let mut before = list.clone();
                        before.tasks = tasks;
                        let _ = crate::recovery::keep(dir, &acc.id, &before, now);
                    }
                    push_notice(json!({ "message": format!("Many items were removed from “{shown_name}”. A copy from before is in Recovery copies.") }));
                }
            }
            shown_trash.push((sid.clone(), shared_trash_entries(&clean, &cat_id, &list.id, &sid)));
            // A list saved here under a newer epoch than the server's head is read again next time.
            store.shared_lists.insert(
                sid.clone(),
                json!({
                    "content": clean,
                    "key": export_list_key(&save_key),
                    "epoch": save_epoch,
                    "revision": if save_epoch == row_epoch { synced_rev.clone() } else { String::new() },
                }),
            );
            show_shared_content(list, &clean);
            confirmed_lists.insert(sid.clone());
        }
    }

    if !shown_trash.is_empty() {
        let shown: HashSet<&str> = shown_trash.iter().map(|(sid, _)| sid.as_str()).collect();
        let mut trash: Vec<TrashEntry> = store
            .workspace
            .trash
            .iter()
            .filter(|e| e.shared.as_deref().is_none_or(|sid| !shown.contains(sid)))
            .cloned()
            .collect();
        for (_, entries) in &shown_trash {
            trash.extend(entries.iter().cloned());
        }
        trash.sort_by_key(|e| e.deleted.unwrap_or(0));
        if trash != store.workspace.trash {
            store.workspace.trash = trash;
            workspace_dirty = true;
        }
    }
    for (next_to, beside) in beside_lists {
        if let Some(cat) = store.workspace.categories.iter_mut().find(|c| c.lists.iter().any(|l| l.id == next_to)) {
            let at = cat.lists.iter().position(|l| l.id == next_to).map_or(cat.lists.len(), |i| i + 1);
            cat.lists.insert(at, beside);
            workspace_dirty = true;
        }
    }
    if !gone_lists.is_empty() {
        for cat in &mut store.workspace.categories {
            cat.lists.retain(|l| {
                let gone = gone_lists.contains(&l.id);
                if gone {
                    if let Some(sid) = &l.shared_id {
                        store.shared_lists.remove(sid);
                        store.workspace.trash.retain(|e| e.shared.as_deref() != Some(sid.as_str()));
                    }
                }
                !gone
            });
        }
        workspace_dirty = true;
    }

    for sid in needs_rotation_after_handover {
        if rotate_shared_list_key(acc, &keys, client, token, store, &sid, &[], now).is_ok() {
            workspace_dirty = true;
            confirmed_lists.remove(&sid);
        }
    }
    for (sid, removed) in list_rotations {
        if rotate_shared_list_key(acc, &keys, client, token, store, &sid, &removed, now).is_ok() {
            workspace_dirty = true;
            confirmed_lists.remove(&sid);
        }
    }
    for sc_id in gone_categories {
        workspace_dirty |= category_lost(client, token, store, acc, &sc_id);
    }
    for (sc_id, removed) in category_rotations {
        if rotate_shared_category_key(acc, &keys, client, token, store, &sc_id, &removed, now).is_ok() {
            workspace_dirty = true;
            if let Some(cat) = find_cat_by_shared_id(&store.workspace, &sc_id) {
                for l in &cat.lists {
                    if let Some(ref sid) = l.shared_id {
                        confirmed_lists.remove(sid);
                    }
                }
            }
        }
    }

    (workspace_dirty, confirmed_lists)
}

/// The owner's upkeep of a list it shares (shared-lists.js considerInvites and considerRecord): an invite to an
/// address that has since got an account is turned into a grant (`settle_invites`), and someone the owner's signature
/// gave the key to whom the record lost is put back (always). Returns the list's member rows as the server has them.
fn settle_owned_list(
    acc: &AccountState,
    keys: &AccountKeyBundle,
    client: &SupabaseClient,
    token: &str,
    store: &mut LocalStore,
    sid: &str,
    pin: &Value,
    now: i64,
    settle_invites: bool,
) -> Vec<Value> {
    let record_snapshot = if !settle_invites { Vec::new() } else { pin
        .get("members")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default() };
    for m in &record_snapshot {
        if m.get("pending").is_some_and(|v| !v.is_null()) {
            let em = m.get("email").and_then(|v| v.as_str()).unwrap_or("");
            let rl = m.get("role").and_then(|v| v.as_str()).unwrap_or("editor");
            if !em.is_empty() {
                let _ = invite_to_list_helper(acc, &keys, client, token, store, sid, em, rl, now);
            }
        }
    }
    // Recover any provenPeople missing from local record
    let cur_epoch = pin.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1);
    let mrows = match client.rest_get(
        token,
        &format!("/rest/v1/noticas_list_members?list_id=eq.{sid}&select=user_id,epoch,role,wrapped_key,signature,accepted_at"),
    ) {
        Ok(Value::Array(a)) => a,
        _ => Vec::new(),
    };
    let current_record = find_list_by_shared_id(&store.workspace, sid)
        .and_then(|l| l.shared.as_ref())
        .and_then(|p| p.get("members"))
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let known_ids: HashSet<String> = current_record
        .iter()
        .filter(|m| m.get("pending").is_none_or(|v| v.is_null()))
        .filter_map(|m| m.get("id").and_then(|v| v.as_str()).map(|s| s.to_string()))
        .collect();
    let missing_rows: Vec<&Value> = mrows
        .iter()
        .filter(|r| {
            let uid = r.get("user_id").and_then(|v| v.as_str()).unwrap_or("");
            uid != acc.id
                && r.get("epoch").and_then(|v| v.as_i64()) == Some(cur_epoch)
                && !known_ids.contains(uid)
        })
        .collect();
    if !missing_rows.is_empty() {
        if let Ok(Value::Array(pkeys)) =
            client.rpc(token, "noticas_list_people_keys", &json!({ "p_list_id": sid }))
        {
            let mut recovered = Vec::new();
            for r in missing_rows {
                let uid = r.get("user_id").and_then(|v| v.as_str()).unwrap_or("");
                let role = r.get("role").and_then(|v| v.as_str()).unwrap_or("editor");
                let wk = r.get("wrapped_key").and_then(|v| v.as_str()).unwrap_or("");
                let sig = r.get("signature").and_then(|v| v.as_str()).unwrap_or("");
                if let Some(pk_row) =
                    pkeys.iter().find(|p| p.get("user_id").and_then(|v| v.as_str()) == Some(uid))
                {
                    let pk = pk_row.get("public_key").and_then(|v| v.as_str()).unwrap_or("");
                    let em = pk_row
                        .get("email")
                        .and_then(|v| v.as_str())
                        .map(normalize_account_email)
                        .unwrap_or_default();
                    if is_account_public_key(pk) && !em.is_empty() {
                        let subj = GrantSubject {
                            list_id: sid,
                            epoch: cur_epoch,
                            owner_id: &acc.id,
                            recipient_id: uid,
                            recipient_public_key: pk,
                            role,
                            kind: GrantKind::List,
                        };
                        if verify_list_grant(&keys.signing_public_key, wk, sig, cur_epoch, &subj).is_ok() {
                            recovered.push(json!({
                                "id": uid,
                                "email": em,
                                "role": role,
                                "publicKey": pk,
                            }));
                        }
                    }
                }
            }
            if !recovered.is_empty() {
                if let Some(lm) = find_list_by_shared_id_mut(&mut store.workspace, sid) {
                    if let Some(obj) = lm.shared.as_mut().and_then(|v| v.as_object_mut()) {
                        let mut arr = obj
                            .get("members")
                            .and_then(|v| v.as_array())
                            .cloned()
                            .unwrap_or_default();
                        arr.extend(recovered);
                        obj.insert("members".to_string(), Value::Array(arr));
                        store.pending = true;
                    }
                }
            }
        }
    }
    mrows
}

fn rotate_shared_list_key(
    acc: &AccountState,
    keys: &AccountKeyBundle,
    client: &SupabaseClient,
    token: &str,
    store: &mut LocalStore,
    sid: &str,
    removed_ids: &[String],
    now: i64,
) -> Result<i64, String> {
    let list = find_list_by_shared_id(&store.workspace, sid)
        .ok_or_else(|| "Shared list not found.".to_string())?;
    let pin = list
        .shared
        .as_ref()
        .ok_or_else(|| "Missing shared metadata.".to_string())?;
    if pin.get("owner").and_then(|v| v.as_str()) != Some(acc.id.as_str()) {
        return Err("Only the owner can rotate this list's key.".to_string());
    }
    let list_q = format!(
        "/rest/v1/noticas_shared_lists?id=eq.{sid}&select=id,owner_id,epoch,revision,generation,ciphertext"
    );
    let m_q = format!("/rest/v1/noticas_list_members?list_id=eq.{sid}&select=user_id");
    let mut cached_row: Option<Value> = None;

    for attempt in 0..MAX_CAS_RETRIES {
        let lrow = if let Some(r) = cached_row.take().filter(|r| {
            r.get("ciphertext").and_then(|v| v.as_str()).is_some()
                && r.get("revision").and_then(|v| v.as_str()).is_some()
        }) {
            r
        } else {
            let Value::Array(lrows) = client
                .rest_get(token, &list_q)
                .map_err(|e| format_share_http_error(&e))?
            else {
                return Err("Could not read shared list.".to_string());
            };
            lrows
                .into_iter()
                .next()
                .ok_or_else(|| "Shared list not found on server.".to_string())?
        };
        let cur_epoch = lrow.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1);
        let rev = lrow.get("revision").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let gen = lrow.get("generation").and_then(|v| v.as_u64()).unwrap_or(1);
        let ct = lrow.get("ciphertext").and_then(|v| v.as_str()).unwrap_or("");
        let floor = pin.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1);

        let (cur_key, _, _) = open_my_list_grant(acc, keys, client, token, sid, pin, cur_epoch)
            .ok_or_else(|| "Could not open current list key.".to_string())?;
        let (raw, dec_gen) = decrypt_shared_list(&cur_key, sid, &rev, cur_epoch, ct, floor)
            .map_err(|e| e.to_string())?;
        let content = read_shared_list(&raw, now).map_err(|e| e.to_string())?;

        // Unread, the list's people are unknown: the change waits rather than leave everyone out.
        let on_server: HashSet<String> = match client.rest_get(token, &m_q) {
            Ok(Value::Array(arr)) => arr
                .into_iter()
                .filter_map(|r| r.get("user_id").and_then(|v| v.as_str()).map(|s| s.to_string()))
                .collect(),
            Ok(_) => return Err("Could not read the list's people.".to_string()),
            Err(e) => return Err(format_share_http_error(&e)),
        };

        let removed_set: HashSet<&str> = removed_ids.iter().map(|s| s.as_str()).collect();
        let record = pin
            .get("members")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        // Someone on the server's list the record doesn't know was added by another of the owner's devices a moment
        // ago: the change waits for that record to arrive, rather than leave them out (shared-lists.js rotate).
        let in_record: HashSet<&str> = record.iter().filter_map(|m| m.get("id").and_then(|v| v.as_str())).collect();
        if on_server.iter().any(|id| id != &acc.id && !in_record.contains(id.as_str())) {
            return Err("The list's record of its people is behind; the change of key waits for it.".to_string());
        }

        let next_epoch = cur_epoch + 1;
        let (next_key, _) = new_list_key(next_epoch).map_err(|e| e.to_string())?;
        let mut grants: Vec<Value> = Vec::new();
        let owner_grant = make_list_grant(
            &next_key,
            &keys.signing_key,
            &GrantSubject {
                list_id: sid,
                epoch: next_epoch,
                owner_id: &acc.id,
                recipient_id: &acc.id,
                recipient_public_key: &keys.public_key,
                role: "owner",
                kind: GrantKind::List,
            },
        )
        .map_err(|e| e.to_string())?;
        grants.push(json!({
            "user_id": acc.id,
            "role": "owner",
            "wrapped_key": owner_grant.wrapped_key,
            "signature": owner_grant.signature,
        }));

        for m in &record {
            let mid = m.get("id").and_then(|v| v.as_str()).unwrap_or("");
            if mid.is_empty()
                || m.get("pending").is_some_and(|v| !v.is_null())
                || removed_set.contains(mid)
                || !on_server.contains(mid)
            {
                continue;
            }
            let Some(mpub) = m.get("publicKey").and_then(|v| v.as_str()) else {
                continue;
            };
            let mrole = m.get("role").and_then(|v| v.as_str()).unwrap_or("editor");
            let mg = make_list_grant(
                &next_key,
                &keys.signing_key,
                &GrantSubject {
                    list_id: sid,
                    epoch: next_epoch,
                    owner_id: &acc.id,
                    recipient_id: mid,
                    recipient_public_key: mpub,
                    role: mrole,
                    kind: GrantKind::List,
                },
            )
            .map_err(|e| e.to_string())?;
            grants.push(json!({
                "user_id": mid,
                "role": mrole,
                "wrapped_key": mg.wrapped_key,
                "signature": mg.signature,
            }));
        }

        let nrev = random_uuid();
        let ngen = gen.max(dec_gen) + 1;
        let nct = encrypt_shared_list(&next_key, sid, &nrev, ngen, next_epoch, &content)
            .map_err(|e| e.to_string())?;

        match check_cas_rpc(client.rpc(
            token,
            "noticas_rotate_list_key",
            &json!({
                "p_id": sid,
                "p_expected_revision": rev,
                "p_new_revision": nrev,
                "p_new_epoch": next_epoch,
                "p_ciphertext": nct,
                "p_grants": grants,
                "p_removed": removed_ids,
            }),
        )) {
            Ok(CasSaveResult::Saved) => {
                if let Some(list_mut) = find_list_by_shared_id_mut(&mut store.workspace, sid) {
                    if let Some(obj) = list_mut.shared.as_mut().and_then(|v| v.as_object_mut()) {
                        obj.insert("epoch".to_string(), Value::from(next_epoch));
                        if let Some(Value::Array(arr)) = obj.get_mut("members") {
                            // Those removed are gone, and so are people neither on the list nor invited to it: they went on
                            // their own.
                            arr.retain(|m| {
                                let mid = m.get("id").and_then(|v| v.as_str()).unwrap_or("");
                                let pending = m.get("pending").is_some_and(|v| !v.is_null());
                                !removed_set.contains(mid) && (pending || on_server.contains(mid))
                            });
                        }
                    }
                }
                // Preserve prior merge base (`prev_content`) when present and omit `"revision"` so the next sync
                // fetches the server's latest copy instead of diffing `workspace` (v1) against `v2`.
                if let Some(prev_content) = store.shared_lists.get(sid).and_then(|v| v.get("content")).cloned() {
                    store.shared_lists.insert(
                        sid.to_string(),
                        json!({
                            "content": prev_content,
                            "key": export_list_key(&next_key),
                            "epoch": next_epoch,
                        }),
                    );
                } else {
                    store.shared_lists.remove(sid);
                }
                store.pending = true;
                return Ok(next_epoch);
            }
            Ok(CasSaveResult::Conflict(saved)) => {
                if attempt + 1 >= MAX_CAS_RETRIES {
                    return Err("Key rotation conflicted with another change; try again.".to_string());
                }
                cached_row = Some(saved);
            }
            Err(e) => {
                if attempt + 1 < MAX_CAS_RETRIES && is_retryable_rotation_error(&e) {
                    cached_row = None;
                } else {
                    return Err(format_share_http_error(&e));
                }
            }
        }
    }
    Err("Key rotation conflicted with another change; try again.".to_string())
}

fn rotate_shared_category_key(
    acc: &AccountState,
    keys: &AccountKeyBundle,
    client: &SupabaseClient,
    token: &str,
    store: &mut LocalStore,
    sc_id: &str,
    removed_ids: &[String],
    now: i64,
) -> Result<i64, String> {
    let cat = find_cat_by_shared_id(&store.workspace, sc_id)
        .ok_or_else(|| "Shared category not found.".to_string())?;
    let pin = cat
        .shared_category
        .as_ref()
        .ok_or_else(|| "Missing shared category metadata.".to_string())?;
    if pin.get("owner").and_then(|v| v.as_str()) != Some(acc.id.as_str()) {
        return Err("Only the owner can remove members from this category.".to_string());
    }

    let crow_q = format!(
        "/rest/v1/noticas_shared_categories?id=eq.{sc_id}&select=id,owner_id,epoch,revision,generation,ciphertext"
    );
    let mrow_q = format!(
        "/rest/v1/noticas_category_members?category_id=eq.{sc_id}&select=user_id,epoch,role,wrapped_key,signature"
    );
    let removed_set: HashSet<&str> = removed_ids.iter().map(|s| s.as_str()).collect();
    let mut cached_row: Option<Value> = None;
    let mut rotated: Option<(i64, HashMap<String, (Option<Zeroizing<[u8; 32]>>, Zeroizing<[u8; 32]>)>)> = None;

    for attempt in 0..MAX_CAS_RETRIES {
        let crow = if let Some(r) = cached_row.take().filter(|r| {
            r.get("ciphertext").and_then(|v| v.as_str()).is_some()
                && r.get("revision").and_then(|v| v.as_str()).is_some()
        }) {
            r
        } else {
            let Value::Array(crows) = client
                .rest_get(token, &crow_q)
                .map_err(|e| format_share_http_error(&e))?
            else {
                return Err("Could not read shared category.".to_string());
            };
            crows
                .into_iter()
                .next()
                .ok_or_else(|| "Shared category not found on server.".to_string())?
        };
        let cur_epoch = crow.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1);
        let rev = crow.get("revision").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let gen = crow.get("generation").and_then(|v| v.as_u64()).unwrap_or(1);
        let ct = crow.get("ciphertext").and_then(|v| v.as_str()).unwrap_or("");
        let floor = pin.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1);

        let Value::Array(all_mrows) = client
            .rest_get(token, &mrow_q)
            .map_err(|e| format_share_http_error(&e))?
        else {
            return Err("Could not read category members.".to_string());
        };
        let my_mrow = all_mrows
            .iter()
            .find(|r| r.get("user_id").and_then(|v| v.as_str()) == Some(acc.id.as_str()))
            .ok_or_else(|| "Missing owner grant for category.".to_string())?;
        let (cur_ckey, _, _) = open_list_grant(
            &keys.private_key,
            &keys.signing_public_key,
            my_mrow.get("wrapped_key").and_then(|v| v.as_str()).unwrap_or(""),
            my_mrow.get("signature").and_then(|v| v.as_str()).unwrap_or(""),
            floor,
            &GrantSubject {
                list_id: sc_id,
                epoch: my_mrow.get("epoch").and_then(|v| v.as_i64()).unwrap_or(cur_epoch),
                owner_id: &acc.id,
                recipient_id: &acc.id,
                recipient_public_key: &keys.public_key,
                role: "owner",
                kind: GrantKind::Category,
            },
        )
        .map_err(|e| e.to_string())?;
        let (raw, dec_gen) = decrypt_shared_category(&cur_ckey, sc_id, &rev, cur_epoch, ct, floor)
            .map_err(|e| e.to_string())?;
        let mut content = read_shared_category(&raw).map_err(|e| e.to_string())?;

        let on_server: HashSet<String> = all_mrows
            .iter()
            .filter_map(|r| r.get("user_id").and_then(|v| v.as_str()).map(|s| s.to_string()))
            .collect();
        let record = pin
            .get("members")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();

        let next_epoch = cur_epoch + 1;
        let (next_ckey, _) = new_list_key(next_epoch).map_err(|e| e.to_string())?;
        let mut grants: Vec<Value> = Vec::new();
        let owner_grant = make_list_grant(
            &next_ckey,
            &keys.signing_key,
            &GrantSubject {
                list_id: sc_id,
                epoch: next_epoch,
                owner_id: &acc.id,
                recipient_id: &acc.id,
                recipient_public_key: &keys.public_key,
                role: "owner",
                kind: GrantKind::Category,
            },
        )
        .map_err(|e| e.to_string())?;
        grants.push(json!({
            "user_id": acc.id,
            "role": "owner",
            "wrapped_key": owner_grant.wrapped_key,
            "signature": owner_grant.signature,
        }));

        for m in &record {
            let mid = m.get("id").and_then(|v| v.as_str()).unwrap_or("");
            if mid.is_empty()
                || m.get("pending").is_some_and(|v| !v.is_null())
                || removed_set.contains(mid)
                || !on_server.contains(mid)
            {
                continue;
            }
            let Some(mpub) = m.get("publicKey").and_then(|v| v.as_str()) else {
                continue;
            };
            let mg = make_list_grant(
                &next_ckey,
                &keys.signing_key,
                &GrantSubject {
                    list_id: sc_id,
                    epoch: next_epoch,
                    owner_id: &acc.id,
                    recipient_id: mid,
                    recipient_public_key: mpub,
                    role: "editor",
                    kind: GrantKind::Category,
                },
            )
            .map_err(|e| e.to_string())?;
            grants.push(json!({
                "user_id": mid,
                "role": "editor",
                "wrapped_key": mg.wrapped_key,
                "signature": mg.signature,
            }));
        }

        // Rekey every list in content.lists and content.deleted for next_epoch while keeping cur_epoch key
        let mut new_list_keys: HashMap<String, (Option<Zeroizing<[u8; 32]>>, Zeroizing<[u8; 32]>)> =
            HashMap::new();
        for field in ["lists", "deleted"] {
            if let Some(arr) = content.get_mut(field).and_then(|v| v.as_array_mut()) {
                for entry in arr.iter_mut() {
                    let lid = entry
                        .get("id")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    if lid.is_empty() {
                        continue;
                    }
                    let old_k = entry
                        .get("keys")
                        .and_then(|v| v.get(&cur_epoch.to_string()))
                        .and_then(|v| v.as_str())
                        .and_then(import_list_key);
                    let (fresh_k, _) = new_list_key(next_epoch).map_err(|e| e.to_string())?;
                    let fresh_str = export_list_key(&fresh_k);
                    let mut next_km = Map::new();
                    next_km.insert(next_epoch.to_string(), Value::String(fresh_str));
                    if let Some(old_str) = entry
                        .get("keys")
                        .and_then(|v| v.get(&cur_epoch.to_string()))
                        .and_then(|v| v.as_str())
                    {
                        next_km.insert(cur_epoch.to_string(), Value::String(old_str.to_string()));
                    }
                    if let Some(obj) = entry.as_object_mut() {
                        obj.insert("keys".to_string(), Value::Object(next_km));
                    }
                    new_list_keys.insert(lid, (old_k, fresh_k));
                }
            }
        }

        let nrev = random_uuid();
        let ngen = gen.max(dec_gen) + 1;
        let nct = encrypt_shared_category(&next_ckey, sc_id, &nrev, ngen, next_epoch, &content)
            .map_err(|e| e.to_string())?;

        match check_cas_rpc(client.rpc(
            token,
            "noticas_rotate_category_key",
            &json!({
                "p_id": sc_id,
                "p_expected_revision": rev,
                "p_new_revision": nrev,
                "p_new_epoch": next_epoch,
                "p_ciphertext": nct,
                "p_grants": grants,
                "p_removed": removed_ids,
            }),
        )) {
            Ok(CasSaveResult::Saved) => {
                rotated = Some((next_epoch, new_list_keys));
                break;
            }
            Ok(CasSaveResult::Conflict(saved)) => {
                if attempt + 1 >= MAX_CAS_RETRIES {
                    return Err("Key rotation conflicted with another change; try again.".to_string());
                }
                cached_row = Some(saved);
            }
            Err(e) => {
                if attempt + 1 < MAX_CAS_RETRIES && is_retryable_rotation_error(&e) {
                    cached_row = None;
                } else {
                    return Err(format_share_http_error(&e));
                }
            }
        }
    }

    let Some((next_epoch, new_list_keys)) = rotated else {
        return Err("Key rotation conflicted with another change; try again.".to_string());
    };
    let cur_epoch = next_epoch - 1;

    // Resave every list in the category under next_epoch with its fresh key
    for (lid, (old_k_opt, new_k)) in new_list_keys {
        let Some(old_k) = old_k_opt else { continue };
        let lq = format!(
            "/rest/v1/noticas_shared_lists?id=eq.{lid}&select=revision,epoch,generation,ciphertext"
        );
        let Ok(Value::Array(lrows)) = client.rest_get(token, &lq) else { continue };
        let Some(mut lr) = lrows.into_iter().next() else { continue };
        for _ in 0..3 {
            let lrev = lr.get("revision").and_then(|v| v.as_str()).unwrap_or("");
            let lep = lr.get("epoch").and_then(|v| v.as_i64()).unwrap_or(cur_epoch);
            let lgen = lr.get("generation").and_then(|v| v.as_u64()).unwrap_or(1);
            let lct = lr.get("ciphertext").and_then(|v| v.as_str()).unwrap_or("");
            if lep >= next_epoch {
                break;
            }
            let Ok((raw_l, dgen)) = decrypt_shared_list(&old_k, &lid, lrev, lep, lct, 1) else {
                break;
            };
            let Ok(clean_l) = read_shared_list(&raw_l, now) else { break };
            let nlrev = random_uuid();
            let Ok(nlct) = encrypt_shared_list(&new_k, &lid, &nlrev, lgen.max(dgen) + 1, next_epoch, &clean_l) else {
                break;
            };
            match check_cas_rpc(client.rpc(
                token,
                "noticas_save_shared_list",
                &json!({
                    "p_id": lid,
                    "p_expected_revision": lrev,
                    "p_new_revision": nlrev,
                    "p_epoch": next_epoch,
                    "p_ciphertext": nlct,
                }),
            )) {
                Ok(CasSaveResult::Conflict(saved)) => lr = saved,
                _ => break,
            }
        }
    }

    if let Some(cat_mut) = find_cat_by_shared_id_mut(&mut store.workspace, sc_id) {
        if let Some(obj) = cat_mut
            .shared_category
            .as_mut()
            .and_then(|v| v.as_object_mut())
        {
            obj.insert("epoch".to_string(), Value::from(next_epoch));
            if let Some(Value::Array(arr)) = obj.get_mut("members") {
                arr.retain(|m| {
                    let mid = m.get("id").and_then(|v| v.as_str()).unwrap_or("");
                    !removed_set.contains(mid)
                });
            }
        }
    }
    // Keep store.shared_categories unchanged so concurrent server edits aren't overwritten on the next merge.
    store.pending = true;
    Ok(next_epoch)
}

fn check_tofu_public_key(ws: &Workspace, user_id: &str, email: &str, pub_key: &str) -> Result<(), String> {
    for cat in &ws.categories {
        if let Some(members) = cat
            .shared_category
            .as_ref()
            .and_then(|p| p.get("members"))
            .and_then(|v| v.as_array())
        {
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
            if let Some(members) = list
                .shared
                .as_ref()
                .and_then(|p| p.get("members"))
                .and_then(|v| v.as_array())
            {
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

fn invite_to_list_helper(
    acc: &AccountState,
    keys: &AccountKeyBundle,
    client: &SupabaseClient,
    token: &str,
    store: &mut LocalStore,
    sid: &str,
    email: &str,
    role: &str,
    now: i64,
) -> Result<&'static str, String> {
    let address = normalize_account_email(email);
    if address.is_empty() || !address.contains('@') {
        return Err("Enter a valid email address.".to_string());
    }
    if role != "editor" && role != "viewer" {
        return Err("Role must be editor or viewer.".to_string());
    }
    let pin = find_list_by_shared_id(&store.workspace, sid)
        .and_then(|l| l.shared.clone())
        .ok_or_else(|| "Shared list not found.".to_string())?;
    if pin.get("owner").and_then(|v| v.as_str()) != Some(acc.id.as_str()) {
        return Err("Only the owner can invite people to this list.".to_string());
    }
    if pin
        .get("handedOver")
        .and_then(|h| h.get("epoch"))
        .and_then(|v| v.as_i64())
        .is_some_and(|he| pin.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1) <= he)
    {
        rotate_shared_list_key(acc, keys, client, token, store, sid, &[], now)?;
    }

    let res = client
        .rpc(
            token,
            "noticas_invite_to_list",
            &json!({ "p_list_id": sid, "p_email": address, "p_role": role }),
        )
        .map_err(|e| format_share_http_error(&e))?;

    let found = match res {
        Value::Array(arr) => arr.into_iter().next(),
        v @ Value::Object(_) => Some(v),
        _ => None,
    };
    let found_uid = found
        .as_ref()
        .and_then(|o| o.get("user_id"))
        .and_then(|v| v.as_str())
        .filter(|s| is_uuid_lower(s));
    let found_pub = found
        .as_ref()
        .and_then(|o| o.get("public_key"))
        .and_then(|v| v.as_str())
        .filter(|s| is_account_public_key(s));

    let (Some(uid), Some(pub_key)) = (found_uid, found_pub) else {
        // Address does not have a Noticas account yet -> pending invite
        let emailed = client
            .invoke_function(
                token,
                "invite-email",
                &json!({ "listId": sid, "email": address }),
            )
            .ok()
            .and_then(|v| v.get("sent").and_then(|b| b.as_bool()));
        if let Some(list_mut) = find_list_by_shared_id_mut(&mut store.workspace, sid) {
            if let Some(obj) = list_mut.shared.as_mut().and_then(|v| v.as_object_mut()) {
                let mut members = obj
                    .get("members")
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default();
                members.retain(|m| m.get("email").and_then(|v| v.as_str()) != Some(address.as_str()));
                let mut entry = json!({
                    "id": format!("invite:{address}"),
                    "email": address,
                    "role": role,
                    "pending": now,
                });
                if let Some(sent) = emailed {
                    entry.as_object_mut().unwrap().insert("emailed".to_string(), Value::Bool(sent));
                }
                members.push(entry);
                obj.insert("members".to_string(), Value::Array(members));
            }
        }
        store.pending = true;
        return Ok("pending");
    };

    if let Err(e) = check_tofu_public_key(&store.workspace, uid, &address, pub_key) {
        let _ = client.rpc(
            token,
            "noticas_cancel_list_invite",
            &json!({ "p_list_id": sid, "p_email": address }),
        );
        return Err(e);
    }

    let pin_now = find_list_by_shared_id(&store.workspace, sid)
        .and_then(|l| l.shared.clone())
        .ok_or_else(|| "Shared list not found.".to_string())?;
    let cur_epoch = pin_now.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1);
    let (lkey, g_epoch, _) = open_my_list_grant(acc, keys, client, token, sid, &pin_now, cur_epoch)
        .ok_or_else(|| "Could not open list key.".to_string())?;

    let grant = make_list_grant(
        &lkey,
        &keys.signing_key,
        &GrantSubject {
            list_id: sid,
            epoch: g_epoch,
            owner_id: &acc.id,
            recipient_id: uid,
            recipient_public_key: pub_key,
            role,
            kind: GrantKind::List,
        },
    )
    .map_err(|e| e.to_string())?;

    if let Err(e) = client.rpc(
        token,
        "noticas_add_list_member",
        &json!({
            "p_list_id": sid,
            "p_user_id": uid,
            "p_epoch": g_epoch,
            "p_role": role,
            "p_wrapped_key": grant.wrapped_key,
            "p_signature": grant.signature,
        }),
    ) {
        let _ = client.rpc(
            token,
            "noticas_cancel_list_invite",
            &json!({ "p_list_id": sid, "p_email": address }),
        );
        return Err(format_share_http_error(&e));
    }

    if let Some(list_mut) = find_list_by_shared_id_mut(&mut store.workspace, sid) {
        if let Some(obj) = list_mut.shared.as_mut().and_then(|v| v.as_object_mut()) {
            let mut members = obj
                .get("members")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            members.retain(|m| {
                m.get("id").and_then(|v| v.as_str()) != Some(uid)
                    && m.get("email").and_then(|v| v.as_str()) != Some(address.as_str())
            });
            members.push(json!({
                "id": uid,
                "email": address,
                "role": role,
                "publicKey": pub_key,
            }));
            obj.insert("members".to_string(), Value::Array(members));
        }
    }
    let _ = client.invoke_function(
        token,
        "invite-email",
        &json!({ "listId": sid, "notice": "invited", "userId": uid }),
    );
    store.pending = true;
    Ok("invited")
}

fn invite_to_category_helper(
    acc: &AccountState,
    keys: &AccountKeyBundle,
    client: &SupabaseClient,
    token: &str,
    store: &mut LocalStore,
    sc_id: &str,
    email: &str,
    now: i64,
) -> Result<&'static str, String> {
    let address = normalize_account_email(email);
    if address.is_empty() || !address.contains('@') {
        return Err("Enter a valid email address.".to_string());
    }
    let pin = find_cat_by_shared_id(&store.workspace, sc_id)
        .and_then(|c| c.shared_category.clone())
        .ok_or_else(|| "Shared category not found.".to_string())?;
    if pin.get("owner").and_then(|v| v.as_str()) != Some(acc.id.as_str()) {
        return Err("Only the owner can invite people to this category.".to_string());
    }
    let res = client
        .rpc(
            token,
            "noticas_invite_to_category",
            &json!({ "p_category_id": sc_id, "p_email": address }),
        )
        .map_err(|e| format_share_http_error(&e))?;
    let found = match res {
        Value::Array(arr) => arr.into_iter().next(),
        v @ Value::Object(_) => Some(v),
        _ => None,
    };
    let found_uid = found
        .as_ref()
        .and_then(|o| o.get("user_id"))
        .and_then(|v| v.as_str())
        .filter(|s| is_uuid_lower(s));
    let found_pub = found
        .as_ref()
        .and_then(|o| o.get("public_key"))
        .and_then(|v| v.as_str())
        .filter(|s| is_account_public_key(s));

    let (Some(uid), Some(pub_key)) = (found_uid, found_pub) else {
        if let Some(cat_mut) = find_cat_by_shared_id_mut(&mut store.workspace, sc_id) {
            if let Some(obj) = cat_mut
                .shared_category
                .as_mut()
                .and_then(|v| v.as_object_mut())
            {
                let mut members = obj
                    .get("members")
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default();
                members.retain(|m| m.get("email").and_then(|v| v.as_str()) != Some(address.as_str()));
                members.push(json!({
                    "id": format!("invite:{address}"),
                    "email": address,
                    "pending": now,
                }));
                obj.insert("members".to_string(), Value::Array(members));
            }
        }
        store.pending = true;
        return Ok("pending");
    };

    if let Err(e) = check_tofu_public_key(&store.workspace, uid, &address, pub_key) {
        let _ = client.rpc(
            token,
            "noticas_cancel_category_invite",
            &json!({ "p_category_id": sc_id, "p_email": address }),
        );
        return Err(e);
    }

    let mrow_q = format!(
        "/rest/v1/noticas_category_members?category_id=eq.{sc_id}&user_id=eq.{}&select=epoch,role,wrapped_key,signature",
        acc.id
    );
    let Value::Array(mrows) = client
        .rest_get(token, &mrow_q)
        .map_err(|e| format_share_http_error(&e))?
    else {
        return Err("Could not read category grant.".to_string());
    };
    let my_mrow = mrows
        .first()
        .ok_or_else(|| "Missing owner grant for category.".to_string())?;
    let cur_epoch = my_mrow.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1);
    let floor = pin.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1);
    let (ckey, _, _) = open_list_grant(
        &keys.private_key,
        &keys.signing_public_key,
        my_mrow.get("wrapped_key").and_then(|v| v.as_str()).unwrap_or(""),
        my_mrow.get("signature").and_then(|v| v.as_str()).unwrap_or(""),
        floor,
        &GrantSubject {
            list_id: sc_id,
            epoch: cur_epoch,
            owner_id: &acc.id,
            recipient_id: &acc.id,
            recipient_public_key: &keys.public_key,
            role: "owner",
            kind: GrantKind::Category,
        },
    )
    .map_err(|e| e.to_string())?;

    let grant = make_list_grant(
        &ckey,
        &keys.signing_key,
        &GrantSubject {
            list_id: sc_id,
            epoch: cur_epoch,
            owner_id: &acc.id,
            recipient_id: uid,
            recipient_public_key: pub_key,
            role: "editor",
            kind: GrantKind::Category,
        },
    )
    .map_err(|e| e.to_string())?;

    if let Err(e) = client.rpc(
        token,
        "noticas_add_category_member",
        &json!({
            "p_category_id": sc_id,
            "p_user_id": uid,
            "p_epoch": cur_epoch,
            "p_wrapped_key": grant.wrapped_key,
            "p_signature": grant.signature,
        }),
    ) {
        let _ = client.rpc(
            token,
            "noticas_cancel_category_invite",
            &json!({ "p_category_id": sc_id, "p_email": address }),
        );
        return Err(format_share_http_error(&e));
    }

    if let Some(cat_mut) = find_cat_by_shared_id_mut(&mut store.workspace, sc_id) {
        if let Some(obj) = cat_mut
            .shared_category
            .as_mut()
            .and_then(|v| v.as_object_mut())
        {
            let mut members = obj
                .get("members")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            members.retain(|m| {
                m.get("id").and_then(|v| v.as_str()) != Some(uid)
                    && m.get("email").and_then(|v| v.as_str()) != Some(address.as_str())
            });
            members.push(json!({
                "id": uid,
                "email": address,
                "publicKey": pub_key,
            }));
            obj.insert("members".to_string(), Value::Array(members));
            obj.insert("joined".to_string(), Value::Bool(true));
        }
    }
    store.pending = true;
    Ok("invited")
}

fn fetch_names_map(client: &SupabaseClient, token: &str, rpc_name: &str, param_key: &str, id: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let mut params = Map::new();
    params.insert(param_key.to_string(), Value::String(id.to_string()));
    if let Ok(Value::Array(rows)) = client.rpc(token, rpc_name, &Value::Object(params)) {
        for r in rows {
            if let (Some(uid), Some(name)) = (
                r.get("user_id").and_then(|v| v.as_str()),
                r.get("name").and_then(|v| v.as_str()),
            ) {
                if !name.trim().is_empty() {
                    map.insert(uid.to_string(), name.trim().to_string());
                }
            }
        }
    }
    map
}

fn sync_and_return_board(
    dir: &Path,
    acc: &AccountState,
    ws_key: &[u8; 32],
    client: &SupabaseClient,
    token: &str,
    store: &mut LocalStore,
    extra: &[(&str, Value)],
) -> String {
    let snap = capture_local_shared_snapshot(&store.workspace);
    sync_and_return_board_from(dir, acc, ws_key, client, token, store, snap, extra)
}

/// As sync_and_return_board, with the shared lists as they were before the workspace was last uploaded. Uploading
/// it leaves shared lists without their tasks in the store, so a snapshot taken after that would read as every task
/// of every other shared list deleted, and push those lists empty.
#[allow(clippy::too_many_arguments)]
fn sync_and_return_board_from(
    dir: &Path,
    acc: &AccountState,
    ws_key: &[u8; 32],
    client: &SupabaseClient,
    token: &str,
    store: &mut LocalStore,
    snap: LocalSharedSnapshot,
    extra: &[(&str, Value)],
) -> String {
    let now = trusted_stamp(now_unix_ms());
    let _ = sync_workspace_row(acc, ws_key, client, token, store, now);
    let dirty = hydrate_and_sync_shared(dir, acc, ws_key, client, token, store, &snap, now);
    if dirty {
        store.pending = true;
        let _ = sync_workspace_row(acc, ws_key, client, token, store, now);
    }
    let _ = crate::commit_store(dir, store);
    let base = ok_board_response(dir, store, Some(acc), "synced");
    if extra.is_empty() {
        return base;
    }
    if let Ok(mut val) = serde_json::from_str::<Value>(&base) {
        if let Some(obj) = val.as_object_mut() {
            for (k, v) in extra {
                obj.insert((*k).to_string(), v.clone());
            }
        }
        return val.to_string();
    }
    base
}

pub fn execute_share_action(
    dir: &Path,
    acc: &AccountState,
    ws_key: &[u8; 32],
    client: &SupabaseClient,
    token: &str,
    store: &mut LocalStore,
    action: &Value,
) -> String {
    let kind = action.get("type").and_then(|v| v.as_str()).unwrap_or("");
    let keys = match open_account_key_bundle(acc, ws_key) {
        Ok(k) => k,
        Err(e) => return err_json(&e),
    };
    let now = trusted_stamp(now_unix_ms());

    match kind {
        "offers" => handle_offers(dir, acc, ws_key, &keys, client, token, store, now),

        "share_list" => {
            let list_id = action.get("listId").and_then(|v| v.as_str()).unwrap_or("");
            let email = action.get("email").and_then(|v| v.as_str()).unwrap_or("").trim();
            let role = action.get("role").and_then(|v| v.as_str()).unwrap_or("editor");
            let found = store
                .workspace
                .categories
                .iter()
                .enumerate()
                .find_map(|(ci, c)| {
                    c.lists
                        .iter()
                        .position(|l| l.id == list_id)
                        .map(|li| (ci, li))
                });
            let Some((ci, li)) = found else {
                return err_json("List not found.");
            };
            let orig_list = store.workspace.categories[ci].lists[li].clone();
            if in_shared_category(&orig_list) {
                return err_json("This list is already shared as part of its category.");
            }
            if let Some(existing_sid) = orig_list.shared_id.clone() {
                if !email.is_empty() {
                    match invite_to_list_helper(acc, &keys, client, token, store, &existing_sid, email, role, now) {
                        Ok(status) => {
                            return sync_and_return_board(
                                dir,
                                acc,
                                ws_key,
                                client,
                                token,
                                store,
                                &[("sharedId", Value::String(existing_sid)), ("inviteStatus", Value::String(status.to_string()))],
                            );
                        }
                        Err(e) => return err_json(&e),
                    }
                }
                return sync_and_return_board(dir, acc, ws_key, client, token, store, &[("sharedId", Value::String(existing_sid))]);
            }

            let content = stamp_shared_list(None, &orig_list, &[], now);
            if !shared_list_fits(&content) {
                return err_json("This list is too large to share.");
            }
            let shared_id = random_uuid();
            let (lkey, epoch) = match new_list_key(1) {
                Ok(v) => v,
                Err(e) => return err_json(&e.to_string()),
            };
            let rev = random_uuid();
            let grant = match make_list_grant(
                &lkey,
                &keys.signing_key,
                &GrantSubject {
                    list_id: &shared_id,
                    epoch,
                    owner_id: &acc.id,
                    recipient_id: &acc.id,
                    recipient_public_key: &keys.public_key,
                    role: "owner",
                    kind: GrantKind::List,
                },
            ) {
                Ok(g) => g,
                Err(e) => return err_json(&e.to_string()),
            };
            let ct = match encrypt_shared_list(&lkey, &shared_id, &rev, 1, epoch, &content) {
                Ok(c) => c,
                Err(e) => return err_json(&e.to_string()),
            };
            if let Err(e) = client.rpc(
                token,
                "noticas_create_shared_list",
                &json!({
                    "p_id": shared_id,
                    "p_revision": rev,
                    "p_ciphertext": ct,
                    "p_wrapped_key": grant.wrapped_key,
                    "p_signature": grant.signature,
                }),
            ) {
                return err_json(&format_share_http_error(&e));
            }
            let _ = copy_task_images(dir, client, token, &orig_list.tasks, &acc.id, &shared_id, false);

            let rems = own_reminders_map(&orig_list.tasks);
            let slot = &mut store.workspace.categories[ci].lists[li];
            slot.shared_id = Some(shared_id.clone());
            slot.shared = Some(json!({
                "owner": acc.id,
                "signingKey": keys.signing_public_key,
                "epoch": epoch,
                "members": [],
            }));
            slot.reminders = rems;
            store.shared_lists.insert(
                shared_id.clone(),
                json!({
                    "content": content,
                    "key": export_list_key(&lkey),
                    "epoch": epoch,
                }),
            );
            store.pending = true;

            let mut invite_status = "shared";
            if !email.is_empty() {
                match invite_to_list_helper(acc, &keys, client, token, store, &shared_id, email, role, now) {
                    Ok(st) => invite_status = st,
                    Err(e) => {
                        // Roll back so list is not left shared with nobody (delete DB row before storage cleanup).
                        if client.rpc(token, "noticas_delete_shared_list", &json!({ "p_id": shared_id })).is_ok() {
                            empty_image_folder(client, token, &shared_id);
                        }
                        store.workspace.categories[ci].lists[li] = orig_list;
                        store.shared_lists.remove(&shared_id);
                        return err_json(&e);
                    }
                }
            }
            sync_and_return_board(
                dir,
                acc,
                ws_key,
                client,
                token,
                store,
                &[
                    ("sharedId", Value::String(shared_id)),
                    ("inviteStatus", Value::String(invite_status.to_string())),
                ],
            )
        }

        "invite_list" => {
            let sid = action.get("sharedId").and_then(|v| v.as_str()).unwrap_or("");
            let email = action.get("email").and_then(|v| v.as_str()).unwrap_or("");
            let role = action.get("role").and_then(|v| v.as_str()).unwrap_or("editor");
            match invite_to_list_helper(acc, &keys, client, token, store, sid, email, role, now) {
                Ok(st) => sync_and_return_board(
                    dir,
                    acc,
                    ws_key,
                    client,
                    token,
                    store,
                    &[("inviteStatus", Value::String(st.to_string()))],
                ),
                Err(e) => err_json(&e),
            }
        }

        "list_members" => {
            let sid = action.get("sharedId").and_then(|v| v.as_str()).unwrap_or("");
            let Some(list) = find_list_by_shared_id(&store.workspace, sid).cloned() else {
                return err_json("Shared list not found.");
            };
            let Some(pin) = list.shared.clone() else {
                return err_json("Missing shared metadata.");
            };
            let owner = pin.get("owner").and_then(|v| v.as_str()).unwrap_or("");
            let called = fetch_names_map(client, token, "noticas_list_names", "p_list_id", sid);
            if owner != acc.id {
                let owner_email = client
                    .rpc(token, "noticas_list_owner_email", &json!({ "p_list_id": sid }))
                    .ok()
                    .and_then(|v| v.as_str().map(|s| s.to_string()))
                    .or_else(|| pin.get("email").and_then(|v| v.as_str()).map(|s| s.to_string()))
                    .unwrap_or_default();
                let role = if pin.get("viewer").and_then(|v| v.as_bool()).unwrap_or(false) {
                    "viewer"
                } else {
                    "editor"
                };
                return json!({
                    "ok": true,
                    "isOwner": false,
                    "ownerEmail": owner_email,
                    "ownerName": called.get(owner).cloned().unwrap_or_default(),
                    "role": role,
                    "inCategory": in_shared_category(&list),
                })
                .to_string();
            }

            // Owner: settle any pending invites whose invitees now have accounts, and verify provenPeople
            let mrows = settle_owned_list(acc, &keys, client, token, store, sid, &pin, now, true);

            let final_record = find_list_by_shared_id(&store.workspace, sid)
                .and_then(|l| l.shared.as_ref())
                .and_then(|p| p.get("members"))
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();

            let members_out: Vec<Value> = final_record
                .iter()
                .map(|m| {
                    let mid = m.get("id").and_then(|v| v.as_str()).unwrap_or("");
                    let em = m.get("email").and_then(|v| v.as_str()).unwrap_or("");
                    let role = m.get("role").and_then(|v| v.as_str()).unwrap_or("editor");
                    let pending = m.get("pending").is_some_and(|v| !v.is_null());
                    let removing = m.get("removing").is_some_and(|v| !v.is_null());
                    let row = mrows.iter().find(|r| r.get("user_id").and_then(|v| v.as_str()) == Some(mid));
                    let state = if removing {
                        "removing"
                    } else if pending {
                        "pending"
                    } else if let Some(r) = row {
                        if r.get("accepted_at").is_some_and(|v| !v.is_null()) {
                            "accepted"
                        } else {
                            "invited"
                        }
                    } else {
                        "missing"
                    };
                    json!({
                        "id": mid,
                        "email": em,
                        "name": called.get(mid).cloned().unwrap_or_default(),
                        "role": role,
                        "state": state,
                    })
                })
                .collect();

            let heirs_out: Vec<Value> = match client.rpc(token, "noticas_list_heir", &json!({ "p_list_id": sid })) {
                Ok(Value::Array(rows)) => rows
                    .into_iter()
                    .filter_map(|r| {
                        let uid = r.get("user_id").and_then(|v| v.as_str())?;
                        let sk = r.get("signing_key").and_then(|v| v.as_str())?;
                        if !is_account_public_key(sk) {
                            return None;
                        }
                        let rec = final_record.iter().find(|m| {
                            m.get("id").and_then(|v| v.as_str()) == Some(uid)
                                && m.get("pending").is_none_or(|v| v.is_null())
                                && m.get("removing").is_none_or(|v| v.is_null())
                        })?;
                        let em = rec.get("email").and_then(|v| v.as_str()).unwrap_or("");
                        Some(json!({
                            "id": uid,
                            "email": em,
                            "name": called.get(uid).cloned().unwrap_or_default(),
                            "signingKey": sk,
                        }))
                    })
                    .collect(),
                _ => Vec::new(),
            };

            let handover_req = client
                .rest_get(
                    token,
                    &format!("/rest/v1/noticas_list_handover_requests?list_id=eq.{sid}&select=list_id,from_owner,to_user,epoch,expires_at,accepted_at,declined_at"),
                )
                .ok()
                .and_then(|v| v.as_array().and_then(|a| a.first().cloned()))
                .filter(|r| {
                    r.get("from_owner").and_then(|v| v.as_str()) == Some(acc.id.as_str())
                        && r.get("declined_at").is_none_or(|v| v.is_null())
                })
                .map(|r| {
                    let to_uid = r.get("to_user").and_then(|v| v.as_str()).unwrap_or("");
                    let to_email = final_record
                        .iter()
                        .find(|m| m.get("id").and_then(|v| v.as_str()) == Some(to_uid))
                        .and_then(|m| m.get("email").and_then(|v| v.as_str()))
                        .unwrap_or("");
                    json!({
                        "toUser": to_uid,
                        "toEmail": to_email,
                        "toName": called.get(to_uid).cloned().unwrap_or_default(),
                        "expiresAt": r.get("expires_at").cloned().unwrap_or(Value::Null),
                        "accepted": r.get("accepted_at").is_some_and(|v| !v.is_null()),
                    })
                });

            json!({
                "ok": true,
                "isOwner": true,
                "members": members_out,
                "heirs": heirs_out,
                "handoverRequest": handover_req,
            })
            .to_string()
        }

        "remove_list_member" => {
            let sid = action.get("sharedId").and_then(|v| v.as_str()).unwrap_or("");
            let member_id = action.get("memberId").and_then(|v| v.as_str()).unwrap_or("");
            let Some(list) = find_list_by_shared_id(&store.workspace, sid).cloned() else {
                return err_json("Shared list not found.");
            };
            let Some(pin) = list.shared.as_ref() else {
                return err_json("Missing shared metadata.");
            };
            if pin.get("owner").and_then(|v| v.as_str()) != Some(acc.id.as_str()) {
                return err_json("Only the owner can remove members.");
            }
            let member = pin
                .get("members")
                .and_then(|v| v.as_array())
                .and_then(|arr| arr.iter().find(|m| m.get("id").and_then(|v| v.as_str()) == Some(member_id)))
                .cloned();
            let Some(m) = member else {
                return sync_and_return_board(dir, acc, ws_key, client, token, store, &[]);
            };
            if m.get("pending").is_some_and(|v| !v.is_null()) {
                let em = m.get("email").and_then(|v| v.as_str()).unwrap_or("");
                if let Err(e) = client.rpc(
                    token,
                    "noticas_cancel_list_invite",
                    &json!({ "p_list_id": sid, "p_email": em }),
                ) {
                    return err_json(&format_share_http_error(&e));
                }
                if let Some(lm) = find_list_by_shared_id_mut(&mut store.workspace, sid) {
                    if let Some(Value::Array(arr)) = lm
                        .shared
                        .as_mut()
                        .and_then(|p| p.get_mut("members"))
                    {
                        arr.retain(|x| x.get("id").and_then(|v| v.as_str()) != Some(member_id));
                    }
                }
                store.pending = true;
            } else {
                if let Err(e) = rotate_shared_list_key(
                    acc,
                    &keys,
                    client,
                    token,
                    store,
                    sid,
                    &[member_id.to_string()],
                    now,
                ) {
                    return err_json(&e);
                }
            }
            sync_and_return_board(dir, acc, ws_key, client, token, store, &[])
        }

        "leave_list" => {
            let sid = action.get("sharedId").and_then(|v| v.as_str()).unwrap_or("");
            let Some(list) = find_list_by_shared_id(&store.workspace, sid).cloned() else {
                return err_json("Shared list not found.");
            };
            if in_shared_category(&list) {
                return err_json("Leave the shared category to leave this list.");
            }
            if list
                .shared
                .as_ref()
                .and_then(|p| p.get("owner"))
                .and_then(|v| v.as_str())
                == Some(acc.id.as_str())
            {
                return err_json("Owners cannot leave a shared list. Stop sharing or transfer ownership instead.");
            }
            // Flush local edits first
            let snap = capture_local_shared_snapshot(&store.workspace);
            let _ = hydrate_and_sync_shared(dir, acc, ws_key, client, token, store, &snap, now);

            if let Err(e) = client.rpc(token, "noticas_leave_list", &json!({ "p_list_id": sid })) {
                return err_json(&format_share_http_error(&e));
            }
            for cat in &mut store.workspace.categories {
                cat.lists.retain(|l| l.shared_id.as_deref() != Some(sid));
            }
            store
                .workspace
                .trash
                .retain(|e| e.shared.as_deref() != Some(sid));
            store.shared_lists.remove(sid);
            store.pending = true;
            sync_and_return_board(dir, acc, ws_key, client, token, store, &[])
        }

        "unshare_list" | "delete_shared_list" => {
            let sid = action.get("sharedId").and_then(|v| v.as_str()).unwrap_or("");
            let delete_for_everyone = kind == "delete_shared_list";
            let pos = store
                .workspace
                .categories
                .iter()
                .enumerate()
                .find_map(|(ci, c)| {
                    c.lists
                        .iter()
                        .position(|l| l.shared_id.as_deref() == Some(sid))
                        .map(|li| (ci, li))
                });
            let Some((ci, li)) = pos else {
                return err_json("Shared list not found.");
            };
            let list = store.workspace.categories[ci].lists[li].clone();
            if in_shared_category(&list) {
                return err_json("Manage sharing from the shared category.");
            }
            if list
                .shared
                .as_ref()
                .and_then(|p| p.get("owner"))
                .and_then(|v| v.as_str())
                != Some(acc.id.as_str())
            {
                return err_json("Only the owner can perform this action.");
            }
            // Hydrate latest before taking back / deleting, then re-locate by sharedId so stale indices
            // captured before hydration can never corrupt another list or panic.
            let snap = capture_local_shared_snapshot(&store.workspace);
            let _ = hydrate_and_sync_shared(dir, acc, ws_key, client, token, store, &snap, now);
            let Some((ci, li)) = store.workspace.categories.iter().enumerate().find_map(|(ci, c)| {
                c.lists
                    .iter()
                    .position(|l| l.shared_id.as_deref() == Some(sid))
                    .map(|li| (ci, li))
            }) else {
                return err_json("Shared list not found.");
            };
            let latest_list = store.workspace.categories[ci].lists[li].clone();
            if in_shared_category(&latest_list) {
                return err_json("Manage sharing from the shared category.");
            }
            if latest_list
                .shared
                .as_ref()
                .and_then(|p| p.get("owner"))
                .and_then(|v| v.as_str())
                != Some(acc.id.as_str())
            {
                return err_json("Only the owner can perform this action.");
            }

            if let Err(msg) = copy_task_images(
                dir,
                client,
                token,
                &latest_list.tasks,
                sid,
                &acc.id,
                delete_for_everyone,
            ) {
                return err_json(&msg);
            }
            let taken = collect_workspace_ids_except(&store.workspace, &latest_list.id, sid);
            let personal_tasks =
                strip_at_and_apply_reminders(&latest_list.tasks, latest_list.reminders.as_ref(), &taken);
            let personal_list = List {
                id: latest_list.id.clone(),
                name: latest_list.name.clone(),
                kind: latest_list.kind.clone(),
                sort_order: latest_list.sort_order.clone(),
                tasks: personal_tasks,
                shared_id: None,
                shared: None,
                reminders: None,
                sharing: None,
                unavailable: None,
                ..Default::default()
            };

            let before_ws = store.workspace.clone();
            let before_sl = store.shared_lists.clone();
            let before_pending = store.pending;

            if delete_for_everyone {
                let cat_id = store.workspace.categories[ci].id.clone();
                store.workspace.categories[ci].lists.remove(li);
                if let Ok(ent) = serde_json::to_value(&personal_list) {
                    store.workspace.trash.push(TrashEntry {
                        kind: "list".to_string(),
                        entity: ent,
                        index: li,
                        category_id: Some(cat_id),
                        list_id: None,
                        children: None,
                        deleted: Some(now),
                        shared: None,
                        replaced: None,
                        ..Default::default()
                    });
                }
            } else {
                store.workspace.categories[ci].lists[li] = personal_list;
            }
            store
                .workspace
                .trash
                .retain(|e| e.shared.as_deref() != Some(sid));
            store.shared_lists.remove(sid);
            store.pending = true;

            // Upload workspace first so the owner never loses data, then delete the DB row BEFORE best-effort
            // storage cleanup. Never delete server state or wipe images if workspace upload fails.
            let others = capture_local_shared_snapshot(&store.workspace);
            if let Err(e) = sync_workspace_row(acc, ws_key, client, token, store, now) {
                store.workspace = before_ws;
                store.shared_lists = before_sl;
                store.pending = before_pending;
                return err_json(&format_sync_row_error(&e));
            }
            if let Err(e) = client.rpc(token, "noticas_delete_shared_list", &json!({ "p_id": sid })) {
                store.workspace = before_ws;
                store.shared_lists = before_sl;
                store.pending = true;
                return err_json(&format_share_http_error(&e));
            }
            empty_image_folder(client, token, sid);
            sync_and_return_board_from(dir, acc, ws_key, client, token, store, others, &[])
        }

        "request_handover" => {
            let sid = action.get("sharedId").and_then(|v| v.as_str()).unwrap_or("");
            let to_uid = action.get("toUserId").and_then(|v| v.as_str()).unwrap_or("");
            let Some(list) = find_list_by_shared_id(&store.workspace, sid).cloned() else {
                return err_json("Shared list not found.");
            };
            let Some(pin) = list.shared.clone() else {
                return err_json("Missing shared metadata.");
            };
            if pin.get("owner").and_then(|v| v.as_str()) != Some(acc.id.as_str()) {
                return err_json("Only the owner can transfer ownership.");
            }
            // Flush edits & rotate if just taken over
            let snap = capture_local_shared_snapshot(&store.workspace);
            let _ = hydrate_and_sync_shared(dir, acc, ws_key, client, token, store, &snap, now);
            if pin
                .get("handedOver")
                .and_then(|h| h.get("epoch"))
                .and_then(|v| v.as_i64())
                .is_some_and(|he| pin.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1) <= he)
            {
                if let Err(e) = rotate_shared_list_key(acc, &keys, client, token, store, sid, &[], now) {
                    return err_json(&e);
                }
            }

            let heir_rows = match client.rpc(token, "noticas_list_heir", &json!({ "p_list_id": sid })) {
                Ok(Value::Array(a)) => a,
                Ok(_) => Vec::new(),
                Err(e) => return err_json(&format_share_http_error(&e)),
            };
            let Some(heir_row) = heir_rows
                .iter()
                .find(|r| r.get("user_id").and_then(|v| v.as_str()) == Some(to_uid))
            else {
                return err_json("That person cannot take over this list right now.");
            };
            let Some(to_skey) = heir_row
                .get("signing_key")
                .and_then(|v| v.as_str())
                .filter(|s| is_account_public_key(s))
            else {
                return err_json("That person's signing key is unavailable.");
            };

            let cur_pin = find_list_by_shared_id(&store.workspace, sid)
                .and_then(|l| l.shared.clone())
                .unwrap_or(pin);
            let cur_epoch = cur_pin.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1);
            let (_, g_epoch, _) =
                match open_my_list_grant(acc, &keys, client, token, sid, &cur_pin, cur_epoch) {
                    Some(v) => v,
                    None => return err_json("Could not verify owner grant."),
                };
            let members: Vec<HandoverMember> = cur_pin
                .get("members")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|m| serde_json::from_value::<HandoverMember>(m.clone()).ok())
                        .collect()
                })
                .unwrap_or_default();

            let (payload, signature) = match make_list_handover(
                &keys.signing_key,
                sid,
                g_epoch,
                &acc.id,
                to_uid,
                to_skey,
                &members,
            ) {
                Ok(v) => v,
                Err(e) => return err_json(&e.to_string()),
            };
            if let Err(e) = client.rpc(
                token,
                "noticas_ask_to_take_list",
                &json!({
                    "p_list_id": sid,
                    "p_to": to_uid,
                    "p_epoch": g_epoch,
                    "p_payload": payload,
                    "p_signature": signature,
                }),
            ) {
                return err_json(&format_share_http_error(&e));
            }
            let _ = client.invoke_function(
                token,
                "invite-email",
                &json!({ "listId": sid, "notice": "asked", "userId": to_uid }),
            );
            json!({ "ok": true, "requested": true }).to_string()
        }

        "withdraw_handover" => {
            let sid = action.get("sharedId").and_then(|v| v.as_str()).unwrap_or("");
            if let Err(e) = client.rpc(
                token,
                "noticas_withdraw_list_handover",
                &json!({ "p_list_id": sid }),
            ) {
                return err_json(&format_share_http_error(&e));
            }
            json!({ "ok": true, "withdrawn": true }).to_string()
        }

        "accept_offer" => handle_accept_offer(dir, acc, ws_key, &keys, client, token, store, action, now),

        "decline_offer" => {
            let offer_kind = action.get("offerKind").and_then(|v| v.as_str()).unwrap_or("list");
            match offer_kind {
                "handover" => {
                    let sid = action.get("sharedId").and_then(|v| v.as_str()).unwrap_or("");
                    if let Err(e) = client.rpc(
                        token,
                        "noticas_answer_list_handover",
                        &json!({
                            "p_list_id": sid,
                            "p_accept": false,
                            "p_signature": Value::Null,
                            "p_payload": Value::Null,
                        }),
                    ) {
                        return err_json(&format_share_http_error(&e));
                    }
                    json!({ "ok": true }).to_string()
                }
                "category" => {
                    let cid = action
                        .get("categoryId")
                        .or_else(|| action.get("sharedCategoryId"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    if let Err(e) = client.rpc(
                        token,
                        "noticas_respond_to_category_invite",
                        &json!({ "p_category_id": cid, "p_accept": false }),
                    ) {
                        return err_json(&format_share_http_error(&e));
                    }
                    json!({ "ok": true }).to_string()
                }
                _ => {
                    let sid = action.get("sharedId").and_then(|v| v.as_str()).unwrap_or("");
                    if let Err(e) = client.rpc(
                        token,
                        "noticas_respond_to_invite",
                        &json!({ "p_list_id": sid, "p_accept": false }),
                    ) {
                        return err_json(&format_share_http_error(&e));
                    }
                    json!({ "ok": true }).to_string()
                }
            }
        }

        "share_category" => {
            let cat_id = action.get("categoryId").and_then(|v| v.as_str()).unwrap_or("");
            let email = action.get("email").and_then(|v| v.as_str()).unwrap_or("").trim();
            let Some(ci) = store.workspace.categories.iter().position(|c| c.id == cat_id) else {
                return err_json("Category not found.");
            };
            let orig_cat = store.workspace.categories[ci].clone();
            if let Some(existing_sc) = orig_cat.shared_category_id.clone() {
                if !email.is_empty() {
                    match invite_to_category_helper(acc, &keys, client, token, store, &existing_sc, email, now) {
                        Ok(st) => {
                            return sync_and_return_board(
                                dir,
                                acc,
                                ws_key,
                                client,
                                token,
                                store,
                                &[
                                    ("sharedCategoryId", Value::String(existing_sc)),
                                    ("inviteStatus", Value::String(st.to_string())),
                                ],
                            );
                        }
                        Err(e) => return err_json(&e),
                    }
                }
                return sync_and_return_board(
                    dir,
                    acc,
                    ws_key,
                    client,
                    token,
                    store,
                    &[("sharedCategoryId", Value::String(existing_sc))],
                );
            }

            if orig_cat.lists.iter().any(is_shared_list) {
                return err_json("A category holding a shared list cannot be shared as a category.");
            }
            for l in &orig_cat.lists {
                let c = stamp_shared_list(None, l, &[], now);
                if !shared_list_fits(&c) {
                    return err_json(&format!("List '{}' is too large to share.", l.name));
                }
            }

            let sc_id = random_uuid();
            let (ckey, epoch) = match new_list_key(1) {
                Ok(v) => v,
                Err(e) => return err_json(&e.to_string()),
            };
            let crev = random_uuid();
            let cgrant = match make_list_grant(
                &ckey,
                &keys.signing_key,
                &GrantSubject {
                    list_id: &sc_id,
                    epoch,
                    owner_id: &acc.id,
                    recipient_id: &acc.id,
                    recipient_public_key: &keys.public_key,
                    role: "owner",
                    kind: GrantKind::Category,
                },
            ) {
                Ok(g) => g,
                Err(e) => return err_json(&e.to_string()),
            };
            let mut cat_content = json!({
                "version": SHARED_CATEGORY_VERSION,
                "name": orig_cat.name,
                "icon": orig_cat.icon,
                "at": { "name": now, "icon": now },
                "lists": [],
                "deleted": [],
            });
            let init_ct = match encrypt_shared_category(&ckey, &sc_id, &crev, 1, epoch, &cat_content) {
                Ok(c) => c,
                Err(e) => return err_json(&e.to_string()),
            };
            if let Err(e) = client.rpc(
                token,
                "noticas_create_shared_category",
                &json!({
                    "p_id": sc_id,
                    "p_revision": crev,
                    "p_ciphertext": init_ct,
                    "p_wrapped_key": cgrant.wrapped_key,
                    "p_signature": cgrant.signature,
                }),
            ) {
                return err_json(&format_share_http_error(&e));
            }

            // Bring all lists in the category into the shared category
            let mut new_list_ptrs: Vec<List> = Vec::new();
            let mut entries_arr: Vec<Value> = Vec::new();
            let mut created_sids: Vec<String> = Vec::new();
            for l in &orig_cat.lists {
                let sid = category_list_id(&sc_id, &l.id);
                let (lkey, _) = match new_list_key(epoch) {
                    Ok(v) => v,
                    Err(e) => return err_json(&e.to_string()),
                };
                let lcontent = stamp_shared_list(None, l, &[], now);
                let lrev = random_uuid();
                let lct = match encrypt_shared_list(&lkey, &sid, &lrev, 1, epoch, &lcontent) {
                    Ok(c) => c,
                    Err(e) => return err_json(&e.to_string()),
                };
                if let Err(e) = client.rpc(
                    token,
                    "noticas_create_category_list",
                    &json!({
                        "p_category_id": sc_id,
                        "p_list_id": sid,
                        "p_revision": lrev,
                        "p_epoch": epoch,
                        "p_ciphertext": lct,
                    }),
                ) {
                    if client.rpc(token, "noticas_delete_shared_category", &json!({ "p_id": sc_id })).is_ok() {
                        for csid in &created_sids {
                            empty_image_folder(client, token, csid);
                        }
                    }
                    return err_json(&format_share_http_error(&e));
                }
                let _ = copy_task_images(dir, client, token, &l.tasks, &acc.id, &sid, false);
                created_sids.push(sid.clone());
                entries_arr.push(json!({
                    "id": sid,
                    "at": now,
                    "keys": { epoch.to_string(): export_list_key(&lkey) }
                }));
                store.shared_lists.insert(
                    sid.clone(),
                    json!({
                        "content": lcontent,
                        "key": export_list_key(&lkey),
                        "epoch": epoch,
                    }),
                );
                new_list_ptrs.push(List {
                    id: l.id.clone(),
                    name: l.name.clone(),
                    kind: l.kind.clone(),
                    sort_order: l.sort_order.clone(),
                    tasks: l.tasks.clone(),
                    shared_id: Some(sid),
                    shared: Some(json!({
                        "category": sc_id,
                        "owner": acc.id,
                        "signingKey": keys.signing_public_key,
                        "epoch": 1,
                    })),
                    reminders: own_reminders_map(&l.tasks),
                    sharing: None,
                    unavailable: None,
                    ..Default::default()
                });
            }

            if !entries_arr.is_empty() {
                cat_content
                    .as_object_mut()
                    .unwrap()
                    .insert("lists".to_string(), Value::Array(entries_arr));
                let crev2 = random_uuid();
                let ct2 = match encrypt_shared_category(&ckey, &sc_id, &crev2, 2, epoch, &cat_content) {
                    Ok(c) => c,
                    Err(e) => return err_json(&e.to_string()),
                };
                match check_cas_rpc(client.rpc(
                    token,
                    "noticas_save_shared_category",
                    &json!({
                        "p_id": sc_id,
                        "p_expected_revision": crev,
                        "p_new_revision": crev2,
                        "p_epoch": epoch,
                        "p_ciphertext": ct2,
                    }),
                )) {
                    Ok(CasSaveResult::Saved) => {}
                    Ok(CasSaveResult::Conflict(_)) => {
                        if client.rpc(token, "noticas_delete_shared_category", &json!({ "p_id": sc_id })).is_ok() {
                            for csid in &created_sids {
                                empty_image_folder(client, token, csid);
                            }
                        }
                        return err_json("Could not save shared category; another change conflicted.");
                    }
                    Err(e) => {
                        if client.rpc(token, "noticas_delete_shared_category", &json!({ "p_id": sc_id })).is_ok() {
                            for csid in &created_sids {
                                empty_image_folder(client, token, csid);
                            }
                        }
                        return err_json(&format_share_http_error(&e));
                    }
                }
            }

            store.workspace.categories[ci].shared_category_id = Some(sc_id.clone());
            store.workspace.categories[ci].shared_category = Some(json!({
                "owner": acc.id,
                "signingKey": keys.signing_public_key,
                "epoch": epoch,
                "members": [],
            }));
            store.workspace.categories[ci].lists = new_list_ptrs;
            store.shared_categories.insert(sc_id.clone(), cat_content);
            store.pending = true;

            let mut invite_status = "shared";
            if !email.is_empty() {
                match invite_to_category_helper(acc, &keys, client, token, store, &sc_id, email, now) {
                    Ok(st) => invite_status = st,
                    Err(e) => {
                        let deleted = client.rpc(token, "noticas_delete_shared_category", &json!({ "p_id": sc_id })).is_ok();
                        for csid in &created_sids {
                            if deleted {
                                empty_image_folder(client, token, csid);
                            }
                            store.shared_lists.remove(csid);
                        }
                        store.workspace.categories[ci] = orig_cat;
                        store.shared_categories.remove(&sc_id);
                        return err_json(&e);
                    }
                }
            }

            sync_and_return_board(
                dir,
                acc,
                ws_key,
                client,
                token,
                store,
                &[
                    ("sharedCategoryId", Value::String(sc_id)),
                    ("inviteStatus", Value::String(invite_status.to_string())),
                ],
            )
        }

        "invite_category" => {
            let sc_id = action
                .get("sharedCategoryId")
                .or_else(|| action.get("categoryId"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let email = action.get("email").and_then(|v| v.as_str()).unwrap_or("");
            match invite_to_category_helper(acc, &keys, client, token, store, sc_id, email, now) {
                Ok(st) => sync_and_return_board(
                    dir,
                    acc,
                    ws_key,
                    client,
                    token,
                    store,
                    &[("inviteStatus", Value::String(st.to_string()))],
                ),
                Err(e) => err_json(&e),
            }
        }

        "category_members" => {
            let sc_id = action
                .get("sharedCategoryId")
                .or_else(|| action.get("categoryId"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let Some(cat) = find_cat_by_shared_id(&store.workspace, sc_id).cloned() else {
                return err_json("Shared category not found.");
            };
            let Some(pin) = cat.shared_category.clone() else {
                return err_json("Missing shared category metadata.");
            };
            let owner = pin.get("owner").and_then(|v| v.as_str()).unwrap_or("");
            let called = fetch_names_map(client, token, "noticas_category_names", "p_category_id", sc_id);
            if owner != acc.id {
                let owner_email = client
                    .rpc(token, "noticas_category_owner_email", &json!({ "p_category_id": sc_id }))
                    .ok()
                    .and_then(|v| v.as_str().map(|s| s.to_string()))
                    .unwrap_or_default();
                return json!({
                    "ok": true,
                    "isOwner": false,
                    "ownerEmail": owner_email,
                    "ownerName": called.get(owner).cloned().unwrap_or_default(),
                })
                .to_string();
            }

            let record_snapshot = pin
                .get("members")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            for m in &record_snapshot {
                if m.get("pending").is_some_and(|v| !v.is_null()) {
                    let em = m.get("email").and_then(|v| v.as_str()).unwrap_or("");
                    if !em.is_empty() {
                        let _ = invite_to_category_helper(acc, &keys, client, token, store, sc_id, em, now);
                    }
                }
            }
            let mrows = match client.rest_get(
                token,
                &format!("/rest/v1/noticas_category_members?category_id=eq.{sc_id}&select=user_id,accepted_at"),
            ) {
                Ok(Value::Array(a)) => a,
                _ => Vec::new(),
            };
            let final_record = find_cat_by_shared_id(&store.workspace, sc_id)
                .and_then(|c| c.shared_category.as_ref())
                .and_then(|p| p.get("members"))
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            let members_out: Vec<Value> = final_record
                .iter()
                .map(|m| {
                    let mid = m.get("id").and_then(|v| v.as_str()).unwrap_or("");
                    let em = m.get("email").and_then(|v| v.as_str()).unwrap_or("");
                    let pending = m.get("pending").is_some_and(|v| !v.is_null());
                    let row = mrows.iter().find(|r| r.get("user_id").and_then(|v| v.as_str()) == Some(mid));
                    let state = if pending {
                        "pending"
                    } else if let Some(r) = row {
                        if r.get("accepted_at").is_some_and(|v| !v.is_null()) {
                            "accepted"
                        } else {
                            "invited"
                        }
                    } else {
                        "missing"
                    };
                    json!({
                        "id": mid,
                        "email": em,
                        "name": called.get(mid).cloned().unwrap_or_default(),
                        "role": "editor",
                        "state": state,
                    })
                })
                .collect();
            json!({
                "ok": true,
                "isOwner": true,
                "members": members_out,
            })
            .to_string()
        }

        "remove_category_member" => {
            let sc_id = action
                .get("sharedCategoryId")
                .or_else(|| action.get("categoryId"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let member_id = action.get("memberId").and_then(|v| v.as_str()).unwrap_or("");
            let Some(cat) = find_cat_by_shared_id(&store.workspace, sc_id).cloned() else {
                return err_json("Shared category not found.");
            };
            let Some(pin) = cat.shared_category.as_ref() else {
                return err_json("Missing shared category metadata.");
            };
            if pin.get("owner").and_then(|v| v.as_str()) != Some(acc.id.as_str()) {
                return err_json("Only the owner can remove members.");
            }
            let member = pin
                .get("members")
                .and_then(|v| v.as_array())
                .and_then(|arr| arr.iter().find(|m| m.get("id").and_then(|v| v.as_str()) == Some(member_id)))
                .cloned();
            let Some(m) = member else {
                return sync_and_return_board(dir, acc, ws_key, client, token, store, &[]);
            };
            if m.get("pending").is_some_and(|v| !v.is_null()) {
                let em = m.get("email").and_then(|v| v.as_str()).unwrap_or("");
                if let Err(e) = client.rpc(
                    token,
                    "noticas_cancel_category_invite",
                    &json!({ "p_category_id": sc_id, "p_email": em }),
                ) {
                    return err_json(&format_share_http_error(&e));
                }
                if let Some(cm) = find_cat_by_shared_id_mut(&mut store.workspace, sc_id) {
                    if let Some(Value::Array(arr)) = cm
                        .shared_category
                        .as_mut()
                        .and_then(|p| p.get_mut("members"))
                    {
                        arr.retain(|x| x.get("id").and_then(|v| v.as_str()) != Some(member_id));
                    }
                }
                store.pending = true;
            } else if let Err(e) = rotate_shared_category_key(
                acc,
                &keys,
                client,
                token,
                store,
                sc_id,
                &[member_id.to_string()],
                now,
            ) {
                return err_json(&e);
            }
            sync_and_return_board(dir, acc, ws_key, client, token, store, &[])
        }

        "leave_category" => {
            let sc_id = action
                .get("sharedCategoryId")
                .or_else(|| action.get("categoryId"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let Some(ci) = store
                .workspace
                .categories
                .iter()
                .position(|c| c.shared_category_id.as_deref() == Some(sc_id))
            else {
                return err_json("Shared category not found.");
            };
            if store.workspace.categories[ci]
                .shared_category
                .as_ref()
                .and_then(|p| p.get("owner"))
                .and_then(|v| v.as_str())
                == Some(acc.id.as_str())
            {
                return err_json("Owners cannot leave a shared category. Stop sharing or delete it instead.");
            }
            let snap = capture_local_shared_snapshot(&store.workspace);
            let _ = hydrate_and_sync_shared(dir, acc, ws_key, client, token, store, &snap, now);

            if let Err(e) = client.rpc(token, "noticas_leave_category", &json!({ "p_category_id": sc_id })) {
                return err_json(&format_share_http_error(&e));
            }
            let removed = store.workspace.categories.remove(ci);
            for l in &removed.lists {
                if let Some(ref sid) = l.shared_id {
                    store.shared_lists.remove(sid);
                }
            }
            store.shared_categories.remove(sc_id);
            if store.workspace.selected_id.as_deref() == Some(removed.id.as_str()) {
                store.workspace.selected_id = store
                    .workspace
                    .categories
                    .get(ci)
                    .or_else(|| store.workspace.categories.last())
                    .map(|c| c.id.clone());
            }
            store.pending = true;
            sync_and_return_board(dir, acc, ws_key, client, token, store, &[])
        }

        "unshare_category" | "delete_shared_category" => {
            let sc_id = action
                .get("sharedCategoryId")
                .or_else(|| action.get("categoryId"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let delete_for_everyone = kind == "delete_shared_category";
            let Some(ci) = store
                .workspace
                .categories
                .iter()
                .position(|c| c.shared_category_id.as_deref() == Some(sc_id))
            else {
                return err_json("Shared category not found.");
            };
            if store.workspace.categories[ci]
                .shared_category
                .as_ref()
                .and_then(|p| p.get("owner"))
                .and_then(|v| v.as_str())
                != Some(acc.id.as_str())
            {
                return err_json("Only the owner can perform this action.");
            }
            let snap = capture_local_shared_snapshot(&store.workspace);
            let _ = hydrate_and_sync_shared(dir, acc, ws_key, client, token, store, &snap, now);

            // Re-locate category by shared_category_id after hydration so stale indices can never be used.
            let Some(ci) = store
                .workspace
                .categories
                .iter()
                .position(|c| c.shared_category_id.as_deref() == Some(sc_id))
            else {
                return err_json("Shared category not found.");
            };
            if store.workspace.categories[ci]
                .shared_category
                .as_ref()
                .and_then(|p| p.get("owner"))
                .and_then(|v| v.as_str())
                != Some(acc.id.as_str())
            {
                return err_json("Only the owner can perform this action.");
            }

            let cat = store.workspace.categories[ci].clone();
            // Copy all images before mutating workspace or deleting anything on the server.
            for l in &cat.lists {
                if let Some(ref sid) = l.shared_id {
                    if let Err(msg) = copy_task_images(
                        dir,
                        client,
                        token,
                        &l.tasks,
                        sid,
                        &acc.id,
                        delete_for_everyone,
                    ) {
                        return err_json(&msg);
                    }
                }
            }

            let before_ws = store.workspace.clone();
            let before_sl = store.shared_lists.clone();
            let before_sc = store.shared_categories.clone();
            let before_pending = store.pending;

            let mut sids_to_empty: Vec<String> = Vec::new();
            let mut personal_lists: Vec<List> = Vec::new();
            let mut taken = collect_workspace_ids_except(&store.workspace, "", "");
            for l in &cat.lists {
                if let Some(ref sid) = l.shared_id {
                    sids_to_empty.push(sid.clone());
                    store.shared_lists.remove(sid);
                }
                let ptasks = strip_at_and_apply_reminders(&l.tasks, l.reminders.as_ref(), &taken);
                for t in &ptasks {
                    taken.insert(t.id.clone());
                }
                personal_lists.push(List {
                    id: l.id.clone(),
                    name: l.name.clone(),
                    kind: l.kind.clone(),
                    sort_order: l.sort_order.clone(),
                    tasks: ptasks,
                    shared_id: None,
                    shared: None,
                    reminders: None,
                    sharing: None,
                    unavailable: None,
                    ..Default::default()
                });
            }
            let personal_cat = Category {
                id: cat.id.clone(),
                name: cat.name.clone(),
                icon: cat.icon.clone(),
                lists: personal_lists,
                shared_category_id: None,
                shared_category: None,
                sharing: None,
                ..Default::default()
            };

            if delete_for_everyone {
                store.workspace.categories.remove(ci);
                if let Ok(ent) = serde_json::to_value(&personal_cat) {
                    store.workspace.trash.push(TrashEntry {
                        kind: "category".to_string(),
                        entity: ent,
                        index: ci,
                        category_id: None,
                        list_id: None,
                        children: None,
                        deleted: Some(now),
                        shared: None,
                        replaced: None,
                        ..Default::default()
                    });
                }
                if store.workspace.selected_id.as_deref() == Some(cat.id.as_str()) {
                    store.workspace.selected_id = store
                        .workspace
                        .categories
                        .get(ci)
                        .or_else(|| store.workspace.categories.last())
                        .map(|c| c.id.clone());
                }
            } else {
                store.workspace.categories[ci] = personal_cat;
            }
            store.shared_categories.remove(sc_id);
            store.pending = true;

            // The other shared lists are read before the upload strips their tasks (sync_and_return_board_from).
            let others = capture_local_shared_snapshot(&store.workspace);
            if let Err(e) = sync_workspace_row(acc, ws_key, client, token, store, now) {
                store.workspace = before_ws;
                store.shared_lists = before_sl;
                store.shared_categories = before_sc;
                store.pending = before_pending;
                return err_json(&format_sync_row_error(&e));
            }
            if let Err(e) = client.rpc(token, "noticas_delete_shared_category", &json!({ "p_id": sc_id })) {
                store.workspace = before_ws;
                store.shared_lists = before_sl;
                store.shared_categories = before_sc;
                store.pending = true;
                return err_json(&format_share_http_error(&e));
            }
            for sid in &sids_to_empty {
                empty_image_folder(client, token, sid);
            }
            sync_and_return_board_from(dir, acc, ws_key, client, token, store, others, &[])
        }

        "delete_category_list" => {
            let sc_id = action
                .get("sharedCategoryId")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let sid = action.get("sharedId").and_then(|v| v.as_str()).unwrap_or("");
            if let Err(e) = client.rpc(token, "noticas_delete_category_list", &json!({ "p_list_id": sid })) {
                return err_json(&format_share_http_error(&e));
            }
            if let Some(cat_mut) = find_cat_by_shared_id_mut(&mut store.workspace, sc_id) {
                cat_mut.lists.retain(|l| l.shared_id.as_deref() != Some(sid));
            }
            store.shared_lists.remove(sid);
            store.pending = true;
            sync_and_return_board(dir, acc, ws_key, client, token, store, &[])
        }

        _ => err_json(&format!("Unknown sharing action: {kind}")),
    }
}

fn handle_offers(
    dir: &Path,
    acc: &AccountState,
    ws_key: &[u8; 32],
    keys: &AccountKeyBundle,
    client: &SupabaseClient,
    token: &str,
    store: &mut LocalStore,
    now: i64,
) -> String {
    let known_lists: HashSet<String> = store
        .workspace
        .categories
        .iter()
        .flat_map(|c| c.lists.iter())
        .filter_map(|l| l.shared_id.clone())
        .collect();
    let known_cats: HashSet<String> = store
        .workspace
        .categories
        .iter()
        .filter_map(|c| c.shared_category_id.clone())
        .collect();

    let mut list_offers: Vec<Value> = Vec::new();
    let mut granted_lists: HashSet<String> = HashSet::new();
    let mut adopted_any = false;

    if let Ok(Value::Array(grants)) = client.rest_get(
        token,
        &format!(
            "/rest/v1/noticas_list_members?user_id=eq.{}&select=list_id,epoch,role,wrapped_key,signature,accepted_at",
            acc.id
        ),
    ) {
        for grant in grants {
            let sid = grant.get("list_id").and_then(|v| v.as_str()).unwrap_or("");
            if sid.is_empty() {
                continue;
            }
            granted_lists.insert(sid.to_string());
            let role = grant.get("role").and_then(|v| v.as_str()).unwrap_or("editor");
            if role == "owner" || known_lists.contains(sid) {
                continue;
            }
            let accepted = grant.get("accepted_at").is_some_and(|v| !v.is_null());
            let Ok(Value::Array(lrows)) = client.rest_get(
                token,
                &format!("/rest/v1/noticas_shared_lists?id=eq.{sid}&select=id,owner_id,epoch,revision,ciphertext"),
            ) else {
                continue;
            };
            let Some(lrow) = lrows.first() else { continue };
            let g_epoch = grant.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1);
            let r_epoch = lrow.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1);
            if g_epoch != r_epoch {
                continue;
            }
            let Ok(skey_val) = client.rpc(token, "noticas_list_owner_signing_key", &json!({ "p_list_id": sid })) else {
                continue;
            };
            let Some(skey) = skey_val.as_str().filter(|s| is_account_public_key(s)) else {
                continue;
            };
            let owner_id = lrow.get("owner_id").and_then(|v| v.as_str()).unwrap_or("");
            let wk = grant.get("wrapped_key").and_then(|v| v.as_str()).unwrap_or("");
            let sig = grant.get("signature").and_then(|v| v.as_str()).unwrap_or("");
            let subj = GrantSubject {
                list_id: sid,
                epoch: g_epoch,
                owner_id,
                recipient_id: &acc.id,
                recipient_public_key: &keys.public_key,
                role,
                kind: GrantKind::List,
            };
            let Ok((lkey, _, _)) = open_list_grant(&keys.private_key, skey, wk, sig, g_epoch, &subj) else {
                continue;
            };
            let rev = lrow.get("revision").and_then(|v| v.as_str()).unwrap_or("");
            let ct = lrow.get("ciphertext").and_then(|v| v.as_str()).unwrap_or("");
            let Ok((raw, _)) = decrypt_shared_list(&lkey, sid, rev, r_epoch, ct, g_epoch) else {
                continue;
            };
            let Ok(content) = read_shared_list(&raw, now) else {
                continue;
            };
            let from_email = client
                .rpc(token, "noticas_list_owner_email", &json!({ "p_list_id": sid }))
                .ok()
                .and_then(|v| v.as_str().map(|s| s.to_string()))
                .unwrap_or_default();
            let called = fetch_names_map(client, token, "noticas_list_names", "p_list_id", sid);
            let name = content
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("Shared list")
                .to_string();
            let list_kind = content.get("kind").and_then(|v| v.as_str()).map(|s| s.to_string());
            let count = content
                .get("tasks")
                .and_then(|v| v.as_array())
                .map(|a| a.len())
                .unwrap_or(0);
            let mut pin = json!({
                "owner": owner_id,
                "signingKey": skey,
                "epoch": g_epoch,
            });
            if !from_email.is_empty() {
                pin.as_object_mut()
                    .unwrap()
                    .insert("email".to_string(), Value::String(from_email.clone()));
            }
            if role == "viewer" {
                pin.as_object_mut()
                    .unwrap()
                    .insert("viewer".to_string(), Value::Bool(true));
            }
            if accepted {
                // Auto-adopt already-accepted grant onto board
                if let Some(target_cat) = store
                    .workspace
                    .categories
                    .iter_mut()
                    .find(|c| !is_shared_category(c) && c.lists.len() < MAX_LISTS_PER_CATEGORY)
                {
                    target_cat.lists.push(List {
                        id: random_uuid(),
                        name: name.clone(),
                        kind: list_kind.clone(),
                        sort_order: None,
                        tasks: Vec::new(),
                        shared_id: Some(sid.to_string()),
                        shared: Some(pin),
                        reminders: None,
                        sharing: None,
                        unavailable: None,
                        ..Default::default()
                    });
                    adopted_any = true;
                }
            } else {
                list_offers.push(json!({
                    "sharedId": sid,
                    "name": name,
                    "kind": list_kind,
                    "count": count,
                    "role": role,
                    "from": from_email,
                    "fromName": called.get(owner_id).cloned().unwrap_or_default(),
                    "unnamed": false,
                    "shared": pin,
                }));
            }
        }
    }

    // Pre-grant list email invites
    if let Ok(Value::Array(invites)) = client.rest_get(
        token,
        "/rest/v1/noticas_list_invites?select=list_id,role,invited_by,accepted_by",
    ) {
        for inv in invites {
            let sid = inv.get("list_id").and_then(|v| v.as_str()).unwrap_or("");
            let inv_by = inv.get("invited_by").and_then(|v| v.as_str()).unwrap_or("");
            if sid.is_empty() || inv_by == acc.id || known_lists.contains(sid) || granted_lists.contains(sid) {
                continue;
            }
            let from = client
                .rpc(token, "noticas_list_invite_sender", &json!({ "p_list_id": sid }))
                .ok()
                .and_then(|v| v.as_str().map(|s| s.to_string()))
                .unwrap_or_default();
            let waiting = inv.get("accepted_by").and_then(|v| v.as_str()) == Some(acc.id.as_str());
            list_offers.push(json!({
                "sharedId": sid,
                "unnamed": true,
                "waiting": waiting,
                "role": inv.get("role").and_then(|v| v.as_str()).unwrap_or("editor"),
                "from": from,
            }));
        }
    }

    // Handover offers
    let mut handover_offers: Vec<Value> = Vec::new();
    if let Ok(Value::Array(reqs)) = client.rest_get(
        token,
        "/rest/v1/noticas_list_handover_requests?select=list_id,from_owner,to_user,epoch,payload,signature,expires_at,accepted_at,declined_at",
    ) {
        for row in reqs {
            if row.get("to_user").and_then(|v| v.as_str()) != Some(acc.id.as_str())
                || row.get("accepted_at").is_some_and(|v| !v.is_null())
                || row.get("declined_at").is_some_and(|v| !v.is_null())
            {
                continue;
            }
            let sid = row.get("list_id").and_then(|v| v.as_str()).unwrap_or("");
            let Some(list) = find_list_by_shared_id(&store.workspace, sid) else {
                continue;
            };
            let Some(pin) = list.shared.as_ref() else { continue };
            let pin_owner = pin.get("owner").and_then(|v| v.as_str()).unwrap_or("");
            let pin_skey = pin.get("signingKey").and_then(|v| v.as_str()).unwrap_or("");
            if pin_owner != row.get("from_owner").and_then(|v| v.as_str()).unwrap_or("") {
                continue;
            }
            let payload = row.get("payload").and_then(|v| v.as_str()).unwrap_or("");
            let sig = row.get("signature").and_then(|v| v.as_str()).unwrap_or("");
            let req_ep = row.get("epoch").and_then(|v| v.as_i64()).unwrap_or(0);
            let Ok(h) = open_list_handover(payload, sig, sid, pin_owner, pin_skey) else {
                continue;
            };
            if h.to != acc.id || h.epoch != req_ep || h.signing_key != keys.signing_public_key {
                continue;
            }
            let called = fetch_names_map(client, token, "noticas_list_names", "p_list_id", sid);
            handover_offers.push(json!({
                "sharedId": sid,
                "name": list.name,
                "from": pin.get("email").and_then(|v| v.as_str()).unwrap_or(""),
                "fromName": called.get(pin_owner).cloned().unwrap_or_default(),
                "expiresAt": row.get("expires_at").cloned().unwrap_or(Value::Null),
                "epoch": req_ep,
                "payload": payload,
                "signature": sig,
            }));
        }
    }

    // Category offers
    let mut category_offers: Vec<Value> = Vec::new();
    let mut granted_cats: HashSet<String> = HashSet::new();
    if let Ok(Value::Array(cgrants)) = client.rest_get(
        token,
        &format!(
            "/rest/v1/noticas_category_members?user_id=eq.{}&select=category_id,epoch,role,wrapped_key,signature,accepted_at",
            acc.id
        ),
    ) {
        for grant in cgrants {
            let cid = grant.get("category_id").and_then(|v| v.as_str()).unwrap_or("");
            if cid.is_empty() {
                continue;
            }
            granted_cats.insert(cid.to_string());
            let role = grant.get("role").and_then(|v| v.as_str()).unwrap_or("editor");
            if role == "owner" || known_cats.contains(cid) || grant.get("accepted_at").is_some_and(|v| !v.is_null()) {
                continue;
            }
            let Ok(Value::Array(crows)) = client.rest_get(
                token,
                &format!("/rest/v1/noticas_shared_categories?id=eq.{cid}&select=id,owner_id,epoch,revision,ciphertext"),
            ) else {
                continue;
            };
            let Some(crow) = crows.first() else { continue };
            let g_epoch = grant.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1);
            let r_epoch = crow.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1);
            if g_epoch != r_epoch {
                continue;
            }
            let Ok(skey_val) = client.rpc(token, "noticas_category_owner_signing_key", &json!({ "p_category_id": cid })) else {
                continue;
            };
            let Some(skey) = skey_val.as_str().filter(|s| is_account_public_key(s)) else {
                continue;
            };
            let owner_id = crow.get("owner_id").and_then(|v| v.as_str()).unwrap_or("");
            let wk = grant.get("wrapped_key").and_then(|v| v.as_str()).unwrap_or("");
            let sig = grant.get("signature").and_then(|v| v.as_str()).unwrap_or("");
            let subj = GrantSubject {
                list_id: cid,
                epoch: g_epoch,
                owner_id,
                recipient_id: &acc.id,
                recipient_public_key: &keys.public_key,
                role,
                kind: GrantKind::Category,
            };
            let Ok((ckey, _, _)) = open_list_grant(&keys.private_key, skey, wk, sig, g_epoch, &subj) else {
                continue;
            };
            let rev = crow.get("revision").and_then(|v| v.as_str()).unwrap_or("");
            let ct = crow.get("ciphertext").and_then(|v| v.as_str()).unwrap_or("");
            let Ok((raw, _)) = decrypt_shared_category(&ckey, cid, rev, r_epoch, ct, g_epoch) else {
                continue;
            };
            let Ok(clean) = read_shared_category(&raw) else {
                continue;
            };
            let from = client
                .rpc(token, "noticas_category_owner_email", &json!({ "p_category_id": cid }))
                .ok()
                .and_then(|v| v.as_str().map(|s| s.to_string()))
                .unwrap_or_default();
            category_offers.push(json!({
                "categoryId": cid,
                "name": clean.get("name").and_then(|v| v.as_str()).unwrap_or("Shared category"),
                "listCount": clean.get("lists").and_then(|v| v.as_array()).map(|a| a.len()).unwrap_or(0),
                "from": from,
                "granted": true,
                "owner": owner_id,
                "signingKey": skey,
                "epoch": g_epoch,
            }));
        }
    }
    if let Ok(Value::Array(cinvs)) = client.rest_get(
        token,
        "/rest/v1/noticas_category_invites?select=category_id,invited_by,accepted_by,expires_at",
    ) {
        for inv in cinvs {
            let cid = inv.get("category_id").and_then(|v| v.as_str()).unwrap_or("");
            let inv_by = inv.get("invited_by").and_then(|v| v.as_str()).unwrap_or("");
            if cid.is_empty() || inv_by == acc.id || known_cats.contains(cid) || granted_cats.contains(cid) {
                continue;
            }
            let from = client
                .rpc(token, "noticas_category_invite_sender", &json!({ "p_category_id": cid }))
                .ok()
                .and_then(|v| v.as_str().map(|s| s.to_string()))
                .unwrap_or_default();
            category_offers.push(json!({
                "categoryId": cid,
                "from": from,
                "granted": false,
                "waiting": inv.get("accepted_by").and_then(|v| v.as_str()) == Some(acc.id.as_str()),
            }));
        }
    }

    if adopted_any {
        store.pending = true;
        let _ = sync_and_return_board(dir, acc, ws_key, client, token, store, &[]);
    }

    json!({
        "ok": true,
        "listOffers": list_offers,
        "categoryOffers": category_offers,
        "handoverOffers": handover_offers,
    })
    .to_string()
}

fn handle_accept_offer(
    dir: &Path,
    acc: &AccountState,
    ws_key: &[u8; 32],
    keys: &AccountKeyBundle,
    client: &SupabaseClient,
    token: &str,
    store: &mut LocalStore,
    action: &Value,
    now: i64,
) -> String {
    let offer_kind = action.get("offerKind").and_then(|v| v.as_str()).unwrap_or("list");
    match offer_kind {
        "handover" => {
            let sid = action.get("sharedId").and_then(|v| v.as_str()).unwrap_or("");
            let Some(list) = find_list_by_shared_id(&store.workspace, sid).cloned() else {
                return err_json("Shared list not found.");
            };
            let Some(pin) = list.shared.clone() else {
                return err_json("Missing shared metadata.");
            };
            let req_q = format!(
                "/rest/v1/noticas_list_handover_requests?list_id=eq.{sid}&select=list_id,from_owner,to_user,epoch,payload,signature"
            );
            let Value::Array(reqs) = (match client.rest_get(token, &req_q) {
                Ok(v) => v,
                Err(e) => return err_json(&format_share_http_error(&e)),
            }) else {
                return err_json("Handover request not found.");
            };
            let Some(row) = reqs.first() else {
                return err_json("Handover request is no longer open.");
            };
            let pin_owner = pin.get("owner").and_then(|v| v.as_str()).unwrap_or("");
            let pin_skey = pin.get("signingKey").and_then(|v| v.as_str()).unwrap_or("");
            let payload = row.get("payload").and_then(|v| v.as_str()).unwrap_or("");
            let sig = row.get("signature").and_then(|v| v.as_str()).unwrap_or("");
            let req_ep = row.get("epoch").and_then(|v| v.as_i64()).unwrap_or(0);
            let handover = match open_list_handover(payload, sig, sid, pin_owner, pin_skey) {
                Ok(h) => h,
                Err(_) => return err_json("Handover signature could not be verified."),
            };
            if handover.to != acc.id
                || handover.epoch != req_ep
                || handover.signing_key != keys.signing_public_key
            {
                return err_json("Handover request does not match this account.");
            }
            let ans = match client.rpc(
                token,
                "noticas_answer_list_handover",
                &json!({
                    "p_list_id": sid,
                    "p_accept": true,
                    "p_signature": sig,
                    "p_payload": payload,
                }),
            ) {
                Ok(v) => v,
                Err(e) => return err_json(&format_share_http_error(&e)),
            };
            let status = ans.as_str().unwrap_or("taken").to_string();
            if status == "taken" {
                let members: Vec<Value> = handover
                    .members
                    .iter()
                    .filter(|m| m.id != acc.id)
                    .filter_map(|m| serde_json::to_value(m).ok())
                    .collect();
                if let Some(lm) = find_list_by_shared_id_mut(&mut store.workspace, sid) {
                    lm.shared = Some(json!({
                        "owner": acc.id,
                        "signingKey": keys.signing_public_key,
                        "epoch": handover.epoch,
                        "handedOver": {
                            "owner": pin_owner,
                            "signingKey": pin_skey,
                            "epoch": handover.epoch,
                        },
                        "members": members,
                    }));
                }
                store.pending = true;
                // Rotate key immediately so new owner issues their own epoch+1 key
                let _ = rotate_shared_list_key(acc, keys, client, token, store, sid, &[], now);
            }
            sync_and_return_board(
                dir,
                acc,
                ws_key,
                client,
                token,
                store,
                &[("handoverStatus", Value::String(status))],
            )
        }

        "category" => {
            let cid = action
                .get("categoryId")
                .or_else(|| action.get("sharedCategoryId"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if find_cat_by_shared_id(&store.workspace, cid).is_some() {
                return sync_and_return_board(dir, acc, ws_key, client, token, store, &[]);
            }
            if store.workspace.categories.len() >= MAX_CATEGORIES {
                return err_json("You already have the maximum number of categories (25).");
            }
            if let Err(e) = client.rpc(
                token,
                "noticas_respond_to_category_invite",
                &json!({ "p_category_id": cid, "p_accept": true }),
            ) {
                return err_json(&format_share_http_error(&e));
            }
            // Check if grant exists
            let mrow_q = format!(
                "/rest/v1/noticas_category_members?category_id=eq.{cid}&user_id=eq.{}&select=epoch,role,wrapped_key,signature",
                acc.id
            );
            let mrows = match client.rest_get(token, &mrow_q) {
                Ok(Value::Array(a)) => a,
                _ => Vec::new(),
            };
            let Some(mrow) = mrows.first() else {
                return json!({ "ok": true, "status": "waiting" }).to_string();
            };
            let crow_q = format!(
                "/rest/v1/noticas_shared_categories?id=eq.{cid}&select=id,owner_id,epoch,revision,ciphertext"
            );
            let Ok(Value::Array(crows)) = client.rest_get(token, &crow_q) else {
                return err_json("Could not read shared category.");
            };
            let Some(crow) = crows.first() else {
                return err_json("Shared category is no longer available.");
            };
            let Ok(skey_val) = client.rpc(token, "noticas_category_owner_signing_key", &json!({ "p_category_id": cid })) else {
                return err_json("Could not verify category owner.");
            };
            let Some(skey) = skey_val.as_str().filter(|s| is_account_public_key(s)) else {
                return err_json("Could not verify category owner key.");
            };
            let owner_id = crow.get("owner_id").and_then(|v| v.as_str()).unwrap_or("");
            let epoch = crow.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1);
            let subj = GrantSubject {
                list_id: cid,
                epoch: mrow.get("epoch").and_then(|v| v.as_i64()).unwrap_or(epoch),
                owner_id,
                recipient_id: &acc.id,
                recipient_public_key: &keys.public_key,
                role: mrow.get("role").and_then(|v| v.as_str()).unwrap_or("editor"),
                kind: GrantKind::Category,
            };
            let (ckey, _, _) = match open_list_grant(
                &keys.private_key,
                skey,
                mrow.get("wrapped_key").and_then(|v| v.as_str()).unwrap_or(""),
                mrow.get("signature").and_then(|v| v.as_str()).unwrap_or(""),
                1,
                &subj,
            ) {
                Ok(v) => v,
                Err(_) => return err_json("Could not verify category grant."),
            };
            let rev = crow.get("revision").and_then(|v| v.as_str()).unwrap_or("");
            let ct = crow.get("ciphertext").and_then(|v| v.as_str()).unwrap_or("");
            let Ok((raw, _)) = decrypt_shared_category(&ckey, cid, rev, epoch, ct, 1) else {
                return err_json("Could not decrypt shared category.");
            };
            let Ok(clean) = read_shared_category(&raw) else {
                return err_json("Invalid shared category.");
            };
            let new_cat_id = random_uuid();
            store.workspace.categories.push(Category {
                id: new_cat_id.clone(),
                name: clean
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Shared category")
                    .to_string(),
                icon: clean.get("icon").and_then(|v| v.as_str()).map(|s| s.to_string()),
                lists: Vec::new(),
                shared_category_id: Some(cid.to_string()),
                shared_category: Some(json!({
                    "owner": owner_id,
                    "signingKey": skey,
                    "epoch": epoch,
                })),
                sharing: None,
                ..Default::default()
            });
            store.workspace.selected_id = Some(new_cat_id);
            store.pending = true;
            sync_and_return_board(
                dir,
                acc,
                ws_key,
                client,
                token,
                store,
                &[("status", Value::String("added".to_string()))],
            )
        }

        _ => {
            let sid = action.get("sharedId").and_then(|v| v.as_str()).unwrap_or("");
            let unnamed = action.get("unnamed").and_then(|v| v.as_bool()).unwrap_or(false);
            if find_list_by_shared_id(&store.workspace, sid).is_some() {
                return sync_and_return_board(dir, acc, ws_key, client, token, store, &[]);
            }
            if unnamed {
                if let Err(e) = client.rpc(
                    token,
                    "noticas_respond_to_invite",
                    &json!({ "p_list_id": sid, "p_accept": true }),
                ) {
                    return err_json(&format_share_http_error(&e));
                }
                let _ = client.invoke_function(
                    token,
                    "invite-email",
                    &json!({ "listId": sid, "notice": "accepted" }),
                );
                return json!({ "ok": true, "status": "waiting" }).to_string();
            }

            // Pick target personal category
            let req_cat = action.get("categoryId").and_then(|v| v.as_str()).unwrap_or("");
            let target_ci = if !req_cat.is_empty() {
                store.workspace.categories.iter().position(|c| {
                    c.id == req_cat && !is_shared_category(c) && c.lists.len() < MAX_LISTS_PER_CATEGORY
                })
            } else {
                None
            }
            .or_else(|| {
                let sel = store.workspace.selected_id.as_deref();
                store.workspace.categories.iter().position(|c| {
                    Some(c.id.as_str()) == sel
                        && !is_shared_category(c)
                        && c.lists.len() < MAX_LISTS_PER_CATEGORY
                })
            })
            .or_else(|| {
                store
                    .workspace
                    .categories
                    .iter()
                    .position(|c| !is_shared_category(c) && c.lists.len() < MAX_LISTS_PER_CATEGORY)
            });
            let Some(ci) = target_ci else {
                return err_json("No personal category has room for another list.");
            };

            // Verify grant & decrypt from server so we pin authentic owner/signingKey/epoch
            let grant_q = format!(
                "/rest/v1/noticas_list_members?list_id=eq.{sid}&user_id=eq.{}&select=epoch,role,wrapped_key,signature",
                acc.id
            );
            let Ok(Value::Array(grows)) = client.rest_get(token, &grant_q) else {
                return err_json("Could not read list invite.");
            };
            let Some(grow) = grows.first() else {
                return err_json("This invite is no longer open.");
            };
            let lq = format!(
                "/rest/v1/noticas_shared_lists?id=eq.{sid}&select=id,owner_id,epoch,revision,ciphertext"
            );
            let Ok(Value::Array(lrows)) = client.rest_get(token, &lq) else {
                return err_json("Could not read shared list.");
            };
            let Some(lrow) = lrows.first() else {
                return err_json("Shared list is no longer available.");
            };
            let Ok(skey_val) = client.rpc(token, "noticas_list_owner_signing_key", &json!({ "p_list_id": sid })) else {
                return err_json("Could not verify list owner.");
            };
            let Some(skey) = skey_val.as_str().filter(|s| is_account_public_key(s)) else {
                return err_json("Could not verify list owner key.");
            };
            let owner_id = lrow.get("owner_id").and_then(|v| v.as_str()).unwrap_or("");
            let g_epoch = grow.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1);
            let role = grow.get("role").and_then(|v| v.as_str()).unwrap_or("editor");
            let subj = GrantSubject {
                list_id: sid,
                epoch: g_epoch,
                owner_id,
                recipient_id: &acc.id,
                recipient_public_key: &keys.public_key,
                role,
                kind: GrantKind::List,
            };
            let (lkey, _, _) = match open_list_grant(
                &keys.private_key,
                skey,
                grow.get("wrapped_key").and_then(|v| v.as_str()).unwrap_or(""),
                grow.get("signature").and_then(|v| v.as_str()).unwrap_or(""),
                g_epoch,
                &subj,
            ) {
                Ok(v) => v,
                Err(_) => return err_json("Could not verify list grant."),
            };
            let rev = lrow.get("revision").and_then(|v| v.as_str()).unwrap_or("");
            let ct = lrow.get("ciphertext").and_then(|v| v.as_str()).unwrap_or("");
            let Ok((raw, _)) = decrypt_shared_list(&lkey, sid, rev, g_epoch, ct, g_epoch) else {
                return err_json("Could not decrypt shared list.");
            };
            let Ok(content) = read_shared_list(&raw, now) else {
                return err_json("Invalid shared list.");
            };
            let from_email = client
                .rpc(token, "noticas_list_owner_email", &json!({ "p_list_id": sid }))
                .ok()
                .and_then(|v| v.as_str().map(|s| s.to_string()))
                .unwrap_or_default();

            let mut pin = json!({
                "owner": owner_id,
                "signingKey": skey,
                "epoch": g_epoch,
            });
            if !from_email.is_empty() {
                pin.as_object_mut()
                    .unwrap()
                    .insert("email".to_string(), Value::String(from_email));
            }
            if role == "viewer" {
                pin.as_object_mut()
                    .unwrap()
                    .insert("viewer".to_string(), Value::Bool(true));
            }

            if let Err(e) = client.rpc(
                token,
                "noticas_respond_to_invite",
                &json!({ "p_list_id": sid, "p_accept": true }),
            ) {
                return err_json(&format_share_http_error(&e));
            }

            let new_list_id = random_uuid();
            store.workspace.categories[ci].lists.push(List {
                id: new_list_id.clone(),
                name: content
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Shared list")
                    .to_string(),
                kind: content.get("kind").and_then(|v| v.as_str()).map(|s| s.to_string()),
                sort_order: None,
                tasks: Vec::new(),
                shared_id: Some(sid.to_string()),
                shared: Some(pin),
                reminders: None,
                sharing: None,
                unavailable: None,
                ..Default::default()
            });
            store.pending = true;
            sync_and_return_board(
                dir,
                acc,
                ws_key,
                client,
                token,
                store,
                &[("listId", Value::String(new_list_id))],
            )
        }
    }
}
