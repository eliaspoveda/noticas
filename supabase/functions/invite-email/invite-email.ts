// The email to someone invited to a shared list at an address nobody uses Noticas with yet. It says who invited
// them and where to sign up, and nothing else: the list is encrypted, so the server can't name it. The only
// words of the sender's in it are their name, if they gave one, which the database hands out under the rules
// of the account_names migration, and always beside their address. The database decides whether an email goes
// at all, and keeps the limits: see the list_invite_emails migration.

/** What the database is asked. `claim` answers with what the email needs, or null when none is to be sent. */
export type Store = {
  claim(sender: string, listId: string, email: string): Promise<{ sender_email: string, stop_token: string } | null>,
  release(sender: string, listId: string, email: string): Promise<void>,
};
export type Mail = {
  to: string, replyTo?: string, subject: string, html: string, text: string,
  headers?: Record<string, string>,
  /** The same for every try of one email, so the provider sends it once. */
  key: string,
};
/** Hands an email to the provider. Resolves with whether it was taken. */
export type Deliver = (mail: Mail) => Promise<boolean>;
/** Where links lead: the site people sign up on, and the address a mail program posts to for no more emails. */
export type Places = { site: string, stopEndpoint: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ADDRESS = /^[^@\s]+@[^@\s]+$/;
const escapeHTML = (value: string) => value.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

/** The address the invite is for, as the database keeps it, or null when it isn't one. */
export function inviteAddress(value: unknown) {
  const address = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return address.length <= 320 && ADDRESS.test(address) ? address : null;
}
export const isListId = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);

/** Where someone signs up. */
export const signUpLink = (site: string) => `${site}/`;
/** The page that asks before stopping invite emails to the address the token was made for. */
export const stopLink = (site: string, token: string) => `${site}/?stop-invite-emails=${token}`;

/**
 * A person as an email first names them: their name with their address, or the address alone. A name is what
 * they chose to be called and the address is what was checked, so the address is never left out.
 */
export const personWithAddress = (name: string | null | undefined, address: string) => name ? `${name} (${address})` : address;

/** The words of the email. `from` is the address of the person who invited `to`, and `fromName` their name. */
export function inviteMessage({ from, fromName, to, site, token }: { from: string, fromName?: string | null, to: string, site: string, token: string }) {
  const join = signUpLink(site);
  const stop = stopLink(site, token);
  const who = personWithAddress(fromName, from);
  const short = fromName || from;
  // The subject is read before anything else, so the name never stands there alone: the address is what was checked.
  const subject = `${who} invited you to a list on Noticas`;
  const text = `${who} wants to share a list with you on Noticas, an app for tasks and notes.

To see it, create a Noticas account with this email address (${to}):
${join}

The invite will be waiting for you in the app. It stays open for 30 days.

Lists in Noticas are end-to-end encrypted, so this email can't say which list it is. If you don't know ${short}, you can ignore this email.

To get no more invite emails from Noticas at this address:
${stop}
`;
  const html = `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8"><title>${escapeHTML(subject)}</title></head>
  <body style="font:16px/1.5 sans-serif">
    <h1 style="font-size:24px">You're invited to a list</h1>
    <p><strong>${escapeHTML(fromName || from)}</strong>${fromName ? ` (${escapeHTML(from)})` : ''} wants to share a list with you on Noticas, an app for tasks and notes.</p>
    <p>To see it, create a Noticas account with this email address (${escapeHTML(to)}).</p>
    <p><a href="${escapeHTML(join)}" style="display:inline-block;padding:10px 18px;background:#1f1f1f;color:#ffffff;text-decoration:none;font-weight:700">Create your account</a></p>
    <p>The invite will be waiting for you in the app. It stays open for 30 days.</p>
    <p>Lists in Noticas are end-to-end encrypted, so this email can't say which list it is. If you don't know ${escapeHTML(short)}, you can ignore this email.</p>
    <p style="font-size:13px;color:#666666">Don't want these? <a href="${escapeHTML(stop)}" style="color:#666666">Stop invite emails from Noticas to this address</a>.</p>
  </body>
</html>
`;
  return { subject, text, html };
}

/**
 * Sends the email for one invite, if the database says one is due. `senderName` is the sender's name, when they
 * have one. Resolves with whether an email went out;
 * throws when one was due and the provider didn't take it, after giving it back for a later try.
 */
export async function sendInviteEmail(store: Store, deliver: Deliver,
  invite: { sender: string, senderName?: string | null, listId: string, email: string }, places: Places) {
  const claimed = await store.claim(invite.sender, invite.listId, invite.email);
  if (!claimed) return { sent: false };
  const { sender_email: from, stop_token: token } = claimed;
  let taken = false;
  try {
    taken = await deliver({
      to: invite.email, replyTo: from, ...inviteMessage({ from, fromName: invite.senderName, to: invite.email, site: places.site, token }),
      // Mail programs show their own way out from these, and use it without opening the page.
      headers: {
        'List-Unsubscribe': `<${places.stopEndpoint}?stop=${token}>`,
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      },
      // The token starts with the hash of the address, so the key names the invite without the address.
      key: `noticas-invite/${invite.listId}/${token.slice(0, 32)}`,
    });
  } finally {
    if (!taken) await store.release(invite.sender, invite.listId, invite.email);
  }
  if (!taken) throw new Error('The invite email was not taken by the provider');
  return { sent: true };
}
