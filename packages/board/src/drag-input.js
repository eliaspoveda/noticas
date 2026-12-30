import { pauseMouseHover } from './mouse-hover.js';
import { fadeOutListDragScrollbar } from './list-scroll.js';
import { ease } from './motion.js';

/**
 * @typedef {object} Gesture What a drag controller keeps for the item being held, as far as its input goes.
 * @property {boolean} [active] Whether the item has lifted; until then it is only held.
 * @property {boolean} [keyboard]
 * @property {boolean} [touch] A finger that lifts the item by holding it.
 * @property {string} [pointerType]
 * @property {number} [pointerId]
 * @property {number} startX
 * @property {number} startY
 * @property {number} x
 * @property {number} y
 * @property {number} [raf]
 *
 * @typedef {{ left: number, top: number }} Point
 * @typedef {() => boolean} ReducedMotion
 */

// Own the temporary listeners and timers for a gesture. The controllers own
// placement, preview, and the decision to commit a drop.
// `vertical`: the items only move up and down, so a finger that sets off sideways, as an edge swipe for Back does,
// never lifts one.
/**
 * @param {HTMLElement} board
 * @param {{ begin: () => void, move: () => void, up: (event: PointerEvent) => void, finish: (cancelled?: boolean) => void,
 *   arrowKeys: string[], moveKeyboard: (key: string, event: KeyboardEvent) => void, touch?: boolean, vertical?: boolean }} controller
 */
export function attachDragInput(board, { begin, move, up, finish, arrowKeys, moveKeyboard, touch = false, vertical = false }) {
  /** @type {Gesture | null} */
  let gesture = null;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let hold;
  let suppressClick = false;

  /** @param {PointerEvent} event */
  function pointerMove(event) {
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    gesture.x = event.clientX;
    gesture.y = event.clientY;
    if (!gesture.active && Math.hypot(gesture.x - gesture.startX, gesture.y - gesture.startY) > 6) {
      if (gesture.touch) return finish(true);
      if (vertical && gesture.pointerType === 'touch'
        && Math.abs(gesture.x - gesture.startX) > Math.abs(gesture.y - gesture.startY)) return finish(true);
      begin();
    }
    if (!gesture.active) return;
    event.preventDefault();
    move();
  }

  /** @param {PointerEvent} event */
  function pointerUp(event) {
    if (event.pointerId === gesture?.pointerId) up(event);
  }

  /** @param {PointerEvent} event */
  function pointerCancel(event) {
    if (event.pointerId === gesture?.pointerId) finish(true);
  }

  function blur() {
    finish(true);
  }

  /** @param {KeyboardEvent} event */
  function keydown(event) {
    const { key } = event;
    if (key !== 'Escape' && (!gesture?.keyboard || ![' ', 'Enter', 'Tab', ...arrowKeys].includes(key))) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (key === 'Escape' || key === 'Tab') finish(true);
    else if (event.repeat && (key === ' ' || key === 'Enter')) return;
    else if (key === ' ' || key === 'Enter') finish();
    else moveKeyboard(key, event);
  }

  if (touch) {
    // Let a swipe scroll the container until a hold picks up the item.
    board.addEventListener('touchmove', event => {
      if (gesture?.touch && gesture.active && event.cancelable) event.preventDefault();
    }, { passive: false });
    board.addEventListener('contextmenu', event => {
      if (gesture?.touch) event.preventDefault();
    });
  }
  board.addEventListener('click', event => {
    if (suppressClick) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);

  return {
    /** @param {Gesture} next */
    track(next) {
      gesture = next;
      if (!gesture.keyboard) {
        if (gesture.touch) hold = setTimeout(begin, 350);
        document.addEventListener('pointermove', pointerMove, { passive: false });
        document.addEventListener('pointerup', pointerUp);
        document.addEventListener('pointercancel', pointerCancel);
      }
      document.addEventListener('keydown', keydown, true);
      window.addEventListener('blur', blur);
    },
    release() {
      clearTimeout(hold);
      if (gesture?.raf) cancelAnimationFrame(gesture.raf);
      document.removeEventListener('pointermove', pointerMove);
      document.removeEventListener('pointerup', pointerUp);
      document.removeEventListener('pointercancel', pointerCancel);
      document.removeEventListener('keydown', keydown, true);
      window.removeEventListener('blur', blur);
      if (gesture?.active && !gesture.keyboard) {
        suppressClick = true;
        setTimeout(() => { suppressClick = false; }, 0);
      }
      gesture = null;
    },
  };
}

// While a ghost with a marker exists, <body> carries `has-<marker>` (for example
// `has-task-drag-ghost`). Styles use those classes instead of `body:has(> .task-drag-ghost)`,
// which makes Chrome restyle and lay out the whole page whenever any element is inserted.
/** @type {Map<string, Set<Element>>} */
const ghostsByMarker = new Map();
/** @type {WeakMap<Element, string>} */
const markerOf = new WeakMap();

/** @param {string} marker */
function updateGhostMarker(marker) {
  const ghosts = ghostsByMarker.get(marker) ?? new Set();
  // A ghost removed without removeDragGhost is dropped here, so the class cannot get stuck.
  for (const ghost of ghosts) if (!ghost.isConnected) ghosts.delete(ghost);
  document.body.classList.toggle(`has-${marker}`, ghosts.size > 0);
  pauseMouseHover([...ghostsByMarker.values()].some(set => [...set].some(ghost => ghost.isConnected)));
}

/** @param {Element} ghost */
export function removeDragGhost(ghost) {
  ghost.remove();
  const marker = markerOf.get(ghost);
  if (marker) updateGhostMarker(marker);
}

// A list's box reaches past its cards, into the header's top padding, a scrollbar's gutter and the room below them.
// The dragged copy is painted and stroked only where its header row and visible cards are, so it is told their bounds,
// and so is a list whose header the mouse is over, which has the same line around it.
/** @param {HTMLElement} list @param {HTMLElement} [ghost] */
export function frameListGhost(list, ghost = list) {
  const box = list.getBoundingClientRect();
  const headEl = list.querySelector('.list-head');
  const head = headEl?.getBoundingClientRect();
  const body = list.querySelector('.list-body')?.getBoundingClientRect();
  const content = list.querySelector('.list-content')?.getBoundingClientRect();
  if (!headEl || !head || !body || !content) return;
  const headTop = head.top + (parseFloat(getComputedStyle(headEl)?.paddingTop) || 0);
  ghost.style.setProperty('--ghost-card-top', `${Math.max(0, headTop - box.top)}px`);
  ghost.style.setProperty('--ghost-card-end', `${Math.max(0, box.right - head.right)}px`);
  ghost.style.setProperty('--ghost-card-bottom', `${Math.max(0, box.bottom - Math.min(content.bottom, body.bottom))}px`);
}

/**
 * Clones `node` and strips `id` attributes from the clone and its descendants so it never collides with live DOM IDs.
 * @template {Element} T
 * @param {T} node
 * @returns {T}
 */
export function cloneWithoutIds(node) {
  const clone = /** @type {T} */ (node.cloneNode(true));
  if (clone.id) clone.removeAttribute('id');
  clone.querySelectorAll('[id]').forEach(child => child.removeAttribute('id'));
  return clone;
}

/**
 * @param {HTMLElement} element
 * @param {HTMLElement} host
 * @param {{ width: number, height: number }} rect
 * @param {string} extraClass
 * @param {boolean} [lockHeight]
 * @param {string} [marker]
 */
export function createDragGhost(element, host, rect, extraClass, lockHeight = false, marker = extraClass) {
  const ghost = cloneWithoutIds(element);
  // A copy keeps what a field was given in its markup, not what was typed in it since.
  const fields = element.querySelectorAll?.('textarea') ?? [];
  ghost.querySelectorAll?.('textarea').forEach((field, i) => { field.value = fields[i].value; });
  ghost.classList.add('drag-ghost');
  if (extraClass) ghost.classList.add(extraClass);
  ghost.setAttribute('aria-hidden', 'true');
  ghost.inert = true;
  ghost.style.width = `${rect.width}px`;
  if (lockHeight) ghost.style.height = `${rect.height}px`;
  ghost.style.left = '0';
  ghost.style.top = '0';
  const isList = Boolean(element.matches?.('.list'));
  if (isList) frameListGhost(element, ghost);
  host.append(ghost);
  if (isList) fadeOutListDragScrollbar(element, ghost);
  if (marker) {
    markerOf.set(ghost, marker);
    if (!ghostsByMarker.has(marker)) ghostsByMarker.set(marker, new Set());
    ghostsByMarker.get(marker)?.add(ghost);
    updateGhostMarker(marker);
  }
  return ghost;
}

// Over the category tabs a dragged card shrinks so the tabs stay readable, and it never rises over the tab row:
// it waits just below the tabs, or just below the pill of the tab it would drop on. The ghost's
// --list-preview-progress (set to the returned progress) eases between the lifted and the compact size.
// Whether a strip of category tabs runs down the page, as in the desktop sidebar, rather than across it. Its layout
// says so, not its shape: a sidebar with only a category or two is wider than it is tall.
/** @param {Element} element */
export function stripRunsDown(element) {
  return typeof getComputedStyle === 'function' && getComputedStyle(element).flexDirection.startsWith('column');
}

/**
 * @param {{ x: number, y: number, offsetX: number, offsetY: number, width: number, strip: DOMRect, beside: boolean,
 *   target?: Element | null }} options
 */
export function categoryPreviewTransform({ x, y, offsetX, offsetY, width, strip, beside, target }) {
  const overStrip = Boolean(target) || (x >= strip.left && x <= strip.right && y >= strip.top && y <= strip.bottom);
  const progress = 'var(--list-preview-progress)';
  const compactScale = .72;
  const maxLeft = document.documentElement.clientWidth - width * compactScale - 8;
  const compactLeft = Math.max(8, Math.min(x - offsetX * compactScale, maxLeft));
  const lift = 'var(--drag-lift-scale)';
  const left = x - offsetX;
  const top = y - offsetY;
  const liftedLeft = `(${left}px + ${offsetX}px * (1 - ${lift}))`;
  // Tabs in a row above the board hold the card below them; tabs in a sidebar hold it beside them, so the tab
  // being aimed at stays in sight.
  const edge = target?.firstElementChild?.getBoundingClientRect();
  const minLeft = beside ? (edge ? edge.right : strip.right) + 4 : -1e5;
  const previewLeft = `max(${minLeft}px, ${liftedLeft} * (1 - ${progress}) + ${compactLeft}px * ${progress})`;
  const minTop = beside ? -1e5 : edge ? edge.bottom + 4 : strip.bottom;
  const previewTop = `max(${minTop}px, ${top}px + ${offsetY}px * (1 - ${lift}))`;
  const scale = `calc(${lift} * (1 - ${progress}) + ${compactScale} * ${progress})`;
  return { progress: overStrip ? '1' : '0', transform: `translate3d(${previewLeft}, ${previewTop}, 0) scale(${scale})` };
}

/** @param {number} left @param {number} top @param {number} offsetX @param {number} offsetY */
export function liftedDragTransform(left, top, offsetX, offsetY) {
  const scale = 'var(--drag-lift-scale)';
  return `translate3d(${left}px, ${top}px, 0) translate(calc(${offsetX}px * (1 - ${scale})), calc(${offsetY}px * (1 - ${scale}))) scale(${scale})`;
}

/**
 * @param {HTMLElement} ghost @param {Point} rect @param {ReducedMotion} reducedMotion @param {() => void} settle
 * @param {string} [easing] @param {number} [hold]
 */
export function settleDragGhost(ghost, rect, reducedMotion, settle, easing = ease, hold = 0) {
  if (reducedMotion()) return settle();
  const transform = getComputedStyle(ghost).transform;
  ghost.classList.add('drag-ghost-settling');
  const duration = 160;
  const landing = `translate3d(${rect.left}px, ${rect.top}px, 0)`;
  /** @type {Keyframe[]} */
  const frames = [{ transform, easing }, { transform: landing, offset: duration / (duration + hold) }];
  if (hold) frames.push({ transform: landing });
  const animation = ghost.animate(frames, { duration: duration + hold, fill: 'forwards' });
  animation.finished.then(settle, settle);
}
