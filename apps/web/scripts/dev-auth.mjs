import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseEnv, promisify } from 'node:util';
import { createClient } from '@supabase/supabase-js';
import { changeAccountCredentials, createAccountCredentials, hasPasswordKey, unlockPasswordKey } from '../../../packages/board/src/account-keys.js';
import { deriveAccountKeys, normalizeAccountEmail } from '../../../packages/board/src/core.js';

const run = promisify(execFile);
const network = 'noticas-dev-auth';
const bindOption = 'com.docker.network.bridge.host_binding_ipv4';
const loopback = '127.0.0.1';
const supabaseUrl = `http://${loopback}:56421`;
const defaultOwnerEmail = 'owner-encrypted@noticas.test';
const defaultPassword = 'noticas-local-test';
const cli = fileURLToPath(new URL('../node_modules/supabase/dist/supabase.js', import.meta.url));

function supabase(command, ...args) {
  return run(process.execPath, [cli, command, '--network-id', network, ...args], {
    cwd: new URL('../../../', import.meta.url),
    env: { ...process.env, SUPABASE_TELEMETRY_DISABLED: '1', SUPABASE_EXPERIMENTAL_STACK: '0' },
  });
}

export async function localAuth() {
  const localEnv = await readFile(new URL('../.env.local', import.meta.url), 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return '';
  });
  const { NOTICAS_LOCAL_EMAIL, NOTICAS_LOCAL_PASSWORD } = parseEnv(localEnv);
  const ownerEmail = normalizeAccountEmail(NOTICAS_LOCAL_EMAIL ?? defaultOwnerEmail);
  if (!ownerEmail || NOTICAS_LOCAL_PASSWORD === '' || (NOTICAS_LOCAL_EMAIL === undefined) !== (NOTICAS_LOCAL_PASSWORD === undefined)) {
    throw new Error('Set both NOTICAS_LOCAL_EMAIL and NOTICAS_LOCAL_PASSWORD in apps/web/.env.local.');
  }
  const accounts = [
    {
      id: '223db623-5da8-4fa6-ad77-7e98cbc98e07',
      email: ownerEmail,
      password: NOTICAS_LOCAL_PASSWORD ?? defaultPassword,
      previousEmail: defaultOwnerEmail,
    },
    { id: '80ebdb66-d227-49b4-aa5c-401c57cc7383', email: 'second-encrypted@noticas.test', password: defaultPassword },
  ];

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
  for (const { id, email, password, previousEmail } of accounts) {
    const credentials = await createAccountCredentials(email, password);
    const { error } = await auth.admin.createUser({
      id, email, password: credentials.password, user_metadata: credentials.data, email_confirm: true,
    });
    if (error) {
      const { data } = await auth.admin.getUserById(id);
      const user = data?.user;
      if (user?.email === email && hasPasswordKey(user)) continue;
      if (previousEmail && user?.email === previousEmail && email !== previousEmail && hasPasswordKey(user)) {
        const { wrappingKey } = await deriveAccountKeys(previousEmail, defaultPassword);
        const workspaceKey = await unlockPasswordKey(user, wrappingKey);
        const updated = await changeAccountCredentials(email, password, workspaceKey);
        const { error: updateError } = await auth.admin.updateUserById(id, {
          email, password: updated.password, user_metadata: updated.data, email_confirm: true,
        });
        if (updateError) throw new Error(`Could not update the local owner account: ${updateError.message}`);
        continue;
      }
      throw new Error(`Could not provision the local test account: ${error.message}`);
    }
  }

  console.log(`Local test accounts: ${accounts.map(({ email }) => email).join(', ')}`);
  console.log(`Local verification and password reset emails: ${mailpitUrl}`);
  return { supabaseUrl, publishableKey: PUBLISHABLE_KEY, signupEnabled: true, passwordResetEnabled: true };
}
