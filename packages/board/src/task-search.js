// Searching tasks from the board's search field, which opens full screen on phones, and the recent searches it
// offers while the field is empty. Recent searches stay on this device.
import { normalizeSearchQuery, searchTasks } from './core.js';
import { recentSearchesHTML, searchResultsHTML } from './view.js';
import { reduce } from './board-motion.js';
import { playSound } from './sounds.js';

const searchHistoryLimit = 10;

/**
 * @param {{
 *   storage: Storage, historyKey: string, state: () => Parameters<typeof searchTasks>[0], closeEdit: () => void,
 *   closeMenu: (restoreFocus?: boolean) => void, fullScreen: () => boolean, searchScreen: HTMLDialogElement,
 *   positionFullScreenDialog: (surface: HTMLDialogElement) => void, trackOverlayHistory: () => void,
 *   releaseOverlayHistory: () => void, wakeSync: () => void,
 * }} options
 * `state` reads the current workspace. `closeEdit` and `closeMenu` close what else is open before the search opens,
 * `fullScreen` says whether it opens in `searchScreen`, and the overlay history functions let Back close it.
 */
export function createTaskSearch({
  storage, historyKey, state, closeEdit, closeMenu, fullScreen, searchScreen, positionFullScreenDialog,
  trackOverlayHistory, releaseOverlayHistory, wakeSync,
}) {
  /** @type {string[]} */
  let recentSearches = [];
  let searchHistoryUnsaved = false;
  // While the search fades out, the function that finishes closing it.
  /** @type {(() => void) | null} */
  let finishSearchClose = null;
  let lastQuery = '';
  let lastMatched = false;
  const active = () => /** @type {HTMLFormElement | null} */ (document.querySelector('#task-search:not([inert])'));
  /** @param {ParentNode} root @param {string} selector */
  const find = (root, selector) => /** @type {HTMLElement} */ (root.querySelector(selector));
  /** @param {HTMLFormElement} form */
  const inputOf = form => /** @type {HTMLInputElement} */ (form.querySelector('input'));

  function readRecentSearches() {
    if (searchHistoryUnsaved) return recentSearches;
    try {
      const saved = JSON.parse(storage.getItem(historyKey) ?? 'null');
      return Array.isArray(saved) ? saved.filter(query => typeof query === 'string').slice(0, searchHistoryLimit) : [];
    } catch { return recentSearches; }
  }
  /** @param {string[]} queries */
  function saveRecentSearches(queries) {
    recentSearches = queries;
    try {
      if (queries.length) storage.setItem(historyKey, JSON.stringify(queries));
      else storage.removeItem(historyKey);
      searchHistoryUnsaved = false;
    } catch { searchHistoryUnsaved = true; }
  }
  /** @param {string} query */
  function rememberSearch(query) {
    if (!query) return;
    const key = query.toLowerCase();
    const others = readRecentSearches().filter(saved => saved.toLowerCase() !== key);
    saveRecentSearches([query, ...others].slice(0, searchHistoryLimit));
  }
  /** @param {HTMLFormElement} form */
  function renderTaskSearch(form) {
    const value = inputOf(form).value;
    const clearButton = /** @type {HTMLElement | null} */ (form.querySelector('[data-action="search.clear"]'));
    if (clearButton) clearButton.hidden = !value;
    const query = normalizeSearchQuery(value);
    const matches = query ? searchTasks(state(), query) : [];
    const showHistory = !value.trim() && recentSearches.length > 0;
    const results = find(form, '.search-results');
    find(form, '.search-panel').hidden = !query && !showHistory;
    find(form, '.search-history-footer').hidden = !showHistory;
    find(form, '.search-status').hidden = !query || matches.length > 0;
    results.innerHTML = showHistory ? recentSearchesHTML(recentSearches) : searchResultsHTML(matches);
    results.hidden = !showHistory && !matches.length;
    results.scrollTop = 0;
    lastQuery = query;
    lastMatched = matches.length > 0;
    return matches.length ? query : '';
  }
  /** @param {HTMLButtonElement} target */
  function clearSearch(target) {
    const form = /** @type {HTMLFormElement} */ (target.form ?? target.closest('form'));
    if (!form) return;
    const input = inputOf(form);
    input.value = '';
    renderTaskSearch(form);
    input.focus({ preventScroll: true });
  }
  /** @param {HTMLButtonElement} target */
  function useRecentSearch(target) {
    const form = /** @type {HTMLFormElement} */ (target.form);
    const input = inputOf(form);
    input.value = target.dataset.query ?? '';
    rememberSearch(renderTaskSearch(form));
    input.focus({ preventScroll: true });
  }
  /** @param {HTMLButtonElement} target */
  function deleteRecentSearch(target) {
    const form = /** @type {HTMLFormElement} */ (target.form);
    const removeButtons = [...form.querySelectorAll('[data-action="search.remove-recent"]')];
    const index = removeButtons.indexOf(target);
    const query = target.dataset.query;
    const queries = index < 0 ? [] : readRecentSearches().filter(saved => saved !== query);
    saveRecentSearches(queries);
    renderTaskSearch(form);
    const remaining = form.querySelectorAll('[data-action="search.remove-recent"]');
    const next = remaining[index] ?? remaining[remaining.length - 1];
    /** @type {HTMLElement} */ (next ?? inputOf(form)).focus({ preventScroll: true });
    next?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  // In the desktop sidebar Search is a row below the categories, and the field opens beside it, level with it. The
  // results open below the field, up to styles.css's min(55dvh, 480px), or above it when the row is low in the
  // sidebar and there is more room there; either way they take no more than the room they have. Elsewhere
  // --search-field-height is unset and the field keeps its place.
  /** @param {HTMLFormElement} form @param {HTMLElement} trigger */
  function placeBesideTrigger(form, trigger) {
    const fieldHeight = parseFloat(getComputedStyle(form).getPropertyValue('--search-field-height'));
    const sidebar = /** @type {HTMLElement | null} */ (form.offsetParent);
    if (!fieldHeight || !sidebar) {
      form.style.removeProperty('--search-top');
      form.style.removeProperty('--search-results-room');
      delete form.dataset.results;
      return;
    }
    const box = sidebar.getBoundingClientRect();
    const row = trigger.getBoundingClientRect();
    const edge = parseFloat(getComputedStyle(sidebar).paddingBlockEnd || '0');
    const top = Math.round(Math.max(0, row.top - box.top + (row.height - fieldHeight) / 2));
    const below = box.height - top - fieldHeight - edge;
    const above = top - edge;
    const upward = below < Math.min(window.innerHeight * 0.55, 480) && above > below;
    form.style.setProperty('--search-top', `${top}px`);
    form.style.setProperty('--search-results-room', `${Math.floor(Math.max(above, below))}px`);
    if (upward) form.dataset.results = 'above';
    else delete form.dataset.results;
  }

  /** @param {HTMLElement} trigger */
  function showTaskSearch(trigger) {
    if (finishSearchClose) return;
    closeEdit();
    closeMenu(false);
    const form = /** @type {HTMLFormElement} */ (document.querySelector('#task-search'));
    const input = inputOf(form);
    const results = find(form, '.search-results');
    input.oninput = () => renderTaskSearch(form);
    form.onsubmit = event => {
      event.preventDefault();
      /** @type {HTMLElement | null} */ (results.querySelector('[data-action="search.open"]'))?.click();
    };
    form.onkeydown = event => {
      if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
          || !['ArrowDown', 'ArrowUp'].includes(event.key)) return;
      const matches = [.../** @type {NodeListOf<HTMLElement>} */ (results.querySelectorAll('.search-result'))];
      if (!matches.length) return;
      event.preventDefault();
      const index = matches.indexOf(/** @type {HTMLElement} */ (document.activeElement));
      const direction = event.key === 'ArrowDown' ? 1 : -1;
      const next = matches[index + direction] ?? (direction > 0 || index < 0 ? /** @type {HTMLElement} */ (matches.at(-1)) : input);
      next.focus({ preventScroll: true });
      if (next !== input) next.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    };
    playSound('searchOpen');
    form.reset();
    recentSearches = readRecentSearches();
    renderTaskSearch(form);
    if (!fullScreen()) placeBesideTrigger(form, trigger);
    form.inert = false;
    trigger.setAttribute('aria-expanded', 'true');
    if (fullScreen()) {
      searchScreen.append(form);
      searchScreen.showModal();
      positionFullScreenDialog(searchScreen);
    }
    input.focus({ preventScroll: true });
    trackOverlayHistory();
  }
  /** @param {boolean} [restoreFocus] @param {{ animate?: boolean, onClose?: () => void }} [options] */
  function closeTaskSearch(restoreFocus = true, { animate = true, onClose } = {}) {
    if (finishSearchClose) {
      if (!animate) finishSearchClose();
      return true;
    }
    const form = active();
    if (!form) return false;
    playSound('searchClose');
    const surface = searchScreen.open ? searchScreen : form;
    const animateClose = animate && !reduce.matches;
    if (animateClose) surface.classList.add('search-closing');
    const query = normalizeSearchQuery(inputOf(form).value);
    const hadMatches = query ? (query === lastQuery ? lastMatched : searchTasks(state(), query).length > 0) : false;
    if (hadMatches) rememberSearch(query);
    if (searchScreen.open && form.contains(document.activeElement)) /** @type {HTMLElement} */ (document.activeElement).blur();
    form.inert = true;
    const finish = () => {
      finishSearchClose = null;
      find(form, '.search-panel').hidden = true;
      find(form, '.search-results').replaceChildren();
      const trigger = find(document, '[data-action="search"]');
      if (searchScreen.open) {
        searchScreen.close();
        trigger.after(form);
      }
      surface.classList.remove('search-closing');
      trigger.setAttribute('aria-expanded', 'false');
      if (restoreFocus) trigger.focus({ preventScroll: true });
      releaseOverlayHistory();
      if (onClose) queueMicrotask(onClose);
      wakeSync();
    };
    const [fade] = animateClose ? surface.getAnimations() : [];
    if (fade) {
      finishSearchClose = finish;
      const settle = () => { if (finishSearchClose === finish) finish(); };
      fade.finished.then(settle, settle);
    } else finish();
    return true;
  }

  return {
    active, show: showTaskSearch, close: closeTaskSearch, clear: clearSearch, useRecent: useRecentSearch, deleteRecent: deleteRecentSearch,
    closing: () => Boolean(finishSearchClose),
  };
}
