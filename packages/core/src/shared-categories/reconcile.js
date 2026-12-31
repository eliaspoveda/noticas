import { CATEGORY_NAME_LIMIT, isSharedCategory, isSharedList, uid } from '../model.js';
import { readSharedCategory } from '../shared-category.js';
import {
  decryptSharedCategory, InvalidSharedListError, ListGrantError, openCategoryGrant, StaleListEpochError,
} from '../shared-list-crypto.js';
import { NewerWorkspaceError } from '../workspace-backup.js';
import {
  ABANDONED, accountedFor, ASK_AGAIN, beingShared, categoryOf, changeCategory, inTheirPlaces, isCategoryIcon,
  MAX_CATEGORIES, MAX_LISTS_PER_CATEGORY, isLive, offBoard, pointersIn, RECORD, RECORD_AGAIN, RETRY, same, setAsideIn,
  sharedCategories, STRAY_AFTER, unsharingIn,
} from './helpers.js';

/**
 * @import { Caught } from '../loose-types.js'
 * @import { List, Workspace } from '../model.js'
 * @import { SharedCategoryContent, SharedCategoryEntry } from '../shared-category.js'
 * @import { Pointer, RoundContext, Row } from '../shared-lists/state.js'
 * @import { CategoryEntry, ListRow, SharedCategory } from './state.js'
 */

/**
 * Board reconciliation, stray cleanup, check rounds, pointer rebuilding, and board save/send hooks.
 * @param {import('./state.js').SharedCategoriesContext} ctx
 * @returns {import('./state.js').SharedCategoryReconcileMethods}
 */
export function createCategoryReconcile(ctx) {
  const { env, coordinator, state } = ctx;
  const { sync, client, owner, store, accountKeys, now } = env;
  const { edit, tell, say, listEntry } = coordinator;
  const { entries, busy, adding, arriving, stray, toldNoRoom, sharingNow, sharingTried, unsharing, unshareTried } = state;

  /** @param {Workspace} workspace @param {string} categoryId @param {List[]} lists */
  const setAside = (workspace, categoryId, lists) => setAsideIn(workspace, categoryId, lists, now());

  /** @param {string} categoryId @param {List[]} lists */
  function toldAside(categoryId, lists) {
    const category = categoryOf(sync.workspace, categoryId);
    for (const list of lists) {
      const home = sync.workspace.categories.find(each => each.lists.some(peer => peer.id === list.id));
      say({ kind: 'category-list-aside', categoryId, name: category?.name ?? '', list: list.name, to: home?.name ?? null });
    }
    tell();
  }

  // The workspace's category as the content has it: its name and icon, and a pointer for every list the content
  // holds whose row is on the server and not deleted, in the content's order. Lists of the person's own on their
  // way into the category stay where they were put, each standing for its own copy there until it becomes the pointer. A
  // category holds thirty lists: one of the person's own that it has no room for is moved aside, never dropped.
  /** @param {string} categoryId */
  function reconcile(categoryId) {
    const entry = entries.get(categoryId);
    if (!entry?.content || !entry.rows) return;
    const { content, rows } = entry;
    /** @type {List[]} */
    let aside = [];
    const saved = edit(workspace => {
      aside = [];
      const category = categoryOf(workspace, categoryId);
      if (!category) return workspace;
      const pin = category.sharedCategory;
      const pointers = new Map(pointersIn(category.lists).map(list => [list.sharedId, list]));
      const own = category.lists.filter(list => !isSharedList(list));
      const coming = new Set(own.map(list => arriving.get(`${categoryId}:${list.id}`)).filter(Boolean));
      const live = content.lists.filter(each => isLive(rows.get(each.id)) && (pointers.has(each.id) || !coming.has(each.id)));
      const room = Math.max(0, MAX_LISTS_PER_CATEGORY - live.length);
      aside = own.slice(room);
      const lists = inTheirPlaces(category.lists, live.map(each => {
        const loaded = listEntry(each.id)?.container.content;
        return pointers.get(each.id) ?? {
          id: uid(), name: loaded?.name ?? 'List', tasks: [], sharedId: each.id,
          shared: { owner: pin.owner, signingKey: pin.signingKey, epoch: 1, category: categoryId },
        };
      }), own.slice(0, room));
      const name = content.name.slice(0, 100);
      const icon = isCategoryIcon(content.icon) ? content.icon : undefined;
      const { icon: _, ...rest } = category;
      const next = { ...rest, name, ...(icon ? { icon } : {}), lists };
      const changed = same(next, category) ? workspace : changeCategory(workspace, categoryId, () => next);
      return aside.length ? setAside(changed, categoryId, aside).workspace : changed;
    });
    if (saved && aside.length) toldAside(categoryId, aside);
  }

  /** @param {Workspace} workspace @param {string} categoryId @param {[string, string | null][]} rescued @returns {Workspace} */
  function rescueOffBoard(workspace, categoryId, rescued) {
    const category = categoryOf(workspace, categoryId);
    const own = (category?.lists ?? []).filter(list => !isSharedList(list));
    let next = offBoard(workspace, categoryId);
    rescued.length = 0;
    for (const list of own) {
      let home = next.categories.find(each => !isSharedCategory(each) && each.lists.length < MAX_LISTS_PER_CATEGORY);
      if (!home && next.categories.length < MAX_CATEGORIES) {
        const name = (category?.name || 'Lists').slice(0, CATEGORY_NAME_LIMIT);
        home = { id: uid(), name, lists: [] };
        next = {
          ...next,
          categories: [...next.categories, home],
          ...(next.selectedId === null ? { selectedId: home.id } : {}),
        };
      }
      const beside = home ?? next.categories.find(each => !isSharedCategory(each)) ?? next.categories[0];
      if (!beside) continue;
      rescued.push([list.name, home?.name ?? null]);
      next = home
        ? { ...next, categories: next.categories.map(each => each === home ? { ...each, lists: [...each.lists, list] } : each) }
        : { ...next, trash: [...next.trash, { kind: 'list', entity: list, index: beside.lists.length, categoryId: beside.id, deleted: now() }] };
    }
    return next;
  }

  // The category is gone for this account: deleted, or this account taken out of it. It leaves the board, and the
  // person is told why.
  /** @param {string} categoryId */
  async function lost(categoryId) {
    const category = categoryOf(sync.workspace, categoryId);
    if (!category || busy.has(categoryId)) return;
    // A device that can't tell the person, as the command line, leaves the category where it is, shown as one it
    // can't read, and the server's note of why untouched: an app takes it off the board and says why.
    if (env.leaves === false) {
      const entry = entries.get(categoryId);
      if (entry) entry.status = 'unavailable';
      return;
    }
    const { data } = await client.from('noticas_category_notices').select('reason').eq('category_id', categoryId)
      .then(answer => answer, () => ({ data: null }));
    const reason = data?.[0]?.reason ?? (category.sharedCategory.owner === owner ? 'category_deleted' : 'removed');
    /** @type {[string, string | null][]} */
    const rescued = [];
    if (!edit(workspace => rescueOffBoard(workspace, categoryId, rescued))) return;
    for (const [list, to] of rescued) say({ kind: 'category-list-aside', categoryId, name: category.name, list, to, left: false });
    entries.delete(categoryId);
    void store.remove(RECORD + categoryId).catch(() => {});
    if (category.sharedCategory.owner !== owner) say({ kind: 'category-gone', categoryId, name: category.name, reason });
    if (data?.length) void client.rpc('noticas_clear_category_notice', { p_category_id: categoryId }).then(() => {}, () => {});
    tell();
  }

  // A delete or a restore changes the list's row on the server first and the category's content second, and the
  // row is what decides: a list whose row is deleted belongs among the content's deleted lists, and one whose row is
  // not, among its lists. `settled` is the content brought to agree with the rows, or the same content when it does.
  /** @param {SharedCategoryContent} content @param {Map<string, ListRow>} rows @returns {SharedCategoryContent} */
  function settled(content, rows) {
    const gone = content.lists.filter(each => rows.get(each.id)?.deleted_at);
    const back = content.deleted.filter(each => isLive(rows.get(each.id)));
    if (!gone.length && !back.length) return content;
    return {
      ...content,
      lists: [...content.lists.filter(each => !gone.includes(each)), ...back.map(each => ({ ...each, at: now() }))],
      deleted: [...gone.map(each => ({ ...each, at: now() })), ...content.deleted.filter(each => !back.includes(each))],
    };
  }

  // Saves the content so. When the save doesn't get through, the change the server took stands all the same, and
  // whichever device looks at the category next saves it: no list is left on the server that the content places
  // nowhere.
  /** @param {string} categoryId */
  const agree = categoryId => ctx.commit(categoryId, content => settled(content, entries.get(categoryId)?.rows ?? new Map())).then(() => true, () => false);

  // What a list that was being added, or one the server has removed, leaves behind. An entry of the content that
  // the server has no list for is taken out by anyone's device, and a list on the server that the content doesn't
  // name is deleted by the owner's device: each only after this device itself has watched it so for five minutes,
  // whatever time another device wrote on it, so a wrong clock can't take out what is seconds old.
  /** @param {string} categoryId */
  function tidy(categoryId) {
    const entry = entries.get(categoryId);
    if (!entry?.content || !entry.rows) return;
    const { content: held, rows: listed } = entry;
    const named = new Set([...held.lists, ...held.deleted].map(each => each.id));
    // The lists this device is adding right now are its own to finish.
    const mine = new Set([...adding.keys()].map(listId => arriving.get(`${categoryId}:${listId}`)));
    const unmatched = new Set([...[...named].filter(id => !listed.has(id)), ...[...listed.keys()].filter(id => !named.has(id))].filter(id => !mine.has(id)));
    for (const name of [...stray.keys()]) if (name.startsWith(`${categoryId}:`) && !unmatched.has(name.slice(categoryId.length + 1))) stray.delete(name);
    const due = [];
    for (const id of unmatched) {
      const name = `${categoryId}:${id}`;
      if (!stray.has(name)) stray.set(name, now());
      else if (now() - (stray.get(name) ?? 0) >= STRAY_AFTER) due.push(id);
    }
    const gone = due.filter(id => named.has(id));
    if (gone.length) {
      void ctx.commit(categoryId, content => {
        const rows = entries.get(categoryId)?.rows;
        /** @param {SharedCategoryEntry} each */
        const out = each => gone.includes(each.id) && rows?.has(each.id) === false;
        return content.lists.some(out) || content.deleted.some(out)
          ? { ...content, lists: content.lists.filter(each => !out(each)), deleted: content.deleted.filter(each => !out(each)) } : content;
      }).catch(() => {});
    }
    if (entry.role !== 'owner' || !env.finishes) return;
    for (const id of due.filter(each => !named.has(each))) void removeStray(categoryId, id).catch(() => {});
  }

  // Deletes a list on the server that the category's content doesn't name, after one more look: nobody holds its key.
  /** @param {string} categoryId @param {string} sharedId */
  async function removeStray(categoryId, sharedId) {
    if (!await ctx.refresh(categoryId, { round: {} })) return;
    const entry = entries.get(categoryId);
    if (!entry?.content || !entry.rows?.has(sharedId) || [...entry.content.lists, ...entry.content.deleted].some(each => each.id === sharedId)) return;
    await ctx.ask(client.rpc('noticas_delete_category_list', { p_list_id: sharedId }));
    await ctx.purgeList(categoryId, sharedId);
    stray.delete(`${categoryId}:${sharedId}`);
  }

  // Everything this device does for a category after reading it: a delete or restore that stopped halfway, lists of
  // the person's own waiting to come in, lists still under an older key, and the owner's duties.
  /** @param {string} categoryId */
  function afterRefresh(categoryId) {
    const entry = entries.get(categoryId);
    const category = categoryOf(sync.workspace, categoryId);
    if (!entry || !category || busy.has(categoryId) || state.stopped) return;
    if (entry.content && entry.rows && settled(entry.content, entry.rows) !== entry.content) void agree(categoryId);
    if (entry.content && entry.rows && ctx.keysSettled(entry.content, entry) !== entry.content) {
      void ctx.commit(categoryId, content => ctx.keysSettled(content, entries.get(categoryId) ?? entry)).catch(() => {});
    }
    tidy(categoryId);
    // A list is brought in with its pictures, so only by a device that holds them: the command line leaves it to
    // the apps, as it does the sharing of a list.
    // A category that is being shared gets its lists from that job, and only once the server has taken the invite.
    if (beingShared(category)) {
      if (env.finishes && entry.role === 'owner' && !sharingNow.has(categoryId) && now() - (sharingTried.get(categoryId) ?? -Infinity) >= RETRY) {
        void ctx.finishSharing(categoryId).catch(() => {});
      }
    } else if (env.finishes) for (const list of category.lists) if (!isSharedList(list) && !adding.has(list.id)) void ctx.addList(categoryId, list.id).catch(() => {});
    for (const [listId, row] of entry.rows ?? []) if (row.epoch < entry.epoch) ctx.saveAgain(categoryId, listId);
    if (entry.role !== 'owner' || !env.rotates) return;
    // Every few minutes, the owner's record takes back anyone it lost.
    if (now() - (entry.recorded ?? -Infinity) >= RECORD_AGAIN) {
      entry.recorded = now();
      void ctx.completeRecord(categoryId).catch(() => {});
    }
    // Someone went or was marked for removal: the category is taken back when nobody else is left in it, and gets a new key otherwise.
    const removing = (category.sharedCategory?.members ?? []).filter(member => member.removing).map(member => member.id);
    const due = (entry.due || removing.length > 0) && now() - (entry.rotated ?? -Infinity) > RETRY;
    if (!due && now() - (entry.asked ?? -Infinity) <= ASK_AGAIN) return;
    entry.asked = now();
    if (due) entry.rotated = now();
    void ctx.settle(categoryId).then(taken => { if (!taken && due) return ctx.rotate(categoryId, removing); }).catch(() => {});
  }

  // ---- Checks, once a round, before the lists' ----

  /** @param {RoundContext | undefined} context */
  async function check(context) {
    if (state.stopped) return;
    for (const category of sharedCategories(sync.workspace)) {
      const categoryId = category.sharedCategoryId;
      if (busy.has(categoryId)) continue;
      try {
        if (!await ctx.refresh(categoryId, context, { useHead: true })) await lost(categoryId);
        else afterRefresh(categoryId);
      } catch (/** @type {Caught} */ error) {
        const entry = entries.get(categoryId);
        const permanent = Boolean(error?.code) || error?.name === 'OperationError'
          || error?.message?.includes('issued') || error?.message?.includes('newer Noticas')
          || error?.message?.includes('Unrecognized encrypted')
          || [ListGrantError, StaleListEpochError, InvalidSharedListError, NewerWorkspaceError].some(kind => error instanceof kind);
        if (entry && permanent && entry.status !== 'unavailable') {
          entry.status = 'unavailable';
          tell();
        }
      }
    }
    // A shared category its owner took back or deleted for everyone that is still on the server is deleted there,
    // by any of the owner's devices, once the workspace that says so has gone up.
    if (env.finishes && sync.syncedRevision) {
      for (const categoryId of unsharingIn(sync.workspace).keys()) {
        if (busy.has(categoryId) || unsharing.has(categoryId) || now() - (unshareTried.get(categoryId) ?? -Infinity) < RETRY) continue;
        void ctx.finishUnsharing(categoryId).catch(() => {});
      }
    }
    // A shared category that was being made for a category the workspace never came to point to is deleted there.
    if (env.finishes) {
      for (const category of sync.workspace.categories) {
        const note = isSharedCategory(category) ? null : beingShared(category);
        if (note && !busy.has(note.id) && now() - (note.at ?? 0) >= ABANDONED) void ctx.undoSharing(category.id).catch(() => {});
      }
    }
    // What this device kept of a category that is no longer on the board goes.
    for (const categoryId of [...entries.keys()]) {
      if (categoryOf(sync.workspace, categoryId) || busy.has(categoryId)) continue;
      entries.delete(categoryId);
      void store.remove(RECORD + categoryId).catch(() => {});
    }
    if (state.offerRound !== context?.round && now() - state.offersAsked > ASK_AGAIN) {
      state.offerRound = context?.round;
      state.offersAsked = now();
      void rebuild().catch(() => {});
    }
  }

  // A category this account is in that its workspace doesn't hold comes onto the board by itself: one of someone
  // else's, after the person said yes before the owner's device gave them the key, and one of this account's own
  // whose pointer the workspace lost.
  async function rebuild() {
    let data;
    const cached = state.membersCache;
    if (cached && now() - cached.at < 10_000) {
      try { data = await cached.promise; } catch { return; }
    } else {
      const promise = ctx.ask(
        client.from('noticas_category_members')
          .select('category_id,epoch,role,wrapped_key,signature,accepted_at,expires_at')
          .eq('user_id', owner),
      ).catch(error => {
        if (state.membersCache?.promise === promise) state.membersCache = null;
        throw error;
      });
      state.membersCache = { at: now(), promise };
      try { data = await promise; } catch { return; }
    }
    for (const row of data ?? []) {
      if (!row.accepted_at || busy.has(row.category_id) || categoryOf(sync.workspace, row.category_id)) continue;
      if (row.role === 'owner') await rebuildPointer(row).catch(() => {});
      else if (await store?.get(`accepted-category:${row.category_id}`).catch(() => null)) {
        await ctx.putOnBoard(row.category_id).then(() => store?.remove(`accepted-category:${row.category_id}`)).catch(() => {});
      }
    }
  }

  /**
   * A category this account owns that its workspace no longer points to, while it is still on the server for the
   * people in it: the pointer was lost. Without it the owner can't see the category, change who is in it or delete
   * it, and it counts toward the ones they may own. Once the workspace is as the cloud has it and the category has
   * been there a while, so that one another of the owner's devices is sharing has had time to arrive, the pointer
   * is made again: from the owner's own grant, which its own signing key signed, and with the people whose
   * grants it signed (provenPeople). Invites still waiting are named by nothing the owner signed, so they are
   * cancelled rather than trusted, and the owner, who is told, can invite those people again. The category goes at
   * the end of the board, and its lists come in as they do for anyone in it. A board that has no room for another
   * category waits until it has, and the owner is told once, by the category's name, that making room brings it back.
   * @param {{ category_id: string, epoch: number, wrapped_key: string, signature: string, accepted_at: string }} grant
   */
  async function rebuildPointer(grant) {
    const categoryId = grant.category_id;
    const since = new Date(grant.accepted_at).getTime();
    const full = () => sync.workspace.categories.length >= MAX_CATEGORIES;
    const waits = () => !env.rotates || state.stopped || !sync.inStep || busy.has(categoryId) || categoryOf(sync.workspace, categoryId)
      || accountedFor(sync.workspace, categoryId);
    if (waits() || !(now() - since >= ABANDONED) || (full() && toldNoRoom.has(categoryId))) return;
    busy.add(categoryId);
    try {
      const [row, keys] = await Promise.all([ctx.fetchRow(categoryId), accountKeys()]);
      if (!row || row.owner_id !== owner || row.epoch !== grant.epoch) return;
      const opened = await openCategoryGrant({
        privateKey: keys.privateKey, categoryId, ownerId: owner, ownerSigningKey: keys.signingPublicKey, recipientId: owner,
        recipientPublicKey: keys.publicKey, epoch: grant.epoch, role: 'owner', wrappedKey: grant.wrapped_key, signature: grant.signature,
      });
      const { content, generation } = await decryptSharedCategory(opened.key, { categoryId, revision: row.revision, epoch: row.epoch, ciphertext: row.ciphertext });
      const read = readSharedCategory(content);
      if (full()) {
        // Without this the owner would have a category they can't see and no way to know why.
        if (!toldNoRoom.has(categoryId)) say({ kind: 'category-restore-blocked', categoryId, name: read.name.slice(0, 100) });
        toldNoRoom.add(categoryId);
        return;
      }
      const members = await ctx.provenPeople(categoryId, row.epoch, new Set());
      const rows = await ctx.fetchRows(categoryId);
      busy.delete(categoryId);
      if (waits() || full()) return;
      busy.add(categoryId);
      const icon = isCategoryIcon(read.icon) ? read.icon : undefined;
      // `joined` says someone has been in it, so one that nobody else is in any more is taken back as the
      // owner's own, lists and all.
      const pin = { owner, signingKey: keys.signingPublicKey, epoch: row.epoch, members, joined: true };
      const entry = ctx.entryOf(categoryId);
      Object.assign(entry, { content: read, revision: row.revision, generation, epoch: row.epoch, key: opened.key, role: 'owner', rows, status: 'ready' });
      if (!edit(workspace => categoryOf(workspace, categoryId) || accountedFor(workspace, categoryId) || workspace.categories.length >= MAX_CATEGORIES ? workspace : {
        ...workspace,
        categories: [...workspace.categories, { id: uid(), name: read.name.slice(0, 100), ...(icon ? { icon } : {}), lists: [], sharedCategoryId: categoryId, sharedCategory: pin }],
      }) || !categoryOf(sync.workspace, categoryId)) {
        entries.delete(categoryId);
        return;
      }
      ctx.persist(categoryId);
      const waiting = await ctx.ask(client.from('noticas_category_invites').select('email').eq('category_id', categoryId)).catch(() => []);
      const cancelled = [];
      for (const invite of waiting ?? []) {
        if (await ctx.ask(client.rpc('noticas_cancel_category_invite', { p_category_id: categoryId, p_email: invite.email })).then(() => true, () => false)) cancelled.push(invite.email);
      }
      busy.delete(categoryId);
      toldNoRoom.delete(categoryId);
      reconcile(categoryId);
      say({ kind: 'category-restored', categoryId, name: read.name.slice(0, 100), cancelled });
    } finally {
      busy.delete(categoryId);
      tell();
    }
  }

  /**
   * Keeps shared categories in a workspace the board is about to save: a shared category leaves through Delete for
   * me or Delete for everyone, never by dropping off the workspace.
   * @param {Workspace} before
   * @param {Workspace} after
   * @returns {Workspace}
   */
  function saved(before, after) {
    let workspace = after;
    for (const was of sharedCategories(before)) {
      const categoryId = was.sharedCategoryId;
      const now_ = categoryOf(workspace, categoryId);
      if (!now_) workspace = { ...workspace, categories: [...workspace.categories, was] };
    }
    return workspace;
  }

  /**
   * Sends what a board saved here changed in its shared categories, once the workspace itself has been saved: a
   * rename, a new order of the lists, a list deleted, or a list of the person's own put into one.
   * @param {Workspace} before
   * @param {Workspace} after
   */
  function send(before, after) {
    for (const was of sharedCategories(before)) {
      const categoryId = was.sharedCategoryId;
      const now_ = categoryOf(after, categoryId);
      if (!now_) continue;
      // A list that came back from Recently deleted into a category shared since it was deleted is everyone's from
      // now on, which the person is told as they are for a move.
      for (const list of now_.lists) {
        if (isSharedList(list) || was.lists.some(each => each.id === list.id)) continue;
        if (before.trash.some(deleted => deleted.kind === 'list' && deleted.entity.id === list.id)) say({ kind: 'category-list-restored', categoryId, name: now_.name, list: list.name });
      }
      const entry = entries.get(categoryId);
      if (!entry?.content || busy.has(categoryId)) continue;
      const removed = pointersIn(was.lists).filter(list => !now_.lists.some(each => each.sharedId === list.sharedId)).map(list => list.sharedId);
      const order = pointersIn(now_.lists).map(list => list.sharedId);
      const renamed = now_.name !== was.name || (now_.icon ?? null) !== (was.icon ?? null);
      const reordered = !same(order, pointersIn(was.lists).map(list => list.sharedId).filter(id => !removed.includes(id)));
      for (const sharedId of removed) void ctx.deleteList(categoryId, sharedId).catch(error => ctx.failed(categoryId, error));
      if (renamed || reordered) {
        // Only what this save changed: changes go one after another, so the later of two stands.
        void ctx.commit(categoryId, content => {
          const ids = new Set(order);
          const placed = order.flatMap(id => content.lists.find(each => each.id === id) ?? []);
          const rest = content.lists.filter(each => !ids.has(each.id));
          return {
            ...content, ...(renamed ? { name: now_.name, icon: now_.icon ?? null } : {}), ...(reordered ? { lists: [...placed, ...rest] } : {}),
          };
        }).catch(error => ctx.failed(categoryId, error));
      }
      if (env.finishes && !beingShared(now_)) for (const list of now_.lists) if (!isSharedList(list) && !adding.has(list.id)) void ctx.addList(categoryId, list.id).catch(error => ctx.failed(categoryId, error));
    }
  }

  return { setAside, toldAside, reconcile, rescueOffBoard, agree, check, saved, send };
}
