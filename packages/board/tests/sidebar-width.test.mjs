import assert from 'node:assert/strict';
import test from 'node:test';

const stored = new Map();
const properties = new Map();
globalThis.window = {
  innerWidth: 1280,
  localStorage: {
    getItem: key => stored.get(key) ?? null,
    setItem: (key, value) => stored.set(key, String(value)),
    removeItem: key => stored.delete(key),
  },
};
globalThis.document = {
  documentElement: {
    style: {
      setProperty: (name, value) => properties.set(name, value),
      removeProperty: name => properties.delete(name),
    },
  },
};

const { applySidebarWidth, setSidebarWidth, sidebarWidth, sidebarWidths, widestSidebar } = await import('../src/sidebar.js');
const { draggedSidebar, keyedSidebar, shownSidebarWidth } = await import('../src/sidebar-resize.js');
const key = 'noticas.sidebar-width.v1';

test('the sidebar starts at the standard width, and a stored width that is not a number is ignored', () => {
  stored.clear();
  assert.equal(sidebarWidth(), 200);
  for (const value of ['', 'wide', 'NaN']) {
    stored.set(key, value);
    assert.equal(sidebarWidth(), 200, value);
  }
});

test('a stored width outside the range is held to it', () => {
  stored.set(key, '90');
  assert.equal(sidebarWidth(), sidebarWidths.min);
  stored.set(key, '900');
  assert.equal(sidebarWidth(), sidebarWidths.max);
  stored.set(key, '241.6');
  assert.equal(sidebarWidth(), 242);
});

test('a chosen width is kept for the device, and the standard one clears it', () => {
  stored.clear();
  properties.clear();
  assert.equal(setSidebarWidth(260), 260);
  assert.equal(stored.get(key), '260');
  assert.equal(properties.get('--sidebar-chosen-width'), '260px');
  assert.equal(setSidebarWidth(200), 200);
  assert.equal(stored.has(key), false);
  assert.equal(properties.has('--sidebar-chosen-width'), false);
});

test('a width shown while dragging is not kept until the drag ends', () => {
  stored.clear();
  setSidebarWidth(240, { keep: false });
  assert.equal(stored.has(key), false);
  assert.equal(properties.get('--sidebar-chosen-width'), '240px');
  applySidebarWidth();
  assert.equal(properties.has('--sidebar-chosen-width'), false);
});

test('a narrow window holds the sidebar to a third of its width, never below the minimum', () => {
  assert.equal(widestSidebar(1600), 320);
  assert.equal(widestSidebar(780), 260);
  assert.equal(widestSidebar(400), sidebarWidths.min);
  stored.set(key, '300');
  assert.equal(shownSidebarWidth(1600), 300);
  assert.equal(shownSidebarWidth(780), 260);
});

test('the arrow keys move the edge in steps, faster with Shift, and Home and End go to the ends', () => {
  const open = width => ({ width, collapsed: false, widest: 320 });
  assert.deepEqual(keyedSidebar('ArrowRight', open(200)), { collapsed: false, width: 210 });
  assert.deepEqual(keyedSidebar('ArrowLeft', open(200)), { collapsed: false, width: 190 });
  assert.deepEqual(keyedSidebar('ArrowRight', { ...open(200), shift: true }), { collapsed: false, width: 240 });
  assert.deepEqual(keyedSidebar('ArrowRight', open(315)), { collapsed: false, width: 320 });
  assert.deepEqual(keyedSidebar('ArrowLeft', open(145)), { collapsed: false, width: 140 });
  assert.deepEqual(keyedSidebar('Home', open(250)), { collapsed: false, width: 140 });
  assert.deepEqual(keyedSidebar('End', { ...open(200), widest: 260 }), { collapsed: false, width: 260 });
  assert.equal(keyedSidebar('Enter', open(200)), null);
});

test('narrowing the sidebar at its narrowest collapses it, and widening it collapsed opens it at its width', () => {
  assert.deepEqual(keyedSidebar('ArrowLeft', { width: 140, collapsed: false, widest: 320 }), { collapsed: true });
  assert.deepEqual(keyedSidebar('Home', { width: 140, collapsed: false, widest: 320 }), { collapsed: false, width: 140 });
  assert.deepEqual(keyedSidebar('ArrowRight', { width: 260, collapsed: true, widest: 320 }), { collapsed: false, width: 260 });
  assert.equal(keyedSidebar('ArrowLeft', { width: 260, collapsed: true, widest: 320 }), null);
});

test('right to left, the sidebar sits on the right, so the left arrow widens it', () => {
  assert.deepEqual(keyedSidebar('ArrowLeft', { width: 200, collapsed: false, widest: 320, rtl: true }), { collapsed: false, width: 210 });
  assert.deepEqual(keyedSidebar('ArrowRight', { width: 200, collapsed: false, widest: 320, rtl: true }), { collapsed: false, width: 190 });
});

test('a drag holds the edge between the narrowest and widest, and past halfway to collapsed it collapses', () => {
  assert.deepEqual(draggedSidebar(250, 320), { collapsed: false, width: 250 });
  assert.deepEqual(draggedSidebar(400, 320), { collapsed: false, width: 320 });
  assert.deepEqual(draggedSidebar(120, 320), { collapsed: false, width: 140 });
  assert.deepEqual(draggedSidebar(100, 320), { collapsed: false, width: 140 });
  assert.deepEqual(draggedSidebar(99, 320), { collapsed: true });
  assert.deepEqual(draggedSidebar(-50, 320), { collapsed: true });
});
