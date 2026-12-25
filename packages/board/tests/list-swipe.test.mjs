import assert from 'node:assert/strict';
import test from 'node:test';
import { attachListNavigation } from '../src/list-navigation.js';

function createPhoneSwipeHarness(listCount = 5, pageWidth = 400) {
  let now = 0;
  let nextFrameId = 1;
  const frames = new Map();
  const listeners = new WeakMap();

  const makeEvents = target => {
    const map = new Map();
    listeners.set(target, map);
    return {
      addEventListener(type, fn, opts) {
        const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
        const key = `${type}:${capture ? 'c' : 'b'}`;
        if (!map.has(key)) map.set(key, []);
        map.get(key).push(fn);
      },
      removeEventListener(type, fn, opts) {
        const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
        const key = `${type}:${capture ? 'c' : 'b'}`;
        const list = map.get(key);
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      },
      dispatch(type, event) {
        for (const phase of ['c', 'b']) {
          const list = map.get(`${type}:${phase}`) ?? [];
          for (const fn of [...list]) fn({ type, ...event });
        }
      },
    };
  };

  const lists = Array.from({ length: listCount }, (_, i) => ({
    id: `list-${i}`,
    offsetLeft: i * pageWidth,
  }));
  const listsById = new Map(lists.map(list => [list.id, list]));

  const tabs = lists.map((list, i) => {
    const attrs = new Map([['aria-controls', list.id]]);
    if (i === 0) attrs.set('aria-current', 'true');
    const indicator = {
      offsetLeft: 8,
      offsetWidth: 64,
      style: { transform: '' },
    };
    return {
      dataset: { id: list.id },
      getAttribute: name => attrs.get(name) ?? null,
      setAttribute: (name, value) => attrs.set(name, String(value)),
      removeAttribute: name => attrs.delete(name),
      hasAttribute: name => attrs.has(name),
      querySelector: sel => (sel === '.list-tab-indicator' ? indicator : null),
      getBoundingClientRect: () => ({ left: i * 80, right: (i + 1) * 80, width: 80 }),
      indicator,
    };
  });

  const classes = new Set();
  const board = {
    scrollLeft: 0,
    clientWidth: pageWidth,
    scrollWidth: listCount * pageWidth,
    firstElementChild: lists[0],
    classList: {
      add: name => classes.add(name),
      remove: name => classes.delete(name),
      contains: name => classes.has(name),
    },
    scrollTo({ left }) {
      this.scrollLeft = left;
    },
  };
  Object.assign(board, makeEvents(board));

  const stripProps = new Map();
  const strip = {
    inert: false,
    clientWidth: pageWidth,
    scrollWidth: listCount * 80,
    scrollLeft: 0,
    children: tabs,
    style: { setProperty: (k, v) => stripProps.set(k, v) },
    classList: { contains: () => false },
    toggleAttribute() {},
    querySelector: sel => (sel === '[aria-current]' ? tabs.find(t => t.hasAttribute('aria-current')) ?? null : null),
    querySelectorAll: sel => (sel === '.list-tab' ? tabs : []),
  };
  Object.assign(strip, makeEvents(strip));

  const win = makeEvents({});
  const globals = {
    document: globalThis.document,
    window: globalThis.window,
    matchMedia: globalThis.matchMedia,
    ResizeObserver: globalThis.ResizeObserver,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
    performance: globalThis.performance,
  };

  globalThis.document = {
    documentElement: { clientWidth: pageWidth },
    getElementById: id => listsById.get(id) ?? null,
  };
  globalThis.window = win;
  globalThis.matchMedia = () => ({ matches: true });
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  globalThis.requestAnimationFrame = cb => {
    const id = nextFrameId++;
    frames.set(id, cb);
    return id;
  };
  globalThis.cancelAnimationFrame = id => {
    frames.delete(id);
  };
  globalThis.performance = { now: () => now };

  const selected = [];
  let steps = 0;
  const nav = attachListNavigation(
    board,
    strip,
    () => false,
    () => {},
    id => selected.push(id),
    () => { steps++; },
  );

  function advance(ms) {
    now += ms;
    const pending = [...frames.entries()];
    frames.clear();
    for (const [, cb] of pending) cb(now);
  }

  function settle(maxSteps = 40, stepMs = 16) {
    let ticks = 0;
    while (frames.size > 0 && ticks < maxSteps) {
      advance(stepMs);
      ticks++;
    }
    return ticks * stepMs;
  }

  function swipe(fromX, toX, durationMs = 40, pointerId = 1) {
    const startTime = now;
    board.dispatch('pointerdown', {
      pointerId, pointerType: 'touch', isPrimary: true, clientX: fromX, clientY: 200, timeStamp: startTime,
    });
    const midX = fromX + (toX - fromX) * 0.5;
    now = startTime + durationMs * 0.5;
    board.dispatch('pointermove', {
      pointerId, pointerType: 'touch', isPrimary: true, clientX: midX, clientY: 200, timeStamp: now,
    });
    now = startTime + durationMs;
    board.dispatch('pointermove', {
      pointerId, pointerType: 'touch', isPrimary: true, clientX: toX, clientY: 200, timeStamp: now,
    });
    board.dispatch('pointerup', {
      pointerId, pointerType: 'touch', isPrimary: true, clientX: toX, clientY: 200, timeStamp: now,
    });
  }

  function cleanup() {
    nav.dispose();
    Object.assign(globalThis, globals);
  }

  return { board, strip, frames, advance, settle, swipe, selected, getSteps: () => steps, cleanup };
}

test('rapid consecutive swipes advance across multiple lists without waiting to settle', () => {
  const h = createPhoneSwipeHarness(5, 400);
  try {
    // Swipe 1: 0 -> 1
    h.swipe(300, 180, 40, 1);
    h.advance(32);
    assert.ok(h.board.scrollLeft > 0 && h.board.scrollLeft < 400, 'still mid-glide toward list 1');

    // Swipe 2 while still gliding toward list 1 -> should immediately target list 2
    h.swipe(300, 180, 40, 2);
    h.advance(32);
    assert.ok(h.board.scrollLeft < 800, 'still mid-glide toward list 2');

    // Swipe 3 while still gliding toward list 2 -> should immediately target list 3
    h.swipe(300, 180, 40, 3);
    h.settle();

    assert.equal(h.board.scrollLeft, 1200);
    assert.equal(h.selected.at(-1), 'list-3');
    assert.equal(h.getSteps(), 1);
  } finally {
    h.cleanup();
  }
});

test('rapid consecutive swipes also work in reverse direction (right to left lists)', () => {
  const h = createPhoneSwipeHarness(5, 400);
  try {
    h.board.scrollLeft = 1200; // Start on list 3
    h.swipe(100, 220, 40, 1); // 3 -> 2
    h.advance(32);
    h.swipe(100, 220, 40, 2); // 2 -> 1
    h.advance(32);
    h.swipe(100, 220, 40, 3); // 1 -> 0
    h.settle();

    assert.equal(h.board.scrollLeft, 0);
    assert.equal(h.selected.at(-1), 'list-0');
  } finally {
    h.cleanup();
  }
});

test('faster flick finishes gliding quicker than a slower flick', () => {
  let slowMs;
  const slow = createPhoneSwipeHarness(5, 400);
  try {
    // Slow drag past 30% (velocity ~ 0.64 px/ms)
    slow.swipe(320, 160, 250, 1);
    slowMs = slow.settle(60, 10);
    assert.equal(slow.board.scrollLeft, 400);
  } finally {
    slow.cleanup();
  }

  let fastMs;
  const fast = createPhoneSwipeHarness(5, 400);
  try {
    // Fast flick (velocity ~ 4.0 px/ms)
    fast.swipe(320, 160, 40, 1);
    fastMs = fast.settle(60, 10);
    assert.equal(fast.board.scrollLeft, 400);
  } finally {
    fast.cleanup();
  }

  assert.ok(fastMs < slowMs, `expected fast flick (${fastMs}ms) to settle faster than slow drag (${slowMs}ms)`);
});

test('reversing direction mid-glide returns to the previous list instead of advancing', () => {
  const h = createPhoneSwipeHarness(5, 400);
  try {
    h.swipe(300, 180, 40, 1); // Start gliding 0 -> 1
    h.advance(32);
    h.swipe(150, 280, 40, 2); // Reverse flick right -> back to 0
    h.settle();

    assert.equal(h.board.scrollLeft, 0);
  } finally {
    h.cleanup();
  }
});

test('stationary tap during a glide finishes at the current target without overshooting', () => {
  const h = createPhoneSwipeHarness(5, 400);
  try {
    h.swipe(300, 180, 40, 1); // Start gliding 0 -> 1
    h.advance(32);
    // Tap without moving
    h.board.dispatch('pointerdown', {
      pointerId: 2, pointerType: 'touch', isPrimary: true, clientX: 200, clientY: 200, timeStamp: 100,
    });
    h.board.dispatch('pointerup', {
      pointerId: 2, pointerType: 'touch', isPrimary: true, clientX: 200, clientY: 200, timeStamp: 120,
    });
    h.settle();

    assert.equal(h.board.scrollLeft, 400);
    assert.equal(h.selected.at(-1), 'list-1');
  } finally {
    h.cleanup();
  }
});

test('vertical list scroll animates an off-center tab strip back to center and respects threshold', () => {
  const h = createPhoneSwipeHarness(8, 400);
  try {
    // Give the strip enough overflow to scroll and make tab rects reflect strip.scrollLeft.
    h.strip.scrollWidth = 960;
    const tabs = h.strip.querySelectorAll('.list-tab');
    tabs.forEach((tab, i) => {
      tab.getBoundingClientRect = () => {
        const left = i * 120 - h.strip.scrollLeft;
        return { left, right: left + 120, width: 120 };
      };
    });
    // Select list-3 (center = 3 * 120 + 60 - 200 = 220), then manually scroll the strip away to 0.
    h.board.scrollLeft = 1200;
    tabs[0].removeAttribute('aria-current');
    tabs[3].setAttribute('aria-current', 'true');
    h.strip.scrollLeft = 0;

    const listBody = {
      scrollTop: 0,
      closest: sel => (sel === '.list-body' ? listBody : null),
    };

    // Programmatic scroll without user gesture does nothing.
    listBody.scrollTop = 60;
    h.board.dispatch('scroll', { target: listBody });
    h.settle();
    assert.equal(h.strip.scrollLeft, 0);

    // Small user nudge below threshold (12px) does not recenter.
    listBody.scrollTop = 0;
    h.board.dispatch('pointerdown', { pointerId: 10, pointerType: 'touch', isPrimary: true, target: listBody });
    listBody.scrollTop = 6;
    h.board.dispatch('scroll', { target: listBody });
    h.settle();
    assert.equal(h.strip.scrollLeft, 0);

    // Crossing the threshold triggers an animated slide back toward 220.
    listBody.scrollTop = 40;
    h.board.dispatch('scroll', { target: listBody });
    h.advance(16);
    assert.ok(h.strip.scrollLeft > 0 && h.strip.scrollLeft < 220, 'mid-animation toward centered tab');
    h.settle();
    assert.equal(h.strip.scrollLeft, 220);

    // Touching the strip mid-animation cancels recentering immediately.
    globalThis.window.dispatch('pointerup', { pointerId: 10, pointerType: 'touch', isPrimary: true });
    h.strip.scrollLeft = 0;
    h.board.dispatch('wheel', { deltaX: 0, deltaY: 40, target: listBody });
    listBody.scrollTop = 80;
    h.board.dispatch('scroll', { target: listBody });
    h.advance(16);
    const mid = h.strip.scrollLeft;
    assert.ok(mid > 0 && mid < 220, 'recenter started');
    h.strip.dispatch('pointerdown', { pointerId: 11, pointerType: 'touch', isPrimary: true });
    h.settle();
    assert.equal(h.strip.scrollLeft, mid, 'recenter stayed stopped where touched');
  } finally {
    h.cleanup();
  }
});
