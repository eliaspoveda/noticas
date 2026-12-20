import assert from 'node:assert/strict';
import { sampleBoard } from './fixtures.mjs';
import { test } from 'node:test';
import { reminderMoment, transition as act } from '../src/core.js';
import { recoveryReminderDelay, recoveryReminderDue } from '../src/recovery-reminder.js';
import { dismissNotificationPrompt, notificationPromptDue } from '../src/reminder-alerts.js';
import { changesHTML, markChangesSeen, unseenChanges } from '../src/whats-new.js';

function memoryStorage() {
  const store = new Map();
  return { store, getItem: key => store.get(key) ?? null, setItem: (key, value) => { store.set(key, String(value)); } };
}

const brokenStorage = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };

test('the recovery code reminder waits a week and stays dismissed', () => {
  const createdAt = '2026-11-01T10:00:00Z';
  const created = Date.parse(createdAt);
  assert.equal(recoveryReminderDue({ createdAt, now: created + recoveryReminderDelay - 1 }), false);
  assert.equal(recoveryReminderDue({ createdAt, now: created + recoveryReminderDelay }), true);
  assert.equal(recoveryReminderDue({ createdAt, now: created + 30 * recoveryReminderDelay, dismissed: true }), false);
  assert.equal(recoveryReminderDue({ createdAt: undefined, now: created + recoveryReminderDelay }), false);
  assert.equal(recoveryReminderDue({ createdAt: 'not a date', now: created + recoveryReminderDelay }), false);
});

test('a new browser is prompted once for a workspace with upcoming reminders', () => {
  const withBrowser = (permission, run) => {
    const store = new Map();
    globalThis.localStorage = {
      getItem: key => store.get(key) ?? null,
      setItem: (key, value) => store.set(key, String(value)),
    };
    globalThis.Notification = { permission };
    try { run(); } finally { delete globalThis.localStorage; delete globalThis.Notification; }
  };
  const workspace = reminder => {
    let state = sampleBoard();
    const listId = state.categories[0].lists[0].id;
    state = act(state, { type: 'task.add', listId, id: 'task-1', title: 'Water plants' });
    if (reminder) state = act(state, { type: 'task.reminder', listId, taskId: 'task-1', reminder });
    return state;
  };

  const reminder = { date: '2026-12-01', time: '09:00' };
  const before = reminderMoment(reminder).getTime() - 1;
  withBrowser('default', () => {
    assert.equal(notificationPromptDue({ state: workspace(null), owner: 'me', now: before }), false);
    assert.equal(notificationPromptDue({ state: workspace(reminder), owner: 'me', now: before + 2 }), false);
    assert.equal(notificationPromptDue({ state: workspace(reminder), owner: undefined, now: before }), false);
    assert.equal(notificationPromptDue({ state: workspace(reminder), owner: 'me', now: before }), true);
    dismissNotificationPrompt('me');
    assert.equal(notificationPromptDue({ state: workspace(reminder), owner: 'me', now: before }), false);
  });
  for (const permission of ['granted', 'denied']) {
    withBrowser(permission, () => {
      assert.equal(notificationPromptDue({ state: workspace(reminder), owner: 'me', now: before }), false);
    });
  }
});

let freshSound = 0;
async function withSoundDevice(storage, run) {
  globalThis.window = /** @type {any} */ ({ localStorage: storage });
  try { await run(await import(`../src/sounds.js?device=${++freshSound}`)); } finally { delete globalThis.window; }
}

test('sound is off on a device that has not chosen, and the device is asked once', async () => {
  await withSoundDevice(memoryStorage(), sounds => {
    assert.equal(sounds.soundsEnabled(), false);
    assert.equal(sounds.soundPromptDue(), true);
  });
});

test('turning sound on is kept and settles the question', async () => {
  const device = memoryStorage();
  await withSoundDevice(device, sounds => {
    assert.equal(sounds.setSoundsEnabled(true), true);
    assert.equal(sounds.soundsEnabled(), true);
    assert.equal(sounds.soundPromptDue(), false);
  });
  await withSoundDevice(device, sounds => {
    assert.equal(sounds.soundsEnabled(), true);
    assert.equal(sounds.soundPromptDue(), false);
  });
});

test('keeping sound off is kept and settles the question', async () => {
  const device = memoryStorage();
  await withSoundDevice(device, sounds => {
    sounds.setSoundsEnabled(false);
    assert.equal(sounds.soundsEnabled(), false);
    assert.equal(sounds.soundPromptDue(), false);
  });
  await withSoundDevice(device, sounds => assert.equal(sounds.soundPromptDue(), false));
});

test('without storage the sound question is not asked, and a choice from Settings lasts the session', async () => {
  await withSoundDevice(brokenStorage, sounds => {
    assert.equal(sounds.soundPromptDue(), false);
    assert.equal(sounds.soundsEnabled(), false);
    assert.equal(sounds.setSoundsEnabled(true), false);
    assert.equal(sounds.soundsEnabled(), true);
  });
});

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

test('what’s new offers nothing when storage cannot be read', () => {
  assert.deepEqual(unseenChanges({ changes: [{ date: '2027-01-10', text: 'Launch' }], storage: brokenStorage }), []);
});

test('the what’s new list groups changes by day, escapes them and marks the new ones', () => {
  const a = { date: '2027-02-01', text: 'Tasks <b>move</b>' }, b = { date: '2027-02-01', text: 'Old' }, c = { date: '2027-01-10', text: 'Launch' };
  const html = changesHTML([a, b, c], { fresh: [a], newLabel: 'New' });
  assert.equal(html.match(/<h3>/g).length, 2);
  assert.match(html, /Tasks &lt;b&gt;move&lt;\/b&gt;/);
  assert.equal(html.match(/whats-new-tag/g).length, 1);
});
