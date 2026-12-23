// A banner slides in once when it appears, not again each time the board redraws it, and slides out once it goes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createBannerMotion, pulseBanner } from '../src/banner-motion.js';

function banner(id, { hidden = true, mode } = {}) {
  const classes = new Set(), listeners = [];
  return {
    id, hidden, dataset: mode ? { mode } : {},
    classList: {
      add: name => classes.add(name), remove: name => classes.delete(name), contains: name => classes.has(name),
    },
    addEventListener: (type, listener) => listeners.push({ type, listener }),
    removeEventListener: (type, listener) => {
      const index = listeners.findIndex(each => each.type === type && each.listener === listener);
      if (index >= 0) listeners.splice(index, 1);
    },
    entering: () => classes.has('banner-entering'),
    pulsing: () => classes.has('banner-pulsing'),
    finish: (animationName, type = 'animationend') => {
      for (const each of [...listeners]) {
        if (each.type === type) each.listener(animationName ? { animationName } : undefined);
      }
    },
  };
}

const CORNER = ['storage-warning', 'sync-notice', 'recovery-reminder', 'whats-new-notice'];
const TOP = ['share-invite'];

function board() {
  let corner = [], top = [], drawn = true;
  const runs = [], entered = [], left = [];
  const changed = createBannerMotion({
    places: [{ banners: () => (drawn ? corner : null) }, { banners: () => (drawn ? top : []) }],
    schedule: run => runs.push(run),
    enter: arrived => entered.push({ id: arrived.id, mode: arrived.dataset.mode }),
    leave: (gone, live) => left.push({ id: gone.id, live: live.hidden, mode: gone.dataset.mode }),
  });
  return {
    entered, left,
    // A render draws every banner anew, hidden until the board's status shows the right ones.
    render(shown, mode, shareMode) {
      drawn = true;
      corner = CORNER.map(id => banner(id, { mode: id === 'sync-notice' ? mode : undefined }));
      top = TOP.map(id => banner(id, { mode: id === 'share-invite' ? shareMode : undefined }));
      for (const element of [...corner, ...top]) if (shown.includes(element.id)) element.hidden = false;
      changed();
      changed();
      for (const run of runs.splice(0)) run();
      return Object.fromEntries([...corner, ...top].map(element => [element.id, element]));
    },
    // The board itself goes, as when another screen takes its place.
    remove() {
      drawn = false;
      changed();
      for (const run of runs.splice(0)) run();
    },
  };
}

test('a banner slides in when it appears, and a redraw showing it again leaves it still', () => {
  const view = board();
  assert.ok(Object.values(view.render([])).every(element => !element.entering()));
  const first = view.render(['whats-new-notice']);
  assert.equal(first['whats-new-notice'].entering(), true);
  first['whats-new-notice'].finish();
  assert.equal(first['whats-new-notice'].entering(), false);
  assert.equal(view.render(['whats-new-notice'])['whats-new-notice'].entering(), false);
  assert.deepEqual(view.left, []);
});

test('the banner on screen is the first shown, and the next slides in once that one slides out', () => {
  const view = board();
  const both = view.render(['sync-notice', 'whats-new-notice'], 'offline');
  assert.equal(both['sync-notice'].entering(), true);
  assert.equal(both['whats-new-notice'].entering(), false);
  assert.equal(view.render(['whats-new-notice'])['whats-new-notice'].entering(), true);
  assert.deepEqual(view.left, [{ id: 'sync-notice', live: true, mode: 'offline' }]);
});

test('the same banner with a different message slides in again in place, and one that went and came back does too', () => {
  const view = board();
  view.render(['sync-notice'], 'offline');
  assert.equal(view.render(['sync-notice'], 'offline')['sync-notice'].entering(), false);
  assert.equal(view.render(['sync-notice'], 'update')['sync-notice'].entering(), true);
  assert.deepEqual(view.left, []);
  view.render([]);
  assert.deepEqual(view.left, [{ id: 'sync-notice', live: true, mode: 'update' }]);
  assert.equal(view.render(['sync-notice'], 'update')['sync-notice'].entering(), true);
});

test('a corner notice slides in once, stays still through redraws, and slides out once dismissed', () => {
  const view = board();
  assert.equal(view.render(['recovery-reminder'])['recovery-reminder'].entering(), true);
  for (let redraw = 0; redraw < 3; redraw++) assert.equal(view.render(['recovery-reminder'])['recovery-reminder'].entering(), false);
  // The notice that waited behind it slides in as it slides out.
  assert.equal(view.render(['whats-new-notice'])['whats-new-notice'].entering(), true);
  assert.deepEqual(view.left, [{ id: 'recovery-reminder', live: true, mode: undefined }]);
});

test('the invite at the top and the notices in the corner come and go on their own', () => {
  const view = board();
  const both = view.render(['share-invite', 'whats-new-notice']);
  assert.equal(both['share-invite'].entering(), true);
  assert.equal(both['whats-new-notice'].entering(), true);
  const after = view.render(['whats-new-notice']);
  assert.equal(after['whats-new-notice'].entering(), false);
  assert.deepEqual(view.left.map(gone => gone.id), ['share-invite']);
});

test('a banner that goes with the board does not slide out', () => {
  const view = board();
  view.render(['share-invite', 'whats-new-notice']);
  view.remove();
  assert.deepEqual(view.left, []);
});

test('a lower-priority banner superseded by a higher-priority one does not slide out or get hidden', () => {
  const view = board();
  view.render(['whats-new-notice']);
  const superseded = view.render(['sync-notice', 'whats-new-notice'], 'offline');
  assert.equal(superseded['sync-notice'].entering(), true);
  assert.equal(superseded['whats-new-notice'].hidden, false);
  assert.deepEqual(view.left, []);
  const restored = view.render(['whats-new-notice']);
  assert.equal(restored['whats-new-notice'].entering(), true);
  assert.deepEqual(view.left, [{ id: 'sync-notice', live: true, mode: 'offline' }]);
});

test('enter runs once for each share invite offer, not on redraws, and pulse finishes independently of slide-in', () => {
  const view = board();
  const first = view.render(['share-invite'], undefined, 'offer:list-1')['share-invite'];
  assert.deepEqual(view.entered, [{ id: 'share-invite', mode: 'offer:list-1' }]);
  pulseBanner(first);
  assert.equal(first.entering(), true);
  assert.equal(first.pulsing(), true);
  // Finishing banner-enter leaves banner-pulsing running.
  first.finish('banner-enter');
  assert.equal(first.entering(), false);
  assert.equal(first.pulsing(), true);
  // Finishing share-invite-pulse clears banner-pulsing.
  first.finish('share-invite-pulse');
  assert.equal(first.pulsing(), false);
  // Redrawing the same offer does not re-enter.
  view.render(['share-invite'], undefined, 'offer:list-1');
  assert.equal(view.entered.length, 1);
  // Switching to the answer or the next offer notifies enter again.
  view.render(['share-invite'], undefined, 'answer:list-1');
  view.render(['share-invite'], undefined, 'offer:list-2');
  assert.deepEqual(view.entered, [
    { id: 'share-invite', mode: 'offer:list-1' },
    { id: 'share-invite', mode: 'answer:list-1' },
    { id: 'share-invite', mode: 'offer:list-2' },
  ]);
});
