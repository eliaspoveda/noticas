use super::hydrate::hydrate_and_sync_shared;
use super::rotation::rotate_shared_list_key;
use super::{
    capture_local_shared_snapshot, find_list_by_shared_id, format_share_http_error, list_pin,
    open_my_list_grant, ShareCtx,
};
use noticas_remote::SupabaseClient;
use crate::{err_json, LocalStore};
use noticas_core::crypto::is_account_public_key;
use noticas_core::shared_crypto::{make_list_handover, open_list_handover, HandoverMember};
use noticas_remote::{HandedOverPin, SharedPin};
use serde_json::{json, Value};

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

pub(super) fn handle_request_handover(
    ctx: &ShareCtx<'_>,
    store: &mut LocalStore,
    sid: &str,
    to_uid: &str,
) -> String {
    let acc = ctx.acc;
    let keys = ctx.keys;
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
        .and_then(list_pin)
        .unwrap_or(pin);
    let (_, g_epoch, _) = match open_my_list_grant(&ctx.remote(), sid, &cur_pin, cur_pin.epoch) {
        Some(v) => v,
        None => return err_json("Could not verify owner grant."),
    };
    let members: Vec<HandoverMember> = cur_pin
        .members
        .as_deref()
        .unwrap_or(&[])
        .iter()
        .filter_map(|m| serde_json::from_value::<HandoverMember>(m.clone()).ok())
        .collect();

    let offer = match make_list_handover(
        &keys.signing_key,
        sid,
        g_epoch,
        &acc.id,
        to_uid,
        to_skey,
        &members,
        ctx.now,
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
            "p_payload": offer.payload,
            "p_signature": offer.signature,
            "p_wrapped_challenge": offer.wrapped_challenge,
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
