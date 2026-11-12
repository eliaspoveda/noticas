import { copy as t } from './text.js';

// The authenticated entry point sets this when opening the active account.
export const account = {
  id: null, email: '', initial: '', client: null, verifySession: null, signOut: null, deleteAccount: null, closeWorkspace: null,
  showSwitcher: null, hasOtherAccounts: null, prepareToLeave: null, passwordSync: false,
  pairingRequest: null, showPairingApproval: null,
};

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
