import { copy as t, escapeHTML as e, phrases } from './text.js';
import { bindPasswordVisibility, passwordField } from './password-field.js';
import { compactDialogHTML } from './view.js';
import { normalizeAccountEmail } from './core.js';
import {
  changeAccountCredentials, createAccountCredentials, hasPasswordKey, minimumPasswordLength,
  openRecoveryCode, trustedWorkspaceKey,
} from './account-keys.js';

const emailField = email => `
  <label class="field-label" for="auth-email">${t.email}</label>
  <input id="auth-email" name="email" type="email" autocomplete="username" value="${e(email)}" required>`;
const codeField = `
  <label class="field-label" for="auth-code">${t.emailCode}</label>
  <input id="auth-code" name="code" type="text" inputmode="numeric" autocomplete="one-time-code"
    pattern="[0-9]{6}" maxlength="6" required>`;

function errorMessage(error, fallback = t.accountRequestFailed) {
  if (error?.status === 429) return t.codeRateLimit;
  if (error?.code === 'weak_password') return t.passwordTooWeak;
  if (error?.code === 'same_password') return t.samePassword;
  if (error?.name === 'AuthRetryableFetchError' || error?.status >= 500) return t.signInUnavailable;
  return fallback;
}

async function discardSession(auth) {
  try { await auth.signOut({ scope: 'local' }); }
  catch { /* This session exists only in this client’s memory. */ }
  finally { await auth.dispose(); }
}

export function selfServiceForms({ panel, dialog, open, createClient, showSignIn, deleteVerifiedAccount }) {
  async function request(action) {
    const { auth } = createClient();
    try { return await action(auth); }
    finally { await auth.dispose(); }
  }

  function render({ title, description = '', fields, submit, action, email, resend, back, focusSelector, returnTo }) {
    const body = `
      ${description ? `<p class="signin-hint">${e(description)}</p>` : ''}
      <div class="signin-fields">
        ${fields}
        <div class="signin-error danger-text" role="alert"></div>
        <div class="signin-hint" role="status"></div>
      </div>`;
    const submitHTML = `<button type="submit" class="primary-button">${submit}</button>`;
    const resendHTML = resend ? `<button type="button" class="text-button" data-auth-resend>${t.resendCode}</button>` : '';
    if (dialog) {
      open(compactDialogHTML(title, body, resendHTML + submitHTML, { form: true, headerBack: true }), 'forward');
    } else {
      panel.innerHTML = `<form class="signin-form self-service-form" aria-labelledby="auth-title">
        <h2 id="auth-title" tabindex="-1">${title}</h2>
        ${body}${submitHTML}
        <div class="signin-auth-actions">
          <button type="button" class="text-button" data-auth-back>${t.backToSignIn}</button>
          ${resendHTML}
        </div>
      </form>`;
    }
    const form = panel.querySelector('form');
    form.method = 'post';
    bindPasswordVisibility(form);
    const alert = form.querySelector('[role="alert"]');
    const status = form.querySelector('[role="status"]');
    const buttons = form.querySelectorAll('button');
    const submitButton = form.querySelector('[type="submit"]');
    const isCurrent = () => form.isConnected && (!dialog || dialog.open);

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
      void run(submitButton, action);
    };
    form.querySelector('[data-auth-back], [data-action="dialog.back"]').onclick = () => {
      if (dialog && returnTo) return returnTo();
      const address = form.elements.email?.value.trim() || email;
      back?.();
      showSignIn({ email: address, focusSelector: dialog ? focusSelector : undefined });
    };
    if (resend) {
      const button = form.querySelector('[data-auth-resend]');
      button.onclick = () => run(button, async () => {
        const error = await resend();
        if (error) return errorMessage(error);
        status.textContent = t.codeResent;
      });
    }
    form.querySelector('h2').focus();
    return form;
  }

  function createAccount(email) {
    const focusSelector = '[data-self-service="create"]';
    render({ title: t.createAccount,
      fields: emailField(email) + passwordField({ id: 'auth-password', isNew: true }),
      submit: t.createAccount, email, focusSelector,
      async action(fields, isCurrent) {
        const address = normalizeAccountEmail(fields.email.value);
        const password = fields.password.value;
        if ([...password].length < minimumPasswordLength) return t.passwordTooWeak;
        const credentials = await createAccountCredentials(address, password);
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
        if (isCurrent()) verifyEmail(address, focusSelector);
      },
    });
  }

  function sendResetCode(email) {
    return request(async auth => (await auth.resetPasswordForEmail(email)).error);
  }

  function forgotPassword(email) {
    const focusSelector = '[data-self-service="reset"]';
    render({ title: t.resetPassword, fields: emailField(email), submit: t.sendResetCode, email, focusSelector,
      async action(fields, isCurrent) {
        const address = normalizeAccountEmail(fields.email.value);
        const error = await sendResetCode(address);
        if (error) return errorMessage(error);
        if (isCurrent()) enterCode(address, 'recovery', focusSelector);
      },
    });
  }

  function verifyEmail(email, focusSelector = '[type="submit"]') {
    enterCode(email, 'signup', focusSelector);
  }

  function enterCode(email, type, focusSelector) {
    const recovering = type === 'recovery';
    render({ title: recovering ? t.resetPassword : t.verifyEmail,
      description: recovering ? phrases.resetCodeSent(email) : phrases.verificationCodeSent(email),
      fields: codeField, submit: t.verifyCode, email, focusSelector,
      resend: recovering ? () => sendResetCode(email) : () => request(async auth => {
        const { error } = await auth.resend({ type: 'signup', email });
        return error?.code === 'user_not_found' ? null : error;
      }),
      async action(fields, isCurrent) {
        const client = createClient();
        const { auth } = client;
        let keepSession = false;
        try {
          const { data, error } = await auth.verifyOtp({ email, token: fields.code.value, type });
          if (error || !data.session) return errorMessage(error, t.codeRejected);
          if (!isCurrent()) return;
          if (recovering) {
            if (!hasPasswordKey(data.user)) return t.accountNeedsRecreation;
            const trusted = await trustedWorkspaceKey(data.user.id).catch(() => null);
            if (!isCurrent()) return;
            choosePassword(client, data.user, trusted, focusSelector);
            keepSession = true;
          } else showSignIn({ email, notice: t.emailVerified });
        } finally {
          if (!keepSession) void discardSession(auth);
        }
      },
    });
  }

  function choosePassword(client, user, trusted, focusSelector) {
    const { auth } = client;
    let finished = false;
    function finish() {
      if (finished) return;
      finished = true;
      dialog?.removeEventListener('close', finish);
      void discardSession(auth);
    }
    dialog?.addEventListener('close', finish);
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
      fields: passwordField({ id: 'auth-password', label: t.newPassword, isNew: true }) + recoveryFields,
      submit: t.savePassword, email: user.email, focusSelector,
      back: finish,
      async action(fields, isCurrent) {
        const password = fields.password.value;
        if ([...password].length < minimumPasswordLength) return t.passwordTooWeak;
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
    if (startOver) startOver.onclick = () => {
      render({ title: t.deleteAccountTitle, description: t.deleteAccountDetail,
        fields: '', submit: t.deleteAccount, email: user.email,
        back: finish,
        returnTo: () => { open(form, 'back'); startOver.focus(); },
        async action(_fields, isCurrent) {
          const { error, notice } = await deleteVerifiedAccount(client, user.id);
          if (error) return error;
          if (isCurrent()) showSignIn({ email: user.email, notice });
          finish();
        },
      });
    };
  }

  return { createAccount, forgotPassword, verifyEmail };
}
