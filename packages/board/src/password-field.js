import { icon } from './icons.js';
import { copy as t } from './text.js';
import { minimumPasswordLength } from './account-keys.js';

export function passwordField({ id, label = t.password, isNew = false, name = 'password' }) {
  return `
    <label class="field-label" for="${id}">${label}</label>
    <div class="password-field">
      <input id="${id}" name="${name}" type="password" autocomplete="${isNew ? 'new-password' : 'current-password'}"
        spellcheck="false" autocapitalize="off" autocorrect="off"${isNew ? ` minlength="${minimumPasswordLength}" aria-describedby="${id}-hint"` : ''} required>
      <button type="button" class="icon-button password-toggle" aria-controls="${id}"
        aria-label="${t.showPassword}" title="${t.showPassword}">${icon('eye')}</button>
    </div>
    ${isNew ? `<p id="${id}-hint" class="signin-hint">Use at least ${minimumPasswordLength} characters.</p>` : ''}`;
}

export function bindPasswordVisibility(form) {
  for (const toggle of form.querySelectorAll('.password-toggle')) bindToggle(form, toggle);
}

function bindToggle(form, toggle) {
  const password = form.querySelector(`#${toggle.getAttribute('aria-controls')}`);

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
