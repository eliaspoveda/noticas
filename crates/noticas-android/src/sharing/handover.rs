use super::hydrate::hydrate_and_sync_shared;
use super::rotation::{removing_ids, rotate_shared_list_key};
use super::{may_run, push_notice, try_open_my_list_grant, RemoteCtx, ShareCtx, ShareSession};
use crate::LocalStore;
use noticas_core::crypto::is_account_public_key;
use noticas_core::model::in_shared_category;
use noticas_core::shared_crypto::{
    accept_list_handover, make_list_handover, open_list_handover, HandoverMember, HandoverPayload,
};
use noticas_remote::shared_board::{
    capture_local_shared_snapshot, find_list_by_shared_id, find_list_by_shared_id_mut, list_pin,
};
use noticas_remote::{
    timestamp_ms, HandedOverPin, HttpError, RemoteError, SharedPin, SupabaseClient,
};
use serde_json::{json, Value};
use std::collections::HashSet;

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

fn send_request(
    ctx: &RemoteCtx<'_>,
    sid: &str,
    pin: &SharedPin,
    to_uid: &str,
    renew: bool,
) -> Result<(), RemoteError> {
    let client = ctx.client;
    let token = ctx.token;
    let heir_rows = match client.rpc(token, "noticas_list_heir", &json!({ "p_list_id": sid })) {
        Ok(Value::Array(a)) => a,
        Ok(_) => Vec::new(),
        Err(e) => return Err(RemoteError::from_http(&e)),
    };
    let to_skey = heir_rows
        .iter()
        .find(|r| r.get("user_id").and_then(|v| v.as_str()) == Some(to_uid))
        .ok_or_else(|| {
            RemoteError::protocol_msg("That person cannot take over this list right now.")
        })?
        .get("signing_key")
        .and_then(|v| v.as_str())
        .filter(|s| is_account_public_key(s))
        .ok_or_else(|| RemoteError::protocol_msg("That person's signing key is unavailable."))?;
    let (_, epoch, _) = try_open_my_list_grant(ctx, sid, pin, pin.epoch)?
        .ok_or_else(|| RemoteError::protocol_msg("Could not verify owner grant."))?;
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
    .map_err(RemoteError::from)?;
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
        .map_err(|e| RemoteError::from_http(&e))
}

pub(super) enum YesError {
    Unverified,
    Refused(HttpError),
}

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
    crate::runtime::runtime().note_handover_answered(sid, signature);
    Ok((
        answer.as_str().unwrap_or("taken").to_string(),
        accepted.handover,
    ))
}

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

pub(crate) fn follow_up_handovers(
    session: &ShareSession<'_>,
    store: &mut LocalStore,
    confirmed: &mut HashSet<String>,
    now: i64,
) -> bool {
    let me = &session.acc.id;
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
    let Ok(keys) = session.open_key_bundle() else {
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
        let Some(pin) = list_pin(list).filter(|p| p.owner == from && !in_shared_category(list))
        else {
            continue;
        };
        let name = list.name.clone();
        if from == me {
            let taking_over = pin.handed_over.as_ref().is_some_and(|h| pin.epoch <= h.epoch);
            if !confirmed.contains(sid) || taking_over || !removing_ids(&pin).is_empty() {
                continue;
            }
            let read = store
                .shared_lists
                .get(sid)
                .and_then(|v| v.get("epoch"))
                .and_then(Value::as_i64);
            if read == row.get("epoch").and_then(|v| v.as_i64())
                && names_record(text("payload"), &pin)
            {
                continue;
            }
            let _ = send_request(&ctx, sid, &pin, to, true);
        } else if to == me {
            let accepted = row.get("accepted_at").is_some_and(|v| !v.is_null());
            let open = timestamp_ms(text("expires_at")).is_some_and(|at| at > now);
            if !accepted
                || !open
                || crate::runtime::runtime().handover_answered(sid, text("signature"))
            {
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
                    let code = body
                        .as_ref()
                        .and_then(|b| b.get("code"))
                        .and_then(|v| v.as_str());
                    let why = match code {
                        Some("NL005") => "you don’t have room for the pictures in it",
                        Some("NL001") => "you have reached the limit of 20 shared lists",
                        _ => continue,
                    };
                    if may_run(&format!("blocked:{me}:{sid}:{why}"), i64::MAX, now) {
                        push_notice(json!({
                            "message": format!(
                                "You said yes to taking over “{name}”, but {why}. Make room, and it becomes yours while the request lasts."
                            )
                        }));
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
) -> Result<Value, RemoteError> {
    let client = ctx.client;
    let token = ctx.token;
    let Some(list) = find_list_by_shared_id(&store.workspace, sid).cloned() else {
        return Err(RemoteError::protocol_msg("Shared list not found."));
    };
    let Some(pin) = list_pin(&list) else {
        return Err(RemoteError::protocol_msg("Missing shared metadata."));
    };
    if pin.owner != ctx.acc.id {
        return Err(RemoteError::protocol_msg(
            "Only the owner can transfer ownership.",
        ));
    }
    let snap = capture_local_shared_snapshot(&store.workspace);
    let _ = hydrate_and_sync_shared(&ctx.session(), store, &snap, ctx.now);
    if pin.handed_over.as_ref().is_some_and(|h| pin.epoch <= h.epoch) {
        rotate_shared_list_key(&ctx.remote(), store, sid, &[])?;
    }

    let cur_pin = find_list_by_shared_id(&store.workspace, sid)
        .and_then(list_pin)
        .unwrap_or(pin);
    send_request(&ctx.remote(), sid, &cur_pin, to_uid, false)?;
    let _ = client.invoke_function(
        token,
        "invite-email",
        &json!({ "listId": sid, "notice": "asked", "userId": to_uid }),
    );
    Ok(json!({ "ok": true, "requested": true }))
}

pub(super) fn handle_withdraw_handover(
    client: &SupabaseClient,
    token: &str,
    sid: &str,
) -> Result<Value, RemoteError> {
    client
        .rpc(
            token,
            "noticas_withdraw_list_handover",
            &json!({ "p_list_id": sid }),
        )
        .map_err(|e| RemoteError::from_http(&e))?;
    Ok(json!({ "ok": true, "withdrawn": true }))
}

pub(super) fn handle_decline_handover_offer(
    client: &SupabaseClient,
    token: &str,
    sid: &str,
) -> Result<Value, RemoteError> {
    client
        .rpc(
            token,
            "noticas_answer_list_handover",
            &json!({
                "p_list_id": sid,
                "p_accept": false,
                "p_signature": Value::Null,
                "p_payload": Value::Null,
            }),
        )
        .map_err(|e| RemoteError::from_http(&e))?;
    Ok(json!({ "ok": true }))
}
