import test from 'node:test';
import assert from 'node:assert/strict';
import { attachTaskDrag } from '../src/task-drag.js';

// A DOM contract double checks commit boundaries and cancellation independently of layout QA.
function fixture({ reduced = true } = {}) {
  const saved = Object.fromEntries(['document', 'window', 'requestAnimationFrame', 'cancelAnimationFrame'].map(key => [key, globalThis[key]]));
  const target = () => ({
    handlers: new Map(),
    addEventListener(type, fn) { if (!this.handlers.has(type)) this.handlers.set(type, new Set()); this.handlers.get(type).add(fn); },
    removeEventListener(type, fn) { this.handlers.get(type)?.delete(fn); },
    emit(type, extra = {}) {
      const event = { preventDefault() { this.prevented = true; }, stopImmediatePropagation() { this.stopped = true; }, ...extra };
      for (const fn of [...(this.handlers.get(type) || [])]) fn(event);
      return event;
    },
  });
  const classes = () => ({ values: new Set(), add(...names) { names.forEach(name => this.values.add(name)); }, remove(...names) { names.forEach(name => this.values.delete(name)); }, toggle(name, value) { if (value) this.values.add(name); else this.values.delete(name); } });
  const floating = [], commits = [], announcements = [];
  let animations = 0, pulses = 0;
  const body = { classList: classes(), append(element) { floating.push(element); } };
  const doc = { ...target(), body, activeElement: body }, win = target();
  const ticks = new Map(); let tickId = 0;
  globalThis.document = doc; globalThis.window = win;
  globalThis.requestAnimationFrame = fn => { ticks.set(++tickId, fn); return tickId; };
  globalThis.cancelAnimationFrame = id => ticks.delete(id);
  const board = { ...target(), classList: classes(), scrollLeft: 0, scrollTop: 0, columns: [],
    querySelectorAll() { return this.columns; },
    getBoundingClientRect() { return { left: 0, right: 640, top: 80, bottom: 600 }; },
  };
  const elements = new Map();
  for (const [id, ids] of [['a', ['a1', 'a2', 'a3']], ['b', ['b1']], ['c', []]]) {
    const empty = { hidden: ids.length > 0 };
    const list = { children: [], querySelectorAll() { return this.children.filter(element => element !== empty); }, querySelector() { return empty; },
      insertBefore(element, next) {
        element.parentElement.children.splice(element.parentElement.children.indexOf(element), 1);
        const index = this.children.indexOf(next);
        this.children.splice(index < 0 ? this.children.length : index, 0, element);
        element.parentElement = this;
      },
    };
    const column = { dataset: { column: id }, classList: classes(), clientTop: 1, list,
      querySelector(selector) { return selector === 'h2' ? { textContent: id.toUpperCase() } : list; },
      getBoundingClientRect() { const left = board.columns.indexOf(this) * 320 - board.scrollLeft; return { left, right: left + 300, top: 100 - board.scrollTop }; },
    };
    list.column = column;
    board.columns.push(column);
    for (const taskId of ids) {
      const element = { dataset: { task: taskId, columnId: id }, classList: classes(), parentElement: list, offsetHeight: 90,
        get offsetTop() { return this.parentElement.children.indexOf(this) * 100 + 70; },
        get nextElementSibling() { return this.parentElement.children[this.parentElement.children.indexOf(this) + 1] || null; },
        closest(selector) { return selector === '.column' ? this.parentElement.column : selector === '[data-task]' ? this : null; },
        querySelector(selector) { return selector === '[data-task-drag]' ? this.handle : null; },
        getBoundingClientRect() { const box = this.parentElement.column.getBoundingClientRect(); return { left: box.left + 10, top: box.top + 1 + this.offsetTop, width: 280, height: 90 }; },
        getAnimations() { return []; },
        animate() { animations++; return { finished: Promise.resolve() }; },
        scrollIntoView() {},
        cloneNode() { return { classList: classes(), style: {}, setAttribute() {}, removeAttribute() {}, querySelectorAll() { return []; }, animate() { animations++; return { finished: Promise.resolve() }; }, remove() { floating.splice(floating.indexOf(this), 1); } }; },
      };
      element.handle = { isConnected: true,
        focus() { doc.activeElement = this; },
        closest(selector) { return selector === '[data-task]' ? element : selector === '.column' ? element.parentElement.column : this; },
      };
      elements.set(taskId, element);
      list.children.push(element);
    }
    list.children.push(empty);
  }
  const controller = attachTaskDrag({ board, onDrop: (...args) => commits.push(args), reducedMotion: () => reduced, announce: text => announcements.push(text), pulse() { pulses++; } });
  return { board, doc, win, controller, commits, floating, elements, announcements,
    order: () => board.columns.map(column => column.list.querySelectorAll().map(element => element.dataset.task)),
    lift(id) { board.emit('keydown', { target: elements.get(id).handle, key: ' ' }); },
    key(key) { doc.emit('keydown', { key }); },
    pointer(id, extra = {}) { const element = elements.get(id); const rect = element.getBoundingClientRect(); board.emit('pointerdown', { target: element.handle, button: 0, pointerId: 1, clientX: rect.left + 20, clientY: rect.top + 20, ...extra }); },
    tick(time) { const callbacks = [...ticks.values()]; ticks.clear(); callbacks.forEach(fn => fn(time)); },
    empty(id) { return board.columns.find(column => column.dataset.column === id).list.querySelector().hidden === false; },
    animations: () => animations, pulses: () => pulses,
    cleanup() { controller.cancel(); for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete globalThis[key]; else globalThis[key] = value; } },
  };
}

test('keyboard moves reorder and cross into an empty column, committing only on drop', () => {
  const f = fixture();
  try {
    f.lift('a2'); f.key('ArrowDown');
    assert.deepEqual(f.order(), [['a1', 'a3', 'a2'], ['b1'], []]);
    f.key('ArrowRight'); f.key('ArrowRight');
    assert.deepEqual(f.order(), [['a1', 'a3'], ['b1'], ['a2']]);
    assert.equal(f.empty('c'), false); assert.equal(f.commits.length, 0);
    f.key('Enter');
    assert.deepEqual(f.commits, [['a2', 'a', 'c', 0]]);
    assert.equal(f.elements.get('a2').dataset.columnId, 'c');
    assert.equal(f.doc.activeElement, f.elements.get('a2').handle);
    assert.equal(f.floating.length, 0); assert.equal(f.animations(), 0); assert.equal(f.pulses(), 1);
  } finally { f.cleanup(); }
});

test('Escape, Tab, blur and explicit cancellation restore exact positions and empty states without writes', () => {
  const f = fixture();
  try {
    for (const reason of ['Escape', 'Tab', 'blur', 'explicit']) {
      f.lift('b1'); f.key('ArrowRight');
      assert.equal(f.empty('b'), true); assert.equal(f.empty('c'), false);
      if (reason === 'blur') f.win.emit('blur'); else if (reason === 'explicit') f.controller.cancel(); else f.key(reason);
      assert.deepEqual(f.order(), [['a1', 'a2', 'a3'], ['b1'], []]);
      assert.equal(f.empty('b'), false); assert.equal(f.empty('c'), true);
      assert.equal(f.floating.length, 0); assert.equal(f.doc.handlers.get('keydown').size, 0);
    }
    assert.equal(f.commits.length, 0); assert.equal(f.pulses(), 0);
  } finally { f.cleanup(); }
});

test('pointer threshold protects clicks; pointer drop inserts at the target position and suppresses its click', () => {
  const f = fixture();
  try {
    f.pointer('a1');
    f.doc.emit('pointermove', { pointerId: 1, clientX: 33, clientY: 191 });
    assert.equal(f.controller.isDragging(), false);
    f.doc.emit('pointerup', { pointerId: 1 }); assert.equal(f.commits.length, 0);
    f.pointer('a1');
    f.doc.emit('pointermove', { pointerId: 1, clientX: 360, clientY: 185 });
    assert.deepEqual(f.order(), [['a2', 'a3'], ['a1', 'b1'], []]);
    assert.match(f.floating[0].style.transform, /340px, 165px/);
    f.doc.emit('pointerup', { pointerId: 1, clientX: 360, clientY: 185 });
    assert.deepEqual(f.commits, [['a1', 'a', 'b', 0]]);
    assert.equal(f.board.emit('click').stopped, true);
    assert.equal(f.doc.handlers.get('pointermove').size, 0);
  } finally { f.cleanup(); }
});

test('releasing outside the board or receiving pointercancel restores the original order', () => {
  const f = fixture();
  try {
    for (const reason of ['outside', 'pointercancel']) {
      f.pointer('a2');
      f.doc.emit('pointermove', { pointerId: 1, clientX: 360, clientY: 185 });
      if (reason === 'outside') f.doc.emit('pointerup', { pointerId: 1, clientX: 360, clientY: 30 });
      else f.doc.emit('pointercancel', { pointerId: 1 });
      assert.deepEqual(f.order(), [['a1', 'a2', 'a3'], ['b1'], []]);
      assert.equal(f.elements.get('a2').dataset.columnId, 'a');
      assert.equal(f.floating.length, 0);
    }
    assert.equal(f.commits.length, 0);
  } finally { f.cleanup(); }
});

test('card controls and touch scrolling do not start a note drag; touch handles do', () => {
  const f = fixture();
  try {
    const element = f.elements.get('a1');
    for (const control of ['a', 'button', 'input', 'label']) {
      const target = { closest(selector) { return selector === '[data-task]' ? element : selector === '[data-task-drag]' ? null : { tagName: control }; } };
      f.board.emit('pointerdown', { target, button: 0, pointerId: 1 });
      assert.equal(f.doc.handlers.get('pointermove')?.size || 0, 0);
    }
    f.pointer('a1', { target: element, pointerType: 'touch' });
    assert.equal(f.doc.handlers.get('pointermove')?.size || 0, 0);
    f.pointer('a1', { pointerType: 'touch' });
    f.doc.emit('pointermove', { pointerId: 1, clientX: 360, clientY: 185 });
    assert.equal(f.controller.isDragging(), true);
  } finally { f.cleanup(); }
});

test('mouse card dragging, both scrolling axes and normal settling motion are supported', async () => {
  const f = fixture({ reduced: false });
  try {
    f.pointer('a1', { target: f.elements.get('a1'), pointerType: 'mouse' });
    f.doc.emit('pointermove', { pointerId: 1, clientX: 638, clientY: 590 });
    f.tick(1); f.tick(33);
    assert.ok(f.board.scrollLeft > 0); assert.ok(f.board.scrollTop > 0);
    f.doc.emit('pointerup', { pointerId: 1 });
    assert.equal(f.commits.length, 1); assert.ok(f.animations() > 0);
    await Promise.resolve(); assert.equal(f.floating.length, 0);
  } finally { f.cleanup(); }
});
