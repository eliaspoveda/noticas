import { assertWorkspaceLimits, emptyState, initialState, validateState } from './model.js';
import { save, normalizeWorkspace, serializeBackup, STORAGE_CONFLICT, workspaceStorageKey } from './storage.js';
import { MAX_WORKSPACE_BYTES, NEWER_WORKSPACE_ERROR, NewerWorkspaceError, WORKSPACE_SIZE_ERROR, WorkspaceLimitError, workspaceSizeError } from './workspace-backup.js';
import { mergeWorkspace, combineByChoice } from './workspace-merge.js';
import { deviceKey, encryptWorkspace, decryptWorkspaceSnapshot, MAX_WORKSPACE_GENERATION } from './workspace-crypto.js';

/**
 * @import { Caught, Json } from './loose-types.js'
 * @import { Row } from './shared-lists/state.js'
 * @import { Untrusted, Workspace } from './model.js'
 * @import { Choice, Issue } from './workspace-merge.js'
 *
 * @typedef {object} SyncRecord This device's copy of the workspace, and where it stands against the cloud's.
 * @property {Workspace} workspace
 * @property {string | null} revision The cloud revision it was last in step with.
 * @property {number} generation
 * @property {string | null} pending The revision its changes will be uploaded as.
 * @property {string | null} sent The revision an upload was sent as, until the cloud answers.
 * @property {{ revision: string, workspace: Workspace }} [base] The cloud's copy the waiting changes started from.
 * @property {boolean} [startedBlank]
 * @property {boolean} [keyVerified]
 * @property {number} [updatedAt]
 *
 * @typedef {object} SyncConflict A cloud workspace this device's could not be combined with, for the person to decide on.
 * @property {Workspace} workspace
 * @property {string} revision
 * @property {number} generation
 * @property {number | null} updatedAt
 * @property {boolean} older
 * @property {string | null} pending
 * @property {boolean} first
 * @property {Issue[]} [issues]
 * @property {Map<string, Choice>} choices
 * @property {string} [limit]
 * @property {boolean} complex
 *
 * @typedef {{ syncHeads?: { sharedCategories: Map<string, Row>, sharedLists: Map<string, Row> } } & Record<string, Json>} SyncRound
 *   What one round of checks has fetched, shared between its containers. Each adds what it reads.
 * @typedef {{ id: string, check: (context: { key: CryptoKey, round: SyncRound }) => Promise<void>, hasPendingChanges?: boolean, stop?: () => void }} SyncContainer
 * @typedef {{ label: string, mode: string, detail?: string, error?: string }} SyncStatus
 * @typedef {{ device: Workspace, cloud: Workspace, merged?: (workspace: Workspace) => void }} MergeSides
 * @typedef {{ id: string, side: string, savedAt: number, backup: string, reason?: string, name?: string, sharedId?: string }} RecoveryCopy
 */

const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const unavailable = 'Waiting to sync';
const attention = 'Sync needs attention';
const update = 'Update Noticas';
const MAX_SYNC_RECORD_LENGTH = MAX_WORKSPACE_BYTES * 2 + 1024;
/** @param {string | null | undefined} message */
const mergeLimitDetail = message => message ? `Your devices’ changes together are more than Noticas can hold, so they weren’t combined. ${message}` : '';
// Browser storage sometimes fails to open for a moment, as when a phone brings back a tab it had put to sleep.
// Reading the key is retried at each sync check; only failures over this many reads and this long are shown.
const KEY_READ_ATTEMPTS = 3;
const KEY_READ_PATIENCE = 60_000;
/** @param {unknown} error */
const describeError = error => error instanceof Error ? `${error.name}: ${error.message}` : String(error);

const transientErrorCodes = new Set([
  '57014', // query_canceled (statement timeout)
  '57P01', '57P02', '57P03', // admin/crash shutdown, cannot connect now
  '53300', // too_many_connections
  '08000', '08001', '08003', '08004', '08006', // connection exceptions
  'PGRST000', 'PGRST001', 'PGRST002', 'PGRST003', // PostgREST DB/cache/timeout
]);

/** @param {Caught} error @param {number | undefined} status */
function withStatus(error, status) {
  if (typeof status !== 'number' || !error || typeof error !== 'object' || typeof error.status === 'number') return error;
  if (error instanceof Error) {
    try { return Object.assign(error, { status }); } catch { /* Frozen Error: wrap below. */ }
    const code = /** @type {Caught} */ (error).code;
    return Object.assign(new Error(error.message, { cause: error }), { name: error.name, ...(code !== undefined ? { code } : {}), status });
  }
  return { ...error, status };
}

/** @param {Caught} error */
function isTransientError(error) {
  const status = error?.status;
  const code = error?.code;
  if (!code && !status) return true;
  if (typeof status === 'number' && (status === 0 || status === 408 || status === 429 || status >= 500)) return true;
  return typeof code === 'string' && transientErrorCodes.has(code);
}

// Whether two workspaces hold the same things, whatever order their fields were written in. The open category is
// each device's own.
/** @param {unknown} value */
const isJsonOmitted = value => value === undefined || typeof value === 'function' || typeof value === 'symbol';

/** @param {Json} a @param {Json} b @returns {boolean} */
function sameJsonValue(a, b) {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number') {
    return !Number.isFinite(a) && !Number.isFinite(b);
  }
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') {
    return (isJsonOmitted(a) && b === null) || (a === null && isJsonOmitted(b));
  }
  const aIsArr = Array.isArray(a);
  if (aIsArr !== Array.isArray(b)) return false;
  if (aIsArr) {
    const len = a.length;
    if (len !== b.length) return false;
    for (let i = 0; i < len; i++) {
      if (!sameJsonValue(a[i], b[i])) return false;
    }
    return true;
  }
  const aKeys = Object.keys(a);
  let aCount = 0;
  for (let i = 0; i < aKeys.length; i++) {
    const k = aKeys[i];
    const av = a[k];
    if (isJsonOmitted(av)) continue;
    aCount++;
    if (!Object.hasOwn(b, k) || isJsonOmitted(b[k]) || !sameJsonValue(av, b[k])) return false;
  }
  const bKeys = Object.keys(b);
  let bCount = 0;
  for (let i = 0; i < bKeys.length; i++) {
    if (!isJsonOmitted(b[bKeys[i]])) bCount++;
  }
  return aCount === bCount;
}

/** @param {Json} a @param {Json} b */
export function sameContents(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const aKeys = Object.keys(a);
  let aCount = 0;
  for (let i = 0; i < aKeys.length; i++) {
    const k = aKeys[i];
    if (k === 'selectedId' || k === 'updatedAt') continue;
    const av = a[k];
    if (isJsonOmitted(av)) continue;
    aCount++;
    if (!Object.hasOwn(b, k) || isJsonOmitted(b[k]) || !sameJsonValue(av, b[k])) return false;
  }
  const bKeys = Object.keys(b);
  let bCount = 0;
  for (let i = 0; i < bKeys.length; i++) {
    const k = bKeys[i];
    if (k === 'selectedId' || k === 'updatedAt') continue;
    if (!isJsonOmitted(b[k])) bCount++;
  }
  return aCount === bCount;
}

/** @param {string} raw @returns {SyncRecord} */
function parseRecord(raw) {
  if (raw.length > MAX_SYNC_RECORD_LENGTH) throw workspaceSizeError();
  const record = JSON.parse(raw);
  for (const field of ['revision', 'pending', 'sent']) {
    if (record[field] !== null && (typeof record[field] !== 'string' || !uuid.test(record[field]))) throw new Error();
  }
  // Records saved before generations existed start at 0.
  record.generation ??= 0;
  if (!Number.isSafeInteger(record.generation) || record.generation < 0 || record.generation > MAX_WORKSPACE_GENERATION) throw new Error();
  record.workspace = normalizeWorkspace(record.workspace);
  if (record.base?.revision && record.base.revision === record.revision) {
    try { record.base.workspace = normalizeWorkspace(record.base.workspace); }
    catch { delete record.base; }
  } else delete record.base;
  if (record.revision !== null || record.startedBlank !== true) delete record.startedBlank;
  if (record.revision === null || record.keyVerified !== true) delete record.keyVerified;
  return record;
}

// The engine drives a set of containers: the workspace, and whatever else is attached to it, such as one container
// for each shared list. Each container has its own revision, generation, base copy and pending changes. The
// workspace is the first of them and is checked first in every round; its record stays in `storage`, where it has
// always been. The others follow in the same round, once the device has a connection and the workspace key, and
// one that fails never stops the workspace or the rest. See container.js for the containers that are attached.
//
// `uploaded` runs with each workspace this device placed in the cloud, its revision and the
// revision it replaced. `online` says whether the device has a network; outside a browser the caller supplies it.
// `settled` runs with the workspace after a check that found this device and the cloud holding the same one, with
// nothing waiting to upload: the moment to act on what the whole account holds, such as clearing unused files.
// `beforeMerge` and `canUpload` let what lives in other containers have its say: see `combine` and `run`.
/**
 * @param {{
 *   storage: Storage, owner: string, client: import('./supabase.js').SupabaseClient,
 *   verifySession?: (() => Promise<unknown>) | null,
 *   applyWorkspace: (workspace: Workspace) => void,
 *   canApply: () => boolean,
 *   changed: () => void,
 *   uploaded?: (change: { revision: string, previous: string | null, workspace: Workspace }) => void,
 *   settled?: (workspace: Workspace) => void,
 *   checking?: (active: boolean) => void,
 *   readKey?: (owner: string) => Promise<CryptoKey | null | undefined>,
 *   online?: () => boolean,
 *   beforeMerge?: ((base: Workspace, device: Workspace, cloud: Workspace) => MergeSides | null) | null,
 *   canUpload?: () => boolean,
 * }} options `client` is the Supabase client, whose rows are not described to it.
 */
export function createSync({ storage, owner, client, verifySession, applyWorkspace, canApply, changed, uploaded = () => {}, settled = () => {}, checking = () => {}, readKey = deviceKey, online = () => navigator.onLine, beforeMerge = null, canUpload = () => true }) {
  const storageKey = workspaceStorageKey(owner);
  const recoveryPrefix = `${storageKey}.recovery.`;
  /** The record as it was last read or saved. @type {string | null} */
  let raw = null;
  /** @type {SyncRecord} */
  let record;
  let error = '', readOnly = false, blocked = false, outdated = false;
  let hasWorkspace = false;
  /** @returns {SyncRecord} */
  const blankRecord = () => ({ workspace: emptyState(), revision: null, generation: 0, pending: null, sent: null, startedBlank: true });
  try {
    raw = storage.getItem(storageKey);
    record = raw === null ? blankRecord() : parseRecord(raw);
    hasWorkspace = raw !== null;
  } catch (failure) {
    // A newer version saved this device's copy, as after going back to an older build. It is left as it is.
    outdated = failure instanceof NewerWorkspaceError;
    error = failure instanceof WorkspaceLimitError
      ? `${failure.message} Your saved data is still in browser storage.`
      : outdated
        ? `${NEWER_WORKSPACE_ERROR} Update Noticas on this device to open it. Your workspace has been left in browser storage.`
        : 'Saved data could not be read. Your workspace has been left in browser storage.';
    readOnly = true;
    record = blankRecord();
  }

  /** @type {CryptoKey | null | undefined} */
  let key;
  /** The cloud's revision, as this device last found or left it. @type {string | null | undefined} */
  let cloud;
  /** @type {SyncConflict | null} */
  let conflict = null;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  let keyVerified = Boolean(record.keyVerified), busy = false, deferred = false, stopped = false;
  // Monotonically incremented whenever adopt() replaces the active tab record, invalidating in-flight network work.
  let epoch = 0;
  // Whether the last check reached the cloud, so that `cloud` is the revision it holds now.
  let reached = false;
  let lastCheckedAt = 0;
  /** @param {number} started */
  const active = started => started === epoch && !blocked && current();
  /** @type {{ promise: Promise<void>, finish: () => void } | null} */
  let refreshRequest = null;
  // The containers beside the workspace, by ID, in the order they were attached.
  /** @type {Map<string, SyncContainer>} */
  const containers = new Map();
  // Set when the key opened no cloud snapshot: reading it again would give the same key.
  let keyRejected = false;
  // Reads of the key that failed in a row, when the first of them failed, and the browser's last error.
  let keyFailures = 0, keyFailingSince = 0, keyError = '';
  // The cloud revision a newer version of Noticas saved, which this one can't read. It is not fetched again.
  /** @type {string | null} */
  let newerCloud = null;
  let syncHeadsUnsupported = false;
  /** @type {SyncStatus} */
  let status = error ? { label: outdated ? update : attention, mode: outdated ? 'update' : 'error', detail: error }
    : { label: 'Saved on this device', mode: 'waiting' };
  const table = () => client.from('noticas_workspaces');
  /** @param {string} label @param {string} mode */
  const setStatus = (label, mode, detail = '', error = '') => {
    status = error ? { label, mode, detail, error } : { label, mode, detail };
    changed();
  };

  // A failed read is not a missing key: the key stays on the device and the next sync check reads it again.
  async function loadKey() {
    try {
      key = await readKey(owner);
      keyFailures = 0;
      keyError = '';
    } catch (failure) {
      if (!keyFailures) keyFailingSince = Date.now();
      keyFailures++;
      keyError = describeError(failure);
      console.warn('Noticas could not read the sync key on this device.', failure);
    }
  }

  function stale() {
    readOnly = true;
    error = STORAGE_CONFLICT;
    setStatus(attention, 'error', error);
  }

  // Takes up the record another tab saved, so this tab carries on from it instead of going read-only.
  // That tab keeps syncing what it saved, so this one waits for its own next wake to check the cloud.
  function adopt() {
    if (stopped) return false;
    let next, nextRaw;
    try {
      nextRaw = storage.getItem(storageKey);
      if (nextRaw === null) return false;
      next = parseRecord(nextRaw);
    } catch { return false; }
    raw = nextRaw;
    record = next;
    epoch++;
    reached = false;
    keyVerified = Boolean(record.keyVerified);
    hasWorkspace = true;
    readOnly = blocked = false;
    error = '';
    conflict = null;
    if (record.pending || !record.revision) setStatus(online() ? 'Saved on this device' : unavailable, 'waiting');
    else setStatus('Synced', 'synced');
    return true;
  }

  function current() {
    if (stopped || readOnly) return false;
    try {
      if (storage.getItem(storageKey) === raw) return true;
    } catch {
      error = 'Browser storage is unavailable. Keep this tab open and try saving again.';
      blocked = true;
      setStatus(attention, 'error', error);
      return false;
    }
    stale();
    return false;
  }

  /** @param {SyncRecord} next @param {{ validated?: boolean }} [options] */
  function commit(next, options) {
    if (stopped || readOnly) return false;
    const result = save(storage, next, raw, storageKey, options);
    if (!result.ok) {
      error = result.error;
      readOnly = result.readOnly || false;
      blocked = true;
      setStatus(attention, 'error', error);
      return false;
    }
    record = next;
    raw = result.raw;
    hasWorkspace = true;
    blocked = false;
    error = '';
    return true;
  }

  function wake(delay = 0) {
    clearTimeout(timer);
    if (!stopped) timer = setTimeout(run, delay);
  }

  function refresh() {
    if (stopped) return Promise.resolve();
    if (refreshRequest) return refreshRequest.promise;
    /** @type {() => void} */
    let finish = () => {};
    const promise = /** @type {Promise<void>} */ (new Promise(resolve => { finish = resolve; }));
    refreshRequest = { promise, finish };
    wake();
    return promise;
  }

  function releaseSync() {
    busy = false;
    if (deferred) { deferred = false; wake(); }
  }

  /** @param {Workspace} workspace */
  function saveWorkspace(workspace, preferenceOnly = false) {
    assertWorkspaceLimits(workspace);
    // A workspace another device couldn't read, as one with two lists of one ID, is never saved or uploaded.
    if (!validateState(workspace)) throw new Error('The workspace data is invalid.');
    const pending = preferenceOnly ? record.pending : crypto.randomUUID();
    const base = !preferenceOnly && record.revision && !record.pending
      ? { revision: record.revision, workspace: record.workspace } : record.base;
    const updatedAt = preferenceOnly ? record.updatedAt : Date.now();
    const next = { ...record, workspace, pending, base, ...(updatedAt ? { updatedAt } : {}) };
    if (record.revision !== null || !record.startedBlank) delete next.startedBlank;
    if (!commit(next, { validated: true })) return false;
    if (!preferenceOnly) {
      if (conflict && !reviewCloud(conflict.workspace, conflict.revision, conflict.generation, conflict.updatedAt)) return true;
      conflict = null;
      // The edit is kept here; the notice about updating stays up rather than blinking away until the next check.
      if (newerCloud) needsUpdate();
      else if (key) setStatus(online() ? 'Saved on this device' : unavailable, 'waiting');
      wake(700);
    }
    return true;
  }

  const MAX_RECOVERY_COPIES = 10;
  const RECOVERY_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

  /** @param {unknown} savedAt */
  function isExpiredRecovery(savedAt, now = Date.now()) {
    const time = Number(savedAt);
    return Number.isFinite(time) && time > 0 && now - time >= RECOVERY_RETENTION_MS;
  }

  function pruneExpiredRecoveries(now = Date.now()) {
    for (const key of storageKeysWithPrefix(recoveryPrefix)) {
      try {
        const savedAt = JSON.parse(storage.getItem(key) ?? '{}')?.savedAt;
        if (isExpiredRecovery(savedAt, now) && typeof storage.removeItem === 'function') {
          storage.removeItem(key);
        }
      } catch { /* Leave unreadable entries to archive eviction or explicit removal. */ }
    }
  }

  /** @param {string} prefix */
  function storageKeysWithPrefix(prefix) {
    /** @type {string[]} */
    const found = [];
    if (typeof storage.length === 'number' && typeof storage.key === 'function') {
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        if (key && key.startsWith(prefix)) found.push(key);
      }
      return found;
    }
    for (const key of Object.keys(storage)) {
      if (key.startsWith(prefix)) found.push(key);
    }
    return found;
  }

  /** @param {string | null} [reason] @param {string} side @param {string} id @param {Workspace} workspace */
  function archive(side, id, workspace, reason = null) {
    const storageId = `${recoveryPrefix}${side}.${id}`;
    pruneExpiredRecoveries();
    if (storage.getItem(storageId) !== null) return;
    const listPrefix = `${recoveryPrefix}list.`;
    const existing = storageKeysWithPrefix(recoveryPrefix)
      .filter(key => !key.startsWith(listPrefix))
      .map(key => {
        let savedAt = 0;
        try { savedAt = Number(JSON.parse(storage.getItem(key) ?? '{}')?.savedAt) || 0; } catch { /* Evict unreadable entries first. */ }
        return { key, savedAt };
      }).sort((a, b) => a.savedAt - b.savedAt);
    const why = typeof reason === 'string' && reason ? { reason } : {};
    const payload = JSON.stringify({ side, savedAt: Date.now(), ...why, backup: serializeBackup(workspace) });
    const trimExcess = () => {
      while (existing.length >= MAX_RECOVERY_COPIES) {
        const oldest = existing.shift();
        if (oldest && typeof storage.removeItem === 'function') storage.removeItem(oldest.key);
        else break;
      }
    };
    try {
      storage.setItem(storageId, payload);
      trimExcess();
    } catch (error) {
      if (existing.length < MAX_RECOVERY_COPIES || typeof storage.removeItem !== 'function') throw error;
      /** @type {[string, string | null][]} */
      const evicted = [];
      while (existing.length >= MAX_RECOVERY_COPIES) {
        const oldest = existing.shift();
        if (!oldest) break;
        evicted.push([oldest.key, storage.getItem(oldest.key)]);
        storage.removeItem(oldest.key);
      }
      try {
        storage.setItem(storageId, payload);
      } catch (retryError) {
        for (const [key, value] of evicted) {
          if (value !== null) try { storage.setItem(key, value); } catch { /* Best-effort rollback. */ }
        }
        throw retryError;
      }
    }
  }

  /** @param {SyncRound | null} [round] @returns {Promise<string | null>} */
  async function remoteRevision(round = null) {
    if (verifySession && !await verifySession()) throw new Error(unavailable);
    if (round && !syncHeadsUnsupported && typeof client.rpc === 'function') {
      const { data, error, status } = await client.rpc('noticas_sync_heads');
      if (!error && data && typeof data === 'object' && 'workspace_revision' in data) {
        round.syncHeads = {
          sharedCategories: new Map((data.shared_categories ?? []).map((/** @type {Row} */ row) => [row.id, row])),
          sharedLists: new Map((data.shared_lists ?? []).map((/** @type {Row} */ row) => [row.id, row])),
        };
        return data.workspace_revision ?? null;
      }
      if (error) {
        if (error.code === '42883' || error.code === 'PGRST202') {
          syncHeadsUnsupported = true;
        } else {
          throw withStatus(error, status);
        }
      } else {
        syncHeadsUnsupported = true;
      }
    }
    const { data, error, status } = await table().select('revision').eq('user_id', owner).maybeSingle();
    if (error) throw withStatus(error, status);
    return data?.revision ?? null;
  }

  /** @param {string} revision */
  async function remoteWorkspace(revision) {
    const { data, error, status } = await table().select('revision,ciphertext').eq('user_id', owner).eq('revision', revision).maybeSingle();
    if (error) throw withStatus(error, status);
    return data;
  }

  // The app adds how to start Noticas again on this platform.
  function keyUnavailable() {
    if (keyFailures < KEY_READ_ATTEMPTS || Date.now() - keyFailingSince < KEY_READ_PATIENCE) {
      setStatus(online() ? 'Saved on this device' : unavailable, 'waiting');
    } else {
      setStatus(attention, 'reload', 'Noticas couldn’t open this device’s sync key. Your changes are saved on this device.', keyError);
    }
  }

  function needsPassword() {
    setStatus('Unlock sync', 'password', 'Sign out and sign in again to unlock encrypted sync on this device.');
  }

  // Another device saved the cloud workspace with a newer version of Noticas. This one neither reads it nor
  // uploads over it: it keeps working on its own copy, and the two are brought together once it is updated.
  function needsUpdate() {
    setStatus(update, 'update', `${NEWER_WORKSPACE_ERROR} Update Noticas on this device to sync again. Changes made here stay on this device until then.`);
  }

  // Returns { workspace, generation } for the cloud snapshot, or null.
  /** @param {string} revision */
  async function openCloud(revision, started = epoch) {
    const encrypted = await remoteWorkspace(revision);
    if (started !== epoch || stopped) return null;
    if (!encrypted) { wake(); return null; }
    try {
      const snapshot = await decryptWorkspaceSnapshot(/** @type {CryptoKey} */ (key), owner, encrypted);
      if (started !== epoch || stopped) return null;
      keyVerified = true;
      return snapshot;
    } catch (error) {
      if (started !== epoch || stopped) return null;
      if (error instanceof WorkspaceLimitError) {
        setStatus(attention, 'error', `Your lists saved online are more than this Noticas can open. ${error.message}`);
        return null;
      }
      // The key is fine; signing in again would not help.
      if (error instanceof NewerWorkspaceError) {
        newerCloud = revision;
        needsUpdate();
        return null;
      }
      key = null;
      keyRejected = true;
      keyVerified = false;
      needsPassword();
      return null;
    }
  }

  async function upload(started = epoch) {
    // Only called once the key has been read, for a record with changes waiting.
    const { workspace, revision } = record, pending = /** @type {string} */ (record.pending);
    const generation = (record.generation ?? 0) + 1;
    const payload = record.updatedAt ? { ...workspace, updatedAt: record.updatedAt } : workspace;
    const ciphertext = await encryptWorkspace(/** @type {CryptoKey} */ (key), owner, pending, payload, generation);
    if (!active(started)) return;
    // Remember the attempted revision so a lost response can be acknowledged on the next pull.
    if (!commit({ ...record, sent: pending })) return;
    const values = { revision: pending, ciphertext };
    const write = revision
      ? table().update(values).eq('user_id', owner).eq('revision', revision)
      : table().insert({ user_id: owner, ...values });
    const { data, error, status } = await write.select('revision').maybeSingle();
    if (error && (revision || error.code !== '23505')) throw withStatus(error, status);
    if (!active(started)) return;
    if (data?.revision === pending) {
      keyVerified = true;
      acknowledge(pending, workspace, generation);
    }
    else if (commit({ ...record, sent: null })) wake();
  }

  /** @param {string} revision @param {Workspace} workspace @param {number} generation */
  function acknowledge(revision, workspace, generation) {
    const pending = record.pending === revision ? null : record.pending;
    const base = pending ? { revision, workspace } : undefined;
    const previous = record.revision;
    const next = { ...record, revision, generation, sent: null, pending, base, keyVerified: true };
    delete next.startedBlank;
    if (!commit(next)) return;
    cloud = revision;
    try { uploaded({ revision, previous, workspace }); } catch { /* The workspace is saved either way. */ }
    if (record.pending) wake(700);
    else setStatus('Synced', 'synced');
  }

  // A merged result is uploaded later with a higher generation. Choosing an older cloud copy lowers it.
  /** @param {Workspace} workspace @param {string} revision @param {number} generation @param {Workspace} [merged] @param {(() => void) | null} [onMerged] @param {number | null} [updatedAt] */
  function apply(workspace, revision, generation, merged = undefined, onMerged = null, updatedAt = null) {
    const selectedId = record.workspace.selectedId;
    const base = merged ? { revision, workspace } : undefined;
    const pending = merged ? crypto.randomUUID() : null;
    workspace = merged ?? workspace;
    if (workspace.selectedId !== selectedId && workspace.categories.some(category => category.id === selectedId)) {
      const preferred = { ...workspace, selectedId };
      try { assertWorkspaceLimits(preferred); workspace = preferred; }
      catch (error) { if (!(error instanceof WorkspaceLimitError)) throw error; }
    }
    const nextUpdatedAt = merged ? Date.now() : (updatedAt ?? record.updatedAt);
    if (!commit({ workspace, revision, generation, pending, sent: null, base, keyVerified: true, ...(nextUpdatedAt ? { updatedAt: nextUpdatedAt } : {}) })) return false;
    conflict = null;
    onMerged?.();
    applyWorkspace(workspace);
    if (pending) {
      setStatus(unavailable, 'waiting');
      wake();
    } else setStatus('Synced', 'synced');
    return true;
  }

  /** @param {Caught} error */
  function report(error) {
    if (error instanceof WorkspaceLimitError || (error?.code === '23514' && error?.message?.includes('noticas_workspaces_ciphertext_size'))) {
      setStatus(attention, 'error', error instanceof WorkspaceLimitError ? error.message : WORKSPACE_SIZE_ERROR);
    } else if (!online() || isTransientError(error)) {
      setStatus(unavailable, 'waiting', 'Your saved workspace stays on this device. Noticas will retry when it can connect.');
    } else {
      setStatus(attention, 'error', 'Noticas could not access cloud sync. Try again or sign in again if your session has expired.');
    }
  }

  // `beforeMerge` may hand back the two sides changed, where what one of them holds now lives in another
  // container, and is told when they have been combined.
  /** @param {Workspace} base @param {Workspace} device @param {Workspace} cloud @param {Map<string, Choice>} [choices] */
  function combine(base, device, cloud, choices) {
    const sides = beforeMerge?.(base, device, cloud);
    const merge = mergeWorkspace(base, sides?.device ?? device, sides?.cloud ?? cloud, choices);
    const { workspace } = merge;
    return { ...merge, applyMerged: workspace ? () => sides?.merged?.(workspace) : null };
  }

  // What this device's changes and the cloud's are both measured from. A device that has never synced started from
  // the account's starter workspace, as did any other device that put a workspace in the cloud before it: one that
  // sent nothing yet, or sent it a moment too late, merges with what is there instead of asking which to keep.
  // A cloud workspace that began as something else merges too: it then reads as having removed the starter lists.
  const mergeBase = () => record.base?.workspace ?? (record.revision === null ? (record.startedBlank ? emptyState() : initialState(owner)) : null);

  /** @param {Workspace} workspace @param {string} revision @param {number} generation */
  function reviewCloud(workspace, revision, generation, updatedAt = /** @type {number | null} */ (null)) {
    // A snapshot older than one this device has seen must not be merged: newer tasks would look deleted.
    const older = generation < record.generation;
    // An upload that was sent and never answered may or may not be under the cloud's copy, and nothing tells which.
    // Merging from the base it was made on is right if it never arrived, and if it did, both sides hold what it
    // changed, which merges as the same change made twice. The cost: something it added and another device has
    // since deleted comes back.
    const base = mergeBase();
    const canMerge = !older && base;
    const merge = canMerge ? combine(base, record.workspace, workspace) : /** @type {Partial<ReturnType<typeof combine>>} */ ({});
    if (merge.workspace) return { workspace: merge.workspace, applyMerged: merge.applyMerged };
    conflict = {
      workspace, revision, generation, updatedAt, older, pending: record.pending, first: record.revision === null,
      issues: merge.issues, choices: new Map(), limit: merge.limit, complex: Boolean(canMerge && !merge.issues && !merge.limit),
    };
    setStatus(attention, 'conflict', mergeLimitDetail(merge.limit));
    return null;
  }

  // The other containers take their turn after the workspace. They open with keys the workspace key unlocks, so
  // they wait for it, and for a connection and a session, which the workspace's own check has confirmed when it ran.
  /** @param {boolean} sessionChecked */
  async function checkContainers(sessionChecked, round = /** @type {SyncRound} */ ({})) {
    if (!containers.size || stopped || !key || !online()) return;
    try {
      if (!sessionChecked && verifySession && !await verifySession()) return;
    } catch { return; }
    const context = { key, round };
    const list = [...containers.values()];
    const concurrency = 6;
    let next = 0;
    async function worker() {
      while (!stopped && next < list.length) {
        const container = list[next++];
        if (!containers.has(container.id)) continue;
        try { await container.check(context); } catch { /* One container never stops the others. */ }
      }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, list.length) }, worker));
  }

  async function run() {
    if (busy) { deferred = true; return; }
    const request = refreshRequest;
    refreshRequest = null;
    busy = true;
    const started = epoch;
    /** @type {SyncRound} */
    const round = {};
    let checked = false;
    try {
      if (!active(started) || conflict) return;
      if (!online()) {
        reached = false;
        setStatus(unavailable, 'waiting', 'You’re offline. Noticas will sync when you reconnect.');
        return;
      }
      // The board can show that it is checking when the cloud is slow to answer.
      checking(true);
      reached = false;
      const seenCloud = await remoteRevision(round);
      if (!active(started)) return;
      cloud = seenCloud;
      reached = true;
      lastCheckedAt = Date.now();
      checked = true;
      if (!cloud && record.revision) {
        setStatus(attention, 'error', 'The synced workspace is missing from the cloud. Export this device’s copy to keep it safe.');
        return;
      }
      // Wait for the cloud check so a new device does not seed an existing account.
      if (!cloud && raw === null) {
        const seeded = { ...record, workspace: initialState(owner) };
        delete seeded.startedBlank;
        if (!canApply() || !commit(seeded)) return;
        applyWorkspace(record.workspace);
      }
      if (!key && !keyRejected) {
        await loadKey();
        if (!active(started)) return;
      }
      if (!key) {
        if (keyFailures && !keyRejected) keyUnavailable();
        else needsPassword();
        return;
      }
      if (cloud && cloud === newerCloud) {
        needsUpdate();
        return;
      }
      if (cloud && cloud === record.sent) {
        delete round.syncHeads;
        const snapshot = await openCloud(cloud, started);
        if (snapshot && active(started)) acknowledge(cloud, snapshot.workspace, snapshot.generation);
      } else if (cloud === record.revision) {
        // Open the current snapshot to verify a remembered key or recover a missing merge base.
        if (cloud && (!keyVerified || (record.pending && !record.base))) {
          delete round.syncHeads;
          const snapshot = await openCloud(cloud, started);
          if (!snapshot || !active(started)) return;
          const next = { ...record, keyVerified: true };
          if (record.pending && !record.base) next.base = { revision: cloud, workspace: snapshot.workspace };
          if (snapshot.generation > record.generation) next.generation = snapshot.generation;
          if (!commit(next)) return;
        }
        if (record.pending) {
          delete round.syncHeads;
          // Held while a container has yet to take what this upload would remove; checked again once it has.
          if (canUpload()) await upload(started);
          else wake(1500);
        } else if (cloud) setStatus('Synced', 'synced');
        else if (saveWorkspace(record.workspace)) wake(); // Establish the first encrypted snapshot, even for an empty board.
      } else if (cloud) {
        delete round.syncHeads;
        if (!record.pending && !canApply()) return;
        const snapshot = await openCloud(cloud, started);
        if (!snapshot || !active(started)) return;
        const { workspace, generation, updatedAt } = snapshot;
        if (record.pending || generation < record.generation) {
          const merged = reviewCloud(workspace, cloud, generation, updatedAt);
          // A merge that comes out as the cloud's workspace leaves nothing to upload.
          if (merged?.workspace && canApply()) {
            apply(workspace, cloud, generation, sameContents(merged.workspace, workspace) ? undefined : merged.workspace, merged.applyMerged, updatedAt);
          }
        } else if (canApply()) apply(workspace, cloud, generation, undefined, null, updatedAt);
      }
    } catch (error) {
      if (!stopped && started === epoch) report(error);
    } finally {
      checking(false);
      if (started === epoch && checked && !stopped && !readOnly && !blocked && !conflict && cloud && cloud === record.revision && !record.pending && !record.sent
        && status.mode === 'synced') {
        try { settled(record.workspace); } catch { /* The workspace is synced either way. */ }
      }
      try { if (started === epoch) await checkContainers(checked, round); }
      finally {
        releaseSync();
        request?.finish();
      }
    }
  }

  /** @param {'device' | 'cloud'} choice @param {SyncConflict | null} expected */
  function resolve(choice, expected) {
    if (!conflict || conflict !== expected || conflict.pending !== record.pending || blocked || !current()) return false;
    try {
      // A copy with nothing waiting to upload is the revision it was synced at, so each one is kept under its own name.
      if (choice === 'cloud') archive('device', record.pending ?? record.revision ?? crypto.randomUUID(), record.workspace, 'conflict-cloud');
      else archive('cloud', conflict.revision, conflict.workspace, 'conflict-device');
    } catch {
      throw new Error('There is no space for the recovery copy. Download the backups below and free some site storage before continuing.');
    }
    if (choice === 'cloud') {
      if (!apply(conflict.workspace, conflict.revision, conflict.generation, undefined, null, conflict.updatedAt)) return false;
    } else {
      const { revision, workspace } = conflict;
      // The upload must be newer than both copies, or devices that saw the cloud's would take it for a restored backup.
      const generation = Math.max(record.generation, conflict.generation);
      const next = { ...record, revision, generation, sent: null, pending: crypto.randomUUID(), base: { revision, workspace } };
      delete next.startedBlank;
      if (!commit(next, { validated: true })) return false;
      setStatus(unavailable, 'waiting');
    }
    conflict = null;
    wake();
    return true;
  }

  /** @param {Map<string, Choice>} choices @param {SyncConflict | null} expected */
  function resolveMerge(choices, expected) {
    if (!conflict?.issues || conflict !== expected || conflict.pending !== record.pending || blocked || !current()) return false;
    const selections = new Map([...conflict.choices, ...choices]);
    // There are issues to choose on only where a merge from this base was tried, with changes waiting here.
    const base = /** @type {Workspace} */ (mergeBase()), pending = /** @type {string} */ (record.pending);
    const merge = combine(base, record.workspace, conflict.workspace, selections);
    if (!merge.workspace) {
      conflict = { ...conflict, issues: merge.issues, choices: selections, limit: merge.limit, complex: !merge.issues && !merge.limit };
      setStatus(attention, 'conflict', mergeLimitDetail(merge.limit));
      return 'review';
    }
    try {
      archive('device', pending, record.workspace, 'conflict-merge');
      archive('cloud', conflict.revision, conflict.workspace, 'conflict-merge');
    } catch {
      throw new Error('There is no space for the recovery copies. Download both versions and free some site storage before continuing.');
    }
    return apply(conflict.workspace, conflict.revision, Math.max(record.generation, conflict.generation), merge.workspace, merge.applyMerged);
  }

  /** @param {Map<string, Choice>} choices @param {SyncConflict | null} expected */
  function resolveDiffs(choices, expected) {
    if (!conflict || conflict.issues || conflict !== expected || conflict.pending !== record.pending || blocked || !current()) return false;
    const values = [...choices.values()];
    if (values.length && values.every(v => v === 'device')) return resolve('device', expected);
    if (values.length && values.every(v => v === 'cloud')) return resolve('cloud', expected);
    const merged = combineByChoice(record.workspace, conflict.workspace, choices);
    if (!merged.workspace) {
      if (merged.limit) {
        conflict = { ...conflict, limit: merged.limit };
        setStatus(attention, 'conflict', mergeLimitDetail(merged.limit));
        return 'review';
      }
      return false;
    }
    try {
      archive('device', record.pending ?? record.revision ?? crypto.randomUUID(), record.workspace, 'conflict-merge');
      archive('cloud', conflict.revision, conflict.workspace, 'conflict-merge');
    } catch {
      throw new Error('There is no space for the recovery copies. Download both versions and free some site storage before continuing.');
    }
    return apply(conflict.workspace, conflict.revision, Math.max(record.generation, conflict.generation), merged.workspace);
  }

  /** @returns {RecoveryCopy[]} */
  function recoveries() {
    const now = Date.now();
    pruneExpiredRecoveries(now);
    return storageKeysWithPrefix(recoveryPrefix).flatMap(id => {
      try {
        const copy = JSON.parse(storage.getItem(id) ?? 'null');
        if (typeof copy?.backup !== 'string' || isExpiredRecovery(copy.savedAt, now)) return [];
        return [{ id, ...copy }];
      }
      catch { return []; }
    }).sort((a, b) => b.savedAt - a.savedAt);
  }

  return {
    get workspace() { return record.workspace; },
    /** The cloud's workspace that the changes waiting to upload started from, or null when nothing waits or it isn't known. */
    get pendingBase() { return record.pending ? record.base?.workspace ?? null : null; },
    get hasWorkspace() { return hasWorkspace; },
    // Whether anything waits to be uploaded, in the workspace or in a container attached to it.
    get hasPendingChanges() { return Boolean(record.pending) || [...containers.values()].some(container => container.hasPendingChanges); },
    // The cloud revision this device's workspace matches, or null while it has changes to upload.
    get syncedRevision() { return record.pending || readOnly ? null : record.revision; },
    // Whether this device's workspace is the one the cloud holds, as the last check found it: nothing waits to
    // upload, and nothing newer waits to be taken in, as one does while the app can't apply it.
    get inStep() { return reached && !record.pending && !readOnly && Boolean(record.revision) && cloud === record.revision; },
    get lastCheckedAt() { return lastCheckedAt; },
    get updatedAt() { return record.updatedAt ?? null; },
    get status() { return status; },
    get error() { return error; },
    get readOnly() { return readOnly; },
    get conflict() { return conflict; },
    storageKey, saveWorkspace, resolve, resolveMerge, resolveDiffs, recoveries, refresh, wake, stale, adopt,
    /** @param {string} id */
    removeRecovery(id) { if (id.startsWith(recoveryPrefix)) storage.removeItem(id); },
    /**
     * Keeps a copy of a shared list among this device's recovery copies, as a workspace that holds only that list.
     * `sharedId` names the shared list it was made of, if any. Returns false when the device has no room for it.
     * @param {string} id
     * @param {string} name
     * @param {Workspace} workspace
     * @param {string} [sharedId]
     */
    keepListRecovery(id, name, workspace, sharedId) {
      const storageId = `${recoveryPrefix}list.${id}`;
      try {
        pruneExpiredRecoveries();
        const from = typeof sharedId === 'string' ? { sharedId } : {};
        storage.setItem(storageId, JSON.stringify({ side: 'list', name, savedAt: Date.now(), ...from, backup: serializeBackup(workspace) }));
        return true;
      } catch { return false; }
    },
    /**
     * A small note kept beside the workspace on this device, for a change that spans the workspace and a container
     * and is not finished yet. `null` removes it. Returns false when the device has no room for it.
     * @param {string} name
     * @param {unknown} value
     */
    writeNote(name, value) {
      try {
        if (value === null) storage.removeItem(`${storageKey}.${name}`);
        else storage.setItem(`${storageKey}.${name}`, JSON.stringify(value));
        return true;
      } catch { return false; }
    },
    /** @param {string} name @returns {Untrusted} */
    readNote(name) {
      try { return JSON.parse(storage.getItem(`${storageKey}.${name}`) ?? 'null'); } catch { return null; }
    },
    /**
     * Adds a container to every round from the next one on. One with the same ID is replaced.
     * @param {SyncContainer} container
     */
    attach(container) {
      containers.set(container.id, container);
      wake();
    },
    /** Takes a container out of the rounds and stops it. @param {string} id */
    detach(id) {
      const container = containers.get(id);
      containers.delete(id);
      try { container?.stop?.(); } catch { /* It is gone either way. */ }
    },
    /** The attached container with this ID, if any. @param {string} id */
    container: id => containers.get(id),
    stop() {
      stopped = true;
      for (const container of containers.values()) {
        try { container.stop?.(); } catch { /* The rest still stop. */ }
      }
      clearTimeout(timer);
      refreshRequest?.finish();
      refreshRequest = null;
    },
    async start() {
      // Local edits and exports remain available while the key can't be read.
      await loadKey();
      wake();
    },
  };
}
