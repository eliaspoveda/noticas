// Generates reproducible random edit histories for the merge stress test.
import { exampleWorkspace } from './fixtures.mjs';
import { transition } from '../../core/src/model.js';

export const lists = workspace => workspace.categories.flatMap(category => category.lists.map(list => ({ category, list })));
export const tasks = workspace => lists(workspace).flatMap(({ category, list }) => list.tasks.map(task => ({ category, list, task })));
export const taskIds = workspace => new Set(tasks(workspace).map(({ task }) => task.id));
export const listIds = workspace => new Set(lists(workspace).map(({ list }) => list.id));
// Workspaces are stored as JSON, so compare what would be saved (undefined keys disappear).
export const stored = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));

function random(seed) {
  // mulberry32: small, fast and reproducible.
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// With `notes`, items also change between tasks and notes, and the times notes keep are counted up from a clock of
// their own. The histories without it stay exactly as they were, as tests replay some of them by seed.
function randomAction(workspace, next, side, counter, notes) {
  const pick = items => items[Math.floor(next() * items.length)];
  const id = () => `${side}-${counter.value++}`;
  const allLists = lists(workspace);
  const allTasks = tasks(workspace);
  const words = ['alpha', 'beta', 'gamma', 'delta', 'omega'];
  const builders = [
    () => {
      const { category, list } = pick(allLists) ?? {};
      return list && { type: 'task.add', categoryId: category.id, listId: list.id, id: id(), title: `${pick(words)} ${side}` };
    },
    () => {
      const { category, list, task } = pick(allTasks) ?? {};
      return task && { type: 'task.edit', categoryId: category.id, listId: list.id, taskId: task.id,
        title: next() < .5 ? task.title : `${task.title.split(' ')[0]} ${side}`, details: next() < .5 ? task.details : `${pick(words)} from ${side}` };
    },
    () => {
      const { category, list, task } = pick(allTasks) ?? {};
      return task && { type: 'task.toggle', categoryId: category.id, listId: list.id, taskId: task.id };
    },
    () => {
      const { category, list, task } = pick(allTasks) ?? {};
      return task && { type: 'task.delete', categoryId: category.id, listId: list.id, taskId: task.id };
    },
    () => {
      const { category, list, task } = pick(allTasks) ?? {};
      if (!task) return null;
      const destination = pick(category.lists);
      return { type: 'task.move', categoryId: category.id, listId: list.id, taskId: task.id, toListId: destination.id,
        index: Math.floor(next() * (destination.tasks.length + 1)), done: task.done };
    },
    () => {
      const { category, list, task } = pick(allTasks.filter(({ task }) => !task.parentId)) ?? {};
      return task && { type: 'task.subtask.add', categoryId: category.id, listId: list.id, taskId: task.id, id: id(), title: `sub ${side}` };
    },
    () => {
      const category = pick(workspace.categories);
      return category && { type: 'list.add', categoryId: category.id, id: id(), name: `List ${side}` };
    },
    () => {
      const { category, list } = pick(allLists) ?? {};
      return list && { type: 'list.rename', categoryId: category.id, listId: list.id, name: `${list.name.split(' ')[0]} ${side}` };
    },
    () => {
      const { category, list } = pick(allLists) ?? {};
      return list && { type: 'list.delete', categoryId: category.id, listId: list.id };
    },
    () => {
      const { category, list } = pick(allLists) ?? {};
      const destination = pick(workspace.categories);
      return list && { type: 'list.move', categoryId: category.id, listId: list.id, toCategoryId: destination.id,
        index: Math.floor(next() * (destination.lists.length + 1)) };
    },
    () => {
      const category = pick(workspace.categories);
      return category && { type: 'category.rename', categoryId: category.id, name: `${category.name.split(' ')[0]} ${side}` };
    },
    () => workspace.trash.length ? { type: 'undo' } : null,
  ];
  // Turning a task into a note reopens it and drops its reminder and nesting, freeing its subtasks; turning an untitled
  // note into a task gives it a title. Notes are added among the tasks, some untitled.
  if (notes) builders.push(() => {
    const { category, list, task } = pick(allTasks) ?? {};
    return task && { type: 'task.kind', categoryId: category.id, listId: list.id, taskId: task.id, kind: task.kind === 'note' ? 'task' : 'note' };
  }, () => {
    const { category, list } = pick(allLists) ?? {};
    return list && { type: 'task.add', categoryId: category.id, listId: list.id, id: id(), kind: 'note',
      title: next() < .5 ? '' : `note ${side}`, details: `${pick(words)} from ${side}` };
  });
  for (let attempt = 0; attempt < 10; attempt++) {
    const action = pick(builders)();
    if (action) return notes ? { ...action, now: 1_700_000_000_000 + counter.clock++ } : action;
  }
  return null;
}

function edit(base, next, side, counter, history, notes) {
  let workspace = base;
  const steps = 1 + Math.floor(next() * 6);
  for (let i = 0; i < steps; i++) {
    const action = randomAction(workspace, next, side, counter, notes);
    if (!action) continue;
    try {
      workspace = transition(workspace, action);
      history.push(action);
    } catch { /* Limits can reject an action, as they do in the app. */ }
  }
  return workspace;
}


// The shared base and both sides' edits for one seed.
export function scenario(seed, { notes = false } = {}) {
  const next = random(seed);
  const counter = { value: 0, clock: 0 };
  const history = { shared: [], device: [], cloud: [] };
  const base = edit(exampleWorkspace(), next, 'base', counter, history.shared, notes);
  const device = edit(base, next, 'device', counter, history.device, notes);
  const cloud = edit(base, next, 'cloud', counter, history.cloud, notes);
  return { base, device, cloud, history };
}
