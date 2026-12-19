use super::handover::handle_decline_handover_offer;
use super::invites::fetch_names_map;
use super::rotation::rotate_shared_list_key;
use super::{
    cat_pin, find_cat_by_shared_id, find_list_by_shared_id, find_list_by_shared_id_mut,
    format_share_http_error, list_pin, sync_and_return_board, ShareCtx, MAX_CATEGORIES,
    MAX_LISTS_PER_CATEGORY,
};
use crate::http::SupabaseClient;
use crate::{err_json, LocalStore};
use noticas_core::crypto::is_account_public_key;
use noticas_core::model::{is_shared_category, Category, List};
use noticas_core::seeded::random_uuid;
use noticas_core::shared_crypto::{
    accept_list_handover, decrypt_shared_category, decrypt_shared_list, open_list_grant,
    open_list_handover_request, GrantKind, GrantSubject,
};
use noticas_core::shared_list::{read_shared_category, read_shared_list};
use noticas_remote::{
    decrypt_and_read_category_row, decrypt_and_read_list_row, CategoryMemberRow, HandedOverPin,
    ListMemberRow, SharedCategoryRow, SharedListRow, SharedPin,
};
use serde_json::{json, Map, Value};
use std::collections::HashSet;

pub(super) struct AcceptOfferReq<'a> {
    pub offer_kind: &'a str,
    pub shared_id: &'a str,
    pub category_id: &'a str,
    pub shared_category_id: &'a str,
    pub unnamed: bool,
}

fn known_owner_signing_key(ws: &noticas_core::model::Workspace, owner_id: &str) -> Option<String> {
    for cat in &ws.categories {
        if let Some(pin) = cat_pin(cat) {
            if pin.owner == owner_id && !pin.signing_key.is_empty() {
                return Some(pin.signing_key);
            }
        }
        for list in &cat.lists {
            if let Some(pin) = list_pin(list) {
                if pin.owner == owner_id && !pin.signing_key.is_empty() {
                    return Some(pin.signing_key);
                }
            }
        }
    }
    None
}

pub(super) fn handle_offers(ctx: &ShareCtx<'_>, store: &mut LocalStore) -> String {
    let acc = ctx.acc;
    let keys = ctx.keys;
    let client = ctx.client;
    let token = ctx.token;
    let now = ctx.now;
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
    let adopted_any = false;

    if let Some(grants) = client
        .rest_get(
            token,
            &format!(
                "/rest/v1/noticas_list_members?user_id=eq.{}&select=list_id,epoch,role,wrapped_key,signature,accepted_at",
                acc.id
            ),
        )
        .ok()
        .and_then(ListMemberRow::vec_from_value)
    {
        for grant in grants {
            let sid = grant.list_id.as_deref().unwrap_or("");
            if !noticas_core::crypto::is_uuid_lower(sid) {
                continue;
            }
            granted_lists.insert(sid.to_string());
            let role = grant.role.as_deref().unwrap_or("editor");
            if role == "owner" || known_lists.contains(sid) {
                continue;
            }
            let accepted = grant.is_accepted();
            let Some(lrows) = client
                .rest_get(
                    token,
                    &format!(
                        "/rest/v1/noticas_shared_lists?id=eq.{sid}&select=id,owner_id,epoch,revision,ciphertext"
                    ),
                )
                .ok()
                .and_then(SharedListRow::vec_from_value)
            else {
                continue;
            };
            let Some(lrow) = lrows.first() else { continue };
            let g_epoch = grant.epoch.unwrap_or(1);
            let r_epoch = lrow.epoch.unwrap_or(1);
            if g_epoch != r_epoch {
                continue;
            }
            let Ok(skey_val) = client.rpc(
                token,
                "noticas_list_owner_signing_key",
                &json!({ "p_list_id": sid }),
            ) else {
                continue;
            };
            let Some(skey) = skey_val.as_str().filter(|s| is_account_public_key(s)) else {
                continue;
            };
            let owner_id = lrow.owner_id.as_deref().unwrap_or("");
            if known_owner_signing_key(&store.workspace, owner_id)
                .is_some_and(|pinned| pinned != skey)
            {
                continue;
            }
            let wk = grant.wrapped_key.as_deref().unwrap_or("");
            let sig = grant.signature.as_deref().unwrap_or("");
            let subj = GrantSubject {
                list_id: sid,
                epoch: g_epoch,
                owner_id,
                recipient_id: &acc.id,
                recipient_public_key: &keys.public_key,
                role,
                kind: GrantKind::List,
            };
            let Ok((lkey, _, _)) =
                open_list_grant(&keys.private_key, skey, wk, sig, g_epoch, &subj)
            else {
                continue;
            };
            let Some(dec) = decrypt_and_read_list_row(&lkey, sid, lrow, r_epoch, g_epoch, now)
            else {
                continue;
            };
            let content = dec.content;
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
            let count = content
                .get("tasks")
                .and_then(|v| v.as_array())
                .map(|a| a.len())
                .unwrap_or(0);
            let mut extra = Map::new();
            if !from_email.is_empty() {
                extra.insert("email".to_string(), Value::String(from_email.clone()));
            }
            let pin = SharedPin {
                owner: owner_id.to_string(),
                signing_key: skey.to_string(),
                epoch: g_epoch,
                members: None,
                viewer: (role == "viewer").then_some(true),
                category: None,
                handed_over: None,
                extra,
            }
            .to_value();
            let _ = accepted;
            list_offers.push(json!({
                "sharedId": sid,
                "name": name,
                "count": count,
                "role": role,
                "fromId": owner_id,
                "from": from_email,
                "fromName": called.get(owner_id).cloned().unwrap_or_default(),
                "unnamed": false,
                "shared": pin,
            }));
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
            if sid.is_empty()
                || inv_by == acc.id
                || known_lists.contains(sid)
                || granted_lists.contains(sid)
            {
                continue;
            }
            let from = client
                .rpc(
                    token,
                    "noticas_list_invite_sender",
                    &json!({ "p_list_id": sid }),
                )
                .ok()
                .and_then(|v| v.as_str().map(|s| s.to_string()))
                .unwrap_or_default();
            let waiting =
                inv.get("accepted_by").and_then(|v| v.as_str()) == Some(acc.id.as_str());
            list_offers.push(json!({
                "sharedId": sid,
                "unnamed": true,
                "waiting": waiting,
                "role": inv.get("role").and_then(|v| v.as_str()).unwrap_or("editor"),
                "fromId": inv_by,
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
                || row
                    .get("expires_at")
                    .and_then(|v| v.as_str())
                    .and_then(super::timestamp_ms)
                    .is_some_and(|exp| exp <= now)
            {
                continue;
            }
            let sid = row.get("list_id").and_then(|v| v.as_str()).unwrap_or("");
            let Some(list) = find_list_by_shared_id(&store.workspace, sid) else {
                continue;
            };
            let Some(pin) = list_pin(list) else {
                continue;
            };
            if pin.owner != row.get("from_owner").and_then(|v| v.as_str()).unwrap_or("") {
                continue;
            }
            let payload = row.get("payload").and_then(|v| v.as_str()).unwrap_or("");
            let sig = row.get("signature").and_then(|v| v.as_str()).unwrap_or("");
            let req_ep = row.get("epoch").and_then(|v| v.as_i64()).unwrap_or(0);
            let Ok(h) = open_list_handover_request(payload, sig, sid, &pin.owner, &pin.signing_key) else {
                continue;
            };
            if h.to != acc.id
                || h.epoch != req_ep
                || h.signing_key != keys.signing_public_key
                || (h.v == 2 && h.expires_at.unwrap_or(0) <= now)
            {
                continue;
            }
            let called = fetch_names_map(client, token, "noticas_list_names", "p_list_id", sid);
            handover_offers.push(json!({
                "sharedId": sid,
                "name": list.name,
                "from": pin.extra.get("email").and_then(|v| v.as_str()).unwrap_or(""),
                "fromName": called.get(&pin.owner).cloned().unwrap_or_default(),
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
    if let Some(cgrants) = client
        .rest_get(
            token,
            &format!(
                "/rest/v1/noticas_category_members?user_id=eq.{}&select=category_id,epoch,role,wrapped_key,signature,accepted_at",
                acc.id
            ),
        )
        .ok()
        .and_then(CategoryMemberRow::vec_from_value)
    {
        for grant in cgrants {
            let cid = grant.category_id.as_deref().unwrap_or("");
            if !noticas_core::crypto::is_uuid_lower(cid) {
                continue;
            }
            granted_cats.insert(cid.to_string());
            let role = grant.role.as_deref().unwrap_or("editor");
            if role == "owner" || known_cats.contains(cid) || grant.is_accepted() {
                continue;
            }
            let Some(crows) = client
                .rest_get(
                    token,
                    &format!(
                        "/rest/v1/noticas_shared_categories?id=eq.{cid}&select=id,owner_id,epoch,revision,ciphertext"
                    ),
                )
                .ok()
                .and_then(SharedCategoryRow::vec_from_value)
            else {
                continue;
            };
            let Some(crow) = crows.first() else { continue };
            let g_epoch = grant.epoch.unwrap_or(1);
            let r_epoch = crow.epoch.unwrap_or(1);
            if g_epoch != r_epoch {
                continue;
            }
            let Ok(skey_val) = client.rpc(
                token,
                "noticas_category_owner_signing_key",
                &json!({ "p_category_id": cid }),
            ) else {
                continue;
            };
            let Some(skey) = skey_val.as_str().filter(|s| is_account_public_key(s)) else {
                continue;
            };
            let owner_id = crow.owner_id.as_deref().unwrap_or("");
            if known_owner_signing_key(&store.workspace, owner_id)
                .is_some_and(|pinned| pinned != skey)
            {
                continue;
            }
            let wk = grant.wrapped_key.as_deref().unwrap_or("");
            let sig = grant.signature.as_deref().unwrap_or("");
            let subj = GrantSubject {
                list_id: cid,
                epoch: g_epoch,
                owner_id,
                recipient_id: &acc.id,
                recipient_public_key: &keys.public_key,
                role,
                kind: GrantKind::Category,
            };
            let Ok((ckey, _, _)) =
                open_list_grant(&keys.private_key, skey, wk, sig, g_epoch, &subj)
            else {
                continue;
            };
            let Some(dec) = decrypt_and_read_category_row(&ckey, cid, crow, r_epoch, g_epoch)
            else {
                continue;
            };
            let clean = dec.content;
            let from = client
                .rpc(
                    token,
                    "noticas_category_owner_email",
                    &json!({ "p_category_id": cid }),
                )
                .ok()
                .and_then(|v| v.as_str().map(|s| s.to_string()))
                .unwrap_or_default();
            category_offers.push(json!({
                "categoryId": cid,
                "name": clean.get("name").and_then(|v| v.as_str()).unwrap_or("Shared category"),
                "listCount": clean.get("lists").and_then(|v| v.as_array()).map(|a| a.len()).unwrap_or(0),
                "fromId": owner_id,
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
            let cid = inv
                .get("category_id")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let inv_by = inv.get("invited_by").and_then(|v| v.as_str()).unwrap_or("");
            if cid.is_empty()
                || inv_by == acc.id
                || known_cats.contains(cid)
                || granted_cats.contains(cid)
            {
                continue;
            }
            let from = client
                .rpc(
                    token,
                    "noticas_category_invite_sender",
                    &json!({ "p_category_id": cid }),
                )
                .ok()
                .and_then(|v| v.as_str().map(|s| s.to_string()))
                .unwrap_or_default();
            category_offers.push(json!({
                "categoryId": cid,
                "fromId": inv_by,
                "from": from,
                "granted": false,
                "waiting": inv.get("accepted_by").and_then(|v| v.as_str()) == Some(acc.id.as_str()),
            }));
        }
    }

    if adopted_any {
        store.pending = true;
        let _ = sync_and_return_board(&ctx.session(), store, &[]);
    }

    json!({
        "ok": true,
        "listOffers": list_offers,
        "categoryOffers": category_offers,
        "handoverOffers": handover_offers,
    })
    .to_string()
}

pub(super) fn handle_accept_offer(
    ctx: &ShareCtx<'_>,
    store: &mut LocalStore,
    req: &AcceptOfferReq<'_>,
) -> String {
    let acc = ctx.acc;
    let keys = ctx.keys;
    let client = ctx.client;
    let token = ctx.token;
    let now = ctx.now;
    let offer_kind = req.offer_kind;
    let shared_id = req.shared_id;
    let category_id = req.category_id;
    let shared_category_id = req.shared_category_id;
    let unnamed = req.unnamed;
    match offer_kind {
        "handover" => {
            let sid = shared_id;
            if !noticas_core::crypto::is_uuid_lower(sid) {
                return err_json("Invalid shared list ID.");
            }
            let Some(list) = find_list_by_shared_id(&store.workspace, sid).cloned() else {
                return err_json("Shared list not found.");
            };
            let Some(pin) = list_pin(&list) else {
                return err_json("Missing shared metadata.");
            };
            let req_q = format!(
                "/rest/v1/noticas_list_handover_requests?list_id=eq.{sid}&select=list_id,from_owner,to_user,epoch,payload,signature,wrapped_challenge"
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
            let payload = row.get("payload").and_then(|v| v.as_str()).unwrap_or("");
            let sig = row.get("signature").and_then(|v| v.as_str()).unwrap_or("");
            let wrapped_challenge = row.get("wrapped_challenge").and_then(|v| v.as_str());
            let req_ep = row.get("epoch").and_then(|v| v.as_i64()).unwrap_or(0);
            let accepted = match accept_list_handover(
                payload,
                sig,
                wrapped_challenge,
                sid,
                &pin.owner,
                &pin.signing_key,
                &acc.id,
                &keys.public_key,
                &keys.signing_public_key,
                &keys.private_key,
                &keys.signing_key,
                now,
            ) {
                Ok(a) => a,
                Err(_) => return err_json("Handover signature could not be verified."),
            };
            let handover = accepted.handover;
            if handover.epoch != req_ep {
                return err_json("Handover request does not match this account.");
            }
            let mut rpc_body = json!({
                "p_list_id": sid,
                "p_accept": true,
                "p_signature": sig,
                "p_payload": payload,
            });
            if let (Some(to_sig), Some(chal)) = (accepted.to_signature, accepted.challenge) {
                rpc_body["p_to_signature"] = Value::String(to_sig);
                rpc_body["p_challenge"] = Value::String(chal);
            }
            let ans = match client.rpc(token, "noticas_answer_list_handover", &rpc_body) {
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
                    lm.shared = Some(
                        SharedPin {
                            owner: acc.id.clone(),
                            signing_key: keys.signing_public_key.clone(),
                            epoch: handover.epoch,
                            members: Some(members),
                            viewer: None,
                            category: None,
                            handed_over: Some(HandedOverPin {
                                owner: pin.owner.clone(),
                                signing_key: pin.signing_key.clone(),
                                epoch: handover.epoch,
                            }),
                            extra: Default::default(),
                        }
                        .to_value(),
                    );
                }
                store.pending = true;
                // Rotate key immediately so new owner issues their own epoch+1 key
                let _ = rotate_shared_list_key(&ctx.remote(), store, sid, &[]);
            }
            sync_and_return_board(
                &ctx.session(),
                store,
                &[("handoverStatus", Value::String(status))],
            )
        }

        "category" => {
            let cid = if !category_id.is_empty() {
                category_id
            } else {
                shared_category_id
            };
            if find_cat_by_shared_id(&store.workspace, cid).is_some() {
                return sync_and_return_board(&ctx.session(), store, &[]);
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
            let mrows = client
                .rest_get(token, &mrow_q)
                .ok()
                .and_then(CategoryMemberRow::vec_from_value)
                .unwrap_or_default();
            let Some(mrow) = mrows.first() else {
                return json!({ "ok": true, "status": "waiting" }).to_string();
            };
            let crow_q = format!(
                "/rest/v1/noticas_shared_categories?id=eq.{cid}&select=id,owner_id,epoch,revision,ciphertext"
            );
            let Some(crows) = client
                .rest_get(token, &crow_q)
                .ok()
                .and_then(SharedCategoryRow::vec_from_value)
            else {
                return err_json("Could not read shared category.");
            };
            let Some(crow) = crows.first() else {
                return err_json("Shared category is no longer available.");
            };
            let Ok(skey_val) = client.rpc(
                token,
                "noticas_category_owner_signing_key",
                &json!({ "p_category_id": cid }),
            ) else {
                return err_json("Could not verify category owner.");
            };
            let Some(skey) = skey_val.as_str().filter(|s| is_account_public_key(s)) else {
                return err_json("Could not verify category owner key.");
            };
            let owner_id = crow.owner_id.as_deref().unwrap_or("");
            let epoch = crow.epoch.unwrap_or(1);
            let subj = GrantSubject {
                list_id: cid,
                epoch: mrow.epoch.unwrap_or(epoch),
                owner_id,
                recipient_id: &acc.id,
                recipient_public_key: &keys.public_key,
                role: mrow.role.as_deref().unwrap_or("editor"),
                kind: GrantKind::Category,
            };
            let (ckey, _, _) = match open_list_grant(
                &keys.private_key,
                skey,
                mrow.wrapped_key.as_deref().unwrap_or(""),
                mrow.signature.as_deref().unwrap_or(""),
                1,
                &subj,
            ) {
                Ok(v) => v,
                Err(_) => return err_json("Could not verify category grant."),
            };
            let rev = crow.revision.as_deref().unwrap_or("");
            let ct = crow.ciphertext.as_deref().unwrap_or("");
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
                icon: clean
                    .get("icon")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string()),
                lists: Vec::new(),
                shared_category_id: Some(cid.to_string()),
                shared_category: Some(
                    SharedPin {
                        owner: owner_id.to_string(),
                        signing_key: skey.to_string(),
                        epoch,
                        members: None,
                        viewer: None,
                        category: None,
                        handed_over: None,
                        extra: Default::default(),
                    }
                    .to_value(),
                ),
                sharing: None,
                ..Default::default()
            });
            store.workspace.selected_id = Some(new_cat_id);
            store.pending = true;
            sync_and_return_board(
                &ctx.session(),
                store,
                &[("status", Value::String("added".to_string()))],
            )
        }

        _ => {
            let sid = shared_id;
            if find_list_by_shared_id(&store.workspace, sid).is_some() {
                return sync_and_return_board(&ctx.session(), store, &[]);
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
            let req_cat = category_id;
            let target_ci = if !req_cat.is_empty() {
                store.workspace.categories.iter().position(|c| {
                    c.id == req_cat
                        && !is_shared_category(c)
                        && c.lists.len() < MAX_LISTS_PER_CATEGORY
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
            let Some(grows) = client
                .rest_get(token, &grant_q)
                .ok()
                .and_then(ListMemberRow::vec_from_value)
            else {
                return err_json("Could not read list invite.");
            };
            let Some(grow) = grows.first() else {
                return err_json("This invite is no longer open.");
            };
            let lq = format!(
                "/rest/v1/noticas_shared_lists?id=eq.{sid}&select=id,owner_id,epoch,revision,ciphertext"
            );
            let Some(lrows) = client
                .rest_get(token, &lq)
                .ok()
                .and_then(SharedListRow::vec_from_value)
            else {
                return err_json("Could not read shared list.");
            };
            let Some(lrow) = lrows.first() else {
                return err_json("Shared list is no longer available.");
            };
            let Ok(skey_val) = client.rpc(
                token,
                "noticas_list_owner_signing_key",
                &json!({ "p_list_id": sid }),
            ) else {
                return err_json("Could not verify list owner.");
            };
            let Some(skey) = skey_val.as_str().filter(|s| is_account_public_key(s)) else {
                return err_json("Could not verify list owner key.");
            };
            let owner_id = lrow.owner_id.as_deref().unwrap_or("");
            let g_epoch = grow.epoch.unwrap_or(1);
            let role = grow.role.as_deref().unwrap_or("editor");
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
                grow.wrapped_key.as_deref().unwrap_or(""),
                grow.signature.as_deref().unwrap_or(""),
                g_epoch,
                &subj,
            ) {
                Ok(v) => v,
                Err(_) => return err_json("Could not verify list grant."),
            };
            let rev = lrow.revision.as_deref().unwrap_or("");
            let ct = lrow.ciphertext.as_deref().unwrap_or("");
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

            let mut extra = Map::new();
            if !from_email.is_empty() {
                extra.insert("email".to_string(), Value::String(from_email));
            }
            let pin = SharedPin {
                owner: owner_id.to_string(),
                signing_key: skey.to_string(),
                epoch: g_epoch,
                members: None,
                viewer: (role == "viewer").then_some(true),
                category: None,
                handed_over: None,
                extra,
            }
            .to_value();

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
                &ctx.session(),
                store,
                &[("listId", Value::String(new_list_id))],
            )
        }
    }
}

pub(super) fn handle_decline_offer(
    client: &SupabaseClient,
    token: &str,
    offer_kind: &str,
    shared_id: &str,
    category_id: &str,
    shared_category_id: &str,
) -> String {
    match offer_kind {
        "handover" => handle_decline_handover_offer(client, token, shared_id),
        "category" => {
            let cid = if !category_id.is_empty() {
                category_id
            } else {
                shared_category_id
            };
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
            if let Err(e) = client.rpc(
                token,
                "noticas_respond_to_invite",
                &json!({ "p_list_id": shared_id, "p_accept": false }),
            ) {
                return err_json(&format_share_http_error(&e));
            }
            json!({ "ok": true }).to_string()
        }
    }
}

pub(super) fn handle_block_sender(
    client: &SupabaseClient,
    token: &str,
    sender_id: &str,
) -> String {
    if sender_id.is_empty() {
        return err_json("Invalid sender.");
    }
    if let Err(e) = client.rpc(
        token,
        "noticas_block_invite_sender",
        &json!({ "p_sender_id": sender_id }),
    ) {
        return err_json(&format_share_http_error(&e));
    }
    json!({ "ok": true }).to_string()
}

pub(super) fn handle_unblock_sender(
    client: &SupabaseClient,
    token: &str,
    sender_id: &str,
) -> String {
    if sender_id.is_empty() {
        return err_json("Invalid sender.");
    }
    if let Err(e) = client.rpc(
        token,
        "noticas_unblock_invite_sender",
        &json!({ "p_sender_id": sender_id }),
    ) {
        return err_json(&format_share_http_error(&e));
    }
    json!({ "ok": true }).to_string()
}

pub(super) fn handle_blocked_senders(client: &SupabaseClient, token: &str) -> String {
    match client.rpc(token, "noticas_blocked_invite_senders", &json!({})) {
        Ok(Value::Array(rows)) => {
            let people: Vec<Value> = rows
                .into_iter()
                .map(|r| {
                    json!({
                        "id": r.get("user_id").and_then(|v| v.as_str()).unwrap_or(""),
                        "email": r.get("email").and_then(|v| v.as_str()).unwrap_or(""),
                        "name": r.get("name").and_then(|v| v.as_str()).unwrap_or(""),
                        "blockedAt": r.get("blocked_at").cloned().unwrap_or(Value::Null),
                    })
                })
                .collect();
            json!({ "ok": true, "people": people }).to_string()
        }
        Ok(_) => json!({ "ok": true, "people": [] }).to_string(),
        Err(e) => err_json(&format_share_http_error(&e)),
    }
}
