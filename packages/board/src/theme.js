import { copy as t } from './text.js';
import { prefersReducedMotion } from './motion.js';
import { playSound } from './sounds.js';

// Noticas Light and Noticas Dark, the defaults, Rosa Miri, and the Violet and Poppy pairs are Noticas's own; the other
// colour themes are Omarchy's, which Appearance keeps in a section of their own. As in Omarchy, each is either light or dark. The mode
// picks which of the two chosen themes shows: Auto follows the system.
// @generated:theme-ids:start
export const colorThemes = {
  light: ['noticas-light', 'catppuccin-latte', 'rose-pine', 'flexoki-light', 'lupine', 'white', 'miri-rosa', 'violet-light', 'poppy-light'],
  dark: [
    'noticas-dark', 'violet-dark', 'poppy-dark', 'tokyo-night', 'gruvbox', 'kanagawa', 'anduril-bluechip', 'catppuccin', 'ethereal', 'everforest', 'hackerman', 'jade-horse', 'last-horizon', 'lumon', 'matte-black', 'miasma', 'nord', 'retro-82', 'ristretto', 'solitude', 'starship', 'vantablack',
  ],
};
const noticasThemes = ['noticas-light', 'miri-rosa', 'violet-light', 'poppy-light', 'noticas-dark', 'violet-dark', 'poppy-dark'];
// @generated:theme-ids:end
/**
 * @typedef {'auto' | 'light' | 'dark'} ThemeMode
 * @typedef {'light' | 'dark'} ColorScheme
 * @typedef {keyof typeof t.colorThemes} ColorTheme
 * @typedef {'theme' | 'sharp' | 'rounded' | 'rounder'} CornerStyle
 * @typedef {'theme' | 'mono' | 'sans'} FontStyle
 * @typedef {{ mode: ThemeMode, light: ColorTheme, dark: ColorTheme, corners: CornerStyle, font: FontStyle, favicon: boolean }} Appearance
 */

/** @param {string} theme */
export const isOmarchyTheme = theme => !noticasThemes.includes(theme);
/** @type {readonly CornerStyle[]} */
const cornerOptions = ['theme', 'sharp', 'rounded', 'rounder'];
/** @type {readonly FontStyle[]} */
const fontOptions = ['theme', 'mono', 'sans'];
const faviconOptions = ['true', 'false'];
// Theme, corners and font keys bumped to v2 so existing users see Noticas Light and Noticas Dark as designed, while keeping Auto/Light/Dark mode.
/** @type {{ [K in keyof Appearance]: string }} */
const keys = { mode: 'noticas.theme.v1', light: 'noticas.light-theme.v2', dark: 'noticas.dark-theme.v2', corners: 'noticas.corners.v2', font: 'noticas.font.v2', favicon: 'noticas.favicon.v1' };
/** @type {Appearance} */
const defaults = { mode: 'auto', light: 'noticas-light', dark: 'noticas-dark', corners: 'theme', font: 'theme', favicon: false };
let choice = { ...defaults };
/** @type {MediaQueryList} */
let system;
/** @type {Storage | undefined} */
let storage;
/** @type {ViewTransition | null | undefined} */
let reveal;
let stopRevealSound = () => {};
/** @type {(() => void) | null | undefined} */
let pendingSelection;
/** @type {Appearance | null | undefined} */
let pendingChoice;
/** @type {string | undefined} */
let defaultFaviconHref;

export function currentAppearance() {
  return { ...choice };
}

/** @param {ThemeMode} mode */
function isDark(mode) {
  return mode === 'dark' || (mode === 'auto' && system.matches);
}

/** @param {Pick<Appearance, 'mode' | 'light' | 'dark'>} appearance */
function shownTheme({ mode, light, dark }) {
  return isDark(mode) ? dark : light;
}

function themeAppearance() {
  const background = getComputedStyle(document.documentElement).getPropertyValue('--paper').trim();
  return { dark: isDark(choice.mode), background, palette: shownTheme(choice) };
}

// How light a colour looks, as CIE lightness from 0 for black to 100 for white, or null for one it can't read.
/** @param {string} color */
function lightness(color) {
  const hex = /^#([\da-f]{3}|[\da-f]{6})$/i.exec(color.trim())?.[1];
  if (!hex) return null;
  const full = hex.length === 3 ? [...hex].map(digit => digit + digit).join('') : hex;
  const [r, g, b] = [0, 2, 4].map(at => {
    const channel = parseInt(full.slice(at, at + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luminance > 216 / 24389 ? 116 * Math.cbrt(luminance) - 16 : luminance * 24389 / 27;
}

/**
 * Whether a change of background goes lighter, darker or stays level, for the sound of the reveal. Every dark theme's
 * background lies within about 20 of black and every light one's within about 10 of white, so a change between two
 * of a kind is level.
 * @param {string} fromBackground
 * @param {string} toBackground
 * @returns {'lighter' | 'darker' | 'level'}
 */
export function revealDirection(fromBackground, toBackground) {
  const from = lightness(fromBackground);
  const to = lightness(toBackground);
  if (from === null || to === null || Math.abs(to - from) < 30) return 'level';
  return to > from ? 'lighter' : 'darker';
}

/** @param {string} background @param {string} mark */
export function faviconDataUrl(background, mark) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="3.2" fill="${background}"/><path d="M4.5 4.5h9v12h3v-12h3v15h-9v-12h-3v12h-3z" fill="${mark}"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/** @param {Appearance} next */
function updateFavicon(next) {
  const link = /** @type {HTMLLinkElement | null | undefined} */ (document.querySelector?.('link[rel="icon"]'));
  if (!link) return;
  if (defaultFaviconHref === undefined) defaultFaviconHref = link.getAttribute?.('href') ?? link.href ?? './favicon.svg';
  if (!next.favicon) {
    link.href = defaultFaviconHref;
    return;
  }
  const style = getComputedStyle(document.documentElement);
  const palette = shownTheme(next);
  const lightNoticas = !isDark(next.mode) && !isOmarchyTheme(palette);
  const background = style.getPropertyValue(lightNoticas ? '--theme-accent' : '--theme-background').trim();
  const mark = lightNoticas ? '#ffffff' : style.getPropertyValue('--accent-text').trim();
  if (!background || !mark) return;
  link.href = faviconDataUrl(background, mark);
}

/** @param {Appearance} next */
function applyAppearance(next) {
  choice = next;
  const root = document.documentElement;
  root.dataset.theme = next.mode;
  root.dataset.palette = shownTheme(next);
  if (next.corners === 'theme') delete root.dataset.corners;
  else root.dataset.corners = next.corners;
  if (next.font === 'theme') delete root.dataset.font;
  else root.dataset.font = next.font;
  const { background } = themeAppearance();
  for (const meta of /** @type {NodeListOf<HTMLMetaElement>} */ (document.querySelectorAll('meta[name="theme-color"]'))) meta.content = background;
  updateFavicon(next);
  document.dispatchEvent(new Event('noticas-themechange'));
}

/**
 * @template {string} T
 * @param {string} key
 * @param {readonly T[]} options
 * @param {T} fallback
 * @returns {T}
 */
function stored(key, options, fallback) {
  let value;
  try { value = storage?.getItem(key); } catch { /* Fall back to the default. */ }
  return value !== null && value !== undefined && options.includes(/** @type {T} */ (value)) ? /** @type {T} */ (value) : fallback;
}

function restoreAppearance() {
  applyAppearance({
    mode: stored(keys.mode, /** @type {ThemeMode[]} */ (Object.keys(t.modes)), defaults.mode),
    light: stored(keys.light, /** @type {ColorTheme[]} */ (colorThemes.light), defaults.light),
    dark: stored(keys.dark, /** @type {ColorTheme[]} */ (colorThemes.dark), defaults.dark),
    corners: stored(keys.corners, cornerOptions, defaults.corners),
    font: stored(keys.font, fontOptions, defaults.font),
    favicon: stored(keys.favicon, faviconOptions, String(defaults.favicon)) === 'true',
  });
}

// Applies a choice and saves it. A circle grows from the chosen option to reveal the new colours, heard as a brush of
// air that moves with it. A theme picked for the mode not showing changes nothing on screen and makes no sound. Where
// motion is reduced, or the browser can't reveal, the new colours show at once and the choice ticks, as Settings'
// other choices do. Choices made while a reveal
// runs are kept together, and the reveal cut short stops its sound.
/**
 * @template {keyof Appearance} K
 * @param {K} field
 * @param {Appearance[K]} value
 * @param {Element | null} origin
 * @param {(saved: boolean) => void} onSave
 * @param {Parameters<typeof playSound>[0]} [sound]
 */
function select(field, value, origin, onSave, sound) {
  const wanted = pendingChoice ?? { ...choice };
  wanted[field] = value;
  const apply = () => {
    if (pendingSelection !== apply) return;
    pendingSelection = null;
    pendingChoice = null;
    applyAppearance(wanted);
    let saved = false;
    try {
      if (storage) {
        for (const name of /** @type {(keyof Appearance)[]} */ (Object.keys(keys))) storage.setItem(keys[name], String(wanted[name]));
        saved = true;
      }
    } catch { /* Keep the choice for this session. */ }
    onSave(saved);
  };
  pendingSelection = apply;
  pendingChoice = wanted;
  stopRevealSound();
  reveal?.skipTransition();
  const unchanged = shownTheme(wanted) === shownTheme(choice);
  if (unchanged || !origin || !document.startViewTransition || prefersReducedMotion()) {
    if (sound) playSound(sound);
    else if (!unchanged) playSound('choose');
    apply();
    return;
  }

  const root = document.documentElement;
  const bounds = origin.getBoundingClientRect();
  const x = bounds.left + bounds.width / 2;
  const y = bounds.top + bounds.height / 2;
  // Distance from the chosen option's center to the farthest viewport corner.
  const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
  root.style.setProperty('--theme-reveal-x', `${x}px`);
  root.style.setProperty('--theme-reveal-y', `${y}px`);
  root.style.setProperty('--theme-reveal-radius', `${radius}px`);
  root.classList.add('theme-revealing');
  const fromBackground = themeAppearance().background;
  const transition = document.startViewTransition(apply);
  reveal = transition;
  // The circle starts growing once the new colours are on the page, and the sound starts with it.
  void transition.ready.then(() => {
    if (reveal !== transition) return;
    stopRevealSound = playSound('themeReveal', 0, revealDirection(fromBackground, themeAppearance().background));
  }, () => {});
  const finish = () => {
    if (reveal !== transition) return;
    reveal = null;
    stopRevealSound = () => {};
    root.classList.remove('theme-revealing');
    root.style.removeProperty('--theme-reveal-x');
    root.style.removeProperty('--theme-reveal-y');
    root.style.removeProperty('--theme-reveal-radius');
  };
  void transition.finished.then(finish, finish);
}

/** @param {ThemeMode} mode @param {Element | null} origin @param {(saved: boolean) => void} onSave */
export function selectMode(mode, origin, onSave) {
  select('mode', mode, origin, onSave);
}

/** @param {ColorScheme} mode @param {ColorTheme} theme @param {Element | null} origin @param {(saved: boolean) => void} onSave */
export function selectColorTheme(mode, theme, origin, onSave) {
  select(mode, theme, origin, onSave);
}

/** @param {CornerStyle} corners @param {(saved: boolean) => void} onSave */
export function selectCorners(corners, onSave) {
  select('corners', corners, null, onSave, 'choose');
}

/** @param {FontStyle} font @param {(saved: boolean) => void} onSave */
export function selectFont(font, onSave) {
  select('font', font, null, onSave, 'choose');
}

/** @param {boolean} enabled @param {(saved: boolean) => void} onSave */
export function selectFavicon(enabled, onSave) {
  select('favicon', Boolean(enabled), null, onSave, 'choose');
}

// While a view transition runs, the browser sends every click to the root, whatever is under it, so a theme picked
// while another is still revealing would be lost. Such a click ends the reveal, which leaves the new colours on screen,
// and goes on to what is under it, as the next pick or any other control.
/** @param {MouseEvent} event */
function passClickThroughReveal(event) {
  const transition = reveal;
  if (!transition || event.target !== document.documentElement) return;
  event.preventDefault();
  event.stopPropagation();
  const { clientX: x, clientY: y } = event;
  const forward = () => {
    const hit = document.elementFromPoint(x, y);
    const target = hit instanceof HTMLElement ? hit : hit?.closest('button, a, label, input, [tabindex]');
    if (target && target !== document.documentElement) /** @type {HTMLElement} */ (target).click();
  };
  transition.skipTransition();
  void transition.finished.then(forward, forward);
}

export function initializeTheme() {
  system = matchMedia('(prefers-color-scheme: dark)');
  document.addEventListener('click', passClickThroughReveal, true);
  try { storage = window.localStorage; } catch { /* The theme can still change for this session. */ }
  restoreAppearance();
  system.addEventListener('change', () => {
    if (choice.mode === 'auto') applyAppearance(choice);
  });
  window.addEventListener('storage', event => {
    if (event.storageArea === storage && [...Object.values(keys), null].includes(event.key)) restoreAppearance();
  });
}
