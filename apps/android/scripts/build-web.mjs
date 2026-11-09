import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';

const [, , mode, outputArg] = process.argv;
if (!['demo', 'personal'].includes(mode) || !outputArg) {
  throw new Error('Usage: node scripts/build-web.mjs <demo|personal> <output directory>');
}
const output = resolve(outputArg);
if (!output.startsWith(resolve('app/build/generated/noticas') + sep)) {
  throw new Error('The asset bundle must be generated under app/build/generated/noticas.');
}
const personal = mode === 'personal';
const coreSource = new URL('../../../packages/core/src/', import.meta.url);

let authConfig;
if (personal) {
  const configPath = process.env.NOTICAS_CONFIG || '../web/dist-hosted/src/auth-config.js';
  const source = await readFile(configPath, 'utf8').catch(() => {
    throw new Error('Build apps/web in hosted mode, or set NOTICAS_CONFIG to its generated auth-config.js.');
  });
  // Read the hosted build's public values without executing the input file.
  const fields = [
    ['supabaseUrl', /^https:\/\/[a-z0-9]+\.supabase\.co$/],
    ['publishableKey', /^sb_publishable_[\w-]+$/],
    ['ownerId', /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i],
  ];
  authConfig = Object.fromEntries(fields.map(([name, pattern]) => {
    const match = source.match(new RegExp('^export const ' + name + ' = ("[^"\\n]*");$', 'm'));
    const value = match && JSON.parse(match[1]);
    if (typeof value !== 'string' || !pattern.test(value)) throw new Error(`Invalid public Noticas config field: ${name}`);
    return [name, value];
  }));
  authConfig.ownerId = authConfig.ownerId.toLowerCase();
}

await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
for (const file of ['favicon.svg', 'src']) await cp(`web/${file}`, `${output}/${file}`, { recursive: true });
await cp(coreSource, `${output}/src`, { recursive: true });
let html = await readFile('web/index.html', 'utf8');
if (personal) {
  html = html
    .replace("connect-src 'self';", `connect-src 'self' ${authConfig.supabaseUrl};`)
    .replace('<script type="module" src="./src/app.js"></script>',
      '<script defer src="./src/supabase.js"></script>\n  <script type="module" src="./src/auth.js"></script>');
  for (const [source, destination] of [
    ['@supabase/supabase-js/dist/umd/supabase.js', 'supabase.js'],
    ['@supabase/supabase-js/LICENSE', 'supabase.LICENSE.txt'],
    ['qrcode-generator/dist/qrcode.mjs', 'qrcode.js'],
    ['jsqr/dist/jsQR.js', 'jsQR.js'],
    ['jsqr/LICENSE', 'jsQR.LICENSE.txt'],
  ]) {
    await cp(`node_modules/${source}`, `${output}/src/${destination}`);
  }
  await cp('web/licenses/qrcode-generator.txt', `${output}/src/qrcode.LICENSE.txt`);
  const module = Object.entries(authConfig).map(([name, value]) => `export const ${name} = ${JSON.stringify(value)};`).join('\n');
  await writeFile(`${output}/src/auth-config.js`, module + '\n');
}
await writeFile(`${output}/index.html`, html);
