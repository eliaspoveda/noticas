import assert from 'node:assert/strict';
import test from 'node:test';

const stored = new Map();
const dataset = {};
let throwOnSet = false;
globalThis.window = {
  localStorage: {
    getItem: key => stored.get(key) ?? null,
    setItem(key, value) {
      if (throwOnSet) throw new Error('quota');
      stored.set(key, String(value));
    },
    removeItem(key) {
      if (throwOnSet) throw new Error('quota');
      stored.delete(key);
    },
  },
};
globalThis.document = {
  documentElement: { dataset },
};

const { applyTopbar, setTopbarHidden, topbarHidden } = await import('../src/topbar.js');
const key = 'noticas.topbar.v1';

test('the top bar starts shown, and unexpected stored values keep it shown', () => {
  stored.clear();
  delete dataset.topbar;
  assert.equal(topbarHidden(), false);
  for (const value of ['', 'shown', 'yes']) {
    stored.set(key, value);
    assert.equal(topbarHidden(), false, value);
  }
  applyTopbar();
  assert.equal(dataset.topbar, undefined);
});

test('hiding the top bar persists the choice and sets the root attribute, and showing it clears both', () => {
  stored.clear();
  delete dataset.topbar;
  assert.equal(setTopbarHidden(true), true);
  assert.equal(stored.get(key), 'hidden');
  assert.equal(topbarHidden(), true);
  assert.equal(dataset.topbar, 'hidden');

  assert.equal(setTopbarHidden(false), true);
  assert.equal(stored.has(key), false);
  assert.equal(topbarHidden(), false);
  assert.equal(dataset.topbar, undefined);
});

test('when storage fails, the choice still applies for the current session and reports false', () => {
  stored.clear();
  delete dataset.topbar;
  throwOnSet = true;
  try {
    assert.equal(setTopbarHidden(true), false);
    assert.equal(topbarHidden(), true);
    assert.equal(dataset.topbar, 'hidden');
    assert.equal(setTopbarHidden(false), false);
    assert.equal(topbarHidden(), false);
    assert.equal(dataset.topbar, undefined);
  } finally {
    throwOnSet = false;
  }
});
