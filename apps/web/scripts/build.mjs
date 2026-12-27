import { realpathSync } from 'node:fs';
import { mkdir, cp, rm, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { boardSource, contentSecurityPolicy, coreSource, favicon, preloadModules, readBoardIndex } from '../../../packages/board/assets.mjs';
import {
  authConfig, authenticatedIndex, hostedAuthFields, placeholderPublishableKey,
} from '../../../packages/board/auth-assets.mjs';
import { isNewer, readRelease, withApk } from './apk.mjs';
import { recoveryHTML } from '../../../packages/board/src/recovery.js';
import { withStaticPage } from '../../../packages/board/static-pages.mjs';

const webDir = fileURLToPath(new URL('..', import.meta.url));
const hosted = process.argv.includes('--hosted');
const outputName = process.env.NOTICAS_OUT_DIR || (hosted ? 'dist-hosted' : 'dist');
const output = outputName.startsWith('/') ? outputName : join(webDir, outputName);
const { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } = process.env;
// Where the hosted site is served, for the addresses search engines and link previews need in full.
const siteOrigin = process.env.SITE_ORIGIN || 'https://noticas.org';
const description = 'A private, beautiful and fun board for tasks and notes. End-to-end encrypted, open source, and runs in the cloud or on your own server.';

// Safe HTML minification: strips comments and inter-tag newlines/indentation while preserving inline spaces
// between phrasing elements and the exact <meta http-equiv="Content-Security-Policy" content="..."> syntax.
function minifyHTML(html) {
  return html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/>\n+</g, '><')
    .replace(/\n+/g, ' ')
    .trim();
}

// Collect static ESM dependencies of the given entry files from esbuild's metafile (leaving out dynamic imports).
export function staticPreloads(metafile, entries) {
  const byName = new Map();
  for (const [outPath, info] of Object.entries(metafile.outputs)) {
    byName.set(basename(outPath), info);
  }
  const found = new Set();
  const pending = [...entries];
  while (pending.length) {
    const file = pending.pop();
    if (found.has(file)) continue;
    found.add(file);
    const info = byName.get(file);
    if (!info) continue;
    for (const imp of info.imports ?? []) {
      if (imp.kind === 'import-statement' && !imp.external) {
        pending.push(basename(imp.path));
      }
    }
  }
  // startup.js is already loaded by the <script type="module"> tag itself.
  found.delete('startup.js');
  return [...found].sort();
}

// What search engines and link previews read about a page: its address, title, and the card a shared link shows.
// The home page also describes the app itself.
function withPageInfo(html, { path, title, socialCard, app = false }) {
  const url = new URL(path, siteOrigin).href;
  const escape = text => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  const tags = [
    `<link rel="canonical" href="${url}">`,
    '<meta property="og:type" content="website">',
    '<meta property="og:site_name" content="Noticas">',
    `<meta property="og:url" content="${url}">`,
    `<meta property="og:title" content="${escape(title)}">`,
    `<meta property="og:description" content="${escape(description)}">`,
    `<meta property="og:image" content="${new URL(socialCard, siteOrigin).href}">`,
    '<meta property="og:image:width" content="1200">',
    '<meta property="og:image:height" content="630">',
    '<meta property="og:image:alt" content="Noticas: a private board for tasks and notes. Encrypted, open source, cloud or self-hosted.">',
    '<meta name="twitter:card" content="summary_large_image">',
  ];
  if (app) {
    // A data block, not a script: it never runs, so the page's script policy doesn't apply to it.
    tags.push(`<script type="application/ld+json">${JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'WebApplication',
      name: 'Noticas',
      url,
      description,
      applicationCategory: 'ProductivityApplication',
      operatingSystem: 'Web, Android',
      browserRequirements: 'Requires JavaScript.',
      isAccessibleForFree: true,
      offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
      license: 'https://www.gnu.org/licenses/agpl-3.0.html',
    }).replace(/</g, '\\u003c')}</script>`);
  }
  return html.replace(/<title>.*<\/title>/, `<title>${escape(title)}</title>\n  ${tags.join('\n  ')}`);
}

async function build() {
if (hosted) {
  if (!hostedAuthFields.supabaseUrl.test(SUPABASE_URL)) throw new Error('Set SUPABASE_URL to the project’s HTTPS origin.');
  if (!hostedAuthFields.publishableKey.test(SUPABASE_PUBLISHABLE_KEY)) throw new Error('Set SUPABASE_PUBLISHABLE_KEY to a Supabase publishable key.');
  if (placeholderPublishableKey.test(SUPABASE_PUBLISHABLE_KEY)) {
    throw new Error('SUPABASE_PUBLISHABLE_KEY is a placeholder key, so this app could not sign anyone in.');
  }
}

await rm(output, { recursive: true, force: true });
await mkdir(join(output, 'src'), { recursive: true });
await cp(favicon, join(output, 'favicon.svg'));

// Stage unbundled sources so core modules win over packages/board/src/core.js before bundling.
const stageDir = join(output, '.stage-src');
await mkdir(stageDir, { recursive: true });
await cp(boardSource, stageDir, { recursive: true });
await cp(coreSource, stageDir, { recursive: true });
if (hosted) {
  await writeFile(join(stageDir, 'auth-config.js'), authConfig({ supabaseUrl: SUPABASE_URL, publishableKey: SUPABASE_PUBLISHABLE_KEY }));
}

// Collapse initial chrome setup (init-chrome.js) into the entry chunk executed before auth/app.
const entryPoints = hosted
  ? {
      startup: join(stageDir, '_entry-startup.js'),
      auth: join(stageDir, '_entry-auth.js'),
      app: join(stageDir, 'app.js'),
    }
  : {
      startup: join(stageDir, '_entry-startup.js'),
      app: join(stageDir, '_entry-app.js'),
    };

if (hosted) {
  await writeFile(join(stageDir, '_entry-auth.js'), "import './init-chrome.js';\nimport './auth.js';\n");
  await writeFile(join(stageDir, '_entry-startup.js'), [
    "import { showRecovery } from './recovery.js';",
    "const app = document.querySelector('#app');",
    "try { await import('./_entry-auth.js'); }",
    "catch (error) { showRecovery(app, 'startup'); console.error(error); }",
  ].join('\n'));
} else {
  await writeFile(join(stageDir, '_entry-app.js'), "import './init-chrome.js';\nimport './app.js';\n");
  await writeFile(join(stageDir, '_entry-startup.js'), [
    "import { showRecovery } from './recovery.js';",
    "const app = document.querySelector('#app');",
    "try { await import('./_entry-app.js'); }",
    "catch (error) { showRecovery(app, 'startup'); console.error(error); }",
  ].join('\n'));
}

const bundleResult = await esbuild.build({
  absWorkingDir: stageDir,
  entryPoints,
  outdir: join(output, 'src'),
  bundle: true,
  splitting: true,
  format: 'esm',
  minify: true,
  treeShaking: true,
  target: ['es2022'],
  legalComments: 'none',
  entryNames: '[name]',
  chunkNames: 'chunk-[hash]',
  external: ['./android-platform.js'],
  metafile: true,
});

// Bundle and minify CSS @imports, resolving relative .woff2 URLs from styles/ into src/.
await esbuild.build({
  absWorkingDir: stageDir,
  entryPoints: [join(stageDir, 'styles.css')],
  bundle: true,
  minify: true,
  loader: { '.woff2': 'file' },
  assetNames: '[name]',
  outfile: join(output, 'src', 'styles.css'),
});

// Copy remaining static non-JS/CSS assets needed at runtime (license, starter image).
for (const file of await readdir(stageDir)) {
  if (/\.(jpg|txt)$/.test(file)) {
    await cp(join(stageDir, file), join(output, 'src', file));
  }
}

await rm(stageDir, { recursive: true, force: true });

if (hosted) {
  const installAssets = ['manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png'];
  for (const file of installAssets) await cp(join(webDir, file), join(output, file));
  // Android keeps an app icon it has fetched under the same address, so a new logo could install with the old one.
  // The manifest and the home screen link name each icon after its content; the plain names stay for notifications.
  const icons = {};
  await mkdir(join(output, 'icons'), { recursive: true });
  for (const file of installAssets.filter(name => name.endsWith('.png'))) {
    const named = `icons/${file.replace('.png', `-${createHash('sha256').update(await readFile(join(webDir, file))).digest('hex').slice(0, 12)}.png`)}`;
    await cp(join(webDir, file), join(output, named));
    icons[file] = named;
  }
  let manifest = await readFile(join(webDir, 'manifest.webmanifest'), 'utf8');
  for (const [file, named] of Object.entries(icons)) manifest = manifest.replaceAll(`"./${file}"`, `"./${named}"`);
  await writeFile(join(output, 'manifest.webmanifest'), JSON.stringify(JSON.parse(manifest)));
  // Named after its content too, so a new card isn't hidden behind one a link preview service already keeps.
  const socialCard = `icons/social-card-${createHash('sha256').update(await readFile(join(webDir, 'social-card.png'))).digest('hex').slice(0, 12)}.png`;
  await cp(join(webDir, 'social-card.png'), join(output, socialCard));

  // Tree-shake and minify @supabase/supabase-js into the global window.supabase shim expected by auth.js.
  await esbuild.build({
    absWorkingDir: webDir,
    stdin: {
      contents: "import { createClient } from '@supabase/supabase-js'; window.supabase = { createClient };",
      resolveDir: webDir,
      loader: 'js',
    },
    bundle: true,
    format: 'iife',
    minify: true,
    treeShaking: true,
    target: ['es2022'],
    legalComments: 'none',
    outfile: join(output, 'src', 'supabase.js'),
  });
  await cp(join(webDir, 'node_modules/@supabase/supabase-js/LICENSE'), join(output, 'src', 'supabase.LICENSE.txt'));

  // Preload only sign-in chunks; the board chunk (app.js) lazy-loads after signing in.
  const signInModules = staticPreloads(bundleResult.metafile, ['startup.js', 'auth.js']);
  // The download page offers the Android release downloads/android.json names, which GitHub serves.
  const apk = await readRelease(process.env.NOTICAS_ANDROID_JSON || undefined);
  const version = (await readFile(join(webDir, '../../VERSION'), 'utf8')).trim();
  if (apk && isNewer(apk.version, version)) throw new Error(`Android ${apk.version} is published, but VERSION says ${version}.`);
  const html = withApk(preloadModules(authenticatedIndex(await readBoardIndex({ installable: true }), SUPABASE_URL), signInModules), apk)
    .replace('href="./apple-touch-icon.png"', `href="./${icons['apple-touch-icon.png']}"`);
  const rawWorker = await readFile(join(webDir, 'scripts/sw.js'), 'utf8');
  const worker = (await esbuild.transform(rawWorker, { loader: 'js', minify: true, target: 'es2022' })).code.trim();
  const sourceAssets = (await readdir(join(output, 'src'))).filter(file => /\.(js|css|woff2|jpg)$/.test(file)).sort();
  const staticAssets = ['favicon.svg', ...installAssets, ...Object.values(icons)];
  const shell = [...staticAssets, ...sourceAssets.map(file => `src/${file}`)];
  // The home and download pages carry a copy of themselves for visitors and search engines that don't run scripts.
  const hostedPage = (page, release) => withStaticPage(html, page, apk).replace('href="./favicon.svg"', `href="/${release}/favicon.svg"`)
    .replaceAll('="./src/', `="/${release}/src/`).replaceAll('="./', '="/');
  const renderHome = release => minifyHTML(withPageInfo(hostedPage('home', release), { path: '/', title: 'Noticas – Encrypted Notes & Tasks', socialCard, app: true }));
  const renderDownload = release => minifyHTML(withPageInfo(hostedPage('download', release), { path: '/download', title: 'Get Noticas · Noticas', socialCard }));
  const renderShareErrors = release => Object.fromEntries(['emptyShare', 'failedShare'].map(kind => [
    kind, minifyHTML(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="color-scheme" content="light dark">
  <title>Noticas</title>
  <link rel="stylesheet" href="./${release}/src/styles.css">
</head>
<body><div id="app">${recoveryHTML(kind)}</div></body>
</html>`),
  ]));
  const robotsTxt = `User-agent: *\nAllow: /\n\nSitemap: ${siteOrigin}/sitemap.xml\n`;
  const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${['/', '/download'].map(path => `  <url><loc>${new URL(path, siteOrigin).href}</loc></url>`).join('\n')}\n</urlset>\n`;
  // Where the latest Android release is, for an installed app to compare with its own version; and the address the
  // site used to serve the APK at, for links to it from before releases moved to GitHub.
  const androidJson = `${JSON.stringify(apk ? { version: apk.version, code: apk.code, url: apk.url, ...(apk.majorCode ? { majorCode: apk.majorCode } : {}) } : null)}\n`;
  const redirects = apk ? `/noticas.apk ${apk.url} 302\n` : '';
  // X-Robots-Tag: noindex under /* keeps the hosted site out of search results until the public launch. Remove that
  // one then; the one under /releases/* stays, since only the home page itself should be listed.
  // A release's folder is named after a hash of its contents, so its files never change and browsers can keep them.
  const headers = [
    '/*',
    `  Content-Security-Policy: ${contentSecurityPolicy(html)}`,
    '  Cross-Origin-Opener-Policy: same-origin',
    '  Permissions-Policy: camera=(), microphone=(), geolocation=()',
    '  Referrer-Policy: no-referrer',
    '  Strict-Transport-Security: max-age=31536000; includeSubDomains',
    '  X-Content-Type-Options: nosniff',
    '  X-Frame-Options: DENY',
    '  X-Robots-Tag: noindex',
    '/',
    '  Cache-Control: no-cache',
    '/index.html',
    '  Cache-Control: no-cache',
    '/download',
    '  Cache-Control: no-cache',
    '/download.html',
    '  Cache-Control: no-cache',
    '/manifest.webmanifest',
    '  Cache-Control: no-cache',
    '/sw.js',
    '  Cache-Control: no-cache',
    '/noticas.apk',
    '  Cache-Control: no-store',
    '/releases/*',
    '  Cache-Control: public, max-age=31536000, immutable',
    '  X-Robots-Tag: noindex',
    '/icons/*',
    '  Cache-Control: public, max-age=31536000, immutable',
    '/android.json',
    '  Cache-Control: no-cache',
    '  Access-Control-Allow-Origin: *',
    '',
  ].join('\n');
  const hash = createHash('sha256')
    .update(worker)
    .update(renderHome('releases/__RELEASE__'))
    .update(renderDownload('releases/__RELEASE__'))
    .update(JSON.stringify(renderShareErrors('releases/__RELEASE__')))
    .update(robotsTxt)
    .update(sitemapXml)
    .update(androidJson)
    .update(redirects)
    .update(headers);
  for (const file of [...shell, socialCard]) hash.update(file).update(await readFile(join(output, file)));
  const releaseHash = hash.digest('hex').slice(0, 24);
  const release = `releases/${releaseHash}`;
  const releaseFavicon = `${release}/favicon.svg`;
  await mkdir(join(output, release), { recursive: true });
  await cp(join(output, 'favicon.svg'), join(output, releaseFavicon));
  await rename(join(output, 'src'), join(output, release, 'src'));
  const home = renderHome(release);
  await writeFile(join(output, 'index.html'), home);
  // The same shell at /download opens the download page.
  await writeFile(join(output, 'download.html'), renderDownload(release));
  // A release's own copy of the shell names the home page as the one to list.
  await writeFile(join(output, release, 'index.html'), home);
  await writeFile(join(output, 'robots.txt'), robotsTxt);
  await writeFile(join(output, 'sitemap.xml'), sitemapXml);
  await writeFile(join(output, 'android.json'), androidJson);
  if (redirects) await writeFile(join(output, '_redirects'), redirects);
  const shareErrors = renderShareErrors(release);
  // Keep VERSION, SHELL, and SHARE_ERRORS on their own unminified header lines for release.mjs.
  await writeFile(join(output, 'sw.js'), [
    `const VERSION = ${JSON.stringify(releaseHash)};`,
    `const SHELL = ${JSON.stringify([`${release}/`, releaseFavicon, ...staticAssets, ...sourceAssets.map(file => `${release}/src/${file}`)])};`,
    `const SHARE_ERRORS = ${JSON.stringify(shareErrors)};`,
    worker,
  ].join('\n'));
  await writeFile(join(output, '_headers'), headers);
} else {
  const offlinePreloads = staticPreloads(bundleResult.metafile, ['startup.js', 'app.js']);
  await writeFile(join(output, 'index.html'), minifyHTML(preloadModules(await readBoardIndex(), offlinePreloads)));
}

console.log(`Built Noticas → ${outputName}/`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  await build();
}
