import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sharedTask } from '../../../packages/board/src/share-dialog.js';
import { newPairingRequest, pairingLink, readPairingLink } from '../../../packages/board/src/pairing.js';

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

test('Android pairing codes use the web format and accept only Noticas links', () => {
  const request = newPairingRequest();
  const link = pairingLink(request, 'https://noticas.grupico.com');
  assert.deepEqual(readPairingLink(link), request);
  for (const invalid of [
    link.replace('noticas.grupico.com', 'noticas.grupico.com.example.org'),
    link.replace('https:', 'http:'),
    link.replace('/#pair=', '/path#pair='),
    link.replace('/#pair=', '/?param#pair='),
    link.replace('/#pair=', '/#other='),
    link.slice(0, -1),
    'not a URL',
  ]) assert.equal(readPairingLink(invalid), null);
});
