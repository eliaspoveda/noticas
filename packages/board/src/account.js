import { copy as t } from './text.js';

// The authenticated entry point sets this when opening the active account.
/**
 * @type {{
 *   id: string | null, email: string, name: string, initial: string, client: any,
 *   verifySession: ((...args: any[]) => any) | null,
 *   signOut: ((...args: any[]) => any) | null,
 *   deleteAccount: ((...args: any[]) => any) | null,
 *   closeWorkspace: ((...args: any[]) => any) | null,
 *   beforeSignOut: ((...args: any[]) => any) | null,
 *   prepareToLeave: ((...args: any[]) => any) | null,
 *   hasUnsyncedWork: ((...args: any[]) => any) | null,
 *   changePassword: ((...args: any[]) => any) | null,
 *   resetPassword: ((...args: any[]) => any) | null,
 *   canRecoverNotes: ((...args: any[]) => any) | null,
 *   requestEmailChange: ((...args: any[]) => any) | null,
 *   confirmEmailChange: ((...args: any[]) => any) | null,
 *   finishEmailChange: ((...args: any[]) => any) | null,
 *   emailChangeUnfinished: boolean,
 *   setName: ((...args: any[]) => any) | null,
 * }}
 */
export const account = {
  id: null, email: '', name: '', initial: '', client: null, verifySession: null, signOut: null, deleteAccount: null, closeWorkspace: null, beforeSignOut: null,
  prepareToLeave: null, hasUnsyncedWork: null, changePassword: null, resetPassword: null, canRecoverNotes: null, requestEmailChange: null, confirmEmailChange: null, finishEmailChange: null, emailChangeUnfinished: false,
  setName: null,
};

/** What the account is called where a name is enough: its name, or its address while it has none. */
export const accountLabel = () => account.name || account.email;
/** The letter in the account's avatar. */
export const accountInitial = (name, email) => [...(name || email || '')][0] || '';

const deleteErrors = { expired: t.deleteAccountExpired, failed: t.deleteAccountFailed };

// Signs in again in a separate client, so account changes in Settings need the password and the open
// session stays untouched. The caller ends the returned client with endLogin. `credential` is what Auth knows as
// the account's password, which a password change has to send along as the current one.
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

// `beforeSignOut` can stop server-side work for this device while the session still works.
export async function signOutAccount(auth, prepareToLeave, onSignedOut, beforeSignOut) {
  if (!prepareToLeave()) return t.accountSaveBeforeSignOut;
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
