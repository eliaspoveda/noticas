import test from 'node:test';
import assert from 'node:assert/strict';

function setupEnv({ throwing = false } = {}) {
  const store = new Map();
  const localStorage = {
    getItem: key => {
      if (throwing) throw new Error('denied');
      return store.has(key) ? store.get(key) : null;
    },
    setItem: (key, value) => {
      if (throwing) throw new Error('denied');
      store.set(key, String(value));
    },
    removeItem: key => store.delete(key),
    clear: () => store.clear(),
  };
  const dataset = {};
  globalThis.window = { localStorage };
  globalThis.document = { documentElement: { dataset } };
  return { store, dataset };
}

async function freshModule() {
  return import(`../src/list-width.js?t=${Date.now()}-${Math.random()}`);
}

test('list width defaults to standard and stores choices per category', async () => {
  const { dataset } = setupEnv();
  const { applyCategoryListWidth, listWidthChoice, selectListWidth } = await freshModule();

  assert.equal(listWidthChoice('cat-1'), 'small');
  assert.equal(listWidthChoice('cat-2'), 'small');

  assert.equal(selectListWidth('cat-1', 'normal'), true);
  assert.equal(listWidthChoice('cat-1'), 'normal');
  assert.equal(listWidthChoice('cat-2'), 'small');
  assert.equal(dataset.listWidth, 'normal');

  // Switching to cat-2 applies its own standard width and updates startup's last width.
  assert.equal(applyCategoryListWidth('cat-2'), 'small');
  assert.equal(dataset.listWidth, undefined);
  assert.equal(listWidthChoice(), 'small');

  // Switching back to cat-1 restores wide.
  assert.equal(applyCategoryListWidth('cat-1'), 'normal');
  assert.equal(dataset.listWidth, 'normal');
  assert.equal(listWidthChoice(), 'normal');
});

test('selecting width for an inactive category saves without resizing the active board', async () => {
  const { dataset } = setupEnv();
  const { applyCategoryListWidth, listWidthChoice, selectListWidth } = await freshModule();

  applyCategoryListWidth('cat-1');
  assert.equal(dataset.listWidth, undefined);

  assert.equal(selectListWidth('cat-2', 'normal', { apply: false }), true);
  assert.equal(listWidthChoice('cat-2'), 'normal');
  assert.equal(dataset.listWidth, undefined);
  assert.equal(listWidthChoice(), 'small');

  applyCategoryListWidth('cat-2');
  assert.equal(dataset.listWidth, 'normal');
});

test('legacy global v2 choice is used as fallback until a category sets its own width', async () => {
  const { store, dataset } = setupEnv();
  store.set('noticas.list-width.v2', 'normal');
  const { applyListWidth, listWidthChoice, selectListWidth } = await freshModule();

  assert.equal(listWidthChoice(), 'normal');
  assert.equal(listWidthChoice('cat-1'), 'normal');
  applyListWidth();
  assert.equal(dataset.listWidth, 'normal');

  // Overriding one category to standard leaves other categories falling back to v2.
  selectListWidth('cat-1', 'small');
  assert.equal(listWidthChoice('cat-1'), 'small');
  assert.equal(listWidthChoice('cat-2'), 'normal');
  assert.equal(dataset.listWidth, undefined);
});

test('list width still works for the session when localStorage throws', async () => {
  const { dataset } = setupEnv({ throwing: true });
  const { applyCategoryListWidth, listWidthChoice, selectListWidth } = await freshModule();

  assert.equal(selectListWidth('cat-1', 'normal'), false);
  assert.equal(listWidthChoice('cat-1'), 'normal');
  assert.equal(listWidthChoice('cat-2'), 'small');
  assert.equal(dataset.listWidth, 'normal');

  applyCategoryListWidth('cat-2');
  assert.equal(dataset.listWidth, undefined);
});
