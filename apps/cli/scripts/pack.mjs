// Assembles the `noticas` npm launcher package and per-platform `@noticas/cli-*` native binary packages.
//
// Usage:
//   node scripts/pack.mjs                           # local host build -> apps/cli/dist/
//   node scripts/pack.mjs --binaries-dir <dir>      # CI matrix builds (<dir>/<key>/noticas[.exe]) -> apps/cli/dist/
//   node scripts/pack.mjs --binaries-dir <dir> --out <dir>
import { chmod, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));

export const PLATFORMS = [
  {
    key: 'linux-x64',
    pkg: '@noticas/cli-linux-x64',
    os: 'linux',
    cpu: 'x64',
    target: 'x86_64-unknown-linux-musl',
    binaryName: 'noticas',
  },
  {
    key: 'linux-arm64',
    pkg: '@noticas/cli-linux-arm64',
    os: 'linux',
    cpu: 'arm64',
    target: 'aarch64-unknown-linux-musl',
    binaryName: 'noticas',
  },
  {
    key: 'darwin-arm64',
    pkg: '@noticas/cli-darwin-arm64',
    os: 'darwin',
    cpu: 'arm64',
    target: 'aarch64-apple-darwin',
    binaryName: 'noticas',
  },
  {
    key: 'darwin-x64',
    pkg: '@noticas/cli-darwin-x64',
    os: 'darwin',
    cpu: 'x64',
    target: 'x86_64-apple-darwin',
    binaryName: 'noticas',
  },
  {
    key: 'win32-x64',
    pkg: '@noticas/cli-win32-x64',
    os: 'win32',
    cpu: 'x64',
    target: 'x86_64-pc-windows-msvc',
    binaryName: 'noticas.exe',
  },
];

export function hostPlatform() {
  return PLATFORMS.find(p => p.os === process.platform && p.cpu === process.arch) ?? null;
}

/** Resolves the compiled native `noticas` binary for the current host. */
export function resolveBinary(platform = hostPlatform()) {
  const binName = platform?.binaryName ?? (process.platform === 'win32' ? 'noticas.exe' : 'noticas');
  const candidates = [];
  if (platform) {
    candidates.push(join(root, 'target', platform.target, 'release', binName));
  }
  candidates.push(join(root, 'target', 'release', binName));
  const found = candidates.find(path => existsSync(path));
  if (!found) {
    throw new Error('Native `noticas` binary not found. Build it with `cargo build --release -p noticas-cli`.');
  }
  return found;
}

function launcherSource() {
  const mapEntries = PLATFORMS.map(
    p => `  '${p.os}-${p.cpu}': { pkg: '${p.pkg}', bin: 'bin/${p.binaryName}' },`,
  ).join('\n');

  return `#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const PLATFORMS = {
${mapEntries}
};

function resolveBinaryPath() {
  if (process.env.NOTICAS_BINARY_PATH) {
    return process.env.NOTICAS_BINARY_PATH;
  }
  const key = \`\${process.platform}-\${process.arch}\`;
  const entry = PLATFORMS[key];
  if (!entry) {
    console.error(
      \`noticas: unsupported platform \${key}. Download a binary or build from source at https://github.com/eliaspoveda/noticas\`,
    );
    process.exit(1);
  }
  const require = createRequire(import.meta.url);
  try {
    const pkgJson = require.resolve(\`\${entry.pkg}/package.json\`);
    const binPath = join(dirname(pkgJson), entry.bin);
    if (existsSync(binPath)) return binPath;
  } catch {
    // Fall through to helpful error below.
  }
  console.error(
    \`noticas: native binary package \${entry.pkg} is not installed (did you pass --no-optional?).\\n\` +
      'Reinstall without --no-optional, or download the standalone binary from https://github.com/eliaspoveda/noticas/releases',
  );
  process.exit(1);
}

const child = spawn(resolveBinaryPath(), process.argv.slice(2), { stdio: 'inherit' });
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    if (!child.killed) child.kill(signal);
  });
}
child.on('error', err => {
  console.error(\`noticas: failed to launch binary: \${err.message}\`);
  process.exit(1);
});
child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
  } else {
    process.exit(code ?? 1);
  }
});
`;
}

/**
 * Assembles the main `noticas` package and any provided platform binary packages into `output`.
 * `binariesByKey` maps platform key (e.g. `linux-x64`) to the compiled binary path.
 */
export async function assembleAll(output, binariesByKey) {
  await rm(output, { recursive: true, force: true });
  const cli = JSON.parse(await readFile(join(root, 'apps/cli/package.json'), 'utf8'));
  const version = (await readFile(join(root, 'VERSION'), 'utf8')).trim();
  const repo = { type: 'git', url: 'git+https://github.com/eliaspoveda/noticas.git', directory: 'apps/cli' };

  const platformPackages = [];
  for (const platform of PLATFORMS) {
    const binaryPath = binariesByKey[platform.key];
    if (!binaryPath) continue;
    if (!existsSync(binaryPath)) {
      throw new Error(`Binary for ${platform.key} not found at ${binaryPath}`);
    }
    const pkgDir = join(output, 'platforms', platform.key);
    const destBin = join(pkgDir, 'bin', platform.binaryName);
    await mkdir(dirname(destBin), { recursive: true });
    await cp(binaryPath, destBin);
    if (platform.os !== 'win32') {
      await chmod(destBin, 0o755);
    }
    await writeFile(
      join(pkgDir, 'package.json'),
      `${JSON.stringify({
        name: platform.pkg,
        version,
        description: `Native ${platform.key} binary for noticas.`,
        license: cli.license,
        homepage: 'https://noticas.org',
        repository: repo,
        os: [platform.os],
        cpu: [platform.cpu],
        files: [`bin/${platform.binaryName}`],
        publishConfig: { access: 'public' },
      }, null, 2)}\n`,
    );
    await cp(join(root, 'LICENSE.md'), join(pkgDir, 'LICENSE.md'));
    platformPackages.push({ key: platform.key, pkg: platform.pkg, dir: pkgDir });
  }

  if (platformPackages.length === 0) {
    throw new Error('No platform binaries were provided.');
  }

  const mainDir = join(output, 'noticas');
  const launcherPath = join(mainDir, 'bin', 'noticas.mjs');
  await mkdir(dirname(launcherPath), { recursive: true });
  await writeFile(launcherPath, launcherSource());
  await chmod(launcherPath, 0o755);

  const optionalDependencies = Object.fromEntries(PLATFORMS.map(p => [p.pkg, version]));
  await writeFile(
    join(mainDir, 'package.json'),
    `${JSON.stringify({
      name: 'noticas',
      version,
      description: 'Noticas from the command line and for AI agents: your end-to-end encrypted tasks and notes, as one more device.',
      license: cli.license,
      homepage: 'https://noticas.org',
      repository: repo,
      keywords: ['noticas', 'tasks', 'notes', 'cli', 'mcp', 'end-to-end-encryption'],
      type: 'module',
      engines: { node: '>=18' },
      bin: { noticas: 'bin/noticas.mjs' },
      files: ['bin/noticas.mjs'],
      optionalDependencies,
      publishConfig: { access: 'public' },
    }, null, 2)}\n`,
  );
  await cp(join(root, 'apps/cli/README.md'), join(mainDir, 'README.md'));
  await cp(join(root, 'LICENSE.md'), join(mainDir, 'LICENSE.md'));

  return { version, mainDir, platformPackages };
}

/** Assembles the main package plus the current host's platform package into `output`. */
export async function assemble(output) {
  const host = hostPlatform();
  if (!host) {
    throw new Error(`Unsupported host platform: ${process.platform}-${process.arch}`);
  }
  const binary = resolveBinary(host);
  return assembleAll(output, { [host.key]: binary });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  let binariesDir = null;
  let output = fileURLToPath(new URL('../dist', import.meta.url));
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--binaries-dir' && args[i + 1]) {
      binariesDir = resolve(args[i + 1]);
      i += 1;
    } else if (args[i] === '--out' && args[i + 1]) {
      output = resolve(args[i + 1]);
      i += 1;
    }
  }

  let result;
  if (binariesDir) {
    const binariesByKey = {};
    for (const platform of PLATFORMS) {
      const candidate = join(binariesDir, platform.key, platform.binaryName);
      if (existsSync(candidate)) {
        binariesByKey[platform.key] = candidate;
      }
    }
    result = await assembleAll(output, binariesByKey);
  } else {
    result = await assemble(output);
  }

  console.log(`Assembled noticas ${result.version} in ${result.mainDir}`);
  for (const pkg of result.platformPackages) {
    console.log(`  platform package ${pkg.pkg} -> ${pkg.dir}`);
  }
}
