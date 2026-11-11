import { copy as t, escapeHTML as e, phrases } from './text.js';

const emailField = email => `
  <label class="field-label" for="auth-email">${t.email}</label>
  <input id="auth-email" name="email" type="email" autocomplete="username" value="${e(email)}" required>`;
const passwordField = label => `
  <label class="field-label" for="auth-password">${label}</label>
  <input id="auth-password" name="password" type="password" autocomplete="new-password"
    minlength="8" aria-describedby="auth-password-hint" required>
  <p id="auth-password-hint" class="signin-hint">${t.passwordLength}</p>`;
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

export function selfServiceForms({ panel, createClient, showSignIn }) {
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
  }

  function createAccount(email) {
    render({ title: t.createAccount, fields: emailField(email) + passwordField(t.password),
      submit: t.createAccount, email,
      async action(fields) {
        const address = fields.email.value.trim();
        const password = fields.password.value;
        const error = await request(async auth => {
          const result = await auth.signUp({ email: address, password });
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
        const address = fields.email.value.trim();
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
        const { auth } = createClient();
        let keepSession = false;
        try {
          const { data, error } = await auth.verifyOtp({ email, token: fields.code.value, type });
          if (error || !data.session) return errorMessage(error, t.codeRejected);
          if (recovering) {
            choosePassword(email, auth);
            keepSession = true;
          } else showSignIn({ email, notice: t.emailVerified });
        } finally {
          if (!keepSession) void discardSession(auth);
        }
      },
    });
  }

  function choosePassword(email, auth) {
    render({ title: t.newPassword, fields: passwordField(t.newPassword), submit: t.savePassword, email,
      back: () => { void discardSession(auth); },
      async action(fields) {
        const { error } = await auth.updateUser({ password: fields.password.value });
        if (error) {
          const expired = error.name === 'AuthSessionMissingError' || ['session_not_found', 'session_expired'].includes(error.code);
          return errorMessage(error, expired ? t.resetSessionExpired : undefined);
        }
        showSignIn({ email, notice: t.passwordUpdated });
        void discardSession(auth);
      },
    });
  }

  return { createAccount, forgotPassword, verifyEmail };
}
