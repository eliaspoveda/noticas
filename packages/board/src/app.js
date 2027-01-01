import {
  IMAGE_QUOTA_BYTES, createImageFiles, createRealtimeWake, createSharedLists, createSync, deviceKey,
  isArchivedCategory, isArchivedList, isSharedCategory, load, shownLists,
} from './core.js';
import { createRecordStore } from './list-records.js';
import { ensureAccountKeyPairs } from './account-keys.js';
import { copy as t, phrases as p } from './text.js';
import { COMPLETED_BATCH, categoryPanelHTML, firstTaskHint, listHTML, workspaceHTML } from './view.js';
import { handlePopoverMenuKey, positionFullScreenDialog } from './dialogs.js';
import { createUndoHistory } from './undo-history.js';
import { createTaskSearch } from './task-search.js';
import { attachBoardNavigation, attachListNavigation } from './list-navigation.js';
import { attachPullToRefresh } from './pull-to-refresh.js';
import {
  captureListScroll, observeHoverScrollbars, observeListPadding, prepareCompletedToggle, restoreListScroll,
  syncCompletedToggle, updateBoardScroll, updateListScroll,
} from './list-scroll.js';
import { attachCategoryBar } from './category-bar.js';
import { attachListDrag, attachTabDrag } from './drag.js';
import { stripRunsDown } from './drag-input.js';
import { attachTaskDrag } from './task-drag.js';
import { attachTooltips } from './tooltips.js';
import { focusQuietly, keyboardFocus } from './focus.js';
import { playSound, primeSounds } from './sounds.js';
import { reduce } from './board-motion.js';
import { createCategoryFade } from './category-fade.js';
import { closestTo, find, findAll, part } from './dom.js';
import { boardDiff, workspaceChanges } from './sync-changes.js';
import { animateSyncChanges, captureSyncLayout } from './sync-motion.js';
import { account } from './account.js';
import { isAndroid, phoneLayout } from './platform.js';
import { updateSettingsTheme } from './settings.js';
import { applyCategoryListWidth, selectListWidth } from './list-width.js';
import { createToasts } from './toasts.js';
import { closeReminderPicker, reminderPickerOpen, setReminderPickerHaptics } from './reminder-picker.js';
import { updateReminderAlerts } from './reminder-alerts.js';
import { createReminderPush, webPushSupported } from './reminder-push.js';
import { createImageLibrary, recoveryImages } from './image-library.js';
import { closeImageSourceMenu, closeImageViewer, showImages } from './image-views.js';
import { closeImageEditor } from './image-editor.js';
import { pulseElement, revealScreen } from './motion.js';
import { watchPointerTypes } from './mouse-hover.js';
import { createBoardStore, createWorkspacePersistence } from './board-store.js';
import { createHapticsAndFab } from './haptics-and-fab.js';
import { createOverlayHistory } from './overlay-history.js';
import { createBoardSelection } from './board-selection.js';
import { createRemindersAndSharesBridge } from './reminders-and-shares-bridge.js';
import { createShareInvitesController } from './share-invites-controller.js';
import { createShareDialogsController } from './share-dialogs-controller.js';
import { createBoardBanners } from './board-banners.js';
import { createBoardDispatcher } from './board-dispatch.js';
import { createBoardMenus } from './board-menus.js';
import { ARCHIVED_ARRIVAL_KEY, createCategoryAndListOps } from './category-and-list-ops.js';
import { createTaskAndNoteOps } from './task-and-note-ops.js';
import { createCategoryManagerController } from './category-manager-controller.js';
import { createSettingsController } from './settings-controller.js';
import { createWelcomeFlow } from './welcome.js';

/**
 * @typedef {import('./board-store.js').Category} Category
 * @typedef {import('./board-store.js').List} List
 * @typedef {import('./board-store.js').RenderOptions} RenderOptions
 * @typedef {import('./board-store.js').SharedLists} SharedLists
 * @typedef {import('./board-store.js').Workspace} Workspace
 * @typedef {import('./sounds.js').SoundName} SoundName
 */

// The Android app draws its own board, so no page here runs inside it.
const android = /** @type {import('./platform.js').AndroidPlatform | null} */ (null);
const RESUME_SYNC_COOLDOWN_MS = 2_000;

/** @type {Storage} */
let storage;
try { storage = window.localStorage; } catch {
  // Only what the board uses: it says it can't save, and works until the page closes.
  storage = /** @type {Storage} */ (/** @type {unknown} */ ({ getItem() { throw new Error(); }, setItem() {}, removeItem() {} }));
}
const listPreferencePrefix = account.id ? `noticas.account.${account.id}.active-list.` : 'noticas.active-list.';
const narrow = matchMedia(phoneLayout);
watchPointerTypes();
primeSounds();

const app = part(document, '#app');
const hideTooltip = attachTooltips();
const notification = part(document, '#toast');
/** @type {HTMLDialogElement} */
const dialog = part(document, '#editor');
/** @type {HTMLDialogElement} */
const categoryManager = part(document, '#category-manager');
/** @type {HTMLDialogElement} */
const taskScreen = part(document, '#task-screen');
/** @type {HTMLDialogElement} */
const searchScreen = part(document, '#task-search-screen');
part(document, '#inline-edit-help').textContent = t.inlineHelp;
part(document, '#task-move-help').textContent = t.taskMoveHelp;
part(document, '#list-move-help').textContent = t.listMoveHelp;

/** @param {string} listId */
const addTaskSelector = listId => narrow.matches ? '.add-task-fab' : `[data-list="${CSS.escape(listId)}"] .task-add-button`;
/** @param {string} listId */
const listMenuSelector = listId => narrow.matches ? `.list-tab[data-id="${CSS.escape(listId)}"]` : `[data-list="${CSS.escape(listId)}"] [data-action="list.menu"]`;
const visibleListId = () => find(app, '.list-tab[aria-current]')?.dataset.id;
const compactCategories = () => isAndroid || narrow.matches;
const taskOpenSelector = () => narrow.matches ? '[data-action="task.open"]' : '[data-field="title"]';

/** @type {ReturnType<typeof ensureAccountKeyPairs> | null} */
let accountKeysRequest = null;
/** @param {{ key?: CryptoKey }} [context] */
function accountKeys(context) {
  if (!accountKeysRequest) {
    const client = /** @type {import('./account.js').SupabaseClient} */ (account.client);
    const id = /** @type {string} */ (account.id);
    const request = (async () => {
      const key = context?.key ?? await deviceKey(id);
      if (!key) throw new Error('This device holds no key for the account.');
      const { data } = await client.auth.getSession();
      if (!data?.session?.user) throw new Error('The session has ended.');
      return ensureAccountKeyPairs(client, data.session.user, key);
    })();
    accountKeysRequest = request;
    request.catch(() => { if (accountKeysRequest === request) accountKeysRequest = null; });
  }
  return accountKeysRequest;
}

// The parts of the board call each other, so each is made below and reached through its variable once they all are.
/** @type {ReturnType<typeof createWorkspacePersistence>} */
let persistence;
/** @type {ReturnType<typeof createBoardDispatcher>} */
let dispatcher;
/** @type {ReturnType<typeof createBoardMenus>} */
let boardMenus;
/** @type {ReturnType<typeof createBoardBanners>} */
let banners;
/** @type {ReturnType<typeof createShareInvitesController>} */
let shareInvites;
/** @type {ReturnType<typeof createCategoryManagerController>} */
let categoryManagerController;
/** @type {ReturnType<typeof createSettingsController>} */
let settingsController;
/** @type {ReturnType<typeof createWelcomeFlow>} */
let welcomeFlow;
/** @type {ReturnType<typeof createCategoryAndListOps>} */
let categoryListOps;
/** @type {ReturnType<typeof createTaskAndNoteOps>} */
let taskNoteOps;
/** @type {ReturnType<typeof createRemindersAndSharesBridge>} */
let remindersBridge;
/** @type {ReturnType<typeof createToasts>} */
let toasts;
/** @type {ReturnType<typeof createTaskSearch>} */
let taskSearch;
let sharingReady = false;
/** @type {ReturnType<typeof attachBoardNavigation> | null} */
let boardNavigation = null;
/** @type {ReturnType<typeof attachListNavigation> | null} */
let listNavigation = null;
/** @type {ReturnType<typeof observeListPadding> | null} */
let listPadding = null;
/** @type {ReturnType<typeof attachCategoryBar> | null} */
let categoryBar = null;

// An account's board has shared lists whenever it has sync.
const sharedLists = () => /** @type {SharedLists} */ (shared);

/** @type {import('./board-store.js').Sync | null} */
const sync = account.client ? createSync({
  storage, owner: /** @type {string} */ (account.id), client: account.client, verifySession: account.verifySession,
  canApply: () => store.canApplySync() && store.interactionSettled(() => sync?.wake()),
  applyWorkspace: (/** @type {Workspace} */ workspace) => persistence.applyWorkspace(sharedLists().board(workspace)),
  beforeMerge: (/** @type {Workspace} */ base, /** @type {Workspace} */ mine, /** @type {Workspace} */ theirs) => sharedLists().beforeMerge(base, mine, theirs),
  canUpload: () => sharedLists().canUploadWorkspace(),
  checking: (/** @type {boolean} */ active) => banners?.showSyncCheck(active),
  changed: () => { banners?.refreshStatus(); if (sync) reminderPush?.synced(sync.syncedRevision, sharedLists().peek(sync.workspace)); },
  uploaded: change => reminderPush?.uploaded({ ...change, workspace: sharedLists().peek(change.workspace) }),
  settled: workspace => {
    void images.upload().then(() => images.collect(workspace)).then(() => shareInvites.collectSharedImages()).catch(() => {});
    imageViews.refresh();
    void shareInvites.checkShareInvites();
  },
}) : null;

const recordStore = sync && account.id ? createRecordStore(account.id) : null;
/** @type {SharedLists | null} */
const shared = sync && account.id && account.client && recordStore ? createSharedLists({
  sync, client: account.client, owner: account.id, store: recordStore, accountKeys,
  changed: () => shareInvites?.sharedListsChanged(),
  notice: notice => shareInvites?.sharedListNotice(notice),
  images: {
    copy: (items, sharedId) => images.copy(items, sharedId), queue: (items, sharedId, from) => images.queue(items, sharedId, from),
    take: (items, sharedId, options) => images.take(items, sharedId, options),
    empty: sharedId => images.empty(sharedId), ready: sharedId => images.ready(sharedId),
  },
}) : null;

const reminderPush = sync && account.id && account.client ? createReminderPush({ client: account.client, owner: account.id, receive: !android && webPushSupported() }) : null;
const loaded = sync ? null : load(storage, undefined, account.localMode ? 'local' : undefined);
const store = createBoardStore({
  initialState: shared ? shared.board() : /** @type {ReturnType<typeof load>} */ (loaded).state,
  initialError: sync?.error || loaded?.error || '',
  storage, listPreferencePrefix,
});
const undoHistory = createUndoHistory();

const haptics = createHapticsAndFab({
  doc: document, categoryManager, getToasts: () => toasts, android,
  isHapticsEnabled: () => Boolean(store.state?.haptics), setReminderPickerHaptics,
});
const { topDialog, announce, confirmChange, pulse, pulseFab } = haptics;
/** @type {import('./drag.js').DragFeedback} */
const dragFeedback = { reducedMotion: () => reduce.matches, announce, pulse: (kind, sound) => { pulse(kind); if (sound) playSound(/** @type {SoundName} */ (sound)); } };

toasts = createToasts({
  notification, app, categoryManager, reducedMotion: () => reduce.matches, hideTooltip,
  placeOutgoingSurface: (...args) => dispatcher.placeOutgoingSurface(...args),
  fallbackFocus: () => settingsController.settingsTrigger(), managerFocus: () => categoryManagerController.managerCloseButton(),
});
document.addEventListener('close', event => {
  if (event.target instanceof HTMLDialogElement && event.target !== categoryManager) toasts.render();
}, true);

const images = createImageLibrary({
  owner: account.id || 'local',
  files: account.client && account.id ? createImageFiles({ client: account.client, owner: account.id }) : null,
  listFiles: account.client ? sharedId => createImageFiles({ client: /** @type {import('./account.js').SupabaseClient} */ (account.client), owner: /** @type {string} */ (account.id), folder: sharedId }) : null,
  workspace: () => store.state, storage,
  kept: () => recoveryImages(shareInvites.recoveryCopies.recoveries()),
  full: ofSharedList => dispatcher.showActionError(ofSharedList ? t.imagesFullShared : t.imagesFull),
  nearlyFull: used => {
    const message = p.imagesNearlyFull(used, IMAGE_QUOTA_BYTES);
    toasts.show({ message, wrap: true, inCategoryManager: categoryManager.open });
    announce(message);
  },
  waitingChanged: () => {
    const waiting = images.waiting();
    store.waitingImages = waiting;
    banners?.refreshSyncStatus();
    if (!waiting && sync?.hasPendingChanges) sync.wake(700);
  },
});
const imageViews = showImages(images);

persistence = createWorkspacePersistence({
  win: window, store, storage, loaded, sync, shared, images, getToasts: () => toasts, announce,
  refreshStatus: () => banners?.refreshStatus(), renderApp,
  takeSharedLists: () => shareInvites?.takeSharedLists() ?? false,
  onPersisted: state => { updateReminderAlerts(state); remindersBridge?.updateShareTargets(state); },
  diffBoard: (previous, next, openArchivedId) => (!store.showingLoading && Boolean(app.querySelector('#board')) && previous?.categories.length
    ? boardDiff(previous, next, openArchivedId) : { kind: 'full' }),
  captureLayout: () => (!store.showingLoading && Boolean(app.querySelector('#board')) ? captureSyncLayout(app) : null),
  animateIncomingChanges: (previous, next, layout) => {
    const changes = workspaceChanges(previous, next);
    if (layout) animateSyncChanges(app, layout, changes);
    return changes.count;
  },
});

const selection = createBoardSelection({
  doc: document, app, announce,
  getSelectedCategoryId: () => store.state.selectedId,
  isDragging: () => Boolean(dispatcher?.getDragController()?.isDragging()),
  isEscapeBlocked: () => dialog.open || Boolean(store.menu) || Boolean(dispatcher?.getDragController()?.isDragging()),
});

dispatcher = createBoardDispatcher({
  doc: document, app, categoryManager, account, storage, store, undoHistory, images, toasts, selection, topDialog,
  getTaskSearch: () => taskSearch, getSync: () => sync, getShared: () => shared, getShareInvites: () => shareInvites,
  getRemindersBridge: () => remindersBridge, getCategoryManager: () => categoryManagerController,
  getBoardNavigation: () => boardNavigation, getListNavigation: () => listNavigation,
  getCloseMenu: () => boardMenus.closeMenu, getCategoryListOps: () => categoryListOps, getTaskNoteOps: () => taskNoteOps,
  behindOtherTab: persistence.behindOtherTab, takeOtherTabWorkspace: persistence.takeOtherTabWorkspace,
  persist: persistence.persist, scheduleCatchUp: persistence.scheduleCatchUp, undoStillApplies: persistence.undoStillApplies,
  nudgeStaleWarning: () => banners.nudgeStaleWarning(),
  renderApp, selectCategory, focusCategory, listTab, showList, listMenuSelector, compactCategories, dragFeedback, announce, pulse,
  attachListDrag, attachTabDrag, attachTaskDrag,
});
const { dispatch, showActionError, showLimitError } = dispatcher;

const overlayHistory = createOverlayHistory({
  win: window, isAndroid: Boolean(android),
  hasBoardOverlay: () => dialog.open || categoryManager.open || Boolean(store.menu || taskSearch.active()),
  getActiveTaskScreen: () => store.activeTaskScreen,
  canRestoreTaskScreen: () => !dialog.open && !categoryManager.open,
  findTaskCategory: taskId => store.state.categories.find(cat => cat.lists.some(list => list.tasks.some(task => task.id === taskId))),
  selectCategory: (categoryId, onSelected) => selectCategory(categoryId, onSelected),
  revealAndOpenTask(taskId) {
    taskNoteOps.settleTaskStatus();
    const card = dispatcher.taskCard(taskId);
    if (!card) return;
    dispatcher.revealTask(card);
    taskNoteOps.openTaskScreen(card, { fromHistory: true });
  },
  closeOverlaysOnHistoryBack() {
    boardMenus.closeMenu(false);
    taskSearch.close();
    if (dialog.open && (!dialog.classList.contains('account-panel-dialog') || !settingsController.goBackInDialog())) settingsController.closeDialog();
    else if (categoryManager.open) {
      if (categoryManagerController.categoryManagerFromSettings()) categoryManagerController.returnToSettingsFromCategoryManager();
      else categoryManagerController.closeCategoryManager({ animate: false });
    }
  },
  handleAndroidBack() {
    if (closeImageSourceMenu() || closeImageEditor() || closeImageViewer()) return true;
    if (reminderPickerOpen()) closeReminderPicker();
    else if (dispatcher.getDragController()?.isDragging()) dispatcher.getDragController()?.cancel();
    else if (categoryManagerController.cancelActiveManagerDrag()) return true;
    else if (dialog.open) { if (!settingsController.goBackInDialog()) settingsController.dismissDialog(); }
    else if (categoryManager.open) {
      if (categoryManagerController.categoryManagerFromSettings()) categoryManagerController.returnToSettingsFromCategoryManager();
      else categoryManagerController.closeCategoryManager();
    } else if (store.menu) boardMenus.closeMenu();
    else if (store.activeTaskScreen) store.activeTaskScreen.back();
    else if (store.activeInlineEdit) store.activeInlineEdit({ focus: true });
    else return taskSearch.close();
    return true;
  },
});

taskSearch = createTaskSearch({
  storage, historyKey: account.id ? `noticas.account.${account.id}.recent-searches` : 'noticas.recent-searches',
  state: () => store.state, closeEdit: () => store.activeInlineEdit?.(),
  closeMenu: (...args) => boardMenus.closeMenu(...args), fullScreen: () => isAndroid || narrow.matches,
  searchScreen, searchTrigger: () => settingsController.searchTrigger(), positionFullScreenDialog,
  trackOverlayHistory: overlayHistory.trackOverlayHistory, releaseOverlayHistory: overlayHistory.releaseOverlayHistory,
  wakeSync: () => sync?.wake(),
});
searchScreen.addEventListener('cancel', event => { event.preventDefault(); taskSearch.close(); });

boardMenus = createBoardMenus({
  doc: document, narrow, account, store, selection, overlayHistory,
  getShared: () => shared, getCategoryBar: () => categoryBar,
  markOverdueMenuRows: (...args) => remindersBridge.markOverdueMenuRows(...args),
  compactCategories, confirmChange, showActionError,
});

store.addSyncBlocker(() => Boolean(
  taskSearch.active() || taskSearch.closing() || searchScreen.open || dialog.open || categoryManager.open
  || taskScreen?.open || dispatcher.getDragController()?.isDragging() || reminderPickerOpen() || welcomeFlow?.isOpen(),
));

welcomeFlow = createWelcomeFlow({
  doc: document,
  owner: () => account.id || (account.localMode ? 'local' : null),
  canShow: () => Boolean((sync ? (sync.hasWorkspace && !store.showingLoading && !sync.readOnly && !sync.conflict) : (account.localMode && !store.storageError))
    && !dialog.open && !categoryManager.open && !taskScreen?.open && !searchScreen.open
    && !taskSearch.active() && !taskSearch.closing()),
  state: () => store.state,
  openGoogleTasks: callbacks => settingsController.openImportFromWelcome('googleTasks', callbacks),
  openGoogleKeep: callbacks => settingsController.openImportFromWelcome('googleKeep', callbacks),
  onClose: () => { /** @type {HTMLElement | null} */ (app.querySelector('#board'))?.focus({ preventScroll: true }); },
});

const tabIsStale = () => store.tabIsStale(sync?.error);

banners = createBoardBanners({
  doc: document, app, dialog, categoryManager, isAndroid, android, account, store,
  getSync: () => sync, getLoaded: () => loaded, getShared: () => shared, getDragController: dispatcher.getDragController,
  hasContextMenu: target => Boolean(boardMenus.contextMenuTarget(target)),
  hasShareInvite: () => shareInvites.hasShareInvite(), refreshShareInvite: () => shareInvites.refreshShareInvite(),
  isSharingReady: () => sharingReady, canApplySync: () => store.canApplySync(),
  saveOpenEdits, persist: persistence.persist, renderApp, scheduleCatchUp: persistence.scheduleCatchUp,
  openDialog: (...args) => settingsController.openDialog(...args), showActionError, announce,
  onReady: () => welcomeFlow.maybeOpen(),
});

settingsController = createSettingsController({
  doc: document, app, dialog, categoryManager, taskScreen, searchScreen,
  isAndroid, android, narrow, account, store, undoHistory, images, imageViews,
  getToasts: () => toasts, getTaskSearch: () => taskSearch, getSync: () => sync, getLoaded: () => loaded, getShared: () => shared,
  getCategoryManager: () => categoryManagerController,
  getOwnedSharedLists: () => shareInvites.ownedSharedLists, getRecoveryCopies: () => shareInvites.recoveryCopies,
  getRequestClearSharedImages: () => shareInvites.requestClearSharedImages, getTakeSharedLists: () => shareInvites.takeSharedLists,
  getSeeChanges: () => banners.seeChanges, getRefreshStatus: () => banners.refreshStatus,
  getCloseMenu: () => boardMenus.closeMenu,
  getTrackOverlayHistory: () => overlayHistory.trackOverlayHistory, getReleaseOverlayHistory: () => overlayHistory.releaseOverlayHistory,
  getSaveOpenEdits: () => saveOpenEdits, getUpdateShareTargets: () => workspace => remindersBridge.updateShareTargets(workspace),
  behindOtherTab: persistence.behindOtherTab, takeOtherTabWorkspace: persistence.takeOtherTabWorkspace,
  writeWorkspace: persistence.writeWorkspace, dispatch, renderApp, focusCategory, announce, confirmChange, pulse,
});

categoryManagerController = createCategoryManagerController({
  doc: document, app, dialog, categoryManager, taskScreen, narrow, store, shared,
  getAccount: () => account,
  getToasts: () => toasts, getCategoryBar: () => categoryBar,
  getDragController: dispatcher.getDragController, getListNavigation: () => listNavigation,
  getCategoryListOps: () => categoryListOps, getSettingsController: () => settingsController,
  getRefreshStatus: () => banners.refreshStatus, getCloseMenu: () => boardMenus.closeMenu,
  getTrackOverlayHistory: () => overlayHistory.trackOverlayHistory, getReleaseOverlayHistory: () => overlayHistory.releaseOverlayHistory,
  dispatch, selectCategory, focusCategory, categoryPickerTrigger, listTab, listMenuSelector, showList,
  compactCategories, dragFeedback, hideTooltip, pulse,
});

shareInvites = createShareInvitesController({
  doc: document, accountKeys, animateArrival: categoryManagerController.animateArrival, announce, app,
  getBackups: () => settingsController.backups, categoryManager, closeDialog: settingsController.closeDialog,
  confirmChange, current: () => store.current(), dialog, dispatch, images, narrow,
  noticesChanged: banners.noticesChanged, openAccountDetails: settingsController.openAccountDetails,
  openBackupsPanel: settingsController.openBackupsPanel, openDialog: settingsController.openDialog,
  openSettingsSurface: settingsController.openSettingsSurface, refreshNotificationPrompt: banners.refreshNotificationPrompt,
  refreshWhatsNewNotice: banners.refreshWhatsNewNotice, renderApp, restoreWorkspace: settingsController.restoreWorkspace,
  scheduleCatchUp: persistence.scheduleCatchUp, selectCategory, shared, showActionError,
  showList, showMenu: boardMenus.showMenu, showTrash: settingsController.showTrash,
  showingShareInvite: banners.showingShareInvite, storage, toasts, getBoardNavigation: () => boardNavigation,
  store, getSync: () => sync, getAccount: () => account, getReminderPush: () => reminderPush,
});

const shareDialogs = createShareDialogsController({
  announce, closeDialog: settingsController.closeDialog, confirmAction: settingsController.confirmAction,
  confirmChange, current: () => store.current(), dialog, dispatch, openDialog: settingsController.openDialog,
  renderApp, shared, showActionError,
  takeSharedLists: shareInvites.takeSharedLists, toasts, store, getAccount: () => account,
  clearPendingListBatch: selection.clearPendingListBatch,
});
sharingReady = true;

categoryListOps = createCategoryAndListOps({
  doc: document, app, dialog, categoryManager, narrow, store, undoHistory, toasts, selection,
  dispatch, showActionError, showLimitError, closeMenu: boardMenus.closeMenu, showMenu: boardMenus.showMenu,
  getShared: () => shared, getBoardNavigation: () => boardNavigation,
  getDragController: dispatcher.getDragController,
  getCategoryManager: () => categoryManagerController, getSettingsController: () => settingsController,
  getSharedCategoryMove: () => shareDialogs.sharedCategoryMove,
  getConfirmLeaveCategory: () => shareDialogs.confirmLeaveCategory,
  getConfirmDeleteSharedCategory: () => shareDialogs.confirmDeleteSharedCategory,
  getConfirmLeaveList: () => shareDialogs.confirmLeaveList,
  getTakeSharedLists: () => shareInvites.takeSharedLists,
  getClearEditedField: () => taskNoteOps?.clearEditedField,
  behindOtherTab: persistence.behindOtherTab, takeOtherTabWorkspace: persistence.takeOtherTabWorkspace,
  renderApp, selectCategory, focusCategory, listTab, showList, trackListArrival,
  compactCategories, listMenuSelector, announce, pulse,
});

taskNoteOps = createTaskAndNoteOps({
  doc: document, win: window, app, taskScreen, isAndroid, android, narrow,
  store, undoHistory, images, toasts, selection, overlayHistory,
  dispatch, undo: dispatcher.undo, showActionError,
  showMoreCompleted: dispatcher.showMoreCompleted, settleCompleted: dispatcher.settleCompleted, revealTask: dispatcher.revealTask,
  closeMenu: boardMenus.closeMenu, taskMenuCard: boardMenus.taskMenuCard, canTurnItems: boardMenus.canTurnItems,
  getDragController: dispatcher.getDragController,
  getSync: () => sync, getRemindersBridge: () => remindersBridge, getConfirmAction: () => settingsController.confirmAction,
  getTakeSharedLists: () => shareInvites.takeSharedLists,
  behindOtherTab: persistence.behindOtherTab, takeOtherTabWorkspace: persistence.takeOtherTabWorkspace,
  renderApp, refreshStatus: banners.refreshStatus, selectCategory, showList,
  addTaskSelector, taskOpenSelector, visibleListId, dragFeedback, announce, pulse,
});

remindersBridge = createRemindersAndSharesBridge({
  doc: document, win: window, app, storage, android, account, toasts, undoHistory, store, reminderPush,
  blockingDialogs: () => [dialog, categoryManager, taskScreen, searchScreen],
  announce, playSound, dispatch, selectCategory, goToTask: dispatcher.goToTask, openTaskScreen: taskNoteOps.openTaskScreen,
  getCategoryBar: () => categoryBar, refreshNotificationPrompt: banners.refreshNotificationPrompt,
  scheduleCatchUp: persistence.scheduleCatchUp,
});

// ---- Board rendering & category/list navigation ----

function categoryPickerTrigger() {
  if (categoryBar?.shown()) return categoryBar.more.hidden ? categoryBar.tab(store.state.selectedId ?? '') ?? null : categoryBar.more;
  const trigger = find(document, '#desktop-category-add');
  return trigger?.offsetParent === null ? settingsController.settingsTrigger() : trigger;
}

/** @param {string | null} [id] @param {{ quietly?: boolean }} [options] */
function focusCategory(id = store.state.selectedId, { quietly = false } = {}) {
  const tab = categoryBar?.shown() ? id && categoryBar.tab(id)
    : !compactCategories() && id && find(document, `#category-tab-${CSS.escape(id)}`);
  const target = tab || categoryPickerTrigger();
  if (quietly) focusQuietly(target);
  else target?.focus({ preventScroll: true });
}

/** @param {string} id */
function pulseSidebarTab(id) {
  pulseElement(app.querySelector(`.topbar .category-tab[data-category="${CSS.escape(id)}"] .category-icon`));
}

/** @param {string} id @param {() => void} [onSelected] @param {{ keepArchivedList?: boolean, sound?: boolean }} [options] */
function selectCategory(id, onSelected = () => focusCategory(id), { keepArchivedList = false, sound = false } = {}) {
  boardMenus.closeMenu(false);
  const { state, openArchivedListId } = store;
  if (!keepArchivedList && openArchivedListId) {
    const stillHere = state.categories.find(c => c.id === id)?.lists.some(l => l.id === openArchivedListId && isArchivedList(l));
    if (!stillHere || id !== state.selectedId) {
      store.openArchivedListId = null;
      if (id === state.selectedId) renderApp();
    }
  }
  if (id === state.selectedId) {
    pulseSidebarTab(id);
    if (narrow.matches) {
      const listTabs = document.querySelector('.list-tabs'), activeTab = listTabs && find(listTabs, '.list-tab[aria-current]');
      const activeListId = activeTab?.dataset.id;
      const body = activeListId ? document.querySelector(`#board-list-${CSS.escape(activeListId)} > .list-body`) : null;
      if (body && body.scrollTop > 0) body.scrollTo({ top: 0, behavior: reduce.matches ? 'auto' : 'smooth' });
      else {
        const firstTab = listTabs && find(listTabs, '.list-tab');
        if (firstTab && firstTab !== activeTab) listNavigation?.show(firstTab, { animate: true });
      }
    }
    return onSelected();
  }
  const cat = state.categories.find(c => c.id === id);
  if (!cat) return;
  if (!keepArchivedList) store.openArchivedListId = null;
  dispatcher.getDragController()?.cancel();
  toasts.clear(entry => entry.listMove || entry.taskMoves);
  if (!dispatch({ type: 'category.select', categoryId: id }, { message: p.selected(cat.name) })) return;
  if (sound) playSound('categorySelect');
  onSelected();
  pulseSidebarTab(id);
}

/** @param {string | null | undefined} id @param {HTMLElement} [scope] @returns {HTMLElement | null} */
function listTab(id, scope = app) {
  return id ? scope.querySelector(`.list-tab[data-id="${CSS.escape(id)}"]`) : null;
}
/** @type {import('./board-store.js').ShowList} */
function showList(listId, options) {
  const tab = listTab(listId);
  if (tab) listNavigation?.show(tab, options);
}

/** @param {string} categoryId @param {string | null | undefined} previousList @param {{ preserveScroll?: boolean }} [options] */
function restoreActiveList(categoryId, previousList, { preserveScroll = false } = {}) {
  const remembered = store.getRememberedList(categoryId);
  const tab = listTab(previousList) || listTab(remembered) || find(app, '.list-tab');
  if (tab) listNavigation?.show(tab, { reveal: tab.dataset.id !== previousList, remember: false, scroll: !preserveScroll });
}

function updateListArrivalHighlights() {
  const destinations = new Set(store.listArrivals.values());
  for (const tab of findAll(app, '.category-tab')) tab.classList.toggle('list-drop-arrival', destinations.has(tab.dataset.category ?? ''));
  app.querySelector('#desktop-category-archived')?.classList.toggle('list-drop-arrival', destinations.has(ARCHIVED_ARRIVAL_KEY));
}

/** @param {Promise<unknown> | null | undefined} arrival @param {string} destination */
function trackListArrival(arrival, destination) {
  if (!arrival) return;
  store.listArrivals.set(arrival, destination);
  updateListArrivalHighlights();
  arrival.then(() => { store.listArrivals.delete(arrival); updateListArrivalHighlights(); });
}

function labelCategoryPanel() {
  const panel = document.querySelector('#category-panel'), { selectedId } = store.state;
  if (!panel || !selectedId) return;
  const compact = compactCategories();
  panel.setAttribute('role', compact ? 'group' : 'tabpanel');
  panel.setAttribute('aria-labelledby', compact ? 'category-heading' : `category-tab-${selectedId}`);
}

/** @param {HTMLElement} previous The tab that was open. @param {Category} cat */
function updateSelectedCategory(previous, cat) {
  const next = part(document, `#category-tab-${CSS.escape(cat.id)}`);
  const indicator = part(previous, '.category-tab-indicator');
  previous.setAttribute('aria-selected', 'false');
  previous.tabIndex = -1;
  next.setAttribute('aria-selected', 'true');
  next.tabIndex = 0;
  part(next, '.category-tab-content').append(indicator);
  const heading = document.querySelector('#category-heading');
  if (heading) heading.textContent = cat.name;
  const share = find(document, '#category-share');
  if (share) { share.hidden = !(account.id && isSharedCategory(cat)); share.dataset.id = cat.id; }
  const categoryMenu = find(document, '#category-menu');
  if (categoryMenu) { categoryMenu.hidden = false; categoryMenu.dataset.id = cat.id; }
  categoryBar?.select(cat.id, { animate: !reduce.matches });
  categoryManagerController.revealCategoryTab(/** @type {HTMLElement} */ (next.parentElement), null);
}

/** The lists and their elements when all of them can be drawn on their own, or null. @param {string[]} listIds */
function renderableLists(listIds) {
  const board = document.querySelector('#board'), cat = store.current();
  if (!board || !cat) return null;
  /** @type {{ element: HTMLElement, list: List }[]} */
  const found = [];
  for (const id of new Set(listIds)) {
    const element = find(board, `:scope > [data-list="${CSS.escape(id)}"]`), list = cat.lists.find(each => each.id === id);
    if (!element || !list) return null;
    found.push({ element, list });
  }
  return found;
}

const categoryFade = createCategoryFade({
  app, reducedMotion: () => reduce.matches,
  placeOutgoingBoard: (...args) => dispatcher.placeOutgoingBoard(...args),
  placeOutgoingSurface: (...args) => dispatcher.placeOutgoingSurface(...args),
});

/** The ID of the list an element on the board is in. @param {Element} element */
const listIdAround = element => /** @type {string} */ (/** @type {HTMLElement} */ (element.closest('[data-list]')).dataset.list);

const canUseBoardArrowKeys = () => !narrow.matches && !store.menu && !dialog.open && !categoryManager.open
  && !taskScreen.open && !searchScreen.open && !taskSearch.active() && !welcomeFlow?.isOpen()
  && !dispatcher.getDragController()?.isDragging()
  && !document.activeElement?.matches(`.category-tab:is(${keyboardFocus})`);

/**
 * Draws the board, or only the lists in `listIds`.
 * @param {string | null} [focus] A selector for what to focus afterwards.
 * @param {RenderOptions} [options]
 */
function renderApp(focus = null, { addingList = false, switchingCategory = false, nextListId, listIds } = {}) {
  if (taskSearch.closing() || searchScreen.open || switchingCategory) taskSearch.close(false, { animate: false });
  hideTooltip();
  const addingFrom = addingList ? document.querySelector('#board')?.scrollLeft : null;
  dispatcher.settleBoardExit();
  categoryListOps.settleListReturn();
  const partialLists = listIds && !addingList && !switchingCategory ? renderableLists(listIds) : null;
  if (!partialLists) { boardNavigation?.dispose(); listNavigation?.dispose(); }
  const keepListPadding = Boolean(partialLists && listPadding && listPadding.board === document.querySelector('#board'));
  if (!keepListPadding) listPadding?.dispose();
  dispatcher.getDragController()?.cancel();
  for (const section of /** @type {NodeListOf<HTMLDetailsElement>} */ (findAll(app, '.completed-section'))) {
    const id = listIdAround(section);
    const drawn = section.querySelectorAll('.completed-task-list > [data-task]').length;
    if (section.open && drawn) store.expandedCompleted.set(id, Math.max(drawn, COMPLETED_BATCH));
    else store.expandedCompleted.delete(id);
  }
  const outgoing = find(document, '#board');
  const boardScroll = addingFrom ?? outgoing?.scrollLeft ?? 0;
  const listScroll = captureListScroll(outgoing);
  const previousCategoryTab = find(document, '.category-tab[aria-selected="true"]');
  const previousCategory = previousCategoryTab?.dataset.id;
  const previousCategoryTabs = document.querySelector('.category-tabs');
  const categoryScroll = previousCategoryTabs ? { top: previousCategoryTabs.scrollTop, left: previousCategoryTabs.scrollLeft } : null;
  const previousListTabs = find(document, '.list-tabs');
  const listTabsScroll = previousListTabs?.scrollLeft || 0;
  const previousList = previousListTabs && find(previousListTabs, '[aria-current]')?.dataset.id;
  boardMenus.closeMenu(false);
  const { state, openArchivedListId } = store, cat = store.current();
  const canFadeCategory = switchingCategory && !reduce.matches && Boolean(previousCategory)
    && previousCategory !== cat?.id && !banners.loadingStatus();
  const categoryFadeOut = canFadeCategory && cat ? categoryFade.capture({
    outgoing, boardScroll, listScroll, previousListTabs, listTabsScroll,
    nextHasLists: shownLists(cat, openArchivedListId).length > 0,
  }) : null;
  if (!canFadeCategory || !cat) categoryFade.settle();
  if (cat) applyCategoryListWidth(cat.id);
  taskNoteOps.settleTaskStatus();
  const keptTab = switchingCategory && cat && !isArchivedCategory(cat)
    && previousCategoryTab && !previousCategoryTab.classList.contains('category-tab-archived') ? previousCategoryTab : null;
  const keepNavigation = Boolean(keptTab);
  if (partialLists) {
    for (const { element, list } of partialLists) element.outerHTML = listHTML(list, store.expandedCompleted.get(list.id) ?? 0, firstTaskHint(state));
  } else if (keptTab && cat) {
    part(document, '#category-panel').outerHTML = categoryPanelHTML(cat, store.expandedCompleted, '', firstTaskHint(state), openArchivedListId);
    updateSelectedCategory(keptTab, cat);
  } else {
    categoryBar?.disconnect();
    const loading = banners.loadingStatus(), wasLoading = store.showingLoading;
    const keepFocus = wasLoading && !loading && (document.activeElement === document.body || app.contains(document.activeElement));
    const listsArrived = wasLoading && !loading, firstBoard = !store.boardRevealed && !loading;
    app.innerHTML = workspaceHTML(state, cat, store.expandedCompleted, loading, openArchivedListId);
    store.showingLoading = Boolean(loading);
    if (!loading) store.boardRevealed = true;
    if (keepFocus) find(app, '#main')?.focus({ preventScroll: true });
    if (listsArrived) categoryManagerController.fadeInFirstLists();
    else if (firstBoard) revealScreen(find(app, '#main'));
  }
  if (store.listArrivals.size) updateListArrivalHighlights();
  labelCategoryPanel();
  categoryManagerController.syncSidebar();
  if (categoryManager.open && !partialLists && !categoryManagerController.isDragging()) {
    categoryManagerController.renderCategoryManager();
  }
  toasts.render();
  const board = find(document, '#board'), tabs = find(document, '.category-tabs');
  if (tabs && !keepNavigation && !partialLists) categoryManagerController.revealCategoryTab(tabs, categoryScroll);
  const bar = find(document, '.category-bar');
  if (!keepNavigation && !partialLists) categoryBar = bar && attachCategoryBar(bar, {
    onChange: () => {
      remindersBridge.markOverdueReminders();
      if (store.menu?.trigger.hidden) boardMenus.closeMenu(false, { animate: false });
    },
    onSelect: () => pulse('step'),
    onMore: () => pulse('step'),
    onHold: () => {
      if (dialog.open || categoryManager.open || taskScreen.open || dispatcher.getDragController()?.isDragging()) return false;
      if (tabIsStale()) { banners.nudgeStaleWarning(); return true; }
      pulse('pickup');
      categoryManagerController.manageCategories({ slideUp: true });
      return true;
    },
  });
  if (switchingCategory && !keepNavigation && !partialLists && previousCategory && previousCategory !== cat?.id) categoryBar?.pulseSelected();
  if (!partialLists) boardNavigation = !isAndroid && board ? attachBoardNavigation(board, () => reduce.matches, canUseBoardArrowKeys) : null;
  if (!switchingCategory && board) {
    if (addingList && previousList && (isAndroid || narrow.matches) && !reduce.matches) board.classList.add('list-switching');
    board.scrollLeft = boardScroll;
    restoreListScroll(board, listScroll, partialLists ? listIds : undefined);
  }
  if (keepListPadding) listPadding?.refresh(listIds ?? []);
  else listPadding = board ? observeListPadding(board, { narrow }) : null;
  const listTabs = find(document, '.list-tabs');
  if (!partialLists) {
    listNavigation = board && listTabs && cat ? attachListNavigation(board, listTabs, () => reduce.matches, () => categoryManagerController.openListReorder(),
      id => store.rememberList(cat.id, id), () => pulse('step'), () => pulse('pickup')) : null;
    dispatcher.attachBoardDrags(board, tabs, listTabs, keepNavigation);
  }
  if (listTabs && cat) {
    const sameCategory = cat.id === previousCategory;
    if (sameCategory) listTabs.scrollLeft = listTabsScroll;
    const nextTab = listTab(nextListId);
    if (nextTab) listNavigation?.show(nextTab);
    else restoreActiveList(cat.id, sameCategory ? previousList : null, { preserveScroll: addingList });
  }
  updateBoardScroll(board);
  if (categoryFadeOut) categoryFade.play(categoryFadeOut, { board, listTabs });
  remindersBridge.markOverdueReminders();
  banners.refreshStatus();
  selection.paintSelection();
  taskNoteOps.restoreAddedTaskPulses();
  remindersBridge.restoreAddedReminderPulses();
  if (focus) requestAnimationFrame(() => find(document, focus)?.focus({ preventScroll: true }));
}

// ---- Global DOM event router ----

document.addEventListener('toggle', event => {
  const section = /** @type {HTMLDetailsElement} */ (event.target);
  if (!section.matches?.('.completed-section')) return;
  if (section.open) dispatcher.drawCompleted(section.closest('[data-list]'));
  syncCompletedToggle(section);
}, true);
observeHoverScrollbars(document);

document.addEventListener('contextmenu', event => {
  const target = /** @type {Element} */ (event.target);
  if (event.defaultPrevented || /** @type {PointerEvent} */ (event).pointerType === 'touch' || dispatcher.getDragController()?.isDragging()) return;
  const textSelection = window.getSelection();
  if (textSelection && !textSelection.isCollapsed && textSelection.containsNode(target, true)) return;
  const found = boardMenus.contextMenuTarget(target);
  if (!found) return;
  event.preventDefault();
  store.activeInlineEdit?.();
  if (store.activeInlineEdit) return;
  if (store.menu?.trigger === found.trigger) boardMenus.closeMenu(false, { animate: false });
  boardMenus.showMenu(found.kind, found.id, found.trigger, { x: event.clientX, y: event.clientY });
});

document.addEventListener('dblclick', event => {
  const listTitle = closestTo(event.target, '.board .list-title-drag');
  const listId = listTitle && closestTo(listTitle, '[data-list]')?.dataset.list;
  if (listId && !dispatcher.getDragController()?.isDragging() && !listTitle.closest('[data-unavailable]')) {
    window.getSelection()?.removeAllRanges();
    categoryListOps.editListTitle(listId);
    return;
  }
  const sidebar = closestTo(event.target, '.sidebar');
  if (!sidebar || getComputedStyle(sidebar).getPropertyValue('--tooltip-side').trim() !== 'end') return;
  if (closestTo(event.target, 'button,a,input,textarea,[role="tab"],[role="menu"],.task-search,.sidebar-resize')) return;
  window.getSelection()?.removeAllRanges();
  categoryManagerController.toggleSidebar();
});

document.addEventListener('change', event => {
  const target = /** @type {Element} */ (event.target);
  if (target.matches?.('.settings-page input[type="radio"]') && !target.closest('#theme-picker, .theme-cards')) playSound('choose');
});

document.addEventListener('click', event => {
  if (narrow.matches || event.defaultPrevented) return;
  const target = /** @type {Element} */ (event.target);
  const list = target.closest?.('.board > .list'), board = list?.parentElement;
  if (!list || !board || target.closest('[role="menu"]')) return;
  const style = getComputedStyle(board), view = board.getBoundingClientRect(), rect = list.getBoundingClientRect();
  const left = view.left + (parseFloat(style.scrollPaddingLeft) || 0), right = view.right - (parseFloat(style.scrollPaddingRight) || 0);
  const shift = rect.left < left || rect.width > right - left ? rect.left - left : rect.right > right ? rect.right - right : 0;
  if (Math.abs(shift) >= 1) board.scrollBy({ left: shift, behavior: reduce.matches ? 'instant' : 'smooth' });
});

document.addEventListener('click', event => {
  const clicked = /** @type {Element} */ (event.target);
  const target = closestTo(clicked, '[data-action]');
  const completedToggle = clicked.closest('.completed-toggle');
  const completedSection = /** @type {HTMLDetailsElement | null} */ (completedToggle?.closest('.completed-section') ?? null);
  if (completedSection && !completedSection.open) dispatcher.drawCompleted(completedSection.closest('[data-list]'));
  if (completedSection && !event.defaultPrevented) prepareCompletedToggle(completedSection);
  if (completedSection && !(event.ctrlKey || event.metaKey)) {
    pulse();
    playSound(completedSection.open ? 'completedClose' : 'completedOpen');
  }
  if (dialog.open) overlayHistory.trackOverlayHistory();
  if (!clicked.closest('.task-search,#task-search-screen,[data-action="search"]')) taskSearch.close(false);
  const { menu } = store;
  if (menu && target !== menu.trigger && !menu.element.contains(clicked)) boardMenus.closeMenu(false);
  if (!target) {
    if (narrow.matches && clicked.closest('.category-title-trigger') && !clicked.closest('input')) {
      const categoryMenu = find(document, '#category-menu');
      if (menu?.trigger === categoryMenu) return;
      if (categoryMenu && !categoryMenu.hidden) categoryMenu.click();
      return;
    }
    if (clicked.closest('.list-title-drag')) return;
    if (!clicked.closest('a, button, input, label, textarea')) {
      const card = closestTo(clicked, '[data-task]');
      if (card?.classList.contains('note-editing')) find(card, '[name="details"]')?.focus({ preventScroll: true });
      else taskNoteOps.openCard(card);
    }
    return;
  }
  dispatcher.getDragController()?.cancel();
  if (categoryManager.open) categoryManagerController.cancelCategoryManagerDrag();
  // The markup of a button gives it the ID its action needs.
  const action = /** @type {string} */ (target.dataset.action), id = /** @type {string} */ (target.dataset.id);
  if (boardMenus.handleAction(action, id, target)
    || categoryListOps.handleAction(action, id, target)
    || taskNoteOps.handleAction(action, id, target, event, { pulseFab })
    || categoryManagerController.handleAction(action, id, target)
    || settingsController.handleAction(action, id, target, { hideRecoveryReminder: banners.hideRecoveryReminder, ownLists: shareInvites.ownLists })
    || banners.handleAction(action, target, remindersBridge.askForNotifications)
    || shareInvites.handleAction(action, id, target, () => boardMenus.closeMenu())
    || shareDialogs.handleAction(action, id, target, () => boardMenus.closeMenu())) return;

  switch (action) {
    case 'search': if (!taskSearch.close()) taskSearch.show(target); break;
    case 'search.close': taskSearch.close(); break;
    case 'search.clear': taskSearch.clear(target); break;
    case 'search.scope': taskSearch.setScope(target); break;
    case 'search.open': dispatcher.openSearchResult(/** @type {{ categoryId: string, id: string }} */ (/** @type {unknown} */ (target.dataset))); break;
    case 'search.use-recent': taskSearch.useRecent(target); break;
    case 'search.remove-recent':
    case 'search.clear-recent': taskSearch.deleteRecent(target); break;
    case 'category.select': selectCategory(id, undefined, { sound: true }); break;
    case 'category.set-list-width': {
      const saved = selectListWidth(id, target.dataset.listWidth, { apply: id === store.state.selectedId });
      boardMenus.closeMenu(true);
      if (!saved) toasts.show({ message: t.listWidthSaveFailed, error: true, wrap: true });
      break;
    }
    case 'toast.close': toasts.dismiss(toasts.forTarget(target)); break;
    case 'workspace.reload': location.reload(); break;
    case 'retry':
      persistence.persist();
      if (store.storageError) announce(store.storageError);
      else confirmChange(t.saved);
      break;
  }
});

const NON_TEXT_INPUTS = new Set(['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file', 'image']);
/** @param {EventTarget | null} target */
const isEditableTarget = target => {
  if (!(target instanceof Element)) return false;
  if (/** @type {HTMLElement} */ (target).isContentEditable) return true;
  const field = target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]');
  if (!field) return false;
  return !(field instanceof HTMLInputElement && NON_TEXT_INPUTS.has(field.type));
};

document.addEventListener('keydown', event => {
  if (dialog.open) overlayHistory.trackOverlayHistory();
  const target = /** @type {HTMLElement} */ (event.target);
  const { menu } = store, isDragging = Boolean(dispatcher.getDragController()?.isDragging());
  if (!event.defaultPrevented && !event.isComposing && !event.altKey && (event.ctrlKey || event.metaKey)
      && !dialog.open && !categoryManager.open && !taskScreen.open && !searchScreen.open && !taskSearch.active()
      && !welcomeFlow?.isOpen()
      && !menu && !isDragging && !isEditableTarget(target) && !isEditableTarget(document.activeElement)) {
    const key = event.key.toLowerCase();
    if (key === 'z') { event.preventDefault(); dispatcher.runKeyboardUndo(event.shiftKey); return; }
    if (key === 'y' && !event.shiftKey) { event.preventDefault(); dispatcher.runKeyboardUndo(true); return; }
  }
  if (!event.defaultPrevented && !event.isComposing && !event.altKey && !event.shiftKey
      && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k'
      && !dialog.open && !categoryManager.open && !taskScreen.open && !welcomeFlow?.isOpen() && !isDragging) {
    const trigger = settingsController.searchTrigger();
    if (!trigger || trigger.inert) return;
    event.preventDefault();
    const search = taskSearch.active();
    if (search) search.querySelector('input')?.focus({ preventScroll: true });
    else taskSearch.show(trigger);
    return;
  }
  if (event.key === 'Escape' && !event.isComposing && taskSearch.close()) { event.preventDefault(); return; }
  if (dialog.open && dialog.contains(target) && (event.ctrlKey || event.metaKey) && event.key === 'Enter') {
    event.preventDefault();
    dialog.querySelector('form')?.requestSubmit();
  }
  if (event.key === 'F2' && !event.isComposing && !event.altKey && !event.shiftKey && !event.ctrlKey && !event.metaKey
      && !dialog.open && !menu && !dispatcher.getDragController()?.isTracking() && target.matches('.list-title-drag')) {
    event.preventDefault();
    categoryListOps.editListTitle(listIdAround(target));
    return;
  }
  if (!dialog.open && !isDragging && target.matches('.category-tab, .category-bar-tab')
      && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
    event.preventDefault();
    boardMenus.showMenu('category', target.dataset.id ?? null, target);
  } else if (menu) {
    handlePopoverMenuKey(event, menu.element, () => boardMenus.closeMenu());
  } else if (!dialog.open && target.matches('.category-tab')
      && (['Home', 'End'].includes(event.key)
        || (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key) && target.matches(keyboardFocus)))) {
    const strip = target.closest('.category-tabs');
    const vertical = Boolean(strip && stripRunsDown(strip));
    const prevKey = vertical ? 'ArrowUp' : (strip && getComputedStyle(strip).direction === 'rtl' ? 'ArrowRight' : 'ArrowLeft');
    const nextKey = vertical ? 'ArrowDown' : (strip && getComputedStyle(strip).direction === 'rtl' ? 'ArrowLeft' : 'ArrowRight');
    if (['Home', 'End', prevKey, nextKey].includes(event.key)) {
      event.preventDefault();
      const tabs = [...findAll(document, '.category-tabs>.category-tab')];
      const index = tabs.indexOf(target);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
        : (index + (event.key === nextKey ? 1 : -1) + tabs.length) % tabs.length;
      selectCategory(/** @type {string} */ (tabs[next].dataset.id), undefined, { sound: true });
    }
  } else if (canUseBoardArrowKeys()) {
    boardNavigation?.handleKey(event);
  }
});

// ---- Viewport, lifecycle, and sync/realtime wire-up ----

function saveOpenEdits({ flush = false } = {}) {
  store.activeInlineEdit?.({ flush });
  const taskSaved = store.activeTaskScreen?.save() ?? true;
  return !store.activeInlineEdit && taskSaved;
}

function resetViewportScroll() {
  if ((window.visualViewport?.scale ?? 1) !== 1) return;
  if (document.activeElement?.matches('input:not([type="checkbox"],[type="radio"],[type="range"]), textarea, [contenteditable]')) return;
  if (window.scrollX || window.scrollY) window.scrollTo(0, 0);
}

window.addEventListener('pagehide', () => { saveOpenEdits({ flush: true }); });
window.addEventListener('pageshow', resetViewportScroll);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) { resetViewportScroll(); return; }
  if (android || narrow.matches) saveOpenEdits({ flush: true });
  else store.activeTaskScreen?.save();
});

window.addEventListener('resize', () => {
  settingsController.cancelDialogMotion();
  categoryManagerController.cancelCategoryManagerDrag();
  dispatcher.settleBoardExit();
  categoryFade.settle();
  boardNavigation?.cancel();
  listNavigation?.cancel();
  dispatcher.getDragController()?.cancel();
  const hadCategoryPicker = store.menu?.trigger.matches('#category-bar-more');
  boardMenus.closeMenu(false, { animate: false });
  labelCategoryPanel();
  if (hadCategoryPicker) categoryPickerTrigger()?.focus({ preventScroll: true });
  if (listNavigation && store.state.selectedId) restoreActiveList(store.state.selectedId, visibleListId());
  settingsController.repositionAccountPanel();
});
window.addEventListener('resize', settingsController.positionFullScreenDialogs);
window.visualViewport?.addEventListener('resize', settingsController.positionFullScreenDialogs);
window.visualViewport?.addEventListener('scroll', settingsController.positionFullScreenDialogs);
window.visualViewport?.addEventListener('resize', settingsController.repositionAccountPanel);
window.visualViewport?.addEventListener('scroll', settingsController.repositionAccountPanel);
window.visualViewport?.addEventListener('resize', resetViewportScroll);
reduce.addEventListener?.('change', settingsController.cancelDialogMotion);

document.addEventListener('scroll', event => {
  // The page itself scrolls too, and a document matches nothing.
  const target = /** @type {HTMLElement} */ (event.target);
  if (target.matches?.('.list > .list-body')) updateListScroll(target);
  else if (target.matches?.('#board:not(.board-outgoing)')) updateBoardScroll(target);
  const { menu } = store;
  if (menu && !menu.element.contains(target)) boardMenus.closeMenu(false, { animate: false });
}, true);
document.addEventListener('noticas-themechange', () => updateSettingsTheme(dialog));

renderApp();
if (loaded?.fresh) persistence.persist();
overlayHistory.attach();

async function refreshWorkspace({ haptic = false } = {}) {
  if (haptic) pulse('threshold');
  if (!sync || !store.canApplySync()) return;
  announce(t.refreshingLists);
  await sync.refresh();
  announce(sync.status.mode === 'synced' ? t.listsRefreshed : sync.status.detail || sync.status.label);
}

if (sync && shared && account.id) {
  account.prepareToLeave = () => {
    if (!saveOpenEdits()) return false;
    if (!shared.saved(store.state)) persistence.persist();
    return shared.saved(store.state);
  };
  account.hasUnsyncedWork = () => Boolean(sync.hasPendingChanges || store.waitingImages > 0);
  const POLL_CONNECTED_MS = 180_000, POLL_DISCONNECTED_BACKOFF_MS = [20_000, 40_000, 60_000, 120_000];
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let pollTimer;
  let disconnectedPollStep = 0, workspaceClosed = false;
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
    pollTimer = undefined;
    if (workspaceClosed || document.hidden || !navigator.onLine) return;
    const interval = realtime?.connected
      ? POLL_CONNECTED_MS
      : POLL_DISCONNECTED_BACKOFF_MS[Math.min(disconnectedPollStep, POLL_DISCONNECTED_BACKOFF_MS.length - 1)];
    pollTimer = setTimeout(() => {
      pollTimer = undefined;
      if (workspaceClosed || document.hidden || !navigator.onLine) return;
      if (!realtime?.connected && disconnectedPollStep < POLL_DISCONNECTED_BACKOFF_MS.length - 1) disconnectedPollStep++;
      sync.wake();
      schedulePoll();
    }, interval);
  };
  const realtime = createRealtimeWake({
    client: /** @type {import('./account.js').SupabaseClient} */ (account.client), owner: account.id, wake: delay => sync.wake(delay),
    syncedRevision: () => sync.syncedRevision,
    syncedSharedRevision: (table, id) => (table === 'noticas_shared_lists' ? shared.list(id)?.syncedRevision ?? null
      : table === 'noticas_shared_categories' ? shared.categoryRevision(id) : null),
    isHidden: () => document.hidden,
    onConnectedChange: connected => { if (connected) disconnectedPollStep = 0; schedulePoll(); },
  });
  /** @type {(() => void) | null} */
  let disposePullToRefresh = null;
  account.closeWorkspace = () => {
    workspaceClosed = true;
    saveOpenEdits();
    clearTimeout(pollTimer);
    pollTimer = undefined;
    store.clearTimers();
    disposePullToRefresh?.();
    disposePullToRefresh = null;
    banners.dispose();
    overlayHistory.dispose();
    haptics.dispose();
    shareInvites.dispose();
    remindersBridge.dispose();
    syncAuthRefresh();
    realtime.stop();
    sync.stop();
    shared.stop();
    images.stop();
    recordStore?.close?.();
    android?.scheduleReminders([]);
    android?.setShareTargets([]);
    void reminderPush?.stop();
  };
  account.beforeSignOut = () => reminderPush?.stop();
  sync.start();
  realtime.start();
  syncAuthRefresh();
  schedulePoll();
  store.appStarted = true;
  if (shared.behind || store.state !== shared.board()) shareInvites.sharedListsChanged();
  shareInvites.startSharing();
  /** @param {EventTarget | null} target */
  const canRefreshTarget = target => {
    if (!store.canApplySync() || searchScreen.open || (window.visualViewport?.scale ?? 1) !== 1) return false;
    if (!(target instanceof Element) || !target.closest('#app')
        || target.closest('textarea,input:not([type="checkbox"]),[contenteditable],.category-bar,.add-task-fab,.list-tabs')) return false;
    return (target.closest('.list-body')?.scrollTop ?? 0) < 1;
  };
  android?.readyForRefresh((x, y) => canRefreshTarget(document.elementFromPoint(x, y)), () => refreshWorkspace({ haptic: true }));
  if (!isAndroid) {
    disposePullToRefresh = attachPullToRefresh(app, {
      canStart: canRefreshTarget,
      originTop: () => app.querySelector('#board')?.getBoundingClientRect?.().top ?? 0,
      onThreshold: () => pulse('threshold'),
      onRefresh: () => refreshWorkspace(),
      reducedMotion: () => reduce.matches,
    });
  }
  for (const event of ['online', 'offline']) window.addEventListener(event, () => {
    banners.refreshSyncStatus();
    syncAuthRefresh();
    if (navigator.onLine) { disconnectedPollStep = 0; sync.wake(); }
    schedulePoll();
  });
  window.addEventListener('online', () => { void images.upload(); imageViews.refresh(); });
  void images.upload();
  for (const modal of [dialog, categoryManager]) modal.addEventListener('close', () => sync.wake());
  document.addEventListener('visibilitychange', () => {
    realtime.setVisible(!document.hidden);
    syncAuthRefresh();
    if (document.hidden) { schedulePoll(); return; }
    disconnectedPollStep = 0;
    schedulePoll();
    if (!sync.hasPendingChanges && sync.lastCheckedAt && Date.now() - sync.lastCheckedAt < RESUME_SYNC_COOLDOWN_MS) return;
    sync.wake();
  });
  for (const type of ['pointerdown', 'wheel', 'touchmove', 'keydown']) {
    window.addEventListener(type, () => store.noteInteraction(), { capture: true, passive: true });
  }
  banners.checkInitialRecoveryReminder();
} else if (account.localMode) {
  account.prepareToLeave = () => {
    if (!saveOpenEdits()) return false;
    return !store.storageError;
  };
  account.closeWorkspace = () => {
    saveOpenEdits();
    store.clearTimers();
    banners.dispose();
    overlayHistory.dispose();
    haptics.dispose();
    remindersBridge.dispose();
  };
  void images.collect(store.state).catch(() => {});
}

remindersBridge.start();
