// Category and list mutations: reorder/move, batch list drop, archive/unarchive, add, inline title rename,
// delete, and delete-completed operations.
import {
  CATEGORY_NAME_LIMIT, LIST_NAME_LIMIT, WorkspaceLimitError, hasListTitleText, inSharedCategory,
  isArchivedCategory, isArchivedList, isSharedCategory, isSharedList, itemCounts, listTabLabel, transition, uid,
} from './core.js';
import { copy as t, phrases as p } from './text.js';
import { categoryIcon } from './category-icons.js';
import { watchInlineEdit } from './inline-edit.js';
import { focusQuietly } from './focus.js';
import { animateListReturn, prepareListFlight } from './drag.js';
import { blinkCategory } from './category-carry.js';
import { playSound } from './sounds.js';
import { reduce } from './board-motion.js';
import { ease } from './motion.js';

export const ARCHIVED_ARRIVAL_KEY = '__archived__';

export function createCategoryAndListOps(deps) {
  const {
    doc = document, app, dialog, categoryManager, narrow, store, undoHistory, toasts, selection,
    dispatch, showActionError, showLimitError, closeMenu, getShared, getBoardNavigation, getDragController,
    getCategoryManager, getSettingsController, getSharedCategoryMove, getConfirmLeaveCategory,
    getConfirmDeleteSharedCategory, getConfirmLeaveList, getTakeSharedLists, getClearEditedField,
    behindOtherTab, takeOtherTabWorkspace, renderApp, selectCategory, focusCategory,
    listTab, showList, trackListArrival, compactCategories, listMenuSelector, announce, pulse,
  } = deps;

  let settleListReturn = null;

  // ---- Category & list moves and batch list drops ----

  function moveCategory(categoryId, index, { render = true } = {}) {
    const { categories } = store.state;
    const from = categories.findIndex(c => c.id === categoryId);
    if (from < 0 || isArchivedCategory(categories[from])) return;
    const others = categories.filter(cat => cat.id !== categoryId);
    const shown = others.filter(cat => !isArchivedCategory(cat));
    const anchor = shown[index];
    const to = anchor ? others.indexOf(anchor) : others.indexOf(shown.at(-1)) + 1;
    if (to === from) return;
    const { name } = categories[from];
    dispatch({ type: 'category.move', categoryId, index: to }, { render, message: p.position(name, index, shown.length + 1) });
  }

  function moveList(listId, index, { render = false } = {}) {
    const cat = store.current();
    const lists = cat?.lists ?? [];
    const from = lists.findIndex(list => list.id === listId);
    if (from < 0 || (!isArchivedCategory(cat) && isArchivedList(lists[from]))) return false;
    const others = lists.filter(list => list.id !== listId);
    const visible = isArchivedCategory(cat) ? others : others.filter(list => !isArchivedList(list));
    const anchor = visible[index];
    const to = anchor ? others.indexOf(anchor) : (visible.length ? others.indexOf(visible.at(-1)) + 1 : 0);
    if (from === to) return true;
    const pendingBatch = selection.getPendingListBatch();
    const run = () => dispatch({ type: 'list.move', listId, index: to }, {
      render,
      message: p.position(lists[from].name, index, visible.length + 1),
    });
    const moved = pendingBatch?.primaryId === listId ? undoHistory.batch('Move lists', run) : run();
    if (moved && pendingBatch?.primaryId === listId) pendingBatch.historyToken = undoHistory.lastToken();
    return moved;
  }

  function moveListToCategory(listId, toCategoryId, arrival, batch = [], fromCategoryId = store.state.selectedId) {
    const sourceOf = () => store.state.categories.find(cat => cat.id === fromCategoryId);
    const source = sourceOf();
    const destination = store.state.categories.find(cat => cat.id === toCategoryId);
    const index = source?.lists.findIndex(list => list.id === listId) ?? -1;
    if (!destination || source?.id === destination.id || index < 0) return;
    const pendingListBatch = selection.getPendingListBatch();
    const orderedIds = batch.length ? pendingListBatch?.primaryId === listId ? pendingListBatch.order : [listId, ...batch] : [listId];
    if (getSharedCategoryMove()(orderedIds, source, destination)) return;
    selection.clearPendingListBatch();
    const firstMovedName = source.lists[index].name;
    const moves = [];
    const moveToast = { message: '', undoAction: 'list.undo-move', listMove: null };
    const moved = undoHistory.batch('Move lists', () => {
      for (const id of orderedIds.slice(0, -1)) {
        const from = sourceOf().lists.findIndex(list => list.id === id);
        const length = store.state.categories.find(cat => cat.id === toCategoryId)?.lists.length ?? 0;
        if (from < 0 || !dispatch({ type: 'list.move', listId: id, categoryId: source.id, toCategoryId, index: length },
          { render: false })) continue;
        moves.push({ listId: id, categoryId: destination.id, toCategoryId: source.id, index: from });
      }
      const lastId = orderedIds.at(-1);
      const lastIndex = sourceOf().lists.findIndex(list => list.id === lastId);
      if (lastIndex >= 0) moves.push({ listId: lastId, categoryId: destination.id, toCategoryId: source.id, index: lastIndex });
      const message = moves.length > 1 ? `${moves.length} lists moved to “${destination.name}”.`
        : p.listMoved(firstMovedName, destination.name);
      moveToast.message = message;
      moveToast.listMove = moves.find(move => move.listId === listId) ?? moves[0];
      if (moves.length > 1) moveToast.listMoves = moves;
      return lastIndex >= 0 && dispatch({
        type: 'list.move', listId: lastId, categoryId: source.id, toCategoryId,
        index: store.state.categories.find(cat => cat.id === toCategoryId)?.lists.length ?? 0,
      }, {
        message: `${message} Undo is available.`,
        banner: moveToast,
        arrival,
        afterRender: () => app.querySelector('#board')?.focus({ preventScroll: true }),
      });
    });
    if (!moved) {
      if (orderedIds.length > 1) renderApp();
      return;
    }
    moveToast.historyToken = undoHistory.lastToken();
    trackListArrival(arrival, toCategoryId);
  }

  function carryListToCategory(categoryId, carried) {
    carried.categoryId ??= store.state.selectedId;
    let resumed = false;
    selectCategory(categoryId, () => { resumed = getDragController()?.resumeList(carried) ?? false; });
    if (resumed) blinkCategory(categoryId);
    return resumed;
  }

  function dropListFromCategory(carried, index) {
    const sourceOf = () => store.state.categories.find(cat => cat.id === carried.categoryId);
    const target = store.current();
    if (!sourceOf() || !target || carried.categoryId === target.id) return null;
    const pendingListBatch = selection.getPendingListBatch();
    const ids = (pendingListBatch?.primaryId === carried.listId ? pendingListBatch.order : [carried.listId, ...(carried.batch ?? [])])
      .filter(id => sourceOf().lists.some(list => list.id === id));
    if (getSharedCategoryMove()(ids, sourceOf(), target, index)) return null;
    selection.clearPendingListBatch();
    if (!ids.length) return null;
    const names = new Map(sourceOf().lists.map(list => [list.id, list.name]));
    const moves = ids.map(listId => ({
      listId, categoryId: target.id, toCategoryId: carried.categoryId,
      index: sourceOf().lists.findIndex(list => list.id === listId),
    }));
    ids.forEach((_listId, i) => {
      moves[i].index -= ids.slice(0, i).filter(id => sourceOf().lists.findIndex(list => list.id === id) < moves[i].index).length;
    });
    const message = ids.length > 1 ? `${ids.length} lists moved to “${target.name}”.` : p.listMoved(names.get(ids[0]), target.name);
    const banner = {
      message, undoAction: 'list.undo-move', listMove: moves.find(move => move.listId === carried.listId) ?? moves[0],
      ...(ids.length > 1 && { listMoves: moves }),
    };
    const visible = isArchivedCategory(target) ? target.lists : target.lists.filter(list => !isArchivedList(list));
    const anchor = visible[index];
    let at = anchor ? target.lists.indexOf(anchor) : (visible.length ? target.lists.indexOf(visible.at(-1)) + 1 : 0);
    let movedCount = 0;
    undoHistory.batch('Move lists', () => {
      for (const [i, listId] of ids.entries()) {
        const last = i === ids.length - 1;
        const moved = dispatch({ type: 'list.move', listId, categoryId: carried.categoryId, toCategoryId: target.id, index: at },
          last ? { message: `${message} Undo is available.`, banner } : { render: false });
        if (moved) { at++; movedCount++; }
        else if (last) renderApp();
      }
    });
    if (movedCount) banner.historyToken = undoHistory.lastToken();
    const element = id => app.querySelector(`#board > [data-list="${CSS.escape(id)}"]`);
    const primary = element(carried.listId);
    const others = ids.filter(id => id !== carried.listId);
    return primary ? { element: primary, batch: others.map(element) } : null;
  }

  function dropListBatch(primaryId) {
    const batch = selection.takePendingListBatch();
    if (!batch || batch.primaryId !== primaryId) return;
    const index = batch.order.indexOf(primaryId);
    const placeBeside = (listId, anchorId, before) => {
      const lists = store.current()?.lists ?? [];
      const list = lists.find(entry => entry.id === listId);
      const rest = lists.filter(peer => peer !== list);
      const at = rest.findIndex(peer => peer.id === anchorId);
      if (!list || at < 0) return false;
      return dispatch({ type: 'list.move', listId, index: before ? at : at + 1 }, { render: false });
    };
    undoHistory.extendLastBatch(batch.historyToken, 'Move lists', () => {
      let anchor = primaryId;
      for (const listId of batch.order.slice(index + 1)) {
        if (placeBeside(listId, anchor, false)) anchor = listId;
      }
      for (const listId of batch.order.slice(0, index)) placeBeside(listId, primaryId, true);
    });
    const listsOnBoard = () => [...app.querySelectorAll('#board > .list')];
    const before = !reduce.matches && new Map(listsOnBoard().filter(list => list.getClientRects().length)
      .map(list => [list.dataset.list, list.getBoundingClientRect()]));
    renderApp();
    announce(`${batch.order.length} lists moved.`);
    if (!before) return;
    const board = app.querySelector('#board');
    const travelled = new Set(batch.order.filter(id => id !== primaryId));
    const timing = { duration: 380, easing: 'cubic-bezier(.3,0,.2,1)' };
    const landing = before.get(primaryId);
    const animations = listsOnBoard().flatMap(list => {
      const rect = list.getBoundingClientRect();
      const old = travelled.has(list.dataset.list) ? landing : before.get(list.dataset.list);
      if (!old || (old.left === rect.left && old.top === rect.top && !travelled.has(list.dataset.list))) return [];
      const from = {
        transform: `translate(${old.left - rect.left}px, ${old.top - rect.top}px)`,
        ...(travelled.has(list.dataset.list) && { opacity: 0 }),
      };
      return [list.animate([from, { transform: 'none', opacity: 1 }], timing)];
    });
    if (!animations.length || !board) return;
    board.classList.add('list-layout-moving');
    void Promise.allSettled(animations.map(animation => animation.finished))
      .then(() => board.classList.remove('list-layout-moving'));
  }

  function undoListMove(banner) {
    const move = banner?.listMove;
    if (!move) return;
    const { state } = store;
    const source = state.categories.find(cat => cat.id === move.categoryId);
    const destination = state.categories.find(cat => cat.id === move.toCategoryId);
    const list = source?.lists.find(entry => entry.id === move.listId);
    const latest = toasts.findUndo(entry => entry.listMove?.listId === move.listId);
    if (latest !== banner) return showActionError(t.undoLatestListMove);
    if (!destination) return showActionError(t.undoListMoveMissingCategory);
    if (!list) return showActionError(t.undoListMoveMissingList);
    const moves = banner.listMoves ?? [move];
    const stayingInCategory = state.selectedId === destination.id;
    const showRestoredList = () => {
      const board = app.querySelector('#board');
      const focus = categoryManager.open ? getCategoryManager().managerCloseButton() : board;
      focus?.focus({ preventScroll: true });
      const restoredEl = board?.querySelector(`[data-list="${CSS.escape(list.id)}"]`);
      if (!restoredEl) return;
      showList(list.id);
      restoredEl.scrollIntoView({ block: 'start', inline: 'nearest', behavior: 'instant' });
      if (categoryManager.open) return;
      const handle = restoredEl.querySelector('[data-drag]');
      const tab = stayingInCategory && !compactCategories() && app.querySelector(`#category-tab-${CSS.escape(source.id)}`);
      if (reduce.matches || !tab) return handle?.focus({ preventScroll: true });
      return new Promise(resolve => {
        settleListReturn = animateListReturn(restoredEl, tab, () => {
          settleListReturn = null;
          if (doc.activeElement === board) handle?.focus({ preventScroll: true });
          resolve();
        });
      });
    };
    const restored = undoHistory.withoutRecording(() => {
      for (const earlier of moves.slice(1).reverse()) {
        dispatch({ type: 'list.move', ...earlier }, { render: false, recordHistory: false });
      }
      return dispatch({ type: 'list.move', ...moves[0], selectDestination: true }, {
        dismissBanner: banner,
        afterRender: showRestoredList,
        recordHistory: false,
      });
    });
    if (restored) {
      undoHistory.reconcileToastUndo(banner.historyToken);
      pulse('confirm');
      playSound('undo');
    }
  }

  // ---- Category & list archive / unarchive ----

  function archiveCategory(id) {
    const { state } = store;
    const cat = state.categories.find(c => c.id === id);
    if (!cat || isArchivedCategory(cat)) return;
    closeMenu(false);
    const reminders = cat.lists.reduce((n, list) => n + list.tasks.filter(task => !task.done && task.reminder).length, 0);
    const message = p.archived(cat.name, reminders);
    const archivedListIds = cat.lists.filter(isArchivedList).map(list => list.id);
    const banner = {
      message, undoAction: 'category.undo-archive', archiveUndo: { categoryId: id, selected: state.selectedId === id, archivedListIds }, wrap: true,
      inCategoryManager: categoryManager.open,
    };
    if (!dispatch({ type: 'category.archive', categoryId: id }, { message, banner })) return;
    pulse();
    if (categoryManager.open) getCategoryManager().renderCategoryManager(id, 'category.unarchive');
    else focusCategory();
  }

  function unarchiveCategory(id, { select = false, banner: undoing, recordHistory = true } = {}) {
    const cat = store.state.categories.find(c => c.id === id);
    if (!cat || !isArchivedCategory(cat)) {
      if (undoing) toasts.dismiss(undoing);
      return false;
    }
    const message = p.unarchived(cat.name);
    if (!dispatch({ type: 'category.unarchive', categoryId: id }, { message, dismissBanner: undoing, recordHistory })) return false;
    if (select) selectCategory(id);
    if (categoryManager.open) getCategoryManager().renderCategoryManager(id, 'category.archive');
    return true;
  }

  function undoArchive(banner) {
    const undo = banner?.archiveUndo;
    if (!undo) return;
    const restored = undoHistory.withoutRecording(() => {
      if (!unarchiveCategory(undo.categoryId, { select: undo.selected, banner, recordHistory: false })) return false;
      if (undo.archivedListIds?.length) {
        let rearchived = false;
        for (const listId of undo.archivedListIds) {
          if (dispatch({ type: 'list.archive', categoryId: undo.categoryId, listId }, { render: false, recordHistory: false })) {
            rearchived = true;
          }
        }
        if (rearchived) renderApp();
      }
      return true;
    });
    if (restored) undoHistory.reconcileToastUndo(banner.historyToken);
  }

  function archiveList(id, { arrival } = {}) {
    const { state } = store;
    const cat = state.categories.find(c => c.lists.some(l => l.id === id));
    const list = cat?.lists.find(l => l.id === id);
    if (!cat || !list || isArchivedCategory(cat) || isArchivedList(list)) return;
    closeMenu(false);
    if (store.openArchivedListId === id) store.openArchivedListId = null;
    const listEl = !arrival && !compactCategories() && !reduce.matches && !categoryManager.open
      ? app.querySelector(`#board > [data-list="${CSS.escape(id)}"]`) : null;
    const flight = listEl ? prepareListFlight(listEl) : null;
    let resolveFlight;
    const flightArrival = arrival ?? (flight ? new Promise(resolve => { resolveFlight = resolve; }) : undefined);
    const reminders = list.tasks.filter(task => !task.done && task.reminder).length;
    const message = p.archived(list.name, reminders);
    const banner = {
      message, undoAction: 'list.undo-archive', archiveListUndo: { categoryId: cat.id, listId: id }, wrap: true,
      inCategoryManager: categoryManager.open,
    };
    if (!dispatch({ type: 'list.archive', categoryId: cat.id, listId: id }, {
      message, banner, arrival: flightArrival,
      ...(arrival && { afterRender: () => app.querySelector('#board')?.focus({ preventScroll: true }) }),
    })) {
      flight?.cancel();
      resolveFlight?.();
      return;
    }
    if (flight) {
      const archivedTab = app.querySelector('#desktop-category-archived');
      if (archivedTab && archivedTab.getBoundingClientRect().width > 0) {
        flight.flyTo(archivedTab).then(resolveFlight, resolveFlight);
      } else {
        flight.cancel();
        resolveFlight();
      }
    }
    trackListArrival(flightArrival, ARCHIVED_ARRIVAL_KEY);
    if (!arrival) pulse('confirm', 'move');
    if (categoryManager.open) getCategoryManager().renderCategoryManager(id, 'list.unarchive');
  }

  function archiveLists(listId, arrival, batch = [], fromCategoryId = store.state.selectedId) {
    const source = store.state.categories.find(c => c.id === fromCategoryId);
    const pendingListBatch = selection.takePendingListBatch();
    if (!source || isArchivedCategory(source)) return;
    const ids = (batch.length ? pendingListBatch?.primaryId === listId ? pendingListBatch.order : [listId, ...batch] : [listId])
      .filter(id => {
        const list = source.lists.find(l => l.id === id);
        return list && !isArchivedList(list);
      });
    if (!ids.length) return;
    if (ids.length === 1) {
      archiveList(ids[0], { arrival });
      return;
    }
    closeMenu(false);
    const reminders = ids.reduce((sum, id) => {
      const list = source.lists.find(l => l.id === id);
      return sum + (list ? list.tasks.filter(task => !task.done && task.reminder).length : 0);
    }, 0);
    const message = `${ids.length} lists archived.${reminders ? ` ${reminders === 1 ? '1 reminder' : `${reminders} reminders`} paused.` : ''}`;
    const banner = {
      message, undoAction: 'list.undo-archive', archiveListUndo: { categoryId: source.id, listIds: ids }, wrap: true,
      inCategoryManager: categoryManager.open,
    };
    const archived = undoHistory.batch('Archive lists', () => {
      for (const id of ids.slice(0, -1)) {
        if (store.openArchivedListId === id) store.openArchivedListId = null;
        dispatch({ type: 'list.archive', categoryId: source.id, listId: id }, { render: false });
      }
      const lastId = ids.at(-1);
      if (store.openArchivedListId === lastId) store.openArchivedListId = null;
      return dispatch({ type: 'list.archive', categoryId: source.id, listId: lastId }, {
        message, banner, arrival,
        afterRender: () => app.querySelector('#board')?.focus({ preventScroll: true }),
      });
    });
    if (!archived) {
      renderApp();
      return;
    }
    banner.historyToken = undoHistory.lastToken();
    trackListArrival(arrival, ARCHIVED_ARRIVAL_KEY);
  }

  function unarchiveList(id, { banner: undoing, recordHistory = true } = {}) {
    const { state } = store;
    const cat = state.categories.find(c => c.lists.some(l => l.id === id));
    const list = cat?.lists.find(l => l.id === id);
    if (!cat || !list || !isArchivedList(list)) {
      if (undoing) toasts.dismiss(undoing);
      return false;
    }
    if (store.openArchivedListId === id) store.openArchivedListId = null;
    const message = p.unarchived(list.name);
    if (!dispatch({ type: 'list.unarchive', categoryId: cat.id, listId: id }, { message, dismissBanner: undoing, recordHistory })) return false;
    if (categoryManager.open) getCategoryManager().renderCategoryManager();
    return true;
  }

  function undoArchiveList(banner) {
    const undo = banner?.archiveListUndo;
    if (!undo) return;
    const ids = undo.listIds ?? (undo.listId ? [undo.listId] : []);
    if (ids.length <= 1) {
      if (ids[0]) {
        const restored = undoHistory.withoutRecording(() => unarchiveList(ids[0], { banner, recordHistory: false }));
        if (restored) undoHistory.reconcileToastUndo(banner.historyToken);
      }
      return;
    }
    const cat = store.state.categories.find(c => c.id === undo.categoryId);
    const toRestore = cat ? ids.filter(id => {
      const list = cat.lists.find(l => l.id === id);
      return list && isArchivedList(list);
    }) : [];
    if (!toRestore.length) {
      toasts.dismiss(banner);
      return;
    }
    const restored = undoHistory.withoutRecording(() => {
      for (const id of toRestore.slice(0, -1)) {
        if (store.openArchivedListId === id) store.openArchivedListId = null;
        dispatch({ type: 'list.unarchive', categoryId: cat.id, listId: id }, { render: false, recordHistory: false });
      }
      const lastId = toRestore.at(-1);
      if (store.openArchivedListId === lastId) store.openArchivedListId = null;
      return dispatch({ type: 'list.unarchive', categoryId: cat.id, listId: lastId }, {
        message: `${toRestore.length} lists unarchived.`, dismissBanner: banner, recordHistory: false,
      });
    });
    if (!restored) {
      renderApp();
      return;
    }
    undoHistory.reconcileToastUndo(banner.historyToken);
    if (categoryManager.open) getCategoryManager().renderCategoryManager();
  }

  // ---- Inline list & category title editing and list creation ----

  function newListSetup(list, input, events, finish) {
    list.querySelector('.list-content').insertAdjacentHTML(
      'afterbegin',
      `<div class="new-list-setup"><button type="button" class="primary-button new-list-create" disabled>${t.createList}</button></div>`,
    );
    const picker = list.querySelector('.new-list-setup');
    const create = picker.querySelector('.new-list-create');
    const syncCreate = () => { create.disabled = !input.value.trim(); };
    syncCreate();
    input.addEventListener('input', syncCreate, { signal: events.signal });
    picker.addEventListener('pointerdown', event => {
      if (event.target === picker || (event.target === create && create.disabled)) event.preventDefault();
    }, { signal: events.signal });
    events.addControl(create);
    create.addEventListener('click', () => finish({ submit: true }), { signal: events.signal });
    events.addControl(picker);
    return picker;
  }

  function editListTitle(listId, { added = false } = {}) {
    store.activeInlineEdit?.();
    const categoryId = store.state.selectedId;
    const list = doc.querySelector(`[data-list="${CSS.escape(listId)}"]`);
    const title = list?.querySelector('.list-title-drag');
    const dropDraft = () => { store.state = transition(store.state, { type: 'list.discard', categoryId, listId }); };
    if (!title) {
      if (added) { dropDraft(); renderApp(); }
      return;
    }
    closeMenu(false);
    const original = title.textContent;
    const menuButton = doc.querySelector(listMenuSelector(listId));
    const input = doc.createElement('input');
    input.type = 'text';
    input.className = 'list-title-input';
    input.maxLength = LIST_NAME_LIMIT;
    input.value = original === t.newList ? '' : original;
    input.placeholder = t.listName;
    input.autocapitalize = 'sentences';
    input.autocomplete = 'off';
    input.enterKeyHint = 'done';
    input.setAttribute('aria-label', t.listName);
    input.setAttribute('aria-describedby', 'inline-edit-help');
    input.addEventListener('input', () => input.setCustomValidity(''));

    function finish({ cancel = false, submit = false, escape = false } = {}) {
      if (store.activeInlineEdit !== finish) return;
      const name = input.value.trim();
      if (added && (!name || ((cancel || escape) && !hasListTitleText(name)))) {
        store.activeInlineEdit = null;
        events.abort();
        setup?.remove();
        dropDraft();
        getTakeSharedLists()();
        renderApp();
        announce(t.inlineCancelled);
        const addButton = [...doc.querySelectorAll('[data-action="list.add"]')].find(btn => btn.checkVisibility());
        if (escape) focusQuietly(addButton);
        else if (submit) addButton?.focus({ preventScroll: true });
        return;
      }
      if (added) {
        if (!hasListTitleText(name)) {
          input.setCustomValidity(t.listNameNeedsText);
          input.reportValidity();
          input.focus();
          return false;
        }
        store.activeInlineEdit = null;
        events.abort();
        input.replaceWith(title);
        setup?.remove();
        dropDraft();
        if (!dispatch({ type: 'list.add', categoryId, id: listId, name: name || original }, { message: p.created(name || original) })) {
          renderApp();
          return;
        }
        if (cancel || escape) {
          const nextTitle = doc.querySelector(`[data-list="${CSS.escape(listId)}"] .list-title-drag`);
          if (escape) focusQuietly(nextTitle);
          else nextTitle?.focus({ preventScroll: true });
        }
        return;
      }
      if (!cancel && name && name !== original) {
        if (!hasListTitleText(name)) {
          if (!escape) {
            input.setCustomValidity(t.listNameNeedsText);
            input.reportValidity();
            input.focus();
            return false;
          }
        } else {
          if (!dispatch({ type: 'list.rename', categoryId, listId, name }, { render: false, message: p.renamed(name) })) return;
          title.textContent = name;
          title.setAttribute('aria-label', p.drag(name));
          list.setAttribute('aria-label', name);
          const tabLabel = listTab(listId)?.firstElementChild;
          if (tabLabel) tabLabel.textContent = listTabLabel(name);
          menuButton?.setAttribute('aria-label', p.menu(name));
        }
      }
      store.activeInlineEdit = null;
      getClearEditedField()?.();
      events.abort();
      input.replaceWith(title);
      setup?.remove();
      if (cancel || escape) {
        if (escape) focusQuietly(title);
        else title.focus({ preventScroll: true });
      }
    }

    store.activeInlineEdit = finish;
    title.replaceWith(input);
    const events = watchInlineEdit([input], finish);
    const setup = added ? newListSetup(list, input, events, finish) : null;
    showList(listId, { animate: added });
    if (added) {
      if (!narrow.matches) getBoardNavigation()?.reveal(list);
      getCategoryManager().animateArrival(list);
    } else list.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    input.focus({ preventScroll: true });
    input.setSelectionRange(input.value.length, input.value.length);
  }

  function addList(trigger) {
    const categoryId = store.state.selectedId;
    if (!categoryId) return;
    if (compactCategories()) return getCategoryManager().newListPage(categoryId, trigger);
    if (store.activeInlineEdit?.() === false) return;
    if (behindOtherTab() && !takeOtherTabWorkspace()) return;
    getTakeSharedLists()();
    const listId = uid();
    const action = { type: 'list.add', categoryId, id: listId, name: t.newList };
    let draft;
    try { draft = transition(store.state, action, {}); }
    catch (error) {
      if (error instanceof WorkspaceLimitError) showLimitError(error, action);
      else showActionError(error.message);
      return;
    }
    store.state = draft;
    renderApp(null, { addingList: true });
    playSound('listAdd');
    editListTitle(listId, { added: true });
  }

  function editCategoryTitle() {
    store.activeInlineEdit?.();
    const cat = store.current();
    const heading = doc.querySelector('#category-heading');
    if (!cat || !heading) return;
    closeMenu(false);
    const original = cat.name;
    const input = doc.createElement('input');
    input.type = 'text';
    input.className = 'category-title-input';
    input.maxLength = CATEGORY_NAME_LIMIT;
    input.value = original;
    input.placeholder = t.categoryName;
    input.autocapitalize = 'sentences';
    input.autocomplete = 'off';
    input.enterKeyHint = 'done';
    input.setAttribute('aria-label', t.categoryName);
    input.setAttribute('aria-describedby', 'inline-edit-help');

    function finish({ cancel = false, escape = false } = {}) {
      if (store.activeInlineEdit !== finish) return;
      const name = input.value.trim();
      store.activeInlineEdit = null;
      getClearEditedField()?.();
      events.abort();
      if (!cancel && name && name !== original) {
        if (dispatch({ type: 'category.rename', categoryId: cat.id, name, icon: categoryIcon(cat) }, { message: p.renamed(name) })) return;
      }
      input.replaceWith(heading);
      if (escape) focusQuietly(doc.querySelector('#category-menu'));
    }

    store.activeInlineEdit = finish;
    heading.replaceWith(input);
    const events = watchInlineEdit([input], finish);
    input.focus({ preventScroll: true });
    input.setSelectionRange(input.value.length, input.value.length);
  }

  // ---- Category & list delete and delete-completed ----

  function captureOutgoingCategoryTab(id) {
    const tab = doc.getElementById(`category-tab-${id}`);
    if (reduce.matches || !tab?.checkVisibility()) return null;
    const { left, top, width, height } = tab.getBoundingClientRect();
    const copy = /** @type {HTMLElement} */ (tab.cloneNode(true));
    for (const name of ['id', 'data-action', 'data-id', 'data-category']) copy.removeAttribute(name);
    copy.setAttribute('aria-hidden', 'true');
    copy.inert = true;
    Object.assign(copy.style, {
      position: 'fixed', left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`,
      margin: '0', pointerEvents: 'none',
    });
    return () => {
      doc.body.append(copy);
      const fade = copy.animate({ opacity: [1, 0], scale: [1, .9] }, { duration: 160, easing: 'ease-out', fill: 'forwards' });
      const remove = () => copy.remove();
      fade.finished.then(remove, remove);
    };
  }

  function removeEntity(kind, id, returnTo) {
    const { state } = store;
    const shared = getShared();
    const settings = getSettingsController();
    const cat = kind === 'category' ? state.categories.find(c => c.id === id) : state.categories.find(c => c.lists.some(l => l.id === id));
    const list = kind === 'list' ? cat?.lists.find(c => c.id === id) : null;
    const entity = kind === 'category' ? cat : list;
    if (!entity) return;
    if (list && store.openArchivedListId === list.id) store.openArchivedListId = null;
    if (list && compactCategories()) {
      returnTo = store.menu?.trigger || returnTo;
      closeMenu(false, { animate: false });
    }
    const doRemove = (message = p.deleted(entity.name)) => {
      if (dialog.open) settings.closeDialog(true);
      const archivedListIds = kind === 'category' ? cat.lists.filter(isArchivedList).map(l => l.id) : [];
      const banner = {
        message, undoAction: 'undo', deletedId: entity.id, inCategoryManager: categoryManager.open,
        ...(kind === 'list' && isArchivedList(list) && { archivedList: { categoryId: cat.id, listId: list.id } }),
        ...(kind === 'category' && archivedListIds.length && { archivedListIds }),
        ...(kind === 'category' && isArchivedCategory(cat) && { archivedCategory: true }),
      };
      const index = store.state.categories.indexOf(cat);
      const fadeTab = kind === 'category' ? captureOutgoingCategoryTab(cat.id) : null;
      if (!dispatch({ type: `${kind}.delete`, categoryId: cat.id, listId: list?.id }, { message: banner.message, banner })) return;
      pulse();
      playSound(kind === 'list' ? 'listDelete' : 'categoryDelete');
      fadeTab?.();
      if (kind === 'category' && !reduce.matches) app.querySelector('#board')?.animate({ opacity: [.4, 1] }, { duration: 200, easing: ease });
      if (categoryManager.open) {
        if (kind === 'category') {
          const nextState = store.state;
          const next = nextState.categories[index] || nextState.categories.at(-1);
          getCategoryManager().renderCategoryManager(next?.id, 'category.delete');
        } else getCategoryManager().renderCategoryManager();
      } else if (kind === 'category') focusCategory();
      else settings.settingsTrigger()?.focus({ preventScroll: true });
    };
    if (kind === 'category' && shared && isSharedCategory(cat)) return getConfirmLeaveCategory()(cat.id, returnTo);
    if (list && inSharedCategory(list)) {
      const deleteForAll = () => {
        if (dialog.open) settings.closeDialog(true);
        const message = p.categoryListDeleted(list.name, cat.name);
        const banner = { message, timed: true, wrap: true };
        if (!dispatch({ type: 'list.delete', categoryId: cat.id, listId: list.id }, { message, banner })) return;
        pulse();
        playSound('listDelete');
        if (!categoryManager.open) settings.settingsTrigger()?.focus({ preventScroll: true });
      };
      if (list.tasks.length === 0) return deleteForAll();
      settings.confirmAction({
        id: 'category-list-delete',
        title: p.deleteTitle('list', list.name),
        body: p.categoryListDeleteScope(list.tasks.length, cat.name),
        confirmLabel: t.shareDeleteForEveryone,
        returnTo,
        onConfirm: deleteForAll,
      });
      return;
    }
    if (list && shared && isSharedList(list)) return getConfirmLeaveList?.()(list.id, returnTo);
    if (kind === 'category' && shared && cat.lists.some(isSharedList)) return getConfirmDeleteSharedCategory()(cat.id, returnTo, doRemove);
    if (kind === 'list' && list.tasks.length === 0) return doRemove();
    settings.confirmAction({
      id: 'entity-delete',
      title: p.deleteTitle(kind, entity.name),
      body: p.deleteScope(kind, cat.lists.length, itemCounts(kind === 'category' ? cat.lists : [list])),
      confirmLabel: t.delete,
      returnTo,
      onConfirm: () => doRemove(),
    });
  }

  function undoDeleteCompleted(banner) {
    const restore = banner?.completedRestore;
    if (!restore) return;
    const restored = undoHistory.withoutRecording(() => dispatch(
      { type: 'list.restore-completed', ...restore },
      { dismissBanner: banner, message: t.completedRestored, recordHistory: false },
    ));
    if (!restored) return;
    undoHistory.reconcileToastUndo(banner.historyToken);
    pulse('confirm');
    playSound('undo');
  }

  function deleteCompletedTasks(listId) {
    const category = store.current();
    const list = category?.lists.find(entry => entry.id === listId);
    const doneCount = list?.tasks.filter(task => task.done).length;
    if (!doneCount) return;
    getSettingsController().confirmAction({
      id: 'delete-completed',
      title: t.deleteCompletedTitle,
      body: p.deleteCompletedScope(doneCount, list.name),
      confirmLabel: t.delete,
      onConfirm() {
        let caughtUp = false;
        if (behindOtherTab() && takeOtherTabWorkspace()) caughtUp = true;
        if (getTakeSharedLists()()) caughtUp = true;
        const latestCategory = store.current();
        const latestList = latestCategory?.lists.find(entry => entry.id === listId);
        const items = latestList?.tasks.flatMap((task, index) => task.done ? [{ index, task: structuredClone(task) }] : []) ?? [];
        if (!items.length) {
          if (caughtUp) renderApp();
          return;
        }
        const banner = {
          message: p.deletedCompleted(items.length),
          undoAction: 'list.undo-delete-completed',
          completedRestore: { categoryId: latestCategory.id, listId, items },
        };
        if (dispatch({ type: 'list.delete-completed', categoryId: latestCategory.id, listId }, {
          message: banner.message, banner, focus: listMenuSelector(listId),
        })) playSound('delete');
      },
    });
  }

  function handleAction(action, id, target) {
    switch (action) {
      case 'list.select':
        if (narrow.matches && target.hasAttribute('aria-current') && id) deps.showMenu('list', id, target);
        else showList(id, { animate: true, step: true });
        return true;
      case 'list.add': toasts.dismissUndo(); addList(target); return true;
      case 'list.rename':
        if (compactCategories()) getCategoryManager().renameListPage(id, target);
        else editListTitle(id);
        return true;
      case 'list.undo-move': undoListMove(toasts.forTarget(target)); return true;
      case 'list.set-sort': dispatch({ type: 'list.sort', listId: id, sortOrder: target.dataset.sortOrder }, { focus: listMenuSelector(id) }); return true;
      case 'list.move-to-category': moveListToCategory(target.dataset.listId, id); return true;
      case 'category.archive': archiveCategory(id); return true;
      case 'category.unarchive': closeMenu(false); unarchiveCategory(id); return true;
      case 'category.undo-archive': undoArchive(toasts.forTarget(target)); return true;
      case 'list.archive': archiveList(id); return true;
      case 'list.unarchive': closeMenu(false); unarchiveList(id); return true;
      case 'list.undo-archive': undoArchiveList(toasts.forTarget(target)); return true;
      case 'category.delete': removeEntity('category', id, target); return true;
      case 'list.delete': removeEntity('list', id, target); return true;
      case 'list.delete-completed': deleteCompletedTasks(id); return true;
      case 'list.undo-delete-completed': undoDeleteCompleted(toasts.forTarget(target)); return true;
      default: return false;
    }
  }

  return {
    handleAction,
    settleListReturn: () => settleListReturn?.(),
    moveCategory,
    moveList,
    moveListToCategory,
    carryListToCategory,
    dropListFromCategory,
    dropListBatch,
    undoListMove,
    archiveCategory,
    unarchiveCategory,
    undoArchive,
    archiveList,
    archiveLists,
    unarchiveList,
    undoArchiveList,
    addList,
    editListTitle,
    editCategoryTitle,
    removeEntity,
    deleteCompletedTasks,
    undoDeleteCompleted,
  };
}
