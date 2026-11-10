const indicatorFor = tab => tab.querySelector('.list-tab-indicator');
const listFor = tab => document.getElementById(tab.getAttribute('aria-controls'));
const mix = (start, end, progress) => start + (end - start) * progress;

export function attachBoardNavigation(board, footer, reducedMotion) {
  const scrollbar = footer.querySelector('.board-scrollbar');
  const [previous, next] = footer.querySelector('.board-navigation').children;
  const scrollLimit = () => board.scrollWidth - board.clientWidth;
  let motion;
  let mirroredPosition;

  function syncPosition() {
    scrollbar.scrollLeft = board.scrollLeft;
    // Ignore the scrollbar event from mirroring the board's own scroll.
    mirroredPosition = scrollbar.scrollLeft;
    const position = motion?.destination ?? board.scrollLeft;
    previous.setAttribute('aria-disabled', position <= .5);
    next.setAttribute('aria-disabled', position >= scrollLimit() - .5);
  }

  function sync() {
    if (board.classList.contains('drag-active')) return;
    const limit = scrollLimit();
    footer.hidden = limit <= 0;
    scrollbar.style.setProperty('--board-scroll-range', `${limit}px`);
    syncPosition();
  }

  function cancel() {
    if (!motion) return;
    cancelAnimationFrame(motion.frame);
    motion = null;
    sync();
  }

  function move(direction) {
    const first = board.firstElementChild;
    const step = first.nextElementSibling.offsetLeft - first.offsetLeft;
    const start = board.scrollLeft;
    // Count repeated steps from the pending destination, even while the board is moving.
    const from = motion?.destination ?? start;
    const destination = Math.max(0, Math.min(scrollLimit(), from + step * direction));
    if (destination === from) return;
    cancel();
    if (reducedMotion() || destination === start) {
      board.scrollLeft = destination;
      sync();
      return;
    }

    const started = performance.now();
    let position = start;
    function animate(now) {
      if (board.scrollLeft !== position) return cancel();
      const time = reducedMotion() ? 1 : Math.min(1, Math.max(0, (now - started) / 240));
      board.scrollLeft = mix(start, destination, 1 - (1 - time) ** 3);
      position = board.scrollLeft;
      if (time === 1) cancel();
      else motion.frame = requestAnimationFrame(animate);
    }
    motion = { destination, frame: requestAnimationFrame(animate) };
    sync();
  }

  board.addEventListener('scroll', syncPosition, { passive: true });
  scrollbar.addEventListener('scroll', () => {
    const position = scrollbar.scrollLeft;
    if (position === mirroredPosition) return;
    cancel();
    board.scrollLeft = position;
    syncPosition();
  }, { passive: true });
  scrollbar.addEventListener('pointerdown', cancel, { passive: true });
  scrollbar.addEventListener('wheel', cancel, { passive: true });
  board.addEventListener('pointerdown', cancel, { capture: true, passive: true });
  board.addEventListener('wheel', event => {
    if (event.deltaX || event.shiftKey) cancel();
  }, { passive: true });
  board.addEventListener('keydown', event => {
    if (event.target !== board || event.defaultPrevented || event.isComposing
        || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const direction = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
    if (!direction || !footer.clientWidth || board.classList.contains('drag-active')) return;
    event.preventDefault();
    move(direction);
  });
  return { cancel, move, sync };
}

export function attachListNavigation(board, strip, reducedMotion, onReorder, onSelect) {
  const tabs = strip.querySelectorAll('.list-tab');
  let motion;
  let transformedIndicator;
  let press;
  let reorderedTab;
  const currentTab = () => strip.querySelector('[aria-current]');
  const scrollLimit = () => board.scrollWidth - board.clientWidth;
  const offset = tab => listFor(tab).offsetLeft - board.firstElementChild.offsetLeft;

  function markCurrent(tab, remember = true) {
    const previous = currentTab();
    if (previous !== tab) {
      previous?.removeAttribute('aria-current');
      tab.setAttribute('aria-current', 'true');
      if (remember) onSelect(tab.dataset.id);
    }
  }

  function transformIndicator(indicator, shift, scale) {
    if (transformedIndicator && transformedIndicator !== indicator) transformedIndicator.style.transform = '';
    transformedIndicator = indicator;
    if (indicator) indicator.style.transform = `translateX(${shift}px) scaleX(${scale})`;
  }

  function revealPosition(left, right) {
    const bounds = strip.getBoundingClientRect();
    const shift = left < bounds.left ? left - bounds.left : Math.max(0, right - bounds.right);
    return Math.max(0, Math.min(strip.scrollLeft + shift, strip.scrollWidth - strip.clientWidth));
  }

  function sync() {
    if (motion || !strip.clientWidth || board.classList.contains('drag-active')) return;
    const previous = currentTab();
    const limit = scrollLimit();
    const scroll = board.scrollLeft;
    let before, after;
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
    const between = before && after && start < scroll && scroll < end;
    const progress = between ? (scroll - start) / (end - start) : 0;
    const nearest = progress > 0.5 || (progress === 0.5 && after === previous) ? after : before ?? after;

    if (between && !reducedMotion()) {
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
      const reveal = revealPosition(mix(from.left, to.left, progress), mix(from.right, to.right, progress));
      markCurrent(nearest);
      if (nearest === before) transformIndicator(first, left - firstLeft, width / firstWidth);
      else transformIndicator(second, left - secondLeft, width / secondWidth);
      if (strip.scrollLeft !== reveal) strip.scrollLeft = reveal;
    } else {
      transformIndicator();
      markCurrent(nearest);
      if (nearest !== previous) nearest.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    }
  }

  function cancel() {
    cancelPress();
    transformIndicator();
    if (!motion) return;
    cancelAnimationFrame(motion.frame);
    motion = null;
    board.classList.remove('list-switching');
  }

  function interrupt() {
    if (!motion) return;
    cancel();
    sync();
  }

  function show(tab, { animate = false, reveal = true, remember = true } = {}) {
    if (!strip.clientWidth) return;
    const previous = currentTab();
    const animateSelection = animate && !reducedMotion() && previous;
    if (animateSelection && previous === tab && motion) return;
    const from = animateSelection && previous !== tab ? indicatorFor(previous).getBoundingClientRect() : null;
    cancel();
    if (!from) {
      board.scrollTo({ left: offset(tab), behavior: 'instant' });
      markCurrent(tab, remember);
      if (reveal) tab.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
      return;
    }

    // Own the scroll position until the target is reached. Native snapping
    // would otherwise catch the board at each intermediate list.
    board.classList.add('list-switching');
    const boardStart = board.scrollLeft;
    const boardEnd = Math.min(offset(tab), scrollLimit());
    const stripStart = strip.scrollLeft;
    const tabBounds = tab.getBoundingClientRect();
    const stripEnd = revealPosition(tabBounds.left, tabBounds.right);
    markCurrent(tab, remember);
    const indicator = indicatorFor(tab);
    const to = indicator.getBoundingClientRect();
    const duration = Math.min(310, 190 + 45 * Math.abs(boardEnd - boardStart) / board.clientWidth);
    const started = performance.now();
    motion = {};

    function move(now) {
      const time = reducedMotion() ? 1 : Math.min(1, Math.max(0, (now - started) / duration));
      const progress = 1 - (1 - time) ** 3;
      board.scrollLeft = mix(boardStart, boardEnd, progress);
      if (reveal) strip.scrollLeft = mix(stripStart, stripEnd, progress);
      const shift = mix(from.left - to.left, 0, progress);
      const scale = mix(from.width / to.width, 1, progress);
      transformIndicator(indicator, shift, scale);
      if (time === 1) cancel();
      else motion.frame = requestAnimationFrame(move);
    }
    move(started);
  }

  board.addEventListener('scroll', sync, { passive: true });
  board.addEventListener('pointerdown', interrupt, { capture: true, passive: true });
  strip.addEventListener('touchmove', interrupt, { passive: true });
  for (const element of [board, strip]) element.addEventListener('wheel', interrupt, { passive: true });

  function cancelPress(event) {
    if (!press || (event?.pointerId !== undefined && event.pointerId !== press.id)) return;
    clearTimeout(press.timer);
    press = null;
  }

  strip.addEventListener('pointerdown', event => {
    cancelPress();
    reorderedTab = null;
    const tab = event.target.closest('.list-tab');
    if (!tab || event.pointerType !== 'touch' || !event.isPrimary || event.button !== 0) return;
    const { pointerId: id, clientX: x, clientY: y } = event;
    press = { id, x, y, timer: setTimeout(() => {
      press = null;
      if (tab.isConnected && !document.hidden && onReorder(tab)) reorderedTab = tab;
    }, 400) };
  });
  strip.addEventListener('pointermove', event => {
    if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 8) cancelPress(event);
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture', 'scroll']) {
    strip.addEventListener(type, cancelPress);
  }
  strip.addEventListener('contextmenu', event => {
    if (press || reorderedTab || event.pointerType === 'touch') event.preventDefault();
  });
  strip.addEventListener('click', event => {
    if (!reorderedTab || !event.detail || reorderedTab !== event.target.closest('.list-tab')) return;
    event.preventDefault();
    event.stopPropagation();
    reorderedTab = null;
  }, true);
  strip.addEventListener('keydown', event => {
    const tab = event.target.closest('.list-tab');
    if (tab && event.shiftKey && event.key === ' ' && !event.repeat && onReorder(tab)) event.preventDefault();
  });
  return { cancel, interrupt, show, sync };
}
