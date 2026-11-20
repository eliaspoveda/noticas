import { newRecoveryCode } from './core.js';
import { prepareRecoveryCode, readRecoveryEnvelope, saveRecoveryEnvelope } from './account-keys.js';
import { copy as t } from './text.js';
import { compactDialogHTML } from './view.js';

export async function showRecoveryCodeSettings({ dialog, open, client, owner }) {
  const content = `
    <p class="dialog-description">A recovery code can unlock your notes if you forget your password and lose access to your devices.</p>
    <p id="recovery-code-status" class="dialog-description" role="status"></p>
    <p id="recovery-code-error" class="danger-text" role="alert" hidden></p>
    <button type="button" id="generate-recovery-code" class="secondary-button" disabled>Create recovery code</button>
    <div id="recovery-code-fields" hidden>
      <p class="dialog-description">Save this code in your password manager before continuing.</p>
      <label class="field-label" for="new-recovery-code">New recovery code</label>
      <div class="recovery-code-row">
        <input id="new-recovery-code" type="text" readonly autocomplete="off" spellcheck="false">
        <button type="button" id="copy-recovery-code" class="text-button">Copy code</button>
      </div>
      <label class="preference" id="saved-recovery-code"><span>I saved my recovery code</span><input name="savedCode" type="checkbox" required></label>
    </div>`;
  open(compactDialogHTML(t.recoveryCode, content,
    '<button type="submit" class="primary-button" hidden disabled>Save recovery code</button>',
    { form: true, wide: true, headerBack: true }));
  const form = dialog.querySelector('form');
  form.method = 'post';
  form.querySelector('#dialog-title').focus();
  const generate = form.querySelector('#generate-recovery-code');
  const fields = form.querySelector('#recovery-code-fields');
  const input = form.querySelector('#new-recovery-code');
  const copy = form.querySelector('#copy-recovery-code');
  const submit = form.querySelector('[type="submit"]');
  const status = form.querySelector('#recovery-code-status');
  const alert = form.querySelector('#recovery-code-error');
  const saved = form.elements.savedCode;
  const savedRow = form.querySelector('#saved-recovery-code');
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
  const showError = message => {
    alert.hidden = !message;
    alert.textContent = message;
  };
  let previous, envelope;

  try { previous = await readRecoveryEnvelope(client, owner); }
  catch {
    if (isOpen()) showError('Couldn’t check your recovery code settings. Check your connection and try again.');
    return;
  }
  if (!isOpen()) return;
  generate.disabled = false;
  if (previous) {
    status.textContent = 'You have a recovery code. Saving a new code replaces it.';
    generate.textContent = 'Replace recovery code';
  }

  generate.onclick = async () => {
    generate.disabled = true;
    showError('');
    const code = newRecoveryCode();
    try { envelope = await prepareRecoveryCode(owner, code); }
    catch {
      if (isOpen()) showError('Couldn’t create a recovery code. Sign in again on this device and try again.');
      generate.disabled = false;
      return;
    }
    if (!isOpen()) return;
    input.value = code;
    generate.hidden = true;
    fields.hidden = submit.hidden = submit.disabled = false;
    input.focus();
    input.select();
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
      if (!await saveRecoveryEnvelope(client, owner, envelope, previous)) {
        if (isOpen()) showError('Your recovery code changed on another device. Reopen Recovery code to try again.');
        return;
      }
      if (!isOpen()) return;
      previous = envelope;
      envelope = undefined;
      input.value = '';
      form.elements.savedCode.checked = false;
      copy.textContent = 'Copy code';
      fields.hidden = submit.hidden = true;
      generate.hidden = generate.disabled = false;
      generate.textContent = 'Replace recovery code';
      status.textContent = 'Recovery code saved.';
      generate.focus();
    } catch {
      if (isOpen()) showError('Couldn’t save your recovery code. Check your connection and try again.');
      submit.disabled = false;
    }
  };
}
