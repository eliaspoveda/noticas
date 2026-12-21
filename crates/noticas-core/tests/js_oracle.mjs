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
import { nextReminder } from '../../../packages/core/src/reminders.js';
import { mergeWorkspace } from '../../../packages/core/src/workspace-merge.js';
import { mergeSharedList, readSharedList, stampSharedList } from '../../../packages/core/src/shared-list.js';
import { createBackupFile, readBackupFile } from '../../../packages/core/src/backup-archive.js';
import { decryptImage, encryptImage } from '../../../packages/core/src/images.js';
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

function makeBaseWorkspace(rng, seed) {
  const mkId = prefix => `${prefix}-${seed}-${Math.floor(rng() * 1e9).toString(36)}`;
  const c1 = mkId('cat');
  const c2 = mkId('cat');
  const l1 = mkId('list');
  const l2 = mkId('list');
  const l3 = mkId('list');
  const t1 = mkId('task');
  const t2 = mkId('task');
  const t3 = mkId('task');
  const t4 = mkId('task');
  const t5 = mkId('task');
  const t6 = mkId('task');
  return {
    version: 1,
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
              { id: t3, title: 'Beta', details: 'Details B', done: false },
              { id: t4, title: 'Gamma', details: '', done: true, completedOrder: 1 },
              { id: t6, kind: 'note', title: '', details: 'Mixed note', done: false, created: 1000, edited: 1000 },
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
          { id: l3, name: 'Projects', tasks: [] },
        ],
      },
    ],
    trash: [],
  };
}

function mutateWorkspace(base, rng, sideTag, now) {
  let state = structuredClone(base);
  const steps = 1 + Math.floor(rng() * 4);
  for (let s = 0; s < steps; s++) {
    const pick = Math.floor(rng() * 13);
    const cats = state.categories;
    if (!cats.length) break;
    const cat = cats[Math.floor(rng() * cats.length)];
    const lists = cat.lists;
    const list = lists.length ? lists[Math.floor(rng() * lists.length)] : null;
    const tasks = list ? list.tasks : [];
    const task = tasks.length ? tasks[Math.floor(rng() * tasks.length)] : null;
    try {
      if (pick === 0 && list) {
        const id = `new-${sideTag}-${s}-${Math.floor(rng() * 1e6)}`;
        state = transition(state, {
          type: 'task.add', listId: list.id, id,
          title: `Task ${sideTag} ${s}`, details: rng() > 0.5 ? `Info ${sideTag}` : '',
          ...(rng() > 0.7 ? { kind: 'note' } : {}),
          ...(rng() > 0.8 ? { reminder: { date: '2027-04-01' } } : {}),
          now,
        });
      } else if (pick === 1 && task) {
        state = transition(state, {
          type: 'task.edit', id: task.id,
          title: rng() > 0.3 ? `${task.title} ${sideTag}` : task.title,
          details: rng() > 0.5 ? `${task.details} +${sideTag}` : task.details,
          now,
        });
      } else if (pick === 2 && task && task.kind !== 'note') {
        state = transition(state, { type: 'task.toggle', id: task.id, now });
      } else if (pick === 3 && task) {
        state = transition(state, { type: 'task.delete', id: task.id, now });
      } else if (pick === 4 && list && tasks.length >= 2) {
        const a = tasks[Math.floor(rng() * tasks.length)];
        const b = tasks[Math.floor(rng() * tasks.length)];
        if (a.id !== b.id && !a.parentId && !b.parentId) {
          state = transition(state, { type: 'task.move', id: a.id, listId: list.id, before: b.id, now });
        }
      } else if (pick === 5 && task && cats.length >= 1) {
        const allLists = cats.flatMap(c => c.lists);
        const dest = allLists[Math.floor(rng() * allLists.length)];
        if (dest && dest.id !== list.id && !task.parentId) {
          state = transition(state, { type: 'task.move', id: task.id, listId: dest.id, now });
        }
      } else if (pick === 6 && list) {
        state = transition(state, { type: 'list.rename', id: list.id, name: `List ${sideTag} ${s}`, now });
      } else if (pick === 7 && cat) {
        state = transition(state, { type: 'category.rename', id: cat.id, name: `Cat ${sideTag} ${s}`, now });
      } else if (pick === 8 && list && lists.length >= 2) {
        state = transition(state, { type: 'list.delete', id: list.id, now });
      } else if (pick === 9 && task) {
        state = transition(state, {
          type: 'task.reminder', id: task.id,
          reminder: rng() > 0.3 ? { date: '2027-03-15', time: '10:30' } : null,
          now,
        });
      } else if (pick === 10) {
        state = transition(state, { type: 'haptics', enabled: rng() > 0.5, now });
      } else if (pick === 11 && task) {
        state = transition(state, { type: 'task.kind', id: task.id, kind: task.kind === 'note' ? 'task' : 'note', now });
      } else if (pick === 12 && task) {
        const allLists = cats.flatMap(c => c.lists);
        const dest = allLists[Math.floor(rng() * allLists.length)];
        const destCat = cats.find(c => c.lists.includes(dest));
        state = transition(state, {
          type: 'task.move', id: task.id, toCategoryId: destCat.id, toListId: dest.id, index: Math.floor(rng() * (dest.tasks.length + 1)), now,
        });
      }
    } catch {
      // Ignore invalid random transitions (e.g. moving subtask)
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
  return {
    version: 2,
    name: 'Shared Groceries',
    at: { name: 1000 },
    tasks: [
      { id: t1, title: 'Milk', details: '2L', done: false, at: { _: 1000 } },
      { id: t2, title: 'Organic', details: '', done: false, parentId: t1, at: { _: 1000 } },
      { id: t3, title: 'Bread', details: 'Sourdough', done: false, at: { _: 1000 } },
      { id: t4, kind: 'note', title: '', details: 'Shop opens at 9', done: false, created: 1000, edited: 1000, at: { _: 1000 } },
    ],
    trash: [],
  };
}

function mutateSharedList(base, rng, sideTag, now) {
  const list = {
    id: 'list',
    name: base.name,
    tasks: structuredClone(base.tasks).map(({ at: _, ...t }) => t),
  };
  const trash = structuredClone(base.trash);
  const steps = 1 + Math.floor(rng() * 4);
  for (let s = 0; s < steps; s++) {
    const pick = Math.floor(rng() * 8);
    if (pick === 0) {
      const note = rng() > 0.7;
      list.tasks.splice(Math.floor(rng() * (list.tasks.length + 1)), 0, {
        id: `sn-${sideTag}-${s}-${Math.floor(rng() * 1e6)}`,
        ...(note ? { kind: 'note' } : {}),
        title: note && rng() > 0.5 ? '' : `Item ${sideTag} ${s}`,
        details: note || rng() > 0.5 ? `Note ${sideTag}` : '',
        done: false,
        ...(note ? { created: now, edited: now } : {}),
      });
    } else if (pick === 1 && list.tasks.length) {
      const t = list.tasks[Math.floor(rng() * list.tasks.length)];
      if (rng() > 0.4) t.title = `${t.title} ${sideTag}`;
      if (rng() > 0.4) t.details = `${t.details} ${sideTag}`;
    } else if (pick === 2 && list.tasks.length) {
      const t = list.tasks[Math.floor(rng() * list.tasks.length)];
      t.done = !t.done;
      if (t.done) t.completedOrder = Math.floor(rng() * 100) + 1;
      else delete t.completedOrder;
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
    }
  }
  const next = { version: 1, name: list.name, tasks: list.tasks, trash };
  return stampSharedList(base, next, now);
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
        taskId: h.task.id, rank: h.rank, titleMatches: h.titleMatches, excerpt: h.excerpt, excerptMatches: h.excerptMatches,
      }));
      const nextRems = req.reminders.map(({ reminder, nowMs }) => nextReminder(reminder, new Date(nowMs)));
      const archive = await createBackupFile(ws, async () => null);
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
        const base = makeBaseWorkspace(rng, seed);
        const device = mutateWorkspace(base, rng, 'D', now + 1000);
        const cloud = mutateWorkspace(base, rng, 'C', now + 2000);
        const expected = mergeWorkspace(base, device, cloud, new Map(), now + 3000);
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
            expected,
          });
        } else {
          cases.push({ seed, encrypted: false, base, device, cloud, expected });
        }
      }
      return { cases };
    }
    case 'fuzz_shared_list_gen': {
      const listKey = await importAesKey(req.keyB64);
      const listId = '22222222-2222-4222-8222-222222222222';
      const cases = [];
      const now = 1_800_000_000_000;
      for (let i = 0; i < req.count; i++) {
        const seed = req.seedStart + i;
        const rng = mulberry32(seed);
        // Each side is read as a device reads what it decrypts, so items that don't fit their kind take its form.
        const base = readSharedList(makeBaseSharedList(rng, seed), now + 5000);
        const device = readSharedList(mutateSharedList(base, rng, 'D', now + 1000 + (seed % 5)), now + 5000);
        const cloud = readSharedList(mutateSharedList(base, rng, 'C', now + 1000 + ((seed + 2) % 5)), now + 5000);
        const expected = mergeSharedList(base, device, cloud, now + 5000);
        const encryptThis = i < req.encryptCount;
        if (encryptThis) {
          const revB = `10000000-0000-4000-8000-${String(seed).padStart(12, '0')}`;
          const revD = `10000000-0000-4000-9000-${String(seed).padStart(12, '0')}`;
          const revC = `10000000-0000-4000-a000-${String(seed).padStart(12, '0')}`;
          cases.push({
            seed, encrypted: true, listId, revB, revD, revC,
            ctBase: await encryptSharedList(listKey, { listId, revision: revB, generation: 1, epoch: 1 }, base),
            ctDev: await encryptSharedList(listKey, { listId, revision: revD, generation: 2, epoch: 1 }, device),
            ctCloud: await encryptSharedList(listKey, { listId, revision: revC, generation: 2, epoch: 1 }, cloud),
            expected,
          });
        } else {
          cases.push({ seed, encrypted: false, base, device, cloud, expected });
        }
      }
      return { cases };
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
