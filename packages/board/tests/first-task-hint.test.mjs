import assert from 'node:assert/strict';
import { test } from 'node:test';
import { initialState } from '../src/core.js';
import { copy } from '../src/text.js';
import { firstTaskHint, listHTML } from '../src/view.js';

test('empty lists show the first-task hint only until the workspace has a task', () => {
  const empty = initialState();
  const [list] = empty.categories[0].lists;
  assert.equal(firstTaskHint(empty), copy.firstTaskHint);
  assert.match(listHTML(list, false, firstTaskHint(empty)), /class="list-empty-hint"/);

  const withTask = structuredClone(empty);
  withTask.categories.push({ id: 'other', name: 'Other', lists: [{ ...list, id: 'l2', tasks: [{ id: 't1', title: 'Milk', details: '', done: false }] }] });
  assert.equal(firstTaskHint(withTask), '');
  assert.doesNotMatch(listHTML(list, false, firstTaskHint(withTask)), /list-empty-hint/);
});
