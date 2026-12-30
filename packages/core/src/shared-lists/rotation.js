import { uid } from '../model.js';
import { pinnedMembers } from '../shared-common.js';
import { encryptSharedList, makeListGrant, newListKey, verifyListGrant } from '../shared-list-crypto.js';
import { isAccountPublicKey } from '../workspace-crypto.js';
import {
  changePinned, pinnedOf, pointerOf, RECORD_AGAIN, ROTATE_AGAIN, SharedListError, sharedListError,
} from './helpers.js';

/**
 * @import { PinnedMember } from '../model.js'
 * @import { SyncRound } from '../sync.js'
 * @import { ProvenPerson, Row } from './state.js'
 */

/**
 * Epoch key rotation and owner grant-record reconciliation/upkeep for shared lists.
 * @param {import('./state.js').SharedListsContext} ctx
 * @returns {import('./state.js').SharedListsRotationMethods}
 */
export function createSharedListsRotation(ctx) {
  const { config, state } = ctx;
  const { sync, client, owner, accountKeys, now, rotates } = config;
  const { lists, floors, held, rotating } = state;

  /**
   * The people this account gave a list it owns to at `epoch`, as the grants on the server prove them: a grant
   * counts only when this account's own signing key signed it, over the public key it names, so the server can
   * put nobody into the owner's record. The key and address come from the owner's records of their other lists
   * when those know the person, and otherwise from the server, whose key is then checked by the signature and
   * whose address only labels the person. People in `known` are left out.
   * @returns {Promise<{ id: string, email: string, role: string, publicKey: string }[]>}
   */
  /** @param {string} sharedId @param {number} epoch @param {Set<string>} [known] @param {object} [round] */
  async function provenPeople(sharedId, epoch, known = new Set(), round = undefined) {
    const rows = round
      ? await ctx.listMembers({ round }, lists.get(sharedId), sharedId)
      : (await ctx.ask(client.from('noticas_list_members').select('user_id,epoch,role,wrapped_key,signature').eq('list_id', sharedId)) ?? []);
    const others = rows.filter((/** @type {Row} */ row) => row.user_id !== owner && row.epoch === epoch && !known.has(row.user_id));
    if (!others.length) return [];
    const [found, keys] = await Promise.all([ctx.ask(client.rpc('noticas_list_people_keys', { p_list_id: sharedId })), accountKeys()]);
    const pinned = pinnedMembers(sync.workspace);
    const people = [];
    for (const row of others) {
      const before = pinned.find(member => member.id === row.user_id);
      const told = (found ?? []).find((/** @type {Row} */ each) => each.user_id === row.user_id);
      const publicKey = before?.publicKey ?? told?.public_key;
      const email = before?.email ?? (typeof told?.email === 'string' ? told.email.trim().toLowerCase() : '');
      if (!isAccountPublicKey(publicKey) || !email) continue;
      try {
        await verifyListGrant({
          ownerSigningKey: keys.signingPublicKey, listId: sharedId, ownerId: owner, recipientId: row.user_id, recipientPublicKey: publicKey,
          epoch, role: row.role, wrappedKey: row.wrapped_key, signature: row.signature,
        });
      } catch { continue; }
      people.push({ id: row.user_id, email, role: row.role, publicKey });
    }
    return people;
  }

  /**
   * Puts back into the owner's record of a list anyone its grants prove this account gave the list's current key
   * to, whom the record doesn't name: the record lost them, as when the workspace came back from a copy made
   * before they were added. Another of the owner's devices puts someone into the record before it gives them a
   * grant, so only a device whose workspace is as the cloud has it does this, and the person it puts back is one
   * that device's own record would name. Resolves with whether anyone was put back.
   */
  /** @param {string} sharedId @param {object} [round] */
  async function completeRecord(sharedId, round = undefined) {
    const entry = lists.get(sharedId);
    const pointer = pointerOf(sync.workspace, sharedId);
    if (!entry?.epoch || !pointer || pointer.shared.owner !== owner || ctx.takingOver(sharedId) || !sync.inStep) return false;
    // Only the grants of the key version this device has pinned count: one the owner signed for an older version may
    // be for someone they have removed since, which a server showing that older version would bring back.
    const pinned = Math.max(pointer.shared.epoch, floors.get(sharedId) ?? 1);
    if (entry.epoch !== pinned) return false;
    const named = new Set((pointer.shared.members ?? []).filter(member => !member.pending).map(member => member.id));
    const people = await provenPeople(sharedId, pinned, named, round);
    if (!people.length || !sync.inStep || lists.get(sharedId) !== entry) return false;
    const current = pointerOf(sync.workspace, sharedId)?.shared.members ?? [];
    const missing = people.filter(person => !current.some(member => member.id === person.id));
    if (!missing.length) return false;
    // An address that was waiting for an account is the person who has one now.
    const saved = ctx.edit(workspace => changePinned(workspace, sharedId, ({ members = [], ...pins }) => ({
      ...pins, members: [...members.filter(member => !missing.some(person => person.id === member.id || (member.pending && person.email === member.email))), ...missing],
    })));
    if (saved) ctx.tell();
    return saved;
  }

  // After each look at the server, every few minutes for each list this account owns.
  /** @param {string} sharedId @param {object} [round] */
  function considerRecord(sharedId, round = undefined) {
    const entry = lists.get(sharedId);
    const pointer = pointerOf(sync.workspace, sharedId);
    if (!rotates || state.stopped || !entry || !pointer || pointer.shared.owner !== owner || held.has(sharedId) || !sync.inStep) return;
    if (now() - (entry.recorded ?? -Infinity) < RECORD_AGAIN) return;
    entry.recorded = now();
    completeRecord(sharedId, round).catch(() => {});
  }

  /**
   * Changes the key of a list this account owns, so that nobody who has gone from it holds the key to what is
   * written from now on: the contents go up under a new key with the next epoch, with a new grant for everyone
   * who stays, in one step on the server. The people in the owner's record marked `removing` are taken off the
   * list in that same step.
   *
   * The owner's record decides who gets the new key, never the server's rows: a grant goes only to someone in
   * the record, to the public key saved there. Someone on the server's list the record doesn't know was added
   * by another of the owner's devices a moment ago, and the change waits for that record to arrive.
   *
   * Resolves with whether the key was changed. False means not now: this device holds changes it has not sent,
   * someone saved in between, or the record is behind. Whatever made the change due is still there for the next
   * round to try again.
   * @param {string} sharedId
   * @returns {Promise<boolean>}
   */
  function rotate(sharedId) {
    const running = rotating.get(sharedId);
    if (running) return running;
    const work = (async () => {
      const entry = lists.get(sharedId);
      const record = pinnedOf(ctx.owned(sharedId)).members ?? [];
      if (!entry) throw new SharedListError('missing');
      const { container } = entry;
      const granted = await container.grant({ round: {} });
      // A list that was handed to this account has its first change of key made with the key the account was
      // given as someone on the list: the new key is its own to give out.
      const handed = ctx.pins(sharedId)?.handedOver;
      if (granted?.role !== 'owner' && !(granted && handed?.epoch === granted.epoch)) throw new SharedListError('not-owner');
      const [rows, invited, keys] = await Promise.all([
        ctx.ask(client.from('noticas_list_members').select('user_id').eq('list_id', sharedId)),
        ctx.ask(client.from('noticas_list_invites').select('email,accepted_by').eq('list_id', sharedId)),
        accountKeys(),
      ]);
      const onList = new Set((rows ?? []).map((/** @type {Row} */ row) => row.user_id));
      if ([...onList].some(id => id !== owner && !record.some(member => member.id === id))) {
        // Someone the owner's own signature gave the key to, whom the record has lost, is put back for the next
        // round; anyone else waits for the record to arrive from another of the owner's devices.
        await completeRecord(sharedId).catch(() => false);
        return false;
      }
      const going = record.filter(member => member.removing);
      const staying = record.filter(member => !member.removing && onList.has(member.id));
      // People in the record who are neither on the list nor invited to it have gone on their own.
      /** @param {PinnedMember} member */
      const asked = member => (invited ?? []).some((/** @type {Row} */ invite) => invite.email === member.email || invite.accepted_by === member.id);
      const left = record.filter(member => !member.removing && !onList.has(member.id) && !asked(member));
      // The record lets go of the people who are off the list.
      const forget = () => {
        const gone = new Set([...going, ...left].map(member => member.id));
        if (!gone.size) return;
        ctx.edit(workspace => changePinned(workspace, sharedId, ({ members = [], ...pinned }) => {
          // A record left empty says that the list had people on it and has none now: it is then taken back.
          return { ...pinned, members: members.filter(member => !gone.has(member.id)) };
        }));
        ctx.tell();
      };
      // Another of the owner's devices has already changed the key and taken these people off: only this
      // device's record was behind.
      // Nobody is left once these people are let go of, and nobody has to be taken off: the list needs no new
      // key, since it is about to be its owner's own again.
      const empties = record.length === going.length + left.length;
      if ((!entry.due || empties) && !going.some(member => onList.has(member.id))) {
        forget();
        await ctx.takeBack(sharedId);
        return true;
      }
      const next = await newListKey(granted.epoch + 1);
      const grants = await Promise.all([{ id: owner, publicKey: keys.publicKey, role: 'owner' }, ...staying].map(async person => {
        // Everyone who holds a grant now was recorded with their key and role.
        const { publicKey, role } = /** @type {{ publicKey: string, role: string }} */ (person);
        const grant = await makeListGrant({
          listKey: next.key, signingKey: keys.signingKey, listId: sharedId, epoch: next.epoch, ownerId: owner, recipientId: person.id,
          recipientPublicKey: publicKey, role,
        });
        return { user_id: person.id, role, wrapped_key: grant.wrappedKey, signature: grant.signature };
      }));
      // The contents go up whole, so they are taken only when this device holds nothing the server lacks. They
      // are read here, after everything that takes time, and the server refuses them if someone saved since.
      const expected = container.syncedRevision;
      const content = container.content;
      if (!expected || !content || lists.get(sharedId) !== entry || state.stopped) return false;
      const revision = uid();
      const generation = container.generation + 1;
      const answer = await client.rpc('noticas_rotate_list_key', {
        p_id: sharedId, p_expected_revision: expected, p_new_revision: revision, p_new_epoch: next.epoch,
        p_ciphertext: await encryptSharedList(next.key, { listId: sharedId, revision, generation, epoch: next.epoch }, content),
        p_grants: grants, p_removed: going.map(member => member.id),
      }).then(result => result, (/** @type {import('../loose-types.js').Caught} */ failure) => ({ data: null, error: failure }));
      if (answer.error) {
        // The people on the list changed while this was being put together. The next round reads them again.
        if (answer.error.code === 'NS001') return false;
        throw sharedListError(answer.error);
      }
      // The server answers with the row as it stands when someone saved in between.
      if (Array.isArray(answer.data) ? answer.data.length : answer.data) return false;
      entry.due = false;
      forget();
      // The floor rises with the key, so this device never accepts the old one again; the list is then read
      // back under the new key like any other change.
      ctx.raiseFloor(sharedId, next.epoch);
      sync.wake();
      ctx.tell();
      await ctx.takeBack(sharedId);
      return true;
    })().finally(() => rotating.delete(sharedId));
    rotating.set(sharedId, work);
    return work;
  }

  // After each look at the server: a list of this account's whose key is due for a change gets one. It is due
  // when the server says someone has gone from it, and when the owner's record says someone is to be removed.
  /** @param {string} sharedId */
  function considerRotation(sharedId) {
    const entry = lists.get(sharedId);
    if (!rotates || state.stopped || !entry || rotating.has(sharedId) || held.has(sharedId)) return;
    const holder = pointerOf(sync.workspace, sharedId);
    if (!holder || holder.shared.owner !== owner) return;
    const due = entry.due || (holder.shared.members ?? []).some(member => member.removing);
    if (!due && !ctx.alone(sharedId)) return;
    if (now() - (entry.rotated ?? -Infinity) < ROTATE_AGAIN) return;
    // A list nobody else is on any more is taken back; one that people have gone from gets a new key first.
    (due ? rotate(sharedId) : ctx.takeBack(sharedId)).then(done => { entry.rotated = done ? undefined : now(); }, () => { entry.rotated = now(); });
  }

  return { provenPeople, completeRecord, considerRecord, rotate, considerRotation };
}
