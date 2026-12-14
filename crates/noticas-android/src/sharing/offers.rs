use super::handover::handle_decline_handover_offer;
use super::invites::fetch_names_map;
use super::rotation::rotate_shared_list_key;
use super::{
    find_cat_by_shared_id, find_list_by_shared_id, find_list_by_shared_id_mut,
    format_share_http_error, sync_and_return_board, AccountKeyBundle, MAX_CATEGORIES,
    MAX_LISTS_PER_CATEGORY,
};
use crate::http::SupabaseClient;
use crate::{err_json, AccountState, LocalStore};
use noticas_core::crypto::is_account_public_key;
use noticas_core::model::{is_shared_category, Category, List};
use noticas_core::seeded::random_uuid;
use noticas_core::shared_crypto::{
    decrypt_shared_category, decrypt_shared_list, open_list_grant, open_list_handover, GrantKind,
    GrantSubject,
};
use noticas_core::shared_list::{read_shared_category, read_shared_list};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::path::Path;

#[allow(clippy::too_many_arguments)]
pub(super) fn handle_offers(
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
                &format!(
                    "/rest/v1/noticas_shared_lists?id=eq.{sid}&select=id,owner_id,epoch,revision,ciphertext"
                ),
            ) else {
                continue;
            };
            let Some(lrow) = lrows.first() else { continue };
            let g_epoch = grant.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1);
            let r_epoch = lrow.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1);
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
            let owner_id = lrow.get("owner_id").and_then(|v| v.as_str()).unwrap_or("");
            let wk = grant
                .get("wrapped_key")
                .and_then(|v| v.as_str())
                .unwrap_or("");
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
            let Ok((lkey, _, _)) =
                open_list_grant(&keys.private_key, skey, wk, sig, g_epoch, &subj)
            else {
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
            let list_kind = content
                .get("kind")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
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
            let Some(pin) = list.shared.as_ref() else {
                continue;
            };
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
            let cid = grant
                .get("category_id")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if cid.is_empty() {
                continue;
            }
            granted_cats.insert(cid.to_string());
            let role = grant.get("role").and_then(|v| v.as_str()).unwrap_or("editor");
            if role == "owner"
                || known_cats.contains(cid)
                || grant.get("accepted_at").is_some_and(|v| !v.is_null())
            {
                continue;
            }
            let Ok(Value::Array(crows)) = client.rest_get(
                token,
                &format!(
                    "/rest/v1/noticas_shared_categories?id=eq.{cid}&select=id,owner_id,epoch,revision,ciphertext"
                ),
            ) else {
                continue;
            };
            let Some(crow) = crows.first() else { continue };
            let g_epoch = grant.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1);
            let r_epoch = crow.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1);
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
            let owner_id = crow.get("owner_id").and_then(|v| v.as_str()).unwrap_or("");
            let wk = grant
                .get("wrapped_key")
                .and_then(|v| v.as_str())
                .unwrap_or("");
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
            let Ok((ckey, _, _)) =
                open_list_grant(&keys.private_key, skey, wk, sig, g_epoch, &subj)
            else {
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

#[allow(clippy::too_many_arguments)]
pub(super) fn handle_accept_offer(
    dir: &Path,
    acc: &AccountState,
    ws_key: &[u8; 32],
    keys: &AccountKeyBundle,
    client: &SupabaseClient,
    token: &str,
    store: &mut LocalStore,
    offer_kind: &str,
    shared_id: &str,
    category_id: &str,
    shared_category_id: &str,
    unnamed: bool,
    now: i64,
) -> String {
    match offer_kind {
        "handover" => {
            let sid = shared_id;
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
            let cid = if !category_id.is_empty() {
                category_id
            } else {
                shared_category_id
            };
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
                mrow.get("wrapped_key")
                    .and_then(|v| v.as_str())
                    .unwrap_or(""),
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
                icon: clean
                    .get("icon")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string()),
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
            let sid = shared_id;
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
                grow.get("wrapped_key")
                    .and_then(|v| v.as_str())
                    .unwrap_or(""),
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
                kind: content
                    .get("kind")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string()),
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
