import test from 'node:test';
import assert from 'node:assert/strict';
import { exampleWorkspace } from '../../core/tests/fixtures.mjs';
import { createBackups } from '../src/backups.js';
import { createSync, emptyState, parseBackup, workspaceStorageKeys } from '../src/core.js';
import { copy } from '../src/text.js';

const owner = 'backup-test';
const { storageKey } = workspaceStorageKeys(owner);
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
