import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';

const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');

function deferred() {
  let resolve;
  const finished = new Promise(r => { resolve = r; });
  return { finished, resolve };
}

function classList() {
  const set = new Set();
  return {
    add(...names) { for (const name of names) set.add(name); },
    remove(...names) { for (const name of names) set.delete(name); },
    contains(name) { return set.has(name); },
    toggle(name, force) {
      const next = force === undefined ? !set.has(name) : Boolean(force);
      if (next) set.add(name);
      else set.delete(name);
      return next;
    },
  };
}

function styleMap() {
  const values = new Map();
  return {
    setProperty(key, value) {
      if (value === '') values.delete(key);
      else values.set(key, String(value));
    },
    getPropertyValue(key) { return values.get(key) ?? ''; },
  };
}

let importId = 0;
async function loadListScroll({ mozScrollbar = false, reducedMotion = false } = {}) {
  const globals = ['CSS', 'ResizeObserver', 'document', 'getComputedStyle', 'matchMedia'];
  const previous = Object.fromEntries(globals.map(key => [key, globalThis[key]]));
  let reduced = reducedMotion;
  let resizeCallback = null;
  const docBody = { classList: classList(), style: styleMap() };
  const notices = { getBoundingClientRect: () => ({ top: 0, bottom: 0, height: 0 }) };
  globalThis.CSS = { supports: query => mozScrollbar && query === 'selector(::-moz-range-thumb)' };
  globalThis.matchMedia = query => ({ matches: query.includes('prefers-reduced-motion') ? reduced : false });
  globalThis.document = {
    body: docBody,
    querySelector: selector => (selector === '#board-notices' ? notices : null),
  };
  globalThis.getComputedStyle = () => ({
    paddingBottom: '0px',
    getPropertyValue: () => '0px',
  });
  globalThis.ResizeObserver = class {
    constructor(callback) { resizeCallback = callback; }
    observe() {}
    disconnect() {}
  };
  const url = new URL('../src/list-scroll.js', import.meta.url);
  const source = readFileSync(url, 'utf8')
    .replace(/from '(\.\/[^']+)'/g, (_, path) => `from '${new URL(path, url).href}'`);
  const mod = await import(`data:text/javascript;base64,${Buffer.from(`${source}\n// test ${++importId}`).toString('base64')}`);
  return {
    ...mod,
    docBody,
    setReducedMotion(value) { reduced = value; },
    triggerResize() { resizeCallback?.(); },
    cleanup() {
      for (const key of globals) {
        if (previous[key] === undefined) delete globalThis[key];
        else globalThis[key] = previous[key];
      }
    },
  };
}

function createSectionFixture() {
  const control = {
    hidden: true,
    max: 0,
    value: 0,
    style: styleMap(),
    addEventListener() {},
  };
  const attrs = new Set();
  const list = {
    dataset: { list: 'l1' },
    style: styleMap(),
    // The list holds only tasks: no note card to find.
    querySelector: () => null,
    hasAttribute: name => attrs.has(name),
    toggleAttribute(name, force) {
      const next = force === undefined ? !attrs.has(name) : Boolean(force);
      if (next) attrs.add(name);
      else attrs.delete(name);
      return next;
    },
  };
  const body = {
    parentElement: list,
    clientHeight: 400,
    offsetWidth: 300,
    scrollTop: 0,
    scrollHeight: 400,
    style: styleMap(),
    classList: classList(),
    querySelector: selector => (selector === '.list-scrollbar' ? control : null),
  };
  const content = {
    parentElement: body,
    offsetHeight: 320,
    offsetWidth: 290,
    classList: classList(),
  };
  const toggle = {};
  const tasks = {};
  const more = {};
  const container = { classList: classList() };
  let animations = [];
  const section = {
    open: false,
    parentElement: container,
    classList: classList(),
    closest: selector => (selector === '.list-body' ? body : null),
    querySelector(selector) {
      if (selector === ':scope > .completed-toggle') return toggle;
      if (selector === ':scope > .completed-task-list') return tasks;
      if (selector === ':scope > .completed-more') return more;
      return null;
    },
    getAnimations: () => animations,
  };
  const board = {
    getBoundingClientRect: () => ({ bottom: 600 }),
    querySelectorAll(selector) {
      if (selector === '.list-content') return [content];
      if (selector === '.list-head,.list-body' || selector === '.list-body') return [body];
      return [];
    },
  };
  return {
    board, list, body, content, control, container, section, toggle, tasks, more,
    setAnimations(next) { animations = next; },
  };
}

test('styles keep the scrollbar hidden without transition while expanding, fade it in afterwards, and fade it out on collapse', () => {
  assert.match(css, /\.list-body\s*\{\s*transition:--list-scrollbar-opacity var\(--duration-fast\) ease\s*\}/);
  assert.match(css, /:root \.list>\.list-body\.completed-expanding\s*\{\s*--list-scrollbar-opacity:0;\s*transition:none\s*\}/);
  assert.match(css, /:root \.list>\.list-body\.completed-collapsing\s*\{\s*--list-scrollbar-opacity:0;\s*transition:--list-scrollbar-opacity var\(--duration-quick\) ease-out\s*\}/);
});

test('expanding hides the scrollbar until the completed section finishes expanding, then releases it to fade in', async () => {
  const env = await loadListScroll();
  try {
    const f = createSectionFixture();
    // Clicking summary prepares the body synchronously before <details> flips open.
    env.prepareCompletedToggle(f.section);
    assert.equal(f.body.classList.contains('completed-expanding'), true);
    assert.equal(f.body.classList.contains('completed-collapsing'), false);

    // <details> flips open and starts its expand transitions (plus an unrelated cue animation on a card).
    f.section.open = true;
    const rows = deferred();
    const chevron = deferred();
    const unrelatedCardCue = deferred();
    f.setAnimations([
      { transitionProperty: 'grid-template-rows', effect: { target: f.section }, finished: rows.finished },
      { transitionProperty: 'transform', effect: { target: f.toggle }, finished: chevron.finished },
      { effect: { target: {} }, finished: unrelatedCardCue.finished },
    ]);
    env.syncCompletedToggle(f.section);
    assert.equal(f.body.classList.contains('completed-expanding'), true);

    // Still expanding until every section transition settles.
    rows.resolve();
    await delay(0);
    assert.equal(f.body.classList.contains('completed-expanding'), true);

    // Once the completed section finishes expanding (even if unrelated card animations continue), the suppression clears so CSS fades it in.
    chevron.resolve();
    await delay(0);
    assert.equal(f.body.classList.contains('completed-expanding'), false);
    assert.equal(f.body.classList.contains('completed-collapsing'), false);
  } finally {
    env.cleanup();
  }
});

test('collapsing fades the scrollbar out immediately and clears once the collapse finishes', async () => {
  const env = await loadListScroll();
  try {
    const f = createSectionFixture();
    f.section.open = true;

    env.prepareCompletedToggle(f.section);
    assert.equal(f.body.classList.contains('completed-collapsing'), true);
    assert.equal(f.body.classList.contains('completed-expanding'), false);

    f.section.open = false;
    const fold = deferred();
    f.setAnimations([
      { transitionProperty: 'grid-template-rows', effect: { target: f.section }, finished: fold.finished },
    ]);
    env.syncCompletedToggle(f.section);
    assert.equal(f.body.classList.contains('completed-collapsing'), true);

    fold.resolve();
    await delay(0);
    assert.equal(f.body.classList.contains('completed-collapsing'), false);
  } finally {
    env.cleanup();
  }
});

test('reversing mid-animation keeps the latest expand or collapse state until the new transition finishes', async () => {
  const env = await loadListScroll();
  try {
    const f = createSectionFixture();

    // Start expanding.
    env.prepareCompletedToggle(f.section);
    f.section.open = true;
    const firstOpen = deferred();
    f.setAnimations([
      { transitionProperty: 'transform', effect: { target: f.toggle }, finished: firstOpen.finished },
    ]);
    env.syncCompletedToggle(f.section);
    assert.equal(f.body.classList.contains('completed-expanding'), true);

    // Collapse before the expansion finishes.
    env.prepareCompletedToggle(f.section);
    assert.equal(f.body.classList.contains('completed-expanding'), false);
    assert.equal(f.body.classList.contains('completed-collapsing'), true);

    f.section.open = false;
    const close = deferred();
    f.setAnimations([
      { transitionProperty: 'transform', effect: { target: f.toggle }, finished: close.finished },
    ]);
    env.syncCompletedToggle(f.section);

    // The cancelled open transition settling must not clear the active collapse.
    firstOpen.resolve();
    await delay(0);
    assert.equal(f.body.classList.contains('completed-collapsing'), true);

    close.resolve();
    await delay(0);
    assert.equal(f.body.classList.contains('completed-collapsing'), false);
  } finally {
    env.cleanup();
  }
});

test('custom list scrollbar keeps its thumb size frozen while fading out on collapse, then updates when settled', async () => {
  const env = await loadListScroll({ mozScrollbar: true });
  try {
    const f = createSectionFixture();
    f.section.open = true;
    f.content.offsetHeight = 800; // expanded content overflows 400px body
    const padding = env.observeListPadding(f.board, { narrow: { matches: false } });
    assert.equal(f.control.hidden, false);
    assert.equal(f.control.style.getPropertyValue('--list-thumb-height'), '200px');

    // Start collapsing toward 500px (still overflowing after collapse).
    env.prepareCompletedToggle(f.section);
    f.section.open = false;
    const fold = deferred();
    f.setAnimations([
      { transitionProperty: 'grid-template-rows', effect: { target: f.section }, finished: fold.finished },
    ]);
    env.syncCompletedToggle(f.section);

    // Mid-collapse resize measurements do not grow the fading thumb.
    f.content.offsetHeight = 500;
    env.triggerResize();
    assert.equal(f.control.style.getPropertyValue('--list-thumb-height'), '200px');

    // Once collapse settles, the thumb takes its new collapsed size before fading back in.
    fold.resolve();
    await delay(0);
    assert.equal(f.control.style.getPropertyValue('--list-thumb-height'), '320px');
    padding.dispose();
  } finally {
    env.cleanup();
  }
});

test('already-open renders, cancelled clicks, search jumps and reduced motion do not hold the scrollbar back', async () => {
  const env = await loadListScroll();
  try {
    const f = createSectionFixture();

    // Parser toggle on an already-open section has no transitions.
    f.section.open = true;
    f.setAnimations([]);
    env.syncCompletedToggle(f.section);
    assert.equal(f.body.classList.contains('completed-expanding'), false);

    // Cancelled click where <details> never flipped open cleans up on the next turn.
    f.section.open = false;
    env.prepareCompletedToggle(f.section);
    assert.equal(f.body.classList.contains('completed-expanding'), true);
    await delay(10);
    assert.equal(f.body.classList.contains('completed-expanding'), false);

    // Search result reveal opens instantly without holding the scrollbar back.
    f.section.open = true;
    f.section.classList.add('holds-search-target');
    const chevron = deferred();
    f.setAnimations([
      { transitionProperty: 'transform', effect: { target: f.toggle }, finished: chevron.finished },
    ]);
    env.syncCompletedToggle(f.section);
    assert.equal(f.body.classList.contains('completed-expanding'), false);
    f.section.classList.remove('holds-search-target');

    // Reduced motion skips both classes completely.
    env.setReducedMotion(true);
    f.section.open = false;
    env.prepareCompletedToggle(f.section);
    assert.equal(f.body.classList.contains('completed-expanding'), false);
  } finally {
    env.cleanup();
  }
});
