/**
 * Explicit mutable state for a `createSharedCategories` instance.
 *
 * @typedef {object} SharedCategoriesState
 * @property {Map<string, any>} entries What this device knows of each shared category.
 * @property {Map<string, any>} listKeys List keys already imported, by `<list>:<epoch>:<text>`.
 * @property {WeakMap<CryptoKey, string>} texts The text of each list key this device imported.
 * @property {Set<string>} busy Categories being shared, taken back or deleted here.
 * @property {Map<string, Promise<any>>} adding Lists being added to a category, by workspace list ID.
 * @property {Map<string, number>} naming New lists that are still being named, by when each began.
 * @property {Map<string, string>} arriving The ID each own list coming into a category gets there, by `<category>:<workspace list>`.
 * @property {Map<string, number>} resaved When each list was last saved again under its category's newer epoch, by `<list>:<epoch>`.
 * @property {Map<string, Promise<any>>} committing Commits under way, one after another for each category.
 * @property {Map<string, number>} stray When this device first saw each list without its counterpart, by `<category>:<list>`.
 * @property {Set<string>} toldNoRoom Lost categories this device has said it has no room on the board for.
 * @property {Map<string, Promise<string | null>>} sharingNow Sharing of a category being carried on here.
 * @property {Map<string, number>} sharingTried When each category share was last tried.
 * @property {Map<string, Promise<void>>} rotating Changes of key under way, one after another for each category.
 * @property {Set<string>} unsharing Shared categories being deleted on the server here.
 * @property {Map<string, number>} unshareTried When each category unshare was last tried.
 * @property {number} offersAsked
 * @property {any} offerRound
 * @property {boolean} stopped
 */

/** @returns {SharedCategoriesState} */
export function createSharedCategoriesState() {
  return {
    entries: new Map(),
    listKeys: new Map(),
    texts: new WeakMap(),
    busy: new Set(),
    adding: new Map(),
    naming: new Map(),
    arriving: new Map(),
    resaved: new Map(),
    committing: new Map(),
    stray: new Map(),
    toldNoRoom: new Set(),
    sharingNow: new Map(),
    sharingTried: new Map(),
    rotating: new Map(),
    unsharing: new Set(),
    unshareTried: new Map(),
    offersAsked: -Infinity,
    offerRound: null,
    stopped: false,
  };
}
