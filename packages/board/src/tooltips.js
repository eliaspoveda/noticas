import { keyboardFocus } from './focus.js';

export function attachTooltips() {
  let tooltip;
  let trigger;
  let timer;

  function hasKeyboardFocus() {
    return trigger?.contains(document.activeElement) && document.activeElement.matches(keyboardFocus);
  }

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
      if (!trigger?.contains(event.relatedTarget) && !hasKeyboardFocus()) hide();
    });
    return element;
  }

  function show(control, delay) {
    hide();
    trigger = control;
    timer = setTimeout(() => {
      if (!control.isConnected || control.matches('[aria-expanded="true"]') || !control.getClientRects().length) return hide();
      const rect = control.getBoundingClientRect();
      const host = control.closest('dialog') || document.body;
      tooltip ??= createTooltip();
      if (tooltip.parentElement !== host) host.append(tooltip);
      tooltip.firstElementChild.textContent = control.dataset.tooltip;
      tooltip.hidden = false;
      const { offsetWidth: width, offsetHeight: height } = tooltip;
      const left = rect.left + (rect.width - width) / 2;
      const spaceBelow = innerHeight - rect.bottom;
      const above = height > spaceBelow && rect.top > spaceBelow;
      tooltip.classList.toggle('above', above);
      tooltip.style.left = `${Math.max(8, Math.min(innerWidth - width - 8, left))}px`;
      tooltip.style.top = `${above ? rect.top - height : rect.bottom}px`;
    }, delay);
  }

  document.addEventListener('pointerover', event => {
    const control = event.target.closest('[data-tooltip]');
    if (event.pointerType !== 'touch' && !event.buttons && control && control !== trigger) show(control, 350);
  });
  document.addEventListener('pointerout', event => {
    if (!trigger?.contains(event.target) || trigger.contains(event.relatedTarget)
        || tooltip?.contains(event.relatedTarget) || hasKeyboardFocus()) return;
    hide();
  });
  document.addEventListener('focusin', event => {
    const control = event.target.closest('[data-tooltip]');
    if (control && event.target.matches(keyboardFocus)) show(control, control.closest('dialog') ? 200 : 0);
  });
  document.addEventListener('focusout', event => {
    if (trigger?.contains(event.target) && !trigger.contains(event.relatedTarget)) hide();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      if (tooltip && !tooltip.hidden && tooltip.parentElement?.matches('dialog')) event.preventDefault();
      hide();
    } else if (trigger?.contains(event.target) && [' ', 'Enter'].includes(event.key)) hide();
  });
  document.addEventListener('close', event => hide(event.target), true);
  document.addEventListener('pointerdown', () => hide(), true);
  document.addEventListener('scroll', () => hide(), true);
  window.addEventListener('resize', () => hide());
  window.addEventListener('blur', () => hide());
  return hide;
}
