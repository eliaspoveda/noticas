import { normalizeAccountEmail, openQrSignIn, QrSignInAnsweredError } from './core.js';
import { copy as t } from './text.js';

/**
 * What to say when signing in by QR code stopped on an error: its own words where the error says what happened,
 * `otherwise` where it doesn't.
 * @param {any} error
 * @param {string} otherwise
 */
export function qrFailure(error, otherwise) {
  // Someone else who saw the code answered it before the device that showed it. This device refused; a slow
  // connection looks nothing like it, so it is not said as one.
  if (error instanceof QrSignInAnsweredError) return t.qrAnsweredByOther;
  // The server lets an account have a few sign-ins going at once and refuses more until some have run out.
  if (error?.code === '54000') return t.qrTooMany;
  return globalThis.navigator?.onLine === false ? t.qrSignInOffline : otherwise;
}

/**
 * The last step on the device signing in by QR code. Opens the answer, names the account it is for and asks before
 * anything is used: the sign-in token is spent, and the workspace key handed on, only after `confirm` says yes. The
 * address shown is the one the other device wrote, so the session the token gives must be for that same account and
 * address, or it is refused.
 *
 * Throws if the answer isn't from the device whose digits this one showed.
 * @param {{
 *   exchange: import('./core.js').QrSignInExchange, envelope: string, login: any,
 *   confirm: (email: string) => boolean | Promise<boolean>,
 * }} options
 * @returns {Promise<{ declined: true } | { error: any } | { switched: true } | { session: any, key: CryptoKey }>}
 */
export async function takeQrSignInAnswer({ exchange, envelope, login, confirm }) {
  const answer = await openQrSignIn(exchange, envelope);
  if (await confirm(answer.email) !== true) return { declined: true };
  const { data, error } = await login.auth.verifyOtp({ token_hash: answer.token, type: 'magiclink' });
  if (error || !data?.session) return { error: error ?? null };
  const user = data.session.user;
  if (user?.id !== answer.user || normalizeAccountEmail(user.email ?? '') !== normalizeAccountEmail(answer.email)) return { switched: true };
  return { session: data.session, key: answer.key };
}
