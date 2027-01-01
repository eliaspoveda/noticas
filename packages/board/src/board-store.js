// Shared runtime board state, entity lookup helpers, cross-tab sync/persistence pipeline, and overlay blocker registry.
import { STORAGE_CONFLICT, STORAGE_KEY, isArchivedCategory, isArchivedList, load, save } from './core.js';
import { copy as t } from './text.js';

const INTERACTION_PAUSE_MS = 450;
const OTHER_TAB_RETRY_MS = 400;

/**
 * @typedef {import('./core.js').Workspace} Workspace
 * @typedef {import('./core.js').Category} Category
 * @typedef {import('./core.js').List} List
 * @typedef {import('./core.js').Item} Item
 * @typedef {{ category: Category, list: List, task: Item }} LocatedItem
 * @typedef {{ id: string, name: string, category: Category, lists: List[] }} ListGroup
 *
 * @typedef {import('./task-screen.js').TaskScreen & { taskId: string, trackHistoryAfterBack?: boolean }} OpenTaskScreen
 *
 * @typedef {object} OpenMenu The popover menu that is open.
 * @property {HTMLElement} element
 * @property {HTMLElement} backdrop
 * @property {HTMLElement} trigger
 * @property {string} kind
 * @property {{ x: number, y: number }} [point]
 * @property {string} collapsedTransform
 * @property {string[] | null} batch The items it acts on, when it was opened on one of several selected.
 *
 * Ends the inline edit or draft that is open. It returns false when that has to stay open.
 * @typedef {(options?: { cancel?: boolean, focus?: boolean, submit?: boolean, escape?: boolean, flush?: boolean }) => boolean | void} FinishInlineEdit
 *
 * @typedef {object} BoardStore
 * @property {Workspace} state The board: the workspace with shared lists filled in.
 * @property {string} storageError
 * @property {boolean} otherTabUnreadable
 * @property {boolean} boardBehind
 * @property {boolean} sharedBehind
 * @property {boolean} appStarted
 * @property {string | null} openArchivedListId
 * @property {boolean} showingLoading
 * @property {boolean} boardRevealed
 * @property {number} waitingImages
 * @property {Map<string, number>} expandedCompleted How many completed tasks each open completed section shows, by list ID.
 * @property {Map<string, string>} activeLists The list last shown in each category.
 * @property {Map<Promise<unknown>, string>} listArrivals
 * @property {OpenMenu | null} menu
 * @property {Animation | null} menuExit
 * @property {FinishInlineEdit | null} activeInlineEdit
 * @property {OpenTaskScreen | null} activeTaskScreen
 * @property {boolean} accountActionPending
 * @property {(categoryId: string, listId: string) => void} rememberList
 * @property {(categoryId: string) => string | null} getRememberedList
 * @property {(now?: number) => void} noteInteraction
 * @property {(until: number) => void} extendTaskMotion
 * @property {(wakeSync?: () => void) => boolean} interactionSettled
 * @property {(run: () => void, delay?: number) => void} scheduleCatchUp
 * @property {() => void} clearTimers
 * @property {(predicate: () => boolean) => void} addSyncBlocker
 * @property {() => boolean} canApplySync
 * @property {() => Category | undefined} current
 * @property {(taskId: string) => LocatedItem | null} locateTask
 * @property {(listId: string, taskId: string) => Item | undefined} findTask
 * @property {(keep?: string | null) => Category[]} destinationCategories
 * @property {(keepCategoryId?: string | null, keepListId?: string | null) => ListGroup[]} destinationListGroups
 * @property {(fromListId: string | null) => ListGroup[]} taskMoveGroups
 * @property {(syncError?: string | null) => boolean} behindOtherTab
 * @property {(syncError?: string | null) => boolean} tabIsStale
 *
 * What the app gives the parts of the board.
 * @typedef {{ addingList?: boolean, switchingCategory?: boolean, nextListId?: string, listIds?: string[] }} RenderOptions
 * @typedef {(focus?: string | null, options?: RenderOptions) => void} RenderApp Draws the board, or only the lists in `listIds`.
 * @typedef {(listId: string, options?: { animate?: boolean, reveal?: boolean, remember?: boolean, scroll?: boolean, step?: boolean }) => void} ShowList
 * @typedef {(id: string, onSelected?: () => void, options?: { keepArchivedList?: boolean, sound?: boolean }) => void} SelectCategory
 * @typedef {(id?: string | null, options?: { quietly?: boolean }) => void} FocusCategory
 * @typedef {(kind?: string, sound?: string) => void} Pulse
 *
 * @typedef {ReturnType<typeof import('./core.js').createSync>} Sync
 * @typedef {ReturnType<typeof import('./core.js').createSharedLists>} SharedLists
 */

/**
 * Finds a task and its containing category and list across all categories in `state`.
 * @param {Workspace | null | undefined} state
 * @param {string} taskId
 * @returns {LocatedItem | null}
 */
export function locateTaskInState(state, taskId) {
  for (const category of state?.categories ?? []) {
    for (const list of category.lists) {
      const task = list.tasks.find(peer => peer.id === taskId);
      if (task) return { category, list, task };
    }
  }
  return null;
}

/**
 * Finds a task and its containing list within a single category.
 * @param {Category | null | undefined} category
 * @param {string} taskId
 * @returns {{ list: List, task: Item } | null}
 */
export function findTaskIn(category, taskId) {
  for (const list of category?.lists ?? []) {
    const task = list.tasks.find(entry => entry.id === taskId);
    if (task) return { list, task };
  }
  return null;
}

/**
 * Returns non-archived categories plus `keep` (even when `keep` is archived, since an open archived category stays editable).
 * @param {Workspace | null | undefined} state
 * @param {string | null | undefined} [keep]
 * @returns {Category[]}
 */
export function destinationCategoriesInState(state, keep = state?.selectedId) {
  return (state?.categories ?? []).filter(cat => !isArchivedCategory(cat) || cat.id === keep);
}

/**
 * Groups destination lists by non-archived category (plus `keepCategoryId` and `keepListId` if open).
 * @param {Workspace | null | undefined} state
 * @param {string | null | undefined} [keepCategoryId]
 * @param {string | null} [keepListId]
 * @returns {ListGroup[]}
 */
export function destinationListGroupsInState(state, keepCategoryId = state?.selectedId, keepListId = null) {
  return destinationCategoriesInState(state, keepCategoryId)
    .map(cat => ({
      id: cat.id,
      name: cat.name,
      category: cat,
      lists: cat.lists.filter(list => !isArchivedList(list) || list.id === keepListId),
    }))
    .filter(group => group.lists.length > 0);
}

/**
 * Lists that an item in `fromListId` can move to, grouped by category in workspace order.
 * @param {Workspace | null | undefined} state
 * @param {string | null} fromListId
 * @returns {ListGroup[]}
 */
export function taskMoveGroupsInState(state, fromListId) {
  const home = state?.categories.find(cat => cat.lists.some(list => list.id === fromListId))?.id
    ?? state?.selectedId;
  return destinationListGroupsInState(state, home, fromListId)
    .map(group => ({ ...group, lists: group.lists.filter(list => list.id !== fromListId) }))
    .filter(group => group.lists.length > 0);
}

/**
 * Creates the per-board runtime state store and overlay blocker registry.
 * State fields are exposed as direct mutable properties on `store`; behavioral queries and timers remain methods.
 * @param {{
 *   initialState: Workspace,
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

  /** @type {BoardStore} */
  const store = {
    state: initialState,
    storageError: initialError,
    otherTabUnreadable: false,
    boardBehind: false,
    sharedBehind: false,
    appStarted: false,
    openArchivedListId: null,
    showingLoading: false,
    boardRevealed: false,
    waitingImages: 0,

    expandedCompleted: new Map(),
    activeLists: new Map(),
    listArrivals: new Map(),

    menu: null,
    menuExit: null,
    activeInlineEdit: null,
    activeTaskScreen: null,
    accountActionPending: false,

    rememberList(categoryId, listId) {
      store.activeLists.set(categoryId, listId);
      try { storage.setItem(listPreferencePrefix + categoryId, listId); } catch { /* Keep the current tab's preference. */ }
    },
    getRememberedList(categoryId) {
      let remembered = store.activeLists.get(categoryId) ?? null;
      if (!remembered) {
        try { remembered = storage.getItem(listPreferencePrefix + categoryId); } catch { /* Use the first list. */ }
      }
      return remembered;
    },

    noteInteraction(now = performance.now()) {
      lastInteraction = now;
    },
    extendTaskMotion(until) {
      taskMotionUntil = Math.max(taskMotionUntil, until);
    },
    interactionSettled(wakeSync) {
      const wait = Math.max(lastInteraction + INTERACTION_PAUSE_MS, taskMotionUntil) - performance.now();
      if (wait <= 0) return true;
      if (interactionWake !== null) clearTimeout(interactionWake);
      interactionWake = setTimeout(() => {
        interactionWake = null;
        wakeSync?.();
      }, wait + 20);
      return false;
    },

    scheduleCatchUp(run, delay = 0) {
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

    addSyncBlocker(predicate) {
      syncBlockers.push(predicate);
    },
    canApplySync() {
      if (store.activeInlineEdit || store.menu || store.activeTaskScreen) return false;
      return !syncBlockers.some(isBlocking => isBlocking());
    },

    current() {
      return store.state?.categories.find(c => c.id === store.state.selectedId);
    },
    locateTask(taskId) { return locateTaskInState(store.state, taskId); },
    findTask(listId, taskId) {
      return store.current()?.lists.find(list => list.id === listId)
        ?.tasks.find(item => item.id === taskId);
    },
    destinationCategories(keep = store.state?.selectedId) {
      return destinationCategoriesInState(store.state, keep);
    },
    destinationListGroups(keepCategoryId = store.state?.selectedId, keepListId = null) {
      return destinationListGroupsInState(store.state, keepCategoryId, keepListId);
    },
    taskMoveGroups(fromListId) { return taskMoveGroupsInState(store.state, fromListId); },

    behindOtherTab(syncError) {
      return (store.storageError || syncError) === STORAGE_CONFLICT;
    },
    tabIsStale(syncError) {
      return (store.storageError || syncError) === STORAGE_CONFLICT && store.otherTabUnreadable;
    },
  };

  return store;
}

/**
 * Wires local/synced workspace persistence, cross-tab storage adoption, and incoming sync workspace application
 * onto a `BoardStore`.
 * @param {{
 *   win?: Window & typeof globalThis,
 *   store: BoardStore,
 *   storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
 *   loaded: ReturnType<typeof load> | null,
 *   sync: Sync | null,
 *   shared: SharedLists | null,
 *   images: Pick<import('./image-library.js').ImageLibrary, 'upload'>,
 *   getToasts: () => Pick<import('./toasts.js').Toasts, 'clear'>,
 *   announce: (text: string) => void,
 *   refreshStatus: () => void,
 *   renderApp: (focus?: string | null, options?: { listIds?: string[] }) => void,
 *   takeSharedLists: () => boolean,
 *   onPersisted: (workspace: Workspace) => void,
 *   diffBoard: (previous: Workspace, next: Workspace, openArchivedListId: string | null) => ReturnType<typeof import('./sync-changes.js').boardDiff>,
 *   captureLayout: () => ReturnType<typeof import('./sync-motion.js').captureSyncLayout> | null,
 *   animateIncomingChanges: (previous: Workspace, next: Workspace, layout: ReturnType<typeof import('./sync-motion.js').captureSyncLayout> | null) => number,
 * }} deps
 */
export function createWorkspacePersistence({
  win = window, store, storage, loaded, sync, shared, images, getToasts, announce,
  refreshStatus, renderApp, takeSharedLists, onPersisted, diffBoard, captureLayout, animateIncomingChanges,
}) {
  // An account's board has both sync and shared lists; a board without one was loaded from this device's storage.
  const sharedLists = /** @type {SharedLists} */ (shared);
  const local = /** @type {ReturnType<typeof load>} */ (loaded);
  const behindOtherTab = () => store.behindOtherTab(sync?.error);
  const scheduleCatchUp = (delay = 0) => store.scheduleCatchUp(catchUpWithOtherTab, delay);

  /**
   * @param {Workspace} workspace
   * @param {boolean} [preferenceOnly]
   */
  function writeWorkspace(workspace, preferenceOnly = false) {
    if (sync) {
      const ok = sharedLists.save(workspace, preferenceOnly && !store.storageError);
      return { ok, readOnly: sync.readOnly, error: sync.error };
    }
    const result = save(storage, workspace, local.raw ?? null);
    if (!result.ok && result.invalid) throw new Error(result.error);
    if (result.ok) {
      local.raw = result.raw;
      local.readOnly = false;
      return { ok: true, readOnly: false, error: '' };
    }
    local.readOnly = Boolean(result.readOnly);
    return { ok: false, readOnly: local.readOnly, error: result.error };
  }

  function persist(preferenceOnly = false) {
    const { state } = store;
    if (!(sync?.readOnly ?? loaded?.readOnly)) store.storageError = writeWorkspace(state, preferenceOnly).error || '';
    refreshStatus();
    if (preferenceOnly) return;
    onPersisted(state);
    void images.upload();
  }

  /** Whether what a toast's Undo needs is still on the board. @param {import('./toasts.js').Toast} entry */
  function undoStillApplies(entry) {
    const { state } = store;
    const { taskMoves, listMove, completedRestore, archiveUndo, archiveListUndo } = entry;
    const deleted = entry.deletedIds ?? (entry.deletedId ? [entry.deletedId] : null);
    if (deleted) return deleted.every(id => state.trash.some(item => item.entity.id === id));
    if (taskMoves) return taskMoves.every(move => Boolean(store.locateTask(move.taskId)));
    if (listMove) {
      return Boolean(state.categories.find(cat => cat.id === listMove.categoryId)
        ?.lists.some(list => list.id === listMove.listId));
    }
    if (completedRestore) {
      return state.categories.some(cat => cat.lists.some(list => list.id === completedRestore.listId));
    }
    if (archiveUndo) {
      return isArchivedCategory(state.categories.find(cat => cat.id === archiveUndo.categoryId));
    }
    if (archiveListUndo) {
      const cat = state.categories.find(c => c.id === archiveListUndo.categoryId);
      const ids = archiveListUndo.listIds ?? (archiveListUndo.listId ? [archiveListUndo.listId] : []);
      return ids.length > 0 && ids.every(id => isArchivedList(cat?.lists.find(l => l.id === id)));
    }
    return false;
  }

  /** @param {Workspace} workspace */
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
    /** @type {Workspace | null} */
    let workspace = null;
    if (sync) workspace = sync.adopt() ? sharedLists.board(sync.workspace) : null;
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
    if (workspace.selectedId !== selectedId && workspace.categories.some(category => category.id === selectedId)) {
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
