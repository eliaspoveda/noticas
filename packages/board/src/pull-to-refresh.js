import { icon } from './icons.js';
import { copy as t } from './text.js';

const directionThreshold = 8;
const refreshThreshold = 64;
const indicatorTravel = 32;

export function attachPullToRefresh(app, { canRefresh, refresh, announce, pulse }) {
  let gesture;
  let refreshing = false;
  let feedbackTimer;
  const indicator = document.createElement('div');
  indicator.className = 'pull-refresh';
  indicator.setAttribute('aria-hidden', 'true');
  indicator.innerHTML = `${icon('refresh')}<span></span>`;
  const feedback = indicator.lastElementChild;

  function cancel() {
    gesture = null;
    if (!refreshing) indicator.remove();
  }

  app.addEventListener('touchstart', event => {
    cancel();
    if (refreshing || event.touches.length !== 1 || !canRefresh()) return;
    const list = event.target.closest('#board > .list');
    const body = list?.querySelector('.list-body');
    if (!body || body.scrollTop > 1 || event.target.closest('input:not([type="checkbox"]),textarea,[contenteditable]')) return;
    const { identifier, clientX, clientY } = event.touches[0];
    gesture = { list, body, identifier, clientX, clientY, distance: 0, pulling: false };
  }, { passive: true });

  app.addEventListener('touchmove', event => {
    if (!gesture) return;
    const touch = event.touches[0];
    const { list, body, identifier, clientX, clientY } = gesture;
    if (!list.isConnected || body.scrollTop > 1 || !canRefresh() || event.defaultPrevented || !event.cancelable ||
        event.touches.length !== 1 || touch.identifier !== identifier) return cancel();
    const dx = Math.abs(touch.clientX - clientX);
    const dy = touch.clientY - clientY;
    if (!gesture.pulling) {
      if (Math.max(dx, Math.abs(dy)) < directionThreshold) return;
      if (dy <= dx) return cancel();
      gesture.pulling = true;
      gesture.indicatorEnd = Math.min(9, body.clientHeight - 36);
      clearTimeout(feedbackTimer);
      list.querySelector('.list-head').append(indicator);
    }
    event.preventDefault();
    gesture.distance = dy;
    const progress = Math.min(1, Math.max(0, dy / refreshThreshold));
    indicator.dataset.state = progress === 1 ? 'ready' : 'pulling';
    indicator.style.setProperty('--pull-offset', `${gesture.indicatorEnd - (1 - progress) * indicatorTravel}px`);
    indicator.style.setProperty('--pull-turn', `${progress * .75}turn`);
    indicator.style.setProperty('--pull-opacity', progress);
  }, { passive: false });

  app.addEventListener('touchend', async () => {
    if (!gesture?.pulling || gesture.distance < refreshThreshold || !canRefresh()) return cancel();
    gesture = null;
    refreshing = true;
    indicator.dataset.state = 'refreshing';
    pulse();
    announce(t.refreshing);
    let message;
    try {
      if (await refresh()) announce(t.refreshed);
      else message = navigator.onLine ? t.refreshFailed : t.refreshOffline;
    } catch {
      message = t.refreshFailed;
    } finally {
      refreshing = false;
    }
    if (message) {
      feedback.textContent = message;
      indicator.dataset.state = 'feedback';
      announce(message);
      feedbackTimer = setTimeout(() => indicator.remove(), 2000);
    } else indicator.remove();
  });

  app.addEventListener('touchcancel', cancel);
}
