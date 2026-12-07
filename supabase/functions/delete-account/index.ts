import { createClient } from '@supabase/supabase-js';
import { type Admin, removeAccountImages } from './account-images.ts';
import { accountProofs, signInProof } from './recent-sign-in.ts';

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { autoRefreshToken: false, persistSession: false },
});
const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, apikey, x-client-info, content-type',
  'Cache-Control': 'no-store',
};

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
  // What the account's sessions could have made by themselves: a new password, a sign-in token. See recent-sign-in.ts.
  const { data: row, error: proofsError } = await admin.from('noticas_account_proofs')
    .select('password_changed_at, sign_in_token_at').eq('user_id', user.id).maybeSingle();
  const proofs = proofsError ? null : accountProofs(row);
  if (!proofs) {
    console.error('Account proofs failed', proofsError?.code);
    return Response.json({ error: 'Could not verify the account' }, { status: 503, headers });
  }
  const proof = signInProof(token, proofs);
  if (proof === 'password_changed') {
    return Response.json({ error: 'The password changed too recently to delete the account with it', code: 'password_changed_recently' },
      { status: 403, headers });
  }
  if (proof !== 'recent') {
    return Response.json({ error: 'Sign in again to delete the account', code: 'reauthentication_needed' },
      { status: 403, headers });
  }

  // The account's encrypted images, and those of the shared lists it owns, are files, which no cascade reaches,
  // so they go first. If the account's deletion then fails, the retry finds whatever is left.
  if (!await removeAccountImages(admin as unknown as Admin, user.id)) {
    return Response.json({ error: 'Could not delete the account' }, { status: 500, headers });
  }

  // A hard delete cascades to the encrypted workspace, recovery envelope, shared lists and Auth sessions.
  const { error } = await admin.auth.admin.deleteUser(user.id, false);
  if (error && error.code !== 'user_not_found') {
    console.error('Account deletion failed', error.code ?? error.status);
    return Response.json({ error: 'Could not delete the account' }, { status: 500, headers });
  }
  return Response.json({ deleted: true }, { headers });
});
