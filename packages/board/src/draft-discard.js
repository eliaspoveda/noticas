import { dismissOnBackdrop } from './dialogs.js';
import { copy as t, escapeHTML as e } from './text.js';
import { compactDialogHTML } from './view.js';

// A new task or note, or a change to one, that Noticas refused, as when its list is full, stays open with what was
// typed. Leaving it then asks whether to discard it, as the phone's add page does, instead of trying to save it
// again or dropping it without a word.

export const draftDiscardOpen = () => Boolean(document.querySelector('.draft-discard-confirmation'));

/**
 * @param {{ addControl: (control: Element) => void }} events the inline edit's, so presses in the question don't
 *   count as leaving it
 * @param {{ title: string, discard: () => void, keep: () => void }} choices
 */
export function askToDiscardDraft(events, { title, discard, keep }) {
  if (draftDiscardOpen()) return;
  const confirmation = document.createElement('dialog');
  confirmation.className = 'discard-confirmation draft-discard-confirmation';
  confirmation.setAttribute('role', 'alertdialog');
  confirmation.setAttribute('aria-labelledby', 'draft-discard-title');
  confirmation.setAttribute('aria-describedby', 'draft-discard-description');
  confirmation.innerHTML = compactDialogHTML(title,
    `<p id="draft-discard-description" class="dialog-description">${e(t.discardRefusedBody)}</p>`,
    `<button type="button" data-draft-keep autofocus><span>${e(t.keepEditing)}</span></button>
    <button type="button" class="danger-text" data-draft-discard><span>${e(t.discard)}</span></button>`,
    { titleId: 'draft-discard-title' });
  events.addControl(confirmation);
  let discarding = false;
  confirmation.addEventListener('click', event => {
    const target = /** @type {Element} */ (event.target);
    if (target.closest('[data-draft-discard]')) discarding = true;
    else if (!target.closest('[data-draft-keep]')) return;
    confirmation.close();
  });
  confirmation.addEventListener('close', () => {
    confirmation.remove();
    if (discarding) discard();
    else keep();
  });
  dismissOnBackdrop(confirmation, () => confirmation.close(), () => true);
  document.body.append(confirmation);
  confirmation.showModal();
}
