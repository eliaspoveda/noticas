// The line on the Share page of a list someone else owns. After its owner deleted it for themself, the list is
// someone else's who may not have shared it with this person, so the line says who owns it instead.
import test from 'node:test';
import assert from 'node:assert/strict';

const received = async (from, handedOver) => {
  const { shareDialogHTML } = await import('../src/sharing.js');
  const page = shareDialogHTML({ list: { name: 'Groceries' }, shared: true, owner: false, people: null, from, ...(handedOver === undefined ? {} : { handedOver }) });
  return /id="share-from">([^<]*)</.exec(page)[1];
};

test('a list that never changed hands says who shared it, with the name beside the address when there is one', async () => {
  const { phrases: p } = await import('../src/text.js');
  assert.equal(await received(p.person('Pat Smith', 'pat@example.com')), 'Pat Smith (pat@example.com) shared this list with you.');
  assert.equal(await received(p.person('', 'pat@example.com'), false), 'pat@example.com shared this list with you.');
  assert.equal(await received(p.person('', undefined)), 'This list was shared with you.');
});

test('a list that changed hands says who owns it, in words that stay true whoever shared it first', async () => {
  const { phrases: p } = await import('../src/text.js');
  assert.equal(await received(p.person('Sam Lee', 'sam@example.com'), true), 'This list is shared with you. Sam Lee (sam@example.com) owns it.');
  assert.equal(await received(p.person('', 'sam@example.com'), true), 'This list is shared with you. sam@example.com owns it.');
  // With no address known, the line is the one it always was, which is true either way.
  assert.equal(await received(p.person('', undefined), true), 'This list was shared with you.');
  // The same words fill in the name once the server has said it.
  assert.equal(p.sharedFrom(p.person('Sam Lee', 'sam@example.com'), true), 'This list is shared with you. Sam Lee (sam@example.com) owns it.');
  assert.equal(p.sharedFrom('pat@example.com', false), 'pat@example.com shared this list with you.');
});

test('the name and address can’t carry markup into the line', async () => {
  assert.equal(await received('Sam <b>Lee</b> (sam@example.com)', true), 'This list is shared with you. Sam &lt;b&gt;Lee&lt;/b&gt; (sam@example.com) owns it.');
});
