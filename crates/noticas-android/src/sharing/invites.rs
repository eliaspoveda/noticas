use super::rotation::{rotate_shared_category_key, rotate_shared_list_key, settle_owned_list};
use super::{
    copy_task_images, empty_image_folder, find_cat_by_shared_id, find_cat_by_shared_id_mut,
    find_list_by_shared_id, find_list_by_shared_id_mut, format_share_http_error,
    open_my_list_grant, own_reminders_map, sync_and_return_board, AccountKeyBundle,
};
use crate::http::SupabaseClient;
use crate::{err_json, AccountState, LocalStore};
use noticas_core::crypto::{is_account_public_key, is_uuid_lower, normalize_account_email};
use noticas_core::model::{in_shared_category, is_shared_list, List, Workspace};
use noticas_core::seeded::random_uuid;
use noticas_core::shared_crypto::{
    category_list_id, encrypt_shared_category, encrypt_shared_list, export_list_key,
    make_list_grant, new_list_key, open_list_grant, GrantKind, GrantSubject,
};
use noticas_core::shared_list::{
    shared_list_fits, stamp_shared_list, SHARED_CATEGORY_VERSION,
};
use noticas_remote::{check_cas_rpc, CasSaveResult};
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::path::Path;

fn check_tofu_public_key(
    ws: &Workspace,
    user_id: &str,
    email: &str,
    pub_key: &str,
) -> Result<(), String> {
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

#[allow(clippy::too_many_arguments)]
pub(super) fn invite_to_list_helper(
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
                    entry
                        .as_object_mut()
                        .unwrap()
                        .insert("emailed".to_string(), Value::Bool(sent));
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

#[allow(clippy::too_many_arguments)]
pub(super) fn invite_to_category_helper(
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

pub(super) fn fetch_names_map(
    client: &SupabaseClient,
    token: &str,
    rpc_name: &str,
    param_key: &str,
    id: &str,
) -> HashMap<String, String> {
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

#[allow(clippy::too_many_arguments)]
pub(super) fn handle_share_list(
    dir: &Path,
    acc: &AccountState,
    ws_key: &[u8; 32],
    keys: &AccountKeyBundle,
    client: &SupabaseClient,
    token: &str,
    store: &mut LocalStore,
    list_id: &str,
    email: &str,
    role: &str,
    now: i64,
) -> String {
    let email = email.trim();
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
            match invite_to_list_helper(acc, keys, client, token, store, &existing_sid, email, role, now) {
                Ok(status) => {
                    return sync_and_return_board(
                        dir,
                        acc,
                        ws_key,
                        client,
                        token,
                        store,
                        &[
                            ("sharedId", Value::String(existing_sid)),
                            ("inviteStatus", Value::String(status.to_string())),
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
            &[("sharedId", Value::String(existing_sid))],
        );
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
        match invite_to_list_helper(acc, keys, client, token, store, &shared_id, email, role, now) {
            Ok(st) => invite_status = st,
            Err(e) => {
                // Roll back so list is not left shared with nobody (delete DB row before storage cleanup).
                if client
                    .rpc(token, "noticas_delete_shared_list", &json!({ "p_id": shared_id }))
                    .is_ok()
                {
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

#[allow(clippy::too_many_arguments)]
pub(super) fn handle_invite_list(
    dir: &Path,
    acc: &AccountState,
    ws_key: &[u8; 32],
    keys: &AccountKeyBundle,
    client: &SupabaseClient,
    token: &str,
    store: &mut LocalStore,
    sid: &str,
    email: &str,
    role: &str,
    now: i64,
) -> String {
    match invite_to_list_helper(acc, keys, client, token, store, sid, email, role, now) {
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

#[allow(clippy::too_many_arguments)]
pub(super) fn handle_list_members(
    acc: &AccountState,
    keys: &AccountKeyBundle,
    client: &SupabaseClient,
    token: &str,
    store: &mut LocalStore,
    sid: &str,
    now: i64,
) -> String {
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
    let mrows = settle_owned_list(acc, keys, client, token, store, sid, &pin, now, true);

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
            let row = mrows
                .iter()
                .find(|r| r.get("user_id").and_then(|v| v.as_str()) == Some(mid));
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
            &format!(
                "/rest/v1/noticas_list_handover_requests?list_id=eq.{sid}&select=list_id,from_owner,to_user,epoch,expires_at,accepted_at,declined_at"
            ),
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

#[allow(clippy::too_many_arguments)]
pub(super) fn handle_remove_list_member(
    dir: &Path,
    acc: &AccountState,
    ws_key: &[u8; 32],
    keys: &AccountKeyBundle,
    client: &SupabaseClient,
    token: &str,
    store: &mut LocalStore,
    sid: &str,
    member_id: &str,
    now: i64,
) -> String {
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
        .and_then(|arr| {
            arr.iter()
                .find(|m| m.get("id").and_then(|v| v.as_str()) == Some(member_id))
        })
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
    } else if let Err(e) = rotate_shared_list_key(
        acc,
        keys,
        client,
        token,
        store,
        sid,
        &[member_id.to_string()],
        now,
    ) {
        return err_json(&e);
    }
    sync_and_return_board(dir, acc, ws_key, client, token, store, &[])
}

#[allow(clippy::too_many_arguments)]
pub(super) fn handle_share_category(
    dir: &Path,
    acc: &AccountState,
    ws_key: &[u8; 32],
    keys: &AccountKeyBundle,
    client: &SupabaseClient,
    token: &str,
    store: &mut LocalStore,
    cat_id: &str,
    email: &str,
    now: i64,
) -> String {
    let email = email.trim();
    let Some(ci) = store.workspace.categories.iter().position(|c| c.id == cat_id) else {
        return err_json("Category not found.");
    };
    let orig_cat = store.workspace.categories[ci].clone();
    if let Some(existing_sc) = orig_cat.shared_category_id.clone() {
        if !email.is_empty() {
            match invite_to_category_helper(acc, keys, client, token, store, &existing_sc, email, now)
            {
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
            if client
                .rpc(
                    token,
                    "noticas_delete_shared_category",
                    &json!({ "p_id": sc_id }),
                )
                .is_ok()
            {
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
                if client
                    .rpc(
                        token,
                        "noticas_delete_shared_category",
                        &json!({ "p_id": sc_id }),
                    )
                    .is_ok()
                {
                    for csid in &created_sids {
                        empty_image_folder(client, token, csid);
                    }
                }
                return err_json("Could not save shared category; another change conflicted.");
            }
            Err(e) => {
                if client
                    .rpc(
                        token,
                        "noticas_delete_shared_category",
                        &json!({ "p_id": sc_id }),
                    )
                    .is_ok()
                {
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
        match invite_to_category_helper(acc, keys, client, token, store, &sc_id, email, now) {
            Ok(st) => invite_status = st,
            Err(e) => {
                let deleted = client
                    .rpc(
                        token,
                        "noticas_delete_shared_category",
                        &json!({ "p_id": sc_id }),
                    )
                    .is_ok();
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

#[allow(clippy::too_many_arguments)]
pub(super) fn handle_invite_category(
    dir: &Path,
    acc: &AccountState,
    ws_key: &[u8; 32],
    keys: &AccountKeyBundle,
    client: &SupabaseClient,
    token: &str,
    store: &mut LocalStore,
    sc_id: &str,
    email: &str,
    now: i64,
) -> String {
    match invite_to_category_helper(acc, keys, client, token, store, sc_id, email, now) {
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

#[allow(clippy::too_many_arguments)]
pub(super) fn handle_category_members(
    acc: &AccountState,
    keys: &AccountKeyBundle,
    client: &SupabaseClient,
    token: &str,
    store: &mut LocalStore,
    sc_id: &str,
    now: i64,
) -> String {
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
            .rpc(
                token,
                "noticas_category_owner_email",
                &json!({ "p_category_id": sc_id }),
            )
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
                let _ = invite_to_category_helper(acc, keys, client, token, store, sc_id, em, now);
            }
        }
    }
    let mrows = match client.rest_get(
        token,
        &format!(
            "/rest/v1/noticas_category_members?category_id=eq.{sc_id}&select=user_id,accepted_at"
        ),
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
            let row = mrows
                .iter()
                .find(|r| r.get("user_id").and_then(|v| v.as_str()) == Some(mid));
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

#[allow(clippy::too_many_arguments)]
pub(super) fn handle_remove_category_member(
    dir: &Path,
    acc: &AccountState,
    ws_key: &[u8; 32],
    keys: &AccountKeyBundle,
    client: &SupabaseClient,
    token: &str,
    store: &mut LocalStore,
    sc_id: &str,
    member_id: &str,
    now: i64,
) -> String {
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
        .and_then(|arr| {
            arr.iter()
                .find(|m| m.get("id").and_then(|v| v.as_str()) == Some(member_id))
        })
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
        keys,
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
