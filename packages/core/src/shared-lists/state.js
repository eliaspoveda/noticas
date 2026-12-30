/**
 * Explicit mutable state and context types for a `createSharedLists` instance.
 *
 * @import { Json, Answer } from '../loose-types.js'
 * @import { Item, List, PinnedMember, SharedListContent, SharedListPin, PointerReminder, Workspace } from '../model.js'
 * @import { SharedPin } from '../shared-list-sync.js'
 * @import { Clash } from '../shared-list.js'
 * @import { MergeSides, SyncRound } from '../sync.js'
 *
 * @typedef {ReturnType<typeof import('../sync.js').createSync>} Sync
 * @typedef {ReturnType<typeof import('../shared-list-sync.js').createSharedListContainer>} ListContainer
 * @typedef {Record<string, Json>} Row A row the server answered with, as its query selected it.
 * @typedef {{ round?: SyncRound }} RoundContext
 * @typedef {Record<string, Json> & { kind: string }} Notice What the app is to tell the person.
 *
 * @typedef {List & { sharedId: string, shared: SharedListPin }} Pointer What stands for a shared list in the workspace.
 * @typedef {object} ArrangedList How the board shows a shared list, or `reason` why it can't.
 * @property {string} [reason]
 * @property {SharedListContent} [content] Its contents under the list's own IDs.
 * @property {SharedListContent} [shown] The same under the board's IDs.
 * @property {Map<string, string> | null} [back] From the board's IDs to the list's, where they differ.
 * @property {Record<string, PointerReminder>} [reminders] The pointer's reminders under the board's IDs, where they differ.
 *
 * @typedef {{
 *   copy: (items: Item[], sharedId: string) => Promise<void>,
 *   queue?: (items: Item[], sharedId: string, from?: string) => void,
 *   empty: (sharedId: string) => Promise<void>,
 *   ready?: (sharedId: string) => boolean,
 *   take?: (items: Item[], sharedId: string, options?: { all?: boolean }) => Promise<void>,
 * }} SharedImages Where pictures are kept as files.
 * @typedef {(context?: RoundContext & { key?: CryptoKey }) => Promise<{ publicKey: string, privateKey: CryptoKey, signingPublicKey: string, signingKey: CryptoKey }>} AccountKeysReader
 *
 * @typedef {{
 *   sync: Sync, client: import('../supabase.js').SupabaseClient, owner: string, store: import('../record-store.js').RecordStore, accountKeys: AccountKeysReader,
 *   now: () => number, online?: () => boolean, changed: () => void, notice: (notice: Notice) => void,
 *   images: SharedImages | null, leaves: boolean, finishesSharing: boolean, rotates: boolean,
 * }} SharedListsConfig `client` is the Supabase client, whose rows are not described to it.
 *
 * @typedef {object} ListEntry What this device knows of a shared list on the board.
 * @property {ListContainer} container
 * @property {SharedListContent | null} shown The contents the board was last made from.
 * @property {number} opened The count of fetches when it was opened.
 * @property {string | null} reason Why it can't be shown, or null when it can.
 * @property {boolean} own Whether the list is this account's.
 * @property {boolean} [kept] Whether nothing more is to be kept of it when it goes.
 * @property {number} [tried]
 * @property {boolean} [told]
 * @property {boolean} [due] Whether the server says its key is to change.
 * @property {number} [rotated]
 * @property {boolean} [settling]
 * @property {boolean} [settled]
 * @property {number} [asked]
 * @property {number} [epoch]
 * @property {number} [recorded]
 * @property {string} [listId] The ID of its pointer's list.
 * @property {number} [foundGone]
 *
 * @typedef {{ key: string, from: string, to: string, items: Item[] }} Move Items on their way between two containers; the workspace is ''.
 * @typedef {{ id: string, side: string, name: string, savedAt: number, backup: string, sharedId?: string }} KeptCopy A recovery copy in the record store.
 * @typedef {{ clashes?: Clash[], overflow?: Item[] }} MergeNotes What a merge of a shared list couldn't keep in place.
 * @typedef {{ id: string, email: string, name: string, signingKey: string }} Heir
 * @typedef {{ to: string, email: string, name: string, expires: number, accepted: boolean, declined: boolean, expired: boolean }} HandoverState
 * @typedef {{ id: string, email: string, role?: string, state: string, emailed?: boolean, name?: string }} Person Someone an owned list is shared with.
 * @typedef {{ id: string, email: string, role: string, publicKey: string }} ProvenPerson
 *
 * @typedef {object} ListOffer A list, or a request to take one over, that waits for this person's answer.
 * @property {string} sharedId
 * @property {string} from The address of whoever sent it, or ''.
 * @property {string} fromName
 * @property {string} [fromId]
 * @property {string} [name] Left out while the list can't be named.
 * @property {number} [count]
 * @property {string} [role]
 * @property {SharedListPin} [shared] What will be pinned for it.
 * @property {boolean} [unnamed]
 * @property {boolean} [waiting]
 * @property {boolean} [handover]
 * @property {number | null} [expires]
 * @property {Row} [request]
 *
 * @typedef {object} SharedListsState
 * @property {Map<string, ListEntry>} lists
 * @property {Map<string, number>} floors Highest epoch accepted for each list.
 * @property {Map<string, { pin: SharedPin, members: PinnedMember[] }>} repinned Handed-over owners followed until the pointer says so.
 * @property {Set<string>} held Lists being set up, which have no pointer in the workspace yet.
 * @property {WeakMap<object, Promise<Map<string, Row>>>} requestRounds Handover requests read once per round.
 * @property {Map<string, Row>} remembered Last handover request seen for each list.
 * @property {Set<string>} taking Lists this device's person just took over.
 * @property {Map<string, string>} answered Signature each handover request was last answered with here.
 * @property {Set<string>} toldEnded Requests whose end this device has told its person about.
 * @property {Map<string, number>} renewed When each handover request was last renewed here.
 * @property {Map<string, number>} yesTried When this device last re-sent a waiting yes.
 * @property {Set<string>} toldBlocked Limits a waiting yes was stopped by and told about.
 * @property {Map<string, number>} endTried When this device last tried to take back an ended request.
 * @property {Set<string>} awaited Lists whose pointer is on its way in a workspace being merged.
 * @property {Map<string, Promise<string | null>>} sharing Lists being shared, by workspace list ID.
 * @property {Set<string>} carried Edits already carried into a shared list during merge.
 * @property {Map<string, string>} renamed Board-given IDs for personal tasks mapped back to workspace IDs.
 * @property {Map<string, Map<string, string>>} boardIds Per shared list, board-given item IDs mapped back to list IDs.
 * @property {Set<string>} leaving Lists being taken off the board because they are gone.
 * @property {Map<string, KeptCopy>} copies Recovery copies kept in the record store.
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
 * @property {WeakMap<object, Promise<{ at: number, rows: Map<string, Row> }>>} rounds Rows fetched for one round of checks.
 * @property {WeakMap<object, Promise<{ at: number, byList: Map<string, Row[]> }>>} memberRounds List member grants fetched once per round.
 * @property {number} fetches
 * @property {Workspace | null} lastBoard
 * @property {boolean} telling
 * @property {boolean} stopped
 *
 * @typedef {{
 *   tell: () => void,
 *   say: (message: Notice) => void,
 *   pins: (sharedId: string) => SharedPin | null,
 *   takingOver: (sharedId: string) => boolean,
 *   edit: (change: (workspace: Workspace) => Workspace | null) => boolean,
 *   raiseFloor: (sharedId: string, epoch: number) => void,
 *   noteRole: (sharedId: string, role: string | null) => void,
 *   fetchHeads: (round?: SyncRound, fresh?: boolean) => Promise<{ at: number, rows: Map<string, Row> }>,
 *   heads: (context: RoundContext | undefined, entry: ListEntry, sharedId: string) => Promise<Map<string, Row>>,
 *   listMembers: (context: RoundContext | undefined, entry: ListEntry | undefined, sharedId: string) => Promise<Row[]>,
 *   open: (sharedId: string, fallbackCategoryId?: string | null) => ListEntry,
 *   close: (sharedId: string, forget?: boolean) => void,
 *   track: (workspace: Workspace) => void,
 *   canUploadWorkspace: () => boolean,
 *   readMoves: () => Move[],
 *   forgetMoves: (keys: string[]) => void,
 *   unavailable: (entry: ListEntry) => string | null,
 *   board: (workspace?: Workspace) => Workspace,
 *   peek: (workspace?: Workspace) => Workspace,
 *   roleOf: (sharedId: string) => string | null,
 *   viewOnly: (next: Workspace) => List | null,
 *   save: (next: Workspace, preferenceOnly?: boolean) => boolean,
 *   carry: (sharedId: string, started: Item[], items: Item[], list?: { name?: string, categoryId?: string | null }) => void,
 *   beforeMerge: (base: Workspace, device: Workspace, cloud: Workspace) => MergeSides | null,
 *   contentOf: (list: List) => SharedListContent,
 * }} SharedListsProjectionMethods
 *
 * @typedef {{
 *   drop: (sharedId: string, entry: ListEntry) => Promise<void>,
 *   forgetCopies: (sharedId: string) => void,
 *   sweep: () => Promise<void>,
 *   keepRecovery: (name: string, content: { tasks: Item[] }, sharedId?: string) => boolean,
 *   removeCopy: (id: string) => Promise<void>,
 *   keepCopy: (name: string, content: { tasks: Item[] }) => Promise<boolean>,
 *   settle: (sharedId: string, change: { notes?: MergeNotes, lost?: SharedListContent }) => void,
 *   gone: (sharedId: string) => Promise<void>,
 * }} SharedListsRecoveryMethods
 *
 * @typedef {{
 *   repin: (sharedId: string, pin: SharedPin, members: PinnedMember[]) => void,
 *   savePin: (sharedId: string) => void,
 *   heirs: (sharedId: string) => Promise<Heir[]>,
 *   heir: (sharedId: string) => Promise<Heir | null>,
 *   requests: (round?: object) => Promise<Map<string, Row>>,
 *   handoverRequest: (sharedId: string) => Promise<HandoverState | null>,
 *   ownedLists: () => Promise<string[]>,
 *   withdrawHandover: (sharedId: string) => Promise<void>,
 *   askToTakeOver: (sharedId: string, heirId: string) => Promise<void>,
 *   checkRequest: (sharedId: string, row: Row) => ReturnType<typeof import('../shared-list-crypto.js').acceptListHandover>,
 *   sayYes: (sharedId: string, row: Row) => Promise<string>,
 *   considerHandover: (sharedId: string, round?: object, force?: boolean) => void,
 * }} SharedListsHandoverMethods
 *
 * @typedef {{
 *   owned: (sharedId: string) => List,
 *   ask: (request: PromiseLike<Answer>) => Promise<Answer['data']>,
 *   share: (listId: string, invitee?: { email: string, role?: string }) => Promise<string>,
 *   finishSharing: (listId: string, invitee?: { email: string, role?: string }) => Promise<string | null>,
 *   invite: (sharedId: string, email: string, role?: string, before?: () => Promise<void>) => Promise<'pending' | 'already' | undefined>,
 *   notify: (sharedId: string, noticeKind: string, userId?: string) => void,
 *   considerInvites: (sharedId: string) => void,
 *   people: (sharedId: string) => Promise<Person[]>,
 *   names: (sharedId: string) => Promise<Map<string, string>>,
 *   alone: (sharedId: string) => Pointer | null,
 *   takeBack: (sharedId: string) => Promise<boolean>,
 *   remove: (sharedId: string, memberId: string) => Promise<boolean>,
 *   leave: (sharedId: string, options?: { dropUnsent?: boolean }) => Promise<void>,
 *   invites: (categoryId: string, chosenFor?: (sharedId: string) => string | undefined) => Promise<ListOffer[]>,
 *   accept: (offer: ListOffer, categoryId: string) => Promise<string | null>,
 *   decline: (offer: ListOffer) => Promise<void>,
 *   blockSender: (senderId: string) => Promise<void>,
 *   unblockSender: (senderId: string) => Promise<void>,
 *   blockedSenders: () => Promise<{ id: string, email: string, name: string, blockedAt: string | null }[]>,
 *   finishDeleting: (sharedId: string) => Promise<boolean>,
 *   deleteForEveryone: (sharedId: string) => Promise<boolean>,
 *   leftOut: (sharedId: string, categoryId: string) => Promise<{ people: Person[], sure: boolean }>,
 *   moveIntoCategory: (sharedId: string, categoryId: string, index?: number) => Promise<string>,
 * }} SharedListsInviteMethods
 *
 * @typedef {{
 *   provenPeople: (sharedId: string, epoch: number, known?: Set<string>, round?: SyncRound) => Promise<ProvenPerson[]>,
 *   completeRecord: (sharedId: string, round?: SyncRound) => Promise<boolean>,
 *   considerRecord: (sharedId: string, round?: SyncRound) => void,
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
