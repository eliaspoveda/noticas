import { fitWorkspaceLimits, inSharedCategory, isSharedList, stampVersion, uid, validateState } from '../model.js';
import { knownOwnerSigningKey as findOwnerSigningKey } from '../shared-common.js';
import { categoryListId } from '../shared-categories/helpers.js';
import { readSharedList, sharedListFits } from '../shared-list.js';
import { decryptSharedList, encryptSharedList, makeListGrant, newListKey, openListGrant } from '../shared-list-crypto.js';
import { accountName, isAccountPublicKey } from '../workspace-crypto.js';
import {
  ABANDONED, ADOPT_AFTER, ASK_AGAIN, changeList, changeListById, changePinned, deletingIn,
  EMAIL_WAIT, holderOf, inviteId, listOfOwn, listsOf, MAX_LISTS_PER_CATEGORY, ms, oldestDeletedFirst, ownDeletions, ownReminders, renamedContent,
  pinnedOf, pointerOf, same, SharedListError, sharedListError, takenBack,
  trashSharedList, withoutDeleting, withoutReminder,
} from './helpers.js';

/**
 * @import { Caught, Answer } from '../loose-types.js'
 * @import { Item, List, PinnedMember, SharedDeletion, SharedListPin, Workspace } from '../model.js'
 * @import { ListOffer, Person, Pointer, Row } from './state.js'
 */

/**
 * Sharing a list, resuming interrupted shares, inviting by email/account, listing/removing members,
 * leaving/unsharing/taking back/deleting for everyone, and incoming invites/pointer rebuild.
 * @param {import('./state.js').SharedListsContext} ctx
 * @returns {import('./state.js').SharedListsInviteMethods}
 */
export function createSharedListsInvites(ctx) {
  const { config, state } = ctx;
  const { sync, client, owner, store, accountKeys, now, online, images, rotates } = config;
  /** @param {string} sharedId */
  const acceptedListKey = sharedId => `accepted-list:${sharedId}`;
  /** @param {string} ownerId */
  const knownOwnerSigningKey = ownerId => findOwnerSigningKey(sync.workspace, ownerId);
  const {
    lists, held, awaited, sharing, emailsAsked, noticesAsked, settling, rotating,
    takingBack, deleting, deleteTried,
  } = state;
  // The lists being moved into a shared category right now.
  const movingIn = new Set();

  // The list in the workspace that stands for a shared list this account owns.
  /** @param {string} sharedId @returns {List} */
  const owned = sharedId => {
    const holder = holderOf(sync.workspace, sharedId);
    if (!holder || pinnedOf(holder).owner !== owner) throw new SharedListError('not-owner');
    return holder;
  };

  /** @param {PromiseLike<Answer>} request @returns {Promise<Answer['data']>} */
  const ask = async request => {
    let answer;
    try { answer = await request; } catch (error) { throw sharedListError(error); }
    if (answer.error) throw sharedListError(answer.error);
    return answer.data;
  };

  /**
   * Shares a list of the workspace: its items move into a new shared list, and the list stays where it is as a
   * pointer to it. Returns the shared list's ID. A list that is shared already is left as it is.
   *
   * With `invitee`, the list is shared in order to invite that person, and becomes a shared list only once the
   * invite has gone through: when it can't, as for an address nobody uses Noticas with, the shared list that was
   * made for it is deleted again and the person's list is as it was, with its items.
   * @param {string} listId
   * @param {{ email: string, role?: string }} [invitee]
   */
  async function share(listId, invitee) {
    // Sharing this list that is under way, as when the app finishes what was interrupted, is let through first.
    await sharing.get(listId)?.catch(() => {});
    const list = listsOf(sync.workspace).find(each => each.id === listId);
    if (!list) throw new SharedListError('missing');
    if (isSharedList(list)) {
      const { sharedId } = /** @type {Pointer} */ (list);
      if (invitee) await invite(sharedId, invitee.email, invitee.role);
      return sharedId;
    }
    if (!list.sharing) {
      // Said before anything changes: a list too large to be shared stays as it is.
      if (!sharedListFits(ctx.contentOf(list))) throw new SharedListError('too-large');
      let keys;
      try { keys = await accountKeys(); } catch (error) { throw sharedListError(error); }
      // The workspace notes what is being done first, so a device that stops in the middle finishes it later.
      // `hold` says the list is shared for an invite: without anyone invited it is taken back, not finished.
      const note = { id: uid(), shared: { owner, signingKey: keys.signingPublicKey, epoch: 1 }, ...(invitee ? { hold: true, at: now() } : {}) };
      if (!ctx.edit(workspace => changeListById(workspace, listId, each => each.sharing || isSharedList(each) ? each : { ...each, sharing: note }))) throw new SharedListError('not-saved');
    }
    return /** @type {Promise<string>} */ (finishSharing(listId, invitee));
  }

  // Deletes a shared list this account owns from the server, then empties its image folder on a best-effort
  // basis. Deleting the DB row first ensures a failed delete or concurrent handover never leaves a live list
  // with wiped images; any leftover files are reclaimed by clear-orphan-images.
  /** @param {string} sharedId */
  async function removeFromServer(sharedId) {
    const { error } = await client.rpc('noticas_delete_shared_list', { p_id: sharedId }).then(answer => answer, (/** @type {Caught} */ failure) => ({ error: failure }));
    if (error) throw sharedListError(error);
    if (images) await images.empty(sharedId).catch(() => {});
  }

  /**
   * Carries on with sharing a list that carries a note: makes the shared list unless an earlier attempt did,
   * invites `invitee` when there is one, puts the pictures into the list's folder, and only then turns the
   * person's list into a pointer. Resolves with the shared list's ID, or with null when the list was taken back.
   * @param {string} listId
   * @param {{ email: string, role?: string } | undefined} invitee
   * @returns {Promise<string | null>}
   */
  function finishSharing(listId, invitee) {
    const running = sharing.get(listId);
    if (running) return running;
    const work = (async () => {
      const find = () => listsOf(sync.workspace).find(each => each.id === listId);
      const noted = find();
      if (!noted?.sharing || isSharedList(noted)) throw new SharedListError('missing');
      const { id, hold, at } = noted.sharing;
      const forget = () => ctx.edit(workspace => changeListById(workspace, listId, ({ sharing: _, ...each }) => each));
      const invited = () => Boolean(find()?.sharing?.shared.members?.length);
      // Takes the list back: the shared list made for it is deleted, and the person's list, which still holds
      // its items, loses its note.
      const undo = async () => {
        await removeFromServer(id);
        const entry = lists.get(id);
        if (entry) entry.kept = true;
        if (!forget()) throw new SharedListError('not-saved');
      };
      held.add(id);
      try {
        const { container } = ctx.open(id);
        await container.load();
        if (hold && !invitee && !invited()) {
          // Shared for an invite that never went through. A note this young may be another device still at it.
          if (now() - (at ?? 0) >= ABANDONED) await undo();
          return null;
        }
        /** @type {Item[] | null} */
        let started = null;
        if (!container.known) {
          const { rows } = await ctx.fetchHeads();
          if (rows.has(id)) {
            // An earlier attempt made the list. It is read back like any other.
            await container.check({ round: {} });
            if (!container.known) throw container.status.error ?? new SharedListError('offline');
          } else {
            // Still there: the workspace held it a moment ago, with the note this carries on from.
            const current = /** @type {List} */ (find());
            const content = ctx.contentOf(current);
            if (!sharedListFits(content)) { forget(); throw new SharedListError('too-large'); }
            const keys = await accountKeys();
            const { key, epoch } = await newListKey();
            const revision = uid();
            const grant = await makeListGrant({
              listKey: key, signingKey: keys.signingKey, listId: id, epoch, ownerId: owner, recipientId: owner, recipientPublicKey: keys.publicKey, role: 'owner',
            });
            const { error } = await client.rpc('noticas_create_shared_list', {
              p_id: id, p_revision: revision, p_ciphertext: await encryptSharedList(key, { listId: id, revision, generation: 1, epoch }, content),
              p_wrapped_key: grant.wrappedKey, p_signature: grant.signature,
            });
            if (error) {
              // Refused for good, as at the limit on shared lists: the list stays the person's own.
              if (error.code) forget();
              throw error;
            }
            container.seed({ content, revision, generation: 1 });
            started = current.tasks;
          }
        }
        // The list exists, so its folder takes the pictures: before anyone else is given the list, and before
        // the workspace lets go of the items.
        let copied = false;
        const pictures = async () => {
          if (images) await images.copy((/** @type {import('../model.js').SharedListContent} */ (container.content)).tasks, id);
          copied = true;
        };
        if (invitee) {
          try {
            await invite(id, invitee.email, invitee.role, pictures);
          } catch (error) {
            // Nobody else is on the list, so it is not left shared with no one.
            if (hold && !invited()) await undo().catch(() => {});
            throw error;
          }
        }
        if (!copied) await pictures();
        const current = find();
        if (!current || isSharedList(current)) return id;
        const { sharing: note = noted.sharing, tasks, ...rest } = current;
        const reminders = ownReminders(tasks);
        const pointer = { ...rest, tasks: [], sharedId: id, shared: note.shared, ...(Object.keys(reminders).length ? { reminders } : {}) };
        if (!ctx.edit(workspace => changeListById(workspace, listId, () => pointer))) throw new SharedListError('not-saved');
        // What changed in the list while it was being shared goes into the shared list too.
        const before = /** @type {Item[]} */ (started ?? (/** @type {import('../model.js').SharedListContent} */ (container.content)).tasks).map(({ at: _, ...item }) => item);
        if (!same(tasks.map(withoutReminder), before.map(withoutReminder))) ctx.carry(id, before, tasks);
        return id;
      } catch (error) {
        throw sharedListError(error);
      } finally {
        held.delete(id);
        sharing.delete(listId);
        ctx.track(sync.workspace);
        ctx.tell();
      }
    })();
    sharing.set(listId, work);
    return work;
  }

  /**
   * Gives someone with an account a shared list this account owns. The key the server names for them is trusted
   * the first time and kept in the owner's record of the people on the list; a different key later is refused.
   * `before` runs once the address is known to be someone the list can go to, and before they are given it.
   * An invite that fails leaves nothing behind: the invite on the server is cancelled and the person is not
   * kept in the owner's record, so they don't show as someone the list was shared with.
   * Says 'pending' for an address that has no account yet, and 'already' for someone the list was given to before.
   * @param {string} sharedId @param {string} email @param {string} [role] @param {() => Promise<void>} [before]
   * @returns {Promise<'pending' | 'already' | undefined>}
   */
  async function invite(sharedId, email, role = 'editor', before) {
    const holder = owned(sharedId);
    // Said before the server is asked anything: an invite that fails further down is cancelled, and the invites
    // that came with a list wait for its new key instead.
    if (ctx.takingOver(sharedId)) throw new SharedListError('not-ready');
    const address = String(email).trim().toLowerCase();
    const record = pinnedOf(holder).members ?? [];
    let found;
    try {
      [found] = await ask(client.rpc('noticas_invite_to_list', { p_list_id: sharedId, p_email: address, p_role: role })) ?? [];
    } catch (error) {
      // Asked a second time after the grant was stored, or for someone already on the list.
      if (/** @type {Caught} */ (error).code === 'already' && record.some(member => member.email === address)) return 'already';
      throw error;
    }
    // An invite that was waiting for this address to have an account goes on waiting whatever fails here: the
    // person may have said yes already, and the owner's next look tries again. Only a new invite is cancelled.
    const waited = record.some(each => each.pending && each.email === address);
    const cancel = () => waited ? Promise.resolve()
      : client.rpc('noticas_cancel_list_invite', { p_list_id: sharedId, p_email: address }).then(() => {}, () => {});
    if (!found?.user_id || !isAccountPublicKey(found.public_key)) {
      // Nobody uses Noticas with that address yet. The invite stays open on the server, and the owner's record
      // names the address without an account or a key: the grant is made once someone signs up with it.
      const recorded = record.find(member => member.email === address);
      if (recorded) {
        if (recorded.pending && recorded.emailed === undefined) await soon(emailInvite(sharedId, address));
        return 'pending';
      }
      const waiting = { id: inviteId(address), email: address, role, pending: now() };
      const saved = ctx.edit(workspace => changePinned(workspace, sharedId, ({ members = [], ...pinned }) => (
        { ...pinned, members: [...members.filter(each => each.email !== address), waiting] })));
      if (!saved) {
        await cancel();
        throw new SharedListError('not-saved');
      }
      await soon(emailInvite(sharedId, address));
      return 'pending';
    }
    const known = [
      ...sync.workspace.categories.flatMap(category => [
        ...(category.sharedCategory?.members ?? []),
        ...category.lists.flatMap(list => list.shared?.members ?? []),
      ]),
      ...(pinnedOf(holder).members ?? []),
    ].find(member => !member.pending && (member.id === found.user_id || member.email === address));
    if (known && known.publicKey !== found.public_key) {
      await cancel();
      throw new SharedListError('key-changed');
    }
    const member = { id: found.user_id, email: address, role, publicKey: found.public_key };
    // Everything that can fail on this device is done before anything is recorded.
    let granted, grant;
    try {
      const keys = await accountKeys();
      granted = await lists.get(sharedId)?.container.grant({ round: {} });
      if (granted?.role !== 'owner') throw new SharedListError('not-owner');
      grant = await makeListGrant({
        listKey: granted.key, signingKey: keys.signingKey, listId: sharedId, epoch: granted.epoch, ownerId: owner, recipientId: member.id,
        recipientPublicKey: member.publicKey, role,
      });
      if (before) await before();
    } catch (error) {
      await cancel();
      throw sharedListError(error);
    }
    // The owner's record says who is on the list; the grant on the server follows it.
    // An address that was waiting for an account is the same person: the entry made for the address gives way.
    const previous = record.find(each => each.id === member.id || each.email === address);
    /** @param {PinnedMember | undefined} entry */
    const keep = entry => ctx.edit(workspace => changePinned(workspace, sharedId, ({ members = [], ...pinned }) => {
      const next = [...members.filter(each => each.id !== member.id && each.email !== address), ...(entry ? [entry] : [])];
      return next.length ? { ...pinned, members: next } : pinned;
    }));
    if (!keep(member)) {
      await cancel();
      throw new SharedListError('not-saved');
    }
    try {
      await ask(client.rpc('noticas_add_list_member', {
        p_list_id: sharedId, p_user_id: member.id, p_epoch: granted.epoch, p_role: role, p_wrapped_key: grant.wrappedKey, p_signature: grant.signature,
      }));
    } catch (failure) {
      const error = /** @type {Caught} */ (failure);
      if (error.code === 'offline') {
        // The request may have reached the server. The record is undone only on a clear answer that the grant
        // is not there: a person who holds a grant is never left out of the owner's record.
        let rows;
        try { rows = await ask(client.from('noticas_list_members').select('user_id').eq('list_id', sharedId).eq('user_id', member.id)); } catch { throw error; }
        if (rows?.length) {
          tellInvited(sharedId, member.id, previous);
          return;
        }
      }
      keep(previous);
      await cancel();
      throw error;
    }
    tellInvited(sharedId, member.id, previous);
  }

  /**
   * Tells someone just given a grant about it while Noticas is closed. Someone who said yes before the grant
   * existed is waiting for the list, and is told that it is there; anyone else is told that they were invited,
   * by a push to their browsers. The server knows which of the two is due, and sends neither twice.
   * @param {string} sharedId @param {string} userId @param {{ pending?: number } | undefined} previous
   */
  function tellInvited(sharedId, userId, previous) {
    if (previous?.pending) notify(sharedId, 'ready', userId);
    notify(sharedId, 'invited', userId);
  }

  // The invite doesn't wait long for its email: past this, the answer is recorded when it comes.
  /** @param {Promise<unknown>} work */
  const soon = work => /** @type {Promise<void>} */ (new Promise(resolve => {
    const timer = setTimeout(resolve, EMAIL_WAIT);
    /** @type {{ unref?: () => void }} */ (/** @type {unknown} */ (timer)).unref?.();
    work.finally(() => { clearTimeout(timer); resolve(); });
  }));

  /**
   * Asks the server to email someone invited at an address that has no account: who invited them and where to
   * sign up. The server decides whether an email goes, since an address gets few of them and can ask for none.
   * The owner's record keeps the answer, `emailed` true or false, so it is asked once; without an answer it is
   * asked again the next time Noticas is opened. Never fails: the invite stands without its email.
   * @param {string} sharedId
   * @param {string} address
   */
  async function emailInvite(sharedId, address) {
    const key = `${sharedId}:${address}`;
    if (emailsAsked.has(key) || !client.functions) return;
    emailsAsked.add(key);
    try {
      const { data, error } = await client.functions.invoke('invite-email', { body: { listId: sharedId, email: address } });
      if (error || typeof data?.sent !== 'boolean') return;
      ctx.edit(workspace => changePinned(workspace, sharedId, ({ members = [], ...pinned }) => ({
        ...pinned, members: members.map(member => member.id === inviteId(address) && member.pending ? { ...member, emailed: data.sent } : member),
      })));
    } catch { /* Asked again another time. */ }
  }

  /**
   * Asks the server to tell the other person that an invite moved on while they were not looking: `accepted`
   * tells a list's owner that this account said yes and waits for the list, `ready` tells `userId` that the
   * list they had said yes to is theirs now, `asked` tells `userId` that this account asks them to take the
   * list over, and `invited` tells `userId` that this account just invited them. The server decides whether
   * anyone is told, and tells them once. Asked once each time Noticas is open, except `asked` and `invited`,
   * which are asked for each request and each grant, and never fails.
   * @param {string} sharedId
   * @param {string} noticeKind
   * @param {string} [userId]
   */
  function notify(sharedId, noticeKind, userId) {
    const key = `${noticeKind}:${sharedId}:${userId ?? ''}`;
    if ((noticeKind !== 'asked' && noticeKind !== 'invited' && noticesAsked.has(key)) || !client.functions) return;
    noticesAsked.add(key);
    void Promise.resolve().then(() => client.functions.invoke('invite-email', { body: { listId: sharedId, notice: noticeKind, ...(userId ? { userId } : {}) } }))
      .then(() => {}, () => {});
  }

  /**
   * Carries on with the invites of an owned list that wait for their address to have an account: an invite that
   * is no longer open, because it was declined or ran out, goes from the owner's record, and an address someone
   * has signed up with since gets its grant, as if it had just been invited. Safe to run at any time.
   * @param {string} sharedId
   */
  function settleInvites(sharedId) {
    const running = settling.get(sharedId);
    if (running) return running;
    const work = (async () => {
      const waiting = () => (pointerOf(sync.workspace, sharedId)?.shared.members ?? []).filter(member => member.pending && !member.removing);
      if (!waiting().length) return;
      const rows = await ask(client.from('noticas_list_invites').select('email,accepted_by,expires_at').eq('list_id', sharedId)) ?? [];
      const open = new Set(rows.filter((/** @type {Row} */ row) => new Date(row.expires_at).getTime() > now()).map((/** @type {Row} */ row) => row.email));
      const closed = new Set(waiting().filter(member => !open.has(member.email)).map(member => member.id));
      if (closed.size) {
        ctx.edit(workspace => changePinned(workspace, sharedId, ({ members = [], ...pinned }) => ({ ...pinned, members: members.filter(member => !closed.has(member.id)) })));
        ctx.tell();
      }
      for (const member of waiting()) {
        try { await invite(sharedId, member.email, member.role); } catch { /* Asked again later. */ }
      }
    })().catch(() => {}).finally(() => settling.delete(sharedId));
    settling.set(sharedId, work);
    return work;
  }

  // After each look at the server, at most once a minute for each list.
  /** @param {string} sharedId */
  function considerInvites(sharedId) {
    const entry = lists.get(sharedId);
    const pointer = pointerOf(sync.workspace, sharedId);
    if (!rotates || state.stopped || !entry || !pointer || pointer.shared.owner !== owner || held.has(sharedId)) return;
    if (!(pointer.shared.members ?? []).some(member => member.pending && !member.removing)) return;
    if (ctx.takingOver(sharedId) || now() - (entry.asked ?? -Infinity) < ASK_AGAIN) return;
    entry.asked = now();
    void settleInvites(sharedId);
  }

  /**
   * The people an owned list is shared with, from the owner's record, and whether each has accepted.
   * @param {string} sharedId
   * @returns {Promise<Person[]>}
   */
  async function people(sharedId) {
    const record = pinnedOf(owned(sharedId)).members ?? [];
    /** @type {Row[] | null} */
    let rows = null;
    const [called] = await Promise.all([
      names(sharedId),
      ask(client.from('noticas_list_members').select('user_id,accepted_at').eq('list_id', sharedId)).then(found => { rows = found; }, () => { /* Shown without it. */ }),
    ]);
    return record.map(({ id, email, role, removing, pending, emailed }) => {
      const row = rows?.find(each => each.user_id === id);
      const stateLabel = removing ? 'removing' : pending ? 'pending' : !rows ? 'unknown' : !row ? 'missing' : row.accepted_at ? 'accepted' : 'invited';
      // Someone invited before they have an account: whether Noticas emailed them about it.
      if (stateLabel === 'pending') return { id, email, role, state: stateLabel, emailed: emailed === true };
      // The server names only people who have accepted the list.
      const name = called.get(id);
      return { id, email, role, state: stateLabel, ...(name ? { name } : {}) };
    });
  }

  /**
   * What the people on a shared list chose to be called, by account, for those who have a name and whom the
   * server names to this account: the list's owner, and once this account has accepted the list, everyone else
   * who has. Empty when it can't be asked. A name is not checked by anyone: the address is who they are.
   * @param {string} sharedId
   * @returns {Promise<Map<string, string>>}
   */
  async function names(sharedId) {
    try {
      const rows = await ask(client.rpc('noticas_list_names', { p_list_id: sharedId }));
      return new Map((rows ?? []).flatMap((/** @type {Row} */ row) => {
        const name = accountName(row?.name);
        return name && typeof row.user_id === 'string' ? [[row.user_id, name]] : [];
      }));
    } catch { return new Map(); }
  }

  // The pointer of a list this account owns whose record says that it had people on it and has none now.
  /** @param {string} sharedId @returns {Pointer | null} */
  const alone = sharedId => {
    const pointer = pointerOf(sync.workspace, sharedId);
    return pointer && pointer.shared.owner === owner && Array.isArray(pointer.shared.members) && !pointer.shared.members.length ? pointer : null;
  };

  /**
   * Takes back a list this account owns once nobody else is on it: the list is the owner's own again, where it
   * was, with its items, its pictures and what was deleted in it, and the shared list is deleted from the server.
   * It is done only when this device holds the list as the server has it and the server shows nobody else on it.
   * The workspace takes the list first, with a note that the shared list is still to be deleted, so a device that
   * stops in between loses nothing and finishes later. Resolves with whether the list was taken back.
   * @param {string} sharedId
   * @returns {Promise<boolean>}
   */
  function takeBack(sharedId) {
    const running = takingBack.get(sharedId);
    if (running) return running;
    const entry = lists.get(sharedId);
    if (!rotates || state.stopped || !entry || !alone(sharedId) || held.has(sharedId)) return Promise.resolve(false);
    held.add(sharedId);
    const work = (async () => {
      const { container } = entry;
      // One look at the server at least: after a change of key the list is read back under the new one first.
      for (let round = 0; round < 3 && (!round || !container.syncedRevision); round++) await container.check({ round: {} });
      const [rows, heads] = await Promise.all([ask(client.from('noticas_list_members').select('user_id').eq('list_id', sharedId)), ctx.fetchHeads()]);
      const content = container.content;
      const pointer = alone(sharedId);
      if (!pointer || !content || !container.syncedRevision || heads.rows.get(sharedId)?.revision !== container.syncedRevision) return false;
      if ((rows ?? []).some((/** @type {Row} */ row) => row.user_id !== owner) || lists.get(sharedId) !== entry || state.stopped) return false;
      const at = now();
      // What was deleted in the list comes along unless the workspace has no room for it.
      /** @param {boolean} deletions */
      const fits = deletions => validateState(stampVersion(takenBack(sync.workspace, sharedId, content, at, deletions)));
      const deletions = fits(true);
      if (!deletions && !fits(false)) return false;
      // The pictures go into the owner's own folder before the list's folder goes, every one of them.
      const items = [...content.tasks, ...deletions ? content.trash.flatMap((/** @type {SharedDeletion} */ each) => [each.entity, ...each.children ?? []]) : []];
      if (images?.take) await images.take(items, sharedId, { all: true });
      if (!alone(sharedId) || content !== container.content) return false;
      entry.kept = true;
      if (!ctx.edit(workspace => takenBack(workspace, sharedId, content, at, deletions))) {
        entry.kept = false;
        return false;
      }
      // The owner's other devices hear that the list is their own again before they can find the shared list
      // gone, so it never leaves their boards in between: the workspace goes up first. When it can't, the shared
      // list stays for the next start of the app to delete.
      for (let tries = 0; tries < 5 && !sync.syncedRevision && !state.stopped; tries++) await sync.refresh();
      if (!sync.syncedRevision || state.stopped) return true;
      await removeFromServer(sharedId);
      ctx.edit(workspace => changeListById(workspace, pointer.id, ({ sharing: note, ...list }) => note?.id === sharedId ? list : { ...list, sharing: note }));
      return true;
    })().catch(() => false).finally(() => {
      takingBack.delete(sharedId);
      held.delete(sharedId);
      ctx.track(sync.workspace);
      ctx.tell();
    });
    takingBack.set(sharedId, work);
    return work;
  }

  /**
   * Takes someone off a list this account owns. The owner's record says so first, so the removal is finished by
   * whichever of the owner's devices is next able to, also after this one stops; then the list's key is changed
   * with them left out, which is what takes them off on the server. Resolves with whether that is done: false
   * means it waits, and `people` shows them as being removed until it is.
   * @param {string} sharedId
   * @param {string} memberId
   * @returns {Promise<boolean>}
   */
  async function remove(sharedId, memberId) {
    const record = pinnedOf(owned(sharedId)).members ?? [];
    const member = record.find(each => each.id === memberId);
    if (!member) return true;
    if (member.pending) {
      // Nobody holds a key for an address that has no account: the invite is cancelled, and that is all.
      await settling.get(sharedId);
      await ask(client.rpc('noticas_cancel_list_invite', { p_list_id: sharedId, p_email: member.email }));
      const current = (pinnedOf(owned(sharedId)).members ?? []).find(each => each.email === member.email);
      // Someone signed up with the address and got their grant meanwhile: they are removed like anyone else.
      if (current && !current.pending) return remove(sharedId, current.id);
      if (!ctx.edit(workspace => changePinned(workspace, sharedId, ({ members = [], ...pinned }) => ({ ...pinned, members: members.filter(each => each.id !== memberId) })))) throw new SharedListError('not-saved');
      ctx.tell();
      await takeBack(sharedId);
      return true;
    }
    const marked = ctx.edit(workspace => changePinned(workspace, sharedId, ({ members = [], ...pinned }) => ({
      ...pinned, members: members.map(each => each.id === memberId && !each.removing ? { ...each, removing: now() } : each),
    })));
    if (!marked) throw new SharedListError('not-saved');
    // A change of key that was already under way may have read the record before it said so.
    await rotating.get(sharedId)?.catch(() => {});
    try { await ctx.rotate(sharedId); } catch { /* It waits for the next round. */ }
    // The list may be the owner's own again by now, when this was the last person on it.
    const holder = holderOf(sync.workspace, sharedId);
    const done = !holder || !(pinnedOf(holder).members ?? []).some(each => each.id === memberId);
    if (!done) sync.wake();
    return done;
  }

  /**
   * Takes this account off a list someone else shared with it: the list goes from the board on all the person's
   * devices and nothing of it is kept; everyone else keeps it. What this device changed and had not sent goes
   * to the list first.
   * @param {string} sharedId
   * @param {{ dropUnsent?: boolean }} [options] `dropUnsent` when the person has been told that what this device
   *   changed can't be sent, and leaves without it
   */
  async function leave(sharedId, { dropUnsent = false } = {}) {
    const pointer = pointerOf(sync.workspace, sharedId);
    if (!pointer) throw new SharedListError('missing');
    if (pointer.shared.owner === owner) throw new SharedListError('owner-stays');
    held.add(sharedId);
    try {
      const entry = lists.get(sharedId);
      // What this device changed goes to the list first, since nothing of it is kept once the person has left. While
      // it can't be sent for want of a connection, they stay on the list. When it can't be sent otherwise, as when
      // the server refuses it or the list can't be read, they are told, and can then leave without it.
      for (let round = 0; round < 3 && entry?.container.hasPendingChanges; round++) await entry.container.check({ round: {} });
      if (entry?.container.hasPendingChanges && online && !online()) throw new SharedListError('unsent');
      if (entry?.container.hasPendingChanges && !dropUnsent) throw new SharedListError('unsent-stuck');
      await ask(client.rpc('noticas_leave_list', { p_list_id: sharedId }));
      // The person chose to let go of it: no copy is made, and no notice follows.
      if (entry) entry.kept = true;
      if (!ctx.edit(workspace => changeList(workspace, sharedId, () => null))) throw new SharedListError('not-saved');
    } finally {
      held.delete(sharedId);
      ctx.track(sync.workspace);
      ctx.tell();
    }
  }

  /**
   * The lists others have shared with this account that it has not answered. Each is opened with its grant to
   * name it; what will be pinned for it is what the server names now, trusted this first time. A list said yes to
   * before it could be named goes on the board once it can be, in the category `chosenFor` gives for it if that
   * has room, or else in `categoryId`, or else the first with room.
   * @param {string} categoryId
   * @returns {Promise<ListOffer[]>}
   */
  async function invites(categoryId, chosenFor = (/** @type {string} */ _sharedId) => /** @type {string | undefined} */ (undefined)) {
    const [grants, asked] = await Promise.all([
      ask(client.from('noticas_list_members').select('list_id,epoch,role,wrapped_key,signature,accepted_at').eq('user_id', owner)),
      ask(client.from('noticas_list_invites').select('list_id,role,invited_by,accepted_by')).catch(() => []),
    ]);
    const known = new Set([...listsOf(sync.workspace).map(list => list.sharedId ?? list.sharing?.id), ...deletingIn(sync.workspace).keys()]);
    /** @type {ListOffer[]} */
    const offers = [];
    for (const grant of grants ?? []) {
      const sharedId = grant.list_id;
      if (known.has(sharedId)) continue;
      if (grant.role === 'owner') {
        try { await rebuildPointer(grant, categoryId); } catch { /* Tried again at the next look. */ }
        continue;
      }
      // A grant that is already accepted and has no list on the board is one this person said yes to before the
      // owner's device had made it: the list goes on the board now. A moment is left for a list that was just
      // accepted on another of the person's devices to arrive with the workspace instead.
      const accepted = grant.accepted_at ? new Date(grant.accepted_at).getTime() : null;
      if (accepted !== null && (!sync.inStep || now() - accepted < ADOPT_AFTER)) continue;
      try {
        const [row, signingKey, email, keys, called] = await Promise.all([
          ask(client.from('noticas_shared_lists').select('id,owner_id,epoch,revision,ciphertext').eq('id', sharedId).maybeSingle()),
          ask(client.rpc('noticas_list_owner_signing_key', { p_list_id: sharedId })),
          ask(client.rpc('noticas_list_owner_email', { p_list_id: sharedId })).catch(() => null),
          accountKeys(),
          names(sharedId),
        ]);
        if (!row || row.epoch !== grant.epoch || !isAccountPublicKey(signingKey)) continue;
        const pinnedSigningKey = knownOwnerSigningKey(row.owner_id);
        if (pinnedSigningKey && pinnedSigningKey !== signingKey) continue;
        const opened = await openListGrant({
          privateKey: keys.privateKey, listId: sharedId, ownerId: row.owner_id, ownerSigningKey: signingKey, recipientId: owner,
          recipientPublicKey: keys.publicKey, epoch: grant.epoch, role: grant.role, wrappedKey: grant.wrapped_key, signature: grant.signature,
        });
        const { list } = await decryptSharedList(opened.key, { listId: sharedId, revision: row.revision, epoch: row.epoch, ciphertext: row.ciphertext }, grant.epoch);
        const content = readSharedList(list, now());
        /** @type {ListOffer} */
        const offer = {
          sharedId, name: content.name, count: content.tasks.length, role: grant.role, fromId: row.owner_id,
          from: typeof email === 'string' ? email : '',
          fromName: called.get(row.owner_id) ?? '',
          shared: { owner: row.owner_id, signingKey, epoch: grant.epoch, ...(typeof email === 'string' && email ? { email } : {}), ...(grant.role === 'viewer' ? { viewer: true } : {}) },
        };
        const chosen = chosenFor(sharedId);
        const locallyAccepted = accepted !== null && (Boolean(chosen) || Boolean(await store?.get(acceptedListKey(sharedId)).catch(() => null)));
        if (accepted === null || !locallyAccepted) offers.push(offer);
        else {
          const roomy = (/** @type {string | undefined} */ id) => sync.workspace.categories.find(each => (id === undefined || each.id === id) && each.lists.length < MAX_LISTS_PER_CATEGORY);
          const category = (chosen ? roomy(chosen) : undefined) ?? roomy(categoryId) ?? roomy(undefined);
          if (category && putOnBoard(offer, category.id)) {
            void store?.remove(acceptedListKey(sharedId)).catch(() => {});
            ctx.say({ kind: 'joined', sharedId, name: offer.name, from: offer.from, fromName: offer.fromName });
          }
        }
      } catch { /* An invite this device can't open is not offered. */ }
    }
    // An invite to this account's address that the owner's device has not turned into a grant yet, because the
    // account is newer than the invite. The list can't be named: only who sent the invite is known.
    const granted = new Set((grants ?? []).map((/** @type {Row} */ grant) => grant.list_id));
    for (const inv of asked ?? []) {
      if (inv.invited_by === owner || known.has(inv.list_id) || granted.has(inv.list_id)) continue;
      const [from, called] = await Promise.all([
        ask(client.rpc('noticas_list_invite_sender', { p_list_id: inv.list_id })).catch(() => null), names(inv.list_id),
      ]);
      const waiting = inv.accepted_by === owner;
      // Still waiting for the owner's device: the owner is told, in case the first try never arrived.
      if (waiting) notify(inv.list_id, 'accepted');
      offers.push({
        sharedId: inv.list_id, unnamed: true, waiting, role: inv.role, fromId: inv.invited_by,
        from: typeof from === 'string' ? from : '',
        fromName: called.get(inv.invited_by) ?? '',
      });
    }
    // Requests to take over a list this account is on, once this device has checked that its owner signed them.
    const found = await ctx.requests({}).catch(() => new Map());
    for (const row of found.values()) {
      const pointer = pointerOf(sync.workspace, row.list_id);
      if (row.to_user !== owner || row.accepted_at || row.declined_at || (ms(row.expires_at) ?? 0) <= now() || !pointer) continue;
      try { await ctx.checkRequest(row.list_id, row); } catch { continue; }
      const called = await names(row.list_id);
      offers.push({
        handover: true, sharedId: row.list_id, name: lists.get(row.list_id)?.container.content?.name ?? pointer.name ?? '',
        from: pointer.shared.email ?? '', fromName: called.get(row.from_owner) ?? '', expires: ms(row.expires_at), request: row,
      });
    }
    return offers;
  }

  /**
   * A list this account owns that its workspace no longer points to, while the list is still on the server for
   * the people it is shared with: the pointer was lost. Once the workspace is as the cloud has it and the list
   * has been there a while, so that one another of the owner's devices is sharing has had time to arrive, the
   * pointer is made again: from the owner's own grant, which its own signing key signed, and with the people
   * whose grants it signed (provenPeople). Invites still waiting for an account are named by nothing the owner
   * signed, so they are cancelled rather than trusted, and the owner can invite those people again. The list
   * goes into the category the person has open, or else the first with room, and they are told.
   * @param {Row} grant
   * @param {string} categoryId
   */
  async function rebuildPointer(grant, categoryId) {
    const sharedId = grant.list_id;
    const since = grant.accepted_at ? new Date(grant.accepted_at).getTime() : NaN;
    if (!rotates || state.stopped || !sync.inStep || !(now() - since >= ABANDONED)) return;
    if (held.has(sharedId) || awaited.has(sharedId) || deleting.has(sharedId) || takingBack.has(sharedId) || lists.has(sharedId)) return;
    const [row, keys] = await Promise.all([
      ask(client.from('noticas_shared_lists').select('id,owner_id,epoch,revision,ciphertext').eq('id', sharedId).maybeSingle()), accountKeys(),
    ]);
    if (!row || row.owner_id !== owner || row.epoch !== grant.epoch) return;
    const opened = await openListGrant({
      privateKey: keys.privateKey, listId: sharedId, ownerId: owner, ownerSigningKey: keys.signingPublicKey, recipientId: owner,
      recipientPublicKey: keys.publicKey, epoch: grant.epoch, role: 'owner', wrappedKey: grant.wrapped_key, signature: grant.signature,
    });
    const { list } = await decryptSharedList(opened.key, { listId: sharedId, revision: row.revision, epoch: row.epoch, ciphertext: row.ciphertext }, grant.epoch);
    const content = readSharedList(list, now());
    const members = await ctx.provenPeople(sharedId, row.epoch);
    if (holderOf(sync.workspace, sharedId) || deletingIn(sync.workspace).has(sharedId) || !sync.inStep || state.stopped) return;
    const category = sync.workspace.categories.find(each => each.id === categoryId && each.lists.length < MAX_LISTS_PER_CATEGORY)
      ?? sync.workspace.categories.find(each => each.lists.length < MAX_LISTS_PER_CATEGORY);
    if (!category) return;
    /** @type {Pointer} */
    const pointer = {
      id: uid(), name: content.name, tasks: [], sharedId,
      shared: { owner, signingKey: keys.signingPublicKey, epoch: row.epoch, members },
    };
    if (!ctx.edit(workspace => holderOf(workspace, sharedId) ? workspace
      : { ...workspace, categories: workspace.categories.map(each => each.id === category.id ? { ...each, lists: [...each.lists, pointer] } : each) })) return;
    if (!pointerOf(sync.workspace, sharedId)) return;
    // The invites that were waiting are cancelled, and named in the notice, so the owner can send them again.
    const waiting = await ask(client.from('noticas_list_invites').select('email').eq('list_id', sharedId)).catch(() => []);
    const cancelled = [];
    for (const inv of waiting ?? []) {
      if (await ask(client.rpc('noticas_cancel_list_invite', { p_list_id: sharedId, p_email: inv.email })).then(() => true, () => false)) cancelled.push(inv.email);
    }
    ctx.track(sync.workspace);
    sync.wake();
    ctx.tell();
    ctx.say({ kind: 'restored', sharedId, name: content.name, cancelled });
  }

  // An offer that names its list also says what is to be pinned for it.
  /** @param {ListOffer} offer @returns {Pointer} */
  const pointerFor = offer => ({
    id: uid(), name: offer.name ?? '', tasks: [], sharedId: offer.sharedId, shared: /** @type {SharedListPin} */ (offer.shared),
  });

  // Puts a pointer to a list this account was granted on the board. Returns whether it was saved.
  /** @param {ListOffer} offer @param {string} categoryId */
  function putOnBoard(offer, categoryId) {
    const pinnedSigningKey = offer.shared?.owner ? knownOwnerSigningKey(offer.shared.owner) : null;
    if (pinnedSigningKey && pinnedSigningKey !== offer.shared?.signingKey) return false;
    const pointer = pointerFor(offer);
    if (!ctx.edit(workspace => pointerOf(workspace, offer.sharedId) ? workspace : ({
      ...workspace, categories: workspace.categories.map(each => each.id === categoryId ? { ...each, lists: [...each.lists, pointer] } : each),
    }))) return false;
    ctx.track(sync.workspace);
    sync.wake();
    ctx.tell();
    return true;
  }

  /**
   * Puts a list from `invites()` on the board, in a category, and tells the server it was accepted. For a request
   * to take over a list already on the board, says yes instead, and resolves with 'taken' when the list is this
   * account's now, or 'waiting' when it becomes theirs once the owner's device has signed the handover again.
   * @param {ListOffer} offer
   * @param {string} categoryId
   * @returns {Promise<string | null>}
   */
  async function accept(offer, categoryId) {
    if (offer.handover) {
      try { return await ctx.sayYes(offer.sharedId, /** @type {Row} */ (offer.request)); } catch (error) { throw sharedListError(error); }
    }
    const existing = pointerOf(sync.workspace, offer.sharedId);
    if (existing) return existing.id;
    if (offer.unnamed) {
      // No grant yet: the answer waits on the server for the owner's device, and the list comes to the board
      // by itself once the grant is there. Record local consent so a compromised server cannot inject lists.
      const { error } = await client.rpc('noticas_respond_to_invite', { p_list_id: offer.sharedId, p_accept: true }).then(answer => answer, (/** @type {Caught} */ failure) => ({ error: failure }));
      if (error) throw sharedListError(error.code === '22023' ? new SharedListError('closed') : error);
      await store?.put(acceptedListKey(offer.sharedId), { at: now() }, null).catch(() => {});
      // The owner's device has to make the grant, so the owner is told.
      notify(offer.sharedId, 'accepted');
      return null;
    }
    const category = sync.workspace.categories.find(each => each.id === categoryId);
    if (!category) throw new SharedListError('missing');
    if (category.lists.length >= MAX_LISTS_PER_CATEGORY) throw new SharedListError('category-full');
    const pinnedSigningKey = offer.shared?.owner ? knownOwnerSigningKey(offer.shared.owner) : null;
    if (pinnedSigningKey && pinnedSigningKey !== offer.shared?.signingKey) throw new SharedListError('key-changed');
    const pointer = pointerFor(offer);
    // The pointer comes first: an accepted list always has a board to be on.
    if (!ctx.edit(workspace => ({
      ...workspace, categories: workspace.categories.map(each => each.id === categoryId ? { ...each, lists: [...each.lists, pointer] } : each),
    }))) throw new SharedListError('not-saved');
    ctx.track(sync.workspace);
    const { error } = await client.rpc('noticas_respond_to_invite', { p_list_id: offer.sharedId, p_accept: true }).then(answer => answer, (/** @type {Caught} */ failure) => ({ error: failure }));
    if (error?.code) {
      ctx.edit(workspace => changeList(workspace, offer.sharedId, () => null));
      ctx.track(sync.workspace);
      throw sharedListError(error.code === '22023' ? new SharedListError('closed') : error);
    }
    sync.wake();
    return pointer.id;
  }

  /** Turns down a list from `invites()`. @param {ListOffer} offer */
  async function decline(offer) {
    if (offer.handover) return void await ask(client.rpc('noticas_answer_list_handover', { p_list_id: offer.sharedId, p_accept: false, p_signature: null, p_payload: null }));
    await ask(client.rpc('noticas_respond_to_invite', { p_list_id: offer.sharedId, p_accept: false }));
  }

  /**
   * Blocks a sender from inviting this account to lists or categories, and sweeps their open invites.
   * @param {string} senderId
   */
  async function blockSender(senderId) {
    await ask(client.rpc('noticas_block_invite_sender', { p_sender_id: senderId }));
  }

  /** Removes a sender from this account's invite blocklist. @param {string} senderId */
  async function unblockSender(senderId) {
    await ask(client.rpc('noticas_unblock_invite_sender', { p_sender_id: senderId }));
  }

  /** Lists accounts this account has blocked from sending invites. */
  async function blockedSenders() {
    const rows = await ask(client.rpc('noticas_blocked_invite_senders'));
    return (rows ?? []).map((/** @type {Row} */ row) => ({
      id: row.user_id, email: row.email ?? '', name: row.name ?? '', blockedAt: row.blocked_at ?? null,
    }));
  }

  /**
   * Deletes from the server a shared list its owner deleted for everyone and holds in their trash, then lets go of
   * the trash's note that it was still to be deleted. Resolves with whether that is done.
   * @param {string} sharedId
   */
  async function finishDeleting(sharedId) {
    if (deleting.has(sharedId)) return false;
    deleting.add(sharedId);
    deleteTried.set(sharedId, now());
    try {
      await removeFromServer(sharedId);
      deleteTried.delete(sharedId);
      return ctx.edit(workspace => withoutDeleting(workspace, sharedId));
    } finally { deleting.delete(sharedId); }
  }

  /**
   * Deletes a shared list this account owns, for everyone on it. Its owner alone keeps it: the list goes into their
   * trash as a list of their own, as this device holds it after one look at the server, with its pictures copied
   * into their own folder first.
   * The trash takes the list before the server deletes it, with a note that the shared list is still to be deleted,
   * so a delete that stops in between, or whose answer is lost, is finished by any of the owner's devices and the
   * list is never lost. A workspace with no room for the list, even once its trash has made room as for any
   * deletion, refuses before anything is deleted.
   * Resolves with whether it was kept, which it is not when this device can't read the list.
   * @param {string} sharedId
   */
  async function deleteForEveryone(sharedId) {
    const pointer = owned(sharedId);
    if (!isSharedList(pointer)) throw new SharedListError('missing');
    held.add(sharedId);
    try {
      const entry = lists.get(sharedId);
      // One look at the server first, so the copy the owner keeps has what the others wrote that this device
      // has not fetched yet, as well as what it has not sent. Without the server, it is the copy this device has.
      try { await entry?.container.check({ round: {} }); } catch { /* Kept as this device has it. */ }
      const content = entry?.container.content ?? null;
      if (!content) {
        // Nothing of a list this device can't read is kept. A pointer left by an answer that was lost goes once
        // the list is found gone.
        await removeFromServer(sharedId);
        if (entry) entry.kept = true;
        if (!ctx.edit(workspace => trashSharedList(workspace, sharedId, null, now()))) throw new SharedListError('not-saved');
        return false;
      }
      const at = now();
      // The workspace with the list in its trash, carrying the note, or null when it has no room for it.
      /** @param {Workspace} workspace @returns {Workspace | null} */
      const trashed = workspace => {
        const current = pointerOf(workspace, sharedId);
        if (!current) return null;
        const { list } = listOfOwn(workspace, current, content);
        const { owner: pinned, signingKey, epoch, handedOver } = current.shared;
        const noted = { ...list, sharing: { id: sharedId, shared: { owner: pinned, signingKey, epoch, ...(handedOver ? { handedOver } : {}) }, hold: true, at } };
        const next = stampVersion(trashSharedList(workspace, sharedId, noted, at));
        try { fitWorkspaceLimits(next, at); } catch { return null; }
        return next.trash.some(each => each.entity === noted) && validateState(next) ? next : null;
      };
      const first = trashed(sync.workspace);
      if (!first) throw new SharedListError('not-saved');
      // The list's folder goes with the list, so the pictures are copied out of it before anything is deleted.
      if (images?.take) {
        const items = first.trash.flatMap(each => each.kind === 'list' && each.entity.sharing?.id === sharedId ? [each.entity] : [])[0].tasks;
        try { await images.take(items, sharedId); } catch (error) { throw sharedListError(error); }
      }
      // What this device had not sent is in the owner's trash with the rest: no recovery copy is made of it.
      if (entry) entry.kept = true;
      const before = sync.workspace;
      /** @type {import('../model.js').Workspace | null} */
      let next = null;
      if (!ctx.edit(workspace => (next = trashed(workspace)) ?? workspace) || !next) {
        if (entry) entry.kept = false;
        throw new SharedListError('not-saved');
      }
      const saved = sync.workspace;
      try {
        await finishDeleting(sharedId);
      } catch (error) {
        // A delete that did not go through, as the server still has the list, changes nothing: the list is put
        // back on the board, unless the workspace changed meanwhile. Where it can't be told, or the list can't go
        // back, the note has the delete finished later, also by another of the owner's devices.
        /** @type {boolean | null} */
        let stays = null;
        try { stays = (await ctx.fetchHeads()).rows.has(sharedId); } catch { /* Not known. */ }
        if (stays === false) await finishDeleting(sharedId).catch(() => {});
        else if (stays && sync.workspace === saved && ctx.edit(() => before)) {
          deleteTried.delete(sharedId);
          if (entry) entry.kept = false;
          throw sharedListError(error);
        }
      }
      return true;
    } finally {
      held.delete(sharedId);
      ctx.track(sync.workspace);
      ctx.tell();
    }
  }

  /**
   * Who on a list this account owns would lose it if it moved into the shared category `categoryId`: the people on
   * the list who haven't joined the category. `sure` is whether that is known: only a category's owner sees everyone
   * in it, and anyone else sees those who gave themselves a name.
   * @param {string} sharedId
   * @param {string} categoryId
   * @returns {Promise<{ people: Person[], sure: boolean }>}
   */
  async function leftOut(sharedId, categoryId) {
    const category = sync.workspace.categories.find(each => each.sharedCategoryId === categoryId);
    if (!category) throw new SharedListError('missing');
    const categoryOwner = category.sharedCategory?.owner;
    const sure = categoryOwner === owner;
    const [onList, there] = await Promise.all([
      people(sharedId),
      sure ? ctx.categories.people(categoryId).then(found => {
        // Without an answer everyone would read as left out.
        if (found.some(each => each.state === 'unknown')) throw new SharedListError('offline');
        return found.filter(each => each.state === 'accepted').map(each => each.id);
      })
        : ask(client.rpc('noticas_category_names', { p_category_id: categoryId })).then(rows => [categoryOwner, ...(rows ?? []).map((/** @type {Row} */ row) => row.user_id)]),
    ]);
    const joined = new Set(there);
    return { people: onList.filter(each => !joined.has(each.id) && !['removing', 'missing'].includes(each.state)), sure };
  }

  /**
   * Moves a list this account owns, and shares on its own, into the shared category `categoryId`, at `index` or at
   * the end. It goes into the category as a copy first, and only once everyone there has it is the list itself
   * deleted for everyone on it, so a move that stops in between leaves the list in both places and never in none.
   * One that fails takes the copy out again. Resolves with the shared ID of the list in the category.
   * @param {string} sharedId @param {string} categoryId @param {number} [index]
   */
  async function moveIntoCategory(sharedId, categoryId, index = undefined) {
    const pointer = owned(sharedId);
    const destination = () => sync.workspace.categories.find(each => each.sharedCategoryId === categoryId);
    if (!isSharedList(pointer) || inSharedCategory(pointer) || !destination()) throw new SharedListError('missing');
    if ((destination()?.lists.length ?? 0) >= MAX_LISTS_PER_CATEGORY) throw new SharedListError('category-lists-full');
    if (movingIn.has(sharedId)) throw new SharedListError('not-now');
    movingIn.add(sharedId);
    try {
      const container = lists.get(sharedId)?.container;
      try { await container?.check({ round: {} }); } catch { /* As this device has it: what is missing follows below. */ }
      const found = container?.content;
      if (!found) throw new SharedListError('not-ready');
      // The copy's items get IDs of their own: for a while, or for longer if this stops in between, both lists are on
      // the boards of the people in both, and an ID there has to be one thing.
      const given = new Map();
      /** @param {string} id @returns {string} */
      const fresh = id => given.get(id) ?? given.set(id, uid()).get(id);
      const content = renamedContent(found, fresh);
      if (images?.take) await images.take(content.tasks, sharedId, { all: true });
      if (pointerOf(sync.workspace, sharedId)?.shared.owner !== owner || !destination()) throw new SharedListError('missing');
      const held = /** @type {Pointer} */ (pointerOf(sync.workspace, sharedId));
      const reminders = Object.fromEntries(Object.entries(held.reminders ?? {}).map(([id, reminder]) => [fresh(id), reminder]));
      const { list } = listOfOwn(sync.workspace, { ...held, reminders }, content);
      /** @type {List} */
      const own = { ...list, id: uid() };
      /** @param {Workspace} workspace @returns {Workspace} */
      const placed = workspace => ({
        ...workspace,
        categories: workspace.categories.map(each => each.sharedCategoryId === categoryId
          ? { ...each, lists: each.lists.toSpliced(index ?? each.lists.length, 0, own) } : each),
      });
      const staged = stampVersion(placed(sync.workspace));
      try { fitWorkspaceLimits(staged, now()); } catch { throw new SharedListError('not-saved'); }
      if (!validateState(staged) || !ctx.edit(placed)) throw new SharedListError('not-saved');
      // Takes the copy out again, for everyone in the category too when it had reached them.
      const undo = async () => {
        const copy = listsOf(sync.workspace).find(each => each.id === own.id);
        await ctx.categories.deleteList(categoryId, copy?.sharedId ?? await categoryListId(categoryId, own.id)).catch(() => {});
        ctx.edit(workspace => ({
          ...workspace, categories: workspace.categories.map(each => ({ ...each, lists: each.lists.filter(peer => peer.id !== own.id) })),
        }));
      };
      /** @type {string} */
      let copyId;
      try {
        const added = await ctx.categories.addList(categoryId, own.id);
        if (!added) throw new SharedListError('category-lists-full');
        copyId = added;
        await deleteForEveryone(sharedId);
      } catch (error) {
        await undo();
        throw error;
      }
      // Its owner keeps what they delete for everyone in their trash, and this list isn't gone: that goes again,
      // once the server has let go of the list, and what was deleted inside the list takes its place.
      /** @type {List[]} */
      const kept = [];
      /** @param {boolean} deletions */
      const settled = deletions => (/** @type {Workspace} */ workspace) => {
        const trash = workspace.trash.filter(entry => {
          if (entry.kind !== 'list' || entry.entity.id !== pointer.id) return true;
          kept.push(entry.entity);
          return Boolean(entry.entity.sharing);
        });
        const next = { ...workspace, trash };
        const into = destination();
        const carried = !deletions || !into ? [] : ownDeletions(next, /** @type {Pointer} */ (pointer), content, { categoryId: into.id, listId: own.id });
        return { ...next, trash: [...trash, ...carried].sort(oldestDeletedFirst) };
      };
      const fits = validateState(stampVersion(settled(true)(sync.workspace)));
      ctx.edit(settled(Boolean(destination()) && fits));
      // What someone changed in the list while it was moving goes into it where it is now.
      const last = kept.at(-1);
      const edited = last && renamedContent({ version: 1, name: last.name, tasks: last.tasks, trash: [] }, fresh).tasks;
      if (edited && !same(edited, own.tasks)) ctx.carry(copyId, own.tasks, edited);
      return copyId;
    } catch (error) {
      throw sharedListError(error);
    } finally {
      movingIn.delete(sharedId);
      ctx.tell();
    }
  }

  return {
    leftOut, moveIntoCategory,
    owned, ask, share, finishSharing, invite, notify, considerInvites, people, names,
    alone, takeBack, remove, leave, invites, accept, decline, blockSender, unblockSender, blockedSenders, finishDeleting, deleteForEveryone,
  };
}
