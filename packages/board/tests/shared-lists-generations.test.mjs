// A shared list's generation rises by at most 1,000 a save (the shared_list_generation_step migration), so
// someone who can edit can't run it up to the envelope's last generation and leave no save or change of key
// possible after theirs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { uid } from '../src/core.js';
import { sharedListsServer } from './shared-lists-server.mjs';
import { device, makeSharedList, pin } from './shared-lists-devices.mjs';

const envelope = generation => `v2.${generation}.AAAAAAAAAAAAAAAA.AAAA`;

// Pat's Groceries, shared with Sam, who can edit it.
async function shared(t) {
  const server = sharedListsServer();
  const [pat, sam] = await Promise.all(['pat', 'sam'].map(name => server.account(`${name}@example.com`)));
  const [hers, his] = await Promise.all([device(t, server, pat), device(t, server, sam)]);
  const category = hers.board.categories[0].id;
  hers.act({ type: 'list.add', categoryId: category, name: 'Groceries', id: 'groceries' });
  hers.act({ type: 'task.add', categoryId: category, listId: 'groceries', id: 'milk', title: 'milk' });
  await hers.round();
  const id = await hers.shared.share('groceries');
  await hers.shared.invite(id, sam.email);
  const [offer] = await his.shared.invites();
  await his.shared.accept(offer, his.board.categories[0].id);
  await his.round();
  await hers.round();
  const row = () => server.tables.noticas_shared_lists.find(entry => entry.id === id);
  const add = (target, title) => target.act({ type: 'task.add', categoryId: target.board.categories[0].id, listId: target.list('Groceries').id, title, id: title.toLowerCase() });
  return { server, pat, sam, hers, his, id, row, add };
}

test('a save that runs the generation far past the stored one is refused, and saves and changes of key go on', async t => {
  const { server, sam, hers, his, id, row, add } = await shared(t);
  const before = { ...row() };
  const save = generation => sam.client.rpc('noticas_save_shared_list', {
    p_id: id, p_expected_revision: before.revision, p_new_revision: uid(), p_epoch: before.epoch, p_ciphertext: envelope(generation),
  });
  for (const generation of [999999999999999, before.generation + 1001]) {
    const { error } = await save(generation);
    assert.equal(error?.code, '22023', `generation ${generation}`);
  }
  assert.deepEqual(row(), before, 'nothing is written');

  add(hers, 'Bread');
  await hers.round();
  await his.round();
  assert.deepEqual(his.titles('Groceries'), ['Bread', 'milk']);
  assert.equal(row().generation, before.generation + 1);

  // The owner can still take him off the list, which changes its key.
  assert.equal(await hers.shared.remove(id, sam.id), true);
  assert.equal(server.tables.noticas_list_members.some(entry => entry.list_id === id && entry.user_id === sam.id), false);
});

test('a change of key is held to the same step', async t => {
  const { pat, sam, id, row } = await shared(t);
  const before = { ...row() };
  const { error } = await pat.client.rpc('noticas_rotate_list_key', {
    p_id: id, p_expected_revision: before.revision, p_new_revision: uid(), p_new_epoch: before.epoch + 1,
    p_ciphertext: envelope(before.generation + 1001), p_grants: [], p_removed: [sam.id],
  });
  assert.equal(error?.code, '22023');
  assert.deepEqual(row(), before);
});

test('after the database goes back to an earlier copy, a device that saw later saves still saves over it', async t => {
  const server = sharedListsServer();
  const [pat, sam] = await Promise.all(['pat', 'sam'].map(name => server.account(`${name}@example.com`)));
  const list = await makeSharedList(server, pat, [sam]);
  const restored = { ...server.tables.noticas_shared_lists.find(entry => entry.id === list.id) };
  const phone = await device(t, server, sam);
  pin(phone, list);
  await phone.round();
  for (const title of ['Bread', 'Eggs', 'Rice']) {
    phone.act({ type: 'task.add', categoryId: phone.board.categories[0].id, listId: phone.list('Groceries').id, title, id: title.toLowerCase() });
    await phone.round();
  }
  const row = () => server.tables.noticas_shared_lists.find(entry => entry.id === list.id);
  assert.equal(row().generation, restored.generation + 3);

  Object.assign(row(), restored);
  await phone.round();
  assert.equal(row().generation, restored.generation + 4, 'the device saves one above the highest it saw');
  const laptop = await device(t, server, sam);
  await laptop.round();
  assert.deepEqual(laptop.titles('Groceries'), ['Rice', 'Eggs', 'Bread', 'milk']);
});
