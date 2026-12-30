import test from 'node:test';
import assert from 'node:assert/strict';
import { attachTaskDrag } from '../src/task-drag.js';
import { activeCardsHTML, insertBeforeItem, syncListCards } from '../src/view.js';

// A DOM contract double checks commit boundaries and cancellation independently of layout QA.
function fixture({ reduced = true, getChildIds, previewChildren, commitDrop, acceptDrop, ...options } = {}) {
  const saved = Object.fromEntries(['document', 'window', 'requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle'].map(key => [key, globalThis[key]]));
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
  const classes = () => ({ values: new Set(), contains(name) { return this.values.has(name); }, add(...names) { names.forEach(name => this.values.add(name)); }, remove(...names) { names.forEach(name => this.values.delete(name)); }, toggle(name, value) { if (value) this.values.add(name); else this.values.delete(name); } });
  const floating = [], commits = [], announcements = [];
  let animations = 0, pulses = 0, slots = 0;
  const copyNode = (dataset = {}, classNames = []) => {
    const classList = classes();
    classList.add(...classNames);
    return {
      classList, dataset: { ...dataset }, children: [], animations: [], style: { setProperty(name, value) { this[name] = value; }, getPropertyValue(name) { return this[name] ?? ''; } },
      setAttribute() {}, removeAttribute(name) { if (name === 'data-task') delete this.dataset.task; }, querySelectorAll() { return []; },
      querySelector(selector) { return this.children.find(child => selector === `.${child.className}`) ?? null; },
      append(element) { this.children.push(element); },
      cloneNode() { return copyNode(this.dataset, this.classList.values); },
      animate(frames, options) { animations++; this.animations.push({ frames, options }); return { finished: Promise.resolve() }; },
      remove() {
        const children = this.parentElement?.children ?? floating;
        const index = children.indexOf(this);
        if (index >= 0) children.splice(index, 1);
        this.parentElement = null;
      },
    };
  };
  const body = { classList: classes(), append(element) { floating.push(element); } };
  const doc = { ...target(), body, activeElement: body, createElement: () => copyNode() }, win = target();
  const ticks = new Map(); let tickId = 0; let frameTime = 0;
  const tick = (time = frameTime) => { frameTime = time; const callbacks = [...ticks.values()]; ticks.clear(); callbacks.forEach(fn => fn(time)); };
  // As in a browser, a frame follows pointer input. Repeating the last frame time keeps auto-scroll still.
  const emitOnDocument = doc.emit;
  doc.emit = function(type, extra) {
    const event = emitOnDocument.call(this, type, extra);
    if (type === 'pointermove') tick();
    return event;
  };
  globalThis.document = doc; globalThis.window = win;
  globalThis.getComputedStyle = element => element.style ?? {};
  globalThis.requestAnimationFrame = fn => { ticks.set(++tickId, fn); return tickId; };
  globalThis.cancelAnimationFrame = id => ticks.delete(id);
  const board = { ...target(), classList: classes(), scrollLeft: 0, scrollTop: 0, lists: [],
    querySelectorAll(selector) {
      return selector === '[data-task]' ? this.lists.flatMap(list => [...list.active.children, ...list.completed.children]) : this.lists;
    },
    getBoundingClientRect() { return { left: 0, right: 640, top: 80, bottom: 600 }; },
  };
  const elements = new Map();
  for (const [id, ids] of [['a', ['a1', 'a2', 'a3']], ['b', ['b1']], ['c', []]]) {
    const makeList = () => ({ children: [], querySelectorAll() { return this.children.filter(element => element.dataset.task); },
      get offsetHeight() { return this.children.length * 100; },
      get scrollHeight() { return this.offsetHeight; },
      insertBefore(element, next) {
        if (element.parentElement) element.parentElement.children.splice(element.parentElement.children.indexOf(element), 1);
        const index = this.children.indexOf(next);
        this.children.splice(index < 0 ? this.children.length : index, 0, element);
        element.parentElement = this;
      },
    });
    const active = makeList(), completed = makeList();
    const scroller = { scrollTop: 0, style: { paddingBottom: '0px' },
      getBoundingClientRect() {
        const { left, right } = list.getBoundingClientRect();
        return { left: left + 10, right, width: 290, top: 154, bottom: 600 };
      },
      get offsetHeight() { return active.offsetHeight + (section.open ? completed.offsetHeight : 0); },
      get clientHeight() { return this.offsetHeight; },
      querySelector() { return this; },
      animate() { return { cancel() {} }; },
    };
    const label = { textContent: '' };
    const summary = {
      animations: [],
      get offsetHeight() { return section.getBoundingClientRect().bottom ? 40 : 0; },
      get offsetTop() { return 64 + active.children.length * 100; },
      closest(selector) { return selector === '.list' ? list : null; },
      getBoundingClientRect() {
        const { top } = section.getBoundingClientRect();
        return { top, height: this.offsetHeight, bottom: top + this.offsetHeight };
      },
      getAnimations() { return []; },
      animate(frames) { this.animations.push(frames); },
    };
    const section = { open: false, classList: classes(), dataset: {},
      querySelector(selector) {
        return selector === 'summary' ? summary : label;
      },
      getBoundingClientRect() {
        if (!completed.children.length && !this.dataset.undrawn && !this.classList.contains('completed-drag-source')) return { top: 0, bottom: 0 };
        const top = list.getBoundingClientRect().top + 65 + active.children.length * 100 - scroller.scrollTop;
        return { top, bottom: top + 40 + (this.open ? completed.children.length * 100 : 0) };
      },
    };
    const list = { dataset: { list: id }, classList: classes(), clientTop: 1, active,
      completed, section, scroller, resizeAnimations: [],
      get offsetHeight() { return this.previewHeight ?? 74 + scroller.offsetHeight + summary.offsetHeight; },
      animate(frames) {
        const animation = { frames, finished: Promise.resolve(), cancel() { list.previewHeight = undefined; } };
        this.resizeAnimations.push(animation);
        return animation;
      },
      querySelector(selector) { if (selector === '.list-body' || selector === '.list-content') return scroller; return selector === 'h2' ? { textContent: id.toUpperCase() } : selector === '.completed-task-list' ? completed : active; },
      getBoundingClientRect() { const left = board.lists.indexOf(this) * 320 - board.scrollLeft; return { left, right: left + 300, top: 100, bottom: 600 }; },
    };
    active.list = completed.list = list;
    active.parentElement = list;
    completed.parentElement = section;
    board.lists.push(list);
    for (const taskId of ids) {
      const element = { dataset: { task: taskId, listId: id }, classList: classes(), parentElement: active, offsetHeight: 90, isConnected: true,
        get offsetTop() {
          const parent = this.parentElement.list;
          const start = this.parentElement === parent.completed
            ? parent.section.getBoundingClientRect().top - parent.getBoundingClientRect().top + parent.scroller.scrollTop + 40 : 70;
          return this.parentElement.children.indexOf(this) * 100 + start;
        },
        get nextElementSibling() { return this.parentElement.children[this.parentElement.children.indexOf(this) + 1] || null; },
        closest(selector) { return selector === '.list' ? this.parentElement.list : selector === '[data-task]' ? this : null; },
        contains(node) { return node === this; },
        querySelector(selector) { return selector === '.task-highlight' ? this.highlight : null; },
        focus() { doc.activeElement = this; },
        blur() { if (doc.activeElement === this) doc.activeElement = body; },
        getBoundingClientRect() { const box = this.parentElement.list.getBoundingClientRect(); return { left: box.left + 10, right: box.left + 290, top: box.top + 1 + this.offsetTop - this.parentElement.list.scroller.scrollTop, width: 280, height: 90 }; },
        getAnimations() { return []; },
        animate() { animations++; return { finished: Promise.resolve() }; },
        scrollIntoView() {},
        remove() { this.parentElement?.children.splice(this.parentElement.children.indexOf(this), 1); this.parentElement = null; },
        insertAdjacentHTML() {
          const child = {
            classList: classes(),
            animate() { return { finished: Promise.resolve() }; },
            remove: () => { if (this.lastElementChild === child) delete this.lastElementChild; },
          };
          this.lastElementChild = child;
        },
        cloneNode() { return copyNode(this.dataset); },
      };
      element.highlight = { offsetTop: -8, getBoundingClientRect: () => element.getBoundingClientRect() };
      elements.set(taskId, element);
      active.children.push(element);
    }
  }
  const controller = attachTaskDrag({ board, getChildIds, previewChildren, onDrop(...args) {
    commits.push(args);
    commitDrop?.(...args);
    return acceptDrop;
  }, reducedMotion: () => reduced, announce: text => announcements.push(text), pulse(kind) { if (kind === 'slot') slots++; else pulses++; }, ...options });
  return { board, doc, win, controller, commits, floating, elements, announcements,
    order: () => board.lists.map(list => list.active.querySelectorAll().map(element => element.dataset.task)),
    lift(id) { board.emit('keydown', { target: elements.get(id), key: ' ' }); },
    key(key) { doc.emit('keydown', { key }); },
    pointer(id, extra = {}) { const element = elements.get(id); const rect = element.getBoundingClientRect(); board.emit('pointerdown', { target: element, button: 0, pointerId: 1, clientX: rect.left + 20, clientY: rect.top + 20, ...extra }); },
    tick,
    animations: () => animations, pulses: () => pulses, slots: () => slots,
    cleanup() { controller.cancel(); for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete globalThis[key]; else globalThis[key] = value; } },
  };
}

test('keyboard moves reorder and cross into an empty list, committing only on drop', () => {
  const f = fixture();
  try {
    f.lift('a2'); f.key('ArrowDown');
    assert.deepEqual(f.order(), [['a1', 'a3', 'a2'], ['b1'], []]);
    const targets = () => f.board.lists.filter(list => list.classList.contains('task-drag-target')).map(list => list.dataset.list);
    assert.deepEqual(targets(), ['a']);
    f.key('ArrowRight'); f.key('ArrowRight');
    assert.deepEqual(f.order(), [['a1', 'a3'], ['b1'], ['a2']]);
    assert.deepEqual(targets(), ['c']);
    assert.equal(f.commits.length, 0);
    f.key('Enter');
    assert.deepEqual(targets(), []);
    assert.deepEqual(f.commits, [['a2', 'a', 'c', 0, false, null]]);
    assert.equal(f.elements.get('a2').dataset.listId, 'c');
    assert.equal(f.doc.activeElement, f.elements.get('a2'));
    assert.equal(f.floating.length, 0); assert.equal(f.animations(), 0); assert.equal(f.pulses(), 1);
    assert.equal(f.slots(), 3);
  } finally { f.cleanup(); }
});

test('Escape, Tab, blur and explicit cancellation restore exact positions and empty states without writes', () => {
  const f = fixture();
  try {
    for (const reason of ['Escape', 'Tab', 'blur', 'explicit']) {
      f.lift('b1'); f.key('ArrowRight');
      assert.deepEqual(f.order(), [['a1', 'a2', 'a3'], [], ['b1']]);
      if (reason === 'blur') f.win.emit('blur'); else if (reason === 'explicit') f.controller.cancel(); else f.key(reason);
      assert.deepEqual(f.order(), [['a1', 'a2', 'a3'], ['b1'], []]);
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
    f.elements.get('a1').focus();
    f.doc.emit('pointermove', { pointerId: 1, clientX: 360, clientY: 185 });
    assert.deepEqual(f.order(), [['a2', 'a3'], ['a1', 'b1'], []]);
    assert.match(f.floating[0].style.transform, /340px, 165px/);
    f.doc.emit('pointerup', { pointerId: 1, clientX: 360, clientY: 185 });
    assert.deepEqual(f.commits, [['a1', 'a', 'b', 0, false, null]]);
    assert.equal(f.doc.activeElement, f.doc.body);
    assert.equal(f.board.emit('click').stopped, true);
    assert.equal(f.doc.handlers.get('pointermove').size, 0);
  } finally { f.cleanup(); }
});

test('dropping in the original slot keeps the list menu visible until the task lands', async () => {
  const f = fixture({ reduced: false, acceptDrop: false });
  try {
    const [list] = f.board.lists;
    f.pointer('a1');
    f.doc.emit('pointermove', { pointerId: 1, clientX: 40, clientY: 202 });
    assert.equal(list.classList.contains('task-drag-target'), true);

    f.doc.emit('pointerup', { pointerId: 1, clientX: 40, clientY: 202 });
    assert.deepEqual(f.commits, [['a1', 'a', 'a', 0, false, null]]);
    assert.equal(f.floating[0].classList.contains('drag-ghost-settling'), true);
    assert.equal(list.classList.contains('task-drag-target'), true);

    await Promise.resolve();
    assert.equal(f.floating.length, 0);
    assert.equal(list.classList.contains('task-drag-target'), false);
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
      assert.equal(f.elements.get('a2').dataset.listId, 'a');
      assert.equal(f.floating.length, 0);
    }
    assert.equal(f.commits.length, 0);
  } finally { f.cleanup(); }
});

test('dropping where an empty Completed summary would be keeps the task active', () => {
  const f = fixture();
  try {
    const [, list] = f.board.lists;
    f.pointer('a1');
    f.doc.emit('pointermove', { pointerId: 1, clientX: 360, clientY: 280 });
    assert.equal(list.section.getBoundingClientRect().bottom, 0);
    assert.deepEqual(f.order(), [['a2', 'a3'], ['b1', 'a1'], []]);
    assert.deepEqual(list.completed.children, []);
    assert.equal(f.commits.length, 0);
    f.doc.emit('pointerup', { pointerId: 1, clientX: 360, clientY: 280 });
    assert.deepEqual(f.commits, [['a1', 'a', 'b', 1, false, null]]);
  } finally { f.cleanup(); }
});

test('the original Completed section stays available while its last task is dragged', () => {
  const f = fixture();
  try {
    const [list] = f.board.lists;
    const task = f.elements.get('a1');
    list.completed.insertBefore(task, null);
    list.section.open = true;
    f.pointer('a1');
    f.doc.emit('pointermove', { pointerId: 1, clientX: 40, clientY: 185 });
    assert.deepEqual(f.order()[0], ['a1', 'a2', 'a3']);
    assert.ok(list.section.getBoundingClientRect().bottom > 0);
    const summaryY = list.section.getBoundingClientRect().top + 20;
    f.doc.emit('pointermove', { pointerId: 1, clientX: 40, clientY: summaryY });
    assert.deepEqual(list.completed.children, [task]);

    f.doc.emit('pointermove', { pointerId: 1, clientX: 40, clientY: 185 });
    f.doc.emit('pointerup', { pointerId: 1, clientX: 40, clientY: 185 });
    assert.deepEqual(f.commits, [['a1', 'a', 'a', 0, false, null]]);
    assert.equal(list.section.open, false);
    assert.equal(list.section.getBoundingClientRect().bottom, 0);
  } finally { f.cleanup(); }
});

test('an open Completed section counts the tasks it has not drawn, and a task dropped on its header goes in at their top', () => {
  const f = fixture();
  try {
    const [, list] = f.board.lists;
    list.section.dataset.undrawn = '7';
    list.section.open = true;
    f.pointer('a1');
    f.doc.emit('pointermove', { pointerId: 1, clientX: 360, clientY: list.section.getBoundingClientRect().top + 20 });
    assert.deepEqual(list.completed.children, [f.elements.get('a1')]);
    assert.equal(list.section.querySelector('.completed-label').textContent, 'Completed tasks (8)');
    f.doc.emit('pointerup', { pointerId: 1, clientX: 360, clientY: list.section.getBoundingClientRect().top + 20 });
    assert.deepEqual(f.commits, [['a1', 'a', 'b', 0, true, null]]);
  } finally { f.cleanup(); }
});

test('a task held over a closed Completed section stays open, and is not completed when dropped there', () => {
  const f = fixture();
  try {
    const [, list] = f.board.lists;
    list.section.dataset.undrawn = '7';
    f.pointer('a1');
    const y = list.section.getBoundingClientRect().top + 20;
    f.doc.emit('pointermove', { pointerId: 1, clientX: 360, clientY: y });
    assert.deepEqual(list.completed.children, []);
    assert.equal(f.elements.get('a1').parentElement, list.active);
    assert.equal(list.section.open, false);
    f.doc.emit('pointerup', { pointerId: 1, clientX: 360, clientY: y });
    assert.equal(f.commits.length, 1);
    assert.equal(f.commits[0][4], false);
  } finally { f.cleanup(); }
});

test('a keyboard move into a closed Completed section draws its tasks first and lands after them', () => {
  const drew = [];
  const f = fixture({ drawCompleted(list) {
    drew.push(list.dataset.list);
    delete list.section.dataset.undrawn;
    list.completed.insertBefore(f.elements.get('b1'), null);
  } });
  try {
    const [source, destination] = f.board.lists;
    source.completed.insertBefore(f.elements.get('a1'), null);
    source.section.open = true;
    destination.section.dataset.undrawn = '1';
    f.lift('a1');
    f.key('ArrowRight');
    assert.deepEqual(drew, ['b']);
    assert.equal(destination.section.open, true);
    assert.deepEqual(destination.completed.children.map(element => element.dataset.task), ['b1', 'a1']);
    assert.equal(destination.section.querySelector('.completed-label').textContent, 'Completed tasks (2)');
    f.key('Enter');
    assert.deepEqual(f.commits, [['a1', 'a', 'b', 1, true, null]]);
  } finally { f.cleanup(); }
});

test('the task-sized gap follows the exact slot across status groups', () => {
  const f = fixture();
  try {
    const [, destination] = f.board.lists;
    const [first, last] = ['b1', 'a3'].map(id => f.elements.get(id));
    destination.completed.insertBefore(first, null);
    destination.completed.insertBefore(last, null);
    const move = (clientX, clientY) => f.doc.emit('pointermove', { pointerId: 1, clientX, clientY });
    const drop = (clientX, clientY) => f.doc.emit('pointerup', { pointerId: 1, clientX, clientY });
    const gap = f.elements.get('a1');
    const after = element => element.getBoundingClientRect().top + 65;
    const completedOrder = () => destination.completed.children.map(element => element.dataset.task);

    // A pointer over a closed Completed section leaves it closed and the card out of it.
    f.pointer('a1');
    move(360, 185);
    assert.equal(destination.section.open, false);
    assert.deepEqual(completedOrder(), ['b1', 'a3']);
    assert.equal(gap.classList.contains('task-drop-placeholder'), true);
    f.key('Escape');
    assert.equal(destination.section.open, false);
    assert.deepEqual(completedOrder(), ['b1', 'a3']);
    assert.deepEqual(f.order()[0], ['a1', 'a2']);
    assert.equal(f.commits.length, 0);

    // In an open section the card follows the exact slot.
    destination.section.open = true;
    f.pointer('a1');
    move(360, 185);
    const completedY = after(first);
    move(360, completedY);
    drop(360, completedY);
    assert.deepEqual(f.commits.at(-1), ['a1', 'a', 'b', 1, true, null]);
    assert.deepEqual(completedOrder(), ['b1', 'a1', 'a3']);

    f.pointer('a1');
    const summaryY = destination.section.getBoundingClientRect().top + 20;
    move(360, summaryY);
    assert.deepEqual(completedOrder(), ['a1', 'b1', 'a3']);
    drop(360, summaryY);
    assert.deepEqual(f.commits.at(-1), ['a1', 'b', 'b', 0, true, null]);

    f.pointer('a1');
    const active = f.elements.get('a2');
    move(40, 185);
    assert.deepEqual(f.order()[0], ['a1', 'a2']);
    const activeY = after(active);
    move(40, activeY);
    assert.deepEqual(f.order()[0], ['a2', 'a1']);
    drop(40, activeY);
    assert.deepEqual(f.commits.at(-1), ['a1', 'b', 'a', 1, false, null]);
    assert.deepEqual(f.order()[0], ['a2', 'a1']);
    assert.equal(gap.classList.contains('task-drop-placeholder'), false);
  } finally { f.cleanup(); }
});

test('an active gap opened from below a list does not immediately switch to Completed', () => {
  const f = fixture();
  try {
    const [, destination] = f.board.lists;
    destination.completed.insertBefore(f.elements.get('a3'), null);
    f.pointer('a1');
    f.doc.emit('pointermove', { pointerId: 1, clientX: 360, clientY: 380 });
    assert.deepEqual(f.order()[1], ['b1', 'a1']);
    assert.ok(destination.section.getBoundingClientRect().top < 380);
    f.doc.emit('pointermove', { pointerId: 1, clientX: 361, clientY: 381 });
    assert.deepEqual(f.order()[1], ['b1', 'a1']);
    f.doc.emit('pointerup', { pointerId: 1, clientX: 361, clientY: 381 });
    assert.deepEqual(f.commits.at(-1), ['a1', 'a', 'b', 1, false, null]);
  } finally { f.cleanup(); }
});

test('the Completed heading makes space for an active drag gap and moves back on cancel', async () => {
  const f = fixture({ reduced: false });
  try {
    const [, destination] = f.board.lists;
    destination.completed.insertBefore(f.elements.get('a3'), null);
    const heading = destination.section.querySelector('summary');
    f.pointer('a1');
    f.doc.emit('pointermove', { pointerId: 1, clientX: 360, clientY: 185 });
    assert.equal(destination.section.open, false);
    assert.deepEqual(heading.animations.at(-1), [{ transform: 'translateY(-100px)' }, { transform: 'translateY(0)' }]);

    f.key('Escape');
    assert.deepEqual(heading.animations.at(-1), [{ transform: 'translateY(100px)' }, { transform: 'translateY(0)' }]);
    assert.equal(f.commits.length, 0);
    await Promise.resolve();
  } finally { f.cleanup(); }
});

test('both populated lists resize from their current height when a drag reverses', async () => {
  const f = fixture({ reduced: false });
  try {
    const [source, destination] = f.board.lists;
    f.lift('a1');
    f.key('ArrowRight');
    assert.deepEqual(source.resizeAnimations.at(-1).frames.height, ['374px', '274px']);
    assert.deepEqual(destination.resizeAnimations.at(-1).frames.height, ['174px', '274px']);

    source.previewHeight = 300;
    destination.previewHeight = 250;
    f.key('ArrowLeft');
    assert.deepEqual(source.resizeAnimations.at(-1).frames.height, ['300px', '374px']);
    assert.deepEqual(destination.resizeAnimations.at(-1).frames.height, ['250px', '174px']);
    assert.equal(f.commits.length, 0);
    f.key('Escape');
    await Promise.resolve();
  } finally { f.cleanup(); }
});

test('card controls and a touch swipe do not start a note drag', () => {
  const f = fixture();
  try {
    const element = f.elements.get('a1');
    for (const control of ['a', 'button', 'input', 'label']) {
      const target = { closest(selector) { return selector === '[data-task]' ? element : { tagName: control }; } };
      f.board.emit('pointerdown', { target, button: 0, pointerId: 1 });
      assert.equal(f.doc.handlers.get('pointermove')?.size || 0, 0);
      f.board.emit('keydown', { target, key: ' ' });
      assert.equal(f.controller.isDragging(), false);
    }
    f.pointer('a1', { pointerType: 'touch' });
    assert.equal(f.controller.isDragging(), false);
    f.doc.emit('pointermove', { pointerId: 1, clientX: 360, clientY: 185 });
    assert.equal(f.controller.isDragging(), false);
    assert.equal(f.doc.handlers.get('pointermove')?.size || 0, 0);
  } finally { f.cleanup(); }
});

test('a touch hold on a card image lifts the card while a mouse press leaves it to picture drag', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture();
  try {
    const element = f.elements.get('a1');
    const imageButton = {
      closest(selector) {
        if (selector === '[data-task]') return element;
        if (selector.includes('.task-image')) return null;
        return this;
      },
    };
    f.pointer('a1', { target: imageButton, pointerType: 'mouse' });
    assert.equal(f.controller.isTracking(), false);
    assert.equal(f.controller.isDragging(), false);

    f.pointer('a1', { target: imageButton, pointerType: 'touch' });
    assert.equal(f.controller.isTracking(), true);
    assert.equal(f.controller.isDragging(), false);
    t.mock.timers.tick(350);
    assert.equal(f.controller.isDragging(), true);
    f.doc.emit('pointerup', { pointerId: 1 });
    assert.equal(f.controller.isDragging(), false);
  } finally { f.cleanup(); }
});

test('mouse card dragging, both scrolling axes and normal settling motion are supported', async () => {
  const f = fixture({ reduced: false });
  try {
    f.pointer('a1', { target: f.elements.get('a1'), pointerType: 'mouse' });
    f.doc.emit('pointermove', { pointerId: 1, clientX: 638, clientY: 590 });
    f.tick(1); f.tick(33);
    assert.ok(f.board.scrollLeft > 0);
    assert.equal(f.board.scrollTop, 0);
    const [first, second, target] = f.board.lists.map(list => list.scroller);
    assert.equal(first.scrollTop, 0);
    assert.equal(second.scrollTop, 0);
    assert.ok(target.scrollTop > 0);
    f.doc.emit('pointerup', { pointerId: 1 });
    assert.equal(f.commits.length, 1); assert.ok(f.animations() > 0);
    assert.equal(f.floating.length, 1);
    assert.equal(f.board.lists[2].classList.contains('task-drag-target'), true);
    await Promise.resolve();
    assert.equal(f.floating.length, 0);
    assert.equal(f.board.lists[2].classList.contains('task-drag-target'), false);
  } finally { f.cleanup(); }
});

test('rightward drag previews nesting without resizing until drop, and insertion before a child inherits its parent', async () => {
  const f = fixture();
  try {
    const child = f.elements.get('a2');
    const box = child.getBoundingClientRect();
    child.highlight.getBoundingClientRect = () => {
      const rect = child.getBoundingClientRect();
      const indent = child.dataset.parentTask ? 45 : 0;
      return { ...rect, left: rect.left + indent, right: rect.right - 12,
        width: rect.width - indent - 12, height: child.dataset.parentTask ? 104 : rect.height - 6 };
    };
    const y = box.top + 20;
    const startX = box.left + 20;
    const thresholdX = startX + 40;
    f.pointer('a2');
    f.doc.emit('pointermove', { pointerId: 1, clientX: thresholdX - 1, clientY: y });
    assert.equal(child.lastElementChild.classList.contains('is-visible'), false);
    f.doc.emit('pointermove', { pointerId: 1, clientX: thresholdX, clientY: y });
    assert.equal(child.dataset.parentTask, undefined);
    assert.equal(child.lastElementChild.classList.contains('is-visible'), true);
    assert.equal(f.floating[0].style.width, '290px');
    assert.equal(f.floating[0].style['--task-drag-gutter-end'], '22px');
    assert.equal(f.floating[0].style.height, '84px');
    assert.equal(f.floating[0].dataset.parentTask, undefined);
    f.doc.emit('pointermove', { pointerId: 1, clientX: thresholdX - 1, clientY: y });
    assert.equal(child.lastElementChild.classList.contains('is-visible'), false);
    f.key('Escape');
    assert.equal(child.dataset.parentTask, undefined);
    assert.equal(child.lastElementChild, undefined);

    f.pointer('a2');
    f.doc.emit('pointerup', { pointerId: 1, clientX: thresholdX, clientY: y });
    assert.equal(f.commits.length, 0);
    f.pointer('a2');
    f.doc.emit('pointermove', { pointerId: 1, clientX: thresholdX, clientY: y });
    f.doc.emit('pointerup', { pointerId: 1, clientX: thresholdX, clientY: y });
    assert.deepEqual(f.commits, [['a2', 'a', 'a', 1, false, 'a1']]);
    assert.equal(child.dataset.parentTask, 'a1');
    await Promise.resolve();
    assert.equal(child.lastElementChild, undefined);

    const sibling = f.elements.get('a3');
    f.pointer('a3');
    f.doc.emit('pointermove', { pointerId: 1, clientX: thresholdX - 1, clientY: y });
    assert.equal(sibling.lastElementChild.classList.contains('is-visible'), false);
    f.doc.emit('pointermove', { pointerId: 1, clientX: thresholdX, clientY: y });
    assert.equal(sibling.lastElementChild.classList.contains('is-visible'), true);
    f.doc.emit('pointermove', { pointerId: 1, clientX: thresholdX - 1, clientY: y });
    assert.equal(sibling.lastElementChild.classList.contains('is-visible'), false);
    f.doc.emit('pointerup', { pointerId: 1, clientX: thresholdX - 1, clientY: y });
    assert.deepEqual(f.order()[0], ['a1', 'a3', 'a2']);
    assert.deepEqual(f.commits.at(-1), ['a3', 'a', 'a', 1, false, 'a1']);

    f.lift('a2');
    assert.equal(child.lastElementChild.classList.contains('is-visible'), false);
    f.doc.emit('keydown', { key: 'ArrowLeft', shiftKey: true });
    assert.equal(child.lastElementChild.classList.contains('is-visible'), false);
    assert.equal(f.floating[0].style.width, '245px');
    assert.equal(f.floating[0].style['--task-drag-gutter-end'], '22px');
    assert.equal(f.floating[0].style.height, '104px');
    f.key('Enter');
    assert.deepEqual(f.commits.at(-1), ['a2', 'a', 'a', 2, false, null]);
  } finally { f.cleanup(); }
});

test('the nesting arrow confirms a newly accepted parent after landing', async () => {
  for (const acceptDrop of [true, false]) {
    const f = fixture({ reduced: false, acceptDrop });
    try {
      const child = f.elements.get('a2');
      f.lift('a2');
      f.doc.emit('keydown', { key: 'ArrowRight', shiftKey: true });
      const arrow = child.lastElementChild;
      assert.equal(arrow.classList.contains('is-confirmed'), false);
      f.key('Enter');
      assert.equal(arrow.classList.contains('is-confirmed'), false);
      assert.equal(child.dataset.parentTask, acceptDrop ? 'a1' : undefined);
      await Promise.resolve();
      assert.equal(f.floating.length, 0);
      assert.equal(arrow.classList.contains('is-visible'), false);
      assert.equal(arrow.classList.contains('is-confirmed'), acceptDrop);
      await Promise.resolve();
      assert.equal(child.lastElementChild, undefined);
    } finally { f.cleanup(); }
  }
});

test('the nesting arrow stays above the landing ghost until confirmation takes over', async () => {
  const f = fixture({ reduced: false });
  try {
    const child = f.elements.get('a2');
    const box = child.getBoundingClientRect();
    const startX = box.left + 20;
    const y = box.top + 20;
    f.pointer('a2');
    f.doc.emit('pointermove', { pointerId: 1, clientX: startX + 40, clientY: y });
    const arrow = child.lastElementChild;
    arrow.getBoundingClientRect = () => ({ left: box.left + 17, top: box.top + 8, width: 22, height: 22 });
    arrow.cloneNode = () => {
      const clone = f.doc.createElement('svg');
      for (const name of arrow.classList.values) clone.classList.add(name);
      return clone;
    };
    assert.equal(arrow.classList.contains('is-visible'), true);
    f.doc.emit('pointerup', { pointerId: 1, clientX: startX + 40, clientY: y });
    const landingArrow = f.floating.find(node => node.classList.contains('task-drop-nesting-arrow-landing'));
    assert.ok(landingArrow);
    assert.equal(landingArrow.style.left, `${box.left + 17}px`);
    assert.equal(landingArrow.style.top, `${box.top + 8}px`);
    assert.equal(landingArrow.classList.contains('is-visible'), false);
    assert.equal(arrow.classList.contains('is-visible'), false);
    await Promise.resolve();
    assert.equal(f.floating.length, 0);
    assert.equal(arrow.classList.contains('is-confirmed'), true);
  } finally { f.cleanup(); }
});

test('indent and outdent animate the floating card shape during landing', async () => {
  const f = fixture({ reduced: false });
  try {
    f.lift('a2');
    f.doc.emit('keydown', { key: 'ArrowRight', shiftKey: true });
    let ghost = f.floating[0];
    f.key('Enter');
    assert.equal(ghost.animations.length, 2);
    assert.equal(ghost.animations[0].options.duration, 160);
    await Promise.resolve();

    f.lift('a2');
    f.doc.emit('keydown', { key: 'ArrowLeft', shiftKey: true });
    ghost = f.floating[0];
    f.key('Enter');
    assert.equal(ghost.animations.length, 2);
    await Promise.resolve();

    f.lift('a2');
    ghost = f.floating[0];
    f.key('Enter');
    assert.equal(ghost.animations.length, 1);
    await Promise.resolve();
  } finally { f.cleanup(); }
});

test('dragging a parent previews its children in both sections and restores rejected drops', () => {
  const f = fixture({
    getChildIds: (listId, taskId) => taskId === 'a1' ? ['a2', 'a3'] : [],
    previewChildren(taskId, from, to, index, done, children) {
      const destination = f.board.lists.find(list => list.dataset.list === to);
      if (children.has('a3')) destination.completed.insertBefore(children.get('a3'), null);
      return true;
    },
    acceptDrop: false,
  });
  try {
    const [source, destination] = f.board.lists;
    const activeChild = f.elements.get('a2');
    const completedChild = f.elements.get('a3');
    const otherChild = f.elements.get('b1');
    source.completed.insertBefore(completedChild, null);
    otherChild.dataset.parentTask = 'b-parent';
    // Use a real task as the root of the destination group.
    const root = { ...otherChild, dataset: { task: 'b-parent', listId: 'b' } };
    destination.active.children.unshift(root);

    f.lift('a1');
    assert.equal(f.floating[0].classList.contains('task-drag-ghost'), true);
    assert.equal(f.floating[0].children.find(child => child.className === 'task-drag-count')?.textContent, '+1');
    assert.equal(source.active.children.filter(card => card.classList.contains('task-drop-child')).length, 0);
    assert.equal(source.completed.children.filter(card => card.classList.contains('task-drop-child')).length, 1);
    assert.equal(source.completed.children.find(card => card.classList.contains('task-drop-child')).classList.contains('task-drop-placeholder'), false);
    assert.equal(activeChild.hidden, true);
    assert.equal(completedChild.hidden, true);
    assert.match(f.announcements.at(-1), /2 child tasks/);
    f.key('ArrowRight');
    f.key('ArrowDown');
    assert.deepEqual(f.order()[1], ['b-parent', 'b1', 'a1']);
    assert.equal(destination.active.children.filter(card => card.classList.contains('task-drop-child')).length, 0);
    assert.equal(destination.completed.children[0].classList.contains('task-drop-child'), true);
    assert.equal(destination.completed.children[0].classList.contains('task-drop-placeholder'), false);
    assert.equal(f.elements.get('a1').lastElementChild.classList.contains('is-visible'), false);
    f.key('ArrowUp');
    assert.deepEqual(f.order()[1], ['a1', 'b-parent', 'b1']);
    f.key('Enter');

    assert.deepEqual(f.commits, [['a1', 'a', 'b', 0, false, null]]);
    assert.deepEqual(f.order(), [['a1', 'a2'], ['b-parent', 'b1'], []]);
    assert.equal(activeChild.hidden, false);
    assert.equal(completedChild.hidden, false);
    assert.deepEqual(source.completed.children, [completedChild]);
    assert.deepEqual(destination.completed.children, []);
    assert.equal(f.pulses(), 0);
  } finally { f.cleanup(); }
});

test('a task whose only subtasks are completed can still be dropped as a subtask, but not one with an open subtask', () => {
  for (const open of [false, true]) {
    const f = fixture({ getChildIds: (listId, taskId) => taskId === 'a3' ? ['a2'] : [] });
    try {
      const [source] = f.board.lists;
      if (!open) source.completed.insertBefore(f.elements.get('a2'), null);
      else source.active.insertBefore(f.elements.get('a3'), f.elements.get('a2'));
      f.lift('a3');
      f.doc.emit('keydown', { key: 'ArrowRight', shiftKey: true });
      assert.equal(f.elements.get('a3').lastElementChild.classList.contains('is-visible'), !open);
      f.key('Enter');
      assert.equal(f.commits.at(-1)?.[5] ?? null, open ? null : 'a1');
    } finally { f.cleanup(); }
  }
});

test('a dropped group keeps its slot highlighted and reveals all rows together after settling', async () => {
  const f = fixture({
    reduced: false,
    getChildIds: (listId, taskId) => taskId === 'a1' ? ['a2'] : [],
    commitDrop() {
      const parent = f.elements.get('a1');
      const child = f.elements.get('a2');
      parent.parentElement.insertBefore(child, parent.nextElementSibling);
    },
  });
  try {
    const parent = f.elements.get('a1');
    const child = f.elements.get('a2');
    child.dataset.parentTask = 'a1';
    f.lift('a1');
    assert.equal(parent.classList.contains('task-drop-placeholder'), true);
    assert.equal(child.hidden, true);
    f.key('ArrowRight');
    f.key('Enter');
    assert.deepEqual(f.commits, [['a1', 'a', 'b', 0, false, null]]);
    assert.equal(f.floating[0].classList.contains('drag-ghost-settling'), true);
    assert.equal(parent.classList.contains('task-drop-placeholder'), true);
    assert.equal(child.classList.contains('task-drop-child'), true);
    assert.equal(child.classList.contains('task-drop-placeholder'), true);
    assert.equal(child.hidden, false);
    await Promise.resolve();
    assert.equal(f.floating.length, 0);
    assert.equal(parent.classList.contains('task-drop-placeholder'), false);
    assert.equal(child.classList.contains('task-drop-placeholder'), false);
    assert.equal(child.classList.contains('task-drop-child'), false);
  } finally { f.cleanup(); }
});

test('tall tasks and notes compact their ghost and drop slot, re-anchor to the pointer, and expand on landing', async () => {
  const f = fixture({ reduced: false });
  try {
    const [source] = f.board.lists;
    const tall = f.elements.get('a1');
    tall.style = {
      setProperty(name, value) { this[name] = value; },
      removeProperty(name) { delete this[name]; },
    };
    const origRect = tall.getBoundingClientRect.bind(tall);
    tall.getBoundingClientRect = () => ({ ...origRect(), height: 420 });
    tall.offsetHeight = 420;
    source.scroller.scrollTop = 200;

    // Grab near the bottom of the tall card.
    const box = tall.getBoundingClientRect();
    f.pointer('a1', { clientX: box.left + 20, clientY: box.top + 320 });
    f.doc.emit('pointermove', { pointerId: 1, clientX: box.left + 20, clientY: box.top + 330 });

    const ghost = f.floating[0];
    assert.equal(ghost.classList.contains('task-drag-compact'), true);
    assert.equal(ghost.style.height, '112px');
    assert.equal(tall.classList.contains('task-drop-compact'), true);
    assert.equal(tall.style['--task-drop-compact-height'], '112px');
    // Compacting re-anchors the ghost vertically around the pointer (56px from top) and compensates scrollTop.
    assert.match(ghost.style.transform, new RegExp(`${box.top + 330 - 56}px`));
    assert.equal(source.scroller.scrollTop, 0);

    // Dropping expands the slot and animates the ghost back to full height.
    f.doc.emit('pointerup', { pointerId: 1, clientX: box.left + 20, clientY: box.top + 330 });
    assert.equal(tall.classList.contains('task-drop-compact'), false);
    assert.equal(tall.style['--task-drop-compact-height'], undefined);
    assert.equal(ghost.classList.contains('task-drag-compact'), false);
    assert.equal(ghost.style.height, '420px');
    assert.ok(ghost.animations.some(anim => Array.isArray(anim.frames)
      && anim.frames[0]?.height === '112px' && anim.frames[1]?.height === '420px'));

    await Promise.resolve();
    assert.equal(f.floating.length, 0);
  } finally { f.cleanup(); }
});

test('barely-tall cards below the compaction threshold stay full height without compacting', () => {
  const f = fixture();
  try {
    const medium = f.elements.get('a1');
    const origRect = medium.getBoundingClientRect.bind(medium);
    medium.getBoundingClientRect = () => ({ ...origRect(), height: 128 });
    medium.offsetHeight = 128;

    f.lift('a1');
    assert.equal(f.floating[0].classList.contains('task-drag-compact'), false);
    assert.equal(f.floating[0].style.height, '128px');
    assert.equal(medium.classList.contains('task-drop-compact'), false);
    f.key('Escape');
  } finally { f.cleanup(); }
});

function categoryTab(id) {
  const classList = { values: new Set(), add(name) { this.values.add(name); }, remove(name) { this.values.delete(name); }, contains(name) { return this.values.has(name); } };
  return { dataset: { category: id }, classList, closest() { return this; } };
}

test('holding a task over another category tab hands the floating card to that category', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const tab = categoryTab('home');
  const opened = [];
  let accept = false;
  const f = fixture({
    categoryStrip: { contains: element => element === tab },
    onCategoryOpen(id, carried) { opened.push({ id, carried }); return accept; },
  });
  f.doc.elementFromPoint = (x, y) => y < 80 ? tab : null;
  try {
    f.pointer('a2');
    f.doc.emit('pointermove', { pointerId: 1, clientX: 40, clientY: 40 });
    assert.equal(tab.classList.contains('list-drop-target'), true);
    t.mock.timers.tick(499);
    assert.equal(opened.length, 0);
    // Leaving the tab restarts the wait.
    f.doc.emit('pointermove', { pointerId: 1, clientX: 40, clientY: 300 });
    assert.equal(tab.classList.contains('list-drop-target'), false);
    f.doc.emit('pointermove', { pointerId: 1, clientX: 40, clientY: 40 });
    t.mock.timers.tick(499);
    assert.equal(opened.length, 0);
    t.mock.timers.tick(1);
    assert.equal(opened.length, 1);
    const [{ id, carried }] = opened;
    assert.equal(id, 'home');
    assert.deepEqual([carried.taskId, carried.listId, carried.completed, carried.childCount], ['a2', 'a', false, 0]);
    assert.ok(carried.ghost);
    assert.equal(tab.classList.contains('list-drop-target'), false);
    // The source board is back in order, and the old controller no longer owns the pointer.
    assert.deepEqual(f.order(), [['a1', 'a2', 'a3'], ['b1'], []]);
    assert.equal(f.controller.isTracking(), false);
    assert.equal(f.doc.handlers.get('pointermove').size, 0);
    // A category that could not open drops the floating card without a write.
    assert.equal(f.floating.length, 0);
    assert.equal(f.commits.length, 0);

    accept = true;
    f.pointer('a1');
    f.doc.emit('pointermove', { pointerId: 1, clientX: 40, clientY: 40 });
    t.mock.timers.tick(500);
    assert.equal(opened.length, 2);
    assert.equal(f.floating.length, 1);
    assert.equal(opened[1].carried.ghost, f.floating[0]);
  } finally { f.cleanup(); }
});

test('a resumed drag places its carried card in a list and commits through onCategoryDrop', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const drops = [];
  let landed = null;
  const f = fixture({ onCategoryDrop(...args) { drops.push(args); return landed; } });
  try {
    // A card from another category: it is not on this board.
    const card = f.elements.get('b1');
    f.board.lists[1].active.children.splice(0, 1);
    card.parentElement = null;
    const ghost = { dataset: {}, classList: { add() {}, remove() {} }, style: { setProperty() {} }, remove() {}, getBoundingClientRect: () => ({ left: 0, top: 0 }) };
    const carried = { categoryId: 'work', taskId: 'b1', listId: 'b', completed: false, childCount: 0, card, ghost,
      offsetX: 20, offsetY: 20, x: 360, y: 40, pointerId: 1, mouse: true };
    assert.equal(f.controller.resume(carried), true);
    assert.equal(f.controller.isDragging(), true);
    assert.equal(card.parentElement, null);
    f.doc.emit('pointermove', { pointerId: 1, clientX: 360, clientY: 185 });
    assert.deepEqual(f.order(), [['a1', 'a2', 'a3'], ['b1'], []]);
    assert.equal(card.classList.contains('task-drop-placeholder'), true);

    landed = { element: card, children: [] };
    f.doc.emit('pointerup', { pointerId: 1, clientX: 360, clientY: 185 });
    assert.equal(drops.length, 1);
    assert.equal(drops[0][0], carried);
    assert.deepEqual(drops[0].slice(1), ['b', 0, false, null]);
    assert.equal(f.commits.length, 0);
    assert.equal(card.classList.contains('task-drop-placeholder'), false);
    assert.equal(f.controller.isTracking(), false);
    assert.equal(f.pulses(), 1);
  } finally { f.cleanup(); }
});

test('selected tasks travel with the dragged one, wait hidden, and count in the drop index', async () => {
  const batches = [];
  const f = fixture({ getBatch: id => id === 'a3' ? ['a1'] : [], onBatchDrop: (...args) => batches.push(args) });
  try {
    f.lift('a3');
    assert.equal(f.elements.get('a1').hidden, true);
    assert.equal(f.floating[0].children.find(child => child.className === 'task-drag-count').textContent, '2');
    // a1 travels as a card stacked behind the dragged one.
    assert.equal(f.floating.length, 2);
    assert.equal(f.floating[1].classList.contains('drag-follower'), true);
    assert.match(f.floating[1].style.transform, /translate\(12px, 12px\)$/);
    f.key('ArrowUp');
    f.key('Enter');
    // a1 is still before the drop slot in the saved list, so the index counts it.
    assert.deepEqual(f.commits, [['a3', 'a', 'a', 1, false, null, ['a1']]]);
    await Promise.resolve();
    assert.deepEqual(batches, [['a3', ['a1']]]);
    assert.equal(f.elements.get('a1').hidden, false);
    assert.equal(f.floating.length, 0);
  } finally { f.cleanup(); }
});

test('a tall selected card keeps its width as it is compacted into the dragged stack', () => {
  const f = fixture({ getBatch: id => id === 'a3' ? ['a1'] : [] });
  // A browser's DOMRect has its fields on the prototype, so copying it by spreading loses them.
  const rect = Object.create({ left: 10, right: 290, top: 171, width: 280, height: 400 });
  f.elements.get('a1').getBoundingClientRect = () => rect;
  try {
    f.lift('a3');
    assert.equal(f.floating[1].classList.contains('task-drag-compact'), true);
    assert.equal(f.floating[1].style.width, '280px');
    assert.equal(f.floating[1].style.height, '112px');
  } finally { f.cleanup(); }
});

test('a cancelled batch drag shows the selected tasks again without moving them', () => {
  const batches = [];
  const f = fixture({ getBatch: () => ['a2', 'b1'], onBatchDrop: (...args) => batches.push(args) });
  try {
    f.lift('a1');
    assert.deepEqual(['a2', 'b1', 'a3'].map(id => Boolean(f.elements.get(id).hidden)), [true, true, false]);
    f.key('ArrowRight');
    f.key('Escape');
    assert.deepEqual(f.order(), [['a1', 'a2', 'a3'], ['b1'], []]);
    assert.deepEqual(['a2', 'b1'].map(id => f.elements.get(id).hidden), [false, false]);
    assert.equal(f.commits.length, 0);
    assert.equal(batches.length, 0);
  } finally { f.cleanup(); }
});

test('holding a task over a phone list tab aims it at the top of that list, then shows the list', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const tab = { ...categoryTab(), dataset: { id: 'b' } };
  const opened = [];
  const f = fixture({ listStrip: { contains: element => element === tab }, onListOpen: id => opened.push(id) });
  f.doc.elementFromPoint = (x, y) => y < 80 ? tab : null;
  try {
    f.pointer('a2');
    f.doc.emit('pointermove', { pointerId: 1, clientX: 40, clientY: 40 });
    assert.equal(tab.classList.contains('task-drop-target'), true);
    assert.deepEqual(f.order(), [['a1', 'a3'], ['a2', 'b1'], []]);
    t.mock.timers.tick(500);
    assert.deepEqual(opened, ['b']);
    f.doc.emit('pointerup', { pointerId: 1, clientX: 40, clientY: 40 });
    assert.deepEqual(f.commits, [['a2', 'a', 'b', 0, false, null]]);
    assert.equal(tab.classList.contains('task-drop-target'), false);
  } finally { f.cleanup(); }
});

test('a touch drag held over a phone category icon opens that category', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const icon = { ...categoryTab(), dataset: { id: 'work' } };
  const opened = [];
  const f = fixture({
    categoryBar: { contains: element => element === icon },
    onCategoryOpen(id) { opened.push(id); return true; },
  });
  f.doc.elementFromPoint = (x, y) => y > 700 ? icon : null;
  try {
    f.pointer('a2', { pointerType: 'touch' });
    t.mock.timers.tick(350);
    f.doc.emit('pointermove', { pointerId: 1, clientX: 40, clientY: 760 });
    assert.equal(icon.classList.contains('list-drop-target'), true);
    t.mock.timers.tick(500);
    assert.deepEqual(opened, ['work']);
    assert.equal(f.commits.length, 0);
  } finally { f.cleanup(); }
});

// A phone's board, on which the second list is the one in view.
function onePage(board, turns) {
  globalThis.matchMedia ??= /** @type {any} */ (() => ({ matches: true }));
  const rect = board.getBoundingClientRect();
  Object.assign(board, { style: { getPropertyValue: () => 'x mandatory' }, scrollTo: ({ left }) => turns.push(left),
    getBoundingClientRect: () => ({ ...rect, width: rect.right - rect.left }) });
}

test('a phone turns to the next list only for a card held still against the side of the screen', () => {
  const f = fixture();
  const turns = [];
  // One list fills the screen: the second is in view, with the third after it.
  onePage(f.board, turns);
  const [, second, third] = f.board.lists;
  Object.assign(second, { nextElementSibling: third, previousElementSibling: null });
  third.matches = () => true;
  const move = (clientX, clientY, time) => { f.doc.emit('pointermove', { pointerId: 1, clientX, clientY }); f.tick(time); };
  try {
    f.pointer('b1');
    // Near the side, as when nesting a task, however long.
    move(590, 300, 100);
    f.tick(2000);
    assert.deepEqual(turns, []);
    // At the side, but still on its way down the list.
    for (let i = 0; i < 10; i++) move(630, 300 + i * 20, 2100 + i * 100);
    assert.deepEqual(turns, []);
    // Held still there, it turns once, then again after a pause.
    f.tick(3150);
    assert.equal(turns.length, 0);
    f.tick(3250);
    assert.equal(turns.length, 1);
    f.tick(3850);
    assert.equal(turns.length, 1);
    f.tick(3950);
    assert.equal(turns.length, 2);
  } finally { f.cleanup(); }
});

test('a card picked up at the side of a phone\'s screen has to leave it before it turns the page', () => {
  const f = fixture();
  const turns = [];
  onePage(f.board, turns);
  const [first, second] = f.board.lists;
  Object.assign(second, { nextElementSibling: null, previousElementSibling: first });
  first.matches = () => true;
  const move = (clientX, clientY, time) => { f.doc.emit('pointermove', { pointerId: 1, clientX, clientY }); f.tick(time); };
  try {
    f.pointer('b1', { clientX: 10, clientY: 200 });
    move(10, 260, 100);
    f.tick(3000);
    assert.deepEqual(turns, []);
    move(100, 260, 3100);
    move(10, 260, 3200);
    f.tick(3800);
    assert.equal(turns.length, 1);
  } finally { f.cleanup(); }
});

test('activeCardsHTML wraps consecutive tasks and standalone notes in .list-card containers', () => {
  assert.equal(activeCardsHTML([], 'l1', new Map()), '');
  const html = activeCardsHTML([
    { id: 't1', title: 'First', details: '', done: false },
    { id: 't2', title: 'Second', details: '', done: false },
    { id: 'n1', kind: 'note', title: 'Note A', details: '', done: false },
    { id: 'n2', kind: 'note', title: 'Note B', details: '', done: false },
    { id: 't3', title: 'Third', details: '', done: false },
  ], 'l1', new Map());
  const cards = [...html.matchAll(/<div class="(list-card [^"]+)">([\s\S]*?)<\/div>(?=<div class="list-card|$)/g)]
    .map(([, cls, body]) => [cls, [...body.matchAll(/data-task="([^"]+)"/g)].map(m => m[1])]);
  assert.deepEqual(cards, [
    ['list-card list-card-tasks', ['t1', 't2']],
    ['list-card list-card-note', ['n1']],
    ['list-card list-card-note', ['n2']],
    ['list-card list-card-tasks', ['t3']],
  ]);
});

test('syncListCards splits and merges .list-card containers when moving items across notes and gaps', () => {
  const savedDoc = globalThis.document;
  const makeNode = (className = '', id = '') => {
    const node = {
      id,
      parentElement: null,
      children: [],
      _classes: new Set(className.split(/\s+/).filter(Boolean)),
      get className() { return [...this._classes].join(' '); },
      set className(value) { this._classes = new Set(String(value).split(/\s+/).filter(Boolean)); },
      classList: {
        contains: name => node._classes.has(name),
      },
      contains(target) {
        if (target === node) return true;
        return node.children.some(child => child.contains(target));
      },
      insertBefore(child, reference) {
        if (child.parentElement) {
          const prev = child.parentElement.children;
          const idx = prev.indexOf(child);
          if (idx >= 0) prev.splice(idx, 1);
        }
        const at = reference ? node.children.indexOf(reference) : -1;
        node.children.splice(at < 0 ? node.children.length : at, 0, child);
        child.parentElement = node;
      },
      append(child) { node.insertBefore(child, null); },
      remove() {
        if (!node.parentElement) return;
        const idx = node.parentElement.children.indexOf(node);
        if (idx >= 0) node.parentElement.children.splice(idx, 1);
        node.parentElement = null;
      },
    };
    return node;
  };
  globalThis.document = /** @type {any} */ ({ createElement: () => makeNode() });
  try {
    const list = makeNode('task-list');
    const t1 = makeNode('task', 't1');
    const t2 = makeNode('task', 't2');
    const n1 = makeNode('task note', 'n1');
    const gap = makeNode('image-drop-gap', 'gap');
    const shape = () => list.children.map(child => child.classList.contains('list-card')
      ? [child.className, child.children.map(item => item.id)]
      : [child.className, child.id]);

    list.append(t1);
    list.append(t2);
    list.append(n1);
    syncListCards(list);
    assert.deepEqual(shape(), [
      ['list-card list-card-tasks', ['t1', 't2']],
      ['list-card list-card-note', ['n1']],
    ]);

    // Dragging a note between two tasks splits their task card into two.
    insertBeforeItem(list, n1, t2);
    assert.deepEqual(shape(), [
      ['list-card list-card-tasks', ['t1']],
      ['list-card list-card-note', ['n1']],
      ['list-card list-card-tasks', ['t2']],
    ]);

    // Moving the note back out merges the two task cards into one again.
    insertBeforeItem(list, n1, null);
    assert.deepEqual(shape(), [
      ['list-card list-card-tasks', ['t1', 't2']],
      ['list-card list-card-note', ['n1']],
    ]);

    // An image drop gap splits a task card while open and merges it back when removed.
    insertBeforeItem(list, gap, t2);
    assert.deepEqual(shape(), [
      ['list-card list-card-tasks', ['t1']],
      ['image-drop-gap', 'gap'],
      ['list-card list-card-tasks', ['t2']],
      ['list-card list-card-note', ['n1']],
    ]);
    gap.remove();
    syncListCards(list);
    assert.deepEqual(shape(), [
      ['list-card list-card-tasks', ['t1', 't2']],
      ['list-card list-card-note', ['n1']],
    ]);
  } finally {
    globalThis.document = savedDoc;
  }
});
