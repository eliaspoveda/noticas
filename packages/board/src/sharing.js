// Sharing a list with other people, as the app shows it: whether sharing is turned on for this device, the Share
// list page, and the words for what can go wrong. The lists themselves are core's shared-lists.js.
import { copy as t, phrases as p, escapeHTML as e } from './text.js';
import { button, compactDialogHTML } from './view.js';
import { ACCOUNT_NAME_LIMIT } from './core.js';

const FLAG = 'noticas.shared-lists';
const read = () => { try { return localStorage.getItem(FLAG); } catch { return null; } };

/**
 * Shared lists are being tested and are off unless turned on for this device: open Noticas once with
 * `?shared-lists=on` in the address (`=off` turns them off again), or press the version in About five times.
 * With them off nobody is offered sharing, and nothing asks the server about shared lists; a list that was
 * shared while they were on keeps working.
 */
export const sharingEnabled = () => read() === 'on';
export function setSharing(on) {
  try {
    if (on) localStorage.setItem(FLAG, 'on');
    else localStorage.removeItem(FLAG);
  } catch { /* It stays as it was. */ }
  return sharingEnabled();
}

// The address can carry the switch, so a browser needs no hidden gesture. It is taken out of the address again.
try {
  const url = new URL(location.href);
  const choice = url.searchParams.get('shared-lists');
  if (choice !== null) {
    setSharing(choice === 'on');
    url.searchParams.delete('shared-lists');
    history.replaceState(history.state, '', url);
  }
} catch { /* Without an address to read, the switch stays as it was. */ }

/** What to tell the person when sharing fails. `error` is core's SharedListError, or anything else thrown. */
export function sharingError(error) {
  return t.sharingErrors[error?.code] ?? t.sharingErrors.failed;
}

const stateLabels = { accepted: t.shareStateAccepted, invited: t.shareStateInvited, missing: t.shareStateMissing, removing: t.shareStateRemoving, pending: t.shareStatePending, unknown: '' };

/**
 * The Share list page. `list` is the list on the board; `people` the people an owned list is shared with, or null
 * while they are being read; `owner` says whether this account owns the list.
 * `from` is who shared a list that is someone else's, and `askName` adds a field for this account's own name,
 * for an account that has none.
 */
export function shareDialogHTML({ list, shared, owner, people, from, askName = false }) {
  const peopleList = !shared || !owner ? '' : `<ul class="share-people" aria-label="${t.sharePeople}">
      ${people === null ? `<li class="share-person"><small>${t.shareLoadingPeople}</small></li>`
    : people.length ? people.map(person => `<li class="share-person"><span>${person.name ? `${e(person.name)}<span class="share-address">${e(person.email)}</span>` : e(person.email)}</span><small>${stateLabels[person.state] ?? ''}</small>
        ${person.state === 'removing' ? '' : `<button type="button" class="text-button" data-remove-person="${e(person.id)}" aria-label="${e(p.shareRemoveLabel(person.name || person.email))}">${t.shareRemove}</button>`}</li>`).join('')
    : `<li class="share-person"><small>${t.shareNobodyYet}</small></li>`}
    </ul>`;
  const invite = shared && !owner ? '' : `<label class="share-invite"><span>${t.shareEmailLabel}</span>
      <input id="share-email" type="email" inputmode="email" autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="320" required placeholder="${t.shareEmailPlaceholder}">
    </label>
    ${askName ? `<label class="share-invite"><span>${t.shareYourName}</span>
      <input id="share-own-name" type="text" autocomplete="name" autocapitalize="words" spellcheck="false" maxlength="${ACCOUNT_NAME_LIMIT}">
    </label>` : ''}
    <p class="dialog-description">${t.shareAddressesNote}</p>`;
  const body = `${shared && !owner ? `<p class="dialog-description" id="share-from">${e(from ? p.sharedBy(from) : t.sharedWithYou)}</p>` : `<p class="dialog-description">${e(shared ? t.shareMoreIntro : p.shareIntro(list.name))}</p>`}
    ${peopleList}${invite}
    <p role="alert" class="danger-text share-error" hidden></p>`;
  const actions = shared && !owner ? button('dialog.close', t.done, null, 'primary-button', 'autofocus')
    : `${shared ? `<button type="button" class="text-button danger-text share-delete" id="share-delete">${t.shareDeleteForEveryone}</button>` : ''}
      ${button('dialog.close', shared ? t.done : t.cancel, null, 'secondary-button')}
      <button type="submit" class="primary-button" id="share-submit">${shared ? t.shareInvite : t.shareButton}</button>`;
  return compactDialogHTML(shared ? p.shareTitleShared(list.name) : t.shareTitle, body, actions, { form: !(shared && !owner) });
}

/** Asks before a shared list is deleted for everyone on it. */
export function shareDeleteHTML(list) {
  const actions = `${button('dialog.close', t.cancel, null, 'secondary-button', 'autofocus')}
    <button type="button" class="danger-button" id="confirm-share-delete">${t.shareDeleteConfirm}</button>`;
  return compactDialogHTML(t.shareDeleteTitle, `<p class="dialog-description">${e((list.unavailable ? p.shareDeleteScopeUnread : p.shareDeleteScope)(list.name))}</p><p role="alert" class="danger-text share-error" hidden></p>`, actions);
}

/** Asks the owner before someone is taken off a shared list. */
export function shareRemoveHTML(list, person) {
  const actions = `${button('dialog.back', t.cancel, null, 'secondary-button', 'autofocus')}
    <button type="button" class="danger-button" id="confirm-share-remove">${t.shareRemove}</button>`;
  return compactDialogHTML(t.shareRemoveTitle, `<p class="dialog-description">${e(person.state === 'pending' ? p.shareCancelScope(person.email, list.name) : p.shareRemoveScope(p.person(person.name, person.email), list.name))}</p><p role="alert" class="danger-text share-error" hidden></p>`, actions);
}

/** Asks someone a list was shared with before it is deleted for them alone, which takes them off the list. */
export function listLeaveHTML(list) {
  const actions = `${button('dialog.close', t.cancel, null, 'secondary-button', 'autofocus')}
    <button type="button" class="danger-button" id="confirm-list-leave">${t.listLeaveConfirm}</button>`;
  return compactDialogHTML(p.listLeaveTitle(list.name), `<p class="dialog-description">${p.listLeaveScope}</p><p role="alert" class="danger-text share-error" hidden></p>`, actions);
}

/**
 * Asks a shared list's owner how to delete it: for themself alone, which passes the list to `heir`, or for
 * everyone. `heir` is who the list would pass to, with `name` and `email`; null when nobody can take it, and
 * undefined while that is being asked or when it couldn't be, which `error` then says.
 */
export function listDeleteOwnedHTML(list, heir, error = '') {
  const forMe = heir ? `<button type="button" class="danger-button" id="confirm-list-hand-over">${t.listLeaveConfirm}</button>` : '';
  const forEveryone = `<button type="button" class="${heir ? 'text-button danger-text share-delete' : 'danger-button'}" id="list-delete-everyone">${t.shareDeleteForEveryone}</button>`;
  const actions = heir ? `${forEveryone}${button('dialog.close', t.cancel, null, 'secondary-button', 'autofocus')}${forMe}`
    : `${button('dialog.close', t.cancel, null, 'secondary-button', 'autofocus')}${forEveryone}`;
  const body = heir ? `<p class="dialog-description" id="list-hand-over-scope">${e(p.listHandOverScope(p.person(heir.name, heir.email)))}</p><p class="dialog-description">${t.listHandOverEveryone}</p>`
    : `<p class="dialog-description" id="list-hand-over-scope">${heir === null ? t.listHandOverNobody : error ? t.listHandOverUnknown : t.listHandOverLoading}</p>`;
  return compactDialogHTML(p.listDeleteOwnedTitle(list.name), `${body}<p role="alert" class="danger-text share-error"${error ? '' : ' hidden'}>${e(error)}</p>`, actions);
}

/**
 * The review of text this person and someone else on a shared list changed without having seen the other's
 * change. Each of `items` is one clash: the item's name, the field, both texts, which of them is in the list now
 * (`kept`), and under `both` the two put together, left out when they wouldn't fit.
 */
export function clashReviewHTML(items) {
  const fields = items.map(({ name, field, mine, theirs, kept, both }, i) => {
    const group = `clash-${i}`;
    // The text that is in the list now is the one chosen to start with, and says so.
    const option = (side, label, value) => `<label><span><input type="radio" name="${group}" value="${side}"${side === kept ? ' checked' : ''}> ${label}${side === kept ? ` <small>· ${t.clashShown}</small>` : ''}</span>
        <span class="sync-change-value">${e(value || t.clashEmpty)}</span></label>`;
    const combine = both === undefined ? '' : field === 'details'
      ? `<label class="sync-combine"><input type="radio" name="${group}" value="both"> ${t.clashBoth}</label>
        <textarea name="${group}-text" aria-label="${e(p.clashBothLabel(name))}" maxlength="10000" rows="6" disabled hidden>${e(both)}</textarea>`
      : `<label class="sync-combine"><input type="radio" name="${group}" value="both"> ${t.clashBothTitle}</label>`;
    return `<fieldset class="sync-change">
      <legend>${e(name)} · ${field === 'title' ? t.clashTitle : t.clashDetails}</legend>
      <div class="sync-change-options">${option('mine', t.clashYours, mine)}${option('theirs', t.clashTheirs, theirs)}</div>
      ${combine}
    </fieldset>`;
  }).join('');
  const actions = `${button('dialog.close', t.cancel, null, 'secondary-button')}
    <button type="submit" class="primary-button">${t.clashApply}</button>`;
  return compactDialogHTML(t.reviewChanges, `<p class="dialog-description">${t.clashIntro}</p>${fields}
    <p role="alert" class="danger-text share-error" hidden></p>`, actions, { wide: true, form: true });
}
