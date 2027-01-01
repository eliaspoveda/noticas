import { copy as t, escapeHTML as e, phrases } from './text.js';
import { emailCodeAttributes, fieldProblem, newPasswordFields, passwordMismatch, prepareAccountForm } from './password-field.js';
import { normalizeAccountEmail, trustedDeviceKey } from './auth-core.js';
import {
  changeAccountCredentials, hasPasswordKey, minimumPasswordLength,
  openRecoveryCode, readRecoveryEnvelope,
} from './account-keys.js';
import { claimAccount } from './sign-up-claim.js';
import { icon } from './icons.js';
import { prefersReducedMotion, revealScreen } from './motion.js';

/**
 * @typedef {import('./supabase.js').SupabaseClient} SupabaseClient
 * @typedef {import('./supabase.js').Session} Session
 * @typedef {import('./supabase.js').User} User
 * @typedef {SupabaseClient['auth']} AuthClient
 * @typedef {{ name?: string, status?: number, code?: string, message?: string } | null | undefined} AuthFailure
 * @typedef {'signup' | 'recovery'} PendingCodeType
 * @typedef {{ email: string, type: PendingCodeType, sentAt: number }} PendingCode
 * @typedef {{ owned: number, people: number, joined: number, categories: number, categoryPeople: number, joinedCategories: number }} SharedListsStake
 * @typedef {{ label: string, go: () => void }} FormLeave
 * @typedef {{ prompt: string, label: string }} FormSwitchTo
 * @typedef {{ resumed?: boolean, fromSignIn?: boolean, sentAt?: number, createOptions?: { leave?: FormLeave, switchTo?: FormSwitchTo } }} EnterCodeOptions
 * @typedef {Record<string, HTMLInputElement>} FormFields
 * @typedef {(fields: FormFields, isCurrent: () => boolean) => Promise<string | null | undefined | void>} FormAction
 */

/** @param {string} email */
const emailField = email => `
  <label class="field-label" for="auth-email">${t.email}</label>
  <input id="auth-email" name="email" type="email" autocomplete="username" value="${e(email)}" required>`;
const codeField = `
  <label class="field-label" for="auth-code">${t.emailCode}</label>
  <input id="auth-code" class="auth-code-input" name="code" ${emailCodeAttributes}>`;

// A throwaway credential for the email-first sign-up request. The server clears it when the email is confirmed,
// and the verified session sets the user's real password and encryption keys on the next step.
// Prefixed with "Na1!" so it always satisfies strict uppercase/lowercase/digit/symbol password policies.
function randomSignUpPassword() {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return `Na1!${btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
}

// An email code screen survives a reload, such as Android closing the app while someone checks their
// email. Only the address and the kind of code are kept, never the password, and only while the code is valid.
const pendingCodeKey = 'noticas.pending-email-code';
export const emailCodeLifetime = 10 * 60 * 1000;
const resendCooldownSeconds = 30;

/** @param {unknown} record @param {number} [now] @returns {PendingCode | null} */
export function freshPendingCode(record, now = Date.now()) {
  if (!record || typeof record !== 'object') return null;
  const { email, type, sentAt } = /** @type {{ email?: unknown, type?: unknown, sentAt?: unknown }} */ (record);
  if (typeof email !== 'string' || !email || (type !== 'signup' && type !== 'recovery') || typeof sentAt !== 'number') return null;
  const age = now - sentAt;
  return Number.isFinite(age) && age >= 0 && age < emailCodeLifetime
    ? { email, type, sentAt }
    : null;
}

/** @param {number | undefined} sentAt @param {number} [now] */
export function remainingResendCooldown(sentAt, now = Date.now()) {
  if (typeof sentAt !== 'number' || !Number.isFinite(sentAt)) return 0;
  return Math.max(0, Math.ceil((sentAt + resendCooldownSeconds * 1000 - now) / 1000));
}

export function pendingEmailCode() {
  try {
    const pending = freshPendingCode(JSON.parse(localStorage.getItem(pendingCodeKey) ?? 'null'));
    if (!pending) localStorage.removeItem(pendingCodeKey);
    return pending;
  } catch { return null; }
}

/** @param {string} email @param {PendingCodeType} type */
export function rememberPendingCode(email, type) {
  try { localStorage.setItem(pendingCodeKey, JSON.stringify({ email, type, sentAt: Date.now() })); }
  catch { /* The code screen just won't come back after a reload. */ }
}

export function forgetPendingCode() {
  try { localStorage.removeItem(pendingCodeKey); }
  catch { /* Nothing was saved. */ }
}

// Sign-in can't work right now: the network or Supabase failed, or Supabase turned down the app's own API key,
// such as a build that shipped a placeholder key. None of these say anything about the person's email or password.
/**
 * What deleting the account takes from the lists it shares, as the server counts it for the account that is
 * signed in: `owned` lists deleted for everyone, the `people` on them, and the lists of others it is `joined` to;
 * and the same for shared categories, as `categories`, `categoryPeople` and `joinedCategories`.
 * Null when the server couldn't say. "Delete account and start over" runs with nothing unlocked, so it can't read
 * the lists themselves.
 * @param {SupabaseClient} client
 * @returns {Promise<SharedListsStake | null>}
 */
export async function sharedListsAtStake(client) {
  try {
    const { data, error } = await client.rpc('noticas_account_shared_lists');
    const row = Array.isArray(data) ? data[0] : data;
    if (error || !row) return null;
    /** @param {unknown} value */
    const count = value => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
    return {
      owned: count(row.owned_lists), people: count(row.owned_people), joined: count(row.joined_lists),
      categories: count(row.owned_categories), categoryPeople: count(row.category_people), joinedCategories: count(row.joined_categories),
    };
  } catch { return null; }
}

/**
 * The warning on the start-over screen: the server's counts, and for an owner that the lists can't be passed on
 * from here, only after signing in with the notes open. When the count couldn't be read, it says what happens to
 * any shared lists. Empty for an account that has none.
 * @param {SharedListsStake | null} stake
 */
export function startOverWarningHTML(stake) {
  if (!stake) return `<p class="signin-hint danger-text">${e(t.startOverUnknown)}</p>`;
  const lines = [
    stake.owned ? phrases.startOverOwned(stake.owned, stake.people) : '',
    stake.owned && stake.people ? t.startOverNoPassOn : '',
    stake.joined ? phrases.startOverJoined(stake.joined) : '',
    stake.categories ? phrases.startOverOwnedCategories(stake.categories, stake.categoryPeople ?? 0) : '',
    stake.joinedCategories ? phrases.startOverJoinedCategories(stake.joinedCategories) : '',
  ].filter(Boolean);
  return lines.map(line => `<p class="signin-hint danger-text">${e(line)}</p>`).join('');
}

/** @param {AuthFailure} error */
export function authUnavailable(error) {
  return error?.name === 'AuthRetryableFetchError' || (error?.status ?? 0) >= 500
    || (error?.status === 401 && /\bapi key\b/i.test(error.message ?? ''));
}

/** @param {unknown} error @param {string} [fallback] */
function errorMessage(error, fallback = t.accountRequestFailed) {
  const failure = /** @type {AuthFailure} */ (error);
  if (failure?.status === 429) return t.codeRateLimit;
  if (failure?.code === 'weak_password') return t.passwordTooWeak;
  if (failure?.code === 'same_password') return t.samePassword;
  if (authUnavailable(failure)) return t.signInUnavailable;
  return fallback;
}

/** @param {AuthClient} auth */
async function discardSession(auth) {
  try { await auth.signOut({ scope: 'local' }); }
  catch { /* This session exists only in this client’s memory. */ }
  finally { await auth.dispose(); }
}

/**
 * @param {{
 *   panel: Element | null,
 *   createClient: () => Promise<SupabaseClient>,
 *   showSignIn: (details?: { email?: string, notice?: string }) => void,
 *   showAccountDeleted: (details?: { localDataRemains?: boolean }) => void,
 *   deleteVerifiedAccount: (client: SupabaseClient, id: string) => Promise<{ error?: string, localDataRemains?: boolean }>,
 *   openSession: (session: Session, wrappingKey: CryptoKey, isCurrent: () => boolean, options?: { fromSignUp?: boolean }) => Promise<{ saved: boolean, error?: string }>,
 * }} options
 */
export function selfServiceForms({ panel, createClient, showSignIn, showAccountDeleted, deleteVerifiedAccount, openSession }) {
  /**
   * @template T
   * @param {(auth: AuthClient) => Promise<T>} action
   * @returns {Promise<T>}
   */
  async function request(action) {
    const { auth } = await createClient();
    try { return await action(auth); }
    finally { await auth.dispose(); }
  }

  // `leave` replaces Back to sign in when the form was opened from somewhere other than the sign-in form.
  // `switchTo` instead shows the way back as a line under the button, such as "Already have an account? Sign in".
  /**
   * @param {{
   *   step?: string, title: string, description?: string, fields: string, submit: string, working?: string,
   *   danger?: boolean, action: FormAction, email: string, resend?: () => Promise<AuthFailure>,
   *   resendCooldown?: boolean | number, back?: () => void, leave?: FormLeave, switchTo?: FormSwitchTo, footer?: string,
   * }} opts
   */
  function render({ step = '', title, description = '', fields, submit, working = t.accountWorking, danger = false, action, email, resend, resendCooldown = false, back, leave, switchTo, footer = '' }) {
    const host = /** @type {Element} */ (panel);
    const body = `
      ${description ? `<p class="signin-hint">${e(description)}</p>` : ''}
      <div class="signin-fields">
        ${fields}
        <div class="signin-error danger-text" role="alert"></div>
        <div class="signin-hint" role="status"></div>
      </div>`;
    const submitHTML = submit ? `<button type="submit" class="${danger ? 'danger-button' : 'primary-button is-solid'}">${submit}</button>` : '';
    const resendHTML = resend ? `<button type="button" class="text-button" data-auth-resend>${t.resendCode}</button>` : '';
    const leaveHTML = switchTo
      ? `<p class="signin-switch">${switchTo.prompt}
        <button type="button" class="text-button" data-auth-back data-auth-switch>${switchTo.label}</button></p>`
      : `<div class="signin-auth-actions">
        <button type="button" class="text-button" data-auth-back>${leave?.label ?? t.backToSignIn}</button>
        ${resendHTML}
      </div>`;
    host.innerHTML = `<form class="signin-form self-service-form" aria-labelledby="auth-title">
      ${step ? `<p class="signin-step">${e(step)}</p>` : ''}
      <h1 id="auth-title" tabindex="-1">${title}</h1>
      ${body}${submitHTML}${leaveHTML}${footer}
    </form>`;
    const form = /** @type {HTMLFormElement} */ (host.querySelector('form'));
    prepareAccountForm(form);
    const alert = /** @type {HTMLElement} */ (form.querySelector('[role="alert"]'));
    const status = /** @type {HTMLElement} */ (form.querySelector('[role="status"]'));
    const buttons = form.querySelectorAll('button');
    const submitButton = /** @type {HTMLButtonElement | null} */ (form.querySelector('[type="submit"]'));
    const resendButton = /** @type {HTMLButtonElement | null} */ (form.querySelector('[data-auth-resend]'));
    const isCurrent = () => form.isConnected;
    let busy = false;
    let resendCooldownUntil = 0;
    /** @type {ReturnType<typeof setInterval> | null} */
    let cooldownTimer = null;

    function updateResendCooldown() {
      if (!resendButton) return;
      if (!isCurrent()) {
        if (cooldownTimer !== null) clearInterval(cooldownTimer);
        cooldownTimer = null;
        return;
      }
      const remaining = Math.ceil((resendCooldownUntil - Date.now()) / 1000);
      if (remaining > 0) {
        resendButton.disabled = true;
        if (!busy) resendButton.textContent = phrases.resendCodeWait(remaining);
      } else {
        if (cooldownTimer !== null) clearInterval(cooldownTimer);
        cooldownTimer = null;
        resendCooldownUntil = 0;
        if (!busy) {
          resendButton.disabled = false;
          resendButton.textContent = t.resendCode;
        }
      }
    }

    function startResendCooldown(seconds = resendCooldownSeconds) {
      if (!resendButton || seconds <= 0) return;
      resendCooldownUntil = Date.now() + seconds * 1000;
      if (cooldownTimer !== null) clearInterval(cooldownTimer);
      updateResendCooldown();
      cooldownTimer = setInterval(updateResendCooldown, 1000);
    }

    /** @param {HTMLButtonElement} button @param {FormAction} operation @param {string} [busyLabel] */
    async function run(button, operation, busyLabel = working) {
      if (button.disabled || busy || !isCurrent()) return;
      busy = true;
      const label = button.textContent;
      for (const control of buttons) control.disabled = true;
      button.textContent = busyLabel;
      alert.textContent = status.textContent = '';
      try { alert.textContent = await operation(/** @type {FormFields} */ (/** @type {unknown} */ (form.elements)), isCurrent) || ''; }
      catch (error) { alert.textContent = errorMessage(error); }
      finally {
        busy = false;
        for (const control of buttons) control.disabled = false;
        button.textContent = label;
        updateResendCooldown();
      }
    }

    form.onsubmit = event => {
      event.preventDefault();
      if (!submitButton || submitButton.disabled || busy) return;
      const problem = fieldProblem(form);
      status.textContent = '';
      alert.textContent = problem;
      if (!problem) void run(submitButton, action, working);
    };
    /** @type {HTMLButtonElement} */ (form.querySelector('[data-auth-back]')).onclick = () => {
      if (cooldownTimer !== null) clearInterval(cooldownTimer);
      cooldownTimer = null;
      const emailInput = /** @type {HTMLInputElement | null} */ (form.elements.namedItem('email'));
      const address = emailInput?.value.trim() || email;
      back?.();
      if (leave) leave.go();
      else showSignIn({ email: address });
    };
    if (resend && resendButton) {
      const initialCooldown = resendCooldown === true ? resendCooldownSeconds : Number(resendCooldown) || 0;
      if (initialCooldown > 0) startResendCooldown(initialCooldown);
      resendButton.onclick = () => run(resendButton, async () => {
        const error = await resend();
        if (error) return errorMessage(error);
        status.textContent = t.codeResent;
        startResendCooldown();
      }, t.sendingCode);
    }
    /** @type {HTMLElement} */ (form.querySelector('h1')).focus();
    return form;
  }

  /**
   * @param {string} email
   * @param {{ leave?: FormLeave, switchTo?: FormSwitchTo }} [options]
   */
  function createAccount(email, { leave, switchTo } = {}) {
    render({ step: phrases.signUpStep(1, 3), title: t.createAccount,
      fields: emailField(email),
      submit: t.createAccountContinue, working: t.sendingCode, email, leave, switchTo,
      async action(fields, isCurrent) {
        const address = normalizeAccountEmail(fields.email.value);
        const error = await request(async auth => {
          const result = await auth.signUp({ email: address, password: randomSignUpPassword() });
          if (result.data.session) {
            await auth.signOut({ scope: 'local' });
            return new Error('Email confirmation is required');
          }
          return result.error;
        });
        const code = /** @type {AuthFailure} */ (error)?.code;
        if (error && !['user_already_exists', 'email_exists'].includes(code ?? '')) return errorMessage(error);
        if (isCurrent()) verifyEmail(address, undefined, { createOptions: { leave, switchTo } });
      },
    });
  }

  /** @param {string} email */
  function sendResetCode(email) {
    return request(async auth => (await auth.resetPasswordForEmail(email)).error);
  }

  /** @param {string} email */
  function forgotPassword(email) {
    render({ title: t.resetPassword, fields: emailField(email), submit: t.sendResetCode, working: t.sendingCode, email,
      async action(fields, isCurrent) {
        const address = normalizeAccountEmail(fields.email.value);
        const error = await sendResetCode(address);
        if (error) return errorMessage(error);
        if (isCurrent()) enterCode(address, 'recovery');
      },
    });
  }

  // Whoever enters the code owns the account, so their password and keys are saved once it is accepted, replacing
  // what an earlier sign-up with the same address may have left. Sign-up asks for the password after the code;
  // a redirect from Sign in keeps the typed password in memory to finish automatically when it is long enough.
  /** @param {string} email @param {string} [password] @param {EnterCodeOptions} [options] */
  function verifyEmail(email, password, options) {
    enterCode(email, 'signup', password, options);
  }

  // Saves the person's password and keys on the account their code just proved, then opens it on this device.
  /** @param {SupabaseClient} client @param {Session} session @param {string} email @param {string} password @param {() => boolean} isCurrent @param {CryptoKey | null} [trusted] */
  async function finishSignUp(client, session, email, password, isCurrent, trusted = null) {
    const { user, wrappingKey } = await claimAccount(client.auth, { email, password, trusted });
    if (!isCurrent()) return { saved: false };
    return openSession({ ...session, user }, wrappingKey, isCurrent, { fromSignUp: true });
  }

  // Brief confirmation after a sign-up code is accepted, before moving to password creation.
  /** @param {SupabaseClient} client @param {Session} session @param {string} email @param {{ fromSignUp?: boolean }} [options] */
  function showEmailVerified(client, session, email, { fromSignUp = false } = {}) {
    const host = /** @type {Element} */ (panel);
    host.innerHTML = `<div class="auth-verified" role="status">
      <span class="auth-verified-mark" aria-hidden="true">${icon('check')}</span>
      <h1 id="auth-title" tabindex="-1">${t.emailVerifiedTitle}</h1>
      <p class="signin-hint">${e(email)}</p>
    </div>`;
    const view = /** @type {HTMLElement} */ (host.firstElementChild);
    /** @type {HTMLElement} */ (view.querySelector('h1')).focus();
    const delay = prefersReducedMotion() ? 700 : 1200;
    setTimeout(() => {
      if (!view.isConnected) {
        void discardSession(client.auth);
        return;
      }
      firstPassword(client, session, email, { fromSignUp });
      revealScreen(host.firstElementChild);
    }, delay);
  }

  // The address is proved and this device holds the only session, and the account now gets its password and keys.
  /** @param {SupabaseClient} client @param {Session} session @param {string} email @param {{ error?: string, trusted?: CryptoKey | null, fromSignUp?: boolean }} [options] */
  function firstPassword(client, session, email, { error = '', trusted = null, fromSignUp = false } = {}) {
    const { auth } = client;
    let finished = false;
    function finish() {
      if (finished) return;
      finished = true;
      void discardSession(auth);
    }
    const form = render({ step: fromSignUp ? phrases.signUpStep(3, 3) : '', title: t.choosePassword,
      fields: `<input type="email" name="email" autocomplete="username" value="${e(email)}" hidden readonly>`
        + newPasswordFields({ id: 'auth-password' }),
      submit: t.createAccount, working: t.creatingAccount, email, back: finish,
      async action(fields, isCurrent) {
        const mismatch = passwordMismatch(fields);
        if (mismatch) return mismatch;
        let result;
        try { result = await finishSignUp(client, session, email, fields.password.value, isCurrent, trusted); }
        catch (failure) { return errorMessage(failure, t.signUpUnfinished); }
        if (result.saved) {
          // The saved session now belongs to this device.
          finished = true;
          await auth.dispose();
          return;
        }
        // The password is saved, so signing in works even though the account couldn't open here.
        if (isCurrent()) showSignIn({ email, notice: t.emailVerified });
        finish();
      },
    });
    /** @type {HTMLElement} */ (form.querySelector('[role="alert"]')).textContent = error;
  }

  /**
   * @param {string} email
   * @param {PendingCodeType} type
   * @param {string} [password]
   * @param {EnterCodeOptions} [options]
   */
  function enterCode(email, type, password, { resumed = false, fromSignIn = false, sentAt, createOptions } = {}) {
    const recovering = type === 'recovery';
    const isSignUpFlow = !recovering && !fromSignIn;
    // A resumed screen keeps the time its code was sent, so it still expires when the code does.
    // A redirect from sign-in (email_not_confirmed) didn't just send a fresh code.
    if (!resumed && !fromSignIn) rememberPendingCode(email, type);
    const resend = recovering ? () => sendResetCode(email) : () => request(async auth => {
      const { error } = await auth.resend({ type: 'signup', email });
      return error?.code === 'user_not_found' ? null : error;
    });
    const cooldown = fromSignIn ? 0 : resumed ? remainingResendCooldown(sentAt) : resendCooldownSeconds;
    const leave = isSignUpFlow
      ? { label: t.changeEmail, go: () => createAccount(email, createOptions ?? { switchTo: { prompt: t.haveAccount, label: t.signIn } }) }
      : undefined;
    const footer = isSignUpFlow ? `<p class="signin-hint signin-note">${e(t.verificationCodeHint)}</p>` : '';
    const form = render({ step: isSignUpFlow ? phrases.signUpStep(2, 3) : '', title: recovering ? t.resetPassword : t.verifyEmail,
      description: recovering
        ? phrases.resetCodeSent(email)
        : fromSignIn ? phrases.verificationCodeFromSignIn(email) : phrases.verificationCodeSent(email),
      fields: codeField, submit: t.verifyCode, working: t.verifyingCode, email,
      resendCooldown: cooldown,
      back: forgetPendingCode, leave, footer,
      async resend() {
        const error = await resend();
        if (!error) rememberPendingCode(email, type);
        return error;
      },
      async action(fields, isCurrent) {
        const client = await createClient();
        const { auth } = client;
        let keepSession = false;
        let saved = false;
        try {
          const { data, error } = await auth.verifyOtp({ email, token: fields.code.value.replace(/\s+/g, ''), type });
          if (error || !data.session) return errorMessage(error, t.codeRejected);
          // The code is used up either way, so a reload can't return to this screen.
          forgetPendingCode();
          if (!isCurrent()) return;
          if (recovering) {
            // Read from the server: the answer to the code can show the account as it was before the code.
            const { data: read, error: readError } = await auth.getUser();
            if (readError || !read?.user) return errorMessage(readError);
            const { user } = read;
            const trusted = await trustedDeviceKey(user.id).catch(() => null);
            if (!isCurrent()) return;
            // An account without a password envelope never finished signing up, so it gets its first password.
            if (hasPasswordKey(user)) {
              const hasRecovery = trusted ? true : await readRecoveryEnvelope(client, user.id).then(Boolean, () => true);
              if (!isCurrent()) return;
              choosePassword(client, user, trusted, hasRecovery);
            } else firstPassword(client, data.session, email, { trusted });
            keepSession = true;
            return;
          }
          let failure = '';
          // A password typed into the sign-in form may be shorter than a new account's has to be.
          if (password && [...password].length >= minimumPasswordLength) {
            try {
              const result = await finishSignUp(client, data.session, email, password, isCurrent);
              saved = result.saved;
              // The password is saved, so signing in works even though the account couldn't open here.
              if (!saved && isCurrent()) showSignIn({ email, notice: t.emailVerified });
              return;
            } catch (problem) { failure = errorMessage(problem, t.signUpUnfinished); }
          }
          if (!isCurrent()) return;
          if (failure) firstPassword(client, data.session, email, { error: failure, fromSignUp: isSignUpFlow });
          else showEmailVerified(client, data.session, email, { fromSignUp: isSignUpFlow });
          keepSession = true;
        } finally {
          // A saved session now belongs to this device.
          if (saved) await auth.dispose();
          else if (!keepSession) void discardSession(auth);
        }
      },
    });
    // Auto-submit once an 8-digit code is entered or pasted (without re-submitting the same rejected code).
    const codeInput = /** @type {HTMLInputElement | null} */ (form.elements.namedItem('code'));
    const submitButton = /** @type {HTMLButtonElement | null} */ (form.querySelector('[type="submit"]'));
    let lastAutoSubmitted = '';
    codeInput?.addEventListener('input', () => {
      const digits = codeInput.value.replace(/\s+/g, '');
      if (/^[0-9]{8}$/.test(digits) && digits !== lastAutoSubmitted && !submitButton?.disabled) {
        lastAutoSubmitted = digits;
        form.requestSubmit();
      } else if (digits.length < 8) {
        lastAutoSubmitted = '';
      }
    });
  }

  /** @param {SupabaseClient} client @param {User} user @param {CryptoKey | null} trusted @param {boolean} [hasRecovery] */
  function choosePassword(client, user, trusted, hasRecovery = true) {
    const { auth } = client;
    let finished = false;
    function finish() {
      if (finished) return;
      finished = true;
      void discardSession(auth);
    }
    const userEmail = user.email || '';
    const recoveryField = trusted ? '' : hasRecovery ? `
      <label class="field-label" for="auth-recovery-code">${t.recoveryCode}</label>
      <input id="auth-recovery-code" name="recoveryCode" type="text" autocomplete="off"
        spellcheck="false" autocapitalize="off" autocorrect="off" required>` : '';
    const footer = trusted ? '' : `
      <div class="signin-fallback">
        <p class="signin-fallback-title">${hasRecovery ? t.noRecoveryCodeTitle : 'No recovery code was set up for this account.'}</p>
        <p class="signin-hint">${t.noRecoveryCodeDetail}</p>
        <button type="button" class="text-button" id="start-over">${t.deleteAccountStartOver}</button>
      </div>`;
    const form = render({ title: t.newPassword,
      description: trusted ? t.newPasswordTrustedIntro : hasRecovery ? t.newPasswordRecoveryIntro : 'Without a recovery code or another signed-in device, your encrypted tasks and notes can’t be unlocked.',
      fields: `<input type="email" name="email" autocomplete="username" value="${e(userEmail)}" hidden readonly>`
        + recoveryField + (trusted || hasRecovery ? newPasswordFields({ id: 'auth-password', label: t.newPassword }) : ''),
      submit: trusted || hasRecovery ? t.savePassword : '', working: t.savingPassword, email: userEmail,
      back: finish, footer,
      async action(fields, isCurrent) {
        const password = fields.password.value;
        const mismatch = passwordMismatch(fields);
        if (mismatch) return mismatch;
        let key = trusted;
        const code = fields.recoveryCode?.value.trim();
        if (code) {
          try { key = await openRecoveryCode(client, user.id, code); }
          catch { return t.recoveryUnavailable; }
          if (!key) return t.recoveryCodeRejected;
        }
        if (!key) return t.recoveryRequired;
        const credentials = await changeAccountCredentials(userEmail, password, key);
        if (!isCurrent()) return;
        const { error } = await auth.updateUser(credentials);
        if (error) {
          const expired = error.name === 'AuthSessionMissingError' || ['session_not_found', 'session_expired'].includes(error.code ?? '');
          return errorMessage(error, expired ? t.resetSessionExpired : undefined);
        }
        if (isCurrent()) showSignIn({ email: userEmail, notice: t.passwordUpdated });
        finish();
      },
    });
    const startOver = /** @type {HTMLButtonElement | null} */ (form.querySelector('#start-over'));
    if (startOver) startOver.onclick = async () => {
      if (startOver.disabled) return;
      startOver.disabled = true;
      // The shared lists the account takes with it, as the server counts them.
      const stake = await sharedListsAtStake(client);
      if (!form.isConnected) return;
      render({ title: t.deleteAccountTitle, description: t.deleteAccountDetail,
        fields: startOverWarningHTML(stake), submit: t.deleteAccount, danger: true, email: userEmail,
        back: finish,
        async action(_fields, isCurrent) {
          const { error, localDataRemains } = await deleteVerifiedAccount(client, user.id);
          if (error) return error;
          if (isCurrent()) showAccountDeleted({ localDataRemains });
          finish();
        },
      });
    };
  }

  // Reopens the code screen saved before a reload. Without the password, a verified sign-up then chooses one.
  /** @param {PendingCode} pending */
  function resumeCode({ email, type, sentAt }) {
    enterCode(email, type, undefined, { resumed: true, sentAt });
  }

  return { createAccount, forgotPassword, verifyEmail, resumeCode };
}
