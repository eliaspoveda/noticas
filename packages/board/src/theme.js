import { copy as t } from './text.js';

const key = 'noticas.theme.v1';
let system;
let storage;
let reveal;
let pendingSelection;

export function currentTheme() {
  return document.documentElement.dataset.theme || 'auto';
}

function isDark(theme) {
  return theme === 'dark' || (theme === 'auto' && system.matches);
}

export function themeAppearance() {
  const dark = isDark(currentTheme());
  const background = getComputedStyle(document.documentElement)
    .getPropertyValue(dark ? '--paper-dark' : '--paper-light').trim();
  return { dark, background };
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const { background } = themeAppearance();
  for (const meta of document.querySelectorAll('meta[name="theme-color"]')) meta.content = background;
  document.dispatchEvent(new Event('noticas-themechange'));
}

function restoreTheme() {
  let theme;
  try { theme = storage?.getItem(key); } catch { /* Fall back to the system setting. */ }
  applyTheme(Object.hasOwn(t.themes, theme) ? theme : 'auto');
}

export function selectTheme(theme, origin, onSave) {
  const apply = () => {
    if (pendingSelection !== apply) return;
    pendingSelection = null;
    applyTheme(theme);
    let saved = false;
    try {
      storage.setItem(key, theme);
      saved = true;
    } catch { /* Keep the selected theme for this session. */ }
    onSave(saved);
  };
  pendingSelection = apply;
  reveal?.skipTransition();
  if (isDark(theme) === isDark(currentTheme()) || !document.startViewTransition
      || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    apply();
    return;
  }

  const root = document.documentElement;
  const bounds = origin.getBoundingClientRect();
  const x = bounds.left + bounds.width / 2;
  const y = bounds.top + bounds.height / 2;
  // Half the side of the square that reaches the farthest edge.
  const radius = Math.max(x, innerWidth - x, y, innerHeight - y);
  root.style.setProperty('--theme-reveal-x', `${x}px`);
  root.style.setProperty('--theme-reveal-y', `${y}px`);
  root.style.setProperty('--theme-reveal-radius', `${radius}px`);
  root.classList.add('theme-revealing');
  const transition = document.startViewTransition(apply);
  reveal = transition;
  void transition.ready.catch(() => {});
  const finish = () => {
    if (reveal !== transition) return;
    reveal = null;
    root.classList.remove('theme-revealing');
    root.style.removeProperty('--theme-reveal-x');
    root.style.removeProperty('--theme-reveal-y');
    root.style.removeProperty('--theme-reveal-radius');
  };
  void transition.finished.then(finish, finish);
}

export function initializeTheme() {
  system = matchMedia('(prefers-color-scheme: dark)');
  try { storage = window.localStorage; } catch { /* The theme can still change for this session. */ }
  restoreTheme();
  system.addEventListener('change', () => {
    if (currentTheme() === 'auto') applyTheme('auto');
  });
  window.addEventListener('storage', event => {
    if (event.storageArea === storage && (event.key === key || event.key === null)) restoreTheme();
  });
}
