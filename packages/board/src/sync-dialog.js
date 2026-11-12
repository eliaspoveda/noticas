import { newRecoveryKey, taskCount, serializeBackup } from './core.js';
import { copy as t, escapeHTML as e } from './text.js';
import { button, compactDialogHTML } from './view.js';

function count(workspace) {
  const categories = workspace.categories.length;
  const tasks = workspace.categories.reduce((total, category) => total + taskCount(category), 0);
  return `${categories} ${categories === 1 ? 'category' : 'categories'}, ${tasks} ${tasks === 1 ? 'task' : 'tasks'}`;
}

function reviewChanges(issues) {
  return issues.map(({ title, field, device, cloud }, i) => {
    const group = `sync-change-${i}`;
    const combine = field === 'Details';
    return `<fieldset class="sync-change">
      <legend>${e(title)} · ${e(field)}</legend>
      <div class="sync-change-options">${[['device', 'This device', device], ['cloud', 'Cloud', cloud]].map(([side, label, value]) => `
        <label><span><input type="radio" name="${group}" value="${side}" required> ${label}</span>
          <span class="sync-change-value">${e(value || 'Empty')}</span>
        </label>`).join('')}</div>
      ${combine ? `<label class="sync-combine"><input type="radio" name="${group}" value="combine"> Write a combined version</label>
        <textarea name="${group}-text" aria-label="Combined details for ${e(title)}" maxlength="10000" disabled hidden></textarea>` : ''}
    </fieldset>`;
  }).join('');
}

function confirmRecoveryRemoval({ sync, recovery, trigger, dialog, dismissOnBackdrop }) {
  const panel = dialog.firstElementChild;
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
    if (!dialog.open || !panel.isConnected) return;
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

export function showSyncDialog(options) {
  const { sync, workspace, dialog, open, close, download, back, restore, pair, scan, dismissOnBackdrop } = options;
  const { label, mode, detail } = sync.status;
  const conflict = sync.conflict;
  const recoveryKey = mode === 'setup' ? newRecoveryKey() : '';
  const usesRecoveryKey = Boolean(recoveryKey) || mode === 'unlock';
  const review = conflict?.issues;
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
    const description = review
      ? 'Noticas can combine the other edits. Review these changes before syncing. Both original versions will be saved as recovery copies on this device.'
      : `${conflict.limit ? '' : conflict.first
        ? 'This device and the cloud already have workspaces.'
        : conflict.complex ? 'Some changes depend on each other and need to be kept together.'
          : 'This device and the cloud changed before Noticas could establish a shared version.'}
        Choose which workspace to sync. Noticas will keep the other version as a recovery copy on this device.`;
    controls = `<p class="dialog-description">${description}</p>
      ${review ? reviewChanges(review) : ''}
      <div class="sync-copy"><div><strong>This device</strong><small>${count(workspace)}</small></div>
        <button type="button" id="sync-export-device" class="text-button">Export device copy</button></div>
      <div class="sync-copy"><div><strong>Cloud</strong><small>${count(conflict.workspace)}</small></div>
        <button type="button" id="sync-export-cloud" class="text-button">Export cloud copy</button></div>`;
    primary = review ? '<button type="submit" class="primary-button">Apply changes</button>'
      : `<button type="button" id="sync-use-device" class="secondary-button">Use this device</button>
      <button type="button" id="sync-use-cloud" class="secondary-button">Use cloud workspace</button>`;
  }

  const content = `
    ${detail ? `<p class="dialog-description">${e(detail)}</p>` : ''}
    ${controls}
    <p class="danger-text" id="sync-error" role="alert" hidden></p>
    ${scan ? `<button type="button" class="secondary-button" id="sync-scan" aria-haspopup="dialog">${t.scanPairingCode}</button>` : ''}`;
  const dismiss = back ? '' : button('dialog.close', t.cancel, null, 'secondary-button');
  const actions = dismiss + primary;
  const title = review ? t.reviewChanges : conflict ? 'Choose a workspace' : label;
  open(compactDialogHTML(title, content, actions, {
    wide: true, form: usesRecoveryKey || Boolean(review), headerBack: Boolean(back),
  }));
  dialog.querySelector('#dialog-title').focus();

  function showError(message) {
    const alert = dialog.querySelector('#sync-error');
    alert.hidden = false;
    alert.textContent = message;
  }
  const form = dialog.querySelector('form');
  if (back) dialog.querySelector('[data-action="dialog.back"]').onclick = back;
  for (const [id, show] of [['sync-pair', pair], ['sync-scan', scan]]) {
    const control = dialog.querySelector(`#${id}`);
    if (!control) continue;
    control.onclick = () => {
      const panel = dialog.firstElementChild;
      show(() => {
        restore(panel);
        control.focus({ preventScroll: true });
      });
    };
  }
  if (form) dialog.addEventListener('close', () => form.remove(), { once: true });
  const copyKey = dialog.querySelector('#sync-copy-key');
  if (copyKey) copyKey.onclick = async () => {
    try { await navigator.clipboard.writeText(recoveryKey); copyKey.textContent = 'Key copied'; }
    catch { form.querySelector('#sync-key').select(); }
  };
  if (usesRecoveryKey) form.onsubmit = async event => {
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
    if (review) {
      form.onchange = ({ target }) => {
        if (target.type !== 'radio') return;
        const textarea = form.elements.namedItem(`${target.name}-text`);
        if (!textarea) return;
        textarea.hidden = textarea.disabled = target.value !== 'combine';
        if (!textarea.disabled) textarea.focus();
      };
      form.onsubmit = event => {
        event.preventDefault();
        const fields = new FormData(form);
        const choices = new Map(review.map(({ id }, i) => {
          const group = `sync-change-${i}`;
          const choice = fields.get(group);
          return [id, choice === 'combine' ? { text: fields.get(`${group}-text`).trim() } : choice];
        }));
        try {
          const result = sync.resolveMerge(choices, conflict);
          if (result === 'review') showSyncDialog(options);
          else if (result) close();
          else showError(sync.error || 'The workspace changed. Close this dialog and review the changes again.');
        } catch (error) { showError(error.message); }
      };
    } else for (const choice of ['device', 'cloud']) {
      dialog.querySelector(`#sync-use-${choice}`).onclick = () => {
        try {
          if (sync.resolve(choice, conflict)) close();
          else showError(sync.error || 'The workspace changed. Close this dialog and review the changes again.');
        } catch (error) { showError(error.message); }
      };
    }
  }
}

export function showRecoveryCopies({ sync, dialog, open, download, dismissOnBackdrop }) {
  const recoveries = sync.recoveries();
  const content = recoveries.length ? `<section class="sync-recoveries" aria-label="${t.recoveryCopies}">
      <p class="dialog-description">Download a JSON copy, then choose ${t.restoreFromBackup} in Settings. Backup files are plain text.</p>
      ${recoveries.map(({ side, savedAt }, i) => `<div class="sync-copy"><div>
        <strong>${side === 'cloud' ? 'Cloud copy' : 'Device copy'}</strong>
        <small>${e(new Date(savedAt).toLocaleString())}</small></div>
        <button type="button" class="text-button" data-recovery="${i}">Download</button>
        <button type="button" class="text-button" data-remove-recovery="${i}">Remove</button>
      </div>`).join('')}
    </section>`
    : '<p class="dialog-description">There are no recovery copies on this device.</p>';
  open(compactDialogHTML(t.recoveryCopies, content, null, { wide: true, headerBack: true }));
  dialog.querySelector('#dialog-title').focus();
  for (const button of dialog.querySelectorAll('[data-recovery]')) {
    button.onclick = () => download(recoveries[button.dataset.recovery].backup, 'recovery');
  }
  for (const trigger of dialog.querySelectorAll('[data-remove-recovery]')) {
    const recovery = recoveries[trigger.dataset.removeRecovery];
    trigger.onclick = () => confirmRecoveryRemoval({ sync, recovery, trigger, dialog, dismissOnBackdrop });
  }
}
