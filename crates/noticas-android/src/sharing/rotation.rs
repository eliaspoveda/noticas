use super::actions::execute_share_action;
use super::invites::{invite_to_category_helper, invite_to_list_helper};
use super::{
    find_cat_by_shared_id, find_cat_by_shared_id_mut, find_list_by_shared_id,
    find_list_by_shared_id_mut, format_share_http_error, open_account_key_bundle,
    open_my_list_grant, push_notice, timestamp_ms, AccountKeyBundle, LAST_ROTATION,
    MAX_CAS_RETRIES, ROTATE_AGAIN_MS,
};
use crate::http::SupabaseClient;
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
use noticas_remote::{check_cas_rpc, is_retryable_rotation_error, CasSaveResult};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use zeroize::Zeroizing;

// How often an owner's device looks at invites still waiting for an account (shared-lists.js ASK_AGAIN), and
// checks its record of a list's people against the server (RECORD_AGAIN).
const ASK_AGAIN_MS: i64 = 60_000;
const RECORD_AGAIN_MS: i64 = 5 * 60_000;

/// Whether a change of key for `id` may be tried now, noting the try.
pub(super) fn rotation_may_run(id: &str, now: i64) -> bool {
    may_run(id, ROTATE_AGAIN_MS, now)
}

/// Whether the background job `key` may run now, at most once every `every` ms, noting the run.
pub(super) fn may_run(key: &str, every: i64, now: i64) -> bool {
    let Ok(mut guard) = LAST_ROTATION.lock() else {
        return true;
    };
    let map = guard.get_or_insert_with(HashMap::new);
    if map.get(key).is_some_and(|t| now - t < every) {
        return false;
    }
    map.insert(key.to_string(), now);
    true
}

/// The people the owner's record marks as being removed (`removing`), whom a change of key leaves out.
pub(super) fn removing_ids(pin: &Value) -> Vec<String> {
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
                m.get("pending").is_some_and(|v| !v.is_null())
                    && m.get("removing").is_none_or(|v| v.is_null())
            })
        });
        let ask = waiting && may_run(&format!("ask:{sid}"), ASK_AGAIN_MS, now);
        let record = may_run(&format!("record:{sid}"), RECORD_AGAIN_MS, now);
        if ask || record {
            let before =
                find_list_by_shared_id(&store.workspace, &sid).and_then(|l| l.shared.clone());
            let _ = settle_owned_list(acc, &keys, client, token, store, &sid, &pin, now, ask);
            let after =
                find_list_by_shared_id(&store.workspace, &sid).and_then(|l| l.shared.clone());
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
        .filter(|l| {
            l.shared
                .as_ref()
                .and_then(|p| p.get("owner"))
                .and_then(|v| v.as_str())
                == Some(acc.id.as_str())
        })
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
                    .and_then(|l| l.shared.as_ref())
                    .and_then(|p| p.get("members"))
                    .and_then(|v| v.as_array())
                    .and_then(|ms| {
                        ms.iter()
                            .find(|m| m.get("id").and_then(|v| v.as_str()) == Some(to))
                    })
                    .and_then(|m| m.get("email").and_then(|v| v.as_str()))
                    .filter(|e| !e.is_empty())
                    .unwrap_or("The person you asked")
                    .to_string();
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
            let Ok(Value::Array(rows)) = rows else {
                continue;
            };
            if rows
                .iter()
                .any(|r| r.get("user_id").and_then(|v| v.as_str()) != Some(acc.id.as_str()))
            {
                continue;
            }
            let res = execute_share_action(
                dir,
                acc,
                ws_key,
                client,
                token,
                store,
                &json!({ "type": "unshare_category", "sharedCategoryId": sc_id }),
            );
            dirty |= serde_json::from_str::<Value>(&res)
                .ok()
                .and_then(|v| v.get("ok")?.as_bool())
                == Some(true);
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
                let _ = invite_to_category_helper(acc, &keys, client, token, store, &sc_id, &em, now);
            }
            let after = find_cat_by_shared_id(&store.workspace, &sc_id)
                .and_then(|c| c.shared_category.clone());
            dirty |= before != after;
        }
    }
    for sid in take_back {
        // Only when the server, too, shows nobody but the owner on it.
        let rows = client.rest_get(
            token,
            &format!("/rest/v1/noticas_list_members?list_id=eq.{sid}&select=user_id"),
        );
        let Ok(Value::Array(rows)) = rows else {
            continue;
        };
        if rows
            .iter()
            .any(|r| r.get("user_id").and_then(|v| v.as_str()) != Some(acc.id.as_str()))
        {
            continue;
        }
        let res = execute_share_action(
            dir,
            acc,
            ws_key,
            client,
            token,
            store,
            &json!({ "type": "unshare_list", "sharedId": sid }),
        );
        dirty |= serde_json::from_str::<Value>(&res)
            .ok()
            .and_then(|v| v.get("ok")?.as_bool())
            == Some(true);
    }
    dirty
}

/// The owner's upkeep of a list it shares (shared-lists.js considerInvites and considerRecord): an invite to an
/// address that has since got an account is turned into a grant (`settle_invites`), and someone the owner's signature
/// gave the key to whom the record lost is put back (always). Returns the list's member rows as the server has them.
#[allow(clippy::too_many_arguments)]
pub(super) fn settle_owned_list(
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
    let record_snapshot = if !settle_invites {
        Vec::new()
    } else {
        pin.get("members")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default()
    };
    for m in &record_snapshot {
        if m.get("pending").is_some_and(|v| !v.is_null()) {
            let em = m.get("email").and_then(|v| v.as_str()).unwrap_or("");
            let rl = m.get("role").and_then(|v| v.as_str()).unwrap_or("editor");
            if !em.is_empty() {
                let _ = invite_to_list_helper(acc, keys, client, token, store, sid, em, rl, now);
            }
        }
    }
    // Recover any provenPeople missing from local record
    let cur_epoch = pin.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1);
    let mrows = match client.rest_get(
        token,
        &format!(
            "/rest/v1/noticas_list_members?list_id=eq.{sid}&select=user_id,epoch,role,wrapped_key,signature,accepted_at"
        ),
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

#[allow(clippy::too_many_arguments)]
pub(super) fn rotate_shared_list_key(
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
        let rev = lrow
            .get("revision")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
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
                .filter_map(|r| {
                    r.get("user_id")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string())
                })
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
        let in_record: HashSet<&str> = record
            .iter()
            .filter_map(|m| m.get("id").and_then(|v| v.as_str()))
            .collect();
        if on_server
            .iter()
            .any(|id| id != &acc.id && !in_record.contains(id.as_str()))
        {
            return Err(
                "The list's record of its people is behind; the change of key waits for it."
                    .to_string(),
            );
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
                if let Some(prev_content) = store
                    .shared_lists
                    .get(sid)
                    .and_then(|v| v.get("content"))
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

#[allow(clippy::too_many_arguments)]
pub(super) fn rotate_shared_category_key(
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
    let mut rotated: Option<(
        i64,
        HashMap<String, (Option<Zeroizing<[u8; 32]>>, Zeroizing<[u8; 32]>)>,
    )> = None;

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
        let rev = crow
            .get("revision")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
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
            my_mrow
                .get("wrapped_key")
                .and_then(|v| v.as_str())
                .unwrap_or(""),
            my_mrow
                .get("signature")
                .and_then(|v| v.as_str())
                .unwrap_or(""),
            floor,
            &GrantSubject {
                list_id: sc_id,
                epoch: my_mrow
                    .get("epoch")
                    .and_then(|v| v.as_i64())
                    .unwrap_or(cur_epoch),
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
            .filter_map(|r| {
                r.get("user_id")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string())
            })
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
        let Ok(Value::Array(lrows)) = client.rest_get(token, &lq) else {
            continue;
        };
        let Some(mut lr) = lrows.into_iter().next() else {
            continue;
        };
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
            let Ok(clean_l) = read_shared_list(&raw_l, now) else {
                break;
            };
            let nlrev = random_uuid();
            let Ok(nlct) =
                encrypt_shared_list(&new_k, &lid, &nlrev, lgen.max(dgen) + 1, next_epoch, &clean_l)
            else {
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
