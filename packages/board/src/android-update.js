import { releaseUrl, versionCode } from './version.js';

// The Android app learns of a newer release from the hosted site's record of the latest one on GitHub. It says so
// quietly, since releases come often: a dot on About in Settings, and About links to the new APK. Only when sync
// has paused for a newer Noticas does the warning offer the download too.
export const androidReleaseOrigin = 'https://noticas.org';
// It looks again after this long, or sooner when sync has paused for a newer Noticas.
const routineGap = 6 * 60 * 60 * 1000;
const urgentGap = 60 * 1000;

/**
 * The release, when it is newer than this app; null otherwise or when it doesn't read as one.
 * @param {unknown} release @param {string} version This app's version.
 * @returns {{ version: string, url: string } | null}
 */
export function newerRelease(release, version) {
  try {
    const { version: next, code, url } = /** @type {{ version: string, code: number, url: string }} */ (release);
    if (typeof next !== 'string' || versionCode(next) !== code || url !== releaseUrl(next)) return null;
    return code > versionCode(version) ? { version: next, url } : null;
  } catch {
    return null;
  }
}

/** @type {{ version: string, url: string } | null} */
let available = null;
/** @type {Promise<{ version: string, url: string } | null> | null} */
let checking = null;
let checkedAt = -Infinity;
const listeners = new Set();
const ownVersion = () => document.querySelector('meta[name="noticas-version"]')?.getAttribute('content') ?? '';

/** The newer Android release, once one is known. */
export const androidUpdate = () => available;
/** @param {() => void} listener */
export function onAndroidUpdate(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Looks for a newer Android release. Offline, or when the site can't be reached, what was known stays.
 * @param {{ urgent?: boolean, version?: string, request?: typeof fetch, now?: number }} [options]
 * @returns {Promise<{ version: string, url: string } | null>}
 */
export function checkAndroidRelease({ urgent = false, version = ownVersion(), request = fetch, now = Date.now() } = {}) {
  if (checking) return checking;
  if (now - checkedAt < (urgent ? urgentGap : routineGap)) return Promise.resolve(available);
  checkedAt = now;
  checking = request(`${androidReleaseOrigin}/android.json`, { cache: 'no-cache', credentials: 'omit', signal: AbortSignal.timeout(10_000) })
    .then(response => (response.ok ? response.json() : undefined))
    .then(release => {
      if (release === undefined) return available;
      const next = newerRelease(release, version);
      if (next?.version !== available?.version) {
        available = next;
        for (const listener of listeners) listener();
      }
      return available;
    }, () => available)
    .finally(() => { checking = null; });
  return checking;
}

/** For tests: forgets what was found. */
export function resetAndroidUpdate() {
  available = null;
  checking = null;
  checkedAt = -Infinity;
  listeners.clear();
}
