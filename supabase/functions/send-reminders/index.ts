import { createClient } from '@supabase/supabase-js';
import { importVapidKeys } from './web-push.ts';
import { sendDueReminders } from './send.ts';

// The pg_cron job calls POST with the shared secret every minute while a reminder is due.
// Browsers call GET for the public key they subscribe with.
const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { autoRefreshToken: false, persistSession: false },
});
const cronSecret = Deno.env.get('NOTICAS_CRON_SECRET') ?? '';
const publicKey = Deno.env.get('VAPID_PUBLIC_KEY') ?? '';
const vapid = publicKey
  ? importVapidKeys(publicKey, Deno.env.get('VAPID_PRIVATE_KEY') ?? '', Deno.env.get('VAPID_SUBJECT') ?? '')
  : Promise.reject(new Error('Web push is not configured.'));
vapid.catch(() => {});

const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, apikey, x-client-info, content-type',
  'Cache-Control': 'no-store',
};

async function sameSecret(given: string) {
  if (!cronSecret || !given) return false;
  const digest = async (value: string) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
  const [a, b] = await Promise.all([digest(given), digest(cronSecret)]);
  return a.every((byte, i) => byte === b[i]);
}

const store = {
  async claim(limit: number) {
    const { data, error } = await admin.rpc('noticas_claim_due_reminders', { p_limit: limit });
    if (error) throw error;
    return data ?? [];
  },
  async subscriptions(users: string[]) {
    const { data, error } = await admin.from('noticas_push_subscriptions').select('endpoint,user_id,p256dh,auth').in('user_id', users);
    if (error) throw error;
    return data ?? [];
  },
  async release(reminders: { user_id: string, id: string }[]) {
    const { error } = await admin.rpc('noticas_release_reminders', { p_reminders: reminders });
    if (error) console.error('Failed reminders were not released for another try', error.code);
  },
  async forget(endpoints: string[]) {
    const { error } = await admin.from('noticas_push_subscriptions').delete().in('endpoint', endpoints);
    if (error) console.error('Expired push subscriptions were not removed', error.code);
  },
};

Deno.serve(async request => {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (request.method === 'GET') {
    const configured = await vapid.then(() => true, () => false);
    return Response.json({ publicKey: configured ? publicKey : null }, { headers });
  }
  if (request.method !== 'POST') return Response.json({ error: 'Method not allowed' }, { status: 405, headers });
  const token = /^Bearer (\S+)$/i.exec(request.headers.get('Authorization') ?? '')?.[1] ?? '';
  if (!await sameSecret(token)) return Response.json({ error: 'Not allowed' }, { status: 401, headers });
  try {
    const result = await sendDueReminders(store, await vapid);
    if (result.reminders || result.late) console.log('Reminders sent', result);
    return Response.json(result, { headers });
  } catch (error) {
    console.error('Reminders were not sent', error instanceof Error ? error.message : error);
    return Response.json({ error: 'Reminders were not sent' }, { status: 500, headers });
  }
});
