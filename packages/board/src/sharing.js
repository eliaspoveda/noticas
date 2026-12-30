// Sharing a list with other people, as the app shows it: the Share list page and the words for what can go wrong. The lists themselves are core's shared-lists.js.
import { copy as t, phrases as p, escapeHTML as e } from './text.js';
import { button, compactDialogHTML } from './view.js';
import { ACCOUNT_NAME_LIMIT } from './core.js';

/**
 * @typedef {import('./core.js').Category} Category
 * @typedef {import('./core.js').List} List
 * @typedef {import('../../core/src/loose-types.js').Caught} Caught
 * @typedef {{ id: string, email: string, name?: string, state: string }} SharePerson
 * @typedef {{ id: string, email: string, name?: string, failed?: false }} ShareHeir
 * @typedef {ShareHeir | { failed: true } | null | undefined} HeirLookup
 * @typedef {{ name?: string, email: string, expires: string | number, accepted?: boolean, declined?: boolean, expired?: boolean }} HandoverRequest
 * @typedef {{ name: string, field: 'title' | 'details', mine: string, theirs: string, kept: 'mine' | 'theirs', both?: string }} ClashReviewItem
 * @typedef {{ list: List, owns: boolean, readable: boolean, choices: string[], targets: Category[] }} SharedListChoiceEntry
 * @typedef {{ choice?: string, to?: string, heir?: string }} SharedListPick
 * @typedef {{ listId: string, message: string }} SharedListFailure
 * @typedef {{ reason: string, over: number }} CategoryDeleteRoom
 * @typedef {{ tooLarge: string[] }} CategoryShareCheck
 * @typedef {{ kept: { name: string }[], lost: { name: string }[] }} CategoryLeavePlan
 * @typedef {{ id: string, name: string }} DeletedCategoryList
 */

/**
 * What to tell the person when sharing fails. `error` is core's SharedListError, or anything else thrown.
 * @param {Caught} error
 */
export function sharingError(error) {
  return /** @type {Record<string, string>} */ (t.sharingErrors)[error?.code] ?? t.sharingErrors.failed;
}

/** @type {Record<string, string>} */
const stateLabels = { accepted: t.shareStateAccepted, invited: t.shareStateInvited, missing: t.shareStateMissing, removing: t.shareStateRemoving, pending: t.shareStatePending, unknown: '' };

/**
 * Renders the people list for a shared list or category, with You (Owner) at the top.
 * @param {{ people: SharePerson[] | null, labels: Record<string, string>, ariaLabel: string, highlight?: string, removing?: boolean }} options
 */
function sharePeopleHTML({ people, labels, ariaLabel, highlight = '', removing = false }) {
  const ownerRow = `<li class="share-person share-person-owner"><span>${t.shareYou}</span><small class="share-status">${t.shareOwnerRole}</small></li>`;
  if (people === null) {
    return `<ul class="share-people" aria-label="${ariaLabel}">${ownerRow}<li class="share-person"><small>${t.shareLoadingPeople}</small></li></ul>`;
  }
  if (!people.length) {
    return `<ul class="share-people" aria-label="${ariaLabel}">${ownerRow}<li class="share-person"><small>${t.shareNobodyYet}</small></li></ul>`;
  }
  const rows = people.map(person => `<li class="share-person${highlight && person.email === highlight ? ' share-person-highlight' : ''}"><span>${person.name ? `${e(person.name)}<span class="share-address">${e(person.email)}</span>` : e(person.email)}</span><small class="share-status">${labels[person.state] ?? ''}</small>
      ${person.state === 'removing' || removing ? '' : `<button type="button" class="text-button" data-remove-person="${e(person.id)}" aria-label="${e(p.shareRemoveLabel(person.name || person.email))}">${t.shareRemove}</button>`}</li>`).join('');
  return `<ul class="share-people" aria-label="${ariaLabel}">${ownerRow}${rows}</ul>`;
}

/**
 * Renders the email invite form: inline with Invite when already shared, standalone before sharing.
 * @param {{ shared: boolean, askName?: boolean, disabled?: boolean }} options
 */
function shareInviteFieldsHTML({ shared, askName = false, disabled = false }) {
  const emailInput = `<input id="share-email" type="email" inputmode="email" autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="320" required placeholder="${t.shareEmailPlaceholder}">`;
  const emailBlock = shared
    ? `<div class="share-invite"><label for="share-email">${t.shareEmailLabel}</label><div class="share-invite-row">${emailInput}<button type="submit" class="primary-button" id="share-submit"${disabled ? ' disabled' : ''}>${t.shareInvite}</button></div></div>`
    : `<label class="share-invite"><span>${t.shareEmailLabel}</span>${emailInput}</label>`;
  const nameBlock = askName ? `<label class="share-invite"><span>${t.shareYourName}</span>
      <input id="share-own-name" type="text" autocomplete="name" autocapitalize="words" spellcheck="false" maxlength="${ACCOUNT_NAME_LIMIT}">
    </label>` : '';
  return `${emailBlock}${nameBlock}`;
}

/**
 * @param {{
 *   title: string, shared: boolean, owner: boolean, people: SharePerson[] | null, labels: Record<string, string>,
 *   peopleAriaLabel: string, nonOwnerIntro: string, ownerIntro: string,
 *   extraBeforePeople?: string, extraBeforeInvite?: string, leaveLabel: string, askName?: boolean,
 *   inviteDisabled?: boolean, submitDisabled?: boolean, notice?: string, highlight?: string, removing?: boolean,
 * }} options
 */
function shareEntityDialogHTML({
  title, shared, owner, people, labels, peopleAriaLabel, nonOwnerIntro, ownerIntro,
  extraBeforePeople = '', extraBeforeInvite = '', leaveLabel, askName = false,
  inviteDisabled = false, submitDisabled = false, notice = '', highlight = '', removing = false,
}) {
  const peopleList = !shared || !owner ? '' : sharePeopleHTML({ people, labels, ariaLabel: peopleAriaLabel, highlight, removing });
  const invite = shared && !owner ? '' : shareInviteFieldsHTML({ shared, askName, disabled: inviteDisabled });
  const body = `${shared && !owner ? nonOwnerIntro : `<p class="dialog-description">${e(ownerIntro)}</p>`}
    ${extraBeforePeople}${peopleList}${extraBeforeInvite}${invite}
    ${removing ? `<div class="banner share-removing-banner" role="status"><span class="toast-spinner" aria-hidden="true"></span><span>${t.shareRemoving}</span></div>` : ''}
    <p role="status" class="share-notice"${notice ? '' : ' hidden'}>${e(notice)}</p>
    <p role="alert" class="danger-text share-error" hidden></p>`;
  const canStopSharing = shared && owner && Array.isArray(people) && people.filter(person => person.state !== 'removing').length > 1 && !removing;
  const actions = shared && !owner
    ? `<button type="button" class="text-button danger-text share-delete" id="share-leave">${leaveLabel}</button>${button('dialog.close', t.done, null, 'primary-button', 'autofocus')}`
    : shared
      ? `${canStopSharing ? `<button type="button" class="text-button danger-text share-delete" id="share-stop">${t.shareStopSharing}</button>` : ''}${button('dialog.close', t.done, null, 'primary-button')}`
      : `${button('dialog.close', t.cancel, null, 'secondary-button')}
        <button type="submit" class="primary-button" id="share-submit"${submitDisabled ? ' disabled' : ''}>${t.shareButton}</button>`;
  return compactDialogHTML(title, body, actions, { form: !(shared && !owner) });
}

/**
 * The Share list page. `list` is the list on the board; `people` the people an owned list is shared with, or null
 * while they are being read; `owner` says whether this account owns the list.
 * `from` is who owns a list that is someone else's, `handedOver` whether it changed hands since this account got
 * it, and `askName` adds a field for this account's own name,
 * for an account that has none. `notice` says what the last invite did, and `highlight` is the address it was for,
 * whose row stands out so the person sees where it went.
 * @param {{ list: List, shared: boolean, owner: boolean, people: SharePerson[] | null, from?: string, handedOver?: boolean, askName?: boolean, notice?: string, highlight?: string, removing?: boolean }} options
 */
export function shareDialogHTML({ list, shared, owner, people, from = '', handedOver = false, askName = false, notice = '', highlight = '', removing = false }) {
  const repeatCaveat = !shared && listHasRepeatingReminder(list) ? `<p class="share-caveat" role="note">${t.shareCategoryRepeatCaveat}</p>` : '';
  return shareEntityDialogHTML({
    title: shared ? p.shareTitleShared(list.name) : p.shareTitle(list.name),
    shared, owner, people, labels: stateLabels, peopleAriaLabel: t.sharePeople,
    nonOwnerIntro: `<p class="dialog-description" id="share-from">${e(p.sharedFrom(from, handedOver))}</p><p class="dialog-description">${t.shareOwnerOnly}</p>`,
    ownerIntro: shared ? t.shareMoreIntro : t.shareIntro,
    extraBeforePeople: repeatCaveat,
    leaveLabel: t.listLeaveMenu, askName, notice, highlight, removing,
  });
}

/**
 * Asks before a shared list is deleted for everyone on it.
 * @param {List} list
 */
export function shareDeleteHTML(list) {
  const actions = `${button('dialog.close', t.cancel, null, 'secondary-button', 'autofocus')}
    <button type="button" class="danger-button" id="confirm-share-delete">${t.shareDeleteConfirm}</button>`;
  return compactDialogHTML(t.shareDeleteTitle, `<p class="dialog-description">${e((list.unavailable ? p.shareDeleteScopeUnread : p.shareDeleteScope)(list.name))}</p><p role="alert" class="danger-text share-error" hidden></p>`, actions);
}

/**
 * Asks the owner before someone is taken off a shared list.
 * @param {List} list
 * @param {SharePerson} person
 */
export function shareRemoveHTML(list, person) {
  const actions = `${button('dialog.back', t.cancel, null, 'secondary-button', 'autofocus')}
    <button type="button" class="danger-button" id="confirm-share-remove">${t.shareRemove}</button>`;
  return compactDialogHTML(t.shareRemoveTitle, `<p class="dialog-description">${e(person.state === 'pending' ? p.shareCancelScope(person.email, list.name) : p.shareRemoveScope(p.person(person.name, person.email), list.name))}</p><div class="banner share-removing-banner" role="status" hidden><span class="toast-spinner" aria-hidden="true"></span><span>${t.shareRemoving}</span></div><p role="alert" class="danger-text share-error" hidden></p>`, actions);
}

/**
 * Asks someone a list was shared with before it is deleted for them alone, which takes them off the list.
 * @param {List} list
 */
export function listLeaveHTML(list) {
  const actions = `${button('dialog.close', t.cancel, null, 'secondary-button', 'autofocus')}
    <button type="button" class="danger-button" id="confirm-list-leave">${t.listLeaveConfirm}</button>`;
  return compactDialogHTML(p.listLeaveTitle(list.name), `<p class="dialog-description">${p.listLeaveScope}</p><p role="alert" class="danger-text share-error" hidden></p>`, actions);
}

/**
 * The day a request to take over a list runs out, as the screens say it.
 * @param {string | number} expires
 */
const handoverUntil = expires => new Date(expires).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });

/**
 * Asks a shared list's owner how to delete it: for themself alone, by asking someone on it to take it over, or for
 * everyone. `heirs` are the people who can be asked, the one longest on the list first, each with `id`, `name`
 * and `email`: empty when nobody can be, and undefined while that is being asked or when it couldn't be, which
 * `error` then says. `request` is the owner's open request, as core's `handoverRequest` gives it, which the
 * screen shows in place of asking: whom it waits for and until when, with a way to cancel it.
 * @param {List} list
 * @param {{ heirs?: ShareHeir[] | null, request?: HandoverRequest | null, error?: string }} [options]
 */
export function listDeleteOwnedHTML(list, { heirs, request = null, error = '' } = {}) {
  const alert = `<p role="alert" class="danger-text share-error"${error ? '' : ' hidden'}>${e(error)}</p>`;
  const quiet = `<button type="button" class="text-button danger-text share-delete" id="list-delete-everyone">${t.shareDeleteForEveryone}</button>`;
  if (request && !request.declined && !request.expired) {
    const who = p.person(request.name, request.email);
    const body = `<p class="dialog-description" id="list-hand-over-scope">${e(request.accepted ? p.listHandOverAccepted(who) : p.listHandOverWaiting(who, handoverUntil(request.expires)))}</p>`;
    const actions = `${quiet}<button type="button" class="secondary-button" id="list-hand-over-cancel">${t.listHandOverCancel}</button>${button('dialog.close', t.close, null, 'primary-button', 'autofocus')}`;
    return compactDialogHTML(p.listDeleteOwnedTitle(list.name), `${body}${alert}`, actions);
  }
  if (heirs?.length) {
    // The one longest on the list is picked to start with, as the one most likely to keep it going.
    const options = heirs.map((heir, index) => `<label class="category-shared-option">
        <input type="radio" name="list-heir" value="${e(heir.id)}"${index ? '' : ' checked'}>
        <span class="category-shared-label">${e(heirs.length > 1 && index === 0 ? p.listHandOverLongest(p.person(heir.name, heir.email)) : p.person(heir.name, heir.email))}</span>
      </label>`).join('');
    const body = `<div class="share-option-section">
        <p class="share-option-heading">${t.listHandOverHeading}</p>
        <p class="dialog-description" id="list-hand-over-scope">${t.listHandOverIntro}</p>
        <fieldset class="category-shared list-heirs"><legend>${t.listHandOverPick}</legend>${options}</fieldset>
      </div>
      <div class="share-option-section">
        <p class="share-option-heading">${t.listDeleteEveryoneHeading}</p>
        <p class="dialog-description">${t.listHandOverEveryone.replace(/^Or delete /i, 'Delete ')}</p>
      </div>`;
    const actions = `${quiet}${button('dialog.close', t.cancel, null, 'secondary-button', 'autofocus')}
      <button type="button" class="primary-button" id="confirm-list-hand-over">${t.listHandOverAsk}</button>`;
    return compactDialogHTML(p.listDeleteOwnedTitle(list.name), `${body}${alert}`, actions, { wide: true });
  }
  const forEveryone = `<button type="button" class="danger-button" id="list-delete-everyone">${t.shareDeleteForEveryone}</button>`;
  const body = `<p class="dialog-description" id="list-hand-over-scope">${heirs ? t.listHandOverNobody : error ? t.listHandOverUnknown : t.listHandOverLoading}</p>`;
  return compactDialogHTML(p.listDeleteOwnedTitle(list.name), `${body}${alert}`, `${button('dialog.close', t.cancel, null, 'secondary-button', 'autofocus')}${forEveryone}`);
}

/**
 * The review of text this person and someone else on a shared list changed without having seen the other's
 * change. Each of `items` is one clash: the item's name, the field, both texts, which of them is in the list now
 * (`kept`), and under `both` the two put together, left out when they wouldn't fit.
 * @param {ClashReviewItem[]} items
 */
export function clashReviewHTML(items) {
  const fields = items.map(({ name, field, mine, theirs, kept, both }, i) => {
    const group = `clash-${i}`;
    // The text that is in the list now is the one chosen to start with, and says so.
    /** @param {'mine' | 'theirs'} side @param {string} label @param {string} value */
    const option = (side, label, value) => `<label><span class="sync-change-side"><input type="radio" name="${group}" value="${side}"${side === kept ? ' checked' : ''}><span>${label}${side === kept ? ` <small>· ${t.clashShown}</small>` : ''}</span></span>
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
  return compactDialogHTML(t.reviewChanges, `<p class="dialog-description">${t.clashIntro}</p><div class="sync-changes">${fields}</div>
    <p role="alert" class="danger-text share-error" hidden></p>`, actions, { fullscreen: true, headerClose: true, form: true });
}

/**
 * What a shared list's owner is told about handing it over, in the screen for deleting a category: `heir` is the
 * person who would be asked, the one longest on the list, null when nobody can be, and undefined while that is
 * being asked, or with `failed` when it couldn't be; `target` the category it waits in meanwhile.
 * @param {ShareHeir | null | undefined} heir
 * @param {boolean | undefined} failed
 * @param {Pick<Category, 'name'> | null | undefined} target
 */
export const categoryHandOverScope = (heir, failed, target) => heir ? p.categoryDeleteHandOverScope(p.person(heir.name, heir.email), target?.name ?? '')
  : heir === null ? t.categoryDeleteHandOverNobody : failed ? t.categoryDeleteHandOverUnknown : t.categoryDeleteHandOverLoading;

/**
 * Each shared list with what can happen to it, one fieldset a list, for the screen that deletes a category.
 * `entries` are category-delete.js's; `picks`, `heirs` and `failure` as categoryDeleteSharedHTML takes them.
 * @param {SharedListChoiceEntry[]} entries
 * @param {{ picks: Record<string, SharedListPick>, heirs: Map<string, HeirLookup>, failure?: SharedListFailure | null }} options
 */
function sharedListFieldsHTML(entries, { picks, heirs, failure = null }) {
  /** @param {boolean} readable */
  const everyoneScope = readable => readable ? t.categoryDeleteEveryoneScope : t.categoryDeleteEveryoneScopeUnread;
  return entries.map(({ list, owns, readable, choices, targets }, index) => {
    const pick = picks[list.id] ?? {};
    const name = `category-shared-${index}`;
    const heir = list.sharedId ? heirs.get(list.sharedId) : undefined;
    /** @param {string} choice @param {string} label @param {string} scope @param {string} [extra] @param {boolean} [disabled] */
    const option = (choice, label, scope, extra = '', disabled = false) => `<label class="category-shared-option">
        <input type="radio" name="${name}" value="${choice}"${pick.choice === choice ? ' checked' : ''}${disabled ? ' disabled' : ''}>
        <span class="category-shared-label">${label}${extra}</span>
        <small>${e(scope)}</small>
      </label>`;
    const targetsField = () => `<select name="${name}-to" aria-label="${e(p.categoryDeleteMoveTo(list.name))}">${targets.map(target => `<option value="${e(target.id)}"${(pick.to ?? targets[0].id) === target.id ? ' selected' : ''}>${e(target.name)}</option>`).join('')}</select>`;
    const options = choices.map(choice => choice === 'move' ? option('move', t.categoryDeleteMove, t.categoryDeleteMoveScope, targetsField())
      : choice === 'leave' ? option('leave', t.categoryDeleteForMe, t.categoryDeleteLeaveScope)
      : choice === 'hand-over' ? option('hand-over', t.categoryDeleteHandOver, categoryHandOverScope(heir?.failed ? undefined : heir, heir?.failed, targets[0]), '', !heir || heir.failed)
      : option('everyone', t.categoryDeleteForEveryone, everyoneScope(readable))).join('');
    const failed = failure?.listId === list.id;
    return `<fieldset class="category-shared" data-list="${e(list.id)}"${failed ? ' aria-invalid="true"' : ''}>
      <legend>${e(list.name)} <small>· ${owns ? t.categoryDeleteSharedByYou : t.categoryDeleteSharedWithYou}</small></legend>
      ${readable ? '' : `<p class="dialog-description">${t.categoryDeleteUnread}</p>`}
      ${options}
      ${failed ? `<p class="danger-text category-shared-error">${e(failure.message)}</p>` : ''}
    </fieldset>`;
  }).join('');
}

/**
 * The part of the Delete account screen about shared lists, for an account that has some: how many lists it
 * shares will be deleted for everyone, how many of other people's it will be taken off, and for each list it
 * owns, a button that asks the person longest on it to take it over, or whom it waits for. Deleting the account
 * deletes every list nobody has taken over yet. `stake` is category-delete.js's `accountSharedLists`; `heirs`
 * the person each list would be asked of, by shared list ID, as categoryHandOverScope takes it; `requests` the
 * account's open request for each, as core's `handoverRequest` gives it; `failure` which list couldn't be asked
 * about, by its ID, and why (`message`). `categories` is `accountSharedCategories`: a shared category is said once,
 * with its lists, and none of its lists is asked about, since a category doesn't change hands.
 * @param {{
 *   stake: { owned: { list: List, readable: boolean }[], joined: unknown[] },
 *   categories?: { owned: Category[], joined: Category[] },
 *   heirs: Map<string, HeirLookup>,
 *   requests: Map<string, HandoverRequest | null | undefined>,
 *   failure?: SharedListFailure | null,
 * }} options
 */
export function accountDeleteSharedHTML({ stake, categories = { owned: [], joined: [] }, heirs, requests, failure = null }) {
  const { owned, joined } = stake;
  const summary = [
    owned.length ? p.accountDeleteOwned(owned.length) : '',
    joined.length ? p.accountDeleteJoined(joined.length) : '',
    categories.owned.length ? p.accountDeleteOwnedCategories(categories.owned.map(category => category.name)) : '',
    categories.joined.length ? p.accountDeleteJoinedCategories(categories.joined.length) : '',
  ].filter(Boolean).map(line => `<p class="dialog-description">${e(line)}</p>`).join('');
  const fields = owned.map(({ list, readable }) => {
    const sharedId = list.sharedId ?? '';
    const heir = heirs.get(sharedId);
    const request = requests.get(sharedId);
    const open = request && !request.declined && !request.expired;
    const failed = failure?.listId === list.id;
    const state = !readable ? `<p class="dialog-description">${t.accountDeleteUnread}</p>`
      : open ? `<p class="dialog-description">${e(request.accepted ? p.accountDeleteAccepted(p.person(request.name, request.email))
        : p.accountDeleteWaiting(p.person(request.name, request.email), handoverUntil(request.expires)))}</p>`
      : heir && !heir.failed ? `<button type="button" class="secondary-button" data-ask-list="${e(sharedId)}" data-heir="${e(heir.id)}">${e(p.accountDeleteAsk(p.person(heir.name, heir.email)))}</button>`
      : `<p class="dialog-description">${heir === null ? t.accountDeleteNobody : heir?.failed ? t.categoryDeleteHandOverUnknown : t.accountDeleteHandOverLoading}</p>`;
    return `<fieldset class="category-shared" data-list="${e(list.id)}"${failed ? ' aria-invalid="true"' : ''}>
      <legend>${e(list.name)}</legend>
      ${state}
      ${failed ? `<p class="danger-text category-shared-error">${e(failure.message)}</p>` : ''}
    </fieldset>`;
  }).join('');
  return `${summary}${fields}`;
}

/**
 * Asks what happens to each shared list in a category before the category is deleted. `entries` are
 * category-delete.js's `sharedListChoices`; `picks` what is picked now, by list ID; `heirs` who each list this
 * account owns would be asked to take it over, by shared list ID, as categoryHandOverScope takes it, with
 * `failed` for one that couldn't be found out; `own` the category's own lists and tasks, which Undo brings back; `failure` which list didn't
 * go through, by its ID, and why (`message`).
 * @param {{
 *   category: Category,
 *   entries: SharedListChoiceEntry[],
 *   picks: Record<string, SharedListPick>,
 *   heirs: Map<string, HeirLookup>,
 *   own: { lists: number, items: { tasks: number, notes: number } },
 *   failure?: SharedListFailure | null,
 *   error?: string,
 * }} options
 */
export function categoryDeleteSharedHTML({ category, entries, picks, heirs, own, failure = null, error = '' }) {
  const fields = sharedListFieldsHTML(entries, { picks, heirs, failure });
  const intro = `${own.lists ? `<p class="dialog-description">${e(p.categoryDeleteOwnScope(own.lists, own.items))}</p>` : ''}
    <p class="dialog-description">${t.categoryDeleteSharedIntro}</p>`;
  const actions = `${button('dialog.close', t.cancel, null, 'secondary-button')}
    <button type="submit" class="danger-button" id="confirm-delete">${t.categoryDeleteConfirm}</button>`;
  return compactDialogHTML(p.deleteTitle('category', category.name), `${intro}${fields}<p role="alert" class="danger-text share-error"${error ? '' : ' hidden'}>${e(error)}</p>`, actions, { form: true });
}

/**
 * Asks what happens to the one list in a category, which is shared, before the category is deleted: as light as
 * deleting that list alone, with one more answer, moving it to `target`, the category shown once this one is gone,
 * when there is one, or for its owner, moving it there and asking `heir` to take it over. `entry` is one of
 * `sharedListChoices`; `heir` as categoryHandOverScope takes it; `failed` when who would be asked couldn't be found out.
 * @param {{ category: Category, entry: SharedListChoiceEntry, heir?: ShareHeir | null, failed?: boolean, error?: string }} options
 */
export function categoryDeleteOnlyHTML({ category, entry, heir, failed = false, error = '' }) {
  const { list, owns, readable, choices, targets } = entry;
  const target = choices.includes('move') ? targets[0] : null;
  const move = target ? `<button type="button" class="secondary-button" data-category-choice="move">${e(p.categoryDeleteMoveNamed(target.name))}</button>` : '';
  const handOver = choices.includes('hand-over') && heir && !failed;
  const forMe = choices.includes('leave') ? `<button type="button" class="danger-button" data-category-choice="leave">${t.categoryDeleteForMe}</button>`
    : handOver ? `<button type="button" class="danger-button" data-category-choice="hand-over">${e(p.categoryDeleteAskNamed(p.person(heir.name, heir.email)))}</button>` : '';
  // As when the list alone is deleted, Delete for everyone asks once more, and stands apart while Delete for me is offered.
  const forEveryone = !choices.includes('everyone') ? ''
    : `<button type="button" class="${forMe || move ? 'text-button danger-text share-delete' : 'danger-button'}" data-category-choice="everyone">${t.shareDeleteForEveryone}</button>`;
  const scope = !owns ? p.listLeaveScope : !readable ? t.categoryDeleteOnlyUnread
    : !choices.includes('hand-over') ? t.categoryDeleteOnlyNoOther
    : heir ? `${p.categoryDeleteHandOverScope(p.person(heir.name, heir.email), target?.name ?? '')} ${t.listHandOverEveryone}`
    : heir === null ? t.listHandOverNobody : failed ? t.listHandOverUnknown : t.listHandOverLoading;
  const body = `<p class="dialog-description">${e(p.categoryDeleteOnly(list.name, category.name))}${target ? ` ${e(p.categoryDeleteOnlyMove(target.name))}` : ''}</p>
    <p class="dialog-description" id="list-hand-over-scope">${e(scope)}</p>
    <p role="alert" class="danger-text share-error"${error ? '' : ' hidden'}>${e(error)}</p>`;
  const actions = `${forEveryone}${button('dialog.close', t.cancel, null, 'secondary-button', 'autofocus')}${move}${forMe}`;
  return compactDialogHTML(p.deleteTitle('category', category.name), body, actions);
}

/**
 * Whether any open item in a list has a repeating reminder that sharing will stop.
 * @param {List | null | undefined} list
 */
const listHasRepeatingReminder = list => (list?.tasks ?? []).some(task => !task.done && task.reminder?.repeat);
/**
 * Whether any open item in a category has a repeating reminder that sharing will stop.
 * @param {Category | null | undefined} category
 */
const hasRepeatingReminder = category => (category?.lists ?? []).some(listHasRepeatingReminder);

/**
 * The Share category page: sharing a category of the person's own, inviting someone to one they own and seeing who
 * is in it, and for a category shared with them, who shared it. `people` as shareDialogHTML takes them. `room` says
 * why a category nobody else is in could not become its owner's own again, `{ reason, over }`. `check` is what
 * stands in the way of sharing one that is not shared yet, `{ tooLarge }`: the names of its lists too large to share.
 * @param {{
 *   category: Category, shared: boolean, owner: boolean, people: SharePerson[] | null, from?: string,
 *   askName?: boolean, notice?: string, highlight?: string, room?: CategoryDeleteRoom | null,
 *   check?: CategoryShareCheck | null, removing?: boolean,
 * }} options
 */
export function shareCategoryDialogHTML({ category, shared, owner, people, from = '', askName = false, notice = '', highlight = '', room = null, check = null, removing = false }) {
  const tooLarge = !shared && check?.tooLarge.length ? check.tooLarge : null;
  // The same states as on a list's page, said of a category.
  const labels = { ...stateLabels, accepted: t.shareInCategory, missing: t.shareNotInCategory };
  // Before a category is shared, call out repeating reminders only when it has any, and name any list too large to share.
  const repeatCaveat = !shared && hasRepeatingReminder(category) ? `<p class="share-caveat" role="note">${t.shareCategoryRepeatCaveat}</p>` : '';
  const changes = shared ? '' : `${repeatCaveat}
    ${tooLarge ? `<p class="dialog-description danger-text" id="share-category-too-large">${e(p.shareCategoryTooLarge(tooLarge))}</p>` : ''}`;
  return shareEntityDialogHTML({
    title: shared ? p.shareCategoryTitleShared(category.name) : p.shareCategoryTitle(category.name),
    shared, owner, people, labels, peopleAriaLabel: t.sharePeopleCategory,
    nonOwnerIntro: `<p class="dialog-description" id="share-from">${e(p.shareCategoryOwnedBy(from || 'Someone'))}</p><p class="dialog-description">${t.shareOwnerOnly}</p>`,
    ownerIntro: shared ? t.shareCategoryMoreIntro : t.shareCategoryIntro,
    extraBeforePeople: changes,
    extraBeforeInvite: shared && owner && room && people?.length === 0 ? `<p class="dialog-description" id="share-category-room">${e(p.categoryNoRoom(category.name, room.reason, room.over))}</p>` : '',
    leaveLabel: t.categoryLeaveMenu, askName, inviteDisabled: Boolean(tooLarge), submitDisabled: Boolean(tooLarge),
    notice, highlight, removing,
  });
}

/**
 * Asks before a shared category leaves the board: Delete for me, or for its owner Delete for everyone. For the
 * owner, `plan` says which lists their Recently deleted has room for (`kept`) and which would be gone for good
 * (`lost`), each `{ name }`; null while that is read, when the delete can't be confirmed yet.
 * @param {Category} category
 * @param {boolean} owner
 * @param {CategoryLeavePlan | null} [plan]
 */
export function categoryLeaveHTML(category, owner, plan = undefined) {
  const actions = `${button('dialog.close', t.cancel, null, 'secondary-button', 'autofocus')}
    <button type="button" class="danger-button" id="confirm-category-leave"${owner && plan === null ? ' disabled' : ''}>${owner ? t.categoryDeleteEveryoneConfirm : t.categoryLeaveConfirm}</button>`;
  const room = !owner ? '' : plan === null ? `<p class="dialog-description" id="category-delete-room">${t.categoryDeleteEveryoneChecking}</p>`
    : plan?.lost.length ? `<p class="dialog-description danger-text" id="category-delete-room">${e(p.categoryDeleteEveryoneLost(plan.kept.map(list => list.name), plan.lost.map(list => list.name)))}</p>` : '';
  return compactDialogHTML(owner ? p.categoryDeleteEveryoneTitle(category.name) : p.categoryLeaveTitle(category.name),
    `<p class="dialog-description">${e(owner ? p.categoryDeleteEveryoneScope(category.name) : p.categoryLeaveScope(category.name))}</p>${room}<p role="alert" class="danger-text share-error" hidden></p>`, actions);
}

/**
 * The lists deleted in a shared category, each with Restore, and for its owner Delete forever. `lists` null while read.
 * @param {Category} category
 * @param {DeletedCategoryList[] | null} lists
 * @param {boolean} owner
 */
export function categoryDeletedHTML(category, lists, owner) {
  const rows = lists === null ? `<li class="share-person"><small>${t.shareLoadingPeople}</small></li>`
    : lists.map(list => `<li class="share-person"><span>${e(list.name)}</span>
        <button type="button" class="text-button" data-restore-list="${e(list.id)}">${t.categoryRestore}</button>
        ${owner ? `<button type="button" class="text-button danger-text" data-purge-list="${e(list.id)}">${t.categoryPurge}</button>` : ''}</li>`).join('');
  // With none, a sentence says so: a row is made for a name and its buttons, and a sentence runs out of it.
  const body = lists?.length === 0 ? `<p class="dialog-description">${t.categoryDeletedNone}</p>` : `<ul class="share-people">${rows}</ul>`;
  return compactDialogHTML(p.categoryDeletedTitle(category.name), `${body}<p role="alert" class="danger-text share-error" hidden></p>`,
    button('dialog.close', t.done, null, 'primary-button', 'autofocus'));
}

/**
 * Asks before a list in a shared category is deleted for everyone in it.
 * @param {List} list
 * @param {Category} category
 */
export function categoryListDeleteHTML(list, category) {
  const actions = `${button('dialog.close', t.cancel, null, 'secondary-button')}
      <button type="button" class="danger-button" id="confirm-delete">${t.shareDeleteConfirm}</button>`;
  return compactDialogHTML(p.deleteTitle('list', list.name), `<p class="dialog-description">${e(p.categoryListDeleteScope(list.name, category.name))}</p>`, actions);
}

/**
 * What the invite banner says once a category's invite is answered: `answer` is what accepting came to.
 * @param {boolean} accept
 * @param {string | undefined} answer
 * @param {string} name
 */
export function categoryInviteAnswer(accept, answer, name) {
  return !accept ? t.inviteDeclined : answer === 'added' ? p.categoryAccepted(name) : t.categoryInviteAcceptedEarly;
}
