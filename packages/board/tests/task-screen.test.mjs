import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { exampleWorkspace } from './fixtures.mjs';

const VOID_TAGS = new Set(['INPUT', 'IMG', 'BR', 'HR', 'PATH', 'CIRCLE', 'RECT', 'LINE', 'POLYLINE', 'POLYGON', 'META', 'LINK']);

function parseAttributes(raw) {
  const attrs = new Map();
  for (const match of raw.matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    const name = match[1].toLowerCase();
    const val = match[2] ?? match[3] ?? match[4] ?? '';
    attrs.set(name, val);
  }
  return attrs;
}

function createDomDouble() {
  const globals = [
    'document', 'window', 'matchMedia', 'CSS', 'HTMLTextAreaElement', 'HTMLInputElement',
    'Element', 'ResizeObserver', 'getComputedStyle', 'requestAnimationFrame', 'createImageBitmap', 'innerWidth', 'innerHeight',
  ];
  const previous = Object.fromEntries(globals.map(k => [k, globalThis[k]]));

  function splitSelectorList(selector) {
    const parts = [];
    let depth = 0, quote = '', start = 0;
    for (let i = 0; i < selector.length; i++) {
      const ch = selector[i];
      if (quote) { if (ch === quote) quote = ''; continue; }
      if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '(' || ch === '[') depth++;
      else if (ch === ')' || ch === ']') depth--;
      else if (ch === ',' && depth === 0) { parts.push(selector.slice(start, i).trim()); start = i + 1; }
    }
    parts.push(selector.slice(start).trim());
    return parts.filter(Boolean);
  }

  function matchSimple(el, sel) {
    if (!el || !el.tagName) return false;
    let rest = sel.trim();
    if (!rest) return false;
    const pseudoNot = rest.match(/:not\(([^)]+)\)/);
    if (pseudoNot) {
      const inner = pseudoNot[1].replace(/\s*\*$/, '').trim();
      if (inner) {
        for (let cur = el; cur; cur = cur.parentElement) if (matchSimple(cur, inner)) return false;
      }
      rest = rest.replace(pseudoNot[0], '');
    }
    if (rest.startsWith(':scope')) rest = rest.slice(6);
    const tagMatch = rest.match(/^([a-zA-Z0-9_-]+)/);
    if (tagMatch) {
      if (el.tagName !== tagMatch[1].toUpperCase()) return false;
      rest = rest.slice(tagMatch[0].length);
    }
    for (const m of rest.matchAll(/\[([^=\]]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/g)) {
      const attr = m[1].toLowerCase();
      const expected = m[2] ?? m[3] ?? m[4];
      const actual = el.getAttribute(attr);
      if (actual === null) return false;
      if (expected !== undefined && actual !== expected) return false;
    }
    rest = rest.replace(/\[[^\]]*\]/g, '');
    for (const m of rest.matchAll(/#([a-zA-Z0-9_-]+)/g)) {
      if (el.id !== m[1]) return false;
    }
    for (const m of rest.matchAll(/\.([a-zA-Z0-9_-]+)/g)) {
      if (!el.classList.contains(m[1])) return false;
    }
    return true;
  }

  function matchComplex(el, selector) {
    for (const branch of splitSelectorList(selector)) {
      const tokens = branch.replace(/\s*>\s*/g, ' > ').trim().split(/\s+/);
      let idx = tokens.length - 1;
      let cur = el;
      let ok = matchSimple(cur, tokens[idx]);
      idx--;
      while (ok && idx >= 0) {
        if (tokens[idx] === '>') {
          idx--;
          cur = cur?.parentElement;
          ok = Boolean(cur && matchSimple(cur, tokens[idx]));
        } else {
          cur = cur?.parentElement;
          while (cur && !matchSimple(cur, tokens[idx])) cur = cur.parentElement;
          ok = Boolean(cur);
        }
        idx--;
      }
      if (ok) return true;
    }
    return false;
  }

  class MockElement {
    constructor(tag = 'DIV') {
      this.tagName = tag.toUpperCase();
      this.handlers = new Map();
      this.attributes = new Map();
      this.children = [];
      this.style = {
        props: new Map(),
        getPropertyValue: k => this.style.props.get(k) ?? '',
        setProperty: (k, v) => this.style.props.set(k, String(v)),
        removeProperty: k => this.style.props.delete(k),
      };
      this.parentElement = null;
      this.open = false;
      this.inert = false;
      this.scrollTop = 0;
      this.scrollHeight = 24;
      this.offsetWidth = 200;
      this.offsetHeight = 150;
      this.tabIndex = 0;
      this._textContent = '';
      this.dataset = new Proxy({}, {
        get: (_, key) => this.attributes.get(`data-${String(key).replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)}`),
        set: (_, key, val) => { this.setAttribute(`data-${String(key).replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)}`, String(val)); return true; },
        deleteProperty: (_, key) => { this.removeAttribute(`data-${String(key).replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)}`); return true; },
      });
      this.classList = {
        add: (...names) => {
          const set = new Set((this.getAttribute('class') || '').split(/\s+/).filter(Boolean));
          for (const n of names) set.add(n);
          this.setAttribute('class', [...set].join(' '));
        },
        remove: (...names) => {
          const set = new Set((this.getAttribute('class') || '').split(/\s+/).filter(Boolean));
          for (const n of names) set.delete(n);
          if (set.size) this.setAttribute('class', [...set].join(' ')); else this.removeAttribute('class');
        },
        toggle: (name, force) => {
          const has = this.classList.contains(name);
          const on = force === undefined ? !has : Boolean(force);
          if (on) this.classList.add(name); else this.classList.remove(name);
          return on;
        },
        contains: name => (this.getAttribute('class') || '').split(/\s+/).includes(name),
      };
    }
    get id() { return this.getAttribute('id') ?? ''; }
    set id(v) { this.setAttribute('id', v); }
    get className() { return this.getAttribute('class') ?? ''; }
    set className(v) { this.setAttribute('class', String(v)); }
    get hidden() { return this.attributes.has('hidden'); }
    set hidden(v) { if (v) this.attributes.set('hidden', ''); else this.attributes.delete('hidden'); }
    get disabled() { return this.attributes.has('disabled'); }
    set disabled(v) { if (v) this.attributes.set('disabled', ''); else this.attributes.delete('disabled'); }
    get isConnected() {
      for (let cur = this; cur; cur = cur.parentElement) if (cur === doc.body || cur === doc.documentElement) return true;
      return false;
    }
    get previousElementSibling() {
      const sibs = this.parentElement?.children;
      if (!sibs) return null;
      const i = sibs.indexOf(this);
      return i > 0 ? sibs[i - 1] : null;
    }
    get nextElementSibling() {
      const sibs = this.parentElement?.children;
      if (!sibs) return null;
      const i = sibs.indexOf(this);
      return i >= 0 && i + 1 < sibs.length ? sibs[i + 1] : null;
    }
    get childElementCount() { return this.children.length; }
    get lastElementChild() { return this.children.at(-1) ?? null; }
    get textContent() {
      return this._textContent || this.children.map(c => c.textContent).join('');
    }
    set textContent(v) {
      this._textContent = String(v);
      this.children = [];
    }
    set innerHTML(markup) {
      this.children = [];
      this._textContent = '';
      const stack = [this];
      const tokenRe = /<\/([a-zA-Z0-9_-]+)>|<([a-zA-Z0-9_-]+)([^>]*)>|([^<]+)/g;
      for (const m of String(markup).matchAll(tokenRe)) {
        if (m[1]) {
          if (stack.length > 1) stack.pop();
        } else if (m[2]) {
          const tag = m[2].toUpperCase();
          const rawAttrs = m[3] || '';
          const selfClose = rawAttrs.endsWith('/') || VOID_TAGS.has(tag);
          const child = createEl(tag);
          for (const [k, v] of parseAttributes(rawAttrs.replace(/\/$/, ''))) child.setAttribute(k, v);
          stack.at(-1).append(child);
          if (!selfClose) stack.push(child);
        } else if (m[4]) {
          stack.at(-1)._textContent += m[4];
        }
      }
    }
    get innerHTML() { return ''; }
    getAttribute(k) { return this.attributes.get(k.toLowerCase()) ?? null; }
    setAttribute(k, v) { this.attributes.set(k.toLowerCase(), String(v)); }
    removeAttribute(k) { this.attributes.delete(k.toLowerCase()); }
    toggleAttribute(k, force) {
      const on = force === undefined ? !this.attributes.has(k.toLowerCase()) : Boolean(force);
      if (on) this.setAttribute(k, ''); else this.removeAttribute(k);
    }
    append(...items) {
      for (const item of items) {
        if (item && typeof item === 'object') {
          item.remove?.();
          item.parentElement = this;
          this.children.push(item);
        }
      }
    }
    replaceChildren(...items) {
      for (const c of this.children) c.parentElement = null;
      this.children = [];
      this.append(...items);
    }
    remove() {
      const sibs = this.parentElement?.children;
      if (!sibs) return;
      const i = sibs.indexOf(this);
      if (i >= 0) sibs.splice(i, 1);
      this.parentElement = null;
    }
    contains(other) {
      for (let cur = other; cur; cur = cur.parentElement) if (cur === this) return true;
      return false;
    }
    matches(sel) { return matchComplex(this, sel); }
    closest(sel) {
      for (let cur = this; cur; cur = cur.parentElement) if (cur.matches(sel)) return cur;
      return null;
    }
    *#walk() {
      for (const c of this.children) {
        yield c;
        yield* c.#walk();
      }
    }
    querySelector(sel) {
      for (const c of this.#walk()) if (c.matches(sel)) return c;
      return null;
    }
    querySelectorAll(sel) {
      const out = [];
      for (const c of this.#walk()) if (c.matches(sel)) out.push(c);
      return out;
    }
    addEventListener(type, fn, options) {
      const signal = typeof options === 'object' ? options?.signal : undefined;
      if (signal?.aborted) return;
      if (!this.handlers.has(type)) this.handlers.set(type, []);
      if (!this.handlers.get(type).includes(fn)) this.handlers.get(type).push(fn);
      signal?.addEventListener?.('abort', () => this.removeEventListener(type, fn), { once: true });
    }
    removeEventListener(type, fn) {
      const list = this.handlers.get(type);
      if (!list) return;
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    }
    dispatchEvent(event) {
      if (!event.target) event.target = this;
      for (const fn of [...(this.handlers.get(event.type) ?? [])]) fn(event);
      return !event.defaultPrevented;
    }
    emit(type, extra = {}) {
      let stopped = false;
      const event = {
        type,
        target: this,
        defaultPrevented: false,
        returnValue: true,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { stopped = true; },
        ...extra,
      };
      for (let cur = this; cur && !stopped; cur = cur.parentElement) {
        for (const fn of [...(cur.handlers.get(type) ?? [])]) fn(event);
      }
      return event;
    }
    getBoundingClientRect() { return { left: 0, top: 0, right: 300, bottom: 300, width: 300, height: 300 }; }
    getAnimations() { return []; }
    animate() { return { finished: Promise.resolve(), cancel() {} }; }
    focus() { doc.activeElement = this; }
    select() {}
    blur() { if (doc.activeElement === this) doc.activeElement = doc.body; }
    scrollIntoView() {}
    setSelectionRange() {}
    showModal() { this.open = true; }
    close() { this.open = false; }
  }

  class MockTextArea extends MockElement {
    constructor() { super('TEXTAREA'); this.value = ''; this.enterKeyHint = ''; this.required = false; }
  }
  class MockInput extends MockElement {
    constructor() { super('INPUT'); this.value = ''; this.checked = false; this.type = 'text'; }
  }
  class MockCanvas extends MockElement {
    constructor() { super('CANVAS'); this.width = 0; this.height = 0; }
    getContext() { return { drawImage() {} }; }
    toBlob(cb) { cb(new Blob(['img'], { type: 'image/webp' })); }
  }
  function createEl(tag) {
    const t = tag.toUpperCase();
    if (t === 'TEXTAREA') return new MockTextArea();
    if (t === 'INPUT') return new MockInput();
    if (t === 'CANVAS') return new MockCanvas();
    return new MockElement(t);
  }

  const doc = Object.assign(new MockElement('DOCUMENT'), {
    documentElement: new MockElement('HTML'),
    body: new MockElement('BODY'),
    createElement: tag => createEl(tag),
  });
  doc.activeElement = doc.body;
  const win = new MockElement('WINDOW');

  Object.assign(globalThis, {
    document: doc,
    window: win,
    innerWidth: 1024,
    innerHeight: 768,
    matchMedia: query => ({ matches: query.includes('prefers-reduced-motion') }),
    CSS: { escape: v => String(v), supports: () => true },
    HTMLTextAreaElement: MockTextArea,
    HTMLInputElement: MockInput,
    Element: MockElement,
    ResizeObserver: class { observe() {} disconnect() {} },
    getComputedStyle: () => ({ paddingBottom: '0px', wordBreak: 'normal', fontFamily: 'sans-serif', fontSize: '14px', lineHeight: '20px' }),
    requestAnimationFrame: fn => { fn(); return 1; },
    createImageBitmap: async () => ({ width: 200, height: 100, close() {} }),
  });

  const dialog = createEl('DIALOG');
  doc.body.append(dialog);

  return {
    doc, win, dialog,
    cleanup() {
      for (const k of globals) {
        if (previous[k] === undefined) delete globalThis[k];
        else globalThis[k] = previous[k];
      }
    },
  };
}

function beforeUnloadEvent() {
  return {
    type: 'beforeunload',
    defaultPrevented: false,
    returnValue: false,
    preventDefault() { this.defaultPrevented = true; },
  };
}

test('titled draft auto-saves on save() without duplicating task on subsequent save or close', async () => {
  const dom = createDomDouble();
  try {
    const { showTaskScreen } = await import('../src/task-screen.js');
    const ws = exampleWorkspace();
    const list = ws.categories[0].lists[0];
    const created = [];
    const updated = [];
    let closedWith = null;

    const screen = showTaskScreen({
      dialog: /** @type {any} */ (dom.dialog),
      list,
      task: { id: 'draft-1', title: '', details: '', done: false },
      lists: [list],
      create(dest, fields) {
        created.push({ destId: dest.id, fields });
        return true;
      },
      update(action) {
        updated.push(action);
        return true;
      },
      move: () => true,
      restoreBoard: () => null,
      onClose: res => { closedWith = res; },
      dismissOnBackdrop: () => {},
      library: { url: async () => null },
    });

    const title = dom.dialog.querySelector('[name="title"]');
    const details = dom.dialog.querySelector('[name="details"]');
    title.value = 'Buy milk';
    details.value = '2% organic';
    title.emit('input');

    assert.equal(screen.save(), true);
    assert.equal(created.length, 1, 'titled draft must be created once on background save()');
    assert.equal(created[0].fields.title, 'Buy milk');
    assert.equal(created[0].fields.details, '2% organic');

    // User returns to the still-open sheet, edits details, and hits Save (or leaves again).
    details.value = 'Whole milk';
    assert.equal(screen.close('save'), true);
    assert.equal(created.length, 1, 'must not call create() a second time after auto-save');
    assert.deepEqual(updated, [{ type: 'task.edit', taskId: 'draft-1', details: 'Whole milk' }]);
    assert.equal(closedWith?.action, 'save');
  } finally {
    dom.cleanup();
  }
});

test('untitled draft keeps beforeunload active for details, images, and reminders', async () => {
  const dom = createDomDouble();
  try {
    const { showTaskScreen } = await import('../src/task-screen.js');
    const ws = exampleWorkspace();
    const list = ws.categories[0].lists[0];
    let imgCounter = 0;
    const created = [];

    const screen = showTaskScreen({
      dialog: /** @type {any} */ (dom.dialog),
      list,
      task: { id: 'draft-2', title: '', details: '', done: false },
      lists: [list],
      create: (_, fields) => Boolean(created.push(fields)),
      update: () => true,
      move: () => true,
      restoreBoard: () => null,
      onClose: () => {},
      dismissOnBackdrop: () => {},
      library: {
        async add() {
          imgCounter++;
          return { id: `img-${imgCounter}`, width: 200, height: 100 };
        },
        url: async () => null,
      },
    });

    const isUnloadGuarded = () => {
      const ev = beforeUnloadEvent();
      dom.win.dispatchEvent(ev);
      return ev.defaultPrevented;
    };

    // 1. Empty draft should not warn on unload.
    assert.equal(isUnloadGuarded(), false);

    // 2. Untitled draft with details can now be saved by promoting its first line to the title, so it does not warn.
    const details = dom.dialog.querySelector('[name="details"]');
    details.value = 'Check passport expiry';
    details.emit('input');
    assert.equal(isUnloadGuarded(), false);
    details.value = '';
    details.emit('input');
    assert.equal(isUnloadGuarded(), false);

    // 3. Its subtasks are added once it is saved.
    assert.equal(dom.dialog.querySelector('.task-screen-subtasks textarea'), null);

    // 4. Untitled draft with a reminder should warn. Pick tomorrow so Done succeeds at any hour of the day.
    const reminderBtn = dom.dialog.querySelector('.task-screen-reminder-button');
    reminderBtn.emit('click');
    const picker = dom.doc.body.querySelector('.reminder-picker');
    assert.ok(picker);
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const pad = n => String(n).padStart(2, '0');
    const tomorrowStr = `${tomorrow.getFullYear()}-${pad(tomorrow.getMonth() + 1)}-${pad(tomorrow.getDate())}`;
    const tomorrowBtn = picker.querySelector(`[data-reminder="day"][data-date="${tomorrowStr}"]`);
    assert.ok(tomorrowBtn);
    tomorrowBtn.emit('click');
    picker.querySelector('[data-reminder="done"]').emit('click');
    assert.equal(isUnloadGuarded(), true, 'beforeunload must be active when an untitled draft has a reminder');

    // Removing the reminder clears the warning.
    dom.dialog.querySelector('[data-action="task.remove-reminder"]').emit('click');
    assert.equal(isUnloadGuarded(), false);

    // 5. An image makes the draft one that can be saved without a title, so it should not warn.
    const addBtn = dom.dialog.querySelector('.task-screen-footer .image-field-add');
    const origCreate = dom.doc.createElement.bind(dom.doc);
    let pickedInput = null;
    dom.doc.createElement = tag => {
      const el = origCreate(tag);
      if (tag.toLowerCase() === 'input') {
        pickedInput = el;
        el.click = () => {
          el.files = [new File([new Uint8Array([1, 2, 3])], 'snap.png', { type: 'image/png' })];
          el.emit('change');
        };
      }
      return el;
    };
    addBtn.emit('click');
    assert.ok(pickedInput);
    await delay(20);
    assert.equal(isUnloadGuarded(), false);
    screen.close('save');
    assert.deepEqual(created.map(fields => [fields.title, fields.images.length]), [['snap', 1]]);
  } finally {
    dom.cleanup();
  }
});

test('attachImageField serializes concurrent image additions so neither photo is overwritten', async () => {
  const dom = createDomDouble();
  try {
    const { attachImageField, imageFieldHTML, imageAddHTML } = await import('../src/image-views.js');
    const scope = dom.doc.createElement('div');
    scope.innerHTML = `${imageAddHTML}${imageFieldHTML}`;
    dom.doc.body.append(scope);
    const field = scope.querySelector('.image-field');
    const addButton = scope.querySelector('.image-field-add');
    const existing = { id: '00000000-0000-4000-8000-000000000000', key: 'k'.repeat(43), width: 100, height: 100 };
    let current = [existing];
    let counter = 0;
    let releaseFirst;
    const firstSlow = new Promise(resolve => { releaseFirst = resolve; });
    const library = {
      async add(file) {
        counter++;
        if (counter === 1) await firstSlow;
        return {
          id: `10000000-0000-4000-8000-${String(counter).padStart(12, '0')}`,
          key: 'k'.repeat(43),
          width: 100,
          height: 100,
          name: file.name,
        };
      },
      url: async () => null,
      shown: () => null,
      find: () => null,
    };
    const ac = new AbortController();
    attachImageField({
      field: /** @type {any} */ (field),
      scope: /** @type {any} */ (scope),
      addButton: /** @type {any} */ (addButton),
      library: /** @type {any} */ (library),
      images: current,
      change(next) { current = next; return true; },
      signal: ac.signal,
    });

    const f1 = new File([new Uint8Array([1])], 'first.png', { type: 'image/png' });
    const f2 = new File([new Uint8Array([2])], 'second.png', { type: 'image/png' });
    // Fire two concurrent paste events before the first image finishes preparing.
    scope.emit('paste', { target: scope, clipboardData: { files: [f1], items: [] } });
    await delay(5);
    assert.equal(addButton.disabled, true);
    scope.emit('paste', { target: scope, clipboardData: { files: [f2], items: [] } });
    await delay(5);
    releaseFirst();
    await delay(30);

    assert.equal(addButton.disabled, false);
    assert.deepEqual(
      current.map(img => img.id),
      [
        '00000000-0000-4000-8000-000000000000',
        '10000000-0000-4000-8000-000000000001',
        '10000000-0000-4000-8000-000000000002',
      ],
    );
    ac.abort();
  } finally {
    dom.cleanup();
  }
});

test('a saved task\'s page renames and reorders its existing subtasks, and turns it in place with the checkbox button', async () => {
  const dom = createDomDouble();
  try {
    const { showTaskScreen } = await import('../src/task-screen.js');
    const subtask = (id, title) => ({ id, title, details: '', done: false, parentId: 'trip' });
    const trip = { id: 'trip', title: 'Trip', details: '', done: false };
    const list = { id: 'home', name: 'Home', tasks: [trip, subtask('a', 'Tickets'), subtask('b', 'Hotel')] };
    const actions = [];
    let closedWith = null;
    let turned = 0;
    showTaskScreen({
      dialog: /** @type {any} */ (dom.dialog), list, task: trip, lists: [list],
      update: action => Boolean(actions.push(action)), move: () => true, restoreBoard: () => null, canTurn: () => true, turn: () => { turned += 1; },
      onClose({ action }) { closedWith = action; }, dismissOnBackdrop: () => {}, library: { url: async () => null },
    });
    const field = dom.dialog.querySelector('.task-screen-subtasks textarea');
    field.value = 'Train tickets';
    field.emit('change');
    assert.deepEqual(actions, [{ type: 'task.edit', taskId: 'a', title: 'Train tickets' }]);
    const tool = dom.dialog.querySelector('.checkbox-tool');
    assert.equal(tool.hidden, false);
    tool.emit('click');
    // The app puts the note's page in its place; the button itself leaves the page open.
    assert.equal(turned, 1);
    assert.equal(closedWith, null);
  } finally { dom.cleanup(); }
});

test('a new-item sheet adopts the chosen list\'s remembered kind until the checkbox is toggled manually', async () => {
  const dom = createDomDouble();
  try {
    const { showTaskScreen } = await import('../src/task-screen.js');
    const tasksList = { id: 'tasks', name: 'Tasks', tasks: [] };
    const notesList = { id: 'notes', name: 'Notes', tasks: [] };
    showTaskScreen({
      dialog: /** @type {any} */ (dom.dialog), list: tasksList, task: { id: 'draft', title: '', details: '' },
      lists: [tasksList, notesList], create: () => true, restoreBoard: () => null, onClose() {},
      dismissOnBackdrop: () => {}, note: false, defaultNoteForList: id => id === 'notes', library: { url: async () => null },
    });
    const title = dom.dialog.querySelector('[name="title"]');
    const details = dom.dialog.querySelector('[name="details"]');
    const tool = dom.dialog.querySelector('.checkbox-tool');
    const trigger = dom.dialog.querySelector('[data-action="task.pick-list"]');
    const choices = dom.dialog.querySelector('.task-list-choices');
    const chooseList = id => {
      trigger.emit('click');
      choices.emit('click', {
        target: { closest: selector => (selector === '[data-action="task.choose-list"]' ? { getAttribute: () => id } : null) },
      });
    };
    assert.equal(tool.attributes.get('aria-pressed'), 'true', 'starts as a task in the tasks list');
    assert.equal(title.placeholder, 'Task');
    assert.equal(details.placeholder, 'Add description');
    chooseList('notes');
    assert.equal(tool.attributes.get('aria-pressed'), 'false', 'switches to a note when picking the notes list');
    assert.equal(title.placeholder, 'Title');
    assert.equal(details.placeholder, 'Note');
    chooseList('tasks');
    assert.equal(tool.attributes.get('aria-pressed'), 'true', 'switches back to a task when picking the tasks list');
    assert.equal(title.placeholder, 'Task');
    assert.equal(details.placeholder, 'Add description');
    tool.emit('click');
    assert.equal(tool.attributes.get('aria-pressed'), 'false', 'manual toggle switches to a note');
    assert.equal(title.placeholder, 'Title');
    assert.equal(details.placeholder, 'Note');
    chooseList('notes');
    chooseList('tasks');
    assert.equal(tool.attributes.get('aria-pressed'), 'false', 'manual choice stays when switching lists afterward');
    assert.equal(title.placeholder, 'Title');
    assert.equal(details.placeholder, 'Note');
  } finally { dom.cleanup(); }
});

test('reminder time picker shows the chosen day, disables past hours today, and explains past-time errors', async () => {
  const dom = createDomDouble();
  try {
    // Pin 24-hour format so the test does not depend on the runner's timezone or locale.
    dom.win.localStorage = { getItem: k => (k === 'noticas.time-format.v1' ? '24h' : null), setItem() {} };
    const { showReminderPicker } = await import('../src/reminder-picker.js');
    const trigger = dom.doc.createElement('button');
    dom.doc.body.append(trigger);
    const picker = showReminderPicker({ trigger, title: 'Call bank', reminder: null, save: () => true });
    const dialog = picker.dialog;

    // Open time view with Today selected by default.
    dialog.querySelector('[data-reminder="time"]').emit('click');
    const heading = dialog.querySelector('[data-view="time"] .reminder-section-label');
    assert.equal(heading.textContent, 'Select time · Today');

    // Every past hour button on the dial is disabled and marked is-past.
    const now = new Date();
    const hourButtons = dialog.querySelectorAll('.reminder-dial [data-clock="hour"]');
    assert.ok(hourButtons.length >= 12);
    for (const btn of hourButtons) {
      const h = Number(btn.dataset.value);
      const expectedPast = h < now.getHours() || (h === now.getHours() && now.getMinutes() >= 55);
      assert.equal(Boolean(btn.disabled), expectedPast, `hour ${h} disabled state should be ${expectedPast}`);
      assert.equal(btn.classList.contains('is-past'), expectedPast, `hour ${h} is-past class`);
    }

    // Typing a past time today explains that it has already passed today.
    if (now.getHours() > 0 || now.getMinutes() > 0) {
      dialog.querySelector('[data-reminder="time-mode"]').emit('click');
      const hourInput = dialog.querySelector('[name="hour"]');
      const minInput = dialog.querySelector('[name="minute"]');
      hourInput.value = '00';
      minInput.value = '00';
      dialog.querySelector('[data-view="time"]').emit('submit', { preventDefault() {} });
      const err = dialog.querySelector('[data-view="time"] .reminder-error');
      assert.equal(err.hidden, false);
      assert.match(err.textContent, /passed today/i);
    }

    // Go back to calendar, pick Tomorrow, and open time view again: heading shows Tomorrow and all hours are enabled.
    dialog.querySelector('[data-reminder="time-cancel"]').emit('click');
    const tomorrow = new Date(now);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const pad = n => String(n).padStart(2, '0');
    const tomorrowStr = `${tomorrow.getFullYear()}-${pad(tomorrow.getMonth() + 1)}-${pad(tomorrow.getDate())}`;
    const tomorrowBtn = dialog.querySelector(`[data-reminder="day"][data-date="${tomorrowStr}"]`);
    if (tomorrowBtn) {
      tomorrowBtn.emit('click');
      dialog.querySelector('[data-reminder="time"]').emit('click');
      assert.equal(heading.textContent, 'Select time · Tomorrow');
      for (const btn of dialog.querySelectorAll('.reminder-dial [data-clock="hour"]')) {
        assert.equal(Boolean(btn.disabled), false);
        assert.equal(btn.classList.contains('is-past'), false);
      }
    }

    picker.close();
  } finally { dom.cleanup(); }
});

test('closing a new task or note sheet auto-saves valid drafts without a discard prompt and closes invalid drafts without saving', async () => {
  const dom = createDomDouble();
  try {
    const { showTaskScreen } = await import('../src/task-screen.js');
    const list = { id: 'home', name: 'Home', tasks: [] };

    const openDraft = ({ note = false, allowCreate = true } = {}) => {
      const created = [];
      let closedWith = null;
      const screen = showTaskScreen({
        dialog: /** @type {any} */ (dom.dialog),
        list,
        task: { id: 'draft-close', title: '', details: '', done: false },
        lists: [list],
        note,
        create(dest, fields) {
          if (!allowCreate) return false;
          created.push({ destId: dest.id, fields });
          return true;
        },
        update: () => true,
        move: () => true,
        restoreBoard: () => null,
        onClose: res => { closedWith = res; },
        dismissOnBackdrop: () => {},
        library: { url: async () => null },
      });
      return { screen, created, getClosed: () => closedWith };
    };

    // 1. Valid new task closed via backdrop click auto-saves without asking to discard.
    {
      const { created, getClosed } = openDraft({ note: false });
      const title = dom.dialog.querySelector('[name="title"]');
      const details = dom.dialog.querySelector('[name="details"]');
      title.value = 'Pick up parcel';
      details.value = 'Before 6pm';
      title.emit('input');
      dom.dialog.emit('click');
      assert.equal(dom.dialog.querySelector('.discard-confirmation'), null);
      assert.equal(dom.dialog.open, false);
      assert.equal(created.length, 1);
      assert.equal(created[0].fields.title, 'Pick up parcel');
      assert.equal(created[0].fields.details, 'Before 6pm');
      assert.equal(getClosed()?.action, 'save');
    }

    // 2. Valid new note (description only) closed via Escape auto-saves without asking to discard.
    {
      const { created, getClosed } = openDraft({ note: true });
      const details = dom.dialog.querySelector('[name="details"]');
      details.value = 'Remember gate code 4821';
      details.emit('input');
      dom.dialog.emit('cancel');
      assert.equal(dom.dialog.querySelector('.discard-confirmation'), null);
      assert.equal(dom.dialog.open, false);
      assert.equal(created.length, 1);
      assert.equal(created[0].fields.kind, 'note');
      assert.equal(created[0].fields.details, 'Remember gate code 4821');
      assert.equal(getClosed()?.action, 'save');
    }

    // 3. New task with only description promotes the first line to title and auto-saves without losing text.
    {
      const { screen, created, getClosed } = openDraft({ note: false });
      const details = dom.dialog.querySelector('[name="details"]');
      details.value = 'First line becomes title\nSecond line stays details';
      details.emit('input');
      screen.back();
      assert.equal(dom.dialog.querySelector('.discard-confirmation'), null);
      assert.equal(dom.dialog.open, false);
      assert.equal(created.length, 1);
      assert.equal(created[0].fields.title, 'First line becomes title');
      assert.equal(created[0].fields.details, 'Second line stays details');
      assert.equal(getClosed()?.action, 'save');
    }

    // 4. Empty new note closes without saving and without discard prompt.
    {
      const { screen, created, getClosed } = openDraft({ note: true });
      screen.back();
      assert.equal(dom.dialog.querySelector('.discard-confirmation'), null);
      assert.equal(dom.dialog.open, false);
      assert.equal(created.length, 0);
      assert.equal(getClosed()?.action, undefined);
    }

    // 5. If create() refuses (e.g. list full), the sheet stays open so nothing is silently lost.
    {
      const { screen, created } = openDraft({ note: false, allowCreate: false });
      const title = dom.dialog.querySelector('[name="title"]');
      title.value = 'Over limit';
      title.emit('input');
      assert.equal(screen.close(), false);
      assert.equal(dom.dialog.open, true);
      assert.equal(created.length, 0);
      screen.close('discard');
    }
  } finally { dom.cleanup(); }
});

test('a saved note opens in #task-screen, toggles checkbox in place via setKind, and deletes when emptied', async () => {
  const dom = createDomDouble();
  try {
    const { showTaskScreen } = await import('../src/task-screen.js');
    const note = { id: 'n1', kind: 'note', title: 'Ideas', details: '- First point', done: false };
    const list = { id: 'ideas', name: 'Ideas', tasks: [note] };
    const updates = [];
    let closedWith = null;
    let turned = 0;

    const screen = showTaskScreen({
      dialog: /** @type {any} */ (dom.dialog),
      list,
      task: note,
      lists: [list],
      note: true,
      canTurn: () => true,
      turn() { turned++; },
      update(action) { updates.push(action); return true; },
      move: () => true,
      restoreBoard: () => null,
      onClose: res => { closedWith = res; },
      dismissOnBackdrop: () => {},
      library: { url: async () => null },
    });

    const title = dom.dialog.querySelector('[name="title"]');
    const details = dom.dialog.querySelector('[name="details"]');
    const subtaskGroup = dom.dialog.querySelector('.task-screen-subtask-group');
    const checkboxTool = dom.dialog.querySelector('.checkbox-tool');

    assert.equal(dom.dialog.classList.contains('task-sheet-note'), true);
    assert.equal(subtaskGroup.hidden, true);
    assert.equal(checkboxTool.attributes.get('aria-pressed'), 'false');
    assert.equal(title.placeholder, 'Title');
    assert.equal(details.placeholder, 'Note');
    assert.equal(details.value, '• First point');

    // Toggle checkbox in place to task.
    checkboxTool.emit('click');
    assert.equal(turned, 1);
    screen.setKind('task', { ...note, kind: undefined, title: 'Ideas', details: '• First point' }, []);
    assert.equal(dom.dialog.classList.contains('task-sheet-note'), false);
    assert.equal(subtaskGroup.hidden, false);
    assert.equal(checkboxTool.attributes.get('aria-pressed'), 'true');
    assert.equal(title.placeholder, 'Task');
    assert.equal(details.placeholder, 'Add description');

    // Toggle back to note in place, clear all text, and close -> deletes the emptied note.
    screen.setKind('note', { ...note, title: 'Ideas', details: '• First point' }, []);
    assert.equal(dom.dialog.classList.contains('task-sheet-note'), true);
    assert.equal(subtaskGroup.hidden, true);
    assert.equal(title.placeholder, 'Title');
    assert.equal(details.placeholder, 'Note');
    title.value = '   ';
    details.value = '';
    screen.close();
    assert.equal(closedWith?.action, 'delete');
    assert.equal(updates.some(a => a.type === 'task.edit' && !a.title && !a.details), false);
  } finally { dom.cleanup(); }
});

test('list and category names containing $ replacement sequences do not corrupt task screen markup', async () => {
  const dom = createDomDouble();
  try {
    const { showTaskScreen } = await import('../src/task-screen.js');
    const task = { id: 't1', title: 'Check', details: '', done: false };
    const list = { id: 'l1', name: "List $' $` $$", tasks: [task] };
    showTaskScreen({
      dialog: /** @type {any} */ (dom.dialog),
      task,
      list,
      lists: [list],
      listGroups: [{ id: 'c1', name: "Cat $' $&", lists: [list] }],
      update: () => true,
      move: () => true,
      restoreBoard: () => null,
      onClose: () => {},
      dismissOnBackdrop: () => {},
      library: { url: async () => null },
    });
    const picker = dom.dialog.querySelector('button[data-action="task.pick-list"]');
    assert.ok(picker);
    assert.equal(picker.querySelectorAll('svg').length, 1);
    const texts = picker.querySelectorAll('span').map(span => span.textContent).join(' ');
    assert.equal(texts.includes('List $&#39; $` $$'), true);
    assert.equal(texts.includes('Cat $&#39; $&amp;'), true);
  } finally { dom.cleanup(); }
});

test('task screen renders active subtasks above Add subtask and completed subtasks below, moving rows on toggle', async () => {
  const dom = createDomDouble();
  try {
    const { showTaskScreen } = await import('../src/task-screen.js');
    const trip = { id: 'trip', title: 'Trip', details: '', done: false };
    const active1 = { id: 's1', title: 'Book flights', details: '', done: false, parentId: 'trip' };
    const done1 = { id: 's2', title: 'Check passport', details: '', done: true, parentId: 'trip' };
    const active2 = { id: 's3', title: 'Reserve hotel', details: '', done: false, parentId: 'trip' };
    const list = { id: 'home', name: 'Home', tasks: [trip, active1, done1, active2] };
    const actions = [];

    showTaskScreen({
      dialog: /** @type {any} */ (dom.dialog),
      list,
      task: trip,
      lists: [list],
      update: action => Boolean(actions.push(action)),
      move: () => true,
      restoreBoard: () => null,
      onClose: () => {},
      dismissOnBackdrop: () => {},
      reorderSubtask: () => true,
      library: { url: async () => null },
    });

    const group = dom.dialog.querySelector('.task-screen-subtask-group');
    const activeList = dom.dialog.querySelector('.task-screen-subtasks');
    const addBtn = dom.dialog.querySelector('[data-action="task.subtask.add"]');
    const draftRow = dom.dialog.querySelector('.task-screen-subtask-draft');
    const doneList = dom.dialog.querySelector('.task-screen-done-subtasks');

    // DOM order: active subtasks → draft → Add subtask → completed subtasks.
    const children = group.children;
    assert.ok(children.indexOf(activeList) < children.indexOf(draftRow), 'active subtasks appear before draft row');
    assert.ok(children.indexOf(draftRow) < children.indexOf(addBtn), 'draft row appears before Add subtask');
    assert.ok(children.indexOf(addBtn) < children.indexOf(doneList), 'Add subtask appears before completed subtasks');

    const rowIds = container => container.children.map(row => row.dataset.taskId);
    assert.deepEqual(rowIds(activeList), ['s1', 's3']);
    assert.deepEqual(rowIds(doneList), ['s2']);
    assert.equal(doneList.hidden, false);
    assert.equal(activeList.classList.contains('is-single'), false);

    // Active subtasks carry reorder handles and data-subtask-row; completed subtasks do not.
    for (const row of activeList.children) {
      assert.equal(row.dataset.subtaskRow, row.dataset.taskId);
      assert.equal(row.querySelector('[data-drag]').hidden, false);
    }
    const doneRow = doneList.children[0];
    assert.equal(doneRow.dataset.subtaskRow, undefined);
    assert.equal(doneRow.querySelector('[data-drag]').hidden, true);

    // Adding a new subtask appends it to the active subtasks list (directly above Add subtask).
    addBtn.emit('click');
    const draftInput = draftRow.querySelector('textarea');
    draftInput.value = 'Pack charger';
    draftInput.emit('input');
    draftInput.emit('blur');
    assert.equal(activeList.children.length, 3);
    assert.equal(activeList.children[2].querySelector('textarea').value, 'Pack charger');
    assert.deepEqual(rowIds(doneList), ['s2']);

    // Ticking an active subtask moves it below Add subtask into doneList and hides its drag handle.
    const s1Row = activeList.children[0];
    const s1Check = s1Row.querySelector('input');
    s1Check.checked = true;
    s1Check.emit('change');
    assert.equal(activeList.children.length, 2);
    assert.deepEqual(rowIds(doneList), ['s2', 's1']);
    assert.equal(s1Row.dataset.subtaskRow, undefined);
    assert.equal(s1Row.querySelector('[data-drag]').hidden, true);

    // Unticking a completed subtask moves it back above Add subtask into activeList and restores its drag handle.
    const s2Check = doneRow.querySelector('input');
    s2Check.checked = false;
    s2Check.emit('change');
    assert.equal(activeList.children.some(row => row.dataset.taskId === 's2'), true);
    assert.deepEqual(rowIds(doneList), ['s1']);
    assert.equal(doneRow.dataset.subtaskRow, 's2');
    assert.equal(doneRow.querySelector('[data-drag]').hidden, false);

    // Ticking the remaining completed subtask hides doneList when empty.
    s1Check.checked = false;
    s1Check.emit('change');
    assert.equal(doneList.children.length, 0);
    assert.equal(doneList.hidden, true);
  } finally { dom.cleanup(); }
});
