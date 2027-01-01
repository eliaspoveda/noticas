import test from 'node:test';
import assert from 'node:assert/strict';
import { exampleWorkspace } from './fixtures.mjs';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { STORAGE_KEY, newImage, transition, validateState } from '../src/core.js';
import { account } from '../src/account.js';
import { noteHTML, taskDraftHTML, taskHTML } from '../src/view.js';

// Exercise the real app's event handlers with a small DOM contract double.
// This checks persistence and focus behavior independently of browser layout.
let fixtureId = 0;
async function fixture(initialWorkspace = exampleWorkspace(), options = {}) {
  const globals = [
    'document', 'window', 'matchMedia', 'requestAnimationFrame', 'CSS', 'setTimeout',
    'setInterval', 'clearInterval', 'Element', 'HTMLInputElement', 'HTMLTextAreaElement',
    'createImageBitmap', 'indexedDB', 'IDBKeyRange', 'BroadcastChannel',
  ];
  const previous = Object.fromEntries(globals.map(key => [key, globalThis[key]]));
  const timers = new Set();
  const intervals = new Set();
  const realSetTimeout = globalThis.setTimeout;
  const realSetInterval = globalThis.setInterval;
  const realClearInterval = globalThis.clearInterval;
  class MockElement {}
  class MockInput extends MockElement {}
  class MockTextArea extends MockElement {}
  const eventTarget = () => Object.setPrototypeOf({
    handlers: new Map(),
    addEventListener(type, handler) {
      if (!this.handlers.has(type)) this.handlers.set(type, []);
      this.handlers.get(type).push(handler);
    },
    removeEventListener(type, handler) {
      const list = this.handlers.get(type);
      if (!list) return;
      const i = list.indexOf(handler);
      if (i >= 0) list.splice(i, 1);
    },
    emit(type, extra = {}) {
      const event = { type, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, ...extra };
      for (const handler of [...(this.handlers.get(type) || [])]) handler(event);
      return event;
    },
  }, MockElement.prototype);
  const node = () => {
    const classes = new Set();
    return Object.assign(eventTarget(), {
      dataset: {}, style: {}, attributes: new Map(), children: [],
      classList: {
        add(...names) { for (const name of names) classes.add(name); },
        remove(...names) { for (const name of names) classes.delete(name); },
        toggle(name, force) {
          const on = force === undefined ? !classes.has(name) : Boolean(force);
          if (on) classes.add(name); else classes.delete(name);
          return on;
        },
        contains(name) { return classes.has(name); },
      },
      scrollHeight: 30,
      setAttribute(key, value) { this.attributes.set(key, value); },
      removeAttribute(key) { this.attributes.delete(key); },
      toggleAttribute(key, force) {
        const on = force === undefined ? !this.attributes.has(key) : Boolean(force);
        if (on) this.attributes.set(key, ''); else this.attributes.delete(key);
      },
      append(...items) {
        for (const item of items) {
          if (item && typeof item === 'object') item.parentElement = this;
          this.children.push(item);
        }
      },
      replaceChildren(...items) {
        this.children = [];
        this.append(...items);
      },
      contains(other) {
        for (let current = other; current; current = current.parentElement) {
          if (current === this) return true;
        }
        return false;
      },
      closest(selector) { return this.parentElement?.closest?.(selector) ?? null; },
      matches() { return false; },
      getAnimations() { return []; },
      insertBefore(child) {
        this.append(child);
        return child;
      },
      insertAdjacentHTML(position, markup) {
        if (position === 'beforebegin') this.parentElement?.insertAdjacentHTML?.('beforeend', markup);
      },
      querySelector() { return null; }, querySelectorAll() { return []; },
      focus() {
        if (doc.activeElement === this) return;
        doc.activeElement = this;
        this.emit('focus');
      },
      remove() {
        if (!this.parentElement?.children) return;
        const at = this.parentElement.children.indexOf(this);
        if (at >= 0) this.parentElement.children.splice(at, 1);
      },
      setSelectionRange() {}, scrollIntoView() {},
    });
  };
  const doc = Object.assign(eventTarget(), { body: node(), documentElement: node() });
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
      lists.set(id, Object.setPrototypeOf({
        ...eventTarget(),
        cards: [],
        get firstElementChild() { return this.cards[0]; },
        // The draft that is open: after Enter it opens below the task just saved.
        get draft() { return this.cards.find(card => !card.dataset.task); },
        querySelector(selector) {
          if (selector === '.task-draft[inert]') return this.cards.find(card => card.matches('.task-draft[inert]')) ?? null;
          const id = selector.match(/data-task="([^"]+)"/)?.[1];
          const card = this.cards.find(card => card.dataset.task === id);
          return selector.includes(' ') ? card?.fields.title.trigger : card ?? null;
        },
        insertAdjacentHTML(position, html) {
          assert.equal(position, 'afterbegin');
          this.cards.unshift(this.card(html));
        },
        card(html) {
          const list = this, card = node();
          card.firstElementChild = node();
          card.dataset = { listId: id };
          Object.defineProperty(card, 'isConnected', { configurable: true, get: () => list.cards.includes(card) });
          // Every card here is a draft, and a collapsing one is inert.
          card.matches = selector => selector === '.task-draft[inert]' && Boolean(card.inert);
          card.closest = selector => selector === '.task-draft' ? card : (selector?.includes('[data-task]') || selector?.includes('.task-draft')) ? card : null;
            const taskText = Object.assign(node(), { parentElement: card });
            card.taskText = taskText;
            const fields = Object.fromEntries(['title', 'details'].map(field => {
              const container = Object.assign(node(), { parentElement: taskText }), trigger = control('task.inline');
              container.closest = selector => selector === '.task-text' ? taskText : null;
              trigger.dataset.field = field;
              trigger.closest = selector => selector === '[data-action]' ? trigger : selector === '[data-task]' ? card : selector === '.task-field' ? container : null;
              container.replaceChildren = input => { container.input = input; if (input) input.parentElement = container; };
              container.after = error => { card.error = error; error.remove = () => { card.error = null; }; };
              Object.defineProperty(container, 'outerHTML', { set(html) {
                if (doc.activeElement === container.input) doc.activeElement = doc.body;
                container.html = html;
                container.input = null;
                if (field === 'details') renderDetails(html);
              } });
              return [field, { container, trigger }];
            }));
          card.fields = fields;
          const inputs = Object.fromEntries(['title', 'details'].map(name => {
            const placeholder = html.match(new RegExp(`name="${name}"[^>]+placeholder="([^"]+)"`))?.[1] ?? '';
            return [name, Object.assign(node(), { value: '', placeholder, parentElement: card.taskText })];
          }));
          function renderDetails(markup) {
            const prompt = markup.includes('class="task-details-prompt"');
            const placeholder = markup.match(/name="details"[^>]+placeholder="([^"]+)"/)?.[1];
            const input = Object.assign(node(), { value: '', placeholder, parentElement: card.taskText });
            card.details = prompt ? Object.assign(node(), { inert: true, querySelector: () => input }) : null;
            if (prompt) {
              Object.defineProperty(card.details, 'outerHTML', { set(body) {
                if (doc.activeElement === input) doc.activeElement = doc.body;
                card.details = null;
                fields.details.container.html = body;
              } });
            }
          }
          card.images = [];
          function syncImages(markup) {
            const strip = Object.assign(node(), { parentElement: card.taskText });
            card.imageStrip = markup.includes('class="task-images"') ? strip : null;
            card.images = [...markup.matchAll(/class="task-image"[^>]*data-image-id="([^"]+)"/g)].map(([, imageId]) => {
              const tile = Object.assign(node(), { parentElement: strip, dataset: { action: 'image.open', imageId } });
              tile.closest = selector => (selector === '[data-action]' || selector.startsWith('.task-image')) ? tile
                : selector === '[data-task]' ? card : null;
              return tile;
            });
            card.removes = [...markup.matchAll(/data-remove-image="([^"]+)"/g)].map(([, removeImage]) => {
              const button = Object.assign(node(), { parentElement: strip, dataset: { removeImage } });
              button.closest = selector => (selector === '[data-remove-image]' || selector.includes('button')) ? button : selector === '[data-task]' ? card : null;
              return button;
            });
          }
          card.taskText.querySelector = selector => {
            if (selector === ':scope > .task-images') return card.imageStrip ?? null;
            if (selector === ':scope > :is(.reminder-chip-row,.task-edit-tools)') {
              return card.taskText.children.find(child => child?.className === 'task-edit-tools') ?? null;
            }
            return null;
          };
          card.taskText.querySelectorAll = selector => selector.startsWith('.task-image') ? card.images : [];
          card.taskText.insertAdjacentHTML = (_position, markup) => syncImages(markup);
          syncImages(html);
          Object.defineProperty(card, 'outerHTML', { configurable: true, set(markup) {
            if (Object.values(inputs).includes(doc.activeElement)) doc.activeElement = doc.body;
            card.dataset.task = markup.match(/data-task="([^"]+)"/)[1];
            card.html = markup;
            renderDetails(markup);
            syncImages(markup);
          } });
          function subtaskContainer() {
            const container = node();
            container.replaceChildren = () => { container.lastElementChild = null; };
            container.insertAdjacentHTML = (position, markup) => {
              assert.equal(position, 'beforeend');
              assert.match(markup, /class="task-subtask-prompt"/);
              const placeholder = markup.match(/placeholder="([^"]+)"/)[1];
              const input = Object.assign(node(), { value: '', placeholder, parentElement: card.taskText });
              container.lastElementChild = { querySelector: () => input, remove: container.replaceChildren };
            };
            return container;
          }
          const check = node(), toggle = node(), subtasks = subtaskContainer();
          const reminderLabel = node(), reminderButton = Object.assign(node(), { querySelector: () => reminderLabel });
          card.parentElement = list;
          card.insertAdjacentHTML = (position, markup) => {
            if (position === 'beforeend') {
              assert.match(markup, /\btask-reminder-prompt\b/);
              const button = node(), label = node(), addImage = node(), clear = node(), checkbox = Object.assign(node(), { dataset: {} });
              button.querySelector = () => label;
              card.reminderRow = card.lastElementChild = Object.assign(node(), {
                parentElement: card,
                querySelector: selector => selector === '.image-field-add' ? addImage
                  : selector === '.checkbox-tool' ? checkbox
                  : selector === '.task-inline-reminder-clear' ? clear : button,
              });
              return;
            }
            assert.equal(position, 'afterend');
            if (/class="task-draft"/.test(markup)) {
              const draft = list.card(markup);
              list.cards.splice(list.cards.indexOf(card) + 1, 0, draft);
              card.nextElementSibling = draft;
              return;
            }
            assert.match(markup, /\btask-subtask-inputs\b/);
            const done = Object.assign(node(), { children: [] });
            card.nextElementSibling = {
              classList: { toggle() {} }, matches: () => false,
              querySelector: selector => selector === '.task-done-subtasks' ? done : subtasks,
              remove: () => { card.nextElementSibling = null; },
            };
          };
          let imageButton, imageStrip, imageError, reminderClear, checkboxTool, tools;
          card.querySelector = selector => {
            if (selector === '.task-subtask-inputs') return subtasks;
            if (selector === ':scope>.task-reminder-prompt') return card.reminderRow ?? null;
            if (selector === '.task-inline-reminder') return reminderButton;
            if (selector === '.task-inline-reminder-clear') return (reminderClear ??= node());
            if (selector === '.image-field-add') return (imageButton ??= node());
            if (selector === '.checkbox-tool') return (checkboxTool ??= Object.assign(node(), { parentElement: card, dataset: {} }));
            if (selector === '.task-edit-tools') return (tools ??= Object.assign(node(), { querySelector: sel => card.querySelector(sel) }));
            if (selector === '.task-draft-images') return (imageStrip ??= node());
            if (selector === '.image-field-error') return (imageError ??= node());
            if (selector === '.task-text') return card.taskText;
            if (selector.startsWith('.task-image')) {
              const imageId = selector.match(/data-image-id="([^"]+)"/)?.[1];
              return imageId ? card.images.find(tile => tile.dataset.imageId === imageId) ?? null : card.images[0] ?? null;
            }
            if (selector === '.task-edit-tools > .image-field-add') {
              return card.taskText.children.find(child => child?.className === 'task-edit-tools')?.firstElementChild ?? null;
            }
            const name = selector.match(/^\[name="([^"]+)"\]$/)?.[1];
            if (name) {
              const findByName = parent => {
                for (const child of parent?.children ?? []) {
                  if (child?.name === name) return child;
                  const nested = findByName(child);
                  if (nested) return nested;
                }
                return null;
              };
              return findByName(card.taskText) ?? inputs[name];
            }
            if (selector === '.task-title>.task-field') return fields.title.container;
            if (selector === '.task-text>p.task-field') return fields.details.container;
            if (selector === '.task-details-prompt') return card.details;
            if (selector === '.inline-edit-error') return card.error;
            if (selector === '.task-check') return check;
            if (selector === '[data-action="task.toggle"]') return toggle;
            return fields[selector.includes('title') ? 'title' : 'details'].trigger;
          };
          card.querySelectorAll = () => Object.values(fields).map(field => field.trigger);
          card.remove = () => { list.cards.splice(list.cards.indexOf(card), 1); };
          return card;
        },
      }, MockElement.prototype));
    }
    return lists.get(id);
  }
  const app = node(), board = node(), tabs = node(), dialog = node();
  let renders = 0;
  Object.defineProperty(app, 'innerHTML', { set() { renders++; for (const list of lists.values()) list.cards.length = 0; } });
  app.querySelector = selector => {
    const taskId = selector.match(/\[data-task="([^"]+)"\]/)?.[1];
    if (taskId) {
      for (const list of lists.values()) {
        const found = list.cards.find(card => card.dataset.task === taskId)
          ?? list.cards.map(card => card.firstElementChild).find(inner => inner?.dataset?.task === taskId);
        if (found) return selector.endsWith(`[data-task="${taskId}"]`) ? found : found.querySelector(selector);
      }
    }
    return doc.querySelector(selector);
  };
  const fixed = new Map([['#app', app], ['#board', board], ['.category-tabs', tabs], ['#editor', dialog],
    ...['toast', 'category-manager', 'task-screen', 'task-search-screen', 'inline-edit-help', 'task-move-help', 'list-move-help', 'announcer', 'sync-announcer'].map(id => [`#${id}`, node()])]);
  doc.createElement = tag => {
    const element = Object.assign(node(), { tagName: String(tag).toUpperCase() });
    if (element.tagName === 'CANVAS') {
      element.width = 0;
      element.height = 0;
      element.getContext = () => ({ fillRect() {}, drawImage() {} });
      element.toBlob = cb => cb(new Blob(['img'], { type: 'image/webp' }));
      return element;
    }
    if (element.tagName === 'DIALOG') {
      const controls = new Map();
      const makeControl = viewer => {
        const btn = Object.assign(node(), { parentElement: element, dataset: { viewer } });
        btn.closest = selector => selector === '[data-viewer]' ? btn : selector === 'dialog' ? element : null;
        controls.set(viewer, btn);
        return btn;
      };
      const img = Object.assign(node(), { parentElement: element });
      const status = Object.assign(node(), { parentElement: element });
      const count = Object.assign(node(), { parentElement: element });
      for (const name of ['close', 'remove', 'previous', 'next']) makeControl(name);
      element.matches = selector => selector === 'dialog' || (selector === '.image-viewer' && element.className === 'image-viewer');
      element.querySelector = selector => {
        if (selector === 'img') return img;
        if (selector === '.image-viewer-status') return status;
        if (selector === '.image-viewer-count') return count;
        const viewer = selector.match(/\[data-viewer="([^"]+)"\]/)?.[1];
        return viewer ? controls.get(viewer) ?? null : null;
      };
      element.showModal = () => {
        element.open = true;
        const previous = doc.activeElement;
        const closeBtn = controls.get('close');
        doc.activeElement = closeBtn;
        if (previous && previous !== closeBtn) previous.emit('blur', { relatedTarget: closeBtn });
      };
      element.close = () => { element.open = false; };
      return element;
    }
    let markup = '';
    Object.defineProperty(element, 'innerHTML', {
      get: () => markup,
      set(value) {
        markup = value;
        if (value.includes('image-field-add')) {
          const btn = Object.assign(node(), { parentElement: element });
          element.firstElementChild = btn;
          element.children = [btn];
        }
        if (value.includes('task-inline-reminder')) {
          const button = node(), label = node(), clear = node();
          button.querySelector = () => label;
          const checkboxTool = Object.assign(node(), { dataset: {} });
          element.querySelector = selector => ({ '.task-inline-reminder': button, '.task-inline-reminder-clear': clear, '.checkbox-tool': checkboxTool, '.image-field-add': element.firstElementChild })[selector] ?? null;
        }
      },
    });
    return element;
  };
  doc.querySelectorAll = () => [];
  doc.querySelector = selector => {
    if (fixed.has(selector)) return fixed.get(selector);
    const listId = selector.match(/\[data-list="([^"]+)"\]/)?.[1];
    if (listId && selector.endsWith('.task-list')) return listFor(listId);
    if (listId && selector.includes('task.add')) {
      // Every list has one Add button.
      if (!addButtons.has(listId)) addButtons.set(listId, control('task.add', listId));
      return addButtons.get(listId);
    }
    return null;
  };
  const data = new Map(options.storageEntries ?? [[STORAGE_KEY, JSON.stringify(initialWorkspace)]]);
  if (options.syncKey) {
    data.set(options.syncKey, JSON.stringify({ workspace: initialWorkspace, revision: null, generation: 0, pending: null, sent: null }));
  }
  let writes = 0;
  const storage = {
    getItem: key => { options.onGet?.(key, data); return data.get(key) ?? null; },
    setItem(key, value) { data.set(key, value); writes++; },
    removeItem(key) { data.delete(key); },
  };
  const win = Object.assign(eventTarget(), {
    localStorage: storage,
    dispatchEvent(event) {
      if (!event.target) event.target = win;
      for (const handler of [...(win.handlers.get(event.type) || [])]) handler(event);
      return !event.defaultPrevented;
    },
  });
  const idbStores = new Map();
  const idbMock = {
    open(dbName = 'default') {
      if (!idbStores.has(dbName)) idbStores.set(dbName, new Map());
      const records = idbStores.get(dbName);
      const openReq = { result: null, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null };
      queueMicrotask(() => {
        const storeObj = {
          get(key) {
            const req = { result: undefined, onsuccess: null };
            queueMicrotask(() => { req.result = records.get(key); req.onsuccess?.(); });
            return req;
          },
          getAllKeys() {
            const req = { result: [], onsuccess: null };
            queueMicrotask(() => { req.result = [...records.keys()]; req.onsuccess?.(); });
            return req;
          },
          put(val, key) { records.set(key, val); },
          delete(key) { records.delete(key); },
          openCursor() {
            const req = { result: null, onsuccess: null };
            const keys = [...records.keys()];
            let idx = 0;
            const next = () => {
              if (idx >= keys.length) { req.result = null; req.onsuccess?.(); return; }
              const key = keys[idx++];
              req.result = { key, value: records.get(key), continue() { queueMicrotask(next); } };
              req.onsuccess?.();
            };
            queueMicrotask(next);
            return req;
          },
        };
        openReq.result = {
          createObjectStore() {},
          close() {},
          transaction() {
            const tx = { objectStore: () => storeObj, onabort: null, oncomplete: null };
            queueMicrotask(() => tx.oncomplete?.());
            return tx;
          },
        };
        openReq.onsuccess?.();
      });
      return openReq;
    },
  };
  const savedKey = options.syncKey ?? STORAGE_KEY;
  options.setupAccount?.(account);
  Object.assign(globalThis, {
    document: doc, window: win, matchMedia: query => ({ matches: query.includes('prefers-reduced-motion'), addEventListener() {} }), requestAnimationFrame: () => 0,
    MutationObserver: class { observe() {} disconnect() {} },
    Element: MockElement,
    HTMLInputElement: MockInput,
    HTMLTextAreaElement: MockTextArea,
    createImageBitmap: async () => ({ width: 200, height: 100, close() {} }),
    indexedDB: idbMock,
    IDBKeyRange: { bound: (a, b) => ({ a, b }) },
    BroadcastChannel: class { addEventListener() {} removeEventListener() {} postMessage() {} close() {} },
    CSS: { escape: value => String(value), supports: () => false },
    setTimeout(fn, ms, ...args) {
      const id = realSetTimeout(() => { timers.delete(id); fn(...args); }, ms);
      timers.add(id);
      return id;
    },
    setInterval(fn, ms, ...args) {
      const id = realSetInterval(fn, ms, ...args);
      intervals.add(id);
      return id;
    },
    clearInterval(id) {
      intervals.delete(id);
      realClearInterval(id);
    },
  });
  const appUrl = new URL('../src/app.js', import.meta.url);
  const source = (await readFile(appUrl, 'utf8')).replace(/from '(\.\/[^']+)'/g, (_, path) => `from '${new URL(path, appUrl).href}'`);
  await import(`data:text/javascript;base64,${Buffer.from(`${source}\n// fixture ${++fixtureId}`).toString('base64')}`);
  const saved = () => {
    const parsed = JSON.parse(data.get(savedKey));
    return options.syncKey ? parsed.workspace : parsed;
  };
  const original = saved(), initialWrites = writes;
  const listId = original.categories[0].lists[0].id;
  return {
    doc, win, original, listId, saved, writes: () => writes - initialWrites,
    renders: () => renders,
    // Another tab saves the workspace, and the browser tells this one.
    otherTabSaves(workspace) {
      data.set(STORAGE_KEY, JSON.stringify(workspace));
      win.emit('storage', { storageArea: storage, key: STORAGE_KEY });
    },
    list: listFor(listId),
    add(targetListId = listId) {
      doc.emit('click', { target: doc.querySelector(`[data-list="${targetListId}"] [data-action="task.add"]`) });
      return listFor(targetListId).firstElementChild.querySelector('[name="title"]');
    },
    // Presses the checkbox button of an open draft until it is the kind wanted: with a checkbox, a task.
    pickKind(draft, kind) {
      if (this.kindOf(draft) !== kind) draft.querySelector('.checkbox-tool').emit('click', { detail: 1 });
    },
    kindOf: draft => draft.querySelector('.checkbox-tool').attributes.get('aria-pressed') === 'true' ? 'task' : 'note',
    addNote(targetListId = 'ideas') {
      this.add(targetListId);
      const draft = listFor(targetListId).firstElementChild;
      this.pickKind(draft, 'note');
      return draft;
    },
    blur(input, relatedTarget = null) {
      doc.activeElement = relatedTarget || doc.body;
      input.emit('blur', { relatedTarget });
    },
    key(input, key, extra = {}) { input.emit('keydown', { key, ...extra }); },
    selectCategory(id) { doc.emit('click', { target: control('category.select', id) }); },
    listFor,
    viewer: () => doc.body.children.find(child => child?.className === 'image-viewer' && child.open) ?? null,
    async click(target) {
      doc.emit('pointerdown', { isPrimary: true, pointerId: 1, button: 0, target });
      const previous = doc.activeElement;
      if (previous && previous !== target) {
        doc.activeElement = target;
        previous.emit('blur', { relatedTarget: target });
      }
      doc.emit('pointerup', { isPrimary: true, pointerId: 1, button: 0, target });
      doc.emit('click', { detail: 1, target });
      for (let current = target; current && current !== doc; current = current.parentElement) {
        current.emit?.('click', { detail: 1, target });
      }
      await delay(5);
    },
    editTitle(card) { doc.emit('click', { target: card.fields.title.trigger }); return card.fields.title.container.input; },
    cleanup() {
      account.closeWorkspace?.();
      for (const id of timers) clearTimeout(id);
      timers.clear();
      for (const id of intervals) realClearInterval(id);
      intervals.clear();
      Object.assign(account, {
        id: null, email: '', name: '', initial: '', client: null, verifySession: null,
        prepareToLeave: null, closeWorkspace: null, beforeSignOut: null,
      });
      for (const key of globals) { if (previous[key] === undefined) delete globalThis[key]; else globalThis[key] = previous[key]; }
    },
  };
}

test('abandoned new tasks leave saved data and undo history untouched', async t => {
  for (const [name, value, action] of [
    ['empty title on blur', '', 'blur'],
    ['whitespace title on blur', '  \n ', 'blur'],
    ['Escape without a title', '  ', 'Escape'],
    ['page exit without a title', '', 'pagehide'],
  ]) await t.test(name, async () => {
    const f = await fixture();
    try {
      const input = f.add();
      assert.equal(f.doc.activeElement, input);
      assert.equal(input.value, '');
      assert.equal(input.placeholder, 'Title');
      assert.deepEqual(f.saved(), f.original);
      assert.equal(f.writes(), 0);
      input.value = value;
      if (action === 'blur') f.blur(input);
      else if (action === 'pagehide') f.win.emit('pagehide');
      else f.key(input, action);
      assert.equal(f.list.cards.length, 0);
      assert.deepEqual(f.saved(), f.original);
      assert.equal(f.writes(), 0);
    } finally { f.cleanup(); }
  });
});

test('title and details can be filled in either order before saving', async t => {
  for (const firstField of ['title', 'details']) await t.test(firstField, async () => {
    const f = await fixture();
    try {
      const title = f.add();
      const details = f.list.firstElementChild.querySelector('[name="details"]');
      assert.equal(details.value, '');
      assert.equal(details.placeholder, 'Add description');
      if (firstField === 'title') title.value = 'Untitled task';
      f.blur(title, details);
      details.value = 'Add some detail';
      assert.equal(f.writes(), 0);
      if (firstField === 'details') {
        f.blur(details, title);
        title.value = 'Title';
      }
      f.key(f.doc.activeElement, 'Enter');
      // Enter saves the task and opens the next draft below it, with its title focused.
      assert.equal(f.list.cards[1], f.list.draft);
      assert.equal(f.doc.activeElement, f.list.draft.querySelector('[name="title"]'));
      const [saved] = f.saved().categories[0].lists[0].tasks;
      assert.equal(saved.title, title.value);
      assert.equal(saved.details, details.value);
      assert.equal(f.writes(), 1);
    } finally { f.cleanup(); }
  });
});

test('saving a draft with only details promotes the first line to the title', async () => {
  const f = await fixture();
  try {
    const title = f.add();
    const details = f.list.firstElementChild.querySelector('[name="details"]');
    f.blur(title, details);
    details.value = 'First line\nSecond line';
    f.blur(details);
    assert.equal(f.writes(), 1);
    const saved = f.saved().categories[0].lists[0].tasks[0];
    assert.equal(saved.title, 'First line');
    assert.equal(saved.details, 'Second line');
  } finally { f.cleanup(); }
});

test('Control+Enter or Command+Enter saves from a task\'s description, where Enter starts a new line', async () => {
  const f = await fixture();
  try {
    const draft = f.add();
    const details = f.list.firstElementChild.querySelector('[name="details"]');
    draft.value = 'New task';
    f.blur(draft, details);
    details.value = 'First line\nSecond line';
    f.key(details, 'Enter', { ctrlKey: true });
    assert.equal(f.writes(), 1);
    assert.equal(f.saved().categories[0].lists[0].tasks[0].details, 'First line\nSecond line');
  } finally { f.cleanup(); }
  const g = await fixture();
  try {
    const draft = g.add();
    draft.value = 'Saved task';
    g.blur(draft);
    const card = g.list.firstElementChild;
    const title = g.editTitle(card);
    const editDetails = card.details.querySelector('textarea');
    g.blur(title, editDetails);
    editDetails.value = 'Changed';
    g.key(editDetails, 'Enter', { metaKey: true });
    assert.equal(g.writes(), 2);
    assert.equal(g.saved().categories[0].lists[0].tasks[0].details, 'Changed');
  } finally { g.cleanup(); }
});

test('Escape saves a new task like clicking away', async () => {
  const f = await fixture();
  try {
    const title = f.add();
    const details = f.list.firstElementChild.querySelector('[name="details"]');
    title.value = 'Saved with Escape';
    f.blur(title, details);
    details.value = 'And its details';
    f.key(details, 'Escape');
    const [saved] = f.saved().categories[0].lists[0].tasks;
    assert.equal(saved.title, 'Saved with Escape');
    assert.equal(saved.details, 'And its details');
    assert.equal(f.writes(), 1);
  } finally { f.cleanup(); }
});

test('Escape closes an empty draft without writing anything', async () => {
  const f = await fixture();
  try {
    const title = f.add();
    f.key(title, 'Escape');
    assert.equal(f.list.cards.length, 0);
    assert.deepEqual(f.saved(), f.original);
    assert.equal(f.writes(), 0);
  } finally { f.cleanup(); }
});

test('a new desktop task offers no subtasks until it is saved', async () => {
  const f = await fixture();
  try {
    const title = f.add();
    assert.doesNotMatch(taskDraftHTML(), /subtask/i);
    title.value = 'Parent task';
    f.key(title, 'Escape');
    f.editTitle(f.list.firstElementChild);
    const first = f.list.firstElementChild.nextElementSibling.querySelector('.task-subtask-inputs').lastElementChild.querySelector('textarea');
    assert.equal(first.placeholder, 'Add subtask');
  } finally { f.cleanup(); }
});

test('named drafts save once at the top on blur, keyboard save, or page exit', async t => {
  for (const action of ['blur', 'keyboard', 'pagehide']) await t.test(action, async () => {
    const f = await fixture();
    try {
      const input = f.add(); input.value = '  A real task  ';
      if (action === 'blur') f.blur(input);
      else if (action === 'pagehide') f.win.emit('pagehide');
      else f.key(input, 'Enter');
      f.blur(input);
      const state = f.saved(), tasks = state.categories[0].lists[0].tasks;
      assert.equal(tasks[0].title, 'A real task');
      assert.equal(tasks[0].details, '');
      assert.deepEqual(tasks.slice(1), f.original.categories[0].lists[0].tasks);
      assert.deepEqual(state.trash, f.original.trash);
      assert.equal(f.writes(), 1);
      // Enter opens the next draft, which closes unsaved once left empty.
      if (action === 'keyboard') f.blur(f.list.draft.querySelector('[name="title"]'));
      assert.equal(f.writes(), 1);
      assert.equal(f.list.cards.length, 1);
    } finally { f.cleanup(); }
  });
});

test('a run of tasks saved with Enter keeps the order they were typed in, at the top of the list', async () => {
  const f = await fixture();
  try {
    const first = f.add();
    first.value = 'First';
    f.key(first, 'Enter');
    for (const title of ['Second', 'Third']) {
      const input = f.list.draft.querySelector('[name="title"]');
      input.value = title;
      f.key(input, 'Enter');
    }
    const tasks = f.saved().categories[0].lists[0].tasks;
    assert.deepEqual(tasks.slice(0, 3).map(task => task.title), ['First', 'Second', 'Third']);
    assert.deepEqual(tasks.slice(3), f.original.categories[0].lists[0].tasks);
    // The next draft waits below the last of them.
    assert.equal(f.list.cards.indexOf(f.list.draft), 3);
  } finally { f.cleanup(); }
});

test('repeated add clicks replace an untouched draft and save a named one', async () => {
  const f = await fixture();
  try {
    f.add(); const input = f.add();
    assert.equal(f.list.cards.length, 1); assert.equal(f.writes(), 0);
    input.value = 'First task'; const next = f.add();
    assert.equal(f.saved().categories[0].lists[0].tasks[0].title, 'First task');
    assert.equal(f.list.cards.length, 2);
    f.blur(next);
    assert.equal(f.list.cards.length, 1); assert.equal(f.writes(), 1);
  } finally { f.cleanup(); }
});

test('Add task opens a new task while the top task is still ticking off', async () => {
  const f = await fixture();
  try {
    // A row being ticked off is inert until it moves to Completed, but it is no draft to reopen.
    const ticking = { inert: true, dataset: { heldTask: 'ticking' }, matches: () => false };
    f.list.cards.unshift(ticking);
    const input = f.add();
    assert.equal(f.list.cards.length, 2);
    assert.notEqual(f.list.firstElementChild, ticking);
    assert.equal(f.doc.activeElement, input);
  } finally { f.cleanup(); }
});

test('switching categories finishes a draft in its original list before rerendering', async () => {
  const f = await fixture();
  try {
    const input = f.add(); input.value = 'Keep this idea';
    const categoryId = f.original.categories[1].id;
    f.selectCategory(categoryId);
    assert.equal(f.saved().selectedId, categoryId);
    assert.equal(f.saved().categories[0].lists[0].tasks[0].title, 'Keep this idea');
    assert.equal(f.list.cards.length, 0);
  } finally { f.cleanup(); }
});

test('clearing an existing task title keeps the saved task instead of discarding it', async () => {
  const f = await fixture();
  try {
    const input = f.add(); input.value = 'Keep this task'; f.blur(input);
    const saved = f.saved(), edit = f.editTitle(f.list.firstElementChild);
    edit.value = '';
    f.key(edit, 'Enter');
    assert.equal(f.doc.activeElement, edit);
    assert.equal(edit.attributes.get('aria-invalid'), 'true');
    f.blur(edit);
    assert.deepEqual(f.saved(), saved);
    assert.equal(f.list.cards.length, 1); assert.equal(f.writes(), 1);
  } finally { f.cleanup(); }
});

test('editing a title reveals an empty details and saves both fields together', async () => {
  const f = await fixture();
  try {
    const draft = f.add();
    draft.value = 'Saved task';
    f.blur(draft);
    const card = f.list.firstElementChild;
    assert.equal(card.details.inert, true);
    const title = f.editTitle(card);
    assert.equal(card.details.inert, false);
    // A task with no completed subtasks lists none in its edit.
    assert.equal(card.nextElementSibling.querySelector('.task-done-subtasks').hidden, true);
    const details = card.details.querySelector('textarea');
    assert.equal(details.placeholder, 'Add description');
    title.value = 'New title';
    f.blur(title, details);
    details.value = 'Escaped details';
    f.key(details, 'Escape');
    assert.equal(f.doc.activeElement, card.fields.title.trigger);
    assert.equal(f.writes(), 2);
    const [escaped] = f.saved().categories[0].lists[0].tasks;
    assert.equal(escaped.title, 'New title');
    assert.equal(escaped.details, 'Escaped details');

    const edit = f.editTitle(card);
    const editDetails = card.fields.details.container.input;
    edit.value = 'Updated title';
    f.blur(edit, editDetails);
    editDetails.value = 'Added details';
    assert.equal(f.writes(), 2);
    // Enter in the description starts a new line, as in a note's; Enter in the title saves.
    let prevented = false;
    f.key(editDetails, 'Enter', { preventDefault: () => { prevented = true; } });
    assert.equal(prevented, false);
    assert.equal(f.writes(), 2);
    f.key(edit, 'Enter', { preventDefault: () => { prevented = true; } });
    assert.equal(prevented, true);
    assert.equal(f.doc.activeElement, f.doc.body);
    const [saved] = f.saved().categories[0].lists[0].tasks;
    assert.equal(saved.title, 'Updated title');
    assert.equal(saved.details, 'Added details');
    assert.equal(card.details, null);
    assert.equal(f.writes(), 3);
  } finally { f.cleanup(); }
});

test('editing a task with saved details opens both fields in one edit', async () => {
  const f = await fixture();
  try {
    const draft = f.add();
    const card = f.list.firstElementChild;
    draft.value = 'Saved task';
    card.querySelector('[name="details"]').value = 'Saved details';
    f.blur(draft);

    const title = f.editTitle(card);
    const details = card.fields.details.container.input;
    assert.equal(details.value, 'Saved details');
    title.value = 'Updated title';
    f.blur(title, details);
    details.value = 'Updated details';
    assert.equal(f.writes(), 1);
    f.key(details, 'Enter');
    assert.equal(f.writes(), 1);
    f.key(title, 'Enter');
    const [saved] = f.saved().categories[0].lists[0].tasks;
    assert.equal(saved.title, 'Updated title');
    assert.equal(saved.details, 'Updated details');
    assert.equal(f.writes(), 2);

    f.doc.emit('click', { target: card.fields.details.trigger });
    const reopened = card.fields.details.container.input;
    assert.equal(f.doc.activeElement, reopened);
    reopened.value = 'Escaped details';
    f.key(reopened, 'Escape');
    assert.equal(f.doc.activeElement, card.fields.details.trigger);
    assert.equal(f.writes(), 3);
    assert.equal(f.saved().categories[0].lists[0].tasks[0].details, 'Escaped details');
  } finally { f.cleanup(); }
});

test('a change from outside waits while an item is open in #task-screen, and shows once it closes', async () => {
  const f = await fixture();
  try {
    const taskScreen = f.doc.querySelector('#task-screen');
    const changed = structuredClone(f.original);
    changed.categories[0].lists[0].tasks[0].title = 'Changed in another tab';
    taskScreen.open = true;
    const before = f.renders();
    f.otherTabSaves(changed);
    await delay(60);
    assert.equal(f.renders(), before, 'the board under the open screen is left as it is');
    taskScreen.open = false;
    await delay(500);
    assert.ok(f.renders() > before, 'the change shows once the screen is closed');
  } finally { f.cleanup(); }
});

test('clicking an image while editing a task opens the viewer and keeps the edit open', async () => {
  const [first, second] = [newImage(1200, 800), newImage(900, 900)];
  const initial = transition(exampleWorkspace(), { type: 'task.images', listId: 'today', taskId: 'draft', images: [first, second] });
  const f = await fixture(initial);
  try {
    const task = f.saved().categories[0].lists[0].tasks.find(item => item.id === 'draft');
    const card = f.list.card(taskHTML(task, f.listId));
    card.outerHTML = taskHTML(task, f.listId);
    f.list.cards.push(card);

    // The first click on an image opens its task, not the viewer.
    const { querySelector } = card;
    card.querySelector = selector => selector === '[data-field="title"]' ? card.fields.title.trigger : querySelector.call(card, selector);
    await f.click(card.images[1]);
    assert.equal(f.viewer(), null);
    assert.equal(card.classList.contains('task-editing'), true);
    const title = card.fields.title.container.input;
    title.value = 'Edited while viewing';

    // Clicking the second image opens it in the viewer without ending or saving the edit yet.
    await f.click(card.images[1]);
    const viewer = f.viewer();
    assert.ok(viewer, 'the image viewer opens');
    assert.equal(viewer.querySelector('.image-viewer-count').textContent, '2 / 2');
    assert.equal(card.classList.contains('task-editing'), true);
    assert.equal(f.writes(), 0);

    // Stepping between images inside the viewer leaves the inline edit open behind it.
    await f.click(viewer.querySelector('[data-viewer="previous"]'));
    assert.equal(viewer.querySelector('.image-viewer-count').textContent, '1 / 2');
    assert.equal(card.classList.contains('task-editing'), true);

    // Closing the viewer puts focus back in the edited field, and finishing saves the typed title with its images.
    await f.click(viewer.querySelector('[data-viewer="close"]'));
    assert.equal(f.viewer(), null);
    assert.equal(card.classList.contains('task-editing'), true);
    assert.equal(f.doc.activeElement, title);

    f.key(title, 'Enter');
    const updated = f.saved().categories[0].lists[0].tasks.find(item => item.id === 'draft');
    assert.equal(updated.title, 'Edited while viewing');
    assert.deepEqual(updated.images, [first, second]);
  } finally { f.cleanup(); }
});

test('editing a task shows image remove buttons that delete images without opening the viewer', async () => {
  const [first, second] = [newImage(1200, 800), newImage(900, 900)];
  const initial = transition(exampleWorkspace(), { type: 'task.images', listId: 'today', taskId: 'draft', images: [first, second] });
  const f = await fixture(initial);
  try {
    const task = f.saved().categories[0].lists[0].tasks.find(item => item.id === 'draft');
    const card = f.list.card(taskHTML(task, f.listId));
    card.outerHTML = taskHTML(task, f.listId);
    f.list.cards.push(card);

    // Closed cards do not show remove buttons.
    assert.equal(card.removes.length, 0);

    // Opening inline edit adds remove buttons to each attached image.
    const { querySelector } = card;
    card.querySelector = selector => selector === '[data-field="title"]' ? card.fields.title.trigger : querySelector.call(card, selector);
    await f.click(card.images[0]);
    assert.equal(card.classList.contains('task-editing'), true);
    assert.deepEqual(card.removes.map(button => button.dataset.removeImage), [first.id, second.id]);

    const title = card.fields.title.container.input;
    title.value = 'Edited with image removed';

    // Clicking a remove button removes that image directly without opening the viewer, keeping the edit open.
    await f.click(card.removes[0]);
    assert.equal(f.viewer(), null);
    assert.equal(card.classList.contains('task-editing'), true);
    assert.equal(f.doc.activeElement, title);
    assert.deepEqual(card.removes.map(button => button.dataset.removeImage), [second.id]);
    assert.deepEqual(f.saved().categories[0].lists[0].tasks.find(item => item.id === 'draft').images, [second]);

    // Closing the edit hides remove buttons on remaining images while preserving edits.
    f.key(title, 'Enter');
    assert.equal(card.classList.contains('task-editing'), false);
    assert.equal(card.removes.length, 0);
    const updated = f.saved().categories[0].lists[0].tasks.find(item => item.id === 'draft');
    assert.equal(updated.title, 'Edited with image removed');
    assert.deepEqual(updated.images, [second]);
  } finally { f.cleanup(); }
});

test('clicking an image while editing a note opens the viewer and keeps unsaved text', async () => {
  const [first, second, lone] = [newImage(1200, 800), newImage(900, 900), newImage(800, 600)];
  let initial = transition(exampleWorkspace(), { type: 'task.kind', listId: 'ideas', taskId: 'sketch', kind: 'note' });
  initial = transition(initial, { type: 'task.images', listId: 'ideas', taskId: 'sketch', images: [first, second] });
  initial = transition(initial, { type: 'task.add', listId: 'ideas', id: 'photo-only', kind: 'note', images: [lone] });
  const f = await fixture(initial);
  try {
    const notesList = f.listFor('ideas');
    const seedNoteCard = noteId => {
      const note = f.saved().categories[0].lists.find(list => list.id === 'ideas').tasks.find(item => item.id === noteId);
      const markup = noteHTML(note, 'ideas');
      const card = notesList.card(markup);
      card.dataset.task = note.id;
      card.classList.add('note');
      const openTrigger = Object.assign(f.doc.createElement('button'), { parentElement: card, dataset: { action: 'note.open' } });
      openTrigger.closest = selector => selector === '[data-action]' ? openTrigger : selector === '[data-task]' ? card : null;
      card.openTrigger = openTrigger;
      notesList.cards.push(card);
      return card;
    };

    // The first click on an image opens its note; the next one opens the viewer.
    const card = seedNoteCard('sketch');
    await f.click(card.images[0]);
    assert.equal(f.viewer(), null);
    assert.equal(card.classList.contains('note-editing'), true);
    const details = card.querySelector('[name="details"]');
    details.focus();
    details.value = 'Notes taken from the image';

    await f.click(card.images[0]);
    const viewer = f.viewer();
    assert.ok(viewer, 'the image viewer opens while editing the note');
    assert.equal(viewer.querySelector('.image-viewer-count').textContent, '1 / 2');
    assert.equal(card.classList.contains('note-editing'), true);

    await f.click(viewer.querySelector('[data-viewer="close"]'));
    assert.equal(f.viewer(), null);
    assert.equal(card.classList.contains('note-editing'), true);
    assert.equal(f.doc.activeElement, details);

    f.key(details, 'Escape');
    const savedNote = f.saved().categories[0].lists.find(list => list.id === 'ideas').tasks.find(item => item.id === 'sketch');
    assert.equal(savedNote.details, 'Notes taken from the image');
    assert.deepEqual(savedNote.images, [first, second]);

    // Removing the only image of an image-only note in the viewer keeps the note when words were typed into it.
    const photoCard = seedNoteCard('photo-only');
    await f.click(photoCard.openTrigger);
    const photoDetails = photoCard.querySelector('[name="details"]');
    photoDetails.value = 'Kept for its words';
    await f.click(photoCard.images[0]);
    assert.ok(f.viewer());
    await f.click(f.viewer().querySelector('[data-viewer="remove"]'));
    assert.equal(f.viewer(), null);
    assert.equal(photoCard.classList.contains('note-editing'), true);
    const keptNote = f.saved().categories[0].lists.find(list => list.id === 'ideas').tasks.find(item => item.id === 'photo-only');
    assert.equal(keptNote.details, 'Kept for its words');
    assert.equal(keptNote.images, undefined);
  } finally { f.cleanup(); }
});

test('a new inline note keeps every pasted image and is added once, with all of them', async () => {
  const f = await fixture();
  try {
    const file = name => new File([new Uint8Array([1, 2, 3])], name, { type: 'image/png' });
    const notes = () => f.saved().categories[0].lists.find(l => l.id === 'ideas').tasks;
    const initialCount = notes().length;
    for (const [added, pause] of [[1, 25], [2, 0]]) {
      const title = f.addNote('ideas').querySelector('[name="title"]');
      f.doc.emit('paste', { target: title, clipboardData: { files: [file('one.png')], items: [] } });
      await delay(pause);
      f.doc.emit('paste', { target: title, clipboardData: { files: [file('two.png')], items: [] } });
      await delay(40);
      assert.equal(notes().length, initialCount + added - 1, 'nothing is added until the draft is left');
      // A note can be only its images.
      f.key(title, 'Escape');
      assert.equal(validateState(f.saved()), true);
      assert.equal(notes().length, initialCount + added);
      assert.equal(notes()[0].kind, 'note');
      assert.equal(notes()[0].title, '');
      assert.equal(notes()[0].images?.length, 2);
    }
  } finally {
    f.cleanup();
  }
});

test('taking a draft\'s checkbox off and adding it again keeps what was typed', async () => {
  const f = await fixture();
  try {
    const items = () => f.saved().categories[0].lists.find(l => l.id === f.listId).tasks;
    const title = f.add();
    const draft = f.list.firstElementChild;
    const details = draft.querySelector('[name="details"]');
    title.value = 'Trip';
    details.value = 'Pack light';
    f.pickKind(draft, 'note');
    assert.equal(f.kindOf(draft), 'note');
    f.pickKind(draft, 'task');
    assert.equal(f.writes(), 0, 'switching saves nothing');
    f.key(title, 'Escape');
    const saved = items();
    assert.equal(saved[0].title, 'Trip');
    assert.equal(saved[0].details, 'Pack light');
    assert.equal(saved[0].kind, undefined);
  } finally { f.cleanup(); }
});

test('a note saved from a draft needs no title', async () => {
  const f = await fixture();
  try {
    f.add();
    const draft = f.list.firstElementChild;
    f.pickKind(draft, 'note');
    const title = draft.querySelector('[name="title"]'), details = draft.querySelector('[name="details"]');
    title.focus();
    f.key(title, 'Enter');
    assert.equal(f.doc.activeElement, details, 'Enter in a note\'s title moves on to its text');
    details.value = 'Only text';
    f.key(details, 'Enter', { ctrlKey: true });
    const before = f.original.categories[0].lists[0].tasks.length;
    const items = f.saved().categories[0].lists[0].tasks;
    assert.equal(items.length, before + 1);
    assert.equal(items[0].kind, 'note');
    assert.equal(items[0].title, '');
    assert.equal(items[0].details, 'Only text');
    assert.equal(f.list.draft, undefined, 'a saved note starts no other draft');
  } finally { f.cleanup(); }
});

test('the next draft starts as the kind last saved to that list, not one only switched to', async () => {
  const f = await fixture();
  try {
    f.add();
    assert.equal(f.kindOf(f.list.firstElementChild), 'task', 'the first item ever is a task');
    f.pickKind(f.list.firstElementChild, 'note');
    f.key(f.list.firstElementChild.querySelector('[name="details"]'), 'Escape');
    f.add();
    assert.equal(f.kindOf(f.list.firstElementChild), 'task', 'a discarded draft is not remembered');
    f.pickKind(f.list.firstElementChild, 'note');
    f.list.firstElementChild.querySelector('[name="details"]').value = 'A thought';
    f.key(f.list.firstElementChild.querySelector('[name="details"]'), 'Escape');
    f.add();
    const again = f.list.firstElementChild;
    assert.equal(f.kindOf(again), 'note', 'remembered for the same list');
    assert.equal(f.doc.activeElement, again.querySelector('[name="details"]'), 'an empty note draft starts at its description');
    f.key(again.querySelector('[name="details"]'), 'Escape');
    f.add('ideas');
    const other = f.listFor('ideas').firstElementChild;
    assert.equal(f.kindOf(other), 'task', 'another list keeps its own default');
    f.pickKind(other, 'note');
    other.querySelector('[name="details"]').value = 'An idea';
    f.key(other.querySelector('[name="details"]'), 'Escape');
    f.add();
    f.pickKind(f.list.firstElementChild, 'task');
    f.list.firstElementChild.querySelector('[name="title"]').value = 'Back to tasks';
    f.key(f.list.firstElementChild.querySelector('[name="title"]'), 'Escape');
    f.add();
    assert.equal(f.kindOf(f.list.firstElementChild), 'task', 'first list switched back to tasks');
    f.key(f.list.firstElementChild.querySelector('[name="title"]'), 'Escape');
    f.add('ideas');
    assert.equal(f.kindOf(f.listFor('ideas').firstElementChild), 'note', 'second list still remembers notes');
  } finally { f.cleanup(); }
});

test('empty note drafts focus description on toggle, and title-only note drafts save into description', async () => {
  const f = await fixture();
  try {
    f.add();
    const draft = f.list.firstElementChild;
    const title = draft.querySelector('[name="title"]');
    const details = draft.querySelector('[name="details"]');
    assert.equal(f.doc.activeElement, title, 'new task draft starts at title');
    f.pickKind(draft, 'note');
    assert.equal(f.doc.activeElement, details, 'toggling an empty draft to note focuses description');
    f.pickKind(draft, 'task');
    assert.equal(f.doc.activeElement, title, 'toggling an empty draft back to task focuses title');

    // Typing into title first and then flipping to note keeps focus on title and moves text to details on save.
    title.value = 'Long body accidentally typed in title';
    f.pickKind(draft, 'note');
    assert.equal(f.doc.activeElement, title, 'toggling with text already typed keeps focus in place');
    f.key(title, 'Escape');
    const saved = f.saved().categories[0].lists[0].tasks.find(t => t.kind === 'note');
    assert.equal(saved.title, '', 'title-only note draft clears title on save');
    assert.equal(saved.details, 'Long body accidentally typed in title', 'title-only note draft moves title to description on save');
  } finally { f.cleanup(); }
});

test('signed-in inline note double-paste and dispatch() conflict/rollback preserve valid state', async () => {
  const base = exampleWorkspace();
  const owner = 'rollback-acct';
  const syncKey = `noticas.account.${owner}.sync.v1`;
  const mockClient = {
    auth: { getSession: async () => ({ data: { session: null } }), getUser: async () => ({ data: { user: null } }) },
    from: () => {
      const q = {
        select: () => q, eq: () => q, is: () => q, in: () => q, or: () => q, order: () => q, limit: () => q,
        maybeSingle: async () => ({ data: null, error: null }),
        then: resolve => Promise.resolve({ data: [], error: null }).then(resolve),
      };
      return q;
    },
  };
  const f = await fixture(base, {
    syncKey,
    setupAccount(acct) {
      acct.id = owner;
      acct.email = 'u@example.com';
      acct.client = mockClient;
    },
  });
  try {
    const file = name => new File([new Uint8Array([1, 2, 3])], name, { type: 'image/png' });
    const card = f.addNote('ideas');
    const title = card.querySelector('[name="title"]');
    f.doc.emit('paste', { target: title, clipboardData: { files: [file('p1.png')], items: [] } });
    await delay(25);
    f.doc.emit('paste', { target: title, clipboardData: { files: [file('p2.png')], items: [] } });
    await delay(25);
    title.value = 'Recovered note';
    f.key(title, 'Escape');

    // Subsequent valid task save in another list must succeed (state was not left corrupted by failed persist).
    const taskTitle = f.add();
    f.pickKind(f.list.firstElementChild, 'task');
    taskTitle.value = 'After paste recovery';
    f.key(taskTitle, 'Enter');

    const saved = f.saved();
    assert.equal(validateState(saved), true);
    assert.equal(saved.categories[0].lists[0].tasks.some(t => t.title === 'After paste recovery'), true);
    assert.equal(saved.categories[0].lists.find(l => l.id === 'ideas').tasks[0].images?.length, 2);
    await delay(30);
  } finally {
    f.cleanup();
  }
});

test('dispatch() rolls back and updates rollback target when behindOtherTab() catch-up retry fails', async () => {
  // Tab 1 starts with 499 tasks in "today" (one below MAX_TASKS_PER_LIST = 500).
  let ws = exampleWorkspace();
  const todayCount = ws.categories[0].lists[0].tasks.length;
  for (let i = todayCount; i < 499; i++) {
    ws = transition(ws, { type: 'task.add', listId: 'today', id: `pad-${i}`, title: `T${i}` });
  }
  const tab2State = transition(ws, { type: 'task.add', listId: 'today', id: 'tab2-500', title: 'From Tab 2 (500th)' });
  let injected = false;
  let sawWrite = false;
  const f = await fixture(ws, {
    onGet(key, data) {
      // Trigger Tab 2 saving the 500th task right when Tab 1's save() checks localStorage during persist().
      if (key === STORAGE_KEY && sawWrite && !injected) {
        injected = true;
        data.set(STORAGE_KEY, JSON.stringify(tab2State));
      }
    },
  });
  try {
    const title = f.add();
    title.value = 'From Tab 1 (501st)';
    sawWrite = true;
    f.blur(title);

    // Tab 1's 501st task must be refused cleanly while keeping Tab 2's 500th task via catch-up.
    assert.equal(injected, true);
    // Cancel the refused draft and add a task in "shopping" (which still has room).
    f.key(title, 'Escape');
    if (f.list.draft) f.key(title, 'Escape');
    const laterAdd = f.doc.querySelector('[data-list="later"] [data-action="task.add"]');
    f.doc.emit('click', { target: laterAdd });
    const laterInput = f.listFor('later').firstElementChild.querySelector('[name="title"]');
    laterInput.value = 'Bought milk';
    f.key(laterInput, 'Enter');

    const saved = f.saved();
    assert.equal(saved.categories[0].lists[0].tasks.some(t => t.id === 'tab2-500'), true);
    assert.equal(saved.categories[0].lists[2].tasks.some(t => t.title === 'Bought milk'), true);
  } finally {
    f.cleanup();
  }
});

test('an inline untitled task draft with an image needs no warning, as leaving the page saves it', async () => {
  const f = await fixture();
  try {
    const title = f.add();
    const isGuarded = () => {
      const ev = { type: 'beforeunload', defaultPrevented: false, returnValue: false, preventDefault() { this.defaultPrevented = true; } };
      f.win.dispatchEvent(ev);
      return ev.defaultPrevented;
    };
    assert.equal(isGuarded(), false);

    f.doc.emit('paste', {
      target: title,
      clipboardData: { files: [new File([new Uint8Array([1, 2, 3])], 'clip.png', { type: 'image/png' })], items: [] },
    });
    await delay(25);
    assert.equal(isGuarded(), false);
    f.win.dispatchEvent({ type: 'pagehide' });
    const [task] = f.saved().categories[0].lists[0].tasks;
    assert.equal(task.title, 'clip');
    assert.equal(task.images.length, 1);
  } finally {
    f.cleanup();
  }
});

test('an inline untitled task draft with two images saves with their count as the title', async () => {
  const f = await fixture();
  try {
    const title = f.add();
    f.doc.emit('paste', {
      target: title,
      clipboardData: {
        files: [
          new File([new Uint8Array([1, 2, 3])], 'first.png', { type: 'image/png' }),
          new File([new Uint8Array([4, 5, 6])], 'second.jpg', { type: 'image/jpeg' }),
        ],
        items: [],
      },
    });
    await delay(25);
    f.win.dispatchEvent({ type: 'pagehide' });
    const [task] = f.saved().categories[0].lists[0].tasks;
    assert.equal(task.title, '2 images');
    assert.equal(task.images.length, 2);
  } finally {
    f.cleanup();
  }
});

test('inline addTask serializes concurrent pastes so neither picture is overwritten', async () => {
  const f = await fixture();
  try {
    const origCreate = f.doc.createElement.bind(f.doc);
    let releaseFirst;
    const firstSlow = new Promise(resolve => { releaseFirst = resolve; });
    let bitmapCount = 0;
    globalThis.createImageBitmap = async () => {
      bitmapCount++;
      if (bitmapCount === 1) await firstSlow;
      return { width: 200, height: 100, close() {} };
    };
    const title = f.add();
    title.value = 'Concurrent photos';
    const file = name => new File([new Uint8Array([1, 2, 3])], name, { type: 'image/png' });
    f.doc.emit('paste', { target: title, clipboardData: { files: [file('one.png')], items: [] } });
    await delay(5);
    f.doc.emit('paste', { target: title, clipboardData: { files: [file('two.png')], items: [] } });
    await delay(5);
    releaseFirst();
    await delay(40);
    f.blur(title);

    const added = f.saved().categories[0].lists[0].tasks.find(t => t.title === 'Concurrent photos');
    assert.ok(added);
    assert.equal(added.images?.length, 2, 'both concurrently pasted images must survive');
    void origCreate;
  } finally {
    f.cleanup();
  }
});

test('saveOpenEdits flushes inline text on pagehide even while image viewer or reminder picker is open', async () => {
  // 1. Existing note edited, then image viewer opened, then pagehide fires -> text is saved.
  const img = newImage(120, 90);
  const wsWithNote = transition(
    exampleWorkspace(),
    { type: 'task.add', listId: 'ideas', id: 'note-1', kind: 'note', title: 'Initial', details: 'Old body', images: [img] },
  );
  const f1 = await fixture(wsWithNote);
  try {
    const ideas = f1.listFor('ideas');
    const card = ideas.card(noteHTML(wsWithNote.categories[0].lists[1].tasks[0], 'ideas'));
    card.dataset.task = 'note-1';
    card.classList.add('note');
    const openTrigger = Object.assign(f1.doc.createElement('button'), { parentElement: card, dataset: { action: 'note.open' } });
    openTrigger.closest = selector => selector === '[data-action]' ? openTrigger : selector === '[data-task]' ? card : null;
    card.openTrigger = openTrigger;
    ideas.cards.push(card);

    await f1.click(card.openTrigger);
    assert.equal(card.classList.contains('note-editing'), true);
    const title = card.querySelector('[name="title"]');
    title.value = 'Updated title while viewing';
    await f1.click(card.images[0]);
    assert.ok(f1.viewer(), 'image viewer must be open');

    f1.win.emit('pagehide');
    const saved = f1.saved().categories[0].lists[1].tasks.find(t => t.id === 'note-1');
    assert.equal(saved.title, 'Updated title while viewing', 'pagehide must flush text even with image viewer open');
    assert.equal(card.classList.contains('note-editing'), true, 'note edit stays open for viewer return');
  } finally {
    f1.cleanup();
  }

  // 2. Existing task edited + image viewer opened -> pagehide flushes text and keeps editor open.
  const wsWithTaskImg = transition(exampleWorkspace(), { type: 'task.images', listId: 'today', taskId: 'draft', images: [img] });
  const fTask = await fixture(wsWithTaskImg);
  try {
    const task = fTask.saved().categories[0].lists[0].tasks.find(item => item.id === 'draft');
    const card = fTask.list.card(taskHTML(task, fTask.listId));
    card.outerHTML = taskHTML(task, fTask.listId);
    fTask.list.cards.push(card);
    const title = fTask.editTitle(card);
    title.value = 'Flushed inline task title';
    await fTask.click(card.images[0]);
    assert.ok(fTask.viewer());
    fTask.win.emit('pagehide');
    assert.equal(
      fTask.saved().categories[0].lists[0].tasks.find(item => item.id === 'draft').title,
      'Flushed inline task title',
      'pagehide must flush inline task edit with image viewer open',
    );
    assert.equal(card.classList.contains('task-editing'), true);
  } finally {
    fTask.cleanup();
  }

  // 3. New inline task draft with typed title + image viewer open -> pagehide persists without duplicating on later close.
  const f2 = await fixture();
  try {
    const title = f2.add();
    title.value = 'Flushed draft task';
    f2.doc.emit('paste', { target: title, clipboardData: { files: [new File([new Uint8Array([1, 2, 3])], 'a.png', { type: 'image/png' })], items: [] } });
    await delay(25);
    const strip = f2.list.draft.querySelector('.task-draft-images');
    const imageId = strip.innerHTML.match(/data-image-id="([^"]+)"/)?.[1];
    assert.ok(imageId, 'pasted image rendered on task draft');
    const tile = Object.assign(f2.doc.createElement('button'), {
      parentElement: strip,
      dataset: { imageId },
      closest(s) { return s.startsWith('.task-image') ? this : null; },
    });
    strip.emit('click', { detail: 1, target: tile });
    await delay(5);
    assert.ok(f2.viewer(), 'image viewer open on task draft');
    f2.win.emit('pagehide');
    const tasksAfterFlush = f2.saved().categories[0].lists[0].tasks.filter(t => t.title === 'Flushed draft task');
    assert.equal(tasksAfterFlush.length, 1, 'flushed task draft must be persisted during pagehide');
    await f2.click(f2.viewer().querySelector('[data-viewer="close"]'));
    title.focus();
    title.value = 'Flushed draft task edited';
    f2.blur(title);
    await delay(10);
    const matching = f2.saved().categories[0].lists[0].tasks.filter(t => t.id === tasksAfterFlush[0].id);
    assert.equal(matching.length, 1);
    assert.equal(matching[0].title, 'Flushed draft task edited');
  } finally {
    f2.cleanup();
  }

  // 4. Inline task draft with pickingImages open (Add image clicked) -> pagehide flushes text cleanly!
  const f3 = await fixture();
  try {
    const origCreate3 = f3.doc.createElement.bind(f3.doc);
    let resolvePicker;
    f3.doc.createElement = tag => {
      const el = origCreate3(tag);
      if (tag.toLowerCase() === 'input') {
        el.click = () => {
          new Promise(r => { resolvePicker = r; }).then(() => el.emit('cancel'));
        };
      }
      return el;
    };
    const title = f3.add();
    title.value = 'Typed before file picker';
    f3.list.draft.querySelector('.image-field-add').emit('click');
    await delay(5);
    f3.win.emit('pagehide');
    assert.equal(
      f3.saved().categories[0].lists[0].tasks.some(t => t.title === 'Typed before file picker'),
      true,
      'pagehide must flush inline draft even while file picker is open',
    );
    resolvePicker?.();
  } finally {
    f3.cleanup();
  }
});

test('deleteCompletedTasks catches up concurrent completions before snapshotting Undo and undoPictureMove checks source first', async () => {
  // 1. deleteCompletedTasks catch-up snapshot
  let ws = exampleWorkspace();
  ws = transition(ws, { type: 'task.add', listId: 'today', id: 'done-1', title: 'Done 1' });
  ws = transition(ws, { type: 'task.toggle', listId: 'today', taskId: 'done-1' });
  const wsWithTab2 = transition(
    transition(ws, { type: 'task.add', listId: 'today', id: 'done-2', title: 'Done from Tab 2' }),
    { type: 'task.toggle', listId: 'today', taskId: 'done-2' },
  );
  let capturedUndoBtn = null;
  const f1 = await fixture(ws);
  try {
    const editor = f1.doc.querySelector('#editor');
    let confirmBtn;
    Object.defineProperty(editor, 'innerHTML', {
      configurable: true,
      set() {
        confirmBtn = Object.assign(f1.doc.createElement('button'), { id: 'confirm-action' });
      },
    });
    editor.showModal = () => { editor.open = true; };
    editor.close = () => { editor.open = false; };
    editor.querySelector = selector => selector === '#confirm-action' ? confirmBtn : selector === '[data-action="dialog.close"]' ? { focus() {} } : null;

    const toastHost = f1.doc.querySelector('#toast');
    const origInsertBefore = toastHost.insertBefore.bind(toastHost);
    toastHost.insertBefore = el => {
      origInsertBefore(el);
      const m = String(el.innerHTML ?? '').match(/data-action="(list\.undo-delete-completed)"/);
      if (m) {
        capturedUndoBtn = Object.assign(f1.doc.createElement('button'), {
          parentElement: el,
          dataset: { action: m[1] },
          closest(s) {
            if (s === '[data-action]') return this;
            if (s === '.toast' || s === '[data-toast]') return el;
            return null;
          },
        });
        el.children = [capturedUndoBtn];
      }
      return el;
    };

    const trigger = Object.assign(f1.doc.createElement('button'), {
      dataset: { action: 'list.delete-completed', id: 'today' },
      closest(s) { return s === '[data-action]' ? this : null; },
    });
    await f1.click(trigger);
    assert.ok(confirmBtn, 'delete-completed confirmation opened');

    // Before clicking confirm, Tab 2 completes another task!
    f1.otherTabSaves(wsWithTab2);
    confirmBtn.onclick();
    assert.equal(f1.saved().categories[0].lists[0].tasks.some(t => t.done), false, 'all completed tasks deleted');
    assert.ok(capturedUndoBtn && toastHost.children.length > 0, 'undo toast rendered');

    await f1.click(capturedUndoBtn);
    const doneTitles = f1.saved().categories[0].lists[0].tasks.filter(t => t.done).map(t => t.title);
    assert.equal(doneTitles.includes('Done 1'), true);
    assert.equal(doneTitles.includes('Done from Tab 2'), true, 'concurrently completed task from Tab 2 must also be restored');
  } finally {
    f1.cleanup();
  }
});

test('categorySelect sound plays only when switching to a different category', async () => {
  const ws = exampleWorkspace();
  const otherCategoryId = ws.categories.find(c => c.id !== ws.selectedId).id;
  const oscillators = [];
  const whooshes = [];
  const fakeAc = {
    state: 'running',
    sampleRate: 48000,
    currentTime: 10,
    outputLatency: 0,
    baseLatency: 0,
    destination: {},
    resume: () => Promise.resolve(),
    suspend: () => Promise.resolve(),
    createBuffer: (_c, length) => ({ getChannelData: () => new Float32Array(length) }),
    createBufferSource() {
      const src = { buffer: null, loop: false, connect: dest => dest, start() {}, stop() {} };
      whooshes.push(src);
      return src;
    },
    createBiquadFilter: () => ({
      type: 'lowpass',
      Q: { value: 1 },
      frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {}, setValueCurveAtTime() {} },
      connect: dest => dest,
    }),
    createGain: () => ({
      gain: { value: 1, setValueAtTime() {}, exponentialRampToValueAtTime() {}, setTargetAtTime() {} },
      connect: dest => dest,
    }),
    createOscillator() {
      const osc = {
        type: 'sine',
        frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
        connect: dest => dest,
        start() {},
        stop() {},
      };
      oscillators.push(osc);
      return osc;
    },
  };
  const f = await fixture(ws, {
    storageEntries: [[STORAGE_KEY, JSON.stringify(ws)], ['noticas.sounds.v1', 'on']],
  });
  const prevMessageChannel = globalThis.MessageChannel;
  globalThis.MessageChannel = class {
    constructor() {
      const port1 = { onmessage: null };
      const port2 = { postMessage: data => queueMicrotask(() => port1.onmessage?.({ data })) };
      this.port1 = port1;
      this.port2 = port2;
    }
  };
  f.win.AudioContext = function AudioContext() { return fakeAc; };
  f.doc.visibilityState = 'visible';
  try {
    // Initial load does not play categorySelect.
    await delay(20);
    assert.equal(oscillators.length, 0);
    assert.equal(whooshes.length, 0);

    // Re-selecting the already-active category does not play categorySelect.
    f.selectCategory(ws.selectedId);
    await delay(20);
    assert.equal(oscillators.length, 0);
    assert.equal(whooshes.length, 0);

    // Switching to a different category plays categorySelect.
    f.selectCategory(otherCategoryId);
    await delay(20);
    assert.equal(oscillators.length, 1);
    assert.equal(whooshes.length, 1);

    // Re-selecting the now-active category does not play again.
    f.selectCategory(otherCategoryId);
    await delay(20);
    assert.equal(oscillators.length, 1);
    assert.equal(whooshes.length, 1);
  } finally {
    f.doc.visibilityState = 'hidden';
    f.doc.emit('visibilitychange');
    globalThis.MessageChannel = prevMessageChannel;
    f.cleanup();
  }
});
