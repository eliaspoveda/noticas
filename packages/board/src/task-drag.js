import { attachDragInput, categoryPreviewTransform, cloneWithoutIds, createDragGhost, liftedDragTransform, removeDragGhost, settleDragGhost, stripRunsDown } from './drag-input.js';
import {
  CATEGORY_HOVER_DELAY, categoryIdOf, categoryTargetAt, copyForStack, createCategoryHover, fadeStack, followStack, landStack, liftStack,
  removeStack, returnStack,
} from './category-carry.js';
import { icon } from './icons.js';
import { phrases as p } from './text.js';
import { ease, prefersReducedMotion } from './motion.js';
import { insertBeforeItem, syncListCards } from './view.js';
import { closestTo, findAll, part } from './dom.js';

/**
 * @typedef {import('./drag-input.js').Gesture} Gesture
 * @typedef {import('./category-carry.js').CarriedFollower} CarriedFollower
 * @typedef {{ element: HTMLElement, preview?: HTMLElement, anchor?: HTMLElement }} DraggedChild
 *   A subtask that moves with its task. One in another section than its task is drawn as `preview`, before `anchor`.
 * @typedef {{ list: HTMLElement, taskGroup: HTMLElement, completed: boolean, index: number }} DropSpot
 * @typedef {{ left: number, top: number, width: number, height: number, gutterStart: number, gutterEnd: number }} GhostRect
 *
 * @typedef {object} CarriedTask A task being dragged from one category's board to another's.
 * @property {string} taskId
 * @property {string} listId
 * @property {string | null} [categoryId] The category it comes from, which the app fills in as it opens the first other one.
 * @property {boolean} completed
 * @property {number} childCount
 * @property {number} liftedChildCount
 * @property {boolean} compact
 * @property {HTMLElement} card Shows where the task would go on a board it isn't part of.
 * @property {HTMLElement} ghost
 * @property {string[]} batch
 * @property {CarriedFollower[]} followers
 * @property {number} offsetX
 * @property {number} offsetY
 * @property {number} x
 * @property {number} y
 * @property {number} [pointerId]
 * @property {boolean} [mouse]
 *
 * @typedef {Omit<Gesture, 'active'> & {
 *   element: HTMLElement, highlight: HTMLElement, listId: string, parentId: string | null, targetParentId: string | null,
 *   completed: boolean, hover: ReturnType<typeof createCategoryHover>, mouse?: boolean, compact?: boolean,
 *   listTab?: HTMLElement | null, listTabTimer?: ReturnType<typeof setTimeout>,
 * }} TaskGesture
 *
 * @typedef {TaskGesture & { active: true,
 *   children: DraggedChild[], childPreviews: Map<string, HTMLElement>, batch: string[], batchHidden?: Set<HTMLElement>,
 *   followers: CarriedFollower[], ghost: HTMLElement, offsetX: number, offsetY: number, arrow: Element, startScroll: number,
 *   targetList?: HTMLElement | null, revealed?: HTMLDetailsElement | null, completedSource?: HTMLDetailsElement,
 *   belowCompleted?: { list: HTMLElement, y: number } | null, valid?: boolean, moved?: boolean, time?: number,
 *   lastScrollLeft?: number, edge?: { side: number, x: number, y: number, since: number, pagedAt?: number },
 *   previewListId?: string,
 * }} Lifted
 *
 * @typedef {TaskGesture & { active?: false, source: HTMLElement, list: HTMLElement, carried?: undefined }} HeldTask Pressed but not lifted yet.
 * @typedef {Lifted & { source: HTMLElement, list: HTMLElement, next: HTMLElement | null, carried?: undefined }} OwnTask Lifted from this board.
 * @typedef {Lifted & { source: null, list: null, next?: undefined, carried: CarriedTask }} VisitingTask Lifted from another category's board.
 * @typedef {OwnTask | VisitingTask} LiftedTask
 *
 * @typedef {object} TaskDragOptions
 * @property {HTMLElement} board
 * @property {(taskId: string, fromListId: string, toListId: string, index: number, completed: boolean, parentId: string | null,
 *   batch?: string[]) => boolean | void} onDrop Commits a move. It returns false when that was refused.
 * @property {(text: string) => void} announce
 * @property {import('./drag-input.js').ReducedMotion} reducedMotion
 * @property {(kind: string, sound?: string) => void} pulse
 * @property {(listId: string, taskId: string) => string[]} [getChildIds]
 * @property {(taskId: string, fromListId: string, toListId: string, index: number, completed: boolean,
 *   previews: Map<string, HTMLElement>) => boolean | void} [previewChildren] Places the subtasks' previews, or returns false when the task can't go there.
 * @property {() => boolean} [canStart]
 * @property {() => void} [onStart]
 * @property {(listId: string, distance: number) => void} [onListPreview]
 * @property {() => void} [onFinish]
 * @property {() => void} [onSettle]
 * @property {HTMLElement | null} [categoryStrip]
 * @property {((categoryId: string, carried: CarriedTask) => boolean) | null} [onCategoryOpen]
 * @property {(carried: CarriedTask, listId: string, index: number, completed: boolean, parentId: string | null) =>
 *   { element: HTMLElement, children?: HTMLElement[] } | null} [onCategoryDrop]
 * @property {HTMLElement | null} [categoryBar]
 * @property {HTMLElement | null} [listStrip]
 * @property {(listId: string) => void} [onListOpen]
 * @property {(taskId: string) => string[] | null | undefined} [getBatch]
 * @property {(taskId: string, batchIds: string[]) => void} [onBatchDrop]
 * @property {(listId: string) => boolean} [isListCleared]
 * @property {(listId: string) => void} [onListCleared]
 * @property {(list: HTMLElement) => void} [drawCompleted]
 */

// How long a card held at a phone's side waits before turning to the list after the next one.
const PAGE_REPEAT_MS = 650;
// Turning the first page takes a card held near the screen's side briefly: wide enough for a thumb to reach without
// straining, and without triggering while dragging vertically down a list.
const PAGE_EDGE = 48;
const PAGE_HOLD_MS = 300;
const PAGE_HOLD_SLOP = 16;

const INDENT_DISTANCE = 40;
const OUTDENT_DISTANCE = 20;
// Tall cards (long notes, descriptions, or images) compact during drag so target slots stay visible.
const COMPACT_DRAG_MAX_HEIGHT = 112;
// Avoid compacting cards that are barely taller than the cap.
const COMPACT_DRAG_THRESHOLD = COMPACT_DRAG_MAX_HEIGHT + 24;
const TASK_LAYOUT_MOTION = { duration: 160, easing: ease };
const TASK_LANDING_EASING = 'cubic-bezier(.25,0,.3,1)';
// Kept in step with the rows styles.css gives a highlight reaching their card's top or bottom edge.
// The first and last task of each card of tasks (styles.css), whose rows reach across the card's padding.
/** @param {Element | null | undefined} element */
const isNoteCard = element => Boolean(element?.classList?.contains('note'));
/** @param {Element} element @returns {HTMLElement | null} */
const groupOf = element => /** @type {HTMLElement | null | undefined} */ (element.closest?.('.task-list, .completed-task-list')) ?? element.parentElement;
/** The section a list of completed tasks is in. @param {Element} taskGroup */
const sectionOf = taskGroup => /** @type {HTMLDetailsElement} */ (taskGroup.parentElement);
/** @param {HTMLElement} element */
const idOf = element => /** @type {string} */ (element.dataset.task);
/** @param {HTMLElement} list */
const listIdOf = list => /** @type {string} */ (list.dataset.list);
/**
 * A slot that no other task shares a card with shows the page, as the gap where a card will be; one beside other tasks
 * shows their card. `group` is the slot and the slots of the subtasks carried with it.
 * @param {HTMLElement} element
 * @param {HTMLElement[]} group
 */
function markLoneSlot(element, group) {
  /** @type {Set<Element>} */
  const skip = new Set(group);
  const card = element.closest?.('.list-card');
  if (card) {
    const alone = !/** @type {HTMLElement[]} */ ([...card.children]).some(child => !child.hidden && !skip.has(child) && child.matches?.('.task:not(.note),.task-draft'));
    for (const slot of group) slot?.classList?.toggle('task-drop-alone', alone);
    return;
  }
  /** @param {'previousElementSibling' | 'nextElementSibling'} step */
  const sharesCard = step => {
    for (let next = element[step]; next; next = next[step]) {
      if (/** @type {HTMLElement} */ (next).hidden || skip.has(next)) continue;
      return Boolean(next.matches?.('.task:not(.note),.task-draft'));
    }
    return false;
  };
  const alone = !sharesCard('previousElementSibling') && !sharesCard('nextElementSibling');
  for (const slot of group) slot?.classList?.toggle('task-drop-alone', alone);
}
const ROW_REACHES_START = '.list-card>.task:not(.note):nth-child(1 of :not([hidden]))';
// As board.css's reach rules: keep the two in step.
const ROW_REACHES_END = ':is(.list-card,.completed-task-list)>.task:not(.note):nth-last-child(1 of :not([hidden]))';

/** @param {HTMLElement} element */
function copyTaskCard(element) {
  const card = /** @type {HTMLElement} */ (element.cloneNode(true));
  card.removeAttribute('data-task');
  card.removeAttribute('id');
  card.querySelectorAll('[id]').forEach(child => child.removeAttribute('id'));
  card.inert = true;
  card.setAttribute('aria-hidden', 'true');
  return card;
}

/**
 * The subtasks that travel in the lifted stack: those in the task's own section. An open task's completed subtasks stay
 * in Completed, or aren't drawn at all, so it can still be dropped as a subtask; they then go to its new parent.
 * @param {LiftedTask} task
 */
const liftedChildren = task => task.children.filter(child => groupOf(child.element) === task.source);

/**
 * A lifted task as it leaves one board for another: the floating ghost stays in
 * <body> and the copied card becomes the drop placeholder on the next board.
 * @param {LiftedTask} task
 * @param {HTMLElement} card
 * @returns {CarriedTask}
 */
function carryTask(task, card) {
  return { ...task.carried, card, taskId: idOf(task.element), listId: task.listId, completed: task.completed,
    childCount: task.carried?.childCount ?? task.children.length,
    liftedChildCount: task.carried?.liftedChildCount ?? liftedChildren(task).length,
    compact: task.carried?.compact ?? Boolean(task.compact),
    ghost: task.ghost, offsetX: task.offsetX,
    offsetY: task.offsetY, x: task.x, y: task.y, pointerId: task.pointerId, mouse: task.mouse, batch: task.batch,
    followers: task.followers };
}

/**
 * Task moves stay in the DOM until drop; cancellation never changes saved state.
 * With a category strip, hovering a tab hands the drag to the next board:
 * onCategoryOpen(categoryId, carried) must open it and call resume(carried) there,
 * and onCategoryDrop(carried, ...) commits the move into a list of that category.
 * @param {TaskDragOptions} options
 */
export function attachTaskDrag({
  board, onDrop, announce, reducedMotion, pulse,
  getChildIds = () => [], previewChildren = () => true, canStart = () => true, onStart = () => {},
  onListPreview = () => {}, onFinish = () => {}, onSettle = () => {},
  categoryStrip = null, onCategoryOpen = null, onCategoryDrop = () => null,
  // Phones: the bar of category icons along the bottom opens a category like a tab, and holding a task over
  // one of the list tabs (listStrip) aims it at the top of that list, then shows the list with onListOpen(listId).
  categoryBar = null, listStrip = null, onListOpen = () => {},
  // Other selected tasks travel with the dragged one: getBatch(taskId) names them, they wait hidden during the
  // drag, and onBatchDrop(taskId, batchIds) puts them beside it once it has landed.
  getBatch = () => [], onBatchDrop = () => {},
  // A task dropped into its own list's Completed section can leave the list with nothing open:
  // isListCleared(listId) asks, and onListCleared(listId) celebrates it, as checking the task off does.
  isListCleared = () => false, onListCleared = () => {},
  // A Completed section has cards only for the tasks it shows: `data-undrawn` counts the rest, and
  // drawCompleted(list) draws a closed section's first ones.
  drawCompleted = () => {},
}) {
  /** @type {HeldTask | LiftedTask | null} */
  let drag = null;
  /** The lifted task, for what only runs while there is one. */
  const lifted = () => /** @type {LiftedTask} */ (drag);
  /** @type {((landed?: boolean) => void) | null} */
  let settlePrevious = null;
  /** @type {(() => void) | null} */
  let clearStatusFeedback = null;
  /** @type {Element | null} */
  let confirmedArrow = null;
  /** @type {Map<HTMLElement, { edge: Animation, viewport: Animation }>} */
  const listResizes = new Map();
  const input = attachDragInput(board, {
    begin, move, up, finish, moveKeyboard, touch: true,
    arrowKeys: ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'],
  });
  const lists = () => [...findAll(board, ':scope > .list')];
  /** @param {HTMLElement} taskGroup */
  const tasks = taskGroup => [...findAll(taskGroup, '[data-task]')].filter(element => !element.hidden);
  /** @param {HTMLElement} taskGroup */
  const peers = taskGroup => tasks(taskGroup).filter(element => element !== lifted().element);
  /** @param {HTMLElement} list @param {boolean} completed */
  const taskGroupFor = (list, completed) => part(list, completed ? '.completed-task-list' : '.task-list');
  /** @param {Element} element */
  const listFor = element => /** @type {HTMLElement} */ (element.closest('.list'));
  /** @param {HTMLElement} list */
  const scrollerFor = list => part(list, '.list-body');
  // The cards fill the list's content, beside the scrollbar's gutter rather than under it.
  /** @param {HTMLElement} list */
  const cardBounds = list => (list.querySelector('.list-content') ?? scrollerFor(list)).getBoundingClientRect();
  // A carried parent leaves its subtasks behind on the other board, so it counts its children.
  /** @param {Pick<LiftedTask, 'children' | 'carried'>} task */
  const grouped = task => task.children.length > 0 || (task.carried?.childCount ?? 0) > 0;
  // A task with subtasks of its own stays at the top level. Over Completed that counts all of them, since there the task
  // would be completed with them.
  // A note never nests, and never goes among another task's subtasks.
  /** @param {LiftedTask} task @param {boolean} completed */
  const staysTopLevel = (task, completed) => isNoteCard(task.element) || (completed ? grouped(task)
    : task.carried ? task.carried.liftedChildCount > 0 : liftedChildren(task).length > 0);
  // A note is never completed: it can't be dropped into Completed, and it stays below the tasks of a list that
  // sorts them by reminder.
  // Phones show one list at a time and snap the board to each (styles.css's --board-snap).
  const pagedBoard = () => String(getComputedStyle(board).getPropertyValue?.('--board-snap') ?? '').trim().startsWith('x');
  const visibleList = () => {
    const rect = board.getBoundingClientRect();
    return listAt(rect.left + rect.width / 2);
  };
  /** @param {number} x */
  const listAt = x => lists().find(list => {
    const box = list.getBoundingClientRect();
    return x >= box.left - 9 && x <= box.right + 9;
  });
  /** The other selected tasks, and their subtasks, step out of the board while they travel with the drag. @param {LiftedTask} task */
  function hideBatch(task) {
    task.batch ??= [];
    task.batchHidden = new Set();
    if (!task.batch.length) return;
    const ids = new Set(task.batch);
    for (const element of findAll(board, '[data-task]')) {
      if (!ids.has(idOf(element)) && !ids.has(element.dataset.parentTask ?? '')) continue;
      if (element.hidden) continue;
      element.hidden = true;
      task.batchHidden.add(element);
    }
  }
  /** @param {LiftedTask} task */
  function showBatch(task) {
    for (const element of task.batchHidden ?? []) element.hidden = false;
    task.batchHidden = new Set();
  }
  /** @param {LiftedTask} task */
  function addDragCount(task) {
    if (task.ghost.querySelector('.task-drag-count')) return;
    const liftedCount = task.carried ? task.carried.liftedChildCount : liftedChildren(task).length;
    const label = task.batch?.length ? String(task.batch.length + 1) : liftedCount > 0 ? `+${liftedCount}` : '';
    if (!label) return;
    const count = document.createElement('span');
    count.className = 'task-drag-count';
    count.setAttribute('aria-hidden', 'true');
    count.textContent = label;
    task.ghost.append(count);
  }
  /** @param {HTMLElement} element @param {boolean | undefined} compact */
  function setCompactSlot(element, compact) {
    element.classList.toggle('task-drop-compact', Boolean(compact));
    if (compact) element.style?.setProperty('--task-drop-compact-height', `${COMPACT_DRAG_MAX_HEIGHT}px`);
    else element.style?.removeProperty('--task-drop-compact-height');
  }
  /** The drop index the app expects counts the travelling tasks that are hidden in the same group. @param {LiftedTask} task @param {DropSpot} spot */
  function savedIndex(task, { taskGroup, index }) {
    if (!task.batchHidden?.size) return index;
    let count = 0;
    for (const element of findAll(taskGroup, '[data-task]')) {
      if (element === task.element) return count;
      if (!element.hidden || task.batchHidden.has(element)) count++;
    }
    return index;
  }
  function updateCompletedCounts() {
    const children = drag?.active ? drag.children : [];
    for (const list of lists()) {
      const taskGroup = taskGroupFor(list, true);
      const section = sectionOf(taskGroup);
      const previews = children.filter(child => child.preview && groupOf(child.preview) === taskGroup).length;
      part(section, '.completed-label').textContent = p.completed(tasks(taskGroup).length + previews + Number(section.dataset.undrawn ?? 0));
    }
  }
  /** @param {HTMLElement} element */
  function layoutTop(element) {
    const list = listFor(element);
    // offsetTop ignores the temporary FLIP transform of a moving neighbor.
    let top = element.offsetTop;
    for (let parent = /** @type {HTMLElement | null} */ (element.offsetParent); parent && parent !== list && list.contains?.(parent);
      parent = /** @type {HTMLElement | null} */ (parent.offsetParent)) {
      top += parent.offsetTop;
    }
    return list.getBoundingClientRect().top + list.clientTop + top - scrollerFor(list).scrollTop;
  }
  /**
   * Only the lists a move touches are measured: reading and animating every row on the
   * board made each step of a drag slow on long lists.
   * @param {(HTMLElement | null)[]} candidates
   * @returns {Map<HTMLElement, { top: number, layoutTop: number }>}
   */
  function positions(...candidates) {
    return new Map(Array.from(new Set(candidates.filter(list => list !== null))).flatMap(list => {
      const completed = taskGroupFor(list, true);
      const section = sectionOf(completed);
      return [...tasks(taskGroupFor(list, false)), part(section, 'summary'), ...(section.open ? tasks(completed) : [])];
    }).flatMap(element => {
      const rect = element.getBoundingClientRect();
      if (!rect.height) return [];
      return [[element, { top: rect.top, layoutTop: layoutTop(element) }]];
    }));
  }
  /** @param {ReturnType<typeof positions>} before @param {HTMLElement | null} dragged */
  function flip(before, dragged) {
    for (const [element, old] of before) {
      if (element === dragged || !element.offsetHeight ||
          element.closest('.completed-section:not([open]) .completed-task-list')) continue;
      const top = layoutTop(element);
      if (Math.abs(old.layoutTop - top) <= 1) continue;
      element.getAnimations().forEach(animation => animation.cancel());
      const dy = old.top - top;
      if (Math.abs(dy) > 1) element.animate([
        { transform: `translateY(${dy}px)` }, { transform: 'translateY(0)' },
      ], TASK_LAYOUT_MOTION);
    }
  }
  /** @param {(HTMLElement | null)[]} candidates */
  function listHeights(...candidates) {
    return new Map(Array.from(new Set(candidates.filter(list => list !== null)), list => [list, list.offsetHeight]));
  }
  /** @param {Map<HTMLElement, number>} before */
  function resizeLists(before) {
    for (const list of before.keys()) {
      const previous = listResizes.get(list);
      previous?.edge.cancel();
      previous?.viewport.cancel();
      listResizes.delete(list);
    }
    const sizes = Array.from(before, ([list, height]) => {
      const body = scrollerFor(list);
      const contentHeight = part(body, '.list-content').offsetHeight;
      const padding = parseFloat(getComputedStyle(body).paddingBottom);
      return { list, height, target: list.offsetHeight, body, bodyHeight: body.offsetHeight,
        fits: Math.round(contentHeight + padding) <= body.clientHeight };
    });
    for (const { list, height, target, body, bodyHeight, fits } of sizes) {
      if (height === target) continue;
      // Let the card edge move while the scroller uses the drop slot's final layout. Without a scrollbar the list
      // keeps its gutter as padding, so its cards and header don't widen while it resizes.
      const gutter = body.offsetWidth - body.clientWidth;
      const paddingInlineEnd = `${parseFloat(getComputedStyle(body).paddingInlineEnd) + gutter}px`;
      const viewportStyle = { minHeight: `${bodyHeight}px`, ...(fits && { overflow: 'visible', paddingInlineEnd }) };
      const viewport = body.animate([viewportStyle, viewportStyle], TASK_LAYOUT_MOTION);
      const edge = list.animate({ height: [`${height}px`, `${target}px`] }, TASK_LAYOUT_MOTION);
      const resize = { edge, viewport };
      listResizes.set(list, resize);
      const clear = () => { if (listResizes.get(list) === resize) listResizes.delete(list); };
      edge.finished.then(clear, clear);
    }
  }
  /** @returns {DropSpot} */
  function location() {
    const drag = lifted();
    const list = listFor(drag.element);
    const taskGroup = /** @type {HTMLElement} */ (groupOf(drag.element));
    return { list, taskGroup, completed: taskGroup === taskGroupFor(list, true), index: tasks(taskGroup).indexOf(drag.element) };
  }
  /** @param {Pick<LiftedTask, 'element' | 'highlight' | 'children' | 'carried'>} task @returns {GhostRect} */
  function ghostRect(task) {
    const { element, highlight } = task;
    const rect = highlight.getBoundingClientRect();
    const { left, right, width } = cardBounds(listFor(element));
    // The row's highlight may stop short of its card's edges.
    const leftGutter = Math.max(0, rect.left - left);
    const rightGutter = Math.max(0, right - rect.right);
    const rtl = getComputedStyle(highlight).direction === 'rtl';
    const gutterEnd = rtl ? leftGutter : rightGutter;
    if (!grouped(task) && element.dataset.parentTask) {
      return { left: rtl ? left : rect.left, width: rect.width + gutterEnd, top: rect.top, height: rect.height,
        gutterStart: 0, gutterEnd };
    }
    return { left, width, top: rect.top, height: rect.height,
      gutterStart: rtl ? rightGutter : leftGutter, gutterEnd };
  }
  /**
   * @param {Pick<LiftedTask, 'element' | 'highlight' | 'children' | 'carried' | 'ghost' | 'compact'>} task
   * @param {GhostRect} [rect]
   * @param {{ compact?: boolean }} [options]
   */
  function sizeGhostToHighlight(task, rect = ghostRect(task), { compact = task.compact } = {}) {
    const { element, ghost } = task;
    ghost.style.width = `${rect.width}px`;
    ghost.style.setProperty('--task-drag-gutter-start', `${rect.gutterStart}px`);
    ghost.style.setProperty('--task-drag-gutter-end', `${rect.gutterEnd}px`);
    ghost.style.height = `${compact ? COMPACT_DRAG_MAX_HEIGHT : rect.height}px`;
    if (!grouped(task)) {
      if (element.dataset.parentTask) ghost.dataset.parentTask = element.dataset.parentTask;
      else delete ghost.dataset.parentTask;
    }
    return rect;
  }
  /** @param {HTMLElement} ghost @param {number} toHeight */
  function expandCompactGhost(ghost, toHeight) {
    if (reducedMotion()) return;
    ghost.animate([{ height: `${COMPACT_DRAG_MAX_HEIGHT}px` }, { height: `${toHeight}px` }],
      { ...TASK_LAYOUT_MOTION, easing: TASK_LANDING_EASING });
  }
  /**
   * A row first or last in its card has a highlight that reaches the card's edge, so the landing card grows the same
   * reach on its way down instead of the row showing it all at once.
   * @param {HTMLElement} ghost
   * @param {HTMLElement} element
   */
  function reachLikeRow(ghost, element) {
    if (element.matches?.(ROW_REACHES_START)) ghost.classList.add('task-drag-reach-start');
    if (element.matches?.(ROW_REACHES_END)) ghost.classList.add('task-drag-reach-end');
  }
  function restoreChildPreviews() {
    const drag = lifted();
    for (const { element, preview, anchor } of drag.children) {
      if (!preview || !anchor) continue;
      preview.dataset.listId = drag.listId;
      if (element.dataset.parentTask) preview.dataset.parentTask = element.dataset.parentTask;
      else delete preview.dataset.parentTask;
      insertBeforeItem(/** @type {HTMLElement} */ (groupOf(anchor)), preview, anchor);
    }
  }
  /** @param {LiftedTask} drag @param {HTMLElement | null} list */
  function showTargetList(drag, list) {
    if (drag.targetList === list) return;
    drag.targetList?.classList.remove('task-drag-target');
    drag.targetList = list;
    list?.classList.add('task-drag-target');
  }
  /**
   * The lifted card shows the status it will have where it lands: ticked over Completed, open over the open tasks,
   * so it is plain before the drop that landing in Completed completes it.
   * @param {LiftedTask} task
   * @param {boolean} completed
   */
  function showDropStatus(task, completed) {
    if (!task.ghost) return;
    for (const card of [task.ghost, ...task.ghost.querySelectorAll?.('.task') ?? []]) {
      if (!card.matches?.('.task') || card.matches('.completed') === completed) continue;
      card.classList.toggle('completed', completed);
      const box = /** @type {HTMLInputElement | null | undefined} */ (card.querySelector?.(':scope > .task-check input'));
      if (box) box.checked = completed;
    }
  }
  /** @param {HTMLElement} list @param {boolean} completed @param {number} index @param {number} [indent] @param {number} [direction] */
  function place(list, completed, index, indent = 0, direction = 1) {
    const drag = lifted();
    showTargetList(drag, list);
    showDropStatus(drag, completed);
    const taskGroup = taskGroupFor(list, completed);
    // A carried card has no slot on this board until it first reaches a list.
    /** @type {DropSpot | { list: null, taskGroup: null, completed: boolean, index: number }} */
    const previous = groupOf(drag.element) ? location() : { list: null, taskGroup: null, completed: false, index: -1 };
    const others = peers(taskGroup);
    index = Math.max(0, Math.min(others.length, index));
    // A parent moves as a group. Skip slots between another parent and its children.
    const topLevel = staysTopLevel(drag, completed);
    while (topLevel && index > 0 && others[index]?.dataset.parentTask) index += direction;
    const above = others[index - 1];
    const below = others[index];
    // Nothing nests under a note.
    const root = isNoteCard(above) ? null : above?.dataset.parentTask ?? above?.dataset.task;
    const parentId = !topLevel && root && root !== drag.element.dataset.task &&
      (below?.dataset.parentTask === root || indent > 0 || (indent === 0 && drag.parentId === root)) ? root : null;
    drag.targetParentId = parentId;
    drag.arrow.classList.toggle('is-visible', indent > 0 && Boolean(parentId));
    if (previous.taskGroup === taskGroup && previous.index === index) return;
    // Each time the other tasks make room, a light tick. Crossing into or out of Completed, which changes
    // the task's status when it is dropped, gets a firmer one.
    if (previous.taskGroup) pulse(previous.completed !== completed ? 'step' : 'slot');
    const before = reducedMotion() ? null : positions(previous.list, list, drag.list);
    const heights = before && previous.taskGroup !== taskGroup &&
      (drag.children.length ? listHeights(previous.list, list, drag.list) : listHeights(previous.list, list));
    if (previous.taskGroup !== taskGroup) {
      if (drag.revealed) drag.revealed.open = false;
      const section = sectionOf(taskGroup);
      // A keyboard move of a completed task to the next list opens that list's closed Completed section, so the
      // focused card stays in view. A pointer can't drop into a closed section (see preview()).
      drag.revealed = completed && !section.open ? section : null;
      if (drag.revealed) drag.revealed.open = true;
    }
    insertBeforeItem(taskGroup, drag.element, others[index] ?? null);
    if (previous.taskGroup && previous.taskGroup !== taskGroup) syncListCards(previous.taskGroup);
    if (!drag.carried && drag.childPreviews.size && !previewChildren(idOf(drag.element), drag.listId, listIdOf(list),
      index, completed, drag.childPreviews)) {
      insertBeforeItem(drag.source, drag.element, drag.next);
      if (taskGroup !== drag.source) syncListCards(taskGroup);
      restoreChildPreviews();
    }
    if (completed || previous.completed || drag.children.length) updateCompletedCounts();
    markLoneSlot(drag.element, [drag.element]);
    if (heights) resizeLists(heights);
    sizeGhostToHighlight(drag);
    if (before) flip(before, drag.element);
    if (drag.keyboard) drag.element.focus({ preventScroll: true });
    const name = part(list, 'h2').textContent;
    announce(`${name}, position ${index + 1} of ${others.length + 1}. Enter to place; Escape to cancel.`);
  }
  function preview() {
    const drag = lifted();
    const rect = board.getBoundingClientRect();
    const insideBoard = drag.y >= rect.top && drag.y <= rect.bottom && drag.x >= rect.left && drag.x <= rect.right;
    drag.hover.set(insideBoard ? null : categoryTabAt(drag.x, drag.y));
    const listTab = insideBoard ? null : listTabAt(drag.x, drag.y);
    hoverListTab(listTab);
    if (listTab) {
      const list = lists().find(element => element.dataset.list === listTab.dataset.id);
      drag.valid = Boolean(list);
      if (list) place(list, false, 0);
      return;
    }
    const target = insideBoard ? listAt(drag.x) : null;
    if (insideBoard) onListPreview(drag.previewListId ?? drag.listId, drag.x - drag.startX + board.scrollLeft - drag.startScroll);
    drag.valid = Boolean(target);
    if (!target) {
      showTargetList(drag, null);
      drag.belowCompleted = null;
      drag.arrow.classList.remove('is-visible');
      return;
    }
    const completedGroup = taskGroupFor(target, true);
    const section = sectionOf(completedGroup);
    const box = section.getBoundingClientRect();
    const summary = part(section, 'summary');
    const summaryBottom = box.top + summary.offsetHeight;
    // Keep the drop area stable while the section's rows make room.
    const completedBottom = Math.max(box.bottom, summaryBottom + completedGroup.scrollHeight);
    // A closed Completed section takes no drops: a task held over it stays among the open tasks, so it can't be
    // completed by a drop onto a section whose tasks are out of sight.
    const hasCompleted = !isNoteCard(drag.element) && section.open
      && (tasks(completedGroup).length > 0 || Boolean(section.dataset.undrawn) || section === drag.completedSource);
    const listTop = target.getBoundingClientRect().top;
    const y = drag.y - listTop;
    // A gap opened from below can push Completed under the pointer. Require a
    // small pointer movement before that layout change can switch the target.
    const entry = drag.belowCompleted;
    if (entry && (entry.list !== target || Math.abs(y - entry.y) > 6)) drag.belowCompleted = null;
    const completed = hasCompleted && !drag.belowCompleted && drag.y >= box.top && drag.y < completedBottom;
    const taskGroup = taskGroupFor(target, completed);
    if (hasCompleted && completedBottom > box.top && drag.y >= completedBottom && groupOf(drag.element) !== taskGroup) drag.belowCompleted = { list: target, y };
    const others = peers(taskGroup);
    const onSummary = completed && drag.y < summaryBottom;
    const next = onSummary ? 0
      : others.findIndex(element => drag.y < layoutTop(element) + element.offsetHeight / 2);
    const dx = drag.x - drag.startX;
    const distance = dx > 0 ? INDENT_DISTANCE : OUTDENT_DISTANCE;
    const indent = target !== drag.list || Math.abs(dx) < distance ? 0 : Math.sign(dx);
    place(target, completed, next < 0 ? others.length : next, indent);
  }
  function follow() {
    const drag = lifted();
    const { ghost, x, y, offsetX, offsetY } = drag;
    // Like a dragged list, the card shrinks over the category tabs and stays below their row.
    const strip = categoryStrip?.offsetParent ? categoryStrip.getBoundingClientRect() : null;
    if (categoryStrip && strip?.height) {
      const width = parseFloat(ghost.style.width) || ghost.offsetWidth;
      const preview = categoryPreviewTransform({
        x, y, offsetX, offsetY, width, strip, beside: stripRunsDown(categoryStrip), target: drag.hover.tab,
      });
      ghost.style.setProperty('--list-preview-progress', preview.progress);
      ghost.style.transform = preview.transform;
    } else ghost.style.transform = liftedDragTransform(x - offsetX, y - offsetY, offsetX, offsetY);
    followStack(drag.followers, ghost);
  }
  /**
   * Whether a card has been held at that side (-1 or 1, 0 for neither) long enough to turn the page. One picked up
   * there has to leave the side first.
   * @param {number} side
   * @param {number} time
   */
  function heldAtSide(side, time) {
    const drag = lifted();
    const { x, y } = drag;
    if (!side) {
      drag.edge = { side, x, y, since: time };
      return false;
    }
    if (!drag.edge) return false;
    if (drag.edge.side !== side || Math.hypot(x - drag.edge.x, y - drag.edge.y) > PAGE_HOLD_SLOP) drag.edge = { side, x, y, since: time };
    const { since, pagedAt } = drag.edge;
    return pagedAt === undefined ? time - since >= PAGE_HOLD_MS : time - pagedAt > PAGE_REPEAT_MS;
  }
  /** @param {number} time */
  function frame(time) {
    if (!drag?.active || drag.keyboard) return;
    const rect = board.getBoundingClientRect();
    const delta = Math.min(32, time - (drag.time ?? time));
    drag.time = time;
    let scrolled = false;
    /** @param {number} value @param {number} start @param {number} end @param {number} margin */
    const speed = (value, start, end, margin) => value < start + margin ? -Math.min(1, (start + margin - value) / margin) : value > end - margin ? Math.min(1, (value - end + margin) / margin) : 0;
    if (drag.x >= rect.left && drag.x <= rect.right && drag.y >= rect.top && drag.y <= rect.bottom) {
      const oldX = drag.lastScrollLeft ?? board.scrollLeft;
      const paged = pagedBoard();
      const sideways = speed(drag.x, rect.left, rect.right, paged ? PAGE_EDGE : 65);
      if (!paged) board.scrollLeft += sideways * delta * .75;
      else if (heldAtSide(Math.sign(sideways), time)) {
        // Where one list fills the screen, held at its side the card turns the page to the next list in one smooth
        // step, as a flick does, rather than sliding the board along; still held there, it turns another after a pause.
        const from = visibleList();
        let next = from && (sideways > 0 ? from.nextElementSibling : from.previousElementSibling);
        while (next && !next.matches('.list')) next = sideways > 0 ? next.nextElementSibling : next.previousElementSibling;
        if (from && next) {
          if (drag.edge) drag.edge.pagedAt = time;
          const left = board.scrollLeft + next.getBoundingClientRect().left - from.getBoundingClientRect().left;
          board.scrollTo({ left, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
        }
      }
      drag.lastScrollLeft = board.scrollLeft;
      const list = listAt(drag.x);
      const scroller = list && scrollerFor(list);
      const oldY = scroller?.scrollTop;
      if (list && scroller) {
        const bounds = scroller.getBoundingClientRect();
        const bottom = Math.min(bounds.bottom, list.getBoundingClientRect().bottom);
        scroller.scrollTop += speed(drag.y, bounds.top, bottom, 60) * delta * .75;
      }
      scrolled = oldX !== board.scrollLeft || oldY !== scroller?.scrollTop;
    }
    // Pointer moves only update the floating card. The drop slot follows once per frame,
    // since a touch screen can report several moves per frame.
    if (scrolled || drag.moved) {
      drag.moved = false;
      preview();
    }
    drag.raf = requestAnimationFrame(frame);
  }
  /** @param {OwnTask} drag */
  function prepareChildren(drag) {
    const childIds = new Set(getChildIds(drag.listId, idOf(drag.element)));
    const completedGroup = taskGroupFor(drag.list, true);
    drag.children = [];
    drag.childPreviews = new Map();
    for (const group of [taskGroupFor(drag.list, false), completedGroup]) {
      /** @type {HTMLElement | null} */
      let anchor = null;
      for (const element of tasks(group)) {
        if (!childIds.has(idOf(element))) {
          anchor = null;
          continue;
        }
        if (group === drag.source) {
          // Same-section subtasks fold into the parent's +N badge without cloning hidden placeholders.
          drag.children.push({ element });
          continue;
        }
        anchor ??= element;
        const preview = copyTaskCard(element);
        preview.classList.add('task-drop-child');
        drag.children.push({ element, preview, anchor });
        drag.childPreviews.set(idOf(element), preview);
      }
    }
    if (drag.completed || drag.children.some(child => groupOf(child.element) === completedGroup)) {
      drag.completedSource = sectionOf(completedGroup);
      if (!drag.children.length) drag.completedSource.classList.add('completed-drag-source');
    }
  }
  /** @param {GhostRect} rect */
  function createTaskGhost(rect) {
    const drag = lifted();
    const ghost = createDragGhost(drag.element, document.body, rect, 'task-drag-ghost', true);
    ghost.removeAttribute('data-task');
    if (drag.children.length) delete ghost.dataset.parentTask;
    return ghost;
  }
  /** @param {HTMLElement[]} elements */
  function fadeInRevealed(elements) {
    if (reducedMotion()) return;
    for (const element of elements) {
      if (!element.isConnected || element.closest?.('.completed-section:not([open])')) continue;
      element.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 140, easing: 'ease-out' });
    }
  }
  function begin() {
    settlePrevious?.();
    clearStatusFeedback?.();
    confirmedArrow?.remove();
    confirmedArrow = null;
    onStart();
    // The held task becomes the lifted one, with what else that needs set here.
    const drag = /** @type {OwnTask} */ (lifted());
    drag.active = true;
    drag.startScroll = board.scrollLeft;
    if (drag.keyboard) drag.element.focus({ preventScroll: true });
    const sourceTasks = tasks(drag.source);
    drag.next = sourceTasks[sourceTasks.indexOf(drag.element) + 1] ?? null;
    prepareChildren(drag);
    drag.batch ??= getBatch(idOf(drag.element)) ?? [];
    // The other selected tasks fly from their rows to a stack behind this one. A drag carried back from another
    // category keeps the stack it already has.
    const stacking = drag.followers ? [] : [...findAll(board, '[data-task]')]
      .filter(element => drag.batch.includes(idOf(element)) && !element.hidden);
    const starts = stacking.map(element => element.getBoundingClientRect());
    hideBatch(drag);
    const rect = ghostRect(drag);
    const liftedCount = liftedChildren(drag).length;
    const compact = drag.ghost ? Boolean(drag.compact) : rect.height > COMPACT_DRAG_THRESHOLD;
    const willCollapse = compact || liftedCount > 0;
    const before = !reducedMotion() && willCollapse ? positions(drag.list) : null;
    const heights = before && listHeights(drag.list);
    let reanchorY = 0;
    // A drag carried back to its own category keeps the card that is already floating.
    if (!drag.ghost) {
      drag.compact = compact;
      drag.offsetX = drag.startX - rect.left;
      const rawOffsetY = drag.startY - rect.top;
      drag.offsetY = compact ? Math.min(rawOffsetY, Math.max(24, COMPACT_DRAG_MAX_HEIGHT / 2)) : rawOffsetY;
      reanchorY = rawOffsetY - drag.offsetY;
      drag.ghost = createTaskGhost(rect);
      if (compact) drag.ghost.classList.add('task-drag-compact');
      if (drag.mouse) drag.ghost.classList.add('mouse-drag');
      if (reanchorY > 1 && !reducedMotion()) {
        drag.ghost.animate({ translate: [`0px ${-reanchorY}px`, '0px 0px'] }, TASK_LAYOUT_MOTION);
      }
    }
    addDragCount(drag);
    showTargetList(drag, drag.list);
    sizeGhostToHighlight(drag, rect);
    if (!drag.followers) {
      const stack = liftStack(stacking, starts, {
        copy: (element, start) => {
          const compactFollower = start.height > COMPACT_DRAG_THRESHOLD;
          const card = copyForStack(element, compactFollower ? { width: start.width, height: COMPACT_DRAG_MAX_HEIGHT } : start, 'task-drag-ghost');
          if (compactFollower) card.classList.add('task-drag-compact');
          return card;
        },
        reducedMotion,
      });
      drag.followers = stack.stack;
      follow();
      stack.flyIn();
    } else follow();

    if (drag.children.length) {
      for (const { element } of drag.children) element.hidden = true;
      restoreChildPreviews();
      updateCompletedCounts();
    }
    drag.element.classList.add('task-drop-placeholder');
    setCompactSlot(drag.element, drag.compact);
    drag.element.insertAdjacentHTML('beforeend', icon('subtask'));
    drag.arrow = /** @type {Element} */ (drag.element.lastElementChild);
    drag.arrow.classList.add('task-drop-nesting-arrow');
    markLoneSlot(drag.element, [drag.element]);
    document.body.classList.add('is-dragging');
    board.classList.add('drag-active');
    if (drag.compact && reanchorY > 0) {
      const scroller = scrollerFor(drag.list);
      if (scroller && scroller.scrollTop > 0) scroller.scrollTop = Math.max(0, scroller.scrollTop - reanchorY);
    }
    if (willCollapse) {
      if (heights) resizeLists(heights);
      if (before) flip(before, drag.element);
    }
    onListPreview(drag.listId, 0);
    if (drag.touch) pulse('pickup');
    announce(drag.batch.length ? `${drag.batch.length + 1} tasks picked up. Enter to place. Escape cancels.`
      : drag.children.length ? p.taskGroupPickedUp(drag.children.length)
      : 'Task picked up. Use arrows to move, or Shift and Left or Right to change indentation. Enter to place. Escape cancels.');
    if (!drag.keyboard) drag.raf = requestAnimationFrame(frame);
  }
  function move() {
    follow();
    lifted().moved = true;
  }
  function finish(cancelled = false) {
    if (!drag) return;
    const droppedOnTab = drag.listTab;
    drag.hover.clear();
    clearListTabHover(drag);
    if (drag.carried) return finishCarried(drag, cancelled, droppedOnTab);
    const previous = drag;
    const destination = previous.active ? location() : null;
    drag = null;
    input.release();
    if (!previous.active || !destination) return;
    const ghostStyle = !reducedMotion() && !previous.children.length ? getComputedStyle(previous.ghost) : null;
    const ghostShape = ghostStyle && Object.fromEntries(
      /** @type {const} */ (['width', 'height', 'paddingInlineStart', 'paddingInlineEnd', 'paddingBlockStart', 'borderRadius']).map(property => [property, ghostStyle[property]])
    );
    const before = reducedMotion() ? null : positions(previous.list, destination.list);
    const heights = before && listHeights(previous.list, destination.list);
    const statusCards = !cancelled && previous.completed !== destination.completed ? [previous.element, ...previous.children
      .map(({ element }) => element)
      .filter(element => element.classList.contains('completed') !== destination.completed)] : [];
    for (const { preview } of previous.children) preview?.remove();
    setCompactSlot(previous.element, false);
    syncListCards(destination.taskGroup);
    if (previous.source !== destination.taskGroup) syncListCards(previous.source);
    document.body.classList.remove('is-dragging');
    board.classList.remove('drag-active');
    onFinish();
    let placed = false;
    if (!cancelled) {
      previous.element.dataset.listId = listIdOf(destination.list);
      if (previous.targetParentId) previous.element.dataset.parentTask = previous.targetParentId;
      else delete previous.element.dataset.parentTask;
      placed = onDrop(idOf(previous.element), previous.listId, listIdOf(destination.list),
        savedIndex(previous, destination), destination.completed, previous.targetParentId,
        .../** @type {[string[]?]} */ (previous.batch.length ? [previous.batch] : [])) !== false;
    }
    if (!placed) {
      showBatch(previous);
      // The stack flies back to the rows it came from.
      const cards = [...findAll(board, '[data-task]')];
      returnStack(previous.followers, ({ id }) => cards.find(card => card.dataset.task === id && !card.hidden) ?? null, reducedMotion);
      previous.followers = [];
      showTargetList(previous, previous.list);
      previous.element.dataset.listId = previous.listId;
      if (previous.parentId) previous.element.dataset.parentTask = previous.parentId;
      else delete previous.element.dataset.parentTask;
      insertBeforeItem(previous.source, previous.element, previous.next);
      if (destination.taskGroup !== previous.source) syncListCards(destination.taskGroup);
      if (previous.revealed) previous.revealed.open = false;
      if (cancelled) announce('Task move cancelled. Position unchanged.');
    }
    const parentId = previous.element.dataset.parentTask;
    const nested = placed && parentId && parentId !== previous.parentId;
    if (!nested) previous.arrow.classList.remove('is-visible');
    /** @type {HTMLElement[]} */
    const revealedChildren = [];
    for (const { element } of previous.children) {
      const sameGroup = groupOf(element) === groupOf(previous.element);
      if (sameGroup) {
        element.classList.add('task-drop-placeholder', 'task-drop-child');
        revealedChildren.push(element);
      }
      element.hidden = false;
    }
    if (previous.completedSource) {
      previous.completedSource.classList.remove('completed-drag-source');
      if (placed && !tasks(taskGroupFor(previous.list, true)).length) previous.completedSource.open = false;
    }
    if (previous.completedSource || destination.completed || previous.children.length) updateCompletedCounts();
    if (heights) resizeLists(heights);
    if (before) flip(before, previous.element);
    // Released on the tab of a list that is not on screen, the card goes into the tab rather than off the edge.
    const intoTab = placed && !reducedMotion() && droppedOnTab && offBoard(previous.element) ? droppedOnTab : null;
    // Keep the visible nesting arrow above the opaque landing ghost while the ghost glides back over the row's indent.
    const landingArrow = nested && !intoTab && !reducedMotion() && previous.arrow.classList.contains('is-visible')
      ? createLandingArrow(previous.arrow) : null;
    const rect = sizeGhostToHighlight(previous, undefined, { compact: false });
    previous.ghost.classList.remove('task-drag-compact');
    if (!intoTab) reachLikeRow(previous.ghost, previous.element);
    const parentChanged = (previous.element.dataset.parentTask ?? null) !== previous.parentId;
    if (ghostShape && parentChanged) {
      const destinationStyle = getComputedStyle(previous.ghost);
      const fromHeight = previous.compact && !intoTab ? `${COMPACT_DRAG_MAX_HEIGHT}px` : ghostShape.height;
      const toHeight = previous.compact && !intoTab ? `${rect.height}px` : destinationStyle.height;
      // Animate outer height/corners on the ghost and glide inner content horizontally via translate so multi-line
      // titles never rewrap mid-flight during indent/outdent landing.
      previous.ghost.animate([
        { height: fromHeight, borderRadius: ghostShape.borderRadius, overflow: 'hidden' },
        { height: toHeight, borderRadius: destinationStyle.borderRadius, overflow: 'hidden' },
      ], { ...TASK_LAYOUT_MOTION, easing: TASK_LANDING_EASING });
      const deltaIndent = (parseFloat(destinationStyle.paddingInlineStart) || 0) - (parseFloat(ghostShape.paddingInlineStart) || 0);
      if (Math.abs(deltaIndent) >= .5 && typeof previous.ghost.querySelectorAll === 'function') {
        const dir = destinationStyle.direction === 'rtl' ? -1 : 1;
        for (const child of previous.ghost.querySelectorAll(':scope > .task-check, :scope > .task-text')) {
          child.animate?.({ translate: [`${-deltaIndent * dir}px 0`, '0 0'] }, { ...TASK_LAYOUT_MOTION, easing: TASK_LANDING_EASING });
        }
      }
    } else if (previous.compact && !intoTab) {
      expandCompactGhost(previous.ghost, rect.height);
    }
    /** @type {(landed?: boolean) => void} */
    const settle = (landed = false) => {
      if (settlePrevious !== settle) return;
      settlePrevious = null;
      showTargetList(previous, null);
      removeDragGhost(previous.ghost);
      landingArrow?.remove();
      removeStack(previous.followers);
      previous.element.classList.remove('task-drop-placeholder', 'task-drop-alone');
      for (const { element } of previous.children) element.classList.remove('task-drop-placeholder', 'task-drop-child', 'task-drop-alone');
      fadeInRevealed(revealedChildren);
      if (placed && previous.batch.length) {
        // The app draws the lists again with the travelling tasks in place, so pick up the new cards. They
        // stay hidden until then, so they appear where they land rather than first back where they were.
        const id = idOf(previous.element);
        onBatchDrop(id, previous.batch);
        showBatch(previous);
        const cards = [...findAll(board, '[data-task]')];
        /** @param {string} taskId */
        const cardOf = taskId => cards.find(card => card.dataset.task === taskId);
        previous.element = cardOf(id) ?? previous.element;
        if (statusCards.length) {
          statusCards.splice(0, statusCards.length, ...[id, ...previous.batch].flatMap(taskId => cardOf(taskId) ?? [])
            .filter(card => card.classList.contains('completed') === destination.completed));
        }
      } else showBatch(previous);
      onSettle();
      // The haptic and the sound play as the card lands, not when the finger lifts. Landing in or out of
      // Completed plays the completion animation below, so it gets the matching sound instead of the drop click.
      const listId = listIdOf(destination.list);
      const cleared = landed && placed && statusCards.length > 0 && destination.completed
        && listId === previous.listId && isListCleared(listId);
      if (landed && placed) {
        pulse('confirm', !statusCards.length ? 'drop' : cleared ? 'cleared' : destination.completed ? 'complete' : 'reopen');
      }
      if (nested && previous.element.isConnected) confirmNesting(previous.arrow);
      else previous.arrow.remove();
      if (!previous.element.isConnected) return;
      if (landed && placed && statusCards.length && !reducedMotion()) {
        playStatusFeedback(statusCards, destination.completed);
        if (cleared) onListCleared(listId);
      }
      const focused = /** @type {HTMLElement | null} */ (document.activeElement);
      if (previous.keyboard) {
        if (focused === document.body) previous.element.focus({ preventScroll: true });
      } else if (focused && previous.element.contains(focused)) {
        focused.blur();
      }
    };
    settlePrevious = settle;
    const finishLanding = () => settle(true);
    if (placed) landStack(previous.followers, rect, reducedMotion);
    if (intoTab) flyIntoTab(previous.ghost, intoTab, finishLanding);
    else settleDragGhost(previous.ghost, rect, reducedMotion, finishLanding, TASK_LANDING_EASING);
  }
  /** @param {HTMLElement} element */
  function offBoard(element) {
    const rect = element.getBoundingClientRect();
    const bounds = board.getBoundingClientRect();
    return rect.right <= bounds.left + 1 || rect.left >= bounds.right - 1;
  }
  /** @param {HTMLElement} ghost @param {HTMLElement} tab @param {() => void} done */
  function flyIntoTab(ghost, tab, done) {
    const from = getComputedStyle(ghost).transform;
    const target = tab.getBoundingClientRect();
    const scale = Math.min(1, target.width / ghost.offsetWidth);
    const x = target.left + (target.width - ghost.offsetWidth * scale) / 2;
    const y = target.top + (target.height - ghost.offsetHeight * scale) / 2;
    ghost.classList.add('drag-ghost-settling');
    ghost.animate([{ transform: from, opacity: 1 }, { transform: `translate3d(${x}px, ${y}px, 0) scale(${scale})`, opacity: 0 }],
      { duration: 220, easing: TASK_LANDING_EASING, fill: 'forwards' }).finished.then(done, done);
  }
  /** @param {number} x @param {number} y */
  function categoryTabAt(x, y) {
    if (!onCategoryOpen || lifted().keyboard) return null;
    return categoryTargetAt(x, y, [categoryStrip, categoryBar]);
  }
  /** @param {number} x @param {number} y */
  function listTabAt(x, y) {
    if (!listStrip || lifted().keyboard) return null;
    const tab = /** @type {HTMLElement | null | undefined} */ (document.elementFromPoint(x, y)?.closest('.list-tab'));
    return tab && listStrip.contains(tab) ? tab : null;
  }
  /** Holding over a list tab shows that list, so the task can go further down it than the top. @param {HTMLElement | null} tab */
  function hoverListTab(tab) {
    const drag = lifted();
    if ((drag.listTab ?? null) === tab) return;
    clearListTabHover(drag);
    if (!tab) return;
    drag.listTab = tab;
    tab.classList.add('task-drop-target');
    drag.listTabTimer = setTimeout(() => onListOpen(tab.dataset.id ?? ''), CATEGORY_HOVER_DELAY);
  }
  /** @param {TaskGesture} task */
  function clearListTabHover(task) {
    clearTimeout(task.listTabTimer);
    task.listTab?.classList.remove('task-drop-target');
    task.listTab = null;
  }
  /** Put the board back as it was before the drag, without landing the floating card. @param {LiftedTask} previous */
  function restoreOrigin(previous) {
    previous.element.classList.remove('task-drop-placeholder', 'task-drop-alone');
    setCompactSlot(previous.element, false);
    previous.arrow.remove();
    if (previous.carried) {
      const from = groupOf(previous.element);
      previous.element.remove();
      if (from) syncListCards(from);
    } else {
      const from = groupOf(previous.element);
      previous.element.dataset.listId = previous.listId;
      if (previous.parentId) previous.element.dataset.parentTask = previous.parentId;
      else delete previous.element.dataset.parentTask;
      insertBeforeItem(previous.source, previous.element, previous.next);
      if (from && from !== previous.source) syncListCards(from);
      for (const { element, preview } of previous.children) {
        preview?.remove();
        element.hidden = false;
      }
      syncListCards(previous.source);
      previous.completedSource?.classList.remove('completed-drag-source');
      showBatch(previous);
    }
    if (previous.revealed) previous.revealed.open = false;
    showTargetList(previous, null);
    updateCompletedCounts();
  }
  /** @param {HTMLElement} tab */
  function openCategory(tab) {
    const previous = drag;
    if (!previous?.active) return;
    previous.hover.clear();
    clearListTabHover(previous);
    drag = null;
    input.release();
    restoreOrigin(previous);
    board.classList.remove('drag-active');
    onFinish();
    const carried = carryTask(previous, previous.carried?.card ?? cloneWithoutIds(previous.element));
    if (onCategoryOpen?.(categoryIdOf(tab), carried)) return;
    document.body.classList.remove('is-dragging');
    fadeStack([{ ghost: previous.ghost }, ...previous.followers], reducedMotion);
    announce('Task move cancelled. Position unchanged.');
  }
  /** Continue a drag that started on another board. The pointer is still held. @param {CarriedTask | null | undefined} carried */
  function resume(carried) {
    if (drag || !carried) return false;
    const pointer = { mouse: carried.mouse, pointerId: carried.pointerId, ghost: carried.ghost,
      offsetX: carried.offsetX, offsetY: carried.offsetY, startX: carried.x, startY: carried.y, x: carried.x, y: carried.y };
    // Back in its own category, the original card takes up the drag again.
    const original = lists().flatMap(list => [...tasks(taskGroupFor(list, false)), ...tasks(taskGroupFor(list, true))])
      .find(element => element.dataset.task === carried.taskId);
    if (original) {
      prepare(original, { ...pointer, compact: carried.compact,
        batch: carried.batch ?? [], followers: carried.followers ?? [] });
      begin();
      preview();
      return true;
    }
    const element = carried.card;
    element.hidden = false;
    delete element.dataset.parentTask;
    element.classList.remove('task-drop-child');
    element.classList.add('task-drop-placeholder');
    setCompactSlot(element, carried.compact);
    element.insertAdjacentHTML('beforeend', icon('subtask'));
    const arrow = /** @type {Element} */ (element.lastElementChild);
    arrow.classList.add('task-drop-nesting-arrow');
    /** @type {VisitingTask} */
    const visiting = { ...pointer, element, highlight: part(element, '.task-highlight'), arrow, source: null, list: null,
      listId: carried.listId, parentId: null, targetParentId: null, completed: carried.completed, carried,
      compact: carried.compact,
      children: [], childPreviews: new Map(), active: true, startScroll: board.scrollLeft, batch: carried.batch ?? [],
      followers: carried.followers ?? [], hover: createCategoryHover(openCategory),
      // The list it came from is on the other board, so moves across lists count from the one on screen.
      previewListId: visibleList()?.dataset.list };
    drag = visiting;
    input.track(visiting);
    document.body.classList.add('is-dragging');
    board.classList.add('drag-active');
    preview();
    visiting.raf = requestAnimationFrame(frame);
    return true;
  }
  /** @param {VisitingTask} previous @param {boolean} cancelled @param {HTMLElement | null | undefined} droppedOnTab */
  function finishCarried(previous, cancelled, droppedOnTab) {
    const destination = groupOf(previous.element) ? location() : null;
    drag = null;
    input.release();
    document.body.classList.remove('is-dragging');
    board.classList.remove('drag-active');
    onFinish();
    const landed = !cancelled && destination ? onCategoryDrop(previous.carried, listIdOf(destination.list),
      destination.index, destination.completed, previous.targetParentId) : null;
    if (!landed || !destination) {
      const heights = reducedMotion() || !destination ? null : listHeights(destination.list);
      const before = heights && destination ? positions(destination.list) : null;
      restoreOrigin(previous);
      if (heights) resizeLists(heights);
      if (before) flip(before, null);
      fadeStack([{ ghost: previous.ghost }, ...previous.followers], reducedMotion);
      announce(cancelled ? 'Task move cancelled. Position unchanged.' : 'Task not moved.');
      return;
    }
    // The destination list is rendered again with the task and its subtasks.
    const { element, children = [] } = landed;
    const cards = [element, ...children];
    for (const card of cards) card.classList.add('task-drop-placeholder');
    for (const card of children) card.classList.add('task-drop-child');
    markLoneSlot(element, cards);
    const rect = sizeGhostToHighlight({ element, highlight: part(element, '.task-highlight'), children: children.map(child => ({ element: child })),
      ghost: previous.ghost }, undefined, { compact: false });
    previous.ghost.classList.remove('task-drag-compact');
    // The new board drew its tabs again, so find the one the task was released on by its list.
    const tab = droppedOnTab && [...findAll(document, '.list-tab')].find(peer => peer.dataset.id === droppedOnTab.dataset.id);
    const intoTab = !reducedMotion() && tab && offBoard(element) ? tab : null;
    if (!intoTab) reachLikeRow(previous.ghost, element);
    if (previous.carried.compact && !intoTab) expandCompactGhost(previous.ghost, rect.height);
    const { completed } = destination;
    /** @type {(landed?: boolean) => void} */
    const settle = (landed = false) => {
      if (settlePrevious !== settle) return;
      settlePrevious = null;
      removeDragGhost(previous.ghost);
      removeStack(previous.followers);
      for (const card of cards) card.classList.remove('task-drop-placeholder', 'task-drop-child', 'task-drop-alone');
      fadeInRevealed(children);
      onSettle();
      // Dropping into or out of Completed changes the task's status, so it sounds like checking it off or reopening it.
      const status = completed !== Boolean(previous.carried.completed);
      if (landed) pulse('confirm', !status ? 'drop' : completed ? 'complete' : 'reopen');
      const focused = /** @type {HTMLElement | null} */ (document.activeElement);
      if (focused && element.contains(focused)) focused.blur();
    };
    settlePrevious = settle;
    landStack(previous.followers, rect, reducedMotion);
    if (intoTab) flyIntoTab(previous.ghost, intoTab, () => settle(true));
    else settleDragGhost(previous.ghost, rect, reducedMotion, () => settle(true), TASK_LANDING_EASING);
  }
  /** @param {HTMLElement[]} cards @param {boolean} completed */
  function playStatusFeedback(cards, completed) {
    const className = completed ? 'task-completing' : 'task-reopening';
    for (const card of cards) card.classList.add(className);
    const animations = cards.flatMap(card => card.getAnimations({ subtree: true }))
      .filter(animation => animation instanceof CSSAnimation);
    const clear = () => {
      if (clearStatusFeedback !== clear) return;
      clearStatusFeedback = null;
      for (const card of cards) {
        if (card.hasAttribute('data-task')) card.classList.remove(className);
      }
    };
    clearStatusFeedback = clear;
    Promise.allSettled(animations.map(animation => animation.finished)).then(clear);
  }
  /** @param {Element} arrow */
  function createLandingArrow(arrow) {
    const rect = arrow.getBoundingClientRect?.();
    if (!rect || !rect.width || !arrow.cloneNode) return null;
    const style = getComputedStyle(arrow);
    const opacity = parseFloat(style.opacity);
    const match = typeof style.transform === 'string' ? style.transform.match(/^matrix\(([^)]+)\)$/) : null;
    const tx = match ? parseFloat(match[1].split(',')[4]) || 0 : 0;
    const landing = /** @type {SVGElement} */ (arrow.cloneNode(true));
    landing.classList.remove('is-visible', 'is-confirmed');
    landing.classList.add('task-drop-nesting-arrow-landing');
    landing.setAttribute?.('aria-hidden', 'true');
    landing.style.left = `${rect.left - tx}px`;
    landing.style.top = `${rect.top}px`;
    arrow.classList.remove('is-visible');
    document.body.append(landing);
    if (Number.isFinite(opacity) && opacity < .99) {
      landing.animate(
        [{ opacity, transform: tx ? `translateX(${tx}px)` : 'none' }, { opacity: 1, transform: 'none' }],
        { duration: Math.max(16, Math.round(150 * (1 - opacity))), easing: ease },
      );
    }
    return landing;
  }
  /** @param {Element} arrow */
  function confirmNesting(arrow) {
    confirmedArrow = arrow;
    arrow.classList.remove('is-visible');
    arrow.classList.add('is-confirmed');
    const rest = { opacity: 1, transform: 'none' };
    const frames = reducedMotion() ? [{ opacity: 1 }] : [
      { ...rest, easing: 'ease-out' },
      { ...rest, transform: 'translateY(3px) scale(.88)', offset: .18, easing: ease },
      { ...rest, offset: .48 },
      { ...rest, offset: .64, easing: 'ease-out' },
      { ...rest, opacity: 0 },
    ];
    const animation = arrow.animate(frames, { duration: 360 });
    const remove = () => {
      arrow.remove();
      if (confirmedArrow === arrow) confirmedArrow = null;
    };
    animation.finished.then(remove, remove);
  }
  /** @param {PointerEvent} event */
  function up(event) {
    if (!drag) return;
    if (drag.active && Number.isFinite(event.clientX) && Number.isFinite(event.clientY)
      && (drag.valid === undefined || drag.moved || drag.x !== event.clientX || drag.y !== event.clientY)) {
      drag.x = event.clientX; drag.y = event.clientY; drag.moved = false; preview();
    }
    finish(Boolean(drag.active && !drag.valid));
  }
  /** @param {string} key @param {KeyboardEvent} event */
  function moveKeyboard(key, { shiftKey }) {
    const drag = lifted();
    const { list, completed, index } = location();
    if (key === 'ArrowUp' || key === 'ArrowDown') {
      const direction = key === 'ArrowDown' ? 1 : -1;
      place(list, completed, index + direction, 0, direction);
    }
    else if (shiftKey) place(list, completed, index, key === 'ArrowRight' ? 1 : -1);
    else {
      const all = lists();
      const next = all[all.indexOf(list) + (key === 'ArrowRight' ? 1 : -1)];
      if (next) {
        // The move opens the next list's Completed section, so its cards are needed to count the place.
        if (completed) drawCompleted(next);
        const taskGroup = taskGroupFor(next, completed);
        place(next, completed, completed && !sectionOf(taskGroup).open ? tasks(taskGroup).length : index);
      }
    }
    drag.element.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    onListPreview(listIdOf(listFor(drag.element)), 0);
    const rect = ghostRect(drag);
    drag.x = rect.left + drag.offsetX; drag.y = rect.top + drag.offsetY;
    follow();
  }
  /**
   * @param {HTMLElement} element
   * @param {Omit<Gesture, 'active'> & Partial<Pick<OwnTask, 'mouse' | 'compact' | 'batch' | 'followers' | 'ghost' | 'offsetX' | 'offsetY'>>} extra
   */
  function prepare(element, extra) {
    const source = /** @type {HTMLElement} */ (groupOf(element));
    const list = listFor(element);
    const parentId = element.dataset.parentTask ?? null;
    drag = { element, highlight: part(element, '.task-highlight'), source, list, listId: element.dataset.listId ?? listIdOf(list),
      parentId, targetParentId: parentId, completed: source === taskGroupFor(list, true),
      hover: createCategoryHover(openCategory), ...extra };
    input.track(drag);
  }
  board.addEventListener('pointerdown', event => {
    if (event.button !== 0 || event.isPrimary === false || drag || !canStart()) return;
    const element = closestTo(event.target, '[data-task]');
    const touch = event.pointerType === 'touch';
    const mouse = event.pointerType === 'mouse';
    // On touch, holding a card's image picks up the card; desktop mouse drags on `.task-image` move the picture itself.
    const ignored = touch
      ? 'a, button:not(.task-field-trigger, .task-image), input, label, textarea, select'
      : 'a, button:not(.task-field-trigger), input, label, textarea, select';
    if (!element || closestTo(event.target, ignored)) return;
    if (element.querySelector('.task-inline-input')) { announce('Finish editing this task before moving it.'); return; }
    prepare(element, { touch, mouse, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY });
  });
  board.addEventListener('keydown', event => {
    const element = closestTo(event.target, '[data-task]');
    if ((event.key !== ' ' && event.key !== 'Enter') || event.repeat || !element || event.target !== element || drag || !canStart()) return;
    if (element.querySelector('.task-inline-input')) { announce('Finish editing this task before moving it.'); return; }
    event.preventDefault();
    const rect = element.getBoundingClientRect();
    prepare(element, { keyboard: true, startX: rect.left + 20, startY: rect.top + 20, x: rect.left + 20, y: rect.top + 20 });
    begin();
  });
  board.addEventListener('dragstart', event => { if (drag) event.preventDefault(); });
  return {
    cancel: () => finish(true),
    resume,
    isDragging: () => Boolean(drag?.active),
    isTracking: () => drag !== null,
  };
}
