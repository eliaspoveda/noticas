import { createClient } from '@supabase/supabase-js';
import { bearerToken, NO_STORE_HEADERS, sameSecret } from '../_shared/http.ts';
import { type Admin, clearOrphanImages } from './orphan-images.ts';

// The pg_cron job calls POST with the shared secret once a day, when a folder of the images bucket belongs to
// nobody.
const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { autoRefreshToken: false, persistSession: false },
});
const cronSecret = Deno.env.get('NOTICAS_CRON_SECRET') ?? '';
const headers = NO_STORE_HEADERS;

Deno.serve(async request => {
  if (request.method !== 'POST') return Response.json({ error: 'Method not allowed' }, { status: 405, headers });
  const token = bearerToken(request);
  if (!await sameSecret(token, cronSecret)) return Response.json({ error: 'Not allowed' }, { status: 401, headers });
  try {
    const result = await clearOrphanImages(admin as unknown as Admin);
    if (result.folders || result.failed) console.log('Orphan image folders cleared', result);
    return Response.json(result, { headers });
  } catch (error) {
    console.error('Orphan images were not cleared', error instanceof Error ? error.message : error);
    return Response.json({ error: 'Orphan images were not cleared' }, { status: 500, headers });
  }
});
