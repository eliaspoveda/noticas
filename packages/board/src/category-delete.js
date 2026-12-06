// Deleting a category that holds shared lists. A shared list isn't this person's alone, so it can't go to the
// trash with the category and come back with Undo: before the category is deleted, the person says what happens
// to each shared list in it, and those answers are carried out first. The category itself is then deleted as any
// other, and Undo brings it back with its own lists only. The screen that asks is app.js's; this works out what it
// offers and carries out the answers, with nothing of the page, so the tests can drive it.
import { isSharedList, SharedListError } from './core.js';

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
 * else shared, which takes this account off it; for the owner 'hand-over', which deletes it for them alone and
 * passes it to someone else on it, and 'everyone', which deletes it for everyone. A list this device can't read
 * can't change hands, since its owner's device signs the handover with the list as it stands, so the owner is
 * not offered 'hand-over' for it. `targets` are the categories a list can move to, the default one first.
 */
export function sharedListChoices(board, categoryId, accountId) {
  const index = board.categories.findIndex(category => category.id === categoryId);
  const category = board.categories[index];
  if (!category) return [];
  // The default is the category that is shown once this one is gone: the one after it, else the one before.
  const others = [...board.categories.slice(index + 1), ...board.categories.slice(0, index).reverse()];
  return category.lists.filter(isSharedList).map(list => {
    const owns = list.shared?.owner === accountId;
    const readable = !list.unavailable;
    const choices = [
      ...(others.length ? ['move'] : []),
      ...(owns ? (readable ? ['hand-over'] : []) : ['leave']),
      ...(owns ? ['everyone'] : []),
    ];
    const initial = choices.includes('move') ? 'move' : owns ? null : 'leave';
    return { list, owns, readable, choices, initial, targets: others };
  });
}

/**
 * The first category the lists picked to move can't all go to, because it hasn't room for them or is gone: its ID
 * (`to`), the category if it is still there, and how many lists would arrive. Null when they all fit. Picks are by
 * list ID, as `clearSharedLists` takes them.
 */
export function moveWithoutRoom(board, categoryId, picks) {
  const arriving = new Map();
  const category = board.categories.find(each => each.id === categoryId);
  for (const list of category?.lists.filter(isSharedList) ?? []) {
    const pick = picks[list.id];
    if (pick?.choice === 'move') arriving.set(pick.to, (arriving.get(pick.to) ?? 0) + 1);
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
 * `{ choice: 'leave' }`, `{ choice: 'hand-over', heir: accountId }` or `{ choice: 'everyone' }`.
 *
 * Moves go first, since they change nothing for anybody else and can't fail on the way to the server; then the
 * rest, one list at a time, in the order the lists stand. It stops at the first that doesn't go through, and what
 * went through before it stays done. Resolves with `{ failed, done, ready }`: `failed` is null, or the list that
 * failed with its `choice` and the `error` (a SharedListError for the app to put into words); `done` the lists
 * that were dealt with, each with its `choice` and, for the owner's Delete for everyone, whether the list was
 * `kept` in their Recently deleted; and `ready` whether the category now holds no shared list and can be deleted.
 * A list that has gone from the category meanwhile is passed over; one that arrived meanwhile has no pick, and
 * keeps the category from being ready.
 */
export async function clearSharedLists({ board, act, shared, categoryId, picks }) {
  const done = [];
  const inCategory = () => board().categories.find(category => category.id === categoryId)?.lists.filter(isSharedList) ?? [];
  const lists = inCategory().filter(list => picks[list.id]);
  const fail = (list, choice, error) => ({ failed: { list, choice, error }, done, ready: false });
  // The room is checked before anything is done, so a category without it changes nothing.
  const full = moveWithoutRoom(board(), categoryId, picks);
  if (full) return fail(lists.find(each => picks[each.id].choice === 'move' && picks[each.id].to === full.to), 'move', new SharedListError('category-full'));
  const still = list => inCategory().some(each => each.id === list.id);
  for (const list of lists.filter(each => picks[each.id].choice === 'move')) {
    if (!still(list)) continue;
    const { to } = picks[list.id];
    const target = board().categories.find(each => each.id === to);
    let saved;
    try {
      saved = Boolean(target) && act({ type: 'list.move', categoryId, listId: list.id, toCategoryId: to, index: target.lists.length }) !== false;
    } catch (error) { return fail(list, 'move', error); }
    if (!saved) return fail(list, 'move', new SharedListError('not-saved'));
    done.push({ list, choice: 'move', to });
  }
  for (const list of lists.filter(each => picks[each.id].choice !== 'move')) {
    if (!still(list)) continue;
    const pick = picks[list.id];
    try {
      if (pick.choice === 'leave') await shared.leave(list.sharedId);
      else if (pick.choice === 'hand-over') await shared.handOver(list.sharedId, pick.heir);
      else if (pick.choice === 'everyone') {
        done.push({ list, choice: 'everyone', kept: await shared.deleteForEveryone(list.sharedId) });
        continue;
      } else throw new SharedListError('failed');
    } catch (error) { return fail(list, pick.choice, error); }
    done.push({ list, choice: pick.choice });
  }
  return { failed: null, done, ready: inCategory().length === 0 };
}

/**
 * The shared lists deleting an account takes with it, from the board: `owned`, the lists the account shares with
 * others, which are deleted for everyone unless passed on first, each an entry as `sharedListChoices` gives one,
 * with 'hand-over' and 'everyone' as its choices, or only 'everyone' for a list this device can't read; and
 * `joined`, the lists of other people's it will be taken off. Both are empty for an account with no shared list,
 * whose Delete account screen stays as it was.
 */
export function accountSharedLists(board, accountId) {
  const lists = board.categories.flatMap(category => category.lists.filter(isSharedList));
  const owned = lists.filter(list => list.shared?.owner === accountId).map(list => {
    const readable = !list.unavailable;
    return { list, owns: true, readable, choices: readable ? ['hand-over', 'everyone'] : ['everyone'], initial: readable ? null : 'everyone', targets: [] };
  });
  return { owned, joined: lists.filter(list => list.shared?.owner !== accountId) };
}

/**
 * Passes on the lists picked to be, before the account is deleted: `lists` are the owned entries' lists, and
 * `picks` by list ID, `{ choice: 'hand-over', heir }` for those. The rest are left for the deletion, which takes
 * them for everyone. One list at a time; it stops at the first that doesn't go through, and those passed on before
 * it stay passed on. Resolves with `{ failed, done }`: `failed` null, or the list with the `error`.
 */
export async function passOnSharedLists({ shared, lists, picks }) {
  const done = [];
  for (const list of lists) {
    const pick = picks[list.id];
    if (pick?.choice !== 'hand-over') continue;
    try { await shared.handOver(list.sharedId, pick.heir); } catch (error) { return { failed: { list, error }, done }; }
    done.push(list);
  }
  return { failed: null, done };
}
