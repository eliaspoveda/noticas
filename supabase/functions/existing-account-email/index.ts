import { createClient } from '@supabase/supabase-js';
import { accountExistsEmail, subject } from './email.ts';

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { autoRefreshToken: false, persistSession: false },
});
const resendKey = Deno.env.get('RESEND_API_KEY') ?? '';
const from = Deno.env.get('NOTICAS_EMAIL_FROM') ?? '';
const appUrl = Deno.env.get('NOTICAS_APP_URL') ?? '';
const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, apikey, x-client-info, content-type',
  'Cache-Control': 'no-store',
};
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ipPattern = /^[0-9a-f.:]{2,45}$/i;

declare const EdgeRuntime: { waitUntil(promise: Promise<unknown>): void } | undefined;

async function send(to: string) {
  if (!resendKey || !from) {
    console.warn('Existing-account email not sent: set RESEND_API_KEY and NOTICAS_EMAIL_FROM');
    return;
  }
  const { html, text } = accountExistsEmail(appUrl);
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${resendKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to: [to], subject, html, text }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) console.error('Existing-account email failed', response.status);
  } catch (error) {
    console.error('Existing-account email failed', error instanceof Error ? error.name : 'unknown');
  }
}

// Answers the same for every address, and sends in the background, so the response doesn't reveal
// whether an account exists.
Deno.serve(async request => {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (request.method !== 'POST') return Response.json({ error: 'Method not allowed' }, { status: 405, headers });

  const body = await request.json().catch(() => null);
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (email.length > 254 || !emailPattern.test(email)) {
    return Response.json({ error: 'Enter a valid email address' }, { status: 400, headers });
  }
  const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? '';
  const ip = ipPattern.test(forwarded) ? forwarded : null;

  const { data: shouldSend, error } = await admin.rpc('noticas_claim_account_notice', { address: email, client_ip: ip });
  if (error) {
    console.error('Existing-account check failed', error.code);
    return Response.json({ error: 'Try again later' }, { status: 503, headers });
  }
  if (shouldSend) {
    const sending = send(email);
    if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(sending);
    else await sending;
  }
  return Response.json({ ok: true }, { headers });
});
