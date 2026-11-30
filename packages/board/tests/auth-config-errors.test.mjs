import assert from 'node:assert/strict';
import { test } from 'node:test';
import { authUnavailable } from '../src/self-service-auth.js';
import { hostedAuthFields, placeholderPublishableKey } from '../auth-assets.mjs';

test('a rejected API key reads as sign-in being unavailable, not as a wrong password', () => {
  assert.equal(authUnavailable({ name: 'AuthApiError', status: 401, message: 'Invalid API key' }), true);
  assert.equal(authUnavailable({ name: 'AuthRetryableFetchError', status: 0, message: 'Failed to fetch' }), true);
  assert.equal(authUnavailable({ name: 'AuthApiError', status: 503, message: 'Service Unavailable' }), true);
  assert.equal(authUnavailable({ name: 'AuthApiError', status: 400, code: 'invalid_credentials', message: 'Invalid login credentials' }), false);
  assert.equal(authUnavailable({ name: 'AuthApiError', status: 401, message: 'invalid JWT: token is expired' }), false);
  assert.equal(authUnavailable(null), false);
});

test('the Android build tells placeholder publishable keys apart from real ones', () => {
  for (const key of ['sb_publishable_test_0123456789abcdef', 'sb_publishable_fixture', 'sb_publishable_example',
    'sb_publishable_placeholder', 'sb_publishable_xxxxxxxx', 'sb_publishable_my_fake_key']) {
    assert.ok(hostedAuthFields.publishableKey.test(key), key);
    assert.ok(placeholderPublishableKey.test(key), key);
  }
  for (const key of ['sb_publishable_1IXdS2GHEdHYpt0cuL-2ng_K4SY3xhM', 'sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH',
    'sb_publishable_Testa9Kq2LmPzR8vW1xY3n_Fakeb7Qc']) {
    assert.equal(placeholderPublishableKey.test(key), false, key);
  }
});
