// The `noticas` command: reads its arguments, opens the workspace, runs the command and prints the result as JSON.
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  ImageQuotaError, createBackupFile, decryptImage, encryptImage, pendingReminders, readBackupFile, serializeBackup, workspaceImages,
} from '../../../packages/core/src/core.js';
import { CommandError, openWorkspace, savedAccount, serverConfig, signIn, signOut } from './account.js';
import { execute, usages } from './commands.js';
import { homeFolder, lockFolder, privateFolder, readJSON, writePrivateFile } from './files.js';
import { serve } from './mcp.js';
import { imageId, pick, records, shortIds } from './workspace.js';

const BACKUPS_KEPT = 20;
const OFFLINE = 'Noticas could not be reached.';
const LIMIT = 'To limit them to some categories, run `noticas scope` to see the categories and `noticas scope set <category>...` to choose.';
const CHANGE_LIMIT = 'Choose others with `noticas scope set <category>...`, or lift the limit with `noticas scope all`.';

const help = `Noticas from the command line. It signs in as one more of your devices and syncs the same encrypted workspace.

Account
  noticas login [--email <email>]     Sign in. The password is asked for, or read from standard input.
  noticas logout                      Sign out and remove the workspace, its key and the backups from this computer.
  noticas status                      Who is signed in, and whether the workspace is in sync.
  noticas scope                       Which categories these commands can see.
  noticas scope set <category>...     Limit them to some categories.
  noticas scope all                   Let them see every category again.

Workspace
${usages.map(usage => `  noticas ${usage}`).join('\n')}
  noticas image <id> [<image>] [--out <folder>]
                                      Save the images of a task or note as files and print where they are.
  noticas backup [<file>]             Save a backup file that Noticas can restore: a .zip with the pictures when there are images.
  noticas backup restore <file>       Replace the whole workspace with a backup.
  noticas batch                       Run several commands as one change. Standard input is a JSON array of commands,
                                      each an array of words: [["task","done","1a2b3c4d"],["task","delete","5e6f7a8b"]].
                                      "--as <name>" on an add names the new ID, and later commands use it as "@name".

  noticas mcp                         Serve these commands to an AI app over the Model Context Protocol.

Everything is named by its ID, shown by \`noticas show\`; the first characters are enough. Results are printed as JSON.
A backup of the workspace is kept on this computer before every change (the last ${BACKUPS_KEPT}).`;

// JSON with anything short kept on one line, so a list of tasks reads as one task per line.
function format(value, indent = '') {
  const inline = JSON.stringify(value);
  if (value === null || typeof value !== 'object' || inline.length + indent.length <= 110) return inline;
  const inner = `${indent}  `;
  const parts = Array.isArray(value) ? value.map(entry => format(entry, inner))
    : Object.entries(value).map(([name, entry]) => `${JSON.stringify(name)}: ${format(entry, inner)}`);
  const [open, close] = Array.isArray(value) ? '[]' : '{}';
  return `${open}\n${parts.map(part => inner + part).join(',\n')}\n${indent}${close}`;
}

const scopeFile = folder => join(folder, 'scope.json');
const readScope = folder => readJSON(scopeFile(folder))?.categories ?? null;
function writeScope(folder, categories) {
  if (categories) writePrivateFile(scopeFile(folder), JSON.stringify({ categories }));
  else rmSync(scopeFile(folder), { force: true });
}

function keepBackup(folder, workspace) {
  const backups = privateFolder(join(folder, 'backups'));
  writePrivateFile(join(backups, `${new Date().toISOString().replace(/[:.]/g, '-')}.json`), serializeBackup(workspace));
  for (const old of readdirSync(backups).filter(name => name.endsWith('.json')).sort().slice(0, -BACKUPS_KEPT)) rmSync(join(backups, old), { force: true });
}

const reminderSignature = workspace => JSON.stringify(pendingReminders(workspace).map(({ id, title, details, date, time }) => [id, title, details, date, time]));

async function readAll(stream) {
  let text = '';
  for await (const chunk of stream) text += chunk;
  return text;
}

// Asks on the terminal. A hidden answer is not echoed.
function ask(io, question, hidden = false) {
  const { stdin, stderr } = io;
  return new Promise((resolve, reject) => {
    let answer = '';
    stderr.write(question);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    const finish = (error) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off('data', read);
      stderr.write('\n');
      if (error) reject(error); else resolve(answer);
    };
    function read(chunk) {
      for (const character of chunk) {
        if (character === '\r' || character === '\n') return finish();
        if (character === '\u0003' || character === '\u0004') return finish(new CommandError('Cancelled.'));
        if (character === '\u007f' || character === '\b') {
          if (answer && !hidden) stderr.write('\b \b');
          answer = [...answer].slice(0, -1).join('');
        } else if (character >= ' ') {
          answer += character;
          if (!hidden) stderr.write(character);
        }
      }
    }
    stdin.on('data', read);
  });
}

async function login(folder, argv, io) {
  const { values } = parseArgs({ args: argv, options: { email: { type: 'string' } } });
  let { email } = values, password;
  if (io.stdin.isTTY) {
    email ??= await ask(io, 'Email: ');
    password = await ask(io, 'Password: ', true);
  } else {
    if (!email) throw new CommandError('Give the account with --email when the password comes from standard input.');
    password = (await readAll(io.stdin)).split(/\r?\n/, 1)[0];
  }
  const account = await signIn(folder, { email, password }, io);
  return {
    signedIn: account.email, keyKeptIn: account.secrets === 'keyring' ? 'the desktop keyring' : join(folder, 'secrets.json'),
    // Signing in is the one moment everyone passes through, so the choice is offered here.
    canSee: `Commands and AI agents on this computer can now read and change your whole workspace. ${LIMIT}`,
  };
}

async function status(folder, io) {
  const account = savedAccount(folder);
  if (!account) return { signedIn: false, folder };
  const result = { signedIn: account.email, server: account.supabaseUrl, folder, keyKeptIn: account.secrets === 'keyring' ? 'the desktop keyring' : 'a file in the folder' };
  try {
    const workspace = await openWorkspace(folder, io);
    result.sync = workspace.state === 'synced' ? 'In sync' : `${OFFLINE} Using the copy saved on this computer.`;
    const scope = readScope(folder);
    result.canSee = scope
      ? `Only these categories: ${workspace.workspace.categories.filter(category => scope.includes(category.id)).map(category => category.name).join(', ') || 'none that still exist'}. ${CHANGE_LIMIT}`
      : `The whole workspace. ${LIMIT}`;
    if (workspace.sharedLists) {
      result.sharedLists = `${workspace.sharedLists === 1 ? 'One list you share with other people is' : `${workspace.sharedLists} lists you share with other people are`} kept in sync here. Commands and AI agents don’t show or change shared lists.`;
    }
    await workspace.close();
  } catch (error) {
    if (!(error instanceof CommandError)) throw error;
    result.sync = error.message;
  }
  return result;
}

// Saves a changed workspace, keeping a backup of the one it replaces.
async function commit(folder, workspace, before, after, output, options) {
  if (workspace.state !== 'synced') throw new CommandError(`${OFFLINE} Nothing was changed.`);
  keepBackup(folder, before);
  const saved = await workspace.save(after, options);
  if (saved === 'conflict') {
    throw new CommandError('The workspace was changed on another device at the same moment, in a way that could not be combined. Nothing was changed here. Run the command again.');
  }
  const notes = [];
  if (saved === 'offline') notes.push(`${OFFLINE} The change is saved on this computer and uploads with the next command.`);
  else if (reminderSignature(before) !== reminderSignature(workspace.workspace) && !await workspace.publishReminders()) {
    notes.push('The reminder times could not be sent to the server. They are sent again when Noticas is next opened on a device.');
  }
  return notes.length && output && typeof output === 'object' && !Array.isArray(output) ? { ...output, sync: notes.join(' ') } : output;
}

async function withWorkspace(folder, io, run) {
  const workspace = await openWorkspace(folder, io);
  try {
    if (!workspace.hasWorkspace) throw new CommandError(`${OFFLINE} The workspace has not been downloaded to this computer yet.`);
    if (workspace.state !== 'synced') io.stderr.write(`noticas: ${OFFLINE} This is the copy saved on this computer.\n`);
    return await run(workspace);
  } finally {
    await workspace.close();
  }
}

function scopeCommand(folder, argv, io) {
  const [action, ...references] = argv;
  return withWorkspace(folder, io, async workspace => {
    const { categories } = workspace.workspace;
    if (action === 'all' && !references.length) writeScope(folder, null);
    else if (action === 'set' && references.length) {
      writeScope(folder, [...new Set(references.map(reference => pick(categories.map(category => ({ id: category.id })), reference, 'category').id))]);
    } else if (action !== undefined) throw new CommandError('Usage: noticas scope [set <category>... | all]');
    const scope = readScope(folder);
    const id = shortIds(workspace.workspace);
    const describe = category => ({ id: id(category.id), name: category.name });
    // The other categories are named too, so that the person can choose them without lifting the limit first.
    return scope ? { limitedTo: categories.filter(category => scope.includes(category.id)).map(describe), otherCategories: categories.filter(category => !scope.includes(category.id)).map(describe), how: CHANGE_LIMIT }
      : { limitedTo: null, categories: categories.map(describe), how: LIMIT };
  });
}

function backupCommand(folder, argv, io) {
  const restoring = argv[0] === 'restore';
  if (argv.length > (restoring ? 2 : 1) || (restoring && argv.length < 2)) throw new CommandError('Usage: noticas backup [<file>] | noticas backup restore <file>');
  return withWorkspace(folder, io, async workspace => {
    // A backup is the whole workspace, which a limited CLI may not read or replace.
    if (readScope(folder)) throw new CommandError('Backups hold every category. Run `noticas scope all` first.');
    if (!restoring) {
      // With images, the backup is a .zip that holds the pictures too, downloaded and decrypted here.
      const backup = await createBackupFile(workspace.workspace, async image => {
        if (workspace.state !== 'synced') return null;
        const encrypted = await workspace.images.download(image.id);
        return encrypted ? decryptImage(image, encrypted) : null;
      });
      const file = resolve(argv[0] ?? `noticas-backup-${new Date().toISOString().slice(0, 10)}.${backup.zip ? 'zip' : 'json'}`);
      writeFileSync(file, backup.bytes, { mode: 0o600 });
      if (!backup.zip) return { saved: file };
      return { saved: file, images: backup.images, ...(backup.missing ? { missing: backup.missing, note: 'Some images could not be downloaded and are not in this backup.' } : {}) };
    }
    let restored;
    try { restored = await readBackupFile(new Uint8Array(readFileSync(resolve(argv[1])))); }
    catch (error) { throw new CommandError(error.code === 'ENOENT' ? `There is no file at ${resolve(argv[1])}.` : error.message); }
    // The pictures the server lacks go up first, so the restored workspace never refers to one that isn't there.
    let uploaded = 0;
    if (restored.pictures.size) {
      if (workspace.state !== 'synced') throw new CommandError(`${OFFLINE} Nothing was changed.`);
      const onServer = new Set((await workspace.images.list()).map(file => file.id));
      const images = workspaceImages(restored.workspace);
      for (const [id, read] of restored.pictures) {
        if (onServer.has(id)) continue;
        try { await workspace.images.upload(id, await encryptImage(images.get(id), await read())); }
        catch (error) {
          if (error instanceof ImageQuotaError) throw new CommandError('Image storage is full. Nothing was restored.');
          throw error;
        }
        uploaded += 1;
      }
    }
    const result = restored.pictures.size ? { restored: true, images: restored.pictures.size, uploaded } : { restored: true };
    return commit(folder, workspace, workspace.workspace, restored.workspace, result, { restoring: true });
  });
}

// The images of one task or note, downloaded and decrypted. They are kept only on the server, not in the workspace.
async function downloadImages(workspace, images) {
  if (workspace.state !== 'synced') throw new CommandError(`${OFFLINE} The images are kept on the server.`);
  const found = await Promise.all(images.map(async image => {
    const file = await workspace.images.download(image.id);
    return file && { image, bytes: await decryptImage(image, file) };
  }));
  const missing = found.filter(entry => !entry).length;
  return { found: found.filter(Boolean), ...(missing && { missing, note: `${missing === 1 ? 'One image is' : `${missing} images are`} not on the server yet. They upload when Noticas is next opened on the device they were added on.` }) };
}

const itemRecord = (state, scope, reference) => pick(records(state, scope).filter(record => record.kind === 'task'), reference, 'task or note');

function imageCommand(folder, argv, io) {
  const { values, positionals } = parseArgs({ args: argv, options: { out: { type: 'string' } }, allowPositionals: true });
  if (!positionals.length || positionals.length > 2) throw new CommandError('Usage: noticas image <task or note> [<image>] [--out <folder>]');
  return withWorkspace(folder, io, async workspace => {
    const record = itemRecord(workspace.workspace, readScope(folder), positionals[0]);
    const images = record.task.images ?? [];
    if (!images.length) throw new CommandError('That task or note has no images.');
    const chosen = positionals[1] ? [pick(images, positionals[1], 'image of that task or note')] : images;
    const { found, ...rest } = await downloadImages(workspace, chosen);
    // A folder of its own, which only this user can open, unless one was chosen.
    const out = values.out ? privateFolder(resolve(values.out)) : mkdtempSync(join(tmpdir(), 'noticas-images-'));
    const name = shortIds(workspace.workspace)(record.task.id);
    const saved = found.map(({ image, bytes }) => {
      const file = join(out, `${name}-${imageId(image)}.jpg`);
      writeFileSync(file, bytes, { mode: 0o600 });
      return { id: imageId(image), file, width: image.width, height: image.height };
    });
    return { saved, ...rest };
  });
}

// `show` of one task or note, with its images for an AI app to look at. Any other `show` is as in a terminal.
function showWithImages(folder, io, reference) {
  return withWorkspace(folder, io, async workspace => {
    const scope = readScope(folder);
    const { output } = execute(workspace.workspace, ['show', '--', reference], { scope: scope && [...scope] });
    // Only a task or note is shown with the list it is in.
    const images = output.list ? itemRecord(workspace.workspace, scope, reference).task.images ?? [] : [];
    if (!images.length) return { output, pictures: [] };
    try {
      const { found, ...rest } = await downloadImages(workspace, images);
      return { output: { ...output, ...rest }, pictures: found };
    } catch (error) {
      if (!(error instanceof CommandError)) throw error;
      return { output: { ...output, note: error.message }, pictures: [] };
    }
  });
}

function workspaceCommands(folder, lines, io, batch) {
  return withWorkspace(folder, io, async workspace => {
    const before = workspace.workspace;
    const savedScope = readScope(folder);
    const context = { scope: savedScope && [...savedScope], names: new Map() };
    let state = before;
    const outputs = [];
    lines.forEach((line, index) => {
      try {
        const result = execute(state, line, context);
        state = result.state;
        outputs.push(result.output);
      } catch (error) {
        if (batch && error instanceof CommandError) throw new CommandError(`Command ${index + 1} (${line.join(' ')}): ${error.message} Nothing was changed.`);
        throw error;
      }
    });
    const output = batch ? outputs : outputs[0];
    if (state === before) return output;
    const result = await commit(folder, workspace, before, state, batch ? { results: outputs } : output);
    if (context.scope && context.scope.length !== savedScope.length) writeScope(folder, context.scope);
    return result;
  });
}

async function batchCommand(folder, io) {
  let lines;
  try { lines = JSON.parse(await readAll(io.stdin)); } catch { lines = null; }
  if (!Array.isArray(lines) || !lines.length || !lines.every(line => Array.isArray(line) && line.length && line.every(word => typeof word === 'string'))) {
    throw new CommandError('Standard input must be a JSON array of commands, each an array of words, such as [["task","done","1a2b3c4d"]].');
  }
  return workspaceCommands(folder, lines, io, true);
}

// Serves AI apps. Each request takes the folder for itself, as a command typed in a terminal does, so the two can
// be used side by side.
async function mcpCommand(io) {
  const folder = privateFolder(homeFolder(io.env));
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  await serve({
    input: io.stdin, output: io.stdout, version,
    async run(lines, batch, { images } = {}) {
      let notice = '';
      let release;
      try {
        release = await lockFolder(folder);
        const quiet = { ...io, stderr: { write: text => { notice += text; } } };
        const { output, pictures = [] } = images ? await showWithImages(folder, quiet, images) : { output: await workspaceCommands(folder, lines, quiet, batch) };
        return {
          text: [notice.trim(), format(output)].filter(Boolean).join('\n'), failed: false,
          images: pictures.map(({ bytes }) => ({ data: Buffer.from(bytes).toString('base64'), mimeType: 'image/jpeg' })),
        };
      } finally {
        release?.();
      }
    },
  });
}

/**
 * Runs one `noticas` command line.
 * @param {string[]} argv
 * @param {{ stdin?: any, stdout?: any, stderr?: any, env?: NodeJS.ProcessEnv, connect?: any }} [io] tests pass their own
 * @returns {Promise<number>} the exit code
 */
export async function main(argv, io = {}) {
  io = { stdin: process.stdin, stdout: process.stdout, stderr: process.stderr, env: process.env, ...io };
  const print = value => io.stdout.write(`${typeof value === 'string' ? value : format(value)}\n`);
  const [command, ...rest] = argv;
  if (!command || command === 'help' || command === '--help' || command === '-h') {
    print(help);
    return 0;
  }
  if (command === 'mcp' && !rest.length) {
    await mcpCommand(io);
    return 0;
  }
  let release;
  try {
    const folder = privateFolder(homeFolder(io.env));
    serverConfig(io.env);
    release = await lockFolder(folder);
    if (command === 'login') print(await login(folder, rest, io));
    else if (command === 'logout') print({ signedOut: await signOut(folder, io) });
    else if (command === 'status') print(await status(folder, io));
    else if (command === 'scope') print(await scopeCommand(folder, rest, io));
    else if (command === 'backup') print(await backupCommand(folder, rest, io));
    else if (command === 'image') print(await imageCommand(folder, rest, io));
    else if (command === 'batch') print(await batchCommand(folder, io));
    else if (command === 'sync' && !rest.length) print(await withWorkspace(folder, io, async workspace => ({ sync: workspace.state === 'synced' ? 'In sync' : OFFLINE })));
    else print(await workspaceCommands(folder, [argv], io, false));
    return 0;
  } catch (error) {
    if (!(error instanceof CommandError) && !error?.code?.startsWith?.('ERR_PARSE_ARGS')) throw error;
    io.stderr.write(`noticas: ${error.message}\n`);
    return 1;
  } finally {
    release?.();
  }
}
