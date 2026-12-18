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
