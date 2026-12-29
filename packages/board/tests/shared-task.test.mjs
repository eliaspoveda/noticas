import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shareListId, sharedTask } from '../src/shared-task.js';

test('shared text fills a new task without treating it as markup', () => {
  assert.deepEqual(sharedTask('  <b>Read later</b>\r\nSecond line  '), {
    title: '<b>Read later</b>', details: 'Second line',
  });
  const text = 'a'.repeat(12000);
  assert.deepEqual(sharedTask(text), { title: text.slice(0, 1024), details: text.slice(0, 10000) });
});

test('shared links go on the details line and their text becomes the title', () => {
  assert.deepEqual(sharedTask('Great article https://example.org/a'), { title: 'Great article', details: 'https://example.org/a' });
  assert.deepEqual(sharedTask('Great article - https://example.org/a'), { title: 'Great article', details: 'https://example.org/a' });
  assert.deepEqual(sharedTask('Page title\nhttps://example.org/a'), { title: 'Page title', details: 'https://example.org/a' });
  assert.deepEqual(sharedTask('Check this out: https://example.org/a.\nSent from my phone'), {
    title: 'Check this out', details: 'Sent from my phone\nhttps://example.org/a',
  });
  assert.deepEqual(sharedTask('Tea https://en.wikipedia.org/wiki/Tea_(drink)'), {
    title: 'Tea', details: 'https://en.wikipedia.org/wiki/Tea_(drink)',
  });
  assert.deepEqual(sharedTask('https://example.org/article'), { title: 'example.org/article', details: 'https://example.org/article' });
  assert.deepEqual(sharedTask('https://www.example.org/'), { title: 'example.org', details: 'https://www.example.org/' });
  assert.deepEqual(sharedTask('https://example.org/a https://example.org/b'), {
    title: 'example.org/a', details: 'https://example.org/a\nhttps://example.org/b',
  });
});

test('a shared post on X leaves the title for the person to write, with its link on the details line', () => {
  const link = 'https://x.com/NASA/status/1234567890123456789?s=20';
  assert.deepEqual(sharedTask(link), { title: '', details: link });
  assert.equal(sharedTask('https://twitter.com/jack/status/20').title, '');
  assert.equal(sharedTask('https://mobile.twitter.com/jack/status/20/photo/1').title, '');
  assert.equal(sharedTask('https://x.com/i/web/status/20').title, '');
  assert.equal(sharedTask('https://x.com/i/status/20').title, '');
  assert.equal(sharedTask('https://x.com/NASA').title, 'x.com/NASA');
  assert.equal(sharedTask('Look at this https://x.com/NASA/status/20').title, 'Look at this');
});

test('a share goes to the list picked in the share sheet, or else the last list shared to that still exists', () => {
  const categories = [{ lists: [{ id: 'inbox' }, { id: 'reading' }] }, { lists: [{ id: 'notes' }] }];
  assert.equal(shareListId(categories, ['notes', 'inbox'], 'reading'), 'reading');
  assert.equal(shareListId(categories, ['notes', 'inbox']), 'notes');
  assert.equal(shareListId(categories, ['deleted', 'inbox']), 'inbox');
  assert.equal(shareListId(categories, ['deleted']), undefined);
  assert.equal(shareListId(categories, []), undefined);
});

test('quoted and guillemet links trim cleanly and shareListId skips archived lists/categories (#74, #87)', () => {
  assert.deepEqual(sharedTask('read "https://a.com/x" today'), { title: 'read today', details: 'https://a.com/x' });
  assert.deepEqual(sharedTask('say "hi" https://a.com/x "bye"'), { title: 'say "hi" "bye"', details: 'https://a.com/x' });
  assert.deepEqual(sharedTask("say 'hi' https://a.com/x 'bye'"), { title: "say 'hi' 'bye'", details: 'https://a.com/x' });
  assert.deepEqual(sharedTask('‘https://a.com/x’'), { title: 'a.com/x', details: 'https://a.com/x' });
  assert.deepEqual(sharedTask('«https://a.com/x»'), { title: 'a.com/x', details: 'https://a.com/x' });
  assert.deepEqual(sharedTask('Look (see https://a.com) now'), { title: 'Look (see) now', details: 'https://a.com' });

  const categories = [
    { id: 'c1', archivedAt: 1000, lists: [{ id: 'l-archived-cat' }] },
    { id: 'c2', lists: [{ id: 'l-archived', archivedAt: 1000 }, { id: 'l-active' }] },
  ];
  assert.equal(shareListId(categories, ['l-archived-cat', 'l-archived', 'l-active']), 'l-active');
});
