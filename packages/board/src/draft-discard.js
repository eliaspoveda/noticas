import { confirmOver } from './dialogs.js';
import { copy as t } from './text.js';

// A new task or note, or a change to one, that Noticas refused, as when its list is full, stays open with what was
// typed. Leaving it then asks whether to discard it, as the phone's add page does, instead of trying to save it
// again or dropping it without a word.

export const draftDiscardOpen = () => Boolean(document.querySelector('.draft-discard-confirmation'));

/**
 * @param {{ addControl: (control: HTMLElement) => void }} events the inline edit's, so presses in the question don't
 *   count as leaving it
 * @param {{ title: string, discard: () => void, keep: () => void }} choices
 */
export function askToDiscardDraft(events, { title, discard, keep }) {
  if (draftDiscardOpen()) return;
  confirmOver(document.body, {
    id: 'draft-discard',
    title,
    body: t.discardRefusedBody,
    cancelLabel: t.keepEditing,
    confirmLabel: t.discard,
    className: 'draft-discard-confirmation',
    onMount: confirmation => events.addControl(confirmation),
    onConfirm: discard,
    onCancel: keep,
  });
}
