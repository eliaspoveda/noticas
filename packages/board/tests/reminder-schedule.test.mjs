import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fromBase64url, newWorkspaceKey, reminderEntryId, reminderSchedule, sealReminder } from '../src/core.js';

// Opens an entry as the service worker does.
async function openReminder(key, owner, { id, due, payload }) {
  const match = /^v1\.([\w-]{16})\.([\w-]+)$/.exec(payload);
  if (!match) throw new Error('Unrecognized reminder.');
  const additionalData = new TextEncoder().encode(`noticas.reminder.v1:${owner}:${id}:${due}`);
  const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64url(match[1]), additionalData }, key, fromBase64url(match[2]));
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plaintext));
}

const owner = '11111111-1111-4111-8111-111111111111';
const now = Date.UTC(2026, 10, 20, 12);
const pending = (id, at, extra = {}) => ({ id, title: `Task ${id}`, details: '', date: '2026-11-21', time: '09:00', at, ...extra });

test('the schedule holds upcoming reminders, each opening only with the workspace key', async () => {
  const key = await newWorkspaceKey();
  const entries = await reminderSchedule(key, owner, [
    pending('past', now - 1), pending('soon', now + 60000, { details: 'Bring the card' }), pending('later', now + 86400000),
  ], now);
  assert.deepEqual(entries.map(entry => entry.due), [now + 60000, now + 86400000]);
  for (const entry of entries) {
    assert.match(entry.id, /^[A-Za-z0-9_-]{43}$/);
    assert.match(entry.payload, /^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$/);
    assert.ok(entry.payload.length <= 2048);
    assert.doesNotMatch(entry.payload, /Task|soon|later/);
  }
  assert.deepEqual(await openReminder(key, owner, entries[0]),
    { title: 'Task soon', body: 'Bring the card', task: 'soon', date: '2026-11-21', time: '09:00' });
  await assert.rejects(openReminder(await newWorkspaceKey(), owner, entries[0]));
});

test('a reminder moved to another time, entry or account fails to open', async () => {
  const key = await newWorkspaceKey();
  const [entry] = await reminderSchedule(key, owner, [pending('a', now + 60000)], now);
  await assert.rejects(openReminder(key, owner, { ...entry, due: entry.due + 3600000 }));
  await assert.rejects(openReminder(key, '22222222-2222-4222-8222-222222222222', entry));
  const [other] = await reminderSchedule(key, owner, [pending('b', now + 60000)], now);
  await assert.rejects(openReminder(key, owner, { ...entry, id: other.id }));
});

test('entry IDs are stable for a reminder and change with its task or time', async () => {
  const base = pending('task-1', now);
  const id = await reminderEntryId(base);
  assert.equal(await reminderEntryId({ ...base, title: 'Renamed' }), id);
  assert.notEqual(await reminderEntryId({ ...base, id: 'task-2' }), id);
  assert.notEqual(await reminderEntryId({ ...base, time: '10:00' }), id);
  assert.notEqual(await reminderEntryId({ ...base, date: '2026-11-22' }), id);
});

test('long titles and details are shortened so a push message stays small', async () => {
  const key = await newWorkspaceKey();
  const [entry] = await reminderSchedule(key, owner, [pending('a', now + 1, { title: '🦊'.repeat(300), details: 'é'.repeat(10000) })], now);
  const contents = await openReminder(key, owner, entry);
  assert.equal([...contents.title].length, 120);
  assert.ok(contents.title.endsWith('…'));
  assert.equal([...contents.body].length, 120);
  assert.ok(entry.payload.length <= 2048);
});

test('the service worker opens what the app seals', async () => {
  const worker = await readFile(new URL('../../../apps/web/scripts/sw.js', import.meta.url), 'utf8');
  const source = name => worker.slice(worker.indexOf(name), worker.indexOf('\n}\n', worker.indexOf(name)) + 2);
  const decodeLine = worker.match(/^const fromBase64url = .*$/m)[0];
  const openPushedReminder = new Function(`${decodeLine}\n${source('async function openPushedReminder')}\nreturn openPushedReminder;`)();
  const key = await newWorkspaceKey();
  const id = await reminderEntryId(pending('a', now));
  const contents = { title: 'Book dentist appointment', body: '', task: 'a', date: '2026-11-21', time: '' };
  const payload = await sealReminder(key, owner, id, now, contents);
  assert.deepEqual(await openPushedReminder(key, { owner, id, due: now, payload }), contents);
  await assert.rejects(openPushedReminder(key, { owner, id, due: now + 1, payload }));
});
