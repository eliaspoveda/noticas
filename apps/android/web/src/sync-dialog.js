import { newRecoveryKey } from './workspace-crypto.js';
import { taskCount } from './model.js';
import { serializeBackup } from './storage.js';
import { escapeHTML as e } from './text.js';
import { dialogHeading } from './view.js';

function count(workspace) {
  const categories = workspace.categories.length;
  const tasks = workspace.categories.reduce((total, category) => total + taskCount(category), 0);
  return `${categories} ${categories === 1 ? 'category' : 'categories'}, ${tasks} ${tasks === 1 ? 'task' : 'tasks'}`;
}

export function showSyncDialog({ sync, workspace, dialog, open, close, download, returnTo, pair }) {
  const { label, mode, detail } = sync.status;
  const conflict = sync.conflict;
  const recoveries = sync.recoveries();
  const heading = title => `${dialogHeading('settings')}<h2 id="dialog-title">${e(title)}</h2>`;
  const recoveryKey = mode === 'setup' ? newRecoveryKey() : '';
  let controls = '<button type="button" class="secondary-button" id="sync-retry">Check sync</button>';

  if (recoveryKey) {
    controls = `<form id="sync-key-form">
      <p class="dialog-description">Save this recovery key in your password manager. It lets you unlock your notes if you lose access to your devices.</p>
      <label class="field-label" for="sync-key">Recovery key</label>
      <input id="sync-key" value="${recoveryKey}" readonly>
      <button type="button" class="text-button" id="sync-copy-key">Copy key</button>
      <label class="preference"><span>I saved my recovery key</span><input type="checkbox" required></label>
      <div class="dialog-actions"><button type="submit" class="primary-button">Enable encrypted sync</button></div>
    </form>`;
  } else if (mode === 'unlock') {
    controls = `<p class="dialog-description">Use a phone that already has access to your notes, or enter your recovery key below.</p>
    <button type="button" class="secondary-button" id="sync-pair">Show pairing code</button>
    <form id="sync-key-form">
      <label class="field-label" for="sync-key">Recovery key</label>
      <input id="sync-key" type="password" required spellcheck="false" autocapitalize="off" autocomplete="off">
      <div class="dialog-actions"><button type="submit" class="primary-button">Unlock workspace</button></div>
    </form>`;
  } else if (conflict) {
    controls = `<p class="dialog-description">${conflict.first
      ? 'This device and the cloud already have workspaces. Choose which version to sync.'
      : 'This device and another device both changed the workspace. Choose which version to sync.'}
      Noticas will keep the other version as a recovery copy on this device.</p>
      <div class="sync-copy"><div><strong>This device</strong><small>${count(workspace)}</small></div>
        <button type="button" id="sync-export-device" class="text-button">Export device copy</button></div>
      <div class="sync-copy"><div><strong>Cloud</strong><small>${count(conflict.workspace)}</small></div>
        <button type="button" id="sync-export-cloud" class="text-button">Export cloud copy</button></div>
      <div class="dialog-actions sync-choices">
        <button type="button" id="sync-use-device" class="secondary-button">Use this device</button>
        <button type="button" id="sync-use-cloud" class="secondary-button">Use cloud workspace</button>
      </div>`;
  }

  open(`${heading(conflict ? 'Choose a workspace' : label)}
    ${detail ? `<p class="dialog-description">${e(detail)}</p>` : ''}
    ${controls}
    <p class="danger-text" id="sync-error" role="alert" hidden></p>
    ${recoveries.length ? `<section class="sync-recoveries" aria-label="Recovery copies">
      <h3>Recovery copies</h3>
      <p class="dialog-description">Download a JSON copy, then use Restore backup to bring it back. Backup files are plain text.</p>
      ${recoveries.map(({ side, savedAt }, i) => `<div class="sync-copy"><div>
        <strong>${side === 'cloud' ? 'Cloud copy' : 'Device copy'}</strong>
        <small>${e(new Date(savedAt).toLocaleString())}</small></div>
        <button type="button" class="text-button" data-recovery="${i}">Download</button>
        <button type="button" class="text-button" data-remove-recovery="${i}">Remove</button>
      </div>`).join('')}
    </section>` : ''}`, returnTo);

  function showError(message) {
    const alert = dialog.querySelector('#sync-error');
    alert.hidden = false;
    alert.textContent = message;
  }
  const form = dialog.querySelector('#sync-key-form');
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
      if (form.isConnected) close();
    } catch (error) {
      if (form.isConnected) showError(error.message);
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
  for (const button of dialog.querySelectorAll('[data-remove-recovery]')) {
    button.onclick = () => {
      if (!window.confirm('Remove this recovery copy from this device?')) return;
      sync.removeRecovery(recoveries[button.dataset.removeRecovery].id);
      button.closest('.sync-copy').remove();
    };
  }
}
