import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  TITLE_LIMIT, hasListTitleText, listTabLabel, parseGoogleTasks, searchTasks, stripEmojis,
  transition as act, validateState,
} from '../src/core.js';
import { categoryPanelHTML } from '../src/view.js';
import { blankStarter } from './fixtures.mjs';

const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');

test('tasks, subtasks, and notes accept emojis in titles and details', () => {
  let state = blankStarter();
  const categoryId = state.categories[0].id;
  const listId = state.categories[0].lists[0].id;

  state = act(state, {
    type: 'task.add',
    categoryId,
    listId,
    id: 't-emoji',
    title: '🛒 Buy milk 🥛',
    details: 'Check expiration date ✅\nGrab oat milk 🌾',
    subtasks: [{ id: 'st-emoji', title: '🍓 Strawberries' }],
  });
  state = act(state, {
    type: 'task.add',
    categoryId,
    listId,
    id: 't-emoji-only',
    title: '🎉',
    details: '🔥',
  });

  state = act(state, { type: 'list.add', categoryId, id: 'notes-1', name: '📝 Notes' });
  state = act(state, {
    type: 'task.add',
    categoryId,
    listId: 'notes-1',
    kind: 'note',
    id: 'n-emoji',
    title: '💡 Ideas',
    details: 'Build a 🚀 app with 👨‍👩‍👧‍👦 support',
  });
  state = act(state, {
    type: 'task.add',
    categoryId,
    listId: 'notes-1',
    kind: 'note',
    id: 'n-emoji-only',
    title: '',
    details: '🌈✨',
  });

  assert.ok(validateState(state));
  const taskList = state.categories[0].lists[0];
  assert.equal(taskList.tasks.find(item => item.id === 't-emoji').title, '🛒 Buy milk 🥛');
  assert.equal(taskList.tasks.find(item => item.id === 'st-emoji').title, '🍓 Strawberries');
  assert.equal(taskList.tasks.find(item => item.id === 't-emoji-only').title, '🎉');

  const notesList = state.categories[0].lists.find(list => list.id === 'notes-1');
  assert.equal(notesList.name, '📝 Notes');
  assert.equal(notesList.tasks.find(item => item.id === 'n-emoji').title, '💡 Ideas');
  assert.equal(notesList.tasks.find(item => item.id === 'n-emoji-only').details, '🌈✨');

  const hits = searchTasks(state, '🛒 Buy');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].task.id, 't-emoji');
});

test('converting a long untitled note with emojis to a task does not split a surrogate pair', () => {
  let state = blankStarter();
  const categoryId = state.categories[0].id;
  state = act(state, { type: 'list.add', categoryId, id: 'notes-long', name: 'Notes' });
  const details = `${'a'.repeat(TITLE_LIMIT - 1)}😀tail`;
  state = act(state, { type: 'task.add', categoryId, listId: 'notes-long', id: 'n-long', kind: 'note', title: '', details });
  state = act(state, { type: 'task.kind', categoryId, listId: 'notes-long', taskId: 'n-long', kind: 'task' });

  const converted = state.categories[0].lists.find(list => list.id === 'notes-long').tasks[0];
  assert.ok(converted.title.length <= TITLE_LIMIT);
  assert.equal(converted.title, 'a'.repeat(TITLE_LIMIT - 1));
  assert.equal(converted.details, '😀tail');
  assert.equal(converted.kind, undefined);
  assert.ok(validateState(state));
});

test('list titles allow emojis when paired with at least one non-emoji character, and reject emoji-only titles', () => {
  let state = blankStarter();
  const categoryId = state.categories[0].id;
  const listId = state.categories[0].lists[0].id;

  for (const valid of ['🛒 Groceries', '🏠 Home ✨', '👨‍👩‍👧‍👦 Family', '🇪🇸 España', '1️⃣ First', '🛒 A', '📚 本']) {
    state = act(state, { type: 'list.rename', categoryId, listId, name: valid });
    assert.equal(state.categories[0].lists[0].name, valid);
    assert.ok(hasListTitleText(valid));
  }

  for (const invalid of ['🛒', '🛒  🎉', '👨‍👩‍👧‍👦', '🇪🇸', '1️⃣', '❤️', '\uFE0F\u200D']) {
    assert.equal(hasListTitleText(invalid), false);
    assert.throws(() => act(state, { type: 'list.add', categoryId, name: invalid }), /besides emojis/i);
    assert.throws(() => act(state, { type: 'list.rename', categoryId, listId, name: invalid }), /besides emojis/i);
  }
});

test('stripEmojis removes emoji sequences while listTabLabel keeps emojis', () => {
  const cases = [
    ['🛒 Groceries', 'Groceries'],
    ['🏠🧹 Chores ✨', 'Chores'],
    ['Buy 🛒 milk', 'Buy milk'],
    ['🛒Groceries', 'Groceries'],
    ['👨‍👩‍👧‍👦 Family', 'Family'],
    ['👩‍💻 Dev', 'Dev'],
    ['🏳️‍🌈 Pride', 'Pride'],
    ['👍🏽 Good', 'Good'],
    ['🇪🇸 España', 'España'],
    ['🏴󠁧󠁢󠁳󠁣󠁴󠁿 Scotland', 'Scotland'],
    ['1️⃣ First', 'First'],
    ['#️⃣ Tags', 'Tags'],
    ['❤️ Love', 'Love'],
    ['❤ Love', 'Love'],
    ['☀️ Summer', 'Summer'],
    ['Acme™', 'Acme™'],
    ['©️ Brand', 'Brand'],
    ['To do', 'To do'],
  ];
  for (const [input, expected] of cases) {
    assert.equal(stripEmojis(input), expected);
    assert.equal(listTabLabel(input), input.trim());
  }
  assert.equal(stripEmojis('🛒 🎉'), '');
  assert.equal(listTabLabel('  🛒 Groceries  '), '🛒 Groceries');
  assert.equal(listTabLabel('🛒'), '🛒');
});

test('mobile list tabs show emojis just like the list header', () => {
  const category = {
    id: 'cat-1',
    name: 'Personal',
    lists: [
      { id: 'list-1', name: '🛒 Groceries', tasks: [] },
      { id: 'list-2', name: '🏠 Home ✨', tasks: [] },
      { id: 'list-3', name: 'Work', tasks: [] },
    ],
  };
  const html = categoryPanelHTML(category, new Map());

  assert.match(html, /data-id="list-1"[^>]*><span class="list-tab-name">🛒 Groceries<\/span>/);
  assert.match(html, /data-id="list-2"[^>]*><span class="list-tab-name">🏠 Home ✨<\/span>/);
  assert.match(html, /data-id="list-3"[^>]*><span class="list-tab-name">Work<\/span>/);

  assert.match(html, /class="list-title-drag"[^>]*>🛒 Groceries<\/button>/);
  assert.match(html, /class="list-title-drag"[^>]*>🏠 Home ✨<\/button>/);
  assert.match(html, /aria-label="🛒 Groceries"/);
});

test('Google Tasks import keeps a valid non-emoji fallback for emoji-only list titles', () => {
  const lists = parseGoogleTasks(JSON.stringify({
    items: [
      { title: '🛒', items: [] },
      { title: '🛒 Groceries', items: [] },
    ],
  }));
  assert.equal(lists[0].name, '🛒 Untitled list');
  assert.ok(hasListTitleText(lists[0].name));
  assert.equal(lists[1].name, '🛒 Groceries');
});

test('styles.css includes color emoji fallback fonts', () => {
  assert.match(css, /--font:[^;]*Apple Color Emoji[^;]*Segoe UI Emoji[^;]*Noto Color Emoji/);
});
