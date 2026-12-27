use crate::unicode_tables::{
    is_emoji_modifier, is_extended_pictographic, is_js_whitespace, is_regional_indicator, js_trim,
};
use unicode_normalization::UnicodeNormalization;
use unicode_segmentation::UnicodeSegmentation;

pub fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// Slices `text` at a grapheme cluster boundary whose cumulative UTF-16 length is `<= limit` (matching `model.js:safeCut`).
pub fn safe_cut_utf16(text: &str, limit: usize) -> usize {
    let total = utf16_len(text);
    if total <= limit {
        return total;
    }
    let mut end = 0usize;
    let mut pos = 0usize;
    for g in text.graphemes(true) {
        let next = pos + utf16_len(g);
        if next > limit {
            break;
        }
        end = next;
        pos = next;
    }
    if end > 0 {
        return end;
    }
    // Fallback: avoid splitting a UTF-16 surrogate pair
    let units: Vec<u16> = text.encode_utf16().collect();
    if limit > 0 && limit <= units.len() && (0xD800..=0xDBFF).contains(&units[limit - 1]) {
        limit - 1
    } else {
        limit.min(units.len())
    }
}

pub fn slice_utf16(text: &str, start_u16: usize, end_u16: usize) -> String {
    let units: Vec<u16> = text.encode_utf16().collect();
    let s = start_u16.min(units.len());
    let e = end_u16.min(units.len()).max(s);
    String::from_utf16_lossy(&units[s..e])
}

pub fn truncate_utf16(text: &str, limit: usize) -> String {
    if utf16_len(text) <= limit {
        return text.to_string();
    }
    let cut = safe_cut_utf16(text, limit);
    slice_utf16(text, 0, cut)
}

pub fn one_line(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let chars: Vec<char> = text.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let mut j = i;
        let mut has_newline = false;
        while j < chars.len() && is_js_whitespace(chars[j]) {
            if chars[j] == '\r' || chars[j] == '\n' {
                has_newline = true;
            }
            j += 1;
        }
        if has_newline {
            out.push(' ');
            i = j;
        } else {
            out.push(chars[i]);
            i += 1;
        }
    }
    js_trim(&out).to_string()
}

fn match_emoji_unit(chars: &[char], idx: usize) -> Option<usize> {
    let n = chars.len();
    if idx >= n {
        return None;
    }
    let c = chars[idx];
    // 1. \p{RI}+
    if is_regional_indicator(c) {
        let mut j = idx + 1;
        while j < n && is_regional_indicator(chars[j]) {
            j += 1;
        }
        return Some(j);
    }
    // 2. [#*0-9]\uFE0F?\u20E3
    if matches!(c, '#' | '*' | '0'..='9') {
        let mut j = idx + 1;
        if j < n && chars[j] == '\u{FE0F}' {
            j += 1;
        }
        if j < n && chars[j] == '\u{20E3}' {
            return Some(j + 1);
        }
    }
    // 3. (?:(?![©®™])\p{Extended_Pictographic}|[©®™]\uFE0F)(?:[\uFE0E\uFE0F]|\p{Emoji_Modifier}|[\u{E0020}-\u{E007E}]+\u{E007F})*
    let mut j = if matches!(c, '\u{00A9}' | '\u{00AE}' | '\u{2122}') {
        if idx + 1 < n && chars[idx + 1] == '\u{FE0F}' {
            idx + 2
        } else {
            return None;
        }
    } else if is_extended_pictographic(c) {
        idx + 1
    } else {
        return None;
    };

    loop {
        if j < n && (chars[j] == '\u{FE0E}' || chars[j] == '\u{FE0F}' || is_emoji_modifier(chars[j])) {
            j += 1;
            continue;
        }
        if j < n && ('\u{E0020}'..='\u{E007E}').contains(&chars[j]) {
            let mut k = j;
            while k < n && ('\u{E0020}'..='\u{E007E}').contains(&chars[k]) {
                k += 1;
            }
            if k < n && chars[k] == '\u{E007F}' {
                j = k + 1;
                continue;
            }
        }
        break;
    }
    Some(j)
}

/// Exact port of `packages/core/src/model.js:stripEmojis`.
pub fn strip_emojis(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let n = chars.len();
    let mut stripped = String::with_capacity(text.len());
    let mut i = 0;
    while i < n {
        if let Some(mut j) = match_emoji_unit(&chars, i) {
            // Consume ZWJ chains: (?:\u200D<emoji_unit>)*
            while j < n && chars[j] == '\u{200D}' {
                if let Some(next_j) = match_emoji_unit(&chars, j + 1) {
                    j = next_j;
                } else {
                    break;
                }
            }
            i = j;
        } else if matches!(chars[i], '\u{FE0E}' | '\u{FE0F}' | '\u{200D}') {
            i += 1;
        } else {
            stripped.push(chars[i]);
            i += 1;
        }
    }
    // Collapse whitespace runs to single ASCII space & trim
    let mut out = String::with_capacity(stripped.len());
    let mut in_space = false;
    for c in js_trim(&stripped).chars() {
        if is_js_whitespace(c) {
            if !in_space {
                out.push(' ');
                in_space = true;
            }
        } else {
            out.push(c);
            in_space = false;
        }
    }
    out
}

pub fn has_list_title_text(name: &str) -> bool {
    !strip_emojis(name).is_empty()
}

pub fn normalize_search_query(query: &str) -> String {
    let term: String = js_trim(query).nfc().collect();
    if term.graphemes(true).count() < 2 {
        String::new()
    } else {
        term
    }
}
