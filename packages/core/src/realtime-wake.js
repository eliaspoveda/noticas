// Lightweight Supabase Realtime listener that wakes the sync engine as soon as another device
// saves a workspace, shared category, or shared list. All E2E encryption and merge logic stay in
// sync.js; Realtime is strictly a wake-up signal.

/** @import { Row } from './shared-lists/state.js' */

/**
 * @param {{
 *   client: import('./supabase.js').SupabaseClient,
 *   owner: string,
 *   wake: (delay?: number) => void,
 *   syncedRevision: () => string | null,
 *   syncedSharedRevision?: (table: string, id: string) => string | null,
 *   isHidden?: () => boolean,
 *   onConnectedChange?: (connected: boolean) => void,
 *   debounceMs?: number,
 * }} options
 */
export function createRealtimeWake({
  client,
  owner,
  wake,
  syncedRevision,
  syncedSharedRevision = () => null,
  isHidden = () => false,
  onConnectedChange = () => {},
  debounceMs = 150,
}) {
  /** @type {import('./supabase.js').RealtimeChannel | null} */
  let channel = null;
  let connected = false;
  let stopped = false;
  /** @type {Promise<unknown>} */
  let closing = Promise.resolve();
  let connectSeq = 0;

  /** @param {boolean} next */
  function setConnected(next) {
    if (connected === next) return;
    connected = next;
    try { onConnectedChange(connected); } catch { /* Best-effort callback. */ }
  }

  /** @param {string} table @param {{ eventType?: string, new?: Row }} payload */
  function handleChange(table, payload) {
    if (stopped || isHidden()) return;
    const rev = payload?.new?.revision;
    // Ignore echo of our own just-uploaded workspace revision.
    if (table === 'noticas_workspaces' && rev && rev === syncedRevision()) return;
    // Ignore echo of our own just-uploaded shared category or shared list revision.
    // Still wake on hard deletes, rotation_due flags, or soft-deletes since those can happen without bumping revision.
    if ((table === 'noticas_shared_lists' || table === 'noticas_shared_categories') && rev) {
      const id = payload?.new?.id;
      const metadataChanged = payload?.eventType === 'DELETE'
        || payload?.new?.rotation_due === true
        || (table === 'noticas_shared_lists' && payload?.new?.deleted_at != null);
      if (id && !metadataChanged && rev === syncedSharedRevision(table, id)) return;
    }
    wake(debounceMs);
  }

  function openChannel() {
    if (stopped || channel || isHidden() || typeof client?.channel !== 'function') return;
    const next = client.channel(`noticas-sync-${owner}`)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'noticas_workspaces',
        filter: `user_id=eq.${owner}`,
        select: ['user_id', 'revision'],
      }, payload => handleChange('noticas_workspaces', payload))
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'noticas_shared_categories',
        select: ['id', 'revision', 'rotation_due'],
      }, payload => handleChange('noticas_shared_categories', payload))
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'noticas_shared_lists',
        select: ['id', 'revision', 'rotation_due', 'deleted_at'],
      }, payload => handleChange('noticas_shared_lists', payload));
    channel = next;
    next.subscribe((/** @type {string} */ status) => {
      if (channel !== next || stopped) return;
      setConnected(status === 'SUBSCRIBED');
    });
  }

  function connect() {
    if (stopped || channel || isHidden() || typeof client?.channel !== 'function') return;
    const seq = ++connectSeq;
    if (!inFlightDisconnect) {
      openChannel();
      return;
    }
    void closing.then(() => {
      if (seq !== connectSeq) return;
      openChannel();
    });
  }

  let inFlightDisconnect = false;
  function maybeDisconnectSocket() {
    if (channel || (!stopped && !isHidden())) return;
    try {
      const remaining = typeof client?.getChannels === 'function' ? client.getChannels().length : 0;
      if (remaining === 0 && typeof client?.realtime?.disconnect === 'function') {
        const result = client.realtime.disconnect();
        if (result && typeof result.then === 'function') return result.catch(() => {});
      }
    } catch { /* Closing a socket is best-effort. */ }
  }

  function disconnect() {
    connectSeq += 1;
    const active = channel;
    channel = null;
    setConnected(false);
    if (!active) return;
    let removeResult;
    try {
      if (typeof client?.removeChannel === 'function') removeResult = client.removeChannel(active);
      else if (typeof active.unsubscribe === 'function') removeResult = active.unsubscribe();
    } catch { /* Closing a channel is best-effort. */ }
    if (removeResult && typeof removeResult.then === 'function') {
      inFlightDisconnect = true;
      const next = closing
        .then(() => removeResult)
        .catch(() => {})
        .then(maybeDisconnectSocket)
        .finally(() => { if (closing === next) inFlightDisconnect = false; });
      closing = next;
    } else if (!inFlightDisconnect) {
      maybeDisconnectSocket();
    }
  }

  /** @param {boolean} visible */
  function setVisible(visible) {
    if (stopped) return;
    if (visible) connect();
    else disconnect();
  }

  function stop() {
    stopped = true;
    disconnect();
  }

  return {
    get connected() { return connected; },
    start: () => { if (!isHidden()) connect(); },
    setVisible,
    stop,
  };
}
