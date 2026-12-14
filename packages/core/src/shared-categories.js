// The shared categories on an account's board, for createSharedLists (shared-lists.js).
//
// A shared category is a category of the workspace that carries `sharedCategoryId` and, under `sharedCategory`,
// what this account pinned for it: its owner, the owner's signing key and the epoch floor (model.js). Its lists
// are pointers like any shared list's, whose `shared.category` names the category, so the board fills them in
// and saves them the way it does every shared list. What the category adds is its content (shared-category.js):
// its name and icon, the order of its lists, every list's keys and the lists deleted in it, one encrypted row
// that everyone in the category reads and saves. The category's key comes in a grant signed by its owner, checked
// against the pinned owner as a list's grant is, and every list key comes from the content.
//
// This device keeps the workspace's category in step with the content: the lists the content holds and the
// server has a row for are on the board, in the content's order, under the content's name and icon. A change the
// person makes on the board goes the other way, into the content and the server, when the board is saved: a
// rename, a new order, a list added to the category or deleted from it. Those need a connection; without one the
// category shows the content as it was, and the person is told.
//
// Category content is saved straight to the server, never queued: a change that the server refuses or that can't
// be sent is undone on the board by the next look at the content.
import { resolveCoordinator } from './shared-categories/coordinator.js';
import { isCategoryRecord, sharedCategoriesOnce, unsharingIn } from './shared-categories/helpers.js';
import { createCategoryInvites } from './shared-categories/invites.js';
import { createCategoryLists } from './shared-categories/lists.js';
import { createCategoryReconcile } from './shared-categories/reconcile.js';
import { createCategoryRotation } from './shared-categories/rotation.js';
import { createSharedCategoriesState } from './shared-categories/state.js';
import { createCategorySync } from './shared-categories/sync.js';
import { createCategoryTeardown } from './shared-categories/teardown.js';

export { isCategoryRecord, unsharingIn, sharedCategoriesOnce };

/**
 * @param {{
 *   sync: any, client: any, owner: string, store: any, accountKeys: (context?: any) => Promise<any>, now: () => number, online?: () => boolean, leaves?: boolean,
 *   images: any, rotates: boolean, finishes: boolean,
 *   coordinator?: import('./shared-categories/coordinator.js').SharedListsCoordinator,
 *   edit?: (change: (workspace: any) => any) => boolean, tell?: () => void, say?: (message: any) => void,
 *   listEntry?: (sharedId: string) => any, openList?: (sharedId: string, categoryId?: string | null) => any,
 *   carry?: (sharedId: string, started: any[], items: any[]) => void, contentOf?: (list: any) => any,
 *   ownReminders?: (tasks: any[]) => Record<string, any>, error?: (code: string, cause?: any) => Error,
 *   listOfOwn?: (workspace: any, pointer: any, content: any) => { list: any, renamed: boolean },
 * }} env
 */
export function createSharedCategories(env) {
  const coordinator = resolveCoordinator(env);
  const state = createSharedCategoriesState();
  /** @type {any} */
  const ctx = { env, coordinator, state };

  Object.assign(ctx, createCategorySync(ctx));
  Object.assign(ctx, createCategoryRotation(ctx));
  Object.assign(ctx, createCategoryReconcile(ctx));
  Object.assign(ctx, createCategoryLists(ctx));
  Object.assign(ctx, createCategoryInvites(ctx));
  Object.assign(ctx, createCategoryTeardown(ctx));

  const { owner } = env;
  const { entries } = state;

  return {
    container: { id: 'shared-categories', check: ctx.check, stop() { state.stopped = true; } },
    check: ctx.check, saved: ctx.saved, send: ctx.send,
    share: ctx.share, invite: ctx.invite, people: ctx.people, remove: ctx.remove, rotate: ctx.rotate,
    offers: ctx.offers, accept: ctx.accept, decline: ctx.decline, leave: ctx.leave,
    deleteForEveryone: ctx.deleteForEveryone, deletePlan: ctx.deletePlan, takeBack: ctx.takeBack, shareCheck: ctx.shareCheck,
    /** Why a category nobody else is in could not come back to its owner: `{ reason, over }`, or null. */
    room: categoryId => entries.get(categoryId)?.room ?? null,
    addList: ctx.addList, holdList: ctx.holdList, nameList: ctx.nameList,
    moveOut: ctx.moveOut, restoreList: ctx.restoreList, purgeList: ctx.purgeList, deletedLists: ctx.deletedLists,
    refresh: ctx.refresh,
    /** The list key of a list in a shared category, for its container; the other one to try; and which one opened it. */
    listKey: ctx.listKey, otherKey: ctx.otherKey, opened: ctx.keyOpened,
    /** The category's epoch now, which a list in it is saved under. */
    epoch: categoryId => entries.get(categoryId)?.epoch || null,
    /** This account's role in a shared category, once its grant has been read. */
    role: categoryId => entries.get(categoryId)?.role ?? (ctx.pinsOf(categoryId)?.owner === owner ? 'owner' : null),
    /** Whether the category can be shown: 'ready', 'stored', 'loading' or 'unavailable'. */
    status: categoryId => entries.get(categoryId)?.status ?? 'loading',
    stop() { state.stopped = true; },
  };
}
