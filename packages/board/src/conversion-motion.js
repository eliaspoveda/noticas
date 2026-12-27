// A task dropped among notes, or a note among tasks, is drawn again in its new form. Measure the old card so the
// new one can change into it in place: the text glides to its new indent while the checkbox fades away or in.
// Callers skip this when motion is reduced.
import { ease, prefersReducedMotion } from './motion.js';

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
const checkOut = { duration: 140, easing: 'ease-out', fill: 'forwards' };
const textAfterCheck = 110;
const checkIn = { duration: 180, delay: 120, easing: 'ease-out', fill: 'backwards' };
export function morphConvertedCard(card, before, timing = conversionTiming) {
  if (!card || !before) return;
  const rect = card.getBoundingClientRect();
  const text = card.querySelector(':scope > .task-text');
  const check = card.querySelector(':scope > .task-check');
  const losesCheck = !check && before.check;
  if (text && before.text) {
    // Relative to the card, which the row slide already carries from its old place.
    const now = text.getBoundingClientRect();
    const dx = before.text.left - before.rect.left - (now.left - rect.left);
    const dy = before.text.top - before.rect.top - (now.top - rect.top);
    if (dx || dy) {
      text.animate({ transform: [`translate(${dx}px, ${dy}px)`, 'none'] },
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
  return { focused, rects: TURNED_PAGE_PARTS.map(selector => page.querySelector(selector)?.getBoundingClientRect() ?? null) };
}

export function animateTurnedPage(page, { focused, rects }) {
  const field = focused && page.querySelector(`textarea[name="${CSS.escape(focused)}"]`);
  /** @type {HTMLElement | null} */ (field || page.querySelector('.checkbox-tool'))?.focus({ preventScroll: true });
  if (prefersReducedMotion()) return page;
  TURNED_PAGE_PARTS.forEach((selector, index) => {
    const part = page.querySelector(selector);
    const from = rects[index];
    if (!part || !from) return;
    const to = part.getBoundingClientRect();
    const dx = from.left - to.left;
    const dy = from.top - to.top;
    if (dx || dy) part.animate([{ translate: `${dx}px ${dy}px` }, { translate: '0 0' }], { duration: 200, easing: ease });
  });
  page.querySelector('.task-screen-title .task-check')?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 150, easing: 'ease' });
  return page;
}
