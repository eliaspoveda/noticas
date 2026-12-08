import assert from 'node:assert/strict';
import { test } from 'node:test';
import { completedTasksHTML, listHTML } from '../src/view.js';

const task = (id, done, extra = {}) => ({ id, title: `Task ${id}`, details: '', done, ...extra });
const list = { id: 'l1', name: 'Home', tasks: [
  task('open', false),
  task('older', true, { completedOrder: 1 }),
  task('newer', true, { completedOrder: 2 }),
] };
const completedCards = html => [...html.split('class="completed-task-list">')[1].matchAll(/data-task="([^"]+)"/g)].map(match => match[1]);

test('a closed Completed section draws no cards and says how many it left out', () => {
  const html = listHTML(list, false);
  assert.deepEqual(completedCards(html), []);
  assert.match(html, /<details class="completed-section" data-undrawn="2">/);
  assert.match(html, /class="completed-label">Completed \(2\)</);
  assert.match(html, /data-task="open"/);
});

test('an open Completed section draws its cards, newest first, as completedTasksHTML does on opening', () => {
  const html = listHTML(list, true);
  assert.deepEqual(completedCards(html), ['newer', 'older']);
  assert.match(html, /<details class="completed-section" open>/);
  assert.doesNotMatch(html, /data-undrawn/);
  assert.equal(completedTasksHTML(list), html.split('class="completed-task-list">')[1].split('</div>\n          </details>')[0]);
});

test('a list with nothing completed has no closed cards to draw, open or not', () => {
  const open = { ...list, tasks: [task('open', false)] };
  for (const expanded of [false, true]) {
    const html = listHTML(open, expanded);
    assert.doesNotMatch(html, /data-undrawn/);
    assert.match(html, /<details class="completed-section" >/);
  }
});

test('completed subtasks are drawn under their completed parent', () => {
  const nested = { ...list, tasks: [
    task('parent', true, { completedOrder: 2 }),
    task('child', true, { completedOrder: 1, parentId: 'parent' }),
  ] };
  assert.match(completedTasksHTML(nested), /data-task="child" data-list-id="l1" data-parent-task="parent"/);
  assert.deepEqual(completedCards(listHTML(nested, false)), []);
});
