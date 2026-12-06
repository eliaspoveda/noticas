// The email to someone invited at an address that has no account: the function that sends it, and the screen
// behind its stop link.
import test from 'node:test';
import assert from 'node:assert/strict';
import { inviteAddress, inviteMessage, isListId, sendInviteEmail, signUpLink, stopLink } from '../../../supabase/functions/invite-email/invite-email.ts';
import { inviteEmailStopHTML, stopInviteEmails } from '../src/invite-email-stop.js';

const site = 'https://noticas.example';
const places = { site, stopEndpoint: 'https://project.example/functions/v1/invite-email' };
const token = `${'ab'.repeat(32)}${'cd'.repeat(16)}`;
const invite = { sender: 'pat-id', listId: '0b0e6f0e-8f0c-4a55-9d0e-0d5c1f3a2b4c', email: 'sam@example.com' };

function fakeStore(claimed) {
  const calls = { claims: [], released: [] };
  return {
    calls,
    async claim(...args) { calls.claims.push(args); return claimed; },
    async release(...args) { calls.released.push(args); },
  };
}

test('an invite email names who invited, where to sign up and how to get no more, and nothing about the list', async () => {
  const store = fakeStore({ sender_email: 'pat@example.com', stop_token: token });
  const mails = [];
  assert.deepEqual(await sendInviteEmail(store, async mail => { mails.push(mail); return true; }, invite, places), { sent: true });
  assert.deepEqual(store.calls, { claims: [['pat-id', invite.listId, 'sam@example.com']], released: [] });
  const [mail] = mails;
  assert.deepEqual([mail.to, mail.replyTo, mail.subject], ['sam@example.com', 'pat@example.com', 'pat@example.com invited you to a list on Noticas']);
  for (const body of [mail.text, mail.html]) {
    assert.ok(body.includes('pat@example.com') && body.includes('sam@example.com'));
    assert.ok(body.includes(signUpLink(site)) && body.includes(stopLink(site, token)));
    assert.ok(!body.includes(invite.listId), 'the list is not named, by ID either');
  }
  assert.deepEqual(mail.headers, {
    'List-Unsubscribe': `<${places.stopEndpoint}?stop=${token}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  });
  assert.equal(mail.key, `noticas-invite/${invite.listId}/${'ab'.repeat(16)}`);
  assert.ok(!mail.key.includes('sam'), 'the key the provider sees does not hold the address');
});

test('no email goes when the database says none is due', async () => {
  const store = fakeStore(null);
  assert.deepEqual(await sendInviteEmail(store, async () => assert.fail('nothing is sent'), invite, places), { sent: false });
  assert.deepEqual(store.calls.released, []);
});

test('an email the provider doesn’t take is given back for a later try', async () => {
  for (const deliver of [async () => false, async () => { throw new Error('offline'); }]) {
    const store = fakeStore({ sender_email: 'pat@example.com', stop_token: token });
    await assert.rejects(sendInviteEmail(store, deliver, invite, places));
    assert.deepEqual(store.calls.released, [['pat-id', invite.listId, 'sam@example.com']]);
  }
});

test('addresses in the email can’t carry markup', () => {
  const { html, text } = inviteMessage({ from: '"<b>pat</b>"@example.com', to: 'sam&co@example.com', site, token });
  assert.ok(!html.includes('<b>pat</b>') && html.includes('&lt;b&gt;pat&lt;/b&gt;') && html.includes('sam&amp;co@example.com'));
  assert.ok(text.includes('"<b>pat</b>"@example.com'));
});

test('the function takes a list ID and one address, as the database keeps it', () => {
  assert.equal(inviteAddress(' Sam@Example.com '), 'sam@example.com');
  for (const bad of ['', 'sam', 'sam@', 'a b@example.com', 'a@b@c', `${'a'.repeat(320)}@example.com`, null, 7, ['sam@example.com']]) assert.equal(inviteAddress(bad), null);
  assert.ok(isListId(invite.listId));
  for (const bad of ['', 'groceries', `${invite.listId}x`, null, 7]) assert.ok(!isListId(bad));
});

test('the stop link asks first, and says what became of it', async () => {
  const requests = [];
  const answer = (status, ok = status < 300) => async (url, options) => { requests.push([url, options.method]); return { ok, status }; };
  const endpoint = places.stopEndpoint;
  assert.equal(await stopInviteEmails(token, { endpoint, fetch: answer(200) }), 'stopped');
  assert.deepEqual(requests, [[`${endpoint}?stop=${token}`, 'POST']]);
  assert.equal(await stopInviteEmails('not a token', { endpoint, fetch: answer(400) }), 'invalid');
  assert.equal(requests[1][0], `${endpoint}?stop=not%20a%20token`);
  assert.equal(await stopInviteEmails(token, { endpoint, fetch: answer(500) }), 'failed');
  assert.equal(await stopInviteEmails(token, { endpoint, fetch: async () => { throw new Error('offline'); } }), 'failed');

  const asking = inviteEmailStopHTML();
  assert.ok(asking.includes('Stop invite emails?') && asking.includes('data-invite-stop="confirm"') && asking.includes('Cancel'));
  const done = inviteEmailStopHTML('stopped');
  assert.ok(done.includes('no more invite emails') && !done.includes('data-invite-stop="confirm"'));
  assert.ok(!inviteEmailStopHTML('invalid').includes('data-invite-stop="confirm"'));
  const failed = inviteEmailStopHTML('failed');
  assert.ok(failed.includes('role="alert"') && failed.includes('data-invite-stop="confirm"'), 'a failed try can be made again');
});
