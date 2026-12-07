import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { emailCodeAttributes } from '../src/password-field.js';
import { copy } from '../src/text.js';

// A browser matches a field's pattern against the whole value.
const pattern = new RegExp(`^(?:${/pattern="([^"]+)"/.exec(emailCodeAttributes)[1]})$`);
const maxLength = Number(/maxlength="(\d+)"/.exec(emailCodeAttributes)[1]);

test('a code field takes the 8-digit codes and the 6-digit ones a server may still send', () => {
  assert.equal(maxLength, 8);
  for (const code of ['12345678', '00000000', '123456', '000000']) assert.equal(pattern.test(code), true, code);
  for (const code of ['', '12345', '1234567', '123456789', '1234 5678', '12345a', 'abcdefgh', '١٢٣٤٥٦٧٨', '123456\n']) {
    assert.equal(pattern.test(code), false, JSON.stringify(code));
  }
});

test('every screen that asks for an emailed code uses that field', async () => {
  for (const file of ['self-service-auth.js', 'credential-settings.js']) {
    const source = await readFile(new URL(`../src/${file}`, import.meta.url), 'utf8');
    assert.match(source, /\$\{emailCodeAttributes\}/, file);
    assert.doesNotMatch(source, /maxlength="6"|\{6\}/, file);
  }
});

test('the wording does not promise a number of digits the server may not send yet', () => {
  for (const text of [copy.emailCode, copy.codeRequired, copy.codeInvalid]) assert.doesNotMatch(text, /\d/);
});
