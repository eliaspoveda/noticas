import { cp, writeFile } from 'node:fs/promises';

export const hostedAuthFields = {
  supabaseUrl: /^https:\/\/[a-z0-9]+\.supabase\.co$/,
  publishableKey: /^sb_publishable_[\w-]+$/,
};

// Keys made up for tests and examples have the right shape but Supabase rejects them, so an app built with one
// can never sign anyone in.
export const placeholderPublishableKey = /^sb_publishable_(?:.*[_-])?(?:test|fixture|example|placeholder|dummy|fake|x{3,})(?:[_-]|$)/i;

// Asks the Supabase project whether it accepts the key, which also catches a real-looking key that is wrong, revoked
// or from another project. Returns why the key can't be used, or an empty string when the project accepted it.
export async function publishableKeyProblem({ supabaseUrl, publishableKey }, request = fetch) {
  let response;
  try {
    response = await request(`${supabaseUrl}/auth/v1/settings`, {
      headers: { apikey: publishableKey }, signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    return `Couldn't reach ${supabaseUrl} to check its publishable key (${error?.message ?? error}). `
      + 'Check your connection and build again, or set NOTICAS_SKIP_KEY_CHECK=1 to build without checking.';
  }
  if (response.ok) return '';
  if (response.status === 401 || response.status === 403) {
    return `${supabaseUrl} rejected the publishable key, so this app could not sign anyone in. `
      + 'Rebuild apps/web in hosted mode with the project\'s current SUPABASE_PUBLISHABLE_KEY, or set NOTICAS_CONFIG.';
  }
  return `${supabaseUrl} answered ${response.status} when its publishable key was checked. Try building again.`;
}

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
