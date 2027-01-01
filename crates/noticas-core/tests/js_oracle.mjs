import { createInterface } from 'node:readline';
import {
  initialState, normalizeSearchQuery, searchTasks, stripEmojis, transition, validateState,
} from '../../../packages/core/src/model.js';
import {
  accountName, base64url, decryptWorkspaceSnapshot, deriveAccountKeys, encryptWorkspace,
  fromBase64url, importRecoveryCode, newAccountKeyPair, newRecoveryCode, newSigningKeyPair,
  openAccountPrivateKey, openSigningPrivateKey, openWorkspaceKey, sealWorkspaceKey,
} from '../../../packages/core/src/workspace-crypto.js';
import {
  acceptListHandover, decryptSharedCategory, decryptSharedList, encryptSharedCategory, encryptSharedList,
  makeCategoryGrant, makeListGrant, makeListHandover, openCategoryGrant, openListGrant,
  openListHandover, verifyListGrant,
} from '../../../packages/core/src/shared-list-crypto.js';
import { nextReminder, pendingReminders } from '../../../packages/core/src/reminders.js';
import { reminderSchedule } from '../../../packages/core/src/reminder-schedule.js';
import { mergeWorkspace } from '../../../packages/core/src/workspace-merge.js';
import { mergeSharedList, readSharedList, stampSharedList } from '../../../packages/core/src/shared-list.js';
import { readSharedCategory } from '../../../packages/core/src/shared-category.js';
import { createBackupFile, readBackupFile } from '../../../packages/core/src/backup-archive.js';
import { decryptImage, encryptImage } from '../../../packages/core/src/images.js';
import { starterImage } from '../../../packages/core/src/starter-image.js';
import { markdownFiles } from '../../../packages/core/src/markdown-export.js';
import { normalizeWorkspace } from '../../../packages/core/src/storage.js';
import { parseGoogleKeep } from '../../../packages/core/src/google-keep.js';
import { parseGoogleTasks } from '../../../packages/core/src/google-tasks.js';

async function importAesKey(b64, usages = ['encrypt', 'decrypt']) {
  return crypto.subtle.importKey('raw', fromBase64url(b64), { name: 'AES-GCM', length: 256 }, true, usages);
}

async function exportAesKey(key) {
  return base64url(new Uint8Array(await crypto.subtle.exportKey('raw', key)));
}

function errInfo(err) {
  return {
    errorName: err?.constructor?.name || 'Error',
    errorCode: err?.code ?? null,
    errorMessage: err?.message ?? String(err),
  };
}

// Fast deterministic PRNG for generating randomized merge scenarios
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeFakeImage(rng, num) {
  const hex = num.toString(16).padStart(12, '0').slice(-12);
  const sub = Math.floor(rng() * 0xffff).toString(16).padStart(4, '0');
  const keyChars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let key = '';
  for (let i = 0; i < 43; i++) key += keyChars[Math.floor(rng() * 64)];
  return {
    id: `00000000-${sub}-4000-8000-${hex}`,
    key,
    width: 64 + Math.floor(rng() * 512),
    height: 64 + Math.floor(rng() * 512),
  };
}

function makeBaseWorkspace(rng, seed) {
  const mkId = prefix => `${prefix}-${seed}-${Math.floor(rng() * 1e9).toString(36)}`;
  const c1 = mkId('cat');
  const c2 = mkId('cat');
  const c3 = mkId('cat');
  const l1 = mkId('list');
  const l2 = mkId('list');
  const l3 = mkId('list');
  const l4 = mkId('list');
  const t1 = mkId('task');
  const t2 = mkId('task');
  const t3 = mkId('task');
  const t4 = mkId('task');
  const t5 = mkId('task');
  const t6 = mkId('task');
  const t7 = mkId('task');
  return {
    version: 8,
    selectedId: c1,
    haptics: rng() > 0.5,
    categories: [
      {
        id: c1, name: 'Personal', icon: 'home',
        lists: [
          {
            id: l1, name: 'Tasks',
            tasks: [
              { id: t1, title: 'Alpha', details: 'Details A', done: false },
              { id: t2, title: 'Sub Alpha', details: '', done: false, parentId: t1 },
              {
                id: t3, title: 'Beta', details: 'Details B', done: false,
                reminder: { date: '2026-06-01', time: '09:00', repeat: { every: 1, unit: 'week', start: '2026-06-01' } },
              },
              { id: t4, title: 'Gamma', details: '', done: true, completedOrder: 1 },
              {
                id: t6, kind: 'note', title: '', details: 'Mixed note\nSecond line', done: false, created: 1000, edited: 1000,
                ...(rng() > 0.5 ? { reminder: { date: '2027-02-15', time: '14:00' } } : {}),
              },
            ],
          },
          {
            id: l2, name: 'Notes',
            tasks: [
              { id: t5, kind: 'note', title: 'Note 1', details: 'Body 1', done: false, created: 1000, edited: 1000 },
            ],
          },
        ],
      },
      {
        id: c2, name: 'Work', icon: 'briefcase',
        lists: [
          {
            id: l3, name: 'Projects',
            tasks: [
              {
                id: t7, title: 'Roadmap', details: 'Q3 deliverables', done: false,
                reminder: { date: '2027-04-10', time: '09:00' },
              },
            ],
          },
        ],
      },
      {
        id: c3, name: 'ArchiveBox', icon: 'box',
        lists: [
          { id: l4, name: 'Someday', tasks: [] },
        ],
      },
    ],
    trash: [],
  };
}

function mutateWorkspace(base, rng, sideTag, now, maxSteps = 5) {
  let state = structuredClone(base);
  const steps = 2 + Math.floor(rng() * maxSteps);
  const words = ['alpha', 'beta', 'gamma', 'delta', 'omega', 'sigma'];
  const icons = ['home', 'briefcase', 'cart', 'book', 'star', 'rocket', 'leaf'];
  const pickOf = arr => (arr.length ? arr[Math.floor(rng() * arr.length)] : null);

  for (let s = 0; s < steps; s++) {
    const stepNow = now + s * 10;
    const pick = Math.floor(rng() * 18);
    const cats = state.categories;
    const allLists = cats.flatMap(category => category.lists.map(list => ({ category, list })));
    const allTasks = allLists.flatMap(({ category, list }) => list.tasks.map(task => ({ category, list, task })));
    const mkNewId = prefix => `${prefix}-${sideTag}-${s}-${Math.floor(rng() * 1e6)}`;

    let action = null;
    if (pick === 0 && allLists.length) {
      // task.add: tasks, notes (some untitled), repeating reminders, subtasks
      const { category, list } = pickOf(allLists);
      const isNoteItem = rng() > 0.7;
      const hasRem = rng() > 0.65;
      const isRepeat = hasRem && !isNoteItem && rng() > 0.45;
      const title = isNoteItem && rng() > 0.5 ? '' : `Task ${sideTag} ${s} ${pickOf(words)}`;
      const details = isNoteItem || rng() > 0.4 ? `Info ${sideTag} ${pickOf(words)}` : '';
      action = {
        type: 'task.add',
        categoryId: category.id,
        listId: list.id,
        id: mkNewId('new'),
        title,
        details,
        ...(isNoteItem ? { kind: 'note' } : {}),
        ...(hasRem ? {
          reminder: isRepeat
            ? { date: '2026-06-10', time: '09:00', repeat: { every: 1, unit: rng() > 0.5 ? 'day' : 'week' } }
            : { date: '2027-04-01', ...(rng() > 0.5 ? { time: '10:15' } : {}) },
        } : {}),
        ...(!isNoteItem && rng() > 0.75 ? {
          subtasks: [{ id: mkNewId('sub'), title: `Sub ${sideTag} ${s}`, details: '', done: rng() > 0.7 }],
        } : {}),
        ...(rng() > 0.6 ? { last: true } : {}),
        now: stepNow,
      };
    } else if (pick === 1 && allTasks.length) {
      // task.edit
      const { category, list, task } = pickOf(allTasks);
      const newTitle = task.kind === 'note' && rng() > 0.6
        ? ''
        : (rng() > 0.25 ? `${(task.title || 'Item').split(' ')[0]} ${sideTag}${s}` : task.title);
      const newDetails = (task.kind === 'note' && !newTitle) || rng() > 0.3
        ? `${task.details ? `${task.details}\n` : ''}Edit ${sideTag} ${s} ${pickOf(words)}`
        : task.details;
      action = {
        type: 'task.edit',
        categoryId: category.id,
        listId: list.id,
        taskId: task.id,
        title: newTitle,
        details: newDetails,
        now: stepNow,
      };
    } else if (pick === 2 && allTasks.length) {
      // task.toggle (including repeating tasks spawning nextId)
      const candidates = allTasks.filter(({ task }) => task.kind !== 'note');
      const chosen = pickOf(candidates);
      if (chosen) {
        const { category, list, task } = chosen;
        action = {
          type: 'task.toggle',
          categoryId: category.id,
          listId: list.id,
          taskId: task.id,
          ...(!task.done && task.reminder?.repeat ? { nextId: mkNewId('rep') } : {}),
          now: stepNow,
        };
      }
    } else if (pick === 3 && allTasks.length) {
      // task.delete
      const { category, list, task } = pickOf(allTasks);
      action = {
        type: 'task.delete',
        categoryId: category.id,
        listId: list.id,
        taskId: task.id,
        now: stepNow,
      };
    } else if (pick === 4 && allTasks.length) {
      // task.move within same list (with/without withSubtasks & parentId)
      const { category, list, task } = pickOf(allTasks);
      const otherRoots = list.tasks.filter(t => t.id !== task.id && !t.parentId && t.kind !== 'note');
      const attachParent = !task.parentId && task.kind !== 'note' && rng() > 0.65 && otherRoots.length
        ? pickOf(otherRoots).id
        : undefined;
      action = {
        type: 'task.move',
        categoryId: category.id,
        listId: list.id,
        taskId: task.id,
        toListId: list.id,
        index: Math.floor(rng() * (list.tasks.length + 1)),
        ...(rng() > 0.4 ? { withSubtasks: true } : {}),
        ...(attachParent ? { parentId: attachParent } : {}),
        ...(task.kind !== 'note' && rng() > 0.8 ? { done: !task.done } : {}),
        now: stepNow,
      };
    } else if (pick === 5 && allTasks.length && allLists.length >= 2) {
      // task.move cross-list / cross-category
      const { category, list, task } = pickOf(allTasks);
      const others = allLists.filter(entry => entry.list.id !== list.id);
      const dest = pickOf(others);
      if (dest) {
        action = {
          type: 'task.move',
          categoryId: category.id,
          listId: list.id,
          taskId: task.id,
          toCategoryId: dest.category.id,
          toListId: dest.list.id,
          index: Math.floor(rng() * (dest.list.tasks.length + 1)),
          ...(rng() > 0.4 ? { withSubtasks: true } : {}),
          now: stepNow,
        };
      }
    } else if (pick === 6 && allTasks.length) {
      // task.subtask.add
      const roots = allTasks.filter(({ task }) => task.kind !== 'note' && !task.parentId);
      const chosen = pickOf(roots);
      if (chosen) {
        action = {
          type: 'task.subtask.add',
          categoryId: chosen.category.id,
          listId: chosen.list.id,
          taskId: chosen.task.id,
          id: mkNewId('sub'),
          title: `Subtask ${sideTag} ${s}`,
          details: rng() > 0.6 ? `Sub detail ${sideTag}` : '',
          now: stepNow,
        };
      }
    } else if (pick === 7 && allLists.length) {
      // list.rename
      const { category, list } = pickOf(allLists);
      action = {
        type: 'list.rename',
        categoryId: category.id,
        listId: list.id,
        name: `List ${sideTag} ${s}`,
        now: stepNow,
      };
    } else if (pick === 8 && allLists.length >= 2) {
      // list.delete
      const { category, list } = pickOf(allLists);
      action = {
        type: 'list.delete',
        categoryId: category.id,
        listId: list.id,
        now: stepNow,
      };
    } else if (pick === 9 && allLists.length && cats.length) {
      // list.move (same or cross-category)
      const { category, list } = pickOf(allLists);
      const destCat = pickOf(cats);
      action = {
        type: 'list.move',
        categoryId: category.id,
        listId: list.id,
        toCategoryId: destCat.id,
        index: Math.floor(rng() * (destCat.lists.length + 1)),
        now: stepNow,
      };
    } else if (pick === 10 && cats.length) {
      // category.rename
      const category = pickOf(cats);
      action = {
        type: 'category.rename',
        categoryId: category.id,
        name: `Cat ${sideTag} ${s}`,
        ...(rng() > 0.5 ? { icon: pickOf(icons) } : {}),
        now: stepNow,
      };
    } else if (pick === 11 && cats.length) {
      // category.archive / category.unarchive
      const archived = cats.filter(c => Number.isSafeInteger(c.archivedAt));
      const active = cats.filter(c => !Number.isSafeInteger(c.archivedAt));
      if (archived.length && (rng() > 0.5 || active.length <= 1)) {
        action = { type: 'category.unarchive', categoryId: pickOf(archived).id, now: stepNow };
      } else if (active.length >= 2) {
        action = { type: 'category.archive', categoryId: pickOf(active).id, now: stepNow };
      }
    } else if (pick === 12 && allLists.length) {
      // list.archive / list.unarchive
      const archived = allLists.filter(({ list }) => Number.isSafeInteger(list.archivedAt));
      const active = allLists.filter(({ category, list }) => !Number.isSafeInteger(category.archivedAt) && !Number.isSafeInteger(list.archivedAt));
      if (archived.length && rng() > 0.5) {
        const chosen = pickOf(archived);
        action = { type: 'list.unarchive', categoryId: chosen.category.id, listId: chosen.list.id, now: stepNow };
      } else if (active.length) {
        const chosen = pickOf(active);
        action = { type: 'list.archive', categoryId: chosen.category.id, listId: chosen.list.id, now: stepNow };
      }
    } else if (pick === 13 && allTasks.length) {
      // task.kind
      const { category, list, task } = pickOf(allTasks);
      action = {
        type: 'task.kind',
        categoryId: category.id,
        listId: list.id,
        taskId: task.id,
        kind: task.kind === 'note' ? 'task' : 'note',
        now: stepNow,
      };
    } else if (pick === 14 && allTasks.length) {
      // task.later on open reminded items, else task.reminder
      const remindedOpen = allTasks.filter(({ task }) => task.reminder && !task.done);
      if (remindedOpen.length && rng() > 0.35) {
        const { category, list, task } = pickOf(remindedOpen);
        action = {
          type: 'task.later',
          categoryId: category.id,
          listId: list.id,
          taskId: task.id,
          date: rng() > 0.5 ? '2027-07-20' : '2027-08-05',
          time: rng() > 0.5 ? '11:45' : '16:00',
          now: stepNow,
        };
      } else {
        const { category, list, task } = pickOf(allTasks);
        action = {
          type: 'task.reminder',
          categoryId: category.id,
          listId: list.id,
          taskId: task.id,
          reminder: rng() > 0.25
            ? {
              date: '2027-03-15',
              time: '10:30',
              ...(task.kind !== 'note' && rng() > 0.5 ? { repeat: { every: 1, unit: 'week' } } : {}),
            }
            : null,
          now: stepNow,
        };
      }
    } else if (pick === 15 && state.trash.length) {
      // undo (top of stack or specific deletedId)
      const entry = rng() > 0.5 ? pickOf(state.trash) : null;
      action = {
        type: 'undo',
        ...(entry ? { deletedId: entry.entity.id } : {}),
        now: stepNow,
      };
    } else if (pick === 16) {
      // category.delete or category.add / list.add
      if (cats.length >= 2 && rng() > 0.45) {
        const cat = pickOf(cats);
        action = { type: 'category.delete', categoryId: cat.id, now: stepNow };
      } else if (rng() > 0.5 || !cats.length) {
        action = {
          type: 'category.add',
          id: mkNewId('cat'),
          name: `NewCat ${sideTag}${s}`,
          ...(rng() > 0.5 ? { icon: pickOf(icons) } : {}),
          now: stepNow,
        };
      } else {
        const cat = pickOf(cats);
        action = {
          type: 'list.add',
          categoryId: cat.id,
          id: mkNewId('lst'),
          name: `NewList ${sideTag}${s}`,
          now: stepNow,
        };
      }
    } else if (pick === 17) {
      if (allLists.length && rng() > 0.5) {
        const { category, list } = pickOf(allLists);
        const orders = ['manual', 'name', 'reminder'];
        action = {
          type: 'list.sort',
          categoryId: category.id,
          listId: list.id,
          sortOrder: pickOf(orders),
          now: stepNow,
        };
      } else {
        action = { type: 'haptics', enabled: rng() > 0.5, now: stepNow };
      }
    }

    if (!action) continue;
    try {
      state = transition(state, action);
    } catch {
      // Ignore domain-rejected random transitions (e.g. archiving last active category or missing parent on undo)
    }
  }
  return state;
}

function makeBaseSharedList(rng, seed) {
  const mkId = p => `${p}-${seed}-${Math.floor(rng() * 1e7).toString(36)}`;
  const t1 = mkId('st');
  const t2 = mkId('st');
  const t3 = mkId('st');
  const t4 = mkId('st');
  const baseImg = rng() > 0.4 ? [makeFakeImage(rng, seed * 100 + 1)] : undefined;
  return {
    version: 2,
    name: 'Shared Groceries',
    at: { name: 1000 },
    tasks: [
      { id: t1, title: 'Milk', details: '2L', done: false, ...(baseImg ? { images: baseImg } : {}), at: { _: 1000 } },
      { id: t2, title: 'Organic', details: '', done: false, parentId: t1, at: { _: 1000 } },
      { id: t3, title: 'Bread', details: 'Sourdough', done: false, at: { _: 1000 } },
      { id: t4, kind: 'note', title: '', details: 'Shop opens at 9', done: false, created: 1000, edited: 1000, at: { _: 1000 } },
    ],
    trash: [],
  };
}

function mutateSharedList(base, rng, sideTag, now, seed = 1) {
  const list = {
    id: 'list',
    name: base.name,
    tasks: structuredClone(base.tasks).map(({ at: _, ...t }) => t),
  };
  const trash = structuredClone(base.trash);
  const steps = 1 + Math.floor(rng() * 5);
  let imgSeq = seed * 1000 + (sideTag === 'D' ? 100 : 500);
  for (let s = 0; s < steps; s++) {
    const pick = Math.floor(rng() * 9);
    if (pick === 0) {
      const note = rng() > 0.7;
      list.tasks.splice(Math.floor(rng() * (list.tasks.length + 1)), 0, {
        id: `sn-${sideTag}-${s}-${Math.floor(rng() * 1e6)}`,
        ...(note ? { kind: 'note' } : {}),
        title: note && rng() > 0.5 ? '' : `Item ${sideTag} ${s}`,
        details: note || rng() > 0.5 ? `Note ${sideTag}` : '',
        done: false,
        ...(note ? { created: now, edited: now } : {}),
        ...(rng() > 0.75 ? { images: [makeFakeImage(rng, ++imgSeq)] } : {}),
      });
    } else if (pick === 1 && list.tasks.length) {
      const t = list.tasks[Math.floor(rng() * list.tasks.length)];
      if (rng() > 0.4) t.title = `${t.title || 'Untitled'} ${sideTag}`;
      if (rng() > 0.4) t.details = `${t.details} ${sideTag}`.trim();
    } else if (pick === 2 && list.tasks.length) {
      const t = list.tasks[Math.floor(rng() * list.tasks.length)];
      if (t.kind !== 'note') {
        t.done = !t.done;
        if (t.done) t.completedOrder = Math.floor(rng() * 100) + 1;
        else delete t.completedOrder;
      }
    } else if (pick === 3 && list.tasks.length) {
      const idx = Math.floor(rng() * list.tasks.length);
      const [removed] = list.tasks.splice(idx, 1);
      const children = list.tasks.filter(t => t.parentId === removed.id);
      list.tasks = list.tasks.filter(t => t.parentId !== removed.id);
      trash.push({
        kind: 'task', entity: removed, index: idx, deleted: now,
        ...(children.length ? { children } : {}),
      });
    } else if (pick === 4 && list.tasks.length >= 2) {
      const i = Math.floor(rng() * list.tasks.length);
      const j = Math.floor(rng() * list.tasks.length);
      const [el] = list.tasks.splice(i, 1);
      list.tasks.splice(j, 0, el);
    } else if (pick === 5) {
      list.name = `Shared ${sideTag} ${s}`;
    } else if (pick === 6 && trash.length) {
      trash.pop();
    } else if (pick === 7 && list.tasks.length) {
      // Turns an item into the other kind, the way setItemKind does.
      const t = list.tasks[Math.floor(rng() * list.tasks.length)];
      if (t.kind === 'note') {
        delete t.kind; delete t.created; delete t.edited;
        if (!t.title.trim()) t.title = t.details.trim().split('\n')[0].trim() || 'Image';
      } else {
        for (const child of list.tasks) if (child.parentId === t.id) delete child.parentId;
        Object.assign(t, { kind: 'note', done: false, created: now, edited: now });
        delete t.completedOrder; delete t.parentId;
      }
    } else if (pick === 8 && list.tasks.length) {
      // Mutate images: add 1..7 images, drop an existing image, or clear images (if text exists)
      const t = list.tasks[Math.floor(rng() * list.tasks.length)];
      const cur = t.images ? [...t.images] : [];
      const mode = rng();
      if (mode < 0.72) {
        const addCount = rng() > 0.45 ? 7 : (1 + Math.floor(rng() * 3));
        for (let k = 0; k < addCount && cur.length < 10; k++) {
          cur.push(makeFakeImage(rng, ++imgSeq));
        }
        if (cur.length) t.images = cur;
      } else if (mode < 0.85 && cur.length > 1) {
        cur.splice(Math.floor(rng() * cur.length), 1);
        t.images = cur;
      } else if (t.title.trim() || t.details.trim()) {
        delete t.images;
      }
    }
  }
  const next = { version: 1, name: list.name, tasks: list.tasks, trash };
  return stampSharedList(base, next, now);
}

function chooseForStrategy(issue, idx, round, strategy) {
  if (strategy === 'device') return 'device';
  if (strategy === 'cloud') return 'cloud';
  if (issue.id.startsWith('field:') && issue.id.endsWith(':details')) {
    return { text: `Merged details r${round}: ${(issue.device || '').slice(0, 120)} | ${(issue.cloud || '').slice(0, 120)}` };
  }
  return (idx + round) % 2 === 0 ? 'device' : 'cloud';
}

function runMultiRoundWorkspaceMerge(base, device, cloud, strategy, nowMs) {
  const choices = new Map();
  const rounds = [];
  for (let round = 0; round < 10; round++) {
    const out = mergeWorkspace(base, device, cloud, choices, nowMs);
    rounds.push(out);
    if (!out.issues) break;
    out.issues.forEach((issue, idx) => {
      choices.set(issue.id, chooseForStrategy(issue, idx, round, strategy));
    });
  }
  return rounds;
}

async function openSealedReminder(key, owner, { id, due, payload }) {
  const match = /^v1\.([\w-]{16})\.([\w-]+)$/.exec(payload);
  if (!match) throw new Error('Unrecognized reminder envelope.');
  const additionalData = new TextEncoder().encode(`noticas.reminder.v1:${owner}:${id}:${due}`);
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromBase64url(match[1]), additionalData },
    key,
    fromBase64url(match[2]),
  );
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plaintext));
}

async function handle(req) {
  switch (req.op) {
    case 'derive_account_keys': {
      const res = await deriveAccountKeys(req.email, req.password);
      // Wrap a known 32-byte key to verify wrappingKey equality
      const testKey = await importAesKey(req.testKeyB64);
      const wrapped = await sealWorkspaceKey(testKey, res.wrappingKey, 'test-ctx');
      return { credential: res.credential, wrapped };
    }
    case 'account_name':
      return { result: accountName(req.value) };
    case 'recovery_code': {
      if (req.code) {
        try {
          const wk = await importRecoveryCode(req.code);
          const testKey = await importAesKey(req.testKeyB64);
          const wrapped = await sealWorkspaceKey(testKey, wk, req.context);
          return { ok: true, wrapped };
        } catch (err) {
          return { ok: false, ...errInfo(err) };
        }
      }
      return { code: newRecoveryCode() };
    }
    case 'open_workspace_key': {
      try {
        const wk = await importAesKey(req.wrappingKeyB64, ['wrapKey', 'unwrapKey']);
        const opened = await openWorkspaceKey(req.envelope, wk, req.context);
        return { ok: true, keyB64: await exportAesKey(opened) };
      } catch (err) {
        return { ok: false, ...errInfo(err) };
      }
    }
    case 'new_key_pairs': {
      const wsKey = await importAesKey(req.wsKeyB64);
      const exch = await newAccountKeyPair(wsKey);
      const sign = await newSigningKeyPair(wsKey);
      return { exch, sign };
    }
    case 'open_key_pairs': {
      try {
        const wsKey = await importAesKey(req.wsKeyB64);
        await openAccountPrivateKey(wsKey, req.exch.publicKey, req.exch.privateKey);
        await openSigningPrivateKey(wsKey, req.sign.publicKey, req.sign.privateKey);
        return { ok: true };
      } catch (err) {
        return { ok: false, ...errInfo(err) };
      }
    }
    case 'make_grant': {
      const wsKey = await importAesKey(req.wsKeyB64);
      const listKey = await importAesKey(req.listKeyB64);
      const signingKey = await openSigningPrivateKey(wsKey, req.ownerSigningPub, req.ownerSigningPriv);
      const fn = req.kind === 'category' ? makeCategoryGrant : makeListGrant;
      const arg = req.kind === 'category'
        ? { categoryKey: listKey, categoryId: req.listId, epoch: req.epoch, ownerId: req.ownerId, signingKey, recipientId: req.recipientId, recipientPublicKey: req.recipientPublicKey, role: req.role }
        : { listKey, listId: req.listId, epoch: req.epoch, ownerId: req.ownerId, signingKey, recipientId: req.recipientId, recipientPublicKey: req.recipientPublicKey, role: req.role };
      return await fn(arg);
    }
    case 'open_grant': {
      try {
        const wsKey = await importAesKey(req.wsKeyB64);
        const privateKey = await openAccountPrivateKey(wsKey, req.recipientPublicKey, req.recipientPriv);
        const fn = req.kind === 'category' ? openCategoryGrant : openListGrant;
        const arg = req.kind === 'category'
          ? { categoryId: req.listId, ownerId: req.ownerId, ownerSigningKey: req.ownerSigningKey, recipientId: req.recipientId, recipientPublicKey: req.recipientPublicKey, epoch: req.epoch, role: req.role, wrappedKey: req.wrappedKey, signature: req.signature, epochFloor: req.epochFloor, privateKey }
          : { listId: req.listId, ownerId: req.ownerId, ownerSigningKey: req.ownerSigningKey, recipientId: req.recipientId, recipientPublicKey: req.recipientPublicKey, epoch: req.epoch, role: req.role, wrappedKey: req.wrappedKey, signature: req.signature, epochFloor: req.epochFloor, privateKey };
        const res = await fn(arg);
        const keyB64 = req.role === 'owner' || req.kind === 'category' ? await exportAesKey(res.key) : null;
        return { ok: true, epoch: res.epoch, role: res.role, keyB64 };
      } catch (err) {
        return { ok: false, ...errInfo(err) };
      }
    }
    case 'verify_grant': {
      try {
        await verifyListGrant(req);
        return { ok: true };
      } catch (err) {
        return { ok: false, ...errInfo(err) };
      }
    }
    case 'make_handover': {
      const wsKey = await importAesKey(req.wsKeyB64);
      const signingKey = await openSigningPrivateKey(wsKey, req.fromSigningPub, req.fromSigningPriv);
      return await makeListHandover({
        signingKey, listId: req.listId, epoch: req.epoch, fromOwner: req.fromOwner,
        toOwner: req.toOwner, toSigningKey: req.toSigningKey, members: req.members,
      });
    }
    case 'accept_handover': {
      try {
        const wsKey = await importAesKey(req.wsKeyB64);
        const privateKey = await openAccountPrivateKey(wsKey, req.toPublicKey, req.toPrivateKey);
        const signingKey = await openSigningPrivateKey(wsKey, req.toSigningPublicKey, req.toSigningPrivateKey);
        const res = await acceptListHandover({
          payload: req.payload, signature: req.signature, wrappedChallenge: req.wrappedChallenge,
          listId: req.listId, fromOwner: req.fromOwner, fromSigningKey: req.fromSigningKey,
          toOwner: req.toOwner, toPublicKey: req.toPublicKey, toSigningPublicKey: req.toSigningPublicKey,
          privateKey, signingKey, now: req.now,
        });
        return { ok: true, toSignature: res.toSignature, challenge: res.challenge, to: res.handover.to };
      } catch (err) {
        return { ok: false, ...errInfo(err) };
      }
    }
    case 'open_handover': {
      try {
        const res = await openListHandover(req);
        return { ok: true, ...res };
      } catch (err) {
        return { ok: false, ...errInfo(err) };
      }
    }
    case 'encrypt_workspace': {
      const wsKey = await importAesKey(req.wsKeyB64);
      const ct = await encryptWorkspace(wsKey, req.owner, req.revision, req.workspace, req.generation);
      return { ciphertext: ct };
    }
    case 'decrypt_workspace': {
      try {
        const wsKey = await importAesKey(req.wsKeyB64);
        const res = await decryptWorkspaceSnapshot(wsKey, req.owner, { revision: req.revision, ciphertext: req.ciphertext });
        return { ok: true, ...res };
      } catch (err) {
        return { ok: false, ...errInfo(err) };
      }
    }
    case 'encrypt_shared_list': {
      const key = await importAesKey(req.keyB64);
      const ct = await encryptSharedList(key, req.version, req.list);
      return { ciphertext: ct };
    }
    case 'decrypt_shared_list': {
      try {
        const key = await importAesKey(req.keyB64);
        const res = await decryptSharedList(key, req.row, req.epochFloor);
        return { ok: true, ...res };
      } catch (err) {
        return { ok: false, ...errInfo(err) };
      }
    }
    case 'encrypt_shared_category': {
      const key = await importAesKey(req.keyB64);
      return { ciphertext: await encryptSharedCategory(key, req.version, req.content) };
    }
    case 'decrypt_shared_category': {
      try {
        const key = await importAesKey(req.keyB64);
        const res = await decryptSharedCategory(key, req.row, req.epochFloor);
        return { ok: true, ...res };
      } catch (err) {
        return { ok: false, ...errInfo(err) };
      }
    }
    case 'model_checks': {
      const ws = initialState(req.owner);
      const stripped = req.emojiSamples.map(stripEmojis);
      const queries = req.queries.map(normalizeSearchQuery);
      const hits = searchTasks(ws, req.searchQuery).map(h => ({
        taskId: h.task.id, titleMatches: h.titleMatches, excerpt: h.excerpt, excerptMatches: h.excerptMatches,
      }));
      const nextRems = req.reminders.map(({ reminder, nowMs }) => nextReminder(reminder, new Date(nowMs)));
      const backupWs = structuredClone(ws);
      backupWs.categories[0].lists[0].tasks[0].images = [starterImage(req.owner)];
      const archive = await createBackupFile(backupWs, async () => null);
      const restored = await readBackupFile(archive.bytes);
      return {
        ws, stripped, queries, hits, nextRems,
        archiveB64: base64url(archive.bytes),
        restoredWs: restored.workspace,
      };
    }
    case 'fuzz_workspace_gen': {
      const wsKey = await importAesKey(req.wsKeyB64);
      const cases = [];
      const owner = '11111111-1111-4111-8111-111111111111';
      const now = 1_800_000_000_000;
      for (let i = 0; i < req.count; i++) {
        const seed = req.seedStart + i;
        const rng = mulberry32(seed);
        const rawBase = makeBaseWorkspace(rng, seed);
        const base = seed % 3 === 0 ? mutateWorkspace(rawBase, rng, 'B', now, 2) : rawBase;
        const device = mutateWorkspace(base, rng, 'D', now + 1000, 5);
        const cloud = mutateWorkspace(base, rng, 'C', now + 2000, 5);
        const expected = mergeWorkspace(base, device, cloud, new Map(), now + 3000);
        const resolutions = expected.issues && i < (req.resolveIssuesLimit ?? 60)
          ? {
            device: runMultiRoundWorkspaceMerge(base, device, cloud, 'device', now + 3000),
            cloud: runMultiRoundWorkspaceMerge(base, device, cloud, 'cloud', now + 3000),
            mixed: runMultiRoundWorkspaceMerge(base, device, cloud, 'mixed', now + 3000),
          }
          : null;
        const encryptThis = i < req.encryptCount;
        if (encryptThis) {
          const revB = `00000000-0000-4000-8000-${String(seed).padStart(12, '0')}`;
          const revD = `00000000-0000-4000-9000-${String(seed).padStart(12, '0')}`;
          const revC = `00000000-0000-4000-a000-${String(seed).padStart(12, '0')}`;
          cases.push({
            seed, encrypted: true, owner, revB, revD, revC,
            ctBase: await encryptWorkspace(wsKey, owner, revB, base, 1),
            ctDev: await encryptWorkspace(wsKey, owner, revD, device, 2),
            ctCloud: await encryptWorkspace(wsKey, owner, revC, cloud, 2),
            expected, resolutions,
          });
        } else {
          cases.push({ seed, encrypted: false, base, device, cloud, expected, resolutions });
        }
      }
      return { cases };
    }
    case 'resolve_workspace_issues_batch': {
      return {
        results: req.cases.map(({ base, device, cloud, nowMs }) => ({
          device: runMultiRoundWorkspaceMerge(base, device, cloud, 'device', nowMs),
          cloud: runMultiRoundWorkspaceMerge(base, device, cloud, 'cloud', nowMs),
          mixed: runMultiRoundWorkspaceMerge(base, device, cloud, 'mixed', nowMs),
        })),
      };
    }
    case 'fuzz_shared_list_gen': {
      const listKey = await importAesKey(req.keyB64);
      const listId = '22222222-2222-4222-8222-222222222222';
      const cases = [];
      const now = 1_800_000_000_000;
      for (let i = 0; i < req.count; i++) {
        const seed = req.seedStart + i;
        const rng = mulberry32(seed);
        const base = readSharedList(makeBaseSharedList(rng, seed), now + 5000);
        // Exercise equal timestamps every 4th seed so UTF-16 JSON tie-breaks on fields and images fire.
        const devNow = now + 1000 + (seed % 4 === 0 ? 0 : seed % 5);
        const cldNow = now + 1000 + (seed % 4 === 0 ? 0 : (seed + 2) % 5);
        const device = readSharedList(mutateSharedList(base, rng, 'D', devNow, seed), now + 5000);
        const cloud = readSharedList(mutateSharedList(base, rng, 'C', cldNow, seed), now + 5000);
        const twoWay = seed % 5 === 0;
        const expected = mergeSharedList(twoWay ? null : base, device, cloud, now + 5000);
        const encryptThis = i < req.encryptCount;
        if (encryptThis) {
          const revB = `10000000-0000-4000-8000-${String(seed).padStart(12, '0')}`;
          const revD = `10000000-0000-4000-9000-${String(seed).padStart(12, '0')}`;
          const revC = `10000000-0000-4000-a000-${String(seed).padStart(12, '0')}`;
          cases.push({
            seed, encrypted: true, twoWay, listId, revB, revD, revC,
            ctBase: await encryptSharedList(listKey, { listId, revision: revB, generation: 1, epoch: 1 }, base),
            ctDev: await encryptSharedList(listKey, { listId, revision: revD, generation: 2, epoch: 1 }, device),
            ctCloud: await encryptSharedList(listKey, { listId, revision: revC, generation: 2, epoch: 1 }, cloud),
            expected,
          });
        } else {
          cases.push({ seed, encrypted: false, twoWay, base, device, cloud, expected });
        }
      }
      return { cases };
    }
    case 'merge_shared_list_batch': {
      return {
        results: req.cases.map(({ base, device, cloud, nowMs }) =>
          mergeSharedList(base ?? null, device, cloud, nowMs)),
      };
    }
    case 'read_shared_category_batch': {
      return {
        results: req.inputs.map(input => {
          try {
            return { ok: true, content: readSharedCategory(input) };
          } catch (err) {
            return { ok: false, ...errInfo(err) };
          }
        }),
      };
    }
    case 'reminder_schedule_parity': {
      const wsKey = await importAesKey(req.wsKeyB64);
      const pending = pendingReminders(req.workspace);
      const jsSchedule = await reminderSchedule(wsKey, req.owner, pending, req.nowMs);
      const sortEntries = entries => [...entries].sort((a, b) => (a.due - b.due) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      const jsSorted = sortEntries(jsSchedule);
      const jsOpened = await Promise.all(jsSorted.map(async entry => ({
        id: entry.id,
        due: entry.due,
        contents: await openSealedReminder(wsKey, req.owner, entry),
      })));
      const rustOpened = await Promise.all(req.rustSealed.map(async entry => ({
        id: entry.id,
        due: entry.due,
        contents: await openSealedReminder(wsKey, req.owner, entry),
      })));
      return { jsOpened, rustOpened };
    }
    case 'search_tasks_batch': {
      return {
        results: req.queries.map(q => searchTasks(req.workspace, q).map(h => ({
          categoryId: h.category.id,
          listId: h.list.id,
          taskId: h.task.id,
          title: h.task.title.normalize(),
          excerpt: h.excerpt,
          titleMatches: h.titleMatches,
          excerptMatches: h.excerptMatches,
        }))),
      };
    }
    case 'normalize_workspace': {
      try {
        return { ok: true, workspace: normalizeWorkspace(structuredClone(req.workspace)) };
      } catch (err) {
        return { ok: false, ...errInfo(err) };
      }
    }
    case 'read_shared_list': {
      try {
        return { ok: true, content: readSharedList(req.value, req.nowMs) };
      } catch (err) {
        return { ok: false, ...errInfo(err) };
      }
    }
    case 'encrypt_image': {
      const bytes = await encryptImage(req.imageRef, fromBase64url(req.plainB64));
      return { bytesB64: base64url(new Uint8Array(bytes)) };
    }
    case 'decrypt_image': {
      try {
        const bytes = await decryptImage(req.imageRef, fromBase64url(req.cipherB64));
        return { ok: true, bytesB64: base64url(new Uint8Array(bytes)) };
      } catch (err) {
        return { ok: false, ...errInfo(err) };
      }
    }
    case 'transition_sequence': {
      let ws = initialState(req.owner);
      for (const { action, nowMs } of req.steps) {
        ws = transition(ws, { ...action, now: nowMs });
      }
      return { workspace: ws, valid: validateState(ws) };
    }
    case 'parse_google_tasks': {
      const lists = parseGoogleTasks(req.json);
      return {
        lists: lists.map(l => ({
          name: l.name,
          groups: l.groups.map(g => g.map(t => ({
            title: t.title,
            details: t.details,
            done: Boolean(t.done),
            isSubtask: Boolean(t.parentId),
            reminder: t.reminder ?? null,
          }))),
        })),
      };
    }
    case 'parse_google_keep': {
      const parsed = parseGoogleKeep(req.notes);
      return {
        lists: parsed.lists.map(l => ({
          name: l.name,
          groups: l.groups.map(g => g.map(item => ({
            isNote: item.kind === 'note',
            title: item.title,
            details: item.details,
            done: Boolean(item.done),
            isSubtask: Boolean(item.parentId),
            created: item.created ?? null,
            edited: item.edited ?? null,
          }))),
        })),
        imageCount: parsed.imageCount,
        skippedAttachments: parsed.skippedAttachments,
      };
    }
    case 'backup_roundtrip_with_image': {
      const imageBytes = fromBase64url(req.imageB64);
      const res = await createBackupFile(
        req.workspace,
        async img => (img.id === req.imageId ? imageBytes : null),
        undefined,
        req.shared ?? [],
      );
      return {
        zip: res.zip,
        images: res.images,
        missing: res.missing,
        archiveB64: base64url(res.bytes),
      };
    }
    case 'read_backup_file': {
      const parsed = await readBackupFile(fromBase64url(req.archiveB64));
      const images = {};
      for (const [id, read] of parsed.pictures.entries()) {
        images[id] = base64url(await read());
      }
      return {
        workspace: parsed.workspace,
        shared: parsed.shared,
        images,
      };
    }
    case 'merge_workspace_choices': {
      const choices = new Map(Object.entries(req.choices));
      return mergeWorkspace(req.base, req.device, req.cloud, choices, req.nowMs);
    }
    case 'merge_shared_list_two_way': {
      return mergeSharedList(null, req.device, req.cloud, req.nowMs);
    }
    case 'markdown_export': {
      return { files: markdownFiles(req.workspace) };
    }
    default:
      throw new Error(`Unknown op: ${req.op}`);
  }
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of rl) {
  if (!line.trim()) continue;
  try {
    const req = JSON.parse(line);
    const res = await handle(req);
    process.stdout.write(`${JSON.stringify({ ok: true, res })}\n`);
  } catch (err) {
    process.stdout.write(`${JSON.stringify({ ok: false, ...errInfo(err) })}\n`);
  }
}
