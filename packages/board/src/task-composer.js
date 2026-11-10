import { copy as t } from './text.js';
import { iconButton, resizeTaskInput } from './view.js';
import { isAndroid } from './platform.js';

export function showTaskComposer({ dialog, open, save }) {
  open(`<form class="task-composer">
    <h2 id="dialog-title" class="sr-only">${t.newTask}</h2>
    <textarea name="title" rows="1" maxlength="300" placeholder="${t.newTask}" aria-label="${t.newTask}" enterkeyhint="done" required autofocus></textarea>
    <textarea id="task-composer-details" name="details" rows="2" maxlength="10000" placeholder="${t.addDetails}" aria-label="${t.details}" hidden></textarea>
    <div class="task-composer-actions">
      ${iconButton('task.compose-details', t.addDetails, 'details', 'aria-controls="task-composer-details" aria-expanded="false"')}
      <button type="submit" disabled>${t.saveTask}</button>
    </div>
  </form>`);
  const form = dialog.querySelector('.task-composer');
  const { title, details } = form.elements;
  const submit = form.querySelector('[type="submit"]');
  const addDetails = form.querySelector('[aria-controls="task-composer-details"]');
  const viewport = window.visualViewport;
  const events = new AbortController();
  const { signal } = events;
  const resize = !CSS.supports('field-sizing: content');
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let previousHeight = viewport?.height;
  let keyboardSlide;

  function position() {
    if (!dialog.open || !form.isConnected) return;
    if (viewport) {
      // Mobile browsers can resize the visible area while leaving fixed elements in place.
      const bottom = document.documentElement.clientHeight - viewport.height - viewport.offsetTop;
      dialog.style.setProperty('--composer-bottom', `${Math.max(0, bottom)}px`);
      dialog.style.setProperty('--composer-height', `${viewport.height}px`);
      const shrink = previousHeight - viewport.height;
      previousHeight = viewport.height;
      // Some browsers deliver the keyboard inset as one large resize during its animation.
      if (!isAndroid && shrink > 64 && viewport.scale === 1 && !reduceMotion.matches
          && document.activeElement === title) {
        keyboardSlide?.cancel();
        // Keep the focused title above the keyboard throughout the short adjustment.
        const distance = Math.min(shrink, dialog.offsetHeight - title.offsetTop - title.offsetHeight - 16);
        keyboardSlide = dialog.animate([
          { transform: `translateY(${Math.max(0, distance)}px)` }, { transform: 'none' },
        ], { duration: 130, easing: 'cubic-bezier(.2,.8,.2,1)' });
      }
    }
    if (resize) {
      resizeTaskInput(title);
      if (!details.hidden) resizeTaskInput(details);
    }
  }

  form.addEventListener('input', ({ target }) => {
    submit.disabled = !title.value.trim();
    if (resize) resizeTaskInput(target);
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (title.value.trim()) save({ title: title.value.trim(), details: details.value.trim() });
  });
  title.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    if (!submit.disabled) form.requestSubmit();
  });
  form.querySelector('.task-composer-actions').addEventListener('pointerdown', event => {
    // Keep the keyboard in place until the button's click runs.
    if (event.button === 0 && event.target.closest('button')) event.preventDefault();
  });
  addDetails.addEventListener('click', () => {
    details.hidden = false;
    addDetails.setAttribute('aria-expanded', 'true');
    if (resize) resizeTaskInput(details);
    details.focus({ preventScroll: true });
  });
  window.addEventListener('resize', position, { signal });
  viewport?.addEventListener('resize', position, { signal });
  viewport?.addEventListener('scroll', position, { signal });
  dialog.addEventListener('close', () => {
    events.abort();
    keyboardSlide?.cancel();
  }, { once: true });
  position();
}
