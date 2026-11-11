// The authenticated entry point sets this when opening the active account.
export const account = {
  id: null, email: '', initial: '', client: null, verifySession: null, signOut: null, deleteAccount: null, closeWorkspace: null,
  showSwitcher: null, hasOtherAccounts: null, prepareSwitch: null, passwordSync: false,
  pairingRequest: null, showPairingApproval: null,
};
