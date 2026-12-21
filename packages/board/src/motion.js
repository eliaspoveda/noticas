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

// A newly loaded screen fades in briefly once the startup screen gives way, instead of snapping onto the page.
export const screenRevealTiming = { duration: 180, easing: 'ease-out', fill: 'backwards' };

export function revealScreen(element) {
  if (!element || typeof element.animate !== 'function' || prefersReducedMotion()) return null;
  return element.animate([{ opacity: 0 }, { opacity: 1 }], screenRevealTiming);
}
