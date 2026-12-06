// The changelog's entries this device hasn't shown yet. After an update the board offers What's new while there are
// any; a device that never ran Noticas before starts with every entry seen, so a first visit isn't greeted by news.
import { changes as allChanges } from './changelog.js';
import { escapeHTML as e } from './text.js';

const SEEN_KEY = 'noticas.whatsNew.seen';

/** @typedef {{ date: string, text: string }} Change */

// The newest day seen and how many of that day's entries it had, so an entry added later the same day still counts.
/** @param {readonly Change[]} changes */
function seenMark(changes) {
  const date = changes[0]?.date ?? '';
  return { date, count: changes.filter(change => change.date === date).length };
}

/** @param {{ changes?: readonly Change[], storage?: Pick<Storage, 'getItem' | 'setItem'> }} [options] */
export function unseenChanges({ changes = allChanges, storage = globalThis.localStorage } = {}) {
  let seen;
  try {
    seen = JSON.parse(storage.getItem(SEEN_KEY) ?? 'null');
  } catch {
    return [];
  }
  if (!seen || typeof seen.date !== 'string' || typeof seen.count !== 'number') {
    markChangesSeen({ changes, storage });
    return [];
  }
  const sameDay = changes.filter(change => change.date === seen.date).length;
  let fromSameDay = Math.max(0, sameDay - seen.count);
  return changes.filter(change => change.date > seen.date || (change.date === seen.date && fromSameDay-- > 0));
}

/** @param {{ changes?: readonly Change[], storage?: Pick<Storage, 'setItem'> }} [options] */
export function markChangesSeen({ changes = allChanges, storage = globalThis.localStorage } = {}) {
  try { storage.setItem(SEEN_KEY, JSON.stringify(seenMark(changes))); } catch { /* It is offered again next time. */ }
}

/** @param {string} date */
const dayText = date => {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(year, month - 1, day).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
};

/**
 * The entries grouped by day, newest first; those in `fresh` are marked new.
 * @param {readonly Change[]} changes @param {{ fresh?: readonly Change[], newLabel?: string }} [options]
 */
export function changesHTML(changes, { fresh = [], newLabel = 'New' } = {}) {
  /** @type {Map<string, Change[]>} */
  const days = new Map();
  for (const change of changes) days.set(change.date, [...days.get(change.date) ?? [], change]);
  return `<ol class="whats-new-list">${[...days].map(([date, entries]) => `<li>
    <h3><time datetime="${e(date)}">${e(dayText(date))}</time></h3>
    <ul>${entries.map(change => `<li>${fresh.includes(change) ? `<span class="whats-new-tag">${e(newLabel)}</span> ` : ''}${e(change.text)}</li>`).join('')}</ul>
  </li>`).join('')}</ol>`;
}
