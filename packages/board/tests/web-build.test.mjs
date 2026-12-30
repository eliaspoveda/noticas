import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { access, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { contentSecurityPolicy } from '../assets.mjs';

const execFileAsync = promisify(execFile);
const webDir = fileURLToPath(new URL('../../../apps/web', import.meta.url));
const buildScript = join(webDir, 'scripts/build.mjs');
const releaseScript = join(webDir, 'scripts/release.mjs');
const serveScript = join(webDir, 'scripts/serve.mjs');

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = /** @type {net.AddressInfo} */ (server.address());
      server.close(() => resolve(port));
    });
  });
}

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
    assert.ok(appJs.includes('noticas.category-tabs.v1') && appJs.includes('dataset.categoryTabs="side"'), 'bundles category tabs startup setup');
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test('hosted web build emits release chunks, CSP headers, service worker, static pages, and android.json', async t => {
  const hasSupabase = await access(join(webDir, 'node_modules/@supabase/supabase-js/package.json')).then(() => true, () => false);
  if (!hasSupabase && !process.env.CI) {
    t.skip('apps/web/node_modules/@supabase/supabase-js not installed');
    return;
  }
  assert.ok(hasSupabase, 'apps/web/node_modules/@supabase/supabase-js must be installed in CI');
  const tmpRoot = await mkdtemp(join(tmpdir(), 'noticas-web-hosted-'));
  const out = join(tmpRoot, 'dist-hosted');
  let serverProcess = null;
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
    assert.ok(authBundle.includes('noticas.category-tabs.v1') && authBundle.includes('dataset.categoryTabs="side"'), 'hosted entry applies saved category tabs preference on startup');

    const releaseCss = await readFile(join(releaseSrc, 'styles.css'), 'utf8');
    assert.match(releaseCss, /url\(["']?\.\/jetbrains-mono-latin-wght-normal\.woff2["']?\)/, 'hosted styles.css resolves sibling font URLs');
    assert.doesNotMatch(releaseCss, /url\(["']?\.\.\//, 'hosted styles.css has no parent-relative URLs');

    assert.match(sw, /font-src 'self'/, 'sw.js share error CSP allows bundled @font-face fonts');

    const headers = await readFile(join(out, '_headers'), 'utf8');
    assert.ok(headers.includes(`Content-Security-Policy: ${contentSecurityPolicy(index)}`));
    assert.ok(headers.includes('X-Frame-Options: DENY'));
    assert.ok(headers.includes('Cross-Origin-Opener-Policy: same-origin'));
    assert.match(headers, /^\/noticas\.apk\n {2}Cache-Control: no-store$/m);
    for (const path of ['/', '/index.html', '/download', '/download.html', '/manifest.webmanifest', '/sw.js']) {
      const escaped = path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      assert.match(headers, new RegExp(`^${escaped}\\n {2}Cache-Control: no-cache$`, 'm'), `no-cache header for ${path}`);
    }

    await assert.rejects(access(join(out, 'src/auth-config.js')), 'does not emit obsolete unversioned src/auth-config.js');
    assert.ok(authBundle.includes('https://yvvuhiqhqhaafekhdxvv.supabase.co'), 'bundles supabaseUrl into versioned auth entry');
    assert.ok(authBundle.includes('sb_publishable_1IXdS2GHEdHYpt0cuL-2ng_K4SY3xhM'), 'bundles publishableKey into versioned auth entry');

    const androidJson = JSON.parse(await readFile(join(out, 'android.json'), 'utf8'));
    assert.ok(androidJson && typeof androidJson.version === 'string' && typeof androidJson.code === 'number');

    const port = await freePort();
    serverProcess = spawn(process.execPath, [serveScript, '--hosted'], {
      cwd: tmpRoot,
      env: { ...process.env, PORT: String(port) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    await new Promise((resolve, reject) => {
      serverProcess.once('error', reject);
      serverProcess.once('exit', code => reject(new Error(`serve.mjs exited early (${code})`)));
      serverProcess.stdout.on('data', chunk => {
        if (String(chunk).includes('Noticas is ready')) resolve();
      });
    });

    const homeRes = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(homeRes.status, 200);
    assert.equal(homeRes.headers.get('x-frame-options'), 'DENY');
    assert.equal(homeRes.headers.get('cross-origin-opener-policy'), 'same-origin');
    assert.equal(homeRes.headers.get('permissions-policy'), 'camera=(), microphone=(), geolocation=()');
    assert.equal(homeRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(homeRes.headers.get('referrer-policy'), 'no-referrer');

    const apkRes = await fetch(`http://127.0.0.1:${port}/noticas.apk`, { redirect: 'manual' });
    assert.equal(apkRes.status, 302);
    assert.equal(apkRes.headers.get('location'), androidJson.url);
    assert.equal(apkRes.headers.get('cache-control'), 'no-store');
  } finally {
    serverProcess?.kill();
    await rm(tmpRoot, { recursive: true, force: true });
  }
});

test('hosted web build rejects placeholder publishable keys', async () => {
  const out = await mkdtemp(join(tmpdir(), 'noticas-web-placeholder-'));
  try {
    await assert.rejects(
      execFileAsync(process.execPath, [buildScript, '--hosted'], {
        cwd: webDir,
        env: {
          ...process.env,
          NOTICAS_OUT_DIR: out,
          SUPABASE_URL: 'https://yvvuhiqhqhaafekhdxvv.supabase.co',
          SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test_0123456789abcdef',
        },
      }),
      /placeholder key/i,
    );
  } finally {
    await rm(out, { recursive: true, force: true });
  }
});

test('hosted web build is offline-deterministic, hashes all hosted metadata, and skips no-op release staging', async t => {
  const hasSupabase = await access(join(webDir, 'node_modules/@supabase/supabase-js/package.json')).then(() => true, () => false);
  if (!hasSupabase && !process.env.CI) {
    t.skip('apps/web/node_modules/@supabase/supabase-js not installed');
    return;
  }
  assert.ok(hasSupabase, 'apps/web/node_modules/@supabase/supabase-js must be installed in CI');
  const tmpRoot = await mkdtemp(join(tmpdir(), 'noticas-web-hash-'));
  let liveServer = null;
  try {
    const baseEnv = {
      ...process.env,
      // Offline project hostname that would fail if build.mjs attempted any network call.
      SUPABASE_URL: 'https://offlineproject.supabase.co',
      SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_1IXdS2GHEdHYpt0cuL-2ng_K4SY3xhM',
    };
    const readVersion = async dir => {
      const sw = await readFile(join(dir, 'sw.js'), 'utf8');
      return JSON.parse(sw.match(/^const VERSION = (".*");$/m)?.[1] ?? 'null');
    };

    const buildA = join(tmpRoot, 'build-a');
    const buildB = join(tmpRoot, 'build-b');
    await execFileAsync(process.execPath, [buildScript, '--hosted'], {
      cwd: webDir,
      env: { ...baseEnv, NOTICAS_OUT_DIR: buildA },
    });
    await execFileAsync(process.execPath, [buildScript, '--hosted'], {
      cwd: webDir,
      env: { ...baseEnv, NOTICAS_OUT_DIR: buildB },
    });
    const versionA = await readVersion(buildA);
    const versionB = await readVersion(buildB);
    assert.match(versionA, /^[a-f0-9]{24}$/);
    assert.equal(versionA, versionB, 'identical hosted builds emit the exact same sw.js VERSION hash');

    // Changing downloads/android.json metadata (even majorCode, which only appears in android.json) changes VERSION.
    const defaultAndroid = JSON.parse(await readFile(join(webDir, 'downloads/android.json'), 'utf8'));
    const altAndroidFile = join(tmpRoot, 'alt-android.json');
    const altMajorCode = defaultAndroid.majorCode === defaultAndroid.code
      ? defaultAndroid.code - 1
      : defaultAndroid.code;
    await writeFile(altAndroidFile, JSON.stringify({ ...defaultAndroid, majorCode: altMajorCode }));
    const buildAltApk = join(tmpRoot, 'build-alt-apk');
    await execFileAsync(process.execPath, [buildScript, '--hosted'], {
      cwd: webDir,
      env: { ...baseEnv, NOTICAS_OUT_DIR: buildAltApk, NOTICAS_ANDROID_JSON: altAndroidFile },
    });
    const versionAltApk = await readVersion(buildAltApk);
    assert.notEqual(versionAltApk, versionA, 'changing android.json changes sw.js VERSION hash');

    // Changing SUPABASE_URL (which updates _headers Content-Security-Policy and auth config) changes VERSION.
    const buildAltHeaders = join(tmpRoot, 'build-alt-headers');
    await execFileAsync(process.execPath, [buildScript, '--hosted'], {
      cwd: webDir,
      env: { ...baseEnv, NOTICAS_OUT_DIR: buildAltHeaders, SUPABASE_URL: 'https://otherproject.supabase.co' },
    });
    const versionAltHeaders = await readVersion(buildAltHeaders);
    assert.notEqual(versionAltHeaders, versionA, 'changing _headers / SUPABASE_URL changes sw.js VERSION hash');

    // Verify release.mjs skips no-op deploys, supports --force, and handles 404 on brand-new environments.
    const workDir = join(tmpRoot, 'web-work');
    await execFileAsync(process.execPath, [buildScript, '--hosted'], {
      cwd: webDir,
      env: { ...baseEnv, NOTICAS_OUT_DIR: join(workDir, 'dist-hosted') },
    });
    const builtSw = await readFile(join(workDir, 'dist-hosted/sw.js'), 'utf8');
    let liveStatus = 200;
    const liveBody = builtSw;
    let swRequests = 0;
    let assetRequests = 0;
    liveServer = http.createServer((req, res) => {
      if (req.url === '/sw.js') {
        swRequests++;
        res.writeHead(liveStatus, { 'Content-Type': 'application/javascript' });
        res.end(liveStatus === 200 ? liveBody : 'Not Found');
        return;
      }
      assetRequests++;
      res.writeHead(404);
      res.end();
    });
    await new Promise(resolve => liveServer.listen(0, '127.0.0.1', resolve));
    const { port } = /** @type {net.AddressInfo} */ (liveServer.address());
    const siteOrigin = `http://127.0.0.1:${port}`;

    // 1. Live /sw.js already matches built VERSION: skip deploy without staging .cloudflare or fetching assets.
    const skipOut = join(tmpRoot, 'github-output-skip.txt');
    const skipDir = join(tmpRoot, 'stage-skip');
    const { stdout: skipStdout } = await execFileAsync(process.execPath, [releaseScript, 'stage', skipDir], {
      cwd: workDir,
      env: { ...process.env, SITE_ORIGIN: siteOrigin, GITHUB_OUTPUT: skipOut },
    });
    assert.match(skipStdout, new RegExp(`Release ${versionA} is already live; skipping deploy\\.`));
    assert.equal(await readFile(skipOut, 'utf8'), 'changed=false\n');
    assert.equal(swRequests, 1);
    assert.equal(assetRequests, 0);
    await assert.rejects(access(join(skipDir, '.cloudflare')), 'does not stage .cloudflare when unchanged');

    // 2. Same live /sw.js with --force: stages .cloudflare and outputs changed=true.
    const forceOut = join(tmpRoot, 'github-output-force.txt');
    const forceDir = join(tmpRoot, 'stage-force');
    await execFileAsync(process.execPath, [releaseScript, 'stage', forceDir, '--force'], {
      cwd: workDir,
      env: { ...process.env, SITE_ORIGIN: siteOrigin, GITHUB_OUTPUT: forceOut },
    });
    assert.equal(await readFile(forceOut, 'utf8'), 'changed=true\n');
    await access(join(forceDir, '.cloudflare/output/v1/workers/default/assets/sw.js'));

    // 3. Brand-new environment where /sw.js returns 404: treats previous as null and stages .cloudflare.
    liveStatus = 404;
    const freshOut = join(tmpRoot, 'github-output-fresh.txt');
    const freshDir = join(tmpRoot, 'stage-fresh');
    await execFileAsync(process.execPath, [releaseScript, 'stage', freshDir], {
      cwd: workDir,
      env: { ...process.env, SITE_ORIGIN: siteOrigin, GITHUB_OUTPUT: freshOut },
    });
    assert.equal(await readFile(freshOut, 'utf8'), 'changed=true\n');
    await access(join(freshDir, '.cloudflare/output/v1/workers/default/assets/sw.js'));
  } finally {
    liveServer?.close();
    await rm(tmpRoot, { recursive: true, force: true });
  }
});
