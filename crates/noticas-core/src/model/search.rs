use super::text::{normalize_search_query, utf16_len};
use super::types::Workspace;
use crate::unicode_tables::is_js_whitespace;
use serde::{Deserialize, Serialize};
use unicode_normalization::UnicodeNormalization;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SearchHit {
    pub category_id: String,
    pub list_id: String,
    pub task_id: String,
    pub rank: u8,
    pub title: String,
    pub excerpt: String,
    pub title_matches: Vec<(usize, usize)>,
    pub excerpt_matches: Vec<(usize, usize)>,
}

#[inline]
fn is_combining_diacritic(c: char) -> bool {
    matches!(
        c as u32,
        0x0300..=0x036F | 0x1AB0..=0x1AFF | 0x1DC0..=0x1DFF | 0x20D0..=0x20FF | 0xFE20..=0xFE2F
    )
}

fn fold_accents_lower(s: &str) -> String {
    if s.is_ascii() {
        return s.to_ascii_lowercase();
    }
    let mut out = String::with_capacity(s.len());
    for c in s.nfd() {
        if !is_combining_diacritic(c) {
            for lc in c.to_lowercase() {
                out.push(lc);
            }
        }
    }
    out
}

struct FoldedSearchText {
    lower: String,
    chars: Vec<char>,
    orig_starts: Vec<usize>,
    orig_ends: Vec<usize>,
}

fn fold_search_text(nfc: &str) -> FoldedSearchText {
    if nfc.is_ascii() {
        let lower = nfc.to_ascii_lowercase();
        let chars: Vec<char> = lower.chars().collect();
        let orig_starts: Vec<usize> = (0..chars.len()).collect();
        let orig_ends: Vec<usize> = (1..=chars.len()).collect();
        return FoldedSearchText {
            lower,
            chars,
            orig_starts,
            orig_ends,
        };
    }
    let mut lower = String::with_capacity(nfc.len());
    let mut chars = Vec::with_capacity(nfc.len());
    let mut orig_starts = Vec::with_capacity(nfc.len());
    let mut orig_ends = Vec::with_capacity(nfc.len());
    let mut u16_pos = 0usize;
    for ch in nfc.chars() {
        let start = u16_pos;
        let end = u16_pos + ch.len_utf16();
        u16_pos = end;
        let mut emitted = false;
        for dc in ch.nfd() {
            if is_combining_diacritic(dc) {
                continue;
            }
            for lc in dc.to_lowercase() {
                lower.push(lc);
                chars.push(lc);
                orig_starts.push(start);
                orig_ends.push(end);
                emitted = true;
            }
        }
        if !emitted {
            if let Some(last_end) = orig_ends.last_mut() {
                *last_end = end;
            }
        }
    }
    FoldedSearchText {
        lower,
        chars,
        orig_starts,
        orig_ends,
    }
}

fn find_word_matches_folded(folded: &FoldedSearchText, word_vecs: &[Vec<char>]) -> Vec<(usize, usize)> {
    let lower_chars = &folded.chars;

    let mut ranges = Vec::new();
    for w_chars in word_vecs {
        if w_chars.is_empty() || w_chars.len() > lower_chars.len() {
            continue;
        }
        let mut i = 0;
        while i + w_chars.len() <= lower_chars.len() {
            if lower_chars[i..i + w_chars.len()] == w_chars[..] {
                ranges.push((folded.orig_starts[i], folded.orig_ends[i + w_chars.len() - 1]));
                i += w_chars.len();
            } else {
                i += 1;
            }
        }
    }
    ranges.sort_by_key(|&(s, e)| (s, e));
    let mut merged: Vec<(usize, usize)> = Vec::new();
    for (s, e) in ranges {
        if let Some(last) = merged.last_mut() {
            if s <= last.1 {
                if e > last.1 {
                    last.1 = e;
                }
                continue;
            }
        }
        merged.push((s, e));
    }
    merged
}

fn find_phrase_folded(folded: &FoldedSearchText, word_vecs: &[Vec<char>]) -> Option<(usize, usize)> {
    if word_vecs.is_empty() {
        return None;
    }
    let chars = &folded.chars;

    for start in 0..chars.len() {
        let mut pos = start;
        let mut ok = true;
        for (wi, wv) in word_vecs.iter().enumerate() {
            if wi > 0 {
                let ws_start = pos;
                while pos < chars.len() && is_js_whitespace(chars[pos]) {
                    pos += 1;
                }
                if pos == ws_start {
                    ok = false;
                    break;
                }
            }
            if pos + wv.len() > chars.len() || chars[pos..pos + wv.len()] != wv[..] {
                ok = false;
                break;
            }
            pos += wv.len();
        }
        if ok && pos > start {
            return Some((folded.orig_starts[start], folded.orig_ends[pos - 1]));
        }
    }
    None
}

fn nfc_cow(s: &str) -> std::borrow::Cow<'_, str> {
    if s.is_ascii() {
        std::borrow::Cow::Borrowed(s)
    } else {
        std::borrow::Cow::Owned(s.nfc().collect())
    }
}

#[inline]
fn contains_ascii_ignore_case(haystack: &str, needle_lower_ascii: &str) -> bool {
    let hb = haystack.as_bytes();
    let nb = needle_lower_ascii.as_bytes();
    if nb.is_empty() {
        return true;
    }
    if nb.len() > hb.len() {
        return false;
    }
    let first = nb[0];
    let last_start = hb.len() - nb.len();
    let mut i = 0;
    while i <= last_start {
        if hb[i].to_ascii_lowercase() == first {
            let mut matched = true;
            let mut j = 1;
            while j < nb.len() {
                if hb[i + j].to_ascii_lowercase() != nb[j] {
                    matched = false;
                    break;
                }
                j += 1;
            }
            if matched {
                return true;
            }
        }
        i += 1;
    }
    false
}

/// Exact port of `packages/core/src/model.js:searchTasks`.
pub fn search_tasks(workspace: &Workspace, query: &str) -> Vec<SearchHit> {
    let term = normalize_search_query(query);
    if term.is_empty() {
        return Vec::new();
    }
    let folded_term = fold_accents_lower(&term);
    let raw_words: Vec<String> = folded_term
        .split(is_js_whitespace)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .collect();
    if raw_words.is_empty() {
        return Vec::new();
    }
    let mut unique_words: Vec<String> = Vec::new();
    for w in &raw_words {
        if !unique_words.contains(w) {
            unique_words.push(w.clone());
        }
    }
    let all_words_ascii = unique_words.iter().all(|w| w.is_ascii());
    let raw_word_vecs: Vec<Vec<char>> = raw_words.iter().map(|w| w.chars().collect()).collect();
    let unique_word_vecs: Vec<Vec<char>> = unique_words.iter().map(|w| w.chars().collect()).collect();

    let mut hits = Vec::new();
    for cat in &workspace.categories {
        for list in &cat.lists {
            for task in &list.tasks {
                // Zero-allocation fast reject for ASCII tasks + ASCII queries.
                if all_words_ascii && task.title.is_ascii() && task.details.is_ascii() {
                    let all_in_title = unique_words
                        .iter()
                        .all(|w| contains_ascii_ignore_case(&task.title, w));
                    if !all_in_title {
                        if task.details.is_empty() {
                            continue;
                        }
                        let all_anywhere = unique_words.iter().all(|w| {
                            contains_ascii_ignore_case(&task.title, w)
                                || contains_ascii_ignore_case(&task.details, w)
                        });
                        if !all_anywhere {
                            continue;
                        }
                    }
                }

                let title_nfc = nfc_cow(&task.title);
                let title_folded = fold_search_text(&title_nfc);
                let all_in_title = unique_words.iter().all(|w| title_folded.lower.contains(w.as_str()));

                let details_empty = task.details.is_empty();
                let (details_nfc, details_folded) = if details_empty {
                    (
                        std::borrow::Cow::Borrowed(""),
                        FoldedSearchText {
                            lower: String::new(),
                            chars: Vec::new(),
                            orig_starts: Vec::new(),
                            orig_ends: Vec::new(),
                        },
                    )
                } else {
                    let dn = nfc_cow(&task.details);
                    let df = fold_search_text(&dn);
                    (dn, df)
                };
                let all_anywhere = all_in_title
                    || (!details_empty
                        && unique_words.iter().all(|w| {
                            title_folded.lower.contains(w.as_str())
                                || details_folded.lower.contains(w.as_str())
                        }));
                if !all_anywhere {
                    continue;
                }

                let title_phrase = if all_in_title {
                    find_phrase_folded(&title_folded, &raw_word_vecs)
                } else {
                    None
                };
                let all_in_details = !details_empty
                    && unique_words.iter().all(|w| details_folded.lower.contains(w.as_str()));
                let details_phrase = if all_in_details {
                    find_phrase_folded(&details_folded, &raw_word_vecs)
                } else {
                    None
                };

                let title_u16_len = if title_nfc.is_ascii() {
                    title_nfc.len()
                } else {
                    utf16_len(&title_nfc)
                };
                let rank = if title_phrase == Some((0, title_u16_len)) && title_u16_len > 0 {
                    0
                } else if title_phrase.is_some_and(|(s, _)| s == 0) {
                    1
                } else if title_phrase.is_some() {
                    2
                } else if all_in_title {
                    3
                } else if details_phrase.is_some() {
                    4
                } else {
                    5
                };

                let title_matches = find_word_matches_folded(&title_folded, &unique_word_vecs);
                let first_unmerged_match = if details_empty {
                    None
                } else {
                    let lower_chars = &details_folded.chars;
                    let mut best: Option<(usize, usize, usize)> = None;
                    for (wi, w_chars) in raw_word_vecs.iter().enumerate() {
                        if w_chars.is_empty() || w_chars.len() > lower_chars.len() {
                            continue;
                        }
                        for i in 0..=(lower_chars.len() - w_chars.len()) {
                            if lower_chars[i..i + w_chars.len()] == w_chars[..] {
                                let cand = (i, wi);
                                if best.is_none_or(|(bi, bwi, _)| cand < (bi, bwi)) {
                                    best = Some((i, wi, i + w_chars.len() - 1));
                                }
                                break;
                            }
                        }
                    }
                    best.map(|(start_idx, _, end_idx)| {
                        (
                            details_folded.orig_starts[start_idx],
                            details_folded.orig_ends[end_idx],
                        )
                    })
                };
                let first_match = details_phrase.or(first_unmerged_match);

                let (excerpt, excerpt_matches) = if details_nfc.is_empty() {
                    (String::new(), Vec::new())
                } else if let Some((m_start, m_end)) = first_match {
                    let details_u16: Vec<u16> = details_nfc.encode_utf16().collect();
                    let dlen = details_u16.len();
                    let mut start = m_start.saturating_sub(16);
                    if start > 0 {
                        let prev_ch = char::from_u32(details_u16[start - 1] as u32);
                        if !prev_ch.is_some_and(is_js_whitespace) {
                            let between = String::from_utf16_lossy(&details_u16[start..m_start]);
                            let mut seen_non_ws = false;
                            let mut adv_u16 = 0usize;
                            let mut in_ws = false;
                            for c in between.chars() {
                                if !seen_non_ws {
                                    if !is_js_whitespace(c) {
                                        seen_non_ws = true;
                                        adv_u16 += c.len_utf16();
                                    } else {
                                        break;
                                    }
                                } else if !in_ws {
                                    if is_js_whitespace(c) {
                                        in_ws = true;
                                        adv_u16 += c.len_utf16();
                                    } else {
                                        adv_u16 += c.len_utf16();
                                    }
                                } else if is_js_whitespace(c) {
                                    adv_u16 += c.len_utf16();
                                } else {
                                    break;
                                }
                            }
                            if in_ws {
                                start += adv_u16;
                            }
                        }
                    }
                    let mut end = (start + 160).max(m_end).min(dlen);
                    if start > 0 && start < dlen && (0xDC00..=0xDFFF).contains(&details_u16[start]) {
                        start -= 1;
                    }
                    if end > 0 && end < dlen && (0xD800..=0xDBFF).contains(&details_u16[end - 1]) {
                        end += 1;
                    }
                    let preview = String::from_utf16_lossy(&details_u16[start..end]);
                    let preview_folded = fold_search_text(&preview);
                    let mut em = find_word_matches_folded(&preview_folded, &unique_word_vecs);
                    let lead = if start > 0 { "…" } else { "" };
                    let trail = if end < dlen { "…" } else { "" };
                    if start > 0 {
                        for (s, e) in &mut em {
                            *s += 1;
                            *e += 1;
                        }
                    }
                    (format!("{lead}{preview}{trail}"), em)
                } else {
                    let details_u16: Vec<u16> = details_nfc.encode_utf16().collect();
                    let dlen = details_u16.len();
                    let mut end = 160.min(dlen);
                    if end > 0 && end < dlen && (0xD800..=0xDBFF).contains(&details_u16[end - 1]) {
                        end += 1;
                    }
                    let preview = String::from_utf16_lossy(&details_u16[..end]);
                    let trail = if end < dlen { "…" } else { "" };
                    (format!("{preview}{trail}"), Vec::new())
                };

                hits.push(SearchHit {
                    category_id: cat.id.clone(),
                    list_id: list.id.clone(),
                    task_id: task.id.clone(),
                    rank,
                    title: title_nfc.into_owned(),
                    excerpt,
                    title_matches,
                    excerpt_matches,
                });
            }
        }
    }
    hits.sort_by_key(|h| h.rank);
    hits
}
