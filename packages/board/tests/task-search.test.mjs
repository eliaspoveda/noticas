import test from 'node:test';
import assert from 'node:assert/strict';

function makeElement(tag = 'div', props = {}) {
  const attrs = new Map();
  const classes = new Set();
  const el = {
    tagName: tag.toUpperCase(),
    hidden: false,
    inert: false,
    value: '',
    innerHTML: '',
    title: '',
    scrollTop: 0,
    dataset: {},
    style: {},
    children: [],
    classList: {
      add: (...names) => names.forEach(n => classes.add(n)),
      remove: (...names) => names.forEach(n => classes.delete(n)),
      contains: name => classes.has(name),
    },
    setAttribute(name, value) { attrs.set(name, String(value)); },
    getAttribute(name) { return attrs.get(name) ?? null; },
    focus() { globalThis.document.activeElement = el; },
    blur() { if (globalThis.document.activeElement === el) globalThis.document.activeElement = null; },
    contains(node) { return node === el || el.children.includes(node); },
    replaceChildren() { el.innerHTML = ''; },
    getAnimations() { return []; },
    reset() {
      const input = el.querySelector?.('input');
      if (input) input.value = '';
    },
    ...props,
  };
  return el;
}

function createSearchFixture(initialState) {
  let currentState = initialState;
  const storageMap = new Map();
  const storage = {
    getItem: key => storageMap.get(key) ?? null,
    setItem: (key, value) => { storageMap.set(key, String(value)); },
    removeItem: key => { storageMap.delete(key); },
  };

  const trigger = makeElement('button');
  const input = makeElement('input');
  const clearButton = makeElement('button', { hidden: true });
  const allScopeButton = makeElement('button', { dataset: { scope: 'all' } });
  allScopeButton.setAttribute('aria-pressed', 'true');
  const currentScopeButton = makeElement('button', { dataset: { scope: 'current' } });
  currentScopeButton.setAttribute('aria-pressed', 'false');
  const scopeBar = makeElement('div', {
    hidden: true,
    querySelector: sel => (sel === '[data-scope="all"]' ? allScopeButton : sel === '[data-scope="current"]' ? currentScopeButton : null),
  });
  const status = makeElement('p', { hidden: true });
  const results = makeElement('ul', {
    hidden: true,
    querySelector: () => null,
    querySelectorAll: () => [],
  });
  const historyFooter = makeElement('div', { hidden: true });
  const panel = makeElement('div', { hidden: true });

  const form = makeElement('form', {
    inert: true,
    querySelector(sel) {
      switch (sel) {
        case 'input': return input;
        case '[data-action="search.clear"]': return clearButton;
        case '.search-scope': return scopeBar;
        case '.search-panel': return panel;
        case '.search-results': return results;
        case '.search-history-footer': return historyFooter;
        case '.search-status': return status;
        default: return null;
      }
    },
    querySelectorAll: () => [],
  });
  allScopeButton.form = form;
  currentScopeButton.form = form;
  clearButton.form = form;

  const searchScreen = makeElement('dialog', { open: false, showModal() { this.open = true; }, close() { this.open = false; }, append() {} });

  globalThis.matchMedia = () => ({ matches: true, addEventListener() {} });
  globalThis.window = {
    matchMedia: globalThis.matchMedia,
  };
  globalThis.document = {
    activeElement: null,
    querySelector(sel) {
      if (sel === '#task-search') return form;
      if (sel === '#task-search:not([inert])') return form.inert ? null : form;
      if (sel === '[data-action="search"]') return trigger;
      return null;
    },
  };

  return {
    storage,
    storageMap,
    trigger,
    form,
    input,
    scopeBar,
    allScopeButton,
    currentScopeButton,
    panel,
    results,
    status,
    searchScreen,
    setState(next) { currentState = next; },
    getState: () => currentState,
  };
}

test('task search can restrict results to the current category and resets scope on reopen', async () => {
  const state = {
    selectedId: 'work',
    categories: [
      {
        id: 'work',
        name: 'Work',
        lists: [{ id: 'w1', name: 'Sprint', tasks: [{ id: 't1', title: 'Review roadmap', details: '', done: false }] }],
      },
      {
        id: 'home',
        name: 'Home',
        lists: [{ id: 'h1', name: 'Errands', tasks: [{ id: 't2', title: 'Review budget', details: '', done: false }] }],
      },
    ],
  };
  const fx = createSearchFixture(state);
  const { createTaskSearch } = await import('../src/task-search.js');
  const search = createTaskSearch({
    storage: fx.storage,
    historyKey: 'noticas.recent-searches',
    state: fx.getState,
    closeEdit() {},
    closeMenu() {},
    fullScreen: () => false,
    searchScreen: fx.searchScreen,
    positionFullScreenDialog() {},
    trackOverlayHistory() {},
    releaseOverlayHistory() {},
    wakeSync() {},
  });

  search.show(fx.trigger);
  assert.equal(fx.scopeBar.hidden, false);
  assert.equal(fx.panel.hidden, false);
  assert.equal(fx.allScopeButton.getAttribute('aria-pressed'), 'true');
  assert.equal(fx.currentScopeButton.getAttribute('aria-pressed'), 'false');
  assert.match(fx.currentScopeButton.innerHTML, />Work</);

  fx.input.value = 'review';
  fx.input.oninput();
  assert.match(fx.results.innerHTML, /data-id="t1"/);
  assert.match(fx.results.innerHTML, /data-id="t2"/);
  assert.match(fx.results.innerHTML, /Work <span aria-hidden="true">›<\/span> Sprint/);

  search.setScope(fx.currentScopeButton);
  assert.equal(fx.allScopeButton.getAttribute('aria-pressed'), 'false');
  assert.equal(fx.currentScopeButton.getAttribute('aria-pressed'), 'true');
  assert.match(fx.results.innerHTML, /data-id="t1"/);
  assert.doesNotMatch(fx.results.innerHTML, /data-id="t2"/);
  assert.doesNotMatch(fx.results.innerHTML, /Work <span aria-hidden="true">›<\/span>/);
  assert.match(fx.results.innerHTML, /Sprint/);

  // Searching for something only in Home shows empty state when scoped to Work.
  fx.input.value = 'budget';
  fx.input.oninput();
  assert.equal(fx.status.hidden, false);
  assert.equal(fx.results.hidden, true);

  // Closing with no matches in the active scope does not save the query as a recent search.
  search.close(false, { animate: false });
  assert.equal(fx.storageMap.has('noticas.recent-searches'), false);

  // Reopening search resets the scope back to all categories.
  search.show(fx.trigger);
  assert.equal(fx.allScopeButton.getAttribute('aria-pressed'), 'true');
  assert.equal(fx.currentScopeButton.getAttribute('aria-pressed'), 'false');
});

test('task search hides the scope bar when there is only one category', async () => {
  const state = {
    selectedId: 'inbox',
    categories: [
      {
        id: 'inbox',
        name: 'Inbox',
        lists: [{ id: 'l1', name: 'My list', tasks: [{ id: 't1', title: 'Buy milk', details: '', done: false }] }],
      },
    ],
  };
  const fx = createSearchFixture(state);
  const { createTaskSearch } = await import('../src/task-search.js');
  const search = createTaskSearch({
    storage: fx.storage,
    historyKey: 'noticas.recent-searches',
    state: fx.getState,
    closeEdit() {},
    closeMenu() {},
    fullScreen: () => false,
    searchScreen: fx.searchScreen,
    positionFullScreenDialog() {},
    trackOverlayHistory() {},
    releaseOverlayHistory() {},
    wakeSync() {},
  });

  search.show(fx.trigger);
  assert.equal(fx.scopeBar.hidden, true);
  assert.equal(fx.panel.hidden, true);
});
