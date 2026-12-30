import { attachDragInput, categoryPreviewTransform, createDragGhost, frameListGhost, liftedDragTransform, removeDragGhost, settleDragGhost, stripRunsDown } from './drag-input.js';
import { syncDroppedListScrollbar } from './list-scroll.js';
import {
  categoryIdOf, categoryTargetAt, copyForStack, openCategoryTabAt, createCategoryHover, fadeStack, flyStackInto, followStack, landStack,
  liftStack, removeStack, returnStack,
} from './category-carry.js';
import { isAndroid } from './platform.js';
import { ease } from './motion.js';
import { closestTo, find, findAll, part } from './dom.js';

/**
 * @typedef {import('./category-carry.js').Follower} Follower
 * @typedef {import('./drag-input.js').Gesture} Gesture
 * @typedef {'list' | 'tab' | 'category' | 'managed-list' | 'subtask'} ReorderKind
 *
 * @typedef {object} CarriedList A list being dragged from one category's board to another's.
 * @property {ReorderKind} type
 * @property {string} listId
 * @property {string | null} [categoryId] The category it comes from, which the app fills in as it opens the first other one.
 * @property {HTMLElement} card Shows where the list would go on a board it isn't part of.
 * @property {HTMLElement} ghost
 * @property {string[]} batch
 * @property {import('./category-carry.js').CarriedFollower[]} followers
 * @property {number} offsetX
 * @property {number} offsetY
 * @property {number} size
 * @property {number} x
 * @property {number} y
 * @property {number} [pointerId]
 *
 * @typedef {Omit<Gesture, 'active'> & { handle: HTMLElement, element: HTMLElement, original: HTMLElement[], index: number }} DragStart
 * @typedef {DragStart & { active?: false }} HeldDrag An item pressed but not lifted yet.
 * @typedef {DragStart & {
 *   active: true, afterLast: Element | null, size: number, offsetX: number, offsetY: number, ghost: HTMLElement, batch: string[],
 *   followers: Follower[], hover: ReturnType<typeof createCategoryHover>, listBody: HTMLElement | null, scrollTop: number,
 *   time?: number, travelled?: boolean, carried?: CarriedList | null, dropFirst?: boolean,
 * }} LiftedDrag
 *
 * @typedef {object} DragFeedback What every drag of the app is given.
 * @property {(text: string) => void} announce
 * @property {() => boolean} reducedMotion
 * @property {(kind: string, sound?: string) => void} pulse
 *
 * @typedef {object} ReorderOptions
 * @property {HTMLElement} board
 * @property {(id: string, index: number) => boolean | void} onDrop Returns false when the item can't go there.
 * @property {() => boolean} [canStart]
 * @property {() => void} [onStart]
 * @property {(id: string, index: number) => void} [onPreview]
 * @property {() => void} [onFinish]
 * @property {HTMLElement} [ghostHost]
 * @property {HTMLElement | null} [categoryStrip]
 * @property {(listId: string, categoryId: string, arrival: Promise<unknown> | undefined, batch: string[], fromCategoryId?: string) => void} [onCategoryDrop]
 * @property {HTMLElement | null} [archiveTarget]
 * @property {((listId: string, arrival: Promise<unknown> | undefined, batch: string[], fromCategoryId?: string) => void) | null} [onArchiveDrop]
 * @property {(id: string) => string[] | null | undefined} [getBatch]
 * @property {(id: string) => void} [onBatchDrop]
 * @property {((categoryId: string, carried: CarriedList) => boolean | void) | null} [onCategoryOpen]
 * @property {(carried: CarriedList, index: number) => { element: HTMLElement | null, batch?: (HTMLElement | null)[] } | null} [onCarriedDrop]
 * @property {HTMLElement} [scroller]
 *
 * @typedef {Omit<ReorderOptions, 'board' | 'ghostHost'> & DragFeedback & { list: HTMLElement, dialog: HTMLElement }} DialogReorderOptions
 * @typedef {ReturnType<typeof attachReorderDrag>} ReorderDrag
 */

/** @param {ReorderOptions & DragFeedback} options */
export function attachListDrag(options) {
  return attachReorderDrag(options, 'list');
}

/** @param {Omit<ReorderOptions, 'board'> & DragFeedback & { tabs: HTMLElement }} options */
export function attachTabDrag({ tabs, ...options }) {
  return attachReorderDrag({ ...options, board: tabs }, 'tab');
}

/** @param {DialogReorderOptions} options */
export function attachCategoryDrag({ list, dialog, ...options }) {
  return attachReorderDrag({ ...options, board: list, ghostHost: dialog }, 'category');
}

/** @param {DialogReorderOptions} options */
export function attachListReorderDrag({ list, dialog, ...options }) {
  return attachReorderDrag({ ...options, board: list, ghostHost: dialog }, 'managed-list');
}

// A task page's subtasks, picked up by their handles. `scroller` is the page that scrolls them.
/** @param {DialogReorderOptions} options */
export function attachSubtaskDrag({ list, dialog, ...options }) {
  return attachReorderDrag({ ...options, board: list, ghostHost: dialog }, 'subtask');
}

/** @param {HTMLElement} ghost @param {HTMLElement} target */
function transformAtCategory(ghost, target) {
  const tab = target.getBoundingClientRect();
  const strip = /** @type {HTMLElement} */ (target.parentElement).getBoundingClientRect();
  const left = Math.max(strip.left, Math.min(tab.left, strip.right));
  const right = Math.max(strip.left, Math.min(tab.right, strip.right));
  const width = ghost.offsetWidth;
  const height = ghost.offsetHeight;
  const scale = .6 * Math.min(Math.max(1, right - left) / width, tab.height / height);
  const x = (left + right - width * scale) / 2;
  const y = tab.top + (tab.height - height * scale) / 2;
  return `translate3d(${x}px, ${y}px, 0) scale(${scale})`;
}

/** @param {HTMLElement} ghost @param {string} from @param {string} to @param {number[]} opacity */
function animateListFlight(ghost, from, to, opacity) {
  ghost.classList.add('list-flight-ghost');
  return ghost.animate({ transform: [from, to], opacity }, {
    duration: 240, easing: 'cubic-bezier(.35,0,.2,1)', fill: 'forwards',
  });
}

/** @param {HTMLElement} list */
export function prepareListFlight(list) {
  const rect = list.getBoundingClientRect();
  const scrollTop = list.querySelector('.list-body')?.scrollTop ?? 0;
  const ghost = createDragGhost(list, document.body, rect, 'list-drag-ghost', true, 'list-drag-ghost');
  const ghostBody = ghost.querySelector('.list-body');
  if (ghostBody) ghostBody.scrollTop = scrollTop;
  const from = `translate3d(${rect.left}px, ${rect.top}px, 0)`;
  ghost.style.transform = from;
  return {
    /** @param {HTMLElement} target */
    flyTo(target) {
      const remove = () => removeDragGhost(ghost);
      ghost.classList.add('drag-ghost-settling');
      const animation = animateListFlight(ghost, from, transformAtCategory(ghost, target), [1, 1]);
      return animation.finished.then(remove, remove);
    },
    cancel() {
      removeDragGhost(ghost);
    },
  };
}

/** @param {HTMLElement} list @param {HTMLElement} tab @param {() => void} onSettle */
export function animateListReturn(list, tab, onSettle) {
  const board = /** @type {HTMLElement} */ (list.parentElement);
  const rect = list.getBoundingClientRect();
  const ghost = createDragGhost(list, document.body, rect, '', true);
  const end = `translate3d(${rect.left}px, ${rect.top}px, 0) scale(1)`;
  const animation = animateListFlight(ghost, transformAtCategory(ghost, tab), end, [0, 1, 1]);
  list.classList.add('list-returning');

  const events = new AbortController();
  function settle() {
    if (events.signal.aborted) return;
    events.abort();
    ghost.remove();
    list.classList.remove('list-returning');
    animation.cancel();
    onSettle();
  }
  board.addEventListener('scroll', () => {
    const current = list.getBoundingClientRect();
    if (current.left !== rect.left || current.top !== rect.top) settle();
  }, { signal: events.signal });
  window.addEventListener('resize', settle, { signal: events.signal });
  animation.finished.then(settle, settle);
  return settle;
}

// The preview order stays in the DOM until a successful drop.
/** @param {ReorderOptions & DragFeedback} options @param {ReorderKind} type */
function attachReorderDrag({
  board, onDrop, categoryStrip = null, onCategoryDrop = () => {}, archiveTarget = null, onArchiveDrop = null, announce, reducedMotion, pulse,
  canStart = () => true, onStart = () => {}, onPreview = () => {}, onFinish = () => {}, ghostHost = document.body,
  // Lists only: other selected lists travel with the dragged one. getBatch(id) names them, onCategoryDrop
  // receives them, and onBatchDrop(id) puts them beside it after a drop on the board.
  getBatch = () => [], onBatchDrop = () => {},
  // Lists: categoryStrip holds the category tabs. Releasing over one calls onCategoryDrop; holding over one calls
  // onCategoryOpen(categoryId, carried), which opens it and hands the drag to that board's resume(carried). There
  // onCarriedDrop(carried, index) moves the lists in and returns their new elements, { element, batch }, for the
  // floating cards to land on.
  onCategoryOpen = null, onCarriedDrop = () => null,
  // Subtasks: the element that scrolls while one is held near its top or bottom edge.
  scroller: itemScroller = board,
}, type) {
  /** @type {HeldDrag | LiftedDrag | null} */
  let drag = null;
  /** @type {(() => void) | null} */
  let settlePrevious = null;
  /** @type {WeakMap<Element, Animation>} */
  const shifts = new WeakMap();
  const tabs = type === 'tab';
  const lists = type === 'list';
  const category = type === 'category';
  const managedList = type === 'managed-list';
  const subtask = type === 'subtask';
  const vertical = category || managedList || subtask;
  // The order runs down the page for the dialogs' rows and vertical sidebar tabs, and across for lists and top tabs.
  const isColumn = () => vertical || (tabs && stripRunsDown(board));
  // A list card on the board lands with a heavier sound than the click of a task, note, or manager row.
  const dropSound = lists ? 'listDrop' : 'drop';
  const idKey = managedList ? 'managedList' : subtask ? 'subtaskRow' : vertical ? 'managedCategory' : tabs ? 'category' : 'list';
  const itemSelector = managedList ? '[data-managed-list]' : subtask ? '[data-subtask-row]' : vertical ? '[data-managed-category]'
    : tabs ? '.category-tab' : '.list';
  const kind = category ? 'Category' : tabs ? 'Tab' : subtask ? 'Subtask' : 'List';
  const placeholder = category ? 'category-drop-placeholder' : 'drop-placeholder';
  const ghostClass = lists ? 'list-drag-ghost' : subtask ? 'subtask-drag-ghost' : vertical ? 'category-drag-ghost' : '';
  // Names the <body> class that styles use while this kind of ghost exists.
  const ghostMarker = lists ? 'list-drag-ghost' : tabs ? 'category-tab-drag-ghost' : category ? 'category-drag-ghost'
    : managedList ? 'list-reorder-drag-ghost' : subtask ? 'subtask-drag-ghost' : '';
  const liftOffset = tabs ? 5 : 0;
  const arrowKeys = tabs ? ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']
    : vertical ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight'];
  const handleSelector = tabs ? itemSelector : '[data-drag]';
  // Lists move between categories: a board's lists below the category tabs.
  const carries = lists && Boolean(categoryStrip);
  const input = attachDragInput(board, {
    begin, move, up, finish, arrowKeys, moveKeyboard, touch: tabs || lists || managedList || subtask,
    vertical,
  });
  /** @returns {HTMLElement[]} */
  const items = () => [...findAll(board, `:scope > ${itemSelector}`)];
  /** @param {HTMLElement} el */
  const idOf = el => el.dataset[idKey] ?? '';
  // Moves an item without losing the focus inside it: a subtask being typed in keeps its field, and on a phone
  // its keyboard, while its row changes places. moveBefore keeps the focus; elsewhere it is given back. It refuses an
  // element not yet on the page, such as a list's card carried in from another category, which is inserted instead.
  /** @param {HTMLElement} element @param {Element | null} next */
  function place(element, next) {
    const focused = /** @type {HTMLElement | null} */ (document.activeElement);
    if (board.moveBefore && element.isConnected && (!next || next.parentNode === board)) board.moveBefore(element, next);
    else board.insertBefore(element, next);
    if (focused && focused !== document.activeElement && focused.isConnected) focused.focus({ preventScroll: true });
  }
  // A text field being typed in, whose keyboard a drag leaves up.
  const typing = () => document.activeElement?.matches?.('textarea, input:not([type=checkbox], [type=radio])') ?? false;
  /** @param {HTMLElement | null} [excluded] */
  const positions = (excluded = drag?.element) => new Map(
    items().filter(el => el !== excluded).map(el => [el, el.getBoundingClientRect()]),
  );
  /** @param {HTMLElement} el */
  const lifted = el => Boolean(drag?.active && drag.followers.some(follower => follower.item === el));
  /** @param {HTMLElement} el */
  const dragRect = el => (tabs && el.firstElementChild ? el.firstElementChild : el).getBoundingClientRect();
  // Off the board toward the categories: above a board's lists or beside them toward the sidebar.
  /** @param {number} x @param {number} y @param {DOMRect} [rect] */
  const offBoard = (x, y, rect = board.getBoundingClientRect()) => y < rect.top || x < rect.left;
  /** @param {number} x @param {number} y */
  const archiveTargetAt = (x, y) => {
    if (!archiveTarget || !onArchiveDrop) return null;
    const hit = document.elementFromPoint(x, y)?.closest('#desktop-category-archived');
    return hit === archiveTarget ? archiveTarget : null;
  };
  /** @param {Map<HTMLElement, DOMRect>} before */
  function flip(before) {
    if (reducedMotion()) return;
    const down = isColumn();
    for (const [el, old] of before) {
      shifts.get(el)?.cancel();
      const now = el.getBoundingClientRect();
      const distance = down ? old.top - now.top : old.left - now.left;
      if (Math.abs(distance) > 1) {
        shifts.set(el, el.animate([{ transform: `translate${down ? 'Y' : 'X'}(${distance}px)` }, { transform: 'none' }], { duration: 190, easing: ease }));
      }
    }
  }
  function preview() {
    if (!drag?.active) return;
    const rect = board.getBoundingClientRect();
    const gapClosed = carries && drag.element.classList.contains('list-gap-closed');
    if (carries) {
      const away = offBoard(drag.x, drag.y, rect);
      const categoryHit = away ? categoryTargetAt(drag.x, drag.y, [categoryStrip]) : null;
      const archiveHit = away && !categoryHit ? archiveTargetAt(drag.x, drag.y) : null;
      const target = categoryHit || archiveHit;
      drag.hover.set(target, Boolean(onCategoryOpen) && !drag.keyboard && !archiveHit);
      // Over this category's own tab, lists carried in from another one would go in first. The board only
      // makes room once the pointer comes down to it.
      const home = away && !target && drag.carried && openCategoryTabAt(drag.x, drag.y, [categoryStrip]);
      if (away && (lists || target || home)) {
        if ((target || home) && !gapClosed) {
          const before = positions();
          drag.element.classList.add('list-gap-closed');
          flip(before);
          pulse('slot');
        }
        return;
      }
    }
    const { element: dragged, afterLast } = drag;
    const others = items().filter(el => el !== dragged && !lifted(el));
    const down = isColumn();
    const center = (down ? drag.y - drag.offsetY : drag.x - drag.offsetX) + drag.size / 2;
    const offsetBase = others[0]?.offsetParent === board ? 0 : board.offsetLeft;
    const origin = down ? rect.top - board.scrollTop
      : rect.left - offsetBase - board.scrollLeft;
    const next = others.find(el => {
      const middle = down ? el.offsetTop + el.offsetHeight / 2 : el.offsetLeft + el.offsetWidth / 2;
      return center < origin + middle;
    }) || afterLast;
    const sameSlot = drag.element.nextElementSibling === next;
    if (sameSlot && !gapClosed) return;
    const before = positions();
    if (!sameSlot) place(drag.element, next);
    if (gapClosed) drag.element.classList.remove('list-gap-closed');
    if (drag.listBody) drag.listBody.scrollTop = drag.scrollTop;
    flip(before);
    // Each time the other items make room, a light tick.
    pulse('slot');
    const i = items().indexOf(drag.element);
    if (i !== drag.index) {
      drag.index = i;
      onPreview(idOf(drag.element), i);
      announce(`Position ${i + 1} of ${drag.original.length}. Release to place; Escape to cancel.`);
    }
  }
  /** @param {number} time */
  function frame(time) {
    if (!drag?.active) return;
    if (drag.keyboard) return;
    const boardRect = board.getBoundingClientRect();
    const scroller = lists && categoryStrip && (drag.y < boardRect.top || drag.x < boardRect.left) ? categoryStrip : itemScroller;
    // Tabs in the sidebar scroll down the page, tabs in a row across it, whatever the order being dragged.
    const down = scroller === itemScroller ? isColumn() : stripRunsDown(scroller);
    const rect = scroller === board ? boardRect : scroller.getBoundingClientRect();
    const delta = Math.min(32, time - (drag.time || time));
    drag.time = time;
    const start = down ? rect.top : rect.left;
    const end = down ? rect.bottom : rect.right;
    const point = down ? drag.y : drag.x;
    const edge = down ? Math.min(48, rect.height / 3) : 70;
    let speed = 0;
    if (point < start + edge) speed = -Math.min(1, (start + edge - point) / edge);
    else if (point > end - edge) speed = Math.min(1, (point - end + edge) / edge);
    const overScroller = scroller === itemScroller || (drag.x >= rect.left && drag.x <= rect.right && drag.y >= rect.top && drag.y <= rect.bottom);
    if (speed && overScroller) {
      scroller[down ? 'scrollTop' : 'scrollLeft'] += speed * delta * .75;
      move();
    }
    drag.raf = requestAnimationFrame(frame);
  }
  function begin() {
    settlePrevious?.();
    onStart();
    if (!drag || drag.active) return;
    const rect = dragRect(drag.element);
    const listBody = lists ? part(drag.element, '.list-body') : null;
    const down = isColumn();
    /** @type {LiftedDrag} */
    const lifting = Object.assign(/** @type {DragStart} */ (drag), {
      active: /** @type {const} */ (true),
      afterLast: drag.original.at(-1)?.nextElementSibling ?? null,
      size: down ? rect.height : rect.width,
      offsetX: drag.startX - rect.left,
      offsetY: drag.startY - rect.top,
      hover: createCategoryHover(openCategory),
      ghost: createDragGhost(drag.element, ghostHost, rect, ghostClass, true, ghostMarker),
      batch: lists ? getBatch(idOf(drag.element)) ?? [] : [],
      followers: [],
      listBody,
      scrollTop: listBody?.scrollTop ?? 0,
    });
    drag = lifting;
    if (drag.batch.length) {
      const count = document.createElement('span');
      count.className = 'list-drag-count';
      count.setAttribute('aria-hidden', 'true');
      count.textContent = String(drag.batch.length + 1);
      drag.ghost.append(count);
    }
    if (drag.touch) pulse('pickup');
    if (listBody) part(drag.ghost, '.list-body').scrollTop = drag.scrollTop;
    positionGhost(rect.left, rect.top - liftOffset);
    liftBatch(drag);
    drag.element.classList.add(placeholder);
    document.body.classList.add('is-dragging');
    board.classList.add('drag-active');
    onPreview(idOf(drag.element), drag.index);
    announce(drag.batch.length ? `${drag.batch.length + 1} lists picked up. Move horizontally; Escape cancels.`
      : `${kind} picked up. Move ${down ? 'up or down' : 'horizontally'}; Escape cancels.`);
    if (!drag.keyboard) drag.raf = requestAnimationFrame(frame);
  }
  /** @param {number} left @param {number} top */
  function positionGhost(left, top) {
    if (!drag?.active) return;
    const { ghost, offsetX, offsetY } = drag;
    ghost.style.transform = lists
      ? liftedDragTransform(left, top, offsetX, offsetY)
      : `translate3d(${left}px, ${top}px, 0)`;
    followStack(drag.followers, ghost);
  }
  function move() {
    if (!drag?.active) return;
    if (Math.hypot(drag.x - drag.startX, drag.y - drag.startY) > 8) drag.travelled = true;
    preview();
    const { x, y, offsetX, offsetY, ghost } = drag;
    const left = x - offsetX;
    const top = y - offsetY;
    if (category || tabs) {
      const bounds = board.getBoundingClientRect();
      if (isColumn()) {
        const alignedTop = Math.max(bounds.top, Math.min(top, bounds.bottom - drag.size));
        ghost.style.transform = `translate3d(${drag.startX - offsetX}px, ${alignedTop}px, 0)`;
      } else {
        const alignedLeft = Math.max(bounds.left, Math.min(left, bounds.right - drag.size));
        ghost.style.transform = `translate3d(${alignedLeft}px, ${drag.startY - offsetY}px, 0)`;
      }
      return;
    }
    const strip = lists && categoryStrip?.getBoundingClientRect();
    if (strip && categoryStrip) {
      const preview = categoryPreviewTransform({
        x, y, offsetX, offsetY, width: drag.size, strip, beside: stripRunsDown(categoryStrip), target: drag.hover.tab,
      });
      ghost.style.setProperty('--list-preview-progress', preview.progress);
      ghost.style.transform = preview.transform;
      followStack(drag.followers, ghost);
    } else positionGhost(left, top);
  }
  /** @param {HTMLElement} ghost @param {HTMLElement} target */
  function flyIntoCategory(ghost, target) {
    const remove = () => removeDragGhost(ghost);
    if (reducedMotion()) return remove();
    const from = getComputedStyle(ghost).transform;
    ghost.classList.add('drag-ghost-settling');
    const animation = animateListFlight(ghost, from, transformAtCategory(ghost, target), [1, 1]);
    return animation.finished.then(remove, remove);
  }
  // The other selected lists leave their slots, so the rest of the board closes up, and fly from where they
  // were to a stack behind the dragged list, which they follow until the drop.
  /** @param {LiftedDrag} task */
  function liftBatch(task) {
    task.followers = [];
    if (!task.batch.length) return;
    const lifted = items().filter(item => task.batch.includes(idOf(item)));
    const starts = lifted.map(item => item.getBoundingClientRect());
    const before = positions();
    for (const item of lifted) item.classList.add('list-batch-lifted');
    flip(before);
    const stack = liftStack(lifted, starts, { copy: (item, rect) => copyForStack(item, rect, ghostClass, ghostMarker), reducedMotion });
    task.followers = stack.stack;
    followStack(task.followers, task.ghost);
    stack.flyIn();
  }
  // A cancelled drag puts the lists back: the board opens their slots and the stack flies home.
  /** @param {LiftedDrag} task */
  function returnFollowers(task) {
    if (!task.followers.length) return;
    const before = positions(null);
    for (const { item } of task.followers) item?.classList.remove('list-batch-lifted');
    flip(before);
    returnStack(task.followers, ({ item }) => item?.isConnected ? item : null, reducedMotion);
    task.followers = [];
  }
  /** @param {{ followers: Follower[] }} task */
  function dropFollowers(task) {
    removeStack(task.followers);
    for (const { item } of task.followers) item?.classList.remove('list-batch-lifted');
    task.followers = [];
  }
  /** @param {{ ghost: HTMLElement, followers?: { ghost: HTMLElement }[] }} floating */
  function fadeGhosts({ ghost, followers = [] }) {
    fadeStack([{ ghost }, ...followers], reducedMotion);
  }
  /** @param {LiftedDrag} task */
  function restoreOrder({ element, original, afterLast, listBody, scrollTop }) {
    // Preview only moves the dragged item. Leave the other lists mounted.
    place(element, original[original.indexOf(element) + 1] ?? afterLast);
    element.classList.remove('list-gap-closed');
    if (listBody) listBody.scrollTop = scrollTop;
  }
  /** @param {boolean} [cancelled] @param {HTMLElement | null} [categoryTarget] */
  function finish(cancelled = false, categoryTarget = null) {
    if (!drag) return;
    const previous = drag;
    if (previous.active) previous.hover.clear();
    drag = null;
    input.release();
    if (!previous.active) return;
    const { carried } = previous;
    if (carried && !categoryTarget) return finishCarried(previous, carried, cancelled);
    const index = items().indexOf(previous.element);
    document.body.classList.remove('is-dragging');
    board.classList.remove('drag-active');
    if (categoryTarget) {
      const flights = [flyIntoCategory(previous.ghost, categoryTarget),
        ...flyStackInto(previous.followers, ghost => ({ transform: transformAtCategory(ghost, categoryTarget) }), reducedMotion)];
      const arrival = flights[0] ? Promise.all(flights) : undefined;
      const archiving = categoryTarget === archiveTarget;
      /** @param {string} listId @param {string} [fromCategoryId] */
      const drop = (listId, fromCategoryId) => (archiving && onArchiveDrop
        ? onArchiveDrop(listId, arrival, previous.batch, fromCategoryId)
        : onCategoryDrop(listId, categoryIdOf(categoryTarget), arrival, previous.batch, fromCategoryId));
      if (carried) {
        // The list belongs to another category: its card here was only a preview.
        previous.element.remove();
        document.body.classList.remove('is-dragging');
        onFinish();
        drop(carried.listId, carried.categoryId ?? undefined);
        pulse('confirm', 'move');
        return;
      }
      drop(idOf(previous.element));
      // Lists that could not move come back to their slots.
      for (const { item } of previous.followers) item?.classList.remove('list-batch-lifted');
      previous.followers = [];
      if (previous.element.isConnected) {
        restoreOrder(previous);
        onPreview(idOf(previous.element), previous.original.indexOf(previous.element));
        onFinish();
        previous.element.classList.remove(placeholder);
      }
      pulse('confirm', 'move');
      return;
    }
    const inPlace = lists;
    const rejected = inPlace && !cancelled && onDrop(idOf(previous.element), index) === false;
    if (cancelled || rejected) {
      const before = positions(previous.element);
      restoreOrder(previous);
      flip(before);
      returnFollowers(previous);
      onPreview(idOf(previous.element), previous.original.indexOf(previous.element));
    }
    onFinish();
    const destination = dragRect(previous.element);
    const alignWithBoard = () => {
      const current = dragRect(previous.element);
      previous.ghost.style.translate = `${current.left - destination.left}px ${current.top - destination.top}px`;
    };
    const placed = !cancelled && !rejected;
    const settle = (landed = false) => {
      if (settlePrevious !== settle) return;
      settlePrevious = null;
      if (lists) board.removeEventListener('scroll', alignWithBoard);
      removeDragGhost(previous.ghost);
      previous.element.classList.remove(placeholder, 'drop-settling');
      // The app draws the lists again beside the dropped one, so the lifted ones never flash back in their old slots.
      if (placed && previous.batch?.length) onBatchDrop(idOf(previous.element));
      dropFollowers(previous);
      // The haptic and the drop sound play as the item lands, not when the finger lifts.
      if (landed && placed) pulse('confirm', dropSound);
      if (previous.handle.isConnected && (document.activeElement === document.body || document.activeElement === previous.handle)) previous.handle.focus({ preventScroll: true });
      if (lists) syncDroppedListScrollbar(previous.element);
    };
    settlePrevious = settle;
    if (category) previous.element.classList.add('drop-settling');
    if (lists) board.addEventListener('scroll', alignWithBoard, { passive: true });
    // Give the title time to paint at full size before revealing the live list.
    const hold = lists ? 32 : 0;
    if (placed && previous.followers?.length) landStack(previous.followers, destination, reducedMotion);
    settleDragGhost(previous.ghost, destination, reducedMotion, () => settle(true), undefined, hold);
    if (cancelled) announce(`${kind} move cancelled. Order unchanged.`);
    else if (!inPlace && !rejected) onDrop(idOf(previous.element), index);
    if (vertical && previous.keyboard) {
      // A drop can draw the rows again, and then the handle is found in the new one.
      const attr = idKey.replace(/[A-Z]/g, ch => `-${ch.toLowerCase()}`);
      const itemId = idOf(previous.element);
      const row = !previous.handle.isConnected && itemId ? find(board, `[data-${attr}="${CSS.escape(itemId)}"]`) : null;
      const target = previous.handle.isConnected ? previous.handle : row && (find(row, '[data-drag]') ?? row);
      target?.focus();
    }
    else if (reducedMotion() && !(subtask && typing())) previous.handle.focus({ preventScroll: true });
  }
  // Holding over a tab opens that category. The floating cards stay up and the new board takes over the drag.
  /** @param {HTMLElement} tab */
  function openCategory(tab) {
    const previous = drag;
    if (!previous?.active || !onCategoryOpen) return;
    previous.hover.clear();
    drag = null;
    input.release();
    const id = previous.carried?.listId ?? idOf(previous.element);
    if (previous.carried) previous.element.remove();
    else {
      restoreOrder(previous);
      previous.element.classList.remove(placeholder);
    }
    board.classList.remove('drag-active');
    onFinish();
    const card = previous.carried?.card ?? /** @type {HTMLElement} */ (previous.element.cloneNode(true));
    card.removeAttribute?.('id');
    card.querySelectorAll?.('[id]').forEach(child => child.removeAttribute('id'));
    card.classList.remove(placeholder, 'list-gap-closed', 'list-selected');
    /** @type {CarriedList} */
    const carried = { ...previous.carried, type, listId: id, card, ghost: previous.ghost, batch: previous.batch,
      followers: previous.followers.map(({ ghost, step, item, id: followerId }) => ({ ghost, step, id: followerId ?? (item ? idOf(item) : undefined) })),
      offsetX: previous.offsetX, offsetY: previous.offsetY, size: previous.size, x: previous.x, y: previous.y, pointerId: previous.pointerId };
    for (const { item } of previous.followers) item?.classList.remove('list-batch-lifted');
    if (onCategoryOpen(categoryIdOf(tab), carried)) return;
    document.body.classList.remove('is-dragging');
    fadeGhosts(carried);
    announce(`${kind} move cancelled. Order unchanged.`);
  }
  // Continue a list drag from another category's board. The pointer is still held.
  /** @param {CarriedList | null | undefined} carried */
  function resume(carried) {
    if (drag || !carried || carried.type !== type || !carries) return false;
    const original = items();
    // Back in its own category, the list itself takes up the drag again.
    const own = original.find(el => idOf(el) === carried.listId);
    const element = own ?? carried.card;
    /** @type {LiftedDrag} */
    const taken = { handle: find(element, '[data-drag]') ?? element, element, pointerId: carried.pointerId,
      startX: carried.x, startY: carried.y, x: carried.x, y: carried.y, offsetX: carried.offsetX, offsetY: carried.offsetY,
      size: carried.size, ghost: carried.ghost, batch: carried.batch ?? [], original, index: original.indexOf(element),
      active: true, travelled: true, carried: own ? null : carried, listBody: find(element, '.list-body'),
      hover: createCategoryHover(openCategory), followers: [], scrollTop: 0,
      // After the last list, or before whatever an empty board shows.
      afterLast: original.length ? original[original.length - 1].nextElementSibling : board.firstElementChild };
    drag = taken;
    // A card from another category takes no room until the pointer comes down to the board.
    if (!own) {
      place(element, taken.afterLast);
      element.classList.add('list-gap-closed');
    }
    element.classList.add(placeholder);
    // Lists of this board that travel with the drag leave it again, so the rest close up.
    const before = positions();
    taken.followers = (carried.followers ?? []).map(follower => {
      const item = original.find(el => idOf(el) === follower.id) ?? null;
      item?.classList.add('list-batch-lifted');
      return { ...follower, item };
    });
    flip(before);
    input.track(taken);
    document.body.classList.add('is-dragging');
    board.classList.add('drag-active');
    move();
    taken.raf = requestAnimationFrame(frame);
    return true;
  }
  // A list carried in from another category lands where its card was, and the stack lands beside it.
  /** @param {LiftedDrag} previous @param {CarriedList} carried @param {boolean} cancelled */
  function finishCarried(previous, carried, cancelled) {
    const index = previous.dropFirst ? 0 : items().indexOf(previous.element);
    previous.element.remove();
    document.body.classList.remove('is-dragging');
    board.classList.remove('drag-active');
    onFinish();
    const landed = !cancelled && onCarriedDrop(carried, index);
    if (!landed) {
      dropFollowers({ followers: previous.followers.filter(follower => follower.item) });
      fadeGhosts(previous);
      announce(`${kind} move cancelled. Order unchanged.`);
      return;
    }
    const { element, batch = [] } = landed;
    if (!element) return fadeGhosts(previous);
    const cards = [element, ...batch.filter(card => card !== null)];
    for (const card of cards) card.classList.add(placeholder);
    let remaining = cards.length;
    const settle = () => {
      if (--remaining > 0) return;
      for (const card of cards) card.classList.remove(placeholder);
      if (lists) syncDroppedListScrollbar(element);
      pulse('confirm', dropSound);
    };
    settleDragGhost(previous.ghost, element.getBoundingClientRect(), reducedMotion, () => { removeDragGhost(previous.ghost); settle(); });
    previous.followers.forEach(({ ghost }, i) => {
      const card = batch[i];
      const done = () => { removeDragGhost(ghost); if (card) settle(); };
      if (!card) return done();
      settleDragGhost(ghost, card.getBoundingClientRect(), reducedMotion, done);
    });
  }
  /** @param {PointerEvent} event */
  function up(event) {
    if (carries && drag?.active) {
      const { clientX: x, clientY: y } = event;
      if (offBoard(x, y)) {
        const target = categoryTargetAt(x, y, [categoryStrip]) || archiveTargetAt(x, y);
        if (!target && drag.carried && openCategoryTabAt(x, y, [categoryStrip])) {
          drag.dropFirst = true;
          return finish();
        }
        if (target || lists) return finish(!target, target);
      } else if (lists && Number.isFinite(x) && Number.isFinite(y)) {
        drag.x = x;
        drag.y = y;
        preview();
      }
    }
    if ((tabs || vertical) && drag?.active) {
      const rect = board.getBoundingClientRect();
      const { clientX: x, clientY: y } = event;
      if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return finish(true);
      drag.x = x;
      drag.y = y;
      preview();
    }
    finish();
  }
  /** @param {string} key */
  function moveKeyboard(key) {
    if (!drag?.active) return;
    const down = isColumn();
    const prevKey = down ? 'ArrowUp' : 'ArrowLeft';
    const nextKey = down ? 'ArrowDown' : 'ArrowRight';
    if (key !== prevKey && key !== nextKey) return;
    const list = items().filter(el => !lifted(el)); const from = list.indexOf(drag.element);
    const to = Math.max(0, Math.min(list.length - 1, from + (key === nextKey ? 1 : -1)));
    if (to === from) return;
    const before = positions();
    if (to < from) place(drag.element, list[to]);
    else place(drag.element, list[to].nextElementSibling);
    if (drag.listBody) drag.listBody.scrollTop = drag.scrollTop;
    flip(before);
    pulse('slot');
    drag.element.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    const rect = dragRect(drag.element);
    positionGhost(rect.left, rect.top - liftOffset);
    drag.index = to;
    onPreview(idOf(drag.element), to);
    announce(`Position ${to + 1} of ${list.length}. Enter to place; Escape to cancel.`);
  }
  // The mouse over a list's header draws a line around the list, which needs to know where its cards end.
  if (lists) board.addEventListener('pointerover', event => {
    const list = event.pointerType === 'mouse' && event.target instanceof Element && event.target.closest('.list-head')?.closest(itemSelector);
    if (list) frameListGhost(/** @type {HTMLElement} */ (list));
  });
  board.addEventListener('keydown', event => {
    /** @type {HTMLButtonElement | null} */
    const handle = closestTo(event.target, handleSelector);
    const lift = tabs ? event.shiftKey && event.key === ' ' : event.key === ' ' || event.key === 'Enter';
    if (!lift || event.repeat || !handle || handle.disabled || drag || !canStart()) return;
    event.preventDefault();
    const element = closestTo(handle, itemSelector);
    if (!element) return;
    const rect = dragRect(element);
    const original = items();
    const startX = rect.left + 20, startY = rect.top + 20;
    drag = { handle, element, keyboard: true, startX, startY, x: startX, y: startY, original, index: original.indexOf(element) };
    input.track(drag);
    begin();
  });
  board.addEventListener('pointerdown', event => {
    if (event.button !== 0 || event.isPrimary === false || drag || !canStart()) return;
    if (type === 'list' && closestTo(event.target, '[data-action]')) return;
    /** @type {HTMLButtonElement | null} */
    const directHandle = closestTo(event.target, handleSelector);
    const handle = /** @type {HTMLButtonElement | null | undefined} */ (directHandle
      || (managedList ? closestTo(event.target, itemSelector)?.querySelector(handleSelector) : null)
      || (type === 'list' ? closestTo(event.target, '.list-head')?.querySelector('[data-drag]') : null));
    if (!handle || handle.disabled) return;
    const original = items();
    const element = closestTo(handle, itemSelector);
    // A subtask line still being typed has no place in the order yet.
    if (!element) return;
    // A subtask's handle leaves the focus in the field being typed in, so the phone's keyboard stays up.
    // Its pointerdown is kept from moving the focus to the handle, as a tap on it would.
    if (subtask && typing()) event.preventDefault();
    else handle.focus({ preventScroll: true });
    const touch = event.pointerType === 'touch' && (tabs || (managedList && !directHandle)
      || (lists && (isAndroid || matchMedia('(max-width:720px), (pointer:coarse)').matches)));
    drag = { handle, element, touch, pointerType: event.pointerType, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY, original, index: original.indexOf(element) };
    input.track(drag);
  });
  return {
    cancel: () => finish(true),
    resume,
    isDragging: () => Boolean(drag?.active),
    isTracking: () => drag !== null,
  };
}
