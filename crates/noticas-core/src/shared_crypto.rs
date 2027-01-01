use crate::crypto::{
    aes_gcm_decrypt, aes_gcm_encrypt, base64url, from_base64url, import_p256_public_key,
    is_account_public_key, is_b64url_chars, is_newer_version, is_uuid_lower, maybe_gunzip,
    maybe_gzip, parse_envelope_version, parse_generation, random_iv, ENVELOPE_VERSION,
    GZIP_DECOMPRESS_HEADROOM, MAX_WORKSPACE_GENERATION,
};
use crate::error::{CoreError, CoreResult, WorkspaceLimitDetail};
use crate::seeded::format_uuid_bytes;
use hkdf::Hkdf;
use p256::ecdh::diffie_hellman;
use p256::ecdsa::signature::{Signer, Verifier};
use p256::ecdsa::{Signature, SigningKey, VerifyingKey};
use p256::elliptic_curve::sec1::ToEncodedPoint;
use p256::{PublicKey, SecretKey};
use rand_core::{OsRng, RngCore};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

pub const MAX_LIST_EPOCH: i64 = 2_147_483_647;
pub const MAX_SHARED_LIST_CIPHERTEXT_BYTES: usize = 512 * 1024;
pub const MAX_SHARED_LIST_BYTES: usize =
    ((MAX_SHARED_LIST_CIPHERTEXT_BYTES - (3 + 15 + 1 + 16 + 1)) * 3) / 4 - 16;
pub const MAX_SHARED_CATEGORY_BYTES: usize = 64 * 1024;
pub const MAX_HANDOVER_BYTES: usize = 32768;
pub const MAX_HANDOVER_MEMBERS: usize = 20;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GrantKind {
    List,
    Category,
}

impl GrantKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::List => "list",
            Self::Category => "category",
        }
    }

    fn valid_role(self, role: &str) -> bool {
        match self {
            Self::List => matches!(role, "owner" | "editor" | "viewer"),
            Self::Category => matches!(role, "owner" | "editor"),
        }
    }
}

pub fn is_epoch(v: i64) -> bool {
    (1..=MAX_LIST_EPOCH).contains(&v)
}

pub fn is_generation(v: u64) -> bool {
    (1..=MAX_WORKSPACE_GENERATION).contains(&v)
}

pub fn new_list_key(epoch: i64) -> CoreResult<(Zeroizing<[u8; 32]>, i64)> {
    if !is_epoch(epoch) {
        return Err(CoreError::InvalidInput(
            "Invalid shared list epoch.".to_string(),
        ));
    }
    let mut key = Zeroizing::new([0u8; 32]);
    OsRng.fill_bytes(&mut *key);
    Ok((key, epoch))
}

pub fn export_list_key(key: &[u8; 32]) -> String {
    base64url(key)
}

pub fn import_list_key(text: &str) -> Option<Zeroizing<[u8; 32]>> {
    if text.len() != 43 || !is_b64url_chars(text) {
        return None;
    }
    let bytes = from_base64url(text).ok()?;
    if bytes.len() != 32 {
        return None;
    }
    let mut key = Zeroizing::new([0u8; 32]);
    key.copy_from_slice(&bytes);
    Some(key)
}

pub fn category_list_id(category_id: &str, list_id: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(format!("noticas.category-list.v1:{category_id}:{list_id}").as_bytes());
    let digest = hasher.finalize();
    let mut b = [0u8; 16];
    b.copy_from_slice(&digest[0..16]);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    format_uuid_bytes(&b)
}

fn shared_aad(kind: GrantKind, id: &str, revision: &str, generation: u64, epoch: i64) -> CoreResult<String> {
    if !is_uuid_lower(id) || !is_uuid_lower(revision) || !is_generation(generation) || !is_epoch(epoch) {
        return Err(CoreError::InvalidInput("Invalid shared list.".to_string()));
    }
    Ok(format!(
        "noticas.shared-{}.v1:{id}:{revision}:{generation}:{epoch}",
        kind.as_str()
    ))
}

pub fn encrypt_shared_list(
    key: &[u8; 32],
    list_id: &str,
    revision: &str,
    generation: u64,
    epoch: i64,
    value: &serde_json::Value,
) -> CoreResult<String> {
    let aad = shared_aad(GrantKind::List, list_id, revision, generation, epoch)?;
    let text = serde_json::to_string(value)
        .map_err(|_| CoreError::InvalidInput("Invalid shared list.".to_string()))?;
    if text.len() > MAX_SHARED_LIST_BYTES {
        return Err(CoreError::workspace_limit(
            WorkspaceLimitDetail::shared_list_size(Some(list_id.to_string())),
        ));
    }
    let iv = random_iv();
    let plaintext = maybe_gzip(text.as_bytes());
    let ct = aes_gcm_encrypt(key, &iv, aad.as_bytes(), &plaintext)?;
    Ok(format!(
        "v2.{generation}.{}.{}",
        base64url(&iv),
        base64url(&ct)
    ))
}

pub fn decrypt_shared_list(
    key: &[u8; 32],
    list_id: &str,
    revision: &str,
    epoch: i64,
    ciphertext: &str,
    epoch_floor: i64,
) -> CoreResult<(serde_json::Value, u64)> {
    if !is_epoch(epoch) || !is_epoch(epoch_floor) {
        return Err(CoreError::InvalidInput(
            "Invalid shared list epoch.".to_string(),
        ));
    }
    if epoch < epoch_floor {
        return Err(CoreError::StaleListEpoch);
    }
    if ciphertext.len() > MAX_SHARED_LIST_CIPHERTEXT_BYTES {
        return Err(CoreError::workspace_limit(
            WorkspaceLimitDetail::shared_list_size(Some(list_id.to_string())),
        ));
    }
    let parts: Vec<&str> = ciphertext.split('.').collect();
    if let Some(v) = parts.first().and_then(|p| parse_envelope_version(p)) {
        if is_newer_version(v, ENVELOPE_VERSION) {
            return Err(CoreError::NewerWorkspace);
        }
    }
    if parts.len() != 4 || parts[0] != "v2" {
        return Err(CoreError::InvalidInput(
            "Unrecognized encrypted shared list.".to_string(),
        ));
    }
    let Some(generation) = parse_generation(parts[1]) else {
        return Err(CoreError::InvalidInput(
            "Unrecognized encrypted shared list.".to_string(),
        ));
    };
    if parts[2].len() != 16 || !is_b64url_chars(parts[2]) || !is_b64url_chars(parts[3]) {
        return Err(CoreError::InvalidInput(
            "Unrecognized encrypted shared list.".to_string(),
        ));
    }
    let iv_vec = from_base64url(parts[2])?;
    let iv: [u8; 12] = iv_vec
        .try_into()
        .map_err(|_| CoreError::InvalidInput("Unrecognized encrypted shared list.".to_string()))?;
    let payload = from_base64url(parts[3])?;
    let aad = shared_aad(GrantKind::List, list_id, revision, generation, epoch)?;
    let raw = aes_gcm_decrypt(key, &iv, aad.as_bytes(), &payload)?;
    let plaintext = maybe_gunzip(
        raw,
        MAX_SHARED_LIST_BYTES + GZIP_DECOMPRESS_HEADROOM,
        || CoreError::workspace_limit(WorkspaceLimitDetail::shared_list_size(Some(list_id.to_string()))),
        || CoreError::InvalidSharedList,
    )?;
    let text = String::from_utf8(plaintext).map_err(|_| CoreError::InvalidSharedList)?;
    let val: serde_json::Value =
        serde_json::from_str(&text).map_err(|_| CoreError::InvalidSharedList)?;
    Ok((val, generation))
}

pub fn encrypt_shared_category(
    key: &[u8; 32],
    category_id: &str,
    revision: &str,
    generation: u64,
    epoch: i64,
    content: &serde_json::Value,
) -> CoreResult<String> {
    let aad = shared_aad(GrantKind::Category, category_id, revision, generation, epoch)?;
    let text = serde_json::to_string(content)
        .map_err(|_| CoreError::InvalidInput("Invalid shared category.".to_string()))?;
    if text.len() > MAX_SHARED_CATEGORY_BYTES {
        return Err(CoreError::workspace_limit(
            WorkspaceLimitDetail::shared_category_size(),
        ));
    }
    let iv = random_iv();
    let plaintext = maybe_gzip(text.as_bytes());
    let ct = aes_gcm_encrypt(key, &iv, aad.as_bytes(), &plaintext)?;
    Ok(format!(
        "v2.{generation}.{}.{}",
        base64url(&iv),
        base64url(&ct)
    ))
}

pub fn decrypt_shared_category(
    key: &[u8; 32],
    category_id: &str,
    revision: &str,
    epoch: i64,
    ciphertext: &str,
    epoch_floor: i64,
) -> CoreResult<(serde_json::Value, u64)> {
    if !is_epoch(epoch) || !is_epoch(epoch_floor) {
        return Err(CoreError::InvalidInput(
            "Invalid shared category epoch.".to_string(),
        ));
    }
    if epoch < epoch_floor {
        return Err(CoreError::StaleListEpoch);
    }
    if ciphertext.len() > 2 * MAX_SHARED_CATEGORY_BYTES {
        return Err(CoreError::InvalidSharedList);
    }
    let parts: Vec<&str> = ciphertext.split('.').collect();
    if let Some(v) = parts.first().and_then(|p| parse_envelope_version(p)) {
        if is_newer_version(v, ENVELOPE_VERSION) {
            return Err(CoreError::NewerWorkspace);
        }
    }
    if parts.len() != 4 || parts[0] != "v2" {
        return Err(CoreError::InvalidSharedList);
    }
    let Some(generation) = parse_generation(parts[1]) else {
        return Err(CoreError::InvalidSharedList);
    };
    if parts[2].len() != 16 || !is_b64url_chars(parts[2]) || !is_b64url_chars(parts[3]) {
        return Err(CoreError::InvalidSharedList);
    }
    let iv_vec = from_base64url(parts[2])?;
    let iv: [u8; 12] = iv_vec
        .try_into()
        .map_err(|_| CoreError::InvalidSharedList)?;
    let payload = from_base64url(parts[3])?;
    let aad = shared_aad(GrantKind::Category, category_id, revision, generation, epoch)?;
    let raw = aes_gcm_decrypt(key, &iv, aad.as_bytes(), &payload)?;
    let plaintext = maybe_gunzip(
        raw,
        MAX_SHARED_CATEGORY_BYTES + GZIP_DECOMPRESS_HEADROOM,
        || CoreError::InvalidSharedList,
        || CoreError::InvalidSharedList,
    )?;
    let text = String::from_utf8(plaintext).map_err(|_| CoreError::InvalidSharedList)?;
    let val: serde_json::Value =
        serde_json::from_str(&text).map_err(|_| CoreError::InvalidSharedList)?;
    Ok((val, generation))
}

#[derive(Debug, Clone)]
pub struct GrantSubject<'a> {
    pub list_id: &'a str,
    pub epoch: i64,
    pub owner_id: &'a str,
    pub recipient_id: &'a str,
    pub recipient_public_key: &'a str,
    pub role: &'a str,
    pub kind: GrantKind,
}

fn is_grant_subject(s: &GrantSubject<'_>) -> bool {
    is_uuid_lower(s.list_id)
        && is_epoch(s.epoch)
        && is_uuid_lower(s.owner_id)
        && is_uuid_lower(s.recipient_id)
        && is_account_public_key(s.recipient_public_key)
        && s.kind.valid_role(s.role)
        && (s.role == "owner") == (s.recipient_id == s.owner_id)
}

fn wrapping_context(s: &GrantSubject<'_>, ephemeral_key_b64: &str) -> String {
    format!(
        "noticas.{}-grant.v1:{}:{}:{}:{}:v1.{}",
        s.kind.as_str(),
        s.list_id,
        s.epoch,
        s.recipient_id,
        s.recipient_public_key,
        ephemeral_key_b64
    )
}

fn signed_grant_bytes(s: &GrantSubject<'_>, wrapped_key: &str) -> Vec<u8> {
    format!(
        "noticas.{}-grant.signature.v1\n{}\n{}\n{}\n{}\n{}\n{}\n{}",
        s.kind.as_str(),
        s.list_id,
        s.epoch,
        s.owner_id,
        s.recipient_id,
        s.recipient_public_key,
        s.role,
        wrapped_key
    )
    .into_bytes()
}

fn derive_ecdh_wrapping_key(
    private_key: &SecretKey,
    peer_public: &PublicKey,
    context: &str,
) -> Zeroizing<[u8; 32]> {
    let shared = diffie_hellman(private_key.to_nonzero_scalar(), peer_public.as_affine());
    let hk = Hkdf::<Sha256>::new(Some(&[0u8; 32]), shared.raw_secret_bytes());
    let mut out = Zeroizing::new([0u8; 32]);
    let _ = hk.expand(context.as_bytes(), &mut *out);
    out
}

pub fn sign_p256_sha256(signing_secret: &SecretKey, msg: &[u8]) -> String {
    let signing_key = SigningKey::from(signing_secret);
    let sig: Signature = signing_key.sign(msg);
    format!("v1.{}", base64url(&sig.to_bytes()))
}

pub fn verify_p256_sha256(public_key: &PublicKey, msg: &[u8], signature_str: &str) -> bool {
    let Some(rest) = signature_str.strip_prefix("v1.") else {
        return false;
    };
    if rest.len() != 86 || !is_b64url_chars(rest) {
        return false;
    }
    let Ok(bytes) = from_base64url(rest) else {
        return false;
    };
    let Ok(sig) = Signature::from_slice(&bytes) else {
        return false;
    };
    // CRITICAL: WebCrypto does not normalize ECDSA S to low-S (~50% high-S); normalize before p256 verify!
    let normalized = sig.normalize_s().unwrap_or(sig);
    let verifying_key = VerifyingKey::from(public_key);
    verifying_key.verify(msg, &normalized).is_ok()
}

fn parse_wrapped_key(wrapped_key: &str) -> Option<(&str, &str, &str)> {
    let parts: Vec<&str> = wrapped_key.split('.').collect();
    if parts.len() != 4 || parts[0] != "v1" {
        return None;
    }
    if parts[1].len() != 87
        || !is_b64url_chars(parts[1])
        || parts[2].len() != 16
        || !is_b64url_chars(parts[2])
        || parts[3].len() != 64
        || !is_b64url_chars(parts[3])
    {
        return None;
    }
    Some((parts[1], parts[2], parts[3]))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ListGrant {
    pub wrapped_key: String,
    pub signature: String,
}

pub fn make_list_grant(
    list_key: &[u8; 32],
    signing_secret: &SecretKey,
    subject: &GrantSubject<'_>,
) -> CoreResult<ListGrant> {
    if !is_grant_subject(subject) {
        return Err(CoreError::InvalidInput(
            "Invalid shared list grant.".to_string(),
        ));
    }
    let recipient_pub = import_p256_public_key(subject.recipient_public_key)?;
    let ephemeral = SecretKey::random(&mut OsRng);
    let ephemeral_b64 = base64url(ephemeral.public_key().to_encoded_point(false).as_bytes());
    let context = wrapping_context(subject, &ephemeral_b64);
    let wrap_key = derive_ecdh_wrapping_key(&ephemeral, &recipient_pub, &context);
    let iv = random_iv();
    let wrapped = aes_gcm_encrypt(&wrap_key, &iv, context.as_bytes(), list_key)?;
    let wrapped_key = format!("v1.{ephemeral_b64}.{}.{}", base64url(&iv), base64url(&wrapped));
    let signature = sign_p256_sha256(signing_secret, &signed_grant_bytes(subject, &wrapped_key));
    Ok(ListGrant {
        wrapped_key,
        signature,
    })
}

pub fn verify_list_grant(
    owner_signing_key: &str,
    wrapped_key: &str,
    signature: &str,
    epoch_floor: i64,
    subject: &GrantSubject<'_>,
) -> CoreResult<()> {
    if !is_epoch(epoch_floor) {
        return Err(CoreError::InvalidInput(
            "Invalid shared list epoch.".to_string(),
        ));
    }
    let sig_ok_format = signature
        .strip_prefix("v1.")
        .is_some_and(|r| r.len() == 86 && is_b64url_chars(r));
    if !is_grant_subject(subject) || !sig_ok_format || parse_wrapped_key(wrapped_key).is_none() {
        return Err(CoreError::list_grant_default());
    }
    let key = import_p256_public_key(owner_signing_key)?;
    if !verify_p256_sha256(&key, &signed_grant_bytes(subject, wrapped_key), signature) {
        return Err(CoreError::list_grant_default());
    }
    // Signature verified BEFORE epoch floor check!
    if subject.epoch < epoch_floor {
        return Err(CoreError::StaleListEpoch);
    }
    Ok(())
}

pub fn open_list_grant(
    recipient_private_key: &SecretKey,
    owner_signing_key: &str,
    wrapped_key: &str,
    signature: &str,
    epoch_floor: i64,
    subject: &GrantSubject<'_>,
) -> CoreResult<(Zeroizing<[u8; 32]>, i64, String)> {
    verify_list_grant(owner_signing_key, wrapped_key, signature, epoch_floor, subject)?;
    let (ephemeral_b64, iv_b64, ct_b64) =
        parse_wrapped_key(wrapped_key).ok_or_else(CoreError::list_grant_default)?;
    let context = wrapping_context(subject, ephemeral_b64);
    let unwrap_res = (|| -> CoreResult<Zeroizing<[u8; 32]>> {
        let eph_raw = from_base64url(ephemeral_b64)?;
        let eph_pub = PublicKey::from_sec1_bytes(&eph_raw)
            .map_err(|_| CoreError::list_grant_unwrap())?;
        let wrap_key = derive_ecdh_wrapping_key(recipient_private_key, &eph_pub, &context);
        let iv_vec = from_base64url(iv_b64)?;
        let iv: [u8; 12] = iv_vec
            .try_into()
            .map_err(|_| CoreError::list_grant_unwrap())?;
        let ct = from_base64url(ct_b64)?;
        let raw = Zeroizing::new(aes_gcm_decrypt(&wrap_key, &iv, context.as_bytes(), &ct)?);
        if raw.len() != 32 {
            return Err(CoreError::list_grant_unwrap());
        }
        let mut out = Zeroizing::new([0u8; 32]);
        out.copy_from_slice(&raw);
        Ok(out)
    })();
    let key = unwrap_res.map_err(|_| CoreError::list_grant_unwrap())?;
    Ok((key, subject.epoch, subject.role.to_string()))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HandoverMember {
    pub id: String,
    pub email: String,
    pub role: String,
    #[serde(rename = "publicKey", skip_serializing_if = "Option::is_none")]
    pub public_key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pending: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub emailed: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HandoverPayload {
    pub v: i64,
    pub list: String,
    pub epoch: i64,
    pub from: String,
    pub to: String,
    #[serde(rename = "signingKey")]
    pub signing_key: String,
    #[serde(rename = "expiresAt", skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<i64>,
    #[serde(rename = "challengeHash", skip_serializing_if = "Option::is_none")]
    pub challenge_hash: Option<String>,
    pub members: Vec<HandoverMember>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HandoverOffer {
    pub payload: String,
    pub signature: String,
    pub wrapped_challenge: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HandoverAcceptance {
    pub handover: HandoverPayload,
    pub to_signature: Option<String>,
    pub challenge: Option<String>,
}

const HANDOVER_LIFETIME_MS: i64 = 7 * 86_400_000;

fn is_challenge_b64(s: &str) -> bool {
    s.len() == 43 && is_b64url_chars(s)
}

fn handover_challenge_context(
    list_id: &str,
    epoch: i64,
    from_owner: &str,
    to_owner: &str,
    to_public_key: &str,
    ephemeral_b64: &str,
) -> String {
    format!(
        "noticas.handover-challenge.v1:{list_id}:{epoch}:{from_owner}:{to_owner}:{to_public_key}:v1.{ephemeral_b64}"
    )
}

fn signed_handover_acceptance_bytes(payload: &str, challenge: &str) -> Vec<u8> {
    format!("noticas.list-handover.accept.v1\n{payload}\n{challenge}").into_bytes()
}

fn is_valid_handover_member(m: &HandoverMember) -> bool {
    if m.id.encode_utf16().count() > 400
        || m.email.encode_utf16().count() > 320
        || !matches!(m.role.as_str(), "editor" | "viewer")
    {
        return false;
    }
    match m.pending {
        None => {
            is_uuid_lower(&m.id)
                && m.public_key
                    .as_deref()
                    .is_some_and(is_account_public_key)
        }
        Some(_) => true,
    }
}

fn is_valid_handover(h: &HandoverPayload) -> bool {
    const MAX_SAFE_INT: i64 = 9_007_199_254_740_991;
    let version_ok = match h.v {
        1 => true,
        2 => {
            h.expires_at
                .is_some_and(|e| (1..=MAX_SAFE_INT).contains(&e))
                && h.challenge_hash.as_deref().is_some_and(is_challenge_b64)
        }
        _ => false,
    };
    version_ok
        && is_uuid_lower(&h.list)
        && is_epoch(h.epoch)
        && is_uuid_lower(&h.from)
        && is_uuid_lower(&h.to)
        && h.from != h.to
        && is_account_public_key(&h.signing_key)
        && h.members.len() <= MAX_HANDOVER_MEMBERS
        && h.members.iter().all(is_valid_handover_member)
        && h.members
            .iter()
            .any(|m| m.id == h.to && m.pending.is_none() && m.role == "editor")
}

#[allow(clippy::too_many_arguments)]
pub fn make_list_handover(
    signing_secret: &SecretKey,
    list_id: &str,
    epoch: i64,
    from_owner: &str,
    to_owner: &str,
    to_signing_key: &str,
    members: &[HandoverMember],
    now_ms: i64,
) -> CoreResult<HandoverOffer> {
    let cleaned: Vec<HandoverMember> = members
        .iter()
        .map(|m| {
            if m.pending.is_none() {
                HandoverMember {
                    id: m.id.clone(),
                    email: m.email.clone(),
                    role: m.role.clone(),
                    public_key: m.public_key.clone(),
                    pending: None,
                    emailed: None,
                }
            } else {
                HandoverMember {
                    id: m.id.clone(),
                    email: m.email.clone(),
                    role: m.role.clone(),
                    public_key: None,
                    pending: m.pending,
                    emailed: m.emailed,
                }
            }
        })
        .collect();
    let to_public_key = cleaned
        .iter()
        .find(|m| m.id == to_owner && m.pending.is_none())
        .and_then(|m| m.public_key.as_deref())
        .filter(|k| is_account_public_key(k))
        .map(str::to_string)
        .ok_or_else(|| CoreError::InvalidInput("Invalid shared list handover.".to_string()))?;
    let mut challenge_bytes = Zeroizing::new([0u8; 32]);
    OsRng.fill_bytes(&mut *challenge_bytes);
    let challenge_hash = base64url(&Sha256::digest(*challenge_bytes));
    let expires_at = now_ms.saturating_add(HANDOVER_LIFETIME_MS).max(1);
    let handover = HandoverPayload {
        v: 2,
        list: list_id.to_string(),
        epoch,
        from: from_owner.to_string(),
        to: to_owner.to_string(),
        signing_key: to_signing_key.to_string(),
        expires_at: Some(expires_at),
        challenge_hash: Some(challenge_hash),
        members: cleaned,
    };
    let payload = serde_json::to_string(&handover)
        .map_err(|_| CoreError::InvalidInput("Invalid shared list handover.".to_string()))?;
    if !is_valid_handover(&handover) || payload.len() > MAX_HANDOVER_BYTES {
        return Err(CoreError::InvalidInput(
            "Invalid shared list handover.".to_string(),
        ));
    }
    let recipient_pub = import_p256_public_key(&to_public_key)?;
    let ephemeral = SecretKey::random(&mut OsRng);
    let ephemeral_b64 = base64url(ephemeral.public_key().to_encoded_point(false).as_bytes());
    let context = handover_challenge_context(
        list_id,
        epoch,
        from_owner,
        to_owner,
        &to_public_key,
        &ephemeral_b64,
    );
    let wrap_key = derive_ecdh_wrapping_key(&ephemeral, &recipient_pub, &context);
    let iv = random_iv();
    let wrapped = aes_gcm_encrypt(&wrap_key, &iv, context.as_bytes(), &*challenge_bytes)?;
    let wrapped_challenge = format!("v1.{ephemeral_b64}.{}.{}", base64url(&iv), base64url(&wrapped));
    let signed_bytes = format!("noticas.list-handover.signature.v1\n{payload}");
    let signature = sign_p256_sha256(signing_secret, signed_bytes.as_bytes());
    Ok(HandoverOffer {
        payload,
        signature,
        wrapped_challenge,
    })
}

pub fn open_list_handover_request(
    payload: &str,
    signature: &str,
    list_id: &str,
    from_owner: &str,
    from_signing_key: &str,
) -> CoreResult<HandoverPayload> {
    let sig_ok_format = signature
        .strip_prefix("v1.")
        .is_some_and(|r| r.len() == 86 && is_b64url_chars(r));
    if !sig_ok_format || payload.encode_utf16().count() > MAX_HANDOVER_BYTES {
        return Err(CoreError::list_grant_default());
    }
    let key = import_p256_public_key(from_signing_key)?;
    let signed_bytes = format!("noticas.list-handover.signature.v1\n{payload}");
    if !verify_p256_sha256(&key, signed_bytes.as_bytes(), signature) {
        return Err(CoreError::list_grant_default());
    }
    let raw_val: serde_json::Value =
        serde_json::from_str(payload).map_err(|_| CoreError::list_grant_default())?;
    if raw_val
        .get("members")
        .and_then(|m| m.as_array())
        .is_some_and(|arr| {
            arr.iter()
                .any(|m| m.get("pending").is_some_and(|p| p.is_null()))
        })
    {
        return Err(CoreError::list_grant_default());
    }
    let handover: HandoverPayload =
        serde_json::from_value(raw_val).map_err(|_| CoreError::list_grant_default())?;
    if !is_valid_handover(&handover) || handover.list != list_id || handover.from != from_owner {
        return Err(CoreError::list_grant_default());
    }
    Ok(handover)
}

#[allow(clippy::too_many_arguments)]
pub fn accept_list_handover(
    payload: &str,
    signature: &str,
    wrapped_challenge: Option<&str>,
    list_id: &str,
    from_owner: &str,
    from_signing_key: &str,
    to_owner: &str,
    to_public_key: &str,
    to_signing_public_key: &str,
    recipient_private_key: &SecretKey,
    recipient_signing_key: &SecretKey,
    now_ms: i64,
) -> CoreResult<HandoverAcceptance> {
    let handover =
        open_list_handover_request(payload, signature, list_id, from_owner, from_signing_key)?;
    if handover.to != to_owner || handover.signing_key != to_signing_public_key {
        return Err(CoreError::list_grant_default());
    }
    if handover.v != 2 {
        return Ok(HandoverAcceptance {
            handover,
            to_signature: None,
            challenge: None,
        });
    }
    if handover.expires_at.unwrap_or(0) <= now_ms {
        return Err(CoreError::list_grant_default());
    }
    let wrapped = wrapped_challenge.ok_or_else(CoreError::list_grant_default)?;
    let (ephemeral_b64, iv_b64, ct_b64) =
        parse_wrapped_key(wrapped).ok_or_else(CoreError::list_grant_default)?;
    let context = handover_challenge_context(
        list_id,
        handover.epoch,
        from_owner,
        to_owner,
        to_public_key,
        ephemeral_b64,
    );
    let eph_raw = from_base64url(ephemeral_b64).map_err(|_| CoreError::list_grant_default())?;
    let eph_pub =
        PublicKey::from_sec1_bytes(&eph_raw).map_err(|_| CoreError::list_grant_default())?;
    let wrap_key = derive_ecdh_wrapping_key(recipient_private_key, &eph_pub, &context);
    let iv_vec = from_base64url(iv_b64).map_err(|_| CoreError::list_grant_default())?;
    let iv: [u8; 12] = iv_vec
        .try_into()
        .map_err(|_| CoreError::list_grant_default())?;
    let ct = from_base64url(ct_b64).map_err(|_| CoreError::list_grant_default())?;
    let raw = Zeroizing::new(
        aes_gcm_decrypt(&wrap_key, &iv, context.as_bytes(), &ct)
            .map_err(|_| CoreError::list_grant_default())?,
    );
    if raw.len() != 32 {
        return Err(CoreError::list_grant_default());
    }
    let hash = base64url(&Sha256::digest(&*raw));
    if handover.challenge_hash.as_deref() != Some(hash.as_str()) {
        return Err(CoreError::list_grant_default());
    }
    let challenge = base64url(&raw);
    let to_signature = sign_p256_sha256(
        recipient_signing_key,
        &signed_handover_acceptance_bytes(payload, &challenge),
    );
    Ok(HandoverAcceptance {
        handover,
        to_signature: Some(to_signature),
        challenge: Some(challenge),
    })
}

pub fn open_list_handover(
    payload: &str,
    signature: &str,
    to_signature: Option<&str>,
    challenge: Option<&str>,
    list_id: &str,
    from_owner: &str,
    from_signing_key: &str,
) -> CoreResult<HandoverPayload> {
    let handover =
        open_list_handover_request(payload, signature, list_id, from_owner, from_signing_key)?;
    if handover.v == 2 {
        let to_sig = to_signature.ok_or_else(CoreError::list_grant_default)?;
        let chal = challenge.ok_or_else(CoreError::list_grant_default)?;
        let to_sig_ok = to_sig
            .strip_prefix("v1.")
            .is_some_and(|r| r.len() == 86 && is_b64url_chars(r));
        if !to_sig_ok || !is_challenge_b64(chal) {
            return Err(CoreError::list_grant_default());
        }
        let chal_bytes = from_base64url(chal).map_err(|_| CoreError::list_grant_default())?;
        if chal_bytes.len() != 32 {
            return Err(CoreError::list_grant_default());
        }
        let hash = base64url(&Sha256::digest(&chal_bytes));
        if handover.challenge_hash.as_deref() != Some(hash.as_str()) {
            return Err(CoreError::list_grant_default());
        }
        let heir_key = import_p256_public_key(&handover.signing_key)?;
        if !verify_p256_sha256(
            &heir_key,
            &signed_handover_acceptance_bytes(payload, chal),
            to_sig,
        ) {
            return Err(CoreError::list_grant_default());
        }
    }
    Ok(handover)
}
