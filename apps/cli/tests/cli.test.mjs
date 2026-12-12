import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { createAccountCredentials } from '../../../packages/board/src/account-keys.js';
import { createBackupFile, newImage, parseBackup, readBackupFile } from '../../../packages/core/src/core.js';
import { withoutLessons } from '../../../packages/board/tests/fixtures.mjs';
import { lockFolder } from '../src/files.js';
import { main } from '../src/run.js';

const email = 'someone@noticas.test';
const password = 'a long enough password';

// A stand-in for the server: one account, its encrypted workspace row and the reminder schedules it was sent.
async function server() {
  const credentials = await createAccountCredentials(email, password);
  const user = { id: '223db623-5da8-4fa6-ad77-7e98cbc98e07', email, user_metadata: credentials.data };
  const cloud = { row: null, offline: false, schedules: [], beforeUpdate: null, files: new Map() };
  const reach = () => { if (cloud.offline) throw new TypeError('fetch failed'); };

  function query(operation, values) {
    const filters = {};
    const builder = {
      eq(column, value) { filters[column] = value; return builder; },
      select: () => builder,
      async maybeSingle() {
        reach();
        if (operation === 'update' && cloud.beforeUpdate) {
          const hook = cloud.beforeUpdate;
          cloud.beforeUpdate = null;
          await hook();
        }
        const matches = cloud.row && Object.entries(filters).every(([column, value]) => cloud.row[column] === value);
        if (operation === 'insert') {
          if (cloud.row) return { data: null, error: { code: '23505' } };
          cloud.row = { ...values };
        } else if (!matches) return { data: null, error: null };
        else if (operation === 'update') Object.assign(cloud.row, values);
        return { data: { ...cloud.row }, error: null };
      },
    };
    return builder;
  }

  cloud.connect = async (_server, storage) => ({
    auth: {
      async signInWithPassword(attempt) {
        reach();
        if (attempt.email !== email || attempt.password !== credentials.password) return { data: {}, error: { status: 400, code: 'invalid_credentials' } };
        return { data: { user, session: { access_token: 'token', user } }, error: null };
      },
      async setSession(session) {
        await storage.setItem('session', JSON.stringify(session));
        return { data: { user: session.user }, error: null };
      },
      async getSession() { return { data: { session: JSON.parse(await storage.getItem('session') ?? 'null') }, error: null }; },
      async signOut() { await storage.removeItem('session'); return { error: null }; },
    },
    from: () => ({ select: () => query('select'), insert: values => query('insert', values), update: values => query('update', values) }),
    // The image bucket: encrypted files by path.
    storage: {
      from: () => ({
        async upload(path, blob) { reach(); cloud.files.set(path, new Uint8Array(await blob.arrayBuffer())); return { error: null }; },
        async download(path) {
          reach();
          const file = cloud.files.get(path);
          return file ? { data: new Blob([file]), error: null } : { data: null, error: { statusCode: '404', message: 'Object not found' } };
        },
        async list(folder) {
          reach();
          const names = [...cloud.files.keys()].filter(path => path.startsWith(`${folder}/`)).map(path => path.slice(folder.length + 1));
          return { data: names.map(name => ({ name, created_at: new Date().toISOString() })), error: null };
        },
      }),
    },
    async rpc(name, parameters) {
      reach();
      cloud.schedules.push({ name, ...parameters });
      return { data: true, error: null };
    },
  });
  return cloud;
}

// One computer with the CLI on it.
function device(t, cloud) {
  const folder = mkdtempSync(join(tmpdir(), 'noticas-cli-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  async function run(argv, input = '') {
    let out = '', err = '';
    const stdin = Readable.from([input]);
    const code = await main(argv, {
      stdin, stdout: { write: text => { out += text; } }, stderr: { write: text => { err += text; } },
      env: { NOTICAS_HOME: folder, NOTICAS_SECRETS: 'file' }, connect: cloud.connect,
    });
    // The MCP server prints one message per line instead of one result.
    let json = null;
    try { json = out && code === 0 ? JSON.parse(out) : null; } catch { /* Read `out` instead. */ }
    return { code, err, out, json };
  }
  return { folder, run, login: () => run(['login', '--email', email], `${password}\n`) };
}

// These tests use Shopping List, leaving out the items a new account starts with.
const taskTitles = shown => withoutLessons(shown.tasks).map(task => task.title);

test('signing in downloads the workspace, and a change reaches another device', async t => {
  const cloud = await server();
  const first = device(t, cloud), second = device(t, cloud);
  assert.match((await first.run(['show'])).err, /not signed in/);
  const signedIn = (await first.login()).json;
  assert.equal(signedIn.signedIn, email);
  // Signing in says what agents can now reach and how to narrow it.
  assert.match(signedIn.canSee, /whole workspace.*noticas scope set/);
  // A new account starts with the same categories as in the app.
  const { categories } = (await first.run(['show'])).json;
  assert.deepEqual(categories.map(category => category.name), ['Personal', 'Work', 'Trip']);
  const list = categories[0].lists[1].id;
  assert.equal((await first.run(['task', 'add', list, 'Buy milk', '--details', 'Two litres'])).code, 0);

  await second.login();
  const shown = (await second.run(['show', list])).json;
  const [added] = withoutLessons(shown.tasks);
  assert.deepEqual(withoutLessons(shown.tasks), [{ id: added.id, title: 'Buy milk', details: 'Two litres' }]);
  assert.equal((await second.run(['status'])).json.sync, 'In sync');
  // What is kept on the computer is for this user only.
  assert.equal(statSync(join(first.folder, 'secrets.json')).mode & 0o077, 0);
});

test('a wrong password is refused and nothing is kept', async t => {
  const cloud = await server();
  const computer = device(t, cloud);
  const result = await computer.run(['login', '--email', email], 'not the password\n');
  assert.equal(result.code, 1);
  assert.match(result.err, /email or password is not right/);
  assert.equal(existsSync(join(computer.folder, 'account.json')), false);
});

test('changes from two devices are combined', async t => {
  const cloud = await server();
  const first = device(t, cloud), second = device(t, cloud);
  await first.login();
  await second.login();
  const list = (await first.run(['show'])).json.categories[0].lists[1].id;
  // The second device uploads while the first is in the middle of its own upload.
  cloud.beforeUpdate = async () => { assert.equal((await second.run(['task', 'add', list, 'From the second'])).code, 0); };
  assert.equal((await first.run(['task', 'add', list, 'From the first'])).code, 0);
  assert.deepEqual(taskTitles((await second.run(['show', list])).json).sort(), ['From the first', 'From the second']);
});

test('a change that cannot be combined with another device’s is dropped whole and says so', async t => {
  const cloud = await server();
  const first = device(t, cloud), second = device(t, cloud);
  await first.login();
  await second.login();
  const list = (await first.run(['show'])).json.categories[0].lists[1].id;
  const task = (await first.run(['task', 'add', list, 'Original'])).json.id;
  cloud.beforeUpdate = async () => { await second.run(['task', 'edit', task, '--title', 'The second device’s title']); };
  const result = await first.run(['task', 'edit', task, '--title', 'The first device’s title']);
  assert.equal(result.code, 1);
  assert.match(result.err, /Nothing was changed here\. Run the command again/);
  assert.equal((await first.run(['show', task])).json.title, 'The second device’s title');
  // Nothing is left waiting to upload, so the next command works.
  assert.equal((await first.run(['task', 'edit', task, '--title', 'Agreed'])).code, 0);
  assert.equal((await second.run(['show', task])).json.title, 'Agreed');
});

test('a change left waiting that can no longer be combined is dropped by the next command, which says so and keeps a copy', async t => {
  const cloud = await server();
  const first = device(t, cloud), second = device(t, cloud);
  await first.login();
  await second.login();
  const list = (await first.run(['show'])).json.categories[0].lists[1].id;
  const task = (await first.run(['task', 'add', list, 'Original'])).json.id;
  // The connection drops as the first device uploads, so its change waits on that computer.
  cloud.beforeUpdate = async () => { cloud.offline = true; throw new TypeError('fetch failed'); };
  const waiting = await first.run(['task', 'edit', task, '--title', 'The first device’s title']);
  assert.equal(waiting.code, 0);
  assert.match(waiting.out + waiting.err, /uploads with the next command/);
  cloud.offline = false;
  await second.run(['task', 'edit', task, '--title', 'The second device’s title']);
  const before = readdirSync(join(first.folder, 'backups'));
  const shown = await first.run(['show', task]);
  assert.equal(shown.code, 0);
  assert.equal(shown.json.title, 'The second device’s title');
  assert.match(shown.err, /earlier command left waiting on this computer could not be combined .* was not kept\. Run that command again/);
  const [copy] = readdirSync(join(first.folder, 'backups')).filter(name => !before.includes(name));
  assert.match(copy, /-not-uploaded\.json$/);
  assert.ok(shown.err.includes(join(first.folder, 'backups', copy)));
  assert.match(readFileSync(join(first.folder, 'backups', copy), 'utf8'), /The first device’s title/);
  // It is said once: nothing is left waiting, and the next command works.
  assert.equal((await first.run(['show', task])).err, '');
  assert.equal((await first.run(['task', 'edit', task, '--title', 'Agreed'])).code, 0);
  assert.equal((await second.run(['show', task])).json.title, 'Agreed');
});

test('offline, the saved copy can be read but not changed', async t => {
  const cloud = await server();
  const computer = device(t, cloud);
  await computer.login();
  const list = (await computer.run(['show'])).json.categories[0].lists[1].id;
  await computer.run(['task', 'add', list, 'Saved earlier']);
  cloud.offline = true;
  const shown = await computer.run(['show', list]);
  assert.equal(shown.code, 0);
  assert.deepEqual(taskTitles(shown.json), ['Saved earlier']);
  assert.match(shown.err, /could not be reached\. This is the copy saved on this computer/);
  const change = await computer.run(['task', 'add', list, 'While offline']);
  assert.equal(change.code, 1);
  assert.match(change.err, /Nothing was changed/);
  cloud.offline = false;
  assert.deepEqual(taskTitles((await computer.run(['show', list])).json), ['Saved earlier']);
});

test('a batch is one change, and none of it lands when a command fails', async t => {
  const cloud = await server();
  const computer = device(t, cloud);
  await computer.login();
  const list = (await computer.run(['show'])).json.categories[0].lists[1].id;
  const failed = await computer.run(['batch'], JSON.stringify([['task', 'add', list, 'One'], ['task', 'done', 'missing']]));
  assert.equal(failed.code, 1);
  assert.match(failed.err, /Command 2 \(task done missing\).*Nothing was changed/);
  assert.deepEqual(taskTitles((await computer.run(['show', list])).json), []);

  const revision = cloud.row.revision;
  const done = await computer.run(['batch'], JSON.stringify([['task', 'add', list, 'Parent', '--as', 'parent'], ['task', 'add', '--subtask-of', '@parent', 'Child']]));
  assert.equal(done.json.results.length, 2);
  const [parent] = (await computer.run(['show', list])).json.tasks;
  assert.deepEqual(parent.subtasks.map(subtask => subtask.title), ['Child']);
  assert.notEqual(cloud.row.revision, revision);
  assert.equal((await computer.run(['batch'], 'not json')).code, 1);
});

test('a backup is kept before each change, and signing out removes everything', async t => {
  const cloud = await server();
  const computer = device(t, cloud);
  await computer.login();
  const list = (await computer.run(['show'])).json.categories[0].lists[1].id;
  await computer.run(['task', 'add', list, 'First']);
  await computer.run(['task', 'add', list, 'Second']);
  // Reading changes nothing, so it keeps no backup.
  await computer.run(['show']);
  const backups = readdirSync(join(computer.folder, 'backups')).sort();
  assert.equal(backups.length, 2);
  const before = parseBackup(readFileSync(join(computer.folder, 'backups', backups[1]), 'utf8'));
  assert.deepEqual(withoutLessons(before.categories[0].lists[1].tasks).map(task => task.title), ['First']);

  assert.deepEqual((await computer.run(['logout'])).json, { signedOut: true });
  assert.deepEqual(readdirSync(computer.folder), []);
  assert.match((await computer.run(['show'])).err, /not signed in/);
});

test('a backup file restores the whole workspace', async t => {
  const cloud = await server();
  const computer = device(t, cloud);
  await computer.login();
  const list = (await computer.run(['show'])).json.categories[0].lists[1].id;
  await computer.run(['task', 'add', list, 'Kept']);
  const file = join(computer.folder, 'export.zip');
  // The starter picture ships with the command line, so it is in the backup and never uploaded to the server.
  assert.deepEqual((await computer.run(['backup', file])).json, { saved: file, images: 1 });
  await computer.run(['list', 'delete', list]);
  // Restoring keeps the starter picture local-only and uploads nothing to the server.
  assert.deepEqual((await computer.run(['backup', 'restore', file])).json, { restored: true, images: 1, uploaded: 0 });
  assert.equal(cloud.files.size, 0);
  assert.deepEqual(taskTitles((await computer.run(['show', list])).json), ['Kept']);
  writeFileSync(file, '{}');
  assert.match((await computer.run(['backup', 'restore', file])).err, /Choose a backup exported from Noticas/);
});

test('the server is told when reminders are due after a change to them', async t => {
  const cloud = await server();
  const computer = device(t, cloud);
  await computer.login();
  const list = (await computer.run(['show'])).json.categories[0].lists[1].id;
  const task = (await computer.run(['task', 'add', list, 'No reminder'])).json.id;
  assert.equal(cloud.schedules.length, 0);
  await computer.run(['task', 'remind', task, '2999-01-01', '09:00']);
  assert.equal(cloud.schedules.length, 1);
  const [schedule] = cloud.schedules;
  assert.equal(schedule.name, 'noticas_replace_reminder_schedule');
  assert.equal(schedule.p_revision, cloud.row.revision);
  assert.equal(schedule.p_reminders.length, 1);
  assert.equal(schedule.p_reminders[0].due, new Date(2999, 0, 1, 9).getTime());
  // The text is encrypted for the server.
  assert.doesNotMatch(JSON.stringify(schedule.p_reminders), /No reminder/);
});

test('limiting the CLI to a category hides the others until it is lifted', async t => {
  const cloud = await server();
  const computer = device(t, cloud);
  await computer.login();
  const [personal, work] = (await computer.run(['show'])).json.categories;
  // Before any limit, status and scope both say that everything is in reach and how to change that.
  assert.match((await computer.run(['status'])).json.canSee, /^The whole workspace\. .*noticas scope set/);
  assert.match((await computer.run(['scope'])).json.how, /noticas scope set/);
  const limited = (await computer.run(['scope', 'set', work.id])).json;
  assert.deepEqual(limited.limitedTo, [{ id: work.id, name: 'Work' }]);
  assert.match(limited.how, /noticas scope all/);
  assert.deepEqual(limited.otherCategories.map(category => category.name), ['Personal', 'Trip']);
  assert.match((await computer.run(['status'])).json.canSee, /^Only these categories: Work\. .*noticas scope all/);
  assert.deepEqual((await computer.run(['show'])).json.categories.map(category => category.name), ['Work']);
  assert.equal((await computer.run(['show', personal.id])).code, 1);
  assert.match((await computer.run(['backup'])).err, /scope all/);
  // A category it adds is one it can see.
  await computer.run(['category', 'add', 'Travel']);
  assert.deepEqual((await computer.run(['show'])).json.categories.map(category => category.name), ['Work', 'Travel']);
  assert.equal((await computer.run(['scope', 'all'])).json.limitedTo, null);
  assert.equal((await computer.run(['show'])).json.categories.length, 4);
});

test('a second command waits for the first, and a lock left by a stopped command is taken over', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'noticas-cli-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const release = await lockFolder(folder);
  await assert.rejects(lockFolder(folder, { patience: 300 }), /Another Noticas command is still running/);
  release();
  // No process has this ID.
  writeFileSync(join(folder, 'lock'), '2147483646');
  (await lockFolder(folder, { patience: 300 }))();
});

// Gives a task two pictures the way a device would: through a backup restored with them.
async function addPictures(t, computer, taskId, pictures) {
  const plain = join(computer.folder, 'plain.zip');
  await computer.run(['backup', plain]);
  const { workspace } = await readBackupFile(new Uint8Array(readFileSync(plain)));
  const task = workspace.categories.flatMap(category => category.lists).flatMap(list => list.tasks).find(entry => entry.id.startsWith(taskId));
  task.images = pictures.map(() => newImage(640, 480));
  const bytes = new Map(task.images.map((image, index) => [image.id, pictures[index]]));
  const zip = join(computer.folder, 'with-images.zip');
  writeFileSync(zip, (await createBackupFile(workspace, async image => bytes.get(image.id))).bytes);
  assert.equal((await computer.run(['backup', 'restore', zip])).code, 0);
  return task.images;
}

test('the images of a task are listed with it and saved as files', async t => {
  const cloud = await server();
  const computer = device(t, cloud);
  await computer.login();
  const list = (await computer.run(['show'])).json.categories[0].lists[1].id;
  const task = (await computer.run(['task', 'add', list, 'See the screenshots'])).json.id;
  const pictures = [new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]), new Uint8Array([0xff, 0xd8, 0xff, 4, 5, 6])];
  const images = await addPictures(t, computer, task, pictures);

  // Among other items a task says how many images it has; on its own it lists them.
  assert.equal((await computer.run(['show', list])).json.tasks[0].images, 2);
  const shown = (await computer.run(['show', task])).json;
  assert.deepEqual(shown.images, images.map(image => ({ id: image.id.slice(0, 8), width: 640, height: 480 })));

  const out = join(computer.folder, 'pictures');
  const saved = (await computer.run(['image', task, '--out', out])).json.saved;
  assert.equal(saved.length, 2);
  assert.deepEqual(new Uint8Array(readFileSync(saved[1].file)), pictures[1]);
  assert.equal(statSync(saved[0].file).mode & 0o077, 0);
  // One image by its ID; without --out, a new folder of its own.
  const one = (await computer.run(['image', task, shown.images[0].id])).json.saved;
  t.after(() => rmSync(join(one[0].file, '..'), { recursive: true, force: true }));
  assert.deepEqual(new Uint8Array(readFileSync(one[0].file)), pictures[0]);

  // An image the server doesn't have yet is reported, not an error.
  cloud.files.delete([...cloud.files.keys()].find(path => path.endsWith(images[1].id)));
  const partial = (await computer.run(['image', task, '--out', out])).json;
  assert.equal(partial.saved.length, 1);
  assert.equal(partial.missing, 1);

  assert.match((await computer.run(['image', list])).err, /No task or note/);
  assert.match((await computer.run(['image', (await computer.run(['task', 'add', list, 'Plain'])).json.id])).err, /has no images/);
  cloud.offline = true;
  assert.match((await computer.run(['image', task])).err, /could not be reached/);
});

// Talks to `noticas mcp` the way an AI app does: one JSON-RPC message per line, answers read back in order.
async function mcp(computer, messages) {
  const { out } = await computer.run(['mcp'], messages.map(message => `${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`).join(''));
  return out.trim().split('\n').map(line => JSON.parse(line));
}
const call = (id, name, args = {}) => ({ id, method: 'tools/call', params: { name, arguments: args } });
const told = answer => JSON.parse(answer.result.content[0].text);

test('an AI app is offered the tools and can read and change the workspace through them', async t => {
  const cloud = await server();
  const computer = device(t, cloud);
  await computer.login();
  const [hello, listed, shown] = await mcp(computer, [
    { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } },
    { method: 'notifications/initialized' },
    { id: 2, method: 'tools/list' },
    call(3, 'show', { brief: true }),
  ]);
  assert.equal(hello.result.protocolVersion, '2025-06-18');
  assert.equal(hello.result.serverInfo.name, 'noticas');
  assert.deepEqual(listed.result.tools.map(tool => tool.name), ['show', 'search', 'trash', 'change']);
  assert.match(listed.result.tools[3].description, /task move <id>/);
  const list = told(shown).categories[0].lists[1].id;

  const [changed, found, failed, after] = await mcp(computer, [
    call(1, 'change', { commands: [['task', 'add', list, 'Parent', '--as', 'parent'], ['task', 'add', '--subtask-of', '@parent', 'Child']] }),
    call(2, 'search', { query: 'child' }),
    call(3, 'change', { commands: [['task', 'add', list, 'Never added'], ['task', 'done', 'missing']] }),
    call(4, 'show', { id: list }),
  ]);
  assert.equal(changed.result.isError, false);
  assert.equal(told(changed).results.length, 2);
  assert.deepEqual(told(found).map(match => match.title), ['Child']);
  assert.equal(failed.result.isError, true);
  assert.match(failed.result.content[0].text, /Command 2 .*Nothing was changed/);
  assert.deepEqual(taskTitles(told(after)), ['Parent']);
  // The change is in the cloud, as one made from the terminal is.
  assert.deepEqual(taskTitles((await computer.run(['show', list])).json), ['Parent']);
});

test('an AI app’s show keeps brief and completed when given a category or list ID', async t => {
  const cloud = await server();
  const computer = device(t, cloud);
  await computer.login();
  const [personal] = (await computer.run(['show'])).json.categories;
  const list = personal.lists[1].id;
  await computer.run(['task', 'add', list, 'Detailed', '--details', 'Full notes']);
  const finished = (await computer.run(['task', 'add', list, 'Finished'])).json.id;
  await computer.run(['task', 'done', finished]);

  const [byList, byCategory] = await mcp(computer, [
    call(1, 'show', { id: list, brief: true, completed: true }),
    call(2, 'show', { id: personal.id, brief: true }),
  ]);
  assert.equal(byList.result.isError, false);
  const shownList = told(byList);
  const detailedInList = withoutLessons(shownList.tasks).find(task => task.title === 'Detailed');
  assert.equal(detailedInList.hasDetails, true);
  assert.equal(detailedInList.details, undefined);
  assert.deepEqual(withoutLessons(shownList.completed).map(task => task.title), ['Finished']);

  assert.equal(byCategory.result.isError, false);
  const shownCategory = told(byCategory);
  const listInCategory = shownCategory.lists[1];
  const detailedInCategory = withoutLessons(listInCategory.tasks).find(task => task.title === 'Detailed');
  assert.equal(detailedInCategory.hasDetails, true);
  assert.equal(detailedInCategory.details, undefined);
  assert.equal(listInCategory.completed, undefined);
  assert.equal(listInCategory.completedCount, 1);
});

test('an AI app sees the images of a task or note it shows on its own', async t => {
  const cloud = await server();
  const computer = device(t, cloud);
  await computer.login();
  const list = (await computer.run(['show'])).json.categories[0].lists[1].id;
  const task = (await computer.run(['task', 'add', list, 'This banner'])).json.id;
  const picture = new Uint8Array([0xff, 0xd8, 0xff, 7, 8, 9]);
  await addPictures(t, computer, task, [picture]);

  const [item, inList] = await mcp(computer, [call(1, 'show', { id: task }), call(2, 'show', { id: list })]);
  assert.equal(item.result.content.length, 2);
  assert.deepEqual(item.result.content[1], { type: 'image', data: Buffer.from(picture).toString('base64'), mimeType: 'image/jpeg' });
  assert.equal(told(item).images.length, 1);
  // A list is shown without pictures.
  assert.equal(inList.result.content.length, 1);
  assert.equal(told(inList).tasks[0].images, 1);

  // Offline, the item is still shown, and says why its pictures aren't there.
  cloud.offline = true;
  const [offline] = await mcp(computer, [call(1, 'show', { id: task })]);
  assert.equal(offline.result.isError, false);
  assert.equal(offline.result.content.length, 1);
  assert.match(offline.result.content[0].text, /"note": "Noticas could not be reached\. The images are kept on the server\."/);
});

test('an AI app is told plainly about what it cannot do', async t => {
  const cloud = await server();
  const computer = device(t, cloud);
  const [unsigned] = await mcp(computer, [call(1, 'show')]);
  assert.equal(unsigned.result.isError, true);
  assert.match(unsigned.result.content[0].text, /not signed in/);

  await computer.login();
  const lines = (await computer.run(['mcp'], `not json\n${JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'resources/list' })}\n`)).out.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(lines[0].error.code, -32700);
  assert.deepEqual(lines[1], { jsonrpc: '2.0', id: 7, error: { code: -32601, message: 'Method not found: resources/list' } });
  const [older, unknown, sneaky, other] = await mcp(computer, [
    { id: 1, method: 'initialize', params: { protocolVersion: '1999-01-01' } },
    call(2, 'fly'),
    call(3, 'change', { commands: [['logout']] }),
    call(4, 'change', { commands: 'task done x' }),
  ]);
  assert.equal(older.result.protocolVersion, '2025-06-18');
  assert.equal(unknown.error.code, -32602);
  assert.equal(sneaky.result.isError, true);
  assert.equal(other.result.isError, true);
  // It is still signed in.
  assert.equal((await computer.run(['status'])).json.signedIn, email);
});
