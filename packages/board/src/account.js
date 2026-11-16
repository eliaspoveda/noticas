import { copy as t } from './text.js';

// The authenticated entry point sets this when opening the active account.
export const account = {
  id: null, email: '', initial: '', client: null, verifySession: null, signOut: null, deleteAccount: null, closeWorkspace: null,
  showSwitcher: null, hasOtherAccounts: null, prepareToLeave: null,
};

// Signs in again in a separate client, so deleting from Settings needs the password and the open
// session stays untouched. The caller ends the returned client with endLogin.
export async function reauthenticate({ createClient, deriveAccountKeys, id, email, password }) {
  if (!email) return { error: t.deleteAccountExpired };
  const login = createClient();
  try {
    const { credential } = await deriveAccountKeys(email, password);
    const { data, error } = await login.auth.signInWithPassword({ email, password: credential });
    if (!error && data?.session && data.user?.id === id) return { client: login };
    await endLogin(login);
    if (error?.status === 429) return { error: t.codeRateLimit };
    if (error?.code === 'invalid_credentials' || (!error && data?.user)) return { error: t.deleteAccountPasswordRejected };
    return { error: t.deleteAccountFailed };
  } catch {
    await endLogin(login);
    return { error: t.deleteAccountFailed };
  }
}

export async function endLogin(login) {
  // Ends the extra session on the server too. It fails harmlessly once the account is gone.
  await login.auth.signOut({ scope: 'local' }).catch(() => {});
  await login.auth.dispose?.();
}

export async function signOutAccount(auth, prepareToLeave, onSignedOut) {
  if (!prepareToLeave()) return t.accountSaveBeforeSignOut;
  try {
    const { error } = await auth.signOut({ scope: 'local' });
    if (!error) {
      onSignedOut();
      return null;
    }
  } catch { /* Keep the workspace open so the user can try again. */ }
  return `${t.signOutFailed}. ${t.signOutRetry}`;
}
