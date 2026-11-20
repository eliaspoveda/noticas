import test from 'node:test';
import assert from 'node:assert/strict';
import { createSchedulePublisher } from '../src/reminder-push.js';

const workspace = (...reminders) => ({
  categories: [{ lists: [{ tasks: reminders.map(([id, date], i) => ({ id, title: `Task ${i}`, details: '', done: false, reminder: { date, time: '09:00' } })) }] }],
});
const settle = () => new Promise(done => setTimeout(done, 5));

function publisher(answers = []) {
  const calls = [];
  const instance = createSchedulePublisher({
    delay: 0,
    async publish(revision, published) {
      calls.push({ revision, tasks: published.categories[0].lists[0].tasks.map(task => task.id) });
      const answer = answers.shift() ?? true;
      if (answer instanceof Error) throw answer;
      return answer;
    },
  });
  return { calls, instance };
}

test('every upload publishes its schedule unless its reminders are unchanged', async () => {
  const { calls, instance } = publisher();
  const one = workspace(['a', '2099-01-01']);
  instance.uploaded({ revision: 'r1', previous: 'r0', workspace: one });
  await settle();
  assert.deepEqual(calls, [{ revision: 'r1', tasks: ['a'] }]);

  // Editing something else keeps the reminders the server already has.
  instance.uploaded({ revision: 'r2', previous: 'r1', workspace: one });
  instance.synced('r2', one);
  await settle();
  assert.equal(calls.length, 1);

  // A completed or deleted task's reminder leaves the schedule.
  instance.uploaded({ revision: 'r3', previous: 'r2', workspace: workspace() });
  await settle();
  assert.deepEqual(calls[1], { revision: 'r3', tasks: [] });
});

test('an upload on top of another device\'s revision publishes even with the same reminders', async () => {
  const { calls, instance } = publisher();
  const one = workspace(['a', '2099-01-01']);
  instance.uploaded({ revision: 'r1', previous: 'r0', workspace: one });
  await settle();
  // r5 came from another device, whose publish may not have arrived.
  instance.uploaded({ revision: 'r6', previous: 'r5', workspace: one });
  await settle();
  assert.deepEqual(calls.map(call => call.revision), ['r1', 'r6']);
});

test('a page load publishes the cloud workspace once', async () => {
  const { calls, instance } = publisher();
  const one = workspace(['a', '2099-01-01']);
  instance.synced(null, one);
  await settle();
  assert.equal(calls.length, 0, 'nothing is published before the workspace matches the cloud');
  instance.synced('r1', one);
  instance.synced('r1', one);
  await settle();
  instance.synced('r2', workspace());
  await settle();
  assert.deepEqual(calls.map(call => call.revision), ['r1']);
});

test('a failed publish is tried again while its revision is current, and a rejected one is not', async () => {
  const { calls, instance } = publisher([new Error('offline'), true]);
  const one = workspace(['a', '2099-01-01']);
  instance.uploaded({ revision: 'r1', previous: 'r0', workspace: one });
  await settle();
  instance.synced('r1', one);
  await settle();
  assert.deepEqual(calls.map(call => call.revision), ['r1', 'r1']);

  const stale = publisher([false]);
  stale.instance.uploaded({ revision: 'r1', previous: 'r0', workspace: one });
  await settle();
  stale.instance.synced('r1', one);
  await settle();
  assert.equal(stale.calls.length, 1);

  // Once another device moved the cloud on, it publishes for its own revision.
  const moved = publisher([new Error('offline')]);
  moved.instance.uploaded({ revision: 'r1', previous: 'r0', workspace: one });
  await settle();
  moved.instance.synced('r2', workspace());
  await settle();
  assert.deepEqual(moved.calls.map(call => call.revision), ['r1']);
});

test('uploads during a publish are published after it', async () => {
  let release;
  const calls = [];
  const instance = createSchedulePublisher({
    delay: 0,
    publish(revision) {
      calls.push(revision);
      return calls.length === 1 ? new Promise(done => { release = () => done(true); }) : Promise.resolve(true);
    },
  });
  instance.uploaded({ revision: 'r1', previous: 'r0', workspace: workspace(['a', '2099-01-01']) });
  await settle();
  instance.uploaded({ revision: 'r2', previous: 'r1', workspace: workspace() });
  await settle();
  assert.deepEqual(calls, ['r1']);
  release();
  await settle();
  await settle();
  assert.deepEqual(calls, ['r1', 'r2']);
});

test('a refresh publishes the current cloud workspace even when this device published it before', async () => {
  const { calls, instance } = publisher();
  const one = workspace(['a', '2099-01-01']);
  instance.refresh();
  await settle();
  assert.equal(calls.length, 0, 'nothing is known to publish yet');
  instance.synced('r1', one);
  await settle();
  // A browser subscribes after the page-load publish, which the server may not have kept.
  instance.refresh();
  await settle();
  assert.deepEqual(calls.map(call => call.revision), ['r1', 'r1']);
  // Later uploads compare with what was published by the refresh.
  instance.uploaded({ revision: 'r2', previous: 'r1', workspace: one });
  await settle();
  assert.equal(calls.length, 2);
});

test('a refresh during a publish of the same revision publishes again afterwards', async () => {
  let release;
  const calls = [];
  const instance = createSchedulePublisher({
    delay: 0,
    publish(revision) {
      calls.push(revision);
      return calls.length === 1 ? new Promise(done => { release = () => done(true); }) : Promise.resolve(true);
    },
  });
  const one = workspace(['a', '2099-01-01']);
  instance.synced('r1', one);
  await settle();
  instance.refresh();
  await settle();
  release();
  await settle();
  await settle();
  assert.deepEqual(calls, ['r1', 'r1']);
});
