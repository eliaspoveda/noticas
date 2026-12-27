import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { attachPullToRefresh } from '../src/pull-to-refresh.js';

function createFakeDom() {
  class FakeClassList {
    constructor() { this.set = new Set(); }
    add(...names) { for (const name of names) this.set.add(name); }
    remove(...names) { for (const name of names) this.set.delete(name); }
    toggle(name, force) {
      if (force === undefined) {
        if (this.set.has(name)) { this.set.delete(name); return false; }
        this.set.add(name); return true;
      }
      if (force) this.set.add(name);
      else this.set.delete(name);
      return Boolean(force);
    }
    contains(name) { return this.set.has(name); }
  }

  class FakeStyle {
    constructor() { this.props = new Map(); }
    setProperty(name, value) { this.props.set(name, String(value)); }
    getPropertyValue(name) { return this.props.get(name) ?? ''; }
    removeProperty(name) { this.props.delete(name); }
  }

  class FakeElement {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.id = '';
      this.className = '';
      this.classList = new FakeClassList();
      this.style = new FakeStyle();
      this.attributes = new Map();
      this.children = [];
      this.parentElement = null;
      this.scrollTop = 0;
      this.listeners = new Map();
    }
    setAttribute(name, value) { this.attributes.set(name, String(value)); }
    append(...nodes) {
      for (const node of nodes) {
        node.parentElement = this;
        this.children.push(node);
      }
    }
    remove() {
      if (!this.parentElement) return;
      this.parentElement.children = this.parentElement.children.filter(child => child !== this);
      this.parentElement = null;
    }
    addEventListener(type, fn, options = {}) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
      options.signal?.addEventListener('abort', () => this.listeners.get(type)?.delete(fn), { once: true });
    }
    dispatch(type, event) {
      for (const fn of [...(this.listeners.get(type) ?? [])]) fn(event);
    }
  }

  const body = new FakeElement('body');
  const root = new FakeElement('div');
  const listBody = new FakeElement('div');
  const card = new FakeElement('div');
  body.append(root);
  root.append(listBody);
  listBody.append(card);

  const doc = {
    body,
    createElement: tag => new FakeElement(tag),
    createElementNS: (_ns, tag) => new FakeElement(tag),
  };
  const win = { scrollY: 0 };
  return { FakeElement, body, root, listBody, card, doc, win };
}

function touchEvent(type, { id = 1, x = 100, y = 100, target, count = 1, cancelable = true } = {}) {
  const touch = { identifier: id, clientX: x, clientY: y };
  const touches = Array.from({ length: count }, (_, i) => (i === 0 ? touch : { identifier: id + i, clientX: x + 20, clientY: y }));
  let prevented = false;
  return {
    type,
    target,
    touches: type === 'touchend' || type === 'touchcancel' ? [] : touches,
    changedTouches: [touch],
    cancelable,
    preventDefault() { prevented = true; },
    get defaultPrevented() { return prevented; },
  };
}

test('pulling down past threshold at the top of a list triggers refresh and clears indicator afterward', async () => {
  const prevElement = globalThis.Element;
  const { FakeElement, body, root, card, doc, win } = createFakeDom();
  globalThis.Element = FakeElement;

  try {
    let thresholdCount = 0;
    let refreshCount = 0;
    let finishRefresh;
    const dispose = attachPullToRefresh(root, {
      canStart: () => true,
      originTop: () => 112.4,
      onThreshold: () => { thresholdCount++; },
      onRefresh: () => {
        refreshCount++;
        return new Promise(resolve => { finishRefresh = resolve; });
      },
      doc,
      win,
      reducedMotion: () => true,
    });

    const indicator = body.children.find(child => child.id === 'pull-refresh');
    assert.ok(indicator, 'creates #pull-refresh indicator');

    root.dispatch('touchstart', touchEvent('touchstart', { y: 100, target: card }));
    const move1 = touchEvent('touchmove', { y: 120, target: card });
    root.dispatch('touchmove', move1);
    assert.equal(move1.defaultPrevented, true);
    assert.equal(indicator.style.getPropertyValue('--pull-origin'), '112px');
    assert.equal(indicator.classList.contains('is-pulling'), true);
    assert.equal(indicator.classList.contains('is-ready'), false);
    assert.equal(thresholdCount, 0);

    // Pull past the threshold (~115px raw travel from activation point y=120).
    const move2 = touchEvent('touchmove', { y: 260, target: card });
    root.dispatch('touchmove', move2);
    assert.equal(indicator.classList.contains('is-ready'), true);
    assert.equal(thresholdCount, 1);

    root.dispatch('touchend', touchEvent('touchend', { y: 260, target: card }));
    assert.equal(refreshCount, 1);
    assert.equal(indicator.classList.contains('is-pulling'), false);
    assert.equal(indicator.classList.contains('is-refreshing'), true);

    finishRefresh();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(indicator.classList.contains('is-refreshing'), false);
    assert.equal(indicator.style.getPropertyValue('--pull-y'), '');

    dispose();
    assert.equal(body.children.includes(indicator), false);
  } finally {
    globalThis.Element = prevElement;
  }
});

test('pull-to-refresh ignores scrolled lists, horizontal swipes, and releases before threshold', () => {
  const prevElement = globalThis.Element;
  const { FakeElement, body, root, listBody, card, doc, win } = createFakeDom();
  globalThis.Element = FakeElement;

  try {
    let refreshCount = 0;
    const dispose = attachPullToRefresh(root, {
      canStart: () => true,
      onRefresh: () => { refreshCount++; },
      doc,
      win,
      reducedMotion: () => true,
    });
    const indicator = body.children.find(child => child.id === 'pull-refresh');

    // 1. Scrolled list ignores downward pull.
    listBody.scrollTop = 24;
    root.dispatch('touchstart', touchEvent('touchstart', { y: 100, target: card }));
    const scrolledMove = touchEvent('touchmove', { y: 260, target: card });
    root.dispatch('touchmove', scrolledMove);
    assert.equal(scrolledMove.defaultPrevented, false);
    assert.equal(indicator.classList.contains('is-pulling'), false);
    root.dispatch('touchend', touchEvent('touchend', { y: 260, target: card }));
    assert.equal(refreshCount, 0);

    // 2. Horizontal swipe does not activate pull-to-refresh.
    listBody.scrollTop = 0;
    root.dispatch('touchstart', touchEvent('touchstart', { x: 100, y: 100, target: card }));
    const horizontalMove = touchEvent('touchmove', { x: 140, y: 112, target: card });
    root.dispatch('touchmove', horizontalMove);
    assert.equal(horizontalMove.defaultPrevented, false);
    assert.equal(indicator.classList.contains('is-pulling'), false);
    root.dispatch('touchend', touchEvent('touchend', { x: 140, y: 112, target: card }));
    assert.equal(refreshCount, 0);

    // 3. Releasing below threshold retracts without refreshing.
    root.dispatch('touchstart', touchEvent('touchstart', { y: 100, target: card }));
    root.dispatch('touchmove', touchEvent('touchmove', { y: 120, target: card }));
    root.dispatch('touchmove', touchEvent('touchmove', { y: 160, target: card }));
    assert.equal(indicator.classList.contains('is-pulling'), true);
    assert.equal(indicator.classList.contains('is-ready'), false);
    root.dispatch('touchend', touchEvent('touchend', { y: 160, target: card }));
    assert.equal(indicator.classList.contains('is-pulling'), false);
    assert.equal(indicator.classList.contains('is-refreshing'), false);
    assert.equal(refreshCount, 0);

    dispose();
  } finally {
    globalThis.Element = prevElement;
  }
});

test('CSS disables native browser pull-to-refresh overscroll on mobile web', () => {
  const baseCss = readFileSync(new URL('../src/styles/base.css', import.meta.url), 'utf8');
  const chromeCss = readFileSync(new URL('../src/styles/chrome.css', import.meta.url), 'utf8');

  assert.match(baseCss, /html,body\s*\{\s*overscroll-behavior-y:none\s*\}/);
  assert.doesNotMatch(chromeCss, /\.list-body\s*\{\s*overscroll-behavior-y:auto\s*\}/);
});
