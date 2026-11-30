function roundedLeadingBand(width, height, radius, color, opacity, rtl) {
  // Extend the rounded rectangle past the trailing edge and let the SVG crop it square.
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect x="${rtl ? -radius : 0}" width="${width + radius}" height="${height}" rx="${radius}" fill="${color}" opacity="${opacity}"/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

export function trackScrollbarHighlights(board) {
  const highlights = new Set();
  let painted = new Set();
  let paintedHighlights = new Set();
  let frame = null;
  let syncHover = false;

  function addHovered() {
    for (const highlight of board.querySelectorAll('.task:hover .task-highlight,.completed-toggle:hover')) {
      highlights.add(highlight);
    }
  }

  function schedule() {
    frame ??= requestAnimationFrame(paint);
  }

  function paint() {
    frame = null;
    if (!board.isConnected) return;
    if (syncHover) {
      syncHover = false;
      addHovered();
    }
    const lists = new Map();
    const nextHighlights = new Set();
    // The open subtask editor highlights with the edit panel but has no fading highlight of its own to track.
    const editors = [...board.querySelectorAll('.task-inline-subtasks:not([inert]) .task-subtask-editor')];
    for (const highlight of [...highlights, ...editors]) {
      const isEditor = highlight.matches('.task-subtask-editor');
      const body = highlight.closest('.list-body');
      if (!board.contains(body) || highlight.closest('.task-drop-placeholder')) {
        highlights.delete(highlight);
        continue;
      }
      const isPanel = isEditor || highlight.matches('.task-edit-panel > .task-highlight');
      const isIndented = !isPanel && highlight.matches('.task[data-parent-task] > .task-highlight');
      const isCompletedToggle = highlight.matches('.completed-toggle');
      const isSearchCue = highlight.matches('.search-target-cue');
      const isCue = isSearchCue || highlight.matches('.sync-change-cue');
      const style = getComputedStyle(highlight, isCompletedToggle ? '::after' : isEditor ? '::before' : null);
      const opacity = isEditor ? 1 : Number(style.opacity);
      // The editor grows in and out, so follow its size until it settles.
      const fading = isEditor ? highlight.closest('.task-inline-subtasks').getAnimations().length > 0
        : highlight.getAnimations({ subtree: isCompletedToggle })
          .some(animation => isCue || animation.transitionProperty === 'opacity');
      if (fading) schedule();
      else if (!opacity) highlights.delete(highlight);
      if (!opacity || style.visibility !== 'visible') continue;

      if (!lists.has(body)) {
        const { paddingInlineEnd } = getComputedStyle(body);
        lists.set(body, {
          hasGutter: body.offsetWidth > body.clientWidth || parseFloat(paddingInlineEnd) > 0,
          rect: body.getBoundingClientRect(),
          // Bands scroll with the rows, so measure them from the top of the content.
          offset: body.scrollTop - body.clientTop,
          bands: [],
        });
      }
      const { hasGutter, rect: bodyRect, offset, bands } = lists.get(body);
      if (!hasGutter) continue;
      const { left, right, top, height } = highlight.getBoundingClientRect();
      const y = top - bodyRect.top + offset;
      // Paint the row and gutter together so their edges cannot round to different pixels.
      let band;
      if (isPanel) {
        // The edit panel is opaque, so rows that overlap at their borders don't add up to brighter dividers.
        const rtl = style.direction === 'rtl';
        const x = rtl ? 0 : Math.max(0, left - bodyRect.left);
        const width = rtl ? right - bodyRect.left : bodyRect.right - left;
        const top = Math.floor(y), bandHeight = Math.ceil(y + height) - top;
        if (width <= 0 || bandHeight <= 0) continue;
        const color = `color-mix(in srgb,var(--hover-highlight) ${opacity * 100}%,transparent)`;
        const box = `${x}px ${top}px / ${width}px ${bandHeight}px no-repeat local`;
        band = `linear-gradient(${color},${color}) ${box},linear-gradient(var(--surface),var(--surface)) ${box}`;
      } else if (isIndented) {
        const rtl = style.direction === 'rtl';
        const width = rtl ? right - bodyRect.left : bodyRect.right - left;
        if (width <= 0 || height <= 0) continue;
        const radius = parseFloat(style.borderStartStartRadius);
        const image = roundedLeadingBand(width, height, radius, style.color, opacity, rtl);
        band = `${image} ${rtl ? 'left' : 'right'} ${y}px / ${width}px ${height}px no-repeat local`;
      } else {
        const fill = isSearchCue ? 'var(--search-target-cue-fill)' : isCue ? 'var(--sync-change-cue-fill)' : 'var(--hover-highlight)';
        const color = `color-mix(in srgb,${fill} ${opacity * 100}%,transparent)`;
        band = `linear-gradient(${color},${color}) left ${y}px / 100% ${height}px no-repeat local`;
      }
      if (isCue) bands.unshift(band);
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
  // Mouse hover switches row highlights without a transition, so follow the pointer instead.
  const trackHover = () => {
    syncHover = true;
    schedule();
  };
  board.addEventListener('pointerover', trackHover);
  board.addEventListener('pointerout', trackHover);
  // Hide hover highlights while a list scrolls, so they don't flicker across the rows passing under
  // a still pointer, and show the row under it once scrolling stops.
  const scrollEnds = new Map();
  const endScroll = scroller => {
    clearTimeout(scrollEnds.get(scroller));
    scrollEnds.delete(scroller);
    scroller.classList.remove('scrolling');
    trackHover();
  };
  board.addEventListener('scroll', ({ target }) => {
    if (!(target instanceof Element)) return;
    if (!target.classList.contains('scrolling')) {
      target.classList.add('scrolling');
      trackHover();
    } else if (highlights.size) schedule();
    // Browsers without scrollend still end the pause once scroll events stop arriving.
    clearTimeout(scrollEnds.get(target));
    scrollEnds.set(target, setTimeout(endScroll, 'onscrollend' in window ? 1000 : 150, target));
  }, true);
  board.addEventListener('scrollend', ({ target }) => {
    if (target instanceof Element && target.classList.contains('scrolling')) endScroll(target);
  }, true);
  return cue => {
    if (cue) highlights.add(cue);
    else addHovered();
    if (highlights.size || painted.size) schedule();
  };
}
