import { copy as t } from './text.js';

// The authenticated entry point sets this when opening the active account.
/**
 * @typedef {import('./supabase.js').SupabaseClient} SupabaseClient
 * @typedef {import('./supabase.js').User} User
 * @typedef {{ expired: string, failed: string }} RequestErrors What to say when the session is no longer good, or the request failed.
 *
 * @typedef {object} EmailChange An address change waiting for the codes sent to both addresses.
 * @property {string} current
 * @property {string} email The new address.
 * @property {{ password: string, data?: Record<string, string> }} credentials What signing in with the new address needs.
 * @property {string} currentPassword What Auth holds as the password until then.
 * @property {Set<string>} confirmed The addresses whose code was right.
 *
 * Each of these answers with what to tell the person when it didn't work, or null when it did. They are null on a
 * board without an account.
 * @typedef {object} Account
 * @property {string | null} id
 * @property {string} email
 * @property {string} name
 * @property {string} initial
 * @property {SupabaseClient | null} client
 * @property {(() => Promise<boolean>) | null} verifySession Whether the session is still good, when that wasn't known as the board opened.
 * @property {(() => Promise<string | null>) | null} signOut
 * @property {((fields: { password: string }) => Promise<string | null>) | null} deleteAccount
 * @property {(() => void) | null} closeWorkspace
 * @property {(() => Promise<unknown> | undefined) | null} beforeSignOut
 * @property {(() => boolean) | null} prepareToLeave Saves what is open. Returns false when it couldn't.
 * @property {(() => boolean) | null} hasUnsyncedWork
 * @property {((fields: { password: string, newPassword: string }) => Promise<string | null>) | null} changePassword
 * @property {(() => Promise<string | null>) | null} resetPassword
 * @property {(() => Promise<boolean>) | null} canRecoverNotes
 * @property {((fields: { email: string, password: string }) => Promise<{ error?: string, pending?: EmailChange }>) | null} requestEmailChange
 * @property {((pending: EmailChange, codes: Record<string, string>) => Promise<string | null>) | null} confirmEmailChange
 * @property {((fields: { password: string }) => Promise<string | null>) | null} finishEmailChange
 * @property {boolean} emailChangeUnfinished
 * @property {((name: string) => Promise<string | null>) | null} setName
 * @property {boolean} localMode True on the hosted web app when running without an account.
 * @property {((view: 'sign-in' | 'create') => void) | null} openAuth Opens Sign in or Create account from local mode.
 * @property {(() => Promise<void>) | null} clearLocalWorkspace Clears local data and returns to the landing page.
 */

/** @type {Account} */
export const account = {
  id: null, email: '', name: '', initial: '', client: null, verifySession: null, signOut: null, deleteAccount: null, closeWorkspace: null, beforeSignOut: null,
  prepareToLeave: null, hasUnsyncedWork: null, changePassword: null, resetPassword: null, canRecoverNotes: null, requestEmailChange: null, confirmEmailChange: null, finishEmailChange: null, emailChangeUnfinished: false,
  setName: null, localMode: false, openAuth: null, clearLocalWorkspace: null,
};

/** What the account is called where a name is enough: its name, or its address while it has none. */
export const accountLabel = () => account.name || account.email;
/** The letter in the account's avatar. @param {string} name @param {string} email */
export const accountInitial = (name, email) => [...(name || email || '')][0] || '';

const deleteErrors = { expired: t.deleteAccountExpired, failed: t.deleteAccountFailed };

// Signs in again in a separate client, so account changes in Settings need the password and the open
// session stays untouched. The caller ends the returned client with endLogin. `credential` is what Auth knows as
// the account's password, which a password change has to send along as the current one.
/**
 * @param {{
 *   createClient: () => Promise<SupabaseClient>, deriveAccountKeys: typeof import('./auth-core.js').deriveAccountKeys,
 *   id: string, email: string, password: string, errors?: RequestErrors,
 * }} options
 * @returns {Promise<{ error: string } | { error?: undefined, client: SupabaseClient, user: User, wrappingKey: CryptoKey, credential: string }>}
 */
export async function reauthenticate({ createClient, deriveAccountKeys, id, email, password, errors = deleteErrors }) {
  if (!email) return { error: errors.expired };
  const login = await createClient();
  try {
    const { credential, wrappingKey } = await deriveAccountKeys(email, password);
    const { data, error } = await login.auth.signInWithPassword({ email, password: credential });
    if (!error && data?.session && data.user?.id === id) return { client: login, user: data.user, wrappingKey, credential };
    await endLogin(login);
    if (error?.status === 429) return { error: t.codeRateLimit };
    if (error?.code === 'invalid_credentials' || (!error && data?.user)) return { error: t.passwordRejected };
    return { error: errors.failed };
  } catch {
    await endLogin(login);
    return { error: errors.failed };
  }
}

/** @param {SupabaseClient} login */
export async function endLogin(login) {
  // Ends the extra session on the server too. It fails harmlessly once the account is gone.
  await login.auth.signOut({ scope: 'local' }).catch(() => {});
  await login.auth.dispose?.();
}

// What the sign-out screen says and offers. With changes or pictures that have not reached the cloud, it says they
// stay on this device, since signing out stops sync here until the same account signs in again.
export function signOutPrompt({ pendingChanges = false, waitingImages = 0 } = {}) {
  const unsynced = Boolean(pendingChanges) || waitingImages > 0;
  return { unsynced, detail: unsynced ? t.signOutUnsynced : t.signOutDetail, confirm: unsynced ? t.signOutAnyway : t.signOut };
}

const transientCaches = ['noticas-shares', 'noticas-reminder-actions'];

export async function clearTransientCaches() {
  if (typeof caches === 'undefined') return;
  await Promise.all(transientCaches.map(name => caches.delete(name).catch(() => {})));
}

/**
 * Stops the open workspace before clearing local account data and transient caches, then leaves the workspace.
 * Stopping first prevents in-flight sync/record/edit callbacks from resurrecting cleared keys or IDB records,
 * and clearing transient caches here ensures sign-outs with unsynced work or from another tab don't reload
 * before caches are wiped.
 * @param {{
 *   id: string,
 *   account: { id: string | null, hasUnsyncedWork: (() => boolean) | null, closeWorkspace: (() => void) | null },
 *   resettingPassword: boolean,
 *   forgetAccount: (id: string) => void,
 *   removeDeviceKey: (id: string) => Promise<unknown>,
 *   clearAccountData: (id: string) => Promise<unknown>,
 *   clearCaches?: () => Promise<unknown>,
 *   leaveWorkspace: () => void,
 * }} options
 */
export async function endAccountSession({
  id, account: current, resettingPassword, forgetAccount, removeDeviceKey, clearAccountData,
  clearCaches = clearTransientCaches, leaveWorkspace,
}) {
  const unsynced = Boolean(current.hasUnsyncedWork?.());
  current.closeWorkspace?.();
  current.closeWorkspace = null;
  current.id = null;
  forgetAccount(id);
  if (!resettingPassword) {
    if (unsynced) {
      await removeDeviceKey(id).catch(() => {});
      await clearCaches().catch(() => {});
    } else {
      await clearAccountData(id).catch(() => {});
    }
  } else {
    await clearCaches().catch(() => {});
  }
  leaveWorkspace();
}

// `beforeSignOut` can stop server-side work for this device while the session still works.
/**
 * @param {Pick<SupabaseClient['auth'], 'signOut'>} auth @param {(() => boolean) | null} prepareToLeave Null until the board is up.
 * @param {() => void} onSignedOut
 * @param {() => unknown} [beforeSignOut]
 * @returns {Promise<string | null>} What to tell the person when it didn't work.
 */
export async function signOutAccount(auth, prepareToLeave, onSignedOut, beforeSignOut) {
  if (prepareToLeave && !prepareToLeave()) return t.accountSaveBeforeSignOut;
  if (beforeSignOut) await Promise.race([Promise.resolve().then(beforeSignOut).catch(() => {}), new Promise(done => setTimeout(done, 3000))]);
  try {
    const { error } = await auth.signOut({ scope: 'local' });
    if (!error) {
      await clearTransientCaches();
      onSignedOut();
      return null;
    }
  } catch { /* Keep the workspace open so the user can try again. */ }
  return `${t.signOutFailed}. ${t.signOutRetry}`;
}
