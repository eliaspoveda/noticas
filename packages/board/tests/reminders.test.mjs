import test from 'node:test';
import assert from 'node:assert/strict';
import { initialState, transition as act, validateState, nextReminder, reminderMoment, isReminder } from '../src/core.js';
import { mergeWorkspace } from '../../core/src/workspace-merge.js';

const at = (date, time = '12:00') => new Date(`${date}T${time}:00`);

function workspaceWithTask(reminder) {
  let state = initialState();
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
