// How wide lists are on screens wider than a phone. Phones always show one full-width list, so the choice only applies above
// the 720px breakpoint in styles.css. It is kept per device, like the week start: a wide monitor suits wider lists, a laptop may not.
// v1 stored the old names, where 'wide' meant today's Normal, so its choices are left behind rather than misread.
const key = 'noticas.list-width.v2';
export const listWidthChoices = ['small', 'normal', 'wide'];

let session = null;

export function listWidthChoice() {
  let value = session;
  try { value = window.localStorage.getItem(key) ?? session; } catch { /* Use this session's choice. */ }
  return listWidthChoices.includes(value) ? value : 'normal';
}

export function applyListWidth(choice = listWidthChoice()) {
  if (choice === 'normal') delete document.documentElement.dataset.listWidth;
  else document.documentElement.dataset.listWidth = choice;
}

/** Applies and saves the choice, and reports whether it was stored beyond this session. */
export function selectListWidth(choice) {
  session = choice;
  applyListWidth(choice);
  try {
    window.localStorage.setItem(key, choice);
    return true;
  } catch {
    return false;
  }
}
