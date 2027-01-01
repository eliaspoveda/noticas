import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBackupFile, decryptWorkspaceSnapshot, encryptWorkspace, initialState, newImage, parseBackup, readBackupFile, starterImage } from '../../../packages/core/src/core.js';
import { withoutLessons } from '../../../packages/board/tests/fixtures.mjs';
import { sharedListsServer } from '../../../packages/board/tests/shared-lists-server.mjs';
import { device as jsDevice } from '../../../packages/board/tests/shared-lists-devices.mjs';
import { attachSharedListsHttp, execCli, NOTICAS_BIN, startSimpleServer, TEST_PUBLISHABLE_KEY } from './http-supabase-mock.mjs';

const email = 'someone@noticas.test';
const password = 'a long enough password';

// One computer with the compiled native `noticas` binary on it.
function device(t, cloud) {
  const folder = mkdtempSync(join(tmpdir(), 'noticas-cli-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const run = (argv, input = '', env = {}) => execCli(argv, { folder, url: cloud.url, input, env });
  return { folder, run, login: () => run(['login', '--email', email], `${password}\n`) };
}

const starterNames = initialState().categories.map(category => category.name);
const taskTitles = shown => withoutLessons(shown.tasks).map(task => task.title);

test('signing in downloads the workspace, and a change reaches another device', async t => {
  const cloud = await startSimpleServer(t, email, password);
  const first = device(t, cloud), second = device(t, cloud);
  assert.match((await first.run(['show'])).err, /not signed in/);
  const signedIn = (await first.login()).json;
  assert.equal(signedIn.signedIn, email);
  assert.match(signedIn.canSee, /whole workspace.*noticas scope set/);
  const { categories } = (await first.run(['show'])).json;
  assert.deepEqual(categories.map(category => category.name), starterNames);
  const list = categories[0].lists[1].id;
  assert.equal((await first.run(['task', 'add', list, 'Buy milk', '--details', 'Two litres'])).code, 0);

  await second.login();
  const shown = (await second.run(['show', list])).json;
  const [added] = withoutLessons(shown.tasks);
  assert.deepEqual(withoutLessons(shown.tasks), [{ id: added.id, kind: 'task', title: 'Buy milk', details: 'Two litres' }]);
  assert.equal((await second.run(['status'])).json.sync, 'In sync');
  assert.equal(statSync(join(first.folder, 'secrets.json')).mode & 0o077, 0);
});

test('a wrong password is refused and nothing is kept', async t => {
  const cloud = await startSimpleServer(t, email, password);
  const computer = device(t, cloud);
  const result = await computer.run(['login', '--email', email], 'not the password\n');
  assert.equal(result.code, 1);
  assert.match(result.err, /email or password is not right/);
  assert.equal(existsSync(join(computer.folder, 'account.json')), false);
});

test('changes from two devices are combined', async t => {
  const cloud = await startSimpleServer(t, email, password);
  const first = device(t, cloud), second = device(t, cloud);
  await first.login();
  await second.login();
  const list = (await first.run(['show'])).json.categories[0].lists[1].id;
  cloud.beforeUpdate = async () => { assert.equal((await second.run(['task', 'add', list, 'From the second'])).code, 0); };
  assert.equal((await first.run(['task', 'add', list, 'From the first'])).code, 0);
  assert.deepEqual(taskTitles((await second.run(['show', list])).json).sort(), ['From the first', 'From the second']);
});

test('a change that cannot be combined with another device’s is dropped whole and says so', async t => {
  const cloud = await startSimpleServer(t, email, password);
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
  assert.equal((await first.run(['task', 'edit', task, '--title', 'Agreed'])).code, 0);
  assert.equal((await second.run(['show', task])).json.title, 'Agreed');
});

test('a change left waiting that can no longer be combined is dropped by the next command, which says so and keeps a copy', async t => {
  const cloud = await startSimpleServer(t, email, password);
  const first = device(t, cloud), second = device(t, cloud);
  await first.login();
  await second.login();
  const list = (await first.run(['show'])).json.categories[0].lists[1].id;
  const task = (await first.run(['task', 'add', list, 'Original'])).json.id;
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
  assert.equal((await first.run(['show', task])).err, '');
  assert.equal((await first.run(['task', 'edit', task, '--title', 'Agreed'])).code, 0);
  assert.equal((await second.run(['show', task])).json.title, 'Agreed');
});

test('offline, the saved copy can be read but not changed', async t => {
  const cloud = await startSimpleServer(t, email, password);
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
  const cloud = await startSimpleServer(t, email, password);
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
  const cloud = await startSimpleServer(t, email, password);
  const computer = device(t, cloud);
  await computer.login();
  const list = (await computer.run(['show'])).json.categories[0].lists[1].id;
  await computer.run(['task', 'add', list, 'First']);
  await computer.run(['task', 'add', list, 'Second']);
  await computer.run(['show']);
  const backups = readdirSync(join(computer.folder, 'backups')).sort();
  assert.equal(backups.length, 2);
  const before = parseBackup(readFileSync(join(computer.folder, 'backups', backups[1]), 'utf8'));
  assert.deepEqual(withoutLessons(before.categories[0].lists[1].tasks).map(task => task.title), ['First']);

  assert.deepEqual((await computer.run(['logout'])).json, { signedOut: true });
  // Persistent flock(2) lock file stays in place to prevent unlink races between concurrent commands.
  assert.deepEqual(readdirSync(computer.folder).filter(name => name !== 'lock'), []);
  assert.match((await computer.run(['show'])).err, /not signed in/);
});

test('a backup file restores the whole workspace', async t => {
  const cloud = await startSimpleServer(t, email, password);
  const computer = device(t, cloud);
  await computer.login();
  const list = (await computer.run(['show'])).json.categories[0].lists[1].id;
  await computer.run(['task', 'add', list, 'Kept']);
  const file = join(computer.folder, 'export.json');
  assert.deepEqual((await computer.run(['backup', file])).json, { saved: file });
  await computer.run(['list', 'delete', list]);
  assert.deepEqual((await computer.run(['backup', 'restore', file])).json, { restored: true });
  assert.equal(cloud.files.size, 0);
  assert.deepEqual(taskTitles((await computer.run(['show', list])).json), ['Kept']);
  writeFileSync(file, '{}');
  assert.match((await computer.run(['backup', 'restore', file])).err, /Choose a backup exported from Noticas/);
});

test('the server is told when reminders are due after a change to them', async t => {
  const cloud = await startSimpleServer(t, email, password);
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
  assert.doesNotMatch(JSON.stringify(schedule.p_reminders), /No reminder/);
});

test('the reminders of an archived category are not scheduled until it is unarchived', async t => {
  const cloud = await startSimpleServer(t, email, password);
  const computer = device(t, cloud);
  await computer.login();
  const [personal, work] = (await computer.run(['show'])).json.categories;
  const add = async (list, title) => (await computer.run(['task', 'add', list, title, '--date', '2999-01-01'])).json.id;
  await add(personal.lists[1].id, 'Stays');
  await add(work.lists[0].id, 'Waits');
  const scheduled = () => cloud.schedules.at(-1).p_reminders.length;
  assert.equal(scheduled(), 2);
  assert.equal((await computer.run(['category', 'archive', work.id])).code, 0);
  assert.equal(scheduled(), 1);
  await add(personal.lists[1].id, 'Another');
  assert.equal(scheduled(), 2);
  assert.equal((await computer.run(['category', 'unarchive', work.id])).code, 0);
  assert.equal(scheduled(), 3);
});

test('reminders are due at the local time of the computer, across clock changes', async t => {
  const cloud = await startSimpleServer(t, email, password);
  const computer = device(t, cloud);
  await computer.login();
  const list = (await computer.run(['show'])).json.categories[0].lists[1].id;
  const task = (await computer.run(['task', 'add', list, 'Somewhere'])).json.id;
  for (const [TZ, date, time, due] of [
    ['UTC', '2035-07-16', '09:00', '2035-07-16T09:00Z'],
    ['Europe/Madrid', '2035-01-15', '09:00', '2035-01-15T08:00Z'],
    ['Europe/Madrid', '2035-07-16', '09:00', '2035-07-16T07:00Z'],
    ['Europe/Madrid', '2035-03-25', '01:59', '2035-03-25T00:59Z'],
    // 02:30 does not exist that night: the clocks go from 02:00 to 03:00.
    ['Europe/Madrid', '2035-03-25', '02:30', '2035-03-25T01:30Z'],
    ['Europe/Madrid', '2035-03-25', '03:00', '2035-03-25T01:00Z'],
    // 02:30 happens twice that night: the first one counts.
    ['Europe/Madrid', '2035-10-28', '02:30', '2035-10-28T00:30Z'],
    ['Europe/Madrid', '2035-10-28', '03:00', '2035-10-28T02:00Z'],
    ['America/New_York', '2035-03-11', '02:30', '2035-03-11T07:30Z'],
    ['America/New_York', '2035-11-04', '01:30', '2035-11-04T05:30Z'],
    ['America/New_York', '2035-11-04', '09:00', '2035-11-04T14:00Z'],
    ['Asia/Kolkata', '2035-07-16', '09:00', '2035-07-16T03:30Z'],
  ]) {
    assert.equal((await computer.run(['task', 'remind', task, date, time], '', { TZ })).code, 0);
    assert.equal(new Date(cloud.schedules.at(-1).p_reminders[0].due).toISOString(), new Date(due).toISOString(), `${TZ} ${date} ${time}`);
  }
});

test('completing a repeating task skips a time that has passed on the local clock', async t => {
  const cloud = await startSimpleServer(t, email, password);
  const computer = device(t, cloud);
  await computer.login();
  const list = (await computer.run(['show'])).json.categories[0].lists[1].id;
  const task = (await computer.run(['task', 'add', list, 'Every day'])).json.id;
  const env = { TZ: 'Etc/GMT-14' }; // 14 hours ahead of UTC
  const hour = 3_600_000;
  const passed = Date.now() + 13 * hour; // an hour ago on that clock
  const day = offset => new Date(passed + offset * 24 * hour).toISOString().slice(0, 10);
  const time = new Date(passed).toISOString().slice(11, 16);
  await computer.run(['task', 'remind', task, day(-1), time, '--every', '1', '--unit', 'day'], '', env);
  assert.equal((await computer.run(['task', 'done', task], '', env)).code, 0);
  const open = async () => withoutLessons((await computer.run(['show', list])).json.tasks);
  assert.deepEqual((await open()).map(({ reminder }) => [reminder.date, reminder.time]), [[day(1), time]]);
  assert.equal((await computer.run(['task', 'reopen', task], '', env)).code, 0);
  assert.deepEqual((await open()).map(({ reminder }) => reminder.date), [day(-1)]);
});

test('limiting the CLI to a category hides the others until it is lifted', async t => {
  const cloud = await startSimpleServer(t, email, password);
  const computer = device(t, cloud);
  await computer.login();
  const [personal, work] = (await computer.run(['show'])).json.categories;
  assert.match((await computer.run(['status'])).json.canSee, /^The whole workspace\. .*noticas scope set/);
  assert.match((await computer.run(['scope'])).json.how, /noticas scope set/);
  const limited = (await computer.run(['scope', 'set', work.id])).json;
  assert.deepEqual(limited.limitedTo, [{ id: work.id, name: work.name }]);
  assert.match(limited.how, /noticas scope all/);
  assert.deepEqual(limited.otherCategories.map(category => category.name), starterNames.filter(name => name !== work.name));
  assert.match((await computer.run(['status'])).json.canSee, new RegExp(`^Only these categories: ${work.name}\\. .*noticas scope all`));
  assert.deepEqual((await computer.run(['show'])).json.categories.map(category => category.name), [work.name]);
  assert.equal((await computer.run(['show', personal.id])).code, 1);
  assert.match((await computer.run(['backup'])).err, /scope all/);
  await computer.run(['category', 'add', 'Travel']);
  assert.deepEqual((await computer.run(['show'])).json.categories.map(category => category.name), [work.name, 'Travel']);
  assert.equal((await computer.run(['scope', 'all'])).json.limitedTo, null);
  assert.equal((await computer.run(['show'])).json.categories.length, starterNames.length + 1);
});

test('a stale lock left by a stopped command is taken over', async t => {
  const cloud = await startSimpleServer(t, email, password);
  const computer = device(t, cloud);
  await computer.login();
  // No process has this PID.
  writeFileSync(join(computer.folder, 'lock'), '2147483646');
  const shown = await computer.run(['show']);
  assert.equal(shown.code, 0, shown.err);
});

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
  const cloud = await startSimpleServer(t, email, password);
  const computer = device(t, cloud);
  await computer.login();
  const list = (await computer.run(['show'])).json.categories[0].lists[1].id;
  const task = (await computer.run(['task', 'add', list, 'See the screenshots'])).json.id;
  const pictures = [new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]), new Uint8Array([0xff, 0xd8, 0xff, 4, 5, 6])];
  const images = await addPictures(t, computer, task, pictures);

  assert.equal((await computer.run(['show', list])).json.tasks[0].images, 2);
  const shown = (await computer.run(['show', task])).json;
  assert.deepEqual(shown.images, images.map(image => ({ id: image.id.slice(0, 8), width: 640, height: 480 })));

  const out = join(computer.folder, 'pictures');
  const saved = (await computer.run(['image', task, '--out', out])).json.saved;
  assert.equal(saved.length, 2);
  assert.deepEqual(new Uint8Array(readFileSync(saved[1].file)), pictures[1]);
  assert.equal(statSync(saved[0].file).mode & 0o077, 0);
  const one = (await computer.run(['image', task, shown.images[0].id])).json.saved;
  t.after(() => rmSync(join(one[0].file, '..'), { recursive: true, force: true }));
  assert.deepEqual(new Uint8Array(readFileSync(one[0].file)), pictures[0]);

  cloud.files.delete([...cloud.files.keys()].find(path => path.endsWith(images[1].id)));
  const partial = (await computer.run(['image', task, '--out', out])).json;
  assert.equal(partial.saved.length, 1);
  assert.equal(partial.missing, 1);

  assert.match((await computer.run(['image', list])).err, /No task or note/);
  assert.match((await computer.run(['image', (await computer.run(['task', 'add', list, 'Plain'])).json.id])).err, /has no images/);
  cloud.offline = true;
  assert.match((await computer.run(['image', task])).err, /could not be reached/);
});

async function mcp(computer, messages) {
  const { out } = await computer.run(['mcp'], messages.map(message => `${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`).join(''));
  return out.trim().split('\n').map(line => JSON.parse(line));
}
const call = (id, name, args = {}) => ({ id, method: 'tools/call', params: { name, arguments: args } });
const told = answer => JSON.parse(answer.result.content[0].text);

test('an AI app is offered the tools and can read and change the workspace through them', async t => {
  const cloud = await startSimpleServer(t, email, password);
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
  assert.match(listed.result.tools[3].description, /note add <list>/);
  assert.match(listed.result.tools[3].description, /note to-task <id>/);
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
  assert.equal(told(found)[0].kind, 'task');
  assert.equal(failed.result.isError, true);
  assert.match(failed.result.content[0].text, /Command 2 .*Nothing was changed/);
  assert.deepEqual(taskTitles(told(after)), ['Parent']);
  assert.deepEqual(taskTitles((await computer.run(['show', list])).json), ['Parent']);
});

test('an AI app’s show keeps brief and completed when given a category or list ID', async t => {
  const cloud = await startSimpleServer(t, email, password);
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

test('an AI app’s show supports outline: true on workspace, category, and scoped views', async t => {
  const cloud = await startSimpleServer(t, email, password);
  const computer = device(t, cloud);
  await computer.login();
  const [personal, work] = (await computer.run(['show'])).json.categories;
  const list = personal.lists[1].id;
  await computer.run(['task', 'add', list, 'Top secret task', '--details', 'Hidden details']);
  const finished = (await computer.run(['task', 'add', list, 'Done secret'])).json.id;
  await computer.run(['task', 'done', finished]);

  const [listed, wsOutline, catOutline, listOutline, taskOutline] = await mcp(computer, [
    { id: 1, method: 'tools/list' },
    call(2, 'show', { outline: true }),
    call(3, 'show', { id: personal.id, outline: true }),
    call(4, 'show', { id: list, outline: true }),
    call(5, 'show', { id: finished, outline: true }),
  ]);

  const showTool = listed.result.tools.find(tool => tool.name === 'show');
  assert.equal(showTool.inputSchema.properties.outline.type, 'boolean');
  assert.match(showTool.description, /outline: true/);

  assert.equal(wsOutline.result.isError, false);
  assert.equal(wsOutline.result.content[0].text.includes('Top secret task'), false);
  assert.equal(wsOutline.result.content[0].text.includes('Hidden details'), false);
  const wsData = told(wsOutline);
  assert.deepEqual(wsData.categories.map(c => c.name), starterNames);
  assert.equal('tasks' in wsData.categories[0].lists[1], false);
  assert.equal(wsData.categories[0].lists[1].completedCount, 1);
  assert.ok(wsData.categories[0].lists[1].taskCount >= 1);

  assert.equal(catOutline.result.isError, false);
  assert.equal(catOutline.result.content[0].text.includes('Top secret task'), false);
  assert.equal(told(catOutline).id, personal.id);
  assert.equal('tasks' in told(catOutline).lists[1], false);

  assert.equal(listOutline.result.isError, false);
  assert.equal(told(listOutline).id, list);
  assert.equal('tasks' in told(listOutline), false);
  assert.equal(told(listOutline).completedCount, 1);

  assert.equal(taskOutline.result.isError, true);
  assert.match(taskOutline.result.content[0].text, /--outline/);

  // Scope is respected by both CLI and MCP outline
  assert.equal((await computer.run(['scope', 'set', work.id])).code, 0);
  const scopedCli = (await computer.run(['show', '--outline'])).json;
  assert.deepEqual(scopedCli.categories.map(c => c.id), [work.id]);
  const [scopedMcp] = await mcp(computer, [call(6, 'show', { outline: true })]);
  assert.deepEqual(told(scopedMcp).categories.map(c => c.id), [work.id]);
});

test('an AI app sees the images of a task or note it shows on its own', async t => {
  const cloud = await startSimpleServer(t, email, password);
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
  assert.equal(inList.result.content.length, 1);
  assert.equal(told(inList).tasks[0].images, 1);

  cloud.offline = true;
  const [offline] = await mcp(computer, [call(1, 'show', { id: task })]);
  assert.equal(offline.result.isError, false);
  assert.equal(offline.result.content.length, 2);
  assert.equal(told(offline).note, 'Noticas could not be reached. The images are kept on the server.');
  assert.equal(offline.result.content[1].type, 'text');
  assert.match(offline.result.content[1].text, /noticas: Noticas could not be reached\. This is the copy saved on this computer\./);
});

test('an AI app is told plainly about what it cannot do', async t => {
  const cloud = await startSimpleServer(t, email, password);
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
  assert.equal((await computer.run(['status'])).json.signedIn, email);
});

test('cross-client: JS @noticas/core and native Rust noticas binary sync and 3-way merge the same encrypted account', async t => {
  const server = sharedListsServer();
  const http = await attachSharedListsHttp(t, server);
  const sam = await server.account('sam@example.com');
  const webApp = await jsDevice(t, server, sam);
  await webApp.round();
  const listId = webApp.board.categories[0].lists[0].id;
  const catId = webApp.board.categories[0].id;

  const rustCli = await http.computer(sam);
  assert.equal((await rustCli.run('show')).code, 0);

  // Concurrent edits: JS web app adds one task, Rust CLI adds another task on the same list.
  webApp.act({ type: 'task.add', categoryId: catId, listId, id: 'js-task', title: 'From JS WebCrypto' });
  await webApp.round();
  assert.equal((await rustCli.run('task', 'add', listId, 'From Rust CLI')).code, 0);

  // Both sides sync and converge on the exact same merged workspace!
  await webApp.round();
  const jsTitles = webApp.board.categories[0].lists[0].tasks.map(x => x.title);
  assert.ok(jsTitles.includes('From JS WebCrypto'));
  assert.ok(jsTitles.includes('From Rust CLI'));

  const rustTitles = (await rustCli.run('show', listId)).json.tasks.map(x => x.title);
  assert.ok(rustTitles.includes('From JS WebCrypto'));
  assert.ok(rustTitles.includes('From Rust CLI'));
});

test('same-account login preserves offline edits, backups, and scope while switching accounts clears them', async t => {
  const cloud = await startSimpleServer(t, email, password);
  const computer = device(t, cloud);
  await computer.login();
  const [personal, work] = (await computer.run(['show'])).json.categories;
  const list = personal.lists[1].id;
  assert.equal((await computer.run(['scope', 'set', personal.id])).code, 0);
  assert.equal((await computer.run(['task', 'add', list, 'Before offline'])).code, 0);
  const backupsBefore = readdirSync(join(computer.folder, 'backups'));
  assert.equal(backupsBefore.length, 1);

  // Leave an offline edit waiting on disk
  cloud.beforeUpdate = async () => { cloud.offline = true; throw new TypeError('fetch failed'); };
  const waiting = await computer.run(['task', 'add', list, 'Offline waiting']);
  assert.equal(waiting.code, 0);
  assert.match(waiting.json.sync, /uploads with the next command/);
  cloud.offline = false;

  // Re-login to the SAME account (e.g. after session expiry): must keep scope, backups, and offline edits!
  const relogin = await computer.login();
  assert.equal(relogin.code, 0, relogin.err);
  assert.equal(existsSync(join(computer.folder, 'scope.json')), true);
  assert.equal(readdirSync(join(computer.folder, 'backups')).length, 2);
  assert.equal((await computer.run(['show', work.id])).code, 1, 'category scope survived re-login');

  // Next command flushes the preserved offline edit to the cloud
  const shown = await computer.run(['show', list]);
  assert.equal(shown.code, 0, shown.err);
  assert.ok(taskTitles(shown.json).includes('Offline waiting'));

  // Switching to a DIFFERENT account must forget the old folder cleanly
  const otherEmail = 'other@noticas.test';
  const otherCloud = await startSimpleServer(t, otherEmail, password);
  otherCloud.user.id = '99999999-9999-4999-8999-999999999999';
  const switched = await execCli(['login', '--email', otherEmail], {
    folder: computer.folder,
    url: otherCloud.url,
    input: `${password}\n`,
  });
  assert.equal(switched.code, 0, switched.err);
  assert.equal(existsSync(join(computer.folder, 'scope.json')), false);
  assert.equal(existsSync(join(computer.folder, 'backups')), false);
});

test('merge base is preserved when open_workspace upload fails or commit retries after 409, and missing base does not fabricate starter workspace', async t => {
  const cloud = await startSimpleServer(t, email, password);
  const first = device(t, cloud), second = device(t, cloud);
  await first.login();
  await second.login();
  const list = (await first.run(['show'])).json.categories[0].lists[1].id;
  await first.run(['task', 'add', list, 'Base item']);

  // 1. Offline edit E1 on first
  cloud.beforeUpdate = async () => { cloud.offline = true; throw new TypeError('fetch failed'); };
  assert.equal((await first.run(['task', 'add', list, 'Offline E1'])).code, 0);
  cloud.offline = false;

  // Concurrent edit E2 on second
  assert.equal((await second.run(['task', 'add', list, 'Cloud E2'])).code, 0);

  // open_workspace merges E1 + E2, then its upload fails offline -> synced must become false and base must stay R2 (without E1)
  cloud.beforeUpdate = async () => { cloud.offline = true; throw new TypeError('fetch failed'); };
  const offlineAttempt = await first.run(['task', 'add', list, 'Local E3']);
  assert.equal(offlineAttempt.code, 1);
  cloud.offline = false;

  // Now second adds E4 (advancing cloud to R3); first syncs and MUST preserve E1, E2, and E4
  assert.equal((await second.run(['task', 'add', list, 'Cloud E4'])).code, 0);
  const syncedShown = await first.run(['show', list]);
  assert.equal(syncedShown.code, 0, syncedShown.err);
  assert.deepEqual(taskTitles(syncedShown.json).sort(), ['Base item', 'Cloud E2', 'Cloud E4', 'Offline E1']);

  // 2. In commit(): attempt 0 hits 409 (second adds Theirs -> R4), merges, then attempt 1 fails offline
  cloud.beforeUpdate = async () => {
    assert.equal((await second.run(['task', 'add', list, 'Theirs R4'])).code, 0);
    cloud.beforeUpdate = async () => { cloud.offline = true; throw new TypeError('fetch failed'); };
  };
  const retriedOffline = await first.run(['task', 'add', list, 'Mine retry']);
  assert.equal(retriedOffline.code, 0, retriedOffline.err);
  assert.match(retriedOffline.json.sync, /saved on this computer/);
  cloud.offline = false;

  // Verify rec.base matches R4 (has Theirs R4, NOT Mine retry) and next sync with concurrent R5 keeps Mine retry
  const kvPath = join(first.folder, 'workspace', `noticas.account.${cloud.user.id}.sync.v1`);
  const savedRec = JSON.parse(readFileSync(kvPath, 'utf8'));
  assert.equal(savedRec.revision, cloud.row.revision);
  assert.equal(savedRec.base?.revision, cloud.row.revision);
  const baseTitles = savedRec.base.workspace.categories[0].lists[1].tasks.map(t => t.title);
  assert.ok(baseTitles.includes('Theirs R4'));
  assert.equal(baseTitles.includes('Mine retry'), false);

  assert.equal((await second.run(['task', 'add', list, 'Cloud R5'])).code, 0);
  const afterR5 = (await first.run(['show', list])).json;
  assert.deepEqual(taskTitles(afterR5).sort(), ['Base item', 'Cloud E2', 'Cloud E4', 'Cloud R5', 'Mine retry', 'Offline E1', 'Theirs R4']);

  // 3. When revision is Some and base is None (and cloud moved), do NOT fabricate initialState and delete cloud categories
  assert.equal((await second.run(['category', 'delete', (await second.run(['show'])).json.categories[1].id])).code, 0);
  const wsKey = new Uint8Array(Buffer.from(JSON.parse(readFileSync(join(first.folder, 'secrets.json'), 'utf8'))['workspace-key'], 'base64url'));
  const cryptoKey = await crypto.subtle.importKey('raw', wsKey, { name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
  const snap = await decryptWorkspaceSnapshot(cryptoKey, cloud.user.id, cloud.row);
  // Rename Personal category on cloud, while first has stale revision + pending + base: null
  const customCloud = structuredClone(snap.workspace);
  customCloud.categories[0].name = 'Cloud Personal';
  const newRev = crypto.randomUUID();
  cloud.row.revision = newRev;
  cloud.row.ciphertext = await encryptWorkspace(cryptoKey, cloud.user.id, newRev, customCloud, snap.generation + 1);

  const curRec = JSON.parse(readFileSync(kvPath, 'utf8'));
  curRec.revision = '00000000-0000-4000-8000-000000000099';
  curRec.pending = '00000000-0000-4000-8000-000000000098';
  delete curRec.base;
  writeFileSync(kvPath, JSON.stringify(curRec));

  const recovered = await first.run(['show']);
  assert.equal(recovered.code, 0, recovered.err);
  assert.match(recovered.err, /earlier command left waiting/);
  assert.equal(recovered.json.categories[0].name, 'Cloud Personal');
});

test('workspace byte limit error is not misclassified as unreachable and does not leave un-uploadable pending state', async t => {
  const cloud = await startSimpleServer(t, email, password);
  const computer = device(t, cloud);
  await computer.login();
  const list = (await computer.run(['show'])).json.categories[0].lists[1].id;

  // Fill workspace close to 1 MiB (e.g. ~1,038,000 bytes) via direct encrypted cloud snapshot
  const wsKeyB64 = JSON.parse(readFileSync(join(computer.folder, 'secrets.json'), 'utf8'))['workspace-key'];
  const cryptoKey = await crypto.subtle.importKey('raw', new Uint8Array(Buffer.from(wsKeyB64, 'base64url')), { name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
  const snap = await decryptWorkspaceSnapshot(cryptoKey, cloud.user.id, cloud.row);
  const big = 'x'.repeat(9_930);
  for (let i = 0; i < 103; i++) {
    snap.workspace.categories[0].lists[1].tasks.push({ id: `fill-${i}`, title: `Fill ${i}`, details: big, done: false });
  }
  // Attach a hidden shared list pointer holding large reminders (~20 KB) so personal-only without_shared_lists is under 1 MiB,
  // while full split_board exceeds 1 MiB once the shared pointer is re-attached
  snap.workspace.version = 3;
  snap.workspace.categories[0].lists.push({
    id: 'shared-ptr-fill',
    name: 'Shared Ptr',
    tasks: [],
    sharedId: '11111111-1111-4111-8111-111111111111',
    shared: {
      owner: cloud.user.id,
      signingKey: `v1.${'A'.repeat(87)}`,
      epoch: 1,
    },
    reminders: Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`rem-task-${String(i).padStart(4, '0')}`, { date: '2030-01-01' }])),
  });
  const rev = crypto.randomUUID();
  cloud.row.revision = rev;
  cloud.row.ciphertext = await encryptWorkspace(cryptoKey, cloud.user.id, rev, snap.workspace, snap.generation + 1);

  const res = await computer.run(['task', 'add', list, 'Over limit', '--details', 'y'.repeat(9000)]);
  assert.equal(res.code, 1);
  assert.doesNotMatch(res.err, /could not be reached/i);
  assert.match(res.err, /Noticas is full/);

  const kvPath = join(computer.folder, 'workspace', `noticas.account.${cloud.user.id}.sync.v1`);
  const savedRec = JSON.parse(readFileSync(kvPath, 'utf8'));
  assert.equal(savedRec.pending, null);
});

test('write_output_bytes supports bare relative filenames and status/sync/scope/backup/image print discarded-edit notices', async t => {
  const cloud = await startSimpleServer(t, email, password);
  const first = device(t, cloud), second = device(t, cloud);
  await first.login();
  const bareDir = mkdtempSync(join(tmpdir(), 'noticas-cli-bare-'));
  t.after(() => rmSync(bareDir, { recursive: true, force: true }));
  const bareBackup = await execCli(['backup', 'bare-backup.json'], { folder: first.folder, url: cloud.url, cwd: bareDir });
  assert.equal(bareBackup.code, 0, bareBackup.err);
  assert.equal(bareBackup.json.saved, 'bare-backup.json');
  assert.ok(existsSync(join(bareDir, 'bare-backup.json')), 'bare relative path without directory saved cleanly');

  // Verify status, sync, scope, backup, and image all print opened.notices when pending local edits cannot combine cleanly.
  await second.login();
  const shown = (await first.run(['show'])).json;
  const list = shown.categories[0].lists[1].id;
  const kvPath = join(first.folder, 'workspace', `noticas.account.${cloud.user.id}.sync.v1`);
  const rawKey = new Uint8Array(Buffer.from(JSON.parse(readFileSync(join(first.folder, 'secrets.json'), 'utf8'))['workspace-key'], 'base64url'));
  const cryptoKey = await crypto.subtle.importKey('raw', rawKey, { name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
  const initSnap = await decryptWorkspaceSnapshot(cryptoKey, cloud.user.id, cloud.row);
  const imgTask = initSnap.workspace.categories[0].lists[0].tasks[0].id;
  initSnap.workspace.categories[0].lists[0].tasks[0].images = [starterImage(cloud.user.id)];
  const imgRev = crypto.randomUUID();
  cloud.row.revision = imgRev;
  cloud.row.ciphertext = await encryptWorkspace(cryptoKey, cloud.user.id, imgRev, initSnap.workspace, initSnap.generation + 1);
  assert.equal((await first.run(['sync'])).code, 0);

  for (const [idx, argv] of [
    [0, ['sync']],
    [1, ['status']],
    [2, ['scope']],
    [3, ['backup', join(bareDir, 'n-3.json')]],
    [4, ['image', imgTask, '--out', join(bareDir, 'imgs')]],
  ]) {
    const snap = await decryptWorkspaceSnapshot(cryptoKey, cloud.user.id, cloud.row);
    const updated = structuredClone(snap.workspace);
    updated.categories[0].name = `Cloud ${idx}`;
    const newRev = crypto.randomUUID();
    cloud.row.revision = newRev;
    cloud.row.ciphertext = await encryptWorkspace(cryptoKey, cloud.user.id, newRev, updated, snap.generation + 1);

    const curRec = JSON.parse(readFileSync(kvPath, 'utf8'));
    curRec.revision = `00000000-0000-4000-8000-00000000010${idx}`;
    curRec.pending = `00000000-0000-4000-8000-00000000020${idx}`;
    delete curRec.base;
    writeFileSync(kvPath, JSON.stringify(curRec));

    const res = await first.run(argv);
    assert.equal(res.code, 0, `${argv[0]} failed: ${res.err}`);
    assert.match(res.err, /earlier command left waiting/, `${argv[0]} must print opened.notices`);
    assert.ok(list);
  }
});

test('cloud generation rollback saves before-cloud-rollback backup, adopts cloud snapshot with notice, and keeps subsequent commands working', async t => {
  const cloud = await startSimpleServer(t, email, password);
  const computer = device(t, cloud);
  await computer.login();
  const list = (await computer.run(['show'])).json.categories[0].lists[1].id;
  const kvPath = join(computer.folder, 'workspace', `noticas.account.${cloud.user.id}.sync.v1`);

  // Generation 2: add Monday
  assert.equal((await computer.run(['task', 'add', list, 'Monday'])).code, 0);
  const rowGen2 = structuredClone(cloud.row);

  // Generation 3: add Tuesday
  assert.equal((await computer.run(['task', 'add', list, 'Tuesday'])).code, 0);

  // a) cloud_gen < rec.generation on `show` saves *-before-cloud-rollback.json containing Tuesday,
  // emits the rollback notice on stderr (and MCP notice), adopts the cloud snapshot without merging/deleting silently,
  // and allows subsequent commands (`task add`) to work cleanly without permanent lock-out.
  cloud.row = structuredClone(rowGen2);
  const backupsBefore = readdirSync(join(computer.folder, 'backups'));
  const shown = await computer.run(['show', list]);
  assert.equal(shown.code, 0, shown.err);
  assert.match(shown.err, /older snapshot of the workspace \(generation 2, local was 3\)/);
  assert.deepEqual(taskTitles(shown.json), ['Monday']);

  const rollbackBackups = readdirSync(join(computer.folder, 'backups')).filter(
    name => !backupsBefore.includes(name) && name.includes('-before-cloud-rollback'),
  );
  assert.equal(rollbackBackups.length, 1, 'saved before-cloud-rollback backup');
  assert.ok(shown.err.includes(join(computer.folder, 'backups', rollbackBackups[0])));
  const savedBackup = parseBackup(readFileSync(join(computer.folder, 'backups', rollbackBackups[0]), 'utf8'));
  const backupTitles = withoutLessons(savedBackup.categories[0].lists[1].tasks).map(x => x.title);
  assert.ok(backupTitles.includes('Tuesday'), 'rollback backup preserves newer generation-3 task Tuesday');
  assert.equal(JSON.parse(readFileSync(kvPath, 'utf8')).generation, 2, 'lowered generation to cloud_gen');

  // Subsequent command (`task add`) works cleanly and increments generation to 3
  assert.equal((await computer.run(['task', 'add', list, 'Wednesday'])).code, 0);
  const afterAdd = await computer.run(['show', list]);
  assert.equal(afterAdd.err, '');
  assert.deepEqual(taskTitles(afterAdd.json).sort(), ['Monday', 'Wednesday']);
  assert.equal(JSON.parse(readFileSync(kvPath, 'utf8')).generation, 3);

  // Also verify MCP `show` emits the rollback notice and leaves MCP `change` working
  cloud.row = structuredClone(rowGen2);
  const [mcpShown] = await mcp(computer, [call(1, 'show', { id: list })]);
  assert.equal(mcpShown.result.isError, false);
  assert.deepEqual(taskTitles(told(mcpShown)), ['Monday']);
  assert.equal(mcpShown.result.content.length, 2);
  assert.match(mcpShown.result.content[1].text, /noticas: .*older snapshot of the workspace \(generation 2, local was 3\)/);

  const [mcpAdded] = await mcp(computer, [call(2, 'change', { commands: [['task', 'add', list, 'After MCP rollback']] })]);
  assert.equal(mcpAdded.result.isError, false);
  assert.deepEqual(taskTitles((await computer.run(['show', list])).json).sort(), ['After MCP rollback', 'Monday']);

  // b) Mid-commit `409` rollback refuses the in-flight mutation, saves *-before-cloud-rollback.json, and leaves subsequent commands working.
  const backupsBefore409 = readdirSync(join(computer.folder, 'backups'));
  cloud.beforeUpdate = async () => {
    cloud.beforeUpdate = null;
    cloud.row = structuredClone(rowGen2);
  };
  const midCommitRollback = await computer.run(['task', 'add', list, 'In-flight Gen4']);
  assert.equal(midCommitRollback.code, 1);
  assert.match(midCommitRollback.err, /older snapshot of the workspace \(generation 2, local was 3\), so this change was not applied/);

  const midCommitBackups = readdirSync(join(computer.folder, 'backups')).filter(
    name => !backupsBefore409.includes(name) && name.includes('-before-cloud-rollback'),
  );
  assert.equal(midCommitBackups.length, 1, 'mid-commit 409 rollback saved before-cloud-rollback backup');
  const midBackupParsed = parseBackup(readFileSync(join(computer.folder, 'backups', midCommitBackups[0]), 'utf8'));
  const midBackupTitles = withoutLessons(midBackupParsed.categories[0].lists[1].tasks).map(x => x.title);
  assert.ok(midBackupTitles.includes('After MCP rollback'));
  assert.equal(midBackupTitles.includes('In-flight Gen4'), false);
  assert.equal(JSON.parse(readFileSync(kvPath, 'utf8')).generation, 2, 'adopted rolled-back cloud snapshot on disk');

  assert.equal((await computer.run(['task', 'add', list, 'Recovered after 409'])).code, 0);
  assert.deepEqual(taskTitles((await computer.run(['show', list])).json).sort(), ['Monday', 'Recovered after 409']);

  // c) Ok(None) when rec.revision.is_some() saves backup and errors clearly,
  // whereas Ok(None) when rec.revision.is_none() (even with generation > 0) uploads cleanly.
  const backupsBeforeWipe = readdirSync(join(computer.folder, 'backups'));
  cloud.row = null;
  const wipedCloud = await computer.run(['show']);
  assert.equal(wipedCloud.code, 1);
  assert.match(wipedCloud.err, /synced workspace is missing from the server/);
  const wipedBackups = readdirSync(join(computer.folder, 'backups')).filter(
    name => !backupsBeforeWipe.includes(name) && name.includes('-before-cloud-rollback'),
  );
  assert.equal(wipedBackups.length, 1);
  assert.ok(wipedCloud.err.includes(join(computer.folder, 'backups', wipedBackups[0])));
  const wipedParsed = parseBackup(readFileSync(join(computer.folder, 'backups', wipedBackups[0]), 'utf8'));
  assert.ok(withoutLessons(wipedParsed.categories[0].lists[1].tasks).some(x => x.title === 'Recovered after 409'));

  // Now simulate an un-uploaded initial local workspace (`rec.revision === null`, `rec.generation === 2`) with `cloud.row === null`
  const unUploadedRec = JSON.parse(readFileSync(kvPath, 'utf8'));
  unUploadedRec.revision = null;
  unUploadedRec.generation = 2;
  writeFileSync(kvPath, JSON.stringify(unUploadedRec));

  const uploadedCleanly = await computer.run(['show', list]);
  assert.equal(uploadedCleanly.code, 0, uploadedCleanly.err);
  assert.deepEqual(taskTitles(uploadedCleanly.json).sort(), ['Monday', 'Recovered after 409']);
  assert.ok(cloud.row && cloud.row.revision, 'un-uploaded local workspace uploaded cleanly to cloud');
  const postUploadRec = JSON.parse(readFileSync(kvPath, 'utf8'));
  assert.equal(postUploadRec.revision, cloud.row.revision);
  assert.equal(postUploadRec.generation, 3);
});

test('backup and image --out never alter permissions on pre-existing user directories outside NOTICAS_HOME', async t => {
  const cloud = await startSimpleServer(t, email, password);
  const computer = device(t, cloud);
  await computer.login();
  const list = (await computer.run(['show'])).json.categories[0].lists[1].id;
  const task = (await computer.run(['task', 'add', list, 'Photo task'])).json.id;
  await addPictures(t, computer, task, [new Uint8Array([0xff, 0xd8, 0xff, 9, 8, 7])]);

  const userDir = mkdtempSync(join(tmpdir(), 'noticas-user-dir-'));
  t.after(() => rmSync(userDir, { recursive: true, force: true }));
  chmodSync(userDir, 0o755);
  assert.equal(statSync(userDir).mode & 0o777, 0o755);

  // 1. Default `noticas backup` writing into $PWD (`userDir`)
  const defaultBkp = await execCli(['backup'], { folder: computer.folder, url: cloud.url, cwd: userDir });
  assert.equal(defaultBkp.code, 0, defaultBkp.err);
  assert.equal(statSync(userDir).mode & 0o777, 0o755, '$PWD permissions must stay 0755 after default backup');
  assert.equal(statSync(defaultBkp.json.saved).mode & 0o077, 0, 'backup file itself is 0600');

  // 2. Explicit `noticas backup <userDir>/explicit.zip`
  const explicitFile = join(userDir, 'explicit.zip');
  const explicitBkp = await computer.run(['backup', explicitFile]);
  assert.equal(explicitBkp.code, 0, explicitBkp.err);
  assert.equal(statSync(userDir).mode & 0o777, 0o755, 'parent dir permissions must stay 0755 after explicit backup');
  assert.equal(statSync(explicitFile).mode & 0o077, 0, 'explicit backup file itself is 0600');

  // 3. `noticas image <task> --out <userDir>` (pre-existing 0755 directory)
  const imgExisting = await computer.run(['image', task, '--out', userDir]);
  assert.equal(imgExisting.code, 0, imgExisting.err);
  assert.equal(statSync(userDir).mode & 0o777, 0o755, '--out pre-existing directory permissions must stay 0755');
  assert.equal(statSync(imgExisting.json.saved[0].file).mode & 0o077, 0, 'saved image file itself is 0600');

  // 4. `noticas image <task> --out <userDir>/new-sub` (parent stays 0755, saved image is 0600, while NOTICAS_HOME internal dirs stay 0700)
  const newSub = join(userDir, 'new-sub');
  const imgNewSub = await computer.run(['image', task, '--out', newSub]);
  assert.equal(imgNewSub.code, 0, imgNewSub.err);
  assert.equal(statSync(userDir).mode & 0o777, 0o755, 'parent of newly created --out subdir must stay 0755');
  assert.equal(statSync(imgNewSub.json.saved[0].file).mode & 0o077, 0, 'saved image file in new subdir is 0600');
  assert.equal(statSync(join(computer.folder, 'workspace')).mode & 0o777, 0o700, 'internal NOTICAS_HOME subdirs stay private 0700');
});

test('category scope blocks out-of-scope image downloads, prevents MCP show prefix collisions, and hides moved list names in trash', async t => {
  const cloud = await startSimpleServer(t, email, password);
  const computer = device(t, cloud);
  await computer.login();

  // Seed Personal and Work tasks sharing prefix "deadbeef" and both holding images,
  // plus a trash entry deleted while its list lived in Work before another device moved & renamed that list into Personal
  const plainZip = join(computer.folder, 'seed-scope.zip');
  assert.equal((await computer.run(['backup', plainZip])).code, 0);
  const { workspace } = await readBackupFile(new Uint8Array(readFileSync(plainZip)));
  const personalCat = workspace.categories[0];
  const workCat = workspace.categories[1];
  const picPersonal = newImage(100, 100);
  const picWork = newImage(200, 200);
  const bytesPersonal = new Uint8Array([0xff, 0xd8, 0xff, 0x11]);
  const bytesWork = new Uint8Array([0xff, 0xd8, 0xff, 0x22]);
  const personalTaskId = 'deadbeef-1111-4000-8000-000000000001';
  const workTaskId = 'deadbeef-2222-4000-8000-000000000002';
  personalCat.lists[1].tasks.unshift({ id: personalTaskId, title: 'Secret Personal Photo', details: '', done: false, images: [picPersonal] });
  workCat.lists[0].tasks.unshift({ id: workTaskId, title: 'Scoped Work Photo', details: '', done: false, images: [picWork] });
  const movedListId = '00000000-0000-4000-8000-000000000777';
  personalCat.lists.push({ id: movedListId, name: 'Secret Personal Salary', tasks: [] });
  workspace.trash.push({
    kind: 'task',
    entity: { id: '00000000-0000-4000-8000-000000000778', title: 'Deleted In Work', details: '', done: false },
    index: 0,
    categoryId: workCat.id,
    listId: movedListId,
    deleted: Date.now(),
  });
  const imgMap = new Map([[picPersonal.id, bytesPersonal], [picWork.id, bytesWork]]);
  const seededZip = join(computer.folder, 'seeded-scope.zip');
  writeFileSync(seededZip, (await createBackupFile(workspace, async img => imgMap.get(img.id))).bytes);
  assert.equal((await computer.run(['backup', 'restore', seededZip])).code, 0);

  // Restrict category scope to Work
  assert.equal((await computer.run(['scope', 'set', workCat.id])).code, 0);

  // 1. `noticas image` refuses out-of-scope Personal task ID and resolves colliding prefix `deadbeef` uniquely to Work task
  const blockedImg = await computer.run(['image', personalTaskId]);
  assert.equal(blockedImg.code, 1);
  assert.match(blockedImg.err, /No task or note has the ID/);

  const outDir = mkdtempSync(join(tmpdir(), 'noticas-scoped-img-'));
  t.after(() => rmSync(outDir, { recursive: true, force: true }));
  const allowedImg = await computer.run(['image', 'deadbeef', '--out', outDir]);
  assert.equal(allowedImg.code, 0, allowedImg.err);
  assert.equal(allowedImg.json.saved.length, 1);
  assert.deepEqual(new Uint8Array(readFileSync(allowedImg.json.saved[0].file)), bytesWork);

  // 2. MCP `show` with colliding prefix `deadbeef` attaches Work image cleanly and rejects Personal task ID
  const [mcpWork, mcpPersonal, mcpTrash] = await mcp(computer, [
    call(1, 'show', { id: 'deadbeef' }),
    call(2, 'show', { id: personalTaskId }),
    call(3, 'trash'),
  ]);
  assert.equal(mcpWork.result.isError, false);
  assert.equal(told(mcpWork).title, 'Scoped Work Photo');
  assert.equal(mcpWork.result.content.length, 2, 'MCP show must attach image despite out-of-scope prefix collision');
  assert.deepEqual(
    mcpWork.result.content[1],
    { type: 'image', data: Buffer.from(bytesWork).toString('base64'), mimeType: 'image/jpeg' },
  );
  assert.equal(mcpPersonal.result.isError, true);

  // 3. `trash` does not leak out-of-scope moved list's new name
  const trashEntries = told(mcpTrash);
  const deletedEntry = trashEntries.find(e => e.name === 'Deleted In Work');
  assert.ok(deletedEntry);
  assert.equal(deletedEntry.from, workCat.name);
  assert.equal(JSON.stringify(trashEntries).includes('Secret Personal Salary'), false);
});

test('running MCP server adopts cross-process refreshed sessions, picks up fresh logins, invalidates on 401, and returns JSON-RPC -32600 for invalid requests', async t => {
  const cloud = await startSimpleServer(t, email, password);
  const computer = device(t, cloud);
  await computer.login();
  // Ensure workspace exists on server
  assert.equal((await computer.run(['show'])).code, 0);

  const secretsPath = join(computer.folder, 'secrets.json');
  const writeSession = (accessToken, refreshToken, expiresAt) => {
    const cur = JSON.parse(readFileSync(secretsPath, 'utf8'));
    cur.session = JSON.stringify({
      access_token: accessToken,
      refresh_token: refreshToken,
      expires_at: expiresAt,
      user: cloud.user,
    });
    writeFileSync(secretsPath, JSON.stringify(cur), { mode: 0o600 });
  };

  const nowSec = Math.floor(Date.now() / 1000);
  // Token 1 is within the 90s refresh window, and refresh-1 has ALREADY been consumed by another CLI process!
  cloud.validTokens = new Set(['tok-2', 'tok-3']);
  cloud.onRefresh = async rt => {
    if (rt === 'refresh-consumed') {
      return { status: 400, body: { error: 'invalid_grant', error_description: 'Already Used' } };
    }
    return {
      status: 200,
      body: { access_token: 'tok-from-server', refresh_token: 'refresh-next', expires_at: nowSec + 3600, user: cloud.user },
    };
  };

  // Start persistent MCP process
  writeSession('tok-2', 'refresh-2', nowSec + 3600);
  const proc = spawn(NOTICAS_BIN, ['mcp'], {
    env: {
      ...process.env,
      NOTICAS_HOME: computer.folder,
      NOTICAS_SECRETS: 'file',
      NOTICAS_SUPABASE_URL: cloud.url,
      NOTICAS_PUBLISHABLE_KEY: TEST_PUBLISHABLE_KEY,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  t.after(() => { try { proc.kill(); } catch { /* ignore */ } });
  const lines = createInterface({ input: proc.stdout });
  const queue = [];
  let waiter = null;
  lines.on('line', line => {
    if (!line.trim()) return;
    if (waiter) {
      const w = waiter;
      waiter = null;
      w(JSON.parse(line));
    } else {
      queue.push(JSON.parse(line));
    }
  });
  const sendRpc = obj => {
    proc.stdin.write(`${JSON.stringify(obj)}\n`);
    if (queue.length > 0) return Promise.resolve(queue.shift());
    return new Promise(resolve => { waiter = resolve; });
  };

  // 1. Warm UnlockedSecretsCache with tok-2
  const firstShow = await sendRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'show', arguments: { brief: true } } });
  assert.equal(firstShow.result.isError, false);

  // 2. JSON-RPC -32600 Invalid Request framing checks (must respond immediately and never hang!)
  const missingMethod = await sendRpc({ jsonrpc: '2.0', id: 2 });
  assert.deepEqual(missingMethod, { jsonrpc: '2.0', id: 2, error: { code: -32600, message: 'Invalid Request' } });

  const numericMethod = await sendRpc({ jsonrpc: '2.0', id: 3, method: 123 });
  assert.deepEqual(numericMethod, { jsonrpc: '2.0', id: 3, error: { code: -32600, message: 'Invalid Request' } });

  const nullId = await sendRpc({ jsonrpc: '2.0', id: null, method: 'ping' });
  assert.deepEqual(nullId, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } });

  const batchReq = await sendRpc([{ jsonrpc: '2.0', id: 4, method: 'ping' }]);
  assert.deepEqual(batchReq, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } });

  // 3. Server revokes tok-2 -> MCP gets 401 and invalidates cache; writing tok-3 to secrets.json recovers immediately!
  cloud.validTokens.delete('tok-2');
  const expiredRes = await sendRpc({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'show', arguments: { brief: true } } });
  assert.equal(expiredRes.result.isError, true);
  assert.match(expiredRes.result.content[0].text, /sign-in has expired/);

  writeSession('tok-3', 'refresh-3', nowSec + 3600);
  const recoveredRes = await sendRpc({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'show', arguments: { brief: true } } });
  assert.equal(recoveredRes.result.isError, false);

  // 4. Cross-process refresh: put expiring session in cache, then another process writes tok-4 before next call
  writeSession('tok-3', 'refresh-consumed', nowSec + 30);
  // Warm cache while tok-3 is still valid if refreshed? No: write tok-3 with expires_at = nowSec + 200 first to cache it,
  // or write tok-4 directly to secrets.json and verify mtime/stamp check adopts tok-4 without touching refresh-consumed!
  cloud.validTokens.add('tok-4');
  writeSession('tok-4', 'refresh-4', nowSec + 3600);
  cloud.validTokens.delete('tok-3');
  const adoptedRes = await sendRpc({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'show', arguments: { brief: true } } });
  assert.equal(adoptedRes.result.isError, false);
  assert.equal(cloud.refreshCalls.includes('refresh-consumed'), false);

  proc.stdin.end();
});

test('open batch stdin and interactive TTY prompts do not hold FolderLock or block concurrent commands', async t => {
  const cloud = await startSimpleServer(t, email, password);
  const computer = device(t, cloud);
  await computer.login();
  const list = (await computer.run(['show'])).json.categories[0].lists[1].id;

  // 1. Spawn `noticas batch` with stdin kept open (no bytes written yet)
  const batchProc = spawn(NOTICAS_BIN, ['batch'], {
    env: {
      ...process.env,
      NOTICAS_HOME: computer.folder,
      NOTICAS_SECRETS: 'file',
      NOTICAS_SUPABASE_URL: cloud.url,
      NOTICAS_PUBLISHABLE_KEY: TEST_PUBLISHABLE_KEY,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  // Give `batchProc` 100ms to reach its blocking stdin read
  await new Promise(resolve => setTimeout(resolve, 100));

  // Concurrent `noticas show` must complete rapidly without waiting on `batchProc`
  const t0 = Date.now();
  const concurrentShow = await computer.run(['show']);
  assert.equal(concurrentShow.code, 0, concurrentShow.err);
  assert.ok(Date.now() - t0 < 5000, 'concurrent show finished without being blocked by open batch stdin');

  // Finish `batchProc` cleanly
  let batchOut = '';
  batchProc.stdout.setEncoding('utf8');
  batchProc.stdout.on('data', c => { batchOut += c; });
  const batchDone = new Promise(resolve => batchProc.on('close', resolve));
  batchProc.stdin.end(JSON.stringify([['task', 'add', list, 'From delayed batch']]));
  assert.equal(await batchDone, 0);
  assert.equal(JSON.parse(batchOut).results.length, 1);

  // 2. Spawn `noticas scope shared on` attached to a PTY via `script`, leaving the prompt unanswered
  const escapeArg = s => `'${String(s).replace(/'/g, `'\\''`)}'`;
  const cmdStr = [NOTICAS_BIN, 'scope', 'shared', 'on'].map(escapeArg).join(' ');
  const ptyProc = spawn('/usr/bin/script', ['-q', '-e', '-c', cmdStr, '/dev/null'], {
    env: {
      ...process.env,
      NOTICAS_HOME: computer.folder,
      NOTICAS_SECRETS: 'file',
      NOTICAS_SUPABASE_URL: cloud.url,
      NOTICAS_PUBLISHABLE_KEY: TEST_PUBLISHABLE_KEY,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let ptyOut = '';
  ptyProc.stdout.setEncoding('utf8');
  await new Promise(resolve => {
    const timer = setTimeout(resolve, 1500);
    ptyProc.stdout.on('data', chunk => {
      ptyOut += chunk;
      if (ptyOut.includes('Type yes to turn this on')) {
        clearTimeout(timer);
        resolve();
      }
    });
  });
  assert.match(ptyOut, /Type yes to turn this on/);

  // While the terminal prompt is sitting open, concurrent `noticas show` succeeds immediately!
  const whilePromptOpen = await computer.run(['show', list]);
  assert.equal(whilePromptOpen.code, 0, whilePromptOpen.err);
  assert.deepEqual(taskTitles(whilePromptOpen.json), ['From delayed batch']);

  const ptyDone = new Promise(resolve => ptyProc.on('close', resolve));
  ptyProc.stdin.end('no\n');
  await ptyDone;
});

test('sign-in wipes orphaned scope and cached list records when account.json is missing or corrupt', async t => {
  const cloud = await startSimpleServer(t, email, password);
  const computer = device(t, cloud);
  mkdirSync(join(computer.folder, 'lists'), { recursive: true });
  writeFileSync(join(computer.folder, 'account.json'), '{not valid json');
  writeFileSync(join(computer.folder, 'scope.json'), JSON.stringify({ sharedLists: true }));
  writeFileSync(join(computer.folder, 'lists', 'stale-list.json'), JSON.stringify({ record: { content: {} } }));

  const res = await computer.login();
  assert.equal(res.code, 0, res.err);
  assert.equal(existsSync(join(computer.folder, 'scope.json')), false, 'orphaned scope.json must be wiped on sign-in');
  assert.equal(existsSync(join(computer.folder, 'lists', 'stale-list.json')), false, 'orphaned list cache must be wiped on sign-in');
});

test('noticas image add attaches images to tasks and notes, enforces cap, 403 storage-full, scope, and offline fail-closed', async t => {
  const cloud = await startSimpleServer(t, email, password);
  const computer = device(t, cloud);
  await computer.login();

  const ws = (await computer.run(['show'])).json;
  const personalCat = ws.categories[0].id;
  const list = ws.categories[0].lists[1].id;
  const workCat = (await computer.run(['category', 'add', 'Work'])).json.id;
  const taskId = (await computer.run(['task', 'add', list, 'Task with photo'])).json.id;
  const noteId = (await computer.run(['note', 'add', list, 'Note with photo'])).json.id;

  // Use a real JPEG fixture and a minimal valid 1x1 transparent RGBA PNG fixture.
  const jpegFixture = fileURLToPath(new URL('../../../packages/core/src/starter-daisies.jpg', import.meta.url));
  const pngFixture = join(computer.folder, 'alpha.png');
  writeFileSync(
    pngFixture,
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64',
    ),
  );

  // 1. Attach JPEG to a task, verify show reports images: 1, and round-trip via `noticas image <id>`.
  const addedTask = await computer.run(['image', 'add', taskId, jpegFixture]);
  assert.equal(addedTask.code, 0, addedTask.err);
  assert.equal(addedTask.json.item, taskId);
  assert.equal(addedTask.json.width, 600);
  assert.equal(addedTask.json.height, 901);
  assert.equal((await computer.run(['show', list])).json.tasks.find(i => i.id === taskId).images, 1);

  const taskOut = join(computer.folder, 'task-out');
  const exportedTask = await computer.run(['image', taskId, '--out', taskOut]);
  assert.equal(exportedTask.code, 0, exportedTask.err);
  assert.equal(exportedTask.json.saved.length, 1);
  const taskJpeg = readFileSync(exportedTask.json.saved[0].file);
  assert.equal(taskJpeg[0], 0xff);
  assert.equal(taskJpeg[1], 0xd8);

  // 2. Attach transparent PNG to a note, verify show reports images: 1, and round-trip via `noticas image <id>`.
  const addedNote = await computer.run(['image', 'add', noteId, pngFixture]);
  assert.equal(addedNote.code, 0, addedNote.err);
  assert.equal(addedNote.json.item, noteId);
  assert.equal(addedNote.json.width, 1);
  assert.equal(addedNote.json.height, 1);
  assert.equal((await computer.run(['show', list])).json.tasks.find(i => i.id === noteId).images, 1);

  const noteOut = join(computer.folder, 'note-out');
  const exportedNote = await computer.run(['image', noteId, '--out', noteOut]);
  assert.equal(exportedNote.code, 0, exportedNote.err);
  assert.equal(exportedNote.json.saved.length, 1);
  const noteJpeg = readFileSync(exportedNote.json.saved[0].file);
  assert.equal(noteJpeg[0], 0xff);
  assert.equal(noteJpeg[1], 0xd8);

  // 3. Invalid or missing file fails cleanly without uploading.
  const filesBeforeErr = cloud.files.size;
  const badFile = join(computer.folder, 'bad.txt');
  writeFileSync(badFile, 'not an image');
  const invalidRes = await computer.run(['image', 'add', taskId, badFile]);
  assert.equal(invalidRes.code, 1);
  assert.match(invalidRes.err, /Unsupported image format/);
  const missingRes = await computer.run(['image', 'add', taskId, join(computer.folder, 'nope.png')]);
  assert.equal(missingRes.code, 1);
  assert.match(missingRes.err, /There is no file/);
  assert.equal(cloud.files.size, filesBeforeErr);

  // 4. Category scope blocks out-of-scope items without uploading.
  assert.equal((await computer.run(['scope', 'set', workCat])).code, 0);
  const scopedOut = await computer.run(['image', 'add', taskId, pngFixture]);
  assert.equal(scopedOut.code, 1);
  assert.match(scopedOut.err, /No task or note/);
  assert.equal(cloud.files.size, filesBeforeErr);
  assert.equal((await computer.run(['scope', 'set', personalCat])).code, 0);

  // 5. 403 storage-full error fails cleanly without modifying the workspace.
  cloud.beforeUpload = () => ({ status: 403, body: { message: 'storage full' } });
  const quotaRes = await computer.run(['image', 'add', taskId, pngFixture]);
  assert.equal(quotaRes.code, 1);
  assert.match(quotaRes.err, /Image storage is full\. Nothing was changed\./);
  assert.equal((await computer.run(['show', taskId])).json.images.length, 1);
  cloud.beforeUpload = null;

  // 6. Offline fails closed without uploading or changing local state.
  cloud.offline = true;
  const offlineRes = await computer.run(['image', 'add', taskId, pngFixture]);
  assert.equal(offlineRes.code, 1);
  assert.match(offlineRes.err, /could not be reached/);
  cloud.offline = false;
  assert.equal((await computer.run(['show', taskId])).json.images.length, 1);

  // 7. MAX_IMAGES_PER_ITEM (10) cap is enforced before uploading.
  for (let i = 1; i < 10; i++) {
    const r = await computer.run(['image', 'add', taskId, pngFixture]);
    assert.equal(r.code, 0, r.err);
  }
  assert.equal((await computer.run(['show', taskId])).json.images.length, 10);
  const filesAtCap = cloud.files.size;
  const overCap = await computer.run(['image', 'add', taskId, pngFixture]);
  assert.equal(overCap.code, 1);
  assert.match(overCap.err, /up to 10 images/);
  assert.equal(cloud.files.size, filesAtCap, 'must not upload when already at MAX_IMAGES_PER_ITEM');
});
