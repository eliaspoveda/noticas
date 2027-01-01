import test from 'node:test';
import assert from 'node:assert/strict';
import { exampleWorkspace } from './fixtures.mjs';
import { createBackups, exportedWhen } from '../src/backups.js';
import { createSync, emptyState, parseBackup, workspaceStorageKey } from '../src/core.js';
import { copy, phrases } from '../src/text.js';

const owner = 'backup-test';
const storageKey = workspaceStorageKey(owner);
const record = workspace => JSON.stringify({ workspace, revision: null, pending: null, sent: null });

function setup(t, raw) {
  const saved = new Map([[storageKey, raw]]);
  const storage = {
    getItem: key => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, value),
  };
  const sync = createSync({ owner, storage, changed() {} });
  t.after(() => sync.stop());
  const alert = { hidden: true, textContent: '' };
  const exports = [];
  const backups = createBackups({
    dialog: { querySelector: () => alert },
    canExport: () => sync.hasWorkspace,
    exportToFiles(backup) { exports.push(backup); return true; },
  });
  return { sync, alert, exports, exportWorkspace: () => backups.exportWorkspace(sync.workspace), saved };
}

test('Export backup refuses the empty fallback when a saved workspace cannot be read', t => {
  const workspace = exampleWorkspace();
  workspace.categories[0].name = 'An existing category name over twenty-four characters';
  const raw = record(workspace);
  const { sync, alert, exports, exportWorkspace, saved } = setup(t, raw);

  assert.deepEqual(sync.workspace, emptyState());
  exportWorkspace();
  assert.deepEqual(alert, { hidden: false, textContent: copy.backupExportUnavailable });
  assert.deepEqual(exports, []);
  assert.equal(saved.get(storageKey), raw);
});

test('Export backup works for a genuinely empty workspace, even if another tab has made it read-only', t => {
  const { sync, alert, exports, exportWorkspace } = setup(t, record(emptyState()));
  sync.stale();
  exportWorkspace();

  assert.equal(alert.hidden, true);
  assert.equal(exports.length, 1);
  assert.deepEqual(parseBackup(exports[0]), emptyState());
});

test('Export backup waits for a new session to have a workspace', t => {
  const { sync, alert, exports, exportWorkspace } = setup(t, null);
  exportWorkspace();
  assert.equal(exports.length, 0);
  assert.equal(alert.hidden, false);

  assert.equal(sync.saveWorkspace(exampleWorkspace()), true);
  exportWorkspace();
  assert.equal(alert.hidden, true);
  assert.equal(exports.length, 1);
  assert.deepEqual(parseBackup(exports[0]), exampleWorkspace());
});

test('the last export reads as today, yesterday, or a date', () => {
  const now = new Date(2026, 10, 29, 9).getTime();
  assert.equal(exportedWhen(new Date(2026, 10, 29, 0, 5).getTime(), now), 'today');
  assert.equal(exportedWhen(new Date(2026, 10, 28, 23, 50).getTime(), now), 'yesterday');
  assert.match(exportedWhen(new Date(2026, 10, 20).getTime(), now), /2026/);
});

test('the last export is recorded and confirmed only once the backup is saved', () => {
  const saved = new Map();
  const storage = { getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) };
  const status = { textContent: '' };
  const alert = { hidden: true, textContent: '' };
  const confirmed = [];
  let finish;
  const backups = createBackups({
    dialog: { querySelector: selector => selector === '#backup-last-export' ? status : alert },
    canExport: () => true,
    confirm: message => confirmed.push(message),
    exportToFiles(backup, filename, onSaved) { finish = onSaved; return true; },
    exportedKey: 'last-export', storage,
  });

  assert.equal(backups.lastExport(), copy.lastExport(''));
  backups.exportWorkspace(emptyState());
  assert.equal(saved.has('last-export'), false, 'a cancelled save leaves the date alone');
  assert.deepEqual(confirmed, []);

  finish();
  assert.equal(Number.isFinite(Date.parse(saved.get('last-export'))), true);
  assert.equal(status.textContent, copy.lastExport('today'));
  assert.equal(backups.lastExport(), copy.lastExport('today'));
  assert.deepEqual(confirmed, [copy.backupDownloaded]);
});

test('missing-image backup copy distinguishes offline from online exports', () => {
  const offline = phrases.backupImagesMissing(1, { offline: true });
  const online = phrases.backupImagesMissing(1, { offline: false });
  assert.match(offline, /offline/i);
  assert.match(offline, /Connect and export again/);
  assert.doesNotMatch(online, /Connect and export again/);
  assert.match(online, /uploaded from the device/i);

  const onlineMany = phrases.markdownImagesMissing(3, { offline: false });
  assert.match(onlineMany, /^3 images aren’t in this export:/);
  assert.match(onlineMany, /they were added on/i);
});

test('showGoogleKeep passes dialog currency check so a dismissed dialog aborts an in-flight import', async () => {
  const input = { files: [], isConnected: true, disabled: false, focus() {}, onchange: null };
  const confirm = { disabled: true, isConnected: true, onclick: null };
  const error = { textContent: '', isConnected: true };
  const note = { textContent: '', hidden: true, isConnected: true };
  const name = { textContent: '' };
  const hint = { textContent: '' };
  const picker = {
    dataset: {},
    querySelector: sel => sel === '.backup-picker-name' ? name : sel === '.backup-picker-hint' ? hint : null,
  };
  const dialog = {
    open: true,
    querySelector(sel) {
      if (sel === '#google-keep-file') return input;
      if (sel === '#confirm-google-keep') return confirm;
      if (sel === '[role="alert"]') return error;
      if (sel === '#google-keep-note') return note;
      if (sel === '.backup-picker') return picker;
      return null;
    },
  };
  let currencyCheck = null;
  const backups = createBackups({
    dialog,
    openPanel() {},
    restore() {},
    announce() {},
    canExport: () => true,
    exportedKey: 'last-export',
    planGoogleTasks() { throw new Error('unused'); },
    importGoogleTasks() {},
    planGoogleKeep: () => ({ lists: 1, notes: 1, tasks: 0, images: 0, leftOut: 0, skippedAttachments: 0 }),
    async importGoogleKeep(_parsed, _onProgress, isCurrent) {
      currencyCheck = isCurrent;
    },
  });

  backups.showGoogleKeep();
  const keepJson = JSON.stringify({ title: 'Note', textContent: 'Body' });
  const file = new File([keepJson], 'note.json', { type: 'application/json' });
  input.files = [file];
  await input.onchange();
  assert.equal(confirm.disabled, false);

  await confirm.onclick();
  assert.equal(typeof currencyCheck, 'function');
  assert.equal(currencyCheck(), true);
  dialog.open = false;
  assert.equal(currencyCheck(), false);
});
