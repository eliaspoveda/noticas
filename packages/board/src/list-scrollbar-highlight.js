function roundedLeadingBand(width, height, radius, color, opacity, rtl) {
  // Extend the rounded rectangle past the trailing edge and let the SVG crop it square.
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect x="${rtl ? -radius : 0}" width="${width + radius}" height="${height}" rx="${radius}" fill="${color}" opacity="${opacity}"/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

export function trackScrollbarHighlights(board) {
  const highlights = new Set();
  let painted = new Set();
  let paintedHighlights = new Set();
  /** @type {number | null} */
  let frame = null;
  let syncHover = false;

  function addHovered() {
    // Ctrl-click selected rows keep their highlight without the pointer.
    for (const highlight of board.querySelectorAll('.task:is(:hover,.task-selected) .task-highlight,.completed-toggle:hover')) {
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
          // A band stays put while the rows scroll on their own layer, so a scrolling list shows the
          // rows' own highlights until it stops.
          scrolling: body.classList.contains('scrolling'),
          rect: body.getBoundingClientRect(),
          bands: [],
        });
      }
      const { hasGutter, scrolling, rect: bodyRect, bands } = lists.get(body);
      if (!hasGutter || scrolling) continue;
      const { left, right, top, height } = highlight.getBoundingClientRect();
      // Bands are measured from the list's border box, which includes the scrollbar on either side.
      const y = top - bodyRect.top;
      const rtl = style.direction === 'rtl';
      // Paint the row and gutter together so their edges cannot round to different pixels.
      let band;
      if (isPanel || isIndented) {
        // The edit panel and indented rows run from their leading edge across the gutter.
        const x = rtl ? 0 : Math.max(0, left - bodyRect.left);
        const width = rtl ? right - bodyRect.left : bodyRect.right - left;
        if (width <= 0 || height <= 0) continue;
        if (isPanel) {
          // The edit panel is opaque, so rows that overlap at their borders don't add up to brighter dividers.
          const top = Math.floor(y), bandHeight = Math.ceil(y + height) - top;
          const color = `color-mix(in srgb,var(--hover-highlight) ${opacity * 100}%,transparent)`;
          const box = `${x}px ${top}px / ${width}px ${bandHeight}px no-repeat border-box`;
          band = `linear-gradient(${color},${color}) ${box},linear-gradient(var(--surface),var(--surface)) ${box}`;
        } else {
          const radius = parseFloat(style.borderStartStartRadius);
          const image = roundedLeadingBand(width, height, radius, style.color, opacity, rtl);
          band = `${image} ${x}px ${y}px / ${width}px ${height}px no-repeat border-box`;
        }
      } else {
        // A selected row tints its highlight, so the band takes the row's own colour.
        const fill = isSearchCue ? 'var(--search-target-cue-fill)' : isCue ? 'var(--sync-change-cue-fill)'
          : style.getPropertyValue('--hover-highlight').trim() || 'var(--hover-highlight)';
        const color = `color-mix(in srgb,${fill} ${opacity * 100}%,transparent)`;
        band = `linear-gradient(${color},${color}) 0 ${y}px / 100% ${height}px no-repeat border-box`;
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
  // a still pointer, and show the row under it once scrolling stops. Bands step aside meanwhile.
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
    }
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
