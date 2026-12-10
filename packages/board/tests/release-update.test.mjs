// How an open window learns that a newer release is stored, without timers or extra requests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { QUIET_RELOAD_EVERY, noteQuietReload, quietReloadAllowed, runningRelease, watchReleases } from '../src/release-update.js';

const older = 'a'.repeat(24), newer = 'b'.repeat(24);

function setup({ served = older, answers = true, controlled = true } = {}) {
  let time = 0;
  const events = {}, workerEvents = {};
  const on = bag => (type, listener) => { (bag[type] ??= []).push(listener); };
  const emit = (bag, type) => { for (const listener of bag[type] ?? []) listener(); };
  const worker = release => ({
    postMessage(message, [port]) { if (answers && message === 'release') port.postMessage(release); },
  });
  const registration = {
    active: worker(served),
    updates: 0,
    installing: null,
    async update() { this.updates++; },
    addEventListener: on(events),
  };
  let visible = true, changes = 0;
  const target = { addEventListener: on(events) };
  const serviceWorker = { addEventListener: on(workerEvents) };
  const watch = watchReleases({
    registration, release: older, changed: () => changes++, now: () => time,
    target, visible: () => visible, online: () => true, serviceWorker, controlled: () => controlled,
  });
  return {
    watch, registration,
    get changes() { return changes; },
    advance(ms) { time += ms; },
    show() { visible = true; emit(events, 'visibilitychange'); },
    hide() { visible = false; emit(events, 'visibilitychange'); },
    // A new worker took over with this release.
    takeOver(release) { registration.active = worker(release); controlled = true; emit(workerEvents, 'controllerchange'); },
  };
}

test('the running release is read from the address of the window’s own files', () => {
  assert.equal(runningRelease(`https://noticas.test/releases/${older}/src/release-update.js`), older);
  assert.equal(runningRelease('http://127.0.0.1:4173/src/release-update.js'), null);
});

test('a window on the stored release offers nothing, and one behind it is told once', async () => {
  const current = setup();
  await delay(10);
  assert.equal(current.watch.ready(), false);
  assert.equal(current.changes, 0);

  const behind = setup({ served: newer });
  await delay(10);
  assert.equal(behind.watch.ready(), true);
  assert.equal(behind.changes, 1);
});

test('a worker taking over a newer release makes it ready, and an older worker that doesn’t answer offers nothing', async () => {
  const window = setup();
  await delay(10);
  window.takeOver(newer);
  await delay(10);
  assert.equal(window.watch.ready(), true);
  assert.equal(window.changes, 1);

  const silent = setup({ served: newer, answers: false });
  await delay(3100);
  assert.equal(silent.watch.ready(), false);
});

test('coming back into view looks at most every half hour, and never while hidden', async () => {
  const window = setup();
  window.show();
  assert.equal(window.registration.updates, 0, 'The browser looked when the window opened.');
  window.advance(29 * 60_000);
  window.show();
  assert.equal(window.registration.updates, 0);
  window.advance(2 * 60_000);
  window.hide();
  assert.equal(window.registration.updates, 0);
  window.show();
  assert.equal(window.registration.updates, 1);
  window.show();
  assert.equal(window.registration.updates, 1);
});

test('paused sync looks at once, then at most every minute', async () => {
  const window = setup();
  window.watch.urgent();
  window.watch.urgent();
  assert.equal(window.registration.updates, 1);
  window.advance(61_000);
  window.watch.urgent();
  assert.equal(window.registration.updates, 2);
  // An urgent look counts as the window's look too.
  window.show();
  assert.equal(window.registration.updates, 2);
});

test('a window that skipped the worker offers nothing until a worker takes it over', async () => {
  // A reload that skips the worker opens the server's newest release while the worker of another is still active.
  const reloaded = setup({ served: newer, controlled: false });
  await delay(10);
  assert.equal(reloaded.watch.ready(), false);
  // The worker taking over stores the window's own release: still nothing to offer.
  reloaded.takeOver(older);
  await delay(10);
  assert.equal(reloaded.watch.ready(), false);
  // Once controlled, a later release is offered as usual.
  reloaded.takeOver(newer);
  await delay(10);
  assert.equal(reloaded.watch.ready(), true);
});

test('a window reloads itself into a newer release at most once a day', () => {
  const items = new Map();
  const storage = { getItem: key => items.get(key) ?? null, setItem: (key, value) => items.set(key, value) };
  const start = 1_800_000_000_000;
  assert.equal(quietReloadAllowed({ storage, now: start }), true);
  assert.equal(noteQuietReload({ storage, now: start }), true);
  assert.equal(quietReloadAllowed({ storage, now: start + 60_000 }), false);
  assert.equal(quietReloadAllowed({ storage, now: start + QUIET_RELOAD_EVERY - 1 }), false);
  assert.equal(quietReloadAllowed({ storage, now: start + QUIET_RELOAD_EVERY }), true);
  // After the clock was set back, the mark says nothing about how long ago it was.
  assert.equal(quietReloadAllowed({ storage, now: start - 60_000 }), true);
});

test('a window that can\'t note its quiet reload doesn\'t reload', () => {
  const broken = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  assert.equal(quietReloadAllowed({ storage: broken, now: 0 }), false);
  assert.equal(noteQuietReload({ storage: broken, now: 0 }), false);
});
