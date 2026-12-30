// The motion the whole app shares, for animations run from JavaScript. The curves are the ones styles.css names
// --ease, --ease-exit and --ease-move, and a test keeps the two in step: what arrives settles into place, what leaves
// speeds away, and what moves between two places eases at both ends.
export const ease = 'cubic-bezier(.2,.8,.2,1)';
export const easeExit = 'cubic-bezier(.4,0,1,1)';
export const easeMove = 'cubic-bezier(.4,0,.2,1)';

// Whether the person asked their device for less motion. Asked each time, since the setting can change while the app
// is open.
export function prefersReducedMotion() {
  return matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Scrolls down to show a section that just opened, as far as its heading reaching the top of what scrolls.
 * @param {HTMLElement} section
 * @param {Element} heading
 * @param {HTMLElement} scroller
 */
export function scrollToOpened(section, heading, scroller) {
  const view = scroller.getBoundingClientRect();
  const overflow = section.getBoundingClientRect().bottom - view.bottom;
  const clear = parseFloat(globalThis.getComputedStyle?.(scroller).scrollPaddingTop ?? '') || 0;
  const delta = Math.min(overflow, heading.getBoundingClientRect().top - view.top - clear);
  if (delta > 0) scroller.scrollBy({ top: delta, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
}

// A newly loaded screen fades in briefly once the startup screen gives way, instead of snapping onto the page.
/** @type {KeyframeAnimationOptions} */
export const screenRevealTiming = { duration: 180, easing: 'ease-out', fill: 'backwards' };

/** @param {Element | null | undefined} element */
export function revealScreen(element) {
  if (!element || typeof element.animate !== 'function' || prefersReducedMotion()) return null;
  return element.animate([{ opacity: 0 }, { opacity: 1 }], screenRevealTiming);
}

// The tap pulse: a quick swell to its peak right after the haptic tick (90ms in), then a slower settle back to rest.
export const pulseDuration = 340;
export const pulsePeak = 90 / pulseDuration;
export const pulseScale = 1.16;
export const pulseOut = 'cubic-bezier(.2,.7,.3,1)';
export const pulseSettle = easeMove;

/** @param {Element | null | undefined} element */
export function pulseElement(element) {
  if (!element || typeof element.animate !== 'function' || prefersReducedMotion()) return null;
  return element.animate([
    { transform: 'scale(1)', easing: pulseOut },
    { transform: `scale(${pulseScale})`, offset: pulsePeak, easing: pulseSettle },
    { transform: 'scale(1)' },
  ], { duration: pulseDuration });
}

// The clicky press-down pulse for the mobile FAB: depresses quickly to pressScale, then snaps back past rest and settles.
export const pressDownDuration = 65;
export const pressReleaseDuration = 155;
export const pressScale = 0.88;
export const pressOvershoot = 1.02;
export const pressPulseDuration = pressDownDuration + pressReleaseDuration;

/** @param {Element | null | undefined} element */
export function pressElement(element) {
  if (!element || typeof element.animate !== 'function' || prefersReducedMotion()) return null;
  return element.animate([
    { transform: 'scale(1)', easing: pulseOut },
    { transform: `scale(${pressScale})`, offset: pressDownDuration / pressPulseDuration, easing: ease },
    { transform: `scale(${pressOvershoot})`, offset: (pressDownDuration + pressReleaseDuration * 0.55) / pressPulseDuration, easing: easeMove },
    { transform: 'scale(1)' },
  ], { duration: pressPulseDuration });
}
