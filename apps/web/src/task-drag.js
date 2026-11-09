import { attachDragInput, createDragGhost, settleDragGhost } from './drag-input.js';
import { phrases as p } from './text.js';

// Task moves stay in the DOM until drop; cancellation never changes saved state.
export function attachTaskDrag({ board, onDrop, announce, reducedMotion, pulse, canStart = () => true, onStart = () => {} }) {
  let drag = null;
  let settlePrevious;
  const input = attachDragInput(board, {
    begin, move, up, finish, moveKeyboard, touch: true,
    arrowKeys: ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'],
  });
  const columns = () => [...board.querySelectorAll(':scope > .column')];
  const tasks = list => [...list.querySelectorAll(':scope > [data-task]')];
  const listFor = (column, completed = drag?.completed) => column.querySelector(completed ? '.completed-task-list' : '.task-list');
  const columnFor = element => element.closest('.column');
  function updateCompletedCounts() {
    for (const column of columns()) {
      const list = listFor(column, true);
      list.parentElement.querySelector('.completed-label').textContent = p.completed(tasks(list).length);
    }
  }
  function layoutRect(element) {
    const rect = element.getBoundingClientRect();
    const column = columnFor(element);
    // offsetTop ignores the temporary FLIP transform of a moving neighbor.
    return { left: rect.left, top: column.getBoundingClientRect().top + column.clientTop + element.offsetTop };
  }
  function positions() {
    return new Map(columns().flatMap(column => {
      const list = listFor(column);
      return drag.completed && !list.parentElement.open ? [] : tasks(list);
    }).map(element => [element, layoutRect(element)]));
  }
  function flip(before) {
    if (reducedMotion()) return;
    for (const [element, old] of before) {
      if (element === drag.element || (drag.completed && !element.parentElement.parentElement.open)) continue;
      const now = layoutRect(element);
      const dx = old.left - now.left, dy = old.top - now.top;
      if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
        element.getAnimations().forEach(animation => animation.cancel());
        element.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0,0)' }], { duration: 160, easing: 'cubic-bezier(.2,.8,.2,1)' });
      }
    }
  }
  function highlight(column) {
    for (const candidate of columns()) candidate.classList.toggle('task-drop-target', candidate === column);
  }
  function location() {
    const column = columnFor(drag.element);
    return { column, index: tasks(listFor(column)).indexOf(drag.element) };
  }
  function place(column, index) {
    const list = listFor(column);
    const previous = location();
    let before, closeAfter;
    if (drag.completed && previous.column !== column) {
      before = positions();
      closeAfter = drag.revealed;
      const section = list.parentElement;
      drag.revealed = section.open ? null : section;
      section.open = true;
    }
    const others = tasks(list).filter(element => element !== drag.element);
    if (typeof index === 'function') index = index(others);
    index = Math.max(0, Math.min(others.length, index));
    const next = others[index] ?? null;
    highlight(column);
    if (previous.column === column && previous.index === index) return;
    before ??= positions();
    list.insertBefore(drag.element, next);
    if (closeAfter) closeAfter.open = false;
    if (drag.completed) updateCompletedCounts();
    flip(before);
    if (drag.keyboard) drag.element.focus({ preventScroll: true });
    const name = column.querySelector('h2').textContent;
    announce(`${name}, position ${index + 1} of ${others.length + 1}. Enter to place; Escape to cancel.`);
  }
  function preview() {
    const rect = board.getBoundingClientRect();
    const target = drag.y >= rect.top && drag.y <= rect.bottom && columns().find(column => {
      const box = column.getBoundingClientRect();
      return drag.x >= box.left - 9 && drag.x <= box.right + 9 && drag.x >= rect.left && drag.x <= rect.right;
    });
    drag.valid = Boolean(target);
    if (!target) { highlight(null); return; }
    place(target, others => {
      const index = others.findIndex(element => drag.y < layoutRect(element).top + element.offsetHeight / 2);
      return index < 0 ? others.length : index;
    });
  }
  function follow() {
    drag.ghost.style.transform = `translate3d(${drag.x - drag.offsetX}px, ${drag.y - drag.offsetY}px, 0) rotate(1deg)`;
  }
  function frame(time) {
    if (!drag?.active || drag.keyboard) return;
    const rect = board.getBoundingClientRect();
    const delta = Math.min(32, time - (drag.time ?? time));
    drag.time = time;
    const speed = (value, start, end, margin) => value < start + margin ? -Math.min(1, (start + margin - value) / margin) : value > end - margin ? Math.min(1, (value - end + margin) / margin) : 0;
    if (drag.x >= rect.left && drag.x <= rect.right && drag.y >= rect.top && drag.y <= rect.bottom) {
      const oldX = board.scrollLeft, oldY = board.scrollTop;
      board.scrollLeft += speed(drag.x, rect.left, rect.right, 65) * delta * .75;
      board.scrollTop += speed(drag.y, rect.top, rect.bottom, 60) * delta * .75;
      if (oldX !== board.scrollLeft || oldY !== board.scrollTop) preview();
    }
    drag.raf = requestAnimationFrame(frame);
  }
  function begin() {
    settlePrevious?.();
    onStart();
    drag.active = true;
    drag.element.focus({ preventScroll: true });
    const rect = drag.element.getBoundingClientRect();
    drag.offsetX = drag.startX - rect.left;
    drag.offsetY = drag.startY - rect.top;
    drag.ghost = createDragGhost(drag.element, document.body, rect, 'task-drag-ghost');
    drag.ghost.removeAttribute('data-task');
    follow();
    drag.element.classList.add('task-drop-placeholder');
    document.body.classList.add('is-dragging');
    board.classList.add('drag-active');
    highlight(columnFor(drag.element));
    announce('Task picked up. Move up or down to reorder, or left or right to another column. Enter to place; Escape cancels.');
    if (!drag.keyboard) drag.raf = requestAnimationFrame(frame);
  }
  function move() {
    follow();
    preview();
  }
  function finish(cancelled = false) {
    if (!drag) return;
    const previous = drag;
    const destination = previous.active ? location() : null;
    drag = null;
    input.release();
    if (!previous.active) return;
    if (cancelled) {
      previous.source.insertBefore(previous.element, previous.next);
      if (previous.revealed) previous.revealed.open = false;
      announce('Task move cancelled. Position unchanged.');
    } else {
      previous.element.dataset.columnId = destination.column.dataset.column;
      if (previous.completed && !tasks(previous.source).length) previous.source.parentElement.open = false;
    }
    if (previous.completed) updateCompletedCounts();
    highlight(null);
    document.body.classList.remove('is-dragging');
    board.classList.remove('drag-active');
    const rect = previous.element.getBoundingClientRect();
    const settle = () => {
      if (settlePrevious !== settle) return;
      settlePrevious = null;
      previous.ghost.remove();
      previous.element.classList.remove('task-drop-placeholder');
      if (previous.element.isConnected && (document.activeElement === document.body || document.activeElement === previous.element)) previous.element.focus({ preventScroll: true });
    };
    settlePrevious = settle;
    settleDragGhost(previous.ghost, rect, reducedMotion, settle);
    if (!cancelled) {
      onDrop(previous.element.dataset.task, previous.columnId, destination.column.dataset.column, destination.index);
      pulse(12);
    }
  }
  function up(event) {
    if (drag.active && Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
      drag.x = event.clientX; drag.y = event.clientY; preview();
    }
    finish(Boolean(drag.active && !drag.valid));
  }
  function moveKeyboard(key) {
    const { column, index } = location();
    if (key === 'ArrowUp' || key === 'ArrowDown') place(column, index + (key === 'ArrowDown' ? 1 : -1));
    else {
      const all = columns();
      const next = all[all.indexOf(column) + (key === 'ArrowRight' ? 1 : -1)];
      if (next) {
        const list = listFor(next);
        place(next, drag.completed && !list.parentElement.open ? tasks(list).length : index);
      }
    }
    drag.element.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    const rect = drag.element.getBoundingClientRect();
    drag.x = rect.left + drag.offsetX; drag.y = rect.top + drag.offsetY;
    follow();
  }
  function prepare(element, extra) {
    const source = element.parentElement;
    drag = { element, source, next: element.nextElementSibling, columnId: element.dataset.columnId, completed: element.classList.contains('completed'), ...extra };
    input.track(drag);
  }
  board.addEventListener('pointerdown', event => {
    if (event.button !== 0 || event.isPrimary === false || drag || !canStart()) return;
    const element = event.target.closest('[data-task]');
    if (!element || event.target.closest('a, button:not(.task-field-edit), input, label, textarea, select')) return;
    if (element.querySelector('.task-inline-input')) { announce('Finish editing this task before moving it.'); return; }
    const touch = event.pointerType === 'touch';
    prepare(element, { touch, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY });
  });
  board.addEventListener('keydown', event => {
    const element = event.target.closest('[data-task]');
    if ((event.key !== ' ' && event.key !== 'Enter') || event.repeat || event.target !== element || drag || !canStart()) return;
    if (element.querySelector('.task-inline-input')) { announce('Finish editing this task before moving it.'); return; }
    event.preventDefault();
    const rect = element.getBoundingClientRect();
    prepare(element, { keyboard: true, startX: rect.left + 20, startY: rect.top + 20, x: rect.left + 20, y: rect.top + 20 });
    begin();
  });
  board.addEventListener('dragstart', event => { if (drag) event.preventDefault(); });
  return {
    cancel: () => finish(true),
    isDragging: () => Boolean(drag?.active),
    isTracking: () => drag !== null,
  };
}
