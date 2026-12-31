// One shared list as a container of the sync engine (container.js): its row in the cloud, read with the list
// key this account was granted and saved through the database function that checks who may save.
//
// Nothing the server says about a list is trusted to hand out its key. The list's owner and the owner's signing
// key were pinned on the list's pointer when the list reached this account, with the highest key epoch accepted
// so far, the epoch floor. A row that names another owner, a grant the pinned owner didn't sign as it stands, and
// a row or grant from below the floor are all refused, and the list shows as unavailable until that changes.
//
// A list changes owner only by a handover its owner signed (the list_handovers migration). A device that finds
// the server naming another owner reads the list's handovers and follows them from the owner it has pinned,
// each one checked against the key pinned before it, and pins the owner they lead to. Without such a chain to
// the owner the server names, the list is refused as before.
import { createContainer } from './container.js';
import { convertSharedListContent, mergeSharedList, readSharedList } from './shared-list.js';
import {
  decryptSharedList, encryptSharedList, InvalidSharedListError, ListGrantError, openListGrant, openListHandover, StaleListEpochError,
} from './shared-list-crypto.js';
import { NewerWorkspaceError, WorkspaceLimitError } from './workspace-backup.js';

/**
 * @import { Caught } from './loose-types.js'
 * @import { Row, RoundContext } from './shared-lists/state.js'
 * @import { PinnedMember, SharedListContent } from './model.js'
 *
 * @typedef {{ owner: string, signingKey: string, epoch: number, handedOver?: import('./model.js').HandedOver }} SharedPin
 */

/** Whether an error from a shared list is one that checking again won't cure by itself. @param {Caught} error */
const sharedListErrorIsPermanent = error => Boolean(error?.code || error?.status) || error?.name === 'OperationError'
  || [ListGrantError, StaleListEpochError, InvalidSharedListError, NewerWorkspaceError, WorkspaceLimitError].some(kind => error instanceof kind);

/**
 * @param {{
 *   id: string, owner: string, client: import('./supabase.js').SupabaseClient, store: import('./record-store.js').RecordStore,
 *   pins: () => SharedPin | null,
 *   repin: (pin: SharedPin, members: PinnedMember[]) => void,
 *   accountKeys: (context: RoundContext | undefined) => Promise<{ publicKey: string, privateKey: CryptoKey }>,
 *   heads: (context: RoundContext | undefined) => Promise<Map<string, Row>>,
 *   grantFor?: ((context: RoundContext | undefined) => Promise<Row | null>) | null,
 *   raiseFloor: (epoch: number) => void,
 *   noteRole?: (role: string) => void,
 *   now?: () => number,
 *   category?: { epoch: () => number | null, floor?: () => number, key: (epoch: number, context: RoundContext | undefined) => Promise<{ key: CryptoKey, role: string } | null>,
 *     other?: (epoch: number) => Promise<{ key: CryptoKey, role: string } | null>, opened?: (epoch: number, key: CryptoKey, revision: string) => void } | null,
 *   online?: () => boolean, wake?: (delay?: number) => void, changed?: () => void, canUpload?: () => boolean,
 *   applied?: (change: { content: SharedListContent | null, previous: SharedListContent | null, notes?: Omit<ReturnType<typeof mergeSharedList>, 'content'>, lost?: SharedListContent }) => void,
 * }} options
 * `id` is the shared list's ID and `owner` this account's. `pins` reads what is pinned on the list's pointer now.
 * `handedOver` on a pin is the owner before the pinned one and the epoch at which the list changed hands.
 * `heads` gives each list's row without its contents, for one round of checks. `raiseFloor` saves a higher epoch
 * floor on the pointer, and `repin` a new owner with the people the handover names; `pins` answers with it from
 * then on. `noteRole` is told this account's role each time its grant is opened. The rest is passed on to the container.
 *
 * A list in a shared category has no grant of its own: `category` gives the list key the category's content holds
 * for an epoch, and the category's epoch now, which a save goes under. Its key is trusted as far as the category's
 * grant, which the category checks against the owner pinned for it.
 */
export function createSharedListContainer({ id, owner, client, store, pins, repin, accountKeys, heads, grantFor = null, raiseFloor, noteRole = () => {}, now = Date.now, category = null, ...options }) {
  /** The list key in use and the epoch it belongs to. @type {{ epoch: number, key: CryptoKey, role: string } | null} */
  let granted = null;

  // Opens this account's grant for the row's epoch. Returns false when the account holds no grant: it is no
  // longer on the list.
  /** @param {number} epoch @param {RoundContext | undefined} context */
  async function openGrant(epoch, context) {
    const pin = pins();
    if (!pin) throw new ListGrantError();
    let grant;
    if (grantFor) {
      grant = await grantFor(context);
    } else {
      const { data, error } = await client.from('noticas_list_members')
        .select('epoch,role,wrapped_key,signature,accepted_at').eq('list_id', id).eq('user_id', owner).maybeSingle();
      if (error) throw error;
      grant = data;
    }
    if (!grant) return false;
    const account = await accountKeys(context);
    // A list changes hands under the key it has, and its new owner gives out the next one: the grants of the
    // epoch of the handover are the previous owner's, every later one the pinned owner's.
    const signer = pin.handedOver && grant.epoch === pin.handedOver.epoch ? pin.handedOver : pin;
    // Checked against the pinned owner and the floor before the key is used for anything.
    const opened = await openListGrant({
      privateKey: account.privateKey, listId: id, ownerId: signer.owner, ownerSigningKey: signer.signingKey, recipientId: owner,
      recipientPublicKey: account.publicKey, epoch: grant.epoch, role: grant.role, wrappedKey: grant.wrapped_key,
      signature: grant.signature, epochFloor: pin.epoch,
    });
    // The row and the grant were read a moment apart, with a change of key in between. The next check reads both again.
    if (grant.epoch !== epoch) throw new Error('The list key changed while it was being read.');
    if (grant.epoch > pin.epoch) raiseFloor(grant.epoch);
    // The list is on this account's board, so the grant counts as accepted; saving needs that.
    if (!grant.accepted_at) {
      const { error: refused } = await client.rpc('noticas_respond_to_invite', { p_list_id: id, p_accept: true });
      if (refused) throw refused;
    }
    granted = { epoch, key: opened.key, role: opened.role };
    noteRole(opened.role);
    return true;
  }

  // The server names an owner other than the pinned one: the handovers from the pinned owner on are followed to
  // the one it names, and that owner is pinned. Each is one the owner pinned before it signed, at an epoch no
  // lower than the floor and later than the handover before it, so an old handover is never followed again
  // after the list came back to someone.
  /** @param {SharedPin} pin @param {string} ownerId */
  async function follow(pin, ownerId) {
    const { data, error } = await client.from('noticas_list_handovers').select('epoch,from_owner,to_owner,payload,signature,to_signature,challenge').eq('list_id', id);
    if (error) throw error;
    /** @type {{ epoch: number, from_owner: string, to_owner: string, payload: string, signature: string, to_signature?: string | null, challenge?: string | null }[]} */
    const rows = data ?? [];
    let current = pin, after = pin.epoch - 1;
    /** @type {PinnedMember[]} */
    let members = [];
    for (let steps = 0; current.owner !== ownerId; steps++) {
      const next = rows.filter(row => row.from_owner === current.owner && row.epoch > after).sort((a, b) => a.epoch - b.epoch)[0];
      if (!next || steps >= rows.length) throw new ListGrantError();
      const handover = await openListHandover({
        payload: next.payload, signature: next.signature, toSignature: next.to_signature ?? null, challenge: next.challenge ?? null,
        listId: id, fromOwner: current.owner, fromSigningKey: current.signingKey,
      });
      if (handover.epoch !== next.epoch || handover.to !== next.to_owner) throw new ListGrantError();
      after = handover.epoch;
      members = handover.members;
      current = {
        owner: handover.to, signingKey: handover.signingKey, epoch: Math.max(current.epoch, handover.epoch),
        handedOver: { owner: current.owner, signingKey: current.signingKey, epoch: handover.epoch },
      };
    }
    repin(current, members);
    return current;
  }

  // The key of a list in a shared category, from the category's content. Until the category has been read on this
  // device the list waits: it is not gone.
  /** @param {number} epoch @param {RoundContext | undefined} context */
  async function categoryKey(epoch, context) {
    const found = await /** @type {NonNullable<typeof category>} */ (category).key(epoch, context);
    if (!found) throw new Error('This list’s key is not known yet.');
    return found;
  }

  const remote = {
    /** @param {RoundContext | undefined} context */
    async head(context) {
      const row = (await heads(context)).get(id);
      if (!row) return null;
      if (category) {
        const floor = category.floor?.() ?? 1;
        if (row.epoch < floor) throw new StaleListEpochError();
        if (granted?.epoch !== row.epoch) {
          const found = await categoryKey(row.epoch, context);
          granted = { epoch: row.epoch, key: found.key, role: found.role };
          noteRole(found.role);
        }
        return { revision: row.revision, epoch: row.epoch };
      }
      const pinned = pins();
      if (!pinned) throw new ListGrantError();
      // A server that points the list at an owner the pinned one didn't hand it to is caught here, and one that
      // serves an older key below.
      const pin = row.owner_id === pinned.owner ? pinned : await follow(pinned, row.owner_id);
      if (row.epoch < pin.epoch) throw new StaleListEpochError();
      if (granted?.epoch !== row.epoch && !await openGrant(row.epoch, context)) return null;
      return { revision: row.revision, epoch: row.epoch };
    },
    /** @param {{ revision: string, epoch: number }} head */
    async open(head) {
      const { data: row, error } = await client.from('noticas_shared_lists')
        .select('revision,epoch,ciphertext').eq('id', id).eq('revision', head.revision).maybeSingle();
      if (error) throw error;
      const grant = granted;
      if (!row || row.epoch !== head.epoch || !grant || grant.epoch !== head.epoch) return null;
      const sealed = { listId: id, revision: row.revision, epoch: row.epoch, ciphertext: row.ciphertext };
      const epochFloor = category ? (category.floor?.() ?? 1) : (pins()?.epoch ?? 1);
      let opened;
      try {
        opened = await decryptSharedList(grant.key, sealed, epochFloor);
      } catch (error) {
        // The key a category's content gives is what someone in it saved, so a device goes by the key it last
        // opened the list with. When that one doesn't open the list as it stands now, the content's is tried.
        const other = await category?.other?.(row.epoch);
        if (!other || other.key === grant.key) throw error;
        try { opened = await decryptSharedList(other.key, sealed, epochFloor); } catch { throw error; }
        granted = { ...grant, key: other.key };
      }
      category?.opened?.(row.epoch, /** @type {NonNullable<typeof granted>} */ (granted).key, row.revision);
      return { content: readSharedList(opened.list, now()), generation: opened.generation };
    },
    /**
     * @param {{ expected: string | null, revision: string, generation: number, content: SharedListContent }} change
     * @param {{ revision: string, epoch: number }} head
     * @param {RoundContext | undefined} context
     */
    async save({ expected, revision, generation, content }, head, context) {
      const grant = granted;
      if (!grant || grant.epoch !== head.epoch) return false;
      // A list in a shared category is saved under the category's epoch, also when it was last saved under an
      // earlier one: that is how it comes under the key of a change of the category's key.
      const epoch = category ? category.epoch() ?? head.epoch : head.epoch;
      const key = epoch === grant.epoch ? grant.key : (await categoryKey(epoch, context)).key;
      const ciphertext = await encryptSharedList(key, { listId: id, revision, generation, epoch }, content);
      const { data, error } = await client.rpc('noticas_save_shared_list', {
        p_id: id, p_expected_revision: expected, p_new_revision: revision, p_epoch: epoch, p_ciphertext: ciphertext,
      });
      if (error) throw error;
      // The function answers with the row as it stands when someone else saved in between.
      const taken = !(Array.isArray(data) ? data.length : data);
      if (taken) category?.opened?.(epoch, key, revision);
      return taken;
    },
  };

  const container = createContainer({
    id, store, remote, merge: (base, device, cloud) => mergeSharedList(base, device, cloud, now()),
    permanent: sharedListErrorIsPermanent,
    // TEMPORARY, with convertNotesLists: a copy saved here before lists held both.
    upgrade: record => {
      convertSharedListContent(record?.content);
      convertSharedListContent(record?.base?.content);
      return record;
    },
    ...options,
  });
  return {
    ...container,
    get content() { return container.content; },
    get hasRecord() { return container.hasRecord; },
    get known() { return container.known; },
    get hasPendingChanges() { return container.hasPendingChanges; },
    get unsent() { return container.unsent; },
    get pendingBase() { return container.pendingBase; },
    get syncedRevision() { return container.syncedRevision; },
    get generation() { return container.generation; },
    get status() { return container.status; },
    /** This account's role on the list, once its grant has been opened. */
    get role() { return granted?.role ?? null; },
    /**
     * The list key this account holds, opened from its grant if it isn't yet: for the owner to give to someone
     * else. Null when the account holds no grant.
     * @param {RoundContext | undefined} context
     * @returns {Promise<{ epoch: number, key: CryptoKey, role: string } | null>}
     */
    async grant(context) {
      const floor = pins()?.epoch ?? 0;
      if (!granted || granted.epoch < floor) await remote.head(context);
      return granted;
    },
  };
}
