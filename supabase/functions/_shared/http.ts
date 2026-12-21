export const NO_STORE_HEADERS: Record<string, string> = { 'Cache-Control': 'no-store' };

export function corsHeaders(methods: string): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': methods,
    'Access-Control-Allow-Headers': 'authorization, apikey, x-client-info, content-type',
    ...NO_STORE_HEADERS,
  };
}

export function bearerToken(request: { headers: { get(name: string): string | null } }): string {
  return /^Bearer (\S+)$/i.exec(request.headers.get('Authorization') ?? '')?.[1] ?? '';
}

export async function sameSecret(given: string, expected: string): Promise<boolean> {
  if (!expected || !given) return false;
  const digest = async (value: string) =>
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
  const [a, b] = await Promise.all([digest(given), digest(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
