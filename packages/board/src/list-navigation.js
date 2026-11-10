const indicatorFor = tab => tab.querySelector('.list-tab-indicator');
const listFor = tab => document.getElementById(tab.getAttribute('aria-controls'));
const mix = (start, end, progress) => start + (end - start) * progress;

export function attachListNavigation(board, strip, reducedMotion) {
  let motion;
  let transformedIndicator;
  const currentTab = () => strip.querySelector('[aria-current]');
  const scrollLimit = () => board.scrollWidth - board.clientWidth;
  const offset = tab => listFor(tab).offsetLeft - board.firstElementChild.offsetLeft;

  function markCurrent(tab) {
    const previous = currentTab();
    if (previous !== tab) {
      previous?.removeAttribute('aria-current');
      tab.setAttribute('aria-current', 'true');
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

  function show(tab, { animate = false, reveal = true } = {}) {
    if (!strip.clientWidth) return;
    const previous = currentTab();
    const animateSelection = animate && !reducedMotion() && previous;
    if (animateSelection && previous === tab && motion) return;
    const from = animateSelection && previous !== tab ? indicatorFor(previous).getBoundingClientRect() : null;
    cancel();
    if (!from) {
      board.scrollTo({ left: offset(tab), behavior: 'instant' });
      markCurrent(tab);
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
    markCurrent(tab);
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
  return { cancel, interrupt, show, sync };
}
