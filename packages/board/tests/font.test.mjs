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

const { currentAppearance, initializeTheme, selectFont } = await import('../src/theme.js');
const { appearanceHTML } = await import('../src/appearance.js');
const key = 'noticas.font.v2';

test('font follows the theme by default, and unexpected stored values fall back to theme', () => {
  stored.clear();
  delete dataset.font;
  initializeTheme();
  assert.equal(currentAppearance().font, 'theme');
  assert.equal(dataset.font, undefined);

  for (const value of ['', 'serif', 'yes']) {
    stored.set(key, value);
    initializeTheme();
    assert.equal(currentAppearance().font, 'theme', value);
    assert.equal(dataset.font, undefined, value);
  }
});

test('choosing Theme, Mono, or Sans persists the choice, updates data-font, and reflects in Appearance HTML', () => {
  stored.clear();
  delete dataset.font;
  initializeTheme();

  let saved = null;
  selectFont('sans', ok => { saved = ok; });
  assert.equal(saved, true);
  assert.equal(stored.get(key), 'sans');
  assert.equal(currentAppearance().font, 'sans');
  assert.equal(dataset.font, 'sans');
  assert.match(appearanceHTML(), /name="font" value="sans"[^>]*checked/);

  selectFont('mono', ok => { saved = ok; });
  assert.equal(saved, true);
  assert.equal(stored.get(key), 'mono');
  assert.equal(currentAppearance().font, 'mono');
  assert.equal(dataset.font, 'mono');
  assert.match(appearanceHTML(), /name="font" value="mono"[^>]*checked/);

  selectFont('theme', ok => { saved = ok; });
  assert.equal(saved, true);
  assert.equal(stored.get(key), 'theme');
  assert.equal(currentAppearance().font, 'theme');
  assert.equal(dataset.font, undefined);
  assert.match(appearanceHTML(), /name="font" value="theme"[^>]*checked/);
});

test('when storage fails, the font override still applies for the session and reports false', () => {
  stored.clear();
  delete dataset.font;
  initializeTheme();
  throwOnSet = true;
  try {
    let saved = null;
    selectFont('sans', ok => { saved = ok; });
    assert.equal(saved, false);
    assert.equal(currentAppearance().font, 'sans');
    assert.equal(dataset.font, 'sans');
  } finally {
    throwOnSet = false;
  }
});

test('cross-tab storage updates sync the font preference', () => {
  stored.clear();
  delete dataset.font;
  initializeTheme();
  stored.set(key, 'mono');
  listeners.get('storage')({ storageArea: globalThis.window.localStorage, key });
  assert.equal(currentAppearance().font, 'mono');
  assert.equal(dataset.font, 'mono');
});

test('Noticas themes default to Inter in CSS tokens and user overrides set data-font rules', () => {
  const themesCss = readFileSync(new URL('../src/styles/tokens-themes.css', import.meta.url), 'utf8');
  assert.match(themesCss, /font-family:"Inter"/);
  const jetBrainsFaces = themesCss.match(/@font-face\s*\{[^}]*font-family:"JetBrains Mono"[^}]*\}/g) ?? [];
  assert.equal(jetBrainsFaces.length, 6);
  for (const face of jetBrainsFaces) {
    assert.match(face, /ascent-override:106%/);
    assert.match(face, /descent-override:26%/);
    assert.match(face, /line-gap-override:0%/);
  }
  for (const palette of ['noticas-light', 'noticas-dark', 'miri-rosa', 'violet-light', 'violet-dark', 'poppy-light', 'poppy-dark']) {
    assert.match(
      themesCss,
      new RegExp(`\\[data-palette="${palette}"\\]\\s*\\{[^}]*--theme-font:var\\(--font-sans\\);\\s*--theme-font-scale:1px`),
    );
  }
  assert.match(themesCss, /:root\[data-font="mono"\],:root\[data-font="mono"\]\s+\[data-palette\]\s*\{[^}]*--font:var\(--font-mono\);\s*--font-scale:0px/);
  assert.match(themesCss, /:root\[data-font="sans"\],:root\[data-font="sans"\]\s+\[data-palette\]\s*\{[^}]*--font:var\(--font-sans\);\s*--font-scale:1px/);
});
