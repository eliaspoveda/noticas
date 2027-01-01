use crate::backup::{encode_workspace_data, parse_backup, serialize_backup};
use crate::error::{CoreError, CoreResult, WorkspaceLimitDetail};
use crate::model::Workspace;
use crate::seeded::ImageRef;
use crate::unicode_tables::{
    is_control_char, is_decimal_digit, is_js_whitespace, is_unicode_letter, is_unicode_number,
    js_trim,
};
use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;
use hkdf::Hkdf;
use hmac::Hmac;
use p256::elliptic_curve::sec1::ToEncodedPoint;
use p256::pkcs8::DecodePrivateKey;
use p256::{PublicKey, SecretKey};
use pbkdf2::pbkdf2;
use rand_core::{OsRng, RngCore};
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::sync::atomic::{AtomicI64, Ordering};
use zeroize::{Zeroize, Zeroizing};

pub const ENVELOPE_VERSION: u64 = 2;
pub const MAX_WORKSPACE_BYTES: usize = 1024 * 1024;
pub const GZIP_COMPRESS_THRESHOLD: usize = 512;
pub const GZIP_DECOMPRESS_HEADROOM: usize = 1024;
pub const MAX_WORKSPACE_GENERATION: u64 = 999_999_999_999_999;
pub const MAX_WORKSPACE_CIPHERTEXT_BYTES: usize =
    3 + 15 + 1 + 16 + 1 + ((MAX_WORKSPACE_BYTES + 16) * 4).div_ceil(3);
pub const ACCOUNT_NAME_LIMIT: usize = 50;
pub const ACCOUNT_NAME_DIGITS: usize = 4;

// Exact 36-byte ASN.1 DER PKCS#8 v1 PrivateKeyInfo prefix for NIST P-256 (matching WebCrypto exportKey('pkcs8')).
const P256_PKCS8_PREFIX: [u8; 36] = [
    0x30, 0x81, 0x87, 0x02, 0x01, 0x00, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d,
    0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x04, 0x6d, 0x30,
    0x6b, 0x02, 0x01, 0x01, 0x04, 0x20,
];
const P256_PKCS8_MID: [u8; 5] = [0xa1, 0x44, 0x03, 0x42, 0x00];

pub fn base64url(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

pub fn from_base64url(value: &str) -> CoreResult<Vec<u8>> {
    // Match JS `atob` lenient trailing-bit handling when not explicitly checked, while rejecting invalid chars.
    let engine = base64::engine::GeneralPurpose::new(
        &base64::alphabet::URL_SAFE,
        base64::engine::GeneralPurposeConfig::new()
            .with_decode_padding_mode(base64::engine::DecodePaddingMode::Indifferent)
            .with_decode_allow_trailing_bits(true),
    );
    engine
        .decode(value)
        .map_err(|_| CoreError::Crypto("Invalid base64url encoding.".to_string()))
}

pub fn is_b64url_chars(s: &str) -> bool {
    !s.is_empty()
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

pub fn is_uuid_lower(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() != 36 {
        return false;
    }
    for (i, &c) in b.iter().enumerate() {
        if i == 8 || i == 13 || i == 18 || i == 23 {
            if c != b'-' {
                return false;
            }
        } else if !(c.is_ascii_digit() || (b'a'..=b'f').contains(&c)) {
            return false;
        }
    }
    true
}

pub fn is_account_public_key(value: &str) -> bool {
    match value.strip_prefix("v1.") {
        Some(rest) => rest.len() == 87 && is_b64url_chars(rest),
        None => false,
    }
}

pub fn is_newer_version(version: u64, current: u64) -> bool {
    version > current
}

pub fn parse_envelope_version(part: &str) -> Option<u64> {
    let rest = part.strip_prefix('v')?;
    if rest.is_empty() || rest.len() > 9 {
        return None;
    }
    let bytes = rest.as_bytes();
    if !(b'1'..=b'9').contains(&bytes[0]) || !bytes[1..].iter().all(|b| b.is_ascii_digit()) {
        return None;
    }
    rest.parse::<u64>().ok()
}

pub fn parse_generation(part: &str) -> Option<u64> {
    if part.is_empty() || part.len() > 15 {
        return None;
    }
    let bytes = part.as_bytes();
    if !(b'1'..=b'9').contains(&bytes[0]) || !bytes[1..].iter().all(|b| b.is_ascii_digit()) {
        return None;
    }
    part.parse::<u64>().ok()
}

pub fn normalize_account_email(email: &str) -> String {
    js_trim(email).to_lowercase()
}

/// Validates and normalizes an account display name (matching `workspace-crypto.js:accountName`).
pub fn account_name(value: &str) -> Option<String> {
    let mut normalized = String::with_capacity(value.len());
    let mut in_space = false;
    for c in js_trim(value).chars() {
        if is_js_whitespace(c) {
            if !in_space {
                normalized.push(' ');
                in_space = true;
            }
        } else {
            normalized.push(c);
            in_space = false;
        }
    }
    if normalized.is_empty() {
        return Some(String::new());
    }
    let chars: Vec<char> = normalized.chars().collect();
    if chars.len() > ACCOUNT_NAME_LIMIT {
        return None;
    }
    let mut digits = 0usize;
    for (i, &c) in chars.iter().enumerate() {
        if is_control_char(c) || matches!(c, '@' | '/' | '\\' | ':' | '<' | '>') {
            return None;
        }
        if is_decimal_digit(c) {
            digits += 1;
            if digits > ACCOUNT_NAME_DIGITS {
                return None;
            }
        }
        if c == '.' && i + 2 < chars.len() {
            let c1 = chars[i + 1];
            let c2 = chars[i + 2];
            if (is_unicode_letter(c1) || is_unicode_number(c1))
                && (is_unicode_letter(c2) || is_unicode_number(c2))
            {
                return None;
            }
        }
    }
    Some(normalized)
}

#[derive(Clone)]
pub struct DerivedAccountKeys {
    pub credential: String,
    pub wrapping_key: Zeroizing<[u8; 32]>,
}

impl Drop for DerivedAccountKeys {
    fn drop(&mut self) {
        use zeroize::Zeroize;
        self.credential.zeroize();
    }
}

pub fn derive_account_keys(email: &str, password: &str) -> DerivedAccountKeys {
    let address = normalize_account_email(email);
    let salt = format!("noticas.account.v1:{address}");
    let mut root = Zeroizing::new([0u8; 32]);
    let _ = pbkdf2::<Hmac<Sha256>>(password.as_bytes(), salt.as_bytes(), 600_000, &mut *root);

    let hk = Hkdf::<Sha256>::new(Some(&[0u8; 32]), &*root);
    let mut sign_in = Zeroizing::new([0u8; 32]);
    let _ = hk.expand(b"noticas.account.v1:sign-in", &mut *sign_in);
    let mut wrapping_key = Zeroizing::new([0u8; 32]);
    let _ = hk.expand(b"noticas.account.v1:workspace-key", &mut *wrapping_key);

    DerivedAccountKeys {
        credential: format!("N1!{}", base64url(&*sign_in)),
        wrapping_key,
    }
}

pub fn new_workspace_key() -> Zeroizing<[u8; 32]> {
    let mut key = Zeroizing::new([0u8; 32]);
    OsRng.fill_bytes(&mut *key);
    key
}

pub fn aes_gcm_encrypt(key: &[u8; 32], iv: &[u8; 12], aad: &[u8], plaintext: &[u8]) -> CoreResult<Vec<u8>> {
    let cipher = Aes256Gcm::new_from_slice(key)
        .map_err(|_| CoreError::Crypto("Invalid AES-256-GCM key.".to_string()))?;
    let mut cipher_iv = [0u8; 12];
    cipher_iv.copy_from_slice(iv);
    cipher
        .encrypt(
            &Nonce::from(cipher_iv),
            Payload {
                msg: plaintext,
                aad,
            },
        )
        .map_err(|_| CoreError::Crypto("AES-256-GCM encryption failed.".to_string()))
}

pub fn aes_gcm_decrypt(key: &[u8; 32], iv: &[u8; 12], aad: &[u8], ciphertext: &[u8]) -> CoreResult<Vec<u8>> {
    let cipher = Aes256Gcm::new_from_slice(key)
        .map_err(|_| CoreError::Crypto("Invalid AES-256-GCM key.".to_string()))?;
    let mut cipher_iv = [0u8; 12];
    cipher_iv.copy_from_slice(iv);
    cipher
        .decrypt(
            &Nonce::from(cipher_iv),
            Payload {
                msg: ciphertext,
                aad,
            },
        )
        .map_err(|_| CoreError::Crypto("AES-256-GCM decryption failed.".to_string()))
}

pub fn random_iv() -> [u8; 12] {
    let mut iv = [0u8; 12];
    OsRng.fill_bytes(&mut iv);
    iv
}

pub fn is_gzip(bytes: &[u8]) -> bool {
    bytes.len() >= 2 && bytes[0] == 0x1f && bytes[1] == 0x8b
}

pub fn maybe_gzip(bytes: &[u8]) -> Vec<u8> {
    if bytes.len() < GZIP_COMPRESS_THRESHOLD {
        return bytes.to_vec();
    }
    let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
    if encoder.write_all(bytes).is_err() {
        return bytes.to_vec();
    }
    match encoder.finish() {
        Ok(compressed) if compressed.len() < bytes.len() => compressed,
        _ => bytes.to_vec(),
    }
}

pub fn maybe_gunzip(
    bytes: Vec<u8>,
    max_bytes: usize,
    limit_err: impl FnOnce() -> CoreError,
    corrupt_err: impl FnOnce() -> CoreError,
) -> CoreResult<Vec<u8>> {
    if !is_gzip(&bytes) {
        return Ok(bytes);
    }
    let decoder = GzDecoder::new(bytes.as_slice());
    let mut limited = decoder.take((max_bytes as u64).saturating_add(1));
    let mut out = Vec::new();
    limited.read_to_end(&mut out).map_err(|_| corrupt_err())?;
    if out.len() > max_bytes {
        return Err(limit_err());
    }
    Ok(out)
}

fn workspace_context(owner: &str, revision: &str, generation: u64) -> String {
    format!("noticas.v2:{owner}:{revision}:{generation}")
}

pub fn encrypt_workspace(
    key: &[u8; 32],
    owner: &str,
    revision: &str,
    workspace: &Workspace,
    generation: u64,
) -> CoreResult<String> {
    if !(1..=MAX_WORKSPACE_GENERATION).contains(&generation) {
        return Err(CoreError::InvalidInput(
            "Invalid workspace generation.".to_string(),
        ));
    }
    let serialized = serialize_backup(workspace)?;
    let raw = encode_workspace_data(&serialized)?;
    let plaintext = maybe_gzip(&raw);
    let iv = random_iv();
    let context = workspace_context(owner, revision, generation);
    let ciphertext = aes_gcm_encrypt(key, &iv, context.as_bytes(), &plaintext)?;
    Ok(format!(
        "v2.{generation}.{}.{}",
        base64url(&iv),
        base64url(&ciphertext)
    ))
}

pub fn decrypt_workspace_snapshot(
    key: &[u8; 32],
    owner: &str,
    revision: &str,
    ciphertext: &str,
) -> CoreResult<(Workspace, u64)> {
    if ciphertext.len() > MAX_WORKSPACE_CIPHERTEXT_BYTES {
        return Err(CoreError::workspace_limit(WorkspaceLimitDetail::size()));
    }
    let parts: Vec<&str> = ciphertext.split('.').collect();
    if let Some(v) = parts.first().and_then(|p| parse_envelope_version(p)) {
        if is_newer_version(v, ENVELOPE_VERSION) {
            return Err(CoreError::NewerWorkspace);
        }
    }
    if parts.len() != 4 || parts[0] != "v2" {
        return Err(CoreError::InvalidInput(
            "Unrecognized encrypted workspace.".to_string(),
        ));
    }
    let Some(generation) = parse_generation(parts[1]) else {
        return Err(CoreError::InvalidInput(
            "Unrecognized encrypted workspace.".to_string(),
        ));
    };
    if parts[2].len() != 16 || !is_b64url_chars(parts[2]) || !is_b64url_chars(parts[3]) {
        return Err(CoreError::InvalidInput(
            "Unrecognized encrypted workspace.".to_string(),
        ));
    }
    let iv_vec = from_base64url(parts[2])?;
    let iv: [u8; 12] = iv_vec
        .try_into()
        .map_err(|_| CoreError::InvalidInput("Unrecognized encrypted workspace.".to_string()))?;
    let payload = from_base64url(parts[3])?;
    let context = workspace_context(owner, revision, generation);
    let raw = aes_gcm_decrypt(key, &iv, context.as_bytes(), &payload)?;
    let plaintext = maybe_gunzip(
        raw,
        MAX_WORKSPACE_BYTES + GZIP_DECOMPRESS_HEADROOM,
        || CoreError::workspace_limit(WorkspaceLimitDetail::size()),
        || CoreError::NewerWorkspace,
    )?;

    let text = match String::from_utf8(plaintext) {
        Ok(s) => s,
        Err(_) => return Err(CoreError::NewerWorkspace),
    };
    match parse_backup(&text) {
        Ok(workspace) => Ok((workspace, generation)),
        Err(e @ CoreError::WorkspaceLimit(_)) => Err(e),
        Err(_) => Err(CoreError::NewerWorkspace),
    }
}

/// Encodes a P-256 SecretKey in the exact 138-byte PKCS#8 v1 DER format produced by WebCrypto.
pub fn encode_p256_pkcs8_der(secret: &SecretKey) -> Zeroizing<Vec<u8>> {
    let mut der = Zeroizing::new(Vec::with_capacity(138));
    der.extend_from_slice(&P256_PKCS8_PREFIX);
    let mut scalar = secret.to_bytes();
    der.extend_from_slice(&scalar);
    scalar.zeroize();
    der.extend_from_slice(&P256_PKCS8_MID);
    let pub_point = secret.public_key().to_encoded_point(false);
    der.extend_from_slice(pub_point.as_bytes());
    debug_assert_eq!(der.len(), 138);
    der
}

pub fn decode_p256_pkcs8_der(der: &[u8]) -> CoreResult<SecretKey> {
    if der.len() == 138 && der[0..36] == P256_PKCS8_PREFIX && der[68..73] == P256_PKCS8_MID {
        return SecretKey::from_slice(&der[36..68])
            .map_err(|_| CoreError::Crypto("Invalid P-256 private key.".to_string()));
    }
    SecretKey::from_pkcs8_der(der)
        .map_err(|_| CoreError::Crypto("Invalid P-256 PKCS#8 private key.".to_string()))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SealedKeyPair {
    pub public_key: String,
    pub private_key: String,
}

fn new_p256_key_pair(workspace_key: &[u8; 32], context_prefix: &str) -> CoreResult<SealedKeyPair> {
    let secret = SecretKey::random(&mut OsRng);
    let raw_pub = secret.public_key().to_encoded_point(false);
    let public_key = format!("v1.{}", base64url(raw_pub.as_bytes()));
    let der = encode_p256_pkcs8_der(&secret);
    let iv = random_iv();
    let context = format!("{context_prefix}:{public_key}");
    let sealed = aes_gcm_encrypt(workspace_key, &iv, context.as_bytes(), &der)?;
    Ok(SealedKeyPair {
        public_key,
        private_key: format!("v1.{}.{}", base64url(&iv), base64url(&sealed)),
    })
}

pub fn import_p256_public_key(public_key: &str) -> CoreResult<PublicKey> {
    let Some(rest) = public_key.strip_prefix("v1.") else {
        return Err(CoreError::InvalidInput(
            "Invalid account public key.".to_string(),
        ));
    };
    if rest.len() != 87 || !is_b64url_chars(rest) {
        return Err(CoreError::InvalidInput(
            "Invalid account public key.".to_string(),
        ));
    }
    let raw = from_base64url(rest)?;
    PublicKey::from_sec1_bytes(&raw)
        .map_err(|_| CoreError::InvalidInput("Invalid account public key.".to_string()))
}

fn open_p256_private_key(
    workspace_key: &[u8; 32],
    public_key: &str,
    private_key: &str,
    context_prefix: &str,
) -> CoreResult<SecretKey> {
    if !is_account_public_key(public_key) {
        return Err(CoreError::InvalidInput(
            "Invalid account key pair.".to_string(),
        ));
    }
    let parts: Vec<&str> = private_key.split('.').collect();
    if parts.len() != 3
        || parts[0] != "v1"
        || parts[1].len() != 16
        || !is_b64url_chars(parts[1])
        || !is_b64url_chars(parts[2])
    {
        return Err(CoreError::InvalidInput(
            "Invalid account key pair.".to_string(),
        ));
    }
    let iv_vec = from_base64url(parts[1])?;
    let iv: [u8; 12] = iv_vec
        .try_into()
        .map_err(|_| CoreError::InvalidInput("Invalid account key pair.".to_string()))?;
    let sealed = from_base64url(parts[2])?;
    let context = format!("{context_prefix}:{public_key}");
    let der = Zeroizing::new(aes_gcm_decrypt(
        workspace_key,
        &iv,
        context.as_bytes(),
        &sealed,
    )?);
    decode_p256_pkcs8_der(&der)
}

pub fn new_account_key_pair(workspace_key: &[u8; 32]) -> CoreResult<SealedKeyPair> {
    new_p256_key_pair(workspace_key, "noticas.account-key.v1")
}

pub fn open_account_private_key(
    workspace_key: &[u8; 32],
    public_key: &str,
    private_key: &str,
) -> CoreResult<SecretKey> {
    open_p256_private_key(workspace_key, public_key, private_key, "noticas.account-key.v1")
}

pub fn new_signing_key_pair(workspace_key: &[u8; 32]) -> CoreResult<SealedKeyPair> {
    new_p256_key_pair(workspace_key, "noticas.signing-key.v1")
}

pub fn open_signing_private_key(
    workspace_key: &[u8; 32],
    public_key: &str,
    private_key: &str,
) -> CoreResult<SecretKey> {
    open_p256_private_key(workspace_key, public_key, private_key, "noticas.signing-key.v1")
}

pub fn new_recovery_code() -> String {
    let mut secret = Zeroizing::new([0u8; 32]);
    OsRng.fill_bytes(&mut *secret);
    format!("noticas-recovery-v1.{}", base64url(&*secret))
}

pub fn import_recovery_code(code: &str) -> CoreResult<Zeroizing<[u8; 32]>> {
    let trimmed = js_trim(code);
    let Some(rest) = trimmed.strip_prefix("noticas-recovery-v1.") else {
        return Err(CoreError::InvalidInput(
            "Enter the full Noticas recovery code.".to_string(),
        ));
    };
    if rest.len() != 43 || !is_b64url_chars(rest) {
        return Err(CoreError::InvalidInput(
            "Enter the full Noticas recovery code.".to_string(),
        ));
    }
    let bytes = Zeroizing::new(from_base64url(rest)?);
    if bytes.len() != 32 || base64url(&bytes) != rest {
        return Err(CoreError::InvalidInput(
            "Enter the full Noticas recovery code.".to_string(),
        ));
    }
    let mut out = Zeroizing::new([0u8; 32]);
    out.copy_from_slice(&bytes);
    Ok(out)
}

pub fn seal_workspace_key(
    workspace_key: &[u8; 32],
    wrapping_key: &[u8; 32],
    context: &str,
) -> CoreResult<String> {
    let iv = random_iv();
    let wrapped = aes_gcm_encrypt(wrapping_key, &iv, context.as_bytes(), workspace_key)?;
    Ok(format!("v1.{}.{}", base64url(&iv), base64url(&wrapped)))
}

pub fn open_workspace_key(
    envelope: &str,
    wrapping_key: &[u8; 32],
    context: &str,
) -> CoreResult<Zeroizing<[u8; 32]>> {
    let parts: Vec<&str> = envelope.split('.').collect();
    if parts.len() != 3
        || parts[0] != "v1"
        || parts[1].len() != 16
        || !is_b64url_chars(parts[1])
        || parts[2].len() != 64
        || !is_b64url_chars(parts[2])
    {
        return Err(CoreError::InvalidInput(
            "Invalid encrypted workspace key.".to_string(),
        ));
    }
    let iv_vec = from_base64url(parts[1])?;
    let iv: [u8; 12] = iv_vec
        .try_into()
        .map_err(|_| CoreError::InvalidInput("Invalid encrypted workspace key.".to_string()))?;
    let wrapped = from_base64url(parts[2])?;
    let raw = Zeroizing::new(aes_gcm_decrypt(wrapping_key, &iv, context.as_bytes(), &wrapped)?);
    if raw.len() != 32 {
        return Err(CoreError::InvalidInput(
            "Invalid encrypted workspace key.".to_string(),
        ));
    }
    let mut out = Zeroizing::new([0u8; 32]);
    out.copy_from_slice(&raw);
    Ok(out)
}

pub fn encrypt_image(image: &ImageRef, plaintext: &[u8]) -> CoreResult<Vec<u8>> {
    let key_vec = Zeroizing::new(from_base64url(&image.key)?);
    if key_vec.len() != 32 {
        return Err(CoreError::InvalidInput("Invalid image key.".to_string()));
    }
    let mut key = Zeroizing::new([0u8; 32]);
    key.copy_from_slice(&key_vec);
    let iv = random_iv();
    let aad = format!("noticas.image.v1:{}", image.id);
    let ct = aes_gcm_encrypt(&key, &iv, aad.as_bytes(), plaintext)?;
    let mut out = Vec::with_capacity(12 + ct.len());
    out.extend_from_slice(&iv);
    out.extend_from_slice(&ct);
    Ok(out)
}

pub fn decrypt_image(image: &ImageRef, encrypted: &[u8]) -> CoreResult<Vec<u8>> {
    if encrypted.len() <= 28 {
        return Err(CoreError::InvalidInput(
            "Unrecognized encrypted image.".to_string(),
        ));
    }
    let key_vec = Zeroizing::new(from_base64url(&image.key)?);
    if key_vec.len() != 32 {
        return Err(CoreError::InvalidInput("Invalid image key.".to_string()));
    }
    let mut key = Zeroizing::new([0u8; 32]);
    key.copy_from_slice(&key_vec);
    let Some((iv_slice, ct_slice)) = encrypted.split_at_checked(12) else {
        return Err(CoreError::InvalidInput(
            "Unrecognized encrypted image.".to_string(),
        ));
    };
    let mut iv = [0u8; 12];
    iv.copy_from_slice(iv_slice);
    let aad = format!("noticas.image.v1:{}", image.id);
    aes_gcm_decrypt(&key, &iv, aad.as_bytes(), ct_slice)
}

pub fn reminder_entry_id(task_id: &str, date: &str, time: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(format!("noticas.reminder.v1:{task_id}@{date}T{time}").as_bytes());
    base64url(&hasher.finalize())
}

pub fn seal_reminder(
    workspace_key: &[u8; 32],
    owner: &str,
    entry_id: &str,
    due_ms: i64,
    payload_json: &[u8],
) -> CoreResult<String> {
    let iv = random_iv();
    let aad = format!("noticas.reminder.v1:{owner}:{entry_id}:{due_ms}");
    let ct = aes_gcm_encrypt(workspace_key, &iv, aad.as_bytes(), payload_json)?;
    Ok(format!("v1.{}.{}", base64url(&iv), base64url(&ct)))
}

// Trusted time (matching `packages/core/src/trusted-time.js`).
static LATEST_SERVER_TIME_MS: AtomicI64 = AtomicI64::new(i64::MAX);
static EARLIEST_SERVER_TIME_MS: AtomicI64 = AtomicI64::new(0);

pub fn reset_trusted_time() {
    LATEST_SERVER_TIME_MS.store(i64::MAX, Ordering::SeqCst);
    EARLIEST_SERVER_TIME_MS.store(0, Ordering::SeqCst);
}

fn update_max_atomic(slot: &AtomicI64, val: i64, sentinel: i64) {
    let mut cur = slot.load(Ordering::SeqCst);
    loop {
        let next = if cur == sentinel { val } else { cur.max(val) };
        match slot.compare_exchange(cur, next, Ordering::SeqCst, Ordering::SeqCst) {
            Ok(_) => break,
            Err(actual) => cur = actual,
        }
    }
}

pub fn trust_session_token(jwt: &str) {
    let mut parts = jwt.split('.');
    let _header = parts.next();
    let Some(payload) = parts.next() else {
        return;
    };
    let Ok(bytes) = from_base64url(payload) else {
        return;
    };
    let Ok(val) = serde_json::from_slice::<serde_json::Value>(&bytes) else {
        return;
    };
    let exp = val.get("exp").and_then(|v| v.as_i64()).filter(|&e| e > 0);
    if let Some(exp_sec) = exp {
        update_max_atomic(&LATEST_SERVER_TIME_MS, exp_sec.saturating_mul(1000), i64::MAX);
    }
    let iat = val.get("iat").and_then(|v| v.as_i64()).filter(|&i| i > 0);
    let issued = iat.or_else(|| exp.filter(|&e| e > 3600).map(|e| e - 3600));
    if let Some(issued_sec) = issued {
        update_max_atomic(&EARLIEST_SERVER_TIME_MS, issued_sec.saturating_mul(1000), 0);
    }
}

pub fn trust_saved_session(raw_session_json: Option<&str>) {
    let Some(raw) = raw_session_json else {
        return;
    };
    if let Ok(val) = serde_json::from_str::<serde_json::Value>(raw) {
        if let Some(token) = val.get("access_token").and_then(|v| v.as_str()) {
            trust_session_token(token);
        }
    }
}

pub fn trusted_time(now_ms: i64) -> i64 {
    let latest = LATEST_SERVER_TIME_MS.load(Ordering::SeqCst);
    now_ms.min(latest)
}

pub fn trusted_stamp(now_ms: i64) -> i64 {
    let earliest = EARLIEST_SERVER_TIME_MS.load(Ordering::SeqCst);
    now_ms.max(earliest)
}

#[cfg(test)]
mod trusted_time_tests {
    use super::*;

    #[test]
    fn trusted_stamp_guards_against_backward_clock_skew() {
        reset_trusted_time();
        let issued_sec = 1_800_000_000i64;
        let payload = base64url(
            serde_json::json!({ "sub": "u", "iat": issued_sec, "exp": issued_sec + 3600 })
                .to_string()
                .as_bytes(),
        );
        trust_session_token(&format!("a.{payload}.c"));
        let skew_behind = (issued_sec - 40 * 86_400) * 1000;
        assert_eq!(trusted_time(skew_behind), skew_behind);
        assert_eq!(trusted_stamp(skew_behind), issued_sec * 1000);
        let normal = (issued_sec + 1000) * 1000;
        assert_eq!(trusted_stamp(normal), normal);
        reset_trusted_time();
    }
}
