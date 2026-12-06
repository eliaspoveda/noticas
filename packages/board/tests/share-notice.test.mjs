// The two notices about an invite that was accepted before the list could reach the person: the function that
// sends them. What the apps ask for is in shared-lists-invites.test.mjs, what a browser shows in
// service-worker.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isNoticeKind, noticeMessage, noticePush, sendShareNotice } from '../../../supabase/functions/invite-email/share-notice.ts';

const site = 'https://noticas.example';
const listId = '0b0e6f0e-8f0c-4a55-9d0e-0d5c1f3a2b4c';
const request = { caller: 'sam-id', listId, kind: 'accepted', userId: null };
const notice = { recipient_id: 'pat-id', recipient_email: 'pat@example.com', other_email: 'sam@example.com' };
const browser = name => ({ endpoint: `https://push.example/${name}`, p256dh: 'key', auth: 'auth' });

function fakeStore(claimed, subscriptions = []) {
  const calls = { claims: [], released: [], forgotten: [] };
  return {
    calls,
    async claim(asked) { calls.claims.push(asked); return claimed; },
    async release(asked) { calls.released.push(asked); },
    async subscriptions(user) { assert.equal(user, claimed.recipient_id); return subscriptions; },
    async forget(endpoints) { calls.forgotten.push(...endpoints); },
  };
}
const noMail = async () => assert.fail('no email is sent');

test('a notice goes as a push to the account’s browsers, and no email is sent when one takes it', async () => {
  const store = fakeStore(notice, [browser('gone'), browser('phone'), browser('offline')]);
  const pushed = [];
  const push = async (subscription, message) => {
    pushed.push([subscription.endpoint, JSON.parse(message)]);
    if (subscription.endpoint.endsWith('offline')) throw new Error('offline');
    return subscription.endpoint.endsWith('gone') ? 410 : 201;
  };
  assert.deepEqual(await sendShareNotice(store, { push, deliver: noMail }, request, site), { sent: 'push' });
  assert.deepEqual(store.calls.claims, [request]);
  assert.equal(pushed.length, 3);
  assert.deepEqual(pushed[1][1], { v: 1, kind: 'share', notice: 'accepted', owner: 'pat-id', from: 'sam@example.com' });
  // A browser that unsubscribed is not asked again; one that didn't answer is kept.
  assert.deepEqual(store.calls.forgotten, ['https://push.example/gone']);
  assert.deepEqual(store.calls.released, []);
});

test('an account no browser of which takes the push gets an email, which says who and not which list', async () => {
  for (const [subscriptions, push] of [[[], async () => 201], [[browser('gone')], async () => 404], [[browser('phone')], null]]) {
    for (const kind of ['accepted', 'ready']) {
      const store = fakeStore(notice, subscriptions);
      const mails = [];
      const deliver = async mail => { mails.push(mail); return true; };
      assert.deepEqual(await sendShareNotice(store, { push, deliver }, { ...request, kind }, site), { sent: 'email' });
      const [mail] = mails;
      assert.equal(mail.to, 'pat@example.com');
      assert.equal(mail.subject, kind === 'accepted' ? 'Your invite on Noticas was accepted' : 'Your shared list on Noticas is ready');
      assert.equal(mail.key, `noticas-notice/${kind}/${listId}/pat-id`);
      assert.equal(mail.replyTo, undefined);
      for (const body of [mail.text, mail.html]) {
        assert.ok(body.includes('sam@example.com') && body.includes(site));
        assert.ok(!body.includes(listId), 'the list is not named, by ID either');
      }
      assert.deepEqual(store.calls.released, []);
    }
  }
});

test('nothing is sent when the database says no notice is due', async () => {
  const store = fakeStore(null);
  assert.deepEqual(await sendShareNotice(store, { push: async () => assert.fail('nothing is pushed'), deliver: noMail }, request, site), { sent: false });
  assert.deepEqual(store.calls.released, []);
});

test('a notice that neither a browser nor the email provider takes is given back for a later try', async () => {
  for (const deliver of [async () => false, async () => { throw new Error('offline'); }]) {
    const store = fakeStore(notice, [browser('phone')]);
    await assert.rejects(sendShareNotice(store, { push: async () => 500, deliver }, request, site));
    assert.deepEqual(store.calls.released, [request]);
    assert.deepEqual(store.calls.forgotten, []);
  }
});

test('the notice email can’t carry markup, and only the two notices are known', () => {
  const { html, text } = noticeMessage('ready', '"<b>pat</b>"@example.com', site);
  assert.ok(!html.includes('<b>pat</b>') && html.includes('&lt;b&gt;pat&lt;/b&gt;'));
  assert.ok(text.includes('"<b>pat</b>"@example.com'));
  assert.deepEqual(['accepted', 'ready', 'removed', undefined, 1].map(isNoticeKind), [true, true, false, false, false]);
  assert.ok(!noticePush('ready', notice).includes('pat@example.com'), 'the push says who the other person is, not whose browser it is');
});
