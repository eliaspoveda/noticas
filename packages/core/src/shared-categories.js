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
import { CATEGORY_NAME_LIMIT, fitWorkspaceLimits, isSharedCategory, isSharedList, OPEN_ITEM_LIMIT, stampVersion, uid, validateState, workspaceFill } from './model.js';
import { newSharedCategory, readSharedCategory, SHARED_CATEGORY_LIMITS, stampSharedCategory } from './shared-category.js';
import { readSharedList, sharedListFits } from './shared-list.js';
import {
  decryptSharedCategory, decryptSharedList, encryptSharedCategory, encryptSharedList, exportListKey, importListKey, makeCategoryGrant,
  newListKey, openCategoryGrant, verifyCategoryGrant,
} from './shared-list-crypto.js';
import { MAX_WORKSPACE_BYTES } from './workspace-backup.js';
import { isAccountPublicKey } from './workspace-crypto.js';

const RECORD = 'category.';
const ASK_AGAIN = 60_000;
const RETRY = 30_000;
// How often the owner's record of a category is checked against the grants it signed.
const RECORD_AGAIN = 5 * 60_000;
// How long a note that a category is being shared stands before a device that is not doing it takes it for left.
const ABANDONED = 5 * 60_000;
// How long a device watches a list without its entry, or an entry without its list, before it tidies it away.
const STRAY_AFTER = 5 * 60_000;
// How long a new list may wait for its name before it goes into its shared category without one.
const NAMING = 5 * 60_000;
const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);
const inviteId = address => `invite:${address}`;
const isCategoryIcon = value => typeof value === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(value);
const MAX_CATEGORIES = 25;
const MAX_LISTS_PER_CATEGORY = 30;

/** The store's records of shared categories are named so; nothing else is. */
export const isCategoryRecord = id => typeof id === 'string' && id.startsWith(RECORD);

// A category of the person's own that was a shared category carries a note, `sharing: { id, hold: true, at }`, until
// that shared category has been deleted on the server: the workspace takes the category and its lists first, so a
// device that stops in between loses nothing, and any of the owner's devices finishes the delete. The note is on
// the category where it stands, on the board or in Recently deleted.
const noteOf = category => category?.sharing?.hold && !isSharedCategory(category) && typeof category.sharing.id === 'string' ? category.sharing : null;
// A category that is being shared carries a note as well, without `hold`: `sharing: { id, at, invite?, taken? }`,
// written before the shared category `id` is made on the server. `invite` is the address it is shared for, and
// `taken` says the server has taken that invite, after which the lists are brought in and, last, the person's
// grant is stored. A device that stops before `taken` leaves a share to undo, and one that stops after it a share
// to finish, which any of the owner's devices does.
const beingShared = category => category?.sharing && !category.sharing.hold && typeof category.sharing.id === 'string' ? category.sharing : null;
/** The shared categories a workspace notes as still to be deleted on the server, by their ID. */
export function unsharingIn(workspace) {
  const noted = new Map();
  for (const category of workspace.categories) if (noteOf(category)) noted.set(category.sharing.id, category.sharing);
  for (const entry of workspace.trash ?? []) if (entry.kind === 'category' && noteOf(entry.entity)) noted.set(entry.entity.sharing.id, entry.entity.sharing);
  return noted;
}
// A category without the note that its shared category is still to be deleted.
const withoutCategoryNote = category => noteOf(category) ? (({ sharing: _, ...rest }) => rest)(category) : category;
// A workspace that no longer notes that the shared category `categoryId` is still to be deleted.
function withoutUnsharing(workspace, categoryId) {
  if (!unsharingIn(workspace).has(categoryId)) return workspace;
  const plain = category => noteOf(category)?.id === categoryId ? withoutCategoryNote(category) : category;
  return {
    ...workspace, categories: workspace.categories.map(plain),
    trash: workspace.trash.map(entry => entry.kind === 'category' ? { ...entry, entity: plain(entry.entity) } : entry),
  };
}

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

// A workspace in which lists of the person's own that their shared category has no room for are out of it: each
// in the first category of their own with room, or else in Recently deleted, deleted at `at`. `to` says where each
// went, by the list's ID: the category's name, or null for Recently deleted.
function setAsideIn(workspace, categoryId, lists, at) {
  const shared = () => workspace.categories.find(category => category.sharedCategoryId === categoryId);
  const to = new Map();
  workspace = { ...workspace, categories: workspace.categories.map(category => category !== shared() ? category : { ...category, lists: category.lists.filter(list => !lists.includes(list)) }) };
  for (const list of lists) {
    const home = workspace.categories.find(each => !isSharedCategory(each) && each.lists.length < MAX_LISTS_PER_CATEGORY);
    to.set(list.id, home?.name ?? null);
    if (home) workspace = { ...workspace, categories: workspace.categories.map(each => each === home ? { ...each, lists: [...each.lists, list] } : each) };
    else workspace = { ...workspace, trash: [...workspace.trash, { kind: 'list', entity: list, index: shared().lists.length, categoryId: shared().id, deleted: at }] };
  }
  return { workspace, to };
}

/**
 * A category accepted on two devices of one account at once is in the workspace twice once their workspaces meet,
 * each device having made a pointer of its own. The first stays. It takes the lists of the person's own that the
 * other was given, which come into the category from there, and what was deleted from the other is restored into
 * it. Returns the same workspace when no shared category is in it twice.
 */
export function sharedCategoriesOnce(workspace, at = Date.now()) {
  const held = workspace.categories.filter(isSharedCategory);
  const first = new Map();
  for (const category of held) if (!first.has(category.sharedCategoryId)) first.set(category.sharedCategoryId, category);
  const again = held.filter(category => first.get(category.sharedCategoryId) !== category);
  if (!again.length) return workspace;
  const kept = id => first.get(again.find(category => category.id === id)?.sharedCategoryId)?.id ?? id;
  let next = {
    ...workspace,
    categories: workspace.categories.filter(category => !again.includes(category)).map(category => first.get(category.sharedCategoryId) !== category ? category : {
      ...category,
      lists: [...category.lists, ...again.filter(each => each.sharedCategoryId === category.sharedCategoryId).flatMap(each => each.lists.filter(list => !isSharedList(list)))],
    }),
    trash: workspace.trash.map(entry => entry.categoryId && kept(entry.categoryId) !== entry.categoryId ? { ...entry, categoryId: kept(entry.categoryId) } : entry),
    ...(workspace.selectedId && kept(workspace.selectedId) !== workspace.selectedId ? { selectedId: kept(workspace.selectedId) } : {}),
  };
  // A category holds thirty lists: what the two held together beyond that is set aside, as any list is that finds
  // its category full.
  for (const category of next.categories.filter(isSharedCategory)) {
    if (category.lists.length > MAX_LISTS_PER_CATEGORY) {
      next = setAsideIn(next, category.sharedCategoryId, category.lists.filter(list => !isSharedList(list)).slice(MAX_LISTS_PER_CATEGORY - category.lists.length), at).workspace;
    }
  }
  return next;
}

/**
 * @param {{
 *   sync: any, client: any, owner: string, store: any, accountKeys: (context?: any) => Promise<any>, now: () => number, online?: () => boolean, leaves?: boolean,
 *   images: any, edit: (change: (workspace: any) => any) => boolean, tell: () => void, say: (message: any) => void,
 *   listEntry: (sharedId: string) => any, openList: (sharedId: string, categoryId?: string | null) => any, carry: (sharedId: string, started: any[], items: any[]) => void,
 *   contentOf: (list: any) => any, ownReminders: (tasks: any[]) => Record<string, any>, error: (code: string, cause?: any) => Error,
 *   rotates: boolean, finishes: boolean, listOfOwn: (workspace: any, pointer: any, content: any) => { list: any, renamed: boolean },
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
  /**
   * New lists that are still being named, by when each began. On a board a list is made at once and named in
   * place, and until then it stays the person's own: the others never see it without its name, and one left
   * without a name is discarded as in any category, where otherwise it would be deleted for everyone and wait in
   * the category's Recently deleted lists. A hold that is never let go ends by itself.
   */
  const naming = new Map();
  const beingNamed = listId => naming.has(listId) && now() - naming.get(listId) < NAMING;
  /** The ID each list of the person's own that is coming into a category has there, by `<category>:<workspace list>`. */
  const arriving = new Map();
  /** When each list was last saved again under its category's newer epoch, by `<list>:<epoch>`. */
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
      entry = { content: null, revision: null, generation: 0, epoch: 0, key: null, role: null, rows: null, status: 'loading', kept: new Map(), stamp: null };
      entries.set(categoryId, entry);
      // What this device read last time, so the category and its lists show without a connection, and the key
      // that last opened each of its lists.
      entry.loaded = store.get(RECORD + categoryId).then(stored => {
        const saved = stored?.record;
        entry.stamp = stored?.stamp ?? null;
        for (const [listId, kept] of Object.entries(saved?.kept ?? {})) if (!entry.kept.has(listId)) entry.kept.set(listId, kept);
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
  // Stores what this device holds of a category. A record is written against the stamp it was read with: when
  // another tab wrote it since, the keys that tab kept are taken in and the record goes over its.
  function persist(categoryId) {
    const entry = entries.get(categoryId);
    if (!entry?.content) return;
    const record = () => {
      const held = new Set([...entry.content.lists, ...entry.content.deleted].map(each => each.id));
      return {
        content: entry.content, rows: Object.fromEntries(entry.rows ?? []), role: entry.role,
        kept: Object.fromEntries([...entry.kept].filter(([listId]) => held.has(listId))),
      };
    };
    entry.storing = (entry.storing ?? entry.loaded ?? Promise.resolve()).then(async () => {
      if (entries.get(categoryId) !== entry) return;
      let stamp = await store.put(RECORD + categoryId, record(), entry.stamp ?? null);
      if (stamp === false) {
        const stored = await store.get(RECORD + categoryId);
        for (const [listId, kept] of Object.entries(stored?.record?.kept ?? {})) if (!entry.kept.has(listId)) entry.kept.set(listId, kept);
        stamp = await store.put(RECORD + categoryId, record(), stored?.stamp ?? null);
      }
      if (stamp) entry.stamp = stamp;
    }).catch(() => {});
  }

  async function fetchRow(categoryId) {
    const { data, error } = await client.from('noticas_shared_categories')
      .select('id,owner_id,epoch,revision,generation,ciphertext,rotation_due').eq('id', categoryId).maybeSingle();
    if (error) throw error;
    return data;
  }
  async function fetchRows(categoryId) {
    const { data, error } = await client.from('noticas_shared_lists').select('id,epoch,revision,deleted_at').eq('category_id', categoryId);
    if (error) throw error;
    return new Map((data ?? []).map(row => [row.id, { epoch: row.epoch, revision: row.revision, deleted_at: row.deleted_at ?? null }]));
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
  // way into the category stay after them, each standing for its own copy there until it becomes the pointer. A
  // category holds thirty lists: one of the person's own that it has no room for is moved aside, never dropped.
  function reconcile(categoryId) {
    const entry = entries.get(categoryId);
    if (!entry?.content || !entry.rows) return;
    let aside = [];
    const saved = edit(workspace => {
      aside = [];
      const category = categoryOf(workspace, categoryId);
      if (!category) return workspace;
      const pin = category.sharedCategory;
      const pointers = new Map(category.lists.filter(isSharedList).map(list => [list.sharedId, list]));
      const own = category.lists.filter(list => !isSharedList(list));
      const coming = new Set(own.map(list => arriving.get(`${categoryId}:${list.id}`)).filter(Boolean));
      const live = entry.content.lists.filter(each => entry.rows.get(each.id) && !entry.rows.get(each.id).deleted_at && (pointers.has(each.id) || !coming.has(each.id)));
      const room = Math.max(0, MAX_LISTS_PER_CATEGORY - live.length);
      aside = own.slice(room);
      const lists = [...live.map(each => {
        const loaded = env.listEntry(each.id)?.container.content;
        return pointers.get(each.id) ?? {
          id: uid(), name: loaded?.name ?? 'List', ...(loaded?.kind ? { kind: loaded.kind } : {}), tasks: [], sharedId: each.id,
          shared: { owner: pin.owner, signingKey: pin.signingKey, epoch: 1, category: categoryId },
        };
      }), ...own.slice(0, room)];
      const name = entry.content.name.slice(0, 100);
      const icon = isCategoryIcon(entry.content.icon) ? entry.content.icon : undefined;
      const { icon: _, ...rest } = category;
      const next = { ...rest, name, ...(icon ? { icon } : {}), lists };
      const changed = same(next, category) ? workspace : changeCategory(workspace, categoryId, () => next);
      return aside.length ? setAside(changed, categoryId, aside).workspace : changed;
    });
    if (saved && aside.length) toldAside(categoryId, aside);
  }

  const setAside = (workspace, categoryId, lists) => setAsideIn(workspace, categoryId, lists, now());
  function toldAside(categoryId, lists) {
    const category = categoryOf(sync.workspace, categoryId);
    for (const list of lists) {
      const home = sync.workspace.categories.find(each => each.lists.some(peer => peer.id === list.id));
      say({ kind: 'category-list-aside', categoryId, name: category?.name ?? '', list: list.name, to: home?.name ?? null });
    }
    tell();
  }

  // The category is gone for this account: deleted, or this account taken out of it. It leaves the board, and the
  // person is told why.
  // The workspace without a shared category. When that category was the open one, the one that takes its place
  // on the board is open, as when a category is deleted, so the board never shows no category while it has some.
  function offBoard(workspace, categoryId) {
    const index = workspace.categories.findIndex(each => each.sharedCategoryId === categoryId);
    if (index < 0) return workspace;
    const categories = workspace.categories.filter((_, at) => at !== index);
    const open = workspace.selectedId === workspace.categories[index].id;
    return { ...workspace, categories, ...(open ? { selectedId: (categories[index] ?? categories.at(-1))?.id ?? null } : {}) };
  }

  function rescueOffBoard(workspace, categoryId, rescued) {
    const category = categoryOf(workspace, categoryId);
    const own = (category?.lists ?? []).filter(list => !isSharedList(list));
    let next = offBoard(workspace, categoryId);
    rescued.length = 0;
    for (const list of own) {
      let home = next.categories.find(each => !isSharedCategory(each) && each.lists.length < MAX_LISTS_PER_CATEGORY);
      if (!home && next.categories.length < MAX_CATEGORIES) {
        const name = (category?.name || 'Lists').slice(0, CATEGORY_NAME_LIMIT);
        home = { id: uid(), name, lists: [] };
        next = {
          ...next,
          categories: [...next.categories, home],
          ...(next.selectedId === null ? { selectedId: home.id } : {}),
        };
      }
      const beside = home ?? next.categories.find(each => !isSharedCategory(each)) ?? next.categories[0];
      if (!beside) continue;
      rescued.push([list.name, home?.name ?? null]);
      next = home
        ? { ...next, categories: next.categories.map(each => each === home ? { ...each, lists: [...each.lists, list] } : each) }
        : { ...next, trash: [...next.trash, { kind: 'list', entity: list, index: beside.lists.length, categoryId: beside.id, deleted: now() }] };
    }
    return next;
  }

  async function lost(categoryId) {
    const category = categoryOf(sync.workspace, categoryId);
    if (!category || busy.has(categoryId)) return;
    // A device that can't tell the person, as the command line, leaves the category where it is, shown as one it
    // can't read, and the server's note of why untouched: an app takes it off the board and says why.
    if (env.leaves === false) {
      const entry = entries.get(categoryId);
      if (entry) entry.status = 'unavailable';
      return;
    }
    const { data } = await client.from('noticas_category_notices').select('reason').eq('category_id', categoryId)
      .then(answer => answer, () => ({ data: null }));
    const reason = data?.[0]?.reason ?? (category.sharedCategory.owner === owner ? 'category_deleted' : 'removed');
    const rescued = [];
    if (!edit(workspace => rescueOffBoard(workspace, categoryId, rescued))) return;
    for (const [list, to] of rescued) say({ kind: 'category-list-aside', categoryId, name: category.name, list, to, left: false });
    entries.delete(categoryId);
    void store.remove(RECORD + categoryId).catch(() => {});
    if (category.sharedCategory.owner !== owner) say({ kind: 'category-gone', categoryId, name: category.name, reason });
    if (data?.length) void client.rpc('noticas_clear_category_notice', { p_category_id: categoryId }).then(() => {}, () => {});
    tell();
  }

  // A delete or a restore changes the list's row on the server first and the category's content second, and the
  // row is what decides: a list whose row is deleted belongs among the content's deleted lists, and one whose row is
  // not, among its lists. `settled` is the content brought to agree with the rows, or the same content when it does.
  function settled(content, rows) {
    const gone = content.lists.filter(each => rows.get(each.id)?.deleted_at);
    const back = content.deleted.filter(each => rows.has(each.id) && !rows.get(each.id).deleted_at);
    if (!gone.length && !back.length) return content;
    return {
      ...content,
      lists: [...content.lists.filter(each => !gone.includes(each)), ...back.map(each => ({ ...each, at: now() }))],
      deleted: [...gone.map(each => ({ ...each, at: now() })), ...content.deleted.filter(each => !back.includes(each))],
    };
  }
  // Saves the content so. When the save doesn't get through, the change the server took stands all the same, and
  // whichever device looks at the category next saves it: no list is left on the server that the content places
  // nowhere.
  const agree = categoryId => commit(categoryId, content => settled(content, entries.get(categoryId)?.rows ?? new Map())).then(() => true, () => false);

  /** When this device first saw each list of a category without its counterpart, by `<category>:<list>`. */
  const stray = new Map();
  // What a list that was being added, or one the server has removed, leaves behind. An entry of the content that
  // the server has no list for is taken out by anyone's device, and a list on the server that the content doesn't
  // name is deleted by the owner's device: each only after this device itself has watched it so for five minutes,
  // whatever time another device wrote on it, so a wrong clock can't take out what is seconds old.
  function tidy(categoryId) {
    const entry = entries.get(categoryId);
    if (!entry?.content || !entry.rows) return;
    const named = new Set([...entry.content.lists, ...entry.content.deleted].map(each => each.id));
    // The lists this device is adding right now are its own to finish.
    const mine = new Set([...adding.keys()].map(listId => arriving.get(`${categoryId}:${listId}`)));
    const unmatched = new Set([...[...named].filter(id => !entry.rows.has(id)), ...[...entry.rows.keys()].filter(id => !named.has(id))].filter(id => !mine.has(id)));
    for (const name of [...stray.keys()]) if (name.startsWith(`${categoryId}:`) && !unmatched.has(name.slice(categoryId.length + 1))) stray.delete(name);
    const due = [];
    for (const id of unmatched) {
      const name = `${categoryId}:${id}`;
      if (!stray.has(name)) stray.set(name, now());
      else if (now() - stray.get(name) >= STRAY_AFTER) due.push(id);
    }
    const gone = due.filter(id => named.has(id));
    if (gone.length) {
      void commit(categoryId, content => {
        const rows = entries.get(categoryId)?.rows;
        const out = each => gone.includes(each.id) && Boolean(rows) && !rows.has(each.id);
        return content.lists.some(out) || content.deleted.some(out)
          ? { ...content, lists: content.lists.filter(each => !out(each)), deleted: content.deleted.filter(each => !out(each)) } : content;
      }).catch(() => {});
    }
    if (entry.role !== 'owner' || !env.finishes) return;
    for (const id of due.filter(each => !named.has(each))) void removeStray(categoryId, id).catch(() => {});
  }
  // Deletes a list on the server that the category's content doesn't name, after one more look: nobody holds its key.
  async function removeStray(categoryId, sharedId) {
    if (!await refresh(categoryId, { round: {} })) return;
    const entry = entries.get(categoryId);
    if (!entry?.content || !entry.rows?.has(sharedId) || [...entry.content.lists, ...entry.content.deleted].some(each => each.id === sharedId)) return;
    await ask(client.rpc('noticas_delete_category_list', { p_list_id: sharedId }));
    await purgeList(categoryId, sharedId);
    stray.delete(`${categoryId}:${sharedId}`);
  }

  // Everything this device does for a category after reading it: a delete or restore that stopped halfway, lists of
  // the person's own waiting to come in, lists still under an older key, and the owner's duties.
  function afterRefresh(categoryId) {
    const entry = entries.get(categoryId);
    const category = categoryOf(sync.workspace, categoryId);
    if (!entry || !category || busy.has(categoryId) || stopped) return;
    if (entry.content && entry.rows && settled(entry.content, entry.rows) !== entry.content) void agree(categoryId);
    if (entry.content && entry.rows && keysSettled(entry.content, entry) !== entry.content) {
      void commit(categoryId, content => keysSettled(content, entries.get(categoryId) ?? entry)).catch(() => {});
    }
    tidy(categoryId);
    // A list is brought in with its pictures, so only by a device that holds them: the command line leaves it to
    // the apps, as it does the sharing of a list.
    // A category that is being shared gets its lists from that job, and only once the server has taken the invite.
    if (beingShared(category)) {
      if (env.finishes && entry.role === 'owner' && !sharingNow.has(categoryId) && now() - (sharingTried.get(categoryId) ?? -Infinity) >= RETRY) {
        void finishSharing(categoryId).catch(() => {});
      }
    } else if (env.finishes) for (const list of category.lists) if (!isSharedList(list) && !adding.has(list.id)) void addList(categoryId, list.id).catch(() => {});
    for (const [listId, row] of entry.rows ?? []) if (row.epoch < entry.epoch) saveAgain(categoryId, listId);
    if (entry.role !== 'owner' || !env.rotates) return;
    // Every few minutes, the owner's record takes back anyone it lost.
    if (now() - (entry.recorded ?? -Infinity) >= RECORD_AGAIN) {
      entry.recorded = now();
      void completeRecord(categoryId).catch(() => {});
    }
    // Someone went: the category is taken back when nobody else is left in it, and gets a new key otherwise.
    const due = entry.due && now() - (entry.rotated ?? -Infinity) > RETRY;
    if (!due && now() - (entry.asked ?? -Infinity) <= ASK_AGAIN) return;
    entry.asked = now();
    if (due) entry.rotated = now();
    void settle(categoryId).then(taken => { if (!taken && due) return rotate(categoryId); }).catch(() => {});
  }

  // A list still saved under an older epoch of its category is saved again under the current one, by whichever
  // device gets to it: a list on the board through its container, a deleted one straight to the server. Resolves
  // with whether a save was sent: a list this device has not read yet is tried again at the next look.
  async function resave(categoryId, listId) {
    const entry = entries.get(categoryId);
    const container = env.listEntry(listId)?.container;
    if (container && entry?.rows?.get(listId) && !entry.rows.get(listId).deleted_at) {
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
  function saveAgain(categoryId, listId) {
    const name = `${listId}:${entries.get(categoryId)?.epoch}`;
    if (now() - (resaved.get(name) ?? -Infinity) < RETRY) return;
    resaved.set(name, now());
    void resave(categoryId, listId).then(sent => { if (!sent) resaved.delete(name); }, () => {});
  }

  /** The text of each list key this device imported, to know which one opened a list. @type {WeakMap<CryptoKey, string>} */
  const texts = new WeakMap();
  async function imported(listId, epoch, text) {
    const name = `${listId}:${epoch}:${text}`;
    if (!listKeys.has(name)) {
      const key = await importListKey(text);
      if (key) texts.set(key, text);
      listKeys.set(name, key);
    }
    return listKeys.get(name);
  }
  /**
   * Keys are other people's input too: anyone in a category can save its content, and with it another key for a
   * list. So each device keeps the last key that opened each list, with the epoch and the revision it opened.
   *
   * `listKey` is the key for one of a category's lists at an epoch: the one this device kept when it has one for
   * that epoch, and otherwise the one the content gives. `otherKey` is the content's when the two differ, which the
   * list's container tries when the first doesn't open the list. `keyOpened` is told which key opened or saved it.
   */
  const contentKey = (entry, listId, epoch) => entry?.content && [...entry.content.lists, ...entry.content.deleted].find(each => each.id === listId)?.keys[epoch];
  async function listKey(categoryId, listId, epoch) {
    const entry = entries.get(categoryId);
    await entry?.loaded;
    const kept = entry?.kept.get(listId);
    const text = kept?.epoch === epoch ? kept.key : contentKey(entry, listId, epoch);
    const key = text && await imported(listId, epoch, text);
    return key ? { key, role: entry.role === 'owner' ? 'owner' : 'editor' } : null;
  }
  async function otherKey(categoryId, listId, epoch) {
    const entry = entries.get(categoryId);
    await entry?.loaded;
    const kept = entry?.kept.get(listId);
    const text = contentKey(entry, listId, epoch);
    if (!text || kept?.epoch !== epoch || kept.key === text) return null;
    const key = await imported(listId, epoch, text);
    return key ? { key, role: entry.role === 'owner' ? 'owner' : 'editor' } : null;
  }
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
  function keysSettled(content, entry) {
    const settle = each => {
      const row = entry.rows?.get(each.id);
      if (!row) return each;
      let keys = each.keys;
      const kept = entry.kept.get(each.id);
      if (kept && kept.epoch === row.epoch && kept.revision === row.revision && keys[kept.epoch] !== kept.key) keys = { ...keys, [kept.epoch]: kept.key };
      if (row.epoch === entry.epoch && keys[entry.epoch] && Object.keys(keys).some(epoch => Number(epoch) < entry.epoch)) {
        keys = Object.fromEntries(Object.entries(keys).filter(([epoch]) => Number(epoch) >= entry.epoch));
      }
      return keys === each.keys ? each : { ...each, keys };
    };
    const lists = content.lists.map(settle), deleted = content.deleted.map(settle);
    return lists.every((each, index) => each === content.lists[index]) && deleted.every((each, index) => each === content.deleted[index])
      ? content : { ...content, lists, deleted };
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
    // A shared category its owner took back or deleted for everyone that is still on the server is deleted there,
    // by any of the owner's devices, once the workspace that says so has gone up.
    if (env.finishes && sync.syncedRevision) {
      for (const categoryId of unsharingIn(sync.workspace).keys()) {
        if (busy.has(categoryId) || unsharing.has(categoryId) || now() - (unshareTried.get(categoryId) ?? -Infinity) < RETRY) continue;
        void finishUnsharing(categoryId).catch(() => {});
      }
    }
    // A shared category that was being made for a category the workspace never came to point to is deleted there.
    if (env.finishes) {
      for (const category of sync.workspace.categories) {
        const note = isSharedCategory(category) ? null : beingShared(category);
        if (note && !busy.has(note.id) && now() - (note.at ?? 0) >= ABANDONED) void undoSharing(category.id).catch(() => {});
      }
    }
    // What this device kept of a category that is no longer on the board goes.
    for (const categoryId of [...entries.keys()]) {
      if (categoryOf(sync.workspace, categoryId) || busy.has(categoryId)) continue;
      entries.delete(categoryId);
      void store.remove(RECORD + categoryId).catch(() => {});
    }
    if (offerRound !== context?.round && now() - offersAsked > ASK_AGAIN) {
      offerRound = context?.round;
      offersAsked = now();
      void rebuild().catch(() => {});
    }
  }

  // A category this account is in that its workspace doesn't hold comes onto the board by itself: one of someone
  // else's, after the person said yes before the owner's device gave them the key, and one of this account's own
  // whose pointer the workspace lost.
  async function rebuild() {
    const { data, error } = await client.from('noticas_category_members').select('category_id,epoch,role,wrapped_key,signature,accepted_at').eq('user_id', owner);
    if (error) return;
    for (const row of data ?? []) {
      if (!row.accepted_at || busy.has(row.category_id) || categoryOf(sync.workspace, row.category_id)) continue;
      if (row.role === 'owner') await rebuildPointer(row).catch(() => {});
      else await putOnBoard(row.category_id).catch(() => {});
    }
  }
  /** The lost categories this device has said it has no room on the board for. */
  const toldNoRoom = new Set();
  // Whether the workspace says what became of a shared category it doesn't point to: one still to be deleted on
  // the server, or one that was being made for a category of the person's own.
  const accountedFor = (workspace, categoryId) => unsharingIn(workspace).has(categoryId)
    || workspace.categories.some(category => !isSharedCategory(category) && beingShared(category)?.id === categoryId);
  /**
   * A category this account owns that its workspace no longer points to, while it is still on the server for the
   * people in it: the pointer was lost. Without it the owner can't see the category, change who is in it or delete
   * it, and it counts toward the ones they may own. Once the workspace is as the cloud has it and the category has
   * been there a while, so that one another of the owner's devices is sharing has had time to arrive, the pointer
   * is made again: from the owner's own grant, which its own signing key signed, and with the people whose
   * grants it signed (provenPeople). Invites still waiting are named by nothing the owner signed, so they are
   * cancelled rather than trusted, and the owner, who is told, can invite those people again. The category goes at
   * the end of the board, and its lists come in as they do for anyone in it. A board that has no room for another
   * category waits until it has, and the owner is told once, by the category's name, that making room brings it back.
   * @param {{ category_id: string, epoch: number, wrapped_key: string, signature: string, accepted_at: string }} grant
   */
  async function rebuildPointer(grant) {
    const categoryId = grant.category_id;
    const since = new Date(grant.accepted_at).getTime();
    const full = () => sync.workspace.categories.length >= MAX_CATEGORIES;
    const waits = () => !env.rotates || stopped || !sync.inStep || busy.has(categoryId) || categoryOf(sync.workspace, categoryId)
      || accountedFor(sync.workspace, categoryId);
    if (waits() || !(now() - since >= ABANDONED) || (full() && toldNoRoom.has(categoryId))) return;
    busy.add(categoryId);
    try {
      const [row, keys] = await Promise.all([fetchRow(categoryId), accountKeys()]);
      if (!row || row.owner_id !== owner || row.epoch !== grant.epoch) return;
      const opened = await openCategoryGrant({
        privateKey: keys.privateKey, categoryId, ownerId: owner, ownerSigningKey: keys.signingPublicKey, recipientId: owner,
        recipientPublicKey: keys.publicKey, epoch: grant.epoch, role: 'owner', wrappedKey: grant.wrapped_key, signature: grant.signature,
      });
      const { content, generation } = await decryptSharedCategory(opened.key, { categoryId, revision: row.revision, epoch: row.epoch, ciphertext: row.ciphertext });
      const read = readSharedCategory(content);
      if (full()) {
        // Without this the owner would have a category they can't see and no way to know why.
        if (!toldNoRoom.has(categoryId)) say({ kind: 'category-restore-blocked', categoryId, name: read.name.slice(0, 100) });
        toldNoRoom.add(categoryId);
        return;
      }
      const members = await provenPeople(categoryId, row.epoch, new Set());
      const rows = await fetchRows(categoryId);
      busy.delete(categoryId);
      if (waits() || full()) return;
      busy.add(categoryId);
      const icon = isCategoryIcon(read.icon) ? read.icon : undefined;
      // `joined` says someone has been in it, so one that nobody else is in any more is taken back as the
      // owner's own, lists and all.
      const pin = { owner, signingKey: keys.signingPublicKey, epoch: row.epoch, members, joined: true };
      const entry = entryOf(categoryId);
      Object.assign(entry, { content: read, revision: row.revision, generation, epoch: row.epoch, key: opened.key, role: 'owner', rows, status: 'ready' });
      if (!edit(workspace => categoryOf(workspace, categoryId) || accountedFor(workspace, categoryId) || workspace.categories.length >= MAX_CATEGORIES ? workspace : {
        ...workspace,
        categories: [...workspace.categories, { id: uid(), name: read.name.slice(0, 100), ...(icon ? { icon } : {}), lists: [], sharedCategoryId: categoryId, sharedCategory: pin }],
      }) || !categoryOf(sync.workspace, categoryId)) {
        entries.delete(categoryId);
        return;
      }
      persist(categoryId);
      const waiting = await ask(client.from('noticas_category_invites').select('email').eq('category_id', categoryId)).catch(() => []);
      const cancelled = [];
      for (const invite of waiting ?? []) {
        if (await ask(client.rpc('noticas_cancel_category_invite', { p_category_id: categoryId, p_email: invite.email })).then(() => true, () => false)) cancelled.push(invite.email);
      }
      busy.delete(categoryId);
      toldNoRoom.delete(categoryId);
      reconcile(categoryId);
      say({ kind: 'category-restored', categoryId, name: read.name.slice(0, 100), cancelled });
    } finally {
      busy.delete(categoryId);
      tell();
    }
  }

  // ---- Changes the person made on the board ----

  /**
   * Keeps shared categories in a workspace the board is about to save: a shared category leaves through Delete for
   * me or Delete for everyone, never by dropping off the workspace.
   */
  function saved(before, after) {
    let workspace = after;
    for (const was of sharedCategories(before)) {
      const categoryId = was.sharedCategoryId;
      const now_ = categoryOf(workspace, categoryId);
      if (!now_) workspace = { ...workspace, categories: [...workspace.categories, was] };
    }
    return workspace;
  }

  /**
   * Sends what a board saved here changed in its shared categories, once the workspace itself has been saved: a
   * rename, a new order of the lists, a list deleted, or a list of the person's own put into one.
   */
  function send(before, after) {
    for (const was of sharedCategories(before)) {
      const categoryId = was.sharedCategoryId;
      const now_ = categoryOf(after, categoryId);
      if (!now_) continue;
      // A list that came back from Recently deleted into a category shared since it was deleted is everyone's from
      // now on, which the person is told as they are for a move.
      for (const list of now_.lists) {
        if (isSharedList(list) || was.lists.some(each => each.id === list.id)) continue;
        if (before.trash.some(deleted => deleted.kind === 'list' && deleted.entity.id === list.id)) say({ kind: 'category-list-restored', categoryId, name: now_.name, list: list.name });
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
      if (env.finishes && !beingShared(now_)) for (const list of now_.lists) if (!isSharedList(list) && !adding.has(list.id)) void addList(categoryId, list.id).catch(error => failed(categoryId, error));
    }
  }

  /** A new list is being named: it stays out of a shared category until `nameList` says it has its name. */
  function holdList(listId) {
    naming.set(listId, now());
  }

  /** Naming a new list ended. One that is in a shared category, and so was kept, goes into it now. */
  function nameList(listId) {
    if (!naming.delete(listId) || stopped || !env.finishes) return;
    const category = sync.workspace.categories.find(each => isSharedCategory(each) && each.lists.some(list => list.id === listId && !isSharedList(list)));
    if (!category || beingShared(category)) return;
    const categoryId = category.sharedCategoryId;
    // A category that is not read yet, or is busy, takes the list at its next look.
    if (!entries.get(categoryId)?.content || busy.has(categoryId)) return;
    void addList(categoryId, listId).catch(error => failed(categoryId, error));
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
    if (beingNamed(listId)) return Promise.resolve(null);
    const work = (async () => {
      const find = () => categoryOf(sync.workspace, categoryId)?.lists.find(list => list.id === listId && !isSharedList(list)) ?? null;
      const list = find();
      if (!list) return null;
      const content = env.contentOf(list);
      if (!sharedListFits(content)) throw env.error('too-large');
      let sharedId = await categoryListId(categoryId, listId);
      const entry = entryOf(categoryId);
      const isSoftDeleted = id => Boolean(
        entry.content?.deleted.some(each => each.id === id)
        || entry.rows?.get(id)?.deleted_at,
      );
      const freshId = () => {
        let candidate;
        do {
          candidate = uid();
        } while (
          entry.content?.lists.some(each => each.id === candidate)
          || entry.content?.deleted.some(each => each.id === candidate)
          || entry.rows?.has(candidate)
        );
        return candidate;
      };
      if (isSoftDeleted(sharedId)) sharedId = freshId();
      arriving.set(`${categoryId}:${listId}`, sharedId);
      /** @type {any} */
      let seeded = null;
      // The key, written into the content before the list exists anywhere else. An entry that was taken out
      // while this device was still putting the list on the server comes back with the key the list was made
      // with, which this device kept; a list on the server whose key nobody has waits for the owner's device to
      // delete it, and is added afresh then.
      const fresh = await exportListKey((await newListKey()).key);
      const note = current => {
        if ([...current.lists, ...current.deleted].some(each => each.id === sharedId)) return current;
        if (current.lists.length >= SHARED_CATEGORY_LIMITS.lists) throw env.error('category-lists-full');
        const row = entry.rows?.get(sharedId);
        const kept = entry.kept.get(sharedId);
        if (row && kept?.epoch !== row.epoch) throw env.error('not-ready');
        return { ...current, lists: [...current.lists, { id: sharedId, at: now(), keys: row ? { [kept.epoch]: kept.key } : { [entry.epoch]: fresh } }] };
      };
      try {
        for (let attempt = 0; ; attempt++) {
          if (isSoftDeleted(sharedId)) {
            sharedId = freshId();
            arriving.set(`${categoryId}:${listId}`, sharedId);
          }
          const known = entry.content && [...entry.content.lists, ...entry.content.deleted].some(each => each.id === sharedId);
          if (!known) await commit(categoryId, note);
          else if (!await refresh(categoryId, { round: {} })) throw env.error('closed');
          if (isSoftDeleted(sharedId)) {
            if (attempt >= 1) throw env.error('failed');
            continue;
          }
          const existingRow = entry.rows?.get(sharedId);
          if (!existingRow) {
            const key = await listKey(categoryId, sharedId, entry.epoch);
            if (!key) throw env.error('not-ready');
            const revision = uid();
            try {
              await ask(client.rpc('noticas_create_category_list', {
                p_category_id: categoryId, p_list_id: sharedId, p_revision: revision, p_epoch: entry.epoch,
                p_ciphertext: await encryptSharedList(key.key, { listId: sharedId, revision, generation: 1, epoch: entry.epoch }, content),
              }));
            } catch (/** @type {any} */ createError) {
              if (createError?.code === 'already' && attempt < 1) {
                if (!await refresh(categoryId, { round: {} })) throw env.error('closed');
                if (isSoftDeleted(sharedId)) {
                  await commit(categoryId, current => ({ ...current, lists: current.lists.filter(each => each.id !== sharedId) })).catch(() => {});
                  continue;
                }
                if (entry.rows?.get(sharedId) && !entry.rows.get(sharedId).deleted_at) break;
              }
              throw createError;
            }
            seeded = { content, revision, generation: 1 };
            entry.rows?.set(sharedId, { epoch: entry.epoch, revision, deleted_at: null });
            // The key this device made the list with is the first it keeps for it.
            keyOpened(categoryId, sharedId, entry.epoch, key.key, revision);
            // The content is looked at once more, in case the entry was taken out meanwhile.
            await commit(categoryId, note);
          }
          break;
        }
      } catch (/** @type {any} */ error) {
        if (error?.code !== 'category-lists-full') throw error;
        // The category is full: the entry made for the list is taken out again, and the list stays the person's
        // own, outside the category, which they are told.
        await commit(categoryId, current => entries.get(categoryId)?.rows?.has(sharedId) ? current
          : { ...current, lists: current.lists.filter(each => each.id !== sharedId) }).catch(() => {});
        const still = find();
        let moved = false;
        if (still) moved = edit(workspace => setAside(workspace, categoryId, (categoryOf(workspace, categoryId)?.lists ?? []).filter(each => each.id === listId && !isSharedList(each))).workspace);
        if (still && moved) toldAside(categoryId, [still]);
        return null;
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
    await agree(categoryId);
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
    try { await container?.check({ round: {} }); } catch { /* Use local container copy if refresh is unavailable. */ }
    await container?.load();
    const content = container?.content;
    if (!content) throw env.error('not-ready');
    const checkCandidate = (workspace, own) => {
      const staged = stampVersion({
        ...workspace,
        categories: workspace.categories.map(each => each.sharedCategoryId === categoryId
          ? { ...each, lists: each.lists.filter(list => list.sharedId !== sharedId) }
          : each.id === toCategoryId ? { ...each, lists: each.lists.toSpliced(index ?? each.lists.length, 0, own) } : each),
      });
      fitWorkspaceLimits(staged, now());
      if (!validateState(staged)) throw env.error('not-saved');
    };
    const { list: built } = env.listOfOwn(sync.workspace, pointer, content);
    checkCandidate(sync.workspace, { ...built, id: uid() });
    if (images?.take) await images.take(content.tasks, sharedId);
    const latestPointer = categoryOf(sync.workspace, categoryId)?.lists.find(list => list.sharedId === sharedId);
    const latestDestination = sync.workspace.categories.find(each => each.id === toCategoryId);
    if (!latestPointer || !latestDestination || latestDestination.sharedCategoryId) throw env.error('missing');
    if (latestDestination.lists.length >= MAX_LISTS_PER_CATEGORY) throw env.error('category-full');
    const own = { ...env.listOfOwn(sync.workspace, latestPointer, content).list, id: uid() };
    checkCandidate(sync.workspace, own);
    const before = sync.workspace;
    if (!edit(workspace => ({
      ...workspace,
      categories: workspace.categories.map(each => each.id === toCategoryId
        ? { ...each, lists: each.lists.toSpliced(index ?? each.lists.length, 0, own) } : each),
    }))) throw env.error('not-saved');
    const afterAdd = sync.workspace;
    try {
      await deleteList(categoryId, sharedId);
    } catch (error) {
      if (sync.workspace === afterAdd) edit(() => before);
      throw error;
    }
    edit(workspace => ({
      ...workspace,
      categories: workspace.categories.map(each => each.sharedCategoryId === categoryId
        ? { ...each, lists: each.lists.filter(list => list.sharedId !== sharedId) } : each),
    }));
    tell();
    return own.id;
  }

  /** Restores a list deleted in a shared category, for everyone in it. */
  async function restoreList(categoryId, sharedId) {
    await ask(client.rpc('noticas_restore_category_list', { p_list_id: sharedId }));
    await agree(categoryId);
  }

  /** The owner removes a deleted list for good, then cleans up its pictures on a best-effort basis. */
  async function purgeList(categoryId, sharedId) {
    const { error } = await client.rpc('noticas_purge_category_list', { p_list_id: sharedId }).then(answer => answer, failure => ({ error: failure }));
    if (error) throw env.error(codeOf(error), error);
    if (images) await images.empty(sharedId).catch(() => {});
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
      // Sharing it that is under way, here or picked up from another device, is let through first.
      if (beingShared(category)) await finishSharing(category.sharedCategoryId, true);
      if (invitee && !pinsOf(category.sharedCategoryId)?.members?.some(member => member.email === String(invitee.email).trim().toLowerCase())) {
        await invite(category.sharedCategoryId, invitee.email);
      }
      return category.sharedCategoryId;
    }
    if (category.lists.some(isSharedList) || category.lists.some(list => list.sharing)) throw env.error('has-shared');
    if (category.lists.some(list => !sharedListFits(env.contentOf(list)))) throw env.error('too-large');
    // A shared category this one was, still to be deleted on the server, or one that was being made for it and
    // never came to be, goes first.
    if (noteOf(category)) await finishUnsharing(category.sharing.id);
    else if (beingShared(category)) await undoSharing(categoryId);
    let keys;
    try { keys = await accountKeys(); } catch (error) { throw env.error('offline', error); }
    const sharedCategoryId = uid();
    const address = invitee ? String(invitee.email).trim().toLowerCase() : null;
    busy.add(sharedCategoryId);
    try {
      // The workspace notes what is being done first, so a device that stops in the middle leaves nothing on the
      // server that nothing points to.
      const note = { id: sharedCategoryId, at: now(), ...(address ? { invite: address } : {}) };
      if (!edit(workspace => ({
        ...workspace, categories: workspace.categories.map(each => each.id === categoryId && !each.sharing && !isSharedCategory(each) ? { ...each, sharing: note } : each),
      }))) throw env.error('not-saved');
      const forget = () => edit(workspace => ({
        ...workspace, categories: workspace.categories.map(each => each.id === categoryId && each.sharing?.id === sharedCategoryId && !isSharedCategory(each) ? withoutSharing(each) : each),
      }));
      const { key } = await newListKey();
      const grant = await makeCategoryGrant({
        categoryKey: key, categoryId: sharedCategoryId, epoch: 1, ownerId: owner, signingKey: keys.signingKey, recipientId: owner,
        recipientPublicKey: keys.publicKey, role: 'owner',
      });
      // The category is made with no lists in it.
      const content = newSharedCategory({ name: category.name, icon: category.icon ?? null }, now());
      const revision = uid();
      try {
        await ask(client.rpc('noticas_create_shared_category', {
          p_id: sharedCategoryId, p_revision: revision,
          p_ciphertext: await encryptSharedCategory(key, { categoryId: sharedCategoryId, revision, generation: 1, epoch: 1 }, content),
          p_wrapped_key: grant.wrappedKey, p_signature: grant.signature,
        }));
      } catch (/** @type {any} */ error) {
        // An answer that was lost may have made it. The note stays then, for it to be looked for later.
        if (error?.code !== 'offline') forget();
        throw error;
      }
      const pin = { owner, signingKey: keys.signingPublicKey, epoch: 1, members: [] };
      if (!edit(workspace => ({
        ...workspace, categories: workspace.categories.map(each => each.id === categoryId ? { ...each, sharedCategoryId, sharedCategory: pin } : each),
      }))) {
        const gone = await client.rpc('noticas_delete_shared_category', { p_id: sharedCategoryId }).then(answer => !answer.error, () => false);
        if (gone) forget();
        throw env.error('not-saved');
      }
      const entry = entryOf(sharedCategoryId);
      Object.assign(entry, { content, revision, generation: 1, epoch: 1, key, role: 'owner', rows: new Map(), status: 'ready' });
      persist(sharedCategoryId);
    } finally {
      busy.delete(sharedCategoryId);
    }
    await finishSharing(sharedCategoryId, true);
    return sharedCategoryId;
  }

  /** Sharing of a category that is being carried on here, by the shared category's ID, and when each was last tried. */
  const sharingNow = new Map();
  const sharingTried = new Map();
  const withoutSharing = ({ sharing: _, ...category }) => category;
  /**
   * Carries on with sharing a category that carries the note: has the server take the invite, brings the lists
   * in one at a time, and stores the person's grant after the last one, so they are offered the category whole.
   * `here` says the person is sharing it on this device now. Without it, a share whose invite the server never
   * took is undone once its note has stood a while: nobody else is in it, so only the empty category goes and every
   * list is where it was. Resolves with the category's ID, or with null when it was undone or is left for later.
   * @returns {Promise<string | null>}
   */
  function finishSharing(categoryId, here = false) {
    const running = sharingNow.get(categoryId);
    if (running) return running;
    const work = (async () => {
      const noted = () => beingShared(categoryOf(sync.workspace, categoryId));
      const first = noted();
      if (!first) return categoryId;
      sharingTried.set(categoryId, now());
      const forget = () => edit(workspace => changeCategory(workspace, categoryId, category => beingShared(category) ? withoutSharing(category) : category));
      const bringIn = async () => {
        if (!noted()?.taken && !edit(workspace => changeCategory(workspace, categoryId, category => beingShared(category) ? { ...category, sharing: { ...category.sharing, taken: true } } : category))) {
          throw env.error('not-saved');
        }
        for (const list of categoryOf(sync.workspace, categoryId)?.lists ?? []) {
          if (isSharedList(list)) continue;
          // A list that has grown too large since the dialog checked stays the person's own, and the rest go in.
          try { await addList(categoryId, list.id); } catch (/** @type {any} */ error) { if (error?.code !== 'too-large') throw error; }
        }
      };
      if (!first.invite) {
        await bringIn();
        forget();
        return categoryId;
      }
      if (!first.taken && !here) {
        // A note this young may be another of the person's devices still at it.
        if (now() - (first.at ?? 0) >= ABANDONED) await takeBack(categoryId);
        return null;
      }
      try {
        await invite(categoryId, first.invite, bringIn);
      } catch (/** @type {any} */ error) {
        if (error?.code !== 'already') {
          // Nobody else is in it, so it isn't left shared with no one.
          if (!noted()?.taken) await takeBack(categoryId).catch(() => {});
          throw error;
        }
      }
      forget();
      sharingTried.delete(categoryId);
      return categoryId;
    })().finally(() => { sharingNow.delete(categoryId); });
    sharingNow.set(categoryId, work);
    return work;
  }
  // A category of the person's own that notes a shared category was being made for it, which the workspace never
  // came to point to: that shared category is deleted from the server if it is there, and the note goes.
  async function undoSharing(ownId) {
    const note = beingShared(sync.workspace.categories.find(category => category.id === ownId && !isSharedCategory(category)));
    if (!note || busy.has(note.id)) return false;
    busy.add(note.id);
    try {
      await deleteOnServer(note.id);
      return edit(workspace => ({
        ...workspace, categories: workspace.categories.map(category => category.id === ownId && category.sharing?.id === note.id && !isSharedCategory(category) ? withoutSharing(category) : category),
      }));
    } finally { busy.delete(note.id); }
  }

  /**
   * What stands in the way of sharing a category of the person's own, for the dialog to say before anything
   * changes: `tooLarge`, the names of its lists that are too large for a shared list. `categoryId` is the
   * workspace's ID of the category.
   */
  function shareCheck(categoryId) {
    const category = sync.workspace.categories.find(each => each.id === categoryId);
    return { tooLarge: (category?.lists ?? []).filter(list => !isSharedList(list) && !sharedListFits(env.contentOf(list))).map(list => list.name) };
  }

  const owned = categoryId => {
    const pin = pinsOf(categoryId);
    if (!pin || pin.owner !== owner) throw env.error('not-owner');
    return pin;
  };
  const keepMembers = (categoryId, change) => edit(workspace => changePins(workspace, categoryId, ({ members = [], ...pins }) => ({ ...pins, members: change(members) })));

  /**
   * Invites someone to a shared category this account owns. Says 'pending' for an address that has no account
   * yet: the grant is made once someone signs up with it and says yes. `lists`, for a category that is being
   * shared, brings its lists in once the server has taken the invite, before the person's grant is stored.
   * @param {string} categoryId
   * @param {string} email
   * @param {(() => Promise<void>) | null} [lists]
   * @returns {Promise<'pending' | 'already' | undefined>}
   */
  async function invite(categoryId, email, lists = null) {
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
      if (!record.some(member => member.email === address)
        && !keepMembers(categoryId, members => [...members.filter(each => each.email !== address), { id: inviteId(address), email: address, pending: now() }])) {
        await cancel();
        throw env.error('not-saved');
      }
      if (lists) await lists();
      return 'pending';
    }
    const known = record.find(member => !member.pending && (member.id === found.user_id || member.email === address));
    if (known && known.publicKey !== found.public_key) {
      await cancel();
      throw env.error('key-changed');
    }
    const member = { id: found.user_id, email: address, publicKey: found.public_key };
    // The server has taken the invite. A category that is being shared gets its lists now, before the grant that
    // lets the person open it.
    if (lists) await lists();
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
    const previous = (pinsOf(categoryId)?.members ?? record).find(each => each.id === member.id || each.email === address);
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
    if (pin.joined && !others && !stays.length) return takeBack(categoryId);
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
   * The people this account gave a category it owns to at `epoch`, as the grants on the server prove them: a grant
   * counts only when this account's own signing key signed it, over the public key it names, so the server can put
   * nobody into the owner's record. The key and address come from the owner's other records when those know the
   * person, and otherwise from the server, whose key is then checked by the signature and whose address only
   * labels the person. People in `known` are left out.
   */
  async function provenPeople(categoryId, epoch, known) {
    const rows = await ask(client.from('noticas_category_members').select('user_id,epoch,role,wrapped_key,signature').eq('category_id', categoryId)) ?? [];
    const others = rows.filter(row => row.user_id !== owner && row.epoch === epoch && !known.has(row.user_id));
    if (!others.length) return [];
    const [found, keys] = await Promise.all([ask(client.rpc('noticas_category_people_keys', { p_category_id: categoryId })), accountKeys()]);
    const pinned = sync.workspace.categories
      .flatMap(category => [...category.sharedCategory?.members ?? [], ...category.lists.flatMap(list => list.shared?.members ?? [])])
      .filter(member => !member.pending);
    const people = [];
    for (const row of others) {
      const before = pinned.find(member => member.id === row.user_id);
      const told = (found ?? []).find(each => each.user_id === row.user_id);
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
   */
  async function completeRecord(categoryId) {
    const entry = entries.get(categoryId);
    const pin = pinsOf(categoryId);
    // Only grants of the key version this device has pinned count: one the owner signed for an older version may
    // be for someone removed since.
    if (!entry?.epoch || !pin || pin.owner !== owner || !sync.inStep || entry.epoch !== pin.epoch) return false;
    const named = new Set((pin.members ?? []).filter(member => !member.pending).map(member => member.id));
    const people = await provenPeople(categoryId, pin.epoch, named);
    if (!people.length || !sync.inStep || entries.get(categoryId) !== entry) return false;
    const current = pinsOf(categoryId)?.members ?? [];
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

  /** Changes of key under way, one after another for each category. @type {Map<string, Promise<void>>} */
  const rotating = new Map();
  /**
   * Changes a category's key: the next epoch, a new key for every list in it, and a new grant for everyone who
   * stays. `removed` are taken out. The lists are saved again under the new key afterwards.
   * @returns {Promise<void>}
   */
  function rotate(categoryId, removed = []) {
    const work = (rotating.get(categoryId) ?? Promise.resolve()).catch(() => {}).then(() => rotateNow(categoryId, removed));
    rotating.set(categoryId, work);
    void work.finally(() => { if (rotating.get(categoryId) === work) rotating.delete(categoryId); }).catch(() => {});
    return work;
  }
  async function rotateNow(categoryId, removed) {
    owned(categoryId);
    for (let attempt = 0; attempt < 3; attempt++) {
      if (!await refresh(categoryId, { round: {} })) throw env.error('closed');
      const entry = entries.get(categoryId);
      if (!entry.content || !entry.key) throw env.error('closed');
      // The category as that one look gave it: its content goes up again whole, against the revision it was read
      // at, so the server refuses it when anyone saved since and it is put together again from what they saved.
      const { content: held, revision: expected, generation: saved, epoch: current, rows: listRows } = entry;
      const keys = await accountKeys();
      const epoch = current + 1;
      const { key } = await newListKey(epoch);
      const rows = await ask(client.from('noticas_category_members').select('user_id').eq('category_id', categoryId)) ?? [];
      // The owner's record decides who gets the new key, never the server's rows: a grant goes only to someone in
      // the record, to the public key saved there. Someone on the server's list whom the record doesn't know is
      // put back when the owner's own signature gave them the current key; anyone else was added by another of the
      // owner's devices a moment ago, or by the server, and the change waits. Nobody is taken out over it.
      const record = (pinsOf(categoryId)?.members ?? []).filter(member => !member.pending && isAccountPublicKey(member.publicKey));
      const staying = rows.map(row => row.user_id).filter(id => id !== owner && !removed.includes(id));
      if (staying.some(id => !record.some(member => member.id === id))) {
        if (await completeRecord(categoryId).catch(() => false)) continue;
        throw env.error('record-behind');
      }
      const grants = [];
      for (const id of [owner, ...staying]) {
        const publicKey = id === owner ? keys.publicKey : record.find(member => member.id === id).publicKey;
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
      const rekey = async each => {
        const fresh = await exportListKey((await newListKey(epoch)).key);
        const kept = [current, listRows?.get(each.id)?.epoch].filter(known => known && each.keys[known]);
        return { ...each, keys: { [epoch]: fresh, ...Object.fromEntries(kept.map(known => [known, each.keys[known]])) } };
      };
      const content = { ...held, lists: await Promise.all(held.lists.map(rekey)), deleted: await Promise.all(held.deleted.map(rekey)) };
      const revision = uid();
      const generation = saved + 1;
      const ciphertext = await encryptSharedCategory(key, { categoryId, revision, generation, epoch }, content);
      let data;
      try {
        data = await ask(client.rpc('noticas_rotate_category_key', {
          p_id: categoryId, p_expected_revision: expected, p_new_revision: revision, p_new_epoch: epoch, p_ciphertext: ciphertext,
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
      for (const listId of entry.rows?.keys() ?? []) saveAgain(categoryId, listId);
      tell();
      return;
    }
    throw env.error('failed');
  }

  // ---- Invites to this account ----

  // What someone invited sees of a category before they answer: its name and how many lists it holds, read with
  // the grant its owner made them. Looking pins nothing and answers nothing.
  async function glimpse(categoryId) {
    const row = await fetchRow(categoryId);
    if (!row) return null;
    const signingKey = await ask(client.rpc('noticas_category_owner_signing_key', { p_category_id: categoryId }));
    const { data: grant } = await client.from('noticas_category_members').select('epoch,role,wrapped_key,signature').eq('category_id', categoryId).eq('user_id', owner).maybeSingle();
    if (typeof signingKey !== 'string' || !grant || grant.epoch !== row.epoch) return null;
    const account = await accountKeys();
    const opened = await openCategoryGrant({
      privateKey: account.privateKey, categoryId, ownerId: row.owner_id, ownerSigningKey: signingKey, recipientId: owner,
      recipientPublicKey: account.publicKey, epoch: grant.epoch, role: grant.role, wrappedKey: grant.wrapped_key, signature: grant.signature,
    });
    const { content } = await decryptSharedCategory(opened.key, { categoryId, revision: row.revision, epoch: row.epoch, ciphertext: row.ciphertext });
    const read = readSharedCategory(content);
    return { name: read.name.slice(0, 100), lists: read.lists.length };
  }

  /**
   * The categories this account is invited to: each with who invited them and, once they hold its key, its name
   * and how many lists it holds (`name`, `lists`).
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
      const seen = await glimpse(row.category_id).catch(() => null);
      found.push({ categoryId: row.category_id, from: from ?? '', granted: true, ...seen });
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
    // A board that has no room for another category is found out before the server is told yes, so the invite
    // stays open and the person is told why.
    if (!categoryOf(sync.workspace, offer.categoryId) && sync.workspace.categories.length >= MAX_CATEGORIES) throw env.error('categories-full');
    await ask(client.rpc('noticas_respond_to_category_invite', { p_category_id: offer.categoryId, p_accept: true }));
    const { data } = await client.from('noticas_category_members').select('category_id').eq('category_id', offer.categoryId).eq('user_id', owner).maybeSingle()
      .then(answer => answer, () => ({ data: null }));
    if (!data) return 'waiting';
    // The answer says that the category is on the board, so no notice says it again.
    await putOnBoard(offer.categoryId, false);
    return 'added';
  }

  async function decline(offer) {
    await ask(client.rpc('noticas_respond_to_category_invite', { p_category_id: offer.categoryId, p_accept: false }));
  }

  // Puts a category this account holds a grant for on its board: its owner and signing key are pinned now, and
  // every later grant is checked against them. `told` is whether a notice says it came, as when it comes by itself.
  async function putOnBoard(categoryId, told = true) {
    if (categoryOf(sync.workspace, categoryId) || busy.has(categoryId)) return;
    if (sync.workspace.categories.length >= MAX_CATEGORIES) throw env.error('categories-full');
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
    if (told) say({ kind: 'category-added', categoryId, name: categoryOf(sync.workspace, categoryId)?.name ?? '' });
  }

  // ---- Leaving and deleting ----

  /**
   * Delete for me: takes this account out of a category shared with it. What this device changed goes to the
   * category first, since nothing of it is kept once the person has left: a change to one of its lists, a rename
   * or a new order, and a list of the person's own on its way in. While that can't be sent for want of a
   * connection, they stay in the category. When it can't be sent otherwise, as when the server refuses it, they
   * are told, and can then leave without it (`dropUnsent`).
   */
  async function leave(categoryId, { dropUnsent = false } = {}) {
    const pin = pinsOf(categoryId);
    if (!pin) return;
    if (pin.owner === owner) throw env.error('not-owner');
    const lists = () => categoryOf(sync.workspace, categoryId)?.lists ?? [];
    const unsent = () => committing.has(categoryId)
      || lists().some(list => !isSharedList(list) || env.listEntry(list.sharedId)?.container.hasPendingChanges);
    for (let round = 0; round < 3 && unsent(); round++) {
      await committing.get(categoryId)?.catch(() => {});
      for (const list of lists()) {
        if (!isSharedList(list)) await addList(categoryId, list.id).catch(() => {});
        else if (env.listEntry(list.sharedId)?.container.hasPendingChanges) await env.listEntry(list.sharedId).container.check({ round: {} }).catch(() => {});
      }
    }
    if (unsent() && env.online && !env.online()) throw env.error('category-unsent');
    if (unsent() && !dropUnsent) throw env.error('category-unsent-stuck');
    busy.add(categoryId);
    try {
      await ask(client.rpc('noticas_leave_category', { p_category_id: categoryId }));
      // A list of the person's own that never got into the category is theirs still: it goes to a category of
      // their own, or to Recently deleted when none has room, and they are told where.
      const name = categoryOf(sync.workspace, categoryId)?.name ?? '';
      const kept = [];
      edit(workspace => rescueOffBoard(workspace, categoryId, kept));
      for (const [list, to] of kept) say({ kind: 'category-list-aside', categoryId, name, list, to, left: true });
      entries.delete(categoryId);
      void store.remove(RECORD + categoryId).catch(() => {});
    } finally {
      busy.delete(categoryId);
      tell();
    }
  }

  // What a shared category holds, read before it becomes its owner's own: each list on the board as this device
  // has it after one look at the server, and each deleted list the server still keeps. A list that can't be read
  // is left out of both.
  async function gather(categoryId) {
    if (!categoryOf(sync.workspace, categoryId)) throw env.error('missing');
    const context = { round: {} };
    // Without the server, the category is taken as this device has it.
    await refresh(categoryId, context, { show: false }).catch(() => {});
    reconcile(categoryId);
    const entry = entries.get(categoryId);
    const boardPointers = (categoryOf(sync.workspace, categoryId)?.lists ?? []).filter(isSharedList);
    const live = entry?.content && entry.rows
      ? [...new Set([
          ...entry.content.lists.filter(each => entry.rows.get(each.id) && !entry.rows.get(each.id).deleted_at).map(each => each.id),
          ...boardPointers.filter(list => !entry.rows.get(list.sharedId)?.deleted_at).map(list => list.sharedId),
        ])]
      : boardPointers.map(list => list.sharedId);
    const contents = new Map();
    for (const sharedId of live) {
      const container = (env.listEntry(sharedId) ?? env.openList(sharedId, categoryId))?.container;
      try { await container?.check(context); } catch { /* As this device has it. */ }
      await container?.load();
      if (container?.content) contents.set(sharedId, container.content);
    }
    const deleted = [];
    for (const each of entry?.content?.deleted ?? []) {
      const row = entry.rows?.get(each.id);
      if (!row?.deleted_at) continue;
      try {
        const { data } = await client.from('noticas_shared_lists').select('revision,epoch,ciphertext').eq('id', each.id).maybeSingle();
        const key = data && await listKey(categoryId, each.id, data.epoch);
        if (!key) continue;
        const { list } = await decryptSharedList(key.key, { listId: each.id, revision: data.revision, epoch: data.epoch, ciphertext: data.ciphertext });
        deleted.push({ id: each.id, content: readSharedList(list), deleted: Date.parse(row.deleted_at) || each.at || now() });
      } catch { /* Left out. */ }
    }
    return { contents, deleted: deleted.sort((a, b) => b.deleted - a.deleted), live };
  }

  /**
   * A workspace in which a shared category is its owner's own: each of its lists a list of theirs with what it
   * holds and their reminders, and each list deleted in it a deletion in their Recently deleted that comes back
   * into the category. With `trashed` the category itself goes into Recently deleted. `keep`, when given, names
   * the lists that come along. The category carries the note that its shared category is still to be deleted.
   * `entities` gives what each list became, by its shared ID, and the category under 'category'.
   */
  function madeOwn(workspace, categoryId, { contents, deleted, live = null }, at, { trashed = false, keep = /** @type {Set<string> | null} */ (null) } = {}) {
    const category = categoryOf(workspace, categoryId);
    const entities = new Map();
    const listContents = [];
    const categorySharedIds = new Set([
      ...category.lists.filter(isSharedList).map(list => list.sharedId),
      ...(live ?? []),
      ...deleted.map(each => each.id),
    ]);
    // One list at a time, so each sees the IDs the ones before it took.
    let next = workspace;
    const pin = category.sharedCategory;
    const seen = new Set();
    for (const pointer of category.lists) {
      if (!isSharedList(pointer)) continue;
      seen.add(pointer.sharedId);
      const content = contents.get(pointer.sharedId);
      const converted = content && (!keep || keep.has(pointer.sharedId)) ? env.listOfOwn(next, pointer, content) : null;
      const own = converted?.list ?? null;
      if (converted) {
        entities.set(pointer.sharedId, converted.list);
        listContents.push({ list: converted.list, content, renamed: converted.renamed });
      }
      next = changeCategory(next, categoryId, each => ({ ...each, lists: each.lists.flatMap(list => list !== pointer ? [list] : own ? [own] : []) }));
    }
    for (const sharedId of live ?? []) {
      if (seen.has(sharedId)) continue;
      const content = contents.get(sharedId);
      if (!content || (keep && !keep.has(sharedId))) continue;
      const pointer = { id: uid(), name: content.name, tasks: [], sharedId, shared: { owner: pin.owner, signingKey: pin.signingKey, epoch: 1, category: categoryId } };
      const { list: own, renamed } = env.listOfOwn(next, pointer, content);
      entities.set(sharedId, own);
      listContents.push({ list: own, content, renamed });
      next = changeCategory(next, categoryId, each => ({ ...each, lists: [...each.lists, own] }));
    }
    const { sharedCategoryId: _, sharedCategory: _pin, ...rest } = categoryOf(next, categoryId);
    const own = { ...rest, sharing: { id: categoryId, hold: true, at } };
    entities.set('category', own);
    const index = next.categories.findIndex(each => each.sharedCategoryId === categoryId);
    if (trashed) {
      const categories = next.categories.filter(each => each.sharedCategoryId !== categoryId);
      next = {
        ...next, categories, trash: [...next.trash, { kind: 'category', entity: own, index, deleted: at }],
        selectedId: next.selectedId === category.id ? (categories[index] ?? categories.at(-1))?.id ?? null : next.selectedId,
      };
    } else next = { ...next, categories: next.categories.map(each => each.sharedCategoryId === categoryId ? own : each) };
    for (const each of deleted) {
      if (keep && !keep.has(each.id)) continue;
      const pointer = { id: uid(), name: each.content.name, tasks: [], sharedId: each.id, shared: { owner: pin.owner, signingKey: pin.signingKey, epoch: 1, category: categoryId } };
      const { list, renamed } = env.listOfOwn(next, pointer, each.content);
      entities.set(each.id, list);
      listContents.push({ list, content: each.content, renamed });
      // The trash is kept oldest first, and gives way from that end.
      const later = next.trash.findIndex(other => (other.deleted ?? 0) > each.deleted);
      next = { ...next, trash: next.trash.toSpliced(later < 0 ? next.trash.length : later, 0, { kind: 'list', entity: list, index: own.lists.length, categoryId: category.id, deleted: each.deleted }) };
    }
    const cleanTrash = next.trash.filter(entry => !categorySharedIds.has(entry.shared));
    const takenIds = new Set();
    for (const cat of next.categories) {
      takenIds.add(cat.id);
      for (const l of cat.lists) {
        takenIds.add(l.id);
        for (const item of l.tasks) takenIds.add(item.id);
      }
    }
    for (const entry of cleanTrash) {
      for (const each of entry.kind === 'category' ? [entry.entity, ...(entry.entity.lists ?? [])] : [entry.entity]) {
        takenIds.add(each.id);
        for (const item of each.tasks ?? []) takenIds.add(item.id);
      }
      for (const child of entry.children ?? []) takenIds.add(child.id);
    }
    const ownItem = ({ at: _at, ...item }) => item;
    const carriedTrash = [];
    for (const { list, content, renamed } of listContents) {
      if (renamed || !content.trash?.length) continue;
      for (const { replaced, ...entry } of content.trash) {
        const items = [entry.entity, ...(entry.children ?? [])];
        if (replaced || entry.deleted === undefined || items.some(item => takenIds.has(item.id))) continue;
        for (const item of items) takenIds.add(item.id);
        carriedTrash.push({
          ...entry,
          entity: ownItem(entry.entity),
          ...(entry.children ? { children: entry.children.map(ownItem) } : {}),
          categoryId: category.id,
          listId: list.id,
        });
      }
    }
    if (carriedTrash.length || cleanTrash.length !== next.trash.length) {
      const trash = [...cleanTrash, ...carriedTrash].sort((a, b) => (a.deleted ?? 0) - (b.deleted ?? 0));
      next = { ...next, trash };
    }
    return { workspace: next, entities };
  }

  // `workspace` as it would be saved, once its trash has made room as for any deletion: whether it is within the
  // limits, and when it is not, the limit it passes.
  function fitted(workspace, at) {
    const candidate = stampVersion({ ...workspace });
    try { fitWorkspaceLimits(candidate, at); } catch (error) { return { workspace: null, error }; }
    return validateState(candidate) ? { workspace: candidate, error: null } : { workspace: null, error: null };
  }

  // Why a category can't come back to its owner, and by how much the workspace would be over.
  function roomFor(error, workspace) {
    if (error?.code === 'total') {
      const open = workspace.categories.flatMap(category => category.lists).filter(list => !isSharedList(list))
        .reduce((count, list) => count + list.tasks.filter(item => !item.done).length, 0);
      return { reason: 'tasks', over: open - OPEN_ITEM_LIMIT };
    }
    if (error?.code === 'size') return { reason: 'size', over: Math.ceil((workspaceFill({ ...workspace, trash: [] }) - 1) * MAX_WORKSPACE_BYTES) };
    return { reason: 'other', over: 0 };
  }

  /** Shared categories being deleted on the server here, and when each was last tried. */
  const unsharing = new Set();
  const unshareTried = new Map();
  // Deletes a shared category from the server with every list in it, then empties their picture folders on a
  // best-effort basis. One that is already gone needs nothing.
  async function deleteOnServer(categoryId) {
    let row, rows;
    try {
      row = await fetchRow(categoryId);
      rows = row ? await fetchRows(categoryId) : new Map();
    } catch (/** @type {any} */ error) { throw env.error(error?.code ? 'failed' : 'offline', error); }
    if (!row) return;
    const { error } = await client.rpc('noticas_delete_shared_category', { p_id: categoryId }).then(answer => answer, failure => ({ error: failure }));
    if (error) throw env.error(codeOf(error), error);
    if (images) for (const sharedId of rows.keys()) await images.empty(sharedId).catch(() => {});
  }
  /**
   * Deletes from the server a shared category the workspace holds as its owner's own, then lets go of the note
   * that it was still to be deleted. Resolves with whether that is done.
   */
  async function finishUnsharing(categoryId) {
    if (unsharing.has(categoryId)) return false;
    unsharing.add(categoryId);
    unshareTried.set(categoryId, now());
    try {
      await deleteOnServer(categoryId);
      unshareTried.delete(categoryId);
      entries.delete(categoryId);
      void store.remove(RECORD + categoryId).catch(() => {});
      return edit(workspace => withoutUnsharing(workspace, categoryId));
    } finally { unsharing.delete(categoryId); }
  }

  // What this device changed in the category's lists and had not sent is in what the owner keeps: no recovery copy
  // is made of a list when its pointer goes.
  /** @param {string} categoryId @param {boolean} kept @param {{ live?: string[] } | null} [gathered] */
  const keepLists = (categoryId, kept, gathered = null) => {
    const boardIds = (categoryOf(sync.workspace, categoryId)?.lists ?? []).filter(isSharedList).map(list => list.sharedId);
    for (const sharedId of new Set([...boardIds, ...(gathered?.live ?? [])])) {
      const held = env.listEntry(sharedId);
      if (held) held.kept = kept;
    }
  };

  // Which of a category's lists its owner's Recently deleted has room for, were it deleted for everyone now: the
  // lists on the board in their order, then the deleted ones, newest first, each kept when the workspace still
  // fits with it. A list this device can't read is not kept.
  function planDelete(categoryId, gathered, at) {
    const category = categoryOf(sync.workspace, categoryId);
    const keep = new Set();
    const lost = [];
    const made = () => madeOwn(sync.workspace, categoryId, gathered, at, { trashed: true, keep });
    const fits = () => {
      const { workspace, entities } = made();
      const saved = fitted(workspace, at);
      // The lists on the board are inside the category's deletion; each deleted list is a deletion of its own.
      const deletions = new Set(saved.workspace?.trash.map(entry => entry.entity));
      const live = new Set(entities.get('category').lists);
      return Boolean(saved.workspace) && [...entities.values()].every(entity => deletions.has(entity) || live.has(entity));
    };
    // With no room even for the category by itself, it goes without a deletion to restore.
    const holds = fits();
    const boardPointers = new Map(category.lists.filter(isSharedList).map(list => [list.sharedId, list]));
    const liveIds = gathered.live ?? [...boardPointers.keys()];
    for (const sharedId of liveIds) {
      const content = gathered.contents.get(sharedId);
      keep.add(sharedId);
      if (content && holds && fits()) continue;
      keep.delete(sharedId);
      lost.push({ id: sharedId, name: content?.name ?? boardPointers.get(sharedId)?.name ?? 'List' });
    }
    for (const each of gathered.deleted) {
      keep.add(each.id);
      if (holds && fits()) continue;
      keep.delete(each.id);
      lost.push({ id: each.id, name: each.content.name, deleted: true });
    }
    const names = new Map([...liveIds.map(id => [id, gathered.contents.get(id)?.name ?? boardPointers.get(id)?.name ?? 'List']),
      ...gathered.deleted.map(each => [each.id, each.content.name])]);
    const next = holds ? made().workspace
      : { ...sync.workspace, categories: sync.workspace.categories.filter(each => each.sharedCategoryId !== categoryId) };
    return { kept: [...keep].map(id => ({ id, name: names.get(id) })), lost, workspace: next, holds };
  }

  /**
   * What Delete for everyone would keep of a category in its owner's Recently deleted, for the confirmation to say:
   * `kept` are the lists it has room for and `lost` the ones that would be gone for good, each `{ id, name }`, a
   * list already deleted in the category marked `deleted`.
   */
  async function deletePlan(categoryId) {
    owned(categoryId);
    const { kept, lost } = planDelete(categoryId, await gather(categoryId), now());
    return { kept, lost };
  }

  /**
   * Delete for everyone: the category leaves everyone, and goes into its owner's Recently deleted as a category of
   * their own, its pictures copied into their folder first. The workspace takes it before the server deletes
   * anything, with a note that the shared category is still to be deleted, so a delete that stops in between, or
   * whose answer is lost, is finished by any of the owner's devices and nothing is lost.
   *
   * It is never refused for want of room: a list Recently deleted has no room for is gone for good, which the
   * person has to have been told. `losing` names the lists they were told about (see `deletePlan`); when another
   * list would go, nothing is deleted and the error 'will-lose' carries the plan as it stands in `cause`.
   * Resolves with the workspace category's ID.
   */
  async function deleteForEveryone(categoryId, { losing = [] } = {}) {
    owned(categoryId);
    if (busy.has(categoryId)) throw env.error('not-now');
    busy.add(categoryId);
    try {
      const gathered = await gather(categoryId);
      const category = categoryOf(sync.workspace, categoryId);
      if (!category) throw env.error('missing');
      const told = plan => plan.lost.every(list => losing.includes(list.id));
      const first = planDelete(categoryId, gathered, now());
      if (!told(first)) throw env.error('will-lose', { kept: first.kept, lost: first.lost });
      if (images?.take) {
        const keeps = new Set(first.kept.map(list => list.id));
        const listItems = content => [...content.tasks, ...(content.trash ?? []).flatMap(entry => [entry.entity, ...(entry.children ?? [])])];
        try {
          for (const [sharedId, content] of gathered.contents) if (keeps.has(sharedId)) await images.take(listItems(content), sharedId);
          for (const each of gathered.deleted) if (keeps.has(each.id)) await images.take(listItems(each.content), each.id);
        } catch (error) { throw error instanceof Error && 'code' in error ? error : env.error('offline', error); }
      }
      // The workspace may have changed while the pictures were copied.
      if (!categoryOf(sync.workspace, categoryId)) throw env.error('missing');
      const at = now();
      const plan = planDelete(categoryId, gathered, at);
      if (!told(plan)) throw env.error('will-lose', { kept: plan.kept, lost: plan.lost });
      const before = sync.workspace;
      keepLists(categoryId, true, gathered);
      if (!edit(() => plan.workspace)) {
        keepLists(categoryId, false, gathered);
        throw env.error('not-saved');
      }
      const saved = sync.workspace;
      // With no room for the category at all, no note says what is left to do: the server is asked now or never.
      if (!plan.holds) {
        try { await deleteOnServer(categoryId); } catch (error) {
          if (sync.workspace === saved && edit(() => before)) { keepLists(categoryId, false, gathered); throw error; }
        }
        return category.id;
      }
      try {
        await finishUnsharing(categoryId);
      } catch (error) {
        // A delete that did not go through, as the server still has the category, changes nothing: the category
        // is put back on the board, unless the workspace changed meanwhile. Where it can't be told, or the
        // category can't go back, the note has the delete finished later, also by another of the owner's devices.
        /** @type {boolean | null} */
        let stays = null;
        try { stays = Boolean(await fetchRow(categoryId)); } catch { /* Not known. */ }
        if (stays === false) await finishUnsharing(categoryId).catch(() => {});
        else if (stays && sync.workspace === saved && edit(() => before)) {
          unshareTried.delete(categoryId);
          keepLists(categoryId, false, gathered);
          throw error;
        }
      }
      return category.id;
    } finally {
      busy.delete(categoryId);
      tell();
    }
  }

  /**
   * The owner takes the category back once nobody else is in it: it is their own again where it stands, with its
   * lists, their pictures, and the lists deleted in it, which go into their Recently deleted. It is done only when
   * every list can be read and the workspace has room for them all; otherwise the category stays shared with
   * nobody, `room` says why, and the person is told once. The workspace takes the category first, noting that the
   * shared category is still to be deleted, and the server deletes it once that workspace has gone up, so the
   * owner's other devices never find it gone before they hear it is their own. Resolves with whether it was taken
   * back.
   */
  async function takeBack(categoryId) {
    owned(categoryId);
    if (busy.has(categoryId)) return false;
    busy.add(categoryId);
    try {
      const name = categoryOf(sync.workspace, categoryId)?.name ?? '';
      const entry = entries.get(categoryId);
      const gathered = await gather(categoryId);
      const rows = await ask(client.from('noticas_category_members').select('user_id').eq('category_id', categoryId));
      if ((rows ?? []).some(row => row.user_id !== owner) || stopped) return false;
      const unread = () => (gathered.live ?? []).some(id => !gathered.contents.has(id))
        || (categoryOf(sync.workspace, categoryId)?.lists.some(list => isSharedList(list) && !gathered.contents.has(list.sharedId)) ?? true);
      if (unread()) return false;
      const noRoom = room => {
        if (entry) entry.room = room;
        if (entry && !entry.toldRoom) say({ kind: 'category-no-room', categoryId, name, ...room });
        if (entry) entry.toldRoom = true;
        return false;
      };
      const first = madeOwn(sync.workspace, categoryId, gathered, now());
      const fit = fitted(first.workspace, now());
      if (!fit.workspace) return noRoom(roomFor(fit.error, first.workspace));
      // Every picture goes into the owner's own folder before the lists' folders go.
      if (images?.take) {
        const listItems = content => [...content.tasks, ...(content.trash ?? []).flatMap(entry => [entry.entity, ...(entry.children ?? [])])];
        try {
          for (const [sharedId, content] of gathered.contents) await images.take(listItems(content), sharedId, { all: true });
          for (const each of gathered.deleted) await images.take(listItems(each.content), each.id, { all: true });
        } catch (/** @type {any} */ error) {
          return error?.name === 'ImageQuotaError' ? noRoom({ reason: 'pictures', over: 0 }) : false;
        }
      }
      if (unread() || stopped) return false;
      const at = now();
      const made = madeOwn(sync.workspace, categoryId, gathered, at);
      const again = fitted(made.workspace, at);
      if (!again.workspace) return noRoom(roomFor(again.error, made.workspace));
      keepLists(categoryId, true, gathered);
      if (!edit(() => made.workspace)) {
        keepLists(categoryId, false, gathered);
        return false;
      }
      say({ kind: 'category-taken-back', categoryId, name });
      // The workspace goes up first. When it can't, the shared category stays for a later look to delete.
      for (let tries = 0; tries < 5 && !sync.syncedRevision && !stopped; tries++) await sync.refresh();
      if (sync.syncedRevision && !stopped) await finishUnsharing(categoryId).catch(() => {});
      return true;
    } catch {
      return false;
    } finally {
      busy.delete(categoryId);
      tell();
    }
  }

  return {
    container: { id: 'shared-categories', check, stop() { stopped = true; } },
    check, saved, send, share, invite, people, remove, rotate, offers, accept, decline, leave, deleteForEveryone, deletePlan, takeBack, shareCheck,
    /** Why a category nobody else is in could not come back to its owner: `{ reason, over }`, or null. */
    room: categoryId => entries.get(categoryId)?.room ?? null,
    addList, holdList, nameList, moveOut, restoreList, purgeList, deletedLists, refresh,
    /** The list key of a list in a shared category, for its container; the other one to try; and which one opened it. */
    listKey, otherKey, opened: keyOpened,
    /** The category's epoch now, which a list in it is saved under. */
    epoch: categoryId => entries.get(categoryId)?.epoch || null,
    /** This account's role in a shared category, once its grant has been read. */
    role: categoryId => entries.get(categoryId)?.role ?? (pinsOf(categoryId)?.owner === owner ? 'owner' : null),
    /** Whether the category can be shown: 'ready', 'stored', 'loading' or 'unavailable'. */
    status: categoryId => entries.get(categoryId)?.status ?? 'loading',
    stop() { stopped = true; },
  };
}
