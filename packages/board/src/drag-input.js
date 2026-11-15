// Own the temporary listeners and timers for a gesture. The controllers own
// placement, preview, and the decision to commit a drop.
export function attachDragInput(board, { begin, move, up, finish, arrowKeys, moveKeyboard, touch = false }) {
  let gesture;
  let hold;
  let suppressClick = false;

  function pointerMove(event) {
    if (event.pointerId !== gesture.pointerId) return;
    gesture.x = event.clientX;
    gesture.y = event.clientY;
    if (!gesture.active && Math.hypot(gesture.x - gesture.startX, gesture.y - gesture.startY) > 6) {
      if (gesture.touch) return finish(true);
      begin();
    }
    if (!gesture.active) return;
    event.preventDefault();
    move();
  }

  function pointerUp(event) {
    if (event.pointerId === gesture.pointerId) up(event);
  }

  function pointerCancel(event) {
    if (event.pointerId === gesture.pointerId) finish(true);
  }

  function blur() {
    finish(true);
  }

  function keydown(event) {
    const { key } = event;
    if (key !== 'Escape' && (!gesture.keyboard || ![' ', 'Enter', 'Tab', ...arrowKeys].includes(key))) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (key === 'Escape' || key === 'Tab') finish(true);
    else if (event.repeat && (key === ' ' || key === 'Enter')) return;
    else if (key === ' ' || key === 'Enter') finish();
    else moveKeyboard(key, event);
  }

  if (touch) {
    // Let a swipe scroll the container until a hold picks up the item.
    board.addEventListener('touchmove', event => {
      if (gesture?.touch && gesture.active && event.cancelable) event.preventDefault();
    }, { passive: false });
    board.addEventListener('contextmenu', event => {
      if (gesture?.touch) event.preventDefault();
    });
  }
  board.addEventListener('click', event => {
    if (suppressClick) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);

  return {
    track(next) {
      gesture = next;
      if (!gesture.keyboard) {
        if (gesture.touch) hold = setTimeout(begin, 350);
        document.addEventListener('pointermove', pointerMove, { passive: false });
        document.addEventListener('pointerup', pointerUp);
        document.addEventListener('pointercancel', pointerCancel);
      }
      document.addEventListener('keydown', keydown, true);
      window.addEventListener('blur', blur);
    },
    release() {
      clearTimeout(hold);
      cancelAnimationFrame(gesture.raf);
      document.removeEventListener('pointermove', pointerMove);
      document.removeEventListener('pointerup', pointerUp);
      document.removeEventListener('pointercancel', pointerCancel);
      document.removeEventListener('keydown', keydown, true);
      window.removeEventListener('blur', blur);
      if (gesture.active && !gesture.keyboard) {
        suppressClick = true;
        setTimeout(() => { suppressClick = false; }, 0);
      }
      gesture = null;
    },
  };
}

export function createDragGhost(element, host, rect, extraClass, lockHeight = false) {
  const ghost = element.cloneNode(true);
  ghost.classList.add('drag-ghost');
  if (extraClass) ghost.classList.add(extraClass);
  ghost.setAttribute('aria-hidden', 'true');
  ghost.inert = true;
  if (ghost.id) ghost.removeAttribute('id');
  ghost.querySelectorAll('[id]').forEach(child => child.removeAttribute('id'));
  ghost.style.width = `${rect.width}px`;
  if (lockHeight) ghost.style.height = `${rect.height}px`;
  ghost.style.left = '0';
  ghost.style.top = '0';
  host.append(ghost);
  return ghost;
}

export function liftedDragTransform(left, top, offsetX, offsetY) {
  const scale = 'var(--drag-lift-scale)';
  return `translate3d(${left}px, ${top}px, 0) translate(calc(${offsetX}px * (1 - ${scale})), calc(${offsetY}px * (1 - ${scale}))) scale(${scale})`;
}

export function settleDragGhost(ghost, rect, reducedMotion, settle, easing = 'cubic-bezier(.2,.8,.2,1)', hold = 0) {
  if (reducedMotion()) return settle();
  const transform = getComputedStyle(ghost).transform;
  ghost.classList.add('drag-ghost-settling');
  const duration = 160;
  const landing = `translate3d(${rect.left}px, ${rect.top}px, 0)`;
  const frames = [{ transform, easing }, { transform: landing, offset: duration / (duration + hold) }];
  if (hold) frames.push({ transform: landing });
  const animation = ghost.animate(frames, { duration: duration + hold, fill: 'forwards' });
  animation.finished.then(settle, settle);
}
