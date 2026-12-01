// List scrolling: the fade under a scrolled list's header, the custom scrollbar where the browser has no thin one,
// and the space that keeps the last tasks clear of the storage warning.
import { trackScrollbarHighlights } from './list-scrollbar-highlight.js';

// Firefox draws the board's own list scrollbar, styled through its range thumb.
export const hasListScrollbar = globalThis.CSS?.supports('selector(::-moz-range-thumb)');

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
  const fadeDistance = 16;
  list.style.setProperty('--list-divider-opacity', Math.max(0, Math.min(1, scrollTop / fadeDistance)));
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

// Keeps each list clear of the storage warning and in step with its scrollbar while the board resizes. `narrow` is the
// phone layout's media query. The warning's height goes on the page, so the toast and the phone's add-task button can sit
// above it. A partial render keeps the board, so it passes the previous result as `previous` to reuse its highlight
// tracker, which listens on the board itself.
export function observeListPadding(board, { onResize, previous, narrow }) {
  const warning = document.querySelector('#storage-warning');
  if (!warning) return;
  const storageWarning = warning;
  const contents = [...board.querySelectorAll('.list-content')];
  const refreshScrollbarHighlights = previous?.board === board ? previous.refreshScrollbarHighlights
    : trackScrollbarHighlights(board);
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
  function updatePadding() {
    const warningBounds = storageWarning.getBoundingClientRect();
    const mobile = narrow.matches;
    const floatingWarning = warningBounds.height > 0;
    document.body.style.setProperty('--storage-warning-height', `${floatingWarning ? warningBounds.height : 0}px`);
    const clearAt = floatingWarning ? warningBounds.top - 8 : Infinity;
    const boardBottom = board.getBoundingClientRect().bottom - parseFloat(getComputedStyle(board).paddingBottom);
    const extra = Math.max(0, Math.ceil(boardBottom - clearAt));
    const listMeasurements = contents.map(content => {
      const body = content.parentElement;
      const clearance = extra && body.getBoundingClientRect().top + content.offsetHeight > clearAt
        ? `${extra}px` : '';
      const style = mobile && !hasListScrollbar && getComputedStyle(body);
      // Measure the content in layout so a sliding task doesn't trigger extra bottom space.
      const overflowing = style && Math.round(content.offsetHeight + parseFloat(style.paddingBottom)) - body.clientHeight
        > (parseFloat(style.getPropertyValue('--list-end-gap')) || 0);
      const menuGutter = `${body.offsetWidth - content.offsetWidth}px`;
      return { body, clearance, overflowing, menuGutter };
    });
    for (const { body, clearance, overflowing, menuGutter } of listMeasurements) {
      const { style } = body;
      if (!hasListScrollbar) body.parentElement.toggleAttribute('data-overflowing', overflowing);
      if (style.getPropertyValue('--list-menu-gutter') !== menuGutter) {
        style.setProperty('--list-menu-gutter', menuGutter);
      }
      if (style.getPropertyValue('--list-bottom-clearance') !== clearance) {
        style.setProperty('--list-bottom-clearance', clearance);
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
      // Keep the scrollbar inside the content's scrollable extent.
      const trackHeight = Math.min(clientHeight, contentHeight);
      control.style.setProperty('--list-scrollbar-height', `${trackHeight}px`);
      control.style.setProperty('--list-thumb-height', `${trackHeight * clientHeight / scrollHeight}px`);
    }
    updateListScrolls(listMeasurements.map(({ body }) => body).filter(body => body.parentElement.hasAttribute('data-overflowing')));
    refreshScrollbarHighlights();
    onResize?.();
  }
  const observer = new ResizeObserver(updatePadding);
  for (const element of [board, ...contents, ...board.querySelectorAll('.list-head,.list-body')]) {
    observer.observe(element);
  }
  observer.observe(warning);
  updatePadding();
  return {
    board, refreshScrollbarHighlights,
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
