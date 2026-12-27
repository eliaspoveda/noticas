use super::actions::{handle_unshare_or_delete_category, handle_unshare_or_delete_list};
use super::hydrate_lists::cached_list_content;
use super::invites::{invite_to_category_helper, invite_to_list_helper};
use super::{
    may_run, open_account_key_bundle, push_notice, try_open_my_list_grant, RemoteCtx, ShareSession,
    ROTATE_AGAIN_MS,
};
use crate::{AccountState, LocalStore};
use noticas_core::crypto::{is_account_public_key, normalize_account_email};
use noticas_core::model::in_shared_category;
use noticas_core::seeded::random_uuid;
use noticas_core::shared_crypto::{
    decrypt_shared_category, decrypt_shared_list, encrypt_shared_category, encrypt_shared_list,
    export_list_key, import_list_key, make_list_grant, new_list_key, open_list_grant,
    verify_list_grant, GrantKind, GrantSubject,
};
use noticas_core::shared_list::{read_shared_category, read_shared_list};
use noticas_remote::shared_board::{
    cat_pin, find_cat_by_shared_id, find_cat_by_shared_id_mut, find_list_by_shared_id,
    find_list_by_shared_id_mut, list_pin,
};
use noticas_remote::{
    check_cas_rpc, is_retryable_rotation_error, timestamp_ms, CasSaveResult, CategoryMemberRow,
    ListMemberRow, RemoteError, SharedCategoryRow, SharedListRow, SharedPin, SupabaseClient,
    MAX_CAS_RETRIES,
};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use zeroize::Zeroizing;

const ASK_AGAIN_MS: i64 = 60_000;
const RECORD_AGAIN_MS: i64 = 5 * 60_000;

type RotatedListKeyMap = HashMap<String, (Option<Zeroizing<[u8; 32]>>, Zeroizing<[u8; 32]>)>;

pub(super) fn removing_ids(pin: &SharedPin) -> Vec<String> {
    pin.members
        .as_deref()
        .unwrap_or(&[])
        .iter()
        .filter(|m| m.get("removing").is_some_and(|v| !v.is_null()))
        .filter_map(|m| m.get("id").and_then(|v| v.as_str()).map(str::to_string))
        .collect()
}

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
    let session = ShareSession {
        dir,
        acc,
        ws_key,
        client,
        token,
    };
    let remote = RemoteCtx {
        acc,
        keys: &keys,
        client,
        token,
        now,
    };
    let acc_id = &acc.id;

    let owned: Vec<(String, SharedPin)> = store
        .workspace
        .categories
        .iter()
        .flat_map(|c| c.lists.iter())
        .filter(|l| !in_shared_category(l))
        .filter_map(|l| Some((l.shared_id.clone()?, list_pin(l)?)))
        .filter(|(_, pin)| pin.owner == *acc_id)
        .collect();
    let mut dirty = false;
    let mut take_back = Vec::new();
    for (sid, pin) in owned {
        let members = pin.members.as_deref();
        let left_alone = pin.epoch > 1;
        if left_alone && members.is_some_and(|m| m.is_empty()) {
            if may_run(&format!("back:{sid}"), ROTATE_AGAIN_MS, now) {
                take_back.push(sid);
            }
            continue;
        }
        let waiting = members.is_some_and(|ms| {
            ms.iter().any(|m| {
                m.get("pending").is_some_and(|v| !v.is_null())
                    && m.get("removing").is_none_or(|v| v.is_null())
            })
        });
        let ask = waiting && may_run(&format!("ask:{sid}"), ASK_AGAIN_MS, now);
        let record = may_run(&format!("record:{sid}"), RECORD_AGAIN_MS, now);
        if ask || record {
            let before =
                find_list_by_shared_id(&store.workspace, &sid).and_then(|l| l.shared.clone());
            let _ = settle_owned_list(&remote, store, &sid, &pin, ask);
            let after =
                find_list_by_shared_id(&store.workspace, &sid).and_then(|l| l.shared.clone());
            dirty |= before != after;
        }
    }

    let owned_sids: HashSet<String> = store
        .workspace
        .categories
        .iter()
        .flat_map(|c| c.lists.iter())
        .filter(|l| list_pin(l).is_some_and(|p| p.owner == *acc_id))
        .filter_map(|l| l.shared_id.clone())
        .collect();
    if !owned_sids.is_empty() && may_run("handovers", ASK_AGAIN_MS, now) {
        let q = format!(
            "/rest/v1/noticas_list_handover_requests?from_owner=eq.{acc_id}&select=list_id,to_user,expires_at,declined_at"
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
                    .and_then(timestamp_ms)
                    .unwrap_or(i64::MAX);
                if !declined && expires > now {
                    continue;
                }
                let ended = client.rpc(
                    token,
                    "noticas_withdraw_list_handover",
                    &json!({ "p_list_id": sid, "p_ended": true }),
                );
                if ended.ok().and_then(|v| v.as_bool()) != Some(true) {
                    continue;
                }
                let to = row.get("to_user").and_then(|v| v.as_str()).unwrap_or("");
                let list = find_list_by_shared_id(&store.workspace, sid);
                let name = list.map(|l| l.name.clone()).unwrap_or_default();
                let who = list
                    .and_then(list_pin)
                    .and_then(|p| p.members)
                    .and_then(|ms| {
                        ms.into_iter()
                            .find(|m| m.get("id").and_then(|v| v.as_str()) == Some(to))
                    })
                    .and_then(|m| {
                        m.get("email")
                            .and_then(|v| v.as_str())
                            .filter(|e| !e.is_empty())
                            .map(str::to_string)
                    })
                    .unwrap_or_else(|| "The person you asked".to_string());
                let message = if declined {
                    format!("{who} said no to taking over “{name}”. It is still yours.")
                } else {
                    format!(
                        "{who} didn’t answer in time about taking over “{name}”. It is still yours."
                    )
                };
                push_notice(json!({ "message": message }));
            }
        }
    }

    let owned_cats: Vec<(String, SharedPin)> = store
        .workspace
        .categories
        .iter()
        .filter_map(|c| Some((c.shared_category_id.clone()?, cat_pin(c)?)))
        .filter(|(_, pin)| pin.owner == *acc_id)
        .collect();
    for (sc_id, pin) in owned_cats {
        let members = pin.members;
        let left_alone = pin.epoch > 1;
        if left_alone && members.as_ref().is_some_and(|m| m.is_empty()) {
            if !may_run(&format!("back:{sc_id}"), ROTATE_AGAIN_MS, now) {
                continue;
            }
            let Some(rows) = client
                .rest_get(
                    token,
                    &format!(
                        "/rest/v1/noticas_category_members?category_id=eq.{sc_id}&select=user_id"
                    ),
                )
                .ok()
                .and_then(CategoryMemberRow::vec_from_value)
            else {
                continue;
            };
            if rows
                .iter()
                .any(|r| r.user_id.as_deref() != Some(acc_id.as_str()))
            {
                continue;
            }
            if let Ok(res) = handle_unshare_or_delete_category(&session, store, &sc_id, false, now)
            {
                dirty |= res.get("ok").and_then(|v| v.as_bool()) == Some(true);
            }
            continue;
        }
        let waiting: Vec<String> = members
            .unwrap_or_default()
            .iter()
            .filter(|m| {
                m.get("pending").is_some_and(|v| !v.is_null())
                    && m.get("removing").is_none_or(|v| v.is_null())
            })
            .filter_map(|m| m.get("email").and_then(|v| v.as_str()).map(str::to_string))
            .collect();
        if !waiting.is_empty() && may_run(&format!("ask:{sc_id}"), ASK_AGAIN_MS, now) {
            let before = find_cat_by_shared_id(&store.workspace, &sc_id)
                .and_then(|c| c.shared_category.clone());
            for em in waiting {
                let _ = invite_to_category_helper(&remote, store, &sc_id, &em);
            }
            let after = find_cat_by_shared_id(&store.workspace, &sc_id)
                .and_then(|c| c.shared_category.clone());
            dirty |= before != after;
        }
    }

    for sid in take_back {
        let Some(rows) = client
            .rest_get(
                token,
                &format!("/rest/v1/noticas_list_members?list_id=eq.{sid}&select=user_id"),
            )
            .ok()
            .and_then(ListMemberRow::vec_from_value)
        else {
            continue;
        };
        if rows
            .iter()
            .any(|r| r.user_id.as_deref() != Some(acc_id.as_str()))
        {
            continue;
        }
        if let Ok(res) = handle_unshare_or_delete_list(&session, store, &sid, false, now) {
            dirty |= res.get("ok").and_then(|v| v.as_bool()) == Some(true);
        }
    }
    dirty
}

pub(super) fn settle_owned_list(
    ctx: &RemoteCtx<'_>,
    store: &mut LocalStore,
    sid: &str,
    pin: &SharedPin,
    settle_invites: bool,
) -> Result<Vec<ListMemberRow>, RemoteError> {
    let acc_id = &ctx.acc.id;
    let keys = ctx.keys;
    let client = ctx.client;
    let token = ctx.token;
    let record_snapshot = if !settle_invites {
        Vec::new()
    } else {
        pin.members.clone().unwrap_or_default()
    };
    for m in &record_snapshot {
        if m.get("pending").is_some_and(|v| !v.is_null()) {
            let em = m.get("email").and_then(|v| v.as_str()).unwrap_or("");
            let rl = m.get("role").and_then(|v| v.as_str()).unwrap_or("editor");
            if !em.is_empty() {
                let _ = invite_to_list_helper(ctx, store, sid, em, rl);
            }
        }
    }
    let cur_epoch = pin.epoch;
    let mrows = match client.get_list_members(token, Some(sid), None) {
        Ok(rows) => rows,
        Err(e) => {
            let re = RemoteError::from_http(&e);
            if re.is_unauthorized() {
                return Err(re);
            }
            Vec::new()
        }
    };
    let current_record = find_list_by_shared_id(&store.workspace, sid)
        .and_then(list_pin)
        .and_then(|p| p.members)
        .unwrap_or_default();
    let known_ids: HashSet<String> = current_record
        .iter()
        .filter(|m| m.get("pending").is_none_or(|v| v.is_null()))
        .filter_map(|m| m.get("id").and_then(|v| v.as_str()).map(|s| s.to_string()))
        .collect();
    let missing_rows: Vec<&ListMemberRow> = mrows
        .iter()
        .filter(|r| {
            let uid = r.user_id.as_deref().unwrap_or("");
            uid != acc_id && r.epoch == Some(cur_epoch) && !known_ids.contains(uid)
        })
        .collect();
    if !missing_rows.is_empty() {
        if let Ok(Value::Array(pkeys)) =
            client.rpc(token, "noticas_list_people_keys", &json!({ "p_list_id": sid }))
        {
            let mut recovered = Vec::new();
            for r in missing_rows {
                let uid = r.user_id.as_deref().unwrap_or("");
                let role = r.role.as_deref().unwrap_or("editor");
                let wk = r.wrapped_key.as_deref().unwrap_or("");
                let sig = r.signature.as_deref().unwrap_or("");
                if let Some(pk_row) = pkeys
                    .iter()
                    .find(|p| p.get("user_id").and_then(|v| v.as_str()) == Some(uid))
                {
                    let pk = pk_row
                        .get("public_key")
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    let em = pk_row
                        .get("email")
                        .and_then(|v| v.as_str())
                        .map(normalize_account_email)
                        .unwrap_or_default();
                    if is_account_public_key(pk) && !em.is_empty() {
                        let subj = GrantSubject {
                            list_id: sid,
                            epoch: cur_epoch,
                            owner_id: acc_id,
                            recipient_id: uid,
                            recipient_public_key: pk,
                            role,
                            kind: GrantKind::List,
                        };
                        if verify_list_grant(&keys.signing_public_key, wk, sig, cur_epoch, &subj)
                            .is_ok()
                        {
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
                    if let Some(mut cur_pin) = list_pin(lm) {
                        cur_pin
                            .members
                            .get_or_insert_with(Vec::new)
                            .extend(recovered);
                        lm.shared = Some(cur_pin.to_value());
                        store.pending = true;
                    }
                }
            }
        }
    }
    Ok(mrows)
}

pub(super) fn rotate_shared_list_key(
    ctx: &RemoteCtx<'_>,
    store: &mut LocalStore,
    sid: &str,
    removed_ids: &[String],
) -> Result<i64, RemoteError> {
    let acc_id = &ctx.acc.id;
    let keys = ctx.keys;
    let client = ctx.client;
    let token = ctx.token;
    let now = ctx.now;
    let list = find_list_by_shared_id(&store.workspace, sid)
        .ok_or_else(|| RemoteError::protocol_msg("Shared list not found."))?;
    let pin = list_pin(list).ok_or_else(|| RemoteError::protocol_msg("Missing shared metadata."))?;
    if pin.owner != *acc_id {
        return Err(RemoteError::protocol_msg(
            "Only the owner can rotate this list's key.",
        ));
    }
    let list_q = format!(
        "/rest/v1/noticas_shared_lists?id=eq.{sid}&select=id,owner_id,epoch,revision,generation,ciphertext"
    );
    let m_q = format!("/rest/v1/noticas_list_members?list_id=eq.{sid}&select=user_id");
    let mut cached_row: Option<SharedListRow> = None;

    for attempt in 0..MAX_CAS_RETRIES {
        let lrow = if let Some(r) = cached_row
            .take()
            .filter(|r| r.ciphertext.is_some() && r.revision.is_some())
        {
            r
        } else {
            let raw = client
                .rest_get(token, &list_q)
                .map_err(|e| RemoteError::from_http(&e))?;
            let lrows = SharedListRow::vec_from_value(raw)
                .ok_or_else(|| RemoteError::protocol_msg("Could not read shared list."))?;
            lrows
                .into_iter()
                .next()
                .ok_or_else(|| RemoteError::protocol_msg("Shared list not found on server."))?
        };
        let cur_epoch = lrow.epoch.unwrap_or(1);
        let rev = lrow.revision.clone().unwrap_or_default();
        let gen = lrow.generation.unwrap_or(1);
        let ct = lrow.ciphertext.as_deref().unwrap_or("");
        let floor = pin.epoch;

        let (cur_key, _, _) = try_open_my_list_grant(ctx, sid, &pin, cur_epoch)?
            .ok_or_else(|| RemoteError::protocol_msg("Could not open current list key."))?;
        let (raw, dec_gen) = decrypt_shared_list(&cur_key, sid, &rev, cur_epoch, ct, floor)
            .map_err(RemoteError::from)?;
        let content = read_shared_list(&raw, now).map_err(RemoteError::from)?;

        let on_server: HashSet<String> = match client.rest_get(token, &m_q) {
            Ok(raw) => ListMemberRow::vec_from_value(raw)
                .ok_or_else(|| RemoteError::protocol_msg("Could not read the list's people."))?
                .into_iter()
                .filter_map(|r| r.user_id)
                .collect(),
            Err(e) => return Err(RemoteError::from_http(&e)),
        };

        let removed_set: HashSet<&str> = removed_ids.iter().map(|s| s.as_str()).collect();
        let record = pin.members.clone().unwrap_or_default();
        let in_record: HashSet<&str> = record
            .iter()
            .filter_map(|m| m.get("id").and_then(|v| v.as_str()))
            .collect();
        if on_server
            .iter()
            .any(|id| id != acc_id && !in_record.contains(id.as_str()))
        {
            return Err(RemoteError::protocol_msg(
                "The list's record of its people is behind; the change of key waits for it.",
            ));
        }

        let next_epoch = cur_epoch + 1;
        let (next_key, _) = new_list_key(next_epoch).map_err(RemoteError::from)?;
        let mut grants: Vec<Value> = Vec::new();
        let owner_grant = make_list_grant(
            &next_key,
            &keys.signing_key,
            &GrantSubject {
                list_id: sid,
                epoch: next_epoch,
                owner_id: acc_id,
                recipient_id: acc_id,
                recipient_public_key: &keys.public_key,
                role: "owner",
                kind: GrantKind::List,
            },
        )
        .map_err(RemoteError::from)?;
        grants.push(json!({
            "user_id": acc_id,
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
                    owner_id: acc_id,
                    recipient_id: mid,
                    recipient_public_key: mpub,
                    role: mrole,
                    kind: GrantKind::List,
                },
            )
            .map_err(RemoteError::from)?;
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
            .map_err(RemoteError::from)?;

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
                    if let Some(mut cur_pin) = list_pin(list_mut) {
                        cur_pin.epoch = next_epoch;
                        if let Some(ref mut arr) = cur_pin.members {
                            arr.retain(|m| {
                                let mid = m.get("id").and_then(|v| v.as_str()).unwrap_or("");
                                let pending = m.get("pending").is_some_and(|v| !v.is_null());
                                !removed_set.contains(mid) && (pending || on_server.contains(mid))
                            });
                        }
                        list_mut.shared = Some(cur_pin.to_value());
                    }
                }
                if let Some(prev_content) = store
                    .shared_lists
                    .get(sid)
                    .and_then(cached_list_content)
                    .cloned()
                {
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
                    return Err(RemoteError::Conflict(
                        "Key rotation conflicted with another change; try again.".to_string(),
                    ));
                }
                cached_row = SharedListRow::from_value(&saved);
            }
            Err(e) => {
                if attempt + 1 < MAX_CAS_RETRIES && is_retryable_rotation_error(&e) {
                    cached_row = None;
                } else {
                    return Err(RemoteError::from_http(&e));
                }
            }
        }
    }
    Err(RemoteError::Conflict(
        "Key rotation conflicted with another change; try again.".to_string(),
    ))
}

pub(super) fn rotate_shared_category_key(
    ctx: &RemoteCtx<'_>,
    store: &mut LocalStore,
    sc_id: &str,
    removed_ids: &[String],
) -> Result<i64, RemoteError> {
    let acc_id = &ctx.acc.id;
    let keys = ctx.keys;
    let client = ctx.client;
    let token = ctx.token;
    let now = ctx.now;
    let cat = find_cat_by_shared_id(&store.workspace, sc_id)
        .ok_or_else(|| RemoteError::protocol_msg("Shared category not found."))?;
    let pin = cat_pin(cat)
        .ok_or_else(|| RemoteError::protocol_msg("Missing shared category metadata."))?;
    if pin.owner != *acc_id {
        return Err(RemoteError::protocol_msg(
            "Only the owner can remove members from this category.",
        ));
    }

    let crow_q = format!(
        "/rest/v1/noticas_shared_categories?id=eq.{sc_id}&select=id,owner_id,epoch,revision,generation,ciphertext"
    );
    let mrow_q = format!(
        "/rest/v1/noticas_category_members?category_id=eq.{sc_id}&select=user_id,epoch,role,wrapped_key,signature"
    );
    let removed_set: HashSet<&str> = removed_ids.iter().map(|s| s.as_str()).collect();
    let mut cached_row: Option<SharedCategoryRow> = None;
    let mut rotated: Option<(i64, RotatedListKeyMap)> = None;

    for attempt in 0..MAX_CAS_RETRIES {
        let crow = if let Some(r) = cached_row
            .take()
            .filter(|r| r.ciphertext.is_some() && r.revision.is_some())
        {
            r
        } else {
            let raw = client
                .rest_get(token, &crow_q)
                .map_err(|e| RemoteError::from_http(&e))?;
            let crows = SharedCategoryRow::vec_from_value(raw)
                .ok_or_else(|| RemoteError::protocol_msg("Could not read shared category."))?;
            crows
                .into_iter()
                .next()
                .ok_or_else(|| RemoteError::protocol_msg("Shared category not found on server."))?
        };
        let cur_epoch = crow.epoch.unwrap_or(1);
        let rev = crow.revision.clone().unwrap_or_default();
        let gen = crow.generation.unwrap_or(1);
        let ct = crow.ciphertext.as_deref().unwrap_or("");
        let floor = pin.epoch;

        let raw_mrows = client
            .rest_get(token, &mrow_q)
            .map_err(|e| RemoteError::from_http(&e))?;
        let all_mrows = CategoryMemberRow::vec_from_value(raw_mrows)
            .ok_or_else(|| RemoteError::protocol_msg("Could not read category members."))?;
        let my_mrow = all_mrows
            .iter()
            .find(|r| r.user_id.as_deref() == Some(acc_id.as_str()))
            .ok_or_else(|| RemoteError::protocol_msg("Missing owner grant for category."))?;
        let (cur_ckey, _, _) = open_list_grant(
            &keys.private_key,
            &keys.signing_public_key,
            my_mrow.wrapped_key.as_deref().unwrap_or(""),
            my_mrow.signature.as_deref().unwrap_or(""),
            floor,
            &GrantSubject {
                list_id: sc_id,
                epoch: my_mrow.epoch.unwrap_or(cur_epoch),
                owner_id: acc_id,
                recipient_id: acc_id,
                recipient_public_key: &keys.public_key,
                role: "owner",
                kind: GrantKind::Category,
            },
        )
        .map_err(RemoteError::from)?;
        let (raw, dec_gen) = decrypt_shared_category(&cur_ckey, sc_id, &rev, cur_epoch, ct, floor)
            .map_err(RemoteError::from)?;
        let mut content = read_shared_category(&raw).map_err(RemoteError::from)?;

        let on_server: HashSet<String> =
            all_mrows.iter().filter_map(|r| r.user_id.clone()).collect();
        let record = pin.members.clone().unwrap_or_default();
        let known_ids: HashSet<String> = record
            .iter()
            .filter_map(|m| m.get("id").and_then(|v| v.as_str()).map(str::to_string))
            .collect();
        let unknown_on_server = on_server.iter().any(|uid| {
            uid != acc_id && !known_ids.contains(uid) && !removed_set.contains(uid.as_str())
        });
        if unknown_on_server {
            return Err(RemoteError::protocol_msg(
                "Sync before changing category members: another device added someone.",
            ));
        }

        let next_epoch = cur_epoch + 1;
        let (next_ckey, _) = new_list_key(next_epoch).map_err(RemoteError::from)?;
        let mut grants: Vec<Value> = Vec::new();
        let owner_grant = make_list_grant(
            &next_ckey,
            &keys.signing_key,
            &GrantSubject {
                list_id: sc_id,
                epoch: next_epoch,
                owner_id: acc_id,
                recipient_id: acc_id,
                recipient_public_key: &keys.public_key,
                role: "owner",
                kind: GrantKind::Category,
            },
        )
        .map_err(RemoteError::from)?;
        grants.push(json!({
            "user_id": acc_id,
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
                    owner_id: acc_id,
                    recipient_id: mid,
                    recipient_public_key: mpub,
                    role: "editor",
                    kind: GrantKind::Category,
                },
            )
            .map_err(RemoteError::from)?;
            grants.push(json!({
                "user_id": mid,
                "role": "editor",
                "wrapped_key": mg.wrapped_key,
                "signature": mg.signature,
            }));
        }

        let mut new_list_keys: RotatedListKeyMap = HashMap::new();
        let cur_epoch_key = cur_epoch.to_string();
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
                        .and_then(|v| v.get(cur_epoch_key.as_str()))
                        .and_then(|v| v.as_str())
                        .and_then(import_list_key);
                    let (fresh_k, _) = new_list_key(next_epoch).map_err(RemoteError::from)?;
                    let fresh_str = export_list_key(&fresh_k);
                    let mut next_km = Map::new();
                    next_km.insert(next_epoch.to_string(), Value::String(fresh_str));
                    if let Some(prev_keys) = entry.get("keys").and_then(|v| v.as_object()) {
                        let mut prev_epochs: Vec<(i64, String, String)> = prev_keys
                            .iter()
                            .filter_map(|(k, v)| {
                                let ep = k.parse::<i64>().ok()?;
                                let val = v.as_str()?.to_string();
                                Some((ep, k.clone(), val))
                            })
                            .collect();
                        prev_epochs.sort_by_key(|a| std::cmp::Reverse(a.0));
                        for (_, k, val) in prev_epochs.into_iter().take(2) {
                            next_km.entry(k).or_insert(Value::String(val));
                        }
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
            .map_err(RemoteError::from)?;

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
                    return Err(RemoteError::Conflict(
                        "Key rotation conflicted with another change; try again.".to_string(),
                    ));
                }
                cached_row = SharedCategoryRow::from_value(&saved);
            }
            Err(e) => {
                if attempt + 1 < MAX_CAS_RETRIES && is_retryable_rotation_error(&e) {
                    cached_row = None;
                } else {
                    return Err(RemoteError::from_http(&e));
                }
            }
        }
    }

    let Some((next_epoch, new_list_keys)) = rotated else {
        return Err(RemoteError::Conflict(
            "Key rotation conflicted with another change; try again.".to_string(),
        ));
    };
    let cur_epoch = next_epoch - 1;

    for (lid, (old_k_opt, new_k)) in new_list_keys {
        let Some(old_k) = old_k_opt else { continue };
        let lq = format!(
            "/rest/v1/noticas_shared_lists?id=eq.{lid}&select=revision,epoch,generation,ciphertext"
        );
        let Some(lrows) = client
            .rest_get(token, &lq)
            .ok()
            .and_then(SharedListRow::vec_from_value)
        else {
            continue;
        };
        let Some(mut lr) = lrows.into_iter().next() else {
            continue;
        };
        for _ in 0..3 {
            let lrev = lr.revision.as_deref().unwrap_or("");
            let lep = lr.epoch.unwrap_or(cur_epoch);
            let lgen = lr.generation.unwrap_or(1);
            let lct = lr.ciphertext.as_deref().unwrap_or("");
            if lep >= next_epoch {
                break;
            }
            let Ok((raw_l, dgen)) = decrypt_shared_list(&old_k, &lid, lrev, lep, lct, cur_epoch)
            else {
                break;
            };
            let Ok(clean_l) = read_shared_list(&raw_l, now) else {
                break;
            };
            let nlrev = random_uuid();
            let Ok(nlct) = encrypt_shared_list(
                &new_k,
                &lid,
                &nlrev,
                lgen.max(dgen) + 1,
                next_epoch,
                &clean_l,
            ) else {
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
                Ok(CasSaveResult::Conflict(saved)) => {
                    let Some(parsed) = SharedListRow::from_value(&saved) else {
                        break;
                    };
                    lr = parsed;
                }
                _ => break,
            }
        }
    }

    if let Some(cat_mut) = find_cat_by_shared_id_mut(&mut store.workspace, sc_id) {
        if let Some(mut cur_pin) = cat_pin(cat_mut) {
            cur_pin.epoch = next_epoch;
            if let Some(ref mut arr) = cur_pin.members {
                arr.retain(|m| {
                    let mid = m.get("id").and_then(|v| v.as_str()).unwrap_or("");
                    !removed_set.contains(mid)
                });
            }
            cat_mut.shared_category = Some(cur_pin.to_value());
        }
    }
    store.pending = true;
    Ok(next_epoch)
}
