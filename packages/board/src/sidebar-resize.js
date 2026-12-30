// The desktop sidebar's edge is a handle: dragging it sets the sidebar's width, double-clicking it puts back the
// standard width, and with the keyboard it is a separator that the arrow keys move. Dragged on past the narrowest
// width, the sidebar collapses, and dragged back out, open or collapsed, it opens again, so one drag can do either.
// The page is rebuilt while the workspace changes, the handle with it, so its events are caught on the document and
// a drag follows the pointer on the window rather than on the handle.
import { applySidebarWidth, setSidebarWidth, sidebarCollapsed, sidebarWidth, sidebarWidths, widestSidebar } from './sidebar.js';

const handleSelector = '.sidebar-resize';
const keyStep = 10;
const pageStep = 40;
// Halfway between the collapsed width and the narrowest open one: past it the sidebar snaps to the nearer of the two.
const collapseBelow = (sidebarWidths.collapsed + sidebarWidths.min) / 2;

/** The width the sidebar shows open, which a narrow window may hold below the chosen one. */
export const shownSidebarWidth = (windowWidth = window.innerWidth) => Math.min(sidebarWidth(), widestSidebar(windowWidth));

/**
 * Where a drag that would put the edge `edge` pixels from the window's side leaves the sidebar.
 * @param {number} edge
 * @param {number} widest
 */
export function draggedSidebar(edge, widest) {
  if (edge < collapseBelow) return { collapsed: true };
  return { collapsed: false, width: Math.round(Math.min(widest, Math.max(sidebarWidths.min, edge))) };
}

/**
 * Where a key on the handle leaves the sidebar, or null for a key it leaves alone. Narrowing it at its narrowest
 * collapses it, and widening it collapsed opens it at its chosen width.
 * @param {string} key
 * @param {{ width: number, collapsed: boolean, widest: number, rtl?: boolean, shift?: boolean }} state
 */
export function keyedSidebar(key, { width, collapsed, widest, rtl = false, shift = false }) {
  const wider = key === (rtl ? 'ArrowLeft' : 'ArrowRight') || key === 'ArrowUp';
  const narrower = key === (rtl ? 'ArrowRight' : 'ArrowLeft') || key === 'ArrowDown';
  const step = shift || key.startsWith('Page') ? pageStep : keyStep;
  if (collapsed) return wider || key === 'PageUp' || key === 'End' ? { collapsed: false, width } : null;
  if (wider || key === 'PageUp') return { collapsed: false, width: Math.min(widest, width + step) };
  if (narrower || key === 'PageDown') {
    return width <= sidebarWidths.min ? { collapsed: true } : { collapsed: false, width: Math.max(sidebarWidths.min, width - step) };
  }
  if (key === 'Home') return { collapsed: false, width: sidebarWidths.min };
  if (key === 'End') return { collapsed: false, width: widest };
  return null;
}

/** Brings the handle's value up to date with the width the sidebar shows. */
export function syncSidebarResize(root = document) {
  const handle = root.querySelector(handleSelector);
  if (!handle) return;
  const collapsed = sidebarCollapsed();
  handle.setAttribute('aria-valuenow', String(collapsed ? sidebarWidths.collapsed : shownSidebarWidth()));
  handle.setAttribute('aria-valuemax', String(widestSidebar(window.innerWidth)));
}

/**
 * Listens for the handle on `document`. `onCollapse(collapsed)` collapses or opens the sidebar, as a double-click on
 * its empty space does; `onChange` runs after each width it takes.
 * @param {{ onCollapse: (collapsed: boolean) => void, onChange?: () => void }} options
 */
export function attachSidebarResize({ onCollapse, onChange = () => {} }) {
  /** @type {{ pointerId: number, x: number, rtl: boolean, widest: number, edge: number, collapsed: boolean, width: number, start: { collapsed: boolean, width: number, chosen: number } } | null} */
  let drag = null;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let snapTimer;
  const root = document.documentElement;
  /** @param {Element} handle */
  const rtl = handle => getComputedStyle(handle).direction === 'rtl';

  /**
   * @param {number} width
   * @param {boolean} keep
   */
  const show = (width, keep) => {
    setSidebarWidth(width, { keep });
    syncSidebarResize();
    onChange();
  };
  // Collapsing or opening mid-drag slides, as a double-click does, though the width follows the pointer the rest of the
  // time.
  /** @param {boolean} collapsed */
  const snap = collapsed => {
    root.classList.add('sidebar-snapping');
    const sidebar = document.querySelector('.sidebar');
    const duration = sidebar ? parseFloat(getComputedStyle(sidebar).transitionDuration) * 1000 || 0 : 0;
    clearTimeout(snapTimer);
    snapTimer = setTimeout(() => root.classList.remove('sidebar-snapping'), duration);
    onCollapse(collapsed);
  };
  /** @param {boolean} cancelled */
  const end = cancelled => {
    if (!drag) return;
    const { start, collapsed, width } = drag;
    drag = null;
    root.classList.remove('sidebar-resizing');
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', cancel);
    window.removeEventListener('keydown', escape, true);
    window.removeEventListener('blur', cancel);
    if (cancelled) {
      applySidebarWidth(start.chosen);
      if (collapsed !== start.collapsed) onCollapse(start.collapsed);
      syncSidebarResize();
      onChange();
    } else if (collapsed) {
      // Collapsed, it keeps the width it had, to open at again.
      applySidebarWidth(start.chosen);
    } else if (start.collapsed || width !== start.width) {
      // A drag that ends where it began changes nothing, so a double-click's two presses don't save the width twice.
      show(width, true);
    }
  };
  /** @param {PointerEvent} event */
  const move = event => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const moved = (event.clientX - drag.x) * (drag.rtl ? -1 : 1);
    const next = draggedSidebar(drag.edge + moved, drag.widest);
    if (next.collapsed !== drag.collapsed) {
      drag.collapsed = next.collapsed;
      if (!next.collapsed && next.width !== undefined) {
        drag.width = next.width;
        setSidebarWidth(next.width, { keep: false });
      }
      snap(next.collapsed);
      onChange();
      return;
    }
    if (next.collapsed || next.width === undefined || next.width === drag.width) return;
    drag.width = next.width;
    show(next.width, false);
  };
  /** @param {PointerEvent} event */
  const up = event => { if (drag && event.pointerId === drag.pointerId) end(false); };
  const cancel = () => end(true);
  /** @param {KeyboardEvent} event */
  const escape = event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    end(true);
  };

  document.addEventListener('pointerdown', event => {
    const handle = /** @type {HTMLElement | null} */ (/** @type {Element | null} */ (event.target)?.closest?.(handleSelector) ?? null);
    if (!handle || event.button !== 0 || drag) return;
    event.preventDefault();
    handle.focus({ preventScroll: true });
    const collapsed = sidebarCollapsed();
    const width = shownSidebarWidth();
    drag = {
      pointerId: event.pointerId, x: event.clientX, rtl: rtl(handle), widest: widestSidebar(window.innerWidth),
      edge: collapsed ? sidebarWidths.collapsed : width, collapsed, width,
      start: { collapsed, width, chosen: sidebarWidth() },
    };
    root.classList.add('sidebar-resizing');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', escape, true);
    window.addEventListener('blur', cancel);
  });
  // Double-clicking the edge puts back the standard width, opening the sidebar if it was collapsed.
  document.addEventListener('dblclick', event => {
    if (!/** @type {Element | null} */ (event.target)?.closest?.(handleSelector)) return;
    event.preventDefault();
    show(sidebarWidths.standard, true);
    if (sidebarCollapsed()) onCollapse(false);
  });
  document.addEventListener('keydown', event => {
    const handle = /** @type {HTMLElement | null} */ (/** @type {Element | null} */ (event.target)?.closest?.(handleSelector) ?? null);
    if (!handle || drag || event.altKey || event.ctrlKey || event.metaKey) return;
    const collapsed = sidebarCollapsed();
    const width = shownSidebarWidth();
    const next = keyedSidebar(event.key, {
      width, collapsed, widest: widestSidebar(window.innerWidth), rtl: rtl(handle), shift: event.shiftKey,
    });
    if (!next) return;
    event.preventDefault();
    if (next.collapsed !== collapsed) onCollapse(next.collapsed);
    else if (next.width !== undefined && next.width !== width) show(next.width, true);
  });
  window.addEventListener('resize', () => syncSidebarResize());
}
