// In-app pull-to-sync on touch devices. Pulling down from the top of an unscrolled list
// triggers a workspace sync check in place (matching Android's SwipeRefreshLayout) instead of
// letting the browser run a full page reload.

const START_DISTANCE = 10;
const MAX_PULL = 80;
const THRESHOLD = 52;
const PULL_DAMPING = 110;
const MIN_REFRESH_MS = 350;

/** @param {Document} doc */
function createIndicator(doc) {
  const host = doc.createElement('div');
  host.id = 'pull-refresh';
  host.className = 'pull-refresh';
  host.setAttribute('aria-hidden', 'true');
  host.innerHTML = '<span class="pull-refresh-badge"><svg viewBox="0 0 20 20" fill="none" aria-hidden="true">'
    + '<circle cx="10" cy="10" r="7" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"></circle>'
    + '</svg></span>';
  return host;
}

/**
 * Returns true if the touched element or any ancestor up to `boundary` (or the window) is scrolled down.
 * @param {EventTarget | null} target
 * @param {HTMLElement} boundary
 * @param {Window} win
 */
function hasScrolledAncestor(target, boundary, win) {
  if ((win.scrollY ?? 0) >= 1) return true;
  for (let node = target instanceof Element ? target : null; node; node = node.parentElement) {
    if (node.scrollTop >= 1) return true;
    if (node === boundary) break;
  }
  return boundary.scrollTop >= 1;
}

/**
 * @param {HTMLElement} root
 * @param {{
 *   canStart: (target: EventTarget | null) => boolean,
 *   originTop?: () => number,
 *   onThreshold?: () => void,
 *   onRefresh: () => Promise<unknown> | void,
 *   doc?: Document,
 *   win?: Window,
 *   reducedMotion?: () => boolean,
 * }} options
 */
export function attachPullToRefresh(root, {
  canStart,
  originTop,
  onThreshold,
  onRefresh,
  doc = document,
  win = window,
  reducedMotion = () => false,
}) {
  const controller = new AbortController();
  const { signal } = controller;
  const indicator = createIndicator(doc);
  doc.body.append(indicator);

  /** @type {{ id: number, x: number, y: number, startY: number, active: boolean, ready: boolean } | null} */
  let pull = null;
  let refreshing = false;
  let disposed = false;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let progressResetTimer;

  const clearProgress = () => {
    clearTimeout(progressResetTimer);
    progressResetTimer = undefined;
    indicator.style.removeProperty('--pull-progress');
  };

  const retractIndicator = () => {
    indicator.classList.remove('is-pulling', 'is-ready', 'is-refreshing');
    indicator.style.removeProperty('--pull-y');
    clearTimeout(progressResetTimer);
    if (reducedMotion()) {
      indicator.style.removeProperty('--pull-progress');
    } else {
      // Keep the arc drawn while the badge slides back up and fades out over 200ms, instead of emptying on frame 1.
      progressResetTimer = setTimeout(clearProgress, 220);
    }
  };

  const cancelPull = () => {
    const wasActive = Boolean(pull?.active);
    pull = null;
    if (wasActive && !refreshing) retractIndicator();
  };

  root.addEventListener('touchstart', event => {
    pull = null;
    if (refreshing || event.touches.length !== 1) return;
    const [touch] = event.touches;
    if (hasScrolledAncestor(event.target, root, win)) return;
    if (!canStart(event.target)) return;
    pull = { id: touch.identifier, x: touch.clientX, y: touch.clientY, startY: touch.clientY, active: false, ready: false };
  }, { signal, passive: true });

  root.addEventListener('touchmove', event => {
    if (!pull || refreshing) return;
    if (event.touches.length !== 1) { cancelPull(); return; }
    const touch = [...event.changedTouches].find(item => item.identifier === pull?.id);
    if (!touch) return;
    if (!pull.active) {
      const dx = touch.clientX - pull.x;
      const dy = touch.clientY - pull.y;
      if (Math.abs(dx) < START_DISTANCE && Math.abs(dy) < START_DISTANCE) return;
      if (dy <= Math.abs(dx) || !event.cancelable || hasScrolledAncestor(event.target, root, win)
          || !canStart(event.target)) {
        pull = null;
        return;
      }
      pull.active = true;
      pull.startY = touch.clientY;
      clearTimeout(progressResetTimer);
      progressResetTimer = undefined;
      if (originTop) indicator.style.setProperty('--pull-origin', `${Math.max(0, Math.round(originTop()))}px`);
      indicator.classList.add('is-pulling');
    } else if (!canStart(event.target)) {
      cancelPull();
      return;
    }
    if (event.cancelable) event.preventDefault();
    const raw = Math.max(0, touch.clientY - pull.startY);
    const damped = MAX_PULL * (1 - Math.exp(-raw / PULL_DAMPING));
    const progress = Math.min(1, damped / THRESHOLD);
    indicator.style.setProperty('--pull-y', `${damped.toFixed(1)}px`);
    indicator.style.setProperty('--pull-progress', progress.toFixed(3));
    const ready = damped >= THRESHOLD;
    if (ready && !pull.ready) onThreshold?.();
    pull.ready = ready;
    indicator.classList.toggle('is-ready', ready);
  }, { signal, passive: false });

  /** @param {TouchEvent} event */
  const end = event => {
    const ended = pull;
    if (!ended || ![...event.changedTouches].some(item => item.identifier === ended.id)) return;
    pull = null;
    if (!ended.active) return;
    indicator.classList.remove('is-pulling', 'is-ready');
    if (event.type !== 'touchend' || !ended.ready) {
      retractIndicator();
      return;
    }
    refreshing = true;
    indicator.style.setProperty('--pull-y', `${THRESHOLD}px`);
    indicator.style.setProperty('--pull-progress', '1');
    indicator.classList.add('is-refreshing');
    const minWait = reducedMotion() ? Promise.resolve() : new Promise(resolve => setTimeout(resolve, MIN_REFRESH_MS));
    let refreshTask;
    try { refreshTask = Promise.resolve(onRefresh()); } catch (error) { refreshTask = Promise.reject(error); }
    Promise.allSettled([refreshTask, minWait]).finally(() => {
      refreshing = false;
      if (disposed) return;
      retractIndicator();
    });
  };

  root.addEventListener('touchend', end, { signal, passive: true });
  root.addEventListener('touchcancel', end, { signal, passive: true });

  return () => {
    disposed = true;
    clearTimeout(progressResetTimer);
    controller.abort();
    indicator.remove();
  };
}
