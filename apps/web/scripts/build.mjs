import { mkdir, cp, rm, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { copyBoard, preloadModules, readBoardIndex, staticImports } from '../../../packages/board/assets.mjs';
import { authenticatedIndex, copyAuthAssets, hostedAuthFields } from '../../../packages/board/auth-assets.mjs';
import { androidApk, withApk } from './apk.mjs';
import { recoveryHTML } from '../../../packages/board/src/recovery.js';

const hosted = process.argv.includes('--hosted');
const output = hosted ? 'dist-hosted' : 'dist';
const { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } = process.env;

if (hosted) {
  if (!hostedAuthFields.supabaseUrl.test(SUPABASE_URL)) throw new Error('Set SUPABASE_URL to the project’s HTTPS origin.');
  if (!hostedAuthFields.publishableKey.test(SUPABASE_PUBLISHABLE_KEY)) throw new Error('Set SUPABASE_PUBLISHABLE_KEY to a Supabase publishable key.');
}

await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
await copyBoard(output);

if (hosted) {
  const installAssets = ['manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png'];
  for (const file of installAssets) await cp(file, `${output}/${file}`);
  // Android keeps an app icon it has fetched under the same address, so a new logo could install with the old one.
  // The manifest and the home screen link name each icon after its content; the plain names stay for notifications.
  const icons = {};
  await mkdir(`${output}/icons`, { recursive: true });
  for (const file of installAssets.filter(name => name.endsWith('.png'))) {
    const named = `icons/${file.replace('.png', `-${createHash('sha256').update(await readFile(file)).digest('hex').slice(0, 12)}.png`)}`;
    await cp(file, `${output}/${named}`);
    icons[file] = named;
  }
  let manifest = await readFile('manifest.webmanifest', 'utf8');
  for (const [file, named] of Object.entries(icons)) manifest = manifest.replaceAll(`"./${file}"`, `"./${named}"`);
  await writeFile(`${output}/manifest.webmanifest`, manifest);
  await copyAuthAssets(output, { supabaseUrl: SUPABASE_URL, publishableKey: SUPABASE_PUBLISHABLE_KEY });
  // The sign-in page's modules; the board's load after signing in, while the service worker stores them.
  const signInModules = await staticImports(`${output}/src`, ['recovery.js', 'theme.js', 'list-width.js', 'auth.js']);
  // The download page offers the Android app when an APK is kept in downloads/; the page learns its size from the shell.
  const apk = await stat(androidApk).then(file => file.size, () => null);
  if (apk) await cp(androidApk, `${output}/noticas.apk`);
  const html = withApk(preloadModules(authenticatedIndex(await readBoardIndex({ installable: true }), SUPABASE_URL), signInModules), apk)
    .replace('href="./apple-touch-icon.png"', `href="./${icons['apple-touch-icon.png']}"`);
  const worker = await readFile('scripts/sw.js', 'utf8');
  const sourceAssets = (await readdir(`${output}/src`)).filter(file => /\.(js|css|woff2)$/.test(file)).sort();
  const staticAssets = ['favicon.svg', ...installAssets, ...Object.values(icons)];
  const shell = [...staticAssets, ...sourceAssets.map(file => `src/${file}`)];
  const hash = createHash('sha256').update(worker).update(html);
  for (const file of shell) hash.update(file).update(await readFile(`${output}/${file}`));
  const version = hash.digest('hex').slice(0, 24);
  const release = `releases/${version}`;
  const releaseFavicon = `${release}/favicon.svg`;
  const hostedHtml = html.replace('href="./favicon.svg"', `href="/${releaseFavicon}"`)
    .replaceAll('="./src/', `="/${release}/src/`).replaceAll('="./', '="/');
  await mkdir(`${output}/${release}`, { recursive: true });
  await cp(`${output}/favicon.svg`, `${output}/${releaseFavicon}`);
  await rename(`${output}/src`, `${output}/${release}/src`);
  await writeFile(`${output}/index.html`, hostedHtml);
  // The same shell at /download opens the download page.
  await writeFile(`${output}/download.html`, hostedHtml);
  await writeFile(`${output}/${release}/index.html`, hostedHtml);
  // The Android personal build reads the public configuration at this path.
  await mkdir(`${output}/src`);
  await cp(`${output}/${release}/src/auth-config.js`, `${output}/src/auth-config.js`);
  const shareErrors = Object.fromEntries(['emptyShare', 'failedShare'].map(kind => [
    kind, `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="color-scheme" content="light dark">
  <title>Noticas</title>
  <link rel="stylesheet" href="./${release}/src/styles.css">
</head>
<body><div id="app">${recoveryHTML(kind)}</div></body>
</html>`,
  ]));
  await writeFile(`${output}/sw.js`, [
    `const VERSION = ${JSON.stringify(version)};`,
    `const SHELL = ${JSON.stringify([`${release}/`, releaseFavicon, ...staticAssets, ...sourceAssets.map(file => `${release}/src/${file}`)])};`,
    `const SHARE_ERRORS = ${JSON.stringify(shareErrors)};`,
    worker,
  ].join('\n'));
  // X-Robots-Tag: noindex keeps the hosted site out of search results until the public launch. Remove it then.
  // A release's folder is named after a hash of its contents, so its files never change and browsers can keep them.
  await writeFile(`${output}/_headers`, `/*\n  Content-Security-Policy: frame-ancestors 'none'\n  Referrer-Policy: no-referrer\n  X-Content-Type-Options: nosniff\n  X-Robots-Tag: noindex\n/sw.js\n  Cache-Control: no-cache\n/releases/*\n  Cache-Control: public, max-age=31536000, immutable\n/icons/*\n  Cache-Control: public, max-age=31536000, immutable\n/noticas.apk\n  Cache-Control: no-cache\n  Content-Type: application/vnd.android.package-archive\n  Content-Disposition: attachment\n`);
} else {
  await writeFile(`${output}/index.html`, await readBoardIndex());
}

console.log(`Built Noticas → ${output}/`);
