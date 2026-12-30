import { copy as t } from './text.js';
import { colorThemes, currentAppearance, isOmarchyTheme, selectColorTheme, selectCorners, selectFavicon, selectFont, selectMode } from './theme.js';
import { icon } from './icons.js';
import { compactDialogHTML } from './dialog-shell.js';
import { scrollToOpened } from './motion.js';

const themeIcons = { auto: 'monitor', light: 'sun', dark: 'moon' };
const cornerIcons = { theme: 'palette', sharp: 'corners-sharp', rounded: 'corners-rounded', rounder: 'corners-rounder' };
const fontIcons = { theme: 'palette', mono: 'font-mono', sans: 'font-sans' };

// Light and dark when the mode follows the device, otherwise only the one in use.
const modesInUse = mode => mode === 'auto' ? ['light', 'dark'] : [mode];

// The theme in use by name, or Auto when the mode follows the device, then the themes it uses as swatches in their own
// colours. With Auto, the two themes' names stay for screen readers.
export function appearanceSummary(appearance) {
  const auto = appearance.mode === 'auto';
  const name = auto ? t.modes.auto : t.colorThemes[appearance[appearance.mode]];
  return `<span>${name}</span>` + modesInUse(appearance.mode).map(mode => `<span class="theme-swatch">`
    + `<span data-palette="${appearance[mode]}" aria-hidden="true"></span>`
    + (auto ? `<span class="sr-only">${t.modes[mode]}: ${t.colorThemes[appearance[mode]]}</span>` : '') + `</span>`).join('');
}

const usesOmarchyTheme = appearance => modesInUse(appearance.mode).some(mode => isOmarchyTheme(appearance[mode]));

// One mode's themes, either Noticas's own or Omarchy's. The two sets share the radio name, so one theme is picked per mode.
function themeCardsHTML(mode, appearance, omarchy) {
  const label = `${omarchy ? 'omarchy-' : ''}${mode}-themes-label`;
  const heading = omarchy ? 'h4' : 'h3';
  return `<section class="theme-cards-section"${modesInUse(appearance.mode).includes(mode) ? ' data-in-use' : ' hidden'}>
      <${heading} id="${label}" class="theme-cards-heading">${icon(themeIcons[mode])}${omarchy ? t.modes[mode] : t.themeSets[mode]}</${heading}>
      <div class="theme-cards" data-mode="${mode}" role="radiogroup" aria-labelledby="${omarchy ? 'omarchy-themes-label ' : ''}${label}">
        ${colorThemes[mode].filter(theme => isOmarchyTheme(theme) === omarchy).map(theme => `<label class="theme-card">
          <input type="radio" name="${mode}-theme" value="${theme}" class="sr-only"${theme === appearance[mode] ? ' checked' : ''}>
          <span class="theme-preview" data-palette="${theme}" aria-hidden="true">
            <span class="theme-preview-list"><i class="theme-preview-add"></i><i></i><i></i></span>
          </span>
          <span>${t.colorThemes[theme]}</span>
        </label>`).join('')}
      </div>
    </section>`;
}

// The mode first, then Noticas's own themes, then Omarchy's in a section that starts closed unless one is in use. Each
// theme shows as a small board in its own colours: a list with Add task and two tasks.
/** @param {import('./dialog-shell.js').DialogOptions} [dialogOptions] */
export function appearanceHTML(dialogOptions = { headerBack: true }, extra = '') {
  const appearance = currentAppearance();
  const content = `<div class="settings-page appearance-page">
    <section>
      <h3 id="theme-label">${t.mode}</h3>
      <div id="theme-picker" class="mode-picker" role="radiogroup" aria-labelledby="theme-label">
        ${Object.keys(themeIcons).map(mode => `<label class="theme-option mode-option">
          <input type="radio" name="theme" value="${mode}" class="sr-only"${mode === appearance.mode ? ' checked' : ''}>
          ${icon(themeIcons[mode])}<span>${t.modes[mode]}</span>
        </label>`).join('')}
      </div>
    </section>
    <section>
      <h3 id="corners-label">${t.corners}</h3>
      <div id="corners-picker" class="mode-picker mode-picker-pairs" role="radiogroup" aria-labelledby="corners-label">
        ${Object.keys(cornerIcons).map(corners => `<label class="theme-option mode-option">
          <input type="radio" name="corners" value="${corners}" class="sr-only"${corners === appearance.corners ? ' checked' : ''}>
          ${icon(cornerIcons[corners])}<span>${t.cornerModes[corners]}</span>
        </label>`).join('')}
      </div>
    </section>
    <section>
      <h3 id="font-label">${t.font}</h3>
      <div id="font-picker" class="mode-picker" role="radiogroup" aria-labelledby="font-label">
        ${Object.keys(fontIcons).map(font => `<label class="theme-option mode-option">
          <input type="radio" name="font" value="${font}" class="sr-only"${font === appearance.font ? ' checked' : ''}>
          ${icon(fontIcons[font])}<span>${t.fontModes[font]}</span>
        </label>`).join('')}
      </div>
    </section>
    ${['light', 'dark'].map(mode => themeCardsHTML(mode, appearance, false)).join('')}
    <details class="omarchy-themes"${usesOmarchyTheme(appearance) ? ' open' : ''}>
      <summary><h3 id="omarchy-themes-label">${t.omarchyThemes}</h3></summary>
      <div class="omarchy-themes-sets">${['light', 'dark'].map(mode => themeCardsHTML(mode, appearance, true)).join('')}</div>
    </details>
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

export function attachThemePicker(dialog) {
  const status = dialog.querySelector('.theme-status');
  const report = saved => { status.textContent = saved ? '' : t.themeSaveFailed; };
  const modes = dialog.querySelector('#theme-picker');
  if (modes) modes.onchange = ({ target }) => selectMode(target.value, target.closest('.theme-option'), report);
  const corners = dialog.querySelector('#corners-picker');
  if (corners) corners.onchange = ({ target }) => selectCorners(target.value, saved => { status.textContent = saved ? '' : t.cornersSaveFailed; });
  const font = dialog.querySelector('#font-picker');
  if (font) font.onchange = ({ target }) => selectFont(target.value, saved => { status.textContent = saved ? '' : t.fontSaveFailed; });
  const favicon = dialog.querySelector('#favicon-toggle');
  if (favicon) favicon.onchange = ({ target }) => selectFavicon(target.checked, saved => { status.textContent = saved ? '' : t.faviconSaveFailed; });
  for (const cards of dialog.querySelectorAll('.theme-cards')) {
    cards.onchange = ({ target }) => selectColorTheme(cards.dataset.mode, target.value, target.closest('.theme-card'), report);
  }
  const omarchy = dialog.querySelector('.omarchy-themes');
  if (omarchy) {
    const heading = omarchy.querySelector('summary');
    heading.onclick = () => { if (!omarchy.open) void showOpenedThemes(omarchy, heading); };
  }
}

// Once Omarchy's themes have unfolded, the page scrolls to show them. Folding them away needs no scroll: the heading
// clicked is already in view.
async function showOpenedThemes(section, heading) {
  await new Promise(requestAnimationFrame);
  await Promise.allSettled(section.getAnimations({ subtree: true }).map(animation => animation.finished));
  if (section.open && section.isConnected) scrollToOpened(section, heading, section.closest('.compact-dialog-body'));
}

export function updateThemePicker(dialog) {
  const appearance = currentAppearance();
  for (const [name, value] of [['theme', appearance.mode], ['corners', appearance.corners], ['font', appearance.font], ['light-theme', appearance.light], ['dark-theme', appearance.dark]]) {
    const input = dialog.querySelector(`[name="${name}"][value="${value}"]`);
    if (input) input.checked = true;
  }
  const favicon = dialog.querySelector('#favicon-toggle');
  if (favicon) favicon.checked = Boolean(appearance.favicon);
  const inUse = modesInUse(appearance.mode);
  let modeChanged = false;
  for (const section of dialog.querySelectorAll('.theme-cards-section')) {
    const active = inUse.includes(section.querySelector('.theme-cards').dataset.mode);
    if (section.hidden === active) modeChanged = true;
    section.toggleAttribute('data-in-use', active);
    section.hidden = !active;
  }
  // The theme in use never hides in a closed section after the mode changes.
  if (modeChanged && usesOmarchyTheme(appearance)) dialog.querySelector('.omarchy-themes').open = true;
  return appearance;
}
