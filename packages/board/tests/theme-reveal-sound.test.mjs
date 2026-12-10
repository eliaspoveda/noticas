import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { THEME_REVEAL_MS } from '../src/sounds.js';
import { colorThemes, revealDirection } from '../src/theme.js';
import { themeColors } from './theme-colors.mjs';

const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');

test('the reveal sound lasts as long as the reveal, on the same curve', () => {
  const rule = /\.theme-revealing::view-transition-new\(root\) \{ animation:theme-reveal (\d+)ms var\(--ease-move\)/.exec(css);
  assert.ok(rule, 'styles.css reveals a new theme with the theme-reveal animation on --ease-move');
  assert.equal(Number(rule[1]), THEME_REVEAL_MS);
});

test('the reveal sounds lighter into a light theme, darker into a dark one, and level between two alike', () => {
  // The page's background, --paper, as the browser hands it over: a hex colour.
  const background = theme => '#' + themeColors(theme).color('paper').slice(0, 3)
    .map(channel => Math.round(channel * 255).toString(16).padStart(2, '0')).join('');
  for (const light of colorThemes.light) {
    for (const dark of colorThemes.dark) {
      assert.equal(revealDirection(background(dark), background(light)), 'lighter', `${dark} to ${light}`);
      assert.equal(revealDirection(background(light), background(dark)), 'darker', `${light} to ${dark}`);
    }
  }
  for (const kind of ['light', 'dark']) {
    for (const from of colorThemes[kind]) {
      for (const to of colorThemes[kind]) assert.equal(revealDirection(background(from), background(to)), 'level', `${from} to ${to}`);
    }
  }
});

test('a background the reveal cannot read sounds level', () => {
  assert.equal(revealDirection('', '#ffffff'), 'level');
  assert.equal(revealDirection('rgb(0, 0, 0)', '#fff'), 'level');
  assert.equal(revealDirection('#000', '#fff'), 'lighter');
});
