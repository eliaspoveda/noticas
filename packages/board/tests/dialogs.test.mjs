import assert from 'node:assert/strict';
import test from 'node:test';
import { isOwnPress } from '../src/dialogs.js';

test('a press inside a confirmation opened on top of a dialog is not that dialog’s backdrop', () => {
  const blade = { name: 'Settings' };
  const confirmation = { name: 'Delete completed tasks?' };
  const at = (owner, floating = null) => ({ closest: selector => (selector === 'dialog' ? owner : floating) });
  assert.equal(isOwnPress(blade, at(blade)), true, 'a press in the blade, or on its backdrop, is its own');
  assert.equal(isOwnPress(blade, at(confirmation)), false, 'a press in the confirmation, even past the blade’s edge');
  assert.equal(isOwnPress(blade, at(null)), true);
  assert.equal(isOwnPress(blade, at(blade, 'menu')), false, 'nor a press in a menu, or its backdrop, opened from the dialog');
});
