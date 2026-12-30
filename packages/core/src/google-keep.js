// Import from a Google Takeout export of Google Keep. Everything runs on the device, because
// the workspace is end-to-end encrypted and the server never sees notes, tasks or images.
//
// Takeout's Keep folder contains one .json file per note/checklist alongside any image or audio
// attachments: { title, textContent, listContent: [{ text, isChecked }], labels: [{ name }],
// attachments: [{ filePath, mimetype }], annotations: [{ title, url }], isPinned, isArchived,
// isTrashed, createdTimestampUsec, userEditedTimestampUsec }.
import { CATEGORY_NAME_LIMIT, LIST_NAME_LIMIT, TITLE_LIMIT, hasListTitleText, oneLine, transition, uid } from './model.js';
import { MAX_WORKSPACE_BYTES, WorkspaceLimitError, serializeBackup } from './workspace-backup.js';
import { MAX_IMAGES_PER_ITEM, newImage } from './images.js';
import { isZip, readZip } from './backup-archive.js';

// A Keep Takeout .zip often includes photos, so allow up to the same 128 MB cap as Noticas backups.
export const MAX_GOOGLE_KEEP_FILE_BYTES = 128 * 1024 * 1024;
const MAX_GOOGLE_KEEP_JSON_BYTES = 4 * 1024 * 1024;
const MAX_GOOGLE_KEEP_TOTAL_JSON_BYTES = 64 * 1024 * 1024;
const MAX_GOOGLE_KEEP_JSON_ENTRIES = 10_000;
export const MAX_GOOGLE_KEEP_IMAGE_BYTES = 20 * 1024 * 1024;
export const GOOGLE_KEEP_CATEGORY = 'Google Keep';
export const KEEP_UNLABELED_LIST = 'Notes';
export const KEEP_ARCHIVE_LIST = 'Archive from Keep';
const LISTS_PER_CATEGORY = 30;
const MAX_CATEGORIES = 25;
const TASKS_PER_LIST = 500;
const TASKS_PER_WORKSPACE = 2000;
const DETAILS_LIMIT = 10000;
const MAX_SAFE_INT = Number.MAX_SAFE_INTEGER;

const IMAGE_EXTENSIONS = /\.(?:jpe?g|png|webp|gif)$/i;
const KEEP_SCHEMA_KEYS = [
  'textContent', 'listContent', 'isTrashed', 'isArchived', 'isPinned',
  'userEditedTimestampUsec', 'createdTimestampUsec', 'color', 'attachments', 'labels', 'annotations',
];

/**
 * A note as Keep writes it. Nothing about it has been checked but that it is an object.
 * @typedef {Record<string, import('./model.js').Untrusted>} SourceNote
 * @typedef {{ dir: string, filePath: string, mimetype: string }} Attachment
 * @typedef {import('./model.js').Item & { completedAt: number, attachments?: Attachment[] }} ImportedItem
 *   With when it was completed, or 0, and the pictures it had.
 */

export class GoogleKeepFileError extends Error {}
const notGoogleKeep = () => new GoogleKeepFileError('This isn’t a Google Keep export. Choose the .zip file from Google Takeout, or a Keep .json file.');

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
const usecToMs = value => {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isFinite(n) || n <= 0) return 0;
  const ms = Math.floor(n / 1000);
  return ms > 0 && ms <= MAX_SAFE_INT ? ms : 0;
};

/** @param {string} path */
const normalizePath = path => String(path ?? '').replace(/\\/g, '/').replace(/^\/+/, '');
/** @param {string} path */
const dirOf = path => {
  const norm = normalizePath(path);
  const slash = norm.lastIndexOf('/');
  return slash >= 0 ? norm.slice(0, slash + 1) : '';
};
/** @param {string} path */
const baseOf = path => {
  const norm = normalizePath(path);
  const slash = norm.lastIndexOf('/');
  return slash >= 0 ? norm.slice(slash + 1) : norm;
};

// Keep Takeout occasionally writes `.jpeg` in filePath while the zip entry is `.jpg` (or vice versa).
/** @param {string} name */
function jpegVariants(name) {
  const lower = name.toLowerCase();
  if (lower.endsWith('.jpeg')) return [lower, `${lower.slice(0, -5)}.jpg`];
  if (lower.endsWith('.jpg')) return [lower, `${lower.slice(0, -4)}.jpeg`];
  return [lower];
}

/** @param {string} filePath @param {string} mimetype */
function isImageAttachment(filePath, mimetype) {
  if (typeof mimetype === 'string' && mimetype.trim()) {
    return mimetype.trim().toLowerCase().startsWith('image/');
  }
  return typeof filePath === 'string' && IMAGE_EXTENSIONS.test(filePath.trim());
}

/**
 * Reads a Google Keep Takeout .zip (or a single Keep .json file).
 * @param {Blob} file
 */
export async function readGoogleKeepFile(file) {
  if (file.size > MAX_GOOGLE_KEEP_FILE_BYTES) {
    throw new GoogleKeepFileError('Choose a file of 128 MB or smaller.');
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!isZip(bytes)) {
    return {
      notes: [{ json: new TextDecoder().decode(bytes), dir: '' }],
      hasAttachment: () => false,
      readAttachment: async () => null,
    };
  }
  return unzipKeepExport(bytes);
}

/** @param {Uint8Array<ArrayBuffer>} bytes */
async function unzipKeepExport(bytes) {
  let entries;
  try { entries = readZip(bytes); }
  catch { throw notGoogleKeep(); }

  const usable = entries.filter(entry => {
    const name = normalizePath(entry.name);
    return name && !name.endsWith('/') && !/(^|\/)__MACOSX\//i.test(name);
  });

  const keepDirJsons = usable.filter(entry => /(^|\/)Keep\/[^/]+\.json$/i.test(normalizePath(entry.name)));
  const jsonEntries = keepDirJsons.length
    ? keepDirJsons
    : usable.filter(entry => {
      const name = normalizePath(entry.name);
      return /\.json$/i.test(name) && !/(^|\/)(?:Tasks|archive_browser)\.json$/i.test(name);
    });

  if (!jsonEntries.length) {
    throw new GoogleKeepFileError('This .zip has no Google Keep notes in it. In Google Takeout, select Keep and export again.');
  }

  /** @type {Map<string, ReturnType<typeof readZip>[number]>} */
  const byPath = new Map();
  /** @type {Map<string, ReturnType<typeof readZip>[number]>} */
  const byBase = new Map();
  for (const entry of usable) {
    const norm = normalizePath(entry.name);
    if (/\.json$/i.test(norm) || /\.html?$/i.test(norm)) continue;
    const lower = norm.toLowerCase();
    if (!byPath.has(lower)) byPath.set(lower, entry);
    const base = baseOf(norm).toLowerCase();
    if (base && !byBase.has(base)) byBase.set(base, entry);
  }

  /** @param {string} dir @param {string} filePath */
  const findEntry = (dir, filePath) => {
    const rel = normalizePath(filePath);
    if (!rel) return null;
    for (const candidate of jpegVariants(dir + rel)) {
      const hit = byPath.get(candidate);
      if (hit) return hit;
    }
    for (const candidate of jpegVariants(rel)) {
      const hit = byPath.get(candidate);
      if (hit) return hit;
    }
    const base = baseOf(rel);
    for (const candidate of jpegVariants(base)) {
      const hit = byBase.get(candidate);
      if (hit) return hit;
    }
    return null;
  };

  if (jsonEntries.length > MAX_GOOGLE_KEEP_JSON_ENTRIES) {
    throw new GoogleKeepFileError('The Google Takeout file could not be opened. Download it again and try once more.');
  }

  const decoder = new TextDecoder();
  /** @type {Array<{ json: string, dir: string }>} */
  const notes = [];
  let totalJsonBytes = 0;
  for (const entry of jsonEntries) {
    const remaining = MAX_GOOGLE_KEEP_TOTAL_JSON_BYTES - totalJsonBytes;
    if (remaining <= 0) {
      throw new GoogleKeepFileError('The Google Takeout file could not be opened. Download it again and try once more.');
    }
    let data;
    try { data = await entry.read(Math.min(MAX_GOOGLE_KEEP_JSON_BYTES, remaining)); }
    catch { throw new GoogleKeepFileError('The Google Takeout file could not be opened. Download it again and try once more.'); }
    totalJsonBytes += data.byteLength;
    notes.push({ json: decoder.decode(data), dir: dirOf(entry.name) });
  }

  return {
    notes,
    /** @param {string} dir @param {string} filePath */
    hasAttachment: (dir, filePath) => Boolean(findEntry(dir, filePath)),
    /** @param {string} dir @param {string} filePath */
    readAttachment: async (dir, filePath) => {
      const entry = findEntry(dir, filePath);
      if (!entry) return null;
      try { return await entry.read(MAX_GOOGLE_KEEP_IMAGE_BYTES); }
      catch { return null; }
    },
  };
}

/** @param {unknown} data @returns {data is SourceNote} */
function isKeepObject(data) {
  return data !== null && typeof data === 'object' && !Array.isArray(data)
    && KEEP_SCHEMA_KEYS.some(key => key in data);
}

/** @param {SourceNote} note @param {string} title @param {string} details */
function annotationLines(note, title, details) {
  if (!Array.isArray(note.annotations)) return [];
  const existing = `${title}\n${details}`;
  const seen = new Set();
  const lines = [];
  for (const ann of note.annotations) {
    const url = typeof ann?.url === 'string' ? ann.url.trim() : '';
    if (!url || !/^https?:\/\/\S+$/i.test(url)) continue;
    if (seen.has(url) || existing.includes(url)) continue;
    seen.add(url);
    const label = oneLine(clean(ann.title));
    lines.push(label && label !== url ? `${label}: ${url}` : url);
  }
  return lines;
}

/** @param {string} raw */
function listNameOf(raw) {
  const cleaned = clean(raw).replace(/\s+/g, ' ');
  const base = hasListTitleText(cleaned) ? cleaned : cleaned ? `${cleaned} Untitled list` : 'Untitled list';
  return shorten(base, LIST_NAME_LIMIT);
}

/**
 * Parses a Google Keep export (from `readGoogleKeepFile`, or a single JSON string / array of JSON strings).
 * @param {string | string[] | Awaited<ReturnType<typeof readGoogleKeepFile>>} source
 */
export function parseGoogleKeep(source) {
  const normalized = typeof source === 'string'
    ? { notes: [{ json: source, dir: '' }], hasAttachment: () => false, readAttachment: async () => null }
    : Array.isArray(source)
      ? { notes: source.map(json => ({ json, dir: '' })), hasAttachment: () => false, readAttachment: async () => null }
      : source;

  if (!normalized || !Array.isArray(normalized.notes) || !normalized.notes.length) {
    throw notGoogleKeep();
  }

  let validKeepCount = 0;
  let skippedAttachments = 0;
  let imageCount = 0;

  /** @type {Map<string, { name: string, rank: number, groups: { pinned: boolean, sortTime: number, items: ImportedItem[] }[] }>} */
  const buckets = new Map();
  /** @param {string} key @param {string} name @param {number} rank */
  const bucketFor = (key, name, rank) => {
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { name, rank, groups: [] };
      buckets.set(key, bucket);
    }
    return bucket;
  };

  for (const { json, dir } of normalized.notes) {
    let note;
    try { note = JSON.parse(json); }
    catch { continue; }
    if (!isKeepObject(note)) continue;
    validKeepCount += 1;
    if (note.isTrashed === true) continue;

    const archived = note.isArchived === true;
    const pinned = note.isPinned === true;
    const created = usecToMs(note.createdTimestampUsec);
    const edited = usecToMs(note.userEditedTimestampUsec);
    const sortTime = edited || created;

    // Collect image attachments that exist in the archive (capped at MAX_IMAGES_PER_ITEM).
    /** @type {Attachment[]} */
    const attachments = [];
    if (Array.isArray(note.attachments)) {
      for (const att of note.attachments) {
        if (!att || typeof att !== 'object') continue;
        const filePath = typeof att.filePath === 'string' ? att.filePath.trim() : '';
        const mimetype = typeof att.mimetype === 'string' ? att.mimetype.trim() : '';
        if (!filePath) continue;
        if (!isImageAttachment(filePath, mimetype)) {
          skippedAttachments += 1;
          continue;
        }
        if (!normalized.hasAttachment(dir, filePath)) {
          skippedAttachments += 1;
          continue;
        }
        if (attachments.length < MAX_IMAGES_PER_ITEM) {
          attachments.push({ dir, filePath, mimetype });
        } else {
          skippedAttachments += 1;
        }
      }
    }

    // Choose destination list: Archive from Keep, first label, or Notes.
    const labels = Array.isArray(note.labels)
      ? note.labels.map(l => clean(l?.name).replace(/\s+/g, ' ')).filter(Boolean)
      : [];
    let bucket;
    if (archived) {
      bucket = bucketFor('__archive__', KEEP_ARCHIVE_LIST, 2);
    } else if (labels.length) {
      const name = listNameOf(labels[0]);
      const lower = name.toLocaleLowerCase();
      if (lower === KEEP_UNLABELED_LIST.toLocaleLowerCase()) {
        bucket = bucketFor('__unlabeled__', KEEP_UNLABELED_LIST, 0);
      } else if (lower === KEEP_ARCHIVE_LIST.toLocaleLowerCase()) {
        bucket = bucketFor('__archive__', KEEP_ARCHIVE_LIST, 2);
      } else {
        bucket = bucketFor(`label:${lower}`, name, 1);
      }
    } else {
      bucket = bucketFor('__unlabeled__', KEEP_UNLABELED_LIST, 0);
    }

    const checklistItems = Array.isArray(note.listContent)
      ? note.listContent
        .filter(item => item && typeof item === 'object')
        .map(item => ({ text: oneLine(clean(item.text)), done: item.isChecked === true }))
        .filter(item => Boolean(item.text))
      : [];

    if (checklistItems.length > 0) {
      let parentTitle = oneLine(clean(note.title)) || 'Untitled checklist';
      let parentDetails = clean(note.textContent);
      if (parentTitle.length > TITLE_LIMIT) {
        parentDetails = [parentTitle, parentDetails].filter(Boolean).join('\n\n');
        parentTitle = shorten(parentTitle, TITLE_LIMIT);
      }
      const links = annotationLines(note, parentTitle, parentDetails);
      parentDetails = shorten([parentDetails, ...links].filter(Boolean).join('\n\n'), DETAILS_LIMIT);

      const parentId = uid();
      const allDone = checklistItems.every(item => item.done);
      const parent = {
        id: parentId,
        title: parentTitle,
        details: parentDetails,
        done: allDone,
        ...(created ? { created } : {}),
        ...(edited ? { edited } : {}),
        completedAt: allDone ? sortTime : 0,
        attachments,
      };
      const subtasks = checklistItems.map(item => {
        let title = item.text;
        let details = '';
        if (title.length > TITLE_LIMIT) {
          details = shorten(title, DETAILS_LIMIT);
          title = shorten(title, TITLE_LIMIT);
        }
        return {
          id: uid(),
          parentId,
          title,
          details,
          done: item.done,
          completedAt: item.done ? sortTime : 0,
        };
      });
      imageCount += attachments.length;
      bucket.groups.push({ pinned, sortTime, items: [parent, ...subtasks] });
      continue;
    }

    // Regular text/image note.
    let title = oneLine(clean(note.title));
    let details = clean(note.textContent);
    if (title.length > TITLE_LIMIT) {
      details = [title, details].filter(Boolean).join('\n\n');
      title = shorten(title, TITLE_LIMIT);
    }
    const links = annotationLines(note, title, details);
    details = shorten([details, ...links].filter(Boolean).join('\n\n'), DETAILS_LIMIT);
    if (!title && !details && !attachments.length) continue;

    imageCount += attachments.length;
    bucket.groups.push({
      pinned,
      sortTime,
      items: [{
        id: uid(),
        kind: 'note',
        title,
        details,
        done: false,
        ...(created ? { created } : {}),
        ...(edited ? { edited } : {}),
        completedAt: 0,
        attachments,
      }],
    });
  }

  if (validKeepCount === 0) throw notGoogleKeep();

  const lists = [...buckets.values()]
    .filter(bucket => bucket.groups.length > 0)
    .sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name))
    .map(bucket => ({
      name: bucket.name,
      groups: bucket.groups
        .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.sortTime - a.sortTime)
        .map(group => group.items),
    }));

  if (!lists.length) {
    throw new GoogleKeepFileError('This export has no notes or tasks to import.');
  }

  return {
    lists,
    imageCount,
    skippedAttachments,
    readAttachment: normalized.readAttachment,
  };
}

/**
 * Extracts and shrinks image attachments from a parsed Google Keep export, respecting image quotas.
 * @param {ReturnType<typeof parseGoogleKeep>} parsed
 * @param {(blob: Blob) => Promise<{ bytes: ArrayBuffer, width: number, height: number }>} shrink
 * @param {{ maxFiles?: number, maxBytes?: number, onProgress?: (done: number, total: number) => void }} [options]
 */
export async function prepareGoogleKeepImages(parsed, shrink, { maxFiles = Infinity, maxBytes = Infinity, onProgress } = {}) {
  /** @type {Map<string, import('./images.js').ImageRef[]>} */
  const itemImages = new Map();
  /** @type {Map<string, () => Promise<Uint8Array<ArrayBuffer>>>} */
  const pictures = new Map();
  let importedImages = 0;
  let skippedImages = 0;
  let quotaSkipped = 0;
  let usedBytes = 0;
  let processed = 0;
  const total = parsed.imageCount;

  for (const list of parsed.lists) {
    for (const group of list.groups) {
      for (const item of group) {
        if (!item.attachments?.length) continue;
        /** @type {import('./images.js').ImageRef[]} */
        const refs = [];
        for (const att of item.attachments) {
          processed += 1;
          onProgress?.(processed, total);
          if (importedImages >= maxFiles || usedBytes >= maxBytes) {
            quotaSkipped += 1;
            continue;
          }
          const raw = await parsed.readAttachment(att.dir, att.filePath);
          if (!raw) {
            skippedImages += 1;
            continue;
          }
          let shrunk;
          try {
            const blob = new Blob([raw], { type: att.mimetype || 'application/octet-stream' });
            shrunk = await shrink(blob);
          } catch {
            skippedImages += 1;
            continue;
          }
          const jpegBytes = new Uint8Array(shrunk.bytes);
          if (usedBytes + jpegBytes.byteLength > maxBytes) {
            quotaSkipped += 1;
            continue;
          }
          const ref = newImage(shrunk.width, shrunk.height);
          refs.push(ref);
          pictures.set(ref.id, async () => jpegBytes);
          importedImages += 1;
          usedBytes += jpegBytes.byteLength;
        }
        if (refs.length) itemImages.set(item.id, refs);
      }
    }
  }

  return { itemImages, pictures, importedImages, skippedImages, quotaSkipped };
}

/** @param {ImportedItem[][]} groups */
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
/** @param {ImportedItem} raw @param {Map<string, import('./images.js').ImageRef[]> | undefined} itemImages */
const itemJsonBytes = (raw, itemImages) => {
  const { completedAt: _c, attachments: _a, ...item } = raw;
  const imgs = itemImages?.get(raw.id);
  if (imgs?.length) item.images = imgs;
  if (item.kind === 'note' && !item.title && !item.details && !item.images?.length) return 0;
  return utf8Bytes(JSON.stringify(item)) + 20; // comma + worst-case "completedOrder":999999
};

/**
 * @param {ImportedItem[][]} groups
 * @param {Set<ImportedItem>} leftOut
 * @param {Map<string, import('./images.js').ImageRef[]> | undefined} itemImages
 */
function listItems(groups, leftOut, itemImages) {
  const leftOutRootIds = new Set();
  for (const [root] of groups) if (leftOut.has(root)) leftOutRootIds.add(root.id);
  const tasks = [];
  for (const group of groups) {
    for (const raw of group) {
      if (leftOut.has(raw)) continue;
      const { completedAt: _c, attachments: _a, ...item } = raw;
      const imgs = itemImages?.get(raw.id);
      if (imgs?.length) item.images = imgs;
      // An image-only note whose images couldn't be imported has no content and would fail validation.
      if (item.kind === 'note' && !item.title && !item.details && !item.images?.length) continue;
      if (item.parentId && leftOutRootIds.has(item.parentId)) {
        delete item.parentId;
      }
      tasks.push(item);
    }
  }
  const order = completedUnits(groups).flatMap(unit => unit.tasks).filter(task => !leftOut.has(task));
  const byId = new Map(tasks.map(task => [task.id, task]));
  order.forEach((task, index) => {
    const entry = byId.get(task.id);
    if (entry) entry.completedOrder = order.length - index;
  });
  return tasks;
}

/** @param {number} n @param {string} one */
const plural = (n, one, many = `${one}s`) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;

/**
 * Adds parsed Google Keep lists to the workspace in a new "Google Keep" category (or more than one
 * when there are over 30 lists). Only open tasks and notes count toward workspace limits.
 * @param {import('./model.js').Workspace} workspace
 * @param {ReturnType<typeof parseGoogleKeep>} parsed
 * @param {Map<string, import('./images.js').ImageRef[]>} [itemImages]
 */
export function importGoogleKeep(workspace, parsed, itemImages) {
  // During preview (when itemImages is omitted), synthesize placeholder ImageRefs so image-only
  // notes pass validation and size estimates account for image metadata.
  const effectiveImages = itemImages ?? synthesizePreviewImages(parsed);

  const lists = parsed.lists
    .map(list => ({
      name: list.name,
      groups: list.groups.filter(group => {
        const root = group[0];
        if (root.kind === 'note' && !root.title && !root.details && !effectiveImages.get(root.id)?.length) {
          return false;
        }
        return true;
      }),
    }))
    .filter(list => list.groups.length > 0);

  if (!lists.length) {
    throw new GoogleKeepFileError('This export has no notes or tasks to import.');
  }

  const existingOpen = workspace.categories.reduce((n, category) => n + category.lists.reduce((m, list) => m
    + (typeof list.sharedId === 'string' ? 0 : list.tasks.filter(task => !task.done).length), 0), 0);
  const categoryCount = Math.max(1, Math.ceil(lists.length / LISTS_PER_CATEGORY));
  if (workspace.categories.length + categoryCount > MAX_CATEGORIES) {
    throw new WorkspaceLimitError(`You can have up to ${MAX_CATEGORIES} categories. Delete ${plural(workspace.categories.length + categoryCount - MAX_CATEGORIES, 'category', 'categories')} to make room for Google Keep.`);
  }

  for (const { name, groups } of lists) {
    const open = groups.flat().filter(task => !task.done).length;
    if (open > TASKS_PER_LIST) {
      throw new WorkspaceLimitError(`“${name}” has ${plural(open, 'open item')}. A Noticas list can have up to ${TASKS_PER_LIST} open tasks and notes.`);
    }
  }
  const allGroups = lists.flatMap(list => list.groups);
  const room = TASKS_PER_WORKSPACE - existingOpen;
  const open = allGroups.flat().filter(task => !task.done).length;
  if (open > room) {
    throw new WorkspaceLimitError(`Google Keep has ${plural(open, 'open item')}, and Noticas has room for ${plural(Math.max(0, room), 'more open item', 'more open items')}: it holds up to ${TASKS_PER_WORKSPACE.toLocaleString('en')} open tasks and notes in all. Complete or delete some and try again.`);
  }

  const taken = new Set(workspace.categories.map(category => category.name.toLocaleLowerCase()));
  const categoryName = () => {
    for (let n = 1; ; n++) {
      const name = n === 1 ? GOOGLE_KEEP_CATEGORY : `${GOOGLE_KEEP_CATEGORY} ${n}`;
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
      .map((list, offset) => ({ id: listIds[index * LISTS_PER_CATEGORY + offset], name: list.name, tasks: listItems(list.groups, leftOut, effectiveImages) })),
  }));

  // Compute the byte budget once using only open items, then pick the newest completed-unit cutoff in O(U).
  const openOnlyLeftOut = new Set();
  for (const unit of allUnits) for (const task of unit.tasks) openOnlyLeftOut.add(task);
  const openCategories = Array.from({ length: categoryCount }, (_, index) => ({
    id: categoryIds[index], name: categoryNames[index],
    lists: lists.slice(index * LISTS_PER_CATEGORY, (index + 1) * LISTS_PER_CATEGORY)
      .map((list, offset) => ({ id: listIds[index * LISTS_PER_CATEGORY + offset], name: list.name, tasks: listItems(list.groups, openOnlyLeftOut, effectiveImages) })),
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
      throw new WorkspaceLimitError('Google Keep doesn’t fit: Noticas would be too full. Delete some tasks, notes or lists and try again.');
    }
  } else {
    let used = baseBytes;
    for (let i = 0; i < allUnits.length; i++) {
      let unitCost = 0;
      for (const task of allUnits[i].tasks) unitCost += itemJsonBytes(task, effectiveImages);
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
        throw new WorkspaceLimitError('Google Keep doesn’t fit: Noticas would be too full. Delete some tasks, notes or lists and try again.');
      }
      keepUnits = Math.floor(keepUnits * 0.9);
      continue;
    }
    const imported = categories.flatMap(category => category.lists);
    const items = imported.flatMap(list => list.tasks);
    const notes = items.filter(item => item.kind === 'note').length;
    const tasks = items.length - notes;
    const images = items.reduce((n, item) => n + (item.images?.length ?? 0), 0);
    return {
      workspace: next,
      categories,
      lists: imported.length,
      notes,
      tasks,
      completed: items.filter(item => item.done).length,
      images,
      leftOut: leftOut.size,
      skippedAttachments: parsed.skippedAttachments,
    };
  }
}

/** @param {ReturnType<typeof parseGoogleKeep>} parsed */
function synthesizePreviewImages(parsed) {
  /** @type {Map<string, import('./images.js').ImageRef[]>} */
  const map = new Map();
  for (const list of parsed.lists) {
    for (const group of list.groups) {
      for (const item of group) {
        if (item.attachments?.length) {
          map.set(item.id, item.attachments.map(() => newImage(1, 1)));
        }
      }
    }
  }
  return map;
}
