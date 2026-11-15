export function trackScrollbarHighlights(board) {
  const highlights = new Set();
  let painted = new Set();
  let paintedHighlights = new Set();
  let frame = null;

  function schedule() {
    frame ??= requestAnimationFrame(paint);
  }

  function paint() {
    frame = null;
    if (!board.isConnected) return;
    const lists = new Map();
    const nextHighlights = new Set();
    for (const highlight of highlights) {
      const body = highlight.closest('.list-body');
      if (!board.contains(body) || highlight.closest('.task-drop-placeholder')) {
        highlights.delete(highlight);
        continue;
      }
      // Indented rows have their own inset, rounded highlight; do not paint a full-width band.
      if (highlight.matches('.task-highlight') && highlight.closest('.task[data-parent-task]')) {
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

      if (!lists.has(body)) {
        const { paddingInlineEnd } = getComputedStyle(body);
        lists.set(body, {
          hasGutter: body.offsetWidth > body.clientWidth || parseFloat(paddingInlineEnd) > 0,
          top: body.getBoundingClientRect().top,
          bands: [],
        });
      }
      const { hasGutter, top: bodyTop, bands } = lists.get(body);
      if (!hasGutter) continue;
      const { top, height } = highlight.getBoundingClientRect();
      const fill = isSearchCue ? 'var(--search-target-cue-fill)' : 'var(--hover-highlight)';
      const color = `color-mix(in srgb,${fill} ${opacity * 100}%,transparent)`;
      // Paint the row and gutter together so their edges cannot round to different pixels.
      const band = `linear-gradient(${color},${color}) left ${top - bodyTop}px / 100% ${height}px no-repeat`;
      if (isSearchCue) bands.unshift(band);
      else bands.push(band);
      nextHighlights.add(highlight);
    }

    const next = new Set();
    for (const [body, { bands }] of lists) {
      if (!bands.length) continue;
      body.style.setProperty('--task-scrollbar-highlight', bands.join(','));
      next.add(body);
    }
    for (const body of painted) {
      if (!next.has(body)) body.style.removeProperty('--task-scrollbar-highlight');
    }
    painted = next;
    for (const highlight of paintedHighlights) {
      if (!nextHighlights.has(highlight)) highlight.removeAttribute('data-scrollbar-highlight');
    }
    for (const highlight of nextHighlights) {
      if (!paintedHighlights.has(highlight)) highlight.setAttribute('data-scrollbar-highlight', '');
    }
    paintedHighlights = nextHighlights;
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
