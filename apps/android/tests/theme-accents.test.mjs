import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { colorThemes } from '../../../packages/board/src/theme.js';
import { ease, easeExit, easeMove } from '../../../packages/board/src/motion.js';
import { phoneLayout } from '../../../packages/board/src/platform.js';
import { syncThemes } from '../../../scripts/sync-themes.mjs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const loadCss = path => read(path).replace(/@import\s+['"]([^'"]+)['"]\s*;/g, (_, rel) => loadCss(new URL(rel, new URL(path, import.meta.url)).href));
const css = loadCss('../../../packages/board/src/styles.css');
const overlays = read('../app/src/main/res/values/theme_accents.xml');
const activity = read('../app/src/main/java/com/grupico/noticas/MainActivity.java');
const uiStyle = read('../app/src/main/java/com/grupico/noticas/UiStyle.java');
const styleName = palette => palette.split('-').map(part => part[0].toUpperCase() + part.slice(1)).join('');

test('all web and Android theme files stay in sync with packages/core/src/themes.json', () => {
  assert.deepEqual(syncThemes({ write: false }), []);
});

// What shows before a theme is chosen is written by hand in each of these, outside the generated sections.
test('the default themes and their startup colours match packages/core/src/themes.json everywhere', () => {
  const { defaults, themes } = JSON.parse(read('../../../packages/core/src/themes.json'));
  const light = themes.find(theme => theme.id === defaults.light);
  const dark = themes.find(theme => theme.id === defaults.dark);
  assert.equal(light?.mode, 'light');
  assert.equal(dark?.mode, 'dark');
  const has = (path, ...parts) => {
    const text = read(path).toLowerCase();
    for (const part of parts) assert.ok(text.includes(part.toLowerCase()), `${path} has ${part}`);
  };
  has('../../../packages/board/src/theme.js', `light: '${light.id}', dark: '${dark.id}'`);
  has('../../../crates/noticas-android/src/store/theme.rs', `light: "${light.id}"`, `dark: "${dark.id}"`);
  has('../app/src/main/java/com/grupico/noticas/MainActivity.java', `lightTheme = "${light.id}"`, `darkTheme = "${dark.id}"`, `byId("${light.id}")`);
  has('../app/src/main/java/com/grupico/noticas/ThemePalette.java', `ALL.get("${light.id}")`, `useDark ? "${dark.id}" : "${light.id}"`);
  has('../../../packages/board/src/styles/tokens-themes.css',
    ...['background', 'darkBackground', 'foreground', 'accent'].map(role => `light-dark(${light.colors[role]},${dark.colors[role]})`),
    `light-dark(${light.readable?.accentText ?? light.colors.accent},${dark.readable?.accentText ?? dark.colors.accent})`,
    `--theme-radius-control:${light.surface.radiusControl}px`);
  has('../../../packages/board/index.html', `content="${light.colors.darkBackground}"`, `content="${dark.colors.darkBackground}"`);
  has('../../web/manifest.webmanifest', `"background_color": "${dark.colors.darkBackground}"`, `"theme_color": "${dark.colors.darkBackground}"`);
  for (const [path, theme] of [['values', light], ['values-night', dark]]) {
    has(`../app/src/main/res/${path}/styles.xml`, `name="workspace_background">${theme.colors.darkBackground}<`,
      `colorAccent">${theme.readable?.accentText ?? theme.colors.accent}<`);
  }
});

test("Android's own controls take each theme's highlight colour and light or dark look", () => {
  for (const [mode, palettes] of Object.entries(colorThemes)) {
    for (const palette of palettes) {
      const block = css.match(new RegExp(`\\[data-palette="${palette}"\\] \\{([^}]*)\\}`))?.[1];
      assert.ok(block, `${palette} has colours in styles.css`);
      const colour = name => block.match(new RegExp(`--theme-${name}:(#[0-9a-f]{6})`, 'i'))?.[1];
      const highlight = (colour('accent-text') ?? colour('accent')).toUpperCase();

      const name = styleName(palette);
      const parent = mode === 'dark' ? 'Dark' : 'Light';
      const overlay = overlays.match(new RegExp(
        `<style name="ThemeOverlay\\.Noticas\\.${name}" parent="android:ThemeOverlay\\.Material\\.${parent}">\\s*`
        + '<item name="android:colorAccent">(#[0-9A-F]{6})</item>'))?.[1];
      assert.equal(overlay, highlight, `${palette}'s Android overlay`);
      assert.ok(activity.includes(`"${palette}", R.style.ThemeOverlay_Noticas_${name}`), `MainActivity maps ${palette}`);
    }
  }
});

test('motion curves in tokens-themes.css, motion.js and Android UiStyle.java stay in step', () => {
  const token = name => css.match(new RegExp(`${name}:\\s*([^;}\\n]+)`))?.[1].trim();
  const bezier = value => value.match(/cubic-bezier\(([^)]+)\)/)?.[1].split(',').map(Number);
  assert.equal(token('--ease'), ease);
  assert.equal(token('--ease-exit'), easeExit);
  assert.equal(token('--ease-move'), easeMove);

  const javaCurve = name => uiStyle.match(new RegExp(`${name}\\s*=\\s*new PathInterpolator\\(([^)]+)\\)`))?.[1]
    .split(',').map(part => Number(part.trim().replace(/f$/, '')));
  assert.deepEqual(javaCurve('EASE'), bezier(ease));
  assert.deepEqual(javaCurve('SHEET_EXIT'), bezier(easeExit));
  assert.deepEqual(javaCurve('EASE_MOVE'), bezier(easeMove));
});

test('corner preset IDs stay in sync across themes.json, Web UI, Android Settings, and Rust JNI', () => {
  const { corners } = JSON.parse(read('../../../packages/core/src/themes.json'));
  const expected = ['theme', ...Object.keys(corners)];

  const themeJs = read('../../../packages/board/src/theme.js');
  const jsOptions = [...(themeJs.match(/const cornerOptions = \[([^\]]+)\]/)?.[1] ?? '').matchAll(/'([^']+)'/g)].map(m => m[1]);
  assert.deepEqual(jsOptions, expected, 'theme.js cornerOptions');

  const appearanceJs = read('../../../packages/board/src/appearance.js');
  const iconKeys = [...(appearanceJs.match(/const cornerIcons = \{([^}]+)\}/)?.[1] ?? '').matchAll(/(\w+)\s*:/g)].map(m => m[1]);
  assert.deepEqual(iconKeys, expected, 'appearance.js cornerIcons');

  const textJs = read('../../../packages/board/src/text.js');
  const labelKeys = [...(textJs.match(/cornerModes:\s*\{([^}]+)\}/)?.[1] ?? '').matchAll(/(\w+)\s*:/g)].map(m => m[1]);
  assert.deepEqual(labelKeys, expected, 'text.js cornerModes');

  const settingsJava = read('../app/src/main/java/com/grupico/noticas/SettingsAndScreens.java');
  const javaIds = [...(settingsJava.match(/pageHeading\(ctx, p, fonts, "Corners"\)\);\s*body\.addView\(optionRow\(ctx, host,\s*new String\[\]\{([^}]+)\}/)?.[1] ?? '')
    .matchAll(/"([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(javaIds, expected, 'SettingsAndScreens.java Corners optionRow');

  const themeRs = read('../../../crates/noticas-android/src/store/theme.rs');
  const rustArms = [...(themeRs.match(/fn is_valid_corners[^{]*\{\s*matches!\(corners,\s*([^)]+)\)/)?.[1] ?? '')
    .matchAll(/"([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(rustArms, expected, 'theme.rs is_valid_corners');
});

test('platform.js phoneLayout matches the phone breakpoint in styles.css', () => {
  const normalized = text => text.replace(/\s+/g, '');
  assert.ok(normalized(css).includes(`@media${normalized(phoneLayout)}`), 'phoneLayout media query is present in styles.css');
});
