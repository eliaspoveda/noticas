// A banner slides in once when it appears, not again each time the board redraws it, and slides out once it goes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createBannerMotion } from '../src/banner-motion.js';

function banner(id, { hidden = true, mode } = {}) {
  const classes = new Set(), listeners = [];
  return {
    id, hidden, dataset: mode ? { mode } : {},
    classList: {
      add: name => classes.add(name), remove: name => classes.delete(name), contains: name => classes.has(name),
    },
    addEventListener: (type, listener) => listeners.push(listener),
    entering: () => classes.has('banner-entering'),
    finish: () => { for (const listener of listeners.splice(0)) listener(); },
  };
}

const CORNER = ['storage-warning', 'sync-notice', 'sound-prompt', 'whats-new-notice'];
const TOP = ['share-invite'];

function board() {
  let corner = [], top = [], drawn = true;
  const runs = [], left = [];
  const changed = createBannerMotion({
    places: [{ banners: () => (drawn ? corner : null) }, { banners: () => (drawn ? top : []) }],
    schedule: run => runs.push(run),
    leave: (gone, live) => left.push({ id: gone.id, live: live.hidden, mode: gone.dataset.mode }),
  });
  return {
    left,
    // A render draws every banner anew, hidden until the board's status shows the right ones.
    render(shown, mode) {
      drawn = true;
      corner = CORNER.map(id => banner(id, { mode: id === 'sync-notice' ? mode : undefined }));
      top = TOP.map(id => banner(id));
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

test('the sound question slides in once, stays still through redraws, and slides out once answered', () => {
  const view = board();
  assert.equal(view.render(['sound-prompt'])['sound-prompt'].entering(), true);
  for (let redraw = 0; redraw < 3; redraw++) assert.equal(view.render(['sound-prompt'])['sound-prompt'].entering(), false);
  // The notice that waited behind it slides in as it slides out.
  assert.equal(view.render(['whats-new-notice'])['whats-new-notice'].entering(), true);
  assert.deepEqual(view.left, [{ id: 'sound-prompt', live: true, mode: undefined }]);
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
