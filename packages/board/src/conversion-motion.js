// A task dropped among notes, or a note among tasks, is drawn again in its new form. Measure the old card so the
// new one can change into it in place: the text glides to its new indent while the checkbox fades away or in.
// Callers skip this when motion is reduced.
import { ease, easeExit, prefersReducedMotion } from './motion.js';

export const conversionTiming = { duration: 280, easing: ease };
export function captureConvertingCard(card) {
  if (!card) return null;
  const check = card.querySelector(':scope > .task-check');
  return {
    rect: card.getBoundingClientRect(),
    text: card.querySelector(':scope > .task-text')?.getBoundingClientRect(),
    check: check && { element: check.cloneNode(true), rect: check.getBoundingClientRect() },
  };
}
// The text never crosses a visible checkbox: leaving tasks, the checkbox clears out before the text moves into
// its place; joining them, the text moves aside before the checkbox comes in.
/** @type {KeyframeAnimationOptions} */
const checkOut = { duration: 120, easing: easeExit, fill: 'forwards' };
const textAfterCheck = 90;
/** @type {KeyframeAnimationOptions} */
const checkIn = { duration: 160, delay: 95, easing: ease, fill: 'backwards' };
export function morphConvertedCard(card, before, timing = conversionTiming) {
  if (!card || !before) return;
  const rect = card.getBoundingClientRect();
  const text = card.querySelector(':scope > .task-text');
  const check = card.querySelector(':scope > .task-check');
  const losesCheck = !check && before.check;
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
        { ...timing, delay: losesCheck ? textAfterCheck : 0, fill: 'backwards' });
    }
  }
  if (check && !before.check) {
    check.animate({ opacity: [0, 1], scale: [.6, 1] }, checkIn);
  } else if (losesCheck) {
    // The old checkbox stays on the card, out of its layout, and shrinks away where it was.
    const ghost = before.check.element;
    ghost.querySelector('input')?.remove();
    ghost.setAttribute('aria-hidden', 'true');
    Object.assign(ghost.style, {
      position: 'absolute', margin: '0', pointerEvents: 'none',
      left: `${before.check.rect.left - before.rect.left}px`, top: `${before.check.rect.top - before.rect.top}px`,
      width: `${before.check.rect.width}px`, height: `${before.check.rect.height}px`,
    });
    card.append(ghost);
    const fade = ghost.animate({ opacity: [1, 0], scale: [1, .6] }, checkOut);
    const remove = () => ghost.remove();
    void fade.finished.then(remove, remove);
  }
}

const TURNED_PAGE_PARTS = ['textarea[name="title"]', 'textarea[name="details"]', '.task-sheet-tools'];

export function turnedPagePlaces(page, doc = document) {
  const focused = page.contains(doc.activeElement) && doc.activeElement instanceof HTMLTextAreaElement
    ? doc.activeElement.name : '';
  const checkEl = page.querySelector('.task-screen-title .task-check');
  const checkRect = checkEl?.getBoundingClientRect();
  return {
    focused,
    rects: TURNED_PAGE_PARTS.map(selector => page.querySelector(selector)?.getBoundingClientRect() ?? null),
    check: checkEl && checkRect?.width ? { element: checkEl.cloneNode(true), rect: checkRect } : null,
  };
}

/**
 * @param {HTMLElement} page
 * @param {{ focused: string, rects: (DOMRect | null)[], check?: { element: Node, rect: DOMRect } | null }} places
 */
export function animateTurnedPage(page, { focused, rects, check = null }) {
  const field = focused && page.querySelector(`textarea[name="${CSS.escape(focused)}"]`);
  /** @type {HTMLElement | null} */ (field || page.querySelector('.checkbox-tool'))?.focus({ preventScroll: true });
  if (prefersReducedMotion()) return page;
  const liveCheck = page.querySelector('.task-screen-title .task-check');
  const losesCheck = !liveCheck && Boolean(check);
  TURNED_PAGE_PARTS.forEach((selector, index) => {
    const part = page.querySelector(selector);
    const from = rects[index];
    if (!part || !from) return;
    const to = part.getBoundingClientRect();
    const dx = from.left - to.left;
    const dy = from.top - to.top;
    if (Math.abs(dy) >= .5) {
      part.animate([{ translate: `0 ${dy}px` }, { translate: '0 0' }], { duration: 200, easing: ease });
    }
    if (Math.abs(dx) >= .5) {
      part.animate([{ transform: `translateX(${dx}px)` }, { transform: 'none' }], {
        duration: 200, delay: losesCheck && index === 0 ? 70 : 0, easing: ease, fill: 'backwards',
      });
    }
  });
  if (liveCheck && !check) {
    liveCheck.animate({ opacity: [0, 1], scale: [.6, 1] }, { duration: 160, delay: 75, easing: ease, fill: 'backwards' });
  } else if (losesCheck && check) {
    const ghost = /** @type {HTMLElement} */ (check.element);
    ghost.querySelector('input')?.remove();
    ghost.setAttribute('aria-hidden', 'true');
    Object.assign(ghost.style, {
      position: 'fixed', zIndex: '2', margin: '0', pointerEvents: 'none',
      left: `${check.rect.left}px`, top: `${check.rect.top}px`,
      width: `${check.rect.width}px`, height: `${check.rect.height}px`,
    });
    page.append(ghost);
    const fade = ghost.animate({ opacity: [1, 0], scale: [1, .6] }, checkOut);
    const remove = () => ghost.remove();
    void fade.finished.then(remove, remove);
  }
  return page;
}
