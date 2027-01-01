// Pure state transitions. This module knows nothing about the DOM or storage.
import { encodeWorkspaceData, MAX_WORKSPACE_BYTES, serializeBackup, WorkspaceLimitError } from './workspace-backup.js';
import { DEFAULT_REMINDER_TIME, isReminder, isReminderDate, isReminderTime, laterReminder, nextReminder, reminderValue, seriesReminder } from './reminders.js';
import { areImages, IMAGE_NAME, imagesValue } from './images.js';
import { seededUuid, seededWords } from './seeded.js';
import { starterImage } from './starter-image.js';
import starter from './starter.json' with { type: 'json' };
import { MAX_LIST_EPOCH, MAX_SHARED_LIST_BYTES, SHARED_LIST_SIZE_ERROR } from './shared-list-crypto.js';
import { isAccountPublicKey } from './workspace-crypto.js';
import { trustedStamp, trustedTime } from './trusted-time.js';
import { TITLE_LIMIT, oneLine } from './auth-core.js';
export { TITLE_LIMIT, oneLine };

/**
 * What a workspace holds, as `validateState` accepts it. On the board, shared lists are filled in with their contents
 * and their deletions are in the trash: see "A list shared with other people" below.
 *
 * @typedef {'manual' | 'name' | 'reminder'} SortOrder
 *
 * @typedef {object} Item A task, or a note when `kind` says so.
 * @property {string} id
 * @property {string} title
 * @property {string} details
 * @property {boolean} done
 * @property {'note'} [kind]
 * @property {number} [created] When a note was made, in Unix ms.
 * @property {number} [edited] When a note was last edited, in Unix ms.
 * @property {number} [completedOrder]
 * @property {string} [parentId]
 * @property {import('./reminders.js').Reminder} [reminder]
 * @property {import('./images.js').ImageRef[]} [images]
 * @property {Record<string, number>} [at] When each field last changed, for an item of a shared list.
 *
 * @typedef {object} PinnedMember Someone a list or a category was shared with, as its owner's workspace records them.
 * @property {string} id
 * @property {string} email
 * @property {string} [role]
 * @property {string} [publicKey] Left out while the address has no account.
 * @property {number} [pending] When someone without an account was invited.
 * @property {boolean} [emailed] Whether the invite email was sent.
 * @property {number} [removing] When this device started taking them off.
 *
 * @typedef {{ owner: string, signingKey: string, epoch: number }} HandedOver
 * @typedef {{ owner: string, signingKey: string, epoch: number, members?: PinnedMember[], email?: string, viewer?: true, category?: string, handedOver?: HandedOver }} SharedListPin
 * @typedef {{ owner: string, signingKey: string, epoch: number, members?: PinnedMember[], joined?: boolean }} SharedCategoryPin
 *
 * What a list or a category is left holding while it is being shared, so a device that stops halfway can finish or
 * undo it. With `hold`, a list is shared for an invite, and a category's shared copy is waiting to be deleted.
 * @typedef {{ id: string, shared: SharedListPin, hold?: boolean, at?: number }} ListSharing
 * @typedef {{ id: string, at: number, hold?: boolean, invite?: string, taken?: boolean }} CategorySharing
 *
 * @typedef {object} List
 * @property {string} id
 * @property {string} name
 * @property {Item[]} tasks
 * @property {SortOrder} [sortOrder]
 * @property {number} [archivedAt]
 * @property {string} [sharedId]
 * @property {SharedListPin} [shared]
 * @property {Record<string, PointerReminder>} [reminders]
 * @property {Record<string, number>} [at]
 * @property {ListSharing} [sharing] On a list of the person's own that is being shared, or whose shared list is being deleted.
 * @property {boolean | string} [unavailable] Set on the board while a shared list can't be shown: why it can't, or true.
 *
 * @typedef {object} Category
 * @property {string} id
 * @property {string} name
 * @property {List[]} lists
 * @property {string} [icon]
 * @property {number} [archivedAt]
 * @property {string} [sharedCategoryId]
 * @property {SharedCategoryPin} [sharedCategory]
 * @property {CategorySharing} [sharing] As a list's.
 *
 * @typedef {{ index: number, deleted?: number, shared?: string }} Deletion
 * @typedef {Deletion & { kind: 'category', entity: Category, categoryId?: undefined, listId?: undefined, children?: undefined }} DeletedCategory
 * @typedef {Deletion & { kind: 'list', entity: List, categoryId: string, listId?: undefined, children?: undefined }} DeletedList
 * @typedef {Deletion & { kind: 'task', entity: Item, categoryId: string, listId: string, children?: Item[], replaced?: { id: string, field: 'title' | 'details', at?: number } }} DeletedItem
 * @typedef {DeletedCategory | DeletedList | DeletedItem} TrashEntry
 *
 * @typedef {object} Workspace
 * @property {number} version
 * @property {Category[]} categories
 * @property {string | null} selectedId
 * @property {boolean} haptics
 * @property {TrashEntry[]} trash
 * @property {number} [updatedAt]
 *
 * @typedef {any} Untrusted Something read from storage, a file or another device, which nothing has checked yet.
 *
 * @typedef {{ date: string, time?: string, note?: true }} PointerReminder The person's own alert for an item of a shared list.
 * @typedef {object} SharedListContent What a shared list holds for everyone on it, as sharedListContent gives it.
 * @property {number} version
 * @property {string} name
 * @property {Item[]} tasks
 * @property {SharedDeletion[]} trash
 * @property {Record<string, number>} [at]
 * @typedef {Omit<DeletedItem, 'categoryId' | 'listId' | 'shared'>} SharedDeletion
 */

/**
 * The changes `transition` makes. `categoryId` is the open category when an action leaves it out, and `now` is when
 * the action happened, for one that is applied later or by a test.
 *
 * @typedef {{ id?: string, title: string, details?: string, done?: boolean }} NewSubtask
 * @typedef {{ categoryId?: string, now?: number }} ActionPlace
 * @typedef {ActionPlace & { listId: string }} ListPlace
 * @typedef {ListPlace & { taskId: string }} ItemPlace
 * @typedef {ActionPlace & (
 *   { type: 'category.add', id?: string, name: string, icon?: string }
 *   | { type: 'category.import', categories: Category[] }
 *   | { type: 'category.rename', name: string, icon?: string }
 *   | { type: 'category.select' | 'category.archive' | 'category.unarchive' | 'category.delete' }
 *   | { type: 'category.move', index: number }
 *   | { type: 'list.add', id?: string, name: string }
 *   | { type: 'list.import', list: List }
 *   | { type: 'workspace.delete-completed' }
 *   | { type: 'undo', deletedId?: string, values?: { title?: string, details?: string } }
 *   | { type: 'trash.purge', deletedId?: string, owned?: string[] }
 *   | { type: 'haptics', enabled: boolean }
 * )} WorkspaceOnlyAction
 * @typedef {ListPlace & (
 *   { type: 'list.rename', name: string }
 *   | { type: 'list.sort', sortOrder: SortOrder }
 *   | { type: 'list.archive' | 'list.unarchive' | 'list.delete' | 'list.unpin' | 'list.discard' | 'list.delete-completed' }
 *   | { type: 'list.restore-completed', items: { index: number, task: Item }[] }
 *   | { type: 'list.move', toCategoryId?: string, index: number, selectDestination?: boolean }
 *   | { type: 'task.add', id?: string, kind?: 'task' | 'note', title?: string, details?: string, reminder?: import('./reminders.js').Reminder,
 *       images?: import('./images.js').ImageRef[], subtasks?: NewSubtask[], before?: string, last?: boolean }
 *   | { type: 'task.restore', index: number, items: Item[] }
 * )} ListAction
 * @typedef {ItemPlace & (
 *   { type: 'task.subtask.add', id?: string, title: string, details?: string }
 *   | { type: 'task.edit', title?: string, details?: string, subtasks?: NewSubtask[], subtaskParentId?: string }
 *   | { type: 'task.toggle', reopenSubtaskIds?: string[], nextId?: string }
 *   | { type: 'task.images', images?: import('./images.js').ImageRef[], removeId?: string }
 *   | { type: 'task.reminder', reminder: import('./reminders.js').Reminder | null }
 *   | { type: 'task.later', date: string, time: string }
 *   | { type: 'task.reminder-done' | 'task.delete' }
 *   | { type: 'task.kind', kind: 'task' | 'note' }
 *   | { type: 'task.move', toCategoryId?: string, toListId: string, index: number, parentId?: string | null, done?: boolean,
 *       completedIndex?: number, withSubtasks?: boolean }
 * )} ItemAction
 * @typedef {WorkspaceOnlyAction | ListAction | ItemAction} WorkspaceAction
 *
 * @typedef {{ trashDropped?: TrashEntry[], workspaceFill?: number }} TransitionReport What a change did besides what it was asked.
 */

export const uid = () => crypto.randomUUID();
/** @param {Category} category */
export const taskCount = category => category.lists.reduce((n, list) => n + list.tasks.length, 0);
/** How many tasks and how many notes the lists hold. @param {readonly List[]} lists */
export function itemCounts(lists) {
  const counts = { tasks: 0, notes: 0 };
  for (const list of lists) for (const item of list.tasks) counts[item.kind === 'note' ? 'notes' : 'tasks']++;
  return counts;
}

/**
 * @typedef {{ exact: boolean, words: string[] }} SearchTerm
 * @typedef {{ folded: string, starts: number[] | null, ends: number[] | null }} FoldedText
 * @typedef {{ index: number, done?: boolean, completedIndex?: number }} ItemPosition
 * @typedef {{ code: string, message: string, listId?: string, listName?: string, sharedList?: boolean, categoryName?: string }} CountProblem
 * @typedef {{ id: number, title: string, details?: string, note?: boolean, picture?: boolean, subtasks?: { id: number, title: string, details?: string }[] }} StarterItem
 */

const searchCharacters = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter() : null;

// Matches emoji sequences: regional-indicator flags, keycaps, tag sequences (subdivision flags), and pictographs
// (including optional variation selectors, skin-tone modifiers, and ZWJ chains). Copyright, registered, and trademark
// signs only count as emojis when given the emoji variation selector.
const EMOJI_PATTERN = /(?:\p{RI}+|[#*0-9]\uFE0F?\u20E3|(?:(?![©®™])\p{Extended_Pictographic}|[©®™]\uFE0F)(?:[\uFE0E\uFE0F]|\p{Emoji_Modifier}|[\u{E0020}-\u{E007E}]+\u{E007F})*(?:\u200D(?:\p{RI}+|[#*0-9]\uFE0F?\u20E3|(?:(?![©®™])\p{Extended_Pictographic}|[©®™]\uFE0F)(?:[\uFE0E\uFE0F]|\p{Emoji_Modifier}|[\u{E0020}-\u{E007E}]+\u{E007F})*))*|[\uFE0E\uFE0F\u200D])/gu;

/** @param {string | null | undefined} text */
export function stripEmojis(text) {
  return String(text ?? '').replace(EMOJI_PATTERN, '').replace(/\s+/g, ' ').trim();
}

/** @param {string} value */
export const hasListTitleText = value => stripEmojis(value).length > 0;

// Mobile list tabs show the list title as written, emojis included.
/** @param {string | null | undefined} name */
export function listTabLabel(name) {
  return String(name ?? '').trim();
}

/** @param {string} text @param {number} limit */
function safeCut(text, limit) {
  if (text.length <= limit) return text.length;
  if (searchCharacters) {
    let end = 0;
    for (const { index, segment } of searchCharacters.segment(text)) {
      if (index + segment.length > limit) break;
      end = index + segment.length;
    }
    if (end > 0) return end;
  }
  const code = text.charCodeAt(limit - 1);
  return code >= 0xD800 && code <= 0xDBFF ? limit - 1 : limit;
}

/** @param {string} query */
export function normalizeSearchQuery(query) {
  const term = query.trim().normalize();
  const characters = (searchCharacters?.segment(term) ?? term)[Symbol.iterator]();
  return characters.next().done || characters.next().done ? '' : term;
}

/** @param {number} code */
function isCombiningDiacritic(code) {
  return (code >= 0x0300 && code <= 0x036F)
    || (code >= 0x1AB0 && code <= 0x1AFF)
    || (code >= 0x1DC0 && code <= 0x1DFF)
    || (code >= 0x20D0 && code <= 0x20FF)
    || (code >= 0xFE20 && code <= 0xFE2F);
}

/** @param {string} text */
function isAscii(text) {
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) > 0x7F) return false;
  }
  return true;
}

/** @type {Record<string, string>} */
const FOLD_SPECIAL = {
  '\u2019': "'", '\u2018': "'", '\u02BC': "'",
  '\u0142': 'l', '\u0141': 'L',
  '\u00F8': 'o', '\u00D8': 'O',
  '\u0111': 'd', '\u0110': 'D',
  '\u00DF': 'ss', '\u1E9E': 'ss',
};

/** @param {string} text */
function foldAccents(text) {
  if (isAscii(text)) return text;
  let out = '';
  for (const ch of text.normalize('NFD')) {
    if (isCombiningDiacritic(ch.charCodeAt(0))) continue;
    out += Object.hasOwn(FOLD_SPECIAL, ch) ? FOLD_SPECIAL[ch] : ch;
  }
  return out;
}

const WORD_CHAR_RE = /[\p{Alphabetic}\p{N}_]/u;

/** @param {number} code */
function isAsciiWordCode(code) {
  return (code >= 0x30 && code <= 0x39)
    || (code >= 0x41 && code <= 0x5A)
    || (code >= 0x61 && code <= 0x7A)
    || code === 0x5F;
}

/** @param {string} str @param {number} idx */
function isWordCharBefore(str, idx) {
  if (idx <= 0) return false;
  const code = str.charCodeAt(idx - 1);
  if (code < 0x80) return isAsciiWordCode(code);
  if (code >= 0xDC00 && code <= 0xDFFF && idx >= 2) {
    const hi = str.charCodeAt(idx - 2);
    if (hi >= 0xD800 && hi <= 0xDBFF) return WORD_CHAR_RE.test(str.slice(idx - 2, idx));
  }
  return WORD_CHAR_RE.test(str[idx - 1]);
}

/** @param {string} str @param {number} idx */
function isWordCharAt(str, idx) {
  if (idx >= str.length) return false;
  const code = str.charCodeAt(idx);
  if (code < 0x80) return isAsciiWordCode(code);
  if (code >= 0xD800 && code <= 0xDBFF && idx + 1 < str.length) {
    const lo = str.charCodeAt(idx + 1);
    if (lo >= 0xDC00 && lo <= 0xDFFF) return WORD_CHAR_RE.test(str.slice(idx, idx + 2));
  }
  return WORD_CHAR_RE.test(str[idx]);
}

/** @param {string} ch */
function isQuoteChar(ch) {
  return ch === '"' || ch === '\u201C' || ch === '\u201D';
}

// Strips combining diacritics and lowercases while tracking each folded UTF-16 code unit's span in the original NFC
// text, so matches on unaccented queries highlight the exact accented characters in titles and excerpts.
/** @param {string} text @returns {FoldedText} */
function foldSearchText(text) {
  if (isAscii(text)) return { folded: text.toLowerCase(), starts: null, ends: null };
  let folded = '';
  const starts = [];
  const ends = [];
  let offset = 0;
  for (const ch of text) {
    const start = offset;
    const end = offset + ch.length;
    offset = end;
    const stripped = foldAccents(ch).toLowerCase();
    if (!stripped) {
      if (ends.length) ends[ends.length - 1] = end;
      continue;
    }
    folded += stripped;
    for (let i = 0; i < stripped.length; i++) {
      starts.push(start);
      ends.push(end);
    }
  }
  return { folded, starts, ends };
}

/** @param {string} foldedQuery @returns {SearchTerm[]} */
function parseSearchTerms(foldedQuery) {
  const terms = [];
  const len = foldedQuery.length;
  let i = 0;
  while (i < len) {
    while (i < len && /\s/u.test(foldedQuery[i])) i++;
    if (i >= len) break;
    if (isQuoteChar(foldedQuery[i])) {
      let close = -1;
      for (let j = i + 1; j < len; j++) {
        if (isQuoteChar(foldedQuery[j])) {
          close = j;
          break;
        }
      }
      if (close > i) {
        const inner = foldedQuery.slice(i + 1, close).split(/\s+/u).filter(Boolean);
        if (inner.length) terms.push({ exact: true, words: inner });
        i = close + 1;
        continue;
      }
      const rest = foldedQuery.slice(i + 1).split(/\s+/u).filter(Boolean);
      if (rest.length) terms.push({ exact: false, words: rest });
      break;
    }
    let end = i;
    while (end < len && !/\s/u.test(foldedQuery[end])) end++;
    const word = foldedQuery.slice(i, end);
    if (word) terms.push({ exact: false, words: [word] });
    i = end;
  }
  return terms;
}

/**
 * @returns {[number, number] | null}
 * @param {string} foldedStr
 * @param {string[]} words
 * @param {boolean} requireLeft
 * @param {boolean} requireRight
 */
function findPhraseInFolded(foldedStr, words, requireLeft, requireRight, fromIndex = 0) {
  if (!words.length || !foldedStr.length) return null;
  const first = words[0];
  const last = words[words.length - 1];
  const checkLeft = requireLeft && isWordCharAt(first, 0);
  const checkRight = requireRight && isWordCharBefore(last, last.length);
  let pos = fromIndex;
  while (pos <= foldedStr.length - first.length) {
    const idx = foldedStr.indexOf(first, pos);
    if (idx < 0) return null;
    if (checkLeft && isWordCharBefore(foldedStr, idx)) {
      pos = idx + 1;
      continue;
    }
    let cursor = idx + first.length;
    let ok = true;
    for (let wi = 1; wi < words.length; wi++) {
      const wsStart = cursor;
      while (cursor < foldedStr.length && /\s/u.test(foldedStr[cursor])) cursor++;
      if (cursor === wsStart || !foldedStr.startsWith(words[wi], cursor)) {
        ok = false;
        break;
      }
      cursor += words[wi].length;
    }
    if (ok && (!checkRight || !isWordCharAt(foldedStr, cursor))) {
      return [idx, cursor];
    }
    pos = idx + 1;
  }
  return null;
}

/** @param {FoldedText} text @param {SearchTerm[]} terms */
function searchMatchRanges({ folded, starts, ends }, terms, offset = 0) {
  const matches = [];
  for (const term of terms) {
    let pos = 0;
    while (pos < folded.length) {
      const found = findPhraseInFolded(folded, term.words, term.exact, term.exact, pos);
      if (!found) break;
      const [mStart, mEnd] = found;
      if (mEnd > mStart) {
        matches.push([
          (starts ? starts[mStart] : mStart) + offset,
          (ends ? ends[mEnd - 1] : mEnd) + offset,
        ]);
        pos = mEnd;
      } else {
        pos = mStart + 1;
      }
    }
  }
  matches.sort((a, b) => a[0] - b[0] || a[1] - b[1]);

  /** @type {[number, number][]} */
  const ranges = [];
  for (const [start, end] of matches) {
    const last = ranges.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else ranges.push([start, end]);
  }
  return ranges;
}

/** @param {{ categories: readonly Category[] }} workspace @param {string} query @param {{ categoryId?: string | null }} [options] */
export function searchTasks({ categories }, query, { categoryId = null } = {}) {
  const term = normalizeSearchQuery(query);
  if (!term) return [];
  const foldedQuery = foldAccents(term).toLowerCase();
  const terms = parseSearchTerms(foldedQuery);
  if (!terms.length) return [];
  const allWords = terms.flatMap(t => t.words);
  const firstExact = terms[0].exact;
  const lastExact = terms[terms.length - 1].exact;
  const results = [];
  const scope = categoryId ? categories.filter(category => category.id === categoryId) : categories;
  for (const category of scope) {
    for (const list of category.lists) {
      for (const task of list.tasks) {
        const rawTitle = task.title;
        const rawDetails = task.details;
        const title = isAscii(rawTitle) ? rawTitle : rawTitle.normalize();
        const titleFolded = foldSearchText(title);
        const detailsEmpty = !rawDetails;
        let details = '';
        /** @type {FoldedText | null} */
        let detailsFolded = null;
        const getDetailsFolded = () => {
          if (!detailsFolded) {
            details = isAscii(rawDetails) ? rawDetails : rawDetails.normalize();
            detailsFolded = foldSearchText(details);
          }
          return detailsFolded;
        };

        let allInTitle = true;
        let allAnywhere = true;
        for (const t of terms) {
          if (findPhraseInFolded(titleFolded.folded, t.words, t.exact, t.exact)) continue;
          allInTitle = false;
          if (detailsEmpty || !findPhraseInFolded(getDetailsFolded().folded, t.words, t.exact, t.exact)) {
            allAnywhere = false;
            break;
          }
        }
        if (!allAnywhere) continue;

        const df = detailsEmpty ? null : getDetailsFolded();
        const titleWholePhrase = allInTitle
          ? findPhraseInFolded(titleFolded.folded, allWords, true, true)
          : null;
        const allWholeInTitle = Boolean(titleWholePhrase)
          || (allInTitle && terms.every(t => Boolean(findPhraseInFolded(titleFolded.folded, t.words, true, true))));
        const detailsWholePhrase = df
          ? findPhraseInFolded(df.folded, allWords, true, true)
          : null;
        const allWholeAnywhere = allWholeInTitle
          || Boolean(detailsWholePhrase)
          || terms.every(t => Boolean(findPhraseInFolded(titleFolded.folded, t.words, true, true))
            || (df !== null && Boolean(findPhraseInFolded(df.folded, t.words, true, true))));

        const titlePrefixPhrase = allInTitle && !titleWholePhrase
          ? findPhraseInFolded(titleFolded.folded, allWords, true, lastExact)
          : null;
        const titlePhrase = allInTitle && !titleWholePhrase && !titlePrefixPhrase
          ? findPhraseInFolded(titleFolded.folded, allWords, firstExact, lastExact)
          : null;
        const detailsPhrase = df
          ? (detailsWholePhrase || findPhraseInFolded(df.folded, allWords, firstExact, lastExact))
          : null;

        let rank = 11;
        if (titleWholePhrase && titleWholePhrase[0] === 0 && titleWholePhrase[1] === titleFolded.folded.length && titleFolded.folded.length > 0) {
          rank = 0;
        } else if (titleWholePhrase?.[0] === 0) {
          rank = 1;
        } else if (titleWholePhrase) {
          rank = 2;
        } else if (allWholeInTitle) {
          rank = 3;
        } else if (detailsWholePhrase) {
          rank = 4;
        } else if (allWholeAnywhere) {
          rank = 5;
        } else if (titlePrefixPhrase?.[0] === 0) {
          rank = 6;
        } else if (titlePrefixPhrase) {
          rank = 7;
        } else if (titlePhrase) {
          rank = 8;
        } else if (allInTitle) {
          rank = 9;
        } else if (detailsPhrase) {
          rank = 10;
        }

        let detailsMatch = detailsPhrase;
        if (!detailsMatch && df) {
          /** @type {[number, number] | null} */
          let bestWhole = null;
          /** @type {[number, number] | null} */
          let bestAny = null;
          for (const t of terms) {
            const wm = findPhraseInFolded(df.folded, t.words, true, true);
            if (wm && (!bestWhole || wm[0] < bestWhole[0])) bestWhole = wm;
            if (!bestWhole && !t.exact) {
              const am = findPhraseInFolded(df.folded, t.words, false, false);
              if (am && (!bestAny || am[0] < bestAny[0])) bestAny = am;
            }
          }
          detailsMatch = bestWhole || bestAny;
        }

        let matchStart = 0;
        let matchEnd = 0;
        if (detailsMatch && df) {
          matchStart = df.starts ? df.starts[detailsMatch[0]] : detailsMatch[0];
          matchEnd = df.ends ? df.ends[detailsMatch[1] - 1] : detailsMatch[1];
        }
        let start = Math.max(0, matchStart - 16);
        if (start && detailsMatch && !/\s/u.test(details[start - 1])) {
          start += details.slice(start, matchStart).match(/^\S+\s+/u)?.[0].length ?? 0;
        }
        let end = Math.max(start + 160, matchEnd);
        if (start > 0 && details.charCodeAt(start) >= 0xDC00 && details.charCodeAt(start) <= 0xDFFF) start -= 1;
        if (end < details.length && details.charCodeAt(end - 1) >= 0xD800 && details.charCodeAt(end - 1) <= 0xDBFF) end += 1;
        const preview = details.slice(start, end);
        const excerpt = (start ? '…' : '') + preview + (end < details.length ? '…' : '');
        const titleMatches = searchMatchRanges(titleFolded, terms);
        const excerptMatches = detailsEmpty ? [] : searchMatchRanges(foldSearchText(preview), terms, start ? 1 : 0);
        results.push({ rank, category, list, task, excerpt, titleMatches, excerptMatches });
      }
    }
  }
  return results.sort((a, b) => a.rank - b.rank).map(({ rank, ...result }) => result);
}
/** Completed tasks, the last one completed first. @param {readonly Item[]} tasks */
export function completedTasks(tasks) {
  return tasks.filter(task => task.done)
    .sort((a, b) => (b.completedOrder ?? 0) - (a.completedOrder ?? 0));
}

/** @param {Item[]} tasks */
function setCompletedOrder(tasks) {
  tasks.forEach((task, index) => { task.completedOrder = tasks.length - index; });
}

// Where a new item goes: first, unless the action names the item it goes before or asks for the end.
/** @param {readonly Item[]} tasks @param {{ before?: string, last?: boolean }} action */
function addIndex(tasks, action) {
  const before = typeof action.before === 'string' ? tasks.findIndex(task => task.id === action.before) : -1;
  return before >= 0 ? before : action.last === true ? tasks.length : 0;
}

/** @param {readonly Item[]} tasks @param {Item[]} group */
function prependCompletedTasks(tasks, group) {
  const completed = completedTasks(tasks).filter(task => !group.includes(task));
  const firstOrder = completed[0]?.completedOrder ?? 0;
  if (firstOrder > Number.MAX_SAFE_INTEGER - group.length) setCompletedOrder([...group, ...completed]);
  else group.forEach((task, index) => { task.completedOrder = firstOrder + group.length - index; });
}

// A child belongs to the preceding root in its visible group. Keep the saved
// link when a parent is temporarily absent so completion and deletion Undo can restore it.
/** @param {readonly Item[]} tasks @returns {{ active: Item[], completed: Item[], parents: Map<string, string> }} */
export function groupTasks(tasks) {
  const active = tasks.filter(task => !task.done);
  const completed = completedTasks(tasks);
  const parents = new Map();
  for (const group of [active, completed]) {
    let root;
    for (const task of group) {
      if (root && task.parentId === root) parents.set(task.id, root);
      else root = isNote(task) ? undefined : task.id;
    }
  }
  return { active, completed, parents };
}

// How a list shows its items: in the order they were put (manual), by name, or by reminder, soonest first. Sorted,
// a list shows its tasks first and its notes after them, each sorted.
export const SORT_ORDERS = ['manual', 'name', 'reminder'];
/** @param {{ sortOrder?: string } | null | undefined} list @returns {SortOrder} */
export const sortOrderOf = list => list?.sortOrder === 'name' || list?.sortOrder === 'reminder' ? list.sortOrder : 'manual';
/** Whether a list puts its items in an order of its own, so they aren't moved by hand. @param {{ sortOrder?: string } | null | undefined} list */
export const isSortedList = list => sortOrderOf(list) !== 'manual';

const nameCollator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
/** @param {string} a @param {string} b */
const byNameKey = (a, b) => nameCollator.compare(a, b);
// Those with a reminder come first, soonest first; those without keep their own order after them.
/** @param {Item} task */
const reminderKey = task => task.reminder ? `${task.reminder.date}T${task.reminder.time ?? DEFAULT_REMINDER_TIME}` : null;
/** @param {string | null} first @param {string | null} second */
const byReminderKey = (first, second) => (first === second ? 0 : first === null ? 1 : second === null ? -1 : first < second ? -1 : 1);

// Sort each visible group without separating subtasks from their parent. A task is placed by its own name or
// reminder, and its subtasks are sorted below it. Completed tasks keep the order they were completed in when sorted
// by reminder, since a completed task's reminder no longer comes.
/** @param {readonly Item[]} tasks @param {string} sortOrder @returns {ReturnType<typeof groupTasks>} */
export function sortedTaskGroups(tasks, sortOrder) {
  const groups = groupTasks(tasks);
  if (sortOrder !== 'name' && sortOrder !== 'reminder') return groups;
  const keyOf = sortOrder === 'name' ? itemName : reminderKey;
  const compareKey = sortOrder === 'name' ? byNameKey : byReminderKey;
  const keys = new Map();
  /** @param {Item} task */
  const key = task => {
    let value = keys.get(task);
    if (value === undefined) {
      value = keyOf(task);
      keys.set(task, value);
    }
    return value;
  };
  /** @param {Item} a @param {Item} b */
  const compare = (a, b) => compareKey(key(a), key(b));
  /** @type {Item[]} */
  const notes = [];
  /** @type {Item[]} */
  const openTasks = [];
  for (const item of groups.active) (isNote(item) ? notes : openTasks).push(item);
  /** @param {Item[]} items */
  const sort = items => {
    /** @type {Item[][]} */
    const blocks = [];
    for (const task of items) {
      if (groups.parents.has(task.id)) blocks.at(-1)?.push(task);
      else blocks.push([task]);
    }
    blocks.sort((a, b) => compare(a[0], b[0]));
    const out = [];
    for (const block of blocks) {
      out.push(block[0]);
      if (block.length > 2) {
        const children = block.slice(1).sort(compare);
        for (const child of children) out.push(child);
      } else if (block.length === 2) {
        out.push(block[1]);
      }
    }
    return out;
  };
  const open = sort(openTasks);
  const active = [...open, ...notes.sort(compare)];
  return { ...groups, active, completed: sortOrder === 'name' ? sort(groups.completed) : groups.completed };
}

/** @param {Item} task @param {readonly Item[]} tasks */
const groupedParent = (task, tasks) => {
  if (!task.parentId) return null;
  const parentId = task.done ? task.parentId : groupTasks(tasks).parents.get(task.id);
  return parentId ? tasks.find(candidate => candidate.id === parentId) ?? null : null;
};
/** @param {Item} task @param {readonly Item[]} tasks */
const canAddSubtasks = (task, tasks) => !groupedParent(task, tasks);
/** @param {readonly Item[]} tasks @param {string} parentId */
export const taskChildren = (tasks, parentId) => {
  const { parents } = groupTasks(tasks);
  return tasks.filter(task => task.parentId === parentId && (task.done || parents.get(task.id) === parentId));
};

// An open task separated from its open (or missing) parent is already shown at the top level; drop the stale link
// before a later move, completion, or deletion can put them back together and silently re-adopt it.
/** @param {Item[]} tasks */
function clearDetachedParents(tasks) {
  const { parents } = groupTasks(tasks);
  const byId = new Map(tasks.map(task => [task.id, task]));
  for (const task of tasks) {
    if (task.done || !task.parentId || parents.has(task.id)) continue;
    const parent = byId.get(task.parentId);
    if (!parent || !parent.done) delete task.parentId;
  }
}

/** @param {readonly Item[]} tasks @param {Item} task */
const doneParent = (tasks, task) => tasks.find(item => item.id === task.parentId && item.done && !item.parentId) ?? null;

/** @param {Item} task @param {readonly Item[]} tasks @returns {Item | null} */
export function parentForNewSubtasks(task, tasks) {
  const parent = groupedParent(task, tasks) ?? task;
  return canAddSubtasks(parent, tasks) ? parent : null;
}

/** @param {Item[]} tasks @param {Item} parent @param {NewSubtask[]} subtasks */
function addSubtasks(tasks, parent, subtasks) {
  if (!subtasks.length || !canAddSubtasks(parent, tasks)) return;
  delete parent.parentId;
  const children = subtasks.map(fields => ({ id: fields.id || uid(), ...taskValue(fields), done: false, parentId: parent.id }));
  let index = tasks.indexOf(parent) + 1;
  let scan = index;
  while (scan < tasks.length && (tasks[scan].parentId === parent.id || tasks[scan].done)) {
    if (tasks[scan].parentId === parent.id) index = scan + 1;
    scan++;
  }
  tasks.splice(index, 0, ...children);
}

// Completing a repeating task leaves it completed and adds the next occurrence where it was,
// with fresh copies of its subtasks. The completed task remembers the copy so reopening it
// straight away puts the series back on the original task.
/** @param {List} list @param {Item} item @param {Item[]} children @param {import('./reminders.js').Reminder} reminder */
function addNextOccurrence(list, item, children, reminder, id = /** @type {string} */ (uid())) {
  // The copies refer to the same images as the tasks they repeat; an image's file stays while anything refers to it.
  /** @param {Item} task */
  const images = task => task.images ? { images: structuredClone(task.images) } : {};
  /** @type {Item} */
  const copy = { id, title: item.title, details: item.details, done: false, reminder, ...images(item) };
  if (item.parentId) copy.parentId = item.parentId;
  const copies = children.map(child => ({ id: uid(), title: child.title, details: child.details, done: false, parentId: id, ...images(child) }));
  list.tasks.splice(list.tasks.indexOf(item), 0, copy, ...copies);
  item.reminder = { .../** @type {import('./reminders.js').Reminder} */ (item.reminder), next: id };
}

/** @param {import('./images.js').ImageRef[] | undefined} a @param {import('./images.js').ImageRef[] | undefined} b */
const sameImages = (a, b) => {
  const left = a ?? [];
  const right = b ?? [];
  return left.length === right.length && left.every((img, i) => img.id === right[i].id && img.key === right[i].key
    && img.width === right[i].width && img.height === right[i].height);
};
/**
 * @param {import('./reminders.js').ReminderRepeat | undefined} a
 * @param {import('./reminders.js').ReminderRepeat | undefined} b
 */
const sameRepeat = (a, b) => !!a && !!b
  && a.every === b.every && a.unit === b.unit
  && (a.start ?? undefined) === (b.start ?? undefined)
  && (a.until ?? undefined) === (b.until ?? undefined)
  && (a.count ?? undefined) === (b.count ?? undefined)
  && JSON.stringify(a.weekdays ?? null) === JSON.stringify(b.weekdays ?? null);
/**
 * @param {import('./reminders.js').Reminder | null | undefined} a
 * @param {import('./reminders.js').Reminder | null | undefined} b
 */
const sameReminder = (a, b) => {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return a.date === b.date
    && (a.time ?? undefined) === (b.time ?? undefined)
    && (a.next ?? undefined) === (b.next ?? undefined)
    && JSON.stringify(a.occurrence ?? null) === JSON.stringify(b.occurrence ?? null)
    && (a.repeat || b.repeat ? sameRepeat(a.repeat, b.repeat) : true);
};

/** @param {List} list @param {Item} item one whose reminder has made its next occurrence @param {Date} actionNow */
function withdrawNextOccurrence(list, item, actionNow) {
  const { next: nextId, ...reminder } = /** @type {import('./reminders.js').Reminder} */ (item.reminder);
  const copy = list.tasks.find(task => task.id === nextId);
  const origChildren = taskChildren(list.tasks, item.id);
  const copies = copy ? taskChildren(list.tasks, copy.id) : [];
  const reminderUntouched = Boolean(
    copy?.reminder
    && copy.reminder.next === undefined
    && copy.reminder.occurrence === undefined
    && reminder.repeat
    && (sameReminder(copy.reminder, nextReminder(reminder, actionNow))
      || sameReminder(copy.reminder, nextReminder(reminder, new Date(0)))),
  );
  const subtasksUntouched = copies.length === origChildren.length
    && copies.every((child, index) => {
      const orig = origChildren[index];
      return !child.done
        && child.title === orig.title
        && child.details === orig.details
        && sameImages(child.images, orig.images)
        && child.reminder === undefined;
    });
  const untouched = Boolean(
    copy
    && !copy.done
    && copy.title === item.title
    && copy.details === item.details
    && (copy.parentId ?? undefined) === (item.parentId ?? undefined)
    && sameImages(copy.images, item.images)
    && reminderUntouched
    && subtasksUntouched,
  );
  if (untouched) {
    const removed = new Set([copy, ...copies]);
    list.tasks = list.tasks.filter(task => !removed.has(task));
    item.reminder = reminder;
  } else {
    // The next occurrence was already edited, moved, or completed, so it carries the series on.
    delete reminder.repeat;
    delete reminder.occurrence;
    item.reminder = reminder;
  }
}

/** @param {string} name @param {Item[]} tasks @param {string} [id] */
const createList = (name, tasks, id = uid()) => ({ id, name, tasks });

// A list holds tasks and notes, in one order. A note is marked `kind: 'note'`; an item with no kind is a task, as
// every item was before notes. Both are saved in the list's `tasks`, so that a note and a task can turn into each
// other and everything that moves, merges and restores tasks does the same for notes.
//
// A note is its text (`details`) with an optional title, and the times it was made and last edited. It can have a
// reminder, and has no completion or subtasks. See the version numbers for what an older Noticas would misread.
/** @param {{ kind?: string } | null | undefined} item */
export const isNote = item => item?.kind === 'note';
const itemKinds = ['task', 'note'];

// A note without a title is named by the first line of its text, and one that is only images is called Image.
/** @param {{ title: string, details: string, images?: readonly unknown[] }} item @returns {string} */
export function itemName(item) {
  return item.title || item.details.trim().split('\n', 1)[0].trim() || (item.images?.length ? IMAGE_NAME : '');
}

// A task that becomes a note counts as made at that moment. A note coming back from Undo keeps its own times.
// A completed task's reminder has been and gone, so only an open one's stays.
/** @param {Item} item @param {number} now */
function toNote(item, now) {
  if (item.done || item.reminder?.next) delete item.reminder;
  item.kind = 'note';
  item.done = false;
  delete item.completedOrder;
  delete item.parentId;
  item.created ??= now;
  item.edited ??= now;
}

/** @param {string | undefined} rawDetails */
function promoteDetailsToTitle(rawDetails) {
  const [first, ...rest] = String(rawDetails ?? '').trim().split('\n');
  let title = first.trim().replace(/^(?:•|[-*])\s+/, '');
  let overflow = '';
  if (title.length > TITLE_LIMIT) {
    const cut = title.lastIndexOf(' ', TITLE_LIMIT);
    const limit = cut > 0 ? cut : safeCut(title, TITLE_LIMIT);
    overflow = title.slice(limit).trim();
    title = title.slice(0, limit).trim();
  }
  return { title, details: [overflow, ...rest].join('\n').trim() };
}

// A task needs a title, so an untitled note gives it the first line of its text.
/** @param {Item} item */
function toTask(item) {
  delete item.kind;
  delete item.created;
  delete item.edited;
  if (item.title.trim()) return;
  const promoted = promoteDetailsToTitle(item.details);
  // A note that is only images has no words to give.
  item.title = promoted.title || IMAGE_NAME;
  item.details = promoted.details;
}

/**
 * Gives each item the form of its kind: a note loses what only a task has, and a task what only a note has. A
 * task whose parent is a note, or is not among `items`, stands on its own. `items` is a whole list's.
 * @param {Item[]} items
 * @param {number} now
 * @returns {void}
 */
export function fitItems(items, now) {
  for (const item of items) {
    if (isNote(item)) {
      if (item.done || item.completedOrder !== undefined || item.reminder?.next || item.parentId !== undefined) toNote(item, now);
    } else if (item.kind !== undefined || item.created !== undefined || item.edited !== undefined || !item.title.trim()) toTask(item);
  }
  const notes = new Set(items.filter(isNote).map(item => item.id));
  for (const item of items) if (item.parentId !== undefined && notes.has(item.parentId)) delete item.parentId;
}

// Turns a task into a note or a note into a task, in place. An open one's reminder stays with it, and a task's
// subtasks stay where they are as tasks of their own.
/** @param {List} list @param {Item} item @param {'task' | 'note'} kind @param {number} now */
function setItemKind(list, item, kind, now) {
  if (kind === 'note') {
    if (isNote(item)) return;
    const wasSubtaskOf = item.parentId;
    for (const child of list.tasks) if (child.parentId === item.id) delete child.parentId;
    toNote(item, now);
    if (item.title.trim() && !item.details.trim() && !item.images?.length) {
      item.details = item.title.trim();
      item.title = '';
    }
    item.created = now;
    item.edited = now;
    if (wasSubtaskOf) {
      const index = list.tasks.indexOf(item);
      if (index !== -1) {
        let after = index;
        while (after + 1 < list.tasks.length && list.tasks[after + 1].parentId === wasSubtaskOf) after++;
        if (after > index) {
          list.tasks.splice(index, 1);
          list.tasks.splice(after, 0, item);
        }
      }
    }
  } else if (isNote(item)) toTask(item);
}

// TEMPORARY: lists were once for tasks or for notes, a notes list marked `kind: 'notes'` and its items unmarked.
// This turns every such list into a plain one whose items are marked as notes, in the workspace, its trash and the
// contents of shared lists. Remove it, with every caller, once every account and shared list has been saved by a
// Noticas that has it (workspace version 8, shared list version 2), as the plan for mixed lists says.
/** @param {Untrusted[]} lists @param {Untrusted[]} [deleted] */
export function convertNotesLists(lists, deleted = []) {
  /** @type {Set<string>} */
  const notesLists = new Set();
  for (const list of lists) {
    if (list?.kind !== 'notes') continue;
    delete list.kind;
    if (list.sortOrder === 'reminder') delete list.sortOrder;
    notesLists.add(list.id);
    for (const item of list.tasks ?? []) markNote(item);
  }
  // Deleted items keep their list's kind through `listId`.
  for (const entry of deleted) {
    if (entry?.kind === 'task' && notesLists.has(entry.listId)) markNote(entry.entity);
  }
  return notesLists.size > 0;
}
/** @param {Untrusted} item */
function markNote(item) {
  if (!item || typeof item !== 'object') return;
  item.kind = 'note';
  item.done = false;
  delete item.completedOrder;
  delete item.reminder;
  delete item.parentId;
}
/** TEMPORARY, with convertNotesLists: the same for a whole workspace. @param {Untrusted} workspace */
export function convertWorkspaceNotesLists(workspace) {
  if (!workspace || !Array.isArray(workspace.categories)) return workspace;
  const trash = Array.isArray(workspace.trash) ? workspace.trash : [];
  const lists = [
    ...workspace.categories.flatMap((/** @type {Untrusted} */ category) => Array.isArray(category?.lists) ? category.lists : []),
    ...trash.flatMap((/** @type {Untrusted} */ entry) => entry?.kind === 'list' ? [entry.entity] : entry?.kind === 'category' && Array.isArray(entry.entity?.lists) ? entry.entity.lists : []),
  ];
  if (convertNotesLists(lists, trash)) stampVersion(workspace);
  return workspace;
}

// A list shared with other people. Its items and its deletions are kept in a shared list of their own, one
// encrypted row that everyone on the list reads and saves (shared-list.js), and the workspace holds a pointer:
// the list with a `sharedId`, no items, and under `shared` what this account pinned when the list reached it,
// the owner's account and signing key and the highest key epoch accepted. A pointer keeps the list's place among
// the person's own categories and lists, its last known name, and their own reminders for its tasks by task ID.
//
// The board the apps work on is the workspace with every pointer filled in from its shared list: the list's
// items sit in `tasks` like any other list's, and its deletions in the trash, marked `shared` with the list's
// `sharedId`. Everything here that changes a workspace therefore works on shared lists too, and `splitBoard`
// takes the result apart again: what goes into the workspace, and what goes into each shared list.
const uuidPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/;
/** @param {{ sharedId?: string } | null | undefined} list */
export const isSharedList = list => typeof list?.sharedId === 'string';
// A category shared with other people (shared-category.js): its name, icon and the order of its lists are kept in
// the category's content beside the workspace, and each of its lists is a pointer like any shared list's, whose
// `shared.category` names the category. The workspace's category holds `sharedCategoryId` and under
// `sharedCategory` what this account pinned for it: its owner, the owner's signing key and the epoch floor.
/** @param {{ sharedCategoryId?: string } | null | undefined} category */
export const isSharedCategory = category => typeof category?.sharedCategoryId === 'string';
/**
 * Whether a list is in a shared category, as the pointer of a list in one says.
 * @param {{ sharedId?: string, shared?: SharedListPin } | null | undefined} list
 */
export const inSharedCategory = list => isSharedList(list) && typeof list?.shared?.category === 'string';
// An archived category is put out of sight but kept whole, for as long as the person wants it: `archivedAt` is when it
// was archived. It stays in `categories`, in its place, so unarchiving puts it back where it was, and it counts
// toward every limit like any other. The board leaves it out of the category bar, the sidebar and the list picker
// while it is closed, and its reminders don't go off until it is unarchived. Archiving is the person's own: in a
// shared category it is kept on their workspace's copy, not in the category's content, so it hides it for them alone.
/** @param {{ archivedAt?: number } | null | undefined} category */
export const isArchivedCategory = category => Number.isSafeInteger(category?.archivedAt);
/** Whether a list is archived on its own inside an active category. @param {{ archivedAt?: number } | null | undefined} list */
export const isArchivedList = list => Number.isSafeInteger(list?.archivedAt);
/**
 * The categories the bar and sidebar show: those not archived, then the open one if it is archived.
 * @param {{ categories: Category[], selectedId: string | null }} workspace
 */
export function shownCategories({ categories, selectedId }) {
  const shown = categories.filter(category => !isArchivedCategory(category));
  const open = categories.find(category => category.id === selectedId);
  return open && isArchivedCategory(open) ? [...shown, open] : shown;
}
/** @param {{ categories: Category[] }} workspace */
export const archivedCategories = ({ categories }) => categories.filter(isArchivedCategory);
/**
 * The lists a category shows on the board: those not archived, then the open archived one if any.
 * @param {Category | null | undefined} category
 * @param {string | null} [openArchivedListId]
 */
export function shownLists(category, openArchivedListId = null) {
  if (!category) return [];
  if (isArchivedCategory(category)) return category.lists;
  const shown = category.lists.filter(list => !isArchivedList(list));
  const open = openArchivedListId ? category.lists.find(list => list.id === openArchivedListId && isArchivedList(list)) : null;
  return open ? [...shown, open] : shown;
}
/** Archived lists belonging to active categories, in workspace order. @param {{ categories: Category[] }} workspace */
export const archivedLists = ({ categories }) => categories.flatMap(category =>
  isArchivedCategory(category) ? [] : category.lists.filter(isArchivedList).map(list => ({ category, list })));
export const ARCHIVE_LAST_CATEGORY = 'Keep at least one category that isn’t archived.';
export const SHARED_CATEGORY_MOVE = 'A list shared on its own can’t move into a shared category. Remove the people on it first.';
export const SHARED_CATEGORY_MOVE_OUT = 'A list in a shared category is shared with everyone in it, so it can’t simply move to another category. Moving it out in the Noticas app leaves you a copy and deletes it for everyone in the category.';
/**
 * The newest shape of a shared list's contents this Noticas reads. Version 2 added notes among tasks: an older
 * Noticas would turn a note in a list of tasks into a task, so a shared list says it is version 2 while it holds a
 * note, in its items or its trash, and version 1 otherwise.
 */
export const SHARED_LIST_VERSION = 2;
/**
 * The version a shared list's contents need for what they hold.
 * @param {{ tasks?: Item[], trash?: { entity: Category | List | Item }[] }} content
 */
export const sharedListVersion = content => [...(content.tasks ?? []), ...(content.trash ?? []).map(entry => entry.entity)].some(item => isNote(/** @type {Item} */ (item))) ? 2 : 1;
export const SHARED_LIST_UNAVAILABLE = 'This shared list isn’t available right now.';

// A reminder on a shared task is one person's own alert: it never repeats, since completing a repeating task
// makes the next one for everybody.
/** @param {{ date: string, time?: string }} reminder */
const ownReminder = ({ date, time }) => (time ? { date, time } : { date });

// Marked as a note's, since the workspace holds it apart from the note: see version 11.
/**
 * An item's reminder as a shared list's pointer keeps it.
 * @param {Item & { reminder: import('./reminders.js').Reminder }} item
 */
export const pointerReminder = item => ({ ...ownReminder(item.reminder), ...(isNote(item) ? { note: /** @type {const} */ (true) } : {}) });
/** @param {PointerReminder} reminder */
const fromPointer = ({ note, ...reminder }) => reminder;

/** @param {Item} item */
const withoutReminder = ({ reminder, ...task }) => task;

/**
 * What a shared list on the board holds for everyone on it, as it is saved in the shared list itself.
 * @param {List} list
 * @param {TrashEntry[]} trash
 * @returns {SharedListContent}
 */
function sharedListContent(list, trash) {
  /** @type {SharedListContent} */
  const content = {
    version: SHARED_LIST_VERSION, name: list.name,
    tasks: list.tasks.map(withoutReminder),
    // A reminder is the person's own, also on a task they deleted.
    trash: /** @type {DeletedItem[]} */ (trash.filter(entry => entry.shared === list.sharedId)).map(({ categoryId, listId, shared, ...entry }) => ({
      ...entry, entity: withoutReminder(entry.entity), ...(entry.children && { children: entry.children.map(withoutReminder) }),
    })),
  };
  if (list.at) content.at = list.at;
  content.version = sharedListVersion(content);
  return content;
}

/**
 * A pointer filled in with its shared list's contents, as the board shows it. `pointer` is the workspace's.
 * @param {List} pointer
 * @param {SharedListContent} content
 * @returns {List}
 */
export function fillSharedList(pointer, content) {
  const { reminders = {}, ...list } = pointer;
  /** @type {List & { kind?: string }} */
  const filled = {
    ...list, name: content.name,
    tasks: content.tasks.map(task => Object.hasOwn(reminders, task.id) && !task.done
      ? { ...task, reminder: fromPointer(reminders[task.id]) } : task),
  };
  // TEMPORARY, with convertNotesLists: a pointer saved before lists held both kept the list's kind.
  delete filled.kind;
  if (content.at) filled.at = content.at;
  delete filled.unavailable;
  return filled;
}

/**
 * Takes a board apart: the workspace as it is saved, with each shared list reduced to its pointer, and the
 * contents of each shared list by `sharedId`. A list the board couldn't show (`unavailable`) has no contents here
 * and keeps its pointer as it was.
 * @param {Workspace} board
 * @returns {{ workspace: Workspace, lists: Map<string, SharedListContent> }}
 */
export function splitBoard(board) {
  /** @type {Map<string, SharedListContent>} */
  const lists = new Map();
  const categories = board.categories.map(category => !category.lists.some(isSharedList) ? category : {
    ...category,
    lists: category.lists.map(list => {
      if (!isSharedList(list)) return list;
      const { at, unavailable, tasks, ...rest } = list;
      /** @type {List} */
      const pointer = { ...rest, tasks: [] };
      if (unavailable) return pointer;
      lists.set(/** @type {string} */ (list.sharedId), sharedListContent(list, board.trash));
      const reminders = Object.fromEntries(tasks.filter(task => task.reminder && !task.done).map(task => [task.id, pointerReminder(/** @type {Item & { reminder: import('./reminders.js').Reminder }} */ (task))]));
      if (Object.keys(reminders).length) pointer.reminders = reminders;
      else delete pointer.reminders;
      return pointer;
    }),
  });
  if (!lists.size && !board.trash.some(entry => entry.shared) && categories.every((category, index) => category === board.categories[index])) {
    return { workspace: board, lists };
  }
  return { workspace: stampVersion({ ...board, categories, trash: board.trash.filter(entry => !entry.shared) }), lists };
}

export const CATEGORY_NAME_LIMIT = 24;
export const LIST_NAME_LIMIT = 40;
const MAX_CATEGORIES = 25;
const MAX_LISTS_PER_CATEGORY = 30;
const MAX_TASKS_PER_LIST = 500;
const MAX_TASKS_PER_WORKSPACE = 2000;
// The trash keeps what was deleted for TRASH_DAYS, as Google Keep and Drive do, up to the last TRASH_LIMIT deletions.
// Deleted things are kept whole inside the workspace, so they also give way, oldest first, when the workspace would
// otherwise pass its size limit: the trash never stops a change to what is still in use.
export const TRASH_LIMIT = 200;
export const TRASH_DAYS = 30;
const TRASH_KEPT_MS = TRASH_DAYS * 24 * 60 * 60 * 1000;
const encoder = new TextEncoder();

/**
 * Whether a deletion is older than the trash keeps. Entries saved before deletions had a time stay until pushed out.
 * A device whose clock is ahead of the time the server last vouched for counts by that time: see trusted-time.js.
 * @param {{ deleted?: number }} entry
 * @param {number} now
 */
export const trashExpired = (entry, now) => entry.deleted !== undefined && Number.isSafeInteger(entry.deleted) && entry.deleted <= trustedTime(now) - TRASH_KEPT_MS;

// How many of a list's items count toward the limits: the open ones. Completed tasks are history, held back only by
// the workspace's size. A note is never completed, so every note counts.
/** @param {readonly Item[]} tasks */
const openCount = tasks => tasks.reduce((n, task) => n + (task?.done === true ? 0 : 1), 0);

// A shared list is one record of its own with room for MAX_TASKS_PER_LIST items, completed ones included
// (shared-list.js). A list of the person's own can have that many open.
/** @param {Untrusted} list @returns {CountProblem | null} */
function listCountProblem(list) {
  if (!Array.isArray(list?.tasks)) return null;
  const sharedList = isSharedList(list);
  if ((sharedList ? list.tasks.length : openCount(list.tasks)) <= MAX_TASKS_PER_LIST) return null;
  const name = `“${list.name}”`;
  const message = sharedList
    ? `${name} is shared and can have up to ${MAX_TASKS_PER_LIST} tasks and notes, completed tasks included. Delete some to make room.`
    : `${name} can have up to ${MAX_TASKS_PER_LIST} open tasks and notes. Complete, move or delete some to make room.`;
  return { code: 'list', message, listId: list.id, listName: list.name, sharedList };
}

/**
 * The first of the workspace's count limits it passes, as the details of a WorkspaceLimitError (see its `code`),
 * or null.
 * @param {Untrusted} workspace
 * @returns {CountProblem | null}
 */
function workspaceCountProblem(workspace) {
  if (!Array.isArray(workspace?.categories)) return null;
  if (workspace.categories.length > MAX_CATEGORIES) return { code: 'categories', message: `You can have up to ${MAX_CATEGORIES} categories.` };

  let tasks = 0;
  for (const category of workspace.categories) {
    const lists = category && Object.hasOwn(category, 'lists') ? category.lists : category?.columns;
    if (!Array.isArray(lists)) continue;
    if (lists.length > MAX_LISTS_PER_CATEGORY) {
      const name = typeof category.name === 'string' ? `“${category.name}”` : 'A category';
      return { code: 'lists', message: `${name} can have up to ${MAX_LISTS_PER_CATEGORY} lists.`, categoryName: category.name };
    }
    for (const list of lists) {
      if (!Array.isArray(list?.tasks)) continue;
      const problem = listCountProblem(list);
      if (problem) return problem;
      // A shared list's items are not in the workspace, so they don't count toward its total.
      if (isSharedList(list)) continue;
      tasks += openCount(list.tasks);
      if (tasks > MAX_TASKS_PER_WORKSPACE) {
        return { code: 'total', message: `Noticas can hold up to ${MAX_TASKS_PER_WORKSPACE.toLocaleString('en')} open tasks and notes. Complete or delete some to make room.` };
      }
    }
  }
  return null;
}
/**
 * How much of its size limit the workspace on a board takes, from 0 to past 1. Deletions kept in Recently deleted
 * count: they are saved with it.
 * @param {Workspace} board
 */
export function workspaceFill(board) {
  return encoder.encode(serializeBackup(splitBoard(board).workspace)).byteLength / MAX_WORKSPACE_BYTES;
}
/**
 * What takes the workspace's space, each as a share of its size limit as workspaceFill gives it: completed tasks,
 * Recently deleted, and the rest (open tasks and notes, and the lists and categories that hold them). The three add up
 * to `used`. Shared lists are saved apart, so their items count toward none of them.
 * @param {Workspace} board
 */
export function workspaceSpace(board) {
  const { workspace } = splitBoard(board);
  /** @param {string} text */
  const bytes = text => encoder.encode(text).byteLength;
  const total = bytes(serializeBackup(workspace));
  const deleted = total - bytes(serializeBackup({ ...workspace, trash: [] }));
  let completed = 0;
  for (const category of workspace.categories) {
    for (const list of category.lists) {
      // Each with the comma that parts it from the next.
      for (const task of list.tasks) if (task.done) completed += bytes(JSON.stringify(task)) + 1;
    }
  }
  /** @param {number} value */
  const share = value => value / MAX_WORKSPACE_BYTES;
  return { used: share(total), completed: share(completed), deleted: share(deleted), open: share(total - completed - deleted) };
}
// From here Settings marks the space used, and the person is told once that Noticas is nearly full.
export const WORKSPACE_NEARLY_FULL = 0.9;
/** @param {Untrusted} workspace */
export const workspaceCountError = workspace => workspaceCountProblem(workspace)?.message ?? '';
export const LIST_ITEM_LIMIT = MAX_TASKS_PER_LIST;
export const OPEN_ITEM_LIMIT = MAX_TASKS_PER_WORKSPACE;

// On a board, the workspace and each shared list are saved apart, so each has its own size limit. An error for a
// shared list names it in `shared`.
/** @param {Workspace} workspace */
export function assertWorkspaceLimits(workspace) {
  const problem = workspaceCountProblem(workspace);
  if (problem) throw new WorkspaceLimitError(problem.message, problem);
  const { workspace: personal, lists } = splitBoard(workspace);
  const bytes = encodeWorkspaceData(serializeBackup(personal)).byteLength;
  for (const [id, content] of lists) {
    const text = JSON.stringify(content);
    if (text.length > MAX_SHARED_LIST_BYTES || (text.length * 3 > MAX_SHARED_LIST_BYTES && encoder.encode(text).byteLength > MAX_SHARED_LIST_BYTES)) {
      throw new WorkspaceLimitError(SHARED_LIST_SIZE_ERROR, { code: 'shared-size', shared: id });
    }
  }
  return bytes;
}

/**
 * Drops from the trash what it no longer keeps, oldest first: deletions older than TRASH_DAYS, any before the last
 * TRASH_LIMIT, and as many more as it takes for the workspace to fit its size limit. Then checks the workspace's
 * limits as assertWorkspaceLimits does. Replaces `workspace.trash` when something is dropped. Returns the entries
 * dropped to fit the size, which the person is told about: the others go as the trash says they will.
 * @param {Workspace} workspace
 * @param {number} [now]
 * @param {TransitionReport} [report]
 */
export function fitWorkspaceLimits(workspace, now = Date.now(), report = undefined) {
  /** @type {TrashEntry[]} */
  const forSize = [];
  // The workspace and each shared list keep their own trash, each with its own limits.
  const counts = new Map();
  for (const entry of workspace.trash) counts.set(entry.shared, (counts.get(entry.shared) ?? 0) + 1);
  const kept = workspace.trash.filter(entry => {
    const later = counts.get(entry.shared) - 1;
    counts.set(entry.shared, later);
    return !trashExpired(entry, now) && later < TRASH_LIMIT;
  });
  if (kept.length !== workspace.trash.length) workspace.trash = kept;
  for (;;) {
    /** @type {string | undefined} */
    let shared;
    try {
      const bytes = assertWorkspaceLimits(workspace);
      if (report) report.workspaceFill = bytes / MAX_WORKSPACE_BYTES;
      return forSize;
    }
    catch (error) {
      const size = error instanceof WorkspaceLimitError && (error.code === 'size' || error.code === 'shared-size');
      shared = error instanceof WorkspaceLimitError ? error.shared : undefined;
      if (!size || !workspace.trash.some(entry => entry.shared === shared)) throw error;
    }
    // Measuring it all again for each entry would be slow, so drop as many as the excess suggests, then measure again.
    const { workspace: personal, lists } = splitBoard(workspace);
    let excess = shared === undefined ? encoder.encode(serializeBackup(personal)).byteLength - MAX_WORKSPACE_BYTES
      : encoder.encode(JSON.stringify(lists.get(shared))).byteLength - MAX_SHARED_LIST_BYTES;
    const dropped = new Set();
    for (const entry of workspace.trash) {
      if (entry.shared !== shared) continue;
      if (dropped.size && excess <= 0) break;
      excess -= encoder.encode(JSON.stringify(entry)).byteLength + 1;
      dropped.add(entry);
      forSize.push(entry);
    }
    workspace.trash = workspace.trash.filter(entry => !dropped.has(entry));
  }
}

// The newest version of the workspace's shape this Noticas reads. See NewerWorkspaceError for when it has to rise.
//
// Version 2 added images. A version that came before them would refuse a note that is only an image as damaged, and
// would show the others without their images, so a workspace says it is version 2 while it holds any image and
// version 1 otherwise: only a workspace with images asks an older Noticas to update. Nothing saved needs converting.
//
// Version 3 added shared lists. A version that came before them would show a pointer as an empty list of the
// person's own and let it be filled, renamed and deleted, so a workspace says it is version 3 while it holds a
// pointer: only an account with a shared list asks an older Noticas to update.
//
// Version 4 stopped counting completed tasks toward the limits. A version that came before would refuse a list of
// more than 500 items, or a workspace of more than 2,000, as over a limit, with no word about updating. So a
// workspace says it is version 4 while it holds more than those versions allowed, in its lists or in a deleted list:
// only an account with that much history asks an older Noticas to update.
//
// Version 5 added sorting by reminder. A version that came before would refuse a list sorted that way as damaged, so
// a workspace says it is version 5 while one of its lists, or a deleted one, is sorted by reminder: only an account
// that sorts that way asks an older Noticas to update.
//
// Version 6 added putting a repeating reminder off with Later, which keeps where it was in its series. A version
// that came before would carry the later time on to every following occurrence, so a workspace says it is version 6
// while an open task, or a deleted one, holds a reminder put off that way: only an account with one asks an older
// Noticas to update, and only until that task is completed. Completing it puts its reminder back in its series.
//
// Version 7 added shared categories. A version that came before would take a shared category for one of the
// person's own, so a workspace says it is version 7 while it holds one.
//
// Version 9 added archived categories. A version that came before would show an archived category as one in use,
// set its reminders off, and drop `archivedAt` when it saved, so a workspace says it is version 9 while one of its
// categories is archived. Deleting a category unarchives it, so the trash never holds an archived one.
//
// Version 8 let a list hold tasks and notes together, each note marked `kind: 'note'`, where before a list was for
// one or the other. A version that came before would turn every note in a list of tasks into a task, so a workspace
// says it is version 8 while it holds a note, in a list or in the trash.
// Version 10 added archived lists. A version that came before would show an archived list as one in use,
// set its reminders off, and drop `archivedAt` when it saved, so a workspace says it is version 10 while any
// list is archived. Deleting a list or archiving its category clears the list's `archivedAt`.
//
// Version 11 let a note have a reminder. A version that came before would take the reminder off when it saved, so a
// workspace says it is version 11 while a note in it, or in the trash, has one, or a shared list's pointer holds one
// for a note: only an account with one asks an older Noticas to update.
export const WORKSPACE_VERSION = 11;
/** @param {Item} item */
const remindsOfNote = item => Boolean(item?.reminder && isNote(item));
/** @param {List} list */
const listRemindsOfNote = list => list.tasks.some(remindsOfNote)
  || Boolean(list.reminders && Object.values(list.reminders).some(reminder => reminder.note));
/** @param {Workspace} workspace */
const holdsNoteReminder = workspace => workspace.categories.some(category => category.lists.some(listRemindsOfNote))
  || Boolean(workspace.trash?.some(({ kind, entity }) => kind === 'task' ? remindsOfNote(entity)
    : kind === 'list' ? listRemindsOfNote(entity) : kind === 'category' && entity.lists.some(listRemindsOfNote)));
/** @param {Workspace} workspace */
function versionOf(workspace) {
  if (holdsNoteReminder(workspace)) return 11;
  let version = 1;
  let totalTasks = 0;
  /** @param {Item} task */
  const checkTask = task => {
    if (version < 8 && isNote(task)) version = 8;
    else if (version < 6 && task.reminder?.occurrence) version = 6;
    else if (version < 2 && task.images?.length) version = 2;
  };
  /** @param {List} list @param {boolean} countTotal */
  const checkList = (list, countTotal) => {
    if (version < 5 && list.sortOrder === 'reminder') version = 5;
    if (version < 4 && list.tasks.length > MAX_TASKS_PER_LIST) version = 4;
    if (countTotal && !isSharedList(list)) {
      totalTasks += list.tasks.length;
      if (version < 4 && totalTasks > MAX_TASKS_PER_WORKSPACE) version = 4;
    } else if (version < 3 && isSharedList(list)) {
      version = 3;
    }
    if (version < 8) {
      for (const task of list.tasks) {
        checkTask(task);
        if (version === 8) break;
      }
    }
  };
  for (const category of workspace.categories) {
    if (isArchivedCategory(category) && version < 9) version = 9;
    if (version < 7 && isSharedCategory(category)) version = 7;
    for (const list of category.lists) {
      if (isArchivedList(list)) return 10;
      checkList(list, true);
    }
  }
  if (version < 8 && workspace.trash?.length) {
    for (const entry of workspace.trash) {
      if (entry.kind === 'task') {
        checkTask(entry.entity);
        if (version < 8 && entry.children) {
          for (const child of entry.children) {
            checkTask(child);
            if (version === 8) break;
          }
        }
      } else if (entry.kind === 'list') {
        checkList(entry.entity, false);
      } else if (entry.kind === 'category') {
        for (const list of entry.entity.lists) checkList(list, false);
      }
      if (version === 8) break;
    }
  }
  return version;
}

/**
 * Sets the version a workspace needs for what it holds. Everything that changes a workspace ends with this.
 * @param {Workspace} workspace
 */
export function stampVersion(workspace) {
  workspace.version = versionOf(workspace);
  return workspace;
}

export function emptyState() {
  return { version: 1, categories: [], selectedId: null, haptics: true, trash: [] };
}

/**
 * Builds a board from content in the form of starter.json. The IDs of an account's starter board are worked out from
 * the account's ID and each item's number, so every device of the account starts the same one. Two devices that each
 * started before either reached the cloud then hold copies of one workspace, which merge like any others; two
 * unrelated ones could only be chosen between. The IDs look like any other and differ from account to account, so
 * nothing of one account's ever meets its like in a shared list. The words come from seeded.js: the IDs have to be
 * spread out, not secret. Number n takes the nth ID, so a number no longer used needs nothing here.
 * @param {typeof starter} content
 * @param {string} [owner]
 */
export function boardFromContent(content, owner) {
  const word = typeof owner === 'string' && owner ? seededWords(`noticas.starter.v1:${owner}`) : null;
  const ids = Array.from({ length: content.nextId - 1 }, () => word ? seededUuid(word) : uid());
  /** @param {number} number */
  const idOf = number => ids[number - 1];
  /** @param {StarterItem} item */
  const itemsOf = item => {
    const id = idOf(item.id);
    return [
      {
        id, title: item.title, details: item.details ?? '', done: false,
        ...(item.note ? { kind: /** @type {const} */ ('note') } : {}), ...(item.picture ? { images: [starterImage(owner)] } : {}),
      },
      ...(item.subtasks ?? []).map(child => ({ id: idOf(child.id), title: child.title, details: child.details ?? '', done: false, parentId: id })),
    ];
  };
  const categories = content.categories.map(({ id, name, icon, lists }) => ({
    id: idOf(id), name, icon, lists: lists.map(list => createList(list.name, list.items.flatMap(itemsOf), idOf(list.id))),
  }));
  return stampVersion({ ...emptyState(), categories, selectedId: categories[0]?.id ?? null });
}

/**
 * The workspace a new account starts with, whose content is starter.json. Its lists are named after what they are
 * about and most mix tasks and notes, since a list can hold both. Given the account's ID, it has the same IDs on
 * every device; without one, as for a workspace kept on one device only, they are new each time.
 * @param {string} [owner]
 */
export const initialState = owner => boardFromContent(starter, owner);
// A category's icon is the name of one in the app's set. Only its form is checked here, so a workspace saved by a
// newer version with icons this one lacks still loads; the interface shows its default icon for those.
/** @param {unknown} value */
const isCategoryIcon = value => typeof value === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(value);
/** @param {Untrusted} value */
const iconValue = value => {
  if (!isCategoryIcon(value)) throw new Error('Choose an icon from the list.');
  return value;
};
/** @param {unknown} value @param {number} limit */
const nameValue = (value, limit) => {
  const name = String(value ?? '').trim();
  if (!name || name.length > limit) throw new Error(`Use a name between 1 and ${limit} characters.`);
  return name;
};
/** @param {unknown} value */
const listNameValue = value => {
  const name = nameValue(value, LIST_NAME_LIMIT);
  if (!hasListTitleText(name)) throw new Error('Include at least one character besides emojis.');
  return name;
};
// A note needs a title, some text or an image.
const noteValue = ({ title = '', details = '' }, hasImage = false) => {
  title = oneLine(String(title ?? '')).trim();
  details = String(details).trim();
  if ((!title && !details && !hasImage) || title.length > TITLE_LIMIT || details.length > 10000) throw new Error('Write a note of up to 10,000 characters, with a title of up to 1,024.');
  return { title, details };
};
/** @param {import('./images.js').ImageRef[]} images */
const withImages = images => images.length ? { images } : {};
/** @param {{ title: string, details?: string }} text */
const taskValue = ({ title, details = '' }) => {
  title = oneLine(String(title ?? '')).trim();
  details = String(details).trim();
  if (!title || title.length > TITLE_LIMIT || details.length > 10000) throw new Error('Add a title (up to 1,024 characters) and details (up to 10,000 characters).');
  return { title, details };
};

const nonMeaningfulImageName = /^(?:image|blob|\d+|[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}|[\da-f]{16,}|(?:img|pxl|dsc|dcim|mvimg|vid)[_-]?\d[\d_-]*(?:[_-]?wa\d+)?)$/i;

/**
 * Turns a picked image's filename into a task title: strips any path and final extension, collapses whitespace, and
 * drops empty or auto-generated names (generic paste names, numeric IDs, UUIDs, hashes, camera/WhatsApp names).
 * @param {string | undefined} fileName
 */
export function imageTitleFromFile(fileName) {
  const leaf = String(fileName ?? '').split(/[\\/]/).pop() ?? '';
  const base = oneLine(leaf.replace(/\.[^.]*$/, '')).trim();
  if (!base || nonMeaningfulImageName.test(base)) return '';
  return base.slice(0, safeCut(base, TITLE_LIMIT)).trim();
}

/**
 * The title a new task is saved with: what was typed, or, for one with images and no title, the single file's name
 * (without extension) or `Image`, and for two or more images, `<n> images`.
 * @param {string | undefined} title
 * @param {number | boolean} imageCount
 */
export function newTaskTitle(title, imageCount, fileName = '') {
  const typed = String(title ?? '').trim();
  if (typed) return typed;
  const count = typeof imageCount === 'number' ? imageCount : (imageCount ? 1 : 0);
  if (count <= 0) return '';
  if (count > 1) return `${count} images`;
  return imageTitleFromFile(fileName) || IMAGE_NAME;
}

/**
 * Resolves a new task draft's title and details: if no title was typed, promotes the first line of details
 * (matching `toTask` when converting an untitled note), or falls back to `newTaskTitle` for image-only drafts.
 * @param {string | undefined} title
 * @param {string | undefined} details
 * @param {number | boolean} imageCount
 */
export function newTaskFields(title, details, imageCount, fileName = '') {
  const typed = String(title ?? '').trim();
  const body = String(details ?? '').trim();
  if (typed) return { title: typed, details: body };
  if (body) return promoteDetailsToTitle(body);
  return { title: newTaskTitle('', imageCount, fileName), details: '' };
}

/**
 * Normalizes a note's title and details when saved from the UI: a title-only note with no description or images
 * moves its title into details so the title field stays open for adding a heading later.
 * @param {string | undefined} title
 * @param {string | undefined} details
 * @param {number | boolean} [imageCount]
 */
export function normalizeNoteFields(title, details, imageCount = 0) {
  const typed = String(title ?? '').trim();
  const body = String(details ?? '').trim();
  const hasImages = typeof imageCount === 'number' ? imageCount > 0 : Boolean(imageCount);
  if (typed && !body && !hasImages) return { title: '', details: typed };
  return { title: typed, details: body };
}

// The index describes the position in the destination after removal.
/**
 * @template T
 * @param {T[]} source
 * @param {T} entity
 * @param {number} index
 * @param {T[]} [destination]
 */
function move(source, entity, index, destination = source) {
  if (!Number.isInteger(index)) return;
  source.splice(source.indexOf(entity), 1);
  destination.splice(Math.max(0, Math.min(destination.length, index)), 0, entity);
}

/** @param {List} source @param {List} destination @param {Item} item @param {Item[]} children @param {ItemPosition} place */
function moveTaskWithChildren(source, destination, item, children, { index, done: targetDone, completedIndex }) {
  const moving = new Set([item, ...children]);
  const sameList = source === destination;
  const done = typeof targetDone === 'boolean' ? targetDone : item.done;
  const changesStatus = done !== item.done;
  if (done && children.some(child => !child.done)) {
    // Keep the active children together at their old position, or at the top of the new list.
    // The parent's saved position is also where it will return if it reopens.
    const firstActive = source.tasks.findIndex(task => moving.has(task) && !task.done);
    index = sameList ? source.tasks.slice(0, firstActive).filter(task => !moving.has(task)).length : 0;
  }
  source.tasks = source.tasks.filter(task => !moving.has(task));
  destination.tasks.splice(Math.max(0, Math.min(destination.tasks.length, index)), 0, item, ...children);
  if (changesStatus) {
    for (const child of children) {
      child.done = done;
      if (!done) delete child.completedOrder;
    }
  }
  item.done = done;
  delete item.parentId;
  if (!done) delete item.completedOrder;

  const completedChildren = done && changesStatus ? children : completedTasks(children);
  if (done || (!sameList && completedChildren.length)) {
    const completed = completedTasks(destination.tasks).filter(task => !moving.has(task));
    const position = done && completedIndex !== undefined && Number.isInteger(completedIndex) ? Math.max(0, Math.min(completed.length, completedIndex)) : 0;
    completed.splice(position, 0, ...(done ? [item] : []), ...completedChildren);
    setCompletedOrder(completed);
  }
}

/** @param {List} source @param {List} destination @param {ItemPosition & { taskId: string }} action */
export function previewTaskGroupMove(source, destination, action) {
  /** @param {List} list */
  const copy = list => ({ ...list, tasks: list.tasks.map(task => ({ ...task })) });
  const from = copy(source);
  const to = source === destination ? from : copy(destination);
  const parent = /** @type {Item} */ (from.tasks.find(task => task.id === action.taskId));
  moveTaskWithChildren(from, to, parent, taskChildren(from.tasks, parent.id), action);
  return to;
}

/**
 * Applies an action to a copy of the state and returns the copy. `report`, when given, gets `trashDropped`: the
 * deletions dropped from the trash, oldest first, so the change would fit the size limit (see fitWorkspaceLimits).
 * @param {Workspace} current
 * @param {WorkspaceAction} action
 * @param {TransitionReport} [report]
 * @returns {Workspace}
 */
export function transition(current, action, report) {
  // When the action happens, for the times a note keeps. Tests pass their own.
  const now = action.now !== undefined && Number.isSafeInteger(action.now) ? action.now : trustedStamp(Date.now());
  if ((action.type === 'category.select' || action.type === 'haptics')
    && current.version
    && current.trash.length <= TRASH_LIMIT
    && !current.trash.some(entry => trashExpired(entry, now))) {
    let next;
    if (action.type === 'category.select') {
      const category = current.categories.find(c => c.id === (action.categoryId || current.selectedId));
      next = category ? { ...current, selectedId: category.id } : { ...current };
    } else {
      next = { ...current, haptics: Boolean(/** @type {{ enabled?: boolean }} */ (action).enabled) };
    }
    if (report) report.trashDropped = [];
    return next;
  }
  const state = structuredClone(current);
  const { categories, trash } = state;
  // What the action names, whichever kind it is.
  const target = /** @type {{ listId?: string, taskId?: string, toCategoryId?: string, toListId?: string }} */ (action);
  const category = categories.find(c => c.id === (action.categoryId || state.selectedId));
  const list = category?.lists.find(c => c.id === target.listId);
  const item = list?.tasks.find(t => t.id === target.taskId);

  /**
   * @template T
   * @param {TrashEntry['kind']} kind
   * @param {T[]} items
   * @param {T} entity
   * @param {{ categoryId?: string, listId?: string, children?: Item[], shared?: string }} [parent]
   */
  function remove(kind, items, entity, parent = {}) {
    const index = items.indexOf(entity);
    items.splice(index, 1);
    trash.push(/** @type {TrashEntry} */ ({ kind, entity, index, ...parent, deleted: now }));
    return index;
  }

  // A shared list the board can't show has no items here to change, and nothing may be put into it.
  const { toListId, toCategoryId } = target;
  const destination = toListId === undefined ? null
    : categories.find(c => c.id === (toCategoryId || category?.id))?.lists.find(c => c.id === toListId);
  if ((list?.unavailable || destination?.unavailable) && /^task\.|^list\.(rename|delete-completed|restore-completed)$/.test(action.type)) {
    throw new Error(SHARED_LIST_UNAVAILABLE);
  }
  const deletedEntry = action.type !== 'undo' ? null : (action.deletedId === undefined ? trash.at(-1) : trash.find(entry => entry.entity.id === action.deletedId));
  if (deletedEntry?.shared && categories.some(c => c.lists.some(peer => peer.sharedId === deletedEntry.shared && peer.unavailable))) {
    throw new Error(SHARED_LIST_UNAVAILABLE);
  }

  switch (action.type) {
    case 'category.add': {
      const id = action.id || uid();
      const name = nameValue(action.name, CATEGORY_NAME_LIMIT);
      categories.push(action.icon === undefined ? { id, name, lists: [] } : { id, name, icon: iconValue(action.icon), lists: [] });
      state.selectedId = id;
      break;
    }
    case 'category.import': {
      // Imported categories arrive whole, with their lists and tasks.
      categories.push(...structuredClone(action.categories));
      state.selectedId = action.categories[0]?.id ?? state.selectedId;
      if (!validateState(state)) throw new Error('These lists could not be imported.');
      break;
    }
    case 'category.rename': {
      if (!category) break;
      const name = nameValue(action.name, CATEGORY_NAME_LIMIT);
      const icon = action.icon === undefined ? category.icon : iconValue(action.icon);
      category.name = name;
      if (icon !== undefined) category.icon = icon;
      break;
    }
    case 'category.select': if (category) state.selectedId = category.id; break;
    case 'category.archive': {
      if (!category || isArchivedCategory(category)) break;
      const others = categories.filter(each => each !== category && !isArchivedCategory(each));
      if (!others.length) throw new Error(ARCHIVE_LAST_CATEGORY);
      category.archivedAt = now;
      // Archiving a category absorbs any lists archived inside it so unarchiving brings them all back.
      for (const each of category.lists) delete each.archivedAt;
      // The open category, archived, gives way to the one beside it among those still shown, as a deleted one does.
      if (state.selectedId === category.id) {
        const index = categories.indexOf(category);
        state.selectedId = (categories.slice(index + 1).find(each => !isArchivedCategory(each)) ?? others[others.length - 1]).id;
      }
      break;
    }
    case 'category.unarchive':
      if (category) {
        delete category.archivedAt;
        for (const each of category.lists) delete each.archivedAt;
      }
      break;
    case 'category.move': if (category) move(categories, category, action.index); break;
    case 'category.delete': {
      if (!category) break;
      // A shared category leaves through Delete for me or Delete for everyone (shared-lists.js).
      if (isSharedCategory(category)) throw new Error('A shared category can’t be moved to the trash.');
      // A shared list is not this person's alone to delete, and would not come back with the category.
      if (category.lists.some(isSharedList)) throw new Error('Move this category’s shared lists to another category first.');
      // A deleted category comes back from the trash as one in use.
      delete category.archivedAt;
      for (const each of category.lists) delete each.archivedAt;
      const index = remove('category', categories, category);
      if (state.selectedId === category.id) {
        state.selectedId = (categories.slice(index).find(each => !isArchivedCategory(each))
          ?? categories.slice(0, index).findLast(each => !isArchivedCategory(each)) ?? categories[index] ?? categories.at(-1))?.id ?? null;
      }
      break;
    }
    case 'list.add': {
      if (!category) break;
      category.lists.push(createList(listNameValue(action.name), [], action.id || undefined));
      break;
    }
    case 'list.import': {
      // A list arriving whole, with its items: a recovery copy of a shared list put back as a list of the person's own.
      if (!category) break;
      category.lists.push(structuredClone(action.list));
      const problem = workspaceCountError(state);
      if (problem) throw new Error(problem);
      if (!validateState(state)) throw new Error('This list could not be added.');
      break;
    }
    case 'list.rename': if (list) list.name = listNameValue(action.name); break;
    case 'list.sort': if (list && SORT_ORDERS.includes(action.sortOrder)) list.sortOrder = action.sortOrder; break;
    case 'list.archive':
      if (list && !isArchivedCategory(category) && !isArchivedList(list)) list.archivedAt = now;
      break;
    case 'list.unarchive':
      if (list) delete list.archivedAt;
      break;
    case 'list.delete': {
      if (!category || !list) break;
      // A list in a shared category is deleted for everyone in it, and kept in the category's Recently deleted: its
      // pointer goes, and the category's content notes the deletion when the board is saved.
      if (inSharedCategory(list)) {
        category.lists.splice(category.lists.indexOf(list), 1);
        state.trash = trash.filter(entry => entry.shared !== list.sharedId);
        break;
      }
      // A shared list leaves the board through `list.unpin`, once whoever asked has dealt with the shared list itself.
      if (isSharedList(list)) throw new Error('A shared list can’t be moved to the trash.');
      // A deleted list comes back from the trash as one in use.
      delete list.archivedAt;
      remove('list', category.lists, list, { categoryId: category.id });
      break;
    }
    // Takes a shared list off this person's board: its pointer goes, with their reminders for its tasks. The shared
    // list itself is untouched, and its deletions stay in it.
    case 'list.unpin': {
      if (!category || !list || !isSharedList(list)) break;
      category.lists.splice(category.lists.indexOf(list), 1);
      state.trash = trash.filter(entry => entry.shared !== list.sharedId);
      break;
    }
    // A list just added and left unnamed goes without a trace: it holds nothing, so there is nothing to keep in the trash.
    case 'list.discard': if (category && list && !list.tasks.length) category.lists.splice(category.lists.indexOf(list), 1); break;
    case 'list.delete-completed': if (list) list.tasks = list.tasks.filter(task => !task.done); break;
    case 'list.restore-completed': {
      // Undo for Delete completed tasks puts saved copies back where each was, `items` being { index, task } in order.
      if (!list || !Array.isArray(action.items)) break;
      const present = new Set(list.tasks.map(task => task.id));
      for (const { index, task } of action.items) {
        if (!task || present.has(task.id) || !Number.isInteger(index)) continue;
        list.tasks.splice(Math.max(0, Math.min(list.tasks.length, index)), 0, structuredClone(task));
        present.add(task.id);
      }
      if (!validateState(state)) throw new Error('Those tasks could not be put back.');
      break;
    }
    // Every completed task in the person's own lists, which is what takes their space; shared lists are saved apart.
    case 'workspace.delete-completed':
      for (const each of categories) for (const own of each.lists) if (!isSharedList(own)) own.tasks = own.tasks.filter(task => !task.done);
      break;
    case 'list.move': {
      const destination = action.toCategoryId === undefined ? category : categories.find(c => c.id === action.toCategoryId);
      if (!category || !list || !destination || !Number.isInteger(action.index)) break;
      // A list of this person's own moves into a shared category, which then shares it as a copy of its own
      // (shared-categories.js). One shared on its own can't, and one leaves a shared category only as a copy, which
      // moveOutOfCategory makes.
      if (destination !== category && isSharedCategory(destination) && isSharedList(list)) throw new Error(SHARED_CATEGORY_MOVE);
      if (destination !== category && isSharedCategory(category)) throw new Error(SHARED_CATEGORY_MOVE_OUT);
      move(category.lists, list, action.index, destination.lists);
      if (isArchivedCategory(destination)) delete list.archivedAt;
      if (action.selectDestination) state.selectedId = destination.id;
      if (destination !== category) {
        // Deleted tasks still belong to the list that moved.
        for (const entry of trash) {
          if (entry.kind === 'task' && entry.listId === list.id && entry.categoryId === category.id) entry.categoryId = destination.id;
        }
      }
      break;
    }
    case 'task.add': {
      if (!list) break;
      const images = imagesValue(action.images);
      if (action.kind === 'note') {
        list.tasks.splice(addIndex(list.tasks, action), 0,
          { id: action.id || uid(), kind: 'note', ...noteValue(action, images.length > 0), done: false, created: now, edited: now,
            ...(action.reminder ? { reminder: reminderValue(action.reminder) } : {}), ...withImages(images) });
        break;
      }
      const task = {
        id: action.id || uid(), ...taskValue({ ...action, title: newTaskTitle(action.title, images.length) }), done: false,
        ...(action.reminder ? { reminder: reminderValue(action.reminder) } : {}), ...withImages(images),
      };
      const children = (action.subtasks ?? []).map(subtask => ({
        id: subtask.id || uid(), ...taskValue(subtask), done: Boolean(subtask.done), parentId: task.id,
      }));
      const completed = children.filter(child => child.done);
      if (completed.length) prependCompletedTasks(list.tasks, completed);
      list.tasks.splice(addIndex(list.tasks, action), 0, task, ...children);
      break;
    }
    case 'task.subtask.add': if (list && item && !isNote(item)) addSubtasks(list.tasks, item, [action]); break;
    case 'task.edit': {
      if (!list || !item) break;
      const mergedAction = {
        ...action,
        title: action.title === undefined ? item.title : action.title,
        details: action.details === undefined ? item.details : action.details,
      };
      if (isNote(item)) {
        const note = noteValue(mergedAction, Boolean(item.images?.length));
        if (note.title !== item.title || note.details !== item.details) Object.assign(item, note, { edited: now });
        break;
      }
      Object.assign(item, taskValue(mergedAction));
      if (action.subtasks?.length) {
        const parent = action.subtaskParentId ? parentForNewSubtasks(item, list.tasks) : item;
        if (parent && (!action.subtaskParentId || parent.id === action.subtaskParentId)) {
          addSubtasks(list.tasks, parent, action.subtasks);
        }
      }
      break;
    }
    case 'task.toggle': {
      if (!list || !item || isNote(item)) break;
      clearDetachedParents(list.tasks);
      if (item.done) {
        const children = taskChildren(list.tasks, item.id);
        const actionNow = action.now ? new Date(action.now) : new Date(now);
        item.done = false;
        delete item.completedOrder;
        if (item.reminder?.next) withdrawNextOccurrence(list, item, actionNow);
        // A done parent has every subtask done, so reopening one of them reopens the parent as well.
        const parent = doneParent(list.tasks, item);
        if (parent) {
          parent.done = false;
          delete parent.completedOrder;
          if (parent.reminder?.next) withdrawNextOccurrence(list, parent, actionNow);
        }
        // Undo supplies the IDs that were open before completion.
        for (const child of children) {
          if (action.reopenSubtaskIds && !action.reopenSubtaskIds.includes(child.id)) continue;
          child.done = false;
          delete child.completedOrder;
        }
        clearDetachedParents(list.tasks);
        break;
      }
      // Completing a parent's last open subtask leaves the parent open: it is done only when it is ticked itself.
      const children = taskChildren(list.tasks, item.id);
      // Keep the saved task position so reopening also restores child placement.
      const group = [item, ...children];
      const next = item.reminder?.repeat ? nextReminder(item.reminder, action.now ? new Date(action.now) : undefined) : null;
      if (item.reminder) item.reminder = seriesReminder(item.reminder);
      for (const task of group) task.done = true;
      prependCompletedTasks(list.tasks, group);
      if (next) addNextOccurrence(list, item, children, next, action.nextId);
      break;
    }
    // Sets the images of a note or task, in the order given. A note left with no words and no images is not kept:
    // whoever removes its last image deletes the note instead.
    case 'task.images': {
      if (!list || !item) break;
      const images = typeof action.removeId === 'string' && action.removeId
        ? (item.images ?? []).filter(image => image.id !== action.removeId)
        : imagesValue(action.images);
      if (!images.length && !item.title && !item.details) throw new Error('A note needs some text or an image.');
      if (images.length) item.images = images;
      else delete item.images;
      if (isNote(item)) item.edited = now;
      break;
    }
    case 'task.reminder': {
      if (!list || !item) break;
      if (action.reminder) item.reminder = reminderValue(action.reminder);
      else delete item.reminder;
      break;
    }
    // Puts an open task's or a note's reminder off until another day and time, keeping how it repeats: Later on its notification.
    case 'task.later': {
      if (!item?.reminder || item.done) break;
      if (!isReminderDate(action.date) || !isReminderTime(action.time)) throw new Error('Choose a valid reminder date and time.');
      item.reminder = laterReminder(item.reminder, action.date, action.time);
      break;
    }
    // A note can't be completed, so Done on its reminder takes it off, or moves a repeating one on to its next time.
    case 'task.reminder-done': {
      if (!item?.reminder || !isNote(item)) break;
      const next = nextReminder(item.reminder, action.now ? new Date(action.now) : undefined);
      if (next) item.reminder = next;
      else delete item.reminder;
      break;
    }
    // Turns a task into a note or a note into a task, where it is (setItemKind).
    case 'task.kind': if (list && item && itemKinds.includes(action.kind)) setItemKind(list, item, action.kind, now); break;
    case 'task.delete': {
      if (!category || !list || !item) break;
      clearDetachedParents(list.tasks);
      // A parent takes its child tasks with it. They wait in its undo entry and come back with it.
      const children = taskChildren(list.tasks, item.id);
      if (children.length) {
        const childSet = new Set(children);
        list.tasks = list.tasks.filter(task => !childSet.has(task));
      }
      // What is deleted from a shared list goes to that list's own trash.
      remove('task', list.tasks, item, {
        categoryId: category.id, listId: list.id, ...(children.length && { children }), ...(isSharedList(list) && { shared: list.sharedId }),
      });
      break;
    }
    case 'task.move': {
      const destinationCategory = action.toCategoryId === undefined ? category : categories.find(c => c.id === action.toCategoryId);
      const destination = destinationCategory?.lists.find(c => c.id === action.toListId);
      if (!list || !item || !destination || !Number.isInteger(action.index)) break;
      clearDetachedParents(list.tasks);
      if (destination !== list) clearDetachedParents(destination.tasks);
      // A note has no completion or nesting, and goes wherever it is put, except between a task and its subtasks:
      // it goes after them.
      if (isNote(item)) {
        move(list.tasks, item, action.index, destination.tasks);
        const tasks = destination.tasks;
        const at = tasks.indexOf(item);
        const indexById = new Map();
        for (let i = 0; i <= at; i++) indexById.set(tasks[i].id, i);
        let after = at;
        for (let i = at + 1; i < tasks.length; i++) {
          if (tasks[i].done) continue;
          const parentId = tasks[i].parentId;
          const parentAt = parentId === undefined ? -1 : (indexById.get(parentId) ?? -1);
          if (parentAt < 0 || parentAt > at) break;
          after = i;
        }
        if (after > at) tasks.splice(after, 0, ...tasks.splice(at, 1));
        break;
      }
      const subtasks = action.withSubtasks ? taskChildren(list.tasks, item.id) : [];
      // A task goes under a task, never under a note.
      const parentId = isNote(destination.tasks.find(task => task.id === action.parentId)) ? undefined : action.parentId;
      if (subtasks.length) {
        moveTaskWithChildren(list, destination, item, subtasks, action);
        // Tasks nest one level deep. An open task whose subtasks are all completed looks like any other task on the
        // board, so it can still become a subtask, and its completed subtasks go to its new parent.
        if (parentId && parentId !== item.id && !item.done && subtasks.every(task => task.done)) {
          item.parentId = parentId;
          if (groupTasks(destination.tasks).parents.has(item.id)) for (const task of subtasks) task.parentId = parentId;
          else delete item.parentId;
        }
        break;
      }
      move(list.tasks, item, action.index, destination.tasks);
      if (typeof action.done === 'boolean') item.done = action.done;
      if (!item.done) delete item.completedOrder;
      else if (action.completedIndex !== undefined && Number.isInteger(action.completedIndex)) {
        const completed = completedTasks(destination.tasks);
        const index = Math.max(0, Math.min(completed.length - 1, action.completedIndex));
        if (completed[index] !== item) {
          move(completed, item, index);
          setCompletedOrder(completed);
        }
      }
      // A subtask put in another place under the parent it has stays there: one of the two may be completed, and then
      // they aren't in the same visible group.
      const sameParent = list === destination && item.parentId === parentId;
      if (parentId) item.parentId = parentId;
      else delete item.parentId;
      // A completed task's place among the completed comes from when it was completed, not from where it is put, so it
      // can go under any task that takes subtasks.
      const parent = item.done && destination.tasks.find(task => task.id === item.parentId);
      const joins = parent && parent !== item && canAddSubtasks(parent, destination.tasks) && !taskChildren(destination.tasks, item.id).length;
      if (item.parentId && !sameParent && !joins && !groupTasks(destination.tasks).parents.has(item.id)) delete item.parentId;
      break;
    }
    case 'undo': {
      const entryIndex = action.deletedId === undefined ? trash.length - 1
        : trash.findIndex(entry => entry.entity.id === action.deletedId);
      if (entryIndex < 0) break;
      const entry = trash[entryIndex];
      const parentCategory = categories.find(c => c.id === entry.categoryId);
      const parentList = parentCategory?.lists.find(c => c.id === entry.listId);
      /** @type {unknown[] | undefined} The collection of that kind of thing. */
      const items = entry.kind === 'category' ? categories : entry.kind === 'list' ? parentCategory?.lists : parentList?.tasks;
      if (!items) throw new Error('Restore the containing category or list first.');
      if (entry.kind === 'task' && entry.replaced && parentList) {
        const { replaced } = entry;
        // A text that lost a clash in a shared list goes back into the item it was the text of, in place of the
        // text that is there now. `values` gives other text to put there instead, as when both are kept.
        const live = parentList.tasks.find(task => task.id === replaced.id);
        if (live) {
          /** @type {{ title?: string, details?: string }} */
          const given = action.values ?? { [replaced.field]: entry.entity[replaced.field] };
          const text = { title: live.title, details: live.details, ...(typeof given.title === 'string' && { title: given.title }), ...(typeof given.details === 'string' && { details: given.details }) };
          const value = isNote(live) ? noteValue(text, Boolean(live.images?.length)) : taskValue(text);
          if (value.title !== live.title || value.details !== live.details) Object.assign(live, value, isNote(live) ? { edited: now } : {});
          trash.splice(entryIndex, 1);
          break;
        }
        // The item is gone: the text comes back as an item of its own.
        delete entry.replaced;
      }
      let index = entry.index;
      // A deleted parent task comes back with its child tasks right after it.
      const restored = [entry.entity, ...(entry.kind === 'task' ? entry.children ?? [] : [])];
      // Replay later deletions from this collection with the restored items present.
      for (const later of trash.slice(entryIndex + 1)) {
        if (later.kind !== entry.kind || later.categoryId !== entry.categoryId || later.listId !== entry.listId) continue;
        if (later.index < index) index -= 1 + (later.children?.length ?? 0);
        else later.index += restored.length;
      }
      if (entry.kind === 'category') {
        delete entry.entity.archivedAt;
        for (const each of entry.entity.lists) delete each.archivedAt;
      } else if (entry.kind === 'list') {
        delete entry.entity.archivedAt;
      }
      items.splice(Math.min(Math.max(0, index), items.length), 0, ...restored);
      // Each item comes back in the form of its own kind, and a subtask whose parent has become a note stands alone.
      if (entry.kind === 'task') fitItems(/** @type {Item[]} */ (items), now);
      state.selectedId = entry.kind === 'category' ? entry.entity.id : entry.categoryId;
      trash.splice(entryIndex, 1);
      break;
    }
    case 'trash.purge': {
      // Deletes for good: one deletion with what was deleted inside it, or with no deletedId the whole trash.
      // Deletions that could only come back into a purged list or category go with it.
      if (action.deletedId === undefined) {
        // A shared list's deletions are everyone's; only the lists named in `owned` have theirs deleted for good.
        state.trash = trash.filter(entry => entry.shared && !action.owned?.includes(entry.shared));
        break;
      }
      // One deletion from a shared list goes for good only for that list's owner.
      const named = trash.find(entry => entry.entity.id === action.deletedId);
      if (named?.shared && !action.owned?.includes(named.shared)) break;
      const purged = new Set();
      const gone = new Set([action.deletedId]);
      for (let grew = true; grew;) {
        grew = false;
        for (const entry of trash) {
          if (purged.has(entry) || !(gone.has(entry.entity.id) || (entry.kind === 'list' && gone.has(entry.categoryId))
            || (entry.kind === 'task' && gone.has(entry.listId)))) continue;
          purged.add(entry);
          gone.add(entry.entity.id);
          if (entry.kind === 'category') for (const inner of entry.entity.lists) gone.add(inner.id);
          grew = true;
        }
      }
      state.trash = trash.filter(entry => !purged.has(entry));
      break;
    }
    case 'task.restore': {
      // Undo for turning an item into a note or a task puts the saved copies back where they were.
      if (!list || !Array.isArray(action.items) || !Number.isInteger(action.index)) break;
      const ids = new Set(action.items.map(saved => saved.id));
      for (const peerCategory of categories) {
        for (const peer of peerCategory.lists) peer.tasks = peer.tasks.filter(task => !ids.has(task.id));
      }
      list.tasks.splice(Math.max(0, Math.min(list.tasks.length, action.index)), 0, ...structuredClone(action.items));
      if (!validateState(state)) throw new Error('Those items could not be put back.');
      break;
    }
    case 'haptics': state.haptics = Boolean(action.enabled); break;
    default: throw new Error(`Unknown action: ${/** @type {{ type: unknown }} */ (action).type}`);
  }
  // An item that has landed in a shared list keeps the person's reminder as their own alert, without a repeat.
  for (const peerCategory of state.categories) {
    for (const peer of peerCategory.lists) {
      if (!isSharedList(peer)) continue;
      for (const task of peer.tasks) if (task.reminder?.repeat || task.reminder?.next) task.reminder = ownReminder(task.reminder);
    }
  }
  const dropped = fitWorkspaceLimits(state, now, report);
  if (report) report.trashDropped = dropped;
  return stampVersion(state);
}
// Validate stored content before it can reach the interface.
/** @param {Untrusted} s @returns {s is Workspace} */
export function validateState(s) {
  const seen = new Set();
  /** @param {unknown} value */
  const id = value => typeof value === 'string' && /^[a-zA-Z0-9-]{1,80}$/.test(value) && !seen.has(value) && !!seen.add(value);
  /** @param {string} value @param {number} limit */
  const name = (value, limit) => typeof value === 'string' && value.trim().length > 0 && value.length <= limit;
  /** @param {Untrusted} value */
  const stamp = value => value === undefined || (Number.isSafeInteger(value) && value > 0);
  // A note may have no title, as long as it has text; a task always has one. `untitled` lets any item go without, as
  // a deleted one may.
  /** @param {Untrusted} t */
  const taskOk = (t, untitled = false) => t && id(t.id) && (t.kind === undefined || t.kind === 'note') && typeof t.title === 'string' && t.title.length <= TITLE_LIMIT && typeof t.details === 'string' && t.details.length <= 10000
    && areImages(t.images)
    && (t.title.trim().length > 0 || ((untitled || t.kind === 'note') && (t.details.trim().length > 0 || t.images !== undefined))) && typeof t.done === 'boolean'
    && stamp(t.created) && stamp(t.edited)
    && (t.completedOrder === undefined || (Number.isSafeInteger(t.completedOrder) && t.completedOrder > 0))
    && (t.parentId === undefined || (typeof t.parentId === 'string' && /^[a-zA-Z0-9-]{1,80}$/.test(t.parentId) && t.parentId !== t.id))
    && (t.reminder === undefined || isReminder(t.reminder));
  // A pointer to a shared list names it and holds what was pinned for it; see isSharedList.
  /** @param {Untrusted} c */
  const pointerOk = c => typeof c.sharedId === 'string' && uuidPattern.test(c.sharedId) && !!c.shared && typeof c.shared === 'object'
    && typeof c.shared.owner === 'string' && uuidPattern.test(c.shared.owner) && isAccountPublicKey(c.shared.signingKey)
    && Number.isSafeInteger(c.shared.epoch) && c.shared.epoch >= 1 && c.shared.epoch <= MAX_LIST_EPOCH
    && (c.shared.members === undefined || Array.isArray(c.shared.members))
    // A list shared with this account to view only.
    && (c.shared.viewer === undefined || c.shared.viewer === true)
    // The shared category the list is in.
    && (c.shared.category === undefined || (typeof c.shared.category === 'string' && uuidPattern.test(c.shared.category)))
    // The owner before this one, for a list that changed hands, and the epoch at which it did.
    && (c.shared.handedOver === undefined || (!!c.shared.handedOver && typeof c.shared.handedOver === 'object'
      && typeof c.shared.handedOver.owner === 'string' && uuidPattern.test(c.shared.handedOver.owner) && isAccountPublicKey(c.shared.handedOver.signingKey)
      && Number.isSafeInteger(c.shared.handedOver.epoch) && c.shared.handedOver.epoch >= 1 && c.shared.handedOver.epoch <= MAX_LIST_EPOCH))
    && (c.reminders === undefined || (!!c.reminders && typeof c.reminders === 'object' && !Array.isArray(c.reminders)
      && Object.entries(c.reminders).every(([task, reminder]) => /^[a-zA-Z0-9-]{1,80}$/.test(task) && isReminder(reminder))));
  /** @param {Untrusted} c */
  const listOk = c => c && id(c.id) && c.kind === undefined && (c.sortOrder === undefined || SORT_ORDERS.includes(c.sortOrder)) && stamp(c.archivedAt) && name(c.name, LIST_NAME_LIMIT) && Array.isArray(c.tasks) && !listCountProblem(c) && c.tasks.every((/** @type {Untrusted} */ t) => taskOk(t))
    && (c.sharedId === undefined || pointerOk(c));
  /** @param {Untrusted} c */
  const sharedCategoryOk = c => typeof c.sharedCategoryId === 'string' && uuidPattern.test(c.sharedCategoryId) && !!c.sharedCategory
    && typeof c.sharedCategory === 'object' && typeof c.sharedCategory.owner === 'string' && uuidPattern.test(c.sharedCategory.owner)
    && isAccountPublicKey(c.sharedCategory.signingKey)
    && Number.isSafeInteger(c.sharedCategory.epoch) && c.sharedCategory.epoch >= 1 && c.sharedCategory.epoch <= MAX_LIST_EPOCH
    && (c.sharedCategory.members === undefined || Array.isArray(c.sharedCategory.members))
    // Every list in a shared category is one of its lists, or a list of the person's own on its way into it.
    && c.lists.every((/** @type {Untrusted} */ list) => !isSharedList(list) || list.shared.category === c.sharedCategoryId);
  /** @param {Untrusted} c */
  const catOk = c => c && id(c.id) && name(c.name, CATEGORY_NAME_LIMIT) && (c.icon === undefined || isCategoryIcon(c.icon)) && stamp(c.archivedAt) && Array.isArray(c.lists) && c.lists.length <= MAX_LISTS_PER_CATEGORY && c.lists.every(listOk)
    && (c.sharedCategoryId === undefined ? c.lists.every((/** @type {Untrusted} */ list) => !inSharedCategory(list)) : sharedCategoryOk(c));
  if (!s || !Number.isInteger(s.version) || s.version < 1 || s.version > WORKSPACE_VERSION || !Array.isArray(s.categories) || workspaceCountError(s) || !s.categories.every(catOk)) return false;
  if (typeof s.haptics !== 'boolean' || !Array.isArray(s.trash) || !stamp(s.updatedAt)) return false;
  // The workspace's deletions and each shared list's are counted apart.
  const deletions = new Map();
  for (const t of s.trash) {
    if (!t || !Number.isInteger(t.index) || t.index < 0 || !stamp(t.deleted)) return false;
    if (t.shared !== undefined && (typeof t.shared !== 'string' || t.kind !== 'task')) return false;
    // A replaced text names the item and the field it was the text of.
    if (t.replaced !== undefined && (t.kind !== 'task' || typeof t.replaced?.id !== 'string' || !['title', 'details'].includes(t.replaced.field))) return false;
    deletions.set(t.shared, (deletions.get(t.shared) ?? 0) + 1);
    if (deletions.get(t.shared) > TRASH_LIMIT) return false;
    if (t.kind === 'category' ? !catOk(t.entity) : t.kind === 'list' ? !listOk(t.entity) || typeof t.categoryId !== 'string' : t.kind === 'task' ? !taskOk(t.entity, true) || typeof t.categoryId !== 'string' || typeof t.listId !== 'string'
      || (t.children !== undefined && (!Array.isArray(t.children) || !t.children.every((/** @type {Untrusted} */ child) => taskOk(child, false) && child.parentId === t.entity.id))) : true) return false;
  }
  return s.selectedId === null || typeof s.selectedId === 'string';
}

/**
 * When a workspace was last changed, in Unix ms: its own `updatedAt` when present, or the latest timestamp
 * found on its items, categories, lists or trash as a fallback for older snapshots.
 * @param {Untrusted} workspace
 */
export function workspaceUpdatedAt(workspace) {
  if (Number.isSafeInteger(workspace?.updatedAt) && workspace.updatedAt > 0) return workspace.updatedAt;
  let latest = 0;
  /** @param {Untrusted} v */
  const check = v => { if (Number.isSafeInteger(v) && v > latest) latest = v; };
  for (const category of workspace?.categories ?? []) {
    check(category.archivedAt);
    for (const list of category.lists ?? []) {
      check(list.archivedAt);
      if (list.sharedId !== undefined) continue;
      for (const task of list.tasks ?? []) {
        check(task.edited);
        check(task.created);
      }
    }
  }
  for (const entry of workspace?.trash ?? []) check(entry.deleted);
  return latest || null;
}

/**
 * Whether a list and its deletions are valid on their own, as a shared list's contents are checked when they
 * arrive: by the rules every list follows, with IDs that are distinct within the list.
 * @param {Untrusted} list
 * @param {Untrusted[]} [trash]
 */
export function validateList(list, trash = []) {
  const category = uid();
  return validateState({
    version: 1, selectedId: null, haptics: true, categories: [{ id: category, name: 'Shared', lists: [list] }],
    trash: trash.map(entry => ({ ...entry, categoryId: category, listId: list.id })),
  });
}
