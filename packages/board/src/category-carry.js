import { createDragGhost, removeDragGhost } from './drag-input.js';
import { ease, prefersReducedMotion } from './motion.js';

/**
 * @typedef {import('./drag-input.js').Point} Point
 * @typedef {import('./drag-input.js').ReducedMotion} ReducedMotion
 * @typedef {(Element | null | undefined)[]} Surfaces
 * @typedef {{ ghost: HTMLElement, step: number, id?: string }} CarriedFollower An item that floats behind the dragged one.
 * @typedef {CarriedFollower & { item: HTMLElement | null }} Follower
 */

// What a dragged task and a dragged list share when they travel between categories: which tab is under the
// pointer, holding over it to open it, and the stack of selected items that travels with the dragged one.

// Holding a dragged item over another category's tab for this long opens that category.
export const CATEGORY_HOVER_DELAY = 500;
// Each item stacked behind the dragged one sits this much further down and to the side.
const STACK_STEP = 12;
const STACK_EASING = ease;

// The category tab, or on phones the category icon, under the pointer, other than the open one.
/** @param {number} x @param {number} y @param {Surfaces} surfaces @returns {HTMLElement | null} */
export function categoryTargetAt(x, y, surfaces) {
  const tab = /** @type {HTMLElement | null | undefined} */ (document.elementFromPoint(x, y)
    ?.closest('.category-tab[aria-selected="false"],.category-bar-tab:not([aria-current="true"])'));
  return tab && surfaces.some(surface => surface?.contains(tab)) ? tab : null;
}

// The open category's own tab or icon under the pointer.
/** @param {number} x @param {number} y @param {Surfaces} surfaces @returns {HTMLElement | null} */
export function openCategoryTabAt(x, y, surfaces) {
  const tab = /** @type {HTMLElement | null | undefined} */ (document.elementFromPoint(x, y)
    ?.closest('.category-tab[aria-selected="true"],.category-bar-tab[aria-current="true"]'));
  return tab && surfaces.some(surface => surface?.contains(tab)) ? tab : null;
}

/** @param {HTMLElement} tab */
export const categoryIdOf = tab => tab.dataset.category ?? tab.dataset.id ?? '';

// Once holding over a tab has opened its category, the tab blinks the drop highlight to say so.
/** @param {string} id */
export function blinkCategory(id) {
  // Without motion, an opened category just opens.
  if (prefersReducedMotion()) return;
  for (const tab of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.category-tab, .category-bar-tab'))) {
    if (categoryIdOf(tab) !== id) continue;
    tab.classList.remove('category-opened');
    void tab.offsetWidth;
    tab.classList.add('category-opened');
    // The tab shows as the open category the moment the blink ends.
    const end = () => tab.classList.remove('category-opened');
    tab.addEventListener('animationend', end, { once: true });
    setTimeout(end, 600);
  }
}

// Lights the tab under a dragged item and, once it has been held there long enough, calls open(tab).
/** @param {(tab: HTMLElement) => void} open */
export function createCategoryHover(open) {
  /** @type {HTMLElement | null} */
  let tab = null;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  function clear() {
    clearTimeout(timer);
    tab?.classList.remove('list-drop-target');
    tab = null;
  }
  return {
    get tab() { return tab; },
    /** @param {HTMLElement | null} next @param {boolean} [canOpen] */
    set(next, canOpen = true) {
      if (next === tab) return;
      clear();
      tab = next;
      if (!next) return;
      next.classList.add('list-drop-target');
      if (canOpen) timer = setTimeout(() => open(next), CATEGORY_HOVER_DELAY);
    },
    clear,
  };
}

// The selected items leave their slots and fly from where they were to a stack behind the dragged one.
// copy(item) returns the element to float, and starts are the items' rectangles before they left.
/**
 * @param {HTMLElement[]} items
 * @param {DOMRect[]} starts
 * @param {{ copy: (item: HTMLElement, rect: DOMRect) => HTMLElement, reducedMotion: ReducedMotion }} options
 */
export function liftStack(items, starts, { copy, reducedMotion }) {
  const stack = items.map((item, index) => {
    const ghost = copy(item, starts[index]);
    ghost.classList.add('drag-follower');
    ghost.style.zIndex = `calc(var(--layer-drag) - ${index + 1})`;
    return { item, ghost, step: Math.min(index + 1, 3), id: item.dataset.task ?? item.dataset.list ?? item.dataset.id };
  });
  return {
    stack,
    // Call once the stack has its place behind the dragged item.
    flyIn() {
      if (reducedMotion()) return;
      stack.forEach(({ ghost }, index) => {
        const now = ghost.getBoundingClientRect();
        const start = starts[index];
        ghost.animate({ translate: [`${start.left - now.left}px ${start.top - now.top}px`, '0px 0px'] },
          { duration: 280, delay: 30 * index, easing: STACK_EASING, fill: 'backwards' });
      });
    },
  };
}

/** @param {HTMLElement} item @param {{ width: number, height: number }} rect @param {string} ghostClass @param {string} [marker] */
export function copyForStack(item, rect, ghostClass, marker) {
  const ghost = createDragGhost(item, document.body, rect, ghostClass, true, marker);
  for (const name of ['list-batch-lifted', 'list-selected', 'task-selected']) ghost.classList.remove(name);
  ghost.removeAttribute('data-task');
  return ghost;
}

// Keeps the stack behind the dragged item as it moves or shrinks over the category tabs.
/** @param {CarriedFollower[] | undefined} stack @param {HTMLElement} leader */
export function followStack(stack = [], leader) {
  if (!stack.length) return;
  const { transform } = leader.style;
  const progress = leader.style.getPropertyValue('--list-preview-progress');
  for (const { ghost, step } of stack) {
    ghost.style.transform = `${transform} translate(${STACK_STEP * step}px, ${STACK_STEP * step}px)`;
    if (progress) ghost.style.setProperty('--list-preview-progress', progress);
  }
}

// The stack lands with the dragged item and fades as the items appear in their new places.
/** @param {CarriedFollower[] | undefined} stack @param {Point} landing @param {ReducedMotion} reducedMotion */
export function landStack(stack = [], { left, top }, reducedMotion) {
  if (reducedMotion()) return removeStack(stack);
  for (const { ghost, step } of stack) {
    const landing = `translate3d(${left + STACK_STEP * step}px, ${top + STACK_STEP * step}px, 0)`;
    ghost.classList.add('drag-ghost-settling');
    const remove = () => removeDragGhost(ghost);
    ghost.animate([{ transform: getComputedStyle(ghost).transform, opacity: 1 }, { transform: landing, opacity: 0 }],
      { duration: 200, easing: STACK_EASING, fill: 'forwards' }).finished.then(remove, remove);
  }
}

// Each item in the stack follows the dragged one into a tab, a moment after the last.
/**
 * @param {CarriedFollower[] | undefined} stack
 * @param {(ghost: HTMLElement) => { transform: string, opacity?: number }} targetFor
 * @param {ReducedMotion} reducedMotion
 */
export function flyStackInto(stack = [], targetFor, reducedMotion) {
  return stack.map(({ ghost }, index) => {
    const remove = () => removeDragGhost(ghost);
    if (reducedMotion()) return remove();
    ghost.classList.add('drag-ghost-settling', 'list-flight-ghost');
    const target = targetFor(ghost);
    return ghost.animate([{ transform: getComputedStyle(ghost).transform, opacity: 1 }, { transform: target.transform, opacity: target.opacity ?? 1 }], {
      duration: 260, delay: 50 * (index + 1), easing: 'cubic-bezier(.35,0,.2,1)', fill: 'both',
    }).finished.then(remove, remove);
  });
}

// A cancelled drag sends each item home: homeOf(entry) names the element now back in its slot, which stays
// invisible until its floating copy arrives.
/** @template {CarriedFollower} T @param {T[] | undefined} stack @param {(entry: T) => HTMLElement | null} homeOf @param {ReducedMotion} reducedMotion */
export function returnStack(stack = [], homeOf, reducedMotion) {
  for (const entry of stack) {
    const home = homeOf(entry);
    if (!home || reducedMotion()) { removeDragGhost(entry.ghost); continue; }
    const done = () => {
      removeDragGhost(entry.ghost);
      home.style.visibility = '';
    };
    const rect = home.getBoundingClientRect();
    home.style.visibility = 'hidden';
    entry.ghost.classList.add('drag-ghost-settling');
    entry.ghost.animate([{ transform: getComputedStyle(entry.ghost).transform }, { transform: `translate3d(${rect.left}px, ${rect.top}px, 0)` }],
      { duration: 220, easing: STACK_EASING, fill: 'forwards' }).finished.then(done, done);
  }
}

/** @param {{ ghost: HTMLElement }[] | undefined} stack @param {ReducedMotion} reducedMotion */
export function fadeStack(stack = [], reducedMotion) {
  for (const { ghost } of stack) {
    const remove = () => removeDragGhost(ghost);
    if (reducedMotion()) { remove(); continue; }
    ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, easing: 'ease-out', fill: 'forwards' }).finished.then(remove, remove);
  }
}

/** @param {CarriedFollower[] | undefined} [stack] */
export function removeStack(stack = []) {
  for (const { ghost } of stack) removeDragGhost(ghost);
}
