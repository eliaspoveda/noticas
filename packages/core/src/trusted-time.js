// A device's clock can be set wrong, and what is counted by it reaches every device of the account once it syncs:
// a clock a month ahead would take every deletion in the trash for older than the trash keeps. So the days are
// counted by the device's clock only as far as the server has vouched for the time.
//
// The server's word is the sign-in token: it is issued at the server's time and says when it ends, an hour later
// unless the server is set otherwise, so the real time was before that when it was issued. A device that has been
// away from the server counts up to its last token's end and no further until it is back: its trash keeps things
// longer, never shorter. A device with no token, as one used without an account, has only its own clock.
let latest = Infinity;
let earliest = 0;

/** `now`, or the latest time the server has vouched for when the device's clock is past it. @param {number} now */
export const trustedTime = now => Math.min(now, latest);

/**
 * `now`, raised to at least the earliest server-vouched issue time so a clock behind does not pre-expire new deletions.
 * @param {number} now
 */
export const trustedStamp = now => Math.max(now, earliest);

/**
 * Learns from a sign-in token how late and how early it can be. Anything that is not a valid token is ignored.
 * @param {unknown} token
 */
export function trustSessionToken(token) {
  try {
    const payload = String(token).split('.')[1].replaceAll('-', '+').replaceAll('_', '/');
    const { exp, iat } = JSON.parse(atob(payload));
    if (Number.isSafeInteger(exp) && exp > 0) {
      latest = latest === Infinity ? exp * 1000 : Math.max(latest, exp * 1000);
    }
    const issued = Number.isSafeInteger(iat) && iat > 0 ? iat : Number.isSafeInteger(exp) && exp > 3600 ? exp - 3600 : 0;
    if (issued > 0) earliest = Math.max(earliest, issued * 1000);
  } catch { /* Not a token. */ }
}

/**
 * The same from a session as Supabase's client saves it on the device, which it may hold long before it reads it.
 * @param {string | null} saved
 */
export function trustSavedSession(saved) {
  try { trustSessionToken(JSON.parse(saved ?? 'null').access_token); } catch { /* Nothing saved. */ }
}

/** Keeps learning from the tokens a Supabase client is given, the one it starts with included. @param {import('./supabase.js').SupabaseClient} client */
export function followSessionTime(client) {
  try { client?.auth?.onAuthStateChange?.((/** @type {string} */ _event, /** @type {{ access_token?: string } | null} */ session) => trustSessionToken(session?.access_token)); }
  catch { /* The device's clock is used. */ }
}

/** Forgets what was learned. For tests. */
export function forgetSessionTime() {
  latest = Infinity;
  earliest = 0;
}
