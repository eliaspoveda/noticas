// Workspace action dispatcher, limit & error banner reporting, FLIP layout animations, undo/redo execution,
// completed-section lazy rendering, search target reveal, and board drag controller assembly.
import {
  WORKSPACE_NEARLY_FULL, WorkspaceLimitError, completedTasks, isArchivedCategory, isArchivedList,
  isSharedList, sortOrderOf, sortedTaskGroups, taskChildren, transition, workspaceFill,
} from './core.js';
import { copy as t, phrases as p } from './text.js';
import { COMPLETED_BATCH, completedCards } from './view.js';
import { hasCompleted, limitMessage, trashGaveWay } from './limit-messages.js';
import { captureListTabs, listFadeDuration, listSlideTiming, reduce, slideListTabs, taskDeleteSlide } from './board-motion.js';
import { stripElementIds } from './category-fade.js';
import { captureListScroll, restoreListScroll } from './list-scroll.js';
import { playSound } from './sounds.js';
import { ease, easeMove } from './motion.js';

const LIST_GAP_DURATION = 160;
const LIST_ACTIONS = new Set([
  'task.add', 'task.edit', 'task.toggle', 'task.reminder', 'task.reminder-done', 'task.delete', 'task.move', 'task.subtask.add',
  'list.sort', 'list.delete-completed', 'list.restore-completed',
]);

/**
 * @typedef {import('./core.js').WorkspaceAction} WorkspaceAction
 * @typedef {import('./toasts.js').Toast} Toast
 * @typedef {import('./board-store.js').List} List
 *
 * @typedef {object} DispatchOptions
 * @property {boolean} [render] Whether to draw the board again. Without it, the caller updates what it changed.
 * @property {string} [message] Announced once the change is on screen.
 * @property {string | null} [focus] What to focus afterwards, as a selector.
 * @property {Toast | null} [banner] The notice for the change.
 * @property {Toast | null} [dismissBanner] The notice whose Undo this is.
 * @property {Promise<unknown> | null} [arrival] Motion to wait for before the notice shows.
 * @property {() => (Promise<unknown> | void | null)} [afterRender]
 * @property {(error: unknown, state: import('./core.js').Workspace) => void} [refused] Reports a refused change in place of the usual notice.
 * @property {boolean} [recordHistory]
 *
 * Applies an action to the board. Returns false when it was refused or something kept it from happening.
 * @typedef {(action: WorkspaceAction, options?: DispatchOptions) => boolean} Dispatch
 *
 * @typedef {{
 *   cancel: () => void,
 *   resumeTask: (carried: Parameters<ReturnType<typeof import('./task-drag.js').attachTaskDrag>['resume']>[0]) => boolean,
 *   resumeList: (carried: Parameters<ReturnType<typeof import('./drag.js').attachListDrag>['resume']>[0]) => boolean,
 *   isDragging: () => boolean,
 *   isTracking: () => boolean,
 * }} BoardDragController
 */

/**
 * @param {{
 *   doc?: Document,
 *   app: HTMLElement,
 *   categoryManager: HTMLDialogElement,
 *   account: import('./account.js').Account,
 *   storage: Storage,
 *   store: import('./board-store.js').BoardStore,
 *   undoHistory: ReturnType<typeof import('./undo-history.js').createUndoHistory>,
 *   images: ReturnType<typeof import('./image-library.js').createImageLibrary>,
 *   toasts: import('./toasts.js').Toasts,
 *   selection: ReturnType<typeof import('./board-selection.js').createBoardSelection>,
 *   topDialog: () => HTMLDialogElement | null,
 *   getTaskSearch: () => ReturnType<typeof import('./task-search.js').createTaskSearch>,
 *   getSync: () => import('./board-store.js').Sync | null,
 *   getShared: () => import('./board-store.js').SharedLists | null,
 *   getShareInvites: () => ReturnType<typeof import('./share-invites-controller.js').createShareInvitesController>,
 *   getRemindersBridge: () => ReturnType<typeof import('./reminders-and-shares-bridge.js').createRemindersAndSharesBridge>,
 *   getCategoryManager: () => ReturnType<typeof import('./category-manager-controller.js').createCategoryManagerController>,
 *   getBoardNavigation: () => ReturnType<typeof import('./list-navigation.js').attachBoardNavigation> | null,
 *   getListNavigation: () => ReturnType<typeof import('./list-navigation.js').attachListNavigation> | null,
 *   getCloseMenu: () => ReturnType<typeof import('./board-menus.js').createBoardMenus>['closeMenu'],
 *   getCategoryListOps: () => ReturnType<typeof import('./category-and-list-ops.js').createCategoryAndListOps>,
 *   getTaskNoteOps: () => ReturnType<typeof import('./task-and-note-ops.js').createTaskAndNoteOps>,
 *   behindOtherTab: () => boolean,
 *   takeOtherTabWorkspace: () => boolean,
 *   persist: (preferenceOnly?: boolean) => void,
 *   scheduleCatchUp: (delay?: number) => void,
 *   undoStillApplies: (toast: Toast) => boolean,
 *   nudgeStaleWarning: () => void,
 *   renderApp: import('./board-store.js').RenderApp,
 *   selectCategory: import('./board-store.js').SelectCategory,
 *   focusCategory: import('./board-store.js').FocusCategory,
 *   listTab: (id: string | null | undefined, scope?: HTMLElement) => HTMLElement | null,
 *   showList: import('./board-store.js').ShowList,
 *   listMenuSelector: (id: string) => string,
 *   compactCategories: () => boolean,
 *   dragFeedback: import('./drag.js').DragFeedback,
 *   announce: (text: string) => void,
 *   pulse: import('./board-store.js').Pulse,
 *   attachListDrag: typeof import('./drag.js').attachListDrag,
 *   attachTabDrag: typeof import('./drag.js').attachTabDrag,
 *   attachTaskDrag: typeof import('./task-drag.js').attachTaskDrag,
 * }} deps
 */
export function createBoardDispatcher(deps) {
  const {
    doc = document, app, categoryManager, account, storage, store, undoHistory, images, toasts, selection, topDialog,
    getTaskSearch, getSync, getShared, getShareInvites, getRemindersBridge, getCategoryManager,
    getBoardNavigation, getListNavigation, getCloseMenu, getCategoryListOps, getTaskNoteOps,
    behindOtherTab, takeOtherTabWorkspace, persist, scheduleCatchUp, undoStillApplies, nudgeStaleWarning, renderApp,
    selectCategory, focusCategory, listTab, showList, listMenuSelector, compactCategories, dragFeedback, announce, pulse,
    attachListDrag, attachTabDrag, attachTaskDrag,
  } = deps;

  /** @type {(() => void) | null} */
  let settleBoardExit = null;
  /** @type {BoardDragController | null} */
  let dragController = null;
  /** @type {ReturnType<typeof import('./drag.js').attachTabDrag> | null} */
  let categoryDrag = null;
  const nearlyFullKey = `noticas.account.${account.id || 'local'}.nearly-full`;
  let nearlyFullWarned = false;

  /**
   * @param {HTMLElement} outgoing
   * @param {{ left: number, top: number, width: number, height: number }} bounds
   * @param {string} className
   * @param {Element} [anchor] What it goes after.
   */
  function placeOutgoingSurface(outgoing, { left, top, width, height }, className, anchor = app) {
    outgoing.setAttribute('aria-hidden', 'true');
    outgoing.inert = true;
    outgoing.classList.add(className);
    Object.assign(outgoing.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
    anchor.after(outgoing);
  }

  /**
   * @param {HTMLElement} outgoing
   * @param {{ left: number, top: number, width: number, height: number }} bounds
   * @param {number} scrollLeft
   * @param {ReturnType<typeof captureListScroll>} listScroll
   */
  function placeOutgoingBoard(outgoing, bounds, scrollLeft, listScroll) {
    stripElementIds(outgoing);
    placeOutgoingSurface(outgoing, bounds, 'board-outgoing');
    outgoing.scrollLeft = scrollLeft;
    restoreListScroll(outgoing, listScroll);
  }

  /**
   * @param {HTMLElement} outgoing
   * @param {HTMLElement} target
   * @param {{ duration: number, hold?: number, onFinish?: () => Promise<Animation>[] | void, tabStrip?: HTMLElement | null, tabToFade?: HTMLElement | null, coveredBoard?: HTMLElement | null }} options
   */
  function animateBoardExit(outgoing, target, { duration, hold = 0, onFinish, tabStrip, tabToFade, coveredBoard }) {
    const keyframes = { opacity: [1, 0] };
    /** @type {KeyframeAnimationOptions} */
    const timing = { duration, endDelay: hold, easing: 'ease-out', fill: 'forwards' };
    const fade = target.animate({ ...keyframes, scale: [1, .96] }, timing);
    const tabFade = tabToFade?.animate(keyframes, timing);
    if (coveredBoard) coveredBoard.inert = true;
    const settle = () => {
      if (settleBoardExit !== settle) return;
      settleBoardExit = null;
      outgoing.remove();
      tabStrip?.remove();
      if (coveredBoard) coveredBoard.inert = false;
      fade.cancel();
      tabFade?.cancel();
    };
    settleBoardExit = settle;
    return fade.finished.then(() => {
      if (settleBoardExit !== settle) return;
      settle();
      const motion = onFinish?.();
      if (motion) return Promise.allSettled(motion);
    }, settle);
  }

  const workspaceLimitAlert = () => /** @type {HTMLElement | null} */ (
    doc.querySelector('dialog[open] dialog[open] [data-workspace-limit]') || doc.querySelector('dialog[open] [data-workspace-limit]')
  );

  /** @param {string} message @param {Toast['action']} [action] */
  function showActionError(message, action = undefined) {
    const alert = workspaceLimitAlert();
    if (alert) { alert.hidden = false; alert.textContent = message; return; }
    toasts.show({ message, error: true, inCategoryManager: categoryManager.open, host: topDialog(), action });
    announce(message);
  }

  /** @param {WorkspaceAction} action */
  function deleteCompletedOffer(action) {
    const lists = store.current()?.lists ?? [];
    const toListId = action.type === 'task.move' ? action.toListId : undefined;
    const listId = 'listId' in action ? action.listId : undefined;
    const list = [toListId, listId].map(id => lists.find(each => each.id === id)).find(hasCompleted)
      ?? lists.filter(hasCompleted).sort((a, b) =>
        b.tasks.filter(task => task.done).length - a.tasks.filter(task => task.done).length)[0];
    return list && !topDialog() ? { name: 'list.delete-completed', label: t.deleteCompleted, id: list.id } : undefined;
  }

  /** @param {number} [fill] */
  function warnNearlyFull(fill) {
    const share = fill ?? workspaceFill(store.state);
    const below = share < WORKSPACE_NEARLY_FULL;
    try { nearlyFullWarned = storage.getItem(nearlyFullKey) === '1'; } catch { /* Remembered for this tab. */ }
    if (below === !nearlyFullWarned) return;
    nearlyFullWarned = !below;
    try {
      if (below) storage.removeItem(nearlyFullKey);
      else storage.setItem(nearlyFullKey, '1');
    } catch { /* As above. */ }
    if (below) return;
    const message = p.nearlyFull(share);
    toasts.show({ message, wrap: true, inCategoryManager: categoryManager.open, host: topDialog() });
    announce(message);
  }

  /** @param {WorkspaceLimitError} error @param {WorkspaceAction} action */
  function showLimitError(error, action) {
    showActionError(limitMessage(error, action, store.state), error.code === 'size' ? deleteCompletedOffer(action) : undefined);
  }

  /** @param {WorkspaceAction} action */
  function changedLists(action) {
    const { selectedId } = store.state;
    if (action.type === 'task.move' && action.toCategoryId) {
      if (action.toCategoryId !== selectedId) return undefined;
      const fromSelected = !action.categoryId || action.categoryId === selectedId;
      return fromSelected && action.listId && action.listId !== action.toListId
        ? [action.listId, action.toListId]
        : [action.toListId];
    }
    if (!LIST_ACTIONS.has(action.type) || !('listId' in action) || (action.categoryId && action.categoryId !== selectedId)) return undefined;
    return action.type === 'task.move' && action.toListId ? [action.listId, action.toListId] : [action.listId];
  }

  /** @param {WorkspaceAction} action @param {DispatchOptions} [options] */
  function dispatch(action, {
    render = true, message = '', focus = null, banner, dismissBanner, arrival, afterRender, refused = undefined, recordHistory = true,
  } = {}) {
    if (store.tabIsStale(getSync()?.error) && action.type !== 'category.select') { nudgeStaleWarning(); return false; }
    if (render && store.activeInlineEdit?.() === false) return false;
    let caughtUp = behindOtherTab() && takeOtherTabWorkspace();
    if (behindOtherTab()) return false;
    const shareInvites = getShareInvites();
    if (shareInvites.takeSharedLists()) caughtUp = true;

    const preState = store.state, shared = getShared();
    const undone = action.type === 'undo' ? preState.trash.find(entry => entry.entity.id === action.deletedId) : null;
    const undoKind = undone?.kind;
    const addingList = action.type === 'list.add';
    const deletingListId = action.type === 'list.delete' || action.type === 'list.discard' ? action.listId : null;
    const deletingList = deletingListId !== null;
    const compact = compactCategories();
    const transferringList = (action.type === 'list.move' && action.toCategoryId && !action.selectDestination) || action.type === 'list.archive';
    const layoutSelector = action.type === 'list.sort' ? `[data-list="${CSS.escape(action.listId)}"] [data-task]`
      : action.type === 'task.delete' ? `[data-list="${CSS.escape(action.listId)}"] :is([data-task],.completed-section-container)`
      : undoKind === 'task' ? '[data-task]'
      : deletingList && !compact ? '.list, .board-end-actions'
      : transferringList || deletingList || undoKind === 'list' ? '.list'
      : action.type === 'category.delete' || undoKind === 'category' ? '.category-tab' : null;
    const layoutId = (/** @type {HTMLElement} */ el) => el.dataset.task || el.dataset.list || el.dataset.category || el.dataset.action
      || (el.matches('.completed-section-container') ? `completed-${/** @type {HTMLElement} */ (el.closest('[data-list]')).dataset.list}`
        : el.matches('.board-end-actions') ? 'board-end-actions' : undefined);
    const animateLayout = Boolean(render && layoutSelector && !reduce.matches);
    const restoringList = undoKind === 'list' && compact;
    const animateListSlide = deletingList || (restoringList && undone?.categoryId === preState.selectedId);
    const restoringId = restoringList && undone ? undone.entity.id : null;
    const fadingList = restoringId ? doc.querySelector(`.board-outgoing .list-deleting[data-list="${CSS.escape(restoringId)}"]`) : null;
    const fadeStart = fadingList ? Number(getComputedStyle(fadingList).opacity) : 0;
    const previousLayout = fadingList?.parentElement ?? app;
    const before = animateLayout && layoutSelector
      ? new Map(Array.from(/** @type {NodeListOf<HTMLElement>} */ (previousLayout.querySelectorAll(layoutSelector)), el => [layoutId(el), el.getBoundingClientRect()]))
      : null;
    const previousTabs = animateLayout && animateListSlide && compact
      ? /** @type {HTMLElement | null} */ (fadingList ? doc.querySelector('.list-tabs-outgoing') : app.querySelector('.list-tabs')) : null;
    const tabsBefore = previousTabs ? captureListTabs(previousTabs) : null;
    const leavingListId = deletingListId ?? (action.type === 'list.archive' ? action.listId : null);
    const leavingList = leavingListId !== null && compact;
    const activeCat = store.current();
    const lists = leavingList && activeCat
      ? (isArchivedCategory(activeCat) ? activeCat.lists : activeCat.lists.filter(list => !isArchivedList(list) || list.id === store.openArchivedListId))
      : null;
    const deletedIndex = lists && leavingListId ? lists.findIndex(list => list.id === leavingListId) : -1;
    const nextListId = deletedIndex >= 0 && lists ? (lists[deletedIndex - 1] ?? lists[deletedIndex + 1])?.id
      : action.type === 'list.move' && action.selectDestination ? action.listId : restoringId ?? undefined;
    const outgoing = animateLayout && deletingList ? /** @type {HTMLElement | null} */ (app.querySelector('#board')) : null;
    const deletedBounds = outgoing && before && deletingListId ? before.get(deletingListId) : undefined;
    const boardBounds = deletedBounds && outgoing ? outgoing.getBoundingClientRect() : null;
    const showExit = Boolean(boardBounds && deletedBounds && deletedBounds.right > boardBounds.left && deletedBounds.left < boardBounds.right);
    const boardScroll = showExit && outgoing ? outgoing.scrollLeft : 0;
    const listScroll = showExit && outgoing ? captureListScroll(outgoing) : null;
    const boardPadding = showExit && outgoing ? getComputedStyle(outgoing).paddingBlockEnd : '';

    let crossing = '';
    /** @type {{ trashDropped: import('./core.js').TrashEntry[], workspaceFill?: number }} */
    const report = { trashDropped: [] };
    let rollback = store.state;
    try {
      let nextState = transition(rollback, action, report);
      const locked = shared && rollback !== nextState ? shared.viewOnly(nextState) : null;
      if (locked) { store.state = rollback; showActionError(p.sharedViewOnly(locked.name)); return false; }
      store.state = nextState;
      persist(action.type === 'category.select');
      if (behindOtherTab() && takeOtherTabWorkspace()) {
        caughtUp = true;
        rollback = store.state;
        if (action.type === 'list.delete-completed' && banner?.completedRestore) {
          const latest = rollback.categories.find(c => c.id === action.categoryId)
            ?.lists.find(l => l.id === action.listId);
          const items = latest?.tasks.flatMap((task, index) =>
            task.done ? [{ index, task: structuredClone(task) }] : []) ?? [];
          banner.completedRestore = { categoryId: action.categoryId ?? rollback.selectedId ?? '', listId: action.listId, items };
          banner.message = message = p.deletedCompleted(items.length);
        }
        report.trashDropped = [];
        nextState = transition(rollback, action, report);
        const retryLocked = shared && rollback !== nextState ? shared.viewOnly(nextState) : null;
        if (retryLocked) { store.state = rollback; showActionError(p.sharedViewOnly(retryLocked.name)); return false; }
        store.state = nextState;
        persist(action.type === 'category.select');
      }
      if (behindOtherTab()) {
        store.state = rollback;
        if (caughtUp) { store.boardBehind = true; scheduleCatchUp(); }
        return false;
      }
      const finalState = store.state;
      if (shared && rollback !== finalState && rollback.categories.some(category => category.lists.some(isSharedList))) {
        images.moved(rollback, finalState);
        crossing = shareInvites.sharedMoveNotice(rollback, finalState, action);
      }
    } catch (error) {
      store.state = rollback;
      if (caughtUp) { store.boardBehind = true; scheduleCatchUp(); }
      if (refused) refused(error, rollback);
      else if (error instanceof WorkspaceLimitError) showLimitError(error, action);
      else showActionError(/** @type {Error} */ (error).message);
      return false;
    }

    if (recordHistory && undoHistory.record(rollback, action, store.state) && banner && !banner.historyToken) {
      banner.historyToken = undoHistory.lastToken();
    }
    const switchedCategory = store.state.selectedId !== preState.selectedId;
    if (switchedCategory && store.openArchivedListId
        && !store.state.categories.find(c => c.id === store.state.selectedId)?.lists.some(l => l.id === store.openArchivedListId && isArchivedList(l))) {
      store.openArchivedListId = null;
    }
    const limitAlert = workspaceLimitAlert();
    if (limitAlert) limitAlert.hidden = true;
    toasts.clearError();
    const gaveWay = trashGaveWay(report.trashDropped, banner?.undoAction === 'undo' ? (banner.deletedIds ?? (banner.deletedId ? [banner.deletedId] : [])) : []);
    if (gaveWay.deleted && banner) {
      delete banner.undoAction;
      banner.message = message = gaveWay.deleted;
      banner.wrap = true;
      banner.timed = true;
    }
    if (!render) getRemindersBridge().markOverdueReminders();
    if (caughtUp && !render) { store.boardBehind = true; scheduleCatchUp(); }
    toasts.stage(banner, dismissBanner);
    if (crossing) {
      toasts.show({ message: crossing, wrap: true, timed: true, inCategoryManager: categoryManager.open });
      announce(crossing);
    }
    if (!gaveWay.older && !gaveWay.deleted && !['category.select', 'haptics'].includes(action.type)) warnNearlyFull(report.workspaceFill);
    if (gaveWay.older) {
      toasts.show({ message: gaveWay.older, wrap: true, timed: true, inCategoryManager: categoryManager.open, host: topDialog() });
      announce(gaveWay.older);
    }
    if (render) {
      renderApp(banner ? null : focus, {
        addingList,
        switchingCategory: action.type === 'category.select' || Boolean(action.type === 'list.move' && action.selectDestination && switchedCategory),
        nextListId,
        listIds: caughtUp ? undefined : changedLists(action),
      });
    } else toasts.render();

    /** @type {Array<Promise<unknown>>} */
    const motion = [];
    if (banner && store.menuExit) motion.push(store.menuExit.finished);
    if (!reduce.matches && banner?.inCategoryManager && categoryManager.open) {
      motion.push(...categoryManager.getAnimations().map((/** @type {Animation} */ animation) => animation.finished));
    }
    if (arrival) motion.push(arrival);
    if (animateLayout && layoutSelector && before) {
      const board = animateListSlide ? /** @type {HTMLElement | null} */ (app.querySelector('#board')) : null;
      const slide = () => {
        /** @type {Animation[]} */
        const animations = [];
        const sortingTasks = action.type === 'list.sort';
        board?.classList.add('list-layout-moving');
        const restored = restoringId ? doc.getElementById(`board-list-${restoringId}`) : null;
        for (const [index, el] of [.../** @type {NodeListOf<HTMLElement>} */ (app.querySelectorAll(layoutSelector))].entries()) {
          if (el === restored) continue;
          const old = before.get(layoutId(el)), rect = el.getBoundingClientRect();
          if (sortingTasks && (!old?.height || !rect.height)) continue;
          if (!old) animations.push(el.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'translateY(0)' }], { duration: 200, easing: ease }));
          else if (old.top !== rect.top || old.left !== rect.left) animations.push(el.animate([
            { transform: `translate(${old.left - rect.left}px, ${old.top - rect.top}px)` },
            { transform: 'translate(0,0)' },
          ], animateListSlide
            ? listSlideTiming
            : sortingTasks
              ? { duration: Math.min(420, 320 + Math.abs(old.top - rect.top) * .2),
                delay: Math.min(48, index * 6), easing: easeMove, fill: 'backwards' }
              : action.type === 'task.delete' ? taskDeleteSlide
              : { duration: 200, easing: ease }));
        }
        const currentTabs = animateListSlide ? /** @type {HTMLElement | null} */ (app.querySelector('.list-tabs')) : null;
        const tabs = tabsBefore && currentTabs ? slideListTabs(currentTabs, tabsBefore, restoringId, showExit ? deletingListId : null) : null;
        const boardMoved = animations.length > 0;
        if (board) void Promise.allSettled(animations.map(a => a.finished)).then(() => board.classList.remove('list-layout-moving'));
        if (tabs) animations.push(...tabs.animations);
        if (restored && restoringId) {
          const delay = animateListSlide && (boardMoved || tabs?.moved) ? listSlideTiming.duration + LIST_GAP_DURATION : 0;
          restored.inert = true;
          /** @type {KeyframeAnimationOptions} */
          const timing = { delay, duration: listFadeDuration, easing: 'ease-in', fill: 'backwards' };
          const fade = restored.animate({ opacity: [fadeStart, 1] }, timing);
          animations.push(fade);
          if (currentTabs) {
            const tabName = listTab(restoringId, currentTabs)?.querySelector('.list-tab-name');
            const tabToFade = /** @type {HTMLElement | null} */ (tabsBefore?.indicator ? tabName : tabName?.closest('.list-tab'));
            if (tabToFade) animations.push(tabToFade.animate({ opacity: [fadeStart, 1] }, timing));
          }
          const reveal = () => { restored.inert = false; };
          fade.finished.then(reveal, reveal);
        }
        return animations.map(animation => animation.finished);
      };

      if (outgoing && boardBounds && listScroll && deletingListId) {
        outgoing.style.paddingBlockEnd = boardPadding;
        placeOutgoingBoard(outgoing, boardBounds, boardScroll, listScroll);
        const list = /** @type {HTMLElement} */ (outgoing.querySelector(`[data-list="${CSS.escape(deletingListId)}"]`));
        list.classList.add('list-deleting');
        const tab = previousTabs ? listTab(deletingListId, previousTabs) : null;
        if (tab && previousTabs && tabsBefore) {
          placeOutgoingSurface(previousTabs, tabsBefore.bounds, 'list-tabs-outgoing');
          previousTabs.scrollLeft = tabsBefore.scrollLeft;
        }
        motion.push(animateBoardExit(outgoing, list, {
          duration: listFadeDuration, hold: LIST_GAP_DURATION, onFinish: slide,
          tabStrip: tab ? previousTabs : null, tabToFade: tab, coveredBoard: compact ? null : board,
        }));
      } else motion.push(...slide());
    }
    const extraMotion = afterRender?.();
    if (extraMotion) motion.push(extraMotion);
    const focused = doc.activeElement;
    const finishBanner = () => {
      if (banner && !toasts.reveal(banner, focus, focused)) return;
      if (message) announce(store.storageError ? `${message} ${store.storageError}` : message);
    };
    if (banner && motion.length) void Promise.allSettled(motion).then(finishBanner);
    else {
      if (motion.length) void Promise.allSettled(motion);
      finishBanner();
    }
    return true;
  }

  function runKeyboardUndo(redo = false) {
    if (store.tabIsStale(getSync()?.error)) { nudgeStaleWarning(); return false; }
    if (store.activeInlineEdit?.() === false) return false;
    const caughtUp = behindOtherTab() && takeOtherTabWorkspace();
    if (behindOtherTab()) return false;
    while (true) {
      const entry = redo ? undoHistory.popRedo() : undoHistory.popUndo();
      if (!entry) {
        if (caughtUp) renderApp();
        return false;
      }
      const rawActions = redo ? entry.redo : entry.undo;
      const actions = Array.isArray(rawActions) ? rawActions : [rawActions];
      const label = `${redo ? 'Redone' : 'Undone'}: ${entry.label}`;
      const snap = () => JSON.stringify({ categories: store.state.categories, trash: store.state.trash });
      const beforeSnap = snap();
      let applied = 0;
      if (actions.length > 1) {
        for (const act of actions) if (dispatch(act, { render: false, recordHistory: false })) applied++;
        if (!applied) { undoHistory.discardPop(entry, redo); if (caughtUp) renderApp(); return false; }
      } else if (!dispatch(actions[0], { recordHistory: false, message: label })) {
        undoHistory.discardPop(entry, redo);
        if (caughtUp) renderApp();
        return false;
      }
      // If the target item/list was already deleted or left elsewhere, skip this no-op entry and try the next one.
      if (snap() === beforeSnap) {
        undoHistory.discardPop(entry, redo);
        continue;
      }
      if (actions.length > 1) renderApp();
      if (!redo && entry.token) {
        const staleBanner = toasts.findUndo(item => item.historyToken === entry.token);
        if (staleBanner) toasts.dismiss(staleBanner);
      }
      if (undoStillApplies) toasts.clear(undoStillApplies, { keepTimed: true });
      toasts.show({ message: label, timed: true });
      announce(label);
      playSound('undo');
      return true;
    }
  }

  /** @param {Toast | null | undefined} banner */
  function undo(banner) {
    if (!banner) return;
    const { deletedIds } = banner;
    if (deletedIds) {
      let restored = 0;
      undoHistory.withoutRecording(() => {
        for (const deletedId of [...deletedIds].reverse()) {
          if (store.state.trash.some(entry => entry.entity.id === deletedId)
            && dispatch({ type: 'undo', deletedId }, { render: false, dismissBanner: banner, recordHistory: false })) restored++;
        }
      });
      if (!restored) return;
      undoHistory.reconcileToastUndo(banner.historyToken);
      renderApp();
      announce(p.itemsRestored(restored));
      pulse('confirm');
      playSound('undo');
      return;
    }
    const deleted = store.state.trash.find(entry => entry.entity.id === banner.deletedId);
    if (!deleted) return;
    const restoredOk = undoHistory.withoutRecording(() => {
      const hasArchiveRestore = Boolean(banner.archivedList || banner.archivedListIds?.length || banner.archivedCategory);
      if (!dispatch({ type: 'undo', deletedId: banner.deletedId }, { dismissBanner: banner, recordHistory: false, ...(hasArchiveRestore && { render: false }) })) return false;
      if (banner.archivedList) {
        dispatch({ type: 'list.archive', categoryId: banner.archivedList.categoryId, listId: banner.archivedList.listId }, { render: false, recordHistory: false });
      }
      if (banner.archivedListIds?.length) {
        for (const listId of banner.archivedListIds) {
          dispatch({ type: 'list.archive', categoryId: deleted.entity.id, listId }, { render: false, recordHistory: false });
        }
      }
      if (banner.archivedCategory) {
        dispatch({ type: 'category.archive', categoryId: deleted.entity.id }, { render: false, recordHistory: false });
      }
      if (hasArchiveRestore) renderApp();
      return true;
    });
    if (!restoredOk) return;
    undoHistory.reconcileToastUndo(banner.historyToken);
    pulse('confirm');
    playSound('undo');
    if (categoryManager.open) {
      if (deleted.kind === 'category') getCategoryManager().renderCategoryManager?.(deleted.entity.id, 'category.rename');
      else if (deleted.kind === 'list') getCategoryManager().renderCategoryManager?.(deleted.entity.id, 'list.rename-dialog');
      else getCategoryManager().managerCloseButton()?.focus();
      return;
    }
    const restored = deleted.kind === 'task' ? doc.querySelector(`[data-task="${CSS.escape(deleted.entity.id)}"]`) : null;
    const containingList = deleted.kind === 'task' && !restored
      ? store.current()?.lists.find(item => item.tasks.some(task => task.id === deleted.entity.id)) : null;
    const closed = deleted.kind === 'task'
      ? (restored ? restored.closest('.completed-section:not([open])')
        : containingList ? app.querySelector(`[data-list="${CSS.escape(containingList.id)}"] .completed-section[data-undrawn]`) : null) : null;
    const restoredListFocus = deleted.kind === 'list'
      ? (compactCategories() ? listTab(deleted.entity.id) : /** @type {HTMLElement | null} */ (doc.querySelector(listMenuSelector(deleted.entity.id)))) : null;
    const focus = /** @type {HTMLElement | null} */ (deleted.kind === 'task'
      ? (closed ? closed.querySelector('summary') : restored?.querySelector('[data-field="title"]')) : restoredListFocus);
    if (deleted.kind === 'category') focusCategory();
    else if (focus) focus.focus({ preventScroll: compactCategories() && deleted.kind === 'list' });
  }

  // ---- Completed section lazy rendering, search reveal, and drag assembly ----

  /** @param {HTMLElement} section @param {number} undrawn */
  function markUndrawn(section, undrawn) {
    if (undrawn > 0) section.dataset.undrawn = String(undrawn);
    else section.removeAttribute('data-undrawn');
    const more = /** @type {HTMLElement | null} */ (section.querySelector('.completed-more'));
    if (more) more.hidden = !(undrawn > 0);
  }

  /** @param {HTMLElement | null | undefined} listElement */
  function drawCompleted(listElement, count = COMPLETED_BATCH, redraw = false) {
    const section = /** @type {HTMLDetailsElement | null} */ (listElement?.querySelector('.completed-section') ?? null);
    const list = section && listElement ? store.current()?.lists.find((/** @type {import('./core.js').List} */ item) => item.id === listElement.dataset.list) : null;
    if (!section || !list || !listElement) return;
    const group = /** @type {HTMLElement} */ (section.querySelector('.completed-task-list'));
    const groups = sortedTaskGroups(list.tasks, sortOrderOf(list));
    const shown = /** @type {HTMLElement[]} */ ([...group.querySelectorAll(':scope > [data-task]')]);
    const drawn = shown.length;
    const keep = !redraw && shown.every((card, index) => card.dataset.task === groups.completed[index]?.id);
    const cards = completedCards(list, Math.max(count, drawn), groups, keep ? drawn : 0);
    if (!redraw && cards.drawn <= drawn) return;
    if (keep) group.insertAdjacentHTML('beforeend', cards.html);
    else group.innerHTML = cards.html;
    markUndrawn(section, cards.undrawn);
    const arriving = getTaskNoteOps()?.getArrivingDestinations();
    if (arriving) {
      for (const held of /** @type {NodeListOf<HTMLElement>} */ (listElement.querySelectorAll('.task-list [data-held-task]'))) {
        const card = /** @type {HTMLElement | null} */ (group.querySelector(`[data-task="${CSS.escape(held.dataset.heldTask ?? '')}"]`));
        if (!card || arriving.includes(card)) continue;
        card.hidden = true;
        arriving.push(card);
      }
    }
    selection.paintSelection();
  }

  /** @param {HTMLElement} btn */
  function showMoreCompleted(btn) {
    const listElement = /** @type {HTMLElement | null} */ (btn.closest('[data-list]'));
    if (!listElement) return;
    const cards = () => /** @type {NodeListOf<HTMLElement>} */ (listElement.querySelectorAll('.completed-task-list > [data-task]'));
    const drawn = cards().length;
    drawCompleted(listElement, drawn + COMPLETED_BATCH);
    if (btn.hidden) cards()[drawn]?.focus({ preventScroll: true });
    announce(t.moreCompletedShown);
  }

  /** @param {List} list */
  function settleCompleted(list) {
    const listElement = /** @type {HTMLElement | null} */ (app.querySelector(`[data-list="${CSS.escape(list.id)}"]`));
    const section = /** @type {HTMLDetailsElement | null} */ (listElement?.querySelector('.completed-section') ?? null);
    if (!section) return;
    const drawn = section.querySelectorAll('.completed-task-list > [data-task]').length;
    const undrawn = completedTasks(list.tasks).length - drawn;
    if (undrawn === Number(section.dataset.undrawn ?? 0)) return;
    markUndrawn(section, undrawn);
    const label = section.querySelector('.completed-label');
    if (label) label.textContent = p.completed(undrawn + drawn);
    if (section.open) drawCompleted(listElement, COMPLETED_BATCH, true);
  }

  /** @param {string} taskId */
  function taskCard(taskId) {
    const find = () => /** @type {HTMLElement | null} */ (app.querySelector(`[data-task="${CSS.escape(taskId)}"]`));
    const card = find();
    if (card) return card;
    const list = store.current()?.lists.find(item => item.tasks.some(task => task.id === taskId));
    if (!list) return null;
    const index = sortedTaskGroups(list.tasks, sortOrderOf(list)).completed.findIndex(task => task.id === taskId);
    if (index >= 0) drawCompleted(/** @type {HTMLElement | null} */ (app.querySelector(`[data-list="${CSS.escape(list.id)}"]`)), index + 1);
    return find();
  }

  /** @param {HTMLElement} card @param {ScrollLogicalPosition} [block] */
  function revealTask(card, block = 'nearest') {
    const completed = /** @type {HTMLDetailsElement | null} */ (card.closest('.completed-section'));
    if (completed) completed.open = true;
    if (card.dataset.listId) showList(card.dataset.listId);
    const listBody = /** @type {HTMLElement | null} */ (card.closest('.list-body'));
    const alignment = block === 'center' && listBody && card.offsetHeight > listBody.clientHeight ? 'start' : block;
    card.scrollIntoView({ block: alignment, inline: 'nearest', behavior: 'instant' });
  }

  /** @param {string} categoryId @param {string} id */
  function goToTask(categoryId, id) {
    const located = store.locateTask(id);
    const openingArchived = Boolean(located && !isArchivedCategory(located.category) && isArchivedList(located.list));
    if (openingArchived && located) {
      store.openArchivedListId = located.list.id;
      store.rememberList(located.category.id, located.list.id);
    }
    const revealResult = () => {
      getTaskNoteOps().settleTaskStatus();
      const card = taskCard(id);
      if (!card) return;
      const section = card.closest('.completed-section');
      card.classList.add('search-target');
      section?.classList.add('holds-search-target');
      card.addEventListener('blur', () => {
        card.classList.remove('search-target');
        section?.classList.remove('holds-search-target');
      }, { once: true });
      revealTask(card, 'center');
      card.focus({ preventScroll: true });
      const cue = doc.createElement('span');
      cue.className = 'search-target-cue';
      cue.setAttribute('aria-hidden', 'true');
      card.append(cue);
      const fade = cue.animate({ opacity: [1, 0] }, { delay: 1000, duration: reduce.matches ? 0 : 300, fill: 'backwards', easing: 'ease-out' });
      const remove = () => cue.remove();
      fade.finished.then(remove, remove);
    };
    const go = () => {
      app.querySelector('.search-target-cue')?.remove();
      if (openingArchived && store.state.selectedId === categoryId) { renderApp(); revealResult(); }
      else selectCategory(categoryId, revealResult, { keepArchivedList: openingArchived });
    };
    if (!getTaskSearch().close(false, { onClose: go })) go();
  }

  const openSearchResult = (/** @type {{ categoryId: string, id: string }} */ { categoryId, id }) => goToTask(categoryId, id);

  /**
   * @param {HTMLElement | null} board
   * @param {HTMLElement | null} tabs
   * @param {HTMLElement | null} listTabs
   * @param {boolean} keepNavigation
   */
  function attachBoardDrags(board, tabs, listTabs, keepNavigation) {
    const catListOps = getCategoryListOps(), taskOps = getTaskNoteOps();
    const options = {
      ...dragFeedback,
      canStart: () => !store.tabIsStale(getSync()?.error) && !dragController?.isTracking(),
      onStart: () => {
        getBoardNavigation()?.cancel();
        getListNavigation()?.interrupt();
        catListOps.settleListReturn();
        taskOps.settleTaskStatus();
        getCloseMenu()(false);
      },
    };
    if (!keepNavigation) {
      categoryDrag = tabs ? attachTabDrag({ ...options, tabs, onDrop: (id, index) => catListOps.moveCategory(id, index, { render: false }) }) : null;
    }
    const onFinish = () => getListNavigation()?.finishDrag();
    const taskDrag = board ? attachTaskDrag({
      ...options, board, onDrop: taskOps.moveTask, previewChildren: taskOps.previewTaskChildren,
      getBatch: id => selection.selectionBatch('task', id), onBatchDrop: taskOps.dropTaskBatch,
      categoryStrip: tabs, onCategoryOpen: taskOps.carryTaskToCategory, onCategoryDrop: taskOps.dropTaskFromCategory,
      categoryBar: doc.querySelector('.category-bar'), listStrip: listTabs, onListOpen: id => showList(id, { animate: true }),
      onSettle: taskOps.finishConversion, onListPreview: (id, dist) => getListNavigation()?.previewTask(id, dist), onFinish,
      isListCleared: taskOps.isListCleared, onListCleared: taskOps.celebrateClearedList, drawCompleted,
      /** @param {string} listId @param {string} taskId */
      getChildIds(listId, taskId) {
        const list = store.current()?.lists.find(entry => entry.id === listId);
        return list ? taskChildren(list.tasks, taskId).map(child => child.id) : [];
      },
    }) : null;
    const listDrag = board ? attachListDrag({
      ...options, board, onDrop: catListOps.moveList, categoryStrip: tabs, onCategoryDrop: catListOps.moveListToCategory,
      archiveTarget: isArchivedCategory(store.current()) ? null : app.querySelector('#desktop-category-archived'),
      onArchiveDrop: catListOps.archiveLists,
      onCategoryOpen: catListOps.carryListToCategory, onCarriedDrop: catListOps.dropListFromCategory,
      getBatch: id => selection.selectionBatch('list', id), onBatchDrop: catListOps.dropListBatch,
      onPreview: (id, index) => getListNavigation()?.previewOrder(id, index), onFinish,
    }) : null;
    const drags = [listDrag, taskDrag, categoryDrag];
    dragController = {
      cancel() { for (const drag of drags) drag?.cancel(); },
      resumeTask: carried => Boolean(taskDrag?.resume(carried)),
      resumeList: carried => Boolean(listDrag?.resume(carried)),
      isDragging: () => drags.some(drag => drag?.isDragging()),
      isTracking: () => drags.some(drag => drag?.isTracking()),
    };
    return dragController;
  }

  return {
    getDragController: () => dragController,
    settleBoardExit: () => settleBoardExit?.(),
    placeOutgoingSurface,
    placeOutgoingBoard,
    showActionError,
    showLimitError,
    dispatch: /** @type {Dispatch} */ (dispatch),
    runKeyboardUndo,
    undo,
    drawCompleted,
    showMoreCompleted,
    settleCompleted,
    taskCard,
    revealTask,
    goToTask,
    openSearchResult,
    attachBoardDrags,
  };
}
