import test from 'node:test';
import assert from 'node:assert/strict';
import {
  initialState, transition as act, validateState, load, save, serializeBackup, parseBackup, STORAGE_CONFLICT, STORAGE_KEY,
} from '../src/core.js';
import { linkify } from '../src/text.js';
const memory = () => { const data = new Map(); return { getItem: k => data.get(k) ?? null, setItem: (k,v) => data.set(k,v), data }; };

test('category lifecycle, isolation and selected fallback', () => {
  let s = initialState(); const work = s.categories[0]; const personal = structuredClone(s.categories[1]);
  s = act(s, { type: 'category.add', name: '  Garden  ', id: 'garden' });
  assert.equal(s.selectedId, 'garden'); assert.equal(s.categories[2].name, 'Garden');
  s = act(s, { type: 'category.rename', name: 'Weekend' });
  s = act(s, { type: 'column.add', name: 'Ideas', id: 'ideas' });
  s = act(s, { type: 'task.add', columnId: 'ideas', title: 'A seed', body: 'Try this', id: 'seed' });
  assert.deepEqual(s.categories[0], work); assert.deepEqual(s.categories[1], personal);
  s = act(s, { type: 'category.delete' }); assert.equal(s.selectedId, personal.id);
  s = act(s, { type: 'undo' }); assert.equal(s.selectedId, 'garden'); assert.equal(s.categories[2].columns[0].tasks[0].title, 'A seed');
  assert.ok(validateState(s));
});
test('column CRUD, clamped order, independent category and restored position', () => {
  let s = initialState(); const original = structuredClone(s.categories[1]);
  const first = s.categories[0].columns[0];
  for (const index of [undefined, NaN, 1.5]) {
    assert.deepEqual(act(s, { type: 'column.move', columnId: first.id, index }), s);
  }
  s = act(s, { type: 'column.move', columnId: first.id, index: 999 });
  assert.equal(s.categories[0].columns[2].id, first.id);
  assert.deepEqual(s.categories[1], original);
  s = act(s, { type: 'column.rename', columnId: first.id, name: 'Now' });
  s = act(s, { type: 'column.delete', columnId: first.id });
  s = act(s, { type: 'column.add', name: 'Later', id: 'later' });
  s = act(s, { type: 'undo' }); assert.equal(s.categories[0].columns[2].name, 'Now'); assert.equal(s.categories[0].columns[3].name, 'Later');
});
test('column transfers move the whole column and keep older deleted tasks recoverable', () => {
  const original = initialState();
  const [work, personal] = original.categories;
  const column = work.columns[1];
  const deletedTask = column.tasks.shift();
  original.trash.push({ kind: 'task', entity: deletedTask, index: 0, categoryId: work.id, columnId: column.id });
  const transfer = { type: 'column.move', categoryId: work.id, columnId: column.id, toCategoryId: personal.id, index: personal.columns.length };

  assert.deepEqual(act(original, { ...transfer, toCategoryId: 'missing' }), original);
  const moved = act(original, transfer);
  assert.deepEqual(moved.categories[0].columns, [work.columns[0], work.columns[2]]);
  assert.deepEqual(moved.categories[1].columns, [...personal.columns, column]);
  assert.equal(moved.selectedId, work.id);
  assert.ok(validateState(moved));
  const restored = act(moved, { type: 'undo' });
  assert.deepEqual(restored.categories[1].columns.at(-1).tasks, [deletedTask, ...column.tasks]);
  assert.deepEqual(act(moved, { ...transfer, categoryId: personal.id, toCategoryId: work.id, index: 1 }), original);
  const browsingPersonal = act(moved, { type: 'category.select', categoryId: personal.id });
  assert.deepEqual(act(browsingPersonal, { ...transfer, categoryId: personal.id, toCategoryId: work.id, index: 1, selectDestination: true }), original);
});
test('tasks are added at the top, and can be edited, completed, and reopened', () => {
  let s = initialState(); const columnId = s.categories[0].columns[0].id;
  const previousTasks = structuredClone(s.categories[0].columns[0].tasks);
  s = act(s, { type: 'task.add', columnId, id: 'new', title: 'Draft', body: 'https://example.org' });
  assert.equal(s.categories[0].columns[0].tasks[0].id, 'new');
  assert.deepEqual(s.categories[0].columns[0].tasks.slice(1), previousTasks);
  s = act(s, { type: 'task.edit', columnId, taskId: 'new', title: 'Updated', body: '<b>Text only</b>' });
  s = act(s, { type: 'task.toggle', columnId, taskId: 'new' }); assert.equal(s.categories[0].columns[0].tasks[0].done, true);
  s = act(s, { type: 'task.toggle', columnId, taskId: 'new' }); assert.equal(s.categories[0].columns[0].tasks[0].done, false);
  assert.equal(s.categories[0].columns[0].tasks[0].title, 'Updated');
});
test('task moves preserve content and completion within a column, across columns, and after reload', () => {
  let s = initialState();
  const original = structuredClone(s);
  const [source, destination] = s.categories[0].columns;
  const moved = structuredClone(source.tasks.at(-1));
  s = act(s, { type: 'task.move', columnId: source.id, taskId: moved.id, toColumnId: source.id, index: 0 });
  assert.deepEqual(s.categories[0].columns[0].tasks[0], moved);
  s = act(s, { type: 'task.move', columnId: source.id, taskId: moved.id, toColumnId: destination.id, index: 1 });
  assert.deepEqual(s.categories[0].columns[1].tasks[1], moved);
  assert.equal(s.categories[0].columns[0].tasks.some(t => t.id === moved.id), false);
  assert.deepEqual(s.categories[1], original.categories[1]);
  assert.deepEqual(s.trash, original.trash);
  assert.equal(taskIds(s).length, new Set(taskIds(s)).size);
  const storage = memory(); save(storage, s, null);
  assert.deepEqual(load(storage).state, s);
  assert.ok(validateState(s));
});
const taskIds = s => s.categories.flatMap(c => c.columns.flatMap(col => col.tasks.map(t => t.id)));
test('task moves handle empty columns, clamped positions and invalid destinations without losing notes', () => {
  let s = initialState();
  const source = s.categories[0].columns[0];
  s = act(s, { type: 'column.add', name: 'Empty', id: 'empty' });
  const move = { type: 'task.move', columnId: source.id, taskId: source.tasks[0].id, toColumnId: 'empty', index: 99 };
  for (const toColumnId of ['missing', s.categories[1].columns[0].id]) assert.deepEqual(act(s, { ...move, toColumnId }), s);
  assert.deepEqual(act(s, { ...move, index: NaN }), s);
  assert.deepEqual(act(s, { ...move, index: 1.5 }), s);
  s = act(s, move);
  assert.equal(s.categories[0].columns.at(-1).tasks[0].id, move.taskId);
  s = act(s, { ...move, columnId: 'empty', toColumnId: source.id, index: -99 });
  assert.equal(s.categories[0].columns[0].tasks[0].id, move.taskId);
  assert.equal(s.categories[0].columns.at(-1).tasks.length, 0);
});
test('task moves can set completion and order in one transition', () => {
  const state = initialState();
  const [source, destination] = state.categories[0].columns;
  const task = source.tasks[0];
  const move = { type: 'task.move', columnId: source.id, taskId: task.id, toColumnId: destination.id, index: 1, done: true };
  const completed = act(state, move);
  assert.equal(completed.categories[0].columns[0].tasks.some(item => item.id === task.id), false);
  assert.deepEqual(completed.categories[0].columns[1].tasks[1], { ...task, done: true });
  const reopened = act(completed, { ...move, columnId: destination.id, index: 0, done: false });
  assert.deepEqual(reopened.categories[0].columns[1].tasks[0], task);
  assert.deepEqual(act(state, { ...move, index: NaN }), state);
});
test('undo restores a previously deleted task from an older save after restoring its parents', () => {
  let s = initialState();
  const category = s.categories[0];
  const column = category.columns[0];
  const task = column.tasks.shift();
  s.trash.push({ kind: 'task', entity: task, index: 0, categoryId: category.id, columnId: column.id });
  s = act(s, { type: 'column.delete', columnId: column.id });
  s = act(s, { type: 'category.delete' });
  const storage = memory(); save(storage,s,null); s = load(storage).state;
  for (let i=0;i<3;i++) s = act(s,{type:'undo'});
  assert.deepEqual(s.categories[0].columns[0].tasks[0], task);
  assert.ok(validateState(s));
});
test('content, selection, haptic preference and order persist', () => {
  let s = initialState(); const col = s.categories[0].columns[0];
  s = act(s, { type: 'column.move', columnId: col.id, index: 2 });
  s = act(s, { type: 'haptics', enabled: true });
  s = act(s, { type: 'category.select', categoryId: s.categories[1].id });
  const storage = memory(); assert.equal(save(storage,s,null).ok,true); assert.deepEqual(load(storage).state,s);
});
test('older workspaces keep their content when the obsolete sidebar preference is removed', () => {
  const state = initialState();
  const storage = memory();
  const legacy = JSON.stringify({ ...state, sidebarCollapsed: true });
  storage.setItem(STORAGE_KEY, legacy);

  const loaded = load(storage);
  assert.deepEqual(loaded.state, state);
  assert.equal(storage.getItem(STORAGE_KEY), legacy);
  assert.equal(save(storage, loaded.state, loaded.raw).ok, true);
  assert.deepEqual(JSON.parse(storage.getItem(STORAGE_KEY)), state);
});
test('a backup round trip preserves workspace order, content, settings and undo history', () => {
  let workspace = initialState();
  const [work, personal] = workspace.categories;
  workspace = act(workspace, { type: 'column.delete', columnId: work.columns[0].id });
  workspace = act(workspace, { type: 'category.move', categoryId: personal.id, index: 0 });
  workspace = act(workspace, { type: 'category.select', categoryId: personal.id });
  workspace = act(workspace, { type: 'haptics', enabled: true });
  const restored = parseBackup(serializeBackup(workspace));
  assert.deepEqual(restored, workspace);
  assert.deepEqual(act(restored, { type: 'undo' }).categories[1], work);
});
test('restore rejects malformed, unrelated, unsupported and invalid backups', () => {
  const workspace = initialState();
  const backup = JSON.parse(serializeBackup(workspace));
  assert.throws(() => parseBackup('{broken'), /valid JSON/);
  assert.throws(() => parseBackup(JSON.stringify(workspace)), /exported from Noticas/);
  assert.throws(() => parseBackup(JSON.stringify({ ...backup, version: 2 })), /backup version/);
  workspace.categories[0].columns[0].tasks[0].body = null;
  assert.throws(() => parseBackup(serializeBackup(workspace)), /workspace data is invalid/);
});
test('a stale workspace cannot overwrite a newer save or recreate a cleared one', () => {
  const storage = memory();
  const first = load(storage);
  assert.equal(save(storage, first.state, first.raw).ok, true);
  const second = load(storage);
  const updated = act(second.state, { type: 'category.add', name: 'Later' });
  const result = save(storage, updated, second.raw);
  assert.equal(result.ok, true);

  assert.deepEqual(save(storage, first.state, second.raw), { ok: false, error: STORAGE_CONFLICT, readOnly: true });
  assert.deepEqual(load(storage).state, updated);
  storage.data.clear();
  assert.equal(save(storage, updated, result.raw).readOnly, true);
  assert.equal(storage.getItem(STORAGE_KEY), null);
});
test('empty saved workspace is never reseeded', () => {
  let s = initialState(); while(s.categories.length) s = act(s,{type:'category.delete'});
  const storage = memory(); save(storage,s,null); const result=load(storage);
  assert.equal(result.state.categories.length,0); assert.equal(result.fresh,undefined); assert.equal(result.state.selectedId,null);
});
test('blocked storage and malformed content preserve existing raw data', () => {
  const storage = memory(); storage.setItem(STORAGE_KEY,'{broken');
  const result=load(storage); assert.equal(result.readOnly,true); assert.equal(storage.getItem(STORAGE_KEY),'{broken');
  assert.equal(save({ getItem: () => null, setItem() { throw new Error('QuotaExceeded'); } }, initialState(), null).ok,false);
  assert.equal(load({ getItem(){throw new Error('Security');}}).readOnly,true);
  const s=initialState(); s.categories[0].columns[0].tasks[0].done='yes'; assert.equal(validateState(s),false);
});
test('link parsing preserves literal content and only links website protocols', () => {
  const text = 'Read https://example.com/a?q=1&x=2. (www.example.org) <img onerror=alert(1)> javascript:alert(1) data:text/html,hi';
  const html=linkify(text);
  assert.match(html,/href="https:\/\/example.com\/a\?q=1&amp;x=2"/);
  assert.match(html,/href="https:\/\/www.example.org\/"/);
  assert.match(html,/rel="noopener noreferrer"/); assert.match(html,/&lt;img/); assert.equal((html.match(/<a /g)||[]).length,2);
  assert.equal(linkify('https://user:password@example.com'),'https://user:password@example.com');
  assert.equal(linkify('https://'),'https://');
});
test('invalid blank names/titles cannot corrupt state', () => {
  const s=initialState(); assert.throws(()=>act(s,{type:'category.add',name:'  '}));
  assert.throws(()=>act(s,{type:'task.add',columnId:s.categories[0].columns[0].id,title:'  '}));
  assert.ok(validateState(s));
});
