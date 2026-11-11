import { copy as t, escapeHTML as e, phrases } from './text.js';
import { bindPasswordVisibility, passwordField } from './password-field.js';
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

export function selfServiceForms({ panel, createClient, showSignIn, deleteVerifiedAccount }) {
  async function request(action) {
    const { auth } = createClient();
    try { return await action(auth); }
    finally { await auth.dispose(); }
  }

  function render({ title, description = '', fields, submit, action, email, resend, back }) {
    panel.innerHTML = `<form class="signin-form self-service-form" method="post" aria-labelledby="auth-title">
      <h2 id="auth-title" tabindex="-1">${title}</h2>
      ${description ? `<p class="signin-hint">${e(description)}</p>` : ''}
      <div class="signin-fields">${fields}</div>
      <div class="signin-error danger-text" role="alert"></div>
      <div class="signin-hint" role="status"></div>
      <button type="submit" class="primary-button">${submit}</button>
      <div class="signin-auth-actions">
        <button type="button" class="text-button" data-auth-back>${t.backToSignIn}</button>
        ${resend ? `<button type="button" class="text-button" data-auth-resend>${t.resendCode}</button>` : ''}
      </div>
    </form>`;
    const form = panel.querySelector('form');
    bindPasswordVisibility(form);
    const alert = form.querySelector('[role="alert"]');
    const status = form.querySelector('[role="status"]');
    const buttons = form.querySelectorAll('button');
    const submitButton = form.querySelector('[type="submit"]');

    async function run(button, operation) {
      if (button.disabled) return;
      const label = button.textContent;
      for (const control of buttons) control.disabled = true;
      button.textContent = t.accountWorking;
      alert.textContent = status.textContent = '';
      try { alert.textContent = await operation(form.elements) || ''; }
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
    form.querySelector('[data-auth-back]').onclick = () => {
      const address = form.elements.email?.value.trim() || email;
      back?.();
      showSignIn({ email: address });
    };
    if (resend) {
      const button = form.querySelector('[data-auth-resend]');
      button.onclick = () => run(button, async () => {
        const error = await resend();
        if (error) return errorMessage(error);
        status.textContent = t.codeResent;
      });
    }
    form.querySelector('#auth-title').focus();
    return form;
  }

  function createAccount(email) {
    render({ title: t.createAccount, description: 'Your password unlocks your encrypted notes on each device.',
      fields: emailField(email) + passwordField({ id: 'auth-password', isNew: true }),
      submit: t.createAccount, email,
      async action(fields) {
        const address = normalizeAccountEmail(fields.email.value);
        const password = fields.password.value;
        if ([...password].length < minimumPasswordLength) return t.passwordTooWeak;
        const credentials = await createAccountCredentials(address, password);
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
        verifyEmail(address);
      },
    });
  }

  function sendResetCode(email) {
    return request(async auth => (await auth.resetPasswordForEmail(email)).error);
  }

  function forgotPassword(email) {
    render({ title: t.resetPassword, fields: emailField(email), submit: t.sendResetCode, email,
      async action(fields) {
        const address = normalizeAccountEmail(fields.email.value);
        const error = await sendResetCode(address);
        if (error) return errorMessage(error);
        enterCode(address, 'recovery');
      },
    });
  }

  function verifyEmail(email) {
    enterCode(email, 'signup');
  }

  function enterCode(email, type) {
    const recovering = type === 'recovery';
    render({ title: recovering ? t.resetPassword : t.verifyEmail,
      description: recovering ? phrases.resetCodeSent(email) : phrases.verificationCodeSent(email),
      fields: codeField, submit: t.verifyCode, email,
      resend: recovering ? () => sendResetCode(email) : () => request(async auth => {
        const { error } = await auth.resend({ type: 'signup', email });
        return error?.code === 'user_not_found' ? null : error;
      }),
      async action(fields) {
        const client = createClient();
        const { auth } = client;
        let keepSession = false;
        try {
          const { data, error } = await auth.verifyOtp({ email, token: fields.code.value, type });
          if (error || !data.session) return errorMessage(error, t.codeRejected);
          if (recovering) {
            if (!hasPasswordKey(data.user)) return t.accountNeedsRecreation;
            await choosePassword(client, data.user);
            keepSession = true;
          } else showSignIn({ email, notice: t.emailVerified });
        } finally {
          if (!keepSession) void discardSession(auth);
        }
      },
    });
  }

  async function choosePassword(client, user) {
    const { auth } = client;
    const trusted = await trustedWorkspaceKey(user.id).catch(() => null);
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
      submit: t.savePassword, email: user.email,
      back: () => { void discardSession(auth); },
      async action(fields) {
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
        const { error } = await auth.updateUser(credentials);
        if (error) {
          const expired = error.name === 'AuthSessionMissingError' || ['session_not_found', 'session_expired'].includes(error.code);
          return errorMessage(error, expired ? t.resetSessionExpired : undefined);
        }
        showSignIn({ email: user.email, notice: key ? t.passwordUpdated : t.passwordUpdatedNotesLocked });
        void discardSession(auth);
      },
    });
    if (!trusted) form.querySelector('#start-over').onclick = () => {
      render({ title: t.deleteAccountTitle, description: t.deleteAccountDetail,
        fields: '', submit: t.deleteAccount, email: user.email,
        back: () => { void discardSession(auth); },
        async action() {
          const { error, notice } = await deleteVerifiedAccount(client, user.id);
          if (error) return error;
          showSignIn({ email: user.email, notice });
          void discardSession(auth);
        },
      });
    };
  }

  return { createAccount, forgotPassword, verifyEmail };
}
