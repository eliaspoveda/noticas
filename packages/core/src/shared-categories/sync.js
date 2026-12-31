import { uid } from '../model.js';
import { readSharedCategory, stampSharedCategory } from '../shared-category.js';
import {
  decryptSharedCategory, decryptSharedList, encryptSharedCategory, encryptSharedList, importListKey, openCategoryGrant,
} from '../shared-list-crypto.js';
import { categoryOf, changePins, codeOf, RECORD, RETRY, same } from './helpers.js';

/**
 * @import { Answer } from '../loose-types.js'
 * @import { PinnedMember, SharedCategoryPin } from '../model.js'
 * @import { SharedCategoryContent, SharedCategoryEntry } from '../shared-category.js'
 * @import { RoundContext, Row } from '../shared-lists/state.js'
 * @import { CategoryEntry, KeptKey, ListRow, OpenedKey } from './state.js'
 */

/**
 * Storage persistence, server row/grant fetching, commit queue, list-key tracking, and epoch resaving.
 * @param {import('./state.js').SharedCategoriesContext} ctx
 * @returns {import('./state.js').SharedCategorySyncMethods}
 */
export function createCategorySync(ctx) {
  const { env, coordinator, state } = ctx;
  const { sync, client, owner, store, accountKeys, now } = env;
  const { edit, tell, listEntry, error: makeError } = coordinator;
  const { entries, listKeys, texts, committing, resaved } = state;

  /** @param {string} categoryId */
  const pinsOf = categoryId => categoryOf(sync.workspace, categoryId)?.sharedCategory ?? null;

  /** @param {string} categoryId */
  const owned = categoryId => {
    const pin = pinsOf(categoryId);
    if (!pin || pin.owner !== owner) throw makeError('not-owner');
    return pin;
  };

  /** @param {string} categoryId @param {(members: PinnedMember[]) => PinnedMember[]} change */
  const keepMembers = (categoryId, change) => edit(workspace => changePins(workspace, categoryId, ({ members = [], ...pins }) => ({ ...pins, members: change(members) })));

  /** @param {PromiseLike<Answer>} request @returns {Promise<Answer['data']>} */
  const ask = async request => {
    let answer;
    try { answer = await request; } catch (error) { throw makeError('offline', error); }
    if (answer.error) throw makeError(codeOf(answer.error), answer.error);
    return answer.data;
  };

  /** @param {string} categoryId @returns {CategoryEntry} */
  function entryOf(categoryId) {
    const known = entries.get(categoryId);
    if (known) return known;
    /** @type {CategoryEntry} */
    const entry = { content: null, revision: null, generation: 0, epoch: 0, key: null, role: null, rows: null, status: 'loading', kept: new Map(), stamp: null };
    entries.set(categoryId, entry);
    // What this device read last time, so the category and its lists show without a connection, and the key
    // that last opened each of its lists.
    entry.loaded = store.get(RECORD + categoryId).then(stored => {
      const saved = stored?.record;
      entry.stamp = stored?.stamp ?? null;
      for (const [listId, kept] of Object.entries(/** @type {Record<string, KeptKey>} */ (saved?.kept ?? {}))) if (!entry.kept.has(listId)) entry.kept.set(listId, kept);
      if (!saved?.content || entry.content) return;
      entry.content = readSharedCategory(saved.content);
      entry.rows = new Map(Object.entries(saved.rows ?? {}));
      entry.role = saved.role ?? null;
      entry.revision = typeof saved.revision === 'string' ? saved.revision : null;
      entry.epoch = Number.isSafeInteger(saved.epoch) ? saved.epoch : 0;
      entry.generation = Number.isSafeInteger(saved.generation) ? saved.generation : 0;
      entry.status = 'stored';
      tell();
    }).catch(() => {});
    return entry;
  }

  // Stores what this device holds of a category. A record is written against the stamp it was read with: when
  // another tab wrote it since, the keys that tab kept are taken in and the record goes over its.
  /** @param {string} categoryId */
  function persist(categoryId) {
    const entry = entries.get(categoryId);
    if (!entry?.content) return;
    const record = () => {
      const held = new Set([...entry.content?.lists ?? [], ...entry.content?.deleted ?? []].map(each => each.id));
      return {
        content: entry.content, rows: Object.fromEntries(entry.rows ?? []), role: entry.role,
        revision: entry.revision, epoch: entry.epoch, generation: entry.generation,
        kept: Object.fromEntries([...entry.kept].filter(([listId]) => held.has(listId))),
      };
    };
    entry.storing = (entry.storing ?? entry.loaded ?? Promise.resolve()).then(async () => {
      if (entries.get(categoryId) !== entry) return;
      let stamp = await store.put(RECORD + categoryId, record(), entry.stamp ?? null);
      if (stamp === false) {
        const stored = await store.get(RECORD + categoryId);
        for (const [listId, kept] of Object.entries(/** @type {Record<string, KeptKey>} */ (stored?.record?.kept ?? {}))) if (!entry.kept.has(listId)) entry.kept.set(listId, kept);
        stamp = await store.put(RECORD + categoryId, record(), stored?.stamp ?? null);
      }
      if (stamp) entry.stamp = stamp;
    }).catch(() => {});
  }

  async function fetchCategoryHeads() {
    const { data, error } = await client.from('noticas_shared_categories')
      .select('id,owner_id,epoch,revision,rotation_due');
    if (error) throw error;
    return new Map((data ?? []).map((/** @type {Row} */ row) => [row.id, row]));
  }

  /** @param {RoundContext | undefined} context @returns {Promise<Map<string, Row>>} */
  async function categoryHeads(context) {
    const round = context?.round;
    if (round?.syncHeads?.sharedCategories) return round.syncHeads.sharedCategories;
    if (!round) return fetchCategoryHeads();
    round.categoryHeads ??= fetchCategoryHeads();
    return round.categoryHeads;
  }

  async function fetchListHeads() {
    const { data, error } = await client.from('noticas_shared_lists')
      .select('id,owner_id,epoch,revision,rotation_due,category_id,deleted_at');
    if (error) throw error;
    return new Map((data ?? []).map((/** @type {Row} */ row) => [row.id, row]));
  }

  /** @param {string} categoryId @param {RoundContext | undefined} context @returns {Promise<Map<string, ListRow>>} */
  async function listRowsFromRound(categoryId, context) {
    const round = context?.round;
    if (!round) return fetchRows(categoryId);
    const rows = round.syncHeads?.sharedLists ?? await (round.listHeads ??= fetchListHeads());
    const result = new Map();
    for (const [id, row] of rows) {
      if (row.category_id === categoryId) {
        result.set(id, { epoch: row.epoch, revision: row.revision, deleted_at: row.deleted_at ?? null });
      }
    }
    return result;
  }

  /** @param {string} categoryId @returns {Promise<Row | null>} */
  async function fetchRow(categoryId) {
    const { data, error } = await client.from('noticas_shared_categories')
      .select('id,owner_id,epoch,revision,generation,ciphertext,rotation_due').eq('id', categoryId).maybeSingle();
    if (error) throw error;
    return data;
  }

  /** @param {string} categoryId @returns {Promise<Map<string, ListRow>>} */
  async function fetchRows(categoryId) {
    const { data, error } = await client.from('noticas_shared_lists').select('id,epoch,revision,deleted_at').eq('category_id', categoryId);
    if (error) throw error;
    return new Map((data ?? []).map((/** @type {Row} */ row) => [row.id, { epoch: row.epoch, revision: row.revision, deleted_at: row.deleted_at ?? null }]));
  }

  // Opens this account's grant for the category's epoch with the pinned owner. Null when it holds none: it is no
  // longer in the category.
  /**
   * @param {string} categoryId
   * @param {number} epoch
   * @param {SharedCategoryPin} pin
   * @param {RoundContext | undefined} context
   * @returns {Promise<OpenedKey | null>}
   */
  async function openGrant(categoryId, epoch, pin, context) {
    const { data: grant, error } = await client.from('noticas_category_members')
      .select('epoch,role,wrapped_key,signature,accepted_at').eq('category_id', categoryId).eq('user_id', owner).maybeSingle();
    if (error) throw error;
    if (!grant) return null;
    const account = await accountKeys(context);
    const opened = await openCategoryGrant({
      privateKey: account.privateKey, categoryId, ownerId: pin.owner, ownerSigningKey: pin.signingKey, recipientId: owner,
      recipientPublicKey: account.publicKey, epoch: grant.epoch, role: grant.role, wrappedKey: grant.wrapped_key, signature: grant.signature,
      epochFloor: pin.epoch,
    });
    if (grant.epoch !== epoch) throw new Error('The category key changed while it was being read.');
    if (!grant.accepted_at) {
      const { error: refused } = await client.rpc('noticas_respond_to_category_invite', { p_category_id: categoryId, p_accept: true });
      if (refused) throw refused;
    }
    return opened;
  }

  // Reads a category's row and takes up what changed. Returns false when the category is gone for this account.
  // When `useHead` is true (routine sync rounds), checks the lightweight head first and skips downloading
  // ciphertext and the member grant when nothing moved.
  /** @param {string} categoryId @param {RoundContext | undefined} context @returns {Promise<boolean>} */
  async function refresh(categoryId, context, { show = true, useHead = false } = {}) {
    const entry = entryOf(categoryId);
    await entry.loaded;
    const pin = pinsOf(categoryId);
    if (useHead && !committing.has(categoryId) && !state.adding.size && !state.sharingNow.has(categoryId)) {
      const head = (await categoryHeads(context)).get(categoryId);
      if (!head) return false;
      if (!pin) return true;
      if (head.owner_id !== pin.owner || head.epoch < pin.epoch) {
        entry.status = 'unavailable';
        tell();
        return true;
      }
      if (entry.content && entry.revision === head.revision && entry.epoch === head.epoch && entry.role) {
        const nextRows = await listRowsFromRound(categoryId, context);
        if (committing.has(categoryId) || state.adding.size || state.sharingNow.has(categoryId)) return true;
        const rowsChanged = !same(Object.fromEntries(entry.rows ?? []), Object.fromEntries(nextRows));
        entry.rows = nextRows;
        entry.due = Boolean(head.rotation_due);
        entry.status = 'ready';
        if (rowsChanged) persist(categoryId);
        if (show) ctx.reconcile(categoryId);
        return true;
      }
    }
    // Falling through to a full category fetch means the category changed or writes are in flight;
    // invalidate any prefetched round heads so list containers read fresh state afterwards.
    if (context?.round) {
      delete context.round.syncHeads;
      delete context.round.listHeads;
    }
    const row = await fetchRow(categoryId);
    if (!row) return false;
    if (!pin) return true;
    const busyNow = () => useHead && (committing.has(categoryId) || state.rotating.has(categoryId) || state.adding.size > 0 || state.sharingNow.has(categoryId));
    if (busyNow()) return true;
    if (row.owner_id !== pin.owner || row.epoch < pin.epoch) {
      entry.status = 'unavailable';
      tell();
      return true;
    }
    if (entry.content && row.epoch < entry.epoch) return true;
    if (entry.epoch !== row.epoch || !entry.key) {
      const opened = await openGrant(categoryId, row.epoch, pin, context);
      if (!opened) return false;
      if (busyNow() || (entry.content && row.epoch < entry.epoch)) return true;
      Object.assign(entry, { key: opened.key, role: opened.role, epoch: row.epoch });
      if (row.epoch > pin.epoch) edit(workspace => changePins(workspace, categoryId, pins => pins.epoch >= row.epoch ? pins : { ...pins, epoch: row.epoch }));
    }
    if (entry.revision !== row.revision) {
      const { content, generation } = await decryptSharedCategory(/** @type {CryptoKey} */ (entry.key),
        { categoryId, revision: row.revision, epoch: row.epoch, ciphertext: row.ciphertext }, pin.epoch);
      if (busyNow() || (entry.content && typeof entry.generation === 'number' && generation < entry.generation)) return true;
      Object.assign(entry, { content: readSharedCategory(content), revision: row.revision, generation });
    }
    const nextRows = useHead ? await listRowsFromRound(categoryId, context) : await fetchRows(categoryId);
    if (busyNow()) return true;
    entry.rows = nextRows;
    entry.due = Boolean(row.rotation_due);
    entry.status = 'ready';
    persist(categoryId);
    if (show) ctx.reconcile(categoryId);
    return true;
  }

  /**
   * Changes a category's content on the server: `change` is given the content as it stands and returns the next,
   * or the same to change nothing. Tried again over someone else's save.
   * @param {string} categoryId
   * @param {(content: SharedCategoryContent) => SharedCategoryContent | null} change
   * @returns {Promise<SharedCategoryContent>}
   */
  function commit(categoryId, change, context = /** @type {RoundContext} */ ({ round: {} })) {
    const work = (committing.get(categoryId) ?? Promise.resolve()).catch(() => {}).then(() => commitNow(categoryId, change, context));
    committing.set(categoryId, work);
    void work.finally(() => { if (committing.get(categoryId) === work) committing.delete(categoryId); }).catch(() => {});
    return work;
  }

  /**
   * @param {string} categoryId
   * @param {(content: SharedCategoryContent) => SharedCategoryContent | null} change
   * @param {RoundContext | undefined} context
   * @returns {Promise<SharedCategoryContent>}
   */
  async function commitNow(categoryId, change, context) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const entry = entryOf(categoryId);
      // Read without putting the board back to it: the change the person just made there is on its way.
      if (!await refresh(categoryId, context, { show: false })) throw makeError('closed');
      if (!entry.key || !entry.content) throw makeError('offline');
      const next = change(entry.content);
      if (!next || same(next, entry.content)) {
        ctx.reconcile(categoryId);
        return entry.content;
      }
      const stamped = stampSharedCategory(entry.content, next, now());
      const revision = uid();
      const generation = entry.generation + 1;
      const ciphertext = await encryptSharedCategory(entry.key, { categoryId, revision, generation, epoch: entry.epoch }, stamped);
      const data = await ask(client.rpc('noticas_save_shared_category', {
        p_id: categoryId, p_expected_revision: entry.revision, p_new_revision: revision, p_epoch: entry.epoch, p_ciphertext: ciphertext,
      }));
      if (Array.isArray(data) ? data.length : data) continue;
      Object.assign(entry, { content: stamped, revision, generation });
      persist(categoryId);
      ctx.reconcile(categoryId);
      return stamped;
    }
    throw makeError('failed');
  }

  // A list still saved under an older epoch of its category is saved again under the current one, by whichever
  // device gets to it: a list on the board through its container, a deleted one straight to the server. Resolves
  // with whether a save was sent: a list this device has not read yet is tried again at the next look.
  /** @param {string} categoryId @param {string} listId */
  async function resave(categoryId, listId) {
    const entry = entries.get(categoryId);
    const container = listEntry(listId)?.container;
    const listed = entry?.rows?.get(listId);
    if (container && listed && !listed.deleted_at) {
      await container.load();
      if (!container.known || container.unsent || !container.content) return false;
      container.save(container.content);
      return true;
    }
    const { data: row, error } = await client.from('noticas_shared_lists').select('revision,epoch,generation,ciphertext').eq('id', listId).maybeSingle();
    if (error || !row || !entry || row.epoch >= entry.epoch) return false;
    const oldKey = await listKey(categoryId, listId, row.epoch);
    const newKey = await listKey(categoryId, listId, entry.epoch);
    if (!oldKey || !newKey) return false;
    const { list, generation } = await decryptSharedList(oldKey.key, { listId, revision: row.revision, epoch: row.epoch, ciphertext: row.ciphertext });
    const revision = uid();
    const ciphertext = await encryptSharedList(newKey.key, { listId, revision, generation: generation + 1, epoch: entry.epoch }, list);
    await client.rpc('noticas_save_shared_list', {
      p_id: listId, p_expected_revision: row.revision, p_new_revision: revision, p_epoch: entry.epoch, p_ciphertext: ciphertext,
    });
    return true;
  }

  // Sends that save, at most once in a while for each list and epoch.
  /** @param {string} categoryId @param {string} listId */
  function saveAgain(categoryId, listId) {
    const name = `${listId}:${entries.get(categoryId)?.epoch}`;
    if (now() - (resaved.get(name) ?? -Infinity) < RETRY) return;
    resaved.set(name, now());
    void resave(categoryId, listId).then(sent => { if (!sent) resaved.delete(name); }, () => {});
  }

  /** @param {string} listId @param {number} epoch @param {string} text @returns {Promise<CryptoKey | null>} */
  async function imported(listId, epoch, text) {
    const name = `${listId}:${epoch}:${text}`;
    const known = listKeys.get(name);
    if (known !== undefined) return known;
    const key = await importListKey(text);
    if (key) texts.set(key, text);
    listKeys.set(name, key);
    return key;
  }

  /**
   * Keys are other people's input too: anyone in a category can save its content, and with it another key for a
   * list. So each device keeps the last key that opened each list, with the epoch and the revision it opened.
   *
   * `listKey` is the key for one of a category's lists at an epoch: the one this device kept when it has one for
   * that epoch, and otherwise the one the content gives. `otherKey` is the content's when the two differ, which the
   * list's container tries when the first doesn't open the list. `keyOpened` is told which key opened or saved it.
   * @param {CategoryEntry | undefined} entry
   * @param {string} listId
   */
  const contentEntry = (entry, listId) => entry?.content && [...entry.content.lists, ...entry.content.deleted].find(each => each.id === listId);
  /** @param {CategoryEntry | undefined} entry @param {string} listId @param {number} epoch */
  const contentKey = (entry, listId, epoch) => contentEntry(entry, listId)?.keys[epoch];
  /** @param {Record<string, string> | undefined} keys @param {number | undefined} fallback */
  const minKeyEpoch = (keys, fallback) => {
    const epochs = Object.keys(keys ?? {}).map(Number).filter(n => Number.isSafeInteger(n) && n >= 1);
    return epochs.length ? Math.min(...epochs) : (fallback || 1);
  };
  /** @param {string} categoryId @param {string} listId */
  const listFloor = (categoryId, listId) => {
    const entry = entries.get(categoryId);
    const each = contentEntry(entry, listId);
    return each ? minKeyEpoch(each.keys, entry?.epoch) : (entry?.epoch || 1);
  };

  /** @param {string} categoryId @param {string} listId @param {number} epoch @returns {Promise<OpenedKey | null>} */
  async function listKey(categoryId, listId, epoch) {
    const entry = entries.get(categoryId);
    await entry?.loaded;
    const floor = listFloor(categoryId, listId);
    if (epoch < floor) return null;
    const kept = entry?.kept.get(listId);
    if (entry && kept && kept.epoch < floor) {
      entry.kept.delete(listId);
      persist(categoryId);
    }
    const activeKept = entry?.kept.get(listId);
    const text = activeKept?.epoch === epoch ? activeKept.key : contentKey(entry, listId, epoch);
    const key = text && await imported(listId, epoch, text);
    return key ? { key, role: entry?.role === 'owner' ? 'owner' : 'editor' } : null;
  }

  /** @param {string} categoryId @param {string} listId @param {number} epoch @returns {Promise<OpenedKey | null>} */
  async function otherKey(categoryId, listId, epoch) {
    const entry = entries.get(categoryId);
    await entry?.loaded;
    if (epoch < listFloor(categoryId, listId)) return null;
    const kept = entry?.kept.get(listId);
    const text = contentKey(entry, listId, epoch);
    if (!text || kept?.epoch !== epoch || kept.key === text) return null;
    const key = await imported(listId, epoch, text);
    return key ? { key, role: entry?.role === 'owner' ? 'owner' : 'editor' } : null;
  }

  /** @param {string} categoryId @param {string} listId @param {number} epoch @param {CryptoKey} key @param {string} revision */
  function keyOpened(categoryId, listId, epoch, key, revision) {
    const entry = entries.get(categoryId);
    const text = texts.get(key);
    const kept = entry?.kept.get(listId);
    if (!entry || !text || (kept?.epoch === epoch && kept.key === text && kept.revision === revision)) return;
    entry.kept.set(listId, { epoch, key: text, revision });
    persist(categoryId);
  }

  // The content as its keys should stand, given the lists' rows and what this device kept: the key this device
  // opened a list with, as the list stands on the server now, is put back where the content gives another or none;
  // and a list saved under the category's current epoch keeps only that epoch's key, so nothing made with an
  // earlier key can be passed off as the list any more.
  /** @param {SharedCategoryContent} content @param {CategoryEntry} entry @returns {SharedCategoryContent} */
  function keysSettled(content, entry) {
    /** @param {SharedCategoryEntry} each @returns {SharedCategoryEntry} */
    const settle = each => {
      const row = entry.rows?.get(each.id);
      if (!row) return each;
      let keys = each.keys;
      const kept = entry.kept.get(each.id);
      const minEpoch = minKeyEpoch(each.keys, entry.epoch);
      if (kept && kept.epoch >= minEpoch && kept.epoch === row.epoch && kept.revision === row.revision && keys[kept.epoch] !== kept.key) {
        keys = { ...keys, [kept.epoch]: kept.key };
      }
      if (row.epoch === entry.epoch && keys[entry.epoch] && Object.keys(keys).some(epoch => Number(epoch) < entry.epoch)) {
        keys = Object.fromEntries(Object.entries(keys).filter(([epoch]) => Number(epoch) >= entry.epoch));
      }
      return keys === each.keys ? each : { ...each, keys };
    };
    const lists = content.lists.map(settle), deleted = content.deleted.map(settle);
    return lists.every((each, index) => each === content.lists[index]) && deleted.every((each, index) => each === content.deleted[index])
      ? content : { ...content, lists, deleted };
  }

  return {
    pinsOf, owned, keepMembers, ask, entryOf, persist, fetchRow, fetchRows, openGrant, refresh, commit,
    saveAgain, listKey, otherKey, listFloor, keyOpened, keysSettled,
  };
}
