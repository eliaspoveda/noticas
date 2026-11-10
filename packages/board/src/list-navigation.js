const indicatorFor = tab => tab.querySelector('.list-tab-indicator');
const listFor = tab => document.getElementById(tab.getAttribute('aria-controls'));
const mix = (start, end, progress) => start + (end - start) * progress;

export function attachBoardNavigation(board, controls) {
  const [previous, next] = controls.children;

  function sync() {
    if (board.classList.contains('drag-active')) return;
    const limit = board.scrollWidth - board.clientWidth;
    controls.hidden = limit <= 0;
    previous.setAttribute('aria-disabled', board.scrollLeft <= .5);
    next.setAttribute('aria-disabled', board.scrollLeft >= limit - .5);
  }

  board.addEventListener('scroll', sync, { passive: true });
  return {
    sync,
    move(button) {
      if (button.getAttribute('aria-disabled') === 'true') return;
      const first = board.firstElementChild;
      const step = first.nextElementSibling.offsetLeft - first.offsetLeft;
      board.scrollBy({ left: step * Number(button.dataset.direction), behavior: 'instant' });
      sync();
    },
  };
}

export function attachListNavigation(board, strip, reducedMotion, onReorder, onSelect) {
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
    for (const tab of strip.children) {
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
