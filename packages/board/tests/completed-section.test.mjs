import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COMPLETED_BATCH, completedCards, inlineDoneSubtaskHTML, inlineSubtasksHTML, listHTML } from '../src/view.js';

const task = (id, done, extra = {}) => ({ id, title: `Task ${id}`, details: '', done, ...extra });
const list = { id: 'l1', name: 'Home', tasks: [
  task('open', false),
  task('older', true, { completedOrder: 1 }),
  task('newer', true, { completedOrder: 2 }),
] };
const drawnCards = html => [...html.split('class="completed-task-list">')[1].matchAll(/data-task="([^"]+)"/g)].map(match => match[1]);

test('a closed Completed section draws no cards and says how many it left out', () => {
  const html = listHTML(list, false);
  assert.deepEqual(drawnCards(html), []);
  assert.match(html, /<details class="completed-section" data-undrawn="2">/);
  assert.match(html, /class="completed-more" data-action="completed.more">/);
  assert.match(html, /class="completed-label">Completed tasks \(2\)</);
  assert.match(html, /data-task="open"/);
});

test('an open Completed section draws its cards, newest first, as completedCards does on opening', () => {
  const html = listHTML(list, true);
  assert.deepEqual(drawnCards(html), ['newer', 'older']);
  assert.match(html, /<details class="completed-section" open>/);
  assert.doesNotMatch(html, /data-undrawn/);
  assert.match(html, /class="completed-more" data-action="completed.more" hidden>Show more</);
  const cards = completedCards(list, COMPLETED_BATCH);
  assert.deepEqual([cards.drawn, cards.undrawn], [2, 0]);
  assert.ok(html.includes(`<div class="completed-task-list">${cards.html}</div>`));
});

test('an open Completed section draws its first batch, counts the rest and offers to show more', () => {
  const long = { ...list, tasks: Array.from({ length: COMPLETED_BATCH + 30 }, (_, index) => task(`t${index}`, true, { completedOrder: 1000 - index })) };
  const html = listHTML(long, true);
  assert.equal(drawnCards(html).length, COMPLETED_BATCH);
  assert.equal(drawnCards(html)[0], 't0');
  assert.match(html, /<details class="completed-section" open data-undrawn="30">/);
  assert.match(html, new RegExp(`class="completed-label">Completed tasks \\(${COMPLETED_BATCH + 30}\\)<`));
  assert.match(html, /class="completed-more" data-action="completed.more">Show more</);
  // The app passes how many the section showed before, so a redraw keeps the ones already brought.
  assert.equal(drawnCards(listHTML(long, COMPLETED_BATCH + 10)).length, COMPLETED_BATCH + 10);
  assert.equal(drawnCards(listHTML(long, 5000)).length, COMPLETED_BATCH + 30);
  assert.doesNotMatch(listHTML(long, 5000), /data-undrawn/);
});

test('a batch never parts completed subtasks from their parent', () => {
  const family = { ...list, tasks: [
    task('first', true, { completedOrder: 9 }),
    task('parent', true, { completedOrder: 8 }),
    task('child1', true, { completedOrder: 7, parentId: 'parent' }),
    task('child2', true, { completedOrder: 6, parentId: 'parent' }),
    task('last', true, { completedOrder: 5 }),
  ] };
  assert.deepEqual([completedCards(family, 1).drawn, completedCards(family, 2).drawn, completedCards(family, 3).drawn], [1, 4, 4]);
  assert.deepEqual(completedCards(family, 0), { html: '', drawn: 0, undrawn: 5 });
  assert.equal(completedCards(family, 3).undrawn, 1);
  // Adding to a section that shows the first one draws only the rest.
  const added = completedCards(family, 3, undefined, 1);
  assert.deepEqual([...added.html.matchAll(/data-task="([^"]+)"/g)].map(match => match[1]), ['parent', 'child1', 'child2']);
  assert.deepEqual([added.drawn, added.undrawn], [4, 1]);
});

test('a list with nothing completed has no closed cards to draw, open or not', () => {
  const open = { ...list, tasks: [task('open', false)] };
  for (const expanded of [false, true]) {
    const html = listHTML(open, expanded);
    assert.doesNotMatch(html, /data-undrawn/);
    assert.match(html, /<details class="completed-section">/);
  }
});

test('completed subtasks are drawn under their completed parent', () => {
  const nested = { ...list, tasks: [
    task('parent', true, { completedOrder: 2 }),
    task('child', true, { completedOrder: 1, parentId: 'parent' }),
  ] };
  assert.match(completedCards(nested, COMPLETED_BATCH).html, /data-task="child" data-list-id="l1" data-parent-task="parent"/);
  assert.deepEqual(drawnCards(listHTML(nested, false)), []);
});

test('a task edited in place lists its completed subtasks ticked, below the field for new ones', () => {
  assert.match(inlineSubtasksHTML, /<div class="task-text task-subtask-inputs"><\/div><div class="task-done-subtasks" hidden><\/div>/);
  const html = inlineDoneSubtaskHTML(task('sub', true, { title: 'Pens & <paper>' }));
  assert.match(html, /data-done-subtask="sub"/);
  assert.match(html, /<input type="checkbox" checked aria-label=/);
  assert.doesNotMatch(html, /data-action=/);
  assert.match(html, /<span class="task-field">Pens &amp; &lt;paper&gt;<\/span>/);
});
