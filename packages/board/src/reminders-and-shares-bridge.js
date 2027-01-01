// Reminder picker/chips, notification action ingestion, Web Share Target & Android share handling,
// and per-list item-kind / recent-share-target persistence.
import { isNote, isReminderDate, isReminderTime, itemName, nextReminder } from './core.js';
import { copy as t, phrases as p } from './text.js';
import { createActivePulseTracker, reduce } from './board-motion.js';
import { ease } from './motion.js';
import { showReminderPicker } from './reminder-picker.js';
import { formatReminder, isOverdue, refreshReminderChips } from './reminder-format.js';
import {
  notificationsBlocked, notificationsUnsupported, requestReminderPermission, startReminderAlerts, takeReminderActions, updateReminderAlerts,
} from './reminder-alerts.js';
import { shareListId, sharedTask } from './shared-task.js';
import { receiveWebShare } from './web-share.js';

const SHARE_KIND = 'noticas.share-kind';
const REMINDER_ADDED_DURATION = 420;

/**
 * @typedef {import('./core.js').Reminder} Reminder
 * @typedef {import('./toasts.js').Toast} Toast
 * @typedef {'note' | 'task'} ItemKind
 * @typedef {{ listId: string, kind?: string, listName?: string }} AddedShare The task or note a share became.
 * @typedef {(added: AddedShare | null) => void} FinishShare
 * @typedef {(text: string, finishShare: FinishShare, options?: { listId?: string, images?: File[] }) => void} ReceiveShare
 * @typedef {ReturnType<typeof sharedTask> & { listId?: string | null, images: File[], kind: ItemKind }} SharePrefill
 * @typedef {ReturnType<typeof createRemindersAndSharesBridge>} RemindersAndSharesBridge
 */

/**
 * @param {{
 *   doc?: Document,
 *   win?: Window & typeof globalThis,
 *   app: HTMLElement,
 *   storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
 *   android: import('./platform.js').AndroidPlatform | null,
 *   account: { id: string | null, localMode?: boolean },
 *   toasts: Pick<import('./toasts.js').Toasts, 'show' | 'dismiss'>,
 *   undoHistory: Pick<ReturnType<typeof import('./undo-history.js').createUndoHistory>, 'withoutRecording' | 'reconcileToastUndo'>,
 *   store: import('./board-store.js').BoardStore,
 *   reminderPush: Pick<ReturnType<typeof import('./reminder-push.js').createReminderPush>, 'available' | 'receiving' | 'receiveReminders'> | null,
 *   blockingDialogs: () => Array<HTMLDialogElement | null>,
 *   announce: (text: string) => void,
 *   playSound: (name: 'undo') => void,
 *   dispatch: import('./board-dispatch.js').Dispatch,
 *   selectCategory: (id: string, onSelected?: () => void) => void,
 *   goToTask: (categoryId: string, id: string) => void,
 *   openTaskScreen: (card: null, options: { prefill: SharePrefill, onClosed: FinishShare }) => boolean | void,
 *   getCategoryBar: () => { hiddenIds: Set<string> } | null | undefined,
 *   refreshNotificationPrompt: () => void,
 *   scheduleCatchUp: (delay?: number) => void,
 * }} deps
 */
export function createRemindersAndSharesBridge(deps) {
  const {
    doc = document,
    win = window,
    app,
    storage,
    android,
    account,
    toasts,
    undoHistory,
    store,
    reminderPush,
    blockingDialogs,
    announce,
    playSound,
    dispatch,
    selectCategory,
    goToTask,
    openTaskScreen,
    getCategoryBar,
    refreshNotificationPrompt,
    scheduleCatchUp,
  } = deps;

  function overdueCategoryIds() {
    const now = new Date();
    const { state } = store;
    return new Set(
      (state?.categories ?? [])
        .filter(cat => !cat.archivedAt && cat.lists.some(list => !list.archivedAt && list.tasks.some(task => isOverdue(task, now))))
        .map(cat => cat.id),
    );
  }

  /**
   * @param {Element} control
   * @param {Element | null} host
   * @param {boolean} show
   * @param {string} description
   */
  function markOverdue(control, host, show, description) {
    const dot = control.querySelector('.overdue-dot');
    if (show === Boolean(dot)) return;
    if (dot) {
      dot.remove();
      control.removeAttribute('aria-description');
      return;
    }
    if (!host) return;
    host.insertAdjacentHTML('beforeend', '<span class="overdue-dot" aria-hidden="true"></span>');
    control.setAttribute('aria-description', description);
  }

  /**
   * @param {Element} element
   * @param {Set<string>} [overdue]
   */
  function markOverdueMenuRows(element, overdue = overdueCategoryIds()) {
    for (const row of element.querySelectorAll('[data-action="category.select"]')) {
      markOverdue(row, row, overdue.has(/** @type {HTMLElement} */ (row).dataset.id ?? ''), t.hasOverdueReminders);
    }
  }

  function markOverdueReminders() {
    if (!store.state) return;
    const overdue = overdueCategoryIds();
    for (const tab of app.querySelectorAll('.category-tab[data-category]')) {
      markOverdue(tab, tab.querySelector('.category-tab-content'), overdue.has(/** @type {HTMLElement} */ (tab).dataset.category ?? ''), t.hasOverdueReminders);
    }
    const now = new Date();
    const lists = new Map((store.current()?.lists ?? []).map(list => [list.id, list]));
    for (const tab of app.querySelectorAll('.list-tab[data-id]')) {
      const list = lists.get(/** @type {HTMLElement} */ (tab).dataset.id ?? '');
      markOverdue(tab, tab, Boolean(list && !list.archivedAt && list.tasks.some(task => isOverdue(task, now))), t.hasOverdueReminders);
    }
    const { menu } = store;
    if (menu?.element.matches('.category-picker-menu')) markOverdueMenuRows(menu.element, overdue);
    for (const tab of app.querySelectorAll('.category-bar-tab')) {
      markOverdue(tab, tab.querySelector('.category-bar-tab-content'), overdue.has(/** @type {HTMLElement} */ (tab).dataset.id ?? ''), t.hasOverdueReminders);
    }
    const barMore = app.querySelector('#category-bar-more');
    const barHidden = getCategoryBar()?.hiddenIds ?? [];
    if (barMore) markOverdue(barMore, barMore, [...barHidden].some(id => overdue.has(id)), t.categoriesHaveOverdueReminders);
  }

  /** @param {string} listId */
  const addKindKey = listId => `noticas.add-kind.${listId}`;

  /**
   * @param {string} key
   * @returns {'note' | 'task'}
   */
  function lastKind(key) {
    try {
      return storage.getItem(key) === 'note' ? 'note' : 'task';
    } catch { return 'task'; }
  }

  /**
   * @param {string} key
   * @param {'note' | 'task'} kind
   */
  function rememberKind(key, kind) {
    if (lastKind(key) === kind) return;
    try { storage.setItem(key, kind); } catch { /* Keep the previous kind. */ }
  }

  /** @returns {string[]} */
  function recentShareLists() {
    try {
      const recent = JSON.parse(storage.getItem('noticas.share-lists') ?? 'null');
      return Array.isArray(recent) ? recent.filter(id => typeof id === 'string') : [];
    } catch { return []; }
  }

  /** @param {string} listId */
  function rememberShareList(listId) {
    const recent = [listId, ...recentShareLists().filter(id => id !== listId)].slice(0, 8);
    try { storage.setItem('noticas.share-lists', JSON.stringify(recent)); } catch { /* Keep the previous order. */ }
    updateShareTargets(store.state);
  }

  /** @param {import('./core.js').Workspace} workspace */
  function updateShareTargets(workspace) {
    if (!android) return;
    const lists = workspace.categories.flatMap(category =>
      category.lists.map(list => ({ id: list.id, name: list.name, category: category.name })));
    const byId = new Map(lists.map(list => [list.id, list]));
    const firstLists = workspace.categories.map(category => category.lists[0]?.id).filter(Boolean);
    const ids = [...new Set([...recentShareLists().filter(id => byId.has(id)), ...firstLists, ...lists.map(list => list.id)])].slice(0, 4);
    /** @param {string} name */
    const duplicate = name => lists.filter(list => list.name === name).length > 1;
    android.setShareTargets(ids.map(id => {
      const entry = /** @type {{ name: string, category: string }} */ (byId.get(id));
      return { id, label: duplicate(entry.name) ? `${entry.category} › ${entry.name}` : entry.name, longLabel: `${entry.name} · ${entry.category}` };
    }));
  }

  const reminderPulses = createActivePulseTracker({
    findCard: id => app.querySelector(`[data-task="${CSS.escape(id)}"]`),
    isApplied: card => Boolean(card.querySelector('.reminder-chip-row.reminder-added')),
    apply(card, _id, _pulse, elapsed, clear) {
      const row = /** @type {HTMLElement | null} */ (card.querySelector('.reminder-chip-row'));
      if (!row) return;
      row.classList.add('reminder-added');
      const chip = /** @type {HTMLElement | null} */ (row.querySelector('.reminder-chip'));
      const bell = /** @type {HTMLElement | SVGElement | null} */ (chip?.querySelector('svg') ?? null);
      if (elapsed > 0) {
        if (chip) chip.style.animationDelay = `-${elapsed}ms`;
        if (bell) bell.style.animationDelay = `-${elapsed}ms`;
      }
      row.addEventListener('animationend', function done(/** @type {AnimationEvent} */ event) {
        if (event.animationName !== 'reminder-added-settle') return;
        row.classList.remove('reminder-added');
        if (chip) chip.style.animationDelay = '';
        if (bell) bell.style.animationDelay = '';
        clear();
        row.removeEventListener('animationend', done);
      });
    },
  });

  /** @param {string} id */
  function markAddedReminder(id) {
    reminderPulses.mark([id], { duration: REMINDER_ADDED_DURATION });
  }

  function restoreAddedReminderPulses() {
    reminderPulses.restore();
  }

  /** @param {Element | null} card */
  function captureReminderRemoval(card) {
    if (reduce.matches || !card) return null;
    const row = card.querySelector('.reminder-chip-row');
    if (!row) return null;
    return { beforeHeight: card.getBoundingClientRect().height, html: row.outerHTML };
  }

  /**
   * @param {string} taskId
   * @param {{ beforeHeight: number, html: string } | null} captured
   */
  function animateReminderRemoval(taskId, captured) {
    if (!captured || reduce.matches) return;
    const card = app.querySelector(`[data-task="${CSS.escape(taskId)}"]`);
    const text = card?.querySelector('.task-text');
    if (!card || !text || text.querySelector('.reminder-chip-row')) return;
    const gap = captured.beforeHeight - card.getBoundingClientRect().height;
    if (gap < 0.5) return;
    const wrapper = doc.createElement('div');
    wrapper.className = 'reminder-chip-leaving';
    wrapper.setAttribute('aria-hidden', 'true');
    wrapper.inert = true;
    wrapper.innerHTML = captured.html;
    text.append(wrapper);
    const remove = () => wrapper.remove();
    wrapper.animate(
      [
        { height: `${gap}px`, opacity: 1, transform: 'translateY(0)' },
        { height: '0px', opacity: 0, transform: 'translateY(-3px)' },
      ],
      { duration: 200, easing: ease },
    ).finished.then(remove, remove);
  }

  function reminderHint() {
    if (android) return '';
    if (notificationsUnsupported()) return 'This browser can’t show notifications, so reminders appear only on your tasks and notes.';
    if (notificationsBlocked()) return 'This browser blocks notifications from Noticas. Allow them in its site settings to get reminders here.';
    if (reminderPush?.available) return '';
    return 'Reminders arrive while Noticas is open.';
  }

  /** @param {Reminder | null | undefined} reminder */
  function reminderSaved(reminder) {
    if (!reminder) return;
    if (android) {
      android.requestNotifications();
      return;
    }
    askForNotifications();
  }

  function askForNotifications() {
    void requestReminderPermission().then(permission => {
      refreshNotificationPrompt();
      if (permission === 'granted') reminderPush?.receiveReminders();
      if (permission !== 'denied') return;
      const message = 'Allow notifications for Noticas to get reminders.';
      toasts.show({ message, wrap: true, timed: true });
      announce(message);
    }).catch(() => {});
  }

  /**
   * @param {string} taskId
   * @param {Reminder | null} reminder
   * @param {import('./board-dispatch.js').DispatchOptions & { host?: Toast['host'] }} [options]
   * @returns {import('./board-dispatch.js').DispatchOptions}
   */
  function reminderOptions(taskId, reminder, options = {}) {
    const previous = store.locateTask(taskId)?.task.reminder;
    if (reminder || !previous) return { ...options, message: reminder ? 'Reminder set.' : 'Reminder removed.' };
    const banner = { message: 'Reminder removed.', undoAction: 'task.undo-reminder', reminderRestore: { taskId, reminder: previous }, host: options.host };
    return { ...options, message: banner.message, banner };
  }

  /**
   * @param {HTMLElement | null} card
   * @param {HTMLElement} trigger
   */
  function openReminderPicker(card, trigger) {
    if (!card) return;
    store.activeInlineEdit?.();
    const { task: taskId, listId } = card.dataset;
    if (!taskId || !listId) return;
    const task = store.findTask(listId, taskId);
    if (!task) return;
    showReminderPicker({
      trigger, title: itemName(task), reminder: task.reminder, hint: reminderHint(),
      save(reminder) {
        const escapedId = CSS.escape(taskId);
        const removed = !reminder ? captureReminderRemoval(app.querySelector(`[data-task="${escapedId}"]`)) : null;
        const focus = `[data-task="${escapedId}"] ${reminder ? '.reminder-chip' : '[data-action="task.menu"]'}`;
        if (!dispatch({ type: 'task.reminder', listId, taskId, reminder }, reminderOptions(taskId, reminder, { focus }))) return false;
        if (reminder) markAddedReminder(taskId);
        else animateReminderRemoval(taskId, removed);
        reminderSaved(reminder);
        return true;
      },
      onClose() {
        const escapedId = CSS.escape(taskId);
        if (!trigger.isConnected || !trigger.checkVisibility({ visibilityProperty: true })) {
          /** @type {HTMLElement | null} */ (app.querySelector(`[data-task="${escapedId}"] .reminder-chip, [data-task="${escapedId}"] input`))
            ?.focus({ preventScroll: true });
        }
      },
    });
  }

  /** @param {HTMLElement | null} card */
  function clearReminder(card) {
    if (!card) return;
    store.activeInlineEdit?.();
    const { task: taskId, listId } = card.dataset;
    if (!taskId || !listId || !store.findTask(listId, taskId)?.reminder) return;
    const removed = captureReminderRemoval(card);
    if (!dispatch({ type: 'task.reminder', listId, taskId, reminder: null }, reminderOptions(taskId, null, { focus: '.toast-undo' }))) return;
    animateReminderRemoval(taskId, removed);
  }

  /** @param {HTMLElement} card */
  function finishNoteReminder(card) {
    const { task: taskId, listId } = card.dataset;
    if (!taskId || !listId) return;
    const reminder = store.findTask(listId, taskId)?.reminder;
    if (!reminder) return;
    const now = Date.now();
    const next = nextReminder(reminder, new Date(now));
    const removed = next ? null : captureReminderRemoval(card);
    const nextMessage = next ? p.nextReminder(formatReminder(next)) : '';
    const options = next ? { message: nextMessage } : reminderOptions(taskId, null, { focus: '.toast-undo' });
    if (!dispatch({ type: 'task.reminder-done', listId, taskId, now }, options)) return;
    if (next) {
      markAddedReminder(taskId);
      toasts.show({ message: nextMessage, timed: true });
    } else animateReminderRemoval(taskId, removed);
  }

  /** @param {Toast | null | undefined} banner */
  function restoreReminder(banner) {
    const restore = banner?.reminderRestore;
    if (!banner || !restore) return;
    const found = store.locateTask(restore.taskId);
    if (!found || found.task.reminder) {
      toasts.dismiss(banner);
      return;
    }
    store.activeInlineEdit?.();
    const { activeTaskScreen } = store;
    const render = !activeTaskScreen;
    const applied = undoHistory.withoutRecording(() => dispatch(
      { type: 'task.reminder', categoryId: found.category.id, listId: found.list.id, taskId: restore.taskId, reminder: restore.reminder },
      { render, recordHistory: false, message: 'Reminder put back.', dismissBanner: banner },
    ));
    if (!applied) return;
    undoHistory.reconcileToastUndo(banner.historyToken);
    if (!render) {
      if (activeTaskScreen?.taskId === restore.taskId) activeTaskScreen.showReminder(restore.reminder);
      store.boardBehind = true;
      scheduleCatchUp();
    } else {
      markAddedReminder(restore.taskId);
    }
    playSound('undo');
  }

  // Deduplicated overlay-close deferral for notified tasks (#task-screen and #search-screen included).
  /** @type {string | null} */
  let deferredNotifiedTaskId = null;
  /** @type {HTMLDialogElement | null} */
  let notifiedWaitSurface = null;

  const onNotifiedSurfaceClose = () => {
    notifiedWaitSurface = null;
    const nextId = deferredNotifiedTaskId;
    deferredNotifiedTaskId = null;
    if (nextId) showNotifiedTask(nextId);
  };

  function clearDeferredNotified() {
    deferredNotifiedTaskId = null;
    if (notifiedWaitSurface) {
      notifiedWaitSurface.removeEventListener('close', onNotifiedSurfaceClose);
      notifiedWaitSurface = null;
    }
  }

  /** @param {string} taskId */
  function showNotifiedTask(taskId) {
    const found = store.locateTask(taskId);
    if (!found) return;
    const activeDialog = blockingDialogs().find(surface => Boolean(surface?.open)) ?? null;
    if (activeDialog) {
      deferredNotifiedTaskId = taskId;
      if (notifiedWaitSurface !== activeDialog) {
        notifiedWaitSurface?.removeEventListener('close', onNotifiedSurfaceClose);
        notifiedWaitSurface = activeDialog;
        activeDialog.addEventListener('close', onNotifiedSurfaceClose, { once: true });
      }
      return;
    }
    clearDeferredNotified();
    store.activeInlineEdit?.();
    goToTask(found.category.id, taskId);
  }

  // Deduplicated overlay-close deferral for incoming shares (#task-screen and #search-screen included).
  /** @type {{ text: string, finishShare: FinishShare, options: { listId?: string, images?: File[] } } | null} */
  let deferredShare = null;
  /** @type {HTMLDialogElement | null} */
  let shareWaitSurface = null;

  const onShareSurfaceClose = () => {
    shareWaitSurface = null;
    const next = deferredShare;
    deferredShare = null;
    if (next) showSharedTask(next.text, next.finishShare, next.options);
  };

  function clearDeferredShare() {
    if (deferredShare) {
      deferredShare.finishShare?.(null);
      deferredShare = null;
    }
    if (shareWaitSurface) {
      shareWaitSurface.removeEventListener('close', onShareSurfaceClose);
      shareWaitSurface = null;
    }
  }

  /**
   * @param {string} text
   * @param {FinishShare} finishShare
   * @param {{ listId?: string, images?: File[] }} [options]
   */
  function showSharedTask(text, finishShare, { listId: pickedListId, images: files = [] } = {}) {
    const activeDialog = blockingDialogs().find(surface => Boolean(surface?.open)) ?? null;
    if (activeDialog) {
      if (deferredShare && deferredShare.finishShare !== finishShare) deferredShare.finishShare?.(null);
      deferredShare = { text, finishShare, options: { listId: pickedListId, images: files } };
      if (shareWaitSurface !== activeDialog) {
        shareWaitSurface?.removeEventListener('close', onShareSurfaceClose);
        shareWaitSurface = activeDialog;
        activeDialog.addEventListener('close', onShareSurfaceClose, { once: true });
      }
      return;
    }
    if (shareWaitSurface) {
      shareWaitSurface.removeEventListener('close', onShareSurfaceClose);
      shareWaitSurface = null;
    }
    deferredShare = null;
    store.activeInlineEdit?.();
    const { state } = store;
    const listId = shareListId(state.categories, recentShareLists(), pickedListId);
    const destination = state.categories.find(category => category.lists.some(list => list.id === listId))
      ?? (store.current()?.lists.length ? store.current() : state.categories.find(category => category.lists.length));
    if (destination && destination.id !== state.selectedId) selectCategory(destination.id);
    const prefill = { ...sharedTask(text), listId, images: files, kind: lastKind(SHARE_KIND) };
    if (!openTaskScreen(null, {
      prefill,
      onClosed(added) {
        if (added) {
          rememberShareList(added.listId);
          rememberKind(SHARE_KIND, added.kind === 'note' ? 'note' : 'task');
        }
        finishShare(added);
      },
    })) finishShare(null);
  }

  function receiveNotifiedTask() {
    const id = /^#task=([A-Za-z0-9-]{1,80})$/.exec(win.location?.hash ?? '')?.[1];
    if (!id) return;
    const url = new URL(win.location.href);
    url.hash = '';
    win.history.replaceState(win.history.state, '', url);
    showNotifiedTask(id);
  }

  /** @param {import('./core.js').Untrusted[]} actions What was pressed, as the service worker stored it: every field is checked before it is used. */
  function applyReminderActions(actions) {
    const handled = [];
    for (const action of actions) {
      if (typeof action?.key !== 'string') continue;
      const found = typeof action.task === 'string' ? store.locateTask(action.task) : null;
      const reminder = found && !found.task.done ? found.task.reminder : null;
      if (!found || !reminder || reminder.date !== action.date || (reminder.time ?? '') !== (action.time ?? '')) {
        handled.push(action.key);
        continue;
      }
      if (store.activeInlineEdit?.() === false) continue;
      const where = { categoryId: found.category.id, listId: found.list.id, taskId: found.task.id };
      if (action.type === 'done') {
        dispatch({ type: isNote(found.task) ? 'task.reminder-done' : 'task.toggle', ...where, ...(Number.isSafeInteger(action.at) ? { now: action.at } : {}) });
      } else if (action.type === 'later' && isReminderDate(action.laterDate) && isReminderTime(action.laterTime)) {
        dispatch({ type: 'task.later', ...where, date: action.laterDate, time: action.laterTime });
      }
      handled.push(action.key);
    }
    return handled;
  }

  function start() {
    startReminderAlerts({
      schedule: android?.scheduleReminders,
      due: () => { refreshReminderChips(app); markOverdueReminders(); },
      pushDelivers: () => Boolean(reminderPush?.receiving),
      open: showNotifiedTask,
    });
    if (android) {
      android.onOpenTask(showNotifiedTask);
      android.onReminderActions(applyReminderActions);
    } else {
      receiveNotifiedTask();
      win.addEventListener('hashchange', receiveNotifiedTask);
      const takeNotifiedActions = () => takeReminderActions(applyReminderActions);
      takeNotifiedActions();
      doc.addEventListener('visibilitychange', () => { if (!doc.hidden) takeNotifiedActions(); });
      globalThis.navigator?.serviceWorker?.addEventListener('message', ({ data }) => {
        if (data?.type === 'noticas-open-task' && typeof data.taskId === 'string') showNotifiedTask(data.taskId);
        if (data?.type === 'noticas-reminder-actions') takeNotifiedActions();
      });
    }
    const { state } = store;
    updateReminderAlerts(state);
    updateShareTargets(state);

    android?.readyForShares(showSharedTask);
    if (!android && (account.id || account.localMode) && 'caches' in win && 'locks' in navigator) {
      const receiveShare = () => receiveWebShare(showSharedTask, () => {
        const message = 'Share unavailable. Share the text or link again to add it to Noticas.';
        toasts.show({ message, wrap: true, timed: true });
        announce(message);
      });
      win.addEventListener('hashchange', receiveShare);
      receiveShare();
    }
  }

  function dispose() {
    clearDeferredNotified();
    clearDeferredShare();
    reminderPulses.clear();
  }

  return {
    addKindKey,
    lastKind,
    rememberKind,
    updateShareTargets,
    reminderHint,
    reminderSaved,
    askForNotifications,
    markAddedReminder,
    restoreAddedReminderPulses,
    openReminderPicker,
    clearReminder,
    finishNoteReminder,
    reminderOptions,
    restoreReminder,
    showNotifiedTask,
    showSharedTask,
    markOverdueReminders,
    markOverdueMenuRows,
    start,
    dispose,
  };
}
