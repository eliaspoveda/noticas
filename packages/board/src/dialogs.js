// Dialog helpers that need nothing from the board's state: sizing full-screen dialogs to the visible viewport,
// closing a dialog from its backdrop, and the slide between account panels.
import { ease, easeExit, prefersReducedMotion } from './motion.js';
import { button, compactDialogHTML } from './dialog-shell.js';
import { copy as t, escapeHTML as e } from './text.js';
import { isAndroid } from './platform.js';

/** @param {HTMLDialogElement} surface */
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

/**
 * Whether a press on `target` belongs to `surface` itself rather than to something floating over it from inside.
 * @param {HTMLElement} surface
 * @param {EventTarget | null} target
 */
export function isOwnPress(surface, target) {
  const pressed = /** @type {Element | null} */ (target);
  if (pressed?.closest?.(FLOATING)) return false;
  const owner = pressed?.closest?.('dialog');
  return !owner || owner === surface;
}

// Calls `dismiss` with the click when a press starts and ends on the backdrop of `surface`.
/**
 * @param {HTMLElement} surface
 * @param {(event: Event) => void} dismiss
 * @param {() => any} [canDismiss]
 * @param {{ signal?: AbortSignal }} [options]
 */
export function dismissOnBackdrop(surface, dismiss, canDismiss = () => surface.querySelector(':scope > .compact-dialog'), { signal } = {}) {
  /** @type {number | null} */
  let backdropPointer = null;
  let releasedOutside = false;
  /** @param {PointerEvent} event */
  function isOutside(event) {
    // A press on something floating over the dialog, even past its edges, is that thing's to handle.
    if (!isOwnPress(surface, event.target)) return false;
    const { left, right, top, bottom } = surface.getBoundingClientRect();
    return event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom;
  }
  const options = signal ? { capture: true, signal } : true;
  // Touch browsers can retarget a tap near the edge to a control inside the dialog.
  surface.addEventListener('pointerdown', event => {
    if (!event.isPrimary) return;
    releasedOutside = false;
    const onBackdrop = event.button === 0 && canDismiss() && isOutside(event);
    backdropPointer = onBackdrop ? event.pointerId : null;
    if (onBackdrop) event.stopPropagation();
  }, options);
  surface.addEventListener('pointerup', event => {
    if (event.pointerId === backdropPointer) releasedOutside = isOutside(event);
  }, options);
  surface.addEventListener('pointercancel', event => {
    if (event.pointerId === backdropPointer) backdropPointer = null;
  }, options);
  surface.addEventListener('click', event => {
    if (backdropPointer === null || event.detail === 0) return;
    backdropPointer = null;
    event.preventDefault();
    event.stopPropagation();
    if (releasedOutside) dismiss(event);
  }, options);
}

/**
 * A copy of the account panel that is showing, to fade out while the next panel slides in.
 * @param {HTMLDialogElement} dialog
 * @param {Pick<DOMRect, 'left' | 'top'>} from
 */
export function snapshotAccountPanel(dialog, from) {
  const content = /** @type {HTMLElement} */ (dialog.firstElementChild);
  const bounds = content.getBoundingClientRect();
  const body = /** @type {HTMLElement} */ (content.querySelector('.compact-dialog-body'));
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

/**
 * @typedef {'forward' | 'back'} PanelDirection
 * @typedef {ReturnType<typeof snapshotAccountPanel>} OutgoingPanel
 */

/**
 * Returns the animations, so a new navigation can cancel them.
 * @param {HTMLElement} dialog
 * @param {PanelDirection} direction
 * @param {OutgoingPanel | null} outgoing
 */
function animateAccountPanelNavigation(dialog, direction, outgoing) {
  const content = /** @type {HTMLElement} */ (dialog.firstElementChild);
  const width = `${content.getBoundingClientRect().width}px`;
  const slide = direction === 'back' ? -30 : 30;
  const timing = { duration: 260, easing: 'cubic-bezier(.2,.75,.25,1)' };
  // The old page slides away while the new page enters right as it clears, with a slight overlap so the blade never
  // flashes blank mid-transition.
  const exitEnd = .38;
  const enterStart = .26;
  const enter = `${slide}px 0`;
  const motion = [content.animate(outgoing ? [
    { width, opacity: 0, translate: enter },
    { width, opacity: 0, translate: enter, offset: enterStart, easing: 'cubic-bezier(.2,.75,.25,1)' },
    { width, opacity: 1, translate: 'none' },
  ] : { width: [width, width], opacity: [0, 1], translate: [enter, 'none'] }, outgoing ? { ...timing, easing: 'linear' } : timing)];
  if (outgoing) {
    const { layer, opacity, scrollTop, scrollLeft } = outgoing;
    dialog.append(layer);
    /** @type {HTMLElement} */ (layer.querySelector('.compact-dialog-body')).scrollTo({ top: scrollTop, left: scrollLeft, behavior: 'instant' });
    const exit = `${-slide}px 0`;
    const fade = layer.animate([
      { opacity, translate: 'none', easing: easeExit },
      { opacity: 0, translate: exit, offset: exitEnd },
      { opacity: 0, translate: exit },
    ], { ...timing, easing: 'linear', fill: 'forwards' });
    fade.onfinish = () => layer.remove();
    motion.push(fade);
  }
  return motion;
}

/**
 * @typedef {{ id: string, title: string, body: string, confirmLabel: string, danger?: boolean, returnTo?: HTMLElement | null,
 *   onConfirm: () => void }} ConfirmActionOptions A question before something the person can't easily take back. `body` is plain text.
 */

/**
 * @param {HTMLElement} host
 * @param {{ id: string, title: string, body: string, confirmLabel: string, cancelLabel?: string,
 *   confirmAction?: string, onConfirm: () => void, onCancel?: () => void, onMount?: (dialog: HTMLDialogElement) => void,
 *   opener?: HTMLElement | null, danger?: boolean, className?: string }} question
 *
 * Asks on top of `host`, an open dialog, as a draft's discard is asked, so what it shows stays as it was underneath.
 * `body` is plain text. `onConfirm` runs once the question has closed on a yes; on a no, or Escape, `onCancel` runs
 * (defaulting to returning focus to `opener`). Does nothing while `host` is already asking something.
 */
export function confirmOver(host, {
  id, title, body, confirmLabel, cancelLabel = t.cancel, confirmAction = `${id}.confirm`,
  onConfirm, onCancel, onMount, opener = null, danger = true, className = '',
}) {
  if (host.querySelector(':scope > .discard-confirmation')) return;
  const confirmation = document.createElement('dialog');
  confirmation.className = className ? `discard-confirmation ${className}` : 'discard-confirmation';
  confirmation.setAttribute('role', 'alertdialog');
  confirmation.setAttribute('aria-modal', 'true');
  confirmation.setAttribute('aria-labelledby', `${id}-title`);
  confirmation.setAttribute('aria-describedby', `${id}-description`);
  confirmation.innerHTML = compactDialogHTML(title,
    `<p id="${id}-description" class="dialog-description">${e(body)}</p>`,
    `${button('dialog.keep', cancelLabel, null, '', 'autofocus')}${button(confirmAction, confirmLabel, null, danger ? 'danger-text' : '')}`,
    { titleId: `${id}-title` });
  let confirmed = false;
  confirmation.querySelector('[data-action="dialog.keep"]')?.addEventListener('click', event => {
    event.stopPropagation();
    confirmation.close();
  });
  confirmation.querySelector(`[data-action="${confirmAction}"]`)?.addEventListener('click', event => {
    event.stopPropagation();
    confirmed = true;
    confirmation.close();
  });
  confirmation.addEventListener('close', () => {
    confirmation.remove();
    if (confirmed) onConfirm();
    else if (onCancel) onCancel();
    else opener?.focus({ preventScroll: true });
  });
  dismissOnBackdrop(confirmation, () => confirmation.close(), () => true);
  onMount?.(confirmation);
  host.append(confirmation);
  confirmation.showModal();
  return confirmation;
}

/**
 * Pushes a browser history entry for a modal overlay (such as the image viewer or editor) outside Android so
 * the Back button closes the overlay instead of leaving the page.
 * @param {string} stateKey
 * @param {() => void} onBack
 */
export function pushHistoryOverlay(stateKey, onBack) {
  let pushed = false;
  const onPopState = () => {
    if (!window.history?.state?.[stateKey]) onBack();
  };
  if (!isAndroid && window.history && window.navigator?.userActivation?.hasBeenActive !== false) {
    if (!window.history.state?.[stateKey]) {
      window.history.pushState({ ...window.history.state, [stateKey]: true }, '');
    }
    pushed = true;
    window.addEventListener('popstate', onPopState);
  }
  return ({ fromHistory = false, popHistory = true } = {}) => {
    window.removeEventListener('popstate', onPopState);
    if (!fromHistory && popHistory && pushed && window.history?.state?.[stateKey]) {
      pushed = false;
      window.history.back();
    }
  };
}

/** Tracks animated navigation between panels inside a `<dialog>` surface. @param {HTMLDialogElement} surface */
export function createPanelMotionController(surface) {
  /** @type {Animation[]} */
  let animations = [];
  return {
    cancel() {
      for (const animation of animations) animation.cancel();
      animations = [];
      surface.classList.remove('page-moving');
      surface.querySelector(':scope > .account-panel-outgoing')?.remove();
    },
    /** @param {PanelDirection} direction @param {OutgoingPanel | null} outgoing */
    start(direction, outgoing) {
      const motion = animateAccountPanelNavigation(surface, direction, outgoing);
      animations = motion;
      surface.classList.add('page-moving');
      void Promise.allSettled(motion.map(animation => animation.finished)).then(() => {
        if (animations === motion) surface.classList.remove('page-moving');
      });
      return motion;
    },
  };
}

/**
 * Adds `closingClass`, marks the first child inert, awaits the surface's running animations, and closes it if
 * `closingClass` is still set.
 * @param {HTMLDialogElement} surface
 * @param {{ closingClass: string, waitForFrame?: boolean, getAnimations?: () => Animation[],
 *   stillClosing?: () => boolean, onFinish?: () => void }} options
 */
export function animateDialogClose(surface, {
  closingClass,
  waitForFrame = false,
  getAnimations = () => surface.getAnimations({ subtree: true }),
  stillClosing = () => surface.classList.contains(closingClass),
  onFinish = () => surface.close(),
}) {
  surface.classList.add(closingClass);
  const first = /** @type {HTMLElement | null} */ (surface.firstElementChild);
  if (first) first.inert = true;
  const finish = () => {
    if (stillClosing()) onFinish();
  };
  const run = () => {
    const motion = getAnimations();
    if (motion.length) Promise.all(motion.map(animation => animation.finished)).then(finish, finish);
    else finish();
  };
  if (waitForFrame) requestAnimationFrame(run);
  else run();
}

/**
 * Creates a `.popover-backdrop`, appends both backdrop and `menu` to `anchor`'s enclosing `<dialog>` or `body`,
 * positions `menu` inside the viewport (accounting for `--android-bottom-inset`), plays the entrance animation,
 * and sets `aria-expanded` on `trigger` (defaulting to `anchor`).
 * @param {{ anchor: Element, trigger?: Element, menu: HTMLElement, point?: { x: number, y: number } | null,
 *   align?: 'left' | 'right' | 'center', heightCap?: number, preserveFocus?: boolean,
 *   animate?: boolean, onClose: () => void }} options
 */
export function mountPopoverMenu({
  anchor, trigger = anchor, menu, point = null, align = 'right', heightCap = Infinity, preserveFocus = false,
  animate = !prefersReducedMotion(), onClose,
}) {
  const backdrop = document.createElement('div');
  backdrop.className = 'popover-backdrop';
  backdrop.setAttribute('aria-hidden', 'true');
  backdrop.addEventListener('pointerdown', event => event.preventDefault());
  backdrop.addEventListener('contextmenu', event => event.preventDefault());
  backdrop.addEventListener('click', event => {
    event.stopPropagation();
    onClose();
  });
  if (preserveFocus) menu.addEventListener('pointerdown', event => event.preventDefault());
  (anchor.closest('dialog') || document.body).append(backdrop, menu);
  const rect = anchor.getBoundingClientRect();
  const margin = 8, gap = 6;
  const bottomInset = parseFloat(document.documentElement.style.getPropertyValue('--android-bottom-inset')) || 0;
  const viewportBottom = innerHeight - bottomInset;
  const spaceBelow = viewportBottom - rect.bottom - gap - margin;
  const spaceAbove = rect.top - gap - margin;
  const openAbove = !point && Math.min(menu.offsetHeight, heightCap) > spaceBelow && spaceAbove > spaceBelow;
  const available = point ? viewportBottom - 2 * margin : Math.max(0, openAbove ? spaceAbove : spaceBelow);
  const maxH = Math.min(available, heightCap);
  if (Number.isFinite(heightCap) || (menu.offsetHeight > available && available > 0)) {
    menu.style.maxHeight = `${maxH}px`;
  }
  const width = menu.offsetWidth, height = menu.offsetHeight;
  const anchorLeft = align === 'center' ? rect.left + (rect.width - width) / 2
    : align === 'left' ? rect.left
    : rect.right - width;
  const anchorTop = openAbove ? rect.top - height - gap : rect.bottom + gap;
  const left = Math.max(margin, Math.min(innerWidth - width - margin, point?.x ?? anchorLeft));
  const top = Math.max(margin, Math.min(viewportBottom - height - margin, point?.y ?? anchorTop));
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
  const originX = Math.max(0, Math.min(width, (point?.x ?? rect.left + rect.width / 2) - left));
  const originY = point ? Math.max(0, Math.min(height, point.y - top)) : openAbove ? height : 0;
  menu.style.transformOrigin = `${originX}px ${originY}px`;
  const collapsedTransform = `translateY(${originY > height / 2 ? 4 : -4}px) scale(.97)`;
  if (animate) {
    menu.animate([{ opacity: 0, transform: collapsedTransform }, { opacity: 1, transform: 'none' }], {
      duration: 165, easing: ease, fill: 'backwards',
    });
  }
  if (!trigger.matches('summary')) trigger.setAttribute('aria-expanded', 'true');
  return { backdrop, collapsedTransform };
}

/**
 * Handles ArrowUp/ArrowDown/Home/End/Escape/Tab navigation for a mounted popover menu.
 * @param {KeyboardEvent} event
 * @param {HTMLElement} menu
 * @param {() => void} onClose
 */
export function handlePopoverMenuKey(event, menu, onClose) {
  const items = /** @type {HTMLButtonElement[]} */ ([...menu.querySelectorAll('button:not(:disabled)')]);
  const index = items.indexOf(/** @type {HTMLButtonElement} */ (document.activeElement));
  if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
    event.preventDefault();
    event.stopPropagation();
    const next = event.key === 'Home' ? 0
      : event.key === 'End' ? items.length - 1
      : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
    return true;
  }
  if (event.key === 'Escape' || event.key === 'Tab') {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
    }
    onClose();
    return true;
  }
  return false;
}
