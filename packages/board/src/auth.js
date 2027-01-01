import { aboutHTML } from './about.js';
import { appearanceHTML, attachThemePicker, updateThemePicker } from './appearance.js';
import { account, accountInitial, clearTransientCaches, endAccountSession, endLogin, reauthenticate, signOutAccount } from './account.js';
import { createImageStore } from './image-store.js';
import { clearRecords } from './list-records.js';
import { supabaseUrl, publishableKey } from './auth-config.js';
import {
  accountName, deriveAccountKeys, followSessionTime, normalizeAccountEmail, rememberDeviceKey, removeDeviceKey, trustedDeviceKey,
  trustSavedSession, workspaceStorageKey,
} from './auth-core.js';
import {
  accountNameOf, accountNameUpdate, changeAccountCredentials, emailChangeRequest, emailChangeUnfinished, hasPasswordKey, minimumPasswordLength,
  passwordKeyEmail, unlockPasswordKey,
} from './account-keys.js';
import { copy as t, escapeHTML as e, phrases as p } from './text.js';
import { fieldProblem, passwordField, prepareAccountForm } from './password-field.js';
import { showRecovery } from './recovery.js';
import { dismissOnBackdrop } from './dialogs.js';
import { isAndroid } from './platform.js';
import { icon } from './icons.js';
import {
  androidLandingHTML, landingDemoHTML, landingHeaderHTML, landingIntroHTML, startLandingDemo, startLandingHeadline,
} from './landing.js';
import { downloadPageHTML, isDownloadPage } from './download.js';
import {
  authUnavailable, forgetPendingCode, pendingEmailCode, rememberPendingCode, selfServiceForms,
} from './self-service-auth.js';
import { startReleaseWatch } from './release-update.js';
import { checkAndroidRelease } from './android-update.js';
import { offerInviteEmailStop } from './invite-email-stop.js';
import { prefersReducedMotion, revealScreen } from './motion.js';
import { find, findAll, part } from './dom.js';
import {
  LOCAL_MODE_KEY, clearLocalWorkspaceData, disableLocalMode, enableLocalMode, hasSavedLocalUserContent, isLocalModeEnabled,
  migrateLocalWorkspaceToAccount, setAuthHandoff, takeAuthHandoff,
} from './local-mode.js';
import './focus.js';

/**
 * @typedef {import('./account.js').SupabaseClient} SupabaseClient
 * @typedef {import('./account.js').User} User
 * @typedef {import('./account.js').RequestErrors} RequestErrors
 * @typedef {typeof import('./supabase.js')} Supabase
 * @typedef {import('./supabase.js').Session} Session
 *
 * @typedef {{ email: HTMLInputElement, password: HTMLInputElement }} SignInFields
 * @typedef {{ name?: string, status?: number, code?: string, message?: string } | null | undefined} AuthFailure
 * @typedef {{ id: string, email: string, name: string, initial: string, emailChangeUnfinished?: boolean, freshToken?: boolean }} Profile
 *   The account as this device knows it. With `freshToken`, its saved session has time left.
 * @typedef {{ profile?: Profile | null, verified?: boolean, message?: string }} SessionCheck
 *   `verified` when the server vouched for the session, and `message` when it couldn't or wouldn't.
 *
 * @typedef {'landing' | 'sign-in' | 'create'} AuthView
 * @typedef {object} SignInDetails
 * @property {string} [email] What the form starts with.
 * @property {string} [notice]
 * @property {boolean} [deleted] The page is about to say an account was deleted.
 * @property {NonNullable<ReturnType<typeof pendingEmailCode>>} [resume] A code screen to open again.
 */

// A hosted release shell can also be reached directly from browser history.
if (!isAndroid && /^\/releases\/[a-f0-9]{24}(?:\/(?:index\.html)?)?$/.test(location.pathname)) {
  history.replaceState(history.state, '', '/' + location.search + location.hash);
}

const project = new URL(supabaseUrl).hostname.split('.')[0];
const sessionPrefix = `sb-${project}-auth-token`;
const activeKey = `${sessionPrefix}.active`;
const deletionNoticeKey = `${sessionPrefix}.deletion-notice`;
const userIdPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
/** @param {string} id */
const sessionKey = id => `${sessionPrefix}.${id}`;
/** @param {string} id */
const rememberedKey = id => `${sessionPrefix}.account.${id}`;
// The account's name, kept beside its address so both show while the device is offline.
/** @param {string} id */
const rememberedNameKey = id => `${sessionPrefix}.account-name.${id}`;
/** @param {string} id @param {string} name */
function rememberName(id, name) {
  try {
    if (name) localStorage.setItem(rememberedNameKey(id), name);
    else localStorage.removeItem(rememberedNameKey(id));
  } catch { /* The name is still shown in this tab. */ }
}
const app = part(document, '#app');
const startupScreen = part(app, '.startup-screen');

// Load @supabase/supabase-js on demand so unauthenticated visitors on the landing and download pages
// never wait for it before first paint.
const servedSupabase = () => /** @type {Window & { supabase?: Supabase }} */ (window).supabase;
/** @type {Promise<Supabase> | null} */
let supabaseReady = null;
function loadSupabase() {
  const loaded = servedSupabase();
  if (loaded) return Promise.resolve(loaded);
  if (!supabaseReady) {
    const src = new URL('./supabase.js', import.meta.url).href;
    supabaseReady = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = src;
      script.onload = () => {
        const supabase = servedSupabase();
        if (supabase) resolve(supabase);
        else reject(new Error('Supabase failed to load.'));
      };
      script.onerror = () => {
        supabaseReady = null;
        reject(new Error('Supabase failed to load.'));
      };
      document.head.append(script);
    });
  }
  return supabaseReady;
}

/** Without an account's `id`, a client whose session is never saved. @param {string} [id] */
async function createClient(id, autoRefreshToken = false) {
  const supabase = await loadSupabase();
  return supabase.createClient(supabaseUrl, publishableKey, {
    auth: {
      storageKey: id ? sessionKey(id) : `${sessionPrefix}.login.${crypto.randomUUID()}`,
      persistSession: Boolean(id),
      autoRefreshToken,
      detectSessionInUrl: false,
    },
    global: {
      fetch: (/** @type {RequestInfo | URL} */ input, /** @type {RequestInit | undefined} */ options) => fetch(input, {
        ...options,
        cache: 'no-store',
        signal: options?.signal
          ? AbortSignal.any([options.signal, AbortSignal.timeout(12000)])
          : AbortSignal.timeout(12000),
      }),
    },
  });
}

// Local auth development serves source files directly, without an offline cache.
// The hosted Android app looks for a newer version on the download page when it opens and as it comes back to the
// front, at most every few hours.
if (isAndroid) {
  void checkAndroidRelease();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void checkAndroidRelease(); });
}
if (!isAndroid && 'serviceWorker' in navigator && new URL(supabaseUrl).hostname !== '127.0.0.1') {
  navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then(async registration => {
    startReleaseWatch(registration);
    if (!navigator.onLine || !registration.active || registration.installing) return;
    // The page can load a newer release before its worker has cached the shell.
    const shell = new URL('../', import.meta.url).href;
    if (!await caches.match(shell)) await registration.update();
  }).catch(() => {});
}

/** @param {string} id @returns {Profile | null} */
function rememberedAccount(id) {
  if (!localStorage.getItem(sessionKey(id))) return null;
  const email = localStorage.getItem(rememberedKey(id));
  if (email === null) return null;
  const name = accountName(localStorage.getItem(rememberedNameKey(id))) || '';
  return { id, email, name, initial: accountInitial(name, email) };
}

/** @param {string} id @returns {Profile | null} */
function cachedWorkspaceProfile(id) {
  try {
    const profile = rememberedAccount(id);
    if (!profile) return null;
    const session = JSON.parse(localStorage.getItem(sessionKey(id)) ?? 'null');
    if (typeof session?.access_token !== 'string' || !session.access_token || session.user?.id !== id || session.user.is_anonymous) return null;
    if (localStorage.getItem(workspaceStorageKey(id)) !== null) {
      const freshToken = typeof session.expires_at === 'number' && session.expires_at * 1000 > Date.now() + 30_000;
      return { ...profile, freshToken };
    }
  } catch { /* Use the regular sign-in check if the cached session cannot be read. */ }
  return null;
}

/** @param {string} id */
function forgetAccount(id) {
  try {
    localStorage.removeItem(rememberedKey(id));
    localStorage.removeItem(rememberedNameKey(id));
    if (localStorage.getItem(activeKey) === id) localStorage.setItem(activeKey, '');
  } catch { /* Storage can be disabled. */ }
}

/** @param {string} id */
function clearDeletedWorkspace(id) {
  const prefix = `noticas.account.${id}.`;
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith(prefix)) localStorage.removeItem(key);
  }
  const tokenKey = sessionKey(id);
  for (const key of [tokenKey, `${tokenKey}-user`, `${tokenKey}-code-verifier`]) localStorage.removeItem(key);
}

function selectedAccount() {
  try {
    const id = localStorage.getItem(activeKey) ?? '';
    return userIdPattern.test(id) ? id : '';
  } catch { return ''; }
}

// Why the server refused to delete the account, as its answer names it.
/** @param {Response} response */
async function deleteRefusal(response) {
  try { return (await response.clone().json())?.code; }
  catch { return undefined; }
}

/** @param {string} id @param {SupabaseClient} client */
async function deleteRemoteAccount(id, client) {
  if (!navigator.onLine) return t.deleteAccountOffline;
  const { data: { session }, error: sessionError } = await client.auth.getSession();
  if (authUnavailable(sessionError)) return t.deleteAccountFailed;
  if (sessionError || session?.user.id !== id) return t.deleteAccountExpired;
  const { data, error, response } = await client.functions.invoke('delete-account', {
    headers: { Authorization: `Bearer ${session.access_token}` },
  });
  if (response?.status === 403 && await deleteRefusal(response) === 'password_changed_recently') return t.deleteAccountPasswordChanged;
  if (response?.status === 401 || response?.status === 403) return t.deleteAccountExpired;
  return error || data?.deleted !== true ? t.deleteAccountFailed : null;
}

/** @param {string} id */
async function clearAccountData(id) {
  let notice = 'deleted';
  try { clearDeletedWorkspace(id); } catch { notice = 'local-data-remains'; }
  try { await removeDeviceKey(id); } catch { notice = 'local-data-remains'; }
  try { await createImageStore(id).clear(); } catch { notice = 'local-data-remains'; }
  // The shared lists this device held, which are kept opened like the workspace.
  try { await clearRecords(id); } catch { notice = 'local-data-remains'; }
  try { await clearTransientCaches(); } catch { /* Best-effort cache cleanup. */ }
  return notice;
}

// Password reset can delete the account from the sign-in page, where no workspace is open.
/** @param {SupabaseClient} client @param {string} id */
async function deleteVerifiedAccount(client, id) {
  const error = await deleteRemoteAccount(id, client);
  if (error) return { error };
  const notice = await clearAccountData(id);
  forgetAccount(id);
  return { localDataRemains: notice !== 'deleted' };
}

/** @param {string} id @param {SupabaseClient} client @param {{ isCurrent?: () => boolean }} [options] @returns {Promise<SessionCheck>} */
async function checkSession(id, client, { isCurrent = () => true } = {}) {
  /** @type {{ user: User | null } | undefined} */
  let data;
  /** @type {AuthFailure} */
  let error;
  if (navigator.onLine) {
    try { ({ data, error } = await client.auth.getUser()); }
    catch { error = { name: 'AuthRetryableFetchError' }; }
    if (!error && data?.user?.id === id && !data.user.is_anonymous) {
      const email = data.user.email?.trim() || '';
      const name = accountNameOf(data.user);
      if (isCurrent()) {
        try { localStorage.setItem(rememberedKey(id), email); } catch { /* Online access is still available. */ }
        rememberName(id, name);
      }
      const profile = { id, email, name, initial: accountInitial(name, email), emailChangeUnfinished: emailChangeUnfinished(data.user) };
      return { profile, verified: true };
    }
  }
  if (!navigator.onLine || authUnavailable(error)) {
    let profile;
    try { profile = rememberedAccount(id); } catch { /* Offline access requires local storage. */ }
    return { profile, message: t.signInUnavailable };
  }
  if (isCurrent()) forgetAccount(id);
  return { message: error?.name === 'AuthSessionMissingError' ? '' : t.accountSessionExpired };
}

function leaveWorkspace() {
  account.closeWorkspace?.();
  account.hasUnsyncedWork = null;
  account.id = null;
  app.replaceChildren(startupScreen);
  if (!isAndroid) {
    const { noticasOverlay, noticasTask, noticasImageViewer, noticasImageEditor, ...entry } = history.state || {};
    history.replaceState(entry, '');
  }
  for (const dialog of /** @type {NodeListOf<HTMLDialogElement>} */ (document.querySelectorAll('dialog[open]'))) dialog.close();
  location.reload();
}

/** @param {NonNullable<AuthFailure>} error @param {RequestErrors} errors */
function credentialUpdateError(error, { expired, failed }) {
  if (error.status === 429) return t.codeRateLimit;
  if (error.code === 'current_password_invalid') return t.passwordRejected;
  if (error.code === 'same_password') return t.samePassword;
  if (error.code === 'weak_password') return t.passwordTooWeak;
  if (error.name === 'AuthSessionMissingError' || ['session_not_found', 'session_expired'].includes(error.code ?? '')) return expired;
  return failed;
}

/** @param {Profile} profile @param {SupabaseClient} client @param {{ verifyInBackground?: boolean }} [options] */
async function openWorkspace({ id, email, name = '', initial, emailChangeUnfinished: unfinished = false, freshToken = false }, client, { verifyInBackground = false } = {}) {
  Object.assign(account, {
    localMode: false, openAuth: null, clearLocalWorkspace: null,
    // When the cached JWT is still fresh, let the first sync run in parallel with background session verification
    // instead of blocking on a serial getUser() round-trip.
    id, email, name, initial, client, verifySession: verifyInBackground && !freshToken ? verifySession : null, emailChangeUnfinished: unfinished,
  });
  // The trash counts its days by a time the server has vouched for: the saved session's, then each renewed one's.
  try { trustSavedSession(localStorage.getItem(sessionKey(id))); } catch { /* The client's own reading follows. */ }
  followSessionTime(client);
  let verified = false;
  /** @type {Promise<boolean> | null} */
  let verification = null;
  let deleting = false;

  async function verifySession() {
    if (account.id !== id) return false;
    if (verified) return true;
    if (!navigator.onLine) return false;
    // Startup and sync can share the same request. Sync retries if auth is temporarily unavailable.
    verification ??= checkSession(id, client, { isCurrent: () => account.id === id && !ending && !deleting }).then(result => {
      if (account.id !== id) return false;
      if (!result.profile) sessionEnded();
      if (result.verified && result.profile) {
        account.email = result.profile.email;
        // A name given on another device shows here from the next time the board is drawn.
        account.name = result.profile.name;
        account.initial = result.profile.initial;
        account.emailChangeUnfinished = Boolean(result.profile.emailChangeUnfinished);
      }
      verified = Boolean(result.verified);
      return verified;
    }).finally(() => { verification = null; });
    return verification;
  }

  let resettingPassword = false;
  let ending = false;

  async function sessionEnded() {
    if (account.id !== id || deleting || ending) return;
    ending = true;
    await endAccountSession({
      id, account, resettingPassword, forgetAccount, removeDeviceKey, clearAccountData, leaveWorkspace,
    });
  }

  function checkSessionRemoval() {
    try { if (localStorage.getItem(sessionKey(id)) !== null) return; } catch { /* Fall back to the auth event. */ }
    sessionEnded();
  }
  window.addEventListener('pageshow', event => {
    if (event.persisted && account.id) checkSessionRemoval();
  });
  const signOut = () => signOutAccount(client.auth, account.prepareToLeave, sessionEnded, () => account.beforeSignOut?.());
  account.signOut = signOut;
  account.deleteAccount = async ({ password }) => {
    deleting = true;
    /** @type {SupabaseClient | null} */
    let login = null;
    try {
      if (!navigator.onLine) return t.deleteAccountOffline;
      const result = await reauthenticate({
        createClient, deriveAccountKeys, id, email: normalizeAccountEmail(account.email || ''), password,
      });
      if (result.error !== undefined) return result.error;
      login = result.client;
      const error = await deleteRemoteAccount(id, login);
      if (error) return error;
      // Deleting the account already ended the extra session on the server.
      await login.auth.dispose?.();
      login = null;

      account.closeWorkspace?.();
      account.closeWorkspace = null;
      await client.auth.signOut({ scope: 'local' }).catch(() => {});
      const notice = await clearAccountData(id);
      try { sessionStorage.setItem(deletionNoticeKey, notice); } catch { /* Sign out even if the notice cannot be saved. */ }
    } catch { return t.deleteAccountFailed; }
    finally {
      deleting = false;
      if (login) await endLogin(login);
    }
    sessionEnded();
    return null;
  };
  const passwordErrors = { expired: t.changePasswordExpired, failed: t.changePasswordFailed };
  const emailErrors = { expired: t.changeEmailExpired, failed: t.changeEmailFailed };

  /** @param {string} address */
  function rememberEmail(address) {
    account.email = address;
    account.initial = accountInitial(account.name, address);
    try { localStorage.setItem(rememberedKey(id), address); } catch { /* The new email is still shown in this tab. */ }
  }

  // Confirms the password with a separate sign-in and opens the workspace key it protects. The
  // changes themselves go through the open session, because a new password ends every other one.
  // Auth can be set to change a password only when given the current one, so each change sends `credential`.
  /**
   * @param {string} password @param {RequestErrors} errors
   * @returns {Promise<{ error: string } | { error?: undefined, key: CryptoKey, user: User, credential: string }>}
   */
  async function confirmPassword(password, errors) {
    const result = await reauthenticate({
      createClient, deriveAccountKeys, id, email: normalizeAccountEmail(account.email || ''), password, errors,
    });
    if (result.error !== undefined) return result;
    try {
      const key = await unlockPasswordKey(result.user, result.wrappingKey).catch(() => null);
      return key ? { key, user: result.user, credential: result.credential } : { error: t.accountNotesLocked };
    } finally { await endLogin(result.client); }
  }

  // The name is optional, and '' takes it away. It is saved through the open session: it protects nothing.
  account.setName = async value => {
    const name = accountName(value);
    if (name === null) return t.nameInvalid;
    if (name === account.name) return null;
    if (!navigator.onLine) return t.nameOffline;
    try {
      const { error } = await client.auth.updateUser(accountNameUpdate(name));
      if (error) return error.status === 429 ? t.codeRateLimit : t.nameFailed;
    } catch { return t.nameFailed; }
    account.name = name;
    account.initial = accountInitial(name, account.email);
    rememberName(id, name);
    return null;
  };

  account.changePassword = async ({ password, newPassword }) => {
    if (!navigator.onLine) return t.changePasswordOffline;
    const length = [...newPassword].length;
    if (length < minimumPasswordLength) return p.passwordTooShort(length, minimumPasswordLength);
    try {
      const confirmed = await confirmPassword(password, passwordErrors);
      if (confirmed.error !== undefined) return confirmed.error;
      const { key, user, credential } = confirmed;
      const credentials = await changeAccountCredentials(account.email, newPassword, key, user);
      const { error: saveError } = await client.auth.updateUser({ ...credentials, current_password: credential });
      return saveError ? credentialUpdateError(saveError, passwordErrors) : null;
    } catch { return passwordErrors.failed; }
  };

  // A forgotten password is reset with an email code on the sign-in page, where this device's saved
  // key keeps the notes unlocked. The code is sent first, so a failure leaves the person signed in.
  account.canRecoverNotes = () => trustedDeviceKey(id).then(Boolean, () => false);
  account.resetPassword = async () => {
    if (!navigator.onLine) return t.changePasswordOffline;
    const email = normalizeAccountEmail(account.email || '');
    if (!email) return passwordErrors.expired;
    const login = await createClient();
    try {
      const { error } = await login.auth.resetPasswordForEmail(email);
      if (error) return error.status === 429 ? t.codeRateLimit : passwordErrors.failed;
    } catch { return passwordErrors.failed; }
    finally { await login.auth.dispose(); }
    // Signing out reloads the app, which reopens the code screen.
    rememberPendingCode(email, 'recovery');
    resettingPassword = true;
    const error = await signOut();
    if (error) {
      resettingPassword = false;
      forgetPendingCode();
    }
    return error;
  };

  // The sign-in credential and the password envelope are derived from the email, so the new
  // address gets its own, prepared before the change and saved as soon as both codes are confirmed.
  account.requestEmailChange = async ({ email: requested, password }) => {
    if (!navigator.onLine) return { error: t.changeEmailOffline };
    const current = normalizeAccountEmail(account.email || '');
    const next = normalizeAccountEmail(requested);
    if (next === current) return { error: t.sameEmail };
    try {
      const confirmed = await confirmPassword(password, emailErrors);
      if (confirmed.error !== undefined) return { error: confirmed.error };
      const { key, user, credential } = confirmed;
      const credentials = await changeAccountCredentials(next, password, key);
      const { error: requestError } = await client.auth.updateUser(emailChangeRequest(user, next));
      if (requestError) return { error: credentialUpdateError(requestError, emailErrors) };
      // The password Auth holds until the new address's is saved: the one made from the current address.
      return { pending: { current, email: next, credentials, currentPassword: credential, confirmed: new Set() } };
    } catch { return { error: emailErrors.failed }; }
  };

  account.confirmEmailChange = async (pending, codes) => {
    if (!navigator.onLine) return t.changeEmailOffline;
    try {
      for (const address of [pending.current, pending.email]) {
        if (pending.confirmed.has(address)) continue;
        const { error } = await client.auth.verifyOtp({ email: address, token: codes[address].trim(), type: 'email_change' });
        if (error) {
          if (error.status === 429) return t.codeRateLimit;
          return authUnavailable(error) ? emailErrors.failed : t.codeRejected;
        }
        pending.confirmed.add(address);
      }
      const { data, error } = await client.auth.getUser();
      if (error || data.user?.id !== id) return authUnavailable(error) ? emailErrors.failed : emailErrors.expired;
      if (normalizeAccountEmail(data.user.email || '') !== pending.email) return emailErrors.failed;
      rememberEmail(pending.email);
      account.emailChangeUnfinished = true;
      const { error: saveError } = await client.auth.updateUser({ ...pending.credentials, current_password: pending.currentPassword });
      if (saveError) return credentialUpdateError(saveError, emailErrors);
      account.emailChangeUnfinished = false;
      return null;
    } catch { return emailErrors.failed; }
  };

  // Saves the new sign-in details if the email changed but they weren’t saved. The password is
  // checked by opening the envelope for the previous address, since signing in no longer works.
  account.finishEmailChange = async ({ password }) => {
    if (!navigator.onLine) return t.changeEmailOffline;
    try {
      const { data, error } = await client.auth.getUser();
      if (error || data.user?.id !== id) return authUnavailable(error) ? emailErrors.failed : emailErrors.expired;
      const { user } = data;
      rememberEmail(user.email?.trim() || '');
      if (!emailChangeUnfinished(user)) {
        account.emailChangeUnfinished = false;
        return null;
      }
      const previous = passwordKeyEmail(user);
      const { credential, wrappingKey } = await deriveAccountKeys(previous, password);
      const key = await unlockPasswordKey(user, wrappingKey, previous).catch(() => null);
      if (!key) return t.passwordRejected;
      const { error: saveError } = await client.auth.updateUser({
        ...await changeAccountCredentials(/** @type {string} */ (user.email), password, key), current_password: credential,
      });
      if (saveError) return credentialUpdateError(saveError, emailErrors);
      account.emailChangeUnfinished = false;
      return null;
    } catch { return emailErrors.failed; }
  };

  try {
    await import('./app.js');
    // Only tabs using this account close when its session is removed.
    client.auth.onAuthStateChange((event, session) => {
      if (session && session.user.id !== id) sessionEnded();
      else if (event === 'SIGNED_OUT' || (event === 'INITIAL_SESSION' && !session)) checkSessionRemoval();
    });
    window.addEventListener('storage', event => {
      if ((event.key === sessionKey(id) || event.key === null) && event.newValue === null) checkSessionRemoval();
    });
    if (verifyInBackground) {
      window.addEventListener('online', verifySession);
      void verifySession();
    }
  } catch (error) {
    account.id = null;
    account.initial = '';
    showRecovery(app, 'workspace');
    console.error(error);
  }
}

async function openLocalWorkspace() {
  Object.assign(account, {
    id: null, email: '', name: '', initial: '', client: null, verifySession: null,
    signOut: null, deleteAccount: null, changePassword: null, resetPassword: null,
    canRecoverNotes: null, requestEmailChange: null, confirmEmailChange: null,
    finishEmailChange: null, emailChangeUnfinished: false, setName: null,
    localMode: true,
    openAuth(/** @type {'sign-in' | 'create'} */ view) {
      if (account.prepareToLeave && !account.prepareToLeave()) return;
      setAuthHandoff(view);
      leaveWorkspace();
    },
    async clearLocalWorkspace() {
      account.closeWorkspace?.();
      account.closeWorkspace = null;
      account.localMode = false;
      await clearLocalWorkspaceData({ localImageStore: createImageStore('local') });
      await clearTransientCaches().catch(() => {});
      leaveWorkspace();
    },
  });
  void navigator.storage?.persist?.().catch(() => {});
  try {
    await import('./app.js');
    if (account.localMode) find(app, '#main')?.focus({ preventScroll: true });
    // Close this local-mode tab cleanly if another tab deletes local data or signs into an account.
    const checkLocalModeActive = () => {
      if (!account.localMode) return;
      if (!isLocalModeEnabled() || selectedAccount()) {
        account.localMode = false;
        leaveWorkspace();
      }
    };
    window.addEventListener('storage', event => {
      if (event.key === LOCAL_MODE_KEY || event.key === activeKey || event.key === null) checkLocalModeActive();
    });
    window.addEventListener('pageshow', event => {
      if (event.persisted) checkLocalModeActive();
    });
  } catch (error) {
    account.localMode = false;
    showRecovery(app, 'workspace');
    console.error(error);
  }
}

// Forgot password sits on the Password label's row, and the way to Create account is a line under the button.
const signInFields = `
  <div class="signin-fields">
    <label class="field-label" for="email">${t.email}</label>
    <input type="email" id="email" name="email" autocomplete="username" required>
    ${passwordField({ id: 'password',
      action: `<button type="button" class="text-button credential-forgot" data-self-service="reset">${t.forgotPassword}</button>` })}
    <div class="signin-error danger-text" role="alert"></div>
  </div>`;
const signInSubmit = `<button type="submit" class="primary-button is-solid">${t.signIn}</button>`;
const signInSwitch = `<p class="signin-switch">${t.newToNoticas}
  <button type="button" class="text-button" data-self-service="create">${t.createAccount}</button></p>`;
/** @param {string | undefined} notice */
const signInNotice = notice => notice ? `<p id="signin-notice" class="signin-hint" role="status">${e(notice)}</p>` : '';

/** @param {HTMLFormElement} form */
const fieldsOf = form => /** @type {SignInFields} */ (/** @type {unknown} */ (form.elements));

// Saves a session just confirmed by a password or an email code, then opens its board in place of the
// sign-in page. The wrapping key comes from the password and opens the account's notes. A saved session
// belongs to this device, so the caller must not sign it out; `error` is the message to show otherwise.
/**
 * @param {Session} session @param {CryptoKey} wrappingKey @param {() => boolean} canContinue
 * @param {{ fromSignUp?: boolean }} [options]
 * @returns {Promise<{ saved: boolean, error?: string }>}
 */
async function openConfirmedSession(session, wrappingKey, canContinue, { fromSignUp = false } = {}) {
  const { user } = session;
  const id = user?.id;
  if (!userIdPattern.test(id) || user.is_anonymous) return { saved: false, error: t.signInUnavailable };
  if (!hasPasswordKey(user)) return { saved: false, error: t.accountNotesLocked };
  const workspaceKey = await unlockPasswordKey(user, wrappingKey).catch(() => null);
  if (!canContinue()) return { saved: false };
  if (!workspaceKey) return { saved: false, error: t.accountNotesLocked };
  try { await rememberDeviceKey(id, workspaceKey); }
  catch { return { saved: false, error: t.accountKeyStorageFailed }; }
  if (!canContinue()) return { saved: false };
  const target = await createClient(id);
  let restored;
  try {
    const { data, error } = await target.auth.setSession(session);
    if (error || data.user?.id !== id || !localStorage.getItem(sessionKey(id))) return { saved: false, error: t.signInUnavailable };
    restored = data.user;
    localStorage.setItem(rememberedKey(id), restored.email?.trim() || '');
    rememberName(id, accountNameOf(restored));
    localStorage.setItem(activeKey, id);
  } catch { return { saved: false, error: t.signInUnavailable }; }
  // The workspace client takes over the saved session, and two clients must not share it.
  finally { await target.auth.dispose(); }
  if (!canContinue()) return { saved: true };
  // The session was just confirmed, so the board replaces this page without a reload or a second check.
  if (!isAndroid) setAuthView('landing');
  if (isLocalModeEnabled()) {
    try {
      await migrateLocalWorkspaceToAccount({
        accountId: id,
        fromSignUp,
        localImageStore: createImageStore('local'),
        accountImageStore: createImageStore(id),
      });
    } catch {
      disableLocalMode();
    }
  }
  const email = restored.email?.trim() || '';
  const name = accountNameOf(restored);
  await openWorkspace({ id, email, name, initial: accountInitial(name, email), emailChangeUnfinished: emailChangeUnfinished(restored) }, await createClient(id, true));
  // Focus was in the sign-in form, which the board replaced.
  if (account.id === id) find(app, '#main')?.focus({ preventScroll: true });
  return { saved: true };
}

/**
 * @param {HTMLFormElement} form
 * @param {SignInDetails & { message: string, showSignIn: (details?: SignInDetails) => void, showCreate: (email: string) => void }} options
 */
function bindAuthForm(form, { message, email, notice, resume, showSignIn, showCreate }) {
  // Warm up the Supabase client while the visitor fills out the form.
  void loadSupabase().catch(() => {});
  const fields = fieldsOf(form);
  if (email) fields.email.value = email;
  if (notice) fields.password.setAttribute('aria-describedby', 'signin-notice');
  if (email !== undefined || notice) fields[notice ? 'password' : 'email'].focus();

  const flows = selfServiceForms({
    panel: form.closest('[data-auth-panel]'), createClient, showSignIn, showAccountDeleted, deleteVerifiedAccount, openSession: openConfirmedSession,
  });
  part(form, '[data-self-service="create"]').onclick = () => showCreate(fields.email.value.trim());
  part(form, '[data-self-service="reset"]').onclick = () => flows.forgotPassword(fields.email.value.trim());
  bindSignIn(form, { message, verifyEmail: flows.verifyEmail });
  if (resume) flows.resumeCode(resume);
  return flows;
}

/**
 * @param {HTMLFormElement} form
 * @param {{ message?: string, verifyEmail: ReturnType<typeof selfServiceForms>['verifyEmail'] }} options
 */
function bindSignIn(form, { message = '', verifyEmail }) {
  prepareAccountForm(form);
  const { email, password } = fieldsOf(form);
  /** @type {HTMLButtonElement} */
  const submit = part(form, '[type="submit"]');
  const alert = part(form, '[role="alert"]');
  /** @type {NodeListOf<HTMLButtonElement>} */
  const actions = findAll(form, '[data-self-service]');
  alert.textContent = message;
  form.onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled) return;
    alert.textContent = fieldProblem(form);
    if (alert.textContent) return;
    const submittedEmail = normalizeAccountEmail(email.value);
    /** @type {SupabaseClient | null} */
    let login = null;
    let saved = false;
    let keepPassword = false;
    const canContinue = () => form.isConnected;
    submit.disabled = true;
    for (const action of actions) action.disabled = true;
    submit.textContent = t.signingIn;
    alert.textContent = '';
    try {
      login = await createClient();
      if (!canContinue()) return;
      const { credential, wrappingKey } = await deriveAccountKeys(submittedEmail, password.value);
      if (!canContinue()) return;
      const { data, error } = await login.auth.signInWithPassword({ email: submittedEmail, password: credential });
      if (!canContinue()) return;
      if (error?.code === 'email_not_confirmed') {
        verifyEmail(submittedEmail, password.value, { fromSignIn: true });
        return;
      }
      if (error?.status === 429) {
        keepPassword = true;
        alert.textContent = t.codeRateLimit;
        return;
      }
      if (error || !data.session || !userIdPattern.test(data.user?.id ?? '') || data.user.is_anonymous) {
        const unavailable = authUnavailable(error);
        keepPassword = unavailable;
        alert.textContent = unavailable ? t.signInUnavailable : t.signInRejected;
        return;
      }
      const result = await openConfirmedSession(data.session, wrappingKey, canContinue);
      saved = result.saved;
      if (result.error) alert.textContent = result.error;
    } catch {
      keepPassword = true;
      alert.textContent = t.signInUnavailable;
    } finally {
      if (login) {
        if (!saved) await login.auth.signOut({ scope: 'local' }).catch(() => {});
        await login.auth.dispose();
      }
      if (!keepPassword) password.value = '';
      submit.disabled = false;
      for (const action of actions) action.disabled = false;
      submit.textContent = t.signIn;
    }
  };
}

// The landing page, Sign in and Create account are pages of their own, the same on every screen size and on Android.
// On the web, which one is showing lives in history state, not the URL, because the URL can hold a share to open after
// signing in. Leaving the landing page adds a history entry, so browser Back returns to it; Sign in and Create account
// replace each other, so Back never steps between them.
const authViewKey = 'noticasAuth';
/** @returns {AuthView} */
function authView() {
  const view = history.state?.[authViewKey];
  return view === 'sign-in' || view === 'create' ? view : 'landing';
}
/** @param {AuthView} view @param {{ push?: boolean }} [options] */
function setAuthView(view, { push = false } = {}) {
  const entry = { ...history.state };
  delete entry[authViewKey];
  if (view !== 'landing') entry[authViewKey] = view;
  history[push ? 'pushState' : 'replaceState'](entry, '');
}
// Whether the history entry before this one is the landing page, so going home can step back to it.
let landingBehind = false;
// The page showing now, which Android's Back button reads.
/** @type {AuthView} */
let currentView = 'landing';

if (!isAndroid) window.addEventListener('popstate', () => {
  if (!app.querySelector('.signin-page')) return;
  // Back from Sign in opened on the download page returns to it.
  if (isDownloadPage()) {
    showDownload({ signedIn: false });
    return;
  }
  const view = authView();
  landingBehind = view !== 'landing';
  if (view === 'landing') forgetPendingCode();
  showSignIn('', undefined, view);
});

/** @param {AuthView} view @param {SignInDetails} [details] */
function goTo(view, details) {
  if (view === 'landing') forgetPendingCode();
  if (!isAndroid) {
    if (view === 'landing' && landingBehind) {
      // The popstate listener shows the landing page.
      history.back();
      return;
    }
    const push = currentView === 'landing' && view !== 'landing';
    setAuthView(view, { push });
    landingBehind = push || (landingBehind && view !== 'landing');
  }
  showSignIn('', details, view);
}

const landingHTML = () => isAndroid ? androidLandingHTML() : `${landingHeaderHTML()}<div class="landing-layout"><div class="landing-copy">
      ${landingIntroHTML()}
      <div class="landing-actions">
        <button type="button" class="primary-button is-solid" data-landing="create">${t.createAccount}${icon('chevron-right')}</button>
        <button type="button" class="secondary-button" data-landing="sign-in">${t.signIn}</button>
      </div>
      <p class="landing-local"><button type="button" class="text-button" data-landing="local">${t.useWithoutAccount}</button></p>
    </div>${landingDemoHTML()}</div>`;

// One narrow column: the brand, which leads back to the landing page (or local workspace when opened from it),
// then the form. Code and reset screens replace the form in the same place.
/** @param {string | undefined} notice @param {boolean} [fromLocal] */
const authPageHTML = (notice, fromLocal = false) => `<div class="signin-column">
      <header class="signin-header">
        <button type="button" class="signin-brand signin-home" data-auth-home aria-label="${fromLocal ? t.backToLocalWorkspace : t.noticasHome}">
          <img src="./favicon.svg#brand" alt="" width="28" height="28"> Noticas</button>
        ${fromLocal ? `<button type="button" class="text-button signin-local-back" data-auth-home>${t.backToLocalWorkspace}</button>` : ''}
      </header>
      <div data-auth-panel>
        <form class="signin-form" aria-labelledby="signin-title">
          <h1 id="signin-title" tabindex="-1">${t.signIn}</h1>
          ${signInNotice(notice)}${signInFields}${signInSubmit}${signInSwitch}
        </form>
      </div>
    </div>`;

// The footer of the pages shown before signing in, and the Appearance and About dialogs it opens. The web pages also
// link to the download page; the Android app is already installed.
const pageFooterHTML = ({ download = !isAndroid } = {}) => `<footer class="signin-footer">
      <span>© ${new Date().getFullYear()} <a href="https://grupico.com" target="_blank" rel="noopener">Grupico</a></span>
      ${download ? `<a href="./download">${t.getTheApp}</a>` : ''}
      <button type="button" class="text-button" id="signin-appearance-button" data-open-appearance aria-haspopup="dialog">${t.appearance}</button>
      <button type="button" class="text-button" id="signin-about-button" aria-haspopup="dialog">${t.about}</button>
    </footer>
    <dialog id="signin-appearance" aria-labelledby="signin-appearance-title">${appearanceHTML({ headerClose: true, wide: true, titleId: 'signin-appearance-title' })}</dialog>
    <dialog id="signin-about" aria-labelledby="signin-about-title">${aboutHTML({ headerClose: true, titleId: 'signin-about-title' }, { showIdsToggle: false })}</dialog>`;

/** @param {HTMLDialogElement} dialog */
function bindModalDialog(dialog) {
  part(dialog, '[data-action="dialog.close"]').onclick = () => dialog.close();
  dismissOnBackdrop(dialog, () => dialog.close(), () => true);
}

function bindPageFooter() {
  /** @type {HTMLDialogElement} */
  const about = part(app, '#signin-about');
  /** @type {HTMLDialogElement} */
  const appearance = part(app, '#signin-appearance');
  part(app, '#signin-about-button').onclick = () => {
    about.showModal();
    part(about, '#signin-about-title').focus();
  };
  for (const button of findAll(app, '[data-open-appearance]')) {
    button.onclick = () => {
      updateThemePicker(appearance);
      appearance.showModal();
      part(appearance, '#signin-appearance-title').focus();
    };
  }
  bindModalDialog(about);
  bindModalDialog(appearance);
  attachThemePicker(appearance);
  return { about, appearance };
}

document.addEventListener('noticas-themechange', () => {
  /** @type {HTMLDialogElement | null} */
  const appearance = find(app, '#signin-appearance');
  if (appearance?.open) updateThemePicker(appearance);
});

// The download page is open to everyone: a signed-in visitor sees it too, and its header opens Noticas instead of
// Sign in. Its Sign in opens the Sign in page in place, at the site's root, so browser Back returns to the download page.
const pageTitle = document.title;
/** @param {{ signedIn: boolean }} options */
function showDownload({ signedIn }) {
  document.title = `${t.download.title} · Noticas`;
  const fromStartup = Boolean(app.querySelector('.startup-screen'));
  app.innerHTML = `<main id="main" class="signin-page signin-landing" tabindex="-1">
    ${downloadPageHTML({ signedIn })}
    ${pageFooterHTML({ download: false })}
  </main>`;
  if (fromStartup) revealScreen(find(app, '#main'));
  bindPageFooter();
  const signIn = find(app, '[data-download-sign-in]');
  if (signIn) signIn.onclick = () => {
    history.pushState({ [authViewKey]: 'sign-in' }, '', new URL('./', location.href));
    landingBehind = false;
    showSignIn('', undefined, 'sign-in');
  };
}

// Brief animated confirmation inside [data-auth-panel] after an account is deleted, before returning home.
function showAccountDeleted({ localDataRemains = false } = {}) {
  if (!isAndroid && !landingBehind) setAuthView('landing');
  if (!app.querySelector('[data-auth-panel]')) showSignIn('', { deleted: true });
  const panel = part(app, '[data-auth-panel]');
  panel.innerHTML = `<div class="auth-verified auth-deleted" role="status">
    <span class="auth-verified-mark" aria-hidden="true">${icon('check')}</span>
    <h1 id="auth-title" tabindex="-1">${t.accountDeletedTitle}</h1>
    <p class="signin-hint">${localDataRemains ? t.accountDeletedLocalError : t.accountDeletedDetail}</p>
    ${localDataRemains
      ? `<button type="button" class="secondary-button auth-deleted-action" data-auth-home>${t.backToNoticas}</button>`
      : '<span class="auth-deleted-progress" aria-hidden="true"></span>'}
  </div>`;
  const view = /** @type {HTMLElement} */ (panel.firstElementChild);
  const goHome = () => {
    if (view.isConnected) goTo('landing');
  };
  const action = find(view, '[data-auth-home]');
  if (action) action.onclick = goHome;
  part(view, 'h1').focus();
  if (!localDataRemains) {
    setTimeout(() => {
      if (!view.isConnected) return;
      const openDialog = app.querySelector('#signin-appearance[open], #signin-about[open]');
      if (openDialog) openDialog.addEventListener('close', goHome, { once: true });
      else goHome();
    }, prefersReducedMotion() ? 2000 : 2800);
  }
}

// A sign-in message or notice skips the landing page and shows Sign in.
let fromLocalAuth = false;
/** @param {string} [message] @param {SignInDetails} [details] @param {AuthView} [view] */
function showSignIn(message = '', details, view = message || details ? 'sign-in' : isAndroid ? 'landing' : authView()) {
  document.title = pageTitle;
  if (!isAndroid && !details?.deleted && authView() !== view) setAuthView(view);
  currentView = view;
  const landing = view === 'landing';
  const localReturn = !isAndroid && fromLocalAuth && isLocalModeEnabled();
  const effectiveNotice = details?.notice ?? (localReturn && view === 'sign-in' && hasSavedLocalUserContent() ? t.localMergeHint : undefined);
  const shouldReveal = Boolean(app.querySelector('.startup-screen, .auth-deleted'));
  app.innerHTML = `<main id="main" class="signin-page ${landing ? 'signin-landing' : 'signin-auth'}" tabindex="-1">
    ${landing ? landingHTML() : authPageHTML(effectiveNotice, localReturn)}
    ${pageFooterHTML()}
  </main>`;
  if (shouldReveal) revealScreen(find(app, '#main'));
  const { about, appearance } = bindPageFooter();
  if (isAndroid) {
    /** @type {Window & { noticasBack?: () => boolean }} */ (window).noticasBack = () => {
      if (appearance.open) {
        appearance.close();
        return true;
      }
      if (about.open) {
        about.close();
        return true;
      }
      if (currentView === 'landing') return false;
      // A code or reset screen steps back to Sign in; Sign in and Create account go back to the landing page.
      const back = find(app, '[data-auth-back]:not([data-auth-switch])');
      if (back) back.click();
      else goTo('landing');
      return true;
    };
  }
  if (landing) {
    const holdHeadline = startLandingHeadline(find(app, '.landing-headline'));
    startLandingDemo(find(app, '.landing-demo'), holdHeadline);
    for (const button of findAll(app, '[data-landing]')) {
      button.onclick = () => {
        if (button.dataset.landing === 'local') {
          enableLocalMode();
          setAuthView('landing');
          void openLocalWorkspace();
          return;
        }
        goTo(/** @type {AuthView} */ (button.dataset.landing));
      };
    }
    return;
  }
  for (const home of findAll(app, '[data-auth-home]')) {
    home.onclick = () => {
      if (localReturn) {
        forgetPendingCode();
        fromLocalAuth = false;
        setAuthView('landing');
        void openLocalWorkspace();
      } else {
        goTo('landing');
      }
    };
  }
  if (details?.deleted) return;
  /** @type {HTMLFormElement} */
  const form = part(app, 'form');
  const flows = bindAuthForm(form, {
    message, ...details, notice: effectiveNotice,
    showSignIn: options => goTo('sign-in', options),
    showCreate: email => goTo('create', { email }),
  });
  if (view === 'create') flows.createAccount(details?.email ?? '', { switchTo: { prompt: t.haveAccount, label: t.signIn } });
  else if (details?.email === undefined && !details?.notice && !message) fieldsOf(form).email.focus();
}

// The link in an invite email that stops further ones asks its question over whatever opens.
if (!isAndroid) offerInviteEmailStop({ endpoint: `${supabaseUrl}/functions/v1/invite-email` });

const selectedId = selectedAccount();
if (!isAndroid && isDownloadPage()) showDownload({ signedIn: Boolean(selectedId || isLocalModeEnabled()) });
else if (selectedId) {
  const cached = cachedWorkspaceProfile(selectedId);
  const client = await createClient(selectedId, true);
  if (cached) await openWorkspace(cached, client, { verifyInBackground: true });
  else {
    const { profile, message, verified } = await checkSession(selectedId, client);
    if (profile) await openWorkspace(profile, client, { verifyInBackground: !verified });
    else {
      await client.auth.dispose();
      showSignIn(message);
    }
  }
} else if (!isAndroid && isLocalModeEnabled()) {
  const handoff = takeAuthHandoff();
  const resume = pendingEmailCode();
  if (handoff || resume) {
    fromLocalAuth = true;
    showSignIn('', resume ? { resume } : undefined, handoff ?? 'sign-in');
  } else {
    await openLocalWorkspace();
  }
} else {
  let deletionResult;
  try {
    deletionResult = sessionStorage.getItem(deletionNoticeKey);
    sessionStorage.removeItem(deletionNoticeKey);
  } catch { /* The sign-in page is still available. */ }
  if (deletionResult === 'deleted' || deletionResult === 'local-data-remains') {
    forgetPendingCode();
    showAccountDeleted({ localDataRemains: deletionResult === 'local-data-remains' });
  } else {
    // A code screen open before the app reloaded comes back.
    const resume = pendingEmailCode();
    showSignIn('', resume ? { resume } : undefined);
  }
}
