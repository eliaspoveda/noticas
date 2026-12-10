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
