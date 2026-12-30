// On Android the new-task sheet rides on top of the keyboard. The app lays the keyboard over the page
// instead of resizing it, and reports each slide's distance, duration and curve, so the sheet moves in a
// single compositor animation that matches the keyboard frame for frame.
import { prefersReducedMotion } from './motion.js';

/**
 * @param {HTMLElement} dialog
 * @param {HTMLElement} surface
 * @param {{ signal: AbortSignal, onLift?: (lift: number) => void, onDismiss?: () => void }} options
 */
export function rideKeyboard(dialog, surface, { signal, onLift, onDismiss }) {
  /** @type {Animation | null} */
  let slide = null;
  let lift = 0;
  let waiting = true;
  dialog.classList.add('task-sheet-awaiting-keyboard');
  // The sheet waits below the screen for the keyboard, then slides in with the keyboard's own timing.
  /** @param {{ duration: number, easing: string } | null} [timing] */
  const release = timing => {
    if (!waiting) return;
    waiting = false;
    if (timing && !prefersReducedMotion()) {
      surface.style.transition = `transform ${timing.duration}ms ${timing.easing}`;
      setTimeout(() => surface.style.removeProperty('transition'), timing.duration + 50);
    }
    dialog.classList.remove('task-sheet-awaiting-keyboard');
  };
  // A hardware keyboard, or one that never opens, still shows the sheet.
  const fallback = setTimeout(() => release(), 400);

  document.addEventListener('noticas-keyboardmove', event => {
    const { from, to, duration, easing: rawEasing } = /** @type {CustomEvent} */ (event).detail;
    let easing = rawEasing;
    if (![from, to, duration].every(Number.isFinite)) return;
    if (!CSS.supports('transition-timing-function', easing)) easing = 'ease-out';
    slide?.cancel();
    slide = null;
    surface.style.translate = `0 ${-to}px`;
    dialog.style.setProperty('--keyboard-lift', `${to}px`);
    onLift?.(to);
    const animated = duration > 0 && from !== to && !prefersReducedMotion();
    if (animated) {
      slide = surface.animate({ translate: [`0 ${-from}px`, `0 ${-to}px`] }, { duration, easing });
    }
    if (to > from) release(animated ? { duration, easing } : null);
    // Android's Back hides the keyboard without telling the page. When the keyboard goes away while a field
    // here still has focus, rather than because a button took it, the person went back, so the sheet goes too.
    const wasOpen = lift > 0;
    lift = to;
    if (wasOpen && to === 0 && document.activeElement?.matches('textarea') && surface.contains(document.activeElement)) {
      onDismiss?.();
    }
  }, { signal });

  signal.addEventListener('abort', () => {
    clearTimeout(fallback);
    slide?.cancel();
    dialog.classList.remove('task-sheet-awaiting-keyboard');
    dialog.style.removeProperty('--keyboard-lift');
  }, { once: true });
}
