// Dialog helpers that need nothing from the board's state: sizing full-screen dialogs to the visible viewport,
// closing a dialog from its backdrop, and the slide between account panels.
import { easeExit } from './motion.js';
import { button, compactDialogHTML } from './view.js';
import { copy as t, escapeHTML as e } from './text.js';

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

// What floats over a dialog from inside it, free of its edges: notices, so their Undo works over the modal; menus and the
// backdrop that closes them; and confirmations, which are dialogs of their own (the Settings blade's reach past it).
const FLOATING = '.toast-stack, .popover-menu, .popover-backdrop';

/** Whether a press on `target` belongs to `surface` itself rather than to something floating over it from inside. */
export function isOwnPress(surface, target) {
  if (target?.closest?.(FLOATING)) return false;
  const owner = target?.closest?.('dialog');
  return !owner || owner === surface;
}

// Calls `dismiss` with the click when a press starts and ends on the backdrop of `surface`.
export function dismissOnBackdrop(surface, dismiss, canDismiss = () => surface.querySelector(':scope > .compact-dialog')) {
  let backdropPointer = null;
  let releasedOutside = false;
  function isOutside(event) {
    // A press on something floating over the dialog, even past its edges, is that thing's to handle.
    if (!isOwnPress(surface, event.target)) return false;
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
    if (releasedOutside) dismiss(event);
  }, true);
}

// The control in `area` under the point (x, y). A modal dialog hides everything outside it from the browser's hit
// testing, so this goes by where each control sits; of controls inside one another, the innermost wins.
export function controlAt(area, x, y, selector = 'button, [role="tab"], a[href]') {
  let found = null;
  for (const control of area.querySelectorAll(selector)) {
    if (control.disabled || control.checkVisibility?.({ visibilityProperty: true }) === false) continue;
    const { left, right, top, bottom } = control.getBoundingClientRect();
    if (x >= left && x < right && y >= top && y < bottom) found = control;
  }
  return found;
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
export function animateAccountPanelNavigation(dialog, direction, outgoing) {
  const content = dialog.firstElementChild;
  const width = `${content.getBoundingClientRect().width}px`;
  const slide = direction === 'back' ? -30 : 30;
  const timing = { duration: 260, easing: 'cubic-bezier(.2,.75,.25,1)' };
  // The old page slides away and is gone before the new one slides in, so the two pages never show through each other:
  // this is the share of the motion the old page takes to leave, and the new page waits.
  const handoff = .35;
  const enter = `${slide}px 0`;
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
      { opacity, translate: 'none', easing: easeExit },
      { opacity: 0, translate: exit, offset: handoff },
      { opacity: 0, translate: exit },
    ], { ...timing, easing: 'linear', fill: 'forwards' });
    fade.onfinish = () => layer.remove();
    motion.push(fade);
  }
  return motion;
}

/**
 * @param {HTMLElement} host
 * @param {{ id: string, title: string, body: string, confirmLabel: string, onConfirm: () => void,
 *   opener?: HTMLElement | null, danger?: boolean }} question
 *
 * Asks on top of `host`, an open dialog, as a draft's discard is asked, so what it shows stays as it was underneath.
 * `body` is plain text. `onConfirm` runs once the question has closed on a yes; on a no, or Escape, focus goes back
 * to `opener`. Does nothing while `host` is already asking something.
 */
export function confirmOver(host, { id, title, body, confirmLabel, onConfirm, opener = null, danger = true }) {
  if (host.querySelector(':scope > .discard-confirmation')) return;
  const confirmation = document.createElement('dialog');
  confirmation.className = 'discard-confirmation';
  confirmation.setAttribute('role', 'alertdialog');
  confirmation.setAttribute('aria-labelledby', `${id}-title`);
  confirmation.setAttribute('aria-describedby', `${id}-description`);
  confirmation.innerHTML = compactDialogHTML(title,
    `<p id="${id}-description" class="dialog-description">${e(body)}</p>`,
    `${button('dialog.keep', t.cancel, null, '', 'autofocus')}${button(`${id}.confirm`, confirmLabel, null, danger ? 'danger-text' : '')}`,
    { titleId: `${id}-title` });
  let confirmed = false;
  confirmation.querySelector(`[data-action="${id}.confirm"]`)?.addEventListener('click', event => {
    event.stopPropagation();
    confirmed = true;
    confirmation.close();
  });
  confirmation.addEventListener('close', () => {
    confirmation.remove();
    if (confirmed) onConfirm();
    else opener?.focus({ preventScroll: true });
  });
  dismissOnBackdrop(confirmation, () => confirmation.close(), () => true);
  host.append(confirmation);
  confirmation.showModal();
}
