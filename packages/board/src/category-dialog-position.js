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
    const initialScale = viewport?.scale;

    function track(input) {
      if (!viewport) return;
      const events = new AbortController();
      const { signal } = events;
      let shortestHeight = initialHeight;

      function update() {
        if (!editor.open || !input.isConnected) return;
        const { height, offsetTop, scale } = viewport;
        if (initialHeight - height > 64 && height < shortestHeight
            && scale === initialScale && width === document.documentElement.clientWidth) {
          shortestHeight = height;
          lastKeyboardViewport = { width, height };
        }
        // Keep the starting position unless the keyboard or viewport pan would cover the dialog.
        const bounds = editor.getBoundingClientRect();
        if (bounds.top < offsetTop + 12 || bounds.bottom > offsetTop + height - 12) {
          position(Math.min(areaHeight, height), offsetTop);
        }
      }

      viewport.addEventListener('resize', update, { signal });
      viewport.addEventListener('scroll', update, { signal });
      editor.addEventListener('close', () => events.abort(), { signal, once: true });
      update();
    }

    function hideUntilKeyboardCloses(board) {
      const nativeKeyboardOpen = () => document.documentElement.hasAttribute('data-native-keyboard-open');
      const viewportInset = () => viewport?.scale === initialScale ? initialHeight - viewport?.height : 0;
      if (!nativeKeyboardOpen() && !(viewportInset() > 64)) return;

      const events = new AbortController();
      const { signal } = events;
      let frame;
      const reveal = () => {
        events.abort();
        clearTimeout(timeout);
        cancelAnimationFrame(frame);
        board.removeAttribute('data-category-keyboard-closing');
      };
      // Restore the action even if an interrupted viewport transition never reports its final size.
      const timeout = setTimeout(reveal, 600);
      function check() {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
          if (!nativeKeyboardOpen() && !(viewportInset() > 2)) reveal();
        });
      }

      board.setAttribute('data-category-keyboard-closing', '');
      viewport?.addEventListener('resize', check, { signal });
      document.addEventListener('noticas-keyboardchange', check, { signal });
    }
    return { track, hideUntilKeyboardCloses };
  }

  window.addEventListener('resize', () => {
    if (manager.open && layoutWidth !== document.documentElement.clientWidth) prepare();
  });
  return { prepare, prepareEditor };
}
