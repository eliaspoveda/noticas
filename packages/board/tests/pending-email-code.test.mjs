import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emailCodeLifetime, freshPendingCode } from '../src/self-service-auth.js';

test('a pending email code screen comes back only while its code is valid', () => {
  const sentAt = Date.parse('2026-11-20T10:00:00Z');
  const record = { email: 'new@example.org', type: 'signup', sentAt };
  assert.deepEqual(freshPendingCode(record, sentAt + 60_000), { email: 'new@example.org', type: 'signup' });
  assert.deepEqual(freshPendingCode({ ...record, type: 'recovery' }, sentAt), { email: 'new@example.org', type: 'recovery' });
  assert.equal(freshPendingCode(record, sentAt + emailCodeLifetime), null);
  assert.equal(freshPendingCode(record, sentAt - 1), null);
  assert.equal(freshPendingCode({ ...record, type: 'email_change' }, sentAt), null);
  assert.equal(freshPendingCode({ ...record, email: '' }, sentAt), null);
  assert.equal(freshPendingCode({ ...record, password: 'never saved' }, sentAt).password, undefined);
  assert.equal(freshPendingCode(null), null);
});
