// The shared lists on an account's board.
//
// The workspace holds a pointer for each shared list (model.js), and each list's contents are a container of
// their own beside the workspace (shared-list-sync.js). This puts the two together for the apps: `board()` is
// the workspace with every pointer filled in from its list, and `save(board)` takes a changed board apart again,
// saving what belongs to the workspace there and what belongs to a shared list in that list alone, so a change
// to a shared list uploads only that list.
//
// What is pinned for a list, its owner, the owner's signing key and the epoch floor, is this module's to keep:
// a board is never trusted to carry it, so a board drawn before the floor was raised can't lower it again.
import { createSharedCategories } from './shared-categories.js';
import { createSharedListsHandovers } from './shared-lists/handovers.js';
import {
  listAsWorkspace, listFromCopy, listOfOwn, ownReminders, ownWorkspace, restoredWorkspace, SharedListError,
} from './shared-lists/helpers.js';
import { createSharedListsInvites } from './shared-lists/invites.js';
import { createSharedListsProjection } from './shared-lists/projection.js';
import { createSharedListsRecovery } from './shared-lists/recovery.js';
import { createSharedListsRotation } from './shared-lists/rotation.js';
import { createSharedListsState } from './shared-lists/state.js';
import { trustedStamp } from './trusted-time.js';

export { SharedListError, listAsWorkspace, listFromCopy, ownWorkspace, restoredWorkspace };

/**
 * @param {{
 *   sync: any, client: any, owner: string, store: import('./record-store.js').RecordStore,
 *   accountKeys: (context?: any) => Promise<{ publicKey: string, privateKey: CryptoKey, signingPublicKey: string, signingKey: CryptoKey }>,
 *   now?: () => number, online?: () => boolean, changed?: () => void, notice?: (notice: Record<string, any>) => void,
 *   leaves?: boolean, finishesSharing?: boolean, rotates?: boolean,
 *   images?: { copy: (items: any[], sharedId: string) => Promise<void>, queue?: (items: any[], sharedId: string, from?: string) => void, empty: (sharedId: string) => Promise<void>, ready?: (sharedId: string) => boolean, take?: (items: any[], sharedId: string, options?: { all?: boolean }) => Promise<void> } | null,
 * }} options
 * `sync` is the sync engine that holds the workspace. `accountKeys` gives the account's key pairs, opened with the
 * workspace key. `changed` runs when the board has changed underneath the app: a shared list's contents arrived or
 * were merged, a list became available or unavailable, or something pinned was saved in the workspace. The app
 * then takes `board()` again. `notice` hands over what the person should be told. `images`, where pictures are kept
 * as files, copies a list's pictures into the list's folder (`copy(items, sharedId)`), empties that folder
 * (`empty(sharedId)`), says whether the folder has every picture this device still owes it (`ready(sharedId)`):
 * a list's contents are uploaded only once it has, and copies a list's pictures from its folder into the account's
 * own (`take(items, sharedId)`), as before its owner deletes the list for everyone and keeps it in the trash. `leaves` is whether a list that is gone for this account leaves
 * the board here, with a recovery copy and a notice: the command line, which can show neither, leaves that to the apps.
 * `finishesSharing` is whether this device carries on with sharing that was interrupted on one of the person's
 * devices: the command line, which holds no pictures to put into the list's folder, leaves that to the apps too.
 */
export function createSharedLists({
  sync, client, owner, store, accountKeys, now = () => trustedStamp(Date.now()), online, changed = () => {}, notice = () => {}, images = null, leaves = true,
  finishesSharing = true, rotates = true,
}) {
  const config = { sync, client, owner, store, accountKeys, now, online, changed, notice, images, leaves, finishesSharing, rotates };
  const state = createSharedListsState();
  const ctx = /** @type {import('./shared-lists/state.js').SharedListsContext} */ (/** @type {unknown} */ ({ config, state }));

  Object.assign(ctx, createSharedListsProjection(ctx));
  Object.assign(ctx, createSharedListsRecovery(ctx));
  Object.assign(ctx, createSharedListsHandovers(ctx));
  Object.assign(ctx, createSharedListsInvites(ctx));
  Object.assign(ctx, createSharedListsRotation(ctx));

  // The shared categories on the board (shared-categories.js). Their check runs before the lists': a list in one
  // takes its key from the category.
  /** @type {import('./shared-categories/coordinator.js').SharedListsCoordinator} */
  const coordinator = {
    edit: change => ctx.edit(change),
    tell: () => ctx.tell(),
    say: message => ctx.say(message),
    listEntry: sharedId => state.lists.get(sharedId),
    openList: (sharedId, categoryId) => ctx.open(sharedId, categoryId),
    carry: (sharedId, started, items) => ctx.carry(sharedId, started, items),
    contentOf: list => ctx.contentOf(list),
    ownReminders,
    listOfOwn,
    error: (code, cause) => new SharedListError(code, cause),
  };
  const categories = createSharedCategories({
    sync, client, owner, store, accountKeys, now, online, images, rotates, leaves, finishes: finishesSharing, coordinator,
  });
  ctx.categories = categories;
  sync.attach(categories.container);

  return {
    board: ctx.board, peek: ctx.peek, save: ctx.save, carry: ctx.carry, pins: ctx.pins, beforeMerge: ctx.beforeMerge,
    share: ctx.share, invite: ctx.invite, people: ctx.people, names: ctx.names, invites: ctx.invites,
    accept: ctx.accept, decline: ctx.decline, blockSender: ctx.blockSender, unblockSender: ctx.unblockSender, blockedSenders: ctx.blockedSenders,
    deleteForEveryone: ctx.deleteForEveryone, remove: ctx.remove,
    leave: ctx.leave, rotate: ctx.rotate, takeBack: ctx.takeBack, leftOut: ctx.leftOut, moveIntoCategory: ctx.moveIntoCategory,
    heir: ctx.heir, heirs: ctx.heirs, askToTakeOver: ctx.askToTakeOver, handoverRequest: ctx.handoverRequest,
    withdrawHandover: ctx.withdrawHandover, ownedLists: ctx.ownedLists,
    canUploadWorkspace: ctx.canUploadWorkspace,
    /** Whether `board` is the one last made or saved here: nothing in it waits to be saved. */
    saved: candidate => candidate === state.lastBoard,
    /** The shared lists whose contents changed since the app last took the board. */
    get behind() { return [...state.lists.values()].some(entry => entry.shown && entry.container.content !== entry.shown); },
    /** The container of a shared list on the board. */
    list: sharedId => state.lists.get(sharedId)?.container ?? null,
    /** This account's role on a list, once its grant has been opened. */
    role: ctx.roleOf, viewOnly: ctx.viewOnly,
    /** Keeps a list's container while it has no pointer yet, and lets it go again. */
    hold(sharedId) { state.held.add(sharedId); return ctx.open(sharedId).container; },
    release(sharedId) { state.held.delete(sharedId); ctx.track(sync.workspace); },
    edit: ctx.edit,
    /** The recovery copies of shared lists that are kept in the record store, shaped like the sync engine's. */
    recoveries: () => [...state.copies.values()],
    removeRecovery: ctx.removeCopy,
    /** Shared categories (shared-categories.js), by the category's shared ID except `shareCategory`. */
    shareCategory: categories.share, inviteToCategory: categories.invite, categoryPeople: categories.people,
    removeFromCategory: categories.remove, rotateCategory: categories.rotate, categoryOffers: categories.offers,
    acceptCategory: categories.accept, declineCategory: categories.decline, leaveCategory: categories.leave,
    deleteCategoryForEveryone: categories.deleteForEveryone, categoryDeletePlan: categories.deletePlan, takeBackCategory: categories.takeBack,
    categoryRoom: categories.room, categoryShareCheck: categories.shareCheck,
    /** A new list that is being named waits out of a shared category, until it is named or discarded. */
    holdNewList: categories.holdList, releaseNewList: categories.nameList,
    moveOutOfCategory: categories.moveOut, restoreCategoryList: categories.restoreList, purgeCategoryList: categories.purgeList, deletedCategoryLists: categories.deletedLists,
    categoryRole: categories.role, categoryStatus: categories.status, categoryRevision: categories.revision,
    stop() {
      state.stopped = true;
      categories.stop();
      sync.detach?.(categories.container.id);
    },
  };
}
