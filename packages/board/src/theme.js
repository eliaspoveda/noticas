import { copy as t } from './text.js';

const themeKey = 'noticas.theme.v1';
const paletteKey = 'noticas.palette.v1';
let system;
let storage;
let reveal;
let pendingSelection;
let pendingWanted;

export function currentTheme() {
  return document.documentElement.dataset.theme || 'auto';
}

export function currentPalette() {
  return document.documentElement.dataset.palette || 'tokyo-night';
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

function applyAppearance(theme, palette) {
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.dataset.palette = palette;
  const { background } = themeAppearance();
  for (const meta of document.querySelectorAll('meta[name="theme-color"]')) meta.content = background;
  document.dispatchEvent(new Event('noticas-themechange'));
}

function stored(key, options, fallback) {
  let value;
  try { value = storage?.getItem(key); } catch { /* Fall back to the default. */ }
  return Object.hasOwn(options, value) ? value : fallback;
}

function restoreAppearance() {
  applyAppearance(stored(themeKey, t.themes, 'auto'), stored(paletteKey, t.palettes, 'tokyo-night'));
}

// Applies a choice and saves it. A square grows from the chosen option to reveal the new colours,
// unless nothing visible changes or motion is reduced. Choices made while a reveal runs are kept together.
function select(key, value, origin, onSave) {
  const wanted = pendingWanted ?? { [themeKey]: currentTheme(), [paletteKey]: currentPalette() };
  wanted[key] = value;
  const apply = () => {
    if (pendingSelection !== apply) return;
    pendingSelection = null;
    pendingWanted = null;
    applyAppearance(wanted[themeKey], wanted[paletteKey]);
    let saved = false;
    try {
      storage.setItem(themeKey, wanted[themeKey]);
      storage.setItem(paletteKey, wanted[paletteKey]);
      saved = true;
    } catch { /* Keep the choice for this session. */ }
    onSave(saved);
  };
  pendingSelection = apply;
  pendingWanted = wanted;
  reveal?.skipTransition();
  const unchanged = wanted[paletteKey] === currentPalette() && isDark(wanted[themeKey]) === isDark(currentTheme());
  if (unchanged || !document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) {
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

export function selectTheme(theme, origin, onSave) {
  select(themeKey, theme, origin, onSave);
}

export function selectPalette(palette, origin, onSave) {
  select(paletteKey, palette, origin, onSave);
}

export function initializeTheme() {
  system = matchMedia('(prefers-color-scheme: dark)');
  try { storage = window.localStorage; } catch { /* The theme can still change for this session. */ }
  restoreAppearance();
  system.addEventListener('change', () => {
    if (currentTheme() === 'auto') applyAppearance('auto', currentPalette());
  });
  window.addEventListener('storage', event => {
    if (event.storageArea === storage && [themeKey, paletteKey, null].includes(event.key)) restoreAppearance();
  });
}
