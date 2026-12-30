// List scrolling: the custom scrollbar where the browser has no thin one,
// and the space that keeps the last tasks clear of the floating notice.
import { prefersReducedMotion, scrollToOpened } from './motion.js';
import { updateNoteClamps } from './note-clamp.js';

// Firefox draws the board's own list scrollbar, styled through its range thumb.
const hasListScrollbar = globalThis.CSS?.supports('selector(::-moz-range-thumb)');
// Blink/WebKit don't repaint ::-webkit-scrollbar-thumb during CSS @property transitions,
// so hover scrollbars fade by animating --list-scrollbar-opacity inline on each frame.
const hasWebkitScrollbar = Boolean(globalThis.CSS?.supports?.('selector(::-webkit-scrollbar-thumb)'));
const anyHoverQuery = globalThis.matchMedia?.('(any-hover: hover)');
const forcedColorsNoneQuery = globalThis.matchMedia?.('(forced-colors: none)');
const touchScrollbarQuery = globalThis.matchMedia?.('(any-hover: none) and (pointer: coarse), (width <= 720px), (pointer: coarse) and (height <= 540px)');
/** @type {WeakMap<HTMLElement, ReturnType<typeof setTimeout>>} */
const touchScrollTimers = new WeakMap();
// Distance over which the list header's drop shadow fades in as the list scrolls.
const HEADER_SHADOW_DISTANCE = 32;
// Height of the soft alpha fade at the bottom edge of a list when more cards lie below.
const BOTTOM_FADE_HEIGHT = 32;
// The space between the sidebar and the first list (--board-gutter on desktop).
const SIDEBAR_GAP = 18;
const TOUCH_SCROLLBAR_HIDE_MS = 600;
const SCROLLBAR_FADE_IN_MS = 150;
const SCROLLBAR_FADE_OUT_MS = 200;
const SCROLLBAR_COLLAPSE_FADE_MS = 120;
/** @type {WeakMap<HTMLElement, { raf: number, value: number, target: number }>} */
const scrollbarFades = new WeakMap();
/** @type {WeakMap<HTMLElement, number>} */
const scrollbarValues = new WeakMap();
/** @type {WeakMap<HTMLElement, symbol>} */
const completedToggleTokens = new WeakMap();
/** @type {WeakMap<HTMLElement, string>} */
const collapsedThumbHeights = new WeakMap();
/** @type {WeakMap<HTMLElement, boolean>} */
const cachedOverflow = new WeakMap();

/** @param {HTMLElement} scroller */
function cancelScrollbarFade(scroller) {
  const state = scrollbarFades.get(scroller);
  if (!state) return undefined;
  cancelAnimationFrame(state.raf);
  scrollbarFades.delete(scroller);
  scrollbarValues.set(scroller, state.value);
  return state;
}

/** @param {HTMLElement} scroller */
function clearScrollbarFade(scroller) {
  cancelScrollbarFade(scroller);
  scrollbarValues.delete(scroller);
  scroller.style.removeProperty('--list-scrollbar-opacity');
}

/**
 * Checks whether a hover-reveal scrollbar should currently be visible for its container. A list's shows only over
 * its cards: the wheel doesn't scroll them from its header.
 * @param {HTMLElement} scroller
 * @param {Element} container
 */
function shouldRevealScrollbar(scroller, container) {
  const root = scroller.ownerDocument?.documentElement;
  if (!root) return false;
  if (container.classList?.contains('drop-placeholder') || container.classList?.contains('drag-ghost')) {
    return false;
  }
  if (scroller.classList.contains('completed-expanding') || scroller.classList.contains('completed-collapsing')) {
    return false;
  }
  const hoverArea = scroller.matches('.list-body') ? scroller : container;
  const hovered = root.classList.contains('mouse-hover') && hoverArea.matches(':hover');
  if (hovered) return true;
  if (root.classList.contains('pointer-focus')) return false;
  return scroller.matches('.list-body')
    ? container.matches(':has(:focus-visible)')
    : scroller.matches(':has(:focus-visible)');
}

/** @param {HTMLElement} body */
function currentScrollbarOpacity(body) {
  if (hasWebkitScrollbar) {
    const active = scrollbarFades.get(body);
    if (active) return active.value;
    const tracked = scrollbarValues.get(body);
    if (tracked !== undefined) return tracked;
    const inline = parseFloat(body.style?.getPropertyValue?.('--list-scrollbar-opacity') ?? '');
    return Number.isFinite(inline) ? inline : 0;
  }
  if (typeof getComputedStyle === 'function') {
    const computed = parseFloat(getComputedStyle(body)?.getPropertyValue?.('--list-scrollbar-opacity') ?? '');
    if (Number.isFinite(computed)) return computed;
  }
  return 0;
}

/**
 * Fades a dragged list ghost's scrollbar out from the source list's current opacity and resets
 * the hidden placeholder list to 0 so it can fade back in on drop if hovered.
 * @param {Element | null | undefined} sourceList
 * @param {Element | null | undefined} ghostList
 */
export function fadeOutListDragScrollbar(sourceList, ghostList) {
  const sourceBody = /** @type {HTMLElement | null} */ (sourceList?.querySelector?.('.list-body'));
  const ghostBody = /** @type {HTMLElement | null} */ (ghostList?.querySelector?.('.list-body'));
  if (!sourceBody?.style || !ghostBody?.style) return;
  const startOpacity = currentScrollbarOpacity(sourceBody);
  clearScrollbarFade(sourceBody);
  scrollbarValues.set(sourceBody, 0);
  if (startOpacity <= 0.001
    || !anyHoverQuery?.matches
    || (forcedColorsNoneQuery && !forcedColorsNoneQuery.matches)
    || prefersReducedMotion()) {
    clearScrollbarFade(ghostBody);
    scrollbarValues.set(ghostBody, 0);
    return;
  }
  if (hasWebkitScrollbar) {
    if (cachedOverflow.has(sourceBody)) cachedOverflow.set(ghostBody, Boolean(cachedOverflow.get(sourceBody)));
    scrollbarValues.set(ghostBody, startOpacity);
    animateScrollbarOpacity(ghostBody, 0, SCROLLBAR_FADE_OUT_MS);
    return;
  }
  ghostBody.style.setProperty('--list-scrollbar-opacity', startOpacity.toFixed(3));
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      if (!ghostBody.isConnected) return;
      requestAnimationFrame(() => {
        if (ghostBody.isConnected) ghostBody.style.removeProperty('--list-scrollbar-opacity');
      });
    });
  } else {
    ghostBody.style.removeProperty('--list-scrollbar-opacity');
  }
}

/**
 * Syncs a list's hover-reveal scrollbar after a drag settles, including across animation frames
 * while the browser recomputes `:hover` after removing `.drop-placeholder` (`visibility: hidden`).
 * @param {Element | null | undefined} list
 */
export function syncDroppedListScrollbar(list) {
  if (!hasWebkitScrollbar || !list?.querySelector) return;
  /** @param {Element | null | undefined} el */
  const syncElement = el => {
    if (!el?.isConnected) return;
    const body = /** @type {HTMLElement | null} */ (el.querySelector('.list-body'));
    if (body?.style) syncHoverScrollbar(body, el);
  };
  const sync = () => {
    syncElement(list);
    const hovered = list.ownerDocument?.querySelector?.('.list:hover');
    if (hovered && hovered !== list) syncElement(hovered);
  };
  sync();
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      sync();
      requestAnimationFrame(sync);
    });
  }
}

/**
 * Smoothly animates `--list-scrollbar-opacity` on a ::-webkit-scrollbar scroller toward `target` (0 or 1).
 * @param {HTMLElement} scroller
 * @param {number} target
 * @param {number} duration
 */
function animateScrollbarOpacity(scroller, target, duration) {
  if (!hasWebkitScrollbar || typeof requestAnimationFrame !== 'function') return;
  if (!anyHoverQuery?.matches || (forcedColorsNoneQuery && !forcedColorsNoneQuery.matches) || prefersReducedMotion()) {
    clearScrollbarFade(scroller);
    return;
  }
  const hasOverflow = cachedOverflow.get(scroller);
  if (hasOverflow !== undefined ? !hasOverflow : scroller.scrollHeight <= scroller.clientHeight) {
    clearScrollbarFade(scroller);
    return;
  }
  const prev = cancelScrollbarFade(scroller);
  const current = prev ? prev.value : scrollbarValues.get(scroller);
  if (current === undefined && target === 0) {
    scrollbarValues.set(scroller, 0);
    scroller.style.removeProperty('--list-scrollbar-opacity');
    return;
  }
  if (current !== undefined && Math.abs(current - target) < 0.001) {
    scrollbarValues.set(scroller, target);
    if (target === 1) scroller.style.setProperty('--list-scrollbar-opacity', '1');
    else scroller.style.removeProperty('--list-scrollbar-opacity');
    return;
  }
  const from = current !== undefined ? current : 0;
  const distance = Math.abs(target - from);
  if (distance < 0.001) {
    scrollbarValues.set(scroller, target);
    if (target === 1) scroller.style.setProperty('--list-scrollbar-opacity', '1');
    else scroller.style.removeProperty('--list-scrollbar-opacity');
    return;
  }
  const totalMs = Math.max(16, duration * distance);
  const startTime = performance.now();
  /** @type {{ raf: number, value: number, target: number }} */
  const state = { raf: 0, value: from, target };
  scrollbarFades.set(scroller, state);
  scrollbarValues.set(scroller, from);
  scroller.style.setProperty('--list-scrollbar-opacity', from.toFixed(3));
  /** @param {number} now */
  const step = now => {
    if (scrollbarFades.get(scroller) !== state || !scroller.isConnected) {
      scrollbarFades.delete(scroller);
      return;
    }
    const progress = Math.min(1, (now - startTime) / totalMs);
    const eased = progress * progress * (3 - 2 * progress);
    const value = from + (target - from) * eased;
    state.value = value;
    scrollbarValues.set(scroller, value);
    if (progress >= 1) {
      scrollbarFades.delete(scroller);
      scrollbarValues.set(scroller, target);
      if (target === 1) scroller.style.setProperty('--list-scrollbar-opacity', '1');
      else scroller.style.removeProperty('--list-scrollbar-opacity');
      return;
    }
    scroller.style.setProperty('--list-scrollbar-opacity', value.toFixed(3));
    state.raf = requestAnimationFrame(step);
  };
  state.raf = requestAnimationFrame(step);
}

/**
 * Updates a hover-reveal scrollbar's fade animation to match its container's current hover/focus state.
 * @param {HTMLElement | null | undefined} scroller
 * @param {Element | null | undefined} container
 */
function syncHoverScrollbar(scroller, container) {
  if (!hasWebkitScrollbar || !scroller || !container) return;
  if (scroller.classList.contains('completed-expanding')) {
    clearScrollbarFade(scroller);
    scrollbarValues.set(scroller, 0);
    return;
  }
  const reveal = shouldRevealScrollbar(scroller, container);
  const target = reveal ? 1 : 0;
  const prev = scrollbarFades.get(scroller);
  if (prev && prev.target === target) return;
  if (!prev && scrollbarValues.get(scroller) === target) return;
  animateScrollbarOpacity(scroller, target, reveal ? SCROLLBAR_FADE_IN_MS : SCROLLBAR_FADE_OUT_MS);
}

/**
 * Smoothly fades hover-revealed ::-webkit-scrollbar thumbs in and out for lists and the sidebar category list.
 * @param {Document} [doc]
 */
export function observeHoverScrollbars(doc = document) {
  if (!hasWebkitScrollbar || !doc?.addEventListener) return () => {};
  /**
   * @param {EventTarget | null} target
   * @param {EventTarget | null} relatedTarget
   */
  const syncOnBoundary = (target, relatedTarget) => {
    if (!(target instanceof Element)) return;
    const related = relatedTarget instanceof Node ? relatedTarget : null;
    const list = target.closest('.list');
    if (list && (!related || !list.contains(related))) {
      syncHoverScrollbar(/** @type {HTMLElement | null} */ (list.querySelector(':scope > .list-body')), list);
    }
    const sidebar = target.closest('.sidebar');
    if (sidebar && (!related || !sidebar.contains(related))) {
      syncHoverScrollbar(/** @type {HTMLElement | null} */ (sidebar.querySelector('.category-tabs')), sidebar);
    }
  };
  /** @param {PointerEvent} event */
  const onPointerOver = event => {
    if (event.pointerType === 'touch') return;
    syncOnBoundary(event.target, event.relatedTarget);
  };
  /** @param {PointerEvent} event */
  const onPointerOut = event => {
    if (event.pointerType === 'touch') return;
    syncOnBoundary(event.target, event.relatedTarget);
  };
  /** @param {PointerEvent} event */
  const onPointerMove = event => {
    if (event.pointerType === 'touch' || !(event.target instanceof Element)) return;
    const list = event.target.closest('.list');
    if (list) syncHoverScrollbar(/** @type {HTMLElement | null} */ (list.querySelector(':scope > .list-body')), list);
    const sidebar = event.target.closest('.sidebar');
    if (sidebar) syncHoverScrollbar(/** @type {HTMLElement | null} */ (sidebar.querySelector('.category-tabs')), sidebar);
  };
  /** @param {FocusEvent} event */
  const onFocusIn = event => syncOnBoundary(event.target, event.relatedTarget);
  /** @param {FocusEvent} event */
  const onFocusOut = event => syncOnBoundary(event.target, event.relatedTarget);
  doc.addEventListener('pointerover', onPointerOver, true);
  doc.addEventListener('pointerout', onPointerOut, true);
  doc.addEventListener('pointermove', onPointerMove, { capture: true, passive: true });
  doc.addEventListener('focusin', onFocusIn, true);
  doc.addEventListener('focusout', onFocusOut, true);
  return () => {
    doc.removeEventListener('pointerover', onPointerOver, true);
    doc.removeEventListener('pointerout', onPointerOut, true);
    doc.removeEventListener('pointermove', onPointerMove, true);
    doc.removeEventListener('focusin', onFocusIn, true);
    doc.removeEventListener('focusout', onFocusOut, true);
  };
}

/** @param {HTMLElement} body */
function clearCompletedToggle(body) {
  completedToggleTokens.delete(body);
  const wasCollapsing = body.classList.contains('completed-collapsing');
  body.classList.remove('completed-expanding', 'completed-collapsing');
  if (wasCollapsing && hasListScrollbar) {
    const control = /** @type {HTMLInputElement | null} */ (body.querySelector('.list-scrollbar'));
    const thumbHeight = control ? collapsedThumbHeights.get(control) : undefined;
    if (control && thumbHeight) {
      collapsedThumbHeights.delete(control);
      if (!control.hidden) control.style.setProperty('--list-thumb-height', thumbHeight);
    }
  }
  syncHoverScrollbar(body, body.parentElement);
}

/** @param {Element} section */
function completedTransitions(section) {
  if (typeof section.getAnimations !== 'function') return [];
  const toggle = section.querySelector(':scope > .completed-toggle');
  const tasks = section.querySelector(':scope > .completed-task-list');
  const more = section.querySelector(':scope > .completed-more');
  return section.getAnimations({ subtree: true }).filter(animation => {
    const property = /** @type {CSSTransition} */ (animation).transitionProperty;
    const target = /** @type {KeyframeEffect | null} */ (animation.effect)?.target;
    return (target === section && property === 'grid-template-rows')
      || (target === toggle && property === 'transform')
      || (target === tasks && property === 'translate')
      || (target === more && property === 'height');
  });
}

/**
 * Hides or fades out a list's scrollbar before `<details class="completed-section">` flips `open`,
 * so the first frame of expanding never shows a shrinking thumb.
 * @param {HTMLDetailsElement | null | undefined} section
 */
export function prepareCompletedToggle(section) {
  const body = /** @type {HTMLElement | null | undefined} */ (section?.closest('.list-body'));
  if (!section || !body) return;
  if (prefersReducedMotion()) {
    clearCompletedToggle(body);
    return;
  }
  const expanding = !section.open;
  const token = Symbol();
  completedToggleTokens.set(body, token);
  body.classList.toggle('completed-expanding', expanding);
  body.classList.toggle('completed-collapsing', !expanding);
  if (expanding) {
    clearScrollbarFade(body);
    scrollbarValues.set(body, 0);
  } else {
    animateScrollbarOpacity(body, 0, SCROLLBAR_COLLAPSE_FADE_MS);
  }
  setTimeout(() => {
    if (completedToggleTokens.get(body) === token && section.open !== expanding) clearCompletedToggle(body);
  }, 0);
}

/**
 * Scrolls a list down when its Completed section opens so the newly revealed tasks come into view
 * without pushing the Completed header past the top of the list.
 * @param {HTMLDetailsElement | null | undefined} section
 */
export function revealOpenedCompleted(section) {
  const body = /** @type {HTMLElement | null | undefined} */ (section?.closest('.list-body'));
  if (!section?.open || !body || !section.isConnected || !body.isConnected) return;
  if (section.classList.contains('holds-search-target')
    || globalThis.document?.body?.classList.contains('has-task-drag-ghost')) return;
  const toggle = section.querySelector(':scope > .completed-toggle');
  if (!toggle) return;
  scrollToOpened(section, toggle, body);
}

/**
 * Keeps a list's scrollbar hidden until its Completed section finishes expanding (then fades it in),
 * and fades the scrollbar out while the section collapses.
 * @param {HTMLDetailsElement | null | undefined} section
 */
export function syncCompletedToggle(section) {
  const body = /** @type {HTMLElement | null | undefined} */ (section?.closest('.list-body'));
  if (!section || !body) return;
  const shouldReveal = section.open
    && !section.classList.contains('holds-search-target')
    && !section.parentElement?.classList.contains('is-moving')
    && !document.body?.classList.contains('has-task-drag-ghost');
  const scheduleReveal = () => {
    if (!shouldReveal) return;
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => revealOpenedCompleted(section));
    else revealOpenedCompleted(section);
  };
  if (prefersReducedMotion()
    || section.classList.contains('holds-search-target')
    || section.parentElement?.classList.contains('is-moving')
    || document.body?.classList.contains('has-task-drag-ghost')) {
    clearCompletedToggle(body);
    scheduleReveal();
    return;
  }
  const transitions = completedTransitions(section);
  if (!transitions.length) {
    clearCompletedToggle(body);
    scheduleReveal();
    return;
  }
  const token = Symbol();
  completedToggleTokens.set(body, token);
  body.classList.toggle('completed-expanding', section.open);
  body.classList.toggle('completed-collapsing', !section.open);
  Promise.allSettled(transitions.map(animation => animation.finished)).then(() => {
    if (completedToggleTokens.get(body) === token) {
      clearCompletedToggle(body);
      if (shouldReveal) revealOpenedCompleted(section);
    }
  });
  setTimeout(() => {
    if (completedToggleTokens.get(body) === token) {
      clearCompletedToggle(body);
      if (shouldReveal) revealOpenedCompleted(section);
    }
  }, 500);
}

// Reading layout after a style change makes the browser lay out the whole board again, so
// updates for many lists measure them all first and then apply the styles.
/** @param {HTMLElement} body */
function measureListScroll(body) {
  const { parentElement: list, scrollTop } = body;
  const control = hasListScrollbar ? /** @type {HTMLInputElement | null} */ (body.querySelector('.list-scrollbar')) : null;
  const overflowing = Boolean(list?.hasAttribute('data-overflowing'));
  const limit = control && !control.hidden ? Number(control.max) : Math.max(0, body.scrollHeight - body.clientHeight);
  return { list, body, control, scrollTop, limit, overflowing };
}

/** @param {HTMLElement} list @param {HTMLElement} body @param {number} limit @param {number} scrollTop */
function applyScrollEdgeIndicators(list, body, limit, scrollTop) {
  const headShadow = String(Math.min(1, Math.max(0, scrollTop) / HEADER_SHADOW_DISTANCE));
  if ((list.style.getPropertyValue('--list-head-shadow') || '0') !== headShadow) list.style.setProperty('--list-head-shadow', headShadow);
  const remaining = Math.max(0, limit - scrollTop);
  const footShadow = limit > 0 ? String(Math.min(1, remaining / HEADER_SHADOW_DISTANCE)) : '0';
  if ((list.style.getPropertyValue('--list-foot-shadow') || '0') !== footShadow) list.style.setProperty('--list-foot-shadow', footShadow);
  if (!body?.style) return;
  const fade = limit > 0 ? Math.min(BOTTOM_FADE_HEIGHT, remaining) : 0;
  if (fade > 0.5) {
    const value = `${fade.toFixed(1)}px`;
    if (body.style.getPropertyValue('--list-bottom-fade') !== value) body.style.setProperty('--list-bottom-fade', value);
    body.toggleAttribute?.('data-bottom-fade', true);
  } else {
    if (body.style.getPropertyValue('--list-bottom-fade')) body.style.removeProperty('--list-bottom-fade');
    body.toggleAttribute?.('data-bottom-fade', false);
  }
}

/** @param {ReturnType<typeof measureListScroll>} measurement */
function applyListScroll({ list, body, control, scrollTop, limit, overflowing }) {
  if (!list) return;
  applyScrollEdgeIndicators(list, body, limit, scrollTop);
  if (control) control.value = String(Math.round(scrollTop));
  if (overflowing) list.style.setProperty('--list-scroll-remaining', `${Math.max(0, limit - scrollTop)}px`);
}

/** @param {HTMLElement} body */
function showTouchScrollbar(body) {
  if (!touchScrollbarQuery?.matches) return;
  const thumb = /** @type {HTMLElement | null} */ (body.querySelector('.list-touch-scrollbar'));
  if (!thumb) return;
  const { clientHeight, scrollHeight, scrollTop } = body;
  const limit = scrollHeight - clientHeight;
  if (clientHeight <= 0 || limit <= 0) {
    body.classList.remove('is-scrolling');
    return;
  }
  const paddingBottom = parseFloat(getComputedStyle(body).paddingBottom) || 0;
  const trackTop = thumb.parentElement ? (parseFloat(getComputedStyle(thumb.parentElement).top) || 0) : 0;
  const trackH = Math.max(0, clientHeight - paddingBottom - trackTop);
  if (trackH <= 0) {
    body.classList.remove('is-scrolling');
    return;
  }
  const thumbH = Math.min(trackH, Math.max(24, trackH * (clientHeight / scrollHeight)));
  const fraction = Math.max(0, Math.min(1, scrollTop / limit));
  const thumbTop = (trackH - thumbH) * fraction;
  thumb.style.setProperty('--touch-thumb-height', `${thumbH}px`);
  thumb.style.setProperty('--touch-thumb-top', `${thumbTop}px`);
  body.classList.add('is-scrolling');
  const prev = touchScrollTimers.get(body);
  if (prev !== undefined) clearTimeout(prev);
  touchScrollTimers.set(body, setTimeout(() => {
    touchScrollTimers.delete(body);
    body.classList.remove('is-scrolling');
  }, TOUCH_SCROLLBAR_HIDE_MS));
}

/** @param {HTMLElement} body */
export function updateListScroll(body) {
  applyListScroll(measureListScroll(body));
  showTouchScrollbar(body);
}

/** @param {Element | null} board */
export function updateBoardScroll(board) {
  const sidebar = /** @type {HTMLElement | null} */ (document.querySelector('.sidebar'));
  if (!sidebar) return;
  // The sidebar's shadow comes in as the board scrolls sideways, and is whole once the first list reaches the sidebar.
  const shadow = String(board ? Math.min(1, Math.max(0, board.scrollLeft) / SIDEBAR_GAP) : 0);
  if ((sidebar.style.getPropertyValue('--sidebar-shadow') || '0') !== shadow) {
    sidebar.style.setProperty('--sidebar-shadow', shadow);
  }
}

/** @param {HTMLElement[]} bodies */
function updateListScrolls(bodies) {
  for (const measurement of bodies.map(measureListScroll)) applyListScroll(measurement);
}

/**
 * Restores list scroll positions, scoped to `listIds` when provided.
 * @param {Element} board
 * @param {Map<string, number>} offsets
 * @param {Iterable<string>} [listIds]
 */
export function restoreListScroll(board, offsets, listIds) {
  /** @type {HTMLElement[]} */
  const bodies = [];
  if (listIds) {
    for (const id of new Set(listIds)) {
      const body = /** @type {HTMLElement | null} */ (
        board.querySelector(`:scope > [data-list="${CSS.escape(id)}"] > .list-body`)
      );
      if (body) bodies.push(body);
    }
  } else {
    bodies.push(.../** @type {NodeListOf<HTMLElement>} */ (board.querySelectorAll('.list-body')));
  }
  for (const body of bodies) {
    const id = body.parentElement?.dataset.list;
    body.scrollTop = (id && offsets.get(id)) || 0;
  }
  updateListScrolls(bodies);
}

// Keeps each list clear of the floating notice and in step with its scrollbar while the board resizes. `narrow` is the
// phone layout's media query. The notice's height goes on the page, so the toast and the phone's add-task button can sit
// above it.
/** @param {HTMLElement} board @param {{ narrow: Pick<MediaQueryList, 'matches'> }} options */
export function observeListPadding(board, { narrow }) {
  const notices = document.querySelector('#board-notices');
  if (!notices) return null;
  const floatingNotices = notices;
  /** @typedef {{ id: string, list: HTMLElement, head: HTMLElement | null, body: HTMLElement, content: HTMLElement, control: HTMLInputElement | null, events: AbortController | null }} ListEntry */
  /** @type {Map<string, ListEntry>} */
  const entriesByListId = new Map();
  /** @type {WeakMap<Element, ListEntry>} */
  const entryByElement = new WeakMap();
  /** @type {Set<HTMLElement>} */
  const skipNextContentResize = new Set();
  /** @type {{ extra: number, clearAt: number, nextNoticeHeight: string } | null} */
  let lastClearance = null;

  /** @param {HTMLElement} list */
  function registerList(list) {
    const id = list.dataset.list;
    const content = /** @type {HTMLElement | null} */ (list.querySelector('.list-content'));
    const body = /** @type {HTMLElement | null} */ (content?.parentElement);
    if (!id || !content || !body) return null;
    const head = /** @type {HTMLElement | null} */ (list.querySelector('.list-head'));
    const control = hasListScrollbar ? /** @type {HTMLInputElement | null} */ (body.querySelector('.list-scrollbar')) : null;
    /** @type {AbortController | null} */
    let events = null;
    if (control) {
      events = new AbortController();
      const { signal } = events;
      control.addEventListener('input', () => { body.scrollTop = control.valueAsNumber; }, { signal });
      control.addEventListener('keydown', event => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        const page = Math.max(1, body.clientHeight - 40);
        const distance = { ArrowUp: -40, ArrowDown: 40, PageUp: -page, PageDown: page }[event.key];
        if (distance === undefined) return;
        event.preventDefault();
        body.scrollTop += distance;
      }, { signal });
    }
    /** @type {ListEntry} */
    const entry = { id, list, head, body, content, control, events };
    entriesByListId.set(id, entry);
    entryByElement.set(content, entry);
    entryByElement.set(body, entry);
    if (head) entryByElement.set(head, entry);
    return entry;
  }

  /** @param {ListEntry} entry */
  function unregisterList(entry) {
    entry.events?.abort();
    observer.unobserve(entry.content);
    observer.unobserve(entry.body);
    if (entry.head) observer.unobserve(entry.head);
    skipNextContentResize.delete(entry.content);
    entryByElement.delete(entry.content);
    entryByElement.delete(entry.body);
    if (entry.head) entryByElement.delete(entry.head);
    entriesByListId.delete(entry.id);
  }

  // A list holds notes when it is drawn with any.
  /** @param {Element | null | undefined} list */
  const holdsNotes = list => Boolean(list?.querySelector('.task-list .note'));

  /**
   * Resolves which list entries and whether global clearance bounds need measurement for a ResizeObserver batch.
   * @param {ResizeObserverEntry[] | undefined} entries
   * @param {ListEntry[] | undefined} scopeEntries
   * @returns {{ global: boolean, targets: ListEntry[] }}
   */
  function resolveTargets(entries, scopeEntries) {
    if (scopeEntries) return { global: false, targets: scopeEntries };
    if (!entries) return { global: true, targets: [...entriesByListId.values()] };
    /** @type {Set<ListEntry>} */
    const targets = new Set();
    for (const entry of entries) {
      const target = /** @type {HTMLElement} */ (entry.target);
      if (target === board || target === floatingNotices) {
        return { global: true, targets: [...entriesByListId.values()] };
      }
      const listEntry = entryByElement.get(target);
      if (!listEntry) continue;
      if (target === listEntry.content && skipNextContentResize.delete(target)) continue;
      targets.add(listEntry);
    }
    return { global: false, targets: [...targets] };
  }

  /**
   * @param {ResizeObserverEntry[]} [entries]
   * @param {ListEntry[]} [scopeEntries]
   */
  function updatePadding(entries, scopeEntries) {
    const { global, targets } = resolveTargets(entries, scopeEntries);
    if (!global && !targets.length) return;
    // Phase 1 (Reads): measure notices, board, and clearance heights before any style writes to avoid forced layouts.
    const mobile = narrow.matches;
    if (global || !lastClearance) {
      const warningBounds = floatingNotices.getBoundingClientRect();
      const floatingWarning = warningBounds.height > 0;
      const nextNoticeHeight = `${floatingWarning ? warningBounds.height : 0}px`;
      const clearAt = floatingWarning ? warningBounds.top - 8 : Infinity;
      const boardBottom = board.getBoundingClientRect().bottom - parseFloat(getComputedStyle(board).paddingBottom);
      const extra = Math.max(0, Math.ceil(boardBottom - clearAt));
      lastClearance = { extra, clearAt, nextNoticeHeight };
    }
    const { extra, clearAt, nextNoticeHeight } = lastClearance;
    const clearances = targets.map(({ body, content }) => {
      const clearance = extra && body.getBoundingClientRect().top + content.offsetHeight > clearAt
        ? `${extra}px` : '';
      return { body, clearance };
    });
    // Phase 1 (Writes): only update CSS custom properties when values actually changed.
    if ((global || !document.body.style.getPropertyValue('--notice-height'))
      && document.body.style.getPropertyValue('--notice-height') !== nextNoticeHeight) {
      document.body.style.setProperty('--notice-height', nextNoticeHeight);
    }
    for (const { body, clearance } of clearances) {
      if (body.style.getPropertyValue('--list-bottom-clearance') !== clearance) {
        body.style.setProperty('--list-bottom-clearance', clearance);
      }
    }
    const clampTargets = targets.filter(entry => holdsNotes(entry.list)).map(entry => entry.body);
    if (clampTargets.length) {
      for (const content of updateNoteClamps(clampTargets)) skipNextContentResize.add(content);
    }
    // Phase 2 (Reads): measure overflow, menu gutter, and scrollbar geometry in one batched read pass.
    const listMeasurements = targets.map(({ body, content, control }) => {
      const needsStyle = Boolean(control || (mobile && !hasListScrollbar));
      const style = needsStyle ? getComputedStyle(body) : null;
      const contentHeight = needsStyle ? content.offsetHeight : 0;
      const clientHeight = body.clientHeight;
      const scrollHeight = style ? Math.round(contentHeight + parseFloat(style.paddingBottom)) : body.scrollHeight;
      const endGap = style ? (parseFloat(style.getPropertyValue('--list-end-gap')) || 0) : 0;
      const limit = scrollHeight - clientHeight;
      // Measure the content in layout so a sliding task doesn't trigger extra bottom space.
      const overflowing = Boolean(mobile && needsStyle && limit > endGap);
      const hasOverflow = limit > 0;
      const scrollTop = (control || overflowing || hasOverflow) ? body.scrollTop : 0;
      const track = control?.parentElement;
      const trackTop = track ? (parseFloat(getComputedStyle(track).top) || 0) : 0;
      const menuGutter = `${body.offsetWidth - content.offsetWidth}px`;
      return { body, control, clientHeight, scrollTop, contentHeight, scrollHeight, limit, overflowing, menuGutter, hasOverflow, trackTop };
    });
    // Phase 2 (Writes): apply overflow flags, menu gutters, custom scrollbar geometry, and remaining scroll together.
    for (const { body, control, clientHeight, scrollTop, contentHeight, scrollHeight, limit, overflowing, menuGutter, hasOverflow, trackTop } of listMeasurements) {
      cachedOverflow.set(body, hasOverflow);
      const list = /** @type {HTMLElement} */ (body.parentElement);
      list.toggleAttribute('data-overflowing', overflowing);
      // On the list, so its header ends where its cards do, beside the scrollbar's gutter.
      if (list.style.getPropertyValue('--list-menu-gutter') !== menuGutter) {
        list.style.setProperty('--list-menu-gutter', menuGutter);
      }
      if (control) {
        control.hidden = !clientHeight || limit <= 0;
        if (control.hidden) {
          collapsedThumbHeights.delete(control);
        } else {
          control.max = String(limit);
          control.value = String(Math.round(scrollTop));
          // Keep the scrollbar within the cards' vertical bounds: it starts at the first card's top (trackTop) and
          // ends where the last card does once the list is scrolled to its end, not in the space below it.
          const trackHeight = Math.max(0, Math.min(clientHeight - (scrollHeight - contentHeight), contentHeight) - trackTop);
          const thumbHeight = `${trackHeight * clientHeight / scrollHeight}px`;
          control.style.setProperty('--list-scrollbar-height', `${trackHeight}px`);
          if (body.classList.contains('completed-collapsing') && control.style.getPropertyValue('--list-thumb-height')) {
            collapsedThumbHeights.set(control, thumbHeight);
          } else {
            collapsedThumbHeights.delete(control);
            control.style.setProperty('--list-thumb-height', thumbHeight);
          }
        }
      }
      if (overflowing) {
        list.style.setProperty('--list-scroll-remaining', `${Math.max(0, limit - scrollTop)}px`);
      }
      applyScrollEdgeIndicators(list, body, limit, scrollTop);
    }
  }
  const observer = new ResizeObserver(entries => updatePadding(entries));
  observer.observe(board);
  for (const list of /** @type {NodeListOf<HTMLElement>} */ (board.querySelectorAll(':scope > [data-list]'))) {
    const entry = registerList(list);
    if (!entry) continue;
    observer.observe(entry.content);
    observer.observe(entry.body);
    if (entry.head) observer.observe(entry.head);
  }
  observer.observe(notices);
  updatePadding();
  return {
    board,
    /** @param {Iterable<string>} listIds */
    refresh(listIds) {
      /** @type {ListEntry[]} */
      const refreshed = [];
      for (const id of new Set(listIds)) {
        const prev = entriesByListId.get(id);
        if (prev) unregisterList(prev);
        const list = /** @type {HTMLElement | null} */ (board.querySelector(`:scope > [data-list="${CSS.escape(id)}"]`));
        if (!list) continue;
        const next = registerList(list);
        if (!next) continue;
        observer.observe(next.content);
        observer.observe(next.body);
        if (next.head) observer.observe(next.head);
        refreshed.push(next);
      }
      if (refreshed.length) updatePadding(undefined, refreshed);
    },
    dispose() {
      observer.disconnect();
      for (const entry of [...entriesByListId.values()]) unregisterList(entry);
    },
  };
}

/** @param {Element | null | undefined} board */
export function captureListScroll(board) {
  return new Map(Array.from(/** @type {NodeListOf<HTMLElement>} */ (board?.querySelectorAll('.list-body') ?? []),
    body => [body.parentElement?.dataset.list ?? '', body.scrollTop]));
}
