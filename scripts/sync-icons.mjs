#!/usr/bin/env node
// Keeps all category icon lists and suggestion keywords in sync with packages/core/src/category-icons.json:
//   - packages/board/src/text.js (display labels and suggestion/search words)
//   - apps/android/.../NoticasIcons.java (picker order and suggestion/search words)
//   - crates/noticas-core/src/model/types.rs (Rust core & CLI valid icon set)
//
// Usage:
//   node scripts/sync-icons.mjs --write   # regenerate all delimited sections
//   node scripts/sync-icons.mjs --check   # exit non-zero if any file is out of sync

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = path => fileURLToPath(new URL(`../${path}`, import.meta.url));
const manifest = JSON.parse(readFileSync(root('packages/core/src/category-icons.json'), 'utf8'));
const { icons } = manifest;

const jsKey = id => (/^[a-z]+$/.test(id) ? id : `'${id}'`);
const jsStr = s => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
const javaStr = s => JSON.stringify(s);

const chunk = (list, size) => {
  const rows = [];
  for (let i = 0; i < list.length; i += size) rows.push(list.slice(i, i + size));
  return rows;
};

function renderTextJsLabels() {
  const rows = chunk(icons, 8).map(row => `    ${row.map(ic => `${jsKey(ic.id)}: ${jsStr(ic.label)},`).join(' ')}`);
  return ['  categoryIcons: {', ...rows, '  },'].join('\n');
}

function renderTextJsWords() {
  const rows = icons
    .filter(ic => ic.words?.length)
    .map(ic => `    ${jsKey(ic.id)}: [${ic.words.map(jsStr).join(', ')}],`);
  return ['  categoryIconWords: {', ...rows, '  },'].join('\n');
}

function renderJavaIds() {
  const rows = chunk(icons, 8).map((row, idx, all) => {
    const comma = idx < all.length - 1 ? ',' : '';
    return `            ${row.map(ic => javaStr(ic.id)).join(', ')}${comma}`;
  });
  return [
    `    /** All ${icons.length} category icons in exact picker order from \`packages/core/src/category-icons.json\`. */`,
    '    public static final String[] CATEGORY_ICONS = {',
    ...rows,
    '    };',
  ].join('\n');
}

function renderJavaWords() {
  const rows = icons
    .filter(ic => ic.words?.length)
    .map(ic => `            {${[ic.id, ...ic.words].map(javaStr).join(', ')}},`);
  return ['    private static final String[][] CATEGORY_ICON_WORDS = {', ...rows, '    };'].join('\n');
}

function renderRustIds() {
  const rows = chunk(icons, 8).map(row => `    ${row.map(ic => `${javaStr(ic.id)},`).join(' ')}`);
  return ['pub const CATEGORY_ICONS: &[&str] = &[', ...rows, '];'].join('\n');
}

const TARGETS = [
  {
    file: 'packages/board/src/text.js',
    start: '  // @generated:category-icons:start',
    end: '  // @generated:category-icons:end',
    render: renderTextJsLabels,
  },
  {
    file: 'packages/board/src/text.js',
    start: '  // @generated:category-icon-words:start',
    end: '  // @generated:category-icon-words:end',
    render: renderTextJsWords,
  },
  {
    file: 'apps/android/app/src/main/java/com/grupico/noticas/NoticasIcons.java',
    start: '    // @generated:category-icons:start',
    end: '    // @generated:category-icons:end',
    render: renderJavaIds,
  },
  {
    file: 'apps/android/app/src/main/java/com/grupico/noticas/NoticasIcons.java',
    start: '    // @generated:category-icon-words:start',
    end: '    // @generated:category-icon-words:end',
    render: renderJavaWords,
  },
  {
    file: 'crates/noticas-core/src/model/types.rs',
    start: '// @generated:category-icons:start',
    end: '// @generated:category-icons:end',
    render: renderRustIds,
  },
];

export function syncIcons({ write = false } = {}) {
  const stale = [];
  for (const target of TARGETS) {
    const fullPath = root(target.file);
    const current = readFileSync(fullPath, 'utf8');
    const startIdx = current.indexOf(target.start);
    const endIdx = current.indexOf(target.end);
    if (startIdx < 0 || endIdx < 0 || endIdx < startIdx) {
      throw new Error(`Missing generator markers (${target.start} .. ${target.end}) in ${target.file}`);
    }
    const next = `${current.slice(0, startIdx + target.start.length)}\n${target.render()}\n${current.slice(endIdx)}`;
    if (next !== current) {
      if (!stale.includes(target.file)) stale.push(target.file);
      if (write) writeFileSync(fullPath, next);
    }
  }
  return stale;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const write = process.argv.includes('--write');
  const check = process.argv.includes('--check');
  if (!write && !check) {
    console.error('Usage: node scripts/sync-icons.mjs [--write | --check]');
    process.exit(2);
  }
  const stale = syncIcons({ write });
  if (check && stale.length) {
    console.error('Category icon files out of sync with packages/core/src/category-icons.json:\n  ' + stale.join('\n  '));
    console.error('Run `npm run sync:icons` to update them.');
    process.exit(1);
  }
  if (write) {
    console.log(stale.length ? `Updated:\n  ${stale.join('\n  ')}` : 'All category icon files already up to date.');
  }
}
