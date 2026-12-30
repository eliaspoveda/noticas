import { phoneLayout } from './platform.js';
import { ease } from './motion.js';
import { closestTo, find, findAll, part } from './dom.js';

/**
 * @typedef {{ time: number, x: number }} SwipeSample
 * @typedef {object} Swipe A touch on the board, followed once it moves sideways.
 * @property {number} id
 * @property {number} x
 * @property {number} y
 * @property {number} time
 * @property {number} from
 * @property {number | null} caughtTarget
 * @property {number} caughtDir
 * @property {number} caughtSpeed
 * @property {number} startScroll
 * @property {HTMLElement[]} order
 * @property {number[]} positions
 * @property {boolean} caught
 * @property {boolean} active
 * @property {SwipeSample[]} samples
 * @property {number} [scroll] Where the board was as the swipe took hold.
 * @property {(scroll: number) => void} [track]
 */

/** @param {Element} tab */
const indicatorFor = tab => part(tab, '.list-tab-indicator');
/** @param {Element} tab */
const listFor = tab => /** @type {HTMLElement} */ (document.getElementById(tab.getAttribute('aria-controls') ?? ''));
/** @param {number} start @param {number} end @param {number} progress */
const mix = (start, end, progress) => start + (end - start) * progress;
const repeatDelay = 250;
const repeatInterval = 25;
/** @param {EventTarget | null} target */
const isEditing = target => {
  const element = /** @type {HTMLElement | null} */ (target);
  return Boolean(element?.isContentEditable || element?.closest('input, textarea, select, #task-search'));
};
/** @param {KeyboardEvent} event */
const hasModifier = event => event.altKey || event.ctrlKey || event.metaKey || event.shiftKey;

/** @param {HTMLElement} board @param {() => boolean} reducedMotion @param {() => boolean} canUseArrowKeys */
export function attachBoardNavigation(board, reducedMotion, canUseArrowKeys) {
  const keyDirections = new Map([['ArrowLeft', -1], ['ArrowRight', 1]]);
  const pressEvents = new AbortController();
  const { signal } = pressEvents;
  /** @type {string | undefined} */
  let repeatInput;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let repeatTimer;
  const scrollLimit = () => board.scrollWidth - board.clientWidth;
  const canScroll = () => board.clientWidth > 0 && scrollLimit() > 0;
  /** @param {number} position */
  const clamp = position => Math.max(0, Math.min(scrollLimit(), position));
  /** @param {number} direction */
  const atEdge = direction => {
    const position = motion?.destination ?? board.scrollLeft;
    return direction < 0 ? position <= .5 : position >= scrollLimit() - .5;
  };
  /** @type {{ destination: number, frame: number } | null} */
  let motion = null;

  function cancel() {
    if (!motion) return;
    cancelAnimationFrame(motion.frame);
    motion = null;
  }

  /** @param {number} direction */
  function move(direction) {
    const [first, second] = /** @type {Iterable<HTMLElement>} */ (board.children);
    if (!first || !second) return;
    const step = second.offsetLeft - first.offsetLeft;
    // Count repeated steps from the pending destination, even while the board is moving.
    const from = motion?.destination ?? board.scrollLeft;
    const destination = clamp(from + step * direction);
    if (destination !== from) scrollTo(destination);
  }

  /** @param {HTMLElement} list */
  function reveal(list) {
    const padding = parseFloat(getComputedStyle(board).scrollPaddingRight);
    const overflow = list.getBoundingClientRect().right - (board.getBoundingClientRect().right - padding);
    if (overflow > 0) scrollTo(clamp(board.scrollLeft + overflow));
  }

  /** @param {number} destination */
  function scrollTo(destination) {
    const start = board.scrollLeft;
    cancel();
    if (reducedMotion() || destination === start) {
      board.scrollLeft = destination;
      return;
    }

    const started = performance.now();
    let position = start;
    /** @param {number} now */
    function animate(now) {
      if (board.scrollLeft !== position) return cancel();
      const time = reducedMotion() ? 1 : Math.min(1, Math.max(0, (now - started) / 240));
      board.scrollLeft = mix(start, destination, 1 - (1 - time) ** 3);
      position = board.scrollLeft;
      if (time === 1) cancel();
      else if (motion) motion.frame = requestAnimationFrame(animate);
    }
    motion = { destination, frame: requestAnimationFrame(animate) };
  }

  /** @param {KeyboardEvent} event */
  function handleKey(event) {
    const direction = keyDirections.get(event.key);
    if (!direction || event.defaultPrevented || event.isComposing || hasModifier(event) || isEditing(event.target)
        || !canScroll() || board.classList.contains('drag-active')) return;
    event.preventDefault();
    if (event.repeat || atEdge(direction)) return;
    startRepeat(direction, event.key);
  }

  function stopRepeat(input = repeatInput) {
    if (input !== repeatInput) return;
    clearTimeout(repeatTimer);
    repeatInput = undefined;
  }

  /** @param {number} direction @param {string} input */
  function startRepeat(direction, input) {
    stopRepeat();
    repeatInput = input;
    function repeat() {
      const canRepeat = canScroll() && canUseArrowKeys() && !isEditing(document.activeElement);
      if (!canRepeat || board.classList.contains('drag-active')) {
        stopRepeat(input);
        return;
      }
      move(direction);
      if (atEdge(direction)) stopRepeat(input);
      else repeatTimer = setTimeout(repeat, repeatInterval);
    }
    move(direction);
    repeatTimer = setTimeout(repeat, repeatDelay);
  }

  window.addEventListener('keyup', event => {
    stopRepeat(event.key);
  }, { capture: true, signal });
  window.addEventListener('keydown', event => {
    if (hasModifier(event) || event.isComposing) stopRepeat();
  }, { capture: true, signal });
  window.addEventListener('blur', () => stopRepeat(), { signal });

  board.addEventListener('pointerdown', cancel, { capture: true, passive: true });
  board.addEventListener('wheel', event => {
    if (event.deltaX || event.shiftKey) cancel();
  }, { passive: true });

  // Pressing the board's background with a mouse—on the board itself or the transparent padding and gaps of its
  // lists—and dragging sideways scrolls the board, as a sideways wheel does. A press that doesn't move stays a click.
  const panBackground = '.list, .list-body, .list-content, .task-list, .board-end-actions';
  /** @param {Element} element @param {PointerEvent} event */
  function onNativeScrollbar(element, event) {
    if (element.scrollHeight <= element.clientHeight) return false;
    const rect = element.getBoundingClientRect();
    if (getComputedStyle(element).direction === 'rtl') return event.clientX < rect.left + element.clientLeft;
    return event.clientX >= rect.left + element.clientLeft + element.clientWidth;
  }
  /** @param {PointerEvent} event */
  function isPanBackground(event) {
    const target = /** @type {Element | null} */ (event.target);
    if (target === board) return true;
    if (!target?.matches?.(panBackground)) return false;
    return !(target.classList?.contains('list-body') && onNativeScrollbar(target, event));
  }
  /** @type {{ id: number, x: number, scroll: number, moved: boolean } | null} */
  let pan = null;
  /** @param {PointerEvent} event */
  function endPan(event) {
    if (!pan || event.pointerId !== pan.id) return;
    const { moved } = pan;
    if (moved && event.type === 'pointerup') board.scrollLeft = clamp(pan.scroll - (event.clientX - pan.x));
    pan = null;
    board.classList.remove('board-panning');
    if (board.hasPointerCapture(event.pointerId)) board.releasePointerCapture(event.pointerId);
    if (moved && event.type === 'pointerup') {
      // Keep the release from counting as a click on whatever is under the pointer now.
      /** @param {Event} stop */
      const swallow = stop => {
        stop.preventDefault();
        stop.stopImmediatePropagation();
      };
      window.addEventListener('click', swallow, { capture: true, once: true, signal });
      setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0);
    }
  }
  board.addEventListener('pointerdown', event => {
    if (!isPanBackground(event) || event.pointerType !== 'mouse' || event.button !== 0 || !event.isPrimary
        || !canScroll() || board.classList.contains('drag-active')) return;
    pan = { id: event.pointerId, x: event.clientX, scroll: board.scrollLeft, moved: false };
  }, { signal });
  board.addEventListener('pointermove', event => {
    if (!pan || event.pointerId !== pan.id) return;
    const distance = event.clientX - pan.x;
    if (!pan.moved) {
      if (Math.abs(distance) < 4) return;
      pan.moved = true;
      board.setPointerCapture(event.pointerId);
      board.classList.add('board-panning');
    }
    // The background under the pointer stays under it, as if the board were held.
    board.scrollLeft = clamp(pan.scroll - distance);
  }, { signal });
  for (const type of /** @type {const} */ (['pointerup', 'pointercancel', 'lostpointercapture'])) board.addEventListener(type, endPan, { signal });
  // The background holds no text, so a press there starts no selection across the lists beside it.
  document.addEventListener('selectstart', event => { if (pan) event.preventDefault(); }, { signal });
  window.addEventListener('blur', () => {
    if (!pan) return;
    pan = null;
    board.classList.remove('board-panning');
  }, { signal });

  function dispose() {
    pressEvents.abort();
    stopRepeat();
    cancel();
  }

  return { cancel, dispose, reveal, handleKey };
}

// onStep runs when a swipe lands on another list, a tapped tab's list comes into view (show with step), or carrying a
// task across the board brings another list into view.
/**
 * @param {HTMLElement} board
 * @param {HTMLElement} strip
 * @param {() => boolean} reducedMotion
 * @param {(tab: HTMLElement) => boolean | void} onReorder
 * @param {(listId: string) => void} onSelect
 * @param {() => void} [onStep]
 * @param {() => void} [onHold]
 */
export function attachListNavigation(board, strip, reducedMotion, onReorder, onSelect, onStep = () => {}, onHold = () => {}) {
  const tabs = [...findAll(strip, '.list-tab')];
  const tabsById = new Map(tabs.map(tab => [tab.dataset.id, tab]));
  /** @type {WeakMap<Element, Animation>} */
  const tabShifts = new WeakMap();
  /** @type {{ frame?: number } | null} */
  let motion = null;
  /** @type {number | null} */
  let recenterFrame = null;
  /** @type {HTMLElement | undefined} */
  let transformedIndicator;
  /** @type {HTMLElement | null} */
  let dragTab = null;
  /** @type {number | null} */
  let dragGlide = null;
  let stripWidth = strip.clientWidth;
  const currentTab = () => find(strip, '[aria-current]');
  const scrollLimit = () => board.scrollWidth - board.clientWidth;
  /** @param {HTMLElement} tab */
  const offset = tab => listFor(tab).offsetLeft - /** @type {HTMLElement} */ (board.firstElementChild).offsetLeft;
  const fadeDistance = 36;

  function updateEdges() {
    const { scrollLeft, scrollWidth, clientWidth } = strip;
    // Allow for fractional scroll positions against rounded layout widths.
    /** @param {number} distance */
    const edgeAlpha = distance => 1 - Math.min(1, Math.max(0, distance - 1) / (fadeDistance - 1));
    strip.style.setProperty('--tab-fade-left', String(edgeAlpha(clientWidth ? scrollLeft : 0)));
    strip.style.setProperty('--tab-fade-right', String(edgeAlpha(clientWidth ? scrollWidth - clientWidth - scrollLeft : 0)));
  }

  const edgeObserver = new ResizeObserver(updateEdges);
  edgeObserver.observe(strip);
  for (const item of strip.children) edgeObserver.observe(item);
  strip.addEventListener('scroll', updateEdges, { passive: true });
  updateEdges();

  /** @param {HTMLElement} tab @param {boolean} [remember] */
  function markCurrent(tab, remember = true) {
    const previous = currentTab();
    if (previous !== tab) {
      previous?.removeAttribute('aria-current');
      tab.setAttribute('aria-current', 'true');
      if (remember) onSelect(tab.dataset.id ?? '');
    }
  }

  /** Moves a tab's line, or without one puts the last moved line back. @param {HTMLElement} [indicator] @param {number} [shift] @param {number} [scale] */
  function transformIndicator(indicator, shift = 0, scale = 1) {
    if (transformedIndicator && transformedIndicator !== indicator) transformedIndicator.style.transform = '';
    transformedIndicator = indicator;
    if (indicator) indicator.style.transform = `translateX(${shift}px) scaleX(${scale})`;
  }

  /** @param {Element} tab */
  function centeredTabPosition(tab) {
    const { left, right } = tab.getBoundingClientRect();
    const viewportCenter = document.documentElement.clientWidth / 2;
    const shift = (left + right) / 2 - viewportCenter;
    return Math.max(0, Math.min(strip.scrollLeft + shift, strip.scrollWidth - strip.clientWidth));
  }

  /** @param {HTMLElement | null} tab */
  function markDragTab(tab) {
    if (dragTab === tab) return;
    dragTab?.removeAttribute('data-drag-current');
    dragTab = tab;
    if (tab) tab.setAttribute('data-drag-current', '');
    strip.toggleAttribute('data-drag-preview', Boolean(tab));
  }

  /** @param {number} scroll @param {number} limit */
  function syncPosition(scroll, limit) {
    const previous = currentTab();
    /** @type {HTMLElement | undefined} */
    let before;
    /** @type {HTMLElement | undefined} */
    let after;
    let start = -Infinity, end = Infinity;
    for (const tab of tabs) {
      const position = Math.min(offset(tab), limit);
      // Wide Android boards can share the same final offset across several tabs.
      if (position <= scroll && (position > start || (position === start && tab === previous))) {
        before = tab;
        start = position;
      }
      if (position >= scroll && (position < end || (position === end && tab === previous))) {
        after = tab;
        end = position;
      }
    }
    const between = Boolean(before && after && start < scroll && scroll < end);
    const progress = between ? (scroll - start) / (end - start) : 0;
    const nearest = progress > 0.5 || (progress === 0.5 && after === previous) ? after : before ?? after;
    if (!nearest) return;
    markCurrent(nearest);

    if (between && before && after && !reducedMotion()) {
      const first = indicatorFor(before);
      const second = indicatorFor(after);
      const from = before.getBoundingClientRect();
      const to = after.getBoundingClientRect();
      const firstLeft = from.left + first.offsetLeft;
      const secondLeft = to.left + second.offsetLeft;
      const firstWidth = first.offsetWidth;
      const secondWidth = second.offsetWidth;
      const left = mix(firstLeft, secondLeft, progress);
      const width = mix(firstWidth, secondWidth, progress);
      const center = mix(centeredTabPosition(before), centeredTabPosition(after), progress);
      if (nearest === before) transformIndicator(first, left - firstLeft, width / firstWidth);
      else transformIndicator(second, left - secondLeft, width / secondWidth);
      if (strip.scrollLeft !== center) strip.scrollLeft = center;
    } else {
      transformIndicator();
      if (nearest !== previous) strip.scrollLeft = centeredTabPosition(nearest);
    }
  }

  function sync() {
    if (motion || swipe?.active || strip.inert || !strip.clientWidth
        || board.classList.contains('drag-active') || strip.classList.contains('drag-active')) return;
    syncPosition(board.scrollLeft, scrollLimit());
  }

  function stopDragGlide() {
    if (dragGlide) cancelAnimationFrame(dragGlide);
    dragGlide = null;
  }

  // A carried task's line stays under the tab of the list it would land in, and glides only when that list changes.
  /** @param {HTMLElement} tab */
  function glideDragTab(tab) {
    const previous = dragTab ?? currentTab();
    if (previous === tab) return;
    const from = previous && !reducedMotion() ? indicatorFor(previous).getBoundingClientRect() : null;
    stopDragGlide();
    transformIndicator();
    markDragTab(tab);
    if (previous) onStep();
    const stripStart = strip.scrollLeft;
    const stripEnd = centeredTabPosition(tab);
    if (!from) {
      strip.scrollLeft = stripEnd;
      return;
    }
    const indicator = indicatorFor(tab);
    const to = indicator.getBoundingClientRect();
    const started = performance.now();
    /** @param {number} now */
    const step = now => {
      const time = Math.min(1, Math.max(0, (now - started) / 190));
      const progress = 1 - (1 - time) ** 3;
      strip.scrollLeft = mix(stripStart, stripEnd, progress);
      transformIndicator(indicator, mix(from.left - to.left, 0, progress), mix(from.width / to.width, 1, progress));
      if (time < 1) dragGlide = requestAnimationFrame(step);
      else {
        dragGlide = null;
        transformIndicator();
      }
    };
    step(started);
  }

  /** @param {string} listId @param {number} distance */
  function previewTask(listId, distance) {
    const tab = tabsById.get(listId);
    if (strip.inert || !strip.clientWidth || !tab) return;
    // The pointer and edge scrolling both contribute to the trip between lists.
    // Use each list's actual offset, even if the board cannot scroll that far.
    const position = offset(tab) + distance;
    const previous = dragTab ?? currentTab();
    let nearest = tab;
    let gap = Infinity;
    for (const peer of tabs) {
      const peerGap = Math.abs(offset(peer) - position);
      if (peerGap < gap || (peerGap === gap && peer === previous)) {
        nearest = peer;
        gap = peerGap;
      }
    }
    glideDragTab(nearest);
  }

  /** @param {string} listId @param {number} index */
  function previewOrder(listId, index) {
    const tab = tabsById.get(listId);
    // A list carried in from another category has no tab here yet.
    if (!tab) return;
    const order = orderedTabs();
    const changed = order.indexOf(tab) !== index;
    const visible = !strip.inert && strip.clientWidth;
    const animate = changed && visible && !reducedMotion();
    const before = animate ? tabs.map(peer => peer.getBoundingClientRect().left + strip.scrollLeft) : [];
    if (changed) {
      const peers = order.filter(peer => peer !== tab);
      // Past the last tab, it goes before Add list, which ends the row.
      strip.insertBefore(tab, peers[index] ?? strip.querySelector(':scope>[data-action="list.add"]'));
    }
    if (!visible || (!changed && dragTab === tab)) return;
    if (changed) {
      for (const peer of tabs) tabShifts.get(peer)?.cancel();
    }
    transformIndicator();
    markDragTab(tab);
    strip.scrollLeft = centeredTabPosition(tab);
    if (!animate) return;
    const shifts = tabs.map((peer, i) => before[i] - peer.getBoundingClientRect().left - strip.scrollLeft);
    for (const [i, peer] of tabs.entries()) {
      if (!shifts[i]) continue;
      tabShifts.set(peer, peer.animate({ translate: [`${shifts[i]}px`, '0px'] }, {
        duration: 190, easing: ease,
      }));
    }
  }

  function finishDrag() {
    stopDragGlide();
    if (!dragTab) return;
    markDragTab(null);
    sync();
    const selected = currentTab();
    if (selected && !transformedIndicator && !strip.inert && strip.clientWidth) {
      strip.scrollLeft = centeredTabPosition(selected);
    }
  }

  function stopRecenter() {
    if (recenterFrame === null) return;
    cancelAnimationFrame(recenterFrame);
    recenterFrame = null;
  }

  function recenterTab() {
    if (motion || swipe?.active || dragTab || strip.inert || !strip.clientWidth
        || board.classList.contains('drag-active') || strip.classList.contains('drag-active')) return;
    const selected = currentTab();
    if (!selected) return;
    const start = strip.scrollLeft;
    const end = centeredTabPosition(selected);
    if (Math.abs(end - start) <= 1) return;
    stopRecenter();
    if (reducedMotion()) {
      strip.scrollLeft = end;
      return;
    }
    const started = performance.now();
    let position = start;
    /** @param {number} now */
    const step = now => {
      if (Math.abs(strip.scrollLeft - position) > 1) {
        recenterFrame = null;
        return;
      }
      const time = reducedMotion() ? 1 : Math.min(1, Math.max(0, (now - started) / 250));
      strip.scrollLeft = mix(start, end, 1 - (1 - time) ** 3);
      position = strip.scrollLeft;
      if (time < 1) recenterFrame = requestAnimationFrame(step);
      else recenterFrame = null;
    };
    recenterFrame = requestAnimationFrame(step);
  }

  function cancel() {
    stopDragGlide();
    stopRecenter();
    transformIndicator();
    if (!motion) return;
    if (motion.frame) cancelAnimationFrame(motion.frame);
    motion = null;
    board.classList.remove('list-switching');
  }

  /** @param {Event} [event] */
  function interrupt(event) {
    if (!motion) return;
    // A phone touch catching a swipe glide hands straight off to startSwipe without dropping .list-switching first,
    // so CSS scroll-snap cannot yank the board back between capture and bubble.
    const press = event?.type === 'pointerdown' ? /** @type {PointerEvent} */ (event) : null;
    if (press && swipeFrom !== null && phone.matches
        && press.pointerType !== 'mouse' && press.isPrimary && tabs.length >= 2
        && !strip.inert && !board.classList.contains('drag-active')) return;
    swipeFrom = null;
    glideTarget = null;
    glideDir = 0;
    glideSpeed = 0;
    cancel();
    sync();
  }

  /**
   * @param {HTMLElement} tab
   * @param {{ animate?: boolean, reveal?: boolean, remember?: boolean, scroll?: boolean, step?: boolean }} [options]
   */
  function show(tab, { animate = false, reveal = true, remember = true, scroll = true, step = false } = {}) {
    const width = strip.clientWidth;
    const center = reveal || width !== stripWidth;
    stripWidth = width;
    if (!width) return;
    if (!scroll) {
      markCurrent(tab, remember);
      return;
    }
    swipeFrom = null;
    glideTarget = null;
    glideDir = 0;
    glideSpeed = 0;
    const previous = currentTab();
    const animateSelection = animate && !reducedMotion() && previous;
    if (animateSelection && previous === tab && motion) return;
    const from = animateSelection && previous && previous !== tab ? indicatorFor(previous).getBoundingClientRect() : null;
    cancel();
    if (!from) {
      board.classList.remove('list-switching');
      board.scrollTo({ left: offset(tab), behavior: 'instant' });
      markCurrent(tab, remember);
      if (center) strip.scrollLeft = centeredTabPosition(tab);
      if (step && previous && previous !== tab) onStep();
      return;
    }

    // Own the scroll position until the target is reached. Native snapping
    // would otherwise catch the board at each intermediate list.
    board.classList.add('list-switching');
    const boardStart = board.scrollLeft;
    const boardEnd = Math.min(offset(tab), scrollLimit());
    const stripStart = strip.scrollLeft;
    const stripEnd = centeredTabPosition(tab);
    markCurrent(tab, remember);
    const indicator = indicatorFor(tab);
    const to = indicator.getBoundingClientRect();
    const duration = Math.min(500, 360 + 50 * Math.abs(boardEnd - boardStart) / board.clientWidth);
    const started = performance.now();
    /** @type {{ frame?: number }} */
    const ride = {};
    motion = ride;

    /** @param {number} now */
    function move(now) {
      if (!from) return;
      const time = reducedMotion() ? 1 : Math.min(1, Math.max(0, (now - started) / duration));
      const progress = 1 - (1 - time) ** 3;
      board.scrollLeft = mix(boardStart, boardEnd, progress);
      if (center) strip.scrollLeft = mix(stripStart, stripEnd, progress);
      const shift = mix(from.left - to.left, 0, progress);
      const scale = mix(from.width / to.width, 1, progress);
      transformIndicator(indicator, shift, scale);
      if (time < 1) {
        ride.frame = requestAnimationFrame(move);
        return;
      }
      cancel();
      // A tapped tab's list lands with the same pulse as a swipe.
      if (step) onStep();
    }
    move(started);
  }

  // On phones a touch swipe moves the board itself instead of native scroll snapping, which settles
  // slowly. The board follows the finger, then glides to the target list, and onStep runs as it lands.
  // Rapid consecutive swipes advance further immediately instead of waiting for each list to settle.
  const phone = matchMedia(phoneLayout);
  const flickSpeed = .3;
  /** @type {Swipe | null} */
  let swipe = null;
  /** @type {number | null} */
  let swipeFrom = null;
  /** @type {number | null} */
  let glideTarget = null;
  let glideDir = 0;
  let glideSpeed = 0;
  let suppressClick = false;
  // Reordering the tabs moves them in place without a new render, so read their order at each swipe.
  const orderedTabs = () => [...findAll(strip, '.list-tab')];
  const listPositions = (order = orderedTabs()) => {
    const limit = scrollLimit();
    return order.map(tab => Math.min(offset(tab), limit));
  };
  /** @param {number[]} positions @param {number} scroll */
  const nearestIndex = (positions, scroll) => positions.reduce((best, position, index) =>
    Math.abs(position - scroll) < Math.abs(positions[best] - scroll) ? index : best, 0);
  /** @param {number} index @param {number} count */
  const clampTarget = (index, count) => Math.max(0, Math.min(count - 1, index));
  /** @param {number[]} positions @param {number} scroll */
  function scrollPage(positions, scroll) {
    if (positions.length <= 1) return 0;
    let lo = 0;
    while (lo + 1 < positions.length && positions[lo + 1] <= scroll) lo++;
    const hi = Math.min(positions.length - 1, lo + 1);
    const span = positions[hi] - positions[lo];
    return span > 0 ? lo + Math.max(0, Math.min(1, (scroll - positions[lo]) / span)) : lo;
  }

  /** @param {PointerEvent} event */
  function startSwipe(event) {
    swipe = null;
    if (!phone.matches || event.pointerType === 'mouse' || !event.isPrimary || tabs.length < 2
        || strip.inert || board.classList.contains('drag-active')) return;
    const order = orderedTabs();
    const positions = listPositions(order);
    // A swipe that catches a gliding board remembers where it was headed so another swipe can advance immediately.
    const caught = swipeFrom !== null;
    const caughtTarget = caught ? glideTarget : null;
    const caughtDir = caught ? glideDir : 0;
    const caughtSpeed = caught ? glideSpeed : 0;
    const from = swipeFrom ?? nearestIndex(positions, board.scrollLeft);
    // Keep scroll snapping from pulling a caught board to a list before cancel() clears .list-switching.
    if (caught) {
      board.classList.add('list-swiping');
      cancel();
    }
    swipe = {
      id: event.pointerId, x: event.clientX, y: event.clientY, time: event.timeStamp,
      from, caughtTarget, caughtDir, caughtSpeed, startScroll: board.scrollLeft,
      order, positions, caught, active: false, samples: [],
    };
  }

  // Measure tab indicator and strip scroll positions once before a swipe or glide so neither forces layout per frame.
  // Tab widths are invariant across active/inactive states, so switching aria-current at the midpoint never shifts layout.
  /** @param {HTMLElement[]} order @param {number[]} positions */
  function measureTabTrack(order, positions) {
    const stripOffset = strip.scrollLeft;
    const viewportCenter = document.documentElement.clientWidth / 2;
    const maxStripScroll = Math.max(0, strip.scrollWidth - strip.clientWidth);
    const items = order.map((tab, i) => {
      const indicator = indicatorFor(tab);
      const rect = tab.getBoundingClientRect();
      const left = rect.left + stripOffset + indicator.offsetLeft;
      const width = indicator.offsetWidth;
      const center = Math.max(0, Math.min(stripOffset + (rect.left + rect.right) / 2 - viewportCenter, maxStripScroll));
      return { tab, indicator, pos: positions[i], left, width, center };
    });
    /** @param {number} scroll */
    return scroll => {
      if (reducedMotion() || !items.length) return;
      let lo = 0;
      while (lo + 1 < items.length && items[lo + 1].pos <= scroll) lo++;
      const hi = Math.min(items.length - 1, lo + 1);
      const a = items[lo];
      const b = items[hi];
      const span = b.pos - a.pos;
      const progress = span > 0 ? Math.max(0, Math.min(1, (scroll - a.pos) / span)) : 0;
      const nearest = progress > 0.5 ? b : a;
      markCurrent(nearest.tab);
      const left = mix(a.left, b.left, progress);
      const width = mix(a.width, b.width, progress);
      const center = mix(a.center, b.center, progress);
      if (nearest.width > 0) transformIndicator(nearest.indicator, left - nearest.left, width / nearest.width);
      if (strip.scrollLeft !== center) strip.scrollLeft = center;
    };
  }

  /** @param {PointerEvent} event */
  function moveSwipe(event) {
    if (!swipe || event.pointerId !== swipe.id) return;
    if (!swipe.active) {
      const dx = event.clientX - swipe.x;
      // A thumb swiping sideways rarely sets off level, so sideways is favoured (SwipeIntent.java).
      if (Math.abs(dx) < 8 || Math.abs(dx) * 1.25 < Math.abs(event.clientY - swipe.y)
          || board.classList.contains('drag-active')) return;
      swipe.active = true;
      swipe.samples.push({ time: swipe.time, x: swipe.x });
      swipe.x = event.clientX;
      swipe.scroll = board.scrollLeft;
      swipe.track = measureTabTrack(swipe.order, swipe.positions);
      board.classList.add('list-swiping');
    }
    const { positions } = swipe;
    const min = positions[0];
    const max = positions[positions.length - 1];
    const next = Math.max(min, Math.min(max, (swipe.scroll ?? 0) - (event.clientX - swipe.x)));
    board.scrollLeft = next;
    swipe.track?.(next);
    swipe.samples.push({ time: event.timeStamp, x: event.clientX });
    while (swipe.samples.length > 2 && event.timeStamp - swipe.samples[0].time > 100) swipe.samples.shift();
  }

  // Once the lists follow the finger, however it drifts the browser must not scroll the list under it, which
  // would cancel the swipe partway.
  /** @param {TouchEvent} event */
  function holdSwipe(event) {
    if (swipe?.active && event.cancelable) event.preventDefault();
  }

  /** @param {PointerEvent} event */
  function endSwipe(event) {
    if (!swipe || event.pointerId !== swipe.id) return;
    const ended = swipe;
    swipe = null;
    if (!ended.active) {
      if (ended.caught) {
        const { caughtTarget, caughtDir, caughtSpeed, from, order, positions } = ended;
        const rawDelta = ended.x - event.clientX;
        const rawElapsed = event.timeStamp - ended.time;
        const rawVelocity = rawElapsed > 0 ? rawDelta / rawElapsed : 0;
        if (caughtTarget !== null && caughtDir && rawDelta * caughtDir >= 8 && Math.abs(rawVelocity) > flickSpeed) {
          const nextTarget = clampTarget(caughtTarget + caughtDir, positions.length);
          const boostedSpeed = Math.max(Math.abs(rawVelocity), caughtSpeed * 1.25);
          glide(order, from, nextTarget, caughtDir * boostedSpeed, { boosted: true });
        } else if (caughtTarget !== null && caughtDir && rawDelta * caughtDir >= 0) {
          glide(order, from, caughtTarget, caughtDir * caughtSpeed);
        } else {
          glide(order, from, nearestIndex(positions, board.scrollLeft), 0);
        }
      }
      return;
    }
    if (event.type === 'pointerup') {
      suppressClick = true;
      setTimeout(() => { suppressClick = false; }, 0);
    }
    const { order, positions, from, caughtTarget, caughtDir, caughtSpeed, startScroll, samples } = ended;
    const first = samples[0];
    const last = samples[samples.length - 1];
    const elapsed = last ? last.time - first.time : 0;
    // Positive when the board moves toward later lists.
    const velocity = elapsed > 0 && event.timeStamp - last.time < 100 ? (first.x - last.x) / elapsed : 0;
    const currentPage = scrollPage(positions, board.scrollLeft);
    const dragDelta = board.scrollLeft - startScroll;
    const pageWidth = Math.max(1, board.clientWidth);
    // Another swipe in the same direction as an in-flight transition advances to the next list immediately.
    if (caughtTarget !== null && caughtDir) {
      const sameDirFlick = velocity * caughtDir > 0
        && (Math.abs(velocity) > flickSpeed || (dragDelta * caughtDir > 0 && Math.abs(velocity) > flickSpeed * .5));
      const sameDirDrag = velocity * caughtDir >= 0 && dragDelta * caughtDir > pageWidth * .25;
      if (sameDirFlick || sameDirDrag) {
        let target = caughtTarget + caughtDir;
        target = caughtDir > 0
          ? Math.max(target, Math.floor(currentPage) + 1)
          : Math.min(target, Math.ceil(currentPage) - 1);
        target = clampTarget(target, positions.length);
        const boostedSpeed = Math.max(Math.abs(velocity), caughtSpeed * 1.25);
        glide(order, from, target, caughtDir * boostedSpeed, { boosted: true });
        return;
      }
      if (velocity * caughtDir >= 0 && dragDelta * caughtDir >= 0) {
        const target = clampTarget(
          caughtDir > 0 ? Math.max(caughtTarget, Math.round(currentPage)) : Math.min(caughtTarget, Math.round(currentPage)),
          positions.length,
        );
        glide(order, from, target, caughtDir * Math.max(Math.abs(velocity), caughtSpeed));
        return;
      }
    }
    let target;
    if (Math.abs(velocity) > flickSpeed) {
      target = velocity > 0 ? Math.floor(currentPage) + 1 : Math.ceil(currentPage) - 1;
    } else if (!ended.caught) {
      const pageDelta = currentPage - from;
      target = Math.abs(pageDelta) > .3 && Math.abs(pageDelta) < .7
        ? from + Math.sign(pageDelta)
        : Math.round(currentPage);
    } else {
      target = Math.round(currentPage);
    }
    target = clampTarget(target, positions.length);
    glide(order, from, target, velocity);
  }

  /** @param {HTMLElement[]} order @param {number} from @param {number} target */
  function land(order, from, target) {
    swipeFrom = null;
    glideTarget = null;
    glideDir = 0;
    glideSpeed = 0;
    cancel();
    board.classList.remove('list-swiping');
    sync();
    if (order[target] !== order[from]) onStep();
  }

  /**
   * @param {HTMLElement[]} order @param {number} from @param {number} target @param {number} velocity
   * @param {{ boosted?: boolean }} [options]
   */
  function glide(order, from, target, velocity, { boosted = false } = {}) {
    const positions = listPositions(order);
    const end = positions[target];
    const start = board.scrollLeft;
    const distance = end - start;
    if (!distance || reducedMotion()) {
      board.scrollLeft = end;
      return land(order, from, target);
    }
    // Match the finger's release speed on ease-out cubic (3 * distance / speed) so gentle swipes glide softly
    // like a physical card, while faster or chained swipes move proportionally quicker.
    const pageWidth = Math.max(1, board.clientWidth);
    const pages = Math.abs(distance) / pageWidth;
    const baseDuration = Math.min(420, 200 + 200 * Math.min(1, pages) + 40 * Math.max(0, pages - 1));
    const speed = Math.sign(velocity) === Math.sign(distance) ? Math.abs(velocity) : 0;
    const minDuration = boosted ? 95 : 140;
    const duration = Math.max(minDuration, Math.min(baseDuration, speed ? 3 * Math.abs(distance) / speed : baseDuration));
    const track = measureTabTrack(order, positions);
    const started = performance.now();
    swipeFrom = from;
    glideTarget = target;
    glideDir = Math.sign(distance);
    glideSpeed = Math.max(speed, Math.abs(distance) / duration);
    board.classList.add('list-switching');
    board.classList.remove('list-swiping');
    /** @type {{ frame?: number }} */
    const ride = {};
    motion = ride;
    /** @param {number} now */
    function step(now) {
      const time = Math.min(1, Math.max(0, (now - started) / duration));
      const next = mix(start, end, 1 - (1 - time) ** 3);
      board.scrollLeft = next;
      if (time === 1) return land(order, from, target);
      track(next);
      ride.frame = requestAnimationFrame(step);
    }
    ride.frame = requestAnimationFrame(step);
  }

  board.addEventListener('scroll', sync, { passive: true });
  board.addEventListener('pointerdown', interrupt, { capture: true, passive: true });
  board.addEventListener('pointerdown', startSwipe, { passive: true });
  board.addEventListener('pointermove', moveSwipe, { passive: true });
  board.addEventListener('touchmove', holdSwipe, { passive: false });
  board.addEventListener('pointerup', endSwipe, { passive: true });
  board.addEventListener('pointercancel', endSwipe, { passive: true });
  board.addEventListener('click', event => {
    if (!suppressClick) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  strip.addEventListener('touchmove', () => {
    stopRecenter();
    interrupt();
  }, { passive: true });
  for (const element of [board, strip]) element.addEventListener('wheel', event => {
    if (element === strip) stopRecenter();
    interrupt(event);
  }, { passive: true });

  // Vertical scrolling inside a list slides an off-center tab strip smoothly back to the active tab.
  const recenterThreshold = 12;
  const scrollKeys = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);
  const recenterEvents = new AbortController();
  /** @type {{ body: HTMLElement, startTop: number, triggered: boolean } | null} */
  let listScroll = null;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let listScrollTimer;
  const clearListScroll = () => {
    clearTimeout(listScrollTimer);
    listScrollTimer = undefined;
    listScroll = null;
  };
  const expireListScroll = () => {
    clearTimeout(listScrollTimer);
    listScrollTimer = setTimeout(clearListScroll, 400);
  };
  /** @param {HTMLElement} body @param {boolean} [timed] */
  const trackListScroll = (body, timed = false) => {
    clearTimeout(listScrollTimer);
    listScrollTimer = undefined;
    if (listScroll?.body !== body) {
      listScroll = { body, startTop: body.scrollTop, triggered: false };
    }
    if (timed) expireListScroll();
  };
  strip.addEventListener('pointerdown', stopRecenter, { passive: true, signal: recenterEvents.signal });
  board.addEventListener('pointerdown', event => {
    const body = /** @type {HTMLElement | null | undefined} */ (/** @type {Element | null} */ (event.target)?.closest?.('.list-body'));
    if (body) trackListScroll(body);
  }, { passive: true, signal: recenterEvents.signal });
  board.addEventListener('wheel', event => {
    if (Math.abs(event.deltaY) === 0 || Math.abs(event.deltaY) < Math.abs(event.deltaX)) return;
    const body = /** @type {HTMLElement | null | undefined} */ (/** @type {Element | null} */ (event.target)?.closest?.('.list-body'));
    if (body) trackListScroll(body, true);
  }, { passive: true, signal: recenterEvents.signal });
  board.addEventListener('keydown', event => {
    if (isEditing(event.target) || !scrollKeys.has(event.key)) return;
    const body = /** @type {HTMLElement | null | undefined} */ (/** @type {Element | null} */ (event.target)?.closest?.('.list-body'));
    if (body) trackListScroll(body, true);
  }, { passive: true, signal: recenterEvents.signal });
  board.addEventListener('scroll', event => {
    if (!listScroll || listScroll.triggered || event.target !== listScroll.body) return;
    if (Math.abs(listScroll.body.scrollTop - listScroll.startTop) < recenterThreshold) {
      if (listScrollTimer) expireListScroll();
      return;
    }
    listScroll.triggered = true;
    recenterTab();
  }, { capture: true, passive: true, signal: recenterEvents.signal });
  window.addEventListener('pointerup', clearListScroll, { passive: true, signal: recenterEvents.signal });
  // Touch browsers fire pointercancel when native vertical scrolling takes over; keep tracking briefly.
  window.addEventListener('pointercancel', () => {
    if (listScroll) expireListScroll();
  }, { passive: true, signal: recenterEvents.signal });

  // A long press on a list tab opens list management mode (reorder lists). Keep the press from opening the browser's menu.
  const HOLD_MS = 350;
  const HOLD_SLOP = 8;
  const holdEvents = new AbortController();
  /** @type {{ pointerId: number, startX: number, startY: number, timer: ReturnType<typeof setTimeout> } | null} */
  let hold = null;
  let suppressTabClick = false;
  function cancelHold() {
    if (!hold) return;
    clearTimeout(hold.timer);
    hold = null;
  }
  strip.addEventListener('pointerdown', event => {
    if (event.button !== 0 || event.isPrimary === false || event.pointerType === 'pen') return;
    const tab = closestTo(event.target, '.list-tab');
    if (!tab) return;
    cancelHold();
    suppressTabClick = false;
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const startY = event.clientY;
    const timer = setTimeout(() => {
      if (!hold || hold.pointerId !== pointerId) return;
      hold = null;
      suppressTabClick = true;
      onHold();
      onReorder(tab);
    }, HOLD_MS);
    hold = { pointerId, startX, startY, timer };
  }, { passive: true, signal: holdEvents.signal });
  window.addEventListener('pointermove', event => {
    if (!hold || event.pointerId !== hold.pointerId) return;
    if (Math.hypot(event.clientX - hold.startX, event.clientY - hold.startY) > HOLD_SLOP) cancelHold();
  }, { passive: true, signal: holdEvents.signal });
  window.addEventListener('pointerup', event => {
    if (hold && event.pointerId === hold.pointerId) cancelHold();
    if (suppressTabClick) queueMicrotask(() => { suppressTabClick = false; });
  }, { passive: true, signal: holdEvents.signal });
  window.addEventListener('pointercancel', event => {
    if (hold && event.pointerId === hold.pointerId) cancelHold();
    suppressTabClick = false;
  }, { passive: true, signal: holdEvents.signal });
  strip.addEventListener('scroll', cancelHold, { passive: true, signal: holdEvents.signal });
  strip.addEventListener('click', event => {
    if (!suppressTabClick) return;
    suppressTabClick = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, { capture: true, signal: holdEvents.signal });
  strip.addEventListener('contextmenu', event => {
    if (/** @type {PointerEvent} */ (event).pointerType === 'touch') event.preventDefault();
  });
  strip.addEventListener('keydown', event => {
    const tab = closestTo(event.target, '.list-tab');
    if (tab && event.shiftKey && event.key === ' ' && !event.repeat && onReorder(tab)) event.preventDefault();
  });
  function dispose() {
    cancelHold();
    holdEvents.abort();
    clearListScroll();
    recenterEvents.abort();
    edgeObserver.disconnect();
    strip.removeEventListener('scroll', updateEdges);
    cancel();
  }

  return { cancel, dispose, interrupt, show, sync, previewTask, previewOrder, finishDrag };
}
