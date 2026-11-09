// Pure state transitions. This module knows nothing about the DOM or storage.
export const uid = () => crypto.randomUUID();
export const taskCount = category => category.lists.reduce((n, list) => n + list.tasks.length, 0);

export function searchTasks({ categories }, query) {
  const term = query.trim().normalize();
  if (!term) return [];
  const pattern = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu');
  const results = [];
  for (const category of categories) {
    for (const list of category.lists) {
      for (const task of list.tasks) {
        const body = task.body.normalize();
        const match = pattern.exec(body);
        if (!match && !pattern.test(task.title.normalize())) continue;
        const start = Math.max(0, (match?.index ?? 0) - 40);
        const end = Math.max(start + 160, (match?.index ?? 0) + term.length);
        const excerpt = (start ? '…' : '') + body.slice(start, end) + (end < body.length ? '…' : '');
        results.push({ category, list, task, excerpt });
      }
    }
  }
  return results;
}
const task = (title, body = '', done = false) => ({ id: uid(), title, body, done });
const createList = (name, tasks, id = uid()) => ({ id, name, tasks });
const TRASH_LIMIT = 20;

export function emptyState() {
  return { version: 1, categories: [], selectedId: null, haptics: false, trash: [] };
}

export function initialState() {
  const categories = [
    { id: uid(), name: 'Work', lists: [
      createList('To do at work', [task('Make space for the next big idea', 'Sketch a few directions for the fictional Fieldwork project. Start with the simplest one.'), task('Review the first sketches', 'A fresh pair of eyes and a cup of coffee.'), task('Collect a little inspiration', 'A starting point: https://example.com'), task('Clear the desk, clear the mind', '', true)]),
      createList('Project ideas', [task('A small guide to getting started', 'What if the first five minutes felt effortless?'), task('Friday show & tell', 'A place to share unfinished ideas. No slide decks required.')]),
      createList('Things to improve', [task('Leave more room between meetings', 'A little breathing space goes a long way.'), task('Simplify the weekly update', 'Less reporting. More useful conversations.')])
    ] },
    { id: uid(), name: 'Personal', lists: [
      createList('Personal ideas', [task('Learn something just for fun', 'Try a sketchbook and a pencil.'), task('A weekend without a plan')]),
      createList('Home', [task('Find a sunny spot for a new plant'), task('Make a cozy reading corner', '', true)]),
      createList('With my partner', [task('Cook something we have never tried', 'Pick a recipe together.'), task('Explore a new walking route')])
    ] }
  ];
  return { ...emptyState(), categories, selectedId: categories[0].id };
}
const nameValue = value => {
  const name = String(value ?? '').trim();
  if (!name || name.length > 100) throw new Error('Use a name between 1 and 100 characters.');
  return name;
};
const taskValue = ({ title, body = '' }) => {
  title = String(title ?? '').trim();
  body = String(body).trim();
  if (!title || title.length > 300 || body.length > 10000) throw new Error('Add a title (up to 300 characters) and notes (up to 10,000 characters).');
  return { title, body };
};

// The index describes the position in the destination after removal.
function move(source, entity, index, destination = source) {
  if (!Number.isInteger(index)) return;
  source.splice(source.indexOf(entity), 1);
  destination.splice(Math.max(0, Math.min(destination.length, index)), 0, entity);
}

export function transition(current, action) {
  const state = structuredClone(current);
  const { categories, trash } = state;
  const category = categories.find(c => c.id === (action.categoryId || state.selectedId));
  const list = category?.lists.find(c => c.id === action.listId);
  const item = list?.tasks.find(t => t.id === action.taskId);

  function remove(kind, items, entity, parent = {}) {
    const index = items.indexOf(entity);
    items.splice(index, 1);
    trash.push({ kind, entity, index, ...parent });
    if (trash.length > TRASH_LIMIT) trash.shift();
    return index;
  }

  switch (action.type) {
    case 'category.add': {
      const id = action.id || uid();
      categories.push({ id, name: nameValue(action.name), lists: [] });
      state.selectedId = id;
      break;
    }
    case 'category.rename': if (category) category.name = nameValue(action.name); break;
    case 'category.select': if (category) state.selectedId = category.id; break;
    case 'category.move': if (category) move(categories, category, action.index); break;
    case 'category.delete': {
      if (!category) break;
      const index = remove('category', categories, category);
      if (state.selectedId === category.id) state.selectedId = (categories[index] ?? categories.at(-1))?.id ?? null;
      break;
    }
    case 'list.add': if (category) category.lists.push(createList(nameValue(action.name), [], action.id || undefined)); break;
    case 'list.rename': if (list) list.name = nameValue(action.name); break;
    case 'list.delete': if (list) remove('list', category.lists, list, { categoryId: category.id }); break;
    case 'list.move': {
      const destination = action.toCategoryId === undefined ? category : categories.find(c => c.id === action.toCategoryId);
      if (!list || !destination || !Number.isInteger(action.index)) break;
      move(category.lists, list, action.index, destination.lists);
      if (action.selectDestination) state.selectedId = destination.id;
      if (destination !== category) {
        // Deleted tasks still belong to the list that moved.
        for (const entry of trash) {
          if (entry.kind === 'task' && entry.listId === list.id && entry.categoryId === category.id) entry.categoryId = destination.id;
        }
      }
      break;
    }
    case 'task.add': if (list) list.tasks.unshift({ id: action.id || uid(), ...taskValue(action), done: false }); break;
    case 'task.edit': if (item) Object.assign(item, taskValue(action)); break;
    case 'task.toggle': if (item) item.done = !item.done; break;
    case 'task.delete': if (item) remove('task', list.tasks, item, { categoryId: category.id, listId: list.id }); break;
    case 'task.move': {
      const destination = category?.lists.find(c => c.id === action.toListId);
      if (!item || !destination || !Number.isInteger(action.index)) break;
      move(list.tasks, item, action.index, destination.tasks);
      if (typeof action.done === 'boolean') item.done = action.done;
      break;
    }
    case 'undo': {
      const last = trash.at(-1);
      if (!last) break;
      const parentCategory = categories.find(c => c.id === last.categoryId);
      const parentList = parentCategory?.lists.find(c => c.id === last.listId);
      const items = last.kind === 'category' ? categories : last.kind === 'list' ? parentCategory?.lists : parentList?.tasks;
      if (!items) throw new Error('Restore the containing category or list first.');
      items.splice(Math.min(last.index, items.length), 0, last.entity);
      state.selectedId = last.kind === 'category' ? last.entity.id : last.categoryId;
      trash.pop();
      break;
    }
    case 'haptics': state.haptics = Boolean(action.enabled); break;
    default: throw new Error(`Unknown action: ${action.type}`);
  }
  return state;
}
// Validate stored content before it can reach the interface.
export function validateState(s) {
  const seen = new Set();
  const id = value => typeof value === 'string' && /^[a-zA-Z0-9-]{1,80}$/.test(value) && !seen.has(value) && !!seen.add(value);
  const name = v => typeof v === 'string' && v.trim().length > 0 && v.length <= 100;
  const taskOk = t => t && id(t.id) && typeof t.title === 'string' && t.title.trim().length > 0 && t.title.length <= 300 && typeof t.body === 'string' && t.body.length <= 10000 && typeof t.done === 'boolean';
  const listOk = c => c && id(c.id) && name(c.name) && Array.isArray(c.tasks) && c.tasks.every(taskOk);
  const catOk = c => c && id(c.id) && name(c.name) && Array.isArray(c.lists) && c.lists.every(listOk);
  if (!s || s.version !== 1 || !Array.isArray(s.categories) || !s.categories.every(catOk)) return false;
  if (typeof s.haptics !== 'boolean' || !Array.isArray(s.trash) || s.trash.length > TRASH_LIMIT) return false;
  for (const t of s.trash) {
    if (!t || !Number.isInteger(t.index) || t.index < 0) return false;
    if (t.kind === 'category' ? !catOk(t.entity) : t.kind === 'list' ? !listOk(t.entity) || typeof t.categoryId !== 'string' : t.kind === 'task' ? !taskOk(t.entity) || typeof t.categoryId !== 'string' || typeof t.listId !== 'string' : true) return false;
  }
  return s.selectedId === null || typeof s.selectedId === 'string';
}
