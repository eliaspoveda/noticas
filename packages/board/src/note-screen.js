// The note editor: a full page on phones and a dialog on wider screens. The text is the note and the title is
// optional. There is no Save button: the note is saved when the editor closes, and an empty one is discarded.
import { copy as t, linkButtonsHTML } from './text.js';
import { icon } from './icons.js';
import { attachBullets, showBullets } from './bullets.js';
import { iconButton, placeHTML, resizeTaskInput, workspaceLimitHTML } from './view.js';
import { attachListPicker, listPickerHTML } from './list-picker.js';
import { TITLE_LIMIT } from './core.js';
import { dismissOnBackdrop } from './dialogs.js';
import { attachImageField, imageAddHTML, imageErrorHTML, imageTilesHTML } from './image-views.js';
import { moveCardPage, onScreen } from './card-page-motion.js';
import { describeRepeat, formatReminder, isOverdue } from './reminder-format.js';

/**
 * @param {{
 *   dialog: HTMLDialogElement, categoryName?: string, listName: string, note: { title: string, details: string, images?: any[], reminder?: any }, isNew: boolean,
 *   focusText: boolean, save: (fields: { title: string, details: string, images?: any[] }, options: { create: boolean }) => boolean,
 *   saveImages: (images: any[]) => boolean, library: any,
 *   saveReminder?: (reminder: any) => boolean,
 *   pickReminder?: (options: { trigger: HTMLElement, title: string, reminder: any, save: (reminder: any) => boolean }) => void,
 *   closing?: (result: { saved: boolean, edited: boolean, remove: boolean }) => void,
 *   onClose: (result: { saved: boolean, edited: boolean, remove: boolean }) => void,
 *   card?: () => Element | null, place?: () => void,
 *   listId?: string, listGroups?: () => { id: string, name: string, lists: any[] }[], move?: (list: any) => boolean,
 * }} options
 * `save` stores the note and says whether it could; `create` is true until the note exists, and a new note is
 * created with the images added so far. `saveImages` stores the images of a note that exists, and `saveReminder` its
 * reminder, or null for none; `pickReminder` opens the panel that chooses one. `closing` hears the same
 * as `onClose`, as the page starts closing rather than once it has gone. `onClose` hears
 * whether the note exists (`saved`), whether this editor changed it (`edited`), and whether it should now be deleted
 * (`remove`): it was emptied, or Delete was pressed. `card` finds the note's card on the board, which the page grows
 * out of and shrinks back into. `place` fits the page to the screen once it shows. A saved note's page names its list
 * in a button that opens the lists it can go to, from `listGroups`, and `move` takes it to the one chosen. In a task
 * list it becomes a task, which this page can't show, so the page closes.
 */
export function showNoteScreen({
  dialog, categoryName, listName, note, isNew, focusText, save, saveImages, library, saveReminder, pickReminder, closing, onClose, card, place, listId, listGroups, move,
}) {
  const movable = !isNew && Boolean(listGroups && move);
  const where = placeHTML(categoryName, listName);
  dialog.innerHTML = `
    <div class="note-screen-surface">
      <header>
        <button type="button" class="icon-button" data-note-close aria-label="${t.back}">${icon('back')}</button>
        ${movable ? `<button type="button" class="note-screen-list" data-note-pick-list aria-haspopup="dialog" aria-controls="note-list-picker"
          aria-expanded="false"><span>${where}</span>${icon('chevron-down')}</button>` : `<span class="note-screen-list">${where}</span>`}
        ${isNew ? '' : iconButton('note.reminder', t.addReminder, 'bell', 'aria-haspopup="dialog"', null)}
        ${imageAddHTML}
        ${iconButton('note.screen-menu', t.noteOptions, 'dots', 'aria-haspopup="menu" aria-expanded="false"', null)}
      </header>
      <div class="note-screen-body">
        ${imageTilesHTML}${imageErrorHTML}
        <textarea name="title" rows="1" maxlength="${TITLE_LIMIT}" placeholder="${t.noteTitle}" aria-label="${t.noteTitle}" enterkeyhint="next"></textarea>
        <textarea name="details" rows="1" maxlength="10000" placeholder="${t.addDescription}" aria-label="${t.description}"></textarea>
        <ul class="item-links" aria-label="${t.links}" hidden></ul>
        <div class="task-screen-reminder" hidden>
          <button type="button" class="task-screen-reminder-button has-value" data-action="note.reminder" aria-haspopup="dialog">
            ${icon('bell')}<span class="task-screen-reminder-label"></span>${icon('repeat')}</button>
          ${iconButton('note.remove-reminder', 'Remove reminder', 'close', '', null)}
        </div>
      </div>
      ${workspaceLimitHTML}
    </div>
    ${movable ? listPickerHTML('note-list-picker', t.moveToList) : ''}`;
  dialog.setAttribute('aria-label', isNew ? t.addNote : note.title || t.noteText);
  const title = /** @type {HTMLTextAreaElement} */ (dialog.querySelector('[name="title"]'));
  const details = /** @type {HTMLTextAreaElement} */ (dialog.querySelector('[name="details"]'));
  const body = /** @type {HTMLElement} */ (dialog.querySelector('.note-screen-body'));
  const events = new AbortController();
  const { signal } = events;
  const autoSize = CSS.supports('field-sizing: content');
  title.value = note.title;
  // Lines written as Markdown lists show as bullets here too, as on the card; left untouched, the note isn't saved again.
  details.value = showBullets(note.details);
  // What is stored now, or null while a new note has not been saved yet.
  let stored = isNew ? null : { title: note.title, details: details.value.trim() };
  let edited = false;
  let closed = false;

  const fields = () => ({ title: title.value.trim(), details: details.value.trim() });
  // An image makes a note worth keeping, as words do.
  const imageField = attachImageField({
    field: /** @type {HTMLElement} */ (dialog.querySelector('.note-screen-surface')), scope: dialog, library, images: note.images ?? [], signal,
    change(images) {
      const next = fields();
      if (!stored) return createNote(next, images);
      if (!images.length && !next.title && !next.details) return removeLastImage();
      // Keep newly typed words on the note before dropping its last image so it is never treated as empty.
      if (!images.length && !flush()) return false;
      if (!saveImages(images)) return false;
      edited = true;
      return true;
    },
  });
  // A set reminder shows under the text; without one, a bell beside Add image sets it.
  let reminder = note.reminder ?? null;
  const reminderRow = /** @type {HTMLElement} */ (dialog.querySelector('.task-screen-reminder'));
  const reminderButton = /** @type {HTMLElement} */ (reminderRow.querySelector('.task-screen-reminder-button'));
  const addReminder = /** @type {HTMLElement | null} */ (dialog.querySelector('header [data-action="note.reminder"]'));
  function showReminder(next) {
    reminder = next;
    reminderRow.hidden = !reminder;
    if (addReminder) addReminder.hidden = Boolean(reminder);
    if (!reminder) return;
    const label = formatReminder(reminder);
    const repeat = reminder.repeat ? describeRepeat(reminder.repeat) : '';
    /** @type {HTMLElement} */ (reminderButton.querySelector('span')).textContent = label;
    /** @type {SVGElement} */ (reminderButton.querySelector('svg:last-child')).style.display = repeat ? '' : 'none';
    reminderButton.classList.toggle('is-overdue', isOverdue({ reminder }));
    reminderButton.setAttribute('aria-label', `Reminder ${label}${repeat ? `, repeats ${repeat.toLowerCase()}` : ''}. Change reminder`);
  }
  function setReminder(next) {
    if (!saveReminder?.(next)) return false;
    edited = true;
    showReminder(next);
    return true;
  }
  showReminder(reminder);
  for (const trigger of [addReminder, reminderButton]) {
    trigger?.addEventListener('click', () => pickReminder?.({
      trigger, title: title.value.trim() || t.noteText, reminder, save: setReminder,
    }), { signal });
  }
  dialog.querySelector('[data-action="note.remove-reminder"]')?.addEventListener('click', () => {
    if (setReminder(null)) addReminder?.focus({ preventScroll: true });
  }, { signal });
  const empty = next => !next.title && !next.details && !imageField.images().length;

  function createNote(next, images) {
    if (!save({ ...next, ...(images.length ? { images } : {}) }, { create: true })) return false;
    stored = next;
    edited = true;
    return true;
  }

  // A note that was only its last image goes with it: closing deletes the note, which Undo brings back whole.
  function removeLastImage() {
    queueMicrotask(() => close({ remove: true }));
    return false;
  }

  // Saves what is typed so far. An empty note is left alone: closing decides whether it goes.
  function flush() {
    const next = fields();
    if (empty(next)) return true;
    if (stored && next.title === stored.title && next.details === stored.details) return true;
    // Emptied of its words, a note with images keeps them.
    if (!stored) return createNote(next, imageField.images());
    if (!save(next, { create: false })) return false;
    stored = next;
    edited = true;
    return true;
  }

  function close({ remove = false } = {}) {
    if (closed) return true;
    if (!remove && !flush()) return false;
    const next = fields();
    closed = true;
    events.abort();
    const result = { saved: Boolean(stored), edited, remove: Boolean(stored) && (remove || empty(next)) };
    closing?.(result);
    // The page goes back into its card as the board shows the note as saved. A note about to be deleted has its own way out.
    moveCardPage(() => {
      dialog.close();
      dialog.replaceChildren();
      onClose(result);
    }, dialog, () => (result.remove ? null : onScreen(card?.())), { closing: true, under: () => card?.() ?? null });
    return true;
  }

  dialog.querySelector('[data-note-close]')?.addEventListener('click', () => close(), { signal });
  const picker = /** @type {HTMLDialogElement | null} */ (dialog.querySelector('#note-list-picker'));
  const pickList = /** @type {HTMLElement | null} */ (dialog.querySelector('[data-note-pick-list]'));
  if (picker && pickList && listGroups && move) {
    let currentId = listId ?? '';
    attachListPicker({
      picker, trigger: pickList, groups: listGroups, currentId: () => currentId, dismissOnBackdrop, signal,
      choose(destination) {
        // An emptied note has nothing to take along: closing the page decides whether it goes.
        if (empty(fields())) return true;
        if (!flush() || !move(destination)) return false;
        edited = true;
        picker.close();
        currentId = destination.id;
        const group = listGroups().find(item => item.lists.some(list => list.id === destination.id));
        /** @type {HTMLElement} */ (pickList.querySelector('span')).innerHTML = placeHTML(group?.name, destination.name);
        return true;
      },
    });
  }
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    close();
  }, { signal });
  // Control+Enter, or Command+Enter, in the title or text saves and closes the note, as Back would. It listens
  // first, before the title's own Enter.
  dialog.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.isComposing
        || !(event.target instanceof HTMLTextAreaElement)) return;
    event.preventDefault();
    event.stopPropagation();
    close();
  }, { signal, capture: true });
  // Enter in the title moves on to the text.
  title.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    details.focus({ preventScroll: true });
  }, { signal });
  attachBullets(details, signal);
  // The space under a short note belongs to its text.
  body.addEventListener('click', event => {
    if (event.target === body) details.focus({ preventScroll: true });
  }, { signal });
  // The note's links, which its text can't open while it is being edited, show as buttons under it.
  const links = /** @type {HTMLElement} */ (dialog.querySelector('.item-links'));
  const showLinks = () => {
    links.innerHTML = linkButtonsHTML(title.value, details.value);
    links.hidden = !links.childElementCount;
  };
  showLinks();
  for (const field of [title, details]) field.addEventListener('input', showLinks, { signal });
  if (!autoSize) {
    for (const field of [title, details]) {
      field.addEventListener('input', () => resizeTaskInput(field), { signal });
    }
  }

  // The page shows a frame later, once the card has been captured to open out of. Closed before then, it never shows.
  moveCardPage(() => {
    if (closed) return;
    dialog.showModal();
    place?.();
    if (!autoSize) for (const field of [title, details]) resizeTaskInput(field);
    if (focusText) {
      details.focus({ preventScroll: true });
      details.setSelectionRange(details.value.length, details.value.length);
    } else /** @type {HTMLElement | null} */ (dialog.querySelector('[data-note-close]'))?.focus({ preventScroll: true });
  }, onScreen(card?.()), () => dialog, { closing: false, under: () => card?.() ?? null });

  return { close, save: flush, showReminder };
}
