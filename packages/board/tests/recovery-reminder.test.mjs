import assert from 'node:assert/strict';
import { test } from 'node:test';
import { recoveryReminderDelay, recoveryReminderDue } from '../src/recovery-reminder.js';

test('the recovery code reminder waits a week and stays dismissed', () => {
  const createdAt = '2026-11-01T10:00:00Z';
  const created = Date.parse(createdAt);
  assert.equal(recoveryReminderDue({ createdAt, now: created + recoveryReminderDelay - 1 }), false);
  assert.equal(recoveryReminderDue({ createdAt, now: created + recoveryReminderDelay }), true);
  assert.equal(recoveryReminderDue({ createdAt, now: created + 30 * recoveryReminderDelay, dismissed: true }), false);
  assert.equal(recoveryReminderDue({ createdAt: undefined, now: created + recoveryReminderDelay }), false);
  assert.equal(recoveryReminderDue({ createdAt: 'not a date', now: created + recoveryReminderDelay }), false);
});
