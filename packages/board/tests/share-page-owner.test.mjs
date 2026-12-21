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

test('after an invite the page says what it did and picks out the row of the person it was for', async () => {
  const { shareDialogHTML } = await import('../src/sharing.js');
  const people = [
    { id: 'a', email: 'pat@example.com', name: 'Pat', state: 'accepted' },
    { id: 'b', email: 'sam@example.com', name: '', state: 'invited' },
  ];
  const quiet = shareDialogHTML({ list: { name: 'Groceries' }, shared: true, owner: true, people });
  assert.match(quiet, /<p role="status" class="share-notice" hidden><\/p>/);
  assert.doesNotMatch(quiet, /share-person-highlight/);
  const page = shareDialogHTML({ list: { name: 'Groceries' }, shared: true, owner: true, people, notice: 'sam@example.com is <already> invited.', highlight: 'sam@example.com' });
  assert.match(page, /<p role="status" class="share-notice">sam@example.com is &lt;already&gt; invited.<\/p>/);
  assert.equal(page.match(/share-person-highlight/g).length, 1);
  assert.match(page, /share-person-highlight">\s*<span>sam@example.com/);
});

test('inviting someone already on the list says where they stand', async () => {
  const { phrases: p } = await import('../src/text.js');
  assert.equal(p.shareAlready('Pat (pat@example.com)', 'accepted'), 'Pat (pat@example.com) is already on this list.');
  assert.equal(p.shareAlready('sam@example.com', 'invited'), 'sam@example.com is already invited. The list reaches them once they accept.');
  assert.match(p.shareAlready('kim@example.com', 'pending'), /^kim@example.com is already invited. They are not on Noticas yet/);
});

test('an invite says how many more are waiting after it', async () => {
  const { phrases: p } = await import('../src/text.js');
  assert.equal(p.invitesWaiting(1), '1 more invite after this one.');
  assert.equal(p.invitesWaiting(3), '3 more invites after this one.');
});

test('the share dialogs show You (Owner), inline invite row, Stop sharing for multiple members, and Leave for recipients', async () => {
  const { shareDialogHTML, shareCategoryDialogHTML } = await import('../src/sharing.js');
  const two = [
    { id: 'a', email: 'pat@example.com', name: 'Pat', state: 'accepted' },
    { id: 'b', email: 'sam@example.com', name: '', state: 'invited' },
  ];
  const ownedList = shareDialogHTML({ list: { name: 'Groceries' }, shared: true, owner: true, people: two, from: '' });
  assert.match(ownedList, /share-person-owner.*You.*Owner/s);
  assert.match(ownedList, /share-invite-row.*id="share-email".*id="share-submit">Invite/s);
  assert.match(ownedList, /id="share-stop">Stop sharing…/);
  assert.doesNotMatch(ownedList, /id="share-delete"/);

  const memberList = shareDialogHTML({ list: { name: 'Groceries' }, shared: true, owner: false, people: null, from: 'Pat' });
  assert.match(memberList, /Only the owner can add or remove people\./);
  assert.match(memberList, /id="share-leave">Leave list…/);

  const unsharedCat = shareCategoryDialogHTML({ category: { name: 'Home' }, shared: false, owner: true, people: null, askName: true });
  assert.doesNotMatch(unsharedCat, /class="share-caveat"/);
  assert.match(unsharedCat, /id="share-own-name"/);
  const repeatingCat = shareCategoryDialogHTML({
    category: { name: 'Home', lists: [{ tasks: [{ done: false, reminder: { date: '2026-06-01', repeat: { every: 1, unit: 'day' } } }] }] },
    shared: false, owner: true, people: null,
  });
  assert.match(repeatingCat, /class="share-caveat"/);

  const memberCat = shareCategoryDialogHTML({ category: { name: 'Home' }, shared: true, owner: false, people: null, from: 'Pat' });
  assert.match(memberCat, /Only the owner can add or remove people\./);
  assert.match(memberCat, /id="share-leave">Leave category…/);
});
