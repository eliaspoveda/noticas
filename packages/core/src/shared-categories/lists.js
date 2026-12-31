import { fitWorkspaceLimits, isSharedCategory, isSharedList, stampVersion, uid, validateState } from '../model.js';
import { SHARED_CATEGORY_LIMITS } from '../shared-category.js';
import { sharedListFits } from '../shared-list.js';
import { decryptSharedList, encryptSharedList, exportListKey, newListKey } from '../shared-list-crypto.js';
import { beingShared, categoryListId, categoryOf, changeCategory, codeOf, isLive, MAX_LISTS_PER_CATEGORY, NAMING, pointersIn, same, sharedCategories } from './helpers.js';

/**
 * @import { Caught } from '../loose-types.js'
 * @import { List, SharedCategoryPin, SharedListContent, Workspace } from '../model.js'
 * @import { SharedCategoryContent, SharedCategoryEntry } from '../shared-category.js'
 * @import { Pointer, Row } from '../shared-lists/state.js'
 */

/**
 * Operations on lists inside a shared category: adding, naming hold, moving out, deleting, restoring, purging, listing deleted.
 * @param {import('./state.js').SharedCategoriesContext} ctx
 * @returns {import('./state.js').SharedCategoryListsMethods}
 */
export function createCategoryLists(ctx) {
  const { env, coordinator, state } = ctx;
  const { sync, client, now, images } = env;
  const { edit, tell, say, listEntry, openList, carry, contentOf, ownReminders, listOfOwn, error: makeError } = coordinator;
  const { entries, busy, adding, naming, arriving } = state;

  /** @param {string} listId */
  const beingNamed = listId => naming.has(listId) && now() - (naming.get(listId) ?? 0) < NAMING;

  /**
   * A new list is being named: it stays out of a shared category until `nameList` says it has its name.
   * @param {string} listId
   */
  function holdList(listId) {
    naming.set(listId, now());
  }

  /** Naming a new list ended. One that is in a shared category, and so was kept, goes into it now. @param {string} listId */
  function nameList(listId) {
    if (!naming.delete(listId) || state.stopped || !env.finishes) return;
    const category = sharedCategories(sync.workspace).find(each => each.lists.some(list => list.id === listId && !isSharedList(list)));
    if (!category || beingShared(category)) return;
    const categoryId = category.sharedCategoryId;
    // A category that is not read yet, or is busy, takes the list at its next look.
    if (!entries.get(categoryId)?.content || busy.has(categoryId)) return;
    void addList(categoryId, listId).catch(error => failed(categoryId, error));
  }

  /** @param {string} categoryId @param {Caught} error */
  function failed(categoryId, error) {
    const code = error?.code ?? 'failed';
    say({ kind: 'category-change-failed', categoryId, name: categoryOf(sync.workspace, categoryId)?.name ?? '', code });
    // What the server holds stands: the board is put back to it.
    void ctx.refresh(categoryId, { round: {} }).catch(() => {});
  }

  /**
   * Brings a list of the person's own that is in a shared category into it: its key goes into the category's
   * content first, then the list onto the server, its pictures into its folder, and only then does the person's
   * list become a pointer. Tried again from the start, the same list is added: its ID comes from the category's
   * and the list's.
   * @param {string} categoryId
   * @param {string} listId
   * @returns {Promise<string | null>}
   */
  function addList(categoryId, listId) {
    const running = adding.get(listId);
    if (running) return running;
    if (beingNamed(listId)) return Promise.resolve(null);
    const work = (async () => {
      const find = () => categoryOf(sync.workspace, categoryId)?.lists.find(list => list.id === listId && !isSharedList(list)) ?? null;
      const list = find();
      if (!list) return null;
      const content = contentOf(list);
      if (!sharedListFits(content)) throw makeError('too-large');
      let sharedId = await categoryListId(categoryId, listId);
      const entry = ctx.entryOf(categoryId);
      /** @param {string} id */
      const isSoftDeleted = id => Boolean(
        entry.content?.deleted.some(each => each.id === id)
        || entry.rows?.get(id)?.deleted_at,
      );
      const freshId = () => {
        /** @type {string} */
        let candidate;
        do {
          candidate = uid();
        } while (
          entry.content?.lists.some(each => each.id === candidate)
          || entry.content?.deleted.some(each => each.id === candidate)
          || entry.rows?.has(candidate)
        );
        return candidate;
      };
      if (isSoftDeleted(sharedId)) sharedId = freshId();
      arriving.set(`${categoryId}:${listId}`, sharedId);
      /** @type {{ content: SharedListContent, revision: string, generation: number } | null} */
      let seeded = null;
      // The key, written into the content before the list exists anywhere else. An entry that was taken out
      // while this device was still putting the list on the server comes back with the key the list was made
      // with, which this device kept; a list on the server whose key nobody has waits for the owner's device to
      // delete it, and is added afresh then.
      const fresh = await exportListKey((await newListKey()).key);
      // It goes into the content where the person put it: after the nearest list ahead of it that is there.
      /** @param {SharedCategoryEntry[]} lists */
      const placeIn = lists => {
        const board = categoryOf(sync.workspace, categoryId)?.lists ?? [];
        const index = board.findIndex(each => each.id === listId);
        if (index < 0) return lists.length;
        for (const ahead of board.slice(0, index).reverse()) {
          const id = ahead.sharedId ?? arriving.get(`${categoryId}:${ahead.id}`);
          const at = id ? lists.findIndex(each => each.id === id) : -1;
          if (at >= 0) return at + 1;
        }
        return 0;
      };
      /** @param {SharedCategoryContent} current @returns {SharedCategoryContent} */
      const note = current => {
        if ([...current.lists, ...current.deleted].some(each => each.id === sharedId)) return current;
        if (current.lists.length >= SHARED_CATEGORY_LIMITS.lists) throw makeError('category-lists-full');
        const row = entry.rows?.get(sharedId);
        const kept = entry.kept.get(sharedId);
        if (row && kept?.epoch !== row.epoch) throw makeError('not-ready');
        const added = { id: sharedId, at: now(), keys: row && kept ? { [kept.epoch]: kept.key } : { [entry.epoch]: fresh } };
        return { ...current, lists: current.lists.toSpliced(placeIn(current.lists), 0, added) };
      };
      try {
        for (let attempt = 0; ; attempt++) {
          if (isSoftDeleted(sharedId)) {
            sharedId = freshId();
            arriving.set(`${categoryId}:${listId}`, sharedId);
          }
          const known = entry.content && [...entry.content.lists, ...entry.content.deleted].some(each => each.id === sharedId);
          if (!known) await ctx.commit(categoryId, note);
          else if (!await ctx.refresh(categoryId, { round: {} })) throw makeError('closed');
          if (isSoftDeleted(sharedId)) {
            if (attempt >= 1) throw makeError('failed');
            continue;
          }
          const existingRow = entry.rows?.get(sharedId);
          if (!existingRow) {
            const key = await ctx.listKey(categoryId, sharedId, entry.epoch);
            if (!key) throw makeError('not-ready');
            const revision = uid();
            try {
              await ctx.ask(client.rpc('noticas_create_category_list', {
                p_category_id: categoryId, p_list_id: sharedId, p_revision: revision, p_epoch: entry.epoch,
                p_ciphertext: await encryptSharedList(key.key, { listId: sharedId, revision, generation: 1, epoch: entry.epoch }, content),
              }));
            } catch (/** @type {Caught} */ createError) {
              if (createError?.code === 'already' && attempt < 1) {
                if (!await ctx.refresh(categoryId, { round: {} })) throw makeError('closed');
                if (isSoftDeleted(sharedId)) {
                  await ctx.commit(categoryId, current => ({ ...current, lists: current.lists.filter(each => each.id !== sharedId) })).catch(() => {});
                  continue;
                }
                if (isLive(entry.rows?.get(sharedId))) break;
              }
              throw createError;
            }
            seeded = { content, revision, generation: 1 };
            entry.rows?.set(sharedId, { epoch: entry.epoch, revision, deleted_at: null });
            // The key this device made the list with is the first it keeps for it.
            ctx.keyOpened(categoryId, sharedId, entry.epoch, key.key, revision);
            // The content is looked at once more, in case the entry was taken out meanwhile.
            await ctx.commit(categoryId, note);
          }
          break;
        }
      } catch (/** @type {Caught} */ error) {
        if (error?.code !== 'category-lists-full') throw error;
        // The category is full: the entry made for the list is taken out again, and the list stays the person's
        // own, outside the category, which they are told.
        await ctx.commit(categoryId, current => entries.get(categoryId)?.rows?.has(sharedId) ? current
          : { ...current, lists: current.lists.filter(each => each.id !== sharedId) }).catch(() => {});
        const still = find();
        let moved = false;
        if (still) moved = edit(workspace => ctx.setAside(workspace, categoryId, (categoryOf(workspace, categoryId)?.lists ?? []).filter(each => each.id === listId && !isSharedList(each))).workspace);
        if (still && moved) ctx.toldAside(categoryId, [still]);
        return null;
      }
      if (images) await images.copy(list.tasks, sharedId);
      const current = find();
      if (!current) return sharedId;
      const pin = /** @type {SharedCategoryPin} */ (ctx.pinsOf(categoryId));
      const { tasks, ...rest } = current;
      const reminders = ownReminders(tasks);
      const pointer = {
        ...rest, tasks: [], sharedId, shared: { owner: pin.owner, signingKey: pin.signingKey, epoch: 1, category: categoryId },
        ...(Object.keys(reminders).length ? { reminders } : {}),
      };
      if (!edit(workspace => changeCategory(workspace, categoryId, category => ({
        ...category, lists: category.lists.map(each => each.id === listId && !isSharedList(each) ? pointer : each),
      })))) throw makeError('not-saved');
      const opened = openList(sharedId);
      if (seeded) opened.container.seed(seeded);
      // What changed in the list while it was being added goes into the shared list too.
      if (!same(tasks, list.tasks)) carry(sharedId, list.tasks, tasks);
      ctx.reconcile(categoryId);
      return sharedId;
    })().finally(() => { adding.delete(listId); arriving.delete(`${categoryId}:${listId}`); tell(); });
    adding.set(listId, work);
    return work;
  }

  /**
   * Deletes a list in a shared category for everyone in it. It stays among the category's deleted lists.
   * @param {string} categoryId
   * @param {string} sharedId
   */
  async function deleteList(categoryId, sharedId) {
    await ctx.ask(client.rpc('noticas_delete_category_list', { p_list_id: sharedId }));
    await ctx.agree(categoryId);
  }

  /**
   * Moves a list out of a shared category into another category: a copy of it, with its pictures, becomes this
   * person's own list there, and it is deleted in the shared category, where the others find it among the deleted
   * lists. When the other category is shared too, the copy then goes into it as any list of their own does, once
   * the first category has let the list go. `categoryId` is the shared category's ID, `toCategoryId` the workspace
   * ID of the destination, and `index` where it goes there, at the end when left out.
   * @param {string} categoryId
   * @param {string} sharedId
   * @param {string} toCategoryId
   * @param {number} [index]
   */
  async function moveOut(categoryId, sharedId, toCategoryId, index = undefined) {
    const category = categoryOf(sync.workspace, categoryId);
    const pointer = pointersIn(category?.lists ?? []).find(list => list.sharedId === sharedId);
    const destination = sync.workspace.categories.find(each => each.id === toCategoryId);
    if (!pointer || !destination) throw makeError('missing');
    if (destination === category) throw makeError('missing');
    if (destination.lists.length >= MAX_LISTS_PER_CATEGORY) throw makeError('category-full');
    const container = listEntry(sharedId)?.container;
    try { await container?.check({ round: {} }); } catch { /* Use local container copy if refresh is unavailable. */ }
    await container?.load();
    const content = container?.content;
    if (!content) throw makeError('not-ready');
    /** @param {Workspace} workspace @param {List} own */
    const checkCandidate = (workspace, own) => {
      const staged = stampVersion({
        ...workspace,
        categories: workspace.categories.map(each => each.sharedCategoryId === categoryId
          ? { ...each, lists: each.lists.filter(list => list.sharedId !== sharedId) }
          : each.id === toCategoryId ? { ...each, lists: each.lists.toSpliced(index ?? each.lists.length, 0, own) } : each),
      });
      fitWorkspaceLimits(staged, now());
      if (!validateState(staged)) throw makeError('not-saved');
    };
    const { list: built } = listOfOwn(sync.workspace, pointer, content);
    checkCandidate(sync.workspace, { ...built, id: uid() });
    if (images?.take) await images.take(content.tasks, sharedId);
    const latestPointer = pointersIn(categoryOf(sync.workspace, categoryId)?.lists ?? []).find(list => list.sharedId === sharedId);
    const latestDestination = sync.workspace.categories.find(each => each.id === toCategoryId);
    if (!latestPointer || !latestDestination) throw makeError('missing');
    if (latestDestination.lists.length >= MAX_LISTS_PER_CATEGORY) throw makeError('category-full');
    const own = { ...listOfOwn(sync.workspace, latestPointer, content).list, id: uid() };
    checkCandidate(sync.workspace, own);
    const before = sync.workspace;
    // Nobody in the other shared category gets the copy while the delete could still fail and take it back.
    const between = isSharedCategory(latestDestination);
    if (between) holdList(own.id);
    if (!edit(workspace => ({
      ...workspace,
      categories: workspace.categories.map(each => each.id === toCategoryId
        ? { ...each, lists: each.lists.toSpliced(index ?? each.lists.length, 0, own) } : each),
    }))) {
      naming.delete(own.id);
      throw makeError('not-saved');
    }
    const afterAdd = sync.workspace;
    try {
      await deleteList(categoryId, sharedId);
    } catch (error) {
      if (sync.workspace === afterAdd) edit(() => before);
      // Something else changed meanwhile: the copy alone is taken back, unless it was itself changed.
      else if (between) {
        edit(workspace => ({
          ...workspace,
          categories: workspace.categories.map(each => each.id === toCategoryId
            ? { ...each, lists: each.lists.filter(list => list.id !== own.id || !same(list.tasks, own.tasks)) } : each),
        }));
      }
      naming.delete(own.id);
      throw error;
    }
    edit(workspace => ({
      ...workspace,
      categories: workspace.categories.map(each => each.sharedCategoryId === categoryId
        ? { ...each, lists: each.lists.filter(list => list.sharedId !== sharedId) } : each),
    }));
    if (between) nameList(own.id);
    tell();
    return own.id;
  }

  /** Restores a list deleted in a shared category, for everyone in it. @param {string} categoryId @param {string} sharedId */
  async function restoreList(categoryId, sharedId) {
    await ctx.ask(client.rpc('noticas_restore_category_list', { p_list_id: sharedId }));
    await ctx.agree(categoryId);
  }

  /**
   * The owner removes a deleted list for good, then cleans up its pictures on a best-effort basis.
   * @param {string} categoryId
   * @param {string} sharedId
   */
  async function purgeList(categoryId, sharedId) {
    const { error } = await client.rpc('noticas_purge_category_list', { p_list_id: sharedId }).then(answer => answer, (/** @type {unknown} */ failure) => ({ error: failure }));
    if (error) throw makeError(codeOf(error), error);
    if (images) await images.empty(sharedId).catch(() => {});
    await ctx.commit(categoryId, content => ({
      ...content,
      lists: content.lists.filter(each => each.id !== sharedId),
      deleted: content.deleted.filter(each => each.id !== sharedId),
    }));
  }

  /**
   * The lists deleted in a shared category, newest first, each with its name as its own content says.
   * @param {string} categoryId
   * @returns {Promise<{ id: string, name: string, deleted: number }[]>}
   */
  async function deletedLists(categoryId) {
    if (!await ctx.refresh(categoryId, { round: {} })) throw makeError('closed');
    const entry = entries.get(categoryId);
    const found = [];
    const seen = new Set();
    for (const each of entry?.content ? [...entry.content.deleted, ...entry.content.lists] : []) {
      if (seen.has(each.id)) continue;
      seen.add(each.id);
      const row = entry?.rows?.get(each.id);
      if (!row?.deleted_at) continue;
      let name = 'List';
      try {
        const { data } = await client.from('noticas_shared_lists').select('revision,epoch,ciphertext').eq('id', each.id).maybeSingle();
        const key = data && await ctx.listKey(categoryId, each.id, data.epoch);
        if (key) name = (await decryptSharedList(key.key, { listId: each.id, revision: data.revision, epoch: data.epoch, ciphertext: data.ciphertext })).list?.name ?? name;
      } catch { /* Shown without its name. */ }
      found.push({ id: each.id, name: String(name).slice(0, 100), deleted: Date.parse(row.deleted_at) || each.at || now() });
    }
    return found.sort((a, b) => b.deleted - a.deleted);
  }

  return { holdList, nameList, failed, addList, deleteList, moveOut, restoreList, purgeList, deletedLists };
}
