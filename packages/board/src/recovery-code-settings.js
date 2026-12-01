import { newRecoveryCode } from './core.js';
import { prepareRecoveryCode, readRecoveryEnvelope, saveRecoveryEnvelope } from './account-keys.js';
import { copy as t } from './text.js';
import { icon } from './icons.js';
import { compactDialogHTML } from './view.js';

// `welcome` opens it right after a new account is verified, with a way to skip it for now.
export async function showRecoveryCodeSettings({ dialog, open, client, owner, welcome = false, close }) {
  const introText = welcome
    ? 'Your account is ready. Your password is the only key to your notes, so if you forget it, a recovery code is how you get back in. Create one now and keep it in your password manager.'
    : 'A recovery code can unlock your notes if you forget your password and lose access to your devices.';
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
    <p id="recovery-code-intro" class="dialog-description">${introText}</p>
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
  const skip = welcome ? '<button type="button" id="recovery-not-now" class="text-button">Not now</button>' : '';
  open(compactDialogHTML(welcome ? t.recoveryCodeWelcome : t.recoveryCode, content,
    `${skip}<button type="submit" class="primary-button" hidden disabled>Save recovery code</button>`,
    { form: true, wide: true, headerBack: true }));
  const form = dialog.querySelector('form');
  form.method = 'post';
  form.querySelector('#dialog-title').focus();
  const generate = form.querySelector('#generate-recovery-code');
  const notNow = form.querySelector('#recovery-not-now');
  if (notNow) notNow.onclick = () => close?.();
  const fields = form.querySelector('#recovery-code-fields');
  const input = form.querySelector('#new-recovery-code');
  const copy = form.querySelector('#copy-recovery-code');
  const submit = form.querySelector('[type="submit"]');
  const intro = form.querySelector('#recovery-code-intro');
  const savedCard = form.querySelector('#recovery-code-saved');
  const showSaved = (title, text, celebrate = false) => {
    form.querySelector('#recovery-saved-title').textContent = title;
    form.querySelector('#recovery-saved-text').textContent = text;
    savedCard.classList.toggle('just-saved', celebrate);
    savedCard.hidden = false;
    intro.hidden = true;
  };
  const hideSaved = () => {
    savedCard.hidden = true;
    savedCard.classList.remove('just-saved');
    intro.hidden = false;
  };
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
    showSaved('Recovery code is set up', 'You can use your saved code to unlock your notes. Creating a new code replaces it.');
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
    hideSaved();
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
      showSaved('Recovery code saved', 'Keep it in your password manager. You’ll need it to unlock your notes if you forget your password.', true);
      if (notNow) notNow.textContent = 'Done';
      generate.focus();
    } catch {
      if (isOpen()) showError('Couldn’t save your recovery code. Check your connection and try again.');
      submit.disabled = false;
    }
  };
}
