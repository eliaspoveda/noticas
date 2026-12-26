/**
 * Explicit mutable state and context types for a `createSharedLists` instance.
 *
 * @typedef {{
 *   sync: any, client: any, owner: string, store: import('../record-store.js').RecordStore,
 *   accountKeys: (context?: any) => Promise<{ publicKey: string, privateKey: CryptoKey, signingPublicKey: string, signingKey: CryptoKey }>,
 *   now: () => number, online?: () => boolean, changed: () => void, notice: (notice: Record<string, any>) => void,
 *   images: { copy: (items: any[], sharedId: string) => Promise<void>, queue?: (items: any[], sharedId: string, from?: string) => void, empty: (sharedId: string) => Promise<void>, ready?: (sharedId: string) => boolean, take?: (items: any[], sharedId: string, options?: { all?: boolean }) => Promise<void> } | null,
 *   leaves: boolean, finishesSharing: boolean, rotates: boolean,
 * }} SharedListsConfig
 *
 * @typedef {object} SharedListsState
 * @property {Map<string, { container: any, shown: any, opened: number, reason: string | null, own: boolean, kept?: boolean, tried?: number, told?: boolean, due?: boolean, rotated?: number, settling?: boolean, settled?: boolean, asked?: number, epoch?: number, recorded?: number, listId?: string, foundGone?: number }>} lists
 * @property {Map<string, number>} floors Highest epoch accepted for each list.
 * @property {Map<string, { pin: any, members: any[] }>} repinned Handed-over owners followed until the pointer says so.
 * @property {Set<string>} held Lists being set up, which have no pointer in the workspace yet.
 * @property {WeakMap<object, Promise<Map<string, any>>>} requestRounds Handover requests read once per round.
 * @property {Map<string, any>} remembered Last handover request seen for each list.
 * @property {Set<string>} taking Lists this device's person just took over.
 * @property {Map<string, string>} answered Signature each handover request was last answered with here.
 * @property {Set<string>} toldEnded Requests whose end this device has told its person about.
 * @property {Map<string, number>} renewed When each handover request was last renewed here.
 * @property {Map<string, number>} yesTried When this device last re-sent a waiting yes.
 * @property {Set<string>} toldBlocked Limits a waiting yes was stopped by and told about.
 * @property {Map<string, number>} endTried When this device last tried to take back an ended request.
 * @property {Set<string>} awaited Lists whose pointer is on its way in a workspace being merged.
 * @property {Map<string, Promise<any>>} sharing Lists being shared, by workspace list ID.
 * @property {Set<string>} carried Edits already carried into a shared list during merge.
 * @property {Map<string, string>} renamed Board-given IDs for personal tasks mapped back to workspace IDs.
 * @property {Map<string, Map<string, string>>} boardIds Per shared list, board-given item IDs mapped back to list IDs.
 * @property {Set<string>} leaving Lists being taken off the board because they are gone.
 * @property {Map<string, any>} copies Recovery copies kept in the record store.
 * @property {Set<string>} toldNoRoom Lists handed over whose new owner was told there is no room.
 * @property {Set<string>} emailsAsked Invite emails already requested.
 * @property {Set<string>} noticesAsked Invite notices already requested.
 * @property {Map<string, Promise<void>>} settling Pending invite settlements under way.
 * @property {Map<string, Promise<boolean>>} rotating Key rotations under way, one per list.
 * @property {Map<string, Promise<boolean>>} takingBack Take-backs under way, one per list.
 * @property {Set<string>} deleting Lists currently being deleted on the server.
 * @property {Map<string, number>} deleteTried When each deleted list was last tried on the server.
 * @property {boolean} resumed
 * @property {boolean} swept
 * @property {WeakMap<object, Promise<any>>} rounds Rows fetched for one round of checks.
 * @property {WeakMap<object, Promise<{ at: number, byList: Map<string, any[]> }>>} memberRounds List member grants fetched once per round.
 * @property {number} fetches
 * @property {any} lastBoard
 * @property {boolean} telling
 * @property {boolean} stopped
 *
 * @typedef {{
 *   tell: () => void,
 *   say: (message: Record<string, any>) => void,
 *   pins: (sharedId: string) => { owner: string, signingKey: string, epoch: number, handedOver?: any } | null,
 *   takingOver: (sharedId: string) => boolean,
 *   edit: (change: (workspace: any) => any) => boolean,
 *   raiseFloor: (sharedId: string, epoch: number) => void,
 *   noteRole: (sharedId: string, role: string | null) => void,
 *   fetchHeads: () => Promise<{ at: number, rows: Map<string, any> }>,
 *   heads: (context: any, entry: any, sharedId: string) => Promise<Map<string, any>>,
 *   listMembers: (context: any, entry: any, sharedId: string) => Promise<any[]>,
 *   open: (sharedId: string, fallbackCategoryId?: string | null) => any,
 *   close: (sharedId: string, forget?: boolean) => void,
 *   track: (workspace: any) => void,
 *   canUploadWorkspace: () => boolean,
 *   readMoves: () => any[],
 *   forgetMoves: (keys: string[]) => void,
 *   unavailable: (entry: any) => string | null,
 *   board: (workspace?: any) => any,
 *   peek: (workspace?: any) => any,
 *   roleOf: (sharedId: string) => string | null,
 *   viewOnly: (next: any) => boolean,
 *   save: (next: any, preferenceOnly?: boolean) => boolean,
 *   carry: (sharedId: string, started: any[], items: any[], list?: { name?: string, categoryId?: string | null }) => void,
 *   beforeMerge: (base: any, device: any, cloud: any) => any,
 *   contentOf: (list: any) => any,
 * }} SharedListsProjectionMethods
 *
 * @typedef {{
 *   drop: (sharedId: string, entry: any) => Promise<void>,
 *   forgetCopies: (sharedId: string) => void,
 *   sweep: () => Promise<void>,
 *   keepRecovery: (name: string, content: any, sharedId?: string) => boolean,
 *   removeCopy: (id: string) => Promise<void>,
 *   keepCopy: (name: string, content: any) => Promise<boolean>,
 *   settle: (sharedId: string, change: { notes?: any, lost?: any }) => void,
 *   gone: (sharedId: string) => Promise<void>,
 * }} SharedListsRecoveryMethods
 *
 * @typedef {{
 *   repin: (sharedId: string, pin: any, members: any[]) => void,
 *   savePin: (sharedId: string) => void,
 *   heirs: (sharedId: string) => Promise<{ id: string, email: string, name: string, signingKey: string }[]>,
 *   heir: (sharedId: string) => Promise<{ id: string, email: string, name: string, signingKey: string } | null>,
 *   requests: (round?: object) => Promise<Map<string, any>>,
 *   handoverRequest: (sharedId: string) => Promise<any>,
 *   ownedLists: () => Promise<string[]>,
 *   withdrawHandover: (sharedId: string) => Promise<void>,
 *   askToTakeOver: (sharedId: string, heirId: string) => Promise<any>,
 *   checkRequest: (sharedId: string, row: any) => Promise<any>,
 *   sayYes: (sharedId: string, row: any) => Promise<boolean>,
 *   considerHandover: (sharedId: string, round: object) => void,
 * }} SharedListsHandoverMethods
 *
 * @typedef {{
 *   owned: (sharedId: string) => any,
 *   ask: (request: PromiseLike<any>) => Promise<any>,
 *   share: (listId: string, invitee?: { email: string, role?: string }) => Promise<string>,
 *   finishSharing: (listId: string, invitee?: { email: string, role?: string }) => Promise<string | null>,
 *   invite: (sharedId: string, email: string, role?: string, before?: () => Promise<void>) => Promise<'pending' | 'already' | undefined>,
 *   notify: (sharedId: string, noticeKind: string, userId?: string) => void,
 *   considerInvites: (sharedId: string) => void,
 *   people: (sharedId: string) => Promise<any[]>,
 *   names: (sharedId: string) => Promise<Map<string, string>>,
 *   alone: (sharedId: string) => boolean,
 *   takeBack: (sharedId: string) => Promise<boolean>,
 *   remove: (sharedId: string, memberId: string) => Promise<boolean>,
 *   leave: (sharedId: string, options?: { dropUnsent?: boolean }) => Promise<void>,
 *   invites: (categoryId: string, chosenFor?: (sharedId: string) => string | undefined) => Promise<any[]>,
 *   accept: (offer: any, categoryId: string) => Promise<string>,
 *   decline: (offer: any) => Promise<void>,
 *   blockSender: (senderId: string) => Promise<void>,
 *   unblockSender: (senderId: string) => Promise<void>,
 *   blockedSenders: () => Promise<{ id: string, email: string, name: string, blockedAt: string | null }[]>,
 *   finishDeleting: (sharedId: string) => Promise<boolean>,
 *   deleteForEveryone: (sharedId: string) => Promise<boolean>,
 *   leftOut: (sharedId: string, categoryId: string) => Promise<{ people: any[], sure: boolean }>,
 *   moveIntoCategory: (sharedId: string, categoryId: string, index?: number) => Promise<string>,
 * }} SharedListsInviteMethods
 *
 * @typedef {{
 *   provenPeople: (sharedId: string, epoch: number, known?: Set<string>, round?: object) => Promise<{ id: string, email: string, role: string, publicKey: string }[]>,
 *   completeRecord: (sharedId: string, round?: object) => Promise<boolean>,
 *   considerRecord: (sharedId: string, round?: object) => void,
 *   rotate: (sharedId: string) => Promise<boolean>,
 *   considerRotation: (sharedId: string) => void,
 * }} SharedListsRotationMethods
 *
 * @typedef {{
 *   config: SharedListsConfig,
 *   state: SharedListsState,
 *   categories: ReturnType<typeof import('../shared-categories.js').createSharedCategories>,
 * } & SharedListsProjectionMethods & SharedListsRecoveryMethods & SharedListsHandoverMethods & SharedListsInviteMethods & SharedListsRotationMethods} SharedListsContext
 */

/** @returns {SharedListsState} */
export function createSharedListsState() {
  return {
    lists: new Map(),
    floors: new Map(),
    repinned: new Map(),
    held: new Set(),
    requestRounds: new WeakMap(),
    remembered: new Map(),
    taking: new Set(),
    answered: new Map(),
    toldEnded: new Set(),
    renewed: new Map(),
    yesTried: new Map(),
    toldBlocked: new Set(),
    endTried: new Map(),
    awaited: new Set(),
    sharing: new Map(),
    carried: new Set(),
    renamed: new Map(),
    boardIds: new Map(),
    leaving: new Set(),
    copies: new Map(),
    toldNoRoom: new Set(),
    emailsAsked: new Set(),
    noticesAsked: new Set(),
    settling: new Map(),
    rotating: new Map(),
    takingBack: new Map(),
    deleting: new Set(),
    deleteTried: new Map(),
    resumed: false,
    swept: false,
    rounds: new WeakMap(),
    memberRounds: new WeakMap(),
    fetches: 0,
    lastBoard: null,
    telling: false,
    stopped: false,
  };
}
