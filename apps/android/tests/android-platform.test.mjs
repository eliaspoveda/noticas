import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sharedTask } from '../../../packages/board/src/shared-task.js';

test('shared text fills a new task without treating it as markup', () => {
  assert.deepEqual(sharedTask('  <b>Read later</b>\r\nSecond line  '), {
    title: '<b>Read later</b>', details: 'Second line',
  });
  const text = 'a'.repeat(12000);
  assert.deepEqual(sharedTask(text), { title: text.slice(0, 300), details: text.slice(0, 10000) });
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
  assert.deepEqual(sharedTask('https://example.org/article'), { title: 'https://example.org/article', details: '' });
});
