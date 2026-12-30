// How wide lists are on screens wider than a phone, stored per category on this device. Phones always show one
// full-width list, so the choice only applies above the phone layout breakpoint in styles.css (platform.js phoneLayout).
// Keeping it per device lets a wide monitor use wider lists while a laptop keeps them standard, without changing the
// layout for anyone else in a shared category.
// v1 stored old names ('wide' meant today's 'normal') and is ignored. v2 stored one global choice; categories without
// their own v3 entry fall back to v2 when present, otherwise 'small' (Standard). 'normal' is shown as Wide.
// `last` caches the active category's width so startup can apply it before the workspace loads.
const key = 'noticas.list-width.v3';
const legacyKey = 'noticas.list-width.v2';
/** @typedef {'small' | 'normal'} ListWidthChoice */
/** @typedef {{ categories: Record<string, ListWidthChoice>, last: ListWidthChoice | null }} StoredListWidths */

/** @type {readonly ListWidthChoice[]} */
export const listWidthChoices = ['small', 'normal'];

/** @type {StoredListWidths} */
let session = { categories: Object.create(null), last: null };

/**
 * @param {unknown} value
 * @returns {ListWidthChoice | null}
 */
const validChoice = value => (value === 'small' || value === 'normal' ? value : null);

function legacyChoice() {
  try { return validChoice(window.localStorage.getItem(legacyKey)); } catch { return null; }
}

/** @returns {StoredListWidths} */
function readStored() {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return session;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return session;
    /** @type {Record<string, ListWidthChoice>} */
    const categories = Object.create(null);
    if (parsed.categories && typeof parsed.categories === 'object') {
      for (const [id, choice] of Object.entries(parsed.categories)) {
        const valid = validChoice(choice);
        if (valid) categories[id] = valid;
      }
    }
    return { categories, last: validChoice(parsed.last) };
  } catch {
    return session;
  }
}

/** @param {StoredListWidths} data */
function writeStored(data) {
  session = {
    categories: Object.assign(Object.create(null), data.categories),
    last: data.last,
  };
  try {
    window.localStorage.setItem(key, JSON.stringify({ categories: data.categories, last: data.last }));
    return true;
  } catch {
    return false;
  }
}

/**
 * Returns the saved width for a category, or the last-applied width when called without a category ID at startup.
 * @param {string | null} [categoryId]
 * @returns {ListWidthChoice}
 */
export function listWidthChoice(categoryId) {
  const stored = readStored();
  if (categoryId) return stored.categories[categoryId] ?? legacyChoice() ?? 'small';
  return stored.last ?? legacyChoice() ?? 'small';
}

/** @param {ListWidthChoice} [choice] */
export function applyListWidth(choice = listWidthChoice()) {
  if (choice === 'small') delete document.documentElement.dataset.listWidth;
  else document.documentElement.dataset.listWidth = choice;
}

/**
 * Applies the category's width to the board and remembers it for the next load.
 * @param {string | null | undefined} categoryId
 * @returns {ListWidthChoice}
 */
export function applyCategoryListWidth(categoryId) {
  const choice = listWidthChoice(categoryId);
  applyListWidth(choice);
  const stored = readStored();
  if (stored.last !== choice) {
    stored.last = choice;
    writeStored(stored);
  }
  return choice;
}

/**
 * Saves the choice for a category, applies it when active, and reports whether it was stored beyond this session.
 * @param {string | null | undefined} categoryId
 * @param {string | undefined} choice
 * @param {{ apply?: boolean }} [options]
 */
export function selectListWidth(categoryId, choice, { apply = true } = {}) {
  const valid = validChoice(choice) ?? 'small';
  const stored = readStored();
  if (categoryId) stored.categories[categoryId] = valid;
  if (apply) {
    stored.last = valid;
    applyListWidth(valid);
  }
  return writeStored(stored);
}
