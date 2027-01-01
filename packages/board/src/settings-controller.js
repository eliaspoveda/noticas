// #editor dialog lifecycle (openDialog, closeDialog, dismissDialog, goBackInDialog, confirmAction) and Settings
// panels (Account, Appearance, Date & Time, Recently Deleted/trash, Data & Backups, Storage, About, Sign Out,
// Delete Account, workspace restore, and Google Tasks/Keep imports).
import {
  IMAGE_NEARLY_FULL_BYTES, IMAGE_QUOTA_BYTES, MAX_IMAGE_FILES, archivedCategories, archivedLists, hasImages,
  importGoogleKeep, importGoogleTasks, isSharedList, prepareGoogleKeepImages, restoredWorkspace, sharedListsForBackup,
  withBackupSharedLists, workspaceFill, workspaceSpace,
} from './core.js';
import { accountSharedCategories, accountSharedLists, ownedUnseen, takeOverUnderWay } from './category-delete.js';
import { readRecoveryEnvelope } from './account-keys.js';
import { accountDeleteSharedHTML, sharingError } from './sharing.js';
import { copy as t, phrases as p, escapeHTML as e } from './text.js';
import { button, compactDialogHTML } from './view.js';
import {
  animateDialogClose, confirmOver, createPanelMotionController, dismissOnBackdrop, positionFullScreenDialog, snapshotAccountPanel,
} from './dialogs.js';
import { playSound, setSoundsEnabled } from './sounds.js';
import { setShowIdsEnabled } from './item-ids.js';
import { reduce } from './board-motion.js';
import { selectCategoryTabs } from './category-tabs.js';
import { signOutPrompt } from './account.js';
import { passwordField } from './password-field.js';
import { showRecoveryCodeSettings } from './recovery-code-settings.js';
import { accountForm, showAccountName, showChangeEmail, showChangePassword } from './credential-settings.js';
import {
  accountMenuHTML, appearanceHTML, attachThemePicker, attachTimeFormatPicker, attachWeekStartPicker,
  backupsHTML, dateTimeHTML, imageUsageText, localWorkspaceMenuHTML, positionAccountPanel, settingsHTML, storagePageHTML, storageSummary,
} from './settings.js';
import { aboutHTML, aboutWhatsNewHTML } from './about.js';
import { shownTrash, trashEntryDetails, trashHTML } from './trash.js';
import { count, createBackups } from './backups.js';
import { shrinkImage } from './image-shrink.js';
import { updateReminderAlerts } from './reminder-alerts.js';
import { showSyncDialog } from './sync-dialog.js';
import { closestTo, find, findAll, part } from './dom.js';

/**
 * @typedef {import('./core.js').Workspace} Workspace
 * @typedef {import('./core.js').TrashEntry} TrashEntry
 * @typedef {import('./dialogs.js').OutgoingPanel} OutgoingPanel
 * @typedef {import('./dialogs.js').PanelDirection} PanelDirection
 * @typedef {import('./board-store.js').BoardStore} BoardStore
 *
 * What closing a dialog would lose: true for the usual question, or the words of its own.
 * @typedef {boolean | { title?: string, body?: string, cancelLabel?: string, confirmLabel?: string }} DialogDirt
 *
 * @typedef {object} SettingsDeps
 * @property {Document} [doc]
 * @property {HTMLElement} app
 * @property {HTMLDialogElement} dialog
 * @property {HTMLDialogElement} categoryManager
 * @property {HTMLDialogElement} taskScreen
 * @property {HTMLDialogElement} searchScreen
 * @property {boolean} isAndroid
 * @property {Pick<import('./platform.js').AndroidPlatform, 'exportToFiles'> | null} android
 * @property {Pick<MediaQueryList, 'matches'>} narrow
 * @property {typeof import('./account.js').account} account
 * @property {BoardStore} store
 * @property {ReturnType<typeof import('./undo-history.js').createUndoHistory>} undoHistory
 * @property {import('./image-library.js').ImageLibrary} images
 * @property {{ refresh: () => void }} imageViews
 * @property {() => import('./toasts.js').Toasts} getToasts
 * @property {() => { close: (restoreFocus?: boolean, options?: { animate?: boolean }) => unknown }} getTaskSearch
 * @property {() => import('./board-store.js').Sync | null} getSync
 * @property {() => { error?: string | null } | null} getLoaded What reading the saved workspace gave, on a device without an account.
 * @property {() => import('./board-store.js').SharedLists | null} getShared
 * @property {() => {
 *   fullScreenManager: () => boolean,
 *   categoryManagerFromSettings: () => boolean,
 *   reopenAfterChildDialog: () => void,
 *   syncSidebar?: () => void,
 * }} getCategoryManager
 * @property {() => () => string[]} getOwnedSharedLists
 * @property {() => { recoveries: () => unknown[] }} getRecoveryCopies
 * @property {() => () => void} getRequestClearSharedImages
 * @property {() => () => boolean} getTakeSharedLists
 * @property {() => () => void} getSeeChanges
 * @property {() => () => void} getRefreshStatus
 * @property {() => (restoreFocus?: boolean) => void} getCloseMenu
 * @property {() => () => void} getTrackOverlayHistory
 * @property {() => () => void} getReleaseOverlayHistory
 * @property {() => () => unknown} getSaveOpenEdits
 * @property {() => (workspace: Workspace) => void} getUpdateShareTargets
 * @property {() => boolean} behindOtherTab
 * @property {() => boolean} takeOtherTabWorkspace
 * @property {(workspace: Workspace) => { ok: boolean, error?: string, readOnly?: boolean }} writeWorkspace
 * @property {import('./board-dispatch.js').Dispatch} dispatch
 * @property {import('./board-store.js').RenderApp} renderApp
 * @property {import('./board-store.js').FocusCategory} focusCategory
 * @property {(text: string) => void} announce
 * @property {(message: string) => void} confirmChange
 * @property {import('./board-store.js').Pulse} pulse
 */

/** @param {SettingsDeps} deps */
export function createSettingsController(deps) {
  const {
    doc = document, app, dialog, categoryManager, taskScreen, searchScreen,
    isAndroid, android, narrow, account, store, undoHistory, images, imageViews,
    getToasts, getTaskSearch, getSync, getLoaded, getShared, getCategoryManager,
    getOwnedSharedLists, getRecoveryCopies, getRequestClearSharedImages, getTakeSharedLists,
    getSeeChanges, getRefreshStatus, getCloseMenu, getTrackOverlayHistory, getReleaseOverlayHistory,
    getSaveOpenEdits, getUpdateShareTargets, behindOtherTab, takeOtherTabWorkspace, writeWorkspace,
    dispatch, renderApp, focusCategory, announce, confirmChange, pulse,
  } = deps;

  const dialogMotion = createPanelMotionController(dialog);

  /** @type {Element | null} */
  let dialogReturn = null;
  let dialogSessionOpen = false;
  /** @type {() => DialogDirt} */
  let dialogDirty = () => false;
  let settingsScrollTop = 0;
  /** @type {boolean | null} */
  let recoveryCodeSetUp = null;

  const isSettingsPanel = () => dialog.classList.contains('account-panel-dialog');
  const desktopSidebar = () => !isAndroid && !narrow.matches && doc.documentElement.dataset.categoryTabs === 'side';
  const searchTrigger = () => find(app, desktopSidebar() ? '#desktop-sidebar-search' : '.category-actions [data-action="search"]');
  const settingsTrigger = () => find(app, desktopSidebar() ? '#desktop-sidebar-settings' : '.category-navigation > [data-action="settings"]');
  const cancelDialogMotion = () => dialogMotion.cancel();

  function syncDialogViewport() {
    if (dialog.open && dialog.querySelector(':scope > .compact-dialog-fullscreen')) {
      positionFullScreenDialog(dialog);
      return;
    }
    dialog.removeAttribute?.('data-short-viewport');
    for (const prop of ['--dialog-viewport-top', '--dialog-viewport-left', '--dialog-viewport-width', '--dialog-viewport-height']) {
      dialog.style?.removeProperty?.(prop);
    }
  }

  function positionFullScreenDialogs() {
    positionFullScreenDialog(searchScreen);
    if (store.activeTaskScreen) positionFullScreenDialog(taskScreen);
    syncDialogViewport();
  }

  function repositionAccountPanel() {
    if (dialog.open && dialog.classList.contains('account-panel-dialog')) positionAccountPanel(dialog, settingsTrigger());
    if (categoryManager.open && categoryManager.classList.contains('account-panel-dialog')) {
      positionAccountPanel(
        categoryManager,
        getCategoryManager().categoryManagerFromSettings() ? settingsTrigger() : app.querySelector('#desktop-category-archived'),
      );
    }
  }

  function prepareManagerTransition() {
    const fromSettings = dialog.open && isSettingsPanel();
    const beside = fromSettings && dialog.classList.contains('beside');
    /** @type {OutgoingPanel | null} */
    let outgoing = null;
    if (fromSettings) {
      settingsScrollTop = settingsScroller()?.scrollTop ?? settingsScrollTop;
      if (!reduce.matches) outgoing = snapshotAccountPanel(dialog, dialog.getBoundingClientRect());
    }
    if (dialog.open) closeDialog(true, { silent: true });
    return { fromSettings, beside, outgoing };
  }

  /** @param {{ outgoing: OutgoingPanel | null, beside: boolean, returnAction?: string }} options */
  function returnFromCategoryManager({ outgoing, beside, returnAction = 'category.manage' }) {
    settings(returnAction, { outgoing, fromManager: true, beside });
  }

  /** Where the page that holds the settings is scrolled to, to return to it. */
  const settingsScroller = () => find(dialog, '.settings-page')?.parentElement;

  /**
   * @param {string | Node} content
   * @param {Element | null} [returnTo] What gets focus once the dialog closes, unless a menu opened it.
   * @param {PanelDirection | 'none'} [direction] The way the panels slide, for a panel of the account's: 'none' redraws
   *   the open one in place.
   * @param {{ accountPanel?: boolean, outgoing?: OutgoingPanel | null, navigating?: boolean, beside?: boolean }} [options]
   */
  function openDialog(content, returnTo, direction, {
    accountPanel = false, outgoing: externalOutgoing = null, navigating: externalNavigating = false, beside = undefined,
  } = {}) {
    getTaskSearch().close(true, { animate: false });
    dialogReturn = store.menu?.trigger || returnTo || doc.activeElement;
    getCloseMenu()(false);
    const catMgr = getCategoryManager();
    if (categoryManager.open && categoryManager.contains(dialogReturn) && !catMgr.fullScreenManager()
      && !catMgr.categoryManagerFromSettings() && !categoryManager.classList.contains('account-panel-dialog')) {
      categoryManager.close();
    }
    delete dialog.dataset.shareEntity;
    dialog.classList.remove('dialog-closing');
    const navigating = Boolean(accountPanel && direction && (dialog.open || externalNavigating));
    const slides = navigating && direction !== 'none' && !reduce.matches;
    const from = slides && !externalNavigating ? dialog.getBoundingClientRect() : null;
    const outgoing = externalOutgoing || (from && dialog.classList.contains('account-panel-dialog') ? snapshotAccountPanel(dialog, from) : null);
    cancelDialogMotion();
    dialog.classList.toggle('dialog-navigating', navigating);
    dialog.classList.toggle('account-panel-dialog', accountPanel);
    if (accountPanel) {
      positionAccountPanel(dialog, beside !== undefined || (dialog.open && navigating) ? null : returnTo);
      if (beside !== undefined) dialog.classList.toggle('beside', beside);
    }
    if (typeof content === 'string') dialog.innerHTML = content;
    else dialog.replaceChildren(content);
    dialogDirty = () => false;
    dialogSessionOpen = true;
    dialog.showModal();
    syncDialogViewport();
    if (slides && direction) dialogMotion.start(direction, outgoing);
    getTrackOverlayHistory()();
  }

  function confirmDiscard(onConfirm = () => closeDialog(true)) {
    const dirty = dialogDirty();
    /** @type {Exclude<DialogDirt, boolean>} */
    const copy = dirty && typeof dirty === 'object' ? dirty : {};
    confirmOver(dialog, {
      id: 'discard',
      title: copy.title ?? t.discardTitle,
      body: copy.body ?? t.discardBody,
      cancelLabel: copy.cancelLabel ?? t.keepEditing,
      confirmLabel: copy.confirmLabel ?? t.discard,
      onConfirm,
      onCancel() {
        if (dialog.open) find(dialog, 'input:not([type="checkbox"],[type="radio"]),textarea')?.focus({ preventScroll: true });
      },
    });
  }

  function finalizeDialogClose() {
    if (!dialogSessionOpen) return;
    dialogSessionOpen = false;
    /** @type {HTMLDialogElement | null} */ (dialog.querySelector(':scope > .discard-confirmation'))?.close();
    cancelDialogMotion();
    const returnTo = dialog.classList.contains('account-panel-dialog') ? settingsTrigger() : dialogReturn;
    dialogReturn = null;
    dialog.classList.remove('dialog-closing', 'dialog-navigating', 'page-moving', 'account-panel-dialog', 'beside');
    syncDialogViewport();
    delete dialog.dataset.categoryTrigger;
    delete dialog.dataset.shareEntity;
    dialogDirty = () => false;
    importOnSuccess = null;
    if (categoryManager.contains(returnTo) && !categoryManager.open) getCategoryManager().reopenAfterChildDialog();
    if (categoryManager.contains(returnTo)) getToasts().render();
    if (returnTo?.isConnected && !returnTo.closest('[inert],[hidden]')) /** @type {HTMLElement} */ (returnTo).focus({ preventScroll: true });
    else find(doc, '#main')?.focus({ preventScroll: true });
  }

  function closeDialog(force = false, { silent = false } = {}) {
    if (store.accountActionPending) return;
    if (!force && dialogDirty()) {
      confirmDiscard();
      return;
    }
    /** @type {HTMLDialogElement | null} */ (dialog.querySelector(':scope > .discard-confirmation'))?.close();
    cancelDialogMotion();
    if (!silent && isSettingsPanel() && !dialog.classList.contains('dialog-closing')) playSound('bladeClose');
    dialog.close();
    finalizeDialogClose();
  }

  function dismissDialog(force = false) {
    if (store.accountActionPending) return;
    const cancelRemoval = find(dialog, '#cancel-remove-recovery');
    if (cancelRemoval) return cancelRemoval.click();
    const content = dialog.classList.contains('account-panel-dialog') ? dialog.firstElementChild
      : dialog.querySelector(':scope > :is(.list-reorder,.new-list-page)');
    if (!content || reduce.matches) return closeDialog(force);
    if (dialog.classList.contains('dialog-closing')) return;
    if (!force && dialogDirty()) {
      confirmDiscard();
      return;
    }
    cancelDialogMotion();
    if (isSettingsPanel()) playSound('bladeClose');
    animateDialogClose(dialog, {
      closingClass: 'dialog-closing',
      getAnimations: () => [...dialog.getAnimations(), ...content.getAnimations()],
      stillClosing: () => content.isConnected && dialog.classList.contains('dialog-closing'),
      onFinish: () => closeDialog(force),
    });
  }

  function goBackInDialog() {
    const back = find(dialog, '[data-action="dialog.back"]');
    if (!back) return false;
    back.click();
    return true;
  }

  /** @param {import('./dialogs.js').ConfirmActionOptions} options */
  function confirmAction({ id, title, body, confirmLabel, danger = true, returnTo, onConfirm }) {
    if (dialog.open) return confirmOver(dialog, { id, title, body, confirmLabel, danger, opener: returnTo, onConfirm });
    const actions = `${button('dialog.close', t.cancel, null, 'secondary-button')}
      <button type="button" class="${danger ? 'danger-button' : 'primary-button'}" id="confirm-action">${e(confirmLabel)}</button>`;
    openDialog(compactDialogHTML(title, `<p class="dialog-description">${e(body)}</p>`, actions), returnTo);
    find(dialog, '[data-action="dialog.close"]')?.focus();
    const confirmBtn = find(dialog, '#confirm-action');
    if (confirmBtn) {
      confirmBtn.onclick = () => {
        closeDialog(true);
        onConfirm();
      };
    }
  }

  // ---- Settings panels, Backups, Imports, Storage, Trash, and Account flows ----

  /** @param {string | null} [returnAction] The row's action, or none for the title. */
  function focusSettingsRow(returnAction) {
    const row = returnAction ? find(dialog, `[data-action="${CSS.escape(returnAction)}"]`) : null;
    (row || find(dialog, '#dialog-title'))?.focus({ preventScroll: true });
    if (row) row.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  }

  /**
   * @param {string | Node} content
   * @param {PanelDirection | 'none'} [direction]
   * @param {{
   *   outgoing?: OutgoingPanel | null, navigating?: boolean, beside?: boolean, onBack?: (() => void) | null, focus?: string | null,
   * }} [options] With `focus`, the row with that action gets focus, or the title when it is null.
   */
  function openSettingsSurface(content, direction, {
    outgoing = null, navigating = false, beside = undefined, onBack = null, focus = undefined,
  } = {}) {
    if (direction === 'forward') settingsScrollTop = settingsScroller()?.scrollTop ?? settingsScrollTop;
    openDialog(content, settingsTrigger(), direction, { accountPanel: true, outgoing, navigating, beside });
    if (onBack) {
      const back = find(dialog, '[data-action="dialog.back"]');
      if (back) {
        back.onclick = () => {
          if (dialogDirty()) {
            confirmDiscard(() => { dialogDirty = () => false; onBack(); });
            return;
          }
          onBack();
        };
      }
    }
    if (focus !== undefined) focusSettingsRow(focus);
  }

  /** @type {(() => void) | null} */
  let importOnBack = null;
  /** @type {(() => void) | null} */
  let importOnSuccess = null;

  /** @param {string} action @param {string} content */
  function openBackupsPanel(action, content) {
    openSettingsSurface(content, 'forward', { onBack: importOnBack ?? (() => showBackups(action)) });
  }

  /** @param {string} action @param {string} content */
  function openSettingsPanel(action, content) {
    openSettingsSurface(content, 'forward', { onBack: () => settings(action) });
  }

  /** @param {string} action @param {string} content @param {PanelDirection | 'none'} [direction] */
  function openAccountDetails(action, content, direction = 'forward') {
    openSettingsSurface(content, direction, { onBack: () => showAccountMenu(action) });
  }

  const showImageQuota = () => images.synced || account.localMode;

  function showImageUsage() {
    void images.usage().then(used => {
      if (used === null) return;
      const fill = workspaceFill(store.state);
      const summary = dialog.querySelector('.storage-summary');
      if (summary?.isConnected) {
        const { share, nearlyFull } = storageSummary(fill, used);
        summary.textContent = nearlyFull ? p.spaceUsage(share) : '';
        summary.toggleAttribute('data-nearly-full', nearlyFull);
      }
      const share = dialog.querySelector('.storage-share');
      if (share?.isConnected) {
        const { share: shareFill, nearlyFull } = storageSummary(fill, used);
        share.textContent = p.spaceUsage(shareFill);
        share.toggleAttribute('data-nearly-full', nearlyFull);
      }
      const row = dialog.querySelector('.image-usage');
      const value = row?.isConnected ? row.querySelector('.settings-value') : null;
      if (!row || !value) return;
      value.textContent = imageUsageText(used);
      value.toggleAttribute('data-nearly-full', used >= IMAGE_NEARLY_FULL_BYTES);
      find(row, '.storage-meter>span')?.style.setProperty('--share', Math.min(1, used / IMAGE_QUOTA_BYTES).toFixed(4));
    }).catch(() => {});
  }

  /**
   * @param {string} [returnAction] The row it goes back to.
   * @param {{ outgoing?: OutgoingPanel | null, fromManager?: boolean, beside?: boolean }} [options]
   */
  function settings(returnAction, { outgoing = null, fromManager = false, beside = undefined } = {}) {
    const { state } = store;
    const opening = !dialog.open && !fromManager;
    openSettingsSurface(settingsHTML({
      haptics: state.haptics,
      trashCount: shownTrash(state, new Set(getOwnedSharedLists()())).length,
      archivedCount: archivedCategories(state).length + archivedLists(state).length,
      imageUsage: showImageQuota() ? images.lastUsage() : undefined,
      spaceUsed: workspaceFill(state),
    }), returnAction ? 'back' : undefined, { outgoing, navigating: fromManager, beside });
    if (opening && isSettingsPanel()) playSound('bladeOpen');
    if (showImageQuota()) showImageUsage();
    if (returnAction) {
      const body = dialog.querySelector('.compact-dialog-body');
      if (body) body.scrollTop = settingsScrollTop;
    }
    focusSettingsRow(returnAction);
    /** @type {HTMLInputElement | null} */
    const soundsToggle = find(dialog, '#sounds-toggle');
    if (soundsToggle) {
      soundsToggle.onchange = () => {
        const { checked } = soundsToggle;
        const saved = setSoundsEnabled(checked);
        const status = dialog.querySelector('.sounds-status');
        if (status) status.textContent = saved ? '' : t.soundsSaveFailed;
        announce(checked ? t.soundsOn : t.soundsOff);
        if (checked) playSound('switchOn');
      };
    }
    /** @type {HTMLElement | null} */
    const categoryTabsPicker = find(dialog, '#category-tabs-picker');
    if (categoryTabsPicker) {
      categoryTabsPicker.onchange = ({ target }) => {
        if (!(target instanceof HTMLInputElement)) return;
        const position = target.value === 'side' ? 'side' : 'top';
        const saved = selectCategoryTabs(position);
        const status = dialog.querySelector('.category-tabs-status');
        if (status) status.textContent = saved ? '' : t.categoryTabsSaveFailed;
        getCategoryManager().syncSidebar?.();
        announce(t.categoryTabsMoved[position]);
        playSound('switchOn');
      };
    }
    /** @type {HTMLInputElement | null} */
    const showIdsToggle = find(dialog, '#show-ids-toggle');
    if (showIdsToggle) {
      showIdsToggle.onchange = () => {
        const { checked } = showIdsToggle;
        const saved = setShowIdsEnabled(checked);
        const status = dialog.querySelector('.show-ids-status');
        if (status) status.textContent = saved ? '' : t.showIdsSaveFailed;
        announce(checked ? t.showIdsOn : t.showIdsOff);
        playSound(checked ? 'switchOn' : 'switchOff');
      };
    }
    if (!android) return;
    /** @type {HTMLInputElement | null} */
    const hapticsToggle = find(dialog, '#haptics-toggle');
    if (hapticsToggle) {
      hapticsToggle.onchange = () => {
        const { checked } = hapticsToggle;
        dispatch({ type: 'haptics', enabled: checked }, {
          render: false,
          message: checked ? 'Haptic feedback enabled where supported.' : 'Haptic feedback disabled.',
        });
        if (checked) pulse('confirm');
        playSound(checked ? 'switchOn' : 'switchOff');
      };
    }
  }

  function showAppearance() {
    openSettingsPanel('settings.appearance', appearanceHTML());
    attachThemePicker(dialog);
    focusSettingsRow();
  }

  function showDateTime() {
    openSettingsPanel('settings.dateTime', dateTimeHTML());
    attachWeekStartPicker(dialog);
    attachTimeFormatPicker(dialog, () => renderApp());
    focusSettingsRow();
  }

  const ownCompletedCount = () => store.state.categories.reduce((sum, category) => sum + category.lists
    .reduce((acc, list) => acc + (isSharedList(list) ? 0 : list.tasks.filter(task => task.done).length), 0), 0);

  function purgeableTrash() {
    const owned = getOwnedSharedLists()();
    return store.state.trash.filter(item => !item.shared || owned.includes(item.shared));
  }

  /** @type {import('./backups.js').RestoreWorkspace} */
  function restoreWorkspace(workspace, pictures, sharedBackup = []) {
    if (behindOtherTab()) takeOtherTabWorkspace();
    getTakeSharedLists()();
    const currentState = store.state;
    workspace = restoredWorkspace(workspace, currentState);
    const copies = withBackupSharedLists(workspace, sharedBackup, currentState);
    workspace = copies.workspace;
    let result;
    try { result = writeWorkspace(workspace); } catch { return t.restoreFailed; }
    if (!result.ok) {
      if (result.readOnly) {
        store.storageError = result.error ?? '';
        getRefreshStatus()();
      }
      return (result.readOnly && result.error) || t.restoreFailed;
    }
    store.storageError = '';
    store.state = workspace;
    undoHistory.clear();
    updateReminderAlerts(workspace);
    getUpdateShareTargets()(workspace);
    getToasts().clear();
    closeDialog(true);
    renderApp();
    focusCategory();
    confirmChange(copies.added || copies.skipped ? p.backupRestoredShared(copies.added, copies.skipped) : t.backupRestored);
    images.collectSoon();
    if (pictures?.size) void images.restore(pictures).then(() => imageViews.refresh()).catch(() => {});
  }

  /** @param {import('./backups.js').GoogleTasksLists} lists */
  function addGoogleTasks(lists) {
    let plan;
    try { plan = importGoogleTasks(store.state, lists); }
    catch (error) { return /** @type {Error} */ (error).message; }
    if (!dispatch({ type: 'category.import', categories: plan.categories }, { render: false })) return t.googleTasksFailed;
    const onImported = importOnSuccess;
    importOnSuccess = null;
    onImported?.();
    closeDialog(true);
    renderApp();
    focusCategory();
    confirmChange(t.googleTasksImported(count(plan.lists, 'list'), count(plan.tasks, 'task')));
  }

  /** @param {import('./backups.js').GoogleKeepExport} parsed @param {(done: number, total: number) => void} [onProgress] @param {() => boolean} [isCurrent] */
  async function addGoogleKeep(parsed, onProgress, isCurrent = () => true) {
    /** @type {Awaited<ReturnType<typeof prepareGoogleKeepImages>> | null} */
    let prepared = null;
    if (parsed.imageCount > 0) {
      let maxBytes = IMAGE_QUOTA_BYTES;
      const used = images.lastUsage?.();
      if (typeof used === 'number' && used >= 0) maxBytes = Math.max(0, IMAGE_QUOTA_BYTES - used);
      prepared = await prepareGoogleKeepImages(parsed, shrinkImage, { maxFiles: MAX_IMAGE_FILES, maxBytes, onProgress });
    }
    if (!isCurrent()) return;
    let plan;
    try { plan = importGoogleKeep(store.state, parsed, prepared?.itemImages ?? new Map()); }
    catch (error) { return /** @type {Error} */ (error).message; }
    if (!dispatch({ type: 'category.import', categories: plan.categories }, { render: false })) return t.googleKeepFailed;
    const onImported = importOnSuccess;
    importOnSuccess = null;
    onImported?.();
    closeDialog(true);
    renderApp();
    focusCategory();
    const droppedImages = (prepared?.skippedImages ?? 0) + (prepared?.quotaSkipped ?? 0);
    const baseMsg = t.googleKeepImported(count(plan.lists, 'list'), count(plan.notes + plan.tasks, 'item'));
    const imageNote = droppedImages > 0
      ? ` ${count(droppedImages, 'image')} couldn’t be imported${prepared?.quotaSkipped ? ' (storage full)' : ''}.`
      : '';
    confirmChange(`${baseMsg}${imageNote}`);
    if (prepared?.pictures.size) {
      images.collectSoon();
      void images.restore(prepared.pictures).then(() => imageViews.refresh()).catch(() => {});
    }
  }

  const backups = createBackups({
    dialog,
    openPanel: openBackupsPanel,
    restore: restoreWorkspace,
    exportToFiles: android?.exportToFiles,
    announce,
    confirm: message => { confirmChange(message); getRefreshStatus()(); },
    exportedKey: account.id ? `noticas.account.${account.id}.last-backup-export` : 'noticas.last-backup-export',
    canExport: () => getSync()?.hasWorkspace ?? !getLoaded()?.error,
    picture: image => images.picture(image),
    planGoogleTasks: lists => importGoogleTasks(store.state, lists),
    importGoogleTasks: addGoogleTasks,
    planGoogleKeep: parsed => importGoogleKeep(store.state, parsed),
    importGoogleKeep: addGoogleKeep,
  });

  const backupsPageHTML = () => backupsHTML({
    hasRecoveryCopies: Boolean(getRecoveryCopies().recoveries().length),
    lastExport: backups.lastExport(),
    space: workspaceSpace(store.state),
    imageUsage: showImageQuota() ? images.lastUsage() : undefined,
  });

  const storagePage = () => storagePageHTML({
    space: workspaceSpace(store.state),
    imageUsage: showImageQuota() ? images.lastUsage() : undefined,
    completed: ownCompletedCount(),
    purgeable: purgeableTrash().length,
  });

  /** @param {Element} page @param {string} message */
  function redrawStorage(page, message) {
    const next = doc.createElement('div');
    next.innerHTML = storagePage();
    page.replaceWith(part(next, '.storage-page'));
    if (showImageQuota()) showImageUsage();
    find(dialog, '#dialog-title')?.focus({ preventScroll: true });
    confirmChange(message);
  }

  function confirmDeleteAllCompleted() {
    const completedCount = ownCompletedCount();
    if (!completedCount) return;
    confirmOver(dialog, {
      id: 'delete-completed',
      title: t.deleteCompletedTitle,
      body: p.deleteAllCompletedScope(completedCount),
      confirmLabel: t.delete,
      confirmAction: 'storage.confirmDeleteCompleted',
      opener: find(dialog, '[data-action="storage.deleteCompleted"]'),
      onConfirm: () => deleteAllCompleted(completedCount),
    });
  }

  /** @param {number} completedCount */
  function deleteAllCompleted(completedCount) {
    const page = dialog.querySelector('.storage-page');
    if (!page || !dispatch({ type: 'workspace.delete-completed' })) return;
    images.collectSoon();
    pulse('confirm');
    playSound('delete');
    redrawStorage(page, p.deletedCompleted(completedCount));
  }

  function accountSyncStatus() {
    const sync = getSync();
    if (!sync) return null;
    const { mode } = sync.status;
    if (mode === 'conflict') return { label: 'Needs review', danger: true, action: 'sync' };
    if (['password', 'error', 'update', 'reload'].includes(mode) || sync.error) {
      return { label: 'Sync paused', danger: true, action: 'sync' };
    }
    if (!navigator.onLine) return { label: 'Offline', danger: false, action: 'account.syncNow' };
    if (sync.hasPendingChanges || store.waitingImages > 0) return { label: 'Waiting to sync', danger: false, action: 'account.syncNow' };
    return { label: 'In sync', danger: false, action: 'account.syncNow' };
  }

  /** @param {string} [returnAction] */
  function showLocalMenu(returnAction) {
    openSettingsSurface(localWorkspaceMenuHTML(), returnAction ? 'back' : 'forward', {
      onBack: () => settings('local.menu'),
      focus: returnAction,
    });
  }

  function confirmDeleteLocalData() {
    confirmOver(dialog, {
      id: 'delete-local-data',
      title: t.localDeleteConfirmTitle,
      body: t.localDeleteConfirmBody,
      confirmLabel: t.localDeleteData,
      danger: true,
      opener: find(dialog, '[data-action="local.deleteData"]'),
      onConfirm: () => { void account.clearLocalWorkspace?.(); },
    });
  }

  /** @param {string} [returnAction] */
  function showAccountMenu(returnAction) {
    openSettingsSurface(accountMenuHTML({ recoveryCodeSetUp, syncStatus: accountSyncStatus() }), returnAction ? 'back' : 'forward', {
      onBack: () => settings('account.menu'),
      focus: returnAction,
    });
    if (account.client && account.id) {
      void readRecoveryEnvelope(account.client, account.id).then(envelope => {
        recoveryCodeSetUp = Boolean(envelope);
        const status = dialog.querySelector('.recovery-code-status');
        if (status?.isConnected) status.textContent = recoveryCodeSetUp ? '' : t.recoveryCodeNotSetUp;
      }).catch(() => {});
    }
  }

  function runSyncNow() {
    const statusEl = find(dialog, '.account-sync-status');
    if (statusEl) statusEl.textContent = 'Checking…';
    void getSync()?.refresh?.().catch(() => {}).finally(() => {
      const next = accountSyncStatus();
      if (statusEl?.isConnected && next) {
        statusEl.textContent = next.label;
        statusEl.classList.toggle('danger-text', Boolean(next.danger));
        const btn = statusEl.closest('button');
        if (btn) btn.dataset.action = next.action;
      }
    });
  }

  /** @param {string} action */
  function openRecoveryCode(action) {
    void showRecoveryCodeSettings({
      dialog,
      client: /** @type {import('./account.js').SupabaseClient} */ (account.client),
      owner: account.id,
      open: content => openAccountDetails(action, content),
      setDirty: fn => { dialogDirty = fn; },
      onSaved: hasCode => { recoveryCodeSetUp = hasCode; },
    });
  }

  /** @param {'account.name' | 'account.changePassword' | 'account.changeEmail'} action */
  function openCredentialSetting(action) {
    ({ 'account.name': showAccountName, 'account.changePassword': showChangePassword, 'account.changeEmail': showChangeEmail })[action]({
      open: (/** @type {string} */ content) => { openAccountDetails(action, content); return dialog; },
      setPending: (/** @type {boolean} */ pending) => { store.accountActionPending = pending; },
      done: (/** @type {string} */ message) => { showAccountMenu(action); confirmChange(message); },
    });
  }

  /** @param {HTMLElement} target */
  function openSyncConflictDialog(target) {
    const sync = getSync();
    if (!sync) return;
    store.activeInlineEdit?.();
    showSyncDialog({
      sync,
      workspace: store.state,
      dialog,
      close: closeDialog,
      download: backups.downloadCopy,
      open: (/** @type {string} */ content) => openDialog(content, target),
      resolved: () => { images.collectSoon(); confirmChange(t.syncConflictResolved); },
    });
  }

  /** @param {string} [returnAction] */
  function showBackups(returnAction) {
    openSettingsSurface(backupsPageHTML(), returnAction ? 'back' : 'forward', {
      onBack: () => settings('settings.backups'),
      focus: returnAction,
    });
    if (showImageQuota()) showImageUsage();
  }

  function showStorage() {
    openBackupsPanel('backup.storage', storagePage());
    if (showImageQuota()) showImageUsage();
    focusSettingsRow();
  }

  /** @param {string} [returnAction] */
  function showAbout(returnAction) {
    openSettingsSurface(aboutHTML({ headerBack: true }), returnAction ? 'back' : 'forward', {
      onBack: () => settings('settings.about'),
      focus: returnAction,
    });
  }

  function showAboutWhatsNew() {
    getSeeChanges()();
    openSettingsSurface(aboutWhatsNewHTML({ headerBack: true }), 'forward', {
      onBack: () => showAbout('about.whatsNew'),
      focus: null,
    });
  }

  function showTrash() {
    openSettingsPanel('settings.trash', trashHTML(store.state, new Set(getOwnedSharedLists()())));
    focusSettingsRow();
  }

  /** @param {string} id */
  function restoreFromTrash(id) {
    const { state } = store;
    const entry = state.trash.find(item => item.entity.id === id);
    const page = dialog.querySelector('.trash-page');
    if (!entry || !page) return;
    const { name } = trashEntryDetails(state, entry);
    const index = [...findAll(page, '[data-trash-entry]')].findIndex(row => row.dataset.trashEntry === id);
    const banner = getToasts().findUndo(item => item.deletedId === id);
    const restored = undoHistory.withoutRecording(() => dispatch(
      { type: 'undo', deletedId: id },
      { dismissBanner: banner, recordHistory: false },
    ));
    if (!restored) return;
    if (banner?.historyToken) undoHistory.reconcileToastUndo(banner.historyToken);
    pulse('confirm');
    playSound('undo');
    const next = doc.createElement('div');
    next.innerHTML = trashHTML(store.state, new Set(getOwnedSharedLists()()));
    page.replaceWith(part(next, '.trash-page'));
    const restoreButtons = [...findAll(dialog, '.trash-restore')];
    (restoreButtons[Math.min(index, restoreButtons.length - 1)] || find(dialog, '#dialog-title'))?.focus({ preventScroll: true });
    confirmChange(p.restored(name));
  }

  /** @param {string} [id] The deletion to delete for good, or all of the person's without one. */
  function confirmPurge(id) {
    const { state } = store;
    const entry = id === undefined ? null : state.trash.find(item => item.entity.id === id);
    const purgeable = purgeableTrash();
    if ((id !== undefined && !entry) || !purgeable.length) return;
    const name = entry ? trashEntryDetails(state, entry).name : '';
    const withImages = hasImages({ categories: [], trash: entry ? [entry] : purgeable });
    const opener = find(dialog, id === undefined
      ? '[data-action="trash.purgeAll"],[data-action="storage.emptyTrash"]'
      : `[data-action="trash.purge"][data-id="${CSS.escape(id)}"]`);
    confirmOver(dialog, {
      id: 'purge',
      title: entry ? p.deleteForeverTitle(name) : p.deleteAllForeverTitle(purgeable.length),
      body: entry ? p.deleteForeverBody(withImages) : p.deleteAllForeverBody(withImages),
      confirmLabel: t.deleteForever,
      confirmAction: 'trash.confirmPurge',
      opener,
      onConfirm: () => purgeFromTrash(id, name, withImages),
    });
  }

  /** @param {string | undefined} id @param {string} name @param {boolean} withImages */
  function purgeFromTrash(id, name, withImages) {
    const storageEl = id === undefined ? dialog.querySelector('.storage-page') : null;
    const page = dialog.querySelector('.trash-page');
    if (!page && !storageEl) return;
    const index = id === undefined || !page ? 0 : [...findAll(page, '[data-trash-entry]')].findIndex(row => row.dataset.trashEntry === id);
    const toasts = getToasts();
    const banner = id === undefined ? undefined : toasts.findUndo(item => item.deletedId === id);
    if (id === undefined) toasts.clear(item => item.deletedId === undefined);
    const owned = getOwnedSharedLists()();
    if (!dispatch({ type: 'trash.purge', owned, ...(id !== undefined && { deletedId: id }) }, { dismissBanner: banner })) return;
    if (withImages) { images.collectSoon(); getRequestClearSharedImages()(); }
    pulse('confirm');
    playSound('delete');
    const emptied = shownTrash(store.state, new Set(owned)).length ? t.trashEmptiedOwn : t.trashEmptied;
    if (storageEl) { redrawStorage(storageEl, emptied); return; }
    if (!page) return;
    const next = doc.createElement('div');
    next.innerHTML = trashHTML(store.state, new Set(owned));
    page.replaceWith(part(next, '.trash-page'));
    const restoreButtons = [...findAll(dialog, '.trash-restore')];
    (restoreButtons[Math.min(index, restoreButtons.length - 1)] || find(dialog, '#dialog-title'))?.focus({ preventScroll: true });
    confirmChange(id === undefined ? emptied : p.deletedForever(name));
  }

  function confirmSignOut() {
    if (dialog.querySelector(':scope > .discard-confirmation')) return;
    const sync = getSync();
    if (sync) getSaveOpenEdits()();
    const prompt = () => signOutPrompt({ pendingChanges: sync?.hasPendingChanges, waitingImages: store.waitingImages });
    const shown = prompt();
    const opener = find(dialog, '[data-action="account.signOut"]');
    const confirmation = doc.createElement('dialog');
    confirmation.className = 'discard-confirmation';
    confirmation.setAttribute('role', 'alertdialog');
    confirmation.setAttribute('aria-labelledby', 'sign-out-title');
    confirmation.setAttribute('aria-describedby', 'sign-out-detail');
    const description = `<p class="dialog-description" id="sign-out-detail">${shown.detail}</p>
      <p class="danger-text" role="alert" hidden></p>`;
    const actions = `${button('dialog.keep', t.cancel, null, '', 'autofocus')}<button type="button" id="confirm-sign-out" class="danger-text">${shown.confirm}</button>`;
    confirmation.innerHTML = compactDialogHTML(t.signOutTitle, description, actions, { titleId: 'sign-out-title' });
    /** @type {HTMLButtonElement} */
    const cancel = part(confirmation, '[data-action="dialog.keep"]');
    /** @type {HTMLButtonElement} */
    const confirm = part(confirmation, '#confirm-sign-out');
    const alert = part(confirmation, '[role="alert"]');
    const detail = part(confirmation, '#sign-out-detail');
    if (shown.unsynced) {
      void Promise.all([sync?.refresh()?.catch(() => {}), images.upload().catch(() => {})]).then(() => {
        if (!detail.isConnected || store.accountActionPending) return;
        const next = prompt();
        detail.textContent = next.detail;
        confirm.textContent = next.confirm;
      }).catch(() => {});
    }
    confirmation.addEventListener('cancel', event => { if (store.accountActionPending) event.preventDefault(); });
    confirmation.addEventListener('close', () => {
      confirmation.remove();
      opener?.focus({ preventScroll: true });
    });
    dismissOnBackdrop(confirmation, () => { if (!store.accountActionPending) confirmation.close(); }, () => true);
    confirm.onclick = async event => {
      event.stopPropagation();
      if (store.accountActionPending) return;
      store.accountActionPending = true;
      cancel.disabled = confirm.disabled = true;
      alert.hidden = true;
      const error = await account.signOut?.();
      store.accountActionPending = false;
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
    const shared = getShared();
    if (shared) getTakeSharedLists()();
    const { state } = store;
    const stake = shared ? accountSharedLists(state, account.id) : { owned: [], joined: [] };
    const categories = shared ? accountSharedCategories(state, account.id) : { owned: [], joined: [] };
    const sharing = stake.owned.length > 0 || stake.joined.length > 0 || categories.owned.length > 0 || categories.joined.length > 0;
    // Whom each list would go to and its open request, by shared list ID: undefined while the server is asked.
    /** @type {Map<string, Awaited<ReturnType<import('./board-store.js').SharedLists['heir']>> | { failed: true, name?: undefined, email?: undefined } | undefined>} */
    const heirs = new Map();
    /** @type {Map<string, Awaited<ReturnType<import('./board-store.js').SharedLists['handoverRequest']>>>} */
    const requests = new Map();
    /** @type {{ listId: string, message: string } | null} */
    let failure = null;
    let unseenTold = '';
    const description = `<p class="dialog-description">${t.deleteAccountDetail}
        <button type="button" class="delete-account-export" data-action="backup.export">${t.deleteAccountExport}</button></p>
      <p id="backup-export-error" class="danger-text" role="alert" hidden></p>
      ${sharing ? '<div class="account-delete-shared"></div>' : ''}
      <input type="email" name="email" autocomplete="username" value="${e(account.email || '')}" hidden readonly>
      ${passwordField({ id: 'delete-account-password' })}`;
    const form = accountForm({
      open(content) {
        openAccountDetails('account.delete', content);
        return dialog;
      },
      setPending: pending => { store.accountActionPending = pending; },
      title: t.deleteAccountTitle,
      submit: t.deleteAccount,
      submitClass: 'danger-button',
      submitId: 'confirm-delete-account',
      pendingLabel: t.deletingAccount,
      body: description,
      async action(fields) {
        const underWay = shared && stake.owned.length ? await takeOverUnderWay({ shared, lists: stake.owned.map(entry => entry.list) }) : null;
        getTakeSharedLists()();
        const found = shared && !underWay ? await ownedUnseen({ shared, stake, board: store.state }) : null;
        const unseen = found ? [...found.handed, ...found.offBoard].join(',') : '';
        const moreOwned = unseen && unseen !== unseenTold ? unseen.split(',').length : 0;
        if (moreOwned) {
          unseenTold = unseen;
          getTakeSharedLists()();
          const fresh = accountSharedLists(store.state, account.id);
          for (const entry of fresh.owned) {
            if (stake.owned.some(each => each.list.sharedId === entry.list.sharedId)) continue;
            stake.owned.push(entry);
            if (entry.readable) load(entry);
          }
          stake.joined = fresh.joined;
          drawShared();
        }
        return underWay ? p.accountDeleteHeld(underWay.list.name, p.person(underWay.request.name, underWay.request.email))
          : moreOwned && found ? p.accountDeleteMoreOwned(found.handed.length, found.offBoard.length)
          : account.deleteAccount?.({ password: fields.password.value });
      },
    });
    const block = find(form, '.account-delete-shared');
    function drawShared() {
      if (!shared || !block?.isConnected) return;
      stake.owned = stake.owned.filter(entry => shared.pins(entry.list.sharedId));
      block.innerHTML = accountDeleteSharedHTML({ stake, categories, heirs, requests, failure });
    }
    /** @param {{ list: import('./category-delete.js').SharedList }} entry */
    function load(entry) {
      if (!shared) return;
      const { sharedId } = entry.list;
      heirs.set(sharedId, undefined);
      void Promise.allSettled([shared.heir(sharedId), shared.handoverRequest(sharedId)]).then(([heir, request]) => {
        heirs.set(sharedId, heir.status === 'fulfilled' ? heir.value : { failed: true });
        requests.set(sharedId, request.status === 'fulfilled' ? request.value : null);
        drawShared();
      });
    }
    if (shared && block) {
      drawShared();
      for (const entry of stake.owned) if (entry.readable) load(entry);
      block.onclick = async ({ target }) => {
        /** @type {HTMLButtonElement | null} */
        const ask = closestTo(target, '[data-ask-list]');
        if (!ask || ask.disabled) return;
        ask.disabled = true;
        const { askList = '', heir: heirId = '' } = ask.dataset;
        const entry = stake.owned.find(each => each.list.sharedId === askList);
        failure = null;
        try {
          await shared.askToTakeOver(askList, heirId);
          const heir = heirs.get(askList);
          announce(p.listHandOverAsked(p.person(heir?.name, heir?.email)));
        } catch (error) {
          if (entry) failure = { listId: entry.list.id, message: sharingError(error) };
        }
        if (entry) load(entry);
      };
    }
  }

  dismissOnBackdrop(dialog, () => dismissDialog(), () => dialog.querySelector(':scope > :is(.compact-dialog,.list-reorder,.new-list-page)'));
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    if (!event.cancelable) {
      if (isSettingsPanel() && !dialog.classList.contains('dialog-closing')) playSound('bladeClose');
      if (dialog.open) dialog.close();
      finalizeDialogClose();
      return;
    }
    if (!dialog.classList.contains('account-panel-dialog') || !goBackInDialog()) dismissDialog();
  });
  dialog.addEventListener('close', () => {
    if (!dialog.open) finalizeDialogClose();
    getReleaseOverlayHistory()();
  });

  /**
   * Runs what a button in Settings, or one that opens a part of it, asks for. Returns false for any other action.
   * @param {string} action
   * @param {string} id
   * @param {HTMLElement} target
   * @param {{ hideRecoveryReminder: () => void, ownLists: (state: Workspace) => Workspace }} helpers
   */
  function handleAction(action, id, target, { hideRecoveryReminder, ownLists }) {
    switch (action) {
      case 'backup.export':
        store.activeInlineEdit?.();
        backups.exportWorkspace(ownLists(store.state), sharedListsForBackup(store.state));
        return true;
      case 'backup.restore': store.activeInlineEdit?.(); backups.showRestore(account.email); return true;
      case 'backup.googleTasks': store.activeInlineEdit?.(); backups.showGoogleTasks(); return true;
      case 'backup.googleKeep': store.activeInlineEdit?.(); backups.showGoogleKeep(); return true;
      case 'backup.markdown': store.activeInlineEdit?.(); void backups.exportMarkdown(store.state); return true;
      case 'storage.deleteCompleted': confirmDeleteAllCompleted(); return true;
      case 'storage.emptyTrash': confirmPurge(); return true;
      case 'settings.backups': showBackups(); return true;
      case 'backup.storage': showStorage(); return true;
      case 'settings.trash': showTrash(); return true;
      case 'settings.dateTime': showDateTime(); return true;
      case 'trash.restore': restoreFromTrash(id); return true;
      case 'trash.purge': confirmPurge(id); return true;
      case 'trash.purgeAll': confirmPurge(); return true;
      case 'settings.download': location.assign('./download'); return true;
      case 'settings.about': showAbout(); return true;
      case 'about.whatsNew': showAboutWhatsNew(); return true;
      case 'settings.appearance': showAppearance(); return true;
      case 'recoveryReminder.create': hideRecoveryReminder(); openRecoveryCode(action); return true;
      case 'account.recoveryCode': openRecoveryCode(action); return true;
      case 'account.syncNow': runSyncNow(); return true;
      case 'sync': openSyncConflictDialog(target); return true;
      case 'settings': if (dialog.open && isSettingsPanel()) dismissDialog(); else settings(); return true;
      case 'account.menu': showAccountMenu(); return true;
      case 'local.menu': showLocalMenu(); return true;
      case 'local.createAccount': account.openAuth?.('create'); return true;
      case 'local.signIn': account.openAuth?.('sign-in'); return true;
      case 'local.deleteData': confirmDeleteLocalData(); return true;
      case 'localBackup.export': showBackups(); return true;
      case 'account.name':
      case 'account.changePassword':
      case 'account.changeEmail': openCredentialSetting(action); return true;
      case 'account.signOut': confirmSignOut(); return true;
      case 'account.delete': confirmDeleteAccount(); return true;
      case 'dialog.close': dismissDialog(); return true;
      case 'dialog.keep': target.closest('dialog')?.close(); return true;
      default: return false;
    }
  }

  /** @param {'googleTasks' | 'googleKeep'} kind @param {{ onImported?: () => void, onClosed?: () => void }} [options] */
  function openImportFromWelcome(kind, { onImported, onClosed } = {}) {
    store.activeInlineEdit?.();
    importOnBack = () => dismissDialog();
    importOnSuccess = onImported ?? null;
    if (kind === 'googleTasks') backups.showGoogleTasks();
    else backups.showGoogleKeep();
    importOnBack = null;
    if (onClosed) dialog.addEventListener('close', onClosed, { once: true });
  }

  return {
    handleAction,
    backups,
    openImportFromWelcome,
    restoreWorkspace,
    searchTrigger,
    settingsTrigger,
    isSettingsPanel,
    getDialogReturn: () => dialogReturn,
    /** @param {Element | null | undefined} next */
    setDialogReturn: next => { dialogReturn = next ?? null; },
    /** @param {() => DialogDirt} fn */
    setDialogDirty: fn => { dialogDirty = fn; },
    prepareManagerTransition,
    returnFromCategoryManager,
    openDialog,
    closeDialog,
    dismissDialog,
    goBackInDialog,
    confirmAction,
    positionFullScreenDialogs,
    repositionAccountPanel,
    cancelDialogMotion,
    openSettingsSurface,
    openSettingsPanel,
    openBackupsPanel,
    openAccountDetails,
    settings,
    showAppearance,
    showDateTime,
    showAccountMenu,
    runSyncNow,
    openRecoveryCode,
    openCredentialSetting,
    openSyncConflictDialog,
    showBackups,
    showStorage,
    showAbout,
    showAboutWhatsNew,
    showTrash,
    restoreFromTrash,
    confirmPurge,
    confirmDeleteAllCompleted,
    confirmSignOut,
    confirmDeleteAccount,
  };
}
