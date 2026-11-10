import {
  transition, taskParents, taskCount, normalizeSearchQuery, searchTasks, uid, load, save, serializeBackup, parseBackup, STORAGE_CONFLICT, STORAGE_KEY, createSync,
} from './core.js';
import { copy as t, phrases as p, escapeHTML as e } from './text.js';
import { icon } from './icons.js';
import {
  button, iconButton, compactDialogHTML, taskHTML, taskDraftHTML, taskFieldHTML, taskToggleLabels, toastHTML, workspaceHTML, colourPickerHTML, searchResultsHTML, resizeTaskInput,
} from './view.js';
import { showTaskScreen } from './task-screen.js';
import { showTaskComposer } from './task-composer.js';
import { attachBoardNavigation, attachListNavigation } from './list-navigation.js';
import { attachTooltips } from './tooltips.js';
import { keyboardFocus } from './focus.js';
import { animateListReturn, attachCategoryDrag, attachListDrag, attachListReorderDrag, attachTabDrag } from './drag.js';
import { attachTaskDrag } from './task-drag.js';
import { account } from './account.js';
import { showSyncDialog } from './sync-dialog.js';
import { showPairingApproval, showPairingCode } from './pairing-dialog.js';
import { showPairingScanner } from './qr-camera.js';
import { showSharedTaskDialog } from './share-dialog.js';
import { receiveWebShare } from './web-share.js';
import { isAndroid } from './platform.js';

const android = isAndroid ? await import('./android-platform.js') : null;

const highlightPreference = {
  name: 'highlight', key: 'noticas.highlight.v1', label: t.highlightColour, saveFailed: t.highlightSaveFailed,
};
const avatarPreference = account.id ? {
  name: 'avatar', key: `noticas.account.${account.id}.avatar-colour`, label: t.avatarColour, saveFailed: t.avatarSaveFailed,
} : null;
const colourPreferences = [highlightPreference, avatarPreference].filter(Boolean);
let storage;
try { storage = window.localStorage; } catch { storage = { getItem() { throw new Error(); } }; }
const listPreferencePrefix = account.id ? `noticas.account.${account.id}.active-list.` : 'noticas.active-list.';
const activeLists = new Map();
const sync = account.client ? createSync({
  storage, owner: account.id, client: account.client,
  canApply: () => !activeInlineEdit && !menu && !activeSearch() && !dialog.open && !categoryManager.open && !taskScreen?.open && !dragController?.isDragging(),
  applyWorkspace(workspace) { state = workspace; toast = null; renderApp(); },
  changed: refreshStatus,
}) : null;
const loaded = sync ? null : load(storage);
let state = sync?.workspace || loaded.state;
let storageError = sync?.error || loaded?.error || '';
let menu = null;
let menuExit = null;
let toast = null;
let dialogReturn = null;
let dialogMotion = [];
let dialogDirty = () => false;
let dragController;
let boardNavigation;
let listNavigation;
let listPaddingObserver;
let settleBoardCrossfade;
let settleListReturn;
let settleTaskStatus;
let categoryManagerDrag;
let listReorderDrag;
let activeInlineEdit = null;
let activeTaskScreen = null;
let historyBackPending = false;
let overlayHistoryTimer;
const expandedCompleted = new Set();
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
const narrow = matchMedia('(max-width: 720px)');
const compactCategories = () => isAndroid || narrow.matches;
const taskOpenSelector = () => narrow.matches ? '[data-action="task.open"]' : '[data-field="title"]';
const dragFeedback = { reducedMotion: () => reduce.matches, announce, pulse };
const app = document.querySelector('#app');
const hideTooltip = attachTooltips();
const notification = document.querySelector('#toast');
const completionToastDuration = 8000;
let renderedToast = null;
let renderedToastHTML = '';
let completionToastTimer;
let completionToastDeadline;
let completionToastRemaining;
let notificationHovered = false;
const dialog = document.querySelector('#editor');
const categoryManager = document.querySelector('#category-manager');
const taskScreen = document.querySelector('#task-screen');
document.querySelector('#inline-edit-help').textContent = t.inlineHelp;
document.querySelector('#task-move-help').textContent = t.taskMoveHelp;
document.querySelector('#list-move-help').textContent = t.listMoveHelp;
const current = () => state.categories.find(c => c.id === state.selectedId);
const activeSearch = () => document.querySelector('#task-search:not([inert])');
let announceTimer;
let syncAttentionVisible = false;
function announce(text) {
  const live = document.querySelector('#category-manager[open] [role="status"], #editor[open] .list-reorder [role="status"]')
    || document.querySelector('#announcer');
  live.textContent = '';
  clearTimeout(announceTimer);
  announceTimer = setTimeout(() => { live.textContent = text; }, 35);
}
function pulse() {
  if (android && state.haptics && document.visibilityState === 'visible') {
    try { android.androidHaptic(); } catch { /* Haptics are never required for an interaction. */ }
  }
}
function writeWorkspace(workspace, preferenceOnly) {
  if (sync) {
    const ok = sync.saveWorkspace(workspace, preferenceOnly && !storageError);
    return { ok, readOnly: sync.readOnly, error: sync.error };
  }
  const result = save(storage, workspace, loaded.raw);
  if (result.ok) loaded.raw = result.raw;
  loaded.readOnly = Boolean(result.readOnly);
  return result;
}
function persist(preferenceOnly = false) {
  if (!(sync?.readOnly ?? loaded?.readOnly)) storageError = writeWorkspace(state, preferenceOnly).error || '';
  refreshStatus();
}
function dispatch(action, { render = true, message = '', focus = null } = {}) {
  if (render) activeInlineEdit?.();
  const undoKind = action.type === 'undo' ? state.trash.at(-1)?.kind : null;
  const transferringList = action.type === 'list.move' && action.toCategoryId && !action.selectDestination;
  const layoutSelector = undoKind === 'task' ? '[data-task]'
    : transferringList || action.type === 'list.delete' || undoKind === 'list' ? '.list'
    : action.type === 'category.delete' || undoKind === 'category' ? '.category-tab' : null;
  const layoutId = el => el.dataset.task || el.dataset.list || el.dataset.category;
  const before = new Map(layoutSelector && !reduce.matches ? [...app.querySelectorAll(layoutSelector)].map(el => [layoutId(el), el.getBoundingClientRect()]) : []);
  try { state = transition(state, action); persist(action.type === 'category.select'); }
  catch (error) { announce(error.message); return false; }
  if (render) renderApp(focus, { switchingCategory: action.type === 'category.select' });
  if (render && layoutSelector && !reduce.matches) for (const el of app.querySelectorAll(layoutSelector)) {
    const old = before.get(layoutId(el));
    const rect = el.getBoundingClientRect();
    if (!old) el.animate([{ opacity: .4, transform: 'translateY(6px)' }, { opacity: 1, transform: 'translateY(0)' }], { duration: 200 });
    else if (old.top !== rect.top || old.left !== rect.left) el.animate([{ transform: `translate(${old.left - rect.left}px, ${old.top - rect.top}px)` }, { transform: 'translate(0,0)' }], { duration: 200, easing: 'cubic-bezier(.2,.8,.2,1)' });
  }
  if (message) announce(storageError ? `${message} ${storageError}` : message);
  return true;
}
function refreshStatus() {
  const message = storageError || sync?.error;
  for (const selector of ['#storage-warning', '#category-manager-warning', '#task-screen-warning', '#list-reorder-warning']) {
    const warning = document.querySelector(selector);
    if (warning) { warning.hidden = !message; warning.innerHTML = `<span>${e(message || '')}</span>${(sync?.readOnly ?? loaded?.readOnly) ? '' : button('retry', 'Try saving again', null, 'text-button')}`; }
  }
  refreshSyncStatus();
}
function refreshSyncStatus() {
  if (!sync) return;
  const { label, mode } = sync.status;
  const attention = app.querySelector('#sync-attention');
  const needsReview = mode === 'conflict';
  if (attention) attention.hidden = !needsReview;
  if (needsReview && !syncAttentionVisible) announce('Sync needs attention. Review sync is available on the board.');
  syncAttentionVisible = needsReview;

  const control = dialog.open && dialog.querySelector('.settings-content [data-action="sync"]');
  if (!control) return;
  control.dataset.mode = mode;
  const status = control.querySelector('[role="status"]');
  if (status.textContent !== label) status.textContent = label;
}
function categoryPickerTrigger() {
  return document.querySelector(compactCategories() ? '#active-category' : '#desktop-category-picker');
}
function focusCategory(id = state.selectedId) {
  const compact = compactCategories();
  const tab = !compact && document.querySelector(`#category-tab-${id}`);
  if (tab) {
    tab.focus({ preventScroll: true });
    tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  } else categoryPickerTrigger()?.focus({ preventScroll: true });
}
function selectCategory(id, onSelected = () => focusCategory(id)) {
  closeMenu(false);
  if (id === state.selectedId) return onSelected();
  const cat = state.categories.find(c => c.id === id);
  if (!cat) return;
  dragController?.cancel();
  if (!toast?.listMove) toast = null;
  if (!dispatch({ type: 'category.select', categoryId: id }, { message: p.selected(cat.name) })) return;
  onSelected();
}
function listTab(id) {
  return id ? document.querySelector(`.list-tab[data-id="${CSS.escape(id)}"]`) : null;
}
function showList(listId, options) {
  const tab = listTab(listId);
  if (tab) listNavigation.show(tab, options);
}
function rememberList(categoryId, listId) {
  activeLists.set(categoryId, listId);
  try { storage.setItem(listPreferencePrefix + categoryId, listId); } catch { /* Keep the current tab's preference. */ }
}
function restoreActiveList(categoryId, previousList) {
  let remembered = activeLists.get(categoryId);
  if (!remembered) {
    try { remembered = storage.getItem(listPreferencePrefix + categoryId); } catch { /* Use the first list. */ }
  }
  const tab = listTab(previousList) || listTab(remembered) || app.querySelector('.list-tab');
  if (tab) listNavigation.show(tab, { reveal: tab.dataset.id !== previousList, remember: false });
}
function moveCategory(categoryId, index, { render = true } = {}) {
  const from = state.categories.findIndex(c => c.id === categoryId);
  if (from < 0 || from === index) return;
  const { name } = state.categories[from];
  dispatch({ type: 'category.move', categoryId, index }, { render, message: p.position(name, index, state.categories.length) });
}
function updateTaskLabels(card, task) {
  const { ariaLabel, tooltip } = taskToggleLabels(task);
  card.querySelector('.task-check').dataset.tooltip = tooltip;
  card.querySelector('[data-action="task.toggle"]').setAttribute('aria-label', ariaLabel);
  const menuButton = card.querySelector('[data-action="task.menu"]');
  menuButton.setAttribute('aria-label', p.menu(task.title));
  for (const trigger of card.querySelectorAll('[data-action="task.inline"]')) {
    trigger.setAttribute('aria-label', p.editField(trigger.dataset.field, task.title));
  }
  card.querySelector('[data-action="task.open"]')?.setAttribute('aria-label', p.openTask(task.title));
  card.setAttribute('aria-label', p.dragTask(task.title));
}
function handleInlineEditKey(event, finish) {
  if (event.isComposing) return;
  if (event.key === 'Escape' || event.key === 'Enter') {
    event.preventDefault();
    event.stopPropagation();
    finish(event.key === 'Escape' ? { cancel: true, focus: true } : { submit: true });
  }
}
function watchInlineEdit(inputs, finish) {
  const events = new AbortController();
  const { signal } = events;
  let outsidePointer = null;
  const capture = { capture: true, signal };
  const finishIfBlurred = () => { if (!inputs.includes(document.activeElement)) finish(); };
  // Keep the fields in place until an outside click has reached its target.
  document.addEventListener('pointerdown', event => {
    if (event.isPrimary && !inputs.includes(event.target)) outsidePointer = event.pointerId;
  }, capture);
  const releasePointer = event => {
    if (event.pointerId !== outsidePointer) return;
    setTimeout(() => {
      outsidePointer = null;
      finishIfBlurred();
    }, 0);
  };
  document.addEventListener('pointerup', releasePointer, capture);
  document.addEventListener('pointercancel', releasePointer, capture);
  document.addEventListener('click', finishIfBlurred, capture);
  for (const input of inputs) {
    input.addEventListener('blur', event => {
      if (outsidePointer === null && !inputs.includes(event.relatedTarget)) finish();
    }, { signal });
    input.addEventListener('keydown', event => handleInlineEditKey(event, finish), { signal });
  }
  return { signal, abort: () => events.abort() };
}
function editTaskField(trigger) {
  activeInlineEdit?.();
  const card = trigger.closest('[data-task]');
  const listId = card.dataset.listId, taskId = card.dataset.task, categoryId = state.selectedId;
  const findTask = () => state.categories.find(c => c.id === categoryId)?.lists.find(c => c.id === listId)?.tasks.find(task => task.id === taskId);
  const task = findTask(), field = trigger.dataset.field;
  if (!task) return;
  closeMenu(false);
  const element = trigger.closest('.task-field');
  const prompt = field === 'title' && !task.details ? card.querySelector('.task-details-prompt') : null;
  const detailsInput = prompt?.querySelector('textarea');
  const input = document.createElement('textarea');
  input.className = 'task-inline-input';
  input.rows = 1;
  input.maxLength = field === 'title' ? 300 : 10000;
  input.required = field === 'title';
  input.value = task[field];
  input.placeholder = field === 'details' ? t.detailsPlaceholder : t.titlePlaceholder;
  input.setAttribute('aria-label', p.editField(field, task.title));
  input.setAttribute('aria-describedby', 'inline-edit-help');
  input.setAttribute('aria-keyshortcuts', 'Enter Escape');
  const clearError = () => {
    card.querySelector('.inline-edit-error')?.remove();
    input.removeAttribute('aria-invalid');
    input.setAttribute('aria-describedby', 'inline-edit-help');
  };
  const showError = message => {
    clearError();
    const error = document.createElement('small');
    error.className = 'inline-edit-error';
    error.id = `inline-error-${taskId}`;
    error.textContent = message;
    element.after(error);
    input.setAttribute('aria-invalid', 'true');
    input.setAttribute('aria-describedby', `inline-edit-help ${error.id}`);
    announce(message);
  };
  function finish({ cancel = false, focus = false, submit = false } = {}) {
    if (activeInlineEdit !== finish) return;
    const latest = findTask();
    if (!latest) return;
    const value = input.value.trim();
    const invalid = !cancel && field === 'title' && !value;
    if (invalid && (focus || submit)) {
      showError(t.inlineTitleRequired);
      input.focus({ preventScroll: true });
      return;
    }
    clearError();
    const title = field === 'title' && value ? value : latest.title;
    const details = detailsInput ? detailsInput.value.trim() : field === 'details' ? value : latest.details;
    if (!cancel && (title !== latest.title || details !== latest.details)) {
      if (!dispatch({ type: 'task.edit', categoryId, listId, taskId, title, details }, { render: false, message: 'Task updated.' })) return;
    }
    activeInlineEdit = null;
    events.abort();
    if (invalid) showError(t.inlineTitleKept);
    const updated = findTask();
    element.outerHTML = taskFieldHTML(updated, field);
    if (prompt) {
      if (updated.details) prompt.outerHTML = taskFieldHTML(updated, 'details');
      else {
        prompt.inert = true;
        detailsInput.value = '';
        resizeTaskInput(detailsInput);
      }
    }
    updateTaskLabels(card, updated);
    if (focus) (card.querySelector(`[data-field="${field}"]`) || card.querySelector('[data-field="title"]'))?.focus({ preventScroll: true });
    if (cancel) announce(t.inlineCancelled);
  }
  clearError();
  activeInlineEdit = finish;
  element.classList.add('is-editing');
  element.replaceChildren(input);
  resizeTaskInput(input);
  const events = watchInlineEdit(detailsInput ? [input, detailsInput] : [input], finish);
  if (prompt) {
    resizeTaskInput(detailsInput);
    detailsInput.addEventListener('input', () => resizeTaskInput(detailsInput), { signal: events.signal });
    prompt.inert = false;
  }
  input.focus({ preventScroll: true });
  input.setSelectionRange(input.value.length, input.value.length);
  input.addEventListener('input', () => { clearError(); resizeTaskInput(input); });
}
function moveList(listId, index, { render = false } = {}) {
  const lists = current()?.lists ?? [];
  const from = lists.findIndex(list => list.id === listId);
  if (from < 0 || from === index) return;
  if (!dispatch({ type: 'list.move', listId, index }, {
    render,
    message: p.position(lists[from].name, index, lists.length),
  }) || render) return;
  const tab = listTab(listId);
  const strip = tab.parentElement;
  const peers = [...strip.children].filter(peer => peer !== tab);
  strip.insertBefore(tab, peers[index] ?? null);
  listNavigation.sync();
}

function moveListToCategory(listId, toCategoryId, arrival) {
  const source = current();
  const destination = state.categories.find(cat => cat.id === toCategoryId);
  const index = source?.lists.findIndex(list => list.id === listId) ?? -1;
  if (!destination || source === destination || index < 0) return;

  const previousToast = toast;
  const message = p.listMoved(source.lists[index].name, destination.name);
  const announcement = `${message} Undo is available.`;
  const moveToast = {
    message,
    arrival,
    undoAction: 'list.undo-move',
    listMove: { listId, categoryId: destination.id, toCategoryId: source.id, index },
  };
  toast = moveToast;
  if (!dispatch({
    type: 'list.move', listId, categoryId: source.id, toCategoryId, index: destination.lists.length,
  }, { focus: '#board', message: arrival ? '' : announcement })) {
    toast = previousToast;
    return;
  }
  arrival?.then(() => {
    if (toast !== moveToast) return;
    moveToast.arrival = null;
    renderToast();
    announce(storageError ? `${announcement} ${storageError}` : announcement);
  });
}

function undoListMove() {
  const move = toast?.listMove;
  if (!move) return;
  const source = state.categories.find(cat => cat.id === move.categoryId);
  const destination = state.categories.find(cat => cat.id === move.toCategoryId);
  const list = source?.lists.find(list => list.id === move.listId);
  const previousToast = toast;
  toast = null;
  if (!destination || !list) return renderToast();
  if (!dispatch({ type: 'list.move', ...move, selectDestination: true }, { message: p.listMoved(list.name, destination.name) })) {
    toast = previousToast;
    return;
  }
  pulse();

  const board = app.querySelector('#board');
  board.focus({ preventScroll: true });
  const restored = board.querySelector(`[data-list="${list.id}"]`);
  if (!restored) return;
  showList(list.id);
  restored.scrollIntoView({ block: 'start', inline: 'nearest', behavior: 'instant' });
  const handle = restored.querySelector('[data-drag]');
  const tab = !compactCategories() && app.querySelector(`#category-tab-${source.id}`);
  if (reduce.matches || !tab) return handle?.focus({ preventScroll: true });
  settleListReturn = animateListReturn(restored, tab, () => {
    settleListReturn = null;
    if (document.activeElement === board) handle?.focus({ preventScroll: true });
  });
}

function moveTask(taskId, listId, toListId, index, done, parentId) {
  const lists = current()?.lists ?? [];
  const destination = lists.find(list => list.id === toListId);
  const source = lists.find(list => list.id === listId);
  const task = source?.tasks.find(task => task.id === taskId);
  if (!destination || !task) return;
  const changesStatus = task.done !== done;
  if (!changesStatus && (task.parentId ?? null) === parentId && source === destination && source.tasks.filter(peer => peer.done === done).indexOf(task) === index) return;

  // The drag index is relative to the visible group. The saved array interleaves both groups.
  const rest = destination.tasks.filter(task => task.id !== taskId);
  const peers = rest.filter(peer => peer.done === done);
  const before = peers[index];
  const after = peers[index - 1];
  const savedIndex = before ? rest.indexOf(before) : after ? rest.indexOf(after) + 1 : rest.length;
  const parent = peers.find(peer => peer.id === parentId);
  const message = changesStatus ? (done ? t.taskCompletedWithUndo : t.taskReopened)
    : parent ? `Child task of ${parent.title}.` : p.taskPosition(destination.name, index, peers.length + 1);
  if (!dispatch({ type: 'task.move', taskId, listId, toListId, index: savedIndex, done, parentId }, {
    render: false,
    message,
  })) return;

  for (const list of current().lists) {
    if (list.id !== listId && list.id !== toListId) continue;
    const parents = taskParents(list.tasks);
    for (const card of app.querySelectorAll(`[data-list="${list.id}"] [data-task]`)) {
      const parent = parents.get(card.dataset.task);
      if (parent) card.dataset.parentTask = parent;
      else delete card.dataset.parentTask;
      card.setAttribute('aria-describedby', parent ? 'task-move-help task-child-help' : 'task-move-help');
    }
  }
  if (!changesStatus) return;
  const card = app.querySelector(`[data-task="${taskId}"]`);
  card.classList.toggle('completed', done);
  card.querySelector('[data-action="task.toggle"]').checked = done;
  updateTaskLabels(card, { ...task, done });
  if (done) toast = { message: t.taskCompleted, undoAction: 'task.undo-completion', taskId };
  else if (toast?.taskId === taskId) toast = null;
  renderToast();
  return () => animateTaskStatus(card, done);
}

function attachBoardDrags(board, tabs) {
  const drags = [];
  const options = {
    ...dragFeedback,
    canStart: () => !drags.some(drag => drag.isTracking()),
    onStart: () => {
      boardNavigation?.cancel();
      listNavigation?.interrupt();
      settleListReturn?.();
      settleTaskStatus?.();
      closeMenu(false);
    },
  };
  drags.push(
    attachListDrag({ ...options, board, onDrop: moveList, categoryStrip: tabs, onCategoryDrop: moveListToCategory }),
    attachTaskDrag({ ...options, board, onDrop: moveTask }),
    attachTabDrag({ ...options, tabs, onDrop: (id, index) => moveCategory(id, index, { render: false }) }),
  );
  return {
    cancel() { for (const drag of drags) drag.cancel(); },
    isDragging: () => drags.some(drag => drag.isDragging()),
  };
}

function restoreListScroll(board, offsets) {
  for (const body of board.querySelectorAll('.list-body')) {
    body.scrollTop = offsets.get(body.parentElement.dataset.list) || 0;
  }
}

function observeListPadding(board, onResize) {
  const addButton = document.querySelector('.task-fab');
  if (!addButton) return;
  const contents = [...board.querySelectorAll('.list-content')];
  function updatePadding() {
    const button = addButton.getBoundingClientRect();
    const boardBottom = board.getBoundingClientRect().bottom - parseFloat(getComputedStyle(board).paddingBottom);
    const clearAt = button.top - 8;
    const extra = button.height ? Math.max(0, Math.ceil(boardBottom - clearAt)) : 0;
    const clearances = contents.map(content => {
      const body = content.parentElement;
      const contentBottom = body.getBoundingClientRect().top + content.offsetHeight;
      return contentBottom > clearAt ? extra : 0;
    });
    contents.forEach((content, index) => {
      content.parentElement.style.setProperty('--list-fab-clearance', `${clearances[index]}px`);
    });
    onResize?.();
  }
  const observer = new ResizeObserver(updatePadding);
  for (const element of [board, addButton, ...contents, ...board.querySelectorAll('.list-head')]) {
    observer.observe(element);
  }
  updatePadding();
  return observer;
}

function crossfadeBoard(outgoing, { left, top, width, height }, scrollLeft, listScroll) {
  outgoing.removeAttribute('id');
  outgoing.setAttribute('aria-hidden', 'true');
  outgoing.inert = true;
  outgoing.classList.add('board-outgoing');
  Object.assign(outgoing.style, {
    left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`,
  });
  app.after(outgoing);
  outgoing.scrollLeft = scrollLeft;
  restoreListScroll(outgoing, listScroll);

  // The outgoing board's opaque background reveals the new board as it fades.
  const fade = outgoing.animate([{ opacity: 1 }, { opacity: 0 }], {
    duration: 180, easing: 'ease-out', fill: 'forwards',
  });
  const settle = () => {
    if (settleBoardCrossfade !== settle) return;
    settleBoardCrossfade = null;
    outgoing.remove();
    fade.cancel();
  };
  settleBoardCrossfade = settle;
  fade.finished.then(settle, settle);
}

function labelCategoryPanel() {
  const panel = document.querySelector('#category-panel');
  if (!panel || !state.selectedId) return;
  const compact = compactCategories();
  const revealTab = !compact && panel.getAttribute('role') === 'group';
  panel.setAttribute('role', compact ? 'group' : 'tabpanel');
  panel.setAttribute('aria-labelledby', compact ? 'active-category' : `category-tab-${state.selectedId}`);
  if (revealTab) document.getElementById(`category-tab-${state.selectedId}`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function renderApp(focus = null, { switchingCategory = false } = {}) {
  hideTooltip();
  const crossfade = switchingCategory && !reduce.matches && !settleBoardCrossfade;
  settleBoardCrossfade?.();
  settleListReturn?.();
  boardNavigation?.cancel();
  listNavigation?.cancel();
  listPaddingObserver?.disconnect();
  dragController?.cancel();
  for (const section of app.querySelectorAll('.completed-section')) {
    const id = section.closest('[data-list]').dataset.list;
    if (section.open && section.querySelector('[data-task]')) expandedCompleted.add(id);
    else expandedCompleted.delete(id);
  }
  const outgoing = document.querySelector('#board');
  const boardScroll = outgoing?.scrollLeft || 0;
  const listScroll = new Map(Array.from(outgoing?.querySelectorAll('.list-body') ?? [],
    body => [body.parentElement.dataset.list, body.scrollTop]));
  const tabsScroll = document.querySelector('.category-tabs')?.scrollLeft || 0;
  const previousCategory = document.querySelector('.category-tab[aria-selected="true"]')?.dataset.id;
  const previousPill = switchingCategory && !reduce.matches && !compactCategories()
    ? document.querySelector('.category-tabs .category-tab-indicator')?.getBoundingClientRect() : null;
  const previousListTabs = document.querySelector('.list-tabs');
  const listTabsScroll = previousListTabs?.scrollLeft || 0;
  const previousList = previousListTabs?.querySelector('[aria-current]')?.dataset.id;
  closeMenu(false);
  const cat = current();
  settleTaskStatus?.();
  const boardBounds = crossfade ? outgoing?.getBoundingClientRect() : null;
  app.innerHTML = workspaceHTML(state, cat, expandedCompleted);
  labelCategoryPanel();
  renderToast();
  const board = document.querySelector('#board');
  const tabs = document.querySelector('.category-tabs');
  const boardControls = document.querySelector('.board-navigation');
  boardNavigation = !isAndroid && boardControls ? attachBoardNavigation(board, boardControls, () => reduce.matches) : null;
  listPaddingObserver = observeListPadding(board, boardNavigation?.sync);
  if (!switchingCategory) {
    board.scrollLeft = boardScroll;
    restoreListScroll(board, listScroll);
  }
  dragController = attachBoardDrags(board, tabs);
  tabs.scrollLeft = tabsScroll;
  if (!compactCategories() && state.selectedId !== previousCategory) {
    const selected = document.querySelector(`#category-tab-${state.selectedId}`);
    selected?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const indicator = selected?.querySelector('.category-tab-indicator');
    if (previousPill?.width && indicator) {
      // Keep the starting position tied to the track if revealing the tab scrolled it.
      const left = previousPill.left - indicator.getBoundingClientRect().left + tabsScroll - tabs.scrollLeft;
      indicator.animate({ translate: [`${left}px`, '0px'], width: [`${previousPill.width}px`, '100%'] }, {
        duration: 220, easing: 'cubic-bezier(.2,.8,.2,1)',
      });
    }
  }
  const listTabs = document.querySelector('.list-tabs');
  listNavigation = listTabs ? attachListNavigation(board, listTabs, () => reduce.matches, openListReorder,
    id => rememberList(cat.id, id)) : null;
  if (listTabs) {
    const sameCategory = cat.id === previousCategory;
    if (sameCategory) listTabs.scrollLeft = listTabsScroll;
    restoreActiveList(cat.id, sameCategory ? previousList : null);
  }
  refreshStatus();
  if (boardBounds) crossfadeBoard(outgoing, boardBounds, boardScroll, listScroll);
  if (focus) requestAnimationFrame(() => document.querySelector(focus)?.focus());
}
function renderToast() {
  const visibleToast = toast?.arrival ? null : toast;
  if (visibleToast) {
    const html = toastHTML(visibleToast, state.trash.length > 0);
    if (html !== renderedToastHTML) {
      hideTooltip(notification);
      notification.innerHTML = html;
      renderedToastHTML = html;
    }
  } else hideTooltip(notification);
  notification.inert = !visibleToast;
  notification.classList.toggle('toast-visible', Boolean(visibleToast));
  if (renderedToast === visibleToast) return;
  pauseCompletionToast();
  renderedToast = visibleToast;
  completionToastRemaining = completionToastDuration;
  if (!visibleToast) notificationHovered = false;
  resumeCompletionToast();
}

function pauseCompletionToast() {
  if (completionToastTimer === undefined) return;
  clearTimeout(completionToastTimer);
  completionToastTimer = undefined;
  completionToastRemaining = Math.max(0, completionToastDeadline - performance.now());
}

function resumeCompletionToast() {
  if (!toast?.taskId || completionToastTimer !== undefined
      || notificationHovered || notification.contains(document.activeElement)) return;
  completionToastDeadline = performance.now() + completionToastRemaining;
  completionToastTimer = setTimeout(() => {
    toast = null;
    renderToast();
  }, completionToastRemaining);
}

function closeMenu(restoreFocus = true, { animate = true } = {}) {
  if (!animate) menuExit?.cancel();
  if (!menu) return;
  const { element, trigger, collapsedTransform } = menu;
  menu = null;
  trigger.setAttribute('aria-expanded', 'false');
  element.inert = true;
  if (restoreFocus && trigger.isConnected) trigger.focus({ preventScroll: true });
  if (animate && !reduce.matches && element.isConnected) {
    // Start from the current pose if the menu is dismissed during its entrance.
    const style = getComputedStyle(element);
    const start = { opacity: style.opacity, transform: style.transform };
    element.getAnimations().forEach(animation => animation.cancel());
    const exit = element.animate([start, { opacity: 0, transform: collapsedTransform }], {
      duration: 105, easing: 'ease-in', fill: 'both',
    });
    menuExit = exit;
    const remove = () => {
      element.remove();
      if (menuExit === exit) menuExit = null;
    };
    exit.finished.then(remove, remove);
  } else element.remove();
  releaseOverlayHistory();
}
function showMenu(kind, id, trigger, point) {
  const fromTab = trigger.matches('.category-tab');
  const choosingCategory = kind === 'category-picker';
  if (!fromTab && menu?.trigger === trigger && menu.kind === kind) return closeMenu();
  closeMenu(false, { animate: false });
  const el = document.createElement('div'); el.className = 'popover-menu'; el.setAttribute('role', 'menu');
  const label = choosingCategory ? (id ? t.moveToCategory : t.categories)
    : fromTab ? p.menu(trigger.querySelector('.category-name').textContent)
    : kind === 'task' ? trigger.getAttribute('aria-label') : 'List options';
  el.setAttribute('aria-label', label);
  const divider = '<div class="menu-divider" role="separator"></div>';
  if (choosingCategory) {
    el.classList.add('category-picker-menu');
    const destinations = id || compactCategories() ? state.categories.filter(cat => cat.id !== state.selectedId) : [];
    el.innerHTML = destinations.map(cat =>
      button(id ? 'list.move-to-category' : 'category.select', cat.name, null, '',
        `role="menuitem" data-id="${cat.id}"${id ? ` data-list-id="${id}"` : ''}`)
    ).join('');
    if (!id) {
      el.innerHTML += (destinations.length ? divider : '')
        + button('category.add', t.newCategory, 'plus', '', 'role="menuitem" aria-haspopup="dialog"')
        + button('category.manage', t.editCategories, 'edit', '', 'role="menuitem" aria-haspopup="dialog"');
    }
  } else if (kind === 'task') {
    el.innerHTML = button('task.delete', t.deleteTask, null, 'danger-text', 'role="menuitem"');
  } else if (id) {
    const attrs = `role="menuitem" data-id="${id}"`;
    const list = kind === 'list' ? current()?.lists.find(list => list.id === id) : null;
    el.innerHTML = button(`${kind}.rename`, 'Rename', null, '', attrs)
      + (kind === 'list' && compactCategories() && state.categories.length > 1
        ? button('list.move-picker', t.moveToCategory, null, '', attrs) : '')
      + divider
      + (list ? button('list.delete-completed', t.deleteCompleted, null, 'danger-text',
        `${attrs} aria-haspopup="dialog"${list.tasks.some(task => task.done) ? '' : ' disabled'}`) : '')
      + button(`${kind}.delete`, `Delete ${kind}`, null, 'danger-text', attrs);
  }
  (trigger.closest('dialog') || document.body).append(el);
  const rect = trigger.getBoundingClientRect();
  const margin = 8, gap = 6;
  const spaceBelow = innerHeight - rect.bottom - gap - margin;
  const spaceAbove = rect.top - gap - margin;
  const openAbove = !point && el.offsetHeight > spaceBelow && spaceAbove > spaceBelow;
  el.style.maxHeight = `${point ? innerHeight - 2 * margin : Math.max(0, openAbove ? spaceAbove : spaceBelow)}px`;
  const width = el.offsetWidth, height = el.offsetHeight;
  const anchorLeft = fromTab || (choosingCategory && !id) ? rect.left : rect.right - width;
  const anchorTop = openAbove ? rect.top - height - gap : rect.bottom + gap;
  const left = Math.max(margin, Math.min(innerWidth - width - margin, point?.x ?? anchorLeft));
  const top = Math.max(margin, Math.min(innerHeight - height - margin, point?.y ?? anchorTop));
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
  const originX = Math.max(0, Math.min(width, (point?.x ?? rect.left + rect.width / 2) - left));
  const originY = point ? Math.max(0, Math.min(height, point.y - top)) : openAbove ? height : 0;
  el.style.transformOrigin = `${originX}px ${originY}px`;
  const collapsedTransform = `translateY(${originY > height / 2 ? 4 : -4}px) scale(.97)`;
  menu = { element: el, trigger, kind, collapsedTransform };
  if (!reduce.matches) {
    el.animate([{ opacity: 0, transform: collapsedTransform }, { opacity: 1, transform: 'none' }], {
      duration: 165, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'backwards',
    });
  }
  trigger.setAttribute('aria-expanded', 'true');
  el.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
  trackOverlayHistory();
}
function renderCategoryManager(focusId, action) {
  hideTooltip(categoryManager);
  categoryManagerDrag?.cancel();
  const content = categoryManager.querySelector('.category-manager-categories');
  const rows = state.categories.map(({ id, name }) => {
    const attrs = `data-id="${id}"`;
    return `<li data-managed-category="${id}">
      <button type="button" class="icon-button category-drag-handle" data-drag aria-label="${e(p.drag(name))}" aria-describedby="category-manager-drag-help"${state.categories.length === 1 ? ' disabled' : ''}>${icon('grip')}</button>
      <span class="managed-category-name">${e(name)}</span>
      <div class="managed-category-actions">
        ${iconButton('category.rename', `Rename ${name}`, 'edit', attrs)}
        ${iconButton('category.delete', `Delete ${name}`, 'trash', attrs)}
      </div></li>`;
  });
  content.innerHTML = rows.length ? `<ol class="managed-categories" role="list">${rows.join('')}</ol>`
    : `<p class="dialog-description">${t.noCategoriesToEdit}</p>`;
  const list = content.querySelector('.managed-categories');
  categoryManagerDrag = list ? attachCategoryDrag({
    ...dragFeedback, list, dialog: categoryManager, onDrop: moveCategory,
  }) : null;
  if (action) {
    const row = list?.querySelector(`[data-managed-category="${focusId}"]`);
    const control = row?.querySelector(`[data-action="${action}"]`)
      || categoryManager.querySelector('[data-action="category.manage-close"]');
    control.focus();
  }
}
function editCategories() {
  closeMenu();
  categoryManager.innerHTML = compactDialogHTML(t.editCategories, `
    <p class="dialog-description">${t.editCategoriesHelp}</p>
    <div id="category-manager-warning" role="alert" hidden></div>
    <div class="category-manager-categories"></div>
    <p class="sr-only" id="category-manager-drag-help">${t.categoryMoveHelp}</p>
    <div class="sr-only" role="status" aria-live="polite" aria-atomic="true"></div>`,
  button('category.manage-close', t.done, null, 'primary-button'), { wide: true, titleId: 'category-manager-title' });
  renderCategoryManager();
  refreshStatus();
  categoryManager.showModal();
  categoryManager.querySelector('#category-manager-title').focus();
  trackOverlayHistory();
}
function openListReorder(tab) {
  const lists = current()?.lists;
  if (!lists || lists.length < 2 || dialog.open || categoryManager.open || taskScreen.open || dragController?.isDragging()) return false;
  const triggerId = tab.dataset.id;
  activeInlineEdit?.();
  closeMenu(false);
  listNavigation.interrupt();
  const rows = lists.map(({ id, name }) => `<li class="list-reorder-row" data-managed-list="${id}">
    <span>${e(name)}</span>
    <button type="button" class="icon-button list-reorder-handle" data-drag aria-label="${e(p.drag(name))}"
      aria-describedby="list-reorder-help">${icon('grip')}</button>
  </li>`).join('');
  openDialog(`<div class="list-reorder">
    <header><h2 id="dialog-title" tabindex="-1" autofocus>${t.reorderLists}</h2>${iconButton('dialog.close', t.close, 'close')}</header>
    <div id="list-reorder-warning" role="alert" hidden></div>
    <ol class="list-reorder-rows" role="list">${rows}</ol>
    <p class="sr-only" id="list-reorder-help">${t.reorderListsHelp}</p>
    <div class="sr-only" role="status" aria-live="polite" aria-atomic="true"></div>
  </div>`, listTab(triggerId));
  listReorderDrag = attachListReorderDrag({
    ...dragFeedback, dialog, list: dialog.querySelector('.list-reorder-rows'),
    onDrop(id, index) {
      const activeId = app.querySelector('.list-tab[aria-current]')?.dataset.id;
      moveList(id, index, { render: true });
      if (activeId) showList(activeId);
      dialogReturn = listTab(triggerId);
    },
  });
  refreshStatus();
  pulse();
  return true;
}
function cancelDialogMotion() {
  for (const animation of dialogMotion) animation.cancel();
  dialogMotion = [];
}
function openDialog(content, returnTo, direction) {
  closeTaskSearch();
  dialogReturn = menu?.trigger || returnTo || document.activeElement;
  closeMenu(false);
  dialog.classList.remove('dialog-closing');
  const navigating = Boolean(direction && dialog.open);
  // Start from the visible bounds if the user reverses direction mid-transition.
  const from = navigating && !reduce.matches ? dialog.getBoundingClientRect() : null;
  cancelDialogMotion();
  dialog.classList.toggle('dialog-navigating', navigating);
  const anchor = returnTo && returnTo === settingsTrigger() ? returnTo : null;
  dialog.classList.toggle('settings-dialog', Boolean(anchor));
  if (anchor) positionSettings(anchor);
  if (typeof content === 'string') dialog.innerHTML = content;
  else dialog.replaceChildren(content);
  dialogDirty = () => false;
  dialog.showModal();
  if (from) {
    const to = dialog.getBoundingClientRect();
    const x = from.left - to.left;
    const y = from.top - to.top;
    const scaleX = from.width / to.width;
    const scaleY = from.height / to.height;
    const slide = direction === 'back' ? -16 : 16;
    const timing = { duration: 210, easing: 'cubic-bezier(.2,.8,.2,1)' };
    dialogMotion = [
      dialog.animate([
        { transform: `translate(${x}px,${y}px) scale(${scaleX},${scaleY})`, transformOrigin: 'top left' },
        { transform: 'none', transformOrigin: 'top left' },
      ], timing),
      dialog.firstElementChild.animate([
        { opacity: 0, translate: `${slide}px 0` },
        { opacity: 1, translate: '0px 0' },
      ], timing),
    ];
  }
  trackOverlayHistory();
}
function closeDialog(force = false) {
  const taskConfirmation = dialog.querySelector('#task-discard-confirmation');
  if (!force && taskConfirmation?.open) return taskConfirmation.close();
  if (!force && dialogDirty()) {
    if (taskConfirmation) return taskConfirmation.showModal();
    const existing = dialog.querySelector('.discard-prompt');
    if (existing) return;
    const warning = document.createElement('div'); warning.className = 'discard-prompt'; warning.setAttribute('role', 'group'); warning.setAttribute('aria-label', t.discardTitle);
    warning.innerHTML = `<strong>${t.discardTitle}</strong><p>${t.discardBody}</p><div>${button('dialog.keep', t.keepEditing, null, 'secondary-button')}${button('dialog.discard', t.discard, null, 'danger-button')}</div>`;
    const content = dialog.querySelector('.compact-dialog-body') || dialog;
    content.append(warning); warning.querySelector('button').focus(); return;
  }
  if (taskConfirmation?.open) taskConfirmation.close();
  listReorderDrag?.cancel();
  listReorderDrag = null;
  cancelDialogMotion();
  dialog.close();
  dialog.classList.remove('dialog-closing', 'dialog-navigating', 'settings-dialog');
  dialogDirty = () => false;
  if (dialogReturn?.isConnected && !dialogReturn.closest('[inert],[hidden]')) dialogReturn.focus({ preventScroll: true });
  else document.querySelector('#main')?.focus({ preventScroll: true });
}
function showTaskSearch(trigger) {
  activeInlineEdit?.();
  closeMenu(false);
  const form = document.querySelector('#task-search');
  const input = form.querySelector('input');
  const panel = form.querySelector('.search-panel');
  const status = form.querySelector('.search-status');
  const results = form.querySelector('.search-results');
  input.oninput = () => {
    const query = normalizeSearchQuery(input.value);
    const matches = query ? searchTasks(state, query) : [];
    panel.hidden = !query;
    status.hidden = !query || matches.length > 0;
    results.innerHTML = searchResultsHTML(matches);
    results.hidden = !matches.length;
    results.scrollTop = 0;
  };
  form.onsubmit = event => {
    event.preventDefault();
    results.querySelector('button')?.click();
  };
  form.onkeydown = event => {
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
        || !['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    const matches = [...results.querySelectorAll('button')];
    if (!matches.length) return;
    event.preventDefault();
    const index = matches.indexOf(document.activeElement);
    const direction = event.key === 'ArrowDown' ? 1 : -1;
    const next = matches[index + direction] ?? (direction > 0 || index < 0 ? matches.at(-1) : input);
    next.focus({ preventScroll: true });
    if (next !== input) next.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };
  form.reset();
  form.inert = false;
  trigger.setAttribute('aria-expanded', 'true');
  input.focus({ preventScroll: true });
  trackOverlayHistory();
}
function closeTaskSearch(restoreFocus = true) {
  const form = activeSearch();
  if (!form) return false;
  form.inert = true;
  form.querySelector('.search-panel').hidden = true;
  form.querySelector('.search-results').replaceChildren();
  const trigger = document.querySelector('[data-action="search"]');
  trigger.setAttribute('aria-expanded', 'false');
  if (restoreFocus) trigger.focus({ preventScroll: true });
  releaseOverlayHistory();
  sync?.wake();
  return true;
}
function revealTask(card) {
  const completed = card.closest('.completed-section');
  if (completed) completed.open = true;
  showList(card.dataset.listId);
  card.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
}
function openSearchResult({ categoryId, id }) {
  closeTaskSearch(false);
  selectCategory(categoryId, () => {
    settleTaskStatus?.();
    const card = app.querySelector(`[data-task="${id}"]`);
    if (!card) return;
    card.classList.add('search-target');
    card.addEventListener('blur', () => card.classList.remove('search-target'), { once: true });
    revealTask(card);
    card.focus({ preventScroll: true });
  });
}
function dismissDialog() {
  const content = dialog.classList.contains('settings-dialog') ? dialog.firstElementChild
    : dialog.querySelector(':scope > .list-reorder');
  if (!content || reduce.matches) return closeDialog();
  if (dialog.classList.contains('dialog-closing')) return;

  if (listReorderDrag) {
    listReorderDrag.cancel();
    dialog.style.setProperty('--list-reorder-exit-start', getComputedStyle(dialog).translate);
  }
  cancelDialogMotion();
  dialog.classList.add('dialog-closing');
  dialog.firstElementChild.inert = true;
  const [animation] = dialog.getAnimations();
  const finish = () => {
    if (content.isConnected && dialog.classList.contains('dialog-closing')) closeDialog();
  };
  if (animation) animation.finished.then(finish, finish);
  else finish();
}
function dismissOnBackdrop(surface, dismiss, canDismiss = () => surface.querySelector(':scope > .compact-dialog')) {
  let backdropPointer = null;
  let releasedOutside = false;
  function isOutside(event) {
    const { left, right, top, bottom } = surface.getBoundingClientRect();
    return event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom;
  }
  // Touch browsers can retarget a tap near the edge to a control inside the dialog.
  surface.addEventListener('pointerdown', event => {
    if (!event.isPrimary) return;
    releasedOutside = false;
    const onBackdrop = event.button === 0 && canDismiss() && isOutside(event);
    backdropPointer = onBackdrop ? event.pointerId : null;
    if (onBackdrop) event.stopPropagation();
  }, true);
  surface.addEventListener('pointerup', event => {
    if (event.pointerId === backdropPointer) releasedOutside = isOutside(event);
  }, true);
  surface.addEventListener('pointercancel', event => {
    if (event.pointerId === backdropPointer) backdropPointer = null;
  }, true);
  surface.addEventListener('click', event => {
    if (backdropPointer === null || event.detail === 0) return;
    backdropPointer = null;
    event.preventDefault();
    event.stopPropagation();
    if (releasedOutside) dismiss();
  }, true);
}
function categoryNameDialog(id = null, returnTo) {
  const entity = state.categories.find(c => c.id === id);
  const original = entity?.name || '';
  const heading = entity ? t.renameCategory : t.newCategory;
  const field = `<input id="category-title" type="text" required maxlength="100" value="${e(original)}"
    autocomplete="off" data-1p-ignore data-bwignore="true" aria-label="${t.categoryName}" placeholder="${t.categoryName}">`;
  const actions = `${button('dialog.close', t.cancel, null, 'secondary-button')}
    <button class="primary-button" type="submit">${entity ? t.save : t.create}</button>`;
  openDialog(compactDialogHTML(heading, field, actions, { form: true }), returnTo);
  const input = dialog.querySelector('#category-title'); input.focus(); input.select();
  if (!entity) dialogDirty = () => input.value !== original;
  dialog.querySelector('form').onsubmit = event => {
    event.preventDefault();
    if (!input.value.trim()) { input.setCustomValidity('Please enter a name.'); input.reportValidity(); return; }
    const name = input.value.trim();
    closeDialog(true);
    const applied = dispatch({ type: entity ? 'category.rename' : 'category.add', name, categoryId: id }, { message: entity ? p.renamed(name) : p.created(name) });
    if (!applied) return;
    if (categoryManager.open) renderCategoryManager(id, 'category.rename');
    else focusCategory(entity?.id ?? state.selectedId);
  };
  input.oninput = () => input.setCustomValidity('');
}
function addList() {
  const categoryId = state.selectedId, listId = uid();
  if (!categoryId || !dispatch({ type: 'list.add', categoryId, id: listId, name: t.newList }, { message: p.created(t.newList) })) return;
  editListTitle(listId);
}

function editListTitle(listId) {
  activeInlineEdit?.();
  const categoryId = state.selectedId;
  const list = document.querySelector(`[data-list="${listId}"]`);
  const title = list?.querySelector('.list-title-drag');
  if (!title) return;
  closeMenu(false);
  const original = title.textContent;
  const menuButton = list.querySelector('[data-action="list.menu"]');
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'list-title-input';
  input.maxLength = 100;
  input.value = original === t.newList ? '' : original;
  input.placeholder = t.newList;
  input.autocomplete = 'off';
  input.enterKeyHint = 'done';
  input.setAttribute('aria-label', t.listName);
  input.setAttribute('aria-describedby', 'inline-edit-help');

  function finish({ cancel = false } = {}) {
    if (activeInlineEdit !== finish) return;
    const name = input.value.trim();
    if (!cancel && name && name !== original) {
      if (!dispatch({ type: 'list.rename', categoryId, listId, name }, { render: false, message: p.renamed(name) })) return;
      title.textContent = name;
      title.setAttribute('aria-label', p.drag(name));
      listTab(listId).firstElementChild.textContent = name;
      menuButton.setAttribute('aria-label', p.menu(name));
    }
    activeInlineEdit = null;
    events.abort();
    input.replaceWith(title);
    if (cancel) title.focus({ preventScroll: true });
  }

  activeInlineEdit = finish;
  title.replaceWith(input);
  const events = watchInlineEdit([input], finish);
  showList(listId);
  list.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  input.focus({ preventScroll: true });
  input.setSelectionRange(input.value.length, input.value.length);
}
function composeTask(listId, trigger) {
  const category = current();
  if (!category?.lists.some(list => list.id === listId)) return;
  activeInlineEdit?.();
  showList(listId);
  showTaskComposer({
    dialog, open: content => openDialog(content, trigger),
    trackChanges: isDirty => { dialogDirty = isDirty; },
    discard: () => closeDialog(true),
    save(fields) {
      const id = uid();
      if (!dispatch({ type: 'task.add', categoryId: category.id, listId, id, ...fields },
        { render: false, message: 'Task added.' })) return;
      closeDialog(true);
      renderApp();
      revealTask(app.querySelector(`[data-task="${id}"]`));
      app.querySelector('.task-fab')?.focus({ preventScroll: true });
    },
  });
}
function addTask(listId) {
  const list = current()?.lists.find(c => c.id === listId);
  if (!list) return;
  activeInlineEdit?.();
  closeMenu(false);
  const id = uid(), categoryId = state.selectedId;
  const activeTasks = document.querySelector(`[data-list="${listId}"] .task-list`);
  activeTasks.insertAdjacentHTML('afterbegin', taskDraftHTML());
  const card = activeTasks.firstElementChild;
  const titleInput = card.querySelector('[name="title"]');
  const detailsInput = card.querySelector('[name="details"]');
  function finish({ cancel = false, focus = false, submit = false } = {}) {
    if (activeInlineEdit !== finish) return;
    const title = titleInput.value.trim(), details = detailsInput.value.trim();
    const saveDraft = !cancel && Boolean(title);
    if (saveDraft && !dispatch({ type: 'task.add', categoryId, listId, id, title, details }, { render: false, message: 'Task added.' })) return;
    activeInlineEdit = null;
    events.abort();
    if (saveDraft) {
      const [task] = current().lists.find(list => list.id === listId).tasks;
      card.outerHTML = taskHTML(task, listId);
      if (focus) activeTasks.querySelector(`[data-task="${id}"] ${taskOpenSelector()}`)?.focus({ preventScroll: true });
    } else {
      card.remove();
      if (focus || submit) document.querySelector(`[data-list="${listId}"] [data-action="task.add"]`)?.focus({ preventScroll: true });
      if (cancel) announce(t.inlineCancelled);
    }
  }
  activeInlineEdit = finish;
  const events = watchInlineEdit([titleInput, detailsInput], finish);
  for (const input of [titleInput, detailsInput]) {
    resizeTaskInput(input);
    input.addEventListener('input', () => resizeTaskInput(input));
  }
  card.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  titleInput.focus({ preventScroll: true });
}
function removeEntity(kind, id, returnTo) {
  const cat = kind === 'category' ? state.categories.find(c => c.id === id) : current();
  const list = kind === 'list' ? cat?.lists.find(c => c.id === id) : null;
  const entity = kind === 'category' ? cat : list;
  if (!entity) return;
  const doRemove = () => {
    if (dialog.open) closeDialog(true);
    toast = { message: p.deleted(entity.name), undoAction: 'undo' };
    const index = state.categories.indexOf(cat);
    dispatch({ type: `${kind}.delete`, categoryId: cat.id, listId: list?.id }, { message: toast.message });
    if (kind === 'category' && categoryManager.open) {
      const next = state.categories[index] || state.categories.at(-1);
      renderCategoryManager(next?.id, 'category.delete');
    } else if (kind === 'category') focusCategory();
    else settingsTrigger()?.focus({ preventScroll: true });
  };
  if (kind === 'list' ? list.tasks.length === 0 : cat.lists.length === 0) return doRemove();
  const description = `<p class="dialog-description">${p.deleteScope(kind, cat.lists.length, kind === 'category' ? taskCount(cat) : list.tasks.length)}</p>`;
  const actions = `${button('dialog.close', t.cancel, null, 'secondary-button')}
    <button type="button" class="danger-button" id="confirm-delete">${t.delete}</button>`;
  openDialog(compactDialogHTML(p.deleteTitle(kind, entity.name), description, actions), returnTo);
  dialog.querySelector('[data-action="dialog.close"]').focus();
  dialog.querySelector('#confirm-delete').onclick = doRemove;
}
function deleteCompletedTasks(listId) {
  const category = current();
  const list = category?.lists.find(list => list.id === listId);
  const count = list?.tasks.filter(task => task.done).length;
  if (!count) return;

  const description = `<p class="dialog-description">${e(p.deleteCompletedScope(count, list.name))}</p>`;
  const actions = `${button('dialog.close', t.cancel, null, 'secondary-button', 'autofocus')}
    <button type="button" class="danger-button" id="confirm-delete">${t.delete}</button>`;
  openDialog(compactDialogHTML(t.deleteCompletedTitle, description, actions));
  dialog.querySelector('#confirm-delete').onclick = () => {
    closeDialog(true);
    toast = { message: p.deletedCompleted(count) };
    dispatch({ type: 'list.delete-completed', categoryId: category.id, listId }, {
      message: toast.message,
      focus: `[data-list="${listId}"] [data-action="list.menu"]`,
    });
  };
}
function applyColour(name, value) {
  const colour = Object.hasOwn(t.colours, value) ? value : 'yellow';
  document.documentElement.dataset[name] = colour;
  if (!dialog.open) return;
  const input = dialog.querySelector(`[name="${name}-colour"][value="${colour}"]`);
  if (input) input.checked = true;
}
function restoreColour({ name, key }) {
  let colour;
  try { colour = storage.getItem(key); } catch { /* Use the default when storage is unavailable. */ }
  applyColour(name, colour);
}
function bindColourPicker({ name, key, saveFailed }) {
  const picker = dialog.querySelector(`#${name}-picker`);
  picker.onchange = ({ target }) => {
    applyColour(name, target.value);
    const status = picker.querySelector('.colour-status');
    try {
      storage.setItem(key, target.value);
      status.textContent = '';
    } catch {
      status.textContent = saveFailed;
    }
  };
}
function settingsTrigger() {
  return app.querySelector('.topbar [data-action="settings"]');
}
function positionSettings(trigger = settingsTrigger()) {
  if (!trigger) return;
  const { bottom, right } = trigger.getBoundingClientRect();
  dialog.style.setProperty('--settings-top', `${Math.min(bottom + 6, innerHeight / 2)}px`);
  dialog.style.setProperty('--settings-right', `${Math.max(12, innerWidth - right)}px`);
}

function settings(returnAction) {
  const content = `<div class="settings-content">
    ${sync ? `<div class="settings-actions">
      <button type="button" data-action="sync" aria-haspopup="dialog"
        aria-labelledby="settings-sync-label" aria-describedby="settings-sync-status">
        <span id="settings-sync-label">${t.sync}</span>
        <span class="settings-sync-status">${icon('check')}<span id="settings-sync-status" role="status"></span></span>
      </button>
    </div>` : ''}
    <div class="settings-actions">
      ${button('settings.highlight', t.highlightColour, null, '', 'aria-haspopup="dialog"')}
      ${avatarPreference ? button('settings.avatar', t.avatarColour, null, '', 'aria-haspopup="dialog"') : ''}
      ${android ? `<label class="settings-haptics">
        <span><span id="haptics-label">${t.haptics}</span><small id="haptics-description">${t.hapticsDetail}</small></span>
        <input type="checkbox" role="switch" id="haptics-toggle" class="sr-only" aria-labelledby="haptics-label"
          aria-describedby="haptics-description" ${state.haptics ? 'checked' : ''}>
        <span class="settings-switch" aria-hidden="true"></span>
      </label>` : ''}
    </div>
    <div class="settings-actions">
      ${button('backup.export', t.exportBackup)}
      ${button('backup.restore', t.restoreBackup, null, '', 'aria-haspopup="dialog"')}
    </div>
    ${account.showSwitcher || account.signOut ? `<div class="settings-actions">
      ${account.showSwitcher ? button('account.switch', t.switchAccount, null, '', 'aria-haspopup="dialog"') : ''}
      ${account.signOut ? button('account.signOut', t.signOut) : ''}
    </div>` : ''}
  </div>`;
  openDialog(compactDialogHTML(t.settings, content, null, { hideTitle: true }), settingsTrigger(), returnAction ? 'back' : undefined);
  refreshSyncStatus();
  const focus = returnAction ? `[data-action="${returnAction}"]` : '#dialog-title';
  dialog.querySelector(focus).focus();
  if (!android) return;
  dialog.querySelector('#haptics-toggle').onchange = event => {
    dispatch({ type: 'haptics', enabled: event.target.checked }, { render: false, message: event.target.checked ? 'Haptic feedback enabled where supported.' : 'Haptic feedback disabled.' });
    if (event.target.checked) pulse();
  };
}
function openSettingsPanel(action, content) {
  openDialog(content, dialogReturn, 'forward');
  dialog.querySelector('[data-action="dialog.back"]').onclick = () => settings(action);
}
function showColourSettings(preference, action) {
  if (!preference) return;
  const { name, label } = preference;
  const content = `<div class="settings-content">${colourPickerHTML(name, document.documentElement.dataset[name])}</div>`;
  openSettingsPanel(action, compactDialogHTML(label, content, null, { headerBack: true }));
  dialog.querySelector('#dialog-title').focus();
  bindColourPicker(preference);
}
async function signOut() {
  activeInlineEdit?.();
  const returnTo = dialogReturn;
  closeDialog();
  const error = await account.signOut();
  if (error) {
    const content = `<p class="dialog-description">${t.signOutRetry}</p>`;
    const done = button('dialog.close', t.done, null, 'primary-button');
    openDialog(compactDialogHTML(t.signOutFailed, content, done), returnTo);
  }
}
function downloadBackup(backup, suffix = '') {
  const filename = `noticas-backup-${new Date().toISOString().slice(0, 10)}${suffix ? '-' + suffix : ''}.json`;
  if (android?.exportToFiles(backup, filename)) return;
  const url = URL.createObjectURL(new Blob([backup], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  announce(t.backupDownloaded);
}
function showBackupRestore() {
  activeInlineEdit?.();
  const content = `
    <p id="restore-detail" class="dialog-description">${t.restoreDetail}</p>
    <div><label class="field-label" for="backup-file">${t.backupFile}</label>
      <input type="file" id="backup-file" accept=".json,application/json" aria-describedby="restore-detail"></div>
    <div class="danger-text backup-restore-error" role="alert"></div>`;
  const actions = `<button type="button" id="confirm-restore" class="danger-button" disabled>${t.restoreBackup}</button>`;
  openSettingsPanel('backup.restore', compactDialogHTML(t.restoreBackup, content, actions, { wide: true, headerBack: true }));
  const input = dialog.querySelector('#backup-file');
  input.focus();
  const confirm = dialog.querySelector('#confirm-restore');
  const error = dialog.querySelector('[role="alert"]');
  let workspace = null;
  input.onchange = async () => {
    workspace = null;
    confirm.disabled = true;
    error.textContent = '';
    const file = input.files[0];
    if (!file) return;
    const text = await file.text().catch(() => null);
    if (!dialog.open || !input.isConnected || input.files[0] !== file) return;
    if (text === null) { error.textContent = t.backupUnreadable; return; }
    try { workspace = parseBackup(text); }
    catch (err) { error.textContent = err.message; return; }
    confirm.disabled = false;
  };
  confirm.onclick = () => {
    const result = writeWorkspace(workspace);
    if (!result.ok) {
      if (result.readOnly) {
        storageError = result.error;
        refreshStatus();
      }
      error.textContent = result.readOnly ? result.error : t.restoreFailed;
      return;
    }
    storageError = '';
    state = workspace;
    toast = null;
    closeDialog(true);
    renderApp();
    focusCategory();
    announce(t.backupRestored);
  };
}
function animateCompletion(task, listId, nextId, height) {
  const list = app.querySelector(`[data-list="${listId}"]`);
  const activeTasks = list.querySelector('.task-list');
  const destination = list.querySelector(`.completed-task-list [data-task="${task.dataset.task}"]`);
  const section = destination.closest('.completed-section');
  const completedCount = destination.parentElement.childElementCount;
  const label = section.querySelector('.completed-label');
  destination.hidden = true;
  label.textContent = p.completed(completedCount - 1);

  const exit = document.createElement('div');
  exit.className = 'task-completing';
  exit.inert = true;
  exit.setAttribute('aria-hidden', 'true');
  task.removeAttribute('data-task');
  task.classList.remove('task-reopening');
  task.classList.add('completed');
  exit.append(task);
  activeTasks.insertBefore(exit, nextId ? activeTasks.querySelector(`[data-task="${nextId}"]`) : null);
  const holdDuration = 1200;
  const duration = holdDuration + 260;
  const animation = exit.animate([
    { height: `${height}px`, opacity: 1 },
    { height: `${height}px`, opacity: 1, offset: holdDuration / duration, easing: 'cubic-bezier(.4,0,.2,1)' },
    { height: '0px', opacity: 0 },
  ], { duration, fill: 'forwards' });
  const settle = (fadeIn = false) => {
    if (settleTaskStatus !== settle) return;
    settleTaskStatus = null;
    exit.remove();
    destination.hidden = false;
    label.textContent = p.completed(completedCount);
    animation.cancel();
    if (fadeIn && section.open && !reduce.matches) {
      destination.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 280, easing: 'ease-out' });
    }
  };
  settleTaskStatus = settle;
  animation.finished.then(() => settle(true), () => settle());
}

function animateTaskStatus(task, done) {
  if (reduce.matches) return;
  settleTaskStatus?.();
  const effect = done ? 'task-completing' : 'task-reopening';
  task.classList.add(effect);
  const animation = done ? task.getAnimations().find(animation => animation.animationName === 'completion-glow')
    : task.animate([
      { opacity: .78, translate: '0 6px' },
      { opacity: 1, translate: '0 0' },
    ], { duration: 420, easing: 'cubic-bezier(.2,.8,.2,1)' });
  const settle = () => {
    if (settleTaskStatus !== settle) return;
    settleTaskStatus = null;
    task.classList.remove(effect);
    animation?.cancel();
  };
  settleTaskStatus = settle;
  if (animation) animation.finished.then(settle, settle);
  else settle();
}

function reopenTask(listId, taskId) {
  const selector = `[data-task="${taskId}"]`;
  const focus = `${selector} input`;
  const previousToast = toast;
  if (toast?.taskId === taskId) toast = null;

  if (!dispatch({ type: 'task.toggle', listId, taskId }, { focus, message: t.taskReopened })) {
    toast = previousToast;
    const check = app.querySelector(focus);
    if (check) check.checked = true;
    return;
  }
  animateTaskStatus(app.querySelector(selector), false);
}

function toggleTask(task, completed, keyboard) {
  const { task: taskId, listId } = task.dataset;
  const list = current()?.lists.find(list => list.id === listId);
  if (!list?.tasks.some(item => item.id === taskId)) return;
  if (!completed) return reopenTask(listId, taskId);

  const peers = [...task.parentElement.querySelectorAll('[data-task]')];
  const index = peers.indexOf(task);
  const nextId = peers[index + 1]?.dataset.task;
  const adjacent = nextId || peers[index - 1]?.dataset.task;
  const height = reduce.matches ? 0 : task.offsetHeight;
  const listSelector = `[data-list="${listId}"]`;
  let fallback = `${listSelector} .completed-toggle`;
  if (height && !list.tasks.some(item => item.done)) {
    fallback = isAndroid || narrow.matches ? '.task-fab' : `${listSelector} [data-action="task.add"]`;
  }
  const focus = keyboard ? '#toast [data-action="task.undo-completion"]'
    : adjacent ? `[data-task="${adjacent}"] input` : fallback;

  const previousToast = toast;
  toast = { message: t.taskCompleted, undoAction: 'task.undo-completion', taskId };
  if (!dispatch({ type: 'task.toggle', listId, taskId }, { focus, message: t.taskCompletedWithUndo })) {
    toast = previousToast;
    task.querySelector('input').checked = false;
    return;
  }
  pulse();
  if (height) animateCompletion(task, listId, nextId, height);
}

function trackOverlayHistory() {
  if (android || historyBackPending || activeTaskScreen || !window.history
      || window.navigator?.userActivation?.hasBeenActive === false) return;
  if (!window.history.state?.noticasOverlay) {
    window.history.pushState({ ...window.history.state, noticasOverlay: true }, '');
  }
}

function hasBoardOverlay() {
  return dialog.open || categoryManager.open || menu || activeSearch();
}

function backFromScreen() {
  if (historyBackPending) return;
  historyBackPending = true;
  window.history.back();
}

function releaseOverlayHistory() {
  if (android || !window.history?.state?.noticasOverlay) return;
  // A menu action can close one overlay and open another in the same click.
  clearTimeout(overlayHistoryTimer);
  overlayHistoryTimer = setTimeout(() => {
    if (window.history.state?.noticasOverlay && !hasBoardOverlay()) backFromScreen();
  }, 0);
}

function openTaskScreen(card, { fromHistory = false } = {}) {
  if (!card || taskScreen.open || historyBackPending) return;
  activeInlineEdit?.();
  closeMenu(false);
  const { task: taskId, listId } = card.dataset;
  const category = current();
  const list = category?.lists.find(list => list.id === listId);
  const task = list?.tasks.find(item => item.id === taskId);
  if (!task) return;
  const categoryId = category.id;
  let activeListId = listId;
  const screen = showTaskScreen({
    dialog: taskScreen, list, task, lists: category.lists, dismissOnBackdrop,
    save: fields => dispatch({ type: 'task.edit', categoryId, listId: activeListId, taskId, ...fields },
      { render: false, message: 'Task updated.' }),
    move(destination) {
      if (!dispatch({ type: 'task.move', categoryId, listId: activeListId, taskId, toListId: destination.id, index: 0 },
        { render: false, message: p.taskMoved(destination.name) })) return false;
      activeListId = destination.id;
      return true;
    },
    onClose({ edited, action }) {
      activeTaskScreen = null;
      closeMenu(false);
      // An in-app dismissal must leave the task's history entry too.
      if (!android && window.history.state?.noticasTask === taskId) {
        backFromScreen();
      }
      if (edited) renderApp();
      const restored = app.querySelector(`[data-task="${taskId}"]`);
      if (restored && activeListId !== listId) revealTask(restored);
      if (action === 'delete') deleteTask(restored);
      else if (action === 'toggle' && restored) toggleTask(restored, !task.done, false);
      else restored?.querySelector(taskOpenSelector())?.focus({ preventScroll: true });
      sync?.wake();
    },
  });
  activeTaskScreen = { ...screen, taskId };
  if (!android && !fromHistory) {
    const { noticasOverlay, ...entry } = window.history.state || {};
    const method = noticasOverlay ? 'replaceState' : 'pushState';
    window.history[method]({ ...entry, noticasTask: taskId }, '');
  }
  refreshStatus();
}

function restoreTaskScreen() {
  const taskId = window.history?.state?.noticasTask;
  if (taskId === activeTaskScreen?.taskId) return;
  activeTaskScreen?.close();
  if (!taskId || dialog.open || categoryManager.open) return;
  const category = state.categories.find(cat => cat.lists.some(list => list.tasks.some(task => task.id === taskId)));
  if (!category) return;
  selectCategory(category.id, () => {
    settleTaskStatus?.();
    const card = app.querySelector(`[data-task="${taskId}"]`);
    if (!card) return;
    revealTask(card);
    openTaskScreen(card, { fromHistory: true });
  });
}

function restoreScreenFromHistory() {
  const closedInApp = historyBackPending;
  historyBackPending = false;
  clearTimeout(overlayHistoryTimer);
  if (!closedInApp && !window.history.state?.noticasOverlay && hasBoardOverlay()) {
    closeMenu(false);
    closeTaskSearch();
    if (dialog.open) closeDialog();
    if (!dialog.open && categoryManager.open) categoryManager.close();
  }
  restoreTaskScreen();
  if (hasBoardOverlay()) trackOverlayHistory();
}

function deleteTask(card) {
  if (!card) return;
  const { task: taskId, listId } = card.dataset;
  const task = current()?.lists.find(list => list.id === listId)?.tasks.find(item => item.id === taskId);
  if (!task) return;
  const previousToast = toast;
  toast = { message: p.deleted(task.title), undoAction: 'undo' };
  if (!dispatch({ type: 'task.delete', listId, taskId }, { message: toast.message, focus: '#toast [data-action="undo"]' })) {
    toast = previousToast;
  }
}

function undoCompletion() {
  const taskId = toast?.taskId;
  if (!taskId) return;
  const list = current()?.lists.find(list => list.tasks.some(task => task.id === taskId && task.done));
  if (list) return reopenTask(list.id, taskId);
  toast = null;
  renderApp();
}

function undo() {
  const deleted = state.trash.at(-1);
  if (!deleted) return;
  const previousToast = toast;
  toast = { message: p.restored(deleted.entity.name ?? deleted.entity.title), undoAction: 'undo' };
  if (!dispatch({ type: 'undo' }, { message: toast.message })) {
    toast = previousToast;
    return;
  }
  pulse();
  const restored = deleted.kind === 'task' && document.querySelector(`[data-task="${deleted.entity.id}"]`);
  const closed = restored && restored.closest('.completed-section:not([open])');
  const focus = deleted.kind === 'task' ? (closed ? closed.querySelector('summary') : restored?.querySelector('[data-field="title"]')) : deleted.kind === 'list' ? document.querySelector(`[data-list="${deleted.entity.id}"] [data-action="list.menu"]`) : null;
  if (deleted.kind === 'category') focusCategory();
  else focus?.focus();
}
notification.addEventListener('pointerenter', event => {
  if (event.pointerType !== 'mouse') return;
  notificationHovered = true;
  pauseCompletionToast();
});
notification.addEventListener('pointerleave', event => {
  if (event.pointerType !== 'mouse') return;
  notificationHovered = false;
  resumeCompletionToast();
});
notification.addEventListener('focusin', pauseCompletionToast);
notification.addEventListener('focusout', () => queueMicrotask(resumeCompletionToast));

document.addEventListener('contextmenu', event => {
  const tab = event.target.closest('.category-tab');
  if (!tab || event.defaultPrevented || event.pointerType === 'touch' || dragController?.isDragging()) return;
  event.preventDefault();
  showMenu('category', tab.dataset.id, tab, { x: event.clientX, y: event.clientY });
});
document.addEventListener('click', event => {
  const target = event.target.closest('[data-action]');
  if (dialog.open) trackOverlayHistory();
  if (!event.target.closest('.task-search,[data-action="search"]')) closeTaskSearch(false);
  if (menu && target !== menu.trigger && !menu.element.contains(event.target)) closeMenu(false);
  if (!target) {
    if (narrow.matches && !event.target.closest('a, button, input, label, textarea')) openTaskScreen(event.target.closest('[data-task]'));
    return;
  }
  dragController?.cancel();
  if (categoryManager.open) categoryManagerDrag?.cancel();
  const action = target.dataset.action;
  const id = target.dataset.id;
  const task = target.closest('[data-task]');
  switch (action) {
    case 'search':
      if (!closeTaskSearch()) showTaskSearch(target);
      break;
    case 'search.open': openSearchResult(target.dataset); break;
    case 'category.picker': showMenu('category-picker', null, target); break;
    case 'category.select': selectCategory(id); break;
    case 'category.add': categoryNameDialog(); break;
    case 'category.manage': editCategories(); break;
    case 'category.manage-close': categoryManager.close(); break;
    case 'category.rename': categoryNameDialog(id, target); break;
    case 'board.scroll': boardNavigation?.move(Number(target.dataset.direction)); break;
    case 'list.select': showList(id, { animate: true }); break;
    case 'list.add': addList(); break;
    case 'list.rename': editListTitle(id); break;
    case 'list.undo-move': undoListMove(); break;
    case 'list.menu': showMenu('list', id, target); break;
    case 'list.move-picker': showMenu('category-picker', id, menu.trigger); break;
    case 'list.move-to-category': moveListToCategory(target.dataset.listId, id); break;
    case 'category.delete': removeEntity('category', id, target); break;
    case 'list.delete': removeEntity('list', id); break;
    case 'list.delete-completed': deleteCompletedTasks(id); break;
    case 'task.add': {
      if (id) addTask(id);
      else composeTask(app.querySelector('.list-tab[aria-current]')?.dataset.id, target);
      break;
    }
    case 'task.menu':
    case 'task.screen-menu': showMenu('task', null, target); break;
    case 'task.delete':
      if (menu?.trigger.closest('#task-screen')) {
        closeMenu();
        activeTaskScreen?.close('delete');
      } else deleteTask(menu?.trigger.closest('[data-task]'));
      break;
    case 'task.open': openTaskScreen(task); break;
    case 'task.inline': editTaskField(target); break;
    case 'task.toggle': toggleTask(task, target.checked, event.detail === 0); break;
    case 'task.undo-completion': undoCompletion(); break;
    case 'undo': undo(); break;
    case 'toast.close':
      toast = null;
      renderToast();
      settingsTrigger()?.focus();
      break;
    case 'backup.export':
      activeInlineEdit?.();
      downloadBackup(serializeBackup(state));
      break;
    case 'backup.restore': showBackupRestore(); break;
    case 'settings.highlight': showColourSettings(highlightPreference, action); break;
    case 'settings.avatar': showColourSettings(avatarPreference, action); break;
    case 'sync': {
      const fromSettings = dialog.contains(target);
      const returnTo = fromSettings ? dialogReturn : target;
      const openPairing = content => openDialog(content, returnTo, 'forward');
      activeInlineEdit?.();
      showSyncDialog({
        sync, workspace: state, dialog, close: closeDialog, download: downloadBackup, dismissOnBackdrop,
        open: content => openDialog(content, returnTo, fromSettings && target.isConnected ? 'forward' : undefined),
        back: fromSettings ? () => settings('sync') : null,
        restore: content => openDialog(content, returnTo, 'back'),
        pair: back => showPairingCode({ client: account.client, sync, dialog, open: openPairing, close: closeDialog, back, announce }),
        scan: back => showPairingScanner({
          dialog, open: openPairing, close: closeDialog, back, approve: account.showPairingApproval,
        }),
      });
      break;
    }
    case 'settings': settings(); break;
    case 'account.switch':
      account.showSwitcher({
        dialog,
        open: (content, direction) => openDialog(content, dialogReturn, direction),
        back: () => settings('account.switch'),
      });
      break;
    case 'account.signOut': signOut(); break;
    case 'dialog.close': dismissDialog(); break;
    case 'dialog.keep': dialog.querySelector('.discard-prompt')?.remove(); dialog.querySelector('input,textarea')?.focus(); break;
    case 'dialog.discard': closeDialog(true); break;
    case 'retry': persist(); announce(storageError || t.saved); break;
  }
});
document.addEventListener('keydown', event => {
  if (dialog.open) trackOverlayHistory();
  if (!event.defaultPrevented && !event.isComposing && !event.altKey && !event.shiftKey
      && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k'
      && !dialog.open && !categoryManager.open && !taskScreen.open && !dragController?.isDragging()) {
    const trigger = app.querySelector('[data-action="search"]');
    if (!trigger) return;
    event.preventDefault();
    const search = activeSearch();
    if (search) search.querySelector('input').focus({ preventScroll: true });
    else showTaskSearch(trigger);
    return;
  }
  if (event.key === 'Escape' && !event.isComposing && closeTaskSearch()) {
    event.preventDefault();
    return;
  }
  if (dialog.open && dialog.contains(event.target) && (event.ctrlKey || event.metaKey) && event.key === 'Enter') {
    event.preventDefault();
    dialog.querySelector('form')?.requestSubmit();
  }
  if (!dialog.open && !dragController?.isDragging() && event.target.matches('.category-tab')
      && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
    event.preventDefault();
    showMenu('category', event.target.dataset.id, event.target);
  } else if (menu) {
    const items = [...menu.element.querySelectorAll('button:not(:disabled)')]; const index = items.indexOf(document.activeElement);
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault(); items[event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
    } else if (event.key === 'Escape' || event.key === 'Tab') { if (event.key === 'Escape') event.preventDefault(); closeMenu(); }
  } else if (!dialog.open && event.target.matches('.category-tab')
      && (['Home', 'End'].includes(event.key)
        || (['ArrowLeft', 'ArrowRight'].includes(event.key) && event.target.matches(keyboardFocus)))) {
    event.preventDefault();
    const index = state.categories.findIndex(c => c.id === event.target.dataset.id);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? state.categories.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + state.categories.length) % state.categories.length;
    selectCategory(state.categories[next].id);
  } else if (!dialog.open && !categoryManager.open && !taskScreen.open && !dragController?.isDragging()) {
    boardNavigation?.handleKey(event);
  }
});
dismissOnBackdrop(dialog, dismissDialog, () => !dialog.querySelector('#task-discard-confirmation[open]')
  && dialog.querySelector(':scope > :is(.compact-dialog,.task-composer,.list-reorder)'));
dismissOnBackdrop(categoryManager, () => categoryManager.close());
dialog.addEventListener('cancel', event => { event.preventDefault(); dismissDialog(); });
categoryManager.addEventListener('close', () => {
  categoryManagerDrag?.cancel();
  categoryManagerDrag = null;
  categoryPickerTrigger()?.focus({ preventScroll: true });
});
for (const surface of [dialog, categoryManager]) surface.addEventListener('close', releaseOverlayHistory);
function saveOpenEdits() {
  activeInlineEdit?.();
  activeTaskScreen?.save();
}
window.addEventListener('pagehide', saveOpenEdits);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) return;
  if (android || narrow.matches) saveOpenEdits();
  else activeTaskScreen?.save();
});
window.addEventListener('resize', () => {
  cancelDialogMotion();
  settleBoardCrossfade?.();
  boardNavigation?.cancel();
  listNavigation?.cancel();
  dragController?.cancel();
  categoryManagerDrag?.cancel();
  listReorderDrag?.cancel();
  closeMenu(false, { animate: false });
  labelCategoryPanel();
  if (listNavigation) restoreActiveList(state.selectedId, app.querySelector('.list-tab[aria-current]')?.dataset.id);
  if (dialog.open && dialog.classList.contains('settings-dialog')) positionSettings();
});
reduce.addEventListener?.('change', cancelDialogMotion);
document.addEventListener('scroll', event => {
  if (menu && !menu.element.contains(event.target)) closeMenu(false, { animate: false });
}, true);
window.addEventListener('storage', event => {
  if (event.storageArea !== storage) return;
  for (const preference of colourPreferences) {
    if (event.key === preference.key || event.key === null) restoreColour(preference);
  }
  const keys = sync ? [sync.storageKey, sync.legacyKey] : [STORAGE_KEY];
  if (event.key !== null && !keys.includes(event.key)) return;
  if (sync) sync.stale();
  else loaded.readOnly = true;
  storageError = STORAGE_CONFLICT;
  refreshStatus();
  announce(storageError);
});
colourPreferences.forEach(restoreColour);
renderApp();
if (loaded?.fresh) persist();
if (!android) {
  window.addEventListener('popstate', restoreScreenFromHistory);
  restoreTaskScreen();
}
if (sync) {
  account.prepareSwitch = () => { saveOpenEdits(); return state === sync.workspace; };
  account.closeWorkspace = () => { saveOpenEdits(); sync.stop(); };
  sync.start();
  account.showPairingApproval = request => {
    const activeDialog = [dialog, categoryManager, taskScreen].find(surface => surface?.open);
    if (activeDialog) {
      activeDialog.addEventListener('close', () => account.showPairingApproval(request), { once: true });
    } else if (account.id) {
      showPairingApproval({ client: account.client, sync, request, dialog, open: openDialog });
    }
  };
  if (account.pairingRequest) {
    account.showPairingApproval(account.pairingRequest);
    account.pairingRequest = null;
  }
  window.addEventListener('online', () => sync.wake());
  window.addEventListener('offline', () => sync.wake());
  for (const modal of [dialog, categoryManager]) modal.addEventListener('close', () => sync.wake());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) sync.wake(); });
  setInterval(() => { if (!document.hidden) sync.wake(); }, 20000);
}

if (android) window.noticasBack = () => {
  const recoveryConfirmation = document.querySelector('#recovery-confirmation[open]');
  if (dragController?.isDragging()) dragController.cancel();
  else if (categoryManagerDrag?.isDragging()) categoryManagerDrag.cancel();
  else if (listReorderDrag?.isDragging()) listReorderDrag.cancel();
  else if (recoveryConfirmation) recoveryConfirmation.close();
  else if (dialog.open) {
    const back = dialog.querySelector('[data-action="dialog.back"]');
    if (back) back.click();
    else dismissDialog();
  } else if (categoryManager.open) categoryManager.close();
  else if (menu) closeMenu();
  else if (activeTaskScreen) activeTaskScreen.back();
  else if (activeInlineEdit) activeInlineEdit({ focus: true });
  else return closeTaskSearch();
  return true;
};

android?.readyForShares(showSharedTask);
if (!android && account.id && 'caches' in window && 'locks' in navigator) {
  const receiveShare = () => receiveWebShare(showSharedTask, () => {
    const message = 'Share unavailable. Share the text or link again to add it to Noticas.';
    toast = { message };
    renderToast();
    announce(message);
  });
  window.addEventListener('hashchange', receiveShare);
  receiveShare();
}

function showSharedTask(text, finishShare) {
  const activeDialog = [dialog, categoryManager, taskScreen].find(surface => surface?.open);
  if (activeDialog) {
    activeDialog.addEventListener('close', () => showSharedTask(text, finishShare), { once: true });
    return;
  }
  activeInlineEdit?.();
  showSharedTaskDialog({
    text, finishShare, state, category: current(), dialog, openDialog,
    trackChanges: isDirty => { dialogDirty = isDirty; },
    saveTask(next, id) {
      const result = writeWorkspace(next);
      if (!result.ok) return result;
      state = next;
      storageError = '';
      closeDialog(true);
      renderApp();
      const card = document.querySelector(`[data-task="${id}"]`);
      if (card) showList(card.dataset.listId);
      card?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      card?.focus({ preventScroll: true });
      announce('Task added.');
      return result;
    },
  });
}
