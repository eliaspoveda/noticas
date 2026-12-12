import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appearanceHTML } from '../src/appearance.js';
import { landingHeaderHTML } from '../src/landing.js';
import { colorThemes } from '../src/theme.js';
import { copy as t } from '../src/text.js';

test('the landing header offers the theme picker when scripts run, and omits it in static copy', () => {
  const interactive = landingHeaderHTML();
  assert.match(interactive, /<button[^>]*data-open-appearance[^>]*aria-haspopup="dialog"/);
  assert.ok(interactive.includes(`<span>${t.themes}</span>`));

  const withoutScripts = landingHeaderHTML({ signIn: false });
  assert.doesNotMatch(withoutScripts, /data-open-appearance/);
  assert.doesNotMatch(withoutScripts, /<button/);
});

test('the appearance dialog lists every theme and supports both settings back and standalone close controls', () => {
  const standalone = appearanceHTML({ headerClose: true, wide: true, titleId: 'signin-appearance-title' });
  assert.ok(standalone.includes('id="signin-appearance-title"'));
  assert.ok(standalone.includes('compact-dialog-wide'));
  assert.ok(standalone.includes('data-dialog-control="close"'));
  assert.ok(!standalone.includes('data-dialog-control="back"'));
  for (const mode of ['auto', 'light', 'dark']) {
    assert.ok(standalone.includes(`name="theme" value="${mode}"`), mode);
  }
  for (const [mode, palettes] of Object.entries(colorThemes)) {
    for (const palette of palettes) {
      assert.ok(standalone.includes(`name="${mode}-theme" value="${palette}"`), palette);
      assert.ok(standalone.includes(`data-palette="${palette}"`), palette);
    }
  }

  const inSettings = appearanceHTML();
  assert.ok(inSettings.includes('data-dialog-control="back"'));
  assert.ok(!inSettings.includes('data-dialog-control="close"'));
});
