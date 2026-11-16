import test from 'node:test';
import assert from 'node:assert/strict';
import { RECENT_SIGN_IN_SECONDS, signedInRecently } from '../../../supabase/functions/delete-account/recent-sign-in.ts';

const now = 1_800_000_000;
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const token = claims => `${encode({ alg: 'ES256' })}.${encode({ sub: 'user', ...claims })}.signature`;

test('account deletion accepts a session signed in within the last ten minutes', () => {
  assert.equal(signedInRecently(token({ amr: [{ method: 'password', timestamp: now - 30 }] }), now), true);
  assert.equal(signedInRecently(token({ amr: [{ method: 'otp', timestamp: now - RECENT_SIGN_IN_SECONDS }] }), now), true);
  assert.equal(signedInRecently(token({
    amr: [{ method: 'password', timestamp: now - 86_400 }, { method: 'recovery', timestamp: now - 60 }],
  }), now), true);
});

test('account deletion rejects old, missing, future or malformed sign-in times', () => {
  assert.equal(signedInRecently(token({ amr: [{ method: 'password', timestamp: now - RECENT_SIGN_IN_SECONDS - 1 }] }), now), false);
  assert.equal(signedInRecently(token({}), now), false);
  assert.equal(signedInRecently(token({ amr: 'password' }), now), false);
  assert.equal(signedInRecently(token({ amr: [{ method: 'password', timestamp: String(now) }] }), now), false);
  assert.equal(signedInRecently(token({ amr: [{ method: 'password', timestamp: now + 3600 }] }), now), false);
  assert.equal(signedInRecently('not-a-token', now), false);
  assert.equal(signedInRecently('a.%%%.b', now), false);
});
