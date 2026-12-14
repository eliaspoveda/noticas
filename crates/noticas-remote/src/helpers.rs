use crate::client::{HttpError, SupabaseClient};
use crate::wire::CasSaveResult;
use noticas_core::crypto::{open_account_private_key, open_signing_private_key};
use noticas_core::shared_crypto::{open_list_grant, GrantKind, GrantSubject};
use p256::SecretKey;
use serde_json::{json, Value};
use zeroize::Zeroizing;

pub struct AccountKeyBundle {
    pub public_key: String,
    pub private_key: SecretKey,
    pub signing_public_key: String,
    pub signing_key: SecretKey,
}

pub fn open_account_key_bundle_from_session(
    session: &Value,
    ws_key: &[u8; 32],
) -> Result<AccountKeyBundle, String> {
    let meta = session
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

/// Milliseconds since 1970 of a timestamp as Postgres sends it, such as `2026-12-13T14:20:00.123456+00:00`.
pub fn timestamp_ms(t: &str) -> Option<i64> {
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
            let om = if b.get(i + 3) == Some(&b':') {
                num(i + 4, 2)?
            } else {
                num(i + 3, 2).unwrap_or(0)
            };
            let m = oh * 60 + om;
            if *sign == b'-' {
                -m
            } else {
                m
            }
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

pub fn check_cas_rpc(res: Result<Value, HttpError>) -> Result<CasSaveResult, HttpError> {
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

pub fn is_retryable_rotation_error(e: &HttpError) -> bool {
    matches!(e, HttpError::Status { body, .. } if body.contains("NS001"))
}

pub fn is_category_limit_error(e: &HttpError) -> bool {
    matches!(e, HttpError::Status { body, .. } if body.contains("NL007"))
}

pub fn is_not_allowed_error(err: &HttpError) -> bool {
    if let Some(j) = err.json_body() {
        if j.get("code").and_then(|v| v.as_str()) == Some("42501") {
            return true;
        }
    }
    false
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

pub struct MemberIdentity<'a> {
    pub user_id: &'a str,
    pub public_key: &'a str,
    pub private_key: &'a SecretKey,
}

pub struct ListGrantOpen<'a> {
    pub list_id: &'a str,
    pub pin: &'a Value,
    pub fallback_epoch: i64,
}

pub struct CategoryGrantOpen<'a> {
    pub category_id: &'a str,
    pub owner_id: &'a str,
    pub signing_key: &'a str,
    pub floor: i64,
    pub fallback_epoch: i64,
}

pub fn open_list_grant_from_row(
    member: &MemberIdentity<'_>,
    grant: &ListGrantOpen<'_>,
    mrow: &Value,
) -> Option<(Zeroizing<[u8; 32]>, i64, String)> {
    let g_epoch = mrow
        .get("epoch")
        .and_then(|v| v.as_i64())
        .unwrap_or(grant.fallback_epoch);
    let role = mrow.get("role").and_then(|v| v.as_str()).unwrap_or("editor");
    let wk = mrow.get("wrapped_key").and_then(|v| v.as_str()).unwrap_or("");
    let sig = mrow.get("signature").and_then(|v| v.as_str()).unwrap_or("");
    let floor = grant.pin.get("epoch").and_then(|v| v.as_i64()).unwrap_or(1);

    let handed = grant.pin.get("handedOver");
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
            grant.pin.get("owner").and_then(|v| v.as_str()).unwrap_or(""),
            grant
                .pin
                .get("signingKey")
                .and_then(|v| v.as_str())
                .unwrap_or(""),
        )
    };

    let subj = GrantSubject {
        list_id: grant.list_id,
        epoch: g_epoch,
        owner_id: signer_owner,
        recipient_id: member.user_id,
        recipient_public_key: member.public_key,
        role,
        kind: GrantKind::List,
    };
    open_list_grant(member.private_key, signer_key, wk, sig, floor, &subj).ok()
}

pub fn open_category_grant_from_row(
    member: &MemberIdentity<'_>,
    grant: &CategoryGrantOpen<'_>,
    mrow: &Value,
) -> Option<(Zeroizing<[u8; 32]>, i64, String)> {
    let g_epoch = mrow
        .get("epoch")
        .and_then(|v| v.as_i64())
        .unwrap_or(grant.fallback_epoch);
    let role = mrow.get("role").and_then(|v| v.as_str()).unwrap_or("editor");
    let wk = mrow.get("wrapped_key").and_then(|v| v.as_str()).unwrap_or("");
    let sig = mrow.get("signature").and_then(|v| v.as_str()).unwrap_or("");
    open_list_grant(
        member.private_key,
        grant.signing_key,
        wk,
        sig,
        grant.floor,
        &GrantSubject {
            list_id: grant.category_id,
            epoch: g_epoch,
            owner_id: grant.owner_id,
            recipient_id: member.user_id,
            recipient_public_key: member.public_key,
            role,
            kind: GrantKind::Category,
        },
    )
    .ok()
}

pub fn open_member_list_grant(
    client: &SupabaseClient,
    token: &str,
    member: &MemberIdentity<'_>,
    grant: &ListGrantOpen<'_>,
    auto_accept: bool,
) -> Option<(Zeroizing<[u8; 32]>, i64, String)> {
    let grant_q = format!(
        "/rest/v1/noticas_list_members?list_id=eq.{}&user_id=eq.{}&select=list_id,user_id,epoch,role,wrapped_key,signature,accepted_at",
        grant.list_id, member.user_id
    );
    let Value::Array(grows) = client.rest_get(token, &grant_q).ok()? else {
        return None;
    };
    let grow = grows.first()?;
    let opened = open_list_grant_from_row(member, grant, grow)?;
    if auto_accept && grow.get("accepted_at").is_none_or(|v| v.is_null()) {
        let _ = client.rpc(
            token,
            "noticas_respond_to_invite",
            &json!({ "p_list_id": grant.list_id, "p_accept": true }),
        );
    }
    Some(opened)
}

pub fn open_member_category_grant(
    client: &SupabaseClient,
    token: &str,
    member: &MemberIdentity<'_>,
    grant: &CategoryGrantOpen<'_>,
    auto_accept: bool,
) -> Option<(Zeroizing<[u8; 32]>, i64, String)> {
    let mrow_q = format!(
        "/rest/v1/noticas_category_members?category_id=eq.{}&user_id=eq.{}&select=category_id,user_id,epoch,role,wrapped_key,signature,accepted_at",
        grant.category_id, member.user_id
    );
    let Value::Array(mrows) = client.rest_get(token, &mrow_q).ok()? else {
        return None;
    };
    let mrow = mrows.first()?;
    let opened = open_category_grant_from_row(member, grant, mrow)?;
    if auto_accept && mrow.get("accepted_at").is_none_or(|v| v.is_null()) {
        let _ = client.rpc(
            token,
            "noticas_respond_to_category_invite",
            &json!({ "p_category_id": grant.category_id, "p_accept": true }),
        );
    }
    Some(opened)
}
