import { aboutHTML } from './about.js';
import { account, endLogin, reauthenticate, signOutAccount } from './account.js';
import { supabaseUrl, publishableKey, signupEnabled, passwordResetEnabled } from './auth-config.js';
import {
  deriveAccountKeys, normalizeAccountEmail, rememberDeviceKey, removeDeviceKey, trustedDeviceKey, workspaceStorageKey,
} from './core.js';
import {
  changeAccountCredentials, emailChangeRequest, emailChangeUnfinished, hasPasswordKey, minimumPasswordLength,
  passwordKeyEmail, unlockPasswordKey,
} from './account-keys.js';
import { copy as t, escapeHTML as e, phrases as p } from './text.js';
import { fieldProblem, passwordField, prepareAccountForm } from './password-field.js';
import { showRecovery } from './recovery.js';
import { isAndroid } from './platform.js';
import { icon } from './icons.js';
import { androidLandingHTML, landingDemoHTML, landingHeaderHTML, landingIntroHTML, startLandingDemo } from './landing.js';
import {
  authUnavailable, forgetPendingCode, pendingEmailCode, rememberPendingCode, selfServiceForms,
} from './self-service-auth.js';
import './focus.js';

// A hosted release shell can also be reached directly from browser history.
if (!isAndroid && /^\/releases\/[a-f0-9]{24}(?:\/(?:index\.html)?)?$/.test(location.pathname)) {
  history.replaceState(history.state, '', '/' + location.search + location.hash);
}

const project = new URL(supabaseUrl).hostname.split('.')[0];
const sessionPrefix = `sb-${project}-auth-token`;
const activeKey = `${sessionPrefix}.active`;
const deletionNoticeKey = `${sessionPrefix}.deletion-notice`;
const userIdPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const sessionKey = id => `${sessionPrefix}.${id}`;
const rememberedKey = id => `${sessionPrefix}.account.${id}`;
const app = document.querySelector('#app');
const startupScreen = app.querySelector('.startup-screen');

function createClient(id, autoRefreshToken = false) {
  return window.supabase.createClient(supabaseUrl, publishableKey, {
    auth: {
      storageKey: id ? sessionKey(id) : `${sessionPrefix}.login.${crypto.randomUUID()}`,
      persistSession: Boolean(id),
      autoRefreshToken,
      detectSessionInUrl: false,
    },
    global: {
      fetch: (input, options) => fetch(input, {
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
if (!isAndroid && 'serviceWorker' in navigator && new URL(supabaseUrl).hostname !== '127.0.0.1') {
  navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then(async registration => {
    if (!navigator.onLine || !registration.active || registration.installing) return;
    // The page can load a newer release before its worker has cached the shell.
    const shell = new URL('../', import.meta.url).href;
    if (!await caches.match(shell)) await registration.update();
  }).catch(() => {});
}

function rememberedAccount(id) {
  if (!localStorage.getItem(sessionKey(id))) return null;
  const email = localStorage.getItem(rememberedKey(id));
  return email === null ? null : { id, email, initial: [...email][0] || '' };
}

function cachedWorkspaceProfile(id) {
  try {
    const profile = rememberedAccount(id);
    if (!profile) return null;
    const session = JSON.parse(localStorage.getItem(sessionKey(id)));
    if (typeof session?.access_token !== 'string' || !session.access_token || session.user?.id !== id || session.user.is_anonymous) return null;
    if (localStorage.getItem(workspaceStorageKey(id)) !== null) return profile;
  } catch { /* Use the regular sign-in check if the cached session cannot be read. */ }
  return null;
}

function forgetAccount(id) {
  try {
    localStorage.removeItem(rememberedKey(id));
    if (localStorage.getItem(activeKey) === id) localStorage.setItem(activeKey, '');
  } catch { /* Storage can be disabled. */ }
}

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

async function deleteRemoteAccount(id, client) {
  if (!navigator.onLine) return t.deleteAccountOffline;
  const { data: { session }, error: sessionError } = await client.auth.getSession();
  if (authUnavailable(sessionError)) return t.deleteAccountFailed;
  if (sessionError || session?.user.id !== id) return t.deleteAccountExpired;
  const { data, error, response } = await client.functions.invoke('delete-account', {
    headers: { Authorization: `Bearer ${session.access_token}` },
  });
  if (response?.status === 401 || response?.status === 403) return t.deleteAccountExpired;
  return error || data?.deleted !== true ? t.deleteAccountFailed : null;
}

async function clearAccountData(id) {
  let notice = 'deleted';
  try { clearDeletedWorkspace(id); } catch { notice = 'local-data-remains'; }
  try { await removeDeviceKey(id); } catch { notice = 'local-data-remains'; }
  return notice;
}

// Password reset can delete the account from the sign-in page, where no workspace is open.
async function deleteVerifiedAccount(client, id) {
  const error = await deleteRemoteAccount(id, client);
  if (error) return { error };
  const notice = await clearAccountData(id);
  forgetAccount(id);
  return { notice: notice === 'deleted' ? t.accountDeleted : t.accountDeletedLocalError };
}

async function checkSession(id, client) {
  let data, error;
  if (navigator.onLine) {
    try { ({ data, error } = await client.auth.getUser()); }
    catch { error = { name: 'AuthRetryableFetchError' }; }
    if (!error && data?.user?.id === id && !data.user.is_anonymous) {
      const email = data.user.email?.trim() || '';
      try { localStorage.setItem(rememberedKey(id), email); } catch { /* Online access is still available. */ }
      const profile = { id, email, initial: [...email][0] || '', emailChangeUnfinished: emailChangeUnfinished(data.user) };
      return { profile, verified: true };
    }
  }
  if (!navigator.onLine || authUnavailable(error)) {
    let profile;
    try { profile = rememberedAccount(id); } catch { /* Offline access requires local storage. */ }
    return { profile, message: t.signInUnavailable };
  }
  forgetAccount(id);
  return { message: error?.name === 'AuthSessionMissingError' ? '' : t.accountSessionExpired };
}

function leaveWorkspace() {
  account.closeWorkspace?.();
  account.id = null;
  app.replaceChildren(startupScreen);
  if (!isAndroid) {
    const { noticasOverlay, noticasTask, ...entry } = history.state || {};
    history.replaceState(entry, '');
  }
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  location.reload();
}

function credentialUpdateError(error, { expired, failed }) {
  if (error.status === 429) return t.codeRateLimit;
  if (error.code === 'same_password') return t.samePassword;
  if (error.code === 'weak_password') return t.passwordTooWeak;
  if (error.name === 'AuthSessionMissingError' || ['session_not_found', 'session_expired'].includes(error.code)) return expired;
  return failed;
}

async function openWorkspace({ id, email, initial, emailChangeUnfinished: unfinished = false, newAccount = false }, client, { verifyInBackground = false } = {}) {
  Object.assign(account, {
    id, email, initial, client, verifySession: verifyInBackground ? verifySession : null, emailChangeUnfinished: unfinished,
    // A just-verified account is offered a recovery code right away, while the person is still setting up.
    offerRecoveryCode: newAccount,
  });
  let verified = false;
  let verification;
  let deleting = false;

  async function verifySession() {
    if (account.id !== id) return false;
    if (verified) return true;
    if (!navigator.onLine) return false;
    // Startup and sync can share the same request. Sync retries if auth is temporarily unavailable.
    verification ??= checkSession(id, client).then(result => {
      if (account.id !== id) return false;
      if (!result.profile) sessionEnded();
      if (result.verified) {
        account.email = result.profile.email;
        account.emailChangeUnfinished = result.profile.emailChangeUnfinished;
      }
      verified = Boolean(result.verified);
      return verified;
    }).finally(() => { verification = null; });
    return verification;
  }

  function sessionEnded() {
    if (account.id !== id || deleting) return;
    forgetAccount(id);
    leaveWorkspace();
  }

  function checkSessionRemoval() {
    try { if (localStorage.getItem(sessionKey(id)) !== null) return; } catch { /* Fall back to the auth event. */ }
    sessionEnded();
  }
  window.addEventListener('pageshow', event => {
    if (event.persisted && account.id) location.reload();
  });
  account.signOut = () => signOutAccount(client.auth, account.prepareToLeave, sessionEnded, () => account.beforeSignOut?.());
  account.deleteAccount = async ({ password }) => {
    deleting = true;
    let login = null;
    try {
      if (!navigator.onLine) return t.deleteAccountOffline;
      const result = await reauthenticate({
        createClient, deriveAccountKeys, id, email: normalizeAccountEmail(account.email || ''), password,
      });
      if (result.error) return result.error;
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

  function rememberEmail(address) {
    account.email = address;
    account.initial = [...address][0] || '';
    try { localStorage.setItem(rememberedKey(id), address); } catch { /* The new email is still shown in this tab. */ }
  }

  // Confirms the password with a separate sign-in and opens the workspace key it protects. The
  // changes themselves go through the open session, because a new password ends every other one.
  async function confirmPassword(password, errors) {
    const result = await reauthenticate({
      createClient, deriveAccountKeys, id, email: normalizeAccountEmail(account.email || ''), password, errors,
    });
    if (result.error) return result;
    try {
      const key = await unlockPasswordKey(result.user, result.wrappingKey).catch(() => null);
      return key ? { key, user: result.user } : { error: t.accountNotesLocked };
    } finally { await endLogin(result.client); }
  }

  account.changePassword = async ({ password, newPassword }) => {
    if (!navigator.onLine) return t.changePasswordOffline;
    const length = [...newPassword].length;
    if (length < minimumPasswordLength) return p.passwordTooShort(length, minimumPasswordLength);
    try {
      const { key, error } = await confirmPassword(password, passwordErrors);
      if (error) return error;
      const credentials = await changeAccountCredentials(account.email, newPassword, key);
      const { error: saveError } = await client.auth.updateUser(credentials);
      return saveError ? credentialUpdateError(saveError, passwordErrors) : null;
    } catch { return passwordErrors.failed; }
  };

  // A forgotten password is reset with an email code on the sign-in page, where this device's saved
  // key keeps the notes unlocked. The code is sent first, so a failure leaves the person signed in.
  if (passwordResetEnabled) {
    account.canRecoverNotes = () => trustedDeviceKey(id).then(Boolean, () => false);
    account.resetPassword = async () => {
      if (!navigator.onLine) return t.changePasswordOffline;
      const email = normalizeAccountEmail(account.email || '');
      if (!email) return passwordErrors.expired;
      const login = createClient();
      try {
        const { error } = await login.auth.resetPasswordForEmail(email);
        if (error) return error.status === 429 ? t.codeRateLimit : passwordErrors.failed;
      } catch { return passwordErrors.failed; }
      finally { await login.auth.dispose(); }
      // Signing out reloads the app, which reopens the code screen.
      rememberPendingCode(email, 'recovery');
      const error = await account.signOut();
      if (error) forgetPendingCode();
      return error;
    };
  }

  // The sign-in credential and the password envelope are derived from the email, so the new
  // address gets its own, prepared before the change and saved as soon as both codes are confirmed.
  account.requestEmailChange = async ({ email: requested, password }) => {
    if (!navigator.onLine) return { error: t.changeEmailOffline };
    const current = normalizeAccountEmail(account.email || '');
    const next = normalizeAccountEmail(requested);
    if (next === current) return { error: t.sameEmail };
    try {
      const { key, user, error } = await confirmPassword(password, emailErrors);
      if (error) return { error };
      const credentials = await changeAccountCredentials(next, password, key);
      const { error: requestError } = await client.auth.updateUser(emailChangeRequest(user, next));
      if (requestError) return { error: credentialUpdateError(requestError, emailErrors) };
      return { pending: { current, email: next, credentials, confirmed: new Set() } };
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
      const { error: saveError } = await client.auth.updateUser(pending.credentials);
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
      const { wrappingKey } = await deriveAccountKeys(previous, password);
      const key = await unlockPasswordKey(user, wrappingKey, previous).catch(() => null);
      if (!key) return t.passwordRejected;
      const { error: saveError } = await client.auth.updateUser(await changeAccountCredentials(user.email, password, key));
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

const signInFields = `
  <div class="signin-fields">
    <label class="field-label" for="email">${t.email}</label>
    <input type="email" id="email" name="email" autocomplete="username" required>
    ${passwordField({ id: 'password' })}
    <div class="signin-error danger-text" role="alert"></div>
  </div>`;
const signInSubmit = `<button type="submit" class="primary-button">${t.signIn}</button>`;
const signInActions = signupEnabled || passwordResetEnabled ? `<div class="signin-auth-actions">
  ${signupEnabled ? `<button type="button" class="text-button" data-self-service="create">${t.createAccount}</button>` : ''}
  ${passwordResetEnabled ? `<button type="button" class="text-button" data-self-service="reset">${t.forgotPassword}</button>` : ''}
</div>` : '';
const signInNotice = notice => notice ? `<p id="signin-notice" class="signin-hint" role="status">${e(notice)}</p>` : '';

// Saves a session just confirmed by a password or an email code, then opens its board in place of the
// sign-in page. The wrapping key comes from the password and opens the account's notes. A saved session
// belongs to this device, so the caller must not sign it out; `error` is the message to show otherwise.
async function openConfirmedSession(session, wrappingKey, canContinue, { newAccount = false } = {}) {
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
  const target = createClient(id);
  let restored;
  try {
    const { data, error } = await target.auth.setSession(session);
    if (error || data.user?.id !== id || !localStorage.getItem(sessionKey(id))) return { saved: false, error: t.signInUnavailable };
    restored = data.user;
    localStorage.setItem(rememberedKey(id), restored.email?.trim() || '');
    localStorage.setItem(activeKey, id);
  } catch { return { saved: false, error: t.signInUnavailable }; }
  // The workspace client takes over the saved session, and two clients must not share it.
  finally { await target.auth.dispose(); }
  if (!canContinue()) return { saved: true };
  // The session was just confirmed, so the board replaces this page without a reload or a second check.
  if (!isAndroid) setAuthView('landing');
  const email = restored.email?.trim() || '';
  await openWorkspace({ id, email, initial: [...email][0] || '', emailChangeUnfinished: emailChangeUnfinished(restored), newAccount }, createClient(id, true));
  // Focus was in the sign-in form, which the board replaced.
  if (account.id === id) app.querySelector('#main')?.focus({ preventScroll: true });
  return { saved: true };
}

function bindAuthForm(form, { message, email, notice, resume, showSignIn }) {
  if (email) form.elements.email.value = email;
  if (notice) form.elements.password.setAttribute('aria-describedby', 'signin-notice');
  if (email !== undefined || notice) form.elements[notice ? 'password' : 'email'].focus();

  const flows = signInActions ? selfServiceForms({
    panel: form.closest('[data-auth-panel]'), createClient, showSignIn, deleteVerifiedAccount, openSession: openConfirmedSession,
  }) : null;
  if (signupEnabled) form.querySelector('[data-self-service="create"]').onclick = () => flows.createAccount(form.elements.email.value.trim());
  if (passwordResetEnabled) form.querySelector('[data-self-service="reset"]').onclick = () => flows.forgotPassword(form.elements.email.value.trim());
  bindSignIn(form, { message, verifyEmail: signupEnabled ? flows.verifyEmail : undefined });
  if (resume && flows) flows.resumeCode(resume);
  return flows;
}

function bindSignIn(form, { message = '', verifyEmail } = {}) {
  prepareAccountForm(form);
  const { email, password } = form.elements;
  const submit = form.querySelector('[type="submit"]');
  const alert = form.querySelector('[role="alert"]');
  const actions = form.querySelectorAll('[data-self-service]');
  alert.textContent = message;
  form.onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled) return;
    alert.textContent = fieldProblem(form);
    if (alert.textContent) return;
    const login = createClient();
    const submittedEmail = normalizeAccountEmail(email.value);
    let saved = false;
    const canContinue = () => form.isConnected;
    submit.disabled = true;
    for (const action of actions) action.disabled = true;
    submit.textContent = t.signingIn;
    alert.textContent = '';
    try {
      const { credential, wrappingKey } = await deriveAccountKeys(submittedEmail, password.value);
      if (!canContinue()) return;
      const { data, error } = await login.auth.signInWithPassword({ email: submittedEmail, password: credential });
      if (!canContinue()) return;
      if (verifyEmail && error?.code === 'email_not_confirmed') {
        verifyEmail(submittedEmail, wrappingKey);
        return;
      }
      if (error || !data.session || !userIdPattern.test(data.user?.id) || data.user.is_anonymous) {
        alert.textContent = authUnavailable(error) ? t.signInUnavailable : t.signInRejected;
        return;
      }
      const result = await openConfirmedSession(data.session, wrappingKey, canContinue);
      saved = result.saved;
      if (result.error) alert.textContent = result.error;
    } catch {
      alert.textContent = t.signInUnavailable;
    } finally {
      if (!saved) await login.auth.signOut({ scope: 'local' }).catch(() => {});
      await login.auth.dispose();
      password.value = '';
      submit.disabled = false;
      for (const action of actions) action.disabled = false;
      submit.textContent = t.signIn;
    }
  };
}

// On the web, Sign in and Create account open in a panel over the landing page.
// Which panel is open lives in history state, not the URL, because the URL can hold a share to open after signing in.
const authViewKey = 'noticasAuth';
function authView() {
  const view = history.state?.[authViewKey];
  return view === 'sign-in' || (view === 'create' && signupEnabled) ? view : 'landing';
}
function setAuthView(view, { push = false } = {}) {
  const entry = { ...history.state };
  delete entry[authViewKey];
  if (view !== 'landing') entry[authViewKey] = view;
  history[push ? 'pushState' : 'replaceState'](entry, '');
}
const signInPanel = () => app.querySelector('#signin-panel');
// Whether this page load pushed the history entry for the open panel, so closing it goes back to the landing page.
let pushedAuthView = false;

if (!isAndroid) window.addEventListener('popstate', () => {
  const panel = signInPanel();
  if (!panel) return;
  const view = authView();
  if (view === 'landing') panel.close();
  else showPanel(view);
});

function openPanel(view) {
  setAuthView(view, { push: true });
  pushedAuthView = true;
  showPanel(view);
}

function showPanel(view, message = '', details) {
  if (authView() !== view) setAuthView(view);
  const panel = signInPanel();
  const body = panel.querySelector('[data-auth-panel]');
  body.innerHTML = `<form class="signin-form" aria-labelledby="signin-title">
      <h2 id="signin-title" tabindex="-1">${t.signInTitle}</h2>
      ${signInNotice(details?.notice)}${signInFields}${signInSubmit}
      ${signInActions}
    </form>`;
  if (!panel.open) panel.showModal();
  const form = body.querySelector('form');
  const flows = bindAuthForm(form, { message, ...details, showSignIn: options => showPanel('sign-in', '', options) });
  if (view === 'create') flows.createAccount('', { leave: { label: t.cancel, go: () => panel.close() } });
  else if (details?.email === undefined && !details?.notice) form.elements.email.focus();
}

function bindSignInPanel(panel) {
  const body = panel.querySelector('[data-auth-panel]');
  // The panel is named by whichever form it shows.
  new MutationObserver(() => {
    const heading = body.querySelector('h2[id]');
    if (heading) panel.setAttribute('aria-labelledby', heading.id);
  }).observe(body, { childList: true });
  panel.querySelector('.signin-panel-close').onclick = () => panel.close();
  let pressedOutside = false;
  const outside = event => {
    const bounds = panel.getBoundingClientRect();
    return event.target === panel && (event.clientX < bounds.left || event.clientX > bounds.right
      || event.clientY < bounds.top || event.clientY > bounds.bottom);
  };
  panel.onpointerdown = event => { pressedOutside = outside(event); };
  panel.onclick = event => {
    if (pressedOutside && outside(event)) panel.close();
  };
  // Escape, the close button, Cancel and a click outside all end here, and so does browser Back.
  panel.addEventListener('close', () => {
    // Leaving the panel also leaves any code screen, so a reload doesn't bring it back.
    forgetPendingCode();
    body.replaceChildren();
    if (authView() === 'landing') return;
    if (pushedAuthView) history.back();
    else setAuthView('landing');
  });
}

const landingHTML = () => isAndroid ? androidLandingHTML(signupEnabled) : `${landingHeaderHTML()}<div class="landing-layout"><div class="landing-copy">
      ${landingIntroHTML()}
      <div class="landing-actions">
        ${signupEnabled
          ? `<button type="button" class="primary-button" data-landing="create">${t.createAccount}${icon('chevron-right')}</button>
            <button type="button" class="secondary-button" data-landing="sign-in">${t.signIn}</button>`
          : `<button type="button" class="primary-button" data-landing="sign-in">${t.signIn}${icon('chevron-right')}</button>`}
      </div>
    </div>${landingDemoHTML()}</div>`;

// On Android, the landing page, Sign in and Create account each fill the screen, and Back returns to the landing page.
// A sign-in message or notice skips the landing page, as it does on the web.
function showSignIn(message = '', details, androidView = message || details ? 'sign-in' : 'landing') {
  const landing = !isAndroid || androidView === 'landing';
  const content = !isAndroid ? `${landingHTML()}
    <dialog id="signin-panel" class="signin-panel">
      <button type="button" class="icon-button signin-panel-close" aria-label="${t.close}">${icon('close')}</button>
      <img class="signin-panel-logo" src="./favicon.svg#brand" alt="" width="32" height="32">
      <div data-auth-panel></div>
    </dialog>` : landing ? landingHTML() : `<div class="signin-card" data-auth-panel>
      <h1 id="signin-title">${t.signInTitle}</h1>
      ${signInNotice(details?.notice)}
      <form aria-labelledby="signin-title">${signInFields}<div class="dialog-actions">${signInSubmit}</div>${signInActions}</form>
    </div>`;
  app.innerHTML = `<main id="main" class="signin-page${landing ? ' signin-landing' : ''}" tabindex="-1">
    ${content}
    <footer class="signin-footer">
      <span>© ${new Date().getFullYear()} <a href="https://grupico.com" target="_blank" rel="noopener">Grupico</a></span>
      <button type="button" class="text-button" id="signin-about-button" aria-haspopup="dialog">${t.about}</button>
    </footer>
    <dialog id="signin-about" aria-labelledby="signin-about-title">${aboutHTML({ headerClose: true, titleId: 'signin-about-title' })}</dialog>
  </main>`;
  if (landing) startLandingDemo(app.querySelector('.landing-demo'));
  const about = app.querySelector('#signin-about');
  app.querySelector('#signin-about-button').onclick = () => {
    about.showModal();
    about.querySelector('#signin-about-title').focus();
  };
  about.querySelector('[data-action="dialog.close"]').onclick = () => about.close();
  // A click on the backdrop closes the dialog; a drag that starts inside it (selecting text) does not.
  let pressedOutsideAbout = false;
  const outsideAbout = event => {
    const bounds = about.getBoundingClientRect();
    return event.target === about && (event.clientX < bounds.left || event.clientX > bounds.right
      || event.clientY < bounds.top || event.clientY > bounds.bottom);
  };
  about.onpointerdown = event => { pressedOutsideAbout = outsideAbout(event); };
  about.onclick = event => {
    if (pressedOutsideAbout && outsideAbout(event)) about.close();
  };
  if (isAndroid) {
    const showLanding = () => showSignIn('', undefined, 'landing');
    window.noticasBack = () => {
      if (about.open) {
        about.close();
        return true;
      }
      const back = app.querySelector('[data-auth-back]');
      if (back) back.click();
      else if (landing) return false;
      else showLanding();
      return true;
    };
    if (landing) {
      for (const button of app.querySelectorAll('[data-landing]')) {
        button.onclick = () => showSignIn('', undefined, button.dataset.landing);
      }
      return;
    }
    const form = app.querySelector('form');
    const flows = bindAuthForm(form, { message, ...details, showSignIn: options => showSignIn('', options) });
    if (androidView === 'create') flows.createAccount('', { leave: { label: t.cancel, go: showLanding } });
    else if (!message && !details) form.elements.email.focus();
    return;
  }
  bindSignInPanel(signInPanel());
  for (const button of app.querySelectorAll('[data-landing="sign-in"]')) button.onclick = () => openPanel('sign-in');
  const create = app.querySelector('[data-landing="create"]');
  if (create) create.onclick = () => openPanel('create');
  // A sign-in message or notice opens the sign-in panel over the landing page.
  const view = message || details ? 'sign-in' : authView();
  if (view !== 'landing') showPanel(view, message, details);
}

const selectedId = selectedAccount();
if (selectedId) {
  const cached = cachedWorkspaceProfile(selectedId);
  const client = createClient(selectedId, true);
  if (cached) await openWorkspace(cached, client, { verifyInBackground: true });
  else {
    const { profile, message, verified } = await checkSession(selectedId, client);
    if (profile) await openWorkspace(profile, client, { verifyInBackground: !verified });
    else {
      await client.auth.dispose();
      showSignIn(message);
    }
  }
} else {
  let notice;
  try {
    const result = sessionStorage.getItem(deletionNoticeKey);
    if (result === 'deleted') notice = t.accountDeleted;
    if (result === 'local-data-remains') notice = t.accountDeletedLocalError;
    sessionStorage.removeItem(deletionNoticeKey);
  } catch { /* The sign-in page is still available. */ }
  // A code screen open before the app reloaded comes back, unless that kind of code is no longer offered.
  const pending = notice ? null : pendingEmailCode();
  const resume = pending && (pending.type === 'signup' ? signupEnabled : passwordResetEnabled) ? pending : null;
  showSignIn('', notice ? { notice } : resume ? { resume } : undefined);
}
