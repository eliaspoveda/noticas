import test from 'node:test';
import assert from 'node:assert/strict';
import { clockTime, languageTimeFormat } from '../src/time-format.js';

test('reminder times read on a 12-hour or 24-hour clock', () => {
  assert.equal(clockTime('00:05', '12h'), '12:05 AM');
  assert.equal(clockTime('09:30', '12h'), '9:30 AM');
  assert.equal(clockTime('12:00', '12h'), '12:00 PM');
  assert.equal(clockTime('21:30', '12h'), '9:30 PM');
  assert.equal(clockTime('09:30', '24h'), '09:30');
  assert.equal(clockTime('21:30', '24h'), '21:30');
});

test('the clock follows the language region until someone picks one', () => {
  assert.equal(languageTimeFormat('en-US'), '12h');
  assert.equal(languageTimeFormat('en-GB'), '24h');
  assert.equal(languageTimeFormat('de-DE'), '24h');
});
