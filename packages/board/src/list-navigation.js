const indicatorFor = tab => tab.querySelector('.list-tab-indicator');
const listFor = tab => document.getElementById(tab.getAttribute('aria-controls'));
const mix = (start, end, progress) => start + (end - start) * progress;

export function attachListNavigation(board, strip, reducedMotion) {
  let motion;
  const currentTab = () => strip.querySelector('[aria-current]');
  const scrollLimit = () => board.scrollWidth - board.clientWidth;
  const offset = tab => listFor(tab).offsetLeft - board.firstElementChild.offsetLeft;

  function markCurrent(tab, reveal) {
    const previous = currentTab();
    if (previous !== tab) {
      previous?.removeAttribute('aria-current');
      tab.setAttribute('aria-current', 'true');
    }
    if (reveal) tab.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  }

  function sync() {
    if (motion || !strip.clientWidth || board.classList.contains('drag-active')) return;
    const previous = currentTab();
    const limit = scrollLimit();
    const scroll = board.scrollLeft;
    let nearest, distance = Infinity;
    for (const tab of strip.children) {
      const delta = Math.abs(scroll - Math.min(offset(tab), limit));
      // Wide Android boards can share the same final offset across several tabs.
      if (delta < distance || (delta === distance && tab === previous)) {
        nearest = tab;
        distance = delta;
      }
    }
    if (nearest !== previous) markCurrent(nearest, true);
  }

  function cancel() {
    if (!motion) return;
    cancelAnimationFrame(motion.frame);
    motion.indicator.style.transform = '';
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
      markCurrent(tab, reveal);
      return;
    }

    // Own the scroll position until the target is reached. Native snapping
    // would otherwise catch the board at each intermediate list.
    board.classList.add('list-switching');
    const boardStart = board.scrollLeft;
    const boardEnd = Math.min(offset(tab), scrollLimit());
    const stripStart = strip.scrollLeft;
    const tabBounds = tab.getBoundingClientRect();
    const stripBounds = strip.getBoundingClientRect();
    const revealOffset = tabBounds.left < stripBounds.left ? tabBounds.left - stripBounds.left
      : Math.max(0, tabBounds.right - stripBounds.right);
    const stripEnd = Math.max(0, Math.min(stripStart + revealOffset, strip.scrollWidth - strip.clientWidth));
    markCurrent(tab, false);
    const indicator = indicatorFor(tab);
    const to = indicator.getBoundingClientRect();
    const duration = Math.min(310, 190 + 45 * Math.abs(boardEnd - boardStart) / board.clientWidth);
    const started = performance.now();
    motion = { indicator };

    function move(now) {
      const time = reducedMotion() ? 1 : Math.min(1, Math.max(0, (now - started) / duration));
      const progress = 1 - (1 - time) ** 3;
      board.scrollLeft = mix(boardStart, boardEnd, progress);
      if (reveal) strip.scrollLeft = mix(stripStart, stripEnd, progress);
      const shift = mix(from.left - to.left, 0, progress);
      const scale = mix(from.width / to.width, 1, progress);
      indicator.style.transform = `translateX(${shift}px) scaleX(${scale})`;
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
