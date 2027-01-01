// Browser history.state overlay synchronization and Android's window.noticasBack bridge.

/**
 * @param {{
 *   win?: Window & typeof globalThis,
 *   isAndroid: boolean,
 *   hasBoardOverlay: () => boolean,
 *   getActiveTaskScreen: () => import('./board-store.js').OpenTaskScreen | null,
 *   canRestoreTaskScreen: () => boolean,
 *   findTaskCategory: (taskId: string) => import('./board-store.js').Category | null | undefined,
 *   selectCategory: (categoryId: string, onSelected: () => void) => void,
 *   revealAndOpenTask: (taskId: string) => void,
 *   closeOverlaysOnHistoryBack: () => void,
 *   handleAndroidBack: () => boolean,
 * }} options
 */
export function createOverlayHistory({
  win = window,
  isAndroid,
  hasBoardOverlay,
  getActiveTaskScreen,
  canRestoreTaskScreen,
  findTaskCategory,
  selectCategory,
  revealAndOpenTask,
  closeOverlaysOnHistoryBack,
  handleAndroidBack,
}) {
  let historyBackPending = false;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let overlayHistoryTimer;

  function trackOverlayHistory() {
    if (isAndroid || historyBackPending || getActiveTaskScreen() || !win.history
        || win.navigator?.userActivation?.hasBeenActive === false) return;
    if (!win.history.state?.noticasOverlay) {
      win.history.pushState({ ...win.history.state, noticasOverlay: true }, '');
    }
  }

  function backFromScreen() {
    if (historyBackPending) return;
    historyBackPending = true;
    win.history.back();
  }

  function releaseOverlayHistory() {
    if (isAndroid || !win.history?.state?.noticasOverlay) return;
    // A menu action can close one overlay and open another in the same click.
    clearTimeout(overlayHistoryTimer);
    overlayHistoryTimer = setTimeout(() => {
      overlayHistoryTimer = undefined;
      if (win.history.state?.noticasOverlay && !hasBoardOverlay()) backFromScreen();
    }, 0);
  }

  /** @param {string} taskId */
  function trackTaskHistory(taskId) {
    const { noticasOverlay, ...entry } = win.history.state || {};
    const method = noticasOverlay ? 'replaceState' : 'pushState';
    win.history[method]({ ...entry, noticasTask: taskId }, '');
  }

  function restoreTaskScreen() {
    const taskId = win.history?.state?.noticasTask;
    const activeTaskScreen = getActiveTaskScreen();
    if (taskId === activeTaskScreen?.taskId) return;
    if (activeTaskScreen) {
      if (!activeTaskScreen.close(undefined, { fromHistory: true }) && activeTaskScreen.isDraft) {
        // Keep the draft in history while its picker or discard prompt is handled.
        win.history.pushState({ ...win.history.state, noticasTask: activeTaskScreen.taskId }, '');
      }
      return;
    }
    if (!taskId || !canRestoreTaskScreen()) return;
    const category = findTaskCategory(taskId);
    if (!category) return;
    selectCategory(category.id, () => revealAndOpenTask(taskId));
  }

  function restoreScreenFromHistory() {
    const closedInApp = historyBackPending;
    historyBackPending = false;
    clearTimeout(overlayHistoryTimer);
    overlayHistoryTimer = undefined;
    const activeTaskScreen = getActiveTaskScreen();
    // A new editor can already be open when Back from the previous screen lands.
    if (closedInApp && activeTaskScreen?.trackHistoryAfterBack) {
      activeTaskScreen.trackHistoryAfterBack = false;
      trackTaskHistory(activeTaskScreen.taskId);
      return;
    }
    if (!closedInApp && !win.history.state?.noticasOverlay && hasBoardOverlay()) {
      closeOverlaysOnHistoryBack();
    }
    restoreTaskScreen();
    if (hasBoardOverlay()) trackOverlayHistory();
  }

  function attach() {
    if (!isAndroid) {
      win.addEventListener('popstate', restoreScreenFromHistory);
      restoreTaskScreen();
    } else {
      /** @type {Window & { noticasBack?: () => boolean }} */ (win).noticasBack = handleAndroidBack;
    }
  }

  function dispose() {
    clearTimeout(overlayHistoryTimer);
    overlayHistoryTimer = undefined;
  }

  return {
    trackOverlayHistory,
    releaseOverlayHistory,
    backFromScreen,
    trackTaskHistory,
    isHistoryBackPending: () => historyBackPending,
    restoreTaskScreen,
    restoreScreenFromHistory,
    attach,
    dispose,
  };
}
