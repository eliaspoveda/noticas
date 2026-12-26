import assert from 'node:assert/strict';
import test from 'node:test';
import { hostedAuthFields, placeholderPublishableKey, publishableKeyProblem } from '../auth-assets.mjs';
import { minimumPasswordLength } from '../src/account-keys.js';
import { emailCodeAttributes, fieldProblem, passwordMismatch } from '../src/password-field.js';
import { authUnavailable, emailCodeLifetime, freshPendingCode, remainingResendCooldown } from '../src/self-service-auth.js';
import { copy, phrases } from '../src/text.js';

function fakeInput({ name, type = 'text', value = '', required = true, pattern = '', minLength = -1, autocomplete = '', inPasswordField = false }) {
  const attrs = new Map();
  let focused = false;
  return {
    name, type, value, required, pattern, minLength, autocomplete,
    validity: { typeMismatch: false, patternMismatch: Boolean(pattern) && !new RegExp(`^(?:${pattern})$`).test(value) },
    closest: selector => (selector === '.password-field' && inPasswordField ? {} : null),
    setAttribute: (k, v) => attrs.set(k, v),
    removeAttribute: k => attrs.delete(k),
    getAttribute: k => attrs.get(k) ?? null,
    focus: () => { focused = true; },
    get focused() { return focused; },
  };
}

function fakeForm(fields) {
  const elements = Object.fromEntries(fields.map(field => [field.name, field]));
  return {
    elements,
    querySelectorAll: () => fields,
  };
}

test('passwordMismatch marks and focuses the confirmation field', () => {
  const password = fakeInput({ name: 'password', type: 'password', value: 'a long enough password', inPasswordField: true });
  const passwordConfirm = fakeInput({ name: 'passwordConfirm', type: 'password', value: 'different password', inPasswordField: true });
  assert.equal(passwordMismatch({ password, passwordConfirm }), copy.passwordMismatch);
  assert.equal(passwordConfirm.getAttribute('aria-invalid'), 'true');
  assert.equal(passwordConfirm.focused, true);
});

test('fieldProblem checks confirmation mismatch synchronously and validates trimmed email codes', () => {
  assert.equal(minimumPasswordLength, 12);
  const password = fakeInput({ name: 'password', type: 'password', value: 'twelve chars', minLength: minimumPasswordLength, inPasswordField: true });
  const passwordConfirm = fakeInput({ name: 'passwordConfirm', type: 'password', value: 'short', inPasswordField: true });
  // Simulate HTMLInputElement check for fieldProblem's confirm pairing.
  const OrigHTMLInputElement = globalThis.HTMLInputElement;
  globalThis.HTMLInputElement = Object;
  try {
    assert.equal(fieldProblem(fakeForm([password, passwordConfirm])), copy.passwordMismatch);
    assert.equal(passwordConfirm.focused, true);
  } finally {
    globalThis.HTMLInputElement = OrigHTMLInputElement;
  }

  // A code with surrounding or internal whitespace validates cleanly against its pattern.
  const paddedCode = fakeInput({
    name: 'code', value: ' 1234 5678 ', pattern: '[0-9]{6}([0-9]{2})?', autocomplete: 'one-time-code',
  });
  assert.equal(fieldProblem(fakeForm([paddedCode])), '');

  const badCode = fakeInput({
    name: 'code', value: ' 12345 ', pattern: '[0-9]{6}([0-9]{2})?', autocomplete: 'one-time-code',
  });
  assert.equal(fieldProblem(fakeForm([badCode])), copy.codeInvalid);
});

test('a code field takes the 8-digit codes and the 6-digit ones a server may still send', () => {
  const pattern = new RegExp(`^(?:${/pattern="([^"]+)"/.exec(emailCodeAttributes)[1]})$`);
  const maxLength = Number(/maxlength="(\d+)"/.exec(emailCodeAttributes)[1]);
  assert.equal(maxLength, 8);
  for (const code of ['12345678', '00000000', '123456', '000000']) assert.equal(pattern.test(code), true, code);
  for (const code of ['', '12345', '1234567', '123456789', '1234 5678', '12345a', 'abcdefgh', '١٢٣٤٥٦٧٨', '123456\n']) {
    assert.equal(pattern.test(code), false, JSON.stringify(code));
  }
});

test('a pending email code screen comes back only while its code is valid', () => {
  const sentAt = Date.parse('2026-11-20T10:00:00Z');
  const record = { email: 'new@example.org', type: 'signup', sentAt };
  assert.deepEqual(freshPendingCode(record, sentAt + 60_000), { email: 'new@example.org', type: 'signup', sentAt });
  assert.deepEqual(freshPendingCode({ ...record, type: 'recovery' }, sentAt), { email: 'new@example.org', type: 'recovery', sentAt });
  assert.equal(freshPendingCode(record, sentAt + emailCodeLifetime), null);
  assert.equal(freshPendingCode(record, sentAt - 1), null);
  assert.equal(freshPendingCode({ ...record, type: 'email_change' }, sentAt), null);
  assert.equal(freshPendingCode({ ...record, email: '' }, sentAt), null);
  assert.equal(freshPendingCode({ ...record, password: 'never saved' }, sentAt).password, undefined);
  assert.equal(freshPendingCode(null), null);
  assert.equal(remainingResendCooldown(sentAt, sentAt + 10_000), 20);
  assert.equal(remainingResendCooldown(sentAt, sentAt + 35_000), 0);
  assert.equal(remainingResendCooldown(undefined, sentAt), 0);
});

test('verification copy covers existing accounts and sign-in redirects without enumerating', () => {
  assert.match(phrases.verificationCodeSent('a@example.com'), /a@example\.com/);
  assert.match(copy.verificationCodeHint, /already have an account/i);
  assert.match(phrases.verificationCodeFromSignIn('a@example.com'), /resend/i);
  assert.match(phrases.resendCodeWait(30), /30s/);
  assert.equal(phrases.signUpStep(1, 3), 'Step 1 of 3');
});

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

test('the Android build asks the Supabase project whether it accepts the publishable key', async () => {
  const config = { supabaseUrl: 'https://project.supabase.co', publishableKey: 'sb_publishable_real' };
  const requests = [];
  const answering = status => async (url, { headers }) => {
    requests.push({ url, key: headers.apikey });
    return { ok: status >= 200 && status < 300, status };
  };
  assert.equal(await publishableKeyProblem(config, answering(200)), '');
  assert.deepEqual(requests[0], { url: 'https://project.supabase.co/auth/v1/settings', key: 'sb_publishable_real' });
  assert.match(await publishableKeyProblem(config, answering(401)), /rejected the publishable key/);
  assert.match(await publishableKeyProblem(config, answering(403)), /rejected the publishable key/);
  assert.match(await publishableKeyProblem(config, answering(503)), /answered 503/);
  const unreachable = async () => { throw new TypeError('fetch failed'); };
  assert.match(await publishableKeyProblem(config, unreachable), /Couldn't reach .*fetch failed.*NOTICAS_SKIP_KEY_CHECK=1/);
});
