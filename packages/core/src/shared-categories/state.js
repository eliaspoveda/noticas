/**
 * Explicit mutable state and context types for a `createSharedCategories` instance.
 *
 * @import { Caught, Answer } from '../loose-types.js'
 * @import { Category, List, PinnedMember, SharedCategoryPin, SharedListContent, Workspace } from '../model.js'
 * @import { SharedCategoryContent } from '../shared-category.js'
 * @import { AccountKeysReader, Person, RoundContext, Row, SharedImages, Sync } from '../shared-lists/state.js'
 * @import { SyncRound } from '../sync.js'
 *
 * @typedef {{
 *   sync: Sync, client: import('../supabase.js').SupabaseClient, owner: string, store: import('../record-store.js').RecordStore, accountKeys: AccountKeysReader,
 *   now: () => number, online?: () => boolean, leaves?: boolean, images: SharedImages | null, rotates: boolean, finishes: boolean,
 *   coordinator?: import('./coordinator.js').SharedListsCoordinator,
 * } & Partial<import('./coordinator.js').SharedListsCoordinator>} SharedCategoriesEnv
 *   `client` is the Supabase client, whose rows are not described to it. The coordinator's callbacks may be given flat.
 *
 * @typedef {Category & { sharedCategoryId: string, sharedCategory: SharedCategoryPin }} SharedCategory
 * @typedef {{ epoch: number, revision: string, deleted_at: string | null }} ListRow A category's list as the server has it.
 * @typedef {{ epoch: number, key: string, revision: string }} KeptKey The key that last opened a list, and what it opened.
 * @typedef {{ key: CryptoKey, role: string }} OpenedKey
 * @typedef {{ reason: string, over: number }} Room Why a category can't come back to its owner, and by how much it is over.
 *
 * @typedef {object} CategoryEntry What this device knows of a shared category.
 * @property {SharedCategoryContent | null} content
 * @property {string | null} revision
 * @property {number} generation
 * @property {number} epoch
 * @property {CryptoKey | null} key
 * @property {string | null} role
 * @property {Map<string, ListRow> | null} rows
 * @property {'loading' | 'stored' | 'ready' | 'unavailable'} status
 * @property {Map<string, KeptKey>} kept By list.
 * @property {string | null} stamp The store's stamp for its record.
 * @property {Promise<void>} [loaded]
 * @property {Promise<void>} [storing]
 * @property {boolean} [due] Whether the server says its key is to change.
 * @property {number} [recorded]
 * @property {number} [rotated]
 * @property {number} [asked]
 * @property {Room} [room]
 * @property {boolean} [toldRoom]
 *
 * @typedef {{ id: string, email: string, publicKey: string }} ProvenMember
 * @typedef {{ id: string, name: string, deleted?: boolean }} PlannedList
 * @typedef {{ contents: Map<string, SharedListContent>, deleted: { id: string, content: SharedListContent, deleted: number }[], live?: string[] | null }} Gathered
 *   What a shared category holds, as this device could read it.
 * @typedef {{ categoryId: string, from: string, fromName: string, fromId?: string, name?: string, lists?: number, granted: boolean, waiting?: boolean }} CategoryOffer
 *
 * @typedef {object} SharedCategoriesState
 * @property {Map<string, CategoryEntry>} entries What this device knows of each shared category.
 * @property {Map<string, CryptoKey | null>} listKeys List keys already imported, by `<list>:<epoch>:<text>`.
 * @property {WeakMap<CryptoKey, string>} texts The text of each list key this device imported.
 * @property {Set<string>} busy Categories being shared, taken back or deleted here.
 * @property {Map<string, Promise<string | null>>} adding Lists being added to a category, by workspace list ID.
 * @property {Map<string, number>} naming New lists that are still being named, by when each began.
 * @property {Map<string, string>} arriving The ID each own list coming into a category gets there, by `<category>:<workspace list>`.
 * @property {Map<string, number>} resaved When each list was last saved again under its category's newer epoch, by `<list>:<epoch>`.
 * @property {Map<string, Promise<SharedCategoryContent>>} committing Commits under way, one after another for each category.
 * @property {Map<string, number>} stray When this device first saw each list without its counterpart, by `<category>:<list>`.
 * @property {Set<string>} toldNoRoom Lost categories this device has said it has no room on the board for.
 * @property {Map<string, Promise<string | null>>} sharingNow Sharing of a category being carried on here.
 * @property {Map<string, number>} sharingTried When each category share was last tried.
 * @property {Map<string, Promise<void>>} rotating Changes of key under way, one after another for each category.
 * @property {Set<string>} unsharing Shared categories being deleted on the server here.
 * @property {Map<string, number>} unshareTried When each category unshare was last tried.
 * @property {number} offersAsked
 * @property {SyncRound | undefined | null} offerRound
 * @property {{ at: number, promise: Promise<Row[]> } | null} membersCache
 * @property {boolean} stopped
 *
 * @typedef {{
 *   pinsOf: (categoryId: string) => SharedCategoryPin | null,
 *   owned: (categoryId: string) => SharedCategoryPin,
 *   keepMembers: (categoryId: string, change: (members: PinnedMember[]) => PinnedMember[]) => boolean,
 *   ask: (request: PromiseLike<Answer>) => Promise<Answer['data']>,
 *   entryOf: (categoryId: string) => CategoryEntry,
 *   persist: (categoryId: string) => void,
 *   fetchRow: (categoryId: string) => Promise<Row | null>,
 *   fetchRows: (categoryId: string) => Promise<Map<string, ListRow>>,
 *   openGrant: (categoryId: string, epoch: number, pin: SharedCategoryPin, context?: RoundContext) => Promise<OpenedKey | null>,
 *   refresh: (categoryId: string, context?: RoundContext, options?: { show?: boolean, useHead?: boolean }) => Promise<boolean>,
 *   commit: (categoryId: string, change: (content: SharedCategoryContent) => SharedCategoryContent | null, context?: RoundContext) => Promise<SharedCategoryContent>,
 *   saveAgain: (categoryId: string, listId: string) => void,
 *   listKey: (categoryId: string, listId: string, epoch: number) => Promise<OpenedKey | null>,
 *   otherKey: (categoryId: string, listId: string, epoch: number) => Promise<OpenedKey | null>,
 *   listFloor: (categoryId: string, listId: string) => number,
 *   keyOpened: (categoryId: string, listId: string, epoch: number, key: CryptoKey, revision: string) => void,
 *   keysSettled: (content: SharedCategoryContent, entry: CategoryEntry) => SharedCategoryContent,
 * }} SharedCategorySyncMethods
 *
 * @typedef {{
 *   provenPeople: (categoryId: string, epoch: number, known: Set<string>) => Promise<ProvenMember[]>,
 *   completeRecord: (categoryId: string) => Promise<boolean>,
 *   rotate: (categoryId: string, removed?: string[]) => Promise<void>,
 * }} SharedCategoryRotationMethods
 *
 * @typedef {{
 *   setAside: (workspace: Workspace, categoryId: string, lists: List[]) => { workspace: Workspace, to: Map<string, string | null> },
 *   toldAside: (categoryId: string, lists: List[]) => void,
 *   reconcile: (categoryId: string) => void,
 *   rescueOffBoard: (workspace: Workspace, categoryId: string, rescued: [string, string | null][]) => Workspace,
 *   agree: (categoryId: string) => Promise<boolean>,
 *   check: (context?: RoundContext) => Promise<void>,
 *   saved: (before: Workspace, after: Workspace) => Workspace,
 *   send: (before: Workspace, after: Workspace) => void,
 * }} SharedCategoryReconcileMethods
 *
 * @typedef {{
 *   holdList: (listId: string) => void,
 *   nameList: (listId: string) => void,
 *   failed: (categoryId: string, error: Caught) => void,
 *   addList: (categoryId: string, listId: string) => Promise<string | null>,
 *   deleteList: (categoryId: string, sharedId: string) => Promise<void>,
 *   moveOut: (categoryId: string, sharedId: string, toCategoryId: string, index?: number) => Promise<string>,
 *   restoreList: (categoryId: string, sharedId: string) => Promise<void>,
 *   purgeList: (categoryId: string, sharedId: string) => Promise<void>,
 *   deletedLists: (categoryId: string) => Promise<{ id: string, name: string, deleted: number }[]>,
 * }} SharedCategoryListsMethods
 *
 * @typedef {{
 *   share: (categoryId: string, invitee?: { email: string }) => Promise<string>,
 *   finishSharing: (categoryId: string, here?: boolean) => Promise<string | null>,
 *   undoSharing: (ownId: string) => Promise<boolean>,
 *   shareCheck: (categoryId: string) => { tooLarge: string[] },
 *   invite: (categoryId: string, email: string, lists?: (() => Promise<void>) | null) => Promise<'pending' | 'already' | undefined>,
 *   settle: (categoryId: string) => Promise<boolean>,
 *   people: (categoryId: string) => Promise<Person[]>,
 *   remove: (categoryId: string, memberId: string) => Promise<void>,
 *   offers: (options?: { allowCached?: boolean }) => Promise<CategoryOffer[]>,
 *   accept: (offer: CategoryOffer) => Promise<'added' | 'waiting'>,
 *   decline: (offer: CategoryOffer) => Promise<void>,
 *   putOnBoard: (categoryId: string, told?: boolean) => Promise<void>,
 * }} SharedCategoryInvitesMethods
 *
 * @typedef {{
 *   leave: (categoryId: string, options?: { dropUnsent?: boolean }) => Promise<void>,
 *   deleteOnServer: (categoryId: string) => Promise<void>,
 *   finishUnsharing: (categoryId: string) => Promise<boolean>,
 *   deletePlan: (categoryId: string) => Promise<{ kept: PlannedList[], lost: PlannedList[] }>,
 *   deleteForEveryone: (categoryId: string, options?: { losing?: string[] }) => Promise<string>,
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
