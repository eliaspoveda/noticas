import { uid } from '../model.js';
import { pinnedMembers } from '../shared-common.js';
import { encryptSharedCategory, exportListKey, makeCategoryGrant, newListKey, verifyCategoryGrant } from '../shared-list-crypto.js';
import { isAccountPublicKey } from '../workspace-crypto.js';
import { changePins } from './helpers.js';

/**
 * @import { Caught } from '../loose-types.js'
 * @import { SharedCategoryEntry } from '../shared-category.js'
 * @import { Row } from '../shared-lists/state.js'
 * @import { ProvenMember } from './state.js'
 */

/**
 * Epoch key rotation and owner grant-record reconciliation for shared categories.
 * @param {import('./state.js').SharedCategoriesContext} ctx
 * @returns {import('./state.js').SharedCategoryRotationMethods}
 */
export function createCategoryRotation(ctx) {
  const { env, coordinator, state } = ctx;
  const { sync, client, owner, accountKeys } = env;
  const { edit, tell, error: makeError } = coordinator;
  const { entries, rotating } = state;

  /**
   * The people this account gave a category it owns to at `epoch`, as the grants on the server prove them: a grant
   * counts only when this account's own signing key signed it, over the public key it names, so the server can put
   * nobody into the owner's record. The key and address come from the owner's other records when those know the
   * person, and otherwise from the server, whose key is then checked by the signature and whose address only
   * labels the person. People in `known` are left out.
   * @param {string} categoryId
   * @param {number} epoch
   * @param {Set<string>} known
   * @returns {Promise<ProvenMember[]>}
   */
  async function provenPeople(categoryId, epoch, known) {
    const rows = await ctx.ask(client.from('noticas_category_members').select('user_id,epoch,role,wrapped_key,signature').eq('category_id', categoryId)) ?? [];
    const others = rows.filter((/** @type {Row} */ row) => row.user_id !== owner && row.epoch === epoch && !known.has(row.user_id));
    if (!others.length) return [];
    const [found, keys] = await Promise.all([ctx.ask(client.rpc('noticas_category_people_keys', { p_category_id: categoryId })), accountKeys()]);
    const pinned = pinnedMembers(sync.workspace);
    const people = [];
    for (const row of others) {
      const before = pinned.find(member => member.id === row.user_id);
      const told = (found ?? []).find((/** @type {Row} */ each) => each.user_id === row.user_id);
      const publicKey = before?.publicKey ?? told?.public_key;
      const email = before?.email ?? (typeof told?.email === 'string' ? told.email.trim().toLowerCase() : '');
      if (!isAccountPublicKey(publicKey) || !email) continue;
      try {
        await verifyCategoryGrant({
          ownerSigningKey: keys.signingPublicKey, categoryId, ownerId: owner, recipientId: row.user_id, recipientPublicKey: publicKey,
          epoch, role: row.role, wrappedKey: row.wrapped_key, signature: row.signature,
        });
      } catch { continue; }
      people.push({ id: row.user_id, email, publicKey });
    }
    return people;
  }

  /**
   * Puts back into the owner's record of a category anyone its grants prove this account gave the category's
   * current key to, whom the record doesn't name: the record lost them, as when the workspace came back from a
   * copy made before they were added. Another of the owner's devices puts someone into the record before it gives
   * them a grant, so only a device whose workspace is as the cloud has it does this. Resolves with whether anyone
   * was put back.
   * @param {string} categoryId
   */
  async function completeRecord(categoryId) {
    const entry = entries.get(categoryId);
    const pin = ctx.pinsOf(categoryId);
    // Only grants of the key version this device has pinned count: one the owner signed for an older version may
    // be for someone removed since.
    if (!entry?.epoch || !pin || pin.owner !== owner || !sync.inStep || entry.epoch !== pin.epoch) return false;
    const named = new Set((pin.members ?? []).filter(member => !member.pending).map(member => member.id));
    const people = await provenPeople(categoryId, pin.epoch, named);
    if (!people.length || !sync.inStep || entries.get(categoryId) !== entry) return false;
    const current = ctx.pinsOf(categoryId)?.members ?? [];
    const missing = people.filter(person => !current.some(member => !member.pending && member.id === person.id));
    if (!missing.length) return false;
    // An address that was waiting for an account is the person who has one now.
    const saved = edit(workspace => changePins(workspace, categoryId, ({ members = [], ...pins }) => ({
      ...pins, joined: true,
      members: [...members.filter(member => !missing.some(person => person.id === member.id || (member.pending && person.email === member.email))), ...missing],
    })));
    if (saved) tell();
    return saved;
  }

  /**
   * Changes a category's key: the next epoch, a new key for every list in it, and a new grant for everyone who
   * stays. `removed` are taken out. The lists are saved again under the new key afterwards.
   * @param {string} categoryId
   * @param {string[]} [removed]
   * @returns {Promise<void>}
   */
  function rotate(categoryId, removed = []) {
    const work = (rotating.get(categoryId) ?? Promise.resolve()).catch(() => {}).then(() => rotateNow(categoryId, removed));
    rotating.set(categoryId, work);
    void work.finally(() => { if (rotating.get(categoryId) === work) rotating.delete(categoryId); }).catch(() => {});
    return work;
  }

  /** @param {string} categoryId @param {string[]} removed */
  async function rotateNow(categoryId, removed) {
    ctx.owned(categoryId);
    for (let attempt = 0; attempt < 3; attempt++) {
      if (!await ctx.refresh(categoryId, { round: {} })) throw makeError('closed');
      const entry = entries.get(categoryId);
      if (!entry?.content || !entry.key) throw makeError('closed');
      // The category as that one look gave it: its content goes up again whole, against the revision it was read
      // at, so the server refuses it when anyone saved since and it is put together again from what they saved.
      const { content: held, revision: expected, generation: saved, epoch: current, rows: listRows } = entry;
      const keys = await accountKeys();
      const epoch = current + 1;
      const { key } = await newListKey(epoch);
      const rows = await ctx.ask(client.from('noticas_category_members').select('user_id').eq('category_id', categoryId)) ?? [];
      // The owner's record decides who gets the new key, never the server's rows: a grant goes only to someone in
      // the record, to the public key saved there. Someone on the server's list whom the record doesn't know is
      // put back when the owner's own signature gave them the current key; anyone else was added by another of the
      // owner's devices a moment ago, or by the server, and the change waits. Nobody is taken out over it.
      const members = ctx.pinsOf(categoryId)?.members ?? [];
      const removing = new Set([
        ...removed,
        ...members.filter(member => member.removing && !member.pending).map(member => member.id),
      ]);
      removing.delete(owner);
      const record = members.filter(member => !member.pending && !removing.has(member.id) && isAccountPublicKey(member.publicKey));
      /** @type {string[]} */
      const staying = rows.map((/** @type {Row} */ row) => row.user_id).filter((/** @type {string} */ id) => id !== owner && !removing.has(id));
      const removedIds = [...removing].filter(id => rows.some((/** @type {Row} */ row) => row.user_id === id));
      if (staying.some(id => !record.some(member => member.id === id))) {
        if (await completeRecord(categoryId).catch(() => false)) continue;
        throw makeError('record-behind');
      }
      const grants = [];
      for (const id of [owner, ...staying]) {
        const publicKey = /** @type {string} */ (id === owner ? keys.publicKey : record.find(member => member.id === id)?.publicKey);
        const role = id === owner ? 'owner' : 'editor';
        const made = await makeCategoryGrant({
          categoryKey: key, categoryId, epoch, ownerId: owner, signingKey: keys.signingKey, recipientId: id, recipientPublicKey: publicKey, role,
        });
        grants.push({ user_id: id, role, wrapped_key: made.wrappedKey, signature: made.signature });
      }
      // Every list gets a new key for the new epoch. It keeps the key of the epoch its row was under when the
      // rows were read, and the key of the epoch that is current until this change lands: a device may save the
      // list under that one at any moment up to then, and the server takes a list under no other. Those are all
      // the epochs the row can be under when the change lands, so the content never lacks the key that opens it.
      /** @param {SharedCategoryEntry} each @returns {Promise<SharedCategoryEntry>} */
      const rekey = async each => {
        const fresh = await exportListKey((await newListKey(epoch)).key);
        const kept = [current, listRows?.get(each.id)?.epoch ?? 0].filter(known => known && each.keys[known]);
        return { ...each, keys: { [epoch]: fresh, ...Object.fromEntries(kept.map(known => [known, each.keys[known]])) } };
      };
      const content = { ...held, lists: await Promise.all(held.lists.map(rekey)), deleted: await Promise.all(held.deleted.map(rekey)) };
      const revision = uid();
      const generation = saved + 1;
      const ciphertext = await encryptSharedCategory(key, { categoryId, revision, generation, epoch }, content);
      let data;
      try {
        data = await ctx.ask(client.rpc('noticas_rotate_category_key', {
          p_id: categoryId, p_expected_revision: expected, p_new_revision: revision, p_new_epoch: epoch, p_ciphertext: ciphertext,
          p_grants: grants, p_removed: removedIds,
        }));
      } catch (error) {
        if (/** @type {Caught} */ (error).cause?.code === 'NS001') continue;
        throw error;
      }
      if (Array.isArray(data) ? data.length : data) continue;
      Object.assign(entry, { content, revision, generation, epoch, key, role: 'owner', due: false });
      edit(workspace => changePins(workspace, categoryId, ({ members = [], ...pins }) => ({
        ...pins, epoch: Math.max(pins.epoch, epoch), members: members.filter(member => !removing.has(member.id)),
      })));
      ctx.persist(categoryId);
      for (const listId of entry.rows?.keys() ?? []) ctx.saveAgain(categoryId, listId);
      tell();
      return;
    }
    throw makeError('failed');
  }

  return { provenPeople, completeRecord, rotate };
}
