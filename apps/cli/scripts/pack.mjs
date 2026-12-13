// Assembles the `noticas` package in `dist/noticas` using the compiled native Rust static binary (`noticas-cli`).
// No Node.js runtime or npm dependencies are required to execute `noticas`.
import { chmod, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const entry = 'bin/noticas';

/** Resolves the compiled native `noticas` binary, preferring the static musl build. */
export function resolveBinary() {
  const candidates = [
    join(root, 'target/x86_64-unknown-linux-musl/release/noticas'),
    join(root, 'target/release/noticas'),
  ];
  const found = candidates.find(path => existsSync(path));
  if (!found) {
    throw new Error('Native `noticas` binary not found. Build it with `cargo build --release -p noticas-cli`.');
  }
  return found;
}

/** Writes the standalone package to `output` and returns the files in it. */
export async function assemble(output) {
  await rm(output, { recursive: true, force: true });
  const binary = resolveBinary();
  const destBin = join(output, entry);
  await mkdir(dirname(destBin), { recursive: true });
  await cp(binary, destBin);
  await chmod(destBin, 0o755);

  // Keep apps/cli/bin/noticas synchronized for direct local invocation.
  const localBin = join(root, 'apps/cli', entry);
  await mkdir(dirname(localBin), { recursive: true });
  await cp(binary, localBin);
  await chmod(localBin, 0o755);

  const cli = JSON.parse(await readFile(join(root, 'apps/cli/package.json'), 'utf8'));
  const version = (await readFile(join(root, 'VERSION'), 'utf8')).trim();
  await writeFile(join(output, 'package.json'), `${JSON.stringify({
    name: 'noticas',
    version,
    description: 'Noticas from the command line and for AI agents: your end-to-end encrypted tasks and notes, as one more device.',
    license: cli.license,
    homepage: 'https://noticas.org',
    repository: { type: 'git', url: 'git+https://github.com/eliaspoveda/noticas.git', directory: 'apps/cli' },
    keywords: ['noticas', 'tasks', 'notes', 'cli', 'mcp', 'end-to-end-encryption'],
    bin: { noticas: entry },
  }, null, 2)}\n`);
  await cp(join(root, 'apps/cli/README.md'), join(output, 'README.md'));
  await cp(join(root, 'LICENSE.md'), join(output, 'LICENSE.md'));
  return [entry, 'package.json', 'README.md', 'LICENSE.md'];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const output = fileURLToPath(new URL('../dist/noticas', import.meta.url));
  const files = await assemble(output);
  console.log(`Assembled ${files.length} files in ${output}`);
  console.log('Check it with `npm pack --dry-run` there, and publish it with `npm publish` when it is time.');
}
