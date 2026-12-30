import { part } from './dom.js';
import { newRecoveryCode } from './core.js';
import { prepareRecoveryCode, readRecoveryEnvelope, saveRecoveryEnvelope } from './account-keys.js';
import { copy as t } from './text.js';
import { icon } from './icons.js';
import { compactDialogHTML } from './view.js';

/**
 * @param {{
 *   dialog: HTMLDialogElement, open: (content: string) => void, client: import('./supabase.js').SupabaseClient, owner: string | null, onSaved?: (hasCode: boolean) => void,
 *   setDirty?: (dirty: () => import('./settings-controller.js').DialogDirt) => void,
 * }} options
 */
export async function showRecoveryCodeSettings({ dialog, open, client, owner, onSaved, setDirty }) {
  const content = `
    <div role="status">
      <div id="recovery-code-saved" class="recovery-saved" hidden>
        <span class="recovery-saved-mark">${icon('check')}</span>
        <div class="recovery-saved-copy">
          <p id="recovery-saved-title" class="recovery-saved-title"></p>
          <p id="recovery-saved-text" class="recovery-saved-text"></p>
        </div>
      </div>
    </div>
    <p id="recovery-code-intro" class="dialog-description">A recovery code can unlock your tasks and notes if you forget your password and lose access to your devices.</p>
    <p id="recovery-code-error" class="danger-text" role="alert" hidden></p>
    <button type="button" id="generate-recovery-code" class="secondary-button" disabled>Create recovery code</button>
    <div id="recovery-code-fields" hidden>
      <p class="dialog-description">We generated this recovery code for you. Save it somewhere safe, like your password manager—you won’t be able to view it again after leaving.</p>
      <label class="field-label" for="new-recovery-code">Your generated recovery code</label>
      <div class="recovery-code-row">
        <input id="new-recovery-code" class="recovery-code-value" type="text" readonly autocomplete="off" spellcheck="false" aria-describedby="recovery-code-fields-hint">
        <button type="button" id="copy-recovery-code" class="secondary-button">Copy code</button>
      </div>
      <p id="recovery-code-fields-hint" class="sr-only">Read-only generated code. Copy and store it before activating.</p>
      <label class="preference" id="saved-recovery-code"><span>I’ve saved this recovery code</span><input name="savedCode" type="checkbox" required></label>
    </div>`;
  open(compactDialogHTML(t.recoveryCode, content,
    '<button type="submit" class="primary-button" hidden disabled>Activate recovery code</button>',
    { form: true, wide: true, headerBack: true }));
  /** @type {HTMLFormElement} */
  const form = part(dialog, 'form');
  form.method = 'post';
  part(form, '#dialog-title').focus();
  /** @type {HTMLButtonElement} */
  const generate = part(form, '#generate-recovery-code');
  const fields = part(form, '#recovery-code-fields');
  /** @type {HTMLInputElement} */
  const input = part(form, '#new-recovery-code');
  /** @type {HTMLButtonElement} */
  const copy = part(form, '#copy-recovery-code');
  /** @type {HTMLButtonElement} */
  const submit = part(form, '[type="submit"]');
  const intro = part(form, '#recovery-code-intro');
  const savedCard = part(form, '#recovery-code-saved');
  /** @param {string} title @param {string} text @param {boolean} [celebrate] */
  const showSaved = (title, text, celebrate = false) => {
    part(form, '#recovery-saved-title').textContent = title;
    part(form, '#recovery-saved-text').textContent = text;
    savedCard.classList.toggle('just-saved', celebrate);
    savedCard.hidden = false;
    intro.hidden = true;
  };
  const hideSaved = () => {
    savedCard.hidden = true;
    savedCard.classList.remove('just-saved');
    intro.hidden = false;
  };
  const alert = part(form, '#recovery-code-error');
  /** @type {HTMLInputElement} */
  const saved = part(form, '[name="savedCode"]');
  const savedRow = part(form, '#saved-recovery-code');
  const flagUnsaved = () => {
    savedRow.classList.remove('needs-attention');
    void savedRow.offsetWidth;
    savedRow.classList.add('needs-attention');
  };
  saved.addEventListener('invalid', event => {
    event.preventDefault();
    flagUnsaved();
  });
  saved.addEventListener('change', () => { if (saved.checked) savedRow.classList.remove('needs-attention'); });
  const isOpen = () => dialog.open && form.isConnected;
  /** @param {string} message */
  const showError = message => {
    alert.hidden = !message;
    alert.textContent = message;
  };
  /** @type {string | null} */
  let previous = null;
  /** @type {string | undefined} */
  let envelope;
  setDirty?.(() => (envelope ? {
    title: 'Recovery code isn’t active yet',
    body: 'This code won’t work until you choose Activate recovery code. Leave without activating it?',
    confirmLabel: 'Leave without activating',
    cancelLabel: 'Stay',
  } : false));

  if (!owner) {
    showError('Couldn’t check your recovery code settings. Check your connection and try again.');
    return;
  }
  const ownerId = owner;

  try { previous = await readRecoveryEnvelope(client, ownerId); }
  catch {
    if (isOpen()) showError('Couldn’t check your recovery code settings. Check your connection and try again.');
    return;
  }
  if (!isOpen()) return;
  generate.disabled = false;
  if (previous) {
    onSaved?.(true);
    showSaved('Recovery code is set up', 'You can use your saved code to unlock your tasks and notes. Creating a new code replaces it.');
    generate.textContent = 'Replace recovery code';
  } else {
    onSaved?.(false);
  }

  generate.onclick = async () => {
    generate.disabled = true;
    showError('');
    const code = newRecoveryCode();
    try { envelope = await prepareRecoveryCode(ownerId, code); }
    catch {
      if (isOpen()) showError('Couldn’t create a recovery code. Sign in again on this device and try again.');
      generate.disabled = false;
      return;
    }
    if (!isOpen()) return;
    input.value = code;
    hideSaved();
    generate.hidden = true;
    fields.hidden = submit.hidden = submit.disabled = false;
    copy.focus();
  };

  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(input.value);
      copy.textContent = 'Code copied';
    } catch {
      input.focus();
      input.select();
    }
  };

  form.onsubmit = async event => {
    event.preventDefault();
    if (!saved.checked) flagUnsaved();
    if (submit.disabled || !envelope || !saved.checked) return;
    submit.disabled = true;
    showError('');
    try {
      if (!await saveRecoveryEnvelope(client, ownerId, envelope, previous)) {
        if (isOpen()) showError('Your recovery code changed on another device. Reopen Recovery code to try again.');
        return;
      }
      if (!isOpen()) return;
      previous = envelope;
      envelope = undefined;
      input.value = '';
      saved.checked = false;
      copy.textContent = 'Copy code';
      fields.hidden = submit.hidden = true;
      generate.hidden = generate.disabled = false;
      generate.textContent = 'Replace recovery code';
      showSaved('Recovery code saved', 'Keep it in your password manager. You’ll need it to unlock your tasks and notes if you forget your password.', true);
      onSaved?.(true);
      generate.focus();
    } catch {
      if (isOpen()) showError('Couldn’t save your recovery code. Check your connection and try again.');
      submit.disabled = false;
    }
  };
}
