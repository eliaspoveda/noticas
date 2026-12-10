import { copy as t } from './text.js';
import { prefersReducedMotion } from './motion.js';

// The colour themes are Omarchy's, plus Miri Rosa, which is Noticas's own. As in Omarchy, each is either light or
// dark. The mode picks which of the two chosen themes shows: Auto follows the system.
export const colorThemes = {
  light: ['catppuccin-latte', 'rose-pine', 'flexoki-light', 'lupine', 'white', 'miri-rosa'],
  dark: [
    'tokyo-night', 'gruvbox', 'kanagawa', 'anduril-bluechip', 'catppuccin', 'ethereal', 'everforest', 'hackerman',
    'jade-horse', 'last-horizon', 'lumon', 'matte-black', 'miasma', 'nord',
    'retro-82', 'ristretto', 'solitude', 'starship', 'vantablack',
  ],
};
const keys = { mode: 'noticas.theme.v1', light: 'noticas.light-theme.v1', dark: 'noticas.dark-theme.v1' };
const defaults = { mode: 'auto', light: 'catppuccin-latte', dark: 'tokyo-night' };
let choice = { ...defaults };
let system;
let storage;
let reveal;
let pendingSelection;
let pendingChoice;

export function currentAppearance() {
  return { ...choice };
}

function isDark(mode) {
  return mode === 'dark' || (mode === 'auto' && system.matches);
}

function shownTheme({ mode, light, dark }) {
  return isDark(mode) ? dark : light;
}

export function themeAppearance() {
  const background = getComputedStyle(document.documentElement).getPropertyValue('--paper').trim();
  return { dark: isDark(choice.mode), background, palette: shownTheme(choice) };
}

function applyAppearance(next) {
  choice = next;
  const root = document.documentElement;
  root.dataset.theme = next.mode;
  root.dataset.palette = shownTheme(next);
  const { background } = themeAppearance();
  for (const meta of document.querySelectorAll('meta[name="theme-color"]')) meta.content = background;
  document.dispatchEvent(new Event('noticas-themechange'));
}

function stored(key, options, fallback) {
  let value;
  try { value = storage?.getItem(key); } catch { /* Fall back to the default. */ }
  return options.includes(value) ? value : fallback;
}

function restoreAppearance() {
  applyAppearance({
    mode: stored(keys.mode, Object.keys(t.modes), defaults.mode),
    light: stored(keys.light, colorThemes.light, defaults.light),
    dark: stored(keys.dark, colorThemes.dark, defaults.dark),
  });
}

// Applies a choice and saves it. A square grows from the chosen option to reveal the new colours,
// unless the theme on screen stays the same or motion is reduced. Choices made while a reveal runs are kept together.
function select(field, value, origin, onSave) {
  const wanted = pendingChoice ?? { ...choice };
  wanted[field] = value;
  const apply = () => {
    if (pendingSelection !== apply) return;
    pendingSelection = null;
    pendingChoice = null;
    applyAppearance(wanted);
    let saved = false;
    try {
      for (const name of Object.keys(keys)) storage.setItem(keys[name], wanted[name]);
      saved = true;
    } catch { /* Keep the choice for this session. */ }
    onSave(saved);
  };
  pendingSelection = apply;
  pendingChoice = wanted;
  reveal?.skipTransition();
  const unchanged = shownTheme(wanted) === shownTheme(choice);
  if (unchanged || !document.startViewTransition || prefersReducedMotion()) {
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

export function selectMode(mode, origin, onSave) {
  select('mode', mode, origin, onSave);
}

export function selectColorTheme(mode, theme, origin, onSave) {
  select(mode, theme, origin, onSave);
}

export function initializeTheme() {
  system = matchMedia('(prefers-color-scheme: dark)');
  try { storage = window.localStorage; } catch { /* The theme can still change for this session. */ }
  restoreAppearance();
  system.addEventListener('change', () => {
    if (choice.mode === 'auto') applyAppearance(choice);
  });
  window.addEventListener('storage', event => {
    if (event.storageArea === storage && [...Object.values(keys), null].includes(event.key)) restoreAppearance();
  });
}
