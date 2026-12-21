import assert from 'node:assert/strict';
import test from 'node:test';
import { attachStaleTabGuard, blocksStaleEdit } from '../src/stale-tab-guard.js';

// A stand-in element: `matches` maps each selector part it matches to the element closest() should return.
function element(matches = {}, dataset = {}) {
  const self = { dataset };
  self.closest = selector => {
    for (const part of selector.split(',').map(s => s.trim())) {
      if (part in matches) return matches[part] === 'self' ? self : matches[part];
    }
    return null;
  };
  return self;
}

test('clicks on actions that change the workspace are blocked; reading and settings are not', () => {
  for (const action of ['task.add', 'task.toggle', 'task.inline', 'task.open', 'list.add', 'list.menu', 'category.add', 'undo']) {
    const button = element({ '[data-action]': 'self' }, { action });
    assert.equal(blocksStaleEdit({ type: 'click', target: button }), true, action);
  }
  for (const action of ['search', 'search.open', 'settings', 'category.select', 'list.select', 'workspace.reload', 'backup.export']) {
    const button = element({ '[data-action]': 'self' }, { action });
    assert.equal(blocksStaleEdit({ type: 'click', target: button }), false, action);
  }
});

test('a plain click on a card is blocked, but a link inside the task still opens', () => {
  const card = element();
  assert.equal(blocksStaleEdit({ type: 'click', target: element({ '[data-task]': card }) }), true);
  assert.equal(blocksStaleEdit({ type: 'click', target: element({ '[data-task]': card, a: element() }) }), false);
  assert.equal(blocksStaleEdit({ type: 'click', target: element() }), false);
});

test('pressing F2 on a list title, which renames the list, is blocked; a click, which only drags it, is not', () => {
  const title = element({ '.list-title-drag': 'self' });
  assert.equal(blocksStaleEdit({ type: 'click', target: title }), false);
  assert.equal(blocksStaleEdit({ type: 'keydown', key: 'F2', target: title }), true);
  assert.equal(blocksStaleEdit({ type: 'keydown', key: 'F2', target: element() }), false);
});

test('Space or Enter only blocks when it would pick up a card or a drag handle', () => {
  const card = element({ '[data-task]': 'self' });
  assert.equal(blocksStaleEdit({ type: 'keydown', key: ' ', target: card }), true);
  assert.equal(blocksStaleEdit({ type: 'keydown', key: 'Enter', target: card }), true);
  assert.equal(blocksStaleEdit({ type: 'keydown', key: 'ArrowDown', target: card }), false);
  // A field inside the card is not the card itself, so Enter there is left alone.
  assert.equal(blocksStaleEdit({ type: 'keydown', key: 'Enter', target: element({ '[data-task]': card }) }), false);
});

test('typing is blocked in task fields but allowed in search and dialogs', () => {
  assert.equal(blocksStaleEdit({ type: 'beforeinput', target: element() }), true);
  assert.equal(blocksStaleEdit({ type: 'beforeinput', target: element({ '.task-search': element() }) }), false);
  assert.equal(blocksStaleEdit({ type: 'beforeinput', target: element({ '#editor': element() }) }), false);
});

test('the category menu stays closed, and other events pass through', () => {
  assert.equal(blocksStaleEdit({ type: 'contextmenu', target: element({ '.category-tab': element() }) }), true);
  assert.equal(blocksStaleEdit({ type: 'contextmenu', target: element({ '.category-title-trigger': element() }) }), true);
  assert.equal(blocksStaleEdit({ type: 'contextmenu', target: element({ '.category-title-trigger': element(), input: element() }) }), false);
  assert.equal(blocksStaleEdit({ type: 'pointerdown', target: element({ '[data-task]': element() }) }), false);
  assert.equal(blocksStaleEdit({ type: 'click', target: null }), false);
});

test('the guard only steps in while the tab is out of date', () => {
  const listeners = {};
  const root = { addEventListener: (type, listener, options) => { listeners[type] = { listener, options }; } };
  let stale = false;
  let nudges = 0;
  attachStaleTabGuard({ isStale: () => stale, onBlocked: () => { nudges += 1; }, root });
  assert.equal(listeners.click.options.capture, true);

  const click = () => {
    const event = {
      type: 'click', target: element({ '[data-action]': 'self' }, { action: 'task.add' }),
      prevented: false, stopped: false,
      preventDefault() { this.prevented = true; }, stopImmediatePropagation() { this.stopped = true; },
    };
    listeners.click.listener(event);
    return event;
  };
  assert.deepEqual([click().prevented, nudges], [false, 0]);
  stale = true;
  const blocked = click();
  assert.deepEqual([blocked.prevented, blocked.stopped, nudges], [true, true, 1]);
});

test('newly guarded actions, drag handles, paste/drop/dblclick, and undo/redo shortcuts are blocked when stale', () => {
  for (const action of ['category.archive', 'category.share', 'list.share', 'list.leave', 'note.open', 'task.menu-delete', 'trash.restore', 'trash.purge']) {
    const button = element({ '[data-action]': 'self' }, { action });
    assert.equal(blocksStaleEdit({ type: 'click', target: button }), true, action);
  }
  assert.equal(blocksStaleEdit({ type: 'pointerdown', target: element({ '[data-drag]': 'self' }) }), true);
  assert.equal(blocksStaleEdit({ type: 'pointerdown', target: element({ '.list-title-drag': 'self' }) }), true);
  for (const type of ['paste', 'drop', 'dblclick']) {
    assert.equal(blocksStaleEdit({ type, target: element() }), true, type);
    assert.equal(blocksStaleEdit({ type, target: element({ '#editor': element() }) }), false, `${type} in editor`);
  }
  for (const shortcut of [{ ctrlKey: true, key: 'z' }, { metaKey: true, key: 'Z' }, { ctrlKey: true, key: 'y' }]) {
    assert.equal(blocksStaleEdit({ type: 'keydown', target: element(), ...shortcut }), true);
    assert.equal(blocksStaleEdit({ type: 'keydown', target: element({ '.task-search': element() }), ...shortcut }), false);
  }
});
