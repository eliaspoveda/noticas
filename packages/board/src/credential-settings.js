import { account } from './account.js';
import { find, part } from './dom.js';
import { ACCOUNT_NAME_LIMIT } from './core.js';
import { emailCodeAttributes, fieldProblem, newPasswordFields, passwordField, passwordMismatch, prepareAccountForm } from './password-field.js';
import { copy as t, escapeHTML as e, phrases as p } from './text.js';
import { compactDialogHTML } from './view.js';

/** @param {string} id @param {string} name */
const codeInput = (id, name) => `<input id="${id}" name="${name}" ${emailCodeAttributes}>`;

const editable = 'input:not([disabled]):not([hidden])';

/**
 * @typedef {(content: string) => HTMLDialogElement} OpenForm Shows a form in the dialog it returns.
 * @typedef {{ open: OpenForm, setPending: (pending: boolean) => void, done: (message: string) => void }} CredentialSetting
 */

/**
 * Renders a Settings form and runs its submit action with every control locked. The action returns
 * an error to show, or nothing once it has moved on.
 * @param {{
 *   open: OpenForm, setPending: (pending: boolean) => void, title: string, body: string, submit: string,
 *   submitClass?: string, submitId?: string, pendingLabel?: string,
 *   action: (fields: Record<string, HTMLInputElement>, isCurrent: () => boolean) => Promise<string | null | void>,
 * }} options
 */
export function accountForm({ open, setPending, title, body, submit, submitClass = 'primary-button', submitId = '', pendingLabel = t.accountWorking, action }) {
  const content = `${body}
    <p class="signin-error danger-text" role="alert" data-form-error></p>`;
  const actions = `<button type="submit"${submitId ? ` id="${submitId}"` : ''} class="${submitClass}">${submit}</button>`;
  const dialog = open(compactDialogHTML(title, `<div class="signin-fields">${content}</div>`, actions, { form: true, headerBack: true }));
  /** @type {HTMLFormElement} */
  const form = part(dialog, 'form');
  prepareAccountForm(form);
  const alert = part(form, '[data-form-error]');
  /** @type {HTMLButtonElement} */
  const button = part(form, '[type="submit"]');
  /** @type {HTMLButtonElement} */
  const back = part(dialog, '[data-action="dialog.back"]');
  const isCurrent = () => form.isConnected && dialog.open;
  form.onsubmit = async event => {
    event.preventDefault();
    if (button.disabled) return;
    alert.textContent = fieldProblem(form);
    if (alert.textContent) return;
    /** @type {(HTMLInputElement | HTMLButtonElement)[]} */
    const controls = [.../** @type {NodeListOf<HTMLInputElement>} */ (form.querySelectorAll('input:not([data-locked]), button')), back];
    for (const control of controls) control.disabled = true;
    setPending(true);
    button.textContent = pendingLabel;
    alert.textContent = '';
    let error;
    try { error = await action(/** @type {HTMLFormControlsCollection & Record<string, HTMLInputElement>} */ (form.elements), isCurrent); }
    finally {
      setPending(false);
      for (const control of controls) control.disabled = 'locked' in control.dataset;
      button.textContent = submit;
    }
    if (!isCurrent()) return;
    if (error) alert.textContent = error;
    if (!error && !form.querySelector('[aria-invalid="true"]')) return;
    /** @type {HTMLInputElement | null} */
    const field = find(form, '[aria-invalid="true"]') || find(form, editable);
    field?.focus();
    field?.select?.();
  };
  (find(form, editable) || button).focus();
  return form;
}

/** The field for the account's name, as Settings and the offer after sharing show it. */
export function accountNameFieldHTML(id = 'account-name') {
  return `<p class="signin-hint">${t.accountNameHint}</p>
    <label class="field-label" for="${id}">${t.accountNameLabel}</label>
    <input id="${id}" name="name" type="text" autocomplete="name" autocapitalize="words" spellcheck="false" maxlength="${ACCOUNT_NAME_LIMIT}" value="${e(account.name || '')}">`;
}

/** @param {CredentialSetting} options */
export function showAccountName({ open, setPending, done }) {
  const hadName = Boolean(account.name);
  accountForm({ open, setPending, title: t.accountNameTitle, submit: t.accountNameSave, body: accountNameFieldHTML(),
    async action(fields, isCurrent) {
      const error = await account.setName?.(fields.name.value);
      if (error) return error;
      if (isCurrent()) done(account.name ? t.accountNameSaved : hadName ? t.accountNameRemoved : '');
    },
  });
}

/** @param {CredentialSetting} options */
export function showChangePassword({ open, setPending, done }) {
  const forgot = account.resetPassword
    ? `<button type="button" class="text-button credential-forgot" data-forgot-password>${t.forgotPassword}</button>` : '';
  const form = accountForm({ open, setPending, title: t.changePassword, submit: t.changePassword,
    body: `<p class="signin-hint">${t.changePasswordDetail}</p>
      <input type="email" name="email" autocomplete="username" value="${e(account.email || '')}" hidden readonly>
      ${passwordField({ id: 'current-password', label: t.currentPassword, name: 'currentPassword', action: forgot })}
      <p class="signin-error danger-text current-password-error" role="alert"></p>
      ${newPasswordFields({ id: 'new-password', label: t.newPassword, name: 'newPassword' })}`,
    async action(fields, isCurrent) {
      const matchHint = form.querySelector('.password-match');
      const currentError = form.querySelector('.current-password-error');
      if (currentError) currentError.textContent = '';
      const mismatch = passwordMismatch(fields, 'newPassword');
      if (mismatch) {
        if (matchHint) {
          matchHint.textContent = '';
          matchHint.classList.remove('is-met', 'is-wrong');
        }
        return mismatch;
      }
      const error = await account.changePassword?.({ password: fields.currentPassword.value, newPassword: fields.newPassword.value });
      if (error) {
        if (matchHint) {
          matchHint.textContent = '';
          matchHint.classList.remove('is-met', 'is-wrong');
        }
        if (error === t.passwordRejected && currentError) {
          fields.currentPassword.setAttribute('aria-invalid', 'true');
          currentError.textContent = error;
          return '';
        }
        return error;
      }
      if (isCurrent()) done(t.passwordChanged);
    },
  });
  const current = find(form, '[name="currentPassword"]');
  current?.addEventListener('input', () => {
    current.removeAttribute('aria-invalid');
    const currentError = form.querySelector('.current-password-error');
    if (currentError) currentError.textContent = '';
  });
  const forgotButton = find(form, '[data-forgot-password]');
  if (forgotButton) forgotButton.onclick = () => showResetPassword({ open, setPending });
}

// Resetting from Settings signs out here and continues on the sign-in page, where this device's key
// keeps the notes unlocked, so a forgotten password doesn't need the recovery code.
/** @param {Pick<CredentialSetting, 'open' | 'setPending'>} options */
async function showResetPassword({ open, setPending }) {
  const notesKept = await account.canRecoverNotes?.();
  accountForm({ open, setPending, title: t.resetPassword, submit: t.sendResetCode,
    body: `<p class="signin-hint">${e(p.resetPasswordSignOut(account.email || ''))}</p>
      <p class="signin-hint">${notesKept ? t.resetPasswordNotesKept : t.resetPasswordNotesLocked}</p>`,
    action: async () => account.resetPassword?.(),
  });
}

/** @param {CredentialSetting} options */
export function showChangeEmail({ open, setPending, done }) {
  if (account.emailChangeUnfinished) return showFinishEmailChange({ open, setPending, done });
  accountForm({ open, setPending, title: t.changeEmail, submit: t.sendCodes,
    body: `<p class="signin-hint">${t.changeEmailDetail}</p>
      <input type="email" name="email" autocomplete="username" value="${e(account.email || '')}" hidden readonly>
      <label class="field-label" for="new-email">${t.newEmail}</label>
      <input id="new-email" name="newEmail" type="email" autocomplete="email" spellcheck="false" autocapitalize="off" required>
      ${passwordField({ id: 'change-email-password' })}`,
    async action(fields, isCurrent) {
      const { error, pending } = (await account.requestEmailChange?.({ email: fields.newEmail.value, password: fields.password.value })) ?? {};
      if (error) return error;
      if (isCurrent() && pending) confirmEmailCodes({ open, setPending, done, pending });
    },
  });
}

/** @param {CredentialSetting & { pending: import('./account.js').EmailChange }} options */
function confirmEmailCodes({ open, setPending, done, pending }) {
  const addresses = [pending.current, pending.email];
  accountForm({ open, setPending, title: t.changeEmail, submit: t.confirmEmail,
    body: `<p class="signin-hint">${e(p.emailChangeCodesSent(pending.current, pending.email))}</p>
      ${addresses.map((address, index) => `<label class="field-label" for="email-code-${index}">${e(p.emailChangeCode(address))}</label>
        ${codeInput(`email-code-${index}`, `code${index}`)}`).join('')}`,
    async action(fields, isCurrent) {
      const codes = Object.fromEntries(addresses.map((address, index) => [address, fields[`code${index}`].value]));
      const error = await account.confirmEmailChange?.(pending, codes);
      if (!isCurrent()) return;
      addresses.forEach((address, index) => {
        const input = fields[`code${index}`];
        if (pending.confirmed.has(address)) {
          input.dataset.locked = '';
          input.disabled = true;
          input.removeAttribute('aria-invalid');
          /** @type {NodeListOf<HTMLLabelElement>} */ (input.labels)[0].textContent = `${p.emailChangeCode(address)} · ${t.emailCodeConfirmed}`;
        } else if (error === t.codeRejected) input.setAttribute('aria-invalid', 'true');
      });
      if (!error) return done(t.emailChanged);
      if (account.emailChangeUnfinished) return showFinishEmailChange({ open, setPending, done, error });
      return error;
    },
  });
}

/** @param {CredentialSetting & { error?: string }} options */
function showFinishEmailChange({ open, setPending, done, error = '' }) {
  const form = accountForm({ open, setPending, title: t.finishEmailChange, submit: t.finishEmailChange,
    body: `<p class="signin-hint">${t.finishEmailChangeDetail}</p>
      <input type="email" name="email" autocomplete="username" value="${e(account.email || '')}" hidden readonly>
      ${passwordField({ id: 'finish-email-password' })}`,
    async action(fields, isCurrent) {
      const failure = await account.finishEmailChange?.({ password: fields.password.value });
      if (failure) return failure;
      if (isCurrent()) done(t.emailChanged);
    },
  });
  part(form, '[role="alert"]').textContent = error;
}
