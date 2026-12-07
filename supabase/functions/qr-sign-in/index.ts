import { createClient } from '@supabase/supabase-js';

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { autoRefreshToken: false, persistSession: false },
});
const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, apikey, x-client-info, content-type',
  'Cache-Control': 'no-store',
};

// A device that is signed in asks for a one-time sign-in token for its own account, to pass to the device whose QR
// code it scanned. The token goes back only to the device that asked, which seals it to the code before it leaves.
// It is the token an email sign-in link would carry, but no email is sent, and it expires with the auth email codes.
Deno.serve(async request => {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (request.method !== 'POST') return Response.json({ error: 'Method not allowed' }, { status: 405, headers });

  const token = /^Bearer (\S+)$/i.exec(request.headers.get('Authorization') ?? '')?.[1];
  if (!token) return Response.json({ error: 'Sign in required' }, { status: 401, headers });

  // Auth checks the token and its session. The verified user is the only account a token is made for.
  const { data: { user }, error: authError } = await admin.auth.getUser(token);
  if (authError && (!authError.status || authError.status >= 500)) {
    return Response.json({ error: 'Could not verify the account' }, { status: 503, headers });
  }
  if (authError || !user || user.is_anonymous || !user.email) {
    return Response.json({ error: 'Sign in required' }, { status: 401, headers });
  }

  // A session opened with this token looks like a sign-in by an emailed code, which is enough to delete the account.
  // The token's time is recorded first, so deleting can leave such a sign-in out; without the record, no token.
  const { error: noteError } = await admin.rpc('noticas_note_sign_in_token', { p_user_id: user.id });
  if (noteError) {
    console.error('Sign-in token record failed', noteError.code);
    return Response.json({ error: 'Could not create a sign-in' }, { status: 500, headers });
  }

  const { data, error } = await admin.auth.admin.generateLink({ type: 'magiclink', email: user.email });
  const hashedToken = data?.properties?.hashed_token;
  if (error || !hashedToken || data.user?.id !== user.id) {
    console.error('Sign-in token failed', error?.code ?? error?.status);
    return Response.json({ error: 'Could not create a sign-in' }, { status: 500, headers });
  }
  return Response.json({ user: user.id, email: user.email, token: hashedToken }, { headers });
});
