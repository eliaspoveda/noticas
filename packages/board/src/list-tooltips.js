import { keyboardFocus } from './focus.js';

export function attachListTooltips(app) {
  let tooltip;
  let trigger;
  let timer;

  function hide() {
    clearTimeout(timer);
    trigger = null;
    if (tooltip) tooltip.hidden = true;
  }

  function createTooltip() {
    const element = document.createElement('div');
    element.className = 'list-tooltip';
    element.setAttribute('aria-hidden', 'true');
    element.append(document.createElement('span'));
    element.addEventListener('pointerleave', event => {
      if (!trigger?.contains(event.relatedTarget) && !trigger?.matches(keyboardFocus)) hide();
    });
    document.body.append(element);
    return element;
  }

  function show(button, delay) {
    hide();
    trigger = button;
    timer = setTimeout(() => {
      if (!button.isConnected || button.matches('[aria-expanded="true"]') || !button.getClientRects().length) return hide();
      const rect = button.getBoundingClientRect();
      tooltip ??= createTooltip();
      tooltip.firstElementChild.textContent = button.dataset.tooltip;
      tooltip.hidden = false;
      const { offsetWidth: width, offsetHeight: height } = tooltip;
      const left = rect.left + (rect.width - width) / 2;
      const top = rect.bottom + height <= innerHeight ? rect.bottom : rect.top - height;
      tooltip.classList.toggle('above', top < rect.top);
      tooltip.style.left = `${Math.max(8, Math.min(innerWidth - width - 8, left))}px`;
      tooltip.style.top = `${top}px`;
    }, delay);
  }

  app.addEventListener('pointerover', event => {
    const button = event.target.closest('button[data-tooltip]');
    if (event.pointerType !== 'touch' && button && button !== trigger) show(button, 350);
  });
  app.addEventListener('pointerout', event => {
    if (!trigger?.contains(event.target) || trigger.contains(event.relatedTarget)
        || tooltip?.contains(event.relatedTarget) || trigger.matches(keyboardFocus)) return;
    hide();
  });
  app.addEventListener('focusin', event => {
    if (event.target.matches('button[data-tooltip]') && event.target.matches(keyboardFocus)) show(event.target, 0);
  });
  app.addEventListener('focusout', event => {
    if (event.target === trigger) hide();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' || (event.target === trigger && [' ', 'Enter'].includes(event.key))) hide();
  });
  document.addEventListener('pointerdown', hide, true);
  document.addEventListener('scroll', hide, true);
  window.addEventListener('resize', hide);
  window.addEventListener('blur', hide);
  return hide;
}
