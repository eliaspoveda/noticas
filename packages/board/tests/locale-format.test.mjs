import assert from 'node:assert/strict';
import test from 'node:test';
import { clockTime, languageTimeFormat, timeFormatChoices, zoneTimeFormat } from '../src/time-format.js';
import { languageWeekStart, zoneWeekStart } from '../src/week-start.js';

test('the time zone picks the week start, so US English in London still starts on Monday', () => {
  assert.equal(zoneWeekStart('Europe/London'), 1);
  assert.equal(zoneWeekStart('Europe/Madrid'), 1);
  assert.equal(zoneWeekStart('America/New_York'), 0);
  assert.equal(zoneWeekStart('America/Sao_Paulo'), 0);
  assert.equal(zoneWeekStart('Asia/Tokyo'), 0);
  assert.equal(zoneWeekStart('Asia/Dubai'), 1);
  assert.equal(zoneWeekStart('Africa/Cairo'), 6);
  assert.equal(zoneWeekStart('Indian/Maldives'), 5);
});

test('old zone names that some browsers report are covered', () => {
  assert.equal(zoneWeekStart('Asia/Calcutta'), 0);
  assert.equal(zoneWeekStart('US/Pacific'), 0);
  assert.equal(zoneWeekStart('Canada/Eastern'), 0);
});

test('zones that name no country leave the week start choice to the language', () => {
  for (const zone of [undefined, '', 'UTC', 'Etc/GMT+5', 'Antarctica/Troll']) assert.equal(zoneWeekStart(zone), null, zone);
  assert.equal(languageWeekStart('en-GB'), 1);
  assert.equal(languageWeekStart('en-US'), 0);
  assert.equal(languageWeekStart('not a tag'), null);
});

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

test('the time zone picks the clock, so US English in London still reads 24 hours', () => {
  assert.equal(zoneTimeFormat('Europe/London'), '24h');
  assert.equal(zoneTimeFormat('Europe/Madrid'), '24h');
  assert.equal(zoneTimeFormat('America/Sao_Paulo'), '24h');
  assert.equal(zoneTimeFormat('America/New_York'), '12h');
  assert.equal(zoneTimeFormat('Australia/Sydney'), '12h');
  assert.equal(zoneTimeFormat('Asia/Kolkata'), '12h');
  assert.equal(zoneTimeFormat('Asia/Calcutta'), '12h');
  assert.equal(zoneTimeFormat('US/Pacific'), '12h');
});

test('zones that name no country leave the clock to the language', () => {
  for (const zone of [undefined, '', 'UTC', 'Etc/GMT+5']) assert.equal(zoneTimeFormat(zone), null, zone);
  assert.equal(languageTimeFormat('not a tag'), null);
});

test('24 hours comes first, under Monday in Settings', () => {
  assert.deepEqual(timeFormatChoices, ['24h', '12h']);
});
