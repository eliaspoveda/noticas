import { isSharedCategory, isSharedList, uid } from '../model.js';
import { knownOwnerSigningKey as findOwnerSigningKey } from '../shared-common.js';
import { newSharedCategory, readSharedCategory, SHARED_CATEGORY_LIMITS } from '../shared-category.js';
import { sharedListFits } from '../shared-list.js';
import {
  decryptSharedCategory, encryptSharedCategory, encryptSharedList, exportListKey, makeCategoryGrant, newListKey, openCategoryGrant,
} from '../shared-list-crypto.js';
import { isAccountPublicKey } from '../workspace-crypto.js';
import {
  ABANDONED, beingShared, categoryListId, categoryOf, changeCategory, changePins, inviteId, isCategoryIcon,
  MAX_CATEGORIES, noteOf, same, withoutSharing,
} from './helpers.js';

/**
 * @import { Caught } from '../loose-types.js'
 * @import { Item, SharedCategoryPin, SharedListContent } from '../model.js'
 * @import { Person, Row } from '../shared-lists/state.js'
 * @import { CategoryEntry, CategoryOffer, SharedCategory } from './state.js'
 */

/**
 * Sharing a category, resuming/undoing interrupted shares, inviting/removing members, and incoming category offers.
 * @param {import('./state.js').SharedCategoriesContext} ctx
 * @returns {import('./state.js').SharedCategoryInvitesMethods}
 */
export function createCategoryInvites(ctx) {
  const { env, coordinator, state } = ctx;
  const { sync, client, owner, store, accountKeys, now } = env;
  /** @param {string} categoryId */
  const acceptedCategoryKey = categoryId => `accepted-category:${categoryId}`;
  /** @param {string} ownerId */
  const knownOwnerSigningKey = ownerId => findOwnerSigningKey(sync.workspace, ownerId);
  const { edit, say, openList, carry, contentOf, ownReminders, error: makeError } = coordinator;
  const { entries, busy, arriving, sharingNow, sharingTried } = state;

  /**
   * Shares a category of the person's own: an empty shared category is made, the person invited first, and then
   * its lists are brought in one at a time. A category that holds a list shared on its own can't be shared.
   * @param {string} categoryId the workspace category's ID
   * @param {{ email: string } | undefined} invitee
   */
  async function share(categoryId, invitee) {
    const category = sync.workspace.categories.find(each => each.id === categoryId);
    if (!category) throw makeError('missing');
    if (isSharedCategory(category)) {
      const { sharedCategoryId } = /** @type {SharedCategory} */ (category);
      // Sharing it that is under way, here or picked up from another device, is let through first.
      if (beingShared(category)) await finishSharing(sharedCategoryId, true);
      if (invitee && !ctx.pinsOf(sharedCategoryId)?.members?.some(member => member.email === String(invitee.email).trim().toLowerCase())) {
        await invite(sharedCategoryId, invitee.email);
      }
      return sharedCategoryId;
    }
    if (category.lists.some(isSharedList) || category.lists.some(list => list.sharing)) throw makeError('has-shared');
    if (category.lists.some(list => !sharedListFits(contentOf(list)))) throw makeError('too-large');
    // A shared category this one was, still to be deleted on the server, or one that was being made for it and
    // never came to be, goes first.
    const unshared = noteOf(category);
    if (unshared) await ctx.finishUnsharing(unshared.id);
    else if (beingShared(category)) await undoSharing(categoryId);
    let keys;
    try { keys = await accountKeys(); } catch (error) { throw makeError('offline', error); }
    const sharedCategoryId = uid();
    const address = invitee ? String(invitee.email).trim().toLowerCase() : null;
    busy.add(sharedCategoryId);
    try {
      // The workspace notes what is being done first, so a device that stops in the middle leaves nothing on the
      // server that nothing points to.
      const note = { id: sharedCategoryId, at: now(), ...(address ? { invite: address } : {}) };
      if (!edit(workspace => ({
        ...workspace, categories: workspace.categories.map(each => each.id === categoryId && !each.sharing && !isSharedCategory(each) ? { ...each, sharing: note } : each),
      }))) throw makeError('not-saved');
      const forget = () => edit(workspace => ({
        ...workspace, categories: workspace.categories.map(each => each.id === categoryId && each.sharing?.id === sharedCategoryId && !isSharedCategory(each) ? withoutSharing(each) : each),
      }));
      const { key } = await newListKey();
      const grant = await makeCategoryGrant({
        categoryKey: key, categoryId: sharedCategoryId, epoch: 1, ownerId: owner, signingKey: keys.signingKey, recipientId: owner,
        recipientPublicKey: keys.publicKey, role: 'owner',
      });
      // The category is made with no lists in it.
      const content = newSharedCategory({ name: category.name, icon: category.icon ?? null }, now());
      const revision = uid();
      try {
        await ctx.ask(client.rpc('noticas_create_shared_category', {
          p_id: sharedCategoryId, p_revision: revision,
          p_ciphertext: await encryptSharedCategory(key, { categoryId: sharedCategoryId, revision, generation: 1, epoch: 1 }, content),
          p_wrapped_key: grant.wrappedKey, p_signature: grant.signature,
        }));
      } catch (/** @type {Caught} */ error) {
        // An answer that was lost may have made it. The note stays then, for it to be looked for later.
        if (error?.code !== 'offline') forget();
        throw error;
      }
      const pin = { owner, signingKey: keys.signingPublicKey, epoch: 1, members: [] };
      if (!edit(workspace => ({
        ...workspace, categories: workspace.categories.map(each => each.id === categoryId ? { ...each, sharedCategoryId, sharedCategory: pin } : each),
      }))) {
        const gone = await client.rpc('noticas_delete_shared_category', { p_id: sharedCategoryId }).then(answer => !answer.error, () => false);
        if (gone) forget();
        throw makeError('not-saved');
      }
      const entry = ctx.entryOf(sharedCategoryId);
      Object.assign(entry, { content, revision, generation: 1, epoch: 1, key, role: 'owner', rows: new Map(), status: 'ready' });
      ctx.persist(sharedCategoryId);
    } finally {
      busy.delete(sharedCategoryId);
    }
    await finishSharing(sharedCategoryId, true);
    return sharedCategoryId;
  }

  /**
   * Carries on with sharing a category that carries the note: has the server take the invite, brings the lists
   * in one at a time, and stores the person's grant after the last one, so they are offered the category whole.
   * `here` says the person is sharing it on this device now. Without it, a share whose invite the server never
   * took is undone once its note has stood a while: nobody else is in it, so only the empty category goes and every
   * list is where it was. Resolves with the category's ID, or with null when it was undone or is left for later.
   * @param {string} categoryId
   * @returns {Promise<string | null>}
   */
  function finishSharing(categoryId, here = false) {
    const running = sharingNow.get(categoryId);
    if (running) return running;
    const work = (async () => {
      const noted = () => beingShared(categoryOf(sync.workspace, categoryId));
      const first = noted();
      if (!first) return categoryId;
      sharingTried.set(categoryId, now());
      const forget = () => edit(workspace => changeCategory(workspace, categoryId, category => beingShared(category) ? withoutSharing(category) : category));
      const bringIn = async () => {
        if (!noted()?.taken && !edit(workspace => changeCategory(workspace, categoryId, category => category.sharing && beingShared(category) ? { ...category, sharing: { ...category.sharing, taken: true } } : category))) {
          throw makeError('not-saved');
        }
        const ownLists = (categoryOf(sync.workspace, categoryId)?.lists ?? []).filter(list => !isSharedList(list));
        if (!ownLists.length) return;
        if (ownLists.length === 1) {
          try { await ctx.addList(categoryId, ownLists[0].id); } catch (/** @type {Caught} */ error) { if (error?.code !== 'too-large') throw error; }
          return;
        }
        const entry = ctx.entryOf(categoryId);
        const candidates = [];
        for (const list of ownLists) {
          const content = contentOf(list);
          // A list that has grown too large since the dialog checked stays the person's own, and the rest go in.
          if (!sharedListFits(content)) continue;
          candidates.push({ list, content });
        }
        if (!candidates.length) return;
        const prepared = await Promise.all(candidates.map(async ({ list, content }) => {
          const sharedId = await categoryListId(categoryId, list.id);
          const fresh = await exportListKey((await newListKey()).key);
          return { listId: list.id, tasks: list.tasks, content, sharedId, fresh };
        }));
        /** @type {Set<string>} */
        const deferred = new Set();
        /** @type {Set<string>} */
        const batchIds = new Set();
        for (const item of prepared) arriving.set(`${categoryId}:${item.listId}`, item.sharedId);
        try {
          // Persist all new list keys in a single category commit before creating any list rows.
          await ctx.commit(categoryId, current => {
            const existingIds = new Set([...current.lists, ...current.deleted].map(each => each.id));
            const nextLists = [...current.lists];
            for (const item of prepared) {
              const row = entry.rows?.get(item.sharedId);
              if (existingIds.has(item.sharedId) || row) {
                deferred.add(item.listId);
                continue;
              }
              if (nextLists.length >= SHARED_CATEGORY_LIMITS.lists) {
                deferred.add(item.listId);
                continue;
              }
              nextLists.push({ id: item.sharedId, at: now(), keys: { [entry.epoch]: item.fresh } });
              existingIds.add(item.sharedId);
              batchIds.add(item.listId);
            }
            return nextLists.length === current.lists.length ? current : { ...current, lists: nextLists };
          });
          const ready = prepared.filter(item => batchIds.has(item.listId));
          /** @type {(typeof prepared[number] & { seeded: { content: SharedListContent, revision: string, generation: number } })[]} */
          const created = [];
          const concurrency = 6;
          let nextIdx = 0;
          async function createWorker() {
            while (nextIdx < ready.length) {
              const item = ready[nextIdx++];
              const key = await ctx.listKey(categoryId, item.sharedId, entry.epoch);
              if (!key) { deferred.add(item.listId); continue; }
              const revision = uid();
              try {
                await ctx.ask(client.rpc('noticas_create_category_list', {
                  p_category_id: categoryId, p_list_id: item.sharedId, p_revision: revision, p_epoch: entry.epoch,
                  p_ciphertext: await encryptSharedList(key.key, { listId: item.sharedId, revision, generation: 1, epoch: entry.epoch }, item.content),
                }));
              } catch (/** @type {Caught} */ createError) {
                if (createError?.code === 'already') {
                  deferred.add(item.listId);
                  continue;
                }
                throw createError;
              }
              const seeded = { content: item.content, revision, generation: 1 };
              entry.rows?.set(item.sharedId, { epoch: entry.epoch, revision, deleted_at: null });
              ctx.keyOpened(categoryId, item.sharedId, entry.epoch, key.key, revision);
              if (env.images) await env.images.copy(item.tasks, item.sharedId);
              created.push({ ...item, seeded });
            }
          }
          await Promise.all(Array.from({ length: Math.min(concurrency, ready.length) }, createWorker));
          if (created.length) {
            const byListId = new Map(created.map(item => [item.listId, item]));
            const pin = /** @type {SharedCategoryPin} */ (ctx.pinsOf(categoryId));
            /** @type {Map<string, Item[]>} */
            const latestTasks = new Map();
            if (!edit(workspace => changeCategory(workspace, categoryId, category => ({
              ...category,
              lists: category.lists.map(each => {
                const item = !isSharedList(each) ? byListId.get(each.id) : null;
                if (!item) return each;
                const { tasks, ...rest } = each;
                latestTasks.set(item.listId, tasks);
                const reminders = ownReminders(tasks);
                return {
                  ...rest, tasks: [], sharedId: item.sharedId,
                  shared: { owner: pin.owner, signingKey: pin.signingKey, epoch: 1, category: categoryId },
                  ...(Object.keys(reminders).length ? { reminders } : {}),
                };
              }),
            })))) throw makeError('not-saved');
            for (const item of created) {
              const opened = openList(item.sharedId);
              opened.container.seed(item.seeded);
              const currentTasks = latestTasks.get(item.listId);
              if (currentTasks && !same(currentTasks, item.tasks)) carry(item.sharedId, item.tasks, currentTasks);
            }
            ctx.reconcile(categoryId);
          }
        } finally {
          for (const item of prepared) arriving.delete(`${categoryId}:${item.listId}`);
        }
        // Handle any lists that collided or need individual fallback (e.g. already on server, soft-deleted, full).
        for (const list of ownLists) {
          if (!deferred.has(list.id) || isSharedList(list)) continue;
          try { await ctx.addList(categoryId, list.id); } catch (/** @type {Caught} */ error) { if (error?.code !== 'too-large') throw error; }
        }
      };
      if (!first.invite) {
        await bringIn();
        forget();
        return categoryId;
      }
      if (!first.taken && !here) {
        // A note this young may be another of the person's devices still at it.
        if (now() - (first.at ?? 0) >= ABANDONED) await ctx.takeBack(categoryId);
        return null;
      }
      try {
        await invite(categoryId, first.invite, bringIn);
      } catch (/** @type {Caught} */ error) {
        if (error?.code !== 'already') {
          // Nobody else is in it, so it isn't left shared with no one.
          if (!noted()?.taken) await ctx.takeBack(categoryId).catch(() => {});
          throw error;
        }
      }
      forget();
      sharingTried.delete(categoryId);
      return categoryId;
    })().finally(() => { sharingNow.delete(categoryId); });
    sharingNow.set(categoryId, work);
    return work;
  }

  // A category of the person's own that notes a shared category was being made for it, which the workspace never
  // came to point to: that shared category is deleted from the server if it is there, and the note goes.
  /** @param {string} ownId */
  async function undoSharing(ownId) {
    const note = beingShared(sync.workspace.categories.find(category => category.id === ownId && !isSharedCategory(category)));
    if (!note || busy.has(note.id)) return false;
    busy.add(note.id);
    try {
      await ctx.deleteOnServer(note.id);
      return edit(workspace => ({
        ...workspace, categories: workspace.categories.map(category => category.id === ownId && category.sharing?.id === note.id && !isSharedCategory(category) ? withoutSharing(category) : category),
      }));
    } finally { busy.delete(note.id); }
  }

  /**
   * What stands in the way of sharing a category of the person's own, for the dialog to say before anything
   * changes: `tooLarge`, the names of its lists that are too large for a shared list. `categoryId` is the
   * workspace's ID of the category.
   * @param {string} categoryId
   */
  function shareCheck(categoryId) {
    const category = sync.workspace.categories.find(each => each.id === categoryId);
    return { tooLarge: (category?.lists ?? []).filter(list => !isSharedList(list) && !sharedListFits(contentOf(list))).map(list => list.name) };
  }

  /**
   * Invites someone to a shared category this account owns. Says 'pending' for an address that has no account
   * yet: the grant is made once someone signs up with it and says yes. `lists`, for a category that is being
   * shared, brings its lists in once the server has taken the invite, before the person's grant is stored.
   * @param {string} categoryId
   * @param {string} email
   * @param {(() => Promise<void>) | null} [lists]
   * @returns {Promise<'pending' | 'already' | undefined>}
   */
  async function invite(categoryId, email, lists = null) {
    const pin = ctx.owned(categoryId);
    const address = String(email).trim().toLowerCase();
    const record = pin.members ?? [];
    let found;
    try {
      [found] = await ctx.ask(client.rpc('noticas_invite_to_category', { p_category_id: categoryId, p_email: address })) ?? [];
    } catch (error) {
      if (/** @type {Caught} */ (error).code === 'already' && record.some(member => member.email === address)) return 'already';
      throw error;
    }
    const waited = record.some(each => each.pending && each.email === address);
    const cancel = () => waited ? Promise.resolve()
      : client.rpc('noticas_cancel_category_invite', { p_category_id: categoryId, p_email: address }).then(() => {}, () => {});
    if (!found?.user_id || !isAccountPublicKey(found.public_key)) {
      if (!record.some(member => member.email === address)
        && !ctx.keepMembers(categoryId, members => [...members.filter(each => each.email !== address), { id: inviteId(address), email: address, pending: now() }])) {
        await cancel();
        throw makeError('not-saved');
      }
      if (lists) await lists();
      return 'pending';
    }
    const known = [
      ...sync.workspace.categories.flatMap(category => [
        ...(category.sharedCategory?.members ?? []),
        ...category.lists.flatMap(list => list.shared?.members ?? []),
      ]),
      ...record,
    ].find(member => !member.pending && (member.id === found.user_id || member.email === address));
    if (known && known.publicKey !== found.public_key) {
      await cancel();
      throw makeError('key-changed');
    }
    const member = { id: found.user_id, email: address, publicKey: found.public_key };
    // The server has taken the invite. A category that is being shared gets its lists now, before the grant that
    // lets the person open it.
    if (lists) await lists();
    let grant, entry;
    try {
      if (!await ctx.refresh(categoryId, { round: {} })) throw makeError('closed');
      entry = /** @type {CategoryEntry} */ (entries.get(categoryId));
      const keys = await accountKeys();
      grant = await makeCategoryGrant({
        categoryKey: /** @type {CryptoKey} */ (entry.key), categoryId, epoch: entry.epoch, ownerId: owner, signingKey: keys.signingKey, recipientId: member.id,
        recipientPublicKey: member.publicKey, role: 'editor',
      });
    } catch (error) {
      await cancel();
      throw error;
    }
    const previous = (ctx.pinsOf(categoryId)?.members ?? record).find(each => each.id === member.id || each.email === address);
    if (!ctx.keepMembers(categoryId, members => [...members.filter(each => each.id !== member.id && each.email !== address), member])) {
      await cancel();
      throw makeError('not-saved');
    }
    edit(workspace => changePins(workspace, categoryId, pins => pins.joined ? pins : { ...pins, joined: true }));
    try {
      await ctx.ask(client.rpc('noticas_add_category_member', {
        p_category_id: categoryId, p_user_id: member.id, p_epoch: entry.epoch, p_wrapped_key: grant.wrappedKey, p_signature: grant.signature,
      }));
    } catch (failure) {
      const error = /** @type {Caught} */ (failure);
      if (error?.code === 'offline') {
        // The request may have reached the server. The record is undone only on a clear answer that the grant
        // is not there: a person who holds a grant is never left out of the owner's record.
        let rows;
        try { rows = await ctx.ask(client.from('noticas_category_members').select('user_id').eq('category_id', categoryId).eq('user_id', member.id)); } catch { throw error; }
        if (rows?.length) return undefined;
      }
      ctx.keepMembers(categoryId, members => [...members.filter(each => each.id !== member.id), ...(previous ? [previous] : [])]);
      await cancel();
      throw error;
    }
    return undefined;
  }

  // The owner's device carries on with invites that wait for an account, drops from its record the people who
  // left, and takes the category back once nobody else is in it.
  /** @param {string} categoryId @returns {Promise<boolean>} */
  async function settle(categoryId) {
    const pin = ctx.pinsOf(categoryId);
    if (!pin || pin.owner !== owner) return false;
    const [rows, invites] = await Promise.all([
      ctx.ask(client.from('noticas_category_members').select('user_id,accepted_at').eq('category_id', categoryId)),
      ctx.ask(client.from('noticas_category_invites').select('email,accepted_by,expires_at').eq('category_id', categoryId)),
    ]);
    const open = new Set((invites ?? []).filter((/** @type {Row} */ row) => Date.parse(row.expires_at) > now() || row.expires_at > now()).map((/** @type {Row} */ row) => row.email));
    const onServer = new Set((rows ?? []).map((/** @type {Row} */ row) => row.user_id));
    const record = pin.members ?? [];
    const stays = record.filter(member => member.pending ? open.has(member.email) : onServer.has(member.id));
    if (stays.length !== record.length) ctx.keepMembers(categoryId, () => stays);
    for (const member of stays.filter(each => each.pending)) {
      try { await invite(categoryId, member.email); } catch { /* Asked again later. */ }
    }
    const others = (rows ?? []).filter((/** @type {Row} */ row) => row.user_id !== owner).length + open.size;
    if (pin.joined && !others && !stays.length) return ctx.takeBack(categoryId);
    return false;
  }

  /**
   * The people in a shared category, for anyone in it: the owner sees everyone it was shared with.
   * @param {string} categoryId
   * @returns {Promise<Person[]>}
   */
  async function people(categoryId) {
    const pin = ctx.pinsOf(categoryId);
    if (!pin) throw makeError('missing');
    const named = new Map((await ctx.ask(client.rpc('noticas_category_names', { p_category_id: categoryId })) ?? []).map((/** @type {Row} */ row) => [row.user_id, row.name]));
    if (pin.owner !== owner) {
      const email = await ctx.ask(client.rpc('noticas_category_owner_email', { p_category_id: categoryId })).catch(() => null);
      return [{ id: pin.owner, email: email ?? '', state: 'owner', ...(named.get(pin.owner) ? { name: named.get(pin.owner) } : {}) }];
    }
    /** @type {Row[] | null} */
    let rows = null;
    try { rows = await ctx.ask(client.from('noticas_category_members').select('user_id,accepted_at').eq('category_id', categoryId)); } catch { /* Shown without it. */ }
    return (pin.members ?? []).map(({ id, email, pending }) => {
      const row = rows?.find(each => each.user_id === id);
      const state = pending ? 'pending' : !rows ? 'unknown' : !row ? 'missing' : row.accepted_at ? 'accepted' : 'invited';
      return { id, email, role: 'editor', state, ...(named.get(id) ? { name: named.get(id) } : {}) };
    });
  }

  /**
   * Takes someone out of a shared category: an invite is cancelled, and anyone given the key is removed with a change of key.
   * @param {string} categoryId
   * @param {string} memberId
   */
  async function remove(categoryId, memberId) {
    let pin = ctx.owned(categoryId);
    let member = (pin.members ?? []).find(each => each.id === memberId);
    if (!member) return;
    if (member.pending) {
      // Wait for any in-flight invite settlement so an invite that just became an active grant is rotated out.
      await settle(categoryId).catch(() => {});
      pin = ctx.owned(categoryId);
      const { email } = member;
      const updated = (pin.members ?? []).find(each => each.id === memberId || each.email === email);
      if (!updated) return;
      if (updated.pending) {
        await ctx.ask(client.rpc('noticas_cancel_category_invite', { p_category_id: categoryId, p_email: updated.email }));
        ctx.keepMembers(categoryId, members => members.filter(each => each.id !== updated.id));
        return;
      }
      member = updated;
    }
    // Complete any missing record entries before marking removing (which dirties sync.inStep).
    await ctx.completeRecord(categoryId).catch(() => {});
    // Persist removal intent before rotating so interrupted/offline revocations are retried across syncs.
    const { id } = member;
    ctx.keepMembers(categoryId, members => members.map(each => each.id === id ? { ...each, removing: now() } : each));
    await ctx.rotate(categoryId, [id]);
  }

  // What someone invited sees of a category before they answer: its name and how many lists it holds, read with
  // the grant its owner made them. Looking pins nothing and answers nothing.
  /** @param {string} categoryId */
  async function glimpse(categoryId) {
    const row = await ctx.fetchRow(categoryId);
    if (!row) return null;
    const signingKey = await ctx.ask(client.rpc('noticas_category_owner_signing_key', { p_category_id: categoryId }));
    const { data: grant } = await client.from('noticas_category_members').select('epoch,role,wrapped_key,signature').eq('category_id', categoryId).eq('user_id', owner).maybeSingle();
    if (typeof signingKey !== 'string' || !grant || grant.epoch !== row.epoch) return null;
    const pinnedSigningKey = knownOwnerSigningKey(row.owner_id);
    if (pinnedSigningKey && pinnedSigningKey !== signingKey) return null;
    const account = await accountKeys();
    const opened = await openCategoryGrant({
      privateKey: account.privateKey, categoryId, ownerId: row.owner_id, ownerSigningKey: signingKey, recipientId: owner,
      recipientPublicKey: account.publicKey, epoch: grant.epoch, role: grant.role, wrappedKey: grant.wrapped_key, signature: grant.signature,
    });
    const { content } = await decryptSharedCategory(opened.key, { categoryId, revision: row.revision, epoch: row.epoch, ciphertext: row.ciphertext });
    const read = readSharedCategory(content);
    return { fromId: row.owner_id, name: read.name.slice(0, 100), lists: read.lists.length };
  }

  function fetchOwnMembers(allowCached = false) {
    const cached = state.membersCache;
    if (allowCached && cached && now() - cached.at < 5_000) return cached.promise;
    const promise = ctx.ask(
      client.from('noticas_category_members')
        .select('category_id,epoch,role,wrapped_key,signature,accepted_at,expires_at')
        .eq('user_id', owner),
    ).catch(error => {
      if (state.membersCache?.promise === promise) state.membersCache = null;
      throw error;
    });
    state.membersCache = { at: now(), promise };
    return promise;
  }

  /**
   * The categories this account is invited to: each with who invited them and, once they hold its key, its name
   * and how many lists it holds (`name`, `lists`).
   * `waiting` says the person said yes and waits for the owner's device to give them the key.
   * @param {{ allowCached?: boolean }} [options]
   */
  async function offers({ allowCached = false } = {}) {
    const [grants, invites] = await Promise.all([
      fetchOwnMembers(allowCached),
      ctx.ask(client.from('noticas_category_invites').select('category_id,invited_by,accepted_by,expires_at')),
    ]);
    /** @type {CategoryOffer[]} */
    const found = [];
    /** @param {string} categoryId @returns {Promise<Map<string, string>>} */
    const categoryNames = async categoryId => {
      const rows = await ctx.ask(client.rpc('noticas_category_names', { p_category_id: categoryId })).catch(() => null);
      return new Map((rows ?? []).map((/** @type {Row} */ r) => [r.user_id, r.name ?? '']));
    };
    for (const row of grants ?? []) {
      if (row.role === 'owner' || categoryOf(sync.workspace, row.category_id)) continue;
      // Wait for the workspace to catch up before re-offering an already-accepted category on a new device.
      if (row.accepted_at && (!sync.inStep || await store?.get(acceptedCategoryKey(row.category_id)).catch(() => null))) continue;
      const [from, seen, named] = await Promise.all([
        ctx.ask(client.rpc('noticas_category_owner_email', { p_category_id: row.category_id })).catch(() => null),
        glimpse(row.category_id).catch(() => null),
        categoryNames(row.category_id),
      ]);
      if (!seen) continue;
      found.push({ categoryId: row.category_id, from: from ?? '', fromName: named.get(seen.fromId) ?? '', granted: true, ...seen });
    }
    for (const row of invites ?? []) {
      if (row.invited_by === owner || categoryOf(sync.workspace, row.category_id) || found.some(each => each.categoryId === row.category_id)) continue;
      const [from, named] = await Promise.all([
        ctx.ask(client.rpc('noticas_category_invite_sender', { p_category_id: row.category_id })).catch(() => null),
        categoryNames(row.category_id),
      ]);
      found.push({ categoryId: row.category_id, fromId: row.invited_by, from: from ?? '', fromName: named.get(row.invited_by) ?? '', granted: false, waiting: row.accepted_by === owner });
    }
    return found;
  }

  /**
   * Says yes to an invite to a category. Resolves 'added' once it is on the board, and 'waiting' until the owner's device gives the key.
   * @param {CategoryOffer} offer
   * @returns {Promise<'added' | 'waiting'>}
   */
  async function accept(offer) {
    // A board that has no room for another category is found out before the server is told yes, so the invite
    // stays open and the person is told why.
    if (!categoryOf(sync.workspace, offer.categoryId) && sync.workspace.categories.length >= MAX_CATEGORIES) throw makeError('categories-full');
    await ctx.ask(client.rpc('noticas_respond_to_category_invite', { p_category_id: offer.categoryId, p_accept: true }));
    const { data } = await client.from('noticas_category_members').select('category_id').eq('category_id', offer.categoryId).eq('user_id', owner).maybeSingle()
      .then(answer => answer, () => ({ data: null }));
    if (!data) {
      await store?.put(acceptedCategoryKey(offer.categoryId), { at: now() }, null).catch(() => {});
      return 'waiting';
    }
    // The answer says that the category is on the board, so no notice says it again.
    await putOnBoard(offer.categoryId, false);
    void store?.remove(acceptedCategoryKey(offer.categoryId)).catch(() => {});
    return 'added';
  }

  /** @param {CategoryOffer} offer */
  async function decline(offer) {
    await ctx.ask(client.rpc('noticas_respond_to_category_invite', { p_category_id: offer.categoryId, p_accept: false }));
  }

  // Puts a category this account holds a grant for on its board: its owner and signing key are pinned now, and
  // every later grant is checked against them. `told` is whether a notice says it came, as when it comes by itself.
  /** @param {string} categoryId */
  async function putOnBoard(categoryId, told = true) {
    if (categoryOf(sync.workspace, categoryId) || busy.has(categoryId)) return;
    if (sync.workspace.categories.length >= MAX_CATEGORIES) throw makeError('categories-full');
    busy.add(categoryId);
    try {
      const row = await ctx.fetchRow(categoryId);
      if (!row) throw makeError('closed');
      const signingKey = await ctx.ask(client.rpc('noticas_category_owner_signing_key', { p_category_id: categoryId }));
      if (typeof signingKey !== 'string') throw makeError('closed');
      const pinnedSigningKey = knownOwnerSigningKey(row.owner_id);
      if (pinnedSigningKey && pinnedSigningKey !== signingKey) throw makeError('key-changed');
      const pin = { owner: row.owner_id, signingKey, epoch: 1 };
      const opened = await ctx.openGrant(categoryId, row.epoch, pin, { round: {} });
      if (!opened) throw makeError('closed');
      const { content, generation } = await decryptSharedCategory(opened.key, { categoryId, revision: row.revision, epoch: row.epoch, ciphertext: row.ciphertext });
      const read = readSharedCategory(content);
      const entry = ctx.entryOf(categoryId);
      Object.assign(entry, { content: read, revision: row.revision, generation, epoch: row.epoch, key: opened.key, role: opened.role, rows: await ctx.fetchRows(categoryId), status: 'ready' });
      const icon = isCategoryIcon(read.icon) ? read.icon : undefined;
      if (!edit(workspace => categoryOf(workspace, categoryId) ? workspace : {
        ...workspace,
        categories: [...workspace.categories, { id: uid(), name: read.name.slice(0, 100), ...(icon ? { icon } : {}), lists: [], sharedCategoryId: categoryId, sharedCategory: { ...pin, epoch: row.epoch } }],
      })) throw makeError('not-saved');
      ctx.persist(categoryId);
    } finally {
      busy.delete(categoryId);
    }
    ctx.reconcile(categoryId);
    if (told) say({ kind: 'category-added', categoryId, name: categoryOf(sync.workspace, categoryId)?.name ?? '' });
  }

  return { share, finishSharing, undoSharing, shareCheck, invite, settle, people, remove, offers, accept, decline, putOnBoard };
}
