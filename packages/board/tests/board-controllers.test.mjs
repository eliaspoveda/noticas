import assert from 'node:assert/strict';
import test from 'node:test';

globalThis.matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
globalThis.CSS ??= { escape: value => String(value).replace(/[^a-zA-Z0-9_-]/g, '\\$&') };

const { createBoardStore } = await import('../src/board-store.js');
const { createBoardMenus } = await import('../src/board-menus.js');
const { createShareDialogsController } = await import('../src/share-dialogs-controller.js');
const { createRemindersAndSharesBridge } = await import('../src/reminders-and-shares-bridge.js');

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
      if (selector === '#confirm-category-leave' && html.includes('id="confirm-category-leave"')) {
        if (!controls.has(selector)) controls.set(selector, { disabled: false, onclick: null });
        return controls.get(selector);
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

test('remindersAndSharesBridge defers notified tasks and incoming shares while #note-screen or #search-screen is open without stacking duplicate close listeners', () => {
  const editor = createMockDialog();
  const categoryManager = createMockDialog();
  const taskScreen = createMockDialog();
  const noteScreen = createMockDialog();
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
      activeNote: null,
      activeNoteId: null,
      boardBehind: false,
    },
    reminderPush: null,
    blockingDialogs: () => [editor, categoryManager, taskScreen, noteScreen, searchScreen],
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

  // 1. Multiple notified tasks arriving while #note-screen is open defer with a single close listener and open latest.
  noteScreen.open = true;
  bridge.showNotifiedTask('task-1');
  bridge.showNotifiedTask('task-2');
  assert.equal(navigated.length, 0);
  assert.equal(noteScreen.listenerCount('close'), 1, 'must not stack duplicate close listeners on #note-screen');

  noteScreen.close();
  assert.deepEqual(navigated, [{ categoryId: 'cat-1', taskId: 'task-2' }]);
  assert.equal(noteScreen.listenerCount('close'), 0);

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
    const menus = createBoardMenus({
      doc: /** @type {any} */ (mockDoc),
      narrow: /** @type {any} */ ({ matches: false }),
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
