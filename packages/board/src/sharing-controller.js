import { clearSharedLists, moveWithoutRoom, sharedListChoices } from './category-delete.js';
import { isSharedList, itemCounts, itemName, listFromCopy, ownWorkspace, parseBackup, transition } from './core.js';
import { accountNameFieldHTML } from './credential-settings.js';
import { confirmOver } from './dialogs.js';
import { blockedPeopleHTML } from './settings.js';
import { categoryDeleteOnlyHTML, categoryDeleteSharedHTML, categoryDeletedHTML, categoryHandOverScope, categoryInviteAnswer, categoryLeaveHTML, clashReviewHTML, listDeleteOwnedHTML, listLeaveHTML, shareCategoryDialogHTML, shareDeleteHTML, shareDialogHTML, sharingError } from './sharing.js';
import { showRecoveryCopies } from './sync-dialog.js';
import { copy as t, phrases as p } from './text.js';
import { button, compactDialogHTML } from './view.js';

/**
 * Manages shared-list/category sync notices, clash review, recovery copies, share invites,
 * blocked senders, and sharing/ownership dialogs.
 */
export function createSharingController(deps) {
  const {
    accountKeys, animateArrival, announce, app, backups, boardNavigation, categoryManager, closeDialog, confirmChange, current, dialog, dispatch, images, menu, narrow, noticesChanged, openAccountDetails, openBackupsPanel, openDialog, openSettingsSurface, refreshNotificationPrompt, refreshSoundPrompt, refreshWhatsNewNotice, renderApp, restoreWorkspace, scheduleCatchUp, selectCategory, shareInviteFocused, shared, showActionError, showList, showMenu, showTrash, showingShareInvite, storage, toasts,
    getState,
    setState,
    getSync,
    getAccount,
    getAppStarted,
    getSharedBehind,
    setSharedBehind,
    getReminderPush,
  } = deps;

  let shareOffers = [];
  let shareOffersChecked = -Infinity;
  let shareOfferBusy = false;
  let shareAnswer = null;
  let shareAnswerTimer = 0;
  const hasShareInvite = () => shareOffers.length > 0 || Boolean(shareAnswer);

// A shared list's contents arrived or were merged, a list became available or left the board, or something
// pinned for one was saved in the workspace.
function sharedListsChanged() {
  if (!getAppStarted()) return;
  setSharedBehind(true);
  scheduleCatchUp();
  // A shared task someone else finished or deleted no longer alerts this person.
  getReminderPush()?.changed(getSync().syncedRevision, shared.peek(getSync().workspace));
}
// What moving an item between a shared list and the person's own lists means for the others on the list.
function sharedMoveNotice(previous, next, action) {
  if (action.type !== 'task.move' || !action.toListId || action.toListId === action.listId) return '';
  const find = (board, id) => board.categories.flatMap(category => category.lists).find(list => list.id === id);
  const from = find(previous, action.listId), to = find(next, action.toListId);
  if (!from || !to || from.sharedId === to.sharedId) return '';
  const repeats = Boolean(to.sharedId && from.tasks.find(task => task.id === action.taskId)?.reminder?.repeat);
  return to.sharedId ? p.movedIntoShared(to.name, repeats) : p.movedOutOfShared(from.name);
}
// The shared lists this getAccount() owns: only their deletions can be deleted for good here.
const ownedSharedLists = () => getState().categories.flatMap(category => category.lists)
  .filter(list => isSharedList(list) && list.shared.owner === getAccount().id).map(list => list.sharedId);
// Clears the folders of the shared lists this device and the server hold alike of files nothing refers to.
let clearSharedImagesSoon = false;
async function collectSharedImages() {
  const force = clearSharedImagesSoon;
  clearSharedImagesSoon = false;
  for (const list of getSync().workspace.categories.flatMap(category => category.lists)) {
    if (!isSharedList(list)) continue;
    const container = shared.list(list.sharedId);
    const role = shared.role(list.sharedId);
    if (container?.syncedRevision && container.content && (role === 'owner' || role === 'editor')) await images.collectList(list.sharedId, container.content, { force });
  }
}
// Takes the board again after a shared list changed, keeping the category this tab shows.
function takeSharedLists() {
  if (!getSharedBehind()) return false;
  setSharedBehind(false);
  const board = shared.board();
  setState(board.selectedId !== getState().selectedId && board.categories.some(category => category.id === getState().selectedId)
    ? { ...board, selectedId: getState().selectedId } : board);
  return true;
}
// Text this person and someone else changed in a shared list without having seen the other's change, waiting
// for this person to choose: the trash entry that keeps the text that lost, and whose text is in the list now.
let clashesToReview = [];
// The replaced text of this person's that the notice about it leads to.
let replacedToShow = null;
// What happened to a shared list that the person should know about.
function sharedListNotice(notice) {
  let action;
  if (notice.kind === 'clash') {
    const found = new Set(notice.clashes.map(clash => clash.entry));
    clashesToReview = [...clashesToReview.filter(clash => !found.has(clash.entry)), ...notice.clashes.map(({ entry, kept }) => ({ entry, kept }))];
    action = { name: 'shared.review', label: t.clashReview };
  } else if (notice.kind === 'replaced') {
    replacedToShow = notice.entry;
    action = { name: 'shared.show-replaced', label: t.clashShow };
  } else if ((notice.kind === 'gone' || notice.kind === 'taken') && notice.kept) {
    // The copy can go back on the board from the page this opens.
    action = { name: 'shared.show-copies', label: t.recoveryShow };
  }
  // What happened to a shared category.
  const categoryMessage = notice.kind === 'category-gone' ? p.categoryGone(notice.name, notice.reason)
    : notice.kind === 'category-added' ? p.categoryAdded(notice.name)
    : notice.kind === 'category-taken-back' ? p.categoryTakenBack(notice.name)
    // A category this person shares that their workspace had lost the pointer to is back on the board.
    : notice.kind === 'category-restored' ? p.sharedCategoryRestored(notice.name, notice.cancelled)
    // One that is still missing, because the board has no room for another category.
    : notice.kind === 'category-restore-blocked' ? p.sharedCategoryRestoreBlocked(notice.name)
    : notice.kind === 'category-no-room' ? p.categoryNoRoom(notice.name, notice.reason, notice.over)
    : notice.kind === 'category-list-aside' ? p.categoryListAside(notice.name, notice.list, notice.to, notice.left)
    : notice.kind === 'category-list-restored' ? p.movedIntoSharedCategory(notice.list, notice.name)
    : notice.kind === 'category-change-failed' ? `${p.categoryChangeFailed(notice.name)} ${sharingError({ code: notice.code })}` : '';
  if (categoryMessage) {
    toasts.show({ message: categoryMessage, wrap: true, kept: true, timed: true, inCategoryManager: categoryManager.open });
    announce(categoryMessage);
    return;
  }
  // Why a list that was shared with this person went: the server's note of it, when there is one.
  const went = { moved: name => p.sharedMovedInto(name, notice.into), list_deleted: p.sharedDeletedByOwner, removed: p.sharedRemovedFrom, owner_deleted: p.sharedOwnerGone }[notice.reason];
  const message = notice.kind === 'gone' ? (went ? went(notice.name) : notice.stays ? p.sharedGoneNoRoom(notice.name) : p.sharedGone(notice.name, notice.kept, notice.unsent))
    // Which of the two is in the list now is for Review to show.
    : notice.kind === 'clash' ? p.sharedClashed(notice.name)
    : notice.kind === 'replaced' ? p.sharedReplaced(notice.name)
    : notice.kind === 'overflow' ? p.sharedOverflow(notice.name, notice.count, notice.placed)
    : notice.kind === 'lost' ? p.sharedLost(notice.name)
    : notice.kind === 'emptied' ? p.sharedEmptied(notice.name)
    // A list this person said yes to before it could be named has reached their board.
    : notice.kind === 'joined' ? p.inviteArrived(notice.fromName || notice.from, notice.name)
    // A list this person shares that their workspace had lost the pointer to is back on the board.
    : notice.kind === 'restored' ? p.sharedRestored(notice.name, notice.cancelled)
    // The person who shared a list asked this person to take it over, and they said yes on another device.
    : notice.kind === 'owned' ? p.sharedOwned(notice.name, notice.from)
    // That list is theirs, and their workspace has no room to note who is on it.
    : notice.kind === 'owned-no-room' ? p.sharedOwnedNoRoom(notice.name)
    // Someone this person asked to take over a list of theirs said yes, said no, or didn't answer in time.
    : notice.kind === 'taken' ? p.sharedTaken(notice.name, notice.to, notice.kept)
    : notice.kind === 'handover-declined' ? p.handoverDeclined(notice.name, notice.to)
    : notice.kind === 'handover-expired' ? p.handoverExpired(notice.name, notice.to)
    // This person said yes to taking over a list, and it doesn't fit their limits now.
    : notice.kind === 'take-over-blocked' ? p.takeOverBlocked(notice.name, notice.reason) : '';
  if (!message) return;
  // The changes this is about are drawn right after it is said, which tidies other toasts away: this one stays.
  // Notices without an action leave on a timer once visible; actionable ones stay until acted on or dismissed.
  toasts.show({ message, wrap: true, kept: true, ...(!action && { timed: true }), inCategoryManager: categoryManager.open, ...(action && { action }) });
  announce(message);
}
// Asks which text to keep where this person and someone else changed the same one unseen. The newer edit is
// already in the list and the other waits in Recently deleted, so leaving this unanswered loses nothing.
function showClashReview() {
  if (takeSharedLists()) renderApp();
  const items = clashesToReview.flatMap(({ entry: id, kept }) => {
    const entry = getState().trash.find(each => each.entity.id === id && each.replaced);
    const live = entry && getState().categories.flatMap(category => category.lists).find(list => list.id === entry.listId)
      ?.tasks.find(task => task.id === entry.replaced.id);
    if (!live) return [];
    const { field } = entry.replaced;
    const shown = live[field], other = entry.entity[field];
    // Both kept: the details hold the two versions, the newer first; a title that lost goes above the details.
    const both = field === 'details' ? `${shown}\n\n${other}`.trim() : `${other}\n\n${live.details}`.trim();
    return [{ id, name: itemName(live), field, kept, mine: kept === 'mine' ? shown : other, theirs: kept === 'mine' ? other : shown, ...(both.length <= 10000 && { both }) }];
  });
  if (!items.length) {
    clashesToReview = [];
    toasts.show({ message: t.clashSettled, timed: true, wrap: true });
    announce(t.clashSettled);
    return;
  }
  openDialog(clashReviewHTML(items));
  dialog.querySelector('#dialog-title').focus({ preventScroll: true });
  const form = dialog.querySelector('form');
  form.onchange = ({ target }) => {
    if (target.type !== 'radio') return;
    const textarea = form.elements.namedItem(`${target.name}-text`);
    if (!textarea) return;
    textarea.hidden = textarea.disabled = target.value !== 'both';
    if (!textarea.disabled) textarea.focus();
  };
  form.onsubmit = event => {
    event.preventDefault();
    const fields = new FormData(form);
    let changed = false;
    for (const [i, item] of items.entries()) {
      const choice = fields.get(`clash-${i}`);
      // The text already in the list stays as it is, and the other stays in Recently deleted.
      if (choice === item.kept || !getState().trash.some(entry => entry.entity.id === item.id)) continue;
      const values = choice === 'both' ? { details: item.field === 'details' ? String(fields.get(`clash-${i}-text`) ?? item.both) : item.both } : undefined;
      if (!dispatch({ type: 'undo', deletedId: item.id, ...(values && { values }) }, { render: false })) {
        const alert = dialog.querySelector('[role="alert"]');
        alert.hidden = false;
        alert.textContent = t.sharingErrors.failed;
        if (changed) renderApp();
        return;
      }
      changed = true;
    }
    clashesToReview = [];
    closeDialog(true);
    if (changed) renderApp();
  };
}
// Opens Recently deleted at the text of this person's that a newer edit replaced.
function showReplaced() {
  if (takeSharedLists()) renderApp();
  showTrash();
  const row = replacedToShow && dialog.querySelector(`[data-trash-entry="${CSS.escape(replacedToShow)}"]`);
  replacedToShow = null;
  if (!row) return;
  row.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  row.querySelector('.trash-restore')?.focus({ preventScroll: true });
}
// The recovery copies on this device: the ones beside the workspace, and the copies of shared lists that had to
// go into the larger store the lists themselves are kept in.
const recoveryCopies = {
  recoveries: () => [...getSync()?.recoveries() ?? [], ...shared?.recoveries() ?? []].sort((a, b) => b.savedAt - a.savedAt),
  removeRecovery: id => id.startsWith('recovery.') ? shared.removeRecovery(id) : getSync().removeRecovery(id),
};
function restoreRecoveryCopy(recovery) {
  let workspace;
  try { workspace = parseBackup(recovery.backup); }
  catch { return t.backupUnreadable; }
  return restoreWorkspace(workspace);
}
function showRecoveryCopiesPage() {
  showRecoveryCopies({ sync: recoveryCopies, dialog, download: backups.downloadCopy, addList: addRecoveredList,
    restoreWorkspace: restoreRecoveryCopy, email: getAccount().email,
    open: content => openBackupsPanel('backup.recovery', content),
    confirm: content => openSettingsSurface(content, 'forward'),
    restore: content => openSettingsSurface(content, 'back'),
  });
}
// Puts a recovery copy of a shared list back on the board, in the category that is open, as a list of the person's
// own, then lets go of the copy. Returns what went wrong, or nothing.
async function addRecoveredList(recovery) {
  if (!current()) return t.recoveryNoCategory;
  let list;
  try {
    list = listFromCopy(recovery.backup);
    // Tried first, for the words of what is wrong with it.
    transition(getState(), { type: 'list.import', list });
  } catch (error) { return error.message; }
  if (!dispatch({ type: 'list.import', list }, { render: false })) return t.recoveryAddFailed;
  images.collectSoon();
  // A copy that can't be removed stays on the page, where it can be removed by hand.
  try { await recoveryCopies.removeRecovery(recovery.id); } catch { /* It stays. */ }
  closeDialog(true);
  renderApp();
  const message = p.recoveryListAdded(list.name);
  toasts.show({ message, wrap: true, timed: true });
  announce(message);
  return '';
}
// The board without its shared lists: a backup's workspace, beside which it keeps those lists' contents.
function ownLists(board) {
  return ownWorkspace(board);
}
// Asks which lists others have shared with this getAccount(), at most once every 5 minutes unless something just changed.
async function checkShareInvites(force = false) {
  if (!shared || !navigator.onLine || (!force && performance.now() - shareOffersChecked < 300_000)) return;
  shareOffersChecked = performance.now();
  // An invite already answered, which waits for the list's owner, asks nothing more of this person. A list that
  // was waiting like that and can be read now goes into the open category.
  const chosen = shareInviteCategories();
  try { shareOffers = (await shared.invites(getState().selectedId, sharedId => chosen[sharedId]?.categoryId)).filter(offer => !offer.waiting); } catch { return; }
  // Invites to shared categories wait in the same banner, after the lists'.
  try {
    const categories = (await shared.categoryOffers({ allowCached: !force })).filter(offer => !offer.waiting);
    shareOffers = [...shareOffers, ...categories.map(offer => ({ sharedId: `category:${offer.categoryId}`, category: offer, fromId: offer.fromId, from: offer.from, name: '' }))];
  } catch { /* Asked again with the next look. */ }
  // A choice is kept until its list is on the board, or for two months for a list that never comes.
  const onBoard = new Set(getState().categories.flatMap(cat => cat.lists.map(list => list.sharedId)).filter(Boolean));
  const kept = Object.fromEntries(Object.entries(chosen).filter(([sharedId, { at }]) => !onBoard.has(sharedId) && Date.now() - at < 60 * 86400000));
  if (Object.keys(kept).length !== Object.keys(chosen).length) saveShareInviteCategories(kept);
  refreshShareInvite();
}
// The categories chosen on this device for lists accepted before they could be named, which come to the board later.
const shareInviteCategoriesKey = () => `noticas.account.${getAccount().id}.share-invite-categories`;
const legacyShareInviteCategoriesKey = () => `noticas.share-invite-categories.${getAccount().id}`;
/** @returns {Record<string, { categoryId: string, at: number }>} */
function shareInviteCategories() {
  try {
    const raw = storage.getItem(shareInviteCategoriesKey()) ?? storage.getItem(legacyShareInviteCategoriesKey());
    if (storage.getItem(legacyShareInviteCategoriesKey()) !== null) {
      if (raw !== null && storage.getItem(shareInviteCategoriesKey()) === null) storage.setItem(shareInviteCategoriesKey(), raw);
      storage.removeItem(legacyShareInviteCategoriesKey());
    }
    const found = JSON.parse(raw ?? '{}');
    return found && typeof found === 'object' && !Array.isArray(found) ? found : {};
  } catch { return {}; }
}
function saveShareInviteCategories(/** @type {Record<string, { categoryId: string, at: number }>} */ chosen) {
  try {
    if (Object.keys(chosen).length) storage.setItem(shareInviteCategoriesKey(), JSON.stringify(chosen));
    else storage.removeItem(shareInviteCategoriesKey());
  } catch { /* The list goes into the open category, then. */ }
}
// Accept asks which category the list goes in, when there is more than one. Taking over a list keeps it where it is.
function acceptShareInvite(/** @type {HTMLElement} */ trigger) {
  const [offer] = shareOffers;
  if (!offer || shareOfferBusy) return;
  if (offer.handover || offer.category || getState().categories.length < 2) return void answerShareInvite(true);
  showMenu('share-accept', null, trigger);
}
function refreshShareInvite() {
  const banner = app.querySelector('#share-invite');
  if (!banner) return;
  const [offer] = shareOffers;
  const show = showingShareInvite();
  const acceptButton = banner.querySelector('[data-action="shareInvite.accept"]');
  const declineButton = banner.querySelector('[data-action="shareInvite.decline"]');
  const blockButton = banner.querySelector('[data-action="shareInvite.block"]');
  const showButton = banner.querySelector('[data-action="shareInvite.show"]');
  if (show && shareAnswer) {
    // What the answer did stays where the person was looking, with a way to the list once it is on the board.
    banner.dataset.mode = `answer:${shareAnswer.sharedId ?? ''}`;
    banner.querySelector('#share-invite-text').textContent = shareAnswer.message;
    acceptButton.hidden = true;
    declineButton.hidden = true;
    if (blockButton) blockButton.hidden = true;
    showButton.hidden = !(shareAnswerList() || shareAnswerCategory());
    // The answer's buttons replace the ones pressed, and a redraw replaces the banner: someone on it with the keyboard
    // stays on it, on Show once the list is on the board.
    const active = /** @type {HTMLElement | null} */ (document.activeElement);
    if (shareInviteFocused && (!active || active === document.body || active === banner || active.hidden)) {
      (showButton.hidden ? banner : showButton).focus({ preventScroll: true });
    }
  } else if (show) {
    // Each invite slides in as one of its own, so the next after an answer doesn't read as the same one.
    banner.dataset.mode = `offer:${offer.sharedId}`;
    // Saying yes or no to someone is where it matters who they are: their name comes with their address.
    const from = p.person(offer.fromName, offer.from);
    const text = offer.category ? p.invitedCategory(from, offer.category.name, offer.category.lists) : offer.handover ? p.invitedTakeOver(from, offer.name)
      : offer.unnamed ? p.invitedUnnamed(from) : p.invited(from, offer.name);
    banner.querySelector('#share-invite-text').textContent = shareOffers.length > 1 ? `${text} ${p.invitesWaiting(shareOffers.length - 1)}` : text;
    acceptButton.hidden = false;
    declineButton.hidden = false;
    if (blockButton) blockButton.hidden = Boolean(offer.handover || !offer.fromId);
    showButton.hidden = true;
    const picksCategory = !offer.handover && !offer.category && getState().categories.length > 1;
    acceptButton.textContent = offer.handover ? t.inviteTakeOver : picksCategory ? t.inviteAcceptMenu : t.inviteAccept;
    if (picksCategory) acceptButton.setAttribute('aria-haspopup', 'menu');
    else acceptButton.removeAttribute('aria-haspopup');
    declineButton.textContent = offer.handover ? t.inviteNoThanks : t.inviteDecline;
  }
  noticesChanged();
  if (banner.hidden === show) {
    banner.hidden = !show;
    refreshSoundPrompt();
    refreshWhatsNewNotice();
    refreshNotificationPrompt();
  }
}
// The list an answer put on the board, and the category it is in.
function shareAnswerList() {
  const sharedId = shareAnswer?.sharedId;
  if (!sharedId) return null;
  for (const cat of getState().categories) {
    const list = cat.lists.find(each => each.sharedId === sharedId);
    if (list) return { cat, list };
  }
  return null;
}
// The category an accepted category invite put on the board.
function shareAnswerCategory() {
  const categoryId = shareAnswer?.categoryId;
  if (!categoryId) return null;
  return getState().categories.find(cat => cat.id === categoryId) ?? null;
}
// How long an answer stays in the banner. It waits while the person is on it, to read it or press Show.
const SHARE_ANSWER_TIME = 6000;
function holdShareAnswer() {
  clearTimeout(shareAnswerTimer);
  shareAnswerTimer = setTimeout(() => {
    const banner = app.querySelector('#share-invite');
    const showing = banner?.querySelector('[data-action="shareInvite.show"]:not([hidden])');
    if (banner && (banner.matches(':hover') || (shareInviteFocused && showing))) return holdShareAnswer();
    endShareAnswer();
  }, SHARE_ANSWER_TIME);
}
function endShareAnswer() {
  if (!shareAnswer) return;
  clearTimeout(shareAnswerTimer);
  const { accepted } = shareAnswer;
  const focused = shareInviteFocused;
  shareAnswer = null;
  refreshShareInvite();
  if (focused) app.querySelector(shareOffers.length ? '#share-invite [data-action="shareInvite.accept"]' : '#board')?.focus({ preventScroll: true });
  // The name is offered once the answer has been seen, so its dialog doesn't cover it.
  if (accepted) offerAccountName();
}
// Opens the category the accepted list or category went into, on that list when it is one.
function showShareAnswer() {
  const found = shareAnswerList();
  const cat = found ? null : shareAnswerCategory();
  endShareAnswer();
  if (cat) {
    selectCategory(cat.id, () => {
      app.querySelector('#board')?.focus({ preventScroll: true });
    });
    return;
  }
  if (!found) return;
  selectCategory(found.cat.id, () => {
    // On a phone its tab is opened; on a wider screen the board scrolls to it. Either way it grows in, as a new list does.
    const element = app.querySelector(`#board-list-${CSS.escape(found.list.id)}`);
    showList(found.list.id, { animate: true });
    if (element && !narrow.matches) {
      if (boardNavigation) boardNavigation.reveal(element);
      else element.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    }
    animateArrival(element);
    app.querySelector('#board')?.focus({ preventScroll: true });
  });
}
async function answerShareInvite(accept, categoryId = getState().selectedId ?? getState().categories[0]?.id) {
  const [offer] = shareOffers;
  if (!offer || shareOfferBusy) return;
  shareOfferBusy = true;
  if (offer.category) {
    try {
      const answer = accept ? await shared.acceptCategory(offer.category) : await shared.declineCategory(offer.category);
      shareOffers = shareOffers.filter(each => each !== offer);
      // The board takes the category now, not at its next look, so it is there when the answer says it is.
      setSharedBehind(true);
      if (takeSharedLists()) renderApp();
      const added = getState().categories.find(cat => cat.sharedCategoryId === offer.category.categoryId);
      const message = categoryInviteAnswer(accept, answer, added?.name ?? offer.category.name);
      shareAnswer = { message, sharedId: null, categoryId: accept && added ? added.id : null, accepted: accept };
      holdShareAnswer();
      announce(message);
    } catch (error) {
      showActionError(sharingError(error));
      if (error?.code === 'closed') shareOffers = shareOffers.filter(each => each !== offer);
    } finally {
      shareOfferBusy = false;
      refreshShareInvite();
      void checkShareInvites(true);
    }
    return;
  }
  try {
    const answer = accept ? await shared.accept(offer, categoryId) : await shared.decline(offer);
    if (accept && offer.unnamed && categoryId) saveShareInviteCategories({ ...shareInviteCategories(), [offer.sharedId]: { categoryId, at: Date.now() } });
    const into = categoryId !== getState().selectedId ? getState().categories.find(cat => cat.id === categoryId) : null;
    shareOffers = shareOffers.filter(each => each !== offer);
    // Taking over a list: it is this person's at once, or once the owner's device has signed it again.
    const message = offer.handover ? (!accept ? t.takeOverDeclined : answer === 'waiting' ? t.takeOverWaiting : p.takenOver(offer.name))
      : !accept ? t.inviteDeclined : offer.unnamed ? p.inviteAcceptedEarly(offer.fromName || offer.from)
      : into ? p.inviteAcceptedIn(offer.name, into.name) : p.inviteAccepted(offer.name);
    // The answer shows in the banner, where the person was looking, instead of in a toast elsewhere.
    shareAnswer = { message, sharedId: accept ? offer.sharedId : null, accepted: accept && !offer.handover };
    holdShareAnswer();
    announce(message);
  } catch (error) {
    showActionError(sharingError(error));
    // An invite that is no longer open goes from the banner.
    if (error?.code === 'closed') shareOffers = shareOffers.filter(each => each !== offer);
  } finally {
    shareOfferBusy = false;
    refreshShareInvite();
    void checkShareInvites(true);
  }
}
async function blockShareInviteSender() {
  const [offer] = shareOffers;
  if (!offer || !offer.fromId || offer.handover || shareOfferBusy || !shared) return;
  shareOfferBusy = true;
  try {
    await shared.blockSender(offer.fromId);
    shareOffers = shareOffers.filter(each => each.fromId !== offer.fromId);
    shareAnswer = { message: t.inviteBlocked, sharedId: null, accepted: false };
    holdShareAnswer();
    announce(t.inviteBlocked);
  } catch (error) {
    showActionError(sharingError(error));
  } finally {
    shareOfferBusy = false;
    refreshShareInvite();
    void checkShareInvites(true);
  }
}
async function openBlockedPeoplePage() {
  if (!shared) return;
  let people = null;
  let busy = false;
  const draw = () => {
    openAccountDetails('getAccount().blocked', blockedPeopleHTML(people));
    dialog.querySelectorAll('[data-unblock-person]').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (busy) return;
        const senderId = /** @type {HTMLElement} */ (btn).dataset.unblockPerson;
        if (!senderId) return;
        busy = true;
        const alert = /** @type {HTMLElement | null} */ (dialog.querySelector('.share-error'));
        if (alert) { alert.textContent = ''; alert.hidden = true; }
        try {
          await shared.unblockSender(senderId);
          people = (people ?? []).filter(each => each.id !== senderId);
          draw();
        } catch (error) {
          if (alert) { alert.textContent = sharingError(error); alert.hidden = false; }
        } finally {
          busy = false;
        }
      });
    });
  };
  draw();
  try {
    people = await shared.blockedSenders();
    if (dialog.open && dialog.dataset.page === 'getAccount().blocked') draw();
  } catch (error) {
    people = [];
    if (dialog.open && dialog.dataset.page === 'getAccount().blocked') {
      draw();
      const alert = /** @type {HTMLElement | null} */ (dialog.querySelector('.share-error'));
      if (alert) { alert.textContent = sharingError(error); alert.hidden = false; }
    }
  }
}
// Someone who starts sharing lists without a name is offered one, once on each device: the people they share
// with otherwise see only their address. Settings has the same field at any time.
const nameOfferedKey = id => `noticas.name-offered.${id}`;
function offerAccountName() {
  if (!getAccount().id || getAccount().name || !getAccount().setName || !navigator.onLine || dialog.open) return;
  try {
    if (localStorage.getItem(nameOfferedKey(getAccount().id))) return;
    localStorage.setItem(nameOfferedKey(getAccount().id), '1');
  } catch { return; }
  const actions = `${button('dialog.close', t.accountNameLater, null, 'secondary-button')}
    <button type="submit" class="primary-button">${t.accountNameSave}</button>`;
  openDialog(compactDialogHTML(t.accountNamePrompt, `<div class="signin-fields">${accountNameFieldHTML('offered-name')}
    <p role="alert" class="signin-error danger-text"></p></div>`, actions, { form: true }));
  const form = dialog.querySelector('form');
  const input = form.querySelector('#offered-name');
  const submit = form.querySelector('[type="submit"]');
  input.focus({ preventScroll: true });
  form.onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled) return;
    if (!input.value.trim()) return closeDialog(true);
    submit.disabled = true;
    const error = await getAccount().setName(input.value);
    if (!form.isConnected) return;
    submit.disabled = false;
    if (error) {
      form.querySelector('[role="alert"]').textContent = error;
      input.focus();
      return;
    }
    closeDialog(true);
    confirmChange(t.accountNameSaved);
  };
}
// Gives the getAccount() its key pairs, so others can share with it, and looks for invites.
function startSharing() {
  if (!shared) return;
  void accountKeys().catch(() => { /* Tried again when sharing needs them. */ });
  void checkShareInvites(true);
}
// The Share category page: sharing a category of the person's own with its lists, inviting someone to one they
// own and taking people out of it, and for a category shared with them, who shared it.
function showShareCategory(categoryId, trigger = null) {
  const find = () => getState().categories.find(each => each.id === categoryId);
  if (!find() || !shared) return;
  const returnTo = menu?.trigger || trigger;
  let people = null;
  let outcome = null;
  let from = '';
  let removing = false;
  const sharedId = () => find()?.sharedCategoryId ?? null;
  const owner = () => !sharedId() || find()?.sharedCategory?.owner === getAccount().id;
  function draw(error = '', email = '', ownName = '') {
    const category = find();
    if (!category) return void closeDialog(true);
    if (error) outcome = null;
    const isShared = Boolean(sharedId());
    const room = isShared && owner() ? shared.categoryRoom(sharedId()) : null;
    const check = isShared ? null : shared.categoryShareCheck(category.id);
    openDialog(shareCategoryDialogHTML({
      category, shared: isShared, owner: owner(), people, from,
      askName: Boolean(getAccount().setName) && !getAccount().name,
      notice: outcome?.message ?? '', highlight: outcome?.email ?? '', room, check, removing,
    }), returnTo);
    const alert = dialog.querySelector('[role="alert"]');
    if (alert && error) { alert.hidden = false; alert.textContent = error; }
    const input = dialog.querySelector('#share-email');
    const nameInput = dialog.querySelector('#share-own-name');
    const submit = dialog.querySelector('#share-submit');
    if (nameInput) nameInput.value = ownName;
    if (input) {
      input.value = email;
      if (!isShared || error) input.focus({ preventScroll: true });
      if (isShared && submit) {
        const syncSubmit = () => { submit.disabled = !input.value.trim(); };
        syncSubmit();
        input.addEventListener('input', syncSubmit);
      }
    }
    const form = dialog.querySelector('form');
    if (form) form.onsubmit = event => { event.preventDefault(); void invite(input.value, nameInput?.value ?? ''); };
    const leave = dialog.querySelector('#share-leave');
    if (leave) leave.onclick = () => confirmLeaveCategory(categoryId, returnTo);
    const stop = dialog.querySelector('#share-stop');
    if (stop) stop.onclick = () => confirmStopSharing(stop);
    for (const control of dialog.querySelectorAll('[data-remove-person]')) {
      control.onclick = () => confirmRemovePerson(people.find(person => person.id === control.dataset.removePerson), control);
    }
  }
  async function loadPeople() {
    if (!sharedId()) return;
    try {
      const found = await shared.categoryPeople(sharedId());
      if (owner()) people = found;
      else from = p.person(found[0]?.name, found[0]?.email);
    } catch { people = []; }
    if (dialog.open && dialog.querySelector('.share-invite, #share-email, .share-people, .dialog-description')) {
      draw(
        dialog.querySelector('[role="alert"]')?.textContent ?? '',
        dialog.querySelector('#share-email')?.value ?? '',
        dialog.querySelector('#share-own-name')?.value ?? '',
      );
    }
  }
  async function invite(address, ownName = '') {
    const submit = dialog.querySelector('#share-submit');
    if (!address.trim() || submit?.disabled) return;
    if (submit) submit.disabled = true;
    outcome = null;
    const email = address.trim().toLowerCase();
    const already = person => person && ['accepted', 'invited', 'pending'].includes(person.state);
    const toldAlready = person => {
      outcome = { email, message: p.shareAlreadyCategory(p.person(person?.name, email), person?.state ?? 'accepted') };
      draw();
      announce(outcome.message);
    };
    const listed = people?.find(person => person.email === email);
    if (sharedId() && already(listed)) return toldAlready(listed);
    if (ownName.trim()) {
      const problem = await getAccount().setName(ownName);
      if (problem) return draw(problem, address, ownName);
    }
    try {
      const answer = sharedId() ? await shared.inviteToCategory(sharedId(), address) : (await shared.shareCategory(categoryId, { email: address }), undefined);
      // The board takes what sharing changed now, so the page shows the category as shared, with the people in it.
      setSharedBehind(true);
      if (takeSharedLists()) renderApp();
      people = sharedId() ? await shared.categoryPeople(sharedId()).catch(() => null) : null;
      const person = people?.find(each => each.email === email);
      if (answer === 'already') return toldAlready(person);
      const message = person?.state === 'pending'
        ? (person.emailed ? t.shareInvitedEmailedCategory : t.shareInvitedPendingCategory)
        : answer === 'pending' ? t.shareInvitedPendingCategory : t.shareInvited;
      outcome = { email, message };
      draw();
      announce(message);
      if (people === null) void loadPeople();
    } catch (error) {
      draw(sharingError(error), address, ownName);
    }
  }
  // Taking someone off the category takes every list in it from them, so it is asked first, as for one list.
  function confirmRemovePerson(person, opener) {
    if (!person) return;
    const name = getState().categories.find(each => each.id === categoryId)?.name ?? '';
    confirmOver(dialog, {
      id: 'category-share-remove', title: t.shareRemoveTitle, confirmLabel: t.shareRemove, opener,
      body: person.state === 'pending' ? p.shareCancelScope(person.email, name) : p.shareRemoveCategoryScope(p.person(person.name, person.email), name),
      onConfirm: () => void removePerson(person),
    });
  }
  function confirmStopSharing(opener) {
    const name = find()?.name ?? '';
    confirmOver(dialog, {
      id: 'category-share-stop', title: t.shareStopSharingTitle, confirmLabel: t.shareStopSharingConfirm, opener,
      body: p.shareStopSharingCategoryScope(name),
      onConfirm: () => void stopSharing(),
    });
  }
  async function stopSharing() {
    if (removing || !people?.length) return;
    removing = true;
    draw();
    const busyToast = { message: t.shareRemoving, spinner: true, kept: true };
    toasts.show(busyToast);
    try {
      for (const person of [...people]) {
        if (!sharedId()) break;
        if (person.state === 'removing') continue;
        await shared.removeFromCategory(sharedId(), person.id);
      }
      removing = false;
      setSharedBehind(true);
      if (takeSharedLists()) renderApp();
      people = null;
      outcome = !sharedId() ? { email: '', message: t.shareRemovedLastCategory } : null;
      toasts.show({ message: !sharedId() ? t.shareRemovedLastCategory : t.shareRemovedCategory, wrap: true, timed: true });
      draw();
      void loadPeople();
    } catch (error) {
      removing = false;
      toasts.dismissEntry(busyToast);
      draw(sharingError(error));
    }
  }
  async function removePerson(person) {
    if (!person || removing) return;
    removing = true;
    draw();
    const busyToast = { message: t.shareRemoving, spinner: true, kept: true };
    toasts.show(busyToast);
    try {
      await shared.removeFromCategory(sharedId(), person.id);
      removing = false;
      setSharedBehind(true);
      if (takeSharedLists()) renderApp();
      people = null;
      const message = !sharedId() ? t.shareRemovedLastCategory : t.shareRemovedCategory;
      outcome = !sharedId() ? { email: '', message } : null;
      toasts.show({ message, wrap: true, timed: true });
      announce(message);
      draw();
      void loadPeople();
    } catch (error) {
      removing = false;
      toasts.dismissEntry(busyToast);
      draw(sharingError(error));
    }
  }
  draw();
  void loadPeople();
}
// Delete for me, or for the category's owner Delete for everyone, which leaves the category in their Recently
// deleted as a category of their own. A category can hold more than Recently deleted has room for, so the owner is
// shown which lists would be gone for good before they confirm, and only those go.
function confirmLeaveCategory(categoryId, returnTo) {
  const category = getState().categories.find(each => each.id === categoryId);
  if (!category || !shared) return;
  const owner = category.sharedCategory?.owner === getAccount().id;
  /** What Delete for everyone would keep: null while it is read, and for someone leaving, not needed. */
  let plan = owner ? null : undefined;
  // Once told that their latest changes can't be sent, the person leaves without them when they confirm again.
  let dropUnsent = false;
  const here = () => dialog.open && Boolean(dialog.querySelector('#confirm-category-leave'));
  function draw(error = '') {
    openDialog(categoryLeaveHTML(category, owner, plan), returnTo);
    const alert = dialog.querySelector('[role="alert"]');
    if (error) { alert.hidden = false; alert.textContent = error; }
    const confirm = dialog.querySelector('#confirm-category-leave');
    confirm.onclick = async () => {
      if (confirm.disabled) return;
      confirm.disabled = true;
      try {
        if (owner) {
          await shared.deleteCategoryForEveryone(category.sharedCategoryId, { losing: plan.lost.map(list => list.id) });
          setSharedBehind(true);
          takeSharedLists();
          closeDialog(true);
          renderApp();
          const message = p.categoryDeletedForEveryone(category.name, plan.kept.length > 0 || !plan.lost.length);
          toasts.show({ message, timed: true, wrap: true });
          announce(message);
        } else {
          await shared.leaveCategory(category.sharedCategoryId, { dropUnsent });
          setSharedBehind(true);
          takeSharedLists();
          closeDialog(true);
          renderApp();
          confirmChange(t.categoryLeft);
        }
      } catch (error) {
        if (!here()) return;
        // Another list would go than the ones shown: nothing was deleted, and the page shows what stands now.
        if (error?.code === 'will-lose' && error.cause?.lost) plan = { kept: error.cause.kept, lost: error.cause.lost };
        if (error?.code === 'category-unsent-stuck') dropUnsent = true;
        draw(sharingError(error));
      }
    };
  }
  draw();
  if (owner) {
    void shared.categoryDeletePlan(category.sharedCategoryId).then(found => { plan = found; }, () => { plan = { kept: [], lost: [] }; })
      .then(() => { if (here()) draw(); });
  }
}
// The lists deleted in a shared category in the last 30 days: anyone in it restores one, and its owner deletes
// one forever.
function showCategoryDeleted(categoryId) {
  const find = () => getState().categories.find(each => each.id === categoryId);
  const category = find();
  if (!category?.sharedCategoryId || !shared) return;
  const returnTo = menu?.trigger;
  const owner = category.sharedCategory.owner === getAccount().id;
  let lists = null;
  const draw = (error = '') => {
    openDialog(categoryDeletedHTML(find() ?? category, lists, owner), returnTo);
    const alert = dialog.querySelector('[role="alert"]');
    if (error) { alert.hidden = false; alert.textContent = error; }
    for (const control of dialog.querySelectorAll('[data-restore-list], [data-purge-list]')) {
      control.onclick = () => {
        const id = control.dataset.restoreList ?? control.dataset.purgeList;
        const name = lists.find(each => each.id === id)?.name ?? '';
        if (control.dataset.restoreList) return void act(id, name);
        // Deleting for good can't be undone, and the list goes for everyone in the category, so it is asked first.
        confirmOver(dialog, {
          id: 'category-purge', title: p.deleteForeverTitle(name), confirmLabel: t.deleteForever, opener: control,
          body: p.categoryPurgeBody(category.name), onConfirm: () => void act(id, name),
        });
      };
      const act = async (id, name) => {
        control.disabled = true;
        try {
          if (control.dataset.restoreList) await shared.restoreCategoryList(category.sharedCategoryId, id);
          else await shared.purgeCategoryList(category.sharedCategoryId, id);
          lists = lists.filter(each => each.id !== id);
          draw();
          announce(control.dataset.restoreList ? p.categoryRestored(name) : p.categoryPurged(name));
        } catch (failure) {
          draw(sharingError(failure));
        }
      };
    }
  };
  draw();
  void shared.deletedCategoryLists(category.sharedCategoryId).then(found => { lists = found; }, () => { lists = []; }).then(() => {
    if (dialog.open && dialog.querySelector('.share-people')) draw();
  });
}
// The Share list page: sharing a list of the person's own, inviting someone to one they own, and for a list
// shared with them, who shared it.
function showShare(listId, trigger = null) {
  const category = current();
  const find = () => getState().categories.flatMap(each => each.lists).find(list => list.id === listId);
  const list = category?.lists.find(each => each.id === listId);
  if (!list || !shared || list.unavailable) return;
  const returnTo = menu?.trigger || trigger;
  let sharedId = list.sharedId ?? null;
  let people = null;
  let removing = false;
  const owner = () => !sharedId || find()?.shared?.owner === getAccount().id || !find()?.shared;
  // What the list's owner is called, read once the page is open.
  let ownerName = '';
  // What the last invite did, shown on the page with the person's row picked out, until the next one or an error.
  let outcome = null;
  function draw(error = '', email = '', ownName = '') {
    const shown = find() ?? list;
    if (error) outcome = null;
    const isShared = Boolean(sharedId);
    openDialog(shareDialogHTML({
      list: shown, shared: isShared, owner: owner(), people, from: p.person(ownerName, shown.shared?.email),
      handedOver: Boolean(shown.shared?.handedOver), notice: outcome?.message ?? '', highlight: outcome?.email ?? '',
      // Someone without a name can give one as they share: the invite then says who it is from.
      askName: Boolean(getAccount().setName) && !getAccount().name,
      removing,
    }), returnTo);
    const alert = dialog.querySelector('[role="alert"]');
    const input = dialog.querySelector('#share-email');
    const nameInput = dialog.querySelector('#share-own-name');
    const submit = dialog.querySelector('#share-submit');
    if (alert && error) { alert.hidden = false; alert.textContent = error; }
    if (nameInput) nameInput.value = ownName;
    if (input) {
      input.value = email;
      if (!isShared || error) input.focus({ preventScroll: true });
      if (isShared && submit) {
        const syncSubmit = () => { submit.disabled = !input.value.trim(); };
        syncSubmit();
        input.addEventListener('input', syncSubmit);
      }
    }
    const form = dialog.querySelector('form');
    if (form) form.onsubmit = event => { event.preventDefault(); void invite(input.value, nameInput?.value ?? ''); };
    const leave = dialog.querySelector('#share-leave');
    if (leave) leave.onclick = () => confirmLeaveList(listId);
    const stop = dialog.querySelector('#share-stop');
    if (stop) stop.onclick = () => confirmStopSharing(stop);
    for (const control of dialog.querySelectorAll('[data-remove-person]')) {
      control.onclick = () => confirmRemove(people.find(person => person.id === control.dataset.removePerson), control);
    }
  }
  // Takes someone off the list, which changes its key. When that can't be done now it waits, and they show as
  // being removed.
  function confirmRemove(person, opener) {
    if (!person) return;
    const name = (find() ?? list).name;
    confirmOver(dialog, {
      id: 'list-share-remove', title: t.shareRemoveTitle, confirmLabel: t.shareRemove, opener,
      body: person.state === 'pending' ? p.shareCancelScope(person.email, name) : p.shareRemoveScope(p.person(person.name, person.email), name),
      onConfirm: () => void removePerson(person),
    });
  }
  function confirmStopSharing(opener) {
    const name = (find() ?? list).name;
    confirmOver(dialog, {
      id: 'list-share-stop', title: t.shareStopSharingTitle, confirmLabel: t.shareStopSharingConfirm, opener,
      body: p.shareStopSharingListScope(name),
      onConfirm: () => void stopSharing(),
    });
  }
  async function stopSharing() {
    if (removing || !people?.length) return;
    removing = true;
    draw();
    const busyToast = { message: t.shareRemoving, spinner: true, kept: true };
    toasts.show(busyToast);
    try {
      let own = false;
      for (const person of [...people]) {
        if (!sharedId) break;
        if (person.state === 'removing') continue;
        const done = await shared.remove(sharedId, person.id);
        if (done && !shared.pins(sharedId)) {
          sharedId = null;
          own = true;
          break;
        }
      }
      removing = false;
      const message = own ? t.shareRemovedLast : t.shareRemoved;
      people = null;
      outcome = own ? { email: '', message } : null;
      if (dialog.open) draw();
      announce(message);
      toasts.show({ message, wrap: true, timed: true });
      void loadPeople();
    } catch (error) {
      removing = false;
      toasts.dismissEntry(busyToast);
      draw(sharingError(error));
    }
  }
  async function removePerson(person) {
    if (!person || removing) return;
    removing = true;
    draw();
    const busyToast = { message: t.shareRemoving, spinner: true, kept: true };
    toasts.show(busyToast);
    try {
      const done = await shared.remove(sharedId, person.id);
      // With the last person gone the list is this person's own again, and the screen is the one for sharing it.
      const own = done && !shared.pins(sharedId);
      if (own) sharedId = null;
      const message = own ? t.shareRemovedLast : done ? t.shareRemoved : t.shareRemoveWaits;
      removing = false;
      people = null;
      outcome = own ? { email: '', message } : null;
      if (dialog.open) draw();
      announce(message);
      toasts.show({ message, wrap: true, timed: true });
      void loadPeople();
    } catch (error) {
      removing = false;
      toasts.dismissEntry(busyToast);
      draw(sharingError(error));
    }
  }
  async function loadPeople() {
    if (!sharedId || !owner()) return;
    try { people = await shared.people(sharedId); } catch { people = []; }
    const input = dialog.querySelector('#share-email');
    if (dialog.open && dialog.querySelector('.share-people')) {
      draw(dialog.querySelector('[role="alert"]')?.textContent ?? '', input?.value ?? '', dialog.querySelector('#share-own-name')?.value ?? '');
    }
  }
  async function invite(address, ownName = '') {
    const submit = dialog.querySelector('#share-submit');
    if (!address.trim() || submit.disabled) return;
    submit.disabled = true;
    outcome = null;
    const email = address.trim().toLowerCase();
    // Someone already on the list, or already invited, is not invited again: the page says so and shows their row.
    const already = person => person && ['accepted', 'invited', 'pending'].includes(person.state);
    const toldAlready = person => {
      outcome = { email, message: p.shareAlready(p.person(person?.name, email), person?.state ?? 'accepted') };
      draw();
      announce(outcome.message);
    };
    const listed = people?.find(person => person.email === email);
    if (sharedId && already(listed)) return toldAlready(listed);
    // The name goes first, so the invite and its email carry it.
    if (ownName.trim()) {
      const problem = await getAccount().setName(ownName);
      if (problem) return draw(problem, address, ownName);
    }
    // A list that was taken back while this screen was open is shared anew.
    if (sharedId && !shared.pins(sharedId)) sharedId = null;
    try {
      // A list of the person's own becomes a shared one only when the invite goes through: an address nobody
      // uses Noticas with leaves it as it was.
      let result;
      if (sharedId) result = await shared.invite(sharedId, address);
      else sharedId = await shared.share(listId, { email: address });
      // Someone who is not on Noticas yet is invited all the same, and the screen says what that means.
      people = await shared.people(sharedId).catch(() => null);
      const person = people?.find(each => each.email === email);
      if (result === 'already') return toldAlready(person);
      const message = person?.state !== 'pending' ? t.shareInvited : person.emailed ? t.shareInvitedEmailed : t.shareInvitedPending;
      outcome = { email, message };
      draw();
      announce(message);
      return;
    } catch (error) {
      people = sharedId ? people : null;
      draw(sharingError(error), address, ownName);
    }
    void loadPeople();
  }
  draw();
  void loadPeople();
  // A list that is someone else's says who owns it by name too, once the server has told it.
  const sharer = find()?.shared;
  if (sharedId && !owner() && sharer) {
    void shared.names(sharedId).then(called => {
      ownerName = called.get(sharer.owner) ?? '';
      const line = dialog.open ? dialog.querySelector('#share-from') : null;
      if (line && ownerName) line.textContent = p.sharedFrom(p.person(ownerName, sharer.email), Boolean(find()?.shared?.handedOver ?? sharer.handedOver));
    });
  }
}
// Asks before a shared list this person owns is deleted for everyone on it.
function confirmDeleteForEveryone(list, sharedId, returnTo) {
  openDialog(shareDeleteHTML(list), returnTo);
  const confirm = dialog.querySelector('#confirm-share-delete');
  confirm.onclick = async () => {
    if (confirm.disabled) return;
    confirm.disabled = true;
    try {
      // The list goes to this person's Recently deleted, unless this device couldn't read it.
      const message = await shared.deleteForEveryone(sharedId) ? t.sharedDeletedKept : t.sharedDeleted;
      closeDialog(true);
      toasts.show({ message, timed: true, wrap: true });
      announce(message);
    } catch (error) {
      confirm.disabled = false;
      const alert = dialog.querySelector('[role="alert"]');
      alert.hidden = false;
      alert.textContent = sharingError(error);
    }
  };
}
// Deletes a shared list its owner no longer wants. They choose: for themself alone, by asking someone on it to
// take it over, the one longest on it picked to start with, so that it goes from their board once that person says
// yes; or for everyone. While a request waits, the screen says whom for and until when, and can cancel it. When
// nobody can take the list, only deleting it for everyone is offered.
function confirmDeleteOwnedList(list) {
  const { sharedId } = list;
  const returnTo = menu?.trigger;
  /** Who can be asked: undefined until the server has said. And the request waiting, if there is one. */
  let heirs;
  let request = null;
  const here = () => dialog.open && Boolean(dialog.querySelector('#list-delete-everyone'));
  const fail = error => {
    const alert = dialog.querySelector('[role="alert"]');
    alert.hidden = false;
    alert.textContent = sharingError(error);
  };
  function draw(error = '') {
    openDialog(listDeleteOwnedHTML(list, { heirs, request, error }), returnTo);
    dialog.querySelector('#list-delete-everyone').onclick = () => confirmDeleteForEveryone(list, sharedId, returnTo);
    const confirm = dialog.querySelector('#confirm-list-hand-over');
    if (confirm) confirm.onclick = async () => {
      if (confirm.disabled) return;
      const picked = dialog.querySelector('input[name="list-heir"]:checked')?.value;
      const to = heirs.find(each => each.id === picked);
      if (!to) return;
      confirm.disabled = true;
      try {
        await shared.askToTakeOver(sharedId, to.id);
        const message = p.listHandOverAsked(p.person(to.name, to.email));
        closeDialog(true);
        toasts.show({ message, wrap: true, timed: true });
        announce(message);
      } catch (error) {
        if (!here()) return;
        // Someone may have left or stopped being able to edit: the screen says who can be asked before it is tried again.
        if (['heir-changed', 'no-heir'].includes(error?.code)) return void load(sharingError(error));
        confirm.disabled = false;
        fail(error);
      }
    };
    const cancel = dialog.querySelector('#list-hand-over-cancel');
    if (cancel) cancel.onclick = async () => {
      if (cancel.disabled) return;
      cancel.disabled = true;
      try {
        await shared.withdrawHandover(sharedId);
        if (!here()) return;
        request = null;
        announce(t.listHandOverWithdrawn);
        void load();
      } catch (error) {
        if (!here()) return;
        cancel.disabled = false;
        fail(error);
      }
    };
  }
  async function load(error = '') {
    let failure = error;
    const [found, asked] = await Promise.allSettled([shared.heirs(sharedId), shared.handoverRequest(sharedId)]);
    heirs = found.status === 'fulfilled' ? found.value : undefined;
    if (found.status === 'rejected') failure ||= sharingError(found.reason);
    request = asked.status === 'fulfilled' ? asked.value : null;
    if (here()) draw(failure);
  }
  draw();
  void load();
}
// Deletes a list someone else shared with this person, for them alone: they leave it, and everyone else keeps it.
function confirmLeaveList(listId) {
  const list = getState().categories.flatMap(category => category.lists).find(each => each.id === listId);
  if (!list?.sharedId || !shared) return;
  if (list.shared?.owner === getAccount().id) return confirmDeleteOwnedList(list);
  const returnTo = menu?.trigger;
  openDialog(listLeaveHTML(list), returnTo);
  const confirm = dialog.querySelector('#confirm-list-leave');
  // Once told that their latest changes can't be sent, the person leaves without them when they confirm again.
  let dropUnsent = false;
  confirm.onclick = async () => {
    if (confirm.disabled) return;
    confirm.disabled = true;
    try {
      await shared.leave(list.sharedId, { dropUnsent });
      closeDialog(true);
      toasts.show({ message: t.sharedLeft, wrap: true, timed: true });
      announce(t.sharedLeft);
    } catch (error) {
      confirm.disabled = false;
      if (/** @type {any} */ (error)?.code === 'unsent-stuck') dropUnsent = true;
      const alert = dialog.querySelector('[role="alert"]');
      alert.hidden = false;
      alert.textContent = sharingError(error);
    }
  };
}
// Deletes a category that holds shared lists. A shared list isn't this person's alone, so it can't go to the trash
// with the category: they first say what happens to each one (category-delete.js), and the category is deleted, by
// `remove`, only once every answer has gone through. Undo then brings it back with its own lists alone. A category
// whose one list is shared asks as deleting that list alone does, with moving it as one more answer.
function confirmDeleteSharedCategory(categoryId, returnTo, remove) {
  // The board as it is now, with what a shared list did meanwhile.
  const board = () => { takeSharedLists(); return getState(); };
  const category = () => board().categories.find(each => each.id === categoryId);
  const entries = () => sharedListChoices(board(), categoryId, getAccount().id);
  const act = action => dispatch(action, { render: false });
  /** Who each list this getAccount() owns would be asked to take it over, by shared list ID, as categoryHandOverScope takes it. */
  const heirs = new Map();
  // The lists whose person has been told that their latest changes can't be sent: deleting again leaves without them.
  const dropUnsent = new Set();
  const stuck = failed => { if (failed?.error?.code === 'unsent-stuck') dropUnsent.add(failed.list.sharedId); };
  const loadHeir = (sharedId, then) => {
    if (heirs.has(sharedId)) return;
    heirs.set(sharedId, undefined);
    void shared.heir(sharedId).then(heir => heirs.set(sharedId, heir), () => heirs.set(sharedId, { failed: true })).then(then);
  };
  const failureMessage = (failed, picks) => failed.error?.code === 'category-full'
    ? p.categoryDeleteNoRoom(board().categories.find(each => each.id === picks[failed.list.id]?.to)?.name ?? '')
    : sharingError(failed.error);
  const start = category();
  if (!start) return;
  if (start.lists.length === 1) return confirmDeleteOnlySharedList();

  const picks = {};
  for (const { list, initial, targets } of entries()) {
    if (initial) picks[list.id] = initial === 'move' ? { choice: 'move', to: targets[0].id } : { choice: initial };
  }
  let failure = null;
  let error = '';
  let busy = false;
  const here = () => dialog.open && Boolean(dialog.querySelector('.category-shared'));
  function draw() {
    const now = category();
    if (!now) return void (here() && closeDialog(true));
    const own = now.lists.filter(list => !isSharedList(list));
    const scroll = here() ? dialog.querySelector('.compact-dialog-body').scrollTop : 0;
    openDialog(categoryDeleteSharedHTML({ category: now, entries: entries(), picks, heirs, own: { lists: own.length, items: itemCounts(own) }, failure, error }), returnTo);
    dialog.querySelector('.compact-dialog-body').scrollTop = scroll;
    const form = dialog.querySelector('form');
    // What is picked is kept as it changes, so it survives the screen being drawn again.
    form.onchange = ({ target }) => {
      const field = target.closest('.category-shared');
      if (!field) return;
      const to = field.querySelector('select');
      if (target === to) field.querySelector('input[value="move"]').checked = true;
      const choice = field.querySelector('input[type="radio"]:checked')?.value;
      if (choice) picks[field.dataset.list] = choice === 'move' ? { choice, to: to.value } : { choice };
    };
    form.onsubmit = event => { event.preventDefault(); void confirm(); };
    for (const entry of entries()) {
      if (entry.choices.includes('hand-over')) loadHeir(entry.list.sharedId, () => showHeir(entry));
    }
  }
  // Who a list would be asked of arrives after the screen: it is written into the screen where it stands.
  function showHeir({ list, initial, targets }) {
    const heir = heirs.get(list.sharedId);
    const input = here() && dialog.querySelector(`.category-shared[data-list="${CSS.escape(list.id)}"] input[value="hand-over"]`);
    if (!input) return;
    const able = Boolean(heir) && !heir.failed;
    input.disabled = !able;
    input.closest('label').querySelector('small').textContent = categoryHandOverScope(heir?.failed ? undefined : heir, heir?.failed, targets[0]);
    if (able && !initial && !picks[list.id]) {
      input.checked = true;
      picks[list.id] = { choice: 'hand-over' };
    }
    if (!able && picks[list.id]?.choice === 'hand-over') {
      input.checked = false;
      delete picks[list.id];
    }
  }
  async function confirm() {
    if (busy) return;
    const now = entries();
    const unanswered = now.find(({ list }) => {
      const pick = picks[list.id];
      if (pick?.choice !== 'hand-over') return !pick;
      const heir = heirs.get(list.sharedId);
      return !heir || heir.failed;
    });
    failure = null;
    error = '';
    if (unanswered) {
      error = t.categoryDeleteChoose;
      return draw();
    }
    // A list to be handed over waits in the category shown once this one is gone, and its owner can move it from there.
    for (const { list, targets } of now) {
      if (picks[list.id].choice === 'hand-over') Object.assign(picks[list.id], { heir: heirs.get(list.sharedId).id, to: targets[0].id });
    }
    const full = moveWithoutRoom(board(), categoryId, picks);
    if (full) {
      const list = now.find(each => ['move', 'hand-over'].includes(picks[each.list.id].choice) && picks[each.list.id].to === full.to).list;
      failure = { listId: list.id, message: p.categoryDeleteNoRoom(full.category?.name ?? '') };
      error = `${p.categoryDeleteFailed(list.name, 'move')} ${t.categoryDeleteStillHere}`;
      return draw();
    }
    busy = true;
    const button = dialog.querySelector('#confirm-delete');
    button.disabled = true;
    const name = category()?.name ?? '';
    const result = await clearSharedLists({ board, act, shared, categoryId, picks, dropUnsent });
    stuck(result.failed);
    busy = false;
    if (result.ready) return remove(p.deletedCategoryShared(name));
    if (result.failed) {
      const { list, choice, error: problem } = result.failed;
      // Someone else may be the one to ask by now, or nobody: the screen asks the server again before it is tried again.
      if (['heir-changed', 'no-heir'].includes(problem?.code)) heirs.delete(list.sharedId);
      failure = { listId: list.id, message: failureMessage(result.failed, picks) };
      error = `${p.categoryDeleteFailed(list.name, choice)} ${t.categoryDeleteStillHere}`;
      announce(error);
    } else error = t.categoryDeleteChoose;
    // The lists dealt with are gone from the screen, and what is left is asked about again.
    if (here()) draw();
  }
  draw();

  // The one list in the category, which is shared.
  function confirmDeleteOnlySharedList() {
    const entry = entries()[0];
    const { list } = entry;
    const ours = () => dialog.open && Boolean(dialog.querySelector('[data-category-choice]'));
    function drawOnly(problem = '') {
      const now = category();
      if (!now) return void (ours() && closeDialog(true));
      const known = heirs.get(list.sharedId);
      openDialog(categoryDeleteOnlyHTML({ category: now, entry, heir: known?.failed ? undefined : known, failed: Boolean(known?.failed), error: problem }), returnTo);
      for (const choice of dialog.querySelectorAll('[data-category-choice]')) {
        choice.onclick = () => choice.dataset.categoryChoice === 'everyone' ? confirmForEveryone()
          : run(choice, choice.dataset.categoryChoice === 'move' ? { choice: 'move', to: entry.targets[0].id }
            : choice.dataset.categoryChoice === 'leave' ? { choice: 'leave' } : { choice: 'hand-over', to: entry.targets[0].id, heir: heirs.get(list.sharedId).id });
      }
    }
    async function run(control, pick, onFailure = drawOnly) {
      if (control.disabled) return;
      control.disabled = true;
      const name = category()?.name ?? '';
      const result = await clearSharedLists({ board, act, shared, categoryId, picks: { [list.id]: pick }, dropUnsent });
      stuck(result.failed);
      if (result.ready) return remove(p.deletedCategoryShared(name));
      control.disabled = false;
      const problem = result.failed ? `${p.categoryDeleteFailed(list.name, pick.choice)} ${failureMessage(result.failed, { [list.id]: pick })}` : t.categoryDeleteChoose;
      if (['heir-changed', 'no-heir'].includes(result.failed?.error?.code)) {
        heirs.delete(list.sharedId);
        loadHeir(list.sharedId, () => { if (ours()) drawOnly(problem); });
        return;
      }
      onFailure(problem);
    }
    // As when the list alone is deleted, deleting it for everyone asks once more.
    function confirmForEveryone() {
      openDialog(shareDeleteHTML(list), returnTo);
      const control = dialog.querySelector('#confirm-share-delete');
      control.onclick = () => run(control, { choice: 'everyone' }, problem => {
        const alert = dialog.querySelector('[role="alert"]');
        alert.hidden = false;
        alert.textContent = problem;
      });
    }
    drawOnly();
    if (entry.choices.includes('hand-over')) {
      loadHeir(list.sharedId, () => { if (ours()) drawOnly(); });
    }
  }
}

  return {
    hasShareInvite,
    requestClearSharedImages: () => { clearSharedImagesSoon = true; },
    sharedListsChanged, sharedMoveNotice, ownedSharedLists, clearSharedImagesSoon, collectSharedImages, takeSharedLists, sharedListNotice, showClashReview, showReplaced, recoveryCopies, showRecoveryCopiesPage, ownLists, checkShareInvites, acceptShareInvite, refreshShareInvite, showShareAnswer, answerShareInvite, blockShareInviteSender, openBlockedPeoplePage, startSharing, showShareCategory, confirmLeaveCategory, showCategoryDeleted, showShare, confirmLeaveList, confirmDeleteSharedCategory,
  };
}
