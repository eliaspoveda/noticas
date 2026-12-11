// The commands that read or change a workspace. Each is a pure step from one workspace to the next, built on the
// same transitions the app uses, so a change made here is one the app could have made.
import { parseArgs } from 'node:util';
import {
  groupTasks, isNotesList, isReminderDate, isSharedCategory, isSharedList, searchTasks, SHARED_LIST_UNAVAILABLE, SORT_ORDERS, splitBoard, taskChildren, transition, TRASH_DAYS, TRASH_LIMIT, uid,
} from '../../../packages/core/src/core.js';
import { CATEGORY_ICONS, suggestCategoryIcon } from '../../../packages/board/src/category-icons.js';
import { CommandError } from './account.js';
import {
  describeCategory, describeItem, describeList, describeShared, describeTrash, pick, records, SHARED_NOTE, sharedCategoryRef, sharedListRef, shortIds, visibleCategories, visibleTrash,
} from './workspace.js';

const text = { type: /** @type {const} */ ('string') };
const flag = { type: /** @type {const} */ ('boolean') };
const place = { before: text, after: text, first: flag, last: flag };
const reminderOptions = { date: text, time: text, every: text, unit: text, weekdays: text, until: text, count: text };
// A name for something a batch adds, so that a later line of the batch can refer to it as @name.
const named = { as: text };

const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

function wholeNumber(value, name) {
  if (!/^[1-9]\d{0,3}$/.test(value)) throw new CommandError(`--${name} takes a whole number from 1.`);
  return Number(value);
}

/** The reminder the flags describe, or undefined when there are none. */
function reminderFrom(values, date = values.date, time = values.time) {
  const repeats = ['every', 'unit', 'weekdays', 'until', 'count'].some(name => values[name] !== undefined);
  if (date === undefined) {
    if (time !== undefined || repeats) throw new CommandError('A reminder needs a date, as YYYY-MM-DD.');
    return undefined;
  }
  if (!isReminderDate(date)) throw new CommandError('Write the reminder date as YYYY-MM-DD.');
  const reminder = { date, ...(time !== undefined && { time }) };
  if (repeats) {
    const weekdays = values.weekdays?.split(',').map(day => {
      const index = /^[0-6]$/.test(day) ? Number(day) : WEEKDAYS.indexOf(day.trim().slice(0, 3).toLowerCase());
      if (index < 0) throw new CommandError('--weekdays takes days such as mon,wed,fri.');
      return index;
    });
    reminder.repeat = {
      every: values.every === undefined ? 1 : wholeNumber(values.every, 'every'),
      unit: values.unit ?? (weekdays ? 'week' : 'day'),
      ...(weekdays && { weekdays }),
      ...(values.until !== undefined && { until: values.until }),
      ...(values.count !== undefined && { count: wholeNumber(values.count, 'count') }),
    };
  }
  return reminder;
}

function chosenPlace(values) {
  const chosen = ['before', 'after', 'first', 'last'].filter(name => values[name] !== undefined && values[name] !== false);
  if (chosen.length > 1) throw new CommandError('Choose one of --before, --after, --first and --last.');
  return chosen[0];
}

// Where something lands among `others`, the collection without it.
function indexAmong(others, where, anchor) {
  if (where === 'first') return 0;
  if (where === 'last') return others.length;
  const index = others.indexOf(anchor);
  return where === 'before' ? index : index + 1;
}

/**
 * Runs one command against a workspace.
 * @param {any} state the workspace
 * @param {string[]} argv the command and its arguments
 * @param {{ scope?: string[] | null, names?: Map<string, string>, about?: (list: any) => { role: string | null, mine: boolean } }} [context]
 *   `scope` limits the CLI to some categories and gains any category the command adds; `names` carries the IDs a
 *   batch has named so far; `about` says what this account is on a shared list, when shared lists are shown.
 * @returns {{ state: any, output: any, changed: boolean }}
 */
export function execute(state, argv, context = {}) {
  const names = context.names ?? new Map();
  const name = [`${argv[0]} ${argv[1]}`, argv[0]].find(candidate => Object.hasOwn(commands, candidate));
  if (!name) throw new CommandError(`Unknown command "${argv.slice(0, 2).join(' ')}". Run \`noticas help\` for the list.`);
  const command = commands[name];
  let parsed;
  try {
    parsed = parseArgs({ args: argv.slice(name.split(' ').length), options: command.options ?? {}, allowPositionals: true, strict: true });
  } catch (error) {
    throw new CommandError(`${error.message} Usage: noticas ${command.usage}`);
  }
  const { values, positionals } = parsed;
  if (positionals.length < (command.least ?? 0) || positionals.length > (command.most ?? command.least ?? 0)) {
    throw new CommandError(`Usage: noticas ${command.usage}`);
  }

  let next = state;
  const scope = () => context.scope ?? null;
  const all = () => records(next, scope());
  const reference = value => value?.startsWith('@') ? names.get(value.slice(1)) ?? value : value;
  const find = (value, kind, what) => pick(kind ? all().filter(record => record.kind === kind) : all(), reference(value), what);
  const category = value => find(value, 'category', 'category');
  const list = value => find(value, 'list', 'list');
  const item = value => find(value, 'task', 'task or note');
  const address = record => ({ categoryId: record.category.id, ...(record.list && { listId: record.list.id }), ...(record.task && { taskId: record.task.id }) });

  // Applies one of the app's transitions. The category the app has open stays the one the person chose there.
  function apply(action) {
    const selected = next.selectedId;
    try { next = transition(next, action); }
    catch (error) { throw new CommandError(error.message === SHARED_LIST_UNAVAILABLE ? UNAVAILABLE_CHANGE : error.message); }
    if (next.selectedId !== selected && next.categories.some(entry => entry.id === selected)) next = { ...next, selectedId: selected };
  }
  function added(id) {
    if (values.as) names.set(values.as, id);
    return { id: shortIds(next)(id) };
  }
  // The trash has room for so many deletions; one more can push the oldest out for good.
  function deleted(action) {
    const before = next.trash;
    apply(action);
    const kept = new Set(next.trash.map(entry => entry.entity.id));
    const dropped = before.filter(entry => !kept.has(entry.entity.id)).length;
    return {
      deleted: true, restoreWith: 'noticas restore',
      ...(dropped && { note: `The trash keeps deletions for ${TRASH_DAYS} days, up to the last ${TRASH_LIMIT}. ${dropped === 1 ? 'The oldest one was' : `The ${dropped} oldest were`} removed for good to make room.` }),
    };
  }

  // Moves a task or note, with its subtasks. The array a list keeps holds completed tasks too, so the place is
  // worked out among the tasks that stay.
  function moveItem(record, options, where) {
    const { task } = record;
    const source = record.list;
    const beside = where === 'before' || where === 'after' ? item(options[where]) : null;
    const under = options['subtask-of'] === undefined ? null : item(options['subtask-of']);
    // Without --list, it goes to the list of the task it is placed beside or under.
    const destination = options.list === undefined ? under ?? beside ?? record : list(options.list);
    const target = destination.list;
    const children = taskChildren(source.tasks, task.id);
    const moving = new Set([task, ...children]);
    const others = target.tasks.filter(other => !moving.has(other));
    const anchor = beside?.task ?? null;
    if (anchor && !others.includes(anchor)) {
      throw new CommandError(`--${where} takes another task or note in the list it is moving to.`);
    }
    const action = { type: 'task.move', ...address(record), toCategoryId: destination.category.id, toListId: target.id, withSubtasks: children.length > 0 };

    if (isNotesList(target) || isNotesList(source)) {
      if (under) throw new CommandError('Notes have no subtasks.');
      apply({ ...action, index: indexAmong(others, where ?? 'first', anchor) });
      return;
    }
    if (task.done) {
      if (where || under) throw new CommandError('Completed tasks are listed by when they were completed. Reopen the task to place it.');
      apply({ ...action, index: 0, done: true, completedIndex: 0 });
      return;
    }

    const grouped = groupTasks(others).parents;
    let parent = null;
    if (under) parent = under.task;
    else if (anchor && grouped.has(anchor.id)) parent = others.find(other => other.id === grouped.get(anchor.id));
    if (parent) {
      if (!others.includes(parent)) throw new CommandError('A subtask goes under a task in the list it is moving to.');
      if (parent.done || grouped.has(parent.id)) throw new CommandError('Subtasks go under an open task that is not a subtask itself.');
      // Its completed subtasks, if that is all it has, go to the new parent.
      if (children.some(child => !child.done)) throw new CommandError('A task with open subtasks cannot become a subtask. Move them out first.');
      if (anchor && grouped.get(anchor.id) !== parent.id) throw new CommandError(`--${where} takes one of that task’s subtasks.`);
      const start = others.indexOf(parent) + 1;
      let end = start;
      while (others[end] && (grouped.get(others[end].id) === parent.id || others[end].done)) end++;
      const index = anchor ? indexAmong(others, where, anchor) : where === 'first' ? start : end;
      apply({ ...action, index, parentId: parent.id });
      const moved = next.categories.flatMap(entry => entry.lists).find(entry => entry.id === target.id);
      if (groupTasks(moved.tasks).parents.get(task.id) !== parent.id) throw new CommandError('The task could not be placed under that task.');
      return;
    }
    if (anchor?.done) throw new CommandError(`--${where} takes an open task.`);
    let index = indexAmong(others, where ?? 'first', anchor);
    // After a task means after its subtasks too, and any completed ones kept among them.
    if (where === 'after') while (others[index] && (grouped.get(others[index].id) === anchor.id || others[index].done)) index++;
    apply({ ...action, index });
  }

  const output = command.run({
    values, positionals, find, category, list, item, address, apply, added, deleted, moveItem,
    get state() { return next; },
    scope, context, id: () => shortIds(next), about: context.about, refer: list => sharedListRef(shortIds(next)(list.id)),
  });
  if (next !== state) {
    checkSharedLists(state, next, context.about, list => sharedListRef(shortIds(state)(list.id)));
    checkSharedCategories(state, next, category => sharedCategoryRef(shortIds(state)(category.id)));
  }
  return { state: next, output, changed: next !== state };
}

const UNAVAILABLE_CHANGE = 'That shared list isn’t available on this computer right now, so it can’t be changed. Try again later, or open it in the Noticas app.';
// These sentences name a shared list by its ID (`refer`): its name is other people's text, which doesn't belong
// inside the command line's own words.
const capital = text => text[0].toUpperCase() + text.slice(1);
const sharedKind = (list, refer) => `${capital(refer(list))} is shared with other people, so it stays a ${isNotesList(list) ? 'notes' : 'tasks'} list.`;
const onlyInApp = (list, refer) => `${capital(refer(list))} is shared with other people, so it can only be deleted or left in the Noticas app.`;
const onlyItems = (category, refer) => `${capital(refer(category))} is shared with other people, so here only the tasks and notes in its lists can be changed. Rename it, and add, rename, move or reorder its lists, in the Noticas app.`;
const sharedListsOf = state => new Map(state.categories.flatMap(category => category.lists).filter(isSharedList).map(list => [list.sharedId, list]));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Refuses a change to a shared list that the apps wouldn't make for this person: to a list that hasn't loaded or
 * can't be read, which the board holds without its items; to the items of a list they can only view; to the kind
 * of a list, which nobody changes once it is shared.
 * Everything else goes to the engine, which saves each list on its own.
 */
function checkSharedLists(before, after, about, refer) {
  const was = sharedListsOf(before);
  if (!was.size) return;
  const now = sharedListsOf(after);
  const contents = [splitBoard(before).lists, splitBoard(after).lists];
  for (const [sharedId, list] of was) {
    const next = now.get(sharedId);
    // Deleting a shared list, or the category that holds one, is refused before it gets here.
    if (!next) throw new CommandError(onlyInApp(list, refer));
    if (list.unavailable) {
      if (next.name !== list.name || next.kind !== list.kind || next.tasks.length) {
        throw new CommandError(UNAVAILABLE_CHANGE.replace('That shared list', capital(refer(list))));
      }
      continue;
    }
    const [from, to] = contents.map(lists => lists.get(sharedId));
    const items = content => content && { name: content.name, kind: content.kind, tasks: content.tasks };
    if (!same(items(from), items(to))) {
      if (about?.(list).role === 'viewer') throw new CommandError(`${capital(refer(list))} was shared with you to view only, so its tasks and notes can’t be changed. Your own reminders on its tasks can.`);
      if (from?.kind !== to?.kind) throw new CommandError(sharedKind(list, refer));
    }
  }
}

/**
 * In a shared category the command line changes tasks and notes in its lists, and nothing else: the category's
 * name and icon, which lists it holds, their names and their order are everyone's, and changing them stays in the
 * apps, which bring a list in with its pictures and say what the server refused. So a command that would rename
 * the category, or add, rename, move or reorder its lists, or move a list in or out, is refused, whichever
 * command it is. Where the category stands on the person's own board is theirs.
 */
function checkSharedCategories(before, after, refer) {
  const shape = category => category && { name: category.name, icon: category.icon ?? null, lists: category.lists.map(list => [list.id, list.name]) };
  for (const category of before.categories) {
    if (!isSharedCategory(category)) continue;
    const next = after.categories.find(each => each.sharedCategoryId === category.sharedCategoryId);
    if (!same(shape(category), shape(next))) throw new CommandError(onlyItems(category, refer));
  }
}

// A reminder on a task in a shared list is the person's own and never repeats: the model drops the repeat, so
// asking for one is refused rather than dropped without a word.
function noRepeatIn(list, reminder, refer) {
  if (reminder?.repeat && isSharedList(list)) {
    throw new CommandError(`A reminder on a task in a shared list is yours alone and doesn’t repeat, so ${refer(list)} can’t hold a repeating one. Give it a date without --every, --unit, --weekdays, --until or --count.`);
  }
}

const commands = {
  show: {
    usage: 'show [<id>] [--completed] [--brief]', most: 1, options: { completed: flag, brief: flag },
    run({ values, positionals, find, state, scope, id, about }) {
      const options = { completed: values.completed, brief: values.brief, about };
      // Whatever shows a shared list says whose text it is.
      const noted = (output, lists) => lists.some(isSharedList) ? { note: SHARED_NOTE, ...output } : output;
      if (!positionals.length) {
        const categories = visibleCategories(state, scope());
        return noted({ categories: categories.map(entry => describeCategory(entry, id(), options)) }, categories.flatMap(entry => entry.lists));
      }
      const record = find(positionals[0]);
      if (record.kind === 'category') return noted(describeCategory(record.category, id(), options), record.category.lists);
      if (record.kind === 'list') return noted({ ...describeList(record.list, id(), options), category: { id: id()(record.category.id), name: record.category.name } }, [record.list]);
      return noted(describeItem(record, id(), about), [record.list]);
    },
  },
  search: {
    usage: 'search <words>', least: 1, most: Infinity,
    run({ positionals, state, scope, id, about }) {
      const visible = { categories: visibleCategories(state, scope()) };
      return searchTasks(visible, positionals.join(' ')).map(({ category, list, task, excerpt }) => ({
        id: id()(task.id), ...(task.title && { title: task.title }), ...(excerpt && { excerpt }), ...(task.done && { done: true }),
        list: { id: id()(list.id), name: list.name, ...describeShared(list, about) }, category: { id: id()(category.id), name: category.name },
      }));
    },
  },
  trash: {
    usage: 'trash',
    run: ({ state, scope, id }) => describeTrash(state, scope(), id()),
  },
  restore: {
    usage: 'restore [<id>]', most: 1,
    run({ positionals, state, scope, apply, id }) {
      const entries = visibleTrash(state, scope()).map(entry => ({ id: entry.entity.id, entry }));
      if (!entries.length) throw new CommandError('The trash is empty.');
      const { entry } = positionals.length ? pick(entries, positionals[0], 'deleted item') : entries.at(-1);
      // The trash holds the deletions of every shared list too, and the latest of those may be another person's:
      // it is restored only when it is asked for by its ID.
      if (!positionals.length && entry.shared) {
        throw new CommandError(`The latest deletion is from a shared list, where someone else may have deleted it. To restore it, give its ID: \`noticas restore ${id()(entry.entity.id)}\`.`);
      }
      apply({ type: 'undo', deletedId: entry.entity.id });
      return { restored: id()(entry.entity.id) };
    },
  },

  'category add': {
    usage: 'category add <name> [--icon <icon>]', least: 1, options: { icon: text, ...named },
    run({ values, positionals, apply, added, context }) {
      const id = uid();
      apply({ type: 'category.add', id, name: positionals[0], icon: iconFrom(values.icon) ?? suggestCategoryIcon(positionals[0]) });
      // A CLI limited to some categories can see the ones it makes.
      context.scope?.push(id);
      return added(id);
    },
  },
  'category edit': {
    usage: 'category edit <id> [--name <name>] [--icon <icon>]', least: 1, options: { name: text, icon: text },
    run({ values, positionals, category, address, apply }) {
      const record = category(positionals[0]);
      if (values.name === undefined && values.icon === undefined) throw new CommandError('Give a new --name or --icon.');
      apply({ type: 'category.rename', ...address(record), name: values.name ?? record.category.name, icon: iconFrom(values.icon) });
      return { ok: true };
    },
  },
  'category move': {
    usage: 'category move <id> (--before <id> | --after <id> | --first | --last)', least: 1, options: place,
    run({ values, positionals, category, address, apply, state }) {
      const record = category(positionals[0]);
      const where = chosenPlace(values);
      if (!where) throw new CommandError('Say where: --before <id>, --after <id>, --first or --last.');
      const anchor = values[where] === true ? null : category(values[where]).category;
      if (anchor === record.category) throw new CommandError(`--${where} takes another category.`);
      apply({ type: 'category.move', ...address(record), index: indexAmong(state.categories.filter(entry => entry !== record.category), where, anchor) });
      return { ok: true };
    },
  },
  'category delete': {
    usage: 'category delete <id>', least: 1,
    run({ positionals, category, address, deleted, id }) {
      const record = category(positionals[0]);
      if (isSharedCategory(record.category)) {
        throw new CommandError(`${capital(sharedCategoryRef(id()(record.category.id)))} is shared with other people, so it can’t be deleted here. Delete it in the Noticas app, for you or for everyone.`);
      }
      if (record.category.lists.some(isSharedList)) {
        throw new CommandError(`“${record.category.name}” holds a list you share with other people, so it can’t be deleted here. Move the shared list to another category first, or delete the category in the Noticas app, which asks what happens to each shared list.`);
      }
      return deleted({ type: 'category.delete', ...address(record) });
    },
  },

  'list add': {
    usage: 'list add <category> <name> [--notes]', least: 2, options: { notes: flag, ...named },
    run({ values, positionals, category, address, apply, added }) {
      const id = uid();
      apply({ type: 'list.add', ...address(category(positionals[0])), id, name: positionals[1], ...(values.notes && { kind: 'notes' }) });
      return added(id);
    },
  },
  'list edit': {
    usage: 'list edit <id> [--name <name>] [--kind tasks|notes] [--sort manual|name|reminder]', least: 1, options: { name: text, kind: text, sort: text },
    run({ values, positionals, list, address, apply, refer }) {
      const record = list(positionals[0]);
      if (values.name === undefined && values.kind === undefined && values.sort === undefined) throw new CommandError('Give a new --name, --kind or --sort.');
      if (values.kind !== undefined && !['tasks', 'notes'].includes(values.kind)) throw new CommandError('--kind is tasks or notes.');
      if (values.sort !== undefined && !SORT_ORDERS.includes(values.sort)) throw new CommandError('--sort is manual, name or reminder.');
      if (values.sort === 'reminder' && (values.kind ?? (isNotesList(record.list) ? 'notes' : 'tasks')) === 'notes') {
        throw new CommandError('Notes have no reminders: sort a notes list by manual or name.');
      }
      if (values.kind !== undefined && isSharedList(record.list) && values.kind !== (isNotesList(record.list) ? 'notes' : 'tasks')) {
        throw new CommandError(sharedKind(record.list, refer));
      }
      if (values.name !== undefined) apply({ type: 'list.rename', ...address(record), name: values.name });
      if (values.kind !== undefined) apply({ type: 'list.kind', ...address(record), kind: values.kind });
      if (values.sort !== undefined) apply({ type: 'list.sort', ...address(record), sortOrder: values.sort });
      return { ok: true };
    },
  },
  'list move': {
    usage: 'list move <id> [--category <id>] [--before <id> | --after <id> | --first | --last]', least: 1, options: { category: text, ...place },
    run({ values, positionals, list, category, address, apply, id }) {
      const record = list(positionals[0]);
      const where = chosenPlace(values);
      if (!where && values.category === undefined) throw new CommandError('Say where: --category <id>, --before <id>, --after <id>, --first or --last.');
      const anchor = where === 'before' || where === 'after' ? list(values[where]) : null;
      const destination = values.category !== undefined ? category(values.category).category : anchor?.category ?? record.category;
      // Which lists a shared category holds, and in what order, is changed in the apps (checkSharedCategories).
      const shared = [record.category, destination].find(isSharedCategory);
      if (shared) throw new CommandError(onlyItems(shared, each => sharedCategoryRef(id()(each.id))));
      if (anchor && (anchor.list === record.list || anchor.category !== destination)) throw new CommandError(`--${where} takes another list in the category it is moving to.`);
      const others = destination.lists.filter(entry => entry !== record.list);
      apply({ type: 'list.move', ...address(record), toCategoryId: destination.id, index: indexAmong(others, where ?? 'last', anchor?.list) });
      return { ok: true };
    },
  },
  'list delete': {
    usage: 'list delete <id>', least: 1,
    run({ positionals, list, address, deleted, refer }) {
      const record = list(positionals[0]);
      if (isSharedList(record.list)) throw new CommandError(onlyInApp(record.list, refer));
      return deleted({ type: 'list.delete', ...address(record) });
    },
  },
  'list clear-completed': {
    usage: 'list clear-completed <id>', least: 1,
    run({ positionals, list, address, apply }) {
      const record = list(positionals[0]);
      const removed = record.list.tasks.filter(task => task.done).length;
      apply({ type: 'list.delete-completed', ...address(record) });
      // The app removes these for good as well; only the backup made before the command still has them.
      const everyone = isSharedList(record.list) ? ', for everyone on the list,' : '';
      return { removed, ...(removed && { note: `Completed tasks are removed for good${everyone} not moved to the trash.` }) };
    },
  },

  'task add': {
    usage: 'task add (<list> | --subtask-of <task>) [<title>] [--details <text>] [--date <YYYY-MM-DD> [--time <HH:MM>] [--every <n>] [--unit day|week|month|year] [--weekdays mon,wed] [--until <date>] [--count <n>]] [--before <id> | --after <id> | --first | --last]',
    most: 2, options: { 'subtask-of': text, details: text, ...reminderOptions, ...place, ...named },
    run({ values, positionals, list, item, find, address, apply, added, moveItem, refer }) {
      const id = uid();
      const where = chosenPlace(values);
      const reminder = reminderFrom(values);
      if (values['subtask-of'] !== undefined) {
        if (positionals.length !== 1) throw new CommandError('Give the subtask’s title: noticas task add --subtask-of <task> <title>');
        const parent = item(values['subtask-of']);
        if (isNotesList(parent.list)) throw new CommandError('Notes have no subtasks.');
        noRepeatIn(parent.list, reminder, refer);
        apply({ type: 'task.subtask.add', ...address(parent), id, title: positionals[0], details: values.details ?? '' });
        const created = () => find(id, 'task');
        try { created(); } catch { throw new CommandError('A subtask cannot have subtasks of its own.'); }
        if (reminder) apply({ type: 'task.reminder', ...address(created()), reminder });
        if (where) moveItem(created(), values, where);
        return added(id);
      }
      if (!positionals.length) throw new CommandError('Say which list: noticas task add <list> <title>');
      const record = list(positionals[0]);
      const notes = isNotesList(record.list);
      if (notes && reminder) throw new CommandError('Notes have no reminders.');
      noRepeatIn(record.list, reminder, refer);
      if (positionals.length < 2 && !(notes && values.details)) throw new CommandError(notes ? 'Give the note a title or --details.' : 'Give the task a title.');
      apply({ type: 'task.add', ...address(record), id, title: positionals[1] ?? '', details: values.details ?? '', ...(reminder && { reminder }) });
      // New tasks and notes go to the top, as in the app, unless a place is given.
      if (where && where !== 'first') moveItem(find(id, 'task'), values, where);
      return added(id);
    },
  },
  'task edit': {
    usage: 'task edit <id> [--title <title>] [--details <text>]', least: 1, options: { title: text, details: text },
    run({ values, positionals, item, address, apply }) {
      const record = item(positionals[0]);
      if (values.title === undefined && values.details === undefined) throw new CommandError('Give a new --title or --details.');
      apply({ type: 'task.edit', ...address(record), title: values.title ?? record.task.title, details: values.details ?? record.task.details });
      return { ok: true };
    },
  },
  'task done': { usage: 'task done <id>', least: 1, run: context => complete(context, true) },
  'task reopen': { usage: 'task reopen <id>', least: 1, run: context => complete(context, false) },
  'task remind': {
    usage: 'task remind <id> (<YYYY-MM-DD> [<HH:MM>] [--every <n>] [--unit day|week|month|year] [--weekdays mon,wed] [--until <date>] [--count <n>] | --clear)',
    least: 1, most: 3, options: { clear: flag, every: text, unit: text, weekdays: text, until: text, count: text },
    run({ values, positionals, item, address, apply, refer }) {
      const record = item(positionals[0]);
      if (isNotesList(record.list)) throw new CommandError('Notes have no reminders.');
      const reminder = reminderFrom(values, positionals[1], positionals[2]);
      if (Boolean(reminder) === Boolean(values.clear)) throw new CommandError('Give a date as YYYY-MM-DD, or --clear to remove the reminder.');
      noRepeatIn(record.list, reminder, refer);
      apply({ type: 'task.reminder', ...address(record), reminder: reminder ?? null });
      return { ok: true };
    },
  },
  'task move': {
    usage: 'task move <id> [--list <id> | --subtask-of <task>] [--before <id> | --after <id> | --first | --last]',
    least: 1, options: { list: text, 'subtask-of': text, ...place },
    run({ values, positionals, item, moveItem, find }) {
      const where = chosenPlace(values);
      if (!where && values.list === undefined && values['subtask-of'] === undefined) {
        throw new CommandError('Say where: --list <id>, --subtask-of <task>, --before <id>, --after <id>, --first or --last.');
      }
      const record = item(positionals[0]);
      moveItem(record, values, where);
      // As in the app, a task that lands in a shared list keeps its reminder as the person's own, without the repeat.
      const landed = find(record.task.id, 'task');
      if (record.task.reminder?.repeat && !landed.task.reminder?.repeat && isSharedList(landed.list)) {
        return { ok: true, note: `Its reminder no longer repeats: a reminder on a task in a shared list is yours alone.` };
      }
      return { ok: true };
    },
  },
  'task delete': {
    usage: 'task delete <id>', least: 1,
    run: ({ positionals, item, address, deleted }) => deleted({ type: 'task.delete', ...address(item(positionals[0])) }),
  },
};
// A note is kept the way a task is, so the same commands work on both.
for (const verb of ['add', 'edit', 'move', 'delete']) {
  commands[`note ${verb}`] = { ...commands[`task ${verb}`], usage: commands[`task ${verb}`].usage.replace('task', 'note') };
}

function iconFrom(icon) {
  if (icon !== undefined && !CATEGORY_ICONS.includes(icon)) throw new CommandError(`Choose an icon from: ${CATEGORY_ICONS.join(', ')}.`);
  return icon;
}

function complete({ positionals, item, address, apply }, done) {
  const record = item(positionals[0]);
  if (isNotesList(record.list)) throw new CommandError('Notes cannot be completed.');
  if (record.task.done !== done) apply({ type: 'task.toggle', ...address(record) });
  return { ok: true };
}

/** One line per command, for `noticas help`. */
export const usages = Object.values(commands).map(command => command.usage);
