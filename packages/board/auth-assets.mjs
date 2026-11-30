import { cp, writeFile } from 'node:fs/promises';

export const hostedAuthFields = {
  supabaseUrl: /^https:\/\/[a-z0-9]+\.supabase\.co$/,
  publishableKey: /^sb_publishable_[\w-]+$/,
};

// Keys made up for tests and examples have the right shape but Supabase rejects them, so an app built with one
// can never sign anyone in.
export const placeholderPublishableKey = /^sb_publishable_(?:.*[_-])?(?:test|fixture|example|placeholder|dummy|fake|x{3,})(?:[_-]|$)/i;

export const authLibraries = {
  'src/supabase.js': 'node_modules/@supabase/supabase-js/dist/umd/supabase.js',
  'src/supabase.LICENSE.txt': 'node_modules/@supabase/supabase-js/LICENSE',
};

export function authenticatedIndex(html, supabaseUrl) {
  return html
    .replace("connect-src 'self';", `connect-src 'self' ${supabaseUrl};`)
    .replace('<script type="module" src="./src/startup.js"></script>',
      '<script defer src="./src/supabase.js"></script>\n  <script type="module" src="./src/startup.js" data-authenticated></script>');
}

export function authConfig({ supabaseUrl, publishableKey, signupEnabled = false, passwordResetEnabled = false }) {
  return [
    `export const supabaseUrl = ${JSON.stringify(supabaseUrl)};`,
    `export const publishableKey = ${JSON.stringify(publishableKey)};`,
    `export const signupEnabled = ${signupEnabled === true};`,
    `export const passwordResetEnabled = ${passwordResetEnabled === true};`,
  ].join('\n') + '\n';
}

export async function copyAuthAssets(output, config) {
  for (const [file, source] of Object.entries(authLibraries)) await cp(source, `${output}/${file}`);
  await writeFile(`${output}/src/auth-config.js`, authConfig(config));
}
