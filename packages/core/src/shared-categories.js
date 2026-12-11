// The shared categories on an account's board, for createSharedLists (shared-lists.js).
//
// A shared category is a category of the workspace that carries `sharedCategoryId` and, under `sharedCategory`,
// what this account pinned for it: its owner, the owner's signing key and the epoch floor (model.js). Its lists
// are pointers like any shared list's, whose `shared.category` names the category, so the board fills them in
// and saves them the way it does every shared list. What the category adds is its content (shared-category.js):
// its name and icon, the order of its lists, every list's keys and the lists deleted in it, one encrypted row
// that everyone in the category reads and saves. The category's key comes in a grant signed by its owner, checked
// against the pinned owner as a list's grant is, and every list key comes from the content.
//
// This device keeps the workspace's category in step with the content: the lists the content holds and the
// server has a row for are on the board, in the content's order, under the content's name and icon. A change the
// person makes on the board goes the other way, into the content and the server, when the board is saved: a
// rename, a new order, a list added to the category or deleted from it. Those need a connection; without one the
// category shows the content as it was, and the person is told.
//
// Category content is saved straight to the server, never queued: a change that the server refuses or that can't
// be sent is undone on the board by the next look at the content.
import { isSharedCategory, isSharedList, uid } from './model.js';
import { mergeSharedCategory, newSharedCategory, readSharedCategory, SHARED_CATEGORY_LIMITS, stampSharedCategory } from './shared-category.js';
import { sharedListFits } from './shared-list.js';
import {
  decryptSharedCategory, decryptSharedList, encryptSharedCategory, encryptSharedList, exportListKey, importListKey, makeCategoryGrant,
  newListKey, openCategoryGrant,
} from './shared-list-crypto.js';
import { isAccountPublicKey } from './workspace-crypto.js';

const RECORD = 'category.';
const ASK_AGAIN = 60_000;
const RETRY = 30_000;
const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);
const inviteId = address => `invite:${address}`;
const isCategoryIcon = value => typeof value === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(value);
const MAX_CATEGORIES = 25;
const MAX_LISTS_PER_CATEGORY = 30;

/** The store's records of shared categories are named so; nothing else is. */
export const isCategoryRecord = id => typeof id === 'string' && id.startsWith(RECORD);

/**
 * The ID a list of the person's own gets when it comes into a shared category: the same on every try, so a device
 * that stops in the middle of adding it and tries again adds the same list, and different in every category.
 */
async function categoryListId(categoryId, listId) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`noticas.category-list.v1:${categoryId}:${listId}`)));
  digest[6] = (digest[6] & 0x0f) | 0x40;
  digest[8] = (digest[8] & 0x3f) | 0x80;
  const hex = [...digest.slice(0, 16)].map(byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * @param {{
 *   sync: any, client: any, owner: string, store: any, accountKeys: (context?: any) => Promise<any>, now: () => number,
 *   images: any, edit: (change: (workspace: any) => any) => boolean, tell: () => void, say: (message: any) => void,
 *   listEntry: (sharedId: string) => any, openList: (sharedId: string) => any, carry: (sharedId: string, started: any[], items: any[]) => void,
 *   contentOf: (list: any) => any, ownReminders: (tasks: any[]) => Record<string, any>, error: (code: string, cause?: any) => Error,
 *   rotates: boolean,
 * }} env
 */
export function createSharedCategories(env) {
  const { sync, client, owner, store, accountKeys, now, images, edit, tell, say } = env;
  /**
   * What this device knows of each shared category: the content and the row it came from, the category key of
   * that row's epoch, this account's role, the rows of its lists (`rows`), and its `status`.
   * @type {Map<string, any>}
   */
  const entries = new Map();
  /** List keys already imported, by `<list>:<epoch>`. */
  const listKeys = new Map();
  /** Categories being shared, taken back or deleted here, which the checks leave alone meanwhile. */
  const busy = new Set();
  /** Lists being added to a category, by the workspace list's ID. */
  const adding = new Map();
  /** When each list was last saved again under its category's newer epoch. */
  const resaved = new Map();
  let offersAsked = -Infinity;
  let offerRound = null;
  let stopped = false;

  const categoryOf = (workspace, categoryId) => workspace.categories.find(category => category.sharedCategoryId === categoryId) ?? null;
  const sharedCategories = workspace => workspace.categories.filter(isSharedCategory);
  const pinsOf = categoryId => categoryOf(sync.workspace, categoryId)?.sharedCategory ?? null;
  const changeCategory = (workspace, categoryId, change) => ({
    ...workspace, categories: workspace.categories.map(category => category.sharedCategoryId === categoryId ? change(category) : category),
  });
  const changePins = (workspace, categoryId, change) => changeCategory(workspace, categoryId, category => ({ ...category, sharedCategory: change(category.sharedCategory) }));
  const ask = async request => {
    let answer;
    try { answer = await request; } catch (error) { throw env.error('offline', error); }
    if (answer.error) throw env.error(codeOf(answer.error), answer.error);
    return answer.data;
  };
  const codeOf = error => ({
    NL002: 'full', NL003: 'invite-limit', NL004: 'joined-limit', NL006: 'category-limit', NL007: 'category-lists-full', NL008: 'deleted-full',
    23505: 'already', 42501: 'not-owner',
  })[error?.code] ?? (error?.code || error?.status ? 'failed' : 'offline');

  function entryOf(categoryId) {
    let entry = entries.get(categoryId);
    if (!entry) {
      entry = { content: null, revision: null, generation: 0, epoch: 0, key: null, role: null, rows: null, status: 'loading' };
      entries.set(categoryId, entry);
      // What this device read last time, so the category and its lists show without a connection.
      entry.loaded = store.get(RECORD + categoryId).then(stored => {
        const saved = stored?.record;
        if (!saved?.content || entry.content) return;
        entry.content = readSharedCategory(saved.content);
        entry.rows = new Map(Object.entries(saved.rows ?? {}));
        entry.role = saved.role ?? null;
        entry.status = 'stored';
        tell();
      }).catch(() => {});
    }
    return entry;
  }
  function persist(categoryId) {
    const entry = entries.get(categoryId);
    if (!entry?.content) return;
    void store.put(RECORD + categoryId, { content: entry.content, rows: Object.fromEntries(entry.rows ?? []), role: entry.role }).catch(() => {});
  }

  async function fetchRow(categoryId) {
    const { data, error } = await client.from('noticas_shared_categories')
      .select('id,owner_id,epoch,revision,generation,ciphertext,rotation_due').eq('id', categoryId).maybeSingle();
    if (error) throw error;
    return data;
  }
  async function fetchRows(categoryId) {
    const { data, error } = await client.from('noticas_shared_lists').select('id,epoch,deleted_at').eq('category_id', categoryId);
    if (error) throw error;
    return new Map((data ?? []).map(row => [row.id, { epoch: row.epoch, deleted_at: row.deleted_at ?? null }]));
  }

  // Opens this account's grant for the category's epoch with the pinned owner. Null when it holds none: it is no
  // longer in the category.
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
  async function refresh(categoryId, context, { show = true } = {}) {
    const entry = entryOf(categoryId);
    await entry.loaded;
    const row = await fetchRow(categoryId);
    if (!row) return false;
    const pin = pinsOf(categoryId);
    if (!pin) return true;
    if (row.owner_id !== pin.owner || row.epoch < pin.epoch) {
      entry.status = 'unavailable';
      tell();
      return true;
    }
    if (entry.epoch !== row.epoch || !entry.key) {
      const opened = await openGrant(categoryId, row.epoch, pin, context);
      if (!opened) return false;
      Object.assign(entry, { key: opened.key, role: opened.role, epoch: row.epoch });
      if (row.epoch > pin.epoch) edit(workspace => changePins(workspace, categoryId, pins => pins.epoch >= row.epoch ? pins : { ...pins, epoch: row.epoch }));
    }
    if (entry.revision !== row.revision) {
      const { content, generation } = await decryptSharedCategory(entry.key,
        { categoryId, revision: row.revision, epoch: row.epoch, ciphertext: row.ciphertext }, pin.epoch);
      Object.assign(entry, { content: readSharedCategory(content), revision: row.revision, generation });
    }
    entry.rows = await fetchRows(categoryId);
    entry.due = Boolean(row.rotation_due);
    entry.status = 'ready';
    persist(categoryId);
    if (show) reconcile(categoryId);
    return true;
  }

  /**
   * Changes a category's content on the server: `change` is given the content as it stands and returns the next,
   * or the same to change nothing. Tried again over someone else's save.
   */
  /** Commits under way, one after another for each category. */
  const committing = new Map();
  function commit(categoryId, change, context = { round: {} }) {
    const work = (committing.get(categoryId) ?? Promise.resolve()).catch(() => {}).then(() => commitNow(categoryId, change, context));
    committing.set(categoryId, work);
    void work.finally(() => { if (committing.get(categoryId) === work) committing.delete(categoryId); }).catch(() => {});
    return work;
  }
  async function commitNow(categoryId, change, context) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const entry = entryOf(categoryId);
      // Read without putting the board back to it: the change the person just made there is on its way.
      if (!await refresh(categoryId, context, { show: false })) throw env.error('closed');
      if (!entry.key || !entry.content) throw env.error('offline');
      const next = change(entry.content);
      if (!next || same(next, entry.content)) {
        reconcile(categoryId);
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
      reconcile(categoryId);
      return stamped;
    }
    throw env.error('failed');
  }

  // The workspace's category as the content has it: its name and icon, and a pointer for every list the content
  // holds whose row is on the server and not deleted, in the content's order. Lists of the person's own on their
  // way into the category stay after them.
  function reconcile(categoryId) {
    const entry = entries.get(categoryId);
    if (!entry?.content || !entry.rows) return;
    edit(workspace => {
      const category = categoryOf(workspace, categoryId);
      if (!category) return workspace;
      const pin = category.sharedCategory;
      const pointers = new Map(category.lists.filter(isSharedList).map(list => [list.sharedId, list]));
      const live = entry.content.lists.filter(each => entry.rows.get(each.id) && !entry.rows.get(each.id).deleted_at);
      const own = category.lists.filter(list => !isSharedList(list));
      const lists = [...live.map(each => pointers.get(each.id) ?? {
        id: uid(), name: env.listEntry(each.id)?.container.content?.name ?? 'List', tasks: [], sharedId: each.id,
        shared: { owner: pin.owner, signingKey: pin.signingKey, epoch: 1, category: categoryId },
      }), ...own].slice(0, MAX_LISTS_PER_CATEGORY);
      const name = entry.content.name.slice(0, 100);
      const icon = isCategoryIcon(entry.content.icon) ? entry.content.icon : undefined;
      const { icon: _, ...rest } = category;
      const next = { ...rest, name, ...(icon ? { icon } : {}), lists };
      return same(next, category) ? workspace : changeCategory(workspace, categoryId, () => next);
    });
  }

  // The category is gone for this account: deleted, or this account taken out of it. It leaves the board, and the
  // person is told why.
  async function lost(categoryId) {
    const category = categoryOf(sync.workspace, categoryId);
    if (!category || busy.has(categoryId)) return;
    const { data } = await client.from('noticas_category_notices').select('reason').eq('category_id', categoryId)
      .then(answer => answer, () => ({ data: null }));
    const reason = data?.[0]?.reason ?? (category.sharedCategory.owner === owner ? 'category_deleted' : 'removed');
    if (!edit(workspace => ({ ...workspace, categories: workspace.categories.filter(each => each.sharedCategoryId !== categoryId) }))) return;
    entries.delete(categoryId);
    void store.remove(RECORD + categoryId).catch(() => {});
    if (category.sharedCategory.owner !== owner) say({ kind: 'category-gone', categoryId, name: category.name, reason });
    if (data?.length) void client.rpc('noticas_clear_category_notice', { p_category_id: categoryId }).then(() => {}, () => {});
    tell();
  }

  // Everything this device does for a category after reading it: lists of the person's own waiting to come in,
  // lists still under an older key, and the owner's duties.
  function afterRefresh(categoryId) {
    const entry = entries.get(categoryId);
    const category = categoryOf(sync.workspace, categoryId);
    if (!entry || !category || busy.has(categoryId) || stopped) return;
    for (const list of category.lists) if (!isSharedList(list) && !adding.has(list.id)) void addList(categoryId, list.id).catch(() => {});
    for (const [listId, row] of entry.rows ?? []) {
      if (row.epoch >= entry.epoch || now() - (resaved.get(listId) ?? -Infinity) < RETRY) continue;
      resaved.set(listId, now());
      void resave(categoryId, listId).catch(() => {});
    }
    if (entry.role !== 'owner' || !env.rotates) return;
    // Someone went: the category is taken back when nobody else is left in it, and gets a new key otherwise.
    const due = entry.due && now() - (entry.rotated ?? -Infinity) > RETRY;
    if (!due && now() - (entry.asked ?? -Infinity) <= ASK_AGAIN) return;
    entry.asked = now();
    if (due) entry.rotated = now();
    void settle(categoryId).then(taken => { if (!taken && due) return rotate(categoryId); }).catch(() => {});
  }

  // A list still saved under an older epoch of its category is saved again under the current one, by whichever
  // device gets to it: a list on the board through its container, a deleted one straight to the server.
  async function resave(categoryId, listId) {
    const entry = entries.get(categoryId);
    const container = env.listEntry(listId)?.container;
    if (container && entry?.rows?.get(listId) && !entry.rows.get(listId).deleted_at) {
      await container.load();
      if (container.known && !container.unsent && container.content) container.save(container.content);
      return;
    }
    const { data: row, error } = await client.from('noticas_shared_lists').select('revision,epoch,generation,ciphertext').eq('id', listId).maybeSingle();
    if (error || !row || !entry || row.epoch >= entry.epoch) return;
    const oldKey = await listKey(categoryId, listId, row.epoch);
    const newKey = await listKey(categoryId, listId, entry.epoch);
    if (!oldKey || !newKey) return;
    const { list, generation } = await decryptSharedList(oldKey.key, { listId, revision: row.revision, epoch: row.epoch, ciphertext: row.ciphertext });
    const revision = uid();
    const ciphertext = await encryptSharedList(newKey.key, { listId, revision, generation: generation + 1, epoch: entry.epoch }, list);
    await client.rpc('noticas_save_shared_list', {
      p_id: listId, p_expected_revision: row.revision, p_new_revision: revision, p_epoch: entry.epoch, p_ciphertext: ciphertext,
    });
  }

  /** The key a category's content holds for one of its lists at an epoch, or null when it holds none. */
  async function listKey(categoryId, listId, epoch) {
    const entry = entries.get(categoryId);
    await entry?.loaded;
    const text = entry?.content && [...entry.content.lists, ...entry.content.deleted].find(each => each.id === listId)?.keys[epoch];
    if (!text) return null;
    const name = `${listId}:${epoch}:${text}`;
    if (!listKeys.has(name)) listKeys.set(name, await importListKey(text));
    const key = listKeys.get(name);
    return key ? { key, role: entry.role === 'owner' ? 'owner' : 'editor' } : null;
  }

  // ---- Checks, once a round, before the lists' ----

  async function check(context) {
    if (stopped) return;
    for (const category of sharedCategories(sync.workspace)) {
      const categoryId = category.sharedCategoryId;
      if (busy.has(categoryId)) continue;
      try {
        if (!await refresh(categoryId, context)) await lost(categoryId);
        else afterRefresh(categoryId);
      } catch (/** @type {any} */ error) {
        const entry = entries.get(categoryId);
        if (entry && (error?.code || error?.name === 'OperationError' || error?.message?.includes('issued'))) entry.status = 'unavailable';
      }
    }
    if (offerRound !== context?.round && now() - offersAsked > ASK_AGAIN) {
      offerRound = context?.round;
      offersAsked = now();
      void rebuild().catch(() => {});
    }
  }

  // A category this account is in that its workspace doesn't hold, after the person said yes before the owner's
  // device gave them the key, comes onto the board by itself.
  async function rebuild() {
    const { data, error } = await client.from('noticas_category_members').select('category_id,role,accepted_at').eq('user_id', owner);
    if (error) return;
    for (const row of data ?? []) {
      if (!row.accepted_at || row.role === 'owner' || busy.has(row.category_id) || categoryOf(sync.workspace, row.category_id)) continue;
      await putOnBoard(row.category_id).catch(() => {});
    }
  }

  // ---- Changes the person made on the board ----

  /**
   * What a board saved here changed in its shared categories, between the workspace before and after: a rename, a
   * new order of the lists, a list deleted. A list of the person's own put into one is added by the next look at
   * the category, or right away here. A category that went from the workspace is put back: it leaves through
   * Delete for me or Delete for everyone.
   */
  function saved(before, after) {
    let workspace = after;
    for (const was of sharedCategories(before)) {
      const categoryId = was.sharedCategoryId;
      const now_ = categoryOf(workspace, categoryId);
      if (!now_) {
        workspace = { ...workspace, categories: [...workspace.categories, was] };
        continue;
      }
      const entry = entries.get(categoryId);
      if (!entry?.content || busy.has(categoryId)) continue;
      const removed = was.lists.filter(list => isSharedList(list) && !now_.lists.some(each => each.sharedId === list.sharedId)).map(list => list.sharedId);
      const order = now_.lists.filter(isSharedList).map(list => list.sharedId);
      const renamed = now_.name !== was.name || (now_.icon ?? null) !== (was.icon ?? null);
      const reordered = !same(order, was.lists.filter(isSharedList).map(list => list.sharedId).filter(id => !removed.includes(id)));
      for (const sharedId of removed) void deleteList(categoryId, sharedId).catch(error => failed(categoryId, error));
      if (renamed || reordered) {
        // Only what this save changed: changes go one after another, so the later of two stands.
        void commit(categoryId, content => {
          const ids = new Set(order);
          const placed = order.map(id => content.lists.find(each => each.id === id)).filter(Boolean);
          const rest = content.lists.filter(each => !ids.has(each.id));
          return {
            ...content, ...(renamed ? { name: now_.name, icon: now_.icon ?? null } : {}), ...(reordered ? { lists: [...placed, ...rest] } : {}),
          };
        }).catch(error => failed(categoryId, error));
      }
      for (const list of now_.lists) if (!isSharedList(list) && !adding.has(list.id)) void addList(categoryId, list.id).catch(error => failed(categoryId, error));
    }
    return workspace;
  }

  function failed(categoryId, error) {
    const code = error?.code ?? 'failed';
    say({ kind: 'category-change-failed', categoryId, name: categoryOf(sync.workspace, categoryId)?.name ?? '', code });
    // What the server holds stands: the board is put back to it.
    void refresh(categoryId, { round: {} }).catch(() => {});
  }

  /**
   * Brings a list of the person's own that is in a shared category into it: its key goes into the category's
   * content first, then the list onto the server, its pictures into its folder, and only then does the person's
   * list become a pointer. Tried again from the start, the same list is added: its ID comes from the category's
   * and the list's.
   */
  function addList(categoryId, listId) {
    const running = adding.get(listId);
    if (running) return running;
    const work = (async () => {
      const find = () => categoryOf(sync.workspace, categoryId)?.lists.find(list => list.id === listId && !isSharedList(list)) ?? null;
      const list = find();
      if (!list) return null;
      const content = env.contentOf(list);
      if (!sharedListFits(content)) throw env.error('too-large');
      const sharedId = await categoryListId(categoryId, listId);
      const entry = entryOf(categoryId);
      // The key, written into the content before the list exists anywhere else.
      const known = entry.content && [...entry.content.lists, ...entry.content.deleted].some(each => each.id === sharedId);
      if (!known) {
        const fresh = await exportListKey((await newListKey()).key);
        await commit(categoryId, current => {
          if ([...current.lists, ...current.deleted].some(each => each.id === sharedId)) return current;
          if (current.lists.length >= SHARED_CATEGORY_LIMITS.lists) throw env.error('category-lists-full');
          return { ...current, lists: [...current.lists, { id: sharedId, at: now(), keys: { [entry.epoch]: fresh } }] };
        });
      } else if (!await refresh(categoryId, { round: {} })) throw env.error('closed');
      /** @type {any} */
      let seeded = null;
      if (!entry.rows?.has(sharedId)) {
        const key = await listKey(categoryId, sharedId, entry.epoch);
        if (!key) throw env.error('not-ready');
        const revision = uid();
        await ask(client.rpc('noticas_create_category_list', {
          p_category_id: categoryId, p_list_id: sharedId, p_revision: revision, p_epoch: entry.epoch,
          p_ciphertext: await encryptSharedList(key.key, { listId: sharedId, revision, generation: 1, epoch: entry.epoch }, content),
        }));
        seeded = { content, revision, generation: 1 };
        entry.rows?.set(sharedId, { epoch: entry.epoch, deleted_at: null });
      }
      if (images) await images.copy(list.tasks, sharedId);
      const current = find();
      if (!current) return sharedId;
      const pin = pinsOf(categoryId);
      const { tasks, ...rest } = current;
      const reminders = env.ownReminders(tasks);
      const pointer = {
        ...rest, tasks: [], sharedId, shared: { owner: pin.owner, signingKey: pin.signingKey, epoch: 1, category: categoryId },
        ...(Object.keys(reminders).length ? { reminders } : {}),
      };
      if (!edit(workspace => changeCategory(workspace, categoryId, category => ({
        ...category, lists: category.lists.map(each => each.id === listId && !isSharedList(each) ? pointer : each),
      })))) throw env.error('not-saved');
      const opened = env.openList(sharedId);
      if (seeded) opened.container.seed(seeded);
      // What changed in the list while it was being added goes into the shared list too.
      if (!same(tasks, list.tasks)) env.carry(sharedId, list.tasks, tasks);
      reconcile(categoryId);
      return sharedId;
    })().finally(() => { adding.delete(listId); tell(); });
    adding.set(listId, work);
    return work;
  }

  /** Deletes a list in a shared category for everyone in it. It stays among the category's deleted lists. */
  async function deleteList(categoryId, sharedId) {
    await ask(client.rpc('noticas_delete_category_list', { p_list_id: sharedId }));
    await commit(categoryId, content => {
      const found = content.lists.find(each => each.id === sharedId);
      if (!found) return content;
      return { ...content, lists: content.lists.filter(each => each.id !== sharedId), deleted: [{ ...found, at: now() }, ...content.deleted] };
    });
  }

  /**
   * Moves a list out of a shared category into a category of this person's own: a copy of it, with its pictures,
   * becomes their own list there, and it is deleted in the shared category, where the others find it among the
   * deleted lists. `categoryId` is the shared category's ID, `toCategoryId` the workspace ID of the destination, and
   * `index` where it goes there, at the end when left out.
   */
  async function moveOut(categoryId, sharedId, toCategoryId, index = undefined) {
    const category = categoryOf(sync.workspace, categoryId);
    const pointer = category?.lists.find(list => list.sharedId === sharedId);
    const destination = sync.workspace.categories.find(each => each.id === toCategoryId);
    if (!pointer || !destination) throw env.error('missing');
    if (destination.sharedCategoryId) throw env.error('missing');
    if (destination.lists.length >= MAX_LISTS_PER_CATEGORY) throw env.error('category-full');
    const container = env.listEntry(sharedId)?.container;
    await container?.load();
    const content = container?.content;
    if (!content) throw env.error('not-ready');
    if (images?.take) await images.take(content.tasks, sharedId);
    const tasks = content.tasks.map(({ at: _, ...item }) => pointer.reminders?.[item.id] && !item.done ? { ...item, reminder: pointer.reminders[item.id] } : item);
    const own = { id: pointer.id, name: content.name || pointer.name, ...(content.kind ? { kind: content.kind } : {}), ...(pointer.sortOrder ? { sortOrder: pointer.sortOrder } : {}), tasks };
    await deleteList(categoryId, sharedId);
    if (!edit(workspace => ({
      ...workspace,
      categories: workspace.categories.map(each => each.sharedCategoryId === categoryId ? { ...each, lists: each.lists.filter(list => list.sharedId !== sharedId) }
        : each.id === toCategoryId ? { ...each, lists: each.lists.toSpliced(index ?? each.lists.length, 0, own) } : each),
    }))) throw env.error('not-saved');
    tell();
    return own.id;
  }

  /** Restores a list deleted in a shared category, for everyone in it. */
  async function restoreList(categoryId, sharedId) {
    await ask(client.rpc('noticas_restore_category_list', { p_list_id: sharedId }));
    await commit(categoryId, content => {
      const found = content.deleted.find(each => each.id === sharedId);
      if (!found) return content;
      return { ...content, deleted: content.deleted.filter(each => each.id !== sharedId), lists: [...content.lists, { ...found, at: now() }] };
    });
  }

  /** The owner removes a deleted list for good, with its pictures. */
  async function purgeList(categoryId, sharedId) {
    for (let attempt = 0; ; attempt++) {
      if (images) await images.empty(sharedId);
      const { error } = await client.rpc('noticas_purge_category_list', { p_list_id: sharedId }).then(answer => answer, failure => ({ error: failure }));
      if (!error) break;
      if (error.code !== 'NS002' || attempt >= 2) throw env.error(codeOf(error), error);
    }
    await commit(categoryId, content => ({ ...content, deleted: content.deleted.filter(each => each.id !== sharedId) }));
  }

  /** The lists deleted in a shared category, newest first, each with its name as its own content says. */
  async function deletedLists(categoryId) {
    if (!await refresh(categoryId, { round: {} })) throw env.error('closed');
    const entry = entries.get(categoryId);
    const found = [];
    for (const each of entry?.content?.deleted ?? []) {
      const row = entry.rows?.get(each.id);
      if (!row?.deleted_at) continue;
      let name = 'List';
      try {
        const { data } = await client.from('noticas_shared_lists').select('revision,epoch,ciphertext').eq('id', each.id).maybeSingle();
        const key = data && await listKey(categoryId, each.id, data.epoch);
        if (key) name = (await decryptSharedList(key.key, { listId: each.id, revision: data.revision, epoch: data.epoch, ciphertext: data.ciphertext })).list?.name ?? name;
      } catch { /* Shown without its name. */ }
      found.push({ id: each.id, name: String(name).slice(0, 100), deleted: Date.parse(row.deleted_at) || each.at });
    }
    return found;
  }

  // ---- Sharing a category ----

  /**
   * Shares a category of the person's own: an empty shared category is made, the person invited first, and then
   * its lists are brought in one at a time. A category that holds a list shared on its own can't be shared.
   * @param {string} categoryId the workspace category's ID
   * @param {{ email: string } | undefined} invitee
   */
  async function share(categoryId, invitee) {
    const category = sync.workspace.categories.find(each => each.id === categoryId);
    if (!category) throw env.error('missing');
    if (isSharedCategory(category)) {
      if (invitee) await invite(category.sharedCategoryId, invitee.email);
      return category.sharedCategoryId;
    }
    if (category.lists.some(isSharedList) || category.lists.some(list => list.sharing)) throw env.error('has-shared');
    if (category.lists.some(list => !sharedListFits(env.contentOf(list)))) throw env.error('too-large');
    const sharedCategoryId = uid();
    busy.add(sharedCategoryId);
    try {
      let keys;
      try { keys = await accountKeys(); } catch (error) { throw env.error('offline', error); }
      const { key } = await newListKey();
      const grant = await makeCategoryGrant({
        categoryKey: key, categoryId: sharedCategoryId, epoch: 1, ownerId: owner, signingKey: keys.signingKey, recipientId: owner,
        recipientPublicKey: keys.publicKey, role: 'owner',
      });
      const content = newSharedCategory({ name: category.name, icon: category.icon ?? null }, now());
      const revision = uid();
      await ask(client.rpc('noticas_create_shared_category', {
        p_id: sharedCategoryId, p_revision: revision,
        p_ciphertext: await encryptSharedCategory(key, { categoryId: sharedCategoryId, revision, generation: 1, epoch: 1 }, content),
        p_wrapped_key: grant.wrappedKey, p_signature: grant.signature,
      }));
      const pin = { owner, signingKey: keys.signingPublicKey, epoch: 1, members: [] };
      if (!edit(workspace => ({
        ...workspace, categories: workspace.categories.map(each => each.id === categoryId ? { ...each, sharedCategoryId, sharedCategory: pin } : each),
      }))) {
        await client.rpc('noticas_delete_shared_category', { p_id: sharedCategoryId }).then(() => {}, () => {});
        throw env.error('not-saved');
      }
      const entry = entryOf(sharedCategoryId);
      Object.assign(entry, { content, revision, generation: 1, epoch: 1, key, role: 'owner', rows: new Map(), status: 'ready' });
      persist(sharedCategoryId);
    } finally {
      busy.delete(sharedCategoryId);
    }
    if (invitee) {
      try {
        await invite(sharedCategoryId, invitee.email);
      } catch (error) {
        // Nobody else is in it, so it isn't left shared with no one.
        await takeBack(sharedCategoryId).catch(() => {});
        throw error;
      }
    }
    for (const list of categoryOf(sync.workspace, sharedCategoryId)?.lists ?? []) {
      if (!isSharedList(list)) await addList(sharedCategoryId, list.id);
    }
    return sharedCategoryId;
  }

  const owned = categoryId => {
    const pin = pinsOf(categoryId);
    if (!pin || pin.owner !== owner) throw env.error('not-owner');
    return pin;
  };
  const keepMembers = (categoryId, change) => edit(workspace => changePins(workspace, categoryId, ({ members = [], ...pins }) => ({ ...pins, members: change(members) })));

  /**
   * Invites someone to a shared category this account owns. Says 'pending' for an address that has no account
   * yet: the grant is made once someone signs up with it and says yes.
   * @returns {Promise<'pending' | 'already' | undefined>}
   */
  async function invite(categoryId, email) {
    const pin = owned(categoryId);
    const address = String(email).trim().toLowerCase();
    const record = pin.members ?? [];
    let found;
    try {
      [found] = await ask(client.rpc('noticas_invite_to_category', { p_category_id: categoryId, p_email: address })) ?? [];
    } catch (error) {
      if (/** @type {any} */ (error).code === 'already' && record.some(member => member.email === address)) return 'already';
      throw error;
    }
    const waited = record.some(each => each.pending && each.email === address);
    const cancel = () => waited ? Promise.resolve()
      : client.rpc('noticas_cancel_category_invite', { p_category_id: categoryId, p_email: address }).then(() => {}, () => {});
    if (!found?.user_id || !isAccountPublicKey(found.public_key)) {
      if (record.some(member => member.email === address)) return 'pending';
      if (!keepMembers(categoryId, members => [...members.filter(each => each.email !== address), { id: inviteId(address), email: address, pending: now() }])) {
        await cancel();
        throw env.error('not-saved');
      }
      return 'pending';
    }
    const known = record.find(member => !member.pending && (member.id === found.user_id || member.email === address));
    if (known && known.publicKey !== found.public_key) {
      await cancel();
      throw env.error('key-changed');
    }
    const member = { id: found.user_id, email: address, publicKey: found.public_key };
    let grant, entry;
    try {
      if (!await refresh(categoryId, { round: {} })) throw env.error('closed');
      entry = entries.get(categoryId);
      const keys = await accountKeys();
      grant = await makeCategoryGrant({
        categoryKey: entry.key, categoryId, epoch: entry.epoch, ownerId: owner, signingKey: keys.signingKey, recipientId: member.id,
        recipientPublicKey: member.publicKey, role: 'editor',
      });
    } catch (error) {
      await cancel();
      throw error;
    }
    const previous = record.find(each => each.id === member.id || each.email === address);
    if (!keepMembers(categoryId, members => [...members.filter(each => each.id !== member.id && each.email !== address), member])) {
      await cancel();
      throw env.error('not-saved');
    }
    edit(workspace => changePins(workspace, categoryId, pins => pins.joined ? pins : { ...pins, joined: true }));
    try {
      await ask(client.rpc('noticas_add_category_member', {
        p_category_id: categoryId, p_user_id: member.id, p_epoch: entry.epoch, p_wrapped_key: grant.wrappedKey, p_signature: grant.signature,
      }));
    } catch (error) {
      keepMembers(categoryId, members => [...members.filter(each => each.id !== member.id), ...(previous ? [previous] : [])]);
      await cancel();
      throw error;
    }
    return undefined;
  }

  // The owner's device carries on with invites that wait for an account, drops from its record the people who
  // left, and takes the category back once nobody else is in it.
  async function settle(categoryId) {
    const pin = pinsOf(categoryId);
    if (!pin || pin.owner !== owner) return false;
    const [rows, invites] = await Promise.all([
      ask(client.from('noticas_category_members').select('user_id,accepted_at').eq('category_id', categoryId)),
      ask(client.from('noticas_category_invites').select('email,accepted_by,expires_at').eq('category_id', categoryId)),
    ]);
    const open = new Set((invites ?? []).filter(row => Date.parse(row.expires_at) > now() || row.expires_at > now()).map(row => row.email));
    const onServer = new Set((rows ?? []).map(row => row.user_id));
    const record = pin.members ?? [];
    const stays = record.filter(member => member.pending ? open.has(member.email) : onServer.has(member.id));
    if (stays.length !== record.length) keepMembers(categoryId, () => stays);
    for (const member of stays.filter(each => each.pending)) {
      try { await invite(categoryId, member.email); } catch { /* Asked again later. */ }
    }
    const others = (rows ?? []).filter(row => row.user_id !== owner).length + open.size;
    if (pin.joined && !others && !stays.length) {
      await takeBack(categoryId);
      return true;
    }
    return false;
  }

  /** The people in a shared category, for anyone in it: the owner sees everyone it was shared with. */
  async function people(categoryId) {
    const pin = pinsOf(categoryId);
    if (!pin) throw env.error('missing');
    const named = new Map((await ask(client.rpc('noticas_category_names', { p_category_id: categoryId })) ?? []).map(row => [row.user_id, row.name]));
    if (pin.owner !== owner) {
      const email = await ask(client.rpc('noticas_category_owner_email', { p_category_id: categoryId })).catch(() => null);
      return [{ id: pin.owner, email: email ?? '', state: 'owner', ...(named.get(pin.owner) ? { name: named.get(pin.owner) } : {}) }];
    }
    /** @type {any[] | null} */
    let rows = null;
    try { rows = await ask(client.from('noticas_category_members').select('user_id,accepted_at').eq('category_id', categoryId)); } catch { /* Shown without it. */ }
    return (pin.members ?? []).map(({ id, email, pending }) => {
      const row = rows?.find(each => each.user_id === id);
      const state = pending ? 'pending' : !rows ? 'unknown' : !row ? 'missing' : row.accepted_at ? 'accepted' : 'invited';
      return { id, email, role: 'editor', state, ...(named.get(id) ? { name: named.get(id) } : {}) };
    });
  }

  /** Takes someone out of a shared category: an invite is cancelled, and anyone given the key is removed with a change of key. */
  async function remove(categoryId, memberId) {
    const pin = owned(categoryId);
    const member = (pin.members ?? []).find(each => each.id === memberId);
    if (!member) return;
    if (member.pending) {
      await ask(client.rpc('noticas_cancel_category_invite', { p_category_id: categoryId, p_email: member.email }));
      keepMembers(categoryId, members => members.filter(each => each.id !== memberId));
      return;
    }
    await rotate(categoryId, [memberId]);
  }

  /**
   * Changes a category's key: the next epoch, a new key for every list in it, and a new grant for everyone who
   * stays. `removed` are taken out. The lists are saved again under the new key afterwards.
   */
  async function rotate(categoryId, removed = []) {
    owned(categoryId);
    for (let attempt = 0; attempt < 3; attempt++) {
      if (!await refresh(categoryId, { round: {} })) throw env.error('closed');
      const entry = entries.get(categoryId);
      const row = await fetchRow(categoryId);
      if (!row || !entry.content) throw env.error('closed');
      const keys = await accountKeys();
      const epoch = row.epoch + 1;
      const { key } = await newListKey(epoch);
      const rows = await ask(client.from('noticas_category_members').select('user_id').eq('category_id', categoryId)) ?? [];
      const record = pinsOf(categoryId)?.members ?? [];
      const people = await ask(client.rpc('noticas_category_people_keys', { p_category_id: categoryId })).catch(() => []) ?? [];
      const grants = [];
      for (const { user_id: id } of rows) {
        if (removed.includes(id)) continue;
        const publicKey = id === owner ? keys.publicKey : record.find(each => each.id === id)?.publicKey ?? people.find(each => each.user_id === id)?.public_key;
        if (!isAccountPublicKey(publicKey)) { removed = [...removed, id]; continue; }
        const role = id === owner ? 'owner' : 'editor';
        const made = await makeCategoryGrant({
          categoryKey: key, categoryId, epoch, ownerId: owner, signingKey: keys.signingKey, recipientId: id, recipientPublicKey: publicKey, role,
        });
        grants.push({ user_id: id, role, wrapped_key: made.wrappedKey, signature: made.signature });
      }
      // Every list gets a new key for the new epoch, and keeps the key of the epoch it is saved under until it is
      // saved again under the new one.
      const rekey = async each => {
        const rowEpoch = entry.rows?.get(each.id)?.epoch;
        const fresh = await exportListKey((await newListKey(epoch)).key);
        return { ...each, keys: { [epoch]: fresh, ...(rowEpoch && each.keys[rowEpoch] ? { [rowEpoch]: each.keys[rowEpoch] } : {}) } };
      };
      const content = { ...entry.content, lists: await Promise.all(entry.content.lists.map(rekey)), deleted: await Promise.all(entry.content.deleted.map(rekey)) };
      const revision = uid();
      const generation = row.generation + 1;
      const ciphertext = await encryptSharedCategory(key, { categoryId, revision, generation, epoch }, content);
      let data;
      try {
        data = await ask(client.rpc('noticas_rotate_category_key', {
          p_id: categoryId, p_expected_revision: row.revision, p_new_revision: revision, p_new_epoch: epoch, p_ciphertext: ciphertext,
          p_grants: grants, p_removed: removed,
        }));
      } catch (error) {
        if (/** @type {any} */ (error).cause?.code === 'NS001') continue;
        throw error;
      }
      if (Array.isArray(data) ? data.length : data) continue;
      Object.assign(entry, { content, revision, generation, epoch, key, role: 'owner', due: false });
      edit(workspace => changePins(workspace, categoryId, ({ members = [], ...pins }) => ({
        ...pins, epoch: Math.max(pins.epoch, epoch), members: members.filter(member => !removed.includes(member.id)),
      })));
      persist(categoryId);
      for (const listId of entry.rows?.keys() ?? []) {
        resaved.set(listId, now());
        void resave(categoryId, listId).catch(() => {});
      }
      tell();
      return;
    }
    throw env.error('failed');
  }

  // ---- Invites to this account ----

  /**
   * The categories this account is invited to: each with who invited them and, once they hold its key, its name.
   * `waiting` says the person said yes and waits for the owner's device to give them the key.
   */
  async function offers() {
    const [grants, invites] = await Promise.all([
      ask(client.from('noticas_category_members').select('category_id,role,accepted_at,expires_at').eq('user_id', owner)),
      ask(client.from('noticas_category_invites').select('category_id,invited_by,accepted_by,expires_at')),
    ]);
    const found = [];
    for (const row of grants ?? []) {
      if (row.accepted_at || row.role === 'owner' || categoryOf(sync.workspace, row.category_id)) continue;
      const from = await ask(client.rpc('noticas_category_owner_email', { p_category_id: row.category_id })).catch(() => null);
      found.push({ categoryId: row.category_id, from: from ?? '', granted: true });
    }
    for (const row of invites ?? []) {
      if (row.invited_by === owner || categoryOf(sync.workspace, row.category_id) || found.some(each => each.categoryId === row.category_id)) continue;
      const from = await ask(client.rpc('noticas_category_invite_sender', { p_category_id: row.category_id })).catch(() => null);
      found.push({ categoryId: row.category_id, from: from ?? '', granted: false, waiting: row.accepted_by === owner });
    }
    return found;
  }

  /** Says yes to an invite to a category. Resolves 'added' once it is on the board, and 'waiting' until the owner's device gives the key. */
  async function accept(offer) {
    await ask(client.rpc('noticas_respond_to_category_invite', { p_category_id: offer.categoryId, p_accept: true }));
    const { data } = await client.from('noticas_category_members').select('category_id').eq('category_id', offer.categoryId).eq('user_id', owner).maybeSingle()
      .then(answer => answer, () => ({ data: null }));
    if (!data) return 'waiting';
    await putOnBoard(offer.categoryId);
    return 'added';
  }

  async function decline(offer) {
    await ask(client.rpc('noticas_respond_to_category_invite', { p_category_id: offer.categoryId, p_accept: false }));
  }

  // Puts a category this account holds a grant for on its board: its owner and signing key are pinned now, and
  // every later grant is checked against them.
  async function putOnBoard(categoryId) {
    if (categoryOf(sync.workspace, categoryId) || busy.has(categoryId)) return;
    if (sync.workspace.categories.length >= MAX_CATEGORIES) throw env.error('no-room');
    busy.add(categoryId);
    try {
      const row = await fetchRow(categoryId);
      if (!row) throw env.error('closed');
      const signingKey = await ask(client.rpc('noticas_category_owner_signing_key', { p_category_id: categoryId }));
      if (typeof signingKey !== 'string') throw env.error('closed');
      const pin = { owner: row.owner_id, signingKey, epoch: 1 };
      const opened = await openGrant(categoryId, row.epoch, pin, { round: {} });
      if (!opened) throw env.error('closed');
      const { content, generation } = await decryptSharedCategory(opened.key, { categoryId, revision: row.revision, epoch: row.epoch, ciphertext: row.ciphertext });
      const read = readSharedCategory(content);
      const entry = entryOf(categoryId);
      Object.assign(entry, { content: read, revision: row.revision, generation, epoch: row.epoch, key: opened.key, role: opened.role, rows: await fetchRows(categoryId), status: 'ready' });
      const icon = isCategoryIcon(read.icon) ? read.icon : undefined;
      if (!edit(workspace => categoryOf(workspace, categoryId) ? workspace : {
        ...workspace,
        categories: [...workspace.categories, { id: uid(), name: read.name.slice(0, 100), ...(icon ? { icon } : {}), lists: [], sharedCategoryId: categoryId, sharedCategory: { ...pin, epoch: row.epoch } }],
      })) throw env.error('not-saved');
      persist(categoryId);
    } finally {
      busy.delete(categoryId);
    }
    reconcile(categoryId);
    say({ kind: 'category-added', categoryId, name: categoryOf(sync.workspace, categoryId)?.name ?? '' });
  }

  // ---- Leaving and deleting ----

  /** Delete for me: takes this account out of a category shared with it. */
  async function leave(categoryId) {
    const pin = pinsOf(categoryId);
    if (!pin) return;
    if (pin.owner === owner) throw env.error('not-owner');
    busy.add(categoryId);
    try {
      await ask(client.rpc('noticas_leave_category', { p_category_id: categoryId }));
      edit(workspace => ({ ...workspace, categories: workspace.categories.filter(each => each.sharedCategoryId !== categoryId) }));
      entries.delete(categoryId);
      void store.remove(RECORD + categoryId).catch(() => {});
    } finally {
      busy.delete(categoryId);
      tell();
    }
  }

  // The owner's category made the person's own again: each list on the board becomes a list of theirs with what
  // it holds and their reminders, its pictures copied into their folder, and the shared category is deleted with
  // every list in it. Returns the workspace category's ID. `all` waits until every picture fits.
  async function makeOwn(categoryId, { all = false } = {}) {
    owned(categoryId);
    busy.add(categoryId);
    try {
      const rows = await fetchRows(categoryId).catch(() => entries.get(categoryId)?.rows ?? new Map());
      const category = categoryOf(sync.workspace, categoryId);
      if (!category) throw env.error('missing');
      const lists = [];
      for (const list of category.lists) {
        if (!isSharedList(list)) { lists.push(list); continue; }
        const container = env.listEntry(list.sharedId)?.container;
        await container?.load();
        const content = container?.content;
        if (!content) throw env.error('not-ready');
        if (images?.take) await images.take(content.tasks, list.sharedId, { all });
        const tasks = content.tasks.map(({ at: _, ...item }) => list.reminders?.[item.id] && !item.done ? { ...item, reminder: list.reminders[item.id] } : item);
        lists.push({ id: list.id, name: content.name || list.name, ...(content.kind ? { kind: content.kind } : {}), ...(list.sortOrder ? { sortOrder: list.sortOrder } : {}), tasks });
      }
      for (const sharedId of rows.keys()) if (images) await images.empty(sharedId);
      for (let attempt = 0; ; attempt++) {
        const { error } = await client.rpc('noticas_delete_shared_category', { p_id: categoryId }).then(answer => answer, failure => ({ error: failure }));
        if (!error) break;
        if (error.code !== 'NS002' || attempt >= 2) throw env.error(codeOf(error), error);
        for (const sharedId of rows.keys()) if (images) await images.empty(sharedId);
      }
      const { sharedCategoryId: _, sharedCategory: __, ...rest } = category;
      if (!edit(workspace => changeCategory(workspace, categoryId, () => ({ ...rest, lists })))) throw env.error('not-saved');
      entries.delete(categoryId);
      void store.remove(RECORD + categoryId).catch(() => {});
      return category.id;
    } finally {
      busy.delete(categoryId);
      tell();
    }
  }

  /** Delete for everyone: the owner's category leaves everyone, and comes back to the owner as their own. */
  const deleteForEveryone = categoryId => makeOwn(categoryId);
  /** The owner takes the category back once nobody else is in it. */
  async function takeBack(categoryId) {
    const name = categoryOf(sync.workspace, categoryId)?.name ?? '';
    const id = await makeOwn(categoryId, { all: true });
    say({ kind: 'category-taken-back', categoryId, name });
    return id;
  }

  return {
    container: { id: 'shared-categories', check, stop() { stopped = true; } },
    check, saved, share, invite, people, remove, rotate, offers, accept, decline, leave, deleteForEveryone, takeBack,
    addList, moveOut, restoreList, purgeList, deletedLists, refresh,
    /** The list key of a list in a shared category, for its container. */
    listKey,
    /** The category's epoch now, which a list in it is saved under. */
    epoch: categoryId => entries.get(categoryId)?.epoch || null,
    /** This account's role in a shared category, once its grant has been read. */
    role: categoryId => entries.get(categoryId)?.role ?? (pinsOf(categoryId)?.owner === owner ? 'owner' : null),
    /** Whether the category can be shown: 'ready', 'stored', 'loading' or 'unavailable'. */
    status: categoryId => entries.get(categoryId)?.status ?? 'loading',
    merge: mergeSharedCategory,
    stop() { stopped = true; },
  };
}
