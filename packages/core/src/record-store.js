// Where a device keeps the records of its containers beside the workspace, such as its shared lists. The
// workspace's own record stays in browser storage, which is too small for more: it is capped near 5 MB, and the
// workspace record alone can use 2 MiB. So these records go to a larger store behind this one interface:
// IndexedDB in the apps (packages/board/src/record-store.js), files in the command line (apps/cli/src/files.js),
// and memory here, for tests and for a device without either.
//
// Every saved record has a stamp, and a save names the stamp it started from. When another tab has saved in
// between, the stamps differ and nothing is written: the caller takes up the other tab's record first.

/**
 * @typedef {{
 *   get: (id: string) => Promise<{ record: any, stamp: string } | null>,
 *   put: (id: string, record: any, expected: string | null) => Promise<string | false>,
 *   remove: (id: string) => Promise<void>,
 *   ids: () => Promise<string[]>,
 *   subscribe?: (listener: (id: string) => void) => () => void,
 * }} RecordStore
 * `put` returns the new stamp, or false when the stored stamp is not `expected` (null for no record yet).
 * `subscribe` tells a tab when another one has saved a record, and returns what stops it.
 */

/** @returns {RecordStore & { announce: (id: string) => void }} */
export function memoryRecordStore() {
  /** @type {Map<string, { text: string, stamp: string }>} */
  const records = new Map();
  /** @type {Set<(id: string) => void>} */
  const listeners = new Set();
  return {
    async get(id) {
      const saved = records.get(id);
      return saved ? { record: JSON.parse(saved.text), stamp: saved.stamp } : null;
    },
    async put(id, record, expected) {
      if ((records.get(id)?.stamp ?? null) !== expected) return false;
      const stamp = crypto.randomUUID();
      records.set(id, { text: JSON.stringify(record), stamp });
      return stamp;
    },
    async remove(id) { records.delete(id); },
    async ids() { return [...records.keys()]; },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    /** Tells the listeners that a record changed, as a second tab's save would. Tests call it. */
    announce(id) { for (const listener of listeners) listener(id); },
  };
}
