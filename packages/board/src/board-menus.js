// Popover and context menus for categories, lists, tasks, notes, completed sections, and share-invite destinations.
import {
  archivedCategories, archivedLists, inSharedCategory, isArchivedCategory, isArchivedList,
  isNote, isSharedCategory, isSharedList, shownCategories, sortOrderOf, taskChildren,
} from './core.js';
import { LISTS_PER_CATEGORY } from './category-delete.js';
import { copy as t, phrases as p, escapeHTML as e } from './text.js';
import { button } from './view.js';
import { icon } from './icons.js';
import { shortIds, shortOf, showIdsEnabled } from './item-ids.js';
import { categoryIcon } from './category-icons.js';
import { listMoveMenuHTML } from './list-picker.js';
import { listWidthChoice, listWidthChoices } from './list-width.js';
import { categoryTabsPosition, compactCategoryTabs } from './category-tabs.js';
import { sidebarCollapsed } from './sidebar.js';
import { mountPopoverMenu } from './dialogs.js';
import { reduce } from './board-motion.js';
import { isOverdue } from './reminder-format.js';

/**
 * @param {{
 *   doc?: Document,
 *   narrow: MediaQueryList,
 *   account: import('./account.js').Account,
 *   store: import('./board-store.js').BoardStore,
 *   selection: ReturnType<typeof import('./board-selection.js').createBoardSelection>,
 *   overlayHistory: ReturnType<typeof import('./overlay-history.js').createOverlayHistory>,
 *   getShared: () => import('./board-store.js').SharedLists | null,
 *   getCategoryBar: () => ReturnType<typeof import('./category-bar.js').attachCategoryBar> | null,
 *   markOverdueMenuRows: (element: Element) => void,
 *   compactCategories: () => boolean,
 *   confirmChange?: (message: string) => void,
 *   showActionError?: (message: string) => void,
 * }} deps
 */
export function createBoardMenus(deps) {
  const {
    doc = document,
    narrow,
    account,
    store,
    selection,
    overlayHistory,
    getShared,
    getCategoryBar,
    markOverdueMenuRows,
    compactCategories,
    confirmChange = () => {},
    showActionError = () => {},
  } = deps;

  /** @param {string} shortId */
  function copyIdButton(shortId) {
    return `<button type="button" data-action="item.copy-id" class="menu-copy-id" role="menuitem" data-copy-id="${e(shortId)}">${icon('copy')}<span>${t.copyId}</span><code class="menu-item-id">${e(shortId)}</code></button>`;
  }

  /** @param {string[]} shortIdsList */
  function copyIdsButton(shortIdsList) {
    if (!shortIdsList.length) return '';
    if (shortIdsList.length === 1) return copyIdButton(shortIdsList[0]);
    const joined = shortIdsList.join(', ');
    return `<button type="button" data-action="item.copy-id" class="menu-copy-id" role="menuitem" data-copy-id="${e(joined)}" data-copy-count="${shortIdsList.length}">${icon('copy')}<span>${t.copyIds}</span></button>`;
  }

  /** @param {string} text */
  async function writeClipboardText(text) {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch { /* Fall back to execCommand below. */ }
    }
    try {
      const area = doc.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      area.style.pointerEvents = 'none';
      doc.body.append(area);
      area.focus?.();
      area.select?.();
      const ok = typeof doc.execCommand === 'function' && doc.execCommand('copy');
      area.remove();
      return ok;
    } catch {
      return false;
    }
  }

  /** @param {import('./board-store.js').List | null | undefined} list */
  const canTurnItems = list => Boolean(list && !list.unavailable && !(isSharedList(list) && list.sharedId && getShared()?.role(list.sharedId) === 'viewer'));

  /** @param {Element} trigger */
  function taskMenuCard(trigger) {
    return /** @type {HTMLElement | null} */ (trigger.matches('.task-title>[data-action="task.menu"]') ? trigger.closest('.task') : null);
  }

  function closeMenu(restoreFocus = true, { animate = true } = {}) {
    if (!animate) store.menuExit?.cancel();
    const { menu } = store;
    if (!menu) return;
    const { element, backdrop, trigger, collapsedTransform } = menu;
    store.menu = null;
    backdrop.remove();
    if (trigger.tagName !== 'SUMMARY') trigger.setAttribute('aria-expanded', 'false');
    taskMenuCard(trigger)?.classList.remove('task-menu-open');
    element.inert = true;
    if (restoreFocus && trigger.isConnected) trigger.focus({ preventScroll: true });
    if (animate && !reduce.matches && element.isConnected) {
      const style = getComputedStyle(element);
      const start = { opacity: style.opacity, transform: style.transform };
      element.getAnimations().forEach((/** @type {Animation} */ animation) => animation.cancel());
      const exit = element.animate([start, { opacity: 0, transform: collapsedTransform }], {
        duration: 105, easing: 'ease-in', fill: 'both',
      });
      store.menuExit = exit;
      const remove = () => {
        element.remove();
        if (store.menuExit === exit) store.menuExit = null;
      };
      exit.finished.then(remove, remove);
    } else element.remove();
    overlayHistory.releaseOverlayHistory();
  }

  /** @param {import('./board-store.js').List} list */
  function canDeleteCompleted(list) {
    return !list.unavailable && (!isSharedList(list) || list.shared?.owner === account.id);
  }

  /**
   * @param {import('./board-store.js').List} list
   * @param {string} attrs
   */
  function deleteCompletedButton(list, attrs) {
    return button('list.delete-completed', t.deleteCompleted, 'trash', 'danger-text',
      `${attrs} aria-haspopup="dialog"${list.tasks.some(task => task.done) ? '' : ' disabled'}`);
  }

  /**
   * @param {string} kind
   * @param {string | null} id
   * @param {HTMLElement} trigger
   * @param {{ x: number, y: number }} [point]
   */
  function showMenu(kind, id, trigger, point) {
    const { state, menu: currentMenu } = store;
    const shared = getShared();
    const fromTab = trigger.matches('.category-tab, .category-bar-tab');
    const fromBar = trigger.id === 'category-bar-more';
    const isCategoryBar = kind === 'category-bar';
    const choosingCategory = kind === 'category-picker';
    const acceptingShare = kind === 'share-accept';
    if (!fromTab && !isCategoryBar && currentMenu?.trigger === trigger && currentMenu.kind === kind) return closeMenu();
    const batch = kind === 'task' ? selection.taskMenuBatch(taskMenuCard(trigger))
      : kind === 'task-move' ? currentMenu?.batch ?? null : null;
    if (kind === 'task' && !batch && taskMenuCard(trigger)) selection.clearSelection();
    closeMenu(false, { animate: false });

    const el = doc.createElement('div');
    el.className = 'popover-menu';
    el.setAttribute('role', 'menu');
    const label = acceptingShare ? t.inviteAcceptTo
      : isCategoryBar ? t.categoryTabs
      : choosingCategory ? (id ? t.moveToCategory : trigger.getAttribute('aria-label') || t.categories)
      : fromTab ? p.menu(trigger.querySelector('.category-name')?.textContent ?? '')
      : kind === 'category' ? t.categoryOptions
      : kind === 'task' ? (trigger.getAttribute('aria-label') ?? '') : kind === 'task-move' ? t.moveToList : 'List options';
    el.setAttribute('aria-label', label);

    const divider = '<div class="menu-divider" role="separator"></div>';
    const ids = showIdsEnabled() ? shortIds(state) : null;
    if (isCategoryBar) {
      const side = categoryTabsPosition() === 'side';
      const collapsed = side && sidebarCollapsed();
      const compact = !side && compactCategoryTabs();
      const dialogAttrs = 'role="menuitem" aria-haspopup="dialog"';
      el.innerHTML = button('category.add', t.newCategory, 'plus', '', dialogAttrs)
        + button('category.manage', t.manageCategories, 'edit', '', dialogAttrs)
        + divider
        + button('category-tabs.toggle', side ? t.moveTabsToTop : t.moveTabsToSide, side ? 'tabs-top' : 'tabs-side', '', 'role="menuitem"')
        + (side
          ? button('sidebar.toggle', collapsed ? t.expandSidebar : t.collapseSidebar, 'sidebar', '', 'role="menuitem"')
          : button('category-tabs.compact-toggle', compact ? t.showTabNames : t.compactTabs, compact ? 'tabs-top' : 'tabs-compact', '', 'role="menuitem"'));
    } else if (acceptingShare) {
      el.classList.add('category-picker-menu');
      const rows = store.destinationCategories(null).map(cat => button(
        'shareInvite.accept-to', cat.name, categoryIcon(cat), '',
        `role="menuitemradio" aria-checked="${cat.id === state.selectedId}" data-id="${e(cat.id)}"${cat.lists.length >= LISTS_PER_CATEGORY ? ' disabled' : ''}`,
      )).join('');
      el.innerHTML = `<div class="menu-section-label" role="presentation">${e(t.inviteAcceptTo)}</div>${rows}`;
    } else if (choosingCategory) {
      el.classList.add('category-picker-menu');
      const showSelection = !id && compactCategories() && !fromBar;
      const hidden = fromBar ? getCategoryBar()?.hiddenIds : null;
      const destinations = (id ? store.destinationCategories(null) : shownCategories(state))
        .filter(cat => showSelection || (cat.id !== state.selectedId && (id || hidden?.has(cat.id))));
      const archivedCount = archivedCategories(state).length + archivedLists(state).length;
      const rows = destinations.map(cat => {
        const selected = showSelection && cat.id === state.selectedId;
        const role = showSelection ? `role="menuitemradio" aria-checked="${selected}"` : 'role="menuitem"';
        return button(id ? 'list.move-to-category' : 'category.select', cat.name, categoryIcon(cat), '',
          `${role} data-id="${cat.id}"${id ? ` data-list-id="${id}"` : ''}`);
      }).join('');
      if (id) el.innerHTML = rows;
      else {
        const dialogAttrs = 'role="menuitem" aria-haspopup="dialog"';
        el.classList.add('menu-with-pinned');
        el.innerHTML = '<div class="menu-pinned" role="none">'
          + button('category.manage', t.manageCategories, 'edit', '', dialogAttrs)
          + (showSelection ? button('category.add', t.newCategory, 'plus', '', dialogAttrs) : '')
          + (archivedCount ? button('category.archived', t.archivedCategories, 'archive', '', dialogAttrs) : '')
          + (rows ? divider : '') + '</div>'
          + (rows ? `<div class="menu-scroll" role="none">${rows}</div>` : '');
        markOverdueMenuRows(el);
      }
    } else if (kind === 'task' && batch) {
      const items = batch.flatMap(taskId => {
        const hit = store.locateTask(taskId);
        return hit ? [hit] : [];
      });
      const notes = items.filter(({ task }) => isNote(task)).length;
      const tasks = items.length - notes;
      const sources = new Set(items.map(({ list }) => list.id));
      const movable = items.every(({ task }) => !task.parentId)
        && store.taskMoveGroups(sources.size === 1 ? [...sources][0] : null).length;
      const allSelected = selection.selectedTaskIdsInOrder();
      const allItems = allSelected.flatMap(taskId => {
        const hit = store.locateTask(taskId);
        return hit ? [hit] : [];
      });
      const allNotes = allItems.filter(({ task }) => isNote(task)).length;
      const allTasks = allItems.length - allNotes;
      const turnable = allItems.length && allItems.every(({ list }) => canTurnItems(list));
      const allSelectedSet = new Set(allSelected);
      const hasDetachedSubtasks = allItems.some(({ list, task }) =>
        !isNote(task) && taskChildren(list.tasks, task.id).some(child => !allSelectedSet.has(child.id)));
      const checkboxActions = !turnable ? ''
        : (allNotes ? button('task.menu-kind', t.addCheckboxes, 'checkbox', '', 'role="menuitem" data-kind="task"') : '')
          + (allTasks ? button('task.menu-kind', t.removeCheckboxes, 'checkbox', '', `role="menuitem" data-kind="note"${hasDetachedSubtasks ? ' aria-haspopup="dialog"' : ''}`) : '');
      const toggleableTasks = allItems.filter(({ list, task }) => !isNote(task) && canTurnItems(list));
      const openTasks = toggleableTasks.filter(({ task }) => !task.done).length;
      const doneTasks = toggleableTasks.length - openTasks;
      const toggleActions = (openTasks ? button('task.menu-toggle', p.completeTasks(openTasks), 'check', '', 'role="menuitem" data-done="true"') : '')
        + (doneTasks ? button('task.menu-toggle', p.reopenTasks(doneTasks), 'undo', '', 'role="menuitem" data-done="false"') : '');
      const copyIds = ids ? copyIdsButton(allSelected.map(taskId => shortOf(ids, taskId))) : '';
      const batchActions = toggleActions
        + (movable ? button('task.menu-move', p.moveTasksTo(items.length, notes, tasks), 'move', '', 'role="menuitem" aria-haspopup="menu"') : '')
        + checkboxActions
        + copyIds;
      el.setAttribute('aria-label', p.selectedItems(items.length, notes, tasks));
      el.innerHTML = batchActions
        + (batchActions ? divider : '')
        + button('task.delete', p.deleteItems(items.length, notes, tasks), 'trash', 'danger-text', 'role="menuitem"');
    } else if (kind === 'task') {
      const card = taskMenuCard(trigger);
      const note = trigger.closest('.note, #task-screen.task-sheet-note');
      const item = card && card.dataset.listId && card.dataset.task
        ? store.findTask(card.dataset.listId, card.dataset.task) : null;
      const movable = item && !item.parentId && !trigger.closest('dialog') && card?.dataset.listId
        && store.taskMoveGroups(card.dataset.listId).length;
      const moveTo = movable ? button('task.menu-move', t.moveTo, 'move', '', 'role="menuitem" aria-haspopup="menu"') : '';
      const list = item && card ? store.current()?.lists.find(each => each.id === card.dataset.listId) : null;
      const turn = item && list && !trigger.closest('dialog') && canTurnItems(list)
        ? button('task.menu-kind', note ? t.addCheckbox : t.removeCheckbox, 'checkbox', '',
          `role="menuitem"${!note && taskChildren(list.tasks, item.id).length ? ' aria-haspopup="dialog"' : ''}`) : '';
      const reminderDone = item && note && isOverdue(item) ? button('task.menu-reminder-done', t.reminderDone, 'check', '', 'role="menuitem"') : '';
      const taskId = item?.id ?? (trigger.closest('dialog') && store.activeTaskScreen && !store.activeTaskScreen.isDraft ? store.activeTaskScreen.taskId : null);
      const copyId = ids && taskId ? copyIdButton(shortOf(ids, taskId)) : '';
      const itemActions = (!item ? '' : reminderDone + moveTo + turn) + copyId;
      el.innerHTML = (itemActions ? itemActions + divider : '')
        + button('task.delete', note ? t.deleteNote : t.deleteTask, 'trash', 'danger-text', 'role="menuitem"');
    } else if (kind === 'task-move') {
      const card = taskMenuCard(trigger);
      const sources = new Set(batch?.map(taskId => store.locateTask(taskId)?.list.id));
      const groups = !card ? [] : batch ? store.taskMoveGroups(sources.size === 1 ? [...sources][0] ?? null : null)
        : store.taskMoveGroups(card.dataset.listId ?? null);
      const batchItems = batch ? batch.flatMap(taskId => {
        const hit = store.locateTask(taskId);
        return hit ? [hit] : [];
      }) : [];
      const batchNotes = batchItems.filter(({ task }) => isNote(task)).length;
      const title = batch ? p.moveTasksTo(batch.length, batchNotes, batchItems.length - batchNotes) : t.moveTo;
      el.classList.add('task-move-menu');
      el.innerHTML = listMoveMenuHTML(title, groups);
    } else if (kind === 'completed') {
      const list = store.current()?.lists.find(entry => entry.id === id);
      el.setAttribute('aria-label', trigger.textContent?.trim() ?? '');
      el.innerHTML = list ? deleteCompletedButton(list, `role="menuitem" data-id="${id}"`) : '';
    } else if (id) {
      const attrs = `role="menuitem" data-id="${id}"`;
      const list = kind === 'list' ? store.current()?.lists.find(entry => entry.id === id) : null;
      const isCategory = kind === 'category';
      if (list) el.classList.add('list-sort-menu');
      if (isCategory) el.classList.add('category-options-menu');
      const sortOptions = list && !list.unavailable ? `<div class="menu-divider" role="separator"></div>
        <div class="menu-section-label" role="presentation">Sort by</div>
        <div role="group" aria-label="Sort by">${[['manual', 'My order'], ['name', 'By name'], ['reminder', 'By reminder']].map(([order, orderLabel]) => {
          const selected = sortOrderOf(list) === order;
          return button('list.set-sort', orderLabel, 'check', '',
            `role="menuitemradio" aria-checked="${selected}" data-id="${id}" data-sort-order="${order}"`);
        }).join('')}</div>` : '';
      const menuCategory = isCategory ? state.categories.find(each => each.id === id) : null;
      const shareCategory = menuCategory && shared && account.id
        ? button('category.share', isSharedCategory(menuCategory) ? t.sharing : t.shareCategory, 'people', '', `${attrs} aria-haspopup="dialog"`)
          + (isSharedCategory(menuCategory) ? button('category.deleted-lists', t.categoryDeletedLists, 'trash', '', `${attrs} aria-haspopup="dialog"`) : '')
        : '';
      const listWidthOptions = menuCategory && !narrow.matches ? `<div class="list-width-setting"><div class="menu-divider" role="separator"></div>
        <div class="menu-section-label" role="presentation">${t.listWidth}</div>
        <div role="group" aria-label="${t.listWidth}">${listWidthChoices.map(choice => {
          const selected = listWidthChoice(id) === choice;
          return button('category.set-list-width', t.listWidths[choice], 'check', '',
            `role="menuitemradio" aria-checked="${selected}" data-id="${id}" data-list-width="${choice}"`);
        }).join('')}</div></div>` : '';
      const sharedList = isSharedList(list) && !inSharedCategory(list);
      const listOwner = !sharedList || list?.shared?.owner === account.id;
      const sharedCat = menuCategory && isSharedCategory(menuCategory);
      const catOwner = !sharedCat || menuCategory?.sharedCategory?.owner === account.id;
      const deleteCompleted = list && canDeleteCompleted(list) ? deleteCompletedButton(list, attrs) : '';
      const deleteLabel = sharedCat && !catOwner ? t.categoryLeaveMenu : `Delete ${kind}`;
      const deletes = deleteCompleted + (!sharedList ? button(`${kind}.delete`, deleteLabel, 'trash', 'danger-text', attrs)
        : shared ? button('list.leave', listOwner ? t.listLeave : t.listLeaveMenu, 'trash', 'danger-text', `${attrs} aria-haspopup="dialog"`) : '');
      const archive = menuCategory
        ? (isArchivedCategory(menuCategory) ? button('category.unarchive', t.unarchive, 'unarchive', '', attrs)
          : shownCategories(state).filter(cat => !isArchivedCategory(cat)).length > 1 ? button('category.archive', t.archiveCategory, 'archive', '', attrs) : '')
        : list && !isArchivedCategory(store.current())
          ? (isArchivedList(list) ? button('list.unarchive', t.unarchive, 'unarchive', '', attrs)
            : button('list.archive', t.archiveList, 'archive', '', attrs))
          : '';
      const listShareItem = list && shared && !list.unavailable
        ? (inSharedCategory(list)
          ? button('category.share', p.sharedWithCategory(store.current()?.name ?? t.sharedCategory), 'people', '', `role="menuitem" data-id="${store.current()?.id ?? ''}" aria-haspopup="dialog"`)
          : button('list.share', sharedList ? t.sharing : t.shareList, 'people', '', `${attrs} aria-haspopup="dialog"`))
        : '';
      const manageCategoriesItem = menuCategory
        ? button('category.manage', t.manageCategories, 'grip', '', 'role="menuitem" aria-haspopup="dialog"')
        : '';
      const manageListsItem = kind === 'list' && narrow.matches
        ? button('list.manage', t.manageLists, 'grip', '', 'role="menuitem" aria-haspopup="dialog"')
        : '';
      const copyId = ids ? copyIdButton(shortOf(ids, id)) : '';
      el.innerHTML = (list?.unavailable ? '' : button(`${kind}.rename`, kind === 'list' ? t.renameList : t.renameCategory, 'edit', '', attrs))
        + shareCategory + listShareItem + archive + manageCategoriesItem
        + (kind === 'list' && !list?.unavailable && store.destinationCategories(null).filter(cat => cat.id !== state.selectedId).length
          ? button('list.move-picker', t.moveToCategoryMenu, 'move', '', `${attrs} aria-haspopup="menu"`) : '')
        + manageListsItem
        + copyId
        + sortOptions
        + listWidthOptions
        + (deletes ? divider + deletes : '');
    }

    const anchor = /** @type {HTMLElement} */ ((trigger.id === 'category-menu' && narrow.matches ? trigger.closest('.category-title-trigger') : null) || trigger);
    const bottomInset = parseFloat(doc.documentElement.style.getPropertyValue('--android-bottom-inset')) || 0;
    const heightCap = kind === 'task-move' ? Math.min(520, Math.round((innerHeight - bottomInset) * 0.65)) : Infinity;
    const align = kind === 'list' ? 'center'
      : fromTab || trigger.id === 'category-menu' || (choosingCategory && !id && !fromBar) ? 'left'
      : 'right';
    const { backdrop, collapsedTransform } = mountPopoverMenu({
      anchor, trigger, menu: el, point, align, heightCap, animate: !reduce.matches, onClose: () => closeMenu(),
    });
    store.menu = { element: el, backdrop, trigger, kind, point, collapsedTransform, batch };
    taskMenuCard(trigger)?.classList.add('task-menu-open');
    /** @type {HTMLElement | null} */ (el.querySelector('button:not(:disabled)'))?.focus({ preventScroll: true });
    overlayHistory.trackOverlayHistory();
  }

  /** @param {Element} target */
  function contextMenuTarget(target) {
    const tab = /** @type {HTMLElement | null} */ (target.closest('.category-tab, .category-bar-tab'));
    if (tab) return { kind: 'category', id: tab.dataset.id ?? null, trigger: tab };
    if (target.closest('a, input, textarea, [contenteditable="true"], .popover-menu, dialog')) return null;
    const categoryTitle = target.closest('.category-title-trigger');
    const categoryMenu = /** @type {HTMLElement | null} */ (categoryTitle?.querySelector('#category-menu:not([hidden])') ?? null);
    const categoryId = categoryMenu?.dataset.id || store.state.selectedId;
    if (categoryMenu && categoryId && !categoryMenu.hasAttribute('inert') && !categoryMenu.closest('[inert]')) {
      return { kind: 'category', id: categoryId, trigger: categoryMenu };
    }
    if (!compactCategories() && !target.closest('button, [role="tab"], .task-search, .sidebar-resize')) {
      const bar = /** @type {HTMLElement | null} */ (target.closest(categoryTabsPosition() === 'side' ? '.sidebar' : '.topbar'));
      if (bar) return { kind: 'category-bar', id: null, trigger: bar };
    }
    const tabEl = /** @type {HTMLElement | null} */ (target.closest('.list-tab'));
    if (tabEl) return { kind: 'list', id: tabEl.dataset.id ?? null, trigger: tabEl };
    const completed = /** @type {HTMLElement | null} */ (target.closest('.completed-toggle'));
    const completedListId = /** @type {HTMLElement | null} */ (completed?.closest('[data-list]') ?? null)?.dataset.list;
    const completedList = completed ? store.current()?.lists.find(list => list.id === completedListId) : null;
    if (completed) {
      return completedList && canDeleteCompleted(completedList) ? { kind: 'completed', id: completedList.id, trigger: completed } : null;
    }
    const head = target.closest('.list-head');
    const headButton = /** @type {HTMLElement | null} */ (head?.querySelector('[data-action="list.menu"]') ?? null);
    if (headButton) return { kind: 'list', id: headButton.dataset.id ?? null, trigger: headButton };
    const card = target.closest('[data-task]');
    if (!card || card.matches('.task-editing, .note-editing, .task-deleting') || card.closest('.task-draft')) return null;
    const taskButton = /** @type {HTMLElement | null} */ (card.querySelector('.task-title>[data-action="task.menu"]'));
    return taskButton ? { kind: 'task', id: null, trigger: taskButton } : null;
  }

  /**
   * @param {string | undefined} action
   * @param {string | undefined} id
   * @param {HTMLElement} target
   */
  function handleAction(action, id, target) {
    const activeMenu = store.menu;
    switch (action) {
      case 'category.menu': showMenu('category', id || store.state.selectedId, target); return true;
      case 'category.picker': showMenu('category-picker', null, target); return true;
      case 'list.menu': if (target.dataset.id) showMenu('list', target.dataset.id, target); return true;
      case 'list.move-picker': if (activeMenu && id) showMenu('category-picker', id, activeMenu.trigger, activeMenu.point); return true;
      case 'task.menu':
      case 'task.screen-menu': showMenu('task', null, target); return true;
      case 'task.menu-move': if (activeMenu) showMenu('task-move', null, activeMenu.trigger, activeMenu.point); return true;
      case 'item.copy-id': {
        const text = target.dataset.copyId;
        if (!text) return true;
        const count = Number(target.dataset.copyCount) || 1;
        closeMenu();
        void writeClipboardText(text).then(ok => {
          if (ok) confirmChange(count > 1 ? p.copiedIds(count) : p.copiedId(text));
          else showActionError(t.copyIdFailed);
        });
        return true;
      }
      default: return false;
    }
  }

  return {
    handleAction,
    canTurnItems,
    taskMenuCard,
    closeMenu,
    canDeleteCompleted,
    deleteCompletedButton,
    showMenu,
    contextMenuTarget,
  };
}
