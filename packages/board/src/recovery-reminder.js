import { readRecoveryEnvelope } from './account-keys.js';

// A week in, accounts without a recovery code get one dismissible reminder on the board. Signing in
// is all most people need, so the reminder waits until the account is in regular use.
export const recoveryReminderDelay = 7 * 24 * 60 * 60 * 1000;
/** @param {string} owner */
const dismissedKey = owner => `noticas.account.${owner}.recovery-reminder-dismissed`;

/** @param {{ createdAt: string, now?: number, dismissed?: boolean }} options */
export function recoveryReminderDue({ createdAt, now = Date.now(), dismissed = false }) {
  const created = Date.parse(createdAt);
  return !dismissed && Number.isFinite(created) && now - created >= recoveryReminderDelay;
}

/** @param {string} owner */
function wasDismissed(owner) {
  try { return localStorage.getItem(dismissedKey(owner)) !== null; }
  catch { return true; } // Without storage the reminder couldn’t stay dismissed, so don’t show it.
}

/** @param {string} owner */
export function dismissRecoveryReminder(owner) {
  try { localStorage.setItem(dismissedKey(owner), new Date().toISOString()); }
  catch { /* It stays hidden until the app reloads. */ }
}

// Resolves to true only when the account is old enough and the server confirms it has no recovery code.
/** @param {{ client: import('./supabase.js').SupabaseClient | null, owner: string | null }} options */
export async function checkRecoveryReminder({ client, owner }) {
  if (!client || !owner || !navigator.onLine || wasDismissed(owner)) return false;
  try {
    const { data: { session } } = await client.auth.getSession();
    if (session?.user?.id !== owner || !recoveryReminderDue({ createdAt: session.user.created_at })) return false;
    return await readRecoveryEnvelope(client, owner) === null;
  } catch { return false; }
}
