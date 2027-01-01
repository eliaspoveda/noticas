import { claimAccountCredentials, holdsCredentials } from './account-keys.js';

/**
 * Makes the account whose address was just proved by its code belong to the device that proved it. The session
 * that came with the code is the only one the account has, so only this device can do it.
 *
 * Auth keeps the first sign-up for an address and ignores later ones, so the account may hold a password and keys
 * that someone else chose. The server takes those away at the moment of the proof; this sets the person's own, and
 * replaces the earlier ones itself where the server has not been taught to. The account is read from the server
 * first, because the answer to the code can still show what the account held before.
 *
 * Returns the account as the server then has it and the key that opens it. Throws when it could not be done; the
 * session still works, so the same call can be made again.
 * @param {import('./account.js').SupabaseClient['auth']} auth the client signed in by the code
 * @param {{ email: string, password: string, trusted?: CryptoKey | null }} details
 */
export async function claimAccount(auth, { email, password, trusted = null }) {
  const read = async () => {
    const { data, error } = await auth.getUser();
    if (error || !data?.user) throw error ?? new Error('The account could not be read.');
    return data.user;
  };
  const { credentials, wrappingKey } = await claimAccountCredentials(email, password, await read(), trusted);
  if (!credentials) return { user: await read(), wrappingKey };
  let { error } = await auth.updateUser(credentials);
  // The password is already this one, so only the keys are left to save.
  if (error?.code === 'same_password') ({ error } = await auth.updateUser({ data: credentials.data }));
  if (error) throw error;
  let user = await read();
  if (!holdsCredentials(user, credentials)) {
    // The server keeps no keys on an account without a password, so keys that reached it before the password are
    // saved again now that it has one.
    ({ error } = await auth.updateUser({ data: credentials.data }));
    if (error) throw error;
    user = await read();
    if (!holdsCredentials(user, credentials)) throw new Error('The account’s keys could not be saved.');
  }
  return { user, wrappingKey };
}
