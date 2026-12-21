import test from 'node:test';
import assert from 'node:assert/strict';
import { createScrollBarController } from '../src/scroll-bars.js';

function makeBody({ scrollTop = 0, scrollHeight = 1200, clientHeight = 600 } = {}) {
  return { scrollTop, scrollHeight, clientHeight };
}

test('hides bars after downward scroll threshold and reveals on upward scroll', () => {
  const states = [];
  const controller = createScrollBarController({ onChange: hidden => states.push(hidden) });
  const body = makeBody();

  // First event binds the active body at top.
  controller.onScroll(body);
  assert.equal(controller.hidden, false);

  // Small downward scroll below threshold does not hide yet.
  body.scrollTop = 20;
  controller.onScroll(body);
  assert.equal(controller.hidden, false);

  // Crossing both threshold and minimum top offset hides bars.
  body.scrollTop = 60;
  controller.onScroll(body);
  assert.equal(controller.hidden, true);

  // Small upward jitter below show threshold stays hidden.
  body.scrollTop = 50;
  controller.onScroll(body);
  assert.equal(controller.hidden, true);

  // Further upward scroll crosses show threshold and reveals bars.
  body.scrollTop = 35;
  controller.onScroll(body);
  assert.equal(controller.hidden, false);
  assert.deepEqual(states, [true, false]);
});

test('never hides on short lists and ignores rubber-band overscroll', () => {
  const controller = createScrollBarController();
  const shortBody = makeBody({ scrollHeight: 650, clientHeight: 600 });
  controller.onScroll(shortBody);
  shortBody.scrollTop = 50;
  controller.onScroll(shortBody);
  assert.equal(controller.hidden, false);

  const longBody = makeBody({ scrollHeight: 1200, clientHeight: 600 });
  controller.onScroll(longBody);
  longBody.scrollTop = 100;
  controller.onScroll(longBody);
  assert.equal(controller.hidden, true);

  // Rubber-band bounce past bottom should not reveal bars.
  longBody.scrollTop = 640;
  controller.onScroll(longBody);
  assert.equal(controller.hidden, true);
  longBody.scrollTop = 600;
  controller.onScroll(longBody);
  assert.equal(controller.hidden, true);
});

test('reveals bars near top, when inactive, or on explicit show()', () => {
  let active = true;
  const controller = createScrollBarController({ isActive: () => active });
  const body = makeBody();

  controller.onScroll(body);
  body.scrollTop = 120;
  controller.onScroll(body);
  assert.equal(controller.hidden, true);

  // Scrolling back into the top zone reveals even in a single jump.
  body.scrollTop = 10;
  controller.onScroll(body);
  assert.equal(controller.hidden, false);

  body.scrollTop = 120;
  controller.onScroll(body);
  assert.equal(controller.hidden, true);

  // Becoming inactive (e.g. desktop width or open dialog) reveals bars.
  active = false;
  controller.onScroll(body);
  assert.equal(controller.hidden, false);

  active = true;
  body.scrollTop = 200;
  controller.onScroll(body);
  assert.equal(controller.hidden, true);
  controller.show();
  assert.equal(controller.hidden, false);
});
