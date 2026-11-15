import { MAX_WORKSPACE_BYTES, parseBackup, serializeBackup } from './core.js';
import { copy as t, escapeHTML as e } from './text.js';
import { compactDialogHTML } from './view.js';

export function createBackups({ dialog, openPanel, restore, exportToFiles, announce, canExport }) {
  function download(backup, suffix = '') {
    const date = new Date().toISOString().slice(0, 10);
    const filename = `noticas-backup-${date}${suffix ? '-' + suffix : ''}.json`;
    if (exportToFiles?.(backup, filename)) return;
    const url = URL.createObjectURL(new Blob([backup], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    announce(t.backupDownloaded);
  }

  function exportWorkspace(workspace) {
    const error = dialog.querySelector('#backup-export-error');
    const available = canExport();
    error.hidden = available;
    error.textContent = available ? '' : t.backupExportUnavailable;
    if (available) download(serializeBackup(workspace));
  }

  function showRestore(email) {
    const content = `
      <p id="restore-detail" class="dialog-description"><strong>${e(email || t.saved)}</strong><br>${t.restoreDetail}</p>
      <div><label class="field-label" for="backup-file">${t.backupFile}</label>
        <input type="file" id="backup-file" class="dialog-field" accept=".json,application/json" aria-describedby="restore-detail"></div>
      <div class="danger-text backup-restore-error" role="alert"></div>`;
    const actions = `<button type="button" id="confirm-restore" class="danger-button" disabled>${t.restoreBackup}</button>`;
    openPanel('backup.restore', compactDialogHTML(t.restoreFromBackup, content, actions, { wide: true, headerBack: true }));
    const input = dialog.querySelector('#backup-file');
    const confirm = dialog.querySelector('#confirm-restore');
    const error = dialog.querySelector('[role="alert"]');
    let workspace = null;
    input.focus();
    input.onchange = async () => {
      workspace = null;
      confirm.disabled = true;
      error.textContent = '';
      const file = input.files[0];
      if (!file) return;
      if (file.size > MAX_WORKSPACE_BYTES) {
        error.textContent = 'Choose a backup file of 1 MiB or smaller.';
        return;
      }
      const text = await file.text().catch(() => null);
      if (!dialog.open || !input.isConnected || input.files[0] !== file) return;
      if (text === null) {
        error.textContent = t.backupUnreadable;
        return;
      }
      try { workspace = parseBackup(text); }
      catch (err) { error.textContent = err.message; return; }
      confirm.disabled = false;
    };
    confirm.onclick = () => {
      if (!workspace) return;
      const message = restore(workspace);
      if (message) error.textContent = message;
    };
  }

  return { download, exportWorkspace, showRestore };
}
