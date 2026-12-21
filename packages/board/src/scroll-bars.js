// Hides the phone's top bar and bottom category bar while scrolling down a list,
// and brings them back on an upward scroll or when the user switches context.

export const SCROLL_BARS_MIN_OVERFLOW = 96;
export const SCROLL_BARS_HIDE_THRESHOLD = 32;
export const SCROLL_BARS_SHOW_THRESHOLD = 20;
export const SCROLL_BARS_TOP_ZONE = 16;
export const SCROLL_BARS_HIDE_MIN_TOP = 48;

export function createScrollBarController({
  isActive = () => true,
  onChange = () => {},
} = {}) {
  let hidden = false;
  let activeBody = null;
  let lastScrollTop = 0;
  let delta = 0;

  function setHidden(next) {
    if (hidden === next) return;
    hidden = next;
    onChange(hidden);
  }

  function show() {
    delta = 0;
    if (activeBody) {
      lastScrollTop = Math.max(0, activeBody.scrollTop);
    }
    setHidden(false);
  }

  function sync(body) {
    activeBody = body || null;
    lastScrollTop = body ? Math.max(0, body.scrollTop) : 0;
    delta = 0;
  }

  function onScroll(body) {
    if (!body || !isActive()) {
      show();
      return;
    }
    const maxScroll = Math.max(0, body.scrollHeight - body.clientHeight);
    if (maxScroll < SCROLL_BARS_MIN_OVERFLOW) {
      if (body === activeBody) show();
      return;
    }
    const rawTop = body.scrollTop;
    const clampedTop = Math.max(0, Math.min(maxScroll, rawTop));
    if (body !== activeBody) {
      activeBody = body;
      lastScrollTop = clampedTop;
      delta = 0;
      if (clampedTop <= SCROLL_BARS_TOP_ZONE) setHidden(false);
      return;
    }
    // Ignore rubber-band overscroll outside [0, maxScroll].
    if (rawTop < 0 || rawTop > maxScroll) {
      lastScrollTop = clampedTop;
      return;
    }
    if (clampedTop <= SCROLL_BARS_TOP_ZONE) {
      lastScrollTop = clampedTop;
      delta = 0;
      setHidden(false);
      return;
    }
    const dy = clampedTop - lastScrollTop;
    lastScrollTop = clampedTop;
    if (dy === 0) return;

    if (dy > 0) {
      delta = delta < 0 ? dy : delta + dy;
      if (!hidden && delta >= SCROLL_BARS_HIDE_THRESHOLD && clampedTop >= SCROLL_BARS_HIDE_MIN_TOP) {
        delta = 0;
        setHidden(true);
      }
    } else {
      delta = delta > 0 ? dy : delta + dy;
      if (hidden && delta <= -SCROLL_BARS_SHOW_THRESHOLD) {
        delta = 0;
        setHidden(false);
      }
    }
  }

  return {
    get hidden() { return hidden; },
    onScroll,
    show,
    sync,
  };
}
