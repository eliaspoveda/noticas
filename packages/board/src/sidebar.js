// On screens wider than a phone the categories, search and settings sit in a sidebar, which collapses to the category
// icons, as on the phone's bar, to give the lists more room. The choice is kept per device, like the list width: a wide
// monitor has room for the names, a laptop may not.
const key = 'noticas.sidebar.v1';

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

/** Collapses or expands the sidebar and keeps the choice. */
export function setSidebarCollapsed(collapsed) {
  session = collapsed ? 'collapsed' : 'expanded';
  applySidebar(collapsed);
  try { window.localStorage.setItem(key, session); } catch { /* Kept for this session only. */ }
}
