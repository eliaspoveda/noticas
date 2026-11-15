import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sharedTask } from '../../../packages/board/src/share-dialog.js';

test('shared text fits the workspace model without treating it as markup', () => {
  assert.deepEqual(sharedTask('  <b>Read later</b>\r\nSecond line  '), {
    title: '<b>Read later</b>', details: 'Second line',
  });
  assert.deepEqual(sharedTask('https://example.org/article'), {
    title: 'Review shared link', details: 'https://example.org/article',
  });
  const text = 'a'.repeat(12000);
  assert.deepEqual(sharedTask(text), { title: text.slice(0, 300), details: text.slice(0, 10000) });
});
