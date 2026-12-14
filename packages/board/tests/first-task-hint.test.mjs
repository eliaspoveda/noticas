import assert from 'node:assert/strict';
import { test } from 'node:test';
import { initialState } from '../src/core.js';
import { blankStarter } from './fixtures.mjs';
import { copy } from '../src/text.js';
import { firstTaskHint, listHTML } from '../src/view.js';

test('a new board holds its starter tasks, so the first-task hint waits until the person has emptied it', () => {
  assert.equal(firstTaskHint(initialState()), '');
});

test('empty lists show the first-task hint until the workspace has a task, then a line naming the list', () => {
  const empty = blankStarter();
  const [list] = empty.categories[0].lists;
  assert.equal(firstTaskHint(empty), copy.firstTaskHint);
  assert.match(listHTML(list, false, firstTaskHint(empty)), /class="list-empty-hint" data-first-task>Nothing here yet/);

  const withTask = structuredClone(empty);
  withTask.categories.push({ id: 'other', name: 'Other', lists: [{ ...list, id: 'l2', tasks: [{ id: 't1', title: 'Milk', details: '', done: false }] }] });
  assert.equal(firstTaskHint(withTask), '');
  const html = listHTML(list, false, firstTaskHint(withTask));
  assert.match(html, /class="list-empty-hint">No tasks or notes in “Tasks” yet\./);
  assert.doesNotMatch(html, /data-first-task/);
});

test('a list with tasks, even only completed ones, shows no empty-list line', () => {
  const [list] = blankStarter().categories[0].lists;
  const done = { ...list, tasks: [{ id: 't1', title: 'Milk', details: '', done: true }] };
  assert.doesNotMatch(listHTML(done, false, ''), /list-empty-hint/);
});
