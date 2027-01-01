// Whether desktop category tabs run across the top bar (the default) or down a left sidebar. Phones and Android keep
// their own layout, so this choice applies only above the phone layout breakpoint in styles.css (platform.js).
/** @typedef {'top' | 'side'} CategoryTabsPosition */

const key = 'noticas.category-tabs.v1';
/** @type {readonly CategoryTabsPosition[]} */
export const categoryTabsChoices = ['top', 'side'];

/** @type {string | null} */
let session = null;

/** @returns {CategoryTabsPosition} */
export function categoryTabsPosition() {
  let value = session;
  try { value = window.localStorage.getItem(key) ?? session; } catch { /* Use this session's choice. */ }
  return value === 'side' ? 'side' : 'top';
}

export function applyCategoryTabs(position = categoryTabsPosition()) {
  if (position === 'side') document.documentElement.dataset.categoryTabs = 'side';
  else delete document.documentElement.dataset.categoryTabs;
}

/**
 * Sets the desktop category tabs position, persists the choice for this device, and reports whether it was saved.
 * @param {string} choice
 */
export function selectCategoryTabs(choice) {
  /** @type {CategoryTabsPosition} */
  const position = choice === 'side' ? 'side' : 'top';
  session = position;
  applyCategoryTabs(position);
  try {
    if (position === 'side') window.localStorage.setItem(key, 'side');
    else window.localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

// Optional per-device compact horizontal tabs on desktop web: inactive tabs show only their icon while the active tab
// keeps its icon and name. Ignored in sidebar mode and on phones.
const compactKey = 'noticas.category-tabs-compact.v1';

/** @type {string | null} */
let compactSession = null;

export function compactCategoryTabs() {
  let value = compactSession;
  try { value = window.localStorage.getItem(compactKey) ?? compactSession; } catch { /* Use this session's choice. */ }
  return value === 'compact';
}

export function applyCompactCategoryTabs(compact = compactCategoryTabs()) {
  if (compact) document.documentElement.dataset.categoryTabsCompact = 'compact';
  else delete document.documentElement.dataset.categoryTabsCompact;
}

/**
 * Turns compact horizontal category tabs on or off for this device and reports whether the choice was saved.
 * @param {boolean} compact
 */
export function setCompactCategoryTabs(compact) {
  compactSession = compact ? 'compact' : 'full';
  applyCompactCategoryTabs(compact);
  try {
    if (compact) window.localStorage.setItem(compactKey, 'compact');
    else window.localStorage.removeItem(compactKey);
    return true;
  } catch {
    return false;
  }
}
