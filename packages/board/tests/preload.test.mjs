import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import * as esbuild from 'esbuild';
import { preloadModules } from '../assets.mjs';
import { staticPreloads } from '../../../apps/web/scripts/build.mjs';

test('staticPreloads follows static ESM chunks in esbuild metafile and excludes dynamic/external imports and startup.js', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'noticas-preload-'));
  try {
    const files = {
      'shared.js': 'export const shared = 42;\n',
      'board-only.js': 'export const boardOnly = "later";\n',
      'startup.js': "import { shared } from './shared.js';\nconsole.log(shared);\nawait import('./auth.js');\n",
      'auth.js': "import { shared } from './shared.js';\nimport './android-platform.js';\nexport const run = () => import('./app.js');\nconsole.log(shared);\n",
      'app.js': "import { shared } from './shared.js';\nimport { boardOnly } from './board-only.js';\nconsole.log(shared, boardOnly);\n",
    };
    for (const [file, source] of Object.entries(files)) await writeFile(join(directory, file), source);
    const result = await esbuild.build({
      entryPoints: {
        startup: join(directory, 'startup.js'),
        auth: join(directory, 'auth.js'),
        app: join(directory, 'app.js'),
      },
      outdir: join(directory, 'out'),
      bundle: true,
      splitting: true,
      format: 'esm',
      entryNames: '[name]',
      chunkNames: 'chunk-[hash]',
      external: ['./android-platform.js'],
      metafile: true,
    });
    const preloads = staticPreloads(result.metafile, ['startup.js', 'auth.js']);
    assert.ok(preloads.includes('auth.js'), 'includes auth.js entry');
    assert.ok(preloads.some(file => file.startsWith('chunk-')), 'includes shared static chunk');
    assert.ok(!preloads.includes('startup.js'), 'omits startup.js loaded by script tag');
    assert.ok(!preloads.includes('app.js'), 'omits dynamically imported app.js');
    assert.ok(!preloads.includes('android-platform.js'), 'omits external android-platform.js');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('preloads go before the startup script', () => {
  const html = '<head>\n  <script type="module" src="./src/startup.js"></script>\n</head>';
  assert.equal(preloadModules(html, ['a.js']),
    '<head>\n  <link rel="modulepreload" href="./src/a.js">\n  <script type="module" src="./src/startup.js"></script>\n</head>');
});
