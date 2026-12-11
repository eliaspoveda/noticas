// Signing in and out, and opening the signed-in account's workspace. The CLI is one more Noticas device: it signs
// in with the same email and password, keeps the workspace key on this computer and syncs the encrypted workspace.
import { join } from 'node:path';
import { rmSync } from 'node:fs';
import { ensureAccountKeyPairs, hasPasswordKey, unlockPasswordKey } from '../../../packages/board/src/account-keys.js';
import {
  base64url, boardImages, createImageFiles, createSharedLists, ImageQuotaError, createSync, deriveAccountKeys, followSessionTime, fromBase64url, isSharedCategory, isSharedList,
  encryptImage, isStarterImage, normalizeAccountEmail, pendingReminders, reminderSchedule, restoredWorkspace, stampVersion, trustSavedSession, validateState,
} from '../../../packages/core/src/core.js';
import { fileRecordStore, fileStorage, readJSON, starterImageBytes, writePrivateFile } from './files.js';
import { chooseSecretStore, secretStore } from './secrets.js';

// The hosted Noticas. The key is the publishable one every copy of the web app carries.
const hosted = {
  supabaseUrl: 'https://yvvuhiqhqhaafekhdxvv.supabase.co',
  publishableKey: 'sb_publishable_1IXdS2GHEdHYpt0cuL-2ng_K4SY3xhM',
};

/** NOTICAS_SUPABASE_URL and NOTICAS_PUBLISHABLE_KEY point the CLI at another server, such as the local one. */
export function serverConfig(env = process.env) {
  const supabaseUrl = env.NOTICAS_SUPABASE_URL, publishableKey = env.NOTICAS_PUBLISHABLE_KEY;
  if (Boolean(supabaseUrl) !== Boolean(publishableKey)) throw new CommandError('Set both NOTICAS_SUPABASE_URL and NOTICAS_PUBLISHABLE_KEY, or neither.');
  return supabaseUrl ? { supabaseUrl, publishableKey } : hosted;
}

/** A problem to tell the person about as it is, without a stack trace. */
export class CommandError extends Error {}

const SIGN_IN = 'Run `noticas login` to sign in.';
const userId = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const accountFile = folder => join(folder, 'account.json');
const unreachable = error => !error?.status || error.status >= 500 || error.name === 'AuthRetryableFetchError';

async function createClient({ supabaseUrl, publishableKey }, storage) {
  // Loaded when first used, so the tests, which bring their own server, run without the CLI's packages installed.
  const { createClient } = await import('@supabase/supabase-js');
  return createClient(supabaseUrl, publishableKey, {
    auth: {
      storageKey: 'session', persistSession: Boolean(storage), autoRefreshToken: false, detectSessionInUrl: false,
      ...(storage && { storage }),
    },
    global: {
      fetch: (input, options) => fetch(input, {
        ...options,
        signal: options?.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000),
      }),
    },
  });
}

// The sign-in session lives with the other secrets and is saved again whenever it is renewed.
const sessionStorage = secrets => ({
  getItem: name => secrets.get(name),
  setItem: (name, value) => secrets.set(name, value),
  removeItem: name => secrets.remove(name),
});

export const savedAccount = folder => readJSON(accountFile(folder));

/**
 * Signs in on this computer. The password opens the workspace key, as it does in the app, and is not kept.
 * @param {{ connect?: typeof createClient }} [options] tests pass their own client
 */
export async function signIn(folder, { email, password }, { env = process.env, connect = createClient } = {}) {
  const server = serverConfig(env);
  const address = normalizeAccountEmail(email);
  if (!address || !password) throw new CommandError('Enter the email and password of your Noticas account.');
  const { credential, wrappingKey } = await deriveAccountKeys(address, password);
  const login = await connect(server);
  let session, user;
  try {
    const { data, error } = await login.auth.signInWithPassword({ email: address, password: credential });
    if (error?.code === 'email_not_confirmed') throw new CommandError('This account’s email is not confirmed yet. Finish creating the account in Noticas, then sign in here.');
    if (error && unreachable(error)) throw new CommandError('Noticas could not be reached. Check your connection and try again.');
    if (error || !data.session || !userId.test(data.user?.id)) throw new CommandError('That email or password is not right.');
    ({ session, user } = data);
  } finally {
    await login.auth.dispose?.();
  }
  const key = hasPasswordKey(user) ? await unlockPasswordKey(user, wrappingKey).catch(() => null) : null;
  if (!key) throw new CommandError('The account’s notes could not be unlocked with that password. Sign in to Noticas in the app first.');

  const previous = savedAccount(folder);
  if (previous) await forget(folder, previous);
  const secrets = await chooseSecretStore(folder, env);
  await secrets.set('workspace-key', base64url(new Uint8Array(await crypto.subtle.exportKey('raw', key))));
  const client = await connect(server, sessionStorage(secrets));
  try {
    const { error } = await client.auth.setSession(session);
    if (error) throw new CommandError('The sign-in could not be saved on this computer. Try again.');
  } finally {
    await client.auth.dispose?.();
  }
  const account = { id: user.id, email: user.email?.trim() || address, secrets: secrets.kind, supabaseUrl: server.supabaseUrl };
  writePrivateFile(accountFile(folder), JSON.stringify(account));
  return account;
}

async function forget(folder, account) {
  const secrets = secretStore(folder, account.secrets);
  await secrets.remove('workspace-key').catch(() => {});
  for (const name of ['session', 'session-user', 'session-code-verifier']) await secrets.remove(name).catch(() => {});
  for (const name of ['account.json', 'secrets.json', 'workspace', 'lists', 'backups', 'scope.json']) {
    rmSync(join(folder, name), { recursive: true, force: true });
  }
}

/** Signs out here and removes the workspace, its key and the backups from this computer. Other devices are untouched. */
export async function signOut(folder, { env = process.env, connect = createClient } = {}) {
  const account = savedAccount(folder);
  if (!account) return false;
  try {
    const client = await connect(serverConfig(env), sessionStorage(secretStore(folder, account.secrets)));
    await client.auth.signOut({ scope: 'local' });
    await client.auth.dispose?.();
  } catch { /* The saved session is removed below either way. */ }
  await forget(folder, account);
  return true;
}

// What sync shows while it is still working has no explanation with it; what it shows when it has stopped does.
const stopped = status => status.mode !== 'waiting' || Boolean(status.detail);

// Lists shared with other people are synced here like everything else, so the reminders on their tasks stay
// right. Their text is written by other people, so unless the person has turned them on with `noticas scope`
// they are left out of what commands show and change: the workspace a command works on is the person's own
// lists, and the pointers go back where they were when it is saved.
const MAX_LISTS_PER_CATEGORY = 30;
// What the database answers when an account may not change a shared list (insufficient privilege).
const NOT_ALLOWED = '42501';
const pointersOf = workspace => workspace.categories.flatMap(category => category.lists.filter(isSharedList));
// A shared category is left out whole, as its lists are, and goes back where it stood.
const withoutSharedLists = workspace => !pointersOf(workspace).length && !workspace.categories.some(isSharedCategory) ? workspace : {
  ...workspace,
  categories: workspace.categories.filter(category => !isSharedCategory(category)).map(category => !category.lists.some(isSharedList) ? category
    : { ...category, lists: category.lists.filter(list => !isSharedList(list)) }),
};
function withSharedLists(next, current) {
  const holders = current.categories.filter(category => !isSharedCategory(category) && category.lists.some(isSharedList));
  const sharedCategories = current.categories.flatMap((category, index) => isSharedCategory(category) ? [{ category, index }] : []);
  if (!holders.length && !sharedCategories.length) return next;
  const categories = next.categories.map(category => ({ ...category, lists: [...category.lists] }));
  for (const { category, index } of sharedCategories) categories.splice(Math.min(index, categories.length), 0, category);
  for (const holder of holders) {
    const category = categories.find(each => each.id === holder.id);
    if (!category) {
      throw new CommandError(`“${holder.name}” holds a list you share with other people, so it can’t be deleted here. Move the shared list to another category in the Noticas app first.`);
    }
    holder.lists.forEach((list, index) => {
      if (isSharedList(list)) category.lists.splice(Math.min(index, category.lists.length), 0, list);
    });
    if (category.lists.length > MAX_LISTS_PER_CATEGORY) {
      throw new CommandError(`“${category.name}” has no room for another list: it also holds the lists you share with other people, which aren’t shown here.`);
    }
  }
  return stampVersion({ ...next, categories });
}
// A restored backup holds the person's own lists, and what stands for a shared list stays where it is.
function restoring(backup, current) {
  const workspace = restoredWorkspace(backup, current);
  if (!validateState(workspace)) {
    throw new CommandError('This backup can’t be restored beside the lists you share with other people: a category would hold more than 30 lists. Nothing was changed.');
  }
  return workspace;
}

/**
 * Opens the signed-in account's workspace and brings it up to date with the cloud.
 * `state` is 'synced', or 'offline' when the cloud could not be reached and the copy on this computer is used.
 * With `sharedLists`, what commands work on is the board the apps show: every shared list filled in, or marked
 * `unavailable` when it can't be read, and a change to one is saved in that list alone.
 */
export async function openWorkspace(folder, { env = process.env, connect = createClient, sharedLists = false } = {}) {
  const account = savedAccount(folder);
  if (!account) throw new CommandError(`You are not signed in. ${SIGN_IN}`);
  const server = serverConfig(env);
  if (account.supabaseUrl !== server.supabaseUrl) throw new CommandError(`This folder is signed in to another server. ${SIGN_IN}`);
  const secrets = secretStore(folder, account.secrets);
  const rawKey = await secrets.get('workspace-key');
  if (!rawKey) throw new CommandError(`The workspace key is missing from this computer. ${SIGN_IN}`);
  const key = await crypto.subtle.importKey('raw', fromBase64url(rawKey), 'AES-GCM', false, ['encrypt', 'decrypt']);
  // The trash counts its days by a time the server has vouched for: the saved session's, then a renewed one's.
  trustSavedSession(await secrets.get('session'));
  const client = await connect(server, sessionStorage(secrets));
  followSessionTime(client);

  let reachable = true;
  const { data, error } = await client.auth.getSession().catch(error => ({ data: { session: null }, error }));
  if (error && unreachable(error)) reachable = false;
  else if (error || data.session?.user.id !== account.id) {
    await client.auth.dispose?.();
    throw new CommandError(`Your sign-in has expired. ${SIGN_IN}`);
  }

  const storage = fileStorage(join(folder, 'workspace'));
  const uploads = [];
  const sync = createSync({
    storage, owner: account.id, client, readKey: async () => key, online: () => reachable,
    canApply: () => true, applyWorkspace() {}, changed() {}, uploaded: change => uploads.push(change),
    beforeMerge: (base, mine, theirs) => shared.beforeMerge(base, mine, theirs),
    // Items moved between the workspace and a shared list go up in the order the apps send them.
    canUpload: () => shared.canUploadWorkspace(),
  });
  // Every device that syncs holds the shared lists: each is a container beside the workspace, kept in a file here.
  // A list that is gone, and sharing that was interrupted in the app, are left to the apps: this command can't
  // show a notice or a recovery copy, and holds no pictures to put into a shared list's folder. Changing a list's
  // key after someone has gone from it is left to the apps too, so a command never waits on it.
  let accountKeys = null;
  const listRecords = fileRecordStore(join(folder, 'lists'));
  // What the engine had to say about a shared list, for the command that changed it to pass on.
  const notices = [];
  const shared = createSharedLists({
    sync, client, owner: account.id, store: listRecords, online: () => reachable, leaves: false,
    finishesSharing: false, rotates: false, notice: notice => notices.push(notice),
    accountKeys() {
      accountKeys ??= ensureAccountKeyPairs(client, data.session?.user, key).catch(failure => { accountKeys = null; throw failure; });
      return accountKeys;
    },
  });
  // Whether every shared list the workspace points to has been read, or can't be for a reason waiting won't cure.
  const listsRead = () => pointersOf(sync.workspace).every(pointer => {
    const list = shared.list(pointer.sharedId);
    return Boolean(list) && (list.known || list.status.mode !== 'waiting');
  });

  // The shared lists with a change that has not reached the server. `stuck` is one the server answered with an
  // error that waiting within this command won't cure. `refused` is the one error that says this account may
  // not change the list, which the server gives for every save of it, now and later. Any other error may pass:
  // too many requests, a sign-in that ran out, a list whose key is being changed.
  const unsentLists = () => pointersOf(sync.workspace).flatMap(pointer => {
    const list = shared.list(pointer.sharedId);
    if (!list?.hasPendingChanges) return [];
    const stuck = list.status.mode === 'error';
    return [{ id: pointer.id, sharedId: pointer.sharedId, stuck, refused: stuck && list.status.error?.code === NOT_ALLOWED }];
  });

  // Runs sync until it has nothing left to do or cannot go on.
  async function settle() {
    for (let round = 0; round < 12; round++) {
      // Opens the shared lists the workspace points to, so this round checks them too.
      shared.board();
      await sync.refresh();
      if (sync.conflict) return 'conflict';
      if (sync.status.mode === 'synced') {
        shared.board();
        // A shared list still on its way up gets the rounds that are left.
        if (!sync.hasPendingChanges && listsRead() && !unsentLists().some(list => !list.stuck)) return 'synced';
        continue;
      }
      if (stopped(sync.status)) break;
    }
    const { mode, detail, label } = sync.status;
    if (mode === 'synced') return 'synced';
    if (mode === 'waiting') return 'offline';
    if (mode === 'password') throw new CommandError(`The key on this computer no longer opens the workspace. ${SIGN_IN}`);
    if (mode === 'update') throw new CommandError('This workspace was saved by a newer version of Noticas. Update the Noticas CLI to use it.');
    throw new CommandError(detail || sync.error || label);
  }

  // Tells the server when reminders are due, as every device does after an upload, so push reminders follow the change.
  async function publishReminders() {
    // A change to a shared list alone uploads no workspace: the schedule goes with the revision the cloud has.
    const latest = uploads.at(-1) ?? (sync.syncedRevision && { revision: sync.syncedRevision, workspace: sync.workspace });
    if (!latest) return true;
    // The schedule is replaced whole, and the person's reminders on shared tasks are part of it: without the
    // lists they are in, publishing would wipe them.
    const held = pointersOf(latest.workspace).every(pointer => {
      const list = shared.list(pointer.sharedId);
      return !Object.keys(pointer.reminders ?? {}).length || (list?.known && list.content && list.status.mode !== 'error');
    });
    if (!held) return false;
    try {
      const entries = await reminderSchedule(key, account.id, pendingReminders(shared.peek(latest.workspace)));
      const { error } = await client.rpc('noticas_replace_reminder_schedule', { p_revision: latest.revision, p_reminders: entries });
      return !error;
    } catch { return false; }
  }

  await sync.start();
  let state;
  try { state = await settle(); }
  catch (error) {
    sync.stop();
    shared.stop();
    await client.auth.dispose?.();
    throw error;
  }
  // A change this computer made earlier and the cloud changed since could not be combined. The cloud's version is
  // kept: a command either lands whole or not at all, and the one that did not can be run again. That earlier
  // command said its change would upload with the next one, so this computer's version is handed to the command
  // that finds out, which keeps a copy of it and says so.
  let droppedEarlier = null;
  if (state === 'conflict') {
    droppedEarlier = withoutSharedLists(sync.workspace);
    state = await dropPending();
  }

  async function dropPending() {
    sync.resolve('cloud', sync.conflict);
    storage.removeMatching(`${sync.storageKey}.recovery.`);
    return settle();
  }

  // The same object for the same workspace, so a command can tell whether it changed anything.
  let shown = { from: null, own: null };
  const images = createImageFiles({ client, owner: account.id });
  const own = () => {
    if (shown.from !== sync.workspace) shown = { from: sync.workspace, own: withoutSharedLists(sync.workspace) };
    return shown.own;
  };
  const filesOf = folder => folder ? createImageFiles({ client, owner: account.id, folder }) : images;
  // A task or note moved between lists that keep their pictures in different folders, the person's own and a
  // shared list's or two shared lists', takes its pictures along: each is copied into its new folder before the
  // change is saved, as in the apps. One the server doesn't have yet is uploaded where it now belongs by the
  // device it was added on.
  async function copyMovedImages(before, after) {
    const was = boardImages(before);
    for (const [id, { image, folders }] of boardImages(after)) {
      const from = was.get(id)?.folders;
      if (!from) continue;
      for (const folder of folders.filter(each => !from.includes(each))) {
        let file = null;
        for (const source of from) if (!file) file = await filesOf(source).download(id);
        // The starter picture ships with the command line, so it goes along even before an app uploaded it.
        if (!file && isStarterImage(image)) file = await encryptImage(image, starterImageBytes());
        if (!file) continue;
        try { await filesOf(folder).upload(id, file); }
        catch (error) {
          if (error instanceof ImageQuotaError) throw new CommandError(`Image storage is full, so the pictures can’t move with it. Nothing was changed.`);
          throw error;
        }
      }
    }
  }
  /** @type {{ unsent: { id: string, sharedId: string, stuck: boolean, refused: boolean, earlier: boolean }[], notices: any[] }} */
  let outcome = { unsent: [], notices: [] };
  const refused = new Set();
  // A change an earlier command left waiting that the server has now refused: the list can't be read here while
  // its record holds it, so the record goes when this command ends, and the person is told.
  const refusedEarlier = unsentLists().filter(list => list.refused);
  for (const list of refusedEarlier) refused.add(list.sharedId);
  let drawn = { from: null, board: null };
  const board = () => {
    if (drawn.from !== sync.workspace || shared.behind) drawn = { from: sync.workspace, board: shared.board() };
    return drawn.board;
  };
  return {
    account, state,
    /**
     * The person's own lists as this computer held them, when a change an earlier command left waiting could not be
     * combined with the cloud's and was dropped as this command began; null otherwise.
     */
    droppedEarlier,
    /** What commands show and change: the person's own lists, or with `sharedLists` the shared ones too. */
    get workspace() { return sharedLists ? board() : own(); },
    /** The person's own lists, which backups hold. */
    get ownLists() { return own(); },
    /** How many lists shared with other people are kept in sync here. */
    get sharedLists() { return pointersOf(sync.workspace).length; },
    /**
     * What this account is on a shared list of the board: its role once the list has been read, and whether the
     * list is its own.
     * @param {any} list
     */
    about: entry => entry.sharedCategoryId ? { role: shared.categoryRole(entry.sharedCategoryId), mine: entry.sharedCategory?.owner === account.id }
      : { role: shared.role(entry.sharedId), mine: entry.shared?.owner === account.id },
    get hasWorkspace() { return sync.hasWorkspace; },
    /**
     * Saves a changed workspace and uploads it. Returns 'synced', 'offline' when it is saved here and will upload
     * with the next command, or 'conflict' when the cloud changed in a way that could not be combined and nothing
     * was changed.
     */
    async save(workspace, { restoring: restore = false } = {}) {
      if (sharedLists && !restore) await copyMovedImages(board(), workspace);
      const said = notices.length;
      // The lists that already held a change from an earlier command that had not gone up.
      const waiting = new Set(unsentLists().map(list => list.sharedId));
      // A restored backup holds the person's own lists, and the shared ones stay where they are.
      const saved = restore ? sync.saveWorkspace(restoring(workspace, sync.workspace))
        : sharedLists ? shared.save(workspace) : sync.saveWorkspace(withSharedLists(workspace, sync.workspace));
      if (!saved) throw new CommandError(sync.error || 'The change could not be saved on this computer.');
      // A change to a shared list alone leaves the workspace as it was: the board is drawn again.
      drawn = { from: null, board: null };
      const result = await settle();
      const unsent = unsentLists().map(list => ({ ...list, earlier: waiting.has(list.sharedId) }));
      // A change the server refuses because the account may not change the list would be refused again with
      // every command, and keep the list from being read on this computer: its record here is dropped when the
      // command ends, and the list is read anew. What an earlier command left waiting in it goes too, as it
      // would be refused the same way, and the command says so. Any other error keeps the record for a later try.
      for (const list of unsent) if (list.refused) refused.add(list.sharedId);
      outcome = { unsent, notices: notices.slice(said) };
      if (result !== 'conflict') return result;
      await dropPending();
      return 'conflict';
    },
    /**
     * What became of the shared lists in the last `save`: the ones whose change has not reached the server, each
     * with the ID of its list on the board, whether the server answered with an error (`stuck`), whether that
     * was its refusal of this account's changes (`refused`) and whether the list already held an unsent change
     * from an earlier command (`earlier`), and what the engine said meanwhile.
     */
    get sharedOutcome() { return outcome; },
    /** The IDs, on the board, of the shared lists whose changes from earlier commands the server refused when this one opened. */
    refusedEarlier: refusedEarlier.map(list => list.id),
    publishReminders,
    /** The account's image files on the server. */
    images,
    /** The image files of a list's items: a shared list keeps them in a folder of its own. @param {any} list */
    imagesOf: list => isSharedList(list) ? createImageFiles({ client, owner: account.id, folder: list.sharedId }) : images,
    async close() {
      sync.stop();
      shared.stop();
      for (const sharedId of refused) await listRecords.remove(sharedId).catch(() => {});
      await client.auth.dispose?.();
    },
  };
}
