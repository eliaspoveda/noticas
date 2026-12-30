// Outbound sharing, member management, handover, leave/delete dialogs, and cross-shared-category list moves.
import { clearSharedLists, moveWithoutRoom, sharedListChoices } from './category-delete.js';
import { isSharedCategory, isSharedList, itemCounts } from './core.js';
import { confirmOver } from './dialogs.js';
import {
  categoryDeleteOnlyHTML, categoryDeleteSharedHTML, categoryDeletedHTML, categoryHandOverScope, categoryLeaveHTML,
  listDeleteOwnedHTML, listLeaveHTML, shareCategoryDialogHTML, shareDeleteHTML, shareDialogHTML, sharingError,
} from './sharing.js';
import { copy as t, phrases as p } from './text.js';

/**
 * @param {{
 *   announce: (text: string) => void,
 *   closeDialog: (force?: boolean) => void,
 *   confirmAction: (options: any) => void,
 *   confirmChange: (message: string) => void,
 *   current: () => any,
 *   dialog: HTMLDialogElement,
 *   dispatch: (action: any, options?: any) => boolean,
 *   openDialog: (content: string | Node, returnTo?: any) => void,
 *   renderApp: (focus?: string | null, options?: any) => void,
 *   shared: any,
 *   showActionError: (message: string, action?: any) => void,
 *   takeSharedLists: () => boolean,
 *   toasts: any,
 *   store: any,
 *   getAccount: () => any,
 *   clearPendingListBatch: () => void,
 * }} deps
 */
export function createShareDialogsController(deps) {
  const {
    announce,
    closeDialog,
    confirmAction,
    confirmChange,
    current,
    dialog,
    dispatch,
    openDialog,
    renderApp,
    shared,
    showActionError,
    takeSharedLists,
    toasts,
    store,
    getAccount,
    clearPendingListBatch,
  } = deps;

  /**
   * Stamps `dialog.dataset.shareEntity` after `openDialog` so async continuations only redraw when the exact same
   * entity dialog instance is still open.
   * @param {string} entityKey
   * @param {string | Node} html
   * @param {any} [returnTo]
   */
  function openEntityDialog(entityKey, html, returnTo) {
    openDialog(html, returnTo);
    dialog.dataset.shareEntity = entityKey;
  }

  /** @param {string} entityKey */
  const isEntityDialogOpen = entityKey => dialog.open && dialog.dataset.shareEntity === entityKey;

  /**
   * Shared dialog controller for both Share category and Share list pages.
   * @param {{
   *   entityKey: string,
   *   returnTo: any,
   *   idPrefix: string,
   *   render: (state: any) => string | null,
   *   getSharedId: () => string | null,
   *   isOwner: () => boolean,
   *   getName: () => string,
   *   loadMembers: () => Promise<{ loaded: boolean, people?: any[] }>,
   *   alreadyMessage: (person: any, email: string) => string,
   *   inviteMember: (address: string) => Promise<{ answer: any, fetchedPeople: any[] | null, reloadIfNull: boolean }>,
   *   invitedMessage: (person: any, answer: any) => string,
   *   removeConfirmBody: (person: any, name: string) => string,
   *   stopConfirmBody: (name: string) => string,
   *   onLeave: () => void,
   *   runRemove: (person: any) => Promise<{ own: boolean, message: string }>,
   *   runStop: (snapshot: any[]) => Promise<{ own: boolean, message: string }>,
   *   afterStart?: (here: () => boolean) => void,
   * }} config
   */
  function showShareEntity({
    entityKey, returnTo, idPrefix, render, getSharedId, isOwner, getName, loadMembers,
    alreadyMessage, inviteMember, invitedMessage, removeConfirmBody, stopConfirmBody,
    onLeave, runRemove, runStop, afterStart,
  }) {
    /** @type {any[] | null} */
    let people = null;
    /** @type {{ email: string, message: string } | null} */
    let outcome = null;
    let removing = false;
    const here = () => isEntityDialogOpen(entityKey);

    function draw(error = '', email = '', ownName = '') {
      if (error) outcome = null;
      const isShared = Boolean(getSharedId());
      const html = render({
        shared: isShared,
        owner: isOwner(),
        people,
        askName: Boolean(getAccount().setName) && !getAccount().name,
        notice: outcome?.message ?? '',
        highlight: outcome?.email ?? '',
        removing,
      });
      if (html === null) return void closeDialog(true);
      openEntityDialog(entityKey, html, returnTo);
      const alert = /** @type {HTMLElement | null} */ (dialog.querySelector('[role="alert"]'));
      if (alert && error) { alert.hidden = false; alert.textContent = error; }
      const input = /** @type {HTMLInputElement | null} */ (dialog.querySelector('#share-email'));
      const nameInput = /** @type {HTMLInputElement | null} */ (dialog.querySelector('#share-own-name'));
      const submit = /** @type {HTMLButtonElement | null} */ (dialog.querySelector('#share-submit'));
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
      const form = /** @type {HTMLFormElement | null} */ (dialog.querySelector('form'));
      if (form && input) form.onsubmit = event => { event.preventDefault(); void invite(input.value, nameInput?.value ?? ''); };
      const leave = /** @type {HTMLButtonElement | null} */ (dialog.querySelector('#share-leave'));
      if (leave) leave.onclick = () => onLeave();
      const stop = /** @type {HTMLButtonElement | null} */ (dialog.querySelector('#share-stop'));
      if (stop) stop.onclick = () => confirmStopSharing(stop);
      for (const control of dialog.querySelectorAll('[data-remove-person]')) {
        const btn = /** @type {HTMLButtonElement} */ (control);
        btn.onclick = () => confirmRemove(people?.find(person => person.id === btn.dataset.removePerson), btn);
      }
    }

    async function loadPeople() {
      const result = await loadMembers();
      if (!result?.loaded) return;
      if ('people' in result) people = result.people ?? null;
      if (here()) {
        draw(
          dialog.querySelector('[role="alert"]')?.textContent ?? '',
          /** @type {HTMLInputElement | null} */ (dialog.querySelector('#share-email'))?.value ?? '',
          /** @type {HTMLInputElement | null} */ (dialog.querySelector('#share-own-name'))?.value ?? '',
        );
      }
    }

    /**
     * @param {string} address
     * @param {string} [ownName]
     */
    async function invite(address, ownName = '') {
      const submit = /** @type {HTMLButtonElement | null} */ (dialog.querySelector('#share-submit'));
      if (!address.trim() || submit?.disabled) return;
      if (submit) submit.disabled = true;
      outcome = null;
      const email = address.trim().toLowerCase();
      if (email && email === getAccount().email?.trim().toLowerCase()) {
        if (here()) draw('That’s your own address.', address, ownName);
        return;
      }
      const already = (/** @type {any} */ person) => person && ['accepted', 'invited', 'pending'].includes(person.state);
      const toldAlready = (/** @type {any} */ person) => {
        outcome = { email, message: alreadyMessage(person, email) };
        if (here()) draw();
        announce(outcome.message);
      };
      let listed = people?.find(person => person.email === email);
      if (getSharedId() && already(listed)) {
        const refreshed = await loadMembers().catch(() => null);
        if (refreshed?.loaded) {
          people = refreshed.people ?? [];
          listed = people.find(person => person.email === email);
        }
        if (already(listed)) return toldAlready(listed);
      }
      if (ownName.trim()) {
        const problem = await getAccount().setName(ownName);
        if (problem) {
          if (here()) draw(problem, address, ownName);
          return;
        }
      }
      try {
        const { answer, fetchedPeople, reloadIfNull } = await inviteMember(address);
        people = fetchedPeople;
        const person = people?.find(each => each.email === email);
        if (answer === 'already') return toldAlready(person);
        const message = invitedMessage(person, answer);
        outcome = { email, message };
        if (here()) draw();
        announce(message);
        if (reloadIfNull && people === null && here()) void loadPeople();
      } catch (error) {
        if (!getSharedId()) people = null;
        if (here()) {
          draw(sharingError(error), address, ownName);
          if (getSharedId()) void loadPeople();
        }
      }
    }

    /**
     * @param {any} person
     * @param {HTMLElement} opener
     */
    function confirmRemove(person, opener) {
      if (!person) return;
      confirmOver(dialog, {
        id: `${idPrefix}-share-remove`,
        title: t.shareRemoveTitle,
        confirmLabel: t.shareRemove,
        opener,
        body: removeConfirmBody(person, getName()),
        onConfirm: () => void runRemoval(() => runRemove(person)),
      });
    }

    /** @param {HTMLElement} opener */
    function confirmStopSharing(opener) {
      confirmOver(dialog, {
        id: `${idPrefix}-share-stop`,
        title: t.shareStopSharingTitle,
        confirmLabel: t.shareStopSharingConfirm,
        opener,
        body: stopConfirmBody(getName()),
        onConfirm: () => void runRemoval(() => runStop([...(people ?? [])])),
      });
    }

    /** @param {() => Promise<{ own: boolean, message: string }>} task */
    async function runRemoval(task) {
      if (removing) return;
      removing = true;
      if (here()) draw();
      const busyToast = { message: t.shareRemoving, spinner: true, kept: true };
      toasts.show(busyToast);
      try {
        const { own, message } = await task();
        removing = false;
        people = null;
        outcome = own ? { email: '', message } : null;
        if (here()) draw();
        announce(message);
        toasts.show({ message, wrap: true, timed: true });
        if (here()) void loadPeople();
      } catch (error) {
        removing = false;
        toasts.dismissEntry(busyToast);
        if (here()) draw(sharingError(error));
      }
    }

    draw();
    void loadPeople();
    afterStart?.(here);
  }

  /**
   * @param {string} categoryId
   * @param {HTMLElement | null} [trigger]
   */
  function showShareCategory(categoryId, trigger = null) {
    const find = () => store.state.categories.find((/** @type {any} */ each) => each.id === categoryId);
    if (!find() || !shared) return;
    const returnTo = store.menu?.trigger || trigger;
    let from = '';
    const sharedId = () => find()?.sharedCategoryId ?? null;
    const owner = () => !sharedId() || find()?.sharedCategory?.owner === getAccount().id;
    const syncBoard = () => {
      store.sharedBehind = true;
      if (takeSharedLists()) renderApp();
    };
    showShareEntity({
      entityKey: `share-category:${categoryId}`,
      returnTo,
      idPrefix: 'category',
      getSharedId: sharedId,
      isOwner: owner,
      getName: () => find()?.name ?? '',
      render(state) {
        const category = find();
        if (!category) return null;
        const room = state.shared && state.owner ? shared.categoryRoom(sharedId()) : null;
        const check = state.shared ? null : shared.categoryShareCheck(category.id);
        return shareCategoryDialogHTML({ category, ...state, from, room, check });
      },
      async loadMembers() {
        if (!sharedId()) return { loaded: false };
        try {
          const found = await shared.categoryPeople(sharedId());
          if (owner()) return { loaded: true, people: found };
          from = p.person(found[0]?.name, found[0]?.email);
          return { loaded: true };
        } catch {
          return { loaded: true, people: [] };
        }
      },
      alreadyMessage: (person, email) => p.shareAlreadyCategory(p.person(person?.name, email), person?.state ?? 'accepted'),
      async inviteMember(address) {
        const answer = sharedId()
          ? await shared.inviteToCategory(sharedId(), address)
          : (await shared.shareCategory(categoryId, { email: address }), undefined);
        syncBoard();
        const fetchedPeople = sharedId() ? await shared.categoryPeople(sharedId()).catch(() => null) : null;
        return { answer, fetchedPeople, reloadIfNull: true };
      },
      invitedMessage: (person, answer) => person?.state === 'pending'
        ? (person.emailed ? t.shareInvitedEmailedCategory : t.shareInvitedPendingCategory)
        : answer === 'pending' ? t.shareInvitedPendingCategory : t.shareInvited,
      removeConfirmBody: (person, name) => person.state === 'pending' || person.state === 'invited'
        ? p.shareCancelScope(p.person(person.name, person.email), name)
        : person.state === 'missing'
          ? p.shareRemoveDeclinedScope(p.person(person.name, person.email), name)
          : p.shareRemoveCategoryScope(p.person(person.name, person.email), name),
      stopConfirmBody: name => p.shareStopSharingCategoryScope(name),
      onLeave: () => confirmLeaveCategory(categoryId, returnTo),
      async runRemove(person) {
        await shared.removeFromCategory(sharedId(), person.id);
        syncBoard();
        const own = !sharedId();
        return { own, message: own ? t.shareRemovedLastCategory : t.shareRemovedCategory };
      },
      async runStop(snapshot) {
        for (const person of snapshot) {
          if (!sharedId()) break;
          if (person.state === 'removing') continue;
          await shared.removeFromCategory(sharedId(), person.id);
        }
        syncBoard();
        const own = !sharedId();
        return { own, message: own ? t.shareRemovedLastCategory : t.shareRemovedCategory };
      },
    });
  }

  /**
   * @param {string} categoryId
   * @param {any} [returnTo]
   */
  function confirmLeaveCategory(categoryId, returnTo) {
    const category = store.state.categories.find((/** @type {any} */ each) => each.id === categoryId);
    if (!category || !shared) return;
    const owner = category.sharedCategory?.owner === getAccount().id;
    /** @type {{ kept: any[], lost: any[] } | null | undefined} */
    let plan = owner ? null : undefined;
    let dropUnsent = false;
    const entityKey = `leave-category:${categoryId}`;
    const here = () => isEntityDialogOpen(entityKey);

    function draw(error = '') {
      openEntityDialog(entityKey, categoryLeaveHTML(category, owner, plan), returnTo);
      const alert = /** @type {HTMLElement | null} */ (dialog.querySelector('[role="alert"]'));
      if (alert && error) { alert.hidden = false; alert.textContent = error; }
      const confirm = /** @type {HTMLButtonElement | null} */ (dialog.querySelector('#confirm-category-leave'));
      if (!confirm) return;
      confirm.onclick = async () => {
        if (confirm.disabled) return;
        if (owner && !plan?.lost) return;
        confirm.disabled = true;
        try {
          if (owner) {
            const currentPlan = /** @type {{ kept: any[], lost: any[] }} */ (plan);
            await shared.deleteCategoryForEveryone(category.sharedCategoryId, { losing: currentPlan.lost.map(list => list.id) });
            store.sharedBehind = true;
            takeSharedLists();
            closeDialog(true);
            renderApp();
            const message = p.categoryDeletedForEveryone(category.name, (currentPlan.kept?.length ?? 0) > 0 || !currentPlan.lost.length);
            confirmChange(message);
          } else {
            await shared.leaveCategory(category.sharedCategoryId, { dropUnsent });
            store.sharedBehind = true;
            takeSharedLists();
            closeDialog(true);
            renderApp();
            confirmChange(t.categoryLeft);
          }
        } catch (err) {
          if (!here()) return;
          const failure = /** @type {any} */ (err);
          if (failure?.code === 'will-lose' && failure.cause?.lost) {
            plan = { kept: failure.cause.kept ?? [], lost: failure.cause.lost };
          }
          if (failure?.code === 'category-unsent-stuck') dropUnsent = true;
          draw(sharingError(failure));
        }
      };
    }

    draw();
    if (owner) {
      void shared.categoryDeletePlan(category.sharedCategoryId)
        .then((/** @type {any} */ found) => { plan = found; }, () => { plan = { kept: [], lost: [] }; })
        .then(() => { if (here()) draw(); });
    }
  }

  /** @param {string} categoryId */
  function showCategoryDeleted(categoryId) {
    const find = () => store.state.categories.find((/** @type {any} */ each) => each.id === categoryId);
    const category = find();
    if (!category?.sharedCategoryId || !shared) return;
    const returnTo = store.menu?.trigger;
    const owner = category.sharedCategory.owner === getAccount().id;
    /** @type {any[] | null} */
    let lists = null;
    const entityKey = `deleted-category:${categoryId}`;
    const here = () => isEntityDialogOpen(entityKey);

    const draw = (error = '') => {
      openEntityDialog(entityKey, categoryDeletedHTML(find() ?? category, lists, owner), returnTo);
      const alert = /** @type {HTMLElement | null} */ (dialog.querySelector('[role="alert"]'));
      if (alert && error) { alert.hidden = false; alert.textContent = error; }
      for (const node of dialog.querySelectorAll('[data-restore-list], [data-purge-list]')) {
        const control = /** @type {HTMLButtonElement} */ (node);
        const act = async (/** @type {string} */ id, /** @type {string} */ name) => {
          control.disabled = true;
          try {
            if (control.dataset.restoreList) await shared.restoreCategoryList(category.sharedCategoryId, id);
            else await shared.purgeCategoryList(category.sharedCategoryId, id);
            lists = (lists ?? []).filter(each => each.id !== id);
            if (here()) draw();
            confirmChange(control.dataset.restoreList ? p.categoryRestored(name) : p.categoryPurged(name));
          } catch (failure) {
            if (here()) draw(sharingError(failure));
          }
        };
        control.onclick = () => {
          const id = control.dataset.restoreList ?? control.dataset.purgeList;
          if (!id) return;
          const name = (lists ?? []).find(each => each.id === id)?.name ?? '';
          if (control.dataset.restoreList) return void act(id, name);
          confirmOver(dialog, {
            id: 'category-purge',
            title: p.deleteForeverTitle(name),
            confirmLabel: t.deleteForever,
            opener: control,
            body: p.categoryPurgeBody(category.name),
            onConfirm: () => void act(id, name),
          });
        };
      }
    };

    draw();
    void shared.deletedCategoryLists(category.sharedCategoryId)
      .then((/** @type {any[]} */ found) => { lists = found; }, () => { lists = []; })
      .then(() => { if (here()) draw(); });
  }

  /**
   * @param {string} listId
   * @param {HTMLElement | null} [trigger]
   */
  function showShare(listId, trigger = null) {
    const category = current();
    const find = () => store.state.categories.flatMap((/** @type {any} */ each) => each.lists)
      .find((/** @type {any} */ item) => item.id === listId);
    const list = category?.lists.find((/** @type {any} */ each) => each.id === listId);
    if (!list || !shared || list.unavailable) return;
    const returnTo = store.menu?.trigger || trigger;
    let sharedId = list.sharedId ?? null;
    const owner = () => !sharedId || find()?.shared?.owner === getAccount().id || !find()?.shared;
    let ownerName = '';

    showShareEntity({
      entityKey: `share-list:${listId}`,
      returnTo,
      idPrefix: 'list',
      getSharedId: () => sharedId,
      isOwner: owner,
      getName: () => (find() ?? list).name,
      render(state) {
        const shown = find() ?? list;
        return shareDialogHTML({
          list: shown,
          ...state,
          from: p.person(ownerName, shown.shared?.email),
          handedOver: Boolean(shown.shared?.handedOver),
        });
      },
      async loadMembers() {
        if (!sharedId || !owner()) return { loaded: false };
        try { return { loaded: true, people: await shared.people(sharedId) }; }
        catch { return { loaded: true, people: [] }; }
      },
      alreadyMessage: (person, email) => p.shareAlready(p.person(person?.name, email), person?.state ?? 'accepted'),
      async inviteMember(address) {
        if (sharedId && !shared.pins(sharedId)) sharedId = null;
        let answer;
        if (sharedId) answer = await shared.invite(sharedId, address);
        else sharedId = await shared.share(listId, { email: address });
        const fetchedPeople = await shared.people(sharedId).catch(() => null);
        return { answer, fetchedPeople, reloadIfNull: false };
      },
      invitedMessage: person => person?.state !== 'pending' ? t.shareInvited : person.emailed ? t.shareInvitedEmailed : t.shareInvitedPending,
      removeConfirmBody: (person, name) => person.state === 'pending' || person.state === 'invited'
        ? p.shareCancelScope(p.person(person.name, person.email), name)
        : person.state === 'missing'
          ? p.shareRemoveDeclinedScope(p.person(person.name, person.email), name)
          : p.shareRemoveScope(p.person(person.name, person.email), name),
      stopConfirmBody: name => p.shareStopSharingListScope(name),
      onLeave: () => confirmLeaveList(listId),
      async runRemove(person) {
        if (sharedId && !shared.pins(sharedId)) {
          sharedId = null;
          return { own: true, message: t.shareRemovedLast };
        }
        const done = await shared.remove(sharedId, person.id);
        const own = done && !shared.pins(sharedId);
        if (own) sharedId = null;
        return { own, message: own ? t.shareRemovedLast : done ? t.shareRemoved : t.shareRemoveWaits };
      },
      async runStop(snapshot) {
        let own = false;
        for (const person of snapshot) {
          if (!sharedId) break;
          if (person.state === 'removing') continue;
          const done = await shared.remove(sharedId, person.id);
          if (done && !shared.pins(sharedId)) {
            sharedId = null;
            own = true;
            break;
          }
        }
        return { own, message: own ? t.shareRemovedLast : t.shareRemoved };
      },
      afterStart(here) {
        const sharer = find()?.shared;
        if (sharedId && !owner() && sharer) {
          void shared.names(sharedId).then((/** @type {Map<string, string>} */ called) => {
            ownerName = called.get(sharer.owner) ?? '';
            if (!here() || !ownerName) return;
            const line = dialog.querySelector('#share-from');
            if (line) line.textContent = p.sharedFrom(p.person(ownerName, sharer.email), Boolean(find()?.shared?.handedOver ?? sharer.handedOver));
          }).catch(() => {});
        }
      },
    });
  }

  /**
   * @param {any} list
   * @param {string} sharedId
   * @param {any} returnTo
   */
  function confirmDeleteForEveryone(list, sharedId, returnTo) {
    const entityKey = `delete-for-everyone:${list.id}`;
    openEntityDialog(entityKey, shareDeleteHTML(list), returnTo);
    const confirm = /** @type {HTMLButtonElement | null} */ (dialog.querySelector('#confirm-share-delete'));
    if (!confirm) return;
    confirm.onclick = async () => {
      if (confirm.disabled) return;
      confirm.disabled = true;
      try {
        const message = await shared.deleteForEveryone(sharedId) ? t.sharedDeletedKept : t.sharedDeleted;
        store.sharedBehind = true;
        takeSharedLists();
        if (isEntityDialogOpen(entityKey)) closeDialog(true);
        renderApp();
        confirmChange(message);
      } catch (error) {
        if (!isEntityDialogOpen(entityKey)) return;
        confirm.disabled = false;
        const alert = /** @type {HTMLElement | null} */ (dialog.querySelector('[role="alert"]'));
        if (alert) {
          alert.hidden = false;
          alert.textContent = sharingError(error);
        }
      }
    };
  }

  /**
   * @param {any} list
   * @param {any} [returnTo]
   */
  function confirmDeleteOwnedList(list, returnTo = store.menu?.trigger) {
    const { sharedId } = list;
    /** @type {any[] | undefined} */
    let heirs;
    /** @type {any} */
    let request = null;
    const entityKey = `delete-owned-list:${list.id}`;
    const here = () => isEntityDialogOpen(entityKey);
    const fail = (/** @type {any} */ error) => {
      const alert = /** @type {HTMLElement | null} */ (dialog.querySelector('[role="alert"]'));
      if (alert) {
        alert.hidden = false;
        alert.textContent = sharingError(error);
      }
    };

    function draw(error = '') {
      openEntityDialog(entityKey, listDeleteOwnedHTML(list, { heirs, request, error }), returnTo);
      const everyone = /** @type {HTMLButtonElement | null} */ (dialog.querySelector('#list-delete-everyone'));
      if (everyone) everyone.onclick = () => confirmDeleteForEveryone(list, sharedId, returnTo);
      const confirm = /** @type {HTMLButtonElement | null} */ (dialog.querySelector('#confirm-list-hand-over'));
      if (confirm) confirm.onclick = async () => {
        if (confirm.disabled) return;
        const picked = /** @type {HTMLInputElement | null} */ (dialog.querySelector('input[name="list-heir"]:checked'))?.value;
        const to = heirs?.find(each => each.id === picked);
        if (!to) return;
        confirm.disabled = true;
        try {
          await shared.askToTakeOver(sharedId, to.id);
          const message = p.listHandOverAsked(p.person(to.name, to.email));
          if (here()) closeDialog(true);
          confirmChange(message);
        } catch (err) {
          if (!here()) return;
          const failure = /** @type {any} */ (err);
          if (['heir-changed', 'no-heir'].includes(failure?.code)) return void load(sharingError(failure));
          confirm.disabled = false;
          fail(failure);
        }
      };
      const cancel = /** @type {HTMLButtonElement | null} */ (dialog.querySelector('#list-hand-over-cancel'));
      if (cancel) cancel.onclick = async () => {
        if (cancel.disabled) return;
        cancel.disabled = true;
        try {
          await shared.withdrawHandover(sharedId);
          if (!here()) return;
          request = null;
          confirmChange(t.listHandOverWithdrawn);
          void load();
        } catch (err) {
          if (!here()) return;
          cancel.disabled = false;
          fail(err);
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

  /**
   * @param {string} listId
   * @param {any} [returnTo]
   */
  function confirmLeaveList(listId, returnTo = store.menu?.trigger) {
    const list = store.state.categories.flatMap((/** @type {any} */ category) => category.lists)
      .find((/** @type {any} */ each) => each.id === listId);
    if (!list?.sharedId || !shared) return;
    if (list.shared?.owner === getAccount().id) return confirmDeleteOwnedList(list, returnTo);
    const entityKey = `leave-list:${listId}`;
    openEntityDialog(entityKey, listLeaveHTML(list), returnTo);
    const confirm = /** @type {HTMLButtonElement | null} */ (dialog.querySelector('#confirm-list-leave'));
    if (!confirm) return;
    let dropUnsent = false;
    confirm.onclick = async () => {
      if (confirm.disabled) return;
      confirm.disabled = true;
      try {
        await shared.leave(list.sharedId, { dropUnsent });
        store.sharedBehind = true;
        takeSharedLists();
        if (isEntityDialogOpen(entityKey)) closeDialog(true);
        renderApp();
        confirmChange(t.sharedLeft);
      } catch (error) {
        if (!isEntityDialogOpen(entityKey)) return;
        confirm.disabled = false;
        if (/** @type {any} */ (error)?.code === 'unsent-stuck') dropUnsent = true;
        const alert = /** @type {HTMLElement | null} */ (dialog.querySelector('[role="alert"]'));
        if (alert) {
          alert.hidden = false;
          alert.textContent = sharingError(error);
        }
      }
    };
  }

  /**
   * @param {string} categoryId
   * @param {any} returnTo
   * @param {(message?: string) => void} remove
   */
  function confirmDeleteSharedCategory(categoryId, returnTo, remove) {
    const board = () => { takeSharedLists(); return store.state; };
    const category = () => board().categories.find((/** @type {any} */ each) => each.id === categoryId);
    const entries = () => sharedListChoices(board(), categoryId, getAccount().id);
    const act = (/** @type {any} */ action) => dispatch(action, { render: false });
    /** @type {Map<string, any>} */
    const heirs = new Map();
    const dropUnsent = new Set();
    const stuck = (/** @type {any} */ failed) => { if (failed?.error?.code === 'unsent-stuck') dropUnsent.add(failed.list.sharedId); };
    const loadHeir = (/** @type {string} */ sharedId, /** @type {() => void} */ then) => {
      if (heirs.has(sharedId)) return;
      heirs.set(sharedId, undefined);
      void shared.heir(sharedId)
        .then((/** @type {any} */ heir) => heirs.set(sharedId, heir), () => heirs.set(sharedId, { failed: true }))
        .then(then);
    };
    const failureMessage = (/** @type {any} */ failed, /** @type {Record<string, any>} */ currentPicks) => failed.error?.code === 'category-full'
      ? p.categoryDeleteNoRoom(board().categories.find((/** @type {any} */ each) => each.id === currentPicks[failed.list.id]?.to)?.name ?? '')
      : sharingError(failed.error);
    const start = category();
    if (!start) return;
    if (start.lists.length === 1) return confirmDeleteOnlySharedList();

    /** @type {Record<string, any>} */
    const picks = {};
    for (const { list, initial, targets } of entries()) {
      if (initial) picks[list.id] = initial === 'move' ? { choice: 'move', to: targets[0].id } : { choice: initial };
    }
    /** @type {{ listId: string, message: string } | null} */
    let failure = null;
    let error = '';
    let busy = false;
    const entityKey = `delete-shared-category:${categoryId}`;
    const here = () => isEntityDialogOpen(entityKey);

    function draw() {
      const now = category();
      if (!now) return void (here() && closeDialog(true));
      const own = now.lists.filter((/** @type {any} */ list) => !isSharedList(list));
      const scroll = here() ? (dialog.querySelector('.compact-dialog-body')?.scrollTop ?? 0) : 0;
      openEntityDialog(entityKey, categoryDeleteSharedHTML({
        category: now,
        entries: entries(),
        picks,
        heirs,
        own: { lists: own.length, items: itemCounts(own) },
        failure,
        error,
      }), returnTo);
      const body = dialog.querySelector('.compact-dialog-body');
      if (body) body.scrollTop = scroll;
      const form = /** @type {HTMLFormElement | null} */ (dialog.querySelector('form'));
      if (form) {
        form.onchange = ({ target }) => {
          if (!(target instanceof Element)) return;
          const field = /** @type {HTMLElement | null} */ (target.closest('.category-shared'));
          if (!field || !field.dataset.list) return;
          const to = /** @type {HTMLSelectElement | null} */ (field.querySelector('select'));
          const moveRadio = /** @type {HTMLInputElement | null} */ (field.querySelector('input[value="move"]'));
          if (target === to && moveRadio) moveRadio.checked = true;
          const choice = /** @type {HTMLInputElement | null} */ (field.querySelector('input[type="radio"]:checked'))?.value;
          if (choice) picks[field.dataset.list] = choice === 'move' && to ? { choice, to: to.value } : { choice };
        };
        form.onsubmit = event => { event.preventDefault(); void confirm(); };
      }
      for (const entry of entries()) {
        if (entry.choices.includes('hand-over')) loadHeir(entry.list.sharedId, () => showHeir(entry));
      }
    }

    /** @param {any} entry */
    function showHeir({ list, initial, targets }) {
      const heir = heirs.get(list.sharedId);
      const input = here()
        ? /** @type {HTMLInputElement | null} */ (dialog.querySelector(`.category-shared[data-list="${CSS.escape(list.id)}"] input[value="hand-over"]`))
        : null;
      if (!input) return;
      const able = Boolean(heir) && !heir.failed;
      input.disabled = !able;
      const small = input.closest('label')?.querySelector('small');
      if (small) small.textContent = categoryHandOverScope(heir?.failed ? undefined : heir, heir?.failed, targets[0]);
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
      const unanswered = now.find((/** @type {import('./sharing.js').SharedListChoiceEntry} */ { list }) => {
        const pick = picks[list.id];
        if (pick?.choice !== 'hand-over') return !pick;
        const heir = list.sharedId ? heirs.get(list.sharedId) : undefined;
        return !heir || heir.failed;
      });
      failure = null;
      error = '';
      if (unanswered) {
        error = t.categoryDeleteChoose;
        return draw();
      }
      for (const { list, targets } of now) {
        if (picks[list.id].choice === 'hand-over') Object.assign(picks[list.id], { heir: heirs.get(list.sharedId).id, to: targets[0].id });
      }
      const full = moveWithoutRoom(board(), categoryId, picks);
      if (full) {
        const matching = now.find((/** @type {import('./sharing.js').SharedListChoiceEntry} */ each) => ['move', 'hand-over'].includes(picks[each.list.id].choice) && picks[each.list.id].to === full.to);
        if (matching) {
          failure = { listId: matching.list.id, message: p.categoryDeleteNoRoom(full.category?.name ?? '') };
          error = `${p.categoryDeleteFailed(matching.list.name, 'move')} ${t.categoryDeleteStillHere}`;
        }
        return draw();
      }
      busy = true;
      const confirmBtn = /** @type {HTMLButtonElement | null} */ (dialog.querySelector('#confirm-delete'));
      if (confirmBtn) confirmBtn.disabled = true;
      const name = category()?.name ?? '';
      const result = await clearSharedLists({ board, act, shared, categoryId, picks, dropUnsent });
      stuck(result.failed);
      busy = false;
      if (result.ready) return remove(p.deletedCategoryShared(name));
      if (result.failed) {
        const { list, choice, error: problem } = result.failed;
        if (['heir-changed', 'no-heir'].includes(problem?.code)) heirs.delete(list.sharedId);
        failure = { listId: list.id, message: failureMessage(result.failed, picks) };
        error = `${p.categoryDeleteFailed(list.name, choice)} ${t.categoryDeleteStillHere}`;
        announce(error);
      } else error = t.categoryDeleteChoose;
      if (here()) draw();
    }

    draw();

    function confirmDeleteOnlySharedList() {
      const entry = entries()[0];
      if (!entry) return;
      const { list } = entry;
      const onlyKey = `delete-only-shared-category:${categoryId}:${list.id}`;
      const ours = () => isEntityDialogOpen(onlyKey);

      function drawOnly(problem = '') {
        const now = category();
        if (!now) return void (ours() && closeDialog(true));
        const known = heirs.get(list.sharedId);
        openEntityDialog(onlyKey, categoryDeleteOnlyHTML({
          category: now,
          entry,
          heir: known?.failed ? undefined : known,
          failed: Boolean(known?.failed),
          error: problem,
        }), returnTo);
        for (const node of dialog.querySelectorAll('[data-category-choice]')) {
          const choice = /** @type {HTMLButtonElement} */ (node);
          choice.onclick = () => choice.dataset.categoryChoice === 'everyone' ? confirmForEveryone()
            : void run(choice, choice.dataset.categoryChoice === 'move' ? { choice: 'move', to: entry.targets[0].id }
              : choice.dataset.categoryChoice === 'leave' ? { choice: 'leave' }
              : { choice: 'hand-over', to: entry.targets[0].id, heir: heirs.get(list.sharedId).id });
        }
      }

      /**
       * @param {HTMLButtonElement} control
       * @param {any} pick
       * @param {(problem: string) => void} [onFailure]
       */
      async function run(control, pick, onFailure = drawOnly) {
        if (control.disabled) return;
        control.disabled = true;
        const name = category()?.name ?? '';
        const result = await clearSharedLists({ board, act, shared, categoryId, picks: { [list.id]: pick }, dropUnsent });
        stuck(result.failed);
        if (result.ready) return remove(p.deletedCategoryShared(name));
        control.disabled = false;
        const problem = result.failed
          ? `${p.categoryDeleteFailed(list.name, pick.choice)} ${failureMessage(result.failed, { [list.id]: pick })}`
          : t.categoryDeleteChoose;
        if (['heir-changed', 'no-heir'].includes(result.failed?.error?.code)) {
          heirs.delete(list.sharedId);
          loadHeir(list.sharedId, () => { if (ours()) drawOnly(problem); });
          return;
        }
        onFailure(problem);
      }

      function confirmForEveryone() {
        const forAllKey = `delete-for-everyone:${list.id}`;
        openEntityDialog(forAllKey, shareDeleteHTML(list), returnTo);
        const control = /** @type {HTMLButtonElement | null} */ (dialog.querySelector('#confirm-share-delete'));
        if (!control) return;
        control.onclick = () => void run(control, { choice: 'everyone' }, problem => {
          if (!isEntityDialogOpen(forAllKey)) return;
          const alert = /** @type {HTMLElement | null} */ (dialog.querySelector('[role="alert"]'));
          if (alert) {
            alert.hidden = false;
            alert.textContent = problem;
          }
        });
      }

      drawOnly();
      if (entry.choices.includes('hand-over')) {
        loadHeir(list.sharedId, () => { if (ours()) drawOnly(); });
      }
    }
  }

  /**
   * @param {any[]} lists
   * @param {any} source
   * @param {any} destination
   * @param {number} [index]
   */
  function moveAcrossSharedCategory(lists, source, destination, index) {
    const into = isSharedCategory(destination);
    if (into && !isSharedCategory(source) && !lists.some(isSharedList)) {
      let at = Math.min(index ?? destination.lists.length, destination.lists.length);
      for (const list of lists) {
        dispatch(
          { type: 'list.move', listId: list.id, categoryId: source.id, toCategoryId: destination.id, index: at++ },
          { render: false, recordHistory: false },
        );
      }
      renderApp();
      const message = lists.length === 1
        ? p.movedIntoSharedCategory(lists[0].name, destination.name)
        : p.movedIntoSharedCategory('', destination.name, lists.length);
      toasts.show({ message, wrap: true, timed: true });
      announce(message);
      return;
    }
    void (async () => {
      let at = index;
      for (const list of lists) {
        const outOf = isSharedCategory(source);
        try {
          if (outOf) await shared.moveOutOfCategory(source.sharedCategoryId, list.sharedId, destination.id, at);
          else if (isSharedList(list)) await shared.moveIntoCategory(list.sharedId, destination.sharedCategoryId, at);
          else if (!dispatch({
            type: 'list.move',
            listId: list.id,
            categoryId: source.id,
            toCategoryId: destination.id,
            index: at ?? store.state.categories.find((/** @type {any} */ cat) => cat.id === destination.id)?.lists.length ?? 0,
          }, { render: false, recordHistory: false })) break;
          if (at !== undefined) at++;
        } catch (error) {
          showActionError(sharingError(error));
          break;
        }
        store.sharedBehind = true;
        takeSharedLists();
        renderApp();
        const message = !outOf ? p.movedIntoSharedCategory(list.name, destination.name)
          : into ? p.movedBetweenSharedCategories(list.name, source.name, destination.name)
          : p.movedOutOfSharedCategory(list.name, source.name);
        toasts.show({ message, wrap: true, timed: true });
        announce(message);
      }
    })();
  }

  /**
   * @param {string[]} listIds
   * @param {any} source
   * @param {any} destination
   * @param {number} [index]
   */
  function sharedCategoryMove(listIds, source, destination, index = undefined) {
    if (!shared || source.id === destination.id || (!isSharedCategory(source) && !isSharedCategory(destination))) return false;
    clearPendingListBatch();
    const lists = listIds.map(id => source.lists.find((/** @type {any} */ list) => list.id === id)).filter(Boolean);
    if (!lists.length) return true;
    const into = isSharedCategory(destination);
    const outOf = isSharedCategory(source);
    const alone = into && !outOf ? lists.filter(isSharedList) : [];
    const theirs = alone.find(list => list.shared.owner !== getAccount().id);
    if (theirs) {
      showActionError(p.sharedListNotYours(theirs.name, destination.name));
      return true;
    }
    const names = lists.map(list => list.name);
    const returnTo = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    const ask = (/** @type {{ people: string[], sure: boolean } | undefined} */ leftOut) => confirmAction({
      id: 'shared-category-move',
      returnTo,
      danger: outOf || Boolean(leftOut?.people.length),
      title: into && outOf ? p.moveBetweenSharedCategoriesTitle(names, source.name, destination.name)
        : into ? p.moveIntoSharedCategoryTitle(names, destination.name) : p.moveOutOfSharedCategoryTitle(names, source.name),
      body: into && outOf ? p.moveBetweenSharedCategoriesBody(lists.length, source.name, destination.name)
        : leftOut ? p.moveOwnSharedBody(lists.length, destination.name, leftOut.people, leftOut.sure)
        : into ? p.moveIntoSharedCategoryBody(lists.length, destination.name)
        : p.moveOutOfSharedCategoryBody(lists.length, source.name, destination.name),
      confirmLabel: into ? t.moveAndShare : t.moveOut,
      onConfirm() {
        const { state } = store;
        const from = state.categories.find((/** @type {any} */ cat) => cat.id === source.id);
        const to = state.categories.find((/** @type {any} */ cat) => cat.id === destination.id);
        const still = from && to ? lists.map(list => from.lists.find((/** @type {any} */ each) => each.id === list.id)).filter(Boolean) : [];
        if (still.length) moveAcrossSharedCategory(still, from, to, index);
      },
    });
    if (!alone.length) {
      ask(undefined);
      return true;
    }
    void (async () => {
      try {
        const found = await Promise.all(alone.map(list => shared.leftOut(list.sharedId, destination.sharedCategoryId)));
        if (dialog.open) return;
        const people = new Map(found.flatMap(each => each.people).map((/** @type {any} */ person) => [person.id, p.person(person.name, person.email)]));
        ask({ people: [...people.values()], sure: found.every(each => each.sure) });
      } catch (error) {
        showActionError(sharingError(error));
      }
    })();
    return true;
  }

  /**
   * @param {string | undefined} action
   * @param {string | undefined} id
   * @param {HTMLElement} target
   * @param {() => void} closeMenu
   */
  function handleAction(action, id, target, closeMenu) {
    switch (action) {
      case 'list.share': if (id) showShare(id, target); return true;
      case 'category.share': {
        const trigger = store.menu?.trigger || target;
        closeMenu();
        showShareCategory(id || store.state.selectedId, trigger);
        return true;
      }
      case 'category.deleted-lists':
        closeMenu();
        if (id) showCategoryDeleted(id);
        return true;
      case 'list.leave': if (id) confirmLeaveList(id, store.menu?.trigger || target); return true;
      default: return false;
    }
  }

  return {
    handleAction,
    showShareCategory,
    confirmLeaveCategory,
    showCategoryDeleted,
    showShare,
    confirmDeleteOwnedList,
    confirmLeaveList,
    confirmDeleteSharedCategory,
    sharedCategoryMove,
  };
}
