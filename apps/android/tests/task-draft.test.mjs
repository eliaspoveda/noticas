import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { STORAGE_KEY } from '../web/src/core.js';

// Exercise the real app's event handlers with a small DOM contract double.
// This checks persistence and focus behavior independently of browser layout.
let fixtureId = 0;
async function fixture() {
  const globals = ['document', 'window', 'matchMedia', 'requestAnimationFrame'];
  const previous = Object.fromEntries(globals.map(key => [key, globalThis[key]]));
  const eventTarget = () => ({
    handlers: new Map(),
    addEventListener(type, handler) {
      if (!this.handlers.has(type)) this.handlers.set(type, []);
      this.handlers.get(type).push(handler);
    },
    removeEventListener() {},
    emit(type, extra = {}) {
      const event = { preventDefault() {}, stopPropagation() {}, ...extra };
      for (const handler of this.handlers.get(type) || []) handler(event);
    },
  });
  const node = () => ({
    ...eventTarget(), dataset: {}, style: {}, attributes: new Map(),
    classList: { add() {}, remove() {}, toggle() {} }, scrollHeight: 30,
    setAttribute(key, value) { this.attributes.set(key, value); },
    removeAttribute(key) { this.attributes.delete(key); },
    querySelectorAll() { return []; },
    focus() { doc.activeElement = this; },
    select() { this.selected = true; },
    setSelectionRange() {}, scrollIntoView() {},
  });
  const doc = { ...eventTarget(), body: node() };
  doc.activeElement = doc.body;
  const lists = new Map(), addButtons = new Map();
  function control(action, id) {
    return Object.assign(node(), {
      dataset: { action, id },
      closest(selector) { return selector === '[data-action]' ? this : null; },
    });
  }
  function listFor(id) {
    if (!lists.has(id)) {
      lists.set(id, {
        cards: [],
        get firstElementChild() { return this.cards[0]; },
        insertAdjacentHTML(position, html) {
          assert.equal(position, 'afterbegin');
          const list = this, card = node();
          card.dataset = { task: html.match(/data-task="([^"]+)"/)[1], columnId: id };
          const fields = Object.fromEntries(['title', 'body'].map(field => {
            const container = node(), trigger = control('task.inline');
            trigger.dataset.field = field;
            trigger.closest = selector => selector === '[data-action]' ? trigger : selector === '[data-task]' ? card : selector === '.task-field' ? container : null;
            container.replaceChildren = input => { container.input = input; };
            container.after = error => { card.error = error; error.remove = () => { card.error = null; }; };
            Object.defineProperty(container, 'outerHTML', { set(html) { container.html = html; container.input = null; } });
            return [field, { container, trigger }];
          }));
          card.fields = fields;
          const check = node(), toggle = node();
          card.querySelector = selector => selector === '.inline-edit-error' ? card.error
            : selector === '.task-check' ? check
            : selector === '[data-action="task.toggle"]' ? toggle
            : fields[selector.includes('title') ? 'title' : 'body'].trigger;
          card.querySelectorAll = () => Object.values(fields).map(field => field.trigger);
          card.remove = () => { list.cards.splice(list.cards.indexOf(card), 1); };
          this.cards.unshift(card);
        },
      });
    }
    return lists.get(id);
  }
  const app = node(), board = node(), tabs = node(), dialog = node();
  Object.defineProperty(app, 'innerHTML', { set() { for (const list of lists.values()) list.cards.length = 0; } });
  const fixed = new Map([['#app', app], ['#board', board], ['.category-tabs', tabs], ['#editor', dialog],
    ...['toast', 'category-manager', 'inline-edit-help', 'task-move-help', 'column-move-help', 'announcer', 'storage-warning'].map(id => [`#${id}`, node()])]);
  doc.createElement = () => node();
  doc.querySelector = selector => {
    if (fixed.has(selector)) return fixed.get(selector);
    const columnId = selector.match(/\[data-column="([^"]+)"\]/)?.[1];
    if (columnId && selector.endsWith('.task-list')) return listFor(columnId);
    if (columnId && selector.includes('task.add')) {
      if (!addButtons.has(columnId)) addButtons.set(columnId, control('task.add', columnId));
      return addButtons.get(columnId);
    }
    return null;
  };
  const data = new Map(); let writes = 0;
  const storage = { getItem: key => data.get(key) ?? null, setItem(key, value) { data.set(key, value); writes++; } };
  const win = { ...eventTarget(), localStorage: storage };
  Object.assign(globalThis, { document: doc, window: win, matchMedia: () => ({ matches: true }), requestAnimationFrame: () => 0 });
  const appUrl = new URL('../web/src/app.js', import.meta.url);
  const source = (await readFile(appUrl, 'utf8')).replace(/from '(\.\/[^']+)'/g, (_, path) => `from '${new URL(path, appUrl).href}'`);
  await import(`data:text/javascript;base64,${Buffer.from(`${source}\n// fixture ${++fixtureId}`).toString('base64')}`);
  const saved = () => JSON.parse(data.get(STORAGE_KEY));
  const original = saved(), initialWrites = writes;
  const columnId = original.categories[0].columns[0].id;
  return {
    doc, win, original, columnId, saved, writes: () => writes - initialWrites,
    list: listFor(columnId),
    add() {
      doc.emit('click', { target: doc.querySelector(`[data-column="${columnId}"] [data-action="task.add"]`) });
      return listFor(columnId).firstElementChild.fields.title.container.input;
    },
    blur(input) { doc.activeElement = doc.body; input.emit('blur'); },
    key(input, key, extra = {}) { input.emit('keydown', { key, ...extra }); },
    selectCategory(id) { doc.emit('click', { target: control('category.select', id) }); },
    editTitle(card) { doc.emit('click', { target: card.fields.title.trigger }); return card.fields.title.container.input; },
    cleanup() { for (const key of globals) { if (previous[key] === undefined) delete globalThis[key]; else globalThis[key] = previous[key]; } },
  };
}

test('abandoned new tasks leave saved data and undo history untouched', async t => {
  for (const [name, value, action] of [
    ['unchanged title on blur', 'Untitled task', 'blur'],
    ['empty title on blur', '', 'blur'],
    ['whitespace title on blur', '  \n ', 'blur'],
    ['Escape after typing', 'An unfinished idea', 'Escape'],
    ['unchanged title on save', 'Untitled task', 'Enter'],
    ['empty title on save', '', 'Enter'],
    ['page exit without a title', 'Untitled task', 'pagehide'],
  ]) await t.test(name, async () => {
    const f = await fixture();
    try {
      const input = f.add();
      assert.equal(input.selected, true);
      assert.deepEqual(f.saved(), f.original);
      assert.equal(f.writes(), 0);
      input.value = value;
      if (action === 'blur') f.blur(input);
      else if (action === 'pagehide') f.win.emit('pagehide');
      else f.key(input, action, { ctrlKey: action === 'Enter' });
      assert.equal(f.list.cards.length, 0);
      assert.deepEqual(f.saved(), f.original);
      assert.equal(f.writes(), 0);
    } finally { f.cleanup(); }
  });
});

test('named drafts save once at the top on blur, keyboard save, or page exit', async t => {
  for (const action of ['blur', 'keyboard', 'pagehide']) await t.test(action, async () => {
    const f = await fixture();
    try {
      const input = f.add(); input.value = '  A real task  ';
      if (action === 'blur') f.blur(input);
      else if (action === 'pagehide') f.win.emit('pagehide');
      else f.key(input, 'Enter', { metaKey: true });
      f.blur(input);
      const state = f.saved(), tasks = state.categories[0].columns[0].tasks;
      assert.equal(tasks[0].title, 'A real task');
      assert.deepEqual(tasks.slice(1), f.original.categories[0].columns[0].tasks);
      assert.deepEqual(state.trash, f.original.trash);
      assert.equal(f.writes(), 1);
      assert.equal(f.list.cards.length, 1);
    } finally { f.cleanup(); }
  });
});

test('repeated add clicks replace an untouched draft and save a named one', async () => {
  const f = await fixture();
  try {
    f.add(); const input = f.add();
    assert.equal(f.list.cards.length, 1); assert.equal(f.writes(), 0);
    input.value = 'First task'; const next = f.add();
    assert.equal(f.saved().categories[0].columns[0].tasks[0].title, 'First task');
    assert.equal(f.list.cards.length, 2);
    f.blur(next);
    assert.equal(f.list.cards.length, 1); assert.equal(f.writes(), 1);
  } finally { f.cleanup(); }
});

test('switching categories finishes a draft in its original column before rerendering', async () => {
  const f = await fixture();
  try {
    const input = f.add(); input.value = 'Keep this idea';
    const categoryId = f.original.categories[1].id;
    f.selectCategory(categoryId);
    assert.equal(f.saved().selectedId, categoryId);
    assert.equal(f.saved().categories[0].columns[0].tasks[0].title, 'Keep this idea');
    assert.equal(f.list.cards.length, 0);
  } finally { f.cleanup(); }
});

test('clearing an existing task title keeps the saved task instead of discarding it', async () => {
  const f = await fixture();
  try {
    const input = f.add(); input.value = 'Keep this task'; f.blur(input);
    const saved = f.saved(), edit = f.editTitle(f.list.firstElementChild);
    edit.value = ''; f.blur(edit);
    assert.deepEqual(f.saved(), saved);
    assert.equal(f.list.cards.length, 1); assert.equal(f.writes(), 1);
  } finally { f.cleanup(); }
});
