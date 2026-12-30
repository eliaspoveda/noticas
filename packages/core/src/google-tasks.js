// Import from a Google Takeout export of Google Tasks. Everything runs on the device, because
// the workspace is end-to-end encrypted and the server never sees tasks.
//
// Takeout's Tasks.json: { items: [{ title, items: [{ id, title, notes, status, due, completed,
// parent, position, hidden, deleted, links, scheduled_time }] }] }. Repeat rules are not exported.
import { CATEGORY_NAME_LIMIT, LIST_NAME_LIMIT, TITLE_LIMIT, hasListTitleText, oneLine, transition, uid } from './model.js';
import { MAX_WORKSPACE_BYTES, WorkspaceLimitError, serializeBackup } from './workspace-backup.js';
import { isReminderDate, localDate } from './reminders.js';
import { isZip, readZip } from './backup-archive.js';

// A Takeout download is larger than a Noticas backup: Google adds links and IDs to every task.
const MAX_GOOGLE_TASKS_FILE_BYTES = 32 * 1024 * 1024;
// What the Tasks.json inside may inflate to.
const MAX_GOOGLE_TASKS_JSON_BYTES = 64 * 1024 * 1024;
const GOOGLE_TASKS_CATEGORY = 'Google Tasks';
const LISTS_PER_CATEGORY = 30;
const MAX_CATEGORIES = 25;
const TASKS_PER_LIST = 500;
const TASKS_PER_WORKSPACE = 2000;
const DETAILS_LIMIT = 10000;

/**
 * A task as Google writes it. Nothing about it has been checked.
 * @typedef {Record<string, import('./model.js').Untrusted>} SourceTask
 * @typedef {import('./model.js').Item & { completedAt: number }} ImportedTask With when it was completed, or 0.
 */

export class GoogleTasksFileError extends Error {}
const notGoogleTasks = () => new GoogleTasksFileError('This isn’t a Google Tasks export. Choose the .zip file from Google Takeout, or the Tasks.json inside it.');

/** @param {string} value @param {number} limit */
const shorten = (value, limit) => {
  if (value.length <= limit) return value;
  let end = limit - 1;
  if (end > 0 && value.charCodeAt(end - 1) >= 0xD800 && value.charCodeAt(end - 1) <= 0xDBFF) end -= 1;
  return `${value.slice(0, end).trimEnd()}…`;
};
/** @param {unknown} value */
const clean = value => typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : '';
/** @param {unknown} value */
const timeOf = value => {
  const at = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(at) ? at : 0;
};

/** The Tasks.json text from a Takeout .zip, or the file itself when it is the JSON. @param {Blob} file */
export async function readGoogleTasksFile(file) {
  if (file.size > MAX_GOOGLE_TASKS_FILE_BYTES) throw new GoogleTasksFileError('Choose a file of 32 MB or smaller.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  return isZip(bytes) ? unzipTasksJson(bytes) : new TextDecoder().decode(bytes);
}

// Finds Tasks.json in the zip and inflates just that file.
/** @param {Uint8Array<ArrayBuffer>} bytes */
async function unzipTasksJson(bytes) {
  let files;
  try { files = readZip(bytes); }
  catch { throw notGoogleTasks(); }
  const file = files.find(entry => /(^|\/)Tasks\.json$/i.test(entry.name));
  if (!file) throw new GoogleTasksFileError('This .zip has no Google Tasks in it. In Google Takeout, select Tasks and export again.');
  try { return new TextDecoder().decode(await file.read(MAX_GOOGLE_TASKS_JSON_BYTES)); }
  catch { throw new GoogleTasksFileError('The Google Takeout file could not be opened. Download it again and try once more.'); }
}

/** @param {SourceTask} task */
function reminderOf(task) {
  // A task with a time carries it in scheduled_time. Its due field is only a date, at midnight UTC.
  const times = Array.isArray(task.scheduled_time) ? task.scheduled_time : [];
  const start = timeOf((times.find(entry => entry?.current) ?? times[0])?.start);
  if (start) {
    const at = new Date(start);
    /** @param {number} n */
    const pad = n => String(n).padStart(2, '0');
    return { date: localDate(at), time: `${pad(at.getHours())}:${pad(at.getMinutes())}` };
  }
  const date = typeof task.due === 'string' ? task.due.slice(0, 10) : '';
  return isReminderDate(date) ? { date } : null;
}

/** @param {SourceTask} task */
function taskFields(task) {
  let title = oneLine(clean(task.title));
  let details = clean(task.notes);
  if (!title && details) {
    const [first, ...rest] = details.split('\n');
    title = first.trim();
    details = rest.join('\n').trim();
  }
  if (!title) return null;
  if (title.length > TITLE_LIMIT) {
    details = [title, details].filter(Boolean).join('\n\n');
    title = shorten(title, TITLE_LIMIT);
  }
  const links = (Array.isArray(task.links) ? task.links : [])
    .filter(link => typeof link?.link === 'string' && /^https?:\/\/\S+$/i.test(link.link))
    .map(link => clean(link.description) ? `${clean(link.description)}: ${link.link}` : link.link);
  return { title, details: shorten([details, ...links].filter(Boolean).join('\n\n'), DETAILS_LIMIT) };
}

/** @param {SourceTask} task @param {string} id @param {string} [parentId] @returns {ImportedTask | null} */
function convert(task, id, parentId) {
  const fields = taskFields(task);
  if (!fields) return null;
  const done = task.status === 'completed';
  const reminder = done ? null : reminderOf(task);
  return {
    id, ...fields, done, ...(parentId ? { parentId } : {}), ...(reminder ? { reminder } : {}),
    completedAt: done ? timeOf(task.completed) || timeOf(task.updated) : 0,
  };
}

/**
 * The lists in a Google Tasks export, in Google's order. Each group is a task followed by its
 * subtasks. Completed tasks keep when they were completed, so the oldest can be left out first.
 * @param {string} json
 */
export function parseGoogleTasks(json) {
  let data;
  try { data = JSON.parse(json); } catch { throw notGoogleTasks(); }
  /** @type {{ title?: unknown, items?: SourceTask[] }[]} */
  const sourceLists = data?.items;
  if (!Array.isArray(sourceLists) || sourceLists.some(list => !list || typeof list !== 'object' || ('items' in list && !Array.isArray(list.items)))) {
    throw notGoogleTasks();
  }
  if (!sourceLists.length) throw new GoogleTasksFileError('This export has no task lists.');

  /** @param {SourceTask} a @param {SourceTask} b */
  const byPosition = (a, b) => String(a.position ?? '').localeCompare(String(b.position ?? ''));
  return sourceLists.map(source => {
    const items = (source.items ?? []).filter(task => task && typeof task === 'object' && !task.deleted && !task.hidden);
    const ids = new Set(items.map(task => task.id).filter(Boolean));
    /** @param {SourceTask} task */
    const isChild = task => Boolean(task.parent) && task.parent !== task.id && ids.has(task.parent);
    const children = new Map();
    for (const task of items) {
      if (!isChild(task)) continue;
      children.set(task.parent, [...children.get(task.parent) ?? [], task]);
    }
    const visited = new Set();
    /** @param {SourceTask} parentTask @param {string} groupParentId */
    const flattenDescendants = (parentTask, groupParentId) => {
      if (!parentTask.id) return [];
      const result = [];
      const stack = (children.get(parentTask.id) ?? []).slice().sort(byPosition).reverse();
      while (stack.length) {
        const child = stack.pop();
        if (child.id && visited.has(child.id)) continue;
        if (child.id) visited.add(child.id);
        const converted = convert(child, uid(), groupParentId);
        if (converted) result.push(converted);
        if (child.id) {
          const grandChildren = (children.get(child.id) ?? []).slice().sort(byPosition);
          for (let i = grandChildren.length - 1; i >= 0; i -= 1) stack.push(grandChildren[i]);
        }
      }
      return result;
    };
    /** @param {SourceTask} task @returns {ImportedTask[][]} */
    const buildGroups = task => {
      if (task.id && visited.has(task.id)) return [];
      if (task.id) visited.add(task.id);
      const id = uid();
      const parent = convert(task, id);
      if (parent) return [[parent, ...flattenDescendants(task, id)]];
      if (!task.id) return [];
      return (children.get(task.id) ?? []).sort(byPosition).flatMap(buildGroups);
    };
    const groups = items.filter(task => !isChild(task)).sort(byPosition).flatMap(buildGroups);
    const rawName = clean(source.title).replace(/\s+/g, ' ');
    const baseName = hasListTitleText(rawName) ? rawName : rawName ? `${rawName} Untitled list` : 'Untitled list';
    return { name: shorten(baseName, LIST_NAME_LIMIT), groups };
  });
}

// Completed tasks leave in units: a completed task with its completed subtasks, or a completed
// subtask of an open task on its own. Units are newest first, as the completed section shows them.
/** @param {ImportedTask[][]} groups */
function completedUnits(groups) {
  const units = [];
  for (const [root, ...subtasks] of groups) {
    if (root.done) units.push({ at: root.completedAt, tasks: [root, ...subtasks.filter(task => task.done)] });
    for (const task of subtasks) if (task.done && !root.done) units.push({ at: task.completedAt, tasks: [task] });
  }
  return units.sort((a, b) => b.at - a.at);
}

const encoder = new TextEncoder();
/** @param {string} str */
const utf8Bytes = str => {
  for (let i = 0; i < str.length; i++) {
    if (str.charCodeAt(i) >= 0x80) return encoder.encode(str).byteLength;
  }
  return str.length;
};
/** @param {ImportedTask} task */
const taskJsonBytes = task => {
  const { completedAt: _c, ...rest } = task;
  return utf8Bytes(JSON.stringify(rest)) + 20; // comma + worst-case "completedOrder":999999
};

/** @param {ImportedTask[][]} groups @param {Set<ImportedTask>} leftOut @returns {import('./model.js').Item[]} */
function listTasks(groups, leftOut) {
  const leftOutRootIds = new Set();
  for (const [root] of groups) if (leftOut.has(root)) leftOutRootIds.add(root.id);
  const tasks = [];
  for (const group of groups) {
    for (const raw of group) {
      if (leftOut.has(raw)) continue;
      const { completedAt: _c, ...task } = raw;
      // A subtask whose completed parent was left out becomes a task of its own.
      if (task.parentId && leftOutRootIds.has(task.parentId)) delete task.parentId;
      tasks.push(task);
    }
  }
  const order = completedUnits(groups).flatMap(unit => unit.tasks).filter(task => !leftOut.has(task));
  const byId = new Map(tasks.map(task => [task.id, task]));
  order.forEach((task, index) => { /** @type {import('./model.js').Item} */ (byId.get(task.id)).completedOrder = order.length - index; });
  return tasks;
}

/** @param {number} n @param {string} one */
const plural = (n, one, many = `${one}s`) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;

/**
 * Adds the lists to the workspace in a new Google Tasks category, or more than one when there
 * are over 30 lists. Only open tasks count toward the workspace's limits. When the workspace's size doesn't leave
 * room for everything, the oldest completed tasks are left out; open tasks are never left out.
 * @param {import('./model.js').Workspace} workspace
 * @param {ReturnType<typeof parseGoogleTasks>} lists
 */
export function importGoogleTasks(workspace, lists) {
  // A shared list's items are not in the workspace and don't count toward its total.
  const existingTasks = workspace.categories.reduce((n, category) => n + category.lists.reduce((m, list) => m
    + (typeof list.sharedId === 'string' ? 0 : list.tasks.filter(task => !task.done).length), 0), 0);
  const categoryCount = Math.max(1, Math.ceil(lists.length / LISTS_PER_CATEGORY));
  if (workspace.categories.length + categoryCount > MAX_CATEGORIES) {
    throw new WorkspaceLimitError(`You can have up to ${MAX_CATEGORIES} categories. Delete ${plural(workspace.categories.length + categoryCount - MAX_CATEGORIES, 'category', 'categories')} to make room for Google Tasks.`);
  }

  for (const { name, groups } of lists) {
    const open = groups.flat().filter(task => !task.done).length;
    if (open > TASKS_PER_LIST) throw new WorkspaceLimitError(`“${name}” has ${plural(open, 'open task')}. A Noticas list can have up to ${TASKS_PER_LIST} open tasks.`);
  }
  const allGroups = lists.flatMap(list => list.groups);
  const room = TASKS_PER_WORKSPACE - existingTasks;
  const open = allGroups.flat().filter(task => !task.done).length;
  if (open > room) {
    throw new WorkspaceLimitError(`Google Tasks has ${plural(open, 'open task')}, and Noticas has room for ${plural(Math.max(0, room), 'more open task', 'more open tasks')}: it holds up to ${TASKS_PER_WORKSPACE.toLocaleString('en')} open tasks and notes in all. Complete or delete some and try again.`);
  }

  const taken = new Set(workspace.categories.map(category => category.name.toLocaleLowerCase()));
  const categoryName = () => {
    for (let n = 1; ; n++) {
      const name = n === 1 ? GOOGLE_TASKS_CATEGORY : `${GOOGLE_TASKS_CATEGORY} ${n}`;
      if (!taken.has(name.toLocaleLowerCase()) && name.length <= CATEGORY_NAME_LIMIT) {
        taken.add(name.toLocaleLowerCase());
        return name;
      }
    }
  };
  const categoryIds = Array.from({ length: categoryCount }, () => uid());
  const categoryNames = Array.from({ length: categoryCount }, () => categoryName());
  const listIds = lists.map(() => uid());

  const allUnits = completedUnits(allGroups);
  const leftOut = new Set();
  const build = () => Array.from({ length: categoryCount }, (_, index) => ({
    id: categoryIds[index], name: categoryNames[index],
    lists: lists.slice(index * LISTS_PER_CATEGORY, (index + 1) * LISTS_PER_CATEGORY)
      .map((list, offset) => ({ id: listIds[index * LISTS_PER_CATEGORY + offset], name: list.name, tasks: listTasks(list.groups, leftOut) })),
  }));

  // Compute the byte budget once using only open tasks, then pick the newest completed-unit cutoff in O(U).
  const openOnlyLeftOut = new Set();
  for (const unit of allUnits) for (const task of unit.tasks) openOnlyLeftOut.add(task);
  const openCategories = Array.from({ length: categoryCount }, (_, index) => ({
    id: categoryIds[index], name: categoryNames[index],
    lists: lists.slice(index * LISTS_PER_CATEGORY, (index + 1) * LISTS_PER_CATEGORY)
      .map((list, offset) => ({ id: listIds[index * LISTS_PER_CATEGORY + offset], name: list.name, tasks: listTasks(list.groups, openOnlyLeftOut) })),
  }));
  const openWorkspace = { ...workspace, categories: [...workspace.categories, ...openCategories], selectedId: categoryIds[0] ?? workspace.selectedId };
  let baseBytes = Infinity;
  try { baseBytes = utf8Bytes(serializeBackup(openWorkspace)); }
  catch (error) {
    if (!(error instanceof WorkspaceLimitError) || error.code !== 'size') throw error;
  }

  let keepUnits = 0;
  if (baseBytes > MAX_WORKSPACE_BYTES) {
    if (!allUnits.length) {
      throw new WorkspaceLimitError('Google Tasks doesn’t fit: Noticas would be too full. Delete some tasks, notes or lists and try again.');
    }
  } else {
    let used = baseBytes;
    for (let i = 0; i < allUnits.length; i++) {
      let unitCost = 0;
      for (const task of allUnits[i].tasks) unitCost += taskJsonBytes(task);
      if (used + unitCost > MAX_WORKSPACE_BYTES) break;
      used += unitCost;
      keepUnits = i + 1;
    }
  }

  for (;;) {
    leftOut.clear();
    for (let i = keepUnits; i < allUnits.length; i++) {
      for (const task of allUnits[i].tasks) leftOut.add(task);
    }
    const categories = build();
    let next;
    try {
      next = transition(workspace, { type: 'category.import', categories });
    } catch (error) {
      if (!(error instanceof WorkspaceLimitError) || error.code !== 'size') throw error;
      if (keepUnits === 0) {
        throw new WorkspaceLimitError('Google Tasks doesn’t fit: Noticas would be too full. Delete some tasks, notes or lists and try again.');
      }
      keepUnits = Math.floor(keepUnits * 0.9);
      continue;
    }
    const imported = categories.flatMap(category => category.lists);
    const tasks = imported.flatMap(list => list.tasks);
    return {
      workspace: next, categories,
      lists: imported.length, tasks: tasks.length, completed: tasks.filter(task => task.done).length, leftOut: leftOut.size,
    };
  }
}
