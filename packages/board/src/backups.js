import {
  GoogleKeepFileError, GoogleTasksFileError, MAX_BACKUP_FILE_BYTES, MAX_BACKUP_JSON_BYTES, backupImages, createBackupFile, createMarkdownExport, isZip,
  parseGoogleKeep, parseGoogleTasks, parseBackup, readBackupFile, readGoogleKeepFile, readGoogleTasksFile, serializeBackup, workspaceImages,
} from './core.js';
import { describeRepeat } from './reminder-format.js';
import { copy as t, phrases as p, escapeHTML as e } from './text.js';
import { icon } from './icons.js';
import { compactDialogHTML } from './view.js';
import { isAndroid } from './platform.js';
import { confirmOver } from './dialogs.js';

// How long ago a backup was exported, in days, as people say it.
export function exportedWhen(at, now = Date.now()) {
  const day = time => new Date(time).setHours(0, 0, 0, 0);
  const days = Math.round((day(now) - day(at)) / 86400000);
  if (days === 0) return 'today';
  if (days === 1) return 'yesterday';
  return new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

/**
 * `picture` gives an image's bytes for an export, or null when they can't be had now. `restore` takes the workspace
 * of a backup and readers for the pictures that came with it. `exportToFiles` saves a file through the system's
 * own dialog where there is one, and says whether it took the file.
 */
export function createBackups({
  dialog, openPanel, restore, exportToFiles, announce, canExport, exportedKey,
  planGoogleTasks, importGoogleTasks, planGoogleKeep, importGoogleKeep,
  picture = async () => null, storage = globalThis.localStorage, online = () => globalThis.navigator?.onLine !== false,
}) {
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
  // `backup` is the backup's text, or the bytes of a .zip that holds it with its pictures.
  // `name` is what the file is called before its date; a backup by default.
  function download(backup, suffix = '', onSaved, saved = t.backupDownloaded, name = 'noticas-backup') {
    const zip = typeof backup !== 'string';
    const date = new Date().toISOString().slice(0, 10);
    const filename = `${name}-${date}${suffix ? '-' + suffix : ''}.${zip ? 'zip' : 'json'}`;
    if (exportToFiles?.(backup, filename, onSaved)) return;
    const url = URL.createObjectURL(new Blob([backup], { type: zip ? 'application/zip' : 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    announce(saved);
    onSaved?.();
  }

  // A copy of a workspace kept as a backup's text, as a recovery copy is, downloaded with the pictures it refers
  // to: without them it would restore notes that lost theirs. Resolves to how many pictures couldn't be had.
  async function downloadCopy(backup, suffix = '') {
    let workspace = null;
    try { workspace = parseBackup(backup); } catch { /* Downloaded as it is. */ }
    if (!workspace || !workspaceImages(workspace).size) {
      download(backup, suffix);
      return 0;
    }
    const file = await createBackupFile(workspace, picture);
    download(file.bytes, suffix);
    return file.missing;
  }

  // A workspace with images is exported with its pictures, which may first have to be downloaded.
  let exporting = false;
  // `shared` is the board's shared lists, kept beside the person's own (backup-shared.js).
  function exportWorkspace(workspace, shared = []) {
    const error = dialog.querySelector('#backup-export-error');
    const available = canExport();
    error.hidden = available;
    error.textContent = available ? '' : t.backupExportUnavailable;
    if (!available || exporting) return;
    if (backupImages(workspace, shared).size) void exportWithPictures(workspace, error, shared);
    else {
      try { download(serializeBackup(workspace, shared), '', recordExport); }
      catch {
        error.textContent = t.backupExportFailed;
        error.hidden = false;
      }
    }
  }

  async function exportWithPictures(workspace, error, shared) {
    const button = dialog.querySelector('[data-action="backup.export"]');
    const status = dialog.querySelector('#backup-last-export');
    exporting = true;
    try {
      const file = await createBackupFile(workspace, picture, (done, total) => {
        if (button?.isConnected) button.disabled = true;
        if (status?.isConnected) status.textContent = p.backupGathering(done, total);
      }, shared);
      if (status?.isConnected) status.textContent = lastExport();
      // Pictures that couldn't be had are named, so a backup is never taken for more than it holds.
      if (file.missing && error.isConnected) {
        error.textContent = p.backupImagesMissing(file.missing, { offline: !online() });
        error.hidden = false;
      }
      download(file.bytes, '', recordExport);
    } catch {
      if (status?.isConnected) status.textContent = lastExport();
      if (error.isConnected) {
        error.textContent = t.backupExportFailed;
        error.hidden = false;
      }
    } finally {
      exporting = false;
      if (button?.isConnected) button.disabled = false;
    }
  }

  // Tasks and notes as Markdown files, for other apps. Pictures come along, downloaded first where needed.
  async function exportMarkdown(workspace, button = dialog.querySelector('[data-action="backup.markdown"]')) {
    const status = dialog.querySelector('#markdown-status');
    const error = dialog.querySelector('#markdown-error');
    if (error) error.hidden = true;
    if (!canExport()) {
      if (error) {
        error.textContent = t.markdownUnavailable;
        error.hidden = false;
      }
      return;
    }
    if (exporting) return;
    exporting = true;
    if (button) button.disabled = true;
    try {
      const file = await createMarkdownExport(workspace, picture, {
        describeReminder: reminderText,
        progress: (done, total) => { if (status?.isConnected) status.textContent = p.backupGathering(done, total); },
      });
      if (status?.isConnected) status.textContent = '';
      const gaps = [
        ...(file.unavailable ? [p.markdownSharedMissing(file.unavailable)] : []),
        ...(file.missing ? [p.markdownImagesMissing(file.missing, { offline: !online() })] : []),
      ];
      if (gaps.length && error?.isConnected) {
        error.textContent = gaps.join(' ');
        error.hidden = false;
      }
      download(file.bytes, '', undefined, t.markdownDownloaded, 'noticas-markdown');
    } catch {
      if (status?.isConnected) status.textContent = '';
      if (error?.isConnected) {
        error.textContent = t.markdownFailed;
        error.hidden = false;
      }
    } finally {
      exporting = false;
      if (button?.isConnected) button.disabled = false;
    }
  }

  function showRestore(email) {
    const content = `
      <div class="restore-warning" id="restore-detail">
        <strong>${t.restoreWarning}</strong>
        <p>${e(t.restoreDetail(t.restoreTarget(email)))}</p>
      </div>
      <label class="backup-picker">
        <input type="file" id="backup-file" class="sr-only" accept=".json,.zip,application/json,application/zip" aria-describedby="restore-detail backup-file-hint">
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
    /** @type {any} */
    let backup = null;
    input.focus();
    input.onchange = async () => {
      backup = null;
      confirm.disabled = true;
      error.textContent = '';
      const file = input.files[0];
      show(file, file ? t.chooseAnotherFile : t.backupFileHint, file ? 'invalid' : '');
      if (!file) return;
      if (file.size > MAX_BACKUP_FILE_BYTES) {
        error.textContent = t.backupTooLarge;
        return;
      }
      const bytes = await file.arrayBuffer().then(buffer => new Uint8Array(buffer), () => null);
      if (!dialog.open || !input.isConnected || input.files[0] !== file) return;
      if (bytes === null) {
        error.textContent = t.backupUnreadable;
        return;
      }
      // A backup without pictures is bounded by MAX_BACKUP_JSON_BYTES; readBackupFile enforces the scaled shared-list cap.
      if (!isZip(bytes) && bytes.length > MAX_BACKUP_JSON_BYTES) {
        error.textContent = t.backupTooLarge;
        return;
      }
      let read;
      try { read = await readBackupFile(bytes); }
      catch (err) { read = err; }
      if (!dialog.open || !input.isConnected || input.files[0] !== file) return;
      if (read instanceof Error) {
        error.textContent = read.message;
        return;
      }
      backup = read;
      const images = backupImages(backup.workspace, backup.shared).size;
      show(file, summarize(backup.workspace, images, backup.pictures.size, backup.shared.length), 'ready');
      // Pictures the file doesn't hold come back only if Noticas still keeps them.
      if (images > backup.pictures.size) error.textContent = p.backupLacksImages(images - backup.pictures.size);
      confirm.disabled = false;
    };
    // Restoring replaces everything with no Undo, so it is asked once more, with what the backup holds.
    confirm.onclick = () => {
      if (!backup) return;
      const chosen = backup;
      confirmOver(dialog, {
        id: 'restore', title: t.restoreConfirmTitle, confirmLabel: t.restoreBackup, opener: confirm,
        body: t.restoreConfirmBody(picker.querySelector('.backup-picker-hint').textContent, t.restoreTarget(email)),
        onConfirm() {
          if (!dialog.open || backup !== chosen) return;
          const message = restore(chosen.workspace, chosen.pictures, chosen.shared);
          if (message) error.textContent = message;
        },
      });
    };
  }

  // Takes the Takeout download as it comes, so phones don't need a way to unzip it.
  function showGoogleTasks() {
    const link = `<a href="${TAKEOUT_URL}"${isAndroid ? '' : ' target="_blank" rel="noopener noreferrer"'}>${t.googleTasksTakeout}</a>`;
    const content = `
      <p class="dialog-description" id="google-tasks-detail">${t.googleTasksDetail}</p>
      <ol class="google-tasks-steps">
        <li>${t.googleTasksStep1} ${link}${t.googleTasksStep1End}</li>
        <li>${t.googleTasksStep2}</li>
      </ol>
      <label class="backup-picker">
        <input type="file" id="google-tasks-file" class="sr-only" accept=".zip,.json,application/zip,application/json" aria-describedby="google-tasks-detail google-tasks-file-hint">
        ${icon('file')}
        <span class="backup-picker-text">
          <span class="backup-picker-name">${t.chooseGoogleTasksFile}</span>
          <span class="backup-picker-hint" id="google-tasks-file-hint">${t.googleTasksFileHint}</span>
        </span>
      </label>
      <p class="google-tasks-note" id="google-tasks-note" hidden></p>
      <div class="danger-text backup-restore-error" role="alert"></div>`;
    const actions = `<button type="button" id="confirm-google-tasks" class="primary-button" disabled>${t.importGoogleTasks}</button>`;
    openPanel('backup.googleTasks', compactDialogHTML(t.googleTasks, content, actions, { wide: true, headerBack: true }));
    const input = dialog.querySelector('#google-tasks-file');
    const confirm = dialog.querySelector('#confirm-google-tasks');
    const error = dialog.querySelector('[role="alert"]');
    const note = dialog.querySelector('#google-tasks-note');
    const picker = dialog.querySelector('.backup-picker');
    const name = picker.querySelector('.backup-picker-name');
    const hint = picker.querySelector('.backup-picker-hint');
    let lists = null;
    input.focus();
    input.onchange = async () => {
      lists = null;
      confirm.disabled = true;
      error.textContent = '';
      note.hidden = true;
      const file = input.files[0];
      name.textContent = file?.name || t.chooseGoogleTasksFile;
      hint.textContent = file ? t.chooseAnotherFile : t.googleTasksFileHint;
      picker.dataset.state = file ? 'invalid' : '';
      if (!file) return;
      let parsed;
      try { parsed = parseGoogleTasks(await readGoogleTasksFile(file)); }
      catch (err) { parsed = err; }
      if (!dialog.open || !input.isConnected || input.files[0] !== file) return;
      if (parsed instanceof Error) {
        error.textContent = parsed instanceof GoogleTasksFileError ? parsed.message : t.googleTasksUnreadable;
        return;
      }
      let plan;
      try { plan = planGoogleTasks(parsed); }
      catch (err) { error.textContent = err instanceof Error ? err.message : String(err); return; }
      lists = parsed;
      hint.textContent = [count(plan.lists, 'list'), count(plan.tasks, 'task'), `${plan.completed.toLocaleString('en')} completed`].join(' · ');
      note.textContent = plan.leftOut ? t.googleTasksLeftOut(plan.leftOut) : '';
      note.hidden = !plan.leftOut;
      picker.dataset.state = 'ready';
      confirm.disabled = false;
    };
    confirm.onclick = () => {
      if (!lists) return;
      const message = importGoogleTasks(lists);
      if (message) error.textContent = message;
    };
  }

  function showGoogleKeep() {
    const link = `<a href="${KEEP_TAKEOUT_URL}"${isAndroid ? '' : ' target="_blank" rel="noopener noreferrer"'}>${t.googleKeepTakeout}</a>`;
    const content = `
      <p class="dialog-description" id="google-keep-detail">${t.googleKeepDetail}</p>
      <ol class="google-tasks-steps">
        <li>${t.googleKeepStep1} ${link}${t.googleKeepStep1End}</li>
        <li>${t.googleKeepStep2}</li>
      </ol>
      <label class="backup-picker">
        <input type="file" id="google-keep-file" class="sr-only" accept=".zip,.json,application/zip,application/json" aria-describedby="google-keep-detail google-keep-file-hint">
        ${icon('file')}
        <span class="backup-picker-text">
          <span class="backup-picker-name">${t.chooseGoogleKeepFile}</span>
          <span class="backup-picker-hint" id="google-keep-file-hint">${t.googleKeepFileHint}</span>
        </span>
      </label>
      <p class="google-tasks-note" id="google-keep-note" hidden></p>
      <div class="danger-text backup-restore-error" role="alert"></div>`;
    const actions = `<button type="button" id="confirm-google-keep" class="primary-button" disabled>${t.importGoogleKeep}</button>`;
    openPanel('backup.googleKeep', compactDialogHTML(t.googleKeep, content, actions, { wide: true, headerBack: true }));
    const input = dialog.querySelector('#google-keep-file');
    const confirm = dialog.querySelector('#confirm-google-keep');
    const error = dialog.querySelector('[role="alert"]');
    const note = dialog.querySelector('#google-keep-note');
    const picker = dialog.querySelector('.backup-picker');
    const name = picker.querySelector('.backup-picker-name');
    const hint = picker.querySelector('.backup-picker-hint');
    let parsedKeep = null;
    let importing = false;
    input.focus();
    input.onchange = async () => {
      if (importing) return;
      parsedKeep = null;
      confirm.disabled = true;
      error.textContent = '';
      note.hidden = true;
      const file = input.files[0];
      name.textContent = file?.name || t.chooseGoogleKeepFile;
      hint.textContent = file ? t.chooseAnotherFile : t.googleKeepFileHint;
      picker.dataset.state = file ? 'invalid' : '';
      if (!file) return;
      let parsed;
      try { parsed = parseGoogleKeep(await readGoogleKeepFile(file)); }
      catch (err) { parsed = err; }
      if (!dialog.open || !input.isConnected || input.files[0] !== file) return;
      if (parsed instanceof Error) {
        error.textContent = parsed instanceof GoogleKeepFileError ? parsed.message : t.googleKeepUnreadable;
        return;
      }
      let plan;
      try { plan = planGoogleKeep(parsed); }
      catch (err) { error.textContent = err instanceof Error ? err.message : String(err); return; }
      parsedKeep = parsed;
      const parts = [count(plan.lists, 'list')];
      if (plan.notes) parts.push(count(plan.notes, 'note'));
      if (plan.tasks) parts.push(count(plan.tasks, 'task'));
      if (plan.images) parts.push(count(plan.images, 'image'));
      hint.textContent = parts.join(' · ');
      const notes = [
        ...(plan.leftOut ? [t.googleKeepLeftOut(plan.leftOut)] : []),
        ...(plan.skippedAttachments ? [t.googleKeepSkippedAttachments(plan.skippedAttachments)] : []),
      ];
      note.textContent = notes.join(' ');
      note.hidden = !notes.length;
      picker.dataset.state = 'ready';
      confirm.disabled = false;
    };
    confirm.onclick = async () => {
      if (!parsedKeep || importing) return;
      importing = true;
      confirm.disabled = true;
      input.disabled = true;
      error.textContent = '';
      const chosen = parsedKeep;
      try {
        const message = await importGoogleKeep(chosen, (done, total) => {
          if (note.isConnected) {
            note.textContent = t.googleKeepPreparingImages(done, total);
            note.hidden = false;
          }
        });
        if (message && error.isConnected) error.textContent = message;
      } finally {
        importing = false;
        if (confirm.isConnected) confirm.disabled = false;
        if (input.isConnected) input.disabled = false;
      }
    };
  }

  return { download, downloadCopy, exportWorkspace, exportMarkdown, showRestore, showGoogleTasks, showGoogleKeep, lastExport };
}

// A reminder in the export: its date as other apps read it, its time, and how it repeats, in words.
export function reminderText({ date, time, repeat }) {
  const until = repeat?.until ? `, until ${repeat.until}` : repeat?.count ? `, ${count(repeat.count, 'time')}` : '';
  return [date, time].filter(Boolean).join(' ') + (repeat ? ` (${describeRepeat(repeat)}${until})` : '');
}

const TAKEOUT_URL = 'https://takeout.google.com/settings/takeout/custom/tasks';
const KEEP_TAKEOUT_URL = 'https://takeout.google.com/settings/takeout/custom/keep';
export const count = (n, one, many = `${one}s`) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;

function summarize({ categories }, images = 0, pictures = 0, shared = 0) {
  const lists = categories.flatMap(category => category.lists);
  const tasks = lists.reduce((total, list) => total + list.tasks.length, 0);
  return [
    count(categories.length, 'category', 'categories'), count(lists.length, 'list'), count(tasks, 'task'),
    ...(shared ? [count(shared, 'shared list')] : []),
    ...(images ? [pictures === images ? count(images, 'image') : `${pictures.toLocaleString('en')} of ${count(images, 'image')}`] : []),
  ].join(' · ');
}
