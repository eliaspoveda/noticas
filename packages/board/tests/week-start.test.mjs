import assert from 'node:assert/strict';
import test from 'node:test';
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

test('zones that name no country leave the choice to the language', () => {
  for (const zone of [undefined, '', 'UTC', 'Etc/GMT+5', 'Antarctica/Troll']) assert.equal(zoneWeekStart(zone), null, zone);
  assert.equal(languageWeekStart('en-GB'), 1);
  assert.equal(languageWeekStart('en-US'), 0);
  assert.equal(languageWeekStart('not a tag'), null);
});
