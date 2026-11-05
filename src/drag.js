// Pointer-driven column sorting. Preview order stays in the DOM until a successful drop.
export function attachColumnDrag({ board, onDrop, announce, reducedMotion, pulse }) {
  let drag = null;
  let suppressClick = false;
  const columns = () => [...board.querySelectorAll(':scope > .column')];
  function flip(before) {
    if (reducedMotion()) return;
    for (const el of columns()) {
      if (el === drag?.element) continue;
      const old = before.get(el.dataset.column);
      if (!old) continue;
      const now = el.getBoundingClientRect();
      const dx = old.left - now.left;
      if (Math.abs(dx) > 1) {
        el.getAnimations().forEach(a => a.cancel());
        el.animate([{ transform: `translateX(${dx}px)` }, { transform: 'translateX(0)' }], { duration: 190, easing: 'cubic-bezier(.2,.8,.2,1)' });
      }
    }
  }
  function preview() {
    if (!drag?.active) return;
    const others = columns().filter(el => el !== drag.element);
    const center = drag.x - drag.offsetX + drag.width / 2;
    const boardLeft = board.getBoundingClientRect().left;
    let beforeEl = others.find(el => center < boardLeft + el.offsetLeft - board.offsetLeft - board.scrollLeft + el.offsetWidth / 2);
    const next = beforeEl || board.querySelector('.add-column-tile');
    if (drag.element.nextElementSibling === next) return;
    const before = new Map(columns().map(el => [el.dataset.column, el.getBoundingClientRect()]));
    board.insertBefore(drag.element, next);
    flip(before);
    const i = columns().indexOf(drag.element);
    if (i !== drag.index) { drag.index = i; announce(`Position ${i + 1} of ${drag.original.length}. Release to place; Escape to cancel.`); }
  }
  function frame(time) {
    if (!drag?.active) return;
    if (drag.keyboard) return;
    const rect = board.getBoundingClientRect();
    const delta = Math.min(32, time - (drag.time || time));
    drag.time = time;
    let speed = 0;
    if (drag.x < rect.left + 70) speed = -Math.min(1, (rect.left + 70 - drag.x) / 70);
    else if (drag.x > rect.right - 70) speed = Math.min(1, (drag.x - rect.right + 70) / 70);
    if (speed) { board.scrollLeft += speed * delta * .75; preview(); }
    drag.raf = requestAnimationFrame(frame);
  }
  function begin() {
    const rect = drag.element.getBoundingClientRect();
    drag.active = true;
    drag.width = rect.width;
    drag.offsetX = drag.startX - rect.left;
    drag.offsetY = drag.startY - rect.top;
    const ghost = drag.element.cloneNode(true);
    ghost.classList.add('drag-ghost');
    ghost.setAttribute('aria-hidden', 'true');
    ghost.inert = true;
    ghost.querySelectorAll('[id]').forEach(el => el.removeAttribute('id'));
    ghost.style.width = `${rect.width}px`;
    ghost.style.left = '0'; ghost.style.top = '0';
    document.body.append(ghost);
    drag.ghost = ghost;
    ghost.style.transform = `translate3d(${rect.left}px, ${rect.top - 5}px, 0) rotate(1deg)`;
    drag.element.classList.add('drop-placeholder');
    document.body.classList.add('is-dragging');
    board.classList.add('drag-active');
    announce('Column picked up. Move horizontally; Escape cancels.');
    drag.raf = requestAnimationFrame(frame);
  }
  function move(event) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    drag.x = event.clientX; drag.y = event.clientY;
    if (!drag.active && Math.hypot(drag.x - drag.startX, drag.y - drag.startY) > 6) begin();
    if (!drag.active) return;
    event.preventDefault();
    drag.ghost.style.transform = `translate3d(${drag.x - drag.offsetX}px, ${drag.y - drag.offsetY}px, 0) rotate(1deg)`;
    preview();
  }
  function finish(cancelled = false) {
    if (!drag) return;
    const previous = drag;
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
    const index = columns().indexOf(previous.element);
    if (cancelled) {
      const before = new Map(columns().map(el => [el.dataset.column, el.getBoundingClientRect()]));
      const tile = board.querySelector('.add-column-tile');
      previous.original.forEach(el => board.insertBefore(el, tile));
      flip(before);
    }
    const destination = previous.element.getBoundingClientRect();
    const ghost = previous.ghost;
    // Animate the floating column into its reserved slot. It never overlaps the final column.
    const animation = !reducedMotion() && ghost.animate([
      { transform: ghost.style.transform },
      { transform: `translate3d(${destination.left}px, ${destination.top}px, 0) rotate(0deg)` }
    ], { duration: 160, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'forwards' });
    const settle = () => {
      ghost.remove(); previous.element.classList.remove('drop-placeholder');
      if (previous.handle.isConnected && (document.activeElement === document.body || document.activeElement === previous.handle)) previous.handle.focus({ preventScroll: true });
    };
    if (animation) animation.finished.then(settle, settle); else settle();
    document.body.classList.remove('is-dragging');
    board.classList.remove('drag-active');
    if (cancelled) announce('Column move cancelled. Order unchanged.');
    else { onDrop(previous.element.dataset.column, index); pulse(12); }
    if (!animation) previous.handle.focus({ preventScroll: true });
  }
  function up(event) { if (drag?.pointerId === event.pointerId) finish(); }
  function cancel() { finish(true); }
  function key(event) {
    if (!drag) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); finish(true); return; }
    if (!drag.keyboard) return;
    if ([' ', 'Enter', 'ArrowLeft', 'ArrowRight', 'Tab'].includes(event.key)) { event.preventDefault(); event.stopImmediatePropagation(); }
    if (event.key === ' ' || event.key === 'Enter') { finish(); return; }
    if (event.key === 'Tab') { finish(true); return; }
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    const list = columns(); const from = list.indexOf(drag.element);
    const to = Math.max(0, Math.min(list.length - 1, from + (event.key === 'ArrowRight' ? 1 : -1)));
    if (to === from) return;
    const before = new Map(list.map(el => [el.dataset.column, el.getBoundingClientRect()]));
    if (to < from) board.insertBefore(drag.element, list[to]);
    else board.insertBefore(drag.element, list[to].nextElementSibling);
    flip(before);
    drag.element.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    const rect = drag.element.getBoundingClientRect();
    drag.ghost.style.transform = `translate3d(${rect.left}px, ${rect.top - 5}px, 0) rotate(1deg)`;
    drag.index = to;
    announce(`Position ${to + 1} of ${list.length}. Enter to place; Escape to cancel.`);
  }
  board.addEventListener('keydown', event => {
    const handle = event.target.closest('[data-drag]');
    if (!handle || drag || (event.key !== ' ' && event.key !== 'Enter')) return;
    event.preventDefault();
    const element = handle.closest('.column'); const rect = element.getBoundingClientRect();
    drag = { handle, element, keyboard: true, startX: rect.left + 20, startY: rect.top + 20, original: columns(), index: columns().indexOf(element) };
    begin();
    document.addEventListener('keydown', key, true);
    window.addEventListener('blur', cancel);
  });
  board.addEventListener('pointerdown', event => {
    const handle = event.target.closest('[data-drag]') || event.target.closest('.column-head')?.querySelector('[data-drag]');
    if (!handle || event.target.closest('[data-action]') || event.button !== 0 || event.isPrimary === false || drag) return;
    const element = handle.closest('.column');
    handle.focus({ preventScroll: true });
    drag = { handle, element, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY, original: columns(), index: columns().indexOf(element) };
    document.addEventListener('pointermove', move, { passive: false });
    document.addEventListener('pointerup', up);
    document.addEventListener('pointercancel', cancel);
    document.addEventListener('keydown', key, true);
    window.addEventListener('blur', cancel);
  });
  board.addEventListener('click', event => {
    if (suppressClick) { event.preventDefault(); event.stopImmediatePropagation(); }
  }, true);
  return { cancel, isDragging: () => Boolean(drag?.active) };
}
