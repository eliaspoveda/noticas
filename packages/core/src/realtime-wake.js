// Lightweight Supabase Realtime listener that wakes the sync engine as soon as another device
// saves a workspace, shared category, or shared list. All E2E encryption and merge logic stay in
// sync.js; Realtime is strictly a wake-up signal.

/**
 * @param {{
 *   client: any,
 *   owner: string,
 *   wake: (delay?: number) => void,
 *   syncedRevision: () => string | null,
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
  isHidden = () => false,
  onConnectedChange = () => {},
  debounceMs = 150,
}) {
  /** @type {any} */
  let channel = null;
  let connected = false;
  let stopped = false;

  function setConnected(next) {
    if (connected === next) return;
    connected = next;
    try { onConnectedChange(connected); } catch { /* Best-effort callback. */ }
  }

  function handleChange(table, payload) {
    if (stopped || isHidden()) return;
    const rev = payload?.new?.revision;
    // Ignore echo of our own just-uploaded workspace revision.
    if (table === 'noticas_workspaces' && rev && rev === syncedRevision()) return;
    wake(debounceMs);
  }

  function connect() {
    if (stopped || channel || isHidden() || typeof client?.channel !== 'function') return;
    const next = client.channel(`noticas-sync-${owner}`)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'noticas_workspaces',
        filter: `user_id=eq.${owner}`,
      }, payload => handleChange('noticas_workspaces', payload))
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'noticas_shared_categories',
      }, payload => handleChange('noticas_shared_categories', payload))
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'noticas_shared_lists',
      }, payload => handleChange('noticas_shared_lists', payload));
    channel = next;
    next.subscribe(status => {
      if (channel !== next || stopped) return;
      setConnected(status === 'SUBSCRIBED');
    });
  }

  function disconnect() {
    const active = channel;
    channel = null;
    setConnected(false);
    if (!active) return;
    try {
      if (typeof client?.removeChannel === 'function') void client.removeChannel(active);
      else if (typeof active.unsubscribe === 'function') void active.unsubscribe();
      const remaining = typeof client?.getChannels === 'function' ? client.getChannels().length : 0;
      if (remaining === 0 && typeof client?.realtime?.disconnect === 'function') {
        void client.realtime.disconnect();
      }
    } catch { /* Closing a channel is best-effort. */ }
  }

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
