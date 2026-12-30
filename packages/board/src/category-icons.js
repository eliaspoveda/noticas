import { copy as t } from './text.js';

// The icons a category can have, in the order the picker offers them. Folder is the fallback.
export const CATEGORY_ICONS = Object.keys(t.categoryIcons);
export const DEFAULT_CATEGORY_ICON = 'folder';
const known = new Set(CATEGORY_ICONS);
// Icons no longer offered. People looked like the mark that says a category or list is shared, so a category that had
// it shows what its name suggests, as one without an icon does, until another is picked.
const RETIRED_ICONS = new Set(['people']);
/** @param {{ icon?: string } | null | undefined} category */
export const hasOwnCategoryIcon = category => category?.icon !== undefined && !RETIRED_ICONS.has(category.icon);

// A short word must match whole, give or take a plural, so "car" doesn't claim "cartoons". Longer ones match the start
// of a word, so "grocer" catches "groceries".
/** @param {string} word @param {string} key */
const matches = (word, key) => word === key || word === `${key}s` || word === `${key}es` || (key.length > 3 && word.startsWith(key));

/**
 * The icon a name suggests. The most specific match wins, the longest of the words that claim one, so "Weekly
 * groceries" gets the cart rather than the calendar; between equals, the earlier word.
 * @param {string} name
 */
export function suggestCategoryIcon(name) {
  const words = String(name).toLocaleLowerCase().match(/[\p{L}\p{N}-]+/gu) ?? [];
  let best = DEFAULT_CATEGORY_ICON;
  let bestLength = 0;
  for (const word of words) {
    for (const [icon, keys] of Object.entries(t.categoryIconWords)) {
      for (const key of keys) {
        if (key.length > bestLength && matches(word, key)) [best, bestLength] = [icon, key.length];
      }
    }
  }
  return best;
}

/**
 * A category without an icon of its own, such as one from before icons, from an import or with a retired icon, shows the
 * one its name suggests. One saved by a newer version with an icon this one lacks shows the fallback.
 * @param {{ name: string, icon?: string } | null | undefined} category
 */
export function categoryIcon(category) {
  if (!category) return DEFAULT_CATEGORY_ICON;
  if (!hasOwnCategoryIcon(category)) return suggestCategoryIcon(category.name);
  return category.icon && known.has(category.icon) ? category.icon : DEFAULT_CATEGORY_ICON;
}
