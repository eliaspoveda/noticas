// List scrolling: the custom scrollbar where the browser has no thin one,
// and the space that keeps the last tasks clear of the floating notice.
import { prefersReducedMotion } from './motion.js';
import { updateNoteClamps } from './note-clamp.js';

// Firefox draws the board's own list scrollbar, styled through its range thumb.
const hasListScrollbar = globalThis.CSS?.supports('selector(::-moz-range-thumb)');
// Blink/WebKit don't repaint ::-webkit-scrollbar-thumb during CSS @property transitions,
// so hover scrollbars fade by animating --list-scrollbar-opacity inline on each frame.
const hasWebkitScrollbar = Boolean(globalThis.CSS?.supports?.('selector(::-webkit-scrollbar-thumb)'));
const anyHoverQuery = globalThis.matchMedia?.('(any-hover: hover)');
const forcedColorsNoneQuery = globalThis.matchMedia?.('(forced-colors: none)');
const touchScrollbarQuery = globalThis.matchMedia?.('(any-hover: none) and (pointer: coarse)');
/** @type {WeakMap<HTMLElement, ReturnType<typeof setTimeout>>} */
const touchScrollTimers = new WeakMap();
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
 * Checks whether a hover-reveal scrollbar should currently be visible for its container.
 * @param {HTMLElement} scroller
 * @param {Element} container
 */
function shouldRevealScrollbar(scroller, container) {
  const root = scroller.ownerDocument?.documentElement;
  if (!root) return false;
  if (scroller.classList.contains('completed-expanding') || scroller.classList.contains('completed-collapsing')) {
    return false;
  }
  const hovered = root.classList.contains('mouse-hover') && container.matches(':hover');
  const focused = !root.classList.contains('pointer-focus') && scroller.matches('.list-body')
    ? container.matches(':has(:focus-visible)')
    : !root.classList.contains('pointer-focus') && scroller.matches(':has(:focus-visible)');
  return hovered || focused;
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
  if (scroller.scrollHeight <= scroller.clientHeight) {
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
  animateScrollbarOpacity(scroller, target, reveal ? SCROLLBAR_FADE_IN_MS : SCROLLBAR_FADE_OUT_MS);
}

/**
 * Smoothly fades hover-revealed ::-webkit-scrollbar thumbs in and out for lists and the sidebar category list.
 * @param {Document} [doc]
 */
export function observeHoverScrollbars(doc = document) {
  if (!hasWebkitScrollbar || !doc?.addEventListener) return () => {};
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
  const onPointerOver = event => {
    if (event.pointerType === 'touch') return;
    syncOnBoundary(event.target, event.relatedTarget);
  };
  const onPointerOut = event => {
    if (event.pointerType === 'touch') return;
    syncOnBoundary(event.target, event.relatedTarget);
  };
  const onPointerMove = event => {
    if (event.pointerType === 'touch' || !(event.target instanceof Element)) return;
    const list = event.target.closest('.list');
    if (list) syncHoverScrollbar(/** @type {HTMLElement | null} */ (list.querySelector(':scope > .list-body')), list);
    const sidebar = event.target.closest('.sidebar');
    if (sidebar) syncHoverScrollbar(/** @type {HTMLElement | null} */ (sidebar.querySelector('.category-tabs')), sidebar);
  };
  const onFocusIn = event => syncOnBoundary(event.target, event.relatedTarget);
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
  const bodyRect = body.getBoundingClientRect();
  const toggleRect = toggle.getBoundingClientRect();
  const sectionRect = section.getBoundingClientRect();
  const overflow = sectionRect.bottom - bodyRect.bottom;
  if (overflow <= 0) return;
  const maxScroll = Math.max(0, toggleRect.top - bodyRect.top);
  const delta = Math.min(overflow, maxScroll);
  if (delta <= 0) return;
  if (typeof body.scrollBy === 'function') {
    body.scrollBy({ top: delta, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  } else {
    body.scrollTop += delta;
  }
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
function measureListScroll(body) {
  const { parentElement: list, scrollTop } = body;
  const control = hasListScrollbar ? body.querySelector('.list-scrollbar') : null;
  const limit = !list.hasAttribute('data-overflowing') ? null
    : control ? Number(control.max) : body.scrollHeight - body.clientHeight;
  return { list, control, scrollTop, limit };
}

function applyListScroll({ list, control, scrollTop, limit }) {
  if (control) control.value = Math.round(scrollTop);
  if (limit !== null) list.style.setProperty('--list-scroll-remaining', `${Math.max(0, limit - scrollTop)}px`);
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
  const padV = 4;
  const trackH = Math.max(0, clientHeight - 2 * padV);
  const thumbH = Math.min(trackH, Math.max(24, trackH * (clientHeight / scrollHeight)));
  const fraction = Math.max(0, Math.min(1, scrollTop / limit));
  const thumbTop = padV + (trackH - thumbH) * fraction;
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

export function updateListScroll(body) {
  applyListScroll(measureListScroll(body));
  showTouchScrollbar(body);
}

function updateListScrolls(bodies) {
  for (const measurement of bodies.map(measureListScroll)) applyListScroll(measurement);
}

export function restoreListScroll(board, offsets) {
  const bodies = [...board.querySelectorAll('.list-body')];
  for (const body of bodies) body.scrollTop = offsets.get(body.parentElement.dataset.list) || 0;
  updateListScrolls(bodies);
}

// Keeps each list clear of the floating notice and in step with its scrollbar while the board resizes. `narrow` is the
// phone layout's media query. The notice's height goes on the page, so the toast and the phone's add-task button can sit
// above it.
export function observeListPadding(board, { narrow }) {
  const notices = document.querySelector('#board-notices');
  if (!notices) return;
  const floatingNotices = notices;
  const contents = [...board.querySelectorAll('.list-content')];
  const events = new AbortController();
  const { signal } = events;
  const scrollbars = hasListScrollbar ? contents.map(content => {
    const body = content.parentElement;
    const control = body.querySelector('.list-scrollbar');
    control.addEventListener('input', () => { body.scrollTop = control.valueAsNumber; }, { signal });
    control.addEventListener('keydown', event => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const page = Math.max(1, body.clientHeight - 40);
      const distance = { ArrowUp: -40, ArrowDown: 40, PageUp: -page, PageDown: page }[event.key];
      if (distance === undefined) return;
      event.preventDefault();
      body.scrollTop += distance;
    }, { signal });
    return { body, content, control };
  }) : [];
  /** @type {Set<HTMLElement>} */
  const skipNextContentResize = new Set();
  // A list holds notes when it is drawn with any.
  /** @param {Element | null | undefined} list */
  const holdsNotes = list => Boolean(list?.querySelector('.task-list .note'));
  // Read each time: a note dragged into a list that had none is drawn there without the board being drawn again.
  const noteBodies = () => contents
    .map(content => /** @type {HTMLElement} */ (content.parentElement))
    .filter(body => holdsNotes(body.parentElement));

  /**
   * Determines which bodies of lists with notes need their dynamic line clamps recalculated for a resize batch.
   * Ignores `.list-content` resizes caused by our own clamp writes so `ResizeObserver` cannot oscillate.
   * @param {ResizeObserverEntry[] | undefined} entries
   */
  function bodiesToClamp(entries) {
    const withNotes = noteBodies();
    if (!withNotes.length) return [];
    if (!entries) return withNotes;
    /** @type {Set<HTMLElement>} */
    const bodies = new Set();
    for (const entry of entries) {
      const target = /** @type {HTMLElement} */ (entry.target);
      if (target === board || target === floatingNotices) return withNotes;
      if (target.classList.contains('list-content')) {
        if (skipNextContentResize.delete(target)) continue;
        const body = target.parentElement;
        if (body && holdsNotes(body.parentElement)) bodies.add(body);
      } else if (target.classList.contains('list-body')) {
        if (holdsNotes(target.parentElement)) bodies.add(target);
      } else if (target.classList.contains('list-head')) {
        const list = target.parentElement;
        const body = /** @type {HTMLElement | null} */ (list?.querySelector('.list-body'));
        if (holdsNotes(list) && body) bodies.add(body);
      }
    }
    return [...bodies];
  }

  /** @param {ResizeObserverEntry[]} [entries] */
  function updatePadding(entries) {
    // Phase 1 (Reads): measure notices, board, and clearance heights before any style writes to avoid forced layouts.
    const warningBounds = floatingNotices.getBoundingClientRect();
    const mobile = narrow.matches;
    const floatingWarning = warningBounds.height > 0;
    const nextNoticeHeight = `${floatingWarning ? warningBounds.height : 0}px`;
    const clearAt = floatingWarning ? warningBounds.top - 8 : Infinity;
    const boardBottom = board.getBoundingClientRect().bottom - parseFloat(getComputedStyle(board).paddingBottom);
    const extra = Math.max(0, Math.ceil(boardBottom - clearAt));
    const clearances = contents.map(content => {
      const body = /** @type {HTMLElement} */ (content.parentElement);
      const clearance = extra && body.getBoundingClientRect().top + content.offsetHeight > clearAt
        ? `${extra}px` : '';
      return { body, clearance };
    });
    // Phase 1 (Writes): only update CSS custom properties when values actually changed.
    if (document.body.style.getPropertyValue('--notice-height') !== nextNoticeHeight) {
      document.body.style.setProperty('--notice-height', nextNoticeHeight);
    }
    for (const { body, clearance } of clearances) {
      if (body.style.getPropertyValue('--list-bottom-clearance') !== clearance) {
        body.style.setProperty('--list-bottom-clearance', clearance);
      }
    }
    const clampTargets = bodiesToClamp(entries);
    if (clampTargets.length) {
      for (const content of updateNoteClamps(clampTargets)) skipNextContentResize.add(content);
    }
    // Phase 2 (Reads): measure overflow, menu gutter, and scrollbar geometry in one batched read pass.
    const scrollbarByBody = hasListScrollbar ? new Map(scrollbars.map(entry => [entry.body, entry.control])) : null;
    const listMeasurements = contents.map(content => {
      const body = /** @type {HTMLElement} */ (content.parentElement);
      const control = scrollbarByBody?.get(body) ?? null;
      const needsStyle = Boolean(control || (mobile && !hasListScrollbar));
      const style = needsStyle ? getComputedStyle(body) : null;
      const contentHeight = needsStyle ? content.offsetHeight : 0;
      const clientHeight = needsStyle ? body.clientHeight : 0;
      const scrollHeight = style ? Math.round(contentHeight + parseFloat(style.paddingBottom)) : 0;
      const endGap = style ? (parseFloat(style.getPropertyValue('--list-end-gap')) || 0) : 0;
      const limit = scrollHeight - clientHeight;
      // Measure the content in layout so a sliding task doesn't trigger extra bottom space.
      const overflowing = Boolean(mobile && needsStyle && limit > endGap);
      const scrollTop = (control || overflowing) ? body.scrollTop : 0;
      const menuGutter = `${body.offsetWidth - content.offsetWidth}px`;
      return { body, control, clientHeight, scrollTop, contentHeight, scrollHeight, limit, overflowing, menuGutter };
    });
    // Phase 2 (Writes): apply overflow flags, menu gutters, custom scrollbar geometry, and remaining scroll together.
    for (const { body, control, clientHeight, scrollTop, contentHeight, scrollHeight, limit, overflowing, menuGutter } of listMeasurements) {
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
          // Keep the scrollbar inside the content's scrollable extent: it ends where the last card does once the list is
          // scrolled to its end, not in the space below it.
          const trackHeight = Math.min(clientHeight - (scrollHeight - contentHeight), contentHeight);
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
    }
  }
  const observer = new ResizeObserver(updatePadding);
  for (const element of [board, ...contents, ...board.querySelectorAll('.list-head,.list-body')]) {
    observer.observe(element);
  }
  observer.observe(notices);
  updatePadding();
  return {
    board,
    dispose() {
      observer.disconnect();
      events.abort();
    },
  };
}

export function captureListScroll(board) {
  return new Map(Array.from(board?.querySelectorAll('.list-body') ?? [],
    body => [body.parentElement.dataset.list, body.scrollTop]));
}
