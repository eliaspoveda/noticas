// Stages dist-hosted/ as Build Output for `cf workers versions create --prebuilt`, and checks
// that the live site serves it afterwards. Run from apps/web after `npm run build:hosted`.
//   node scripts/release.mjs stage <directory> [--force]
//   node scripts/release.mjs verify
import { appendFile, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const origin = process.env.SITE_ORIGIN || 'https://noticas.org';
const worker = { name: 'noticas', compatibilityDate: '2026-11-08' };

function releaseOf(serviceWorker) {
  const version = JSON.parse(serviceWorker.match(/^const VERSION = (".*");$/m)?.[1] ?? 'null');
  const shell = JSON.parse(serviceWorker.match(/^const SHELL = (\[.*\]);$/m)?.[1] ?? 'null');
  if (!/^[a-f0-9]{24}$/.test(version) || !Array.isArray(shell)) throw new Error('The service worker has no release version.');
  const file = new RegExp(`^releases/${version}/(?:|favicon\\.svg|src/[\\w.-]+)$`);
  return { version, files: shell.filter(path => file.test(path)) };
}

const FETCH_TIMEOUT_MS = 15_000;
const FETCH_ATTEMPTS = 4;
const FETCH_BACKOFF_MS = 1_000;

async function live(path, read = response => response.text(), { attempts = FETCH_ATTEMPTS } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const response = await fetch(new URL(path, origin), {
        cache: 'no-store',
        headers: { 'Cache-Control': 'no-cache' },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        const error = new Error(`${origin}${path} returned HTTP ${response.status}.`);
        error.status = response.status;
        if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
          error.permanent = true;
        }
        throw error;
      }
      return await read(response);
    } catch (error) {
      lastError = error;
      if (error?.permanent || attempt === attempts) break;
      const delay = FETCH_BACKOFF_MS * (2 ** (attempt - 1));
      console.warn(`${error?.message ?? error} Retrying ${path} (${attempt}/${attempts - 1}) in ${delay}ms…`);
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
  throw lastError;
}

const built = async () => releaseOf(await readFile('dist-hosted/sw.js', 'utf8')).version;

// Tabs opened before the deploy keep loading files from their release, so the live one is kept.
async function stage(directory, { force = false } = {}) {
  if (!directory) throw new Error('Pass the staging directory.');
  const next = await built();
  const liveWorker = await live('/sw.js').catch(error => {
    if (error?.status === 404) return null;
    throw error;
  });
  const previous = liveWorker === null ? null : releaseOf(liveWorker);
  const changed = force || previous?.version !== next;
  if (process.env.GITHUB_OUTPUT) {
    await appendFile(process.env.GITHUB_OUTPUT, `changed=${changed}\n`);
  }
  if (!changed) {
    console.log(`Release ${next} is already live; skipping deploy.`);
    return;
  }
  const output = join(directory, '.cloudflare/output/v1');
  const assets = join(output, 'workers/default/assets');
  await rm(join(directory, '.cloudflare'), { recursive: true, force: true });
  await mkdir(assets, { recursive: true });
  await cp('dist-hosted', assets, { recursive: true });
  if (previous && previous.version !== next) {
    for (const file of previous.files) {
      const body = Buffer.from(await live(`/${file}`, response => response.arrayBuffer()));
      const path = join(assets, file.endsWith('/') ? `${file}index.html` : file);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, body);
    }
  }
  await writeFile(join(output, 'config.json'), JSON.stringify({ buildContext: { isPreview: false } }));
  await writeFile(join(output, 'workers/default/worker.config.json'), JSON.stringify(worker));
  console.log(!previous
    ? `Staged first release ${next}.`
    : previous.version === next
      ? `Staged release ${next}, which is already live.`
      : `Staged release ${next} with the live release ${previous.version} (${previous.files.length} files).`);
}

async function verify() {
  const next = await built();
  for (let attempt = 1; attempt <= 24; attempt++) {
    try {
      const { version } = releaseOf(await live(`/sw.js?deploy-check=${Date.now()}`, response => response.text(), { attempts: 1 }));
      const index = await live(`/?deploy-check=${Date.now()}`, response => response.text(), { attempts: 1 });
      if (version === next && index.includes(`/releases/${next}/`)) {
        await live(`/releases/${next}/src/app.js`, response => response.arrayBuffer(), { attempts: 1 });
        console.log(`${origin} serves release ${next}.`);
        return;
      }
    } catch (error) { console.warn(error.message); }
    await new Promise(resolve => setTimeout(resolve, 5000));
  }
  throw new Error(`${origin} did not serve release ${next} within two minutes.`);
}

const [command, ...rest] = process.argv.slice(2);
if (command === 'stage') {
  const flags = rest.filter(arg => arg.startsWith('-'));
  const unknown = flags.find(flag => flag !== '--force');
  if (unknown) throw new Error(`Unknown option: ${unknown}`);
  const [directory, extra] = rest.filter(arg => !arg.startsWith('-'));
  if (extra) throw new Error('Use `stage <directory> [--force]` or `verify`.');
  await stage(directory, { force: flags.includes('--force') });
} else if (command === 'verify' && rest.length === 0) {
  await verify();
} else {
  throw new Error('Use `stage <directory> [--force]` or `verify`.');
}
