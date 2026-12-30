// Tells an open window when the hosted site has a newer release than the one it runs, once that release is stored
// and ready to open. A window that stays open for days never navigates, so the browser alone would never look.
//
// It runs no timers: it looks when the window comes back into view or back online, at most every half hour, and
// at once when sync finds a workspace this release can't read. Each look is one small request for the service
// worker, which the server usually answers as unchanged. The board opens a ready release by itself while the window
// is out of view, at most once a day.

const CHECK_AT_MOST_EVERY = 30 * 60_000;
// Sync may ask often while it waits for an update; looking again within a minute would find the same.
const URGENT_AT_MOST_EVERY = 60_000;
// An older worker doesn't answer, and a busy one may not in time; either way no release is offered.
const ANSWER_WAIT = 3000;

/** The release this window runs, from the address of its own files, or null outside the hosted site. */
export const runningRelease = (url = import.meta.url) => /\/releases\/([a-f0-9]{24})\//.exec(url)?.[1] ?? null;

/**
 * @typedef {{
 *   postMessage(message: string, transfer: Transferable[]): void,
 *   state?: string,
 *   addEventListener?: (type: string, listener: () => void) => void,
 * }} ReleaseWorker
 * @typedef {{
 *   active: ReleaseWorker | null,
 *   update(): Promise<unknown>,
 *   addEventListener(type: string, listener: () => void): void,
 *   installing?: ReleaseWorker | null,
 * }} ReleaseRegistration
 */

/**
 * @param {{
 *   registration: ReleaseRegistration,
 *   release: string | null,
 *   changed?: () => void,
 *   now?: () => number,
 *   target?: { addEventListener(type: string, listener: () => void): void },
 *   visible?: () => boolean,
 *   online?: () => boolean,
 *   serviceWorker?: { addEventListener(type: string, listener: () => void): void, controller?: unknown } | null,
 *   controlled?: () => boolean,
 * }} options
 */
export function watchReleases({
  registration, release, changed = () => {}, now = () => Date.now(),
  target = globalThis.document, visible = () => globalThis.document?.visibilityState === 'visible',
  online = () => globalThis.navigator?.onLine ?? true, serviceWorker = globalThis.navigator?.serviceWorker ?? null,
  controlled = () => Boolean(serviceWorker?.controller),
}) {
  let ready = false, lastCheck = now(), lastUrgent = -Infinity;
  /** @type {Promise<void> | null} */
  let comparing = null;

  /**
   * @param {ReleaseWorker} worker
   * @returns {Promise<string | null>}
   */
  function ask(worker) {
    return new Promise(resolve => {
      const channel = new MessageChannel();
      const timer = setTimeout(() => { channel.port1.close(); resolve(null); }, ANSWER_WAIT);
      channel.port1.onmessage = event => {
        clearTimeout(timer);
        channel.port1.close();
        resolve(typeof event.data === 'string' ? event.data : null);
      };
      try { worker.postMessage('release', [channel.port2]); }
      catch { clearTimeout(timer); resolve(null); }
    });
  }

  // The active worker's release is the one a reload opens: it installs a release's files before it takes over.
  // A window the worker doesn't control came from the server itself, as on a first visit or a reload that skips the
  // worker, so it is at least as new as the worker until one takes it over; releases are hashes, with no order to
  // tell an older worker from a newer one.
  async function compare() {
    if (ready || !release || !registration.active || !controlled()) return;
    const served = await ask(registration.active);
    if (!ready && served && served !== release) {
      ready = true;
      changed();
    }
  }
  const compareOnce = () => comparing ??= compare().finally(() => { comparing = null; });

  async function check() {
    if (ready || !online()) return;
    try { await registration.update(); } catch { /* Offline or the server didn't answer; the next look tries again. */ }
    // A new worker reports in once it has taken over; an unchanged one is compared again here.
    await compareOnce();
  }

  function look() {
    if (ready || now() - lastCheck < CHECK_AT_MOST_EVERY) return;
    lastCheck = now();
    void check();
  }

  if (release) {
    serviceWorker?.addEventListener('controllerchange', compareOnce);
    registration.addEventListener('updatefound', () => {
      const worker = registration.installing;
      worker?.addEventListener?.('statechange', () => { if (worker.state === 'activated') void compareOnce(); });
    });
    target?.addEventListener('visibilitychange', () => { if (visible()) look(); });
    globalThis.addEventListener?.('online', look);
    // A worker may have taken over a newer release while this window was opening.
    void compareOnce();
  }

  return {
    /** Whether a newer release is stored and opens on reload. */
    ready: () => ready,
    /** Looks for a newer release now, as when sync found a workspace only a newer Noticas reads. */
    urgent() {
      if (!release || ready || now() - lastUrgent < URGENT_AT_MOST_EVERY) return;
      lastUrgent = lastCheck = now();
      void check();
    },
  };
}

// The board reads the watch the sign-in page starts. It stays empty on Android and without a service worker.
/** @type {ReturnType<typeof watchReleases> | null} */
let watch = null;
/** @type {Set<() => void>} */
const listeners = new Set();
/** @param {ReleaseRegistration} registration */
export function startReleaseWatch(registration) {
  const release = runningRelease();
  if (watch || !release) return;
  watch = watchReleases({ registration, release, changed: () => { for (const listener of listeners) listener(); } });
}
export const releaseReady = () => watch?.ready() ?? false;
export const lookForRelease = () => watch?.urgent();
/** Whether this window can be offered a newer release at all, as the hosted web app can. */
export const releasesWatched = () => watch !== null;
/** @param {() => void} listener */
export function onRelease(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// A window reloads itself into a newer release at most once a day, so frequent releases don't keep redrawing it.
// The mark lives in the window's own session storage, which a reload keeps and another window doesn't share.
const QUIET_RELOAD_KEY = 'noticas.quietReload';
export const QUIET_RELOAD_EVERY = 24 * 60 * 60_000;

/** @param {{ storage?: Pick<Storage, 'getItem'>, now?: number }} [options] */
export function quietReloadAllowed({ storage = globalThis.sessionStorage, now = Date.now() } = {}) {
  let last;
  try { last = Number(storage.getItem(QUIET_RELOAD_KEY) ?? 0); } catch { return false; }
  const since = now - last;
  // A mark from the future means the clock was set back, and says nothing about how long ago it was.
  return !Number.isFinite(since) || since >= QUIET_RELOAD_EVERY || since < 0;
}

/** Notes a quiet reload; false if it couldn't be noted, and then the window doesn't reload. */
export function noteQuietReload({ storage = globalThis.sessionStorage, now = Date.now() } = {}) {
  try { storage.setItem(QUIET_RELOAD_KEY, String(now)); return true; } catch { return false; }
}
