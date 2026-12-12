// On phones the manager is a screen of its own, filling the viewport, as Settings is.
export function createCategoryDialogPosition(manager, editor, isCompact, isFullScreen) {
  let layoutWidth;
  let areaHeight;
  let lastKeyboardViewport;

  function place(dialog, height, top) {
    dialog.style.setProperty('--category-dialog-top', `${top}px`);
    dialog.style.setProperty('--category-dialog-height', `${height}px`);
  }

  // The name editor keeps above the keyboard; the manager under it has the whole screen, so more categories show
  // before it scrolls.
  function position(height, top) {
    areaHeight = height;
    place(editor, height, top);
  }

  function prepareViewport() {
    layoutWidth = document.documentElement.clientWidth;
    const viewport = window.visualViewport;
    const height = viewport?.height ?? window.innerHeight;
    // Reserve space for the keyboard until its height is known at this width.
    const reservedHeight = lastKeyboardViewport?.width === layoutWidth
      ? lastKeyboardViewport.height : Math.max(192, height * .56);
    const top = viewport?.offsetTop ?? 0;
    position(Math.min(height, reservedHeight), top);
    return { height, top };
  }

  function prepare() {
    const compact = isCompact();
    manager.toggleAttribute('data-category-positioned', compact);
    manager.toggleAttribute('data-full-screen', compact && isFullScreen());
    if (!compact) return;
    const { height, top } = prepareViewport();
    place(manager, height, top);
    document.body?.style.setProperty('--category-manager-height', `${height}px`);
  }

  function prepareEditor() {
    if (!isCompact()) return;
    const width = document.documentElement.clientWidth;
    if (manager.classList.contains('account-panel-dialog')) {
      if (width !== layoutWidth || areaHeight === undefined) prepareViewport();
    } else if (!manager.open || width !== layoutWidth) prepare();
    const viewport = window.visualViewport;
    const initialHeight = viewport?.height;
    const initialScale = viewport?.scale;
    const initialTop = viewport?.offsetTop;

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

    function afterKeyboardCloses(callback) {
      const nativeKeyboardOpen = () => document.documentElement.hasAttribute('data-native-keyboard-open');
      const viewportInset = () => viewport && viewport.scale === initialScale ? initialHeight - viewport.height : 0;
      const viewportPan = () => viewport && viewport.scale === initialScale ? Math.abs(viewport.offsetTop - initialTop) : 0;
      if (!nativeKeyboardOpen() && viewportInset() <= 64 && viewportPan() <= 2) {
        callback();
        return;
      }

      const events = new AbortController();
      const { signal } = events;
      const reveal = () => {
        events.abort();
        callback();
      };
      // Restore the action even if an interrupted viewport transition never reports its final size.
      let settleTimer = setTimeout(reveal, 600);
      function check() {
        clearTimeout(settleTimer);
        const restored = !nativeKeyboardOpen() && viewportInset() <= 2 && viewportPan() <= 2;
        settleTimer = setTimeout(reveal, restored ? 80 : 600);
      }

      viewport?.addEventListener('resize', check, { signal });
      viewport?.addEventListener('scroll', check, { signal });
      document.addEventListener('noticas-keyboardchange', check, { signal });
    }
    return { track, afterKeyboardCloses };
  }

  window.addEventListener('resize', () => {
    if (manager.open && !manager.classList.contains('account-panel-dialog')
        && layoutWidth !== document.documentElement.clientWidth) prepare();
  });
  return { prepare, prepareEditor };
}
