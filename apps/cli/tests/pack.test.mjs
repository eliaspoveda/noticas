import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { assemble } from '../scripts/pack.mjs';

test('the npm package holds every file the command line loads, and runs on its own', async t => {
  const output = mkdtempSync(join(tmpdir(), 'noticas-package-'));
  t.after(() => rmSync(output, { recursive: true, force: true }));
  const files = await assemble(output);
  assert.ok(files.includes('packages/core/src/sync.js'));
  // Only what the command line uses is shipped, not the app's interface.
  assert.ok(!files.includes('packages/board/src/app.js'));
  assert.ok(files.every(file => !file.startsWith('..')));

  const manifest = JSON.parse(readFileSync(join(output, 'package.json'), 'utf8'));
  assert.equal(manifest.name, 'noticas');
  assert.equal(manifest.private, undefined);
  assert.ok(files.includes(manifest.bin.noticas));
  assert.ok(manifest.dependencies['@supabase/supabase-js']);

  // Away from the repository, a missing file would stop it from starting.
  const { stdout } = await promisify(execFile)(process.execPath, [join(output, manifest.bin.noticas), 'help'], { cwd: output });
  assert.match(stdout, /noticas task add/);
});
