import { aboutHTML } from './about.js';
import { account } from './account.js';
import { ownerId as legacyOwnerId, supabaseUrl, publishableKey, signupEnabled, passwordResetEnabled } from './auth-config.js';
import { deriveAccountKeys, normalizeAccountEmail, removeDeviceKey, workspaceStorageKeys } from './core.js';
import { hasPasswordKey, rememberWorkspaceKey, unlockPasswordKey } from './account-keys.js';
import { copy as t, escapeHTML as e } from './text.js';
import { compactDialogHTML } from './view.js';
import { bindPasswordVisibility, passwordField } from './password-field.js';
import { takePairingRequest } from './pairing.js';
import { isAndroid } from './platform.js';
import { selfServiceForms } from './self-service-auth.js';
import './focus.js';

// A hosted release shell can also be reached directly from browser history.
if (!isAndroid && /^\/releases\/[a-f0-9]{24}(?:\/(?:index\.html)?)?$/.test(location.pathname)) {
  history.replaceState(history.state, '', '/' + location.search + location.hash);
}

let pairingRequest = takePairingRequest();
window.addEventListener('hashchange', () => {
  const request = takePairingRequest();
  if (!request) return;
  if (account.showPairingApproval) account.showPairingApproval(request);
  else pairingRequest = request;
});

const project = new URL(supabaseUrl).hostname.split('.')[0];
const legacySessionKey = `sb-${project}-auth-token`;
const activeKey = `${legacySessionKey}.active`;
const deletionNoticeKey = `${legacySessionKey}.deletion-notice`;
const rememberedPrefix = `${legacySessionKey}.account.`;
const userIdPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
// Keep the original owner's storage key so existing installs stay signed in.
const sessionKey = id => id === legacyOwnerId ? legacySessionKey : `${legacySessionKey}.${id}`;
const rememberedKey = id => rememberedPrefix + id;
const legacyVerifiedKey = `noticas.account.${legacyOwnerId}.verified`;
const legacyInitialKey = `noticas.account.${legacyOwnerId}.initial`;
const app = document.querySelector('#app');
const startupScreen = app.querySelector('.startup-screen');
const switchError = '<p class="signin-error account-switch-error danger-text" role="alert"></p>';

function createClient(id, autoRefreshToken = false) {
  return window.supabase.createClient(supabaseUrl, publishableKey, {
    auth: {
      storageKey: id ? sessionKey(id) : `${legacySessionKey}.login.${crypto.randomUUID()}`,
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
  const rawSession = localStorage.getItem(sessionKey(id));
  if (!rawSession) return null;
  const email = localStorage.getItem(rememberedKey(id));
  if (email !== null) {
    let passwordSync = false;
    try { passwordSync = hasPasswordKey(JSON.parse(rawSession).user); } catch { /* The session check handles invalid storage. */ }
    return { id, email, initial: [...email][0] || '', passwordSync };
  }
  if (id === legacyOwnerId && localStorage.getItem(legacyVerifiedKey) === '1') {
    return { id, email: '', initial: localStorage.getItem(legacyInitialKey) || '' };
  }
  return null;
}

function cachedWorkspaceProfile(id) {
  try {
    const profile = rememberedAccount(id);
    if (!profile) return null;
    const session = JSON.parse(localStorage.getItem(sessionKey(id)));
    if (typeof session?.access_token !== 'string' || !session.access_token || session.user?.id !== id || session.user.is_anonymous) return null;
    const { legacyKey, storageKey } = workspaceStorageKeys(id);
    if (localStorage.getItem(storageKey) !== null || localStorage.getItem(legacyKey) !== null) return profile;
  } catch { /* Use the regular sign-in check if the cached session cannot be read. */ }
  return null;
}

function savedAccounts() {
  try {
    const ids = new Set([legacyOwnerId]);
    for (const key of Object.keys(localStorage)) {
      const id = key.slice(rememberedPrefix.length);
      if (key.startsWith(rememberedPrefix) && userIdPattern.test(id)) ids.add(id);
    }
    return [...ids].map(rememberedAccount).filter(Boolean).sort((a, b) => a.email.localeCompare(b.email));
  } catch { return []; }
}

function forgetAccount(id) {
  try {
    localStorage.removeItem(rememberedKey(id));
    if (id === legacyOwnerId) {
      localStorage.removeItem(legacyVerifiedKey);
      localStorage.removeItem(legacyInitialKey);
    }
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

function selectAccount(id) {
  localStorage.setItem(activeKey, id);
  pinAccount(id);
}

function pinAccount(id) {
  // Tabs can keep different workspaces open. A new tab starts with the last selection.
  try { sessionStorage.setItem(activeKey, id); } catch { /* Use the browser-wide selection. */ }
}

function selectedAccount() {
  try {
    const id = sessionStorage.getItem(activeKey) ?? localStorage.getItem(activeKey) ?? legacyOwnerId;
    return userIdPattern.test(id) ? id : '';
  } catch { return legacyOwnerId; }
}

function authUnavailable(error) {
  return error?.name === 'AuthRetryableFetchError' || error?.status >= 500;
}

async function deleteRemoteAccount(id, client) {
  if (!navigator.onLine) return t.deleteAccountOffline;
  const { data: { session }, error: sessionError } = await client.auth.getSession();
  if (authUnavailable(sessionError)) return t.deleteAccountFailed;
  if (sessionError || session?.user.id !== id) return t.deleteAccountExpired;
  const { data, error, response } = await client.functions.invoke('delete-account', {
    headers: { Authorization: `Bearer ${session.access_token}` },
  });
  if (response?.status === 401) return t.deleteAccountExpired;
  return error || data?.deleted !== true ? t.deleteAccountFailed : null;
}

async function clearAccountData(id) {
  let notice = 'deleted';
  try { clearDeletedWorkspace(id); } catch { notice = 'local-data-remains'; }
  try { await removeDeviceKey(id); } catch { notice = 'local-data-remains'; }
  return notice;
}

async function deleteVerifiedAccount(client, id) {
  if (id === account.id) return { error: await account.deleteAccount(client) };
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
      return { profile: { id, email, initial: [...email][0] || '', passwordSync: hasPasswordKey(data.user) }, verified: true };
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
  account.showPairingApproval = null;
  app.replaceChildren(startupScreen);
  if (!isAndroid) {
    const { noticasOverlay, noticasTask, ...entry } = history.state || {};
    history.replaceState(entry, '');
  }
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  location.reload();
}

async function openWorkspace({ id, email, initial, passwordSync = false }, client, { verifyInBackground = false } = {}) {
  pinAccount(id);
  Object.assign(account, { id, email, initial, client, passwordSync, pairingRequest, verifySession: verifyInBackground ? verifySession : null });
  pairingRequest = null;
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
      if (result.verified) account.email = result.profile.email;
      verified = Boolean(result.verified);
      return verified;
    }).finally(() => { verification = null; });
    return verification;
  }

  function sessionEnded() {
    if (account.id !== id || deleting) return;
    forgetAccount(id);
    pinAccount('');
    leaveWorkspace();
  }

  function checkSessionRemoval() {
    try { if (localStorage.getItem(sessionKey(id)) !== null) return; } catch { /* Fall back to the auth event. */ }
    sessionEnded();
  }
  window.addEventListener('pageshow', event => {
    if (event.persisted && account.id) location.reload();
  });
  account.signOut = async () => {
    try {
      const { error } = await client.auth.signOut({ scope: 'local' });
      if (!error) sessionEnded();
      return account.id ? error : null;
    } catch (error) { return error; }
  };
  account.deleteAccount = async (verifiedClient = client) => {
    deleting = true;
    try {
      const error = await deleteRemoteAccount(id, verifiedClient);
      if (error) return error;

      account.closeWorkspace?.();
      account.closeWorkspace = null;
      await client.auth.signOut({ scope: 'local' }).catch(() => {});
      const notice = await clearAccountData(id);
      try { sessionStorage.setItem(deletionNoticeKey, notice); } catch { /* Sign out even if the notice cannot be saved. */ }
    } catch { return t.deleteAccountFailed; }
    finally { deleting = false; }
    sessionEnded();
    return null;
  };
  account.hasOtherAccounts = () => savedAccounts().some(other => other.id !== id);
  account.showSwitcher = ({ dialog, open, back, add }) => {
    function showAdd(returnTo, details = {}, direction = 'forward') {
      const fields = signInNotice(details.notice) + signInFields;
      open(compactDialogHTML(t.addAccount, fields, signInSubmit + signInActions, { form: true, headerBack: true }), direction);
      dialog.querySelector('[data-action="dialog.back"]').onclick = returnTo;
      const form = dialog.querySelector('form');
      bindAuthForm(form, { ...details, dialog, open, showSignIn: options => showAdd(returnTo, options, 'back') });
      if (details.email === undefined && !details.notice) dialog.querySelector('#dialog-title').focus();
    }
    function showChoices(direction = 'forward') {
      const choices = accountChoices(id);
      const content = `
        <p class="account-current"><strong>${e(email || t.account)}</strong><small>${t.currentAccount}</small></p>
        ${choices}
        ${switchError}`;
      open(compactDialogHTML(t.switchAccount, content,
        `<button type="button" class="primary-button" data-account-add>${t.addAccount}</button>`, { headerBack: true }), direction);
      const add = dialog.querySelector('[data-account-add]');
      (direction === 'back' ? add : dialog.querySelector('#dialog-title')).focus({ preventScroll: true });
      dialog.querySelector('[data-action="dialog.back"]').onclick = back;
      bindChoices(dialog);
      add.onclick = () => showAdd(() => showChoices('back'));
    }
    if (add) showAdd(back);
    else showChoices();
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
    app.innerHTML = '<main id="main" class="signin-page" tabindex="-1"><p role="alert">Noticas couldn’t open your workspace. <a href="">Reload Noticas</a></p></main>';
    console.error(error);
  }
}

async function activate(profile, client) {
  if (account.prepareSwitch && !account.prepareSwitch()) return t.accountSaveBeforeSwitch;
  selectAccount(profile.id);
  if (account.id) leaveWorkspace();
  else if (pairingRequest) {
    // Keep the pairing request, which has already been removed from the URL.
    await openWorkspace(profile, client);
  } else location.reload();
  return '';
}

function accountChoices(excludeId) {
  const accounts = savedAccounts().filter(({ id }) => id !== excludeId);
  if (!accounts.length) return '';
  return `<div class="account-choices" role="group" aria-label="${t.savedAccounts}">${accounts.map(({ id, email }) =>
    `<button type="button" class="secondary-button" data-account-id="${id}">${e(email || t.account)}</button>`
  ).join('')}</div>`;
}

function bindChoices(surface) {
  const choices = surface.querySelectorAll('[data-account-id]');
  const actions = surface.querySelectorAll('[data-account-add], [type="submit"], [data-self-service]');
  const alert = surface.querySelector('.account-switch-error');
  for (const choice of choices) choice.onclick = async () => {
    const isOpen = () => choice.isConnected && (surface === app || surface.open);
    const id = choice.dataset.accountId;
    const client = createClient(id, Boolean(pairingRequest));
    for (const control of choices) control.disabled = true;
    for (const action of actions) action.disabled = true;
    alert.textContent = '';
    try {
      const { profile, message } = await checkSession(id, client);
      if (!isOpen()) return;
      alert.textContent = profile ? await activate(profile, client) : message || t.accountSessionExpired;
    } catch {
      alert.textContent = t.accountSwitchFailed;
    } finally {
      if (account.client !== client) await client.auth.dispose();
      for (const control of choices) control.disabled = false;
      for (const action of actions) action.disabled = false;
    }
  };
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

function bindAuthForm(form, { message, email, notice, dialog, open, showSignIn, focusSelector }) {
  if (email) form.elements.email.value = email;
  if (notice) form.elements.password.setAttribute('aria-describedby', 'signin-notice');
  const returnControl = focusSelector && form.querySelector(focusSelector);
  if (returnControl) returnControl.focus();
  else if (email !== undefined || notice) form.elements[notice ? 'password' : 'email'].focus();

  const flows = signInActions ? selfServiceForms({
    panel: dialog || form.closest('[data-auth-panel]'), dialog, open, createClient, showSignIn, deleteVerifiedAccount,
  }) : null;
  if (signupEnabled) form.querySelector('[data-self-service="create"]').onclick = () => flows.createAccount(form.elements.email.value.trim());
  if (passwordResetEnabled) form.querySelector('[data-self-service="reset"]').onclick = () => flows.forgotPassword(form.elements.email.value.trim());
  bindSignIn(form, { message, isOpen: () => !dialog || dialog.open, verifyEmail: signupEnabled ? flows.verifyEmail : undefined });
}

function bindSignIn(form, { message = '', isOpen = () => true, verifyEmail } = {}) {
  form.method = 'post';
  bindPasswordVisibility(form);
  const { email, password } = form.elements;
  const submit = form.querySelector('[type="submit"]');
  const alert = form.querySelector('[role="alert"]');
  const actions = (form.closest('.signin-page') || form).querySelectorAll('[data-account-id], [data-self-service]');
  alert.textContent = message;
  form.onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled) return;
    const login = createClient();
    const submittedEmail = normalizeAccountEmail(email.value);
    let target, saved = false;
    const canContinue = () => form.isConnected && isOpen();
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
        verifyEmail(submittedEmail);
        return;
      }
      if (error || !data.session || !userIdPattern.test(data.user?.id) || data.user.is_anonymous) {
        alert.textContent = authUnavailable(error) ? t.signInUnavailable : t.signInRejected;
        return;
      }
      const id = data.user.id;
      if (!hasPasswordKey(data.user)) {
        alert.textContent = t.accountNeedsRecreation;
        return;
      }
      const workspaceKey = await unlockPasswordKey(data.user, wrappingKey).catch(() => null);
      if (!canContinue()) return;
      if (!workspaceKey) {
        alert.textContent = t.accountNotesLocked;
        return;
      }
      try { await rememberWorkspaceKey(id, workspaceKey); }
      catch {
        alert.textContent = t.accountKeyStorageFailed;
        return;
      }
      if (!canContinue()) return;
      target = account.id === id ? account.client : createClient(id, Boolean(pairingRequest));
      const { data: restored, error: restoreError } = await target.auth.setSession(data.session);
      if (restoreError || restored.user?.id !== id || !localStorage.getItem(sessionKey(id))) {
        alert.textContent = t.signInUnavailable;
        return;
      }
      saved = true;
      const address = restored.user.email?.trim() || '';
      localStorage.setItem(rememberedKey(id), address);
      if (canContinue()) alert.textContent = await activate({
        id, email: address, initial: [...address][0] || '', passwordSync: true,
      }, target);
    } catch {
      alert.textContent = t.signInUnavailable;
    } finally {
      if (target && account.client !== target) await target.auth.dispose();
      if (!saved) await login.auth.signOut({ scope: 'local' }).catch(() => {});
      await login.auth.dispose();
      password.value = '';
      submit.disabled = false;
      for (const action of actions) action.disabled = false;
      submit.textContent = t.signIn;
    }
  };
}

function showSignIn(message = '', details) {
  const noticeHTML = signInNotice(details?.notice);
  pinAccount('');
  const choices = accountChoices();
  app.innerHTML = `<main id="main" class="signin-page${isAndroid ? '' : ' signin-landing'}" tabindex="-1">
    ${isAndroid ? `<div class="signin-card" data-auth-panel>
      <h1 id="signin-title">${t.signInTitle}</h1>
      ${noticeHTML}
      <form aria-labelledby="signin-title">${signInFields}<div class="dialog-actions">${signInSubmit}</div>${signInActions}</form>
      ${choices}
      ${choices ? switchError : ''}
    </div>` : `<div class="signin-layout">
      <h1 class="signin-brand"><img src="./favicon.svg#brand" alt="" width="52" height="52"> Noticas</h1>
      <div data-auth-panel>
        ${noticeHTML}
        <form class="signin-form" aria-label="${t.signInTitle}">
          ${signInFields}${signInSubmit}
          ${signInActions}
        </form>
        ${choices}
        ${choices ? switchError : ''}
      </div>
    </div>`}
    <footer class="signin-footer">
      <span>© ${new Date().getFullYear()} Grupico</span>
      <button type="button" class="text-button" id="signin-about-button" aria-haspopup="dialog">${t.about}</button>
    </footer>
    <dialog id="signin-about" aria-labelledby="signin-about-title">${aboutHTML()}</dialog>
  </main>`;
  const about = app.querySelector('#signin-about');
  app.querySelector('#signin-about-button').onclick = () => {
    about.showModal();
    about.querySelector('#signin-about-title').focus();
  };
  about.querySelector('[data-action="dialog.close"]').onclick = () => about.close();
  if (isAndroid) window.noticasBack = () => {
    if (about.open) {
      about.close();
      return true;
    }
    const back = app.querySelector('[data-auth-back]');
    back?.click();
    return Boolean(back);
  };
  bindAuthForm(app.querySelector('form'), { message, ...details, showSignIn: options => showSignIn('', options) });
  bindChoices(app);
}

const selectedId = selectedAccount();
if (selectedId) {
  const cached = !pairingRequest && cachedWorkspaceProfile(selectedId);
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
  showSignIn('', notice ? { notice } : undefined);
}
