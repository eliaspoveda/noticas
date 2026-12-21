import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { colorThemes } from '../../../packages/board/src/theme.js';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const loadCss = path => read(path).replace(/@import\s+['"]([^'"]+)['"]\s*;/g, (_, rel) => loadCss(new URL(rel, new URL(path, import.meta.url)).href));
const css = loadCss('../../../packages/board/src/styles.css');
const overlays = read('../app/src/main/res/values/theme_accents.xml');
const activity = read('../app/src/main/java/com/grupico/noticas/MainActivity.java');
const styleName = palette => palette.split('-').map(part => part[0].toUpperCase() + part.slice(1)).join('');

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
