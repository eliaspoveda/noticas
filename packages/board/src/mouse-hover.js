// `mouse-hover` on <html> gates every hover style, so touch taps never leave one stuck. While
// something is dragged, nothing under the pointer shows a hover state; `mouse-drag-hover` stands in
// for the few drop targets that should still follow a mouse.
//
// `menus-on-hover` hides a task's menu button until its row is hovered. With no touchscreen it is always on; with one,
// it follows the pointer last used, and a drag doesn't change it.
/** @type {MediaQueryList | null} */
let mouseOnly = null;
let mouse = false;
let dragging = false;

function sync() {
  const root = document.documentElement;
  root.classList.toggle('mouse-hover', mouse && !dragging);
  root.classList.toggle('mouse-drag-hover', mouse && dragging);
  root.classList.toggle('menus-on-hover', mouse || Boolean(mouseOnly?.matches));
}

export function watchPointerTypes() {
  mouseOnly = matchMedia('(hover:hover) and (not (any-pointer:coarse))');
  mouseOnly.addEventListener('change', sync);
  sync();
}

/** @param {boolean} isMouse */
export function setMousePointer(isMouse) {
  if (mouse === isMouse) return;
  mouse = isMouse;
  sync();
}

/** @param {boolean} paused */
export function pauseMouseHover(paused) {
  if (dragging === paused) return;
  dragging = paused;
  sync();
}
