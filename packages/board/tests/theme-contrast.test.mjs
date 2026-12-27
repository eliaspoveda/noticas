import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { colorThemes } from '../src/theme.js';
import { contrast, over, themeColors } from './theme-colors.mjs';

const themeManifest = JSON.parse(readFileSync(new URL('../../core/src/themes.json', import.meta.url), 'utf8'));
const manifestById = new Map(themeManifest.themes.map(entry => [entry.id, entry]));

// The contrast styles.css promises for every theme, measured from the theme's own colours. Text needs 4.5:1 and
// edges, icons and the focus ring 3:1 (WCAG 2.2 AA). A new theme that falls short on a line here needs a readable
// version of that colour, as the comment above the themes in styles.css describes.
const text = 4.5;
const edge = 3;

function shortfalls(palette, mode) {
  const { color, literal } = themeColors(palette);
  const panel = color('panel');
  const list = color('surface');
  const surfaces = {
    'the page': color('paper'),
    panels: panel,
    lists: list,
    'quiet list surfaces': color('surface-quiet'),
    'highlighted rows': over(color('hover-highlight'), list),
    'hovered controls': color('hover'),
    'selected items': color('selected'),
    'the open category': color('open-category'),
  };
  const surfaceSpec = manifestById.get(palette)?.surface;
  if (surfaceSpec?.paperGradientEnd) surfaces['the page gradient end'] = literal(surfaceSpec.paperGradientEnd);
  if (surfaceSpec?.surfaceGradientEnd) surfaces['lists gradient end'] = literal(surfaceSpec.surfaceGradientEnd);
  const found = [];
  const check = (name, foreground, where, least) => {
    for (const place of where) {
      const ratio = contrast(foreground, surfaces[place] ?? place.colour);
      if (ratio < least) found.push(`${name} on ${place.name ?? place}: ${ratio.toFixed(2)}:1, needs ${least}:1`);
    }
  };
  const fill = role => ({ name: `the ${role} fill`, colour: color(role) });

  check('Text', color('ink'), Object.keys(surfaces), text);
  check('Task titles', color('task-ink'), ['lists', 'highlighted rows', 'panels'], text);
  check('Secondary text', color('muted'), ['the page', 'panels', 'lists', 'highlighted rows', 'hovered controls'], text);
  check('Subtle text', color('subtle'), ['the page', 'panels', 'lists', 'quiet list surfaces'], text);
  check('Empty task fields', color('task-placeholder'), ['panels', 'lists'], text);
  check('Task details', color('task-detail-ink'), ['panels', 'lists', 'highlighted rows'], text);
  for (const [name, role] of [['Accent text', 'accent-text'], ['Red text', 'red-text'], ['Green text', 'green-text']]) {
    check(name, color(role), ['the page', 'panels', 'lists', 'quiet list surfaces', 'highlighted rows'], text);
  }
  check('Field borders', color('field-line'), ['the page', 'lists'], edge);
  check('Quiet icons', color('quiet-icon'), ['the page', 'lists'], edge);
  check("The open category's icon", color('accent-text'), ['the open category'], edge);
  check('Quiet text', color('quiet-text'), ['the page', 'panels'], text);
  check('The focus ring', color('focus'), ['the page', 'panels', 'lists', 'highlighted rows'], edge);

  check('Text on the main button', color('primary-ink'), [fill('primary-fill')], text);
  // The main button is a faint tint over a panel or the page in most themes, and solid in others.
  for (const place of ['panels', 'the page']) {
    for (const role of ['button-fill', 'button-fill-hover']) {
      check('Text on a main button', color('button-ink'), [{ name: `the ${role} on ${place}`, colour: over(color(role), surfaces[place]) }], text);
    }
  }
  check('Text on a chosen option', color('ink'), [
    { name: 'the chosen fill on panels', colour: over(color('chosen-fill'), panel) },
    { name: 'the chosen icon fill on panels', colour: over(color('chosen-icon-fill'), panel) },
  ], text);
  // The sidebar, which a theme can colour apart from the page.
  const sidebar = { name: 'the sidebar', colour: color('sidebar-fill') };
  const pointedAt = { name: 'a hovered category', colour: over(color('sidebar-highlight'), sidebar.colour) };
  const open = { name: "the sidebar's open category", colour: color('sidebar-open-category') };
  check('Text', color('sidebar-ink'), [sidebar, pointedAt, open], text);
  check('Quiet text', color('sidebar-quiet-text'), [sidebar], text);
  check('Subtle text', color('sidebar-subtle'), [sidebar], text);
  check('Quiet icons', color('sidebar-quiet-icon'), [sidebar], edge);
  check("The open category's icon", color('sidebar-accent-text'), [open], edge);
  check('The focus ring', color('sidebar-focus'), [sidebar], edge);
  check('Text on a delete button', color('danger-ink'), [fill('danger')], text);
  check('Text on a success mark', color('success-ink'), [fill('success')], text);
  check('Text on a warning', color('warning-ink'), [fill('warning')], text);
  check('Text on a success notice', color('ink'), [fill('success-fill')], text);
  // Fills behind the main text: the accent tints, a selected task, and the tint of a warning about deleting.
  const tinted = (role, place) => ({ name: `the ${role} fill on ${place}`, colour: over(color(role), surfaces[place]) });
  check('Text', color('ink'), ['panels', 'lists'].flatMap(place => [tinted('accent-tint', place), tinted('accent-tint-strong', place)]), text);
  check('Task titles', color('task-ink'), [fill('accent-selected')], text);
  check('Text', color('ink'), [tinted('danger-tint', 'panels')], text);
  check('Secondary text', color('muted'), [tinted('danger-tint', 'panels')], text);
  check('Text on the main button when pressed', color('primary-ink'), [fill('primary-fill-pressed')], text);
  check('A search match', color('search-match-ink'), [fill('search-match-fill')], text);
  // The brief tints that mark a task found by search or changed on another device.
  check('Task titles', color('task-ink'), [
    { name: 'the search target tint', colour: over(color('search-target-cue-fill'), list) },
    { name: 'the synced change tint', colour: over(color('sync-change-cue-fill'), list) },
  ], text);

  // Secondary and subtle text step down from the main text, never past it.
  const onPanel = role => contrast(color(role), panel);
  if (!(onPanel('ink') >= onPanel('muted') && onPanel('muted') >= onPanel('subtle'))) {
    found.push('Secondary and subtle text should each be no stronger than the text above them');
  }
  const darkText = contrast(literal('#000'), panel) > contrast(literal('#fff'), panel);
  if (darkText !== (mode === 'light')) found.push(`Its background is not ${mode}, but it is listed as a ${mode} theme`);
  return found;
}

for (const [mode, palettes] of Object.entries(colorThemes)) {
  for (const palette of palettes) {
    test(`${palette} keeps text, edges and the focus ring readable`, () => {
      assert.deepEqual(shortfalls(palette, mode), []);
    });
  }
}

// Omarchy's own colours leave some themes short on these, but the defaults are ours to set.
test('the default themes also keep a selected task and quiet icons on highlighted rows readable', () => {
  for (const palette of [themeManifest.defaults.light, themeManifest.defaults.dark]) {
    const { color } = themeColors(palette);
    for (const role of ['task-ink', 'task-detail-ink', 'muted', 'accent-text', 'red-text', 'green-text']) {
      const ratio = contrast(color(role), color('accent-selected'));
      assert.ok(ratio >= text, `${palette}: ${role} on a selected task is ${ratio.toFixed(2)}:1, needs ${text}:1`);
    }
    const ratio = contrast(color('quiet-icon'), over(color('hover-highlight'), color('surface')));
    assert.ok(ratio >= edge, `${palette}: quiet icons on highlighted rows are ${ratio.toFixed(2)}:1, need ${edge}:1`);
  }
});

// CIE lightness, from 0 for black to 100 for white: near black, a contrast ratio hides how close two colours look.
function lightness(colour) {
  const luminance = contrast(colour, [0, 0, 0, 1]) * .05 - .05;
  return luminance > 216 / 24389 ? 116 * Math.cbrt(luminance) - 16 : luminance * 24389 / 27;
}

test('hover highlights show on lists and the page, and stay weaker than the open category, in every theme', () => {
  for (const palette of Object.values(colorThemes).flat()) {
    const { color } = themeColors(palette);
    const step = (colour, place) => Math.abs(lightness(colour) - lightness(color(place)));
    const hovered = place => step(over(color('hover-highlight'), color(place)), place);
    for (const [place, name] of [['surface', 'lists'], ['paper', 'the page']]) {
      assert.ok(hovered(place) >= 7, `${palette}: the hover highlight is only ${hovered(place).toFixed(1)} from ${name}, too faint to show`);
    }
    const lead = step(color('open-category'), 'paper') - hovered('paper');
    assert.ok(lead >= 2.5, `${palette}: the open category is only ${lead.toFixed(1)} stronger than a hovered one`);
    const inSidebar = step(over(color('sidebar-highlight'), color('sidebar-fill')), 'sidebar-fill');
    assert.ok(inSidebar >= 7, `${palette}: the hover highlight is only ${inSidebar.toFixed(1)} from the sidebar, too faint to show`);
    const sidebarLead = step(color('sidebar-open-category'), 'sidebar-fill') - inSidebar;
    assert.ok(sidebarLead >= 2.5, `${palette}: the sidebar's open category is only ${sidebarLead.toFixed(1)} stronger than a hovered one`);
  }
});

test("a chosen option without an edge shows by its fill alone, in Noticas's own themes only", () => {
  for (const palette of Object.values(colorThemes).flat()) {
    const { color } = themeColors(palette);
    const edged = color('chosen-line')[3] > 0;
    assert.equal(edged, !manifestById.get(palette).noticas, palette);
    if (edged) continue;
    const gap = Math.abs(lightness(over(color('chosen-fill'), color('panel'))) - lightness(color('panel')));
    assert.ok(gap >= 7, `${palette}: a chosen option is only ${gap.toFixed(1)} from the panel, too faint without an edge`);
  }
});

test('main buttons shift visibly on hover and press without stacking the generic hover highlight', () => {
  assert.match(css, /:where\(button:not\(\.primary-button,/);
  for (const palette of Object.values(colorThemes).flat()) {
    const { color } = themeColors(palette);
    const rest = lightness(over(color('button-fill'), color('panel')));
    const hovered = lightness(over(color('button-fill-hover'), color('panel')));
    const delta = Math.abs(hovered - rest);
    assert.ok(delta >= 1.5, `${palette}: main button hover fill is only ${delta.toFixed(2)} L* from rest`);
  }
});

test('lists stand out from the page behind them, and fields show on lists, in every theme', () => {
  for (const palette of Object.values(colorThemes).flat()) {
    const { color } = themeColors(palette);
    const gap = lightness(color('surface')) - lightness(color('paper'));
    assert.ok(gap >= 3.4, `${palette}: lists are only ${gap.toFixed(1)} lighter than the page, too close to stand out`);
    assert.ok(contrast(color('hover'), color('surface')) >= 1.08, `${palette}: its lighter background is too close to its background`);
  }
});

// Fading a chosen item fades its fill and its text together, which leaves the text unreadable.
test('a chosen past day or time keeps its full colours', () => {
  assert.match(css, /\.reminder-calendar button\.is-past:disabled:not\(\[aria-current="date"\]\)\s*\{[^}]*opacity:\.45/);
  assert.match(css, /\.reminder-clock button\.is-past:disabled:not\(\[aria-checked="true"\]\)\s*\{[^}]*opacity:\.45/);
  assert.match(css, /:is\(\.reminder-calendar button\[aria-current="date"\],\.reminder-clock button\[aria-checked="true"\]\):disabled\s*\{\s*opacity:1\s*\}/);
});

test('an open archived category keeps a readable name and icon in every theme', () => {
  assert.doesNotMatch(css, /-archived \.(?:category|list-tab)-name[^{}]*\{[^}]*opacity/);
  const opacity = Number(css.match(/:is\(\.category-tab-archived,\.category-bar-tab-archived\) \.category-icon\s*\{\s*opacity:([\d.]+)/)?.[1]);
  for (const palette of Object.values(colorThemes).flat()) {
    const { color } = themeColors(palette);
    for (const [inkRole, openRole] of [['ink', 'open-category'], ['sidebar-ink', 'sidebar-open-category']]) {
      const [red, green, blue] = color(inkRole);
      const ratio = contrast(over([red, green, blue, opacity], color(openRole)), color(openRole));
      assert.ok(ratio >= edge, `${palette}: archived icon (${inkRole} on ${openRole}) is ${ratio.toFixed(2)}:1, needs ${edge}:1`);
    }
  }
});

test('contrast and colour mixes are measured as WCAG and browsers define them', () => {
  const { literal } = themeColors(colorThemes.light[0]);
  assert.equal(contrast(literal('#000'), literal('#fff')).toFixed(2), '21.00');
  assert.equal(contrast(literal('#777'), literal('#fff')).toFixed(2), '4.48');
  assert.deepEqual(literal('color-mix(in srgb,#fff 25%,#000)'), [.25, .25, .25, 1]);
  assert.deepEqual(over(literal('color-mix(in srgb,#fff 10%,transparent)'), literal('#000')).map(part => Number(part.toFixed(4))), [.1, .1, .1, 1]);
});

const loadCss = url => readFileSync(url, 'utf8')
  .replace(/@import\s+['"]([^'"]+)['"]\s*;/g, (_, rel) => loadCss(new URL(rel, url)));
const css = loadCss(new URL('../src/styles.css', import.meta.url)).replace(/\/\*[\s\S]*?\*\//g, '');
const palettes = Object.values(colorThemes).flat();
const block = selector => css.match(new RegExp(`(?:^|\\n)${selector.replace(/[[\]()]/g, '\\$&')}\\s*\\{([^}]*)\\}`))?.[1];

// A preview of one theme sits inside the page of another, so a colour that only some themes set must be reset in the
// role layer, or the preview would show the page theme's value.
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
  const colourLayers = /(?:^|\n)(?::root,\[data-palette\]|:root:not\(\[data-palette\]\)|\[data-palette="[\w-]+"\])\s*\{[^}]*\}/g;
  const components = css.replace(colourLayers, '');
  assert.deepEqual(components.match(/var\(--theme-(?!reveal-)[\w-]+/g) ?? [], [], 'theme colours used outside the role layer');
  const fixed = (components.match(/#[0-9a-f]{3,8}\b/gi) ?? [])
    .filter(hex => !/^#(?:0{3}|f{3})[0-9a-f]?$|^#(?:0{6}|f{6})(?:[0-9a-f]{2})?$/i.test(hex));
  assert.deepEqual(fixed, [], 'fixed colours outside the colour layers');
});
