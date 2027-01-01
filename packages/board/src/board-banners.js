// Board priority notice stack, sync progress bar, quiet release reload, and stale-tab warning.
import { STORAGE_CONFLICT } from './core.js';
import { copy as t, phrases as p } from './text.js';
import { firstTaskHint, compactDialogHTML } from './view.js';
import { reduce } from './board-motion.js';
import { SHARE_INVITE_DELAY_MS, playSound } from './sounds.js';
import { createBannerMotion, pulseBanner, slideOut } from './banner-motion.js';
import { syncCategoryManagerActions } from './category-dialog-position.js';
import { checkRecoveryReminder, dismissRecoveryReminder } from './recovery-reminder.js';
import { lookForRelease, noteQuietReload, onRelease, quietReloadAllowed, releaseReady, releasesWatched } from './release-update.js';
import { androidUpdate, checkAndroidRelease, onAndroidUpdate } from './android-update.js';
import { changes } from './changelog.js';
import { changesHTML, markChangesSeen, unseenChanges } from './whats-new.js';
import { dismissNotificationPrompt, notificationPromptDue } from './reminder-alerts.js';
import { attachStaleTabGuard } from './stale-tab-guard.js';
import { LOCAL_EXPORTED_KEY, dismissLocalBackupNotice, isLocalBackupNoticeDismissed } from './local-mode.js';
import { WELCOME_MAX_OWN_ITEMS, ownItemCount } from './welcome.js';

/**
 * @param {{
 *   doc?: Document,
 *   app: HTMLElement,
 *   dialog: HTMLDialogElement,
 *   categoryManager: HTMLDialogElement,
 *   isAndroid: boolean,
 *   android: import('./platform.js').AndroidPlatform | null,
 *   account: import('./account.js').Account,
 *   store: import('./board-store.js').BoardStore,
 *   getSync: () => import('./board-store.js').Sync | null,
 *   getLoaded: () => ReturnType<typeof import('./core.js').load> | null,
 *   getShared: () => import('./board-store.js').SharedLists | null,
 *   getDragController: () => Pick<import('./board-dispatch.js').BoardDragController, 'cancel'> | null,
 *   hasContextMenu?: (target: Element) => boolean,
 *   hasShareInvite: () => boolean,
 *   refreshShareInvite: () => void,
 *   isSharingReady: () => boolean,
 *   canApplySync: () => boolean,
 *   saveOpenEdits: (options?: { flush?: boolean }) => boolean,
 *   persist: (preferenceOnly?: boolean) => void,
 *   renderApp: import('./board-store.js').RenderApp,
 *   scheduleCatchUp: (delay?: number) => void,
 *   openDialog: (content: string | Node, returnTo?: HTMLElement | null) => void,
 *   showActionError: (message: string) => void,
 *   announce: (text: string) => void,
 *   onReady?: () => void,
 * }} deps
 */
export function createBoardBanners(deps) {
  const {
    doc = document,
    app,
    dialog,
    categoryManager,
    isAndroid,
    android,
    account,
    store,
    getSync,
    getLoaded,
    getShared,
    getDragController,
    hasContextMenu,
    hasShareInvite,
    refreshShareInvite,
    isSharingReady,
    canApplySync,
    saveOpenEdits,
    persist,
    renderApp,
    scheduleCatchUp,
    openDialog,
    showActionError,
    announce,
    onReady = () => {},
  } = deps;

  let showingRecoveryReminder = false;
  let showNextSyncCheck = false;
  let syncCheckRunning = false;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let syncCheckDelay = null;
  let offlineNoticeDismissed = false;
  let freshChanges = unseenChanges();
  let lastStaleNotice = 0;
  let stopShareInviteSound = () => {};

  const noticesChanged = createBannerMotion({
    places: [
      { banners: () => app.querySelector('#board-notices')?.children ?? [] },
      { banners: () => [app.querySelector('#share-invite')] },
    ],
    enter: banner => {
      if (banner.id !== 'share-invite') return;
      stopShareInviteSound();
      if (!banner.dataset.mode?.startsWith('offer:')) return;
      pulseBanner(banner);
      stopShareInviteSound = playSound('shareInvite', reduce.matches ? 0 : SHARE_INVITE_DELAY_MS);
    },
    leave: (banner, live) => {
      if (banner.id === 'share-invite') stopShareInviteSound();
      slideOut(banner, live, app);
    },
  });

  const showingShareInvite = () => isSharingReady() && hasShareInvite() && !showingRecoveryReminder;
  const showingWhatsNewNotice = () => freshChanges.length > 0 && !showingRecoveryReminder && !showingShareInvite();

  /** @param {boolean} active */
  function showSyncCheck(active) {
    if (syncCheckDelay !== null) {
      clearTimeout(syncCheckDelay);
      syncCheckDelay = null;
    }
    const line = doc.querySelector('#sync-progress');
    if (!active) {
      line?.classList.remove('active');
      if (syncCheckRunning) showNextSyncCheck = false;
      syncCheckRunning = false;
      return;
    }
    syncCheckRunning = true;
    if (!line || !showNextSyncCheck || store.showingLoading) return;
    syncCheckDelay = setTimeout(() => {
      syncCheckDelay = null;
      line.classList.add('active');
    }, 800);
  }

  function loadingStatus() {
    const sync = getSync();
    if (!sync || sync.hasWorkspace || sync.status.mode !== 'waiting') return '';
    if (!sync.status.detail) return t.loadingLists;
    return navigator.onLine ? t.loadingListsRetry : t.loadingListsOffline;
  }

  function refreshLoading() {
    if (!store.showingLoading) return;
    const status = loadingStatus();
    if (!status) {
      renderApp();
      return;
    }
    const text = app.querySelector('.board-loading');
    if (text && text.textContent !== status) text.textContent = status;
  }

  function refreshRecoveryReminder() {
    noticesChanged();
    if (!getSync()) return;
    const reminder = /** @type {HTMLElement | null} */ (app.querySelector('#recovery-reminder'));
    if (reminder && reminder.hidden === showingRecoveryReminder) reminder.hidden = !showingRecoveryReminder;
  }

  function localBackupReminderDue() {
    if (!account.localMode || getSync() || isLocalBackupNoticeDismissed()) return false;
    try { if (localStorage.getItem(LOCAL_EXPORTED_KEY)) return false; } catch { return false; }
    return !showingWhatsNewNotice() && ownItemCount(store.state, 'local') >= WELCOME_MAX_OWN_ITEMS;
  }

  function refreshLocalBackupReminder() {
    noticesChanged();
    const reminder = /** @type {HTMLElement | null} */ (app.querySelector('#local-backup-reminder'));
    if (!reminder) return;
    const show = localBackupReminderDue();
    if (reminder.hidden === show) reminder.hidden = !show;
  }

  function dismissLocalBackupReminderBanner() {
    const focused = app.querySelector('#local-backup-reminder')?.contains(doc.activeElement);
    dismissLocalBackupNotice();
    refreshLocalBackupReminder();
    if (focused) /** @type {HTMLElement | null} */ (app.querySelector('#board'))?.focus({ preventScroll: true });
    announce('Reminder dismissed. You can export a backup or create an account anytime in Settings.');
  }

  function hideRecoveryReminder() {
    const focused = app.querySelector('#recovery-reminder')?.contains(doc.activeElement);
    showingRecoveryReminder = false;
    refreshRecoveryReminder();
    refreshWhatsNewNotice();
    refreshLocalBackupReminder();
    refreshNotificationPrompt();
    if (focused) /** @type {HTMLElement | null} */ (app.querySelector('#board'))?.focus({ preventScroll: true });
  }

  function dismissRecoveryReminderBanner() {
    if (account.id) dismissRecoveryReminder(account.id);
    hideRecoveryReminder();
    announce('Reminder dismissed. You can create a recovery code anytime in Settings, Account.');
  }

  function refreshWhatsNewNotice() {
    noticesChanged();
    const notice = /** @type {HTMLElement | null} */ (app.querySelector('#whats-new-notice'));
    const show = showingWhatsNewNotice();
    if (notice && notice.hidden === show) notice.hidden = !show;
  }

  function seeChanges() {
    if (!freshChanges.length) return;
    const focused = app.querySelector('#whats-new-notice')?.contains(doc.activeElement);
    markChangesSeen();
    freshChanges = [];
    refreshWhatsNewNotice();
    refreshLocalBackupReminder();
    refreshNotificationPrompt();
    if (focused) /** @type {HTMLElement | null} */ (app.querySelector('#board'))?.focus({ preventScroll: true });
  }

  /** @param {HTMLElement} opener */
  function showWhatsNew(opener) {
    const fresh = freshChanges;
    seeChanges();
    openDialog(compactDialogHTML(t.whatsNew, changesHTML(changes, { fresh, newLabel: t.whatsNewTag }), null, { headerClose: true }), opener);
    /** @type {HTMLElement | null} */ (dialog.querySelector('#dialog-title'))?.focus({ preventScroll: true });
  }

  function refreshNotificationPrompt() {
    noticesChanged();
    if (!getSync()) return;
    const prompt = /** @type {HTMLElement | null} */ (app.querySelector('#notification-prompt'));
    const show = !android && !showingRecoveryReminder && !showingShareInvite() && !showingWhatsNewNotice()
      && notificationPromptDue({ state: store.state, owner: account.id });
    if (prompt && prompt.hidden === show) prompt.hidden = !show;
  }

  function hideNotificationPrompt() {
    const focused = app.querySelector('#notification-prompt')?.contains(doc.activeElement);
    if (account.id) dismissNotificationPrompt(account.id);
    refreshNotificationPrompt();
    if (focused) /** @type {HTMLElement | null} */ (app.querySelector('#board'))?.focus({ preventScroll: true });
  }

  function refreshSyncStatus() {
    noticesChanged();
    const sync = getSync();
    if (!sync) return;
    const { storageError, waitingImages } = store;
    const { mode, label, detail } = sync.status;
    const needsReview = mode === 'conflict';
    const needsAttention = ['password', 'error', 'update', 'reload'].includes(mode) && !storageError && !sync.error;
    const offline = !navigator.onLine && (sync.hasPendingChanges || waitingImages > 0) && !storageError && !sync.error;
    if (!offline) offlineNoticeDismissed = false;
    const pausedForRelease = needsAttention && mode === 'update' && releasesWatched();
    if (pausedForRelease) lookForRelease();
    const latestApk = androidUpdate();
    const offerDownload = isAndroid && needsAttention && mode === 'update' && Boolean(latestApk);
    if (isAndroid && needsAttention && mode === 'update') void checkAndroidRelease({ urgent: true });
    const offerReload = !isAndroid && (mode === 'update' || mode === 'reload') && needsAttention;
    const offerDetails = needsReview || (needsAttention && mode !== 'update' && !offerReload);
    const attentionNotice = pausedForRelease ? (releaseReady() ? t.syncPausedReload : t.syncPausedWaiting)
      : mode === 'update' && !isAndroid ? `${detail} ${t.reloadToUpdate}`
      : mode === 'reload' ? `${detail} ${isAndroid ? t.reopenToRetry : t.reloadToRetry}` : detail || label;
    const showOffline = offline && !needsReview && !needsAttention && !offlineNoticeDismissed;
    const message = needsReview ? (sync.conflict?.older ? t.syncOlderCloudNotice : t.syncReviewNotice)
      : needsAttention ? attentionNotice
      : showOffline ? t.syncOfflineNotice : '';

    const notice = /** @type {HTMLElement | null} */ (app.querySelector('#sync-notice'));
    if (notice) {
      const text = /** @type {HTMLElement | null} */ (notice.querySelector(':scope > span'));
      const action = /** @type {HTMLElement | null} */ (notice.querySelector('[data-action="sync"]'));
      const reload = /** @type {HTMLElement | null} */ (notice.querySelector('[data-action="release.reload"]'));
      const download = /** @type {HTMLAnchorElement | null} */ (notice.querySelector('a.banner-action'));
      const dismiss = /** @type {HTMLElement | null} */ (notice.querySelector('[data-action="syncNotice.dismiss"]'));
      if (text) {
        if (text.textContent !== message) text.textContent = message;
        text.hidden = !message;
      }
      notice.dataset.mode = showOffline ? 'offline' : mode;
      notice.hidden = !message;
      if (action) {
        action.hidden = !offerDetails;
        const actionLabel = needsReview ? t.reviewChanges : t.details;
        const labelSpan = action.querySelector('span') ?? action;
        if (labelSpan.textContent !== actionLabel) labelSpan.textContent = actionLabel;
      }
      if (reload) reload.hidden = !offerReload;
      if (download) {
        download.hidden = !offerDownload;
        if (offerDownload && latestApk && download.getAttribute('href') !== latestApk.url) {
          download.setAttribute('href', latestApk.url);
        }
      }
      if (dismiss) dismiss.hidden = !showOffline;
    }
    const live = doc.querySelector('#sync-announcer');
    const announcement = needsReview ? `${message} Use ${t.reviewChanges} on the board.` : message;
    if (live && live.textContent !== announcement) live.textContent = announcement;
  }

  function refreshStatus() {
    noticesChanged();
    refreshLoading();
    const sync = getSync();
    const loaded = getLoaded();
    const { storageError, otherTabUnreadable } = store;
    const conflict = (storageError || sync?.error || '') === STORAGE_CONFLICT;
    if (conflict && !otherTabUnreadable) scheduleCatchUp();
    const message = conflict && !otherTabUnreadable ? '' : storageError || sync?.error || '';
    const canReload = message === STORAGE_CONFLICT;
    const detail = canReload ? t.unsavedTabChanges : message;
    const canRetry = Boolean(message) && !(sync?.readOnly ?? loaded?.readOnly);

    for (const node of doc.querySelectorAll('.storage-warning:not(.banner-leaving)')) {
      const warning = /** @type {HTMLElement} */ (node);
      const copy = warning.querySelector('.storage-warning-copy');
      const title = /** @type {HTMLElement | null} */ (copy?.querySelector('strong') ?? null);
      const text = /** @type {HTMLElement | null} */ (copy?.querySelector('span') ?? null);
      const retry = /** @type {HTMLElement | null} */ (warning.querySelector('[data-action="retry"]'));
      const reload = /** @type {HTMLElement | null} */ (warning.querySelector('[data-action="workspace.reload"]'));
      if (title) title.hidden = !canReload;
      if (text && text.textContent !== detail) text.textContent = detail;
      if (retry) retry.hidden = !canRetry;
      if (reload) reload.hidden = !canReload;
      warning.classList.toggle('can-reload', canReload);
      warning.hidden = !message;
    }
    doc.body.classList.toggle('tab-stale', canReload);
    if (canReload) getDragController()?.cancel();
    if (categoryManager.open) syncCategoryManagerActions(categoryManager);
    refreshSyncStatus();
    refreshRecoveryReminder();
    if (isSharingReady()) refreshShareInvite();
    refreshWhatsNewNotice();
    refreshLocalBackupReminder();
    refreshNotificationPrompt();
    onReady();
    const { state } = store;
    if (!firstTaskHint(state)) {
      for (const hint of doc.querySelectorAll('.list-empty-hint[data-first-task]')) {
        hint.removeAttribute('data-first-task');
        const listName = hint.closest('.list')?.getAttribute('aria-label') ?? '';
        hint.textContent = p.emptyList(listName);
      }
    }
  }

  function changesKept() {
    const sync = getSync();
    const shared = getShared();
    const { state } = store;
    const saved = shared ? shared.saved(state) : !sync?.hasPendingChanges;
    if (sync && !sync.readOnly && !saved) persist();
    return sync ? sync.readOnly || (shared ? shared.saved(state) : !sync.hasPendingChanges) : !store.storageError || Boolean(getLoaded()?.readOnly);
  }

  function quietReload() {
    if (!doc.hidden || !releaseReady() || !quietReloadAllowed() || !canApplySync() || !changesKept()) return;
    if (noteQuietReload()) location.reload();
  }

  function reloadForRelease() {
    const saved = saveOpenEdits();
    if (!saved || !changesKept()) {
      showActionError(t.saveBeforeReload);
      return;
    }
    location.reload();
  }

  function nudgeStaleWarning() {
    for (const node of doc.querySelectorAll('.storage-warning.can-reload:not([hidden])')) {
      const warning = /** @type {HTMLElement} */ (node);
      warning.classList.remove('nudge');
      void warning.offsetWidth;
      warning.classList.add('nudge');
    }
    const now = Date.now();
    if (now - lastStaleNotice < 2000) return;
    lastStaleNotice = now;
    announce(t.reloadToEdit);
  }

  function dismissOfflineNotice() {
    offlineNoticeDismissed = true;
    refreshSyncStatus();
  }

  function checkInitialRecoveryReminder() {
    if (!account.client || !account.id) return;
    void checkRecoveryReminder({ client: account.client, owner: account.id }).then(due => {
      showingRecoveryReminder = due;
      refreshRecoveryReminder();
      refreshWhatsNewNotice();
      refreshNotificationPrompt();
    }).catch(() => {});
  }

  onRelease(refreshStatus);
  doc.addEventListener('visibilitychange', quietReload);
  onRelease(quietReload);
  onAndroidUpdate(refreshStatus);
  attachStaleTabGuard({
    isStale: () => store.tabIsStale(getSync()?.error),
    onBlocked: nudgeStaleWarning,
    hasContextMenu,
  });

  function dispose() {
    if (syncCheckDelay !== null) {
      clearTimeout(syncCheckDelay);
      syncCheckDelay = null;
    }
    stopShareInviteSound();
  }

  /**
   * @param {string | undefined} action
   * @param {HTMLElement} target
   * @param {() => void} askForNotifications
   */
  function handleAction(action, target, askForNotifications) {
    switch (action) {
      case 'notificationPrompt.enable':
        hideNotificationPrompt();
        askForNotifications();
        return true;
      case 'notificationPrompt.dismiss':
        hideNotificationPrompt();
        announce('Dismissed. Noticas asks again when you set a reminder in this browser.');
        return true;
      case 'release.reload': reloadForRelease(); return true;
      case 'whatsNew.open': showWhatsNew(target); return true;
      case 'whatsNew.dismiss':
        seeChanges();
        announce(t.whatsNewDismissed);
        return true;
      case 'syncNotice.dismiss': dismissOfflineNotice(); return true;
      case 'recoveryReminder.dismiss': dismissRecoveryReminderBanner(); return true;
      case 'localBackup.dismiss': dismissLocalBackupReminderBanner(); return true;
      case 'localBackup.createAccount': account.openAuth?.('create'); return true;
      default: return false;
    }
  }

  return {
    handleAction,
    noticesChanged,
    showingShareInvite,
    showSyncCheck,
    loadingStatus,
    refreshStatus,
    refreshSyncStatus,
    refreshRecoveryReminder,
    hideRecoveryReminder,
    dismissRecoveryReminderBanner,
    refreshWhatsNewNotice,
    seeChanges,
    showWhatsNew,
    refreshNotificationPrompt,
    hideNotificationPrompt,
    dismissOfflineNotice,
    reloadForRelease,
    nudgeStaleWarning,
    checkInitialRecoveryReminder,
    dispose,
  };
}
