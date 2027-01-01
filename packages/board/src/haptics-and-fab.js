// Live-region announcements, haptics pulses, mobile FAB spring press animation, and paste-truncation notices.
import { phrases as p } from './text.js';
import {
  ease, easeMove, prefersReducedMotion, pressDownDuration, pressElement, pressOvershoot, pressReleaseDuration, pressScale, pulseOut,
} from './motion.js';

const TAPPABLE_SELECTOR = 'button:not(:disabled),[role="button"],[role="tab"],[role="menuitem"],[role="option"],summary,a[href],label:has(input:not(:disabled))';

/**
 * @param {{
 *   doc?: Document,
 *   categoryManager: HTMLDialogElement | null,
 *   getToasts: () => Pick<import('./toasts.js').Toasts, 'show'>,
 *   android: { androidHaptic: (kind: string) => void } | null,
 *   isHapticsEnabled: () => boolean,
 *   setReminderPickerHaptics: (cb: () => void) => void,
 * }} options
 */
export function createHapticsAndFab({
  doc = document,
  categoryManager,
  getToasts,
  android,
  isHapticsEnabled,
  setReminderPickerHaptics,
}) {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let announceTimer;
  let lastPulse = -Infinity;

  /** @type {Animation | null} */
  let fabPress = null;
  /** @type {HTMLElement | null} */
  let fabPressEl = null;
  /** @type {number | null} */
  let fabPressPointerId = null;
  let fabPressed = false;
  let fabDipRunning = false;

  // The open modal dialog on top, if any, other than the category manager, which places its notices itself.
  function topDialog() {
    const open = [...doc.querySelectorAll('dialog[open]')].filter(each => each.matches(':modal'));
    const top = /** @type {HTMLDialogElement | null} */ (open.find(each => !each.querySelector('dialog[open]')) ?? null);
    return top === categoryManager ? null : top;
  }

  /** @param {HTMLElement} host */
  function dialogAnnouncer(host) {
    let live = /** @type {HTMLElement | null} */ (host.querySelector(':scope [data-dialog-announcer]'));
    if (!live) {
      live = Object.assign(doc.createElement('div'), { className: 'sr-only' });
      live.dataset.dialogAnnouncer = '';
      live.setAttribute('role', 'status');
      live.setAttribute('aria-atomic', 'true');
      host.append(live);
    }
    return live;
  }

  /** @param {string} text */
  function announce(text) {
    const host = topDialog();
    const live = doc.querySelector('#category-manager[open] [role="status"], #editor[open] .list-reorder [role="status"]')
      || (host && dialogAnnouncer(host))
      || doc.querySelector('#announcer');
    if (!live) return;
    live.textContent = '';
    clearTimeout(announceTimer);
    announceTimer = setTimeout(() => { live.textContent = text; }, 35);
  }

  /** @param {string} message */
  function confirmChange(message) {
    getToasts().show({ message, wrap: true, timed: true, host: topDialog() });
    announce(message);
  }

  /** @param {string} [kind] */
  function pulse(kind = 'tick') {
    if (android && isHapticsEnabled() && doc.visibilityState === 'visible') {
      const now = performance.now();
      if (kind === 'tick' && now - lastPulse < 80) return;
      lastPulse = now;
      try { android.androidHaptic(kind); } catch { /* Haptics are never required for an interaction. */ }
    }
  }

  function cancelFabPress() {
    if (fabPress) {
      const prev = fabPress;
      fabPress = null;
      prev.cancel();
    }
    fabDipRunning = false;
  }

  /** @param {HTMLElement | null} [target] */
  function releaseFabPress(target) {
    const el = target ?? fabPressEl;
    const from = el ? getComputedStyle(el).transform : '';
    cancelFabPress();
    fabPressEl = null;
    if (!el || typeof el.animate !== 'function' || prefersReducedMotion()) return;
    const anim = el.animate([
      { transform: from && from !== 'none' ? from : `scale(${pressScale})`, easing: ease },
      { transform: `scale(${pressOvershoot})`, offset: 0.55, easing: easeMove },
      { transform: 'scale(1)' },
    ], { duration: pressReleaseDuration });
    fabPress = anim;
    anim.onfinish = () => {
      if (fabPress === anim) fabPress = null;
    };
  }

  /**
   * @param {HTMLElement} button
   * @param {number} pointerId
   */
  function pressFabDown(button, pointerId) {
    if (typeof button.animate !== 'function' || prefersReducedMotion()) return;
    fabPressPointerId = pointerId;
    fabPressEl = button;
    fabPressed = true;
    const from = getComputedStyle(button).transform;
    cancelFabPress();
    fabDipRunning = true;
    const anim = button.animate([
      { transform: from && from !== 'none' ? from : 'scale(1)', easing: pulseOut },
      { transform: `scale(${pressScale})` },
    ], { duration: pressDownDuration, fill: 'forwards' });
    fabPress = anim;
    anim.onfinish = () => {
      if (fabPress !== anim) return;
      fabDipRunning = false;
      if (!fabPressed) releaseFabPress(button);
    };
  }

  /** @param {HTMLElement} button */
  function pulseFab(button) {
    if (fabDipRunning || fabPress) return;
    fabPressed = false;
    fabPress = pressElement(button);
    if (fabPress) {
      const anim = fabPress;
      anim.onfinish = () => {
        if (fabPress === anim) fabPress = null;
      };
    }
  }

  setReminderPickerHaptics(() => pulse());

  doc.addEventListener('pointerdown', event => {
    if (!(event.target instanceof Element)) return;
    const fab = /** @type {HTMLButtonElement | null} */ (event.target.closest('.add-task-fab'));
    if (!fab || fab.disabled || doc.body.classList.contains('tab-stale')) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    pressFabDown(fab, event.pointerId);
  }, { passive: true });

  /** @param {PointerEvent} event */
  const endFabPress = event => {
    if (!fabPressed || (fabPressPointerId !== null && event.pointerId !== fabPressPointerId)) return;
    fabPressed = false;
    fabPressPointerId = null;
    if (event.type === 'pointercancel' || !fabDipRunning) releaseFabPress();
  };
  doc.addEventListener('pointerup', endFabPress, { passive: true });
  doc.addEventListener('pointercancel', endFabPress, { passive: true });

  doc.addEventListener('click', event => {
    if (/** @type {PointerEvent} */ (event).pointerType === 'touch' && event.target instanceof Element && event.target.closest(TAPPABLE_SELECTOR)) {
      pulse();
    }
  }, { capture: true, passive: true });

  // A field stops at its character limit, cutting a long paste short; announce it so the end isn't lost unseen.
  doc.addEventListener('paste', event => {
    const field = event.target;
    if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) || field.maxLength <= 0) return;
    const pasted = event.clipboardData?.getData('text/plain') ?? '';
    const kept = field.value.length - Math.abs((field.selectionEnd ?? 0) - (field.selectionStart ?? 0));
    if (kept + pasted.length <= field.maxLength) return;
    const message = p.pasteCut(field.maxLength);
    getToasts().show({ message, wrap: true, timed: true, inCategoryManager: Boolean(categoryManager?.open), host: topDialog() });
    announce(message);
  });

  function dispose() {
    clearTimeout(announceTimer);
    announceTimer = undefined;
    cancelFabPress();
    fabPressEl = null;
    fabPressed = false;
    fabPressPointerId = null;
  }

  return { topDialog, announce, confirmChange, pulse, pulseFab, dispose };
}
