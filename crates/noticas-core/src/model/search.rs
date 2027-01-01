use super::text::normalize_search_query;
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

#[inline]
fn is_word_char(c: char) -> bool {
    if c.is_ascii() {
        c.is_ascii_alphanumeric() || c == '_'
    } else {
        c.is_alphanumeric() || c == '_'
    }
}

#[inline]
fn is_quote_char(c: char) -> bool {
    matches!(c, '"' | '\u{201C}' | '\u{201D}')
}

fn fold_accents_lower(s: &str) -> String {
    if s.is_ascii() {
        return s.to_ascii_lowercase();
    }
    let mut out = String::with_capacity(s.len());
    for c in s.nfd() {
        if is_combining_diacritic(c) {
            continue;
        }
        match c {
            '\u{2019}' | '\u{2018}' | '\u{02BC}' => out.push('\''),
            '\u{0142}' | '\u{0141}' => out.push('l'),
            '\u{00F8}' | '\u{00D8}' => out.push('o'),
            '\u{0111}' | '\u{0110}' => out.push('d'),
            '\u{00DF}' | '\u{1E9E}' => out.push_str("ss"),
            _ => {
                for lc in c.to_lowercase() {
                    out.push(lc);
                }
            }
        }
    }
    out
}

struct SearchTerm {
    exact: bool,
    words: Vec<Vec<char>>,
}

fn parse_search_terms(folded_query: &str) -> Vec<SearchTerm> {
    let chars: Vec<char> = folded_query.chars().collect();
    let len = chars.len();
    let mut terms = Vec::new();
    let mut i = 0;
    while i < len {
        while i < len && is_js_whitespace(chars[i]) {
            i += 1;
        }
        if i >= len {
            break;
        }
        if is_quote_char(chars[i]) {
            let close = chars[(i + 1)..]
                .iter()
                .position(|&ch| is_quote_char(ch))
                .map(|offset| i + 1 + offset);
            if let Some(c) = close {
                let mut inner_words: Vec<Vec<char>> = Vec::new();
                let mut cur: Vec<char> = Vec::new();
                for &ch in &chars[(i + 1)..c] {
                    if is_js_whitespace(ch) {
                        if !cur.is_empty() {
                            inner_words.push(std::mem::take(&mut cur));
                        }
                    } else {
                        cur.push(ch);
                    }
                }
                if !cur.is_empty() {
                    inner_words.push(cur);
                }
                if !inner_words.is_empty() {
                    terms.push(SearchTerm {
                        exact: true,
                        words: inner_words,
                    });
                }
                i = c + 1;
                continue;
            }
            let mut rest_words: Vec<Vec<char>> = Vec::new();
            let mut cur: Vec<char> = Vec::new();
            for &ch in &chars[(i + 1)..] {
                if is_js_whitespace(ch) {
                    if !cur.is_empty() {
                        rest_words.push(std::mem::take(&mut cur));
                    }
                } else {
                    cur.push(ch);
                }
            }
            if !cur.is_empty() {
                rest_words.push(cur);
            }
            if !rest_words.is_empty() {
                terms.push(SearchTerm {
                    exact: false,
                    words: rest_words,
                });
            }
            break;
        }
        let mut end = i;
        while end < len && !is_js_whitespace(chars[end]) {
            end += 1;
        }
        if end > i {
            terms.push(SearchTerm {
                exact: false,
                words: vec![chars[i..end].to_vec()],
            });
        }
        i = end;
    }
    terms
}

struct FoldedSearchText {
    chars: Vec<char>,
    orig_starts: Vec<usize>,
    orig_ends: Vec<usize>,
}

fn fold_search_text(nfc: &str) -> FoldedSearchText {
    if nfc.is_ascii() {
        let chars: Vec<char> = nfc.bytes().map(|b| b.to_ascii_lowercase() as char).collect();
        let orig_starts: Vec<usize> = (0..chars.len()).collect();
        let orig_ends: Vec<usize> = (1..=chars.len()).collect();
        return FoldedSearchText {
            chars,
            orig_starts,
            orig_ends,
        };
    }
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
            match dc {
                '\u{2019}' | '\u{2018}' | '\u{02BC}' => {
                    chars.push('\'');
                    orig_starts.push(start);
                    orig_ends.push(end);
                    emitted = true;
                }
                '\u{0142}' | '\u{0141}' => {
                    chars.push('l');
                    orig_starts.push(start);
                    orig_ends.push(end);
                    emitted = true;
                }
                '\u{00F8}' | '\u{00D8}' => {
                    chars.push('o');
                    orig_starts.push(start);
                    orig_ends.push(end);
                    emitted = true;
                }
                '\u{0111}' | '\u{0110}' => {
                    chars.push('d');
                    orig_starts.push(start);
                    orig_ends.push(end);
                    emitted = true;
                }
                '\u{00DF}' | '\u{1E9E}' => {
                    for lc in ['s', 's'] {
                        chars.push(lc);
                        orig_starts.push(start);
                        orig_ends.push(end);
                    }
                    emitted = true;
                }
                _ => {
                    for lc in dc.to_lowercase() {
                        chars.push(lc);
                        orig_starts.push(start);
                        orig_ends.push(end);
                        emitted = true;
                    }
                }
            }
        }
        if !emitted {
            if let Some(last_end) = orig_ends.last_mut() {
                *last_end = end;
            }
        }
    }
    FoldedSearchText {
        chars,
        orig_starts,
        orig_ends,
    }
}

fn find_phrase_folded(
    folded: &FoldedSearchText,
    word_vecs: &[Vec<char>],
    require_left: bool,
    require_right: bool,
    from_index: usize,
) -> Option<(usize, usize)> {
    if word_vecs.is_empty() || folded.chars.is_empty() {
        return None;
    }
    let chars = &folded.chars;
    let first = &word_vecs[0];
    if first.is_empty() || first.len() > chars.len() {
        return None;
    }
    let last = word_vecs.last().unwrap();
    let check_left = require_left && first.first().is_some_and(|&c| is_word_char(c));
    let check_right = require_right && last.last().is_some_and(|&c| is_word_char(c));

    let max_start = chars.len() - first.len();
    let mut start = from_index;
    while start <= max_start {
        if chars[start..start + first.len()] != first[..] {
            start += 1;
            continue;
        }
        if check_left && start > 0 && is_word_char(chars[start - 1]) {
            start += 1;
            continue;
        }
        let mut pos = start + first.len();
        let mut ok = true;
        for wv in &word_vecs[1..] {
            let ws_start = pos;
            while pos < chars.len() && is_js_whitespace(chars[pos]) {
                pos += 1;
            }
            if pos == ws_start || pos + wv.len() > chars.len() || chars[pos..pos + wv.len()] != wv[..] {
                ok = false;
                break;
            }
            pos += wv.len();
        }
        if ok && (!check_right || pos == chars.len() || !is_word_char(chars[pos])) {
            return Some((start, pos));
        }
        start += 1;
    }
    None
}

fn find_term_matches_folded(folded: &FoldedSearchText, terms: &[SearchTerm]) -> Vec<(usize, usize)> {
    let mut ranges = Vec::new();
    for term in terms {
        let mut pos = 0;
        while pos < folded.chars.len() {
            let Some((m_start, m_end)) = find_phrase_folded(folded, &term.words, term.exact, term.exact, pos) else {
                break;
            };
            if m_end > m_start {
                ranges.push((folded.orig_starts[m_start], folded.orig_ends[m_end - 1]));
                pos = m_end;
            } else {
                pos = m_start + 1;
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
    let terms = parse_search_terms(&folded_term);
    if terms.is_empty() {
        return Vec::new();
    }
    let all_word_vecs: Vec<Vec<char>> = terms
        .iter()
        .flat_map(|t| t.words.iter().cloned())
        .collect();
    let mut unique_words_str: Vec<String> = Vec::new();
    for w in &all_word_vecs {
        let s: String = w.iter().collect();
        if !unique_words_str.contains(&s) {
            unique_words_str.push(s);
        }
    }
    let all_words_ascii = unique_words_str.iter().all(|w| w.is_ascii());
    let first_exact = terms[0].exact;
    let last_exact = terms.last().unwrap().exact;

    let mut hits = Vec::new();
    for cat in &workspace.categories {
        for list in &cat.lists {
            for task in &list.tasks {
                // Zero-allocation fast reject for ASCII tasks + ASCII queries.
                if all_words_ascii && task.title.is_ascii() && task.details.is_ascii() {
                    let all_in_title = unique_words_str
                        .iter()
                        .all(|w| contains_ascii_ignore_case(&task.title, w));
                    if !all_in_title {
                        if task.details.is_empty() {
                            continue;
                        }
                        let all_anywhere = unique_words_str.iter().all(|w| {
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
                let details_empty = task.details.is_empty();
                let (details_nfc, details_folded) = if details_empty {
                    (
                        std::borrow::Cow::Borrowed(""),
                        FoldedSearchText {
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

                let mut all_in_title = true;
                let mut all_anywhere = true;
                for t in &terms {
                    if find_phrase_folded(&title_folded, &t.words, t.exact, t.exact, 0).is_some() {
                        continue;
                    }
                    all_in_title = false;
                    if details_empty
                        || find_phrase_folded(&details_folded, &t.words, t.exact, t.exact, 0).is_none()
                    {
                        all_anywhere = false;
                        break;
                    }
                }
                if !all_anywhere {
                    continue;
                }

                let title_whole_phrase = if all_in_title {
                    find_phrase_folded(&title_folded, &all_word_vecs, true, true, 0)
                } else {
                    None
                };
                let all_whole_in_title = title_whole_phrase.is_some()
                    || (all_in_title
                        && terms.iter().all(|t| {
                            find_phrase_folded(&title_folded, &t.words, true, true, 0).is_some()
                        }));
                let details_whole_phrase = if !details_empty {
                    find_phrase_folded(&details_folded, &all_word_vecs, true, true, 0)
                } else {
                    None
                };
                let all_whole_anywhere = all_whole_in_title
                    || details_whole_phrase.is_some()
                    || terms.iter().all(|t| {
                        find_phrase_folded(&title_folded, &t.words, true, true, 0).is_some()
                            || (!details_empty
                                && find_phrase_folded(&details_folded, &t.words, true, true, 0).is_some())
                    });

                let title_prefix_phrase = if all_in_title && title_whole_phrase.is_none() {
                    find_phrase_folded(&title_folded, &all_word_vecs, true, last_exact, 0)
                } else {
                    None
                };
                let title_phrase = if all_in_title && title_whole_phrase.is_none() && title_prefix_phrase.is_none() {
                    find_phrase_folded(&title_folded, &all_word_vecs, first_exact, last_exact, 0)
                } else {
                    None
                };
                let details_phrase = if !details_empty {
                    details_whole_phrase.or_else(|| {
                        find_phrase_folded(&details_folded, &all_word_vecs, first_exact, last_exact, 0)
                    })
                } else {
                    None
                };

                let rank = if title_whole_phrase == Some((0, title_folded.chars.len()))
                    && !title_folded.chars.is_empty()
                {
                    0
                } else if title_whole_phrase.is_some_and(|(s, _)| s == 0) {
                    1
                } else if title_whole_phrase.is_some() {
                    2
                } else if all_whole_in_title {
                    3
                } else if details_whole_phrase.is_some() {
                    4
                } else if all_whole_anywhere {
                    5
                } else if title_prefix_phrase.is_some_and(|(s, _)| s == 0) {
                    6
                } else if title_prefix_phrase.is_some() {
                    7
                } else if title_phrase.is_some() {
                    8
                } else if all_in_title {
                    9
                } else if details_phrase.is_some() {
                    10
                } else {
                    11
                };

                let title_matches = find_term_matches_folded(&title_folded, &terms);
                let mut details_match = details_phrase;
                if details_match.is_none() && !details_empty {
                    let mut best_whole: Option<(usize, usize)> = None;
                    let mut best_any: Option<(usize, usize)> = None;
                    for t in &terms {
                        if let Some(wm) = find_phrase_folded(&details_folded, &t.words, true, true, 0) {
                            if best_whole.is_none_or(|(bs, _)| wm.0 < bs) {
                                best_whole = Some(wm);
                            }
                        }
                        if best_whole.is_none() && !t.exact {
                            if let Some(am) = find_phrase_folded(&details_folded, &t.words, false, false, 0) {
                                if best_any.is_none_or(|(bs, _)| am.0 < bs) {
                                    best_any = Some(am);
                                }
                            }
                        }
                    }
                    details_match = best_whole.or(best_any);
                }
                let first_match = details_match.map(|(m_start, m_end)| {
                    (
                        details_folded.orig_starts[m_start],
                        details_folded.orig_ends[m_end - 1],
                    )
                });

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
                    let mut em = find_term_matches_folded(&preview_folded, &terms);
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
