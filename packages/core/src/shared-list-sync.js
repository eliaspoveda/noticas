// One shared list as a container of the sync engine (container.js): its row in the cloud, read with the list
// key this account was granted and saved through the database function that checks who may save.
//
// Nothing the server says about a list is trusted to hand out its key. The list's owner and the owner's signing
// key were pinned on the list's pointer when the list reached this account, with the highest key epoch accepted
// so far, the epoch floor. A row that names another owner, a grant the pinned owner didn't sign as it stands, and
// a row or grant from below the floor are all refused, and the list shows as unavailable until that changes.
import { createContainer } from './container.js';
import { mergeSharedList, readSharedList } from './shared-list.js';
import {
  decryptSharedList, encryptSharedList, InvalidSharedListError, ListGrantError, openListGrant, StaleListEpochError,
} from './shared-list-crypto.js';
import { NewerWorkspaceError, WorkspaceLimitError } from './workspace-backup.js';

/** Whether an error from a shared list is one that checking again won't cure by itself. */
export const sharedListErrorIsPermanent = error => Boolean(error?.code || error?.status) || error?.name === 'OperationError'
  || [ListGrantError, StaleListEpochError, InvalidSharedListError, NewerWorkspaceError, WorkspaceLimitError].some(kind => error instanceof kind);

/**
 * @param {{
 *   id: string, owner: string, client: any, store: import('./record-store.js').RecordStore,
 *   pins: () => { owner: string, signingKey: string, epoch: number } | null,
 *   accountKeys: (context: any) => Promise<{ publicKey: string, privateKey: CryptoKey }>,
 *   heads: (context: any) => Promise<Map<string, any>>,
 *   raiseFloor: (epoch: number) => void,
 *   now?: () => number,
 * } & Record<string, any>} options
 * `id` is the shared list's ID and `owner` this account's. `pins` reads what is pinned on the list's pointer now.
 * `heads` gives each list's row without its contents, for one round of checks. `raiseFloor` saves a higher epoch
 * floor on the pointer. The rest is passed on to the container.
 */
export function createSharedListContainer({ id, owner, client, store, pins, accountKeys, heads, raiseFloor, now = Date.now, ...options }) {
  /** The list key in use and the epoch it belongs to. @type {{ epoch: number, key: CryptoKey, role: string } | null} */
  let granted = null;

  // Opens this account's grant for the row's epoch. Returns false when the account holds no grant: it is no
  // longer on the list.
  async function openGrant(epoch, context) {
    const pin = pins();
    if (!pin) throw new ListGrantError();
    const { data: grant, error } = await client.from('noticas_list_members')
      .select('epoch,role,wrapped_key,signature,accepted_at').eq('list_id', id).eq('user_id', owner).maybeSingle();
    if (error) throw error;
    if (!grant) return false;
    const account = await accountKeys(context);
    // Checked against the pinned owner and the floor before the key is used for anything.
    const opened = await openListGrant({
      privateKey: account.privateKey, listId: id, ownerId: pin.owner, ownerSigningKey: pin.signingKey, recipientId: owner,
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
    return true;
  }

  const remote = {
    async head(context) {
      const row = (await heads(context)).get(id);
      if (!row) return null;
      const pin = pins();
      // A server that points the list at another owner is caught here, and one that serves an older key below.
      if (!pin || row.owner_id !== pin.owner) throw new ListGrantError();
      if (row.epoch < pin.epoch) throw new StaleListEpochError();
      if (granted?.epoch !== row.epoch && !await openGrant(row.epoch, context)) return null;
      return { revision: row.revision, epoch: row.epoch };
    },
    async open(head) {
      const { data: row, error } = await client.from('noticas_shared_lists')
        .select('revision,epoch,ciphertext').eq('id', id).eq('revision', head.revision).maybeSingle();
      if (error) throw error;
      const grant = granted;
      if (!row || row.epoch !== head.epoch || !grant || grant.epoch !== head.epoch) return null;
      const { list, generation } = await decryptSharedList(grant.key,
        { listId: id, revision: row.revision, epoch: row.epoch, ciphertext: row.ciphertext }, pins()?.epoch ?? 1);
      return { content: readSharedList(list, now()), generation };
    },
    async save({ expected, revision, generation, content }, head) {
      const grant = granted;
      if (!grant || grant.epoch !== head.epoch) return false;
      const ciphertext = await encryptSharedList(grant.key, { listId: id, revision, generation, epoch: head.epoch }, content);
      const { data, error } = await client.rpc('noticas_save_shared_list', {
        p_id: id, p_expected_revision: expected, p_new_revision: revision, p_epoch: head.epoch, p_ciphertext: ciphertext,
      });
      if (error) throw error;
      // The function answers with the row as it stands when someone else saved in between.
      return !(Array.isArray(data) ? data.length : data);
    },
  };

  const container = createContainer({
    id, store, remote, merge: (base, device, cloud) => mergeSharedList(base, device, cloud, now()),
    permanent: sharedListErrorIsPermanent, ...options,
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
     * @returns {Promise<{ epoch: number, key: CryptoKey, role: string } | null>}
     */
    async grant(context) {
      if (!granted) await remote.head(context);
      return granted;
    },
  };
}
