// Deleting needs a sign-in from the last few minutes, so an old or stolen session cannot delete the account.
export const RECENT_SIGN_IN_SECONDS = 10 * 60;

// Auth records each sign-in method and when it happened in the token's `amr` claim. Refreshing the
// session keeps those times, so they show when the person last proved who they are.
// Call this only with a token that Auth has already verified.
export function signedInRecently(token: string, now = Date.now() / 1000): boolean {
  try {
    const payload = token.split('.')[1].replaceAll('-', '+').replaceAll('_', '/');
    const { amr } = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(payload), ch => ch.charCodeAt(0))));
    return Array.isArray(amr) && amr.some(entry => typeof entry?.timestamp === 'number'
      && entry.timestamp <= now + 60 && now - entry.timestamp <= RECENT_SIGN_IN_SECONDS);
  } catch {
    return false;
  }
}
