// A page for reviewing themes while working on Noticas: every theme side by side, with the contrast of each kind of
// text on each surface as the browser draws it, and the controls every screen shares. The dev server serves it at
// /themes.html; it is never built into the app. theme-contrast.test.mjs is what holds the numbers; this page is for
// looking.
import { colorThemes } from './src/theme.js';
import { copy as t } from './src/text.js';
import { icon } from './src/icons.js';

const texts = [
  ['Text', 'ink', 4.5], ['Secondary', 'muted', 4.5], ['Subtle', 'subtle', 4.5], ['Task details', 'task-detail-ink', 4.5],
  ['Empty field', 'task-placeholder', 4.5], ['Accent', 'accent-text', 4.5], ['Red', 'red-text', 4.5],
  ['Green', 'green-text', 4.5], ['Quiet icon', 'quiet-icon', 3], ['Field border', 'field-line', 3], ['Focus ring', 'focus', 3],
];
const surfaces = [
  ['Page', ['paper']], ['Panel', ['panel']], ['List', ['surface']], ['Highlighted row', ['surface', 'hover-highlight']],
  ['Hovered', ['hover']], ['Selected', ['selected']], ['Selected task', ['accent-selected']],
];

// A colour the browser computed, as red, green, blue and alpha from 0 to 1.
function parse(value) {
  const numbers = value.match(/[\d.]+(?:e-?\d+)?%?/g).map(part => part.endsWith('%') ? parseFloat(part) / 100 : Number(part));
  const scale = value.startsWith('rgb') ? 255 : 1;
  return [numbers[0] / scale, numbers[1] / scale, numbers[2] / scale, numbers[3] ?? 1];
}

function over(colour, background) {
  return [0, 1, 2].map(index => colour[index] * colour[3] + background[index] * (1 - colour[3])).concat(1);
}

function luminance(colour) {
  const [red, green, blue] = colour.map(channel => channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4);
  return .2126 * red + .7152 * green + .0722 * blue;
}

function contrast(foreground, background) {
  const [lighter, darker] = [luminance(over(foreground, background)), luminance(background)].sort((a, b) => b - a);
  return (lighter + .05) / (darker + .05);
}

function contrastTable(section) {
  const probe = section.appendChild(document.createElement('i'));
  const color = role => {
    probe.style.color = `var(--${role})`;
    return parse(getComputedStyle(probe).color);
  };
  const table = document.createElement('table');
  table.className = 'review-contrast';
  table.innerHTML = `<thead><tr><th></th>${surfaces.map(([name]) => `<th>${name}</th>`).join('')}</tr></thead>`;
  const body = table.createTBody();
  for (const [name, role, least] of texts) {
    const row = body.insertRow();
    row.insertCell().textContent = name;
    for (const [, layers] of surfaces) {
      const background = layers.map(color).reduce((under, layer) => over(layer, under));
      const ratio = contrast(color(role), background);
      const cell = row.insertCell();
      cell.textContent = ratio.toFixed(2);
      cell.style.color = `var(--${role})`;
      cell.style.background = `rgb(${background.slice(0, 3).map(channel => Math.round(channel * 255)).join(' ')})`;
      if (ratio < least) {
        cell.dataset.short = '';
        cell.title = `Below ${least}:1`;
      }
    }
  }
  probe.remove();
  return table;
}

function themeSection(palette, mode) {
  const section = document.createElement('section');
  section.className = 'review-theme';
  section.dataset.palette = palette;
  section.style.colorScheme = mode;
  section.innerHTML = `
    <h1>${t.colorThemes[palette]} <span>${mode}</span></h1>
    <div><h2>Contrast of each colour on each surface. Underlined: below its target, which may be a pairing the app never uses.</h2></div>
    <div><h2>Buttons</h2><div class="review-row">
      <button type="button" class="primary-button">Save</button>
      <button type="button" class="primary-button is-solid">Create account</button>
      <button type="button" class="primary-button" disabled>Save</button>
      <button type="button" class="secondary-button">Cancel</button>
      <button type="button" class="danger-button">Delete</button>
      <button type="button" class="text-button">Forgot password</button>
      <button type="button" class="icon-button" aria-label="Settings">${icon('gear')}</button>
      <button type="button" class="primary-button review-focus">Focused</button>
    </div></div>
    <div><h2>Fields and choices</h2><div class="review-row">
      <input placeholder="Email" aria-label="Email" style="width:180px">
      <input value="A typed value" aria-label="Typed value" style="width:180px">
      <label class="settings-toggle"><span>On</span><input type="checkbox" role="switch" class="sr-only" checked><span class="settings-switch" aria-hidden="true"></span></label>
      <label class="settings-toggle"><span>Off</span><input type="checkbox" role="switch" class="sr-only"><span class="settings-switch" aria-hidden="true"></span></label>
      <span class="review-fill" style="background:var(--accent-tint-strong); border:1px solid var(--accent)">Chosen</span>
    </div></div>
    <div><h2>On a list</h2><div class="review-on-list review-row">
      <span style="color:var(--task-ink)">A task's title</span>
      <span style="color:var(--task-detail-ink); font-size:var(--text-sm)">and its details</span>
      <span style="color:var(--task-placeholder)">Add description</span>
      <span style="color:var(--quiet-icon)">${icon('dots')}</span>
      <span class="search-result" style="display:inline-block; width:auto"><mark>a search match</mark></span>
      <span class="review-fill" style="background:var(--accent-selected); color:var(--task-ink)">A selected task</span>
    </div></div>
    <div><h2>Notices</h2><div class="review-row">
      <span class="review-fill" style="background:var(--warning); color:var(--warning-ink)">A warning</span>
      <span class="review-fill" style="background:var(--success-fill)">Saved</span>
      <span class="review-fill" style="background:var(--success); color:var(--success-ink)">Done</span>
      <span class="review-fill" style="background:var(--danger-tint); border-inline-start:3px solid var(--danger)">This can't be undone</span>
      <span class="review-fill" style="background:var(--hover); color:var(--muted)">You're offline</span>
      <span class="toast"><span>Task deleted</span><button type="button" class="toast-undo">Undo</button></span>
    </div></div>`;
  return section;
}

const page = document.querySelector('#themes');
for (const [mode, palettes] of Object.entries(colorThemes)) {
  for (const palette of palettes) {
    const section = page.appendChild(themeSection(palette, mode));
    // Measured once the section is on the page, where its colours are computed.
    section.children[1].append(contrastTable(section));
  }
}
