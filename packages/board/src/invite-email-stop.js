// The link at the foot of an invite email: no more invite emails from Noticas to that address. The link opens
// the site with a token, and this asks before anything is stopped, since mail programs and scanners open links
// by themselves. The token says which address without naming it, so nobody has to sign in. The server side is
// the invite-email function.
import { copy as t } from './text.js';

const PARAM = 'stop-invite-emails';

/**
 * Asks the server to stop invite emails for the token's address: 'stopped', 'invalid' for a link that is not one of ours, or 'failed'.
 * @typedef {'stopped' | 'invalid' | 'failed'} InviteEmailStopResult
 * @param {string} token
 * @param {{ endpoint: string, fetch?: typeof globalThis.fetch }} options
 * @returns {Promise<InviteEmailStopResult>}
 */
export async function stopInviteEmails(token, { endpoint, fetch = globalThis.fetch }) {
  try {
    const response = await fetch(`${endpoint}?stop=${encodeURIComponent(token)}`, { method: 'POST' });
    if (response.ok) return 'stopped';
    return response.status === 400 ? 'invalid' : 'failed';
  } catch { return 'failed'; }
}

/**
 * The dialog's contents: the question, or what became of it.
 * @param {InviteEmailStopResult | null} [result]
 */
export function inviteEmailStopHTML(result = null) {
  const message = result === 'stopped' ? t.inviteStopDone : result === 'invalid' ? t.inviteStopInvalid : t.inviteStopScope;
  const failed = result === 'failed' ? `<p role="alert" class="danger-text share-error">${t.inviteStopFailed}</p>` : '';
  const actions = result === 'stopped' || result === 'invalid'
    ? `<button type="button" class="primary-button" data-invite-stop="close" autofocus>${t.done}</button>`
    : `<button type="button" class="secondary-button" data-invite-stop="close" autofocus>${t.cancel}</button>
      <button type="button" class="primary-button" data-invite-stop="confirm">${t.inviteStopConfirm}</button>`;
  return `<div class="compact-dialog">
    <h2 id="invite-stop-title" tabindex="-1">${t.inviteStopTitle}</h2>
    <div class="compact-dialog-body"><p class="dialog-description"${result === 'stopped' ? ' role="status"' : ''}>${message}</p>${failed}</div>
    <div class="dialog-actions">${actions}</div>
  </div>`;
}

/**
 * Shows the question when the page was opened from a stop link, over whatever the page shows. The token leaves
 * the address bar once the dialog closes, so reloading in between asks again.
 * @param {{ endpoint: string }} options
 */
export function offerInviteEmailStop({ endpoint }) {
  const token = new URL(location.href).searchParams.get(PARAM);
  if (token === null) return;
  const dialog = document.createElement('dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', 'invite-stop-title');
  /** @param {InviteEmailStopResult | null} result */
  const draw = result => {
    dialog.innerHTML = inviteEmailStopHTML(result);
    const closeButton = /** @type {HTMLButtonElement | null} */ (dialog.querySelector('[data-invite-stop="close"]'));
    if (closeButton) closeButton.onclick = () => dialog.close();
    const confirm = /** @type {HTMLButtonElement | null} */ (dialog.querySelector('[data-invite-stop="confirm"]'));
    if (confirm) {
      confirm.onclick = async () => {
        confirm.disabled = true;
        confirm.setAttribute('aria-busy', 'true');
        draw(await stopInviteEmails(token, { endpoint }));
        /** @type {HTMLElement | null} */ (dialog.querySelector('#invite-stop-title'))?.focus();
      };
    }
  };
  dialog.onclose = () => {
    const url = new URL(location.href);
    url.searchParams.delete(PARAM);
    history.replaceState(history.state, '', url);
    dialog.remove();
  };
  draw(null);
  document.body.append(dialog);
  dialog.showModal();
}
