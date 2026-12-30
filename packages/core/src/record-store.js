// Where a device keeps the records of its containers beside the workspace, such as its shared lists. The
// workspace's own record stays in browser storage, which is too small for more: it is capped near 5 MB, and the
// workspace record alone can use 2 MiB. So these records go to a larger store behind this one interface:
// IndexedDB in the apps (packages/board/src/list-records.js) and files in the command line (apps/cli/src/files.js).
//
// Every saved record has a stamp, and a save names the stamp it started from. When another tab has saved in
// between, the stamps differ and nothing is written: the caller takes up the other tab's record first.

/** @import { Untrusted } from './model.js' */

/**
 * @typedef {{
 *   get: (id: string) => Promise<{ record: Untrusted, stamp: string } | null>,
 *   put: (id: string, record: unknown, expected: string | null) => Promise<string | false>,
 *   remove: (id: string) => Promise<void>,
 *   ids: () => Promise<string[]>,
 *   subscribe?: (listener: (id: string) => void) => () => void,
 * }} RecordStore
 * `put` returns the new stamp, or false when the stored stamp is not `expected` (null for no record yet).
 * `subscribe` tells a tab when another one has saved a record, and returns what stops it.
 */

export {};
