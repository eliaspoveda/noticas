import { icon } from './icons.js';
import { copy as t } from './text.js';

const directionThreshold = 8;
const refreshThreshold = 64;
const heldDistance = 52;
const loadingDistance = 46;
const settleDuration = 280;
const minimumSpin = 190;
const successDuration = 420;

export function attachPullToRefresh(app, { canRefresh, refresh, announce, pulse, reducedMotion }) {
  let gesture, list, refreshingListId, dismissTimer;
  const indicator = document.createElement('div');
  indicator.className = 'pull-refresh';
  indicator.setAttribute('aria-hidden', 'true');
  indicator.innerHTML = `${icon('refresh')}${icon('check')}<span></span>`;
  const feedback = indicator.lastElementChild;

  function showIn(nextList) {
    if (list && list !== nextList) {
      list.removeAttribute('data-pull-refresh');
      list.style.removeProperty('--pull-distance');
    }
    list = nextList;
    if (!list) return indicator.remove();
    indicator.style.setProperty('--pull-badge-end', `${list.querySelector('.list-body').clientHeight - 36}px`);
    list.querySelector('.list-head').append(indicator);
  }

  function show(state, distance) {
    indicator.dataset.state = state;
    if (!list) return;
    list.dataset.pullRefresh = state;
    list.style.setProperty('--pull-distance', `${distance}px`);
  }

  function dismiss() {
    if (!list || list.dataset.pullRefresh === 'settling') return;
    clearTimeout(dismissTimer);
    list.dataset.pullRefresh = 'settling';
    list.style.setProperty('--pull-distance', '0px');
    dismissTimer = setTimeout(() => showIn(null), settleDuration);
  }

  function cancel() {
    if (gesture?.pulling) dismiss();
    gesture = null;
  }

  app.addEventListener('touchstart', event => {
    cancel();
    if (refreshingListId) return;
    dismiss();
    if (event.touches.length !== 1 || !canRefresh()) return;
    const touchedList = event.target.closest('#board > .list');
    const body = touchedList?.querySelector('.list-body');
    if (!body || body.scrollTop > 1 || event.target.closest('input:not([type="checkbox"]),textarea,[contenteditable]')) return;
    const { identifier, clientX, clientY } = event.touches[0];
    gesture = { list: touchedList, body, identifier, clientX, clientY, distance: 0, pulling: false };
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
      clearTimeout(dismissTimer);
      showIn(list);
    }
    event.preventDefault();
    gesture.distance = dy;
    const progress = Math.max(0, dy / refreshThreshold);
    const armed = progress >= 1;
    // Start close to the finger and add more resistance as the list stretches.
    const distance = 2 * heldDistance * progress / (1 + progress);
    show(armed ? 'ready' : 'pulling', distance);
    indicator.style.setProperty('--pull-turn', `${Math.min(progress, 1) - .5}turn`);
    indicator.style.setProperty('--pull-opacity', Math.min(1, progress * 1.25));
    indicator.style.setProperty('--pull-scale', .78 + Math.min(1, progress) * .22);
    if (armed && !gesture.feltThreshold) {
      gesture.feltThreshold = true;
      pulse();
    }
  }, { passive: false });

  app.addEventListener('touchend', async () => {
    if (!gesture?.pulling || gesture.distance < refreshThreshold || !canRefresh()) return cancel();
    refreshingListId = gesture.list.dataset.list;
    gesture = null;
    show('refreshing', loadingDistance);
    announce(t.refreshing);
    const [updated] = await Promise.all([
      refresh().catch(() => false),
      reducedMotion() ? null : new Promise(resolve => setTimeout(resolve, minimumSpin)),
    ]);
    refreshingListId = null;
    if (updated) {
      show('success', 0);
      announce(t.refreshed);
      if (list) dismissTimer = setTimeout(() => showIn(null), successDuration);
    } else {
      feedback.textContent = navigator.onLine ? t.refreshFailed : t.refreshOffline;
      show('feedback', loadingDistance);
      announce(feedback.textContent);
      if (list) dismissTimer = setTimeout(dismiss, 2000);
    }
  });

  app.addEventListener('touchcancel', cancel);

  return {
    restore() {
      if (list?.isConnected) return;
      gesture = null;
      // Applying a synced workspace redraws the board before refresh resolves.
      const next = refreshingListId && document.getElementById(`board-list-${refreshingListId}`);
      showIn(next);
      if (next) show('refreshing', loadingDistance);
    },
  };
}
