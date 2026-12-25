use super::hydrate::hydrate_and_sync_shared;
use super::rotation::{may_run, removing_ids, rotate_shared_list_key};
use super::{
    capture_local_shared_snapshot, find_list_by_shared_id, find_list_by_shared_id_mut,
    format_share_http_error, list_pin, open_account_key_bundle, open_my_list_grant, push_notice,
    timestamp_ms, RemoteCtx, ShareCtx, ShareSession,
};
use crate::{err_json, LocalStore};
use noticas_core::crypto::is_account_public_key;
use noticas_core::model::in_shared_category;
use noticas_core::shared_crypto::{
    accept_list_handover, make_list_handover, open_list_handover, HandoverMember, HandoverPayload,
};
use noticas_remote::{HandedOverPin, HttpError, SharedPin, SupabaseClient};
use serde_json::{json, Value};
use std::collections::HashSet;

// How often open requests to take over a list are looked at again (shared-lists.js RENEW_AGAIN).
const RENEW_AGAIN_MS: i64 = 60_000;

pub(super) fn follow_handovers(
    client: &SupabaseClient,
    token: &str,
    sid: &str,
    pin: &SharedPin,
    target_owner: &str,
) -> Option<(SharedPin, Vec<HandoverMember>)> {
    if !noticas_core::crypto::is_uuid_lower(sid) {
        return None;
    }
    let q = format!(
        "/rest/v1/noticas_list_handovers?list_id=eq.{sid}&select=epoch,from_owner,to_owner,payload,signature,to_signature,challenge"
    );
    let Value::Array(rows) = client.rest_get(token, &q).ok()? else {
        return None;
    };
    if pin.owner.is_empty() || pin.signing_key.is_empty() {
        return None;
    }
    let mut cur_owner = pin.owner.clone();
    let mut cur_skey = pin.signing_key.clone();
    let mut cur_epoch = pin.epoch;
    let mut after = cur_epoch - 1;
    let mut last_handed: Option<HandedOverPin> = None;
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
        let to_signature = next.get("to_signature").and_then(|v| v.as_str());
        let challenge = next.get("challenge").and_then(|v| v.as_str());
        let next_epoch = next.get("epoch").and_then(|v| v.as_i64())?;
        let next_to = next.get("to_owner").and_then(|v| v.as_str())?;
        let handover = open_list_handover(
            payload,
            signature,
            to_signature,
            challenge,
            sid,
            &cur_owner,
            &cur_skey,
        )
        .ok()?;
        if handover.epoch != next_epoch || handover.to != next_to {
            return None;
        }
        last_handed = Some(HandedOverPin {
            owner: cur_owner.clone(),
            signing_key: cur_skey.clone(),
            epoch: handover.epoch,
        });
        after = handover.epoch;
        cur_owner = handover.to;
        cur_skey = handover.signing_key;
        cur_epoch = cur_epoch.max(handover.epoch);
        members = handover.members;
    }

    let mut new_pin = pin.clone();
    new_pin.owner = cur_owner;
    new_pin.signing_key = cur_skey;
    new_pin.epoch = cur_epoch;
    if let Some(h) = last_handed {
        new_pin.handed_over = Some(h);
    }
    Some((new_pin, members))
}

fn record_members(pin: &SharedPin) -> Vec<HandoverMember> {
    pin.members
        .as_deref()
        .unwrap_or(&[])
        .iter()
        .filter_map(|m| serde_json::from_value::<HandoverMember>(m.clone()).ok())
        .collect()
}

/// Signs a handover of a list this account owns to `to_uid`, at the epoch of the grant this device holds and with
/// the people in the owner's record, and gives it to the server as the list's request. With `renew` it only
/// replaces the handover of a request that is still open (shared-lists.js sendRequest).
fn send_request(
    ctx: &RemoteCtx<'_>,
    sid: &str,
    pin: &SharedPin,
    to_uid: &str,
    renew: bool,
) -> Result<(), String> {
    let client = ctx.client;
    let token = ctx.token;
    let heir_rows = match client.rpc(token, "noticas_list_heir", &json!({ "p_list_id": sid })) {
        Ok(Value::Array(a)) => a,
        Ok(_) => Vec::new(),
        Err(e) => return Err(format_share_http_error(&e)),
    };
    let to_skey = heir_rows
        .iter()
        .find(|r| r.get("user_id").and_then(|v| v.as_str()) == Some(to_uid))
        .ok_or_else(|| "That person cannot take over this list right now.".to_string())?
        .get("signing_key")
        .and_then(|v| v.as_str())
        .filter(|s| is_account_public_key(s))
        .ok_or_else(|| "That person's signing key is unavailable.".to_string())?;
    let (_, epoch, _) = open_my_list_grant(ctx, sid, pin, pin.epoch)
        .ok_or_else(|| "Could not verify owner grant.".to_string())?;
    let offer = make_list_handover(
        &ctx.keys.signing_key,
        sid,
        epoch,
        &ctx.acc.id,
        to_uid,
        to_skey,
        &record_members(pin),
        ctx.now,
    )
    .map_err(|e| e.to_string())?;
    let mut body = json!({
        "p_list_id": sid,
        "p_to": to_uid,
        "p_epoch": epoch,
        "p_payload": offer.payload,
        "p_signature": offer.signature,
        "p_wrapped_challenge": offer.wrapped_challenge,
    });
    if renew {
        body["p_renew"] = Value::Bool(true);
    }
    client
        .rpc(token, "noticas_ask_to_take_list", &body)
        .map(|_| ())
        .map_err(|e| format_share_http_error(&e))
}

pub(super) enum YesError {
    /// The handover isn't one the pinned owner signed for this account.
    Unverified,
    Refused(HttpError),
}

/// Says yes to a request to take over a list, after checking that the owner pinned for the list signed its handover
/// to this account as it stands. Returns the server's answer, 'taken' or 'waiting' (the owner's device has to sign
/// again), with the handover (shared-lists.js sayYes).
pub(super) fn say_yes(
    ctx: &RemoteCtx<'_>,
    sid: &str,
    pin: &SharedPin,
    row: &Value,
) -> Result<(String, HandoverPayload), YesError> {
    let text = |field: &str| row.get(field).and_then(|v| v.as_str());
    let payload = text("payload").unwrap_or("");
    let signature = text("signature").unwrap_or("");
    let accepted = accept_list_handover(
        payload,
        signature,
        text("wrapped_challenge"),
        sid,
        &pin.owner,
        &pin.signing_key,
        &ctx.acc.id,
        &ctx.keys.public_key,
        &ctx.keys.signing_public_key,
        &ctx.keys.private_key,
        &ctx.keys.signing_key,
        ctx.now,
    )
    .map_err(|_| YesError::Unverified)?;
    if Some(accepted.handover.epoch) != row.get("epoch").and_then(|v| v.as_i64()) {
        return Err(YesError::Unverified);
    }
    let mut body = json!({
        "p_list_id": sid,
        "p_accept": true,
        "p_signature": signature,
        "p_payload": payload,
    });
    if let (Some(to_sig), Some(challenge)) = (accepted.to_signature, accepted.challenge) {
        body["p_to_signature"] = Value::String(to_sig);
        body["p_challenge"] = Value::String(challenge);
    }
    let answer = ctx
        .client
        .rpc(ctx.token, "noticas_answer_list_handover", &body)
        .map_err(YesError::Refused)?;
    // Only a yes the server took counts as given: one that didn't reach it, or didn't fit, is given again.
    crate::runtime::runtime().note_handover_answered(sid, signature);
    Ok((answer.as_str().unwrap_or("taken").to_string(), accepted.handover))
}

/// Makes a list this account just took over its own on the board, with the people the handover names, and gives it
/// a key of the new owner's own.
pub(super) fn take_list(
    ctx: &RemoteCtx<'_>,
    store: &mut LocalStore,
    sid: &str,
    from: &SharedPin,
    handover: &HandoverPayload,
) {
    let members: Vec<Value> = handover
        .members
        .iter()
        .filter(|m| m.id != ctx.acc.id)
        .filter_map(|m| serde_json::to_value(m).ok())
        .collect();
    if let Some(list) = find_list_by_shared_id_mut(&mut store.workspace, sid) {
        list.shared = Some(
            SharedPin {
                owner: ctx.acc.id.clone(),
                signing_key: ctx.keys.signing_public_key.clone(),
                epoch: handover.epoch,
                members: Some(members),
                viewer: None,
                category: None,
                handed_over: Some(HandedOverPin {
                    owner: from.owner.clone(),
                    signing_key: from.signing_key.clone(),
                    epoch: handover.epoch,
                }),
                extra: Default::default(),
            }
            .to_value(),
        );
    }
    store.pending = true;
    let _ = rotate_shared_list_key(ctx, store, sid, &[]);
}

/// Whether a handover names the people in the owner's record now.
fn names_record(payload: &str, pin: &SharedPin) -> bool {
    let key = |members: &[HandoverMember]| {
        let mut named: Vec<String> = members
            .iter()
            .map(|m| match m.pending {
                None => format!("id:{}", m.id),
                Some(_) => format!("pending:{}", m.email),
            })
            .collect();
        named.sort();
        named
    };
    serde_json::from_str::<HandoverPayload>(payload)
        .is_ok_and(|h| key(&h.members) == key(&record_members(pin)))
}

/// Carries on the open requests to take over a list, at most once a minute (shared-lists.js considerHandover). On
/// the owner's device, one whose list has moved on, by its key or its people, is signed again for the same person,
/// which keeps the request's deadline and their yes. On the device of someone whose yes is waiting for that, the
/// yes is sent again for the newer handover. One their limits stop is told about once, and is tried again while the
/// request lasts. It runs with every sync rather than with the owner's upkeep, which waits for the workspace to
/// change: here only the request does. Returns whether the workspace changed.
pub(crate) fn follow_up_handovers(
    session: &ShareSession<'_>,
    store: &mut LocalStore,
    confirmed: &mut HashSet<String>,
    now: i64,
) -> bool {
    let me = session.acc.id.as_str();
    let shares = store
        .workspace
        .categories
        .iter()
        .flat_map(|c| c.lists.iter())
        .any(|l| l.shared_id.is_some() && !in_shared_category(l));
    if !shares || !may_run(&format!("requests:{me}"), RENEW_AGAIN_MS, now) {
        return false;
    }
    let Ok(Value::Array(rows)) = session.client.rest_get(
        session.token,
        "/rest/v1/noticas_list_handover_requests?declined_at=is.null&select=list_id,from_owner,to_user,epoch,payload,signature,wrapped_challenge,expires_at,accepted_at",
    ) else {
        return false;
    };
    if rows.is_empty() {
        return false;
    }
    let Ok(keys) = open_account_key_bundle(session.acc, session.ws_key) else {
        return false;
    };
    let ctx = RemoteCtx {
        acc: session.acc,
        keys: &keys,
        client: session.client,
        token: session.token,
        now,
    };
    let mut dirty = false;
    for row in &rows {
        let text = |field: &str| row.get(field).and_then(|v| v.as_str()).unwrap_or("");
        let (sid, from, to) = (text("list_id"), text("from_owner"), text("to_user"));
        let Some(list) = find_list_by_shared_id(&store.workspace, sid) else {
            continue;
        };
        let Some(pin) = list_pin(list).filter(|p| p.owner == from && !in_shared_category(list)) else {
            continue;
        };
        let name = list.name.clone();
        if from == me {
            // A list changes hands at rest: read as the server has it, with nothing of this device's left to send
            // and no change of key due.
            let taking_over = pin.handed_over.as_ref().is_some_and(|h| pin.epoch <= h.epoch);
            if !confirmed.contains(sid) || taking_over || !removing_ids(&pin).is_empty() {
                continue;
            }
            let read = store.shared_lists.get(sid).and_then(|v| v.get("epoch")).and_then(|v| v.as_i64());
            if read == row.get("epoch").and_then(|v| v.as_i64()) && names_record(text("payload"), &pin) {
                continue;
            }
            let _ = send_request(&ctx, sid, &pin, to, true);
        } else if to == me {
            let accepted = row.get("accepted_at").is_some_and(|v| !v.is_null());
            let open = timestamp_ms(text("expires_at")).is_some_and(|at| at > now);
            if !accepted || !open || crate::runtime::runtime().handover_answered(sid, text("signature")) {
                continue;
            }
            match say_yes(&ctx, sid, &pin, row) {
                Ok((status, handover)) if status == "taken" => {
                    take_list(&ctx, store, sid, &pin, &handover);
                    confirmed.remove(sid);
                    dirty = true;
                }
                Err(YesError::Refused(e)) => {
                    let body = e.json_body();
                    let code = body.as_ref().and_then(|b| b.get("code")).and_then(|v| v.as_str());
                    let why = match code {
                        Some("NL005") => "you don’t have room for the pictures in it",
                        Some("NL001") => "you have reached the limit of 20 shared lists",
                        _ => continue,
                    };
                    if may_run(&format!("blocked:{me}:{sid}:{why}"), i64::MAX, now) {
                        push_notice(json!({ "message": format!(
                            "You said yes to taking over “{name}”, but {why}. Make room, and it becomes yours while the request lasts."
                        ) }));
                    }
                }
                _ => {}
            }
        }
    }
    dirty
}

pub(super) fn handle_request_handover(
    ctx: &ShareCtx<'_>,
    store: &mut LocalStore,
    sid: &str,
    to_uid: &str,
) -> String {
    let acc = ctx.acc;
    let client = ctx.client;
    let token = ctx.token;
    let Some(list) = find_list_by_shared_id(&store.workspace, sid).cloned() else {
        return err_json("Shared list not found.");
    };
    let Some(pin) = list_pin(&list) else {
        return err_json("Missing shared metadata.");
    };
    if pin.owner != acc.id {
        return err_json("Only the owner can transfer ownership.");
    }
    // Flush edits & rotate if just taken over
    let snap = capture_local_shared_snapshot(&store.workspace);
    let _ = hydrate_and_sync_shared(&ctx.session(), store, &snap, ctx.now);
    if pin.handed_over.as_ref().is_some_and(|h| pin.epoch <= h.epoch) {
        if let Err(e) = rotate_shared_list_key(&ctx.remote(), store, sid, &[]) {
            return err_json(&e);
        }
    }

    let cur_pin = find_list_by_shared_id(&store.workspace, sid)
        .and_then(list_pin)
        .unwrap_or(pin);
    if let Err(e) = send_request(&ctx.remote(), sid, &cur_pin, to_uid, false) {
        return err_json(&e);
    }
    let _ = client.invoke_function(
        token,
        "invite-email",
        &json!({ "listId": sid, "notice": "asked", "userId": to_uid }),
    );
    json!({ "ok": true, "requested": true }).to_string()
}

pub(super) fn handle_withdraw_handover(client: &SupabaseClient, token: &str, sid: &str) -> String {
    if let Err(e) = client.rpc(
        token,
        "noticas_withdraw_list_handover",
        &json!({ "p_list_id": sid }),
    ) {
        return err_json(&format_share_http_error(&e));
    }
    json!({ "ok": true, "withdrawn": true }).to_string()
}

pub(super) fn handle_decline_handover_offer(
    client: &SupabaseClient,
    token: &str,
    sid: &str,
) -> String {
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
