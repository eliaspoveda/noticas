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
  const historyHead = makeElement('div', { hidden: true });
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
        case '.search-history-head': return historyHead;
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

test('searchTasks ASCII fast path preserves ranking and highlight indices', async () => {
  const { searchTasks } = await import('../../core/src/model.js');
  const state = {
    selectedId: 'work',
    categories: [
      {
        id: 'work',
        name: 'Work',
        lists: [
          {
            id: 'l1',
            name: 'Tasks',
            tasks: [
              { id: 'exact', title: 'Task', details: '', done: false },
              { id: 'prefix', title: 'Task planner', details: 'Check task backlog and another TASK', done: false },
              { id: 'mid', title: 'Plan task review', details: '', done: false },
              { id: 'detail', title: 'Backlog item', details: 'Prepare task outline before standup', done: false },
              { id: 'miss', title: 'Buy groceries', details: 'Milk and bread', done: false },
            ],
          },
        ],
      },
    ],
  };

  const results = searchTasks(state, 'TASK');
  assert.deepEqual(results.map(r => r.task.id), ['exact', 'prefix', 'mid', 'detail']);
  assert.deepEqual(results[0].titleMatches, [[0, 4]]);
  assert.deepEqual(results[1].titleMatches, [[0, 4]]);
  assert.deepEqual(results[1].excerptMatches, [[6, 10], [31, 35]]);
  assert.deepEqual(results[2].titleMatches, [[5, 9]]);
  assert.deepEqual(results[3].titleMatches, []);
  assert.deepEqual(results[3].excerptMatches, [[8, 12]]);
  assert.deepEqual(searchTasks(state, 'zzzznomatch'), []);
});

test('searchTasks preserves accented Unicode folding and mixed ASCII/non-ASCII highlights', async () => {
  const { searchTasks } = await import('../../core/src/model.js');
  const state = {
    selectedId: 'work',
    categories: [
      {
        id: 'work',
        name: 'Work',
        lists: [
          {
            id: 'l1',
            name: 'Notes',
            tasks: [
              { id: 'decomposed', title: 'Cafe\u0301 meetup', details: 'Order cre\u0300me bru\u0302le\u0301e', done: false },
              { id: 'composed', title: 'Résumé draft', details: 'Discuss jalapeños', done: false },
              { id: 'mixed', title: 'ASCII title', details: 'Meeting at São Paulo café', done: false },
              { id: 'miss', title: 'Unrelated café', details: 'Nothing else', done: false },
            ],
          },
        ],
      },
    ],
  };

  const cafe = searchTasks(state, 'cafe');
  assert.deepEqual(cafe.map(r => r.task.id), ['decomposed', 'miss', 'mixed']);
  assert.equal(cafe[0].task.title.normalize().slice(...cafe[0].titleMatches[0]), 'Café');
  assert.deepEqual(cafe[2].titleMatches, []);
  assert.equal(cafe[2].excerpt.slice(...cafe[2].excerptMatches[0]), 'café');

  const resume = searchTasks(state, 'resume');
  assert.deepEqual(resume.map(r => r.task.id), ['composed']);
  assert.equal(resume[0].task.title.normalize().slice(...resume[0].titleMatches[0]), 'Résumé');

  const multi = searchTasks(state, 'creme brulee');
  assert.deepEqual(multi.map(r => r.task.id), ['decomposed']);
  assert.equal(multi[0].excerptMatches.length, 2);
});

test('searchTasks ranks whole-word matches ahead of prefix and substring matches', async () => {
  const { searchTasks } = await import('../../core/src/model.js');
  const state = {
    selectedId: 'work',
    categories: [
      {
        id: 'work',
        name: 'Work',
        lists: [
          {
            id: 'l1',
            name: 'Tasks',
            tasks: [
              { id: 'start-title', title: 'Start blog on cloudflare', details: '', done: false },
              { id: 'rockstar', title: 'Paternity leave rockstar', details: '', done: false },
              { id: 'starting', title: 'Stop tailscale from starting all the time?', details: '', done: false },
              { id: 'whole-details', title: 'Astronomy note', details: 'Check Star brightness tonight', done: false },
              { id: 'whole-mid', title: 'Buy a (star) lamp', details: '', done: false },
              { id: 'whole-start', title: 'Star wars marathon', details: '', done: false },
              { id: 'exact-title', title: 'Star', details: '', done: false },
            ],
          },
        ],
      },
    ],
  };

  const unquoted = searchTasks(state, 'star');
  assert.deepEqual(unquoted.map(r => r.task.id), [
    'exact-title',
    'whole-start',
    'whole-mid',
    'whole-details',
    'start-title',
    'starting',
    'rockstar',
  ]);
});

test('searchTasks supports quoted exact-word and exact-phrase search', async () => {
  const { searchTasks } = await import('../../core/src/model.js');
  const state = {
    selectedId: 'work',
    categories: [
      {
        id: 'work',
        name: 'Work',
        lists: [
          {
            id: 'l1',
            name: 'Tasks',
            tasks: [
              { id: 'start-title', title: 'Start blog', details: '', done: false },
              { id: 'rockstar', title: 'Paternity leave rockstar', details: '', done: false },
              { id: 'both', title: 'Start the star project', details: 'Start early, then find the star', done: false },
              { id: 'phrase', title: 'Watch Star Wars', details: '', done: false },
              { id: 'warship', title: 'Star warship', details: '', done: false },
              { id: 'reversed', title: 'Wars of the star', details: '', done: false },
              { id: 'cafe', title: 'Café meetup', details: '', done: false },
              { id: 'cafeteria', title: 'Cafeteria lunch', details: '', done: false },
            ],
          },
        ],
      },
    ],
  };

  const quoted = searchTasks(state, '"star"');
  assert.deepEqual(quoted.map(r => r.task.id), ['warship', 'both', 'phrase', 'reversed']);
  const bothHit = quoted.find(r => r.task.id === 'both');
  // Only the whole word "star" is highlighted, not "Star" inside "Start".
  assert.deepEqual(bothHit.titleMatches, [[10, 14]]);
  assert.deepEqual(bothHit.excerptMatches.map(([s, e]) => bothHit.excerpt.slice(s, e)), ['star']);

  // Curly/smart quotes behave identically to ASCII quotes.
  const curly = searchTasks(state, '“star”');
  assert.deepEqual(curly.map(r => r.task.id), ['warship', 'both', 'phrase', 'reversed']);

  // Quoted multi-word phrase requires adjacent whole words in order.
  const quotedPhrase = searchTasks(state, '"star wars"');
  assert.deepEqual(quotedPhrase.map(r => r.task.id), ['phrase']);

  // Mixed quoted + unquoted: "star" must be whole word, wars may be prefix/substring.
  const mixed = searchTasks(state, '"star" wars');
  assert.deepEqual(mixed.map(r => r.task.id), ['phrase', 'reversed', 'warship']);

  // Accented folding works inside quotes without matching longer words.
  const quotedCafe = searchTasks(state, '"cafe"');
  assert.deepEqual(quotedCafe.map(r => r.task.id), ['cafe']);
  assert.equal(quotedCafe[0].task.title.normalize().slice(...quotedCafe[0].titleMatches[0]), 'Café');

  // Empty quotes return no results.
  assert.deepEqual(searchTasks(state, '""'), []);
  assert.deepEqual(searchTasks(state, '"   "'), []);
});

test('task search caps initially rendered results and paginates with search.more', async () => {
  const tasks = Array.from({ length: 175 }, (_, i) => ({
    id: `t${i + 1}`,
    title: `Task ${i + 1}`,
    details: '',
    done: false,
  }));
  const state = {
    selectedId: 'work',
    categories: [{ id: 'work', name: 'Work', lists: [{ id: 'l1', name: 'Sprint', tasks }] }],
  };
  const fx = createSearchFixture(state);
  const { createTaskSearch, INITIAL_RESULT_LIMIT } = await import('../src/task-search.js');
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

  const countRows = html => (html.match(/data-action="search\.open"/g) ?? []).length;

  search.show(fx.trigger);
  fx.input.value = 'task';
  fx.input.oninput();
  assert.equal(countRows(fx.results.innerHTML), INITIAL_RESULT_LIMIT);
  assert.match(fx.results.innerHTML, /data-action="search\.more"/);
  assert.match(fx.results.innerHTML, /Show more \(80 of 175\)/);

  const clickMore = () => fx.results.onclick({
    preventDefault() {},
    target: { closest: sel => (sel === '[data-action="search.more"]' ? {} : null) },
  });

  clickMore();
  assert.equal(countRows(fx.results.innerHTML), INITIAL_RESULT_LIMIT * 2);
  assert.match(fx.results.innerHTML, /Show more \(160 of 175\)/);

  clickMore();
  assert.equal(countRows(fx.results.innerHTML), 175);
  assert.doesNotMatch(fx.results.innerHTML, /data-action="search\.more"/);

  // Typing a new query resets pagination back to INITIAL_RESULT_LIMIT.
  fx.input.value = 'tas';
  fx.input.oninput();
  assert.equal(countRows(fx.results.innerHTML), INITIAL_RESULT_LIMIT);
  assert.match(fx.results.innerHTML, /Show more \(80 of 175\)/);
});
