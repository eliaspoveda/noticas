import { MAX_WORKSPACE_BYTES, parseBackup, serializeBackup } from './core.js';
import { copy as t, escapeHTML as e } from './text.js';
import { icon } from './icons.js';
import { compactDialogHTML } from './view.js';

// How long ago a backup was exported, in days, as people say it.
export function exportedWhen(at, now = Date.now()) {
  const day = time => new Date(time).setHours(0, 0, 0, 0);
  const days = Math.round((day(now) - day(at)) / 86400000);
  if (days === 0) return 'today';
  if (days === 1) return 'yesterday';
  return new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export function createBackups({ dialog, openPanel, restore, exportToFiles, announce, canExport, exportedKey, storage = globalThis.localStorage }) {
  // Kept per device: the export happens here, and a synced workspace is shared with devices that made none.
  function lastExport() {
    let at = NaN;
    try { at = Date.parse(storage?.getItem(exportedKey) ?? ''); }
    catch { /* Unknown, as if never exported. */ }
    return t.lastExport(Number.isFinite(at) ? exportedWhen(at) : '');
  }

  function recordExport() {
    try { storage?.setItem(exportedKey, new Date().toISOString()); }
    catch { /* The date shows again after the next export. */ }
    const status = dialog.querySelector('#backup-last-export');
    if (status) status.textContent = lastExport();
  }

  // onSaved runs once the file is saved, or, in a browser, once its download starts.
  function download(backup, suffix = '', onSaved) {
    const date = new Date().toISOString().slice(0, 10);
    const filename = `noticas-backup-${date}${suffix ? '-' + suffix : ''}.json`;
    if (exportToFiles?.(backup, filename, onSaved)) return;
    const url = URL.createObjectURL(new Blob([backup], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    announce(t.backupDownloaded);
    onSaved?.();
  }

  function exportWorkspace(workspace) {
    const error = dialog.querySelector('#backup-export-error');
    const available = canExport();
    error.hidden = available;
    error.textContent = available ? '' : t.backupExportUnavailable;
    if (available) download(serializeBackup(workspace), '', recordExport);
  }

  function showRestore(email) {
    const content = `
      <div class="restore-warning" id="restore-detail">
        <strong>${t.restoreWarning}</strong>
        <p>${e(t.restoreDetail(t.restoreTarget(email)))}</p>
      </div>
      <label class="backup-picker">
        <input type="file" id="backup-file" class="sr-only" accept=".json,application/json" aria-describedby="restore-detail backup-file-hint">
        ${icon('file')}
        <span class="backup-picker-text">
          <span class="backup-picker-name">${t.chooseBackupFile}</span>
          <span class="backup-picker-hint" id="backup-file-hint">${t.backupFileHint}</span>
        </span>
      </label>
      <div class="danger-text backup-restore-error" role="alert"></div>`;
    const actions = `<button type="button" id="confirm-restore" class="danger-button" disabled>${t.restoreBackup}</button>`;
    openPanel('backup.restore', compactDialogHTML(t.restoreFromBackup, content, actions, { wide: true, headerBack: true }));
    const input = dialog.querySelector('#backup-file');
    const confirm = dialog.querySelector('#confirm-restore');
    const error = dialog.querySelector('[role="alert"]');
    const picker = dialog.querySelector('.backup-picker');
    const name = picker.querySelector('.backup-picker-name');
    const hint = picker.querySelector('.backup-picker-hint');
    const show = (file, summary = t.backupFileHint, state = '') => {
      name.textContent = file?.name || t.chooseBackupFile;
      hint.textContent = summary;
      picker.dataset.state = state;
    };
    let workspace = null;
    input.focus();
    input.onchange = async () => {
      workspace = null;
      confirm.disabled = true;
      error.textContent = '';
      const file = input.files[0];
      show(file, file ? t.chooseAnotherFile : t.backupFileHint, file ? 'invalid' : '');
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
      show(file, summarize(workspace), 'ready');
      confirm.disabled = false;
    };
    confirm.onclick = () => {
      if (!workspace) return;
      const message = restore(workspace);
      if (message) error.textContent = message;
    };
  }

  return { download, exportWorkspace, showRestore, lastExport };
}

const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function summarize({ categories }) {
  const lists = categories.flatMap(category => category.lists);
  const tasks = lists.reduce((total, list) => total + list.tasks.length, 0);
  return [count(categories.length, 'category', 'categories'), count(lists.length, 'list'), count(tasks, 'task')].join(' · ');
}
