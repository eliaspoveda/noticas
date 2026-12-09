import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ease, easeExit, easeMove } from '../src/motion.js';

const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');

test('animations run from JavaScript use the same curves as styles.css', () => {
  for (const [token, curve] of Object.entries({ '--ease': ease, '--ease-exit': easeExit, '--ease-move': easeMove })) {
    assert.ok(css.includes(`${token}:${curve};`), `${token} in styles.css is ${curve}`);
  }
});

test('a shared curve is named, not written out again', () => {
  const rules = css.slice(css.indexOf('* { box-sizing:border-box }'));
  for (const curve of [ease, easeExit, easeMove]) assert.ok(!rules.includes(curve), `${curve} is written out in styles.css`);
});
