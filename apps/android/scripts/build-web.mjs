import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { copyBoard } from '../../../packages/board/assets.mjs';
import { authConfig, authenticatedIndex, authLibraries, qrcodeLicense } from '../../../packages/board/auth-assets.mjs';

const [, , mode, outputArg] = process.argv;
if (!['demo', 'personal'].includes(mode) || !outputArg) {
  throw new Error('Usage: node scripts/build-web.mjs <demo|personal> <output directory>');
}
const output = resolve(outputArg);
if (!output.startsWith(resolve('app/build/generated/noticas') + sep)) {
  throw new Error('The asset bundle must be generated under app/build/generated/noticas.');
}
const personal = mode === 'personal';

let config;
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
  config = Object.fromEntries(fields.map(([name, pattern]) => {
    const match = source.match(new RegExp('^export const ' + name + ' = ("[^"\\n]*");$', 'm'));
    const value = match && JSON.parse(match[1]);
    if (typeof value !== 'string' || !pattern.test(value)) throw new Error(`Invalid public Noticas config field: ${name}`);
    return [name, value];
  }));
}

await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
await copyBoard(output);
await cp('web/src', `${output}/src`, { recursive: true });
let html = await readFile('web/index.html', 'utf8');
if (personal) {
  html = authenticatedIndex(html, config.supabaseUrl);
  const libraries = {
    ...authLibraries,
    'src/jsQR.js': 'node_modules/jsqr/dist/jsQR.js',
    'src/jsQR.LICENSE.txt': 'node_modules/jsqr/LICENSE',
    'src/qrcode.LICENSE.txt': qrcodeLicense,
  };
  for (const [file, source] of Object.entries(libraries)) await cp(source, `${output}/${file}`);
  await writeFile(`${output}/src/auth-config.js`, authConfig(config));
}
await writeFile(`${output}/index.html`, html);
