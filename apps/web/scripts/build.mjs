import { mkdir, cp, rm, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { contentSecurityPolicy, copyBoard, preloadModules, readBoardIndex, staticImports } from '../../../packages/board/assets.mjs';
import { authenticatedIndex, copyAuthAssets, hostedAuthFields } from '../../../packages/board/auth-assets.mjs';
import { isNewer, readRelease, withApk } from './apk.mjs';
import { recoveryHTML } from '../../../packages/board/src/recovery.js';
import { withStaticPage } from '../../../packages/board/static-pages.mjs';

const hosted = process.argv.includes('--hosted');
const output = hosted ? 'dist-hosted' : 'dist';
const { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } = process.env;
// Where the hosted site is served, for the addresses search engines and link previews need in full.
const siteOrigin = process.env.SITE_ORIGIN || 'https://noticas.org';
const description = 'A private, beautiful and fun board for tasks and notes. End-to-end encrypted, open source, and runs in the cloud or on your own server.';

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
  // Named after its content too, so a new card isn't hidden behind one a link preview service already keeps.
  const socialCard = `icons/social-card-${createHash('sha256').update(await readFile('social-card.png')).digest('hex').slice(0, 12)}.png`;
  await cp('social-card.png', `${output}/${socialCard}`);
  await copyAuthAssets(output, { supabaseUrl: SUPABASE_URL, publishableKey: SUPABASE_PUBLISHABLE_KEY });
  // The sign-in page's modules; the board's load after signing in, while the service worker stores them.
  const signInModules = await staticImports(`${output}/src`, ['recovery.js', 'theme.js', 'list-width.js', 'auth.js']);
  // The download page offers the Android release downloads/android.json names, which GitHub serves.
  const apk = await readRelease();
  const version = (await readFile('../../VERSION', 'utf8')).trim();
  if (apk && isNewer(apk.version, version)) throw new Error(`Android ${apk.version} is published, but VERSION says ${version}.`);
  const html = withApk(preloadModules(authenticatedIndex(await readBoardIndex({ installable: true }), SUPABASE_URL), signInModules), apk)
    .replace('href="./apple-touch-icon.png"', `href="./${icons['apple-touch-icon.png']}"`);
  const worker = await readFile('scripts/sw.js', 'utf8');
  const sourceAssets = (await readdir(`${output}/src`)).filter(file => /\.(js|css|woff2|jpg)$/.test(file)).sort();
  const staticAssets = ['favicon.svg', ...installAssets, ...Object.values(icons)];
  const shell = [...staticAssets, ...sourceAssets.map(file => `src/${file}`)];
  const hash = createHash('sha256').update(worker).update(html);
  for (const file of shell) hash.update(file).update(await readFile(`${output}/${file}`));
  const releaseHash = hash.digest('hex').slice(0, 24);
  const release = `releases/${releaseHash}`;
  const releaseFavicon = `${release}/favicon.svg`;
  // The home and download pages carry a copy of themselves for visitors and search engines that don't run scripts.
  const hostedPage = page => withStaticPage(html, page, apk).replace('href="./favicon.svg"', `href="/${releaseFavicon}"`)
    .replaceAll('="./src/', `="/${release}/src/`).replaceAll('="./', '="/');
  await mkdir(`${output}/${release}`, { recursive: true });
  await cp(`${output}/favicon.svg`, `${output}/${releaseFavicon}`);
  await rename(`${output}/src`, `${output}/${release}/src`);
  const home = withPageInfo(hostedPage('home'), { path: '/', title: 'Noticas – Notes & Tasks', socialCard, app: true });
  await writeFile(`${output}/index.html`, home);
  // The same shell at /download opens the download page.
  await writeFile(`${output}/download.html`, withPageInfo(hostedPage('download'), { path: '/download', title: 'Get Noticas · Noticas', socialCard }));
  // A release's own copy of the shell names the home page as the one to list.
  await writeFile(`${output}/${release}/index.html`, home);
  await writeFile(`${output}/robots.txt`, `User-agent: *\nAllow: /\n\nSitemap: ${siteOrigin}/sitemap.xml\n`);
  await writeFile(`${output}/sitemap.xml`, `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${['/', '/download'].map(path => `  <url><loc>${new URL(path, siteOrigin).href}</loc></url>`).join('\n')}
</urlset>
`);
  // Where the latest Android release is, for an installed app to compare with its own version; and the address the
  // site used to serve the APK at, for links to it from before releases moved to GitHub.
  await writeFile(`${output}/android.json`, `${JSON.stringify(apk ? { version: apk.version, code: apk.code, url: apk.url } : null)}\n`);
  if (apk) await writeFile(`${output}/_redirects`, `/noticas.apk ${apk.url} 302\n`);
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
    `const VERSION = ${JSON.stringify(releaseHash)};`,
    `const SHELL = ${JSON.stringify([`${release}/`, releaseFavicon, ...staticAssets, ...sourceAssets.map(file => `${release}/src/${file}`)])};`,
    `const SHARE_ERRORS = ${JSON.stringify(shareErrors)};`,
    worker,
  ].join('\n'));
  // X-Robots-Tag: noindex under /* keeps the hosted site out of search results until the public launch. Remove that
  // one then; the one under /releases/* stays, since only the home page itself should be listed.
  // A release's folder is named after a hash of its contents, so its files never change and browsers can keep them.
  await writeFile(`${output}/_headers`, `/*\n  Content-Security-Policy: ${contentSecurityPolicy(home)}\n  Referrer-Policy: no-referrer\n  X-Content-Type-Options: nosniff\n  X-Robots-Tag: noindex\n/sw.js\n  Cache-Control: no-cache\n/releases/*\n  Cache-Control: public, max-age=31536000, immutable\n  X-Robots-Tag: noindex\n/icons/*\n  Cache-Control: public, max-age=31536000, immutable\n/android.json\n  Cache-Control: no-cache\n  Access-Control-Allow-Origin: *\n`);
} else {
  await writeFile(`${output}/index.html`, await readBoardIndex());
}

console.log(`Built Noticas → ${output}/`);
