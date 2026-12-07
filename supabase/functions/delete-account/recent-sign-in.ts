// Deleting needs a sign-in from the last few minutes, so an old or stolen session cannot delete the account.
export const RECENT_SIGN_IN_SECONDS = 10 * 60;
// A password that changed this recently proves nothing yet. A stolen session can be turned into one that sets a new
// password without the current one, and a sign-in with that password looks like the owner's. The change ends every
// other session of the account, so the owner finds out and has this long to reset the password by email.
export const PASSWORD_SETTLE_SECONDS = 24 * 60 * 60;
// A sign-in by a one-time code proves nothing while a sign-in token made for a signed-in device could have been
// that code: any session can ask for such a token (signing in by QR code), and Auth records both the same way.
// Longer than such a token lasts, which is the lifetime of an emailed code (otp_expiry, ten minutes).
export const SIGN_IN_TOKEN_SECONDS = 60 * 60;

/** What the server recorded for the account, in seconds since 1970. Null where nothing was recorded. */
export type AccountProofs = { passwordChangedAt: number | null, signInTokenAt: number | null };
export type SignInProof = 'recent' | 'password_changed' | 'none';

/** The account's row of noticas_account_proofs as times, or null when a time in it can't be read. */
export function accountProofs(row: { password_changed_at?: string | null, sign_in_token_at?: string | null } | null): AccountProofs | null {
  const seconds = (value: string | null | undefined) => value == null ? null : Date.parse(value) / 1000;
  const proofs = { passwordChangedAt: seconds(row?.password_changed_at), signInTokenAt: seconds(row?.sign_in_token_at) };
  return Number.isNaN(proofs.passwordChangedAt) || Number.isNaN(proofs.signInTokenAt) ? null : proofs;
}

// Auth records each sign-in method and when it happened in the token's `amr` claim. Refreshing the
// session keeps those times, so they show when the person last proved who they are.
// Call this only with a token that Auth has already verified.
//
// 'recent' when one of those sign-ins is from the last few minutes and is a proof: a password that has not just
// changed, or a code that cannot have been a token handed to a signed-in device. 'password_changed' when the only
// recent sign-in is by a password that changed too recently. 'none' otherwise.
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
    if (entry.method === 'password') {
      if (passwordSettled) return 'recent';
      passwordChanged = true;
    // A token made after the sign-in can't have been its code, but only the latest token's time is kept, and an
    // earlier one may have been. So any token since an hour before the sign-in rules the sign-in out.
    } else if (proofs.signInTokenAt === null || proofs.signInTokenAt < time - SIGN_IN_TOKEN_SECONDS) return 'recent';
  }
  return passwordChanged ? 'password_changed' : 'none';
}
