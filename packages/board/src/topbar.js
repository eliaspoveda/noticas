// Whether the desktop top bar is hidden on this device. Phones and Android always keep their top bar, so the choice
// applies only above the phone layout breakpoint in styles.css (platform.js phoneLayout).
const key = 'noticas.topbar.v1';

/** @type {string | null} */
let session = null;

export function topbarHidden() {
  let value = session;
  try { value = window.localStorage.getItem(key) ?? session; } catch { /* Use this session's choice. */ }
  return value === 'hidden';
}

export function applyTopbar(hidden = topbarHidden()) {
  if (hidden) document.documentElement.dataset.topbar = 'hidden';
  else delete document.documentElement.dataset.topbar;
}

/**
 * Shows or hides the desktop top bar, persists the choice for this device, and reports whether it was saved.
 * @param {boolean} hidden
 */
export function setTopbarHidden(hidden) {
  session = hidden ? 'hidden' : 'shown';
  applyTopbar(hidden);
  try {
    if (hidden) window.localStorage.setItem(key, 'hidden');
    else window.localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}
