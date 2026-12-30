import { uid } from './core.js';
import { keyboardFocus } from './focus.js';
import { copy as t, escapeHTML as e } from './text.js';
import { button, iconButton } from './view.js';
import { ease, easeExit } from './motion.js';

/**
 * @typedef {import('./core.js').Item} Item
 * @typedef {{ listId: string, categoryId: string, toCategoryId: string, index: number }} ListMoveBack Where a moved list goes back to.
 * @typedef {{
 *   taskId: string, categoryId?: string, listId: string, index: number, done?: boolean, parentId?: string | null,
 *   completedIndex?: number, withSubtasks?: boolean, restore?: { index: number, items: Item[] },
 * }} TaskMoveBack Where a moved task goes back to, or the copies to put back when it changed on the way.
 * @typedef {{ categoryId: string, listId: string, index: number, items: Item[] }} ItemsRestore
 *
 * @typedef {object} Toast A notice, or with `undoAction` what the person did and can undo. The fields after `action` are what Undo needs.
 * @property {string} message
 * @property {boolean} [error]
 * @property {boolean} [wrap] Lets a long message take more than one line.
 * @property {boolean} [timed] Leaves on its own.
 * @property {boolean} [kept] Stays through what only tidies the toasts away.
 * @property {boolean} [spinner]
 * @property {boolean} [inCategoryManager]
 * @property {HTMLDialogElement | null} [host] The open dialog it is shown in.
 * @property {{ name: string, label: string, id?: string }} [action]
 * @property {string} [undoAction]
 * @property {string} [undoMessage]
 * @property {symbol | null} [historyToken] The undo history entry for the same change.
 * @property {string} [deletedId]
 * @property {string[]} [deletedIds]
 * @property {{ categoryId: string, listId: string }} [archivedList]
 * @property {string[]} [archivedListIds]
 * @property {boolean} [archivedCategory]
 * @property {ListMoveBack | null} [listMove]
 * @property {ListMoveBack[]} [listMoves]
 * @property {TaskMoveBack[]} [taskMoves]
 * @property {{ categoryId: string, selected: boolean, archivedListIds: string[] }} [archiveUndo]
 * @property {{ categoryId: string, listId?: string, listIds?: string[] }} [archiveListUndo]
 * @property {{ categoryId: string, listId: string, items: { index: number, task: Item }[] }} [completedRestore]
 * @property {{ taskId: string, reminder: import('./reminder-format.js').Reminder }} [reminderRestore]
 * @property {ItemsRestore} [restore]
 * @property {ItemsRestore[]} [restores]
 * @property {{ categoryId: string, listId: string, taskId: string, image: import('./core.js').ImageRef, index: number }} [imageRestore]
 * @property {{ categoryId: string, image: import('./core.js').ImageRef, from: PictureMoveEnd & { index: number, emptied: boolean }, to: PictureMoveEnd & { created?: boolean } }} [pictureMove]
 * @property {boolean} [pending] Set while it waits for the motion of its change.
 * @property {number} [timeRemaining]
 * @property {() => void} [stopTimer]
 *
 * @typedef {{ listId: string, taskId: string }} PictureMoveEnd Where a moved picture was, or went.
 *
 * @typedef {ReturnType<typeof createToasts>} Toasts
 */

/** @param {Toast} toast @param {string} messageId */
function toastHTML(toast, messageId) {
  const description = `aria-describedby="${messageId}"`;
  return `${toast.spinner ? '<span class="toast-spinner" aria-hidden="true"></span>' : ''}<span id="${messageId}"${toast.error || toast.listMove || toast.wrap ? ' class="toast-wrap-message"' : ''}>${e(toast.message)}</span>
    ${toast.undoAction ? button(toast.undoAction, t.undo, null, 'toast-undo', description) : ''}
    ${toast.action ? button(toast.action.name, toast.action.label, null, 'toast-undo', `${description}${toast.action.id ? ` data-id="${e(toast.action.id)}"` : ''}`) : ''}
    ${iconButton('toast.close', t.dismiss, 'close', description, null)}`;
}

/**
 * @param {{
 *   notification: HTMLElement, app: HTMLElement, categoryManager: HTMLDialogElement, reducedMotion: () => boolean,
 *   hideTooltip: (scope?: Element) => void,
 *   placeOutgoingSurface: (outgoing: HTMLElement, bounds: DOMRect, className: string, anchor?: Element) => void,
 *   fallbackFocus: () => HTMLElement | null | undefined, managerFocus: () => HTMLElement | null | undefined,
 * }} deps
 */
export function createToasts({ notification, app, categoryManager, reducedMotion, hideTooltip, placeOutgoingSurface, fallbackFocus, managerFocus }) {
  const notificationHome = /** @type {HTMLElement} */ (notification.parentElement);
  /** @type {Map<Toast, HTMLElement>} */
  const toastElements = new Map();
  const toastLimit = 3;
  // Undo needs time to read what happened, decide and reach the button; a confirmation only needs reading.
  const undoToastDuration = 6_000;
  const timedToastDuration = 3_000;
  /** @type {Toast | null} */
  let toast = null;
  /** @type {Toast[]} */
  let undoToasts = [];

  /** @param {Toast | null} entry */
  function show(entry) {
    if (entry && entry.inCategoryManager === undefined) entry.inCategoryManager = categoryManager.open;
    toast = entry;
    renderToast();
  }

  /** @param {Toast} entry */
  function dismissEntry(entry) {
    if (toast === entry) {
      toast = null;
      renderToast();
      return;
    }
    const next = undoToasts.filter(item => item !== entry);
    if (next.length !== undoToasts.length) {
      undoToasts = next;
      renderToast();
    }
  }

  // A notice marked `kept` tells the person something they may need to act on, as a clash in a shared list: it
  // stays through what only tidies the toasts away, changes arriving from sync or a change of category, and
  // goes when they dismiss it, when another notice takes its place, or when everything is cleared.
  // `keepTimed` also keeps a confirmation that leaves on its own timer.
  /** @param {(entry: Toast) => unknown} [keepUndo] @param {{ keepTimed?: boolean }} [options] */
  function clear(keepUndo, { keepTimed = false } = {}) {
    if (!keepUndo || !(toast?.kept || (keepTimed && toast?.timed))) toast = null;
    undoToasts = keepUndo ? undoToasts.filter(keepUndo) : [];
  }

  // A change that went through takes away a notice that one was refused.
  function clearError() {
    if (!toast?.error) return;
    toast = null;
    renderToast();
  }

  /** @param {Toast | null | undefined} banner @param {Toast | null} [dismissed] */
  function stage(banner, dismissed) {
    if ((toast?.error || banner) && !(toast?.kept && banner?.undoAction)) toast = null;
    if (dismissed) undoToasts = undoToasts.filter(entry => entry !== dismissed);
    if (!banner) return;
    if (banner.inCategoryManager === undefined) banner.inCategoryManager = categoryManager.open;
    banner.pending = true;
    if (banner.undoAction) undoToasts.unshift(banner);
    else toast = banner;
  }

  /** @param {Toast} banner @param {string | null} [focus] @param {Element | null} [focused] */
  function reveal(banner, focus, focused) {
    if (banner.undoAction ? !undoToasts.includes(banner) : toast !== banner) return false;
    banner.pending = false;
    let visible = 0;
    undoToasts = undoToasts.filter(entry => entry.pending || ++visible <= toastLimit);
    renderToast();
    if (banner.undoAction && !undoToasts.includes(banner)) return false;
    if (focus) requestAnimationFrame(() => {
      const active = document.activeElement;
      const element = toastElements.get(banner);
      if (element && (active === focused || (active === document.body && !focused?.isConnected))) {
        const scope = banner.undoAction ? element : document;
        /** @type {HTMLElement | null} */ (scope.querySelector(focus))?.focus({ preventScroll: true });
      }
    });
    return true;
  }

  function renderToast() {
    // A notice about something done in a dialog is shown in it, over the modal, and at the bottom of the screen
    // once the dialog closes.
    for (const entry of [toast, ...undoToasts]) if (entry?.host && !entry.host.open) entry.host = null;
    const entries = [...(toast ? [toast] : []), ...undoToasts].filter(entry => !entry.pending).slice(0, toastLimit);
    const wasInManager = notification.parentElement !== notificationHome;
    const host = entries.find(entry => entry.host)?.host ?? null;
    const categoryActions = !host && categoryManager.open && entries.length && (wasInManager || entries.some(entry => entry.inCategoryManager))
      ? categoryManager.querySelector('.dialog-actions') : null;
    const sameSurface = notification.parentElement === (host ?? categoryActions?.parentElement ?? notificationHome);
    const changed = entries.length !== toastElements.size
      || entries.some((entry, index) => toastElements.get(entry) !== notification.children[index]);
    const before = !reducedMotion() && changed
      ? new Map(Array.from(toastElements.values(), element => [
        element, { bounds: element.getBoundingClientRect(), opacity: getComputedStyle(element).opacity },
      ])) : null;
    const exitAnchor = wasInManager && notification.parentElement ? notification.parentElement : app;
    if (host) {
      if (notification.parentElement !== host) host.append(notification);
    } else if (categoryActions) {
      if (notification.nextElementSibling !== categoryActions) categoryActions.before(notification);
    } else if (notification.parentElement !== notificationHome) notificationHome.append(notification);
    if (!changed && sameSurface) return;
    for (const [entry, element] of toastElements) {
      if (entries.includes(entry)) continue;
      entry.stopTimer?.();
      hideTooltip(element);
      toastElements.delete(entry);
      const previous = before?.get(element);
      if (previous?.bounds.width) fadeToast(element, previous, exitAnchor);
      else element.remove();
    }
    for (const [index, entry] of entries.entries()) {
      let element = toastElements.get(entry);
      const entering = !element;
      if (!element) {
        element = document.createElement('div');
        element.className = 'toast';
        element.innerHTML = toastHTML(entry, `toast-message-${uid()}`);
        toastElements.set(entry, element);
      }
      const position = notification.children[index];
      if (element !== position) notification.insertBefore(element, position || null);
      // Confirmations marked timed leave on a timer too, a shorter one than undo toasts'.
      if (entering && (entry.undoAction || entry.timed)) startUndoToastTimer(entry, element);
    }
    /** @type {[HTMLElement, DOMRect][]} */
    const slides = [];
    for (const element of toastElements.values()) {
      element.getAnimations().find(animation => animation.id === 'toast-slide')?.cancel();
      const previous = sameSurface && before?.get(element)?.bounds;
      if (previous) slides.push([element, previous]);
    }
    for (const [element, previous] of slides) {
      const bounds = element.getBoundingClientRect();
      const shift = previous.top - bounds.top;
      if (shift) {
        const slide = element.animate({ transform: [`translateY(${shift}px)`, 'none'] }, {
          duration: 240, easing: ease,
        });
        slide.id = 'toast-slide';
      }
    }
  }

  /** @param {HTMLElement} element @param {{ bounds: DOMRect, opacity: string }} previous @param {Element} anchor */
  function fadeToast(element, { bounds, opacity }, anchor) {
    // Continue from the on-screen opacity and free the grid slot immediately.
    element.getAnimations().forEach(animation => animation.cancel());
    placeOutgoingSurface(element, bounds, 'toast-outgoing', anchor);
    const fade = element.animate(
      { opacity: [Number(opacity), 0], transform: ['none', 'translateY(4px) scale(.97)'] },
      { duration: 160, easing: easeExit, fill: 'forwards' },
    );
    const remove = () => element.remove();
    fade.finished.then(remove, remove);
  }

  /** @param {Toast} entry @param {HTMLElement} element */
  function startUndoToastTimer(entry, element) {
    const events = new AbortController();
    const options = { signal: events.signal };
    let remaining = entry.timeRemaining ?? (entry.undoAction || entry.kept ? undoToastDuration : timedToastDuration);
    let hovering = document.documentElement.classList.contains('mouse-hover') && element.matches(':hover');
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timeout;
    let startedAt = 0;

    function pause() {
      if (timeout === undefined) return;
      clearTimeout(timeout);
      timeout = undefined;
      remaining = Math.max(0, remaining - (performance.now() - startedAt));
    }

    function update() {
      if (events.signal.aborted) return;
      const focused = document.activeElement;
      if (document.hidden || hovering || (focused && element.contains(focused) && focused.matches(keyboardFocus))) {
        pause();
      } else if (timeout === undefined) {
        startedAt = performance.now();
        timeout = setTimeout(() => dismissToast(entry), remaining);
      }
    }

    for (const type of /** @type {const} */ (['pointerenter', 'pointerleave'])) {
      element.addEventListener(type, event => {
        if (event.pointerType !== 'mouse' && event.pointerType !== 'pen') return;
        hovering = type === 'pointerenter';
        update();
      }, options);
    }
    element.addEventListener('focusin', update, options);
    element.addEventListener('focusout', () => queueMicrotask(update), options);
    document.addEventListener('visibilitychange', update, options);
    entry.stopTimer = () => {
      events.abort();
      pause();
      entry.timeRemaining = remaining;
      delete entry.stopTimer;
    };
    update();
  }

  /** @param {Toast | null | undefined} entry */
  function dismissToast(entry) {
    const element = entry && toastElements.get(entry);
    if (!element) return;
    if (entry === toast) toast = null;
    else undoToasts = undoToasts.filter(banner => banner !== entry);
    if (element.contains(document.activeElement)) {
      const focus = categoryManager.contains(element) ? managerFocus() : fallbackFocus();
      focus?.focus({ preventScroll: true });
    }
    renderToast();
  }

  function dismissUndoToasts() {
    if (!undoToasts.length) return;
    undoToasts = [];
    renderToast();
  }

  /** @param {Element} target */
  function toastFor(target) {
    const element = target.closest('.toast');
    for (const [entry, node] of toastElements) {
      if (node === element) return entry;
    }
  }

  return {
    render: renderToast,
    show,
    dismissEntry,
    clearError,
    stage,
    reveal,
    clear,
    dismiss: dismissToast,
    dismissUndo: dismissUndoToasts,
    forTarget: toastFor,
    findUndo: (/** @type {(entry: Toast) => boolean} */ predicate) => undoToasts.find(predicate),
  };
}
