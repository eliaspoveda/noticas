import { assertWorkspaceLimits, emptyState } from './model.js';
import { load, save, normalizeWorkspace, serializeBackup, STORAGE_CONFLICT, workspaceStorageKeys } from './storage.js';
import { MAX_WORKSPACE_BYTES, WORKSPACE_SIZE_ERROR, WorkspaceLimitError } from './workspace-backup.js';
import { mergeWorkspace } from './workspace-merge.js';
import {
  deviceKey, encryptWorkspace, decryptWorkspace, importRecoveryKey,
  openPairingKey, prepareDeviceKey, sealPairingKey, unwrapDeviceKey,
} from './workspace-crypto.js';

const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const unavailable = 'Waiting to sync';
const attention = 'Sync needs attention';
const MAX_SYNC_RECORD_LENGTH = MAX_WORKSPACE_BYTES * 2 + 1024;
const mergeLimitDetail = message => message ? `The combined workspace exceeds a limit. ${message}` : '';

export function createSync({ storage, owner, client, verifySession, passwordSync, applyWorkspace, canApply, changed }) {
  const { legacyKey, storageKey } = workspaceStorageKeys(owner);
  const recoveryPrefix = `${storageKey}.recovery.`;
  let legacy, raw, record, error = '', readOnly = false, blocked = false;
  let hasWorkspace = false;
  try {
    raw = storage.getItem(storageKey);
    if (raw === null) {
      legacy = load(storage, legacyKey);
      if (legacy.readOnly) throw new Error();
      record = {
        workspace: legacy.fresh ? emptyState() : legacy.state,
        revision: null, pending: legacy.fresh ? null : crypto.randomUUID(), sent: null,
      };
    } else {
      if (raw.length > MAX_SYNC_RECORD_LENGTH) throw new WorkspaceLimitError(WORKSPACE_SIZE_ERROR);
      record = JSON.parse(raw);
      for (const field of ['revision', 'pending', 'sent']) {
        if (record[field] !== null && (typeof record[field] !== 'string' || !uuid.test(record[field]))) throw new Error();
      }
      record.workspace = normalizeWorkspace(record.workspace);
      if (record.base?.revision && record.base.revision === record.revision) {
        try { record.base.workspace = normalizeWorkspace(record.base.workspace); }
        catch { delete record.base; }
      } else delete record.base;
    }
    hasWorkspace = raw !== null || !legacy.fresh;
  } catch (failure) {
    error = failure instanceof WorkspaceLimitError
      ? `${failure.message} Your saved data is still in browser storage.`
      : 'Saved data could not be read. Your workspace has been left in browser storage.';
    readOnly = true;
    record = { workspace: emptyState(), revision: null, pending: null, sent: null };
  }

  let key, cloud, conflict, timer, refreshRequest, keyVerified = false, busy = false, deferred = false, stopped = false;
  let status = error ? { label: attention, mode: 'error', detail: error }
    : { label: 'Saved on this device', mode: 'waiting' };
  const table = () => client.from('noticas_workspaces');
  const setStatus = (label, mode, detail = '') => {
    status = { label, mode, detail };
    changed();
  };

  function stale() {
    readOnly = true;
    error = STORAGE_CONFLICT;
    setStatus(attention, 'error', error);
  }

  function current() {
    if (stopped || readOnly) return false;
    try {
      if (storage.getItem(storageKey) === raw && (raw !== null || storage.getItem(legacyKey) === legacy.raw)) return true;
    } catch {
      error = 'Browser storage is unavailable. Keep this tab open and try saving again.';
      blocked = true;
      setStatus(attention, 'error', error);
      return false;
    }
    stale();
    return false;
  }

  function commit(next) {
    if (!current()) return false;
    const result = save(storage, next, raw, storageKey);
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
    if (stopped) return Promise.resolve(false);
    if (refreshRequest) return refreshRequest.promise;
    let resolve;
    const promise = new Promise(finish => { resolve = finish; });
    refreshRequest = { promise, resolve };
    wake();
    return promise;
  }

  function releaseSync() {
    busy = false;
    if (deferred) { deferred = false; wake(); }
  }

  function saveWorkspace(workspace, preferenceOnly = false) {
    assertWorkspaceLimits(workspace);
    const pending = preferenceOnly ? record.pending : crypto.randomUUID();
    const base = !preferenceOnly && record.revision && !record.pending
      ? { revision: record.revision, workspace: record.workspace } : record.base;
    if (!commit({ ...record, workspace, pending, base })) return false;
    if (!preferenceOnly) {
      if (conflict && !reviewCloud(conflict.workspace, conflict.revision)) return true;
      conflict = null;
      if (key) setStatus(navigator.onLine ? 'Saved on this device' : unavailable, 'waiting');
      wake(700);
    }
    return true;
  }

  function archive(side, id, workspace) {
    const storageId = `${recoveryPrefix}${side}.${id}`;
    if (storage.getItem(storageId) === null) {
      storage.setItem(storageId, JSON.stringify({ side, savedAt: Date.now(), backup: serializeBackup(workspace) }));
    }
  }

  async function remoteRevision() {
    if (verifySession && !await verifySession()) throw new Error(unavailable);
    const { data, error } = await table().select('revision').eq('user_id', owner).maybeSingle();
    if (error) throw error;
    return data?.revision ?? null;
  }

  async function remoteWorkspace(revision) {
    const { data, error } = await table().select('revision,ciphertext').eq('user_id', owner).eq('revision', revision).maybeSingle();
    if (error) throw error;
    return data;
  }

  function needsPassword() {
    setStatus('Unlock sync', 'password', 'Sign out and sign in again to unlock encrypted sync on this device.');
  }

  async function openCloud(revision) {
    const encrypted = await remoteWorkspace(revision);
    if (!encrypted) { wake(); return null; }
    try {
      const workspace = await decryptWorkspace(key, owner, encrypted);
      keyVerified = true;
      return workspace;
    } catch (error) {
      if (error instanceof WorkspaceLimitError) {
        setStatus(attention, 'error', `The cloud workspace exceeds a limit. ${error.message}`);
        return null;
      }
      key = null;
      keyVerified = false;
      if (passwordSync) needsPassword();
      else setStatus('Unlock sync', 'unlock', 'Enter the recovery key for this cloud workspace.');
      return null;
    }
  }

  async function upload() {
    const { workspace, revision, pending } = record;
    const ciphertext = await encryptWorkspace(key, owner, pending, workspace);
    if (blocked || !current()) return;
    // Remember the attempted revision so a lost response can be acknowledged on the next pull.
    if (!commit({ ...record, sent: pending })) return;
    const values = { revision: pending, ciphertext };
    const write = revision
      ? table().update(values).eq('user_id', owner).eq('revision', revision)
      : table().insert({ user_id: owner, ...values });
    const { data, error } = await write.select('revision').maybeSingle();
    if (error && (revision || error.code !== '23505')) throw error;
    if (blocked || !current()) return;
    if (data?.revision === pending) {
      keyVerified = true;
      acknowledge(pending, workspace);
    }
    else if (commit({ ...record, sent: null })) wake();
  }

  function acknowledge(revision, workspace) {
    const pending = record.pending === revision ? null : record.pending;
    const base = pending ? { revision, workspace } : undefined;
    if (!commit({ ...record, revision, sent: null, pending, base })) return;
    cloud = revision;
    if (record.pending) wake(700);
    else setStatus('Synced', 'synced');
  }

  function apply(workspace, revision, merged) {
    const selectedId = record.workspace.selectedId;
    const base = merged ? { revision, workspace } : undefined;
    const pending = merged ? crypto.randomUUID() : null;
    workspace = merged ?? workspace;
    if (workspace.selectedId !== selectedId && workspace.categories.some(category => category.id === selectedId)) {
      const preferred = { ...workspace, selectedId };
      try { assertWorkspaceLimits(preferred); workspace = preferred; }
      catch (error) { if (!(error instanceof WorkspaceLimitError)) throw error; }
    }
    if (!commit({ workspace, revision, pending, sent: null, base })) return false;
    conflict = null;
    applyWorkspace(workspace);
    if (pending) {
      setStatus(unavailable, 'waiting');
      wake();
    } else setStatus('Synced', 'synced');
    return true;
  }

  function report(error) {
    if (error instanceof WorkspaceLimitError || (error.code === '23514' && error.message?.includes('noticas_workspaces_ciphertext_size'))) {
      setStatus(attention, 'error', error instanceof WorkspaceLimitError ? error.message : WORKSPACE_SIZE_ERROR);
    } else if (!navigator.onLine || (!error.code && !error.status) || error.status >= 500) {
      setStatus(unavailable, 'waiting', 'Your saved workspace stays on this device. Noticas will retry when it can connect.');
    } else {
      setStatus(attention, 'error', 'Noticas could not access cloud sync. Try again or sign in again if your session has expired.');
    }
  }

  function reviewCloud(workspace, revision) {
    // An interrupted write may have reached the cloud before a later revision replaced it.
    const canMerge = record.base && !record.sent;
    const merge = canMerge ? mergeWorkspace(record.base.workspace, record.workspace, workspace) : {};
    if (merge.workspace) return merge.workspace;
    conflict = {
      workspace, revision, pending: record.pending, first: record.revision === null,
      issues: merge.issues, choices: new Map(), limit: merge.limit, complex: Boolean(canMerge && !merge.issues && !merge.limit),
    };
    setStatus(attention, 'conflict', mergeLimitDetail(merge.limit));
    return null;
  }

  async function run() {
    if (busy) { deferred = true; return; }
    // A pull during this run is handled by the next check, which will see the latest cloud revision.
    const request = refreshRequest;
    refreshRequest = null;
    let applied = false;
    busy = true;
    try {
      if (blocked || !current() || conflict) return;
      if (!navigator.onLine) {
        setStatus(unavailable, 'waiting', 'You’re offline. Noticas will sync when you reconnect.');
        return;
      }
      cloud = await remoteRevision();
      if (blocked || !current()) return;
      if (!cloud && record.revision) {
        setStatus(attention, 'error', 'The synced workspace is missing from the cloud. Export this device’s copy to keep it safe.');
        return;
      }
      // Wait for the cloud check so a new device does not seed an existing account.
      if (!cloud && raw === null && legacy.fresh) {
        if (!canApply() || !commit({ ...record, workspace: legacy.state })) return;
        applyWorkspace(record.workspace);
      }
      if (!key) {
        if (passwordSync) needsPassword();
        else setStatus(cloud ? 'Unlock sync' : 'Set up sync', cloud ? 'unlock' : 'setup');
        return;
      }
      if (cloud && cloud === record.sent) {
        const workspace = await openCloud(cloud);
        if (workspace && !blocked && current()) acknowledge(cloud, workspace);
      } else if (cloud === record.revision) {
        // Open the current snapshot to verify a remembered key or seed a legacy pending edit's base.
        if (cloud && (!keyVerified || (record.pending && !record.base))) {
          const workspace = await openCloud(cloud);
          if (!workspace || blocked || !current()) return;
          if (record.pending && !record.base && !commit({ ...record, base: { revision: cloud, workspace } })) return;
        }
        if (record.pending) await upload();
        else if (cloud) setStatus('Synced', 'synced');
        else if (saveWorkspace(record.workspace)) wake(); // Establish the first encrypted snapshot, even for an empty board.
      } else if (cloud) {
        if (!record.pending && !canApply()) return;
        const workspace = await openCloud(cloud);
        if (!workspace || blocked || !current()) return;
        if (record.pending) {
          const merged = reviewCloud(workspace, cloud);
          if (merged && canApply()) applied = apply(workspace, cloud, merged);
        } else if (canApply()) applied = apply(workspace, cloud);
      }
    } catch (error) {
      if (!stopped) report(error);
    } finally {
      request?.resolve(!stopped && !blocked && !readOnly && (applied || (status.mode === 'synced' && cloud === record.revision)));
      releaseSync();
    }
  }

  async function verifyKey(candidate, revision) {
    const encrypted = revision && await remoteWorkspace(revision);
    if (!encrypted) throw new Error('The cloud workspace changed. Try again.');
    try { await decryptWorkspace(candidate, owner, encrypted); }
    catch (error) {
      if (error instanceof WorkspaceLimitError) throw error;
      throw new Error('This key could not unlock the cloud workspace.');
    }
  }

  async function unlockKey(getCandidate, { creating = false, signal } = {}) {
    if (busy || !current()) throw new Error('Sync is busy. Try again in a moment.');
    busy = true;
    try {
      const candidate = await getCandidate();
      const revision = await remoteRevision().catch(() => { throw new Error('Connect to the internet and try again.'); });
      if (creating && revision) {
        cloud = revision;
        setStatus('Unlock sync', 'unlock');
        throw new Error('Another device set up sync first. Close this dialog and enter its recovery key.');
      }
      if (!creating) await verifyKey(candidate, revision);
      const { localKey, pairing } = await prepareDeviceKey(candidate);
      signal?.throwIfAborted();
      if (!current()) throw new Error(error || 'Sign in again to continue.');
      try { await deviceKey(owner, localKey, pairing); }
      catch { throw new Error('This browser could not remember the recovery key. Check its site storage settings.'); }
      key = localKey;
      keyVerified = !creating;
      cloud = revision;
      wake();
    } finally {
      releaseSync();
    }
  }

  async function pairingAnswer(request, recoveryKey, signal) {
    let candidate;
    if (recoveryKey) {
      candidate = await importRecoveryKey(recoveryKey, true);
      await unlockKey(() => candidate, { signal });
    } else {
      const saved = await deviceKey(`${owner}.pairing`);
      if (!saved) throw new Error('Enter your recovery key to enable pairing on this browser.');
      candidate = await unwrapDeviceKey(saved);
      await verifyKey(candidate, await remoteRevision());
    }
    signal.throwIfAborted();
    return sealPairingKey(candidate, owner, request);
  }

  function resolve(choice, expected) {
    if (!conflict || conflict !== expected || conflict.pending !== record.pending || blocked || !current()) return false;
    try {
      if (choice === 'cloud') archive('device', record.pending, record.workspace);
      else archive('cloud', conflict.revision, conflict.workspace);
    } catch {
      throw new Error('There is no space for the recovery copy. Download the backups below and free some site storage before continuing.');
    }
    if (choice === 'cloud') {
      if (!apply(conflict.workspace, conflict.revision)) return false;
    } else {
      const { revision, workspace } = conflict;
      if (!commit({ ...record, revision, sent: null, pending: crypto.randomUUID(), base: { revision, workspace } })) return false;
      setStatus(unavailable, 'waiting');
    }
    conflict = null;
    wake();
    return true;
  }

  function resolveMerge(choices, expected) {
    if (!conflict?.issues || conflict !== expected || conflict.pending !== record.pending || blocked || !current()) return false;
    const selections = new Map([...conflict.choices, ...choices]);
    const merge = mergeWorkspace(record.base.workspace, record.workspace, conflict.workspace, selections);
    if (!merge.workspace) {
      conflict = { ...conflict, issues: merge.issues, choices: selections, limit: merge.limit, complex: !merge.issues && !merge.limit };
      setStatus(attention, 'conflict', mergeLimitDetail(merge.limit));
      return 'review';
    }
    try {
      archive('device', record.pending, record.workspace);
      archive('cloud', conflict.revision, conflict.workspace);
    } catch {
      throw new Error('There is no space for the recovery copies. Download both versions and free some site storage before continuing.');
    }
    return apply(conflict.workspace, conflict.revision, merge.workspace);
  }

  function recoveries() {
    return Object.keys(storage).filter(id => id.startsWith(recoveryPrefix)).flatMap(id => {
      try {
        const copy = JSON.parse(storage.getItem(id));
        return typeof copy?.backup === 'string' ? [{ id, ...copy }] : [];
      }
      catch { return []; }
    }).sort((a, b) => b.savedAt - a.savedAt);
  }

  return {
    get workspace() { return record.workspace; },
    get hasWorkspace() { return hasWorkspace; },
    get hasPendingChanges() { return Boolean(record.pending); },
    get status() { return status; },
    get error() { return error; },
    get readOnly() { return readOnly; },
    get conflict() { return conflict; },
    storageKey, legacyKey, saveWorkspace, resolve, resolveMerge, recoveries, refresh, wake, stale,
    unlock(recoveryKey, creating) {
      return unlockKey(() => importRecoveryKey(recoveryKey, true), { creating });
    },
    async acceptPairing(request, envelope, signal) {
      if (busy) return false;
      await unlockKey(() => openPairingKey(envelope, owner, request), { signal });
      return true;
    },
    async canApprovePairing() { return Boolean(await deviceKey(`${owner}.pairing`)); },
    pairingAnswer,
    removeRecovery(id) { if (id.startsWith(recoveryPrefix)) storage.removeItem(id); },
    stop() {
      stopped = true;
      clearTimeout(timer);
      refreshRequest?.resolve(false);
      refreshRequest = null;
    },
    async start() {
      try { key = await deviceKey(owner); } catch { /* Local edits and exports remain available. */ }
      wake();
    },
  };
}
