// What an account is called: the rules for a name, where the people it shares lists with see it, and the emails
// and pushes that carry it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ACCOUNT_NAME_LIMIT, accountName } from '../src/core.js';
import { inviteMessage, sendInviteEmail } from '../../../supabase/functions/invite-email/invite-email.ts';
import { noticeMessage, noticePush, sendShareNotice } from '../../../supabase/functions/invite-email/share-notice.ts';
import { sharedListsServer } from './shared-lists-server.mjs';
import { device } from './shared-lists-devices.mjs';

const site = 'https://noticas.example';
const token = `${'ab'.repeat(32)}${'cd'.repeat(16)}`;

test('a name is tidied, and one that could carry a link or an address into an email is refused', () => {
  assert.equal(accountName('  Pat   Smith \n'), 'Pat Smith');
  for (const name of ['J.R.R. Tolkien', 'Anne-Marie O’Neil', 'María José', '李小龙', 'Dr. Who', 'Sam (work)']) assert.equal(accountName(name), name);
  // No name at all is '', which takes a name away.
  for (const none of ['', '   ', undefined, null, 7, {}]) assert.equal(accountName(none), '');
  for (const bad of [
    'x'.repeat(ACCOUNT_NAME_LIMIT + 1), 'pat@example.com', 'Win at bit.ly', 'www.example.com', 'http://x', 'a/b', 'a\\b',
    '<b>Pat</b>', 'Pat\u0000Smith', 'Free prizes: click',
    // A phone number: more digits than a name has.
    'Call 0800 123 456', 'Bank +1 (555) 010-9999', '٠٨٠٠١٢٣',
  ]) assert.equal(accountName(bad), null, bad);
  for (const name of ['Pat 2', 'R2-D2', 'Agent 1984']) assert.equal(accountName(name), name);
  assert.equal(accountName('x'.repeat(ACCOUNT_NAME_LIMIT)), 'x'.repeat(ACCOUNT_NAME_LIMIT));
  // Counted in characters, not in the units a string holds them in.
  assert.equal(accountName('😀'.repeat(ACCOUNT_NAME_LIMIT)), '😀'.repeat(ACCOUNT_NAME_LIMIT));
});

test('the account keeps its name beside its keys, and one that breaks the rules counts as none', async () => {
  const { accountNameOf, accountNameUpdate } = await import('../src/account-keys.js');
  assert.equal(accountNameOf({ user_metadata: { noticas_name: ' Pat  Smith ' } }), 'Pat Smith');
  for (const user of [null, {}, { user_metadata: {} }, { user_metadata: { noticas_name: 'pat@example.com' } }, { user_metadata: { noticas_name: 3 } }]) {
    assert.equal(accountNameOf(user), '');
  }
  assert.deepEqual(accountNameUpdate('Pat Smith'), { data: { noticas_name: 'Pat Smith' } });
  // Taking the name away saves an empty one, which leaves the account's other fields as they are.
  assert.deepEqual(accountNameUpdate(''), { data: { noticas_name: '' } });
});

test('an invite email from someone with a name leads with it and still gives their address', async () => {
  const named = inviteMessage({ from: 'pat@example.com', fromName: 'Pat Smith', to: 'sam@example.com', site, token });
  // The subject is what a mail program shows first: the name never stands there without the address that was checked.
  assert.equal(named.subject, 'Pat Smith (pat@example.com) invited you to a list on Noticas');
  assert.ok(named.text.startsWith('Pat Smith (pat@example.com) wants to share a list with you'));
  assert.ok(named.html.includes('<strong>Pat Smith</strong> (pat@example.com) wants to share'));
  assert.ok(named.text.includes('If you don\'t know Pat Smith, you can ignore this email.'));
  // Without a name the email is as it was.
  const plain = inviteMessage({ from: 'pat@example.com', fromName: null, to: 'sam@example.com', site, token });
  assert.equal(plain.subject, 'pat@example.com invited you to a list on Noticas');
  assert.ok(plain.text.startsWith('pat@example.com wants to share') && !plain.text.includes('('.concat('pat@example.com)')));
  // A name can't carry markup into the email.
  const { html } = inviteMessage({ from: 'pat@example.com', fromName: 'Pat & <i>co</i>', to: 'sam@example.com', site, token });
  assert.ok(html.includes('Pat &amp; &lt;i&gt;co&lt;/i&gt;') && !html.includes('<i>co</i>'));

  const mails = [];
  const store = { async claim() { return { sender_email: 'pat@example.com', stop_token: token }; }, async release() {} };
  const invite = { sender: 'pat-id', senderName: 'Pat Smith', listId: '0b0e6f0e-8f0c-4a55-9d0e-0d5c1f3a2b4c', email: 'sam@example.com' };
  await sendInviteEmail(store, async mail => { mails.push(mail); return true; }, invite, { site, stopEndpoint: 'https://project.example/functions/v1/invite-email' });
  assert.deepEqual([mails[0].subject, mails[0].replyTo], ['Pat Smith (pat@example.com) invited you to a list on Noticas', 'pat@example.com']);
});

test('the notices name the other person, in the email with their address', async () => {
  const notice = { recipient_id: 'pat-id', recipient_email: 'pat@example.com', other_email: 'sam@example.com' };
  assert.deepEqual(JSON.parse(noticePush('accepted', notice, 'Sam Lee')), { v: 1, kind: 'share', notice: 'accepted', owner: 'pat-id', from: 'sam@example.com', name: 'Sam Lee' });
  assert.equal(JSON.parse(noticePush('accepted', notice, null)).name, undefined);
  assert.ok(noticeMessage('accepted', 'sam@example.com', site, 'Sam Lee').text.startsWith('Sam Lee (sam@example.com) accepted your invite'));
  assert.ok(noticeMessage('ready', 'pat@example.com', site, 'Pat Smith').text.startsWith('The list Pat Smith (pat@example.com) shared with you is ready.'));
  assert.ok(noticeMessage('ready', 'pat@example.com', site).text.startsWith('The list pat@example.com shared with you is ready.'));

  const mails = [];
  const store = { async claim() { return notice; }, async release() {}, async subscriptions() { return []; }, async forget() {} };
  const request = { caller: 'sam-id', callerName: 'Sam Lee', listId: '0b0e6f0e-8f0c-4a55-9d0e-0d5c1f3a2b4c', kind: 'accepted', userId: null };
  assert.deepEqual(await sendShareNotice(store, { push: null, deliver: async mail => { mails.push(mail); return true; } }, request, site), { sent: 'email' });
  assert.ok(mails[0].text.includes('Sam Lee (sam@example.com)'));
});

test('people on a shared list see each other’s names once the list is accepted, and nobody’s before', async t => {
  const server = sharedListsServer();
  const [pat, sam] = await Promise.all([server.account('pat@example.com'), server.account('sam@example.com')]);
  server.users.get(pat.id).name = 'Pat Smith';
  server.users.get(sam.id).name = 'Sam Lee';
  const [hers, his] = await Promise.all([device(t, server, pat), device(t, server, sam)]);
  const category = hers.board.categories[0].id;
  hers.act({ type: 'list.add', categoryId: category, name: 'Groceries', id: 'groceries' });
  await hers.round();
  const id = await hers.shared.share('groceries', { email: 'sam@example.com' });
  await hers.round();

  // Inviting an address doesn't tell her who is behind it. He is told who the invite is from.
  assert.deepEqual((await hers.shared.people(id)).map(person => [person.email, person.state, person.name]), [['sam@example.com', 'invited', undefined]]);
  const [offer] = await his.shared.invites();
  assert.deepEqual([offer.from, offer.fromName], ['pat@example.com', 'Pat Smith']);
  assert.deepEqual([...await his.shared.names(id)], [[pat.id, 'Pat Smith']]);

  await his.shared.accept(offer, his.board.categories[0].id);
  await his.round();
  assert.deepEqual((await hers.shared.people(id)).map(person => [person.email, person.state, person.name]), [['sam@example.com', 'accepted', 'Sam Lee']]);
  assert.deepEqual(new Map(await his.shared.names(id)), new Map([[pat.id, 'Pat Smith'], [sam.id, 'Sam Lee']]));

  // A name that breaks the rules reaches nobody, and someone off the list is told nothing.
  server.users.get(sam.id).name = 'Sam at bit.ly';
  assert.equal((await hers.shared.people(id))[0].name, undefined);
  const kim = await server.account('kim@example.com');
  const theirs = await device(t, server, kim);
  assert.deepEqual([...await theirs.shared.names(id)], []);
});

test('an invite to an address without an account says who it is from by name, and so do the notices', async t => {
  let clock = Date.now();
  const server = sharedListsServer();
  const pat = await server.account('pat@example.com');
  server.users.get(pat.id).name = 'Pat Smith';
  const hers = await device(t, server, pat, { now: () => clock });
  hers.act({ type: 'list.add', categoryId: hers.board.categories[0].id, name: 'Groceries', id: 'groceries' });
  await hers.round();
  await hers.shared.share('groceries', { email: 'sam@example.com' });
  await hers.round();
  assert.deepEqual(server.mail.sent.map(mail => [mail.to, mail.from, mail.name]), [['sam@example.com', 'pat@example.com', 'Pat Smith']]);

  const sam = await server.account('sam@example.com');
  server.users.get(sam.id).name = 'Sam Lee';
  const his = await device(t, server, sam, { now: () => clock });
  const [offer] = await his.shared.invites();
  assert.deepEqual([offer.unnamed, offer.from, offer.fromName], [true, 'pat@example.com', 'Pat Smith']);
  await his.shared.accept(offer, his.board.categories[0].id);
  await his.shared.invites();
  clock += 61_000;
  // The grant, and the notice that follows it, finish in the background of a check.
  for (let count = 0; count < 10 && server.mail.notices.length < 2; count++) await hers.round(1);
  assert.deepEqual(server.mail.notices.map(notice => [notice.kind, notice.name]), [['accepted', 'Sam Lee'], ['ready', 'Pat Smith']]);
  // The list arrives by itself, and the notice of it names her.
  clock += 61_000;
  await his.round();
  await his.shared.invites(his.board.categories[0].id);
  await his.round();
  assert.deepEqual(his.notices.map(notice => [notice.kind, notice.from, notice.fromName]), [['joined', 'pat@example.com', 'Pat Smith']]);
});

test('the share page shows a name with the address beside it, and asks an account without a name for one', async () => {
  const { shareDialogHTML, shareRemoveHTML } = await import('../src/sharing.js');
  const { phrases: p } = await import('../src/text.js');
  const sam = { id: 'sam-id', email: 'sam@example.com', role: 'editor', state: 'accepted', name: 'Sam <Lee>' };
  const kim = { id: 'kim-id', email: 'kim@example.com', role: 'editor', state: 'accepted' };
  const page = shareDialogHTML({ list: { name: 'Groceries' }, shared: true, owner: true, people: [sam, kim], from: '', askName: true });
  assert.ok(page.includes('<span>Sam &lt;Lee&gt;<span class="share-address">sam@example.com</span></span>'));
  assert.ok(page.includes('aria-label="Remove Sam &lt;Lee&gt;"'));
  assert.ok(page.includes('<span>kim@example.com</span>') && page.includes('aria-label="Remove kim@example.com"'));
  assert.match(page, /id="share-own-name"[^>]*maxlength="50"/);
  assert.ok(!shareDialogHTML({ list: { name: 'Groceries' }, shared: true, owner: true, people: [kim], from: '' }).includes('share-own-name'));
  assert.match(shareRemoveHTML({ name: 'Groceries' }, sam), /Sam &lt;Lee&gt; \(sam@example\.com\) will lose access to “Groceries”/);
  // Who a list is from, where someone decides about it: the name with the address, or whichever there is.
  assert.equal(p.person('Pat Smith', 'pat@example.com'), 'Pat Smith (pat@example.com)');
  assert.equal(p.person('', 'pat@example.com'), 'pat@example.com');
  assert.equal(p.invited(p.person('Pat Smith', 'pat@example.com'), 'Groceries'), 'Pat Smith (pat@example.com) shared “Groceries” with you.');
  const received = shareDialogHTML({ list: { name: 'Groceries' }, shared: true, owner: false, people: null, from: p.person('Pat Smith', 'pat@example.com') });
  assert.match(received, /id="share-from">Pat Smith \(pat@example\.com\) shared this list with you\./);
});
