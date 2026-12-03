// Where the workspace key and the sign-in session are kept. On Linux that is the desktop keyring (through
// `secret-tool`) when there is one. Elsewhere, or with NOTICAS_SECRETS=file, it is a file only this user can read.
// The macOS Keychain and Windows Credential Manager are not used yet.
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { readJSON, writePrivateFile } from './files.js';

function secretTool(args, input) {
  return new Promise(resolve => {
    const child = spawn('secret-tool', args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '', problem = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { problem += chunk; });
    child.on('error', () => resolve({ ok: false, output: '', problem: 'secret-tool is not installed' }));
    child.on('close', code => resolve({ ok: code === 0, output, problem: problem.trim() }));
    child.stdin.on('error', () => {});
    child.stdin.end(input ?? '');
  });
}

// Entries are told apart by the CLI's folder, so a second account in another folder has its own.
function keyring(folder) {
  const attributes = name => ['application', 'noticas-cli', 'folder', folder, 'name', name];
  return {
    kind: 'keyring',
    async get(name) {
      const { ok, output, problem } = await secretTool(['lookup', ...attributes(name)]);
      // A missing entry also exits with an error, but says nothing.
      if (!ok && problem) throw new Error(`The keyring could not be read: ${problem}`);
      return ok && output ? output : null;
    },
    async set(name, value) {
      const { ok, problem } = await secretTool(['store', '--label', `Noticas CLI (${name})`, ...attributes(name)], value);
      if (!ok) throw new Error(`The keyring could not be written: ${problem || 'unknown error'}`);
    },
    async remove(name) { await secretTool(['clear', ...attributes(name)]); },
  };
}

function file(folder) {
  const path = join(folder, 'secrets.json');
  const read = () => readJSON(path) ?? {};
  return {
    kind: 'file',
    async get(name) { return read()[name] ?? null; },
    async set(name, value) { writePrivateFile(path, JSON.stringify({ ...read(), [name]: value })); },
    async remove(name) {
      const { [name]: _, ...rest } = read();
      writePrivateFile(path, JSON.stringify(rest));
    },
  };
}

/** The store of the kind chosen at sign-in. */
export function secretStore(folder, kind) {
  return kind === 'keyring' ? keyring(folder) : file(folder);
}

/** Picks where a new sign-in keeps its secrets: the keyring when it takes a test entry, the file otherwise. */
export async function chooseSecretStore(folder, env = process.env, platform = process.platform) {
  if (env.NOTICAS_SECRETS !== 'file' && platform === 'linux') {
    const store = keyring(folder);
    try {
      await store.set('check', 'ok');
      if (await store.get('check') === 'ok') {
        await store.remove('check');
        return store;
      }
    } catch { /* No keyring is running, as on a server. */ }
  }
  return file(folder);
}
