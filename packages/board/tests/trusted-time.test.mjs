import test from 'node:test';
import assert from 'node:assert/strict';
import { exampleWorkspace } from './fixtures.mjs';
import { transition } from '../../core/src/model.js';
import { mergeWorkspace } from '../../core/src/workspace-merge.js';
import { readSharedList } from '../../core/src/shared-list.js';
import { followSessionTime, forgetSessionTime, trustedStamp, trustedTime, trustSavedSession, trustSessionToken } from '../../core/src/trusted-time.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 7, 12);
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
// A sign-in token as the server issues one: it ends an hour after the server's time.
const token = (issued, claims = {}) => `${encode({ alg: 'ES256' })}.${encode({ sub: 'someone', iat: issued / 1000, exp: issued / 1000 + 3600, ...claims })}.signature`;
const act = (workspace, type, fields) => transition(workspace, { type, ...fields });
// A workspace with one deletion made yesterday.
const withDeletion = () => act(exampleWorkspace(), 'task.delete', { listId: 'today', taskId: 'draft', now: NOW - DAY });

test.beforeEach(forgetSessionTime);

test('a device whose clock is far ahead of the server keeps the trash when it edits', () => {
  trustSessionToken(token(NOW));
  const edited = act(withDeletion(), 'task.add', { listId: 'today', id: 'new', title: 'New', now: NOW + 40 * DAY });
  assert.deepEqual(edited.trash.map(entry => entry.entity.id), ['draft']);
});

test('a device whose clock is far ahead of the server keeps the trash when it merges', () => {
  trustSessionToken(token(NOW));
  const base = withDeletion();
  const device = act(base, 'task.add', { listId: 'today', id: 'mine', title: 'Mine', now: NOW });
  const cloud = act(base, 'task.add', { listId: 'later', id: 'theirs', title: 'Theirs', now: NOW });
  const { workspace } = mergeWorkspace(base, device, cloud, new Map(), NOW + 40 * DAY);
  assert.deepEqual(workspace.trash.map(entry => entry.entity.id), ['draft']);
});

test('a shared list keeps its deletions on a device whose clock is far ahead', () => {
  trustSessionToken(token(NOW));
  const list = { version: 1, name: 'Shared', tasks: [], trash: [{ kind: 'task', entity: { id: 'gone', title: 'Gone', details: '', done: false }, index: 0, deleted: NOW - DAY }] };
  assert.deepEqual(readSharedList(list, NOW + 40 * DAY).trash.map(entry => entry.entity.id), ['gone']);
});

test('deletions still leave the trash after its days when the server agrees on the time', () => {
  trustSessionToken(token(NOW + 40 * DAY));
  const edited = act(withDeletion(), 'task.add', { listId: 'today', id: 'new', title: 'New', now: NOW + 40 * DAY });
  assert.deepEqual(edited.trash, []);
});

test('a device that has been away from the server counts up to the end of its last token', () => {
  trustSessionToken(token(NOW));
  assert.equal(trustedTime(NOW + 40 * DAY), NOW + 3600 * 1000);
  assert.equal(trustedTime(NOW - DAY), NOW - DAY, 'a clock that is behind is used as it is');
  // Back with the server, it catches up; an older token never takes it back.
  trustSessionToken(token(NOW + 39 * DAY));
  trustSessionToken(token(NOW));
  assert.equal(trustedTime(NOW + 40 * DAY), NOW + 39 * DAY + 3600 * 1000);
});

test('without a token the device has only its own clock', () => {
  for (const nothing of [undefined, null, '', 'not.a.token', `a.${encode({ exp: 'soon' })}.c`, `a.${encode({ exp: -5 })}.c`, `a.${encode({})}.c`]) trustSessionToken(nothing);
  assert.equal(trustedTime(NOW + 40 * DAY), NOW + 40 * DAY);
  const edited = act(withDeletion(), 'task.add', { listId: 'today', id: 'new', title: 'New', now: NOW + 40 * DAY });
  assert.deepEqual(edited.trash, []);
});

test('the time is learned from a saved session and from each session the client is given', () => {
  trustSavedSession('not json');
  trustSavedSession(null);
  assert.equal(trustedTime(NOW + 40 * DAY), NOW + 40 * DAY);
  trustSavedSession(JSON.stringify({ access_token: token(NOW), user: { email: 'ana@example.org' } }));
  assert.equal(trustedTime(NOW + 40 * DAY), NOW + 3600 * 1000);

  let listener;
  followSessionTime({ auth: { onAuthStateChange: callback => { listener = callback; } } });
  listener('SIGNED_OUT', null);
  listener('TOKEN_REFRESHED', { access_token: token(NOW + DAY, { email: 'aña@example.org' }) });
  assert.equal(trustedTime(NOW + 40 * DAY), NOW + DAY + 3600 * 1000);
  // A client without sign-in events, as the tests' servers are, is left alone.
  followSessionTime({});
  followSessionTime(null);
});

test('a device whose clock is behind by >= 30 days stamps new deletions at server time so sync does not expire them', () => {
  trustSessionToken(token(NOW));
  assert.equal(trustedStamp(NOW - 35 * DAY), NOW);
  assert.equal(trustedTime(NOW - 35 * DAY), NOW - 35 * DAY);

  const realDateNow = Date.now;
  Date.now = () => NOW - 35 * DAY;
  try {
    const afterDelete = act(exampleWorkspace(), 'task.delete', { listId: 'today', taskId: 'draft' });
    assert.equal(afterDelete.trash.length, 1);
    assert.ok(afterDelete.trash[0].deleted >= NOW, 'new trash deletion uses server floor');
    // When synced on a device with the real clock at NOW + 1 hour, the deletion is NOT expired.
    Date.now = () => NOW + 3600 * 1000;
    const synced = act(afterDelete, 'task.add', { listId: 'today', id: 'fresh', title: 'Fresh' });
    assert.deepEqual(synced.trash.map(entry => entry.entity.id), ['draft']);
  } finally {
    Date.now = realDateNow;
  }
});
