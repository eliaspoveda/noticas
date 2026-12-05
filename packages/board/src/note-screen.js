// The note editor: a full page on phones and a dialog on wider screens. The text is the note and the title is
// optional. There is no Save button: the note is saved when the editor closes, and an empty one is discarded.
import { copy as t, escapeHTML as e } from './text.js';
import { icon } from './icons.js';
import { attachBullets, showBullets } from './bullets.js';
import { iconButton, resizeTaskInput, workspaceLimitHTML } from './view.js';
import { TITLE_LIMIT } from './core.js';
import { attachImageField, imageAddHTML, imageErrorHTML, imageTilesHTML } from './image-views.js';
import { reduce } from './board-motion.js';

// The page grows out of the note's card, as if the card opened up, and shrinks back into it when it closes. A note
// with no card on screen, a new one or one being deleted, rises into place and sinks away instead. Closing plays the
// same motion backwards, a little quicker, and so it starts gently and speeds away.
const openTiming = { duration: 320, easing: 'cubic-bezier(.2,0,0,1)' };
const closeTiming = { duration: 240, easing: 'cubic-bezier(.2,0,0,1)', direction: /** @type {const} */ ('reverse') };

/** @param {HTMLDialogElement} dialog @param {Element | null | undefined} card @param {boolean} closing */
function moveNoteScreen(dialog, card, closing) {
  if (reduce.matches) return [];
  const timing = closing ? closeTiming : openTiming;
  const surface = /** @type {HTMLElement} */ (dialog.querySelector('.note-screen-surface'));
  const to = dialog.getBoundingClientRect();
  const from = card?.isConnected ? card.getBoundingClientRect() : null;
  const backdrop = dialog.animate([{ opacity: 0 }, { opacity: 1 }], { ...timing, pseudoElement: '::backdrop' });
  const onScreen = from && from.width && from.height && from.bottom > to.top && from.top < to.bottom;
  if (!card || !onScreen) {
    return [backdrop, dialog.animate([{ opacity: 0, transform: 'translateY(24px)' }, { opacity: 1, transform: 'none' }], timing)];
  }
  // The page is cut down to the card's box and takes the card's colour, so at first it is the card. As the cut opens
  // out to the whole page, the page's own header and text come in, carried along from where the card's top was.
  const px = value => `${Math.max(0, value)}px`;
  const inset = `inset(${px(from.top - to.top)} ${px(to.right - from.right)} ${px(to.bottom - from.bottom)} ${px(from.left - to.left)})`;
  return [
    backdrop,
    dialog.animate([
      { clipPath: inset, backgroundColor: getComputedStyle(card).backgroundColor },
      { clipPath: 'inset(0px)', backgroundColor: getComputedStyle(dialog).backgroundColor },
    ], timing),
    surface.animate([
      { transform: `translate(${from.left - to.left}px, ${from.top - to.top}px)`, opacity: 0 },
      { opacity: 0, offset: 0.2 },
      { transform: 'none', opacity: 1 },
    ], timing),
  ];
}

/**
 * @param {{
 *   dialog: HTMLDialogElement, listName: string, note: { title: string, details: string, images?: any[] }, isNew: boolean,
 *   focusText: boolean, save: (fields: { title: string, details: string, images?: any[] }, options: { create: boolean }) => boolean,
 *   saveImages: (images: any[]) => boolean, library: any,
 *   onClose: (result: { saved: boolean, edited: boolean, remove: boolean }) => void,
 *   card?: () => Element | null,
 * }} options
 * `save` stores the note and says whether it could; `create` is true until the note exists, and a new note is
 * created with the images added so far. `saveImages` stores the images of a note that exists. `onClose` hears
 * whether the note exists (`saved`), whether this editor changed it (`edited`), and whether it should now be deleted
 * (`remove`): it was emptied, or Delete was pressed. `card` finds the note's card on the board, which the page grows
 * out of and shrinks back into.
 */
export function showNoteScreen({ dialog, listName, note, isNew, focusText, save, saveImages, library, onClose, card }) {
  dialog.innerHTML = `
    <div class="note-screen-surface">
      <header>
        <button type="button" class="icon-button" data-note-close aria-label="${t.back}">${icon('back')}</button>
        <span class="note-screen-list">${e(listName)}</span>
        ${imageAddHTML}
        ${iconButton('note.screen-menu', t.noteOptions, 'dots', 'aria-haspopup="menu" aria-expanded="false"', null)}
      </header>
      <div class="note-screen-body">
        ${imageTilesHTML}${imageErrorHTML}
        <textarea name="title" rows="1" maxlength="${TITLE_LIMIT}" placeholder="${t.noteTitle}" aria-label="${t.noteTitle}" enterkeyhint="next"></textarea>
        <textarea name="details" rows="1" maxlength="10000" placeholder="${t.addDescription}" aria-label="${t.description}"></textarea>
      </div>
      ${workspaceLimitHTML}
    </div>`;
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
      if (!stored) return createNote(fields(), images);
      if (!images.length && !stored.title && !stored.details) return removeLastImage();
      if (!saveImages(images)) return false;
      edited = true;
      return true;
    },
  });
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
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      dialog.close();
      dialog.replaceChildren();
      onClose(result);
    };
    // The page stays up until it has gone back into its card. A note about to be deleted has its own way out.
    const animations = moveNoteScreen(dialog, result.remove ? null : card?.(), true);
    if (!animations.length) {
      finish();
      return true;
    }
    /** @type {HTMLElement} */ (dialog.querySelector('.note-screen-surface')).inert = true;
    /** @type {HTMLElement | null} */ (document.activeElement)?.blur?.();
    void Promise.allSettled(animations.map(animation => animation.finished)).then(finish);
    // Motion that never gets a frame, such as in a hidden page, still closes the page.
    setTimeout(finish, closeTiming.duration + 200);
    return true;
  }

  dialog.querySelector('[data-note-close]')?.addEventListener('click', () => close(), { signal });
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    close();
  }, { signal });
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
  if (!autoSize) {
    for (const field of [title, details]) {
      field.addEventListener('input', () => resizeTaskInput(field), { signal });
    }
  }

  dialog.showModal();
  // Measured once the opener has fitted the page to the screen, still before its first frame.
  queueMicrotask(() => {
    if (!closed) moveNoteScreen(dialog, card?.(), false);
  });
  if (!autoSize) for (const field of [title, details]) resizeTaskInput(field);
  if (focusText) {
    details.focus({ preventScroll: true });
    details.setSelectionRange(details.value.length, details.value.length);
  } else /** @type {HTMLElement | null} */ (dialog.querySelector('[data-note-close]'))?.focus({ preventScroll: true });

  return { close, save: flush };
}
