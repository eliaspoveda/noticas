// Editing a picture of a note or task: turning it, cropping it and drawing on it. A picture is never changed in
// place (see core's images.js): the edited copy becomes a new image that takes the old one's place, and the old file
// is cleared away once nothing refers to it.
import { copy as t, escapeHTML as e } from './text.js';
import { icon } from './icons.js';
import { confirmOver, pushHistoryOverlay } from './dialogs.js';

// The colours a pen draws in: red, yellow, green, blue, black and white, each easy to tell apart on a photo.
const PEN_COLORS = ['#e5322d', '#ffd60a', '#2fb84f', '#2f7cf6', '#111111', '#ffffff'];
const penNames = () => [t.penRed, t.penYellow, t.penGreen, t.penBlue, t.penBlack, t.penWhite];
// Steps the editor can go back. Each keeps a full copy of the picture, at most IMAGE_EDGE pixels a side.
const UNDO_STEPS = 12;
// A crop smaller than this, as a share of the picture's side, is too small to be meant.
const MIN_CROP = 0.05;

/** @type {((options?: { fromHistory?: boolean, popHistory?: boolean }) => void) | null} */
let cancelOpen = null;

/**
 * Cancels the picture editor if it is open, and says whether it was.
 * @param {{ fromHistory?: boolean, popHistory?: boolean }} [options]
 */
export function closeImageEditor(options) {
  if (!cancelOpen) return false;
  cancelOpen(options);
  return true;
}

/**
 * Opens the editor over whatever is showing. Resolves with the edited picture as a JPEG, or null when the person
 * cancels or changes nothing.
 * @param {{ url: string, returnTo?: HTMLElement | null }} options
 * @returns {Promise<Blob | null>}
 */
export function editImage({ url, returnTo = null }) {
  return new Promise(resolve => {
    const dialog = document.createElement('dialog');
    dialog.className = 'image-editor';
    dialog.setAttribute('aria-label', t.imageEditor);
    dialog.innerHTML = `
      <header>
        <button type="button" class="icon-button" data-editor="cancel" aria-label="${e(t.cancel)}">${icon('close')}</button>
        <span class="image-editor-title">${e(t.imageEditor)}</span>
        <button type="button" class="icon-button" data-editor="undo" aria-label="${e(t.undoImageEdit)}" data-tooltip="${e(t.undoImageEdit)}" disabled>${icon('undo')}</button>
        <button type="button" class="image-editor-save" data-editor="save" disabled>${e(t.saveImage)}</button>
      </header>
      <div class="image-editor-stage">
        <div class="image-editor-canvas" hidden>
          <canvas></canvas>
          <div class="image-editor-crop" hidden>
            <div class="image-editor-crop-box" data-crop="move" tabindex="0" role="group" aria-label="Move crop area">
              ${[['n', 'Crop top edge'], ['s', 'Crop bottom edge'], ['w', 'Crop left edge'], ['e', 'Crop right edge']]
                .map(([edge, label]) => `<span class="image-editor-crop-edge" data-crop="${edge}" tabindex="0" role="slider" aria-label="${label}"></span>`).join('')}
              ${[['nw', 'Crop top-left corner'], ['ne', 'Crop top-right corner'], ['sw', 'Crop bottom-left corner'], ['se', 'Crop bottom-right corner']]
                .map(([corner, label]) => `<span class="image-editor-crop-handle" data-crop="${corner}" tabindex="0" role="slider" aria-label="${label}"></span>`).join('')}
            </div>
          </div>
        </div>
      </div>
      <footer inert>
        <div class="image-editor-tools" role="toolbar" aria-label="${e(t.imageEditor)}">
          <button type="button" class="icon-button" data-editor="rotate" aria-label="${e(t.rotateImage)}" data-tooltip="${e(t.rotateImage)}">${icon('rotate')}</button>
          <button type="button" class="icon-button" data-tool="crop" aria-pressed="false" aria-label="${e(t.cropImage)}" data-tooltip="${e(t.cropImage)}">${icon('crop')}</button>
          <button type="button" class="icon-button" data-tool="draw" aria-pressed="true" aria-label="${e(t.drawOnImage)}" data-tooltip="${e(t.drawOnImage)}">${icon('edit')}</button>
          <div class="image-editor-color-picker">
            <button type="button" class="image-editor-color-trigger" data-editor="color-menu" aria-haspopup="true" aria-expanded="false"
              aria-label="${e(`${t.penColor}: ${penNames()[0]}`)}" data-tooltip="${e(t.penColor)}" style="--pen:${PEN_COLORS[0]}">
              <span class="image-editor-color-swatch" aria-hidden="true"></span>
              ${icon('chevron-down')}
            </button>
            <div class="image-editor-colors" role="radiogroup" aria-label="${e(t.penColor)}" hidden>
              ${PEN_COLORS.map((color, index) => `<button type="button" role="radio" class="image-editor-color" data-color="${color}"
                 aria-checked="${index === 0}" aria-label="${e(penNames()[index])}" style="--pen:${color}"></button>`).join('')}
            </div>
          </div>
          <button type="button" class="image-editor-save" data-editor="apply-crop" hidden disabled>${e(t.applyCrop)}</button>
        </div>
      </footer>`;
    const canvas = /** @type {HTMLCanvasElement} */ (dialog.querySelector('canvas'));
    const context = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'));
    const frame = /** @type {HTMLElement} */ (dialog.querySelector('.image-editor-canvas'));
    const cropLayer = /** @type {HTMLElement} */ (dialog.querySelector('.image-editor-crop'));
    const cropBox = /** @type {HTMLElement} */ (dialog.querySelector('.image-editor-crop-box'));
    const colorPicker = /** @type {HTMLElement} */ (dialog.querySelector('.image-editor-color-picker'));
    const colorTrigger = /** @type {HTMLButtonElement} */ (dialog.querySelector('.image-editor-color-trigger'));
    const colors = /** @type {HTMLElement} */ (dialog.querySelector('.image-editor-colors'));
    const undoButton = /** @type {HTMLButtonElement} */ (dialog.querySelector('[data-editor="undo"]'));
    const saveButton = /** @type {HTMLButtonElement} */ (dialog.querySelector('[data-editor="save"]'));
    const applyCropButton = /** @type {HTMLButtonElement} */ (dialog.querySelector('[data-editor="apply-crop"]'));

    /** Copies of the picture before each change, the latest last. @type {HTMLCanvasElement[]} */
    const history = [];
    let tool = /** @type {'draw' | 'crop'} */ ('draw');
    let color = PEN_COLORS[0];
    // The crop, as shares of the picture's width and height.
    let crop = { x: 0, y: 0, w: 1, h: 1 };
    let finished = false;
    // Nothing can be changed until the picture has been drawn, or a blank canvas would be saved in its place.
    let ready = false;

    const snapshot = () => {
      const copy = document.createElement('canvas');
      copy.width = canvas.width;
      copy.height = canvas.height;
      /** @type {CanvasRenderingContext2D} */ (copy.getContext('2d')).drawImage(canvas, 0, 0);
      return copy;
    };
    let historyEvicted = false;
    const remember = () => {
      history.push(snapshot());
      if (history.length > UNDO_STEPS) {
        history.shift();
        historyEvicted = true;
      }
      changed();
    };
    function changed() {
      undoButton.disabled = !history.length;
      saveButton.disabled = !history.length && !historyEvicted;
    }
    function replaceWith(/** @type {HTMLCanvasElement} */ source) {
      canvas.width = source.width;
      canvas.height = source.height;
      context.drawImage(source, 0, 0);
      fit();
    }

    // The canvas keeps the picture's own pixels and is drawn as large as the stage allows.
    function fit() {
      const stage = /** @type {HTMLElement} */ (frame.parentElement);
      const room = stage.getBoundingClientRect();
      const styles = getComputedStyle(stage);
      const width = Math.max(1, room.width - parseFloat(styles.paddingLeft) - parseFloat(styles.paddingRight));
      const height = Math.max(1, room.height - parseFloat(styles.paddingTop) - parseFloat(styles.paddingBottom));
      const scale = Math.min(width / canvas.width, height / canvas.height);
      frame.style.width = `${Math.floor(canvas.width * scale)}px`;
      frame.style.height = `${Math.floor(canvas.height * scale)}px`;
    }

    function showCrop() {
      cropBox.style.left = `${crop.x * 100}%`;
      cropBox.style.top = `${crop.y * 100}%`;
      cropBox.style.width = `${crop.w * 100}%`;
      cropBox.style.height = `${crop.h * 100}%`;
      applyCropButton.disabled = !cropped();
    }
    const cropped = () => crop.x > 0.001 || crop.y > 0.001 || crop.w < 0.999 || crop.h < 0.999;
    // Cuts the picture to the crop, as leaving the crop tool or saving does.
    function applyCrop() {
      if (!cropped()) return;
      remember();
      const before = history[history.length - 1];
      const x = Math.round(crop.x * before.width), y = Math.round(crop.y * before.height);
      const width = Math.max(1, Math.round(crop.w * before.width)), height = Math.max(1, Math.round(crop.h * before.height));
      canvas.width = width;
      canvas.height = height;
      context.drawImage(before, x, y, width, height, 0, 0, width, height);
      crop = { x: 0, y: 0, w: 1, h: 1 };
      showCrop();
      fit();
    }

    function setColorMenuOpen(/** @type {boolean} */ open) {
      colors.hidden = !open;
      colorTrigger.setAttribute('aria-expanded', String(open));
    }

    function choose(/** @type {'draw' | 'crop'} */ next) {
      if (tool === 'crop' && next !== 'crop') applyCrop();
      setColorMenuOpen(false);
      tool = next;
      for (const button of dialog.querySelectorAll('[data-tool]')) button.setAttribute('aria-pressed', String(button.getAttribute('data-tool') === tool));
      cropLayer.hidden = tool !== 'crop';
      colorPicker.hidden = tool !== 'draw';
      // While cropping, the pen's colour gives way to a button that cuts the picture and goes back to drawing.
      applyCropButton.hidden = tool !== 'crop';
      frame.classList.toggle('is-drawing', tool === 'draw');
      // Cropping starts from the whole picture, so the box can be dragged in from any side.
      if (tool === 'crop') showCrop();
    }

    function rotate() {
      if (!ready) return;
      if (tool === 'crop') applyCrop();
      remember();
      const before = history[history.length - 1];
      canvas.width = before.height;
      canvas.height = before.width;
      context.save();
      context.translate(0, canvas.height);
      context.rotate(-Math.PI / 2);
      context.drawImage(before, 0, 0);
      context.restore();
      fit();
    }

    function undo() {
      const before = history.pop();
      if (!before) return;
      crop = { x: 0, y: 0, w: 1, h: 1 };
      showCrop();
      replaceWith(before);
      changed();
    }

    /** @type {((options?: { fromHistory?: boolean, popHistory?: boolean }) => void) | null} */
    let releaseHistory = null;

    function finish(/** @type {Blob | null} */ result, { fromHistory = false, popHistory = true } = {}) {
      if (finished) return;
      finished = true;
      cancelOpen = null;
      resizes.disconnect();
      dialog.close();
      dialog.remove();
      releaseHistory?.({ fromHistory, popHistory });
      if (returnTo?.isConnected) returnTo.focus({ preventScroll: true });
      resolve(result);
    }

    async function save() {
      if (!ready) return;
      if (tool === 'crop') applyCrop();
      if (!history.length && !historyEvicted) {
        finish(null);
        return;
      }
      saveButton.disabled = true;
      saveButton.textContent = t.imageSaving;
      const blob = await new Promise(done => canvas.toBlob(done, 'image/jpeg', 0.92));
      finish(blob);
    }

    const hasChanges = () => Boolean(history.length || historyEvicted
      || (tool === 'crop' && (crop.x > 0.001 || crop.y > 0.001 || crop.w < 0.999 || crop.h < 0.999)));

    function requestCancel() {
      if (!hasChanges()) { finish(null); return; }
      confirmOver(dialog, {
        id: 'image-editor-discard',
        title: t.discardTitle,
        body: t.discardBody,
        cancelLabel: t.keepEditing,
        confirmLabel: t.discard,
        onConfirm: () => finish(null),
      });
    }

    // Where a pointer is on the picture, in its own pixels and as shares of its sides.
    const point = (/** @type {PointerEvent} */ event) => {
      const rect = canvas.getBoundingClientRect();
      const u = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
      const v = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
      return { u, v, x: u * canvas.width, y: v * canvas.height };
    };

    // Drawing: a line follows the pointer, as thick as a felt pen on the picture whatever its size.
    canvas.addEventListener('pointerdown', event => {
      if (!ready || tool !== 'draw' || event.button > 0) return;
      if (!colors.hidden) setColorMenuOpen(false);
      event.preventDefault();
      canvas.setPointerCapture(event.pointerId);
      remember();
      let last = point(event);
      context.strokeStyle = color;
      context.fillStyle = color;
      context.lineCap = 'round';
      context.lineJoin = 'round';
      context.lineWidth = Math.max(2, Math.round(Math.max(canvas.width, canvas.height) / 160));
      context.beginPath();
      context.arc(last.x, last.y, context.lineWidth / 2, 0, Math.PI * 2);
      context.fill();
      const move = (/** @type {PointerEvent} */ moved) => {
        if (moved.pointerId !== event.pointerId) return;
        for (const step of moved.getCoalescedEvents?.() ?? [moved]) {
          const next = point(step);
          context.beginPath();
          context.moveTo(last.x, last.y);
          context.lineTo(next.x, next.y);
          context.stroke();
          last = next;
        }
      };
      const end = (/** @type {PointerEvent} */ ended) => {
        if (ended.pointerId !== event.pointerId) return;
        canvas.removeEventListener('pointermove', move);
        canvas.removeEventListener('pointerup', end);
        canvas.removeEventListener('pointercancel', end);
      };
      canvas.addEventListener('pointermove', move);
      canvas.addEventListener('pointerup', end);
      canvas.addEventListener('pointercancel', end);
    });

    /**
     * @param {{ x: number, y: number, w: number, h: number }} from
     * @param {string} part
     * @param {number} du
     * @param {number} dv
     */
    function adjustCrop(from, part, du, dv) {
      if (part === 'move') {
        crop = { ...from, x: Math.max(0, Math.min(1 - from.w, from.x + du)), y: Math.max(0, Math.min(1 - from.h, from.y + dv)) };
      } else {
        let left = from.x, top = from.y, right = from.x + from.w, bottom = from.y + from.h;
        if (part.includes('w')) left = Math.max(0, Math.min(right - MIN_CROP, left + du));
        if (part.includes('e')) right = Math.min(1, Math.max(left + MIN_CROP, right + du));
        if (part.includes('n')) top = Math.max(0, Math.min(bottom - MIN_CROP, top + dv));
        if (part.includes('s')) bottom = Math.min(1, Math.max(top + MIN_CROP, bottom + dv));
        crop = { x: left, y: top, w: right - left, h: bottom - top };
      }
      showCrop();
      saveButton.disabled = !history.length && !historyEvicted && !cropped();
    }

    // Cropping: the box moves when dragged from inside and is resized from its edges or corners.
    cropLayer.addEventListener('pointerdown', event => {
      const part = /** @type {HTMLElement | null} */ (/** @type {HTMLElement} */ (event.target).closest('[data-crop]'))?.dataset.crop;
      if (!part || event.button > 0) return;
      event.preventDefault();
      cropLayer.setPointerCapture(event.pointerId);
      const start = point(event);
      const from = { ...crop };
      const move = (/** @type {PointerEvent} */ moved) => {
        if (moved.pointerId !== event.pointerId) return;
        const now = point(moved);
        adjustCrop(from, part, now.u - start.u, now.v - start.v);
      };
      const end = (/** @type {PointerEvent} */ ended) => {
        if (ended.pointerId !== event.pointerId) return;
        cropLayer.removeEventListener('pointermove', move);
        cropLayer.removeEventListener('pointerup', end);
        cropLayer.removeEventListener('pointercancel', end);
      };
      cropLayer.addEventListener('pointermove', move);
      cropLayer.addEventListener('pointerup', end);
      cropLayer.addEventListener('pointercancel', end);
    });
    cropLayer.addEventListener('keydown', event => {
      const part = /** @type {HTMLElement | null} */ (/** @type {HTMLElement} */ (event.target).closest('[data-crop]'))?.dataset.crop;
      if (!part) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        choose('draw');
        return;
      }
      const step = event.shiftKey ? 0.1 : 0.02;
      const du = event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0;
      const dv = event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0;
      if (!du && !dv) return;
      event.preventDefault();
      adjustCrop({ ...crop }, part, du, dv);
    });

    dialog.addEventListener('click', event => {
      const target = /** @type {HTMLElement} */ (event.target);
      if (target.closest('[data-editor="color-menu"]')) {
        setColorMenuOpen(Boolean(colors.hidden));
        return;
      }
      const swatch = /** @type {HTMLElement | null} */ (target.closest('[data-color]'));
      if (swatch) {
        color = swatch.dataset.color ?? color;
        colorTrigger.style.setProperty('--pen', color);
        colorTrigger.setAttribute('aria-label', `${t.penColor}: ${swatch.getAttribute('aria-label') ?? ''}`);
        for (const button of colors.children) button.setAttribute('aria-checked', String(button === swatch));
        setColorMenuOpen(false);
        return;
      }
      if (!colors.hidden && !target.closest('.image-editor-color-picker')) setColorMenuOpen(false);
      const toolButton = /** @type {HTMLElement | null} */ (target.closest('[data-tool]'));
      if (toolButton) {
        choose(toolButton.dataset.tool === 'crop' ? 'crop' : 'draw');
        return;
      }
      const action = /** @type {HTMLElement | null} */ (target.closest('[data-editor]'))?.dataset.editor;
      if (action === 'cancel') requestCancel();
      else if (action === 'undo') undo();
      else if (action === 'rotate') rotate();
      else if (action === 'apply-crop') choose('draw');
      else if (action === 'save') void save();
    });
    dialog.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !colors.hidden) {
        event.preventDefault();
        setColorMenuOpen(false);
        colorTrigger.focus({ preventScroll: true });
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        undo();
      }
    });
    dialog.addEventListener('cancel', event => {
      event.preventDefault();
      if (!colors.hidden) {
        setColorMenuOpen(false);
        colorTrigger.focus({ preventScroll: true });
        return;
      }
      requestCancel();
    });
    const resizes = new ResizeObserver(fit);

    const picture = new Image();
    picture.onload = () => {
      canvas.width = picture.naturalWidth;
      canvas.height = picture.naturalHeight;
      context.drawImage(picture, 0, 0);
      fit();
      ready = true;
      dialog.querySelector('footer')?.removeAttribute('inert');
      frame.hidden = false;
      /** @type {HTMLElement} */ (dialog.querySelector('[data-tool="draw"]')).focus({ preventScroll: true });
    };
    picture.onerror = () => finish(null);
    picture.src = url;
    closeImageEditor({ popHistory: false });
    cancelOpen = options => finish(null, options);
    releaseHistory = pushHistoryOverlay('noticasImageEditor', () => finish(null, { fromHistory: true }));
    document.body.append(dialog);
    dialog.showModal();
    resizes.observe(/** @type {HTMLElement} */ (frame.parentElement));
    choose('draw');
  });
}
