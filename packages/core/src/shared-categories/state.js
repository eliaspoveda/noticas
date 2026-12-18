/**
 * Explicit mutable state and context types for a `createSharedCategories` instance.
 *
 * @typedef {{
 *   sync: any, client: any, owner: string, store: any, accountKeys: (context?: any) => Promise<any>, now: () => number, online?: () => boolean, leaves?: boolean,
 *   images: any, rotates: boolean, finishes: boolean,
 *   coordinator?: import('./coordinator.js').SharedListsCoordinator,
 *   edit?: (change: (workspace: any) => any) => boolean, tell?: () => void, say?: (message: any) => void,
 *   listEntry?: (sharedId: string) => any, openList?: (sharedId: string, categoryId?: string | null) => any,
 *   carry?: (sharedId: string, started: any[], items: any[]) => void, contentOf?: (list: any) => any,
 *   ownReminders?: (tasks: any[]) => Record<string, any>, error?: (code: string, cause?: any) => Error,
 *   listOfOwn?: (workspace: any, pointer: any, content: any) => { list: any, renamed: boolean },
 * }} SharedCategoriesEnv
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
 * @property {{ at: number, promise: Promise<any> } | null} membersCache
 * @property {boolean} stopped
 *
 * @typedef {{
 *   pinsOf: (categoryId: string) => any,
 *   owned: (categoryId: string) => any,
 *   keepMembers: (categoryId: string, change: (members: any[]) => any[]) => boolean,
 *   ask: (request: PromiseLike<any>) => Promise<any>,
 *   entryOf: (categoryId: string) => any,
 *   persist: (categoryId: string) => void,
 *   fetchRow: (categoryId: string) => Promise<any>,
 *   fetchRows: (categoryId: string) => Promise<Map<string, any>>,
 *   openGrant: (categoryId: string, epoch: number, pin: any, context: any) => Promise<any>,
 *   refresh: (categoryId: string, context?: any, options?: { show?: boolean, useHead?: boolean }) => Promise<boolean>,
 *   commit: (categoryId: string, change: (content: any) => any, context?: any) => Promise<any>,
 *   saveAgain: (categoryId: string, listId: string) => void,
 *   listKey: (categoryId: string, listId: string, epoch: number) => Promise<any>,
 *   otherKey: (categoryId: string, listId: string, epoch: number) => Promise<any>,
 *   listFloor: (categoryId: string, listId: string) => number,
 *   keyOpened: (categoryId: string, listId: string, epoch: number, key: CryptoKey, revision: string) => void,
 *   keysSettled: (content: any, entry: any) => boolean,
 * }} SharedCategorySyncMethods
 *
 * @typedef {{
 *   provenPeople: (categoryId: string, epoch: number, known: Set<string>) => Promise<any[]>,
 *   completeRecord: (categoryId: string) => Promise<boolean>,
 *   rotate: (categoryId: string, removed?: string[]) => Promise<void>,
 * }} SharedCategoryRotationMethods
 *
 * @typedef {{
 *   setAside: (workspace: any, categoryId: string, lists: any[]) => any,
 *   toldAside: (categoryId: string, lists: any[]) => void,
 *   reconcile: (categoryId: string) => void,
 *   rescueOffBoard: (workspace: any, categoryId: string, rescued: any[]) => any,
 *   agree: (categoryId: string) => Promise<boolean>,
 *   check: (context?: any) => Promise<void>,
 *   saved: (before: any, after: any) => any,
 *   send: (before: any, after: any) => void,
 * }} SharedCategoryReconcileMethods
 *
 * @typedef {{
 *   holdList: (listId: string) => void,
 *   nameList: (listId: string) => void,
 *   failed: (categoryId: string, error: any) => void,
 *   addList: (categoryId: string, listId: string) => Promise<any>,
 *   deleteList: (categoryId: string, sharedId: string) => Promise<void>,
 *   moveOut: (categoryId: string, sharedId: string, toCategoryId: string, index?: number) => Promise<any>,
 *   restoreList: (categoryId: string, sharedId: string) => Promise<void>,
 *   purgeList: (categoryId: string, sharedId: string) => Promise<void>,
 *   deletedLists: (categoryId: string) => Promise<{ id: string, name: string, deleted: number }[]>,
 * }} SharedCategoryListsMethods
 *
 * @typedef {{
 *   share: (categoryId: string, invitee?: { email: string }) => Promise<any>,
 *   finishSharing: (categoryId: string, here?: boolean) => Promise<string | null>,
 *   undoSharing: (ownId: string) => Promise<boolean>,
 *   shareCheck: (categoryId: string) => any,
 *   invite: (categoryId: string, email: string, lists?: (() => Promise<void>) | null) => Promise<'pending' | 'already' | undefined>,
 *   settle: (categoryId: string) => Promise<boolean>,
 *   people: (categoryId: string) => Promise<any[]>,
 *   remove: (categoryId: string, memberId: string) => Promise<void>,
 *   offers: (options?: { allowCached?: boolean }) => Promise<any[]>,
 *   accept: (offer: any) => Promise<string>,
 *   decline: (offer: any) => Promise<void>,
 *   putOnBoard: (categoryId: string, told?: boolean) => Promise<void>,
 * }} SharedCategoryInvitesMethods
 *
 * @typedef {{
 *   leave: (categoryId: string, options?: { dropUnsent?: boolean }) => Promise<void>,
 *   deleteOnServer: (categoryId: string) => Promise<void>,
 *   finishUnsharing: (categoryId: string) => Promise<boolean>,
 *   deletePlan: (categoryId: string) => Promise<any>,
 *   deleteForEveryone: (categoryId: string, options?: { losing?: any[] }) => Promise<any>,
 *   takeBack: (categoryId: string) => Promise<boolean>,
 * }} SharedCategoryTeardownMethods
 *
 * @typedef {{
 *   env: SharedCategoriesEnv,
 *   coordinator: import('./coordinator.js').SharedListsCoordinator,
 *   state: SharedCategoriesState,
 * } & SharedCategorySyncMethods & SharedCategoryRotationMethods & SharedCategoryReconcileMethods & SharedCategoryListsMethods & SharedCategoryInvitesMethods & SharedCategoryTeardownMethods} SharedCategoriesContext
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
    membersCache: null,
    stopped: false,
  };
}
