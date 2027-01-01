// Incoming share offers/banner, shared-list sync notices, clash review, recovery copies, and blocked-people settings.
import { isSharedList, itemName, listFromCopy, ownWorkspace, parseBackup, transition } from './core.js';
import { accountNameFieldHTML } from './credential-settings.js';
import { blockedPeopleHTML } from './settings.js';
import { categoryInviteAnswer, clashReviewHTML, sharingError } from './sharing.js';
import { showRecoveryCopies } from './sync-dialog.js';
import { copy as t, phrases as p } from './text.js';
import { button, compactDialogHTML } from './view.js';

const SHARE_ANSWER_TIME = 6000;

/** @param {unknown} error */
const errorCode = error => (error && typeof error === 'object' && 'code' in error ? error.code : undefined);

/**
 * @typedef {import('./core.js').Workspace} Workspace
 * @typedef {import('./core.js').WorkspaceAction} WorkspaceAction
 * @typedef {import('./board-store.js').SharedLists} SharedLists
 * @typedef {Awaited<ReturnType<SharedLists['invites']>>[number]} ListOffer
 * @typedef {Awaited<ReturnType<SharedLists['categoryOffers']>>[number]} CategoryOffer
 * @typedef {{ sharedId: string, category: CategoryOffer, fromId?: string, from: string, fromName?: string, name: string, handover?: undefined, unnamed?: undefined }} CategoryShareOffer
 * @typedef {(ListOffer & { category?: undefined }) | CategoryShareOffer} ShareOffer
 * @typedef {Parameters<NonNullable<Parameters<typeof import('./core.js').createSharedLists>[0]['notice']>>[0]} SharedListNotice
 * @typedef {ReturnType<import('./board-store.js').Sync['recoveries']>[number]} RecoveryCopy
 */

/**
 * @param {{
 *   doc?: Document,
 *   accountKeys: () => Promise<unknown>,
 *   animateArrival: (element: HTMLElement | null) => void,
 *   announce: (text: string) => void,
 *   app: HTMLElement,
 *   getBackups: () => ReturnType<typeof import('./settings-controller.js').createSettingsController>['backups'],
 *   categoryManager: HTMLDialogElement,
 *   closeDialog: (force?: boolean) => void,
 *   confirmChange: (message: string) => void,
 *   current: () => import('./board-store.js').Category | undefined,
 *   dialog: HTMLDialogElement,
 *   dispatch: import('./board-dispatch.js').Dispatch,
 *   images: ReturnType<typeof import('./image-library.js').createImageLibrary>,
 *   narrow: MediaQueryList,
 *   noticesChanged: () => void,
 *   openAccountDetails: (action: string, content: string, direction?: import('./dialogs.js').PanelDirection | 'none') => void,
 *   openBackupsPanel: (action: string, content: string) => void,
 *   openDialog: (content: string | Node, returnTo?: HTMLElement | null) => void,
 *   openSettingsSurface: (content: string | Node, direction?: import('./dialogs.js').PanelDirection | 'none', options?: { onBack?: (() => void) | null, focus?: string | null }) => void,
 *   refreshNotificationPrompt: () => void,
 *   refreshWhatsNewNotice: () => void,
 *   renderApp: import('./board-store.js').RenderApp,
 *   restoreWorkspace: ReturnType<typeof import('./settings-controller.js').createSettingsController>['restoreWorkspace'],
 *   scheduleCatchUp: (delay?: number) => void,
 *   selectCategory: import('./board-store.js').SelectCategory,
 *   shared: SharedLists | null,
 *   showActionError: (message: string, action?: import('./toasts.js').Toast['action']) => void,
 *   showList: import('./board-store.js').ShowList,
 *   showMenu: ReturnType<typeof import('./board-menus.js').createBoardMenus>['showMenu'],
 *   showTrash: () => void,
 *   showingShareInvite: () => boolean,
 *   storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
 *   toasts: import('./toasts.js').Toasts,
 *   getBoardNavigation: () => ReturnType<typeof import('./list-navigation.js').attachBoardNavigation> | null,
 *   store: import('./board-store.js').BoardStore,
 *   getSync: () => import('./board-store.js').Sync | null,
 *   getAccount: () => import('./account.js').Account,
 *   getReminderPush: () => ReturnType<typeof import('./reminder-push.js').createReminderPush> | null,
 * }} deps
 */
export function createShareInvitesController(deps) {
  const {
    doc = document,
    accountKeys,
    animateArrival,
    announce,
    app,
    getBackups,
    categoryManager,
    closeDialog,
    confirmChange,
    current,
    dialog,
    dispatch,
    images,
    narrow,
    noticesChanged,
    openAccountDetails,
    openBackupsPanel,
    openDialog,
    openSettingsSurface,
    refreshNotificationPrompt,
    refreshWhatsNewNotice,
    renderApp,
    restoreWorkspace,
    scheduleCatchUp,
    selectCategory,
    shared,
    showActionError,
    showList,
    showMenu,
    showTrash,
    showingShareInvite,
    storage,
    toasts,
    getBoardNavigation,
    store,
    getSync,
    getAccount,
    getReminderPush,
  } = deps;

  /** @type {ShareOffer[]} */
  let shareOffers = [];
  let shareOffersChecked = -Infinity;
  let shareOfferBusy = false;
  /** @type {{ message: string, sharedId: string | null, categoryId?: string | null, accepted: boolean } | null} */
  let shareAnswer = null;
  /** @type {ReturnType<typeof setTimeout> | number} */
  let shareAnswerTimer = 0;
  let shareInviteFocused = false;
  let clearSharedImagesSoon = false;
  /** @type {Array<{ entry: string, kept: 'mine' | 'theirs' }>} */
  let clashesToReview = [];
  /** @type {string | null} */
  let replacedToShow = null;

  doc.addEventListener('focusin', event => {
    const target = /** @type {Element | null} */ (event.target instanceof Element ? event.target : null);
    shareInviteFocused = Boolean(target?.closest?.('#share-invite')) && Boolean(target?.matches(':focus-visible'));
  });

  const hasShareInvite = () => shareOffers.length > 0 || Boolean(shareAnswer);

  function sharedListsChanged() {
    if (!store.appStarted) return;
    store.sharedBehind = true;
    scheduleCatchUp();
    const sync = getSync();
    if (sync && shared) getReminderPush()?.changed(sync.syncedRevision, shared.peek(sync.workspace));
  }

  /**
   * @param {Workspace} previous
   * @param {Workspace} next
   * @param {WorkspaceAction} action
   */
  function sharedMoveNotice(previous, next, action) {
    if (action.type !== 'task.move' || !action.toListId || action.toListId === action.listId) return '';
    const find = (/** @type {Workspace} */ board, /** @type {string} */ id) =>
      board.categories.flatMap(category => category.lists).find(list => list.id === id);
    const from = find(previous, action.listId);
    const to = find(next, action.toListId);
    if (!from || !to || from.sharedId === to.sharedId) return '';
    const repeats = Boolean(to.sharedId && from.tasks.find(task => task.id === action.taskId)?.reminder?.repeat);
    return to.sharedId ? p.movedIntoShared(to.name, repeats) : p.movedOutOfShared(from.name);
  }

  const ownedSharedLists = () => store.state.categories.flatMap(category => category.lists)
    .flatMap(list => (isSharedList(list) && list.sharedId && list.shared?.owner === getAccount().id ? [list.sharedId] : []));

  async function collectSharedImages() {
    const force = clearSharedImagesSoon;
    clearSharedImagesSoon = false;
    const sync = getSync();
    if (!sync || !shared) return;
    for (const list of sync.workspace.categories.flatMap(category => category.lists)) {
      if (!isSharedList(list) || !list.sharedId) continue;
      const container = shared.list(list.sharedId);
      const role = shared.role(list.sharedId);
      if (container?.syncedRevision && container.content && (role === 'owner' || role === 'editor')) {
        await images.collectList(list.sharedId, container.content, { force });
      }
    }
  }

  function takeSharedLists() {
    if (!store.sharedBehind || !shared) return false;
    store.sharedBehind = false;
    const board = shared.board();
    const { state } = store;
    store.state = board.selectedId !== state.selectedId && board.categories.some(category => category.id === state.selectedId)
      ? { ...board, selectedId: state.selectedId } : board;
    return true;
  }

  /** @param {SharedListNotice} notice */
  function sharedListNotice(notice) {
    let action;
    if (notice.kind === 'clash') {
      /** @type {Array<{ entry: string, kept: 'mine' | 'theirs' }>} */
      const clashes = notice.clashes;
      const found = new Set(clashes.map(clash => clash.entry));
      clashesToReview = [
        ...clashesToReview.filter(clash => !found.has(clash.entry)),
        ...clashes.map(({ entry, kept }) => ({ entry, kept })),
      ];
      action = { name: 'shared.review', label: t.clashReview };
    } else if (notice.kind === 'replaced') {
      replacedToShow = notice.entry;
      action = { name: 'shared.show-replaced', label: t.clashShow };
    } else if ((notice.kind === 'gone' || notice.kind === 'taken') && notice.kept) {
      action = { name: 'shared.show-copies', label: t.recoveryShow };
    }

    const categoryMessage = notice.kind === 'category-gone' ? p.categoryGone(notice.name, notice.reason)
      : notice.kind === 'category-added' ? p.categoryAdded(notice.name)
      : notice.kind === 'category-taken-back' ? p.categoryTakenBack(notice.name)
      : notice.kind === 'category-restored' ? p.sharedCategoryRestored(notice.name, notice.cancelled)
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

    /** @type {Record<string, (name: string) => string>} */
    const wentReasons = {
      moved: name => p.sharedMovedInto(name, notice.into),
      list_deleted: p.sharedDeletedByOwner,
      removed: p.sharedRemovedFrom,
      owner_deleted: p.sharedOwnerGone,
    };
    const went = wentReasons[notice.reason];
    const message = notice.kind === 'gone' ? (went ? went(notice.name) : notice.stays ? p.sharedGoneNoRoom(notice.name) : p.sharedGone(notice.name, notice.kept, notice.unsent))
      : notice.kind === 'clash' ? p.sharedClashed(notice.name)
      : notice.kind === 'replaced' ? p.sharedReplaced(notice.name)
      : notice.kind === 'overflow' ? p.sharedOverflow(notice.name, notice.count, notice.placed)
      : notice.kind === 'lost' ? p.sharedLost(notice.name)
      : notice.kind === 'emptied' ? p.sharedEmptied(notice.name)
      : notice.kind === 'joined' ? p.inviteArrived(notice.fromName || notice.from, notice.name)
      : notice.kind === 'restored' ? p.sharedRestored(notice.name, notice.cancelled)
      : notice.kind === 'owned' ? p.sharedOwned(notice.name, notice.from)
      : notice.kind === 'owned-no-room' ? p.sharedOwnedNoRoom(notice.name)
      : notice.kind === 'taken' ? p.sharedTaken(notice.name, notice.to, notice.kept)
      : notice.kind === 'handover-declined' ? p.handoverDeclined(notice.name, notice.to)
      : notice.kind === 'handover-expired' ? p.handoverExpired(notice.name, notice.to)
      : notice.kind === 'take-over-blocked' ? p.takeOverBlocked(notice.name, notice.reason) : '';
    if (!message) return;
    toasts.show({ message, wrap: true, kept: true, ...(!action && { timed: true }), inCategoryManager: categoryManager.open, ...(action && { action }) });
    announce(message);
  }

  function showClashReview() {
    if (takeSharedLists()) renderApp();
    const { state } = store;
    const items = clashesToReview.flatMap(({ entry: id, kept }) => {
      const entry = state.trash.find(each => each.kind === 'task' && each.entity.id === id && each.replaced);
      if (!entry || entry.kind !== 'task' || !entry.replaced) return [];
      const replaced = entry.replaced;
      const live = state.categories.flatMap(category => category.lists)
        .find(list => list.id === entry.listId)
        ?.tasks.find(task => task.id === replaced.id);
      if (!live) return [];
      const { field } = replaced;
      if (field !== 'title' && field !== 'details') return [];
      const shown = live[field], other = entry.entity[field];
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
    /** @type {HTMLElement | null} */ (dialog.querySelector('#dialog-title'))?.focus({ preventScroll: true });
    const form = /** @type {HTMLFormElement | null} */ (dialog.querySelector('form'));
    if (!form) return;
    form.onchange = ({ target }) => {
      if (!(target instanceof HTMLInputElement) || target.type !== 'radio') return;
      const textarea = /** @type {HTMLTextAreaElement | null} */ (form.elements.namedItem(`${target.name}-text`));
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
        if (choice === item.kept || !store.state.trash.some(entry => entry.entity.id === item.id)) continue;
        const values = choice === 'both' ? { details: item.field === 'details' ? String(fields.get(`clash-${i}-text`) ?? item.both) : item.both } : undefined;
        if (!dispatch({ type: 'undo', deletedId: item.id, ...(values && { values }) }, { render: false })) {
          const alert = /** @type {HTMLElement | null} */ (dialog.querySelector('[role="alert"]'));
          if (alert) {
            alert.hidden = false;
            alert.textContent = t.sharingErrors.failed;
          }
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

  function showReplaced() {
    if (takeSharedLists()) renderApp();
    showTrash();
    const row = replacedToShow ? dialog.querySelector(`[data-trash-entry="${CSS.escape(replacedToShow)}"]`) : null;
    replacedToShow = null;
    if (!row) return;
    row.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    /** @type {HTMLElement | null} */ (row.querySelector('.trash-restore'))?.focus({ preventScroll: true });
  }

  const recoveryCopies = {
    recoveries: () => [...(getSync()?.recoveries() ?? []), ...(shared?.recoveries() ?? [])].sort((a, b) => b.savedAt - a.savedAt),
    removeRecovery: (/** @type {string} */ id) => (id.startsWith('recovery.') ? shared?.removeRecovery(id) : getSync()?.removeRecovery(id)) ?? Promise.resolve(),
  };

  /** @param {RecoveryCopy} recovery */
  function restoreRecoveryCopy(recovery) {
    let workspace;
    try { workspace = parseBackup(recovery.backup); }
    catch { return t.backupUnreadable; }
    return restoreWorkspace(workspace);
  }

  /** @param {RecoveryCopy} recovery */
  async function addRecoveredList(recovery) {
    if (!current()) return t.recoveryNoCategory;
    let list;
    try {
      list = listFromCopy(recovery.backup);
      transition(store.state, { type: 'list.import', list });
    } catch (error) {
      return /** @type {Error} */ (error).message;
    }
    if (!dispatch({ type: 'list.import', list }, { render: false })) return t.recoveryAddFailed;
    images.collectSoon();
    try { await recoveryCopies.removeRecovery(recovery.id); } catch { /* It stays. */ }
    closeDialog(true);
    renderApp();
    const message = p.recoveryListAdded(list.name);
    toasts.show({ message, wrap: true, timed: true });
    announce(message);
    return '';
  }

  function showRecoveryCopiesPage() {
    showRecoveryCopies({
      sync: recoveryCopies,
      dialog,
      download: getBackups().downloadCopy,
      addList: addRecoveredList,
      restoreWorkspace: restoreRecoveryCopy,
      email: getAccount().email,
      notify: confirmChange,
      open: (/** @type {string} */ content) => openBackupsPanel('backup.recovery', content),
      confirm: (/** @type {string} */ content) => openSettingsSurface(content, 'forward'),
      restore: (/** @type {Element} */ content) => openSettingsSurface(content, 'back'),
    });
  }

  /** @param {Workspace} board */
  const ownLists = board => ownWorkspace(board);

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

  /** @param {Record<string, { categoryId: string, at: number }>} chosen */
  function saveShareInviteCategories(chosen) {
    try {
      if (Object.keys(chosen).length) storage.setItem(shareInviteCategoriesKey(), JSON.stringify(chosen));
      else storage.removeItem(shareInviteCategoriesKey());
    } catch { /* The list goes into the open category, then. */ }
  }

  async function checkShareInvites(force = false) {
    if (!shared || !navigator.onLine || (!force && performance.now() - shareOffersChecked < 300_000)) return;
    shareOffersChecked = performance.now();
    const chosen = shareInviteCategories();
    try {
      shareOffers = (await shared.invites(store.state.selectedId ?? store.state.categories[0]?.id ?? '', sharedId => chosen[sharedId]?.categoryId))
        .filter(offer => !offer.waiting);
    } catch { return; }
    try {
      const categories = (await shared.categoryOffers({ allowCached: !force })).filter(offer => !offer.waiting);
      shareOffers = [
        ...shareOffers,
        ...categories.map(offer => ({
          sharedId: `category:${offer.categoryId}`, category: offer, fromId: offer.fromId, from: offer.from, fromName: offer.fromName, name: '',
        })),
      ];
    } catch { /* Asked again with the next look. */ }
    const onBoard = new Set(
      store.state.categories.flatMap(cat => cat.lists.map(list => list.sharedId)).filter(Boolean),
    );
    const kept = Object.fromEntries(
      Object.entries(chosen).filter(([sharedId, { at }]) => !onBoard.has(sharedId) && Date.now() - at < 60 * 86400000),
    );
    if (Object.keys(kept).length !== Object.keys(chosen).length) saveShareInviteCategories(kept);
    refreshShareInvite();
  }

  function shareAnswerList() {
    const sharedId = shareAnswer?.sharedId;
    if (!sharedId) return null;
    for (const cat of store.state.categories) {
      const list = cat.lists.find(each => each.sharedId === sharedId);
      if (list) return { cat, list };
    }
    return null;
  }

  function shareAnswerCategory() {
    const categoryId = shareAnswer?.categoryId;
    if (!categoryId) return null;
    return store.state.categories.find(cat => cat.id === categoryId) ?? null;
  }

  function refreshShareInvite() {
    const banner = /** @type {HTMLElement | null} */ (app.querySelector('#share-invite'));
    if (!banner) return;
    const [offer] = shareOffers;
    const show = showingShareInvite();
    const acceptButton = /** @type {HTMLElement | null} */ (banner.querySelector('[data-action="shareInvite.accept"]'));
    const declineButton = /** @type {HTMLElement | null} */ (banner.querySelector('[data-action="shareInvite.decline"]'));
    const blockButton = /** @type {HTMLElement | null} */ (banner.querySelector('[data-action="shareInvite.block"]'));
    const showButton = /** @type {HTMLElement | null} */ (banner.querySelector('[data-action="shareInvite.show"]'));
    const textEl = banner.querySelector('#share-invite-text');
    if (show && shareAnswer && acceptButton && declineButton && showButton) {
      banner.dataset.mode = `answer:${shareAnswer.sharedId ?? ''}`;
      if (textEl) textEl.textContent = shareAnswer.message;
      acceptButton.hidden = true;
      declineButton.hidden = true;
      if (blockButton) blockButton.hidden = true;
      showButton.hidden = !(shareAnswerList() || shareAnswerCategory());
      const active = /** @type {HTMLElement | null} */ (doc.activeElement);
      if (shareInviteFocused && (!active || active === doc.body || active === banner || active.hidden)) {
        (showButton.hidden ? banner : showButton).focus({ preventScroll: true });
      }
    } else if (show && offer && acceptButton && declineButton && showButton) {
      banner.dataset.mode = `offer:${offer.sharedId}`;
      const from = p.person(offer.fromName, offer.from);
      const text = offer.category ? p.invitedCategory(from, offer.category.name, offer.category.lists)
        : offer.handover ? p.invitedTakeOver(from, offer.name ?? '')
        : offer.unnamed ? p.invitedUnnamed(from) : p.invited(from, offer.name ?? '');
      if (textEl) textEl.textContent = shareOffers.length > 1 ? `${text} ${p.invitesWaiting(shareOffers.length - 1)}` : text;
      acceptButton.hidden = false;
      declineButton.hidden = false;
      if (blockButton) blockButton.hidden = Boolean(offer.handover || !offer.fromId);
      showButton.hidden = true;
      const picksCategory = !offer.handover && !offer.category && store.state.categories.length > 1;
      acceptButton.textContent = offer.handover ? t.inviteTakeOver : picksCategory ? t.inviteAcceptMenu : t.inviteAccept;
      if (picksCategory) acceptButton.setAttribute('aria-haspopup', 'menu');
      else acceptButton.removeAttribute('aria-haspopup');
      declineButton.textContent = offer.handover ? t.inviteNoThanks : t.inviteDecline;
    }
    noticesChanged();
    if (banner.hidden === show) {
      banner.hidden = !show;
      refreshWhatsNewNotice();
      refreshNotificationPrompt();
    }
  }

  /** @param {string} id */
  const nameOfferedKey = id => `noticas.name-offered.${id}`;

  function offerAccountName() {
    const account = getAccount();
    if (!account.id || account.name || !account.setName || !navigator.onLine || dialog.open) return;
    try {
      if (localStorage.getItem(nameOfferedKey(account.id))) return;
      localStorage.setItem(nameOfferedKey(account.id), '1');
    } catch { return; }
    const actions = `${button('dialog.close', t.accountNameLater, null, 'secondary-button')}
      <button type="submit" class="primary-button">${t.accountNameSave}</button>`;
    openDialog(compactDialogHTML(t.accountNamePrompt, `<div class="signin-fields">${accountNameFieldHTML('offered-name')}
      <p role="alert" class="signin-error danger-text"></p></div>`, actions, { form: true }));
    const form = /** @type {HTMLFormElement | null} */ (dialog.querySelector('form'));
    const input = /** @type {HTMLInputElement | null} */ (form?.querySelector('#offered-name') ?? null);
    const submit = /** @type {HTMLButtonElement | null} */ (form?.querySelector('[type="submit"]') ?? null);
    if (!form || !input || !submit) return;
    input.focus({ preventScroll: true });
    form.onsubmit = async event => {
      event.preventDefault();
      if (submit.disabled) return;
      if (!input.value.trim()) return closeDialog(true);
      const setName = getAccount().setName;
      if (!setName) return;
      submit.disabled = true;
      const error = await setName(input.value);
      if (!form.isConnected) return;
      submit.disabled = false;
      if (error) {
        const alert = form.querySelector('[role="alert"]');
        if (alert) alert.textContent = error;
        input.focus();
        return;
      }
      closeDialog(true);
      confirmChange(t.accountNameSaved);
    };
  }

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
    shareAnswerTimer = 0;
    const { accepted } = shareAnswer;
    const focused = shareInviteFocused;
    shareAnswer = null;
    refreshShareInvite();
    if (focused) {
      /** @type {HTMLElement | null} */ (app.querySelector(shareOffers.length ? '#share-invite [data-action="shareInvite.accept"]' : '#board'))
        ?.focus({ preventScroll: true });
    }
    if (accepted) offerAccountName();
  }

  function showShareAnswer() {
    const found = shareAnswerList();
    const cat = found ? null : shareAnswerCategory();
    endShareAnswer();
    if (cat) {
      selectCategory(cat.id, () => {
        /** @type {HTMLElement | null} */ (app.querySelector('#board'))?.focus({ preventScroll: true });
      });
      return;
    }
    if (!found) return;
    selectCategory(found.cat.id, () => {
      const element = /** @type {HTMLElement | null} */ (app.querySelector(`#board-list-${CSS.escape(found.list.id)}`));
      showList(found.list.id, { animate: true });
      if (element && !narrow.matches) {
        const nav = getBoardNavigation();
        if (nav) nav.reveal(element);
        else element.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
      }
      animateArrival(element);
      /** @type {HTMLElement | null} */ (app.querySelector('#board'))?.focus({ preventScroll: true });
    });
  }

  /** @param {HTMLElement} trigger */
  function acceptShareInvite(trigger) {
    const [offer] = shareOffers;
    if (!offer || shareOfferBusy) return;
    if (offer.handover || offer.category || store.state.categories.length < 2) return void answerShareInvite(true);
    showMenu('share-accept', null, trigger);
  }

  /**
   * @param {boolean} accept
   * @param {string} [categoryId]
   */
  async function answerShareInvite(accept, categoryId = store.state.selectedId ?? store.state.categories[0]?.id) {
    const [offer] = shareOffers;
    if (!offer || shareOfferBusy || !shared) return;
    shareOfferBusy = true;
    if (offer.category) {
      try {
        const answer = accept ? await shared.acceptCategory(offer.category) : await shared.declineCategory(offer.category);
        shareOffers = shareOffers.filter(each => each !== offer);
        store.sharedBehind = true;
        if (takeSharedLists()) renderApp();
        const added = store.state.categories.find(cat => cat.sharedCategoryId === offer.category.categoryId);
        const message = categoryInviteAnswer(accept, answer || undefined, added?.name ?? offer.category.name ?? '');
        shareAnswer = { message, sharedId: null, categoryId: accept && added ? added.id : null, accepted: accept };
        holdShareAnswer();
        announce(message);
      } catch (error) {
        showActionError(sharingError(error));
        if (errorCode(error) === 'closed') shareOffers = shareOffers.filter(each => each !== offer);
      } finally {
        shareOfferBusy = false;
        refreshShareInvite();
        void checkShareInvites(true);
      }
      return;
    }
    try {
      const answer = accept ? await shared.accept(offer, categoryId) : await shared.decline(offer);
      if (accept && offer.unnamed && categoryId) {
        saveShareInviteCategories({ ...shareInviteCategories(), [offer.sharedId]: { categoryId, at: Date.now() } });
      }
      const { state } = store;
      const into = categoryId !== state.selectedId ? state.categories.find(cat => cat.id === categoryId) : null;
      shareOffers = shareOffers.filter(each => each !== offer);
      const message = offer.handover ? (!accept ? t.takeOverDeclined : answer === 'waiting' ? t.takeOverWaiting : p.takenOver(offer.name ?? ''))
        : !accept ? t.inviteDeclined : offer.unnamed ? p.inviteAcceptedEarly(offer.fromName || offer.from)
        : into ? p.inviteAcceptedIn(offer.name ?? '', into.name) : p.inviteAccepted(offer.name ?? '');
      shareAnswer = { message, sharedId: accept ? offer.sharedId : null, accepted: accept && !offer.handover };
      holdShareAnswer();
      announce(message);
    } catch (error) {
      showActionError(sharingError(error));
      if (errorCode(error) === 'closed') shareOffers = shareOffers.filter(each => each !== offer);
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
    /** @type {Awaited<ReturnType<SharedLists['blockedSenders']>> | null} */
    let people = null;
    let loadError = '';
    let busy = false;
    const entityKey = 'blocked-people';
    const here = () => dialog.open && dialog.dataset.shareEntity === entityKey;
    /** @param {import('./dialogs.js').PanelDirection | 'none'} direction */
    const draw = direction => {
      openAccountDetails('account.blocked', blockedPeopleHTML(people, loadError), direction);
      dialog.dataset.shareEntity = entityKey;
      dialog.querySelectorAll('[data-unblock-person]').forEach(btn => {
        btn.addEventListener('click', async () => {
          if (busy) return;
          const senderId = /** @type {HTMLElement} */ (btn).dataset.unblockPerson;
          if (!senderId) return;
          busy = true;
          const alert = /** @type {HTMLElement | null} */ (dialog.querySelector('.share-error'));
          if (alert) { alert.textContent = ''; alert.hidden = true; }
          try {
            const person = (people ?? []).find(each => each.id === senderId);
            await shared.unblockSender(senderId);
            people = (people ?? []).filter(each => each.id !== senderId);
            if (here()) draw('none');
            confirmChange(person ? p.personUnblocked(person.name || person.email) : t.personUnblocked);
          } catch (error) {
            if (here() && alert) { alert.textContent = sharingError(error); alert.hidden = false; }
          } finally {
            busy = false;
          }
        });
      });
    };
    draw('forward');
    try {
      people = await shared.blockedSenders();
      if (here()) draw('none');
    } catch (error) {
      loadError = sharingError(error);
      if (here()) draw('none');
    }
  }

  function startSharing() {
    if (!shared) return;
    void accountKeys().catch(() => { /* Tried again when sharing needs them. */ });
    void checkShareInvites(true);
  }

  function dispose() {
    clearTimeout(shareAnswerTimer);
    shareAnswerTimer = 0;
  }

  /**
   * @param {string | undefined} action
   * @param {string | undefined} id
   * @param {HTMLElement} target
   * @param {() => void} closeMenu
   */
  function handleAction(action, id, target, closeMenu) {
    switch (action) {
      case 'shared.review': toasts.dismiss(toasts.forTarget(target)); showClashReview(); return true;
      case 'shared.show-replaced': toasts.dismiss(toasts.forTarget(target)); showReplaced(); return true;
      case 'shared.show-copies': toasts.dismiss(toasts.forTarget(target)); showRecoveryCopiesPage(); return true;
      case 'shareInvite.accept': acceptShareInvite(target); return true;
      case 'shareInvite.accept-to': closeMenu(); void answerShareInvite(true, id); return true;
      case 'shareInvite.decline': void answerShareInvite(false); return true;
      case 'shareInvite.block': void blockShareInviteSender(); return true;
      case 'shareInvite.show': showShareAnswer(); return true;
      case 'account.blocked': void openBlockedPeoplePage(); return true;
      case 'backup.recovery': showRecoveryCopiesPage(); return true;
      default: return false;
    }
  }

  return {
    handleAction,
    hasShareInvite,
    requestClearSharedImages: () => { clearSharedImagesSoon = true; },
    sharedListsChanged,
    sharedMoveNotice,
    ownedSharedLists,
    collectSharedImages,
    takeSharedLists,
    sharedListNotice,
    showClashReview,
    showReplaced,
    recoveryCopies,
    showRecoveryCopiesPage,
    ownLists,
    checkShareInvites,
    acceptShareInvite,
    refreshShareInvite,
    showShareAnswer,
    answerShareInvite,
    blockShareInviteSender,
    openBlockedPeoplePage,
    startSharing,
    dispose,
  };
}
