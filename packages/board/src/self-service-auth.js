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

export function freshPendingCode(record, now = Date.now()) {
  if (!record || typeof record.email !== 'string' || !record.email || !['signup', 'recovery'].includes(record.type)) return null;
  const age = now - record.sentAt;
  return Number.isFinite(age) && age >= 0 && age < emailCodeLifetime
    ? { email: record.email, type: record.type, sentAt: record.sentAt }
    : null;
}

export function remainingResendCooldown(sentAt, now = Date.now()) {
  if (!Number.isFinite(sentAt)) return 0;
  return Math.max(0, Math.ceil((sentAt + resendCooldownSeconds * 1000 - now) / 1000));
}

export function pendingEmailCode() {
  try {
    const pending = freshPendingCode(JSON.parse(localStorage.getItem(pendingCodeKey) ?? 'null'));
    if (!pending) localStorage.removeItem(pendingCodeKey);
    return pending;
  } catch { return null; }
}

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
 */
export async function sharedListsAtStake(client) {
  try {
    const { data, error } = await client.rpc('noticas_account_shared_lists');
    const row = Array.isArray(data) ? data[0] : data;
    if (error || !row) return null;
    const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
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

export function authUnavailable(error) {
  return error?.name === 'AuthRetryableFetchError' || error?.status >= 500
    || (error?.status === 401 && /\bapi key\b/i.test(error.message));
}

function errorMessage(error, fallback = t.accountRequestFailed) {
  if (error?.status === 429) return t.codeRateLimit;
  if (error?.code === 'weak_password') return t.passwordTooWeak;
  if (error?.code === 'same_password') return t.samePassword;
  if (authUnavailable(error)) return t.signInUnavailable;
  return fallback;
}

async function discardSession(auth) {
  try { await auth.signOut({ scope: 'local' }); }
  catch { /* This session exists only in this client’s memory. */ }
  finally { await auth.dispose(); }
}

export function selfServiceForms({ panel, createClient, showSignIn, showAccountDeleted, deleteVerifiedAccount, openSession }) {
  async function request(action) {
    const { auth } = await createClient();
    try { return await action(auth); }
    finally { await auth.dispose(); }
  }

  // `leave` replaces Back to sign in when the form was opened from somewhere other than the sign-in form.
  // `switchTo` instead shows the way back as a line under the button, such as "Already have an account? Sign in".
  /**
   * @param {{ step?: string, title: string, description?: string, fields: string, submit: string, working?: string, danger?: boolean, action: any, email: string, resend?: any, resendCooldown?: boolean | number, back?: any, leave?: any, switchTo?: any, footer?: string }} opts
   */
  function render({ step = '', title, description = '', fields, submit, working = t.accountWorking, danger = false, action, email, resend, resendCooldown = false, back, leave, switchTo, footer = '' }) {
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
    panel.innerHTML = `<form class="signin-form self-service-form" aria-labelledby="auth-title">
      ${step ? `<p class="signin-step">${e(step)}</p>` : ''}
      <h1 id="auth-title" tabindex="-1">${title}</h1>
      ${body}${submitHTML}${leaveHTML}${footer}
    </form>`;
    const form = panel.querySelector('form');
    prepareAccountForm(form);
    const alert = form.querySelector('[role="alert"]');
    const status = form.querySelector('[role="status"]');
    const buttons = form.querySelectorAll('button');
    const submitButton = form.querySelector('[type="submit"]');
    const resendButton = form.querySelector('[data-auth-resend]');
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

    async function run(button, operation, busyLabel = working) {
      if (button.disabled || busy || !isCurrent()) return;
      busy = true;
      const label = button.textContent;
      for (const control of buttons) control.disabled = true;
      button.textContent = busyLabel;
      alert.textContent = status.textContent = '';
      try { alert.textContent = await operation(form.elements, isCurrent) || ''; }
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
    form.querySelector('[data-auth-back]').onclick = () => {
      if (cooldownTimer !== null) clearInterval(cooldownTimer);
      cooldownTimer = null;
      const address = form.elements.email?.value.trim() || email;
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
    form.querySelector('h1').focus();
    return form;
  }

  /**
   * @param {string} email
   * @param {{ leave?: any, switchTo?: any }} [options]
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
        if (error && !['user_already_exists', 'email_exists'].includes(error.code)) return errorMessage(error);
        if (isCurrent()) verifyEmail(address, undefined, { createOptions: { leave, switchTo } });
      },
    });
  }

  function sendResetCode(email) {
    return request(async auth => (await auth.resetPasswordForEmail(email)).error);
  }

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
  function verifyEmail(email, password, options) {
    enterCode(email, 'signup', password, options);
  }

  // Saves the person's password and keys on the account their code just proved, then opens it on this device.
  async function finishSignUp(client, session, email, password, isCurrent, trusted = null) {
    const { user, wrappingKey } = await claimAccount(client.auth, { email, password, trusted });
    if (!isCurrent()) return { saved: false };
    return openSession({ ...session, user }, wrappingKey, isCurrent);
  }

  // Brief confirmation after a sign-up code is accepted, before moving to password creation.
  function showEmailVerified(client, session, email, { fromSignUp = false } = {}) {
    panel.innerHTML = `<div class="auth-verified" role="status">
      <span class="auth-verified-mark" aria-hidden="true">${icon('check')}</span>
      <h1 id="auth-title" tabindex="-1">${t.emailVerifiedTitle}</h1>
      <p class="signin-hint">${e(email)}</p>
    </div>`;
    const view = panel.firstElementChild;
    view.querySelector('h1').focus();
    const delay = prefersReducedMotion() ? 700 : 1200;
    setTimeout(() => {
      if (!view.isConnected) {
        void discardSession(client.auth);
        return;
      }
      firstPassword(client, session, email, { fromSignUp });
      revealScreen(panel.firstElementChild);
    }, delay);
  }

  // The address is proved and this device holds the only session, and the account now gets its password and keys.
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
    form.querySelector('[role="alert"]').textContent = error;
  }

  /**
   * @param {string} email
   * @param {'signup' | 'recovery'} type
   * @param {string} [password]
   * @param {{ resumed?: boolean, fromSignIn?: boolean, sentAt?: number, createOptions?: { leave?: any, switchTo?: any } }} [options]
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
            } else firstPassword(client, data.session, email, /** @type {any} */ ({ trusted }));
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
    const codeInput = form.elements.code;
    const submitButton = form.querySelector('[type="submit"]');
    let lastAutoSubmitted = '';
    codeInput?.addEventListener('input', () => {
      const digits = codeInput.value.replace(/\s+/g, '');
      if (/^[0-9]{8}$/.test(digits) && digits !== lastAutoSubmitted && !submitButton.disabled) {
        lastAutoSubmitted = digits;
        form.requestSubmit();
      } else if (digits.length < 8) {
        lastAutoSubmitted = '';
      }
    });
  }

  function choosePassword(client, user, trusted, hasRecovery = true) {
    const { auth } = client;
    let finished = false;
    function finish() {
      if (finished) return;
      finished = true;
      void discardSession(auth);
    }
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
      fields: `<input type="email" name="email" autocomplete="username" value="${e(user.email || '')}" hidden readonly>`
        + recoveryField + (trusted || hasRecovery ? newPasswordFields({ id: 'auth-password', label: t.newPassword }) : ''),
      submit: trusted || hasRecovery ? t.savePassword : '', working: t.savingPassword, email: user.email,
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
        const credentials = await changeAccountCredentials(user.email, password, key);
        if (!isCurrent()) return;
        const { error } = await auth.updateUser(credentials);
        if (error) {
          const expired = error.name === 'AuthSessionMissingError' || ['session_not_found', 'session_expired'].includes(error.code);
          return errorMessage(error, expired ? t.resetSessionExpired : undefined);
        }
        if (isCurrent()) showSignIn({ email: user.email, notice: t.passwordUpdated });
        finish();
      },
    });
    const startOver = form.querySelector('#start-over');
    if (startOver) startOver.onclick = async () => {
      if (startOver.disabled) return;
      startOver.disabled = true;
      // The shared lists the account takes with it, as the server counts them.
      const stake = await sharedListsAtStake(client);
      if (!form.isConnected) return;
      render({ title: t.deleteAccountTitle, description: t.deleteAccountDetail,
        fields: startOverWarningHTML(stake), submit: t.deleteAccount, danger: true, email: user.email,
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
  function resumeCode({ email, type, sentAt }) {
    enterCode(email, type, undefined, { resumed: true, sentAt });
  }

  return { createAccount, forgotPassword, verifyEmail, resumeCode };
}
