// A floating notice slides in once when it appears, not again each time the board redraws it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createNoticeEntry } from '../src/notice-entry.js';

function notice(id, { hidden = true, mode } = {}) {
  const classes = new Set(), listeners = [];
  return {
    id, hidden, dataset: mode ? { mode } : {},
    classList: {
      add: name => classes.add(name), remove: name => classes.delete(name), contains: name => classes.has(name),
    },
    addEventListener: (type, listener) => listeners.push(listener),
    entering: () => classes.has('notice-entering'),
    finish: () => { for (const listener of listeners.splice(0)) listener(); },
  };
}

function board() {
  let notices = [];
  const runs = [];
  const changed = createNoticeEntry({ container: () => ({ children: notices }), schedule: run => runs.push(run) });
  return {
    // A render draws every notice anew, hidden until the board's status shows the right one.
    render(shown, mode) {
      notices = ['storage-warning', 'sync-notice', 'release-notice'].map(id => notice(id, { mode: id === 'sync-notice' ? mode : undefined }));
      for (const id of shown) notices.find(element => element.id === id).hidden = false;
      changed();
      changed();
      for (const run of runs.splice(0)) run();
      return Object.fromEntries(notices.map(element => [element.id, element]));
    },
  };
}

test('a notice slides in when it appears, and a redraw showing it again leaves it still', () => {
  const view = board();
  assert.ok(Object.values(view.render([])).every(element => !element.entering()));
  const first = view.render(['release-notice']);
  assert.equal(first['release-notice'].entering(), true);
  first['release-notice'].finish();
  assert.equal(first['release-notice'].entering(), false);
  assert.equal(view.render(['release-notice'])['release-notice'].entering(), false);
});

test('the notice on screen is the first shown, and the next slides in once that one goes', () => {
  const view = board();
  const both = view.render(['sync-notice', 'release-notice'], 'offline');
  assert.equal(both['sync-notice'].entering(), true);
  assert.equal(both['release-notice'].entering(), false);
  assert.equal(view.render(['release-notice'])['release-notice'].entering(), true);
});

test('the same notice with a different message slides in again, and one that went and came back does too', () => {
  const view = board();
  view.render(['sync-notice'], 'offline');
  assert.equal(view.render(['sync-notice'], 'offline')['sync-notice'].entering(), false);
  assert.equal(view.render(['sync-notice'], 'update')['sync-notice'].entering(), true);
  view.render([]);
  assert.equal(view.render(['sync-notice'], 'update')['sync-notice'].entering(), true);
});
