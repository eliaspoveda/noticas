// Assembles the `noticas` npm package in `dist/noticas`. The command line shares its workspace code with the apps
// by importing it from `packages/`, so the package is those files copied beside it at the same relative paths:
// nothing is bundled or rewritten, and what runs from the package is what runs from the repository.
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const entry = 'apps/cli/bin/noticas.js';
// Read at run time rather than imported.
const alsoNeeded = ['apps/cli/package.json', 'packages/core/src/starter-daisies.jpg'];
const imported = /(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s+)(['"])(\.{1,2}\/[^'"]+)\1/gm;

/** Every file the command line loads, found by following its imports. */
async function packageFiles() {
  const found = new Set(alsoNeeded);
  const pending = [entry];
  while (pending.length) {
    const file = pending.pop();
    if (found.has(file)) continue;
    found.add(file);
    const source = await readFile(join(root, file), 'utf8');
    for (const [, , specifier] of source.matchAll(imported)) pending.push(relative(root, resolve(root, dirname(file), specifier)));
  }
  return [...found].sort();
}

/** Writes the package to `output` and returns the files in it. */
export async function assemble(output) {
  await rm(output, { recursive: true, force: true });
  const files = await packageFiles();
  for (const file of files) {
    await mkdir(dirname(join(output, file)), { recursive: true });
    await cp(join(root, file), join(output, file));
  }
  const cli = JSON.parse(await readFile(join(root, 'apps/cli/package.json'), 'utf8'));
  await writeFile(join(output, 'package.json'), `${JSON.stringify({
    name: 'noticas',
    version: cli.version,
    description: 'Noticas from the command line and for AI agents: your end-to-end encrypted tasks and notes, as one more device.',
    license: cli.license,
    homepage: 'https://noticas.org',
    repository: { type: 'git', url: 'git+https://github.com/eliaspoveda/noticas.git', directory: 'apps/cli' },
    keywords: ['noticas', 'tasks', 'notes', 'cli', 'mcp', 'end-to-end-encryption'],
    type: 'module',
    bin: { noticas: entry },
    engines: cli.engines,
    dependencies: cli.dependencies,
  }, null, 2)}\n`);
  await cp(join(root, 'apps/cli/README.md'), join(output, 'README.md'));
  await cp(join(root, 'LICENSE.md'), join(output, 'LICENSE.md'));
  return files;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const output = fileURLToPath(new URL('../dist/noticas', import.meta.url));
  const files = await assemble(output);
  console.log(`Assembled ${files.length} files in ${output}`);
  console.log('Check it with `npm pack --dry-run` there, and publish it with `npm publish` when it is time.');
}
