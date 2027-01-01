// How images look and are handled on the board and in the editors: the strip on a card, the tiles in an editor,
// the full-size viewer and the file picker. image-library.js keeps the images themselves.
import { ImageQuotaError, MAX_IMAGES_PER_ITEM } from './core.js';
import { copy as t, phrases as p, escapeHTML as e } from './text.js';
import { icon } from './icons.js';
import { UnreadableImageError } from './image-shrink.js';
import { playSound } from './sounds.js';
import { isAndroid } from './platform.js';
import { ease, prefersReducedMotion } from './motion.js';
import { editImage } from './image-editor.js';
import { handlePopoverMenuKey, mountPopoverMenu, pushHistoryOverlay } from './dialogs.js';

// A card shows this many images; the last one says how many more there are.
const CARD_IMAGES = 3;
// How long a removed picture can be brought back from the Undo left in its place: as long as an undo toast stays.
const UNDO_REMOVE_MS = 6000;
// The viewer zooms a picture up to five times its fitted size; a double tap or click goes to this zoom, or back.
const MAX_ZOOM = 5;
const TAP_ZOOM = 2.5;
// Two taps this close in time and place make a double tap; a press that moves further than this pans instead.
const DOUBLE_TAP_MS = 300;
const TAP_SLOP = 10;

/**
 * The strip of images on a card, cropped to the card's height for images; a click opens the card, and then the whole image. `waiting`
 * pictures still being prepared show as placeholders after them, in the places left. A card being edited gives each
 * image shown a remove button (`removable`).
 * @param {import('./core.js').ImageRef[] | undefined} images
 * @param {number} [waiting]
 * @param {boolean} [removable]
 */
export function imagesHTML(images, waiting = 0, removable = false) {
  if (!images?.length && !waiting) return '';
  const list = images ?? [];
  const shown = list.slice(0, CARD_IMAGES);
  const placeholders = Math.min(waiting, CARD_IMAGES - shown.length);
  const more = list.length - shown.length;
  /** @param {import('./core.js').ImageRef} image @param {number} index */
  const tile = (image, index) => `<button type="button"
    class="task-image" data-action="image.open" data-image-id="${e(image.id)}" aria-haspopup="dialog"
    aria-label="${e(p.openImage(index + 1, list.length))}" style="--image-ratio:${Number(image.width)}/${Number(image.height)}"><img
    data-image="${e(image.id)}" alt="" draggable="false" loading="lazy" decoding="async">${more && index === shown.length - 1
    ? `<span class="task-image-more" aria-hidden="true">+${more}</span>` : ''}</button>`;
  return `<div class="task-images" data-count="${shown.length + placeholders}"${waiting ? ` aria-busy="true"` : ''}>${shown.map((image, index) => removable
    ? `<span class="task-image-frame">${tile(image, index)}<button type="button" class="task-image-remove"
      data-remove-image="${e(image.id)}" aria-label="${e(p.removeImage(index + 1, list.length))}">${icon('close')}</button></span>`
    : tile(image, index)).join('')}${
    '<span class="task-image is-preparing" aria-hidden="true"></span>'.repeat(placeholders)}</div>`;
}

/**
 * How many of `files` will be prepared for an item that has `current` images: as many as it has room for.
 * @param {{ length: number }} files
 * @param {import('./core.js').ImageRef[]} [current]
 */
export function imagesToPrepare(files, current = []) {
  return Math.max(0, Math.min(files.length, MAX_IMAGES_PER_ITEM - current.length));
}

/**
 * Fills every `<img data-image="id">` on the page with its picture, now and as the page changes.
 * @param {ReturnType<typeof import('./image-library.js').createImageLibrary>} library
 */
export function showImages(library, root = document.body) {
  /** @param {HTMLImageElement} img */
  function loadImage(img) {
    if (img.src || 'loading' in img.dataset) return;
    const id = img.dataset.image ?? '';
    const holder = img.parentElement;
    const shown = library.shown(id);
    if (shown) {
      img.src = shown;
      holder?.classList.remove('is-missing');
      return;
    }
    const image = library.find(id);
    if (!image) {
      holder?.classList.add('is-missing');
      return;
    }
    img.dataset.loading = '';
    void library.url(image).then(url => {
      delete img.dataset.loading;
      holder?.classList.toggle('is-missing', !url);
      if (!url) return;
      // A picture arriving for the first time fades in over its placeholder, once it has been decoded, instead of
      // popping in; one already shown in this session is drawn at once, as the board redraws often.
      img.dataset.arriving = '';
      const arrived = () => {
        if (!('arriving' in img.dataset)) return;
        delete img.dataset.arriving;
        // Cleared once the fade ends, so a copy of the card, as a drag carries, shows the picture at once.
        img.addEventListener('animationend', () => { delete img.dataset.arrived; }, { once: true });
        img.dataset.arrived = '';
      };
      img.addEventListener('load', arrived, { once: true });
      img.addEventListener('error', arrived, { once: true });
      img.src = url;
    });
  }
  const observer = typeof IntersectionObserver === 'function'
    ? new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const img = /** @type {HTMLImageElement} */ (entry.target);
        observer?.unobserve(img);
        loadImage(img);
      }
    }, { rootMargin: '300px' })
    : null;
  function fill() {
    scheduled = false;
    for (const img of /** @type {NodeListOf<HTMLImageElement>} */ (root.querySelectorAll('img[data-image]:not([src]):not([data-loading])'))) {
      const id = img.dataset.image ?? '';
      const shown = library.shown(id);
      if (shown) {
        img.src = shown;
        img.parentElement?.classList.remove('is-missing');
        continue;
      }
      if (observer) observer.observe(img);
      else loadImage(img);
    }
  }
  let scheduled = false;
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(fill);
  };
  new MutationObserver(records => {
    if (scheduled) return;
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node.nodeType !== 1) continue;
        const el = /** @type {Element} */ (node);
        if ((el.tagName === 'IMG' && el.hasAttribute('data-image')) || el.querySelector?.('img[data-image]')) {
          schedule();
          return;
        }
      }
    }
  }).observe(root, { childList: true, subtree: true });
  schedule();
  return {
    /** Tries again the images that could not be shown, as when the connection returns. */
    refresh() {
      library.retry();
      schedule();
    },
  };
}

/**
 * Lets the person choose pictures, or on Android take a photo, as a menu at `anchor` asks first. Resolves with none
 * when the menu or the picker is dismissed.
 * @param {Element | null} [anchor] @returns {Promise<File[]>}
 */
/** @type {WeakSet<Blob>} */
const cameraFiles = new WeakSet();

export async function pickImages(anchor = document.activeElement) {
  picking++;
  try {
    const source = isAndroid && anchor?.isConnected ? await chooseImageSource(anchor) : 'files';
    if (!source) return [];
    const files = await openPicker(source === 'camera');
    if (source === 'camera') for (const file of files) cameraFiles.add(file);
    return files;
  } finally {
    // The keyboard may report coming back, or staying away, a moment after the camera or gallery hands back.
    setTimeout(() => { picking--; }, 1000);
  }
}

let picking = 0;
/**
 * Whether pictures are being chosen: the camera or the gallery may be on screen, and the keyboard put away for it
 * while a field still has the focus, which is not the person going back.
 */
export const choosingImages = () => picking > 0;

/** @type {(() => void) | null} */
let closeSourceMenu = null;

/** The text field being typed in, if any. */
function typingField() {
  const field = document.activeElement;
  return field instanceof HTMLTextAreaElement || (field instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'file'].includes(field.type))
    ? field : null;
}

/** Closes the Take photo or Choose images menu if it is open, and says whether it was. */
export function closeImageSourceMenu() {
  if (!closeSourceMenu) return false;
  closeSourceMenu();
  return true;
}

/**
 * Asks whether to take a photo or choose pictures, in a menu beside `anchor`, as the board's menus open.
 * @param {Element} anchor @returns {Promise<'camera' | 'files' | null>}
 */
function chooseImageSource(anchor) {
  closeImageSourceMenu();
  // Opened from a field being typed in, the menu leaves the focus there, so the phone's keyboard stays up.
  const typing = typingField();
  return new Promise(resolve => {
    const menu = document.createElement('div');
    menu.className = 'popover-menu image-source-menu';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', t.addImage);
    menu.innerHTML = [['camera', 'camera', t.takePhoto], ['files', 'image', t.chooseImages]].map(([source, glyph, label]) =>
      `<button type="button" role="menuitem" data-image-source="${source}">${icon(glyph)}<span>${e(label)}</span></button>`).join('');
    const events = new AbortController();
    /** @type {HTMLElement | null} */
    let backdrop = null;
    const finish = (/** @type {'camera' | 'files' | null} */ source) => {
      events.abort();
      closeSourceMenu = null;
      backdrop?.remove();
      menu.remove();
      anchor.setAttribute('aria-expanded', 'false');
      const back = typing?.isConnected ? typing : anchor;
      if (!source && back instanceof HTMLElement && back.isConnected) back.focus({ preventScroll: true });
      resolve(source);
    };
    closeSourceMenu = () => finish(null);
    menu.addEventListener('click', event => {
      const choice = /** @type {HTMLElement | null} */ (/** @type {HTMLElement} */ (event.target).closest('[data-image-source]'));
      if (!choice) return;
      event.stopPropagation();
      finish(choice.dataset.imageSource === 'camera' ? 'camera' : 'files');
    }, { signal: events.signal });
    menu.addEventListener('keydown', event => {
      handlePopoverMenuKey(event, menu, () => finish(null));
    }, { signal: events.signal });
    ({ backdrop } = mountPopoverMenu({ anchor, menu, preserveFocus: Boolean(typing), onClose: () => finish(null) }));
    if (!typing) /** @type {HTMLElement | null} */ (menu.querySelector('button'))?.focus({ preventScroll: true });
  });
}

/** @param {boolean} camera @returns {Promise<File[]>} */
function openPicker(camera) {
  return new Promise(resolve => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    // A photo is taken with the camera app, one at a time.
    if (camera) input.capture = 'environment';
    else input.multiple = true;
    input.hidden = true;
    const finish = () => {
      input.remove();
      resolve([...input.files ?? []]);
    };
    input.addEventListener('change', finish, { once: true });
    input.addEventListener('cancel', finish, { once: true });
    document.body.append(input);
    input.click();
  });
}

/** The pictures in a paste or a drop, if it holds any. @param {DataTransfer | null} data */
export function imageFiles(data) {
  return [...data?.files ?? []].filter(file => file.type.startsWith('image/'));
}

/** Whether files are being dragged in from outside, such as from a file manager. @param {DragEvent} event */
export const draggingFiles = event => Boolean(event.dataTransfer?.types.includes('Files'));

const dropClass = 'image-drop';
/** @type {Element | null} */
let dropMark = null;
/** @type {HTMLElement | null} */
let dropLabel = null;
/**
 * Marks where dragged pictures would land, with a label saying what dropping them there does; null clears the mark.
 * The label sits on the outline's top edge and moves nothing on the page.
 * @param {Element | null} target @param {string} [label]
 */
export function markImageDrop(target, label = '') {
  if (dropMark !== target) {
    dropMark?.classList.remove(dropClass);
    dropMark = target;
    dropMark?.classList.add(dropClass);
  }
  if (!target || !label) {
    dropLabel?.remove();
    dropLabel = null;
    return;
  }
  if (!dropLabel) {
    dropLabel = document.createElement('div');
    dropLabel.className = 'image-drop-label';
    dropLabel.setAttribute('aria-hidden', 'true');
    document.body.append(dropLabel);
  }
  if (dropLabel.textContent !== label) dropLabel.textContent = label;
  const rect = target.getBoundingClientRect();
  dropLabel.style.top = `${Math.max(4, rect.top - dropLabel.offsetHeight / 2)}px`;
  dropLabel.style.left = `${Math.max(4, rect.left + 12)}px`;
}

/**
 * Adds pictures to a note's or task's images. Returns the new list and how many were added, with a message when
 * some could not be. `progress` hears the list so far, and how many pictures are still being prepared, after each.
 * @param {ReturnType<typeof import('./image-library.js').createImageLibrary>} library
 * @param {Blob[]} files
 * @param {import('./core.js').ImageRef[]} current
 * @param {(images: import('./core.js').ImageRef[], waiting: number) => void} [progress]
 */
export async function addImageFiles(library, files, current = [], progress = () => {}) {
  const images = [...current];
  /** @type {Map<string, string>} */
  const names = new Map();
  let error = '';
  let waiting = imagesToPrepare(files, current);
  for (const file of files) {
    if (images.length >= MAX_IMAGES_PER_ITEM) {
      error = t.imageLimit;
      break;
    }
    try {
      const added = await library.add(file);
      images.push(added);
      const name = !cameraFiles.has(file) && 'name' in file && typeof file.name === 'string' ? file.name : '';
      if (name) names.set(added.id, name);
    }
    catch (failure) {
      if (failure instanceof ImageQuotaError) {
        error = t.imagesFull;
        progress([...images], 0);
        break;
      }
      error = failure instanceof UnreadableImageError ? t.imageUnreadable : t.imageFailed;
    }
    progress([...images], waiting = Math.max(0, waiting - 1));
  }
  return { images, names, added: images.length - current.length, error };
}

/** @type {{ close: (options?: { fromHistory?: boolean, popHistory?: boolean }) => void } | null} */
let viewer = null;

/** Whether the image viewer is open. */
export function imageViewerOpen() { return Boolean(viewer); }

/**
 * Closes the image viewer if it is open, and says whether it was.
 * @param {{ fromHistory?: boolean, popHistory?: boolean }} [options]
 */
export function closeImageViewer(options) {
  if (!viewer) return false;
  viewer.close(options);
  return true;
}

/**
 * Shows images whole, one at a time, over whatever is open.
 * @param {{
 *   library: ReturnType<typeof import('./image-library.js').createImageLibrary>, images: import('./core.js').ImageRef[],
 *   index?: number, remove?: ((image: import('./core.js').ImageRef) => boolean) | null,
 *   replace?: ((image: import('./core.js').ImageRef, edited: import('./core.js').ImageRef) => boolean) | null,
 *   returnTo?: HTMLElement | (() => HTMLElement | null) | null,
 * }} options
 * `remove` takes the shown image off its note or task and says whether it could; without it the viewer only shows.
 * `replace` puts an edited copy of the shown image in its place and says whether it could; without it the image
 * can't be edited.
 */
export function showImageViewer({ library, images, index = 0, remove = null, replace = null, returnTo = null }) {
  closeImageViewer({ popHistory: false });
  images = [...images];
  const dialog = document.createElement('dialog');
  dialog.className = 'image-viewer';
  dialog.setAttribute('aria-label', t.imageViewer);
  dialog.innerHTML = `
    <header>
      <button type="button" class="icon-button" data-viewer="close" aria-label="${t.close}">${icon('close')}</button>
      <span class="image-viewer-count" aria-live="polite"></span>
      <button type="button" class="image-viewer-action" data-viewer="download" aria-label="${t.downloadImage}" disabled>${icon('download')}<span>${t.imageDownloadShort}</span></button>
      ${replace ? `<button type="button" class="image-viewer-action" data-viewer="edit" aria-label="${t.editImage}">${icon('edit')}<span>${t.imageEditShort}</span></button>` : ''}
      ${remove ? `<button type="button" class="image-viewer-action" data-viewer="remove" aria-label="${t.removeImage}">${icon('trash')}<span>${t.imageRemoveShort}</span></button>` : ''}
    </header>
    <div class="image-viewer-stage">
      <button type="button" class="icon-button" data-viewer="previous" aria-label="${t.previousImage}">${icon('chevron-left')}</button>
      <img alt="" draggable="false" decoding="async">
      <p class="image-viewer-status" role="status"></p>
      <button type="button" class="icon-button" data-viewer="next" aria-label="${t.nextImage}">${icon('chevron-right')}</button>
    </div>`;
  const img = /** @type {HTMLImageElement} */ (dialog.querySelector('img'));
  const status = /** @type {HTMLElement} */ (dialog.querySelector('.image-viewer-status'));
  const count = /** @type {HTMLElement} */ (dialog.querySelector('.image-viewer-count'));
  const previous = /** @type {HTMLButtonElement} */ (dialog.querySelector('[data-viewer="previous"]'));
  const next = /** @type {HTMLButtonElement} */ (dialog.querySelector('[data-viewer="next"]'));
  const downloadButton = /** @type {HTMLButtonElement | null} */ (dialog.querySelector('[data-viewer="download"]'));
  const editButton = /** @type {HTMLButtonElement | null} */ (dialog.querySelector('[data-viewer="edit"]'));
  const stage = /** @type {HTMLElement} */ (img.parentElement);
  let editing = false;

  // Zoom: pinch, the wheel, a double tap or click, or + and -. A zoomed picture is dragged around, never past its
  // edges. `panX` and `panY` move it from where it sits fitted; it scales about its own centre.
  let zoom = 1, panX = 0, panY = 0;
  /** @type {Map<number, { x: number, y: number }>} */
  const pointers = new Map();
  /** @type {{ distance: number, zoom: number, x: number, y: number } | { x: number, y: number, panX: number, panY: number } | null} */
  let gesture = null;
  /** @type {{ time: number, x: number, y: number } | null} */
  let lastTap = null;
  let dragged = false;
  let pressedImage = false;
  /** @param {number} value @param {number} min @param {number} max */
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  function applyZoom(animate = false) {
    zoom = clamp(zoom, 1, MAX_ZOOM);
    const maxX = Math.max(0, (img.offsetWidth * zoom - stage.clientWidth) / 2);
    const maxY = Math.max(0, (img.offsetHeight * zoom - stage.clientHeight) / 2);
    panX = zoom === 1 ? 0 : clamp(panX, -maxX, maxX);
    panY = zoom === 1 ? 0 : clamp(panY, -maxY, maxY);
    img.style.transition = animate && !prefersReducedMotion() ? `transform 200ms ${ease}` : '';
    img.style.transform = zoom === 1 ? '' : `translate(${panX}px, ${panY}px) scale(${zoom})`;
    dialog.classList.toggle('is-zoomed', zoom > 1);
  }
  // Zooms to `next`, keeping the point of the picture at (x, y) on the screen where it is.
  /** @param {number} next @param {number} x @param {number} y @param {boolean} [animate] */
  function zoomAt(next, x, y, animate = false) {
    const box = img.getBoundingClientRect();
    const centreX = box.left + box.width / 2 - panX;
    const centreY = box.top + box.height / 2 - panY;
    const target = clamp(next, 1, MAX_ZOOM);
    panX = x - centreX - (x - centreX - panX) / zoom * target;
    panY = y - centreY - (y - centreY - panY) / zoom * target;
    zoom = target;
    applyZoom(animate);
  }
  /** @param {number} next */
  function zoomAtCentre(next) {
    const box = stage.getBoundingClientRect();
    zoomAt(next, box.left + box.width / 2, box.top + box.height / 2, true);
  }
  function resetZoom() {
    zoom = 1;
    pointers.clear();
    gesture = null;
    lastTap = null;
    applyZoom();
  }
  function startGesture() {
    const [first, second] = [...pointers.values()];
    if (second) gesture = { distance: Math.hypot(second.x - first.x, second.y - first.y) || 1, zoom,
      x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
    else if (first && zoom > 1) gesture = { x: first.x, y: first.y, panX, panY };
    else gesture = null;
  }

  /** @param {number} position */
  function show(position) {
    index = Math.max(0, Math.min(images.length - 1, position));
    const image = images[index];
    count.textContent = images.length > 1 ? p.imageCount(index + 1, images.length) : '';
    previous.hidden = next.hidden = images.length < 2;
    previous.disabled = index === 0;
    next.disabled = index === images.length - 1;
    img.removeAttribute('src');
    img.hidden = true;
    resetZoom();
    if (downloadButton) downloadButton.disabled = true;
    if (editButton) editButton.disabled = true;
    status.textContent = t.imageLoading;
    void library.url(image).then(url => {
      if (images[index] !== image || !dialog.open) return;
      status.textContent = url ? '' : t.imageUnavailable;
      if (!url) return;
      if (downloadButton) downloadButton.disabled = false;
      if (editButton) editButton.disabled = false;
      img.src = url;
      img.hidden = false;
    });
  }

  /** @type {((options?: { fromHistory?: boolean, popHistory?: boolean }) => void) | null} */
  let releaseHistory = null;

  function close({ fromHistory = false, popHistory = true } = {}) {
    if (viewer !== handle) return;
    viewer = null;
    dialog.close();
    dialog.remove();
    releaseHistory?.({ fromHistory, popHistory });
    const target = typeof returnTo === 'function' ? returnTo() : returnTo;
    if (target && target.isConnected !== false) target.focus({ preventScroll: true });
  }
  const handle = { close };

  function download() {
    const image = images[index];
    const url = img.getAttribute('src');
    if (!image || !url) return;
    const link = document.createElement('a');
    link.href = url;
    link.download = `noticas-${image.id.slice(0, 8)}.jpg`;
    document.body.append(link);
    link.click();
    link.remove();
  }

  // Edits the shown picture over the viewer; saved, the edited copy takes the picture's place.
  async function edit() {
    const image = images[index];
    const url = img.getAttribute('src');
    if (!replace || !url || editing) return;
    editing = true;
    try {
      const blob = await editImage({ url, returnTo: editButton });
      if (!blob || viewer !== handle) return;
      let edited;
      try { edited = await library.add(blob); }
      catch {
        status.textContent = t.imageFailed;
        return;
      }
      const at = images.indexOf(image);
      if (at < 0 || viewer !== handle || !replace(image, edited)) return;
      images[at] = edited;
      playSound('image');
      show(at);
    } finally {
      editing = false;
    }
  }

  /** @type {{ x: number, y: number } | null} */
  let swipeStart = null;
  stage.addEventListener('pointerdown', event => {
    if (!pointers.size) dragged = false;
    if (img.hidden || /** @type {HTMLElement} */ (event.target).closest('[data-viewer]')) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.size === 1) {
      pressedImage = event.target === img;
      swipeStart = zoom <= 1.01 ? { x: event.clientX, y: event.clientY } : null;
    } else {
      swipeStart = null;
    }
    startGesture();
  });
  stage.addEventListener('pointermove', event => {
    const pointer = pointers.get(event.pointerId);
    if (!pointer || !gesture) return;
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    // Held only once it moves the picture: a captured press would end its click on the stage, beside the picture.
    const hold = () => { for (const id of pointers.keys()) stage.setPointerCapture?.(id); };
    if ('distance' in gesture) {
      const [first, second] = [...pointers.values()];
      const x = (first.x + second.x) / 2, y = (first.y + second.y) / 2;
      // The picture follows the fingers' midpoint as it scales about it.
      panX += x - gesture.x;
      panY += y - gesture.y;
      gesture.x = x;
      gesture.y = y;
      zoomAt(gesture.zoom * Math.hypot(second.x - first.x, second.y - first.y) / gesture.distance, x, y);
      if (!dragged) hold();
      dragged = true;
    } else {
      const dx = pointer.x - gesture.x, dy = pointer.y - gesture.y;
      if (!dragged && Math.hypot(dx, dy) < TAP_SLOP) return;
      if (!dragged) hold();
      dragged = true;
      panX = gesture.panX + dx;
      panY = gesture.panY + dy;
      applyZoom();
    }
  });
  /** @param {PointerEvent} event */
  const pointerEnd = event => {
    if (!pointers.delete(event.pointerId)) return;
    if (event.type === 'pointerup' && !pointers.size && swipeStart && zoom <= 1.01 && images.length > 1) {
      const dx = event.clientX - swipeStart.x, dy = event.clientY - swipeStart.y;
      swipeStart = null;
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) {
        dragged = true;
        if (dx < 0 && index < images.length - 1) show(index + 1);
        else if (dx > 0 && index > 0) show(index - 1);
        startGesture();
        return;
      }
    }
    swipeStart = null;
    if (event.type === 'pointerup' && !pointers.size && !dragged && pressedImage) {
      // A double tap zooms in at the point tapped, or back out to the whole picture.
      const now = event.timeStamp;
      if (lastTap && now - lastTap.time < DOUBLE_TAP_MS
        && Math.hypot(event.clientX - lastTap.x, event.clientY - lastTap.y) < TAP_SLOP * 3) {
        lastTap = null;
        if (zoom > 1) {
          zoom = 1;
          applyZoom(true);
        } else zoomAt(TAP_ZOOM, event.clientX, event.clientY, true);
      } else lastTap = { time: now, x: event.clientX, y: event.clientY };
    }
    startGesture();
  };
  stage.addEventListener('pointerup', pointerEnd);
  stage.addEventListener('pointercancel', pointerEnd);
  stage.addEventListener('wheel', event => {
    if (img.hidden) return;
    event.preventDefault();
    zoomAt(zoom * Math.exp(-event.deltaY * (event.deltaMode === 1 ? 0.05 : 0.002)), event.clientX, event.clientY);
  }, { passive: false });

  dialog.addEventListener('click', event => {
    // A press that moved the picture isn't a click beside it.
    if (dragged) {
      dragged = false;
      return;
    }
    const control = /** @type {HTMLElement} */ (event.target).closest('[data-viewer]');
    // A click beside the image closes the viewer, as the dimmed page around a dialog does.
    if (!control) {
      if (event.target !== img) close();
      return;
    }
    const action = /** @type {HTMLElement} */ (control).dataset.viewer;
    if (action === 'close') close();
    else if (action === 'previous') show(index - 1);
    else if (action === 'next') show(index + 1);
    else if (action === 'download') download();
    else if (action === 'edit') void edit();
    else if (action === 'remove' && remove?.(images[index])) {
      images.splice(index, 1);
      if (images.length) show(index);
      else close();
    }
  });
  dialog.addEventListener('keydown', event => {
    if (event.key === 'ArrowLeft') show(index - 1);
    else if (event.key === 'ArrowRight') show(index + 1);
    else if (img.hidden) return;
    else if (event.key === '+' || event.key === '=') zoomAtCentre(zoom * 1.5);
    else if (event.key === '-') zoomAtCentre(zoom / 1.5);
    else if (event.key === '0') zoomAtCentre(1);
  });
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    close();
  });
  document.body.append(dialog);
  viewer = handle;
  releaseHistory = pushHistoryOverlay('noticasImageViewer', () => close({ fromHistory: true }));
  dialog.showModal();
  show(index);
  return handle;
}

// The parts of an editor's images: the tiles with any error under them, and the icon button that adds one, which
// sits in the editor's top corner as most notes and tasks have none.
const imageTilesHTML = '<div class="image-field-images"></div>';
const imageErrorHTML = '<p class="danger-text image-field-error" role="alert" hidden></p>';
export const imageFieldHTML = `<div class="image-field">${imageTilesHTML}${imageErrorHTML}</div>`;
// On Android it opens a menu that also offers Take photo.
export const imageAddHTML = `<button type="button" class="icon-button image-field-add" aria-label="${t.addImage}"
  data-tooltip="${t.addImage}"${isAndroid ? ' aria-haspopup="menu" aria-expanded="false"' : ''}>${icon('image')}</button>`;

/**
 * The images of the note or task open in an editor: a tile for each, which opens it whole and can remove it, and
 * an Add image button. The tiles and error are found inside `field`, and the button there too unless `addButton` is
 * given. A picture pasted or dropped anywhere in `scope` is added too.
 * @param {{
 *   field: HTMLElement, scope: HTMLElement, addButton?: HTMLButtonElement | null, library: ReturnType<typeof import('./image-library.js').createImageLibrary>,
 *   images?: import('./core.js').ImageRef[], change: (images: import('./core.js').ImageRef[]) => boolean, signal: AbortSignal,
 * }} options
 * `change` stores the new list of images and says whether it could.
 */
/**
 * Serialized queue that prepares image files, shows waiting placeholders, deduplicates IDs, enforces
 * `MAX_IMAGES_PER_ITEM`, records filenames, and reports quota/limit errors.
 * @param {{
 *   library: ReturnType<typeof import('./image-library.js').createImageLibrary>,
 *   getImages: () => import('./core.js').ImageRef[],
 *   isActive: () => boolean,
 *   onWaiting: (list: import('./core.js').ImageRef[], waiting: number) => void,
 *   onCommit: (nextImages: import('./core.js').ImageRef[], appendable: import('./core.js').ImageRef[], names: Map<string, string>, error: string) => boolean,
 *   onError: (error: string) => void,
 *   onBusyChange?: (busy: boolean) => void,
 * }} options
 */
export function createImageAddQueue({ library, getImages, isActive, onWaiting, onCommit, onError, onBusyChange }) {
  let activeAdds = 0;
  let queuedFiles = 0;
  let queue = Promise.resolve();
  /**
   * @param {File[]} files
   */
  async function add(files) {
    if (!files.length) return;
    const queued = files.length;
    activeAdds++;
    queuedFiles += queued;
    onError('');
    if (activeAdds === 1) onBusyChange?.(true);
    const current = getImages();
    onWaiting(current, Math.min(queuedFiles, Math.max(0, MAX_IMAGES_PER_ITEM - current.length)));
    const run = async () => {
      queuedFiles = Math.max(0, queuedFiles - queued);
      if (!isActive()) return;
      const before = [...getImages()];
      const result = await addImageFiles(library, files, before, (list, waiting) => {
        if (isActive()) onWaiting(list, Math.min(waiting + queuedFiles, Math.max(0, MAX_IMAGES_PER_ITEM - list.length)));
      });
      if (!isActive()) return;
      const latest = getImages();
      const added = result.images.slice(before.length);
      let nextError = result.error;
      let merged = latest;
      /** @type {import('./core.js').ImageRef[]} */
      let appendable = [];
      if (added.length) {
        const existingIds = new Set(latest.map(item => item.id));
        const room = Math.max(0, MAX_IMAGES_PER_ITEM - latest.length);
        appendable = added.filter(item => !existingIds.has(item.id)).slice(0, room);
        if (appendable.length < added.length && !nextError) nextError = t.imageLimit;
        merged = [...latest, ...appendable];
      }
      const committed = onCommit(merged, appendable, result.names, nextError);
      if (appendable.length && !committed && !nextError) nextError = t.imageFailed;
      onError(nextError);
    };
    const pending = queue.then(run, run);
    queue = pending;
    try {
      await pending;
    } finally {
      activeAdds--;
      if (activeAdds === 0) {
        onBusyChange?.(false);
        if (isActive()) onWaiting(getImages(), 0);
      }
    }
  }
  add.waiting = () => queuedFiles;
  return add;
}

/**
 * The images of the note or task open in an editor: a tile for each, which opens it whole and can remove it, and
 * an Add image button. The tiles and error are found inside `field`, and the button there too unless `addButton` is
 * given. A picture pasted or dropped anywhere in `scope` is added too.
 * @param {{
 *   field: HTMLElement, scope: HTMLElement, addButton?: HTMLButtonElement | null, library: ReturnType<typeof import('./image-library.js').createImageLibrary>,
 *   images?: import('./core.js').ImageRef[], change: (images: import('./core.js').ImageRef[]) => boolean, signal: AbortSignal,
 * }} options
 * `change` stores the new list of images and says whether it could.
 */
export function attachImageField({ field, scope, addButton: given = null, library, images = [], change, signal }) {
  let current = [...images];
  /** @type {Map<string, string>} */
  const fileNames = new Map();
  const tiles = /** @type {HTMLElement} */ (field.querySelector('.image-field-images'));
  const addButton = given ?? /** @type {HTMLButtonElement} */ (field.querySelector('.image-field-add'));
  const error = /** @type {HTMLElement} */ (field.querySelector('.image-field-error'));

  // A picture just removed leaves an Undo tile in its place for a few seconds. Each removal has its own, so removing
  // several in a row leaves each Undo for its full time. The tiles, pictures and Undos, are kept in the order shown.
  /** @typedef {{ image: import('./core.js').ImageRef, timer?: ReturnType<typeof setTimeout> }} Removed */
  /** @type {({ image: import('./core.js').ImageRef } | { undo: Removed })[]} */
  let slots = current.map(image => ({ image }));
  signal.addEventListener('abort', () => { for (const slot of slots) if ('undo' in slot) clearTimeout(slot.undo.timer); }, { once: true });

  // Pictures still being prepared show as placeholder tiles after the others.
  function render(list = current, waiting = 0) {
    const known = new Set(current.map(image => image.id));
    const shownSlots = [...slots, ...list.filter(image => !known.has(image.id)).map(image => ({ image }))]
      .filter(slot => !('image' in slot) || list.some(image => image.id === slot.image.id));
    const total = shownSlots.filter(slot => 'image' in slot).length;
    let position = 0;
    const shown = shownSlots.map(slot => {
      if ('undo' in slot) {
        return `<button type="button" class="image-tile image-tile-undo" data-undo-image="${e(slot.undo.image.id)}"
          aria-label="${t.undoRemoveImage}">${t.undo}</button>`;
      }
      const { image } = slot;
      position++;
      return `<div class="image-tile-frame"><button type="button" class="image-tile"
      data-image-id="${e(image.id)}" aria-haspopup="dialog" aria-label="${e(p.openImage(position, total))}"><img
      data-image="${e(image.id)}" alt="" draggable="false" loading="lazy" decoding="async"></button><button type="button" class="image-tile-remove"
      data-remove-image="${e(image.id)}" aria-label="${e(p.removeImage(position, total))}">${icon('close')}</button></div>`;
    });
    tiles.innerHTML = shown.join('') + '<span class="image-tile is-preparing" aria-hidden="true"></span>'.repeat(waiting);
    tiles.toggleAttribute('aria-busy', Boolean(waiting));
    tiles.hidden = !shown.length && !waiting;
    addButton.hidden = list.length + waiting >= MAX_IMAGES_PER_ITEM;
  }

  // Where each tile, picture or Undo, sits now, by what it shows.
  const tileKey = (/** @type {Element} */ el) => el.querySelector('[data-image-id]')?.getAttribute('data-image-id')
    ?? (el.getAttribute('data-undo-image') !== null ? `undo:${el.getAttribute('data-undo-image')}` : null);
  function tilePlaces() {
    const places = new Map();
    for (const el of tiles.children) {
      const key = tileKey(el);
      if (key) places.set(key, el.getBoundingClientRect());
    }
    return places;
  }
  // Moves each tile from where it sat to its new place, rather than letting it jump there.
  function slideFrom(/** @type {Map<string, DOMRect>} */ places) {
    for (const el of tiles.children) {
      const was = places.get(tileKey(el) ?? '');
      if (!was) continue;
      const now = el.getBoundingClientRect();
      const dx = was.left - now.left, dy = was.top - now.top;
      if (!dx && !dy) continue;
      el.animate([{ translate: `${dx}px ${dy}px` }, { translate: '0 0' }], { duration: 220, easing: ease });
    }
  }

  // Keeps the tiles in step with a new list of pictures: Undos stay where they are, pictures gone are dropped, new ones
  // go at the end.
  /** @param {import('./core.js').ImageRef[]} next */
  function set(next) {
    if (!change(next)) return false;
    const ids = new Set(next.map(image => image.id));
    slots = slots.filter(slot => 'undo' in slot || ids.has(slot.image.id));
    const have = new Set(slots.flatMap(slot => 'image' in slot ? [slot.image.id] : []));
    slots.push(...next.filter(image => !have.has(image.id)).map(image => ({ image })));
    const queue = [...next];
    slots = slots.map(slot => 'image' in slot ? { image: /** @type {import('./core.js').ImageRef} */ (queue.shift()) } : slot);
    current = next;
    render();
    return true;
  }

  // Removes a picture at once, leaving Undo in its place for a few seconds.
  /** @param {import('./core.js').ImageRef} image */
  function remove(image) {
    const index = slots.findIndex(slot => 'image' in slot && slot.image.id === image.id);
    const next = current.filter(item => item.id !== image.id);
    if (index < 0 || !change(next)) return false;
    playSound('delete');
    /** @type {Removed} */
    const removed = { image };
    slots[index] = { undo: removed };
    current = next;
    removed.timer = setTimeout(async () => {
      // The Undo fades and shrinks away, then the tiles after it slide into the space it leaves.
      const tile = /** @type {HTMLElement | null} */ (tiles.querySelector(`[data-undo-image="${CSS.escape(image.id)}"]`));
      const motion = !prefersReducedMotion();
      if (tile && motion) {
        await tile.animate([{ opacity: 1, scale: 1 }, { opacity: 0, scale: 0.85 }],
          { duration: 160, easing: 'ease-in', fill: 'forwards' }).finished.catch(() => {});
      }
      if (signal.aborted || !slots.some(slot => 'undo' in slot && slot.undo === removed)) return;
      const hadFocus = tiles.contains(document.activeElement);
      const before = motion ? tilePlaces() : null;
      slots = slots.filter(slot => !('undo' in slot) || slot.undo !== removed);
      render();
      if (before) slideFrom(before);
      if (hadFocus && !tiles.contains(document.activeElement)) {
        (addButton.hidden ? tiles.querySelector('button') : addButton)?.focus({ preventScroll: true });
      }
    }, UNDO_REMOVE_MS);
    render();
    return true;
  }

  /** @param {string} imageId */
  function restore(imageId) {
    const index = slots.findIndex(slot => 'undo' in slot && slot.undo.image.id === imageId);
    if (index < 0) return;
    const { undo } = /** @type {{ undo: Removed }} */ (slots[index]);
    const trial = slots.map((slot, at) => at === index ? { image: undo.image } : slot);
    const next = trial.flatMap(slot => 'image' in slot ? [slot.image] : []);
    if (next.length > MAX_IMAGES_PER_ITEM || !change(next)) return;
    clearTimeout(undo.timer);
    slots = trial;
    current = next;
    render();
    playSound('image');
    /** @type {HTMLElement | null} */ (tiles.querySelector(`[data-image-id="${CSS.escape(undo.image.id)}"]`))?.focus({ preventScroll: true });
  }

  const add = createImageAddQueue({
    library,
    getImages: () => current,
    isActive: () => !signal.aborted,
    onWaiting: (list, waiting) => render(list, waiting),
    onError(nextError) {
      error.textContent = nextError;
      error.hidden = !nextError;
    },
    onBusyChange(busy) {
      addButton.disabled = busy;
    },
    onCommit(merged, appendable, names) {
      for (const item of appendable) {
        const name = names.get(item.id);
        if (name) fileNames.set(item.id, name);
      }
      render();
      if (!appendable.length) return true;
      const ok = set(merged);
      if (ok) playSound('image');
      return ok;
    },
  });

  // A tap on Add image while a field is being typed in leaves the focus there, so the phone's keyboard stays up.
  addButton.addEventListener('pointerdown', event => {
    if (typingField() && scope.contains(document.activeElement)) event.preventDefault();
  }, { signal });
  addButton.addEventListener('click', async () => add(await pickImages(addButton)), { signal });
  tiles.addEventListener('click', event => {
    const target = /** @type {HTMLElement} */ (event.target);
    const removeButton = /** @type {HTMLElement | null} */ (target.closest('[data-remove-image]'));
    if (removeButton) {
      const image = current.find(item => item.id === removeButton.dataset.removeImage);
      if (image && remove(image)) {
        /** @type {HTMLElement | null} */ (tiles.querySelector(`[data-undo-image="${CSS.escape(image.id)}"]`))?.focus({ preventScroll: true });
      }
      return;
    }
    const undo = /** @type {HTMLElement | null} */ (target.closest('[data-undo-image]'));
    if (undo) {
      restore(undo.dataset.undoImage ?? '');
      return;
    }
    const tile = /** @type {HTMLElement | null} */ (target.closest('.image-tile:not(.is-preparing)'));
    if (!tile) return;
    showImageViewer({
      library, images: current, index: current.findIndex(image => image.id === tile.dataset.imageId), returnTo: addButton,
      remove,
      replace: (image, edited) => {
        if (!current.some(item => item.id === image.id)) return false;
        const name = fileNames.get(image.id);
        if (name) fileNames.set(edited.id, name);
        return set(current.map(item => item.id === image.id ? edited : item));
      },
    });
  }, { signal });
  scope.addEventListener('paste', event => {
    const files = imageFiles(event.clipboardData);
    if (!files.length) return;
    if (event.target instanceof Element && event.target.closest('input, textarea, [contenteditable=""], [contenteditable="true"]')
        && event.clipboardData?.getData('text/plain')) return;
    event.preventDefault();
    void add(files);
  }, { signal });
  // Pictures dragged in from a file manager land here, wherever in the editor they are dropped.
  const surface = field.closest('dialog') === scope ? /** @type {Element} */ (scope.firstElementChild ?? scope) : field;
  scope.addEventListener('dragover', event => {
    if (!draggingFiles(event)) return;
    event.preventDefault();
    const full = current.length >= MAX_IMAGES_PER_ITEM;
    /** @type {DataTransfer} */ (event.dataTransfer).dropEffect = full ? 'none' : 'copy';
    markImageDrop(full ? null : surface);
  }, { signal });
  scope.addEventListener('drop', event => {
    if (!draggingFiles(event)) return;
    event.preventDefault();
    markImageDrop(null);
    const files = imageFiles(event.dataTransfer);
    if (files.length) void add(files);
    else {
      error.textContent = t.imageUnreadable;
      error.hidden = false;
    }
  }, { signal });
  signal.addEventListener('abort', () => {
    markImageDrop(null);
  });
  render();
  return { images: () => current, nameOf: (/** @type {string} */ id) => fileNames.get(id) ?? '', add };
}
