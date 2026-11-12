import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createClient } from '@supabase/supabase-js';
import { createAccountCredentials, hasPasswordKey } from '../../../packages/board/src/account-keys.js';

const run = promisify(execFile);
const network = 'noticas-dev-auth';
const bindOption = 'com.docker.network.bridge.host_binding_ipv4';
const loopback = '127.0.0.1';
const supabaseUrl = `http://${loopback}:56421`;
const ownerId = '223db623-5da8-4fa6-ad77-7e98cbc98e07';
const accounts = [
  { id: ownerId, email: 'owner-encrypted@noticas.test' },
  { id: '80ebdb66-d227-49b4-aa5c-401c57cc7383', email: 'second-encrypted@noticas.test' },
];
const password = 'noticas-local-test';
const cli = fileURLToPath(new URL('../node_modules/supabase/dist/supabase.js', import.meta.url));

function supabase(command, ...args) {
  return run(process.execPath, [cli, command, '--network-id', network, ...args], {
    cwd: new URL('../../../', import.meta.url),
    env: { ...process.env, SUPABASE_TELEMETRY_DISABLED: '1', SUPABASE_EXPERIMENTAL_STACK: '0' },
  });
}

export async function localAuth() {
  const { stdout: networks } = await run('docker', ['network', 'ls', '--filter', `name=^${network}$`, '--format', '{{.Name}}']);
  if (!networks.trim()) {
    await run('docker', ['network', 'create', '--driver', 'bridge', '--opt', `${bindOption}=${loopback}`, network]);
  }
  const { stdout: binding } = await run('docker', ['network', 'inspect', network, '--format', `{{index .Options "${bindOption}"}}`]);
  if (binding.trim() !== loopback) throw new Error(`Docker network ${network} must bind published ports to ${loopback}.`);

  let status = await supabase('status', '--output', 'json').catch(() => null);
  if (!status) {
    console.log('Starting local Supabase. The first run downloads Docker images.');
    await supabase('start');
    status = await supabase('status', '--output', 'json');
  }
  const { API_URL, PUBLISHABLE_KEY, SECRET_KEY, MAILPIT_URL } = JSON.parse(status.stdout);
  if (API_URL !== supabaseUrl || !PUBLISHABLE_KEY?.startsWith('sb_publishable_') || !SECRET_KEY?.startsWith('sb_secret_')) {
    throw new Error(`Expected local Supabase and its development keys at ${supabaseUrl}.`);
  }
  const mailpitUrl = `http://${loopback}:56424`;
  if (MAILPIT_URL !== mailpitUrl) {
    throw new Error(`Expected Mailpit at ${mailpitUrl}. Stop the local Noticas Supabase stack as described in the repository README, then run npm run dev again.`);
  }

  const { auth } = createClient(supabaseUrl, SECRET_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (url, options) => fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(12000) }) },
  });
  for (const { id, email } of accounts) {
    const credentials = await createAccountCredentials(email, password);
    const { error } = await auth.admin.createUser({
      id, email, password: credentials.password, user_metadata: credentials.data, email_confirm: true,
    });
    if (error) {
      const { data } = await auth.admin.getUserById(id);
      if (data?.user?.email !== email || !hasPasswordKey(data.user)) {
        throw new Error(`Could not provision the local test account: ${error.message}`);
      }
    }
  }

  console.log(`Local test accounts: ${accounts.map(({ email }) => email).join(', ')} (password: ${password})`);
  console.log(`Local verification and password reset emails: ${mailpitUrl}`);
  return { supabaseUrl, publishableKey: PUBLISHABLE_KEY, ownerId, signupEnabled: true, passwordResetEnabled: true };
}
