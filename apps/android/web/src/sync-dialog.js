import { newRecoveryKey, taskCount, serializeBackup } from './core.js';
import { copy as t, escapeHTML as e } from './text.js';
import { button, compactDialogHTML } from './view.js';

function count(workspace) {
  const categories = workspace.categories.length;
  const tasks = workspace.categories.reduce((total, category) => total + taskCount(category), 0);
  return `${categories} ${categories === 1 ? 'category' : 'categories'}, ${tasks} ${tasks === 1 ? 'task' : 'tasks'}`;
}

function confirmRecoveryRemoval({ sync, recovery, trigger, dialog, dismissOnBackdrop }) {
  const confirmation = document.createElement('dialog');
  const titleId = 'recovery-confirmation-title';
  const copy = recovery.side === 'cloud' ? 'Cloud copy' : 'Device copy';
  const savedAt = new Date(recovery.savedAt).toLocaleString();
  confirmation.id = 'recovery-confirmation';
  confirmation.setAttribute('aria-labelledby', titleId);
  confirmation.innerHTML = compactDialogHTML('Remove recovery copy?', `
    <p class="dialog-description">${e(copy)} · ${e(savedAt)}</p>
    <p class="dialog-description">This removes the recovery copy from this device.</p>
    <p class="danger-text" role="alert" hidden></p>`, `
    ${button('dialog.close', t.cancel, null, 'secondary-button')}
    <button type="button" class="danger-button" id="confirm-remove-recovery">Remove</button>`, { titleId });

  const cancel = confirmation.querySelector('[data-action="dialog.close"]');
  const dismiss = () => confirmation.close();
  cancel.onclick = event => { event.stopPropagation(); dismiss(); };
  dismissOnBackdrop(confirmation, dismiss);
  dialog.addEventListener('close', dismiss, { once: true });
  confirmation.addEventListener('close', () => {
    dialog.removeEventListener('close', dismiss);
    confirmation.remove();
    if (!dialog.open) return;
    const focus = trigger.isConnected ? trigger
      : dialog.querySelector('[data-remove-recovery]') || dialog.querySelector('#dialog-title');
    focus?.focus({ preventScroll: true });
  }, { once: true });

  confirmation.querySelector('#confirm-remove-recovery').onclick = () => {
    try {
      sync.removeRecovery(recovery.id);
    } catch {
      const error = confirmation.querySelector('[role="alert"]');
      error.hidden = false;
      error.textContent = 'Couldn’t remove the recovery copy. Try again.';
      return;
    }
    trigger.closest('.sync-copy').remove();
    dismiss();
  };
  document.body.append(confirmation);
  confirmation.showModal();
  cancel.focus();
}

export function showSyncDialog({ sync, workspace, dialog, open, close, download, returnTo, pair, dismissOnBackdrop }) {
  const { label, mode, detail } = sync.status;
  const conflict = sync.conflict;
  const recoveries = sync.recoveries();
  const recoveryKey = mode === 'setup' ? newRecoveryKey() : '';
  const usesRecoveryKey = Boolean(recoveryKey) || mode === 'unlock';
  let controls = '';
  let primary = '<button type="button" class="primary-button" id="sync-retry">Check sync</button>';

  if (recoveryKey) {
    controls = `<p class="dialog-description">Save this recovery key in your password manager. It lets you unlock your notes if you lose access to your devices.</p>
      <div><label class="field-label" for="sync-key">Recovery key</label>
        <div class="sync-key-row">
          <input id="sync-key" value="${recoveryKey}" readonly>
          <button type="button" class="text-button" id="sync-copy-key">Copy key</button>
        </div>
      </div>
      <label class="preference"><span>I saved my recovery key</span><input type="checkbox" required></label>`;
    primary = '<button type="submit" class="primary-button">Enable encrypted sync</button>';
  } else if (mode === 'unlock') {
    controls = `<p class="dialog-description">Use a phone that already has access to your notes, or enter your recovery key below.</p>
      <button type="button" class="secondary-button" id="sync-pair">Show pairing code</button>
      <div><label class="field-label" for="sync-key">Recovery key</label>
        <input id="sync-key" type="password" required spellcheck="false" autocapitalize="off" autocomplete="off"></div>`;
    primary = '<button type="submit" class="primary-button">Unlock workspace</button>';
  } else if (conflict) {
    controls = `<p class="dialog-description">${conflict.first
      ? 'This device and the cloud already have workspaces. Choose which version to sync.'
      : 'This device and another device both changed the workspace. Choose which version to sync.'}
      Noticas will keep the other version as a recovery copy on this device.</p>
      <div class="sync-copy"><div><strong>This device</strong><small>${count(workspace)}</small></div>
        <button type="button" id="sync-export-device" class="text-button">Export device copy</button></div>
      <div class="sync-copy"><div><strong>Cloud</strong><small>${count(conflict.workspace)}</small></div>
        <button type="button" id="sync-export-cloud" class="text-button">Export cloud copy</button></div>`;
    primary = `<button type="button" id="sync-use-device" class="secondary-button">Use this device</button>
      <button type="button" id="sync-use-cloud" class="secondary-button">Use cloud workspace</button>`;
  }

  const content = `
    ${detail ? `<p class="dialog-description">${e(detail)}</p>` : ''}
    ${controls}
    <p class="danger-text" id="sync-error" role="alert" hidden></p>
    ${recoveries.length ? `<section class="sync-recoveries" aria-label="Recovery copies">
      <h3>Recovery copies</h3>
      <p class="dialog-description">Download a JSON copy, then open Backup from the options menu to restore it. Backup files are plain text.</p>
      ${recoveries.map(({ side, savedAt }, i) => `<div class="sync-copy"><div>
        <strong>${side === 'cloud' ? 'Cloud copy' : 'Device copy'}</strong>
        <small>${e(new Date(savedAt).toLocaleString())}</small></div>
        <button type="button" class="text-button" data-recovery="${i}">Download</button>
        <button type="button" class="text-button" data-remove-recovery="${i}">Remove</button>
      </div>`).join('')}
    </section>` : ''}`;
  const actions = button('dialog.close', t.cancel, null, 'secondary-button') + primary;
  open(compactDialogHTML(conflict ? 'Choose a workspace' : label, content, actions, { wide: true, form: usesRecoveryKey }), returnTo);
  dialog.querySelector('#dialog-title').focus();

  function showError(message) {
    const alert = dialog.querySelector('#sync-error');
    alert.hidden = false;
    alert.textContent = message;
  }
  const form = dialog.querySelector('form');
  const pairButton = dialog.querySelector('#sync-pair');
  if (pairButton) pairButton.onclick = pair;
  if (form) dialog.addEventListener('close', () => form.remove(), { once: true });
  const copyKey = dialog.querySelector('#sync-copy-key');
  if (copyKey) copyKey.onclick = async () => {
    try { await navigator.clipboard.writeText(recoveryKey); copyKey.textContent = 'Key copied'; }
    catch { form.querySelector('#sync-key').select(); }
  };
  if (form) form.onsubmit = async event => {
    event.preventDefault();
    const submit = form.querySelector('button[type=submit]');
    if (submit.disabled) return;
    submit.disabled = true;
    try {
      await sync.unlock(form.querySelector('#sync-key').value, Boolean(recoveryKey));
      if (form.isConnected && dialog.open) close();
    } catch (error) {
      if (form.isConnected && dialog.open) showError(error.message);
    } finally {
      submit.disabled = false;
    }
  };
  const retry = dialog.querySelector('#sync-retry');
  if (retry) retry.onclick = () => { close(); sync.wake(); };

  if (conflict) {
    dialog.querySelector('#sync-export-device').onclick = () => download(serializeBackup(workspace), 'device');
    dialog.querySelector('#sync-export-cloud').onclick = () => download(serializeBackup(conflict.workspace), 'cloud');
    for (const choice of ['device', 'cloud']) {
      dialog.querySelector(`#sync-use-${choice}`).onclick = () => {
        try {
          if (sync.resolve(choice, conflict)) close();
          else showError(sync.error || 'The workspace changed. Close this dialog and review sync again.');
        } catch (error) { showError(error.message); }
      };
    }
  }
  for (const button of dialog.querySelectorAll('[data-recovery]')) {
    button.onclick = () => download(recoveries[button.dataset.recovery].backup, 'recovery');
  }
  for (const trigger of dialog.querySelectorAll('[data-remove-recovery]')) {
    const recovery = recoveries[trigger.dataset.removeRecovery];
    trigger.onclick = () => confirmRecoveryRemoval({ sync, recovery, trigger, dialog, dismissOnBackdrop });
  }
}
