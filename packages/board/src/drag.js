import { attachDragInput, createDragGhost, liftedDragTransform, removeDragGhost, settleDragGhost } from './drag-input.js';
import { isAndroid } from './platform.js';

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
  board, onDrop, categoryStrip, onCategoryDrop, announce, reducedMotion, pulse,
  canStart = () => true, onStart = () => {}, onPreview = () => {}, onFinish = () => {}, ghostHost = document.body,
}, type) {
  let drag = null;
  let settlePrevious = null;
  const shifts = new WeakMap();
  const tabs = type === 'tab';
  const listTabs = type === 'list-tab';
  const lists = type === 'list';
  const category = type === 'category';
  const managedList = type === 'managed-list';
  const vertical = category || managedList;
  const idKey = managedList ? 'managedList' : vertical ? 'managedCategory' : tabs ? 'category' : listTabs ? 'id' : 'list';
  const itemSelector = managedList ? '[data-managed-list]' : vertical ? '[data-managed-category]'
    : tabs ? '.category-tab:not([hidden])' : listTabs ? '.list-tab' : '.list';
  const kind = category ? 'Category' : tabs ? 'Tab' : 'List';
  const placeholder = category ? 'category-drop-placeholder' : 'drop-placeholder';
  const ghostClass = lists ? 'list-drag-ghost' : vertical ? 'category-drag-ghost' : '';
  // Names the <body> class that styles use while this kind of ghost exists.
  const ghostMarker = lists ? 'list-drag-ghost' : tabs ? 'category-tab-drag-ghost' : category ? 'category-drag-ghost'
    : managedList ? 'list-reorder-drag-ghost' : '';
  const liftOffset = tabs ? 5 : 0;
  const previousKey = vertical ? 'ArrowUp' : 'ArrowLeft';
  const nextKey = vertical ? 'ArrowDown' : 'ArrowRight';
  const handleSelector = tabs || listTabs ? itemSelector : '[data-drag]';
  const input = attachDragInput(board, {
    begin, move, up, finish, arrowKeys: [previousKey, nextKey], moveKeyboard, touch: tabs || lists || managedList,
  });
  const items = () => [...board.querySelectorAll(`:scope > ${itemSelector}`)];
  const positions = (excluded = drag?.element) => new Map(
    items().filter(el => el !== excluded).map(el => [el, el.getBoundingClientRect()]),
  );
  const dragRect = el => (tabs ? el.firstElementChild : el).getBoundingClientRect();
  function categoryTargetAt(x, y) {
    const tab = document.elementFromPoint(x, y)?.closest('.category-tab[aria-selected="false"]');
    return tab && categoryStrip.contains(tab) ? tab : null;
  }
  function flip(before) {
    if (reducedMotion()) return;
    for (const [el, old] of before) {
      shifts.get(el)?.cancel();
      const now = el.getBoundingClientRect();
      const distance = vertical ? old.top - now.top : old.left - now.left;
      if (Math.abs(distance) > 1) {
        shifts.set(el, el.animate([{ transform: `translate${vertical ? 'Y' : 'X'}(${distance}px)` }, { transform: 'none' }], { duration: 190, easing: 'cubic-bezier(.2,.8,.2,1)' }));
      }
    }
  }
  function preview() {
    if (!drag?.active) return;
    const rect = board.getBoundingClientRect();
    const gapClosed = categoryStrip && drag.element.classList.contains('list-gap-closed');
    if (categoryStrip) {
      const aboveBoard = drag.y < rect.top;
      const target = aboveBoard ? categoryTargetAt(drag.x, drag.y) : null;
      if (target !== drag.categoryTarget) {
        drag.categoryTarget?.classList.remove('list-drop-target');
        target?.classList.add('list-drop-target');
        drag.categoryTarget = target;
      }
      if (aboveBoard) {
        if (target && !gapClosed) {
          const before = positions();
          drag.element.classList.add('list-gap-closed');
          flip(before);
          pulse('slot');
        }
        return;
      }
    }
    const others = items().filter(el => el !== drag.element);
    const center = listTabs ? drag.x : (vertical ? drag.y - drag.offsetY : drag.x - drag.offsetX) + drag.size / 2;
    const origin = vertical ? rect.top - board.scrollTop
      : rect.left - (tabs || listTabs ? 0 : board.offsetLeft) - board.scrollLeft;
    const next = others.find(el => {
      const middle = vertical ? el.offsetTop + el.offsetHeight / 2 : el.offsetLeft + el.offsetWidth / 2;
      return center < origin + middle;
    }) || drag.afterLast;
    const sameSlot = drag.element.nextElementSibling === next;
    if (sameSlot && !gapClosed) return;
    const before = positions();
    if (!sameSlot) board.insertBefore(drag.element, next);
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
    const scroller = categoryStrip && drag.y < boardRect.top ? categoryStrip : board;
    const rect = scroller === board ? boardRect : scroller.getBoundingClientRect();
    const delta = Math.min(32, time - (drag.time || time));
    drag.time = time;
    const start = vertical ? rect.top : rect.left;
    const end = vertical ? rect.bottom : rect.right;
    const point = vertical ? drag.y : drag.x;
    const edge = vertical ? Math.min(48, rect.height / 3) : 70;
    let speed = 0;
    if (point < start + edge) speed = -Math.min(1, (start + edge - point) / edge);
    else if (point > end - edge) speed = Math.min(1, (point - end + edge) / edge);
    const overScroller = listTabs ? drag.y >= rect.top && drag.y <= rect.bottom
      : scroller === board || (drag.x >= rect.left && drag.x <= rect.right && drag.y >= rect.top && drag.y <= rect.bottom);
    if (speed && overScroller) {
      scroller[vertical ? 'scrollTop' : 'scrollLeft'] += speed * delta * .75;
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
    drag.size = vertical ? rect.height : rect.width;
    drag.offsetX = drag.startX - rect.left;
    drag.offsetY = drag.startY - rect.top;
    drag.ghost = createDragGhost(drag.element, ghostHost, rect, ghostClass, true, ghostMarker);
    if (drag.touch) pulse('pickup');
    if (type === 'list') {
      drag.listBody = drag.element.querySelector('.list-body');
      drag.scrollTop = drag.listBody.scrollTop;
      drag.ghost.querySelector('.list-body').scrollTop = drag.scrollTop;
    }
    positionGhost(rect.left, rect.top - liftOffset);
    drag.element.classList.add(placeholder);
    document.body.classList.add('is-dragging');
    board.classList.add('drag-active');
    onPreview(drag.element.dataset[idKey], drag.index);
    announce(`${kind} picked up. Move ${vertical ? 'up or down' : 'horizontally'}; Escape cancels.`);
    if (!drag.keyboard) drag.raf = requestAnimationFrame(frame);
  }
  function positionGhost(left, top) {
    const { ghost, offsetX, offsetY } = drag;
    ghost.style.transform = lists
      ? liftedDragTransform(left, top, offsetX, offsetY)
      : `translate3d(${left}px, ${top}px, 0)`;
  }
  function move() {
    preview();
    const { x, y, offsetX, offsetY, ghost } = drag;
    const left = x - offsetX;
    const top = y - offsetY;
    if (category) {
      const bounds = board.getBoundingClientRect();
      const alignedTop = Math.max(bounds.top, Math.min(top, bounds.bottom - drag.size));
      ghost.style.transform = `translate3d(${drag.startX - offsetX}px, ${alignedTop}px, 0)`;
      return;
    }
    const strip = categoryStrip?.getBoundingClientRect();
    if (strip) {
      const overStrip = x >= strip.left && x <= strip.right && y >= strip.top && y <= strip.bottom;
      const progress = 'var(--list-preview-progress)';
      const compactScale = .72;
      const maxLeft = document.documentElement.clientWidth - drag.size * compactScale - 8;
      const compactLeft = Math.max(8, Math.min(x - offsetX * compactScale, maxLeft));
      const lift = 'var(--drag-lift-scale)';
      const liftedLeft = `(${left}px + ${offsetX}px * (1 - ${lift}))`;
      const previewLeft = `calc(${liftedLeft} * (1 - ${progress}) + ${compactLeft}px * ${progress})`;
      // Leave a small gap below the visible tab pill while hovering a drop target.
      const minTop = drag.categoryTarget
        ? drag.categoryTarget.firstElementChild.getBoundingClientRect().bottom + 4
        : strip.bottom;
      const previewTop = `max(${minTop}px, ${top}px + ${offsetY}px * (1 - ${lift}))`;
      const scale = `calc(${lift} * (1 - ${progress}) + ${compactScale} * ${progress})`;
      ghost.style.setProperty('--list-preview-progress', overStrip ? '1' : '0');
      ghost.style.transform = `translate3d(${previewLeft}, ${previewTop}, 0) scale(${scale})`;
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
  function restoreOrder({ element, original, afterLast, listBody, scrollTop }) {
    // Preview only moves the dragged item. Leave the other lists mounted.
    board.insertBefore(element, original[original.indexOf(element) + 1] ?? afterLast);
    element.classList.remove('list-gap-closed');
    if (listBody) listBody.scrollTop = scrollTop;
  }
  function finish(cancelled = false, categoryTarget = null) {
    if (!drag) return;
    const previous = drag;
    drag = null;
    input.release();
    if (!previous.active) return;
    const index = items().indexOf(previous.element);
    previous.categoryTarget?.classList.remove('list-drop-target');
    document.body.classList.remove('is-dragging');
    board.classList.remove('drag-active');
    if (categoryTarget) {
      const arrival = flyIntoCategory(previous.ghost, categoryTarget);
      onCategoryDrop(previous.element.dataset[idKey], categoryTarget.dataset.category, arrival);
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
      // The haptic and the drop sound play as the item lands, not when the finger lifts.
      if (landed && placed) pulse('confirm', 'drop');
      if (previous.handle.isConnected && (document.activeElement === document.body || document.activeElement === previous.handle)) previous.handle.focus({ preventScroll: true });
    };
    settlePrevious = settle;
    if (category) previous.element.classList.add('drop-settling');
    if (lists) board.addEventListener('scroll', alignWithBoard, { passive: true });
    // Give the title time to paint at full size before revealing the live list.
    const hold = lists ? 32 : 0;
    settleDragGhost(previous.ghost, destination, reducedMotion, () => settle(true), undefined, hold);
    if (cancelled) announce(`${kind} move cancelled. Order unchanged.`);
    else if (!inPlace && !rejected) onDrop(previous.element.dataset[idKey], index);
    if (vertical && previous.keyboard) previous.handle.focus();
    else if (reducedMotion()) previous.handle.focus({ preventScroll: true });
  }
  function up(event) {
    if (categoryStrip && drag.active) {
      const { clientX: x, clientY: y } = event;
      if (y < board.getBoundingClientRect().top) {
        const target = categoryTargetAt(x, y);
        return finish(!target, target);
      }
      if (Number.isFinite(x) && Number.isFinite(y)) {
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
    const list = items(); const from = list.indexOf(drag.element);
    const to = Math.max(0, Math.min(list.length - 1, from + (key === nextKey ? 1 : -1)));
    if (to === from) return;
    const before = positions();
    if (to < from) board.insertBefore(drag.element, list[to]);
    else board.insertBefore(drag.element, list[to].nextElementSibling);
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
  // List tabs already use Shift+Space to open the reorder dialog.
  if (!listTabs) board.addEventListener('keydown', event => {
    const handle = event.target.closest(handleSelector);
    const lift = tabs ? event.shiftKey && event.key === ' ' : event.key === ' ' || event.key === 'Enter';
    if (!lift || event.repeat || !handle || handle.disabled || drag || !canStart()) return;
    event.preventDefault();
    const element = handle.closest(itemSelector);
    const rect = dragRect(element);
    const original = items();
    drag = { handle, element, keyboard: true, startX: rect.left + 20, startY: rect.top + 20, original, index: original.indexOf(element) };
    input.track(drag);
    begin();
  });
  board.addEventListener('pointerdown', event => {
    if (event.button !== 0 || event.isPrimary === false || drag || !canStart()) return;
    if (listTabs && event.pointerType !== 'mouse') return;
    if (type === 'list' && event.target.closest('[data-action]')) return;
    const directHandle = event.target.closest(handleSelector);
    const handle = directHandle
      || (managedList ? event.target.closest(itemSelector)?.querySelector(handleSelector) : null)
      || (type === 'list' ? event.target.closest('.list-head')?.querySelector('[data-drag]') : null);
    if (!handle || handle.disabled) return;
    const original = items();
    if (listTabs && original.length < 2) return;
    const element = handle.closest(itemSelector);
    handle.focus({ preventScroll: true });
    const touch = event.pointerType === 'touch' && (tabs || (managedList && !directHandle)
      || (lists && (isAndroid || matchMedia('(max-width:720px), (pointer:coarse)').matches)));
    drag = { handle, element, touch, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY, original, index: original.indexOf(element) };
    input.track(drag);
  });
  return {
    cancel: () => finish(true),
    isDragging: () => Boolean(drag?.active),
    isTracking: () => drag !== null,
  };
}
