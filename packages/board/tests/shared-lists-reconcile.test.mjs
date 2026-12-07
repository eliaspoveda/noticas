// What the owner's device does when its workspace has lost part of what it keeps about a shared list: the record
// of the people on it, or the pointer to it. Both are rebuilt from the grants on the server that the owner's own
// signing key signed, so the server can't put anyone on the list.
import test from 'node:test';
import assert from 'node:assert/strict';
import { sharedListsServer } from './shared-lists-server.mjs';
import { device } from './shared-lists-devices.mjs';

const pointer = (workspace, sharedId) => workspace.categories.flatMap(category => category.lists).find(list => list.sharedId === sharedId);

// Pat's Groceries, shared with Sam and Kim, who both have it on their boards. Every device runs on one clock.
async function shared(t) {
  let clock = Date.now();
  const now = () => clock;
  const server = sharedListsServer({ now });
  const [pat, sam, kim] = await Promise.all(['pat', 'sam', 'kim'].map(name => server.account(`${name}@example.com`)));
  const [hers, his, kims] = await Promise.all([device(t, server, pat, { now }), device(t, server, sam, { now }), device(t, server, kim, { now })]);
  const category = hers.board.categories[0].id;
  hers.act({ type: 'list.add', categoryId: category, name: 'Groceries', id: 'groceries' });
  hers.act({ type: 'task.add', categoryId: category, listId: 'groceries', id: 'milk', title: 'milk' });
  await hers.round();
  const id = await hers.shared.share('groceries');
  for (const [account, theirs] of [[sam, his], [kim, kims]]) {
    await hers.shared.invite(id, account.email);
    const [offer] = await theirs.shared.invites();
    await theirs.shared.accept(offer, theirs.board.categories[0].id);
    await theirs.round();
  }
  await hers.round();
  const row = () => server.tables.noticas_shared_lists.find(entry => entry.id === id);
  const record = () => (pointer(hers.sync.workspace, id)?.shared.members ?? []).map(member => member.email).sort();
  return { server, pat, sam, kim, hers, his, kims, id, row, record, later: ms => { clock += ms; } };
}

test('a person the owner’s record lost is put back from the grant the owner signed, and the key can change again', async t => {
  const { server, sam, kim, hers, kims, id, row, record, later } = await shared(t);
  // The record loses Sam, as when the workspace comes back from a copy made before he was added. He still
  // holds the key, so a change of key that leaves him out of it is refused.
  hers.shared.edit(workspace => ({
    ...workspace,
    categories: workspace.categories.map(category => ({
      ...category,
      lists: category.lists.map(list => list.sharedId !== id ? list
        : { ...list, shared: { ...list.shared, members: list.shared.members.filter(member => member.id !== sam.id) } }),
    })),
  }));
  // And the server shows someone else, with a grant the owner never signed for them.
  const stranger = await server.account('mallory@example.com');
  const copied = server.tables.noticas_list_members.find(entry => entry.list_id === id && entry.user_id === kim.id);
  server.tables.noticas_list_members.push({ ...copied, user_id: stranger.id });
  assert.deepEqual(record(), ['kim@example.com']);

  // Her device looks at the grants of the lists it owns every few minutes.
  await hers.round();
  later(6 * 60_000);
  await hers.round();
  assert.deepEqual(record(), ['kim@example.com', 'sam@example.com'], 'Sam is back, the stranger is not');
  const sams = pointer(hers.sync.workspace, id).shared.members.find(member => member.id === sam.id);
  assert.deepEqual([sams.role, sams.publicKey], ['editor', sam.keys.publicKey]);
  assert.deepEqual((await hers.shared.people(id)).map(person => person.email).sort(), ['kim@example.com', 'sam@example.com']);

  // With the stranger gone from the server, Kim can be removed: the new key goes to Sam, whom the record names again.
  server.tables.noticas_list_members = server.tables.noticas_list_members.filter(entry => entry.user_id !== stranger.id);
  assert.equal(await hers.shared.remove(id, kim.id), true);
  assert.equal(row().epoch, 2);
  assert.deepEqual(record(), ['sam@example.com']);
  await kims.round();
  assert.equal(kims.list('Groceries'), undefined);
});

test('a list whose pointer the owner’s workspace lost comes back to the board with its people, and can be managed again', async t => {
  const { server, pat, sam, hers, his, id, row, record, later } = await shared(t);
  // An invite to an address that has no account waits too.
  assert.equal(await hers.shared.invite(id, 'lee@example.com'), 'pending');
  await hers.round();
  hers.shared.edit(workspace => ({
    ...workspace,
    categories: workspace.categories.map(category => ({ ...category, lists: category.lists.filter(list => list.sharedId !== id) })),
  }));
  hers.board = hers.shared.board();
  await hers.round();
  assert.equal(hers.list('Groceries'), undefined);

  // A list made a moment ago may be one that another of her devices is still sharing: it is left alone.
  assert.deepEqual(await hers.shared.invites(), []);
  assert.equal(pointer(hers.sync.workspace, id), undefined);

  later(6 * 60_000);
  assert.deepEqual(await hers.shared.invites(), []);
  await hers.round();
  assert.deepEqual(hers.titles('Groceries'), ['milk']);
  // The notice names the invites that were cancelled, so she can send them again.
  assert.deepEqual(hers.notices.map(notice => [notice.kind, notice.name, notice.cancelled]), [['restored', 'Groceries', ['lee@example.com']]]);
  const { phrases } = await import('../src/text.js');
  assert.match(phrases.sharedRestored('Groceries', ['lee@example.com']), /lee@example\.com/);
  const restored = pointer(hers.sync.workspace, id);
  assert.deepEqual([restored.shared.owner, restored.shared.signingKey, restored.shared.epoch], [pat.id, pat.keys.signingPublicKey, row().epoch]);
  assert.deepEqual(record(), ['kim@example.com', 'sam@example.com']);
  // The waiting invite is named by nothing she signed, so it is cancelled rather than finished on the server's word.
  assert.deepEqual(server.tables.noticas_list_invites.filter(entry => entry.list_id === id), []);

  // She can edit it, remove someone and delete it for everyone again.
  hers.act({ type: 'task.add', categoryId: hers.board.categories[0].id, listId: hers.list('Groceries').id, id: 'bread', title: 'Bread' });
  await hers.round();
  await his.round();
  assert.deepEqual(his.titles('Groceries'), ['Bread', 'milk']);
  assert.equal(await hers.shared.remove(id, sam.id), true);
  assert.equal(await hers.shared.deleteForEveryone(id), true);
  assert.equal(row(), undefined);
});

test('a server that shows an old key version can’t put back someone the owner removed', async t => {
  const { server, sam, hers, id, row, record, later } = await shared(t);
  const old = server.tables.noticas_list_members.find(entry => entry.list_id === id && entry.user_id === sam.id);
  assert.equal(await hers.shared.remove(id, sam.id), true);
  assert.equal(row().epoch, 2);
  assert.deepEqual(record(), ['kim@example.com']);
  // The server goes back to the list as it was before: the old version of the key, with Sam's grant from then,
  // which the owner did sign.
  row().epoch = 1;
  for (const entry of server.tables.noticas_list_members.filter(each => each.list_id === id)) entry.epoch = 1;
  server.tables.noticas_list_members.push({ ...old });
  await hers.round();
  later(6 * 60_000);
  await hers.round();
  assert.deepEqual(record(), ['kim@example.com'], 'Sam stays off the record');
});
