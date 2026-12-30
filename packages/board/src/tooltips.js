import { keyboardFocus } from './focus.js';
import { phoneLayout } from './platform.js';

export function attachTooltips() {
  /** @type {HTMLDivElement | null} */
  let tooltip = null;
  /** @type {HTMLElement | null} */
  let trigger = null;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;

  function hasKeyboardFocus() {
    const active = document.activeElement;
    return Boolean(active && trigger?.contains(active) && active.matches(keyboardFocus));
  }

  /** @param {Node | null} [surface] */
  function hide(surface) {
    if (surface && (!trigger || !surface.contains(trigger))) return;
    clearTimeout(timer);
    trigger = null;
    if (tooltip) tooltip.hidden = true;
  }

  function createTooltip() {
    const element = document.createElement('div');
    element.className = 'control-tooltip';
    element.setAttribute('aria-hidden', 'true');
    element.append(document.createElement('span'));
    element.addEventListener('pointerleave', event => {
      if (!trigger?.contains(/** @type {Node | null} */ (event.relatedTarget)) && !hasKeyboardFocus()) hide();
    });
    return element;
  }

  /**
   * @param {HTMLElement} control
   * @param {number} delay
   */
  function show(control, delay) {
    hide();
    trigger = control;
    timer = setTimeout(() => {
      if (!control.isConnected || control.matches('[aria-expanded="true"]') || !control.getClientRects().length) return hide();
      // A control that shows its own name, as in the expanded sidebar, needs no tooltip repeating it.
      if (getComputedStyle(control).getPropertyValue('--tooltip').trim() === 'none') return hide();
      const rect = control.getBoundingClientRect();
      const host = control.closest('dialog') || document.body;
      tooltip ??= createTooltip();
      if (tooltip.parentElement !== host) host.append(tooltip);
      if (tooltip.firstElementChild) tooltip.firstElementChild.textContent = control.dataset.tooltip ?? '';
      // Controls in the sidebar name themselves to its right, over the lists, rather than below. The layout says where:
      // a phone's or Android tablet's top bar keeps them below.
      const beside = getComputedStyle(control).getPropertyValue('--tooltip-side').trim() === 'end';
      tooltip.classList.toggle('beside', beside);
      tooltip.hidden = false;
      const { offsetWidth: width, offsetHeight: height } = tooltip;
      if (beside) {
        tooltip.classList.remove('above');
        tooltip.style.left = `${rect.right}px`;
        tooltip.style.top = `${Math.max(8, Math.min(innerHeight - height - 8, rect.top + (rect.height - height) / 2))}px`;
        return;
      }
      const left = rect.left + (rect.width - width) / 2;
      const spaceBelow = innerHeight - rect.bottom;
      const above = height > spaceBelow && rect.top > spaceBelow;
      tooltip.classList.toggle('above', above);
      tooltip.style.left = `${Math.max(8, Math.min(innerWidth - width - 8, left))}px`;
      tooltip.style.top = `${above ? rect.top - height : rect.bottom}px`;
    }, delay);
  }

  document.addEventListener('pointerover', event => {
    const target = /** @type {Element | null} */ (event.target);
    const control = /** @type {HTMLElement | null} */ (target?.closest?.('[data-tooltip]') ?? null);
    if (event.pointerType !== 'touch' && !event.buttons && control && control !== trigger) show(control, 350);
  });
  document.addEventListener('pointerout', event => {
    if (!trigger?.contains(/** @type {Node | null} */ (event.target)) || trigger.contains(/** @type {Node | null} */ (event.relatedTarget))
        || tooltip?.contains(/** @type {Node | null} */ (event.relatedTarget)) || hasKeyboardFocus()) return;
    hide();
  });
  document.addEventListener('focusin', event => {
    if (window.matchMedia?.(phoneLayout)?.matches) return;
    const target = /** @type {Element | null} */ (event.target);
    const control = /** @type {HTMLElement | null} */ (target?.closest?.('[data-tooltip]') ?? null);
    if (control && target?.matches(keyboardFocus)) show(control, control.closest('dialog') ? 200 : 0);
  });
  document.addEventListener('focusout', event => {
    if (trigger?.contains(/** @type {Node | null} */ (event.target)) && !trigger.contains(/** @type {Node | null} */ (event.relatedTarget))) hide();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      if (tooltip && !tooltip.hidden && tooltip.parentElement?.matches('dialog')) event.preventDefault();
      hide();
    } else if (trigger?.contains(/** @type {Node | null} */ (event.target)) && [' ', 'Enter'].includes(event.key)) hide();
  });
  document.addEventListener('close', event => hide(/** @type {Node | null} */ (event.target)), true);
  document.addEventListener('pointerdown', () => hide(), true);
  document.addEventListener('scroll', () => hide(), true);
  window.addEventListener('resize', () => hide());
  window.addEventListener('blur', () => hide());
  return hide;
}
