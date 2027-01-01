import test from 'node:test';
import assert from 'node:assert/strict';
import { transition as act, validateState, nextReminder, reminderMoment, isReminder } from '../src/core.js';
import { formatDay, formatReminder } from '../src/reminder-format.js';
import { takeReminderActions } from '../src/reminder-alerts.js';
import { blankBoard } from './fixtures.mjs';
import { mergeWorkspace } from '../../core/src/workspace-merge.js';

const at = (date, time = '12:00') => new Date(`${date}T${time}:00`);

function workspaceWithTask(reminder) {
  let state = blankBoard();
  const listId = state.categories[0].lists[0].id;
  state = act(state, { type: 'task.add', listId, id: 'task-1', title: 'Water plants' });
  if (reminder) state = act(state, { type: 'task.reminder', listId, taskId: 'task-1', reminder });
  return { state, listId, tasks: () => state.categories[0].lists[0].tasks };
}

test('a reminder is stored on the task and can be cleared', () => {
  const { state, listId } = workspaceWithTask({ date: '2026-11-20', time: '09:30' });
  assert.deepEqual(state.categories[0].lists[0].tasks[0].reminder, { date: '2026-11-20', time: '09:30' });
  assert.ok(validateState(state));
  const cleared = act(state, { type: 'task.reminder', listId, taskId: 'task-1', reminder: null });
  assert.equal(cleared.categories[0].lists[0].tasks[0].reminder, undefined);
});

test('invalid reminders are rejected', () => {
  for (const reminder of [
    { date: '2026-02-30' }, { date: '2026-11-20', time: '24:00' },
    { date: '2026-11-20', repeat: { every: 0, unit: 'day' } },
    { date: '2026-11-20', repeat: { every: 1, unit: 'hour' } },
    { date: '2026-11-20', repeat: { every: 1, unit: 'day', weekdays: [1] } },
    { date: '2026-11-20', repeat: { every: 1, unit: 'week', weekdays: [7] } },
  ]) {
    assert.equal(isReminder(reminder), false, JSON.stringify(reminder));
    const { state, listId } = workspaceWithTask();
    assert.throws(() => act(state, { type: 'task.reminder', listId, taskId: 'task-1', reminder }));
  }
});

test('date-only reminders arrive at 09:00 local time', () => {
  assert.deepEqual(reminderMoment({ date: '2026-11-20' }), at('2026-11-20', '09:00'));
});

test('daily, weekly, monthly and yearly repeats find the next occurrence', () => {
  const now = at('2026-11-20', '08:00');
  const daily = { date: '2026-11-20', time: '09:00', repeat: { every: 1, unit: 'day', start: '2026-11-20' } };
  assert.equal(nextReminder(daily, now).date, '2026-11-21');
  // Completing an overdue task schedules the next occurrence that is still ahead.
  assert.equal(nextReminder({ ...daily, date: '2026-11-10' }, now).date, '2026-11-20');
  assert.equal(nextReminder({ ...daily, date: '2026-11-10' }, at('2026-11-20', '10:00')).date, '2026-11-21');
  const everyThree = { date: '2026-11-20', repeat: { every: 3, unit: 'day', start: '2026-11-20' } };
  assert.equal(nextReminder(everyThree, now).date, '2026-11-23');

  // Mondays and Thursdays every other week, starting Monday 16 November.
  const weekly = { date: '2026-11-16', repeat: { every: 2, unit: 'week', weekdays: [1, 4], start: '2026-11-16' } };
  assert.equal(nextReminder(weekly, at('2026-11-16')).date, '2026-11-19');
  assert.equal(nextReminder({ ...weekly, date: '2026-11-19' }, at('2026-11-19')).date, '2026-11-30');

  const monthly = { date: '2026-01-31', repeat: { every: 1, unit: 'month', start: '2026-01-31' } };
  assert.equal(nextReminder(monthly, at('2026-01-31')).date, '2026-02-28');
  assert.equal(nextReminder({ ...monthly, date: '2026-02-28' }, at('2026-02-28')).date, '2026-03-31');

  const yearly = { date: '2028-02-29', repeat: { every: 1, unit: 'year', start: '2028-02-29' } };
  assert.equal(nextReminder(yearly, at('2028-02-29')).date, '2029-02-28');
});

test('a repeat ends on a date or after a number of occurrences', () => {
  const now = at('2026-11-20', '08:00');
  const until = { date: '2026-11-20', repeat: { every: 1, unit: 'day', start: '2026-11-20', until: '2026-11-21' } };
  assert.equal(nextReminder(until, now).date, '2026-11-21');
  assert.equal(nextReminder({ ...until, date: '2026-11-21' }, at('2026-11-21', '08:00')), null);
  const twice = { date: '2026-11-20', repeat: { every: 1, unit: 'day', start: '2026-11-20', count: 2 } };
  const second = nextReminder(twice, now);
  assert.equal(second.repeat.count, 1);
  assert.equal(nextReminder(second, at('2026-11-21', '08:00')), null);
});

test('completing a repeating task adds the next occurrence and reopening withdraws it', () => {
  const repeat = { every: 1, unit: 'week' };
  const { state, listId } = workspaceWithTask({ date: '2026-11-20', time: '09:00', repeat });
  const withSubtask = act(state, { type: 'task.subtask.add', listId, taskId: 'task-1', id: 'sub-1', title: 'Fill can' });
  const now = at('2026-11-20', '10:00').getTime();
  const done = act(withSubtask, { type: 'task.toggle', listId, taskId: 'task-1', nextId: 'task-2', now });
  const tasks = done.categories[0].lists[0].tasks;
  const next = tasks.find(task => task.id === 'task-2');
  assert.deepEqual(next.reminder, { date: '2026-11-27', time: '09:00', repeat: { every: 1, unit: 'week', start: '2026-11-20' } });
  assert.equal(next.done, false);
  assert.ok(tasks.some(task => task.parentId === 'task-2' && task.title === 'Fill can' && !task.done));
  assert.equal(tasks.find(task => task.id === 'task-1').reminder.next, 'task-2');
  assert.ok(validateState(done));

  const reopened = act(done, { type: 'task.toggle', listId, taskId: 'task-1' });
  const after = reopened.categories[0].lists[0].tasks;
  assert.deepEqual(after.map(task => task.id), ['task-1', 'sub-1']);
  assert.equal(after[0].reminder.next, undefined);
  assert.deepEqual(after[0].reminder.repeat, { every: 1, unit: 'week', start: '2026-11-20' });
});

test('reopening keeps an edited next occurrence and stops the old task repeating', () => {
  const { state, listId } = workspaceWithTask({ date: '2026-11-20', repeat: { every: 1, unit: 'day' } });
  const done = act(state, { type: 'task.toggle', listId, taskId: 'task-1', nextId: 'task-2', now: at('2026-11-20').getTime() });
  const edited = act(done, { type: 'task.edit', listId, taskId: 'task-2', title: 'Water the plants' });
  const reopened = act(edited, { type: 'task.toggle', listId, taskId: 'task-1' });
  const tasks = reopened.categories[0].lists[0].tasks;
  assert.equal(tasks.length, 2);
  assert.equal(tasks.find(task => task.id === 'task-1').reminder.repeat, undefined);
  assert.ok(tasks.find(task => task.id === 'task-2').reminder.repeat);
});

test('reminder edits on two devices merge like other task fields', () => {
  const { state: base, listId } = workspaceWithTask();
  const device = act(base, { type: 'task.reminder', listId, taskId: 'task-1', reminder: { date: '2026-11-21' } });
  const cloud = act(base, { type: 'task.edit', listId, taskId: 'task-1', title: 'Water the plants' });
  const { workspace } = mergeWorkspace(base, device, cloud);
  assert.deepEqual(workspace.categories[0].lists[0].tasks[0], {
    id: 'task-1', title: 'Water the plants', details: '', done: false, reminder: { date: '2026-11-21' },
  });

  const cleared = act(device, { type: 'task.reminder', listId, taskId: 'task-1', reminder: null });
  const { workspace: merged } = mergeWorkspace(device, cleared, device);
  assert.equal(Object.hasOwn(merged.categories[0].lists[0].tasks[0], 'reminder'), false);

  const other = act(base, { type: 'task.reminder', listId, taskId: 'task-1', reminder: { date: '2026-12-01', time: '18:00' } });
  const { issues } = mergeWorkspace(base, device, other);
  assert.equal(issues[0].field, 'Reminder');
  assert.equal(issues[0].cloud, '2026-12-01 18:00');
});

test('Later moves a one-off reminder to the new day and time', () => {
  const { state, listId, tasks } = workspaceWithTask({ date: '2026-12-08', time: '18:00' });
  const later = act(state, { type: 'task.later', listId, taskId: 'task-1', date: '2026-12-08', time: '21:00' });
  assert.deepEqual(later.categories[0].lists[0].tasks[0].reminder, { date: '2026-12-08', time: '21:00' });
  assert.equal(later.version, 1);
  assert.deepEqual(tasks()[0].reminder, { date: '2026-12-08', time: '18:00' });
  assert.throws(() => act(state, { type: 'task.later', listId, taskId: 'task-1', date: '2026-12-08', time: '25:00' }));
});

test('Later puts off one occurrence of a repeating reminder without moving the series', () => {
  const repeat = { every: 1, unit: 'day' };
  const { state, listId } = workspaceWithTask({ date: '2026-12-08', time: '18:00', repeat });
  let later = act(state, { type: 'task.later', listId, taskId: 'task-1', date: '2026-12-09', time: '09:00' });
  const reminder = later.categories[0].lists[0].tasks[0].reminder;
  assert.deepEqual(reminder, { date: '2026-12-09', time: '09:00', repeat: { ...repeat, start: '2026-12-08' }, occurrence: { date: '2026-12-08', time: '18:00' } });
  assert.ok(isReminder(reminder));
  // Older Noticas would carry the later time on through the series, so the workspace asks them to update.
  assert.equal(later.version, 6);
  assert.ok(validateState(later));

  // Putting it off again keeps where it belongs in the series.
  later = act(later, { type: 'task.later', listId, taskId: 'task-1', date: '2026-12-09', time: '12:00' });
  assert.deepEqual(later.categories[0].lists[0].tasks[0].reminder.occurrence, { date: '2026-12-08', time: '18:00' });

  // Completing it the next morning carries on with that evening's occurrence, at the series' own time, and the
  // completed task goes back to where it was in the series.
  const done = act(later, { type: 'task.toggle', listId, taskId: 'task-1', nextId: 'task-2', now: at('2026-12-09', '12:30').getTime() });
  const [next, completed] = ['task-2', 'task-1'].map(id => done.categories[0].lists[0].tasks.find(task => task.id === id));
  assert.deepEqual(next.reminder, { date: '2026-12-09', time: '18:00', repeat: { ...repeat, start: '2026-12-08' } });
  assert.deepEqual(completed.reminder, { date: '2026-12-08', time: '18:00', repeat: { ...repeat, start: '2026-12-08' }, next: 'task-2' });
  assert.equal(done.version, 1);

  // Reopening it straight away puts the series back on it, as it was before Later.
  const reopened = act(done, { type: 'task.toggle', listId, taskId: 'task-1' });
  assert.deepEqual(reopened.categories[0].lists[0].tasks.find(task => task.id === 'task-1').reminder,
    { date: '2026-12-08', time: '18:00', repeat: { ...repeat, start: '2026-12-08' } });

  // Setting the reminder by hand replaces the series' day and time.
  const set = act(later, { type: 'task.reminder', listId, taskId: 'task-1', reminder: later.categories[0].lists[0].tasks[0].reminder });
  assert.equal(set.categories[0].lists[0].tasks[0].reminder.occurrence, undefined);
});

test('a reminder put off without a time keeps the series without one', () => {
  const repeat = { every: 1, unit: 'week' };
  const { state, listId } = workspaceWithTask({ date: '2026-12-08', repeat });
  const later = act(state, { type: 'task.later', listId, taskId: 'task-1', date: '2026-12-08', time: '15:00' });
  assert.deepEqual(later.categories[0].lists[0].tasks[0].reminder.occurrence, { date: '2026-12-08' });
  const next = nextReminder(later.categories[0].lists[0].tasks[0].reminder, at('2026-12-08', '15:30'));
  assert.deepEqual(next, { date: '2026-12-15', repeat: { ...repeat, start: '2026-12-08' } });
});

test('an occurrence is only valid on a repeating reminder and holds a day and maybe a time', () => {
  const repeat = { every: 1, unit: 'day' };
  assert.ok(isReminder({ date: '2026-12-09', time: '09:00', repeat, occurrence: { date: '2026-12-08' } }));
  assert.ok(!isReminder({ date: '2026-12-09', time: '09:00', occurrence: { date: '2026-12-08' } }));
  assert.ok(!isReminder({ date: '2026-12-09', repeat, occurrence: { date: '2026-12-32' } }));
  assert.ok(!isReminder({ date: '2026-12-09', repeat, occurrence: { date: '2026-12-08', time: '9:00' } }));
  assert.ok(!isReminder({ date: '2026-12-09', repeat, occurrence: { date: '2026-12-08', extra: 1 } }));
  assert.ok(!isReminder({ date: '2026-12-09', repeat, occurrence: '2026-12-08' }));
});

test('reminder dates show month and day without the day of the week', () => {
  const now = at('2026-12-13', '12:00');
  assert.equal(formatReminder({ date: '2026-12-13' }, { now }), 'Today');
  assert.equal(formatReminder({ date: '2026-12-14' }, { now }), 'Tomorrow');
  assert.equal(formatReminder({ date: '2026-12-12' }, { now }), 'Yesterday');
  assert.equal(formatReminder({ date: '2026-12-17' }, { now }), formatDay('2026-12-17', { day: 'numeric', month: 'short' }));
  assert.equal(formatReminder({ date: '2026-12-08' }, { now }), formatDay('2026-12-08', { day: 'numeric', month: 'short' }));
  assert.equal(
    formatReminder({ date: '2027-01-05' }, { now }),
    formatDay('2027-01-05', { day: 'numeric', month: 'short', year: 'numeric' }),
  );
});

test('reopening a completed repeating task never deletes a next occurrence whose images, subtasks, or reminder were edited', async () => {
  const { newImage } = await import('../src/core.js');
  const repeat = { every: 1, unit: 'week' };
  const baseNow = at('2026-12-08', '12:00').getTime();
  const base = () => {
    let { state, listId } = workspaceWithTask({ date: '2026-12-08', time: '09:00', repeat });
    state = act(state, { type: 'task.subtask.add', listId, taskId: 'task-1', id: 'sub-1', title: 'Step 1' });
    state = act(state, { type: 'task.toggle', listId, taskId: 'task-1', nextId: 'task-2', now: baseNow });
    const sub2 = state.categories[0].lists[0].tasks.find(t => t.parentId === 'task-2');
    return { state, listId, sub2Id: sub2.id };
  };
  const reopen = (state, listId) => act(state, { type: 'task.toggle', listId, taskId: 'task-1', now: baseNow });
  const has = (state, id) => state.categories[0].lists[0].tasks.some(t => t.id === id);

  // 1. Image attached to next occurrence.
  {
    const { state, listId } = base();
    const withImg = act(state, { type: 'task.images', listId, taskId: 'task-2', images: [newImage(100, 100)] });
    const reopened = reopen(withImg, listId);
    assert.ok(has(reopened, 'task-2'), 'next occurrence with attached image must not be deleted');
    assert.equal(reopened.categories[0].lists[0].tasks.find(t => t.id === 'task-1').reminder.repeat, undefined);
  }
  // 2. New subtask added to next occurrence.
  {
    const { state, listId } = base();
    const withSub = act(state, { type: 'task.subtask.add', listId, taskId: 'task-2', id: 'sub-extra', title: 'Extra step' });
    const reopened = reopen(withSub, listId);
    assert.ok(has(reopened, 'task-2') && has(reopened, 'sub-extra'), 'next occurrence with added subtask must not be deleted');
  }
  // 3. Existing subtask text edited on next occurrence.
  {
    const { state, listId, sub2Id } = base();
    const editedSub = act(state, { type: 'task.edit', listId, taskId: sub2Id, title: 'Step 1 edited', details: '' });
    const reopened = reopen(editedSub, listId);
    assert.ok(has(reopened, 'task-2') && has(reopened, sub2Id), 'next occurrence with edited subtask must not be deleted');
  }
  // 4. Image attached to a subtask of next occurrence.
  {
    const { state, listId, sub2Id } = base();
    const imgSub = act(state, { type: 'task.images', listId, taskId: sub2Id, images: [newImage(100, 100)] });
    const reopened = reopen(imgSub, listId);
    assert.ok(has(reopened, 'task-2') && has(reopened, sub2Id), 'next occurrence with subtask image must not be deleted');
  }
  // 5. Reminder edited, snoozed, or cleared on next occurrence.
  {
    const { state, listId } = base();
    const editedRem = act(state, { type: 'task.reminder', listId, taskId: 'task-2', reminder: { date: '2026-12-22', time: '14:00', repeat } });
    assert.ok(has(reopen(editedRem, listId), 'task-2'), 'next occurrence with edited reminder must not be deleted');
    const snoozed = act(state, { type: 'task.later', listId, taskId: 'task-2', date: '2026-12-16', time: '11:00' });
    assert.ok(has(reopen(snoozed, listId), 'task-2'), 'next occurrence snoozed with Later must not be deleted');
    const cleared = act(state, { type: 'task.reminder', listId, taskId: 'task-2', reminder: null });
    assert.ok(has(reopen(cleared, listId), 'task-2'), 'next occurrence with cleared reminder must not be deleted');
  }
});

test('a tab takes each press on a reminder once, and one it could not apply goes back for the next try', async t => {
  const entries = [{ key: 'a', type: 'done' }, { key: 'b', type: 'later' }];
  const store = new Map(entries.map(action => [`https://noticas.test/reminder-actions/${action.key}`, JSON.stringify(action)]));
  const cache = {
    keys: async () => [...store.keys()],
    match: async url => (store.has(url) ? new Response(store.get(url)) : undefined),
    delete: async url => store.delete(url),
    put: async (url, response) => { store.set(url, await response.text()); },
  };
  globalThis.caches = /** @type {any} */ ({ has: async () => true, open: async () => cache });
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

test('weekly repeat with a future repeat.start still finds its next occurrence', () => {
  const reminder = {
    date: '2026-12-01',
    time: '09:00',
    repeat: { every: 1, unit: 'week', start: '2027-01-15', weekdays: [5] },
  };
  const next = nextReminder(reminder, at('2026-12-01', '10:00'));
  assert.deepEqual(next, {
    date: '2027-01-15',
    time: '09:00',
    repeat: { every: 1, unit: 'week', start: '2027-01-15', weekdays: [5] },
  });
});

test('reminder alerts refresh due state when the local timezone offset changes while a tab is open', async t => {
  const { startReminderAlerts, updateReminderAlerts } = await import('../src/reminder-alerts.js');
  const listeners = { visibility: null, focus: null };
  const origDoc = globalThis.document;
  const origWin = globalThis.window;
  const origOffset = Date.prototype.getTimezoneOffset;
  let fakeOffset = origOffset.call(new Date());
  let dueCalls = 0;

  globalThis.document = /** @type {any} */ ({
    hidden: false,
    addEventListener(type, fn) { if (type === 'visibilitychange') listeners.visibility = fn; },
  });
  globalThis.window = /** @type {any} */ ({
    addEventListener(type, fn) { if (type === 'focus') listeners.focus = fn; },
  });
  Date.prototype.getTimezoneOffset = () => fakeOffset;
  t.after(() => {
    Date.prototype.getTimezoneOffset = origOffset;
    if (origDoc === undefined) delete globalThis.document; else globalThis.document = origDoc;
    if (origWin === undefined) delete globalThis.window; else globalThis.window = origWin;
    updateReminderAlerts({ categories: [] });
  });

  startReminderAlerts({ due: () => { dueCalls += 1; } });
  const { state } = workspaceWithTask({ date: '2099-12-08', time: '09:00' });
  updateReminderAlerts(state);
  const before = dueCalls;

  fakeOffset += 120;
  listeners.focus();
  assert.equal(dueCalls, before + 1);
});
