export function trackScrollbarHighlights(board) {
  const highlights = new Set();
  let painted = new Set();
  let frame = null;

  function schedule() {
    frame ??= requestAnimationFrame(paint);
  }

  function paint() {
    frame = null;
    if (!board.isConnected) return;
    const gutters = new Map();
    for (const highlight of highlights) {
      const body = highlight.closest('.list-body');
      if (!board.contains(body) || highlight.closest('.task-drop-placeholder')) {
        highlights.delete(highlight);
        continue;
      }
      const isCompletedToggle = highlight.matches('.completed-toggle');
      const isSearchCue = highlight.matches('.search-target-cue');
      const style = getComputedStyle(highlight, isCompletedToggle ? '::after' : null);
      const opacity = Number(style.opacity);
      const fading = highlight.getAnimations({ subtree: isCompletedToggle })
        .some(animation => isSearchCue || animation.transitionProperty === 'opacity');
      if (fading) schedule();
      else if (!opacity) highlights.delete(highlight);
      if (!opacity || style.visibility !== 'visible') continue;

      if (!gutters.has(body)) {
        const { direction, paddingInlineEnd } = getComputedStyle(body);
        const padding = parseFloat(paddingInlineEnd);
        gutters.set(body, {
          width: body.offsetWidth - body.clientWidth + padding,
          edge: body.clientLeft || (padding && direction === 'rtl') ? 'left' : 'right',
          top: body.getBoundingClientRect().top,
          bands: [],
        });
      }
      const { width, edge, top: bodyTop, bands } = gutters.get(body);
      if (!width) continue;
      const { top, height } = highlight.getBoundingClientRect();
      const fill = isSearchCue ? style.backgroundColor : 'var(--hover-highlight)';
      const color = `color-mix(in srgb,${fill} ${opacity * 100}%,transparent)`;
      // Paint the scroller's background behind the thumb.
      const band = `linear-gradient(${color},${color}) ${edge} ${top - bodyTop}px / ${width}px ${height}px no-repeat`;
      if (isSearchCue) bands.unshift(band);
      else bands.push(band);
    }

    const next = new Set();
    for (const [body, { bands }] of gutters) {
      if (!bands.length) continue;
      body.style.setProperty('--task-scrollbar-highlight', bands.join(','));
      next.add(body);
    }
    for (const body of painted) {
      if (!next.has(body)) body.style.removeProperty('--task-scrollbar-highlight');
    }
    painted = next;
  }

  function trackTransition(event) {
    if (event.propertyName !== 'opacity') return;
    const { target, pseudoElement } = event;
    const isRowHighlight = pseudoElement === '::after' ? target.matches('.completed-toggle')
      : !pseudoElement && target.matches('.task-highlight');
    if (!isRowHighlight) return;
    highlights.add(target);
    schedule();
  }

  board.addEventListener('transitionrun', trackTransition);
  board.addEventListener('transitionend', trackTransition);
  board.addEventListener('transitioncancel', trackTransition);
  board.addEventListener('scroll', () => {
    if (highlights.size) schedule();
  }, true);
  return cue => {
    if (cue) highlights.add(cue);
    else {
      for (const highlight of board.querySelectorAll('.task:hover .task-highlight,.completed-toggle:hover')) {
        highlights.add(highlight);
      }
    }
    if (highlights.size || painted.size) schedule();
  };
}
