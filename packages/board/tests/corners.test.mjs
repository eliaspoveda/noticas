import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const stored = new Map();
const dataset = {};
const listeners = new Map();
let throwOnSet = false;

globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
globalThis.getComputedStyle = () => ({ getPropertyValue: () => '#e3e4e8' });
globalThis.window = {
  localStorage: {
    getItem: key => stored.get(key) ?? null,
    setItem(key, value) {
      if (throwOnSet) throw new Error('quota');
      stored.set(key, String(value));
    },
  },
  addEventListener(type, fn) {
    listeners.set(type, fn);
  },
};
globalThis.document = {
  documentElement: { dataset, classList: { add() {}, remove() {} }, style: { setProperty() {}, removeProperty() {} } },
  querySelectorAll: () => [],
  addEventListener() {},
  dispatchEvent() { return true; },
};

const { currentAppearance, initializeTheme, selectCorners } = await import('../src/theme.js');
const { appearanceHTML } = await import('../src/appearance.js');
const key = 'noticas.corners.v2';

test('corners follow the theme by default, and unexpected stored values fall back to theme', () => {
  stored.clear();
  delete dataset.corners;
  initializeTheme();
  assert.equal(currentAppearance().corners, 'theme');
  assert.equal(dataset.corners, undefined);

  for (const value of ['', 'square', 'yes']) {
    stored.set(key, value);
    initializeTheme();
    assert.equal(currentAppearance().corners, 'theme', value);
    assert.equal(dataset.corners, undefined, value);
  }
});

test('choosing Theme, Sharp, or Rounded persists the choice, updates data-corners, and reflects in Appearance HTML', () => {
  stored.clear();
  delete dataset.corners;
  initializeTheme();

  let saved = null;
  selectCorners('rounded', ok => { saved = ok; });
  assert.equal(saved, true);
  assert.equal(stored.get(key), 'rounded');
  assert.equal(currentAppearance().corners, 'rounded');
  assert.equal(dataset.corners, 'rounded');
  assert.match(appearanceHTML(), /name="corners" value="rounded"[^>]*checked/);

  selectCorners('sharp', ok => { saved = ok; });
  assert.equal(saved, true);
  assert.equal(stored.get(key), 'sharp');
  assert.equal(currentAppearance().corners, 'sharp');
  assert.equal(dataset.corners, 'sharp');
  assert.match(appearanceHTML(), /name="corners" value="sharp"[^>]*checked/);

  selectCorners('theme', ok => { saved = ok; });
  assert.equal(saved, true);
  assert.equal(stored.get(key), 'theme');
  assert.equal(currentAppearance().corners, 'theme');
  assert.equal(dataset.corners, undefined);
  assert.match(appearanceHTML(), /name="corners" value="theme"[^>]*checked/);
});

test('Rounder is kept like the other choices and gives any theme the Violet themes\' radii', () => {
  stored.clear();
  delete dataset.corners;
  initializeTheme();
  selectCorners('rounder', () => {});
  assert.equal(stored.get(key), 'rounder');
  assert.equal(dataset.corners, 'rounder');
  initializeTheme();
  assert.equal(currentAppearance().corners, 'rounder');
  assert.match(appearanceHTML(), /name="corners" value="rounder"[^>]*checked/);

  const { corners, themes } = JSON.parse(readFileSync(new URL('../../core/src/themes.json', import.meta.url), 'utf8'));
  const css = readFileSync(new URL('../src/styles/tokens-themes.css', import.meta.url), 'utf8');
  for (const [name, radii] of Object.entries(corners)) {
    const rule = css.match(new RegExp(`:root\\[data-corners="${name}"\\],:root\\[data-corners="${name}"\\] \\[data-palette\\] \\{([^}]*)\\}`))?.[1];
    assert.ok(rule, `missing data-corners="${name}" CSS rule`);
    for (const part of ['Control', 'Card', 'Panel', 'Chip', 'Check']) {
      assert.match(rule, new RegExp(`--radius-${part.toLowerCase()}:${radii[`radius${part}`]}px`), `${name} ${part}`);
    }
  }
  const rounderRule = css.match(/:root\[data-corners="rounder"\],:root\[data-corners="rounder"\] \[data-palette\] \{([^}]*)\}/)?.[1];
  for (const { surface } of themes.filter(({ id }) => id.startsWith('violet-'))) {
    for (const part of ['Control', 'Card', 'Panel', 'Chip', 'Check']) {
      assert.match(rounderRule, new RegExp(`--radius-${part.toLowerCase()}:${surface[`radius${part}`]}px`), part);
    }
  }
});

test('when storage fails, the corner override still applies for the session and reports false', () => {
  stored.clear();
  delete dataset.corners;
  initializeTheme();
  throwOnSet = true;
  try {
    let saved = null;
    selectCorners('rounded', ok => { saved = ok; });
    assert.equal(saved, false);
    assert.equal(currentAppearance().corners, 'rounded');
    assert.equal(dataset.corners, 'rounded');
  } finally {
    throwOnSet = false;
  }
});

test('cross-tab storage updates sync the corners preference', () => {
  stored.clear();
  delete dataset.corners;
  initializeTheme();
  stored.set(key, 'sharp');
  listeners.get('storage')({ storageArea: globalThis.window.localStorage, key });
  assert.equal(currentAppearance().corners, 'sharp');
  assert.equal(dataset.corners, 'sharp');
});

test('Appearance orders Mode, Themes, Corners, Font, and keeps Omarchy themes closed with a summary', () => {
  stored.clear();
  initializeTheme();
  const html = appearanceHTML();
  const pos = id => html.indexOf(`id="${id}"`);
  assert.ok(pos('theme-label') < pos('themes-label'), 'Mode before Themes');
  assert.ok(pos('themes-label') < pos('omarchy-themes-label'), 'Themes before Omarchy themes');
  assert.ok(pos('omarchy-themes-label') < pos('corners-label'), 'Omarchy themes before Corners');
  assert.ok(pos('corners-label') < pos('font-label'), 'Corners before Font');
  assert.ok(pos('font-label') < pos('favicon-label'), 'Font before favicon');
  assert.match(html, /id="corners-picker"[\s\S]*?<span>Default<\/span>/);
  assert.match(html, /id="font-picker"[\s\S]*?<span>Default<\/span>/);

  const themesIn = fragment => [...fragment.matchAll(/name="(?:light|dark)-theme" value="([^"]+)"/g)].map(match => match[1]);
  const [own, omarchy] = html.split('<details class="omarchy-themes"');
  assert.deepEqual(themesIn(own), ['noticas-light', 'miri-rosa', 'violet-light', 'poppy-light', 'noticas-dark', 'violet-dark', 'poppy-dark']);
  assert.equal(themesIn(omarchy).length, 24);
  assert.doesNotMatch(omarchy, /^ open/);
  assert.match(html, /class="settings-value omarchy-themes-value">24<\/span>/);

  // Even when an Omarchy theme is active, the section stays closed and names the active theme(s).
  stored.set('noticas.dark-theme.v2', 'tokyo-night');
  initializeTheme();
  const withDarkOmarchy = appearanceHTML();
  assert.match(withDarkOmarchy, /<details class="omarchy-themes">/);
  assert.match(withDarkOmarchy, /class="settings-value omarchy-themes-value">Tokyo Night<\/span>/);

  // In Light mode, a dark Omarchy theme is not in use, so the row shows the count of light Omarchy themes.
  stored.set('noticas.theme.v1', 'light');
  initializeTheme();
  const inLight = appearanceHTML();
  assert.match(inLight, /<details class="omarchy-themes">/);
  assert.match(inLight, /class="settings-value omarchy-themes-value">5<\/span>/);
});

test('existing v1 appearance choices reset to Noticas defaults while keeping mode', () => {
  stored.clear();
  stored.set('noticas.theme.v1', 'dark');
  stored.set('noticas.light-theme.v1', 'rose-pine');
  stored.set('noticas.dark-theme.v1', 'gruvbox');
  stored.set('noticas.corners.v1', 'sharp');
  stored.set('noticas.font.v1', 'mono');
  initializeTheme();
  assert.deepEqual(currentAppearance(), {
    mode: 'dark',
    light: 'noticas-light',
    dark: 'noticas-dark',
    corners: 'theme',
    font: 'theme',
    favicon: false,
  });
  assert.equal(dataset.palette, 'noticas-dark');
  assert.equal(dataset.corners, undefined);
  assert.equal(dataset.font, undefined);

  // Once the user picks choices again, the v2 values persist.
  stored.set('noticas.dark-theme.v2', 'gruvbox');
  stored.set('noticas.corners.v2', 'sharp');
  stored.set('noticas.font.v2', 'mono');
  initializeTheme();
  assert.equal(currentAppearance().dark, 'gruvbox');
  assert.equal(currentAppearance().corners, 'sharp');
  assert.equal(currentAppearance().font, 'mono');
  assert.equal(dataset.palette, 'gruvbox');
});

test('scrollbars, list tab underlines, and drag ghosts follow corner radius tokens', () => {
  const chromeCss = readFileSync(new URL('../src/styles/chrome.css', import.meta.url), 'utf8');
  const desktopCss = readFileSync(new URL('../src/styles/desktop.css', import.meta.url), 'utf8');
  const dialogsCss = readFileSync(new URL('../src/styles/dialogs.css', import.meta.url), 'utf8');

  assert.match(chromeCss, /\.list-tab-indicator\s*\{[^}]*border-radius:var\(--radius-chip\)\s+var\(--radius-chip\)\s+0\s+0/);
  assert.match(chromeCss, /\.list-scrollbar::-moz-range-thumb\s*\{[^}]*border-radius:calc\(var\(--radius-chip\)\s*\*\s*999\)/);
  assert.match(chromeCss, /\.category-tabs::-webkit-scrollbar-thumb\s*\{[^}]*border-radius:calc\(var\(--radius-chip\)\s*\*\s*999\)/);
  assert.match(chromeCss, /\.category-tab\.drag-ghost\s*\{[^}]*border-radius:var\(--radius-control\)/);
  assert.match(desktopCss, /\n {2}\.task-search\s*\{[^}]*overflow:hidden;[^}]*border-radius:var\(--radius-panel\)/);
  assert.match(dialogsCss, /\.list\.drag-ghost::before,\.list\.drag-ghost::after\s*\{[^}]*border-radius:var\(--radius-card\)/);
  assert.match(dialogsCss, /\.list-head::before\s*\{[^}]*border-radius:var\(--radius-card\)/);
  assert.match(dialogsCss, /\.board>\.list::after\s*\{[^}]*border:2px solid color-mix\(in srgb,var\(--accent\) 45%,var\(--paper\)\)[^}]*border-radius:var\(--radius-card\)/);
});

test('Noticas themes default to rounder radii, and Poppy and Solitude themes to rounded radii, with round checkboxes in Poppy in CSS tokens', () => {
  const themesCss = readFileSync(new URL('../src/styles/tokens-themes.css', import.meta.url), 'utf8');
  // 12px is over half of any checkbox, which makes Poppy's circles.
  for (const [palette, check] of [['solitude', 4], ['poppy-light', 12], ['poppy-dark', 12]]) {
    assert.match(
      themesCss,
      new RegExp(`\\[data-palette="${palette}"\\]\\s*\\{[^}]*--theme-radius-control:6px;\\s*--theme-radius-card:6px;\\s*--theme-radius-panel:6px;\\s*--theme-radius-chip:4px;\\s*--theme-radius-check:${check}px`),
    );
  }
  for (const palette of ['noticas-light', 'noticas-dark', 'miri-rosa', 'violet-light', 'violet-dark']) {
    assert.match(
      themesCss,
      new RegExp(`\\[data-palette="${palette}"\\]\\s*\\{[^}]*--theme-radius-control:12px;\\s*--theme-radius-card:12px;\\s*--theme-radius-panel:16px;\\s*--theme-radius-chip:6px;\\s*--theme-radius-check:4px`),
    );
  }
});

test("the landing page's sample board follows corner radius tokens", () => {
  const landingCss = readFileSync(new URL('../src/styles/landing-auth.css', import.meta.url), 'utf8');
  for (const [selector, token] of [
    ['\\.landing-header \\.landing-get-app', 'control'], ['\\.landing-demo-tab,\\.landing-demo-tool', 'control'],
    ['\\.landing-demo-tasks', 'card'], ['\\.landing-demo-add,\\.landing-demo-completed', 'card'], ['\\.landing-demo-note', 'card'],
    ['\\.landing-demo-ghost', 'card'], ['\\.landing-demo-box', 'check'],
  ]) assert.match(landingCss, new RegExp(`\\n${selector}\\s*\\{[^}]*border-radius:var\\(--radius-${token}\\)`), selector);
});

test('sync conflict review elements follow corner radius tokens', () => {
  const landingCss = readFileSync(new URL('../src/styles/landing-auth.css', import.meta.url), 'utf8');
  for (const [selector, token] of [
    ['\\.sync-summary-side', 'card'],
    ['\\.sync-pick-all \\.text-button', 'control'],
    ['\\.sync-change-options label', 'control'],
    ['\\.sync-diff-side', 'control'],
  ]) assert.match(landingCss, new RegExp(`\\n${selector}\\s*\\{[^}]*border-radius:var\\(--radius-${token}\\)`), selector);
});

test('pressed highlights follow corner radius tokens on web and Android', () => {
  const boardCss = readFileSync(new URL('../src/styles/board.css', import.meta.url), 'utf8');
  const chromeCss = readFileSync(new URL('../src/styles/chrome.css', import.meta.url), 'utf8');
  const dialogsCss = readFileSync(new URL('../src/styles/dialogs.css', import.meta.url), 'utf8');
  const uiStyleJava = readFileSync(new URL('../../../apps/android/app/src/main/java/com/grupico/noticas/UiStyle.java', import.meta.url), 'utf8');
  const settingsJava = readFileSync(new URL('../../../apps/android/app/src/main/java/com/grupico/noticas/SettingsAndScreens.java', import.meta.url), 'utf8');

  assert.match(boardCss, /:where\([\s\S]*?button:enabled:not\([\s\S]*?\):active\s*\{\s*--hover-highlight-opacity:1\s*\}/);
  assert.doesNotMatch(boardCss, /\.search-history-row::after\s*\{\s*border-radius:0\s*\}/);
  assert.match(dialogsCss, /\.compact-dialog-heading>\.icon-button\s*\{[^}]*border-radius:var\(--radius-control\)/);
  assert.match(dialogsCss, /\.share-person-highlight\s*\{[^}]*border-radius:var\(--radius-control\)/);
  assert.match(chromeCss, /\.search-result\s*\{[^}]*border-radius:var\(--radius-control\)/);
  assert.match(chromeCss, /\[data-action="search\.clear-recent"\]\s*\{[^}]*border-radius:var\(--radius-control\)/);
  assert.doesNotMatch(chromeCss, /\[data-action="search\.open"\]::after\s*\{\s*border-radius:0\s*\}/);

  assert.doesNotMatch(uiStyleJava, /\bstatic\s+Drawable\s+pressedBg\s*\(/);
  assert.match(settingsJava, /pressedBackground\s*\(\s*Context\s+ctx,\s*ThemePalette\s+p\s*\)\s*\{\s*return\s+UiStyle\.pressedControl\s*\(\s*ctx,\s*p\s*\);/);
});
