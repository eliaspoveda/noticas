// `mouse-hover` on <html> gates every hover style, so touch taps never leave one stuck. While
// something is dragged, nothing under the pointer shows a hover state; `mouse-drag-hover` stands in
// for the few drop targets that should still follow a mouse.
let mouse = false;
let dragging = false;

function sync() {
  const root = document.documentElement;
  root.classList.toggle('mouse-hover', mouse && !dragging);
  root.classList.toggle('mouse-drag-hover', mouse && dragging);
}

export function setMousePointer(isMouse) {
  if (mouse === isMouse) return;
  mouse = isMouse;
  sync();
}

export function pauseMouseHover(paused) {
  if (dragging === paused) return;
  dragging = paused;
  sync();
}
