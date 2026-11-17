// Stages dist-hosted/ as Build Output for `cf workers versions create --prebuilt`, and checks
// that the live site serves it afterwards. Run from apps/web after `npm run build:hosted`.
//   node scripts/release.mjs stage <directory>
//   node scripts/release.mjs verify
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const origin = 'https://noticas.grupico.com';
const worker = { name: 'noticas', compatibilityDate: '2026-11-08' };

function releaseOf(serviceWorker) {
  const version = JSON.parse(serviceWorker.match(/^const VERSION = (".*");$/m)?.[1] ?? 'null');
  const shell = JSON.parse(serviceWorker.match(/^const SHELL = (\[.*\]);$/m)?.[1] ?? 'null');
  if (!/^[a-f0-9]{24}$/.test(version) || !Array.isArray(shell)) throw new Error('The service worker has no release version.');
  const file = new RegExp(`^releases/${version}/(?:|favicon\\.svg|src/[\\w.-]+)$`);
  return { version, files: shell.filter(path => file.test(path)) };
}

async function live(path) {
  const response = await fetch(new URL(path, origin), { cache: 'no-store', headers: { 'Cache-Control': 'no-cache' } });
  if (!response.ok) throw new Error(`${origin}${path} returned HTTP ${response.status}.`);
  return response;
}

const built = async () => releaseOf(await readFile('dist-hosted/sw.js', 'utf8')).version;

// Tabs opened before the deploy keep loading files from their release, so the live one is kept.
async function stage(directory) {
  if (!directory) throw new Error('Pass the staging directory.');
  const output = join(directory, '.cloudflare/output/v1');
  const assets = join(output, 'workers/default/assets');
  await rm(join(directory, '.cloudflare'), { recursive: true, force: true });
  await mkdir(assets, { recursive: true });
  await cp('dist-hosted', assets, { recursive: true });
  const next = await built();
  const previous = releaseOf(await (await live('/sw.js')).text());
  if (previous.version !== next) {
    for (const file of previous.files) {
      const body = Buffer.from(await (await live(`/${file}`)).arrayBuffer());
      const path = join(assets, file.endsWith('/') ? `${file}index.html` : file);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, body);
    }
  }
  await writeFile(join(output, 'config.json'), JSON.stringify({ buildContext: { isPreview: false } }));
  await writeFile(join(output, 'workers/default/worker.config.json'), JSON.stringify(worker));
  console.log(previous.version === next
    ? `Staged release ${next}, which is already live.`
    : `Staged release ${next} with the live release ${previous.version} (${previous.files.length} files).`);
}

async function verify() {
  const next = await built();
  for (let attempt = 1; attempt <= 24; attempt++) {
    try {
      const { version } = releaseOf(await (await live(`/sw.js?deploy-check=${Date.now()}`)).text());
      const index = await (await live(`/?deploy-check=${Date.now()}`)).text();
      if (version === next && index.includes(`/releases/${next}/`)) {
        await live(`/releases/${next}/src/app.js`);
        console.log(`${origin} serves release ${next}.`);
        return;
      }
    } catch (error) { console.warn(error.message); }
    await new Promise(resolve => setTimeout(resolve, 5000));
  }
  throw new Error(`${origin} did not serve release ${next} within two minutes.`);
}

const [command, directory] = process.argv.slice(2);
if (command === 'stage') await stage(directory);
else if (command === 'verify') await verify();
else throw new Error('Use `stage <directory>` or `verify`.');
