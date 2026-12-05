import { createClient } from '@supabase/supabase-js';
import { signedInRecently } from './recent-sign-in.ts';

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { autoRefreshToken: false, persistSession: false },
});
const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, apikey, x-client-info, content-type',
  'Cache-Control': 'no-store',
};

// Removes every file in the account's folder of the images bucket.
async function removeImages(owner: string) {
  const bucket = admin.storage.from('noticas-images');
  for (;;) {
    const { data, error } = await bucket.list(owner, { limit: 1000 });
    if (error) {
      console.error('Listing the account images failed', error.message);
      return false;
    }
    if (!data.length) return true;
    const { error: removeError } = await bucket.remove(data.map(file => `${owner}/${file.name}`));
    if (removeError) {
      console.error('Removing the account images failed', removeError.message);
      return false;
    }
  }
}

Deno.serve(async request => {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (request.method !== 'POST') return Response.json({ error: 'Method not allowed' }, { status: 405, headers });

  const token = /^Bearer (\S+)$/i.exec(request.headers.get('Authorization') ?? '')?.[1];
  if (!token) return Response.json({ error: 'Sign in required' }, { status: 401, headers });

  // Auth checks the token and its session. The verified user is the only deletion target.
  const { data: { user }, error: authError } = await admin.auth.getUser(token);
  // A retry can arrive after deletion succeeded but before the device received the response.
  if (authError?.code === 'user_not_found') return Response.json({ deleted: true }, { headers });
  if (authError && (!authError.status || authError.status >= 500)) {
    return Response.json({ error: 'Could not verify the account' }, { status: 503, headers });
  }
  if (authError || !user || user.is_anonymous) {
    return Response.json({ error: 'Sign in required' }, { status: 401, headers });
  }
  if (!signedInRecently(token)) {
    return Response.json({ error: 'Sign in again to delete the account', code: 'reauthentication_needed' },
      { status: 403, headers });
  }

  // The account's encrypted images are files, which no cascade reaches, so they go first. If the account's
  // deletion then fails, the retry finds whatever is left.
  if (!await removeImages(user.id)) {
    return Response.json({ error: 'Could not delete the account' }, { status: 500, headers });
  }

  // A hard delete cascades to the encrypted workspace, recovery envelope, and Auth sessions.
  const { error } = await admin.auth.admin.deleteUser(user.id, false);
  if (error && error.code !== 'user_not_found') {
    console.error('Account deletion failed', error.code ?? error.status);
    return Response.json({ error: 'Could not delete the account' }, { status: 500, headers });
  }
  return Response.json({ deleted: true }, { headers });
});
