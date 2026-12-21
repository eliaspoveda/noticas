// Deleting needs a sign-in from the last few minutes, so an old or stolen session cannot delete the account.
export const RECENT_SIGN_IN_SECONDS = 10 * 60;
// A password that changed this recently proves nothing yet. A session opened with an emailed code can set a new
// password without the current one for as long as it lasts, so a stolen one can too, and a sign-in with that password
// looks like the owner's. The change ends every other session of the account, so the owner finds out and has this
// long to reset the password by email.
export const PASSWORD_SETTLE_SECONDS = 24 * 60 * 60;

/** What the server recorded for the account, in seconds since 1970. Null where nothing was recorded. */
export type AccountProofs = { passwordChangedAt: number | null };
export type SignInProof = 'recent' | 'password_changed' | 'none';

/** The account's row of noticas_account_proofs as times, or null when the time in it can't be read. */
export function accountProofs(row: { password_changed_at?: string | null } | null): AccountProofs | null {
  const passwordChangedAt = row?.password_changed_at == null ? null : Date.parse(row.password_changed_at) / 1000;
  return Number.isNaN(passwordChangedAt) ? null : { passwordChangedAt };
}

// Auth records each sign-in method and when it happened in the token's `amr` claim. Refreshing the
// session keeps those times, so they show when the person last proved who they are.
// Call this only with a token that Auth has already verified.
//
// 'recent' when one of those sign-ins is from the last few minutes and is a proof: a password that has not just
// changed, or a code sent to the account's address. 'password_changed' when the only recent sign-in is by a password
// that changed too recently. 'none' otherwise.
const MAILBOX_METHODS = new Set(['otp', 'magiclink', 'recovery', 'email', 'email/otp', 'email/signup']);

export function signInProof(token: string, proofs: AccountProofs, now = Date.now() / 1000): SignInProof {
  let amr: unknown;
  try {
    const payload = token.split('.')[1].replaceAll('-', '+').replaceAll('_', '/');
    ({ amr } = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(payload), ch => ch.charCodeAt(0)))));
  } catch {
    return 'none';
  }
  if (!Array.isArray(amr)) return 'none';
  const passwordSettled = proofs.passwordChangedAt === null || now - proofs.passwordChangedAt >= PASSWORD_SETTLE_SECONDS;
  let passwordChanged = false;
  for (const entry of amr) {
    const time = entry?.timestamp;
    if (typeof time !== 'number' || time > now + 60 || now - time > RECENT_SIGN_IN_SECONDS) continue;
    const method = typeof entry?.method === 'string' ? entry.method : '';
    if (MAILBOX_METHODS.has(method)) return 'recent';
    if (method === 'password') {
      if (passwordSettled) return 'recent';
      passwordChanged = true;
    }
  }
  return passwordChanged ? 'password_changed' : 'none';
}
