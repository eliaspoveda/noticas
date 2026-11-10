import { emptyState } from './model.js';
import { load, save, normalizeWorkspace, serializeBackup, STORAGE_CONFLICT } from './storage.js';
import {
  deviceKey, encryptWorkspace, decryptWorkspace, importRecoveryKey,
  openPairingKey, prepareDeviceKey, sealPairingKey, unwrapDeviceKey,
} from './workspace-crypto.js';

const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const unavailable = 'Waiting to sync';
const attention = 'Sync needs attention';

export function createSync({ storage, owner, client, applyWorkspace, canApply, changed }) {
  const legacyKey = `noticas.account.${owner}.v1`;
  const storageKey = `noticas.account.${owner}.sync.v1`;
  const recoveryPrefix = `${storageKey}.recovery.`;
  let legacy, raw, record, error = '', readOnly = false, blocked = false;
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
      record = JSON.parse(raw);
      for (const field of ['revision', 'pending', 'sent']) {
        if (record[field] !== null && (typeof record[field] !== 'string' || !uuid.test(record[field]))) throw new Error();
      }
      record.workspace = normalizeWorkspace(record.workspace);
    }
  } catch {
    error = 'Saved data could not be read. Your workspace has been left in browser storage.';
    readOnly = true;
    record = { workspace: emptyState(), revision: null, pending: null, sent: null };
  }

  let key, cloud, conflict, timer, keyVerified = false, busy = false, deferred = false, stopped = false;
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
    blocked = false;
    error = '';
    return true;
  }

  function wake(delay = 0) {
    clearTimeout(timer);
    if (!stopped) timer = setTimeout(run, delay);
  }

  function saveWorkspace(workspace, preferenceOnly = false) {
    const pending = preferenceOnly ? record.pending : crypto.randomUUID();
    if (!commit({ ...record, workspace, pending })) return false;
    if (!preferenceOnly) {
      if (!conflict && key) setStatus(navigator.onLine ? 'Saved on this device' : unavailable, 'waiting');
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
    const { data, error } = await table().select('revision').eq('user_id', owner).maybeSingle();
    if (error) throw error;
    return data?.revision ?? null;
  }

  async function remoteWorkspace(revision) {
    const { data, error } = await table().select('revision,ciphertext').eq('user_id', owner).eq('revision', revision).maybeSingle();
    if (error) throw error;
    return data;
  }

  async function openCloud(revision) {
    const encrypted = await remoteWorkspace(revision);
    if (!encrypted) { wake(); return null; }
    try {
      const workspace = await decryptWorkspace(key, owner, encrypted);
      keyVerified = true;
      return workspace;
    } catch {
      key = null;
      keyVerified = false;
      setStatus('Unlock sync', 'unlock', 'Enter the recovery key for this cloud workspace.');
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
      acknowledge(pending);
    }
    else wake();
  }

  function acknowledge(revision) {
    if (!commit({ ...record, revision, sent: null, pending: record.pending === revision ? null : record.pending })) return;
    cloud = revision;
    if (record.pending) wake(700);
    else setStatus('Synced', 'synced');
  }

  function apply(workspace, revision) {
    const selectedId = record.workspace.selectedId;
    if (workspace.categories.some(category => category.id === selectedId)) workspace = { ...workspace, selectedId };
    if (!commit({ workspace, revision, pending: null, sent: null })) return false;
    applyWorkspace(workspace);
    setStatus('Synced', 'synced');
    return true;
  }

  function report(error) {
    if (!navigator.onLine || (!error.code && !error.status) || error.status >= 500) {
      setStatus(unavailable, 'waiting', 'Your saved workspace stays on this device. Noticas will retry when it can connect.');
    } else {
      setStatus(attention, 'error', 'Noticas could not access cloud sync. Try again or sign in again if your session has expired.');
    }
  }

  async function run() {
    if (busy) { deferred = true; return; }
    if (blocked || !current() || conflict) return;
    if (!navigator.onLine) {
      setStatus(unavailable, 'waiting', 'You’re offline. Noticas will sync when you reconnect.');
      return;
    }
    busy = true;
    try {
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
        setStatus(cloud ? 'Unlock sync' : 'Set up sync', cloud ? 'unlock' : 'setup',
          cloud ? '' : 'Your workspace is saved on this device.');
        return;
      }
      // A remembered key must open the current snapshot before it can update that snapshot.
      if (cloud && !keyVerified && (cloud === record.revision || cloud === record.sent)) {
        if (!await openCloud(cloud) || blocked || !current()) return;
      }
      if (cloud && cloud === record.sent) acknowledge(cloud);
      else if (cloud === record.revision) {
        if (record.pending) await upload();
        else if (cloud) setStatus('Synced', 'synced');
        else if (saveWorkspace(record.workspace)) wake(); // Establish the first encrypted snapshot, even for an empty board.
      } else if (cloud) {
        if (!record.pending && !canApply()) return;
        const workspace = await openCloud(cloud);
        if (!workspace || blocked || !current()) return;
        if (record.pending) {
          conflict = { workspace, revision: cloud, first: record.revision === null };
          setStatus(attention, 'conflict');
        } else if (canApply()) apply(workspace, cloud);
      }
    } catch (error) {
      if (!stopped) report(error);
    } finally {
      busy = false;
      if (deferred) { deferred = false; wake(); }
    }
  }

  async function verifyKey(candidate, revision) {
    const encrypted = revision && await remoteWorkspace(revision);
    if (!encrypted) throw new Error('The cloud workspace changed. Try again.');
    try { await decryptWorkspace(candidate, owner, encrypted); }
    catch { throw new Error('This key could not unlock the cloud workspace.'); }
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
      busy = false;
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
    if (conflict !== expected || blocked || !current()) return false;
    try {
      if (choice === 'cloud') archive('device', record.pending, record.workspace);
      else archive('cloud', conflict.revision, conflict.workspace);
    } catch {
      throw new Error('There is no space for the recovery copy. Download the backups below and free some site storage before continuing.');
    }
    if (choice === 'cloud') {
      if (!apply(conflict.workspace, conflict.revision)) return false;
    } else {
      if (!commit({ ...record, revision: conflict.revision, sent: null })) return false;
      setStatus(unavailable, 'waiting');
    }
    conflict = null;
    wake();
    return true;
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
    get status() { return status; },
    get error() { return error; },
    get readOnly() { return readOnly; },
    get conflict() { return conflict; },
    storageKey, legacyKey, saveWorkspace, resolve, recoveries, wake, stale,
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
    stop() { stopped = true; clearTimeout(timer); },
    async start() {
      try { key = await deviceKey(owner); } catch { /* Local edits and exports remain available. */ }
      wake();
    },
  };
}
