import { reduce } from './board-motion.js';
import { MAX_IMAGES_PER_ITEM, newTaskTitle, uid } from './core.js';
import { addImageFiles, closeImageViewer, draggingFiles, imageFiles, imagesHTML, imagesToPrepare, markImageDrop, showImageViewer } from './image-views.js';
import { ease } from './motion.js';
import { isAndroid } from './platform.js';
import { playSound } from './sounds.js';
import { copy as t, phrases as p } from './text.js';
import { insertBeforeItem, syncListCards } from './view.js';

/**
 * @typedef {import('./core.js').ImageRef} ImageRef
 * @typedef {import('./core.js').Item} Item
 * @typedef {import('./core.js').Workspace} Workspace
 * @typedef {import('./core.js').WorkspaceAction} WorkspaceAction
 * @typedef {import('./board-store.js').FinishInlineEdit} FinishInlineEdit
 * @typedef {import('./board-store.js').RenderApp} RenderApp
 * @typedef {import('./board-store.js').Sync} Sync
 * @typedef {import('./board-dispatch.js').Dispatch} Dispatch
 * @typedef {import('./image-library.js').ImageLibrary} ImageLibrary
 * @typedef {import('./toasts.js').Toast} Toast
 * @typedef {import('./toasts.js').Toasts} Toasts
 *
 * @typedef {object} CardImagesControllerDeps
 * @property {HTMLElement} app
 * @property {Toasts} toasts
 * @property {ImageLibrary} images
 * @property {() => Workspace} getState
 * @property {() => Sync | null} getSync
 * @property {() => FinishInlineEdit | null} getActiveInlineEdit
 * @property {() => { isTracking: () => boolean } | null} getDragController
 * @property {() => MediaQueryList} getNarrow
 * @property {() => ((files: File[]) => void) | null} getTaskDraftImages
 * @property {(listId: string, taskId: string) => Item | undefined} findTask
 * @property {Dispatch} dispatch
 * @property {RenderApp} renderApp
 * @property {(restoreFocus?: boolean, options?: { animate?: boolean }) => void} closeMenu
 * @property {(card: HTMLElement | null) => void} deleteTask
 * @property {(options: { card: HTMLElement | null, atTitle?: boolean }) => void} openNote
 * @property {(card: HTMLElement | null) => void} openTaskScreen
 * @property {(message: string) => void} showActionError
 * @property {() => boolean} behindOtherTab
 * @property {() => boolean} takeOtherTabWorkspace
 * @property {() => boolean} takeSharedLists
 * @property {(trigger: HTMLElement) => void} editTaskField
 * @property {(card: HTMLElement) => HTMLElement | null} editedTaskField
 */

/**
 * Manages card image rendering, editing, drag-and-drop reordering/moving, and file drop targets.
 * @param {CardImagesControllerDeps} deps
 */
export function createCardImagesController(deps) {
  const {
    app,
    toasts,
    images,
    getState,
    getSync,
    getActiveInlineEdit,
    getDragController,
    getNarrow,
    getTaskDraftImages,
    findTask,
    dispatch,
    renderApp,
    closeMenu,
    deleteTask,
    openNote,
    openTaskScreen,
    showActionError,
    behindOtherTab,
    takeOtherTabWorkspace,
    takeSharedLists,
    editTaskField,
    editedTaskField,
  } = deps;

// Images are added to and removed from a saved note or task without redrawing its list, so an edit open on the
// card carries on.
// `waiting` pictures still being prepared show as placeholders after the images.
// A card being edited on the board can have its images removed there.
/**
 * @param {string} taskId
 * @param {{ images?: ImageRef[] } | null | undefined} item
 * @param {number} [waiting]
 */
function refreshCardImages(taskId, item, waiting = 0) {
  const card = app.querySelector(`[data-task="${CSS.escape(taskId)}"]`);
  const text = card?.querySelector('.task-text');
  if (!card || !text) return;
  text.querySelector(':scope > .task-images')?.remove();
  const strip = imagesHTML(item?.images, waiting, card.classList.contains('task-editing'));
  const chip = text.querySelector(':scope > :is(.reminder-chip-row,.task-edit-tools)');
  if (chip) chip.insertAdjacentHTML('beforebegin', strip);
  else text.insertAdjacentHTML('beforeend', strip);
  if (card.classList.contains('task-editing')) {
    const addButton = /** @type {HTMLButtonElement | null} */ (card.querySelector('.task-edit-tools > .image-field-add'));
    if (addButton) addButton.hidden = (item?.images?.length ?? 0) + waiting >= MAX_IMAGES_PER_ITEM;
  }
}

/**
 * @param {string | null | undefined} categoryId
 * @param {string} listId
 * @param {string} taskId
 */
function locateItem(categoryId, listId, taskId) {
  return getState().categories.find(cat => cat.id === categoryId)?.lists.find(list => list.id === listId)?.tasks.find(item => item.id === taskId);
}

// Flushes unsaved words on an edited note card before dropping its last image so it is never treated as empty.
// Returns `{ item, emptied }` or `null` if the flush failed or the item disappeared.
/**
 * @param {string} categoryId
 * @param {string} listId
 * @param {string} taskId
 * @param {Element | null} card
 * @param {Item} latest
 * @param {ImageRef[]} nextImages
 */
function flushEditedNoteBeforeEmptyImageRemoval(categoryId, listId, taskId, card, latest, nextImages) {
  if (!nextImages.length && !latest.title && !latest.details && card?.classList.contains('note-editing')) {
    const title = /** @type {HTMLTextAreaElement | null} */ (card.querySelector('[name="title"]'))?.value.trim() ?? '';
    const details = /** @type {HTMLTextAreaElement | null} */ (card.querySelector('[name="details"]'))?.value.trim() ?? '';
    if ((title || details) && !dispatch({ type: 'task.edit', categoryId, listId, taskId, title, details }, { render: false })) return null;
  }
  const item = locateItem(categoryId, listId, taskId);
  if (!item) return null;
  return { item, emptied: !nextImages.length && !item.title && !item.details };
}

// Takes an image off a saved note or task on the board, with Undo; the file is kept a day after nothing uses it.
/**
 * @param {string} categoryId
 * @param {string} listId
 * @param {string} taskId
 * @param {string} imageId
 */
function removeCardImage(categoryId, listId, taskId, imageId) {
  const images = locateItem(categoryId, listId, taskId)?.images ?? [];
  const index = images.findIndex(image => image.id === imageId);
  if (index < 0) return false;
  const banner = { message: t.imageRemoved, undoAction: 'image.undo-remove', imageRestore: { categoryId, listId, taskId, image: images[index], index } };
  if (!dispatch({ type: 'task.images', categoryId, listId, taskId, images: images.filter(image => image.id !== imageId) },
    { render: false, message: t.imageRemoved, banner })) return false;
  refreshCardImages(taskId, locateItem(categoryId, listId, taskId));
  playSound('delete');
  getSync()?.wake();
  return true;
}

// Puts an edited copy of a saved note's or task's image in its place on the board. The old file goes a day after
// nothing uses it.
/**
 * @param {string} categoryId
 * @param {string} listId
 * @param {string} taskId
 * @param {string} imageId
 * @param {ImageRef} edited
 */
function replaceCardImage(categoryId, listId, taskId, imageId, edited) {
  const images = locateItem(categoryId, listId, taskId)?.images ?? [];
  if (!images.some(image => image.id === imageId)) return false;
  if (!dispatch({ type: 'task.images', categoryId, listId, taskId, images: images.map(image => image.id === imageId ? edited : image) },
    { render: false, message: t.imageEdited })) return false;
  refreshCardImages(taskId, locateItem(categoryId, listId, taskId));
  getSync()?.wake();
  return true;
}

/** @param {Toast | null | undefined} banner */
function restoreCardImage(banner) {
  const restore = banner?.imageRestore;
  if (!restore) return;
  const { categoryId, listId, taskId, image, index } = restore;
  const item = getState().categories.find(cat => cat.id === categoryId)?.lists.find(list => list.id === listId)?.tasks.find(entry => entry.id === taskId);
  const images = item?.images ?? [];
  if (!item || images.some(kept => kept.id === image.id)) {
    toasts.dismiss(banner);
    return;
  }
  if (images.length >= MAX_IMAGES_PER_ITEM) {
    showActionError(t.imageLimit);
    return;
  }
  const next = [...images];
  next.splice(Math.min(index, next.length), 0, image);
  if (!dispatch({ type: 'task.images', categoryId, listId, taskId, images: next },
    { render: false, message: t.imageRestored, dismissBanner: banner })) return;
  refreshCardImages(taskId, findTask(listId, taskId));
  playSound('undo');
  getSync()?.wake();
}

/** @type {Map<string, Promise<void>>} */
const itemImageQueues = new Map();
/**
 * @param {string} listId
 * @param {string} taskId
 * @param {() => Promise<void>} run
 */
function queueItemImages(listId, taskId, run) {
  const key = `${listId}\0${taskId}`;
  const previous = itemImageQueues.get(key) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(run);
  const queued = next.finally(() => {
    if (itemImageQueues.get(key) === queued) itemImageQueues.delete(key);
  });
  itemImageQueues.set(key, queued);
  return queued;
}

/**
 * @param {string | null | undefined} categoryId
 * @param {string} listId
 * @param {string} taskId
 * @param {Blob[]} files
 */
function addImagesTo(categoryId, listId, taskId, files) {
  if (!files.length) return Promise.resolve();
  return queueItemImages(listId, taskId, () => appendImagesTo(categoryId ?? '', listId, taskId, files));
}

/**
 * @param {string} categoryId
 * @param {string} listId
 * @param {string} taskId
 * @param {Item} item
 * @param {Awaited<ReturnType<typeof addImageFiles>>} result
 */
function saveAddedTaskImages(categoryId, listId, taskId, item, result) {
  const next = [...item.images ?? [], ...result.images.slice(-result.added)].slice(0, MAX_IMAGES_PER_ITEM);
  if (!dispatch({ type: 'task.images', categoryId, listId, taskId, images: next }, { render: false, message: p.imagesAdded(result.added) })) return;
  refreshCardImages(taskId, findTask(listId, taskId));
  playSound('image');
  getSync()?.wake();
}

/**
 * @param {string} categoryId
 * @param {string} listId
 * @param {string} taskId
 * @param {Blob[]} files
 */
async function appendImagesTo(categoryId, listId, taskId, files) {
  const locate = () => getState().categories.find(cat => cat.id === categoryId)?.lists.find(list => list.id === listId)?.tasks.find(item => item.id === taskId);
  const before = locate()?.images ?? [];
  refreshCardImages(taskId, locate(), imagesToPrepare(files, before));
  const result = await addImageFiles(images, files, before,
    (list, waiting) => refreshCardImages(taskId, { images: list }, waiting));
  // The note or task may have changed while the pictures were being shrunk.
  const item = locate();
  refreshCardImages(taskId, item);
  if (item && result.added) saveAddedTaskImages(categoryId, listId, taskId, item, result);
  if (result.error) showActionError(result.error);
}

/**
 * @param {string} categoryId
 * @param {string} listId
 * @param {string} taskId
 * @param {string} imageId
 * @param {{ fromViewer?: boolean }} [options]
 */
function removeEditedCardImage(categoryId, listId, taskId, imageId, { fromViewer = false } = {}) {
  const latest = locateItem(categoryId, listId, taskId);
  if (!latest) return false;
  const next = (latest.images ?? []).filter(kept => kept.id !== imageId);
  const liveCard = app.querySelector(`[data-task="${CSS.escape(taskId)}"]`);
  // A note being edited may hold unsaved words, which keep it when its last picture goes.
  const checked = flushEditedNoteBeforeEmptyImageRemoval(categoryId, listId, taskId, liveCard, latest, next);
  if (!checked) return false;
  // A note that was only this image goes with it, and Undo brings both back.
  if (checked.emptied) {
    if (fromViewer) closeImageViewer();
    if (liveCard?.classList.contains('task-editing')) getActiveInlineEdit()?.();
    deleteTask(/** @type {HTMLElement | null} */ (app.querySelector(`[data-task="${CSS.escape(taskId)}"]`)));
    return false;
  }
  return removeCardImage(categoryId, listId, taskId, imageId);
}

// Opens a card's note or task: in place on wider screens, on its own page on phones.
/** @param {HTMLElement | null} card */
function openCard(card) {
  // A click that also ended the edit of another card may have redrawn the list under it.
  if (card && !card.isConnected) card = /** @type {HTMLElement | null} */ (app.querySelector(`[data-task="${CSS.escape(card.dataset.task ?? '')}"]`));
  if (card?.classList.contains('note')) openNote({ card });
  else if (getNarrow().matches) openTaskScreen(card);
  else {
    const title = /** @type {HTMLElement | null} */ (card?.querySelector('[data-field="title"]') ?? null);
    if (title) editTaskField(title);
  }
}

/**
 * @param {HTMLElement | null} card
 * @param {string | undefined} imageId
 * @param {UIEvent} [event]
 */
function openCardImage(card, imageId, event) {
  if (card && card.isConnected === false) card = /** @type {HTMLElement | null} */ (app.querySelector(`[data-task="${CSS.escape(card.dataset.task ?? '')}"]`));
  if (!card) return;
  const categoryId = getState().selectedId ?? '';
  const listId = card.dataset.listId ?? '';
  const taskId = card.dataset.task ?? '';
  const locate = () => getState().categories.find(cat => cat.id === categoryId)?.lists.find(list => list.id === listId)?.tasks.find(item => item.id === taskId);
  const item = locate();
  if (!item?.images) return;
  const fromKeyboard = event?.detail === 0;
  showImageViewer({
    library: images, images: item.images, index: Math.max(0, item.images.findIndex(image => image.id === imageId)),
    returnTo() {
      const currentCard = /** @type {HTMLElement} */ (app.querySelector(`[data-task="${CSS.escape(taskId)}"]`) ?? card);
      const field = editedTaskField(currentCard);
      if (!field) return currentCard;
      if (!fromKeyboard) return field;
      return /** @type {HTMLElement | null} */ (currentCard.querySelector(`.task-image[data-image-id="${CSS.escape(imageId ?? '')}"]`)
        ?? currentCard.querySelector('.task-image[data-image-id]')) ?? field;
    },
    remove(image) {
      return removeEditedCardImage(categoryId, listId, taskId, image.id, { fromViewer: true });
    },
    replace(image, edited) {
      return replaceCardImage(categoryId, listId, taskId, image.id, edited);
    },
  });
}

// A picture pasted while a card has focus, or one of its fields is being edited, is added to that note or task.
// The task and note editors take their own pastes.
document.addEventListener('paste', event => {
  const files = imageFiles(event.clipboardData);
  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest('input, textarea, [contenteditable=""], [contenteditable="true"]') && event.clipboardData?.getData('text/plain')) return;
  const card = /** @type {HTMLElement | null} */ (files.length && target ? target.closest('#app :is([data-task],.task-draft>.task)') : null);
  if (!card) return;
  const draft = card.closest('.task-draft');
  event.preventDefault();
  // A new item keeps its pictures until it's saved.
  if (draft) getTaskDraftImages()?.(files);
  else void addImagesTo(getState().selectedId, card.dataset.listId ?? '', card.dataset.task ?? '', files);
});

// Pictures dragged in from a file manager are added to the note or task they are dropped on. Dropped between
// cards, or elsewhere on a list, they make a new note or task there: the cards part to show where it will go, as
// they do when one is moved. A task needs a title, so it is named after the first file. The task and note editors
// take their own drops. A drop anywhere else does nothing, instead of the browser opening the file.
/** @typedef {{ card: HTMLElement } | { list: HTMLElement, gap: boolean, before: HTMLElement | null }} ImageDropPlace */
/** @type {HTMLElement | null} */
let imageDropGap = null;
/** @type {ImageDropPlace | null} */
let imageDropGapPlace = null;

// The gap opens and closes at the pace cards make room for one being moved, so the list is never seen to jump.
const IMAGE_DROP_GAP_MOTION = { duration: 160, easing: ease };
/** @param {HTMLElement} gap */
function imageDropGapShape(gap) {
  const style = getComputedStyle(gap);
  const between = parseFloat(getComputedStyle(/** @type {Element} */ (gap.parentElement)).rowGap) || 0;
  return {
    closed: { height: '0px', marginTop: '0px', marginBottom: `${-between}px`, opacity: 0 },
    open: { height: style.height, marginTop: style.marginTop, marginBottom: style.marginBottom, opacity: 1 },
  };
}

function clearImageDropGap() {
  const gap = imageDropGap;
  imageDropGap = null;
  imageDropGapPlace = null;
  if (!gap) return;
  const removeGap = () => {
    const taskList = gap.closest('.task-list');
    gap.remove();
    syncListCards(taskList);
  };
  if (!gap.isConnected || reduce.matches) return removeGap();
  const { closed, open } = imageDropGapShape(gap);
  gap.getAnimations().forEach(animation => animation.cancel());
  gap.classList.add('closing');
  gap.animate([open, closed], { ...IMAGE_DROP_GAP_MOTION, fill: 'forwards' });
  // A timer, not the animation's end: animations stand still in a window that isn't showing.
  setTimeout(removeGap, IMAGE_DROP_GAP_MOTION.duration);
}

/**
 * @param {{ target: EventTarget | null, clientX: number, clientY: number }} event
 * @returns {ImageDropPlace | null}
 */
function imageDropPlace(event) {
  const target = event.target instanceof Element ? event.target : null;
  if (!target?.closest('#app')) return null;
  // Over the gap, the drop stays where the gap is.
  if (imageDropGap?.isConnected && imageDropGap.contains(target)) return imageDropGapPlace;
  const card = /** @type {HTMLElement | null} */ (target.closest('[data-task]'));
  if (card?.closest('.task-draft')) return null;
  // Below a short list is still that list's column.
  const list = /** @type {HTMLElement | null} */ (target.closest('.list[data-list]') ?? [...app.querySelectorAll('.list[data-list]')].find(column => {
    const { left, right, top, width } = column.getBoundingClientRect();
    return width > 0 && event.clientX >= left && event.clientX <= right && event.clientY >= top;
  }) ?? null);
  // A new note or task redraws its list, which would end an edit open on the board.
  const canAdd = list && !getActiveInlineEdit();
  // Only a list in its own order has a place to choose; a sorted one puts the new one where it belongs.
  const ordered = canAdd && (list.dataset.sortOrder || 'manual') === 'manual';
  const cards = /** @type {HTMLElement[]} */ ([...list?.querySelector('.task-list')?.querySelectorAll('[data-task]') ?? []]);
  // A subtask stays with its task: nothing goes between them.
  /** @param {number} index */
  const slot = index => {
    while (cards[index]?.dataset.parentTask) index += 1;
    return cards[index] ?? null;
  };
  if (card) {
    const index = cards.indexOf(card);
    if (ordered && index >= 0) {
      // The edges of a card are the spaces above and below it; its middle is the card itself.
      const { top, bottom, height } = card.getBoundingClientRect();
      const edge = Math.min(14, height / 4);
      if (event.clientY < top + edge && !card.dataset.parentTask) return { list, gap: true, before: card };
      if (event.clientY > bottom - edge && !cards[index + 1]?.dataset.parentTask) return { list, gap: true, before: slot(index + 1) };
    }
    // A subtask takes the pictures itself, so one can be moved from a task down to its subtasks.
    return { card };
  }
  if (!canAdd) return null;
  if (!ordered) return { list, gap: false, before: null };
  const below = cards.findIndex(element => event.clientY < element.getBoundingClientRect().top + element.offsetHeight / 2);
  return { list, gap: true, before: below < 0 ? null : slot(below) };
}

// `moving` is a picture dragged from another card, which moves rather than adds.
// A picture dropped between cards makes a card like its neighbours: a note under a note, or above one at the top of
// the list, and otherwise a task. Dropped on a list as a whole, it makes a note only where the list holds only notes.
/** @param {{ list: HTMLElement, gap: boolean, before: HTMLElement | null }} place */
function imageDropMakesNote(place) {
  const container = place.list.querySelector('.task-list');
  if (!container) return false;
  if (!place.gap) return !container.querySelector('.task:not(.note)') && Boolean(container.querySelector('.note'));
  const cards = /** @type {HTMLElement[]} */ ([...container.querySelectorAll('[data-task]:not([hidden])')]);
  const beforeIndex = place.before ? cards.indexOf(place.before) : cards.length;
  const above = beforeIndex > 0 ? cards[beforeIndex - 1] : null;
  const near = above ?? (place.before?.matches('[data-task]:not([hidden])') ? place.before : null);
  return Boolean(near?.classList.contains('note'));
}
/**
 * @param {ImageDropPlace | null} place
 * @param {boolean} [moving]
 */
function showImageDropPlace(place, moving = false) {
  if (!place || 'card' in place || !place.gap) clearImageDropGap();
  if (!place) return markImageDrop(null);
  if ('card' in place) {
    const note = place.card.classList.contains('note');
    return markImageDrop(place.card, moving ? (note ? t.moveToNote : t.moveToTask) : note ? t.dropOnNote : t.dropOnTask);
  }
  const notes = imageDropMakesNote(place);
  const label = notes ? t.dropNewNote : t.dropNewTask;
  if (!place.gap) {
    const add = place.list.querySelector('.task-add-button');
    return markImageDrop(add?.getClientRects().length ? add : place.list, label);
  }
  markImageDrop(null);
  const container = place.list.querySelector('.task-list');
  if (!container) return;
  const current = imageDropGap?.isConnected ? imageDropGapPlace : null;
  if (current && !('card' in current) && current.list === place.list && current.before === place.before) return;
  // The gap in the old place closes while this one opens.
  clearImageDropGap();
  const gap = imageDropGap = document.createElement('div');
  gap.setAttribute('aria-hidden', 'true');
  gap.className = `image-drop-gap${notes ? ' note' : ''}`;
  gap.textContent = label;
  insertBeforeItem(container, gap, place.before);
  imageDropGapPlace = place;
  if (reduce.matches) return;
  const { closed, open } = imageDropGapShape(gap);
  gap.animate([closed, open], IMAGE_DROP_GAP_MOTION);
}

document.addEventListener('dragover', event => {
  if (!draggingFiles(event) || event.defaultPrevented) return;
  event.preventDefault();
  const place = imageDropPlace(event);
  /** @type {DataTransfer} */ (event.dataTransfer).dropEffect = place ? 'copy' : 'none';
  showImageDropPlace(place);
});
document.addEventListener('dragleave', event => {
  // Leaving the window, not moving between elements inside it.
  if (!event.relatedTarget) showImageDropPlace(null);
});
document.addEventListener('dragend', () => showImageDropPlace(null));
document.addEventListener('drop', event => {
  if (!draggingFiles(event) || event.defaultPrevented) return;
  event.preventDefault();
  const place = imageDropPlace(event);
  const files = place ? imageFiles(event.dataTransfer) : [];
  markImageDrop(null);
  if (!place || !files.length) {
    clearImageDropGap();
    if (place) showActionError(t.imageUnreadable);
  } else if ('card' in place) {
    clearImageDropGap();
    void addImagesTo(getState().selectedId, place.card.dataset.listId ?? '', place.card.dataset.task ?? '', files);
  } else {
    // The gap stays open while the pictures are read, and the new note or task takes its place.
    void addImageItem(place.list.dataset.list ?? '', imageDropMakesNote(place), files,
      place.gap ? (place.before ? { before: place.before.dataset.task } : { last: true }) : {}).finally(clearImageDropGap);
  }
});

// On desktop a picture on a card can be dragged onto another note or task, or between cards to make a new one, as
// a file from a file manager can. It shows the same outline or gap where it would land. While a card is being edited
// in place, its own pictures can still be dragged onto another note or task without closing the edit. Pressing a
// picture starts it, as a card's own drag ignores presses on its buttons; a still click still opens the card or image.
/** @type {{ tile: HTMLElement, card: HTMLElement, imageId: string, pointerId: number, startX: number, startY: number,
 *   active: boolean, editing: boolean, ghost: HTMLElement | null, place: ImageDropPlace | null } | null} */
let pictureDrag = null;
app.addEventListener('pointerdown', event => {
  if (event.button !== 0 || !event.isPrimary || event.pointerType === 'touch' || isAndroid || getNarrow().matches) return;
  if (pictureDrag || getDragController()?.isTracking()) return;
  const tile = /** @type {HTMLElement | null} */ (event.target instanceof Element ? event.target.closest('.task-image[data-image-id]') : null);
  const card = /** @type {HTMLElement | null} */ (tile?.closest('[data-task]') ?? null);
  if (!tile || !card || card.closest('.task-draft')) return;
  const editing = card.matches('.task-editing, .note-editing');
  if (getActiveInlineEdit() && !editing) return;
  pictureDrag = {
    tile, card, imageId: /** @type {string} */ (tile.dataset.imageId), pointerId: event.pointerId,
    startX: event.clientX, startY: event.clientY, active: false, editing, ghost: null, place: null,
  };
  document.addEventListener('pointermove', movePicture, { passive: false });
  document.addEventListener('pointerup', dropPicture);
  document.addEventListener('pointercancel', cancelPictureDrag);
  document.addEventListener('keydown', pictureDragKey, true);
  window.addEventListener('blur', cancelPictureDrag);
});

/** @param {PointerEvent} event */
function movePicture(event) {
  const drag = pictureDrag;
  if (!drag || event.pointerId !== drag.pointerId) return;
  if (!drag.active) {
    if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) <= 6) return;
    drag.active = true;
    // A small copy of the picture follows the pointer; the picture itself dims where it was.
    const ghost = drag.ghost = document.createElement('div');
    ghost.className = 'picture-drag-ghost';
    ghost.setAttribute('aria-hidden', 'true');
    const src = drag.tile.querySelector('img')?.getAttribute('src');
    if (src) ghost.style.backgroundImage = `url("${src}")`;
    document.body.append(ghost);
    drag.tile.classList.add('is-dragged');
    document.body.classList.add('picture-dragging');
    closeMenu(false);
  }
  event.preventDefault();
  drag.ghost?.style.setProperty('translate', `${event.clientX}px ${event.clientY}px`);
  const target = document.elementFromPoint(event.clientX, event.clientY);
  let place = imageDropPlace({ target, clientX: event.clientX, clientY: event.clientY });
  // The picture's own card is where it already is, and a full one has no room.
  if (place && 'card' in place) {
    const item = findTask(place.card.dataset.listId ?? '', place.card.dataset.task ?? '');
    if (place.card === drag.card || !item || (item.images?.length ?? 0) >= MAX_IMAGES_PER_ITEM) place = null;
  }
  drag.place = place;
  showImageDropPlace(place, true);
}

function endPictureDrag() {
  const drag = pictureDrag;
  pictureDrag = null;
  document.removeEventListener('pointermove', movePicture);
  document.removeEventListener('pointerup', dropPicture);
  document.removeEventListener('pointercancel', cancelPictureDrag);
  document.removeEventListener('keydown', pictureDragKey, true);
  window.removeEventListener('blur', cancelPictureDrag);
  if (!drag?.active) return drag;
  drag.ghost?.remove();
  drag.tile.classList.remove('is-dragged');
  document.body.classList.remove('picture-dragging');
  markImageDrop(null);
  // The click that ends a drag doesn't open the picture.
  document.addEventListener('click', swallowClick, true);
  setTimeout(() => document.removeEventListener('click', swallowClick, true), 0);
  return drag;
}
/** @param {MouseEvent} event */
function swallowClick(event) {
  event.preventDefault();
  event.stopImmediatePropagation();
  document.removeEventListener('click', swallowClick, true);
}

/** @param {HTMLElement | null} card */
function focusEditedCard(card) {
  const field = card?.isConnected ? editedTaskField(card) : null;
  field?.focus({ preventScroll: true });
}

function cancelPictureDrag() {
  const drag = endPictureDrag();
  clearImageDropGap();
  if (drag?.active && drag.editing) focusEditedCard(drag.card);
}

/** @param {KeyboardEvent} event */
function pictureDragKey(event) {
  if (event.key !== 'Escape' || !pictureDrag?.active) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  cancelPictureDrag();
}

/** @param {PointerEvent} event */
function dropPicture(event) {
  if (!pictureDrag || event.pointerId !== pictureDrag.pointerId) return;
  const drag = endPictureDrag();
  if (!drag?.active) return;
  if (drag.place) {
    moveCardImage({ listId: /** @type {string} */ (drag.card.dataset.listId), taskId: /** @type {string} */ (drag.card.dataset.task) },
      drag.imageId, drag.place);
  }
  clearImageDropGap();
  if (drag.editing) focusEditedCard(drag.card);
}

// Moves a picture's reference from one note or task to another, or to a new one; the file itself stays as it is.
// A note that was only this picture goes to the trash with it. The toast's Undo puts everything back.
/**
 * @param {{ listId: string, taskId: string }} from
 * @param {string} imageId
 * @param {ImageDropPlace} place
 */
function moveCardImage(from, imageId, place) {
  const categoryId = getState().selectedId ?? '';
  const source = findTask(from.listId, from.taskId);
  const index = source?.images?.findIndex(image => image.id === imageId) ?? -1;
  if (!source?.images || index < 0) return;
  const image = source.images[index];
  const rest = source.images.filter(item => item.id !== imageId);
  const sourceCard = app.querySelector(`[data-task="${CSS.escape(from.taskId)}"]`);
  const editing = Boolean(sourceCard?.classList.contains('task-editing'));
  // A note being edited may hold unsaved words, which keep it when its last picture leaves.
  const checked = flushEditedNoteBeforeEmptyImageRemoval(categoryId, from.listId, from.taskId, sourceCard, source, rest);
  if (!checked) return;
  const { item: currentSource, emptied } = checked;
  /** @type {WorkspaceAction} */
  let second;
  /** @type {{ listId: string, taskId: string, created: boolean }} */
  let to;
  if ('card' in place) {
    const listId = place.card.dataset.listId ?? '';
    const taskId = place.card.dataset.task ?? '';
    const target = findTask(listId, taskId);
    if (!target || target.id === currentSource.id) return;
    if ((target.images?.length ?? 0) >= MAX_IMAGES_PER_ITEM) return showActionError(t.imageLimit);
    to = { listId, taskId, created: false };
    second = { type: 'task.images', categoryId, listId, taskId, images: [...target.images ?? [], image] };
  } else {
    const listId = place.list.dataset.list ?? '';
    const notes = imageDropMakesNote(place);
    to = { listId, taskId: uid(), created: true };
    second = {
      type: 'task.add', ...(notes ? { kind: /** @type {const} */ ('note') } : {}), categoryId, listId, id: to.taskId, title: notes ? '' : t.imageViewer, details: '', images: [image],
      ...(place.gap ? (place.before ? { before: place.before.dataset.task } : { last: true }) : {}),
    };
  }
  const keepEditing = editing && !emptied && !to.created;
  if (editing && !keepEditing && getActiveInlineEdit()?.() === false) return;
  /** @type {WorkspaceAction} */
  const first = emptied ? { type: 'task.delete', categoryId, listId: from.listId, taskId: from.taskId }
    : { type: 'task.images', categoryId, listId: from.listId, taskId: from.taskId, images: rest };
  if (!dispatch(first, { render: false })) return;
  const banner = { message: t.imageMoved, undoAction: 'image.undo-move', pictureMove: { categoryId, image, from: { ...from, index, emptied }, to } };
  if (!dispatch(second, { render: !keepEditing, message: t.imageMoved, banner })) {
    if (emptied) dispatch({ type: 'undo', deletedId: from.taskId });
    else dispatch({ type: 'task.images', categoryId, listId: from.listId, taskId: from.taskId, images: currentSource.images }, { render: !keepEditing });
    return;
  }
  if (keepEditing) {
    refreshCardImages(from.taskId, findTask(from.listId, from.taskId));
    refreshCardImages(to.taskId, findTask(to.listId, to.taskId));
  }
  playSound('drop');
  getSync()?.wake();
}

/** @param {Toast | null | undefined} banner */
function undoPictureMove(banner) {
  const move = banner?.pictureMove;
  if (!move) return;
  let caughtUp = false;
  if (behindOtherTab() && takeOtherTabWorkspace()) caughtUp = true;
  if (takeSharedLists()) caughtUp = true;
  const { categoryId, image, from, to } = move;
  /** @param {string} listId @param {string} taskId */
  const locate = (listId, taskId) => getState().categories.find(cat => cat.id === categoryId)?.lists.find(list => list.id === listId)?.tasks.find(item => item.id === taskId);
  const canRestoreSource = () => {
    if (from.emptied) {
      const entry = getState().trash.find(item => item.entity.id === from.taskId);
      return Boolean(entry && getState().categories.find(cat => cat.id === entry.categoryId)?.lists.some(list => list.id === entry.listId));
    }
    const sourceList = getState().categories.find(cat => cat.id === categoryId)?.lists.find(list => list.id === from.listId);
    const source = sourceList?.tasks.find(item => item.id === from.taskId);
    const images = source?.images ?? [];
    if (!source || sourceList?.unavailable || sourceList?.shared?.viewer || images.some(kept => kept.id === image.id)) return false;
    if (images.length >= MAX_IMAGES_PER_ITEM) {
      showActionError(t.imageLimit);
      return false;
    }
    return true;
  };
  if (!canRestoreSource()) {
    toasts.dismiss(banner);
    if (caughtUp) renderApp();
    return;
  }

  // Off where it went: a note or task made for it goes again, and one it joined lets it go.
  const target = locate(to.listId, to.taskId);
  /** @type {{ deleted: boolean, prevImages: ImageRef[] } | null} */
  let removedFromTarget = null;
  if (target?.images?.some(kept => kept.id === image.id)) {
    const left = target.images.filter(kept => kept.id !== image.id);
    /** @type {WorkspaceAction} */
    const action = to.created || (!left.length && !target.title && !target.details)
      ? { type: 'task.delete', categoryId, listId: to.listId, taskId: to.taskId }
      : { type: 'task.images', categoryId, listId: to.listId, taskId: to.taskId, images: left };
    const prevImages = target.images;
    if (!dispatch(action, { render: false })) return;
    removedFromTarget = { deleted: action.type === 'task.delete', prevImages };
  }
  const restoreTarget = () => {
    if (!removedFromTarget) return;
    if (removedFromTarget.deleted) dispatch({ type: 'undo', deletedId: to.taskId }, { render: false });
    else dispatch({ type: 'task.images', categoryId, listId: to.listId, taskId: to.taskId, images: removedFromTarget.prevImages }, { render: false });
  };
  // Back where it was.
  let restored = false;
  if (from.emptied) {
    if (getState().trash.some(entry => entry.entity.id === from.taskId)) restored = dispatch({ type: 'undo', deletedId: from.taskId }, { render: false });
  } else {
    const source = locate(from.listId, from.taskId);
    const images = source?.images ?? [];
    if (source && !images.some(kept => kept.id === image.id) && images.length < MAX_IMAGES_PER_ITEM) {
      const next = [...images];
      next.splice(Math.min(from.index, next.length), 0, image);
      restored = dispatch({ type: 'task.images', categoryId, listId: from.listId, taskId: from.taskId, images: next }, { render: false });
    }
  }
  if (!restored) {
    restoreTarget();
    if (caughtUp) renderApp();
    return;
  }
  toasts.dismiss(banner);
  if (!caughtUp && !from.emptied && !removedFromTarget?.deleted && getActiveInlineEdit()) {
    refreshCardImages(from.taskId, locate(from.listId, from.taskId));
    refreshCardImages(to.taskId, locate(to.listId, to.taskId));
  } else {
    renderApp(null, { listIds: [...new Set([from.listId, to.listId])] });
  }
  playSound('undo');
  getSync()?.wake();
}

/**
 * @param {string} listId
 * @param {boolean} notes
 * @param {Blob[]} files
 * @param {{ before?: string, last?: boolean }} [position]
 */
async function addImageItem(listId, notes, files, position = {}) {
  const categoryId = getState().selectedId ?? '';
  const result = await addImageFiles(images, files);
  if (result.error) showActionError(result.error);
  if (!result.added) return;
  const onlyName = result.images.length === 1 ? result.names.get(result.images[0].id) ?? '' : '';
  const title = notes ? '' : newTaskTitle('', result.images.length, onlyName);
  if (dispatch({ type: 'task.add', ...(notes ? { kind: /** @type {const} */ ('note') } : {}), categoryId, listId, id: uid(), title, details: '', images: result.images, ...position },
    { message: notes ? t.noteAdded : 'Task added.' })) {
    playSound('image');
    getSync()?.wake();
  }
}

  return {
    refreshCardImages,
    restoreCardImage,
    addImagesTo,
    removeEditedCardImage,
    openCard,
    openCardImage,
    undoPictureMove,
  };
}
