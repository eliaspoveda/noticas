import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBackupFile, decryptWorkspaceSnapshot, encryptWorkspace, initialState, newImage, parseBackup, readBackupFile } from '../../../packages/core/src/core.js';
import { withoutLessons } from '../../../packages/board/tests/fixtures.mjs';
import { sharedListsServer } from '../../../packages/board/tests/shared-lists-server.mjs';
import { device as jsDevice } from '../../../packages/board/tests/shared-lists-devices.mjs';
import { attachSharedListsHttp, execCli, startSimpleServer } from './http-supabase-mock.mjs';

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
  const file = join(computer.folder, 'export.zip');
  assert.deepEqual((await computer.run(['backup', file])).json, { saved: file, images: 1 });
  await computer.run(['list', 'delete', list]);
  assert.deepEqual((await computer.run(['backup', 'restore', file])).json, { restored: true, images: 1, uploaded: 0 });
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
  assert.equal(offline.result.content.length, 1);
  assert.match(offline.result.content[0].text, /"note": "Noticas could not be reached\. The images are kept on the server\."/);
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
  assert.equal((await second.run(['category', 'delete', (await second.run(['show'])).json.categories[2].id])).code, 0);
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
  const big = 'x'.repeat(9_900);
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

test('write_private_bytes supports bare relative filenames and status/sync/scope/backup/image print discarded-edit notices', async t => {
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
  const imgTask = initialState(cloud.user.id).categories.flatMap(category => category.lists.flatMap(each => each.tasks)).find(item => item.images).id;
  const kvPath = join(first.folder, 'workspace', `noticas.account.${cloud.user.id}.sync.v1`);
  const rawKey = new Uint8Array(Buffer.from(JSON.parse(readFileSync(join(first.folder, 'secrets.json'), 'utf8'))['workspace-key'], 'base64url'));
  const cryptoKey = await crypto.subtle.importKey('raw', rawKey, { name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);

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
