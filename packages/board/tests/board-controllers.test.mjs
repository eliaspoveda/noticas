import assert from 'node:assert/strict';
import test from 'node:test';

globalThis.matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
globalThis.CSS ??= { escape: value => String(value).replace(/[^a-zA-Z0-9_-]/g, '\\$&'), supports: () => false };
globalThis.document ??= {
  documentElement: { classList: { add() {}, remove() {}, toggle() {}, contains: () => false } },
  addEventListener() {},
  querySelector: () => null,
  querySelectorAll: () => [],
};
globalThis.window ??= { addEventListener() {}, removeEventListener() {} };

const { createBoardStore } = await import('../src/board-store.js');
const { createCategoryAndListOps } = await import('../src/category-and-list-ops.js');
const { createBoardMenus } = await import('../src/board-menus.js');
const { createShareDialogsController } = await import('../src/share-dialogs-controller.js');
const { createRemindersAndSharesBridge } = await import('../src/reminders-and-shares-bridge.js');
const { createToasts } = await import('../src/toasts.js');

function createMockDialog() {
  const listeners = new Map();
  let html = '';
  const controls = new Map();
  const dialog = {
    open: false,
    dataset: {},
    classList: { add() {}, remove() {}, contains: () => false },
    get innerHTML() { return html; },
    set innerHTML(next) {
      html = String(next);
      controls.clear();
    },
    querySelector(selector) {
      for (const id of ['confirm-category-leave', 'confirm-list-leave', 'list-delete-everyone', 'confirm-share-delete']) {
        if (selector === `#${id}` && html.includes(`id="${id}"`)) {
          if (!controls.has(selector)) controls.set(selector, { disabled: false, onclick: null });
          return controls.get(selector);
        }
      }
      return null;
    },
    querySelectorAll() { return []; },
    addEventListener(type, fn, options) {
      const list = listeners.get(type) ?? [];
      list.push({ fn, once: Boolean(options?.once) });
      listeners.set(type, list);
    },
    removeEventListener(type, fn) {
      listeners.set(type, (listeners.get(type) ?? []).filter(entry => entry.fn !== fn));
    },
    listenerCount(type) {
      return (listeners.get(type) ?? []).length;
    },
    close() {
      dialog.open = false;
      const list = [...(listeners.get('close') ?? [])];
      listeners.set('close', list.filter(entry => !entry.once));
      for (const entry of list) entry.fn();
    },
  };
  return dialog;
}

test('boardStore exposes direct mutable properties and evaluates behavioral queries against live store.state and overlay fields', () => {
  const saved = new Map();
  const store = createBoardStore({
    initialState: {
      selectedId: 'cat-1',
      categories: [{
        id: 'cat-1',
        name: 'One',
        lists: [{ id: 'list-1', name: 'Inbox', tasks: [{ id: 'task-1', title: 'Read', done: false }] }],
      }],
    },
    storage: {
      getItem: key => saved.get(key) ?? null,
      setItem: (key, value) => { saved.set(key, value); },
      removeItem: key => { saved.delete(key); },
    },
    listPreferencePrefix: 'test.pref.',
  });

  assert.equal(store.current().id, 'cat-1');
  assert.equal(store.locateTask('task-1')?.task.title, 'Read');
  assert.equal(store.canApplySync(), true);

  store.menu = { element: {} };
  assert.equal(store.canApplySync(), false);
  store.menu = null;
  assert.equal(store.canApplySync(), true);

  store.state = {
    selectedId: 'cat-2',
    categories: [{ id: 'cat-2', name: 'Two', lists: [] }],
  };
  assert.equal(store.current().name, 'Two');

  store.rememberList('cat-2', 'list-9');
  assert.equal(store.getRememberedList('cat-2'), 'list-9');
  store.clearTimers();
});

test('shareDialogsController stamps data-share-entity so stale async resolves do not clobber a reopened dialog, and guards plan?.lost + shared.names rejections', async () => {
  const dialog = createMockDialog();
  const opens = [];
  const openDialog = content => {
    dialog.open = true;
    delete dialog.dataset.shareEntity;
    dialog.innerHTML = content;
    opens.push(content);
  };

  let resolveCatA;
  const catAPromise = new Promise(resolve => { resolveCatA = resolve; });
  let resolveLeavePlan;
  const leavePlanPromise = new Promise(resolve => { resolveLeavePlan = resolve; });
  let deleteCalled = 0;

  const state = {
    selectedId: 'cat-a',
    categories: [
      {
        id: 'cat-a',
        name: 'Alpha',
        sharedCategoryId: 'shared-cat-a',
        sharedCategory: { owner: 'owner-1' },
        lists: [{ id: 'list-1', name: 'One', sharedId: 'shared-list-1', shared: { owner: 'other-user' }, tasks: [] }],
      },
      {
        id: 'cat-b',
        name: 'Beta',
        sharedCategoryId: 'shared-cat-b',
        sharedCategory: { owner: 'owner-1' },
        lists: [],
      },
    ],
  };

  const shared = {
    categoryRoom: () => ({ ok: true }),
    categoryShareCheck: () => ({ ok: true }),
    categoryPeople: id => (id === 'shared-cat-a' ? catAPromise : new Promise(() => {})),
    categoryDeletePlan: () => leavePlanPromise,
    deleteCategoryForEveryone: async () => { deleteCalled += 1; },
    list: () => ({ owner: 'other-user' }),
    people: () => new Promise(() => {}),
    names: () => Promise.reject(new Error('network down')),
    pins: () => null,
  };

  const store = { state, menu: null, sharedBehind: false };
  const controller = createShareDialogsController({
    announce() {},
    closeDialog() { dialog.open = false; delete dialog.dataset.shareEntity; },
    confirmAction() {},
    confirmChange() {},
    current: () => state.categories[0],
    dialog,
    dispatch: () => true,
    openDialog,
    renderApp() {},
    shared,
    showActionError() {},
    takeSharedLists: () => false,
    toasts: { show() {} },
    store,
    getAccount: () => ({ id: 'owner-1', name: 'Owner' }),
    clearPendingListBatch() {},
  });

  // 1. Open Share Category for cat-a, then immediately switch to cat-b before cat-a's categoryPeople resolves.
  controller.showShareCategory('cat-a');
  assert.equal(dialog.dataset.shareEntity, 'share-category:cat-a');
  controller.showShareCategory('cat-b');
  assert.equal(dialog.dataset.shareEntity, 'share-category:cat-b');
  const openCountBeforeResolve = opens.length;

  resolveCatA([{ id: 'member-1', email: 'stale@example.com', name: 'Stale Member', state: 'accepted' }]);
  await catAPromise;
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(opens.length, openCountBeforeResolve, 'stale cat-a async response must not redraw over cat-b dialog');
  assert.equal(dialog.dataset.shareEntity, 'share-category:cat-b');
  assert.equal(dialog.innerHTML.includes('stale@example.com'), false);

  // 2. confirmLeaveCategory guards plan?.lost before plan finishes loading, then proceeds once plan resolves.
  controller.confirmLeaveCategory('cat-a');
  assert.equal(dialog.dataset.shareEntity, 'leave-category:cat-a');
  const confirmBtn = dialog.querySelector('#confirm-category-leave');
  assert.ok(confirmBtn);
  await confirmBtn.onclick();
  assert.equal(deleteCalled, 0, 'clicking confirm while plan is null is safely guarded');

  resolveLeavePlan({ kept: [], lost: [{ id: 'lost-1', name: 'One' }] });
  await leavePlanPromise;
  await new Promise(resolve => setImmediate(resolve));
  await dialog.querySelector('#confirm-category-leave').onclick();
  assert.equal(deleteCalled, 1);
  assert.equal(store.sharedBehind, true);

  // 3. showShare swallows rejected shared.names(...) without unhandledRejection.
  let unhandled = null;
  const onUnhandled = err => { unhandled = err; };
  process.on('unhandledRejection', onUnhandled);
  try {
    controller.showShare('list-1');
    assert.equal(dialog.dataset.shareEntity, 'share-list:list-1');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(unhandled, null);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('remindersAndSharesBridge defers notified tasks and incoming shares while #task-screen or #search-screen is open without stacking duplicate close listeners', () => {
  const editor = createMockDialog();
  const categoryManager = createMockDialog();
  const taskScreen = createMockDialog();
  const searchScreen = createMockDialog();

  const state = {
    selectedId: 'cat-1',
    categories: [{
      id: 'cat-1',
      name: 'Personal',
      lists: [{
        id: 'list-1',
        name: 'Inbox',
        tasks: [
          { id: 'task-1', title: 'First', details: '', done: false },
          { id: 'task-2', title: 'Second', details: '', done: false },
        ],
      }],
    }],
  };

  const navigated = [];
  const openedShares = [];
  const bridge = createRemindersAndSharesBridge({
    doc: { addEventListener() {}, createElement: () => ({ className: '', setAttribute() {}, style: {}, append() {} }) },
    win: { addEventListener() {}, location: { hash: '', href: 'https://noticas.test/' }, history: { state: null, replaceState() {} } },
    app: { querySelector: () => null, querySelectorAll: () => [] },
    storage: { getItem: () => null, setItem() {}, removeItem() {} },
    android: null,
    account: { id: '' },
    toasts: { show() {} },
    undoHistory: { withoutRecording: fn => fn(), reconcileToastUndo: () => false },
    store: {
      state,
      current: () => state.categories[0],
      locateTask(taskId) {
        const task = state.categories[0].lists[0].tasks.find(item => item.id === taskId);
        return task ? { category: state.categories[0], list: state.categories[0].lists[0], task } : null;
      },
      findTask: (_listId, taskId) => state.categories[0].lists[0].tasks.find(item => item.id === taskId) ?? null,
      activeInlineEdit: null,
      activeTaskScreen: null,
      boardBehind: false,
    },
    reminderPush: null,
    blockingDialogs: () => [editor, categoryManager, taskScreen, searchScreen],
    announce() {},
    playSound() {},
    dispatch: () => true,
    selectCategory() {},
    goToTask: (categoryId, taskId) => navigated.push({ categoryId, taskId }),
    openTaskScreen: (_card, options) => {
      openedShares.push(options.prefill);
      options.onClosed({ listId: options.prefill.listId, kind: options.prefill.kind });
      return true;
    },
    getCategoryBar: () => null,
    refreshNotificationPrompt() {},
    scheduleCatchUp() {},
  });

  // 1. Multiple notified tasks arriving while #task-screen is open defer with a single close listener and open latest.
  taskScreen.open = true;
  bridge.showNotifiedTask('task-1');
  bridge.showNotifiedTask('task-2');
  assert.equal(navigated.length, 0);
  assert.equal(taskScreen.listenerCount('close'), 1, 'must not stack duplicate close listeners on #task-screen');

  taskScreen.close();
  assert.deepEqual(navigated, [{ categoryId: 'cat-1', taskId: 'task-2' }]);
  assert.equal(taskScreen.listenerCount('close'), 0);

  // 2. Multiple incoming shares arriving while #search-screen is open defer with one listener and settle superseded finishShare(null).
  searchScreen.open = true;
  const finishes = [];
  bridge.showSharedTask('First shared link', added => finishes.push(['first', added]));
  bridge.showSharedTask('Second shared link', added => finishes.push(['second', added]));
  assert.equal(openedShares.length, 0);
  assert.equal(searchScreen.listenerCount('close'), 1, 'must not stack duplicate close listeners on #search-screen');
  assert.deepEqual(finishes, [['first', null]], 'superseded share callback is settled immediately with null');

  searchScreen.close();
  assert.equal(openedShares.length, 1);
  assert.equal(openedShares[0].title, 'Second shared link');
  assert.equal(finishes.length, 2);
  assert.equal(finishes[1][0], 'second');
  assert.ok(finishes[1][1]);
});

test('toasts automatically host inside #category-manager when shown or staged while it is open', () => {
  const categoryManager = createMockDialog();
  const home = {
    children: [],
    append(node) { node.parentElement = home; },
  };
  const actions = {
    parentElement: categoryManager,
    before(node) { node.parentElement = categoryManager; node.nextElementSibling = actions; },
  };
  categoryManager.querySelector = selector => (selector === '.dialog-actions' ? actions : null);
  const notification = {
    parentElement: home,
    nextElementSibling: null,
    children: [],
    insertBefore(node) {
      if (!this.children.includes(node)) this.children.push(node);
    },
  };
  const prevCreateElement = globalThis.document.createElement;
  globalThis.document.createElement = () => ({
    className: '',
    innerHTML: '',
    getAnimations: () => [],
    addEventListener() {},
    remove() {},
    matches: () => false,
    contains: () => false,
  });
  try {
    const toasts = createToasts({
      notification,
      app: home,
      categoryManager,
      reducedMotion: () => true,
      hideTooltip() {},
      placeOutgoingSurface() {},
      fallbackFocus: () => null,
      managerFocus: () => null,
    });

    // Toast shown before manager opens stays on the board even after manager opens.
    const boardToast = { message: 'Board notice' };
    toasts.show(boardToast);
    assert.equal(boardToast.inCategoryManager, false);
    categoryManager.open = true;
    toasts.render();
    assert.equal(notification.parentElement, home);

    // Toast shown while manager is open is hosted inside #category-manager.
    const managerToast = { message: 'Deleted category' };
    toasts.show(managerToast);
    assert.equal(managerToast.inCategoryManager, true);
    assert.equal(notification.parentElement, categoryManager);

    // Staged banner while manager is open also defaults inCategoryManager to true.
    const staged = { message: 'Deleted list', undoAction: 'undo' };
    toasts.stage(staged);
    assert.equal(staged.inCategoryManager, true);
    staged.stopTimer?.();
  } finally {
    globalThis.document.createElement = prevCreateElement;
  }
});

test('shareDialogsController syncs state, rerenders, and confirms on shared category and list deletion/leave', async () => {
  const dialog = createMockDialog();

  const state = {
    selectedId: 'cat-shared',
    categories: [
      { id: 'cat-shared', name: 'Shared Cat', sharedCategoryId: 'sc-1', sharedCategory: { owner: 'owner-1' }, lists: [] },
      {
        id: 'cat-personal',
        name: 'Personal',
        lists: [
          { id: 'list-owned', name: 'Owned Shared', sharedId: 'sl-owned', shared: { owner: 'owner-1' }, tasks: [] },
          { id: 'list-joined', name: 'Joined Shared', sharedId: 'sl-joined', shared: { owner: 'other-1' }, tasks: [] },
        ],
      },
    ],
  };

  const confirmed = [];
  const returnTargets = [];
  let appRenders = 0;

  const store = { state, menu: null, sharedBehind: false };
  const shared = {
    categoryDeletePlan: () => Promise.resolve({ kept: [], lost: [] }),
    deleteCategoryForEveryone: async () => {
      state.categories = state.categories.filter(cat => cat.id !== 'cat-shared');
    },
    heirs: () => Promise.resolve([]),
    handoverRequest: () => Promise.resolve(null),
    deleteForEveryone: async () => {
      state.categories[0].lists = state.categories[0].lists.filter(list => list.id !== 'list-owned');
      return false;
    },
    leave: async () => {
      state.categories[0].lists = state.categories[0].lists.filter(list => list.id !== 'list-joined');
    },
  };

  const controller = createShareDialogsController({
    announce() {},
    closeDialog() { dialog.open = false; delete dialog.dataset.shareEntity; },
    confirmAction() {},
    confirmChange(message) { confirmed.push(message); },
    current: () => state.categories[0],
    dialog,
    dispatch: () => true,
    openDialog(content, returnTo) { dialog.innerHTML = String(content); dialog.open = true; returnTargets.push(returnTo); },
    renderApp() { appRenders++; },
    shared,
    showActionError() {},
    takeSharedLists: () => { store.sharedBehind = false; return true; },
    toasts: { show() {} },
    store,
    getAccount: () => ({ id: 'owner-1', name: 'Owner' }),
    clearPendingListBatch() {},
  });

  const trigger = { id: 'manager-btn' };

  // 1. Owner deletes shared category.
  controller.confirmLeaveCategory('cat-shared', trigger);
  await new Promise(resolve => setImmediate(resolve));
  await dialog.querySelector('#confirm-category-leave').onclick();
  assert.equal(appRenders, 1);
  assert.equal(confirmed.length, 1);
  assert.equal(returnTargets.at(-1), trigger);

  // 2. Owner deletes standalone shared list.
  controller.confirmLeaveList('list-owned', trigger);
  await new Promise(resolve => setImmediate(resolve));
  dialog.querySelector('#list-delete-everyone').onclick();
  await dialog.querySelector('#confirm-share-delete').onclick();
  assert.equal(appRenders, 2);
  assert.equal(confirmed.length, 2);
  assert.equal(returnTargets.at(-1), trigger);

  // 3. Member leaves standalone shared list.
  controller.confirmLeaveList('list-joined', trigger);
  await dialog.querySelector('#confirm-list-leave').onclick();
  assert.equal(appRenders, 3);
  assert.equal(confirmed.length, 3);
  assert.equal(returnTargets.at(-1), trigger);
});

test('categoryAndListOps shows a timed banner for shared-category list deletion and delegates standalone shared lists', () => {
  const dialog = createMockDialog();
  const categoryManager = createMockDialog();
  categoryManager.open = true;

  const state = {
    selectedId: 'cat-shared',
    categories: [{
      id: 'cat-shared',
      name: 'Shared Cat',
      sharedCategoryId: 'sc-1',
      lists: [
        { id: 'list-in-cat', name: 'Groceries', sharedId: 'sl-1', shared: { category: 'sc-1', owner: 'owner-1' }, tasks: [] },
        { id: 'list-alone', name: 'Standalone', sharedId: 'sl-2', shared: { owner: 'owner-1' }, tasks: [] },
      ],
    }],
  };

  const dispatched = [];
  const leftLists = [];

  const ops = createCategoryAndListOps({
    doc: { querySelector: () => null, getElementById: () => null },
    app: { querySelector: () => null, querySelectorAll: () => [] },
    dialog,
    categoryManager,
    narrow: { matches: false },
    store: { state, current: () => state.categories[0], menu: null, openArchivedListId: null },
    undoHistory: { batch: (_label, fn) => fn(), withoutRecording: fn => fn(), reconcileToastUndo() {}, lastToken: () => 1 },
    toasts: { dismiss() {}, dismissUndo() {}, forTarget: () => null, findUndo: () => null },
    selection: { getPendingListBatch: () => null, clearPendingListBatch() {}, takePendingListBatch: () => null },
    dispatch(action, options) { dispatched.push({ action, options }); return true; },
    showActionError() {},
    showLimitError() {},
    closeMenu() {},
    showMenu() {},
    getShared: () => ({}),
    getBoardNavigation: () => null,
    getDragController: () => null,
    getCategoryManager: () => ({ renderCategoryManager() {} }),
    getSettingsController: () => ({ closeDialog() {}, confirmAction() {}, settingsTrigger: () => null }),
    getSharedCategoryMove: () => () => false,
    getConfirmLeaveCategory: () => () => {},
    getConfirmDeleteSharedCategory: () => () => {},
    getConfirmLeaveList: () => (id, returnTo) => leftLists.push({ id, returnTo }),
    getTakeSharedLists: () => () => false,
    getClearEditedField: () => () => {},
    behindOtherTab: () => false,
    takeOtherTabWorkspace: () => false,
    renderApp() {},
    selectCategory() {},
    focusCategory() {},
    listTab: () => null,
    showList() {},
    trackListArrival() {},
    compactCategories: () => false,
    listMenuSelector: () => '',
    announce() {},
    pulse() {},
  });

  const trigger = { id: 'delete-btn' };
  assert.equal(ops.handleAction('list.delete', 'list-in-cat', trigger), true);
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].action.type, 'list.delete');
  assert.equal(dispatched[0].options.banner.timed, true);

  assert.equal(ops.handleAction('list.delete', 'list-alone', trigger), true);
  assert.deepEqual(leftLists, [{ id: 'list-alone', returnTo: trigger }]);
});

test('boardMenus.contextMenuTarget resolves both sidebar .category-tab and narrow .category-bar-tab', () => {
  const menus = createBoardMenus({
    doc: /** @type {any} */ ({}),
    narrow: /** @type {any} */ ({ matches: true }),
    account: {},
    store: { state: { selectedId: 'cat-1', categories: [] } },
    selection: {},
    overlayHistory: {},
    getShared: () => null,
    getCategoryBar: () => null,
    markOverdueMenuRows() {},
    compactCategories: () => true,
  });

  const barTab = { dataset: { id: 'cat-2' } };
  const target = {
    closest(selector) {
      return selector.includes('.category-bar-tab') ? barTab : null;
    },
  };
  assert.deepEqual(menus.contextMenuTarget(/** @type {any} */ (target)), {
    kind: 'category',
    id: 'cat-2',
    trigger: barTab,
  });
});

test('boardMenus shows Move to category on desktop, preserves right-click point, hides Sort by on unavailable lists, and offers Complete/Reopen on task batches', () => {
  const prevDoc = globalThis.document;
  const prevInnerWidth = globalThis.innerWidth;
  const prevInnerHeight = globalThis.innerHeight;
  const prevGetComputedStyle = globalThis.getComputedStyle;
  try {
    const mounted = [];
    const makeEl = tag => {
      const attrs = new Map();
      const classes = new Set();
      return {
        tagName: tag.toUpperCase(),
        style: {},
        dataset: {},
        innerHTML: '',
        offsetWidth: 200,
        offsetHeight: 160,
        isConnected: true,
        inert: false,
        classList: {
          add: (...names) => names.forEach(n => classes.add(n)),
          remove: (...names) => names.forEach(n => classes.delete(n)),
          contains: n => classes.has(n),
        },
        setAttribute: (k, v) => attrs.set(k, String(v)),
        getAttribute: k => attrs.get(k) ?? null,
        addEventListener() {},
        remove() {},
        focus() {},
        matches: () => false,
        closest: () => null,
        querySelector: () => null,
        getAnimations: () => [],
        animate: () => ({ finished: Promise.resolve(), cancel() {} }),
      };
    };
    const mockDoc = {
      documentElement: { style: { getPropertyValue: () => '' } },
      body: { append: (...nodes) => mounted.push(...nodes) },
      createElement: makeEl,
    };
    globalThis.document = /** @type {any} */ (mockDoc);
    globalThis.innerWidth = 1280;
    globalThis.innerHeight = 800;
    globalThis.getComputedStyle = /** @type {any} */ (() => ({ opacity: '1', transform: 'none' }));

    const state = {
      selectedId: 'cat-1',
      categories: [
        {
          id: 'cat-1',
          name: 'Work',
          lists: [
            {
              id: 'list-1',
              name: 'Today',
              tasks: [
                { id: 't1', title: 'Open 1', done: false },
                { id: 't2', title: 'Done 1', done: true },
                { id: 'n1', title: '', details: 'A note', kind: 'note', done: false },
              ],
            },
            { id: 'list-2', name: 'Unavailable', unavailable: 'loading', tasks: [] },
          ],
        },
        { id: 'cat-2', name: 'Home', lists: [] },
      ],
    };
    const store = createBoardStore({
      initialState: state,
      storage: { getItem: () => null, setItem() {}, removeItem() {} },
      listPreferencePrefix: 'test.menu.',
    });
    const card = { dataset: { task: 't1', listId: 'list-1' }, classList: { add() {}, remove() {} } };
    const selectedIds = ['t1', 't2', 'n1'];
    const narrow = { matches: false };
    const menus = createBoardMenus({
      doc: /** @type {any} */ (mockDoc),
      narrow: /** @type {any} */ (narrow),
      account: {},
      store,
      selection: {
        taskMenuBatch: () => selectedIds,
        selectedTaskIdsInOrder: () => selectedIds,
        clearSelection() {},
      },
      overlayHistory: { trackOverlayHistory() {}, releaseOverlayHistory() {} },
      getShared: () => null,
      getCategoryBar: () => null,
      markOverdueMenuRows() {},
      compactCategories: () => false,
    });

    const listTrigger = {
      id: '',
      dataset: { id: 'list-1' },
      isConnected: true,
      matches: () => false,
      closest: () => null,
      getAttribute: () => 'List options',
      setAttribute() {},
      getBoundingClientRect: () => ({ left: 100, right: 130, top: 40, bottom: 70, width: 30, height: 30 }),
      focus() {},
    };
    menus.showMenu('list', 'list-1', /** @type {any} */ (listTrigger), { x: 240, y: 180 });
    assert.match(store.menu.element.innerHTML, /data-action="list\.move-picker"[^>]*aria-haspopup="menu"[^>]*>.*Move to category…/);
    assert.match(store.menu.element.innerHTML, /Sort by/);

    // Opening Move to category… preserves the right-click point.
    menus.handleAction('list.move-picker', 'list-1', /** @type {any} */ (listTrigger));
    assert.equal(store.menu.kind, 'category-picker');
    assert.deepEqual(store.menu.point, { x: 240, y: 180 });

    // Unavailable lists omit both Sort by and Move to category….
    menus.showMenu('list', 'list-2', /** @type {any} */ ({ ...listTrigger, dataset: { id: 'list-2' } }));
    assert.doesNotMatch(store.menu.element.innerHTML, /Sort by/);
    assert.doesNotMatch(store.menu.element.innerHTML, /list\.move-picker/);

    // Category heading menu uses Category options as its accessible label rather than List options.
    menus.showMenu('category', 'cat-1', /** @type {any} */ ({ ...listTrigger, id: 'category-menu', dataset: { id: 'cat-1' } }));
    assert.equal(store.menu.element.getAttribute('aria-label'), 'Category options');
    assert.doesNotMatch(store.menu.element.innerHTML, /data-action="category\.archived"/);

    // Category menu omits Archived on narrow/mobile viewports too (Archived lives in Settings, sidebar, and More).
    store.state.categories[1].archivedAt = 1000;
    narrow.matches = true;
    menus.showMenu('category', 'cat-1', /** @type {any} */ ({ ...listTrigger, id: 'category-menu', dataset: { id: 'cat-1' } }));
    assert.doesNotMatch(store.menu.element.innerHTML, /data-action="category\.archived"/);
    narrow.matches = false;
    delete store.state.categories[1].archivedAt;

    // Multi-selected task batch offers Complete and Reopen for open and completed tasks.
    const taskTrigger = {
      ...listTrigger,
      matches: sel => sel === '.task-title>[data-action="task.menu"]',
      closest: sel => (sel === '.task' ? card : null),
    };
    menus.showMenu('task', null, /** @type {any} */ (taskTrigger));
    assert.match(store.menu.element.innerHTML, /data-action="task\.menu-toggle"[^>]*data-done="true"[^>]*>.*Complete 1 task/);
    assert.match(store.menu.element.innerHTML, /data-action="task\.menu-toggle"[^>]*data-done="false"[^>]*>.*Reopen 1 task/);
    store.clearTimers();
  } finally {
    globalThis.document = prevDoc;
    globalThis.innerWidth = prevInnerWidth;
    globalThis.innerHeight = prevInnerHeight;
    globalThis.getComputedStyle = prevGetComputedStyle;
  }
});

test('Manage lists says there are no lists once the last one is gone', async () => {
  const { createCategoryManagerController } = await import('../src/category-manager-controller.js');
  globalThis.MutationObserver ??= class { observe() {} disconnect() {} };
  const node = () => ({
    open: false, dataset: {}, style: { setProperty() {}, removeProperty() {} },
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    innerHTML: '', addEventListener() {}, removeEventListener() {}, setAttribute() {}, removeAttribute() {}, toggleAttribute() {},
    hasAttribute: () => false, contains: () => false, querySelector: () => null, querySelectorAll: () => [], focus() {},
  });
  const content = node();
  const categoryManager = {
    ...node(), showModal() { this.open = true; },
    querySelector: selector => (selector === '.category-manager-categories' ? content : null),
  };
  const category = { id: 'cat-1', name: 'One', lists: [] };
  const doc = { ...globalThis.document, body: node() };
  const manager = createCategoryManagerController({
    doc, app: node(), dialog: node(), categoryManager, taskScreen: node(), narrow: { matches: false },
    store: { state: { selectedId: 'cat-1', categories: [category], trash: [] }, current: () => category, menu: null, activeInlineEdit: null },
    getAccount: () => null, getToasts: () => ({ render() {} }), getDragController: () => null, getListNavigation: () => null,
    getRefreshStatus: () => () => {}, getCloseMenu: () => () => {}, getTrackOverlayHistory: () => () => {},
    compactCategories: () => false, hideTooltip() {}, pulse() {},
  });
  assert.equal(manager.openListReorder(), true);
  assert.match(content.innerHTML, /No lists to edit\./);
  assert.doesNotMatch(content.innerHTML, /undefined/);
});

test('Blocked people slides in once, and is drawn again in place as it loads', async () => {
  const { createSettingsController } = await import('../src/settings-controller.js');
  const { createShareInvitesController } = await import('../src/share-invites-controller.js');
  globalThis.getComputedStyle ??= () => ({ opacity: '1', getPropertyValue: () => '' });
  const classes = new Set();
  let slides = 0;
  const content = {
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 320, height: 480 }), querySelector: () => null,
    animate: () => { slides += 1; return { finished: Promise.resolve(), cancel() {} }; },
  };
  const node = extra => ({
    open: false, dataset: {}, style: { setProperty() {}, removeProperty() {} }, addEventListener() {}, removeAttribute() {},
    querySelector: () => null, querySelectorAll: () => [], contains: () => false,
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, ...extra,
  });
  const dialog = node({
    open: true, innerHTML: '', firstElementChild: content, showModal() {}, getBoundingClientRect: content.getBoundingClientRect,
    classList: {
      add: name => classes.add(name), remove: (...names) => names.forEach(name => classes.delete(name)),
      toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)), contains: name => name !== 'account-panel-dialog' && classes.has(name),
    },
  });
  const app = node(), categoryManager = node(), store = { menu: null, state: { categories: [], trash: [] } };
  const settings = createSettingsController({
    doc: { documentElement: { dataset: {} }, activeElement: null }, app, dialog, categoryManager, taskScreen: node(), searchScreen: node(), isAndroid: false, android: null,
    narrow: { matches: false }, account: { id: 'me' }, store, getTaskSearch: () => ({ close() {} }), getCloseMenu: () => () => {},
    getTrackOverlayHistory: () => () => {}, getCategoryManager: () => ({}), getToasts: () => ({}), getSync: () => null, getShared: () => null,
  });
  const invites = createShareInvitesController({
    doc: globalThis.document, app, dialog, store, openAccountDetails: settings.openAccountDetails,
    shared: { blockedSenders: async () => [{ id: 'p1', name: 'Pat', email: 'pat@example.com' }] },
    getAccount: () => ({ id: 'me' }), storage: { getItem: () => null, setItem() {}, removeItem() {} },
  });
  assert.equal(invites.handleAction('account.blocked', undefined, node(), () => {}), true);
  await new Promise(resolve => setTimeout(resolve));
  assert.match(dialog.innerHTML, /Pat/);
  assert.equal(slides, 1);
  assert.ok(classes.has('dialog-navigating'), 'the redraw does not play the opening motion either');
});

test('deleting a non-empty list in a shared category names the list instead of its task count', () => {
  const confirmed = [];
  const category = {
    id: 'cat-1', name: 'Work', sharedCategoryId: 'sc-1',
    lists: [{
      id: 'list-1', name: 'Groceries', sharedId: 'sl-1', shared: { category: 'sc-1', owner: 'owner-1' },
      tasks: [{ id: 't1', title: 'Milk', done: false }, { id: 't2', title: 'Eggs', done: false }],
    }],
  };
  const store = {
    state: { selectedId: 'cat-1', categories: [category], trash: [] },
    current: () => category,
  };
  const ops = createCategoryAndListOps({
    doc: globalThis.document,
    app: { querySelector: () => null },
    dialog: createMockDialog(),
    categoryManager: createMockDialog(),
    store,
    getSettingsController: () => ({ confirmAction: opts => { confirmed.push(opts); } }),
    getShared: () => null,
    compactCategories: () => false,
    dispatch: () => true,
    renderApp() {},
    pulse() {},
  });
  ops.removeEntity('list', 'list-1');
  assert.equal(confirmed.length, 1);
  assert.equal(confirmed[0].id, 'category-list-delete');
  assert.match(confirmed[0].body, /“Groceries” will be deleted for everyone in “Work”/);
});

test('settingsController cleans up #editor and restores focus on non-cancelable cancel (CloseWatcher) and native close', async () => {
  const { createSettingsController } = await import('../src/settings-controller.js');
  const classes = new Set();
  const listeners = new Map();
  let settingsFocusCount = 0;
  let openerFocusCount = 0;
  let releasedHistory = 0;

  const makeEl = (onFocus) => ({
    isConnected: true,
    closest: () => null,
    focus: () => { onFocus(); },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 40, height: 40, right: 40, bottom: 40 }),
  });
  const settingsBtn = makeEl(() => { settingsFocusCount += 1; });
  const openerBtn = makeEl(() => { openerFocusCount += 1; });

  const dialog = {
    open: false,
    dataset: {},
    innerHTML: '',
    style: { setProperty() {}, removeProperty() {} },
    classList: {
      add: (...names) => names.forEach(name => classes.add(name)),
      remove: (...names) => names.forEach(name => classes.delete(name)),
      toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)),
      contains: name => classes.has(name),
    },
    addEventListener(type, fn) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    removeAttribute() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    contains: () => false,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 320, height: 480 }),
    showModal() { this.open = true; },
    close() { this.open = false; },
  };
  const fire = (type, event = {}) => {
    for (const fn of listeners.get(type) ?? []) fn(event);
  };
  const node = extra => ({
    open: false, dataset: {}, style: { setProperty() {}, removeProperty() {} }, addEventListener() {}, removeAttribute() {},
    querySelector: () => null, querySelectorAll: () => [], contains: () => false,
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, ...extra,
  });
  const app = node({
    querySelector: selector => (selector === '.category-navigation > [data-action="settings"]' ? settingsBtn : null),
  });
  const settings = createSettingsController({
    doc: { documentElement: { dataset: {} }, activeElement: openerBtn, querySelector: () => null },
    app, dialog, categoryManager: node(), taskScreen: node(), searchScreen: node(),
    isAndroid: false, android: null, narrow: { matches: false }, account: { id: 'me' },
    store: { menu: null, accountActionPending: false, state: { categories: [], trash: [] } },
    getTaskSearch: () => ({ close() {} }), getCloseMenu: () => () => {},
    getTrackOverlayHistory: () => () => {}, getReleaseOverlayHistory: () => () => { releasedHistory += 1; },
    getCategoryManager: () => ({}), getToasts: () => ({ render() {} }), getSync: () => null, getShared: () => null,
  });

  // 1. Non-cancelable cancel event (e.g. Chromium CloseWatcher on 2nd Escape) cleans up and restores focus to Settings trigger.
  settings.openDialog('<div>Settings</div>', settingsBtn, undefined, { accountPanel: true });
  classes.add('dialog-navigating', 'page-moving');
  dialog.dataset.shareEntity = 'stale';
  fire('cancel', { cancelable: false, preventDefault() {} });
  assert.equal(dialog.open, false);
  assert.equal(classes.size, 0);
  assert.equal(dialog.dataset.shareEntity, undefined);
  assert.equal(settingsFocusCount, 1);
  // Subsequent queued close event releases history without double-focusing.
  fire('close');
  assert.equal(settingsFocusCount, 1);
  assert.equal(releasedHistory, 1);

  // 2. Direct native close (bypassing closeDialog) cleans up and restores focus to dialogReturn for non-settings dialogs.
  settings.openDialog('<div>Dialog</div>', openerBtn);
  dialog.open = false;
  fire('close');
  assert.equal(openerFocusCount, 1);
  assert.equal(releasedHistory, 2);

  // 3. Normal closeDialog finalizes once and subsequent close event does not double-focus.
  settings.openDialog('<div>Dialog 2</div>', openerBtn);
  settings.closeDialog(true);
  assert.equal(dialog.open, false);
  assert.equal(openerFocusCount, 2);
  fire('close');
  assert.equal(openerFocusCount, 2);
  assert.equal(releasedHistory, 3);
});

test('boardMenus category-bar context menu toggles compact tabs on horizontal desktop bar and sidebar collapse in vertical sidebar', async () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevInnerWidth = globalThis.innerWidth;
  const prevInnerHeight = globalThis.innerHeight;
  const prevGetComputedStyle = globalThis.getComputedStyle;
  try {
    const stored = new Map();
    const dataset = {};
    globalThis.window = /** @type {any} */ ({
      localStorage: {
        getItem: k => stored.get(k) ?? null,
        setItem: (k, v) => stored.set(k, String(v)),
        removeItem: k => stored.delete(k),
      },
    });
    const makeEl = tag => {
      const attrs = new Map();
      const classes = new Set();
      return {
        tagName: tag.toUpperCase(),
        style: {},
        dataset: {},
        innerHTML: '',
        offsetWidth: 200,
        offsetHeight: 160,
        isConnected: true,
        inert: false,
        classList: {
          add: (...names) => names.forEach(n => classes.add(n)),
          remove: (...names) => names.forEach(n => classes.delete(n)),
          contains: n => classes.has(n),
        },
        setAttribute: (k, v) => attrs.set(k, String(v)),
        getAttribute: k => attrs.get(k) ?? null,
        addEventListener() {},
        remove() {},
        focus() {},
        matches: () => false,
        closest: () => null,
        querySelector: () => null,
        getAnimations: () => [],
        animate: () => ({ finished: Promise.resolve(), cancel() {} }),
      };
    };
    const mockDoc = {
      documentElement: { dataset, style: { getPropertyValue: () => '' } },
      body: { append() {} },
      createElement: makeEl,
    };
    globalThis.document = /** @type {any} */ (mockDoc);
    globalThis.innerWidth = 1280;
    globalThis.innerHeight = 800;
    globalThis.getComputedStyle = /** @type {any} */ (() => ({ opacity: '1', transform: 'none' }));

    const { selectCategoryTabs, setCompactCategoryTabs } = await import('../src/category-tabs.js');
    const store = {
      state: { selectedId: 'cat-1', categories: [{ id: 'cat-1', name: 'Work', lists: [] }] },
      menu: null,
      menuExit: null,
    };
    const menus = createBoardMenus({
      doc: /** @type {any} */ (mockDoc),
      narrow: /** @type {any} */ ({ matches: false }),
      account: /** @type {any} */ ({}),
      store: /** @type {any} */ (store),
      selection: /** @type {any} */ ({ clearSelection() {} }),
      overlayHistory: /** @type {any} */ ({ trackOverlayHistory() {}, releaseOverlayHistory() {} }),
      getShared: () => null,
      getCategoryBar: () => null,
      markOverdueMenuRows() {},
      compactCategories: () => false,
    });
    const trigger = /** @type {any} */ ({
      ...makeEl('div'),
      getBoundingClientRect: () => ({ left: 100, top: 0, right: 400, bottom: 50, width: 300, height: 50 }),
    });

    // Horizontal desktop bar (compact off): shows Compact tabs and Move tabs to side, hides sidebar.toggle.
    selectCategoryTabs('top');
    setCompactCategoryTabs(false);
    menus.showMenu('category-bar', null, trigger, { x: 200, y: 20 });
    assert.match(store.menu.element.innerHTML, /data-action="category-tabs\.compact-toggle"[^>]*>.*Compact tabs/);
    assert.match(store.menu.element.innerHTML, /data-action="category-tabs\.toggle"[^>]*>.*Move tabs to side/);
    assert.doesNotMatch(store.menu.element.innerHTML, /data-action="sidebar\.toggle"/);

    // Horizontal desktop bar (compact on): shows Show tab names.
    setCompactCategoryTabs(true);
    menus.showMenu('category-bar', null, trigger, { x: 200, y: 20 });
    assert.match(store.menu.element.innerHTML, /data-action="category-tabs\.compact-toggle"[^>]*>.*Show tab names/);
    assert.doesNotMatch(store.menu.element.innerHTML, /data-action="sidebar\.toggle"/);

    // Vertical sidebar: shows Collapse sidebar and hides category-tabs.compact-toggle.
    selectCategoryTabs('side');
    menus.showMenu('category-bar', null, trigger, { x: 20, y: 200 });
    assert.match(store.menu.element.innerHTML, /data-action="sidebar\.toggle"/);
    assert.doesNotMatch(store.menu.element.innerHTML, /data-action="category-tabs\.compact-toggle"/);
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    globalThis.innerWidth = prevInnerWidth;
    globalThis.innerHeight = prevInnerHeight;
    globalThis.getComputedStyle = prevGetComputedStyle;
  }
});

test('category manager open-archived selects category with sound enabled', async () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  globalThis.document = /** @type {any} */ ({ activeElement: null, addEventListener() {}, removeEventListener() {} });
  globalThis.window = /** @type {any} */ ({ localStorage: { getItem: () => null, setItem() {} }, addEventListener() {}, removeEventListener() {} });
  const selectedCalls = [];
  const stubEl = () => ({ classList: { add() {}, remove() {}, contains: () => false }, querySelector: () => null, addEventListener() {}, removeEventListener() {} });
  try {
    const { createCategoryManagerController } = await import('../src/category-manager-controller.js');
    const manager = createCategoryManagerController({
      app: /** @type {any} */ (stubEl()),
      dialog: /** @type {any} */ ({ ...stubEl(), open: false, close() { this.open = false; } }),
      categoryManager: /** @type {any} */ ({ ...stubEl(), open: false, close() { this.open = false; }, contains: () => false }),
      narrow: /** @type {any} */ ({ matches: false }),
      reduce: /** @type {any} */ ({ matches: true }),
      store: /** @type {any} */ ({ state: { categories: [], selectedId: 'home' }, menu: null }),
      overlayHistory: /** @type {any} */ ({ trackOverlayHistory() {}, releaseOverlayHistory() {} }),
      pulse() {},
      dispatch: () => true,
      selectCategory: (...args) => { selectedCalls.push(args); },
      focusCategory() {},
      categoryPickerTrigger: () => null,
      listTab: () => null,
      listMenuSelector: () => '',
      showList() {},
      getCloseMenu: () => () => {},
      getToasts: () => /** @type {any} */ ({ dismissUndo() {}, show() {} }),
      getDialogClose: () => () => {},
      getDialogOpen: () => () => {},
      getClearSelection: () => () => {},
      getRenderApp: () => () => {},
      getDragController: () => null,
    });
    assert.equal(manager.handleAction('category.open-archived', 'arch-1', /** @type {any} */ (stubEl())), true);
    assert.deepEqual(selectedCalls, [['arch-1', undefined, { sound: true }]]);
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  }
});
