import assert from 'node:assert/strict';
import { test } from 'node:test';
import { takeReminderActions } from '../src/reminder-alerts.js';

// Cache Storage as two tabs share it: deleting an entry succeeds for only one of them.
function sharedCache(entries) {
  const store = new Map(entries.map(action => [`https://noticas.test/reminder-actions/${action.key}`, JSON.stringify(action)]));
  const cache = {
    keys: async () => [...store.keys()],
    match: async url => (store.has(url) ? new Response(store.get(url)) : undefined),
    delete: async url => store.delete(url),
    put: async (url, response) => { store.set(url, await response.text()); },
  };
  return { store, caches: { has: async () => true, open: async () => cache } };
}

test('a tab takes each press on a reminder once, and one it could not apply goes back for the next try', async t => {
  const { store, caches } = sharedCache([{ key: 'a', type: 'done' }, { key: 'b', type: 'later' }]);
  globalThis.caches = /** @type {any} */ (caches);
  t.after(() => { delete globalThis.caches; });
  const applied = [];
  // The first try can apply only 'a', as while an edit stays open; the next takes 'b' and nothing else.
  await Promise.all([
    takeReminderActions(actions => { applied.push(...actions.map(action => action.key)); return ['a']; }),
    takeReminderActions(actions => { applied.push(...actions.map(action => `again-${action.key}`)); return actions.map(action => action.key); }),
  ]);
  assert.deepEqual(applied, ['a', 'b', 'again-b']);
  assert.equal(store.size, 0);
});
