import { copy as t } from './text.js';
import { colorThemes, currentAppearance, isOmarchyTheme, selectColorTheme, selectCorners, selectFavicon, selectFont, selectMode } from './theme.js';
import { icon } from './icons.js';
import { compactDialogHTML } from './dialog-shell.js';
import { scrollToOpened } from './motion.js';

/**
 * @typedef {import('./theme.js').ThemeMode} ThemeMode
 * @typedef {import('./theme.js').ColorScheme} ColorScheme
 * @typedef {import('./theme.js').ColorTheme} ColorTheme
 * @typedef {import('./theme.js').CornerStyle} CornerStyle
 * @typedef {import('./theme.js').FontStyle} FontStyle
 * @typedef {import('./theme.js').Appearance} Appearance
 */

const themeIcons = { auto: 'monitor', light: 'sun', dark: 'moon' };
const cornerIcons = { theme: 'palette', sharp: 'corners-sharp', rounded: 'corners-rounded', rounder: 'corners-rounder' };
const fontIcons = { theme: 'palette', mono: 'font-mono', sans: 'font-sans' };

// Light and dark when the mode follows the device, otherwise only the one in use.
/** @param {ThemeMode} mode @returns {ColorScheme[]} */
const modesInUse = mode => mode === 'auto' ? ['light', 'dark'] : [mode];

// The theme in use by name, or Auto when the mode follows the device, then the themes it uses as swatches in their own
// colours. With Auto, the two themes' names stay for screen readers.
/** @param {Appearance} appearance */
export function appearanceSummary(appearance) {
  const auto = appearance.mode === 'auto';
  const name = appearance.mode === 'auto' ? t.modes.auto : t.colorThemes[appearance[appearance.mode]];
  return `<span>${name}</span>` + modesInUse(appearance.mode).map(mode => `<span class="theme-swatch">`
    + `<span data-palette="${appearance[mode]}" aria-hidden="true"></span>`
    + (auto ? `<span class="sr-only">${t.modes[mode]}: ${t.colorThemes[appearance[mode]]}</span>` : '') + `</span>`).join('');
}

// The active Omarchy theme's name(s), or the count of available Omarchy themes for the current mode(s).
/** @param {Appearance} appearance */
function omarchySummary(appearance) {
  const modes = modesInUse(appearance.mode);
  const chosen = modes.map(mode => appearance[mode]).filter(isOmarchyTheme);
  if (chosen.length) return chosen.map(theme => t.colorThemes[theme]).join(', ');
  const total = modes.reduce((sum, mode) => sum + colorThemes[mode].filter(isOmarchyTheme).length, 0);
  return String(total);
}

// One mode's themes, either Noticas's own or Omarchy's. The two sets share the radio name, so one theme is picked per mode.
/** @param {ColorScheme} mode @param {Appearance} appearance @param {boolean} omarchy */
function themeCardsHTML(mode, appearance, omarchy) {
  const label = `${omarchy ? 'omarchy-' : ''}${mode}-themes-label`;
  const themes = /** @type {ColorTheme[]} */ (colorThemes[mode]);
  return `<section class="theme-cards-section"${modesInUse(appearance.mode).includes(mode) ? ' data-in-use' : ' hidden'}>
      <h4 id="${label}" class="theme-cards-heading">${icon(themeIcons[mode])}${t.modes[mode]}</h4>
      <div class="theme-cards" data-mode="${mode}" role="radiogroup" aria-labelledby="${omarchy ? 'omarchy-themes-label' : 'themes-label'} ${label}">
        ${themes.filter(theme => isOmarchyTheme(theme) === omarchy).map(theme => `<label class="theme-card">
          <input type="radio" name="${mode}-theme" value="${theme}" class="sr-only"${theme === appearance[mode] ? ' checked' : ''}>
          <span class="theme-preview" data-palette="${theme}" aria-hidden="true">
            <span class="theme-preview-list"><i class="theme-preview-add"></i><i></i><i></i></span>
          </span>
          <span>${t.colorThemes[theme]}</span>
        </label>`).join('')}
      </div>
    </section>`;
}

// Mode first, then Themes (Noticas's own and Omarchy's folded beneath), then Corners, Font and the favicon switch.
// Each theme shows as a small board in its own colours: a list with Add task and two tasks.
/** @param {import('./dialog-shell.js').DialogOptions} [dialogOptions] @param {string} [extra] */
export function appearanceHTML(dialogOptions = { headerBack: true }, extra = '') {
  const appearance = currentAppearance();
  const content = `<div class="settings-page appearance-page">
    <section>
      <h3 id="theme-label">${t.mode}</h3>
      <div id="theme-picker" class="mode-picker" role="radiogroup" aria-labelledby="theme-label">
        ${/** @type {ThemeMode[]} */ (Object.keys(themeIcons)).map(mode => `<label class="theme-option mode-option">
          <input type="radio" name="theme" value="${mode}" class="sr-only"${mode === appearance.mode ? ' checked' : ''}>
          ${icon(themeIcons[mode])}<span>${t.modes[mode]}</span>
        </label>`).join('')}
      </div>
    </section>
    <section class="themes-section">
      <h3 id="themes-label">${t.themes}</h3>
      ${/** @type {ColorScheme[]} */ (['light', 'dark']).map(mode => themeCardsHTML(mode, appearance, false)).join('')}
      <details class="omarchy-themes">
        <summary><span id="omarchy-themes-label">${t.omarchyThemes}</span><span class="settings-value omarchy-themes-value">${omarchySummary(appearance)}</span></summary>
        <div class="omarchy-themes-sets">${/** @type {ColorScheme[]} */ (['light', 'dark']).map(mode => themeCardsHTML(mode, appearance, true)).join('')}</div>
      </details>
    </section>
    <section>
      <h3 id="corners-label">${t.corners}</h3>
      <div id="corners-picker" class="mode-picker mode-picker-stacked" role="radiogroup" aria-labelledby="corners-label">
        ${/** @type {CornerStyle[]} */ (Object.keys(cornerIcons)).map(corners => `<label class="theme-option mode-option">
          <input type="radio" name="corners" value="${corners}" class="sr-only"${corners === appearance.corners ? ' checked' : ''}>
          ${icon(cornerIcons[corners])}<span>${t.cornerModes[corners]}</span>
        </label>`).join('')}
      </div>
    </section>
    <section>
      <h3 id="font-label">${t.font}</h3>
      <div id="font-picker" class="mode-picker" role="radiogroup" aria-labelledby="font-label">
        ${/** @type {FontStyle[]} */ (Object.keys(fontIcons)).map(font => `<label class="theme-option mode-option">
          <input type="radio" name="font" value="${font}" class="sr-only"${font === appearance.font ? ' checked' : ''}>
          ${icon(fontIcons[font])}<span>${t.fontModes[font]}</span>
        </label>`).join('')}
      </div>
    </section>
    <section class="settings-actions">
      <label class="settings-toggle">
        <span id="favicon-label">${t.matchFavicon}</span>
        <input type="checkbox" role="switch" id="favicon-toggle" name="favicon" class="sr-only" aria-labelledby="favicon-label"${appearance.favicon ? ' checked' : ''}>
        <span class="settings-switch" aria-hidden="true"></span>
      </label>
    </section>
    ${extra}
    <p class="theme-status danger-text" role="status"></p>
  </div>`;
  return compactDialogHTML(t.appearance, content, null, dialogOptions);
}

/** @param {Element} dialog */
export function attachThemePicker(dialog) {
  const status = /** @type {HTMLElement} */ (dialog.querySelector('.theme-status'));
  /** @param {boolean} saved */
  const report = saved => { status.textContent = saved ? '' : t.themeSaveFailed; };
  const modes = /** @type {HTMLElement | null} */ (dialog.querySelector('#theme-picker'));
  if (modes) {
    modes.onchange = ({ target }) => {
      const input = /** @type {HTMLInputElement} */ (target);
      selectMode(/** @type {ThemeMode} */ (input.value), input.closest('.theme-option'), report);
    };
  }
  const corners = /** @type {HTMLElement | null} */ (dialog.querySelector('#corners-picker'));
  if (corners) {
    corners.onchange = ({ target }) => {
      const input = /** @type {HTMLInputElement} */ (target);
      selectCorners(/** @type {CornerStyle} */ (input.value), saved => { status.textContent = saved ? '' : t.cornersSaveFailed; });
    };
  }
  const font = /** @type {HTMLElement | null} */ (dialog.querySelector('#font-picker'));
  if (font) {
    font.onchange = ({ target }) => {
      const input = /** @type {HTMLInputElement} */ (target);
      selectFont(/** @type {FontStyle} */ (input.value), saved => { status.textContent = saved ? '' : t.fontSaveFailed; });
    };
  }
  const favicon = /** @type {HTMLInputElement | null} */ (dialog.querySelector('#favicon-toggle'));
  if (favicon) {
    favicon.onchange = ({ target }) => {
      const input = /** @type {HTMLInputElement} */ (target);
      selectFavicon(input.checked, saved => { status.textContent = saved ? '' : t.faviconSaveFailed; });
    };
  }
  for (const cards of /** @type {NodeListOf<HTMLElement>} */ (dialog.querySelectorAll('.theme-cards'))) {
    cards.onchange = ({ target }) => {
      const input = /** @type {HTMLInputElement} */ (target);
      selectColorTheme(/** @type {ColorScheme} */ (cards.dataset.mode), /** @type {ColorTheme} */ (input.value), input.closest('.theme-card'), report);
    };
  }
  const omarchy = /** @type {HTMLDetailsElement | null} */ (dialog.querySelector('.omarchy-themes'));
  if (omarchy) {
    const heading = omarchy.querySelector('summary');
    if (heading) heading.onclick = () => { if (!omarchy.open) void showOpenedThemes(omarchy, heading); };
  }
}

// Once Omarchy's themes have unfolded, the page scrolls to show them. Folding them away needs no scroll: the heading
// clicked is already in view.
/** @param {HTMLDetailsElement} section @param {HTMLElement} heading */
async function showOpenedThemes(section, heading) {
  await new Promise(requestAnimationFrame);
  await Promise.allSettled(section.getAnimations({ subtree: true }).map(animation => animation.finished));
  const scroller = /** @type {HTMLElement | null} */ (section.closest('.compact-dialog-body'));
  if (section.open && section.isConnected && scroller) scrollToOpened(section, heading, scroller);
}

/** @param {Element} dialog */
export function updateThemePicker(dialog) {
  const appearance = currentAppearance();
  for (const [name, value] of [['theme', appearance.mode], ['corners', appearance.corners], ['font', appearance.font], ['light-theme', appearance.light], ['dark-theme', appearance.dark]]) {
    const input = /** @type {HTMLInputElement | null} */ (dialog.querySelector(`[name="${name}"][value="${value}"]`));
    if (input) input.checked = true;
  }
  const favicon = /** @type {HTMLInputElement | null} */ (dialog.querySelector('#favicon-toggle'));
  if (favicon) favicon.checked = Boolean(appearance.favicon);
  const inUse = modesInUse(appearance.mode);
  for (const section of /** @type {NodeListOf<HTMLElement>} */ (dialog.querySelectorAll('.theme-cards-section'))) {
    const cards = /** @type {HTMLElement | null} */ (section.querySelector('.theme-cards'));
    const active = Boolean(cards?.dataset.mode && inUse.includes(/** @type {ColorScheme} */ (cards.dataset.mode)));
    section.toggleAttribute('data-in-use', active);
    section.hidden = !active;
  }
  const omarchyValue = dialog.querySelector('.omarchy-themes-value');
  if (omarchyValue) omarchyValue.textContent = omarchySummary(appearance);
  return appearance;
}
