// The note editor: a full page on phones and a dialog on wider screens. The text is the note and the title is
// optional. There is no Save button: the note is saved when the editor closes, and an empty one is discarded.
import { copy as t, escapeHTML as e } from './text.js';
import { icon } from './icons.js';
import { attachBullets, showBullets } from './bullets.js';
import { iconButton, resizeTaskInput, workspaceLimitHTML } from './view.js';
import { TITLE_LIMIT } from './core.js';
import { attachImageField, imageAddHTML, imageErrorHTML, imageTilesHTML } from './image-views.js';
import { reduce } from './board-motion.js';

// The page grows out of the note's card and shrinks back into it, the card's face fading into the page's as they
// change shape, so the two read as one thing (styles.css times it). A note with no card on screen, a new one or one
// being deleted, rises into place and sinks away instead.
const MOVING = 'note-page';
// Tidies up after the motion under way, if there is one, so it can't undo a newer one as it ends.
/** @type {(() => void) | null} */
let endMoving = null;

/** @param {Element | null | undefined} element */
function onScreen(element) {
  if (!element?.isConnected) return null;
  const box = element.getBoundingClientRect();
  return box.width && box.height && box.bottom > 0 && box.top < innerHeight ? element : null;
}

/**
 * Runs `update`, which opens or closes the page, as one motion from `from`, as it is now, to what `to` finds once
 * the update is done. Either may be missing, and then the other comes or goes on its own. `under` is the card left
 * under the page, hidden while the page moves so the board doesn't show a second copy of it fading in or out.
 * @param {() => void} update @param {Element | null} from @param {() => Element | null} to
 * @param {{ closing: boolean, under: () => Element | null }} options
 */
function moveNoteScreen(update, from, to, { closing, under }) {
  if (!document.startViewTransition || reduce.matches) {
    update();
    return;
  }
  endMoving?.();
  const root = document.documentElement;
  /** @type {Set<HTMLElement>} */
  const touched = new Set();
  let ended = false;
  // A motion overtaken before its update ran still makes its change, but leaves nothing styled behind.
  const style = (element, property, value) => {
    if (!element || ended) return;
    element.style[property] = value;
    touched.add(element);
  };
  const fill = element => (element ? getComputedStyle(element).backgroundColor : 'transparent');
  const fromFill = fill(from);
  style(from, 'viewTransitionName', MOVING);
  if (closing) style(under(), 'visibility', 'hidden');
  root.classList.add('note-page-moving');
  root.classList.toggle('note-page-closing', closing);
  const transition = document.startViewTransition(() => {
    style(from, 'viewTransitionName', '');
    update();
    const end = to();
    style(end, 'viewTransitionName', MOVING);
    // The card hidden under the page is the one it goes back into, unless the board drew the note afresh.
    if (closing) style(end, 'visibility', '');
    if (!closing) style(under(), 'visibility', 'hidden');
    // Between the card's face going and the page's coming, the shape is filled with their colours, one turning into
    // the other. A page with nothing to grow from has no fill.
    if (ended) return;
    root.style.setProperty('--note-page-from', from && end ? fromFill : 'transparent');
    root.style.setProperty('--note-page-to', from && end ? fill(end) : 'transparent');
  });
  void transition.ready.catch(() => {});
  const finish = () => {
    if (ended) return;
    ended = true;
    if (endMoving === finish) endMoving = null;
    for (const element of touched) element.style.viewTransitionName = element.style.visibility = '';
    root.classList.remove('note-page-moving', 'note-page-closing');
    root.style.removeProperty('--note-page-from');
    root.style.removeProperty('--note-page-to');
  };
  endMoving = finish;
  void transition.finished.then(finish, finish);
}

/**
 * @param {{
 *   dialog: HTMLDialogElement, listName: string, note: { title: string, details: string, images?: any[] }, isNew: boolean,
 *   focusText: boolean, save: (fields: { title: string, details: string, images?: any[] }, options: { create: boolean }) => boolean,
 *   saveImages: (images: any[]) => boolean, library: any,
 *   onClose: (result: { saved: boolean, edited: boolean, remove: boolean }) => void,
 *   card?: () => Element | null, place?: () => void,
 * }} options
 * `save` stores the note and says whether it could; `create` is true until the note exists, and a new note is
 * created with the images added so far. `saveImages` stores the images of a note that exists. `onClose` hears
 * whether the note exists (`saved`), whether this editor changed it (`edited`), and whether it should now be deleted
 * (`remove`): it was emptied, or Delete was pressed. `card` finds the note's card on the board, which the page grows
 * out of and shrinks back into. `place` fits the page to the screen once it shows.
 */
export function showNoteScreen({ dialog, listName, note, isNew, focusText, save, saveImages, library, onClose, card, place }) {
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
    // The page goes back into its card as the board shows the note as saved. A note about to be deleted has its own way out.
    moveNoteScreen(() => {
      dialog.close();
      dialog.replaceChildren();
      onClose(result);
    }, dialog, () => (result.remove ? null : onScreen(card?.())), { closing: true, under: () => card?.() ?? null });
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

  // The page shows a frame later, once the card has been captured to open out of. Closed before then, it never shows.
  moveNoteScreen(() => {
    if (closed) return;
    dialog.showModal();
    place?.();
    if (!autoSize) for (const field of [title, details]) resizeTaskInput(field);
    if (focusText) {
      details.focus({ preventScroll: true });
      details.setSelectionRange(details.value.length, details.value.length);
    } else /** @type {HTMLElement | null} */ (dialog.querySelector('[data-note-close]'))?.focus({ preventScroll: true });
  }, onScreen(card?.()), () => dialog, { closing: false, under: () => card?.() ?? null });

  return { close, save: flush };
}
