// Searching tasks from the board's search field, which opens full screen on phones, and the recent searches it
// offers while the field is empty. Recent searches stay on this device.
import { normalizeSearchQuery, searchTasks } from './core.js';
import { recentSearchesHTML, searchResultsHTML, searchScopeCurrentHTML } from './view.js';
import { reduce } from './board-motion.js';
import { playSound } from './sounds.js';

/** The search form a button in it belongs to. @param {HTMLElement} target @returns {HTMLFormElement | null} */
const formOf = target => /** @type {HTMLButtonElement} */ (target).form ?? target.closest('form');

const searchHistoryLimit = 10;
export const INITIAL_RESULT_LIMIT = 80;

/**
 * @param {{
 *   storage: Storage, historyKey: string, state: () => import('./core.js').Workspace, closeEdit: () => void,
 *   closeMenu: (restoreFocus?: boolean) => void, fullScreen: () => boolean, searchScreen: HTMLDialogElement,
 *   searchTrigger?: () => HTMLElement | null, positionFullScreenDialog: (surface: HTMLDialogElement) => void,
 *   trackOverlayHistory: () => void, releaseOverlayHistory: () => void, wakeSync: () => void,
 * }} options
 * `state` reads the current workspace. `closeEdit` and `closeMenu` close what else is open before the search opens,
 * `fullScreen` says whether it opens in `searchScreen`, and the overlay history functions let Back close it.
 */
export function createTaskSearch({
  storage, historyKey, state, closeEdit, closeMenu, fullScreen, searchScreen,
  searchTrigger = () => document.querySelector('[data-action="search"]'), positionFullScreenDialog,
  trackOverlayHistory, releaseOverlayHistory, wakeSync,
}) {
  /** @type {string[]} */
  let recentSearches = [];
  let searchHistoryUnsaved = false;
  // While the search fades out, the function that finishes closing it.
  /** @type {(() => void) | null} */
  let finishSearchClose = null;
  /** @type {HTMLElement | null} */
  let openTrigger = null;
  /** @type {HTMLElement | null} */
  let formHome = null;
  let lastQuery = '';
  /** @type {string | null} */
  let lastCategoryId = null;
  let lastMatched = false;
  let scopedToCategory = false;
  /** @type {ReturnType<typeof searchTasks>} */
  let currentMatches = [];
  let currentScopedToCategory = false;
  let shownLimit = INITIAL_RESULT_LIMIT;
  const active = () => /** @type {HTMLFormElement | null} */ (document.querySelector('#task-search:not([inert])'));
  const currentCategory = () => {
    const ws = state();
    if (!ws || ws.categories.length < 2) return null;
    return ws.categories.find(category => category.id === ws.selectedId) ?? null;
  };
  const activeCategoryId = () => (scopedToCategory ? currentCategory()?.id ?? null : null);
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
    const scopeBar = /** @type {HTMLElement | null} */ (form.querySelector('.search-scope'));
    const category = currentCategory();
    const showScope = Boolean(scopeBar && category);
    if (!category) scopedToCategory = false;
    if (scopeBar) {
      scopeBar.hidden = !showScope;
      if (category) {
        const allButton = /** @type {HTMLButtonElement | null} */ (scopeBar.querySelector('[data-scope="all"]'));
        const currentButton = /** @type {HTMLButtonElement | null} */ (scopeBar.querySelector('[data-scope="current"]'));
        if (allButton) allButton.setAttribute('aria-pressed', String(!scopedToCategory));
        if (currentButton) {
          currentButton.setAttribute('aria-pressed', String(scopedToCategory));
          if (currentButton.dataset.categoryId !== category.id || currentButton.dataset.categoryName !== category.name) {
            currentButton.dataset.categoryId = category.id;
            currentButton.dataset.categoryName = category.name;
            currentButton.innerHTML = searchScopeCurrentHTML(category);
            currentButton.title = category.name;
          }
        }
      }
    }
    const query = normalizeSearchQuery(value);
    const categoryId = activeCategoryId();
    const matches = query ? searchTasks(state(), query, { categoryId }) : [];
    currentMatches = matches;
    currentScopedToCategory = Boolean(categoryId);
    shownLimit = INITIAL_RESULT_LIMIT;
    const showHistory = !value.trim() && recentSearches.length > 0;
    const results = find(form, '.search-results');
    find(form, '.search-panel').hidden = !query && !showHistory && !showScope;
    find(form, '.search-history-head').hidden = !showHistory;
    find(form, '.search-status').hidden = !query || matches.length > 0;
    results.innerHTML = showHistory
      ? recentSearchesHTML(recentSearches)
      : searchResultsHTML(matches.slice(0, shownLimit), {
          scopedToCategory: currentScopedToCategory,
          totalCount: matches.length,
          shownCount: Math.min(shownLimit, matches.length),
        });
    results.hidden = !showHistory && !matches.length;
    results.scrollTop = 0;
    lastQuery = query;
    lastCategoryId = categoryId;
    lastMatched = matches.length > 0;
    return matches.length ? query : '';
  }
  /** @param {HTMLFormElement} form */
  function showMoreResults(form) {
    if (shownLimit >= currentMatches.length) return;
    const results = find(form, '.search-results');
    const prevCount = Math.min(shownLimit, currentMatches.length);
    shownLimit = Math.min(currentMatches.length, shownLimit + INITIAL_RESULT_LIMIT);
    const nextRows = searchResultsHTML(currentMatches.slice(prevCount, shownLimit), {
      scopedToCategory: currentScopedToCategory,
      totalCount: currentMatches.length,
      shownCount: shownLimit,
    });
    const moreItem = results.querySelector('.search-results-more');
    if (moreItem && typeof results.insertAdjacentHTML === 'function') {
      moreItem.remove();
      results.insertAdjacentHTML('beforeend', nextRows);
    } else {
      results.innerHTML = searchResultsHTML(currentMatches.slice(0, shownLimit), {
        scopedToCategory: currentScopedToCategory,
        totalCount: currentMatches.length,
        shownCount: shownLimit,
      });
    }
  }
  /** @param {HTMLElement} target */
  function setScope(target) {
    const form = formOf(target);
    if (!form) return;
    const next = target.dataset.scope === 'current' && Boolean(currentCategory());
    if (next === scopedToCategory) return;
    scopedToCategory = next;
    renderTaskSearch(form);
  }
  /** @param {HTMLElement} target */
  function clearSearch(target) {
    const form = /** @type {HTMLFormElement} */ (formOf(target));
    if (!form) return;
    const input = inputOf(form);
    input.value = '';
    renderTaskSearch(form);
    input.focus({ preventScroll: true });
  }
  /** @param {HTMLElement} target */
  function useRecentSearch(target) {
    const form = /** @type {HTMLFormElement} */ (formOf(target));
    const input = inputOf(form);
    input.value = target.dataset.query ?? '';
    rememberSearch(renderTaskSearch(form));
    input.focus({ preventScroll: true });
  }
  /** @param {HTMLElement} target */
  function deleteRecentSearch(target) {
    const form = /** @type {HTMLFormElement} */ (formOf(target));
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
  /** @param {HTMLElement} trigger */
  function showTaskSearch(trigger) {
    if (finishSearchClose) return;
    closeEdit();
    closeMenu(false);
    const form = /** @type {HTMLFormElement} */ (document.querySelector('#task-search'));
    const input = inputOf(form);
    const results = find(form, '.search-results');
    input.oninput = () => renderTaskSearch(form);
    results.onclick = event => {
      const target = /** @type {HTMLElement | null} */ (event.target);
      if (target?.closest?.('[data-action="search.more"]')) {
        event.preventDefault();
        showMoreResults(form);
      }
    };
    form.onsubmit = event => {
      event.preventDefault();
      /** @type {HTMLElement | null} */ (results.querySelector('[data-action="search.open"]'))?.click();
    };
    form.onkeydown = event => {
      if (event.isComposing) return;
      if (event.key === 'Tab' && !fullScreen() && !event.altKey && !event.ctrlKey && !event.metaKey) {
        const focusables = [.../** @type {NodeListOf<HTMLElement>} */ (
          form.querySelectorAll('input:not([disabled]):not([hidden]), button:not([disabled]):not([hidden]), a[href], [tabindex]:not([tabindex="-1"])')
        )].filter(el => !el.closest('[hidden], [inert]') && el.getClientRects().length > 0);
        if (focusables.length) {
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          const current = /** @type {HTMLElement | null} */ (document.activeElement);
          if (event.shiftKey && (current === first || !form.contains(current))) {
            event.preventDefault();
            last.focus({ preventScroll: true });
          } else if (!event.shiftKey && (current === last || !form.contains(current))) {
            event.preventDefault();
            first.focus({ preventScroll: true });
          }
        }
        return;
      }
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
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
    scopedToCategory = false;
    recentSearches = readRecentSearches();
    renderTaskSearch(form);
    form.inert = false;
    openTrigger = trigger;
    trigger.setAttribute('aria-expanded', 'true');
    if (fullScreen()) {
      formHome = /** @type {HTMLElement | null} */ (form.previousElementSibling);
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
    const categoryId = activeCategoryId();
    const hadMatches = query
      ? (query === lastQuery && categoryId === lastCategoryId ? lastMatched : searchTasks(state(), query, { categoryId }).length > 0)
      : false;
    if (hadMatches) rememberSearch(query);
    if (searchScreen.open && form.contains(document.activeElement)) /** @type {HTMLElement} */ (document.activeElement).blur();
    form.inert = true;
    const finish = () => {
      finishSearchClose = null;
      currentMatches = [];
      find(form, '.search-panel').hidden = true;
      find(form, '.search-results').replaceChildren();
      const trigger = searchTrigger();
      if (searchScreen.open) {
        searchScreen.close();
        if (formHome?.isConnected) formHome.after(form);
        else (document.querySelector('.topbar') ?? trigger)?.after(form);
      }
      formHome = null;
      surface.classList.remove('search-closing');
      openTrigger?.setAttribute('aria-expanded', 'false');
      openTrigger = null;
      trigger?.setAttribute('aria-expanded', 'false');
      if (restoreFocus) trigger?.focus({ preventScroll: true });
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
    active, show: showTaskSearch, close: closeTaskSearch, clear: clearSearch, setScope, useRecent: useRecentSearch, deleteRecent: deleteRecentSearch,
    closing: () => Boolean(finishSearchClose),
  };
}
