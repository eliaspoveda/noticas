import { attachDragInput, categoryPreviewTransform, createDragGhost, frameListGhost, liftedDragTransform, removeDragGhost, settleDragGhost, stripRunsDown } from './drag-input.js';
import {
  categoryIdOf, categoryTargetAt, copyForStack, openCategoryTabAt, createCategoryHover, fadeStack, flyStackInto, followStack, landStack,
  liftStack, removeStack, returnStack,
} from './category-carry.js';
import { isAndroid } from './platform.js';
import { ease } from './motion.js';

export function attachListDrag(options) {
  return attachReorderDrag(options, 'list');
}

export function attachTabDrag({ tabs, ...options }) {
  return attachReorderDrag({ ...options, board: tabs }, 'tab');
}

export function attachListTabDrag({ strip, ...options }) {
  return attachReorderDrag({ ...options, board: strip }, 'list-tab');
}

export function attachCategoryDrag({ list, dialog, ...options }) {
  return attachReorderDrag({ ...options, board: list, ghostHost: dialog }, 'category');
}

export function attachListReorderDrag({ list, dialog, ...options }) {
  return attachReorderDrag({ ...options, board: list, ghostHost: dialog }, 'managed-list');
}

// A task page's subtasks, picked up by their handles. `scroller` is the page that scrolls them.
export function attachSubtaskDrag({ list, dialog, ...options }) {
  return attachReorderDrag({ ...options, board: list, ghostHost: dialog }, 'subtask');
}

function transformAtCategory(ghost, target) {
  const tab = target.getBoundingClientRect();
  const strip = target.parentElement.getBoundingClientRect();
  const left = Math.max(strip.left, Math.min(tab.left, strip.right));
  const right = Math.max(strip.left, Math.min(tab.right, strip.right));
  const width = ghost.offsetWidth;
  const height = ghost.offsetHeight;
  const scale = .6 * Math.min(Math.max(1, right - left) / width, tab.height / height);
  const x = (left + right - width * scale) / 2;
  const y = tab.top + (tab.height - height * scale) / 2;
  return `translate3d(${x}px, ${y}px, 0) scale(${scale})`;
}

function animateListFlight(ghost, from, to, opacity) {
  ghost.classList.add('list-flight-ghost');
  return ghost.animate({ transform: [from, to], opacity }, {
    duration: 240, easing: 'cubic-bezier(.35,0,.2,1)', fill: 'forwards',
  });
}

export function prepareListFlight(list) {
  const rect = list.getBoundingClientRect();
  const scrollTop = list.querySelector('.list-body')?.scrollTop ?? 0;
  const ghost = createDragGhost(list, document.body, rect, 'list-drag-ghost', true, 'list-drag-ghost');
  const ghostBody = ghost.querySelector('.list-body');
  if (ghostBody) ghostBody.scrollTop = scrollTop;
  const from = `translate3d(${rect.left}px, ${rect.top}px, 0)`;
  ghost.style.transform = from;
  return {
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

export function animateListReturn(list, tab, onSettle) {
  const board = list.parentElement;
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
function attachReorderDrag({
  board, onDrop, categoryStrip, onCategoryDrop, archiveTarget = null, onArchiveDrop = null, announce, reducedMotion, pulse,
  canStart = () => true, onStart = () => {}, onPreview = () => {}, onFinish = () => {}, ghostHost = document.body,
  // Lists only: other selected lists travel with the dragged one. getBatch(id) names them, onCategoryDrop
  // receives them, and onBatchDrop(id) puts them beside it after a drop on the board.
  getBatch = () => [], onBatchDrop = () => {},
  // Lists and list tabs: categoryStrip holds the category tabs (or, on phones, the category icons). Releasing
  // over one calls onCategoryDrop; holding over one calls onCategoryOpen(categoryId, carried), which opens it and
  // hands the drag to that board's resume(carried). There onCarriedDrop(carried, index) moves the lists in and
  // returns their new elements, { element, batch, tab, batchTabs }, for the floating cards to land on.
  onCategoryOpen = null, onCarriedDrop = () => null,
  // List tabs on a touch screen: a long press that never moves calls onTabHold(tab) instead of dragging.
  onTabHold = () => {},
  // Subtasks: the element that scrolls while one is held near its top or bottom edge.
  scroller: itemScroller = board,
}, type) {
  let drag = null;
  let settlePrevious = null;
  const shifts = new WeakMap();
  const tabs = type === 'tab';
  const listTabs = type === 'list-tab';
  const lists = type === 'list';
  const category = type === 'category';
  const managedList = type === 'managed-list';
  const subtask = type === 'subtask';
  const vertical = category || managedList || subtask;
  // The order runs down the page for the dialogs' rows and the sidebar's category tabs, and across for lists.
  const column = vertical || tabs;
  // A list lands with a heavier sound than the click of a task or category tab, as a bigger thing set down.
  const dropSound = lists || listTabs || managedList ? 'listDrop' : 'drop';
  const idKey = managedList ? 'managedList' : subtask ? 'subtaskRow' : vertical ? 'managedCategory' : tabs ? 'category' : listTabs ? 'id' : 'list';
  const itemSelector = managedList ? '[data-managed-list]' : subtask ? '[data-subtask-row]' : vertical ? '[data-managed-category]'
    : tabs ? '.category-tab' : listTabs ? '.list-tab' : '.list';
  const kind = category ? 'Category' : tabs ? 'Tab' : subtask ? 'Subtask' : 'List';
  const placeholder = category ? 'category-drop-placeholder' : 'drop-placeholder';
  const ghostClass = lists ? 'list-drag-ghost' : subtask ? 'subtask-drag-ghost' : vertical ? 'category-drag-ghost' : '';
  // Names the <body> class that styles use while this kind of ghost exists.
  const ghostMarker = lists ? 'list-drag-ghost' : tabs ? 'category-tab-drag-ghost' : category ? 'category-drag-ghost'
    : managedList ? 'list-reorder-drag-ghost' : subtask ? 'subtask-drag-ghost' : '';
  const liftOffset = tabs ? 5 : 0;
  const previousKey = column ? 'ArrowUp' : 'ArrowLeft';
  const nextKey = column ? 'ArrowDown' : 'ArrowRight';
  const handleSelector = tabs || listTabs ? itemSelector : '[data-drag]';
  // Lists move between categories: a board's lists below the category tabs, or a phone's list tabs above
  // the category icons.
  const carries = (lists || listTabs) && Boolean(categoryStrip);
  const input = attachDragInput(board, {
    begin, move, up, finish, arrowKeys: [previousKey, nextKey], moveKeyboard, touch: tabs || lists || listTabs || managedList || subtask,
    vertical,
  });
  const items = () => [...board.querySelectorAll(`:scope > ${itemSelector}`)];
  // Moves an item without losing the focus inside it: a subtask being typed in keeps its field, and on a phone
  // its keyboard, while its row changes places. moveBefore keeps the focus; elsewhere it is given back. It refuses an
  // element not yet on the page, such as a list's card carried in from another category, which is inserted instead.
  function place(element, next) {
    const focused = document.activeElement;
    if (board.moveBefore && element.isConnected && (!next || next.parentNode === board)) board.moveBefore(element, next);
    else board.insertBefore(element, next);
    if (focused && focused !== document.activeElement && focused.isConnected) focused.focus({ preventScroll: true });
  }
  // A text field being typed in, whose keyboard a drag leaves up.
  const typing = () => document.activeElement?.matches?.('textarea, input:not([type=checkbox], [type=radio])') ?? false;
  const positions = (excluded = drag?.element) => new Map(
    items().filter(el => el !== excluded).map(el => [el, el.getBoundingClientRect()]),
  );
  const lifted = el => drag?.followers?.some(follower => follower.item === el);
  const dragRect = el => (tabs ? el.firstElementChild : el).getBoundingClientRect();
  // Off the board toward the categories: above a board's lists or beside them toward the sidebar, or above or below
  // a phone's list tabs.
  const offBoard = (x, y, rect = board.getBoundingClientRect()) => listTabs ? y < rect.top || y > rect.bottom
    : y < rect.top || x < rect.left;
  const archiveTargetAt = (x, y) => {
    if (!archiveTarget || !onArchiveDrop) return null;
    const hit = document.elementFromPoint(x, y)?.closest('#desktop-category-archived');
    return hit && hit === archiveTarget ? hit : null;
  };
  function flip(before) {
    if (reducedMotion()) return;
    for (const [el, old] of before) {
      shifts.get(el)?.cancel();
      const now = el.getBoundingClientRect();
      const distance = column ? old.top - now.top : old.left - now.left;
      if (Math.abs(distance) > 1) {
        shifts.set(el, el.animate([{ transform: `translate${column ? 'Y' : 'X'}(${distance}px)` }, { transform: 'none' }], { duration: 190, easing: ease }));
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
    const others = items().filter(el => el !== drag.element && !lifted(el));
    const center = listTabs ? drag.x : (column ? drag.y - drag.offsetY : drag.x - drag.offsetX) + drag.size / 2;
    const origin = column ? rect.top - board.scrollTop
      : rect.left - (listTabs ? 0 : board.offsetLeft) - board.scrollLeft;
    const next = others.find(el => {
      const middle = column ? el.offsetTop + el.offsetHeight / 2 : el.offsetLeft + el.offsetWidth / 2;
      return center < origin + middle;
    }) || drag.afterLast;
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
      onPreview(drag.element.dataset[idKey], i);
      announce(`Position ${i + 1} of ${drag.original.length}. Release to place; Escape to cancel.`);
    }
  }
  function frame(time) {
    if (!drag?.active) return;
    if (drag.keyboard) return;
    const boardRect = board.getBoundingClientRect();
    const scroller = lists && categoryStrip && (drag.y < boardRect.top || drag.x < boardRect.left) ? categoryStrip : itemScroller;
    // Tabs in the sidebar scroll down the page, tabs in a row across it, whatever the order being dragged.
    const down = scroller === itemScroller ? column : stripRunsDown(scroller);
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
    const overScroller = listTabs ? drag.y >= rect.top && drag.y <= rect.bottom
      : scroller === itemScroller || (drag.x >= rect.left && drag.x <= rect.right && drag.y >= rect.top && drag.y <= rect.bottom);
    if (speed && overScroller) {
      scroller[down ? 'scrollTop' : 'scrollLeft'] += speed * delta * .75;
      move();
    }
    drag.raf = requestAnimationFrame(frame);
  }
  function begin() {
    settlePrevious?.();
    onStart();
    const rect = dragRect(drag.element);
    drag.afterLast = drag.original.at(-1).nextElementSibling;
    if (listTabs) drag.stripScroll = board.scrollLeft;
    drag.active = true;
    drag.size = column ? rect.height : rect.width;
    drag.offsetX = drag.startX - rect.left;
    drag.offsetY = drag.startY - rect.top;
    drag.hover = createCategoryHover(openCategory);
    drag.ghost = createDragGhost(drag.element, ghostHost, rect, ghostClass, true, ghostMarker);
    drag.batch = lists ? getBatch(drag.element.dataset[idKey]) ?? [] : [];
    if (drag.batch.length) {
      const count = document.createElement('span');
      count.className = 'list-drag-count';
      count.setAttribute('aria-hidden', 'true');
      count.textContent = String(drag.batch.length + 1);
      drag.ghost.append(count);
    }
    if (drag.touch) pulse('pickup');
    if (type === 'list') {
      drag.listBody = drag.element.querySelector('.list-body');
      drag.scrollTop = drag.listBody.scrollTop;
      drag.ghost.querySelector('.list-body').scrollTop = drag.scrollTop;
    }
    positionGhost(rect.left, rect.top - liftOffset);
    liftBatch(drag);
    drag.element.classList.add(placeholder);
    document.body.classList.add('is-dragging');
    board.classList.add('drag-active');
    onPreview(drag.element.dataset[idKey], drag.index);
    announce(drag.batch.length ? `${drag.batch.length + 1} lists picked up. Move horizontally; Escape cancels.`
      : `${kind} picked up. Move ${column ? 'up or down' : 'horizontally'}; Escape cancels.`);
    if (!drag.keyboard) drag.raf = requestAnimationFrame(frame);
  }
  function positionGhost(left, top) {
    const { ghost, offsetX, offsetY } = drag;
    ghost.style.transform = lists
      ? liftedDragTransform(left, top, offsetX, offsetY)
      : `translate3d(${left}px, ${top}px, 0)`;
    followStack(drag.followers, ghost);
  }
  function move() {
    if (Math.hypot(drag.x - drag.startX, drag.y - drag.startY) > 8) drag.travelled = true;
    preview();
    const { x, y, offsetX, offsetY, ghost } = drag;
    const left = x - offsetX;
    const top = y - offsetY;
    if (category || tabs) {
      const bounds = board.getBoundingClientRect();
      const alignedTop = Math.max(bounds.top, Math.min(top, bounds.bottom - drag.size));
      ghost.style.transform = `translate3d(${drag.startX - offsetX}px, ${alignedTop}px, 0)`;
      return;
    }
    const strip = lists && categoryStrip?.getBoundingClientRect();
    if (strip) {
      const preview = categoryPreviewTransform({
        x, y, offsetX, offsetY, width: drag.size, strip, beside: stripRunsDown(categoryStrip), target: drag.hover.tab,
      });
      ghost.style.setProperty('--list-preview-progress', preview.progress);
      ghost.style.transform = preview.transform;
      followStack(drag.followers, ghost);
    } else positionGhost(left, top);
  }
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
  function liftBatch(task) {
    task.followers = [];
    if (!task.batch.length) return;
    const lifted = items().filter(item => task.batch.includes(item.dataset[idKey]));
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
  function returnFollowers(task) {
    if (!task.followers.length) return;
    const before = positions(null);
    for (const { item } of task.followers) item?.classList.remove('list-batch-lifted');
    flip(before);
    returnStack(task.followers, ({ item }) => item?.isConnected ? item : null, reducedMotion);
    task.followers = [];
  }
  function dropFollowers(task) {
    removeStack(task.followers);
    for (const { item } of task.followers) item?.classList.remove('list-batch-lifted');
    task.followers = [];
  }
  function fadeGhosts({ ghost, followers = [] }) {
    fadeStack([{ ghost }, ...followers], reducedMotion);
  }
  function restoreOrder({ element, original, afterLast, listBody, scrollTop }) {
    // Preview only moves the dragged item. Leave the other lists mounted.
    place(element, original[original.indexOf(element) + 1] ?? afterLast);
    element.classList.remove('list-gap-closed');
    if (listBody) listBody.scrollTop = scrollTop;
  }
  function finish(cancelled = false, categoryTarget = null) {
    if (!drag) return;
    const previous = drag;
    previous.hover?.clear();
    drag = null;
    input.release();
    if (!previous.active) return;
    if (previous.carried && !categoryTarget) return finishCarried(previous, cancelled);
    // A long press on a phone's list tab that never moved opens the reorder dialog instead.
    const held = listTabs && previous.touch && !previous.travelled && !cancelled && !categoryTarget;
    if (held) cancelled = true;
    const index = items().indexOf(previous.element);
    document.body.classList.remove('is-dragging');
    board.classList.remove('drag-active');
    if (categoryTarget) {
      const flights = [flyIntoCategory(previous.ghost, categoryTarget),
        ...flyStackInto(previous.followers, ghost => ({ transform: transformAtCategory(ghost, categoryTarget) }), reducedMotion)];
      const arrival = flights[0] && Promise.all(flights);
      const archiving = categoryTarget === archiveTarget;
      const drop = (listId, fromCategoryId) => (archiving
        ? onArchiveDrop(listId, arrival, previous.batch, fromCategoryId)
        : onCategoryDrop(listId, categoryIdOf(categoryTarget), arrival, previous.batch, fromCategoryId));
      if (previous.carried) {
        // The list belongs to another category: its card here was only a preview.
        previous.element.remove();
        document.body.classList.remove('is-dragging');
        onFinish();
        drop(previous.carried.listId, previous.carried.categoryId);
        pulse('confirm', 'move');
        return;
      }
      drop(previous.element.dataset[idKey]);
      // Lists that could not move come back to their slots.
      for (const { item } of previous.followers) item.classList.remove('list-batch-lifted');
      previous.followers = [];
      if (previous.element.isConnected) {
        restoreOrder(previous);
        onPreview(previous.element.dataset[idKey], previous.original.indexOf(previous.element));
        onFinish();
        previous.element.classList.remove(placeholder);
      }
      pulse('confirm', 'move');
      return;
    }
    const inPlace = lists || listTabs;
    const rejected = inPlace && !cancelled && onDrop(previous.element.dataset[idKey], index) === false;
    if (cancelled || rejected) {
      const before = positions(previous.element);
      restoreOrder(previous);
      flip(before);
      returnFollowers(previous);
      if (listTabs) board.scrollLeft = previous.stripScroll;
      onPreview(previous.element.dataset[idKey], previous.original.indexOf(previous.element));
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
      if (placed && previous.batch?.length) onBatchDrop(previous.element.dataset[idKey]);
      dropFollowers(previous);
      // The haptic and the drop sound play as the item lands, not when the finger lifts.
      if (landed && placed) pulse('confirm', dropSound);
      if (previous.handle.isConnected && (document.activeElement === document.body || document.activeElement === previous.handle)) previous.handle.focus({ preventScroll: true });
    };
    settlePrevious = settle;
    if (category) previous.element.classList.add('drop-settling');
    if (lists) board.addEventListener('scroll', alignWithBoard, { passive: true });
    // Give the title time to paint at full size before revealing the live list.
    const hold = lists ? 32 : 0;
    if (placed && previous.followers?.length) landStack(previous.followers, destination, reducedMotion);
    settleDragGhost(previous.ghost, destination, reducedMotion, () => settle(true), undefined, hold);
    if (held) onTabHold(previous.element);
    else if (cancelled) announce(`${kind} move cancelled. Order unchanged.`);
    else if (!inPlace && !rejected) onDrop(previous.element.dataset[idKey], index);
    if (vertical && previous.keyboard) previous.handle.focus();
    else if (reducedMotion() && !(subtask && typing())) previous.handle.focus({ preventScroll: true });
  }
  // Holding over a tab opens that category. The floating cards stay up and the new board takes over the drag.
  function openCategory(tab) {
    const previous = drag;
    if (!previous) return;
    previous.hover.clear();
    drag = null;
    input.release();
    const id = previous.carried?.listId ?? previous.element.dataset[idKey];
    if (previous.carried) previous.element.remove();
    else {
      restoreOrder(previous);
      previous.element.classList.remove(placeholder);
    }
    board.classList.remove('drag-active');
    onFinish();
    const card = previous.carried?.card ?? previous.element.cloneNode(true);
    card.removeAttribute?.('id');
    card.querySelectorAll?.('[id]').forEach(child => child.removeAttribute('id'));
    card.classList.remove(placeholder, 'list-gap-closed', 'list-selected');
    const carried = { ...previous.carried, type, listId: id, card, ghost: previous.ghost, batch: previous.batch,
      followers: previous.followers.map(({ ghost, step, item, id: followerId }) => ({ ghost, step, id: followerId ?? item?.dataset[idKey] })),
      offsetX: previous.offsetX, offsetY: previous.offsetY, size: previous.size, x: previous.x, y: previous.y, pointerId: previous.pointerId };
    for (const { item } of previous.followers) item?.classList.remove('list-batch-lifted');
    if (onCategoryOpen(categoryIdOf(tab), carried)) return;
    document.body.classList.remove('is-dragging');
    fadeGhosts(carried);
    announce(`${kind} move cancelled. Order unchanged.`);
  }
  // Continue a list drag from another category's board. The pointer is still held.
  function resume(carried) {
    if (drag || !carried || carried.type !== type || !carries) return false;
    const original = items();
    // Back in its own category, the list itself takes up the drag again.
    const own = original.find(el => el.dataset[idKey] === carried.listId);
    const element = own ?? carried.card;
    drag = { handle: element.querySelector('[data-drag]') ?? element, element, pointerId: carried.pointerId,
      startX: carried.x, startY: carried.y, x: carried.x, y: carried.y, offsetX: carried.offsetX, offsetY: carried.offsetY,
      size: carried.size, ghost: carried.ghost, batch: carried.batch ?? [], original, index: original.indexOf(element),
      active: true, travelled: true, carried: own ? null : carried, listBody: element.querySelector('.list-body'),
      hover: createCategoryHover(openCategory) };
    // After the last list, or before whatever an empty board shows.
    // A phone's list tabs end with Add list.
    drag.afterLast = original.length ? original.at(-1).nextElementSibling
      : listTabs ? board.querySelector(':scope>[data-action="list.add"]') : board.firstElementChild;
    // A card from another category takes no room until the pointer comes down to the board.
    if (!own) {
      place(element, drag.afterLast);
      element.classList.add('list-gap-closed');
    }
    element.classList.add(placeholder);
    // Lists of this board that travel with the drag leave it again, so the rest close up.
    const before = positions();
    drag.followers = (carried.followers ?? []).map(follower => {
      const item = original.find(el => el.dataset[idKey] === follower.id) ?? null;
      item?.classList.add('list-batch-lifted');
      return { ...follower, item };
    });
    flip(before);
    input.track(drag);
    document.body.classList.add('is-dragging');
    board.classList.add('drag-active');
    move();
    drag.raf = requestAnimationFrame(frame);
    return true;
  }
  // A list carried in from another category lands where its card was, and the stack lands beside it.
  function finishCarried(previous, cancelled) {
    const index = previous.dropFirst ? 0 : items().indexOf(previous.element);
    previous.element.remove();
    document.body.classList.remove('is-dragging');
    board.classList.remove('drag-active');
    onFinish();
    const landed = !cancelled && onCarriedDrop(previous.carried, index);
    if (!landed) {
      dropFollowers({ followers: previous.followers.filter(follower => follower.item) });
      fadeGhosts(previous);
      announce(`${kind} move cancelled. Order unchanged.`);
      return;
    }
    const { element, batch = [] } = listTabs ? { element: landed.tab, batch: landed.batchTabs } : landed;
    if (!element) return fadeGhosts(previous);
    const cards = [element, ...batch.filter(Boolean)];
    for (const card of cards) card.classList.add(placeholder);
    let remaining = cards.length;
    const settle = () => {
      if (--remaining > 0) return;
      for (const card of cards) card.classList.remove(placeholder);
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
  function up(event) {
    if (carries && drag.active) {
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
    if ((tabs || listTabs || vertical) && drag.active) {
      const rect = board.getBoundingClientRect();
      const { clientX: x, clientY: y } = event;
      if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return finish(true);
      drag.x = x;
      drag.y = y;
      preview();
    }
    finish();
  }
  function moveKeyboard(key) {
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
    onPreview(drag.element.dataset[idKey], to);
    announce(`Position ${to + 1} of ${list.length}. Enter to place; Escape to cancel.`);
  }
  // The mouse over a list's header draws a line around the list, which needs to know where its cards end.
  if (lists) board.addEventListener('pointerover', event => {
    const list = event.pointerType === 'mouse' && event.target.closest?.('.list-head')?.closest(itemSelector);
    if (list) frameListGhost(list);
  });
  // List tabs already use Shift+Space to open the reorder dialog.
  if (!listTabs) board.addEventListener('keydown', event => {
    const handle = event.target.closest(handleSelector);
    const lift = tabs ? event.shiftKey && event.key === ' ' : event.key === ' ' || event.key === 'Enter';
    if (!lift || event.repeat || !handle || handle.disabled || drag || !canStart()) return;
    event.preventDefault();
    const element = handle.closest(itemSelector);
    if (!element) return;
    const rect = dragRect(element);
    const original = items();
    drag = { handle, element, keyboard: true, startX: rect.left + 20, startY: rect.top + 20, original, index: original.indexOf(element) };
    input.track(drag);
    begin();
  });
  board.addEventListener('pointerdown', event => {
    if (event.button !== 0 || event.isPrimary === false || drag || !canStart()) return;
    if (listTabs && event.pointerType === 'pen') return;
    if (type === 'list' && event.target.closest('[data-action]')) return;
    const directHandle = event.target.closest(handleSelector);
    const handle = directHandle
      || (managedList ? event.target.closest(itemSelector)?.querySelector(handleSelector) : null)
      || (type === 'list' ? event.target.closest('.list-head')?.querySelector('[data-drag]') : null);
    if (!handle || handle.disabled) return;
    const original = items();
    if (listTabs && original.length < 2) return;
    const element = handle.closest(itemSelector);
    // A subtask line still being typed has no place in the order yet.
    if (!element) return;
    // A subtask's handle leaves the focus in the field being typed in, so the phone's keyboard stays up.
    // Its pointerdown is kept from moving the focus to the handle, as a tap on it would.
    if (subtask && typing()) event.preventDefault();
    else handle.focus({ preventScroll: true });
    const touch = event.pointerType === 'touch' && (tabs || listTabs || (managedList && !directHandle)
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
