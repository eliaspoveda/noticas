import { versionCode } from './version.js';

// The Android app learns of a newer release from the hosted site's record of the latest one on GitHub, which the
// download page offers. Copies installed from the download page update from there; the app can't update itself.
export const androidReleaseOrigin = 'https://noticas.org';
export const downloadPage = `${androidReleaseOrigin}/download`;
// It looks again after this long, or sooner when sync has paused for a newer Noticas.
const routineGap = 6 * 60 * 60 * 1000;
const urgentGap = 60 * 1000;
const dismissedKey = 'noticas-android-update-dismissed';

/**
 * The release's version when it is newer than this app's, or null.
 * @param {unknown} release @param {string} version This app's version.
 */
export function newerRelease(release, version) {
  try {
    const { version: next, code } = /** @type {{ version: string, code: number }} */ (release);
    if (typeof next !== 'string' || versionCode(next) !== code) return null;
    return code > versionCode(version) ? next : null;
  } catch {
    return null;
  }
}

/** @type {string | null} */
let available = null;
/** @type {Promise<string | null> | null} */
let checking = null;
let checkedAt = -Infinity;
const listeners = new Set();
const ownVersion = () => document.querySelector('meta[name="noticas-version"]')?.getAttribute('content') ?? '';

/** The newer Android release's version, once one is known. */
export const androidUpdate = () => available;
/** @param {() => void} listener */
export function onAndroidUpdate(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Looks for a newer Android release. Offline, or when the site can't be reached, what was known stays.
 * @param {{ urgent?: boolean, version?: string, request?: typeof fetch, now?: number }} [options]
 * @returns {Promise<string | null>}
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
      if (next !== available) {
        available = next;
        for (const listener of listeners) listener();
      }
      return available;
    }, () => available)
    .finally(() => { checking = null; });
  return checking;
}

// Dismissing the notice hides it until a newer release comes out; About keeps naming the one waiting.
export function androidUpdateDismissed() {
  try { return available !== null && localStorage.getItem(dismissedKey) === available; } catch { return false; }
}
export function dismissAndroidUpdate() {
  try { if (available) localStorage.setItem(dismissedKey, available); } catch { /* It shows again next time. */ }
}

/** For tests: forgets what was found. */
export function resetAndroidUpdate() {
  available = null;
  checking = null;
  checkedAt = -Infinity;
  listeners.clear();
}
