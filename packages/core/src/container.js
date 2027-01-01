// A container beside the workspace: one encrypted row in the cloud that this device keeps a copy of, edits and
// brings together with what others saved. The sync engine checks each attached container once a round (sync.js).
//
// A container's record is what the workspace's is: its contents, the cloud revision they match, the highest
// generation seen, the revision of the changes waiting to upload (`pending`), the one being uploaded (`sent`) and
// the cloud copy those changes started from (`base`). Where the record lives, how the row is read, opened and
// saved, and how two versions combine are given by whoever makes the container:
//
// - `store` keeps records by ID (record-store.js): IndexedDB in the apps, files in the command line.
// - `remote` is the cloud's row. `head()` describes it without its contents, as `{ revision, ... }`, or returns
//   null when there is none this account can read. `open(head)` returns `{ content, generation }`, or null when
//   the row has changed since. `save({ expected, revision, generation, content }, head)` resolves true once the
//   contents are saved as `revision` over `expected`, and false when the cloud has moved on.
// - `merge(base, device, cloud)` combines this device's changes with the cloud's without asking anyone. It returns
//   `{ content, ...notes }`; a `content` of null means the two could not be combined, and the cloud's stands.
//
// A container never asks the person to choose: clashes are settled by `merge`, and what it leaves out is handed
// to `applied` for the app to tell them about.

/**
 * @import { Caught } from './loose-types.js'
 * @import { Untrusted } from './model.js'
 */

// `Content` is what a container holds, which only its caller looks into; `Head` what its remote says of the cloud's
// row without the contents; `Context` what the caller passes through a round of checks to its remote; and `Notes` what
// its merge returns, the contents and what it has to say of them.
/**
 * @template Content
 * @typedef {{ content: Content, revision: string | null, generation: number, pending: string | null, sent: string | null,
 *   base?: { revision: string | null, content: Content }, gone?: boolean }} ContainerRecord
 */

/**
 * @typedef {{ mode: 'waiting' | 'synced' | 'error' | 'gone', error?: Caught }} ContainerStatus
 * @param {unknown} a
 * @param {unknown} b
 */

const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * @template Content
 * @template {{ revision: string }} Head
 * @template Context
 * @template {{ content: Content | null }} Notes
 * @param {{
 *   id: string,
 *   store: import('./record-store.js').RecordStore,
 *   remote: {
 *     head: (context: Context | undefined) => Promise<Head | null>,
 *     open: (head: Head, context: Context | undefined) => Promise<{ content: Content, generation: number } | null>,
 *     save: (change: { expected: string | null, revision: string, generation: number, content: Content }, head: Head, context: Context | undefined) => Promise<boolean>,
 *   },
 *   merge: (base: Content | null, device: Content, cloud: Content) => Notes,
 *   online?: () => boolean,
 *   wake?: (delay?: number) => void,
 *   changed?: () => void,
 *   applied?: (change: { content: Content | null, previous: Content | null, notes?: Omit<Notes, 'content'>, lost?: Content }) => void,
 *   uploaded?: (change: { revision: string, previous: string | null, content: Content }) => void,
 *   canUpload?: () => boolean,
 *   permanent?: (error: Caught) => boolean,
 *   upgrade?: (record: Untrusted) => Untrusted,
 * }} options
 * `upgrade` brings a record read from the store, perhaps saved by an older version, up to date.
 * `changed` runs when the status changes. `applied` runs when the contents change other than through `save`: the
 * cloud's copy arrived, was merged with this device's, or another tab's record was taken up. `lost` is this device's
 * version when it could not be combined and gave way. `canUpload` can hold an upload back for now. `permanent` says
 * whether an error from `remote` is one that trying again won't cure, such as a refusal from the server or contents
 * that can't be read; any other error is taken for a connection that failed, and the container waits.
 */
export function createContainer({
  id, store, remote, merge, online = () => navigator.onLine, wake = () => {}, changed = () => {}, applied = () => {},
  uploaded = () => {}, canUpload = () => true, permanent = error => Boolean(error?.code || error?.status),
  upgrade = record => record,
}) {
  /** The record, or null before this device holds one. @type {ContainerRecord<Content> | null} */
  let record = null;
  /** The store's stamp for the record this tab last read or wrote. @type {string | null} */
  let stamp = null;
  // The contents this tab and the store last agreed on, and whether this tab has saved over them since.
  /** @type {Content | null} */
  let settled = null;
  let dirty = false;
  /** @type {Promise<void> | null} */
  let loading = null;
  /** @type {Promise<void> | null} */
  let checking = null;
  /** @type {Promise<void> | null} */
  let queuedCheck = null;
  /** @type {Context | undefined} */
  let queuedContext = undefined;
  let writeSeq = 0;
  let stopped = false;
  /** @type {ContainerStatus} */
  let status = { mode: 'waiting' };
  // Writes go to the store one at a time, in order.
  let writes = Promise.resolve();
  let storeFailed = false;

  /** @param {ContainerStatus['mode']} mode @param {Caught} [error] */
  function setStatus(mode, error) {
    if (status.mode === mode && status.error === error) return;
    status = error === undefined ? { mode } : { mode, error };
    try { changed(); } catch { /* The container carries on. */ }
  }
  const restStatus = () => setStatus(record?.gone ? 'gone' : record?.pending || !record?.revision ? 'waiting' : 'synced');
  /** @param {{ content: Content | null, previous: Content | null, notes?: Omit<Notes, 'content'>, lost?: Content }} change */
  function tell(change) {
    try { applied(change); } catch { /* The record is kept either way. */ }
  }

  /** @param {ContainerRecord<Content>} next */
  function set(next) {
    record = next;
    writeSeq += 1;
    persist();
  }
  // Once there is a record it is only ever replaced, never cleared.
  const held = () => /** @type {ContainerRecord<Content>} */ (record);

  function persist() {
    const seq = writeSeq;
    writes = writes.then(async () => {
      await load();
      // A later record is queued behind this one.
      if (stopped || seq !== writeSeq || !record) return;
      const saving = record;
      const next = await store.put(id, saving, stamp);
      if (next === false) return takeUp(true);
      stamp = next;
      storeFailed = false;
      if (saving === record) { settled = record.content; dirty = false; }
    }).catch(() => { storeFailed = true; });
  }

  // Another tab saved this container's record. Its record is taken up; what this tab changed meanwhile is
  // combined with it the way another person's change would be.
  async function takeUp(conflict = false) {
    const stored = await store.get(id);
    if (stopped) return;
    if (!stored) {
      stamp = null;
      if (conflict && record) persist();
      return;
    }
    if (stored.stamp === stamp) return;
    stamp = stored.stamp;
    const mine = record, theirs = upgrade(stored.record);
    if (!mine || !dirty) {
      record = theirs;
      settled = theirs.content;
      dirty = false;
      restStatus();
      if (!mine || !same(mine.content, theirs.content)) tell({ content: theirs.content, previous: mine?.content ?? null });
      return;
    }
    const result = merge(settled, mine.content, theirs.content);
    const content = result.content ?? theirs.content;
    const edited = !same(content, theirs.content);
    const base = theirs.pending ? theirs.base
      : theirs.revision ? { revision: theirs.revision, content: theirs.content } : undefined;
    record = edited ? { ...theirs, content, pending: crypto.randomUUID(), base } : theirs;
    settled = theirs.content;
    dirty = edited;
    if (edited) persist();
    restStatus();
    const { content: _, ...notes } = result;
    if (!same(content, mine.content)) tell({ content, previous: mine.content, notes, ...(result.content ? {} : { lost: mine.content }) });
    if (held().pending) wake(700);
  }

  /** Reads this device's record. Safe to call again; `check` and `save` wait for it. */
  function load() {
    loading ??= (async () => {
      const stored = await store.get(id);
      if (stopped || !stored) return;
      if (!record) {
        record = upgrade(stored.record);
        stamp = stored.stamp;
        settled = held().content;
        restStatus();
        return;
      }
      if (stamp !== null) return;
      const theirs = upgrade(stored.record);
      stamp = stored.stamp;
      if (!dirty) return;
      const mine = record;
      settled = theirs.content;
      if (same(mine.content, theirs.content)) {
        record = theirs;
        dirty = false;
        restStatus();
        return;
      }
      const result = merge(mine.base?.content ?? theirs.content, mine.content, theirs.content);
      const content = result.content ?? theirs.content;
      const edited = !same(content, theirs.content);
      const base = theirs.pending ? theirs.base
        : theirs.revision ? { revision: theirs.revision, content: theirs.content } : mine.base;
      record = edited ? { ...theirs, content, pending: mine.pending ?? crypto.randomUUID(), base } : theirs;
      dirty = edited;
      restStatus();
      const { content: _, ...notes } = result;
      if (!same(content, mine.content) || !result.content) {
        tell({ content, previous: mine.content, notes, ...(result.content ? {} : { lost: mine.content }) });
      }
    })().catch(() => { loading = null; storeFailed = true; });
    return loading;
  }

  // The store tells every tab when another one has written.
  const unsubscribe = store.subscribe?.(changedId => {
    if (changedId !== id || stopped) return;
    writes = writes.then(() => takeUp()).catch(() => {});
  });

  /** @param {string} revision @param {Content} content @param {number} generation */
  function acknowledge(revision, content, generation) {
    const mine = held();
    const pending = mine.pending === revision ? null : mine.pending;
    const previous = mine.revision;
    set({ ...mine, revision, generation, sent: null, pending, base: pending ? { revision, content } : undefined });
    try { uploaded({ revision, previous, content }); } catch { /* It is saved either way. */ }
    if (pending) { setStatus('waiting'); wake(700); }
    else setStatus('synced');
  }

  // The cloud holds a version this device has not seen.
  /** @param {string} revision @param {{ content: Content, generation: number }} row */
  function receive(revision, { content, generation }) {
    const previous = record?.content ?? null;
    if (!record || !record.revision) {
      // The first copy this device holds. Anything saved here before it is kept as a change to upload.
      if (record?.pending) return combine(revision, content, generation, record.base?.content ?? null);
      set({ content, revision, generation, pending: null, sent: null });
      setStatus('synced');
      tell({ content, previous });
      return;
    }
    if (generation < record.generation) {
      // An older copy than one this device has seen is not merged: what is newer here would look deleted. This
      // device saves its own copy over it.
      set({ ...record, revision, sent: null, pending: record.pending ?? crypto.randomUUID(), base: undefined });
      setStatus('waiting');
      wake();
      return;
    }
    if (record.pending) return combine(revision, content, generation, record.base?.content ?? null);
    set({ content, revision, generation, pending: null, sent: null });
    setStatus('synced');
    if (!same(content, previous)) tell({ content, previous });
  }

  /** @param {string} revision @param {Content} cloud @param {number} generation @param {Content | null} base */
  function combine(revision, cloud, generation, base) {
    const { content: device, generation: seen } = held();
    const result = merge(base, device, cloud);
    const { content: merged, ...notes } = result;
    const content = merged ?? cloud;
    const edited = !same(content, cloud);
    set({
      content, revision, generation: Math.max(generation, seen), sent: null,
      pending: edited ? crypto.randomUUID() : null, base: edited ? { revision, content: cloud } : undefined,
    });
    if (edited) { setStatus('waiting'); wake(); }
    else setStatus('synced');
    if (!same(content, device) || !merged) tell({ content, previous: device, notes, ...(merged ? {} : { lost: device }) });
  }

  /** @param {Head} head @param {Context | undefined} context */
  async function upload(head, context) {
    const mine = held();
    const { content, revision } = mine;
    const pending = /** @type {string} */ (mine.pending);
    const generation = mine.generation + 1;
    // Remember the attempted revision so a lost response can be acknowledged on the next check.
    set({ ...mine, sent: pending });
    const saved = await remote.save({ expected: revision, revision: pending, generation, content }, head, context);
    if (stopped) return;
    if (saved) acknowledge(pending, content, generation);
    else {
      set({ ...held(), sent: null });
      wake();
    }
  }

  // The row is gone, or this account may no longer read it. The record stays on this device as it is.
  function lost() {
    if (!record) return setStatus('gone');
    if (!record.gone) set({ ...record, gone: true });
    setStatus('gone');
  }

  /** One round against the cloud. @param {Context} [context] passed on to `remote` */
  async function runCheck(context) {
    await load();
    await writes;
    if (stopped || storeFailed) {
      if (storeFailed) { storeFailed = false; if (record) persist(); }
      return;
    }
    try {
      const head = await remote.head(context);
      if (stopped) return;
      if (!head) return lost();
      if (record?.gone) set({ ...record, gone: false });
      if (record && head.revision === record.sent) {
        const cloud = await remote.open(head, context);
        if (cloud && !stopped) acknowledge(head.revision, cloud.content, cloud.generation);
        else if (!cloud && !stopped) wake();
      } else if (record && head.revision === record.revision) {
        if (record.pending && !record.base) {
          // The copy the waiting changes started from was lost; the cloud still holds it.
          const cloud = await remote.open(head, context);
          if (stopped) return;
          if (!cloud) { wake(); return; }
          if (record.revision === head.revision && record.pending && !record.base) {
            set({ ...record, base: { revision: head.revision, content: cloud.content }, generation: Math.max(record.generation, cloud.generation) });
          }
        }
        if (!record.pending) setStatus('synced');
        else if (canUpload()) await upload(head, context);
        else setStatus('waiting');
      } else {
        const cloud = await remote.open(head, context);
        if (cloud && !stopped) receive(head.revision, cloud);
        else if (!cloud) wake();
      }
    } catch (failure) {
      if (stopped) return;
      const error = /** @type {Caught} */ (failure);
      // Without a connection, or with a server that can't answer, the container waits and is checked again.
      if (!online() || error?.status >= 500 || !permanent(error)) setStatus('waiting');
      else setStatus('error', error);
    }
  }

  /** Serialized round against the cloud; concurrent callers coalesce into one follow-up round. @param {Context} [context] passed on to `remote` */
  function check(context) {
    if (!checking) {
      checking = runCheck(context).finally(() => { checking = null; });
      return checking;
    }
    queuedContext = context;
    if (!queuedCheck) {
      queuedCheck = checking.then(() => {
        queuedCheck = null;
        if (stopped) return;
        const nextContext = queuedContext;
        queuedContext = undefined;
        checking = runCheck(nextContext).finally(() => { checking = null; });
        return checking;
      });
    }
    return queuedCheck;
  }

  return {
    id, check, load,
    /** The contents as this device holds them, or null before it holds any. */
    get content() { return record?.content ?? null; },
    get hasRecord() { return Boolean(record); },
    get hasPendingChanges() { return Boolean(record?.pending) && !record?.gone; },
    /** Whether this device holds changes the cloud never took, also for a row that is gone. */
    get unsent() { return Boolean(record?.pending); },
    /** The cloud's copy that the changes waiting to upload started from, or null when nothing waits or it isn't known. */
    get pendingBase() { return record?.pending ? record.base?.content ?? null : null; },
    /** Whether the contents come from the cloud's row, and not only from what was saved here before it was read. */
    get known() { return Boolean(record?.revision); },
    /** The cloud revision the contents match, or null while there are changes to upload. */
    get syncedRevision() { return record && !record.pending ? record.revision : null; },
    get generation() { return record?.generation ?? 0; },
    get status() { return status; },
    /**
     * Saves changed contents on this device and uploads them at the next check.
     * @param {Content} content
     * @param {Content} [started] before this device has read the cloud's row: the version these contents were changed
     *   from, which the cloud's is merged against when it arrives
     */
    save(content, started) {
      if (stopped) return false;
      /** @type {Omit<ContainerRecord<Content>, 'content'> & { content: Content | null }} */
      const from = record ?? { content: null, revision: null, generation: 0, pending: null, sent: null };
      const base = from.revision && !from.pending ? { revision: from.revision, content: /** @type {Content} */ (from.content) }
        : from.base ?? (started && !from.revision ? { revision: null, content: started } : undefined);
      dirty = true;
      set({ ...from, content, pending: crypto.randomUUID(), base });
      setStatus('waiting');
      wake(700);
      return true;
    },
    /**
     * Starts the record from a row this device has just created or read: its contents are the cloud's.
     * @param {{ content: Content, revision: string, generation: number }} row
     */
    seed({ content, revision, generation }) {
      set({ content, revision, generation, pending: null, sent: null });
      setStatus('synced');
    },
    /** Resolves once every change made so far has been written to the store: with false when the store failed. */
    flush: () => writes.then(() => !storeFailed),
    /** Forgets this device's record, as when the list has left the board. */
    async remove() {
      stopped = true;
      unsubscribe?.();
      await writes.catch(() => {});
      await store.remove(id).catch(() => {});
    },
    stop() {
      stopped = true;
      unsubscribe?.();
    },
  };
}
