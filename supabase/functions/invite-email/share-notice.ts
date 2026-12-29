// The notices about a shared list that reach someone while Noticas is closed. Two keep a new person's wait
// short: someone who signs up with an invited address can say yes before the list can reach them, because only
// the owner's device can hand over its key. `accepted` tells the owner that they said yes, and to open Noticas;
// `ready` tells the person that the list is there. `asked` tells someone that a list's owner asks them to take
// it over, and to open Noticas to answer. `invited` tells someone who has an account that they were invited, so
// they need not wait to open Noticas to see it. A notice goes as a push to the account's browsers, or by email when
// no browser takes it, except `invited`, which goes only as a push. None names the list. The database decides
// whether a notice goes at all: see the share_notices, handover_consent, share_notice_lock and invite_notices
// migrations.
import type { PushSubscriptionKeys } from '../send-reminders/web-push.ts';
import { type Deliver, personWithAddress } from './invite-email.ts';

export type NoticeKind = 'accepted' | 'ready' | 'asked' | 'invited';
/** The notices that go by email when no browser takes them. */
export type EmailNoticeKind = Exclude<NoticeKind, 'invited'>;
/** Whom a notice is for, and the address of the other person: who accepted, whose list it is, or who asks. */
export type Notice = { recipient_id: string, recipient_email: string, other_email: string };
/** `callerName` is the name of the account that asks, which is the other person of the notice, when it has one. */
export type NoticeRequest = { caller: string, callerName?: string | null, listId: string, kind: NoticeKind, userId: string | null };
export type NoticeStore = {
  claim(request: NoticeRequest): Promise<Notice | null>,
  release(request: NoticeRequest): Promise<void>,
  subscriptions(user: string): Promise<PushSubscriptionKeys[]>,
  forget(endpoints: string[]): Promise<void>,
};
/** Sends one push message. Resolves with the push service's status code, 0 for no answer. */
export type Push = (subscription: PushSubscriptionKeys, message: string) => Promise<number>;

const escapeHTML = (value: string) => value.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);
export const isNoticeKind = (value: unknown): value is NoticeKind => value === 'accepted' || value === 'ready' || value === 'asked' || value === 'invited';
/** Whether a notice goes by email when no browser takes it. */
export const goesByEmail = (kind: NoticeKind): kind is EmailNoticeKind => kind !== 'invited';

/** The push message a service worker receives. `owner` is the account it is for, which the worker checks. */
export function noticePush(kind: NoticeKind, notice: Notice, name?: string | null): string {
  return JSON.stringify({ v: 1, kind: 'share', notice: kind, owner: notice.recipient_id, from: notice.other_email, ...(name ? { name } : {}) });
}

/** The words of the email, for an account no browser of which took the push. `name` is the other person's. */
export function noticeMessage(kind: EmailNoticeKind, otherEmail: string, site: string, name?: string | null) {
  const other = personWithAddress(name, otherEmail);
  const [subject, heading, lines] = kind === 'accepted'
    ? ['Your invite on Noticas was accepted', 'Your invite was accepted', [
      `${other} accepted your invite to a list on Noticas.`,
      'Open Noticas to finish sharing it with them. Lists are end-to-end encrypted, so only your own device can hand the list over: it reaches them once your Noticas has been open.',
    ]]
    : kind === 'ready' ? ['Your shared list on Noticas is ready', 'Your shared list is ready', [
      `The list ${other} shared with you is ready.`,
      'Open Noticas to see it.',
    ]]
    : ['Will you take over a list on Noticas?', 'Will you take over a list?', [
      `${other} asks you to take over a list they share with you on Noticas. If you say yes, it is yours, and you decide who it is shared with. Everyone else on it keeps it.`,
      'Open Noticas to answer. The request is open for 7 days.',
    ]];
  const reason = kind === 'accepted' ? 'You get this email because you invited them to a list.'
    : kind === 'ready' ? 'You get this email because you accepted their invite.'
    : 'You get this email because you are on a list they share.';
  const text = `${lines.join('\n\n')}\n\n${site}\n\n${reason}\n`;
  const html = `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8"><title>${escapeHTML(subject)}</title></head>
  <body style="font:16px/1.5 sans-serif">
    <h1 style="font-size:24px">${escapeHTML(heading)}</h1>
${lines.map(line => `    <p>${escapeHTML(line)}</p>`).join('\n')}
    <p><a href="${escapeHTML(site)}" style="display:inline-block;padding:10px 18px;background:#1f1f1f;color:#ffffff;text-decoration:none;font-weight:700">Open Noticas</a></p>
    <p style="font-size:13px;color:#666666">${escapeHTML(reason)}</p>
  </body>
</html>
`;
  return { subject, text, html };
}

/**
 * Sends one notice, if the database says one is due: a push to each of the account's browsers, and an email
 * when none took it. Resolves with how it went out, or false when none was due. Throws when one was due and
 * nothing took it, after giving it back for a later try. `push` is null where web push is not set up.
 * `invited` goes only as a push: to an account with no browser to push to it is settled unsent, with nothing to
 * try again, and `deliver` is never called for it.
 */
export async function sendShareNotice(store: NoticeStore, { push, deliver }: { push: Push | null, deliver: Deliver },
  request: NoticeRequest, site: string, now = Date.now()): Promise<{ sent: false | 'push' | 'email' }> {
  const notice = await store.claim(request);
  if (!notice) return { sent: false };
  let sent: false | 'push' | 'email' = false;
  // An `invited` notice that no browser could be asked to show is done, not failed: a later try would find nobody
  // either. A browser that failed for a passing reason may take it on a later try.
  let nobody = !goesByEmail(request.kind);
  try {
    if (push) {
      const subscriptions = await store.subscriptions(notice.recipient_id).catch(() => null);
      const message = noticePush(request.kind, notice, request.callerName);
      const statuses = await Promise.all((subscriptions ?? []).map(subscription => push(subscription, message).catch(() => 0)));
      if (statuses.some(status => status >= 200 && status < 300)) sent = 'push';
      // A browser that unsubscribed is not asked again.
      const gone = (subscriptions ?? []).filter((_, i) => statuses[i] === 404 || statuses[i] === 410).map(subscription => subscription.endpoint);
      if (gone.length) await store.forget(gone).catch(() => {});
      if (subscriptions === null || gone.length < subscriptions.length) nobody = false;
    }
    const hourBucket = Math.floor(now / 3_600_000);
    if (!sent && goesByEmail(request.kind) && await deliver({
      to: notice.recipient_email, ...noticeMessage(request.kind, notice.other_email, site, request.callerName),
      key: `noticas-notice/${request.kind}/${request.listId}/${notice.recipient_id}/${hourBucket}`,
    })) sent = 'email';
  } finally {
    if (!sent && !nobody) await store.release(request);
  }
  if (!sent && nobody) return { sent: false };
  if (!sent) throw new Error('The notice was taken by neither a browser nor the email provider');
  return { sent };
}
