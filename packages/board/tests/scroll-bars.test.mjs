import test from 'node:test';
import assert from 'node:assert/strict';
import { createScrollBarController } from '../src/scroll-bars.js';

function makeBody({ scrollTop = 0, scrollHeight = 1200, clientHeight = 600 } = {}) {
  return { scrollTop, scrollHeight, clientHeight };
}

test('tracks scroll progress 1:1 on downward and upward scrolls', () => {
  const events = [];
  const controller = createScrollBarController({
    travel: 52,
    onChange: (progress, opts) => events.push({ progress, animate: Boolean(opts?.animate) }),
  });
  const body = makeBody();

  // First event binds the active body at top.
  controller.onScroll(body);
  assert.equal(controller.progress, 0);
  assert.equal(controller.hidden, false);

  // Scrolling down 13px hides 25% of the bars without animation.
  body.scrollTop = 13;
  controller.onScroll(body);
  assert.equal(controller.progress, 0.25);
  assert.equal(controller.hidden, false);

  // Scrolling down to 52px fully hides the bars.
  body.scrollTop = 52;
  controller.onScroll(body);
  assert.equal(controller.progress, 1);
  assert.equal(controller.hidden, true);

  // Scrolling further down keeps progress clamped at 1.
  body.scrollTop = 200;
  controller.onScroll(body);
  assert.equal(controller.progress, 1);

  // Scrolling up 26px from 200 reveals 50% of the bars.
  body.scrollTop = 174;
  controller.onScroll(body);
  assert.equal(controller.progress, 0.5);
  assert.equal(controller.hidden, false);

  // Scrolling up another 26px fully restores the bars.
  body.scrollTop = 148;
  controller.onScroll(body);
  assert.equal(controller.progress, 0);
  assert.equal(events.every(e => !e.animate), true);
});

test('never hides on short lists and ignores rubber-band overscroll', () => {
  const controller = createScrollBarController({ travel: 52 });
  const shortBody = makeBody({ scrollHeight: 650, clientHeight: 600 });
  controller.onScroll(shortBody);
  shortBody.scrollTop = 50;
  controller.onScroll(shortBody);
  assert.equal(controller.progress, 0);

  const longBody = makeBody({ scrollHeight: 1200, clientHeight: 600 });
  controller.onScroll(longBody);
  longBody.scrollTop = 100;
  controller.onScroll(longBody);
  assert.equal(controller.progress, 1);

  // Rubber-band bounce past bottom should not reveal bars.
  longBody.scrollTop = 640;
  controller.onScroll(longBody);
  assert.equal(controller.progress, 1);
  longBody.scrollTop = 600;
  controller.onScroll(longBody);
  assert.equal(controller.progress, 1);
});

test('clamps hidden offset to scrollTop near top and animates on explicit show()', () => {
  let lastAnimate = false;
  let active = true;
  const controller = createScrollBarController({
    travel: 52,
    isActive: () => active,
    onChange: (_progress, opts) => { lastAnimate = Boolean(opts?.animate); },
  });
  const body = makeBody();

  controller.onScroll(body);
  body.scrollTop = 120;
  controller.onScroll(body);
  assert.equal(controller.progress, 1);

  // Switching to another list body already near the top clamps progress to scrollTop / travel.
  const nearTopBody = makeBody({ scrollTop: 13 });
  controller.onScroll(nearTopBody);
  assert.equal(controller.progress, 0.25);

  // Reaching 0 always restores progress to 0.
  nearTopBody.scrollTop = 0;
  controller.onScroll(nearTopBody);
  assert.equal(controller.progress, 0);

  nearTopBody.scrollTop = 100;
  controller.onScroll(nearTopBody);
  assert.equal(controller.progress, 1);

  // Becoming inactive reveals with animation.
  active = false;
  controller.onScroll(nearTopBody);
  assert.equal(controller.progress, 0);
  assert.equal(lastAnimate, true);
});

test('switchList keeps bars hidden on scrolled lists and reveals them on top or short lists', () => {
  const events = [];
  const controller = createScrollBarController({
    travel: 52,
    onChange: (progress, opts) => events.push({ progress, animate: Boolean(opts?.animate) }),
  });

  const listA = makeBody({ scrollTop: 0 });
  controller.onScroll(listA);
  listA.scrollTop = 120;
  controller.onScroll(listA);
  assert.equal(controller.progress, 1);

  // Switching to a list that is already scrolled past travel keeps bars hidden without firing onChange.
  events.length = 0;
  const scrolledB = makeBody({ scrollTop: 180 });
  controller.switchList(scrolledB, { animate: true });
  assert.equal(controller.progress, 1);
  assert.equal(events.length, 0);

  // Switching to a partially scrolled list clamps smoothly to scrollTop / travel.
  const partialC = makeBody({ scrollTop: 26 });
  controller.switchList(partialC, { animate: true });
  assert.equal(controller.progress, 0.5);
  assert.equal(events.at(-1)?.animate, true);

  // Switching to a list at the top reveals bars smoothly.
  const topD = makeBody({ scrollTop: 0 });
  controller.switchList(topD, { animate: true });
  assert.equal(controller.progress, 0);
  assert.equal(events.at(-1)?.animate, true);

  // Switching from a hidden state to a short list reveals bars smoothly.
  scrolledB.scrollTop = 180;
  controller.onScroll(scrolledB);
  scrolledB.scrollTop = 240;
  controller.onScroll(scrolledB);
  assert.equal(controller.progress, 1);
  const shortE = makeBody({ scrollTop: 60, scrollHeight: 660, clientHeight: 600 });
  controller.switchList(shortE, { animate: true });
  assert.equal(controller.progress, 0);
  assert.equal(events.at(-1)?.animate, true);
});
