import assert from 'node:assert/strict';
import { test } from 'node:test';

globalThis.matchMedia ??= /** @type {any} */ (() => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
globalThis.CSS ??= /** @type {any} */ ({ escape: value => String(value).replace(/[^a-zA-Z0-9_-]/g, '\\$&'), supports: () => false });
globalThis.document ??= /** @type {any} */ ({
  documentElement: { dataset: {}, classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, style: { getPropertyValue: () => '' } },
  addEventListener() {},
  querySelector: () => null,
  querySelectorAll: () => [],
});
globalThis.window ??= /** @type {any} */ ({ addEventListener() {}, removeEventListener() {} });

const { SHORT_ID, setShowIdsEnabled, shortIds, shortOf, showIdsEnabled } = await import('../src/item-ids.js');
const { createBoardStore } = await import('../src/board-store.js');
const { createBoardMenus } = await import('../src/board-menus.js');
const { settingsHTML } = await import('../src/settings.js');
const { aboutHTML } = await import('../src/about.js');

function withMockStorage(fn) {
  const prevWindow = globalThis.window;
  const map = new Map();
  const localStorage = {
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: k => { map.delete(k); },
  };
  globalThis.window = /** @type {any} */ ({ localStorage });
  try {
    return fn(map);
  } finally {
    globalThis.window = prevWindow;
  }
}

test('showIdsEnabled defaults to false and persists toggles to localStorage', () => {
  withMockStorage(map => {
    assert.equal(showIdsEnabled(), false);

    assert.equal(setShowIdsEnabled(true), true);
    assert.equal(map.get('noticas.show-ids.v1'), 'on');
    assert.equal(showIdsEnabled(), true);

    assert.equal(setShowIdsEnabled(false), true);
    assert.equal(map.get('noticas.show-ids.v1'), 'off');
    assert.equal(showIdsEnabled(), false);
  });
});

test('setShowIdsEnabled falls back to session state when localStorage throws', () => {
  const prevWindow = globalThis.window;
  globalThis.window = /** @type {any} */ ({
    localStorage: {
      getItem() { throw new Error('blocked'); },
      setItem() { throw new Error('blocked'); },
    },
  });
  try {
    assert.equal(setShowIdsEnabled(true), false);
    assert.equal(showIdsEnabled(), true);
    assert.equal(setShowIdsEnabled(false), false);
    assert.equal(showIdsEnabled(), false);
  } finally {
    globalThis.window = prevWindow;
  }
});

test('Show IDs on right click toggle lives in About (desktop-only) and not main Settings', () => {
  withMockStorage(() => {
    const mainSettingsHtml = settingsHTML({ haptics: false });
    assert.doesNotMatch(mainSettingsHtml, /id="show-ids-toggle"/);
    assert.doesNotMatch(mainSettingsHtml, /show-ids-status/);

    const offHtml = aboutHTML({ headerBack: true });
    assert.match(offHtml, /class="settings-actions desktop-only-setting"[\s\S]*id="show-ids-toggle"/);
    assert.match(offHtml, />Show IDs on right click</);
    assert.doesNotMatch(offHtml, /id="show-ids-toggle"[^>]*checked/);

    setShowIdsEnabled(true);
    const onHtml = aboutHTML({ headerBack: true });
    assert.match(onHtml, /id="show-ids-toggle"[^>]*checked/);
    setShowIdsEnabled(false);

    const signInAboutHtml = aboutHTML({ headerClose: true, titleId: 'signin-about-title' }, { showIdsToggle: false });
    assert.doesNotMatch(signInAboutHtml, /id="show-ids-toggle"/);
  });
});

test('shortIds produces 8-char prefixes and extends only on collision across workspace and trash', () => {
  const workspace = {
    selectedId: '90cd3d6c-aaaa-4000-8000-000000000001',
    categories: [
      {
        id: '90cd3d6c-aaaa-4000-8000-000000000001',
        name: 'Work',
        lists: [
          {
            id: 'bbb4dffd-1111-4000-8000-000000000001',
            name: 'Today',
            tasks: [
              { id: '5b1a030c-1111-4000-8000-000000000001', title: 'Task A', done: false },
              { id: '5b1a030c-1112-4000-8000-000000000002', title: 'Task B', done: false },
              { id: '3ba554f6-2222-4000-8000-000000000003', title: '', details: 'Note', kind: 'note', done: false },
              { id: 'short', title: 'Short ID', done: false },
            ],
          },
        ],
      },
    ],
    trash: [
      {
        kind: 'task',
        entity: { id: 'bbb4dffd-9999-4000-8000-000000000099', title: 'Deleted task' },
        children: [{ id: '3ba554f6-2229-4000-8000-000000000098', title: 'Deleted subtask' }],
      },
      {
        kind: 'category',
        entity: {
          id: '90cd3d6c-bbbb-4000-8000-000000000002',
          lists: [{ id: 'deadbeef-0000-0000-0000-000000000001', tasks: [] }],
        },
      },
    ],
  };

  const ids = shortIds(/** @type {any} */ (workspace));
  assert.equal(SHORT_ID, 8);
  // 5b1a030c-1111 vs 5b1a030c-1112 share 12 chars ('5b1a030c-111'), so need 13 chars.
  assert.equal(shortOf(ids, '5b1a030c-1111-4000-8000-000000000001'), '5b1a030c-1111');
  assert.equal(shortOf(ids, '5b1a030c-1112-4000-8000-000000000002'), '5b1a030c-1112');
  // List ID collides with trashed task at 9 chars ('bbb4dffd-'), so needs 10 chars.
  assert.equal(shortOf(ids, 'bbb4dffd-1111-4000-8000-000000000001'), 'bbb4dffd-1');
  assert.equal(shortOf(ids, 'bbb4dffd-9999-4000-8000-000000000099'), 'bbb4dffd-9');
  // Note collides with trashed child at 12 chars ('3ba554f6-222'), so needs 13 chars.
  assert.equal(shortOf(ids, '3ba554f6-2222-4000-8000-000000000003'), '3ba554f6-2222');
  // Category collides with trashed category at 9 chars ('90cd3d6c-'), so needs 10 chars.
  assert.equal(shortOf(ids, '90cd3d6c-aaaa-4000-8000-000000000001'), '90cd3d6c-a');
  // Non-colliding ID stays 8 chars.
  assert.equal(shortOf(ids, 'deadbeef-0000-0000-0000-000000000001'), 'deadbeef');
  // Shorter than 8 stays intact.
  assert.equal(shortOf(ids, 'short'), 'short');
  // Unknown ID falls back to 8-char slice.
  assert.equal(shortOf(ids, 'abcdef12-3456-7890'), 'abcdef12');
});

test('board menus show Copy ID / Copy IDs only when setting is enabled and copy to clipboard', async () => {
  const prevDoc = globalThis.document;
  const prevWindow = globalThis.window;
  const prevInnerWidth = globalThis.innerWidth;
  const prevInnerHeight = globalThis.innerHeight;
  const prevGetComputedStyle = globalThis.getComputedStyle;
  const prevNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

  const storageMap = new Map();
  globalThis.window = /** @type {any} */ ({
    localStorage: {
      getItem: k => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => { storageMap.set(k, String(v)); },
      removeItem: k => { storageMap.delete(k); },
    },
  });

  const makeEl = tag => {
    const attrs = new Map();
    const classes = new Set();
    return {
      tagName: tag.toUpperCase(),
      value: '',
      className: '',
      innerHTML: '',
      inert: false,
      style: { left: '', top: '', maxHeight: '', transformOrigin: '', position: '', opacity: '', pointerEvents: '', setProperty() {} },
      classList: {
        add: (...names) => names.forEach(n => classes.add(n)),
        remove: (...names) => names.forEach(n => classes.delete(n)),
        contains: n => classes.has(n),
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: k => attrs.get(k) ?? null,
      getBoundingClientRect: () => ({ width: 220, height: 180, left: 0, top: 0, right: 220, bottom: 180 }),
      addEventListener() {},
      remove() {},
      focus() {},
      select() {},
      matches: () => false,
      closest: () => null,
      querySelector: () => null,
      getAnimations: () => [],
      animate: () => ({ finished: Promise.resolve(), cancel() {} }),
    };
  };

  let execCommandResult = false;
  let lastExecCommand = null;
  const mockDoc = {
    documentElement: { style: { getPropertyValue: () => '' } },
    body: { append() {} },
    createElement: makeEl,
    execCommand(cmd) {
      lastExecCommand = cmd;
      return execCommandResult;
    },
  };
  globalThis.document = /** @type {any} */ (mockDoc);
  globalThis.innerWidth = 1280;
  globalThis.innerHeight = 800;
  globalThis.getComputedStyle = /** @type {any} */ (() => ({ opacity: '1', transform: 'none' }));

  const catId = '90cd3d6c-1111-4000-8000-000000000001';
  const listId = 'bbb4dffd-2222-4000-8000-000000000002';
  const taskId = '5b1a030c-3333-4000-8000-000000000003';
  const noteId = '3ba554f6-4444-4000-8000-000000000004';
  const state = {
    selectedId: catId,
    categories: [
      {
        id: catId,
        name: 'Work',
        lists: [
          {
            id: listId,
            name: 'Today',
            tasks: [
              { id: taskId, title: 'Ship CLI', done: false },
              { id: noteId, title: '', details: 'Scratchpad', kind: 'note', done: false },
            ],
          },
        ],
      },
    ],
    trash: [],
  };
  const store = createBoardStore({
    initialState: /** @type {any} */ (state),
    storage: { getItem: () => null, setItem() {}, removeItem() {} },
    listPreferencePrefix: 'test.ids.',
  });

  /** @type {string[] | null} */
  let activeBatch = null;
  const confirmed = [];
  const errors = [];
  const menus = createBoardMenus({
    doc: /** @type {any} */ (mockDoc),
    narrow: /** @type {any} */ ({ matches: false }),
    account: /** @type {any} */ ({}),
    store,
    selection: /** @type {any} */ ({
      taskMenuBatch: () => activeBatch,
      selectedTaskIdsInOrder: () => activeBatch ?? [],
      clearSelection() {},
    }),
    overlayHistory: /** @type {any} */ ({ trackOverlayHistory() {}, releaseOverlayHistory() {} }),
    getShared: () => null,
    getCategoryBar: () => null,
    markOverdueMenuRows() {},
    compactCategories: () => false,
    confirmChange: msg => confirmed.push(msg),
    showActionError: msg => errors.push(msg),
  });

  const baseTrigger = {
    id: '',
    dataset: {},
    isConnected: true,
    matches: () => false,
    closest: () => null,
    getAttribute: () => 'Options',
    setAttribute() {},
    getBoundingClientRect: () => ({ left: 100, right: 130, top: 40, bottom: 70, width: 30, height: 30 }),
    focus() {},
  };
  const taskCard = { dataset: { task: taskId, listId }, classList: { add() {}, remove() {} } };
  const noteCard = { dataset: { task: noteId, listId }, classList: { add() {}, remove() {} } };
  const taskTrigger = {
    ...baseTrigger,
    matches: sel => sel === '.task-title>[data-action="task.menu"]',
    closest: sel => (sel === '.task' ? taskCard : null),
  };
  const noteTrigger = {
    ...baseTrigger,
    matches: sel => sel === '.task-title>[data-action="task.menu"]',
    closest: sel => (sel === '.task' ? noteCard : sel === '.note, #task-screen.task-sheet-note' ? noteCard : null),
  };
  const screenTrigger = {
    ...baseTrigger,
    closest: sel => (sel === 'dialog' ? { append() {} } : null),
  };

  try {
    // Setting OFF (default): no Copy ID item in any menu.
    setShowIdsEnabled(false);
    menus.showMenu('task', null, /** @type {any} */ (taskTrigger));
    assert.doesNotMatch(store.menu.element.innerHTML, /data-action="item\.copy-id"/);
    menus.showMenu('task', null, /** @type {any} */ (noteTrigger));
    assert.doesNotMatch(store.menu.element.innerHTML, /data-action="item\.copy-id"/);
    activeBatch = [taskId, noteId];
    menus.showMenu('task', null, /** @type {any} */ (taskTrigger));
    assert.doesNotMatch(store.menu.element.innerHTML, /data-action="item\.copy-id"/);
    activeBatch = null;
    menus.showMenu('list', listId, /** @type {any} */ ({ ...baseTrigger, dataset: { id: listId } }));
    assert.doesNotMatch(store.menu.element.innerHTML, /data-action="item\.copy-id"/);
    menus.showMenu('category', catId, /** @type {any} */ ({ ...baseTrigger, id: 'category-menu', dataset: { id: catId } }));
    assert.doesNotMatch(store.menu.element.innerHTML, /data-action="item\.copy-id"/);

    // Setting ON: Copy ID / Copy IDs appears across all four menu types.
    setShowIdsEnabled(true);

    // Single task
    menus.showMenu('task', null, /** @type {any} */ (taskTrigger));
    assert.match(store.menu.element.innerHTML, /data-action="item\.copy-id"[^>]*data-copy-id="5b1a030c"[^>]*>.*Copy ID.*<code class="menu-item-id">5b1a030c<\/code>/);

    // Single note
    menus.showMenu('task', null, /** @type {any} */ (noteTrigger));
    assert.match(store.menu.element.innerHTML, /data-action="item\.copy-id"[^>]*data-copy-id="3ba554f6"[^>]*>.*Copy ID.*<code class="menu-item-id">3ba554f6<\/code>/);

    // Full-screen task dialog menu (saved task vs draft)
    store.activeTaskScreen = /** @type {any} */ ({ taskId, isDraft: false });
    menus.showMenu('task', null, /** @type {any} */ (screenTrigger));
    assert.match(store.menu.element.innerHTML, /data-action="item\.copy-id"[^>]*data-copy-id="5b1a030c"/);
    menus.closeMenu(false, { animate: false });
    store.activeTaskScreen = /** @type {any} */ ({ taskId, isDraft: true });
    menus.showMenu('task', null, /** @type {any} */ (screenTrigger));
    assert.doesNotMatch(store.menu.element.innerHTML, /data-action="item\.copy-id"/);
    store.activeTaskScreen = null;

    // Multi-select batch in visual order
    activeBatch = [noteId, taskId];
    menus.showMenu('task', null, /** @type {any} */ (taskTrigger));
    assert.match(store.menu.element.innerHTML, /data-action="item\.copy-id"[^>]*data-copy-id="3ba554f6, 5b1a030c"[^>]*data-copy-count="2"[^>]*>.*Copy IDs/);
    activeBatch = null;

    // List menu
    menus.showMenu('list', listId, /** @type {any} */ ({ ...baseTrigger, dataset: { id: listId } }));
    assert.match(store.menu.element.innerHTML, /data-action="item\.copy-id"[^>]*data-copy-id="bbb4dffd"/);

    // Category menu
    menus.showMenu('category', catId, /** @type {any} */ ({ ...baseTrigger, id: 'category-menu', dataset: { id: catId } }));
    assert.match(store.menu.element.innerHTML, /data-action="item\.copy-id"[^>]*data-copy-id="90cd3d6c"/);

    // Clipboard action via navigator.clipboard.writeText
    const copied = [];
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { clipboard: { writeText: async text => { copied.push(text); } } },
    });
    assert.equal(menus.handleAction('item.copy-id', undefined, /** @type {any} */ ({ dataset: { copyId: '5b1a030c' } })), true);
    assert.equal(store.menu, null);
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual(copied, ['5b1a030c']);
    assert.deepEqual(confirmed, ['Copied ID 5b1a030c']);

    // Batch copy toast
    assert.equal(menus.handleAction('item.copy-id', undefined, /** @type {any} */ ({ dataset: { copyId: '3ba554f6, 5b1a030c', copyCount: '2' } })), true);
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual(copied, ['5b1a030c', '3ba554f6, 5b1a030c']);
    assert.deepEqual(confirmed, ['Copied ID 5b1a030c', 'Copied 2 IDs']);

    // Fallback to execCommand when clipboard API rejects
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { clipboard: { writeText: async () => { throw new Error('denied'); } } },
    });
    execCommandResult = true;
    menus.handleAction('item.copy-id', undefined, /** @type {any} */ ({ dataset: { copyId: 'bbb4dffd' } }));
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(lastExecCommand, 'copy');
    assert.deepEqual(confirmed, ['Copied ID 5b1a030c', 'Copied 2 IDs', 'Copied ID bbb4dffd']);

    // Error toast when both clipboard API and fallback fail
    execCommandResult = false;
    menus.handleAction('item.copy-id', undefined, /** @type {any} */ ({ dataset: { copyId: '90cd3d6c' } }));
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual(errors, ['Couldn’t copy ID.']);

    store.clearTimers();
  } finally {
    setShowIdsEnabled(false);
    globalThis.document = prevDoc;
    globalThis.window = prevWindow;
    globalThis.innerWidth = prevInnerWidth;
    globalThis.innerHeight = prevInnerHeight;
    globalThis.getComputedStyle = prevGetComputedStyle;
    if (prevNavigator) Object.defineProperty(globalThis, 'navigator', prevNavigator);
  }
});
