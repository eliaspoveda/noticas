import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sampleBoard } from './fixtures.mjs';
import { test } from 'node:test';
import { initialState, reminderMoment, transition as act } from '../src/core.js';
import { markWelcomeSeen, ownItemCount, WELCOME_MAX_OWN_ITEMS, welcomeDue } from '../src/welcome.js';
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

test('the welcome screen shows on a new account until seen or a few own items are added', () => {
  const owner = 'account-1';
  let state = initialState(owner);
  const listId = state.categories[0].lists[0].id;
  assert.equal(ownItemCount(state, owner), 0);
  assert.equal(welcomeDue({ state, owner, seen: false }), true);
  assert.equal(welcomeDue({ state, owner: '', seen: false }), false);
  assert.equal(welcomeDue({ state, owner, seen: true }), false);

  for (let i = 1; i < WELCOME_MAX_OWN_ITEMS; i++) {
    state = act(state, { type: 'task.add', listId, id: `own-${i}`, title: `Task ${i}` });
    assert.equal(ownItemCount(state, owner), i);
    assert.equal(welcomeDue({ state, owner, seen: false }), true);
  }
  state = act(state, { type: 'task.add', listId, id: `own-${WELCOME_MAX_OWN_ITEMS}`, title: 'Last straw' });
  assert.equal(ownItemCount(state, owner), WELCOME_MAX_OWN_ITEMS);
  assert.equal(welcomeDue({ state, owner, seen: false }), false);

  // Shared lists or shared categories suppress the new-account welcome flow.
  const withSharedList = structuredClone(initialState(owner));
  withSharedList.categories[0].lists[0].sharedId = 'shared-1';
  assert.equal(welcomeDue({ state: withSharedList, owner, seen: false }), false);
  const withSharedCategory = structuredClone(initialState(owner));
  withSharedCategory.categories[0].sharedCategoryId = 'shared-cat-1';
  assert.equal(welcomeDue({ state: withSharedCategory, owner, seen: false }), false);

  // Seeing/skipping persists in storage, and unavailable storage hides the welcome flow.
  const store = new Map();
  globalThis.localStorage = /** @type {any} */ ({
    getItem: key => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, String(value)),
  });
  try {
    assert.equal(welcomeDue({ state: initialState(owner), owner }), true);
    markWelcomeSeen(owner);
    assert.equal(welcomeDue({ state: initialState(owner), owner }), false);
    assert.equal(welcomeDue({ state: initialState('account-2'), owner: 'account-2' }), true);
  } finally {
    delete globalThis.localStorage;
  }

  globalThis.localStorage = /** @type {any} */ (brokenStorage);
  try {
    assert.equal(welcomeDue({ state: initialState(owner), owner }), false);
  } finally {
    delete globalThis.localStorage;
  }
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

test('sound is off by default on a device that has not chosen', async () => {
  await withSoundDevice(memoryStorage(), sounds => {
    assert.equal(sounds.soundsEnabled(), false);
  });
});

test('turning sound on is kept across reloads', async () => {
  const device = memoryStorage();
  await withSoundDevice(device, sounds => {
    assert.equal(sounds.setSoundsEnabled(true), true);
    assert.equal(sounds.soundsEnabled(), true);
  });
  await withSoundDevice(device, sounds => {
    assert.equal(sounds.soundsEnabled(), true);
  });
});

test('turning sound off is kept across reloads', async () => {
  const device = memoryStorage();
  await withSoundDevice(device, sounds => {
    sounds.setSoundsEnabled(false);
    assert.equal(sounds.soundsEnabled(), false);
  });
  await withSoundDevice(device, sounds => assert.equal(sounds.soundsEnabled(), false));
});

test('without storage, a sound choice from Settings lasts the session', async () => {
  await withSoundDevice(brokenStorage, sounds => {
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

test('board shortcuts and welcome display stay mutually exclusive in app.js', () => {
  const src = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  const welcomeSection = src.slice(src.indexOf('welcomeFlow = createWelcomeFlow('), src.indexOf('const tabIsStale'));
  assert.match(welcomeSection, /!taskSearch\.active\(\)/, 'welcomeFlow.canShow blocks while desktop search is active');
  const arrowSection = src.slice(src.indexOf('const canUseBoardArrowKeys ='), src.indexOf('function renderApp('));
  assert.match(arrowSection, /!welcomeFlow\?\.isOpen\(\)/, 'board arrow keys blocked while welcome dialog is open');
  const keydownSection = src.slice(src.indexOf("document.addEventListener('keydown'"), src.indexOf("if (event.key === 'Escape'"));
  assert.match(keydownSection, /!welcomeFlow\?\.isOpen\(\)[\s\S]*runKeyboardUndo/, 'undo/redo blocked while welcome dialog is open');
  assert.match(keydownSection, /key\.toLowerCase\(\) === 'k'[\s\S]*!welcomeFlow\?\.isOpen\(\)/, 'Ctrl+K search blocked while welcome dialog is open');
});
