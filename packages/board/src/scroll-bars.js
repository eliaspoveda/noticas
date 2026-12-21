// Tracks vertical list scroll on phones so the top bar and bottom category bar
// hide and reappear 1:1 with the scroll speed, rather than snapping on a threshold.

export const SCROLL_BARS_MIN_OVERFLOW = 96;
export const SCROLL_BARS_TRAVEL = 52;

export function createScrollBarController({
  travel = SCROLL_BARS_TRAVEL,
  isActive = () => true,
  onChange = () => {},
} = {}) {
  let offset = 0;
  let activeBody = null;
  let lastScrollTop = 0;

  function setOffset(next, { animate = false } = {}) {
    const clamped = Math.max(0, Math.min(travel, next));
    if (clamped === offset) return;
    offset = clamped;
    onChange(offset / travel, { animate });
  }

  function show({ animate = true } = {}) {
    if (activeBody) {
      lastScrollTop = Math.max(0, activeBody.scrollTop);
    }
    setOffset(0, { animate });
  }

  function sync(body) {
    activeBody = body || null;
    lastScrollTop = body ? Math.max(0, body.scrollTop) : 0;
  }

  function switchList(body, { animate = true } = {}) {
    activeBody = body || null;
    if (!body || !isActive()) {
      lastScrollTop = body ? Math.max(0, body.scrollTop) : 0;
      setOffset(0, { animate });
      return;
    }
    const maxScroll = Math.max(0, body.scrollHeight - body.clientHeight);
    const clampedTop = Math.max(0, Math.min(maxScroll, body.scrollTop));
    lastScrollTop = clampedTop;
    if (maxScroll < SCROLL_BARS_MIN_OVERFLOW) {
      setOffset(0, { animate });
      return;
    }
    if (clampedTop < offset) {
      setOffset(clampedTop, { animate });
    }
  }

  function onScroll(body) {
    if (!body || !isActive()) {
      show({ animate: true });
      return;
    }
    const maxScroll = Math.max(0, body.scrollHeight - body.clientHeight);
    if (maxScroll < SCROLL_BARS_MIN_OVERFLOW) {
      if (body === activeBody) show({ animate: true });
      return;
    }
    const rawTop = body.scrollTop;
    const clampedTop = Math.max(0, Math.min(maxScroll, rawTop));
    if (body !== activeBody) {
      activeBody = body;
      lastScrollTop = clampedTop;
      if (clampedTop < offset) setOffset(clampedTop, { animate: false });
      return;
    }
    // Ignore rubber-band overscroll outside [0, maxScroll].
    if (rawTop < 0 || rawTop > maxScroll) {
      lastScrollTop = clampedTop;
      return;
    }
    const dy = clampedTop - lastScrollTop;
    lastScrollTop = clampedTop;
    if (dy === 0) return;

    let next = Math.max(0, Math.min(travel, offset + dy));
    // Never leave bars more hidden than the distance scrolled from the top of the list.
    if (clampedTop < next) next = clampedTop;
    setOffset(next, { animate: false });
  }

  return {
    get progress() { return offset / travel; },
    get hidden() { return offset >= travel; },
    onScroll,
    show,
    sync,
    switchList,
  };
}
