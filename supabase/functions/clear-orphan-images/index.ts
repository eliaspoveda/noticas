import { createClient } from '@supabase/supabase-js';
import { type Admin, clearOrphanImages } from './orphan-images.ts';

// The pg_cron job calls POST with the shared secret once a day, when a folder of the images bucket belongs to
// nobody.
const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { autoRefreshToken: false, persistSession: false },
});
const cronSecret = Deno.env.get('NOTICAS_CRON_SECRET') ?? '';
const headers = { 'Cache-Control': 'no-store' };

async function sameSecret(given: string) {
  if (!cronSecret || !given) return false;
  const digest = async (value: string) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
  const [a, b] = await Promise.all([digest(given), digest(cronSecret)]);
  return a.every((byte, i) => byte === b[i]);
}

Deno.serve(async request => {
  if (request.method !== 'POST') return Response.json({ error: 'Method not allowed' }, { status: 405, headers });
  const token = /^Bearer (\S+)$/i.exec(request.headers.get('Authorization') ?? '')?.[1] ?? '';
  if (!await sameSecret(token)) return Response.json({ error: 'Not allowed' }, { status: 401, headers });
  try {
    const result = await clearOrphanImages(admin as unknown as Admin);
    if (result.folders || result.failed) console.log('Orphan image folders cleared', result);
    return Response.json(result, { headers });
  } catch (error) {
    console.error('Orphan images were not cleared', error instanceof Error ? error.message : error);
    return Response.json({ error: 'Orphan images were not cleared' }, { status: 500, headers });
  }
});
