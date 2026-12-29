// The notices about a shared list that reach someone while Noticas is closed: the function that sends them. What the apps ask for is in shared-lists-invites.test.mjs, what a browser shows in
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
    for (const kind of ['accepted', 'ready', 'asked']) {
      const store = fakeStore(notice, subscriptions);
      const mails = [];
      const deliver = async mail => { mails.push(mail); return true; };
      const fixedNow = 1_800_000_000_000;
      const bucket = Math.floor(fixedNow / 3_600_000);
      assert.deepEqual(await sendShareNotice(store, { push, deliver }, { ...request, kind }, site, fixedNow), { sent: 'email' });
      const [mail] = mails;
      assert.equal(mail.to, 'pat@example.com');
      assert.equal(mail.subject, { accepted: 'Your invite on Noticas was accepted', ready: 'Your shared list on Noticas is ready', asked: 'Will you take over a list on Noticas?' }[kind]);
      assert.equal(mail.key, `noticas-notice/${kind}/${listId}/pat-id/${bucket}`);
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

test('the notice email can’t carry markup, and only the four notices are known', () => {
  const { html, text } = noticeMessage('ready', '"<b>pat</b>"@example.com', site);
  assert.ok(!html.includes('<b>pat</b>') && html.includes('&lt;b&gt;pat&lt;/b&gt;'));
  assert.ok(text.includes('"<b>pat</b>"@example.com'));
  assert.deepEqual(['accepted', 'ready', 'asked', 'invited', 'owned', 'removed', undefined, 1].map(isNoticeKind), [true, true, true, true, false, false, false, false]);
  assert.ok(!noticePush('ready', notice).includes('pat@example.com'), 'the push says who the other person is, not whose browser it is');
});

test('the notice of a request to take over a list says who asks, that it is open for 7 days, and to open Noticas to answer', async () => {
  const asked = { ...request, kind: 'asked', userId: 'pat-id', callerName: 'Sam Lee' };
  const mails = [];
  const store = fakeStore(notice);
  const fixedNow = 1_800_000_000_000;
  const bucket = Math.floor(fixedNow / 3_600_000);
  assert.deepEqual(await sendShareNotice(store, { push: null, deliver: async mail => { mails.push(mail); return true; } }, asked, site, fixedNow), { sent: 'email' });
  assert.deepEqual(await sendShareNotice(store, { push: null, deliver: async mail => { mails.push(mail); return true; } }, asked, site, fixedNow + 3_600_000), { sent: 'email' });
  const [mail, laterMail] = mails;
  assert.equal(mail.key, `noticas-notice/asked/${listId}/pat-id/${bucket}`);
  assert.equal(laterMail.key, `noticas-notice/asked/${listId}/pat-id/${bucket + 1}`);
  assert.equal(mail.subject, 'Will you take over a list on Noticas?');
  assert.ok(mail.text.startsWith('Sam Lee (sam@example.com) asks you to take over a list they share with you'));
  assert.ok(mail.text.includes('Open Noticas to answer. The request is open for 7 days.'));
  assert.ok(!mail.text.includes(listId) && !mail.html.includes(listId));
  assert.deepEqual(JSON.parse(noticePush('asked', notice, 'Sam Lee')), { v: 1, kind: 'share', notice: 'asked', owner: 'pat-id', from: 'sam@example.com', name: 'Sam Lee' });
});

test('an invite to someone with an account goes as a push only, and is not tried again when no browser can take it', async () => {
  const invited = { ...request, kind: 'invited', userId: 'pat-id', callerName: 'Sam Lee' };
  const pushed = [];
  let store = fakeStore(notice, [browser('phone')]);
  assert.deepEqual(await sendShareNotice(store, { push: async (_, message) => { pushed.push(JSON.parse(message)); return 201; }, deliver: noMail }, invited, site), { sent: 'push' });
  assert.deepEqual(pushed, [{ v: 1, kind: 'share', notice: 'invited', owner: 'pat-id', from: 'sam@example.com', name: 'Sam Lee' }]);
  // No browser, only browsers that unsubscribed, or no web push at all: nobody to tell, now or later, and no email.
  for (const [subscriptions, push] of [[[], async () => 201], [[browser('gone')], async () => 410], [[browser('phone')], null]]) {
    store = fakeStore(notice, subscriptions);
    assert.deepEqual(await sendShareNotice(store, { push, deliver: noMail }, invited, site), { sent: false });
    assert.deepEqual(store.calls.released, []);
  }
  // A browser that failed for a passing reason may take it later, so the notice is given back.
  for (const push of [async () => 500, async () => { throw new Error('offline'); }]) {
    store = fakeStore(notice, [browser('phone')]);
    await assert.rejects(sendShareNotice(store, { push, deliver: noMail }, invited, site));
    assert.deepEqual(store.calls.released, [invited]);
  }
});
