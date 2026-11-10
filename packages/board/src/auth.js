import { account } from './account.js';
import { ownerId, supabaseUrl, publishableKey } from './auth-config.js';
import { copy as t } from './text.js';
import { takePairingRequest } from './pairing.js';
import { isAndroid } from './platform.js';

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

const client = window.supabase.createClient(supabaseUrl, publishableKey, {
  auth: { detectSessionInUrl: false },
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
const { auth } = client;
const app = document.querySelector('#app');
const verifiedKey = `noticas.account.${ownerId}.verified`;
const initialKey = `noticas.account.${ownerId}.initial`;
const checkingSession = `<main id="main" class="signin-page" tabindex="-1"><p role="status">${t.checkingSession}</p></main>`;

// Local auth development serves source files directly, without an offline cache.
if (!isAndroid && 'serviceWorker' in navigator && new URL(supabaseUrl).hostname !== '127.0.0.1') {
  navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then(async registration => {
    if (!navigator.onLine || !registration.active || registration.installing) return;
    // The page can load a newer release before its worker has cached the shell.
    const shell = new URL('../', import.meta.url).href;
    if (!await caches.match(shell)) await registration.update();
  }).catch(() => {});
}

function forgetVerifiedUser() {
  localStorage.removeItem(verifiedKey);
  localStorage.removeItem(initialKey);
}

function rememberVerifiedUser(user) {
  const [initial = ''] = user.email?.trim() || '';
  try {
    localStorage.setItem(verifiedKey, '1');
    localStorage.setItem(initialKey, initial);
  } catch { /* Online sign-in still works without browser storage. */ }
  return initial;
}

function leaveWorkspace() {
  try { forgetVerifiedUser(); } catch { /* Storage can be disabled. */ }
  account.closeWorkspace?.();
  account.id = null;
  account.initial = '';
  app.innerHTML = checkingSession;
  for (const dialog of document.querySelectorAll('dialog')) {
    dialog.close();
    dialog.replaceChildren();
  }
  location.reload();
}

// Also close a board when its session ends in another tab.
auth.onAuthStateChange((event, session) => {
  if (event === 'SIGNED_OUT' || session && session.user.id !== ownerId) {
    try { forgetVerifiedUser(); } catch { /* Storage can be disabled. */ }
    if (account.id) leaveWorkspace();
  }
});
window.addEventListener('storage', event => {
  if (account.id && (event.key === verifiedKey || event.key === null) && event.newValue === null) leaveWorkspace();
});
window.addEventListener('pageshow', event => {
  if (event.persisted && account.id) location.reload();
});

async function openWorkspace(initial) {
  account.id = ownerId;
  account.initial = initial;
  account.client = client;
  account.pairingRequest = pairingRequest;
  pairingRequest = null;
  account.signOut = async () => {
    try {
      const { error } = await auth.signOut({ scope: 'local' });
      if (!error && account.id) leaveWorkspace();
      return account.id ? error : null;
    } catch (error) { return error; }
  };
  try {
    await import('./app.js');
  } catch (error) {
    account.id = null;
    account.initial = '';
    app.innerHTML = '<main id="main" class="signin-page" tabindex="-1"><p role="alert">Noticas couldn’t open your workspace. <a href="">Reload Noticas</a></p></main>';
    console.error(error);
  }
}

function showSignIn(message = '') {
  const fields = `
    <label class="field-label" for="email">${t.email}</label>
    <input type="email" id="email" name="email" autocomplete="username" required>
    <label class="field-label" for="password">${t.password}</label>
    <input type="password" id="password" name="password" autocomplete="current-password" required>
    <div class="signin-error danger-text" role="alert"></div>`;
  const submitButton = `<button type="submit" class="primary-button">${t.signIn}</button>`;
  app.innerHTML = `<main id="main" class="signin-page" tabindex="-1">
    ${isAndroid ? `<form class="signin-card" aria-labelledby="signin-title" method="post">
      <h1 id="signin-title">${t.signInTitle}</h1>
      ${fields}
      <div class="dialog-actions">${submitButton}</div>
    </form>` : `<div class="signin-layout">
      <h1 class="signin-brand"><img src="./favicon.svg" alt="" width="52" height="52"> Noticas</h1>
      <form class="signin-form" aria-label="${t.signInTitle}" method="post">
        ${fields}
        ${submitButton}
      </form>
    </div>`}
  </main>`;
  const form = app.querySelector('form');
  const { email, password } = form.elements;
  const submit = form.querySelector('button');
  const alert = form.querySelector('[role="alert"]');
  alert.textContent = message;
  if (!isAndroid) {
    form.addEventListener('click', event => {
      const field = event.target.closest('label')?.control ?? event.target;
      if (event.detail > 0 && (field === email || field === password)) field.classList.add('pointer-focused');
    });
    form.addEventListener('focusout', event => event.target.classList.remove('pointer-focused'));
  }
  form.onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    submit.textContent = t.signingIn;
    alert.textContent = '';
    try {
      const { data, error } = await auth.signInWithPassword({ email: email.value.trim(), password: password.value });
      if (!error && data.user?.id === ownerId) {
        const initial = rememberVerifiedUser(data.user);
        if (pairingRequest) await openWorkspace(initial);
        else location.reload();
        return;
      }
      if (data.session) await auth.signOut({ scope: 'local' });
      alert.textContent = error && (!error.status || error.status >= 500) ? t.signInUnavailable : t.signInRejected;
    } catch {
      alert.textContent = t.signInUnavailable;
    } finally {
      password.value = '';
      submit.disabled = false;
      submit.textContent = t.signIn;
    }
  };
}

app.innerHTML = checkingSession;
const networkError = { name: 'AuthRetryableFetchError' };
const { data, error } = navigator.onLine
  ? await auth.getUser().catch(() => ({ data: {}, error: networkError }))
  : { data: {}, error: networkError };
const verified = !error && data.user?.id === ownerId;
let returningOffline = false;
let initial = '';
try {
  if (verified) initial = rememberVerifiedUser(data.user);
  else if (error?.name === 'AuthRetryableFetchError' || error?.status >= 500) {
    returningOffline = localStorage.getItem(verifiedKey) === '1';
    if (returningOffline) [initial = ''] = localStorage.getItem(initialKey) || '';
  } else forgetVerifiedUser();
} catch { /* Local access is unavailable without browser storage. */ }
if (verified || returningOffline) {
  await openWorkspace(initial);
} else {
  showSignIn(data.user ? t.signInRejected : error?.name === 'AuthSessionMissingError' ? '' : t.signInUnavailable);
}
