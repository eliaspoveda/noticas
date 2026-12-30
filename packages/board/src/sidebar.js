// On screens wider than a phone the categories, search and settings sit in a sidebar, which collapses to the category
// icons, as on the phone's bar, to give the lists more room. The choice is kept per device, like the list width: a wide
// monitor has room for the names, a laptop may not.
const key = 'noticas.sidebar.v1';

/** @type {string | null} */
let session = null;

export function sidebarCollapsed() {
  let value = session;
  try { value = window.localStorage.getItem(key) ?? session; } catch { /* Use this session's choice. */ }
  return value === 'collapsed';
}

export function applySidebar(collapsed = sidebarCollapsed()) {
  if (collapsed) document.documentElement.dataset.sidebar = 'collapsed';
  else delete document.documentElement.dataset.sidebar;
}

/**
 * Collapses or expands the sidebar and keeps the choice.
 * @param {boolean} collapsed
 */
export function setSidebarCollapsed(collapsed) {
  session = collapsed ? 'collapsed' : 'expanded';
  applySidebar(collapsed);
  try { window.localStorage.setItem(key, session); } catch { /* Kept for this session only. */ }
}

// Its edge can be dragged to fit the names, from 140px for short ones (New category itself is cut short below about
// 165px, as long names are) to 320px for long ones; dragged on past the narrowest, it collapses (sidebar-resize.js).
// The width is kept per device too, and a window too narrow for it shows the sidebar at a third of its width, as
// styles.css does, so the lists keep most of the room. `collapsed` is styles.css's --sidebar-collapsed-width.
const widthKey = 'noticas.sidebar-width.v1';
export const sidebarWidths = Object.freeze({ min: 140, max: 320, standard: 170, collapsed: 60 });

/** @type {string | null} */
let sessionWidth = null;

/** @param {number} width */
const clampSidebarWidth = width => Math.round(Math.min(sidebarWidths.max, Math.max(sidebarWidths.min, width)));

/**
 * The widest the sidebar shows in a window `windowWidth` wide.
 * @param {number} windowWidth
 */
export const widestSidebar = windowWidth => Math.max(sidebarWidths.min, Math.min(sidebarWidths.max, Math.floor(windowWidth / 3)));

/** The chosen width, which the window may narrow. */
export function sidebarWidth() {
  let value = sessionWidth;
  try { value = window.localStorage.getItem(widthKey) ?? sessionWidth; } catch { /* Use this session's choice. */ }
  const width = value === null || value === '' ? NaN : Number(value);
  return Number.isFinite(width) ? clampSidebarWidth(width) : sidebarWidths.standard;
}

export function applySidebarWidth(width = sidebarWidth()) {
  const { style } = document.documentElement;
  if (width === sidebarWidths.standard) style.removeProperty('--sidebar-chosen-width');
  else style.setProperty('--sidebar-chosen-width', `${width}px`);
}

/**
 * Shows the sidebar `width` wide; `keep` also saves it for this device. Returns the width it took.
 * @param {number} width
 * @param {{ keep?: boolean }} [options]
 */
export function setSidebarWidth(width, { keep = true } = {}) {
  const clamped = clampSidebarWidth(width);
  applySidebarWidth(clamped);
  if (!keep) return clamped;
  sessionWidth = String(clamped);
  try {
    if (clamped === sidebarWidths.standard) window.localStorage.removeItem(widthKey);
    else window.localStorage.setItem(widthKey, sessionWidth);
  } catch { /* Kept for this session only. */ }
  return clamped;
}
