import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { colorThemes } from '../src/theme.js';
import { copy as t } from '../src/text.js';
import { contrast, over, themeColours } from './theme-colours.mjs';

const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const palettes = [...colorThemes.light, ...colorThemes.dark];
const block = selector => css.match(new RegExp(`(?:^|\\n)${selector.replace(/[[\]()]/g, '\\$&')}\\s*\\{([^}]*)\\}`))?.[1];

// Text needs 4.5:1 and icons, borders and focus rings 3:1 (WCAG 1.4.3 and 1.4.11). Each check names the backgrounds a
// colour is drawn on: panels and the page, lists, a list row under the hover highlight, and the tints that mark a task
// found by search or changed on another device.
const backgrounds = colours => ({
  panel: colours['--panel'],
  page: colours['--paper'],
  list: colours['--surface'],
  'highlighted row': over(colours['--hover-highlight'], colours['--surface']),
  'search target': over(colours['--search-target-cue-fill'], colours['--surface']),
  'synced change': over(colours['--sync-change-cue-fill'], colours['--surface']),
});
const checks = [
  { role: '--ink', minimum: 4.5, on: ['panel', 'list', 'highlighted row', 'search target'] },
  { role: '--task-ink', minimum: 4.5, on: ['list', 'highlighted row', 'search target', 'synced change'] },
  { role: '--muted', minimum: 4.5, on: ['panel', 'list'] },
  { role: '--subtle', minimum: 4.5, on: ['panel'] },
  { role: '--task-detail-ink', minimum: 4.5, on: ['panel', 'list'] },
  { role: '--accent-text', minimum: 4.5, on: ['panel', 'list', 'highlighted row'] },
  { role: '--red-text', minimum: 4.5, on: ['panel', 'list', 'highlighted row'] },
  { role: '--green-text', minimum: 4.5, on: ['panel', 'list', 'highlighted row'] },
  { role: '--quiet-icon', minimum: 3, on: ['page'] },
  { role: '--field-line', minimum: 3, on: ['panel', 'page'] },
  { role: '--focus', minimum: 3, on: ['panel', 'list', 'highlighted row'] },
];
// Text drawn on a filled colour, such as a primary button or a search match.
const fills = [
  ['--primary-ink', '--primary-fill'],
  ['--danger-ink', '--danger'],
  ['--success-ink', '--success'],
  ['--warning-ink', '--warning'],
  ['--ink', '--success-fill'],
  ['--search-match-ink', '--search-match-fill'],
];

for (const palette of palettes) {
  test(`${palette} keeps its text, icons and edges readable`, () => {
    const colours = themeColours(palette);
    const on = backgrounds(colours);
    const failures = [];
    for (const { role, minimum, on: names } of checks) {
      assert.equal(colours[role]?.a, 1, `${role} is an opaque colour`);
      for (const name of names) {
        const ratio = contrast(colours[role], on[name]);
        if (ratio < minimum) failures.push(`${role} on ${name}: ${ratio.toFixed(2)}:1, needs ${minimum}:1`);
      }
    }
    for (const [ink, fill] of fills) {
      const ratio = contrast(colours[ink], over(colours[fill], colours['--panel']));
      if (ratio < 4.5) failures.push(`${ink} on ${fill}: ${ratio.toFixed(2)}:1, needs 4.5:1`);
    }
    assert.deepEqual(failures, [], `${palette} needs readable versions (--theme-*-text or strengths) for these`);
  });
}

test('every theme has colours, a name, and sets every colour the roles need', () => {
  const roles = palette => Object.keys(themeColours(palette)).filter(name => !name.startsWith('--theme-'));
  for (const palette of palettes) {
    assert.ok(block(`[data-palette="${palette}"]`), `${palette} has colours in styles.css`);
    assert.ok(t.colorThemes[palette], `${palette} has a name in text.js`);
    assert.deepEqual(roles(palette), roles(palettes[0]), `${palette} resolves every colour role`);
  }
});

// A preview of one theme sits inside the page of another, so a colour that only some themes set must be reset in the
// role layer, or a preview would show the page theme's value.
test('colours only some themes set are reset for previews', () => {
  const roles = block(':root,[data-palette]');
  const sets = palette => [...block(`[data-palette="${palette}"]`).matchAll(/(--theme-[\w-]+):/g)].map(match => match[1]);
  const everywhere = sets(palettes[0]).filter(name => palettes.every(palette => sets(palette).includes(name)));
  for (const name of new Set(palettes.flatMap(sets))) {
    if (!everywhere.includes(name)) assert.match(roles, new RegExp(`${name}:initial`), `${name} is reset in the role layer`);
  }
});

// Components take colour from the roles, never a theme's own colours or a fixed colour, so a new theme reaches all of
// them. Black and white stay allowed for shadows, masks, scrims and the image viewer, which look the same in every theme.
test('components use colour roles, not theme colours or fixed colours', () => {
  const colourLayers = new RegExp(String.raw`(?:^|\n)(?::root,\[data-palette\]|:root:not\(\[data-palette\]\)|\[data-palette="[\w-]+"\])\s*\{[^}]*\}`, 'g');
  const components = css.replace(colourLayers, '');
  const themeColour = components.match(/var\(--theme-(?!reveal-)[\w-]+/g);
  assert.equal(themeColour, null, 'theme colours used outside the role layer');
  const fixed = (components.match(/#[0-9a-f]{3,8}\b/gi) ?? [])
    .filter(hex => !/^#(?:0{3}|f{3})[0-9a-f]?$|^#(?:0{6}|f{6})(?:[0-9a-f]{2})?$/i.test(hex));
  assert.deepEqual(fixed, [], 'fixed colours outside the colour layers');
});
