// Note moves stay in the DOM until drop; cancellation never changes saved state.
export function attachTaskDrag({ board, onDrop, announce, reducedMotion, pulse, canStart = () => true, onStart = () => {} }) {
  let drag = null;
  let suppressClick = false;
  const columns = () => [...board.querySelectorAll(':scope > .column')];
  const tasks = list => [...list.querySelectorAll(':scope > [data-task]')];
  const listFor = column => column.querySelector('.task-list');
  const columnFor = element => element.closest('.column');
  function updateEmpty() {
    for (const column of columns()) {
      const list = listFor(column);
      list.querySelector('.empty-column').hidden = tasks(list).length > 0;
    }
  }
  function layoutRect(element) {
    const rect = element.getBoundingClientRect();
    const column = columnFor(element);
    // offsetTop ignores the temporary FLIP transform of a moving neighbor.
    return { left: rect.left, top: column.getBoundingClientRect().top + column.clientTop + element.offsetTop };
  }
  function positions() {
    return new Map(columns().flatMap(column => tasks(listFor(column))).map(element => [element, layoutRect(element)]));
  }
  function flip(before) {
    if (reducedMotion()) return;
    for (const [element, old] of before) {
      if (element === drag?.element) continue;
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
    const others = tasks(list).filter(element => element !== drag.element);
    index = Math.max(0, Math.min(others.length, index));
    const next = others[index] || list.querySelector('.empty-column');
    const previous = location();
    highlight(column);
    if (previous.column === column && previous.index === index) return;
    const before = positions();
    list.insertBefore(drag.element, next);
    updateEmpty();
    flip(before);
    if (drag.keyboard) drag.handle.focus({ preventScroll: true });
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
    const others = tasks(listFor(target)).filter(element => element !== drag.element);
    const index = others.findIndex(element => drag.y < layoutRect(element).top + element.offsetHeight / 2);
    place(target, index < 0 ? others.length : index);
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
    onStart();
    drag.active = true;
    const rect = drag.element.getBoundingClientRect();
    drag.offsetX = drag.startX - rect.left;
    drag.offsetY = drag.startY - rect.top;
    const ghost = drag.element.cloneNode(true);
    ghost.classList.add('drag-ghost', 'task-drag-ghost');
    ghost.setAttribute('aria-hidden', 'true');
    ghost.removeAttribute('data-task');
    ghost.inert = true;
    ghost.querySelectorAll('[id]').forEach(element => element.removeAttribute('id'));
    ghost.style.width = `${rect.width}px`;
    ghost.style.left = '0'; ghost.style.top = '0';
    document.body.append(ghost);
    drag.ghost = ghost;
    follow();
    drag.element.classList.add('task-drop-placeholder');
    document.body.classList.add('is-dragging');
    board.classList.add('drag-active');
    highlight(columnFor(drag.element));
    announce('Task picked up. Move up or down to reorder, or left or right to another column. Enter to place; Escape cancels.');
    if (!drag.keyboard) drag.raf = requestAnimationFrame(frame);
  }
  function move(event) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    drag.x = event.clientX; drag.y = event.clientY;
    if (!drag.active && Math.hypot(drag.x - drag.startX, drag.y - drag.startY) > 6) begin();
    if (!drag.active) return;
    event.preventDefault();
    follow();
    preview();
  }
  function finish(cancelled = false) {
    if (!drag) return;
    const previous = drag;
    const destination = previous.active ? location() : null;
    drag = null;
    cancelAnimationFrame(previous.raf);
    document.removeEventListener('pointermove', move);
    document.removeEventListener('pointerup', up);
    document.removeEventListener('pointercancel', cancel);
    document.removeEventListener('keydown', key, true);
    window.removeEventListener('blur', cancel);
    if (!previous.active) return;
    suppressClick = true;
    setTimeout(() => { suppressClick = false; }, 0);
    if (cancelled) {
      previous.source.insertBefore(previous.element, previous.next);
      announce('Task move cancelled. Position unchanged.');
    } else {
      previous.element.dataset.columnId = destination.column.dataset.column;
    }
    updateEmpty();
    highlight(null);
    document.body.classList.remove('is-dragging');
    board.classList.remove('drag-active');
    const rect = previous.element.getBoundingClientRect();
    const settle = () => {
      previous.ghost.remove();
      previous.element.classList.remove('task-drop-placeholder');
      if (previous.handle.isConnected && (document.activeElement === document.body || document.activeElement === previous.handle)) previous.handle.focus({ preventScroll: true });
    };
    const animation = !reducedMotion() && previous.ghost.animate([
      { transform: previous.ghost.style.transform },
      { transform: `translate3d(${rect.left}px, ${rect.top}px, 0) rotate(0deg)` },
    ], { duration: 160, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'forwards' });
    if (animation) animation.finished.then(settle, settle); else settle();
    if (!cancelled) {
      onDrop(previous.element.dataset.task, previous.columnId, destination.column.dataset.column, destination.index);
      pulse(12);
    }
  }
  function up(event) {
    if (drag?.pointerId !== event.pointerId) return;
    if (drag.active && Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
      drag.x = event.clientX; drag.y = event.clientY; preview();
    }
    finish(Boolean(drag.active && !drag.valid));
  }
  function cancel() { finish(true); }
  function key(event) {
    if (!drag) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); finish(true); return; }
    if (!drag.keyboard || ![' ', 'Enter', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (event.key === ' ' || event.key === 'Enter') { finish(); return; }
    if (event.key === 'Tab') { finish(true); return; }
    const { column, index } = location();
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') place(column, index + (event.key === 'ArrowDown' ? 1 : -1));
    else {
      const all = columns();
      const next = all[all.indexOf(column) + (event.key === 'ArrowRight' ? 1 : -1)];
      if (next) place(next, index);
    }
    drag.element.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    const rect = drag.element.getBoundingClientRect();
    drag.x = rect.left + drag.offsetX; drag.y = rect.top + drag.offsetY;
    follow();
  }
  function prepare(element, handle, extra) {
    const source = element.parentElement;
    drag = { element, handle, source, next: element.nextElementSibling, columnId: element.dataset.columnId, ...extra };
    document.addEventListener('keydown', key, true);
    window.addEventListener('blur', cancel);
  }
  board.addEventListener('pointerdown', event => {
    if (event.button !== 0 || event.isPrimary === false || drag || !canStart()) return;
    const element = event.target.closest('[data-task]');
    if (!element) return;
    const handle = event.target.closest('[data-task-drag]');
    if (!handle && (event.pointerType === 'touch' || event.target.closest('a, button:not(.task-field-edit), input, label, textarea, select'))) return;
    const focus = element.querySelector('[data-task-drag]');
    focus.focus({ preventScroll: true });
    if (element.querySelector('.task-inline-input')) { announce('Finish editing this task before moving it.'); return; }
    prepare(element, focus, { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY });
    document.addEventListener('pointermove', move, { passive: false });
    document.addEventListener('pointerup', up);
    document.addEventListener('pointercancel', cancel);
  });
  board.addEventListener('keydown', event => {
    const handle = event.target.closest('[data-task-drag]');
    if (!handle || drag || !canStart() || (event.key !== ' ' && event.key !== 'Enter')) return;
    const element = handle.closest('[data-task]');
    if (element.querySelector('.task-inline-input')) { announce('Finish editing this task before moving it.'); return; }
    event.preventDefault();
    const rect = element.getBoundingClientRect();
    prepare(element, handle, { keyboard: true, startX: rect.left + 20, startY: rect.top + 20, x: rect.left + 20, y: rect.top + 20 });
    begin();
  });
  board.addEventListener('dragstart', event => { if (drag) event.preventDefault(); });
  board.addEventListener('click', event => {
    if (suppressClick) { event.preventDefault(); event.stopImmediatePropagation(); }
  }, true);
  return { cancel, isDragging: () => Boolean(drag?.active) };
}
