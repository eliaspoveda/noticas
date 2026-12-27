// A bottom sheet can be swiped down to close it, as phones' own sheets can. The sheet follows the finger and the board
// behind brightens with it; let go far enough, or with a flick, and `dismiss` runs, as Back would. A sheet that stays,
// such as when typed text first asks whether to discard it, springs back.
//
// The drag moves the sheet with `transform`, which its slide in and out also animate, so a sheet let go to close slides
// on from where the finger left it. Its `translate` stays free for the keyboard it may ride on (keyboard-sheet.js).

const startDistance = 10;
const flickSpeed = .4;
const closeShare = .3;

/**
 * @param {HTMLElement} dialog the dialog whose backdrop dims the board
 * @param {HTMLElement} surface the sheet
 * @param {{ signal: AbortSignal, dismiss: () => void }} options
 */
export function attachSheetSwipe(dialog, surface, { signal, dismiss }) {
  /** @type {{ id: number, x: number, y: number, active: boolean, distance: number, samples: { time: number, y: number }[] } | null} */
  let swipe = null;

  // A press inside something scrollable (or already scrolled) scrolls the text instead of closing the sheet.
  const scrolledFrom = (/** @type {EventTarget | null} */ target) => {
    for (let node = target instanceof Element ? target : null; node && node !== surface; node = node.parentElement) {
      if (node.scrollTop > 0) return true;
      if (node.scrollHeight > node.clientHeight + 1) {
        const overflowY = getComputedStyle(node).overflowY;
        if (overflowY === 'auto' || overflowY === 'scroll') return true;
      }
    }
    return false;
  };

  const reset = () => {
    for (const element of [surface, dialog]) element.style.removeProperty('transition');
    surface.style.removeProperty('transform');
    dialog.style.removeProperty('background-color');
  };

  surface.addEventListener('touchstart', event => {
    swipe = null;
    if (event.touches.length !== 1 || surface.inert || scrolledFrom(event.target)) return;
    const [touch] = event.touches;
    swipe = { id: touch.identifier, x: touch.clientX, y: touch.clientY, active: false, distance: 0, samples: [] };
  }, { signal, passive: true });

  surface.addEventListener('touchmove', event => {
    const touch = swipe && [...event.changedTouches].find(item => item.identifier === swipe?.id);
    if (!swipe || !touch) return;
    const dy = touch.clientY - swipe.y;
    if (!swipe.active) {
      const dx = touch.clientX - swipe.x;
      if (Math.abs(dx) < startDistance && Math.abs(dy) < startDistance) return;
      // Sideways or upward, the touch is the page's own: it scrolls, or selects text.
      if (dy <= Math.abs(dx) || !event.cancelable) {
        swipe = null;
        return;
      }
      swipe.active = true;
      swipe.y = touch.clientY;
      for (const element of [surface, dialog]) element.style.transition = 'none';
    }
    event.preventDefault();
    swipe.distance = Math.max(0, touch.clientY - swipe.y);
    surface.style.transform = `translateY(${swipe.distance}px)`;
    const shown = 1 - Math.min(1, swipe.distance / (surface.offsetHeight || 1));
    dialog.style.backgroundColor = `rgb(0 0 0 / ${(44 * shown).toFixed(1)}%)`;
    swipe.samples.push({ time: event.timeStamp, y: touch.clientY });
    while (swipe.samples.length > 2 && event.timeStamp - swipe.samples[0].time > 100) swipe.samples.shift();
  }, { signal, passive: false });

  /** @param {TouchEvent} event */
  const end = event => {
    const ended = swipe;
    if (!ended || ![...event.changedTouches].some(item => item.identifier === ended.id)) return;
    swipe = null;
    if (!ended.active) return;
    const first = ended.samples[0];
    const last = ended.samples.at(-1);
    const elapsed = first && last ? last.time - first.time : 0;
    const velocity = first && last && elapsed > 0 && event.timeStamp - last.time < 100 ? (last.y - first.y) / elapsed : 0;
    const far = ended.distance > surface.offsetHeight * closeShare;
    const flicked = velocity > flickSpeed;
    // Going back up at the end keeps the sheet open, however far it was pulled.
    const closing = event.type === 'touchend' && velocity >= -flickSpeed / 2 && (far || flicked);
    if (closing) {
      // Carry the swipe's downward momentum into the close instead of stalling on a fixed ease-in curve.
      const remaining = Math.max(0, (surface.offsetHeight || 1) - ended.distance);
      const duration = Math.max(80, Math.min(200, Math.round(remaining / Math.max(velocity, 1.2))));
      surface.style.transition = `transform ${duration}ms ease-out`;
      dialog.style.transition = `background-color ${duration}ms ease-out`;
      surface.style.removeProperty('transform');
      dialog.style.removeProperty('background-color');
      const cleanup = () => {
        surface.style.removeProperty('transition');
        dialog.style.removeProperty('transition');
      };
      surface.addEventListener('transitionend', cleanup, { once: true, signal });
      setTimeout(cleanup, duration + 50);
      dismiss();
    } else {
      // The sheet's own transitions spring it back up from where it is.
      reset();
    }
  };
  surface.addEventListener('touchend', end, { signal, passive: true });
  surface.addEventListener('touchcancel', end, { signal, passive: true });
  signal.addEventListener('abort', reset, { once: true });
}
