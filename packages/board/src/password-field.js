import { icon } from './icons.js';
import { copy as t, phrases as p } from './text.js';
import { minimumPasswordLength } from './account-keys.js';

// What a field for an emailed code accepts. The codes have 8 digits; 6 are accepted too, because the server that
// sends them may still be set to the shorter ones the app began with.
export const emailCodeAttributes = 'type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}([0-9]{2})?" maxlength="8" required';

// `action` is an optional control, such as a Forgot password link, shown on the label's row.
// A new password's field shows the length rule and counts toward it as the person types.
/** @param {{ id: string, label?: string, isNew?: boolean, name?: string, hint?: boolean, action?: string }} options */
export function passwordField({ id, label = t.password, isNew = false, name = 'password', hint = isNew, action = '' }) {
  const labelHTML = `<label class="field-label" for="${id}">${label}</label>`;
  return `
    ${action ? `<div class="field-label-row">${labelHTML}${action}</div>` : labelHTML}
    <div class="password-field">
      <input id="${id}" name="${name}" type="password" autocomplete="${isNew ? 'new-password' : 'current-password'}"
        spellcheck="false" autocapitalize="off" autocorrect="off"${hint ? ` minlength="${minimumPasswordLength}"` : ''}${hint ? ` aria-describedby="${id}-hint"` : ''} required>
      <button type="button" class="icon-button password-toggle" aria-controls="${id}"
        aria-label="${t.showPassword}" title="${t.showPassword}">${icon('eye')}</button>
    </div>
    ${hint ? `<p id="${id}-hint" class="signin-hint password-length">${p.passwordLength(0, minimumPasswordLength)}</p>` : ''}`;
}

// A new password is typed hidden and opens the account's notes, so it is entered twice to catch a typo.
// Under the second entry, a quiet line says once it matches, or that it doesn't once it is as long as the first.
/** @param {{ id: string, label?: string, name?: string }} options */
export function newPasswordFields({ id, label = t.password, name = 'password' }) {
  return passwordField({ id, label, name, isNew: true })
    + passwordField({ id: `${id}-confirm`, label: t.confirmPassword, name: `${name}Confirm`, isNew: true, hint: false })
      .replace(' required>', ` aria-describedby="${id}-confirm-hint" required>`)
    + `<p id="${id}-confirm-hint" class="signin-hint password-match" data-password="${id}" aria-live="polite"></p>`;
}

// Returns the error to show when the two entries differ, and marks the confirmation for the form to focus.
/** @param {Record<string, HTMLInputElement>} fields @param {string} [name] */
export function passwordMismatch(fields, name = 'password') {
  const confirmation = fields[`${name}Confirm`];
  const mismatch = fields[name].value !== confirmation.value;
  if (mismatch) {
    confirmation.setAttribute('aria-invalid', 'true');
    confirmation.focus();
  } else {
    confirmation.removeAttribute('aria-invalid');
  }
  return mismatch ? t.passwordMismatch : '';
}

/** @param {string} value */
const characters = value => [...value].length;

// Account forms check their own fields: a browser's built-in checks cancel the submit and explain it in
// a bubble that Android's WebView never shows, so the button would seem to do nothing.
/** @param {HTMLFormElement} form */
export function prepareAccountForm(form) {
  form.method = 'post';
  form.noValidate = true;
  for (const toggle of /** @type {NodeListOf<HTMLButtonElement>} */ (form.querySelectorAll('.password-toggle'))) bindToggle(form, toggle);
  for (const input of /** @type {NodeListOf<HTMLInputElement>} */ (form.querySelectorAll('.password-field>input[minlength]'))) bindLengthHint(form, input);
  for (const hint of /** @type {NodeListOf<HTMLElement>} */ (form.querySelectorAll('.password-match'))) bindMatchHint(form, hint);
  for (const input of /** @type {NodeListOf<HTMLInputElement>} */ (form.querySelectorAll('input[autocomplete="one-time-code"]'))) bindCodePaste(input);
  form.addEventListener('input', event => {
    if (event.target instanceof HTMLInputElement) event.target.removeAttribute('aria-invalid');
  });
}

// Ignore spaces while typing and strip whitespace when pasting an emailed code so spaces don't get truncated by maxlength.
/** @param {HTMLInputElement} input */
function bindCodePaste(input) {
  input.addEventListener('keydown', event => {
    if (event.key === ' ') event.preventDefault();
  });
  input.addEventListener('input', () => {
    if (!/\s/.test(input.value)) return;
    const pos = input.selectionStart ?? input.value.length;
    const before = input.value.slice(0, pos).replace(/\s+/g, '');
    const cleaned = input.value.replace(/\s+/g, '');
    input.value = cleaned;
    input.setSelectionRange(before.length, before.length);
  });
  input.addEventListener('paste', event => {
    const pasted = event.clipboardData?.getData('text');
    if (!pasted || !/\s/.test(pasted)) return;
    event.preventDefault();
    const cleaned = pasted.replace(/\s+/g, '');
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? input.value.length;
    const limit = input.maxLength > 0 ? input.maxLength : Infinity;
    const next = (input.value.slice(0, start) + cleaned + input.value.slice(end)).slice(0, limit);
    input.value = next;
    const cursor = Math.min(start + cleaned.length, next.length);
    input.setSelectionRange(cursor, cursor);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

/** @param {HTMLFormElement} form @param {HTMLInputElement} input */
function bindLengthHint(form, input) {
  const hint = form.querySelector(`#${input.id}-hint`);
  if (!hint) return;
  const update = () => {
    const count = characters(input.value);
    hint.textContent = p.passwordLength(count, input.minLength);
    hint.classList.toggle('is-met', count >= input.minLength);
  };
  input.addEventListener('input', update);
  update();
}

/** @param {HTMLFormElement} form @param {HTMLElement} hint */
function bindMatchHint(form, hint) {
  const password = form.querySelector(`#${hint.dataset.password}`);
  const confirmation = form.querySelector(`#${hint.dataset.password}-confirm`);
  if (!(password instanceof HTMLInputElement) || !(confirmation instanceof HTMLInputElement)) return;
  const update = () => {
    const typed = confirmation.value;
    const matches = typed !== '' && typed === password.value;
    const wrong = !matches && typed !== '' && characters(typed) >= characters(password.value);
    hint.textContent = matches ? t.passwordsMatch : wrong ? t.passwordMismatch : '';
    hint.classList.toggle('is-met', matches);
    hint.classList.toggle('is-wrong', wrong);
  };
  password.addEventListener('input', update);
  confirmation.addEventListener('input', update);
  update();
}

const checkedFields = 'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([hidden]):not([disabled]):not([readonly])';

// Returns the message for the first field that can't be submitted, after marking and focusing it.
/** @param {HTMLFormElement} form */
export function fieldProblem(form) {
  const fields = /** @type {NodeListOf<HTMLInputElement>} */ (form.querySelectorAll(checkedFields));
  for (const field of fields) {
    const message = problemWith(field);
    if (!message) continue;
    field.setAttribute('aria-invalid', 'true');
    field.focus();
    return message;
  }
  for (const field of fields) {
    if (!field.name.endsWith('Confirm')) continue;
    const primary = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (form.elements))[field.name.slice(0, -'Confirm'.length)];
    if (primary instanceof HTMLInputElement && primary.value !== field.value) {
      field.setAttribute('aria-invalid', 'true');
      field.focus();
      return t.passwordMismatch;
    }
  }
  return '';
}

/** @param {HTMLInputElement} field */
function problemWith(field) {
  const isPassword = Boolean(field.closest('.password-field'));
  const isCode = field.autocomplete === 'one-time-code';
  const value = isPassword ? field.value : isCode ? field.value.replace(/\s+/g, '') : field.value.trim();
  if (!value) {
    if (!field.required) return '';
    if (field.type === 'email') return t.emailRequired;
    if (field.pattern) return t.codeRequired;
    if (field.name === 'recoveryCode') return t.recoveryRequired;
    return field.name.endsWith('Confirm') ? t.confirmPasswordRequired : t.passwordRequired;
  }
  if (field.type === 'email' && field.validity.typeMismatch) return t.emailInvalid;
  if (field.pattern && !new RegExp(`^(?:${field.pattern})$`).test(value)) return t.codeInvalid;
  if (field.minLength > 0 && characters(value) < field.minLength) return p.passwordTooShort(characters(value), field.minLength);
  return '';
}

/** @param {HTMLFormElement} form @param {HTMLButtonElement} toggle */
function bindToggle(form, toggle) {
  const password = /** @type {HTMLInputElement} */ (form.querySelector(`#${toggle.getAttribute('aria-controls')}`));

  /** @param {boolean} visible */
  function setVisible(visible) {
    password.type = visible ? 'text' : 'password';
    const label = visible ? t.hidePassword : t.showPassword;
    toggle.setAttribute('aria-label', label);
    toggle.title = label;
    toggle.innerHTML = icon(visible ? 'eye-off' : 'eye');
  }

  toggle.onpointerdown = event => {
    if (document.activeElement === password) event.preventDefault();
  };
  toggle.onclick = () => setVisible(password.type === 'password');
  form.addEventListener('submit', () => {
    if (password.type === 'text') setVisible(false);
  });
}
