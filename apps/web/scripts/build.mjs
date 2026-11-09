import { mkdir, cp, rm, readFile, readdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { authConfig, authenticatedIndex, authLibraries } from './auth-assets.mjs';

const hosted = process.argv.includes('--hosted');
const output = hosted ? 'dist-hosted' : 'dist';
const coreSource = new URL('../../../packages/core/src/', import.meta.url);
const { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, NOTICAS_OWNER_ID } = process.env;

if (hosted) {
  if (!/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(SUPABASE_URL || '')) throw new Error('Set SUPABASE_URL to the project’s HTTPS origin.');
  if (!/^sb_publishable_[\w-]+$/.test(SUPABASE_PUBLISHABLE_KEY || '')) throw new Error('Set SUPABASE_PUBLISHABLE_KEY to a Supabase publishable key.');
  if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(NOTICAS_OWNER_ID || '')) throw new Error('Set NOTICAS_OWNER_ID to the owner’s Supabase user ID.');
}

await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
for (const file of ['index.html', 'favicon.svg', 'src']) await cp(file, `${output}/${file}`, { recursive: true });
await cp(coreSource, `${output}/src`, { recursive: true });

if (hosted) {
  const html = await readFile('index.html', 'utf8');
  await writeFile(`${output}/index.html`, authenticatedIndex(html
    .replace('Local fictional-data prototype.', 'Your workspace for tasks and ideas.'), SUPABASE_URL));
  for (const [file, source] of Object.entries(authLibraries)) await cp(source, `${output}/${file}`);
  await cp('node_modules/@supabase/supabase-js/LICENSE', `${output}/src/supabase.LICENSE.txt`);
  await writeFile(`${output}/src/auth-config.js`, authConfig({
    supabaseUrl: SUPABASE_URL, publishableKey: SUPABASE_PUBLISHABLE_KEY, ownerId: NOTICAS_OWNER_ID,
  }));
  const worker = await readFile('scripts/sw.js', 'utf8');
  const scripts = (await readdir(`${output}/src`)).filter(file => /\.(js|css)$/.test(file)).sort();
  const shell = ['index.html', 'favicon.svg', ...scripts.map(file => `src/${file}`)];
  const hash = createHash('sha256').update(worker);
  for (const file of shell) hash.update(file).update(await readFile(`${output}/${file}`));
  await writeFile(`${output}/sw.js`, [
    `const VERSION = ${JSON.stringify(hash.digest('hex').slice(0, 24))};`,
    `const SHELL = ${JSON.stringify(['./', ...shell.slice(1)])};`,
    worker,
  ].join('\n'));
  await writeFile(`${output}/_headers`, `/*\n  Content-Security-Policy: frame-ancestors 'none'\n  Referrer-Policy: no-referrer\n  X-Content-Type-Options: nosniff\n  X-Robots-Tag: noindex\n/sw.js\n  Cache-Control: no-cache\n`);
}

console.log(`Built Noticas → ${output}/`);
