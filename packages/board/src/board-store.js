// Shared runtime board state, entity lookup helpers, cross-tab sync/persistence pipeline, and overlay blocker registry.
import { STORAGE_CONFLICT, STORAGE_KEY, isArchivedCategory, isArchivedList, load, save } from './core.js';
import { copy as t } from './text.js';

const INTERACTION_PAUSE_MS = 450;
const OTHER_TAB_RETRY_MS = 400;

/**
 * Finds a task and its containing category and list across all categories in `state`.
 * @param {any} state
 * @param {string} taskId
 * @returns {{ category: any, list: any, task: any } | null}
 */
export function locateTaskInState(state, taskId) {
  for (const category of state?.categories ?? []) {
    for (const list of category.lists) {
      const task = list.tasks.find((/** @type {any} */ peer) => peer.id === taskId);
      if (task) return { category, list, task };
    }
  }
  return null;
}

/**
 * Finds a task and its containing list within a single category.
 * @param {any} category
 * @param {string} taskId
 * @returns {{ list: any, task: any } | null}
 */
export function findTaskIn(category, taskId) {
  for (const list of category?.lists ?? []) {
    const task = list.tasks.find((/** @type {any} */ entry) => entry.id === taskId);
    if (task) return { list, task };
  }
  return null;
}

/**
 * Returns non-archived categories plus `keep` (even when `keep` is archived, since an open archived category stays editable).
 * @param {any} state
 * @param {string | null | undefined} [keep]
 * @returns {any[]}
 */
export function destinationCategoriesInState(state, keep = state?.selectedId) {
  return (state?.categories ?? []).filter((/** @type {any} */ cat) => !isArchivedCategory(cat) || cat.id === keep);
}

/**
 * Groups destination lists by non-archived category (plus `keepCategoryId` and `keepListId` if open).
 * @param {any} state
 * @param {string | null | undefined} [keepCategoryId]
 * @param {string | null} [keepListId]
 * @returns {Array<{ id: string, name: string, category: any, lists: any[] }>}
 */
export function destinationListGroupsInState(state, keepCategoryId = state?.selectedId, keepListId = null) {
  return destinationCategoriesInState(state, keepCategoryId)
    .map(cat => ({
      id: cat.id,
      name: cat.name,
      category: cat,
      lists: cat.lists.filter((/** @type {any} */ list) => !isArchivedList(list) || list.id === keepListId),
    }))
    .filter(group => group.lists.length > 0);
}

/**
 * Lists that an item in `fromListId` can move to, grouped by category in workspace order.
 * @param {any} state
 * @param {string | null} fromListId
 * @returns {Array<{ id: string, name: string, category: any, lists: any[] }>}
 */
export function taskMoveGroupsInState(state, fromListId) {
  const home = state?.categories.find((/** @type {any} */ cat) => cat.lists.some((/** @type {any} */ list) => list.id === fromListId))?.id
    ?? state?.selectedId;
  return destinationListGroupsInState(state, home, fromListId)
    .map(group => ({ ...group, lists: group.lists.filter(list => list.id !== fromListId) }))
    .filter(group => group.lists.length > 0);
}

/**
 * Creates the per-board runtime state store and overlay blocker registry.
 * State fields are exposed as direct mutable properties on `store`; behavioral queries and timers remain methods.
 * @param {{
 *   initialState: any,
 *   initialError?: string,
 *   storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
 *   listPreferencePrefix: string,
 * }} options
 */
export function createBoardStore({ initialState, initialError = '', storage, listPreferencePrefix }) {
  let lastInteraction = -Infinity;
  let taskMotionUntil = -Infinity;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let interactionWake = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let catchUpTimer = null;

  /** @type {Array<() => boolean>} */
  const syncBlockers = [];

  const store = {
    /** @type {any} */
    state: initialState,
    storageError: initialError,
    otherTabUnreadable: false,
    boardBehind: false,
    sharedBehind: false,
    appStarted: false,
    /** @type {string | null} */
    openArchivedListId: null,
    showingLoading: false,
    boardRevealed: false,
    waitingImages: 0,

    /** @type {Map<string, number>} */
    expandedCompleted: new Map(),
    /** @type {Map<string, string>} */
    activeLists: new Map(),
    /** @type {Map<Promise<any>, string>} */
    listArrivals: new Map(),

    /** @type {any} */
    menu: null,
    /** @type {Animation | null} */
    menuExit: null,
    /** @type {((options?: any) => any) | null} */
    activeInlineEdit: null,
    /** @type {any} */
    activeTaskScreen: null,
    /** @type {any} */
    activeNote: null,
    /** @type {string | null} */
    activeNoteId: null,
    accountActionPending: false,

    rememberList(/** @type {string} */ categoryId, /** @type {string} */ listId) {
      store.activeLists.set(categoryId, listId);
      try { storage.setItem(listPreferencePrefix + categoryId, listId); } catch { /* Keep the current tab's preference. */ }
    },
    getRememberedList(/** @type {string} */ categoryId) {
      let remembered = store.activeLists.get(categoryId) ?? null;
      if (!remembered) {
        try { remembered = storage.getItem(listPreferencePrefix + categoryId); } catch { /* Use the first list. */ }
      }
      return remembered;
    },

    noteInteraction(now = performance.now()) {
      lastInteraction = now;
    },
    extendTaskMotion(/** @type {number} */ until) {
      taskMotionUntil = Math.max(taskMotionUntil, until);
    },
    interactionSettled(/** @type {(() => void) | undefined} */ wakeSync) {
      const wait = Math.max(lastInteraction + INTERACTION_PAUSE_MS, taskMotionUntil) - performance.now();
      if (wait <= 0) return true;
      if (interactionWake !== null) clearTimeout(interactionWake);
      interactionWake = setTimeout(() => {
        interactionWake = null;
        wakeSync?.();
      }, wait + 20);
      return false;
    },

    scheduleCatchUp(/** @type {() => void} */ run, delay = 0) {
      if (catchUpTimer === null) {
        catchUpTimer = setTimeout(() => {
          catchUpTimer = null;
          run();
        }, delay);
      }
    },

    clearTimers() {
      if (catchUpTimer !== null) { clearTimeout(catchUpTimer); catchUpTimer = null; }
      if (interactionWake !== null) { clearTimeout(interactionWake); interactionWake = null; }
    },

    addSyncBlocker(/** @type {() => boolean} */ predicate) {
      syncBlockers.push(predicate);
    },
    canApplySync() {
      if (store.activeInlineEdit || store.menu || store.activeTaskScreen || store.activeNote) return false;
      return !syncBlockers.some(isBlocking => isBlocking());
    },

    current() {
      return store.state?.categories.find((/** @type {any} */ c) => c.id === store.state.selectedId);
    },
    locateTask: (/** @type {string} */ taskId) => locateTaskInState(store.state, taskId),
    findTask(/** @type {string} */ listId, /** @type {string} */ taskId) {
      return store.current()?.lists.find((/** @type {any} */ list) => list.id === listId)
        ?.tasks.find((/** @type {any} */ item) => item.id === taskId);
    },
    destinationCategories: (/** @type {string | null | undefined} */ keep = store.state?.selectedId) =>
      destinationCategoriesInState(store.state, keep),
    destinationListGroups: (/** @type {string | null | undefined} */ keepCategoryId = store.state?.selectedId, /** @type {string | null} */ keepListId = null) =>
      destinationListGroupsInState(store.state, keepCategoryId, keepListId),
    taskMoveGroups: (/** @type {string | null} */ fromListId) => taskMoveGroupsInState(store.state, fromListId),

    behindOtherTab(/** @type {string | null | undefined} */ syncError) {
      return (store.storageError || syncError) === STORAGE_CONFLICT;
    },
    tabIsStale(/** @type {string | null | undefined} */ syncError) {
      return (store.storageError || syncError) === STORAGE_CONFLICT && store.otherTabUnreadable;
    },
  };

  return store;
}

/**
 * Wires local/synced workspace persistence, cross-tab storage adoption, and incoming sync workspace application
 * onto a `BoardStore`.
 * @param {Record<string, any>} deps
 */
export function createWorkspacePersistence({
  win = window, store, storage, loaded, sync, shared, images, getToasts, announce,
  refreshStatus, renderApp, takeSharedLists, onPersisted, diffBoard, captureLayout, animateIncomingChanges,
}) {
  const behindOtherTab = () => store.behindOtherTab(sync?.error);
  const scheduleCatchUp = (delay = 0) => store.scheduleCatchUp(catchUpWithOtherTab, delay);

  /**
   * @param {any} workspace
   * @param {boolean} [preferenceOnly]
   */
  function writeWorkspace(workspace, preferenceOnly = false) {
    if (sync) {
      const ok = shared.save(workspace, preferenceOnly && !store.storageError);
      return { ok, readOnly: sync.readOnly, error: sync.error };
    }
    const result = save(storage, workspace, loaded.raw);
    if (!result.ok && result.invalid) throw new Error(result.error);
    if (result.ok) {
      loaded.raw = result.raw;
      loaded.readOnly = false;
      return { ok: true, readOnly: false, error: '' };
    }
    loaded.readOnly = Boolean(result.readOnly);
    return { ok: false, readOnly: loaded.readOnly, error: result.error };
  }

  function persist(preferenceOnly = false) {
    const { state } = store;
    if (!(sync?.readOnly ?? loaded?.readOnly)) store.storageError = writeWorkspace(state, preferenceOnly).error || '';
    refreshStatus();
    if (preferenceOnly) return;
    onPersisted(state);
    void images.upload();
  }

  /** @param {any} entry */
  function undoStillApplies(entry) {
    const { state } = store;
    const deleted = entry.deletedIds ?? (entry.deletedId ? [entry.deletedId] : null);
    if (deleted) return deleted.every((/** @type {string} */ id) => state.trash.some((/** @type {any} */ item) => item.entity.id === id));
    if (entry.taskMoves) return entry.taskMoves.every((/** @type {any} */ move) => Boolean(store.locateTask(move.taskId)));
    if (entry.listMove) {
      return Boolean(state.categories.find((/** @type {any} */ cat) => cat.id === entry.listMove.categoryId)
        ?.lists.some((/** @type {any} */ list) => list.id === entry.listMove.listId));
    }
    if (entry.completedRestore) {
      return state.categories.some((/** @type {any} */ cat) => cat.lists.some((/** @type {any} */ list) => list.id === entry.completedRestore.listId));
    }
    if (entry.archiveUndo) {
      return isArchivedCategory(state.categories.find((/** @type {any} */ cat) => cat.id === entry.archiveUndo.categoryId));
    }
    if (entry.archiveListUndo) {
      const cat = state.categories.find((/** @type {any} */ c) => c.id === entry.archiveListUndo.categoryId);
      const ids = entry.archiveListUndo.listIds ?? (entry.archiveListUndo.listId ? [entry.archiveListUndo.listId] : []);
      return ids.length > 0 && ids.every((/** @type {string} */ id) => isArchivedList(cat?.lists.find((/** @type {any} */ l) => l.id === id)));
    }
    return false;
  }

  /** @param {any} workspace */
  function applyWorkspace(workspace) {
    const previous = store.state;
    const diff = diffBoard(previous, workspace, store.openArchivedListId);
    const redraw = diff.kind !== 'none';
    const layout = redraw ? captureLayout() : null;
    store.state = workspace;
    getToasts().clear(undoStillApplies, { keepTimed: true });
    if (redraw) renderApp(null, diff.kind === 'lists' ? { listIds: diff.listIds } : undefined);
    onPersisted(workspace);
    void images?.upload();
    if (previous?.categories.length) {
      const count = animateIncomingChanges(previous, workspace, layout);
      if (count) announce(t.syncChangesArrived);
    }
  }

  function takeOtherTabWorkspace() {
    /** @type {any} */
    let workspace = null;
    if (sync) workspace = sync.adopt() ? shared.board(sync.workspace) : null;
    else if (loaded) {
      const fresh = load(storage);
      if (!fresh.error && !fresh.fresh) {
        loaded.raw = fresh.raw;
        loaded.readOnly = false;
        workspace = fresh.state;
      }
    }
    if (!workspace) {
      store.otherTabUnreadable = true;
      refreshStatus();
      announce(STORAGE_CONFLICT);
      return false;
    }
    if (store.storageError === STORAGE_CONFLICT) store.storageError = '';
    const { selectedId } = store.state;
    if (workspace.selectedId !== selectedId && workspace.categories.some((/** @type {any} */ category) => category.id === selectedId)) {
      workspace = { ...workspace, selectedId };
    }
    store.state = workspace;
    return true;
  }

  function catchUpWithOtherTab() {
    if (!behindOtherTab() && !store.boardBehind && !store.sharedBehind) return;
    if (behindOtherTab() && store.otherTabUnreadable) return;
    if (!store.canApplySync() || !store.interactionSettled(() => sync?.wake())) {
      scheduleCatchUp(OTHER_TAB_RETRY_MS);
      return;
    }
    if (store.sharedBehind && !behindOtherTab()) {
      const previous = store.state;
      takeSharedLists();
      const board = store.state;
      store.state = previous;
      store.boardBehind = false;
      applyWorkspace(board);
      refreshStatus();
      return;
    }
    if (store.boardBehind && !behindOtherTab()) {
      store.boardBehind = false;
      renderApp();
      return;
    }
    const previous = store.state;
    if (!takeOtherTabWorkspace()) return;
    store.boardBehind = false;
    const workspace = store.state;
    store.state = previous;
    applyWorkspace(workspace);
    refreshStatus();
  }

  win.addEventListener('storage', event => {
    if (event.storageArea !== storage) return;
    if (event.key !== null && event.key !== (sync?.storageKey ?? STORAGE_KEY)) return;
    store.otherTabUnreadable = false;
    if (sync) sync.stale();
    else if (loaded) loaded.readOnly = true;
    store.storageError = STORAGE_CONFLICT;
    refreshStatus();
  });

  return {
    behindOtherTab,
    scheduleCatchUp,
    writeWorkspace,
    persist,
    undoStillApplies,
    applyWorkspace,
    takeOtherTabWorkspace,
    catchUpWithOtherTab,
  };
}
