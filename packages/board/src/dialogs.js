// Dialog helpers that need nothing from the board's state: sizing full-screen dialogs to the visible viewport,
// closing a dialog from its backdrop, and the slide between account panels.

export function positionFullScreenDialog(surface) {
  const viewport = window.visualViewport;
  if (!surface.open || !viewport) return;
  surface.style.setProperty('--dialog-viewport-top', `${viewport.offsetTop}px`);
  surface.style.setProperty('--dialog-viewport-left', `${viewport.offsetLeft}px`);
  surface.style.setProperty('--dialog-viewport-width', `${viewport.width}px`);
  surface.style.setProperty('--dialog-viewport-height', `${viewport.height}px`);
  // A phone in landscape with the keyboard up leaves room for little more than one line.
  // A keyboard laid over the page, rather than resizing it, takes its room from the sheet too.
  const keyboardLift = parseFloat(surface.style.getPropertyValue('--keyboard-lift')) || 0;
  surface.toggleAttribute('data-short-viewport', viewport.height - keyboardLift < 320);
}

// Closes `surface` when a press starts and ends on its backdrop.
export function dismissOnBackdrop(surface, dismiss, canDismiss = () => surface.querySelector(':scope > .compact-dialog')) {
  let backdropPointer = null;
  let releasedOutside = false;
  function isOutside(event) {
    // Notices float over the screen from inside the dialog, so their Undo works over the modal; they aren't backdrop.
    if (event.target.closest?.('.toast-stack')) return false;
    const { left, right, top, bottom } = surface.getBoundingClientRect();
    return event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom;
  }
  // Touch browsers can retarget a tap near the edge to a control inside the dialog.
  surface.addEventListener('pointerdown', event => {
    if (!event.isPrimary) return;
    releasedOutside = false;
    const onBackdrop = event.button === 0 && canDismiss() && isOutside(event);
    backdropPointer = onBackdrop ? event.pointerId : null;
    if (onBackdrop) event.stopPropagation();
  }, true);
  surface.addEventListener('pointerup', event => {
    if (event.pointerId === backdropPointer) releasedOutside = isOutside(event);
  }, true);
  surface.addEventListener('pointercancel', event => {
    if (event.pointerId === backdropPointer) backdropPointer = null;
  }, true);
  surface.addEventListener('click', event => {
    if (backdropPointer === null || event.detail === 0) return;
    backdropPointer = null;
    event.preventDefault();
    event.stopPropagation();
    if (releasedOutside) dismiss();
  }, true);
}

// A copy of the account panel that is showing, to fade out while the next panel slides in.
export function snapshotAccountPanel(dialog, from) {
  const content = dialog.firstElementChild;
  const bounds = content.getBoundingClientRect();
  const body = content.querySelector('.compact-dialog-body');
  const layer = document.createElement('div');
  layer.className = 'compact-dialog account-panel-outgoing';
  layer.inert = true;
  layer.setAttribute('aria-hidden', 'true');
  layer.append(...content.cloneNode(true).childNodes);
  // Keep styling attributes on the copy and reserve control identifiers for the live panel.
  for (const node of layer.querySelectorAll('*')) {
    for (const name of node.getAttributeNames()) {
      if (['id', 'name', 'role', 'for'].includes(name)
          || (name.startsWith('data-') && name !== 'data-dialog-control')) {
        node.removeAttribute(name);
      }
    }
  }
  Object.assign(layer.style, {
    left: `${bounds.left - from.left - dialog.clientLeft}px`,
    top: `${bounds.top - from.top - dialog.clientTop}px`,
    width: `${bounds.width}px`, height: `${bounds.height}px`,
  });
  return { layer, opacity: Number(getComputedStyle(content).opacity), scrollTop: body.scrollTop, scrollLeft: body.scrollLeft };
}

// Returns the animations, so a new navigation can cancel them.
export function animateAccountPanelNavigation(dialog, from, direction, outgoing) {
  const to = dialog.getBoundingClientRect();
  const content = dialog.firstElementChild;
  const width = `${content.getBoundingClientRect().width}px`;
  const slide = direction === 'back' ? -30 : 30;
  const timing = { duration: 260, easing: 'cubic-bezier(.2,.75,.25,1)' };
  // The old page slides away and is gone before the new one slides in, so the two pages never show through each other:
  // this is the share of the motion the old page takes to leave, and the new page waits.
  const handoff = .35;
  const enter = `${slide}px 0`;
  // Resize the panel while the new content keeps its final line wrapping and text size.
  const motion = [content.animate(outgoing ? [
    { width, opacity: 0, translate: enter },
    { width, opacity: 0, translate: enter, offset: handoff, easing: 'cubic-bezier(.2,.75,.25,1)' },
    { width, opacity: 1, translate: 'none' },
  ] : { width: [width, width], opacity: [.55, 1], translate: [enter, 'none'] }, outgoing ? { ...timing, easing: 'linear' } : timing)];
  if (outgoing) {
    const { layer, opacity, scrollTop, scrollLeft } = outgoing;
    dialog.append(layer);
    layer.querySelector('.compact-dialog-body').scrollTo({ top: scrollTop, left: scrollLeft, behavior: 'instant' });
    const exit = `${-slide}px 0`;
    const fade = layer.animate([
      { opacity, translate: 'none', easing: 'cubic-bezier(.4,0,1,1)' },
      { opacity: 0, translate: exit, offset: handoff },
      { opacity: 0, translate: exit },
    ], { ...timing, easing: 'linear', fill: 'forwards' });
    fade.onfinish = () => layer.remove();
    motion.push(fade);
  }
  if (from.width === to.width && from.height === to.height && from.left === to.left && from.top === to.top) return motion;
  // Resizing moves the edges the panel isn't pinned to, so only the pinned edges need carrying from where they were:
  // the popover under the topbar keeps its top right corner, the one beside the sidebar its bottom left.
  const beside = dialog.classList.contains('beside');
  const x = beside ? from.left - to.left : from.right - to.right;
  const y = beside ? from.bottom - to.bottom : from.top - to.top;
  motion.push(dialog.animate({
    width: [`${from.width}px`, `${to.width}px`],
    height: [`${from.height}px`, `${to.height}px`],
    translate: [`${x}px ${y}px`, 'none'],
  }, timing));
  return motion;
}
