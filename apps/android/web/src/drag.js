import { attachDragInput, createDragGhost, settleDragGhost } from './drag-input.js';

export function attachColumnDrag(options) {
  return attachListDrag(options, 'column');
}

export function attachTabDrag({ tabs, ...options }) {
  return attachListDrag({ ...options, board: tabs }, 'tab');
}

export function attachCategoryDrag({ list, dialog, ...options }) {
  return attachListDrag({ ...options, board: list, ghostHost: dialog }, 'category');
}

// The preview order stays in the DOM until a successful drop.
function attachListDrag({ board, onDrop, announce, reducedMotion, pulse, canStart = () => true, onStart = () => {}, ghostHost = document.body }, type) {
  let drag = null;
  let settlePrevious = null;
  const tabs = type === 'tab';
  const vertical = type === 'category';
  const itemSelector = vertical ? '[data-managed-category]' : tabs ? '.category-tab' : '.column';
  const idKey = vertical ? 'managedCategory' : tabs ? 'category' : 'column';
  const kind = vertical ? 'Category' : tabs ? 'Tab' : 'Column';
  const placeholder = vertical ? 'category-drop-placeholder' : tabs ? 'tab-drop-placeholder' : 'drop-placeholder';
  const previousKey = vertical ? 'ArrowUp' : 'ArrowLeft';
  const nextKey = vertical ? 'ArrowDown' : 'ArrowRight';
  const handleSelector = tabs ? itemSelector : '[data-drag]';
  const input = attachDragInput(board, { begin, move, up, finish, arrowKeys: [previousKey, nextKey], moveKeyboard, touch: tabs });
  const items = () => [...board.querySelectorAll(`:scope > ${itemSelector}`)];
  const end = () => type === 'column' ? board.querySelector('.add-column-tile') : null;
  const dragRect = el => (tabs ? el.firstElementChild : el).getBoundingClientRect();
  function flip(before) {
    if (reducedMotion()) return;
    for (const el of items()) {
      if (el === drag?.element) continue;
      const old = before.get(el.dataset[idKey]);
      if (!old) continue;
      const now = el.getBoundingClientRect();
      const distance = vertical ? old.top - now.top : old.left - now.left;
      if (Math.abs(distance) > 1) {
        el.getAnimations().forEach(a => a.cancel());
        el.animate([{ transform: `translate${vertical ? 'Y' : 'X'}(${distance}px)` }, { transform: 'none' }], { duration: 190, easing: 'cubic-bezier(.2,.8,.2,1)' });
      }
    }
  }
  function preview() {
    if (!drag?.active) return;
    const others = items().filter(el => el !== drag.element);
    const rect = board.getBoundingClientRect();
    const center = (vertical ? drag.y - drag.offsetY : drag.x - drag.offsetX) + drag.size / 2;
    const origin = vertical ? rect.top - board.scrollTop : rect.left - (tabs ? 0 : board.offsetLeft) - board.scrollLeft;
    const next = others.find(el => {
      const middle = vertical ? el.offsetTop + el.offsetHeight / 2 : el.offsetLeft + el.offsetWidth / 2;
      return center < origin + middle;
    }) || end();
    if (drag.element.nextElementSibling === next) return;
    const before = new Map(items().map(el => [el.dataset[idKey], el.getBoundingClientRect()]));
    board.insertBefore(drag.element, next);
    flip(before);
    const i = items().indexOf(drag.element);
    if (i !== drag.index) { drag.index = i; announce(`Position ${i + 1} of ${drag.original.length}. Release to place; Escape to cancel.`); }
  }
  function frame(time) {
    if (!drag?.active) return;
    if (drag.keyboard) return;
    const rect = board.getBoundingClientRect();
    const delta = Math.min(32, time - (drag.time || time));
    drag.time = time;
    const start = vertical ? rect.top : rect.left;
    const end = vertical ? rect.bottom : rect.right;
    const point = vertical ? drag.y : drag.x;
    const edge = vertical ? Math.min(48, rect.height / 3) : 70;
    let speed = 0;
    if (point < start + edge) speed = -Math.min(1, (start + edge - point) / edge);
    else if (point > end - edge) speed = Math.min(1, (point - end + edge) / edge);
    if (speed) {
      board[vertical ? 'scrollTop' : 'scrollLeft'] += speed * delta * .75;
      preview();
    }
    drag.raf = requestAnimationFrame(frame);
  }
  function begin() {
    settlePrevious?.();
    onStart();
    const rect = dragRect(drag.element);
    drag.active = true;
    drag.size = vertical ? rect.height : rect.width;
    drag.offsetX = drag.startX - rect.left;
    drag.offsetY = drag.startY - rect.top;
    drag.ghost = createDragGhost(drag.element, ghostHost, rect, vertical ? 'category-drag-ghost' : '', tabs || vertical);
    drag.ghost.style.transform = `translate3d(${rect.left}px, ${rect.top - 5}px, 0) rotate(1deg)`;
    drag.element.classList.add(placeholder);
    document.body.classList.add('is-dragging');
    board.classList.add('drag-active');
    announce(`${kind} picked up. Move ${vertical ? 'up or down' : 'horizontally'}; Escape cancels.`);
    if (!drag.keyboard) drag.raf = requestAnimationFrame(frame);
  }
  function move() {
    drag.ghost.style.transform = `translate3d(${drag.x - drag.offsetX}px, ${drag.y - drag.offsetY}px, 0) rotate(1deg)`;
    preview();
  }
  function finish(cancelled = false) {
    if (!drag) return;
    const previous = drag;
    drag = null;
    input.release();
    if (!previous.active) return;
    const index = items().indexOf(previous.element);
    if (cancelled) {
      const before = new Map(items().map(el => [el.dataset[idKey], el.getBoundingClientRect()]));
      const after = end();
      previous.original.forEach(el => board.insertBefore(el, after));
      flip(before);
    }
    const destination = dragRect(previous.element);
    const settle = () => {
      if (settlePrevious !== settle) return;
      settlePrevious = null;
      previous.ghost.remove();
      previous.element.classList.remove(placeholder, 'column-drop-settling');
      if (previous.handle.isConnected && (document.activeElement === document.body || document.activeElement === previous.handle)) previous.handle.focus({ preventScroll: true });
    };
    settlePrevious = settle;
    // Keep the item hidden until its floating preview settles.
    if (type === 'column') previous.element.classList.add('column-drop-settling');
    settleDragGhost(previous.ghost, destination, reducedMotion, settle);
    document.body.classList.remove('is-dragging');
    board.classList.remove('drag-active');
    if (cancelled) announce(`${kind} move cancelled. Order unchanged.`);
    else { onDrop(previous.element.dataset[idKey], index); pulse(12); }
    if (vertical && previous.keyboard) previous.handle.focus();
    else if (reducedMotion()) previous.handle.focus({ preventScroll: true });
  }
  function up(event) {
    if ((tabs || vertical) && drag.active) {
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
    const before = new Map(list.map(el => [el.dataset[idKey], el.getBoundingClientRect()]));
    if (to < from) board.insertBefore(drag.element, list[to]);
    else board.insertBefore(drag.element, list[to].nextElementSibling);
    flip(before);
    drag.element.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    const rect = dragRect(drag.element);
    drag.ghost.style.transform = `translate3d(${rect.left}px, ${rect.top - 5}px, 0) rotate(1deg)`;
    drag.index = to;
    announce(`Position ${to + 1} of ${list.length}. Enter to place; Escape to cancel.`);
  }
  board.addEventListener('keydown', event => {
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
    const handle = event.target.closest(handleSelector)
      || (type === 'column' ? event.target.closest('.column-head')?.querySelector('[data-drag]') : null);
    if (!handle || handle.disabled || (type === 'column' && event.target.closest('[data-action]'))) return;
    const element = handle.closest(itemSelector);
    handle.focus({ preventScroll: true });
    const original = items();
    const touch = tabs && event.pointerType === 'touch';
    drag = { handle, element, touch, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY, original, index: original.indexOf(element) };
    input.track(drag);
  });
  return {
    cancel: () => finish(true),
    isDragging: () => Boolean(drag?.active),
    isTracking: () => drag !== null,
  };
}
