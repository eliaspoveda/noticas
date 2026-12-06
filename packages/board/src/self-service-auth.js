import { copy as t, escapeHTML as e, phrases } from './text.js';
import { fieldProblem, newPasswordFields, passwordMismatch, prepareAccountForm } from './password-field.js';
import { normalizeAccountEmail, trustedDeviceKey } from './core.js';
import {
  changeAccountCredentials, hasPasswordKey, newAccountCredentials,
  openRecoveryCode,
} from './account-keys.js';

const emailField = email => `
  <label class="field-label" for="auth-email">${t.email}</label>
  <input id="auth-email" name="email" type="email" autocomplete="username" value="${e(email)}" required>`;
const codeField = `
  <label class="field-label" for="auth-code">${t.emailCode}</label>
  <input id="auth-code" name="code" type="text" inputmode="numeric" autocomplete="one-time-code"
    pattern="[0-9]{6}" maxlength="6" required>`;

// An email code screen survives a reload, such as Android closing the app while someone checks their
// email. Only the address and the kind of code are kept, never the password, and only while the code is valid.
const pendingCodeKey = 'noticas.pending-email-code';
export const emailCodeLifetime = 10 * 60 * 1000;

export function freshPendingCode(record, now = Date.now()) {
  if (!record || typeof record.email !== 'string' || !record.email || !['signup', 'recovery'].includes(record.type)) return null;
  const age = now - record.sentAt;
  return Number.isFinite(age) && age >= 0 && age < emailCodeLifetime ? { email: record.email, type: record.type } : null;
}

export function pendingEmailCode() {
  try {
    const pending = freshPendingCode(JSON.parse(localStorage.getItem(pendingCodeKey)));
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
 * signed in: `owned` lists deleted for everyone, the `people` on them, and the lists of others it is `joined` to.
 * Null when the server couldn't say. "Delete account and start over" runs with nothing unlocked, so it can't read
 * the lists themselves.
 */
export async function sharedListsAtStake(client) {
  try {
    const { data, error } = await client.rpc('noticas_account_shared_lists');
    const row = Array.isArray(data) ? data[0] : data;
    if (error || !row) return null;
    const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
    return { owned: count(row.owned_lists), people: count(row.owned_people), joined: count(row.joined_lists) };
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

export function selfServiceForms({ panel, createClient, showSignIn, deleteVerifiedAccount, openSession }) {
  async function request(action) {
    const { auth } = createClient();
    try { return await action(auth); }
    finally { await auth.dispose(); }
  }

  // `leave` replaces Back to sign in when the form was opened from somewhere other than the sign-in form.
  // `switchTo` instead shows the way back as a line under the button, such as "Already have an account? Sign in".
  function render({ title, description = '', fields, submit, action, email, resend, back, leave, switchTo }) {
    const body = `
      ${description ? `<p class="signin-hint">${e(description)}</p>` : ''}
      <div class="signin-fields">
        ${fields}
        <div class="signin-error danger-text" role="alert"></div>
        <div class="signin-hint" role="status"></div>
      </div>`;
    const submitHTML = `<button type="submit" class="primary-button">${submit}</button>`;
    const resendHTML = resend ? `<button type="button" class="text-button" data-auth-resend>${t.resendCode}</button>` : '';
    const leaveHTML = switchTo
      ? `<p class="signin-switch">${switchTo.prompt}
        <button type="button" class="text-button" data-auth-back data-auth-switch>${switchTo.label}</button></p>`
      : `<div class="signin-auth-actions">
        <button type="button" class="text-button" data-auth-back>${leave?.label ?? t.backToSignIn}</button>
        ${resendHTML}
      </div>`;
    panel.innerHTML = `<form class="signin-form self-service-form" aria-labelledby="auth-title">
      <h1 id="auth-title" tabindex="-1">${title}</h1>
      ${body}${submitHTML}${leaveHTML}
    </form>`;
    const form = panel.querySelector('form');
    prepareAccountForm(form);
    const alert = form.querySelector('[role="alert"]');
    const status = form.querySelector('[role="status"]');
    const buttons = form.querySelectorAll('button');
    const submitButton = form.querySelector('[type="submit"]');
    const isCurrent = () => form.isConnected;

    async function run(button, operation) {
      if (button.disabled || !isCurrent()) return;
      const label = button.textContent;
      for (const control of buttons) control.disabled = true;
      button.textContent = t.accountWorking;
      alert.textContent = status.textContent = '';
      try { alert.textContent = await operation(form.elements, isCurrent) || ''; }
      catch (error) { alert.textContent = errorMessage(error); }
      finally {
        for (const control of buttons) control.disabled = false;
        button.textContent = label;
      }
    }

    form.onsubmit = event => {
      event.preventDefault();
      if (submitButton.disabled) return;
      const problem = fieldProblem(form);
      status.textContent = '';
      alert.textContent = problem;
      if (!problem) void run(submitButton, action);
    };
    form.querySelector('[data-auth-back]').onclick = () => {
      const address = form.elements.email?.value.trim() || email;
      back?.();
      if (leave) leave.go();
      else showSignIn({ email: address });
    };
    if (resend) {
      const button = form.querySelector('[data-auth-resend]');
      button.onclick = () => run(button, async () => {
        const error = await resend();
        if (error) return errorMessage(error);
        status.textContent = t.codeResent;
      });
    }
    form.querySelector('h1').focus();
    return form;
  }

  function createAccount(email, { leave, switchTo } = {}) {
    render({ title: t.createAccount, description: t.createAccountIntro,
      fields: emailField(email) + newPasswordFields({ id: 'auth-password' }),
      submit: t.createAccount, email, leave, switchTo,
      async action(fields, isCurrent) {
        const address = normalizeAccountEmail(fields.email.value);
        const password = fields.password.value;
        const mismatch = passwordMismatch(fields);
        if (mismatch) return mismatch;
        const { credentials, wrappingKey } = await newAccountCredentials(address, password);
        if (!isCurrent()) return;
        const error = await request(async auth => {
          const result = await auth.signUp({
            email: address, password: credentials.password, options: { data: credentials.data },
          });
          if (result.data.session) {
            await auth.signOut({ scope: 'local' });
            return new Error('Email confirmation is required');
          }
          return result.error;
        });
        if (error && !['user_already_exists', 'email_exists'].includes(error.code)) return errorMessage(error);
        if (isCurrent()) verifyEmail(address, wrappingKey);
      },
    });
  }

  function sendResetCode(email) {
    return request(async auth => (await auth.resetPasswordForEmail(email)).error);
  }

  function forgotPassword(email) {
    render({ title: t.resetPassword, fields: emailField(email), submit: t.sendResetCode, email,
      async action(fields, isCurrent) {
        const address = normalizeAccountEmail(fields.email.value);
        const error = await sendResetCode(address);
        if (error) return errorMessage(error);
        if (isCurrent()) enterCode(address, 'recovery');
      },
    });
  }

  // With the wrapping key from the password just entered, a verified account opens right away.
  // It stays in memory only while this form is open; otherwise the person signs in after verifying.
  function verifyEmail(email, wrappingKey) {
    enterCode(email, 'signup', wrappingKey);
  }

  function enterCode(email, type, wrappingKey, { resumed = false } = {}) {
    const recovering = type === 'recovery';
    // A resumed screen keeps the time its code was sent, so it still expires when the code does.
    if (!resumed) rememberPendingCode(email, type);
    const resend = recovering ? () => sendResetCode(email) : () => request(async auth => {
      const { error } = await auth.resend({ type: 'signup', email });
      return error?.code === 'user_not_found' ? null : error;
    });
    render({ title: recovering ? t.resetPassword : t.verifyEmail,
      description: recovering ? phrases.resetCodeSent(email) : phrases.verificationCodeSent(email),
      fields: codeField, submit: t.verifyCode, email,
      back: forgetPendingCode,
      async resend() {
        const error = await resend();
        if (!error) rememberPendingCode(email, type);
        return error;
      },
      async action(fields, isCurrent) {
        const client = createClient();
        const { auth } = client;
        let keepSession = false;
        let saved = false;
        try {
          const { data, error } = await auth.verifyOtp({ email, token: fields.code.value, type });
          if (error || !data.session) return errorMessage(error, t.codeRejected);
          // The code is used up either way, so a reload can't return to this screen.
          forgetPendingCode();
          if (!isCurrent()) return;
          if (recovering) {
            if (!hasPasswordKey(data.user)) return t.accountNotesLocked;
            const trusted = await trustedDeviceKey(data.user.id).catch(() => null);
            if (!isCurrent()) return;
            choosePassword(client, data.user, trusted);
            keepSession = true;
            return;
          }
          // The code is used up, so if the account can't open here, signing in still works.
          if (wrappingKey) {
            try { saved = (await openSession(data.session, wrappingKey, isCurrent)).saved; }
            catch { /* Fall back to signing in. */ }
          }
          if (!saved && isCurrent()) showSignIn({ email, notice: t.emailVerified });
        } finally {
          // A saved session now belongs to this device.
          if (saved) await auth.dispose();
          else if (!keepSession) void discardSession(auth);
        }
      },
    });
  }

  function choosePassword(client, user, trusted) {
    const { auth } = client;
    let finished = false;
    function finish() {
      if (finished) return;
      finished = true;
      void discardSession(auth);
    }
    const recoveryFields = trusted ? '' : `
      <label class="field-label" for="auth-recovery-code">${t.recoveryCode}</label>
      <input id="auth-recovery-code" name="recoveryCode" type="password" autocomplete="off"
        spellcheck="false" autocapitalize="off" autocorrect="off">
      <label class="preference"><span>Reset sign-in only and leave my notes locked</span>
        <input name="accountOnly" type="checkbox"></label>
      <button type="button" class="text-button" id="start-over">Delete account and start over</button>`;
    const form = render({ title: t.newPassword,
      description: trusted
        ? 'This device can recover your notes when you reset your password.'
        : 'Use your recovery code to keep access to your notes. You can also reset from a device that can still open them.',
      fields: newPasswordFields({ id: 'auth-password', label: t.newPassword }) + recoveryFields,
      submit: t.savePassword, email: user.email,
      back: finish,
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
        if (!key && !fields.accountOnly?.checked) return t.recoveryRequired;
        const credentials = await changeAccountCredentials(user.email, password, key);
        if (!isCurrent()) return;
        const { error } = await auth.updateUser(credentials);
        if (error) {
          const expired = error.name === 'AuthSessionMissingError' || ['session_not_found', 'session_expired'].includes(error.code);
          return errorMessage(error, expired ? t.resetSessionExpired : undefined);
        }
        if (isCurrent()) showSignIn({ email: user.email, notice: key ? t.passwordUpdated : t.passwordUpdatedNotesLocked });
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
        fields: startOverWarningHTML(stake), submit: t.deleteAccount, email: user.email,
        back: finish,
        async action(_fields, isCurrent) {
          const { error, notice } = await deleteVerifiedAccount(client, user.id);
          if (error) return error;
          if (isCurrent()) showSignIn({ email: user.email, notice });
          finish();
        },
      });
    };
  }

  // Reopens the code screen saved before a reload. Without the password, a verified sign-up then signs in.
  function resumeCode({ email, type }) {
    enterCode(email, type, undefined, { resumed: true });
  }

  return { createAccount, forgotPassword, verifyEmail, resumeCode };
}
