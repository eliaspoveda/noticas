import test from 'node:test';
import assert from 'node:assert/strict';
import { transition as act } from '../src/core.js';
import { blankStarter } from './fixtures.mjs';
import { shownTrash, trashEntryDetails, trashHTML } from '../src/trash.js';
import { showBullets } from '../src/bullets.js';
import { copy as t } from '../src/text.js';
import { CATEGORY_ICONS } from '../src/category-icons.js';

function workspace() {
  let state = blankStarter();
  const category = state.categories[0];
  const list = category.lists[0];
  state = act(state, { type: 'task.add', categoryId: category.id, listId: list.id, id: 'task-1', title: 'Buy milk',
    subtasks: [{ id: 'task-2', title: 'Oat' }] });
  return { state, category, list };
}

test('Recently deleted names each deletion, where it was and how much it held, newest first', () => {
  let { state, category, list } = workspace();
  state = act(state, { type: 'task.delete', categoryId: category.id, listId: list.id, taskId: 'task-1' });
  state = act(state, { type: 'list.delete', categoryId: category.id, listId: category.lists[1].id });
  const [task, deletedList] = state.trash;
  assert.deepEqual(trashEntryDetails(state, task), {
    kind: t.trashTask, name: 'Buy milk', where: 'Personal › Tasks · 1 subtask', blocked: '',
  });
  assert.deepEqual(trashEntryDetails(state, deletedList), {
    kind: t.trashList, name: 'Shopping List', where: 'Personal · 0 tasks', blocked: '',
  });
  const html = trashHTML(state);
  assert.ok(html.indexOf('Shopping List') < html.indexOf('Buy milk'));
});

test('a deletion whose list is deleted too waits for that list to come back', () => {
  let { state, category, list } = workspace();
  state = act(state, { type: 'task.delete', categoryId: category.id, listId: list.id, taskId: 'task-1' });
  state = act(state, { type: 'list.delete', categoryId: category.id, listId: list.id });
  const task = state.trash[0];
  assert.equal(trashEntryDetails(state, task).blocked, 'Restore “Tasks” first');
  assert.match(trashHTML(state), /data-id="task-1"[^>]*disabled/);
  state = act(state, { type: 'undo', deletedId: list.id });
  assert.equal(trashEntryDetails(state, state.trash[0]).blocked, '');
  state = act(state, { type: 'undo', deletedId: 'task-1' });
  assert.deepEqual(state.categories[0].lists[0].tasks.map(item => item.id), ['task-1', 'task-2']);
  assert.match(trashHTML(state), new RegExp(t.trashEmpty));
});

test('a note shows Markdown list lines with the same bullet the editor writes', () => {
  assert.equal(showBullets('Pack\n- Boots\n  * Socks\n• Hat\n-not a bullet'), 'Pack\n• Boots\n  • Socks\n• Hat\n-not a bullet');
});

test('every word that suggests an icon points at one in the set', () => {
  for (const name of Object.keys(t.categoryIconWords)) assert.ok(CATEGORY_ICONS.includes(name), name);
});

test('a note on the board wraps paragraphs and records multiple blank lines between them', async () => {
  const { noteTextHTML } = await import('../src/view.js');
  assert.equal(
    noteTextHTML('\nPensions\n- Nest\n\n- Widows\n \n\n- Plan <b>\n\n'),
    '<span class="note-paragraph">Pensions\n• Nest</span><span class="note-paragraph">• Widows</span><span class="note-paragraph" style="--blank-lines:2">• Plan &lt;b&gt;</span>'
  );
});

test('a deletion can be deleted forever, with what could only come back into it, or the whole trash at once', () => {
  let { state, category, list } = workspace();
  const other = category.lists[1];
  state = act(state, { type: 'task.add', categoryId: category.id, listId: other.id, id: 'task-3', title: 'Bread' });
  state = act(state, { type: 'task.delete', categoryId: category.id, listId: list.id, taskId: 'task-1' });
  state = act(state, { type: 'task.delete', categoryId: category.id, listId: other.id, taskId: 'task-3' });
  state = act(state, { type: 'list.delete', categoryId: category.id, listId: list.id });
  // Deleting the list forever takes the task that was waiting for it; the other list's task stays.
  state = act(state, { type: 'trash.purge', deletedId: list.id });
  assert.deepEqual(state.trash.map(entry => entry.entity.id), ['task-3']);
  assert.ok(!state.categories[0].lists.some(item => item.id === list.id));
  state = act(state, { type: 'category.delete', categoryId: category.id });
  state = act(state, { type: 'trash.purge' });
  assert.deepEqual(state.trash, []);
});

test('deleting a category forever takes the deletions inside it', () => {
  let { state, category, list } = workspace();
  state = act(state, { type: 'task.delete', categoryId: category.id, listId: list.id, taskId: 'task-1' });
  state = act(state, { type: 'list.delete', categoryId: category.id, listId: category.lists[1].id });
  const kept = act(state, { type: 'task.add', categoryId: category.id, listId: list.id, id: 'kept', title: 'Kept' });
  state = act(kept, { type: 'category.delete', categoryId: category.id });
  state = act(state, { type: 'trash.purge', deletedId: category.id });
  assert.deepEqual(state.trash, []);
});

test('Recently deleted leaves out what was deleted in lists other people own, except a replaced text', () => {
  let { state, category, list } = workspace();
  state = act(state, { type: 'task.delete', categoryId: category.id, listId: list.id, taskId: 'task-1' });
  state.trash[0].shared = 'shared-1';
  assert.ok(trashHTML(state).includes(t.trashEmpty));
  assert.deepEqual(shownTrash(state, new Set()), []);
  const owned = trashHTML(state, new Set(['shared-1']));
  assert.match(owned, /data-action="trash\.purgeAll"/);
  assert.match(owned, /data-action="trash\.purge"/);
  // The notice about a replaced text leads here, and only the list's owner can delete it for good.
  state.trash[0].replaced = { id: 'task-9', field: 'title', at: 1 };
  const replaced = trashHTML(state);
  assert.match(replaced, /data-action="trash\.restore"/);
  assert.doesNotMatch(replaced, /trash\.purge/);
});
