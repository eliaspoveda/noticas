import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fieldProblem, passwordMismatch } from '../src/password-field.js';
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
  const password = fakeInput({ name: 'password', type: 'password', value: 'a long enough password', minLength: 15, inPasswordField: true });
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

test('verification copy covers existing accounts and sign-in redirects without enumerating', () => {
  assert.match(phrases.verificationCodeSent('a@example.com'), /already have an account/i);
  assert.match(phrases.verificationCodeFromSignIn('a@example.com'), /resend/i);
  assert.match(phrases.resendCodeWait(30), /30s/);
});

test('choosePassword includes a hidden username field for password managers and bindSignIn guards 429', async () => {
  const selfService = await readFile(new URL('../src/self-service-auth.js', import.meta.url), 'utf8');
  const chooseBody = selfService.slice(selfService.indexOf('function choosePassword'));
  assert.match(chooseBody, /autocomplete="username"/);

  const authJs = await readFile(new URL('../src/auth.js', import.meta.url), 'utf8');
  const bindBody = authJs.slice(authJs.indexOf('function bindSignIn'));
  assert.ok(bindBody.indexOf('submit.disabled = true') < bindBody.indexOf('await createClient()'),
    'submit button is disabled before awaiting createClient()');
  assert.match(bindBody, /error\?\.status === 429/);
});

test('password change proof trigger ignores clearing encrypted_password on email confirmation', async () => {
  const migration = await readFile(
    new URL('../../../supabase/migrations/20261218020000_ignore_password_clear_in_proofs.sql', import.meta.url),
    'utf8',
  );
  assert.match(migration, /coalesce\(new\.encrypted_password,\s*''\)\s*<>\s*''/i);
});
