import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sharedTask } from '../src/shared-task.js';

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
