import {
  transition, completedTasks, groupTasks, sortedTaskGroups, parentForNewSubtasks, taskChildren, previewTaskGroupMove, taskCount, normalizeSearchQuery, searchTasks, uid, load, save, STORAGE_CONFLICT, STORAGE_KEY, createSync,
  CATEGORY_NAME_LIMIT, LIST_NAME_LIMIT, WorkspaceLimitError, importGoogleTasks,
} from './core.js';
import { copy as t, phrases as p, escapeHTML as e } from './text.js';
import {
  button, iconButton, compactDialogHTML, taskHTML, taskDraftHTML, taskFieldHTML, inlineSubtasksHTML, taskSubtaskPromptHTML, taskToggleLabel, workspaceHTML, listHTML,
  categoryPanelHTML, firstTaskHint, searchResultsHTML, recentSearchesHTML, resizeTaskInput, showTaskTitleRequired,
  storageWarningHTML, reorderHandleHTML, watchUntitledDraftUnload, workspaceLimitHTML,
} from './view.js';
import { showTaskScreen } from './task-screen.js';
import { rideKeyboard } from './keyboard-sheet.js';
import { attachBoardNavigation, attachListNavigation } from './list-navigation.js';
import { trackScrollbarHighlights } from './list-scrollbar-highlight.js';
import { attachCategoryOverflow } from './category-overflow.js';
import { createCategoryDialogPosition } from './category-dialog-position.js';
import { attachTooltips } from './tooltips.js';
import { focusQuietly, focusSubtaskInput, keyboardFocus, syncPromptValue } from './focus.js';
import { animateListReturn, attachCategoryDrag, attachListDrag, attachListReorderDrag, attachListTabDrag, attachTabDrag } from './drag.js';
import { attachTaskDrag } from './task-drag.js';
import { playSound, primeSounds, setSoundsEnabled } from './sounds.js';
import {
  animateClosedInlineDetails, animateInlineDetails, animateSavedTaskDraft, animateTaskRows,
  captureListTabs, collapseInlinePanel, inlineDetailsLayout, inlineEditCloseTiming, inlineEditTiming, listFadeDuration,
  growInSubtaskRow, listSlideTiming, reduce, slideListTabs, taskDeleteFade, taskDeleteGap, taskDeleteSlide, taskMoveTiming,
  reminderPill, holdReminderRow, glideFrom,
} from './board-motion.js';
import { workspaceChanges } from './sync-changes.js';
import { animateSyncChanges, captureSyncLayout } from './sync-motion.js';
import { account } from './account.js';
import { fieldProblem, passwordField, prepareAccountForm } from './password-field.js';
import { showRecoveryCopies, showSyncDialog } from './sync-dialog.js';
import { showRecoveryCodeSettings } from './recovery-code-settings.js';
import { checkRecoveryReminder, dismissRecoveryReminder } from './recovery-reminder.js';
import { showChangeEmail, showChangePassword } from './credential-settings.js';
import { sharedTask } from './shared-task.js';
import { receiveWebShare } from './web-share.js';
import { isAndroid } from './platform.js';
import { accountMenuHTML, backupsHTML, positionAccountPanel, settingsHTML, appearanceHTML, attachThemePicker, attachWeekStartPicker, attachListWidthPicker, updateSettingsTheme } from './settings.js';
import { aboutHTML } from './about.js';
import { count, createBackups } from './backups.js';
import { createToasts } from './toasts.js';
import { closeReminderPicker, formatReminder, reminderPickerOpen, showReminderPicker } from './reminder-picker.js';
import { icon } from './icons.js';
import { isOverdue, refreshReminderChips, reminderChipHTML } from './reminder-format.js';
import { attachStaleTabGuard } from './stale-tab-guard.js';
import { dismissNotificationPrompt, notificationPromptDue, notificationsBlocked, notificationsUnsupported, requestReminderPermission, startReminderAlerts, updateReminderAlerts } from './reminder-alerts.js';
import { createReminderPush, webPushSupported } from './reminder-push.js';

const android = isAndroid ? await import('./android-platform.js') : null;

let storage;
try { storage = window.localStorage; } catch { storage = { getItem() { throw new Error(); } }; }
const listPreferencePrefix = account.id ? `noticas.account.${account.id}.active-list.` : 'noticas.active-list.';
const searchHistoryKey = account.id ? `noticas.account.${account.id}.recent-searches` : 'noticas.recent-searches';
const searchHistoryLimit = 10;
let recentSearches = [];
let searchHistoryUnsaved = false;
const activeLists = new Map();
const canApplySync = () => !activeInlineEdit && !menu && !activeSearch() && !finishSearchClose && !searchScreen.open
  && !dialog.open && !categoryManager.open && !taskScreen?.open && !dragController?.isDragging() && !reminderPickerOpen();
// Whether the board shows the reminder to create a recovery code. It is checked once per app start.
let showingRecoveryReminder = false;
// Whether the board shows the loading status while a newly signed-in device waits for its lists.
let showingLoading = false;
const sync = account.client ? createSync({
  storage, owner: account.id, client: account.client, verifySession: account.verifySession,
  canApply: () => canApplySync() && interactionSettled(),
  applyWorkspace,
  checking: showSyncCheck,
  changed() {
    refreshStatus();
    reminderPush?.synced(sync.syncedRevision, sync.workspace);
  },
  uploaded: change => reminderPush?.uploaded(change),
}) : null;
// Every signed-in device publishes reminders for web push. Android shows its own, so only browsers receive them.
const reminderPush = sync ? createReminderPush({ client: account.client, owner: account.id, receive: !android && webPushSupported() }) : null;
const loaded = sync ? null : load(storage);
let state = sync?.workspace || loaded.state;
let storageError = sync?.error || loaded?.error || '';
// When another tab saves, this tab takes up that save in place. These track a save it couldn't read,
// a board drawn from an older copy while an edit was open, and the pending check.
let otherTabUnreadable = false;
let boardBehind = false;
let catchUpTimer = null;
const otherTabRetry = 400;
let menu = null;
let menuExit = null;
const listArrivals = new Map();
// When the person last pressed, scrolled or typed. A sync waits until they pause, so rows never move under a tap.
let lastInteraction = -Infinity;
let interactionWake = null;
const interactionPause = 450;
// The first check after opening or returning to Noticas shows a progress line when the cloud is slow to answer.
let showNextSyncCheck = true;
let syncCheckDelay = null;
let dialogReturn = null;
let dialogMotion = [];
let dialogDirty = () => false;
let settingsScrollTop = 0;
let accountActionPending = false;
let dragController;
let categoryDrag;
let boardNavigation;
let listNavigation;
let listPadding;
let categoryOverflow;
let promotedCategoryId;
let settleBoardExit;
let settleListReturn;
let settleTaskStatus;
let categoryManagerDrag;
let listReorderDrag;
let activeInlineEdit = null;
let activeTaskScreen = null;
let finishSearchClose;
let historyBackPending = false;
let overlayHistoryTimer;
const expandedCompleted = new Set();
const narrow = matchMedia('(max-width: 720px)');
// Phones turned sideways are wider than the mobile layout but still add tasks in the sheet.
const phoneLandscape = matchMedia('(pointer: coarse) and (max-height: 540px)');
// Phones add tasks from one floating button for the list on screen instead of each list's header.
const addTaskSelector = listId => narrow.matches ? '.add-task-fab' : `[data-list="${listId}"] [data-action="task.add"]`;
// Phones also show List options beside the list tabs, for the list on screen, instead of a header row in each list.
const listMenuSelector = listId => narrow.matches ? '.list-navigation>[data-action="list.menu"]'
  : `[data-list="${listId}"] [data-action="list.menu"]`;
const visibleListId = () => app.querySelector('.list-tab[aria-current]')?.dataset.id;
const hasListScrollbar = globalThis.CSS?.supports('selector(::-moz-range-thumb)');
const compactCategories = () => isAndroid || narrow.matches;
const listGapDuration = 160;
const taskOpenSelector = () => narrow.matches ? '[data-action="task.open"]' : '[data-field="title"]';
const dragFeedback = { reducedMotion: () => reduce.matches, announce, pulse: (kind, sound) => { pulse(kind); if (sound) playSound(sound); } };
primeSounds();
const app = document.querySelector('#app');
const hideTooltip = attachTooltips();
const notification = document.querySelector('#toast');
const dialog = document.querySelector('#editor');
const backups = createBackups({
  dialog, openPanel: openBackupsPanel, restore: restoreWorkspace, exportToFiles: android?.exportToFiles, announce,
  exportedKey: account.id ? `noticas.account.${account.id}.last-backup-export` : 'noticas.last-backup-export',
  canExport: () => sync?.hasWorkspace ?? !loaded.error,
  planGoogleTasks: lists => importGoogleTasks(state, lists),
  importGoogleTasks: addGoogleTasks,
});
const categoryManager = document.querySelector('#category-manager');
// Mirror dialog state on <body> so styles avoid `body:has(dialog[open])`, which makes Chrome
// restyle and lay out the whole page whenever any element is inserted.
function updateDialogClasses() {
  const trigger = dialog.open ? dialog.dataset.categoryTrigger : undefined;
  const { classList } = document.body;
  classList.toggle('category-manager-open', categoryManager.open);
  classList.toggle('category-editor-open', Boolean(trigger));
  classList.toggle('category-editor-picker', trigger === 'picker');
  classList.toggle('account-panel-open', dialog.open && dialog.classList.contains('account-panel-dialog'));
}
const dialogState = new MutationObserver(updateDialogClasses);
for (const element of [dialog, categoryManager]) {
  dialogState.observe(element, { attributes: true, attributeFilter: ['open', 'data-category-trigger', 'class'] });
}
const toasts = createToasts({
  notification, app, categoryManager, reducedMotion: () => reduce.matches, hideTooltip, placeOutgoingSurface, fallbackFocus: settingsTrigger,
});
const categoryDialogPosition = createCategoryDialogPosition(categoryManager, dialog, compactCategories);
const taskScreen = document.querySelector('#task-screen');
const searchScreen = document.querySelector('#task-search-screen');
document.querySelector('#inline-edit-help').textContent = t.inlineHelp;
document.querySelector('#task-move-help').textContent = t.taskMoveHelp;
document.querySelector('#list-move-help').textContent = t.listMoveHelp;
const current = () => state.categories.find(c => c.id === state.selectedId);
const activeSearch = () => document.querySelector('#task-search:not([inert])');
let announceTimer;
function announce(text) {
  const live = document.querySelector('#category-manager[open] [role="status"], #editor[open] .list-reorder [role="status"]')
    || document.querySelector('#announcer');
  live.textContent = '';
  clearTimeout(announceTimer);
  announceTimer = setTimeout(() => { live.textContent = text; }, 35);
}

async function refreshAndroidWorkspace() {
  if (!sync || !canApplySync()) return;
  announce(t.refreshingLists);
  await sync.refresh();
  announce(sync.status.mode === 'synced' ? t.listsRefreshed : sync.status.detail || sync.status.label);
}
// kind: 'confirm' for a finished action, 'pickup' when a held item lifts, 'step' when a drag or swipe
// crosses into another list or group, 'slot' each time dragging makes the other items move aside, 'reject' when an action is refused, and 'tick' for anything lighter.
function pulse(kind = 'tick') {
  if (android && state.haptics && document.visibilityState === 'visible') {
    try { android.androidHaptic(kind); } catch { /* Haptics are never required for an interaction. */ }
  }
}
function writeWorkspace(workspace, preferenceOnly) {
  if (sync) {
    const ok = sync.saveWorkspace(workspace, preferenceOnly && !storageError);
    return { ok, readOnly: sync.readOnly, error: sync.error };
  }
  const result = save(storage, workspace, loaded.raw);
  if (result.ok) loaded.raw = result.raw;
  loaded.readOnly = Boolean(result.readOnly);
  return result;
}
function persist(preferenceOnly = false) {
  if (!(sync?.readOnly ?? loaded?.readOnly)) storageError = writeWorkspace(state, preferenceOnly).error || '';
  refreshStatus();
  if (preferenceOnly) return;
  updateReminderAlerts(state);
  updateShareTargets(state);
}
function workspaceLimitAlert() {
  return document.querySelector('dialog[open] dialog[open] [data-workspace-limit]')
    || document.querySelector('dialog[open] [data-workspace-limit]');
}
function showWorkspaceLimit(message) {
  const alert = workspaceLimitAlert();
  if (alert) {
    alert.hidden = false;
    alert.textContent = message;
    return;
  }
  showActionError(message);
}
function showActionError(message) {
  toasts.show({ message, error: true, inCategoryManager: categoryManager.open });
  announce(message);
}
function dispatch(action, { render = true, message = '', focus = null, banner, dismissBanner, arrival, afterRender } = {}) {
  if (render && activeInlineEdit?.() === false) return false;
  // An edit finished while another tab's save was waiting builds on that save, so neither is lost.
  let caughtUp = behindOtherTab() && takeOtherTabWorkspace();
  if (behindOtherTab()) return false;
  const undone = action.type === 'undo' ? state.trash.find(entry => entry.entity.id === action.deletedId) : null;
  const undoKind = undone?.kind;
  const addingList = action.type === 'list.add';
  const deletingList = action.type === 'list.delete';
  const compact = compactCategories();
  const transferringList = action.type === 'list.move' && action.toCategoryId && !action.selectDestination;
  const layoutSelector = action.type === 'list.sort' ? `[data-list="${CSS.escape(action.listId)}"] [data-task]`
    // The tasks below a deleted one, and the Completed section, slide up into its place.
    : action.type === 'task.delete' ? `[data-list="${CSS.escape(action.listId)}"] :is([data-task],.completed-section)`
    : undoKind === 'task' ? '[data-task]'
    : deletingList && !compact ? '.list, .board-add-list'
    : transferringList || deletingList || undoKind === 'list' ? '.list'
    : action.type === 'category.delete' || undoKind === 'category' ? '.category-tab:not([hidden])' : null;
  const layoutId = el => el.dataset.task || el.dataset.list || el.dataset.category || el.dataset.action
    || (el.matches('.completed-section') ? `completed-${el.closest('[data-list]').dataset.list}` : undefined);
  const animateLayout = render && layoutSelector && !reduce.matches;
  const restoringList = undoKind === 'list' && compact;
  const animateListSlide = deletingList || (restoringList && undone.categoryId === state.selectedId);
  const restoringId = restoringList ? undone.entity.id : null;
  const fadingList = restoringList && document.querySelector(`.board-outgoing .list-deleting[data-list="${CSS.escape(restoringId)}"]`);
  // Undo can arrive before the outgoing board has finished fading.
  const fadeStart = fadingList ? Number(getComputedStyle(fadingList).opacity) : 0;
  const previousLayout = fadingList ? fadingList.parentElement : app;
  const before = animateLayout && new Map(Array.from(previousLayout.querySelectorAll(layoutSelector),
    el => [layoutId(el), el.getBoundingClientRect()]));
  const previousTabs = animateLayout && animateListSlide && compact && (fadingList
    ? document.querySelector('.list-tabs-outgoing') : app.querySelector('.list-tabs'));
  const tabsBefore = previousTabs && captureListTabs(previousTabs);
  const lists = deletingList && compact ? current()?.lists : null;
  const deletedIndex = lists?.findIndex(list => list.id === action.listId) ?? -1;
  const nextListId = deletedIndex >= 0 ? (lists[deletedIndex - 1] ?? lists[deletedIndex + 1])?.id : restoringId;
  const outgoing = animateLayout && deletingList && app.querySelector('#board');
  const deletedBounds = outgoing && before.get(action.listId);
  const boardBounds = deletedBounds && outgoing.getBoundingClientRect();
  const showExit = boardBounds && deletedBounds.right > boardBounds.left && deletedBounds.left < boardBounds.right;
  const boardScroll = showExit && outgoing.scrollLeft;
  const listScroll = showExit && captureListScroll(outgoing);
  const boardPadding = showExit && getComputedStyle(outgoing).paddingBlockEnd;
  try {
    const previous = state;
    state = transition(state, action);
    persist(action.type === 'category.select');
    // Another tab can save between its storage event and this one.
    if (behindOtherTab() && takeOtherTabWorkspace()) {
      caughtUp = true;
      state = transition(state, action);
      persist(action.type === 'category.select');
    }
    if (behindOtherTab()) { state = previous; return false; }
  }
  catch (error) {
    if (error instanceof WorkspaceLimitError) showWorkspaceLimit(error.message);
    else if (action.type === 'undo') showActionError(error.message);
    else announce(error.message);
    return false;
  }
  const limitAlert = workspaceLimitAlert();
  if (limitAlert) limitAlert.hidden = true;
  if (!render) markOverdueReminders();
  // The rest of the board still shows this tab's older copy until nothing is open.
  if (caughtUp && !render) { boardBehind = true; scheduleCatchUp(); }
  toasts.stage(banner, dismissBanner);
  if (render) {
    renderApp(banner ? null : focus, {
      addingList, switchingCategory: action.type === 'category.select', nextListId, listIds: caughtUp ? undefined : changedLists(action),
    });
  }
  else toasts.render();
  const motion = [];
  if (banner && menuExit) motion.push(menuExit.finished);
  if (!reduce.matches && banner?.inCategoryManager && categoryManager.open) {
    motion.push(...categoryManager.getAnimations().map(animation => animation.finished));
  }
  if (arrival) motion.push(arrival);
  if (animateLayout) {
    const board = animateListSlide ? app.querySelector('#board') : null;
    if (showExit) {
      // The detached board no longer has the desktop scroll controls as a sibling.
      outgoing.style.paddingBlockEnd = boardPadding;
      placeOutgoingBoard(outgoing, boardBounds, boardScroll, listScroll);
      // Keep the gap visible before moving the remaining lists.
      const list = outgoing.querySelector(`[data-list="${CSS.escape(action.listId)}"]`);
      list.classList.add('list-deleting');
      const tab = previousTabs ? listTab(action.listId, previousTabs) : null;
      if (tab) {
        placeOutgoingSurface(previousTabs, tabsBefore.bounds, 'list-tabs-outgoing');
        previousTabs.scrollLeft = tabsBefore.scrollLeft;
      }
      motion.push(animateBoardExit(outgoing, list, {
        duration: listFadeDuration, hold: listGapDuration, onFinish: slide,
        tabStrip: tab ? previousTabs : null, tabToFade: tab, coveredBoard: compact ? null : board,
      }));
    } else motion.push(...slide());

    function slide() {
      const animations = [];
      const sortingTasks = action.type === 'list.sort';
      // Keep scroll snap from using the lists' translated positions as snap points.
      board?.classList.add('list-layout-moving');
      const restored = restoringId && document.getElementById(`board-list-${restoringId}`);
      for (const [index, el] of [...app.querySelectorAll(layoutSelector)].entries()) {
        if (el === restored) continue;
        const old = before.get(layoutId(el));
        const rect = el.getBoundingClientRect();
        if (sortingTasks && (!old?.height || !rect.height)) continue;
        if (!old) animations.push(el.animate([{ opacity: .4, transform: 'translateY(6px)' }, { opacity: 1, transform: 'translateY(0)' }], { duration: 200 }));
        else if (old.top !== rect.top || old.left !== rect.left) animations.push(el.animate([
          { transform: `translate(${old.left - rect.left}px, ${old.top - rect.top}px)` },
          { transform: 'translate(0,0)' },
        ], animateListSlide
          ? listSlideTiming
          : sortingTasks
            ? { duration: Math.min(720, 520 + Math.abs(old.top - rect.top) * .35),
              delay: Math.min(72, index * 9), easing: 'cubic-bezier(.45,0,.2,1)', fill: 'backwards' }
            : action.type === 'task.delete' ? taskDeleteSlide
            : { duration: 200, easing: 'cubic-bezier(.2,.8,.2,1)' }));
      }
      const currentTabs = animateListSlide && app.querySelector('.list-tabs');
      const fadedTabId = showExit ? action.listId : null;
      const tabs = tabsBefore && currentTabs ? slideListTabs(currentTabs, tabsBefore, restoringId, fadedTabId) : null;
      const boardMoved = animations.length > 0;
      if (board) Promise.allSettled(animations.map(animation => animation.finished))
        .then(() => board.classList.remove('list-layout-moving'));
      if (tabs) animations.push(...tabs.animations);
      if (restored) {
        const delay = animateListSlide && (boardMoved || tabs?.moved)
          ? listSlideTiming.duration + listGapDuration : 0;
        restored.inert = true;
        const timing = {
          delay, duration: listFadeDuration, easing: 'ease-in', fill: 'backwards',
        };
        const fade = restored.animate({ opacity: [fadeStart, 1] }, timing);
        animations.push(fade);
        if (currentTabs) {
          const tabName = listTabName(currentTabs, restoringId);
          const tabToFade = tabsBefore?.indicator ? tabName : tabName?.closest('.list-tab');
          if (tabToFade) animations.push(tabToFade.animate({ opacity: [fadeStart, 1] }, timing));
        }
        const reveal = () => { restored.inert = false; };
        fade.finished.then(reveal, reveal);
      }
      return animations.map(animation => animation.finished);
    }
  }
  const extraMotion = afterRender?.();
  if (extraMotion) motion.push(extraMotion);
  const focused = document.activeElement;
  if (banner && motion.length) Promise.allSettled(motion).then(finishBanner);
  else {
    if (motion.length) void Promise.allSettled(motion);
    finishBanner();
  }
  return true;

  function finishBanner() {
    if (banner && !toasts.reveal(banner, focus, focused)) return;
    if (message) announce(storageError ? `${message} ${storageError}` : message);
  }
}
// The lists in the open category that an action changes, when it changes nothing else.
const listActions = new Set(['task.add', 'task.edit', 'task.toggle', 'task.reminder', 'task.delete', 'task.move', 'task.subtask.add',
  'list.sort', 'list.delete-completed']);
function changedLists(action) {
  if (action.type === 'task.move' && action.toCategoryId) {
    return action.toCategoryId === state.selectedId ? [action.toListId] : undefined;
  }
  if (!listActions.has(action.type) || (action.categoryId && action.categoryId !== state.selectedId)) return undefined;
  return action.type === 'task.move' && action.toListId ? [action.listId, action.toListId] : [action.listId];
}
function applyWorkspace(workspace) {
  const previous = state;
  const layout = !showingLoading && app.querySelector('#board') ? captureSyncLayout(app) : null;
  state = workspace;
  // Undo stays offered for anything deleted here that the synced lists still keep in the trash.
  toasts.clear(entry => Boolean(entry.deletedId) && state.trash.some(item => item.entity.id === entry.deletedId));
  renderApp();
  updateReminderAlerts(state);
  updateShareTargets(state);
  showSyncChanges(previous, layout);
}
// Another device's changes appear where they happened instead of the board redrawing at once.
function showSyncChanges(previous, layout) {
  // A device's first lists replace the loading status, so there is nothing to compare them with.
  if (!previous?.categories.length) return;
  const changes = workspaceChanges(previous, state);
  if (layout) animateSyncChanges(app, layout, changes, { onCue: cue => listPadding?.refreshScrollbarHighlights(cue) });
  if (changes.count) announce(t.syncChangesArrived);
}
// A category or list holding a task whose reminder has passed shows a red dot, in the red of that reminder, on its
// tab and its row in the category menu. The phone picker shows one while any category has one, and More while a
// category it holds does.
function markOverdueReminders() {
  if (!state) return;
  const overdue = overdueCategoryIds();
  for (const tab of app.querySelectorAll('.category-tab[data-category]')) {
    markOverdue(tab, tab.querySelector('.category-tab-content'), overdue.has(tab.dataset.category), t.hasOverdueReminders);
  }
  const now = new Date();
  const lists = new Map(current()?.lists.map(list => [list.id, list]));
  for (const tab of app.querySelectorAll('.list-tab[data-id]')) {
    const list = lists.get(tab.dataset.id);
    markOverdue(tab, tab, Boolean(list?.tasks.some(task => isOverdue(task, now))), t.hasOverdueReminders);
  }
  if (menu?.element.matches('.category-picker-menu')) markOverdueMenuRows(menu.element, overdue);
  const picker = app.querySelector('#active-category');
  if (picker) markOverdue(picker, picker.querySelector('.category-picker-label'), overdue.size > 0, t.categoriesHaveOverdueReminders);
  const more = app.querySelector('#desktop-category-picker');
  const hidden = categoryOverflow?.hiddenIds ?? new Set();
  if (more) markOverdue(more, more, [...hidden].some(id => overdue.has(id)), t.categoriesHaveOverdueReminders);
}
function overdueCategoryIds() {
  const now = new Date();
  return new Set(state.categories
    .filter(cat => cat.lists.some(list => list.tasks.some(task => isOverdue(task, now)))).map(cat => cat.id));
}
function markOverdueMenuRows(element, overdue = overdueCategoryIds()) {
  for (const row of element.querySelectorAll('[data-action="category.select"]')) {
    markOverdue(row, row, overdue.has(row.dataset.id), t.hasOverdueReminders);
  }
}
// Adds or removes the dot inside `host`, and describes it on `control` for screen readers.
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
function interactionSettled() {
  const wait = lastInteraction + interactionPause - performance.now();
  if (wait <= 0) return true;
  clearTimeout(interactionWake);
  interactionWake = setTimeout(() => sync?.wake(), wait + 20);
  return false;
}
let syncCheckRunning = false;
function showSyncCheck(active) {
  clearTimeout(syncCheckDelay);
  const line = document.querySelector('#sync-progress');
  if (!active) {
    line?.classList.remove('active');
    if (syncCheckRunning) showNextSyncCheck = false;
    syncCheckRunning = false;
    return;
  }
  syncCheckRunning = true;
  // A quick answer shows nothing, so most openings stay still. The loading status already says it's waiting.
  if (!line || !showNextSyncCheck || showingLoading) return;
  syncCheckDelay = setTimeout(() => line.classList.add('active'), 800);
}
// A device with no saved lists for this account waits for the first sync instead of showing an empty board.
// Sync keeps retrying while the cloud can't be reached; an error or a locked key shows the board and its notice.
function loadingStatus() {
  if (!sync || sync.hasWorkspace || sync.status.mode !== 'waiting') return '';
  if (!sync.status.detail) return t.loadingLists;
  return navigator.onLine ? t.loadingListsRetry : t.loadingListsOffline;
}
function refreshLoading() {
  if (!showingLoading) return;
  const status = loadingStatus();
  if (!status) {
    renderApp();
    return;
  }
  const text = app.querySelector('.board-loading');
  if (text && text.textContent !== status) text.textContent = status;
}
function refreshStatus() {
  refreshLoading();
  const conflict = (storageError || sync?.error || '') === STORAGE_CONFLICT;
  if (conflict && !otherTabUnreadable) scheduleCatchUp();
  // While this tab is catching up with another, there is nothing to show.
  const message = conflict && !otherTabUnreadable ? '' : storageError || sync?.error || '';
  const canReload = message === STORAGE_CONFLICT;
  const detail = canReload ? t.unsavedTabChanges : message;
  const canRetry = Boolean(message) && !(sync?.readOnly ?? loaded?.readOnly);
  for (const warning of document.querySelectorAll('.storage-warning')) {
    const [copy, retry, reload] = warning.children;
    const [title, text] = copy.children;
    title.hidden = !canReload;
    if (text.textContent !== detail) text.textContent = detail;
    retry.hidden = !canRetry;
    reload.hidden = !canReload;
    warning.classList.toggle('can-reload', canReload);
    warning.hidden = !message;
  }
  document.body.classList.toggle('has-storage-warning', Boolean(message && document.querySelector('#storage-warning')));
  document.body.classList.toggle('tab-stale', canReload);
  if (canReload) dragController?.cancel();
  refreshSyncStatus();
  refreshRecoveryReminder();
  refreshNotificationPrompt();
  // Tasks added or moved in place don't rerender other lists, so their hints go once the first task exists.
  if (!firstTaskHint(state)) for (const hint of document.querySelectorAll?.('.list-empty-hint') ?? []) hint.remove();
}
function refreshRecoveryReminder() {
  if (!sync) return;
  const reminder = app.querySelector('#recovery-reminder');
  if (reminder && reminder.hidden === showingRecoveryReminder) reminder.hidden = !showingRecoveryReminder;
}
function hideRecoveryReminder() {
  const focused = app.querySelector('#recovery-reminder')?.contains(document.activeElement);
  showingRecoveryReminder = false;
  refreshRecoveryReminder();
  refreshNotificationPrompt();
  if (focused) app.querySelector('#board')?.focus({ preventScroll: true });
}
// One banner at a time: the recovery code reminder goes first.
function refreshNotificationPrompt() {
  if (!sync) return;
  const prompt = app.querySelector('#notification-prompt');
  const show = !android && !showingRecoveryReminder && notificationPromptDue({ state, owner: account.id });
  if (prompt && prompt.hidden === show) prompt.hidden = !show;
}
function hideNotificationPrompt() {
  const focused = app.querySelector('#notification-prompt')?.contains(document.activeElement);
  dismissNotificationPrompt(account.id);
  refreshNotificationPrompt();
  if (focused) app.querySelector('#board')?.focus({ preventScroll: true });
}
function refreshSyncStatus() {
  if (!sync) return;
  const { mode, label, detail } = sync.status;
  const needsReview = mode === 'conflict';
  const needsAttention = (mode === 'password' || mode === 'error') && !storageError && !sync.error;
  const offline = !navigator.onLine && sync.hasPendingChanges && !storageError && !sync.error;
  const message = needsReview ? (sync.conflict?.older ? t.syncOlderCloudNotice : t.syncReviewNotice) : needsAttention ? detail || label
    : offline ? t.syncOfflineNotice : '';
  const notice = app.querySelector('#sync-notice');
  if (notice) {
    const [text, action] = notice.children;
    if (text.textContent !== message) text.textContent = message;
    text.hidden = !message;
    notice.dataset.mode = offline && !needsReview && !needsAttention ? 'offline' : mode;
    notice.hidden = !message;
    action.hidden = !needsReview && !needsAttention;
    const actionLabel = needsReview ? t.reviewChanges : t.details;
    if (action.textContent !== actionLabel) action.firstElementChild.textContent = actionLabel;
  }
  const live = document.querySelector('#sync-announcer');
  const announcement = needsReview ? `${message} Use ${t.reviewChanges} on the board.` : message;
  if (live.textContent !== announcement) live.textContent = announcement;
}
function categoryPickerTrigger() {
  return document.querySelector(compactCategories() ? '#active-category' : '#desktop-category-picker');
}
function focusCategory(id = state.selectedId) {
  const compact = compactCategories();
  const tab = !compact && document.querySelector(`#category-tab-${id}:not([hidden])`);
  (tab || categoryPickerTrigger())?.focus({ preventScroll: true });
}
function selectCategory(id, onSelected = () => focusCategory(id), { promote = false } = {}) {
  closeMenu(false);
  if (id === state.selectedId) return onSelected();
  const cat = state.categories.find(c => c.id === id);
  if (!cat) return;
  dragController?.cancel();
  toasts.clear(entry => entry.listMove);
  const previousPromotion = promotedCategoryId;
  promotedCategoryId = promote ? id : null;
  if (!dispatch({ type: 'category.select', categoryId: id }, { message: p.selected(cat.name) })) {
    promotedCategoryId = previousPromotion;
    return;
  }
  onSelected();
}
function listTab(id, scope = app) {
  return id ? scope.querySelector(`.list-tab[data-id="${CSS.escape(id)}"]`) : null;
}
function listTabName(strip, id) {
  return listTab(id, strip)?.querySelector('.list-tab-name');
}

function showList(listId, options) {
  const tab = listTab(listId);
  if (tab) listNavigation.show(tab, options);
}
function rememberList(categoryId, listId) {
  activeLists.set(categoryId, listId);
  try { storage.setItem(listPreferencePrefix + categoryId, listId); } catch { /* Keep the current tab's preference. */ }
}
function restoreActiveList(categoryId, previousList, { preserveScroll = false } = {}) {
  let remembered = activeLists.get(categoryId);
  if (!remembered) {
    try { remembered = storage.getItem(listPreferencePrefix + categoryId); } catch { /* Use the first list. */ }
  }
  const tab = listTab(previousList) || listTab(remembered) || app.querySelector('.list-tab');
  if (tab) listNavigation.show(tab, { reveal: tab.dataset.id !== previousList, remember: false, scroll: !preserveScroll });
}
function moveCategory(categoryId, index, { render = true } = {}) {
  const from = state.categories.findIndex(c => c.id === categoryId);
  if (from < 0 || from === index) return;
  const { name } = state.categories[from];
  dispatch({ type: 'category.move', categoryId, index }, { render, message: p.position(name, index, state.categories.length) });
}
function moveVisibleCategory(id, index) {
  const { visible } = categoryOverflow;
  const from = visible.findIndex(tab => tab.dataset.id === id);
  const target = visible[index];
  if (from < 0 || from === index || !target) return;
  const savedFrom = state.categories.findIndex(cat => cat.id === id);
  const savedTarget = state.categories.findIndex(cat => cat.id === target.dataset.id);
  // Move relative to the visible neighbor, which can be far away in the saved order.
  const destination = savedTarget - Number(savedFrom < savedTarget) + Number(from < index);
  if (promotedCategoryId === id) promotedCategoryId = null;
  moveCategory(id, destination, { render: false });
  categoryOverflow.reorder(state.categories);
}
function updateTaskLabels(card, task) {
  card.querySelector('[data-action="task.toggle"]').setAttribute('aria-label', taskToggleLabel(task));
  const menuButton = card.querySelector('[data-action="task.menu"]');
  menuButton.setAttribute('aria-label', p.menu(task.title));
  for (const trigger of card.querySelectorAll('[data-action="task.inline"]')) {
    trigger.setAttribute('aria-label', p.editField(trigger.dataset.field, task.title));
  }
  card.querySelector('[data-action="task.open"]')?.setAttribute('aria-label', p.openTask(task.title));
  card.setAttribute('aria-label', p.dragTask(task.title));
}
function watchInlineEdit(inputs, finish, onEnter) {
  const events = new AbortController();
  const { signal } = events;
  const fields = new Set();
  let outsidePointer = null, controlPointer = null;
  const capture = { capture: true, signal };
  const finishIfBlurred = () => { if (!fields.has(document.activeElement)) return finish(); };
  // A press on one of the edit's own controls, or on an icon inside one. Safari and Firefox on
  // macOS don't focus a clicked button, so focus alone can't tell.
  const owns = node => [...fields].some(field => field === node || field.contains?.(node));
  // Keep the fields in place until an outside click has reached its target.
  document.addEventListener('pointerdown', event => {
    if (!event.isPrimary) return;
    if (owns(event.target)) controlPointer = event.pointerId;
    else outsidePointer = event.pointerId;
  }, capture);
  const releasePointer = event => {
    if (event.pointerId === controlPointer) setTimeout(() => { controlPointer = null; }, 0);
    if (event.pointerId !== outsidePointer) return;
    setTimeout(() => {
      outsidePointer = null;
      finishIfBlurred();
    }, 0);
  };
  document.addEventListener('pointerup', releasePointer, capture);
  document.addEventListener('pointercancel', releasePointer, capture);
  document.addEventListener('click', event => {
    if (owns(event.target)) return;
    if (finishIfBlurred() === false) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, capture);
  function addInput(input, onEnter) {
    fields.add(input);
    input.addEventListener('blur', event => {
      if (outsidePointer === null && controlPointer === null && !fields.has(event.relatedTarget)) finish();
    }, { signal });
    input.addEventListener('keydown', event => {
      if (event.isComposing || (event.key !== 'Escape' && event.key !== 'Enter')) return;
      event.preventDefault();
      event.stopPropagation();
      // Escape saves like clicking away, then keeps focus on what was edited.
      if (event.key === 'Escape') finish({ escape: true });
      else if (!onEnter?.()) finish({ submit: true });
    }, { signal });
  }
  for (const input of inputs) addInput(input, onEnter);
  // A control that belongs to the edit, so moving focus to it keeps the edit open.
  const addControl = control => fields.add(control);
  return { signal, addInput, addControl, abort: () => events.abort() };
}
function watchSubtaskInputs(group, events) {
  const inputs = [];
  function addInput(animate = false) {
    group.insertAdjacentHTML('beforeend', taskSubtaskPromptHTML());
    const row = group.lastElementChild;
    const input = row.querySelector('textarea');
    const index = inputs.length;
    inputs.push(input);
    input.removeAttribute('aria-describedby');
    input.setAttribute('aria-description', t.subtaskInputHelp);
    events.addInput(input, () => {
      const next = inputs[index + 1];
      if (!next && !input.value.trim()) return false;
      focusSubtaskInput(next ?? addInput(true));
      return true;
    });
    input.addEventListener('input', () => {
      resizeTaskInput(input);
      if (input === inputs.at(-1) && input.value.trim()) addInput(true);
    }, { signal: events.signal });
    resizeTaskInput(input);
    if (animate) growInSubtaskRow(row);
    return input;
  }
  group.replaceChildren();
  addInput();
  return () => inputs.map(input => input.value.trim()).filter(Boolean).map(title => ({ title }));
}
function taskEditInput(task, field) {
  const input = document.createElement('textarea');
  input.className = 'task-inline-input';
  input.rows = 1;
  input.maxLength = field === 'title' ? 300 : 10000;
  input.required = field === 'title';
  input.value = task[field];
  input.placeholder = field === 'details' ? t.details : t.titlePlaceholder;
  input.setAttribute('aria-label', p.editField(field, task.title));
  input.setAttribute('aria-describedby', 'inline-edit-help');
  input.setAttribute('aria-keyshortcuts', 'Enter Escape');
  return input;
}

// While a card is edited, a reminder row sits under its details, like in the task sheet.
function showInlineReminderRow(card, task) {
  let row = card.querySelector(':scope>.task-reminder-prompt');
  if (!row) {
    card.insertAdjacentHTML('beforeend', `<div class="task-reminder-prompt"><div><div class="task-reminder-row">
      <button type="button" class="task-inline-reminder" data-action="task.reminder" aria-haspopup="dialog" aria-expanded="false">
        ${icon('bell')}<span></span></button>
      <button type="button" class="icon-button task-inline-reminder-clear" aria-label="Remove reminder" hidden>${icon('close')}</button></div></div></div>`);
    row = card.lastElementChild;
  }
  renderReminderButton(row.querySelector('.task-inline-reminder'), task.reminder, row.querySelector('.task-inline-reminder-clear'));
}
// A saved draft's empty reminder row folds away with its details, as when an edit closes, instead of vanishing at once.
function foldSavedReminderRow(card, task, height) {
  showInlineReminderRow(card, task);
  const prompt = card.querySelector(':scope>.task-reminder-prompt');
  prompt.inert = true;
  const open = { height: `${height}px`, opacity: 1, visibility: 'visible', gridTemplateRows: 'minmax(0,1fr)' };
  const fold = prompt.animate([open, { ...open, height: '0px', opacity: 0 }], inlineEditCloseTiming);
  const done = () => {
    // Editing the task again before the fold ends keeps the row for that edit.
    if (card.classList.contains('task-editing')) prompt.inert = false;
    else prompt.remove();
  };
  fold.finished.then(done, done);
}
// A set reminder shows a remove button right after it.
function renderReminderButton(button, reminder, clear) {
  const label = reminder ? formatReminder(reminder, { long: true }) : 'Add reminder';
  button.querySelector('span').textContent = label;
  button.classList.toggle('has-value', Boolean(reminder));
  button.classList.toggle('is-overdue', isOverdue({ reminder }));
  button.setAttribute('aria-label', reminder ? `Reminder ${label}. Change reminder` : 'Add reminder');
  if (clear) clear.hidden = !reminder;
}

// The reminder row of a card being edited saves right away, like in the task sheet, and keeps the edit open.
function watchInlineReminder(card, events, finish, { title, reminder, save }) {
  const button = card.querySelector(':scope>.task-reminder-prompt .task-inline-reminder');
  const clear = card.querySelector(':scope>.task-reminder-prompt .task-inline-reminder-clear');
  const { signal } = events;
  const saved = next => {
    renderReminderButton(button, next, clear);
    card.querySelector('.reminder-chip-row')?.remove();
    const task = findTask(card.dataset.listId, card.dataset.task);
    if (task) card.querySelector('.task-text').insertAdjacentHTML('beforeend', reminderChipHTML(task));
  };
  button.addEventListener('click', event => {
    // The board's own reminder action would end the edit first.
    event.stopPropagation();
    showReminderPicker({
      trigger: button, title: title(), reminder: reminder(), hint: reminderHint(),
      save(next) {
        if (!save(next)) return false;
        saved(next);
        reminderSaved(next);
        return true;
      },
    });
  }, { signal });
  clear.addEventListener('click', event => {
    event.stopPropagation();
    if (!save(null)) return;
    saved(null);
    button.focus({ preventScroll: true });
  }, { signal });
  for (const control of [button, clear]) {
    events.addControl(control);
    control.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      finish({ escape: true });
    }, { signal });
    // Tabbing away from the reminder row finishes the edit like leaving its fields.
    control.addEventListener('blur', () => setTimeout(() => {
      const focused = document.activeElement;
      if (!reminderPickerOpen() && !card.contains(focused) && !focused?.closest('.task-inline-subtasks')) finish();
    }, 0), { signal });
  }
}

// The rows that read as one panel with the inline subtask editor: the parent task and its
// subtasks down to the editor. A row shown apart from its group keeps its own highlight.
function inlineEditPanelRows(card, parentId, anchor) {
  const parent = card.dataset.task === parentId ? card : card.parentElement.querySelector(`:scope>[data-task="${parentId}"]`);
  const rows = [];
  for (let row = parent; row; row = row.nextElementSibling) {
    rows.push(row);
    if (row === anchor) return rows.includes(card) ? rows : [card];
    if (row !== parent && row.dataset.parentTask !== parentId) break;
  }
  return [card];
}

function editTaskField(trigger) {
  activeInlineEdit?.();
  if (activeInlineEdit) return;
  const card = trigger.closest('[data-task]');
  const listId = card.dataset.listId, taskId = card.dataset.task, categoryId = state.selectedId;
  const findList = () => state.categories.find(c => c.id === categoryId)?.lists.find(list => list.id === listId);
  const findTask = () => findList()?.tasks.find(task => task.id === taskId);
  const task = findTask(), field = trigger.dataset.field;
  if (!task) return;
  const subtaskParentId = parentForNewSubtasks(task, findList().tasks)?.id;
  closeMenu(false);
  // Where the reminder chip's bell was, for the reminder row to glide from.
  const chipBefore = !reduce.matches && card.querySelector('.reminder-chip>svg')?.getBoundingClientRect();
  showInlineReminderRow(card, task);
  holdReminderRow(card, Boolean(chipBefore));
  const titleField = card.querySelector('.task-title>.task-field');
  const prompt = card.querySelector('.task-details-prompt');
  const detailsField = prompt || card.querySelector('.task-text>p.task-field');
  const titleInput = taskEditInput(task, 'title');
  const detailsInput = prompt?.querySelector('textarea') || taskEditInput(task, 'details');
  const input = field === 'title' ? titleInput : detailsInput;
  const detailsBefore = !prompt && !reduce.matches && inlineDetailsLayout(detailsField);
  if (prompt) {
    detailsInput.value = '';
    syncPromptValue(detailsInput);
  }
  if (!reduce.matches) {
    detailsField.getAnimations().find(animation => animation.id === inlineEditCloseTiming.id)?.cancel();
  }
  let subtaskAnchor = card;
  let subtaskEditor, readSubtasks;
  if (!narrow.matches && subtaskParentId) {
    // A completed subtask can be shown apart from the rest of its group.
    if (subtaskParentId !== taskId && card.dataset.parentTask !== subtaskParentId) {
      const parentCard = card.closest('.list').querySelector(`[data-task="${subtaskParentId}"]:not([hidden])`);
      if (parentCard && !parentCard.closest('.completed-section:not([open])')) subtaskAnchor = parentCard;
    }
    while (subtaskAnchor.nextElementSibling?.dataset.parentTask === subtaskParentId) {
      subtaskAnchor = subtaskAnchor.nextElementSibling;
    }
    if (!subtaskAnchor.nextElementSibling?.matches('.task-inline-subtasks[inert]')) {
      subtaskAnchor.insertAdjacentHTML('afterend', inlineSubtasksHTML);
    }
    subtaskEditor = subtaskAnchor.nextElementSibling;
  }
  const panelRows = subtaskEditor ? inlineEditPanelRows(card, subtaskParentId, subtaskAnchor) : [];
  const clearError = () => {
    card.querySelector('.inline-edit-error')?.remove();
    titleInput.removeAttribute('aria-invalid');
    titleInput.setAttribute('aria-describedby', 'inline-edit-help');
  };
  const showError = message => {
    clearError();
    const error = document.createElement('small');
    error.className = 'inline-edit-error';
    error.id = `inline-error-${taskId}`;
    error.textContent = message;
    titleField.after(error);
    titleInput.setAttribute('aria-invalid', 'true');
    titleInput.setAttribute('aria-describedby', `inline-edit-help ${error.id}`);
    announce(message);
  };
  function finish({ cancel = false, focus = false, submit = false, escape = false } = {}) {
    if (activeInlineEdit !== finish) return;
    // Choosing a reminder moves focus into its picker; the edit stays open until it closes.
    if (reminderPickerOpen()) return;
    const latest = findTask();
    if (!latest) return;
    const value = titleInput.value.trim();
    const invalid = !cancel && !value;
    const details = detailsInput.value.trim();
    const subtasks = cancel ? [] : readSubtasks?.() ?? [];
    // Escape with the title cleared keeps the previous title, so it can always close the edit.
    if (invalid && !escape && (focus || submit || details !== latest.details || subtasks.length)) {
      showTaskTitleRequired(titleInput, announce);
      return false;
    }
    clearError();
    const title = value || latest.title;
    const newSubtasks = subtasks.map(fields => ({ ...fields, id: uid() }));
    if (!cancel && (title !== latest.title || details !== latest.details || newSubtasks.length)) {
      const message = newSubtasks.length > 1 ? t.subtasksAdded : newSubtasks.length ? t.subtaskAdded : 'Task updated.';
      if (!dispatch({ type: 'task.edit', categoryId, listId, taskId, title, details, subtasks: newSubtasks, subtaskParentId },
        { render: false, message })) return;
    }
    activeInlineEdit = null;
    events.abort();
    const animate = !reduce.matches;
    // A set reminder glides from the reminder row back to its chip.
    const pillBefore = animate && reminderPill(card)?.querySelector('svg').getBoundingClientRect();
    holdReminderRow(card, Boolean(pillBefore));
    card.classList.remove('task-editing');
    for (const row of panelRows) row.classList.remove('task-edit-panel');
    if (invalid) showError(t.inlineTitleKept);
    const updated = findTask();
    const detailsLeaving = animate && inlineDetailsLayout(prompt?.querySelector('p') ?? detailsField, detailsInput);
    if (detailsLeaving && prompt) {
      const height = prompt.getBoundingClientRect().height - parseFloat(detailsLeaving.marginBlockStart);
      detailsLeaving.height = `${Math.max(0, height)}px`;
    }
    titleField.outerHTML = taskFieldHTML(updated, 'title');
    if (!prompt || updated.details) {
      detailsField.outerHTML = taskFieldHTML(updated, 'details');
      if (detailsLeaving) animateClosedInlineDetails(card, detailsLeaving);
    } else {
      collapseInlinePanel(prompt, () => {
        detailsInput.value = '';
        syncPromptValue(detailsInput);
        resizeTaskInput(detailsInput);
      });
    }
    updateTaskLabels(card, updated);
    const childCards = newSubtasks.length ? insertSubtaskCards(findList(), newSubtasks, card.closest('.list'), subtaskEditor) : [];
    const [childCard] = childCards;
    if (subtaskEditor) {
      if (animate && childCard) animateTaskRows(childCards, true, 0, inlineEditTiming);
      collapseInlinePanel(subtaskEditor, () => subtaskEditor.remove());
    }
    refreshSortedTaskCards(listId);
    const chip = pillBefore && card.querySelector('.reminder-chip');
    if (chip) glideFrom(chip, pillBefore, chip.querySelector('svg'));
    if (submit && childCard) childCard.querySelector('[data-field="title"]')?.focus();
    else if (escape) focusQuietly(card.querySelector(`[data-field="${field}"]`) || card.querySelector('[data-field="title"]'));
    else if (focus) (card.querySelector(`[data-field="${field}"]`) || card.querySelector('[data-field="title"]'))?.focus({ preventScroll: true });
    if (cancel) announce(t.inlineCancelled);
  }
  clearError();
  activeInlineEdit = finish;
  titleField.classList.add('is-editing');
  card.classList.add('task-editing');
  for (const row of panelRows) row.classList.add('task-edit-panel');
  titleField.replaceChildren(titleInput);
  if (!prompt) {
    detailsField.classList.add('is-editing');
    detailsField.replaceChildren(detailsInput);
  }
  resizeTaskInput(titleInput);
  resizeTaskInput(detailsInput);
  const events = watchInlineEdit([titleInput, detailsInput], finish, () => {
    if (!subtaskEditor || card.dataset.parentTask !== subtaskParentId || subtaskAnchor !== card || !titleInput.value.trim()) return false;
    focusSubtaskInput(subtaskEditor.querySelector('textarea'));
    return true;
  });
  titleInput.addEventListener('input', () => { clearError(); resizeTaskInput(titleInput); }, { signal: events.signal });
  watchInlineReminder(card, events, finish, {
    title: () => titleInput.value.trim() || findTask()?.title || '',
    reminder: () => findTask()?.reminder ?? null,
    save: reminder => dispatch({ type: 'task.reminder', categoryId, listId, taskId, reminder },
      { render: false, message: reminder ? 'Reminder set.' : 'Reminder removed.' }),
  });
  const stopDetailsMotion = animateInlineDetails(detailsField, detailsInput, detailsBefore);
  detailsInput.addEventListener('input', () => {
    stopDetailsMotion();
    resizeTaskInput(detailsInput);
  }, { signal: events.signal });
  if (subtaskEditor) {
    readSubtasks = watchSubtaskInputs(subtaskEditor.querySelector('.task-subtask-inputs'), events);
    subtaskEditor.inert = false;
    if (!reduce.matches) {
      subtaskEditor.getAnimations().find(animation => animation.id === inlineEditCloseTiming.id)?.cancel();
    }
    if (subtaskAnchor !== card) {
      // Existing subtasks have their own controls between these two editor fields.
      const firstSubtaskInput = subtaskEditor.querySelector('textarea');
      for (const [from, to, backward] of [[detailsInput, firstSubtaskInput, false], [firstSubtaskInput, detailsInput, true]]) {
        from.addEventListener('keydown', event => {
          if (event.key !== 'Tab' || event.shiftKey !== backward) return;
          event.preventDefault();
          to.focus();
        }, { signal: events.signal });
      }
    }
  }
  let editScope = card;
  if (subtaskEditor) editScope = card.parentElement === subtaskAnchor.parentElement ? card.parentElement : card.closest('.list');
  watchUntitledDraftUnload(editScope, titleInput,
    () => detailsInput.value.trim() !== task.details || readSubtasks?.().length, events.signal);
  if (prompt) prompt.inert = false;
  const pill = chipBefore && reminderPill(card);
  if (pill) glideFrom(pill, chipBefore, pill.querySelector('svg'));
  input.focus({ preventScroll: true });
  input.setSelectionRange(input.value.length, input.value.length);
}
function refreshSortedTaskCards(listId) {
  const list = current()?.lists.find(item => item.id === listId);
  if (list?.sortOrder !== 'name') return;
  const element = app.querySelector(`[data-list="${listId}"]`);
  if (!element) return;
  const groups = sortedTaskGroups(list.tasks, list.sortOrder);
  for (const [selector, tasks] of [['.task-list', groups.active], ['.completed-task-list', groups.completed]]) {
    const container = element.querySelector(selector);
    for (const task of tasks) {
      const card = container.querySelector(`[data-task="${task.id}"]`);
      if (card) container.append(card);
    }
  }
}
function insertSubtaskCards(list, subtasks, listElement, editor) {
  const { active, parents } = groupTasks(list.tasks);
  const subtaskId = subtasks[0].id;
  const index = active.findIndex(task => task.id === subtaskId);
  if (index < 0) return [];
  const group = listElement.querySelector('.task-list');
  const end = index + subtasks.length;
  const next = active[end];
  const nextCard = next ? group.querySelector(`[data-task="${next.id}"]`) : null;
  const insertionPoint = editor?.parentElement === group && editor.nextElementSibling === nextCard ? editor : nextCard;
  const rows = active.slice(index, end).map(task => taskHTML(task, list.id, parents.get(task.id))).join('');
  if (insertionPoint) insertionPoint.insertAdjacentHTML('beforebegin', rows);
  else group.insertAdjacentHTML('beforeend', rows);
  return subtasks.map(({ id }) => group.querySelector(`[data-task="${id}"]`));
}
function moveList(listId, index, { render = false } = {}) {
  const lists = current()?.lists ?? [];
  const from = lists.findIndex(list => list.id === listId);
  if (from < 0) return false;
  if (from === index) return true;
  return dispatch({ type: 'list.move', listId, index }, {
    render,
    message: p.position(lists[from].name, index, lists.length),
  });
}

function updateListArrivalHighlights() {
  const destinations = new Set(listArrivals.values());
  for (const tab of app.querySelectorAll('.category-tab')) {
    tab.classList.toggle('list-drop-arrival', destinations.has(tab.dataset.category));
  }
}

function moveListToCategory(listId, toCategoryId, arrival) {
  const source = current();
  const destination = state.categories.find(cat => cat.id === toCategoryId);
  const index = source?.lists.findIndex(list => list.id === listId) ?? -1;
  if (!destination || source === destination || index < 0) return;

  const message = p.listMoved(source.lists[index].name, destination.name);
  const announcement = `${message} Undo is available.`;
  const moveToast = {
    message,
    undoAction: 'list.undo-move',
    listMove: { listId, categoryId: destination.id, toCategoryId: source.id, index },
  };
  if (!dispatch({
    type: 'list.move', listId, categoryId: source.id, toCategoryId, index: destination.lists.length,
  }, {
    message: announcement, banner: moveToast, arrival,
    afterRender: () => app.querySelector('#board').focus({ preventScroll: true }),
  })) return;
  if (!arrival) return;
  listArrivals.set(arrival, toCategoryId);
  updateListArrivalHighlights();
  arrival.then(() => {
    listArrivals.delete(arrival);
    updateListArrivalHighlights();
  });
}

function undoListMove(banner) {
  const move = banner?.listMove;
  if (!move) return;
  const source = state.categories.find(cat => cat.id === move.categoryId);
  const destination = state.categories.find(cat => cat.id === move.toCategoryId);
  const list = source?.lists.find(list => list.id === move.listId);
  const latest = toasts.findUndo(entry => entry.listMove?.listId === move.listId);
  if (latest !== banner) return showActionError(t.undoLatestListMove);
  if (!destination) return showActionError(t.undoListMoveMissingCategory);
  if (!list) return showActionError(t.undoListMoveMissingList);
  if (dispatch({ type: 'list.move', ...move, selectDestination: true }, {
    dismissBanner: banner,
    afterRender: showRestoredList,
  })) {
    pulse('confirm');
    playSound('undo');
  }

  function showRestoredList() {
    const board = app.querySelector('#board');
    const focus = categoryManager.open ? categoryManager.querySelector('[data-action="category.manage-close"]') : board;
    focus.focus({ preventScroll: true });
    const restored = board.querySelector(`[data-list="${list.id}"]`);
    if (!restored) return;
    showList(list.id);
    restored.scrollIntoView({ block: 'start', inline: 'nearest', behavior: 'instant' });
    if (categoryManager.open) return;
    const handle = restored.querySelector('[data-drag]');
    const tab = !compactCategories() && app.querySelector(`#category-tab-${source.id}:not([hidden])`);
    if (reduce.matches || !tab) return handle?.focus({ preventScroll: true });
    return new Promise(resolve => {
      settleListReturn = animateListReturn(restored, tab, () => {
        settleListReturn = null;
        if (document.activeElement === board) handle?.focus({ preventScroll: true });
        resolve();
      });
    });
  }
}

function placeChildCards(listId, { active, completed, parents }, children, preview = false) {
  const listElement = app.querySelector(`[data-list="${listId}"]`);
  const cards = new Map([...listElement.querySelectorAll('[data-task]')].map(card => [card.dataset.task, card]));
  for (const [selector, orderedTasks] of [
    ['.task-list', active],
    ['.completed-task-list', completed],
  ]) {
    const group = listElement.querySelector(selector);
    let next = null;
    for (let index = orderedTasks.length - 1; index >= 0; index--) {
      const task = orderedTasks[index];
      const child = children.get(task.id);
      if (child) {
        child.dataset.listId = listId;
        const checkbox = child.querySelector('[data-action="task.toggle"]');
        if (!preview && checkbox.checked !== task.done) {
          checkbox.checked = task.done;
          child.classList.toggle('completed', task.done);
          checkbox.setAttribute('aria-label', taskToggleLabel(task));
        }
        if (preview) {
          const parentId = parents.get(task.id);
          if (parentId) child.dataset.parentTask = parentId;
          else delete child.dataset.parentTask;
        }
        if (child.parentElement !== group || child.nextElementSibling !== next) group.insertBefore(child, next);
      }
      next = child ?? cards.get(task.id);
    }
  }
}

function taskDrop(taskId, listId, toListId, index, done, parentId) {
  if (current()?.lists.some(list => (list.id === listId || list.id === toListId) && list.sortOrder === 'name')) {
    return null;
  }
  const lists = current()?.lists ?? [];
  const destination = lists.find(list => list.id === toListId);
  const source = lists.find(list => list.id === listId);
  const task = source?.tasks.find(task => task.id === taskId);
  if (!destination || !task) return null;
  const childIds = new Set(taskChildren(source.tasks, taskId).map(child => child.id));
  const changesStatus = task.done !== done;
  const destinationGroup = (done ? completedTasks(destination.tasks) : destination.tasks.filter(peer => !peer.done))
    .filter(peer => !childIds.has(peer.id));
  if (!changesStatus && (task.parentId ?? null) === parentId && source === destination && destinationGroup.indexOf(task) === index) return null;

  // The drag index is relative to the visible group. The saved array interleaves both groups.
  const rest = destination.tasks.filter(peer => peer !== task && !childIds.has(peer.id));
  const peers = destinationGroup.filter(peer => peer !== task);
  const before = peers[index];
  const after = peers[index - 1];
  const savedIndex = before ? rest.indexOf(before) : after ? rest.indexOf(after) + 1 : rest.length;
  const action = {
    type: 'task.move', taskId, listId, toListId, index: savedIndex, done, parentId,
    completedIndex: done ? index : undefined, withSubtasks: childIds.size > 0,
  };
  return { source, destination, task, action, changesStatus, peers, childIds };
}

function previewTaskChildren(taskId, listId, toListId, index, done, children) {
  const drop = taskDrop(taskId, listId, toListId, index, done, null);
  if (!drop) return false;
  const preview = previewTaskGroupMove(drop.source, drop.destination, drop.action);
  placeChildCards(preview.id, groupTasks(preview.tasks), children, true);
  return true;
}

function moveTask(taskId, listId, toListId, index, done, parentId) {
  if (current()?.lists.some(list => (list.id === listId || list.id === toListId) && list.sortOrder === 'name')) {
    announce('Choose My order to move tasks.');
    pulse('reject');
    return false;
  }
  const drop = taskDrop(taskId, listId, toListId, index, done, parentId);
  if (!drop) return false;
  const { destination, task, action, changesStatus, peers, childIds } = drop;
  const parent = peers.find(peer => peer.id === parentId);
  const message = changesStatus ? (done ? t.taskCompleted : t.taskReopened)
    : parent ? `Child task of ${parent.title}.` : p.taskPosition(destination.name, index, peers.length + 1);
  if (!dispatch(action, {
    render: false,
    message,
  })) return false;

  for (const list of current().lists) {
    if (list.id !== listId && list.id !== toListId) continue;
    const groups = groupTasks(list.tasks);
    if (list.id === toListId && childIds.size) {
      const children = new Map([...childIds].map(id => [id, app.querySelector(`[data-task="${id}"]`)]));
      placeChildCards(list.id, groups, children);
    }
    for (const card of app.querySelectorAll(`[data-list="${list.id}"] [data-task]`)) {
      const parent = groups.parents.get(card.dataset.task);
      if (parent) card.dataset.parentTask = parent;
      else delete card.dataset.parentTask;
      card.setAttribute('aria-describedby', parent ? 'task-move-help task-child-help' : 'task-move-help');
    }
  }
  if (!changesStatus) return true;
  const card = app.querySelector(`[data-task="${taskId}"]`);
  card.classList.toggle('completed', done);
  card.querySelector('[data-action="task.toggle"]').checked = done;
  updateTaskLabels(card, { ...task, done });
  return true;
}

// Opening another category in the middle of a task drag hands the floating card to the new board.
function carryTaskToCategory(categoryId, carried) {
  carried.categoryId ??= state.selectedId;
  let resumed = false;
  selectCategory(categoryId, () => { resumed = dragController?.resumeTask(carried) ?? false; });
  return resumed;
}

function dropTaskFromCategory(carried, toListId, index, done, parentId) {
  const source = state.categories.find(cat => cat.id === carried.categoryId);
  const sourceList = source?.lists.find(list => list.id === carried.listId);
  const task = sourceList?.tasks.find(task => task.id === carried.taskId);
  const target = current();
  const destination = target?.lists.find(list => list.id === toListId);
  if (!task || !destination || source === target) return null;
  if (destination.sortOrder === 'name') {
    announce('Choose My order to move tasks.');
    pulse('reject');
    return null;
  }
  const childIds = new Set(taskChildren(sourceList.tasks, task.id).map(child => child.id));
  // The drag index is relative to the visible group. The saved array interleaves both groups.
  const peers = done ? completedTasks(destination.tasks) : destination.tasks.filter(peer => !peer.done);
  const before = peers[index];
  const after = peers[index - 1];
  const savedIndex = before ? destination.tasks.indexOf(before) : after ? destination.tasks.indexOf(after) + 1 : destination.tasks.length;
  const withSubtasks = childIds.size > 0;
  const action = {
    type: 'task.move', categoryId: source.id, listId: sourceList.id, taskId: task.id, toCategoryId: target.id, toListId,
    index: savedIndex, done, parentId: withSubtasks ? null : parentId, completedIndex: done ? index : undefined, withSubtasks,
  };
  // Screen readers still hear where the task went; there is no visible confirmation.
  if (!dispatch(action, { message: p.taskMovedToCategory(destination.name, target.name) })) return null;
  const list = app.querySelector(`#board [data-list="${CSS.escape(toListId)}"]`);
  const cards = list ? [...list.querySelectorAll('[data-task]')] : [];
  const element = cards.find(card => card.dataset.task === task.id);
  return element ? { element, children: cards.filter(card => childIds.has(card.dataset.task)) } : null;
}

function attachBoardDrags(board, tabs, listTabs, keepNavigation) {
  const options = {
    ...dragFeedback,
    canStart: () => !tabIsStale() && !dragController?.isTracking(),
    onStart: () => {
      boardNavigation?.cancel();
      listNavigation?.interrupt();
      settleListReturn?.();
      settleTaskStatus?.();
      closeMenu(false);
      listPadding?.refreshScrollbarHighlights();
    },
  };
  if (!keepNavigation) categoryDrag = attachTabDrag({ ...options, tabs, onDrop: moveVisibleCategory });
  const onFinish = () => listNavigation?.finishDrag();
  const taskDrag = attachTaskDrag({ ...options, board, onDrop: moveTask, previewChildren: previewTaskChildren,
    categoryStrip: tabs, onCategoryOpen: carryTaskToCategory, onCategoryDrop: dropTaskFromCategory,
    // Hover can stay on the same row through a drop, so its opacity may never transition.
    onSettle: () => listPadding?.refreshScrollbarHighlights(),
    onListPreview: (id, distance) => listNavigation?.previewTask(id, distance), onFinish,
    isListCleared, onListCleared: celebrateClearedList, getChildIds(listId, taskId) {
      const list = current()?.lists.find(list => list.id === listId);
      return list ? taskChildren(list.tasks, taskId).map(child => child.id) : [];
    } });
  const drags = [
    attachListDrag({ ...options, board, onDrop: moveList, categoryStrip: tabs, onCategoryDrop: moveListToCategory,
      onPreview: (id, index) => listNavigation?.previewOrder(id, index), onFinish }),
    taskDrag,
    categoryDrag,
  ];
  if (listTabs) drags.push(attachListTabDrag({
    ...options, strip: listTabs,
    onDrop(id, index) {
      const list = document.getElementById(`board-list-${id}`);
      const lists = [...board.querySelectorAll(':scope > .list')];
      if (lists.indexOf(list) === index) return true;
      if (!moveList(id, index)) return false;
      const activeId = listTabs.querySelector('[aria-current]')?.dataset.id;
      const body = list.querySelector('.list-body');
      const scrollTop = body.scrollTop;
      const remaining = lists.filter(peer => peer !== list);
      board.insertBefore(list, remaining[index] ?? board.lastElementChild);
      body.scrollTop = scrollTop;
      if (activeId) showList(activeId, { reveal: false });
      return true;
    },
  }));
  return {
    cancel() { for (const drag of drags) drag.cancel(); },
    resumeTask: carried => taskDrag.resume(carried),
    isDragging: () => drags.some(drag => drag.isDragging()),
    isTracking: () => drags.some(drag => drag.isTracking()),
  };
}

// Reading layout after a style change makes the browser lay out the whole board again, so
// updates for many lists measure them all first and then apply the styles.
function measureListScroll(body) {
  const { parentElement: list, scrollTop } = body;
  const control = hasListScrollbar ? body.querySelector('.list-scrollbar') : null;
  const limit = !list.hasAttribute('data-overflowing') ? null
    : control ? Number(control.max) : body.scrollHeight - body.clientHeight;
  return { list, control, scrollTop, limit };
}

function applyListScroll({ list, control, scrollTop, limit }) {
  const fadeDistance = 16;
  list.style.setProperty('--list-divider-opacity', Math.max(0, Math.min(1, scrollTop / fadeDistance)));
  if (control) control.value = Math.round(scrollTop);
  if (limit !== null) list.style.setProperty('--list-scroll-remaining', `${Math.max(0, limit - scrollTop)}px`);
}

function updateListScroll(body) {
  applyListScroll(measureListScroll(body));
}

function updateListScrolls(bodies) {
  for (const measurement of bodies.map(measureListScroll)) applyListScroll(measurement);
}

function restoreListScroll(board, offsets) {
  const bodies = [...board.querySelectorAll('.list-body')];
  for (const body of bodies) body.scrollTop = offsets.get(body.parentElement.dataset.list) || 0;
  updateListScrolls(bodies);
}

// A partial render keeps the board, so it passes the previous result to reuse its highlight
// tracker, which listens on the board itself.
function observeListPadding(board, onResize, previous) {
  const warning = document.querySelector('#storage-warning');
  if (!warning) return;
  const contents = [...board.querySelectorAll('.list-content')];
  const refreshScrollbarHighlights = previous?.board === board ? previous.refreshScrollbarHighlights
    : trackScrollbarHighlights(board);
  const events = new AbortController();
  const { signal } = events;
  const scrollbars = hasListScrollbar ? contents.map(content => {
    const body = content.parentElement;
    const control = body.querySelector('.list-scrollbar');
    control.addEventListener('input', () => { body.scrollTop = control.valueAsNumber; }, { signal });
    control.addEventListener('keydown', event => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const page = Math.max(1, body.clientHeight - 40);
      const distance = { ArrowUp: -40, ArrowDown: 40, PageUp: -page, PageDown: page }[event.key];
      if (distance === undefined) return;
      event.preventDefault();
      body.scrollTop += distance;
    }, { signal });
    return { body, content, control };
  }) : [];
  function updatePadding() {
    const warningBounds = warning.getBoundingClientRect();
    const mobile = narrow.matches;
    const floatingWarning = warningBounds.height > 0;
    document.body.style.setProperty('--storage-warning-height', `${floatingWarning ? warningBounds.height : 0}px`);
    const clearAt = floatingWarning ? warningBounds.top - 8 : Infinity;
    const boardBottom = board.getBoundingClientRect().bottom - parseFloat(getComputedStyle(board).paddingBottom);
    const extra = Math.max(0, Math.ceil(boardBottom - clearAt));
    const listMeasurements = contents.map(content => {
      const body = content.parentElement;
      const clearance = extra && body.getBoundingClientRect().top + content.offsetHeight > clearAt
        ? `${extra}px` : '';
      const style = mobile && !hasListScrollbar && getComputedStyle(body);
      // Measure the content in layout so a sliding task doesn't trigger extra bottom space.
      const overflowing = style && Math.round(content.offsetHeight + parseFloat(style.paddingBottom)) - body.clientHeight
        > (parseFloat(style.getPropertyValue('--list-end-gap')) || 0);
      const menuGutter = `${body.offsetWidth - content.offsetWidth}px`;
      return { body, clearance, overflowing, menuGutter };
    });
    for (const { body, clearance, overflowing, menuGutter } of listMeasurements) {
      const { style } = body;
      if (!hasListScrollbar) body.parentElement.toggleAttribute('data-overflowing', overflowing);
      if (style.getPropertyValue('--list-menu-gutter') !== menuGutter) {
        style.setProperty('--list-menu-gutter', menuGutter);
      }
      if (style.getPropertyValue('--list-bottom-clearance') !== clearance) {
        style.setProperty('--list-bottom-clearance', clearance);
      }
    }
    const scrollbarMeasurements = scrollbars.map(({ body, content, control }) => {
      const { clientHeight, scrollTop } = body;
      const contentHeight = content.offsetHeight;
      const style = getComputedStyle(body);
      const scrollHeight = Math.round(contentHeight + parseFloat(style.paddingBottom));
      const endGap = parseFloat(style.getPropertyValue('--list-end-gap')) || 0;
      return { body, control, clientHeight, scrollTop, contentHeight, scrollHeight, endGap };
    });
    for (const { body, control, clientHeight, scrollTop, contentHeight, scrollHeight, endGap } of scrollbarMeasurements) {
      const limit = scrollHeight - clientHeight;
      body.parentElement.toggleAttribute('data-overflowing', mobile && limit > endGap);
      control.hidden = !clientHeight || limit <= 0;
      if (control.hidden) continue;
      control.max = limit;
      control.value = Math.round(scrollTop);
      // Keep the scrollbar inside the content's scrollable extent.
      const trackHeight = Math.min(clientHeight, contentHeight);
      control.style.setProperty('--list-scrollbar-height', `${trackHeight}px`);
      control.style.setProperty('--list-thumb-height', `${trackHeight * clientHeight / scrollHeight}px`);
    }
    updateListScrolls(listMeasurements.map(({ body }) => body).filter(body => body.parentElement.hasAttribute('data-overflowing')));
    refreshScrollbarHighlights();
    onResize?.();
  }
  const observer = new ResizeObserver(updatePadding);
  for (const element of [board, ...contents, ...board.querySelectorAll('.list-head,.list-body')]) {
    observer.observe(element);
  }
  observer.observe(warning);
  updatePadding();
  return {
    board, refreshScrollbarHighlights,
    dispose() {
      observer.disconnect();
      events.abort();
    },
  };
}

function captureListScroll(board) {
  return new Map(Array.from(board?.querySelectorAll('.list-body') ?? [],
    body => [body.parentElement.dataset.list, body.scrollTop]));
}

function placeOutgoingSurface(outgoing, { left, top, width, height }, className, anchor = app) {
  outgoing.setAttribute('aria-hidden', 'true');
  outgoing.inert = true;
  outgoing.classList.add(className);
  Object.assign(outgoing.style, {
    left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`,
  });
  anchor.after(outgoing);
}

function placeOutgoingBoard(outgoing, bounds, scrollLeft, listScroll) {
  outgoing.removeAttribute('id');
  outgoing.querySelectorAll('[id]').forEach(element => element.removeAttribute('id'));
  placeOutgoingSurface(outgoing, bounds, 'board-outgoing');
  outgoing.scrollLeft = scrollLeft;
  restoreListScroll(outgoing, listScroll);
}

function animateBoardExit(outgoing, target, { duration, hold = 0, onFinish, tabStrip, tabToFade, coveredBoard }) {
  const keyframes = { opacity: [1, 0] };
  const timing = {
    duration, endDelay: hold, easing: 'ease-out', fill: 'forwards',
  };
  // The list shrinks a little as it fades, falling away in step with the listDelete sound.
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

function labelCategoryPanel() {
  const panel = document.querySelector('#category-panel');
  if (!panel || !state.selectedId) return;
  const compact = compactCategories();
  panel.setAttribute('role', compact ? 'group' : 'tabpanel');
  panel.setAttribute('aria-labelledby', compact ? 'active-category' : `category-tab-${state.selectedId}`);
}

function updateSelectedCategory(previous, cat) {
  const next = document.getElementById(`category-tab-${cat.id}`);
  const indicator = previous.querySelector('.category-tab-indicator');
  previous.setAttribute('aria-selected', 'false');
  previous.tabIndex = -1;
  next.setAttribute('aria-selected', 'true');
  next.tabIndex = 0;
  next.querySelector('.category-tab-content').append(indicator);
  document.querySelector('#active-category .category-name').textContent = cat.name;
  categoryOverflow.fit();
}

// The board elements and current data for the given lists, or null if any is not on the board.
function renderableLists(listIds) {
  const board = document.querySelector('#board');
  const cat = current();
  if (!board || !cat) return null;
  const found = [...new Set(listIds)].map(id => [
    board.querySelector(`:scope > [data-list="${CSS.escape(id)}"]`), cat.lists.find(list => list.id === id),
  ]);
  return found.every(([element, list]) => element && list) ? found : null;
}

// `listIds` names the lists a change touched. When they are all on the open board, only those
// lists are replaced: the browser then lays out just them instead of every card, and the
// navigation, drag and highlight handlers attached to the board stay in place.
// The new category's lists come in from the side of the tab that was chosen, so the switch reads as a move along the
// tabs. Phones only fade them: there a sideways move means going to the next list. The lists are usable at once, and
// the next switch replaces them, animation and all. Moving the board as a whole leaves its scroll snap points alone.
function animateCategorySwitch(previousId, nextId, board, listTabs) {
  if (reduce.matches || !board || !previousId || previousId === nextId) return;
  const ids = state.categories.map(category => category.id);
  const direction = Math.sign(ids.indexOf(nextId) - ids.indexOf(previousId)) || 1;
  const slide = !isAndroid && !narrow.matches;
  const timing = { duration: 180, easing: 'cubic-bezier(.2,.8,.2,1)' };
  board.animate(slide
    ? { opacity: [.4, 1], translate: [`${direction * 14}px 0`, '0 0'] }
    : { opacity: [.4, 1] }, timing);
  listTabs?.animate({ opacity: [.4, 1] }, timing);
}

function renderApp(focus = null, { addingList = false, switchingCategory = false, nextListId, listIds } = {}) {
  if (finishSearchClose || searchScreen.open || switchingCategory) closeTaskSearch(false, { animate: false });
  hideTooltip();
  const addingFrom = addingList ? document.querySelector('#board')?.scrollLeft : null;
  settleBoardExit?.();
  settleListReturn?.();
  // Look up the lists only after any outgoing board copy from an animation has been removed.
  const partialLists = listIds && !addingList && !switchingCategory ? renderableLists(listIds) : null;
  if (!partialLists) {
    boardNavigation?.dispose();
    listNavigation?.dispose();
  }
  listPadding?.dispose();
  dragController?.cancel();
  for (const section of app.querySelectorAll('.completed-section')) {
    const id = section.closest('[data-list]').dataset.list;
    if (section.open && section.querySelector('[data-task]')) expandedCompleted.add(id);
    else expandedCompleted.delete(id);
  }
  const outgoing = document.querySelector('#board');
  const boardScroll = addingFrom ?? outgoing?.scrollLeft ?? 0;
  const listScroll = captureListScroll(outgoing);
  const previousCategoryTab = document.querySelector('.category-tab[aria-selected="true"]');
  const previousCategory = previousCategoryTab?.dataset.id;
  const previousListTabs = document.querySelector('.list-tabs');
  const listTabsScroll = previousListTabs?.scrollLeft || 0;
  const previousList = previousListTabs?.querySelector('[aria-current]')?.dataset.id;
  closeMenu(false);
  const cat = current();
  settleTaskStatus?.();
  const keepNavigation = switchingCategory && Boolean(previousCategoryTab);
  if (partialLists) {
    for (const [element, list] of partialLists) element.outerHTML = listHTML(list, expandedCompleted.has(list.id), firstTaskHint(state));
  } else if (keepNavigation) {
    document.querySelector('#category-panel').outerHTML = categoryPanelHTML(cat, expandedCompleted, '', firstTaskHint(state));
    updateSelectedCategory(previousCategoryTab, cat);
  } else {
    categoryOverflow?.disconnect();
    const loading = loadingStatus();
    // Focus stays on the board when the lists replace the loading status.
    const keepFocus = showingLoading && !loading
      && (document.activeElement === document.body || app.contains(document.activeElement));
    app.innerHTML = workspaceHTML(state, cat, expandedCompleted, loading);
    showingLoading = Boolean(loading);
    if (keepFocus) app.querySelector('#main').focus({ preventScroll: true });
  }
  if (listArrivals.size) updateListArrivalHighlights();
  labelCategoryPanel();
  toasts.render();
  const board = document.querySelector('#board');
  const tabs = document.querySelector('.category-tabs');
  const picker = document.querySelector('#desktop-category-picker');
  if (!keepNavigation && !partialLists) categoryOverflow = picker && attachCategoryOverflow(tabs, picker, {
    promotedId: () => promotedCategoryId,
    // Keep the open menu stable while the search field retracts beside it.
    canFit: () => !dragController?.isDragging() && menu?.trigger !== picker,
    onChange: () => {
      markOverdueReminders();
      if (menu?.trigger.hidden) {
        closeMenu(false, { animate: false });
        picker.focus({ preventScroll: true });
      }
    },
  });
  const boardControls = document.querySelector('.board-navigation');
  if (!partialLists) {
    boardNavigation = !isAndroid && boardControls
      ? attachBoardNavigation(board, boardControls, () => reduce.matches, canUseBoardArrowKeys) : null;
  }
  listPadding = observeListPadding(board, boardNavigation?.sync, listPadding);
  if (!switchingCategory) {
    // Keep the starting position even if the previous add was still scrolling between lists.
    if (addingList && previousList && (isAndroid || narrow.matches) && !reduce.matches) board.classList.add('list-switching');
    board.scrollLeft = boardScroll;
    restoreListScroll(board, listScroll);
  }
  const listTabs = document.querySelector('.list-tabs');
  if (!partialLists) {
    listNavigation = listTabs ? attachListNavigation(board, listTabs, () => reduce.matches, openListReorder,
      id => rememberList(cat.id, id), () => pulse('step')) : null;
    dragController = attachBoardDrags(board, tabs, listTabs, keepNavigation);
  }
  if (listTabs) {
    const sameCategory = cat.id === previousCategory;
    if (sameCategory) listTabs.scrollLeft = listTabsScroll;
    const nextTab = listTab(nextListId);
    if (nextTab) listNavigation.show(nextTab);
    else restoreActiveList(cat.id, sameCategory ? previousList : null, { preserveScroll: addingList });
  }
  if (keepNavigation) animateCategorySwitch(previousCategory, cat.id, board, listTabs);
  markOverdueReminders();
  refreshStatus();
  if (focus) requestAnimationFrame(() => document.querySelector(focus)?.focus());
}
// The open menu's task keeps its highlight; a class avoids a :has() check on every card.
function taskMenuCard(trigger) {
  return trigger.matches('.task-title>[data-action="task.menu"]') ? trigger.closest('.task') : null;
}
function closeMenu(restoreFocus = true, { animate = true } = {}) {
  if (!animate) menuExit?.cancel();
  if (!menu) return;
  const { element, backdrop, trigger, collapsedTransform } = menu;
  menu = null;
  backdrop.remove();
  trigger.setAttribute('aria-expanded', 'false');
  taskMenuCard(trigger)?.classList.remove('task-menu-open');
  element.inert = true;
  if (trigger.id === 'desktop-category-picker') categoryOverflow?.fit();
  if (restoreFocus && trigger.isConnected) trigger.focus({ preventScroll: true });
  if (animate && !reduce.matches && element.isConnected) {
    // Start from the current pose if the menu is dismissed during its entrance.
    const style = getComputedStyle(element);
    const start = { opacity: style.opacity, transform: style.transform };
    element.getAnimations().forEach(animation => animation.cancel());
    const exit = element.animate([start, { opacity: 0, transform: collapsedTransform }], {
      duration: 105, easing: 'ease-in', fill: 'both',
    });
    menuExit = exit;
    const remove = () => {
      element.remove();
      if (menuExit === exit) menuExit = null;
    };
    exit.finished.then(remove, remove);
  } else element.remove();
  releaseOverlayHistory();
}
function showMenu(kind, id, trigger, point) {
  const fromTab = trigger.matches('.category-tab');
  const choosingCategory = kind === 'category-picker';
  if (!fromTab && menu?.trigger === trigger && menu.kind === kind) return closeMenu();
  closeMenu(false, { animate: false });
  const el = document.createElement('div'); el.className = 'popover-menu'; el.setAttribute('role', 'menu');
  const label = choosingCategory ? (id ? t.moveToCategory : trigger.getAttribute('aria-label') || t.categories)
    : fromTab ? p.menu(trigger.querySelector('.category-name').textContent)
    : kind === 'task' ? trigger.getAttribute('aria-label') : 'List options';
  el.setAttribute('aria-label', label);
  const divider = '<div class="menu-divider" role="separator"></div>';
  if (choosingCategory) {
    el.classList.add('category-picker-menu');
    if (trigger.id === 'desktop-category-picker') el.classList.add('category-overflow-menu');
    const showSelection = !id && compactCategories();
    const destinations = state.categories.filter(cat => showSelection || (cat.id !== state.selectedId
      && (id || categoryOverflow?.hiddenIds.has(cat.id))));
    el.innerHTML = destinations.map(cat => {
      const selected = showSelection && cat.id === state.selectedId;
      const role = showSelection ? `role="menuitemradio" aria-checked="${selected}"` : 'role="menuitem"';
      return button(id ? 'list.move-to-category' : 'category.select', cat.name, null, '',
        `${role} data-id="${cat.id}"${id ? ` data-list-id="${id}"` : ''}`);
    }).join('');
    if (!id) {
      const dialogAttrs = 'role="menuitem" aria-haspopup="dialog"';
      el.innerHTML += (destinations.length ? divider : '')
        + (showSelection || trigger.id === 'desktop-category-picker' ? button('category.add', t.newCategory, 'plus', '', dialogAttrs) : '')
        + button('category.manage', t.manageCategories, 'edit', '', dialogAttrs);
      markOverdueMenuRows(el);
    }
  } else if (kind === 'task') {
    el.innerHTML = button('task.delete', t.deleteTask, null, 'danger-text', 'role="menuitem"');
  } else if (id) {
    const attrs = `role="menuitem" data-id="${id}"`;
    const list = kind === 'list' ? current()?.lists.find(list => list.id === id) : null;
    if (list) el.classList.add('list-sort-menu');
    const sortOptions = list ? `<div class="menu-divider" role="separator"></div>
      <div class="menu-section-label" role="presentation">Sort by</div>
      <div role="group" aria-label="Sort by">${[['manual', 'My order'], ['name', 'By name']].map(([order, label]) => {
        const selected = (list.sortOrder || 'manual') === order;
        return button('list.set-sort', label, 'check', '',
          `role="menuitemradio" aria-checked="${selected}" data-id="${id}" data-sort-order="${order}"`);
      }).join('')}</div>` : '';
    // Actions on the list come first, then sorting as a section of its own, then the deletes.
    el.innerHTML = button(`${kind}.rename`, kind === 'list' ? 'Rename list' : 'Rename', null, '', attrs)
      + (list && compactCategories() && current().lists.length > 1
        ? button('list.reorder', t.reorderLists, null, '', `${attrs} aria-haspopup="dialog"`) : '')
      + (kind === 'list' && state.categories.length > 1 && (compactCategories() || categoryOverflow?.hiddenIds.size)
        ? button('list.move-picker', t.moveToCategory, null, '', attrs) : '')
      + sortOptions
      + divider
      + (list ? button('list.delete-completed', t.deleteCompleted, null, 'danger-text',
        `${attrs} aria-haspopup="dialog"${list.tasks.some(task => task.done) ? '' : ' disabled'}`) : '')
      + button(`${kind}.delete`, `Delete ${kind}`, null, 'danger-text', attrs);
  }
  const backdrop = document.createElement('div');
  backdrop.className = 'popover-backdrop';
  backdrop.setAttribute('aria-hidden', 'true');
  backdrop.addEventListener('pointerdown', event => event.preventDefault());
  backdrop.addEventListener('contextmenu', event => event.preventDefault());
  backdrop.addEventListener('click', event => {
    event.stopPropagation();
    closeMenu();
  });
  (trigger.closest('dialog') || document.body).append(backdrop, el);
  const rect = trigger.getBoundingClientRect();
  const margin = 8, gap = 6;
  const bottomInset = parseFloat(document.documentElement.style.getPropertyValue('--android-bottom-inset')) || 0;
  const viewportBottom = innerHeight - bottomInset;
  const spaceBelow = viewportBottom - rect.bottom - gap - margin;
  const spaceAbove = rect.top - gap - margin;
  const openAbove = !point && el.offsetHeight > spaceBelow && spaceAbove > spaceBelow;
  el.style.maxHeight = `${point ? viewportBottom - 2 * margin : Math.max(0, openAbove ? spaceAbove : spaceBelow)}px`;
  const width = el.offsetWidth, height = el.offsetHeight;
  const anchorLeft = fromTab || (choosingCategory && !id) ? rect.left : rect.right - width;
  const anchorTop = openAbove ? rect.top - height - gap : rect.bottom + gap;
  const left = Math.max(margin, Math.min(innerWidth - width - margin, point?.x ?? anchorLeft));
  const top = Math.max(margin, Math.min(viewportBottom - height - margin, point?.y ?? anchorTop));
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
  const originX = Math.max(0, Math.min(width, (point?.x ?? rect.left + rect.width / 2) - left));
  const originY = point ? Math.max(0, Math.min(height, point.y - top)) : openAbove ? height : 0;
  el.style.transformOrigin = `${originX}px ${originY}px`;
  const collapsedTransform = `translateY(${originY > height / 2 ? 4 : -4}px) scale(.97)`;
  menu = { element: el, backdrop, trigger, kind, collapsedTransform };
  if (!reduce.matches) {
    el.animate([{ opacity: 0, transform: collapsedTransform }, { opacity: 1, transform: 'none' }], {
      duration: 165, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'backwards',
    });
  }
  trigger.setAttribute('aria-expanded', 'true');
  taskMenuCard(trigger)?.classList.add('task-menu-open');
  el.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
  trackOverlayHistory();
}
function renderCategoryManager(focusId, action) {
  hideTooltip(categoryManager);
  categoryManagerDrag?.cancel();
  const content = categoryManager.querySelector('.category-manager-categories');
  const rows = state.categories.map(({ id, name }) => {
    const attrs = `data-id="${id}"`;
    return `<li data-managed-category="${id}">
      ${iconButton('category.delete', `Delete ${name}`, 'trash', attrs, t.delete)}
      <span class="managed-category-name">${e(name)}</span>
      <div class="managed-category-actions">
        ${iconButton('category.rename', `Rename ${name}`, 'edit', attrs, 'Rename')}
        ${reorderHandleHTML(name, 'category-drag-handle', 'category-manager-drag-help', state.categories.length === 1)}
      </div></li>`;
  });
  content.innerHTML = rows.length ? `<ol class="managed-categories" role="list">${rows.join('')}</ol>`
    : `<p class="dialog-description">${t.noCategoriesToEdit}</p>`;
  const list = content.querySelector('.managed-categories');
  categoryManagerDrag = list ? attachCategoryDrag({
    ...dragFeedback, list, dialog: categoryManager, onDrop: moveCategory,
  }) : null;
  if (action) {
    const row = list?.querySelector(`[data-managed-category="${focusId}"]`);
    const control = row?.querySelector(`[data-action="${action}"]`)
      || categoryManager.querySelector('[data-action="category.manage-close"]');
    control.focus();
  }
}
function manageCategories() {
  closeMenu();
  categoryManager.innerHTML = compactDialogHTML(t.manageCategories, `
    ${storageWarningHTML('category-manager-warning')}
    <div class="category-manager-categories"></div>
    <p class="sr-only" id="category-manager-drag-help">${t.categoryMoveHelp}</p>
    <div class="sr-only" role="status" aria-live="polite" aria-atomic="true"></div>`,
  button('category.manage-close', t.done, null, 'primary-button'), { wide: true, titleId: 'category-manager-title' });
  renderCategoryManager();
  refreshStatus();
  categoryDialogPosition.prepare();
  categoryManager.showModal();
  toasts.render();
  categoryManager.querySelector('#category-manager-title').focus();
  trackOverlayHistory();
}
function openListReorder(trigger) {
  const lists = current()?.lists;
  if (!lists || lists.length < 2 || dialog.open || categoryManager.open || taskScreen.open || dragController?.isDragging()) return false;
  const triggerId = trigger.dataset.id;
  const returnToTab = trigger.matches('.list-tab');
  const returnTo = () => returnToTab ? listTab(triggerId)
    : document.querySelector(listMenuSelector(triggerId));
  activeInlineEdit?.();
  closeMenu(false);
  listNavigation.interrupt();
  const rows = lists.map(({ id, name }) => `<li class="list-reorder-row" data-managed-list="${id}">
    <span>${e(name)}</span>
    ${reorderHandleHTML(name, 'list-reorder-handle', 'list-reorder-help')}
  </li>`).join('');
  openDialog(`<div class="list-reorder">
    <header><h2 id="dialog-title" tabindex="-1" autofocus>${t.reorderLists}</h2>${iconButton('dialog.close', t.close, 'close', '', null)}</header>
    ${storageWarningHTML('list-reorder-warning')}
    <ol class="list-reorder-rows" role="list">${rows}</ol>
    <p class="sr-only" id="list-reorder-help">${t.reorderListsHelp}</p>
    <div class="sr-only" role="status" aria-live="polite" aria-atomic="true"></div>
  </div>`, returnTo());
  listReorderDrag = attachListReorderDrag({
    ...dragFeedback, dialog, list: dialog.querySelector('.list-reorder-rows'),
    onDrop(id, index) {
      const activeId = app.querySelector('.list-tab[aria-current]')?.dataset.id;
      moveList(id, index, { render: true });
      if (activeId) showList(activeId);
      dialogReturn = returnTo();
    },
  });
  refreshStatus();
  pulse('pickup');
  return true;
}
function cancelDialogMotion() {
  for (const animation of dialogMotion) animation.cancel();
  dialogMotion = [];
  dialog.querySelector(':scope > .account-panel-outgoing')?.remove();
}
function snapshotAccountPanel(from) {
  const content = dialog.firstElementChild;
  const bounds = content.getBoundingClientRect();
  const body = content.querySelector('.compact-dialog-body');
  const layer = document.createElement('div');
  layer.className = 'compact-dialog account-panel-outgoing';
  layer.inert = true;
  layer.setAttribute('aria-hidden', 'true');
  layer.append(...content.cloneNode(true).childNodes);
  // Keep styling attributes on the copy and reserve control identifiers for the live panel.
  for (const node of layer.querySelectorAll('*')) {
    for (const name of node.getAttributeNames()) {
      if (['id', 'name', 'role', 'for'].includes(name)
          || (name.startsWith('data-') && name !== 'data-dialog-control')) {
        node.removeAttribute(name);
      }
    }
  }
  Object.assign(layer.style, {
    left: `${bounds.left - from.left - dialog.clientLeft}px`,
    top: `${bounds.top - from.top - dialog.clientTop}px`,
    width: `${bounds.width}px`, height: `${bounds.height}px`,
  });
  return { layer, opacity: Number(getComputedStyle(content).opacity), scrollTop: body.scrollTop, scrollLeft: body.scrollLeft };
}
function animateAccountPanelNavigation(from, direction, outgoing) {
  const to = dialog.getBoundingClientRect();
  const content = dialog.firstElementChild;
  const width = `${content.getBoundingClientRect().width}px`;
  const slide = direction === 'back' ? -24 : 24;
  const timing = { duration: 200, easing: 'cubic-bezier(.2,.75,.25,1)' };
  // Resize the panel while the new content keeps its final line wrapping and text size.
  dialogMotion = [content.animate({
    width: [width, width], opacity: [outgoing ? 1 - outgoing.opacity : .55, 1], translate: [`${slide}px 0`, 'none'],
  }, timing)];
  if (outgoing) {
    const { layer, opacity, scrollTop, scrollLeft } = outgoing;
    dialog.append(layer);
    layer.querySelector('.compact-dialog-body').scrollTo({ top: scrollTop, left: scrollLeft, behavior: 'instant' });
    const fade = layer.animate({ opacity: [opacity, 0], translate: ['none', `${-slide}px 0`] }, { ...timing, fill: 'forwards' });
    fade.onfinish = () => layer.remove();
    dialogMotion.push(fade);
  }
  if (from.width === to.width && from.height === to.height && from.right === to.right && from.top === to.top) return;
  dialogMotion.push(dialog.animate({
    width: [`${from.width}px`, `${to.width}px`],
    height: [`${from.height}px`, `${to.height}px`],
    translate: [`${from.right - to.right}px ${from.top - to.top}px`, 'none'],
  }, timing));
}
function openDialog(content, returnTo, direction, { accountPanel = false } = {}) {
  closeTaskSearch(true, { animate: false });
  dialogReturn = menu?.trigger || returnTo || document.activeElement;
  closeMenu(false);
  if (categoryManager.open && categoryManager.contains(dialogReturn)) categoryManager.close();
  dialog.classList.remove('dialog-closing');
  const navigating = Boolean(accountPanel && direction && dialog.open);
  // Start from the visible bounds if the user reverses direction mid-transition.
  const from = navigating && !reduce.matches ? dialog.getBoundingClientRect() : null;
  const outgoing = from && dialog.classList.contains('account-panel-dialog') ? snapshotAccountPanel(from) : null;
  cancelDialogMotion();
  dialog.classList.toggle('dialog-navigating', navigating);
  dialog.classList.toggle('account-panel-dialog', accountPanel);
  if (accountPanel) {
    positionAccountPanel(dialog, returnTo);
  }
  if (typeof content === 'string') dialog.innerHTML = content;
  else dialog.replaceChildren(content);
  dialogDirty = () => false;
  dialog.showModal();
  if (from) animateAccountPanelNavigation(from, direction, outgoing);
  trackOverlayHistory();
}
function closeDialog(force = false) {
  if (accountActionPending) return;
  if (!force && dialogDirty()) {
    const existing = dialog.querySelector('.discard-prompt');
    if (existing) return;
    const warning = document.createElement('div'); warning.className = 'discard-prompt'; warning.setAttribute('role', 'group'); warning.setAttribute('aria-label', t.discardTitle);
    warning.innerHTML = `<strong>${t.discardTitle}</strong><p>${t.discardBody}</p><div>${button('dialog.keep', t.keepEditing, null, 'secondary-button')}${button('dialog.discard', t.discard, null, 'danger-button')}</div>`;
    const content = dialog.querySelector('.compact-dialog-body') || dialog;
    content.append(warning); warning.querySelector('button').focus(); return;
  }
  listReorderDrag?.cancel();
  listReorderDrag = null;
  cancelDialogMotion();
  dialog.close();
  const returnTo = dialog.classList.contains('account-panel-dialog') ? settingsTrigger() : dialogReturn;
  dialogReturn = null;
  dialog.classList.remove('dialog-closing', 'dialog-navigating', 'account-panel-dialog');
  delete dialog.dataset.categoryTrigger;
  dialogDirty = () => false;
  if (categoryManager.contains(returnTo)) {
    categoryManager.showModal();
    toasts.render();
  }
  if (returnTo?.isConnected && !returnTo.closest('[inert],[hidden]')) returnTo.focus({ preventScroll: true });
  else document.querySelector('#main')?.focus({ preventScroll: true });
}
function positionFullScreenDialog(surface) {
  const viewport = window.visualViewport;
  if (!surface.open || !viewport) return;
  surface.style.setProperty('--dialog-viewport-top', `${viewport.offsetTop}px`);
  surface.style.setProperty('--dialog-viewport-left', `${viewport.offsetLeft}px`);
  surface.style.setProperty('--dialog-viewport-width', `${viewport.width}px`);
  surface.style.setProperty('--dialog-viewport-height', `${viewport.height}px`);
  // A phone in landscape with the keyboard up leaves room for little more than one line.
  // A keyboard laid over the page, rather than resizing it, takes its room from the sheet too.
  const keyboardLift = parseFloat(surface.style.getPropertyValue('--keyboard-lift')) || 0;
  surface.toggleAttribute('data-short-viewport', viewport.height - keyboardLift < 320);
}
function positionFullScreenDialogs() {
  positionFullScreenDialog(searchScreen);
  if (dialog.querySelector(':scope > .new-list-page')) positionFullScreenDialog(dialog);
  if (activeTaskScreen) positionFullScreenDialog(taskScreen);
}
function readRecentSearches() {
  if (searchHistoryUnsaved) return recentSearches;
  try {
    const saved = JSON.parse(storage.getItem(searchHistoryKey));
    return Array.isArray(saved) ? saved.filter(query => typeof query === 'string').slice(0, searchHistoryLimit) : [];
  } catch { return recentSearches; }
}
function saveRecentSearches(queries) {
  recentSearches = queries;
  try {
    if (queries.length) storage.setItem(searchHistoryKey, JSON.stringify(queries));
    else storage.removeItem(searchHistoryKey);
    searchHistoryUnsaved = false;
  } catch { searchHistoryUnsaved = true; }
}
function rememberSearch(query) {
  if (!query) return;
  const key = query.toLowerCase();
  const others = readRecentSearches().filter(saved => saved.toLowerCase() !== key);
  saveRecentSearches([query, ...others].slice(0, searchHistoryLimit));
}
function renderTaskSearch(form) {
  const value = form.querySelector('input').value;
  const query = normalizeSearchQuery(value);
  const matches = query ? searchTasks(state, query) : [];
  const showHistory = !value.trim() && recentSearches.length > 0;
  const results = form.querySelector('.search-results');
  form.querySelector('.search-panel').hidden = !query && !showHistory;
  form.querySelector('.search-history-footer').hidden = !showHistory;
  form.querySelector('.search-status').hidden = !query || matches.length > 0;
  results.innerHTML = showHistory ? recentSearchesHTML(recentSearches) : searchResultsHTML(matches);
  results.hidden = !showHistory && !matches.length;
  results.scrollTop = 0;
  return matches.length ? query : '';
}
function useRecentSearch(target) {
  const form = target.form;
  const input = form.querySelector('input');
  input.value = target.dataset.query;
  rememberSearch(renderTaskSearch(form));
  input.focus({ preventScroll: true });
}
function deleteRecentSearch(target) {
  const form = target.form;
  const removeButtons = [...form.querySelectorAll('[data-action="search.remove-recent"]')];
  const index = removeButtons.indexOf(target);
  const query = target.dataset.query;
  const queries = index < 0 ? [] : readRecentSearches().filter(saved => saved !== query);
  saveRecentSearches(queries);
  renderTaskSearch(form);
  const remaining = form.querySelectorAll('[data-action="search.remove-recent"]');
  const next = remaining[index] ?? remaining[remaining.length - 1];
  (next ?? form.querySelector('input')).focus({ preventScroll: true });
  next?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
function showTaskSearch(trigger) {
  if (finishSearchClose) return;
  activeInlineEdit?.();
  closeMenu(false);
  const form = document.querySelector('#task-search');
  const input = form.querySelector('input');
  const results = form.querySelector('.search-results');
  input.oninput = () => renderTaskSearch(form);
  form.onsubmit = event => {
    event.preventDefault();
    results.querySelector('[data-action="search.open"]')?.click();
  };
  form.onkeydown = event => {
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
        || !['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    const matches = [...results.querySelectorAll('.search-result')];
    if (!matches.length) return;
    event.preventDefault();
    const index = matches.indexOf(document.activeElement);
    const direction = event.key === 'ArrowDown' ? 1 : -1;
    const next = matches[index + direction] ?? (direction > 0 || index < 0 ? matches.at(-1) : input);
    next.focus({ preventScroll: true });
    if (next !== input) next.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };
  form.reset();
  recentSearches = readRecentSearches();
  renderTaskSearch(form);
  form.inert = false;
  trigger.setAttribute('aria-expanded', 'true');
  if (isAndroid || narrow.matches) {
    searchScreen.append(form);
    searchScreen.showModal();
    positionFullScreenDialog(searchScreen);
  }
  input.focus({ preventScroll: true });
  trackOverlayHistory();
}
function closeTaskSearch(restoreFocus = true, { animate = true, onClose } = {}) {
  if (finishSearchClose) {
    if (!animate) finishSearchClose();
    return true;
  }
  const form = activeSearch();
  if (!form) return false;
  const surface = searchScreen.open ? searchScreen : form;
  const animateClose = animate && !reduce.matches;
  if (animateClose) surface.classList.add('search-closing');
  const query = form.querySelector('input').value;
  if (searchTasks(state, query).length) rememberSearch(normalizeSearchQuery(query));
  if (searchScreen.open && form.contains(document.activeElement)) document.activeElement.blur();
  form.inert = true;
  const finish = () => {
    finishSearchClose = null;
    form.querySelector('.search-panel').hidden = true;
    form.querySelector('.search-results').replaceChildren();
    const trigger = document.querySelector('[data-action="search"]');
    if (searchScreen.open) {
      searchScreen.close();
      trigger.after(form);
    }
    surface.classList.remove('search-closing');
    trigger.setAttribute('aria-expanded', 'false');
    if (restoreFocus) trigger.focus({ preventScroll: true });
    releaseOverlayHistory();
    if (onClose) queueMicrotask(onClose);
    sync?.wake();
  };
  const [fade] = animateClose ? surface.getAnimations() : [];
  if (fade) {
    finishSearchClose = finish;
    const settle = () => { if (finishSearchClose === finish) finish(); };
    fade.finished.then(settle, settle);
  } else finish();
  return true;
}
// A new task lands with the add sound's pop: its box springs in and the row glows for a moment.
// `saved` holds the glow longer, for a task whose sheet just closed: the eye is still coming back to the board.
function markAddedTasks(ids, { saved = false } = {}) {
  if (reduce.matches) return;
  const settle = saved ? 'task-saved-settle' : 'task-added-settle';
  for (const id of ids) {
    const card = app.querySelector(`[data-task="${CSS.escape(id)}"]`);
    if (!card) continue;
    card.classList.add('task-added');
    card.classList.toggle('task-saved', saved);
    card.addEventListener('animationend', function done(event) {
      if (event.animationName !== settle) return;
      card.classList.remove('task-added', 'task-saved');
      card.removeEventListener('animationend', done);
    });
  }
}
function revealTask(card, block = 'nearest') {
  const completed = card.closest('.completed-section');
  if (completed) completed.open = true;
  showList(card.dataset.listId);
  const alignment = block === 'center' && card.offsetHeight > card.closest('.list-body').clientHeight ? 'start' : block;
  card.scrollIntoView({ block: alignment, inline: 'nearest', behavior: 'instant' });
}
function openSearchResult({ categoryId, id }) {
  const revealResult = () => {
    settleTaskStatus?.();
    const card = app.querySelector(`[data-task="${id}"]`);
    if (!card) return;
    // The section class lets the completed list skip its opening animation without
    // `.completed-section:has(.search-target)`, which restyles the page on every insertion.
    const section = card.closest('.completed-section');
    card.classList.add('search-target');
    section?.classList.add('holds-search-target');
    card.addEventListener('blur', () => {
      card.classList.remove('search-target');
      section?.classList.remove('holds-search-target');
    }, { once: true });
    revealTask(card, 'center');
    card.focus({ preventScroll: true });

    const cue = document.createElement('span');
    cue.className = 'search-target-cue';
    cue.setAttribute('aria-hidden', 'true');
    card.append(cue);
    const fade = cue.animate({ opacity: [1, 0] }, {
      delay: 1000, duration: reduce.matches ? 0 : 300, fill: 'backwards', easing: 'ease-out',
    });
    listPadding?.refreshScrollbarHighlights(cue);
    const remove = () => cue.remove();
    fade.finished.then(remove, remove);
  };
  closeTaskSearch(false, { onClose: () => {
    app.querySelector('.search-target-cue')?.remove();
    selectCategory(categoryId, revealResult);
  } });
}
function dismissDialog() {
  if (accountActionPending) return;
  const cancelRemoval = dialog.querySelector('#cancel-remove-recovery');
  if (cancelRemoval) return cancelRemoval.click();
  const content = dialog.classList.contains('account-panel-dialog') ? dialog.firstElementChild
    : dialog.querySelector(':scope > .list-reorder');
  if (!content || reduce.matches) return closeDialog();
  if (dialog.classList.contains('dialog-closing')) return;

  if (listReorderDrag) {
    listReorderDrag.cancel();
    dialog.style.setProperty('--list-reorder-exit-start', getComputedStyle(dialog).translate);
  }
  cancelDialogMotion();
  dialog.classList.add('dialog-closing');
  dialog.firstElementChild.inert = true;
  const [animation] = dialog.getAnimations();
  const finish = () => {
    if (content.isConnected && dialog.classList.contains('dialog-closing')) closeDialog();
  };
  if (animation) animation.finished.then(finish, finish);
  else finish();
}
function goBackInDialog() {
  const back = dialog.querySelector('[data-action="dialog.back"]');
  if (!back) return false;
  back.click();
  return true;
}
function dismissOnBackdrop(surface, dismiss, canDismiss = () => surface.querySelector(':scope > .compact-dialog')) {
  let backdropPointer = null;
  let releasedOutside = false;
  function isOutside(event) {
    const { left, right, top, bottom } = surface.getBoundingClientRect();
    return event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom;
  }
  // Touch browsers can retarget a tap near the edge to a control inside the dialog.
  surface.addEventListener('pointerdown', event => {
    if (!event.isPrimary) return;
    releasedOutside = false;
    const onBackdrop = event.button === 0 && canDismiss() && isOutside(event);
    backdropPointer = onBackdrop ? event.pointerId : null;
    if (onBackdrop) event.stopPropagation();
  }, true);
  surface.addEventListener('pointerup', event => {
    if (event.pointerId === backdropPointer) releasedOutside = isOutside(event);
  }, true);
  surface.addEventListener('pointercancel', event => {
    if (event.pointerId === backdropPointer) backdropPointer = null;
  }, true);
  surface.addEventListener('click', event => {
    if (backdropPointer === null || event.detail === 0) return;
    backdropPointer = null;
    event.preventDefault();
    event.stopPropagation();
    if (releasedOutside) dismiss();
  }, true);
}
function categoryNameDialog(id = null, returnTo) {
  const trigger = menu?.trigger || returnTo;
  const entity = state.categories.find(c => c.id === id);
  const original = entity?.name || '';
  const heading = entity ? t.renameCategory : t.newCategory;
  const positioning = categoryDialogPosition.prepareEditor();
  const field = `<input id="category-title" class="dialog-field" type="text" required maxlength="${CATEGORY_NAME_LIMIT}" value="${e(original)}"
    ${positioning ? 'data-category-name-editor' : ''}
    autocapitalize="sentences" autocomplete="off" data-1p-ignore data-bwignore="true" aria-label="${t.categoryName}" placeholder="${t.categoryName}">
    ${workspaceLimitHTML}`;
  const actions = `${button('dialog.close', t.cancel, null, 'secondary-button')}
    <button class="primary-button" type="submit">${entity ? t.save : t.create}</button>`;
  openDialog(compactDialogHTML(heading, field, actions, { form: true }), returnTo);
  if (trigger.matches('#active-category,#desktop-category-picker') || categoryManager.contains(trigger)) {
    dialog.dataset.categoryTrigger = 'picker';
  }
  const input = dialog.querySelector('#category-title');
  positioning?.track(input);
  input.focus({ preventScroll: Boolean(positioning) });
  input.select();
  if (!entity) dialogDirty = () => input.value !== original;
  dialog.querySelector('form').onsubmit = event => {
    event.preventDefault();
    if (!input.value.trim()) { input.setCustomValidity('Please enter a name.'); input.reportValidity(); return; }
    const name = input.value.trim();
    const applied = dispatch({ type: entity ? 'category.rename' : 'category.add', name, categoryId: id }, { message: entity ? p.renamed(name) : p.created(name) });
    if (!applied) return;
    if (!entity && positioning) {
      const button = app.querySelector('#board .empty-list-slot');
      button.hidden = true;
      // The empty board's Add list appears once the keyboard has closed; its sound waits for it.
      positioning.afterKeyboardCloses(() => {
        button.hidden = false;
        animateArrival(button, { delay: 120, inert: true });
        playSound('categoryAdd', 120);
      });
    } else if (!entity) {
      animateCategoryArrival(state.selectedId);
      playSound('categoryAdd');
    }
    closeDialog(true);
    if (categoryManager.open) renderCategoryManager(id, entity ? 'category.rename' : undefined);
    else focusCategory(entity?.id ?? state.selectedId);
  };
  input.oninput = () => input.setCustomValidity('');
}
// A new list or category grows into place over 260ms, in step with the listAdd or categoryAdd sound.
const ARRIVAL_MS = 260;
function animateArrival(element, { delay = 0, inert = false, from = { transform: 'translateY(10px) scale(.96)' } } = {}) {
  if (reduce.matches || !element?.isConnected) return;
  if (inert) element.inert = true;
  const rest = Object.fromEntries(Object.keys(from).map(property => [property, property === 'transform' ? 'none' : getComputedStyle(element)[property]]));
  const arrival = element.animate([{ opacity: 0, ...from }, { opacity: 1, ...rest }],
    { delay, duration: ARRIVAL_MS, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'backwards' });
  const enable = () => { element.inert = false; };
  if (inert) arrival.finished.then(enable, enable);
}
// The new category's tab grows in as its empty board slides in from the side.
function animateCategoryArrival(id) {
  const tab = document.getElementById(`category-tab-${id}`);
  if (tab?.checkVisibility()) animateArrival(tab, { from: { scale: '.9' } });
  animateArrival(app.querySelector('#board'), { from: { translate: '14px 0' } });
}

function newListPage(categoryId, trigger) {
  activeInlineEdit?.();
  openDialog(`<form class="new-list-page">
    <header>
      ${iconButton('dialog.close', t.back, 'chevron-left', '', '')}
      <h2 id="dialog-title">${t.newList}</h2>
    </header>
    <div class="compact-dialog-body">
      <div>
        <label class="field-label" for="new-list-name">${t.listName}</label>
        <input id="new-list-name" type="text" maxlength="${LIST_NAME_LIMIT}" required autofocus
          autocapitalize="sentences" autocomplete="off" enterkeyhint="done" data-1p-ignore data-bwignore="true">
      </div>
      ${workspaceLimitHTML}
    </div>
    <button class="primary-button fullscreen-primary-action" type="submit" disabled>${t.create}</button>
  </form>`, trigger);
  positionFullScreenDialog(dialog);
  const form = dialog.querySelector('form');
  const input = form.querySelector('input');
  const create = form.querySelector('[type="submit"]');
  dialogDirty = () => Boolean(input.value.trim());
  input.addEventListener('input', () => { create.disabled = !input.value.trim(); });
  form.addEventListener('submit', event => {
    event.preventDefault();
    const name = input.value.trim();
    if (!name) return;
    const listId = uid();
    if (!dispatch({ type: 'list.add', categoryId, id: listId, name }, { message: p.created(name) })) return;
    showList(listId);
    closeDialog(true);
    listTab(listId)?.focus({ preventScroll: true });
    // The list appears once the page has closed; its sound waits for it.
    animateArrival(document.getElementById(`board-list-${listId}`), { delay: 200, inert: true });
    playSound('listAdd', 200);
  });
}

function addList(trigger) {
  const categoryId = state.selectedId;
  if (!categoryId) return;
  if (compactCategories()) return newListPage(categoryId, trigger);
  const listId = uid();
  if (!dispatch({ type: 'list.add', categoryId, id: listId, name: t.newList }, { message: p.created(t.newList) })) return;
  playSound('listAdd');
  editListTitle(listId, { added: true });
}

function editListTitle(listId, { added = false } = {}) {
  activeInlineEdit?.();
  const categoryId = state.selectedId;
  const list = document.querySelector(`[data-list="${listId}"]`);
  const title = list?.querySelector('.list-title-drag');
  if (!title) return;
  closeMenu(false);
  const original = title.textContent;
  const menuButton = document.querySelector(listMenuSelector(listId));
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'list-title-input';
  input.maxLength = LIST_NAME_LIMIT;
  input.value = original === t.newList ? '' : original;
  input.placeholder = t.listName;
  input.autocapitalize = 'sentences';
  input.autocomplete = 'off';
  input.enterKeyHint = 'done';
  input.setAttribute('aria-label', t.listName);
  input.setAttribute('aria-describedby', 'inline-edit-help');

  function finish({ cancel = false, submit = false, escape = false } = {}) {
    if (activeInlineEdit !== finish) return;
    const name = input.value.trim();
    if (!cancel && name && name !== original) {
      if (!dispatch({ type: 'list.rename', categoryId, listId, name }, { render: false, message: p.renamed(name) })) return;
      title.textContent = name;
      title.setAttribute('aria-label', p.drag(name));
      list.setAttribute('aria-label', name);
      listTab(listId).firstElementChild.textContent = name;
      menuButton.setAttribute('aria-label', p.menu(name));
    }
    activeInlineEdit = null;
    events.abort();
    input.replaceWith(title);
    if (cancel || escape || (submit && compactCategories())) {
      const focus = compactCategories() ? menuButton : title;
      if (escape) focusQuietly(focus);
      else focus.focus({ preventScroll: true });
    }
  }

  activeInlineEdit = finish;
  title.replaceWith(input);
  const events = watchInlineEdit([input], finish);
  showList(listId, { animate: added });
  if (added) {
    if (!narrow.matches) boardNavigation?.reveal(list);
    animateArrival(list);
  } else list.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  input.focus({ preventScroll: true });
  input.setSelectionRange(input.value.length, input.value.length);
}

function addTask(listId) {
  const list = current()?.lists.find(c => c.id === listId);
  if (!list) return;
  activeInlineEdit?.();
  if (activeInlineEdit) return;
  closeMenu(false);
  const id = uid(), categoryId = state.selectedId;
  const activeTasks = document.querySelector(`[data-list="${listId}"] .task-list`);
  // Reopen a collapsing draft in place when Add task is clicked again.
  if (!activeTasks.firstElementChild?.inert) activeTasks.insertAdjacentHTML('afterbegin', taskDraftHTML());
  const draft = activeTasks.firstElementChild;
  // The new task stays highlighted while it's open, like a task being edited.
  const draftCard = draft.firstElementChild;
  const titleInput = draft.querySelector('[name="title"]');
  const detailsInput = draft.querySelector('[name="details"]');
  const subtaskGroup = draft.querySelector('.task-subtask-inputs');
  const reminderButton = draft.querySelector('.task-inline-reminder');
  const reminderClear = draft.querySelector('.task-inline-reminder-clear');
  let reminder = null;
  renderReminderButton(reminderButton, reminder, reminderClear);
  function finish({ cancel = false, focus = false, submit = false, escape = false } = {}) {
    if (activeInlineEdit !== finish) return;
    // Choosing a reminder moves focus into its picker; the draft stays open until it closes.
    if (reminderPickerOpen()) return;
    const title = titleInput.value.trim(), details = detailsInput.value.trim();
    const subtasks = cancel ? [] : readSubtasks();
    // Escape on an untitled draft closes it, as there is nothing to save without a title.
    if (!cancel && !escape && !title && (submit || details || subtasks.length)) {
      showTaskTitleRequired(titleInput, announce);
      return false;
    }
    const saveDraft = !cancel && Boolean(title);
    if (saveDraft && !dispatch({ type: 'task.add', categoryId, listId, id, title, details, subtasks, ...(reminder ? { reminder } : {}) },
      { render: false, message: 'Task added.' })) return;
    if (saveDraft) playSound('add');
    activeInlineEdit = null;
    events.abort();
    if (saveDraft) {
      const { tasks } = current().lists.find(list => list.id === listId);
      const [task, ...children] = tasks.slice(0, 1 + subtasks.length);
      const height = !reduce.matches && draft.getBoundingClientRect().height;
      let before;
      if (height) {
        const firstChild = [...subtaskGroup.querySelectorAll('textarea')].find(input => input.value.trim());
        const sparePrompt = subtaskGroup.lastElementChild;
        before = {
          height, details: inlineDetailsLayout(detailsInput.parentElement, detailsInput), sparePrompt,
          firstChildTop: firstChild?.getBoundingClientRect().top,
          spareTop: sparePrompt.getBoundingClientRect().top,
          // A set reminder turns into the chip in about the same space, so only an empty row folds away.
          reminderHeight: reminder ? 0 : reminderButton.closest('.task-reminder-row').getBoundingClientRect().height,
        };
      }
      draft.outerHTML = taskHTML(task, listId) + children.map(child => taskHTML(child, listId, task.id)).join('');
      if (before) {
        const card = activeTasks.querySelector(`[data-task="${id}"]`);
        const last = children.length ? activeTasks.querySelector(`[data-task="${children.at(-1).id}"]`) : card;
        if (before.reminderHeight) foldSavedReminderRow(card, task, before.reminderHeight);
        animateSavedTaskDraft(card, last, before);
      }
      refreshSortedTaskCards(listId);
      markAddedTasks([id, ...children.map(child => child.id)]);
      const saved = activeTasks.querySelector(`[data-task="${id}"] ${taskOpenSelector()}`);
      if (escape) focusQuietly(saved);
      else if (focus) saved?.focus({ preventScroll: true });
    } else {
      draftCard.classList.remove('task-editing', 'task-edit-panel');
      collapseInlinePanel(draft, () => draft.remove());
      const addButton = document.querySelector(addTaskSelector(listId));
      if (escape) focusQuietly(addButton);
      else if (focus || submit) addButton?.focus({ preventScroll: true });
      if (cancel) announce(t.inlineCancelled);
    }
  }
  activeInlineEdit = finish;
  draftCard.classList.add('task-editing', 'task-edit-panel');
  const inputs = [titleInput, detailsInput];
  const events = watchInlineEdit(inputs, finish);
  titleInput.removeAttribute('aria-invalid');
  titleInput.addEventListener('input', () => {
    if (titleInput.value.trim()) titleInput.removeAttribute('aria-invalid');
  }, { signal: events.signal });
  for (const input of inputs) {
    input.value = '';
    syncPromptValue(input);
    resizeTaskInput(input);
    input.addEventListener('input', () => resizeTaskInput(input), { signal: events.signal });
  }
  const readSubtasks = watchSubtaskInputs(subtaskGroup, events);
  reminderButton.addEventListener('click', () => {
    showReminderPicker({
      trigger: reminderButton, title: titleInput.value.trim() || t.newTask, reminder, hint: reminderHint(),
      save(next) {
        reminder = next;
        renderReminderButton(reminderButton, reminder, reminderClear);
        reminderSaved(reminder);
        return true;
      },
    });
  }, { signal: events.signal });
  reminderClear.addEventListener('click', () => {
    reminder = null;
    renderReminderButton(reminderButton, reminder, reminderClear);
    reminderButton.focus({ preventScroll: true });
  }, { signal: events.signal });
  for (const control of [reminderButton, reminderClear]) {
    events.addControl(control);
    control.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      finish({ escape: true });
    }, { signal: events.signal });
    // Tabbing away from the reminder row finishes the draft like leaving its fields.
    control.addEventListener('blur', () => setTimeout(() => {
      if (!reminderPickerOpen() && !draft.contains(document.activeElement)) finish();
    }, 0), { signal: events.signal });
  }
  watchUntitledDraftUnload(draft, titleInput, () => detailsInput.value.trim() || readSubtasks().length || reminder, events.signal);
  // Measure the collapsed layout before starting the first transition.
  if (!reduce.matches) draft.getBoundingClientRect();
  draft.inert = false;
  draftCard.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  titleInput.focus({ preventScroll: true });
}
// Copies a category's tab before it is deleted. The returned function shows the copy where the tab was and fades it
// out, so the tab doesn't vanish in one frame while the others slide over its place. The copy sits above the page,
// as the redrawn strip narrows at once and would clip a deleted last tab.
function captureOutgoingCategoryTab(id) {
  const tab = document.getElementById(`category-tab-${id}`);
  if (reduce.matches || !tab?.checkVisibility()) return null;
  const { left, top, width, height } = tab.getBoundingClientRect();
  const copy = /** @type {HTMLElement} */ (tab.cloneNode(true));
  for (const name of ['id', 'data-action', 'data-id', 'data-category']) copy.removeAttribute(name);
  copy.setAttribute('aria-hidden', 'true');
  copy.inert = true;
  Object.assign(copy.style, {
    position: 'fixed', left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`,
    margin: '0', pointerEvents: 'none',
  });
  return () => {
    document.body.append(copy);
    const fade = copy.animate({ opacity: [1, 0], scale: [1, .9] }, { duration: 160, easing: 'ease-out', fill: 'forwards' });
    const remove = () => copy.remove();
    fade.finished.then(remove, remove);
  };
}
function removeEntity(kind, id, returnTo) {
  const cat = kind === 'category' ? state.categories.find(c => c.id === id) : current();
  const list = kind === 'list' ? cat?.lists.find(c => c.id === id) : null;
  const entity = kind === 'category' ? cat : list;
  if (!entity) return;
  if (list && compactCategories()) {
    returnTo = menu?.trigger || returnTo;
    closeMenu(false, { animate: false });
  }
  const doRemove = () => {
    if (dialog.open) closeDialog(true);
    const banner = {
      message: p.deleted(entity.name), undoAction: 'undo', deletedId: entity.id,
      inCategoryManager: kind === 'category' && categoryManager.open,
    };
    const index = state.categories.indexOf(cat);
    const fadeTab = kind === 'category' ? captureOutgoingCategoryTab(cat.id) : null;
    if (!dispatch({ type: `${kind}.delete`, categoryId: cat.id, listId: list?.id }, { message: banner.message, banner })) return;
    pulse();
    playSound(kind === 'list' ? 'listDelete' : 'categoryDelete');
    // The deleted tab fades and shrinks as the other tabs close the gap and the next category's board fades in,
    // all in step with the falling sound.
    fadeTab?.();
    if (kind === 'category' && !reduce.matches) app.querySelector('#board')?.animate({ opacity: [.4, 1] }, { duration: 200, easing: 'cubic-bezier(.2,.8,.2,1)' });
    if (kind === 'category' && categoryManager.open) {
      const next = state.categories[index] || state.categories.at(-1);
      renderCategoryManager(next?.id, 'category.delete');
    } else if (kind === 'category') focusCategory();
    else settingsTrigger()?.focus({ preventScroll: true });
  };
  if (kind === 'list' ? list.tasks.length === 0 : cat.lists.length === 0) return doRemove();
  const description = `<p class="dialog-description">${p.deleteScope(kind, cat.lists.length, kind === 'category' ? taskCount(cat) : list.tasks.length)}</p>`;
  const actions = `${button('dialog.close', t.cancel, null, 'secondary-button')}
    <button type="button" class="danger-button" id="confirm-delete">${t.delete}</button>`;
  openDialog(compactDialogHTML(p.deleteTitle(kind, entity.name), description, actions), returnTo);
  dialog.querySelector('[data-action="dialog.close"]').focus();
  dialog.querySelector('#confirm-delete').onclick = doRemove;
}
function deleteCompletedTasks(listId) {
  const category = current();
  const list = category?.lists.find(list => list.id === listId);
  const count = list?.tasks.filter(task => task.done).length;
  if (!count) return;

  const description = `<p class="dialog-description">${e(p.deleteCompletedScope(count, list.name))}</p>`;
  const actions = `${button('dialog.close', t.cancel, null, 'secondary-button', 'autofocus')}
    <button type="button" class="danger-button" id="confirm-delete">${t.delete}</button>`;
  openDialog(compactDialogHTML(t.deleteCompletedTitle, description, actions));
  dialog.querySelector('#confirm-delete').onclick = () => {
    closeDialog(true);
    const banner = { message: p.deletedCompleted(count) };
    if (dispatch({ type: 'list.delete-completed', categoryId: category.id, listId }, {
      message: banner.message, banner,
      focus: listMenuSelector(listId),
    })) playSound('delete');
  };
}
function settingsTrigger() {
  return app.querySelector('.topbar [data-action="settings"]');
}
function openSettingsSurface(content, direction) {
  const settingsPage = dialog.querySelector('.settings-page');
  if (direction === 'forward' && settingsPage) settingsScrollTop = settingsPage.parentElement.scrollTop;
  openDialog(content, settingsTrigger(), direction, { accountPanel: true });
}
function focusSettingsRow(returnAction) {
  const row = returnAction && dialog.querySelector(`[data-action="${returnAction}"]`);
  (row || dialog.querySelector('#dialog-title')).focus({ preventScroll: true });
  if (row) row.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
}
function settings(returnAction) {
  openSettingsSurface(settingsHTML({ haptics: state.haptics }),
    returnAction ? 'back' : undefined);
  if (returnAction) dialog.querySelector('.compact-dialog-body').scrollTop = settingsScrollTop;
  focusSettingsRow(returnAction);
  attachWeekStartPicker(dialog);
  attachListWidthPicker(dialog);
  dialog.querySelector('#sounds-toggle').onchange = ({ target }) => {
    const saved = setSoundsEnabled(target.checked);
    dialog.querySelector('.sounds-status').textContent = saved ? '' : t.soundsSaveFailed;
    announce(target.checked ? t.soundsOn : t.soundsOff);
    if (target.checked) playSound('complete');
  };
  if (!android) return;
  dialog.querySelector('#haptics-toggle').onchange = event => {
    dispatch({ type: 'haptics', enabled: event.target.checked }, { render: false, message: event.target.checked ? 'Haptic feedback enabled where supported.' : 'Haptic feedback disabled.' });
    if (event.target.checked) pulse('confirm');
  };
}
function showAccountMenu(returnAction) {
  openSettingsSurface(accountMenuHTML(), returnAction ? 'back' : 'forward');
  dialog.querySelector('[data-action="dialog.back"]').onclick = () => settings('account.menu');
  focusSettingsRow(returnAction);
}
function openAccountDetails(action, content) {
  openSettingsSurface(content, 'forward');
  dialog.querySelector('[data-action="dialog.back"]').onclick = () => showAccountMenu(action);
}
function showBackups(returnAction) {
  openSettingsSurface(backupsHTML({ hasRecoveryCopies: Boolean(sync?.recoveries().length), lastExport: backups.lastExport() }), returnAction ? 'back' : 'forward');
  dialog.querySelector('[data-action="dialog.back"]').onclick = () => settings('settings.backups');
  focusSettingsRow(returnAction);
}
function openBackupsPanel(action, content) {
  openSettingsSurface(content, 'forward');
  dialog.querySelector('[data-action="dialog.back"]').onclick = () => showBackups(action);
}
function openSettingsPanel(action, content) {
  openSettingsSurface(content, 'forward');
  dialog.querySelector('[data-action="dialog.back"]').onclick = () => settings(action);
}
function confirmSignOut() {
  const description = `<p class="dialog-description">${t.signOutDetail}</p>
    <p class="danger-text" role="alert" hidden></p>`;
  const actions = `<button type="button" class="secondary-button" id="cancel-sign-out">${t.cancel}</button>
    <button type="button" class="primary-button" id="confirm-sign-out">${t.signOut}</button>`;
  openAccountDetails('account.signOut', compactDialogHTML(t.signOutTitle, description, actions, { headerBack: true }));
  const back = dialog.querySelector('[data-action="dialog.back"]');
  const cancel = dialog.querySelector('#cancel-sign-out');
  const confirm = dialog.querySelector('#confirm-sign-out');
  const alert = dialog.querySelector('[role="alert"]');
  cancel.onclick = back.onclick;
  cancel.focus();
  confirm.onclick = async () => {
    accountActionPending = back.disabled = cancel.disabled = confirm.disabled = true;
    alert.hidden = true;
    const error = await account.signOut();
    accountActionPending = false;
    if (!error) return;
    back.disabled = cancel.disabled = confirm.disabled = false;
    alert.hidden = false;
    alert.textContent = error;
    confirm.focus();
  };
}
function confirmDeleteAccount() {
  const description = `<p class="dialog-description">${t.deleteAccountDetail}
      <button type="button" class="delete-account-export" data-action="backup.export">${t.deleteAccountExport}</button></p>
    <p id="backup-export-error" class="danger-text" role="alert" hidden></p>
    <input type="email" name="email" autocomplete="username" value="${e(account.email || '')}" hidden readonly>
    ${passwordField({ id: 'delete-account-password' })}
    <p class="danger-text" role="alert"></p>`;
  const actions = `<button type="button" class="secondary-button" id="cancel-delete-account">${t.cancel}</button>
    <button type="submit" class="danger-button" id="confirm-delete-account">${t.deleteAccount}</button>`;
  openAccountDetails('account.delete', compactDialogHTML(t.deleteAccountTitle, description, actions, { headerBack: true, form: true }));
  const back = dialog.querySelector('[data-action="dialog.back"]');
  const form = dialog.querySelector('form');
  const { password } = form.elements;
  const cancel = dialog.querySelector('#cancel-delete-account');
  const confirm = dialog.querySelector('#confirm-delete-account');
  const alert = dialog.querySelector('[role="alert"]');
  prepareAccountForm(form);
  cancel.onclick = back.onclick;
  password.focus();
  form.onsubmit = async event => {
    event.preventDefault();
    if (confirm.disabled) return;
    alert.textContent = fieldProblem(form);
    if (alert.textContent) return;
    accountActionPending = back.disabled = cancel.disabled = confirm.disabled = password.disabled = true;
    confirm.textContent = t.deletingAccount;
    alert.textContent = '';
    const error = await account.deleteAccount({ password: password.value });
    accountActionPending = false;
    if (!error) return;
    back.disabled = cancel.disabled = confirm.disabled = password.disabled = false;
    confirm.textContent = t.deleteAccount;
    alert.textContent = error;
    password.select();
    password.focus();
  };
}
function restoreWorkspace(workspace) {
  if (behindOtherTab()) takeOtherTabWorkspace();
  const result = writeWorkspace(workspace);
  if (!result.ok) {
    if (result.readOnly) {
      storageError = result.error;
      refreshStatus();
    }
    return result.readOnly ? result.error : t.restoreFailed;
  }
  storageError = '';
  state = workspace;
  updateReminderAlerts(state);
  updateShareTargets(state);
  toasts.clear();
  closeDialog(true);
  renderApp();
  focusCategory();
  announce(t.backupRestored);
}

// Planned again from the current state, which may have changed since the file was chosen.
function addGoogleTasks(lists) {
  let plan;
  try { plan = importGoogleTasks(state, lists); }
  catch (error) { return error.message; }
  if (!dispatch({ type: 'category.import', categories: plan.categories }, { render: false })) return t.googleTasksFailed;
  closeDialog(true);
  renderApp();
  focusCategory();
  announce(t.googleTasksImported(count(plan.lists, 'list'), count(plan.tasks, 'task')));
}

function animateTaskStatus(rows, listId, taskId, completed, scrollTop) {
  const list = app.querySelector(`[data-list="${listId}"]`);
  const section = list.querySelector('.completed-section');
  const container = section.parentElement;
  const activeList = list.querySelector('.task-list');
  const completedList = section.querySelector('.completed-task-list');
  const source = completed ? activeList : completedList;
  const target = completed ? completedList : activeList;
  const anchors = new Map([...source.children].map(card => [card.dataset.task, card]));
  const destinations = rows.map(({ id }) => target.querySelector(`[data-task="${id}"]`));
  const completedCount = completedList.childElementCount;
  const previousCount = completedCount + (completed ? -rows.length : rows.length);
  const firstCompletion = completed && previousCount === 0;
  const lastReopening = !completed && completedCount === 0;
  const label = section.querySelector('.completed-label');

  for (const destination of destinations) destination.hidden = !firstCompletion;
  if (!completed) section.open = true;
  if (!firstCompletion) label.textContent = p.completed(previousCount);
  for (const { card, id, nextId } of rows.toReversed()) {
    card.removeAttribute('data-task');
    card.inert = true;
    card.classList.remove('task-completing', 'task-reopening');
    card.classList.add(completed ? 'task-completing' : 'task-reopening');
    card.querySelector('[data-action="task.toggle"]').checked = completed;
    source.insertBefore(card, anchors.get(nextId) ?? null);
    anchors.set(id, card);
  }

  // A completed or reopened task stays in place as long either way, so its tick can finish before it moves.
  const delay = 600;
  const outgoing = rows.map(({ card }) => card);
  const animations = lastReopening ? [] : animateTaskRows(outgoing, false, delay);
  if (firstCompletion || lastReopening) {
    container.classList.add('is-moving');
    const expanded = { gridTemplateRows: 'minmax(0,1fr)', marginTop: getComputedStyle(container).marginTop };
    const collapsed = { gridTemplateRows: 'minmax(0,0fr)', marginTop: '0px' };
    animations.push(container.animate(firstCompletion ? [collapsed, expanded] : [expanded, collapsed], {
      ...taskMoveTiming, delay,
    }));
  }
  list.querySelector('.list-body').scrollTop = scrollTop;

  function placeDestinations() {
    for (const card of outgoing) card.remove();
    for (const card of destinations) card.hidden = false;
    label.textContent = p.completed(completedCount);
    if (lastReopening) section.open = false;
    container.classList.remove('is-moving');
  }
  const settle = () => {
    if (settleTaskStatus !== settle) return;
    settleTaskStatus = null;
    placeDestinations();
    for (const animation of animations) animation.cancel();
  };
  settleTaskStatus = settle;
  Promise.allSettled(animations.map(animation => animation.finished)).then(async () => {
    if (settleTaskStatus !== settle) return;
    placeDestinations();
    if ((!completed || section.open) && !firstCompletion && !reduce.matches) {
      const arriving = animateTaskRows(destinations, true);
      animations.push(...arriving);
      await Promise.allSettled(arriving.map(animation => animation.finished));
    }
    if (settleTaskStatus !== settle) return;
    settle();
    if (!completed && document.activeElement === document.body) {
      const checkbox = target.querySelector(`[data-task="${taskId}"] input`);
      checkbox.focus({ preventScroll: true });
      checkbox.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: reduce.matches ? 'instant' : 'smooth' });
    }
  });
}

function toggleTask(task, completed) {
  settleTaskStatus?.();
  const { task: taskId, listId } = task.dataset;
  const list = current()?.lists.find(list => list.id === listId);
  if (!list?.tasks.some(item => item.id === taskId)) return;

  const childIds = new Set(taskChildren(list.tasks, taskId).map(child => child.id));
  const peers = [...task.parentElement.querySelectorAll(':scope > [data-task]')];
  const moving = card => card === task || childIds.has(card.dataset.task);
  const rows = peers.flatMap((card, index) => moving(card) ? [{
    card, id: card.dataset.task, nextId: peers[index + 1]?.dataset.task,
  }] : []);
  const animate = !reduce.matches && (completed || task.closest('.completed-section[open]'));
  const scrollTop = task.closest('.list-body').scrollTop;
  let focus = animate ? null : `[data-task="${taskId}"] input`;
  if (completed) {
    const index = peers.indexOf(task);
    const staysActive = card => !moving(card);
    const adjacent = peers.slice(index + 1).find(staysActive) || peers.slice(0, index).findLast(staysActive);
    const listSelector = `[data-list="${listId}"]`;
    focus = adjacent ? `[data-task="${adjacent.dataset.task}"] input`
      : animate && !list.tasks.some(item => item.done)
        ? addTaskSelector(listId) : `${listSelector} .completed-toggle`;
  }

  if (!dispatch({ type: 'task.toggle', listId, taskId }, { focus, message: completed ? t.taskCompleted : t.taskReopened })) {
    task.querySelector('input').checked = !completed;
    return;
  }
  if (completed) pulse('confirm');
  // Completing the last open task in a list celebrates the cleared list in place of the usual ring.
  const cleared = completed && isListCleared(listId);
  playSound(cleared ? 'cleared' : completed ? 'complete' : 'reopen');
  if (cleared && animate) celebrateClearedList(listId);
  if (animate) animateTaskStatus(rows, listId, taskId, completed, scrollTop);
}

function isListCleared(listId) {
  const list = current()?.lists.find(item => item.id === listId);
  return Boolean(list?.tasks.length) && !list.tasks.some(item => !item.done);
}
function celebrateClearedList(listId) {
  const list = app.querySelector(`[data-list="${CSS.escape(listId)}"]`);
  if (!list) return;
  list.classList.remove('list-cleared');
  void list.offsetWidth; // Restart the animation when another list was cleared just before.
  list.classList.add('list-cleared');
  list.addEventListener('animationend', function done(event) {
    if (event.target !== list || event.animationName !== 'list-cleared-glow') return;
    list.classList.remove('list-cleared');
    list.removeEventListener('animationend', done);
  });
}

function trackOverlayHistory() {
  if (android || historyBackPending || activeTaskScreen || !window.history
      || window.navigator?.userActivation?.hasBeenActive === false) return;
  if (!window.history.state?.noticasOverlay) {
    window.history.pushState({ ...window.history.state, noticasOverlay: true }, '');
  }
}

function hasBoardOverlay() {
  return dialog.open || categoryManager.open || menu || activeSearch();
}

function backFromScreen() {
  if (historyBackPending) return;
  historyBackPending = true;
  window.history.back();
}

function releaseOverlayHistory() {
  if (android || !window.history?.state?.noticasOverlay) return;
  // A menu action can close one overlay and open another in the same click.
  clearTimeout(overlayHistoryTimer);
  overlayHistoryTimer = setTimeout(() => {
    if (window.history.state?.noticasOverlay && !hasBoardOverlay()) backFromScreen();
  }, 0);
}

function trackTaskHistory(taskId) {
  const { noticasOverlay, ...entry } = window.history.state || {};
  const method = noticasOverlay ? 'replaceState' : 'pushState';
  window.history[method]({ ...entry, noticasTask: taskId }, '');
}

// A new task opens from an Add task button, or prefilled from text shared to Noticas.
function openTaskScreen(card, { addButton, prefill, onClosed, fromHistory = false } = {}) {
  if ((!card && !addButton && !prefill) || taskScreen.open) return false;
  activeInlineEdit?.();
  closeMenu(false);
  const category = current();
  // Shared text goes to the list it was shared to, or else the list on screen.
  // The floating button on phones belongs to no list, so it adds to the one on screen.
  const requestedListId = addButton?.dataset.id ?? card?.dataset.listId ?? prefill?.listId
    ?? visibleListId() ?? activeLists.get(category?.id);
  const isNew = Boolean(addButton || prefill);
  let list = category?.lists.find(list => list.id === requestedListId) ?? (prefill ? category?.lists[0] : undefined);
  // With no list yet, a shared task offers a default one that is only created when the task is saved.
  let pendingList = null;
  if (!list && prefill) list = pendingList = { id: uid(), name: t.defaultList, tasks: [] };
  if (!list) return false;
  const listId = list.id;
  const task = isNew ? { id: uid(), title: prefill?.title ?? '', details: prefill?.details ?? '' }
    : list.tasks.find(item => item.id === card.dataset.task);
  if (!task) return false;
  const taskId = task.id;
  let categoryId = category?.id ?? uid();
  let activeListId = listId;
  let addedId = null;
  // New tasks saved to a list in another category, which the board behind the sheet doesn't show.
  let addedElsewhere = 0;
  // On Android a new task's sheet slides up on top of the keyboard instead of the page resizing under it.
  const keyboardRide = android && addButton ? new AbortController() : null;
  if (keyboardRide) android.overlayKeyboard(true);
  const createPendingList = () => {
    if (!pendingList) return true;
    if (!category && !dispatch({ type: 'category.add', id: categoryId, name: t.defaultCategory }, { render: false })) return false;
    if (!dispatch({ type: 'list.add', categoryId, id: pendingList.id, name: pendingList.name }, { render: false })) return false;
    pendingList = null;
    return true;
  };
  const screen = showTaskScreen({
    dialog: taskScreen, list, task, lists: category?.lists.length ? category.lists : [list], dismissOnBackdrop,
    // A task can be added or moved to a list in another category; its sheet lists the open category first.
    listGroups: !pendingList ? [category, ...state.categories.filter(cat => cat !== category)]
      .filter(cat => cat?.lists.length).map(({ id, name, lists }) => ({ id, name, lists })) : null,
    reminderHint: reminderHint(), onReminderSet: reminderSaved, closeOnEnter: Boolean(prefill),
    create: isNew && ((destination, fields, { keepOpen = false } = {}) => {
      if (!createPendingList()) return false;
      const id = addedId ? uid() : taskId;
      categoryId = state.categories.find(cat => cat.lists.some(item => item.id === destination.id))?.id ?? categoryId;
      if (!dispatch({ type: 'task.add', categoryId, listId: destination.id, id, ...fields },
        { render: false, message: 'Task added.' })) return false;
      playSound('add');
      addedId = id;
      addedElsewhere = categoryId === state.selectedId ? 0 : (destination.id === activeListId ? addedElsewhere : 0) + 1;
      activeListId = destination.id;
      if (keepOpen) {
        // Show each new task on the board behind the sheet.
        renderApp();
        const added = app.querySelector(`[data-task="${id}"]`);
        if (added) {
          revealTask(added);
          markAddedTasks([id]);
        }
      }
      return true;
    }),
    update: (action, message = 'Task updated.') => dispatch({ ...action, categoryId, listId: activeListId },
      { render: false, message }),
    move(destination) {
      const target = state.categories.find(cat => cat.lists.some(item => item.id === destination.id));
      const elsewhere = target && target.id !== categoryId;
      if (!dispatch({
        type: 'task.move', categoryId, listId: activeListId, taskId, toListId: destination.id, index: 0, withSubtasks: true,
        ...(elsewhere ? { toCategoryId: target.id } : {}),
      }, { render: false, message: elsewhere ? p.taskMovedToCategory(destination.name, target.name) : p.taskMoved(destination.name) })) return false;
      if (elsewhere) categoryId = target.id;
      activeListId = destination.id;
      return true;
    },
    restoreBoard(edited) {
      closeMenu(false, { animate: false });
      if (edited) renderApp();
      const restored = app.querySelector(`[data-task="${addedId ?? taskId}"]`);
      if (restored && isNew) revealTask(restored);
      return restored;
    },
    onClose({ restored, action, fromHistory }) {
      activeTaskScreen = null;
      if (keyboardRide) {
        keyboardRide.abort();
        android.overlayKeyboard(false);
      }
      const parentId = action === 'parent' ? task.parentId : null;
      // A task moved to another category has no card on this board, so its sheet's delete and complete act on the data.
      const movedAway = !isNew && categoryId !== state.selectedId;
      const movedList = !movedAway ? null : state.categories.find(cat => cat.id === categoryId)?.lists.find(item => item.id === activeListId);
      const moved = movedList?.tasks.find(item => item.id === taskId);
      if (restored && activeListId !== listId) revealTask(restored);
      if (moved && action === 'delete') {
        const banner = { message: p.deleted(moved.title), undoAction: 'undo', deletedId: taskId };
        if (dispatch({ type: 'task.delete', categoryId, listId: activeListId, taskId }, { message: banner.message, banner, focus: '.toast-undo' }) !== false) {
          pulse();
          playSound('delete');
        }
      } else if (moved && action === 'toggle') {
        if (dispatch({ type: 'task.toggle', categoryId, listId: activeListId, taskId }, { message: moved.done ? t.taskReopened : t.taskCompleted })) {
          if (!moved.done) pulse('confirm');
          playSound(moved.done ? 'reopen' : 'complete');
        }
      } else if (action === 'delete') deleteTask(restored);
      else if (action === 'toggle' && restored) toggleTask(restored, !task.done);
      else if (parentId) { /* The parent opens below. */ }
      else if (isNew) {
        // Point out the task the sheet just saved, now that the board is back in view.
        if (action === 'save' && restored && addedId) markAddedTasks([addedId], { saved: true });
        app.querySelector(addTaskSelector(restored?.dataset.listId ?? listId))?.focus({ preventScroll: true });
      } else restored?.querySelector(taskOpenSelector())?.focus({ preventScroll: true });
      if (!android && !historyBackPending) {
        // History may change again while the dialog is animating out.
        if (!fromHistory && window.history.state?.noticasTask === taskId) backFromScreen();
        else restoreTaskScreen();
      }
      // Open the parent after the history step above so Back from it returns to the board.
      if (parentId) {
        const parentCard = app.querySelector(`[data-task="${parentId}"]`);
        if (parentCard) {
          revealTask(parentCard);
          openTaskScreen(parentCard);
        }
      }
      sync?.wake();
      const addedTo = addedId && state.categories.flatMap(category => category.lists).find(list => list.id === activeListId);
      const addedCategory = addedElsewhere && state.categories.find(cat => cat.id === categoryId);
      if (addedTo && addedCategory && categoryId !== state.selectedId) {
        const message = p.taskAddedToCategory(addedElsewhere, addedTo.name, addedCategory.name);
        toasts.show({ message, timed: true, wrap: true });
        announce(message);
      } else if (moved && action !== 'delete') {
        // The move itself was announced when it happened.
        toasts.show({ message: p.taskMovedToCategory(movedList.name, state.categories.find(cat => cat.id === categoryId).name), timed: true, wrap: true });
      }
      onClosed?.(addedTo ? { listId: addedTo.id, listName: addedTo.name } : null);
    },
  });
  activeTaskScreen = { ...screen, taskId, trackHistoryAfterBack: historyBackPending && !fromHistory };
  if (keyboardRide) {
    rideKeyboard(taskScreen, taskScreen.querySelector('.task-screen-surface'), {
      signal: keyboardRide.signal, onLift: () => positionFullScreenDialog(taskScreen),
    });
  }
  positionFullScreenDialog(taskScreen);
  if (!android && !fromHistory && !historyBackPending) trackTaskHistory(taskId);
  refreshStatus();
  return true;
}

function restoreTaskScreen() {
  const taskId = window.history?.state?.noticasTask;
  if (taskId === activeTaskScreen?.taskId) return;
  if (activeTaskScreen) {
    if (!activeTaskScreen.close(undefined, { fromHistory: true }) && activeTaskScreen.isDraft) {
      // Keep the draft in history while its picker or discard prompt is handled.
      window.history.pushState({ ...window.history.state, noticasTask: activeTaskScreen.taskId }, '');
    }
    return;
  }
  if (!taskId || dialog.open || categoryManager.open) return;
  const category = state.categories.find(cat => cat.lists.some(list => list.tasks.some(task => task.id === taskId)));
  if (!category) return;
  selectCategory(category.id, () => {
    settleTaskStatus?.();
    const card = app.querySelector(`[data-task="${taskId}"]`);
    if (!card) return;
    revealTask(card);
    openTaskScreen(card, { fromHistory: true });
  });
}

function restoreScreenFromHistory() {
  const closedInApp = historyBackPending;
  historyBackPending = false;
  clearTimeout(overlayHistoryTimer);
  // A new editor can already be open when Back from the previous screen lands.
  if (closedInApp && activeTaskScreen?.trackHistoryAfterBack) {
    activeTaskScreen.trackHistoryAfterBack = false;
    trackTaskHistory(activeTaskScreen.taskId);
    return;
  }
  if (!closedInApp && !window.history.state?.noticasOverlay && hasBoardOverlay()) {
    closeMenu(false);
    closeTaskSearch();
    if (dialog.open) {
      if (!dialog.classList.contains('account-panel-dialog') || !goBackInDialog()) closeDialog();
    } else if (categoryManager.open) categoryManager.close();
  }
  restoreTaskScreen();
  if (hasBoardOverlay()) trackOverlayHistory();
}

function findTask(listId, taskId) {
  return current()?.lists.find(list => list.id === listId)?.tasks.find(item => item.id === taskId);
}

function reminderHint() {
  if (android) return '';
  if (notificationsUnsupported()) return 'This browser can’t show notifications, so reminders appear only on your tasks.';
  if (notificationsBlocked()) return 'Notifications are blocked for Noticas. Allow them in your browser’s site settings to get reminders.';
  if (reminderPush?.available) return '';
  return 'Reminders arrive while Noticas is open.';
}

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
    toasts.show({ message });
    announce(message);
  });
}

function openReminderPicker(card, trigger) {
  if (!card) return;
  activeInlineEdit?.();
  const { task: taskId, listId } = card.dataset;
  const task = findTask(listId, taskId);
  if (!task) return;
  showReminderPicker({
    trigger, title: task.title, reminder: task.reminder, hint: reminderHint(),
    save(reminder) {
      const focus = `[data-task="${taskId}"] ${reminder ? '.reminder-chip' : '[data-action="task.menu"]'}`;
      if (!dispatch({ type: 'task.reminder', listId, taskId, reminder }, {
        message: reminder ? 'Reminder set.' : 'Reminder removed.', focus,
      })) return false;
      reminderSaved(reminder);
      return true;
    },
    onClose() {
      if (!trigger.isConnected || !trigger.checkVisibility({ visibilityProperty: true })) app.querySelector(`[data-task="${taskId}"] .reminder-chip, [data-task="${taskId}"] input`)?.focus({ preventScroll: true });
    },
  });
}

function clearReminder(card) {
  if (!card) return;
  activeInlineEdit?.();
  const { task: taskId, listId } = card.dataset;
  if (!findTask(listId, taskId)?.reminder) return;
  dispatch({ type: 'task.reminder', listId, taskId, reminder: null }, {
    message: 'Reminder removed.', focus: `[data-task="${taskId}"] [data-action="task.menu"]`,
  });
}

function deleteTask(card) {
  if (!card) return;
  const { task: taskId, listId } = card.dataset;
  const list = current()?.lists.find(item => item.id === listId);
  const task = list?.tasks.find(item => item.id === taskId);
  if (!task) return;
  const banner = { message: p.deleted(task.title), undoAction: 'undo', deletedId: taskId };
  const remove = () => dispatch({ type: 'task.delete', listId, taskId }, { message: banner.message, banner, focus: '.toast-undo' });
  if (reduce.matches || !card.isConnected || !card.getClientRects().length) {
    if (remove() !== false) { pulse(); playSound('delete'); }
    return;
  }
  if (card.classList.contains('task-deleting')) return;
  pulse();
  playSound('delete');
  // The task, and any child tasks going with it, fade out and leave their space empty for a moment; then the tasks
  // below slide up into it. A task deleted from its menu keeps the menu's highlight, so it fades out as one row.
  // The class goes on before the menu closes, so the highlight never drops for a frame in between.
  if (card.classList.contains('task-menu-open')) card.classList.add('task-delete-held');
  closeMenu(false);
  const listElement = card.closest('.list');
  // The row that comes under a still pointer lights up only once the tasks have settled.
  listElement.classList.add('layout-settling');
  const cards = [card, ...taskChildren(list.tasks, taskId)
    .map(child => listElement.querySelector(`[data-task="${CSS.escape(child.id)}"]`))
    .filter(element => element?.getClientRects().length)];
  // Each row is swiped toward the end of the line as it fades, in step with the delete sound's whoosh.
  const swipe = getComputedStyle(card).direction === 'rtl' ? '-28px 0' : '28px 0';
  const fades = cards.map(element => {
    element.classList.add('task-deleting');
    element.inert = true;
    return element.animate({ opacity: [1, 0], translate: ['0 0', swipe] }, { ...taskDeleteFade, fill: 'forwards' });
  });
  const [fade] = fades;
  const restore = () => {
    listElement.classList.remove('layout-settling');
    for (const [index, element] of cards.entries()) {
      fades[index].cancel();
      element.inert = false;
      element.classList.remove('task-deleting', 'task-delete-held');
    }
  };
  fade.finished.then(() => setTimeout(() => {
    if (remove() === false) {
      if (card.isConnected) restore();
      return;
    }
    // The list was drawn again; keep hover off in the new one until its tasks finish sliding.
    const settled = app.querySelector(`[data-list="${CSS.escape(listId)}"]`);
    if (!settled) return;
    settled.classList.add('layout-settling');
    const slides = [...settled.querySelectorAll('[data-task],.completed-section')].flatMap(element => element.getAnimations());
    Promise.allSettled(slides.map(animation => animation.finished))
      .then(() => settled.classList.remove('layout-settling'));
  }, taskDeleteGap), restore);
}

function undo(banner) {
  if (!banner) return;
  const deleted = state.trash.find(entry => entry.entity.id === banner.deletedId);
  if (!deleted) return;
  if (!dispatch({ type: 'undo', deletedId: banner.deletedId }, { dismissBanner: banner })) return;
  pulse('confirm');
  playSound('undo');
  if (categoryManager.open) {
    if (deleted.kind === 'category') renderCategoryManager(deleted.entity.id, 'category.rename');
    else categoryManager.querySelector('[data-action="category.manage-close"]').focus();
    return;
  }
  const restored = deleted.kind === 'task' && document.querySelector(`[data-task="${deleted.entity.id}"]`);
  const closed = restored && restored.closest('.completed-section:not([open])');
  const restoredListFocus = deleted.kind === 'list' && (compactCategories() ? listTab(deleted.entity.id)
    : document.querySelector(listMenuSelector(deleted.entity.id)));
  const focus = deleted.kind === 'task' ? (closed ? closed.querySelector('summary') : restored?.querySelector('[data-field="title"]')) : restoredListFocus;
  if (deleted.kind === 'category') focusCategory();
  else if (focus) focus.focus({ preventScroll: compactCategories() && deleted.kind === 'list' });
}
document.addEventListener('contextmenu', event => {
  const tab = event.target.closest('.category-tab');
  if (!tab || event.defaultPrevented || event.pointerType === 'touch' || dragController?.isDragging()) return;
  event.preventDefault();
  showMenu('category', tab.dataset.id, tab, { x: event.clientX, y: event.clientY });
});
document.addEventListener('click', event => {
  const target = event.target.closest('[data-action]');
  if (dialog.open) trackOverlayHistory();
  if (!event.target.closest('.task-search,#task-search-screen,[data-action="search"]')) closeTaskSearch(false);
  if (menu && target !== menu.trigger && !menu.element.contains(event.target)) closeMenu(false);
  if (!target) {
    if (!event.target.closest('a, button, input, label, textarea')) {
      const card = event.target.closest('[data-task]');
      if (narrow.matches) openTaskScreen(card);
      else {
        const title = card?.querySelector('[data-field="title"]');
        if (title) editTaskField(title);
      }
    }
    return;
  }
  dragController?.cancel();
  if (categoryManager.open) categoryManagerDrag?.cancel();
  const action = target.dataset.action;
  const id = target.dataset.id;
  const task = target.closest('[data-task]');
  switch (action) {
    case 'search':
      if (!closeTaskSearch()) showTaskSearch(target);
      break;
    case 'search.close': closeTaskSearch(); break;
    case 'search.open': openSearchResult(target.dataset); break;
    case 'search.use-recent': useRecentSearch(target); break;
    case 'search.remove-recent':
    case 'search.clear-recent': deleteRecentSearch(target); break;
    case 'category.picker': showMenu('category-picker', null, target); break;
    case 'category.select': selectCategory(id, undefined, {
      promote: !compactCategories() && Boolean(target.closest('.category-picker-menu')),
    }); break;
    case 'category.add':
      toasts.dismissUndo();
      categoryNameDialog(null, target);
      break;
    case 'category.manage': manageCategories(); break;
    case 'category.manage-close': categoryManager.close(); break;
    case 'category.rename': categoryNameDialog(id, target); break;
    case 'board.scroll': boardNavigation?.handleClick(event, target); break;
    case 'list.select': showList(id, { animate: true }); break;
    case 'list.add':
      toasts.dismissUndo();
      addList(target);
      break;
    case 'list.rename': editListTitle(id); break;
    case 'list.reorder': openListReorder(menu.trigger); break;
    case 'list.undo-move': undoListMove(toasts.forTarget(target)); break;
    case 'list.menu': {
      // The phone's List options button follows the list on screen.
      if (target.closest('.list-navigation')) target.dataset.id = visibleListId() ?? '';
      if (target.dataset.id) showMenu('list', target.dataset.id, target);
      break;
    }
    case 'list.set-sort': dispatch({ type: 'list.sort', listId: id, sortOrder: target.dataset.sortOrder },
      { focus: listMenuSelector(id) }); break;
    case 'list.move-picker': showMenu('category-picker', id, menu.trigger); break;
    case 'list.move-to-category': moveListToCategory(target.dataset.listId, id); break;
    case 'category.delete': removeEntity('category', id, target); break;
    case 'list.delete': removeEntity('list', id); break;
    case 'list.delete-completed': deleteCompletedTasks(id); break;
    case 'task.add': {
      toasts.dismissUndo();
      if (isAndroid || narrow.matches || phoneLandscape.matches) openTaskScreen(null, { addButton: target });
      else if (id) addTask(id);
      break;
    }
    case 'task.menu':
    case 'task.screen-menu': showMenu('task', null, target); break;
    case 'task.delete':
      if (menu?.trigger.closest('#task-screen')) {
        closeMenu();
        activeTaskScreen?.close('delete');
      } else deleteTask(menu?.trigger.closest('[data-task]'));
      break;
    case 'task.open': openTaskScreen(task); break;
    case 'task.reminder': openReminderPicker(task, target); break;
    case 'task.reminder-clear': clearReminder(task); break;
    case 'task.inline': editTaskField(target); break;
    case 'task.toggle': toggleTask(task, target.checked); break;
    case 'undo': undo(toasts.forTarget(target)); break;
    case 'toast.close': toasts.dismiss(toasts.forTarget(target)); break;
    case 'backup.export':
      activeInlineEdit?.();
      backups.exportWorkspace(state);
      break;
    case 'backup.restore':
      activeInlineEdit?.();
      backups.showRestore(account.email);
      break;
    case 'backup.googleTasks':
      activeInlineEdit?.();
      backups.showGoogleTasks();
      break;
    case 'settings.backups': showBackups(); break;
    case 'settings.about':
      openSettingsPanel(action, aboutHTML({ headerBack: true }));
      focusSettingsRow();
      break;
    case 'settings.appearance':
      openSettingsPanel(action, appearanceHTML());
      attachThemePicker(dialog);
      focusSettingsRow();
      break;
    case 'notificationPrompt.enable':
      hideNotificationPrompt();
      askForNotifications();
      break;
    case 'notificationPrompt.dismiss':
      hideNotificationPrompt();
      announce('Dismissed. Noticas asks again when you set a reminder in this browser.');
      break;
    case 'recoveryReminder.dismiss':
      dismissRecoveryReminder(account.id);
      hideRecoveryReminder();
      announce('Reminder dismissed. You can create a recovery code anytime in Settings, Account.');
      break;
    case 'recoveryReminder.create':
      // Opening the code settings counts as acting on the reminder; it returns next start if no code was saved.
      hideRecoveryReminder();
      // Falls through to open Recovery code.
    case 'account.recoveryCode':
      void showRecoveryCodeSettings({
        dialog, client: account.client, owner: account.id,
        open: content => openAccountDetails(action, content),
      });
      break;
    case 'backup.recovery':
      showRecoveryCopies({ sync, dialog, download: backups.download,
        open: content => openBackupsPanel(action, content),
        confirm: content => openSettingsSurface(content, 'forward'),
        restore: content => openSettingsSurface(content, 'back'),
      });
      break;
    case 'sync':
      activeInlineEdit?.();
      showSyncDialog({
        sync, workspace: state, dialog, close: closeDialog, download: backups.download,
        open: content => openDialog(content, target),
      });
      break;
    case 'settings': settings(); break;
    case 'account.menu': showAccountMenu(); break;
    case 'account.changePassword':
    case 'account.changeEmail':
      (action === 'account.changePassword' ? showChangePassword : showChangeEmail)({
        open: content => { openAccountDetails(action, content); return dialog; },
        setPending: pending => { accountActionPending = pending; },
        done: message => { showAccountMenu(action); announce(message); },
      });
      break;
    case 'account.signOut': confirmSignOut(); break;
    case 'account.delete': confirmDeleteAccount(); break;
    case 'dialog.close': dismissDialog(); break;
    case 'dialog.keep': dialog.querySelector('.discard-prompt')?.remove(); dialog.querySelector('input,textarea')?.focus(); break;
    case 'dialog.discard': closeDialog(true); break;
    case 'workspace.reload': location.reload(); break;
    case 'retry': persist(); announce(storageError || t.saved); break;
  }
});
function canUseBoardArrowKeys() {
  return !narrow.matches && !menu && !dialog.open && !categoryManager.open && !taskScreen.open && !searchScreen.open
    && !dragController?.isDragging()
    && !document.activeElement?.matches(`.category-tab:is(${keyboardFocus})`);
}

document.addEventListener('keydown', event => {
  if (dialog.open) trackOverlayHistory();
  if (!event.defaultPrevented && !event.isComposing && !event.altKey && !event.shiftKey
      && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k'
      && !dialog.open && !categoryManager.open && !taskScreen.open && !dragController?.isDragging()) {
    const trigger = app.querySelector('[data-action="search"]');
    if (!trigger || trigger.inert) return;
    event.preventDefault();
    const search = activeSearch();
    if (search) search.querySelector('input').focus({ preventScroll: true });
    else showTaskSearch(trigger);
    return;
  }
  if (event.key === 'Escape' && !event.isComposing && closeTaskSearch()) {
    event.preventDefault();
    return;
  }
  if (dialog.open && dialog.contains(event.target) && (event.ctrlKey || event.metaKey) && event.key === 'Enter') {
    event.preventDefault();
    dialog.querySelector('form')?.requestSubmit();
  }
  if (!dialog.open && !dragController?.isDragging() && event.target.matches('.category-tab')
      && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
    event.preventDefault();
    showMenu('category', event.target.dataset.id, event.target);
  } else if (menu) {
    const items = [...menu.element.querySelectorAll('button:not(:disabled)')]; const index = items.indexOf(document.activeElement);
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault(); items[event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
    } else if (event.key === 'Escape' || event.key === 'Tab') { if (event.key === 'Escape') event.preventDefault(); closeMenu(); }
  } else if (!dialog.open && event.target.matches('.category-tab')
      && (['Home', 'End'].includes(event.key)
        || (['ArrowLeft', 'ArrowRight'].includes(event.key) && event.target.matches(keyboardFocus)))) {
    event.preventDefault();
    const tabs = categoryOverflow.visible;
    const index = tabs.indexOf(event.target);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    selectCategory(tabs[next].dataset.id);
  } else if (canUseBoardArrowKeys()) {
    boardNavigation?.handleKey(event);
  }
});
dismissOnBackdrop(dialog, dismissDialog, () => dialog.querySelector(':scope > :is(.compact-dialog,.list-reorder)'));
dismissOnBackdrop(categoryManager, () => categoryManager.close());
searchScreen.addEventListener('cancel', event => {
  event.preventDefault();
  closeTaskSearch();
});
dialog.addEventListener('cancel', event => {
  event.preventDefault();
  if (!dialog.classList.contains('account-panel-dialog') || !goBackInDialog()) dismissDialog();
});
categoryManager.addEventListener('close', () => {
  if (categoryManager.open) return;
  toasts.render();
  if (categoryManager.contains(dialogReturn)) return;
  categoryManagerDrag?.cancel();
  categoryManagerDrag = null;
  categoryPickerTrigger()?.focus({ preventScroll: true });
});
for (const surface of [dialog, categoryManager]) surface.addEventListener('close', releaseOverlayHistory);
function saveOpenEdits() {
  activeInlineEdit?.();
  const taskSaved = activeTaskScreen?.save() ?? true;
  return !activeInlineEdit && taskSaved;
}
window.addEventListener('pagehide', saveOpenEdits);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) return;
  if (android || narrow.matches) saveOpenEdits();
  else activeTaskScreen?.save();
});
window.addEventListener('resize', () => {
  cancelDialogMotion();
  settleBoardExit?.();
  boardNavigation?.cancel();
  listNavigation?.cancel();
  dragController?.cancel();
  categoryManagerDrag?.cancel();
  listReorderDrag?.cancel();
  const hadCategoryPicker = menu?.trigger.matches('#active-category, #desktop-category-picker');
  closeMenu(false, { animate: false });
  categoryOverflow?.resize();
  labelCategoryPanel();
  if (hadCategoryPicker) categoryPickerTrigger()?.focus({ preventScroll: true });
  if (listNavigation) restoreActiveList(state.selectedId, app.querySelector('.list-tab[aria-current]')?.dataset.id);
  repositionAccountPanel();
});
function repositionAccountPanel() {
  if (dialog.open && dialog.classList.contains('account-panel-dialog')) positionAccountPanel(dialog, settingsTrigger());
}
window.addEventListener('resize', positionFullScreenDialogs);
window.visualViewport?.addEventListener('resize', positionFullScreenDialogs);
window.visualViewport?.addEventListener('scroll', positionFullScreenDialogs);
window.visualViewport?.addEventListener('resize', repositionAccountPanel);
window.visualViewport?.addEventListener('scroll', repositionAccountPanel);
reduce.addEventListener?.('change', cancelDialogMotion);
document.addEventListener('scroll', event => {
  if (event.target.matches?.('.list > .list-body')) updateListScroll(event.target);
  if (menu && !menu.element.contains(event.target)) closeMenu(false, { animate: false });
}, true);
document.addEventListener('noticas-themechange', () => updateSettingsTheme(dialog));
// Another tab saved the workspace after this one last read it.
function behindOtherTab() {
  return (storageError || sync?.error) === STORAGE_CONFLICT;
}
// Edits are refused only when this tab can't take up the other tab's save and must be reloaded.
function tabIsStale() {
  return behindOtherTab() && otherTabUnreadable;
}
// Replaces this tab's copy with the one another tab saved, keeping the category this tab shows.
// Returns false, and leaves the reload notice, when that copy can't be read.
function takeOtherTabWorkspace() {
  let workspace;
  if (sync) workspace = sync.adopt() ? sync.workspace : null;
  else {
    const fresh = load(storage);
    if (!fresh.error && !fresh.fresh) {
      loaded.raw = fresh.raw;
      loaded.readOnly = false;
      workspace = fresh.state;
    }
  }
  if (!workspace) {
    otherTabUnreadable = true;
    refreshStatus();
    announce(STORAGE_CONFLICT);
    return false;
  }
  if (storageError === STORAGE_CONFLICT) storageError = '';
  if (workspace.selectedId !== state.selectedId && workspace.categories.some(category => category.id === state.selectedId)) {
    workspace = { ...workspace, selectedId: state.selectedId };
  }
  state = workspace;
  return true;
}
// The other tab's save is shown once nothing here is open or being moved, like changes from another device.
function catchUpWithOtherTab() {
  catchUpTimer = null;
  if (!behindOtherTab() && !boardBehind) return;
  if (behindOtherTab() && otherTabUnreadable) return;
  if (!canApplySync() || !interactionSettled()) {
    scheduleCatchUp(otherTabRetry);
    return;
  }
  if (boardBehind && !behindOtherTab()) {
    boardBehind = false;
    renderApp();
    return;
  }
  const previous = state;
  if (!takeOtherTabWorkspace()) return;
  boardBehind = false;
  const workspace = state;
  state = previous;
  applyWorkspace(workspace);
  refreshStatus();
}
function scheduleCatchUp(delay = 0) {
  if (catchUpTimer === null) catchUpTimer = setTimeout(catchUpWithOtherTab, delay);
}
// A blocked edit points at the reload banner instead of failing silently.
let lastStaleNotice = 0;
function nudgeStaleWarning() {
  for (const warning of document.querySelectorAll('.storage-warning.can-reload:not([hidden])')) {
    warning.classList.remove('nudge');
    void warning.offsetWidth;
    warning.classList.add('nudge');
  }
  const now = Date.now();
  if (now - lastStaleNotice < 2000) return;
  lastStaleNotice = now;
  announce(t.reloadToEdit);
}
attachStaleTabGuard({ isStale: tabIsStale, onBlocked: nudgeStaleWarning });
window.addEventListener('storage', event => {
  if (event.storageArea !== storage) return;
  if (event.key !== null && event.key !== (sync?.storageKey ?? STORAGE_KEY)) return;
  // Nothing is written here until this tab has taken up the other tab's save.
  otherTabUnreadable = false;
  if (sync) sync.stale();
  else loaded.readOnly = true;
  storageError = STORAGE_CONFLICT;
  refreshStatus();
});
renderApp();
if (loaded?.fresh) persist();
if (!android) {
  window.addEventListener('popstate', restoreScreenFromHistory);
  restoreTaskScreen();
}
if (sync) {
  account.prepareToLeave = () => {
    if (!saveOpenEdits()) return false;
    if (state !== sync.workspace) persist();
    return state === sync.workspace;
  };
  // Reminders belong to the account, so a signed-out device stops showing them.
  account.closeWorkspace = () => { saveOpenEdits(); sync.stop(); android?.scheduleReminders([]); android?.setShareTargets([]); void reminderPush?.stop(); };
  account.beforeSignOut = () => reminderPush?.stop();
  sync.start();
  android?.readyForRefresh((x, y) => {
    if (!canApplySync() || searchScreen.open || (window.visualViewport?.scale ?? 1) !== 1) return false;
    const target = document.elementFromPoint(x, y);
    if (!target?.closest('#app') || target.closest('textarea,input:not([type="checkbox"]),[contenteditable]')) return false;
    return (target.closest('.list-body')?.scrollTop ?? 0) < 1;
  }, refreshAndroidWorkspace);
  for (const event of ['online', 'offline']) window.addEventListener(event, () => {
    refreshSyncStatus();
    sync.wake();
  });
  for (const modal of [dialog, categoryManager]) modal.addEventListener('close', () => sync.wake());
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    showNextSyncCheck = true;
    sync.wake();
  });
  for (const type of ['pointerdown', 'wheel', 'touchmove', 'keydown']) {
    window.addEventListener(type, () => { lastInteraction = performance.now(); }, { capture: true, passive: true });
  }
  setInterval(() => { if (!document.hidden) sync.wake(); }, 20000);
  void checkRecoveryReminder({ client: account.client, owner: account.id }).then(due => {
    showingRecoveryReminder = due;
    refreshRecoveryReminder();
    refreshNotificationPrompt();
  });
}

if (android) window.noticasBack = () => {
  if (reminderPickerOpen()) closeReminderPicker();
  else if (dragController?.isDragging()) dragController.cancel();
  else if (categoryManagerDrag?.isDragging()) categoryManagerDrag.cancel();
  else if (listReorderDrag?.isDragging()) listReorderDrag.cancel();
  else if (dialog.open) {
    if (!goBackInDialog()) dismissDialog();
  } else if (categoryManager.open) categoryManager.close();
  else if (menu) closeMenu();
  else if (activeTaskScreen) activeTaskScreen.back();
  else if (activeInlineEdit) activeInlineEdit({ focus: true });
  else return closeTaskSearch();
  return true;
};

startReminderAlerts({ schedule: android?.scheduleReminders, due: () => { refreshReminderChips(app); markOverdueReminders(); }, pushDelivers: () => Boolean(reminderPush?.receiving) });
updateReminderAlerts(state);
updateShareTargets(state);

android?.readyForShares(showSharedTask);
if (!android && account.id && 'caches' in window && 'locks' in navigator) {
  const receiveShare = () => receiveWebShare(showSharedTask, () => {
    const message = 'Share unavailable. Share the text or link again to add it to Noticas.';
    toasts.show({ message });
    announce(message);
  });
  window.addEventListener('hashchange', receiveShare);
  receiveShare();
}

// Android passes the list a share was sent to when it is picked from the share sheet's list shortcuts.
function showSharedTask(text, finishShare, { listId } = {}) {
  const activeDialog = [dialog, categoryManager, taskScreen, searchScreen].find(surface => surface.open);
  if (activeDialog) {
    activeDialog.addEventListener('close', () => showSharedTask(text, finishShare, { listId }), { once: true });
    return;
  }
  activeInlineEdit?.();
  // Shared text goes to the list it was shared to, the list on screen, or the first category with a list.
  const destination = state.categories.find(category => category.lists.some(list => list.id === listId))
    ?? (current()?.lists.length ? current() : state.categories.find(category => category.lists.length));
  if (destination && destination.id !== state.selectedId) selectCategory(destination.id);
  const prefill = { ...sharedTask(text), listId };
  if (!openTaskScreen(null, {
    prefill,
    onClosed(added) {
      if (added) rememberShareList(added.listId);
      finishShare(added);
    },
  })) finishShare(null);
}

// Android's share sheet offers the lists shared to most recently, then the first lists of each category.
function recentShareLists() {
  try { return JSON.parse(storage.getItem('noticas.share-lists')) ?? []; } catch { return []; }
}
function rememberShareList(listId) {
  const recent = [listId, ...recentShareLists().filter(id => id !== listId)].slice(0, 8);
  try { storage.setItem('noticas.share-lists', JSON.stringify(recent)); } catch { /* Keep the previous order. */ }
  updateShareTargets(state);
}
function updateShareTargets(workspace) {
  if (!android) return;
  const lists = workspace.categories.flatMap(category => category.lists.map(list => ({ id: list.id, name: list.name, category: category.name })));
  const byId = new Map(lists.map(list => [list.id, list]));
  const firstLists = workspace.categories.map(category => category.lists[0]?.id).filter(Boolean);
  const ids = [...new Set([...recentShareLists().filter(id => byId.has(id)), ...firstLists, ...lists.map(list => list.id)])].slice(0, 4);
  const duplicate = name => lists.filter(list => list.name === name).length > 1;
  android.setShareTargets(ids.map(id => {
    const { name, category } = byId.get(id);
    return { id, label: duplicate(name) ? `${category} › ${name}` : name, longLabel: `${name} · ${category}` };
  }));
}
