import { mkdir, cp, rm, readFile, readdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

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
  await writeFile(`${output}/index.html`, html
    .replace('Local fictional-data prototype.', 'Your workspace for tasks and ideas.')
    .replace("connect-src 'self';", `connect-src 'self' ${SUPABASE_URL};`)
    .replace('<script type="module" src="./src/app.js"></script>',
      '<script defer src="./src/supabase.js"></script>\n  <script type="module" src="./src/auth.js"></script>'));
  const sdk = 'node_modules/@supabase/supabase-js';
  await cp(`${sdk}/dist/umd/supabase.js`, `${output}/src/supabase.js`);
  await cp(`${sdk}/LICENSE`, `${output}/src/supabase.LICENSE.txt`);
  await cp('node_modules/qrcode-generator/dist/qrcode.mjs', `${output}/src/qrcode.js`);
  await writeFile(`${output}/src/auth-config.js`, [
    `export const supabaseUrl = ${JSON.stringify(SUPABASE_URL)};`,
    `export const publishableKey = ${JSON.stringify(SUPABASE_PUBLISHABLE_KEY)};`,
    `export const ownerId = ${JSON.stringify(NOTICAS_OWNER_ID.toLowerCase())};`,
  ].join('\n') + '\n');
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
