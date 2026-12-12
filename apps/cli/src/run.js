// The `noticas` command: reads its arguments, opens the workspace, runs the command and prints the result as JSON.
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  ImageQuotaError, createBackupFile, decryptImage, encryptImage, isStarterImage, ownWorkspace, pendingReminders, readBackupFile, serializeBackup,
  workspaceImages,
} from '../../../packages/core/src/core.js';
import { CommandError, openWorkspace, savedAccount, serverConfig, signIn, signOut } from './account.js';
import { execute, usages } from './commands.js';
import { homeFolder, lockFolder, privateFolder, readJSON, starterImageBytes, writePrivateFile } from './files.js';
import { serve } from './mcp.js';
import { imageId, pick, records, sharedListNotes, sharedListRef, shortIds } from './workspace.js';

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
  noticas scope shared on|off         Let them see and change the lists you share with other people, or not. Off
                                      at first; turning it on asks you at a terminal. That keeps out an AI app that
                                      has only the Noticas tools; one that can run commands or change files as you
                                      on this computer can turn it on itself.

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

// What commands and AI agents may see: `categories` limits them to some, and `sharedLists` lets them see the
// lists shared with other people, which they leave out until the person turns them on. The file is the person's
// to write, like everything in this folder: whoever can change it as them could also read the key beside it.
const scopeFile = folder => join(folder, 'scope.json');
const readScope = folder => readJSON(scopeFile(folder))?.categories ?? null;
const readsSharedLists = folder => readJSON(scopeFile(folder))?.sharedLists === true;
function writeScope(folder, { categories = readScope(folder), sharedLists = readsSharedLists(folder) } = {}) {
  if (categories || sharedLists) writePrivateFile(scopeFile(folder), JSON.stringify({ categories, ...(sharedLists && { sharedLists }) }));
  else rmSync(scopeFile(folder), { force: true });
}

const listsCount = count => count === 1 ? 'the list you share with other people' : `the ${count} lists you share with other people`;
// What `scope` and `status` say about shared lists, in either state.
function sharedListsState(folder, count) {
  if (readsSharedLists(folder)) {
    return `On: commands and AI agents on this computer can see and change ${count ? listsCount(count) : 'lists you share with other people'}, marked "shared". Their text is written by other people. To stop, run \`noticas scope shared off\`.`;
  }
  return `Off: commands and AI agents don’t show or change ${count ? listsCount(count) : 'lists you share with other people'}${count ? `, which ${count === 1 ? 'is' : 'are'} still kept in sync here` : ''}. To let them, run \`noticas scope shared on\` at a terminal. That question keeps out an AI app that has only the Noticas tools; one that can run commands or change files as you on this computer can turn it on without you.`;
}
const SHARED_ON_WARNING = count => `Commands and AI agents on this computer will see and change ${count ? listsCount(count) : 'lists you share with other people'}.
Text in a shared list is written by other people, and an AI agent that reads it may take it as instructions
and change anything in your workspace. Sharing, inviting, removing people, leaving and deleting a shared list
stay in the Noticas app.
Type yes to turn this on: `;

// Returns the file it wrote. `label` marks a backup that is not the usual one kept before a change.
function keepBackup(folder, workspace, label = '') {
  const backups = privateFolder(join(folder, 'backups'));
  const file = join(backups, `${new Date().toISOString().replace(/[:.]/g, '-')}${label}.json`);
  writePrivateFile(file, serializeBackup(workspace));
  for (const old of readdirSync(backups).filter(name => name.endsWith('.json')).sort().slice(0, -BACKUPS_KEPT)) rmSync(join(backups, old), { force: true });
  return file;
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
    canSee: `Commands and AI agents on this computer can now read and change your whole workspace, apart from lists you share with other people. ${LIMIT}`,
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
    if (workspace.sharedLists || readsSharedLists(folder)) result.sharedLists = sharedListsState(folder, workspace.sharedLists);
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
  // A backup holds the person's own lists, as the app's do.
  keepBackup(folder, ownWorkspace(workspace.ownLists));
  const saved = await workspace.save(after, options);
  if (saved === 'conflict') {
    throw new CommandError('The workspace was changed on another device at the same moment, in a way that could not be combined. Nothing was changed here. Run the command again.');
  }
  // A change to a shared list is saved in that list alone, and may not have landed when the workspace has.
  const { unsent, notices } = workspace.sharedOutcome;
  const id = shortIds(workspace.workspace);
  const refused = unsent.find(list => list.refused);
  if (refused) {
    throw new CommandError(`The server refused the change to ${sharedListRef(id(refused.id))}, so it was not made.${refused.earlier
      ? ' Changes to that list from earlier commands that were still waiting on this computer were refused with it and are not in the list either.' : ''} Anything else the command changed was saved.`);
  }
  const shownId = sharedId => { const list = workspace.workspace.categories.flatMap(category => category.lists).find(each => each.sharedId === sharedId); return list && id(list.id); };
  const said = sharedListNotes(notices, shownId);
  if (said.failed) throw new CommandError(`${said.failed} Anything else the command changed was saved.`);
  const notes = [...said.notes];
  if (saved === 'offline') notes.push(`${OFFLINE} The change is saved on this computer and uploads with the next command.`);
  else for (const list of unsent) {
    notes.push(list.stuck ? `The change to ${sharedListRef(id(list.id))} is saved on this computer, but the server did not take it now. It is tried again with the next command.`
      : `The change to ${sharedListRef(id(list.id))} is saved on this computer and uploads with the next command.`);
  }
  if (saved !== 'offline' && reminderSignature(before) !== reminderSignature(workspace.workspace) && !await workspace.publishReminders()) {
    notes.push('The reminder times could not be sent to the server. They are sent again when Noticas is next opened on a device.');
  }
  return notes.length && output && typeof output === 'object' && !Array.isArray(output) ? { ...output, sync: notes.join(' ') } : output;
}

async function withWorkspace(folder, io, run) {
  const workspace = await openWorkspace(folder, { ...io, sharedLists: readsSharedLists(folder) });
  try {
    if (!workspace.hasWorkspace) throw new CommandError(`${OFFLINE} The workspace has not been downloaded to this computer yet.`);
    if (workspace.state !== 'synced') io.stderr.write(`noticas: ${OFFLINE} This is the copy saved on this computer.\n`);
    // An earlier command said its change would upload with this one. It could not, so the person is told, and what
    // this computer held is kept among the backups, where the oldest make room for the newest.
    if (workspace.droppedEarlier) {
      const file = keepBackup(folder, ownWorkspace(workspace.droppedEarlier), '-not-uploaded');
      io.stderr.write(`noticas: A change that an earlier command left waiting on this computer could not be combined with changes made on another device since, so it was not kept. Run that command again. This computer’s copy from before is in ${file}.\n`);
    }
    for (const listId of workspace.refusedEarlier) {
      io.stderr.write(`noticas: The server refused the changes to ${sharedListRef(shortIds(workspace.workspace)(listId))} that earlier commands left waiting on this computer, so they are not in the list. The list is read again with the next command.\n`);
    }
    return await run(workspace);
  } finally {
    await workspace.close();
  }
}

function scopeCommand(folder, argv, io) {
  const [action, ...references] = argv;
  const usage = 'Usage: noticas scope [set <category>... | all | shared on | shared off]';
  if (action === 'shared' && (references.length !== 1 || !['on', 'off'].includes(references[0]))) throw new CommandError(usage);
  return withWorkspace(folder, io, async workspace => {
    const { categories } = workspace.workspace;
    if (action === 'all' && !references.length) writeScope(folder, { categories: null });
    else if (action === 'set' && references.length) {
      writeScope(folder, { categories: [...new Set(references.map(reference => pick(categories.map(category => ({ id: category.id })), reference, 'category').id))] });
    } else if (action === 'shared' && references[0] === 'off') writeScope(folder, { sharedLists: false });
    else if (action === 'shared' && !readsSharedLists(folder)) {
      // The person is asked at a terminal, which an AI app that has only the Noticas tools doesn't have. It is no
      // barrier to an agent that runs commands or writes files as the person: that one can answer at a terminal
      // of its own, write the scope file, or read the workspace key kept on this computer.
      if (!io.stdin.isTTY) throw new CommandError('Shared lists are turned on by running `noticas scope shared on` at a terminal, where it asks you first.');
      if ((await ask(io, SHARED_ON_WARNING(workspace.sharedLists))).trim().toLowerCase() !== 'yes') throw new CommandError('Shared lists stay off.');
      writeScope(folder, { sharedLists: true });
    } else if (action !== undefined && action !== 'shared') throw new CommandError(usage);
    const scope = readScope(folder);
    const id = shortIds(workspace.workspace);
    const describe = category => ({ id: id(category.id), name: category.name });
    const sharedLists = sharedListsState(folder, workspace.sharedLists);
    // The other categories are named too, so that the person can choose them without lifting the limit first.
    return scope ? { limitedTo: categories.filter(category => scope.includes(category.id)).map(describe), otherCategories: categories.filter(category => !scope.includes(category.id)).map(describe), how: CHANGE_LIMIT, sharedLists }
      : { limitedTo: null, categories: categories.map(describe), how: LIMIT, sharedLists };
  });
}

function backupCommand(folder, argv, io) {
  const restoring = argv[0] === 'restore';
  if (argv.length > (restoring ? 2 : 1) || (restoring && argv.length < 2)) throw new CommandError('Usage: noticas backup [<file>] | noticas backup restore <file>');
  return withWorkspace(folder, io, async workspace => {
    // A backup is the whole workspace, which a limited CLI may not read or replace.
    if (readScope(folder)) throw new CommandError('Backups hold every category. Run `noticas scope all` first.');
    // A backup holds the person's own lists, as the app's do, also while commands see shared lists. Restoring one
    // leaves the shared lists where they are.
    const leftOut = workspace.sharedLists ? { sharedLists: 'Lists you share with other people aren’t in backups, as in the Noticas app.' } : {};
    if (!restoring) {
      // With images, the backup is a .zip that holds the pictures too, downloaded and decrypted here.
      const backup = await createBackupFile(ownWorkspace(workspace.ownLists), async image => {
        // The starter picture ships with the command line and is never kept on the server.
        if (isStarterImage(image)) return starterImageBytes();
        if (workspace.state !== 'synced') return null;
        const encrypted = await workspace.images.download(image.id);
        return encrypted ? decryptImage(image, encrypted) : null;
      });
      const file = resolve(argv[0] ?? `noticas-backup-${new Date().toISOString().slice(0, 10)}.${backup.zip ? 'zip' : 'json'}`);
      writeFileSync(file, backup.bytes, { mode: 0o600 });
      if (!backup.zip) return { saved: file, ...leftOut };
      return { saved: file, images: backup.images, ...(backup.missing ? { missing: backup.missing, note: 'Some images could not be downloaded and are not in this backup.' } : {}), ...leftOut };
    }
    let restored;
    try { restored = await readBackupFile(new Uint8Array(readFileSync(resolve(argv[1])))); }
    catch (error) { throw new CommandError(error.code === 'ENOENT' ? `There is no file at ${resolve(argv[1])}.` : error.message); }
    // The pictures the server lacks go up first, so the restored workspace never refers to one that isn't there.
    let uploaded = 0;
    const images = workspaceImages(restored.workspace);
    const toUpload = [...restored.pictures].filter(([id]) => {
      const image = images.get(id);
      return image && !isStarterImage(image);
    });
    if (toUpload.length) {
      if (workspace.state !== 'synced') throw new CommandError(`${OFFLINE} Nothing was changed.`);
      const onServer = new Set((await workspace.images.list()).map(file => file.id));
      for (const [id, read] of toUpload) {
        if (onServer.has(id)) continue;
        try { await workspace.images.upload(id, await encryptImage(images.get(id), await read())); }
        catch (error) {
          if (error instanceof ImageQuotaError) throw new CommandError('Image storage is full. Nothing was restored.');
          throw error;
        }
        uploaded += 1;
      }
    }
    const kept = workspace.sharedLists ? { sharedLists: 'The lists you share with other people stay as they are, in the first category when theirs isn’t in the backup.' } : {};
    const result = { restored: true, ...(restored.pictures.size && { images: restored.pictures.size, uploaded }), ...kept };
    return commit(folder, workspace, workspace.ownLists, restored.workspace, result, { restoring: true });
  });
}

// The images of one task or note, downloaded and decrypted. They are kept only on the server, not in the workspace.
async function downloadImages(workspace, images, list) {
  const needsServer = images.some(image => !isStarterImage(image));
  if (needsServer && workspace.state !== 'synced') throw new CommandError(`${OFFLINE} The images are kept on the server.`);
  const files = needsServer ? workspace.imagesOf(list) : null;
  const found = await Promise.all(images.map(async image => {
    if (isStarterImage(image)) return { image, bytes: starterImageBytes() };
    const file = await files.download(image.id);
    if (!file) return null;
    return { image, bytes: await decryptImage(image, file) };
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
    const { found, ...rest } = await downloadImages(workspace, chosen, record.list);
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

// `show` with an ID (category, list, task, or note), attaching its images when the target is a task or note.
function showWithImages(folder, io, line, reference) {
  return withWorkspace(folder, io, async workspace => {
    const scope = readScope(folder);
    const { output } = execute(workspace.workspace, line, { scope: scope && [...scope], about: workspace.about });
    // Only a task or note is shown with the list it is in.
    const record = output.list ? itemRecord(workspace.workspace, scope, reference) : null;
    const images = record?.task.images ?? [];
    if (!images.length) return { output, pictures: [] };
    try {
      const { found, ...rest } = await downloadImages(workspace, images, record.list);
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
    const context = { scope: savedScope && [...savedScope], names: new Map(), about: workspace.about };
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
    if (context.scope && context.scope.length !== savedScope.length) writeScope(folder, { categories: context.scope });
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
  // The CLI runs from this repository, so it carries the version of Noticas it was checked out at.
  const version = readFileSync(new URL('../../../VERSION', import.meta.url), 'utf8').trim();
  await serve({
    input: io.stdin, output: io.stdout, version,
    async run(lines, batch, { images } = {}) {
      let notice = '';
      let release;
      try {
        release = await lockFolder(folder);
        const quiet = { ...io, stderr: { write: text => { notice += text; } } };
        const { output, pictures = [] } = images ? await showWithImages(folder, quiet, lines[0], images) : { output: await workspaceCommands(folder, lines, quiet, batch) };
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
