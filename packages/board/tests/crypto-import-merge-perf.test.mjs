import test from 'node:test';
import assert from 'node:assert/strict';
import {
  base64url, fromBase64url,
  emptyState, validateState,
  parseGoogleTasks, importGoogleTasks,
  parseGoogleKeep, importGoogleKeep,
  combineByChoice, mergeSharedList,
} from '../src/core.js';
import { sameContents } from '../../core/src/sync.js';

test('base64url and fromBase64url round-trip lengths and reject invalid input', () => {
  for (const len of [0, 1, 2, 3, 4, 5, 16, 32, 65, 1024]) {
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) bytes[i] = (i * 37 + 13) & 0xff;
    const encoded = base64url(bytes);
    assert.ok(!encoded.includes('+'));
    assert.ok(!encoded.includes('/'));
    assert.ok(!encoded.includes('='));
    assert.deepEqual(fromBase64url(encoded), bytes);
  }
  assert.throws(() => fromBase64url('a')); // length % 4 === 1
  assert.throws(() => fromBase64url('ab+d')); // standard base64 char
  assert.throws(() => fromBase64url('ab/d')); // standard base64 char
  assert.throws(() => fromBase64url('ab!d')); // invalid char
  assert.throws(() => fromBase64url('ab===')); // bad padding
});

test('sameContents compares workspaces structurally ignoring key order, selectedId, and updatedAt', () => {
  const a = {
    version: 1,
    selectedId: 'cat-1',
    updatedAt: 100,
    categories: [{ id: 'cat-1', name: 'Work', lists: [{ id: 'l1', name: 'Main', tasks: [{ id: 't1', title: 'Hi', details: '', done: false, extra: undefined }] }] }],
    trash: [],
  };
  const b = {
    updatedAt: 999,
    trash: [],
    categories: [{ lists: [{ tasks: [{ done: false, title: 'Hi', id: 't1', details: '' }], name: 'Main', id: 'l1' }], name: 'Work', id: 'cat-1' }],
    selectedId: 'other-cat',
    version: 1,
  };
  assert.equal(sameContents(a, b), true);
  assert.equal(sameContents(a, a), true);

  // Undefined inside arrays matches JSON null semantics.
  assert.equal(sameContents({ ...a, trash: [undefined] }, { ...b, trash: [null] }), true);
  // Missing vs explicit null differs.
  assert.equal(sameContents({ ...a, haptics: null }, { ...b }), false);
  // Nested task change is detected.
  const c = structuredClone(b);
  c.categories[0].lists[0].tasks[0].title = 'Changed';
  assert.equal(sameContents(a, c), false);
});

test('oversized Google Tasks import leaves out oldest completed units and stays valid', () => {
  const baseTime = Date.parse('2026-01-01T00:00:00Z');
  const items = Array.from({ length: 10 }, (_, l) => ({
    title: `GT ${l}`,
    items: Array.from({ length: 400 }, (_, t) => {
      const idx = l * 400 + t;
      return {
        id: `gt-${idx}`,
        title: `Completed ${idx}`,
        notes: 'n'.repeat(300),
        status: 'completed',
        completed: new Date(baseTime - idx * 60000).toISOString(),
        position: String(t).padStart(6, '0'),
      };
    }),
  }));
  const result = importGoogleTasks(emptyState(), parseGoogleTasks(JSON.stringify({ items })));
  assert.equal(validateState(result.workspace), true);
  assert.ok(result.leftOut > 0);
  assert.equal(result.tasks + result.leftOut, 4000);
});

test('oversized Google Keep import leaves out oldest checked units and stays valid', () => {
  const baseUsec = 1767225600_000_000;
  const notes = Array.from({ length: 10 }, (_, l) => ({
    dir: 'Takeout/Keep/',
    json: JSON.stringify({
      title: `Checklist ${l}`,
      listContent: Array.from({ length: 400 }, (_, i) => ({
        text: `Item ${l}-${i} `.repeat(20),
        isChecked: true,
      })),
      isArchived: false,
      isTrashed: false,
      isPinned: false,
      labels: [{ name: `Label ${l}` }],
      createdTimestampUsec: baseUsec - l * 60_000_000,
      userEditedTimestampUsec: baseUsec - l * 60_000_000,
    }),
  }));
  const parsed = parseGoogleKeep({ notes, hasAttachment: () => false, readAttachment: async () => null });
  const result = importGoogleKeep(emptyState(), parsed);
  assert.equal(validateState(result.workspace), true);
  assert.ok(result.leftOut > 0);
  assert.equal(result.tasks + result.leftOut, 4010);
});

test('combineByChoice handles moves, adds, deletes, and updates across categories and lists', () => {
  const dev = {
    ...emptyState(),
    selectedId: 'c1',
    updatedAt: 100,
    categories: [
      {
        id: 'c1',
        name: 'Dev One',
        lists: [
          { id: 'l1', name: 'List 1', tasks: [{ id: 't1', title: 'Move me', details: '', done: false }, { id: 't-del', title: 'Drop me', details: '', done: false }] },
          { id: 'l2', name: 'List 2', tasks: [{ id: 't2', title: 'Old title', details: '', done: false }] },
        ],
      },
      { id: 'c2', name: 'Dev Two', lists: [{ id: 'l3', name: 'Move List', tasks: [] }] },
    ],
  };
  const cld = {
    ...emptyState(),
    selectedId: 'c1',
    updatedAt: 200,
    categories: [
      {
        id: 'c1',
        name: 'Cloud One',
        lists: [
          { id: 'l1', name: 'List 1', tasks: [] },
          { id: 'l2', name: 'List 2', tasks: [{ id: 't1', title: 'Moved', details: '', done: false }, { id: 't2', title: 'New title', details: '', done: false }, { id: 't-add', title: 'Added', details: '', done: false }] },
          { id: 'l3', name: 'Move List Cloud', tasks: [] },
        ],
      },
      { id: 'c2', name: 'Dev Two', lists: [] },
    ],
  };
  const choices = new Map([
    ['cat:c1', 'cloud'],
    ['list:l3', 'cloud'],
    ['task:t1', 'cloud'],
    ['task:t2', 'cloud'],
    ['task:t-del', 'cloud'],
    ['task:t-add', 'cloud'],
  ]);
  const merged = combineByChoice(dev, cld, choices, 300);
  assert.ok(merged.workspace);
  assert.equal(validateState(merged.workspace), true);
  assert.equal(merged.workspace.categories[0].name, 'Cloud One');
  assert.equal(merged.workspace.categories[0].lists.some(l => l.id === 'l3' && l.name === 'Move List Cloud'), true);
  assert.equal(merged.workspace.categories[1].lists.length, 0);
  const l1 = merged.workspace.categories[0].lists.find(l => l.id === 'l1');
  const l2 = merged.workspace.categories[0].lists.find(l => l.id === 'l2');
  assert.equal(l1.tasks.length, 0);
  assert.deepEqual(l2.tasks.map(t => [t.id, t.title]).sort(), [['t-add', 'Added'], ['t1', 'Moved'], ['t2', 'New title']]);
});

test('mergeSharedList keeps single-side reorder and falls back to saved order on dual reorder', () => {
  const base = {
    version: 1,
    name: 'Shared',
    tasks: Array.from({ length: 20 }, (_, i) => ({ id: `t-${i}`, title: `Task ${i}`, details: '', done: false, at: { _: 100 } })),
    trash: [],
  };
  const devReordered = structuredClone(base);
  devReordered.tasks.reverse();
  const single = mergeSharedList(base, devReordered, structuredClone(base), 200);
  assert.deepEqual(single.content.tasks.map(t => t.id), devReordered.tasks.map(t => t.id));

  const cldReordered = structuredClone(base);
  const [first, ...rest] = cldReordered.tasks;
  cldReordered.tasks = [...rest, first];
  const dual = mergeSharedList(base, devReordered, cldReordered, 200);
  assert.deepEqual(dual.content.tasks.map(t => t.id), cldReordered.tasks.map(t => t.id));
});
