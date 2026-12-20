import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { newImage, transition } from '../src/core.js';
import { exampleWorkspace } from './fixtures.mjs';

function domDouble() {
  const globals = ['document', 'window', 'matchMedia', 'CSS', 'HTMLTextAreaElement', 'Element'];
  const previous = Object.fromEntries(globals.map(k => [k, globalThis[k]]));

  class MockElement {
    constructor(tag = 'DIV') {
      this.tagName = tag;
      this.handlers = new Map();
      this.attributes = new Map();
      this.dataset = {};
      this.style = {};
      this.children = [];
      this.hidden = false;
      this.classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
      this.disabled = false;
      this.open = false;
      this.parentElement = null;
      this._textContent = '';
    }
    get textContent() { return this._textContent; }
    set textContent(v) { this._textContent = String(v); }
    addEventListener(type, fn, options) {
      const signal = typeof options === 'object' ? options?.signal : undefined;
      if (signal?.aborted) return;
      if (!this.handlers.has(type)) this.handlers.set(type, []);
      this.handlers.get(type).push(fn);
      signal?.addEventListener?.('abort', () => this.removeEventListener(type, fn), { once: true });
    }
    removeEventListener(type, fn) {
      const list = this.handlers.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }
    emit(type, extra = {}) {
      const event = { target: this, preventDefault() {}, stopPropagation() {}, ...extra };
      for (const fn of [...(this.handlers.get(type) ?? [])]) fn(event);
    }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    removeAttribute(k) { this.attributes.delete(k); }
    toggleAttribute(k, force) {
      const on = force === undefined ? !this.attributes.has(k) : Boolean(force);
      if (on) this.attributes.set(k, ''); else this.attributes.delete(k);
    }
    contains(other) {
      for (let cur = other; cur; cur = cur.parentElement) if (cur === this) return true;
      return false;
    }
    matches() { return false; }
    closest() { return null; }
    focus() {}
    setSelectionRange() {}
    replaceChildren(...items) { this.children = items; }
    showModal() { this.open = true; }
    close() { this.open = false; }
  }
  class MockTextArea extends MockElement {
    constructor() { super('TEXTAREA'); this.value = ''; }
  }

  const doc = Object.assign(new MockElement('DOCUMENT'), { body: new MockElement('BODY'), documentElement: new MockElement('HTML') });
  const win = new MockElement('WINDOW');
  Object.assign(globalThis, {
    document: doc,
    window: win,
    matchMedia: query => ({ matches: query.includes('prefers-reduced-motion') }),
    CSS: { escape: v => String(v), supports: () => true },
    HTMLTextAreaElement: MockTextArea,
    Element: MockElement,
  });

  const dialog = new MockElement('DIALOG');
  const title = new MockTextArea();
  const details = new MockTextArea();
  const body = new MockElement('DIV');
  const surface = new MockElement('DIV');
  surface.closest = selector => selector === 'dialog' ? dialog : null;
  const closeBtn = new MockElement('BUTTON');
  const links = new MockElement('UL');
  const tiles = new MockElement('DIV');
  const addButton = new MockElement('BUTTON');
  const errorEl = new MockElement('P');
  const removeButtons = [];
  const checkboxTool = Object.assign(new MockElement('BUTTON'), { dataset: {} }), removeReminder = new MockElement('BUTTON');
  const reminderRow = new MockElement('DIV'), reminderButton = new MockElement('BUTTON'), reminderLabel = new MockElement('SPAN');
  const repeatIcon = Object.assign(new MockElement('SVG'), { style: {} });
  reminderRow.querySelector = selector => selector.includes('remove-reminder') ? removeReminder : reminderButton;
  reminderButton.querySelector = selector => selector === '.task-screen-reminder-label' ? reminderLabel : repeatIcon;

  Object.defineProperty(tiles, 'innerHTML', {
    get: () => '',
    set(markup) {
      removeButtons.length = 0;
      for (const [, id] of String(markup).matchAll(/data-remove-image="([^"]+)"/g)) {
        const btn = new MockElement('BUTTON');
        btn.parentElement = tiles;
        btn.dataset = { removeImage: id };
        btn.closest = selector => selector === '[data-remove-image]' ? btn : null;
        removeButtons.push(btn);
      }
    },
  });
  tiles.querySelector = () => null;
  tiles.querySelectorAll = () => [];

  const map = new Map([
    ['.note-screen-surface', surface],
    ['[name="title"]', title],
    ['[name="details"]', details],
    ['.note-screen-body', body],
    ['[data-note-close]', closeBtn],
    ['.item-links', links],
    ['.image-field-images', tiles],
    ['.image-field-add', addButton],
    ['.image-field-error', errorEl],
    ['.task-screen-reminder', reminderRow],
    ['.task-screen-reminder-button', reminderButton],
    ['.checkbox-tool', checkboxTool],
    ['[data-action="task.remove-reminder"]', removeReminder],
  ]);
  surface.querySelector = selector => map.get(selector) ?? null;
  dialog.querySelector = selector => map.get(selector) ?? null;
  Object.defineProperty(dialog, 'innerHTML', { get: () => '', set() {} });

  return {
    dialog, title, details, tiles, removeButtons, closeBtn, checkboxTool, removeReminder, reminderButton, reminderLabel,
    cleanup() {
      for (const k of globals) {
        if (previous[k] === undefined) delete globalThis[k];
        else globalThis[k] = previous[k];
      }
    },
  };
}

test('removing the last image from an image-only note preserves and flushes newly typed text', async () => {
  const dom = domDouble();
  try {
    const { showNoteScreen } = await import('../src/note-screen.js');
    const pic = newImage(800, 600);
    let state = transition(exampleWorkspace(), { type: 'task.add', listId: 'ideas', id: 'photo-note', kind: 'note', images: [pic] });
    const note = state.categories[0].lists.find(l => l.id === 'ideas').tasks.find(t => t.id === 'photo-note');

    let closedResult = null;
    const screen = showNoteScreen({
      dialog: /** @type {any} */ (dom.dialog),
      listName: 'Ideas',
      note,
      isNew: false,
      focusText: true,
      library: { url: async () => null },
      save(fields, { create }) {
        assert.equal(create, false);
        state = transition(state, { type: 'task.edit', listId: 'ideas', taskId: 'photo-note', ...fields });
        return true;
      },
      saveImages(images) {
        state = transition(state, { type: 'task.images', listId: 'ideas', taskId: 'photo-note', images });
        return true;
      },
      onClose(result) { closedResult = result; },
    });

    // User transcribes the receipt without closing the editor first, then clicks remove on the image.
    dom.details.value = 'Receipt total $42';
    assert.equal(dom.removeButtons.length, 1);
    dom.tiles.emit('click', { target: dom.removeButtons[0] });
    await delay(10);

    assert.equal(closedResult, null, 'note screen stays open instead of deleting the note');
    const updated = state.categories[0].lists.find(l => l.id === 'ideas').tasks.find(t => t.id === 'photo-note');
    assert.equal(updated.details, 'Receipt total $42');
    assert.equal(updated.images, undefined);

    assert.equal(screen.close(), true);
    assert.deepEqual(closedResult, { saved: true, edited: true, remove: false });
  } finally {
    dom.cleanup();
  }
});

test('removing the last image from a note that has no typed text still removes the note', async () => {
  const dom = domDouble();
  try {
    const { showNoteScreen } = await import('../src/note-screen.js');
    const pic = newImage(800, 600);
    const state = transition(exampleWorkspace(), { type: 'task.add', listId: 'ideas', id: 'photo-note', kind: 'note', images: [pic] });
    const note = state.categories[0].lists.find(l => l.id === 'ideas').tasks.find(t => t.id === 'photo-note');

    let closedResult = null;
    showNoteScreen({
      dialog: /** @type {any} */ (dom.dialog),
      listName: 'Ideas',
      note,
      isNew: false,
      focusText: true,
      library: { url: async () => null },
      save: () => true,
      saveImages: () => true,
      onClose(result) { closedResult = result; },
    });

    dom.details.value = '   ';
    dom.tiles.emit('click', { target: dom.removeButtons[0] });
    await delay(10);
    assert.deepEqual(closedResult, { saved: true, edited: false, remove: true });
  } finally {
    dom.cleanup();
  }
});

test('a note\'s page sets, changes and removes its reminder', async () => {
  const dom = domDouble();
  try {
    const { showNoteScreen } = await import('../src/note-screen.js');
    const saved = [];
    let picked, closed;
    const screen = showNoteScreen({
      dialog: /** @type {any} */ (dom.dialog), listName: 'Ideas', note: { title: 'Read', details: '' }, isNew: false, focusText: true,
      library: { url: async () => null }, save: () => true, saveImages: () => true,
      saveReminder(reminder) { saved.push(reminder); return true; },
      pickReminder(options) { picked = options; },
      onClose(result) { closed = result; },
    });
    assert.equal(dom.removeReminder.hidden, true);
    dom.reminderButton.emit('click');
    assert.equal(picked.reminder, null);
    assert.equal(picked.save({ date: '2999-01-01', repeat: { every: 1, unit: 'week' } }), true);
    assert.equal(dom.removeReminder.hidden, false);
    assert.match(dom.reminderLabel.textContent, /2999/);
    dom.reminderButton.emit('click');
    assert.equal(picked.reminder.date, '2999-01-01');
    dom.removeReminder.emit('click');
    assert.equal(dom.removeReminder.hidden, true);
    assert.equal(dom.reminderLabel.textContent, 'Add reminder');
    assert.deepEqual(saved.map(each => each?.date ?? null), ['2999-01-01', null]);
    screen.close();
    assert.equal(closed.edited, true, 'the board redraws the card');
  } finally { dom.cleanup(); }
});
