// A record store in memory, for tests: see core's record-store.js.

/** @returns {import('../../core/src/record-store.js').RecordStore & { announce: (id: string) => void }} */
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
