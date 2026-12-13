use crate::crypto::base64url;
use rand_core::{OsRng, RngCore};
use serde::{Deserialize, Serialize};

pub const STARTER_IMAGE_BYTES: &[u8] = include_bytes!("../../../packages/core/src/starter-daisies.jpg");
pub const STARTER_IMAGE_WIDTH: u32 = 600;
pub const STARTER_IMAGE_HEIGHT: u32 = 901;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImageRef {
    pub id: String,
    pub key: String,
    pub width: u32,
    pub height: u32,
}

/// Deterministic PRNG matching `packages/core/src/seeded.js` (`cyrb128` + `sfc32` over UTF-16 code units).
pub struct SeededWords {
    a: u32,
    b: u32,
    c: u32,
    d: u32,
}

impl SeededWords {
    pub fn new(text: &str) -> Self {
        let mut h1: u32 = 1779033703;
        let mut h2: u32 = 3144134277;
        let mut h3: u32 = 1013904242;
        let mut h4: u32 = 2773480762;
        for code in text.encode_utf16() {
            let code = code as u32;
            h1 = h2 ^ (h1 ^ code).wrapping_mul(597399067);
            h2 = h3 ^ (h2 ^ code).wrapping_mul(2869860233);
            h3 = h4 ^ (h3 ^ code).wrapping_mul(951274213);
            h4 = h1 ^ (h4 ^ code).wrapping_mul(2716044179);
        }
        let a = (h3 ^ (h1 >> 18)).wrapping_mul(597399067);
        let b = (h4 ^ (h2 >> 22)).wrapping_mul(2869860233);
        let c = (h1 ^ (h3 >> 17)).wrapping_mul(951274213);
        let d = (h2 ^ (h4 >> 19)).wrapping_mul(2716044179);
        Self { a, b, c, d }
    }

    pub fn next_word(&mut self) -> String {
        let sum = self.a.wrapping_add(self.b).wrapping_add(self.d);
        self.d = self.d.wrapping_add(1);
        self.a = self.b ^ (self.b >> 9);
        self.b = self.c.wrapping_add(self.c << 3);
        self.c = self.c.rotate_left(21).wrapping_add(sum);
        format!("{sum:08x}")
    }

    pub fn next_uuid(&mut self) -> String {
        let hex = format!(
            "{}{}{}{}",
            self.next_word(),
            self.next_word(),
            self.next_word(),
            self.next_word()
        );
        let nib = u8::from_str_radix(&hex[16..17], 16).unwrap_or(0) & 3;
        let variant = match nib {
            0 => '8',
            1 => '9',
            2 => 'a',
            _ => 'b',
        };
        format!(
            "{}-{}-4{}-{}{}-{}",
            &hex[0..8],
            &hex[8..12],
            &hex[13..16],
            variant,
            &hex[17..20],
            &hex[20..32]
        )
    }
}

pub fn random_uuid() -> String {
    let mut b = [0u8; 16];
    OsRng.fill_bytes(&mut b);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    format_uuid_bytes(&b)
}

pub fn format_uuid_bytes(b: &[u8; 16]) -> String {
    format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]
    )
}

pub fn starter_image_key_for(id: &str) -> String {
    let mut gen = SeededWords::new(&format!("noticas.starter-image.key.v1:{id}"));
    let mut bytes = [0u8; 32];
    for i in 0..8 {
        let word = gen.next_word();
        for j in 0..4 {
            bytes[i * 4 + j] = u8::from_str_radix(&word[j * 2..j * 2 + 2], 16).unwrap_or(0);
        }
    }
    base64url(&bytes)
}

pub fn starter_image(owner: Option<&str>) -> ImageRef {
    let seed_owner = match owner {
        Some(s) if !s.is_empty() => s,
        _ => "local",
    };
    let mut gen = SeededWords::new(&format!("noticas.starter-image.v1:{seed_owner}"));
    let id = gen.next_uuid();
    let key = starter_image_key_for(&id);
    ImageRef {
        id,
        key,
        width: STARTER_IMAGE_WIDTH,
        height: STARTER_IMAGE_HEIGHT,
    }
}

pub fn is_starter_image(image: &ImageRef) -> bool {
    image.width == STARTER_IMAGE_WIDTH
        && image.height == STARTER_IMAGE_HEIGHT
        && image.key == starter_image_key_for(&image.id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn starter_image_golden_vectors() {
        let local = starter_image(None);
        assert_eq!(local.id, "b6ffc471-f01c-4cd4-bf95-ed551a4c6210");
        assert_eq!(local.key, "QKlJi3GU7uWZ1SUvvX5iT3DXDssBe243JHAysYa6-Cc");
        assert!(is_starter_image(&local));

        let owner = starter_image(Some("test-owner"));
        assert_eq!(owner.id, "5bb9080f-71aa-4a85-ab95-abfa9dfc067d");
        assert_eq!(owner.key, "TSlDkFxO5Uz3sydECz0PrNhuby5TekV_VNJjMaqo3KQ");
        assert!(is_starter_image(&owner));
    }
}
