import { copy as t } from './text.js';
import { colorThemes, currentAppearance, selectColorTheme, selectCorners, selectFont, selectMode } from './theme.js';
import { icon } from './icons.js';
import { compactDialogHTML } from './dialog-shell.js';

const themeIcons = { auto: 'monitor', light: 'sun', dark: 'moon' };
const cornerIcons = { theme: 'palette', sharp: 'corners-sharp', rounded: 'corners-rounded' };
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

// The mode first, then each theme as a small board in its own colours: a list with Add task and two tasks.
export function appearanceHTML(dialogOptions = { headerBack: true }, extra = '') {
  const appearance = currentAppearance();
  const inUse = modesInUse(appearance.mode);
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
      <div id="corners-picker" class="mode-picker" role="radiogroup" aria-labelledby="corners-label">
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
    ${['light', 'dark'].map(mode => `<section class="theme-cards-section"${inUse.includes(mode) ? ' data-in-use' : ' hidden'}>
      <h3 id="${mode}-themes-label" class="theme-cards-heading">${icon(themeIcons[mode])}${t.themeSets[mode]}</h3>
      <div class="theme-cards" data-mode="${mode}" role="radiogroup" aria-labelledby="${mode}-themes-label">
        ${colorThemes[mode].map(theme => `<label class="theme-card">
          <input type="radio" name="${mode}-theme" value="${theme}" class="sr-only"${theme === appearance[mode] ? ' checked' : ''}>
          <span class="theme-preview" data-palette="${theme}" aria-hidden="true">
            <span class="theme-preview-list"><i class="theme-preview-add"></i><i></i><i></i></span>
          </span>
          <span>${t.colorThemes[theme]}</span>
        </label>`).join('')}
      </div>
    </section>`).join('')}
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
  for (const cards of dialog.querySelectorAll('.theme-cards')) {
    cards.onchange = ({ target }) => selectColorTheme(cards.dataset.mode, target.value, target.closest('.theme-card'), report);
  }
}

export function updateThemePicker(dialog) {
  const appearance = currentAppearance();
  for (const [name, value] of [['theme', appearance.mode], ['corners', appearance.corners], ['font', appearance.font], ['light-theme', appearance.light], ['dark-theme', appearance.dark]]) {
    const input = dialog.querySelector(`[name="${name}"][value="${value}"]`);
    if (input) input.checked = true;
  }
  const inUse = modesInUse(appearance.mode);
  for (const section of dialog.querySelectorAll('.theme-cards-section')) {
    const active = inUse.includes(section.querySelector('.theme-cards').dataset.mode);
    section.toggleAttribute('data-in-use', active);
    section.hidden = !active;
  }
  return appearance;
}
