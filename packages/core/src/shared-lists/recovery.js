import { inSharedCategory, isSharedCategory, isSharedList, uid } from '../model.js';
import { isCategoryRecord } from '../shared-categories.js';
import { serializeBackup } from '../workspace-backup.js';
import { changeList, COPY, holderOf, listAsWorkspace, pointerOf, SETTLE_WAIT } from './helpers.js';

/**
 * @import { Item, List, SharedListContent } from '../model.js'
 * @import { KeptCopy, ListEntry, MergeNotes, Pointer } from './state.js'
 */

/**
 * Gone-list handling, recovery copy creation & storage, sweep, merge settlement notices, and gone notices.
 * @param {import('./state.js').SharedListsContext} ctx
 * @returns {import('./state.js').SharedListsRecoveryMethods}
 */
export function createSharedListsRecovery(ctx) {
  const { config, state } = ctx;
  const { sync, client, owner, store, now, leaves } = config;
  const { lists, held, remembered, awaited, leaving, copies } = state;

  // The workspace no longer points to a list this device holds: the person's other device saw that it is gone,
  // or took it off the board. On the owner's devices, what this device changed in it and never sent is kept as
  // a recovery copy before the record goes, and the person is told, as when this device finds the list gone
  // itself. Of a list that was shared with this person nothing is kept, whether its owner deleted it for
  // everyone, took this person off it, or the person left it on another device; they are told when that takes
  // changes of theirs with it.
  /** @param {string} sharedId @param {ListEntry} entry */
  async function drop(sharedId, entry) {
    const { container } = entry;
    await container.load();
    const content = container.content;
    // A list that is this person's own now, taken back or deleted for everyone by another of their devices, is
    // theirs also when this device still had someone else pinned as its owner, as when it was handed to them.
    const own = entry.own || ownNow(entry);
    if (leaves && !entry.kept && !own && container.unsent && content) {
      ctx.say({ kind: 'gone', sharedId, name: content.name, kept: false, reason: await reasonGone(sharedId) });
    } else if (leaves && !entry.kept && container.unsent && content) {
      const kept = await keepCopy(content.name, content);
      if (!kept) {
        // No room for the copy: the record stays on this device, and the next start tries again.
        container.stop();
        ctx.say({ kind: 'gone', sharedId, name: content.name, kept: false, unsent: true, stays: true });
        return;
      }
      ctx.say({ kind: 'gone', sharedId, name: content.name, kept: true, unsent: true });
    }
    await container.remove();
    if (!own) forgetCopies(sharedId);
  }

  // A list that was shared with this person has left their board: the copies this device kept of it along the way,
  // as before a change that took away more than its trash holds, go with it, and so do moves into it still to be
  // finished, since nothing of a list shared with someone stays with them once they are no longer on it.
  /** @param {string} sharedId */
  function forgetCopies(sharedId) {
    for (const copy of sync.recoveries()) if (copy.sharedId === sharedId) sync.removeRecovery(copy.id);
    for (const copy of [...copies.values()]) if (copy.sharedId === sharedId) void removeCopy(copy.id);
    const moves = ctx.readMoves().filter(move => move.to === sharedId);
    if (moves.length) ctx.forgetMoves(moves.map(move => move.key));
  }

  // Whether the workspace holds as a list of the person's own, on the board or in the trash, the list that the
  // pointer of `entry` was: the pointer's list keeps its ID when the list is taken back or deleted for everyone.
  /** @param {ListEntry} entry @returns {boolean} */
  function ownNow(entry) {
    if (!entry.listId) return false;
    /** @param {List} list */
    const own = list => list.id === entry.listId && !isSharedList(list);
    const { categories, trash = [] } = sync.workspace;
    return categories.some(category => category.lists.some(own))
      || trash.some(each => each.kind === 'list' ? own(each.entity) : each.kind === 'category' && each.entity.lists.some(own));
  }

  // Records left in the store by a device that stopped before it could let go of them are let go of now, with a
  // recovery copy for one that holds changes never sent. The recovery copies the store holds are read here too.
  async function sweep() {
    for (const id of await store.ids()) {
      if (state.stopped) return;
      if (isCategoryRecord(id)) continue;
      if (id.startsWith('accepted-list:') || id.startsWith('accepted-category:')) {
        const stored = await store.get(id).catch(() => null);
        const at = Number(stored?.record?.at);
        if (Number.isFinite(at) && at > 0 && now() - at >= 30 * 24 * 60 * 60 * 1000) {
          await store.remove(id).catch(() => {});
        }
        continue;
      }
      if (!id.startsWith(COPY) && (lists.has(id) || held.has(id) || awaited.has(id) || holderOf(sync.workspace, id))) continue;
      const stored = await store.get(id).catch(() => null);
      if (!stored) continue;
      if (id.startsWith(COPY)) {
        const copy = stored.record?.copy;
        if (typeof copy?.backup === 'string') {
          const savedAt = Number(copy.savedAt);
          if (Number.isFinite(savedAt) && savedAt > 0 && now() - savedAt >= 30 * 24 * 60 * 60 * 1000) {
            await store.remove(id).catch(() => {});
          } else {
            copies.set(id, { id, ...copy });
          }
        }
        continue;
      }
      if (lists.has(id) || held.has(id) || awaited.has(id) || holderOf(sync.workspace, id)) continue;
      const { content, pending } = stored.record ?? {};
      if (leaves && pending && content) {
        const kept = await keepCopy(content.name, content);
        ctx.say({ kind: 'gone', sharedId: id, name: content.name, kept, unsent: true, stays: !kept });
        if (!kept) continue;
      }
      if (!lists.has(id) && !held.has(id) && !awaited.has(id) && !holderOf(sync.workspace, id)) await store.remove(id).catch(() => {});
    }
  }

  // `sharedId` names the shared list the copy was made of, so that the copy goes with it when the list leaves the
  // board of someone it was shared with.
  /** @param {string} name @param {{ tasks: Item[] }} content @param {string} [sharedId] @returns {boolean} */
  function keepRecovery(name, content, sharedId) {
    try { return sync.keepListRecovery(crypto.randomUUID(), name, listAsWorkspace(name, content), sharedId); } catch { return false; }
  }

  /** @param {string} id */
  async function removeCopy(id) {
    if (!id.startsWith(COPY)) return;
    await store.remove(id);
    copies.delete(id);
  }

  // A recovery copy of a whole list, which can be as large as the list: when there is no room for it beside the
  // workspace, it goes into the record store, where the list itself was kept.
  /** @param {string} name @param {{ tasks: Item[] }} content @returns {Promise<boolean>} */
  async function keepCopy(name, content) {
    if (keepRecovery(name, content)) return true;
    const id = `${COPY}${crypto.randomUUID()}`;
    try {
      const copy = { side: 'list', name, savedAt: now(), backup: serializeBackup(listAsWorkspace(name, content)) };
      if (await store.put(id, { copy }, null) === false) return false;
      copies.set(id, { id, ...copy });
      return true;
    } catch { return false; }
  }

  /**
   * What a merge left out of a shared list is not dropped without a word.
   * @param {string} sharedId
   * @param {{ notes?: MergeNotes, lost?: SharedListContent }} change
   */
  function settle(sharedId, { notes, lost }) {
    const pointer = pointerOf(sync.workspace, sharedId);
    const name = lists.get(sharedId)?.container.content?.name ?? pointer?.name ?? '';
    // This device and someone else changed the same text unseen: its person is the one asked which to keep.
    if (notes?.clashes?.length) ctx.say({ kind: 'clash', sharedId, name, clashes: notes.clashes });
    if (notes?.overflow?.length) {
      // The list had no room for what this device added: it goes into a personal list next to it.
      const items = notes.overflow.map(({ at, ...item }) => item);
      const beside = { id: uid(), name: pointer?.name ?? name, tasks: items.map(({ parentId, ...item }) => items.some(other => other.id === parentId) ? { ...item, parentId } : item) };
      const placed = pointer && ctx.edit(workspace => ({
        ...workspace,
        categories: workspace.categories.map(category => !category.lists.some(list => list.sharedId === sharedId) ? category
          : { ...category, lists: category.lists.flatMap(list => list.sharedId === sharedId ? [list, beside] : [list]) }),
      }));
      const kept = placed || keepRecovery(name, { tasks: items });
      ctx.say({ kind: 'overflow', sharedId, name, placed: Boolean(placed), kept: Boolean(kept), count: items.length });
    }
    if (lost) ctx.say({ kind: 'lost', sharedId, name, kept: keepRecovery(name, lost, sharedId) });
  }

  // The list is gone for this account: its owner deleted it, or the account is no longer on it. The copy this
  // device holds, with anything that was still to upload, is kept among its recovery copies, and only then does
  // the list leave the board. With no room for the copy the list stays, shown as not available, the person is
  // told why, and it is tried again.
  /** @param {string} sharedId */
  async function gone(sharedId) {
    const entry = lists.get(sharedId);
    const pointer = pointerOf(sync.workspace, sharedId);
    // A list in a shared category leaves the board as the category's content says.
    if (!leaves || !entry || !pointer || inSharedCategory(pointer) || held.has(sharedId) || awaited.has(sharedId) || leaving.has(sharedId)) return;
    leaving.add(sharedId);
    entry.tried = now();
    try {
      const content = entry.container.content;
      const name = content?.name ?? pointer.name ?? '';
      // A list is gone for someone it was shared with because its owner deleted it for everyone or took them
      // off it, and then they keep nothing of it: no copy is made on their devices. On the owner's own other
      // devices the list goes the same way, except that what a device changed and never sent is kept as a
      // recovery copy first.
      const own = entry.own = pointer.shared.owner === owner;
      // A list handed to this person that their other device took back as their own may still have its old
      // owner pinned here: what this device had not sent is then only kept once the workspace says so.
      if ((own || entry.container.unsent) && !entry.settled) {
        // Another of the owner's devices deleted the list for everyone or took it back, and what it did with
        // the list is in the workspace it saved. This device looks at the cloud's workspace once more before it
        // lets go of the pointer itself, and shows the list as it has it until then.
        entry.foundGone ??= now();
        entry.settling = now() - entry.foundGone < SETTLE_WAIT;
        try { await sync.refresh(); } catch { /* Not known: the list stays. */ }
        // Until the workspace is the cloud's, as while the app can't take a newer one in, the list stays on the
        // board and is tried again: it never leaves the board on the way. It is shown as this device has it for a
        // short while, and then as not available, so that nobody goes on editing a list that is gone without a word.
        if (!sync.inStep) {
          if (now() - entry.foundGone >= SETTLE_WAIT) entry.settling = false;
          return;
        }
        entry.settling = false;
        entry.settled = true;
        if (lists.get(sharedId) !== entry || state.stopped || entry.container.status.mode !== 'gone' || !pointerOf(sync.workspace, sharedId)) return;
      }
      const unsent = own && Boolean(content) && Boolean(entry.container.unsent);
      const kept = unsent && (entry.kept || await keepCopy(name, /** @type {SharedListContent} */ (content)));
      if (lists.get(sharedId) !== entry || state.stopped) return;
      if (unsent && !kept) {
        if (!entry.told) ctx.say({ kind: 'gone', sharedId, name, kept: false, unsent: true, stays: true });
        entry.told = true;
        return;
      }
      // Nothing more is to be kept of it when the record goes.
      entry.kept = true;
      if (entry.container.status.mode !== 'gone' || !pointerOf(sync.workspace, sharedId)) return;
      // The people in the record, to name whoever took the list over: the server's notice says who, and this
      // device remembers whom it last asked.
      const members = pointer.shared.members ?? [];
      const asked = remembered.get(sharedId)?.to_user;
      if (!ctx.edit(workspace => changeList(workspace, sharedId, () => null))) return;
      const notice = await noticeGone(sharedId);
      if (!own) {
        const into = notice.reason === 'list_deleted' && content ? await movedInto(content) : null;
        ctx.say({ kind: 'gone', sharedId, name, kept: false, reason: into ? 'moved' : notice.reason, ...(into ? { into } : {}) });
      }
      else if (notice.reason === 'handed_over') {
        const to = members.find(member => member.id === (notice.other ?? asked))?.email ?? '';
        ctx.say({ kind: 'taken', sharedId, name, to, kept: unsent });
      } else if (unsent) ctx.say({ kind: 'gone', sharedId, name, kept: true, unsent: true });
    } finally {
      leaving.delete(sharedId);
      // A list that stays after the wait is shown as gone from now on.
      if (lists.get(sharedId) === entry && !state.stopped) {
        const reason = ctx.unavailable(entry);
        if (reason !== entry.reason) {
          entry.reason = reason;
          ctx.tell();
        }
      }
    }
  }

  // The name of the shared category on this person's board that a list deleted for everyone was moved into, or null.
  // The copy there has the list's name and, where it had any, at least half of its items.
  /** @param {SharedListContent} content @returns {Promise<string | null>} */
  async function movedInto(content) {
    if (!sync.workspace.categories.some(isSharedCategory)) return null;
    await ctx.categories.check({ round: {} }).catch(() => {});
    const titles = content.tasks.map(item => item.title);
    for (const category of sync.workspace.categories.filter(isSharedCategory)) {
      for (const list of category.lists.filter(isSharedList)) {
        const { container } = ctx.open(/** @type {Pointer} */ (list).sharedId);
        if (!container.content) await container.check({ round: {} }).catch(() => {});
        /** @type {SharedListContent | null} */
        const found = container.content;
        if (found?.name !== content.name) continue;
        const there = new Set(found.tasks.map(item => item.title));
        if (titles.length ? titles.filter(title => there.has(title)).length * 2 >= titles.length : !there.size) return category.name;
      }
    }
    return null;
  }

  // Why a list went away from this account, as the server noted it for the person's app to say: 'removed' when
  // the owner took them off the list, 'list_deleted' when the owner deleted it for everyone, 'owner_deleted'
  // when the owner's account went, 'handed_over' when someone took over a list this account owned, with that
  // person as `other`. The note is cleared once read. A null reason when there is none, as when the person left
  // the list themself, or when it can't be read.
  /** @param {string} sharedId @returns {Promise<{ reason: string | null, other: string | null }>} */
  async function noticeGone(sharedId) {
    try {
      const row = await ctx.ask(client.from('noticas_list_notices').select('reason,other_user').eq('list_id', sharedId).eq('user_id', owner).maybeSingle());
      if (!row) return { reason: null, other: null };
      void client.rpc('noticas_clear_list_notice', { p_list_id: sharedId }).then(() => {}, () => {});
      return { reason: typeof row.reason === 'string' ? row.reason : null, other: typeof row.other_user === 'string' ? row.other_user : null };
    } catch { return { reason: null, other: null }; }
  }

  /** @param {string} sharedId */
  const reasonGone = async sharedId => (await noticeGone(sharedId)).reason;

  return { drop, forgetCopies, sweep, keepRecovery, removeCopy, keepCopy, settle, gone };
}
