import { find, part } from './dom.js';
import {
  GoogleKeepFileError, GoogleTasksFileError, MAX_BACKUP_FILE_BYTES, MAX_BACKUP_JSON_BYTES, backupImages, createBackupFile, createMarkdownExport, isNote, isZip,
  localDate, parseGoogleKeep, parseGoogleTasks, parseBackup, readBackupFile, readGoogleKeepFile, readGoogleTasksFile, serializeBackup, workspaceImages,
} from './core.js';
import { describeRepeat } from './reminder-format.js';
import { copy as t, phrases as p, escapeHTML as e } from './text.js';
import { icon } from './icons.js';
import { compactDialogHTML } from './view.js';
import { isAndroid } from './platform.js';
import { confirmOver } from './dialogs.js';

/** How long ago a backup was exported, in days, as people say it. @param {number} at @param {number} [now] */
export function exportedWhen(at, now = Date.now()) {
  /** @param {number} time */
  const day = time => new Date(time).setHours(0, 0, 0, 0);
  const days = Math.round((day(now) - day(at)) / 86400000);
  if (days === 0) return 'today';
  if (days === 1) return 'yesterday';
  return new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

/**
 * @template T What the file holds.
 * @typedef {object} FileImportPanel
 * @property {string} panelId
 * @property {string} title
 * @property {string} introHTML
 * @property {string} fileId
 * @property {string} hintId
 * @property {string} accept
 * @property {string} describedBy
 * @property {string} chooseLabel
 * @property {string} hintLabel
 * @property {string} confirmId
 * @property {string} confirmLabel
 * @property {string} [confirmClass]
 * @property {string} [noteId]
 * @property {boolean} [lockWhileConfirming]
 * @property {(file: File, isCurrent: () => boolean) => Promise<{ error: string } | { error?: undefined, data: T, summary: string, warning?: string, note?: string } | null>} parseFile
 * @property {(chosen: T, panel: { confirm: HTMLButtonElement, error: HTMLElement, note: HTMLElement | null, hint: HTMLElement, isCurrent: () => boolean }) =>
 *   Promise<string | void> | string | void} onConfirm
 */

/**
 * @typedef {ReturnType<typeof import('./core.js').parseGoogleTasks>} GoogleTasksLists
 * @typedef {ReturnType<typeof import('./core.js').importGoogleTasks>} GoogleTasksPlan
 * @typedef {ReturnType<typeof import('./core.js').parseGoogleKeep>} GoogleKeepExport
 * @typedef {ReturnType<typeof import('./core.js').importGoogleKeep>} GoogleKeepPlan
 * @typedef {ReturnType<typeof import('./core.js').sharedListsForBackup>} SharedBackup
 * @typedef {Map<string, () => Promise<Uint8Array<ArrayBuffer>>>} PictureReaders Reads each picture of a backup, by its ID.
 *
 * Puts a backup's workspace in place of the current one. Returns what went wrong, if anything did.
 * @typedef {(workspace: import('./core.js').Workspace, pictures?: PictureReaders | null, shared?: ReturnType<typeof import('./core.js').readSharedBackupLists>) => string | undefined} RestoreWorkspace
 */

/**
 * `picture` gives an image's bytes for an export, or null when they can't be had now. `restore` takes the workspace
 * of a backup and readers for the pictures that came with it. `exportToFiles` saves a file through the system's
 * own dialog where there is one, and says whether it took the file.
 * @param {{
 *   dialog: HTMLDialogElement, openPanel: (action: string, content: string) => void, restore: RestoreWorkspace,
 *   exportToFiles?: import('./platform.js').AndroidPlatform['exportToFiles'], announce: (text: string) => void,
 *   confirm?: (message: string) => void, canExport: () => boolean, exportedKey: string,
 *   planGoogleTasks: (lists: GoogleTasksLists) => GoogleTasksPlan, importGoogleTasks: (lists: GoogleTasksLists) => string | void,
 *   planGoogleKeep: (parsed: GoogleKeepExport) => GoogleKeepPlan,
 *   importGoogleKeep: (parsed: GoogleKeepExport, onProgress?: (done: number, total: number) => void, isCurrent?: () => boolean) => Promise<string | void>,
 *   picture?: (image: import('./core.js').ImageRef) => Promise<Uint8Array | null>, storage?: Storage, online?: () => boolean,
 * }} options
 */
export function createBackups({
  dialog, openPanel, restore, exportToFiles, announce, confirm = announce, canExport, exportedKey,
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

  /**
   * onSaved runs once the file is saved, or, in a browser, once its download starts.
   * @param {string | Uint8Array<ArrayBuffer>} backup The backup's text, or the bytes of a .zip that holds it with its pictures.
   * @param {string} [suffix]
   * @param {() => void} [onSaved]
   * @param {string} [saved]
   * @param {string} [name] What the file is called before its date; a backup by default.
   */
  function download(backup, suffix = '', onSaved, saved = t.backupDownloaded, name = 'noticas-backup') {
    const zip = typeof backup !== 'string';
    const date = localDate();
    const filename = `${name}-${date}${suffix ? '-' + suffix : ''}.${zip ? 'zip' : 'json'}`;
    if (exportToFiles?.(backup, filename, () => { onSaved?.(); confirm?.(saved); })) return;
    const url = URL.createObjectURL(new Blob([backup], { type: zip ? 'application/zip' : 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    confirm?.(saved);
    onSaved?.();
  }

  /**
   * A copy of a workspace kept as a backup's text, as a recovery copy is, downloaded with the pictures it refers
   * to: without them it would restore notes that lost theirs. Resolves to how many pictures couldn't be had.
   * @param {string} backup
   * @param {string} [suffix]
   */
  async function downloadCopy(backup, suffix = '') {
    /** @type {import('./core.js').Workspace | null} */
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
  /**
   * @param {import('./core.js').Workspace} workspace
   * @param {SharedBackup} [shared] The board's shared lists, kept beside the person's own (backup-shared.js).
   */
  function exportWorkspace(workspace, shared = []) {
    const error = part(dialog, '#backup-export-error');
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

  /** @param {import('./core.js').Workspace} workspace @param {HTMLElement} error @param {SharedBackup} shared */
  async function exportWithPictures(workspace, error, shared) {
    /** @type {HTMLButtonElement | null} */
    const button = find(dialog, '[data-action="backup.export"]');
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

  /**
   * Tasks and notes as Markdown files, for other apps. Pictures come along, downloaded first where needed.
   * @param {import('./core.js').Workspace} workspace
   * @param {HTMLButtonElement | null} [button]
   */
  async function exportMarkdown(workspace, button = find(dialog, '[data-action="backup.markdown"]')) {
    const status = dialog.querySelector('#markdown-status');
    const error = find(dialog, '#markdown-error');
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

  /**
   * Shared file-picker panel for backup restore, Google Tasks import, and Google Keep import.
   * @template T
   * @param {FileImportPanel<T>} options
   */
  function showFileImportPanel({
    panelId, title, introHTML, fileId, hintId, accept, describedBy,
    chooseLabel, hintLabel, confirmId, confirmLabel, confirmClass = 'primary-button',
    noteId = '', parseFile, onConfirm, lockWhileConfirming = false,
  }) {
    const content = `
      ${introHTML}
      <label class="backup-picker">
        <input type="file" id="${fileId}" class="sr-only" accept="${accept}" aria-describedby="${describedBy}">
        ${icon('file')}
        <span class="backup-picker-text">
          <span class="backup-picker-name">${chooseLabel}</span>
          <span class="backup-picker-hint" id="${hintId}">${hintLabel}</span>
        </span>
      </label>
      ${noteId ? `<p class="google-tasks-note" id="${noteId}" hidden></p>` : ''}
      <div class="danger-text backup-restore-error" role="alert"></div>`;
    const actions = `<button type="button" id="${confirmId}" class="${confirmClass}" disabled>${confirmLabel}</button>`;
    openPanel(panelId, compactDialogHTML(title, content, actions, { wide: true, headerBack: true }));
    /** @type {HTMLInputElement} */
    const input = part(dialog, `#${fileId}`);
    /** @type {HTMLButtonElement} */
    const confirm = part(dialog, `#${confirmId}`);
    const error = part(dialog, '[role="alert"]');
    const note = noteId ? find(dialog, `#${noteId}`) : null;
    const picker = part(dialog, '.backup-picker');
    const name = part(picker, '.backup-picker-name');
    const hint = part(picker, '.backup-picker-hint');
    /** @param {File | undefined} file */
    const show = (file, summary = hintLabel, state = '') => {
      name.textContent = file?.name || chooseLabel;
      hint.textContent = summary;
      picker.dataset.state = state;
    };
    /** @type {T | null} */
    let parsed = null;
    let busy = false;
    input.focus();
    input.onchange = async () => {
      if (busy) return;
      parsed = null;
      confirm.disabled = true;
      error.textContent = '';
      if (note) note.hidden = true;
      const file = input.files?.[0];
      show(file, file ? t.chooseAnotherFile : hintLabel, file ? 'invalid' : '');
      if (!file) return;
      const isCurrent = () => dialog.open && input.isConnected && input.files?.[0] === file;
      const result = await parseFile(file, isCurrent);
      if (!result || !isCurrent()) return;
      if (result.error !== undefined) {
        error.textContent = result.error;
        return;
      }
      parsed = result.data;
      show(file, result.summary, 'ready');
      if (result.warning) error.textContent = result.warning;
      if (note) {
        const text = result.note ?? '';
        note.textContent = text;
        note.hidden = !text;
      }
      confirm.disabled = false;
    };
    confirm.onclick = async () => {
      if (!parsed || busy) return;
      const chosen = parsed;
      const ctx = {
        confirm, error, note, hint,
        isCurrent: () => dialog.open && parsed === chosen,
      };
      if (!lockWhileConfirming) {
        // Only a panel that locks while it confirms has an answer that takes time.
        const message = /** @type {string | void} */ (onConfirm(chosen, ctx));
        if (message && error.isConnected) error.textContent = message;
        return;
      }
      busy = true;
      confirm.disabled = true;
      input.disabled = true;
      error.textContent = '';
      try {
        const message = await onConfirm(chosen, ctx);
        if (message && error.isConnected) error.textContent = message;
      } finally {
        busy = false;
        if (confirm.isConnected) confirm.disabled = false;
        if (input.isConnected) input.disabled = false;
      }
    };
  }

  /** @param {string} email */
  function showRestore(email) {
    showFileImportPanel(/** @type {FileImportPanel<Awaited<ReturnType<typeof readBackupFile>>>} */ ({
      panelId: 'backup.restore',
      title: t.restoreFromBackup,
      introHTML: `<div class="restore-warning" id="restore-detail">
        <strong>${t.restoreWarning}</strong>
        <p>${e(t.restoreDetail(t.restoreTarget(email)))}</p>
      </div>`,
      fileId: 'backup-file',
      hintId: 'backup-file-hint',
      accept: '.json,.zip,application/json,application/zip',
      describedBy: 'restore-detail backup-file-hint',
      chooseLabel: t.chooseBackupFile,
      hintLabel: t.backupFileHint,
      confirmId: 'confirm-restore',
      confirmLabel: t.restoreBackup,
      confirmClass: 'danger-button',
      async parseFile(file, isCurrent) {
        if (file.size > MAX_BACKUP_FILE_BYTES) return { error: t.backupTooLarge };
        const bytes = await file.arrayBuffer().then(buffer => new Uint8Array(buffer), () => null);
        if (!isCurrent()) return null;
        if (bytes === null) return { error: t.backupUnreadable };
        // A backup without pictures is bounded by MAX_BACKUP_JSON_BYTES; readBackupFile enforces the scaled shared-list cap.
        if (!isZip(bytes) && bytes.length > MAX_BACKUP_JSON_BYTES) return { error: t.backupTooLarge };
        const read = await readBackupFile(bytes).catch(err => /** @type {Error} */ (err));
        if (!isCurrent()) return null;
        if (read instanceof Error) return { error: read.message };
        const images = backupImages(read.workspace, read.shared).size;
        return {
          data: read,
          summary: summarize(read.workspace, images, read.pictures.size, read.shared.length),
          // Pictures the file doesn't hold come back only if Noticas still keeps them.
          warning: images > read.pictures.size ? p.backupLacksImages(images - read.pictures.size) : '',
        };
      },
      // Restoring replaces everything with no Undo, so it is asked once more, with what the backup holds.
      onConfirm(chosen, { confirm, error, hint, isCurrent }) {
        confirmOver(dialog, {
          id: 'restore', title: t.restoreConfirmTitle, confirmLabel: t.restoreBackup, opener: confirm,
          body: t.restoreConfirmBody(hint.textContent ?? '', t.restoreTarget(email)),
          onConfirm() {
            if (!isCurrent()) return;
            const message = restore(chosen.workspace, chosen.pictures, chosen.shared);
            if (message) error.textContent = message;
          },
        });
      },
    }));
  }

  // Takes the Takeout download as it comes, so phones don't need a way to unzip it.
  function showGoogleTasks() {
    const link = `<a href="${TAKEOUT_URL}"${isAndroid ? '' : ' target="_blank" rel="noopener noreferrer"'}>${t.googleTasksTakeout}</a>`;
    showFileImportPanel(/** @type {FileImportPanel<GoogleTasksLists>} */ ({
      panelId: 'backup.googleTasks',
      title: t.googleTasks,
      introHTML: `<p class="dialog-description" id="google-tasks-detail">${t.googleTasksDetail}</p>
        <ol class="google-tasks-steps">
          <li>${t.googleTasksStep1} ${link}${t.googleTasksStep1End}</li>
          <li>${t.googleTasksStep2}</li>
        </ol>`,
      fileId: 'google-tasks-file',
      hintId: 'google-tasks-file-hint',
      accept: '.zip,.json,application/zip,application/json',
      describedBy: 'google-tasks-detail google-tasks-file-hint',
      chooseLabel: t.chooseGoogleTasksFile,
      hintLabel: t.googleTasksFileHint,
      confirmId: 'confirm-google-tasks',
      confirmLabel: t.importGoogleTasks,
      noteId: 'google-tasks-note',
      async parseFile(file, isCurrent) {
        const parsed = await readGoogleTasksFile(file).then(parseGoogleTasks).catch(err => /** @type {Error} */ (err));
        if (!isCurrent()) return null;
        if (parsed instanceof Error) {
          return { error: parsed instanceof GoogleTasksFileError ? parsed.message : t.googleTasksUnreadable };
        }
        let plan;
        try { plan = planGoogleTasks(parsed); }
        catch (err) { return { error: err instanceof Error ? err.message : String(err) }; }
        return {
          data: parsed,
          summary: [count(plan.lists, 'list'), count(plan.tasks, 'task'), `${plan.completed.toLocaleString('en')} completed`].join(' · '),
          note: plan.leftOut ? t.googleTasksLeftOut(plan.leftOut) : '',
        };
      },
      onConfirm: lists => importGoogleTasks(lists),
    }));
  }

  function showGoogleKeep() {
    const link = `<a href="${KEEP_TAKEOUT_URL}"${isAndroid ? '' : ' target="_blank" rel="noopener noreferrer"'}>${t.googleKeepTakeout}</a>`;
    showFileImportPanel(/** @type {FileImportPanel<GoogleKeepExport>} */ ({
      panelId: 'backup.googleKeep',
      title: t.googleKeep,
      introHTML: `<p class="dialog-description" id="google-keep-detail">${t.googleKeepDetail}</p>
        <ol class="google-tasks-steps">
          <li>${t.googleKeepStep1} ${link}${t.googleKeepStep1End}</li>
          <li>${t.googleKeepStep2}</li>
        </ol>`,
      fileId: 'google-keep-file',
      hintId: 'google-keep-file-hint',
      accept: '.zip,.json,application/zip,application/json',
      describedBy: 'google-keep-detail google-keep-file-hint',
      chooseLabel: t.chooseGoogleKeepFile,
      hintLabel: t.googleKeepFileHint,
      confirmId: 'confirm-google-keep',
      confirmLabel: t.importGoogleKeep,
      noteId: 'google-keep-note',
      lockWhileConfirming: true,
      async parseFile(file, isCurrent) {
        const parsed = await readGoogleKeepFile(file).then(parseGoogleKeep).catch(err => /** @type {Error} */ (err));
        if (!isCurrent()) return null;
        if (parsed instanceof Error) {
          return { error: parsed instanceof GoogleKeepFileError ? parsed.message : t.googleKeepUnreadable };
        }
        let plan;
        try { plan = planGoogleKeep(parsed); }
        catch (err) { return { error: err instanceof Error ? err.message : String(err) }; }
        const parts = [count(plan.lists, 'list')];
        if (plan.notes) parts.push(count(plan.notes, 'note'));
        if (plan.tasks) parts.push(count(plan.tasks, 'task'));
        if (plan.images) parts.push(count(plan.images, 'image'));
        const notes = [
          ...(plan.leftOut ? [t.googleKeepLeftOut(plan.leftOut)] : []),
          ...(plan.skippedAttachments ? [t.googleKeepSkippedAttachments(plan.skippedAttachments)] : []),
        ];
        return { data: parsed, summary: parts.join(' · '), note: notes.join(' ') };
      },
      onConfirm: (chosen, { note, isCurrent }) => importGoogleKeep(chosen, (done, total) => {
        if (note?.isConnected) {
          note.textContent = t.googleKeepPreparingImages(done, total);
          note.hidden = false;
        }
      }, isCurrent),
    }));
  }

  return { download, downloadCopy, exportWorkspace, exportMarkdown, showRestore, showGoogleTasks, showGoogleKeep, lastExport };
}

/**
 * A reminder in the export: its date as other apps read it, its time, and how it repeats, in words.
 * @param {import('./reminder-format.js').Reminder} reminder
 */
export function reminderText({ date, time, repeat }) {
  const until = repeat?.until ? `, until ${repeat.until}` : repeat?.count ? `, ${count(repeat.count, 'time')}` : '';
  return [date, time].filter(Boolean).join(' ') + (repeat ? ` (${describeRepeat(repeat)}${until})` : '');
}

const TAKEOUT_URL = 'https://takeout.google.com/settings/takeout/custom/tasks';
const KEEP_TAKEOUT_URL = 'https://takeout.google.com/settings/takeout/custom/keep';
/** @param {number} n @param {string} one @param {string} [many] */
export const count = (n, one, many = `${one}s`) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;

/** @param {import('./core.js').Workspace} workspace @param {number} [images] @param {number} [pictures] @param {number} [shared] */
function summarize({ categories }, images = 0, pictures = 0, shared = 0) {
  const lists = categories.flatMap(category => category.lists);
  const all = lists.flatMap(list => list.tasks);
  const notes = all.filter(isNote).length;
  const tasks = all.length - notes;
  return [
    count(categories.length, 'category', 'categories'), count(lists.length, 'list'),
    ...(tasks || !notes ? [count(tasks, 'task')] : []),
    ...(notes ? [count(notes, 'note')] : []),
    ...(shared ? [count(shared, 'shared list')] : []),
    ...(images ? [pictures === images ? count(images, 'image') : `${pictures.toLocaleString('en')} of ${count(images, 'image')}`] : []),
  ].join(' · ');
}
