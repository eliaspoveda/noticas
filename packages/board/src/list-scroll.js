// List scrolling: the custom scrollbar where the browser has no thin one,
// and the space that keeps the last tasks clear of the floating notice.
import { updateNoteClamps } from './note-clamp.js';

// Firefox draws the board's own list scrollbar, styled through its range thumb.
const hasListScrollbar = globalThis.CSS?.supports('selector(::-moz-range-thumb)');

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

export function updateListScroll(body) {
  applyListScroll(measureListScroll(body));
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
export function observeListPadding(board, { onResize, narrow }) {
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
  const noteBodies = contents
    .map(content => /** @type {HTMLElement} */ (content.parentElement))
    .filter(body => body.parentElement?.dataset.kind === 'notes');

  /**
   * Determines which notes list bodies need their dynamic line clamps recalculated for a resize batch.
   * Ignores `.list-content` resizes caused by our own clamp writes so `ResizeObserver` cannot oscillate.
   * @param {ResizeObserverEntry[] | undefined} entries
   */
  function bodiesToClamp(entries) {
    if (!noteBodies.length) return [];
    if (!entries) return noteBodies;
    /** @type {Set<HTMLElement>} */
    const bodies = new Set();
    for (const entry of entries) {
      const target = /** @type {HTMLElement} */ (entry.target);
      if (target === board || target === floatingNotices) return noteBodies;
      if (target.classList.contains('list-content')) {
        if (skipNextContentResize.delete(target)) continue;
        const body = target.parentElement;
        if (body?.parentElement?.dataset.kind === 'notes') bodies.add(body);
      } else if (target.classList.contains('list-body')) {
        if (target.parentElement?.dataset.kind === 'notes') bodies.add(target);
      } else if (target.classList.contains('list-head')) {
        const list = target.parentElement;
        const body = /** @type {HTMLElement | null} */ (list?.querySelector('.list-body'));
        if (list?.dataset.kind === 'notes' && body) bodies.add(body);
      }
    }
    return [...bodies];
  }

  /** @param {ResizeObserverEntry[]} [entries] */
  function updatePadding(entries) {
    const warningBounds = floatingNotices.getBoundingClientRect();
    const mobile = narrow.matches;
    const floatingWarning = warningBounds.height > 0;
    document.body.style.setProperty('--notice-height', `${floatingWarning ? warningBounds.height : 0}px`);
    const clearAt = floatingWarning ? warningBounds.top - 8 : Infinity;
    const boardBottom = board.getBoundingClientRect().bottom - parseFloat(getComputedStyle(board).paddingBottom);
    const extra = Math.max(0, Math.ceil(boardBottom - clearAt));
    const clearances = contents.map(content => {
      const body = /** @type {HTMLElement} */ (content.parentElement);
      const clearance = extra && body.getBoundingClientRect().top + content.offsetHeight > clearAt
        ? `${extra}px` : '';
      return { body, clearance };
    });
    for (const { body, clearance } of clearances) {
      if (body.style.getPropertyValue('--list-bottom-clearance') !== clearance) {
        body.style.setProperty('--list-bottom-clearance', clearance);
      }
    }
    const clampTargets = bodiesToClamp(entries);
    if (clampTargets.length) {
      for (const content of updateNoteClamps(clampTargets)) skipNextContentResize.add(content);
    }
    const listMeasurements = contents.map(content => {
      const body = /** @type {HTMLElement} */ (content.parentElement);
      const style = mobile && !hasListScrollbar && getComputedStyle(body);
      // Measure the content in layout so a sliding task doesn't trigger extra bottom space.
      const overflowing = style && Math.round(content.offsetHeight + parseFloat(style.paddingBottom)) - body.clientHeight
        > (parseFloat(style.getPropertyValue('--list-end-gap')) || 0);
      const menuGutter = `${body.offsetWidth - content.offsetWidth}px`;
      return { body, overflowing, menuGutter };
    });
    for (const { body, overflowing, menuGutter } of listMeasurements) {
      const list = /** @type {HTMLElement} */ (body.parentElement);
      if (!hasListScrollbar) list.toggleAttribute('data-overflowing', Boolean(overflowing));
      // On the list, so its header ends where its cards do, beside the scrollbar's gutter.
      if (list.style.getPropertyValue('--list-menu-gutter') !== menuGutter) {
        list.style.setProperty('--list-menu-gutter', menuGutter);
      }
    }
    const scrollbarMeasurements = scrollbars.map(({ body, content, control }) => {
      const { clientHeight, scrollTop } = body;
      const contentHeight = content.offsetHeight;
      const style = getComputedStyle(body);
      const scrollHeight = Math.round(contentHeight + parseFloat(style.paddingBottom));
      const endGap = parseFloat(style.getPropertyValue('--list-end-gap')) || 0;
      return { body, control, clientHeight, scrollTop, contentHeight, scrollHeight, endGap };
    });
    for (const { body, control, clientHeight, scrollTop, contentHeight, scrollHeight, endGap } of scrollbarMeasurements) {
      const limit = scrollHeight - clientHeight;
      body.parentElement.toggleAttribute('data-overflowing', mobile && limit > endGap);
      control.hidden = !clientHeight || limit <= 0;
      if (control.hidden) continue;
      control.max = limit;
      control.value = Math.round(scrollTop);
      // Keep the scrollbar inside the content's scrollable extent: it ends where the last card does once the list is
      // scrolled to its end, not in the space below it.
      const trackHeight = Math.min(clientHeight - (scrollHeight - contentHeight), contentHeight);
      control.style.setProperty('--list-scrollbar-height', `${trackHeight}px`);
      control.style.setProperty('--list-thumb-height', `${trackHeight * clientHeight / scrollHeight}px`);
    }
    updateListScrolls(listMeasurements.map(({ body }) => body).filter(body => body.parentElement?.hasAttribute('data-overflowing')));
    onResize?.();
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
