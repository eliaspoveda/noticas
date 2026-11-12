import { attachDragInput, createDragGhost, settleDragGhost } from './drag-input.js';
import { icon } from './icons.js';
import { phrases as p } from './text.js';

const INDENT_DISTANCE = 20;

// Task moves stay in the DOM until drop; cancellation never changes saved state.
export function attachTaskDrag({ board, onDrop, announce, reducedMotion, pulse, getChildIds = () => [], canStart = () => true, onStart = () => {} }) {
  let drag = null;
  let settlePrevious;
  const input = attachDragInput(board, {
    begin, move, up, finish, moveKeyboard, touch: true,
    arrowKeys: ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'],
  });
  const lists = () => [...board.querySelectorAll(':scope > .list')];
  const tasks = taskGroup => [...taskGroup.querySelectorAll(':scope > [data-task]')].filter(element => !element.hidden);
  const peers = taskGroup => tasks(taskGroup).filter(element => element !== drag.element);
  const taskGroupFor = (list, completed) => list.querySelector(completed ? '.completed-task-list' : '.task-list');
  const listFor = element => element.closest('.list');
  const scrollerFor = list => list.querySelector('.list-body');
  const listAt = x => lists().find(list => {
    const box = list.getBoundingClientRect();
    return x >= box.left - 9 && x <= box.right + 9;
  });
  function updateCompletedCounts() {
    for (const list of lists()) {
      const taskGroup = taskGroupFor(list, true);
      taskGroup.parentElement.querySelector('.completed-label').textContent = p.completed(tasks(taskGroup).length);
    }
  }
  function layoutRect(element) {
    const rect = element.getBoundingClientRect();
    const list = listFor(element);
    // offsetTop ignores the temporary FLIP transform of a moving neighbor.
    return { left: rect.left, top: list.getBoundingClientRect().top + list.clientTop + element.offsetTop - scrollerFor(list).scrollTop };
  }
  function positions() {
    return new Map(lists().flatMap(list => {
      const completed = taskGroupFor(list, true);
      return [...tasks(taskGroupFor(list, false)), ...(completed.parentElement.open ? tasks(completed) : [])];
    }).map(element => [element, layoutRect(element)]));
  }
  function flip(before) {
    if (reducedMotion()) return;
    for (const [element, old] of before) {
      if (element === drag.element || element.closest('.completed-section:not([open])')) continue;
      const now = layoutRect(element);
      const dx = old.left - now.left, dy = old.top - now.top;
      if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
        element.getAnimations().forEach(animation => animation.cancel());
        element.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0,0)' }], { duration: 160, easing: 'cubic-bezier(.2,.8,.2,1)' });
      }
    }
  }
  function location() {
    const list = listFor(drag.element);
    const taskGroup = drag.element.parentElement;
    return { list, taskGroup, completed: taskGroup === taskGroupFor(list, true), index: tasks(taskGroup).indexOf(drag.element) };
  }
  function movePlaceholder(element, destination, next) {
    const source = element.parentElement;
    const heights = new Map();
    if (source !== destination && !reducedMotion()) {
      for (const taskGroup of [source, destination]) {
        if (!taskGroup.matches('.task-list') || taskGroup.childElementCount !== (taskGroup === source ? 1 : 0)) continue;
        const completed = taskGroupFor(taskGroup.parentElement, true).parentElement.getBoundingClientRect();
        if (completed.bottom > completed.top) continue;
        heights.set(taskGroup, taskGroup.offsetHeight);
        taskGroup.getAnimations().forEach(animation => animation.cancel());
      }
    }
    destination.insertBefore(element, next);
    for (const [taskGroup, height] of heights) {
      const targetHeight = taskGroup.offsetHeight;
      if (height === targetHeight) continue;
      taskGroup.animate([
        { height: `${height}px`, overflow: 'clip' },
        { height: `${targetHeight}px`, overflow: 'clip' },
      ], { duration: 160, easing: 'cubic-bezier(.2,.8,.2,1)' });
    }
  }
  function sizeGhostToHighlight({ element, ghost, highlight }, rect = highlight.getBoundingClientRect()) {
    ghost.style.width = `${rect.width}px`;
    ghost.style.height = `${rect.height}px`;
    ghost.style.setProperty('--task-highlight-block-padding', `${-highlight.offsetTop}px`);
    if (element.dataset.parentTask) ghost.dataset.parentTask = element.dataset.parentTask;
    else delete ghost.dataset.parentTask;
    return rect;
  }
  function place(list, completed, index, indent = 0, direction = 1) {
    const taskGroup = taskGroupFor(list, completed);
    const previous = location();
    const others = peers(taskGroup);
    index = Math.max(0, Math.min(others.length, index));
    // A parent moves as a group. Skip slots between another parent and its children.
    while (drag.children.length && index > 0 && others[index]?.dataset.parentTask) index += direction;
    const above = others[index - 1];
    const below = others[index];
    const root = above?.dataset.parentTask ?? above?.dataset.task;
    const parentId = !drag.children.length && root && root !== drag.element.dataset.task &&
      (below?.dataset.parentTask === root || indent > 0 || (indent === 0 && drag.parentId === root)) ? root : null;
    drag.targetParentId = parentId;
    drag.arrow.toggleAttribute('hidden', !parentId);
    if (previous.taskGroup === taskGroup && previous.index === index) return;
    const before = positions();
    if (previous.taskGroup !== taskGroup) {
      if (drag.revealed) drag.revealed.open = false;
      const section = taskGroup.parentElement;
      drag.revealed = completed && !section.open ? section : null;
      if (drag.revealed) drag.revealed.open = true;
    }
    movePlaceholder(drag.element, taskGroup, others[index] ?? null);
    sizeGhostToHighlight(drag);
    if (completed || previous.completed) updateCompletedCounts();
    flip(before);
    if (drag.keyboard) drag.element.focus({ preventScroll: true });
    const name = list.querySelector('h2').textContent;
    announce(`${name}, position ${index + 1} of ${others.length + 1}. Enter to place; Escape to cancel.`);
  }
  function preview() {
    const rect = board.getBoundingClientRect();
    const insideBoard = drag.y >= rect.top && drag.y <= rect.bottom && drag.x >= rect.left && drag.x <= rect.right;
    const target = insideBoard && listAt(drag.x);
    drag.valid = Boolean(target);
    if (!target) {
      drag.belowCompleted = null;
      drag.arrow.setAttribute('hidden', '');
      return;
    }
    const section = taskGroupFor(target, true).parentElement;
    const box = section.getBoundingClientRect();
    const listTop = target.getBoundingClientRect().top;
    const y = drag.y - listTop;
    // A gap opened from below can push Completed under the pointer. Require a
    // small pointer movement before that layout change can switch the target.
    const entry = drag.belowCompleted;
    if (entry && (entry.list !== target || Math.abs(y - entry.y) > 6)) drag.belowCompleted = null;
    const completed = !drag.belowCompleted && drag.y >= box.top && drag.y < box.bottom;
    const taskGroup = taskGroupFor(target, completed);
    if (box.bottom > box.top && drag.y >= box.bottom && drag.element.parentElement !== taskGroup) drag.belowCompleted = { list: target, y };
    const others = peers(taskGroup);
    const onSummary = completed && drag.y < section.querySelector('summary').getBoundingClientRect().bottom;
    const next = onSummary ? 0
      : others.findIndex(element => drag.y < layoutRect(element).top + element.offsetHeight / 2);
    const dx = drag.x - drag.startX;
    const indent = target !== drag.list || Math.abs(dx) < INDENT_DISTANCE ? 0 : Math.sign(dx);
    place(target, completed, next < 0 ? others.length : next, indent);
  }
  function follow() {
    drag.ghost.style.transform = `translate3d(${drag.x - drag.offsetX}px, ${drag.y - drag.offsetY}px, 0)`;
  }
  function frame(time) {
    if (!drag?.active || drag.keyboard) return;
    const rect = board.getBoundingClientRect();
    const delta = Math.min(32, time - (drag.time ?? time));
    drag.time = time;
    const speed = (value, start, end, margin) => value < start + margin ? -Math.min(1, (start + margin - value) / margin) : value > end - margin ? Math.min(1, (value - end + margin) / margin) : 0;
    if (drag.x >= rect.left && drag.x <= rect.right && drag.y >= rect.top && drag.y <= rect.bottom) {
      const oldX = board.scrollLeft;
      board.scrollLeft += speed(drag.x, rect.left, rect.right, 65) * delta * .75;
      const list = listAt(drag.x);
      const scroller = list && scrollerFor(list);
      const oldY = scroller?.scrollTop;
      if (scroller) {
        const bounds = scroller.getBoundingClientRect();
        scroller.scrollTop += speed(drag.y, bounds.top, bounds.bottom, 60) * delta * .75;
      }
      if (oldX !== board.scrollLeft || oldY !== scroller?.scrollTop) preview();
    }
    drag.raf = requestAnimationFrame(frame);
  }
  function begin() {
    settlePrevious?.();
    onStart();
    drag.active = true;
    if (drag.keyboard) drag.element.focus({ preventScroll: true });
    const rect = drag.highlight.getBoundingClientRect();
    drag.offsetX = drag.startX - rect.left;
    drag.offsetY = drag.startY - rect.top;
    drag.ghost = createDragGhost(drag.element, document.body, rect, 'task-drag-ghost', true);
    drag.ghost.removeAttribute('data-task');
    sizeGhostToHighlight(drag, rect);
    follow();

    const sourceTasks = tasks(drag.source);
    drag.next = sourceTasks[sourceTasks.indexOf(drag.element) + 1] ?? null;
    const childIds = new Set(getChildIds(drag.listId, drag.element.dataset.task));
    const completedGroup = taskGroupFor(drag.list, true);
    drag.children = [...tasks(taskGroupFor(drag.list, false)), ...tasks(completedGroup)]
      .filter(element => childIds.has(element.dataset.task));
    if (drag.completed || drag.children.some(child => child.parentElement === completedGroup)) {
      drag.completedSource = completedGroup.parentElement;
      drag.completedSource.classList.add('completed-drag-source');
    }
    if (drag.children.length) {
      drag.ghost.dataset.childCount = drag.children.length;
      for (const child of drag.children) child.hidden = true;
      updateCompletedCounts();
    }
    drag.element.classList.add('task-drop-placeholder');
    drag.element.insertAdjacentHTML('beforeend', icon('subtask'));
    drag.arrow = drag.element.lastElementChild;
    drag.arrow.classList.add('task-drop-nesting-arrow');
    drag.arrow.toggleAttribute('hidden', !drag.targetParentId);
    document.body.classList.add('is-dragging');
    board.classList.add('drag-active');
    announce(drag.children.length ? p.taskGroupPickedUp(drag.children.length)
      : 'Task picked up. Use arrows to move, or Shift and Left or Right to change indentation. Enter to place. Escape cancels.');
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
    previous.arrow.remove();
    document.body.classList.remove('is-dragging');
    board.classList.remove('drag-active');
    let placed = false;
    if (!cancelled) {
      previous.element.dataset.listId = destination.list.dataset.list;
      if (previous.targetParentId) previous.element.dataset.parentTask = previous.targetParentId;
      else delete previous.element.dataset.parentTask;
      placed = onDrop(previous.element.dataset.task, previous.listId, destination.list.dataset.list, destination.index,
        destination.completed, previous.targetParentId) !== false;
    }
    if (!placed) {
      previous.element.dataset.listId = previous.listId;
      if (previous.parentId) previous.element.dataset.parentTask = previous.parentId;
      else delete previous.element.dataset.parentTask;
      movePlaceholder(previous.element, previous.source, previous.next);
      if (previous.revealed) previous.revealed.open = false;
      if (cancelled) announce('Task move cancelled. Position unchanged.');
    }
    for (const child of previous.children) child.hidden = false;
    if (previous.completedSource) {
      previous.completedSource.classList.remove('completed-drag-source');
      if (placed && !tasks(taskGroupFor(previous.list, true)).length) previous.completedSource.open = false;
    }
    if (previous.completedSource || destination.completed || previous.children.length) updateCompletedCounts();
    const rect = sizeGhostToHighlight(previous);
    const settle = () => {
      if (settlePrevious !== settle) return;
      settlePrevious = null;
      previous.ghost.remove();
      previous.element.classList.remove('task-drop-placeholder');
      if (!previous.element.isConnected) return;
      const focused = document.activeElement;
      if (previous.keyboard) {
        if (focused === document.body) previous.element.focus({ preventScroll: true });
      } else if (previous.element.contains(focused)) {
        focused.blur();
      }
    };
    settlePrevious = settle;
    settleDragGhost(previous.ghost, rect, reducedMotion, settle);
    if (placed) pulse(12);
  }
  function up(event) {
    if (drag.active && Number.isFinite(event.clientX) && Number.isFinite(event.clientY)
      && (drag.valid === undefined || drag.x !== event.clientX || drag.y !== event.clientY)) {
      drag.x = event.clientX; drag.y = event.clientY; preview();
    }
    finish(Boolean(drag.active && !drag.valid));
  }
  function moveKeyboard(key, { shiftKey }) {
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
        const taskGroup = taskGroupFor(next, completed);
        place(next, completed, completed && !taskGroup.parentElement.open ? tasks(taskGroup).length : index);
      }
    }
    drag.element.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    const rect = drag.highlight.getBoundingClientRect();
    drag.x = rect.left + drag.offsetX; drag.y = rect.top + drag.offsetY;
    follow();
  }
  function prepare(element, extra) {
    const source = element.parentElement;
    const list = listFor(element);
    const parentId = element.dataset.parentTask ?? null;
    drag = { element, highlight: element.querySelector('.task-highlight'), source, list, listId: element.dataset.listId,
      parentId, targetParentId: parentId, completed: source === taskGroupFor(list, true), ...extra };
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
