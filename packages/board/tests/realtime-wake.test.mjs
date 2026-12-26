import test from 'node:test';
import assert from 'node:assert/strict';
import { createRealtimeWake } from '../src/core.js';

function fakeClient() {
  const channels = [];
  const active = [];
  const removed = [];
  let disconnects = 0;
  return {
    channels,
    removed,
    get disconnects() { return disconnects; },
    realtime: {
      disconnect() { disconnects++; },
    },
    getChannels() { return active; },
    channel(name) {
      const listeners = [];
      let statusHandler = null;
      const ch = {
        name,
        listeners,
        on(type, filter, cb) {
          listeners.push({ type, filter, cb });
          return ch;
        },
        subscribe(cb) {
          statusHandler = cb;
          return ch;
        },
        emitStatus(status) {
          statusHandler?.(status);
        },
        emitTable(table, payload) {
          for (const listener of listeners) {
            if (listener.filter.table === table) listener.cb(payload);
          }
        },
      };
      channels.push(ch);
      active.push(ch);
      return ch;
    },
    removeChannel(ch) {
      removed.push(ch);
      const idx = active.indexOf(ch);
      if (idx >= 0) active.splice(idx, 1);
    },
  };
}

test('realtime wake triggers sync on remote changes and ignores echoes of the local synced revision', () => {
  const client = fakeClient();
  const wakes = [];
  const states = [];
  let hidden = false;
  const syncedRevision = 'rev-local';

  const wake = createRealtimeWake({
    client,
    owner: 'user-1',
    wake: delay => wakes.push(delay),
    syncedRevision: () => syncedRevision,
    isHidden: () => hidden,
    onConnectedChange: connected => states.push(connected),
    debounceMs: 120,
  });

  wake.start();
  assert.equal(client.channels.length, 1);
  const ch = client.channels[0];
  assert.equal(ch.name, 'noticas-sync-user-1');
  assert.deepEqual(ch.listeners.map(l => l.filter.table), [
    'noticas_workspaces',
    'noticas_shared_categories',
    'noticas_shared_lists',
  ]);
  assert.deepEqual(ch.listeners.map(l => l.filter.select), [
    ['user_id', 'revision'],
    ['id', 'revision', 'rotation_due'],
    ['id', 'revision', 'rotation_due', 'deleted_at'],
  ]);

  ch.emitStatus('SUBSCRIBED');
  assert.equal(wake.connected, true);
  assert.deepEqual(states, [true]);

  // Echo of our own revision is ignored.
  ch.emitTable('noticas_workspaces', { new: { revision: 'rev-local' } });
  assert.deepEqual(wakes, []);

  // Another device's workspace revision wakes sync.
  ch.emitTable('noticas_workspaces', { new: { revision: 'rev-remote' } });
  assert.deepEqual(wakes, [120]);

  // Shared category and shared list changes wake sync.
  ch.emitTable('noticas_shared_categories', { new: { revision: 'cat-2' } });
  ch.emitTable('noticas_shared_lists', { new: { revision: 'list-2' } });
  assert.deepEqual(wakes, [120, 120, 120]);

  // Hiding the tab disconnects the channel, closes the underlying socket, and clears connected state.
  hidden = true;
  wake.setVisible(false);
  assert.equal(wake.connected, false);
  assert.equal(client.removed.length, 1);
  assert.equal(client.disconnects, 1);
  assert.deepEqual(states, [true, false]);

  // Becoming visible again reconnects cleanly.
  hidden = false;
  wake.setVisible(true);
  assert.equal(client.channels.length, 2);
  client.channels[1].emitStatus('SUBSCRIBED');
  assert.equal(wake.connected, true);

  // Stop disconnects and prevents future reconnects.
  wake.stop();
  assert.equal(wake.connected, false);
  assert.equal(client.removed.length, 2);
  assert.equal(client.disconnects, 2);
  wake.setVisible(true);
  assert.equal(client.channels.length, 2);
});

test('async removeChannel/disconnect rejections are swallowed and rapid toggles do not tear down the new channel', async () => {
  const client = fakeClient();
  let releaseRemove;
  const removeHold = new Promise(resolve => { releaseRemove = resolve; });
  const originalRemove = client.removeChannel.bind(client);
  let call = 0;
  client.removeChannel = ch => {
    call += 1;
    originalRemove(ch);
    if (call === 1) {
      return removeHold.then(() => Promise.reject(new Error('remove failed')));
    }
    return Promise.reject(new Error('remove failed'));
  };
  const originalDisconnect = client.realtime.disconnect.bind(client.realtime);
  client.realtime.disconnect = () => {
    originalDisconnect();
    return Promise.reject(new Error('disconnect failed'));
  };

  let hidden = false;
  const wake = createRealtimeWake({
    client, owner: 'user-2', wake() {}, syncedRevision: () => null, isHidden: () => hidden,
  });
  wake.start();
  assert.equal(client.channels.length, 1);

  hidden = true;
  wake.setVisible(false);
  hidden = false;
  wake.setVisible(true);
  releaseRemove();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(client.channels.length, 2, 'reconnects after in-flight disconnect settles');
  assert.equal(client.disconnects, 0, 'does not disconnect the socket after becoming visible again');

  wake.stop();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(client.disconnects, 1);
});

test('shared list and category echoes are suppressed while real updates and metadata flags still wake', () => {
  const client = fakeClient();
  const wakes = [];
  const syncedLists = new Map([['list-1', 'rev-list-1']]);
  const syncedCategories = new Map([['cat-1', 'rev-cat-1']]);

  const wake = createRealtimeWake({
    client,
    owner: 'user-3',
    wake: delay => wakes.push(delay),
    syncedRevision: () => 'rev-ws-1',
    syncedSharedRevision: (table, id) => {
      if (table === 'noticas_shared_lists') return syncedLists.get(id) ?? null;
      if (table === 'noticas_shared_categories') return syncedCategories.get(id) ?? null;
      return null;
    },
    debounceMs: 150,
  });

  wake.start();
  const ch = client.channels[0];

  // Metadata-only echoes (no ciphertext or generation) are suppressed.
  ch.emitTable('noticas_workspaces', { new: { user_id: 'user-3', revision: 'rev-ws-1' } });
  ch.emitTable('noticas_shared_categories', { new: { id: 'cat-1', owner_id: 'user-3', epoch: 1, revision: 'rev-cat-1', rotation_due: false } });
  ch.emitTable('noticas_shared_lists', { new: { id: 'list-1', owner_id: 'user-3', epoch: 1, revision: 'rev-list-1', rotation_due: false, category_id: 'cat-1', deleted_at: null } });
  assert.deepEqual(wakes, []);

  // 30-list category rotation echo burst produces zero redundant wakes.
  syncedCategories.set('cat-rot', 'rev-cat-rot');
  ch.emitTable('noticas_shared_categories', { new: { id: 'cat-rot', owner_id: 'user-3', epoch: 2, revision: 'rev-cat-rot', rotation_due: false } });
  for (let i = 0; i < 30; i++) {
    const id = `rot-list-${i}`;
    const rev = `rev-rot-${i}`;
    syncedLists.set(id, rev);
    ch.emitTable('noticas_shared_lists', { new: { id, owner_id: 'user-3', epoch: 2, revision: rev, rotation_due: false, category_id: 'cat-rot', deleted_at: null } });
  }
  assert.deepEqual(wakes, []);

  // Real remote updates (different revision or unknown id) still wake.
  ch.emitTable('noticas_shared_categories', { new: { id: 'cat-1', owner_id: 'user-3', epoch: 1, revision: 'rev-cat-remote', rotation_due: false } });
  ch.emitTable('noticas_shared_lists', { new: { id: 'list-1', owner_id: 'user-3', epoch: 1, revision: 'rev-list-remote', rotation_due: false, category_id: 'cat-1', deleted_at: null } });
  ch.emitTable('noticas_shared_lists', { new: { id: 'list-unknown', owner_id: 'user-3', epoch: 1, revision: 'rev-list-x', rotation_due: false, category_id: null, deleted_at: null } });
  assert.deepEqual(wakes, [150, 150, 150]);

  // Metadata-only changes without revision bump (soft-delete, rotation_due, hard DELETE) still wake.
  ch.emitTable('noticas_shared_lists', { new: { id: 'list-1', owner_id: 'user-3', epoch: 1, revision: 'rev-list-1', rotation_due: false, category_id: 'cat-1', deleted_at: '2026-12-26T00:00:00Z' } });
  ch.emitTable('noticas_shared_categories', { new: { id: 'cat-1', owner_id: 'user-3', epoch: 1, revision: 'rev-cat-1', rotation_due: true } });
  ch.emitTable('noticas_shared_lists', { eventType: 'DELETE', new: { id: 'list-1', revision: 'rev-list-1' }, old: { id: 'list-1' } });
  assert.deepEqual(wakes, [150, 150, 150, 150, 150, 150]);

  // Dropped WS status transitions update connected state and still wake on remote update after reconnect.
  const client3 = fakeClient();
  const wakes3 = [];
  const states3 = [];
  const wake3 = createRealtimeWake({
    client: client3,
    owner: 'user-5',
    wake: delay => wakes3.push(delay),
    syncedRevision: () => null,
    onConnectedChange: connected => states3.push(connected),
    debounceMs: 150,
  });
  wake3.start();
  client3.channels[0].emitStatus('SUBSCRIBED');
  client3.channels[0].emitStatus('CHANNEL_ERROR');
  client3.channels[0].emitStatus('SUBSCRIBED');
  client3.channels[0].emitTable('noticas_shared_lists', { new: { id: 'list-after-reconnect', revision: 'rev-after' } });
  assert.deepEqual(states3, [true, false, true]);
  assert.deepEqual(wakes3, [150]);
  wake3.stop();
  wake.stop();
});
