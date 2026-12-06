import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changesHTML, markChangesSeen, unseenChanges } from '../src/whats-new.js';

function memoryStorage() {
  const items = new Map();
  return { getItem: key => items.get(key) ?? null, setItem: (key, value) => { items.set(key, String(value)); } };
}

test('a device running Noticas for the first time starts with every change seen', () => {
  const storage = memoryStorage();
  const changes = [{ date: '2027-01-10', text: 'Launch' }];
  assert.deepEqual(unseenChanges({ changes, storage }), []);
  assert.deepEqual(unseenChanges({ changes, storage }), []);
});

test('changes added after a device last looked are unseen until marked seen, also later the same day', () => {
  const storage = memoryStorage();
  unseenChanges({ changes: [], storage });
  const launch = { date: '2027-01-10', text: 'Launch' };
  assert.deepEqual(unseenChanges({ changes: [launch], storage }), [launch]);
  markChangesSeen({ changes: [launch], storage });
  assert.deepEqual(unseenChanges({ changes: [launch], storage }), []);
  const sameDay = { date: '2027-01-10', text: 'A fix the same day' };
  const later = { date: '2027-02-01', text: 'Later' };
  assert.deepEqual(unseenChanges({ changes: [sameDay, launch], storage }), [sameDay]);
  assert.deepEqual(unseenChanges({ changes: [later, sameDay, launch], storage }), [later, sameDay]);
  markChangesSeen({ changes: [later, sameDay, launch], storage });
  assert.deepEqual(unseenChanges({ changes: [later, sameDay, launch], storage }), []);
});

test('storage that cannot be read offers nothing', () => {
  const storage = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  assert.deepEqual(unseenChanges({ changes: [{ date: '2027-01-10', text: 'Launch' }], storage }), []);
});

test('the list groups changes by day, escapes them and marks the new ones', () => {
  const a = { date: '2027-02-01', text: 'Tasks <b>move</b>' }, b = { date: '2027-02-01', text: 'Old' }, c = { date: '2027-01-10', text: 'Launch' };
  const html = changesHTML([a, b, c], { fresh: [a], newLabel: 'New' });
  assert.equal(html.match(/<h3>/g).length, 2);
  assert.match(html, /Tasks &lt;b&gt;move&lt;\/b&gt;/);
  assert.equal(html.match(/whats-new-tag/g).length, 1);
});
