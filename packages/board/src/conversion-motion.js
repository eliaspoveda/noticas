// A task dropped among notes, or a note among tasks, is drawn again in its new form. Measure the old card so the
// new one can change into it in place: the text glides to its new indent while the checkbox fades away or in.
// Callers skip this when motion is reduced.
import { ease, easeExit } from './motion.js';

/** @typedef {{ rect: DOMRect, text: DOMRect | undefined, check: { element: HTMLElement, rect: DOMRect } | null }} ConversionSnapshot */

export const conversionTiming = { duration: 280, easing: ease };
/**
 * @param {Element | null | undefined} card
 * @returns {ConversionSnapshot | null}
 */
export function captureConvertingCard(card) {
  if (!card) return null;
  const check = card.querySelector(':scope > .task-check');
  return {
    rect: card.getBoundingClientRect(),
    text: card.querySelector(':scope > .task-text')?.getBoundingClientRect(),
    check: check && { element: /** @type {HTMLElement} */ (check.cloneNode(true)), rect: check.getBoundingClientRect() },
  };
}
// The text never crosses a visible checkbox: leaving tasks, the checkbox clears out before the text moves into
// its place; joining them, the text moves aside before the checkbox comes in.
/** @type {KeyframeAnimationOptions} */
const checkOut = { duration: 120, easing: easeExit, fill: 'forwards' };
const textAfterCheck = 90;
/** @type {KeyframeAnimationOptions} */
const checkIn = { duration: 160, delay: 95, easing: ease, fill: 'backwards' };
/**
 * @param {Element | null | undefined} card
 * @param {ConversionSnapshot | null | undefined} before
 * @param {KeyframeAnimationOptions} [timing]
 */
export function morphConvertedCard(card, before, timing = conversionTiming) {
  if (!card || !before) return;
  const rect = card.getBoundingClientRect();
  const text = card.querySelector(':scope > .task-text');
  const check = card.querySelector(':scope > .task-check');
  const oldCheck = !check ? before.check : null;
  if (text && before.text) {
    // Relative to the card, which the row slide already carries from its old place. Keep vertical compensation
    // in step with the card slide at delay 0 while delaying only the horizontal glide past a leaving checkbox.
    const now = text.getBoundingClientRect();
    const dx = before.text.left - before.rect.left - (now.left - rect.left);
    const dy = before.text.top - before.rect.top - (now.top - rect.top);
    if (Math.abs(dy) >= .5) {
      text.animate({ translate: [`0 ${dy}px`, '0 0'] }, timing);
    }
    if (Math.abs(dx) >= .5) {
      text.animate({ transform: [`translateX(${dx}px)`, 'none'] },
        { ...timing, delay: oldCheck ? textAfterCheck : 0, fill: 'backwards' });
    }
  }
  if (check && !before.check) {
    check.animate({ opacity: [0, 1], scale: [.6, 1] }, checkIn);
  } else if (oldCheck) {
    // The old checkbox stays on the card, out of its layout, and shrinks away where it was.
    const ghost = oldCheck.element;
    ghost.querySelector('input')?.remove();
    ghost.setAttribute('aria-hidden', 'true');
    Object.assign(ghost.style, {
      position: 'absolute', margin: '0', pointerEvents: 'none',
      left: `${oldCheck.rect.left - before.rect.left}px`, top: `${oldCheck.rect.top - before.rect.top}px`,
      width: `${oldCheck.rect.width}px`, height: `${oldCheck.rect.height}px`,
    });
    card.append(ghost);
    const fade = ghost.animate({ opacity: [1, 0], scale: [1, .6] }, checkOut);
    const remove = () => ghost.remove();
    void fade.finished.then(remove, remove);
  }
}
