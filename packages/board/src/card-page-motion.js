// A saved note or task opens as a page that grows out of its card on the board and shrinks back into it, the card's
// face fading into the page's as they change shape, so the two read as one thing (styles.css times it). Its checkbox,
// title, text and pictures don't fade with the face: each travels on its own from its place on the card to its place
// on the page, so they are seen moving there. A page with no card on screen, such as one for something being deleted,
// rises into place and sinks away instead.
import { reduce } from './board-motion.js';

const MOVING = 'card-page';
// Tidies up after the motion under way, if there is one, so it can't undo a newer one as it ends.
/** @type {(() => void) | null} */
let endMoving = null;

// The parts that travel on their own: their names, then where each is on a card and on its page.
const PARTS = [
  ['card-page-check', ':scope > .task-check', '.task-screen-title .task-check'],
  ['card-page-title', '.task-title > h3.task-field', 'textarea[name="title"]'],
  ['card-page-text', '.task-text > p.task-field, .task-title > p.note-text', 'textarea[name="details"]'],
];

// Text grows or shrinks between the card's size and the page's; the checkbox and pictures keep to their own shapes.
const SCALED = new Set(['card-page-title', 'card-page-text']);

/** The parts of a card or page that are there to travel: a page's empty field has nothing on the card to meet. Each
 * picture is a part of its own, found by its image, so it goes to its own tile whatever the order around it.
 * @param {Element | null} element @returns {[string, HTMLElement][]} */
function parts(element) {
  if (!element) return [];
  const card = element.matches('.task');
  /** @type {[string, HTMLElement][]} */
  const found = PARTS.flatMap(([name, onCard, onPage]) => {
    const part = /** @type {HTMLElement | null} */ (element.querySelector(card ? onCard : onPage));
    return part && !(part instanceof HTMLTextAreaElement && !part.value) ? [[name, part]] : [];
  });
  const pictures = /** @type {NodeListOf<HTMLElement>} */ (element.querySelectorAll(card
    ? '.task-text > .task-images .task-image[data-image-id]' : '.image-field-images:not([hidden]) .image-tile[data-image-id]'));
  for (const picture of pictures) found.push([`card-page-image-${CSS.escape(picture.dataset.imageId ?? '')}`, picture]);
  return found;
}

/** @param {Element | null | undefined} element */
export function onScreen(element) {
  if (!element?.isConnected) return null;
  const box = element.getBoundingClientRect();
  return box.width && box.height && box.bottom > 0 && box.top < innerHeight ? element : null;
}

/**
 * Runs `update`, which opens or closes a page, as one motion from `from`, as it is now, to what `to` finds once
 * the update is done. Either may be missing, and then the other comes or goes on its own. `under` is the card left
 * under the page, hidden while the page moves so the board doesn't show a second copy of it fading in or out.
 * @param {() => void} update @param {Element | null} from @param {() => Element | null} to
 * @param {{ closing: boolean, under: () => Element | null }} options
 */
export function moveCardPage(update, from, to, { closing, under }) {
  if (!document.startViewTransition || reduce.matches) {
    update();
    return;
  }
  endMoving?.();
  const root = document.documentElement;
  /** @type {Set<HTMLElement>} */
  const touched = new Set();
  let ended = false;
  // A motion overtaken before its update ran still makes its change, but leaves nothing styled behind.
  const style = (element, property, value) => {
    if (!element || ended) return;
    element.style[property] = value;
    touched.add(element);
  };
  // The colour a thing shows on: its own background, or else the nearest one behind it, as a task's row shows its list's.
  const fill = element => {
    for (let at = element; at; at = at.parentElement) {
      const colour = getComputedStyle(at).backgroundColor;
      if (colour !== 'rgba(0, 0, 0, 0)' && colour !== 'transparent') return colour;
    }
    return 'transparent';
  };
  const fromFill = fill(from);
  style(from, 'viewTransitionName', MOVING);
  const name = (part, value) => {
    style(part, 'viewTransitionName', value);
    style(part, 'viewTransitionClass', value && (value.startsWith('card-page-image-') ? 'card-page-part card-page-image' : 'card-page-part'));
  };
  const fromParts = new Map(parts(from));
  for (const [partName, part] of fromParts) name(part, partName);
  if (closing) style(under(), 'visibility', 'hidden');
  root.classList.add('card-page-moving');
  root.classList.toggle('card-page-closing', closing);
  const transition = document.startViewTransition(() => {
    style(from, 'viewTransitionName', '');
    for (const part of fromParts.values()) name(part, '');
    update();
    const end = to();
    style(end, 'viewTransitionName', MOVING);
    // Only with somewhere to come from: a page rising on its own brings its parts with it.
    if (from) {
      for (const [partName, part] of parts(end)) {
        name(part, partName);
        // Text grows or shrinks between the card's size and the page's as it goes, so the two meet at one size.
        const start = fromParts.get(partName);
        const scale = start && parseFloat(getComputedStyle(part).fontSize) / parseFloat(getComputedStyle(start).fontSize);
        if (scale && SCALED.has(partName) && !ended) root.style.setProperty(`--${partName}-scale`, String(scale));
      }
    }
    // The card hidden under the page is the one it goes back into, unless the board drew it afresh.
    if (closing) style(end, 'visibility', '');
    if (!closing) style(under(), 'visibility', 'hidden');
    // Between the card's face going and the page's coming, the shape is filled with their colours, one turning into
    // the other. A page with nothing to grow from has no fill.
    if (ended) return;
    root.style.setProperty('--card-page-from', from && end ? fromFill : 'transparent');
    root.style.setProperty('--card-page-to', from && end ? fill(end) : 'transparent');
  });
  void transition.ready.catch(() => {});
  const finish = () => {
    if (ended) return;
    ended = true;
    if (endMoving === finish) endMoving = null;
    for (const element of touched) element.style.viewTransitionName = element.style.viewTransitionClass = element.style.visibility = '';
    root.classList.remove('card-page-moving', 'card-page-closing');
    root.style.removeProperty('--card-page-from');
    root.style.removeProperty('--card-page-to');
    for (const partName of SCALED) root.style.removeProperty(`--${partName}-scale`);
  };
  endMoving = finish;
  void transition.finished.then(finish, finish);
}
