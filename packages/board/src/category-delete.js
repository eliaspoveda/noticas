// Deleting a category that holds shared lists. A shared list isn't this person's alone, so it can't go to the
// trash with the category and come back with Undo: before the category is deleted, the person says what happens
// to each shared list in it, and those answers are carried out first. The category itself is then deleted as any
// other, and Undo brings it back with its own lists only. The screen that asks is app.js's; this works out what it
// offers and carries out the answers, with nothing of the page, so the tests can drive it.
import { isSharedCategory, isSharedList, SharedListError } from './core.js';

/**
 * @typedef {import('./core.js').Workspace} Workspace
 * @typedef {import('./core.js').Category} Category
 * @typedef {import('./core.js').List} List
 * @typedef {List & { sharedId: string }} SharedList
 * @typedef {'move' | 'leave' | 'hand-over' | 'everyone'} SharedListChoice
 * @typedef {{ choice: 'move', to: string }
 *   | { choice: 'leave' }
 *   | { choice: 'hand-over', to: string, heir: string }
 *   | { choice: 'everyone' }} SharedListPick
 * @typedef {{ list: SharedList, choice: 'move', to: string }
 *   | { list: SharedList, choice: 'leave' }
 *   | { list: SharedList, choice: 'hand-over', to: string, heir: string }
 *   | { list: SharedList, choice: 'everyone', kept: boolean }} ClearedSharedList
 */

/** How many lists a category holds, as model.js allows. */
export const LISTS_PER_CATEGORY = 30;

/**
 * What each shared list in a category can become when the category is deleted, in the order the lists stand.
 * Each entry has the `list`, whether this account `owns` it, whether this device can read it (`readable`), the
 * `choices` it is offered, in the order the screen shows them, and the one picked to start with (`initial`), which
 * is the one that changes nothing for anybody else that is offered: Move when there is another category, then
 * Delete for me. A list the owner has shared starts with nothing picked when it can't be moved, since each of its
 * other answers changes the list for the people on it.
 *
 * The choices: 'move' to another category, which changes nothing for anybody else; 'leave' for a list someone
 * else shared, which takes this account off it; for the owner 'hand-over', which moves it to another category
 * and asks someone on it to take it over, so that it goes from the owner's board once they say yes, and
 * 'everyone', which deletes it for everyone. The list stays the owner's until then, so 'hand-over' needs another
 * category for it to wait in. A list this device can't read can't change hands, since its owner's device signs
 * the handover with the list as it stands, so the owner is not offered 'hand-over' for it. `targets` are the
 * categories a list can move to, the default one first.
 * @param {Pick<Workspace, 'categories'>} board
 * @param {string} categoryId
 * @param {string | null} accountId
 */
export function sharedListChoices(board, categoryId, accountId) {
  const index = board.categories.findIndex(category => category.id === categoryId);
  const category = board.categories[index];
  if (!category) return [];
  // The default is the category that is shown once this one is gone: the one after it, else the one before.
  const others = [...board.categories.slice(index + 1), ...board.categories.slice(0, index).reverse()];
  return /** @type {SharedList[]} */ (category.lists.filter(isSharedList)).map(list => {
    const owns = list.shared?.owner === accountId;
    const readable = !list.unavailable;
    /** @type {SharedListChoice[]} */
    const choices = [
      ...(others.length ? /** @type {const} */ (['move']) : []),
      ...(owns ? (readable && others.length ? /** @type {const} */ (['hand-over']) : []) : /** @type {const} */ (['leave'])),
      ...(owns ? /** @type {const} */ (['everyone']) : []),
    ];
    /** @type {SharedListChoice | null} */
    const initial = choices.includes('move') ? 'move' : owns ? null : 'leave';
    return { list, owns, readable, choices, initial, targets: others };
  });
}

/**
 * The first category the lists picked to move can't all go to, because it hasn't room for them or is gone: its ID
 * (`to`), the category if it is still there, and how many lists would arrive. Null when they all fit. Picks are by
 * list ID, as `clearSharedLists` takes them.
 * @param {Pick<Workspace, 'categories'>} board
 * @param {string} categoryId
 * @param {Record<string, SharedListPick | undefined>} picks
 */
export function moveWithoutRoom(board, categoryId, picks) {
  /** @type {Map<string, number>} */
  const arriving = new Map();
  const category = board.categories.find(each => each.id === categoryId);
  for (const list of category?.lists.filter(isSharedList) ?? []) {
    const pick = picks[list.id];
    if (pick?.choice === 'move' || pick?.choice === 'hand-over') arriving.set(pick.to, (arriving.get(pick.to) ?? 0) + 1);
  }
  for (const [to, count] of arriving) {
    const target = to === categoryId ? null : board.categories.find(each => each.id === to) ?? null;
    if (!target || target.lists.length + count > LISTS_PER_CATEGORY) return { to, category: target, count };
  }
  return null;
}

/**
 * Carries out what the person picked for the shared lists in a category, so that the category can be deleted.
 * `board()` is the board as it is now; `act(action)` changes it as the app's dispatch does and returns whether it
 * was saved; `shared` is core's shared lists. `picks` are by list ID: `{ choice: 'move', to: categoryId }`,
 * `{ choice: 'leave' }`, `{ choice: 'hand-over', to: categoryId, heir: accountId }` or `{ choice: 'everyone' }`.
 *
 * Moves go first, since they change nothing for anybody else and can't fail on the way to the server, and with
 * them the lists to be handed over, which wait in the category they move to; then the rest, one list at a time,
 * in the order the lists stand: a list to be handed over is asked about there, and a request that can't be sent
 * leaves it moved, still the owner's. It stops at the first that doesn't go through, and what
 * went through before it stays done. Resolves with `{ failed, done, ready }`: `failed` is null, or the list that
 * failed with its `choice` and the `error` (a SharedListError for the app to put into words); `done` the lists
 * that were dealt with, each with its `choice` and, for the owner's Delete for everyone, whether the list was
 * `kept` in their Recently deleted; and `ready` whether the category now holds no shared list and can be deleted.
 * A list that has gone from the category meanwhile is passed over; one that arrived meanwhile has no pick, and
 * keeps the category from being ready.
 * @param {{
 *   board: () => Pick<Workspace, 'categories'>,
 *   act: (action: import('./core.js').WorkspaceAction) => boolean | void,
 *   shared: Pick<import('./board-store.js').SharedLists, 'leave' | 'askToTakeOver' | 'deleteForEveryone'>,
 *   categoryId: string,
 *   picks: Record<string, SharedListPick>,
 *   dropUnsent?: Set<string>,
 * }} options
 */
export async function clearSharedLists({ board, act, shared, categoryId, picks, dropUnsent = new Set() }) {
  /** @type {ClearedSharedList[]} */
  const done = [];
  const inCategory = () => /** @type {SharedList[]} */ (board().categories.find(category => category.id === categoryId)?.lists.filter(isSharedList) ?? []);
  const lists = inCategory().filter(list => picks[list.id]);
  /**
   * @param {SharedList} list
   * @param {SharedListChoice} choice
   * @param {import('../../core/src/loose-types.js').Caught} error
   */
  const fail = (list, choice, error) => ({ failed: { list, choice, error }, done, ready: false });
  // The room is checked before anything is done, so a category without it changes nothing.
  const full = moveWithoutRoom(board(), categoryId, picks);
  if (full) {
    const firstFull = lists.find(each => {
      const pick = picks[each.id];
      return (pick.choice === 'move' || pick.choice === 'hand-over') && pick.to === full.to;
    }) ?? lists[0];
    return fail(firstFull, 'move', new SharedListError('category-full'));
  }
  /** @param {SharedList} list */
  const still = list => inCategory().some(each => each.id === list.id);
  /** @param {SharedListChoice} choice */
  const moving = choice => choice === 'move' || choice === 'hand-over';
  /** @type {SharedList[]} */
  const asking = [];
  for (const list of lists.filter(each => moving(picks[each.id].choice))) {
    if (!still(list)) continue;
    const pick = picks[list.id];
    if (pick.choice !== 'move' && pick.choice !== 'hand-over') continue;
    const { to } = pick;
    const target = board().categories.find(each => each.id === to);
    let saved;
    try {
      saved = Boolean(target && act({ type: 'list.move', categoryId, listId: list.id, toCategoryId: to, index: target.lists.length }) !== false);
    } catch (error) { return fail(list, 'move', error); }
    if (!saved) return fail(list, 'move', new SharedListError('not-saved'));
    if (pick.choice === 'hand-over') asking.push(list);
    else done.push({ list, choice: 'move', to });
  }
  for (const list of [...asking, ...lists.filter(each => !moving(picks[each.id].choice))]) {
    const pick = picks[list.id];
    if (pick.choice !== 'hand-over' && !still(list)) continue;
    try {
      if (pick.choice === 'leave') await shared.leave(list.sharedId, { dropUnsent: dropUnsent.has(list.sharedId) });
      else if (pick.choice === 'hand-over') {
        await shared.askToTakeOver(list.sharedId, pick.heir);
        done.push({ list, choice: 'hand-over', to: pick.to, heir: pick.heir });
        continue;
      } else if (pick.choice === 'everyone') {
        done.push({ list, choice: 'everyone', kept: Boolean(await shared.deleteForEveryone(list.sharedId)) });
        continue;
      } else throw new SharedListError('failed');
    } catch (error) { return fail(list, pick.choice, error); }
    done.push({ list, choice: 'leave' });
  }
  return { failed: null, done, ready: inCategory().length === 0 };
}

/**
 * The shared lists deleting an account takes with it, from the board: `owned`, the lists the account shares with
 * others, which are deleted for everyone unless someone has taken them over first, each with the `list` and
 * whether this device can read it (`readable`), since only a list it can read can be handed over; and `joined`,
 * the lists of other people's it will be taken off. Both are empty for an account with no shared list, whose
 * Delete account screen stays as it was.
 * @param {import('./core.js').Workspace} board
 * @param {string | null} accountId
 */
export function accountSharedLists(board, accountId) {
  // A list in a shared category is shared with the category, and counted with it.
  const lists = board.categories.flatMap(category => isSharedCategory(category) ? [] : /** @type {SharedList[]} */ (category.lists.filter(isSharedList)));
  const owned = lists.filter(list => list.shared?.owner === accountId).map(list => ({ list, readable: !list.unavailable }));
  return { owned, joined: lists.filter(list => list.shared?.owner !== accountId) };
}

/**
 * The shared categories deleting an account takes with it, from the board: `owned`, the categories the account
 * shares with others, which are deleted for everyone with their lists, since a category doesn't change hands; and
 * `joined`, the categories of other people's it will be taken out of.
 * @param {import('./core.js').Workspace} board
 * @param {string | null} accountId
 */
export function accountSharedCategories(board, accountId) {
  const categories = board.categories.filter(isSharedCategory);
  return { owned: categories.filter(category => category.sharedCategory?.owner === accountId), joined: categories.filter(category => category.sharedCategory?.owner !== accountId) };
}

/**
 * The lists the server says the account owns that `stake`, from accountSharedLists, doesn't show as owned, which
 * deleting the account deletes for everyone though the screen didn't ask about them: `handed`, those on the
 * `board` as another person's, as one handed to the account that this device has not followed yet, and
 * `offBoard`, those the board doesn't hold at all. A list the board notes as being shared, or holds in Recently
 * deleted with its delete for everyone still to be finished, is neither. Sorted IDs, or null when the server
 * can't be asked.
 * @param {{ shared: Pick<import('./board-store.js').SharedLists, 'ownedLists'>, stake: { owned: { list: SharedList }[] }, board: Pick<import('./core.js').Workspace, 'categories'> & { trash?: import('./core.js').TrashEntry[] } }} options
 * @returns {Promise<{ handed: string[], offBoard: string[] } | null>}
 */
export async function ownedUnseen({ shared, stake, board }) {
  let owned;
  try { owned = await shared.ownedLists(); } catch { return null; }
  const lists = [
    ...board.categories.flatMap(category => category.lists),
    ...(board.trash ?? []).flatMap(entry => entry.kind === 'list' ? [entry.entity] : entry.kind === 'category' ? entry.entity.lists : []),
  ];
  const noted = new Set(lists.map(list => list.sharing?.id).filter(Boolean));
  const pointed = new Set(lists.map(list => list.sharedId).filter(Boolean));
  const unseen = owned.filter(id => !stake.owned.some(entry => entry.list.sharedId === id) && !noted.has(id)).sort();
  return { handed: unseen.filter(id => pointed.has(id)), offBoard: unseen.filter(id => !pointed.has(id)) };
}

/**
 * The first of the account's lists that someone has said yes to taking over and that hasn't passed to them yet,
 * which deleting the account now would delete for everyone: `{ list, request }`, as core's `handoverRequest`
 * gives the request, or null. `lists` are the owned entries' lists. The screen holds the deletion while there is
 * one, since the list passes to that person as soon as the owner's device has signed the handover again.
 * @param {{ shared: Pick<import('./board-store.js').SharedLists, 'handoverRequest'>, lists: SharedList[] }} options
 */
export async function takeOverUnderWay({ shared, lists }) {
  for (const list of lists) {
    const request = await shared.handoverRequest(list.sharedId).catch(() => null);
    if (request?.accepted && !request.declined && !request.expired) return { list, request };
  }
  return null;
}
