import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { preloadModules, staticImports } from '../assets.mjs';

test('the preload list follows static imports and leaves out modules loaded later', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'noticas-preload-'));
  try {
    const files = {
      'auth.js': "import { a } from './a.js';\nimport {\n  b,\n} from './b.js';\nimport './c.js';\n/** @typedef {import('./typed.js').T} T */\nawait import('./app.js');\n",
      'a.js': "export * from './d.js';\n", 'b.js': '', 'c.js': '', 'd.js': '', 'app.js': "import './never.js';\n",
    };
    for (const [file, source] of Object.entries(files)) await writeFile(join(directory, file), source);
    assert.deepEqual(await staticImports(directory, ['auth.js']), ['a.js', 'auth.js', 'b.js', 'c.js', 'd.js']);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('preloads go before the startup script', () => {
  const html = '<head>\n  <script type="module" src="./src/startup.js"></script>\n</head>';
  assert.equal(preloadModules(html, ['a.js']),
    '<head>\n  <link rel="modulepreload" href="./src/a.js">\n  <script type="module" src="./src/startup.js"></script>\n</head>');
});
