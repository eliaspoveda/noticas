import test from 'node:test';
import assert from 'node:assert/strict';
import { attachListDrag } from '../src/drag.js';

// Small DOM contract double: tests the controller's order/commit/cancellation behavior.
// Actual layout, paint, and motion are checked separately in the browser.
function fixture({ reduced = false } = {}) {
  const saved = {};
  for (const key of ['document', 'window', 'requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle']) saved[key] = globalThis[key];
  const target = () => ({
    handlers: new Map(),
    addEventListener(type, fn) { if (!this.handlers.has(type)) this.handlers.set(type, new Set()); this.handlers.get(type).add(fn); },
    removeEventListener(type, fn) { this.handlers.get(type)?.delete(fn); },
    emit(type, extra = {}) { const event = { preventDefault() {}, stopImmediatePropagation() {}, ...extra }; for (const fn of [...(this.handlers.get(type) || [])]) fn(event); },
  });
  const classes = () => ({ add() {}, remove() {}, toggle() {} });
  let animations = 0;
  function animate() {
    animations++;
    return { finished: Promise.resolve(), cancel() {} };
  }
  const floating = [];
  const body = { classList: classes(), append(el) { floating.push(el); } };
  const doc = { ...target(), body, activeElement: body };
  const win = target();
  const ticks = new Map(); let frameId = 0;
  globalThis.document = doc; globalThis.window = win;
  globalThis.getComputedStyle = element => element.style;
  globalThis.requestAnimationFrame = fn => { ticks.set(++frameId, fn); return frameId; };
  globalThis.cancelAnimationFrame = id => ticks.delete(id);
  const board = { ...target(), classList: classes(), scrollLeft: 0, offsetLeft: 0, children: [],
    querySelectorAll() { return this.children.filter(el => el.dataset.list); },
    getBoundingClientRect() { return { left: 0, right: 640, width: 640 }; },
    insertBefore(el, next) { this.children.splice(this.children.indexOf(el), 1); const i = this.children.indexOf(next); this.children.splice(i < 0 ? this.children.length : i, 0, el); },
    append(...elements) { elements.forEach(el => this.insertBefore(el, null)); },
  };
  for (const id of ['a', 'b', 'c', 'd']) {
    const el = { dataset: { list: id }, classList: classes(), offsetWidth: 300,
      get offsetLeft() { return board.children.indexOf(this) * 320; },
      get nextElementSibling() { return board.children[board.children.indexOf(this) + 1] ?? null; },
      querySelector() { return { scrollTop: 0 }; },
      getBoundingClientRect() { return { left: this.offsetLeft - board.scrollLeft, top: 200, width: 300, height: 350 }; },
      animate,
      scrollIntoView() { board.scrollLeft = Math.max(0, this.offsetLeft - 320); },
      cloneNode() { return { classList: classes(), style: {}, setAttribute() {}, querySelectorAll() { return []; }, querySelector() { return { scrollTop: 0 }; }, animate() { animations++; return { finished: Promise.resolve() }; }, remove() { floating.splice(floating.indexOf(this), 1); } }; },
    };
    el.handle = { isConnected: true, closest(selector) { return selector === '.list' ? el : selector === '[data-drag]' ? this : null; }, focus() { doc.activeElement = this; } };
    board.children.push(el);
  }
  const commits = [], announcements = [];
  const controller = attachListDrag({ board, reducedMotion: () => reduced, announce: text => announcements.push(text), pulse() {}, onDrop: (id, index) => commits.push({ id, index }) });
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
