import {
  transition, completedTasks, groupTasks, isSortedList, sortOrderOf, sortedTaskGroups, taskChildren, previewTaskGroupMove, uid, load, save, STORAGE_CONFLICT, STORAGE_KEY, createSync, createRealtimeWake,
  CATEGORY_NAME_LIMIT, LIST_NAME_LIMIT, TITLE_LIMIT, WorkspaceLimitError, hasListTitleText, importGoogleKeep, importGoogleTasks, isNote, itemCounts, itemName, listTabLabel, newTaskTitle, prepareGoogleKeepImages,
  createImageFiles, hasImages, IMAGE_NEARLY_FULL_BYTES, IMAGE_QUOTA_BYTES, MAX_IMAGE_FILES, MAX_IMAGES_PER_ITEM, workspaceFill, workspaceSpace, WORKSPACE_NEARLY_FULL,
  archivedCategories, archivedLists, isArchivedCategory, isArchivedList, shownCategories,
  createSharedLists, deviceKey, isSharedList, isSharedCategory, inSharedCategory, listFromCopy, ownWorkspace, parseBackup, restoredWorkspace, sharedListsForBackup, withBackupSharedLists, isReminderDate, isReminderTime, nextReminder,
} from './core.js';
import { createRecordStore } from './list-records.js';
import { LISTS_PER_CATEGORY, accountSharedCategories, accountSharedLists, clearSharedLists, moveWithoutRoom, ownedUnseen, sharedListChoices, takeOverUnderWay } from './category-delete.js';
import { ensureAccountKeyPairs, readRecoveryEnvelope } from './account-keys.js';
import { accountDeleteSharedHTML, categoryDeleteOnlyHTML, categoryDeleteSharedHTML, categoryDeletedHTML, categoryHandOverScope, categoryInviteAnswer, categoryLeaveHTML, categoryListDeleteHTML, clashReviewHTML, listDeleteOwnedHTML, listLeaveHTML, shareCategoryDialogHTML, shareDeleteHTML, shareDialogHTML, sharingError } from './sharing.js';
import { copy as t, phrases as p, escapeHTML as e } from './text.js';
import {
  attachCheckboxTool, checkboxToolHTML, button, iconButton, compactDialogHTML, showCheckboxTool, taskHTML, taskDraftHTML, taskToggleLabel, workspaceHTML, listHTML, completedCards, COMPLETED_BATCH,
  categoryPanelHTML, firstTaskHint, resizeTaskInput, showTaskTitleRequired,
  storageWarningHTML, reorderHandleHTML, watchUntitledDraftUnload, workspaceLimitHTML, categoryIconHTML,
} from './view.js';
import { icon } from './icons.js';
import { askToDiscardDraft, draftDiscardOpen } from './draft-discard.js';
import { hasCompleted, limitMessage, partialMoveMessage, trashGaveWay } from './limit-messages.js';
import { CATEGORY_ICONS, categoryIcon, hasOwnCategoryIcon, suggestCategoryIcon } from './category-icons.js';
import { showTaskScreen } from './task-screen.js';
import { showNoteScreen } from './note-screen.js';
import { cardPageSettled } from './card-page-motion.js';
import { animateAccountPanelNavigation, confirmOver, dismissOnBackdrop, positionFullScreenDialog, snapshotAccountPanel } from './dialogs.js';
import { createUndoHistory } from './undo-history.js';
import { createTaskSearch } from './task-search.js';
import {
  createInlineEditing, foldSavedReminderRow, reminderToolHTML, renderReminderButton, updateTaskLabels, watchInlineEdit,
} from './inline-edit.js';
import { rideKeyboard } from './keyboard-sheet.js';
import { attachBoardNavigation, attachListNavigation } from './list-navigation.js';
import { attachSheetSwipe } from './sheet-swipe.js';
import {
  captureListScroll, observeListPadding, prepareCompletedToggle, restoreListScroll, syncCompletedToggle, updateListScroll,
} from './list-scroll.js';
import { attachCategoryBar } from './category-bar.js';
import { setSidebarCollapsed, sidebarCollapsed } from './sidebar.js';
import { attachSidebarResize, syncSidebarResize } from './sidebar-resize.js';
import { createCategoryDialogPosition, syncCategoryManagerActions } from './category-dialog-position.js';
import { attachTooltips } from './tooltips.js';
import { focusQuietly, focusSubtaskInput, keyboardFocus, syncPromptValue } from './focus.js';
import { animateListReturn, attachCategoryDrag, attachListDrag, attachListReorderDrag, attachListTabDrag, attachTabDrag, prepareListFlight } from './drag.js';
import { blinkCategory } from './category-carry.js';
import { attachTaskDrag } from './task-drag.js';
import { CLEARED_LENGTH, CLEARED_PAUSE, SHARE_INVITE_DELAY_MS, playSound, primeSounds, setSoundsEnabled, soundPromptDue } from './sounds.js';
import {
  animateClosedInlineDetails, animateTaskRows, captureListTabs, collapseInlinePanel, inlineDetailsLayout, listFadeDuration,
  listSlideTiming, reduce, slideListTabs, taskDeleteAfterPage, taskDeleteFade, taskDeleteGap, taskDeleteSlide, taskMoveTiming,
} from './board-motion.js';
import { captureNoteCard, captureNoteField, glideNoteIntoCard, glideNoteIntoField, glideTextAcross } from './note-motion.js';
import { captureConvertingCard, conversionTiming, morphConvertedCard } from './conversion-motion.js';
import { workspaceChanges } from './sync-changes.js';
import { animateSyncChanges, captureSyncLayout } from './sync-motion.js';
import { account, signOutPrompt } from './account.js';
import { fieldProblem, passwordField, prepareAccountForm } from './password-field.js';
import { showRecoveryCopies, showSyncDialog } from './sync-dialog.js';
import { showRecoveryCodeSettings } from './recovery-code-settings.js';
import { checkRecoveryReminder, dismissRecoveryReminder } from './recovery-reminder.js';
import { accountNameFieldHTML, showAccountName, showChangeEmail, showChangePassword } from './credential-settings.js';
import { shareListId, sharedTask } from './shared-task.js';
import { receiveWebShare } from './web-share.js';
import { isAndroid, phoneLayout } from './platform.js';
import { accountMenuHTML, backupsHTML, blockedPeopleHTML, storagePageHTML, dateTimeHTML, imageUsageText, positionAccountPanel, settingsHTML, sidebarOf, storageSummary, appearanceHTML, attachThemePicker, attachWeekStartPicker, attachTimeFormatPicker, updateSettingsTheme } from './settings.js';
import { applyCategoryListWidth, listWidthChoice, listWidthChoices, selectListWidth } from './list-width.js';
import { aboutHTML, aboutWhatsNewHTML } from './about.js';
import { trashEntryDetails, shownTrash, trashHTML } from './trash.js';
import { attachBullets, showBullets } from './bullets.js';
import { count, createBackups } from './backups.js';
import { createToasts } from './toasts.js';
import { closeReminderPicker, reminderPickerOpen, setReminderPickerHaptics, showReminderPicker } from './reminder-picker.js';
import { formatReminder, isOverdue, refreshReminderChips } from './reminder-format.js';
import { attachStaleTabGuard } from './stale-tab-guard.js';
import { dismissNotificationPrompt, notificationPromptDue, notificationsBlocked, notificationsUnsupported, requestReminderPermission, startReminderAlerts, takeReminderActions, updateReminderAlerts } from './reminder-alerts.js';
import { createReminderPush, webPushSupported } from './reminder-push.js';
import { createImageLibrary, recoveryImages } from './image-library.js';
import { shrinkImage } from './image-shrink.js';
import {
  addImageFiles, choosingImages, closeImageSourceMenu, closeImageViewer, draggingFiles, imageAddHTML, imageFiles, imagesHTML, imagesToPrepare, imageViewerOpen, markImageDrop, pickImages, showImageViewer, showImages,
} from './image-views.js';
import { closeImageEditor } from './image-editor.js';
import { lookForRelease, noteQuietReload, onRelease, quietReloadAllowed, releaseReady, releasesWatched } from './release-update.js';
import { androidUpdate, checkAndroidRelease, onAndroidUpdate } from './android-update.js';
import { createBannerMotion, pulseBanner, slideOut } from './banner-motion.js';
import { changes } from './changelog.js';
import { changesHTML, markChangesSeen, unseenChanges } from './whats-new.js';
import { ease, easeMove, prefersReducedMotion } from './motion.js';
import { watchPointerTypes } from './mouse-hover.js';

const android = isAndroid ? await import('./android-platform.js') : null;

let storage;
try { storage = window.localStorage; } catch { storage = { getItem() { throw new Error(); } }; }
const listPreferencePrefix = account.id ? `noticas.account.${account.id}.active-list.` : 'noticas.active-list.';
const activeLists = new Map();
const canApplySync = () => !activeInlineEdit && !menu && !taskSearch.active() && !taskSearch.closing() && !searchScreen.open
  && !dialog.open && !categoryManager.open && !taskScreen?.open && !noteScreen?.open && !dragController?.isDragging() && !reminderPickerOpen();
// Whether the board shows the reminder to create a recovery code. It is checked once per app start.
let showingRecoveryReminder = false;
// Whether the board shows the loading status while a newly signed-in device waits for its lists.
let showingLoading = false;
// How many pictures wait to be uploaded, as the image library last counted them.
let waitingImages = 0;
const sync = account.client ? createSync({
  storage, owner: account.id, client: account.client, verifySession: account.verifySession,
  canApply: () => canApplySync() && interactionSettled(),
  // The board is the workspace with its shared lists filled in.
  applyWorkspace: workspace => applyWorkspace(shared.board(workspace)),
  beforeMerge: (base, mine, theirs) => shared.beforeMerge(base, mine, theirs),
  // What moved into a shared list is saved there before it leaves the workspace.
  canUpload: () => shared.canUploadWorkspace(),
  checking: showSyncCheck,
  changed() {
    refreshStatus();
    // Reminders on shared tasks are the person's own, so the schedule is made from the board.
    reminderPush?.synced(sync.syncedRevision, shared.peek(sync.workspace));
  },
  uploaded: change => reminderPush?.uploaded({ ...change, workspace: shared.peek(change.workspace) }),
  // With the cloud's workspace in hand, files no note or task refers to any more can go.
  // An upload that failed earlier is tried again first, and images this device could not fetch are tried again.
  settled: workspace => {
    void images.upload().then(() => images.collect(workspace)).then(collectSharedImages).catch(() => { /* Checked again at the next sync. */ });
    imageViews.refresh();
    void checkShareInvites();
  },
}) : null;
// The account's two key pairs, opened with the workspace key. An account that lacks one is given it here, the
// first time a device with sharing unlocks it, so that others can share with it.
let accountKeysRequest = null;
function accountKeys(context) {
  if (!accountKeysRequest) {
    const request = (async () => {
      const key = context?.key ?? await deviceKey(account.id);
      if (!key) throw new Error('This device holds no key for the account.');
      const { data } = await account.client.auth.getSession();
      return ensureAccountKeyPairs(account.client, data?.session?.user, key);
    })();
    accountKeysRequest = request;
    request.catch(() => { if (accountKeysRequest === request) accountKeysRequest = null; });
  }
  return accountKeysRequest;
}
// The shared lists on the board. Each is a container of its own beside the workspace; see core's shared-lists.js.
const shared = sync ? createSharedLists({
  sync, client: account.client, owner: account.id, store: createRecordStore(account.id), accountKeys,
  changed: sharedListsChanged, notice: sharedListNotice,
  // A shared list's pictures are files in the list's own folder.
  images: {
    copy: (items, sharedId) => images.copy(items, sharedId), queue: (items, sharedId, from) => images.queue(items, sharedId, from),
    take: (items, sharedId, options) => images.take(items, sharedId, options),
    empty: sharedId => images.empty(sharedId), ready: sharedId => images.ready(sharedId),
  },
}) : null;
// Every signed-in device publishes reminders for web push. Android shows its own, so only browsers receive them.
const reminderPush = sync ? createReminderPush({ client: account.client, owner: account.id, receive: !android && webPushSupported() }) : null;
const loaded = sync ? null : load(storage);
let state = shared ? shared.board() : loaded.state;
// Images are files beside the workspace: kept on this device, and uploaded encrypted when there is an account.
const images = createImageLibrary({
  owner: account.id || 'local', files: account.client ? createImageFiles({ client: account.client, owner: account.id }) : null,
  listFiles: account.client ? sharedId => createImageFiles({ client: account.client, owner: account.id, folder: sharedId }) : null,
  workspace: () => state, storage, kept: () => recoveryImages(recoveryCopies.recoveries()), full: ofSharedList => showActionError(ofSharedList ? t.imagesFullShared : t.imagesFull),
  nearlyFull: used => {
    const message = p.imagesNearlyFull(used, IMAGE_QUOTA_BYTES);
    toasts.show({ message, wrap: true, inCategoryManager: categoryManager.open });
    announce(message);
  },
  // Pictures waiting to go up keep the offline notice up, like changes that haven't synced.
  waitingChanged: () => {
    waitingImages = images.waiting();
    refreshSyncStatus();
    // A shared list waits for the pictures of what moved into it.
    if (!waitingImages && sync?.hasPendingChanges) sync.wake(700);
  },
});
const imageViews = showImages(images);
let storageError = sync?.error || loaded?.error || '';
// When another tab saves, this tab takes up that save in place. These track a save it couldn't read,
// a board drawn from an older copy while an edit was open, and the pending check.
let otherTabUnreadable = false;
let boardBehind = false;
// A shared list changed underneath the board: the state is taken again before the next edit, and drawn once
// nothing is open. Until the app has started, there is no board to redraw.
let sharedBehind = false;
let appStarted = false;
// The lists others have shared with this account that it has not answered, and when they were last asked for.
let shareOffers = [];
let shareOffersChecked = -Infinity;
let shareOfferBusy = false;
// What answering an invite did, shown in the invite banner for a moment before the next invite or nothing.
// `sharedId` is the list's, for its Show button once it is on the board.
/** @type {{ message: string, sharedId: string | null, accepted: boolean } | null} */
let shareAnswer = null;
let shareAnswerTimer = 0;
// Whether the person is on the invite banner with the keyboard. A redraw of the board replaces the banner and drops
// its focus, so this is kept apart from the element, and only moving focus elsewhere clears it.
let shareInviteFocused = false;
document.addEventListener('focusin', event => {
  const target = /** @type {Element} */ (event.target);
  // Focus left there by a click doesn't count: the answer moves on for someone using the mouse.
  shareInviteFocused = Boolean(target?.closest?.('#share-invite')) && target.matches(':focus-visible');
});
let catchUpTimer = null;
const otherTabRetry = 400;
let menu = null;
let menuExit = null;
const listArrivals = new Map();
// When the person last pressed, scrolled or typed. A sync waits until they pause, so rows never move under a tap.
let lastInteraction = -Infinity;
let interactionWake = null;
const interactionPause = 450;
// Until when a completed or reopened task is still on its way, held in place through its tick and a cleared list's
// celebration, then moving. Changes from another device or a shared list wait for it too: drawing the board again
// would cut it short.
let taskMotionUntil = -Infinity;
// The first check after opening or returning to Noticas shows a progress line when the cloud is slow to answer.
let showNextSyncCheck = false;
const RESUME_SYNC_COOLDOWN_MS = 15_000;
let syncCheckDelay = null;
let dialogReturn = null;
let dialogMotion = [];
let categoryManagerMotion = [];
let dialogDirty = () => false;
let settingsScrollTop = 0;
let accountActionPending = false;
let dragController;
let categoryDrag;
let boardNavigation;
let listNavigation;
let listPadding;
let categoryBar;
let settleBoardExit;
let settleListReturn;
let settleTaskStatus;
let categoryManagerDrag;
let listReorderDrag;
let activeInlineEdit = null;
let activeTaskScreen = null;
let historyBackPending = false;
let overlayHistoryTimer;
// The lists whose Completed section is open, each with how many completed tasks it shows.
const expandedCompleted = new Map();
const narrow = matchMedia(phoneLayout);
watchPointerTypes();
// Phones add from one floating button for the list on screen instead of each list's header.
const addTaskSelector = listId => narrow.matches ? '.add-task-fab' : `[data-list="${listId}"] .task-add-button`;
const listMenuSelector = listId => narrow.matches
  ? `.list-tab[data-id="${listId}"]`
  : `[data-list="${listId}"] [data-action="list.menu"]`;
const visibleListId = () => app.querySelector('.list-tab[aria-current]')?.dataset.id;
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
  picture: image => images.picture(image),
  planGoogleTasks: lists => importGoogleTasks(state, lists),
  importGoogleTasks: addGoogleTasks,
  planGoogleKeep: parsed => importGoogleKeep(state, parsed),
  importGoogleKeep: addGoogleKeep,
});
const categoryManager = document.querySelector('#category-manager');
// Mirror dialog state on <body> so styles avoid `body:has(dialog[open])`, which makes Chrome
// restyle and lay out the whole page whenever any element is inserted.
function updateDialogClasses() {
  const trigger = dialog.open ? dialog.dataset.categoryTrigger : undefined;
  const { classList } = document.body;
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
  dialogState.observe(element, { attributes: true, attributeFilter: ['open', 'data-category-trigger', 'data-full-screen', 'data-slide-up', 'class'] });
}
const toasts = createToasts({
  notification, app, categoryManager, reducedMotion: () => reduce.matches, hideTooltip, placeOutgoingSurface, fallbackFocus: settingsTrigger,
  managerFocus: () => managerCloseButton(),
});
// A notice shown in a dialog comes back to the bottom of the screen when the dialog closes.
document.addEventListener('close', event => {
  if (event.target instanceof HTMLDialogElement && event.target !== categoryManager) toasts.render();
}, true);
const categoryDialogPosition = createCategoryDialogPosition(categoryManager, dialog, compactCategories, () => narrow.matches);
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
const categoryManagerFromSettings = () => categoryManager.classList.contains('account-panel-dialog') && !categoryManager.classList.contains('beside');
// Done at the manager's foot, or the close/back button at its head where it fills the screen or sits in Settings.
const managerCloseButton = () => [...categoryManager.querySelectorAll('[data-action="category.manage-close"], [data-action="dialog.back"]')]
  .find(button => button.checkVisibility());
const taskScreen = document.querySelector('#task-screen');
const noteScreen = document.querySelector('#note-screen');
// The open note editor, if any, the note it shows, and whether it turns into a task once it has closed.
let activeNote = null;
let activeNoteId = null;
// A drag that turned a task into a note, or a note into a task, waiting for its card to land before the lists
// are drawn again in their new form.
let pendingConversion = null;
const searchScreen = document.querySelector('#task-search-screen');
const taskSearch = createTaskSearch({
  storage, historyKey: account.id ? `noticas.account.${account.id}.recent-searches` : 'noticas.recent-searches',
  state: () => state, closeEdit: () => activeInlineEdit?.(), closeMenu, fullScreen: () => isAndroid || narrow.matches,
  searchScreen, positionFullScreenDialog, trackOverlayHistory, releaseOverlayHistory, wakeSync: () => sync?.wake(),
});
document.querySelector('#inline-edit-help').textContent = t.inlineHelp;
document.querySelector('#task-move-help').textContent = t.taskMoveHelp;
document.querySelector('#list-move-help').textContent = t.listMoveHelp;
const current = () => state.categories.find(c => c.id === state.selectedId);
// The categories something can be put into: those not archived, and `keep`, the one it is in, even when archived,
// since an open archived category stays editable.
// When the person opens an archived list from the Archived dialog (or search), it temporarily appears in its
// category until they switch categories, unarchive it or delete it.
let openArchivedListId = null;
function destinationListGroups(keepCategoryId = state.selectedId, keepListId = null) {
  return destinationCategories(keepCategoryId)
    .map(cat => ({
      id: cat.id, name: cat.name, category: cat,
      lists: cat.lists.filter(list => !isArchivedList(list) || list.id === keepListId),
    }))
    .filter(group => group.lists.length);
}
const destinationCategories = (keep = state.selectedId) => state.categories.filter(cat => !isArchivedCategory(cat) || cat.id === keep);
let announceTimer;
// The open modal dialog on top, if any, other than the category manager, which places its notices itself. What is
// behind a modal dialog can be neither seen nor reached, by eye or by a screen reader, so a notice about something
// done inside one is shown and announced in it.
function topDialog() {
  const open = [...document.querySelectorAll('dialog[open]')].filter(each => each.matches(':modal'));
  const top = open.find(each => !each.querySelector('dialog[open]')) ?? null;
  return top === categoryManager ? null : top;
}
function dialogAnnouncer(host) {
  let live = host.querySelector(':scope [data-dialog-announcer]');
  if (!live) {
    live = Object.assign(document.createElement('div'), { className: 'sr-only' });
    live.dataset.dialogAnnouncer = '';
    live.setAttribute('role', 'status');
    live.setAttribute('aria-atomic', 'true');
    host.append(live);
  }
  return live;
}
function announce(text) {
  const host = topDialog();
  const live = document.querySelector('#category-manager[open] [role="status"], #editor[open] .list-reorder [role="status"]')
    || (host && dialogAnnouncer(host))
    || document.querySelector('#announcer');
  live.textContent = '';
  clearTimeout(announceTimer);
  announceTimer = setTimeout(() => { live.textContent = text; }, 35);
}

// A change made in Settings, as to the account's name, email or password, is confirmed where it can be seen as well
// as heard: in the dialog while it is open, at the bottom of the screen once it closes.
function confirmChange(message) {
  toasts.show({ message, wrap: true, timed: true, host: topDialog() });
  announce(message);
}

async function refreshAndroidWorkspace() {
  // Felt as the pull lets go and the refresh starts, like crossing a threshold.
  pulse('threshold');
  if (!sync || !canApplySync()) return;
  announce(t.refreshingLists);
  await sync.refresh();
  announce(sync.status.mode === 'synced' ? t.listsRefreshed : sync.status.detail || sync.status.label);
}
// kind: 'confirm' for a finished action, 'pickup' when a held item lifts, 'step' when a drag or swipe
// crosses into another list or group, 'slot' each time dragging makes the other items move aside, 'reject' when an action is refused,
// 'threshold' when a pull to refresh lets go, and 'tick' for anything lighter.
// A light tick right after another pulse is the same tap felt twice, so it is skipped.
let lastPulse = -Infinity;
function pulse(kind = 'tick') {
  if (android && state.haptics && document.visibilityState === 'visible') {
    const now = performance.now();
    if (kind === 'tick' && now - lastPulse < 80) return;
    lastPulse = now;
    try { android.androidHaptic(kind); } catch { /* Haptics are never required for an interaction. */ }
  }
}
setReminderPickerHaptics(() => pulse());
// Every button a finger taps answers with a light tick, Settings rows and menu entries included; an action that
// finishes something adds its own firmer one. A click, not a touch, so scrolling across buttons stays quiet.
const tappable = 'button:not(:disabled),[role="button"],[role="tab"],[role="menuitem"],[role="option"],summary,a[href],label:has(input:not(:disabled))';
document.addEventListener('click', event => {
  if (/** @type {PointerEvent} */ (event).pointerType === 'touch' && event.target instanceof Element && event.target.closest(tappable)) pulse();
}, { capture: true, passive: true });
function writeWorkspace(workspace, preferenceOnly) {
  if (sync) {
    const ok = shared.save(workspace, preferenceOnly && !storageError);
    return { ok, readOnly: sync.readOnly, error: sync.error };
  }
  const result = save(storage, workspace, loaded.raw);
  if (result.invalid) throw new Error(result.error);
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
  // An image added here is uploaded once its note or task is saved.
  void images.upload();
}
function workspaceLimitAlert() {
  return document.querySelector('dialog[open] dialog[open] [data-workspace-limit]')
    || document.querySelector('dialog[open] [data-workspace-limit]');
}
// A refused change is said in the open dialog's own line when it has one, else in a notice: inside the open dialog,
// or at the bottom of the screen. `action` is a button the notice offers.
function showActionError(message, action = undefined) {
  const alert = workspaceLimitAlert();
  if (alert) {
    alert.hidden = false;
    alert.textContent = message;
    return;
  }
  toasts.show({ message, error: true, inCategoryManager: categoryManager.open, host: topDialog(), action });
  announce(message);
}
// When Noticas is full, the notice offers to delete the completed tasks of the list the change was in, or of the
// list in the open category with the most.
function deleteCompletedOffer(action) {
  const lists = current()?.lists ?? [];
  const list = [action.toListId, action.listId].map(id => lists.find(each => each.id === id)).find(hasCompleted)
    ?? lists.filter(hasCompleted).sort((a, b) => b.tasks.filter(task => task.done).length - a.tasks.filter(task => task.done).length)[0];
  return list && !topDialog() ? { name: 'list.delete-completed', label: t.deleteCompleted, id: list.id } : undefined;
}
// Says once that Noticas is nearly full, when a change takes it past the mark, and again only after it has dropped
// below, as image storage does.
const nearlyFullKey = `noticas.account.${account.id || 'local'}.nearly-full`;
let nearlyFullWarned = false;
function warnNearlyFull(fill) {
  const share = fill ?? workspaceFill(state);
  const below = share < WORKSPACE_NEARLY_FULL;
  try { nearlyFullWarned = storage.getItem(nearlyFullKey) === '1'; } catch { /* This tab remembers it, then. */ }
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
// A field stops at its most characters, which cuts a long paste short; that is said, so the end isn't lost unseen.
document.addEventListener('paste', event => {
  const field = event.target;
  if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) || field.maxLength <= 0) return;
  const pasted = event.clipboardData?.getData('text/plain') ?? '';
  const kept = field.value.length - Math.abs((field.selectionEnd ?? 0) - (field.selectionStart ?? 0));
  if (kept + pasted.length <= field.maxLength) return;
  const message = p.pasteCut(field.maxLength);
  toasts.show({ message, wrap: true, timed: true, inCategoryManager: categoryManager.open, host: topDialog() });
  announce(message);
});
function showLimitError(error, action) {
  showActionError(limitMessage(error, action, state), error.code === 'size' ? deleteCompletedOffer(action) : undefined);
}
const undoHistory = createUndoHistory();
// `refused`, when given, is handed what stopped the change instead of the change saying it.
function dispatch(action, { render = true, message = '', focus = null, banner, dismissBanner, arrival, afterRender, refused = undefined, recordHistory = true } = {}) {
  if (render && activeInlineEdit?.() === false) return false;
  // An edit finished while another tab's save was waiting builds on that save, so neither is lost.
  let caughtUp = behindOtherTab() && takeOtherTabWorkspace();
  if (behindOtherTab()) return false;
  // The same goes for a shared list that changed while something was open.
  if (takeSharedLists()) caughtUp = true;
  const undone = action.type === 'undo' ? state.trash.find(entry => entry.entity.id === action.deletedId) : null;
  const undoKind = undone?.kind;
  const addingList = action.type === 'list.add';
  const deletingList = action.type === 'list.delete' || action.type === 'list.discard';
  const compact = compactCategories();
  const transferringList = (action.type === 'list.move' && action.toCategoryId && !action.selectDestination)
    || action.type === 'list.archive';
  const layoutSelector = action.type === 'list.sort' ? `[data-list="${CSS.escape(action.listId)}"] [data-task]`
    // The tasks below a deleted one, and the Completed card (not only its contents), slide up into its place.
    : action.type === 'task.delete' ? `[data-list="${CSS.escape(action.listId)}"] :is([data-task],.completed-section-container)`
    : undoKind === 'task' ? '[data-task]'
    : deletingList && !compact ? '.list, .board-end-actions'
    : transferringList || deletingList || undoKind === 'list' ? '.list'
    : action.type === 'category.delete' || undoKind === 'category' ? '.category-tab' : null;
  const layoutId = el => el.dataset.task || el.dataset.list || el.dataset.category || el.dataset.action
    || (el.matches('.completed-section-container') ? `completed-${el.closest('[data-list]').dataset.list}`
      : el.matches('.board-end-actions') ? 'board-end-actions' : undefined);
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
  let crossing = '';
  const report = { trashDropped: [] };
  const previousState = state;
  let rollback = previousState;
  try {
    state = transition(state, action, report);
    // A list shared with this person to view only is not theirs to change: the server would refuse it. Their
    // own reminders on its tasks are no change to the list.
    const locked = shared && rollback !== state ? shared.viewOnly(state) : null;
    if (locked) {
      state = rollback;
      showActionError(p.sharedViewOnly(locked.name));
      return false;
    }
    persist(action.type === 'category.select');
    // Another tab can save between its storage event and this one.
    if (behindOtherTab() && takeOtherTabWorkspace()) {
      caughtUp = true;
      rollback = state;
      if (action.type === 'list.delete-completed' && banner?.completedRestore) {
        const latest = rollback.categories.find(c => c.id === action.categoryId)?.lists.find(l => l.id === action.listId);
        const items = latest?.tasks.flatMap((task, index) => task.done ? [{ index, task: structuredClone(task) }] : []) ?? [];
        banner.completedRestore = { categoryId: action.categoryId, listId: action.listId, items };
        banner.message = message = p.deletedCompleted(items.length);
      }
      state = transition(state, action, report);
      persist(action.type === 'category.select');
    }
    if (behindOtherTab()) {
      state = rollback;
      if (caughtUp) { boardBehind = true; scheduleCatchUp(); }
      return false;
    }
    if (shared && rollback !== state && rollback.categories.some(category => category.lists.some(isSharedList))) {
      // An item that moved between the person's own lists and a shared one takes its pictures along.
      images.moved(rollback, state);
      crossing = sharedMoveNotice(rollback, state, action);
    }
  }
  catch (error) {
    state = rollback;
    if (caughtUp) { boardBehind = true; scheduleCatchUp(); }
    if (refused) refused(error, rollback);
    else if (error instanceof WorkspaceLimitError) showLimitError(error, action);
    else showActionError(error.message);
    return false;
  }
  if (recordHistory) undoHistory.record(rollback, action, state);
  const limitAlert = workspaceLimitAlert();
  if (limitAlert) limitAlert.hidden = true;
  // A change that went through takes away a notice about one that didn't.
  toasts.clearError();
  // When Noticas is full, the oldest deletions give way rather than stop a change, and that is said: Undo for a
  // deletion that couldn't be kept is replaced by saying so.
  const gaveWay = trashGaveWay(report.trashDropped, banner?.undoAction === 'undo' ? (banner.deletedIds ?? [banner.deletedId]) : []);
  if (gaveWay.deleted && banner) {
    delete banner.undoAction;
    banner.message = message = gaveWay.deleted;
    banner.wrap = true;
    banner.timed = true;
  }
  if (!render) markOverdueReminders();
  // The rest of the board still shows this tab's older copy until nothing is open.
  if (caughtUp && !render) { boardBehind = true; scheduleCatchUp(); }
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
            : { duration: 200, easing: ease }));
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
const listActions = new Set(['task.add', 'task.edit', 'task.toggle', 'task.reminder', 'task.reminder-done', 'task.delete', 'task.move', 'task.subtask.add',
  'list.sort', 'list.delete-completed', 'list.restore-completed']);
function changedLists(action) {
  if (action.type === 'task.move' && action.toCategoryId) {
    return action.toCategoryId === state.selectedId ? [action.toListId] : undefined;
  }
  if (!listActions.has(action.type) || (action.categoryId && action.categoryId !== state.selectedId)) return undefined;
  return action.type === 'task.move' && action.toListId ? [action.listId, action.toListId] : [action.listId];
}
function undoStillApplies(entry) {
  const deleted = entry.deletedIds ?? (entry.deletedId ? [entry.deletedId] : null);
  if (deleted) return deleted.every(id => state.trash.some(item => item.entity.id === id));
  if (entry.taskMoves) return entry.taskMoves.every(move => locateTask(move.taskId));
  if (entry.listMove) return state.categories.some(cat => cat.lists.some(list => list.id === entry.listMove.listId));
  if (entry.completedRestore) return state.categories.some(cat => cat.lists.some(list => list.id === entry.completedRestore.listId));
  if (entry.archiveUndo) return isArchivedCategory(state.categories.find(cat => cat.id === entry.archiveUndo.categoryId));
  if (entry.archiveListUndo) {
    const cat = state.categories.find(c => c.id === entry.archiveListUndo.categoryId);
    return isArchivedList(cat?.lists.find(l => l.id === entry.archiveListUndo.listId));
  }
  return false;
}
// The page the board would be drawn as for a workspace, with everything else as it is now.
function boardMarkup(workspace) {
  const cat = workspace.categories.find(category => category.id === workspace.selectedId);
  return workspaceHTML(workspace, cat, expandedCompleted, loadingStatus(), openArchivedListId);
}
function applyWorkspace(workspace) {
  const previous = state;
  const onBoard = !showingLoading && Boolean(app.querySelector('#board'));
  // A change that comes back as it is already drawn, as a move in a shared list does once it is saved, leaves the
  // board alone: drawing it again lays out every list afresh, and the text of notes in lists the change never
  // touched could shift.
  const redraw = !onBoard || !previous?.categories.length || boardMarkup(previous) !== boardMarkup(workspace);
  const layout = onBoard && redraw ? captureSyncLayout(app) : null;
  state = workspace;
  // Undo stays offered for anything deleted here that the synced lists still keep in the trash, and for a move whose
  // items or list are still there to move back, as after closing a task's page, which syncs at once. A timed
  // confirmation stays for its few seconds too.
  toasts.clear(undoStillApplies, { keepTimed: true });
  if (redraw) renderApp();
  updateReminderAlerts(state);
  updateShareTargets(state);
  void images?.upload();
  showSyncChanges(previous, layout);
}
// Another device's changes appear where they happened instead of the board redrawing at once.
function showSyncChanges(previous, layout) {
  // A device's first lists replace the loading status, so there is nothing to compare them with.
  if (!previous?.categories.length) return;
  const changes = workspaceChanges(previous, state);
  if (layout) animateSyncChanges(app, layout, changes);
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
    markOverdue(tab, tab, Boolean(list && !isArchivedList(list) && list.tasks.some(task => isOverdue(task, now))), t.hasOverdueReminders);
  }
  if (menu?.element.matches('.category-picker-menu')) markOverdueMenuRows(menu.element, overdue);
  const picker = app.querySelector('#active-category');
  if (picker) markOverdue(picker, picker.querySelector('.category-picker-label'), overdue.size > 0, t.categoriesHaveOverdueReminders);
  for (const tab of app.querySelectorAll('.category-bar-tab')) {
    markOverdue(tab, tab.querySelector('.category-bar-tab-content'), overdue.has(tab.dataset.id), t.hasOverdueReminders);
  }
  const barMore = app.querySelector('#category-bar-more');
  const barHidden = categoryBar?.hiddenIds ?? new Set();
  if (barMore) markOverdue(barMore, barMore, [...barHidden].some(id => overdue.has(id)), t.categoriesHaveOverdueReminders);
}
function overdueCategoryIds() {
  const now = new Date();
  return new Set(state.categories
    .filter(cat => !isArchivedCategory(cat) && cat.lists.some(list => !isArchivedList(list) && list.tasks.some(task => isOverdue(task, now)))).map(cat => cat.id));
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
  const wait = Math.max(lastInteraction + interactionPause, taskMotionUntil) - performance.now();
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
let stopShareInviteSound = () => {};
// Slides a banner in when it comes on screen and out once it goes, in its two places: the floating notices in the
// corner, and an invite at the top of the board.
const noticesChanged = createBannerMotion({
  places: [
    { banners: () => app.querySelector('#board-notices')?.children },
    { banners: () => [app.querySelector('#share-invite')] },
  ],
  enter: banner => {
    if (banner.id !== 'share-invite') return;
    stopShareInviteSound();
    if (!banner.dataset.mode?.startsWith('offer:')) return;
    pulseBanner(banner);
    // Synced with #share-invite.banner-pulsing::after in styles.css: after the slide-in when motion is on, at once when reduced.
    stopShareInviteSound = playSound('shareInvite', reduce.matches ? 0 : SHARE_INVITE_DELAY_MS);
  },
  leave: (banner, live) => {
    if (banner.id === 'share-invite') stopShareInviteSound();
    slideOut(banner, live, app);
  },
});
function refreshStatus() {
  noticesChanged();
  refreshLoading();
  const conflict = (storageError || sync?.error || '') === STORAGE_CONFLICT;
  if (conflict && !otherTabUnreadable) scheduleCatchUp();
  // While this tab is catching up with another, there is nothing to show.
  const message = conflict && !otherTabUnreadable ? '' : storageError || sync?.error || '';
  const canReload = message === STORAGE_CONFLICT;
  const detail = canReload ? t.unsavedTabChanges : message;
  const canRetry = Boolean(message) && !(sync?.readOnly ?? loaded?.readOnly);
  for (const warning of document.querySelectorAll('.storage-warning:not(.banner-leaving)')) {
    const [copy, retry, reload] = warning.children;
    const [title, text] = copy.children;
    title.hidden = !canReload;
    if (text.textContent !== detail) text.textContent = detail;
    retry.hidden = !canRetry;
    reload.hidden = !canReload;
    warning.classList.toggle('can-reload', canReload);
    warning.hidden = !message;
  }
  document.body.classList.toggle('tab-stale', canReload);
  if (canReload) dragController?.cancel();
  if (categoryManager.open) syncCategoryManagerActions(categoryManager);
  refreshSyncStatus();
  refreshRecoveryReminder();
  // The invite banner is drawn hidden with the rest of the board, so it is brought back with the other notices.
  refreshShareInvite();
  refreshSoundPrompt();
  refreshWhatsNewNotice();
  refreshNotificationPrompt();
  // Tasks added or moved in place don't rerender other lists, so once the first task exists their first-task hints
  // become the plain empty-list line, which only phones show.
  if (!firstTaskHint(state)) {
    for (const hint of document.querySelectorAll('.list-empty-hint[data-first-task]')) {
      hint.removeAttribute('data-first-task');
      hint.textContent = p.emptyList(hint.closest('.list').getAttribute('aria-label'));
    }
  }
}
function refreshRecoveryReminder() {
  noticesChanged();
  if (!sync) return;
  const reminder = app.querySelector('#recovery-reminder');
  if (reminder && reminder.hidden === showingRecoveryReminder) reminder.hidden = !showingRecoveryReminder;
}
function hideRecoveryReminder() {
  const focused = app.querySelector('#recovery-reminder')?.contains(document.activeElement);
  showingRecoveryReminder = false;
  refreshRecoveryReminder();
  refreshSoundPrompt();
  refreshNotificationPrompt();
  if (focused) app.querySelector('#board')?.focus({ preventScroll: true });
}
const showingShareInvite = () => (shareOffers.length > 0 || Boolean(shareAnswer)) && !showingRecoveryReminder;
// Sound is off until it is turned on, so a device with no choice yet asks, once. It waits for the recovery code
// reminder to be checked, so it doesn't show for a moment and then give way to it. Without an account there is none.
let recoveryReminderChecked = !sync;
const showingSoundPrompt = () => recoveryReminderChecked && !showingRecoveryReminder && !showingShareInvite() && soundPromptDue();
function refreshSoundPrompt() {
  noticesChanged();
  const prompt = app.querySelector('#sound-prompt');
  const show = showingSoundPrompt();
  if (prompt && prompt.hidden === show) prompt.hidden = !show;
}
// Either answer is kept, as the Settings switch keeps it, and the notices that waited behind the question come next.
function answerSoundPrompt(on) {
  const focused = app.querySelector('#sound-prompt')?.contains(document.activeElement);
  setSoundsEnabled(on);
  refreshSoundPrompt();
  refreshWhatsNewNotice();
  refreshNotificationPrompt();
  if (focused) app.querySelector('#board')?.focus({ preventScroll: true });
  announce(on ? t.soundPromptOnDone : t.soundPromptOffDone);
  // Turned on, it plays the Settings switch's click, so the person hears what they chose.
  if (on) playSound('switchOn');
}
// Paused sync offers a Reload button once the newer release it waits for is stored.
onRelease(refreshStatus);
// Otherwise a newer release opens by itself while this window is out of view, at most once a day, and only with
// nothing open and every change kept, so coming back finds Noticas current without a banner asking to reload.
function quietReload() {
  if (!document.hidden || !releaseReady() || !quietReloadAllowed() || !canApplySync() || !changesKept()) return;
  if (noteQuietReload()) location.reload();
}
document.addEventListener('visibilitychange', quietReload);
onRelease(quietReload);
// The Android app shows a newer version only where it is asked about: About in Settings, and paused sync.
onAndroidUpdate(refreshStatus);
// After an update, the changelog's entries this device hasn't shown yet, offered after any newer release.
let freshChanges = unseenChanges();
const showingWhatsNewNotice = () => freshChanges.length > 0 && !showingRecoveryReminder && !showingShareInvite() && !showingSoundPrompt();
function refreshWhatsNewNotice() {
  noticesChanged();
  const notice = app.querySelector('#whats-new-notice');
  const show = showingWhatsNewNotice();
  if (notice && notice.hidden === show) notice.hidden = !show;
}
// Seen once offered and opened or dismissed, or once About has listed them.
function seeChanges() {
  if (!freshChanges.length) return;
  const focused = app.querySelector('#whats-new-notice')?.contains(document.activeElement);
  markChangesSeen();
  freshChanges = [];
  refreshWhatsNewNotice();
  refreshNotificationPrompt();
  if (focused) app.querySelector('#board')?.focus({ preventScroll: true });
}
function showWhatsNew(opener) {
  const fresh = freshChanges;
  seeChanges();
  openDialog(compactDialogHTML(t.whatsNew, changesHTML(changes, { fresh, newLabel: t.whatsNewTag }), null, { headerClose: true }), opener);
  dialog.querySelector('#dialog-title').focus({ preventScroll: true });
}
// Whether a reload would lose nothing: every change is stored on this device, or this tab can't make any.
function changesKept() {
  if (sync && !sync.readOnly && !shared.saved(state)) persist();
  return sync ? sync.readOnly || shared.saved(state) : !storageError || loaded?.readOnly;
}
// Reloading opens the newer release. Open edits are saved first, and a change this tab couldn't save keeps it here.
function reloadForRelease() {
  const saved = saveOpenEdits();
  if (!saved || !changesKept()) {
    showActionError(t.saveBeforeReload);
    return;
  }
  location.reload();
}
// One banner at a time: the recovery code reminder goes first, then a new version.
function refreshNotificationPrompt() {
  noticesChanged();
  if (!sync) return;
  const prompt = app.querySelector('#notification-prompt');
  const show = !android && !showingRecoveryReminder && !showingShareInvite() && !showingSoundPrompt() && !showingWhatsNewNotice() && notificationPromptDue({ state, owner: account.id });
  if (prompt && prompt.hidden === show) prompt.hidden = !show;
}
function hideNotificationPrompt() {
  const focused = app.querySelector('#notification-prompt')?.contains(document.activeElement);
  dismissNotificationPrompt(account.id);
  refreshNotificationPrompt();
  if (focused) app.querySelector('#board')?.focus({ preventScroll: true });
}
let offlineNoticeDismissed = false;
function refreshSyncStatus() {
  noticesChanged();
  if (!sync) return;
  const { mode, label, detail } = sync.status;
  const needsReview = mode === 'conflict';
  // `update` means another device saved the workspace with a newer Noticas than this one.
  // `reload` means this device's sync key couldn't be read for a while; starting Noticas again usually helps.
  const needsAttention = ['password', 'error', 'update', 'reload'].includes(mode) && !storageError && !sync.error;
  const offline = !navigator.onLine && (sync.hasPendingChanges || waitingImages > 0) && !storageError && !sync.error;
  if (!offline) offlineNoticeDismissed = false;
  // On the web, updating is reloading the page into the newer release, once this browser has it; the Android app
  // is updated from where it was installed.
  const pausedForRelease = needsAttention && mode === 'update' && releasesWatched();
  if (pausedForRelease) lookForRelease();
  // The Android app looks for a newer version, and links to its APK once there is one.
  const offerDownload = isAndroid && needsAttention && mode === 'update' && Boolean(androidUpdate());
  if (isAndroid && needsAttention && mode === 'update') void checkAndroidRelease({ urgent: true });
  // Reloading is offered on the web whenever sync needs an update or a reload (including while waiting for a new
  // release, since reloading lets the browser check for it right away). The Android app is updated or reopened,
  // not reloaded. Details would only repeat the banner, so these show no Details.
  const offerReload = !isAndroid && (mode === 'update' || mode === 'reload') && needsAttention;
  const offerDetails = needsReview || (needsAttention && mode !== 'update' && !offerReload);
  const attentionNotice = pausedForRelease ? (releaseReady() ? t.syncPausedReload : t.syncPausedWaiting)
    : mode === 'update' && !isAndroid ? `${detail} ${t.reloadToUpdate}`
    : mode === 'reload' ? `${detail} ${isAndroid ? t.reopenToRetry : t.reloadToRetry}` : detail || label;
  const showOffline = offline && !needsReview && !needsAttention && !offlineNoticeDismissed;
  const message = needsReview ? (sync.conflict?.older ? t.syncOlderCloudNotice : t.syncReviewNotice) : needsAttention ? attentionNotice
    : showOffline ? t.syncOfflineNotice : '';
  const notice = app.querySelector('#sync-notice');
  if (notice) {
    const [text, action, reload] = notice.children;
    const download = notice.querySelector('a.banner-action');
    const dismiss = notice.querySelector('[data-action="syncNotice.dismiss"]');
    if (text.textContent !== message) text.textContent = message;
    text.hidden = !message;
    notice.dataset.mode = showOffline ? 'offline' : mode;
    notice.hidden = !message;
    action.hidden = !offerDetails;
    reload.hidden = !offerReload;
    if (download) {
      download.hidden = !offerDownload;
      if (offerDownload && download.getAttribute('href') !== androidUpdate().url) download.setAttribute('href', androidUpdate().url);
    }
    if (dismiss) dismiss.hidden = !showOffline;
    const actionLabel = needsReview ? t.reviewChanges : t.details;
    if (action.firstElementChild.textContent !== actionLabel) action.firstElementChild.textContent = actionLabel;
  }
  const live = document.querySelector('#sync-announcer');
  const announcement = needsReview ? `${message} Use ${t.reviewChanges} on the board.` : message;
  if (live.textContent !== announcement) live.textContent = announcement;
}
// Phones choose categories from the bar at the bottom; Android tablets from the title picker; wider screens from tabs,
// with New category below them.
function categoryPickerTrigger() {
  if (categoryBar?.shown()) return categoryBar.more.hidden ? categoryBar.tab(state.selectedId) : categoryBar.more;
  const trigger = document.querySelector(compactCategories() ? '#active-category' : '#desktop-category-add');
  return trigger?.offsetParent === null ? settingsTrigger() : trigger;
}
function focusCategory(id = state.selectedId, { quietly = false } = {}) {
  const tab = categoryBar?.shown() ? categoryBar.tab(id)
    : !compactCategories() && document.querySelector(`#category-tab-${id}`);
  const target = tab || categoryPickerTrigger();
  if (quietly) focusQuietly(target);
  else target?.focus({ preventScroll: true });
}
function pulseSidebarTab(id) {
  if (prefersReducedMotion()) return;
  const tabIcon = app.querySelector(`.topbar .category-tab[data-category="${CSS.escape(id)}"] .category-icon`);
  tabIcon?.animate?.([
    { transform: 'scale(1)', easing: 'cubic-bezier(.2,.7,.3,1)' },
    { transform: 'scale(1.16)', offset: 90 / 340, easing: easeMove },
    { transform: 'scale(1)' },
  ], { duration: 340 });
}
function selectCategory(id, onSelected = () => focusCategory(id), { keepArchivedList = false } = {}) {
  closeMenu(false);
  if (!keepArchivedList && openArchivedListId) {
    const stillHere = state.categories.find(c => c.id === id)?.lists.some(l => l.id === openArchivedListId && isArchivedList(l));
    if (!stillHere || id !== state.selectedId) {
      openArchivedListId = null;
      if (id === state.selectedId) renderApp();
    }
  }
  if (id === state.selectedId) {
    pulseSidebarTab(id);
    return onSelected();
  }
  const cat = state.categories.find(c => c.id === id);
  if (!cat) return;
  if (!keepArchivedList) openArchivedListId = null;
  dragController?.cancel();
  toasts.clear(entry => entry.listMove || entry.taskMoves);
  if (!dispatch({ type: 'category.select', categoryId: id }, { message: p.selected(cat.name) })) return;
  onSelected();
  pulseSidebarTab(id);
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
// `index` is the place among the categories that aren't archived, as the sidebar and Manage categories show them.
// Archived ones keep their places in between.
function moveCategory(categoryId, index, { render = true } = {}) {
  const from = state.categories.findIndex(c => c.id === categoryId);
  if (from < 0 || isArchivedCategory(state.categories[from])) return;
  const others = state.categories.filter(cat => cat.id !== categoryId);
  const shown = others.filter(cat => !isArchivedCategory(cat));
  const anchor = shown[index];
  const to = anchor ? others.indexOf(anchor) : others.indexOf(shown.at(-1)) + 1;
  if (to === from) return;
  const { name } = state.categories[from];
  dispatch({ type: 'category.move', categoryId, index: to }, { render, message: p.position(name, index, shown.length + 1) });
}
// Archiving puts a category out of sight, with an Undo, and says where to find it.
function archiveCategory(id) {
  const cat = state.categories.find(c => c.id === id);
  if (!cat || isArchivedCategory(cat)) return;
  closeMenu(false);
  const reminders = cat.lists.reduce((n, list) => n + list.tasks.filter(task => !task.done && task.reminder).length, 0);
  const message = p.archived(cat.name, reminders);
  const banner = { message, undoAction: 'category.undo-archive', archiveUndo: { categoryId: id, selected: state.selectedId === id }, wrap: true,
    inCategoryManager: categoryManager.open };
  if (!dispatch({ type: 'category.archive', categoryId: id }, { message, banner })) return;
  pulse();
  if (categoryManager.open) renderCategoryManager(id, 'category.unarchive');
  else focusCategory();
}
function unarchiveCategory(id, { select = false, banner: undoing } = {}) {
  const cat = state.categories.find(c => c.id === id);
  if (!cat || !isArchivedCategory(cat)) {
    if (undoing) toasts.dismiss(undoing);
    return;
  }
  const message = p.unarchived(cat.name);
  if (!dispatch({ type: 'category.unarchive', categoryId: id }, { message, dismissBanner: undoing })) return;
  if (select) selectCategory(id);
  if (categoryManager.open) renderCategoryManager(id, 'category.archive');
}
function undoArchive(banner) {
  const undo = banner?.archiveUndo;
  if (!undo) return;
  unarchiveCategory(undo.categoryId, { select: undo.selected, banner });
}
const ARCHIVED_ARRIVAL_KEY = '__archived__';
function trackListArrival(arrival, destination) {
  if (!arrival) return;
  listArrivals.set(arrival, destination);
  updateListArrivalHighlights();
  arrival.then(() => {
    listArrivals.delete(arrival);
    updateListArrivalHighlights();
  });
}
function archiveList(id, { arrival } = {}) {
  const cat = state.categories.find(c => c.lists.some(l => l.id === id));
  const list = cat?.lists.find(l => l.id === id);
  if (!cat || !list || isArchivedCategory(cat) || isArchivedList(list)) return;
  closeMenu(false);
  if (openArchivedListId === id) openArchivedListId = null;
  const listEl = !arrival && !compactCategories() && !reduce.matches && !categoryManager.open
    ? app.querySelector(`#board > [data-list="${CSS.escape(id)}"]`) : null;
  const flight = listEl ? prepareListFlight(listEl) : null;
  let resolveFlight;
  const flightArrival = arrival ?? (flight ? new Promise(resolve => { resolveFlight = resolve; }) : undefined);
  const reminders = list.tasks.filter(task => !task.done && task.reminder).length;
  const message = p.archived(list.name, reminders);
  const banner = {
    message, undoAction: 'list.undo-archive', archiveListUndo: { categoryId: cat.id, listId: id }, wrap: true,
    inCategoryManager: categoryManager.open,
  };
  if (!dispatch({ type: 'list.archive', categoryId: cat.id, listId: id }, {
    message, banner, arrival: flightArrival,
    ...(arrival && { afterRender: () => app.querySelector('#board').focus({ preventScroll: true }) }),
  })) {
    flight?.cancel();
    resolveFlight?.();
    return;
  }
  if (flight) {
    const archivedTab = app.querySelector('#desktop-category-archived');
    if (archivedTab && archivedTab.getBoundingClientRect().width > 0) {
      flight.flyTo(archivedTab).then(resolveFlight, resolveFlight);
    } else {
      flight.cancel();
      resolveFlight();
    }
  }
  trackListArrival(flightArrival, ARCHIVED_ARRIVAL_KEY);
  if (!arrival) pulse('confirm', 'move');
  if (categoryManager.open) renderCategoryManager(id, 'list.unarchive');
}
function archiveLists(listId, arrival, batch = [], fromCategoryId = state.selectedId) {
  const source = state.categories.find(c => c.id === fromCategoryId);
  if (!source || isArchivedCategory(source)) return;
  const ids = (batch.length ? pendingListBatch?.primaryId === listId ? pendingListBatch.order : [listId, ...batch] : [listId])
    .filter(id => {
      const list = source.lists.find(l => l.id === id);
      return list && !isArchivedList(list);
    });
  pendingListBatch = null;
  if (!ids.length) return;
  if (ids.length === 1) {
    archiveList(ids[0], { arrival });
    return;
  }
  closeMenu(false);
  const reminders = ids.reduce((sum, id) => {
    const list = source.lists.find(l => l.id === id);
    return sum + (list ? list.tasks.filter(task => !task.done && task.reminder).length : 0);
  }, 0);
  const message = `${ids.length} lists archived.${reminders ? ` ${reminders === 1 ? '1 reminder' : `${reminders} reminders`} paused.` : ''}`;
  const banner = {
    message, undoAction: 'list.undo-archive', archiveListUndo: { categoryId: source.id, listIds: ids }, wrap: true,
    inCategoryManager: categoryManager.open,
  };
  for (const id of ids.slice(0, -1)) {
    if (openArchivedListId === id) openArchivedListId = null;
    dispatch({ type: 'list.archive', categoryId: source.id, listId: id }, { render: false });
  }
  const lastId = ids.at(-1);
  if (openArchivedListId === lastId) openArchivedListId = null;
  const archived = dispatch({ type: 'list.archive', categoryId: source.id, listId: lastId }, {
    message, banner, arrival,
    afterRender: () => app.querySelector('#board').focus({ preventScroll: true }),
  });
  if (!archived) {
    renderApp();
    return;
  }
  trackListArrival(arrival, ARCHIVED_ARRIVAL_KEY);
}
function unarchiveList(id, { banner: undoing } = {}) {
  const cat = state.categories.find(c => c.lists.some(l => l.id === id));
  const list = cat?.lists.find(l => l.id === id);
  if (!cat || !list || !isArchivedList(list)) {
    if (undoing) toasts.dismiss(undoing);
    return;
  }
  if (openArchivedListId === id) openArchivedListId = null;
  const message = p.unarchived(list.name);
  if (!dispatch({ type: 'list.unarchive', categoryId: cat.id, listId: id }, { message, dismissBanner: undoing })) return;
  if (categoryManager.open) renderCategoryManager();
}
function undoArchiveList(banner) {
  const undo = banner?.archiveListUndo;
  if (!undo) return;
  const ids = undo.listIds ?? (undo.listId ? [undo.listId] : []);
  if (ids.length <= 1) {
    if (ids[0]) unarchiveList(ids[0], { banner });
    return;
  }
  const cat = state.categories.find(c => c.id === undo.categoryId);
  const toRestore = cat ? ids.filter(id => {
    const list = cat.lists.find(l => l.id === id);
    return list && isArchivedList(list);
  }) : [];
  if (!toRestore.length) {
    toasts.dismiss(banner);
    return;
  }
  for (const id of toRestore.slice(0, -1)) {
    if (openArchivedListId === id) openArchivedListId = null;
    dispatch({ type: 'list.unarchive', categoryId: cat.id, listId: id }, { render: false });
  }
  const lastId = toRestore.at(-1);
  if (openArchivedListId === lastId) openArchivedListId = null;
  const message = `${toRestore.length} lists unarchived.`;
  if (!dispatch({ type: 'list.unarchive', categoryId: cat.id, listId: lastId }, { message, dismissBanner: banner })) {
    renderApp();
    return;
  }
  if (categoryManager.open) renderCategoryManager();
}
const { editTaskField, editedTaskField } = createInlineEditing({
  canTurn: list => canTurnItems(list), turnItem: taskId => turnCardWhenShown(taskId),
  state: () => state, activeEdit: () => activeInlineEdit, setActiveEdit: finish => { activeInlineEdit = finish; },
  dispatch, announce, closeMenu, narrow, findTask, reminderHint, reminderSaved, reminderOptions, refreshSortedTaskCards,
  imagesFull: task => (task?.images?.length ?? 0) >= MAX_IMAGES_PER_ITEM,
  pickImagesFor: async (card, button) => {
    const categoryId = state.selectedId;
    const files = await pickImages(button);
    await addImagesTo(categoryId, card.dataset.listId, card.dataset.task, files);
  },
});
function refreshSortedTaskCards(listId) {
  const list = current()?.lists.find(item => item.id === listId);
  if (!isSortedList(list)) return;
  const element = app.querySelector(`[data-list="${listId}"]`);
  if (!element) return;
  const groups = sortedTaskGroups(list.tasks, sortOrderOf(list));
  for (const [selector, tasks] of [['.task-list', groups.active], ['.completed-task-list', groups.completed]]) {
    const container = element.querySelector(selector);
    for (const task of tasks) {
      const card = container.querySelector(`[data-task="${task.id}"]`);
      if (card) container.append(card);
    }
  }
}
function moveList(listId, index, { render = false } = {}) {
  const cat = current();
  const lists = cat?.lists ?? [];
  const from = lists.findIndex(list => list.id === listId);
  if (from < 0 || (!isArchivedCategory(cat) && isArchivedList(lists[from]))) return false;
  const others = lists.filter(list => list.id !== listId);
  const visible = isArchivedCategory(cat) ? others : others.filter(list => !isArchivedList(list));
  const anchor = visible[index];
  const to = anchor ? others.indexOf(anchor) : (visible.length ? others.indexOf(visible.at(-1)) + 1 : 0);
  if (from === to) return true;
  return dispatch({ type: 'list.move', listId, index: to }, {
    render,
    message: p.position(lists[from].name, index, visible.length + 1),
  });
}

function updateListArrivalHighlights() {
  const destinations = new Set(listArrivals.values());
  for (const tab of app.querySelectorAll('.category-tab')) {
    tab.classList.toggle('list-drop-arrival', destinations.has(tab.dataset.category));
  }
  app.querySelector('#desktop-category-archived')
    ?.classList.toggle('list-drop-arrival', destinations.has(ARCHIVED_ARRIVAL_KEY));
}

// Asks before something Undo can't take back: over the open dialog when there is one, else in a dialog of its own.
// `body` is plain text; `onConfirm` runs once the question has closed on a yes.
function confirmAction({ id, title, body, confirmLabel, danger = true, returnTo, onConfirm }) {
  if (dialog.open) return confirmOver(dialog, { id, title, body, confirmLabel, danger, opener: returnTo, onConfirm });
  const actions = `${button('dialog.close', t.cancel, null, 'secondary-button')}
    <button type="button" class="${danger ? 'danger-button' : 'primary-button'}" id="confirm-action">${e(confirmLabel)}</button>`;
  openDialog(compactDialogHTML(title, `<p class="dialog-description">${e(body)}</p>`, actions), returnTo);
  dialog.querySelector('[data-action="dialog.close"]').focus();
  dialog.querySelector('#confirm-action').onclick = () => {
    closeDialog(true);
    onConfirm();
  };
}

// A list moving into or out of a shared category is not a move Undo can take back: one of this person's own
// becomes a copy everyone in the category has, and one leaving is copied to them and deleted there for everyone.
// From one shared category to another it is both. One this person shares on its own stops being shared so, which the
// people on it who aren't in the category are named for; one someone else shares isn't theirs to move there.
// So it is asked first, and carried out on a yes. Says whether it was such a move.
function sharedCategoryMove(listIds, source, destination, index = undefined) {
  if (!shared || source.id === destination.id || (!isSharedCategory(source) && !isSharedCategory(destination))) return false;
  pendingListBatch = null;
  const lists = listIds.map(id => source.lists.find(list => list.id === id)).filter(Boolean);
  if (!lists.length) return true;
  const into = isSharedCategory(destination), outOf = isSharedCategory(source);
  const alone = into && !outOf ? lists.filter(isSharedList) : [];
  const theirs = alone.find(list => list.shared.owner !== account.id);
  if (theirs) return void showActionError(p.sharedListNotYours(theirs.name, destination.name)), true;
  const names = lists.map(list => list.name);
  const returnTo = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
  const ask = leftOut => confirmAction({
    id: 'shared-category-move', returnTo, danger: outOf || Boolean(leftOut?.people.length),
    title: into && outOf ? p.moveBetweenSharedCategoriesTitle(names, source.name, destination.name)
      : into ? p.moveIntoSharedCategoryTitle(names, destination.name) : p.moveOutOfSharedCategoryTitle(names, source.name),
    body: into && outOf ? p.moveBetweenSharedCategoriesBody(lists.length, source.name, destination.name)
      : leftOut ? p.moveOwnSharedBody(lists.length, destination.name, leftOut.people, leftOut.sure)
      : into ? p.moveIntoSharedCategoryBody(lists.length, destination.name)
      : p.moveOutOfSharedCategoryBody(lists.length, source.name, destination.name),
    confirmLabel: into ? t.moveAndShare : t.moveOut,
    onConfirm() {
      const from = state.categories.find(cat => cat.id === source.id);
      const to = state.categories.find(cat => cat.id === destination.id);
      // Only the lists still where they were go, into a category still there.
      const still = from && to ? lists.map(list => from.lists.find(each => each.id === list.id)).filter(Boolean) : [];
      if (still.length) moveAcrossSharedCategory(still, from, to, index);
    },
  });
  if (!alone.length) {
    ask();
    return true;
  }
  void (async () => {
    try {
      const found = await Promise.all(alone.map(list => shared.leftOut(list.sharedId, destination.sharedCategoryId)));
      // Something else was opened while the server was asked: the question doesn't come up over it.
      if (dialog.open) return;
      const people = new Map(found.flatMap(each => each.people).map(person => [person.id, p.person(person.name, person.email)]));
      ask({ people: [...people.values()], sure: found.every(each => each.sure) });
    } catch (error) {
      showActionError(sharingError(error));
    }
  })();
  return true;
}
function moveAcrossSharedCategory(lists, source, destination, index) {
  const into = isSharedCategory(destination);
  if (into && !isSharedCategory(source) && !lists.some(isSharedList)) {
    let at = Math.min(index ?? destination.lists.length, destination.lists.length);
    for (const list of lists) dispatch({ type: 'list.move', listId: list.id, categoryId: source.id, toCategoryId: destination.id, index: at++ }, { render: false });
    renderApp();
    const message = lists.length === 1 ? p.movedIntoSharedCategory(lists[0].name, destination.name) : p.movedIntoSharedCategory('', destination.name, lists.length);
    toasts.show({ message, wrap: true, timed: true });
    announce(message);
    return;
  }
  void (async () => {
    let at = index;
    for (const list of lists) {
      const outOf = isSharedCategory(source);
      try {
        if (outOf) await shared.moveOutOfCategory(source.sharedCategoryId, list.sharedId, destination.id, at);
        else if (isSharedList(list)) await shared.moveIntoCategory(list.sharedId, destination.sharedCategoryId, at);
        else if (!dispatch({ type: 'list.move', listId: list.id, categoryId: source.id, toCategoryId: destination.id,
          index: at ?? state.categories.find(cat => cat.id === destination.id)?.lists.length ?? 0 }, { render: false })) break;
        if (at !== undefined) at++;
      } catch (error) {
        showActionError(sharingError(error));
        break;
      }
      sharedBehind = true;
      takeSharedLists();
      renderApp();
      const message = !outOf ? p.movedIntoSharedCategory(list.name, destination.name) : into ? p.movedBetweenSharedCategories(list.name, source.name, destination.name) : p.movedOutOfSharedCategory(list.name, source.name);
      toasts.show({ message, wrap: true, timed: true });
      announce(message);
    }
  })();
}
function moveListToCategory(listId, toCategoryId, arrival, batch = [], fromCategoryId = state.selectedId) {
  const sourceOf = () => state.categories.find(cat => cat.id === fromCategoryId);
  const source = sourceOf();
  const destination = state.categories.find(cat => cat.id === toCategoryId);
  const index = source?.lists.findIndex(list => list.id === listId) ?? -1;
  if (!destination || source?.id === destination.id || index < 0) return;
  if (sharedCategoryMove(batch.length ? pendingListBatch?.primaryId === listId ? pendingListBatch.order : [listId, ...batch] : [listId], source, destination)) return;
  // Selected lists go along in their order on the board, and one Undo brings them all back.
  const ids = batch.length ? pendingListBatch?.primaryId === listId ? pendingListBatch.order : [listId, ...batch] : [listId];
  pendingListBatch = null;
  const moves = [];
  for (const id of ids.slice(0, -1)) {
    const from = sourceOf().lists.findIndex(list => list.id === id);
    const length = state.categories.find(cat => cat.id === toCategoryId)?.lists.length ?? 0;
    if (from < 0 || !dispatch({ type: 'list.move', listId: id, categoryId: source.id, toCategoryId, index: length },
      { render: false })) continue;
    moves.push({ listId: id, categoryId: destination.id, toCategoryId: source.id, index: from });
  }
  const lastId = ids.at(-1);
  const lastIndex = sourceOf().lists.findIndex(list => list.id === lastId);
  if (lastIndex >= 0) moves.push({ listId: lastId, categoryId: destination.id, toCategoryId: source.id, index: lastIndex });
  const message = moves.length > 1 ? `${moves.length} lists moved to “${destination.name}”.`
    : p.listMoved(source.lists[index].name, destination.name);
  const announcement = `${message} Undo is available.`;
  const moveToast = {
    message,
    undoAction: 'list.undo-move',
    listMove: moves.find(move => move.listId === listId) ?? moves[0],
    ...(moves.length > 1 && { listMoves: moves }),
  };
  const moved = lastIndex >= 0 && dispatch({
    type: 'list.move', listId: lastId, categoryId: source.id, toCategoryId,
    index: state.categories.find(cat => cat.id === toCategoryId)?.lists.length ?? 0,
  }, {
    message: announcement, banner: moveToast, arrival,
    afterRender: () => app.querySelector('#board').focus({ preventScroll: true }),
  });
  if (!moved) {
    if (ids.length > 1) renderApp();
    return;
  }
  trackListArrival(arrival, toCategoryId);
}

// Holding a dragged list over another category's tab opens it and hands the floating cards to the new board.
function carryListToCategory(categoryId, carried) {
  carried.categoryId ??= state.selectedId;
  let resumed = false;
  selectCategory(categoryId, () => { resumed = dragController?.resumeList(carried) ?? false; });
  if (resumed) blinkCategory(categoryId);
  return resumed;
}

// Lists carried in from another category go in where the card was dropped, in their order on their old board,
// and one Undo takes them all back.
function dropListFromCategory(carried, index) {
  const sourceOf = () => state.categories.find(cat => cat.id === carried.categoryId);
  const target = current();
  if (!sourceOf() || !target || carried.categoryId === target.id) return null;
  const ids = (pendingListBatch?.primaryId === carried.listId ? pendingListBatch.order : [carried.listId, ...(carried.batch ?? [])])
    .filter(id => sourceOf().lists.some(list => list.id === id));
  if (sharedCategoryMove(ids, sourceOf(), target, index)) return null;
  pendingListBatch = null;
  if (!ids.length) return null;
  const names = new Map(sourceOf().lists.map(list => [list.id, list.name]));
  const moves = ids.map(listId => ({ listId, categoryId: target.id, toCategoryId: carried.categoryId,
    index: sourceOf().lists.findIndex(list => list.id === listId) }));
  // Undo puts each back where it was before the ones moved ahead of it left.
  ids.forEach((listId, i) => { moves[i].index -= ids.slice(0, i).filter(id => sourceOf().lists.findIndex(list => list.id === id) < moves[i].index).length; });
  const message = ids.length > 1 ? `${ids.length} lists moved to “${target.name}”.` : p.listMoved(names.get(ids[0]), target.name);
  const banner = { message, undoAction: 'list.undo-move', listMove: moves.find(move => move.listId === carried.listId) ?? moves[0],
    ...(moves.length > 1 && { listMoves: moves }) };
  let at = Math.max(0, Math.min(index, target.lists.length));
  for (const [i, listId] of ids.entries()) {
    const last = i === ids.length - 1;
    const moved = dispatch({ type: 'list.move', listId, categoryId: carried.categoryId, toCategoryId: target.id, index: at },
      last ? { message: `${message} Undo is available.`, banner } : { render: false });
    if (moved) at++;
    else if (last) renderApp();
  }
  const element = id => app.querySelector(`#board > [data-list="${CSS.escape(id)}"]`);
  const primary = element(carried.listId);
  const others = ids.filter(id => id !== carried.listId);
  return primary ? { element: primary, batch: others.map(element), tab: listTab(carried.listId), batchTabs: others.map(id => listTab(id)) } : null;
}

function locateTask(taskId) {
  for (const category of state.categories) {
    for (const list of category.lists) {
      const task = list.tasks.find(peer => peer.id === taskId);
      if (task) return { category, list, task };
    }
  }
  return null;
}

// Puts tasks moved between categories back where they were, last moved first, and shows them there.
function undoTaskMove(banner) {
  const moves = banner?.taskMoves;
  if (!moves?.length) return;
  let restored = 0;
  for (const { taskId, categoryId, listId, ...origin } of [...moves].reverse()) {
    const from = locateTask(taskId);
    const home = state.categories.find(cat => cat.id === categoryId)?.lists.find(list => list.id === listId);
    if (!from || !home) continue;
    // A task that became a note, or a note that became a task, goes back as it was.
    const { restore, ...slot } = origin;
    if (dispatch(restore ? { type: 'task.restore', categoryId, listId, ...restore } : {
      type: 'task.move', taskId, categoryId: from.category.id, listId: from.list.id, toCategoryId: categoryId, toListId: listId, ...slot,
    }, { render: false, dismissBanner: banner })) restored++;
  }
  if (!restored) return showActionError('Those tasks are no longer where they were moved to.');
  const homeId = moves[0].categoryId;
  const reveal = () => {
    const card = app.querySelector(`#board [data-task="${CSS.escape(moves[0].taskId)}"]`);
    if (!card) return;
    showList(card.closest('[data-list]')?.dataset.list);
    card.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  };
  if (homeId !== state.selectedId) selectCategory(homeId, reveal);
  else {
    renderApp();
    reveal();
  }
  announce(restored > 1 ? `${restored} tasks moved back.` : 'Task moved back.');
  pulse('confirm');
  playSound('undo');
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
  // Several lists moved together go back in reverse, each to the place it left.
  const moves = banner.listMoves ?? [move];
  for (const earlier of moves.slice(1).reverse()) dispatch({ type: 'list.move', ...earlier }, { render: false });
  if (dispatch({ type: 'list.move', ...moves[0], selectDestination: true }, {
    dismissBanner: banner,
    afterRender: showRestoredList,
  })) {
    pulse('confirm');
    playSound('undo');
  }

  function showRestoredList() {
    const board = app.querySelector('#board');
    const focus = categoryManager.open ? managerCloseButton() : board;
    focus.focus({ preventScroll: true });
    const restored = board.querySelector(`[data-list="${list.id}"]`);
    if (!restored) return;
    showList(list.id);
    restored.scrollIntoView({ block: 'start', inline: 'nearest', behavior: 'instant' });
    if (categoryManager.open) return;
    const handle = restored.querySelector('[data-drag]');
    const tab = !compactCategories() && app.querySelector(`#category-tab-${source.id}`);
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

// A Completed section has cards only for the completed tasks it shows: none while closed, the first batch once open
// (see listHTML). This draws its first `count`, for whatever opens the section, asks for more or needs a task's card.
function drawCompleted(listElement, count = COMPLETED_BATCH, redraw = false) {
  const section = listElement?.querySelector('.completed-section');
  const list = section && current()?.lists.find(item => item.id === listElement.dataset.list);
  if (!list) return;
  const group = section.querySelector('.completed-task-list');
  const groups = sortedTaskGroups(list.tasks, sortOrderOf(list));
  const shown = [...group.querySelectorAll(':scope > [data-task]')];
  const drawn = shown.length;
  // More are added below the cards already there, when those are the list's first completed tasks in order; a
  // drop can leave them otherwise, and then they are all drawn again.
  const keep = !redraw && shown.every((card, index) => card.dataset.task === groups.completed[index]?.id);
  const cards = completedCards(list, Math.max(count, drawn), groups, keep ? drawn : 0);
  if (!redraw && cards.drawn <= drawn) return;
  if (keep) group.insertAdjacentHTML('beforeend', cards.html);
  else group.innerHTML = cards.html;
  markUndrawn(section, cards.undrawn);
  // Tasks just ticked are still shown among the open ones; their cards wait hidden and arrive with the rest.
  const arriving = settleTaskStatus?.destinations;
  for (const held of arriving ? listElement.querySelectorAll('.task-list > [data-held-task]') : []) {
    const card = group.querySelector(`[data-task="${CSS.escape(held.dataset.heldTask)}"]`);
    if (!card || arriving.includes(card)) continue;
    card.hidden = true;
    arriving.push(card);
  }
  paintSelection();
}
function markUndrawn(section, undrawn) {
  if (undrawn > 0) section.dataset.undrawn = undrawn;
  else section.removeAttribute('data-undrawn');
  section.querySelector('.completed-more').hidden = !(undrawn > 0);
}
function showMoreCompleted(button) {
  const listElement = button.closest('[data-list]');
  const cards = () => listElement.querySelectorAll('.completed-task-list > [data-task]');
  const drawn = cards().length;
  drawCompleted(listElement, drawn + COMPLETED_BATCH);
  // Once everything is shown the button goes, and focus moves on to the first task it brought.
  if (button.hidden) cards()[drawn]?.focus({ preventScroll: true });
  announce(t.moreCompletedShown);
}
// The Completed section that holds a task without a card, if it is in one.
function undrawnSectionOf(taskId) {
  const list = current()?.lists.find(item => item.tasks.some(task => task.id === taskId));
  return list ? app.querySelector(`[data-list="${CSS.escape(list.id)}"] .completed-section[data-undrawn]`) : null;
}
// A task's card, drawn first, with the completed tasks before it, if it is a completed task not yet shown.
function taskCard(taskId) {
  const find = () => app.querySelector(`[data-task="${CSS.escape(taskId)}"]`);
  const card = find();
  if (card) return card;
  const list = current()?.lists.find(item => item.tasks.some(task => task.id === taskId));
  if (!list) return null;
  const index = sortedTaskGroups(list.tasks, sortOrderOf(list)).completed.findIndex(task => task.id === taskId);
  if (index >= 0) drawCompleted(app.querySelector(`[data-list="${CSS.escape(list.id)}"]`), index + 1);
  return find();
}
// A dropped parent takes its completed subtasks with it, and a section has no cards to move for the ones it does not
// show: the count of those is put right, and an open section is drawn again.
function settleCompleted(list) {
  const listElement = app.querySelector(`[data-list="${CSS.escape(list.id)}"]`);
  const section = listElement?.querySelector('.completed-section');
  if (!section) return;
  const drawn = section.querySelectorAll('.completed-task-list > [data-task]').length;
  const undrawn = completedTasks(list.tasks).length - drawn;
  if (undrawn === Number(section.dataset.undrawn ?? 0)) return;
  markUndrawn(section, undrawn);
  section.querySelector('.completed-label').textContent = p.completed(undrawn + drawn);
  if (section.open) drawCompleted(listElement, COMPLETED_BATCH, true);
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
  const lists = current()?.lists ?? [];
  const destination = lists.find(list => list.id === toListId);
  const source = lists.find(list => list.id === listId);
  const task = source?.tasks.find(task => task.id === taskId);
  if (!destination || !task || isSortedList(source) || isSortedList(destination)) return null;
  const childIds = new Set(taskChildren(source.tasks, taskId).map(child => child.id));
  const changesStatus = task.done !== done;
  // The order the list shows: in a list sorted by reminder, its notes come after its tasks.
  const shown = sortedTaskGroups(destination.tasks, sortOrderOf(destination));
  const destinationGroup = (done ? completedTasks(destination.tasks) : shown.active)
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

function moveTask(taskId, listId, toListId, index, done, parentId, batch = []) {
  if (current()?.lists.some(list => (list.id === listId || list.id === toListId) && isSortedList(list))) {
    announce('Choose My order to move tasks.');
    pulse('reject');
    return false;
  }
  const drop = taskDrop(taskId, listId, toListId, index, done, parentId);
  // Dropping a selected task where it was still gathers the others beside it.
  if (!drop) return batch.length > 0;
  const { destination, task, action, changesStatus, peers, childIds } = drop;
  // A note is never completed and never nested.
  if (isNote(task) && (done || parentId)) return false;
  const parent = peers.find(peer => peer.id === parentId);
  const message = changesStatus ? (done ? t.taskCompleted : t.taskReopened)
    : parent ? `Child task of ${parent.title}.` : p.taskPosition(destination.name, index, peers.length + 1);
  if (!dispatch(action, {
    render: false,
    message,
  })) return false;
  // A note only changes place: notes don't nest.
  if (isNote(task)) {
    delete app.querySelector(`[data-task="${CSS.escape(taskId)}"]`)?.dataset.parentTask;
    return true;
  }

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
    if (childIds.size) settleCompleted(list);
  }
  if (!changesStatus) return true;
  const card = app.querySelector(`[data-task="${taskId}"]`);
  card.classList.toggle('completed', done);
  card.querySelector('[data-action="task.toggle"]').checked = done;
  updateTaskLabels(card, { ...task, done });
  return true;
}

// The copies of an item and its subtasks, and where they sit, that put them back after a change of form.
function savedItems(list, task) {
  return { index: list.tasks.indexOf(task), items: structuredClone([task, ...taskChildren(list.tasks, task.id)]) };
}
function finishConversion() {
  const pending = pendingConversion;
  if (!pending) return;
  if (pending.banner) {
    toasts.stage(pending.banner);
    toasts.reveal(pending.banner);
    announce(`${pending.banner.message} Undo is available.`);
    pending.banner = null;
  }
  // Picking up another card before this one has landed settles it first. Drawing the lists again then would
  // cancel that drag, so the lists wait until it settles in turn.
  if (dragController?.isTracking()) return;
  pendingConversion = null;
  // The cards change form where they landed while the rows around them make room for their new height.
  const card = id => app.querySelector(`#board [data-task="${CSS.escape(id)}"]`);
  const ids = pending.taskIds;
  const before = reduce.matches ? null : ids.map(id => [id, captureConvertingCard(card(id))]);
  slideTaskRows(pending.listIds, () => renderApp(null, { listIds: pending.listIds }), conversionTiming);
  if (before) for (const [id, snapshot] of before) morphConvertedCard(card(id), snapshot);
}
function undoConversion(banner) {
  const restores = banner?.restores ?? (banner?.restore ? [banner.restore] : null);
  if (!restores?.length) return;
  // An item whose page is open goes back to its old kind's page there.
  const id = !banner.restores ? restores[0].items?.[0]?.id : null;
  const page = id ? openPageOf(id) : null;
  const places = page ? turnedPagePlaces(page) : null;
  if (page && !closePageForTurn(page)) return;
  if (banner.restores) {
    let restored = 0;
    for (const restore of restores) {
      if (dispatch({ type: 'task.restore', ...restore }, { render: false, dismissBanner: banner })) restored++;
    }
    if (!restored) return;
    renderApp();
    announce(banner.undoMessage ?? 'Put back.');
  } else if (!dispatch({ type: 'task.restore', ...restores[0] }, { dismissBanner: banner, message: banner.undoMessage ?? 'Moved back.' })) return;
  if (page && places) openTurnedPage(id, page === taskScreen ? 'note' : 'task', places);
  pulse('confirm');
  playSound('undo');
}
// Opening another category in the middle of a task drag hands the floating card to the new board.
function carryTaskToCategory(categoryId, carried) {
  carried.categoryId ??= state.selectedId;
  let resumed = false;
  selectCategory(categoryId, () => { resumed = dragController?.resumeTask(carried) ?? false; });
  if (resumed) blinkCategory(categoryId);
  return resumed;
}

function dropTaskFromCategory(carried, toListId, index, done, parentId) {
  const source = state.categories.find(cat => cat.id === carried.categoryId);
  const sourceList = source?.lists.find(list => list.id === carried.listId);
  const task = sourceList?.tasks.find(task => task.id === carried.taskId);
  const target = current();
  const destination = target?.lists.find(list => list.id === toListId);
  if (!task || !destination || source === target) return null;
  if (isSortedList(destination)) {
    announce('Choose My order to move tasks.');
    pulse('reject');
    return null;
  }
  if (isNote(task) && (done || parentId)) return null;
  const childIds = new Set(taskChildren(sourceList.tasks, task.id).map(child => child.id));
  // The drag index is relative to the visible group. The saved array interleaves both groups.
  const peers = done ? completedTasks(destination.tasks) : sortedTaskGroups(destination.tasks, sortOrderOf(destination)).active;
  const before = peers[index];
  const after = peers[index - 1];
  const savedIndex = before ? destination.tasks.indexOf(before) : after ? destination.tasks.indexOf(after) + 1 : destination.tasks.length;
  const withSubtasks = childIds.size > 0;
  const action = {
    type: 'task.move', categoryId: source.id, listId: sourceList.id, taskId: task.id, toCategoryId: target.id, toListId,
    index: savedIndex, done, parentId, completedIndex: done ? index : undefined, withSubtasks,
  };
  const moves = [taskOrigin(source, sourceList, task)];
  if (!dispatch(action)) return null;
  if (carried.batch?.length) {
    const lists = placeTaskBatch(task.id, moves).filter(id => target.lists.some(list => list.id === id));
    if (lists.length) slideTaskRows(lists, () => renderApp(null, { listIds: lists }));
  }
  // The task left a category that is no longer on screen, so one Undo takes it, and any that went with it, back.
  const message = moves.length > 1 ? `${moves.length} tasks moved to “${target.name}”.` : p.taskMovedToCategory(destination.name, target.name);
  const banner = { message, undoAction: 'task.undo-move', taskMoves: moves, wrap: true };
  toasts.stage(banner);
  toasts.reveal(banner);
  announce(`${message} Undo is available.`);
  const list = app.querySelector(`#board [data-list="${CSS.escape(toListId)}"]`);
  const cards = list ? [...list.querySelectorAll('[data-task]')] : [];
  const element = cards.find(card => card.dataset.task === task.id);
  return element ? { element, children: cards.filter(card => childIds.has(card.dataset.task)) } : null;
}

// Ctrl-click (⌘-click on a Mac) picks several tasks, or several lists, to move together: dragging one of them
// brings the rest along. Ctrl-Shift-click (⌘-Shift-click) adds every item from the last one picked to the one clicked,
// as file managers do. A plain click or Escape lets them go.
const selection = { kind: null, ids: new Set(), anchor: null };
let pendingTaskBatch = null;
let pendingListBatch = null;
const selectionClass = { task: 'task-selected', list: 'list-selected' };
function selectedElement(kind, id) {
  const board = app.querySelector('#board');
  if (!board) return null;
  return kind === 'task' ? board.querySelector(`[data-task="${CSS.escape(id)}"]`)
    : board.querySelector(`:scope > .list[data-list="${CSS.escape(id)}"]`);
}
function paintSelection() {
  for (const element of app.querySelectorAll('.task-selected,.list-selected')) {
    element.classList.remove('task-selected', 'list-selected');
  }
  for (const id of [...selection.ids]) {
    const element = selectedElement(selection.kind, id);
    if (element) element.classList.add(selectionClass[selection.kind]);
    else selection.ids.delete(id);
  }
  if (!selection.ids.size) selection.kind = null;
}
function announceSelection(kind) {
  const size = selection.ids.size;
  announce(size ? `${size} ${kind === 'task' ? (size === 1 ? 'task' : 'tasks') : (size === 1 ? 'list' : 'lists')} selected.`
    : 'Selection cleared.');
}
function toggleSelection(kind, id) {
  if (selection.kind !== kind) selection.ids.clear();
  selection.kind = kind;
  if (selection.ids.has(id)) selection.ids.delete(id);
  else selection.ids.add(id);
  selection.anchor = selection.ids.has(id) ? id : null;
  paintSelection();
  announceSelection(kind);
}
// The items on screen, in board order, from the last one picked to `id`, both included, join the selection. With
// nothing picked yet, or the anchor gone, it picks `id` alone and starts from there.
function selectRange(kind, id) {
  const board = app.querySelector('#board');
  const elements = board ? [...board.querySelectorAll(kind === 'task' ? '[data-task]' : ':scope > .list')]
    .filter(element => element.checkVisibility()) : [];
  const ids = elements.map(element => kind === 'task' ? element.dataset.task : element.dataset.list);
  const from = selection.kind === kind && selection.anchor !== null ? ids.indexOf(selection.anchor) : -1;
  const to = ids.indexOf(id);
  if (from < 0 || to < 0) {
    if (!selection.ids.has(id)) toggleSelection(kind, id);
    else selection.anchor = id;
    return;
  }
  for (const rangeId of ids.slice(Math.min(from, to), Math.max(from, to) + 1)) selection.ids.add(rangeId);
  paintSelection();
  announceSelection(kind);
}
function clearSelection() {
  if (!selection.ids.size) return false;
  selection.ids.clear();
  selection.anchor = null;
  paintSelection();
  return true;
}
// All selected task and note IDs, in the order they appear on the board (including selected subtasks).
function selectedTaskIdsInOrder() {
  if (selection.kind !== 'task') return [];
  const board = app.querySelector('#board');
  const elements = board ? [...board.querySelectorAll('[data-task]')] : [];
  return elements.map(element => element.dataset.task).filter(id => selection.ids.has(id));
}
// The selected items, in the order they appear on the board.
function selectedInOrder(kind) {
  if (selection.kind !== kind) return [];
  const board = app.querySelector('#board');
  const elements = board ? [...board.querySelectorAll(kind === 'task' ? '[data-task]' : ':scope > .list')] : [];
  const ids = elements.map(element => kind === 'task' ? element.dataset.task : element.dataset.list)
    .filter(id => selection.ids.has(id));
  if (kind !== 'task') return ids;
  // A selected subtask already travels with its selected parent.
  return ids.filter(id => !selection.ids.has(selectedElement('task', id)?.dataset.parentTask ?? ''));
}
// Dragging a selected item takes the others with it; dragging any other item lets the selection go.
function selectionBatch(kind, id) {
  const order = selectedInOrder(kind);
  if (!order.includes(id)) {
    clearSelection();
    return [];
  }
  if (order.length < 2) return [];
  if (kind === 'task') {
    // A subtask of the dragged task already comes along with it.
    const childIds = new Set([...app.querySelectorAll(`#board [data-parent-task="${CSS.escape(id)}"]`)].map(card => card.dataset.task));
    const tasks = order.filter(taskId => !childIds.has(taskId));
    pendingTaskBatch = { primaryId: id, order: tasks, categoryId: state.selectedId };
    return tasks.filter(taskId => taskId !== id);
  }
  pendingListBatch = { primaryId: id, order };
  return order.filter(listId => listId !== id);
}
// Holding Control/Command or Shift (as when selecting tasks) must not tick a task checkbox.
document.addEventListener('click', event => {
  if (!(event.ctrlKey || event.metaKey || event.shiftKey)) return;
  if (!event.target.closest?.('.task-check')) return;
  event.preventDefault();
  event.stopImmediatePropagation();
}, true);
document.addEventListener('keydown', event => {
  if (!(event.ctrlKey || event.metaKey || event.shiftKey) || event.key !== ' ') return;
  if (!event.target.closest?.('.task-check')) return;
  event.preventDefault();
}, true);
document.addEventListener('click', event => {
  const multi = event.ctrlKey || event.metaKey || event.shiftKey;
  if (!selection.ids.size && !multi) return;
  if (!multi || event.altKey) {
    if (!event.altKey) clearSelection();
    return;
  }
  const pick = event.shiftKey ? selectRange : toggleSelection;
  const board = event.target.closest('#board');
  if (!board || dragController?.isDragging()) return;
  const card = event.target.closest('[data-task]');
  const head = !card && event.target.closest('.list-head');
  if (card && !event.target.closest('a, label, input, textarea, [data-action="task.menu"]')
      && !card.querySelector('.task-inline-input')) {
    pick('task', card.dataset.task);
  } else if (head && !event.target.closest('[data-action], input')) {
    pick('list', head.closest('.list').dataset.list);
  } else return;
  event.preventDefault();
  event.stopImmediatePropagation();
});
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || event.defaultPrevented || !selection.ids.size || dialog.open || menu
      || dragController?.isDragging()) return;
  if (clearSelection()) announce('Selection cleared.');
});

function findTaskIn(category, taskId) {
  for (const list of category?.lists ?? []) {
    const task = list.tasks.find(task => task.id === taskId);
    if (task) return { list, task };
  }
  return null;
}
// Moves a task, with its subtasks, just before or after another task in the open category.
// Where a task is now, so Undo can put it back exactly: its list, slot, status and parent.
// The lists something in the given list can be moved to, in the workspace's order.
function taskMoveGroups(fromListId) {
  const home = state.categories.find(cat => cat.lists.some(list => list.id === fromListId))?.id ?? state.selectedId;
  return destinationListGroups(home, fromListId)
    .map(({ category, lists }) => ({ category, lists: lists.filter(list => list.id !== fromListId) }))
    .filter(group => group.lists.length);
}
// Moves a task, with its subtasks, or a note to the top of another list, from its menu, with an Undo.
function moveTaskToList(taskId, toCategoryId, toListId) {
  const from = locateTask(taskId);
  const target = state.categories.find(cat => cat.id === toCategoryId);
  const destination = target?.lists.find(list => list.id === toListId);
  if (!from || !destination || destination === from.list) return;
  const crossing = target !== from.category;
  const origin = taskOrigin(from.category, from.list, from.task);
  const note = isNote(from.task);
  const message = note ? (crossing ? p.noteMovedToCategory(destination.name, target.name) : p.noteMoved(destination.name))
    : crossing ? p.taskMovedToCategory(destination.name, target.name) : p.taskMoved(destination.name);
  const banner = { message, undoAction: 'task.undo-move', taskMoves: [origin], wrap: true };
  if (dispatch({
    type: 'task.move', categoryId: from.category.id, listId: from.list.id, taskId, toListId, index: 0, withSubtasks: true,
    ...(crossing && { toCategoryId }),
  }, { banner })) announce(`${message} Undo is available.`);
}
// The selected tasks a right-click on one of them acts on, when it is one of two or more; otherwise none.
function taskMenuBatch(card) {
  const order = card && selection.kind === 'task' && selection.ids.has(card.dataset.task) ? selectedInOrder('task') : [];
  return order.length > 1 ? order : null;
}
// Moves the selected tasks, each with its subtasks, to the top of another list in the order they had, with one Undo.
function moveTasksToList(taskIds, toCategoryId, toListId) {
  const target = state.categories.find(cat => cat.id === toCategoryId);
  const destination = target?.lists.find(list => list.id === toListId);
  if (!destination) return;
  const moves = [];
  let tried = 0, refusal = null;
  // The last goes first, so each lands above the ones after it.
  for (const taskId of [...taskIds].reverse()) {
    const from = locateTask(taskId);
    if (!from) continue;
    const origin = taskOrigin(from.category, from.list, from.task);
    const action = {
      type: 'task.move', categoryId: from.category.id, listId: from.list.id, taskId, toListId, index: 0, withSubtasks: true,
      ...(from.category !== target && { toCategoryId }),
    };
    tried++;
    if (dispatch(action, { render: false, refused: (error, before) => { refusal ??= { error, action, before }; } })) moves.push(origin);
  }
  clearSelection();
  renderApp();
  // When only some fit, the notice says so, and Undo puts back the ones that moved.
  if (!moves.length) {
    if (refusal?.error instanceof WorkspaceLimitError) showActionError(limitMessage(refusal.error, refusal.action, refusal.before));
    else if (refusal) showActionError(refusal.error.message);
    return;
  }
  const message = refusal ? partialMoveMessage(moves.length, tried, refusal.error instanceof WorkspaceLimitError ? refusal.error : null, destination.name)
    : target.id === state.selectedId ? p.tasksMoved(moves.length, destination.name)
    : p.tasksMovedToCategory(moves.length, destination.name, target.name);
  const banner = { message, undoAction: 'task.undo-move', taskMoves: moves, wrap: true };
  toasts.stage(banner);
  toasts.reveal(banner);
  announce(`${message} Undo is available.`);
}
function taskOrigin(category, list, task) {
  const done = Boolean(task.done);
  return { taskId: task.id, categoryId: category.id, listId: list.id, index: list.tasks.indexOf(task), done,
    parentId: task.parentId ?? null, completedIndex: done ? completedTasks(list.tasks).indexOf(task) : undefined,
    withSubtasks: taskChildren(list.tasks, task.id).length > 0 };
}

function placeTaskBeside(taskId, anchorId, before, fromCategory = current(), record = null) {
  const target = current();
  const from = findTaskIn(fromCategory, taskId);
  const to = findTaskIn(target, anchorId);
  if (!from || !to || from.task === to.task) return null;
  const { list: source, task } = from;
  const { list: destination } = to;
  const childIds = new Set(taskChildren(source.tasks, taskId).map(child => child.id));
  const { parents } = groupTasks(destination.tasks);
  let anchor = to.task;
  // A task with subtasks, or a note, can't sit among another task's subtasks, so it goes beside their parent.
  if ((childIds.size || isNote(task)) && parents.has(anchor.id)) anchor = destination.tasks.find(peer => peer.id === parents.get(anchor.id)) ?? anchor;
  // A note is never completed: beside a completed task, it goes after the open items instead.
  if (isNote(task) && anchor.done) {
    anchor = destination.tasks.filter(peer => !peer.done && peer !== task && !parents.has(peer.id)).at(-1);
    if (!anchor) {
      const crossing = fromCategory.id !== target.id;
      const origin = record && taskOrigin(fromCategory, source, task);
      if (!dispatch({
        type: 'task.move', taskId, listId: source.id, toListId: destination.id, index: 0, done: false, parentId: null, withSubtasks: false,
        ...(crossing && { categoryId: fromCategory.id, toCategoryId: target.id }),
      }, { render: false })) return null;
      record?.push(origin);
      return [source.id, destination.id];
    }
    before = false;
  }
  const done = anchor.done;
  const group = (done ? completedTasks(destination.tasks) : destination.tasks.filter(peer => !peer.done))
    .filter(peer => peer !== task && !childIds.has(peer.id));
  let at = group.indexOf(anchor);
  if (at < 0) return null;
  if (!before) {
    at += 1;
    while (group[at] && parents.get(group[at].id) === anchor.id) at += 1;
  }
  const parentId = childIds.size || isNote(task) ? null : parents.get(anchor.id) ?? null;
  const rest = destination.tasks.filter(peer => peer !== task && !childIds.has(peer.id));
  const next = group[at];
  const previous = group[at - 1];
  const index = next ? rest.indexOf(next) : previous ? rest.indexOf(previous) + 1 : rest.length;
  const crossing = fromCategory.id !== target.id;
  const action = {
    type: 'task.move', taskId, listId: source.id, toListId: destination.id, index, done, parentId,
    completedIndex: done ? at : undefined, withSubtasks: childIds.size > 0,
    ...(crossing && { categoryId: fromCategory.id, toCategoryId: target.id }),
  };
  const origin = record && taskOrigin(fromCategory, source, task);
  if (!dispatch(action, { render: false })) return null;
  record?.push(origin);
  return [source.id, destination.id];
}
// Puts the other selected tasks beside the one that was dragged, in the order they had on the board.
function placeTaskBatch(primaryId, record = null) {
  const batch = pendingTaskBatch;
  pendingTaskBatch = null;
  if (!batch || batch.primaryId !== primaryId) return [];
  const index = batch.order.indexOf(primaryId);
  const touched = new Set();
  let anchor = primaryId;
  let moved = 0;
  const place = (taskId, anchorId, before) => {
    // Every move saves a new workspace, so the source category is looked up again each time.
    const fromCategory = state.categories.find(cat => cat.id === batch.categoryId);
    const source = findTaskIn(fromCategory, taskId) ? fromCategory : current();
    const lists = placeTaskBeside(taskId, anchorId, before, source, record);
    if (!lists) return false;
    lists.forEach(id => touched.add(id));
    moved += 1;
    return true;
  };
  for (const taskId of batch.order.slice(index + 1)) {
    if (place(taskId, anchor, false)) anchor = taskId;
  }
  for (const taskId of batch.order.slice(0, index)) place(taskId, primaryId, true);
  if (moved) announce(`${moved + 1} tasks moved.`);
  return [...touched];
}
function dropTaskBatch(primaryId) {
  const lists = placeTaskBatch(primaryId);
  if (!lists.length) return;
  const onBoard = new Set(current()?.lists.map(list => list.id));
  const listIds = lists.filter(id => onBoard.has(id));
  slideTaskRows(listIds, () => renderApp(null, { listIds }));
}
// The selected tasks waited hidden during the drag. When they join the dropped one, they fade in and the rows
// around them slide over instead of jumping.
function slideTaskRows(listIds, change, timing = { duration: 200, easing: ease }) {
  const selector = listIds.map(id => `[data-list="${CSS.escape(id)}"] :is([data-task],.completed-section)`).join(',');
  const key = el => el.dataset.task ?? `completed-${el.closest('[data-list]').dataset.list}`;
  const before = selector && !reduce.matches && new Map([...app.querySelectorAll(selector)]
    .filter(el => el.getClientRects().length).map(el => [key(el), el.getBoundingClientRect()]));
  const listElement = id => app.querySelector(`#board [data-list="${CSS.escape(id)}"]`);
  const heights = before && new Map(listIds.map(id => [id, listElement(id)?.offsetHeight]));
  change();
  if (!before) return;
  for (const [id, height] of heights) {
    const list = listElement(id);
    if (!list || !height || list.offsetHeight === height) continue;
    // The list's edge grows or shrinks with the rows, while its scroller keeps the final size so nothing scrolls.
    const body = list.querySelector('.list-body');
    const content = body?.querySelector('.list-content');
    const fits = body && content && content.offsetHeight + parseFloat(getComputedStyle(body).paddingBottom) <= body.clientHeight + 0.5;
    if (body) {
      const viewport = { minHeight: `${body.offsetHeight}px`, ...(fits && { overflow: 'visible' }) };
      body.animate([viewport, viewport], timing);
    }
    list.animate({ height: [`${height}px`, `${list.offsetHeight}px`] }, timing);
  }
  for (const el of app.querySelectorAll(selector)) {
    if (!el.getClientRects().length) continue;
    const old = before.get(key(el));
    const rect = el.getBoundingClientRect();
    if (!old) el.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], timing);
    else if (old.top !== rect.top || old.left !== rect.left) {
      el.animate([{ transform: `translate(${old.left - rect.left}px, ${old.top - rect.top}px)` }, { transform: 'none' }], timing);
    }
  }
}
// Puts the other selected lists beside the one that was dragged, in the order they had on the board.
function dropListBatch(primaryId) {
  const batch = pendingListBatch;
  pendingListBatch = null;
  if (!batch || batch.primaryId !== primaryId) return;
  const index = batch.order.indexOf(primaryId);
  const placeBeside = (listId, anchorId, before) => {
    const lists = current()?.lists ?? [];
    const list = lists.find(list => list.id === listId);
    const rest = lists.filter(peer => peer !== list);
    const at = rest.findIndex(peer => peer.id === anchorId);
    if (!list || at < 0) return false;
    return dispatch({ type: 'list.move', listId, index: before ? at : at + 1 }, { render: false });
  };
  let anchor = primaryId;
  for (const listId of batch.order.slice(index + 1)) {
    if (placeBeside(listId, anchor, false)) anchor = listId;
  }
  for (const listId of batch.order.slice(0, index)) placeBeside(listId, primaryId, true);
  // The lists slide from where they were to their new places, and the ones that travelled brighten as they go.
  const listsOnBoard = () => [...app.querySelectorAll('#board > .list')];
  const before = !reduce.matches && new Map(listsOnBoard().filter(list => list.getClientRects().length)
    .map(list => [list.dataset.list, list.getBoundingClientRect()]));
  renderApp();
  announce(`${batch.order.length} lists moved.`);
  if (!before) return;
  const board = app.querySelector('#board');
  const travelled = new Set(batch.order.filter(id => id !== primaryId));
  const timing = { duration: 380, easing: 'cubic-bezier(.3,0,.2,1)' };
  // The travelled lists were off the board during the drag, so they fan out from where the dragged one landed.
  const landing = before.get(primaryId);
  const animations = listsOnBoard().flatMap(list => {
    const rect = list.getBoundingClientRect();
    const old = travelled.has(list.dataset.list) ? landing : before.get(list.dataset.list);
    if (!old || (old.left === rect.left && old.top === rect.top && !travelled.has(list.dataset.list))) return [];
    const from = { transform: `translate(${old.left - rect.left}px, ${old.top - rect.top}px)`,
      ...(travelled.has(list.dataset.list) && { opacity: 0 }) };
    return [list.animate([from, { transform: 'none', opacity: 1 }], timing)];
  });
  if (!animations.length) return;
  // Scroll snap would otherwise treat the lists' moving positions as snap points.
  board.classList.add('list-layout-moving');
  Promise.allSettled(animations.map(animation => animation.finished)).then(() => board.classList.remove('list-layout-moving'));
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
    },
  };
  if (!keepNavigation) categoryDrag = attachTabDrag({ ...options, tabs,
    onDrop: (id, index) => moveCategory(id, index, { render: false }) });
  const onFinish = () => listNavigation?.finishDrag();
  const taskDrag = attachTaskDrag({ ...options, board, onDrop: moveTask, previewChildren: previewTaskChildren,
    getBatch: id => selectionBatch('task', id), onBatchDrop: dropTaskBatch,
    categoryStrip: tabs, onCategoryOpen: carryTaskToCategory, onCategoryDrop: dropTaskFromCategory,
    categoryBar: document.querySelector('.category-bar'), listStrip: listTabs, onListOpen: id => showList(id, { animate: true }),
    // Hover can stay on the same row through a drop, so its opacity may never transition.
    onSettle: finishConversion,
    onListPreview: (id, distance) => listNavigation?.previewTask(id, distance), onFinish,
    isListCleared, onListCleared: celebrateClearedList, drawCompleted, getChildIds(listId, taskId) {
      const list = current()?.lists.find(list => list.id === listId);
      return list ? taskChildren(list.tasks, taskId).map(child => child.id) : [];
    } });
  let listDrag;
  const drags = [
    listDrag = attachListDrag({ ...options, board, onDrop: moveList, categoryStrip: tabs, onCategoryDrop: moveListToCategory,
      archiveTarget: isArchivedCategory(current()) ? null : app.querySelector('#desktop-category-archived'),
      onArchiveDrop: archiveLists,
      onCategoryOpen: carryListToCategory, onCarriedDrop: dropListFromCategory,
      getBatch: id => selectionBatch('list', id), onBatchDrop: dropListBatch,
      onPreview: (id, index) => listNavigation?.previewOrder(id, index), onFinish }),
    taskDrag,
    categoryDrag,
  ];
  let listTabDrag;
  if (listTabs) drags.push(listTabDrag = attachListTabDrag({
    ...options, strip: listTabs,
    // On phones a list tab goes to another category over the category icons, as a list does over the tabs.
    categoryStrip: document.querySelector('.category-bar'), onCategoryDrop: moveListToCategory,
    onCategoryOpen: carryListToCategory, onCarriedDrop: dropListFromCategory, onTabHold: openListReorder,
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
    resumeList: carried => listTabDrag?.resume(carried) || listDrag.resume(carried),
    isDragging: () => drags.some(drag => drag.isDragging()),
    isTracking: () => drags.some(drag => drag.isTracking()),
  };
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

// Collapsed category tabs, showing only their icons, name themselves in a tooltip.
/** Puts the sidebar's categories back where they were scrolled, or on first load brings the selected one into view. */
function revealCategoryTab(tabs, scrollTop) {
  if (tabs.scrollHeight <= tabs.clientHeight) return;
  if (scrollTop != null) {
    tabs.scrollTop = scrollTop;
    return;
  }
  const tab = tabs.querySelector('.category-tab[aria-selected="true"]');
  if (!tab) return;
  // Clear of the fades at the strip's ends, which its scroll padding covers.
  const fade = parseFloat(getComputedStyle(tabs).scrollPaddingBlockEnd) || 0;
  const strip = tabs.getBoundingClientRect();
  const rect = tab.getBoundingClientRect();
  if (rect.bottom > strip.bottom - fade) tabs.scrollTop += rect.bottom - strip.bottom + fade;
  else if (rect.top < strip.top + fade) tabs.scrollTop -= strip.top + fade - rect.top;
}

function syncSidebar() {
  const collapsed = sidebarCollapsed();
  syncSidebarResize();
  for (const tab of document.querySelectorAll('.category-tab')) {
    if (collapsed) tab.dataset.tooltip = tab.querySelector('.category-name').dataset.label;
    else delete tab.dataset.tooltip;
  }
  // New category and Archived show their names beside their icons; collapsed, the icons name themselves the way the
  // tabs do. Their accessible names stay the same either way.
  for (const [selector, name] of [['#desktop-category-add', t.newCategory], ['#desktop-category-archived', t.archivedCategories]]) {
    const row = document.querySelector(selector);
    if (!row) continue;
    if (collapsed) row.dataset.tooltip = name;
    else delete row.dataset.tooltip;
  }
}

function labelCategoryPanel() {
  const panel = document.querySelector('#category-panel');
  if (!panel || !state.selectedId) return;
  const compact = compactCategories();
  panel.setAttribute('role', compact ? 'group' : 'tabpanel');
  panel.setAttribute('aria-labelledby', compact ? 'category-heading' : `category-tab-${state.selectedId}`);
}

function updateSelectedCategory(previous, cat) {
  const next = document.getElementById(`category-tab-${cat.id}`);
  const indicator = previous.querySelector('.category-tab-indicator');
  previous.setAttribute('aria-selected', 'false');
  previous.tabIndex = -1;
  next.setAttribute('aria-selected', 'true');
  next.tabIndex = 0;
  next.querySelector('.category-tab-content').append(indicator);
  const pickerName = document.querySelector('#active-category .category-name');
  pickerName.textContent = cat.name;
  pickerName.parentElement.querySelector('.category-icon')?.remove();
  pickerName.insertAdjacentHTML('beforebegin', categoryIconHTML(cat));
  const share = document.querySelector('#category-share');
  share.hidden = !(account.id && isSharedCategory(cat));
  share.dataset.id = cat.id;
  const categoryMenu = document.querySelector('#category-menu');
  if (categoryMenu) {
    categoryMenu.hidden = false;
    categoryMenu.dataset.id = cat.id;
  }
  const heading = document.querySelector('#category-heading');
  heading.textContent = cat.name;
  categoryBar?.select(cat.id, { animate: !reduce.matches });
  revealCategoryTab(next.parentElement, null);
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
// On phones the category's name is the title above, with the people icon before it when shared. They fade with the
// lists, so the header and content change as one and the pulse on the bar's new tab is the only movement.
function animateCategorySwitch(previousId, nextId, board, listTabs) {
  if (reduce.matches || !board || !previousId || previousId === nextId) return;
  const ids = shownCategories(state).map(category => category.id);
  const direction = Math.sign(ids.indexOf(nextId) - ids.indexOf(previousId)) || 1;
  const slide = !isAndroid && !narrow.matches;
  const timing = { duration: 180, easing: ease };
  const motion = slide
    ? { opacity: [.4, 1], transform: [`translateX(${direction * 14}px)`, 'none'] }
    : { opacity: [.4, 1] };
  board.animate(slide
    ? { opacity: [.4, 1], translate: [`${direction * 14}px 0`, '0 0'] }
    : { opacity: [.4, 1] }, timing);
  listTabs?.animate({ opacity: [.4, 1] }, timing);
  const rootClasses = document.documentElement.classList;
  for (const part of document.querySelectorAll('#category-share,#category-heading,#category-menu')) {
    if (part.id === 'category-menu' && rootClasses.contains('menus-on-hover') && part.getAttribute('aria-expanded') !== 'true') {
      const nav = part.closest('.category-navigation');
      const shown = (rootClasses.contains('mouse-hover') && nav?.matches(':hover'))
        || (!rootClasses.contains('pointer-focus') && nav?.matches(':focus-within'));
      if (!shown) {
        if (slide) part.animate({ transform: motion.transform }, timing);
        continue;
      }
    }
    part.animate(motion, timing);
  }
}

function renderApp(focus = null, { addingList = false, switchingCategory = false, nextListId, listIds } = {}) {
  if (taskSearch.closing() || searchScreen.open || switchingCategory) taskSearch.close(false, { animate: false });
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
    const drawn = section.querySelectorAll('.completed-task-list > [data-task]').length;
    if (section.open && drawn) expandedCompleted.set(id, Math.max(drawn, COMPLETED_BATCH));
    else expandedCompleted.delete(id);
  }
  const outgoing = document.querySelector('#board');
  const boardScroll = addingFrom ?? outgoing?.scrollLeft ?? 0;
  const listScroll = captureListScroll(outgoing);
  const previousCategoryTab = document.querySelector('.category-tab[aria-selected="true"]');
  const previousCategory = previousCategoryTab?.dataset.id;
  // The desktop sidebar's categories scroll when there are more than fit; keep their place when the page is rebuilt.
  const categoryScroll = document.querySelector('.category-tabs')?.scrollTop;
  const previousListTabs = document.querySelector('.list-tabs');
  const listTabsScroll = previousListTabs?.scrollLeft || 0;
  const previousList = previousListTabs?.querySelector('[aria-current]')?.dataset.id;
  closeMenu(false);
  const cat = current();
  if (cat) applyCategoryListWidth(cat.id);
  settleTaskStatus?.();
  // An archived category has a place in the bar and the sidebar only while it is open, so opening or leaving one
  // draws them again.
  const keepNavigation = switchingCategory && Boolean(previousCategoryTab) && !isArchivedCategory(cat)
    && !previousCategoryTab.classList.contains('category-tab-archived');
  if (partialLists) {
    for (const [element, list] of partialLists) element.outerHTML = listHTML(list, expandedCompleted.get(list.id) ?? 0, firstTaskHint(state));
  } else if (keepNavigation) {
    document.querySelector('#category-panel').outerHTML = categoryPanelHTML(cat, expandedCompleted, '', firstTaskHint(state), openArchivedListId);
    updateSelectedCategory(previousCategoryTab, cat);
  } else {
    categoryBar?.disconnect();
    const loading = loadingStatus();
    // Focus stays on the board when the lists replace the loading status.
    const keepFocus = showingLoading && !loading
      && (document.activeElement === document.body || app.contains(document.activeElement));
    const listsArrived = showingLoading && !loading;
    app.innerHTML = workspaceHTML(state, cat, expandedCompleted, loading, openArchivedListId);
    showingLoading = Boolean(loading);
    if (keepFocus) app.querySelector('#main').focus({ preventScroll: true });
    if (listsArrived) fadeInFirstLists();
  }
  if (listArrivals.size) updateListArrivalHighlights();
  labelCategoryPanel();
  syncSidebar();
  toasts.render();
  const board = document.querySelector('#board');
  const tabs = document.querySelector('.category-tabs');
  if (tabs && !keepNavigation && !partialLists) revealCategoryTab(tabs, categoryScroll);
  const bar = document.querySelector('.category-bar');
  if (!keepNavigation && !partialLists) categoryBar = bar && attachCategoryBar(bar, {
    onChange: () => {
      markOverdueReminders();
      if (menu?.trigger.hidden) closeMenu(false, { animate: false });
    },
    onSelect: () => pulse('step'),
    onMore: () => pulse('step'),
    // Holding a category opens Manage categories, as its row in the More menu does.
    onHold: () => {
      if (dialog.open || categoryManager.open || taskScreen.open || dragController?.isDragging()) return false;
      if (tabIsStale()) {
        nudgeStaleWarning();
        return true;
      }
      pulse('pickup');
      manageCategories({ slideUp: true });
      return true;
    },
  });
  if (!partialLists) {
    boardNavigation = !isAndroid && board
      ? attachBoardNavigation(board, () => reduce.matches, canUseBoardArrowKeys) : null;
  }
  listPadding = observeListPadding(board, { narrow });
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
  paintSelection();
  restoreAddedTaskPulses();
  restoreAddedReminderPulses();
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
  // A Completed heading already says whether its section is open, so it isn't marked for its menu.
  if (!trigger.matches('summary')) trigger.setAttribute('aria-expanded', 'false');
  taskMenuCard(trigger)?.classList.remove('task-menu-open');
  element.inert = true;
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
// Deleting a list's completed tasks is for a tasks list that can be read, and in a shared list only its owner.
function canDeleteCompleted(list) {
  return !list.unavailable && (!isSharedList(list) || list.shared.owner === account.id);
}
function deleteCompletedButton(list, attrs) {
  return button('list.delete-completed', t.deleteCompleted, 'trash', 'danger-text',
    `${attrs} aria-haspopup="dialog"${list.tasks.some(task => task.done) ? '' : ' disabled'}`);
}
function showMenu(kind, id, trigger, point) {
  const fromTab = trigger.matches('.category-tab');
  const fromBar = trigger.id === 'category-bar-more';
  const choosingCategory = kind === 'category-picker';
  const acceptingShare = kind === 'share-accept';
  if (!fromTab && menu?.trigger === trigger && menu.kind === kind) return closeMenu();
  // With several tasks selected, a task's menu acts on all of them, and its Move to… keeps them.
  const batch = kind === 'task' ? taskMenuBatch(taskMenuCard(trigger)) : kind === 'task-move' ? menu?.batch ?? null : null;
  // A task outside the selection gets its own menu, and the selection goes, so it's clear what the menu acts on.
  if (kind === 'task' && !batch && taskMenuCard(trigger)) clearSelection();
  closeMenu(false, { animate: false });
  const el = document.createElement('div'); el.className = 'popover-menu'; el.setAttribute('role', 'menu');
  const label = acceptingShare ? t.inviteAcceptTo
    : choosingCategory ? (id ? t.moveToCategory : trigger.getAttribute('aria-label') || t.categories)
    : fromTab ? p.menu(trigger.querySelector('.category-name').textContent)
    : kind === 'task' ? trigger.getAttribute('aria-label') : kind === 'task-move' ? t.moveToList : 'List options';
  el.setAttribute('aria-label', label);
  const divider = '<div class="menu-divider" role="separator"></div>';
  if (acceptingShare) {
    // Accepting a shared list asks which category it goes in: the open one is ticked, and a full one can't take it.
    el.classList.add('category-picker-menu');
    const rows = destinationCategories(null).map(cat => button('shareInvite.accept-to', cat.name, categoryIcon(cat), '',
      `role="menuitemradio" aria-checked="${cat.id === state.selectedId}" data-id="${e(cat.id)}"${cat.lists.length >= LISTS_PER_CATEGORY ? ' disabled' : ''}`)).join('');
    el.innerHTML = `<div class="menu-section-label" role="presentation">${e(t.inviteAcceptTo)}</div>${rows}`;
  } else if (choosingCategory) {
    el.classList.add('category-picker-menu');
    const showSelection = !id && compactCategories() && !fromBar;
    // The phone's bar hides the categories that don't fit behind its More, whose menu holds only those and Manage
    // categories; the sidebar shows every one.
    const hidden = fromBar ? categoryBar?.hiddenIds : null;
    const destinations = (id ? destinationCategories(null) : shownCategories(state)).filter(cat => showSelection || (cat.id !== state.selectedId
      && (id || hidden?.has(cat.id))));
    const archivedCount = archivedCategories(state).length + archivedLists(state).length;
    const rows = destinations.map(cat => {
      const selected = showSelection && cat.id === state.selectedId;
      const role = showSelection ? `role="menuitemradio" aria-checked="${selected}"` : 'role="menuitem"';
      return button(id ? 'list.move-to-category' : 'category.select', cat.name, categoryIcon(cat), '',
        `${role} data-id="${cat.id}"${id ? ` data-list-id="${id}"` : ''}`);
    }).join('');
    if (id) el.innerHTML = rows;
    else {
      // The actions (Manage categories, and New category where it's offered) stay pinned at the top of the menu,
      // and only the categories below scroll when there are more than the screen holds.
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
    // Only what makes sense for many at once: moving them together, when none is a subtask (a subtask stays with its
    // parent), showing or hiding their checkboxes, and deleting them.
    const items = batch.map(locateTask).filter(Boolean);
    const notes = items.filter(({ task }) => isNote(task)).length;
    const tasks = items.length - notes;
    const sources = new Set(items.map(({ list }) => list.id));
    const movable = items.every(({ task }) => !task.parentId)
      && taskMoveGroups(sources.size === 1 ? [...sources][0] : null).length;
    const allSelected = selectedTaskIdsInOrder();
    const allItems = allSelected.map(locateTask).filter(Boolean);
    const allNotes = allItems.filter(({ task }) => isNote(task)).length;
    const allTasks = allItems.length - allNotes;
    const turnable = allItems.length && allItems.every(({ list }) => canTurnItems(list));
    const allSelectedSet = new Set(allSelected);
    const hasDetachedSubtasks = allItems.some(({ list, task }) =>
      !isNote(task) && taskChildren(list.tasks, task.id).some(child => !allSelectedSet.has(child.id)));
    const checkboxActions = !turnable ? ''
      : (allNotes ? button('task.menu-kind', t.addCheckboxes, 'checkbox', '', 'role="menuitem" data-kind="task"') : '')
        + (allTasks ? button('task.menu-kind', t.removeCheckboxes, 'checkbox', '', `role="menuitem" data-kind="note"${hasDetachedSubtasks ? ' aria-haspopup="dialog"' : ''}`) : '');
    el.setAttribute('aria-label', p.selectedItems(items.length, notes, tasks));
    el.innerHTML = (movable ? button('task.menu-move', p.moveTasksTo(items.length), 'move', '', 'role="menuitem" aria-haspopup="menu"') : '')
      + checkboxActions
      + (movable || checkboxActions ? divider : '')
      + button('task.delete', p.deleteItems(items.length, notes, tasks), 'trash', 'danger-text', 'role="menuitem"');
  } else if (kind === 'task') {
    // Content tools (checkbox, image, reminder) live inside the edit view; the card menu keeps item-level actions.
    const card = taskMenuCard(trigger);
    const note = trigger.closest('.note, #note-screen');
    const item = card && findTask(card.dataset.listId, card.dataset.task);
    // A subtask stays with its parent, and the task and note pages have their own list pickers.
    const movable = item && !item.parentId && !trigger.closest('dialog') && taskMoveGroups(card.dataset.listId).length;
    const moveTo = movable ? button('task.menu-move', t.moveTo, 'move', '', 'role="menuitem" aria-haspopup="menu"') : '';
    // On a task's or note's own page, the item turns once the page has gone back into its card.
    const screenId = trigger.closest('#task-screen') ? activeTaskScreen?.taskId : trigger.closest('#note-screen') ? activeNoteId : null;
    const screenTurn = !card && screenId && canTurnOnScreen(screenId)
      ? button('task.menu-kind', note ? t.addCheckbox : t.removeCheckbox, 'checkbox', '', 'role="menuitem"') : '';
    // A due reminder on a task goes as the task is completed; a note's is marked done here, or from its notification.
    const reminderDone = item && note && isOverdue(item) ? button('task.menu-reminder-done', t.reminderDone, 'check', '', 'role="menuitem"') : '';
    const itemActions = !item ? screenTurn : reminderDone + moveTo;
    el.innerHTML = (itemActions ? itemActions + divider : '')
      + button('task.delete', note ? t.deleteNote : t.deleteTask, 'trash', 'danger-text', 'role="menuitem"');
  } else if (kind === 'task-move') {
    // Lists are grouped under their categories, in the workspace's order.
    const card = taskMenuCard(trigger);
    const sources = new Set(batch?.map(id => locateTask(id)?.list.id));
    const groups = !card ? [] : batch ? taskMoveGroups(sources.size === 1 ? [...sources][0] : null)
      : taskMoveGroups(card.dataset.listId);
    const choice = (category, list) => button('task.move-to', list.name, null, '',
      `role="menuitem" data-id="${e(list.id)}" data-category-id="${e(category.id)}"`);
    const title = batch ? p.moveTasksTo(batch.length) : t.moveTo;
    const body = groups.map(({ category, lists }, index) => (groups.length > 1
      ? `${index ? divider : ''}<div class="menu-section-label task-move-category" role="presentation">${categoryIconHTML(category)}<span>${e(category.name)}</span></div>
        <div role="group" aria-label="${e(category.name)}">${lists.map(list => choice(category, list)).join('')}</div>`
      : lists.map(list => choice(category, list)).join(''))).join('');
    el.classList.add('task-move-menu');
    // The title stays pinned at the top while categories and their indented lists scroll beneath it.
    el.innerHTML = `<div class="task-move-title" role="presentation">${e(title)}</div><div class="menu-scroll" role="none">${body}</div>`;
  } else if (kind === 'completed') {
    // A right-click on a list's Completed heading offers what is done with those tasks.
    const list = current()?.lists.find(list => list.id === id);
    el.setAttribute('aria-label', trigger.textContent.trim());
    el.innerHTML = list ? deleteCompletedButton(list, `role="menuitem" data-id="${id}"`) : '';
  } else if (id) {
    const attrs = `role="menuitem" data-id="${id}"`;
    const list = kind === 'list' ? current()?.lists.find(list => list.id === id) : null;
    const isCategory = kind === 'category';
    if (list) el.classList.add('list-sort-menu');
    if (isCategory) el.classList.add('category-options-menu');
    const sortOptions = list ? `<div class="menu-divider" role="separator"></div>
      <div class="menu-section-label" role="presentation">Sort by</div>
      <div role="group" aria-label="Sort by">${[['manual', 'My order'], ['name', 'By name'], ['reminder', 'By reminder']].map(([order, label]) => {
        const selected = sortOrderOf(list) === order;
        return button('list.set-sort', label, 'check', '',
          `role="menuitemradio" aria-checked="${selected}" data-id="${id}" data-sort-order="${order}"`);
      }).join('')}</div>` : '';
    // List options holds only what acts on the list itself. On phones New list is the plus beside the tabs, and
    // the lists are reordered by holding a tab, so nothing here acts on the whole category.
    // Actions on the list come first, then sorting as a section of its own, then the deletes.
    // A category is shared from its own menu, and a shared one keeps its deleted lists for anyone in it to restore.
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
    // Only a shared list's owner deletes its completed tasks for good. Someone it was shared with deletes it for
    // themself alone, which takes them off the list. Its owner is asked which: for themself, which passes the list
    // to someone else on it, or for everyone, which the Share page offers too.
    // A list in a shared category is deleted for everyone in it, and is shared with the category, not on its own.
    const sharedList = isSharedList(list) && !inSharedCategory(list);
    const listOwner = !sharedList || list?.shared?.owner === account.id;
    const sharedCat = menuCategory && isSharedCategory(menuCategory);
    const catOwner = !sharedCat || menuCategory?.sharedCategory?.owner === account.id;
    const deleteCompleted = list && canDeleteCompleted(list) ? deleteCompletedButton(list, attrs) : '';
    const deleteLabel = sharedCat && !catOwner ? t.categoryLeaveMenu : `Delete ${kind}`;
    const deletes = deleteCompleted + (!sharedList ? button(`${kind}.delete`, deleteLabel, 'trash', 'danger-text', attrs)
      : shared ? button('list.leave', listOwner ? t.listLeave : t.listLeaveMenu, 'trash', 'danger-text', `${attrs} aria-haspopup="dialog"`) : '');
    // A category or list is archived from its own menu, and an archived one, open, unarchived from it too.
    const archive = menuCategory
      ? (isArchivedCategory(menuCategory) ? button('category.unarchive', t.unarchive, 'unarchive', '', attrs)
        : shownCategories(state).filter(cat => !isArchivedCategory(cat)).length > 1 ? button('category.archive', t.archiveCategory, 'archive', '', attrs) : '')
      : list && !isArchivedCategory(current())
        ? (isArchivedList(list) ? button('list.unarchive', t.unarchive, 'unarchive', '', attrs)
          : button('list.archive', t.archiveList, 'archive', '', attrs))
        : '';
    const listShareItem = list && shared && !list.unavailable
      ? (inSharedCategory(list)
        ? button('category.share', p.sharedWithCategory(current()?.name ?? t.sharedCategory), 'people', '', `role="menuitem" data-id="${current()?.id ?? ''}" aria-haspopup="dialog"`)
        : button('list.share', sharedList ? t.sharing : t.shareList, 'people', '', `${attrs} aria-haspopup="dialog"`))
      : '';
    el.innerHTML = (list?.unavailable ? '' : button(`${kind}.rename`, kind === 'list' ? 'Rename list' : t.renameCategory, 'edit', '', attrs))
      + archive + shareCategory
      + listShareItem
      + (kind === 'list' && destinationCategories(null).filter(cat => cat.id !== state.selectedId).length && compactCategories()
        ? button('list.move-picker', t.moveToCategory, 'move', '', attrs) : '')
      + sortOptions
      + listWidthOptions
      + (deletes ? divider + deletes : '');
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
  const heightCap = kind === 'task-move' ? Math.min(520, Math.round(viewportBottom * 0.65)) : Infinity;
  const openAbove = !point && Math.min(el.offsetHeight, heightCap) > spaceBelow && spaceAbove > spaceBelow;
  const available = point ? viewportBottom - 2 * margin : Math.max(0, openAbove ? spaceAbove : spaceBelow);
  el.style.maxHeight = `${Math.min(available, heightCap)}px`;
  const width = el.offsetWidth, height = el.offsetHeight;
  const fromListTab = trigger.matches('.list-tab');
  const anchorLeft = fromListTab ? innerWidth - width - margin
    : fromTab || trigger.id === 'category-menu' || (choosingCategory && !id && !fromBar) ? rect.left
    : rect.right - width;
  const anchorTop = openAbove ? rect.top - height - gap : rect.bottom + gap;
  const left = Math.max(margin, Math.min(innerWidth - width - margin, point?.x ?? anchorLeft));
  const top = Math.max(margin, Math.min(viewportBottom - height - margin, point?.y ?? anchorTop));
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
  const originX = Math.max(0, Math.min(width, (point?.x ?? rect.left + rect.width / 2) - left));
  const originY = point ? Math.max(0, Math.min(height, point.y - top)) : openAbove ? height : 0;
  el.style.transformOrigin = `${originX}px ${originY}px`;
  const collapsedTransform = `translateY(${originY > height / 2 ? 4 : -4}px) scale(.97)`;
  menu = { element: el, backdrop, trigger, kind, point, collapsedTransform, batch };
  if (!reduce.matches) {
    el.animate([{ opacity: 0, transform: collapsedTransform }, { opacity: 1, transform: 'none' }], {
      duration: 165, easing: ease, fill: 'backwards',
    });
  }
  if (!trigger.matches('summary')) trigger.setAttribute('aria-expanded', 'true');
  taskMenuCard(trigger)?.classList.add('task-menu-open');
  el.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
  trackOverlayHistory();
}
// The manager shows either categories or the active category's lists, plus archived items when requested.
let managerMode = 'categories';
let managerShowsArchived = false;
// The archived categories were reached from the manager, so Back returns to it.
let archivedFromManager = false;
function renderCategoryManager(focusId, action) {
  hideTooltip(categoryManager);
  categoryManagerDrag?.cancel();
  const content = categoryManager.querySelector('.category-manager-categories');
  const archived = archivedCategories(state);
  const archivedListEntries = archivedLists(state);
  const hasArchived = archived.length || archivedListEntries.length;
  if (managerShowsArchived) {
    categoryManagerDrag = null;
    const categoryRows = archived.length
      ? `${archivedListEntries.length ? `<h3 class="archived-section-heading">${t.archivedCategoriesHeading}</h3>` : ''}<ol class="archived-category-rows" role="list">${archived.map(category => {
        const { id, name } = category;
        const attrs = `data-id="${id}"`;
        return `<li data-managed-category="${id}">
          <button type="button" class="managed-category-edit" data-action="category.open-archived" ${attrs} aria-label="${e(p.openName(name))}">
            ${categoryIconHTML(category)}<span class="managed-category-name">${e(name)}</span>
          </button>
          ${iconButton('category.unarchive', p.unarchiveName(name), 'unarchive', attrs, t.unarchive)}
          ${iconButton('category.delete', `Delete ${name}`, 'trash', attrs, t.delete)}</li>`;
      }).join('')}</ol>` : '';
    const listRows = archivedListEntries.length
      ? `${archived.length ? `<h3 class="archived-section-heading">${t.archivedListsHeading}</h3>` : ''}<ol class="archived-category-rows" role="list">${archivedListEntries.map(({ category, list }) => {
        const { id, name } = list;
        const attrs = `data-id="${id}" data-category-id="${category.id}"`;
        const sharedList = isSharedList(list) && !inSharedCategory(list);
        return `<li data-managed-list="${id}">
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
    if (action) (content.querySelector(`[data-managed-category="${focusId}"] [data-action="${action}"], [data-managed-list="${focusId}"] [data-action="${action}"]`) || managerCloseButton()).focus();
    return;
  }
  if (managerMode === 'lists') {
    const cat = current();
    const activeLists = cat ? cat.lists.filter(list => !isArchivedList(list)) : [];
    const rows = activeLists.map(list => {
      const { id, name } = list;
      const attrs = `data-id="${id}"`;
      const sharedStandalone = isSharedList(list) && !inSharedCategory(list);
      return `<li data-managed-list="${id}">
        ${reorderHandleHTML(name, 'category-drag-handle', 'list-reorder-help', activeLists.length === 1)}
        <button type="button" class="managed-category-edit" data-action="list.rename-dialog" ${attrs} aria-label="${e(`Rename ${name}`)}">
          <span class="managed-category-name">${e(name)}</span>
          ${sharedStandalone ? icon('people') : ''}
        </button>
        ${!sharedStandalone ? iconButton('list.archive', p.archiveName(name), 'archive', attrs, t.archiveList) : ''}
        ${iconButton('list.delete', `Delete ${name}`, 'trash', attrs, t.delete)}</li>`;
    });
    content.innerHTML = (rows.length ? `<ol class="managed-categories" role="list">${rows.join('')}</ol>`
      : `<p class="dialog-description">${t.emptyCategory}</p>`)
      + (hasArchived ? `<button type="button" class="archived-categories-link" data-action="category.archived-view" aria-haspopup="dialog">
          ${icon('archive')}<span>${t.archivedCategoriesTitle}</span>${icon('chevron-right')}</button>` : '');
    const listEl = content.querySelector('.managed-categories');
    categoryManagerDrag = listEl && activeLists.length > 1 ? attachListReorderDrag({
      ...dragFeedback, dialog: categoryManager, list: listEl,
      onDrop(id, index) {
        const activeId = app.querySelector('.list-tab[aria-current]')?.dataset.id;
        moveList(id, index, { render: true });
        if (activeId) showList(activeId);
      },
    }) : null;
    if (categoryManager.open) observeCategoryManagerLayout();
    if (action) {
      const control = content.querySelector(`[data-managed-list="${focusId}"] [data-action="${action}"]`)
        || managerCloseButton();
      control.focus();
    }
    return;
  }
  const active = state.categories.filter(category => !isArchivedCategory(category));
  const rows = active.map(category => {
    const { id, name } = category;
    const attrs = `data-id="${id}"`;
    // The handle leads, as in a reorder list; tapping the category itself edits it, and delete waits at the far
    // end, quiet until pressed, so the row reads as the category rather than as its riskiest action. Archive sits
    // beside it, while another category stays in use.
    return `<li data-managed-category="${id}">
      ${reorderHandleHTML(name, 'category-drag-handle', 'category-manager-drag-help', active.length === 1)}
      <button type="button" class="managed-category-edit" data-action="category.rename" ${attrs} aria-label="${e(`Edit ${name}`)}">
        ${categoryIconHTML(category)}<span class="managed-category-name">${e(name)}</span>
      </button>
      ${active.length > 1 ? iconButton('category.archive', p.archiveName(name), 'archive', attrs, t.archiveCategory) : ''}
      ${iconButton('category.delete', `Delete ${name}`, 'trash', attrs, t.delete)}</li>`;
  });
  // The archived categories and lists are a step away, behind a button at the foot.
  content.innerHTML = (rows.length ? `<ol class="managed-categories" role="list">${rows.join('')}</ol>`
    : `<p class="dialog-description">${t.noCategoriesToEdit}</p>`)
    + (hasArchived ? `<button type="button" class="archived-categories-link" data-action="category.archived-view" aria-haspopup="dialog">
        ${icon('archive')}<span>${t.archivedCategoriesTitle}</span>${icon('chevron-right')}</button>` : '');
  const list = content.querySelector('.managed-categories');
  categoryManagerDrag = list ? attachCategoryDrag({
    ...dragFeedback, list, dialog: categoryManager, onDrop: moveCategory,
  }) : null;
  if (categoryManager.open) observeCategoryManagerLayout();
  if (action) {
    const row = content.querySelector(`[data-managed-category="${focusId}"]`);
    const control = row?.querySelector(`[data-action="${action}"]`)
      || managerCloseButton();
    control.focus();
  }
}
function cancelCategoryManagerMotion() {
  for (const animation of categoryManagerMotion) animation.cancel();
  categoryManagerMotion = [];
  categoryManager.classList.remove('page-moving');
  categoryManager.querySelector(':scope > .account-panel-outgoing')?.remove();
}
function manageCategories({ slideUp = false, archived = false, trigger = null } = {}) {
  const fromSettings = dialog.open && isSettingsPanel();
  const fromSidebar = !fromSettings && Boolean(sidebarOf(trigger));
  let outgoing = null;
  if (fromSettings) {
    const settingsPage = dialog.querySelector('.settings-page');
    if (settingsPage) settingsScrollTop = settingsPage.parentElement.scrollTop;
    if (!reduce.matches) outgoing = snapshotAccountPanel(dialog, dialog.getBoundingClientRect());
  }
  if (dialog.open) closeDialog(true, { silent: true });
  closeMenu();
  cancelCategoryManagerMotion();
  categoryManager.classList.remove('category-manager-closing', 'dialog-closing', 'dialog-navigating', 'account-panel-dialog', 'beside');
  if (fromSettings || fromSidebar) {
    categoryManager.removeAttribute('data-category-positioned');
    categoryManager.removeAttribute('data-full-screen');
    categoryManager.removeAttribute('data-slide-up');
    categoryManager.classList.add('account-panel-dialog');
    if (fromSettings) categoryManager.classList.add('dialog-navigating');
    positionAccountPanel(categoryManager, fromSettings ? settingsTrigger() : trigger);
  } else {
    categoryDialogPosition.prepare();
    categoryManager.toggleAttribute('data-slide-up', Boolean(slideUp && fullScreenManager()));
  }
  managerMode = 'categories';
  managerShowsArchived = archived;
  archivedFromManager = false;
  renderCategoryManagerShell();
  refreshStatus();
  categoryManager.showModal();
  observeCategoryManagerLayout();
  if (fromSettings && outgoing) {
    const motion = categoryManagerMotion = animateAccountPanelNavigation(categoryManager, 'forward', outgoing);
    categoryManager.classList.add('page-moving');
    void Promise.allSettled(motion.map(animation => animation.finished)).then(() => {
      if (categoryManagerMotion === motion) categoryManager.classList.remove('page-moving');
    });
  } else if (fromSidebar || (!fromSettings && fullScreenManager())) playSound('bladeOpen');
  toasts.render();
  categoryManager.querySelector('#category-manager-title').focus({ preventScroll: true });
  trackOverlayHistory();
}
// The manager's frame: its title, its header's Back or Close, and its footer, for the view it shows.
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
  (managerShowsArchived ? '' : addAction)
    + button('category.manage-close', t.done, null, 'primary-button'),
  { wide: true, titleId: 'category-manager-title', headerBack: back, headerClose: !back, headerBladeClose: fromSidebar && !back, closeAction: 'category.manage-close' });
  const backButton = categoryManager.querySelector('[data-action="dialog.back"]');
  if (backButton) {
    backButton.onclick = managerShowsArchived && archivedFromManager
      ? () => switchCategoryManagerView(false) : () => returnToSettingsFromCategoryManager();
  }
  renderCategoryManager();
}
// Manage categories and its archived categories swap in place, inside the one dialog.
function switchCategoryManagerView(archived) {
  if (!categoryManager.open) return;
  categoryManagerDrag?.cancel();
  managerShowsArchived = archived;
  archivedFromManager = archived;
  renderCategoryManagerShell();
  refreshStatus();
  if (categoryManager.open) observeCategoryManagerLayout();
  const focus = archived ? categoryManager.querySelector('#category-manager-title')
    : categoryManager.querySelector('[data-action="category.archived-view"]') || categoryManager.querySelector('#category-manager-title');
  focus.focus({ preventScroll: true });
}
function returnToSettingsFromCategoryManager() {
  if (!categoryManager.open || !categoryManagerFromSettings()) return;
  categoryManagerDrag?.cancel();
  cancelCategoryManagerMotion();
  const outgoing = !reduce.matches ? snapshotAccountPanel(categoryManager, categoryManager.getBoundingClientRect()) : null;
  categoryManager.close();
  settings('category.manage', { outgoing, fromManager: true });
}
// When opened by holding a category icon on the bottom bar, it slides back down unless `animate` is false.
function closeCategoryManager({ animate = true } = {}) {
  if (!categoryManager.open || categoryManager.classList.contains('category-manager-closing') || categoryManager.classList.contains('dialog-closing')) return;
  categoryManagerDrag?.cancel();
  const fullScreen = fullScreenManager();
  const blade = categoryManager.classList.contains('account-panel-dialog');
  const slideUp = categoryManager.hasAttribute('data-slide-up');
  if (fullScreen || blade) playSound('bladeClose');
  if (blade && animate && !reduce.matches) {
    categoryManager.classList.add('dialog-closing');
    categoryManager.firstElementChild.inert = true;
    const finish = () => {
      if (categoryManager.classList.contains('dialog-closing')) categoryManager.close();
    };
    requestAnimationFrame(() => {
      const motion = categoryManager.getAnimations({ subtree: true });
      if (motion.length) Promise.all(motion.map(animation => animation.finished)).then(finish, finish);
      else finish();
    });
    return;
  }
  if (!slideUp || !animate) return categoryManager.close();
  categoryManager.classList.add('category-manager-closing');
  categoryManager.firstElementChild.inert = true;
  const finish = () => {
    if (categoryManager.classList.contains('category-manager-closing')) categoryManager.close();
  };
  // The slide is a transition: wait for it to start before collecting it.
  requestAnimationFrame(() => {
    const motion = categoryManager.getAnimations();
    if (motion.length) Promise.all(motion.map(animation => animation.finished)).then(finish, finish);
    else finish();
  });
}
function openListReorder() {
  const cat = current();
  if (!cat || dialog.open || categoryManager.open || taskScreen.open || dragController?.isDragging()) return false;
  activeInlineEdit?.();
  closeMenu(false);
  listNavigation?.interrupt();
  cancelCategoryManagerMotion();
  categoryManager.classList.remove('category-manager-closing', 'dialog-closing', 'dialog-navigating', 'account-panel-dialog', 'beside');
  categoryDialogPosition.prepare();
  categoryManager.toggleAttribute('data-slide-up', Boolean(fullScreenManager()));
  managerMode = 'lists';
  managerShowsArchived = false;
  archivedFromManager = false;
  renderCategoryManagerShell();
  refreshStatus();
  categoryManager.showModal();
  observeCategoryManagerLayout();
  if (fullScreenManager()) playSound('bladeOpen');
  toasts.render();
  categoryManager.querySelector('#category-manager-title').focus({ preventScroll: true });
  trackOverlayHistory();
  pulse('pickup');
  return true;
}
function renameListDialog(id, returnTo) {
  const cat = current();
  const list = cat?.lists.find(item => item.id === id);
  if (!list) return;
  const field = `<input id="dialog-name" type="text" maxlength="${LIST_NAME_LIMIT}" value="${e(list.name)}" required autofocus
    autocapitalize="sentences" autocomplete="off" data-1p-ignore data-bwignore="true" aria-label="${t.listName}" placeholder="${t.listName}">
    ${workspaceLimitHTML}`;
  const actions = `${button('dialog.close', t.cancel, null, 'secondary-button')}
    <button class="primary-button" type="submit">${t.save}</button>`;
  openDialog(compactDialogHTML(t.renameList, field, actions, { form: true }), returnTo);
  const input = dialog.querySelector('#dialog-name');
  input.setSelectionRange(input.value.length, input.value.length);
  dialogDirty = () => input.value.trim() !== list.name;
  input.addEventListener('input', () => input.setCustomValidity(''));
  dialog.querySelector('form').addEventListener('submit', event => {
    event.preventDefault();
    const name = input.value.trim();
    if (!name) return;
    if (!hasListTitleText(name)) {
      input.setCustomValidity(t.listNameNeedsText);
      input.reportValidity();
      return;
    }
    if (name !== list.name) {
      if (!dispatch({ type: 'list.rename', categoryId: cat.id, listId: id, name }, { message: p.renamed(name) })) return;
    }
    closeDialog(true);
    if (categoryManager.open) renderCategoryManager(id, 'list.rename-dialog');
  });
}
function cancelDialogMotion() {
  for (const animation of dialogMotion) animation.cancel();
  dialogMotion = [];
  dialog.classList.remove('page-moving');
  dialog.querySelector(':scope > .account-panel-outgoing')?.remove();
}
function openDialog(content, returnTo, direction, { accountPanel = false, outgoing: externalOutgoing = null, navigating: externalNavigating = false } = {}) {
  taskSearch.close(true, { animate: false });
  dialogReturn = menu?.trigger || returnTo || document.activeElement;
  closeMenu(false);
  // A dialog asked from the manager opens over it where it fills the screen or sits in Settings, and elsewhere in its place.
  if (categoryManager.open && categoryManager.contains(dialogReturn) && !fullScreenManager() && !categoryManagerFromSettings()) categoryManager.close();
  dialog.classList.remove('dialog-closing');
  const navigating = Boolean(accountPanel && direction && (dialog.open || externalNavigating));
  // Start from the visible bounds if the user reverses direction mid-transition.
  const from = navigating && !reduce.matches ? (externalNavigating ? true : dialog.getBoundingClientRect()) : null;
  const outgoing = externalOutgoing || (from && dialog.classList.contains('account-panel-dialog') ? snapshotAccountPanel(dialog, from) : null);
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
  if (from) {
    // `page-moving` lasts while one page gives way to the next, so the blade's edge can stay still as they move.
    const motion = dialogMotion = animateAccountPanelNavigation(dialog, direction, outgoing);
    dialog.classList.add('page-moving');
    void Promise.allSettled(motion.map(animation => animation.finished)).then(() => {
      if (dialogMotion === motion) dialog.classList.remove('page-moving');
    });
  }
  trackOverlayHistory();
}
// Asked on top of the dialog, as the task screen asks about a draft, so the form underneath stays exactly as it was.
function confirmDiscard() {
  if (dialog.querySelector(':scope > .discard-confirmation')) return;
  const confirmation = document.createElement('dialog');
  confirmation.className = 'discard-confirmation';
  confirmation.setAttribute('role', 'alertdialog');
  confirmation.setAttribute('aria-labelledby', 'discard-title');
  confirmation.setAttribute('aria-describedby', 'discard-description');
  confirmation.innerHTML = compactDialogHTML(t.discardTitle,
    `<p id="discard-description" class="dialog-description">${t.discardBody}</p>`,
    `${button('dialog.keep', t.keepEditing, null, '', 'autofocus')}${button('dialog.discard', t.discard, null, 'danger-text')}`,
    { titleId: 'discard-title' });
  confirmation.addEventListener('close', () => {
    confirmation.remove();
    if (dialog.open) dialog.querySelector('input:not([type="checkbox"],[type="radio"]),textarea')?.focus({ preventScroll: true });
  });
  dismissOnBackdrop(confirmation, () => confirmation.close(), () => true);
  dialog.append(confirmation);
  confirmation.showModal();
}
function closeDialog(force = false, { silent = false } = {}) {
  if (accountActionPending) return;
  if (!force && dialogDirty()) {
    confirmDiscard();
    return;
  }
  dialog.querySelector(':scope > .discard-confirmation')?.close();
  listReorderDrag?.cancel();
  listReorderDrag = null;
  cancelDialogMotion();
  // Settings closing at once, as when a click on the sidebar goes through it, sounds as its slide away does.
  if (!silent && isSettingsPanel() && !dialog.classList.contains('dialog-closing')) playSound('bladeClose');
  dialog.close();
  const returnTo = dialog.classList.contains('account-panel-dialog') ? settingsTrigger() : dialogReturn;
  dialogReturn = null;
  dialog.classList.remove('dialog-closing', 'dialog-navigating', 'page-moving', 'account-panel-dialog', 'beside');
  delete dialog.dataset.categoryTrigger;
  dialogDirty = () => false;
  if (categoryManager.contains(returnTo) && !categoryManager.open) {
    categoryDialogPosition.prepare();
    categoryManager.showModal();
    observeCategoryManagerLayout();
  }
  if (categoryManager.contains(returnTo)) toasts.render();
  if (returnTo?.isConnected && !returnTo.closest('[inert],[hidden]')) returnTo.focus({ preventScroll: true });
  else document.querySelector('#main')?.focus({ preventScroll: true });
}
function positionFullScreenDialogs() {
  positionFullScreenDialog(searchScreen);
  if (activeTaskScreen) positionFullScreenDialog(taskScreen);
  if (activeNote) positionFullScreenDialog(noteScreen);
}
// Active new-item pulses, kept across a board redraw so a sync or re-render doesn't cut a landing glow short.
const addedTaskPulses = new Map();
const TASK_ADDED_DURATION = 420;
const TASK_SAVED_DURATION = 1400;
function applyAddedTaskPulse(card, id, pulse, elapsed = 0) {
  const { saved } = pulse;
  const settle = saved
    ? ['task-saved-settle', 'task-saved-block-settle']
    : ['task-added-settle', 'task-added-block-settle'];
  card.classList.add('task-added');
  card.classList.toggle('task-saved', saved);
  const highlight = card.querySelector(':scope > .task-highlight');
  const check = card.querySelector('.task-check > span');
  if (elapsed > 0) {
    if (highlight) highlight.style.animationDelay = `-${elapsed}ms`;
    if (check) check.style.animationDelay = saved ? `calc(var(--duration-quick) - ${elapsed}ms)` : `-${elapsed}ms`;
  }
  card.addEventListener('animationend', function done(event) {
    if (!settle.includes(event.animationName)) return;
    card.classList.remove('task-added', 'task-saved');
    if (highlight) highlight.style.animationDelay = '';
    if (check) check.style.animationDelay = '';
    if (addedTaskPulses.get(id) === pulse) addedTaskPulses.delete(id);
    card.removeEventListener('animationend', done);
  });
}
// A new task lands with the add sound's pop: its box springs in and the row glows for a moment.
// `saved` holds the glow longer, for a task whose sheet just closed: the eye is still coming back to the board.
function markAddedTasks(ids, { saved = false } = {}) {
  if (reduce.matches) return;
  const now = performance.now();
  const duration = saved ? TASK_SAVED_DURATION : TASK_ADDED_DURATION;
  for (const id of ids) {
    const pulse = { saved, startedAt: now, duration };
    addedTaskPulses.set(id, pulse);
    const card = app.querySelector(`[data-task="${CSS.escape(id)}"]`);
    if (card) applyAddedTaskPulse(card, id, pulse, 0);
  }
}
function restoreAddedTaskPulses() {
  if (reduce.matches || !addedTaskPulses.size) return;
  const now = performance.now();
  for (const [id, pulse] of [...addedTaskPulses]) {
    const elapsed = now - pulse.startedAt;
    if (elapsed >= pulse.duration) {
      addedTaskPulses.delete(id);
      continue;
    }
    const card = app.querySelector(`[data-task="${CSS.escape(id)}"]`);
    if (card && !card.classList.contains('task-added')) applyAddedTaskPulse(card, id, pulse, elapsed);
  }
}
// Active reminder-creation pulses, kept across a board redraw just like addedTaskPulses.
const addedReminderPulses = new Map();
function applyAddedReminderPulse(card, id, pulse, elapsed = 0) {
  const row = card.querySelector('.reminder-chip-row');
  if (!row) return;
  row.classList.add('reminder-added');
  const chip = row.querySelector('.reminder-chip');
  const bell = chip?.querySelector('svg');
  if (elapsed > 0) {
    if (chip) chip.style.animationDelay = `-${elapsed}ms`;
    if (bell) bell.style.animationDelay = `-${elapsed}ms`;
  }
  row.addEventListener('animationend', function done(event) {
    if (event.animationName !== 'reminder-added-settle') return;
    row.classList.remove('reminder-added');
    if (chip) chip.style.animationDelay = '';
    if (bell) bell.style.animationDelay = '';
    if (addedReminderPulses.get(id) === pulse) addedReminderPulses.delete(id);
    row.removeEventListener('animationend', done);
  });
}
function markAddedReminder(id) {
  if (reduce.matches) return;
  const pulse = { startedAt: performance.now(), duration: TASK_ADDED_DURATION };
  addedReminderPulses.set(id, pulse);
  const card = app.querySelector(`[data-task="${CSS.escape(id)}"]`);
  if (card) applyAddedReminderPulse(card, id, pulse, 0);
}
function restoreAddedReminderPulses() {
  if (reduce.matches || !addedReminderPulses.size) return;
  const now = performance.now();
  for (const [id, pulse] of [...addedReminderPulses]) {
    const elapsed = now - pulse.startedAt;
    if (elapsed >= pulse.duration) {
      addedReminderPulses.delete(id);
      continue;
    }
    const card = app.querySelector(`[data-task="${CSS.escape(id)}"]`);
    if (card && !card.querySelector('.reminder-chip-row.reminder-added')) applyAddedReminderPulse(card, id, pulse, elapsed);
  }
}
function captureReminderRemoval(card) {
  if (reduce.matches || !card) return null;
  const row = card.querySelector('.reminder-chip-row');
  if (!row) return null;
  return { beforeHeight: card.getBoundingClientRect().height, html: row.outerHTML };
}
function animateReminderRemoval(taskId, captured) {
  if (!captured || reduce.matches) return;
  const card = app.querySelector(`[data-task="${CSS.escape(taskId)}"]`);
  const text = card?.querySelector('.task-text');
  if (!card || !text || text.querySelector('.reminder-chip-row')) return;
  const gap = captured.beforeHeight - card.getBoundingClientRect().height;
  if (gap < 0.5) return;
  const wrapper = document.createElement('div');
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
function revealTask(card, block = 'nearest') {
  const completed = card.closest('.completed-section');
  if (completed) completed.open = true;
  showList(card.dataset.listId);
  const alignment = block === 'center' && card.offsetHeight > card.closest('.list-body').clientHeight ? 'start' : block;
  card.scrollIntoView({ block: alignment, inline: 'nearest', behavior: 'instant' });
}
function openSearchResult({ categoryId, id }) {
  goToTask(categoryId, id);
}
// Opens a task's category and shows the task there, picked out for a moment, closing search first if it is open.
function goToTask(categoryId, id) {
  const located = locateTask(id);
  const openingArchived = Boolean(located && !isArchivedCategory(located.category) && isArchivedList(located.list));
  if (openingArchived) {
    openArchivedListId = located.list.id;
    rememberList(located.category.id, located.list.id);
  }
  const revealResult = () => {
    settleTaskStatus?.();
    const card = taskCard(id);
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
    const remove = () => cue.remove();
    fade.finished.then(remove, remove);
  };
  const go = () => {
    app.querySelector('.search-target-cue')?.remove();
    if (openingArchived && state.selectedId === categoryId) {
      renderApp();
      revealResult();
    } else {
      selectCategory(categoryId, revealResult, { keepArchivedList: openingArchived });
    }
  };
  if (!taskSearch.close(false, { onClose: go })) go();
}
// Tapping a reminder's notification shows its task, once whatever is open over the board is closed. A task since
// deleted leaves the board as it is.
function showNotifiedTask(taskId) {
  const found = locateTask(taskId);
  if (!found) return;
  const activeDialog = [dialog, categoryManager, taskScreen].find(surface => surface.open);
  if (activeDialog) {
    activeDialog.addEventListener('close', () => showNotifiedTask(taskId), { once: true });
    return;
  }
  activeInlineEdit?.();
  goToTask(found.category.id, taskId);
}
function dismissDialog(force = false) {
  if (accountActionPending) return;
  const cancelRemoval = dialog.querySelector('#cancel-remove-recovery');
  if (cancelRemoval) return cancelRemoval.click();
  const content = dialog.classList.contains('account-panel-dialog') ? dialog.firstElementChild
    : dialog.querySelector(':scope > :is(.list-reorder,.new-list-page)');
  if (!content || reduce.matches) return closeDialog(force);
  if (dialog.classList.contains('dialog-closing')) return;
  if (!force && dialogDirty()) {
    confirmDiscard();
    return;
  }

  if (listReorderDrag) {
    listReorderDrag.cancel();
    dialog.style.setProperty('--list-reorder-exit-start', getComputedStyle(dialog).translate);
  }
  cancelDialogMotion();
  dialog.classList.add('dialog-closing');
  if (isSettingsPanel()) playSound('bladeClose');
  dialog.firstElementChild.inert = true;
  // The panel slides away as a whole, or beside the desktop sidebar its contents slide out of it.
  const animations = [...dialog.getAnimations(), ...content.getAnimations()];
  const finish = () => {
    if (content.isConnected && dialog.classList.contains('dialog-closing')) closeDialog(force);
  };
  if (animations.length) Promise.all(animations.map(animation => animation.finished)).then(finish, finish);
  else finish();
}
function goBackInDialog() {
  const back = dialog.querySelector('[data-action="dialog.back"]');
  if (!back) return false;
  back.click();
  return true;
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
    ${categoryIconPickerHTML(entity ? categoryIcon(entity) : suggestCategoryIcon(''))}
    ${workspaceLimitHTML}`;
  const actions = `${button('dialog.close', t.cancel, null, 'secondary-button')}
    <button class="primary-button" type="submit">${entity ? t.save : t.create}</button>`;
  openDialog(compactDialogHTML(heading, field, actions, { form: true }), returnTo);
  if (trigger.matches('#active-category,#desktop-category-add') || categoryManager.contains(trigger)) {
    dialog.dataset.categoryTrigger = 'picker';
  }
  const input = dialog.querySelector('#category-title');
  // The icon follows the name as it's typed until one is picked, or while an existing category has none of its own.
  const iconPicker = attachCategoryIconPicker(dialog.querySelector('.category-icon-grid'), {
    follows: !entity || !hasOwnCategoryIcon(entity),
  });
  positioning?.track(input);
  input.focus({ preventScroll: Boolean(positioning) });
  input.select();
  if (!entity) dialogDirty = () => input.value !== original;
  dialog.querySelector('form').onsubmit = event => {
    event.preventDefault();
    if (!input.value.trim()) { input.setCustomValidity('Please enter a name.'); input.reportValidity(); return; }
    const name = input.value.trim();
    const chosenIcon = iconPicker.value();
    const message = !entity ? p.created(name) : name !== entity.name ? p.renamed(name) : p.iconChanged(name);
    const applied = dispatch({ type: entity ? 'category.rename' : 'category.add', name, icon: chosenIcon, categoryId: id }, { message });
    if (!applied) return;
    if (!entity && positioning) {
      const button = app.querySelector('#board .empty-list-slot');
      button.hidden = true;
      // The empty board's Add list appears once the keyboard has closed; its sound waits for it.
      positioning.afterKeyboardCloses(() => {
        button.hidden = false;
        animateArrival(button, { delay: 120, inert: true });
        playSound('categoryAdd', 120);
        pulseNewCategory(state.selectedId, 120);
      });
    } else if (!entity) {
      animateCategoryArrival(state.selectedId);
      playSound('categoryAdd');
    }
    if (!entity) settleCategoryAddButtons();
    closeDialog(true);
    if (categoryManager.open) renderCategoryManager(id, entity ? 'category.rename' : undefined);
    // A new category's tab arrives highlighted as the open one, so it takes focus without the keyboard ring.
    else focusCategory(entity?.id ?? state.selectedId, { quietly: !entity });
  };
  input.oninput = () => {
    input.setCustomValidity('');
    iconPicker.suggest(input.value);
  };
}
function categoryIconPickerHTML(selected) {
  const options = CATEGORY_ICONS.map(name => `<button type="button" class="category-icon-option" role="radio" data-icon="${name}"
    aria-checked="${name === selected}" tabindex="${name === selected ? 0 : -1}" aria-label="${t.categoryIcons[name]}"
    data-tooltip="${t.categoryIcons[name]}">${icon(name)}</button>`).join('');
  return `<div class="category-icon-picker">
    <span id="category-icon-label" class="category-icon-label">${t.categoryIcon}</span>
    <div class="category-icon-grid" role="radiogroup" aria-labelledby="category-icon-label">${options}</div>
  </div>`;
}
// The icons are a radio group: a click or Space picks one, and the arrow keys move through the grid row by row.
function attachCategoryIconPicker(grid, { follows }) {
  const options = [...grid.children];
  let current = options.find(option => option.getAttribute('aria-checked') === 'true');
  function choose(option, focus = false) {
    if (!option) return;
    current?.setAttribute('aria-checked', 'false');
    current?.setAttribute('tabindex', '-1');
    option.setAttribute('aria-checked', 'true');
    option.setAttribute('tabindex', '0');
    current = option;
    if (focus) option.focus();
  }
  grid.addEventListener('click', event => {
    const option = event.target.closest('.category-icon-option');
    if (!option) return;
    follows = false;
    choose(option);
  });
  grid.addEventListener('keydown', event => {
    const columns = getComputedStyle(grid).gridTemplateColumns.split(' ').length;
    const steps = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns, ArrowUp: -columns };
    const rtl = getComputedStyle(grid).direction === 'rtl';
    let step = steps[event.key];
    if (event.key === 'Home' || event.key === 'End') step = 0;
    if (step === undefined) return;
    event.preventDefault();
    if (rtl && Math.abs(step) === 1) step = -step;
    const index = options.indexOf(current);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1
      : Math.max(0, Math.min(options.length - 1, index + step));
    follows = false;
    choose(options[next], true);
  });
  return {
    value: () => current.dataset.icon,
    suggest(name) {
      if (follows) choose(grid.querySelector(`[data-icon="${suggestCategoryIcon(name)}"]`));
    },
  };
}
// A device's first lists fade in where the loading status was, with the controls that waited hidden beside it, as a
// picture fades in over its placeholder, instead of the whole board appearing at once.
function fadeInFirstLists() {
  if (reduce.matches) return;
  for (const element of app.querySelectorAll('#category-panel, .category-tabs, .category-tab-actions, .category-picker, [data-action="search"]')) {
    element.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 320, easing: 'ease-out', fill: 'backwards' });
  }
}
// A new list or category grows into place over 260ms, in step with the listAdd or categoryAdd sound.
const ARRIVAL_MS = 260;
function animateArrival(element, { delay = 0, inert = false, from = { transform: 'translateY(10px) scale(.96)' } } = {}) {
  if (reduce.matches || !element?.isConnected) return;
  if (inert) element.inert = true;
  const rest = Object.fromEntries(Object.keys(from).map(property => [property, property === 'transform' ? 'none' : getComputedStyle(element)[property]]));
  const arrival = element.animate([{ opacity: 0, ...from }, { opacity: 1, ...rest }],
    { delay, duration: ARRIVAL_MS, easing: ease, fill: 'backwards' });
  const enable = () => { element.inert = false; };
  if (inert) arrival.finished.then(enable, enable);
}
// The new category's empty board slides in from the side, while its entry, in the sidebar or the phone's category bar,
// is there at once as the open one and pulses to say it was made.
function animateCategoryArrival(id) {
  pulseNewCategory(id);
  animateArrival(app.querySelector('#board'), { from: { translate: '14px 0' } });
}
// The entry's highlight glows toward the accent and settles to the open category's colour, and its icon swells once
// (styles.css, .category-added). A redraw that replaces the entry simply ends the pulse. Made in Manage categories,
// which covers the sidebar or the phone's bar, the category pulses once the manager has closed.
let pendingCategoryPulse = null;
function pulseNewCategory(id, delay = 0) {
  // The manager steps aside while the category's dialog is open beside the sidebar, and comes back when it closes.
  if (categoryManager.open || (dialog.open && categoryManager.contains(dialogReturn))) {
    pendingCategoryPulse = id;
    return;
  }
  const entry = categoryBar?.shown() ? categoryBar.tab(id) : document.getElementById(`category-tab-${id}`);
  if (!entry?.checkVisibility()) return;
  const glow = entry.matches('.category-bar-tab') ? entry.closest('.category-bar') : entry;
  const start = () => {
    for (const element of [entry, glow]) element.classList.remove('category-added');
    void entry.offsetWidth;
    for (const element of [entry, glow]) element.classList.add('category-added');
    setTimeout(() => { for (const element of [entry, glow]) element.classList.remove('category-added'); }, CATEGORY_ADDED_MS);
  };
  if (delay) setTimeout(start, delay);
  else start();
}
const CATEGORY_ADDED_MS = 900;
// New category is lit while its dialog is open. Once the category is made, the light goes out at once rather than
// fading, so nothing beside the new entry draws the eye as it pulses.
function settleCategoryAddButtons() {
  const buttons = document.querySelectorAll('.category-add-row');
  for (const button of buttons) button.classList.add('category-add-settling');
  requestAnimationFrame(() => requestAnimationFrame(() => {
    for (const button of buttons) button.classList.remove('category-add-settling');
  }));
}

function newListPage(categoryId, trigger) {
  activeInlineEdit?.();
  const cat = state.categories.find(c => c.id === categoryId);
  const heading = cat
    ? `<span>${t.newList} in</span><span class="new-list-category">${categoryIconHTML(cat)}<span>${e(cat.name)}</span></span>`
    : t.newList;
  openDialog(`<form class="new-list-page">
    <header class="new-list-header">
      <h2 id="dialog-title" class="new-list-heading">${heading}</h2>
    </header>
    <div class="new-list-body">
      <label class="sr-only" for="new-list-name">${t.listName}</label>
      <input id="new-list-name" type="text" maxlength="${LIST_NAME_LIMIT}" placeholder="${e(t.listName)}" required autofocus
        autocapitalize="sentences" autocomplete="off" enterkeyhint="done" data-1p-ignore data-bwignore="true">
      ${workspaceLimitHTML}
    </div>
    <footer class="new-list-footer">
      <button class="primary-button fullscreen-primary-action" type="submit" disabled>${t.create}</button>
    </footer>
  </form>`, trigger);
  const form = dialog.querySelector('form');
  const input = form.querySelector('input');
  const create = form.querySelector('[type="submit"]');
  const swipeEvents = new AbortController();
  attachSheetSwipe(dialog, dialog, { signal: swipeEvents.signal, dismiss: () => dismissDialog() });
  dialog.addEventListener('close', () => swipeEvents.abort(), { once: true });
  dialogDirty = () => Boolean(input.value.trim());
  input.addEventListener('input', () => {
    input.setCustomValidity('');
    create.disabled = !input.value.trim();
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    const name = input.value.trim();
    if (!name) return;
    if (!hasListTitleText(name)) {
      input.setCustomValidity(t.listNameNeedsText);
      input.reportValidity();
      return;
    }
    const listId = uid();
    if (!dispatch({ type: 'list.add', categoryId, id: listId, name }, { message: p.created(name) })) return;
    showList(listId, { animate: true });
    if (categoryManager.open) {
      renderCategoryManager();
      dialogReturn = categoryManager.querySelector(`[data-managed-list="${listId}"] [data-action="list.rename-dialog"]`) || managerCloseButton();
    } else {
      dialogReturn = listTab(listId);
    }
    dismissDialog(true);
    // The list appears as the sheet slides away; its sound lands with it.
    animateArrival(document.getElementById(`board-list-${listId}`), { delay: 160, inert: true });
    playSound('listAdd', 160);
  });
}

function addList(trigger) {
  const categoryId = state.selectedId;
  if (!categoryId) return;
  if (compactCategories()) return newListPage(categoryId, trigger);
  if (activeInlineEdit?.() === false) return;
  if (behindOtherTab() && !takeOtherTabWorkspace()) return;
  takeSharedLists();
  const listId = uid();
  // Keep a new list as an unpersisted draft until it is named and its kind is chosen, so other tabs, other
  // devices and shared categories never see an unnamed task list before Create list is pressed.
  const action = { type: 'list.add', categoryId, id: listId, name: t.newList };
  let draft;
  try { draft = transition(state, action, {}); }
  catch (error) {
    if (error instanceof WorkspaceLimitError) showLimitError(error, action);
    else showActionError(error.message);
    return;
  }
  state = draft;
  renderApp(null, { addingList: true });
  playSound('listAdd');
  editListTitle(listId, { added: true });
}

function editListTitle(listId, { added = false } = {}) {
  activeInlineEdit?.();
  const categoryId = state.selectedId;
  const list = document.querySelector(`[data-list="${listId}"]`);
  const title = list?.querySelector('.list-title-drag');
  const dropDraft = () => { state = transition(state, { type: 'list.discard', categoryId, listId }); };
  if (!title) {
    if (added) { dropDraft(); renderApp(); }
    return;
  }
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
  input.addEventListener('input', () => input.setCustomValidity(''));

  function finish({ cancel = false, submit = false, escape = false } = {}) {
    if (activeInlineEdit !== finish) return;
    const name = input.value.trim();
    // Like an empty new task, a new list left without a name isn't kept.
    if (added && (!name || ((cancel || escape) && !hasListTitleText(name)))) {
      activeInlineEdit = null;
      events.abort();
      setup?.remove();
      dropDraft();
      takeSharedLists();
      renderApp();
      announce(t.inlineCancelled);
      const addButton = [...document.querySelectorAll('[data-action="list.add"]')].find(button => button.checkVisibility());
      if (escape) focusQuietly(addButton);
      else if (submit) addButton?.focus({ preventScroll: true });
      return;
    }
    if (added) {
      if (!hasListTitleText(name)) {
        input.setCustomValidity(t.listNameNeedsText);
        input.reportValidity();
        input.focus();
        return false;
      }
      activeInlineEdit = null;
      events.abort();
      input.replaceWith(title);
      setup?.remove();
      dropDraft();
      if (!dispatch({ type: 'list.add', categoryId, id: listId, name: name || original }, { message: p.created(name || original) })) {
        renderApp();
        return;
      }
      if (cancel || escape || (submit && compactCategories())) {
        const nextTitle = document.querySelector(`[data-list="${listId}"] .list-title-drag`);
        const nextMenu = document.querySelector(listMenuSelector(listId));
        const focus = compactCategories() ? nextMenu : nextTitle;
        if (escape) focusQuietly(focus);
        else focus?.focus({ preventScroll: true });
      }
      return;
    }
    if (!cancel && name && name !== original) {
      if (!hasListTitleText(name)) {
        if (!escape) {
          input.setCustomValidity(t.listNameNeedsText);
          input.reportValidity();
          input.focus();
          return false;
        }
      } else {
        if (!dispatch({ type: 'list.rename', categoryId, listId, name }, { render: false, message: p.renamed(name) })) return;
        title.textContent = name;
        title.setAttribute('aria-label', p.drag(name));
        list.setAttribute('aria-label', name);
        listTab(listId).firstElementChild.textContent = listTabLabel(name);
        menuButton.setAttribute('aria-label', p.menu(name));
      }
    }
    activeInlineEdit = null;
    editedNoteField = () => null;
    events.abort();
    input.replaceWith(title);
    setup?.remove();
    if (cancel || escape || (submit && compactCategories())) {
      const focus = compactCategories() ? menuButton : title;
      if (escape) focusQuietly(focus);
      else focus.focus({ preventScroll: true });
    }
  }

  activeInlineEdit = finish;
  title.replaceWith(input);
  const events = watchInlineEdit([input], finish);
  // On a board, Add list makes a list at once and names it in place, with a button that finishes naming it.
  const setup = added && !compactCategories() ? newListSetup(list, input, events, finish) : null;
  showList(listId, { animate: added });
  if (added) {
    if (!narrow.matches) boardNavigation?.reveal(list);
    animateArrival(list);
  } else list.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  input.focus({ preventScroll: true });
  input.setSelectionRange(input.value.length, input.value.length);
}

function editCategoryTitle() {
  activeInlineEdit?.();
  const cat = current();
  const heading = document.querySelector('#category-heading');
  if (!cat || !heading) return;
  closeMenu(false);
  const original = cat.name;
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'category-title-input';
  input.maxLength = CATEGORY_NAME_LIMIT;
  input.value = original;
  input.placeholder = t.categoryName;
  input.autocapitalize = 'sentences';
  input.autocomplete = 'off';
  input.enterKeyHint = 'done';
  input.setAttribute('aria-label', t.categoryName);
  input.setAttribute('aria-describedby', 'inline-edit-help');

  function finish({ cancel = false, escape = false } = {}) {
    if (activeInlineEdit !== finish) return;
    const name = input.value.trim();
    activeInlineEdit = null;
    editedNoteField = () => null;
    events.abort();
    if (!cancel && name && name !== original) {
      if (dispatch({ type: 'category.rename', categoryId: cat.id, name, icon: categoryIcon(cat) }, { message: p.renamed(name) })) return;
    }
    input.replaceWith(heading);
    if (escape) focusQuietly(document.querySelector('#category-menu'));
  }

  activeInlineEdit = finish;
  heading.replaceWith(input);
  const events = watchInlineEdit([input], finish);
  input.focus({ preventScroll: true });
  input.setSelectionRange(input.value.length, input.value.length);
}

// A full-width Create list button sits under the name, so it is clear how to finish naming the list without knowing
// that Enter or clicking away does it. `picker` is the block holding it; leaving it and the name finishes too.
function newListSetup(list, input, events, finish) {
  list.querySelector('.list-content').insertAdjacentHTML('afterbegin', `<div class="new-list-setup"><button type="button" class="primary-button new-list-create" disabled>${t.createList}</button></div>`);
  const picker = list.querySelector('.new-list-setup');
  const create = picker.querySelector('.new-list-create');
  const syncCreate = () => { create.disabled = !input.value.trim(); };
  syncCreate();
  input.addEventListener('input', syncCreate, { signal: events.signal });
  picker.addEventListener('pointerdown', event => {
    if (event.target === picker || (event.target === create && create.disabled)) event.preventDefault();
  }, { signal: events.signal });
  events.addControl(create);
  create.addEventListener('click', () => finish({ submit: true }), { signal: events.signal });
  create.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    finish({ escape: true });
  }, { signal: events.signal });
  create.addEventListener('blur', event => {
    if (!picker.contains(event.relatedTarget) && !list.querySelector('.list-title-input')?.contains(event.relatedTarget)) finish();
  }, { signal: events.signal });
  events.addControl(picker);
  return picker;
}

// Adds pictures to the new task open on the board, while there is one.
/** @type {((files: File[]) => void) | null} */
let taskDraftImages = null;
// Where a task added right after `after` goes in its list: just below it and its subtasks.
function placeAfterTask(tasks, after) {
  const index = tasks.findIndex(task => task.id === after);
  if (index < 0) return {};
  let next = index + 1;
  while (tasks[next]?.parentId === after) next += 1;
  return next < tasks.length ? { before: tasks[next].id } : { last: true };
}
// A draft opened below other tasks grows downward from no height, so the list can't scroll to it at once. The list
// follows its card's lower edge while it opens, so a run of tasks that reaches the bottom of the screen, or the notice
// floating there, keeps the fields in view.
function followOpeningDraft(draft, card, open) {
  const body = draft.closest('.list-body');
  if (!body) return;
  const until = performance.now() + 600;
  const follow = now => {
    if (!open() || !draft.isConnected) return;
    const bottom = body.getBoundingClientRect().bottom - (parseFloat(getComputedStyle(body).scrollPaddingBottom) || 0);
    const overflow = card.getBoundingClientRect().bottom - bottom;
    if (overflow > .5) body.scrollTop += overflow;
    if (now < until) requestAnimationFrame(follow);
  };
  requestAnimationFrame(follow);
}
// A new task or note, typed into a draft in the list. It starts with a checkbox or without one, as the item last added
// to this list, and a button shows or hides it: with one it is a task, without one a note.
// `after` is the task Enter just saved: the next one opens below it, so a run of tasks reads top to bottom, as typed,
// at the top of the list. A sorted list places each task by its order instead, so its new task opens at the top.
function addTask(listId, { after = '' } = {}) {
  const list = current()?.lists.find(c => c.id === listId);
  if (!list) return;
  activeInlineEdit?.();
  if (activeInlineEdit) return;
  closeMenu(false);
  const id = uid(), categoryId = state.selectedId;
  const activeTasks = document.querySelector(`[data-list="${listId}"] .task-list`);
  let anchor = after && !isSortedList(list) ? activeTasks.querySelector(`:scope>[data-task="${after}"]`) : null;
  while (anchor?.nextElementSibling?.matches(`[data-parent-task="${after}"]`)) anchor = anchor.nextElementSibling;
  if (anchor) anchor.insertAdjacentHTML('afterend', taskDraftHTML());
  // Reopen a collapsing draft in place when Add is clicked again.
  // A row still ticking off is inert too, but it isn't a draft.
  else if (!activeTasks.firstElementChild?.matches('.task-draft[inert]')) activeTasks.insertAdjacentHTML('afterbegin', taskDraftHTML());
  const draft = anchor ? anchor.nextElementSibling : activeTasks.firstElementChild;
  const placement = anchor ? () => placeAfterTask(current().lists.find(item => item.id === listId)?.tasks ?? [], after) : () => ({});
  // The new task stays highlighted while it's open, like a task being edited.
  const draftCard = draft.firstElementChild;
  const titleInput = draft.querySelector('[name="title"]');
  const detailsInput = draft.querySelector('[name="details"]');
  const reminderButton = draft.querySelector('.task-inline-reminder');
  const reminderClear = draft.querySelector('.task-inline-reminder-clear');
  const imageButton = draft.querySelector('.image-field-add');
  const imageStrip = draft.querySelector('.task-draft-images');
  const imageError = draft.querySelector('.image-field-error');
  const checkboxTool = draft.querySelector('.checkbox-tool');
  const tools = draft.querySelector('.task-edit-tools');
  let noteDraft = !after && lastKind(addKindKey(listId)) === 'note';
  let reminder = null;
  // Images picked for the new task are kept on this device and saved with it.
  let pictures = [];
  let pickingImages = false;
  // Once Noticas refuses the new task, leaving it asks whether to discard it; Enter tries again.
  let refused = false, savedDraft = false;
  renderReminderButton(reminderButton, reminder, reminderClear);
  const showKind = () => {
    draft.classList.toggle('is-note', noteDraft);
    draftCard.setAttribute('aria-label', noteDraft ? t.newNote : t.newTask);
    titleInput.required = !noteDraft;
    showCheckboxTool(checkboxTool, !noteDraft, savedDraft);
  };
  // What would be saved now. A note needs no title, and one with only pictures needs no words.
  const draftFields = () => {
    const details = detailsInput.value.trim();
    if (noteDraft) return { title: titleInput.value.trim(), details, reminder };
    return { title: newTaskTitle(titleInput.value, pictures.length > 0), details, reminder };
  };
  const canSave = ({ title, details }) => Boolean(title || (noteDraft && (details || pictures.length)));
  function addDraft({ title, details, reminder: at }) {
    const kind = noteDraft ? 'note' : 'task';
    const added = noteDraft ? { kind, title, details } : { title, details };
    if (!dispatch({ type: 'task.add', categoryId, listId, id, ...added, ...(at ? { reminder: at } : {}), ...(pictures.length ? { images: pictures } : {}), ...placement() },
      { render: false, message: noteDraft ? t.noteAdded : 'Task added.' })) return false;
    rememberKind(addKindKey(listId), kind);
    return true;
  }
  // The draft was saved while something kept it open, and may have been typed in since.
  function updateDraft(saved, { title, details }) {
    if (title === saved.title && details === saved.details) return true;
    return dispatch({ type: 'task.edit', categoryId, listId, taskId: id, title, details },
      { render: false, message: noteDraft ? t.noteSaved : 'Task updated.' });
  }
  function finish({ cancel = false, focus = false, submit = false, escape = false, flush = false } = {}) {
    if (activeInlineEdit !== finish) return;
    // Choosing a reminder or images moves focus away; the draft stays open until that's done.
    const keepingOpen = reminderPickerOpen() || pickingImages || imageViewerOpen();
    if (!flush && keepingOpen) return;
    const findSaved = () => (savedDraft ? current()?.lists.find(list => list.id === listId)?.tasks.find(task => task.id === id) : null);
    if (flush && keepingOpen) {
      const fields = draftFields();
      if (!cancel && !refused && canSave(fields)) {
        const saved = findSaved();
        if (savedDraft ? saved && !updateDraft(saved, fields) : !addDraft(fields)) {
          refused = true;
          return false;
        }
        savedDraft = true;
        showKind();
      }
      return false;
    }
    if (draftDiscardOpen()) return false;
    const fields = draftFields(), { title, details } = fields;
    // Escape on an untitled draft closes it, as there is nothing to save without a title, and so does Enter on one
    // left empty: that ends a run of tasks added one after another.
    const empty = !title && !details && !fields.reminder;
    if (!noteDraft && !cancel && !escape && !title && !(submit && empty) && (submit || details)) {
      showTaskTitleRequired(titleInput, announce);
      return false;
    }
    const existingSaved = findSaved();
    const saveDraft = !cancel && canSave(fields);
    if (saveDraft && refused && !submit) {
      askToDiscardDraft(events, {
        title: noteDraft ? t.discardNoteTitle : t.discardTaskTitle, discard: () => finish({ cancel: true, focus: true }),
        keep: () => titleInput.focus({ preventScroll: true }),
      });
      return false;
    }
    if (saveDraft && (savedDraft ? existingSaved && !updateDraft(existingSaved, fields) : !addDraft(fields))) {
      refused = true;
      return false;
    }
    if (saveDraft) { pulse('confirm'); playSound('add'); }
    activeInlineEdit = null;
    taskDraftImages = null;
    events.abort();
    if (noteDraft && (saveDraft || existingSaved)) {
      const fieldText = captureNoteField(draftCard, detailsInput.parentElement, detailsInput);
      const textLeft = fieldText && detailsInput.getBoundingClientRect().left;
      renderApp(null, { listIds: [listId] });
      const saved = app.querySelector(`[data-task="${CSS.escape(id)}"]`);
      glideNoteIntoCard(saved, fieldText);
      if (saved) {
        // Its mark goes, and the words move into the card's own margin.
        if (fieldText) glideTextAcross(saved, textLeft);
        revealTask(saved);
        markAddedTasks([id], { saved: true });
        if (escape) focusQuietly(saved);
        else if (focus || submit) saved.focus({ preventScroll: true });
      }
    } else if (saveDraft || existingSaved) {
      const { tasks } = current().lists.find(list => list.id === listId);
      const task = tasks.find(added => added.id === id);
      const before = !reduce.matches && draft.getBoundingClientRect().height ? {
        details: inlineDetailsLayout(detailsInput.parentElement, detailsInput),
        // A set reminder turns into the chip in about the same space, so only a row without one folds away.
        tools: reminder ? 0 : tools.getBoundingClientRect().height + parseFloat(getComputedStyle(tools).marginBlockStart),
      } : null;
      draft.outerHTML = taskHTML(task, listId);
      if (before) {
        const card = activeTasks.querySelector(`[data-task="${id}"]`);
        if (before.tools) foldSavedReminderRow(card, task, before.tools);
        animateClosedInlineDetails(card, before.details);
      }
      refreshSortedTaskCards(listId);
      markAddedTasks([id]);
      const savedCard = activeTasks.querySelector(`[data-task="${id}"]`);
      const saved = savedCard?.querySelector(taskOpenSelector());
      // Enter saves the task and starts the next one.
      if (submit) addTask(listId, { after: id });
      else {
        if (savedCard && isSortedList(current()?.lists.find(item => item.id === listId))) revealTask(savedCard);
        if (escape) focusQuietly(saved);
        else if (focus) saved?.focus({ preventScroll: true });
      }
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
  showKind();
  const inputs = [titleInput, detailsInput];
  const events = watchInlineEdit(inputs, finish, () => {
    // A note's title moves on to its text, where Enter starts new lines.
    if (!noteDraft || document.activeElement !== titleInput) return false;
    focusSubtaskInput(detailsInput, { preventScroll: true });
    return true;
  });
  attachBullets(detailsInput, events.signal);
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
  let updateUnloadGuard = null;
  reminderButton.addEventListener('click', () => {
    showReminderPicker({
      trigger: reminderButton, title: titleInput.value.trim() || (noteDraft ? t.newNote : t.newTask), reminder, hint: reminderHint(),
      save(next) {
        if (savedDraft && !dispatch({ type: 'task.reminder', categoryId, listId, taskId: id, reminder: next }, { render: false })) return false;
        reminder = next;
        renderReminderButton(reminderButton, reminder, reminderClear);
        updateUnloadGuard?.();
        reminderSaved(reminder);
        return true;
      },
    });
  }, { signal: events.signal });
  reminderClear.addEventListener('click', () => {
    if (savedDraft && !dispatch({ type: 'task.reminder', categoryId, listId, taskId: id, reminder: null }, { render: false })) return;
    reminder = null;
    renderReminderButton(reminderButton, reminder, reminderClear);
    updateUnloadGuard?.();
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
  // Pictures still being prepared show as placeholders after the others.
  function renderPictures(list = pictures, waiting = 0) {
    imageStrip.innerHTML = imagesHTML(list, waiting, true);
    imageButton.hidden = list.length + waiting >= MAX_IMAGES_PER_ITEM;
    updateUnloadGuard?.();
  }
  let activePictureAdds = 0;
  let queuedPictureFiles = 0;
  let pictureQueue = Promise.resolve();
  async function addPictures(files) {
    if (!files.length) return;
    const queued = files.length;
    activePictureAdds++;
    queuedPictureFiles += queued;
    imageError.hidden = true;
    renderPictures(pictures, Math.min(queuedPictureFiles, Math.max(0, MAX_IMAGES_PER_ITEM - pictures.length)));
    const run = async () => {
      queuedPictureFiles = Math.max(0, queuedPictureFiles - queued);
      if (activeInlineEdit !== finish) return;
      const before = [...pictures];
      const result = await addImageFiles(images, files, before, (list, waiting) => {
        if (activeInlineEdit === finish) {
          renderPictures(list, Math.min(waiting + queuedPictureFiles, Math.max(0, MAX_IMAGES_PER_ITEM - list.length)));
        }
      });
      if (activeInlineEdit !== finish) return;
      const added = result.images.slice(before.length);
      let nextError = result.error;
      let addedCount = 0;
      if (added.length) {
        const existingIds = new Set(pictures.map(item => item.id));
        const room = Math.max(0, MAX_IMAGES_PER_ITEM - pictures.length);
        const appendable = added.filter(item => !existingIds.has(item.id)).slice(0, room);
        addedCount = appendable.length;
        if (appendable.length < added.length && !nextError) nextError = t.imageLimit;
        pictures = [...pictures, ...appendable];
        if (savedDraft && addedCount) {
          dispatch({ type: 'task.images', categoryId, listId, taskId: id, images: pictures }, { render: false });
        }
      }
      renderPictures();
      imageError.textContent = nextError;
      imageError.hidden = !nextError;
      if (addedCount) {
        announce(p.imagesAdded(addedCount));
        playSound('image');
      }
    };
    const pending = pictureQueue.then(run, run);
    pictureQueue = pending;
    try {
      await pending;
    } finally {
      activePictureAdds--;
      if (activePictureAdds === 0 && activeInlineEdit === finish) renderPictures();
    }
  }
  taskDraftImages = files => void addPictures(files);
  renderPictures();
  let lastField = titleInput;
  for (const input of inputs) input.addEventListener('focus', () => { lastField = input; }, { signal: events.signal });
  imageButton.addEventListener('click', async () => {
    const focused = lastField;
    pickingImages = true;
    const files = await pickImages();
    pickingImages = false;
    if (activeInlineEdit !== finish) return;
    await addPictures(files);
    focused.focus({ preventScroll: true });
  }, { signal: events.signal });
  imageStrip.addEventListener('click', event => {
    // The new task isn't saved yet, so a picture taken off it just goes, like words deleted from it.
    const removeButton = event.target.closest('[data-remove-image]');
    if (removeButton) {
      event.stopPropagation();
      const next = pictures.filter(image => image.id !== removeButton.dataset.removeImage);
      if (savedDraft && !dispatch({ type: 'task.images', categoryId, listId, taskId: id, images: next }, { render: false })) return;
      pictures = next;
      renderPictures();
      announce(t.imageRemoved);
      playSound('delete');
      lastField.focus({ preventScroll: true });
      return;
    }
    const tile = event.target.closest('.task-image[data-image-id]');
    if (!tile) return;
    event.stopPropagation();
    const fromKeyboard = event.detail === 0;
    const imageId = tile.dataset.imageId;
    showImageViewer({
      library: images, images: [...pictures], index: pictures.findIndex(image => image.id === imageId),
      returnTo: () => fromKeyboard
        ? imageStrip.querySelector(`.task-image[data-image-id="${CSS.escape(imageId)}"]`)
          ?? imageStrip.querySelector('.task-image[data-image-id]') ?? lastField
        : lastField,
      remove(image) {
        const next = pictures.filter(kept => kept.id !== image.id);
        if (savedDraft && !dispatch({ type: 'task.images', categoryId, listId, taskId: id, images: next }, { render: false })) return false;
        pictures = next;
        renderPictures();
        return true;
      },
      replace(image, edited) {
        if (activeInlineEdit !== finish || !pictures.some(kept => kept.id === image.id)) return false;
        const next = pictures.map(kept => kept.id === image.id ? edited : kept);
        if (savedDraft && !dispatch({ type: 'task.images', categoryId, listId, taskId: id, images: next }, { render: false })) return false;
        pictures = next;
        renderPictures();
        return true;
      },
    });
  }, { signal: events.signal });
  attachCheckboxTool(checkboxTool, keyboard => {
    if (activeInlineEdit !== finish) return;
    noteDraft = !noteDraft;
    titleInput.removeAttribute('aria-invalid');
    showKind();
    updateUnloadGuard?.();
    if (!keyboard) lastField.focus({ preventScroll: true });
  }, events.signal);
  events.addControl(checkboxTool);
  events.addControl(imageStrip);
  events.addControl(imageButton);
  imageButton.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    finish({ escape: true });
  }, { signal: events.signal });
  // Tabbing away from Add image finishes the draft like leaving its fields.
  imageButton.addEventListener('blur', () => setTimeout(() => {
    if (!pickingImages && !imageViewerOpen() && !draft.contains(document.activeElement)) finish();
  }, 0), { signal: events.signal });
  // A note, or one with a picture, can be saved without a title, so it needs no warning.
  updateUnloadGuard = watchUntitledDraftUnload(draft, titleInput,
    () => !noteDraft && !pictures.length && (detailsInput.value.trim() || reminder), events.signal);
  // Measure the collapsed layout before starting the first transition.
  if (!reduce.matches) draft.getBoundingClientRect();
  draft.inert = false;
  if (!anchor) {
    const body = draft.closest('.list-body');
    if (body) body.scrollTop = 0;
  }
  draftCard.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  if (anchor) followOpeningDraft(draft, draftCard, () => activeInlineEdit === finish);
  // The open card is highlighted, so its title needs no focus ring as well, after Enter saved the last task included.
  focusSubtaskInput(titleInput, { preventScroll: true });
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
  const cat = kind === 'category' ? state.categories.find(c => c.id === id) : state.categories.find(c => c.lists.some(l => l.id === id));
  const list = kind === 'list' ? cat?.lists.find(c => c.id === id) : null;
  const entity = kind === 'category' ? cat : list;
  if (!entity) return;
  if (list && openArchivedListId === list.id) openArchivedListId = null;
  if (list && compactCategories()) {
    returnTo = menu?.trigger || returnTo;
    closeMenu(false, { animate: false });
  }
  const doRemove = (message = p.deleted(entity.name)) => {
    if (dialog.open) closeDialog(true);
    const banner = {
      message, undoAction: 'undo', deletedId: entity.id,
      inCategoryManager: categoryManager.open,
    };
    const index = state.categories.indexOf(cat);
    const fadeTab = kind === 'category' ? captureOutgoingCategoryTab(cat.id) : null;
    if (!dispatch({ type: `${kind}.delete`, categoryId: cat.id, listId: list?.id }, { message: banner.message, banner })) return;
    pulse();
    playSound(kind === 'list' ? 'listDelete' : 'categoryDelete');
    // The deleted tab fades and shrinks as the other tabs close the gap and the next category's board fades in,
    // all in step with the falling sound.
    fadeTab?.();
    if (kind === 'category' && !reduce.matches) app.querySelector('#board')?.animate({ opacity: [.4, 1] }, { duration: 200, easing: ease });
    if (categoryManager.open) {
      if (kind === 'category') {
        const next = state.categories[index] || state.categories.at(-1);
        renderCategoryManager(next?.id, 'category.delete');
      } else renderCategoryManager();
    } else if (kind === 'category') focusCategory();
    else settingsTrigger()?.focus({ preventScroll: true });
  };
  // A shared category leaves through Delete for me, or for its owner Delete for everyone.
  if (kind === 'category' && shared && isSharedCategory(cat)) return confirmLeaveCategory(cat.id, returnTo);
  // A list in a shared category goes for everyone in it, and waits in the category's Recently deleted lists.
  if (list && inSharedCategory(list)) {
    const deleteForAll = () => {
      if (dialog.open) closeDialog(true);
      const message = p.categoryListDeleted(list.name, cat.name);
      if (!dispatch({ type: 'list.delete', categoryId: cat.id, listId: list.id }, { message })) return;
      pulse();
      playSound('listDelete');
      settingsTrigger()?.focus({ preventScroll: true });
    };
    if (list.tasks.length === 0) return deleteForAll();
    openDialog(categoryListDeleteHTML(list, cat), returnTo);
    dialog.querySelector('[data-action="dialog.close"]').focus();
    dialog.querySelector('#confirm-delete').onclick = deleteForAll;
    return;
  }
  // A shared list can't go to the trash with its category: what happens to each is asked first.
  // Without them, the model's refusal says why.
  if (kind === 'category' && shared && cat.lists.some(isSharedList)) return confirmDeleteSharedCategory(cat.id, returnTo, doRemove);
  // An empty list goes at once, with Undo; a category always asks, even with no lists, as it is bigger to lose.
  if (kind === 'list' && list.tasks.length === 0) return doRemove();
  const description = `<p class="dialog-description">${p.deleteScope(kind, cat.lists.length, itemCounts(kind === 'category' ? cat.lists : [list]))}</p>`;
  const actions = `${button('dialog.close', t.cancel, null, 'secondary-button')}
    <button type="button" class="danger-button" id="confirm-delete">${t.delete}</button>`;
  openDialog(compactDialogHTML(p.deleteTitle(kind, entity.name), description, actions), returnTo);
  dialog.querySelector('[data-action="dialog.close"]').focus();
  dialog.querySelector('#confirm-delete').onclick = () => doRemove();
}
function undoDeleteCompleted(banner) {
  const restore = banner?.completedRestore;
  if (!restore) return;
  if (!dispatch({ type: 'list.restore-completed', ...restore }, { dismissBanner: banner, message: t.completedRestored })) return;
  pulse('confirm');
  playSound('undo');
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
    let caughtUp = false;
    if (behindOtherTab() && takeOtherTabWorkspace()) caughtUp = true;
    if (takeSharedLists()) caughtUp = true;
    const latestCategory = current();
    const latestList = latestCategory?.lists.find(entry => entry.id === listId);
    // They are deleted for good rather than kept in Recently deleted, which would take as much space, but the banner
    // keeps copies for its Undo while it shows.
    const items = latestList?.tasks.flatMap((task, index) => task.done ? [{ index, task: structuredClone(task) }] : []) ?? [];
    if (!items.length) {
      if (caughtUp) renderApp();
      return;
    }
    const banner = { message: p.deletedCompleted(items.length), undoAction: 'list.undo-delete-completed',
      completedRestore: { categoryId: latestCategory.id, listId, items } };
    if (dispatch({ type: 'list.delete-completed', categoryId: latestCategory.id, listId }, {
      message: banner.message, banner,
      focus: listMenuSelector(listId),
    })) playSound('delete');
  };
}
// Settings as the desktop blade beside the sidebar, rather than the phone's full-screen panel.
// Settings slides in, as a blade beside the desktop sidebar or a panel from the screen's edge, and sounds as it does.
function isSettingsPanel() {
  return dialog.classList.contains('account-panel-dialog');
}
function settingsTrigger() {
  return app.querySelector('.topbar [data-action="settings"]');
}
function openSettingsSurface(content, direction, { outgoing = null, navigating = false } = {}) {
  const settingsPage = dialog.querySelector('.settings-page');
  if (direction === 'forward' && settingsPage) settingsScrollTop = settingsPage.parentElement.scrollTop;
  openDialog(content, settingsTrigger(), direction, { accountPanel: true, outgoing, navigating });
}
function focusSettingsRow(returnAction) {
  const row = returnAction && dialog.querySelector(`[data-action="${returnAction}"]`);
  (row || dialog.querySelector('#dialog-title')).focus({ preventScroll: true });
  if (row) row.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
}
function settings(returnAction, { outgoing = null, fromManager = false } = {}) {
  const opening = !dialog.open && !fromManager;
  openSettingsSurface(settingsHTML({
    haptics: state.haptics, trashCount: shownTrash(state, new Set(ownedSharedLists())).length, imageUsage: images.synced ? images.lastUsage() : undefined, spaceUsed: workspaceFill(state),
  }), returnAction ? 'back' : undefined, { outgoing, navigating: fromManager });
  if (opening && isSettingsPanel()) playSound('bladeOpen');
  if (images.synced) showImageUsage();
  if (returnAction) dialog.querySelector('.compact-dialog-body').scrollTop = settingsScrollTop;
  focusSettingsRow(returnAction);
  dialog.querySelector('#sounds-toggle').onchange = ({ target }) => {
    const saved = setSoundsEnabled(target.checked);
    dialog.querySelector('.sounds-status').textContent = saved ? '' : t.soundsSaveFailed;
    // A choice made here answers the board's sound question too.
    refreshSoundPrompt();
      refreshWhatsNewNotice();
    refreshNotificationPrompt();
    announce(target.checked ? t.soundsOn : t.soundsOff);
    // Turned on, its switch clicks; turned off, it stays silent, since quiet is what was asked for.
    if (target.checked) playSound('switchOn');
  };
  if (!android) return;
  dialog.querySelector('#haptics-toggle').onchange = event => {
    dispatch({ type: 'haptics', enabled: event.target.checked }, { render: false, message: event.target.checked ? 'Haptic feedback enabled where supported.' : 'Haptic feedback disabled.' });
    if (event.target.checked) pulse('confirm');
    playSound(event.target.checked ? 'switchOn' : 'switchOff');
  };
}
// Settings and Storage open with the image usage this device last learned and show the server's figure once it arrives.
function showImageUsage() {
  void images.usage().then(used => {
    if (used === null) return;
    const summary = dialog.querySelector('.storage-summary');
    if (summary?.isConnected) {
      const { share, nearlyFull } = storageSummary(workspaceFill(state), used);
      summary.textContent = nearlyFull ? p.spaceUsage(share) : '';
      summary.toggleAttribute('data-nearly-full', nearlyFull);
    }
    const share = dialog.querySelector('.storage-share');
    if (share?.isConnected) {
      const { share: fill, nearlyFull } = storageSummary(workspaceFill(state), used);
      share.textContent = p.spaceUsage(fill);
      share.toggleAttribute('data-nearly-full', nearlyFull);
    }
    const row = dialog.querySelector('.image-usage');
    const value = row?.isConnected && row.querySelector('.settings-value');
    if (!value) return;
    value.textContent = imageUsageText(used);
    value.toggleAttribute('data-nearly-full', used >= IMAGE_NEARLY_FULL_BYTES);
    row.querySelector('.storage-meter>span')?.style.setProperty('--share', Math.min(1, used / IMAGE_QUOTA_BYTES).toFixed(4));
  });
}
function showDateTime() {
  openSettingsPanel('settings.dateTime', dateTimeHTML());
  attachWeekStartPicker(dialog);
  attachTimeFormatPicker(dialog, () => renderApp());
  focusSettingsRow();
}
// The completed tasks in the person's own lists: what Storage counts as theirs and offers to delete.
const ownCompletedCount = () => state.categories.reduce((sum, category) => sum + category.lists
  .reduce((count, list) => count + (isSharedList(list) ? 0 : list.tasks.filter(task => task.done).length), 0), 0);
// What in Recently deleted this person can delete for good: a shared list's deletions only for its owner.
function purgeableTrash() {
  const owned = ownedSharedLists();
  return state.trash.filter(item => !item.shared || owned.includes(item.shared));
}
const backupsPageHTML = () => backupsHTML({
  hasRecoveryCopies: Boolean(recoveryCopies.recoveries().length),
  lastExport: backups.lastExport(),
  space: workspaceSpace(state),
  imageUsage: images.synced ? images.lastUsage() : undefined,
});
const storagePage = () => storagePageHTML({
  space: workspaceSpace(state),
  imageUsage: images.synced ? images.lastUsage() : undefined,
  completed: ownCompletedCount(),
  purgeable: purgeableTrash().length,
});
// Redraws Storage in place after it deletes something, and says what went.
function redrawStorage(page, message) {
  const next = document.createElement('div');
  next.innerHTML = storagePage();
  page.replaceWith(next.querySelector('.storage-page'));
  if (images.synced) showImageUsage();
  dialog.querySelector('#dialog-title').focus({ preventScroll: true });
  announce(message);
}
// Asks before deleting every completed task in the person's own lists for good, over the Storage page.
function confirmDeleteAllCompleted() {
  const count = ownCompletedCount();
  if (!count || dialog.querySelector(':scope > .discard-confirmation')) return;
  const opener = dialog.querySelector('[data-action="storage.deleteCompleted"]');
  const confirmation = document.createElement('dialog');
  confirmation.className = 'discard-confirmation';
  confirmation.setAttribute('role', 'alertdialog');
  confirmation.setAttribute('aria-labelledby', 'delete-completed-title');
  confirmation.setAttribute('aria-describedby', 'delete-completed-description');
  confirmation.innerHTML = compactDialogHTML(t.deleteCompletedTitle,
    `<p id="delete-completed-description" class="dialog-description">${e(p.deleteAllCompletedScope(count))}</p>`,
    `${button('dialog.keep', t.cancel, null, '', 'autofocus')}${button('storage.confirmDeleteCompleted', t.delete, null, 'danger-text')}`,
    { titleId: 'delete-completed-title' });
  let deleted = false;
  confirmation.querySelector('[data-action="storage.confirmDeleteCompleted"]').addEventListener('click', event => {
    event.stopPropagation();
    deleted = true;
    confirmation.close();
    deleteAllCompleted(count);
  });
  confirmation.addEventListener('close', () => {
    confirmation.remove();
    if (!deleted) opener?.focus({ preventScroll: true });
  });
  dismissOnBackdrop(confirmation, () => confirmation.close(), () => true);
  dialog.append(confirmation);
  confirmation.showModal();
}
// Deletes them and redraws Storage in place. Their images, if any, are cleared from the server at the next sync.
function deleteAllCompleted(count) {
  const page = dialog.querySelector('.storage-page');
  if (!page || !dispatch({ type: 'workspace.delete-completed' })) return;
  images.collectSoon();
  pulse('confirm');
  playSound('delete');
  redrawStorage(page, p.deletedCompleted(count));
}
/** @type {boolean | null} */
let recoveryCodeSetUp = null;
function showAccountMenu(returnAction) {
  openSettingsSurface(accountMenuHTML({ recoveryCodeSetUp }), returnAction ? 'back' : 'forward');
  dialog.querySelector('[data-action="dialog.back"]').onclick = () => settings('account.menu');
  focusSettingsRow(returnAction);
  if (account.client && account.id) {
    void readRecoveryEnvelope(account.client, account.id).then(envelope => {
      recoveryCodeSetUp = Boolean(envelope);
      const status = dialog.querySelector('.recovery-code-status');
      if (status?.isConnected) status.textContent = recoveryCodeSetUp ? '' : t.recoveryCodeNotSetUp;
    }).catch(() => {});
  }
}
function openAccountDetails(action, content) {
  openSettingsSurface(content, 'forward');
  dialog.querySelector('[data-action="dialog.back"]').onclick = () => showAccountMenu(action);
}
function showBackups(returnAction) {
  openSettingsSurface(backupsPageHTML(), returnAction ? 'back' : 'forward');
  dialog.querySelector('[data-action="dialog.back"]').onclick = () => settings('settings.backups');
  if (images.synced) showImageUsage();
  focusSettingsRow(returnAction);
}
function showStorage() {
  openBackupsPanel('backup.storage', storagePage());
  if (images.synced) showImageUsage();
  focusSettingsRow();
}
function showAbout(returnAction) {
  openSettingsSurface(aboutHTML({ headerBack: true }), returnAction ? 'back' : 'forward');
  dialog.querySelector('[data-action="dialog.back"]').onclick = () => settings('settings.about');
  focusSettingsRow(returnAction);
}
function showAboutWhatsNew() {
  seeChanges();
  openSettingsSurface(aboutWhatsNewHTML({ headerBack: true }), 'forward');
  dialog.querySelector('[data-action="dialog.back"]').onclick = () => showAbout('about.whatsNew');
  focusSettingsRow();
}
function showTrash() {
  openSettingsSurface(trashHTML(state, new Set(ownedSharedLists())), 'forward');
  dialog.querySelector('[data-action="dialog.back"]').onclick = () => settings('settings.trash');
  focusSettingsRow();
}
// Brings back one deletion from Recently deleted, as Undo would, and redraws the page in place.
function restoreFromTrash(id) {
  const entry = state.trash.find(item => item.entity.id === id);
  const page = dialog.querySelector('.trash-page');
  if (!entry || !page) return;
  const { name } = trashEntryDetails(state, entry);
  const rows = [...page.querySelectorAll('[data-trash-entry]')];
  const index = rows.findIndex(row => row.dataset.trashEntry === id);
  const banner = toasts.findUndo(item => item.deletedId === id);
  if (!dispatch({ type: 'undo', deletedId: id }, { dismissBanner: banner })) return;
  pulse('confirm');
  playSound('undo');
  const next = document.createElement('div');
  next.innerHTML = trashHTML(state, new Set(ownedSharedLists()));
  page.replaceWith(next.querySelector('.trash-page'));
  const restoreButtons = [...dialog.querySelectorAll('.trash-restore')];
  const focus = restoreButtons[Math.min(index, restoreButtons.length - 1)] || dialog.querySelector('#dialog-title');
  focus.focus({ preventScroll: true });
  dialog.querySelector('.trash-page [role="status"]').textContent = p.restored(name);
}
// Asks before deleting for good, on top of Recently deleted as a draft's discard is asked: one deletion by its ID, or
// with none the whole trash.
function confirmPurge(id) {
  const entry = id === undefined ? null : state.trash.find(item => item.entity.id === id);
  const purgeable = purgeableTrash();
  if ((id !== undefined && !entry) || !purgeable.length || dialog.querySelector(':scope > .discard-confirmation')) return;
  const name = entry ? trashEntryDetails(state, entry).name : '';
  const withImages = hasImages({ categories: [], trash: entry ? [entry] : purgeable });
  const opener = dialog.querySelector(id === undefined ? '[data-action="trash.purgeAll"],[data-action="storage.emptyTrash"]' : `[data-action="trash.purge"][data-id="${CSS.escape(id)}"]`);
  const confirmation = document.createElement('dialog');
  confirmation.className = 'discard-confirmation';
  confirmation.setAttribute('role', 'alertdialog');
  confirmation.setAttribute('aria-labelledby', 'purge-title');
  confirmation.setAttribute('aria-describedby', 'purge-description');
  confirmation.innerHTML = compactDialogHTML(entry ? p.deleteForeverTitle(name) : p.deleteAllForeverTitle(purgeable.length),
    `<p id="purge-description" class="dialog-description">${entry ? p.deleteForeverBody(withImages) : p.deleteAllForeverBody(withImages)}</p>`,
    `${button('dialog.keep', t.cancel, null, '', 'autofocus')}${button('trash.confirmPurge', t.deleteForever, null, 'danger-text')}`,
    { titleId: 'purge-title' });
  let purged = false;
  confirmation.querySelector('[data-action="trash.confirmPurge"]').addEventListener('click', event => {
    event.stopPropagation();
    purged = true;
    confirmation.close();
    purgeFromTrash(id, name, withImages);
  });
  confirmation.addEventListener('close', () => {
    confirmation.remove();
    if (!purged) opener?.focus({ preventScroll: true });
  });
  dismissOnBackdrop(confirmation, () => confirmation.close(), () => true);
  dialog.append(confirmation);
  confirmation.showModal();
}
// Deletes for good and redraws Recently deleted, or Storage, in place. Images nothing refers to any more are cleared
// from the server at the next sync instead of the daily check, so their space comes back soon.
function purgeFromTrash(id, name, withImages) {
  const storage = id === undefined && dialog.querySelector('.storage-page');
  const page = dialog.querySelector('.trash-page');
  if (!page && !storage) return;
  const index = id === undefined ? 0 : [...page.querySelectorAll('[data-trash-entry]')].findIndex(row => row.dataset.trashEntry === id);
  // An Undo toast for a deletion that is gone for good goes with it.
  const banner = id === undefined ? undefined : toasts.findUndo(item => item.deletedId === id);
  if (id === undefined) toasts.clear(item => item.deletedId === undefined);
  if (!dispatch({ type: 'trash.purge', owned: ownedSharedLists(), ...(id !== undefined && { deletedId: id }) }, { dismissBanner: banner })) return;
  if (withImages) { images.collectSoon(); clearSharedImagesSoon = true; }
  pulse('confirm');
  playSound('delete');
  // What is still shown after emptying is text replaced in lists other people own.
  const emptied = shownTrash(state, new Set(ownedSharedLists())).length ? t.trashEmptiedOwn : t.trashEmptied;
  if (storage) { redrawStorage(storage, emptied); return; }
  const next = document.createElement('div');
  next.innerHTML = trashHTML(state, new Set(ownedSharedLists()));
  page.replaceWith(next.querySelector('.trash-page'));
  const restoreButtons = [...dialog.querySelectorAll('.trash-restore')];
  const focus = restoreButtons[Math.min(index, restoreButtons.length - 1)] || dialog.querySelector('#dialog-title');
  focus.focus({ preventScroll: true });
  dialog.querySelector('.trash-page [role="status"]').textContent = id === undefined ? emptied : p.deletedForever(name);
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
  if (dialog.querySelector(':scope > .discard-confirmation')) return;
  // Open edits are saved first, so they count among what has yet to sync.
  if (sync) saveOpenEdits();
  const prompt = () => signOutPrompt({ pendingChanges: sync?.hasPendingChanges, waitingImages });
  const shown = prompt();
  const opener = dialog.querySelector('[data-action="account.signOut"]');
  const confirmation = document.createElement('dialog');
  confirmation.className = 'discard-confirmation';
  confirmation.setAttribute('role', 'alertdialog');
  confirmation.setAttribute('aria-labelledby', 'sign-out-title');
  confirmation.setAttribute('aria-describedby', 'sign-out-detail');
  const description = `<p class="dialog-description" id="sign-out-detail">${shown.detail}</p>
    <p class="danger-text" role="alert" hidden></p>`;
  const actions = `${button('dialog.keep', t.cancel, null, '', 'autofocus')}<button type="button" id="confirm-sign-out" class="danger-text">${shown.confirm}</button>`;
  confirmation.innerHTML = compactDialogHTML(t.signOutTitle, description, actions, { titleId: 'sign-out-title' });
  const cancel = confirmation.querySelector('[data-action="dialog.keep"]');
  const confirm = confirmation.querySelector('#confirm-sign-out');
  const alert = confirmation.querySelector('[role="alert"]');
  const detail = confirmation.querySelector('#sign-out-detail');
  // Sync is tried once more while the dialog is up, and the warning goes if everything got through.
  if (shown.unsynced) {
    void Promise.all([sync?.refresh(), images.upload().catch(() => {})]).then(() => {
      if (!detail.isConnected || accountActionPending) return;
      const next = prompt();
      detail.textContent = next.detail;
      confirm.textContent = next.confirm;
    });
  }
  confirmation.addEventListener('cancel', event => { if (accountActionPending) event.preventDefault(); });
  confirmation.addEventListener('close', () => {
    confirmation.remove();
    opener?.focus({ preventScroll: true });
  });
  dismissOnBackdrop(confirmation, () => { if (!accountActionPending) confirmation.close(); }, () => true);
  confirm.onclick = async event => {
    event.stopPropagation();
    if (accountActionPending) return;
    accountActionPending = cancel.disabled = confirm.disabled = true;
    alert.hidden = true;
    const error = await account.signOut();
    accountActionPending = false;
    if (!error) return;
    cancel.disabled = confirm.disabled = false;
    alert.hidden = false;
    alert.textContent = error;
    confirm.focus();
  };
  dialog.append(confirmation);
  confirmation.showModal();
}
function confirmDeleteAccount() {
  // The shared lists the account takes with it. An account with none sees the screen as it always was.
  if (shared) takeSharedLists();
  const stake = shared ? accountSharedLists(state, account.id) : { owned: [], joined: [] };
  // Its shared categories are said once each, with their lists.
  const categories = shared ? accountSharedCategories(state, account.id) : { owned: [], joined: [] };
  const sharing = stake.owned.length > 0 || stake.joined.length > 0 || categories.owned.length > 0 || categories.joined.length > 0;
  /**
   * For each list the account owns, by shared list ID: who would be asked to take it over, as on the category
   * screen, and the request that waits, if any. Deleting the account deletes every list nobody has taken over yet,
   * so the screen asks and says to come back once they have said yes; it doesn't wait for them.
   */
  const heirs = new Map();
  const requests = new Map();
  let failure = null;
  // The lists the server said the account owns that the screen didn't show as owned, once the person was told.
  let unseenTold = '';
  const description = `<p class="dialog-description">${t.deleteAccountDetail}
      <button type="button" class="delete-account-export" data-action="backup.export">${t.deleteAccountExport}</button></p>
    <p id="backup-export-error" class="danger-text" role="alert" hidden></p>
    ${sharing ? '<div class="account-delete-shared"></div>' : ''}
    <input type="email" name="email" autocomplete="username" value="${e(account.email || '')}" hidden readonly>
    ${passwordField({ id: 'delete-account-password' })}
    <p class="danger-text" role="alert"></p>`;
  const actions = `<button type="submit" class="danger-button" id="confirm-delete-account">${t.deleteAccount}</button>`;
  openAccountDetails('account.delete', compactDialogHTML(t.deleteAccountTitle, description, actions, { headerBack: true, form: true }));
  const back = dialog.querySelector('[data-action="dialog.back"]');
  const form = dialog.querySelector('form');
  const { password } = form.elements;
  const confirm = dialog.querySelector('#confirm-delete-account');
  const alert = dialog.querySelector('[role="alert"]');
  prepareAccountForm(form);
  password.focus();
  const block = dialog.querySelector('.account-delete-shared');
  // A list someone took over goes from the board, and from the screen when it is drawn again.
  function drawShared() {
    if (!block?.isConnected) return;
    stake.owned = stake.owned.filter(entry => shared.pins(entry.list.sharedId));
    block.innerHTML = accountDeleteSharedHTML({ stake, categories, heirs, requests, failure });
  }
  function load(entry) {
    const { sharedId } = entry.list;
    heirs.set(sharedId, undefined);
    void Promise.allSettled([shared.heir(sharedId), shared.handoverRequest(sharedId)]).then(([heir, request]) => {
      heirs.set(sharedId, heir.status === 'fulfilled' ? heir.value : { failed: true });
      requests.set(sharedId, request.status === 'fulfilled' ? request.value : null);
      drawShared();
    });
  }
  if (block) {
    drawShared();
    for (const entry of stake.owned) if (entry.readable) load(entry);
    block.onclick = async ({ target }) => {
      const ask = target.closest('[data-ask-list]');
      if (!ask || ask.disabled) return;
      ask.disabled = true;
      const entry = stake.owned.find(each => each.list.sharedId === ask.dataset.askList);
      failure = null;
      try {
        await shared.askToTakeOver(ask.dataset.askList, ask.dataset.heir);
        const heir = heirs.get(ask.dataset.askList);
        announce(p.listHandOverAsked(p.person(heir?.name, heir?.email)));
      } catch (error) {
        if (entry) failure = { listId: entry.list.id, message: sharingError(error) };
      }
      // Whom it waits for now, or who can be asked when that changed.
      if (entry) load(entry);
    };
  }
  form.onsubmit = async event => {
    event.preventDefault();
    if (confirm.disabled) return;
    alert.textContent = fieldProblem(form);
    if (alert.textContent) return;
    accountActionPending = back.disabled = confirm.disabled = password.disabled = true;
    confirm.textContent = t.deletingAccount;
    alert.textContent = '';
    // A list someone said yes to taking over would be deleted for everyone if the account went before it
    // passed to them, which takes a moment: the deletion waits for it.
    const underWay = stake.owned.length ? await takeOverUnderWay({ shared, lists: stake.owned.map(entry => entry.list) }) : null;
    // A list the account owns that the screen didn't show as theirs, as one handed to them on another device that
    // this device has not followed yet, is deleted for everyone with the account: the person is told once, and the
    // screen drawn again from the board as it is now.
    takeSharedLists();
    const found = shared && !underWay ? await ownedUnseen({ shared, stake, board: state }) : null;
    const unseen = found ? [...found.handed, ...found.offBoard].join(',') : '';
    const moreOwned = unseen && unseen !== unseenTold ? unseen.split(',').length : 0;
    if (moreOwned) {
      unseenTold = unseen;
      takeSharedLists();
      const fresh = accountSharedLists(state, account.id);
      for (const entry of fresh.owned) {
        if (stake.owned.some(each => each.list.sharedId === entry.list.sharedId)) continue;
        stake.owned.push(entry);
        if (entry.readable) load(entry);
      }
      stake.joined = fresh.joined;
      drawShared();
    }
    const error = underWay ? p.accountDeleteHeld(underWay.list.name, p.person(underWay.request.name, underWay.request.email))
      : moreOwned && found ? p.accountDeleteMoreOwned(found.handed.length, found.offBoard.length)
      : await account.deleteAccount({ password: password.value });
    accountActionPending = false;
    if (!error) return;
    back.disabled = confirm.disabled = password.disabled = false;
    confirm.textContent = t.deleteAccount;
    alert.textContent = error;
    password.select();
    password.focus();
  };
}
function restoreWorkspace(workspace, pictures, shared = []) {
  if (behindOtherTab()) takeOtherTabWorkspace();
  takeSharedLists();
  // A backup holds the person's own lists. The lists shared with others stay on the board where they are, or in
  // the first category when theirs is not in the backup. The shared lists the backup holds come back beside them
  // as lists of the person's own, never into the shared lists (backup-shared.js).
  workspace = restoredWorkspace(workspace, state);
  const copies = withBackupSharedLists(workspace, shared, state);
  workspace = copies.workspace;
  let result;
  try { result = writeWorkspace(workspace); } catch { return t.restoreFailed; }
  if (!result.ok) {
    if (result.readOnly) {
      storageError = result.error;
      refreshStatus();
    }
    return result.readOnly ? result.error : t.restoreFailed;
  }
  storageError = '';
  state = workspace;
  undoHistory.clear();
  updateReminderAlerts(state);
  updateShareTargets(state);
  toasts.clear();
  closeDialog(true);
  renderApp();
  focusCategory();
  confirmChange(copies.added || copies.skipped ? p.backupRestoredShared(copies.added, copies.skipped) : t.backupRestored);
  // The pictures that came with the backup are kept here and uploaded where the server lacks them.
  images.collectSoon();
  if (pictures?.size) void images.restore(pictures).then(() => imageViews.refresh());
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

async function addGoogleKeep(parsed, onProgress) {
  let prepared = null;
  if (parsed.imageCount > 0) {
    let maxBytes = IMAGE_QUOTA_BYTES;
    const used = images.lastUsage?.();
    if (typeof used === 'number' && used >= 0) maxBytes = Math.max(0, IMAGE_QUOTA_BYTES - used);
    prepared = await prepareGoogleKeepImages(parsed, shrinkImage, {
      maxFiles: MAX_IMAGE_FILES, maxBytes, onProgress,
    });
  }
  let plan;
  try { plan = importGoogleKeep(state, parsed, prepared?.itemImages ?? new Map()); }
  catch (error) { return error.message; }
  if (!dispatch({ type: 'category.import', categories: plan.categories }, { render: false })) return t.googleKeepFailed;
  closeDialog(true);
  renderApp();
  focusCategory();
  const totalItems = plan.notes + plan.tasks;
  announce(t.googleKeepImported(count(plan.lists, 'list'), count(totalItems, 'item')));
  if (prepared?.pictures.size) {
    images.collectSoon();
    void images.restore(prepared.pictures).then(() => imageViews.refresh());
  }
}

const RUN_HOLD = 1000;
// `delays` holds how long after the click each row ticks; `relocating` are rows already in Completed that move
// within it, such as a finished parent's other subtasks: they stay where they were until the rest move.
function animateTaskStatus(rows, listId, taskId, completed, scrollTop,
  { delays = new Map(), run = false, relocating = [], hold = 0 } = {}) {
  const list = app.querySelector(`[data-list="${listId}"]`);
  const section = list.querySelector('.completed-section');
  const container = section.parentElement;
  const activeList = list.querySelector('.task-list');
  const completedList = section.querySelector('.completed-task-list');
  const source = completed ? activeList : completedList;
  const target = completed ? completedList : activeList;
  const anchors = new Map([...source.children].map(card => [card.dataset.task, card]));
  // A Completed section has cards only for the tasks it shows (see drawCompleted): other ticked rows have none to arrive as.
  const destinations = rows.map(({ id }) => target.querySelector(`[data-task="${id}"]`)).filter(Boolean);
  const completedCount = completedList.childElementCount + Number(section.dataset.undrawn ?? 0);
  const previousCount = completedCount + (completed ? -rows.length : rows.length);
  const firstCompletion = completed && previousCount === 0;
  const lastReopening = !completed && completedCount === 0;
  const label = section.querySelector('.completed-label');

  for (const destination of destinations) destination.hidden = !firstCompletion;
  if (!completed) section.open = true;
  if (!firstCompletion) label.textContent = p.completed(previousCount);
  const now = performance.now();
  for (const { card, id, nextId } of rows.toReversed()) {
    card.removeAttribute('data-task');
    card.dataset.heldTask = id;
    card.inert = true;
    card.classList.remove('task-completing', 'task-reopening');
    card.classList.add(completed ? 'task-completing' : 'task-reopening');
    // A held row put back after the board redraws carries on its tick from where it was, instead of replaying it.
    card.dataset.tickAt ??= String(now + (delays.get(id) ?? 0));
    card.style.setProperty('--cascade', `${Number(card.dataset.tickAt) - now}ms`);
    card.querySelector('[data-action="task.toggle"]').checked = completed;
    source.insertBefore(card, anchors.get(nextId) ?? null);
    anchors.set(id, card);
  }
  const relocated = relocating.map(({ id }) => completedList.querySelector(`[data-task="${id}"]`)).filter(Boolean);
  for (const card of relocated) card.hidden = true;
  destinations.push(...relocated);
  const completedAnchors = new Map([...completedList.children].map(card => [card.dataset.task, card]));
  for (const { card, id, nextId } of relocating.toReversed()) {
    card.removeAttribute('data-task');
    card.dataset.heldTask = id;
    card.inert = true;
    completedList.insertBefore(card, completedAnchors.get(nextId) ?? null);
    completedAnchors.set(id, card);
  }

  // A completed or reopened task stays in place as long either way, so its tick can finish before it moves;
  // a parent waits for its last subtask's tick too. Once a quick run of completions shows, the rows wait
  // until the run has paused for RUN_HOLD, and a cleared list's rows until its celebration is over (`hold`).
  const tickDelay = 600 + Math.max(0, ...delays.values());
  const delay = Math.max(run ? Math.max(tickDelay, RUN_HOLD) : tickDelay, hold);
  const moveAt = now + delay;
  // The rows move out, then into place: two moves.
  taskMotionUntil = Math.max(taskMotionUntil, moveAt + 2 * taskMoveTiming.duration);
  const outgoing = [...rows, ...relocating].map(({ card }) => card);
  const animations = lastReopening ? [] : animateTaskRows(outgoing, false, delay);
  // The open tasks' card shrinks away with its last rows, and grows back with the first reopened ones, along with
  // the gap between it and Completed.
  const showsOpen = () => [...activeList.children].some(card => card.matches('[data-task]:not([hidden]),.task-draft'));
  const emptying = completed && !showsOpen();
  const filling = !completed && !showsOpen();
  const cardFrames = () => [
    { paddingBlock: '0px' }, { paddingBlock: getComputedStyle(activeList).paddingBlock },
  ];
  if (emptying) {
    animations.push(activeList.animate(cardFrames().toReversed(), { ...taskMoveTiming, delay }));
    if (!firstCompletion) {
      animations.push(container.animate([{ marginTop: getComputedStyle(container).marginTop }, { marginTop: '0px' }],
        { ...taskMoveTiming, delay }));
    }
  }
  if (firstCompletion || lastReopening) {
    container.classList.add('is-moving');
    const expanded = { gridTemplateRows: 'minmax(0,1fr)', marginTop: emptying ? '0px' : getComputedStyle(container).marginTop };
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
  // Another completion in this list before the rows start moving joins them, from a fresh redraw: the held rows
  // are left out of place, their move called off, and put back in place by the next call.
  settle.holds = (id, parent) => completed && id === listId && parent === source && source.isConnected
    && performance.now() < moveAt;
  settle.keep = () => {
    if (settleTaskStatus !== settle) return;
    settleTaskStatus = null;
    for (const animation of animations) animation.cancel();
  };
  settle.destinations = destinations;
  settleTaskStatus = settle;
  Promise.allSettled(animations.map(animation => animation.finished)).then(async () => {
    if (settleTaskStatus !== settle) return;
    placeDestinations();
    if ((!completed || section.open) && !firstCompletion && !reduce.matches) {
      const arriving = animateTaskRows(destinations, true);
      if (filling) {
        arriving.push(activeList.animate(cardFrames(), taskMoveTiming));
        if (!lastReopening) {
          arriving.push(container.animate([{ marginTop: '0px' }, { marginTop: getComputedStyle(container).marginTop }],
            taskMoveTiming));
        }
      }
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
  const { task: taskId, listId } = task.dataset;
  // Tasks completed in a quick run stay where they are, ticked, so the next box is still under the pointer;
  // they all move to Completed together once the run ends.
  const holding = completed && settleTaskStatus?.holds?.(listId, task.parentElement) ? settleTaskStatus : null;
  if (!holding) settleTaskStatus?.();
  const list = current()?.lists.find(list => list.id === listId);
  const item = list?.tasks.find(entry => entry.id === taskId);
  if (!item) return;

  // Reopening a subtask of a done parent reopens the parent too (see task.toggle), so its row moves with the subtask.
  const reopenedParentId = completed ? undefined : list.tasks.find(entry => entry.id === item.parentId && entry.done)?.id;
  const childIds = new Set(taskChildren(list.tasks, taskId).map(child => child.id));
  const rowId = card => card.dataset.task ?? card.dataset.heldTask;
  const rowsOf = (cards, moves) => cards.flatMap((card, index) => moves(card) ? [{
    card, id: rowId(card), nextId: cards[index + 1] && rowId(cards[index + 1]),
  }] : []);
  const peers = [...task.parentElement.querySelectorAll(':scope > :is([data-task],[data-held-task])')];
  const moving = card => card === task || childIds.has(card.dataset.task) || (reopenedParentId && card.dataset.task === reopenedParentId)
    || Boolean(holding && card.dataset.heldTask);
  const rows = rowsOf(peers, moving);
  const completedPeers = completed
    ? [...task.closest('[data-list]').querySelectorAll('.completed-task-list > :is([data-task],[data-held-task])')] : [];
  const relocating = rowsOf(completedPeers, card => Boolean(holding && card.dataset.heldTask));
  const animate = !reduce.matches && (completed || task.closest('.completed-section[open]'));
  const scrollTop = task.closest('.list-body').scrollTop;
  let focus = animate ? null : `[data-task="${taskId}"] input`;
  if (completed) {
    const index = peers.indexOf(task);
    const staysActive = card => !moving(card);
    const adjacent = peers.slice(index + 1).find(staysActive) || peers.slice(0, index).findLast(staysActive);
    const listSelector = `[data-list="${listId}"]`;
    focus = adjacent ? `[data-task="${adjacent.dataset.task}"] input`
      : animate && !list.tasks.some(entry => entry.done)
        ? addTaskSelector(listId) : `${listSelector} .completed-toggle`;
  }

  const cascade = completed ? subtaskCascade(rows, childIds) : [];
  const delays = new Map(cascade.map(({ id, delay }) => [id, delay]));

  if (!dispatch({ type: 'task.toggle', listId, taskId }, { focus, message: completed ? t.taskCompleted : t.taskReopened })) {
    task.querySelector('input').checked = !completed;
    holding?.();
    return;
  }
  holding?.keep();
  if (completed) pulse('confirm');
  // Completing the last open task in a list celebrates the cleared list, one thing after another: the task ticks and
  // rings as usual, then CLEARED_PAUSE after the last tick the light crosses the list with its run of notes, and only
  // once that has faded do the rows move to Completed.
  const cleared = completed && isListCleared(listId);
  if (!completed) playSound('reopen');
  else {
    // A completed parent's open subtasks tick in turn from the top, each a step up the scale, as if clicked
    // in a quick run.
    playSound('complete');
    for (const row of cascade) playSound('chime', row.delay);
  }
  const lastTick = Math.max(0, ...delays.values());
  const celebrateAt = lastTick + CLEARED_PAUSE;
  if (cleared) playSound('clearedRun', celebrateAt);
  if (!animate) return;
  animateTaskStatus(rows, listId, taskId, completed, scrollTop,
    { delays, run: Boolean(holding), relocating, hold: cleared ? celebrateAt + CLEARED_LENGTH : 0 });
  // After the ticked rows are held back in place, so the cards that light up are the ones on screen.
  if (cleared) setTimeout(() => celebrateClearedList(listId), celebrateAt);
}

// A completed parent's open subtasks, each with how long after the parent it ticks: CASCADE_STEP apart,
// closer together for a long list so the whole run stays within CASCADE_MAX.
const CASCADE_STEP = 70;
const CASCADE_MAX = 400;
function subtaskCascade(rows, childIds) {
  const opening = rows.filter(({ card, id }) => childIds.has(id) && !card.querySelector('[data-action="task.toggle"]').checked);
  const step = Math.min(CASCADE_STEP, CASCADE_MAX / Math.max(opening.length, 1));
  return opening.map((row, index) => ({ id: row.id, delay: Math.round((index + 1) * step) }));
}

function isListCleared(listId) {
  const list = current()?.lists.find(item => item.id === listId);
  return Boolean(list?.tasks.length) && !list.tasks.some(item => !item.done);
}
// The card of the list's open tasks lights up, a band of light crossing it, while the last one waits to move. The
// rest of the list stays as it is: the celebration is for what was left to do.
function celebrateClearedList(listId) {
  const list = app.querySelector(`[data-list="${CSS.escape(listId)}"]`);
  if (!list) return;
  const cards = [...list.querySelectorAll('.task-list')];
  list.classList.remove('list-cleared');
  for (const card of cards) card.classList.remove('cleared-card');
  void list.offsetWidth; // Restart the animation when another list was cleared just before.
  const showing = cards.filter(card => card.offsetHeight > 0);
  if (!showing.length) return;
  for (const card of showing) card.classList.add('cleared-card');
  list.classList.add('list-cleared');
  clearedListEnds.get(list)?.abort();
  const ending = new AbortController();
  clearedListEnds.set(list, ending);
  list.addEventListener('animationend', event => {
    if (event.animationName !== 'list-cleared-surface' || !event.target.classList.contains('cleared-card')) return;
    ending.abort();
    list.classList.remove('list-cleared');
    for (const card of showing) card.classList.remove('cleared-card');
  }, { signal: ending.signal });
}
// Each list's celebration under way, so one that starts again calls off the end of the last.
const clearedListEnds = new WeakMap();

function trackOverlayHistory() {
  if (android || historyBackPending || activeTaskScreen || !window.history
      || window.navigator?.userActivation?.hasBeenActive === false) return;
  if (!window.history.state?.noticasOverlay) {
    window.history.pushState({ ...window.history.state, noticasOverlay: true }, '');
  }
}

function hasBoardOverlay() {
  return dialog.open || categoryManager.open || menu || taskSearch.active() || Boolean(activeNote);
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

// A new item opens from an Add button, or prefilled from text shared to Noticas.
function openTaskScreen(card, { addButton, prefill, onClosed, fromHistory = false, swap = false } = {}) {
  // A saved task's page shows a frame after it is opened, so one being opened counts as open.
  if ((!card && !addButton && !prefill) || taskScreen.open || activeTaskScreen) return false;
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
  if (card && isNote(list?.tasks.find(item => item.id === card.dataset.task))) return false;
  if (!list && prefill) list = pendingList = { id: uid(), name: t.defaultList, tasks: [] };
  if (!list) return false;
  const listId = list.id;
  // A new item starts as the kind last added to this list, or last shared. A saved note opens on its own page instead.
  const noteDraft = isNew && (prefill ? prefill.kind : lastKind(addKindKey(listId))) === 'note';
  // The sheet offers every list.
  const task = isNew ? { id: uid(), title: prefill?.title ?? '', details: prefill?.details ?? '' }
    : list.tasks.find(item => item.id === card.dataset.task);
  if (!task) return false;
  const taskId = task.id;
  let categoryId = category?.id ?? uid();
  let activeListId = listId;
  let addedId = null;
  // New tasks saved to a list in another category, which the board behind the sheet doesn't show.
  let addedElsewhere = 0;
  let addedNote = false;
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
    // A task can be added or moved to a list in another category; its sheet lists every category in the workspace's order.
    listGroups: !pendingList ? destinationListGroups(categoryId, activeListId)
      .map(({ id, name, lists }) => ({ id, name, lists })) : null,
    reminderHint: reminderHint(), onReminderSet: reminderSaved, note: noteDraft,
    defaultNoteForList: isNew && !prefill ? id => lastKind(addKindKey(id)) === 'note' : null,
    canTurn: () => canTurnOnScreen(taskId), turn: () => turnOpenItem(taskId), swap, library: images, addImages: prefill?.images,
    card: () => (categoryId === state.selectedId ? app.querySelector(`[data-task="${CSS.escape(taskId)}"]`) : null),
    place: () => positionFullScreenDialog(taskScreen),
    create: isNew && ((destination, fields) => {
      if (!createPendingList()) return false;
      const id = addedId ? uid() : taskId;
      categoryId = state.categories.find(cat => cat.lists.some(item => item.id === destination.id))?.id ?? categoryId;
      const asNote = fields.kind === 'note';
      const added = asNote ? { kind: 'note', title: fields.title, details: fields.details, images: fields.images, reminder: fields.reminder } : fields;
      addedNote = asNote;
      if (!dispatch({ type: 'task.add', categoryId, listId: destination.id, id, ...added },
        { render: false, message: asNote ? t.noteAdded : 'Task added.' })) return false;
      if (!prefill) rememberKind(addKindKey(destination.id), asNote ? 'note' : 'task');
      // What another app sent into a shared list is now everyone's on it.
      if (prefill && destination.sharedId) toasts.show({ message: p.addedToShared(destination.name), wrap: true, timed: true });
      // The sound and haptic answer the Save tap at once; waiting for the sheet to slide away and the task to pop
      // put them a third of a second behind the finger.
      pulse('confirm');
      playSound('add');
      addedId = id;
      addedElsewhere = categoryId === state.selectedId ? 0 : (destination.id === activeListId ? addedElsewhere : 0) + 1;
      activeListId = destination.id;
      return true;
    }),
    update: (action, message = 'Task updated.') => dispatch({ ...action, categoryId, listId: activeListId },
      action.type === 'task.reminder' ? reminderOptions(action.taskId, action.reminder, { render: false, host: taskScreen })
        : { render: false, message }),
    dragFeedback,
    // Puts a subtask before the sibling named by beforeId, or after the last one.
    reorderSubtask(subtaskId, beforeId) {
      const tasks = state.categories.find(cat => cat.id === categoryId)?.lists.find(item => item.id === activeListId)?.tasks ?? [];
      const subtask = tasks.find(item => item.id === subtaskId);
      if (!subtask?.parentId) return false;
      const rest = tasks.filter(item => item !== subtask);
      const siblings = rest.filter(item => item.parentId === subtask.parentId);
      const before = beforeId ? siblings.find(item => item.id === beforeId) : null;
      const anchor = before ?? siblings.at(-1) ?? rest.find(item => item.id === subtask.parentId);
      const index = before ? rest.indexOf(before) : rest.indexOf(anchor) + 1;
      return dispatch({
        type: 'task.move', categoryId, listId: activeListId, taskId: subtaskId, toListId: activeListId, index, parentId: subtask.parentId,
      }, { render: false, message: t.subtaskMoved });
    },
    move(destination) {
      const target = state.categories.find(cat => cat.lists.some(item => item.id === destination.id));
      const elsewhere = target && target.id !== categoryId;
      const from = state.categories.find(cat => cat.id === categoryId);
      const source = from?.lists.find(item => item.id === activeListId);
      const current = source?.tasks.find(item => item.id === taskId);
      if (!current) return false;
      const message = elsewhere ? p.taskMovedToCategory(destination.name, target.name) : p.taskMoved(destination.name);
      if (!dispatch({
        type: 'task.move', categoryId, listId: activeListId, taskId, toListId: destination.id, index: 0, withSubtasks: true,
        ...(elsewhere ? { toCategoryId: target.id } : {}),
      }, { render: false, message })) return false;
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
      // The page empties itself as it closes, taking an Undo shown on it along; it comes back to the board at once.
      toasts.render();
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
      if (moved && action === 'delete') afterCardPage(() => {
        const banner = { message: p.deleted(moved.title), undoAction: 'undo', deletedId: taskId };
        if (dispatch({ type: 'task.delete', categoryId, listId: activeListId, taskId }, { message: banner.message, banner, focus: '.toast-undo' }) !== false) {
          pulse();
          playSound('delete');
        }
      });
      else if (moved && action === 'toggle') {
        if (dispatch({ type: 'task.toggle', categoryId, listId: activeListId, taskId }, { message: moved.done ? t.taskReopened : t.taskCompleted })) {
          if (!moved.done) pulse('confirm');
          playSound(moved.done ? 'reopen' : 'complete');
        }
      } else if (action === 'delete') afterCardPage(() => deleteTask(restored));
      else if (action === 'kind') { /* The note's page takes this one's place. */ }
      else if (action === 'toggle' && restored) toggleTask(restored, !task.done);
      else if (parentId) { /* The parent opens below. */ }
      else if (isNew) {
        // Point out the task the sheet just saved, now that the board is back in view.
        if (action === 'save' && restored && addedId) {
          revealTask(restored);
          markAddedTasks([addedId], { saved: true });
        }
        (addButton?.isConnected ? addButton : app.querySelector(addTaskSelector(restored?.dataset.listId ?? listId)))
          ?.focus({ preventScroll: true });
      } else restored?.querySelector(taskOpenSelector())?.focus({ preventScroll: true });
      if (!android && !historyBackPending) {
        // The note's page that takes this one's place keeps its step in history.
        if (action === 'kind' && window.history.state?.noticasTask === taskId) {
          const { noticasTask: _turned, ...entry } = window.history.state;
          window.history.replaceState({ ...entry, noticasOverlay: true }, '');
          releaseOverlayHistory();
        // History may change again while the dialog is animating out.
        } else if (!fromHistory && window.history.state?.noticasTask === taskId) backFromScreen();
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
        const message = (addedNote ? p.noteAddedToCategory : p.taskAddedToCategory)(addedElsewhere, addedTo.name, addedCategory.name);
        toasts.show({ message, timed: true, wrap: true });
        announce(message);
      } else if (moved && action !== 'delete') {
        // The move itself was announced when it happened.
        toasts.show({ message: p.taskMovedToCategory(movedList.name, state.categories.find(cat => cat.id === categoryId).name), timed: true, wrap: true });
      }
      onClosed?.(addedTo ? { listId: addedTo.id, listName: addedTo.name, kind: addedNote ? 'note' : 'task' } : null);
    },
  });
  activeTaskScreen = { ...screen, taskId, trackHistoryAfterBack: historyBackPending && !fromHistory };
  if (keyboardRide) {
    rideKeyboard(taskScreen, taskScreen.querySelector('.task-screen-surface'), {
      signal: keyboardRide.signal, onLift: () => positionFullScreenDialog(taskScreen),
      onDismiss: () => { if (!choosingImages()) activeTaskScreen?.back(); },
    });
  }
  positionFullScreenDialog(taskScreen);
  if (!android && !fromHistory && !historyBackPending) trackTaskHistory(taskId);
  refreshStatus();
  return true;
}

// On desktop a note is edited in place on its list, like a task; elsewhere it opens in its own editor.
const inlineNotes = () => !isAndroid && !narrow.matches;
function openNote(options) {
  return inlineNotes() ? editNoteInline(options) : openNoteScreen(options);
}

function noteInput(name, value, label, limit) {
  const input = document.createElement('textarea');
  input.className = 'task-inline-input';
  input.name = name;
  input.rows = 1;
  input.maxLength = limit;
  input.value = value;
  input.placeholder = label;
  input.setAttribute('aria-label', label);
  input.setAttribute('aria-describedby', 'inline-edit-help');
  return input;
}

let editedNoteField = () => null;

// A saved note's title and text become fields in its card. Leaving them saves the note, as the note editor does when it
// closes: an emptied note is deleted, with Undo. A new note is typed into addTask's draft. Enter in the title moves on to the text, where it starts a new line; Escape saves.
function editNoteInline({ card, atTitle = false }) {
  if (activeNote || taskScreen.open) return false;
  activeInlineEdit?.();
  if (activeInlineEdit) return false;
  closeMenu(false);
  // A click on this note that also ended the edit of another has redrawn the list under it: open the card that
  // took its place.
  if (!card.isConnected) {
    card = app.querySelector(`[data-task="${CSS.escape(card.dataset.task)}"]`);
    if (!card) return false;
  }
  const categoryId = state.selectedId;
  const listId = card.dataset.listId;
  const findList = () => state.categories.find(c => c.id === categoryId)?.lists.find(list => list.id === listId);
  const existing = findList()?.tasks.find(item => item.id === card.dataset.task);
  if (!existing) return false;
  const { id } = existing;
  const cardText = captureNoteCard(card);
  const titleInput = noteInput('title', existing.title, t.noteTitle, TITLE_LIMIT);
  // Lines written as Markdown lists show as bullets here too, as on the card; left untouched, the note isn't saved again.
  const shownDetails = showBullets(existing.details);
  const detailsInput = noteInput('details', shownDetails, t.addDescription, 10000);
  detailsInput.setAttribute('aria-label', t.description);
  detailsInput.setAttribute('data-multiline', '');
  const titleField = document.createElement('h3');
  const detailsField = document.createElement('p');
  titleField.className = detailsField.className = 'task-field is-editing';
  titleField.append(titleInput);
  detailsField.append(detailsInput);
  // The note's images stay under its fields, and its tools under them, as a task's do: its checkbox, Add image and Add
  // reminder, as icons. Its menu stays out of the way until the edit closes, so the fields take the card's full width.
  const strip = card.querySelector('.task-images');
  const tools = document.createElement('div');
  tools.className = 'task-edit-tools';
  tools.innerHTML = checkboxToolHTML(false) + imageAddHTML + reminderToolHTML;
  card.querySelector('.task-text').replaceChildren(titleField, detailsField, ...(strip ? [strip] : []), tools);
  card.classList.add('task-editing', 'note-editing');
  if (existing.images?.length) refreshCardImages(id, existing);
  const imageButton = /** @type {HTMLButtonElement} */ (tools.querySelector('.image-field-add'));
  const showImageButton = () => {
    imageButton.hidden = (findList()?.tasks.find(item => item.id === id)?.images?.length ?? 0) >= MAX_IMAGES_PER_ITEM;
  };
  showImageButton();
  const reminderButton = tools.querySelector('.task-inline-reminder');
  const reminderClear = tools.querySelector('.task-inline-reminder-clear');
  const savedReminder = () => findList()?.tasks.find(item => item.id === id)?.reminder ?? null;
  renderReminderButton(reminderButton, existing.reminder, reminderClear);
  let pickingImages = false;
  // Once Noticas refuses the note, leaving it asks whether to discard it.
  let refused = false, discarded = false;

  function finish({ escape = false, flush = false } = {}) {
    if (activeInlineEdit !== finish) return;
    // The file picker, image viewer and reminder picker take focus from the fields; the edit stays open until they close.
    const keepingOpen = pickingImages || imageViewerOpen() || reminderPickerOpen();
    if (!flush && keepingOpen) return;
    const title = titleInput.value.trim(), details = detailsInput.value.trim();
    // A note with images is kept without words. One deleted meanwhile, as on another device, is added again.
    const latest = findList()?.tasks.find(item => item.id === id);
    const empty = !title && !details && !latest?.images?.length;
    const changed = !discarded && !empty && (!latest || title !== latest.title || (details !== latest.details && details !== showBullets(latest.details)));
    if (flush && keepingOpen) {
      if (changed && !refused) {
        if (!latest) {
          if (!dispatch({ type: 'task.add', kind: 'note', categoryId, listId, id, title, details }, { render: false, message: t.noteAdded })) refused = true;
        } else if (!dispatch({ type: 'task.edit', categoryId, listId, taskId: id, title, details }, { render: false, message: t.noteSaved })) {
          refused = true;
        }
      }
      return false;
    }
    if (draftDiscardOpen()) return false;
    if (changed && refused) {
      askToDiscardDraft(events, {
        title: latest ? t.discardTitle : t.discardNoteTitle,
        // Put back what the note held, or nothing for one deleted meanwhile, and close it as if nothing was typed.
        discard: () => {
          discarded = true;
          titleInput.value = latest?.title ?? '';
          detailsInput.value = latest ? showBullets(latest.details) : '';
          finish({ escape });
        },
        keep: () => detailsInput.focus({ preventScroll: true }),
      });
      return false;
    }
    if (changed && !latest) {
      if (!dispatch({ type: 'task.add', kind: 'note', categoryId, listId, id, title, details }, { render: false, message: t.noteAdded })) { refused = true; return false; }
    } else if (changed) {
      if (!dispatch({ type: 'task.edit', categoryId, listId, taskId: id, title, details },
        { render: false, message: t.noteSaved })) { refused = true; return false; }
    }
    activeInlineEdit = null;
    editedNoteField = () => null;
    events.abort();
    if (categoryId !== state.selectedId) {
      tools.remove();
      return;
    }
    // Measured with the tools still under the fields, so the space they leave closes up instead of going at once.
    const fieldText = empty ? null : captureNoteField(card, detailsField, detailsInput);
    tools.remove();
    renderApp(null, { listIds: [listId] });
    const restored = app.querySelector(`[data-task="${CSS.escape(id)}"]`);
    glideNoteIntoCard(restored, fieldText);
    if (latest && empty) deleteTask(restored);
    if (escape) focusQuietly(restored ?? app.querySelector(addTaskSelector(listId)));
    sync?.wake();
  }
  activeInlineEdit = finish;
  const events = watchInlineEdit([titleInput, detailsInput], finish, () => {
    if (document.activeElement !== titleInput) return false;
    focusSubtaskInput(detailsInput, { preventScroll: true });
    return true;
  });
  const input = existing.title && (atTitle || !existing.details) ? titleInput : detailsInput;
  let lastField = input;
  editedNoteField = target => target === card ? lastField : null;
  for (const field of [titleInput, detailsInput]) field.addEventListener('focus', () => { lastField = field; }, { signal: events.signal });
  // A press on the card around the fields keeps the edit open.
  events.addControl(card);
  card.addEventListener('click', event => {
    const removeButton = event.target.closest('[data-remove-image]');
    if (!removeButton) return;
    event.stopPropagation();
    const focused = lastField;
    removeEditedCardImage(categoryId, listId, id, removeButton.dataset.removeImage);
    if (activeInlineEdit === finish) {
      showImageButton();
      focused.focus({ preventScroll: true });
    }
  }, { signal: events.signal });
  imageButton.addEventListener('click', async () => {
    const focused = lastField;
    pickingImages = true;
    const files = await pickImages();
    pickingImages = false;
    if (activeInlineEdit !== finish) return;
    await addImagesTo(categoryId, listId, id, files);
    if (activeInlineEdit !== finish) return;
    showImageButton();
    focused.focus({ preventScroll: true });
  }, { signal: events.signal });
  const checkboxTool = tools.querySelector('.checkbox-tool');
  checkboxTool.hidden = !canTurnItems(findList());
  attachCheckboxTool(checkboxTool, () => {
    finish({ submit: true });
    if (activeInlineEdit !== finish) turnCardWhenShown(id);
  }, events.signal);
  // A reminder is saved at once, as an image is, and the edit stays open.
  const saveReminder = reminder => {
    if (!dispatch({ type: 'task.reminder', categoryId, listId, taskId: id, reminder }, reminderOptions(id, reminder, { render: false }))) return false;
    renderReminderButton(reminderButton, reminder, reminderClear);
    return true;
  };
  reminderButton.addEventListener('click', event => {
    // The board's own reminder action would end the edit first.
    event.stopPropagation();
    showReminderPicker({
      trigger: reminderButton, title: titleInput.value.trim() || itemName(existing), reminder: savedReminder(), hint: reminderHint(),
      save(next) {
        if (!saveReminder(next)) return false;
        reminderSaved(next);
        return true;
      },
    });
  }, { signal: events.signal });
  reminderClear.addEventListener('click', event => {
    event.stopPropagation();
    if (saveReminder(null)) reminderButton.focus({ preventScroll: true });
  }, { signal: events.signal });
  for (const control of [reminderButton, reminderClear]) {
    control.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      finish({ escape: true });
    }, { signal: events.signal });
    // Tabbing away from the reminder finishes the edit like leaving its fields.
    control.addEventListener('blur', () => setTimeout(() => {
      if (!card.contains(document.activeElement)) finish();
    }, 0), { signal: events.signal });
  }
  attachBullets(detailsInput, events.signal);
  for (const field of [titleInput, detailsInput]) {
    resizeTaskInput(field);
    field.addEventListener('input', () => resizeTaskInput(field), { signal: events.signal });
  }
  revealTask(card);
  glideNoteIntoField(card, titleField, detailsField, detailsInput, cardText);
  // A note picks up where its text ends. One with only a title opens at its title, as does one whose title was clicked.
  input.focus({ preventScroll: true });
  input.setSelectionRange(input.value.length, input.value.length);
  return true;
}

// A note opens in its own editor, from its card. It is saved as the editor closes.
function openNoteScreen({ card, listId: newListId, swap = false }) {
  if (activeNote || taskScreen.open) return false;
  activeInlineEdit?.();
  if (activeInlineEdit) return false;
  closeMenu(false);
  // Where the note is: a saved note's page can move it to another list, or another category.
  let categoryId = state.selectedId;
  let listId = card?.dataset.listId ?? newListId;
  const list = current()?.lists.find(item => item.id === listId);
  const existing = card ? list?.tasks.find(item => item.id === card.dataset.task) : null;
  if (!list || (card && !existing)) return false;
  const id = existing?.id ?? uid();
  const homeListId = listId;
  // The notice for a note that went to another category.
  let movedNotice = '';
  activeNoteId = existing?.id ?? null;
  activeNote = showNoteScreen({
    listId,
    // Every list, in the workspace's order.
    listGroups: () => destinationListGroups(categoryId, listId)
      .map(({ id: groupId, name, lists }) => ({ id: groupId, name, lists })),
    move(destination) {
      const from = state.categories.find(cat => cat.id === categoryId);
      const source = from?.lists.find(item => item.id === listId);
      const item = source?.tasks.find(task => task.id === id);
      const target = state.categories.find(cat => cat.lists.some(other => other.id === destination.id));
      if (!item || !target) return false;
      const elsewhere = target.id !== categoryId;
      const message = elsewhere ? p.noteMovedToCategory(destination.name, target.name) : p.noteMoved(destination.name);
      if (!dispatch({
        type: 'task.move', categoryId, listId, taskId: id, toListId: destination.id, index: 0, ...(elsewhere ? { toCategoryId: target.id } : {}),
      }, { render: false, message })) return false;
      movedNotice = elsewhere ? message : '';
      categoryId = target.id;
      listId = destination.id;
      return true;
    },
    dialog: noteScreen, categoryName: current()?.name, listName: list.name, note: existing ?? { title: '', details: '' }, isNew: !existing,
    // On a phone a saved note opens for reading; the keyboard comes up when its text is tapped.
    focusText: !existing || !(isAndroid || narrow.matches),
    library: images,
    place: () => positionFullScreenDialog(noteScreen),
    card: () => (categoryId === state.selectedId ? app.querySelector(`[data-task="${CSS.escape(id)}"]`) : null),
    save: (fields, { create }) => dispatch(create ? { type: 'task.add', kind: 'note', categoryId, listId, id, ...fields }
      : { type: 'task.edit', categoryId, listId, taskId: id, ...fields }, { render: false, message: create ? t.noteAdded : t.noteSaved }),
    saveImages: next => dispatch({ type: 'task.images', categoryId, listId, taskId: id, images: next }, { render: false, message: t.noteSaved }),
    saveReminder: reminder => dispatch({ type: 'task.reminder', categoryId, listId, taskId: id, reminder },
      reminderOptions(id, reminder, { render: false, host: noteScreen })),
    pickReminder: ({ save, ...options }) => showReminderPicker({
      ...options, hint: reminderHint(),
      save(next) {
        if (!save(next)) return false;
        reminderSaved(next);
        return true;
      },
    }),
    canTurn: () => canTurnOnScreen(id),
    turn: () => turnOpenItem(id),
    swap,
    // A new note sounds as its page starts closing, not once the page has gone back into its card.
    closing({ saved, remove }) {
      if (!saved || remove || existing) return;
      pulse('confirm');
      playSound('add');
    },
    onClose({ saved, edited, remove, swap: swapping }) {
      activeNote = null;
      activeNoteId = null;
      const moved = listId !== homeListId;
      if (moved) renderApp();
      else if (edited && categoryId === state.selectedId) renderApp(null, { listIds: [listId] });
      const restored = categoryId === state.selectedId ? app.querySelector(`[data-task="${CSS.escape(id)}"]`) : null;
      if (moved && restored) revealTask(restored);
      if (movedNotice) toasts.show({ message: movedNotice, timed: true, wrap: true });
      if (remove) afterCardPage(() => deleteTask(restored));
      else if (restored && !existing) {
        revealTask(restored);
        markAddedTasks([id], { saved: true });
      } else if (!saved && !existing) announce(t.noteDiscarded);
      // A task's page taking this one's place takes the focus too.
      const focus = remove || swapping ? null : restored?.querySelector('[data-action="note.open"]') ?? app.querySelector(addTaskSelector(listId));
      focus?.focus({ preventScroll: true });
      releaseOverlayHistory();
      sync?.wake();
    },
  });
  trackOverlayHistory();
  return true;
}

// Turns a task into a note, or a note into a task, where it is. A task's subtasks don't stay with a note, so
// turning one that has some asks first. Undo puts the item, and any subtasks, back as they were; toggling the
// checkbox button directly (`quiet`) skips the Undo banner unless subtasks were detached. `before` runs once
// the turn is settled, and can stop it; `after` hears the kind the item has become, and the banner with its Undo, if any.
function turnItemKind(card, returnTo, { confirmed = false, before, after, quiet = false } = {}) {
  const listId = card.dataset.listId;
  const itemId = card.dataset.task;
  const find = () => {
    const list = current()?.lists.find(each => each.id === listId);
    return { list, item: list?.tasks.find(each => each.id === itemId) };
  };
  let { list, item } = find();
  if (!item) return;
  const kind = isNote(item) ? 'task' : 'note';
  const subtasks = kind === 'note' ? taskChildren(list.tasks, item.id).length : 0;
  if (kind === 'note' && !confirmed && subtasks) {
    const actions = `${button('dialog.close', t.cancel, null, 'secondary-button')}
      <button type="button" class="primary-button" id="confirm-turn">${t.removeCheckbox}</button>`;
    openDialog(compactDialogHTML(`${t.removeCheckbox}?`, `<p class="dialog-description">${e(p.removeCheckboxBody(subtasks))}</p>`, actions), returnTo);
    dialog.querySelector('[data-action="dialog.close"]').focus();
    dialog.querySelector('#confirm-turn').onclick = () => {
      closeDialog(true);
      turnItemKind(card, returnTo, { confirmed: true, before, after, quiet });
    };
    return;
  }
  if (before && !before()) return;
  ({ list, item } = find());
  if (!item) return;
  const name = itemName(item);
  const message = kind === 'note' ? p.checkboxRemoved(name) : p.checkboxAdded(name);
  const banner = quiet && !subtasks
    ? null
    : { message, undoAction: 'note.undo-convert', undoMessage: 'Put back.', wrap: true, restore: { categoryId: state.selectedId, listId, ...savedItems(list, item) } };
  if (!dispatch({ type: 'task.kind', listId, taskId: item.id, kind }, { render: false, message: '' })) return;
  // The card changes into its new form where it is, with an Undo when turned from the menu or when subtasks were detached.
  pendingConversion = { taskIds: [item.id], listIds: [listId], banner };
  finishConversion();
  if (!banner) announce(message);
  after?.(kind, banner);
}

// Shows or hides checkboxes on several selected items at once, with one Undo.
function turnItemsKind(itemIds, kind, returnTo, { confirmed = false } = {}) {
  const targets = itemIds.map(id => {
    const found = locateTask(id);
    return found && found.category.id === state.selectedId && canTurnItems(found.list) ? found : null;
  }).filter(Boolean);
  const changing = targets.filter(({ task }) => kind === 'note' ? !isNote(task) : isNote(task));
  if (!changing.length) return;
  const turningIds = new Set(changing.map(({ task }) => task.id));
  const detached = kind === 'note'
    ? changing.flatMap(({ list, task }) =>
      taskChildren(list.tasks, task.id).filter(child => !turningIds.has(child.id)).map(child => ({ list, task: child })))
    : [];
  if (kind === 'note' && !confirmed && detached.length) {
    const actions = `${button('dialog.close', t.cancel, null, 'secondary-button')}
      <button type="button" class="primary-button" id="confirm-turn">${t.removeCheckboxes}</button>`;
    openDialog(compactDialogHTML(`${t.removeCheckboxes}?`, `<p class="dialog-description">${e(p.removeCheckboxesBody(detached.length))}</p>`, actions), returnTo);
    dialog.querySelector('[data-action="dialog.close"]').focus();
    dialog.querySelector('#confirm-turn').onclick = () => {
      closeDialog(true);
      turnItemsKind(itemIds, kind, returnTo, { confirmed: true });
    };
    return;
  }
  // Save every changed item and any detached subtask before mutating so Undo restores them exactly as they were.
  const restoresByList = new Map();
  for (const { list, task } of [...changing, ...detached]) {
    let entry = restoresByList.get(list.id);
    if (!entry) { entry = { list, items: new Map() }; restoresByList.set(list.id, entry); }
    entry.items.set(task.id, task);
  }
  const restores = [];
  for (const { list, items } of restoresByList.values()) {
    const sorted = [...items.values()].sort((a, b) => list.tasks.indexOf(a) - list.tasks.indexOf(b));
    for (const item of sorted) {
      restores.push({ categoryId: state.selectedId, listId: list.id, index: list.tasks.indexOf(item), items: [structuredClone(item)] });
    }
  }
  const changedIds = [];
  const listIds = new Set();
  for (const { list, task } of changing) {
    if (dispatch({ type: 'task.kind', listId: list.id, taskId: task.id, kind }, { render: false, message: '' })) {
      changedIds.push(task.id);
      listIds.add(list.id);
    }
  }
  if (!changedIds.length) return;
  const message = kind === 'note' ? p.checkboxesRemoved(changedIds.length) : p.checkboxesAdded(changedIds.length);
  const banner = { message, undoAction: 'note.undo-convert', undoMessage: 'Put back.', wrap: true, restores };
  pendingConversion = { taskIds: changedIds, listIds: [...listIds], banner };
  finishConversion();
}

// Whether a list's items can gain or lose their checkbox, and whether the one on its own page can: it turns on the
// board, so it has to be there.
const canTurnItems = list => Boolean(list) && !list.unavailable && !(isSharedList(list) && shared?.role(list.sharedId) === 'viewer');
function canTurnOnScreen(id) {
  const place = locateTask(id);
  return place?.category.id === state.selectedId && canTurnItems(place.list);
}
// The page an item is open on, if any: a saved task's, or a note's.
function openPageOf(id) {
  if (activeTaskScreen && !activeTaskScreen.isDraft && activeTaskScreen.taskId === id) return taskScreen;
  return activeNote && activeNoteId === id ? noteScreen : null;
}
// The parts of an item's page that both kinds of page show, which slide from one page's places to the other's.
const turnedPageParts = ['textarea[name="title"]', 'textarea[name="details"]', '.task-sheet-tools'];
function turnedPagePlaces(page) {
  const focused = page.contains(document.activeElement) && document.activeElement instanceof HTMLTextAreaElement
    ? document.activeElement.name : '';
  return { focused, rects: turnedPageParts.map(selector => page.querySelector(selector)?.getBoundingClientRect() ?? null) };
}
// Closes an item's page at once, saving what was typed, for the other kind's page to take its place.
function closePageForTurn(page) {
  return page === taskScreen ? Boolean(activeTaskScreen?.close('kind', { swap: true })) : Boolean(activeNote?.close({ swap: true }));
}
// Opens the page of the kind an item has become where its other page was, its title, text and tools sliding over
// from where they were there, and the focus staying in the field it was in.
function openTurnedPage(id, kind, { focused, rects }) {
  const card = app.querySelector(`#board [data-task="${CSS.escape(id)}"]`);
  if (!card) return null;
  const page = kind === 'note' ? noteScreen : taskScreen;
  if (!(kind === 'note' ? openNoteScreen({ card, swap: true }) : openTaskScreen(card, { swap: true }))) return null;
  const field = focused && page.querySelector(`textarea[name="${focused}"]`);
  /** @type {HTMLElement | null} */ (field || page.querySelector('.checkbox-tool'))?.focus({ preventScroll: true });
  if (prefersReducedMotion()) return page;
  turnedPageParts.forEach((selector, index) => {
    const part = page.querySelector(selector);
    const from = rects[index];
    if (!part || !from) return;
    const to = part.getBoundingClientRect();
    const dx = from.left - to.left;
    const dy = from.top - to.top;
    if (dx || dy) part.animate([{ translate: `${dx}px ${dy}px` }, { translate: '0 0' }], { duration: 200, easing: ease });
  });
  page.querySelector('.task-screen-title .task-check')?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 150, easing: 'ease' });
  return page;
}
// Gives the item on an open page a checkbox, or takes it away, and puts the other kind's page in place of this one.
function turnOpenItem(id) {
  const page = openPageOf(id);
  const card = app.querySelector(`#board [data-task="${CSS.escape(id)}"]`);
  if (!page || !card) return;
  let places = null;
  turnItemKind(card, page.querySelector('.checkbox-tool') ?? card, {
    quiet: true,
    before() {
      places = turnedPagePlaces(page);
      return closePageForTurn(page);
    },
    after(kind, banner) {
      const opened = openTurnedPage(id, kind, places);
      if (!opened || !banner) return;
      banner.host = opened;
      toasts.render();
    },
  });
}

// Turns an item whose page just closed, once its card is back on the board.
function turnCardWhenShown(taskId) {
  const card = app.querySelector(`[data-task="${CSS.escape(taskId)}"]`);
  if (card) turnItemKind(card, card.querySelector(taskOpenSelector()) ?? card, { quiet: true });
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
    const card = taskCard(taskId);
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
    taskSearch.close();
    if (activeNote) activeNote.close();
    else if (dialog.open) {
      if (!dialog.classList.contains('account-panel-dialog') || !goBackInDialog()) closeDialog();
    } else if (categoryManager.open) {
      if (categoryManagerFromSettings()) returnToSettingsFromCategoryManager();
      else closeCategoryManager({ animate: false });
    }
  }
  restoreTaskScreen();
  if (hasBoardOverlay()) trackOverlayHistory();
}

// Images are added to and removed from a saved note or task without redrawing its list, so an edit open on the
// card carries on.
// `waiting` pictures still being prepared show as placeholders after the images.
// A note being edited on the board can have its images removed there.
function refreshCardImages(taskId, item, waiting = 0) {
  const card = app.querySelector(`[data-task="${CSS.escape(taskId)}"]`);
  const text = card?.querySelector('.task-text');
  if (!text) return;
  text.querySelector(':scope > .task-images')?.remove();
  const strip = imagesHTML(item?.images, waiting, card.classList.contains('note-editing'));
  const chip = text.querySelector(':scope > :is(.reminder-chip-row,.task-edit-tools)');
  if (chip) chip.insertAdjacentHTML('beforebegin', strip);
  else text.insertAdjacentHTML('beforeend', strip);
  if (card.classList.contains('task-editing')) {
    const addButton = card.querySelector('.task-edit-tools > .image-field-add');
    if (addButton) addButton.hidden = (item?.images?.length ?? 0) + waiting >= MAX_IMAGES_PER_ITEM;
  }
}

// Takes an image off a saved note or task on the board, with Undo; the file is kept a day after nothing uses it.
function removeCardImage(categoryId, listId, taskId, imageId) {
  const locate = () => state.categories.find(cat => cat.id === categoryId)?.lists.find(list => list.id === listId)?.tasks.find(item => item.id === taskId);
  const images = locate()?.images ?? [];
  const index = images.findIndex(image => image.id === imageId);
  if (index < 0) return false;
  const banner = { message: t.imageRemoved, undoAction: 'image.undo-remove', imageRestore: { categoryId, listId, taskId, image: images[index], index } };
  if (!dispatch({ type: 'task.images', categoryId, listId, taskId, images: images.filter(image => image.id !== imageId) },
    { render: false, message: t.imageRemoved, banner })) return false;
  refreshCardImages(taskId, locate());
  playSound('delete');
  sync?.wake();
  return true;
}

// Puts an edited copy of a saved note's or task's image in its place on the board. The old file goes a day after
// nothing uses it.
function replaceCardImage(categoryId, listId, taskId, imageId, edited) {
  const locate = () => state.categories.find(cat => cat.id === categoryId)?.lists.find(list => list.id === listId)?.tasks.find(item => item.id === taskId);
  const images = locate()?.images ?? [];
  if (!images.some(image => image.id === imageId)) return false;
  if (!dispatch({ type: 'task.images', categoryId, listId, taskId, images: images.map(image => image.id === imageId ? edited : image) },
    { render: false, message: t.imageEdited })) return false;
  refreshCardImages(taskId, locate());
  sync?.wake();
  return true;
}

function restoreCardImage(banner) {
  const restore = banner?.imageRestore;
  if (!restore) return;
  const { categoryId, listId, taskId, image, index } = restore;
  const item = state.categories.find(cat => cat.id === categoryId)?.lists.find(list => list.id === listId)?.tasks.find(entry => entry.id === taskId);
  const images = item?.images ?? [];
  if (!item || images.some(kept => kept.id === image.id)) {
    toasts.dismiss(banner);
    return;
  }
  if (images.length >= MAX_IMAGES_PER_ITEM) {
    showActionError(t.imageLimit);
    return;
  }
  const next = [...images];
  next.splice(Math.min(index, next.length), 0, image);
  if (!dispatch({ type: 'task.images', categoryId, listId, taskId, images: next },
    { render: false, message: t.imageRestored, dismissBanner: banner })) return;
  refreshCardImages(taskId, findTask(listId, taskId));
  playSound('undo');
  sync?.wake();
}

const itemImageQueues = new Map();
function queueItemImages(listId, taskId, run) {
  const key = `${listId}\0${taskId}`;
  const previous = itemImageQueues.get(key) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(run);
  const queued = next.finally(() => {
    if (itemImageQueues.get(key) === queued) itemImageQueues.delete(key);
  });
  itemImageQueues.set(key, queued);
  return queued;
}

function addImagesTo(categoryId, listId, taskId, files) {
  if (!files.length) return Promise.resolve();
  return queueItemImages(listId, taskId, () => appendImagesTo(categoryId, listId, taskId, files));
}

function saveAddedTaskImages(categoryId, listId, taskId, item, result) {
  const next = [...item.images ?? [], ...result.images.slice(-result.added)].slice(0, MAX_IMAGES_PER_ITEM);
  if (!dispatch({ type: 'task.images', categoryId, listId, taskId, images: next }, { render: false, message: p.imagesAdded(result.added) })) return;
  refreshCardImages(taskId, findTask(listId, taskId));
  playSound('image');
  sync?.wake();
}

async function appendImagesTo(categoryId, listId, taskId, files) {
  const locate = () => state.categories.find(cat => cat.id === categoryId)?.lists.find(list => list.id === listId)?.tasks.find(item => item.id === taskId);
  const before = locate()?.images ?? [];
  refreshCardImages(taskId, locate(), imagesToPrepare(files, before));
  const result = await addImageFiles(images, files, before,
    (list, waiting) => refreshCardImages(taskId, { images: list }, waiting));
  // The note or task may have changed while the pictures were being shrunk.
  const item = locate();
  refreshCardImages(taskId, item);
  if (item && result.added) saveAddedTaskImages(categoryId, listId, taskId, item, result);
  if (result.error) showActionError(result.error);
}

function removeEditedCardImage(categoryId, listId, taskId, imageId, { fromViewer = false } = {}) {
  const locate = () => state.categories.find(cat => cat.id === categoryId)?.lists.find(list => list.id === listId)?.tasks.find(item => item.id === taskId);
  const latest = locate();
  if (!latest) return false;
  const next = (latest.images ?? []).filter(kept => kept.id !== imageId);
  const liveCard = app.querySelector(`[data-task="${CSS.escape(taskId)}"]`);
  // A note being edited may hold unsaved words, which keep it when its last picture goes.
  if (!next.length && !latest.title && !latest.details && liveCard?.classList.contains('note-editing')) {
    const title = liveCard.querySelector('[name="title"]')?.value.trim() ?? '';
    const details = liveCard.querySelector('[name="details"]')?.value.trim() ?? '';
    if ((title || details) && !dispatch({ type: 'task.edit', categoryId, listId, taskId, title, details }, { render: false })) return false;
  }
  const currentItem = locate();
  if (!currentItem) return false;
  // A note that was only this image goes with it, and Undo brings both back.
  if (!next.length && !currentItem.title && !currentItem.details) {
    if (fromViewer) closeImageViewer();
    if (liveCard?.classList.contains('task-editing')) activeInlineEdit?.();
    deleteTask(app.querySelector(`[data-task="${CSS.escape(taskId)}"]`));
    return false;
  }
  return removeCardImage(categoryId, listId, taskId, imageId);
}

// Opens a card's note or task: in place on wider screens, on its own page on phones.
function openCard(card) {
  // A click that also ended the edit of another card may have redrawn the list under it.
  if (card && !card.isConnected) card = app.querySelector(`[data-task="${CSS.escape(card.dataset.task)}"]`);
  if (card?.classList.contains('note')) openNote({ card });
  else if (narrow.matches) openTaskScreen(card);
  else {
    const title = card?.querySelector('[data-field="title"]');
    if (title) editTaskField(title);
  }
}

function openCardImage(card, imageId, event) {
  if (card && card.isConnected === false) card = app.querySelector(`[data-task="${CSS.escape(card.dataset.task)}"]`);
  if (!card) return;
  const categoryId = state.selectedId;
  const { listId, task: taskId } = card.dataset;
  const locate = () => state.categories.find(cat => cat.id === categoryId)?.lists.find(list => list.id === listId)?.tasks.find(item => item.id === taskId);
  const item = locate();
  if (!item?.images) return;
  const fromKeyboard = event?.detail === 0;
  showImageViewer({
    library: images, images: item.images, index: Math.max(0, item.images.findIndex(image => image.id === imageId)),
    returnTo() {
      const currentCard = app.querySelector(`[data-task="${CSS.escape(taskId)}"]`) ?? card;
      const field = editedTaskField(currentCard) ?? editedNoteField(currentCard);
      if (!field) return currentCard;
      if (!fromKeyboard) return field;
      return currentCard.querySelector(`.task-image[data-image-id="${CSS.escape(imageId)}"]`)
        ?? currentCard.querySelector('.task-image[data-image-id]') ?? field;
    },
    remove(image) {
      return removeEditedCardImage(categoryId, listId, taskId, image.id, { fromViewer: true });
    },
    replace(image, edited) {
      return replaceCardImage(categoryId, listId, taskId, image.id, edited);
    },
  });
}

// A picture pasted while a card has focus, or one of its fields is being edited, is added to that note or task.
// The task and note editors take their own pastes.
document.addEventListener('paste', event => {
  const files = imageFiles(event.clipboardData);
  const card = files.length && event.target instanceof Element ? event.target.closest('#app :is([data-task],.task-draft>.task)') : null;
  if (!card) return;
  const draft = card.closest('.task-draft');
  event.preventDefault();
  // A new item keeps its pictures until it's saved.
  if (draft) taskDraftImages?.(files);
  else void addImagesTo(state.selectedId, card.dataset.listId, card.dataset.task, files);
});

// Pictures dragged in from a file manager are added to the note or task they are dropped on. Dropped between
// cards, or elsewhere on a list, they make a new note or task there: the cards part to show where it will go, as
// they do when one is moved. A task needs a title, so it is named after the first file. The task and note editors
// take their own drops. A drop anywhere else does nothing, instead of the browser opening the file.
/** @typedef {{ card: HTMLElement } | { list: HTMLElement, gap: boolean, before: HTMLElement | null }} ImageDropPlace */
/** @type {HTMLElement | null} */
let imageDropGap = null;
/** @type {ImageDropPlace | null} */
let imageDropGapPlace = null;

// The gap opens and closes at the pace cards make room for one being moved, so the list is never seen to jump.
const IMAGE_DROP_GAP_MOTION = { duration: 160, easing: ease };
function imageDropGapShape(gap) {
  const style = getComputedStyle(gap);
  const between = parseFloat(getComputedStyle(/** @type {Element} */ (gap.parentElement)).rowGap) || 0;
  return {
    closed: { height: '0px', marginTop: '0px', marginBottom: `${-between}px`, opacity: 0 },
    open: { height: style.height, marginTop: style.marginTop, marginBottom: style.marginBottom, opacity: 1 },
  };
}

function clearImageDropGap() {
  const gap = imageDropGap;
  imageDropGap = null;
  imageDropGapPlace = null;
  if (!gap?.isConnected || reduce.matches) return gap?.remove();
  const { closed, open } = imageDropGapShape(gap);
  gap.getAnimations().forEach(animation => animation.cancel());
  gap.classList.add('closing');
  gap.animate([open, closed], { ...IMAGE_DROP_GAP_MOTION, fill: 'forwards' });
  // A timer, not the animation's end: animations stand still in a window that isn't showing.
  setTimeout(() => gap.remove(), IMAGE_DROP_GAP_MOTION.duration);
}

/** @returns {ImageDropPlace | null} */
function imageDropPlace(event) {
  const target = event.target instanceof Element ? event.target : null;
  if (!target?.closest('#app')) return null;
  // Over the gap, the drop stays where the gap is.
  if (imageDropGap?.isConnected && imageDropGap.contains(target)) return imageDropGapPlace;
  const card = /** @type {HTMLElement | null} */ (target.closest('[data-task]'));
  if (card?.closest('.task-draft')) return null;
  // Below a short list is still that list's column.
  const list = /** @type {HTMLElement | null} */ (target.closest('.list[data-list]') ?? [...app.querySelectorAll('.list[data-list]')].find(column => {
    const { left, right, top, width } = column.getBoundingClientRect();
    return width > 0 && event.clientX >= left && event.clientX <= right && event.clientY >= top;
  }) ?? null);
  // A new note or task redraws its list, which would end an edit open on the board.
  const canAdd = list && !activeInlineEdit;
  // Only a list in its own order has a place to choose; a sorted one puts the new one where it belongs.
  const ordered = canAdd && (list.dataset.sortOrder || 'manual') === 'manual';
  const cards = /** @type {HTMLElement[]} */ ([...list?.querySelector('.task-list')?.children ?? []].filter(element => !element.classList.contains('image-drop-gap')));
  // A subtask stays with its task: nothing goes between them.
  const slot = index => {
    while (cards[index]?.dataset.parentTask) index += 1;
    return cards[index] ?? null;
  };
  if (card) {
    const index = cards.indexOf(card);
    if (ordered && index >= 0) {
      // The edges of a card are the spaces above and below it; its middle is the card itself.
      const { top, bottom, height } = card.getBoundingClientRect();
      const edge = Math.min(14, height / 4);
      if (event.clientY < top + edge && !card.dataset.parentTask) return { list, gap: true, before: card };
      if (event.clientY > bottom - edge && !cards[index + 1]?.dataset.parentTask) return { list, gap: true, before: slot(index + 1) };
    }
    // A subtask takes the pictures itself, so one can be moved from a task down to its subtasks.
    return { card };
  }
  if (!canAdd) return null;
  if (!ordered) return { list, gap: false, before: null };
  const below = cards.findIndex(element => event.clientY < element.getBoundingClientRect().top + element.offsetHeight / 2);
  return { list, gap: true, before: below < 0 ? null : slot(below) };
}

// `moving` is a picture dragged from another card, which moves rather than adds.
// A picture dropped between cards makes a card like its neighbours: a note under a note, or above one at the top of
// the list, and otherwise a task. Dropped on a list as a whole, it makes a note only where the list holds only notes.
function imageDropMakesNote(place) {
  const container = place.list.querySelector('.task-list');
  if (!container) return false;
  const card = element => element?.matches('[data-task]:not([hidden])');
  if (!place.gap) return !container.querySelector('.task:not(.note)') && Boolean(container.querySelector('.note'));
  let above = place.before ? place.before.previousElementSibling : container.lastElementChild;
  while (above && !card(above)) above = above.previousElementSibling;
  const near = above ?? (card(place.before) ? place.before : null);
  return Boolean(near?.classList.contains('note'));
}
function showImageDropPlace(place, moving = false) {
  if (!place || 'card' in place || !place.gap) clearImageDropGap();
  if (!place) return markImageDrop(null);
  if ('card' in place) {
    const note = place.card.classList.contains('note');
    return markImageDrop(place.card, moving ? (note ? t.moveToNote : t.moveToTask) : note ? t.dropOnNote : t.dropOnTask);
  }
  const notes = imageDropMakesNote(place);
  const label = notes ? t.dropNewNote : t.dropNewTask;
  if (!place.gap) {
    const add = place.list.querySelector('.task-add-button');
    return markImageDrop(add?.getClientRects().length ? add : place.list, label);
  }
  markImageDrop(null);
  const container = place.list.querySelector('.task-list');
  if (!container) return;
  const current = imageDropGap?.isConnected ? imageDropGapPlace : null;
  if (current && !('card' in current) && current.list === place.list && current.before === place.before) return;
  // The gap in the old place closes while this one opens.
  clearImageDropGap();
  const gap = imageDropGap = document.createElement('div');
  gap.setAttribute('aria-hidden', 'true');
  gap.className = `image-drop-gap${notes ? ' note' : ''}`;
  gap.textContent = label;
  container.insertBefore(gap, place.before);
  imageDropGapPlace = place;
  if (reduce.matches) return;
  const { closed, open } = imageDropGapShape(gap);
  gap.animate([closed, open], IMAGE_DROP_GAP_MOTION);
}

document.addEventListener('dragover', event => {
  if (!draggingFiles(event) || event.defaultPrevented) return;
  event.preventDefault();
  const place = imageDropPlace(event);
  /** @type {DataTransfer} */ (event.dataTransfer).dropEffect = place ? 'copy' : 'none';
  showImageDropPlace(place);
});
document.addEventListener('dragleave', event => {
  // Leaving the window, not moving between elements inside it.
  if (!event.relatedTarget) showImageDropPlace(null);
});
document.addEventListener('dragend', () => showImageDropPlace(null));
document.addEventListener('drop', event => {
  if (!draggingFiles(event) || event.defaultPrevented) return;
  event.preventDefault();
  const place = imageDropPlace(event);
  const files = place ? imageFiles(event.dataTransfer) : [];
  markImageDrop(null);
  if (!place || !files.length) {
    clearImageDropGap();
    if (place) showActionError(t.imageUnreadable);
  } else if ('card' in place) {
    clearImageDropGap();
    void addImagesTo(state.selectedId, place.card.dataset.listId, place.card.dataset.task, files);
  } else {
    // The gap stays open while the pictures are read, and the new note or task takes its place.
    void addImageItem(place.list.dataset.list, imageDropMakesNote(place), files,
      place.gap ? (place.before ? { before: place.before.dataset.task } : { last: true }) : {}).finally(clearImageDropGap);
  }
});

// On desktop a picture on a card can be dragged onto another note or task, or between cards to make a new one, as
// a file from a file manager can. It shows the same outline or gap where it would land. Pressing a picture starts
// it, as a card's own drag ignores presses on its buttons; a still click still opens the card.
/** @type {{ tile: HTMLElement, card: HTMLElement, imageId: string, pointerId: number, startX: number, startY: number,
 *   active: boolean, ghost: HTMLElement | null, place: ImageDropPlace | null } | null} */
let pictureDrag = null;
app.addEventListener('pointerdown', event => {
  if (event.button !== 0 || !event.isPrimary || event.pointerType === 'touch' || isAndroid || narrow.matches) return;
  if (pictureDrag || activeInlineEdit || dragController?.isTracking()) return;
  const tile = /** @type {HTMLElement | null} */ (event.target instanceof Element ? event.target.closest('.task-image[data-image-id]') : null);
  const card = /** @type {HTMLElement | null} */ (tile?.closest('[data-task]') ?? null);
  if (!tile || !card || card.closest('.task-draft') || card.matches('.task-editing, .note-editing')) return;
  pictureDrag = {
    tile, card, imageId: /** @type {string} */ (tile.dataset.imageId), pointerId: event.pointerId,
    startX: event.clientX, startY: event.clientY, active: false, ghost: null, place: null,
  };
  document.addEventListener('pointermove', movePicture, { passive: false });
  document.addEventListener('pointerup', dropPicture);
  document.addEventListener('pointercancel', cancelPictureDrag);
  document.addEventListener('keydown', pictureDragKey, true);
  window.addEventListener('blur', cancelPictureDrag);
});

function movePicture(event) {
  const drag = pictureDrag;
  if (!drag || event.pointerId !== drag.pointerId) return;
  if (!drag.active) {
    if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) <= 6) return;
    drag.active = true;
    // A small copy of the picture follows the pointer; the picture itself dims where it was.
    const ghost = drag.ghost = document.createElement('div');
    ghost.className = 'picture-drag-ghost';
    ghost.setAttribute('aria-hidden', 'true');
    const src = drag.tile.querySelector('img')?.getAttribute('src');
    if (src) ghost.style.backgroundImage = `url("${src}")`;
    document.body.append(ghost);
    drag.tile.classList.add('is-dragged');
    document.body.classList.add('picture-dragging');
    closeMenu(false);
  }
  event.preventDefault();
  drag.ghost?.style.setProperty('translate', `${event.clientX}px ${event.clientY}px`);
  const target = document.elementFromPoint(event.clientX, event.clientY);
  let place = imageDropPlace({ target, clientX: event.clientX, clientY: event.clientY });
  // The picture's own card is where it already is, and a full one has no room.
  if (place && 'card' in place) {
    const item = findTask(place.card.dataset.listId, place.card.dataset.task);
    if (place.card === drag.card || !item || (item.images?.length ?? 0) >= MAX_IMAGES_PER_ITEM) place = null;
  }
  drag.place = place;
  showImageDropPlace(place, true);
}

function endPictureDrag() {
  const drag = pictureDrag;
  pictureDrag = null;
  document.removeEventListener('pointermove', movePicture);
  document.removeEventListener('pointerup', dropPicture);
  document.removeEventListener('pointercancel', cancelPictureDrag);
  document.removeEventListener('keydown', pictureDragKey, true);
  window.removeEventListener('blur', cancelPictureDrag);
  if (!drag?.active) return drag;
  drag.ghost?.remove();
  drag.tile.classList.remove('is-dragged');
  document.body.classList.remove('picture-dragging');
  markImageDrop(null);
  // The click that ends a drag doesn't open the picture.
  document.addEventListener('click', swallowClick, true);
  setTimeout(() => document.removeEventListener('click', swallowClick, true), 0);
  return drag;
}
function swallowClick(event) {
  event.preventDefault();
  event.stopImmediatePropagation();
  document.removeEventListener('click', swallowClick, true);
}

function cancelPictureDrag() {
  endPictureDrag();
  clearImageDropGap();
}

function pictureDragKey(event) {
  if (event.key !== 'Escape' || !pictureDrag?.active) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  cancelPictureDrag();
}

function dropPicture(event) {
  if (!pictureDrag || event.pointerId !== pictureDrag.pointerId) return;
  const drag = endPictureDrag();
  if (!drag?.active) return;
  const place = drag.place;
  if (!place) return clearImageDropGap();
  moveCardImage({ listId: /** @type {string} */ (drag.card.dataset.listId), taskId: /** @type {string} */ (drag.card.dataset.task) },
    drag.imageId, place);
  clearImageDropGap();
}

// Moves a picture's reference from one note or task to another, or to a new one; the file itself stays as it is.
// A note that was only this picture goes to the trash with it. The toast's Undo puts everything back.
function moveCardImage(from, imageId, place) {
  const categoryId = state.selectedId;
  const source = findTask(from.listId, from.taskId);
  const index = source?.images?.findIndex(image => image.id === imageId) ?? -1;
  if (!source || index < 0) return;
  const image = source.images[index];
  const rest = source.images.filter(item => item.id !== imageId);
  const emptied = !rest.length && !source.title && !source.details;
  /** @type {any} */
  let second;
  /** @type {{ listId: string, taskId: string, created: boolean }} */
  let to;
  if ('card' in place) {
    const { listId, task: taskId } = place.card.dataset;
    const target = findTask(listId, taskId);
    if (!target || target.id === source.id) return;
    if ((target.images?.length ?? 0) >= MAX_IMAGES_PER_ITEM) return showActionError(t.imageLimit);
    to = { listId, taskId, created: false };
    second = { type: 'task.images', categoryId, listId, taskId, images: [...target.images ?? [], image] };
  } else {
    const listId = place.list.dataset.list;
    const notes = imageDropMakesNote(place);
    to = { listId, taskId: uid(), created: true };
    second = {
      type: 'task.add', ...(notes ? { kind: 'note' } : {}), categoryId, listId, id: to.taskId, title: notes ? '' : t.imageViewer, details: '', images: [image],
      ...(place.gap ? (place.before ? { before: place.before.dataset.task } : { last: true }) : {}),
    };
  }
  const first = emptied ? { type: 'task.delete', categoryId, listId: from.listId, taskId: from.taskId }
    : { type: 'task.images', categoryId, listId: from.listId, taskId: from.taskId, images: rest };
  if (!dispatch(first, { render: false })) return;
  const banner = { message: t.imageMoved, undoAction: 'image.undo-move', pictureMove: { categoryId, image, from: { ...from, index, emptied }, to } };
  if (!dispatch(second, { message: t.imageMoved, banner })) {
    if (emptied) dispatch({ type: 'undo', deletedId: from.taskId });
    else dispatch({ type: 'task.images', categoryId, listId: from.listId, taskId: from.taskId, images: source.images });
    return;
  }
  playSound('drop');
  sync?.wake();
}

function undoPictureMove(banner) {
  const move = banner?.pictureMove;
  if (!move) return;
  let caughtUp = false;
  if (behindOtherTab() && takeOtherTabWorkspace()) caughtUp = true;
  if (takeSharedLists()) caughtUp = true;
  const { categoryId, image, from, to } = move;
  const locate = (listId, taskId) => state.categories.find(cat => cat.id === categoryId)?.lists.find(list => list.id === listId)?.tasks.find(item => item.id === taskId);
  const canRestoreSource = () => {
    if (from.emptied) {
      const entry = state.trash.find(item => item.entity.id === from.taskId);
      return Boolean(entry && state.categories.find(cat => cat.id === entry.categoryId)?.lists.some(list => list.id === entry.listId));
    }
    const sourceList = state.categories.find(cat => cat.id === categoryId)?.lists.find(list => list.id === from.listId);
    const source = sourceList?.tasks.find(item => item.id === from.taskId);
    const images = source?.images ?? [];
    if (!source || sourceList?.unavailable || sourceList?.shared?.viewer || images.some(kept => kept.id === image.id)) return false;
    if (images.length >= MAX_IMAGES_PER_ITEM) {
      showActionError(t.imageLimit);
      return false;
    }
    return true;
  };
  if (!canRestoreSource()) {
    toasts.dismiss(banner);
    if (caughtUp) renderApp();
    return;
  }

  // Off where it went: a note or task made for it goes again, and one it joined lets it go.
  const target = locate(to.listId, to.taskId);
  /** @type {{ deleted: boolean, prevImages: any[] } | null} */
  let removedFromTarget = null;
  if (target?.images?.some(kept => kept.id === image.id)) {
    const left = target.images.filter(kept => kept.id !== image.id);
    const action = to.created || (!left.length && !target.title && !target.details)
      ? { type: 'task.delete', categoryId, listId: to.listId, taskId: to.taskId }
      : { type: 'task.images', categoryId, listId: to.listId, taskId: to.taskId, images: left };
    const prevImages = target.images;
    if (!dispatch(action, { render: false })) return;
    removedFromTarget = { deleted: action.type === 'task.delete', prevImages };
  }
  const restoreTarget = () => {
    if (!removedFromTarget) return;
    if (removedFromTarget.deleted) dispatch({ type: 'undo', deletedId: to.taskId }, { render: false });
    else dispatch({ type: 'task.images', categoryId, listId: to.listId, taskId: to.taskId, images: removedFromTarget.prevImages }, { render: false });
  };
  // Back where it was.
  let restored = false;
  if (from.emptied) {
    if (state.trash.some(entry => entry.entity.id === from.taskId)) restored = dispatch({ type: 'undo', deletedId: from.taskId }, { render: false });
  } else {
    const source = locate(from.listId, from.taskId);
    const images = source?.images ?? [];
    if (source && !images.some(kept => kept.id === image.id) && images.length < MAX_IMAGES_PER_ITEM) {
      const next = [...images];
      next.splice(Math.min(from.index, next.length), 0, image);
      restored = dispatch({ type: 'task.images', categoryId, listId: from.listId, taskId: from.taskId, images: next }, { render: false });
    }
  }
  if (!restored) {
    restoreTarget();
    if (caughtUp) renderApp();
    return;
  }
  toasts.dismiss(banner);
  renderApp(null, { listIds: [...new Set([from.listId, to.listId])] });
  playSound('undo');
  sync?.wake();
}

async function addImageItem(listId, notes, files, position = {}) {
  const categoryId = state.selectedId;
  const result = await addImageFiles(images, files);
  if (result.error) showActionError(result.error);
  if (!result.added) return;
  const title = notes ? '' : files[0].name.replace(/\.[^.]*$/, '').trim().slice(0, TITLE_LIMIT) || t.imageViewer;
  if (dispatch({ type: 'task.add', ...(notes ? { kind: 'note' } : {}), categoryId, listId, id: uid(), title, details: '', images: result.images, ...position },
    { message: notes ? t.noteAdded : 'Task added.' })) {
    playSound('image');
    sync?.wake();
  }
}

function findTask(listId, taskId) {
  return current()?.lists.find(list => list.id === listId)?.tasks.find(item => item.id === taskId);
}

function reminderHint() {
  if (android) return '';
  if (notificationsUnsupported()) return 'This browser can’t show notifications, so reminders appear only on your tasks.';
  if (notificationsBlocked()) return 'This browser blocks notifications from Noticas. Allow them in its site settings to get reminders here.';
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
    toasts.show({ message, wrap: true, timed: true });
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
    trigger, title: itemName(task), reminder: task.reminder, hint: reminderHint(),
    save(reminder) {
      const removed = !reminder ? captureReminderRemoval(app.querySelector(`[data-task="${CSS.escape(taskId)}"]`)) : null;
      const focus = `[data-task="${taskId}"] ${reminder ? '.reminder-chip' : '[data-action="task.menu"]'}`;
      if (!dispatch({ type: 'task.reminder', listId, taskId, reminder }, reminderOptions(taskId, reminder, { focus }))) return false;
      if (reminder) markAddedReminder(taskId);
      else animateReminderRemoval(taskId, removed);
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
  const removed = captureReminderRemoval(card);
  if (!dispatch({ type: 'task.reminder', listId, taskId, reminder: null }, reminderOptions(taskId, null, { focus: '.toast-undo' }))) return;
  animateReminderRemoval(taskId, removed);
}

// Marks a note's due reminder done: one that repeats moves on to its next time, and another goes, with Undo.
function finishNoteReminder(card) {
  const { task: taskId, listId } = card.dataset;
  const reminder = findTask(listId, taskId)?.reminder;
  if (!reminder) return;
  const now = Date.now();
  const next = nextReminder(reminder, new Date(now));
  const removed = next ? null : captureReminderRemoval(card);
  const options = next ? { message: p.nextReminder(formatReminder(next)) } : reminderOptions(taskId, null, { focus: '.toast-undo' });
  if (!dispatch({ type: 'task.reminder-done', listId, taskId, now }, options)) return;
  if (next) {
    markAddedReminder(taskId);
    toasts.show({ message: options.message, timed: true });
  } else animateReminderRemoval(taskId, removed);
}

// A removed reminder is offered back with Undo, as one tap or click can take it off.
function reminderOptions(taskId, reminder, options = {}) {
  const previous = locateTask(taskId)?.task.reminder;
  if (reminder || !previous) return { ...options, message: reminder ? 'Reminder set.' : 'Reminder removed.' };
  const banner = { message: 'Reminder removed.', undoAction: 'task.undo-reminder', reminderRestore: { taskId, reminder: previous }, host: options.host };
  return { ...options, message: banner.message, banner };
}

// Undo puts the same reminder back on the task, wherever it is now, unless it has since been given another.
function restoreReminder(banner) {
  const restore = banner?.reminderRestore;
  if (!restore) return;
  const found = locateTask(restore.taskId);
  if (!found || found.task.reminder) {
    toasts.dismiss(banner);
    return;
  }
  activeInlineEdit?.();
  // With the task's page open, or still closing, the page shows it at once and the board once nothing is open.
  const render = !activeTaskScreen && !activeNote;
  if (!dispatch({ type: 'task.reminder', categoryId: found.category.id, listId: found.list.id, taskId: restore.taskId, reminder: restore.reminder },
    { render, message: 'Reminder put back.', dismissBanner: banner })) return;
  if (!render) {
    if (activeTaskScreen?.taskId === restore.taskId) activeTaskScreen.showReminder(restore.reminder);
    else if (activeNoteId === restore.taskId) activeNote?.showReminder(restore.reminder);
    boardBehind = true;
    scheduleCatchUp();
  } else {
    markAddedReminder(restore.taskId);
  }
  playSound('undo');
}

// Runs what follows a task's or note's page closing, such as deleting it, once the page has gone and the list has
// been in view for a moment, so the page closing and the row going are seen one after the other.
function afterCardPage(then) {
  void cardPageSettled().then(() => (reduce.matches ? then() : setTimeout(then, taskDeleteAfterPage)));
}
// Deletes the selected tasks and notes, each with its subtasks, fading them out together, with one Undo.
function deleteTasks(taskIds) {
  const items = taskIds.map(locateTask).filter(Boolean);
  if (!items.length) return;
  const notes = items.filter(({ task }) => isNote(task)).length;
  const message = p.itemsDeleted(items.length, notes, items.length - notes);
  const banner = { message, undoAction: 'undo', deletedIds: items.map(({ task }) => task.id) };
  const remove = () => {
    let removed = 0;
    for (const { list, task } of items) if (dispatch({ type: 'task.delete', listId: list.id, taskId: task.id }, { render: false })) removed++;
    clearSelection();
    renderApp();
    if (!removed) return;
    toasts.stage(banner);
    toasts.reveal(banner);
    announce(`${message} Undo is available.`);
    app.querySelector('.toast-undo')?.focus({ preventScroll: true });
  };
  pulse();
  playSound('delete');
  closeMenu(false);
  const cards = items.flatMap(({ list, task }) => [task, ...taskChildren(list.tasks, task.id)])
    .map(task => app.querySelector(`#board [data-task="${CSS.escape(task.id)}"]`))
    .filter(card => card?.getClientRects().length);
  if (reduce.matches || !cards.length) return remove();
  // Every row is swiped toward the end of the line as it fades, as one deleted task is.
  const fades = cards.map(card => {
    card.classList.add('task-deleting');
    card.inert = true;
    return card.animate({ opacity: [1, 0], translate: ['0 0', getComputedStyle(card).direction === 'rtl' ? '-28px 0' : '28px 0'] },
      { ...taskDeleteFade, fill: 'forwards' });
  });
  fades[0].finished.then(remove, remove);
}

function deleteTask(card) {
  if (!card) return;
  const { task: taskId, listId } = card.dataset;
  const list = current()?.lists.find(item => item.id === listId);
  const task = list?.tasks.find(item => item.id === taskId);
  if (!task) return;
  const banner = { message: p.deleted(itemName(task)), undoAction: 'undo', deletedId: taskId };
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
    const slides = [...settled.querySelectorAll('[data-task],.completed-section-container')].flatMap(element => element.getAnimations());
    Promise.allSettled(slides.map(animation => animation.finished))
      .then(() => settled.classList.remove('layout-settling'));
  }, taskDeleteGap), restore);
}

function undo(banner) {
  if (!banner) return;
  if (banner.deletedIds) {
    // Several deleted together come back last first, so each returns to its own place.
    let restored = 0;
    for (const deletedId of [...banner.deletedIds].reverse()) {
      if (state.trash.some(entry => entry.entity.id === deletedId)
        && dispatch({ type: 'undo', deletedId }, { render: false, dismissBanner: banner })) restored++;
    }
    if (!restored) return;
    renderApp();
    announce(p.itemsRestored(restored));
    pulse('confirm');
    playSound('undo');
    return;
  }
  const deleted = state.trash.find(entry => entry.entity.id === banner.deletedId);
  if (!deleted) return;
  if (!dispatch({ type: 'undo', deletedId: banner.deletedId }, { dismissBanner: banner })) return;
  pulse('confirm');
  playSound('undo');
  if (categoryManager.open) {
    if (deleted.kind === 'category') renderCategoryManager(deleted.entity.id, 'category.rename');
    else managerCloseButton()?.focus();
    return;
  }
  const restored = deleted.kind === 'task' && document.querySelector(`[data-task="${deleted.entity.id}"]`);
  const closed = deleted.kind === 'task'
    && (restored ? restored.closest('.completed-section:not([open])') : undrawnSectionOf(deleted.entity.id));
  const restoredListFocus = deleted.kind === 'list' && (compactCategories() ? listTab(deleted.entity.id)
    : document.querySelector(listMenuSelector(deleted.entity.id)));
  const focus = deleted.kind === 'task' ? (closed ? closed.querySelector('summary') : restored?.querySelector('[data-field="title"]')) : restoredListFocus;
  if (deleted.kind === 'category') focusCategory();
  else if (focus) focus.focus({ preventScroll: compactCategories() && deleted.kind === 'list' });
}
// A right-click opens the menu of what was clicked, as its three-dot button does: a category or list tab, a list's
// header, or a task or note. A list's Completed heading offers Delete completed tasks. Links, fields and selected text keep the browser's own menu, for copying.
function contextMenuTarget(target) {
  const tab = target.closest('.category-tab');
  if (tab) return { kind: 'category', id: tab.dataset.id, trigger: tab };
  if (target.closest('a, input, textarea, [contenteditable="true"], .popover-menu, dialog')) return null;
  const listTab = target.closest('.list-tab');
  if (listTab) {
    return { kind: 'list', id: listTab.dataset.id, trigger: listTab };
  }
  const completed = target.closest('.completed-toggle');
  const completedList = completed && current()?.lists.find(list => list.id === completed.closest('[data-list]')?.dataset.list);
  if (completed) return completedList && canDeleteCompleted(completedList) ? { kind: 'completed', id: completedList.id, trigger: completed } : null;
  const head = target.closest('.list-head');
  const headButton = head?.querySelector('[data-action="list.menu"]');
  if (headButton) return { kind: 'list', id: headButton.dataset.id, trigger: headButton };
  const card = target.closest('[data-task]');
  if (!card || card.matches('.task-editing, .note-editing, .task-deleting') || card.closest('.task-draft')) return null;
  const taskButton = card.querySelector('.task-title>[data-action="task.menu"]');
  return taskButton && { kind: 'task', id: null, trigger: taskButton };
}
// A Completed section opened some other way, such as by the browser's find in page, gets its cards too.
document.addEventListener('toggle', event => {
  if (!event.target.matches?.('.completed-section')) return;
  if (event.target.open) drawCompleted(event.target.closest('[data-list]'));
  syncCompletedToggle(event.target);
}, true);
document.addEventListener('contextmenu', event => {
  if (event.defaultPrevented || event.pointerType === 'touch' || dragController?.isDragging()) return;
  const selection = window.getSelection();
  if (selection && !selection.isCollapsed && selection.containsNode(event.target, true)) return;
  const found = contextMenuTarget(event.target);
  if (!found) return;
  event.preventDefault();
  activeInlineEdit?.();
  if (activeInlineEdit) return;
  // A second right-click on the same thing moves its menu rather than closing it.
  if (menu?.trigger === found.trigger) closeMenu(false, { animate: false });
  showMenu(found.kind, found.id, found.trigger, { x: event.clientX, y: event.clientY });
});
// Double-clicking the desktop sidebar's empty space collapses or expands it, as dragging its edge does; its controls
// keep their own double-clicks.
document.addEventListener('dblclick', event => {
  // Double-clicking the open category's name in the top bar renames it in place, like a list's name.
  if (event.target.closest('#category-heading') && state.selectedId && !dragController?.isDragging()) {
    window.getSelection()?.removeAllRanges();
    editCategoryTitle();
    return;
  }
  // Double-clicking a list's name on a board renames it, as Rename list in its menu does; a single click only drags it.
  const listTitle = event.target.closest('.board .list-title-drag');
  const listId = listTitle?.closest('[data-list]')?.dataset.list;
  if (listId && !dragController?.isDragging() && !listTitle.closest('[data-unavailable]')) {
    window.getSelection()?.removeAllRanges();
    editListTitle(listId);
    return;
  }
  const sidebar = event.target.closest('.sidebar');
  if (!sidebar || getComputedStyle(sidebar).getPropertyValue('--tooltip-side').trim() !== 'end') return;
  if (event.target.closest('button,a,input,textarea,[role="tab"],[role="menu"],.task-search,.sidebar-resize')) return;
  window.getSelection()?.removeAllRanges();
  toggleSidebar();
});
// The sidebar's width slides over --duration-medium; its sound slides with it, falling as it closes and rising as
// it opens. A double-click on its empty space and its edge, dragged or moved with the keys, collapse and open it.
function collapseSidebar(collapsing) {
  setSidebarCollapsed(collapsing);
  syncSidebar();
  playSound(collapsing ? 'sidebarCollapse' : 'sidebarExpand');
}
function toggleSidebar() {
  collapseSidebar(!sidebarCollapsed());
}
attachSidebarResize({ onCollapse: collapseSidebar });
// A pick among Settings' choices, such as the hour format, ticks; its switches have their own sounds, and a theme
// picked sounds from theme.js, with its reveal.
document.addEventListener('change', event => {
  const target = event.target;
  if (target.matches?.('.settings-page input[type="radio"]') && !target.closest('#theme-picker, .theme-cards')) {
    playSound('choose');
  }
});
// On wider screens, a click in a list that is partly off the board's edge slides the board until the whole list is in
// view, so what was clicked isn't left cut off. A list wider than the board lines up its start instead.
function revealClickedList(event) {
  if (narrow.matches || event.defaultPrevented) return;
  const list = event.target.closest?.('.board > .list');
  const board = list?.parentElement;
  if (!board || event.target.closest('[role="menu"]')) return;
  const style = getComputedStyle(board);
  const view = board.getBoundingClientRect(), rect = list.getBoundingClientRect();
  const left = view.left + (parseFloat(style.scrollPaddingLeft) || 0);
  const right = view.right - (parseFloat(style.scrollPaddingRight) || 0);
  const shift = rect.left < left || rect.width > right - left ? rect.left - left
    : rect.right > right ? rect.right - right : 0;
  if (Math.abs(shift) < 1) return;
  board.scrollBy({ left: shift, behavior: reduce.matches ? 'instant' : 'smooth' });
}
document.addEventListener('click', revealClickedList);
document.addEventListener('click', event => {
  const target = event.target.closest('[data-action]');
  // Opening or closing a list's completed tasks is felt as a light tick, and heard as two quiet ticks, rising as it
  // opens and falling as it closes. The keyboard's Enter and Space click it too.
  const completedToggle = event.target.closest('.completed-toggle');
  if (completedToggle && !completedToggle.parentElement.open) drawCompleted(completedToggle.closest('[data-list]'));
  if (completedToggle && !event.defaultPrevented) prepareCompletedToggle(completedToggle.closest('.completed-section'));
  if (completedToggle && !(event.ctrlKey || event.metaKey)) {
    pulse();
    playSound(completedToggle.closest('.completed-section')?.open ? 'completedClose' : 'completedOpen');
  }
  if (dialog.open) trackOverlayHistory();
  if (!event.target.closest('.task-search,#task-search-screen,[data-action="search"]')) taskSearch.close(false);
  if (menu && target !== menu.trigger && !menu.element.contains(event.target)) closeMenu(false);
  if (!target) {
    // A list's title only drags the list: renaming is in its menu, F2 and a double-click, so a stray click can't open
    // the name.
    if (event.target.closest('.list-title-drag')) return;
    if (!event.target.closest('a, button, input, label, textarea')) {
      const card = event.target.closest('[data-task]');
      // The space around a note being edited belongs to its text.
      if (card?.classList.contains('note-editing')) card.querySelector('[name="details"]')?.focus({ preventScroll: true });
      else openCard(card);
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
      if (!taskSearch.close()) taskSearch.show(target);
      break;
    case 'search.close': taskSearch.close(); break;
    case 'search.clear': taskSearch.clear(target); break;
    case 'search.scope': taskSearch.setScope(target); break;
    case 'search.open': openSearchResult(target.dataset); break;
    case 'search.use-recent': taskSearch.useRecent(target); break;
    case 'search.remove-recent':
    case 'search.clear-recent': taskSearch.deleteRecent(target); break;
    case 'category.picker': showMenu('category-picker', null, target); break;
    case 'category.menu': showMenu('category', id || state.selectedId, target); break;
    case 'category.select': selectCategory(id); break;
    case 'category.add':
      toasts.dismissUndo();
      categoryNameDialog(null, target);
      break;
    case 'category.manage': manageCategories({ trigger: target }); break;
    case 'category.archived': manageCategories({ archived: true, trigger: target }); break;
    case 'category.archived-view': switchCategoryManagerView(true); break;
    case 'category.archive': archiveCategory(id); break;
    case 'category.unarchive': closeMenu(false); unarchiveCategory(id); break;
    case 'category.undo-archive': undoArchive(toasts.forTarget(target)); break;
    case 'category.open-archived': closeCategoryManager(); selectCategory(id); break;
    case 'list.archive': archiveList(id); break;
    case 'list.unarchive': closeMenu(false); unarchiveList(id); break;
    case 'list.undo-archive': undoArchiveList(toasts.forTarget(target)); break;
    case 'category.manage-close': closeCategoryManager(); break;
    case 'category.rename': categoryNameDialog(id, target); break;
    case 'category.set-list-width': {
      const saved = selectListWidth(id, target.dataset.listWidth, { apply: id === state.selectedId });
      closeMenu(true);
      if (!saved) toasts.show({ message: t.listWidthSaveFailed, error: true, wrap: true });
      break;
    }
    case 'list.select': {
      if (narrow.matches && target.hasAttribute('aria-current') && id) showMenu('list', id, target);
      else showList(id, { animate: true, step: true });
      break;
    }
    case 'list.add':
      toasts.dismissUndo();
      addList(target);
      break;
    case 'list.rename': editListTitle(id); break;
    case 'list.rename-dialog': renameListDialog(id, target); break;
    case 'list.share': showShare(id, target); break;
    case 'category.share': {
      const trigger = menu?.trigger || target;
      closeMenu();
      showShareCategory(id || state.selectedId, trigger);
      break;
    }
    case 'category.deleted-lists': closeMenu(); showCategoryDeleted(id); break;
    case 'list.leave': confirmLeaveList(id); break;
    case 'shared.review':
      toasts.dismiss(toasts.forTarget(target));
      showClashReview();
      break;
    case 'shared.show-replaced':
      toasts.dismiss(toasts.forTarget(target));
      showReplaced();
      break;
    case 'shared.show-copies':
      toasts.dismiss(toasts.forTarget(target));
      showRecoveryCopiesPage();
      break;
    case 'shareInvite.accept': acceptShareInvite(target); break;
    case 'shareInvite.accept-to': closeMenu(); void answerShareInvite(true, id); break;
    case 'shareInvite.decline': void answerShareInvite(false); break;
    case 'shareInvite.block': void blockShareInviteSender(); break;
    case 'shareInvite.show': showShareAnswer(); break;
    case 'list.undo-move': undoListMove(toasts.forTarget(target)); break;
    case 'task.undo-move': undoTaskMove(toasts.forTarget(target)); break;
    case 'list.menu': {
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
    case 'list.undo-delete-completed': undoDeleteCompleted(toasts.forTarget(target)); break;
    case 'completed.more': showMoreCompleted(target); break;
    case 'task.add': {
      toasts.dismissUndo();
      playSound('addOpen');
      if (isAndroid || narrow.matches) openTaskScreen(null, { addButton: target });
      else if (id) addTask(id);
      break;
    }
    // The note and task pages keep Delete in their options menu, away from Add image beside it.
    case 'task.menu':
    case 'task.screen-menu':
    case 'note.screen-menu': showMenu('task', null, target); break;
    case 'task.delete':
      if (menu?.trigger.closest('#task-screen')) {
        closeMenu();
        activeTaskScreen?.close('delete');
      } else if (menu?.trigger.closest('#note-screen')) {
        closeMenu(false);
        activeNote?.close({ remove: true });
      } else if (menu?.batch) deleteTasks(menu.batch);
      else deleteTask(menu?.trigger.closest('[data-task]'));
      break;
    case 'task.menu-move': showMenu('task-move', null, menu.trigger, menu.point); break;
    case 'task.move-to': {
      const card = menu && taskMenuCard(menu.trigger);
      const batch = menu?.batch;
      closeMenu();
      if (batch) moveTasksToList(batch, target.dataset.categoryId, id);
      else if (card?.isConnected) moveTaskToList(card.dataset.task, target.dataset.categoryId, id);
      break;
    }
    case 'task.menu-reminder': {
      const card = menu && taskMenuCard(menu.trigger);
      const trigger = menu?.trigger;
      closeMenu(true);
      if (card?.isConnected) openReminderPicker(card, trigger);
      break;
    }
    case 'task.menu-reminder-done': {
      const card = menu && taskMenuCard(menu.trigger);
      closeMenu(true);
      if (card?.isConnected) finishNoteReminder(card);
      break;
    }
    case 'task.menu-image': {
      const trigger = menu?.trigger;
      const card = trigger && taskMenuCard(trigger);
      closeMenu();
      if (card?.isConnected) void pickImages(trigger).then(files => addImagesTo(state.selectedId, card.dataset.listId, card.dataset.task, files));
      break;
    }
    // An image opens its note or task first, as the rest of the card does; a click on it there shows it whole.
    case 'image.open':
      if (task?.classList.contains('task-editing')) openCardImage(task, target.dataset.imageId, event);
      else openCard(task);
      break;
    case 'task.open': openTaskScreen(task); break;
    // A click on a note's title opens it at the title; from the keyboard, as from its text, it opens at the text.
    case 'note.open': openNote({ card: task, atTitle: event.detail > 0 && Boolean(target.closest('h3')) }); break;
    case 'note.undo-convert': undoConversion(toasts.forTarget(target)); break;
    case 'task.menu-kind': {
      const trigger = menu?.trigger;
      const batch = menu?.batch;
      const kind = target.dataset.kind;
      if (trigger?.closest('#task-screen')) {
        closeMenu(false);
        if (activeTaskScreen) turnOpenItem(activeTaskScreen.taskId);
        break;
      }
      if (trigger?.closest('#note-screen')) {
        closeMenu(false);
        if (activeNoteId) turnOpenItem(activeNoteId);
        break;
      }
      if (batch && kind) {
        const ids = selectedTaskIdsInOrder();
        closeMenu(true);
        turnItemsKind(ids.length ? ids : batch, kind, trigger);
        break;
      }
      const card = trigger && taskMenuCard(trigger);
      closeMenu(true);
      if (card?.isConnected) turnItemKind(card, trigger);
      break;
    }
    case 'task.reminder': openReminderPicker(task, target); break;
    case 'task.reminder-clear': clearReminder(task); break;
    case 'task.undo-reminder': restoreReminder(toasts.forTarget(target)); break;
    case 'task.inline': editTaskField(target); break;
    case 'task.toggle': toggleTask(task, target.checked); break;
    case 'undo': undo(toasts.forTarget(target)); break;
    case 'image.undo-remove': restoreCardImage(toasts.forTarget(target)); break;
    case 'image.undo-move': undoPictureMove(toasts.forTarget(target)); break;
    case 'toast.close': toasts.dismiss(toasts.forTarget(target)); break;
    case 'backup.export':
      activeInlineEdit?.();
      backups.exportWorkspace(ownLists(state), sharedListsForBackup(state));
      break;
    case 'backup.restore':
      activeInlineEdit?.();
      backups.showRestore(account.email);
      break;
    case 'backup.googleTasks':
      activeInlineEdit?.();
      backups.showGoogleTasks();
      break;
    case 'backup.googleKeep':
      activeInlineEdit?.();
      backups.showGoogleKeep();
      break;
    case 'backup.markdown':
      activeInlineEdit?.();
      // Shared lists too: the file is for taking everything to another app, not for restoring.
      void backups.exportMarkdown(state);
      break;
    case 'storage.deleteCompleted': confirmDeleteAllCompleted(); break;
    case 'storage.emptyTrash': confirmPurge(); break;
    case 'settings.backups': showBackups(); break;
    case 'backup.storage': showStorage(); break;
    case 'settings.trash': showTrash(); break;
    case 'settings.dateTime': showDateTime(); break;
    case 'trash.restore': restoreFromTrash(id); break;
    case 'trash.purge': confirmPurge(id); break;
    case 'trash.purgeAll': confirmPurge(); break;
    // Signed-in web only: the download page, a page of its own, leads back with Open Noticas. Leaving saves open edits.
    case 'settings.download': location.assign('./download'); break;
    case 'settings.about': showAbout(); break;
    case 'about.whatsNew': showAboutWhatsNew(); break;
    case 'settings.appearance':
      openSettingsPanel(action, appearanceHTML());
      attachThemePicker(dialog);
      focusSettingsRow();
      break;
    case 'notificationPrompt.enable':
      hideNotificationPrompt();
      askForNotifications();
      break;
    case 'soundPrompt.on': answerSoundPrompt(true); break;
    case 'soundPrompt.off': answerSoundPrompt(false); break;
    case 'release.reload': reloadForRelease(); break;
    case 'whatsNew.open': showWhatsNew(target); break;
    case 'whatsNew.dismiss':
      seeChanges();
      announce(t.whatsNewDismissed);
      break;
    case 'notificationPrompt.dismiss':
      hideNotificationPrompt();
      announce('Dismissed. Noticas asks again when you set a reminder in this browser.');
      break;
    case 'syncNotice.dismiss':
      offlineNoticeDismissed = true;
      refreshSyncStatus();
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
        onSaved: hasCode => { recoveryCodeSetUp = hasCode; },
      });
      break;
    case 'account.blocked':
      void openBlockedPeoplePage();
      break;
    case 'backup.recovery': showRecoveryCopiesPage(); break;
    case 'sync':
      activeInlineEdit?.();
      showSyncDialog({
        sync, workspace: state, dialog, close: closeDialog, download: backups.downloadCopy,
        open: content => openDialog(content, target),
        // The copy just kept may hold pictures the board no longer does: the next collection fetches and keeps them.
        resolved: () => images.collectSoon(),
      });
      break;
    case 'settings':
      if (dialog.open && isSettingsPanel()) dismissDialog();
      else settings();
      break;
    case 'account.menu': showAccountMenu(); break;
    case 'account.name':
    case 'account.changePassword':
    case 'account.changeEmail':
      ({ 'account.name': showAccountName, 'account.changePassword': showChangePassword, 'account.changeEmail': showChangeEmail })[action]({
        open: content => { openAccountDetails(action, content); return dialog; },
        setPending: pending => { accountActionPending = pending; },
        done: message => { showAccountMenu(action); confirmChange(message); },
      });
      break;
    case 'account.signOut': confirmSignOut(); break;
    case 'account.delete': confirmDeleteAccount(); break;
    case 'dialog.close': dismissDialog(); break;
    case 'dialog.keep': target.closest('dialog')?.close(); break;
    case 'dialog.discard': closeDialog(true); break;
    case 'workspace.reload': location.reload(); break;
    case 'retry': persist(); announce(storageError || t.saved); break;
  }
});
function canUseBoardArrowKeys() {
  return !narrow.matches && !menu && !dialog.open && !categoryManager.open && !taskScreen.open && !noteScreen.open && !searchScreen.open
    && !dragController?.isDragging()
    && !document.activeElement?.matches(`.category-tab:is(${keyboardFocus})`);
}

function isEditableTarget(target) {
  if (!(target instanceof Element)) return false;
  if (target.isContentEditable) return true;
  return Boolean(target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]'));
}
function runKeyboardUndo(redo = false) {
  const entry = redo ? undoHistory.popRedo() : undoHistory.popUndo();
  if (!entry) return false;
  const nextAction = redo ? entry.redo : entry.undo;
  const verb = redo ? 'Redone' : 'Undone';
  const label = `${verb}: ${entry.label}`;
  if (!dispatch(nextAction, { recordHistory: false, message: label })) return false;
  toasts.show({ message: label, timed: true });
  announce(label);
  playSound('undo');
  return true;
}

document.addEventListener('keydown', event => {
  if (dialog.open) trackOverlayHistory();
  if (!event.defaultPrevented && !event.isComposing && !event.altKey
      && (event.ctrlKey || event.metaKey)
      && !dialog.open && !categoryManager.open && !taskScreen.open && !noteScreen.open && !searchScreen.open
      && !menu && !dragController?.isDragging()
      && !isEditableTarget(event.target) && !isEditableTarget(document.activeElement)) {
    const key = event.key.toLowerCase();
    if (key === 'z') {
      event.preventDefault();
      runKeyboardUndo(event.shiftKey);
      return;
    }
    if (key === 'y' && !event.shiftKey) {
      event.preventDefault();
      runKeyboardUndo(true);
      return;
    }
  }
  if (!event.defaultPrevented && !event.isComposing && !event.altKey && !event.shiftKey
      && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k'
      && !dialog.open && !categoryManager.open && !taskScreen.open && !noteScreen.open && !dragController?.isDragging()) {
    const trigger = app.querySelector('[data-action="search"]');
    if (!trigger || trigger.inert) return;
    event.preventDefault();
    const search = taskSearch.active();
    if (search) search.querySelector('input').focus({ preventScroll: true });
    else taskSearch.show(trigger);
    return;
  }
  if (event.key === 'Escape' && !event.isComposing && taskSearch.close()) {
    event.preventDefault();
    return;
  }
  if (dialog.open && dialog.contains(event.target) && (event.ctrlKey || event.metaKey) && event.key === 'Enter') {
    event.preventDefault();
    dialog.querySelector('form')?.requestSubmit();
  }
  if (event.key === 'F2' && !event.isComposing && !event.altKey && !event.shiftKey && !event.ctrlKey && !event.metaKey
      && !dialog.open && !menu && !dragController?.isTracking() && event.target.matches('.list-title-drag')) {
    event.preventDefault();
    editListTitle(event.target.closest('[data-list]').dataset.list);
    return;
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
        || (['ArrowUp', 'ArrowDown'].includes(event.key) && event.target.matches(keyboardFocus)))) {
    event.preventDefault();
    const tabs = [...document.querySelectorAll('.category-tabs>.category-tab')];
    const index = tabs.indexOf(event.target);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + tabs.length) % tabs.length;
    selectCategory(tabs[next].dataset.id);
  } else if (canUseBoardArrowKeys()) {
    boardNavigation?.handleKey(event);
  }
});
function dismissCategoryManagerAsSettingsPanel() {
  if (reduce.matches) return closeCategoryManager({ animate: false });
  if (categoryManager.classList.contains('dialog-closing')) return;
  categoryManagerDrag?.cancel();
  cancelCategoryManagerMotion();
  categoryManager.classList.add('dialog-closing');
  playSound('bladeClose');
  const content = categoryManager.firstElementChild;
  content.inert = true;
  const animations = [...categoryManager.getAnimations(), ...content.getAnimations()];
  const finish = () => {
    if (content.isConnected && categoryManager.classList.contains('dialog-closing')) categoryManager.close();
  };
  if (animations.length) Promise.all(animations.map(animation => animation.finished)).then(finish, finish);
  else finish();
}
dismissOnBackdrop(dialog, dismissDialog, () => dialog.querySelector(':scope > :is(.compact-dialog,.list-reorder,.new-list-page)'));
dismissOnBackdrop(categoryManager, () => {
  if (categoryManagerFromSettings()) dismissCategoryManagerAsSettingsPanel();
  else closeCategoryManager();
});
categoryManager.addEventListener('cancel', event => {
  event.preventDefault();
  if (categoryManagerFromSettings()) returnToSettingsFromCategoryManager();
  else closeCategoryManager();
});
dismissOnBackdrop(noteScreen, () => activeNote?.close(), () => true);
searchScreen.addEventListener('cancel', event => {
  event.preventDefault();
  taskSearch.close();
});
dialog.addEventListener('cancel', event => {
  event.preventDefault();
  if (!dialog.classList.contains('account-panel-dialog') || !goBackInDialog()) dismissDialog();
});
categoryManager.addEventListener('close', () => {
  if (categoryManager.open) return;
  cancelCategoryManagerMotion();
  const wasSettingsPanel = categoryManagerFromSettings();
  managerMode = 'categories';
  categoryManager.classList.remove('category-manager-closing', 'dialog-closing', 'dialog-navigating', 'page-moving', 'account-panel-dialog', 'beside');
  categoryManager.removeAttribute('data-slide-up');
  categoryManager.removeAttribute('data-actions-floating');
  categoryManager.style.removeProperty('--category-manager-floating-clearance');
  categoryManagerResizeObserver?.disconnect();
  toasts.render();
  if (categoryManager.contains(dialogReturn)) return;
  categoryManagerDrag?.cancel();
  categoryManagerDrag = null;
  if (!dialog.open) (wasSettingsPanel ? settingsTrigger() : categoryPickerTrigger())?.focus({ preventScroll: true });
  const pulseId = pendingCategoryPulse;
  pendingCategoryPulse = null;
  if (pulseId) pulseNewCategory(pulseId);
});
for (const surface of [dialog, categoryManager]) surface.addEventListener('close', releaseOverlayHistory);
function saveOpenEdits({ flush = false } = {}) {
  activeInlineEdit?.({ flush });
  const taskSaved = activeTaskScreen?.save() ?? true;
  const noteSaved = activeNote?.save() ?? true;
  return !activeInlineEdit && taskSaved && noteSaved;
}
window.addEventListener('pagehide', () => { saveOpenEdits({ flush: true }); });
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) return;
  if (android || narrow.matches) saveOpenEdits({ flush: true });
  else {
    activeTaskScreen?.save();
    activeNote?.save();
  }
});
window.addEventListener('resize', () => {
  cancelDialogMotion();
  settleBoardExit?.();
  boardNavigation?.cancel();
  listNavigation?.cancel();
  dragController?.cancel();
  categoryManagerDrag?.cancel();
  listReorderDrag?.cancel();
  const hadCategoryPicker = menu?.trigger.matches('#active-category, #category-bar-more');
  closeMenu(false, { animate: false });
  labelCategoryPanel();
  if (hadCategoryPicker) categoryPickerTrigger()?.focus({ preventScroll: true });
  if (listNavigation) restoreActiveList(state.selectedId, app.querySelector('.list-tab[aria-current]')?.dataset.id);
  repositionAccountPanel();
});
function repositionAccountPanel() {
  if (dialog.open && dialog.classList.contains('account-panel-dialog')) positionAccountPanel(dialog, settingsTrigger());
  if (categoryManager.open && categoryManager.classList.contains('account-panel-dialog')) {
    positionAccountPanel(categoryManager, categoryManager.classList.contains('beside') ? app.querySelector('#desktop-category-archived') : settingsTrigger());
  }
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
  if (sync) workspace = sync.adopt() ? shared.board(sync.workspace) : null;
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
  if (!behindOtherTab() && !boardBehind && !sharedBehind) return;
  if (behindOtherTab() && otherTabUnreadable) return;
  if (!canApplySync() || !interactionSettled()) {
    scheduleCatchUp(otherTabRetry);
    return;
  }
  if (sharedBehind && !behindOtherTab()) {
    // Shown like changes from another device: where they happened, without redrawing a board that didn't change.
    const previous = state;
    takeSharedLists();
    const board = state;
    state = previous;
    boardBehind = false;
    applyWorkspace(board);
    refreshStatus();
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
// A shared list's contents arrived or were merged, a list became available or left the board, or something
// pinned for one was saved in the workspace.
function sharedListsChanged() {
  if (!appStarted) return;
  sharedBehind = true;
  scheduleCatchUp();
  // A shared task someone else finished or deleted no longer alerts this person.
  reminderPush?.changed(sync.syncedRevision, shared.peek(sync.workspace));
}
// What moving an item between a shared list and the person's own lists means for the others on the list.
function sharedMoveNotice(previous, next, action) {
  if (action.type !== 'task.move' || !action.toListId || action.toListId === action.listId) return '';
  const find = (board, id) => board.categories.flatMap(category => category.lists).find(list => list.id === id);
  const from = find(previous, action.listId), to = find(next, action.toListId);
  if (!from || !to || from.sharedId === to.sharedId) return '';
  const repeats = Boolean(to.sharedId && from.tasks.find(task => task.id === action.taskId)?.reminder?.repeat);
  return to.sharedId ? p.movedIntoShared(to.name, repeats) : p.movedOutOfShared(from.name);
}
// The shared lists this account owns: only their deletions can be deleted for good here.
const ownedSharedLists = () => state.categories.flatMap(category => category.lists)
  .filter(list => isSharedList(list) && list.shared.owner === account.id).map(list => list.sharedId);
// Clears the folders of the shared lists this device and the server hold alike of files nothing refers to.
let clearSharedImagesSoon = false;
async function collectSharedImages() {
  const force = clearSharedImagesSoon;
  clearSharedImagesSoon = false;
  for (const list of sync.workspace.categories.flatMap(category => category.lists)) {
    if (!isSharedList(list)) continue;
    const container = shared.list(list.sharedId);
    const role = shared.role(list.sharedId);
    if (container?.syncedRevision && container.content && (role === 'owner' || role === 'editor')) await images.collectList(list.sharedId, container.content, { force });
  }
}
// Takes the board again after a shared list changed, keeping the category this tab shows.
function takeSharedLists() {
  if (!sharedBehind) return false;
  sharedBehind = false;
  const board = shared.board();
  state = board.selectedId !== state.selectedId && board.categories.some(category => category.id === state.selectedId)
    ? { ...board, selectedId: state.selectedId } : board;
  return true;
}
// Text this person and someone else changed in a shared list without having seen the other's change, waiting
// for this person to choose: the trash entry that keeps the text that lost, and whose text is in the list now.
let clashesToReview = [];
// The replaced text of this person's that the notice about it leads to.
let replacedToShow = null;
// What happened to a shared list that the person should know about.
function sharedListNotice(notice) {
  let action;
  if (notice.kind === 'clash') {
    const found = new Set(notice.clashes.map(clash => clash.entry));
    clashesToReview = [...clashesToReview.filter(clash => !found.has(clash.entry)), ...notice.clashes.map(({ entry, kept }) => ({ entry, kept }))];
    action = { name: 'shared.review', label: t.clashReview };
  } else if (notice.kind === 'replaced') {
    replacedToShow = notice.entry;
    action = { name: 'shared.show-replaced', label: t.clashShow };
  } else if ((notice.kind === 'gone' || notice.kind === 'taken') && notice.kept) {
    // The copy can go back on the board from the page this opens.
    action = { name: 'shared.show-copies', label: t.recoveryShow };
  }
  // What happened to a shared category.
  const categoryMessage = notice.kind === 'category-gone' ? p.categoryGone(notice.name, notice.reason)
    : notice.kind === 'category-added' ? p.categoryAdded(notice.name)
    : notice.kind === 'category-taken-back' ? p.categoryTakenBack(notice.name)
    // A category this person shares that their workspace had lost the pointer to is back on the board.
    : notice.kind === 'category-restored' ? p.sharedCategoryRestored(notice.name, notice.cancelled)
    // One that is still missing, because the board has no room for another category.
    : notice.kind === 'category-restore-blocked' ? p.sharedCategoryRestoreBlocked(notice.name)
    : notice.kind === 'category-no-room' ? p.categoryNoRoom(notice.name, notice.reason, notice.over)
    : notice.kind === 'category-list-aside' ? p.categoryListAside(notice.name, notice.list, notice.to, notice.left)
    : notice.kind === 'category-list-restored' ? p.movedIntoSharedCategory(notice.list, notice.name)
    : notice.kind === 'category-change-failed' ? `${p.categoryChangeFailed(notice.name)} ${sharingError({ code: notice.code })}` : '';
  if (categoryMessage) {
    toasts.show({ message: categoryMessage, wrap: true, kept: true, timed: true, inCategoryManager: categoryManager.open });
    announce(categoryMessage);
    return;
  }
  // Why a list that was shared with this person went: the server's note of it, when there is one.
  const went = { moved: name => p.sharedMovedInto(name, notice.into), list_deleted: p.sharedDeletedByOwner, removed: p.sharedRemovedFrom, owner_deleted: p.sharedOwnerGone }[notice.reason];
  const message = notice.kind === 'gone' ? (went ? went(notice.name) : notice.stays ? p.sharedGoneNoRoom(notice.name) : p.sharedGone(notice.name, notice.kept, notice.unsent))
    // Which of the two is in the list now is for Review to show.
    : notice.kind === 'clash' ? p.sharedClashed(notice.name)
    : notice.kind === 'replaced' ? p.sharedReplaced(notice.name)
    : notice.kind === 'overflow' ? p.sharedOverflow(notice.name, notice.count, notice.placed)
    : notice.kind === 'lost' ? p.sharedLost(notice.name)
    : notice.kind === 'emptied' ? p.sharedEmptied(notice.name)
    // A list this person said yes to before it could be named has reached their board.
    : notice.kind === 'joined' ? p.inviteArrived(notice.fromName || notice.from, notice.name)
    // A list this person shares that their workspace had lost the pointer to is back on the board.
    : notice.kind === 'restored' ? p.sharedRestored(notice.name, notice.cancelled)
    // The person who shared a list asked this person to take it over, and they said yes on another device.
    : notice.kind === 'owned' ? p.sharedOwned(notice.name, notice.from)
    // That list is theirs, and their workspace has no room to note who is on it.
    : notice.kind === 'owned-no-room' ? p.sharedOwnedNoRoom(notice.name)
    // Someone this person asked to take over a list of theirs said yes, said no, or didn't answer in time.
    : notice.kind === 'taken' ? p.sharedTaken(notice.name, notice.to, notice.kept)
    : notice.kind === 'handover-declined' ? p.handoverDeclined(notice.name, notice.to)
    : notice.kind === 'handover-expired' ? p.handoverExpired(notice.name, notice.to)
    // This person said yes to taking over a list, and it doesn't fit their limits now.
    : notice.kind === 'take-over-blocked' ? p.takeOverBlocked(notice.name, notice.reason) : '';
  if (!message) return;
  // The changes this is about are drawn right after it is said, which tidies other toasts away: this one stays.
  // Notices without an action leave on a timer once visible; actionable ones stay until acted on or dismissed.
  toasts.show({ message, wrap: true, kept: true, ...(!action && { timed: true }), inCategoryManager: categoryManager.open, ...(action && { action }) });
  announce(message);
}
// Asks which text to keep where this person and someone else changed the same one unseen. The newer edit is
// already in the list and the other waits in Recently deleted, so leaving this unanswered loses nothing.
function showClashReview() {
  if (takeSharedLists()) renderApp();
  const items = clashesToReview.flatMap(({ entry: id, kept }) => {
    const entry = state.trash.find(each => each.entity.id === id && each.replaced);
    const live = entry && state.categories.flatMap(category => category.lists).find(list => list.id === entry.listId)
      ?.tasks.find(task => task.id === entry.replaced.id);
    if (!live) return [];
    const { field } = entry.replaced;
    const shown = live[field], other = entry.entity[field];
    // Both kept: the details hold the two versions, the newer first; a title that lost goes above the details.
    const both = field === 'details' ? `${shown}\n\n${other}`.trim() : `${other}\n\n${live.details}`.trim();
    return [{ id, name: itemName(live), field, kept, mine: kept === 'mine' ? shown : other, theirs: kept === 'mine' ? other : shown, ...(both.length <= 10000 && { both }) }];
  });
  if (!items.length) {
    clashesToReview = [];
    toasts.show({ message: t.clashSettled, timed: true, wrap: true });
    announce(t.clashSettled);
    return;
  }
  openDialog(clashReviewHTML(items));
  dialog.querySelector('#dialog-title').focus({ preventScroll: true });
  const form = dialog.querySelector('form');
  form.onchange = ({ target }) => {
    if (target.type !== 'radio') return;
    const textarea = form.elements.namedItem(`${target.name}-text`);
    if (!textarea) return;
    textarea.hidden = textarea.disabled = target.value !== 'both';
    if (!textarea.disabled) textarea.focus();
  };
  form.onsubmit = event => {
    event.preventDefault();
    const fields = new FormData(form);
    let changed = false;
    for (const [i, item] of items.entries()) {
      const choice = fields.get(`clash-${i}`);
      // The text already in the list stays as it is, and the other stays in Recently deleted.
      if (choice === item.kept || !state.trash.some(entry => entry.entity.id === item.id)) continue;
      const values = choice === 'both' ? { details: item.field === 'details' ? String(fields.get(`clash-${i}-text`) ?? item.both) : item.both } : undefined;
      if (!dispatch({ type: 'undo', deletedId: item.id, ...(values && { values }) }, { render: false })) {
        const alert = dialog.querySelector('[role="alert"]');
        alert.hidden = false;
        alert.textContent = t.sharingErrors.failed;
        if (changed) renderApp();
        return;
      }
      changed = true;
    }
    clashesToReview = [];
    closeDialog(true);
    if (changed) renderApp();
  };
}
// Opens Recently deleted at the text of this person's that a newer edit replaced.
function showReplaced() {
  if (takeSharedLists()) renderApp();
  showTrash();
  const row = replacedToShow && dialog.querySelector(`[data-trash-entry="${CSS.escape(replacedToShow)}"]`);
  replacedToShow = null;
  if (!row) return;
  row.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  row.querySelector('.trash-restore')?.focus({ preventScroll: true });
}
// The recovery copies on this device: the ones beside the workspace, and the copies of shared lists that had to
// go into the larger store the lists themselves are kept in.
const recoveryCopies = {
  recoveries: () => [...sync?.recoveries() ?? [], ...shared?.recoveries() ?? []].sort((a, b) => b.savedAt - a.savedAt),
  removeRecovery: id => id.startsWith('recovery.') ? shared.removeRecovery(id) : sync.removeRecovery(id),
};
function restoreRecoveryCopy(recovery) {
  let workspace;
  try { workspace = parseBackup(recovery.backup); }
  catch { return t.backupUnreadable; }
  return restoreWorkspace(workspace);
}
function showRecoveryCopiesPage() {
  showRecoveryCopies({ sync: recoveryCopies, dialog, download: backups.downloadCopy, addList: addRecoveredList,
    restoreWorkspace: restoreRecoveryCopy, email: account.email,
    open: content => openBackupsPanel('backup.recovery', content),
    confirm: content => openSettingsSurface(content, 'forward'),
    restore: content => openSettingsSurface(content, 'back'),
  });
}
// Puts a recovery copy of a shared list back on the board, in the category that is open, as a list of the person's
// own, then lets go of the copy. Returns what went wrong, or nothing.
async function addRecoveredList(recovery) {
  if (!current()) return t.recoveryNoCategory;
  let list;
  try {
    list = listFromCopy(recovery.backup);
    // Tried first, for the words of what is wrong with it.
    transition(state, { type: 'list.import', list });
  } catch (error) { return error.message; }
  if (!dispatch({ type: 'list.import', list }, { render: false })) return t.recoveryAddFailed;
  images.collectSoon();
  // A copy that can't be removed stays on the page, where it can be removed by hand.
  try { await recoveryCopies.removeRecovery(recovery.id); } catch { /* It stays. */ }
  closeDialog(true);
  renderApp();
  const message = p.recoveryListAdded(list.name);
  toasts.show({ message, wrap: true, timed: true });
  announce(message);
  return '';
}
// The board without its shared lists: a backup's workspace, beside which it keeps those lists' contents.
function ownLists(board) {
  return ownWorkspace(board);
}
// Asks which lists others have shared with this account, at most once every 5 minutes unless something just changed.
async function checkShareInvites(force = false) {
  if (!shared || !navigator.onLine || (!force && performance.now() - shareOffersChecked < 300_000)) return;
  shareOffersChecked = performance.now();
  // An invite already answered, which waits for the list's owner, asks nothing more of this person. A list that
  // was waiting like that and can be read now goes into the open category.
  const chosen = shareInviteCategories();
  try { shareOffers = (await shared.invites(state.selectedId, sharedId => chosen[sharedId]?.categoryId)).filter(offer => !offer.waiting); } catch { return; }
  // Invites to shared categories wait in the same banner, after the lists'.
  try {
    const categories = (await shared.categoryOffers({ allowCached: !force })).filter(offer => !offer.waiting);
    shareOffers = [...shareOffers, ...categories.map(offer => ({ sharedId: `category:${offer.categoryId}`, category: offer, fromId: offer.fromId, from: offer.from, name: '' }))];
  } catch { /* Asked again with the next look. */ }
  // A choice is kept until its list is on the board, or for two months for a list that never comes.
  const onBoard = new Set(state.categories.flatMap(cat => cat.lists.map(list => list.sharedId)).filter(Boolean));
  const kept = Object.fromEntries(Object.entries(chosen).filter(([sharedId, { at }]) => !onBoard.has(sharedId) && Date.now() - at < 60 * 86400000));
  if (Object.keys(kept).length !== Object.keys(chosen).length) saveShareInviteCategories(kept);
  refreshShareInvite();
}
// The categories chosen on this device for lists accepted before they could be named, which come to the board later.
const shareInviteCategoriesKey = () => `noticas.account.${account.id}.share-invite-categories`;
const legacyShareInviteCategoriesKey = () => `noticas.share-invite-categories.${account.id}`;
/** @returns {Record<string, { categoryId: string, at: number }>} */
function shareInviteCategories() {
  try {
    const raw = storage.getItem(shareInviteCategoriesKey()) ?? storage.getItem(legacyShareInviteCategoriesKey());
    if (storage.getItem(legacyShareInviteCategoriesKey()) !== null) {
      if (raw !== null && storage.getItem(shareInviteCategoriesKey()) === null) storage.setItem(shareInviteCategoriesKey(), raw);
      storage.removeItem(legacyShareInviteCategoriesKey());
    }
    const found = JSON.parse(raw ?? '{}');
    return found && typeof found === 'object' && !Array.isArray(found) ? found : {};
  } catch { return {}; }
}
function saveShareInviteCategories(/** @type {Record<string, { categoryId: string, at: number }>} */ chosen) {
  try {
    if (Object.keys(chosen).length) storage.setItem(shareInviteCategoriesKey(), JSON.stringify(chosen));
    else storage.removeItem(shareInviteCategoriesKey());
  } catch { /* The list goes into the open category, then. */ }
}
// Accept asks which category the list goes in, when there is more than one. Taking over a list keeps it where it is.
function acceptShareInvite(/** @type {HTMLElement} */ trigger) {
  const [offer] = shareOffers;
  if (!offer || shareOfferBusy) return;
  if (offer.handover || offer.category || state.categories.length < 2) return void answerShareInvite(true);
  showMenu('share-accept', null, trigger);
}
function refreshShareInvite() {
  const banner = app.querySelector('#share-invite');
  if (!banner) return;
  const [offer] = shareOffers;
  const show = showingShareInvite();
  const acceptButton = banner.querySelector('[data-action="shareInvite.accept"]');
  const declineButton = banner.querySelector('[data-action="shareInvite.decline"]');
  const blockButton = banner.querySelector('[data-action="shareInvite.block"]');
  const showButton = banner.querySelector('[data-action="shareInvite.show"]');
  if (show && shareAnswer) {
    // What the answer did stays where the person was looking, with a way to the list once it is on the board.
    banner.dataset.mode = `answer:${shareAnswer.sharedId ?? ''}`;
    banner.querySelector('#share-invite-text').textContent = shareAnswer.message;
    acceptButton.hidden = true;
    declineButton.hidden = true;
    if (blockButton) blockButton.hidden = true;
    showButton.hidden = !(shareAnswerList() || shareAnswerCategory());
    // The answer's buttons replace the ones pressed, and a redraw replaces the banner: someone on it with the keyboard
    // stays on it, on Show once the list is on the board.
    const active = /** @type {HTMLElement | null} */ (document.activeElement);
    if (shareInviteFocused && (!active || active === document.body || active === banner || active.hidden)) {
      (showButton.hidden ? banner : showButton).focus({ preventScroll: true });
    }
  } else if (show) {
    // Each invite slides in as one of its own, so the next after an answer doesn't read as the same one.
    banner.dataset.mode = `offer:${offer.sharedId}`;
    // Saying yes or no to someone is where it matters who they are: their name comes with their address.
    const from = p.person(offer.fromName, offer.from);
    const text = offer.category ? p.invitedCategory(from, offer.category.name, offer.category.lists) : offer.handover ? p.invitedTakeOver(from, offer.name)
      : offer.unnamed ? p.invitedUnnamed(from) : p.invited(from, offer.name);
    banner.querySelector('#share-invite-text').textContent = shareOffers.length > 1 ? `${text} ${p.invitesWaiting(shareOffers.length - 1)}` : text;
    acceptButton.hidden = false;
    declineButton.hidden = false;
    if (blockButton) blockButton.hidden = Boolean(offer.handover || !offer.fromId);
    showButton.hidden = true;
    const picksCategory = !offer.handover && !offer.category && state.categories.length > 1;
    acceptButton.textContent = offer.handover ? t.inviteTakeOver : picksCategory ? t.inviteAcceptMenu : t.inviteAccept;
    if (picksCategory) acceptButton.setAttribute('aria-haspopup', 'menu');
    else acceptButton.removeAttribute('aria-haspopup');
    declineButton.textContent = offer.handover ? t.inviteNoThanks : t.inviteDecline;
  }
  noticesChanged();
  if (banner.hidden === show) {
    banner.hidden = !show;
    refreshSoundPrompt();
    refreshWhatsNewNotice();
    refreshNotificationPrompt();
  }
}
// The list an answer put on the board, and the category it is in.
function shareAnswerList() {
  const sharedId = shareAnswer?.sharedId;
  if (!sharedId) return null;
  for (const cat of state.categories) {
    const list = cat.lists.find(each => each.sharedId === sharedId);
    if (list) return { cat, list };
  }
  return null;
}
// The category an accepted category invite put on the board.
function shareAnswerCategory() {
  const categoryId = shareAnswer?.categoryId;
  if (!categoryId) return null;
  return state.categories.find(cat => cat.id === categoryId) ?? null;
}
// How long an answer stays in the banner. It waits while the person is on it, to read it or press Show.
const SHARE_ANSWER_TIME = 6000;
function holdShareAnswer() {
  clearTimeout(shareAnswerTimer);
  shareAnswerTimer = setTimeout(() => {
    const banner = app.querySelector('#share-invite');
    const showing = banner?.querySelector('[data-action="shareInvite.show"]:not([hidden])');
    if (banner && (banner.matches(':hover') || (shareInviteFocused && showing))) return holdShareAnswer();
    endShareAnswer();
  }, SHARE_ANSWER_TIME);
}
function endShareAnswer() {
  if (!shareAnswer) return;
  clearTimeout(shareAnswerTimer);
  const { accepted } = shareAnswer;
  const focused = shareInviteFocused;
  shareAnswer = null;
  refreshShareInvite();
  if (focused) app.querySelector(shareOffers.length ? '#share-invite [data-action="shareInvite.accept"]' : '#board')?.focus({ preventScroll: true });
  // The name is offered once the answer has been seen, so its dialog doesn't cover it.
  if (accepted) offerAccountName();
}
// Opens the category the accepted list or category went into, on that list when it is one.
function showShareAnswer() {
  const found = shareAnswerList();
  const cat = found ? null : shareAnswerCategory();
  endShareAnswer();
  if (cat) {
    selectCategory(cat.id, () => {
      app.querySelector('#board')?.focus({ preventScroll: true });
    });
    return;
  }
  if (!found) return;
  selectCategory(found.cat.id, () => {
    // On a phone its tab is opened; on a wider screen the board scrolls to it. Either way it grows in, as a new list does.
    const element = app.querySelector(`#board-list-${CSS.escape(found.list.id)}`);
    showList(found.list.id, { animate: true });
    if (element && !narrow.matches) {
      if (boardNavigation) boardNavigation.reveal(element);
      else element.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    }
    animateArrival(element);
    app.querySelector('#board')?.focus({ preventScroll: true });
  });
}
async function answerShareInvite(accept, categoryId = state.selectedId ?? state.categories[0]?.id) {
  const [offer] = shareOffers;
  if (!offer || shareOfferBusy) return;
  shareOfferBusy = true;
  if (offer.category) {
    try {
      const answer = accept ? await shared.acceptCategory(offer.category) : await shared.declineCategory(offer.category);
      shareOffers = shareOffers.filter(each => each !== offer);
      // The board takes the category now, not at its next look, so it is there when the answer says it is.
      sharedBehind = true;
      if (takeSharedLists()) renderApp();
      const added = state.categories.find(cat => cat.sharedCategoryId === offer.category.categoryId);
      const message = categoryInviteAnswer(accept, answer, added?.name ?? offer.category.name);
      shareAnswer = { message, sharedId: null, categoryId: accept && added ? added.id : null, accepted: accept };
      holdShareAnswer();
      announce(message);
    } catch (error) {
      showActionError(sharingError(error));
      if (error?.code === 'closed') shareOffers = shareOffers.filter(each => each !== offer);
    } finally {
      shareOfferBusy = false;
      refreshShareInvite();
      void checkShareInvites(true);
    }
    return;
  }
  try {
    const answer = accept ? await shared.accept(offer, categoryId) : await shared.decline(offer);
    if (accept && offer.unnamed && categoryId) saveShareInviteCategories({ ...shareInviteCategories(), [offer.sharedId]: { categoryId, at: Date.now() } });
    const into = categoryId !== state.selectedId ? state.categories.find(cat => cat.id === categoryId) : null;
    shareOffers = shareOffers.filter(each => each !== offer);
    // Taking over a list: it is this person's at once, or once the owner's device has signed it again.
    const message = offer.handover ? (!accept ? t.takeOverDeclined : answer === 'waiting' ? t.takeOverWaiting : p.takenOver(offer.name))
      : !accept ? t.inviteDeclined : offer.unnamed ? p.inviteAcceptedEarly(offer.fromName || offer.from)
      : into ? p.inviteAcceptedIn(offer.name, into.name) : p.inviteAccepted(offer.name);
    // The answer shows in the banner, where the person was looking, instead of in a toast elsewhere.
    shareAnswer = { message, sharedId: accept ? offer.sharedId : null, accepted: accept && !offer.handover };
    holdShareAnswer();
    announce(message);
  } catch (error) {
    showActionError(sharingError(error));
    // An invite that is no longer open goes from the banner.
    if (error?.code === 'closed') shareOffers = shareOffers.filter(each => each !== offer);
  } finally {
    shareOfferBusy = false;
    refreshShareInvite();
    void checkShareInvites(true);
  }
}
async function blockShareInviteSender() {
  const [offer] = shareOffers;
  if (!offer || !offer.fromId || offer.handover || shareOfferBusy || !shared) return;
  shareOfferBusy = true;
  try {
    await shared.blockSender(offer.fromId);
    shareOffers = shareOffers.filter(each => each.fromId !== offer.fromId);
    shareAnswer = { message: t.inviteBlocked, sharedId: null, accepted: false };
    holdShareAnswer();
    announce(t.inviteBlocked);
  } catch (error) {
    showActionError(sharingError(error));
  } finally {
    shareOfferBusy = false;
    refreshShareInvite();
    void checkShareInvites(true);
  }
}
async function openBlockedPeoplePage() {
  if (!shared) return;
  let people = null;
  let busy = false;
  const draw = () => {
    openAccountDetails('account.blocked', blockedPeopleHTML(people));
    dialog.querySelectorAll('[data-unblock-person]').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (busy) return;
        const senderId = /** @type {HTMLElement} */ (btn).dataset.unblockPerson;
        if (!senderId) return;
        busy = true;
        const alert = /** @type {HTMLElement | null} */ (dialog.querySelector('.share-error'));
        if (alert) { alert.textContent = ''; alert.hidden = true; }
        try {
          await shared.unblockSender(senderId);
          people = (people ?? []).filter(each => each.id !== senderId);
          draw();
        } catch (error) {
          if (alert) { alert.textContent = sharingError(error); alert.hidden = false; }
        } finally {
          busy = false;
        }
      });
    });
  };
  draw();
  try {
    people = await shared.blockedSenders();
    if (dialog.open && dialog.dataset.page === 'account.blocked') draw();
  } catch (error) {
    people = [];
    if (dialog.open && dialog.dataset.page === 'account.blocked') {
      draw();
      const alert = /** @type {HTMLElement | null} */ (dialog.querySelector('.share-error'));
      if (alert) { alert.textContent = sharingError(error); alert.hidden = false; }
    }
  }
}
// Someone who starts sharing lists without a name is offered one, once on each device: the people they share
// with otherwise see only their address. Settings has the same field at any time.
const nameOfferedKey = id => `noticas.name-offered.${id}`;
function offerAccountName() {
  if (!account.id || account.name || !account.setName || !navigator.onLine || dialog.open) return;
  try {
    if (localStorage.getItem(nameOfferedKey(account.id))) return;
    localStorage.setItem(nameOfferedKey(account.id), '1');
  } catch { return; }
  const actions = `${button('dialog.close', t.accountNameLater, null, 'secondary-button')}
    <button type="submit" class="primary-button">${t.accountNameSave}</button>`;
  openDialog(compactDialogHTML(t.accountNamePrompt, `<div class="signin-fields">${accountNameFieldHTML('offered-name')}
    <p role="alert" class="signin-error danger-text"></p></div>`, actions, { form: true }));
  const form = dialog.querySelector('form');
  const input = form.querySelector('#offered-name');
  const submit = form.querySelector('[type="submit"]');
  input.focus({ preventScroll: true });
  form.onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled) return;
    if (!input.value.trim()) return closeDialog(true);
    submit.disabled = true;
    const error = await account.setName(input.value);
    if (!form.isConnected) return;
    submit.disabled = false;
    if (error) {
      form.querySelector('[role="alert"]').textContent = error;
      input.focus();
      return;
    }
    closeDialog(true);
    confirmChange(t.accountNameSaved);
  };
}
// Gives the account its key pairs, so others can share with it, and looks for invites.
function startSharing() {
  if (!shared) return;
  void accountKeys().catch(() => { /* Tried again when sharing needs them. */ });
  void checkShareInvites(true);
}
// The Share category page: sharing a category of the person's own with its lists, inviting someone to one they
// own and taking people out of it, and for a category shared with them, who shared it.
function showShareCategory(categoryId, trigger = null) {
  const find = () => state.categories.find(each => each.id === categoryId);
  if (!find() || !shared) return;
  const returnTo = menu?.trigger || trigger;
  let people = null;
  let outcome = null;
  let from = '';
  let removing = false;
  const sharedId = () => find()?.sharedCategoryId ?? null;
  const owner = () => !sharedId() || find()?.sharedCategory?.owner === account.id;
  function draw(error = '', email = '', ownName = '') {
    const category = find();
    if (!category) return void closeDialog(true);
    if (error) outcome = null;
    const isShared = Boolean(sharedId());
    const room = isShared && owner() ? shared.categoryRoom(sharedId()) : null;
    const check = isShared ? null : shared.categoryShareCheck(category.id);
    openDialog(shareCategoryDialogHTML({
      category, shared: isShared, owner: owner(), people, from,
      askName: Boolean(account.setName) && !account.name,
      notice: outcome?.message ?? '', highlight: outcome?.email ?? '', room, check, removing,
    }), returnTo);
    const alert = dialog.querySelector('[role="alert"]');
    if (alert && error) { alert.hidden = false; alert.textContent = error; }
    const input = dialog.querySelector('#share-email');
    const nameInput = dialog.querySelector('#share-own-name');
    const submit = dialog.querySelector('#share-submit');
    if (nameInput) nameInput.value = ownName;
    if (input) {
      input.value = email;
      if (!isShared || error) input.focus({ preventScroll: true });
      if (isShared && submit) {
        const syncSubmit = () => { submit.disabled = !input.value.trim(); };
        syncSubmit();
        input.addEventListener('input', syncSubmit);
      }
    }
    const form = dialog.querySelector('form');
    if (form) form.onsubmit = event => { event.preventDefault(); void invite(input.value, nameInput?.value ?? ''); };
    const leave = dialog.querySelector('#share-leave');
    if (leave) leave.onclick = () => confirmLeaveCategory(categoryId, returnTo);
    const stop = dialog.querySelector('#share-stop');
    if (stop) stop.onclick = () => confirmStopSharing(stop);
    for (const control of dialog.querySelectorAll('[data-remove-person]')) {
      control.onclick = () => confirmRemovePerson(people.find(person => person.id === control.dataset.removePerson), control);
    }
  }
  async function loadPeople() {
    if (!sharedId()) return;
    try {
      const found = await shared.categoryPeople(sharedId());
      if (owner()) people = found;
      else from = p.person(found[0]?.name, found[0]?.email);
    } catch { people = []; }
    if (dialog.open && dialog.querySelector('.share-invite, #share-email, .share-people, .dialog-description')) {
      draw(
        dialog.querySelector('[role="alert"]')?.textContent ?? '',
        dialog.querySelector('#share-email')?.value ?? '',
        dialog.querySelector('#share-own-name')?.value ?? '',
      );
    }
  }
  async function invite(address, ownName = '') {
    const submit = dialog.querySelector('#share-submit');
    if (!address.trim() || submit?.disabled) return;
    if (submit) submit.disabled = true;
    outcome = null;
    const email = address.trim().toLowerCase();
    const already = person => person && ['accepted', 'invited', 'pending'].includes(person.state);
    const toldAlready = person => {
      outcome = { email, message: p.shareAlreadyCategory(p.person(person?.name, email), person?.state ?? 'accepted') };
      draw();
      announce(outcome.message);
    };
    const listed = people?.find(person => person.email === email);
    if (sharedId() && already(listed)) return toldAlready(listed);
    if (ownName.trim()) {
      const problem = await account.setName(ownName);
      if (problem) return draw(problem, address, ownName);
    }
    try {
      const answer = sharedId() ? await shared.inviteToCategory(sharedId(), address) : (await shared.shareCategory(categoryId, { email: address }), undefined);
      // The board takes what sharing changed now, so the page shows the category as shared, with the people in it.
      sharedBehind = true;
      if (takeSharedLists()) renderApp();
      people = sharedId() ? await shared.categoryPeople(sharedId()).catch(() => null) : null;
      const person = people?.find(each => each.email === email);
      if (answer === 'already') return toldAlready(person);
      const message = person?.state === 'pending'
        ? (person.emailed ? t.shareInvitedEmailedCategory : t.shareInvitedPendingCategory)
        : answer === 'pending' ? t.shareInvitedPendingCategory : t.shareInvited;
      outcome = { email, message };
      draw();
      announce(message);
      if (people === null) void loadPeople();
    } catch (error) {
      draw(sharingError(error), address, ownName);
    }
  }
  // Taking someone off the category takes every list in it from them, so it is asked first, as for one list.
  function confirmRemovePerson(person, opener) {
    if (!person) return;
    const name = state.categories.find(each => each.id === categoryId)?.name ?? '';
    confirmOver(dialog, {
      id: 'category-share-remove', title: t.shareRemoveTitle, confirmLabel: t.shareRemove, opener,
      body: person.state === 'pending' ? p.shareCancelScope(person.email, name) : p.shareRemoveCategoryScope(p.person(person.name, person.email), name),
      onConfirm: () => void removePerson(person),
    });
  }
  function confirmStopSharing(opener) {
    const name = find()?.name ?? '';
    confirmOver(dialog, {
      id: 'category-share-stop', title: t.shareStopSharingTitle, confirmLabel: t.shareStopSharingConfirm, opener,
      body: p.shareStopSharingCategoryScope(name),
      onConfirm: () => void stopSharing(),
    });
  }
  async function stopSharing() {
    if (removing || !people?.length) return;
    removing = true;
    draw();
    const busyToast = { message: t.shareRemoving, spinner: true, kept: true };
    toasts.show(busyToast);
    try {
      for (const person of [...people]) {
        if (!sharedId()) break;
        if (person.state === 'removing') continue;
        await shared.removeFromCategory(sharedId(), person.id);
      }
      removing = false;
      sharedBehind = true;
      if (takeSharedLists()) renderApp();
      people = null;
      outcome = !sharedId() ? { email: '', message: t.shareRemovedLastCategory } : null;
      toasts.show({ message: !sharedId() ? t.shareRemovedLastCategory : t.shareRemovedCategory, wrap: true, timed: true });
      draw();
      void loadPeople();
    } catch (error) {
      removing = false;
      toasts.dismissEntry(busyToast);
      draw(sharingError(error));
    }
  }
  async function removePerson(person) {
    if (!person || removing) return;
    removing = true;
    draw();
    const busyToast = { message: t.shareRemoving, spinner: true, kept: true };
    toasts.show(busyToast);
    try {
      await shared.removeFromCategory(sharedId(), person.id);
      removing = false;
      sharedBehind = true;
      if (takeSharedLists()) renderApp();
      people = null;
      const message = !sharedId() ? t.shareRemovedLastCategory : t.shareRemovedCategory;
      outcome = !sharedId() ? { email: '', message } : null;
      toasts.show({ message, wrap: true, timed: true });
      announce(message);
      draw();
      void loadPeople();
    } catch (error) {
      removing = false;
      toasts.dismissEntry(busyToast);
      draw(sharingError(error));
    }
  }
  draw();
  void loadPeople();
}
// Delete for me, or for the category's owner Delete for everyone, which leaves the category in their Recently
// deleted as a category of their own. A category can hold more than Recently deleted has room for, so the owner is
// shown which lists would be gone for good before they confirm, and only those go.
function confirmLeaveCategory(categoryId, returnTo) {
  const category = state.categories.find(each => each.id === categoryId);
  if (!category || !shared) return;
  const owner = category.sharedCategory?.owner === account.id;
  /** What Delete for everyone would keep: null while it is read, and for someone leaving, not needed. */
  let plan = owner ? null : undefined;
  // Once told that their latest changes can't be sent, the person leaves without them when they confirm again.
  let dropUnsent = false;
  const here = () => dialog.open && Boolean(dialog.querySelector('#confirm-category-leave'));
  function draw(error = '') {
    openDialog(categoryLeaveHTML(category, owner, plan), returnTo);
    const alert = dialog.querySelector('[role="alert"]');
    if (error) { alert.hidden = false; alert.textContent = error; }
    const confirm = dialog.querySelector('#confirm-category-leave');
    confirm.onclick = async () => {
      if (confirm.disabled) return;
      confirm.disabled = true;
      try {
        if (owner) {
          await shared.deleteCategoryForEveryone(category.sharedCategoryId, { losing: plan.lost.map(list => list.id) });
          sharedBehind = true;
          takeSharedLists();
          closeDialog(true);
          renderApp();
          const message = p.categoryDeletedForEveryone(category.name, plan.kept.length > 0 || !plan.lost.length);
          toasts.show({ message, timed: true, wrap: true });
          announce(message);
        } else {
          await shared.leaveCategory(category.sharedCategoryId, { dropUnsent });
          sharedBehind = true;
          takeSharedLists();
          closeDialog(true);
          renderApp();
          confirmChange(t.categoryLeft);
        }
      } catch (error) {
        if (!here()) return;
        // Another list would go than the ones shown: nothing was deleted, and the page shows what stands now.
        if (error?.code === 'will-lose' && error.cause?.lost) plan = { kept: error.cause.kept, lost: error.cause.lost };
        if (error?.code === 'category-unsent-stuck') dropUnsent = true;
        draw(sharingError(error));
      }
    };
  }
  draw();
  if (owner) {
    void shared.categoryDeletePlan(category.sharedCategoryId).then(found => { plan = found; }, () => { plan = { kept: [], lost: [] }; })
      .then(() => { if (here()) draw(); });
  }
}
// The lists deleted in a shared category in the last 30 days: anyone in it restores one, and its owner deletes
// one forever.
function showCategoryDeleted(categoryId) {
  const find = () => state.categories.find(each => each.id === categoryId);
  const category = find();
  if (!category?.sharedCategoryId || !shared) return;
  const returnTo = menu?.trigger;
  const owner = category.sharedCategory.owner === account.id;
  let lists = null;
  const draw = (error = '') => {
    openDialog(categoryDeletedHTML(find() ?? category, lists, owner), returnTo);
    const alert = dialog.querySelector('[role="alert"]');
    if (error) { alert.hidden = false; alert.textContent = error; }
    for (const control of dialog.querySelectorAll('[data-restore-list], [data-purge-list]')) {
      control.onclick = () => {
        const id = control.dataset.restoreList ?? control.dataset.purgeList;
        const name = lists.find(each => each.id === id)?.name ?? '';
        if (control.dataset.restoreList) return void act(id, name);
        // Deleting for good can't be undone, and the list goes for everyone in the category, so it is asked first.
        confirmOver(dialog, {
          id: 'category-purge', title: p.deleteForeverTitle(name), confirmLabel: t.deleteForever, opener: control,
          body: p.categoryPurgeBody(category.name), onConfirm: () => void act(id, name),
        });
      };
      const act = async (id, name) => {
        control.disabled = true;
        try {
          if (control.dataset.restoreList) await shared.restoreCategoryList(category.sharedCategoryId, id);
          else await shared.purgeCategoryList(category.sharedCategoryId, id);
          lists = lists.filter(each => each.id !== id);
          draw();
          announce(control.dataset.restoreList ? p.categoryRestored(name) : p.categoryPurged(name));
        } catch (failure) {
          draw(sharingError(failure));
        }
      };
    }
  };
  draw();
  void shared.deletedCategoryLists(category.sharedCategoryId).then(found => { lists = found; }, () => { lists = []; }).then(() => {
    if (dialog.open && dialog.querySelector('.share-people')) draw();
  });
}
// The Share list page: sharing a list of the person's own, inviting someone to one they own, and for a list
// shared with them, who shared it.
function showShare(listId, trigger = null) {
  const category = current();
  const find = () => state.categories.flatMap(each => each.lists).find(list => list.id === listId);
  const list = category?.lists.find(each => each.id === listId);
  if (!list || !shared || list.unavailable) return;
  const returnTo = menu?.trigger || trigger;
  let sharedId = list.sharedId ?? null;
  let people = null;
  let removing = false;
  const owner = () => !sharedId || find()?.shared?.owner === account.id || !find()?.shared;
  // What the list's owner is called, read once the page is open.
  let ownerName = '';
  // What the last invite did, shown on the page with the person's row picked out, until the next one or an error.
  let outcome = null;
  function draw(error = '', email = '', ownName = '') {
    const shown = find() ?? list;
    if (error) outcome = null;
    const isShared = Boolean(sharedId);
    openDialog(shareDialogHTML({
      list: shown, shared: isShared, owner: owner(), people, from: p.person(ownerName, shown.shared?.email),
      handedOver: Boolean(shown.shared?.handedOver), notice: outcome?.message ?? '', highlight: outcome?.email ?? '',
      // Someone without a name can give one as they share: the invite then says who it is from.
      askName: Boolean(account.setName) && !account.name,
      removing,
    }), returnTo);
    const alert = dialog.querySelector('[role="alert"]');
    const input = dialog.querySelector('#share-email');
    const nameInput = dialog.querySelector('#share-own-name');
    const submit = dialog.querySelector('#share-submit');
    if (alert && error) { alert.hidden = false; alert.textContent = error; }
    if (nameInput) nameInput.value = ownName;
    if (input) {
      input.value = email;
      if (!isShared || error) input.focus({ preventScroll: true });
      if (isShared && submit) {
        const syncSubmit = () => { submit.disabled = !input.value.trim(); };
        syncSubmit();
        input.addEventListener('input', syncSubmit);
      }
    }
    const form = dialog.querySelector('form');
    if (form) form.onsubmit = event => { event.preventDefault(); void invite(input.value, nameInput?.value ?? ''); };
    const leave = dialog.querySelector('#share-leave');
    if (leave) leave.onclick = () => confirmLeaveList(listId);
    const stop = dialog.querySelector('#share-stop');
    if (stop) stop.onclick = () => confirmStopSharing(stop);
    for (const control of dialog.querySelectorAll('[data-remove-person]')) {
      control.onclick = () => confirmRemove(people.find(person => person.id === control.dataset.removePerson), control);
    }
  }
  // Takes someone off the list, which changes its key. When that can't be done now it waits, and they show as
  // being removed.
  function confirmRemove(person, opener) {
    if (!person) return;
    const name = (find() ?? list).name;
    confirmOver(dialog, {
      id: 'list-share-remove', title: t.shareRemoveTitle, confirmLabel: t.shareRemove, opener,
      body: person.state === 'pending' ? p.shareCancelScope(person.email, name) : p.shareRemoveScope(p.person(person.name, person.email), name),
      onConfirm: () => void removePerson(person),
    });
  }
  function confirmStopSharing(opener) {
    const name = (find() ?? list).name;
    confirmOver(dialog, {
      id: 'list-share-stop', title: t.shareStopSharingTitle, confirmLabel: t.shareStopSharingConfirm, opener,
      body: p.shareStopSharingListScope(name),
      onConfirm: () => void stopSharing(),
    });
  }
  async function stopSharing() {
    if (removing || !people?.length) return;
    removing = true;
    draw();
    const busyToast = { message: t.shareRemoving, spinner: true, kept: true };
    toasts.show(busyToast);
    try {
      let own = false;
      for (const person of [...people]) {
        if (!sharedId) break;
        if (person.state === 'removing') continue;
        const done = await shared.remove(sharedId, person.id);
        if (done && !shared.pins(sharedId)) {
          sharedId = null;
          own = true;
          break;
        }
      }
      removing = false;
      const message = own ? t.shareRemovedLast : t.shareRemoved;
      people = null;
      outcome = own ? { email: '', message } : null;
      if (dialog.open) draw();
      announce(message);
      toasts.show({ message, wrap: true, timed: true });
      void loadPeople();
    } catch (error) {
      removing = false;
      toasts.dismissEntry(busyToast);
      draw(sharingError(error));
    }
  }
  async function removePerson(person) {
    if (!person || removing) return;
    removing = true;
    draw();
    const busyToast = { message: t.shareRemoving, spinner: true, kept: true };
    toasts.show(busyToast);
    try {
      const done = await shared.remove(sharedId, person.id);
      // With the last person gone the list is this person's own again, and the screen is the one for sharing it.
      const own = done && !shared.pins(sharedId);
      if (own) sharedId = null;
      const message = own ? t.shareRemovedLast : done ? t.shareRemoved : t.shareRemoveWaits;
      removing = false;
      people = null;
      outcome = own ? { email: '', message } : null;
      if (dialog.open) draw();
      announce(message);
      toasts.show({ message, wrap: true, timed: true });
      void loadPeople();
    } catch (error) {
      removing = false;
      toasts.dismissEntry(busyToast);
      draw(sharingError(error));
    }
  }
  async function loadPeople() {
    if (!sharedId || !owner()) return;
    try { people = await shared.people(sharedId); } catch { people = []; }
    const input = dialog.querySelector('#share-email');
    if (dialog.open && dialog.querySelector('.share-people')) {
      draw(dialog.querySelector('[role="alert"]')?.textContent ?? '', input?.value ?? '', dialog.querySelector('#share-own-name')?.value ?? '');
    }
  }
  async function invite(address, ownName = '') {
    const submit = dialog.querySelector('#share-submit');
    if (!address.trim() || submit.disabled) return;
    submit.disabled = true;
    outcome = null;
    const email = address.trim().toLowerCase();
    // Someone already on the list, or already invited, is not invited again: the page says so and shows their row.
    const already = person => person && ['accepted', 'invited', 'pending'].includes(person.state);
    const toldAlready = person => {
      outcome = { email, message: p.shareAlready(p.person(person?.name, email), person?.state ?? 'accepted') };
      draw();
      announce(outcome.message);
    };
    const listed = people?.find(person => person.email === email);
    if (sharedId && already(listed)) return toldAlready(listed);
    // The name goes first, so the invite and its email carry it.
    if (ownName.trim()) {
      const problem = await account.setName(ownName);
      if (problem) return draw(problem, address, ownName);
    }
    // A list that was taken back while this screen was open is shared anew.
    if (sharedId && !shared.pins(sharedId)) sharedId = null;
    try {
      // A list of the person's own becomes a shared one only when the invite goes through: an address nobody
      // uses Noticas with leaves it as it was.
      let result;
      if (sharedId) result = await shared.invite(sharedId, address);
      else sharedId = await shared.share(listId, { email: address });
      // Someone who is not on Noticas yet is invited all the same, and the screen says what that means.
      people = await shared.people(sharedId).catch(() => null);
      const person = people?.find(each => each.email === email);
      if (result === 'already') return toldAlready(person);
      const message = person?.state !== 'pending' ? t.shareInvited : person.emailed ? t.shareInvitedEmailed : t.shareInvitedPending;
      outcome = { email, message };
      draw();
      announce(message);
      return;
    } catch (error) {
      people = sharedId ? people : null;
      draw(sharingError(error), address, ownName);
    }
    void loadPeople();
  }
  draw();
  void loadPeople();
  // A list that is someone else's says who owns it by name too, once the server has told it.
  const sharer = find()?.shared;
  if (sharedId && !owner() && sharer) {
    void shared.names(sharedId).then(called => {
      ownerName = called.get(sharer.owner) ?? '';
      const line = dialog.open ? dialog.querySelector('#share-from') : null;
      if (line && ownerName) line.textContent = p.sharedFrom(p.person(ownerName, sharer.email), Boolean(find()?.shared?.handedOver ?? sharer.handedOver));
    });
  }
}
// Asks before a shared list this person owns is deleted for everyone on it.
function confirmDeleteForEveryone(list, sharedId, returnTo) {
  openDialog(shareDeleteHTML(list), returnTo);
  const confirm = dialog.querySelector('#confirm-share-delete');
  confirm.onclick = async () => {
    if (confirm.disabled) return;
    confirm.disabled = true;
    try {
      // The list goes to this person's Recently deleted, unless this device couldn't read it.
      const message = await shared.deleteForEveryone(sharedId) ? t.sharedDeletedKept : t.sharedDeleted;
      closeDialog(true);
      toasts.show({ message, timed: true, wrap: true });
      announce(message);
    } catch (error) {
      confirm.disabled = false;
      const alert = dialog.querySelector('[role="alert"]');
      alert.hidden = false;
      alert.textContent = sharingError(error);
    }
  };
}
// Deletes a shared list its owner no longer wants. They choose: for themself alone, by asking someone on it to
// take it over, the one longest on it picked to start with, so that it goes from their board once that person says
// yes; or for everyone. While a request waits, the screen says whom for and until when, and can cancel it. When
// nobody can take the list, only deleting it for everyone is offered.
function confirmDeleteOwnedList(list) {
  const { sharedId } = list;
  const returnTo = menu?.trigger;
  /** Who can be asked: undefined until the server has said. And the request waiting, if there is one. */
  let heirs;
  let request = null;
  const here = () => dialog.open && Boolean(dialog.querySelector('#list-delete-everyone'));
  const fail = error => {
    const alert = dialog.querySelector('[role="alert"]');
    alert.hidden = false;
    alert.textContent = sharingError(error);
  };
  function draw(error = '') {
    openDialog(listDeleteOwnedHTML(list, { heirs, request, error }), returnTo);
    dialog.querySelector('#list-delete-everyone').onclick = () => confirmDeleteForEveryone(list, sharedId, returnTo);
    const confirm = dialog.querySelector('#confirm-list-hand-over');
    if (confirm) confirm.onclick = async () => {
      if (confirm.disabled) return;
      const picked = dialog.querySelector('input[name="list-heir"]:checked')?.value;
      const to = heirs.find(each => each.id === picked);
      if (!to) return;
      confirm.disabled = true;
      try {
        await shared.askToTakeOver(sharedId, to.id);
        const message = p.listHandOverAsked(p.person(to.name, to.email));
        closeDialog(true);
        toasts.show({ message, wrap: true, timed: true });
        announce(message);
      } catch (error) {
        if (!here()) return;
        // Someone may have left or stopped being able to edit: the screen says who can be asked before it is tried again.
        if (['heir-changed', 'no-heir'].includes(error?.code)) return void load(sharingError(error));
        confirm.disabled = false;
        fail(error);
      }
    };
    const cancel = dialog.querySelector('#list-hand-over-cancel');
    if (cancel) cancel.onclick = async () => {
      if (cancel.disabled) return;
      cancel.disabled = true;
      try {
        await shared.withdrawHandover(sharedId);
        if (!here()) return;
        request = null;
        announce(t.listHandOverWithdrawn);
        void load();
      } catch (error) {
        if (!here()) return;
        cancel.disabled = false;
        fail(error);
      }
    };
  }
  async function load(error = '') {
    let failure = error;
    const [found, asked] = await Promise.allSettled([shared.heirs(sharedId), shared.handoverRequest(sharedId)]);
    heirs = found.status === 'fulfilled' ? found.value : undefined;
    if (found.status === 'rejected') failure ||= sharingError(found.reason);
    request = asked.status === 'fulfilled' ? asked.value : null;
    if (here()) draw(failure);
  }
  draw();
  void load();
}
// Deletes a list someone else shared with this person, for them alone: they leave it, and everyone else keeps it.
function confirmLeaveList(listId) {
  const list = state.categories.flatMap(category => category.lists).find(each => each.id === listId);
  if (!list?.sharedId || !shared) return;
  if (list.shared?.owner === account.id) return confirmDeleteOwnedList(list);
  const returnTo = menu?.trigger;
  openDialog(listLeaveHTML(list), returnTo);
  const confirm = dialog.querySelector('#confirm-list-leave');
  // Once told that their latest changes can't be sent, the person leaves without them when they confirm again.
  let dropUnsent = false;
  confirm.onclick = async () => {
    if (confirm.disabled) return;
    confirm.disabled = true;
    try {
      await shared.leave(list.sharedId, { dropUnsent });
      closeDialog(true);
      toasts.show({ message: t.sharedLeft, wrap: true, timed: true });
      announce(t.sharedLeft);
    } catch (error) {
      confirm.disabled = false;
      if (/** @type {any} */ (error)?.code === 'unsent-stuck') dropUnsent = true;
      const alert = dialog.querySelector('[role="alert"]');
      alert.hidden = false;
      alert.textContent = sharingError(error);
    }
  };
}
// Deletes a category that holds shared lists. A shared list isn't this person's alone, so it can't go to the trash
// with the category: they first say what happens to each one (category-delete.js), and the category is deleted, by
// `remove`, only once every answer has gone through. Undo then brings it back with its own lists alone. A category
// whose one list is shared asks as deleting that list alone does, with moving it as one more answer.
function confirmDeleteSharedCategory(categoryId, returnTo, remove) {
  // The board as it is now, with what a shared list did meanwhile.
  const board = () => { takeSharedLists(); return state; };
  const category = () => board().categories.find(each => each.id === categoryId);
  const entries = () => sharedListChoices(board(), categoryId, account.id);
  const act = action => dispatch(action, { render: false });
  /** Who each list this account owns would be asked to take it over, by shared list ID, as categoryHandOverScope takes it. */
  const heirs = new Map();
  // The lists whose person has been told that their latest changes can't be sent: deleting again leaves without them.
  const dropUnsent = new Set();
  const stuck = failed => { if (failed?.error?.code === 'unsent-stuck') dropUnsent.add(failed.list.sharedId); };
  const loadHeir = (sharedId, then) => {
    if (heirs.has(sharedId)) return;
    heirs.set(sharedId, undefined);
    void shared.heir(sharedId).then(heir => heirs.set(sharedId, heir), () => heirs.set(sharedId, { failed: true })).then(then);
  };
  const failureMessage = (failed, picks) => failed.error?.code === 'category-full'
    ? p.categoryDeleteNoRoom(board().categories.find(each => each.id === picks[failed.list.id]?.to)?.name ?? '')
    : sharingError(failed.error);
  const start = category();
  if (!start) return;
  if (start.lists.length === 1) return confirmDeleteOnlySharedList();

  const picks = {};
  for (const { list, initial, targets } of entries()) {
    if (initial) picks[list.id] = initial === 'move' ? { choice: 'move', to: targets[0].id } : { choice: initial };
  }
  let failure = null;
  let error = '';
  let busy = false;
  const here = () => dialog.open && Boolean(dialog.querySelector('.category-shared'));
  function draw() {
    const now = category();
    if (!now) return void (here() && closeDialog(true));
    const own = now.lists.filter(list => !isSharedList(list));
    const scroll = here() ? dialog.querySelector('.compact-dialog-body').scrollTop : 0;
    openDialog(categoryDeleteSharedHTML({ category: now, entries: entries(), picks, heirs, own: { lists: own.length, items: itemCounts(own) }, failure, error }), returnTo);
    dialog.querySelector('.compact-dialog-body').scrollTop = scroll;
    const form = dialog.querySelector('form');
    // What is picked is kept as it changes, so it survives the screen being drawn again.
    form.onchange = ({ target }) => {
      const field = target.closest('.category-shared');
      if (!field) return;
      const to = field.querySelector('select');
      if (target === to) field.querySelector('input[value="move"]').checked = true;
      const choice = field.querySelector('input[type="radio"]:checked')?.value;
      if (choice) picks[field.dataset.list] = choice === 'move' ? { choice, to: to.value } : { choice };
    };
    form.onsubmit = event => { event.preventDefault(); void confirm(); };
    for (const entry of entries()) {
      if (entry.choices.includes('hand-over')) loadHeir(entry.list.sharedId, () => showHeir(entry));
    }
  }
  // Who a list would be asked of arrives after the screen: it is written into the screen where it stands.
  function showHeir({ list, initial, targets }) {
    const heir = heirs.get(list.sharedId);
    const input = here() && dialog.querySelector(`.category-shared[data-list="${CSS.escape(list.id)}"] input[value="hand-over"]`);
    if (!input) return;
    const able = Boolean(heir) && !heir.failed;
    input.disabled = !able;
    input.closest('label').querySelector('small').textContent = categoryHandOverScope(heir?.failed ? undefined : heir, heir?.failed, targets[0]);
    if (able && !initial && !picks[list.id]) {
      input.checked = true;
      picks[list.id] = { choice: 'hand-over' };
    }
    if (!able && picks[list.id]?.choice === 'hand-over') {
      input.checked = false;
      delete picks[list.id];
    }
  }
  async function confirm() {
    if (busy) return;
    const now = entries();
    const unanswered = now.find(({ list }) => {
      const pick = picks[list.id];
      if (pick?.choice !== 'hand-over') return !pick;
      const heir = heirs.get(list.sharedId);
      return !heir || heir.failed;
    });
    failure = null;
    error = '';
    if (unanswered) {
      error = t.categoryDeleteChoose;
      return draw();
    }
    // A list to be handed over waits in the category shown once this one is gone, and its owner can move it from there.
    for (const { list, targets } of now) {
      if (picks[list.id].choice === 'hand-over') Object.assign(picks[list.id], { heir: heirs.get(list.sharedId).id, to: targets[0].id });
    }
    const full = moveWithoutRoom(board(), categoryId, picks);
    if (full) {
      const list = now.find(each => ['move', 'hand-over'].includes(picks[each.list.id].choice) && picks[each.list.id].to === full.to).list;
      failure = { listId: list.id, message: p.categoryDeleteNoRoom(full.category?.name ?? '') };
      error = `${p.categoryDeleteFailed(list.name, 'move')} ${t.categoryDeleteStillHere}`;
      return draw();
    }
    busy = true;
    const button = dialog.querySelector('#confirm-delete');
    button.disabled = true;
    const name = category()?.name ?? '';
    const result = await clearSharedLists({ board, act, shared, categoryId, picks, dropUnsent });
    stuck(result.failed);
    busy = false;
    if (result.ready) return remove(p.deletedCategoryShared(name));
    if (result.failed) {
      const { list, choice, error: problem } = result.failed;
      // Someone else may be the one to ask by now, or nobody: the screen asks the server again before it is tried again.
      if (['heir-changed', 'no-heir'].includes(problem?.code)) heirs.delete(list.sharedId);
      failure = { listId: list.id, message: failureMessage(result.failed, picks) };
      error = `${p.categoryDeleteFailed(list.name, choice)} ${t.categoryDeleteStillHere}`;
      announce(error);
    } else error = t.categoryDeleteChoose;
    // The lists dealt with are gone from the screen, and what is left is asked about again.
    if (here()) draw();
  }
  draw();

  // The one list in the category, which is shared.
  function confirmDeleteOnlySharedList() {
    const entry = entries()[0];
    const { list } = entry;
    const ours = () => dialog.open && Boolean(dialog.querySelector('[data-category-choice]'));
    function drawOnly(problem = '') {
      const now = category();
      if (!now) return void (ours() && closeDialog(true));
      const known = heirs.get(list.sharedId);
      openDialog(categoryDeleteOnlyHTML({ category: now, entry, heir: known?.failed ? undefined : known, failed: Boolean(known?.failed), error: problem }), returnTo);
      for (const choice of dialog.querySelectorAll('[data-category-choice]')) {
        choice.onclick = () => choice.dataset.categoryChoice === 'everyone' ? confirmForEveryone()
          : run(choice, choice.dataset.categoryChoice === 'move' ? { choice: 'move', to: entry.targets[0].id }
            : choice.dataset.categoryChoice === 'leave' ? { choice: 'leave' } : { choice: 'hand-over', to: entry.targets[0].id, heir: heirs.get(list.sharedId).id });
      }
    }
    async function run(control, pick, onFailure = drawOnly) {
      if (control.disabled) return;
      control.disabled = true;
      const name = category()?.name ?? '';
      const result = await clearSharedLists({ board, act, shared, categoryId, picks: { [list.id]: pick }, dropUnsent });
      stuck(result.failed);
      if (result.ready) return remove(p.deletedCategoryShared(name));
      control.disabled = false;
      const problem = result.failed ? `${p.categoryDeleteFailed(list.name, pick.choice)} ${failureMessage(result.failed, { [list.id]: pick })}` : t.categoryDeleteChoose;
      if (['heir-changed', 'no-heir'].includes(result.failed?.error?.code)) {
        heirs.delete(list.sharedId);
        loadHeir(list.sharedId, () => { if (ours()) drawOnly(problem); });
        return;
      }
      onFailure(problem);
    }
    // As when the list alone is deleted, deleting it for everyone asks once more.
    function confirmForEveryone() {
      openDialog(shareDeleteHTML(list), returnTo);
      const control = dialog.querySelector('#confirm-share-delete');
      control.onclick = () => run(control, { choice: 'everyone' }, problem => {
        const alert = dialog.querySelector('[role="alert"]');
        alert.hidden = false;
        alert.textContent = problem;
      });
    }
    drawOnly();
    if (entry.choices.includes('hand-over')) {
      loadHeir(list.sharedId, () => { if (ours()) drawOnly(); });
    }
  }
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
    if (!shared.saved(state)) persist();
    return shared.saved(state);
  };
  const POLL_CONNECTED_MS = 180_000;
  const POLL_DISCONNECTED_BACKOFF_MS = [20_000, 40_000, 60_000, 120_000];
  let pollTimer = null;
  let disconnectedPollStep = 0;
  let workspaceClosed = false;
  const syncAuthRefresh = () => {
    const auth = account.client?.auth;
    if (!auth) return;
    if (workspaceClosed || document.hidden || !navigator.onLine) {
      if (typeof auth.stopAutoRefresh === 'function') void auth.stopAutoRefresh();
    } else if (typeof auth.startAutoRefresh === 'function') {
      void auth.startAutoRefresh();
    }
  };
  const schedulePoll = () => {
    clearTimeout(pollTimer);
    pollTimer = null;
    if (workspaceClosed || document.hidden || !navigator.onLine) return;
    // Keep a relaxed 3 min safety-net poll while Realtime is live, backing off 20s -> 120s when it is not.
    const interval = realtime?.connected
      ? POLL_CONNECTED_MS
      : POLL_DISCONNECTED_BACKOFF_MS[Math.min(disconnectedPollStep, POLL_DISCONNECTED_BACKOFF_MS.length - 1)];
    pollTimer = setTimeout(() => {
      pollTimer = null;
      if (workspaceClosed || document.hidden || !navigator.onLine) return;
      if (!realtime?.connected && disconnectedPollStep < POLL_DISCONNECTED_BACKOFF_MS.length - 1) {
        disconnectedPollStep++;
      }
      sync.wake();
      schedulePoll();
    }, interval);
  };
  const realtime = createRealtimeWake({
    client: account.client,
    owner: account.id,
    wake: delay => sync.wake(delay),
    syncedRevision: () => sync.syncedRevision,
    isHidden: () => document.hidden,
    onConnectedChange: connected => {
      if (connected) disconnectedPollStep = 0;
      schedulePoll();
    },
  });
  // Reminders belong to the account, so a signed-out device stops showing them.
  account.closeWorkspace = () => {
    workspaceClosed = true;
    saveOpenEdits();
    clearTimeout(pollTimer);
    pollTimer = null;
    syncAuthRefresh();
    realtime.stop();
    sync.stop();
    shared.stop();
    android?.scheduleReminders([]);
    android?.setShareTargets([]);
    void reminderPush?.stop();
  };
  account.beforeSignOut = () => reminderPush?.stop();
  sync.start();
  realtime.start();
  syncAuthRefresh();
  schedulePoll();
  appStarted = true;
  if (shared.behind || state !== shared.board()) sharedListsChanged();
  startSharing();
  android?.readyForRefresh((x, y) => {
    if (!canApplySync() || searchScreen.open || (window.visualViewport?.scale ?? 1) !== 1) return false;
    const target = document.elementFromPoint(x, y);
    if (!target?.closest('#app') || target.closest('textarea,input:not([type="checkbox"]),[contenteditable]')) return false;
    return (target.closest('.list-body')?.scrollTop ?? 0) < 1;
  }, refreshAndroidWorkspace);
  for (const event of ['online', 'offline']) window.addEventListener(event, () => {
    refreshSyncStatus();
    syncAuthRefresh();
    if (navigator.onLine) {
      disconnectedPollStep = 0;
      sync.wake();
    }
    schedulePoll();
  });
  // Back online, images added here go up and those not yet on this device come down.
  window.addEventListener('online', () => {
    void images.upload();
    imageViews.refresh();
  });
  void images.upload();
  for (const modal of [dialog, categoryManager]) modal.addEventListener('close', () => sync.wake());
  document.addEventListener('visibilitychange', () => {
    realtime.setVisible(!document.hidden);
    syncAuthRefresh();
    if (document.hidden) {
      schedulePoll();
      return;
    }
    disconnectedPollStep = 0;
    schedulePoll();
    if (!sync.hasPendingChanges && sync.lastCheckedAt && Date.now() - sync.lastCheckedAt < RESUME_SYNC_COOLDOWN_MS) return;
    sync.wake();
  });
  for (const type of ['pointerdown', 'wheel', 'touchmove', 'keydown']) {
    window.addEventListener(type, () => { lastInteraction = performance.now(); }, { capture: true, passive: true });
  }
  void checkRecoveryReminder({ client: account.client, owner: account.id }).then(due => {
    showingRecoveryReminder = due;
    recoveryReminderChecked = true;
    refreshRecoveryReminder();
    refreshSoundPrompt();
      refreshWhatsNewNotice();
    refreshNotificationPrompt();
  });
}

if (android) window.noticasBack = () => {
  if (closeImageSourceMenu() || closeImageEditor() || closeImageViewer()) return true;
  if (reminderPickerOpen()) closeReminderPicker();
  else if (dragController?.isDragging()) dragController.cancel();
  else if (categoryManagerDrag?.isDragging()) categoryManagerDrag.cancel();
  else if (listReorderDrag?.isDragging()) listReorderDrag.cancel();
  else if (dialog.open) {
    if (!goBackInDialog()) dismissDialog();
  } else if (categoryManager.open) {
    if (categoryManagerFromSettings()) returnToSettingsFromCategoryManager();
    else closeCategoryManager();
  }
  else if (menu) closeMenu();
  else if (activeNote) activeNote.close();
  else if (activeTaskScreen) activeTaskScreen.back();
  else if (activeInlineEdit) activeInlineEdit({ focus: true });
  else return taskSearch.close();
  return true;
};

startReminderAlerts({
  schedule: android?.scheduleReminders, due: () => { refreshReminderChips(app); markOverdueReminders(); },
  pushDelivers: () => Boolean(reminderPush?.receiving), open: showNotifiedTask,
});
// The service worker names a tapped reminder's task in the address of a window it opens, and tells an open one.
function receiveNotifiedTask() {
  const id = /^#task=([A-Za-z0-9-]{1,80})$/.exec(window.location?.hash ?? '')?.[1];
  if (!id) return;
  const url = new URL(window.location.href);
  url.hash = '';
  window.history.replaceState(window.history.state, '', url);
  showNotifiedTask(id);
}
// Done and Later pressed on reminders' notifications, on Android or in a browser, possibly while Noticas was closed. Each applies only to
// the reminder its notification showed: a task since completed, deleted or given another reminder, here or on another
// device, is left as it is. Returns the keys of those dealt with; the rest wait while an edit can't be closed.
function applyReminderActions(actions) {
  const handled = [];
  for (const action of actions) {
    if (typeof action?.key !== 'string') continue;
    const found = typeof action.task === 'string' ? locateTask(action.task) : null;
    const reminder = found && !found.task.done ? found.task.reminder : null;
    if (!reminder || reminder.date !== action.date || (reminder.time ?? '') !== (action.time ?? '')) {
      handled.push(action.key);
      continue;
    }
    if (activeInlineEdit?.() === false) continue;
    const where = { categoryId: found.category.id, listId: found.list.id, taskId: found.task.id };
    if (action.type === 'done') dispatch({ type: isNote(found.task) ? 'task.reminder-done' : 'task.toggle', ...where, ...(Number.isSafeInteger(action.at) ? { now: action.at } : {}) });
    else if (action.type === 'later' && isReminderDate(action.laterDate) && isReminderTime(action.laterTime)) {
      dispatch({ type: 'task.later', ...where, date: action.laterDate, time: action.laterTime });
    }
    handled.push(action.key);
  }
  return handled;
}
if (android) {
  android.onOpenTask(showNotifiedTask);
  android.onReminderActions(applyReminderActions);
}
else {
  receiveNotifiedTask();
  window.addEventListener('hashchange', receiveNotifiedTask);
  const takeNotifiedActions = () => takeReminderActions(applyReminderActions);
  takeNotifiedActions();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) takeNotifiedActions(); });
  globalThis.navigator?.serviceWorker?.addEventListener('message', ({ data }) => {
    if (data?.type === 'noticas-open-task' && typeof data.taskId === 'string') showNotifiedTask(data.taskId);
    if (data?.type === 'noticas-reminder-actions') takeNotifiedActions();
  });
}
updateReminderAlerts(state);
updateShareTargets(state);

android?.readyForShares(showSharedTask);
if (!android && account.id && 'caches' in window && 'locks' in navigator) {
  const receiveShare = () => receiveWebShare(showSharedTask, () => {
    const message = 'Share unavailable. Share the text or link again to add it to Noticas.';
    toasts.show({ message, wrap: true, timed: true });
    announce(message);
  });
  window.addEventListener('hashchange', receiveShare);
  receiveShare();
}

// Android passes the list a share was sent to when it is picked from the share sheet's list shortcuts, and the
// pictures shared, which the new task or note holds.
function showSharedTask(text, finishShare, { listId: pickedListId, images: files = [] } = {}) {
  const activeDialog = [dialog, categoryManager, taskScreen, searchScreen].find(surface => surface.open);
  if (activeDialog) {
    activeDialog.addEventListener('close', () => showSharedTask(text, finishShare, { listId: pickedListId, images: files }), { once: true });
    return;
  }
  activeInlineEdit?.();
  // Shared text goes to the list it was shared to, the last list a share was saved to, the list on screen, or the
  // first category with a list.
  const listId = shareListId(state.categories, recentShareLists(), pickedListId);
  const destination = state.categories.find(category => category.lists.some(list => list.id === listId))
    ?? (current()?.lists.length ? current() : state.categories.find(category => category.lists.length));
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

// Shares with no list picked go to the list shared to most recently. Android's share sheet offers those lists, then
// the first lists of each category.
function recentShareLists() {
  try {
    const recent = JSON.parse(storage.getItem('noticas.share-lists'));
    return Array.isArray(recent) ? recent.filter(id => typeof id === 'string') : [];
  } catch { return []; }
}
function rememberShareList(listId) {
  const recent = [listId, ...recentShareLists().filter(id => id !== listId)].slice(0, 8);
  try { storage.setItem('noticas.share-lists', JSON.stringify(recent)); } catch { /* Keep the previous order. */ }
  updateShareTargets(state);
}
// The kind last saved to each list, which the next new item in that list starts as, on this device. What is shared from
// other apps keeps its own: saving links as notes says nothing about what is typed here.
const SHARE_KIND = 'noticas.share-kind';
const addKindKey = listId => `noticas.add-kind.${listId}`;
function lastKind(key) {
  try {
    return storage.getItem(key) === 'note' ? 'note' : 'task';
  } catch { return 'task'; }
}
function rememberKind(key, kind) {
  if (lastKind(key) === kind) return;
  try { storage.setItem(key, kind); } catch { /* Keep the previous kind. */ }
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
