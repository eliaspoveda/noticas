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
