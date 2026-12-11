// Where the CLI keeps its copy of the workspace on this computer, and the lock that lets one command run at a time.
import { mkdirSync, openSync, closeSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { STARTER_IMAGE_FILE } from '../../../packages/core/src/starter-image.js';

/** The starter workspace's picture, which the command line ships with, as the apps do. */
export const starterImageBytes = () => new Uint8Array(readFileSync(new URL(`../../../packages/core/src/${STARTER_IMAGE_FILE}`, import.meta.url)));

/** The CLI's folder. `NOTICAS_HOME` moves it, for a second account or a test. */
export function homeFolder(env = process.env, platform = process.platform) {
  if (env.NOTICAS_HOME) return env.NOTICAS_HOME;
  if (platform === 'win32') return join(env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'Noticas CLI');
  if (platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'Noticas CLI');
  return join(env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'noticas-cli');
}

// Everything here is the person's own data, some of it readable as it is, so only they can open it.
export function privateFolder(path) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  return path;
}

/** Replaces a file in one step, so a command that is stopped half way never leaves a broken one. */
export function writePrivateFile(path, text) {
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, text, { mode: 0o600 });
  renameSync(temporary, path);
}

export function readFile(path) {
  try { return readFileSync(path, 'utf8'); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export function readJSON(path) {
  const text = readFile(path);
  return text === null ? null : JSON.parse(text);
}

/** The part of the browser's storage that sync uses, with one file per entry. */
export function fileStorage(folder) {
  privateFolder(folder);
  const path = name => join(folder, encodeURIComponent(name));
  return {
    getItem: name => readFile(path(name)),
    setItem(name, value) { writePrivateFile(path(name), value); },
    removeItem(name) { rmSync(path(name), { force: true }); },
    /** Removes every entry whose name starts with `prefix`. */
    removeMatching(prefix) {
      for (const file of readdirSync(folder)) {
        if (decodeURIComponent(file).startsWith(prefix)) rmSync(join(folder, file), { force: true });
      }
    },
  };
}

/**
 * The command line's record store (see core's record-store.js): one file for each record, for the containers
 * beside the workspace, such as shared lists. One command runs at a time, so a stamp only has to tell one saved
 * record from the next.
 * @returns {import('../../../packages/core/src/record-store.js').RecordStore}
 */
export function fileRecordStore(folder) {
  privateFolder(folder);
  const path = id => join(folder, `${encodeURIComponent(id)}.json`);
  return {
    async get(id) {
      const saved = readJSON(path(id));
      return saved ? { record: saved.record, stamp: saved.stamp } : null;
    },
    async put(id, record, expected) {
      if ((readJSON(path(id))?.stamp ?? null) !== expected) return false;
      const stamp = randomUUID();
      writePrivateFile(path(id), JSON.stringify({ stamp, record }));
      return stamp;
    },
    async remove(id) { rmSync(path(id), { force: true }); },
    async ids() {
      return readdirSync(folder).filter(file => file.endsWith('.json')).map(file => decodeURIComponent(file.slice(0, -5)));
    },
  };
}

const running = pid => {
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code === 'EPERM'; }
};

/**
 * Holds the folder for one command. Two commands at once would both read the same saved workspace and one would
 * overwrite the other's change. A lock left by a command that was killed is taken over.
 * @returns {Promise<() => void>} releases the lock
 */
export async function lockFolder(folder, { patience = 60_000 } = {}) {
  const path = join(privateFolder(folder), 'lock');
  const deadline = Date.now() + patience;
  for (;;) {
    try {
      const file = openSync(path, 'wx', 0o600);
      writeSync(file, String(process.pid));
      closeSync(file);
      let held = true;
      const release = () => {
        if (!held) return;
        held = false;
        process.off('exit', release);
        rmSync(path, { force: true });
      };
      process.once('exit', release);
      return release;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    const owner = Number(readFile(path));
    // An empty lock is one being written; it is given a moment before it counts as abandoned.
    if (owner ? !running(owner) : Date.now() > deadline - patience + 2000) {
      rmSync(path, { force: true });
      continue;
    }
    if (Date.now() > deadline) throw new Error('Another Noticas command is still running. Try again when it has finished.');
    await delay(100);
  }
}
