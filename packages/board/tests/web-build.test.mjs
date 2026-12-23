import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { access, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { contentSecurityPolicy } from '../assets.mjs';

const execFileAsync = promisify(execFile);
const webDir = fileURLToPath(new URL('../../../apps/web', import.meta.url));
const buildScript = join(webDir, 'scripts/build.mjs');

test('offline web build bundles and minifies JS, CSS, and HTML into optimal chunks', async () => {
  const out = await mkdtemp(join(tmpdir(), 'noticas-web-offline-'));
  try {
    await execFileAsync(process.execPath, [buildScript], {
      cwd: webDir,
      env: { ...process.env, NOTICAS_OUT_DIR: out },
    });
    const srcFiles = await readdir(join(out, 'src'));
    const jsFiles = srcFiles.filter(f => f.endsWith('.js'));
    assert.ok(jsFiles.includes('startup.js'), 'emits startup.js');
    assert.ok(jsFiles.includes('app.js'), 'emits app.js');
    assert.ok(jsFiles.length <= 4, `expected <= 4 JS chunks, got ${jsFiles.length}: ${jsFiles.join(', ')}`);
    assert.ok(srcFiles.includes('styles.css'), 'emits minified styles.css');
    assert.ok(srcFiles.includes('starter-daisies.jpg'), 'copies starter-daisies.jpg');

    const html = await readFile(join(out, 'index.html'), 'utf8');
    assert.ok(!html.includes('\n'), 'offline index.html is minified');
    assert.ok(html.includes('rel="modulepreload" href="./src/app.js"'), 'preloads app.js');
    const policy = contentSecurityPolicy(html);
    assert.match(policy, /script-src 'self'/);
    assert.doesNotMatch(policy, /unsafe-eval/);

    const css = await readFile(join(out, 'src/styles.css'), 'utf8');
    assert.match(css, /url\(["']?\.\/jetbrains-mono-latin-wght-normal\.woff2["']?\)/, 'rewrites relative font URLs to ./ in bundled styles.css');
    assert.doesNotMatch(css, /url\(["']?\.\.\//, 'bundled styles.css does not contain parent-relative URLs');
    const fontUrls = [...css.matchAll(/url\(([^)]+\.woff2["']?)\)/g)].map(m => m[1].replace(/^["']|["']$/g, ''));
    assert.ok(fontUrls.length >= 6, `expected bundled font URLs, got ${fontUrls.length}`);
    for (const url of fontUrls) {
      assert.ok(url.startsWith('./'), `font URL is sibling-relative: ${url}`);
      assert.ok(srcFiles.includes(url.slice(2)), `font asset exists in src/: ${url}`);
    }
    assert.ok(!css.includes('/* Omarchy'), 'strips CSS comments');

    const appJs = await readFile(join(out, 'src/app.js'), 'utf8');
    assert.ok(appJs.includes('noticas.topbar.v1') && appJs.includes('dataset.topbar="hidden"'), 'bundles topbar startup setup');
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test('hosted web build emits release chunks, CSP headers, service worker, static pages, and android.json', async t => {
  const hasSupabase = await access(join(webDir, 'node_modules/@supabase/supabase-js/package.json')).then(() => true, () => false);
  if (!hasSupabase) {
    t.skip('apps/web/node_modules/@supabase/supabase-js not installed in root-only CI');
    return;
  }
  const out = await mkdtemp(join(tmpdir(), 'noticas-web-hosted-'));
  try {
    await execFileAsync(process.execPath, [buildScript, '--hosted'], {
      cwd: webDir,
      env: {
        ...process.env,
        NOTICAS_OUT_DIR: out,
        SUPABASE_URL: 'https://yvvuhiqhqhaafekhdxvv.supabase.co',
        SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_1IXdS2GHEdHYpt0cuL-2ng_K4SY3xhM',
      },
    });
    const sw = await readFile(join(out, 'sw.js'), 'utf8');
    const version = JSON.parse(sw.match(/^const VERSION = (".*");$/m)?.[1] ?? 'null');
    const shell = JSON.parse(sw.match(/^const SHELL = (\[.*\]);$/m)?.[1] ?? 'null');
    assert.match(version, /^[a-f0-9]{24}$/, 'sw.js VERSION header matches release.mjs');
    assert.ok(Array.isArray(shell) && shell.length > 0, 'sw.js SHELL header matches release.mjs');

    const releaseSrc = join(out, 'releases', version, 'src');
    const srcFiles = await readdir(releaseSrc);
    const jsFiles = srcFiles.filter(f => f.endsWith('.js'));
    assert.ok(jsFiles.includes('startup.js') && jsFiles.includes('auth.js') && jsFiles.includes('app.js') && jsFiles.includes('supabase.js'));
    assert.ok(jsFiles.length <= 7, `expected <= 7 hosted JS chunks, got ${jsFiles.length}: ${jsFiles.join(', ')}`);
    for (const f of srcFiles) assert.match(f, /^[\w.-]+$/, `flat safe filename: ${f}`);

    const index = await readFile(join(out, 'index.html'), 'utf8');
    const download = await readFile(join(out, 'download.html'), 'utf8');
    assert.ok(index.includes(`/releases/${version}/src/startup.js`));
    assert.ok(!index.includes(`rel="modulepreload" href="/releases/${version}/src/app.js"`), 'does not preload board app.js on sign-in');
    assert.ok(index.includes(`rel="modulepreload" href="/releases/${version}/src/auth.js"`), 'preloads sign-in auth.js');
    assert.ok(download.includes('Get Noticas'));
    // The hosted entry (auth.js + its preloaded chunks) applies the saved desktop top bar preference before app.js loads.
    const authPreloads = [...index.matchAll(new RegExp(`href="/releases/${version}/src/([\\w.-]+\\.js)"`, 'g'))].map(m => m[1]);
    const authBundle = (await Promise.all(authPreloads.map(file => readFile(join(releaseSrc, file), 'utf8')))).join('\n');
    assert.ok(authBundle.includes('noticas.topbar.v1') && authBundle.includes('dataset.topbar="hidden"'), 'hosted entry applies saved topbar preference on startup');

    const releaseCss = await readFile(join(releaseSrc, 'styles.css'), 'utf8');
    assert.match(releaseCss, /url\(["']?\.\/jetbrains-mono-latin-wght-normal\.woff2["']?\)/, 'hosted styles.css resolves sibling font URLs');
    assert.doesNotMatch(releaseCss, /url\(["']?\.\.\//, 'hosted styles.css has no parent-relative URLs');

    const headers = await readFile(join(out, '_headers'), 'utf8');
    assert.ok(headers.includes(`Content-Security-Policy: ${contentSecurityPolicy(index)}`));

    const authConfigText = await readFile(join(out, 'src/auth-config.js'), 'utf8');
    assert.match(authConfigText, /^export const supabaseUrl = "https:\/\/yvvuhiqhqhaafekhdxvv\.supabase\.co";$/m);
    assert.match(authConfigText, /^export const publishableKey = "sb_publishable_1IXdS2GHEdHYpt0cuL-2ng_K4SY3xhM";$/m);

    const androidJson = JSON.parse(await readFile(join(out, 'android.json'), 'utf8'));
    assert.ok(androidJson && typeof androidJson.version === 'string' && typeof androidJson.code === 'number');
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});
