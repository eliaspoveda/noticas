import { isAndroid } from './platform.js';
import { copy as t } from './text.js';
import { compactDialogHTML, resizeTaskInput } from './view.js';

export function showTaskComposer({ dialog, open, trackChanges, save, discard }) {
  const confirmationTitle = 'task-discard-title';
  const confirmationDescription = 'task-discard-description';
  const viewport = window.visualViewport;
  const waitForKeyboard = viewport && (isAndroid || matchMedia('(pointer: coarse)').matches);
  const initialHeight = viewport?.height;
  open(`<form class="task-composer"${waitForKeyboard ? ' data-keyboard-entry="waiting"' : ''}>
    <h2 id="dialog-title" class="sr-only">${t.newTask}</h2>
    <textarea name="title" rows="1" maxlength="300" placeholder="${t.newTask}" aria-label="${t.newTask}" enterkeyhint="done" required autofocus></textarea>
    <textarea name="details" rows="1" maxlength="10000" placeholder="${t.detailsPlaceholder}" aria-label="${t.details}"></textarea>
    <p class="danger-text" data-workspace-limit role="alert" hidden></p>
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
  trackChanges(() => Boolean(title.value.trim() || details.value.trim()));
  form.addEventListener('focusin', ({ target }) => {
    if (target === title || target === details) lastField = target;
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
  const events = new AbortController();
  const { signal } = events;
  const resize = !CSS.supports('field-sizing: content');
  // A hardware keyboard may leave the viewport at its original size.
  let revealTimer = waitForKeyboard ? setTimeout(reveal, 500) : undefined;

  function reveal() {
    if (dialog.open && form.isConnected) form.dataset.keyboardEntry = 'ready';
  }

  function position() {
    if (!dialog.open || !form.isConnected) return;
    if (viewport) {
      // Mobile browsers can resize the visible area while leaving fixed elements in place.
      const { clientWidth, clientHeight } = document.documentElement;
      dialog.style.setProperty('--composer-viewport-top', `${viewport.offsetTop}px`);
      dialog.style.setProperty('--composer-viewport-right', `${clientWidth - viewport.width - viewport.offsetLeft}px`);
      dialog.style.setProperty('--composer-viewport-bottom', `${clientHeight - viewport.height - viewport.offsetTop}px`);
      dialog.style.setProperty('--composer-viewport-left', `${viewport.offsetLeft}px`);
      if (form.dataset.keyboardEntry === 'waiting' && initialHeight - viewport.height > 64) {
        // WebView can resize on each keyboard frame. Reveal after the last resize or pan.
        clearTimeout(revealTimer);
        revealTimer = setTimeout(reveal, 80);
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
  window.addEventListener('resize', position, { signal });
  viewport?.addEventListener('resize', position, { signal });
  viewport?.addEventListener('scroll', position, { signal });
  dialog.addEventListener('close', () => {
    clearTimeout(revealTimer);
    events.abort();
  }, { once: true });
  position();
}
