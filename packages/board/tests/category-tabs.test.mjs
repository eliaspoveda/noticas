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

const { applyCategoryTabs, categoryTabsPosition, selectCategoryTabs } = await import('../src/category-tabs.js');
const key = 'noticas.category-tabs.v1';

test('category tabs default to top, and unexpected stored values stay top', () => {
  stored.clear();
  delete dataset.categoryTabs;
  assert.equal(categoryTabsPosition(), 'top');
  for (const value of ['', 'top', 'horizontal', 'yes']) {
    stored.set(key, value);
    assert.equal(categoryTabsPosition(), 'top', value);
  }
  applyCategoryTabs();
  assert.equal(dataset.categoryTabs, undefined);
});

test('choosing side persists the choice and sets the root attribute, and choosing top clears both', () => {
  stored.clear();
  delete dataset.categoryTabs;
  assert.equal(selectCategoryTabs('side'), true);
  assert.equal(stored.get(key), 'side');
  assert.equal(categoryTabsPosition(), 'side');
  assert.equal(dataset.categoryTabs, 'side');

  assert.equal(selectCategoryTabs('top'), true);
  assert.equal(stored.has(key), false);
  assert.equal(categoryTabsPosition(), 'top');
  assert.equal(dataset.categoryTabs, undefined);
});

test('when storage fails, the choice still applies for the current session and reports false', () => {
  stored.clear();
  delete dataset.categoryTabs;
  throwOnSet = true;
  try {
    assert.equal(selectCategoryTabs('side'), false);
    assert.equal(categoryTabsPosition(), 'side');
    assert.equal(dataset.categoryTabs, 'side');
    assert.equal(selectCategoryTabs('top'), false);
    assert.equal(categoryTabsPosition(), 'top');
    assert.equal(dataset.categoryTabs, undefined);
  } finally {
    throwOnSet = false;
  }
});
