import { randomSecret } from './workspace-crypto.js';

export const pairingLifetime = 5 * 60 * 1000;

export function newPairingRequest() {
  return { id: crypto.randomUUID(), secret: randomSecret() };
}

export function pairingLink({ id, secret }) {
  const url = new URL(location.pathname, location.origin);
  url.hash = `pair=${id}.${secret}`;
  return url.href;
}

export function takePairingRequest() {
  if (!location.hash.startsWith('#pair=')) return null;
  const match = /^#pair=([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\.([\w-]{43})$/.exec(location.hash);
  const url = new URL(location.href);
  url.hash = '';
  history.replaceState(history.state, '', url);
  return match ? { id: match[1], secret: match[2] } : null;
}

export async function pairingRpc(client, action, args, signal) {
  const query = client.rpc(`noticas_${action}_pairing`, args);
  const { data, error } = await (signal ? query.abortSignal(signal) : query);
  if (error) throw new Error('Couldn’t reach device pairing. Check your connection and try again.');
  return data;
}
