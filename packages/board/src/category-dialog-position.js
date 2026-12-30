import { find } from './dom.js';

/**
 * On phones the manager is a screen of its own, filling the viewport, as Settings is.
 * @param {HTMLDialogElement} manager
 * @param {HTMLDialogElement} editor
 * @param {() => boolean} isCompact
 * @param {() => boolean} isFullScreen
 */
export function createCategoryDialogPosition(manager, editor, isCompact, isFullScreen) {
  /** @type {number | undefined} */
  let layoutWidth;
  /** @type {number | undefined} */
  let areaHeight;
  /** @type {{ width: number, height: number } | undefined} */
  let lastKeyboardViewport;

  /** @param {HTMLElement} dialog @param {number} height @param {number} top */
  function place(dialog, height, top) {
    dialog.style.setProperty('--category-dialog-top', `${top}px`);
    dialog.style.setProperty('--category-dialog-height', `${height}px`);
  }

  /**
   * The name editor keeps above the keyboard; the manager under it has the whole screen, so more categories show
   * before it scrolls.
   * @param {number} height
   * @param {number} top
   */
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
    const initialHeight = viewport?.height ?? window.innerHeight;
    const initialScale = viewport?.scale ?? 1;
    const initialTop = viewport?.offsetTop ?? 0;

    /** @param {HTMLElement} input */
    function track(input) {
      if (!viewport) return;
      const vp = viewport;
      const events = new AbortController();
      const { signal } = events;
      let shortestHeight = initialHeight;

      function update() {
        if (!editor.open || !input.isConnected) return;
        const { height, offsetTop, scale } = vp;
        if (initialHeight - height > 64 && height < shortestHeight
            && scale === initialScale && width === document.documentElement.clientWidth) {
          shortestHeight = height;
          lastKeyboardViewport = { width, height };
        }
        // Keep the starting position unless the keyboard or viewport pan would cover the dialog.
        const bounds = editor.getBoundingClientRect();
        if (bounds.top < offsetTop + 12 || bounds.bottom > offsetTop + height - 12) {
          position(Math.min(areaHeight ?? height, height), offsetTop);
        }
      }

      vp.addEventListener('resize', update, { signal });
      vp.addEventListener('scroll', update, { signal });
      editor.addEventListener('close', () => events.abort(), { signal, once: true });
      update();
    }

    /** @param {() => void} callback */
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

/**
 * In full-screen and Settings Manage categories, New category sits below the last category while everything fits,
 * and pins to the bottom as a floating button once the list would go off-screen.
 * @param {HTMLDialogElement} manager
 */
export function syncCategoryManagerActions(manager) {
  const fullHeight = manager.open
    && (manager.hasAttribute('data-full-screen') || manager.classList.contains('account-panel-dialog'));
  const panel = fullHeight ? find(manager, ':scope > .compact-dialog') : null;
  const body = panel?.querySelector(':scope > .compact-dialog-body');
  const actions = panel && find(panel, ':scope > .dialog-actions');
  const list = body?.querySelector('.managed-categories');
  if (!panel || !body || !actions || !list || !panel.clientHeight) {
    manager.removeAttribute('data-actions-floating');
    manager.style.removeProperty('--category-manager-floating-clearance');
    return false;
  }
  const heading = find(panel, ':scope > .compact-dialog-heading');
  const bodyStyle = getComputedStyle(body);
  const listStyle = getComputedStyle(list);
  const rowGap = parseFloat(bodyStyle.rowGap) || 0;
  let extraBodyHeight = (parseFloat(bodyStyle.paddingTop) || 0) + (parseFloat(bodyStyle.paddingBottom) || 0);
  for (const child of /** @type {Iterable<HTMLElement>} */ (body.children)) {
    if (child.classList.contains('category-manager-categories') || child.classList.contains('sr-only') || child.hidden) continue;
    const childHeight = child.offsetHeight;
    if (childHeight > 0) {
      const childStyle = getComputedStyle(child);
      extraBodyHeight += childHeight + (parseFloat(childStyle.marginTop) || 0) + (parseFloat(childStyle.marginBottom) || 0) + rowGap;
    }
  }
  const listContentHeight = Math.max(0, list.scrollHeight - (parseFloat(listStyle.paddingBottom) || 0));
  const actionsHeight = actions.offsetHeight;
  const needed = (heading?.offsetHeight ?? 0) + extraBodyHeight + listContentHeight + actionsHeight;
  const floating = needed > panel.clientHeight + 1;
  manager.toggleAttribute('data-actions-floating', floating);
  if (floating) manager.style.setProperty('--category-manager-floating-clearance', `${actionsHeight + 8}px`);
  else manager.style.removeProperty('--category-manager-floating-clearance');
  return floating;
}
