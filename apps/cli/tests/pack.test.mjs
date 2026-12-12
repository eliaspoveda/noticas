import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { assemble } from '../scripts/pack.mjs';

test('the npm package holds the native binary and runs directly without Node', async t => {
  const output = mkdtempSync(join(tmpdir(), 'noticas-package-'));
  t.after(() => rmSync(output, { recursive: true, force: true }));
  const files = await assemble(output);
  assert.ok(files.includes('bin/noticas'));
  // Only the native binary and metadata are shipped — no JS runtime or app interface.
  assert.ok(!files.some(file => file.endsWith('.js')));
  assert.ok(files.every(file => !file.startsWith('..')));

  const manifest = JSON.parse(readFileSync(join(output, 'package.json'), 'utf8'));
  assert.equal(manifest.name, 'noticas');
  assert.equal(manifest.private, undefined);
  assert.equal(manifest.bin.noticas, 'bin/noticas');
  assert.equal(manifest.dependencies, undefined);

  // Execute the native binary directly (not via node).
  const { stdout } = await promisify(execFile)(join(output, manifest.bin.noticas), ['help'], { cwd: output });
  assert.match(stdout, /noticas task add/);
});
