import http from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import { resolve, extname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { authConfig, authenticatedIndex, authLibraries } from './auth-assets.mjs';
const hosted = process.argv.includes('--hosted');
const preview = hosted || process.argv.includes('--dist');
const authPreview = process.argv.includes('--auth') ? await (await import('./dev-auth.mjs')).localAuth() : null;
const root = resolve(hosted ? 'dist-hosted' : preview ? 'dist' : '.');
const coreSource = fileURLToPath(new URL('../../../packages/core/src/', import.meta.url));
const sharedFiles = new Map(preview ? [] : (await readdir(coreSource, { withFileTypes: true }))
  .filter(entry => entry.isFile() && entry.name.endsWith('.js'))
  .map(({ name }) => [join('src', name), join(coreSource, name)]));
if (authPreview) {
  for (const [file, source] of Object.entries(authLibraries)) sharedFiles.set(join(...file.split('/')), resolve(source));
}
const rootFiles = ['index.html', 'favicon.svg', ...(hosted ? ['sw.js'] : [])];
const port = Number(process.env.PORT || 4173);
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
http.createServer(async (req, res) => {
  try {
    const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    const file = resolve(root, `.${path === '/' ? '/index.html' : path}`);
    const relative = file.slice(root.length + 1);
    if (!file.startsWith(root + sep) || relative.split(sep).some(p => p.startsWith('.')) || !rootFiles.includes(relative) && !relative.startsWith('src' + sep)) {
      res.writeHead(404); res.end('Not found'); return;
    }
    let body = authPreview && relative === join('src', 'auth-config.js')
      ? authConfig(authPreview) : await readFile(sharedFiles.get(relative) ?? file);
    if (authPreview && relative === 'index.html') body = authenticatedIndex(body.toString(), authPreview.supabaseUrl);
    res.writeHead(200, { 'Content-Type': mime[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
    res.end(body);
  } catch { res.writeHead(404); res.end('Not found'); }
}).listen(port, '127.0.0.1', () => console.log(`Noticas is ready at http://127.0.0.1:${port} (${root})`));
