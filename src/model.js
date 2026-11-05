// Pure state transitions. This module knows nothing about the DOM or storage.
export const uid = () => crypto.randomUUID();
export const taskCount = category => category.columns.reduce((n, col) => n + col.tasks.length, 0);
const task = (title, body = '', done = false) => ({ id: uid(), title, body, done });
const column = (name, tasks) => ({ id: uid(), name, tasks });
export function initialState() {
  const categories = [
    { id: uid(), name: 'Work', columns: [
      column('To do at work', [task('Make space for the next big idea', 'Sketch a few directions for the fictional Fieldwork project. Start with the simplest one.'), task('Review the first sketches', 'A fresh pair of eyes and a cup of coffee.'), task('Collect a little inspiration', 'A starting point: https://example.com'), task('Clear the desk, clear the mind', '', true)]),
      column('Project ideas', [task('A small guide to getting started', 'What if the first five minutes felt effortless?'), task('Friday show & tell', 'A place to share unfinished ideas. No slide decks required.')]),
      column('Things to improve', [task('Leave more room between meetings', 'A little breathing space goes a long way.'), task('Simplify the weekly update', 'Less reporting. More useful conversations.')])
    ] },
    { id: uid(), name: 'Personal', columns: [
      column('Personal ideas', [task('Learn something just for fun', 'Try a sketchbook and a pencil.'), task('A weekend without a plan')]),
      column('Home', [task('Find a sunny spot for a new plant'), task('Make a cozy reading corner', '', true)]),
      column('With my partner', [task('Cook something we have never tried', 'Pick a recipe together.'), task('Explore a new walking route')])
    ] }
  ];
  return { version: 1, categories, selectedId: categories[0].id, sidebarCollapsed: false, haptics: false, trash: [] };
}
const nameValue = value => {
  const name = String(value ?? '').trim();
  if (!name || name.length > 100) throw new Error('Use a name between 1 and 100 characters.');
  return name;
};
const taskValue = ({ title, body = '' }) => {
  title = String(title ?? '').trim(); body = String(body).trim();
  if (!title || title.length > 300 || body.length > 10000) throw new Error('Add a title (up to 300 characters) and notes (up to 10,000 characters).');
  return { title, body };
};
export function transition(current, action) {
  const state = structuredClone(current);
  const category = state.categories.find(c => c.id === (action.categoryId || state.selectedId));
  const col = category?.columns.find(c => c.id === action.columnId);
  const item = col?.tasks.find(t => t.id === action.taskId);
  const keep = (kind, entity, index, parent = {}) => {
    state.trash.push({ kind, entity, index, ...parent });
    state.trash = state.trash.slice(-20);
  };
  switch (action.type) {
    case 'category.add': { const c = { id: action.id || uid(), name: nameValue(action.name), columns: [] }; state.categories.push(c); state.selectedId = c.id; break; }
    case 'category.rename': if (category) category.name = nameValue(action.name); break;
    case 'category.select': if (category) state.selectedId = category.id; break;
    case 'category.move': {
      if (!category || !Number.isInteger(action.index)) break;
      const from = state.categories.indexOf(category);
      state.categories.splice(from, 1);
      const to = Math.max(0, Math.min(state.categories.length, action.index));
      state.categories.splice(to, 0, category);
      break;
    }
    case 'category.delete': if (category) { const i = state.categories.indexOf(category); keep('category', category, i); state.categories.splice(i, 1); if (state.selectedId === category.id) state.selectedId = state.categories[Math.min(i, state.categories.length - 1)]?.id ?? null; } break;
    case 'column.add': if (category) category.columns.push({ id: action.id || uid(), name: nameValue(action.name), tasks: [] }); break;
    case 'column.rename': if (col) col.name = nameValue(action.name); break;
    case 'column.delete': if (col) { const i = category.columns.indexOf(col); keep('column', col, i, { categoryId: category.id }); category.columns.splice(i, 1); } break;
    case 'column.move': if (col) { const i = category.columns.indexOf(col); category.columns.splice(i, 1); category.columns.splice(Math.max(0, Math.min(category.columns.length, action.index)), 0, col); } break;
    case 'task.add': if (col) col.tasks.unshift({ id: action.id || uid(), ...taskValue(action), done: false }); break;
    case 'task.edit': if (item) Object.assign(item, taskValue(action)); break;
    case 'task.toggle': if (item) item.done = !item.done; break;
    case 'task.move': {
      const destination = category?.columns.find(c => c.id === action.toColumnId);
      if (item && destination && Number.isInteger(action.index)) {
        col.tasks.splice(col.tasks.indexOf(item), 1);
        destination.tasks.splice(Math.max(0, Math.min(destination.tasks.length, action.index)), 0, item);
      }
      break;
    }
    case 'undo': {
      const last = state.trash.at(-1); if (!last) break;
      // Older saves can contain individually deleted tasks. Keep those recoverable.
      const parentCategory = state.categories.find(c => c.id === last.categoryId);
      const parentColumn = parentCategory?.columns.find(c => c.id === last.columnId);
      const list = last.kind === 'category' ? state.categories : last.kind === 'column' ? parentCategory?.columns : parentColumn?.tasks;
      if (!list) throw new Error('Restore the containing category or column first.');
      list.splice(Math.min(last.index, list.length), 0, last.entity);
      state.selectedId = last.kind === 'category' ? last.entity.id : last.categoryId;
      state.trash.pop(); break;
    }
    case 'sidebar': state.sidebarCollapsed = Boolean(action.collapsed); break;
    case 'haptics': state.haptics = Boolean(action.enabled); break;
    default: throw new Error(`Unknown action: ${action.type}`);
  }
  return state;
}
// Validate stored content before it can reach the interface. An invalid file is never overwritten.
export function validateState(s) {
  const seen = new Set();
  const id = value => typeof value === 'string' && /^[a-zA-Z0-9-]{1,80}$/.test(value) && !seen.has(value) && !!seen.add(value);
  const name = v => typeof v === 'string' && v.trim().length > 0 && v.length <= 100;
  const taskOk = t => t && id(t.id) && typeof t.title === 'string' && t.title.trim().length > 0 && t.title.length <= 300 && typeof t.body === 'string' && t.body.length <= 10000 && typeof t.done === 'boolean';
  const colOk = c => c && id(c.id) && name(c.name) && Array.isArray(c.tasks) && c.tasks.every(taskOk);
  const catOk = c => c && id(c.id) && name(c.name) && Array.isArray(c.columns) && c.columns.every(colOk);
  if (!s || s.version !== 1 || !Array.isArray(s.categories) || !s.categories.every(catOk) || typeof s.sidebarCollapsed !== 'boolean' || typeof s.haptics !== 'boolean' || !Array.isArray(s.trash) || s.trash.length > 20) return false;
  for (const t of s.trash) {
    if (!t || !Number.isInteger(t.index) || t.index < 0) return false;
    if (t.kind === 'category' ? !catOk(t.entity) : t.kind === 'column' ? !colOk(t.entity) || typeof t.categoryId !== 'string' : t.kind === 'task' ? !taskOk(t.entity) || typeof t.categoryId !== 'string' || typeof t.columnId !== 'string' : true) return false;
  }
  return s.selectedId === null || typeof s.selectedId === 'string';
}
