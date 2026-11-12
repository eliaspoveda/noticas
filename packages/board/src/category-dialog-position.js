export function createCategoryDialogPosition(manager, editor, isCompact) {
  let layoutWidth;
  let areaHeight;
  let lastKeyboardViewport;

  function position(height, top) {
    areaHeight = height;
    for (const dialog of [manager, editor]) {
      dialog.style.setProperty('--category-dialog-top', `${top}px`);
      dialog.style.setProperty('--category-dialog-height', `${height}px`);
    }
  }

  function prepare() {
    const compact = isCompact();
    manager.toggleAttribute('data-category-positioned', compact);
    if (!compact) return;
    layoutWidth = document.documentElement.clientWidth;
    const viewport = window.visualViewport;
    const height = viewport?.height ?? window.innerHeight;
    // Reserve space for the keyboard until its height is known at this width.
    const reservedHeight = lastKeyboardViewport?.width === layoutWidth
      ? lastKeyboardViewport.height : Math.max(192, height * .56);
    position(Math.min(height, reservedHeight), viewport?.offsetTop ?? 0);
  }

  function prepareEditor() {
    if (!isCompact()) return;
    const width = document.documentElement.clientWidth;
    if (!manager.open || width !== layoutWidth) prepare();
    const viewport = window.visualViewport;
    const initialHeight = viewport?.height;

    return input => {
      const events = new AbortController();
      const { signal } = events;
      // A hardware or floating keyboard can leave the viewport at its original size.
      let timer = setTimeout(reveal, viewport ? 500 : 0);
      const keyboardResized = () => initialHeight - viewport.height > 64;

      function stop() {
        clearTimeout(timer);
        events.abort();
      }
      function reveal() {
        stop();
        if (!editor.open || !input.isConnected) return;
        if (viewport) {
          if (keyboardResized() && width === document.documentElement.clientWidth) {
            lastKeyboardViewport = { width, height: viewport.height };
          }
          position(Math.min(areaHeight, viewport.height), viewport.offsetTop);
        }
        input.dataset.categoryNameEditor = 'ready';
      }
      function settle() {
        if (!keyboardResized()) return;
        clearTimeout(timer);
        timer = setTimeout(reveal, 80);
      }

      viewport?.addEventListener('resize', settle, { signal });
      viewport?.addEventListener('scroll', settle, { signal });
      editor.addEventListener('close', stop, { signal, once: true });
    };
  }

  window.addEventListener('resize', () => {
    if (manager.open && layoutWidth !== document.documentElement.clientWidth) prepare();
  });
  return { prepare, prepareEditor };
}
