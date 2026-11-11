import { randomSecret } from './core.js';
import { isAndroid } from './platform.js';
import { account } from './account.js';

const pairingOrigin = 'https://noticas.grupico.com';
const fragmentPattern = /^#pair=([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\.([\w-]{43})$/;
const pairingPage = () => isAndroid || !globalThis.location
  ? new URL(pairingOrigin) : new URL(location.pathname, location.origin);

export const pairingLifetime = 5 * 60 * 1000;

export function newPairingRequest() {
  return { id: crypto.randomUUID(), secret: randomSecret() };
}

export function pairingLink({ id, secret }, page = pairingPage()) {
  const url = new URL(page);
  url.hash = `pair=${id}.${secret}`;
  return url.href;
}

function parseFragment(fragment) {
  const match = fragmentPattern.exec(fragment);
  return match ? { id: match[1], secret: match[2] } : null;
}

export function readPairingLink(link) {
  try {
    const url = new URL(link.trim());
    const page = pairingPage();
    if (url.origin === page.origin && url.pathname === page.pathname && !url.username && !url.password && !url.search) {
      return parseFragment(url.hash);
    }
  } catch { /* A non-Noticas QR code can be ignored. */ }
  return null;
}

export function takePairingRequest() {
  if (!location.hash.startsWith('#pair=')) return null;
  const request = parseFragment(location.hash);
  const url = new URL(location.href);
  url.hash = '';
  history.replaceState(history.state, '', url);
  return request;
}

export async function pairingRpc(client, action, args, signal) {
  const unavailable = 'Couldn’t reach device pairing. Check your connection and try again.';
  if (account.verifySession && !await account.verifySession()) throw new Error(unavailable);
  signal?.throwIfAborted();
  const query = client.rpc(`noticas_${action}_pairing`, args);
  const { data, error } = await (signal ? query.abortSignal(signal) : query);
  if (error) throw new Error(unavailable);
  return data;
}
