import test from 'node:test';
import assert from 'node:assert/strict';
import { LATE_LIMIT_MS, reminderMessage, sendDueReminders } from '../../../supabase/functions/send-reminders/send.ts';

const now = 1_800_000_000_000;
const reminder = (user, id, due = now) => ({ user_id: user, id: id.padEnd(43, 'x'), due_ms: due, payload: 'v1.AAAAAAAAAAAAAAAA.abc' });
const subscription = (user, name) => ({ user_id: user, endpoint: `https://fcm.googleapis.com/fcm/send/${name}`, p256dh: 'p', auth: 'a' });

function fakeStore(batches, subscriptions) {
  const calls = { claims: 0, forgotten: [], released: [] };
  return {
    calls,
    async claim() { return batches[calls.claims++] ?? []; },
    async subscriptions(users) { return subscriptions.filter(item => users.includes(item.user_id)); },
    async forget(endpoints) { calls.forgotten.push(...endpoints); },
    async release(reminders) { calls.released.push(...reminders.map(item => item.id[0])); },
  };
}

test('each due reminder goes to every browser of its account', async () => {
  const store = fakeStore([[reminder('ana', 'a'), reminder('ben', 'b')]],
    [subscription('ana', 'laptop'), subscription('ana', 'phone'), subscription('ben', 'desk'), subscription('cy', 'other')]);
  const sent = [];
  const result = await sendDueReminders(store, {}, {
    now: () => now,
    send: async (target, message, _vapid, options) => { sent.push({ endpoint: target.endpoint, message: JSON.parse(message), options }); return 201; },
  });
  assert.deepEqual(sent.map(item => item.endpoint.split('/').pop()).sort(), ['desk', 'laptop', 'phone']);
  assert.deepEqual(sent.find(item => item.endpoint.endsWith('desk')).message,
    { v: 1, owner: 'ben', id: 'b'.padEnd(43, 'x'), due: now, payload: 'v1.AAAAAAAAAAAAAAAA.abc' });
  assert.deepEqual(sent[0].options, { ttl: 86400, urgency: 'high', topic: sent[0].message.id.slice(0, 32) });
  assert.deepEqual(result, { reminders: 2, late: 0, sent: 3, failed: 0, forgotten: 0, retrying: 0 });
});

test('expired subscriptions are forgotten and failures counted', async () => {
  const store = fakeStore([[reminder('ana', 'a'), reminder('ana', 'b')]],
    [subscription('ana', 'gone'), subscription('ana', 'broken'), subscription('ana', 'ok')]);
  const result = await sendDueReminders(store, {}, {
    now: () => now,
    send: async target => {
      if (target.endpoint.endsWith('gone')) return 410;
      if (target.endpoint.endsWith('broken')) throw new Error('network');
      return 201;
    },
  });
  assert.deepEqual(store.calls.forgotten, ['https://fcm.googleapis.com/fcm/send/gone']);
  assert.equal(result.sent, 2);
  assert.equal(result.failed, 2);
  assert.equal(result.forgotten, 1);
});

test('reminders more than an hour late are dropped', async () => {
  const store = fakeStore([[reminder('ana', 'late', now - LATE_LIMIT_MS - 1), reminder('ana', 'ok', now - LATE_LIMIT_MS)]], [subscription('ana', 'laptop')]);
  const sent = [];
  const result = await sendDueReminders(store, {}, { now: () => now, send: async (_target, message) => { sent.push(JSON.parse(message).id[0]); return 201; } });
  assert.deepEqual(sent, ['o']);
  assert.equal(result.late, 1);
});

test('full batches are followed by another claim until the deadline', async () => {
  const full = Array.from({ length: 500 }, (_, i) => reminder('ana', `r${i}`));
  const store = fakeStore([full, full, [reminder('ana', 'last')]], []);
  await sendDueReminders(store, {}, { now: () => now, send: async () => 201 });
  assert.equal(store.calls.claims, 3);
  let clock = now;
  const timed = fakeStore([full, full, full], []);
  await sendDueReminders(timed, {}, { now: () => (clock += 30000), deadline: now + 50000, send: async () => 201 });
  assert.equal(timed.calls.claims, 1);
});

test('the push message carries the encrypted payload unchanged', () => {
  const message = JSON.parse(reminderMessage(reminder('ana', 'a')));
  assert.equal(message.payload, 'v1.AAAAAAAAAAAAAAAA.abc');
});

test('reminders a push service couldn\'t take for a passing reason are released after the run', async () => {
  const store = fakeStore([[reminder('ana', 'a'), reminder('ana', 'b'), reminder('ana', 'c'), reminder('ana', 'd')]], [subscription('ana', 'laptop')]);
  const statuses = { a: 503, b: 429, c: 400, d: 0 };
  const result = await sendDueReminders(store, {}, {
    now: () => now,
    send: async (_target, message) => {
      const status = statuses[JSON.parse(message).id[0]];
      if (!status) throw new Error('timeout');
      return status;
    },
  });
  // A rejected message (400) would fail again, so only passing failures are retried.
  assert.deepEqual(store.calls.released.sort(), ['a', 'b', 'd']);
  assert.equal(result.retrying, 3);
  assert.equal(result.failed, 4);
});

test('claimed reminders are released if loading subscriptions throws', async () => {
  const store = fakeStore([[reminder('u1', 'r')]], []);
  store.subscriptions = async () => { throw new Error('db down'); };
  await assert.rejects(sendDueReminders(store, {}, { now: () => now, send: async () => 201 }), /db down/);
  assert.deepEqual(store.calls.released, ['r']);
});
