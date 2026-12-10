import assert from 'node:assert/strict';
import test from 'node:test';
import { controlAt, isOwnPress } from '../src/dialogs.js';

const control = (name, left, top, width, height, extra = {}) => ({
  name, ...extra,
  getBoundingClientRect: () => ({ left, top, right: left + width, bottom: top + height }),
});
const area = (...controls) => ({ querySelectorAll: () => controls });

test('a click beside the Settings blade finds the sidebar control under it', () => {
  const sidebar = area(control('Home', 0, 40, 200, 40), control('Work', 0, 80, 200, 40));
  assert.equal(controlAt(sidebar, 100, 100)?.name, 'Work');
  assert.equal(controlAt(sidebar, 100, 80)?.name, 'Work', 'a control’s top edge is part of it');
  assert.equal(controlAt(sidebar, 100, 120), null, 'its bottom edge belongs to whatever is below');
  assert.equal(controlAt(sidebar, 100, 300), null, 'empty sidebar has no control');
});

test('of controls inside one another, the innermost is the one clicked', () => {
  const sidebar = area(control('Row', 0, 40, 200, 40), control('Row menu', 160, 40, 40, 40));
  assert.equal(controlAt(sidebar, 180, 60)?.name, 'Row menu');
  assert.equal(controlAt(sidebar, 50, 60)?.name, 'Row');
});

test('disabled and hidden controls are passed over', () => {
  const sidebar = area(
    control('Under', 0, 40, 200, 40),
    control('Disabled', 0, 40, 200, 40, { disabled: true }),
    control('Hidden', 0, 40, 200, 40, { checkVisibility: () => false }),
  );
  assert.equal(controlAt(sidebar, 100, 60)?.name, 'Under');
});

test('a press inside a confirmation opened on top of a dialog is not that dialog’s backdrop', () => {
  const blade = { name: 'Settings' };
  const confirmation = { name: 'Delete completed tasks?' };
  const at = (owner, floating = null) => ({ closest: selector => (selector === 'dialog' ? owner : floating) });
  assert.equal(isOwnPress(blade, at(blade)), true, 'a press in the blade, or on its backdrop, is its own');
  assert.equal(isOwnPress(blade, at(confirmation)), false, 'a press in the confirmation, even past the blade’s edge');
  assert.equal(isOwnPress(blade, at(null)), true);
  assert.equal(isOwnPress(blade, at(blade, 'menu')), false, 'nor a press in a menu, or its backdrop, opened from the dialog');
});
