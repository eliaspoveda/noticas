// Lifecycle, views, and motion for #category-manager & list-reorder modals, category name & icon picker dialog,
// new/rename list sheet dialog, category/list arrival animations, and desktop sidebar controls.
import {
  CATEGORY_NAME_LIMIT, LIST_NAME_LIMIT, archivedCategories, archivedLists, hasListTitleText,
  inSharedCategory, isArchivedCategory, isArchivedList, isSharedCategory, isSharedList, uid,
} from './core.js';
import { copy as t, phrases as p, escapeHTML as e } from './text.js';
import {
  button, categoryIconHTML, compactDialogHTML, iconButton, reorderHandleHTML, storageWarningHTML, workspaceLimitHTML,
} from './view.js';
import { icon } from './icons.js';
import { CATEGORY_ICONS, categoryIcon, hasOwnCategoryIcon, suggestCategoryIcon } from './category-icons.js';
import { animateDialogClose, createPanelMotionController, dismissOnBackdrop, mountPopoverMenu, snapshotAccountPanel } from './dialogs.js';
import { createCategoryDialogPosition, syncCategoryManagerActions } from './category-dialog-position.js';
import { attachCategoryDrag, attachListReorderDrag } from './drag.js';
import { attachSheetSwipe } from './sheet-swipe.js';
import { playSound } from './sounds.js';
import { categoryTabsPosition, compactCategoryTabs, selectCategoryTabs, setCompactCategoryTabs } from './category-tabs.js';
import { stripRunsDown } from './drag-input.js';
import { setSidebarCollapsed, sidebarCollapsed } from './sidebar.js';
import { attachSidebarResize, syncSidebarResize } from './sidebar-resize.js';
import { reduce } from './board-motion.js';
import { ease } from './motion.js';
import { positionAccountPanel, sidebarOf } from './settings.js';
import { closestTo, find, findAll, part } from './dom.js';

const ARRIVAL_MS = 260;
const CATEGORY_ADDED_MS = 900;

/** @type {Record<string, string>} */
const ICON_NAMES = t.categoryIcons;
/** @type {Record<string, string[] | undefined>} */
const ICON_WORDS = t.categoryIconWords;

/**
 * @typedef {import('./board-store.js').Category} Category
 * @typedef {import('./board-store.js').List} List
 * @typedef {import('./dialogs.js').OutgoingPanel} OutgoingPanel
 *
 * @typedef {object} CategoryManagerDeps
 * @property {Document} [doc]
 * @property {HTMLElement} app
 * @property {HTMLDialogElement} dialog
 * @property {HTMLDialogElement} categoryManager
 * @property {HTMLDialogElement} taskScreen
 * @property {Pick<MediaQueryList, 'matches'>} narrow
 * @property {import('./board-store.js').BoardStore} store
 * @property {unknown} shared Shared lists, when this device has them.
 * @property {() => { id?: string | null } | null} getAccount
 * @property {() => import('./toasts.js').Toasts} getToasts
 * @property {() => Pick<ReturnType<typeof import('./category-bar.js').attachCategoryBar>, 'shown' | 'tab'> | null} getCategoryBar
 * @property {() => { isDragging: () => boolean } | null} getDragController
 * @property {() => { interrupt: () => void } | null} getListNavigation
 * @property {() => {
 *   moveCategory: (categoryId: string, index: number) => void,
 *   moveList: (listId: string, index: number, options?: { render?: boolean }) => boolean,
 * }} getCategoryListOps
 * @property {() => {
 *   prepareManagerTransition: () => { fromSettings: boolean, beside: boolean, outgoing: OutgoingPanel | null },
 *   returnFromCategoryManager: (options: { outgoing: OutgoingPanel | null, beside: boolean, returnAction?: string }) => void,
 *   openDialog: (content: string, returnTo?: HTMLElement | null) => void,
 *   closeDialog: (force?: boolean) => void,
 *   dismissDialog: (force?: boolean) => void,
 *   setDialogDirty: (dirty: () => boolean) => void,
 *   getDialogReturn: () => Element | null,
 *   setDialogReturn: (element: HTMLElement | null | undefined) => void,
 *   settingsTrigger: () => HTMLElement | null,
 * }} getSettingsController
 * @property {() => () => void} getRefreshStatus
 * @property {() => (restoreFocus?: boolean) => void} getCloseMenu
 * @property {() => () => void} getTrackOverlayHistory
 * @property {() => () => void} getReleaseOverlayHistory
 * @property {import('./board-dispatch.js').Dispatch} dispatch
 * @property {import('./board-store.js').SelectCategory} selectCategory
 * @property {import('./board-store.js').FocusCategory} focusCategory
 * @property {() => HTMLElement | null} categoryPickerTrigger
 * @property {(listId: string) => HTMLElement | null} listTab
 * @property {(listId: string) => string} listMenuSelector
 * @property {import('./board-store.js').ShowList} showList
 * @property {() => boolean} compactCategories
 * @property {import('./drag.js').DragFeedback} dragFeedback
 * @property {(within?: HTMLElement) => void} hideTooltip
 * @property {import('./board-store.js').Pulse} pulse
 */

/** @param {CategoryManagerDeps} deps */
export function createCategoryManagerController(deps) {
  const {
    doc = document, app, dialog, categoryManager, taskScreen, narrow, store, shared, getAccount,
    getToasts, getCategoryBar, getDragController, getListNavigation, getCategoryListOps, getSettingsController,
    getRefreshStatus, getCloseMenu, getTrackOverlayHistory, getReleaseOverlayHistory,
    dispatch, selectCategory, focusCategory, categoryPickerTrigger, listTab, listMenuSelector, showList,
    compactCategories, dragFeedback, hideTooltip, pulse,
  } = deps;

  const categoryManagerMotion = createPanelMotionController(categoryManager);
  const categoryDialogPosition = createCategoryDialogPosition(categoryManager, dialog, compactCategories, () => narrow.matches);

  /** @type {import('./drag.js').ReorderDrag | null} */
  let categoryManagerDrag = null;
  /** @type {'categories' | 'lists'} */
  let managerMode = 'categories';
  let managerShowsArchived = false;
  let archivedFromManager = false;
  /** @type {string | null} */
  let pendingCategoryPulse = null;

  function updateDialogClasses() {
    const trigger = dialog.open ? dialog.dataset.categoryTrigger : undefined;
    const { classList } = doc.body;
    const managerFullScreen = categoryManager.open && categoryManager.hasAttribute('data-full-screen');
    const managerSlideUp = categoryManager.open && categoryManager.hasAttribute('data-slide-up');
    classList.toggle('category-manager-open', categoryManager.open);
    classList.toggle('category-manager-full-screen', managerFullScreen);
    classList.toggle('category-manager-slide-up', managerSlideUp);
    classList.toggle('category-manager-closing', managerSlideUp && categoryManager.classList.contains('category-manager-closing'));
    classList.toggle('category-editor-open', Boolean(trigger));
    classList.toggle('category-editor-picker', trigger === 'picker');
  }

  const dialogState = new MutationObserver(updateDialogClasses);
  for (const element of [dialog, categoryManager]) {
    dialogState.observe(element, {
      attributes: true,
      attributeFilter: ['open', 'data-category-trigger', 'data-full-screen', 'data-slide-up', 'class'],
    });
  }

  const categoryManagerResizeObserver = typeof ResizeObserver === 'function'
    ? new ResizeObserver(() => {
      if (categoryManager.open) syncCategoryManagerActions(categoryManager);
    })
    : null;

  function observeCategoryManagerLayout() {
    categoryManagerResizeObserver?.disconnect();
    if (!categoryManager.open) return;
    const panel = categoryManager.querySelector(':scope > .compact-dialog');
    const list = categoryManager.querySelector('.managed-categories');
    if (panel) categoryManagerResizeObserver?.observe(panel);
    if (list) categoryManagerResizeObserver?.observe(list);
    syncCategoryManagerActions(categoryManager);
  }

  const fullScreenManager = () => categoryManager.hasAttribute('data-full-screen');
  const categoryManagerFromSettings = () => categoryManager.hasAttribute('data-from-settings');
  const managerCloseButton = () => [...findAll(categoryManager, '[data-action="category.manage-close"], [data-action="dialog.back"]')]
    .find(btn => btn.checkVisibility()) ?? null;
  const cancelCategoryManagerMotion = () => categoryManagerMotion.cancel();

  function reopenAfterChildDialog() {
    categoryDialogPosition.prepare();
    categoryManager.showModal();
    observeCategoryManagerLayout();
  }

  /**
   * Without an `action`, focus stays where it is.
   * @param {string} [focusId] The category or list whose button gets focus.
   * @param {string} [action] The button that gets it.
   */
  function renderCategoryManager(focusId, action) {
    hideTooltip(categoryManager);
    categoryManagerDrag?.cancel();
    const { state } = store;
    const content = part(categoryManager, '.category-manager-categories');
    const archived = archivedCategories(state);
    const archivedListEntries = archivedLists(state);
    const hasArchived = archived.length || archivedListEntries.length;
    if (managerShowsArchived) {
      categoryManagerDrag = null;
      const categoryRows = archived.length
        ? `${archivedListEntries.length ? `<h3 class="archived-section-heading">${t.archivedCategoriesHeading}</h3>` : ''}<ol class="archived-category-rows" role="list">${archived.map((/** @type {Category} */ category) => {
          const { id, name } = category;
          const attrs = `data-id="${e(id)}"`;
          return `<li data-managed-category="${e(id)}">
            <button type="button" class="managed-category-edit" data-action="category.open-archived" ${attrs} aria-label="${e(p.openName(name))}">
              ${categoryIconHTML(category)}<span class="managed-category-name">${e(name)}</span>
            </button>
            ${iconButton('category.unarchive', p.unarchiveName(name), 'unarchive', attrs, t.unarchive)}
            ${iconButton('category.delete', `Delete ${name}`, 'trash', attrs, t.delete)}</li>`;
        }).join('')}</ol>` : '';
      const listRows = archivedListEntries.length
        ? `${archived.length ? `<h3 class="archived-section-heading">${t.archivedListsHeading}</h3>` : ''}<ol class="archived-category-rows" role="list">${archivedListEntries.map((/** @type {{ category: Category, list: List }} */ { category, list }) => {
          const { id, name } = list;
          const attrs = `data-id="${e(id)}" data-category-id="${e(category.id)}"`;
          const sharedList = isSharedList(list) && !inSharedCategory(list);
          return `<li data-managed-list="${e(id)}">
            <div class="archived-list-info">
              ${categoryIconHTML(category)}<span class="archived-list-label"><span class="managed-category-name">${e(name)}</span><span class="archived-list-category">${e(category.name)}</span></span>
            </div>
            ${iconButton('list.unarchive', p.unarchiveName(name), 'unarchive', attrs, t.unarchive)}
            ${!sharedList ? iconButton('list.delete', `Delete ${name}`, 'trash', attrs, t.delete) : ''}</li>`;
        }).join('')}</ol>` : '';
      content.innerHTML = hasArchived
        ? categoryRows + listRows
        : `<p class="dialog-description">${t.noArchivedCategories}</p>`;
      if (categoryManager.open) observeCategoryManagerLayout();
      if (action && focusId) {
        const escapedFocus = CSS.escape(focusId);
        const escapedAction = CSS.escape(action);
        (find(content, `[data-managed-category="${escapedFocus}"] [data-action="${escapedAction}"], [data-managed-list="${escapedFocus}"] [data-action="${escapedAction}"]`)
          || managerCloseButton())?.focus();
      } else if (action) managerCloseButton()?.focus();
      return;
    }
    if (managerMode === 'lists') {
      const cat = store.current();
      const activeLists = cat ? cat.lists.filter(list => !isArchivedList(list)) : [];
      const rows = activeLists.map(list => {
        const { id, name } = list;
        const attrs = `data-id="${e(id)}"`;
        const sharedStandalone = isSharedList(list) && !inSharedCategory(list);
        return `<li data-managed-list="${e(id)}">
          ${reorderHandleHTML(name, 'category-drag-handle', 'list-reorder-help', activeLists.length === 1)}
          <button type="button" class="managed-category-edit" data-action="list.rename-dialog" ${attrs} aria-label="${e(`Rename ${name}`)}">
            <span class="managed-category-name">${e(name)}</span>
            ${sharedStandalone ? icon('people') : ''}
          </button>
          ${!sharedStandalone ? iconButton('list.archive', p.archiveName(name), 'archive', attrs, t.archiveList) : ''}
          ${iconButton('list.delete', `Delete ${name}`, 'trash', attrs, t.delete)}</li>`;
      });
      content.innerHTML = (rows.length ? `<ol class="managed-categories" role="list">${rows.join('')}</ol>`
        : `<p class="dialog-description">${t.noListsToEdit}</p>`)
        + (hasArchived ? `<button type="button" class="archived-categories-link" data-action="category.archived-view" aria-haspopup="dialog">
            ${icon('archive')}<span>${t.archivedCategoriesTitle}</span>${icon('chevron-right')}</button>` : '');
      const listEl = find(content, '.managed-categories');
      categoryManagerDrag = listEl && activeLists.length > 1 ? attachListReorderDrag({
        ...dragFeedback, dialog: categoryManager, list: listEl,
        onDrop(id, index) {
          const activeId = find(app, '.list-tab[aria-current]')?.dataset.id;
          getCategoryListOps().moveList(id, index, { render: true });
          if (activeId) showList(activeId);
        },
      }) : null;
      if (categoryManager.open) observeCategoryManagerLayout();
      if (action) {
        const control = (focusId && find(content, `[data-managed-list="${CSS.escape(focusId)}"] [data-action="${CSS.escape(action)}"]`))
          || managerCloseButton();
        control?.focus();
      }
      return;
    }
    const active = state.categories.filter(category => !isArchivedCategory(category));
    const canShare = Boolean(shared && getAccount?.()?.id);
    const rows = active.map(category => {
      const { id, name } = category;
      const attrs = `data-id="${e(id)}"`;
      const sharedCat = isSharedCategory(category);
      const shareLabel = sharedCat ? t.sharing : t.shareCategory;
      return `<li data-managed-category="${e(id)}">
        ${reorderHandleHTML(name, 'category-drag-handle', 'category-manager-drag-help', active.length === 1)}
        <button type="button" class="managed-category-edit" data-action="category.rename" ${attrs} aria-label="${e(`Edit ${name}`)}">
          ${categoryIconHTML(category)}<span class="managed-category-name">${e(name)}</span>
        </button>
        ${canShare ? iconButton('category.share', `${shareLabel} ${name}`, 'people', `${attrs} aria-haspopup="dialog"`, shareLabel) : ''}
        ${active.length > 1 ? iconButton('category.archive', p.archiveName(name), 'archive', attrs, t.archiveCategory) : ''}
        ${iconButton('category.delete', `Delete ${name}`, 'trash', attrs, t.delete)}</li>`;
    });
    content.innerHTML = (rows.length ? `<ol class="managed-categories" role="list">${rows.join('')}</ol>`
      : `<p class="dialog-description">${t.noCategoriesToEdit}</p>`)
      + (hasArchived ? `<button type="button" class="archived-categories-link" data-action="category.archived-view" aria-haspopup="dialog">
          ${icon('archive')}<span>${t.archivedCategoriesTitle}</span>${icon('chevron-right')}</button>` : '');
    const list = find(content, '.managed-categories');
    categoryManagerDrag = list ? attachCategoryDrag({
      ...dragFeedback, list, dialog: categoryManager, onDrop: getCategoryListOps().moveCategory,
    }) : null;
    if (categoryManager.open) observeCategoryManagerLayout();
    if (action) {
      const row = focusId ? find(content, `[data-managed-category="${CSS.escape(focusId)}"]`) : null;
      ((row && find(row, `[data-action="${CSS.escape(action)}"]`)) || managerCloseButton())?.focus();
    }
  }

  function renderCategoryManagerShell() {
    const fromSettings = categoryManagerFromSettings();
    const fromSidebar = categoryManager.classList.contains('beside');
    const managingLists = managerMode === 'lists';
    const back = managerShowsArchived ? archivedFromManager || fromSettings : fromSettings;
    const title = managerShowsArchived ? t.archivedCategoriesTitle : managingLists ? t.manageLists : t.manageCategories;
    const addAction = managingLists
      ? button('list.add', t.newList, 'plus', 'secondary-button category-manager-add', 'aria-haspopup="dialog"')
      : button('category.add', t.newCategory, 'plus', 'secondary-button category-manager-add', 'aria-haspopup="dialog"');
    const help = managingLists
      ? `<p class="sr-only" id="list-reorder-help">${t.reorderListsHelp}</p>`
      : `<p class="sr-only" id="category-manager-drag-help">${t.categoryMoveHelp}</p>`;
    categoryManager.innerHTML = compactDialogHTML(title, `
      ${managerShowsArchived ? '' : storageWarningHTML('category-manager-warning')}
      <div class="category-manager-categories"></div>
      ${help}
      <div class="sr-only" role="status" aria-live="polite" aria-atomic="true"></div>`,
    (managerShowsArchived ? '' : addAction) + button('category.manage-close', t.done, null, 'primary-button'),
    { wide: true, titleId: 'category-manager-title', headerBack: back, headerClose: !back, headerBladeClose: fromSidebar && !back, closeAction: 'category.manage-close' });
    const backButton = find(categoryManager, '[data-action="dialog.back"]');
    if (backButton) {
      backButton.onclick = managerShowsArchived && archivedFromManager
        ? () => switchCategoryManagerView(false) : () => returnToSettingsFromCategoryManager();
    }
    renderCategoryManager();
  }

  /** @param {{ slideUp?: boolean, archived?: boolean, trigger?: HTMLElement | null }} [options] */
  function manageCategories({ slideUp = false, archived = false, trigger = null } = {}) {
    const { fromSettings, beside: fromSettingsBeside, outgoing } = getSettingsController().prepareManagerTransition();
    const fromSidebar = !fromSettings && Boolean(sidebarOf(trigger));
    getCloseMenu()();
    cancelCategoryManagerMotion();
    categoryManager.classList.remove('category-manager-closing', 'dialog-closing', 'dialog-navigating', 'account-panel-dialog', 'beside');
    categoryManager.toggleAttribute('data-from-settings', fromSettings);
    if (fromSettings || fromSidebar) {
      categoryManager.removeAttribute('data-category-positioned');
      categoryManager.removeAttribute('data-full-screen');
      categoryManager.removeAttribute('data-slide-up');
      categoryManager.classList.add('account-panel-dialog');
      if (fromSettings) categoryManager.classList.add('dialog-navigating');
      positionAccountPanel(categoryManager, fromSettings ? null : trigger);
      if (fromSettings) categoryManager.classList.toggle('beside', fromSettingsBeside);
    } else {
      categoryDialogPosition.prepare();
      categoryManager.toggleAttribute('data-slide-up', Boolean(slideUp && fullScreenManager()));
    }
    managerMode = 'categories';
    managerShowsArchived = archived;
    archivedFromManager = false;
    renderCategoryManagerShell();
    getRefreshStatus()();
    categoryManager.showModal();
    observeCategoryManagerLayout();
    if (fromSettings && outgoing) categoryManagerMotion.start('forward', outgoing);
    else if (fromSidebar || (!fromSettings && fullScreenManager())) playSound('bladeOpen');
    getToasts().render();
    find(categoryManager, '#category-manager-title')?.focus({ preventScroll: true });
    getTrackOverlayHistory()();
  }

  /** @param {boolean} archived */
  function switchCategoryManagerView(archived) {
    if (!categoryManager.open) return;
    categoryManagerDrag?.cancel();
    managerShowsArchived = archived;
    archivedFromManager = archived;
    renderCategoryManagerShell();
    getRefreshStatus()();
    if (categoryManager.open) observeCategoryManagerLayout();
    const focus = archived ? find(categoryManager, '#category-manager-title')
      : find(categoryManager, '[data-action="category.archived-view"]') || find(categoryManager, '#category-manager-title');
    focus?.focus({ preventScroll: true });
  }

  function returnToSettingsFromCategoryManager() {
    if (!categoryManager.open || !categoryManagerFromSettings()) return;
    categoryManagerDrag?.cancel();
    cancelCategoryManagerMotion();
    const beside = categoryManager.classList.contains('beside');
    const outgoing = !reduce.matches ? snapshotAccountPanel(categoryManager, categoryManager.getBoundingClientRect()) : null;
    const returnAction = managerShowsArchived && !archivedFromManager ? 'category.archived' : 'category.manage';
    categoryManager.close();
    getSettingsController().returnFromCategoryManager({ outgoing, beside, returnAction });
  }

  function closeCategoryManager({ animate = true } = {}) {
    if (!categoryManager.open || categoryManager.classList.contains('category-manager-closing') || categoryManager.classList.contains('dialog-closing')) return;
    categoryManagerDrag?.cancel();
    const fullScreen = fullScreenManager();
    const blade = categoryManager.classList.contains('account-panel-dialog');
    const slideUp = categoryManager.hasAttribute('data-slide-up');
    if (fullScreen || blade) playSound('bladeClose');
    if (blade && animate && !reduce.matches) {
      cancelCategoryManagerMotion();
      const content = categoryManager.firstElementChild;
      animateDialogClose(categoryManager, {
        closingClass: 'dialog-closing',
        getAnimations: () => [...categoryManager.getAnimations(), ...(content ? content.getAnimations() : [])],
        stillClosing: () => Boolean(content?.isConnected) && categoryManager.classList.contains('dialog-closing'),
      });
      return;
    }
    if (!slideUp || !animate || reduce.matches) return categoryManager.close();
    animateDialogClose(categoryManager, {
      closingClass: 'category-manager-closing',
      waitForFrame: true,
      getAnimations: () => categoryManager.getAnimations(),
    });
  }

  function openListReorder({ haptic = true } = {}) {
    const cat = store.current();
    if (!cat || dialog.open || categoryManager.open || taskScreen.open || getDragController()?.isDragging()) return false;
    store.activeInlineEdit?.();
    getCloseMenu()(false);
    getListNavigation()?.interrupt();
    cancelCategoryManagerMotion();
    categoryManager.classList.remove('category-manager-closing', 'dialog-closing', 'dialog-navigating', 'account-panel-dialog', 'beside');
    categoryManager.removeAttribute('data-from-settings');
    categoryDialogPosition.prepare();
    categoryManager.toggleAttribute('data-slide-up', Boolean(fullScreenManager()));
    managerMode = 'lists';
    managerShowsArchived = false;
    archivedFromManager = false;
    renderCategoryManagerShell();
    getRefreshStatus()();
    categoryManager.showModal();
    observeCategoryManagerLayout();
    if (fullScreenManager()) playSound('bladeOpen');
    getToasts().render();
    find(categoryManager, '#category-manager-title')?.focus({ preventScroll: true });
    getTrackOverlayHistory()();
    if (haptic) pulse('pickup');
    return true;
  }

  // ---- Category & list arrival animations ----

  function fadeInFirstLists() {
    if (reduce.matches) return;
    for (const element of app.querySelectorAll('#category-panel, .category-tabs, .category-tab-actions, [data-action="search"]')) {
      element.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 320, easing: 'ease-out', fill: 'backwards' });
    }
  }

  /**
   * @param {HTMLElement | null | undefined} element
   * @param {{ delay?: number, inert?: boolean, from?: { transform?: string, translate?: string } }} [options]
   */
  function animateArrival(element, { delay = 0, inert = false, from = { transform: 'translateY(10px) scale(.96)' } } = {}) {
    if (reduce.matches || !element?.isConnected) return;
    if (inert) element.inert = true;
    const rest = Object.fromEntries(/** @type {(keyof typeof from)[]} */ (Object.keys(from)).map(property => [property, property === 'transform' ? 'none' : getComputedStyle(element)[property]]));
    const arrival = element.animate([{ opacity: 0, ...from }, { opacity: 1, ...rest }],
      { delay, duration: ARRIVAL_MS, easing: ease, fill: 'backwards' });
    const enable = () => { element.inert = false; };
    if (inert) arrival.finished.then(enable, enable);
  }

  /** @param {string} id @param {number} [delay] */
  function pulseNewCategory(id, delay = 0) {
    const dialogReturn = getSettingsController().getDialogReturn();
    if (categoryManager.open || (dialog.open && categoryManager.contains(dialogReturn))) {
      pendingCategoryPulse = id;
      return;
    }
    const categoryBar = getCategoryBar();
    const entry = categoryBar?.shown() ? categoryBar.tab(id) : doc.getElementById(`category-tab-${id}`);
    if (!entry?.checkVisibility()) return;
    const glow = entry.matches('.category-bar-tab') ? entry.closest('.category-bar') : entry;
    const start = () => {
      for (const element of [entry, glow]) element?.classList.remove('category-added');
      void entry.offsetWidth;
      for (const element of [entry, glow]) element?.classList.add('category-added');
      setTimeout(() => { for (const element of [entry, glow]) element?.classList.remove('category-added'); }, CATEGORY_ADDED_MS);
    };
    if (delay) setTimeout(start, delay);
    else start();
  }

  /** @param {string} id */
  function animateCategoryArrival(id) {
    pulseNewCategory(id);
    animateArrival(find(app, '#board'), { from: { translate: '14px 0' } });
  }

  function settleCategoryAddButtons() {
    const buttons = doc.querySelectorAll('.category-add-row');
    for (const btn of buttons) btn.classList.add('category-add-settling');
    requestAnimationFrame(() => requestAnimationFrame(() => {
      for (const btn of buttons) btn.classList.remove('category-add-settling');
    }));
  }

  // ---- Category name & icon picker dialog and new/rename list dialog ----

  /** @param {string} name @param {string} query */
  function matchesCategoryIcon(name, query) {
    if (!query) return true;
    if (name.includes(query)) return true;
    if (ICON_NAMES[name].toLocaleLowerCase().includes(query)) return true;
    return (ICON_WORDS[name] ?? []).some(word => word.includes(query));
  }

  /** @param {string} selected */
  function categoryIconTriggerHTML(selected) {
    const label = ICON_NAMES[selected] ?? selected;
    return `<button type="button" class="category-icon-trigger" data-icon="${e(selected)}"
      aria-haspopup="dialog" aria-expanded="false" aria-label="${e(`${t.categoryIcon}: ${label}`)}"
      data-tooltip="${e(t.categoryIcon)}"><span class="category-icon-trigger-glyph">${icon(selected)}</span><span class="category-icon-trigger-caret" aria-hidden="true">${icon('chevron-down')}</span></button>`;
  }

  /**
   * @param {HTMLElement} trigger
   * @param {{ initial: string, follows: boolean, onChange?: ((name: string) => void) | null, returnFocus?: HTMLElement | null }} options
   *   With `follows`, the icon follows the name being typed until one is picked.
   */
  function createCategoryIconPicker(trigger, { initial, follows, onChange = null, returnFocus = null }) {
    let selected = initial;
    /** @type {HTMLElement | null} */
    let panel = null;
    /** @type {HTMLElement | null} */
    let backdrop = null;
    /** @type {AbortController | null} */
    let popoverEvents = null;

    /** @param {string} name */
    function updateTrigger(name) {
      selected = name;
      trigger.dataset.icon = name;
      const glyph = trigger.querySelector('.category-icon-trigger-glyph');
      if (glyph) glyph.innerHTML = icon(name);
      else trigger.innerHTML = icon(name);
      trigger.setAttribute('aria-label', `${t.categoryIcon}: ${ICON_NAMES[name] ?? name}`);
      onChange?.(name);
    }

    function close({ restoreFocus = false } = {}) {
      if (!panel) return;
      const closingPanel = panel;
      const closingBackdrop = backdrop;
      hideTooltip(closingPanel);
      popoverEvents?.abort();
      popoverEvents = null;
      backdrop = null;
      panel = null;
      trigger.setAttribute('aria-expanded', 'false');
      const focusTarget = returnFocus || trigger;
      if (restoreFocus && focusTarget.isConnected) focusTarget.focus({ preventScroll: true });
      const remove = () => {
        closingBackdrop?.remove();
        closingPanel.remove();
      };
      if (reduce.matches || !closingPanel.isConnected) return remove();
      closingPanel.inert = true;
      closingPanel.classList.add('is-closing');
      closingBackdrop?.classList.add('is-closing');
      const animations = [
        ...(closingPanel.getAnimations?.() ?? []),
        ...(closingBackdrop?.getAnimations?.() ?? []),
      ];
      if (!animations.length) return remove();
      Promise.all(animations.map(animation => animation.finished)).then(remove, remove);
    }

    function open() {
      if (panel) { close({ restoreFocus: true }); return; }
      const menu = doc.createElement('div');
      menu.className = 'popover-menu category-icon-popover';
      menu.setAttribute('role', 'dialog');
      menu.setAttribute('aria-label', t.categoryIcon);
      const optionMarkup = CATEGORY_ICONS.map(name => `<button type="button" class="category-icon-option" role="radio" data-icon="${name}"
        aria-checked="${name === selected}" tabindex="${name === selected ? 0 : -1}" aria-label="${e(ICON_NAMES[name])}"
        data-tooltip="${e(ICON_NAMES[name])}">${icon(name)}</button>`).join('');
      menu.innerHTML = `<div class="category-icon-sheet-header">
        <button type="button" class="icon-button category-icon-sheet-back" aria-label="${e(t.back)}">${icon('back')}</button>
        <h3 class="category-icon-sheet-title">${e(t.categoryIconTitle)}</h3>
        <span aria-hidden="true"></span>
      </div>
      <div class="category-icon-search">
        ${icon('search')}
        <input type="search" class="category-icon-search-input" placeholder="${e(t.searchIcons)}"
          aria-label="${e(t.searchIcons)}" autocomplete="off" spellcheck="false" data-1p-ignore data-bwignore="true">
      </div>
      <div class="category-icon-grid" role="radiogroup" aria-label="${e(t.categoryIcon)}">${optionMarkup}</div>
      <p class="category-icon-empty" hidden>${e(t.noMatchingIcons)}</p>`;

      const backButton = part(menu, '.category-icon-sheet-back');
      /** @type {HTMLInputElement} */
      const searchInput = part(menu, '.category-icon-search-input');
      const grid = part(menu, '.category-icon-grid');
      const empty = part(menu, '.category-icon-empty');
      const options = [...findAll(grid, '.category-icon-option')];
      /** @param {HTMLElement} option */
      const iconOf = option => /** @type {string} */ (option.dataset.icon);

      backButton.addEventListener('click', () => close({ restoreFocus: true }));

      /** @param {string} raw */
      function filter(raw) {
        const query = raw.trim().toLocaleLowerCase();
        /** @type {HTMLElement | null} */
        let firstVisible = null;
        /** @type {HTMLElement | null} */
        let selectedVisible = null;
        for (const option of options) {
          const visible = matchesCategoryIcon(iconOf(option), query);
          option.hidden = !visible;
          option.tabIndex = -1;
          if (!visible) continue;
          if (!firstVisible) firstVisible = option;
          if (option.dataset.icon === selected) selectedVisible = option;
        }
        const focusTarget = selectedVisible || firstVisible;
        if (focusTarget) focusTarget.tabIndex = 0;
        empty.hidden = Boolean(firstVisible);
        grid.hidden = !firstVisible;
      }

      /** @param {string} name */
      function pick(name) {
        follows = false;
        updateTrigger(name);
        close({ restoreFocus: true });
      }

      searchInput.addEventListener('input', () => filter(searchInput.value));
      searchInput.addEventListener('keydown', event => {
        if (event.key === 'Enter') {
          event.preventDefault();
          const first = options.find(option => !option.hidden);
          if (first) pick(iconOf(first));
        } else if (event.key === 'ArrowDown') {
          const target = options.find(option => !option.hidden && option.dataset.icon === selected)
            || options.find(option => !option.hidden);
          if (target) {
            event.preventDefault();
            target.focus();
          }
        }
      });

      grid.addEventListener('click', event => {
        const option = closestTo(event.target, '.category-icon-option');
        if (option) pick(iconOf(option));
      });

      grid.addEventListener('keydown', event => {
        const visible = options.filter(option => !option.hidden);
        if (!visible.length) return;
        const current = visible.indexOf(/** @type {HTMLElement} */ (doc.activeElement));
        const columns = Math.max(1, getComputedStyle(grid).gridTemplateColumns.split(' ').length);
        /** @type {Record<string, number | undefined>} */
        const steps = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns, ArrowUp: -columns };
        const rtl = getComputedStyle(grid).direction === 'rtl';
        let step = steps[event.key];
        if (event.key === 'Home' || event.key === 'End') step = 0;
        if (step === undefined) return;
        event.preventDefault();
        if (rtl && Math.abs(step) === 1) step = -step;
        if (event.key === 'ArrowUp' && current >= 0 && current < columns) {
          searchInput.focus();
          return;
        }
        const index = current >= 0 ? current : 0;
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? visible.length - 1
          : Math.max(0, Math.min(visible.length - 1, index + step));
        for (const option of visible) option.tabIndex = -1;
        visible[next].tabIndex = 0;
        visible[next].focus();
      });

      menu.addEventListener('touchstart', event => event.stopPropagation(), { passive: true });
      menu.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          close({ restoreFocus: true });
        }
      });

      const mobileSheet = compactCategories();
      panel = menu;
      popoverEvents = new AbortController();
      const { signal } = popoverEvents;
      dialog.addEventListener('cancel', event => {
        event.preventDefault();
        event.stopImmediatePropagation();
        close({ restoreFocus: true });
      }, { capture: true, signal });
      if (!mobileSheet) window.addEventListener('resize', () => close(), { signal });

      const mounted = mountPopoverMenu({
        anchor: trigger,
        menu,
        align: 'left',
        heightCap: 480,
        animate: !mobileSheet && !reduce.matches,
        onClose: () => close({ restoreFocus: true }),
      });
      backdrop = mounted.backdrop;
      backdrop.classList.add('category-icon-backdrop');
      if (mobileSheet) {
        menu.style.cssText = '';
        backButton.focus({ preventScroll: true });
      } else {
        menu.style.height = `${menu.offsetHeight}px`;
        searchInput.focus({ preventScroll: true });
      }
    }

    trigger.addEventListener('click', open);
    dialog.addEventListener('close', () => close(), { once: true });

    return {
      value: () => selected,
      /** @param {string} name */
      suggest(name) {
        if (follows) updateTrigger(suggestCategoryIcon(name));
      },
      close,
    };
  }

  /**
   * @param {string | null} [id] The category to edit, or none for a new one.
   * @param {HTMLElement | null} [returnTo]
   */
  function categoryNameDialog(id = null, returnTo = null) {
    store.activeInlineEdit?.();
    const settings = getSettingsController();
    const trigger = store.menu?.trigger || returnTo;
    const entity = store.state.categories.find(c => c.id === id);
    const original = entity?.name || '';
    const initialIcon = entity ? categoryIcon(entity) : suggestCategoryIcon('');
    const heading = entity ? t.renameCategory : t.newCategory;
    const mobileSheet = compactCategories();

    /** @param {string} name @param {string} chosenIcon @param {() => void} close */
    function commitCategory(name, chosenIcon, close) {
      const message = !entity ? p.created(name) : name !== entity.name ? p.renamed(name) : p.iconChanged(name);
      const action = entity ? /** @type {const} */ ({ type: 'category.rename', name, icon: chosenIcon, categoryId: entity.id })
        : /** @type {const} */ ({ type: 'category.add', name, icon: chosenIcon });
      if (!dispatch(action, { message })) return;
      if (!entity) {
        // Adding a category selects it.
        animateCategoryArrival(/** @type {string} */ (store.state.selectedId));
        playSound('categoryAdd');
        settleCategoryAddButtons();
      }
      close();
      if (categoryManager.open) renderCategoryManager(entity?.id, entity ? 'category.rename' : undefined);
      else focusCategory(entity?.id ?? store.state.selectedId, { quietly: !entity });
    }

    if (mobileSheet) {
      settings.openDialog(`<form class="new-list-page category-name-sheet">
        <header class="new-list-header">
          <h2 id="dialog-title" class="new-list-heading">${e(heading)}</h2>
        </header>
        <div class="new-list-body">
          <div class="category-name-row">
            ${categoryIconTriggerHTML(initialIcon)}
            <label class="sr-only" for="category-title">${t.categoryName}</label>
            <input id="category-title" type="text" maxlength="${CATEGORY_NAME_LIMIT}" value="${e(original)}"
              placeholder="${e(t.categoryName)}" required autofocus
              autocapitalize="sentences" autocomplete="off" enterkeyhint="done" data-1p-ignore data-bwignore="true">
          </div>
          ${workspaceLimitHTML}
        </div>
        <footer class="new-list-footer">
          <button class="fullscreen-primary-action" type="submit" disabled>${entity ? t.saveTask : t.create}</button>
        </footer>
      </form>`, returnTo);
      if (trigger?.matches?.('#desktop-category-add') || (trigger && categoryManager.contains(trigger))) {
        dialog.dataset.categoryTrigger = 'picker';
      }
      /** @type {HTMLFormElement} */
      const form = part(dialog, 'form');
      /** @type {HTMLInputElement} */
      const input = part(form, '#category-title');
      /** @type {HTMLButtonElement} */
      const submit = part(form, '[type="submit"]');
      if (entity) input.setSelectionRange(input.value.length, input.value.length);
      const syncSubmit = () => {
        const value = input.value.trim();
        const changed = !entity || value !== original || iconPicker.value() !== initialIcon;
        submit.disabled = !value || !changed;
      };
      const iconPicker = createCategoryIconPicker(part(form, '.category-icon-trigger'), {
        initial: initialIcon,
        follows: !entity || !hasOwnCategoryIcon(entity),
        onChange: () => syncSubmit(),
        returnFocus: input,
      });
      syncSubmit();
      const swipeEvents = new AbortController();
      attachSheetSwipe(dialog, dialog, { signal: swipeEvents.signal, dismiss: () => settings.dismissDialog() });
      dialog.addEventListener('close', () => swipeEvents.abort(), { once: true });
      settings.setDialogDirty(() => (entity
        ? input.value.trim() !== original || iconPicker.value() !== initialIcon
        : Boolean(input.value.trim())));
      input.addEventListener('input', () => {
        input.setCustomValidity('');
        iconPicker.suggest(input.value);
        syncSubmit();
      });
      form.addEventListener('submit', event => {
        event.preventDefault();
        const name = input.value.trim();
        if (!name) return;
        const chosenIcon = iconPicker.value();
        if (entity && name === original && chosenIcon === initialIcon) { settings.dismissDialog(true); return; }
        commitCategory(name, chosenIcon, () => settings.dismissDialog(true));
      });
      return;
    }

    const field = `<div class="category-name-row">
      ${categoryIconTriggerHTML(initialIcon)}
      <input id="category-title" class="dialog-field" type="text" required maxlength="${CATEGORY_NAME_LIMIT}" value="${e(original)}"
        autocapitalize="sentences" autocomplete="off" data-1p-ignore data-bwignore="true" aria-label="${t.categoryName}" placeholder="${t.categoryName}">
    </div>
    ${workspaceLimitHTML}`;
    const actions = `${button('dialog.close', t.cancel, null, 'secondary-button')}
      <button class="primary-button" type="submit">${entity ? t.save : t.create}</button>`;
    settings.openDialog(compactDialogHTML(heading, field, actions, { form: true }), returnTo);
    if (trigger?.matches?.('#desktop-category-add') || (trigger && categoryManager.contains(trigger))) {
      dialog.dataset.categoryTrigger = 'picker';
    }
    /** @type {HTMLInputElement} */
    const input = part(dialog, '#category-title');
    const iconPicker = createCategoryIconPicker(part(dialog, '.category-icon-trigger'), {
      initial: initialIcon,
      follows: !entity || !hasOwnCategoryIcon(entity),
    });
    input.focus();
    input.select();
    settings.setDialogDirty(() => input.value !== original || iconPicker.value() !== initialIcon);
    part(dialog, 'form').onsubmit = event => {
      event.preventDefault();
      const name = input.value.trim();
      if (!name) { input.setCustomValidity('Please enter a name.'); input.reportValidity(); return; }
      const chosenIcon = iconPicker.value();
      if (entity && name === original && chosenIcon === initialIcon) { settings.closeDialog(true); return; }
      commitCategory(name, chosenIcon, () => settings.closeDialog(true));
    };
    input.oninput = () => {
      input.setCustomValidity('');
      iconPicker.suggest(input.value);
    };
  }

  /** @param {{ categoryId: string, list?: List | null, trigger: HTMLElement }} options The list to rename, or none for a new one. */
  function listNamePage({ categoryId, list = null, trigger }) {
    store.activeInlineEdit?.();
    const settings = getSettingsController();
    const cat = store.state.categories.find(c => c.id === categoryId);
    const isRename = list !== null;
    const label = isRename ? t.renameList : t.newList;
    const heading = cat
      ? `<span>${label} in</span><span class="new-list-category">${categoryIconHTML(cat)}<span>${e(cat.name)}</span></span>`
      : label;
    const initial = isRename ? list.name : '';
    settings.openDialog(`<form class="new-list-page">
      <header class="new-list-header">
        <h2 id="dialog-title" class="new-list-heading">${heading}</h2>
      </header>
      <div class="new-list-body">
        <label class="sr-only" for="new-list-name">${t.listName}</label>
        <input id="new-list-name" type="text" maxlength="${LIST_NAME_LIMIT}" value="${e(initial)}" placeholder="${e(t.listName)}" required autofocus
          autocapitalize="sentences" autocomplete="off" enterkeyhint="done" data-1p-ignore data-bwignore="true">
        ${workspaceLimitHTML}
      </div>
      <footer class="new-list-footer">
        <button class="fullscreen-primary-action" type="submit" disabled>${isRename ? t.saveTask : t.create}</button>
      </footer>
    </form>`, trigger);
    /** @type {HTMLFormElement} */
    const form = part(dialog, 'form');
    /** @type {HTMLInputElement} */
    const input = part(form, 'input');
    /** @type {HTMLButtonElement} */
    const submit = part(form, '[type="submit"]');
    if (isRename) input.setSelectionRange(input.value.length, input.value.length);
    const swipeEvents = new AbortController();
    attachSheetSwipe(dialog, dialog, { signal: swipeEvents.signal, dismiss: () => settings.dismissDialog() });
    dialog.addEventListener('close', () => swipeEvents.abort(), { once: true });
    settings.setDialogDirty(() => (isRename ? input.value.trim() !== initial : Boolean(input.value.trim())));
    input.addEventListener('input', () => {
      input.setCustomValidity('');
      const value = input.value.trim();
      submit.disabled = !value || (isRename && value === initial);
    });
    form.addEventListener('submit', event => {
      event.preventDefault();
      const name = input.value.trim();
      if (!name) return;
      if (isRename && name === initial) { settings.dismissDialog(true); return; }
      if (!hasListTitleText(name)) {
        input.setCustomValidity(t.listNameNeedsText);
        input.reportValidity();
        return;
      }
      if (isRename) {
        if (!dispatch({ type: 'list.rename', categoryId, listId: list.id, name }, { message: p.renamed(name) })) return;
        if (categoryManager.open) {
          renderCategoryManager();
          settings.setDialogReturn(find(categoryManager, `[data-managed-list="${CSS.escape(list.id)}"] [data-action="list.rename-dialog"]`) || managerCloseButton());
        } else {
          settings.setDialogReturn(listTab(list.id) || find(doc, listMenuSelector(list.id)));
        }
        settings.dismissDialog(true);
        return;
      }
      const listId = uid();
      if (!dispatch({ type: 'list.add', categoryId, id: listId, name }, { message: p.created(name) })) return;
      showList(listId, { animate: true });
      if (categoryManager.open) {
        renderCategoryManager();
        settings.setDialogReturn(find(categoryManager, `[data-managed-list="${CSS.escape(listId)}"] [data-action="list.rename-dialog"]`) || managerCloseButton());
      } else {
        settings.setDialogReturn(listTab(listId));
      }
      settings.dismissDialog(true);
      animateArrival(doc.getElementById(`board-list-${listId}`), { delay: 160, inert: true });
      playSound('listAdd', 160);
    });
  }

  /** @param {string} categoryId @param {HTMLElement} trigger */
  function newListPage(categoryId, trigger) {
    listNamePage({ categoryId, trigger });
  }

  /** @param {string} listId @param {HTMLElement} trigger */
  function renameListPage(listId, trigger) {
    const cat = store.current();
    const list = cat?.lists.find(item => item.id === listId);
    if (!cat || !list) return;
    listNamePage({ categoryId: cat.id, list, trigger });
  }

  // ---- Category manager lifecycle listeners & desktop sidebar controls ----

  dismissOnBackdrop(categoryManager, () => closeCategoryManager());
  categoryManager.addEventListener('cancel', event => {
    event.preventDefault();
    if (categoryManagerFromSettings()) returnToSettingsFromCategoryManager();
    else closeCategoryManager();
  });
  categoryManager.addEventListener('close', () => {
    if (categoryManager.open) return;
    cancelCategoryManagerMotion();
    categoryManagerResizeObserver?.disconnect();
    getToasts().render();
    const settings = getSettingsController();
    if (categoryManager.contains(settings.getDialogReturn())) return;
    const wasSettingsPanel = categoryManagerFromSettings();
    managerMode = 'categories';
    categoryManager.classList.remove('category-manager-closing', 'dialog-closing', 'dialog-navigating', 'page-moving', 'account-panel-dialog', 'beside');
    categoryManager.removeAttribute('data-from-settings');
    categoryManager.removeAttribute('data-slide-up');
    categoryManager.removeAttribute('data-actions-floating');
    categoryManager.style.removeProperty('--category-manager-floating-clearance');
    categoryManagerDrag?.cancel();
    categoryManagerDrag = null;
    if (!dialog.open) (wasSettingsPanel ? settings.settingsTrigger() : categoryPickerTrigger())?.focus({ preventScroll: true });
    const pulseId = pendingCategoryPulse;
    pendingCategoryPulse = null;
    if (pulseId) pulseNewCategory(pulseId);
    getReleaseOverlayHistory()();
  });

  function cancelActiveManagerDrag() {
    if (!categoryManagerDrag?.isDragging()) return false;
    categoryManagerDrag.cancel();
    return true;
  }

  /** @type {AbortController | null} */
  let pendingReveal = null;

  /** @param {HTMLElement} tabs @param {Element} tab */
  function revealHorizontalCategoryTab(tabs, tab) {
    if (tabs.scrollWidth <= tabs.clientWidth) return;
    const fade = parseFloat(getComputedStyle(tabs).scrollPaddingInlineEnd) || 0;
    const strip = tabs.getBoundingClientRect(), rect = tab.getBoundingClientRect();
    if (rect.right > strip.right - fade) tabs.scrollLeft += rect.right - strip.right + fade;
    else if (rect.left < strip.left + fade) tabs.scrollLeft -= strip.left + fade - rect.left;
  }

  /** @param {HTMLElement} tabs @param {{ top: number, left: number } | number | null} [scroll] Where the strip was, when that should stay. */
  function revealCategoryTab(tabs, scroll) {
    pendingReveal?.abort();
    pendingReveal = null;
    const down = stripRunsDown(tabs);
    if (down) {
      if (tabs.scrollHeight <= tabs.clientHeight) return;
      const scrollTop = typeof scroll === 'number' ? scroll : scroll?.top;
      if (scrollTop != null) { tabs.scrollTop = scrollTop; return; }
      const tab = tabs.querySelector('.category-tab[aria-selected="true"]');
      if (!tab) return;
      const fade = parseFloat(getComputedStyle(tabs).scrollPaddingBlockEnd) || 0;
      const strip = tabs.getBoundingClientRect(), rect = tab.getBoundingClientRect();
      if (rect.bottom > strip.bottom - fade) tabs.scrollTop += rect.bottom - strip.bottom + fade;
      else if (rect.top < strip.top + fade) tabs.scrollTop -= strip.top + fade - rect.top;
      return;
    }
    const scrollLeft = typeof scroll === 'object' && scroll !== null ? scroll.left : null;
    if (scrollLeft != null) {
      if (tabs.scrollWidth > tabs.clientWidth) tabs.scrollLeft = scrollLeft;
      return;
    }
    const tab = tabs.querySelector('.category-tab[aria-selected="true"]');
    if (!tab) return;
    revealHorizontalCategoryTab(tabs, tab);
    const content = tab.querySelector('.category-tab-content');
    if (compactCategoryTabs() && !reduce.matches && content) {
      const controller = new AbortController();
      pendingReveal = controller;
      content.addEventListener('transitionend', event => {
        if (/** @type {TransitionEvent} */ (event).propertyName !== 'grid-template-columns') return;
        controller.abort();
        if (pendingReveal === controller) pendingReveal = null;
        if (tabs.isConnected && tab.getAttribute('aria-selected') === 'true' && !stripRunsDown(tabs)) {
          revealHorizontalCategoryTab(tabs, tab);
        }
      }, { signal: controller.signal });
    }
  }

  function syncSidebar() {
    const side = categoryTabsPosition() === 'side';
    const tabs = find(doc, '#category-tabs');
    if (tabs) tabs.setAttribute('aria-orientation', side ? 'vertical' : 'horizontal');
    const collapsed = side && sidebarCollapsed();
    const compactTop = !side && compactCategoryTabs();
    if (side) syncSidebarResize(doc);
    for (const tab of findAll(doc, '.category-tab')) {
      if (collapsed || (compactTop && tab.getAttribute('aria-selected') !== 'true')) {
        tab.dataset.tooltip = part(tab, '.category-name').dataset.label;
      } else delete tab.dataset.tooltip;
    }
    for (const [selector, name] of [
      ['#desktop-category-add', t.newCategory], ['#desktop-category-archived', t.archivedCategories],
    ]) {
      const row = find(doc, selector);
      if (!row) continue;
      if (!side || collapsed) row.dataset.tooltip = name;
      else delete row.dataset.tooltip;
    }
    for (const [selector, name] of [
      ['#desktop-sidebar-search', t.searchPlaceholder], ['#desktop-sidebar-settings', t.settings],
    ]) {
      const row = find(doc, selector);
      if (!row) continue;
      if (collapsed) row.dataset.tooltip = name;
      else delete row.dataset.tooltip;
    }
  }

  /** @param {boolean} collapsing */
  function collapseSidebar(collapsing) {
    setSidebarCollapsed(collapsing);
    syncSidebar();
    playSound(collapsing ? 'sidebarCollapse' : 'sidebarExpand');
  }
  const toggleSidebar = () => collapseSidebar(!sidebarCollapsed());
  attachSidebarResize({ onCollapse: collapseSidebar });

  /**
   * Runs what a button of the manager, the sidebar or a menu asks for. Returns false for any other action.
   * @param {string} action
   * @param {string} id
   * @param {HTMLElement} target
   */
  function handleAction(action, id, target) {
    const activeMenu = store.menu;
    switch (action) {
      case 'category.add':
        getToasts().dismissUndo();
        if (activeMenu) getCloseMenu()(false);
        categoryNameDialog(null, activeMenu?.trigger || target);
        return true;
      case 'category.manage': manageCategories({ trigger: activeMenu?.trigger || target }); return true;
      case 'category.archived': manageCategories({ archived: true, trigger: activeMenu?.trigger || target }); return true;
      case 'category.archived-view': switchCategoryManagerView(true); return true;
      case 'category.open-archived': closeCategoryManager(); selectCategory(id, undefined, { sound: true }); return true;
      case 'category.manage-close': closeCategoryManager(); return true;
      case 'category.rename': categoryNameDialog(id, target); return true;
      case 'list.manage': openListReorder({ haptic: false }); return true;
      case 'list.rename-dialog': renameListPage(id, target); return true;
      case 'sidebar.toggle':
        if (activeMenu) getCloseMenu()(false);
        toggleSidebar();
        return true;
      case 'category-tabs.toggle': {
        const next = categoryTabsPosition() === 'side' ? 'top' : 'side';
        selectCategoryTabs(next);
        syncSidebar();
        getCloseMenu()(false);
        dragFeedback.announce(t.categoryTabsMoved[next]);
        playSound('switchOn');
        return true;
      }
      case 'category-tabs.compact-toggle': {
        const next = !compactCategoryTabs();
        setCompactCategoryTabs(next);
        syncSidebar();
        if (activeMenu) getCloseMenu()(false);
        const tabs = find(doc, '#category-tabs');
        if (tabs) revealCategoryTab(tabs, null);
        dragFeedback.announce(t.categoryTabsCompact[next ? 'compact' : 'full']);
        playSound(next ? 'sidebarCollapse' : 'sidebarExpand');
        return true;
      }
      default: return false;
    }
  }

  return {
    handleAction,
    fullScreenManager,
    categoryManagerFromSettings,
    managerCloseButton,
    reopenAfterChildDialog,
    cancelCategoryManagerMotion,
    isDragging: () => Boolean(categoryManagerDrag?.isDragging()),
    cancelActiveManagerDrag,
    cancelCategoryManagerDrag: () => categoryManagerDrag?.cancel(),
    manageCategories,
    renderCategoryManager,
    switchCategoryManagerView,
    returnToSettingsFromCategoryManager,
    closeCategoryManager,
    openListReorder,
    categoryNameDialog,
    newListPage,
    renameListPage,
    fadeInFirstLists,
    animateArrival,
    revealCategoryTab,
    syncSidebar,
    collapseSidebar,
    toggleSidebar,
  };
}
