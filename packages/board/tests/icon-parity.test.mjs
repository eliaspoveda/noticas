import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { icon } from '../src/icons.js';
import { CATEGORY_ICONS } from '../src/category-icons.js';
import { syncIcons } from '../../../scripts/sync-icons.mjs';

const java = readFileSync(new URL('../../../apps/android/app/src/main/java/com/grupico/noticas/NoticasIcons.java', import.meta.url), 'utf8');
// Android's own: a menu's dots, which the web turns with CSS, and the task tick, whose weight the web sets in CSS.
const ANDROID_ONLY = new Set(['dots-vertical', 'task-check']);

test('all web, Android, and Rust category icon lists stay in sync with packages/core/src/category-icons.json', () => {
  assert.deepEqual(syncIcons({ write: false }), [], 'Run `npm run sync:icons` to update stale category icon files.');
});

test('Android draws every icon with the web\'s paths', () => {
  const entries = [...java.matchAll(/^ {8}add\("([a-z-]+)", (.*)\);$/gm)].filter(([, name]) => !ANDROID_ONLY.has(name));
  const androidNames = new Set(entries.map(([, name]) => name));
  assert.ok(entries.length > 100);
  for (const name of CATEGORY_ICONS) assert.ok(androidNames.has(name), `Android is missing category icon: ${name}`);
  for (const [, name, shapes] of entries) {
    const android = [...shapes.matchAll(/ShapeSpec\.(f|p|tick)\("([^"]+)"(?:, ([\d.]+)f)?\)/g)]
      .map(([, kind, d, width]) => [kind, d, Number(width ?? 0)]);
    const web = [...icon(name).matchAll(/<path d="([^"]+)"([^>]*)\/>/g)].map(([, d, rest]) => [
      rest.includes('fill="currentColor"') ? 'f' : rest.includes('stroke-linecap="square"') ? 'tick' : 'p',
      d, Number(rest.match(/stroke-width="([\d.]+)"/)?.[1] ?? 0),
    ]);
    assert.ok(web.length, name);
    assert.deepEqual(android, web, name);
  }
});
