import test from 'node:test';
import assert from 'node:assert/strict';
import { attachCategoryDrag, attachListDrag, attachListReorderDrag } from '../src/drag.js';
import { createDragGhost, removeDragGhost } from '../src/drag-input.js';

// Small DOM contract double: tests the controller's order/commit/cancellation behavior.
// Actual layout, paint, and motion are checked separately in the browser.
function fixture({ reduced = false, ...options } = {}) {
  const saved = {};
  for (const key of ['document', 'window', 'requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle']) saved[key] = globalThis[key];
  const target = () => ({
    handlers: new Map(),
    addEventListener(type, fn) { if (!this.handlers.has(type)) this.handlers.set(type, new Set()); this.handlers.get(type).add(fn); },
    removeEventListener(type, fn) { this.handlers.get(type)?.delete(fn); },
    emit(type, extra = {}) { const event = { preventDefault() {}, stopImmediatePropagation() {}, ...extra }; for (const fn of [...(this.handlers.get(type) || [])]) fn(event); },
  });
  const classes = () => ({ values: new Set(), contains(name) { return this.values.has(name); }, add(...names) { names.forEach(name => this.values.add(name)); }, remove(...names) { names.forEach(name => this.values.delete(name)); }, toggle(name, value) { if (value) this.values.add(name); else this.values.delete(name); } });
  let animations = 0;
  function animate() {
    animations++;
    return { finished: Promise.resolve(), cancel() {} };
  }
  const floating = [];
  const body = { classList: classes(), append(el) { floating.push(el); } };
  const doc = { ...target(), body, activeElement: body, documentElement: { clientWidth: 1280, classList: classes() },
    createElement: () => ({ setAttribute() {} }) };
  const win = target();
  const ticks = new Map(); let frameId = 0;
  globalThis.document = doc; globalThis.window = win;
  globalThis.getComputedStyle = element => element.style;
  globalThis.requestAnimationFrame = fn => { ticks.set(++frameId, fn); return frameId; };
  globalThis.cancelAnimationFrame = id => ticks.delete(id);
  const board = { ...target(), classList: classes(), scrollLeft: 0, offsetLeft: 0, children: [],
    querySelectorAll() { return this.children.filter(el => el.dataset.list); },
    getBoundingClientRect() { return { left: 0, right: 640, width: 640, top: 100, bottom: 700 }; },
    insertBefore(el, next) { if (this.children.includes(el)) this.children.splice(this.children.indexOf(el), 1); const i = this.children.indexOf(next); this.children.splice(i < 0 ? this.children.length : i, 0, el); },
    append(...elements) { elements.forEach(el => this.insertBefore(el, null)); },
  };
  for (const id of ['a', 'b', 'c', 'd']) {
    const el = { dataset: { list: id }, classList: classes(), offsetWidth: 300,
      get offsetLeft() { return board.children.indexOf(this) * 320; },
      get nextElementSibling() { return board.children[board.children.indexOf(this) + 1] ?? null; },
      querySelector(selector) { return selector === '[data-drag]' ? this.handle : { scrollTop: 0 }; },
      getBoundingClientRect() { return { left: this.offsetLeft - board.scrollLeft, top: 200, width: 300, height: 350 }; },
      animate,
      scrollIntoView() { board.scrollLeft = Math.max(0, this.offsetLeft - 320); },
      cloneNode() { return { classList: classes(), style: { setProperty(name, value) { this[name] = value; }, getPropertyValue(name) { return this[name] ?? ''; } }, setAttribute() {}, removeAttribute() {}, children: [], append(child) { this.children.push(child); }, querySelectorAll() { return []; }, querySelector() { return { scrollTop: 0 }; }, animate() { animations++; return { finished: Promise.resolve() }; }, remove() { floating.splice(floating.indexOf(this), 1); } }; },
    };
    el.handle = { isConnected: true, closest(selector) { return selector === '.list' ? el : selector === '[data-drag]' ? this : null; }, focus() { doc.activeElement = this; } };
    board.children.push(el);
  }
  const commits = [], announcements = [];
  const controller = attachListDrag({ board, reducedMotion: () => reduced, announce: text => announcements.push(text), pulse() {}, onDrop: (id, index) => commits.push({ id, index }), ...options });
  return { board, doc, win, commits, controller, floating, announcements,
    order: () => board.children.filter(el => el.dataset.list).map(el => el.dataset.list),
    handle: id => board.children.find(el => el.dataset?.list === id).handle,
    animations: () => animations,
    tick(time) { const scheduled = [...ticks.values()]; ticks.clear(); scheduled.forEach(fn => fn(time)); },
    cleanup() { for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete globalThis[key]; else globalThis[key] = value; } },
  };
}

test('keyboard preview is transient; Escape cancels and drop commits once', async () => {
  const f = fixture({ reduced: true });
  try {
    f.board.emit('keydown', { target: f.handle('a'), key: ' ' });
    f.doc.emit('keydown', { key: ' ', repeat: true });
    f.doc.emit('keydown', { key: 'ArrowRight' });
    f.doc.emit('keydown', { key: 'ArrowRight' });
    assert.deepEqual(f.order(), ['b', 'c', 'a', 'd']); assert.equal(f.commits.length, 0);
    assert.equal(f.floating.length, 1);
    f.doc.emit('keydown', { key: 'Escape' });
    assert.deepEqual(f.order(), ['a', 'b', 'c', 'd']); assert.equal(f.commits.length, 0); assert.equal(f.floating.length, 0);
    f.board.emit('keydown', { target: f.handle('a'), key: ' ' });
    f.doc.emit('keydown', { key: 'ArrowRight' }); f.doc.emit('keydown', { key: 'Enter' });
    assert.deepEqual(f.commits, [{ id: 'a', index: 1 }]);
    assert.equal(f.animations(), 0, 'Reduced motion skips both neighbor and settling animations');
    assert.equal(f.doc.activeElement, f.handle('a'));
  } finally { f.cleanup(); }
});

test('pointer threshold avoids accidental drag; cancel restores order and cleans listeners', () => {
  const f = fixture({ reduced: true });
  try {
    f.board.emit('pointerdown', { target: f.handle('a'), button: 0, pointerId: 1, clientX: 20, clientY: 220 });
    f.doc.emit('pointermove', { pointerId: 1, clientX: 23, clientY: 220 });
    assert.equal(f.controller.isDragging(), false);
    f.doc.emit('pointermove', { pointerId: 1, clientX: 1030, clientY: 230 });
    assert.equal(f.controller.isDragging(), true); assert.equal(f.floating.length, 1);
    assert.deepEqual(f.order(), ['b', 'c', 'd', 'a']);
    f.doc.emit('pointercancel', { pointerId: 2 });
    assert.equal(f.controller.isDragging(), true);
    f.doc.emit('pointercancel', { pointerId: 1 });
    assert.deepEqual(f.order(), ['a', 'b', 'c', 'd']); assert.equal(f.commits.length, 0);
    assert.equal(f.floating.length, 0); assert.equal(f.doc.handlers.get('keydown').size, 0);
  } finally { f.cleanup(); }
});

test('pointer drop animates neighbors, follows pointer, edge-scrolls, and commits the final order', async () => {
  const f = fixture();
  try {
    f.board.emit('pointerdown', { target: f.handle('a'), button: 0, pointerId: 2, clientX: 20, clientY: 220 });
    f.doc.emit('pointermove', { pointerId: 2, clientX: 630, clientY: 245 });
    assert.match(f.floating[0].style.transform, /610px, 225px/);
    f.tick(1); f.tick(33); assert.ok(f.board.scrollLeft > 0);
    f.doc.emit('pointerup', { pointerId: 2 });
    assert.equal(f.commits.length, 1); assert.ok(f.animations() > 1);
    f.board.scrollLeft += 24;
    f.board.emit('scroll');
    assert.equal(f.floating[0].style.translate, '-24px 0px');
    await Promise.resolve(); assert.equal(f.floating.length, 0);
    assert.equal(f.board.handlers.get('scroll').size, 0);
    assert.equal(f.controller.isDragging(), false);
  } finally { f.cleanup(); }
});

test('list drags keep a trailing action after all lists when dropping or cancelling', () => {
  const f = fixture({ reduced: true });
  const addList = { dataset: { action: 'list.add' } };
  f.board.children.push(addList);
  try {
    f.board.emit('pointerdown', { target: f.handle('a'), button: 0, pointerId: 1, clientX: 20, clientY: 220 });
    f.doc.emit('pointermove', { pointerId: 1, clientX: 1400, clientY: 230 });
    assert.deepEqual(f.order(), ['b', 'c', 'd', 'a']);
    assert.equal(f.board.children.at(-1), addList);
    f.doc.emit('pointerup', { pointerId: 1 });
    assert.deepEqual(f.commits, [{ id: 'a', index: 3 }]);
    assert.equal(f.board.children.at(-1), addList);

    f.board.emit('keydown', { target: f.handle('a'), key: ' ' });
    f.doc.emit('keydown', { key: 'ArrowLeft' });
    f.doc.emit('keydown', { key: 'Escape' });
    assert.deepEqual(f.order(), ['b', 'c', 'd', 'a']);
    assert.equal(f.board.children.at(-1), addList);
    assert.equal(f.commits.length, 1);
  } finally { f.cleanup(); }
});

test('blur and Tab cancel keyboard preview without a write', () => {
  const f = fixture({ reduced: true });
  try {
    for (const reason of ['blur', 'Tab']) {
      f.board.emit('keydown', { target: f.handle('d'), key: ' ' });
      f.doc.emit('keydown', { key: 'ArrowLeft' });
      if (reason === 'blur') f.win.emit('blur'); else f.doc.emit('keydown', { key: 'Tab' });
      assert.deepEqual(f.order(), ['a', 'b', 'c', 'd']);
      assert.equal(f.floating.length, 0);
    }
    assert.equal(f.commits.length, 0);
  } finally { f.cleanup(); }
});

test('the whole list title area starts a drag while its options button stays clickable', () => {
  const f = fixture({ reduced: true });
  try {
    const handle = f.handle('a');
    const head = { querySelector() { return handle; } };
    const menu = { closest(selector) { return selector === '.list-head' ? head : selector === '[data-action]' ? this : null; } };
    f.board.emit('pointerdown', { target: menu, button: 0, pointerId: 1, clientX: 280, clientY: 220 });
    assert.equal(f.doc.handlers.get('pointermove')?.size || 0, 0);
    const background = { closest(selector) { return selector === '.list-head' ? head : null; } };
    f.board.emit('pointerdown', { target: background, button: 0, pointerId: 1, clientX: 100, clientY: 220 });
    f.doc.emit('pointermove', { pointerId: 1, clientX: 510, clientY: 230 });
    assert.equal(f.controller.isDragging(), true);
    f.doc.emit('pointerup', { pointerId: 1 });
    assert.equal(f.commits.length, 1);
    assert.ok(f.commits[0].index > 0);
  } finally { f.cleanup(); }
});

test('selected lists leave the board while one is dragged, follow it, and are placed beside it after the drop', async () => {
  const batches = [];
  const f = fixture({ reduced: true, getBatch: id => id === 'a' ? ['c'] : [], onBatchDrop: id => batches.push(id) });
  try {
    const list = id => f.board.children.find(el => el.dataset.list === id);
    f.board.emit('keydown', { target: f.handle('a'), key: ' ' });
    assert.equal(list('c').classList.values.has('list-batch-lifted'), true);
    assert.equal(f.floating[0].children[0].textContent, '2');
    // The dragged list's ghost and one following it.
    assert.equal(f.floating.length, 2);
    assert.equal(f.floating[1].classList.values.has('drag-follower'), true);
    assert.match(f.floating[1].style.transform, /translate\(12px, 12px\)$/);
    // Keyboard moves skip the lifted list: one step right puts a after b.
    f.doc.emit('keydown', { key: 'ArrowRight' }); f.doc.emit('keydown', { key: 'Enter' });
    assert.deepEqual(f.order(), ['b', 'a', 'c', 'd']);
    assert.deepEqual(f.commits, [{ id: 'a', index: 1 }]);
    assert.deepEqual(batches, ['a']);
    assert.equal(list('c').classList.values.has('list-batch-lifted'), false);
    assert.equal(f.floating.length, 0);
  } finally { f.cleanup(); }
});

test('a cancelled multi-list drag puts the lifted lists back in their slots', () => {
  const batches = [];
  const f = fixture({ reduced: true, getBatch: id => id === 'b' ? ['a', 'd'] : [], onBatchDrop: id => batches.push(id) });
  try {
    const list = id => f.board.children.find(el => el.dataset.list === id);
    f.board.emit('keydown', { target: f.handle('b'), key: ' ' });
    assert.deepEqual(['a', 'd'].map(id => list(id).classList.values.has('list-batch-lifted')), [true, true]);
    f.doc.emit('keydown', { key: 'ArrowRight' }); f.doc.emit('keydown', { key: 'Escape' });
    assert.deepEqual(f.order(), ['a', 'b', 'c', 'd']);
    assert.deepEqual(['a', 'd'].map(id => list(id).classList.values.has('list-batch-lifted')), [false, false]);
    assert.equal(f.commits.length, 0);
    assert.equal(batches.length, 0);
    assert.equal(f.floating.length, 0);
  } finally { f.cleanup(); }
});

test('holding a dragged list over a category tab opens it and the new board takes up the drag', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const classList = { values: new Set(), add(name) { this.values.add(name); }, remove(name) { this.values.delete(name); } };
  const tab = { dataset: { category: 'two' }, classList, closest() { return this; },
    firstElementChild: { getBoundingClientRect: () => ({ bottom: 60 }) } };
  const opened = [];
  const drops = [];
  const f = fixture({ reduced: true, categoryStrip: { contains: element => element === tab, style: { flexDirection: 'row' }, getBoundingClientRect: () => ({ left: 0, right: 640, top: 0, bottom: 100 }) },
    onCategoryOpen(id, carried) { opened.push({ id, carried }); return true; },
    onCategoryDrop: (...args) => drops.push(args) });
  f.doc.elementFromPoint = (x, y) => y < 100 ? tab : null;
  try {
    f.board.emit('pointerdown', { target: f.handle('a'), button: 0, pointerId: 1, clientX: 20, clientY: 220 });
    f.doc.emit('pointermove', { pointerId: 1, clientX: 40, clientY: 50 });
    assert.equal(tab.classList.values.has('list-drop-target'), true);
    t.mock.timers.tick(499);
    assert.equal(opened.length, 0);
    t.mock.timers.tick(1);
    assert.equal(opened.length, 1);
    const [{ id, carried }] = opened;
    assert.equal(id, 'two');
    assert.equal(carried.listId, 'a');
    assert.ok(carried.ghost);
    assert.equal(f.controller.isTracking(), false);
    assert.deepEqual(f.order(), ['a', 'b', 'c', 'd']);
    assert.equal(drops.length, 0);
    // Back on a board that has the list, the list itself takes up the drag and drops as usual.
    assert.equal(f.controller.resume(carried), true);
    assert.equal(f.controller.isDragging(), true);
    f.doc.emit('pointermove', { pointerId: 1, clientX: 1030, clientY: 230 });
    f.doc.emit('pointerup', { pointerId: 1, clientX: 1030, clientY: 230 });
    assert.deepEqual(f.commits, [{ id: 'a', index: 3 }]);
  } finally { f.cleanup(); }
});

test('releasing a dragged list over a category tab moves it there without opening it', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const classList = { values: new Set(), add(name) { this.values.add(name); }, remove(name) { this.values.delete(name); } };
  const tab = { dataset: { category: 'two' }, classList, closest() { return this; },
    firstElementChild: { getBoundingClientRect: () => ({ bottom: 60 }) } };
  const opened = [];
  const drops = [];
  const f = fixture({ reduced: true, categoryStrip: { contains: element => element === tab, style: { flexDirection: 'row' }, getBoundingClientRect: () => ({ left: 0, right: 640, top: 0, bottom: 100 }) },
    onCategoryOpen(id) { opened.push(id); return true; }, onCategoryDrop: (...args) => drops.push(args.slice(0, 2)) });
  f.doc.elementFromPoint = (x, y) => y < 100 ? tab : null;
  try {
    f.board.emit('pointerdown', { target: f.handle('b'), button: 0, pointerId: 1, clientX: 340, clientY: 220 });
    f.doc.emit('pointermove', { pointerId: 1, clientX: 40, clientY: 50 });
    f.doc.emit('pointerup', { pointerId: 1, clientX: 40, clientY: 50 });
    assert.deepEqual(drops, [['b', 'two']]);
    t.mock.timers.tick(1000);
    assert.equal(opened.length, 0);
  } finally { f.cleanup(); }
});

test('a list carried into a category and released over that category\'s own tab goes in first', () => {
  const values = () => ({ values: new Set(), contains(name) { return this.values.has(name); }, add(...names) { names.forEach(name => this.values.add(name)); }, remove(...names) { names.forEach(name => this.values.delete(name)); } });
  const openTab = { dataset: { category: 'two' }, classList: values(),
    closest(selector) { return selector.startsWith('.category-tab[aria-selected="true"]') ? this : null; } };
  const drops = [];
  const f = fixture({ reduced: true,
    categoryStrip: { contains: element => element === openTab, style: { flexDirection: 'row' }, getBoundingClientRect: () => ({ left: 0, right: 640, top: 0, bottom: 100 }) },
    onCarriedDrop(carried, index) { drops.push([carried.listId, index]); return { element: f.board.children[0], batch: [] }; } });
  f.doc.elementFromPoint = (x, y) => y < 100 ? openTab : null;
  try {
    const card = { dataset: { list: 'z' }, classList: values(), remove() { f.board.children.splice(f.board.children.indexOf(this), 1); },
      querySelector() { return null; }, getBoundingClientRect: () => ({ left: 1280, top: 200, width: 300, height: 350 }) };
    const ghost = f.board.children[0].cloneNode();
    const carried = { type: 'list', listId: 'z', categoryId: 'one', card, ghost, batch: [], followers: [],
      offsetX: 20, offsetY: 20, size: 300, x: 40, y: 50, pointerId: 1 };
    assert.equal(f.controller.resume(carried), true);
    f.doc.emit('pointermove', { pointerId: 1, clientX: 42, clientY: 50 });
    // The board makes no room while the pointer stays on the tab.
    assert.equal(card.classList.contains('list-gap-closed'), true);
    assert.deepEqual(['a', 'b', 'c', 'd'].map(id => f.board.children.find(el => el.dataset.list === id).classList.values.has('list-gap-closed')), [false, false, false, false]);
    f.doc.emit('pointerup', { pointerId: 1, clientX: 42, clientY: 50 });
    assert.deepEqual(drops, [['z', 0]]);
    assert.equal(f.controller.isDragging(), false);
  } finally { f.cleanup(); }
});

test('a list drag ghost frames the visible header row and cards without the header top padding', () => {
  const f = fixture();
  try {
    const props = new Map();
    const ghostEl = {
      classList: { add() {} },
      setAttribute() {},
      removeAttribute() {},
      querySelectorAll: () => [],
      style: { setProperty(name, value) { props.set(name, value); } },
      isConnected: true,
      remove() { this.isConnected = false; },
    };
    const head = { style: { paddingTop: '10px' }, getBoundingClientRect: () => ({ top: 100, right: 304 }) };
    const body = { getBoundingClientRect: () => ({ bottom: 500 }) };
    const content = { getBoundingClientRect: () => ({ bottom: 420 }) };
    const list = {
      matches: selector => selector === '.list',
      cloneNode: () => ghostEl,
      querySelectorAll: () => [],
      querySelector: selector => ({ '.list-head': head, '.list-body': body, '.list-content': content })[selector] ?? null,
      getBoundingClientRect: () => ({ top: 100, right: 316, bottom: 600, width: 316, height: 500 }),
    };
    const ghost = createDragGhost(list, f.doc.body, { width: 316, height: 500 }, 'list-drag-ghost', true);
    assert.equal(props.get('--ghost-card-top'), '10px');
    assert.equal(props.get('--ghost-card-end'), '12px');
    assert.equal(props.get('--ghost-card-bottom'), '180px');
    removeDragGhost(ghost);
  } finally { f.cleanup(); }
});

test('category and list manager drags play the task drop sound and confirm haptic on settle', () => {
  for (const [attach, key, selector] of [
    [attachCategoryDrag, 'managedCategory', '[data-managed-category]'],
    [attachListReorderDrag, 'managedList', '[data-managed-list]'],
  ]) {
    const saved = {};
    for (const name of ['document', 'window', 'requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle']) saved[name] = globalThis[name];
    const target = () => ({
      handlers: new Map(),
      addEventListener(type, fn) { if (!this.handlers.has(type)) this.handlers.set(type, new Set()); this.handlers.get(type).add(fn); },
      removeEventListener(type, fn) { this.handlers.get(type)?.delete(fn); },
      emit(type, extra = {}) { const event = { preventDefault() {}, stopImmediatePropagation() {}, ...extra }; for (const fn of [...(this.handlers.get(type) || [])]) fn(event); },
    });
    const classes = () => ({ values: new Set(), contains(name) { return this.values.has(name); }, add(...names) { names.forEach(name => this.values.add(name)); }, remove(...names) { names.forEach(name => this.values.delete(name)); }, toggle(name, value) { if (value) this.values.add(name); else this.values.delete(name); } });
    const floating = [];
    const body = { classList: classes(), append(el) { floating.push(el); } };
    const doc = { ...target(), body, activeElement: body, documentElement: { clientWidth: 1280, classList: classes() }, createElement: () => ({ setAttribute() {} }) };
    const win = target();
    globalThis.document = doc; globalThis.window = win;
    globalThis.getComputedStyle = element => element.style;
    globalThis.requestAnimationFrame = () => 1;
    globalThis.cancelAnimationFrame = () => {};
    const dialog = { append(el) { floating.push(el); } };
    const list = { ...target(), classList: classes(), scrollTop: 0, children: [],
      querySelectorAll() { return this.children; },
      getBoundingClientRect() { return { left: 0, right: 320, top: 100, bottom: 500, height: 400 }; },
      insertBefore(el, next) { if (this.children.includes(el)) this.children.splice(this.children.indexOf(el), 1); const i = this.children.indexOf(next); this.children.splice(i < 0 ? this.children.length : i, 0, el); },
    };
    for (const id of ['a', 'b']) {
      const el = { dataset: { [key]: id }, classList: classes(), offsetHeight: 48,
        get offsetTop() { return list.children.indexOf(this) * 48; },
        get nextElementSibling() { return list.children[list.children.indexOf(this) + 1] ?? null; },
        querySelector(sel) { return sel === '[data-drag]' ? this.handle : null; },
        getBoundingClientRect() { return { left: 0, top: 100 + this.offsetTop, width: 320, height: 48 }; },
        animate() { return { finished: Promise.resolve(), cancel() {} }; },
        scrollIntoView() {},
        cloneNode() { return { classList: classes(), style: { setProperty() {}, getPropertyValue() { return ''; } }, setAttribute() {}, removeAttribute() {}, children: [], append() {}, querySelectorAll() { return []; }, querySelector() { return null; }, animate() { return { finished: Promise.resolve() }; }, remove() { floating.splice(floating.indexOf(this), 1); } }; },
      };
      el.handle = { isConnected: true, closest(sel) { return sel === selector ? el : sel === '[data-drag]' ? this : null; }, focus() { doc.activeElement = this; } };
      list.children.push(el);
    }
    const pulses = [], commits = [];
    attach({ list, dialog, reducedMotion: () => true, announce() {}, pulse: (kind, sound) => pulses.push([kind, sound]), onDrop: (id, index) => commits.push({ id, index }) });
    try {
      list.emit('keydown', { target: list.children[0].handle, key: ' ' });
      doc.emit('keydown', { key: 'ArrowDown' });
      doc.emit('keydown', { key: 'Enter' });
      assert.deepEqual(commits, [{ id: 'a', index: 1 }]);
      assert.deepEqual(pulses, [['slot', undefined], ['confirm', 'drop']]);
    } finally {
      for (const [name, value] of Object.entries(saved)) { if (value === undefined) delete globalThis[name]; else globalThis[name] = value; }
    }
  }
});
