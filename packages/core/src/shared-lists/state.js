/**
 * Explicit mutable state for a `createSharedLists` instance.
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
 * @property {number} fetches
 * @property {any} lastBoard
 * @property {boolean} telling
 * @property {boolean} stopped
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
    fetches: 0,
    lastBoard: null,
    telling: false,
    stopped: false,
  };
}
