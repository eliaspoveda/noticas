import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readBoardIndex } from '../assets.mjs';
import { withStaticPage } from '../static-pages.mjs';
import { copy as t } from '../src/text.js';

const inNoscript = html => html.match(/<div id="app">\s*<noscript>([\s\S]*?)<\/noscript>\s*<main id="main" class="app-status startup-screen"/)?.[1];

test('the home page’s HTML carries its headline and points for readers that don’t run scripts', async () => {
  const shell = await readBoardIndex({ installable: true });
  const page = withStaticPage(shell, 'home');
  const copy = inNoscript(page);
  assert.ok(copy, 'the copy sits in a noscript before the startup screen');
  assert.ok(copy.includes(t.landingHeadlineText));
  assert.match(copy, /A <em>private<\/em> board<br>for tasks and notes\./);
  for (const point of t.landingPoints) assert.ok(copy.includes(`<strong>${point}</strong>`), point);
  assert.ok(copy.includes('href="./download"'));
  assert.ok(copy.includes(t.needsJavaScript));
  // Buttons need scripts, so the copy has none; the startup screen people see with scripts is unchanged.
  assert.doesNotMatch(copy, /<button/);
  assert.equal(page.replace(/\s*<noscript><div class="signin-page[\s\S]*?<\/noscript>/, ''), shell);
});

test('the download page’s HTML lists the platforms and links to the Android release', async () => {
  const shell = await readBoardIndex({ installable: true });
  const apk = { version: '1.2.0', url: 'https://github.com/eliaspoveda/noticas/releases/download/v1.2.0/noticas-1.2.0.apk' };
  const copy = inNoscript(withStaticPage(shell, 'download', apk));
  assert.ok(copy.includes(`<h1 tabindex="-1">${t.download.title}</h1>`));
  for (const name of Object.values(t.download.platforms)) assert.ok(copy.includes(name), name);
  assert.ok(copy.includes(`href="${apk.url}"`));
  assert.ok(copy.includes(t.download.version('1.2.0')));
  assert.doesNotMatch(copy, /<button/);
  assert.ok(inNoscript(withStaticPage(shell, 'download')).includes(t.download.comingSoon));
});

test('the server sends the page’s own policy, which allows only its own scripts and no framing', async () => {
  const { contentSecurityPolicy } = await import('../assets.mjs');
  const { authenticatedIndex } = await import('../auth-assets.mjs');
  const html = authenticatedIndex(await readBoardIndex({ installable: true }), 'https://example.supabase.co');
  const policy = contentSecurityPolicy(html);
  const directives = Object.fromEntries(policy.split('; ').map(part => [part.split(' ')[0], part.split(' ').slice(1).join(' ')]));
  assert.equal(directives['default-src'], "'self'");
  assert.equal(directives['script-src'], "'self'");
  assert.equal(directives['connect-src'], "'self' https://example.supabase.co wss://example.supabase.co");
  assert.equal(directives['img-src'], "'self' data: blob:");
  for (const none of ['frame-src', 'object-src', 'base-uri', 'form-action', 'frame-ancestors']) assert.equal(directives[none], "'none'", none);
  assert.ok(html.includes(`content="${policy.replace("; frame-ancestors 'none'", '')}"`));
  assert.throws(() => contentSecurityPolicy(html.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")), /only its own scripts/);
  assert.throws(() => contentSecurityPolicy('<html></html>'), /only its own scripts/);
});
