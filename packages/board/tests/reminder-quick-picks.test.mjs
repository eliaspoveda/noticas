import test from 'node:test';
import assert from 'node:assert/strict';
import { quickReminderPicks } from '../src/reminder-format.js';

const picks = (when, weekStart = 1) => quickReminderPicks(new Date(when), weekStart).map(({ label, date, time }) => `${label} ${date} ${time}`);

test('on a weekday afternoon every quick choice is offered', () => {
  // Tuesday 8 December 2026.
  assert.deepEqual(picks('2026-12-08T14:20:00'), [
    'Later today 2026-12-08 17:00',
    'Tomorrow 2026-12-09 09:00',
    'This weekend 2026-12-12 09:00',
    'Next week 2026-12-14 09:00',
  ]);
});

test('Later today is left out once three hours on is 10 pm or later', () => {
  assert.equal(picks('2026-12-08T18:59:00')[0], 'Later today 2026-12-08 21:00');
  assert.equal(picks('2026-12-08T19:00:00')[0], 'Tomorrow 2026-12-09 09:00');
});

test('This weekend is offered on weekdays only, and Next week follows the week start', () => {
  // Saturday 12 December.
  assert.deepEqual(picks('2026-12-12T10:00:00'), ['Later today 2026-12-12 13:00', 'Tomorrow 2026-12-13 09:00', 'Next week 2026-12-14 09:00']);
  assert.deepEqual(picks('2026-12-12T10:00:00', 0), ['Later today 2026-12-12 13:00', 'Tomorrow 2026-12-13 09:00']);
  // Friday night: too late for Later today, and This weekend would be Tomorrow again.
  assert.deepEqual(picks('2026-12-11T23:00:00'), ['Tomorrow 2026-12-12 09:00', 'Next week 2026-12-14 09:00']);
});

test('Next week on the week’s first day is a week on', () => {
  assert.equal(picks('2026-12-14T08:00:00').at(-1), 'Next week 2026-12-21 09:00');
  assert.equal(picks('2026-12-13T08:00:00', 0).at(-1), 'Next week 2026-12-20 09:00');
});
