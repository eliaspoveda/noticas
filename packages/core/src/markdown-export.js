// An export other apps can open: a .zip of Markdown files, made for Obsidian, Notion, Bear, Logseq and any app or
// editor that reads Markdown. Each category is a folder. A list's tasks are one file, a checklist with their
// subtasks beneath them; its notes are a folder of the same name with one file for each note, the way notes apps
// keep them.
// Pictures are JPEGs in `images/`, shown where they belong. Shared lists come along as the board shows them, except
// one that hasn't loaded, which would be empty. Recently deleted is left out, and the export can't be restored: a
// backup is for that. This module knows nothing about the DOM or about where the pictures come from.
import { groupTasks, isNote } from './model.js';
import { zipFiles } from './backup-archive.js';

const encoder = new TextEncoder();
const NAME_LIMIT = 80;
const IMAGES_FOLDER = 'images';

// A name every system accepts as a file or folder: no separators or characters Windows refuses, no leading or
// trailing dots or spaces, and none of the names Windows keeps for devices.
/** @param {string} name @param {string} fallback */
export function fileName(name, fallback) {
  // eslint-disable-next-line no-control-regex -- control characters are what is being removed.
  let clean = name.replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/^[.\s]+|[.\s]+$/g, '');
  if (clean.length > NAME_LIMIT) {
    let end = NAME_LIMIT;
    if (end > 0 && clean.charCodeAt(end - 1) >= 0xd800 && clean.charCodeAt(end - 1) <= 0xdbff) end -= 1;
    clean = clean.slice(0, end).replace(/[.\s]+$/, '');
  }
  if (!clean || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(clean)) clean = clean ? `${clean} (1)` : fallback;
  return clean;
}

// Hands out names that differ from each other once case is ignored, as they must on Windows and macOS.
function namer() {
  const used = new Set();
  // Given several extensions, the name is free with each of them.
  /** @param {string} name @param {string | string[]} [extension] */
  return (name, extension = '') => {
    const extensions = Array.isArray(extension) ? extension : [extension];
    for (let n = 1; ; n++) {
      const candidate = n === 1 ? name : `${name} ${n}`;
      const taken = extensions.map(each => `${candidate}${each}`.toLowerCase());
      if (taken.every(each => !used.has(each))) {
        for (const each of taken) used.add(each);
        return candidate;
      }
    }
  };
}

// Text placed where Markdown would read it as formatting, such as a task's title, keeps its characters as typed.
/** @param {string} text */
const inline = text => text.replace(/[\\`*_[\]<>]/g, '\\$&').replace(/\s*\n\s*/g, ' ');

// A note's or task's text keeps its lines: Noticas's bullets become Markdown's, and each line ends in a break
// unless a blank line or a list item follows, which Markdown starts on a line of its own anyway. A line after a list
// gets a blank line before it, or Markdown would take it as more of the last item.
/** @param {string} line */
const listItem = line => /^\s*(?:[-*+]|\d+[.)])\s/.test(line);
// Lines Markdown would turn into a heading, quote, divider or checkbox show as typed, as they do in Noticas.
// Raw HTML tags and scriptable link schemes are escaped so plain text stays plain text in Markdown viewers.
// Bullets typed as '- ' or '* ' stay lists, since Noticas shows those as bullets too.
/** @param {string} line */
const literalLine = line => line
  .replace(/^(\s*)(#{1,6}(?:\s|$)|>)/, '$1\\$2')
  .replace(/^(\s*)([-*_=])((?:\s*\2){2,}\s*)$/, '$1\\$2$3')
  .replace(/^(\s*[-*+]\s+)\[([ xX])\]/, '$1\\[$2]')
  .replace(/\](\(\s*<?(?:javascript|vbscript|data):)/gi, ']\\$1')
  .replace(/<(?=[a-zA-Z!/])/g, '\\<');
/** @param {string} text */
const textLines = text => text.replace(/\r\n?/g, '\n').trim().split('\n').map(line => literalLine(line.replace(/^(\s*)• /, '$1- ').trimEnd()));
/** @param {string} text */
const paragraphs = text => withBreaks(textLines(text));

/** @param {string[]} lines */
function withBreaks(lines) {
  return lines.flatMap((line, i) => {
    const next = lines[i + 1];
    if (next === undefined || !line || !next || listItem(next)) return [line];
    return listItem(line) ? [line, ''] : [`${line}  `];
  });
}

/** @param {import('./model.js').Item} item @param {string} up */
const imageLines = (item, up) => (item.images ?? []).map(image => `![](${up}${IMAGES_FOLDER}/${image.id}.jpg)`);

/** The ISO date, the time when there is one, and how it repeats. @param {import('./reminders.js').Reminder} reminder */
const plainReminder = reminder => [reminder.date, reminder.time].filter(Boolean).join(' ');

/**
 * @param {import('./model.js').Item} task
 * @param {number} depth
 * @param {(reminder: import('./reminders.js').Reminder) => string} describeReminder
 */
function taskLines(task, depth, describeReminder) {
  const indent = '  '.repeat(depth);
  // The details, reminder and pictures each start on a line of their own, as they do under the title.
  const body = withBreaks([
    ...(task.details.trim() ? textLines(task.details) : []),
    ...(task.reminder ? [`Reminder: ${describeReminder(task.reminder)}`] : []),
    ...imageLines(task, '../'),
  ]);
  const title = `${indent}- [${task.done ? 'x' : ' '}] ${inline(task.title.trim())}${body[0] && !listItem(body[0]) ? '  ' : ''}`;
  // Text under an item is indented to its title, so it belongs to the task.
  return [title, ...body.map(line => line ? `${indent}  ${line}` : '')];
}

/** @param {import('./model.js').List} list @param {(reminder: import('./reminders.js').Reminder) => string} describeReminder */
function tasksFile(list, describeReminder) {
  const { active, completed, parents } = groupTasks(list.tasks);
  const lines = [`# ${inline(list.name.trim())}`, ''];
  for (const task of [...active, ...completed]) lines.push(...taskLines(task, parents.has(task.id) ? 1 : 0, describeReminder));
  return `${lines.join('\n').trimEnd()}\n`;
}

// What a note is called: its title, or for a note without one, the start of its text.
/** @param {import('./model.js').Item} note */
function noteName(note) {
  if (note.title.trim()) return note.title.trim();
  return note.details.trim().split('\n')[0].replace(/^\s*• /, '').trim();
}

/** @param {import('./model.js').Item} note @param {(reminder: import('./reminders.js').Reminder) => string} describeReminder */
function noteFile(note, describeReminder) {
  const lines = [
    ...(note.title.trim() ? [`# ${inline(note.title.trim())}`, ''] : []),
    ...(note.details.trim() ? [...paragraphs(note.details), ''] : []),
    ...(note.reminder ? [`Reminder: ${describeReminder(note.reminder)}`, ''] : []),
    ...imageLines(note, '../../').flatMap(line => [line, '']),
  ];
  return `${lines.join('\n').trimEnd()}\n`;
}

/**
 * Every image the lists refer to, without those in Recently deleted.
 * @param {{ categories: import('./model.js').Category[] }} workspace
 */
function exportedImages({ categories }) {
  const images = new Map();
  for (const category of categories) for (const list of category.lists) if (!list.unavailable) for (const item of list.tasks) {
    for (const image of item.images ?? []) images.set(image.id, image);
  }
  return images;
}

/**
 * The Markdown files for a workspace, as paths and text, without the pictures.
 * @param {{ categories: import('./model.js').Category[] }} workspace
 * @param {{ describeReminder?: (reminder: import('./reminders.js').Reminder) => string }} [options]
 */
export function markdownFiles({ categories }, { describeReminder = plainReminder } = {}) {
  /** @type {{ name: string, text: string }[]} */
  const files = [];
  const categoryName = namer();
  categoryName(IMAGES_FOLDER);
  for (const category of categories) {
    // An archived category is exported with the rest, its folder marked as archived.
    const archived = Number.isSafeInteger(category.archivedAt);
    const folder = categoryName(fileName(archived ? `${category.name} (archived)` : category.name, 'Category'));
    const listName = namer();
    for (const list of category.lists) {
      if (list.unavailable) continue;
      const notes = list.tasks.filter(isNote);
      const tasks = list.tasks.filter(item => !isNote(item));
      // The file and the folder of one list share its name, which no other list's file or folder may take.
      const listArchived = !archived && Number.isSafeInteger(list.archivedAt);
      const base = listName(fileName(listArchived ? `${list.name} (archived)` : list.name, 'List'), ['.md', '']);
      if (tasks.length || !notes.length) files.push({ name: `${folder}/${base}.md`, text: tasksFile({ ...list, tasks }, describeReminder) });
      if (!notes.length) continue;
      const notesFolder = base;
      const name = namer();
      for (const note of notes) files.push({ name: `${folder}/${notesFolder}/${name(fileName(noteName(note), 'Note'), '.md')}.md`, text: noteFile(note, describeReminder) });
    }
  }
  return files;
}

/**
 * The .zip of a workspace as Markdown. `picture` gives an image's decrypted bytes, or null when they can't be had
 * now; `missing` counts those, and `unavailable` the shared lists left out because they haven't loaded.
 * @param {{ categories: import('./model.js').Category[] }} workspace
 * @param {(image: import('./images.js').ImageRef) => Promise<Uint8Array | null>} picture
 * @param {{ describeReminder?: (reminder: import('./reminders.js').Reminder) => string, progress?: (done: number, total: number) => void }} [options]
 */
export async function createMarkdownExport(workspace, picture, { describeReminder, progress } = {}) {
  /** @type {{ name: string, bytes: Uint8Array }[]} */
  const files = markdownFiles(workspace, { describeReminder }).map(file => ({ name: file.name, bytes: encoder.encode(file.text) }));
  const images = [...exportedImages(workspace).values()];
  let missing = 0;
  for (const [index, image] of images.entries()) {
    progress?.(index, images.length);
    const bytes = await picture(image).catch(() => null);
    if (bytes) files.push({ name: `${IMAGES_FOLDER}/${image.id}.jpg`, bytes });
    else missing += 1;
  }
  if (images.length) progress?.(images.length, images.length);
  const unavailable = workspace.categories.reduce((n, category) => n + category.lists.filter(list => list.unavailable).length, 0);
  return { bytes: zipFiles(files), files: files.length, images: images.length - missing, missing, unavailable };
}
