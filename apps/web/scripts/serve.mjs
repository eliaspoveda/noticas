import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { readRelease, withApk } from './apk.mjs';
import { resolve, extname, join, sep } from 'node:path';
import { boardSource, contentSecurityPolicy, coreSource, favicon, readBoardIndex, reviewPages } from '../../../packages/board/assets.mjs';
import { authConfig, authenticatedIndex, authLibraries } from '../../../packages/board/auth-assets.mjs';
const hosted = process.argv.includes('--hosted');
const preview = hosted || process.argv.includes('--dist');
const authPreview = process.argv.includes('--auth') ? await (await import('./dev-auth.mjs')).localAuth() : null;
const root = resolve(hosted ? 'dist-hosted' : preview ? 'dist' : '.');
const sharedFiles = new Map();
if (!preview) sharedFiles.set('favicon.svg', favicon);
if (authPreview) {
  for (const [file, source] of Object.entries(authLibraries)) sharedFiles.set(join(...file.split('/')), resolve(source));
}
const rootFiles = ['index.html', 'favicon.svg', 'sw.js', ...(hosted ? ['download.html', 'manifest.webmanifest', 'robots.txt', 'sitemap.xml', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png', 'android.json'] : [])];
// A leftover service worker from an earlier --hosted preview on this port would keep serving its cached build.
const clearWorker = [
  'self.addEventListener("install", () => self.skipWaiting());',
  'self.addEventListener("activate", event => event.waitUntil((async () => {',
  '  await self.clients.claim();',
  '  const names = await caches.keys();',
  '  await Promise.all(names.filter(name => name.startsWith("noticas-")).map(name => caches.delete(name)));',
  '  const clients = await self.clients.matchAll({ type: "window" });',
  '  await self.registration.unregister();',
  '  await Promise.all(clients.map(client => client.navigate(client.url).catch(() => {})));',
  '})()));',
  '',
].join('\n');
// The design review pages, such as /themes.html, are served only from source, never from a build.
if (!preview) {
  for (const [file, source] of Object.entries(reviewPages)) {
    sharedFiles.set(file, source);
    rootFiles.push(file);
  }
}
// Core modules win over board files of the same name, as in build.mjs. Looked up per request so new files work without a restart.
async function sourceFile(relative) {
  // Core modules may sit one folder down, as shared-lists/ does.
  const parts = relative.split(sep);
  if (preview || parts[0] !== 'src' || parts.length < 2 || parts.length > 3) return undefined;
  for (const source of [coreSource, boardSource]) {
    const candidate = join(source, ...parts.slice(1));
    if (await stat(candidate).then(s => s.isFile(), () => false)) return candidate;
  }
  return undefined;
}
const port = Number(process.env.PORT || 4173);
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.json': 'application/json' };
const securityHeaders = index => ({
  'Cache-Control': 'no-store',
  'Content-Security-Policy': contentSecurityPolicy(index),
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
});
http.createServer(async (req, res) => {
  try {
    let path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    if (hosted && path === '/noticas.apk') {
      const index = await readFile(join(root, 'index.html'), 'utf8');
      const apk = JSON.parse(await readFile(join(root, 'android.json'), 'utf8'));
      if (apk?.url) {
        res.writeHead(302, { ...securityHeaders(index), Location: apk.url });
        res.end();
        return;
      }
    }
    // The download page is the app's shell at another address, as in the hosted build.
    if (path === '/download') path = hosted ? '/download.html' : '/index.html';
    const file = resolve(root, `.${path.endsWith('/') ? `${path}index.html` : path}`);
    const relative = file.slice(root.length + 1);
    const releaseAsset = hosted && /^releases\/[a-f0-9]{24}\/(?:index\.html|favicon\.svg|src\/(?:[\w-]+\/)?[\w.-]+)$/.test(relative);
    if (!file.startsWith(root + sep) || relative.split(sep).some(p => p.startsWith('.')) || (!rootFiles.includes(relative) && !relative.startsWith('src' + sep) && !releaseAsset && !(hosted && /^icons\/[\w-]+\.png$/.test(relative)))) {
      res.writeHead(404); res.end('Not found'); return;
    }
    // Every file goes out with the policy the hosted site sends, as its _headers file does.
    const index = preview ? await readFile(join(root, 'index.html'), 'utf8') : authPreview
      ? withApk(authenticatedIndex(await readBoardIndex(), authPreview.supabaseUrl), await readRelease())
      : await readBoardIndex();
    let body;
    if (!preview && relative === 'index.html') body = index;
    else if (!hosted && relative === 'sw.js') body = clearWorker;
    else if (authPreview && relative === join('src', 'auth-config.js')) body = authConfig(authPreview);
    else body = await readFile(sharedFiles.get(relative) ?? await sourceFile(relative) ?? file);
    res.writeHead(200, { 'Content-Type': mime[extname(file)] || 'application/octet-stream', ...securityHeaders(index) });
    res.end(body);
  } catch { res.writeHead(404); res.end('Not found'); }
}).listen(port, '127.0.0.1', () => console.log(`Noticas is ready at http://127.0.0.1:${port} (${root})`));
