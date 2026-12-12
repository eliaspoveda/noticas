// The command line is one more device: it syncs the lists an account shares with other people, so the reminders
// it publishes stay right, and leaves them out of what its commands show and change.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { validateState } from '../../../packages/core/src/core.js';
import { memoryRecordStore } from '../../../packages/board/tests/memory-record-store.mjs';
import { sharedListsServer } from '../../../packages/board/tests/shared-lists-server.mjs';
import { device, makeSharedList, memoryStorage, pin, task } from '../../../packages/board/tests/shared-lists-devices.mjs';
import { attachSharedListsHttp } from './http-supabase-mock.mjs';

test('the command line syncs a shared list, keeps it out of its commands, and publishes the reminders on its tasks', async t => {
  const server = sharedListsServer();
  const http = await attachSharedListsHttp(t, server);
  const [pat, sam] = await Promise.all([server.account('pat@example.com'), server.account('sam@example.com')]);
  const list = await makeSharedList(server, pat, [sam], { tasks: [task('milk'), task('eggs')] });
  const app = await device(t, server, sam);
  pin(app, list);
  await app.round();
  const category = app.board.categories[0].id, shared = app.list('Groceries').id, own = app.board.categories[0].lists[0];
  app.act({ type: 'task.reminder', categoryId: category, listId: shared, taskId: 'milk', reminder: { date: '2031-05-06', time: '07:30' } });
  await app.round();

  const cli = await http.computer(sam);
  const shown = (await cli.run('show')).json;
  const names = shown.categories.flatMap(each => each.lists.map(each => each.name));
  assert.equal(names.includes('Groceries'), false, 'a shared list is not shown');
  assert.equal(JSON.stringify(shown).includes('milk'), false);
  assert.match((await cli.run('status')).json.sharedLists, /^Off: commands and AI agents don’t show or change the list you share with other people, which is still kept in sync here\./);
  assert.equal(readdirSync(join(cli.folder, 'lists')).length, 1, 'the list is held on this computer');

  // A change the command line makes replaces the whole schedule: the reminder on the shared task stays in it.
  const added = await cli.run('task', 'add', own.id, 'Call the bank', '--date', '2031-05-07');
  assert.equal(added.code, 0, added.err);
  assert.equal(server.schedules.get(sam.id).reminders.length, 2);
  await app.round();
  assert.deepEqual(app.titles('Groceries'), ['milk', 'eggs'], 'the pointer is still in the workspace, where it was');
  assert.equal(app.board.categories[0].lists.at(-1).sharedId, list.id);
  assert.deepEqual(app.list('Groceries').tasks[0].reminder, { date: '2031-05-06', time: '07:30' });
  assert.equal(app.list(own.name).tasks.some(item => item.title === 'Call the bank'), true);

  // Someone else finishes the shared task: the next schedule the command line publishes no longer has it.
  const hers = await device(t, server, pat);
  pin(hers, list);
  await hers.round();
  hers.act({ type: 'task.toggle', categoryId: hers.board.categories[0].id, listId: hers.list('Groceries').id, taskId: 'milk' });
  await hers.round();
  assert.equal((await cli.run('task', 'add', own.id, 'Water the plants', '--date', '2031-05-08')).code, 0);
  assert.equal(server.schedules.get(sam.id).reminders.length, 2, 'two of his own, none for the finished task');

  // The category that holds the shared list can't be deleted from here, and nothing changes.
  const refused = await cli.run('category', 'delete', shown.categories[0].id);
  assert.equal(refused.code, 1);
  assert.match(refused.err, /holds a list you share with other people/);
  await app.round();
  assert.equal(app.board.categories[0].id, category);
  assert.deepEqual(app.list('Groceries').tasks.map(item => [item.title, item.done]), [['milk', true], ['eggs', false]]);
});

test('the command line leaves sharing that was interrupted in the app for the app to finish', async t => {
  const server = sharedListsServer();
  const http = await attachSharedListsHttp(t, server);
  const pat = await server.account('pat@example.com');
  const storage = memoryStorage(), store = memoryRecordStore();
  const app = await device(t, server, pat, { storage, store });
  const category = app.board.categories[0].id;
  app.act({ type: 'list.add', categoryId: category, name: 'Trip', id: 'trip' });
  app.act({ type: 'task.add', categoryId: category, listId: 'trip', id: 'tickets', title: 'Tickets' });
  server.failure = call => call.rpc === 'noticas_create_shared_list' ? { message: 'Failed to fetch' } : undefined;
  await assert.rejects(app.shared.share('trip'));
  server.failure = null;

  const cli = await http.computer(pat);
  const shown = (await cli.run('show')).json;
  const own = shown.categories[0].lists[0];
  assert.equal((await cli.run('task', 'add', own.id, 'Pack')).code, 0);
  await app.round();
  assert.ok(validateState(structuredClone(app.board)));
  assert.ok(app.board.categories[0].lists.some(l => l.id === 'trip'));
});
