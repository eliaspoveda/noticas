import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { copyBoard, readBoardIndex } from '../../../packages/board/assets.mjs';
import { androidReleaseOrigin } from '../../../packages/board/src/android-update.js';
import {
  authenticatedIndex, copyAuthAssets, hostedAuthFields, placeholderPublishableKey, publishableKeyProblem,
} from '../../../packages/board/auth-assets.mjs';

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
  config = Object.fromEntries(Object.entries(hostedAuthFields).map(([name, pattern]) => {
    const match = source.match(new RegExp('^export const ' + name + ' = ("[^"\\n]*");$', 'm'));
    const value = match && JSON.parse(match[1]);
    if (typeof value !== 'string' || !pattern.test(value)) throw new Error(`Invalid public Noticas config field: ${name}`);
    return [name, value];
  }));
  if (placeholderPublishableKey.test(config.publishableKey)) {
    throw new Error(`${configPath} has a placeholder Supabase key, so this app could not sign anyone in. `
      + 'Rebuild apps/web in hosted mode with the real SUPABASE_PUBLISHABLE_KEY, or set NOTICAS_CONFIG.');
  }
  // A key can look real and still be refused, so the project itself confirms it before the app is built with it.
  if (process.env.NOTICAS_SKIP_KEY_CHECK === '1') {
    console.warn(`Not checking the publishable key with ${config.supabaseUrl}, because NOTICAS_SKIP_KEY_CHECK=1.`);
  } else {
    const problem = await publishableKeyProblem(config);
    if (problem) throw new Error(problem);
  }
}

await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
await copyBoard(output);
await cp('web/src', `${output}/src`, { recursive: true });
let html = await readBoardIndex({ android: true });
if (personal) {
  // The hosted app also reads the latest Android release from the site, to say when a newer one is out.
  html = authenticatedIndex(html, config.supabaseUrl).replace("connect-src 'self'", `connect-src 'self' ${androidReleaseOrigin}`);
  if (!html.includes(`connect-src 'self' ${androidReleaseOrigin} ${config.supabaseUrl};`)) throw new Error('The page policy has no connect-src to extend.');
  await copyAuthAssets(output, config);
}
await writeFile(`${output}/index.html`, html);
