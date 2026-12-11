import { createClient } from '@supabase/supabase-js';
import { importVapidKeys, sendPush } from '../send-reminders/web-push.ts';
import { type Deliver, inviteAddress, isListId, sendInviteEmail, type Store } from './invite-email.ts';
import { goesByEmail, isNoticeKind, type NoticeStore, type Push, sendShareNotice } from './share-notice.ts';

// The owner's app calls POST, signed in, after it invites an address that has no account: { listId, email }.
// The apps also call it, signed in, for the notices of share-notice.ts: { listId, notice: 'accepted' } from
// the person who said yes, and { listId, notice: 'ready', userId } from the owner whose device made the grant,
// and { listId, notice: 'asked', userId } from an owner whose device just asked that person to take the list over,
// and { listId, notice: 'invited', userId } from an owner whose device just made a grant for someone with an account.
// A stop link calls POST with ?stop=<token> and no sign-in: from the page that asks first, or from a mail
// program's own unsubscribe button.
const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { autoRefreshToken: false, persistSession: false },
});
const resendKey = Deno.env.get('RESEND_API_KEY') ?? '';
// Who the emails are from, as "Noticas <invites@example.com>", on a domain the provider has verified.
const sender = Deno.env.get('NOTICAS_INVITE_FROM') ?? '';
// The site people sign up on, without a slash at its end.
const site = (Deno.env.get('NOTICAS_SITE_URL') ?? '').replace(/\/+$/, '');
const stopEndpoint = `${Deno.env.get('SUPABASE_URL')}/functions/v1/invite-email`;

// Notices go as pushes where the reminders' web push is set up, and by email otherwise.
const vapidPublic = Deno.env.get('VAPID_PUBLIC_KEY') ?? '';
const vapid = vapidPublic
  ? importVapidKeys(vapidPublic, Deno.env.get('VAPID_PRIVATE_KEY') ?? '', Deno.env.get('VAPID_SUBJECT') ?? '').catch(() => null)
  : Promise.resolve(null);

const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, apikey, x-client-info, content-type',
  'Cache-Control': 'no-store',
};

const store: Store = {
  async claim(senderId, listId, email) {
    const { data, error } = await admin.rpc('noticas_claim_invite_email', { p_sender: senderId, p_list_id: listId, p_email: email });
    if (error) throw new Error(`Claiming the invite email failed: ${error.code ?? error.message}`);
    return data?.[0] ?? null;
  },
  async release(senderId, listId, email) {
    const { error } = await admin.rpc('noticas_release_invite_email', { p_sender: senderId, p_list_id: listId, p_email: email });
    if (error) console.error('An unsent invite email was not given back for another try', error.code);
  },
};

const notices: NoticeStore = {
  async claim({ caller, listId, kind, userId }) {
    const { data, error } = await admin.rpc('noticas_claim_share_notice', { p_caller: caller, p_list_id: listId, p_kind: kind, p_user_id: userId });
    if (error) throw new Error(`Claiming the notice failed: ${error.code ?? error.message}`);
    return data?.[0] ?? null;
  },
  async release({ caller, listId, kind, userId }) {
    const { error } = await admin.rpc('noticas_release_share_notice', { p_caller: caller, p_list_id: listId, p_kind: kind, p_user_id: userId });
    if (error) console.error('An unsent notice was not given back for another try', error.code);
  },
  async subscriptions(user) {
    const { data, error } = await admin.from('noticas_push_subscriptions').select('endpoint,p256dh,auth').eq('user_id', user);
    if (error) throw error;
    return data ?? [];
  },
  async forget(endpoints) {
    const { error } = await admin.from('noticas_push_subscriptions').delete().in('endpoint', endpoints);
    if (error) console.error('Expired push subscriptions were not removed', error.code);
  },
};

// The caller's name as the database hands it out, for the emails and pushes that say who they are from.
// Without one, or when it can't be read, they give the address alone.
async function nameOf(user: string): Promise<string | null> {
  try {
    const { data, error } = await admin.rpc('noticas_account_name', { p_user_id: user });
    if (error) console.error('An account name was not read', error.code);
    return typeof data === 'string' && data ? data : null;
  } catch { return null; }
}

const deliver: Deliver = async mail => {
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${resendKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': mail.key },
    body: JSON.stringify({
      from: sender, to: [mail.to], subject: mail.subject, html: mail.html, text: mail.text,
      ...(mail.replyTo ? { reply_to: mail.replyTo } : {}), ...(mail.headers ? { headers: mail.headers } : {}),
    }),
  });
  if (!response.ok) console.error('The email provider refused an email', response.status);
  return response.ok;
};

Deno.serve(async request => {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (request.method !== 'POST') return Response.json({ error: 'Method not allowed' }, { status: 405, headers });

  const stop = new URL(request.url).searchParams.get('stop');
  if (stop !== null) {
    const { data, error } = await admin.rpc('noticas_stop_invite_emails', { p_token: stop });
    if (error) {
      console.error('Invite emails were not stopped', error.code);
      return Response.json({ error: 'Could not stop invite emails' }, { status: 500, headers });
    }
    return Response.json({ stopped: data === true }, { status: data === true ? 200 : 400, headers });
  }

  const token = /^Bearer (\S+)$/i.exec(request.headers.get('Authorization') ?? '')?.[1];
  if (!token) return Response.json({ error: 'Sign in required' }, { status: 401, headers });
  const { data: { user }, error: authError } = await admin.auth.getUser(token);
  if (authError && (!authError.status || authError.status >= 500)) {
    return Response.json({ error: 'Could not verify the account' }, { status: 503, headers });
  }
  if (authError || !user || user.is_anonymous) return Response.json({ error: 'Sign in required' }, { status: 401, headers });

  const body = await request.json().catch(() => null);
  if (body?.notice !== undefined) {
    const userId = body.userId === undefined ? null : body.userId;
    if (!isListId(body.listId) || !isNoticeKind(body.notice) || (userId !== null && !isListId(userId))) {
      return Response.json({ error: 'Invalid notice' }, { status: 400, headers });
    }
    // `invited` goes only as a push, so it needs no email provider.
    if (goesByEmail(body.notice) && (!resendKey || !sender || !site)) return Response.json({ error: 'Notices are not set up' }, { status: 503, headers });
    try {
      const keys = await vapid;
      const push: Push | null = keys ? (subscription, message) => sendPush(subscription, message, keys, { ttl: 86400, urgency: 'normal' }) : null;
      const request = { caller: user.id, callerName: await nameOf(user.id), listId: body.listId, kind: body.notice, userId };
      return Response.json(await sendShareNotice(notices, { push, deliver }, request, site), { headers });
    } catch (error) {
      console.error('A notice was not sent', error instanceof Error ? error.message : error);
      return Response.json({ error: 'The notice was not sent' }, { status: 502, headers });
    }
  }
  const email = inviteAddress(body?.email);
  if (!isListId(body?.listId) || !email) return Response.json({ error: 'Invalid invite' }, { status: 400, headers });
  if (!resendKey || !sender || !site) return Response.json({ error: 'Invite emails are not set up' }, { status: 503, headers });
  try {
    const invite = { sender: user.id, senderName: await nameOf(user.id), listId: body.listId, email };
    return Response.json(await sendInviteEmail(store, deliver, invite, { site, stopEndpoint }), { headers });
  } catch (error) {
    console.error('An invite email was not sent', error instanceof Error ? error.message : error);
    return Response.json({ error: 'The invite email was not sent' }, { status: 502, headers });
  }
});
