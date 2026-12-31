import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { assemble, hostPlatform, PLATFORMS } from '../scripts/pack.mjs';

test('the npm launcher resolves the host platform package and runs the native binary', async t => {
  const output = mkdtempSync(join(tmpdir(), 'noticas-package-'));
  t.after(() => rmSync(output, { recursive: true, force: true }));

  const host = hostPlatform();
  assert.ok(host, `unsupported test host ${process.platform}-${process.arch}`);

  const { mainDir, platformPackages } = await assemble(output);
  assert.equal(platformPackages.length, 1);
  assert.equal(platformPackages[0].pkg, host.pkg);

  const mainManifest = JSON.parse(readFileSync(join(mainDir, 'package.json'), 'utf8'));
  assert.equal(mainManifest.name, 'noticas');
  assert.equal(mainManifest.private, undefined);
  assert.equal(mainManifest.bin.noticas, 'bin/noticas.mjs');
  assert.equal(mainManifest.dependencies, undefined);
  for (const platform of PLATFORMS) {
    assert.equal(mainManifest.optionalDependencies[platform.pkg], mainManifest.version);
  }

  const platManifest = JSON.parse(readFileSync(join(platformPackages[0].dir, 'package.json'), 'utf8'));
  assert.equal(platManifest.name, host.pkg);
  assert.deepEqual(platManifest.os, [host.os]);
  assert.deepEqual(platManifest.cpu, [host.cpu]);

  // Wire the host platform package into node_modules as npm would via optionalDependencies.
  const installedPlatDir = join(mainDir, 'node_modules', ...host.pkg.split('/'));
  mkdirSync(dirname(installedPlatDir), { recursive: true });
  cpSync(platformPackages[0].dir, installedPlatDir, { recursive: true });

  const { stdout } = await promisify(execFile)(
    process.execPath,
    [join(mainDir, mainManifest.bin.noticas), 'help'],
    { cwd: mainDir },
  );
  assert.match(stdout, /noticas task add/);
});
