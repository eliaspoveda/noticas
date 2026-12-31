import { uid } from '../model.js';
import { readSharedList } from '../shared-list.js';
import { decryptSharedList } from '../shared-list-crypto.js';
import { categoryOf, changeCategory, codeOf, fitted, isLive, pointersIn, RECORD, roomFor, withoutUnsharing } from './helpers.js';

/**
 * @import { Caught } from '../loose-types.js'
 * @import { Category, DeletedItem, Item, List, SharedListContent, Workspace } from '../model.js'
 * @import { Pointer, Row } from '../shared-lists/state.js'
 * @import { Gathered, PlannedList, Room, SharedCategory } from './state.js'
 */

/**
 * Leaving a shared category, deleting for everyone, taking back, and server cleanup of unshared categories.
 * @param {import('./state.js').SharedCategoriesContext} ctx
 * @returns {import('./state.js').SharedCategoryTeardownMethods}
 */
export function createCategoryTeardown(ctx) {
  const { env, coordinator, state } = ctx;
  const { sync, client, owner, store, now, images } = env;
  const { edit, tell, say, listEntry, openList, listOfOwn, error: makeError } = coordinator;
  const { entries, busy, committing, unsharing, unshareTried } = state;

  /**
   * Delete for me: takes this account out of a category shared with it. What this device changed goes to the
   * category first, since nothing of it is kept once the person has left: a change to one of its lists, a rename
   * or a new order, and a list of the person's own on its way in. While that can't be sent for want of a
   * connection, they stay in the category. When it can't be sent otherwise, as when the server refuses it, they
   * are told, and can then leave without it (`dropUnsent`).
   * @param {string} categoryId
   */
  async function leave(categoryId, { dropUnsent = false } = {}) {
    const pin = ctx.pinsOf(categoryId);
    if (!pin) return;
    if (pin.owner === owner) throw makeError('not-owner');
    const lists = () => categoryOf(sync.workspace, categoryId)?.lists ?? [];
    const unsent = () => committing.has(categoryId)
      || state.adding.size > 0
      || lists().some(list => !list.sharedId || listEntry(list.sharedId)?.container.hasPendingChanges);
    for (let round = 0; round < 3 && unsent(); round++) {
      if (state.adding.size) await Promise.allSettled([...state.adding.values()]);
      await committing.get(categoryId)?.catch(() => {});
      for (const list of lists()) {
        const container = list.sharedId ? listEntry(list.sharedId)?.container : null;
        if (!list.sharedId) await ctx.addList(categoryId, list.id).catch(() => {});
        else if (container?.hasPendingChanges) await container.check({ round: {} }).catch(() => {});
      }
    }
    if (unsent() && env.online && !env.online()) throw makeError('category-unsent');
    if (unsent() && !dropUnsent) throw makeError('category-unsent-stuck');
    busy.add(categoryId);
    try {
      await ctx.ask(client.rpc('noticas_leave_category', { p_category_id: categoryId }));
      // A list of the person's own that never got into the category is theirs still: it goes to a category of
      // their own, or to Recently deleted when none has room, and they are told where.
      const name = categoryOf(sync.workspace, categoryId)?.name ?? '';
      /** @type {[string, string | null][]} */
      const kept = [];
      edit(workspace => ctx.rescueOffBoard(workspace, categoryId, kept));
      for (const [list, to] of kept) say({ kind: 'category-list-aside', categoryId, name, list, to, left: true });
      entries.delete(categoryId);
      void store.remove(RECORD + categoryId).catch(() => {});
    } finally {
      busy.delete(categoryId);
      tell();
    }
  }

  // What a shared category holds, read before it becomes its owner's own: each list on the board as this device
  // has it after one look at the server, and each deleted list the server still keeps. A list that can't be read
  // is left out of both.
  /** @param {string} categoryId @returns {Promise<Gathered & { live: string[] }>} */
  async function gather(categoryId) {
    if (!categoryOf(sync.workspace, categoryId)) throw makeError('missing');
    if (state.adding.size) await Promise.allSettled([...state.adding.values()]);
    await committing.get(categoryId)?.catch(() => {});
    const context = { round: {} };
    // Without the server, the category is taken as this device has it.
    await ctx.refresh(categoryId, context, { show: false }).catch(() => {});
    ctx.reconcile(categoryId);
    const entry = entries.get(categoryId);
    const boardPointers = pointersIn(categoryOf(sync.workspace, categoryId)?.lists ?? []);
    const rows = entry?.rows;
    const allEntries = entry?.content ? [...entry.content.lists, ...entry.content.deleted] : [];
    const live = entry?.content && rows
      ? [...new Set([
          ...allEntries.filter(each => isLive(rows.get(each.id))).map(each => each.id),
          ...boardPointers.filter(list => !rows.get(list.sharedId)?.deleted_at).map(list => list.sharedId),
        ])]
      : boardPointers.map(list => list.sharedId);
    const contents = new Map();
    for (const sharedId of live) {
      const container = (listEntry(sharedId) ?? openList(sharedId, categoryId))?.container;
      try { await container?.check(context); } catch { /* As this device has it. */ }
      await container?.load();
      if (container?.content) contents.set(sharedId, container.content);
    }
    const deleted = [];
    const seenDeleted = new Set();
    for (const each of entry?.content ? [...entry.content.deleted, ...entry.content.lists] : []) {
      if (seenDeleted.has(each.id)) continue;
      seenDeleted.add(each.id);
      const row = entry?.rows?.get(each.id);
      if (!row?.deleted_at) continue;
      try {
        const { data } = await client.from('noticas_shared_lists').select('revision,epoch,ciphertext').eq('id', each.id).maybeSingle();
        const key = data && await ctx.listKey(categoryId, each.id, data.epoch);
        if (!key) continue;
        const { list } = await decryptSharedList(key.key, { listId: each.id, revision: data.revision, epoch: data.epoch, ciphertext: data.ciphertext });
        deleted.push({ id: each.id, content: readSharedList(list), deleted: Date.parse(row.deleted_at) || each.at || now() });
      } catch { /* Left out. */ }
    }
    return { contents, deleted: deleted.sort((a, b) => b.deleted - a.deleted), live };
  }

  /**
   * A workspace in which a shared category is its owner's own: each of its lists a list of theirs with what it
   * holds and their reminders, and each list deleted in it a deletion in their Recently deleted that comes back
   * into the category. With `trashed` the category itself goes into Recently deleted. `keep`, when given, names
   * the lists that come along. The category carries the note that its shared category is still to be deleted.
   * `entities` gives what each list became, by its shared ID, and the category under 'category'.
   * @param {Workspace} workspace
   * @param {string} categoryId
   * @param {Gathered} gathered
   * @param {number} at
   * @returns {{ workspace: Workspace, entities: Map<string, List | Category> }}
   */
  function madeOwn(workspace, categoryId, { contents, deleted, live = null }, at, { trashed = false, keep = /** @type {Set<string> | null} */ (null) } = {}) {
    // Only called for a category that is on the board.
    const category = /** @type {SharedCategory} */ (categoryOf(workspace, categoryId));
    /** @type {Map<string, List | Category>} */
    const entities = new Map();
    /** @type {{ list: List, content: SharedListContent, renamed: boolean }[]} */
    const listContents = [];
    const categorySharedIds = new Set([
      ...pointersIn(category.lists).map(list => list.sharedId),
      ...(live ?? []),
      ...deleted.map(each => each.id),
    ]);
    // One list at a time, so each sees the IDs the ones before it took.
    let next = workspace;
    const pin = category.sharedCategory;
    const seen = new Set();
    for (const pointer of pointersIn(category.lists)) {
      seen.add(pointer.sharedId);
      const content = contents.get(pointer.sharedId);
      const converted = content && (!keep || keep.has(pointer.sharedId)) ? listOfOwn(next, pointer, content) : null;
      const own = converted?.list ?? null;
      if (converted && content) {
        entities.set(pointer.sharedId, converted.list);
        listContents.push({ list: converted.list, content, renamed: converted.renamed });
      }
      next = changeCategory(next, categoryId, each => ({ ...each, lists: each.lists.flatMap(list => list !== pointer ? [list] : own ? [own] : []) }));
    }
    for (const sharedId of live ?? []) {
      if (seen.has(sharedId)) continue;
      const content = contents.get(sharedId);
      if (!content || (keep && !keep.has(sharedId))) continue;
      const pointer = { id: uid(), name: content.name, tasks: [], sharedId, shared: { owner: pin.owner, signingKey: pin.signingKey, epoch: 1, category: categoryId } };
      const { list: own, renamed } = listOfOwn(next, pointer, content);
      entities.set(sharedId, own);
      listContents.push({ list: own, content, renamed });
      next = changeCategory(next, categoryId, each => ({ ...each, lists: [...each.lists, own] }));
    }
    const { sharedCategoryId: _, sharedCategory: _pin, ...rest } = /** @type {SharedCategory} */ (categoryOf(next, categoryId));
    /** @type {Category} */
    const own = { ...rest, sharing: { id: categoryId, hold: true, at } };
    entities.set('category', own);
    const index = next.categories.findIndex(each => each.sharedCategoryId === categoryId);
    if (trashed) {
      const categories = next.categories.filter(each => each.sharedCategoryId !== categoryId);
      next = {
        ...next, categories, trash: [...next.trash, { kind: 'category', entity: own, index, deleted: at }],
        selectedId: next.selectedId === category.id ? (categories[index] ?? categories.at(-1))?.id ?? null : next.selectedId,
      };
    } else next = { ...next, categories: next.categories.map(each => each.sharedCategoryId === categoryId ? own : each) };
    for (const each of deleted) {
      if (keep && !keep.has(each.id)) continue;
      const pointer = { id: uid(), name: each.content.name, tasks: [], sharedId: each.id, shared: { owner: pin.owner, signingKey: pin.signingKey, epoch: 1, category: categoryId } };
      const { list, renamed } = listOfOwn(next, pointer, each.content);
      entities.set(each.id, list);
      listContents.push({ list, content: each.content, renamed });
      // The trash is kept oldest first, and gives way from that end.
      const later = next.trash.findIndex(other => (other.deleted ?? 0) > each.deleted);
      next = { ...next, trash: next.trash.toSpliced(later < 0 ? next.trash.length : later, 0, { kind: 'list', entity: list, index: own.lists.length, categoryId: category.id, deleted: each.deleted }) };
    }
    const cleanTrash = next.trash.filter(entry => entry.shared === undefined || !categorySharedIds.has(entry.shared));
    const takenIds = new Set();
    for (const cat of next.categories) {
      takenIds.add(cat.id);
      for (const l of cat.lists) {
        takenIds.add(l.id);
        for (const item of l.tasks) takenIds.add(item.id);
      }
    }
    for (const entry of cleanTrash) {
      for (const each of entry.kind === 'category' ? [entry.entity, ...(entry.entity.lists ?? [])] : [entry.entity]) {
        takenIds.add(each.id);
        for (const item of 'tasks' in each ? each.tasks : []) takenIds.add(item.id);
      }
      for (const child of entry.children ?? []) takenIds.add(child.id);
    }
    /** @param {Item} item @returns {Item} */
    const ownItem = ({ at: _at, ...item }) => item;
    /** @type {DeletedItem[]} */
    const carriedTrash = [];
    for (const { list, content, renamed } of listContents) {
      if (renamed || !content.trash?.length) continue;
      for (const { replaced, ...entry } of content.trash) {
        const items = [entry.entity, ...(entry.children ?? [])];
        if (replaced || entry.deleted === undefined || items.some(item => takenIds.has(item.id))) continue;
        for (const item of items) takenIds.add(item.id);
        carriedTrash.push({
          ...entry,
          entity: ownItem(entry.entity),
          ...(entry.children ? { children: entry.children.map(ownItem) } : {}),
          categoryId: category.id,
          listId: list.id,
        });
      }
    }
    if (carriedTrash.length || cleanTrash.length !== next.trash.length) {
      const trash = [...cleanTrash, ...carriedTrash].sort((a, b) => (a.deleted ?? 0) - (b.deleted ?? 0));
      next = { ...next, trash };
    }
    return { workspace: next, entities };
  }

  // Deletes a shared category from the server with every list in it, then empties their picture folders on a
  // best-effort basis. One that is already gone needs nothing.
  /** @param {string} categoryId */
  async function deleteOnServer(categoryId) {
    let row, rows;
    try {
      row = await ctx.fetchRow(categoryId);
      rows = row ? await ctx.fetchRows(categoryId) : new Map();
    } catch (/** @type {Caught} */ error) { throw makeError(error?.code ? 'failed' : 'offline', error); }
    if (!row) return;
    const { error } = await client.rpc('noticas_delete_shared_category', { p_id: categoryId }).then(answer => answer, (/** @type {unknown} */ failure) => ({ error: failure }));
    if (error) throw makeError(codeOf(error), error);
    if (images) for (const sharedId of rows.keys()) await images.empty(sharedId).catch(() => {});
  }

  /**
   * Deletes from the server a shared category the workspace holds as its owner's own, then lets go of the note
   * that it was still to be deleted. Resolves with whether that is done.
   * @param {string} categoryId
   */
  async function finishUnsharing(categoryId) {
    if (unsharing.has(categoryId)) return false;
    unsharing.add(categoryId);
    unshareTried.set(categoryId, now());
    try {
      await deleteOnServer(categoryId);
      unshareTried.delete(categoryId);
      entries.delete(categoryId);
      void store.remove(RECORD + categoryId).catch(() => {});
      return edit(workspace => withoutUnsharing(workspace, categoryId));
    } finally { unsharing.delete(categoryId); }
  }

  // What this device changed in the category's lists and had not sent is in what the owner keeps: no recovery copy
  // is made of a list when its pointer goes.
  /** @param {string} categoryId @param {boolean} kept @param {{ live?: string[] | null } | null} [gathered] */
  const keepLists = (categoryId, kept, gathered = null) => {
    const boardIds = pointersIn(categoryOf(sync.workspace, categoryId)?.lists ?? []).map(list => list.sharedId);
    for (const sharedId of new Set([...boardIds, ...(gathered?.live ?? [])])) {
      const held = listEntry(sharedId);
      if (held) held.kept = kept;
    }
  };

  // Which of a category's lists its owner's Recently deleted has room for, were it deleted for everyone now: the
  // lists on the board in their order, then the deleted ones, newest first, each kept when the workspace still
  // fits with it. A list this device can't read is not kept.
  /** @param {string} categoryId @param {Gathered} gathered @param {number} at */
  function planDelete(categoryId, gathered, at) {
    const category = categoryOf(sync.workspace, categoryId);
    if (!category) throw makeError('missing');
    /** @type {Set<string>} */
    const keep = new Set();
    /** @type {PlannedList[]} */
    const lost = [];
    const made = () => madeOwn(sync.workspace, categoryId, gathered, at, { trashed: true, keep });
    const fits = () => {
      const { workspace, entities } = made();
      const saved = fitted(workspace, at);
      // The lists on the board are inside the category's deletion; each deleted list is a deletion of its own.
      const deletions = new Set(saved.workspace?.trash.map(entry => entry.entity));
      const live = new Set(/** @type {Category} */ (entities.get('category')).lists);
      return Boolean(saved.workspace) && [...entities.values()].every(entity => deletions.has(entity) || live.has(/** @type {List} */ (entity)));
    };
    // With no room even for the category by itself, it goes without a deletion to restore.
    const holds = fits();
    const boardPointers = new Map(pointersIn(category.lists).map(list => [list.sharedId, list]));
    const liveIds = gathered.live ?? [...boardPointers.keys()];
    for (const sharedId of liveIds) {
      const content = gathered.contents.get(sharedId);
      keep.add(sharedId);
      if (content && holds && fits()) continue;
      keep.delete(sharedId);
      lost.push({ id: sharedId, name: content?.name ?? boardPointers.get(sharedId)?.name ?? 'List' });
    }
    for (const each of gathered.deleted) {
      keep.add(each.id);
      if (holds && fits()) continue;
      keep.delete(each.id);
      lost.push({ id: each.id, name: each.content.name, deleted: true });
    }
    const names = new Map(/** @type {[string, string][]} */ ([...liveIds.map(id => [id, gathered.contents.get(id)?.name ?? boardPointers.get(id)?.name ?? 'List']),
      ...gathered.deleted.map(each => [each.id, each.content.name])]));
    const next = holds ? made().workspace
      : { ...sync.workspace, categories: sync.workspace.categories.filter(each => each.sharedCategoryId !== categoryId) };
    return { kept: [...keep].map(id => ({ id, name: names.get(id) ?? '' })), lost, workspace: next, holds };
  }

  /**
   * What Delete for everyone would keep of a category in its owner's Recently deleted, for the confirmation to say:
   * `kept` are the lists it has room for and `lost` the ones that would be gone for good, each `{ id, name }`, a
   * list already deleted in the category marked `deleted`.
   * @param {string} categoryId
   * @returns {Promise<{ kept: PlannedList[], lost: PlannedList[] }>}
   */
  async function deletePlan(categoryId) {
    ctx.owned(categoryId);
    const { kept, lost } = planDelete(categoryId, await gather(categoryId), now());
    return { kept, lost };
  }

  /**
   * Delete for everyone: the category leaves everyone, and goes into its owner's Recently deleted as a category of
   * their own, its pictures copied into their folder first. The workspace takes it before the server deletes
   * anything, with a note that the shared category is still to be deleted, so a delete that stops in between, or
   * whose answer is lost, is finished by any of the owner's devices and nothing is lost.
   *
   * It is never refused for want of room: a list Recently deleted has no room for is gone for good, which the
   * person has to have been told. `losing` names the lists they were told about (see `deletePlan`); when another
   * list would go, nothing is deleted and the error 'will-lose' carries the plan as it stands in `cause`.
   * Resolves with the workspace category's ID.
   * @param {string} categoryId
   * @param {{ losing?: string[] }} [options]
   */
  async function deleteForEveryone(categoryId, { losing = [] } = {}) {
    ctx.owned(categoryId);
    if (busy.has(categoryId)) throw makeError('not-now');
    busy.add(categoryId);
    try {
      const gathered = await gather(categoryId);
      const category = categoryOf(sync.workspace, categoryId);
      if (!category) throw makeError('missing');
      /** @param {{ lost: PlannedList[] }} plan */
      const told = plan => plan.lost.every(list => losing.includes(list.id));
      const first = planDelete(categoryId, gathered, now());
      if (!told(first)) throw makeError('will-lose', { kept: first.kept, lost: first.lost });
      if (images?.take) {
        const keeps = new Set(first.kept.map(list => list.id));
        /** @param {SharedListContent} content @returns {Item[]} */
        const listItems = content => [...content.tasks, ...(content.trash ?? []).flatMap(entry => [entry.entity, ...(entry.children ?? [])])];
        try {
          for (const [sharedId, content] of gathered.contents) if (keeps.has(sharedId)) await images.take(listItems(content), sharedId);
          for (const each of gathered.deleted) if (keeps.has(each.id)) await images.take(listItems(each.content), each.id);
        } catch (error) { throw error instanceof Error && 'code' in error ? error : makeError('offline', error); }
      }
      // The workspace may have changed while the pictures were copied.
      if (!categoryOf(sync.workspace, categoryId)) throw makeError('missing');
      const at = now();
      const plan = planDelete(categoryId, gathered, at);
      if (!told(plan)) throw makeError('will-lose', { kept: plan.kept, lost: plan.lost });
      const before = sync.workspace;
      keepLists(categoryId, true, gathered);
      if (!edit(() => plan.workspace)) {
        keepLists(categoryId, false, gathered);
        throw makeError('not-saved');
      }
      const saved = sync.workspace;
      // With no room for the category at all, no note says what is left to do: the server is asked now or never.
      if (!plan.holds) {
        try { await deleteOnServer(categoryId); } catch (error) {
          if (sync.workspace === saved && edit(() => before)) { keepLists(categoryId, false, gathered); throw error; }
        }
        return category.id;
      }
      try {
        await finishUnsharing(categoryId);
      } catch (error) {
        // A delete that did not go through, as the server still has the category, changes nothing: the category
        // is put back on the board, unless the workspace changed meanwhile. Where it can't be told, or the
        // category can't go back, the note has the delete finished later, also by another of the owner's devices.
        /** @type {boolean | null} */
        let stays = null;
        try { stays = Boolean(await ctx.fetchRow(categoryId)); } catch { /* Not known. */ }
        if (stays === false) await finishUnsharing(categoryId).catch(() => {});
        else if (stays && sync.workspace === saved && edit(() => before)) {
          unshareTried.delete(categoryId);
          keepLists(categoryId, false, gathered);
          throw error;
        }
      }
      return category.id;
    } finally {
      busy.delete(categoryId);
      tell();
    }
  }

  /**
   * The owner takes the category back once nobody else is in it: it is their own again where it stands, with its
   * lists, their pictures, and the lists deleted in it, which go into their Recently deleted. It is done only when
   * every list can be read and the workspace has room for them all; otherwise the category stays shared with
   * nobody, `room` says why, and the person is told once. The workspace takes the category first, noting that the
   * shared category is still to be deleted, and the server deletes it once that workspace has gone up, so the
   * owner's other devices never find it gone before they hear it is their own. Resolves with whether it was taken
   * back.
   * @param {string} categoryId
   */
  async function takeBack(categoryId) {
    ctx.owned(categoryId);
    if (busy.has(categoryId)) return false;
    busy.add(categoryId);
    try {
      const name = categoryOf(sync.workspace, categoryId)?.name ?? '';
      const entry = entries.get(categoryId);
      const gathered = await gather(categoryId);
      const rows = await ctx.ask(client.from('noticas_category_members').select('user_id').eq('category_id', categoryId));
      if ((rows ?? []).some((/** @type {Row} */ row) => row.user_id !== owner) || state.stopped) return false;
      const unread = () => (gathered.live ?? []).some(id => !gathered.contents.has(id))
        || (categoryOf(sync.workspace, categoryId)?.lists.some(list => list.sharedId && !gathered.contents.has(list.sharedId)) ?? true);
      if (unread()) return false;
      /** @param {Room} room @returns {boolean} */
      const noRoom = room => {
        if (entry) entry.room = room;
        if (entry && !entry.toldRoom) say({ kind: 'category-no-room', categoryId, name, ...room });
        if (entry) entry.toldRoom = true;
        return false;
      };
      const first = madeOwn(sync.workspace, categoryId, gathered, now());
      const fit = fitted(first.workspace, now());
      if (!fit.workspace) return noRoom(roomFor(fit.error, first.workspace));
      // Every picture goes into the owner's own folder before the lists' folders go.
      if (images?.take) {
        /** @param {SharedListContent} content @returns {Item[]} */
        const listItems = content => [...content.tasks, ...(content.trash ?? []).flatMap(entry => [entry.entity, ...(entry.children ?? [])])];
        try {
          for (const [sharedId, content] of gathered.contents) await images.take(listItems(content), sharedId, { all: true });
          for (const each of gathered.deleted) await images.take(listItems(each.content), each.id, { all: true });
        } catch (/** @type {Caught} */ error) {
          return error?.name === 'ImageQuotaError' ? noRoom({ reason: 'pictures', over: 0 }) : false;
        }
      }
      if (unread() || state.stopped) return false;
      const at = now();
      const made = madeOwn(sync.workspace, categoryId, gathered, at);
      const again = fitted(made.workspace, at);
      if (!again.workspace) return noRoom(roomFor(again.error, made.workspace));
      keepLists(categoryId, true, gathered);
      if (!edit(() => made.workspace)) {
        keepLists(categoryId, false, gathered);
        return false;
      }
      say({ kind: 'category-taken-back', categoryId, name });
      // The workspace goes up first. When it can't, the shared category stays for a later look to delete.
      for (let tries = 0; tries < 5 && !sync.syncedRevision && !state.stopped; tries++) await sync.refresh();
      if (sync.syncedRevision && !state.stopped) await finishUnsharing(categoryId).catch(() => {});
      return true;
    } catch {
      return false;
    } finally {
      busy.delete(categoryId);
      tell();
    }
  }

  return { leave, deleteOnServer, finishUnsharing, deletePlan, deleteForEveryone, takeBack };
}
