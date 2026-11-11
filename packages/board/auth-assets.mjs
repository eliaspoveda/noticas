import { cp, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

export const authLibraries = {
  'src/supabase.js': 'node_modules/@supabase/supabase-js/dist/umd/supabase.js',
  'src/supabase.LICENSE.txt': 'node_modules/@supabase/supabase-js/LICENSE',
  'src/qrcode.js': 'node_modules/qrcode-generator/dist/qrcode.mjs',
  'src/qrcode.LICENSE.txt': fileURLToPath(new URL('./qrcode-generator.txt', import.meta.url)),
  'src/jsQR.js': 'node_modules/jsqr/dist/jsQR.js',
  'src/jsQR.LICENSE.txt': 'node_modules/jsqr/LICENSE',
};

export function authenticatedIndex(html, supabaseUrl) {
  return html
    .replace("connect-src 'self';", `connect-src 'self' ${supabaseUrl};`)
    .replace('<script type="module" src="./src/startup.js"></script>',
      '<script defer src="./src/supabase.js"></script>\n  <script type="module" src="./src/startup.js" data-authenticated></script>');
}

export function authConfig({ supabaseUrl, publishableKey, ownerId, signupEnabled = false, passwordResetEnabled = false }) {
  return [
    `export const supabaseUrl = ${JSON.stringify(supabaseUrl)};`,
    `export const publishableKey = ${JSON.stringify(publishableKey)};`,
    `export const ownerId = ${JSON.stringify(ownerId.toLowerCase())};`,
    `export const signupEnabled = ${signupEnabled === true};`,
    `export const passwordResetEnabled = ${passwordResetEnabled === true};`,
  ].join('\n') + '\n';
}

export async function copyAuthAssets(output, config) {
  for (const [file, source] of Object.entries(authLibraries)) await cp(source, `${output}/${file}`);
  await writeFile(`${output}/src/auth-config.js`, authConfig(config));
}
