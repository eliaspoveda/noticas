import assert from 'node:assert/strict';
import test from 'node:test';

const stored = new Map();
const dataset = {};
const listeners = new Map();
let throwOnSet = false;
let cssVars = {
  '--paper': '#f2f3f6',
  '--theme-background': '#ffffff',
  '--theme-accent': '#2546e8',
  '--accent-text': '#2546e8',
};
const faviconLink = {
  href: './favicon.svg',
  getAttribute(name) { return name === 'href' ? this.href : null; },
};

globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
globalThis.getComputedStyle = () => ({ getPropertyValue: name => cssVars[name] ?? '' });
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
  querySelector: selector => (selector === 'link[rel="icon"]' ? faviconLink : null),
  querySelectorAll: () => [],
  addEventListener() {},
  dispatchEvent() { return true; },
};

const { currentAppearance, faviconDataUrl, initializeTheme, selectColorTheme, selectFavicon, selectMode } = await import('../src/theme.js');
const { appearanceHTML } = await import('../src/appearance.js');
const key = 'noticas.favicon.v1';

test('favicon stays default by default, and unexpected stored values fall back to false', () => {
  stored.clear();
  faviconLink.href = './favicon.svg';
  initializeTheme();
  assert.equal(currentAppearance().favicon, false);
  assert.equal(faviconLink.href, './favicon.svg');
  assert.doesNotMatch(appearanceHTML(), /id="favicon-toggle"[^>]*checked/);

  for (const value of ['', 'yes', '1']) {
    stored.set(key, value);
    initializeTheme();
    assert.equal(currentAppearance().favicon, false, value);
    assert.equal(faviconLink.href, './favicon.svg', value);
  }
});

test('toggling match favicon updates the icon for light Noticas and dark/Omarchy themes and restores default when off', () => {
  stored.clear();
  faviconLink.href = './favicon.svg';
  cssVars = {
    '--paper': '#faf2f5',
    '--theme-background': '#ffffff',
    '--theme-accent': '#ec4d8f',
    '--accent-text': '#ba1459',
  };
  initializeTheme();
  selectMode('light', null, () => {});
  selectColorTheme('light', 'miri-rosa', null, () => {});
  assert.equal(faviconLink.href, './favicon.svg');

  let saved = null;
  selectFavicon(true, ok => { saved = ok; });
  assert.equal(saved, true);
  assert.equal(stored.get(key), 'true');
  assert.equal(currentAppearance().favicon, true);
  assert.equal(faviconLink.href, faviconDataUrl('#ec4d8f', '#ffffff'));
  assert.match(appearanceHTML(), /id="favicon-toggle"[^>]*checked/);

  cssVars = {
    '--paper': '#13141c',
    '--theme-background': '#1a1b26',
    '--theme-accent': '#7aa2f7',
    '--accent-text': '#7aa2f7',
  };
  selectMode('dark', null, () => {});
  selectColorTheme('dark', 'tokyo-night', null, () => {});
  assert.equal(faviconLink.href, faviconDataUrl('#1a1b26', '#7aa2f7'));

  selectFavicon(false, ok => { saved = ok; });
  assert.equal(saved, true);
  assert.equal(stored.get(key), 'false');
  assert.equal(faviconLink.href, './favicon.svg');
});

test('when storage fails, favicon toggle still applies for the session and reports false', () => {
  stored.clear();
  faviconLink.href = './favicon.svg';
  initializeTheme();
  throwOnSet = true;
  try {
    let saved = null;
    selectFavicon(true, ok => { saved = ok; });
    assert.equal(saved, false);
    assert.equal(currentAppearance().favicon, true);
    assert.ok(faviconLink.href.startsWith('data:image/svg+xml,'));
  } finally {
    throwOnSet = false;
  }
});

test('cross-tab storage updates sync the favicon preference', () => {
  stored.clear();
  faviconLink.href = './favicon.svg';
  initializeTheme();
  stored.set(key, 'true');
  listeners.get('storage')({ storageArea: globalThis.window.localStorage, key });
  assert.equal(currentAppearance().favicon, true);
  assert.ok(faviconLink.href.startsWith('data:image/svg+xml,'));
});
