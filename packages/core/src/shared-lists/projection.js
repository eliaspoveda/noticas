import {
  fillSharedList, fitWorkspaceLimits, isSharedCategory, isSharedList, splitBoard, stampVersion, TRASH_LIMIT, uid,
} from '../model.js';
import { sharedCategoriesOnce } from '../shared-categories.js';
import { mergeSharedList, stampSharedList } from '../shared-list.js';
import { createSharedListContainer } from '../shared-list-sync.js';
import {
  arrange, changeList, changeListById, deletingIn, holderOf, idsOf, listsOf, markOf, mergeTrash,
  OWN_TEXTS, ownReminders, pinnedOf, pointerOf, pointersOf, renamedContent, restorePersonalIds,
  RETRY, same, sameWorkspace, separatePersonalIds, withoutItems, withoutReminder, workspaceIds,
} from './helpers.js';

/**
 * @import { Category, Item, List, SharedDeletion, SharedListContent, Workspace } from '../model.js'
 * @import { SharedPin } from '../shared-list-sync.js'
 * @import { MergeSides, SyncRound } from '../sync.js'
 * @import { ListEntry, MergeNotes, Move, Notice, Pointer, RoundContext, Row } from './state.js'
 *
 * @typedef {{ list: string, id: string, field: string, mark: string }} OwnText A text this device wrote, by its mark.
 * @typedef {{ removed: string[], added: string[] }} Moved What a container's waiting changes take out of it and put into it.
 */

/**
 * Board projection (`board`, `peek`, `save`), container lifecycle (`open`, `close`, `track`),
 * ID separation, move coordination, text tracking, and workspace merge hooks.
 * @param {import('./state.js').SharedListsContext} ctx
 * @returns {import('./state.js').SharedListsProjectionMethods}
 */
export function createSharedListsProjection(ctx) {
  const { config, state } = ctx;
  const { sync, client, owner, store, accountKeys, now, online, changed, notice, images, finishesSharing } = config;
  const {
    lists, floors, repinned, held, awaited, carried, renamed, boardIds, deleting, deleteTried, rounds, memberRounds,
  } = state;

  function tell() {
    if (state.telling || state.stopped) return;
    state.telling = true;
    queueMicrotask(() => {
      state.telling = false;
      if (state.stopped) return;
      try { changed(); } catch { /* The lists are kept either way. */ }
    });
  }

  /** @param {Notice} message */
  function say(message) {
    try { notice(message); } catch { /* A notice is never needed for the lists to work. */ }
  }

  /** @param {string} sharedId @returns {SharedPin | null} */
  function pins(sharedId) {
    // A list that is being shared has what will be pinned on its note until it becomes a pointer.
    const holder = holderOf(sync.workspace, sharedId);
    if (!holder) return null;
    const pinned = pinnedOf(holder);
    // An owner this device followed the list to stands from that moment, also while the workspace can't be saved.
    const followed = repinned.get(sharedId)?.pin;
    const from = followed?.handedOver && followed.handedOver.epoch > (pinned.handedOver?.epoch ?? 0) ? followed : pinned;
    return {
      owner: from.owner, signingKey: from.signingKey, epoch: Math.max(pinned.epoch, from.epoch, floors.get(sharedId) ?? 1),
      ...(from.handedOver ? { handedOver: from.handedOver } : {}),
    };
  }

  // A list that was handed to this account is its own at once, but the key it holds is still the one it was given
  // as someone the list was shared with, which it can't give to anyone. Until one of its devices has changed the
  // key, nobody is added to the list.
  /** @param {string} sharedId */
  const takingOver = sharedId => {
    const pin = pins(sharedId);
    return Boolean(pin?.handedOver && pin.owner === owner && pin.epoch <= pin.handedOver.epoch);
  };

  /**
   * Changes the workspace from here, not from the app's board. As for any change the person makes, the trash's
   * oldest deletions give way when the workspace would pass its size limit. Returns whether it was saved.
   * @param {(workspace: Workspace) => Workspace | null} change
   * @returns {boolean}
   */
  function edit(change) {
    const current = sync.workspace;
    const next = change(current);
    if (!next || next === current) return true;
    const fitted = { ...next };
    try { fitWorkspaceLimits(fitted, now()); } catch { /* Refused when it is saved. */ }
    try {
      if (sync.saveWorkspace(stampVersion(fitted)) === false) return false;
    } catch { return false; }
    tell();
    return true;
  }

  /** @param {string} sharedId @param {number} epoch */
  function raiseFloor(sharedId, epoch) {
    if (epoch <= (floors.get(sharedId) ?? 0)) return;
    floors.set(sharedId, epoch);
    edit(workspace => {
      const pointer = pointerOf(workspace, sharedId);
      return pointer && pointer.shared.epoch < epoch
        ? changeList(workspace, sharedId, list => ({ ...list, shared: { ...list.shared, epoch } })) : workspace;
    });
  }

  // A list shared to view only says so on its pointer, so every device of the person knows it while the grant
  // that says it can't be read: offline, or before the first look at the server. Only that role is noted, and
  // the note goes when a grant says otherwise.
  /** @param {string} sharedId @param {string | null} role */
  function noteRole(sharedId, role) {
    const viewer = role === 'viewer';
    const pointer = pointerOf(sync.workspace, sharedId);
    if (!pointer || Boolean(pointer.shared.viewer) === viewer) return;
    edit(workspace => !pointerOf(workspace, sharedId) ? workspace : changeList(workspace, sharedId, list => {
      const { viewer: _, ...pinned } = list.shared;
      return { ...list, shared: viewer ? { ...pinned, viewer: true } : pinned };
    }));
  }

  // Every list this account can read, without its contents, once for each round of checks.
  /** @param {SyncRound} [round] @returns {Promise<{ at: number, rows: Map<string, Row> }>} */
  async function fetchHeads(round, fresh = false) {
    if (!fresh && round?.syncHeads?.sharedLists) return { at: 0, rows: round.syncHeads.sharedLists };
    const at = ++state.fetches;
    if (!fresh && round?.listHeads) return { at: 0, rows: await round.listHeads };
    const { data, error } = await client.from('noticas_shared_lists')
      .select('id,owner_id,epoch,revision,rotation_due,category_id,deleted_at');
    if (error) throw error;
    const rows = new Map((data ?? []).map((/** @type {Row} */ row) => [row.id, row]));
    if (round) round.listHeads = Promise.resolve(rows);
    return { at, rows };
  }

  /**
   * @param {RoundContext | undefined} context
   * @param {ListEntry} entry
   * @param {string} sharedId
   * @returns {Promise<Map<string, Row>>}
   */
  async function heads(context, entry, sharedId) {
    const round = context?.round ?? {};
    let pending = rounds.get(round);
    if (!pending) rounds.set(round, pending = fetchHeads(round));
    let fetched = await pending;
    // A list set up after the rows were fetched is not taken for one that is gone.
    if (!fetched.rows.has(sharedId) && entry.opened >= fetched.at) {
      rounds.set(round, pending = fetchHeads(round, true));
      fetched = await pending;
    }
    return fetched.rows;
  }

  // Own grants for every list this account is on, plus every member grant for lists it owns (enforced by RLS),
  // fetched once per sync round instead of once per list.
  async function fetchMemberRows() {
    const at = ++state.fetches;
    const { data, error } = await client.from('noticas_list_members')
      .select('list_id,user_id,epoch,role,wrapped_key,signature,accepted_at');
    if (error) throw error;
    /** @type {Map<string, Row[]>} */
    const byList = new Map();
    for (const row of data ?? []) {
      let bucket = byList.get(row.list_id);
      if (!bucket) { bucket = []; byList.set(row.list_id, bucket); }
      bucket.push(row);
    }
    return { at, byList };
  }

  /**
   * @param {RoundContext | undefined} context
   * @param {ListEntry | undefined} entry
   * @param {string} sharedId
   * @returns {Promise<Row[]>}
   */
  async function listMembers(context, entry, sharedId) {
    const round = context?.round ?? {};
    let pending = memberRounds.get(round);
    if (!pending) {
      pending = fetchMemberRows();
      memberRounds.set(round, pending);
    }
    let fetched = await pending;
    if (!fetched.byList.has(sharedId) && entry && entry.opened >= fetched.at) {
      pending = fetchMemberRows();
      memberRounds.set(round, pending);
      fetched = await pending;
    }
    return fetched.byList.get(sharedId) ?? [];
  }

  /** @param {string} sharedId @param {string | null} [fallbackCategoryId] */
  function open(sharedId, fallbackCategoryId = null) {
    const existing = lists.get(sharedId);
    if (existing) return existing;
    // Whether the list is this account's own is noted while its pointer still says so: it decides what is kept
    // of the list when it goes.
    const entry = /** @type {ListEntry} */ (/** @type {Partial<ListEntry>} */ ({ shown: null, opened: ++state.fetches, reason: 'loading', own: pins(sharedId)?.owner === owner }));
    // A list in a shared category takes its key from the category, and the category does for it what a list's own
    // people, key and handovers would need.
    const categoryId = holderOf(sync.workspace, sharedId)?.shared?.category ?? fallbackCategoryId;
    entry.container = createSharedListContainer({
      id: sharedId, owner, client, store, online, now, accountKeys,
      category: categoryId ? {
        epoch: () => ctx.categories.epoch(categoryId),
        floor: () => ctx.categories.listFloor?.(categoryId, sharedId) ?? 1,
        key: epoch => ctx.categories.listKey(categoryId, sharedId, epoch),
        other: epoch => ctx.categories.otherKey(categoryId, sharedId, epoch),
        opened: (epoch, key, revision) => ctx.categories.opened(categoryId, sharedId, epoch, key, revision),
      } : null,
      pins: () => pins(sharedId),
      repin: (pin, members) => ctx.repin(sharedId, pin, members),
      grantFor: async context => {
        const rows = await listMembers(context, entry, sharedId);
        return rows.find(row => row.user_id === owner) ?? null;
      },
      heads: async context => {
        const rows = await heads(context, entry, sharedId);
        ctx.savePin(sharedId);
        // The server marks a list whose key someone who has gone still holds; the owner's devices change it.
        entry.due = Boolean(rows.get(sharedId)?.rotation_due);
        entry.epoch = rows.get(sharedId)?.epoch;
        const round = context?.round;
        if (categoryId) return rows;
        queueMicrotask(() => {
          ctx.considerRecord(sharedId, round); ctx.considerRotation(sharedId); ctx.considerInvites(sharedId); ctx.considerHandover(sharedId, round);
          // A list found gone that is still on the board, as while the workspace can't be taken in, is tried again.
          if (lists.get(sharedId) === entry && entry.container.status.mode === 'gone' && now() - (entry.tried ?? 0) > RETRY) void ctx.gone(sharedId);
        });
        return rows;
      },
      raiseFloor: epoch => raiseFloor(sharedId, epoch),
      noteRole: role => noteRole(sharedId, role),
      wake: delay => sync.wake(delay),
      canUpload: () => canUploadList(sharedId),
      changed: () => {
        if (lists.get(sharedId) !== entry) return;
        if (entry.container.status.mode === 'gone' && !categoryId) void ctx.gone(sharedId);
        // Only what changes the board is passed on: an upload that finished changes nothing the app shows.
        const reason = unavailable(entry);
        if (reason !== entry.reason) tell();
        entry.reason = reason;
      },
      applied: change => {
        if (lists.get(sharedId) !== entry) return;
        // A change that takes away more than the list's trash can hold: the copy from before it is kept first.
        const stays = new Set(change.content?.tasks.map(item => item.id));
        if (change.previous && change.previous.tasks.filter(item => !stays.has(item.id)).length > TRASH_LIMIT) {
          say({ kind: 'emptied', sharedId, name: change.previous.name, kept: ctx.keepRecovery(change.previous.name, change.previous, sharedId) });
        }
        ctx.settle(sharedId, change);
        ownReplaced(sharedId, change);
        dropReminders(sharedId, change.previous, change.content);
        tell();
      },
    });
    lists.set(sharedId, entry);
    sync.attach(entry.container);
    entry.container.load().then(tell, () => {});
    return entry;
  }

  /** @param {string} sharedId */
  function close(sharedId, forget = true) {
    const entry = lists.get(sharedId);
    if (!entry) return;
    lists.delete(sharedId);
    floors.delete(sharedId);
    repinned.delete(sharedId);
    sync.detach(sharedId);
    if (forget) void ctx.drop(sharedId, entry);
  }

  /** @param {Workspace} workspace */
  function track(workspace) {
    const wanted = new Set(pointersOf(workspace).map(({ list }) => list.sharedId));
    for (const id of wanted) {
      const entry = open(id);
      entry.listId = pointerOf(workspace, id)?.id ?? entry.listId;
      awaited.delete(id);
      // A list that is gone and could not leave the board, for want of room for its copy, is tried again.
      if (entry.container.status.mode === 'gone' && now() - (entry.tried ?? 0) > RETRY) void ctx.gone(id);
    }
    for (const id of [...lists.keys()]) if (!wanted.has(id) && !held.has(id) && !awaited.has(id)) close(id);
    // A list deleted for everyone that is still on the server is deleted there, by any of its owner's devices.
    if (finishesSharing && !state.stopped) {
      for (const [sharedId, note] of deletingIn(workspace)) {
        if (note.shared?.owner !== owner || deleting.has(sharedId) || now() - (deleteTried.get(sharedId) ?? -Infinity) < RETRY) continue;
        ctx.finishDeleting(sharedId).catch(() => {});
      }
    }
    // Sharing that was interrupted is finished, once, and so is a move between two containers.
    if (!state.resumed && !state.stopped) {
      state.resumed = true;
      if (finishesSharing) for (const list of listsOf(workspace)) if (list.sharing && !isSharedList(list)) ctx.finishSharing(list.id).catch(() => {});
      finishMoves().catch(() => {});
    }
    // Only a device that holds its workspace can tell which records nothing points to any more.
    if (!state.swept && !state.stopped && sync.hasWorkspace) {
      state.swept = true;
      ctx.sweep().catch(() => {});
    }
  }

  // A reminder is the person's own, kept on the pointer by task: one for a task that someone finished or deleted
  // goes, so it alerts nobody, and so does one for a task someone turned into a note.
  // The reminder is in the workspace and its task in the list, and the two arrive apart, so only a task this
  // device saw in the list, or sees finished in it, counts: one that isn't there yet keeps its reminder.
  /**
   * @param {string} sharedId
   * @param {SharedListContent | null | undefined} previous
   * @param {SharedListContent | null | undefined} content
   */
  function dropReminders(sharedId, previous, content) {
    const pointer = pointerOf(sync.workspace, sharedId);
    if (!pointer || !content) return;
    const reminders = pointer.reminders;
    if (!reminders) return;
    const before = new Set(previous?.tasks.map(item => item.id));
    const tasks = new Map(content.tasks.map(item => [item.id, item]));
    /** @param {string} id */
    const over = id => tasks.get(id)?.done ?? before.has(id);
    if (!Object.keys(reminders).some(over)) return;
    edit(workspace => changeList(workspace, sharedId, ({ reminders: kept = {}, ...list }) => {
      const left = Object.fromEntries(Object.entries(kept).filter(([id]) => !over(id)));
      return { ...list, ...(Object.keys(left).length ? { reminders: left } : {}) };
    }));
  }

  // A move between the workspace and a shared list, or between two shared lists, is a copy and then a removal:
  // the container that loses items is uploaded only after the one that gains them. What each waiting change
  // takes out of its container and puts into it is read from the copy the change started from.
  function workspaceMove() {
    const base = sync.pendingBase;
    if (!base) return null;
    const before = workspaceIds(base), kept = workspaceIds(sync.workspace, true), current = workspaceIds(sync.workspace);
    return { removed: [...before].filter(id => !kept.has(id)), added: [...current].filter(id => !before.has(id)) };
  }

  /** @param {ListEntry} entry @returns {Moved | null} */
  function listMove(entry) {
    const { container } = entry;
    /** @type {SharedListContent | null} */
    const base = container.pendingBase;
    /** @type {SharedListContent | null} */
    const content = container.content;
    if (!base || !content || !container.hasPendingChanges || container.status.mode === 'error') return null;
    const before = new Set(base.tasks.map(item => item.id)), kept = new Set(idsOf(content));
    return { removed: [...before].filter(id => !kept.has(id)), added: content.tasks.map(item => item.id).filter(id => !before.has(id)) };
  }

  /**
   * @param {Moved | null} losing
   * @param {Moved | null} gaining
   */
  const waitsFor = (losing, gaining) => Boolean(losing && gaining && losing.removed.some(id => gaining.added.includes(id)));

  /** Whether the workspace's waiting changes can be uploaded now. */
  function canUploadWorkspace() {
    const mine = workspaceMove();
    if (!mine?.removed.length) return true;
    for (const entry of lists.values()) {
      const theirs = listMove(entry);
      // When items went both ways, the workspace goes first.
      if (waitsFor(mine, theirs) && !waitsFor(theirs, mine)) return false;
    }
    return true;
  }

  /** @param {string} sharedId */
  function canUploadList(sharedId) {
    const entry = lists.get(sharedId);
    if (!entry) return true;
    // The pictures are in the list's folder before the items that show them.
    if (images?.ready && !images.ready(sharedId)) return false;
    const mine = listMove(entry);
    if (!mine?.removed.length) return true;
    if (waitsFor(mine, workspaceMove())) return false;
    for (const [otherId, other] of lists) {
      if (otherId === sharedId) continue;
      const theirs = listMove(other);
      if (waitsFor(mine, theirs) && !(waitsFor(theirs, mine) && sharedId < otherId)) return false;
    }
    return true;
  }

  // The same move on this device: the workspace is saved at once and a list's record a moment later, so what is
  // being moved is noted first, and a device that stopped in between finishes the move when it next starts.
  /**
   * @param {Workspace} current
   * @param {Workspace} workspace
   * @param {Map<string, SharedListContent>} contents
   * @returns {Move[]}
   */
  function movesIn(current, workspace, contents) {
    /** Where each item that leaves a container leaves from. @type {Map<string, string>} */
    const departing = new Map();
    const before = workspaceIds(current), after = workspaceIds(workspace, true);
    for (const id of before) if (!after.has(id)) departing.set(id, '');
    for (const [sharedId, content] of contents) {
      const shown = lists.get(sharedId)?.shown;
      if (!shown) continue;
      const kept = new Set(idsOf(content));
      for (const item of shown.tasks) if (!kept.has(item.id)) departing.set(item.id, sharedId);
    }
    if (!departing.size) return [];
    /** @type {Map<string, Move>} */
    const moves = new Map();
    /** @param {string} from @param {string} to @param {Item} item */
    const note = (from, to, item) => {
      const key = `${from}>${to}`;
      const move = moves.get(key) ?? { key: uid(), from, to, items: [] };
      moves.set(key, move);
      move.items.push(item);
    };
    for (const list of listsOf(workspace)) {
      if (isSharedList(list)) continue;
      for (const item of list.tasks) {
        const from = departing.get(item.id);
        if (from && !before.has(item.id)) note(from, '', item);
      }
    }
    for (const [sharedId, content] of contents) {
      const shown = lists.get(sharedId)?.shown;
      if (!shown) continue;
      const had = new Set(shown.tasks.map(item => item.id));
      for (const item of content.tasks) {
        if (had.has(item.id)) continue;
        // A personal task the board showed under another ID left the workspace under its own.
        const from = departing.get(item.id) ?? (departing.get(renamed.get(item.id) ?? item.id) === '' ? '' : undefined);
        if (from !== undefined && from !== sharedId) note(from, sharedId, item);
      }
    }
    return [...moves.values()];
  }

  /** @returns {Move[]} */
  const readMoves = () => {
    const noted = sync.readNote('moves');
    return Array.isArray(noted) ? noted.filter(move => move && typeof move.from === 'string' && typeof move.to === 'string' && Array.isArray(move.items)) : [];
  };

  /** @param {string[]} keys */
  function forgetMoves(keys) {
    const left = readMoves().filter(move => !keys.includes(move.key));
    sync.writeNote('moves', left.length ? left : null);
  }

  /** @param {Move} move @param {Map<string, boolean>} flushed */
  const moveConfirmed = (move, flushed) => {
    const ids = move.items.map(item => item.id);
    if (move.from && flushed.get(move.from) === false) return false;
    if (!move.to) return ids.every(id => workspaceIds(sync.workspace, true).has(id));
    if (!pointerOf(sync.workspace, move.to)) return true;
    if (flushed.get(move.to) === false) return false;
    const content = lists.get(move.to)?.container.content;
    const heldIds = content ? new Set(idsOf(content)) : null;
    return Boolean(heldIds && ids.every(id => heldIds.has(id)));
  };

  async function finishMoves() {
    const moves = readMoves();
    if (!moves.length) return;
    const settledMoves = [];
    for (const move of moves) {
      const ids = new Set(move.items.map(item => item.id));
      if (move.to) {
        if (!pointerOf(sync.workspace, move.to)) {
          // The list has left the board. What was on its way there is kept, unless the workspace still has it.
          const own = workspaceIds(sync.workspace, true);
          const lost = move.items.filter(item => !own.has(item.id));
          // A move this device has let go of meanwhile, as with a list shared with this person that left the board, keeps nothing.
          if (lost.length && readMoves().some(each => each.key === move.key)) ctx.keepRecovery('List', { tasks: lost }, move.to);
          settledMoves.push(move);
          continue;
        }
        const { container } = open(move.to);
        await container.load();
        const heldIds = new Set(container.content ? idsOf(container.content) : []);
        const missing = move.items.filter(item => !heldIds.has(item.id));
        if (missing.length) carry(move.to, [], missing);
      } else if (![...ids].every(id => workspaceIds(sync.workspace, true).has(id))) continue;
      // What gains the items holds them, so what they came from lets go of them.
      if (!move.from) edit(workspace => withoutItems(workspace, ids));
      else {
        const source = lists.get(move.from)?.container;
        await source?.load();
        /** @type {SharedListContent | null | undefined} */
        const content = source?.content;
        if (source && content?.tasks.some(item => ids.has(item.id))) {
          source.save(stampSharedList(content, { ...content, tasks: content.tasks.filter(item => !ids.has(item.id) && !ids.has(item.parentId ?? '')) }, now()));
        }
      }
      settledMoves.push(move);
    }
    const flushed = new Map();
    await Promise.all([...lists.entries()].map(async ([id, entry]) => {
      flushed.set(id, (await entry.container.flush()) !== false);
    }));
    const doneKeys = settledMoves.filter(move => moveConfirmed(move, flushed)).map(move => move.key);
    if (doneKeys.length) forgetMoves(doneKeys);
    tell();
  }

  // The text this device wrote into shared lists lately, by a short mark of each, so it knows its own when
  // someone else's device reports having replaced it unseen. Kept on the device, beside the workspace.
  /** @returns {OwnText[]} */
  const readTexts = () => {
    const noted = sync.readNote('texts');
    return Array.isArray(noted) ? noted.filter(text => text && typeof text.list === 'string' && typeof text.id === 'string') : [];
  };

  /** @param {string} sharedId @param {SharedListContent | null | undefined} previous @param {SharedListContent} stamped */
  function rememberTexts(sharedId, previous, stamped) {
    const before = new Map((previous?.tasks ?? []).map(item => [item.id, item]));
    /** @type {OwnText[]} */
    const written = [];
    for (const item of stamped.tasks) {
      const old = before.get(item.id);
      if (!old) continue;
      for (const field of /** @type {const} */ (['title', 'details'])) {
        if (old[field] !== item[field] && item[field]?.trim()) written.push({ list: sharedId, id: item.id, field, mark: markOf(item[field]) });
      }
    }
    if (!written.length) return;
    /** @param {OwnText} text */
    const again = text => written.some(other => other.list === text.list && other.id === text.id && other.field === text.field);
    sync.writeNote('texts', [...readTexts().filter(text => !again(text)), ...written].slice(-OWN_TEXTS));
  }

  // A replaced text that has just arrived and is this device's own: another person's device found the clash,
  // so this person is told where their text went.
  /**
   * @param {string} sharedId
   * @param {{ content: SharedListContent | null, previous?: SharedListContent | null, notes?: MergeNotes }} change
   */
  function ownReplaced(sharedId, { content, previous, notes }) {
    const texts = readTexts();
    if (!content || !texts.some(text => text.list === sharedId)) return;
    const had = new Set((previous?.trash ?? []).map(entry => entry.entity.id));
    /** @param {SharedDeletion} entry */
    const own = ({ entity, replaced }) => (/** @type {OwnText} */ text) => Boolean(replaced) && text.list === sharedId && text.id === replaced?.id
      && text.field === replaced.field && text.mark === markOf(String(entity[replaced.field] ?? ''));
    const arrived = content.trash.filter(entry => entry.replaced && !had.has(entry.entity.id) && texts.some(own(entry)));
    if (!arrived.length) return;
    sync.writeNote('texts', texts.filter(text => !arrived.some(entry => own(entry)(text))));
    // A clash this device found itself has been said already.
    const said = new Set((notes?.clashes ?? []).map(clash => clash.entry));
    const told = arrived.filter(entry => !said.has(entry.entity.id));
    if (told.length) say({ kind: 'replaced', sharedId, name: content.name, entry: told[0].entity.id, count: told.length });
  }

  // Why a list can't be shown now, or null when it can.
  /** @param {ListEntry} entry @returns {string | null} */
  function unavailable(entry) {
    const { container } = entry;
    if (!container.known || !container.content) return container.status.mode === 'error' ? 'error' : 'loading';
    // A list of this account's own that has just been found gone is shown until the workspace says what became of it.
    if (container.status.mode === 'gone' && entry.settling) return null;
    if (container.status.mode === 'error' || container.status.mode === 'gone') return container.status.mode;
    return null;
  }

  /**
   * The board for a workspace: every pointer filled in from its shared list, and the lists' deletions in the
   * trash. A workspace without shared lists is its own board.
   */
  function board(workspace = sync.workspace) {
    // A list or a category accepted on two devices at once is there twice once their workspaces meet. The first
    // stays.
    const seen = new Set();
    /** @type {Workspace} */
    const folded = sharedCategoriesOnce(workspace, now());
    if (folded !== workspace || pointersOf(workspace).some(({ list }) => seen.has(list.sharedId) || !seen.add(list.sharedId))) {
      seen.clear();
      /** @type {Workspace} */
      const once = { ...folded, categories: folded.categories.map(category => ({ ...category, lists: category.lists.filter(list => !isSharedList(list) || (!seen.has(list.sharedId) && seen.add(list.sharedId))) })) };
      if (workspace === sync.workspace) edit(() => once);
      workspace = once;
    }
    track(workspace);
    const pointers = pointersOf(workspace);
    if (!pointers.length) {
      state.lastBoard = workspace;
      return workspace;
    }
    // Which lists can be shown, and with which IDs.
    const shown = arrange(workspace, list => {
      const entry = /** @type {ListEntry} */ (lists.get(list.sharedId));
      const reason = unavailable(entry);
      return reason ? { reason } : { content: entry.container.content };
    });
    boardIds.clear();
    for (const { list } of pointers) {
      const entry = /** @type {ListEntry} */ (lists.get(list.sharedId));
      const { content, reason, back } = shown.get(list.sharedId) ?? {};
      entry.shown = reason ? null : content ?? null;
      entry.reason = reason === 'clash' ? unavailable(entry) : reason ?? null;
      if (back) boardIds.set(list.sharedId, back);
    }
    const sharedIds = new Set([...shown.values()].flatMap(({ shown: content }) => content ? idsOf(content) : []));
    const personal = separatePersonalIds(workspace, sharedIds, renamed);
    const trashes = [personal.trash];
    const categories = personal.categories.map(category => !category.lists.some(isSharedList) ? category : {
      ...category,
      lists: category.lists.map(list => {
        if (!isSharedList(list)) return list;
        const { shown: content, reason, reminders } = shown.get(/** @type {Pointer} */ (list).sharedId) ?? {};
        if (reason || !content) return { ...list, tasks: [], unavailable: reason ?? true };
        trashes.push(content.trash.map(entry => ({ ...entry, categoryId: category.id, listId: list.id, shared: list.sharedId })));
        return fillSharedList({ ...list, tasks: [], ...(reminders ? { reminders } : {}) }, content);
      }),
    });
    state.lastBoard = { ...personal, categories, trash: trashes.length > 1 ? mergeTrash(trashes) : personal.trash };
    return state.lastBoard;
  }

  /**
   * The workspace with the items of its shared lists filled in, for reading only: what reminders are made from.
   * A list that can't be shown has none.
   */
  function peek(workspace = sync.workspace) {
    if (!pointersOf(workspace).length) return workspace;
    // Every item goes by the ID the board shows it under, so a reminder names the same task everywhere.
    const shown = arrange(workspace, list => {
      const entry = lists.get(list.sharedId);
      return entry && !unavailable(entry) ? { content: entry.container.content } : { reason: 'unavailable' };
    });
    const personal = separatePersonalIds(workspace, [...shown.values()].flatMap(({ shown: content }) => content ? idsOf(content) : []));
    return {
      ...personal,
      categories: personal.categories.map(category => !category.lists.some(isSharedList) ? category : {
        ...category,
        lists: category.lists.map(list => {
          const { shown: content, reminders } = (isSharedList(list) && shown.get(/** @type {Pointer} */ (list).sharedId)) || {};
          return content ? fillSharedList({ ...list, tasks: [], ...(reminders ? { reminders } : {}) }, content) : list;
        }),
      }),
    };
  }

  // A board's shared lists, each under its own IDs, whatever the board showed its items under.
  /** @param {Map<string, SharedListContent>} shownContents @returns {Map<string, SharedListContent>} */
  function contentsOf(shownContents) {
    return new Map([...shownContents].map(([sharedId, content]) => {
      const back = boardIds.get(sharedId);
      return [sharedId, back ? renamedContent(content, id => back.get(id) ?? id) : content];
    }));
  }

  /**
   * This account's role on a list: as its grant says once that has been read, and until then 'viewer' for a
   * list its pointer notes as shared to view only. Null when nothing says.
   * @param {string} sharedId
   * @returns {string | null}
   */
  const roleOf = sharedId => lists.get(sharedId)?.container.role ?? (pointerOf(sync.workspace, sharedId)?.shared.viewer ? 'viewer' : null);

  // The first list shared with this account to view only whose name or items a board would change. Its
  // trash is left out: every change to a board drops the deletions that are past their time from each list's
  // trash, which is no change of the person's, and a deletion or a restore of theirs changes the items.
  /** @param {SharedListContent} content */
  const changeable = content => ({ name: content.name, tasks: content.tasks });
  /** @param {Map<string, SharedListContent>} contents @returns {string | null} */
  function changedViewOnly(contents) {
    for (const [sharedId, content] of contents) {
      const entry = lists.get(sharedId);
      if (!entry?.shown || roleOf(sharedId) !== 'viewer') continue;
      if (!same(changeable(stampSharedList(entry.shown, content, now())), changeable(entry.shown))) return sharedId;
    }
    return null;
  }

  /**
   * Whether a board the app is about to save changes a list that was shared with this account to view only: its
   * name or its items. The server would refuse the save, so the app refuses the change
   * and says why. The person's own reminders on its tasks are theirs and no change to the list. Returns the
   * list as the board has it, or null.
   * @param {Workspace} next
   * @returns {List | null}
   */
  function viewOnly(next) {
    const sharedId = changedViewOnly(contentsOf(splitBoard(next).lists));
    return sharedId ? next.categories.flatMap(category => category.lists).find(list => list.sharedId === sharedId) ?? null : null;
  }

  /**
   * Saves a board the app changed: the workspace's part in the workspace, and each shared list that changed in
   * that list. Returns whether everything was saved on this device.
   * @param {Workspace} next
   */
  function save(next, preferenceOnly = false) {
    const { workspace: split0, lists: shownContents } = splitBoard(next);
    // Each item of a shared list is saved under the list's own ID, whatever the board showed it under.
    const contents = contentsOf(shownContents);
    // Nothing of a board that changes a view-only list is saved: the app asks `viewOnly` first, and this holds
    // for whatever doesn't.
    if (changedViewOnly(contents)) return false;
    const parted = !boardIds.size ? split0 : {
      ...split0,
      categories: split0.categories.map(category => !category.lists.some(list => list.sharedId !== undefined && boardIds.has(list.sharedId)) ? category : {
        ...category,
        lists: category.lists.map(list => {
          const { sharedId, reminders } = list;
          const back = sharedId !== undefined && reminders && boardIds.get(sharedId);
          return back ? { ...list, reminders: Object.fromEntries(Object.entries(reminders).map(([id, reminder]) => [back.get(id) ?? id, reminder])) } : list;
        }),
      }),
    };
    // The board shows a personal task that shares its ID with a shared one under another ID. The workspace keeps
    // its own: saved under the board's, the task would stay behind as a second copy when a move that was still
    // on its way takes the first out of the workspace.
    const split = restorePersonalIds(parted, sync.workspace, renamed);
    if (!contents.size && !lists.size && split === next && !sync.workspace.categories.some(isSharedCategory) && !next.categories.some(isSharedCategory)) {
      const saved = sync.saveWorkspace(next, preferenceOnly);
      if (saved) state.lastBoard = next;
      return saved;
    }
    // The pointers are this module's: what is pinned comes from the workspace as it stands, and a pointer the
    // workspace no longer holds is not put back by a board drawn before it went.
    const current = sync.workspace;
    // What is pinned for a shared category is this module's too.
    /** @param {Category} category */
    const pinned = category => {
      if (!isSharedCategory(category)) return category;
      const was = current.categories.find(each => each.sharedCategoryId === category.sharedCategoryId);
      return was ? { ...category, sharedCategory: was.sharedCategory } : category;
    };
    const drawn = stampVersion({
      ...split,
      categories: split.categories.map(pinned).map(category => !category.lists.some(isSharedList) ? category : {
        ...category,
        lists: category.lists.flatMap(list => {
          if (!isSharedList(list)) return [list];
          const { sharedId } = /** @type {Pointer} */ (list);
          const pointer = pointerOf(current, sharedId);
          if (!pointer) return [];
          const epoch = Math.max(pointer.shared.epoch, floors.get(sharedId) ?? 1);
          // The board made the reminders from the tasks it showed. One for a task this device has not been given
          // yet, set on another of the person's devices, had no task to show on and stays where it is.
          const shownTasks = lists.get(sharedId)?.shown?.tasks;
          const waiting = shownTasks && pointer.reminders ? Object.entries(pointer.reminders).filter(([id]) => !shownTasks.some(item => item.id === id)) : [];
          const reminders = waiting.length ? { reminders: { ...Object.fromEntries(waiting), ...list.reminders } } : {};
          return [{ ...list, ...reminders, shared: epoch === pointer.shared.epoch ? pointer.shared : { ...pointer.shared, epoch } }];
        }),
      }),
    });
    // What the board changed in a shared category goes to the category's content and the server as well.
    const fixed = ctx.categories.saved(current, drawn);
    const workspace = fixed === drawn ? drawn : stampVersion(fixed);
    const moves = movesIn(current, workspace, contents);
    const inbound = moves.filter(move => move.to);
    const outbound = moves.filter(move => !move.to);
    /** @type {Map<string, Set<string>>} */
    const deferredByList = new Map();
    for (const move of outbound) {
      let ids = deferredByList.get(move.from);
      if (!ids) deferredByList.set(move.from, ids = new Set());
      for (const item of move.items) ids.add(item.id);
    }
    /** @param {SharedListContent} shown @param {SharedListContent} content @param {Set<string>} ids */
    const withKeptTasks = (shown, content, ids) => {
      const have = new Set(idsOf(content));
      const restore = shown.tasks.filter(item => (ids.has(item.id) || ids.has(item.parentId ?? '')) && !have.has(item.id));
      if (!restore.length) return content;
      const tasks = [...content.tasks];
      for (const item of restore) {
        const at = shown.tasks.indexOf(item);
        tasks.splice(Math.min(at, tasks.length), 0, item);
      }
      return { ...content, tasks };
    };
    if (inbound.length) sync.writeNote('moves', [...readMoves(), ...inbound]);
    let behind = false;
    /** @param {string} sharedId @param {SharedListContent} content */
    const writeListContent = (sharedId, content) => {
      const entry = lists.get(sharedId);
      if (!entry?.shown || !pointerOf(workspace, sharedId)) return;
      const stamped = stampSharedList(entry.shown, content, now());
      if (same(stamped, entry.shown)) return;
      // All that can differ in a view-only list here is its trash, tidied by age on the board. That is for the
      // devices of the people who can edit to save: this one's save would be refused.
      if (roleOf(sharedId) === 'viewer') return;
      rememberTexts(sharedId, entry.shown, stamped);
      // Its container has contents, as the board shows them.
      const latest = /** @type {SharedListContent} */ (entry.container.content);
      if (latest === entry.shown) {
        entry.container.save(stamped);
        entry.shown = stamped;
        return;
      }
      // The list moved on after the board was drawn: the change is merged into it like another person's.
      const merged = mergeSharedList(entry.shown, stamped, latest, now());
      if (merged.content && !same(merged.content, latest)) entry.container.save(merged.content);
      ctx.settle(sharedId, { notes: merged, lost: merged.content ? undefined : stamped });
      behind = true;
    };
    // Save destination shared lists first so an item moving between lists reaches the destination before leaving its source.
    const inboundTargets = new Set(inbound.map(move => move.to));
    const orderedContents = [...contents.entries()].sort(([a], [b]) => Number(inboundTargets.has(b)) - Number(inboundTargets.has(a)));
    for (const [sharedId, content] of orderedContents) {
      const entry = lists.get(sharedId);
      if (!entry?.shown || !pointerOf(workspace, sharedId)) continue;
      const deferred = deferredByList.get(sharedId);
      writeListContent(sharedId, deferred ? withKeptTasks(entry.shown, content, deferred) : content);
    }
    const saved = sameWorkspace(workspace, current) ? true : sync.saveWorkspace(workspace, preferenceOnly);
    if (saved) {
      state.lastBoard = next;
      ctx.categories.send(current, workspace);
      if (outbound.length) {
        sync.writeNote('moves', [...readMoves(), ...outbound]);
        for (const sharedId of deferredByList.keys()) {
          const content = contents.get(sharedId);
          if (content) writeListContent(sharedId, content);
        }
      }
    }
    if (moves.length) {
      const touchedIds = [...new Set(moves.flatMap(move => [move.from, move.to]).filter(Boolean))];
      void Promise.all(touchedIds.map(async id => /** @type {const} */ ([id, (await lists.get(id)?.container.flush()) !== false])))
        .then(results => {
          if (!saved) return;
          const flushed = new Map(results);
          const completed = moves.filter(move => moveConfirmed(move, flushed)).map(move => move.key);
          if (completed.length) forgetMoves(completed);
        }, () => {});
    }
    track(sync.workspace);
    if (behind) tell();
    return saved;
  }

  /**
   * Applies edits made to a list's items in the workspace to the shared list those items have since moved into,
   * by item ID. `started` are the items as they were before the edits and `items` as they are after.
   * @param {string} sharedId @param {Item[]} started @param {Item[]} items @param {{ name?: string, categoryId?: string | null }} [list]
   */
  function carry(sharedId, started, items, { name, categoryId = null } = {}) {
    const pointer = pointerOf(sync.workspace, sharedId);
    const entry = open(sharedId, categoryId ?? holderOf(sync.workspace, sharedId)?.shared?.category ?? null);
    if (!pointer) awaited.add(sharedId);
    const reminders = ownReminders(items);
    /** @param {Item[]} tasks */
    const as = tasks => ({ version: 1, name: name ?? pointer?.name ?? 'List', tasks: tasks.map(withoutReminder), trash: [] });
    const base = as(started);
    const edited = stampSharedList(base, as(items), now());
    const latest = entry.container.content;
    if (!latest) entry.container.save(edited, base);
    else {
      const merged = mergeSharedList(base, edited, latest, now());
      if (merged.content && !same(merged.content, latest)) entry.container.save(merged.content, entry.container.known ? undefined : base);
      ctx.settle(sharedId, { notes: merged, lost: merged.content ? undefined : edited });
    }
    if (pointer && Object.keys(reminders).length) {
      edit(workspace => changeList(workspace, sharedId, list => ({ ...list, reminders: { ...reminders, ...list.reminders } })));
    }
    const withImages = items.filter(item => item.images?.length);
    if (withImages.length) {
      if (images?.queue) images.queue(withImages, sharedId, '');
      else if (images?.copy) void images.copy(withImages, sharedId);
    }
    tell();
  }

  /**
   * For the workspace's merge: a list that one side holds as its own and the other as a pointer has been shared
   * since the two parted. The edits made to its items on the side that still holds them go into the shared list
   * by item ID, instead of meeting the pointer as edits to deleted items.
   * @param {Workspace} base
   * @param {Workspace} device
   * @param {Workspace} cloud
   * @returns {MergeSides | null}
   */
  function beforeMerge(base, device, cloud) {
    /** @param {Workspace} workspace */
    const index = workspace => new Map(listsOf(workspace).map(list => [list.id, list]));
    const [before, mine, theirs] = [base, device, cloud].map(index);
    /** @type {{ sharedId: string, categoryId: string | null, started: Item[], items: Item[], name: string }[]} */
    const moves = [];
    /** @type {MergeSides} */
    const sides = { device, cloud };
    let settled = false;
    /** @param {'device' | 'cloud'} side @param {List} list */
    const stands = (side, list) => {
      const other = side === 'cloud' ? 'device' : 'cloud';
      sides[other] = changeListById(sides[other], list.id, () => list);
      settled = true;
    };
    for (const [id, list] of mine) {
      const other = theirs.get(id);
      if (!other) continue;
      const started = before.get(id);
      if (isSharedList(list) && isSharedList(other)) {
        // Taken back and shared again on one side, while the other still has the pointer to the shared list
        // that is gone: the newer pointer stands whole, with nothing of the old one's pins.
        if (list.sharedId !== other.sharedId) stands(started?.sharedId === other.sharedId ? 'device' : 'cloud', started?.sharedId === other.sharedId ? list : other);
        continue;
      }
      if (isSharedList(list) === isSharedList(other)) continue;
      const [pointer, plain, side] = /** @type {[Pointer, List, 'device' | 'cloud']} */ (isSharedList(list) ? [list, other, 'cloud'] : [other, list, 'device']);
      if (started && isSharedList(started) && started.sharedId === pointer.sharedId) {
        // The pointer was there before the two parted, so the list was not shared since: its owner took it back,
        // or deleted it for everyone and restored it. It stands as the owner's own, with the items it came back with.
        stands(side, plain);
        continue;
      }
      moves.push({
        sharedId: pointer.sharedId, categoryId: pointer.shared?.category ?? null,
        started: started && !isSharedList(started) ? started.tasks : [], items: plain.tasks, name: pointer.name,
      });
      sides[side] = changeListById(sides[side], id, () => ({ ...pointer }));
    }
    if (!moves.length && !settled) return null;
    return {
      ...sides,
      merged() {
        for (const { sharedId, started, items, ...list } of moves) {
          const key = JSON.stringify([sharedId, started, items]);
          if (carried.has(key)) continue;
          carried.add(key);
          carry(sharedId, started, items, list);
        }
      },
    };
  }

  // The contents a list of the workspace has as a shared list.
  /** @param {List} list */
  const contentOf = list => stampSharedList(null, { version: 1, name: list.name, tasks: list.tasks.map(withoutReminder), trash: [] }, now());

  return {
    tell, say, pins, takingOver, edit, raiseFloor, noteRole, fetchHeads, heads, listMembers, open, close, track,
    canUploadWorkspace, readMoves, forgetMoves, unavailable, board, peek, roleOf, viewOnly, save, carry, beforeMerge, contentOf,
  };
}
