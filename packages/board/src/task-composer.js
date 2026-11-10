import { copy as t } from './text.js';
import { childTaskFieldsHTML, compactDialogHTML, resizeTaskInput, watchChildTaskFields } from './view.js';
import { isAndroid } from './platform.js';

export function showTaskComposer({ dialog, open, trackChanges, save, discard }) {
  const confirmationTitle = 'task-discard-title';
  const confirmationDescription = 'task-discard-description';
  open(`<form class="task-composer">
    <h2 id="dialog-title" class="sr-only">${t.newTask}</h2>
    <textarea name="title" rows="1" maxlength="300" placeholder="${t.newTask}" aria-label="${t.newTask}" enterkeyhint="done" required autofocus></textarea>
    <textarea id="task-composer-details" name="details" rows="1" maxlength="10000" placeholder="${t.addDetails}" aria-label="${t.details}"></textarea>
    ${childTaskFieldsHTML()}
    <div class="task-composer-actions">
      <button type="submit" disabled>${t.saveTask}</button>
    </div>
  </form>
  <dialog id="task-discard-confirmation" role="alertdialog" aria-labelledby="${confirmationTitle}" aria-describedby="${confirmationDescription}">
    ${compactDialogHTML(t.discardTaskTitle,
      `<p id="${confirmationDescription}" class="dialog-description">${t.discardTaskBody}</p>`, `
        <button type="button" data-keep-task autofocus>${t.cancel}</button>
        <button type="button" class="danger-text" data-discard-task>${t.discardTask}</button>`,
      { titleId: confirmationTitle })}
  </dialog>`);
  const form = dialog.querySelector('.task-composer');
  const { title, details } = form.elements;
  const confirmation = dialog.querySelector('#task-discard-confirmation');
  let lastField = title;
  const childFields = form.querySelector('.child-task-fields');
  const readChildTitles = watchChildTaskFields(childFields);
  trackChanges(() => Boolean(title.value.trim() || details.value.trim() || readChildTitles().length));
  form.addEventListener('focusin', ({ target }) => {
    if (target === title || target === details || childFields.contains(target)) lastField = target;
  });
  confirmation.querySelector('[data-keep-task]').addEventListener('click', () => {
    confirmation.close();
    lastField.focus({ preventScroll: true });
  });
  confirmation.querySelector('[data-discard-task]').addEventListener('click', discard);
  confirmation.addEventListener('close', () => {
    if (dialog.open && !confirmation.open) lastField.focus({ preventScroll: true });
  });
  const submit = form.querySelector('[type="submit"]');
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
      dialog.style.setProperty('--composer-center', `${viewport.offsetTop + viewport.height / 2}px`);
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
      resizeTaskInput(details);
    }
  }

  form.addEventListener('input', ({ target }) => {
    submit.disabled = !title.value.trim();
    if (resize && (target === title || target === details)) resizeTaskInput(target);
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (title.value.trim()) save({ title: title.value.trim(), details: details.value.trim(), childTitles: readChildTitles() });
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
  window.addEventListener('resize', position, { signal });
  viewport?.addEventListener('resize', position, { signal });
  viewport?.addEventListener('scroll', position, { signal });
  dialog.addEventListener('close', () => {
    events.abort();
    keyboardSlide?.cancel();
  }, { once: true });
  position();
}
