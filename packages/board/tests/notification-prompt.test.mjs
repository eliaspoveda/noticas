import assert from 'node:assert/strict';
import { test } from 'node:test';
import { initialState, transition as act, reminderMoment } from '../src/core.js';
import { dismissNotificationPrompt, notificationPromptDue } from '../src/reminder-alerts.js';

function withBrowser(permission, run) {
  const store = new Map();
  globalThis.localStorage = {
    getItem: key => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, String(value)),
  };
  globalThis.Notification = { permission };
  try { run(); } finally { delete globalThis.localStorage; delete globalThis.Notification; }
}

function workspace(reminder) {
  let state = initialState();
  const listId = state.categories[0].lists[0].id;
  state = act(state, { type: 'task.add', listId, id: 'task-1', title: 'Water plants' });
  if (reminder) state = act(state, { type: 'task.reminder', listId, taskId: 'task-1', reminder });
  return state;
}

test('a new browser is prompted once for a workspace with upcoming reminders', () => {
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
  for (const permission of ['granted', 'denied']) withBrowser(permission, () => {
    assert.equal(notificationPromptDue({ state: workspace(reminder), owner: 'me', now: before }), false);
  });
});
