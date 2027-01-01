import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TRASH_LIMIT, validateState } from '../../../packages/core/src/core.js';
import { exampleWorkspace } from '../../../packages/board/tests/fixtures.mjs';
import { execCli, startSimpleServer } from './http-supabase-mock.mjs';

// Sets up a signed-in native CLI folder seeded with `initialState` and backed by a local HTTP mock server.
async function setupWorkspace(t, initialState = exampleWorkspace()) {
  const cloud = await startSimpleServer(t);
  const folder = mkdtempSync(join(tmpdir(), 'noticas-cmd-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const owner = cloud.user.id;
  writeFileSync(join(folder, 'account.json'), JSON.stringify({
    id: owner, email: cloud.email, secrets: 'file', supabaseUrl: cloud.url,
  }), { mode: 0o600 });
  const rawKey = Buffer.alloc(32, 9);
  writeFileSync(join(folder, 'secrets.json'), JSON.stringify({
    'workspace-key': rawKey.toString('base64url'),
    session: JSON.stringify({ access_token: 'token', user: cloud.user }),
  }), { mode: 0o600 });
  mkdirSync(join(folder, 'workspace'), { recursive: true, mode: 0o700 });
  const kvFile = join(folder, 'workspace', `noticas.account.${owner}.sync.v1`);
  writeFileSync(kvFile, JSON.stringify({
    workspace: initialState, revision: null, generation: 0, pending: null, sent: null,
  }), { mode: 0o600 });

  const run = async (...argv) => {
    const res = await execCli(argv, { folder, url: cloud.url });
    return res;
  };
  const readState = () => {
    const state = JSON.parse(readFileSync(kvFile, 'utf8')).workspace;
    assert.ok(validateState(structuredClone(state)));
    return state;
  };
  return { run, readState, folder, cloud };
}

const titles = (state, listId) => state.categories.flatMap(c => c.lists).find(l => l.id === listId).tasks.map(t => t.title);
const task = (state, id) => state.categories.flatMap(c => c.lists).flatMap(l => l.tasks).find(e => e.id === id);

test('show lists open tasks with their subtasks inside them and counts the completed ones', async t => {
  const { run } = await setupWorkspace(t);
  assert.equal((await run('task', 'add', '--subtask-of', 'draft', 'Outline')).code, 0);
  const shown = (await run('show', 'today')).json;
  assert.equal(shown.tasks.length, 1);
  assert.equal(shown.tasks[0].details, 'Start with the outline');
  assert.deepEqual(shown.tasks[0].subtasks.map(s => s.title), ['Outline']);
  assert.equal(shown.completedCount, 1);
  assert.equal((await run('show', 'today', '--completed')).json.completed[0].title, 'Review the brief');
});

test('long IDs are shown by their first characters and found by them', async t => {
  const state = exampleWorkspace();
  state.categories[0].lists[0].tasks[0].id = '11111111-aaaa-4000-8000-000000000001';
  state.categories[0].lists[1].tasks[0].id = '11111111-aaaa-4000-8000-000000000002';
  const a = await setupWorkspace(t, state);
  const [first] = (await a.run('show', 'today')).json.tasks;
  assert.equal(first.id, '11111111-aaaa-4000-8000-000000000001');

  const state2 = exampleWorkspace();
  state2.categories[0].lists[0].tasks[0].id = '11111111-aaaa-4000-8000-000000000001';
  state2.categories[0].lists[1].tasks[0].id = '22222222-aaaa-4000-8000-000000000002';
  const b = await setupWorkspace(t, state2);
  assert.equal((await b.run('show', 'today')).json.tasks[0].id, '11111111');
  assert.equal((await b.run('show', '1111')).json.title, 'Draft the brief');
  const missing = await b.run('show', 'nothing');
  assert.equal(missing.code, 1);
  assert.match(missing.err, /No category, list, task or note has the ID/);
});

test('the start of an ID that fits two things is refused', async t => {
  const state = exampleWorkspace();
  state.categories[0].lists[0].tasks[0].id = 'abc-1';
  state.categories[0].lists[1].tasks[0].id = 'abc-2';
  const { run } = await setupWorkspace(t, state);
  const res = await run('task', 'done', 'abc');
  assert.equal(res.code, 1);
  assert.match(res.err, /More than one task or note has an ID starting with "abc"/);
});

test('a new task goes to the top unless a place is given', async t => {
  const { run, readState } = await setupWorkspace(t);
  assert.equal((await run('task', 'add', 'today', 'On top')).code, 0);
  assert.equal((await run('task', 'add', 'today', 'At the end', '--last')).code, 0);
  assert.equal((await run('task', 'add', 'today', 'After the draft', '--after', 'draft')).code, 0);
  assert.deepEqual(titles(readState(), 'today').filter(title => title !== 'Review the brief'),
    ['On top', 'Draft the brief', 'After the draft', 'At the end']);
});

test('moving a task after another keeps that task’s subtasks with it', async t => {
  const { run } = await setupWorkspace(t);
  assert.equal((await run('task', 'add', '--subtask-of', 'draft', 'Outline')).code, 0);
  assert.equal((await run('task', 'add', 'today', 'Send it')).code, 0);
  const mover = (await run('task', 'add', 'today', 'Mover')).json.id;
  assert.equal((await run('task', 'move', mover, '--after', 'draft')).code, 0);
  const shown = (await run('show', 'today')).json.tasks;
  assert.deepEqual(shown.map(e => e.title), ['Send it', 'Draft the brief', 'Mover']);
  assert.deepEqual(shown[1].subtasks.map(e => e.title), ['Outline']);
});

test('a task becomes a subtask, moves among its siblings and comes back out', async t => {
  const { run, readState } = await setupWorkspace(t);
  const outline = (await run('task', 'add', '--subtask-of', 'draft', 'Outline')).json.id;
  assert.equal((await run('task', 'move', 'sketch', '--subtask-of', 'draft', '--first')).code, 0);
  let [draft] = (await run('show', 'today')).json.tasks;
  assert.deepEqual(draft.subtasks.map(e => e.title), ['Sketch a direction', 'Outline']);
  assert.equal(task(readState(), 'sketch').parentId, 'draft');

  assert.equal((await run('task', 'move', 'sketch', '--after', outline)).code, 0);
  [draft] = (await run('show', 'today')).json.tasks;
  assert.deepEqual(draft.subtasks.map(e => e.title), ['Outline', 'Sketch a direction']);

  assert.equal((await run('task', 'move', 'sketch', '--after', 'draft')).code, 0);
  assert.deepEqual((await run('show', 'today')).json.tasks.map(e => e.title), ['Draft the brief', 'Sketch a direction']);
  assert.equal(task(readState(), 'sketch').parentId, undefined);
});

test('a task with subtasks cannot become a subtask', async t => {
  const { run } = await setupWorkspace(t);
  assert.equal((await run('task', 'add', '--subtask-of', 'draft', 'Outline')).code, 0);
  const res = await run('task', 'move', 'draft', '--list', 'ideas', '--subtask-of', 'sketch');
  assert.equal(res.code, 1);
  assert.match(res.err, /cannot become a subtask/);
});

test('a task whose subtasks are all completed becomes a subtask, and they go to its new parent', async t => {
  const { run, readState } = await setupWorkspace(t);
  const outline = (await run('task', 'add', '--subtask-of', 'draft', 'Outline')).json.id;
  assert.equal((await run('task', 'done', outline)).code, 0);
  assert.equal((await run('task', 'move', 'draft', '--subtask-of', 'sketch')).code, 0);
  const state = readState();
  assert.equal(task(state, 'draft').parentId, 'sketch');
  const fullOutline = state.categories.flatMap(c => c.lists).flatMap(l => l.tasks).find(e => e.title === 'Outline');
  assert.equal(fullOutline.parentId, 'sketch');
});

test('a task moves to another list with its subtasks', async t => {
  const { run, readState } = await setupWorkspace(t);
  assert.equal((await run('task', 'add', '--subtask-of', 'draft', 'Outline')).code, 0);
  assert.equal((await run('task', 'move', 'draft', '--list', 'ideas', '--last')).code, 0);
  assert.deepEqual(titles(readState(), 'ideas'), ['Sketch a direction', 'Draft the brief', 'Outline']);
});

test('reminders are set with a date, a time and a repeat, and cleared', async t => {
  const { run, readState } = await setupWorkspace(t);
  assert.equal((await run('task', 'remind', 'draft', '2027-03-01', '08:30', '--weekdays', 'mon,thu', '--until', '2027-06-01')).code, 0);
  assert.deepEqual(task(readState(), 'draft').reminder, {
    date: '2027-03-01', time: '08:30', repeat: { every: 1, unit: 'week', start: '2027-03-01', weekdays: [1, 4], until: '2027-06-01' },
  });
  assert.equal((await run('task', 'remind', 'draft', '--clear')).code, 0);
  assert.equal(task(readState(), 'draft').reminder, undefined);
  assert.equal((await run('task', 'add', 'today', 'Pay rent', '--date', '2027-01-01', '--every', '1', '--unit', 'month')).code, 0);
  assert.deepEqual(readState().categories[0].lists[0].tasks[0].reminder, {
    date: '2027-01-01', repeat: { every: 1, unit: 'month', start: '2027-01-01' },
  });
  assert.match((await run('task', 'remind', 'draft', 'tomorrow')).err, /YYYY-MM-DD/);
  assert.match((await run('task', 'remind', 'draft')).err, /--clear/);
});

test('completing and reopening a task', async t => {
  const { run, readState } = await setupWorkspace(t);
  assert.equal((await run('task', 'done', 'draft')).code, 0);
  assert.equal(task(readState(), 'draft').done, true);
  assert.equal((await run('task', 'reopen', 'draft')).code, 0);
  assert.equal(task(readState(), 'draft').done, false);
});

test('a list holds tasks and notes, each marked with its kind', async t => {
  const { run, readState } = await setupWorkspace(t);
  const journal = (await run('list', 'add', 'work', 'Journal')).json.id;
  assert.match((await run('list', 'add', 'work', 'Old', '--notes')).err, /--notes/);
  const note = (await run('note', 'add', journal, '--details', 'A quiet morning')).json.id;
  const errand = (await run('task', 'add', journal, 'Post the letter', '--last')).json.id;
  const shown = (await run('show', journal)).json;
  assert.equal('kind' in shown, false);
  assert.deepEqual(shown.tasks.map(item => item.kind), ['note', 'task']);
  assert.equal(shown.tasks[0].details, 'A quiet morning');
  assert.equal((await run('show', journal, '--brief')).json.tasks[0].name, 'A quiet morning');
  assert.equal((await run('note', 'edit', note, '--title', 'Monday')).code, 0);
  assert.equal((await run('show', note)).json.title, 'Monday');
  assert.equal((await run('show', note)).json.kind, 'note');
  assert.match((await run('task', 'done', note)).err, /Notes cannot be completed/);
  // A note can have a reminder of its own, set as it is added or later.
  const later = (await run('note', 'add', journal, 'Later', '--date', '2027-01-01')).json.id;
  assert.equal((await run('show', later)).json.reminder.date, '2027-01-01');
  assert.equal((await run('note', 'remind', later, '2027-02-01')).code, 0);
  assert.equal((await run('show', later)).json.reminder.date, '2027-02-01');
  assert.equal((await run('note', 'remind', later, '--clear')).code, 0);
  assert.equal((await run('show', later)).json.reminder, undefined);
  assert.match((await run('task', 'add', '--subtask-of', note, 'Inside')).err, /Notes have no subtasks/);
  assert.match((await run('note', 'add', journal, 'Inside', '--subtask-of', errand)).err, /Notes have no subtasks/);
  assert.match((await run('note', 'add')).err, /noticas note add <list>/);
  assert.match((await run('note', 'move', note, '--subtask-of', errand)).err, /Notes have no subtasks/);
  assert.doesNotMatch((await run('note', 'move', note)).err, /--subtask-of/);
  const finished = (await run('task', 'add', journal, 'Finished', '--last')).json.id;
  assert.equal((await run('task', 'done', finished)).code, 0);
  assert.match((await run('note', 'move', note, '--before', finished)).err, /--before takes an open task/);
  const found = (await run('search', 'quiet')).json;
  assert.deepEqual(found.map(match => [match.id, match.kind]), [[note, 'note']]);
  assert.equal((await run('search', 'letter')).json[0].kind, 'task');

  // Turning one into the other, in place.
  assert.equal((await run('task', 'add', '--subtask-of', errand, 'Buy a stamp')).code, 0);
  assert.equal((await run('task', 'remind', errand, '2027-01-01')).code, 0);
  assert.equal((await run('task', 'to-note', errand)).code, 0);
  const items = readState().categories.flatMap(c => c.lists).find(l => l.name === 'Journal').tasks;
  const turned = items.find(item => item.details === 'Post the letter');
  assert.equal(turned.kind, 'note');
  assert.equal(turned.title, '');
  assert.equal(turned.reminder.date, '2027-01-01');
  assert.equal(items.find(item => item.title === 'Buy a stamp').parentId, undefined);
  assert.equal((await run('note', 'edit', note, '--title', '', '--details', 'First line\nSecond line')).code, 0);
  assert.equal((await run('note', 'to-task', note)).code, 0);
  const back = (await run('show', note)).json;
  assert.equal(back.kind, 'task');
  assert.equal(back.title, 'First line');
  assert.equal(back.details, 'Second line');

  // Moving into another list keeps an item's kind.
  const turnedId = (await run('show', journal)).json.tasks.find(item => item.details === 'Post the letter').id;
  assert.equal((await run('note', 'move', turnedId, '--list', 'today')).code, 0);
  assert.equal((await run('show', turnedId)).json.kind, 'note');
});

test('deleting into trash, restoring and trash limit note', async t => {
  const state = exampleWorkspace();
  state.trash = Array.from({ length: TRASH_LIMIT }, (_, i) => ({
    kind: 'task',
    entity: { id: `old-${i}`, title: `Old ${i}`, details: '', done: false },
    index: 0,
    categoryId: 'work',
    listId: 'today',
    deleted: Date.now() - 1000,
  }));
  const { run } = await setupWorkspace(t, state);
  const del = (await run('task', 'delete', 'draft')).json;
  assert.equal(del.deleted, true);
  assert.match(del.note, /removed for good to make room/);
  const trash = (await run('trash')).json;
  assert.equal(trash[0].name, 'Draft the brief');
  assert.equal((await run('restore')).code, 0);
  assert.equal((await run('show', 'draft')).json.title, 'Draft the brief');
});

test('oversized titles/details and invalid reminder options return errors instead of truncating or dropping', async t => {
  const { run, readState } = await setupWorkspace(t);
  const longTitle = 'a'.repeat(1025);
  const longDetails = 'b'.repeat(10001);

  for (const argv of [
    ['task', 'add', 'today', longTitle],
    ['task', 'add', 'today', 'Valid', '--details', longDetails],
    ['task', 'add', '--subtask-of', 'draft', longTitle],
    ['task', 'edit', 'draft', '--title', longTitle],
    ['task', 'edit', 'draft', '--details', longDetails],
    ['task', 'add', 'today', 'Bad every', '--date', '2027-01-01', '--every', '1000'],
    ['task', 'add', 'today', 'Bad count', '--date', '2027-01-01', '--count', '1000'],
    ['task', 'add', 'today', 'Bad weekdays unit', '--date', '2027-01-01', '--unit', 'day', '--weekdays', 'mon'],
    ['task', 'add', 'today', 'Dup weekdays', '--date', '2027-01-01', '--weekdays', 'mon,mon'],
    ['task', 'remind', 'draft', '2027-01-01', '--every', '1000'],
    ['task', 'remind', 'draft', '2027-01-01', '--unit', 'month', '--weekdays', 'mon'],
  ]) {
    const res = await run(...argv);
    assert.equal(res.code, 1, `expected failure for: ${argv.join(' ')}`);
  }

  assert.deepEqual(titles(readState(), 'today'), ['Draft the brief', 'Review the brief']);
  assert.equal(task(readState(), 'draft').reminder, undefined);
});

test('a category is archived and unarchived, and show marks it while it is archived', async t => {
  const { run, readState } = await setupWorkspace(t);
  const [first, second] = readState().categories;
  assert.equal((await run('category', 'archive', second.id)).code, 0);
  let state = readState();
  assert.ok(Number.isSafeInteger(state.categories[1].archivedAt));
  assert.equal(state.version, 9);
  const shown = (await run('show')).json;
  assert.equal(shown.categories[1].archived, true);
  assert.equal(shown.categories[0].archived, undefined);
  // The last category in use stays.
  const refused = await run('category', 'archive', first.id);
  assert.equal(refused.code, 1);
  assert.match(refused.err, /at least one category/);
  assert.equal((await run('category', 'unarchive', second.id)).code, 0);
  state = readState();
  assert.equal(state.categories[1].archivedAt, undefined);
});

test('task add and note add reject --before/--after referencing an item in another list', async t => {
  const { run, readState } = await setupWorkspace(t);
  const beforeToday = titles(readState(), 'today');
  const beforeIdeas = titles(readState(), 'ideas');

  const taskRes = await run('task', 'add', 'today', 'Wrong list', '--before', 'sketch');
  assert.equal(taskRes.code, 1);
  assert.match(taskRes.err, /--before takes another task or note in the list/);

  const noteRes = await run('note', 'add', 'today', 'Wrong note', '--after', 'sketch');
  assert.equal(noteRes.code, 1);
  assert.match(noteRes.err, /--after takes another task or note in the list/);

  assert.deepEqual(titles(readState(), 'today'), beforeToday);
  assert.deepEqual(titles(readState(), 'ideas'), beforeIdeas);
});

test('show --outline returns categories, lists, and counts without tasks or notes', async t => {
  const { run } = await setupWorkspace(t);
  assert.equal((await run('category', 'edit', 'work', '--icon', 'briefcase')).code, 0);
  assert.equal((await run('task', 'add', '--subtask-of', 'draft', 'Secret subtask')).code, 0);
  assert.equal((await run('note', 'add', 'ideas', 'Secret note', '--details', 'Private note body')).code, 0);

  const wsRes = await run('show', '--outline');
  assert.equal(wsRes.code, 0);
  assert.equal(wsRes.out.includes('Draft the brief'), false);
  assert.equal(wsRes.out.includes('Start with the outline'), false);
  assert.equal(wsRes.out.includes('Secret subtask'), false);
  assert.equal(wsRes.out.includes('Secret note'), false);
  assert.equal(wsRes.out.includes('Private note body'), false);

  const [work] = wsRes.json.categories;
  assert.equal(work.id, 'work');
  assert.equal(work.name, 'Work');
  assert.equal(work.icon, 'briefcase');
  const today = work.lists.find(l => l.id === 'today');
  assert.equal('tasks' in today, false);
  assert.equal('completed' in today, false);
  assert.equal(today.taskCount, 2); // draft + subtask
  assert.equal(today.completedCount, 1); // review

  const ideas = work.lists.find(l => l.id === 'ideas');
  assert.equal('tasks' in ideas, false);
  assert.equal(ideas.taskCount, 2); // sketch + note
  assert.equal('completedCount' in ideas, false);

  // Single category outline
  const catRes = await run('show', 'work', '--outline');
  assert.equal(catRes.code, 0);
  assert.equal(catRes.out.includes('Draft the brief'), false);
  assert.equal(catRes.json.id, 'work');
  assert.equal(catRes.json.lists[0].taskCount, 2);
  assert.equal('tasks' in catRes.json.lists[0], false);

  // Single list outline
  const listRes = await run('show', 'today', '--outline');
  assert.equal(listRes.code, 0);
  assert.equal(listRes.out.includes('Draft the brief'), false);
  assert.equal(listRes.json.id, 'today');
  assert.deepEqual(listRes.json.category, { id: 'work', name: 'Work' });
  assert.equal(listRes.json.taskCount, 2);
  assert.equal(listRes.json.completedCount, 1);
  assert.equal('tasks' in listRes.json, false);

  // Combined with --brief and --completed stays outline-only
  const combined = await run('show', 'today', '--outline', '--brief', '--completed');
  assert.equal(combined.code, 0);
  assert.equal('tasks' in combined.json, false);
  assert.equal('completed' in combined.json, false);
  assert.equal(combined.json.taskCount, 2);
  assert.equal(combined.json.completedCount, 1);

  // Rejects a single task or note ID
  const itemRes = await run('show', 'draft', '--outline');
  assert.equal(itemRes.code, 1);
  assert.match(itemRes.err, /--outline applies to the workspace, a category, or a list/);
});
