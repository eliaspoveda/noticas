import {
  transition, taskCount, uid, load, save, serializeBackup, parseBackup, STORAGE_CONFLICT, STORAGE_KEY, createSync,
} from './core.js';
import { copy as t, phrases as p, escapeHTML as e } from './text.js';
import { icon } from './icons.js';
import { button, iconButton, dialogHeading, taskHTML, taskDraftHTML, taskFieldHTML, taskToggleLabel, toastHTML, workspaceHTML } from './view.js';
import { animateColumnReturn, attachCategoryDrag, attachColumnDrag, attachTabDrag } from './drag.js';
import { attachTaskDrag } from './task-drag.js';
import { account } from './account.js';
import { showSyncDialog } from './sync-dialog.js';
import { showPairingApproval, showPairingCode } from './pairing-dialog.js';
import { showPairingScanner } from './qr-camera.js';
import { androidHaptic, exportToFiles, readyForShares, sharedTask } from './android-platform.js';

let storage;
try { storage = window.localStorage; } catch { storage = { getItem() { throw new Error(); } }; }
const sync = account.client ? createSync({
  storage, owner: account.id, client: account.client,
  canApply: () => !activeInlineEdit && !menu && !dialog.open && !categoryManager.open && !dragController?.isDragging(),
  applyWorkspace(workspace) { state = workspace; toast = null; renderApp(); },
  changed: refreshStatus,
}) : null;
const loaded = sync ? null : load(storage);
let state = sync?.workspace || loaded.state;
let storageError = sync?.error || loaded?.error || '';
let menu = null;
let toast = null;
let dialogReturn = null;
let dialogDirty = () => false;
let dragController;
let settleColumnReturn;
let settleTaskStatus;
let categoryManagerDrag;
let activeInlineEdit = null;
const expandedCompleted = new Set();
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
const dragFeedback = { reducedMotion: () => reduce.matches, announce, pulse };
const app = document.querySelector('#app');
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
document.querySelector('#inline-edit-help').textContent = t.inlineHelp;
document.querySelector('#task-move-help').textContent = t.taskMoveHelp;
document.querySelector('#column-move-help').textContent = t.columnMoveHelp;
const current = () => state.categories.find(c => c.id === state.selectedId);
let announceTimer;
function announce(text) {
  const live = document.querySelector('#category-manager[open] [role="status"]') || document.querySelector('#announcer');
  live.textContent = '';
  clearTimeout(announceTimer);
  announceTimer = setTimeout(() => { live.textContent = text; }, 35);
}
function pulse(ms = 10) {
  if (state.haptics && document.visibilityState === 'visible') {
    try { if (!androidHaptic()) navigator.vibrate?.(ms); } catch { /* Haptics are never required for an interaction. */ }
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
  const transferringColumn = action.type === 'column.move' && action.toCategoryId && !action.selectDestination;
  const layoutSelector = undoKind === 'task' ? '[data-task]'
    : transferringColumn ? '.column, .add-column-tile'
    : action.type === 'column.delete' || undoKind === 'column' ? '.column'
    : action.type === 'category.delete' || undoKind === 'category' ? '.category-tab' : null;
  const layoutId = el => el.dataset.task || el.dataset.column || el.dataset.category || el.dataset.action;
  const before = new Map(layoutSelector && !reduce.matches ? [...app.querySelectorAll(layoutSelector)].map(el => [layoutId(el), el.getBoundingClientRect()]) : []);
  try { state = transition(state, action); persist(action.type === 'category.select'); }
  catch (error) { announce(error.message); return false; }
  if (render) renderApp(focus);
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
  for (const selector of ['#storage-warning', '#category-manager-warning']) {
    const warning = document.querySelector(selector);
    if (warning) { warning.hidden = !message; warning.innerHTML = `<span>${e(message || '')}</span>${(sync?.readOnly ?? loaded?.readOnly) ? '' : button('retry', 'Try saving again', null, 'text-button')}`; }
  }
  refreshSyncStatus();
}
function refreshSyncStatus() {
  if (!sync) return;
  const control = app.querySelector('[data-action="sync"]');
  if (!control) return;
  const { label, mode } = sync.status;
  control.dataset.mode = mode;
  const status = control.querySelector('[role="status"]');
  if (status.textContent !== label) status.textContent = label;
}
function focusCategory(id = state.selectedId) {
  const tab = document.querySelector(`#category-tab-${id}`);
  if (tab) {
    tab.focus({ preventScroll: true });
    tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  } else document.querySelector('[data-action="category.menu"]')?.focus({ preventScroll: true });
}
function selectCategory(id) {
  closeMenu(false);
  if (id === state.selectedId) { focusCategory(id); return; }
  const cat = state.categories.find(c => c.id === id);
  if (!cat) return;
  const previousUnderline = !reduce.matches && document.querySelector('.category-tabs .category-underline')?.getBoundingClientRect();
  dragController?.cancel();
  if (!toast?.columnMove) toast = null;
  dispatch({ type: 'category.select', categoryId: id }, { message: p.selected(cat.name) });
  const board = document.querySelector('#board'); board.scrollLeft = 0; board.scrollTop = 0;
  if (!reduce.matches) board.animate([{ opacity: .3, transform: 'translateY(5px)' }, { opacity: 1, transform: 'translateY(0)' }], { duration: 180 });
  focusCategory(id);
  if (previousUnderline?.width) {
    const underline = document.querySelector('.category-tabs .category-underline');
    const next = underline.getBoundingClientRect();
    if (next.width) {
      underline.animate([
        { transform: `translateX(${previousUnderline.left - next.left}px) scaleX(${previousUnderline.width / next.width})` },
        { transform: 'none' },
      ], { duration: 220, easing: 'cubic-bezier(.2,.8,.2,1)' });
    }
  }
}
function moveCategory(categoryId, index, { render = true } = {}) {
  const from = state.categories.findIndex(c => c.id === categoryId);
  if (from < 0 || from === index) return;
  const { name } = state.categories[from];
  dispatch({ type: 'category.move', categoryId, index }, { render, message: p.position(name, index, state.categories.length) });
}
function updateTaskLabels(card, task) {
  const toggleLabel = taskToggleLabel(task);
  card.querySelector('.task-check').title = toggleLabel;
  card.querySelector('[data-action="task.toggle"]').setAttribute('aria-label', toggleLabel);
  for (const trigger of card.querySelectorAll('[data-action="task.inline"]')) {
    trigger.setAttribute('aria-label', p.editField(trigger.dataset.field, task.title));
  }
  card.setAttribute('aria-label', p.dragTask(task.title));
}
function resizeTaskInput(input) {
  input.style.height = '0';
  input.style.height = `${input.scrollHeight}px`;
}
function handleTaskEditKey(event, finish) {
  if (event.isComposing) return;
  if (event.key === 'Escape' || event.key === 'Enter') {
    event.preventDefault();
    event.stopPropagation();
    finish(event.key === 'Escape' ? { cancel: true, focus: true } : { submit: true });
  }
}
function watchTaskEdit(inputs, finish) {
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
    input.addEventListener('keydown', event => handleTaskEditKey(event, finish), { signal });
  }
  return events;
}
function editTaskField(trigger, { hideOutline = false } = {}) {
  activeInlineEdit?.();
  const card = trigger.closest('[data-task]');
  const columnId = card.dataset.columnId, taskId = card.dataset.task, categoryId = state.selectedId;
  const findTask = () => state.categories.find(c => c.id === categoryId)?.columns.find(c => c.id === columnId)?.tasks.find(task => task.id === taskId);
  const task = findTask(), field = trigger.dataset.field;
  if (!task) return;
  closeMenu(false);
  const element = trigger.closest('.task-field');
  const prompt = field === 'title' && !task.body ? card.querySelector('.task-description-prompt') : null;
  const description = prompt?.querySelector('textarea');
  const input = document.createElement('textarea');
  input.className = 'task-inline-input';
  if (hideOutline) input.classList.add('no-outline');
  input.rows = 1;
  input.maxLength = field === 'title' ? 300 : 10000;
  input.required = field === 'title';
  input.value = task[field];
  input.placeholder = field === 'body' ? t.bodyPlaceholder : t.titlePlaceholder;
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
    const body = description ? description.value.trim() : field === 'body' ? value : latest.body;
    if (!cancel && (title !== latest.title || body !== latest.body)) {
      if (!dispatch({ type: 'task.edit', categoryId, columnId, taskId, title, body }, { render: false, message: 'Task updated.' })) return;
    }
    activeInlineEdit = null;
    events.abort();
    if (invalid) showError(t.inlineTitleKept);
    const updated = findTask();
    element.outerHTML = taskFieldHTML(updated, field);
    if (prompt) {
      if (updated.body) prompt.outerHTML = taskFieldHTML(updated, 'body');
      else {
        prompt.inert = true;
        description.classList.remove('no-outline');
        description.value = '';
        resizeTaskInput(description);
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
  const events = watchTaskEdit(description ? [input, description] : [input], finish);
  if (prompt) {
    resizeTaskInput(description);
    description.addEventListener('mousedown', () => description.classList.add('no-outline'), { signal: events.signal });
    description.addEventListener('blur', () => description.classList.remove('no-outline'), { signal: events.signal });
    description.addEventListener('input', () => resizeTaskInput(description), { signal: events.signal });
    prompt.inert = false;
  }
  input.focus({ preventScroll: true });
  input.setSelectionRange(input.value.length, input.value.length);
  input.addEventListener('input', () => { clearError(); resizeTaskInput(input); });
}
function moveColumn(columnId, index) {
  const columns = current()?.columns ?? [];
  const from = columns.findIndex(col => col.id === columnId);
  if (from < 0 || from === index) return;
  dispatch({ type: 'column.move', columnId, index }, {
    render: false,
    message: p.position(columns[from].name, index, columns.length),
  });
}

function moveColumnToCategory(columnId, toCategoryId, arrival) {
  const source = current();
  const destination = state.categories.find(cat => cat.id === toCategoryId);
  const index = source?.columns.findIndex(col => col.id === columnId) ?? -1;
  if (!destination || source === destination || index < 0) return;

  const previousToast = toast;
  const message = p.columnMoved(source.columns[index].name, destination.name);
  const announcement = `${message} Undo is available.`;
  const moveToast = {
    message,
    arrival,
    undoAction: 'column.undo-move',
    columnMove: { columnId, categoryId: destination.id, toCategoryId: source.id, index },
  };
  toast = moveToast;
  if (!dispatch({
    type: 'column.move', columnId, categoryId: source.id, toCategoryId, index: destination.columns.length,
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

function undoColumnMove() {
  const move = toast?.columnMove;
  if (!move) return;
  const source = state.categories.find(cat => cat.id === move.categoryId);
  const destination = state.categories.find(cat => cat.id === move.toCategoryId);
  const column = source?.columns.find(col => col.id === move.columnId);
  const previousToast = toast;
  toast = null;
  if (!destination || !column) return renderToast();
  if (!dispatch({ type: 'column.move', ...move, selectDestination: true }, { message: p.columnMoved(column.name, destination.name) })) {
    toast = previousToast;
    return;
  }
  pulse();

  const board = app.querySelector('#board');
  board.focus({ preventScroll: true });
  const restored = board.querySelector(`[data-column="${column.id}"]`);
  if (!restored) return;
  restored.scrollIntoView({ block: 'start', inline: 'nearest', behavior: 'instant' });
  const handle = restored.querySelector('[data-drag]');
  const tab = app.querySelector(`#category-tab-${source.id}`);
  if (reduce.matches || !tab) return handle?.focus({ preventScroll: true });
  settleColumnReturn = animateColumnReturn(restored, tab, () => {
    settleColumnReturn = null;
    if (document.activeElement === board) handle?.focus({ preventScroll: true });
  });
}

function moveTask(taskId, columnId, toColumnId, index, done) {
  const columns = current()?.columns ?? [];
  const destination = columns.find(col => col.id === toColumnId);
  const source = columns.find(col => col.id === columnId);
  const task = source?.tasks.find(task => task.id === taskId);
  if (!destination || !task) return;
  const changesStatus = task.done !== done;
  if (!changesStatus && source === destination && source.tasks.filter(peer => peer.done === done).indexOf(task) === index) return;

  // The drag index is relative to the visible group. The saved array interleaves both groups.
  const rest = destination.tasks.filter(task => task.id !== taskId);
  const peers = rest.filter(peer => peer.done === done);
  const before = peers[index];
  const after = peers[index - 1];
  const savedIndex = before ? rest.indexOf(before) : after ? rest.indexOf(after) + 1 : rest.length;
  const message = changesStatus ? (done ? t.taskCompletedWithUndo : t.taskReopened)
    : p.taskPosition(destination.name, index, peers.length + 1);
  if (!dispatch({ type: 'task.move', taskId, columnId, toColumnId, index: savedIndex, done }, {
    render: false,
    message,
  }) || !changesStatus) return;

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
      settleColumnReturn?.();
      settleTaskStatus?.();
      closeMenu(false);
    },
  };
  drags.push(
    attachColumnDrag({ ...options, board, onDrop: moveColumn, categoryStrip: tabs, onCategoryDrop: moveColumnToCategory }),
    attachTaskDrag({ ...options, board, onDrop: moveTask }),
    attachTabDrag({ ...options, tabs, onDrop: (id, index) => moveCategory(id, index, { render: false }) }),
  );
  return {
    cancel() { for (const drag of drags) drag.cancel(); },
    isDragging: () => drags.some(drag => drag.isDragging()),
  };
}

function renderApp(focus = null) {
  settleColumnReturn?.();
  dragController?.cancel();
  for (const section of app.querySelectorAll('.completed-section')) {
    const id = section.closest('[data-column]').dataset.column;
    if (section.open && section.querySelector('[data-task]')) expandedCompleted.add(id);
    else expandedCompleted.delete(id);
  }
  const boardScroll = document.querySelector('#board')?.scrollLeft || 0;
  const boardTop = document.querySelector('#board')?.scrollTop || 0;
  const tabsScroll = document.querySelector('.category-tabs')?.scrollLeft || 0;
  const previousCategory = document.querySelector('.category-tab[aria-selected="true"]')?.dataset.id;
  closeMenu(false);
  const cat = current();
  settleTaskStatus?.();
  app.innerHTML = workspaceHTML(state, cat, expandedCompleted, Boolean(sync));
  renderToast();
  const board = document.querySelector('#board');
  const tabs = document.querySelector('.category-tabs');
  board.scrollLeft = boardScroll; board.scrollTop = boardTop;
  dragController = attachBoardDrags(board, tabs);
  tabs.scrollLeft = tabsScroll;
  if (state.selectedId !== previousCategory) document.querySelector(`#category-tab-${state.selectedId}`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  refreshStatus();
  if (focus) requestAnimationFrame(() => document.querySelector(focus)?.focus());
}
function renderToast() {
  const visibleToast = toast?.arrival ? null : toast;
  if (visibleToast) {
    const html = toastHTML(visibleToast, state.trash.length > 0);
    if (html !== renderedToastHTML) {
      notification.innerHTML = html;
      renderedToastHTML = html;
    }
  }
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

function closeMenu(restoreFocus = true) {
  if (!menu) return;
  menu.element.remove(); menu.trigger.setAttribute('aria-expanded', 'false');
  if (restoreFocus && menu.trigger.isConnected) menu.trigger.focus();
  menu = null;
}
function showMenu(kind, id, trigger, point) {
  const fromTab = trigger.matches('.category-tab');
  if (!fromTab && menu?.trigger === trigger) return closeMenu();
  closeMenu(false);
  const el = document.createElement('div'); el.className = 'popover-menu'; el.setAttribute('role', 'menu');
  const label = fromTab ? p.menu(trigger.querySelector('.category-name').textContent)
    : kind === 'category' ? 'Options' : 'Column options';
  el.setAttribute('aria-label', label);
  if (kind === 'category' && !fromTab) {
    el.innerHTML = button('category.add', t.newCategory, null, '', 'role="menuitem"')
      + button('category.manage', t.editCategories, null, '', 'role="menuitem"') + '<div class="menu-divider"></div>';
    if (state.trash.length) el.innerHTML += button('undo', 'Undo last deletion', null, '', 'role="menuitem"');
    el.innerHTML += button('backup.export', t.exportBackup, null, '', 'role="menuitem"')
      + button('backup.restore', t.restoreBackup, null, '', 'role="menuitem"')
      + '<div class="menu-divider"></div>' + button('settings', t.settings, null, '', 'role="menuitem"');
    if (account.signOut) {
      el.innerHTML += button('pair.scan', 'Scan pairing code', null, '', 'role="menuitem"')
        + button('account.signOut', t.signOut, null, '', 'role="menuitem"');
    }
  } else if (id) {
    el.innerHTML = button(`${kind}.rename`, 'Rename', null, '', `role="menuitem" data-id="${id}"`)
      + '<div class="menu-divider"></div>' + button(`${kind}.delete`, `Delete ${kind}`, null, 'danger-text', `role="menuitem" data-id="${id}"`);
  }
  document.body.append(el);
  const rect = trigger.getBoundingClientRect();
  const left = point?.x ?? (fromTab ? rect.left : rect.right - el.offsetWidth);
  const top = point?.y ?? rect.bottom + 6;
  el.style.left = `${Math.max(8, Math.min(innerWidth - el.offsetWidth - 8, left))}px`;
  el.style.top = `${Math.max(8, Math.min(innerHeight - el.offsetHeight - 8, top))}px`;
  menu = { element: el, trigger };
  trigger.setAttribute('aria-expanded', 'true');
  el.querySelector('button:not(:disabled)')?.focus();
}
function renderCategoryManager(focusId, action) {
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
  categoryManager.innerHTML = `<div class="dialog-heading"><h2 id="category-manager-title" tabindex="-1">${t.editCategories}</h2>${iconButton('category.manage-close', t.close, 'close')}</div>
    <p class="dialog-description">${t.editCategoriesHelp}</p>
    <div id="category-manager-warning" role="alert" hidden></div>
    <div class="category-manager-categories"></div>
    <p class="sr-only" id="category-manager-drag-help">${t.categoryMoveHelp}</p>
    <div class="sr-only" role="status" aria-live="polite" aria-atomic="true"></div>`;
  renderCategoryManager();
  refreshStatus();
  categoryManager.showModal();
  categoryManager.querySelector('#category-manager-title').focus();
}
function openDialog(content, returnTo) {
  dialogReturn = menu?.trigger || returnTo || document.activeElement;
  closeMenu(false);
  dialog.innerHTML = content;
  dialogDirty = () => false;
  dialog.showModal();
}
function closeDialog(force = false) {
  if (!force && dialogDirty()) {
    const existing = dialog.querySelector('.discard-prompt');
    if (existing) return;
    const warning = document.createElement('div'); warning.className = 'discard-prompt'; warning.setAttribute('role', 'group'); warning.setAttribute('aria-label', t.discardTitle);
    warning.innerHTML = `<strong>${t.discardTitle}</strong><p>${t.discardBody}</p><div>${button('dialog.keep', t.keepEditing, null, 'secondary-button')}${button('dialog.discard', t.discard, null, 'danger-button')}</div>`;
    dialog.append(warning); warning.querySelector('button').focus(); return;
  }
  dialog.close(); dialogDirty = () => false;
  if (dialogReturn?.isConnected && !dialogReturn.closest('[inert]')) dialogReturn.focus({ preventScroll: true });
  else document.querySelector('#main')?.focus({ preventScroll: true });
}
function nameDialog(kind, id = null, returnTo) {
  const entity = kind === 'category' ? state.categories.find(c => c.id === id) : current()?.columns.find(c => c.id === id);
  const original = entity?.name || '';
  const heading = entity ? (kind === 'category' ? t.renameCategory : t.renameColumn) : (kind === 'category' ? t.newCategory : t.addColumn);
  const compact = kind === 'column' && !entity;
  openDialog(`<form${compact ? ' class="compact-name-form"' : ''}>${dialogHeading(compact ? null : kind === 'category' ? 'folder' : 'panel')}<h2 id="dialog-title"${compact ? ' class="sr-only"' : ''}>${heading}</h2><label class="field-label" for="name">${t.name}</label><input id="name" name="name" required maxlength="100" value="${e(original)}" autocomplete="off" placeholder="${kind === 'category' ? 'e.g. A side project' : 'e.g. Things to explore'}"><div class="dialog-actions">${button('dialog.close', t.cancel, null, 'secondary-button')}<button class="primary-button" type="submit">${entity ? t.save : heading}</button></div></form>`, returnTo);
  const input = dialog.querySelector('#name'); input.focus(); input.select();
  dialogDirty = () => input.value !== original;
  dialog.querySelector('form').onsubmit = event => {
    event.preventDefault();
    if (!input.value.trim()) { input.setCustomValidity('Please enter a name.'); input.reportValidity(); return; }
    const name = input.value.trim();
    closeDialog(true);
    const catId = kind === 'category' ? id : state.selectedId;
    dispatch({ type: `${kind}.${entity ? 'rename' : 'add'}`, name, categoryId: catId, columnId: id }, { message: entity ? p.renamed(name) : p.created(name) });
    if (kind === 'category' && categoryManager.open) {
      renderCategoryManager(id, 'category.rename');
    } else if (kind === 'category') {
      focusCategory(entity?.id ?? state.selectedId);
    } else {
      const targetId = id || current().columns.at(-1).id;
      document.querySelector(`[data-column="${targetId}"] [data-action="column.menu"]`)?.focus();
    }
  };
  input.oninput = () => input.setCustomValidity('');
}
function addTask(colId) {
  const col = current()?.columns.find(c => c.id === colId);
  if (!col) return;
  activeInlineEdit?.();
  closeMenu(false);
  const id = uid(), categoryId = state.selectedId;
  const list = document.querySelector(`[data-column="${colId}"] .task-list`);
  list.insertAdjacentHTML('afterbegin', taskDraftHTML());
  const card = list.firstElementChild;
  const titleInput = card.querySelector('[name="title"]');
  const bodyInput = card.querySelector('[name="body"]');
  function finish({ cancel = false, focus = false, submit = false } = {}) {
    if (activeInlineEdit !== finish) return;
    const title = titleInput.value.trim(), body = bodyInput.value.trim();
    const saveDraft = !cancel && Boolean(title);
    if (saveDraft && !dispatch({ type: 'task.add', categoryId, columnId: colId, id, title, body }, { render: false, message: 'Task added.' })) return;
    activeInlineEdit = null;
    events.abort();
    if (saveDraft) {
      card.outerHTML = taskHTML({ id, title, body, done: false }, colId);
      if (focus) list.querySelector(`[data-task="${id}"] [data-field="title"]`)?.focus({ preventScroll: true });
    } else {
      card.remove();
      if (focus || submit) document.querySelector(`[data-column="${colId}"] [data-action="task.add"]`)?.focus({ preventScroll: true });
      if (cancel) announce(t.inlineCancelled);
    }
  }
  activeInlineEdit = finish;
  const events = watchTaskEdit([titleInput, bodyInput], finish);
  for (const input of [titleInput, bodyInput]) {
    resizeTaskInput(input);
    input.addEventListener('input', () => resizeTaskInput(input));
  }
  card.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  titleInput.focus({ preventScroll: true });
}
function removeEntity(kind, id, returnTo) {
  const cat = kind === 'category' ? state.categories.find(c => c.id === id) : current();
  const col = kind === 'column' ? cat?.columns.find(c => c.id === id) : null;
  const entity = kind === 'category' ? cat : col;
  if (!entity) return;
  const doRemove = () => {
    if (dialog.open) closeDialog(true);
    toast = { message: p.deleted(entity.name), undoAction: 'undo' };
    const index = state.categories.indexOf(cat);
    dispatch({ type: `${kind}.delete`, categoryId: cat.id, columnId: col?.id }, { message: toast.message });
    if (kind === 'category' && categoryManager.open) {
      const next = state.categories[index] || state.categories.at(-1);
      renderCategoryManager(next?.id, 'category.delete');
    } else if (kind === 'category') focusCategory();
    else document.querySelector('[data-action="column.add"]')?.focus({ preventScroll: true });
  };
  if (kind === 'column' ? col.tasks.length === 0 : cat.columns.length === 0) return doRemove();
  openDialog(`${dialogHeading('trash', true)}<h2 id="dialog-title">${e(p.deleteTitle(kind, entity.name))}</h2><p class="dialog-description">${p.deleteScope(kind, cat.columns.length, kind === 'category' ? taskCount(cat) : col.tasks.length)}</p><div class="dialog-actions">${button('dialog.close', t.cancel, null, 'secondary-button')}<button type="button" class="danger-button" id="confirm-delete">Delete ${kind}</button></div>`, returnTo);
  dialog.querySelector('[data-action="dialog.close"]').focus();
  dialog.querySelector('#confirm-delete').onclick = doRemove;
}
function settings() {
  const localDetail = sync
    ? 'Sync encrypts your workspace before upload. The local copy and JSON backups are plain text. Clearing the app’s storage removes this device’s copy and any edits waiting to sync.'
    : t.localDetail;
  openDialog(`${dialogHeading('settings')}<h2 id="dialog-title">${t.settings}</h2><p class="dialog-description">${t.preferencesBody}</p><label class="preference"><span><strong id="haptics-label">${t.haptics}</strong><small id="haptics-description">${t.hapticsDetail}</small></span><input type="checkbox" id="haptics-toggle" aria-labelledby="haptics-label" aria-describedby="haptics-description" ${state.haptics ? 'checked' : ''}></label><p class="settings-motion">${t.motion}</p><div class="settings-local"><strong>${t.local}</strong><p>${localDetail}</p><p>${t.undoDetail}</p></div><div class="dialog-actions">${button('dialog.close', t.close, null, 'primary-button')}</div>`);
  dialog.querySelector('#haptics-toggle').onchange = event => {
    dispatch({ type: 'haptics', enabled: event.target.checked }, { render: false, message: event.target.checked ? 'Haptic feedback enabled where supported.' : 'Haptic feedback disabled.' });
    if (event.target.checked) pulse();
  };
}
async function signOut() {
  activeInlineEdit?.();
  closeMenu();
  const error = await account.signOut();
  if (error) openDialog(`${dialogHeading('settings')}<h2 id="dialog-title">${t.signOutFailed}</h2>
    <p class="dialog-description">${t.signOutRetry}</p>
    <div class="dialog-actions">${button('dialog.close', t.close, null, 'primary-button')}</div>`);
}
function exportBackup() {
  activeInlineEdit?.();
  closeMenu();
  downloadBackup(serializeBackup(state));
}
function downloadBackup(backup, suffix = '') {
  const filename = `noticas-backup-${new Date().toISOString().slice(0, 10)}${suffix ? '-' + suffix : ''}.json`;
  if (exportToFiles(backup, filename)) return;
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
function restoreBackup() {
  openDialog(`${dialogHeading('folder')}<h2 id="dialog-title">${t.restoreBackup}</h2>
    <p id="restore-detail" class="dialog-description">${t.restoreDetail}</p>
    <label class="field-label" for="backup-file">${t.backupFile}</label>
    <input type="file" id="backup-file" accept=".json,application/json" aria-describedby="restore-detail">
    <div class="danger-text" role="alert"></div>
    <div class="dialog-actions">${button('dialog.close', t.cancel, null, 'secondary-button')}
      <button type="button" id="confirm-restore" class="danger-button" disabled>${t.restoreBackup}</button></div>`);
  const input = dialog.querySelector('#backup-file');
  const confirm = dialog.querySelector('#confirm-restore');
  const error = dialog.querySelector('[role="alert"]');
  let workspace = null;
  input.focus();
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
function animateCompletion(task, columnId, nextId, height) {
  const column = app.querySelector(`[data-column="${columnId}"]`);
  const list = column.querySelector('.task-list');
  const destination = column.querySelector(`.completed-task-list [data-task="${task.dataset.task}"]`);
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
  list.insertBefore(exit, nextId ? list.querySelector(`[data-task="${nextId}"]`) : null);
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

function reopenTask(columnId, taskId) {
  const selector = `[data-task="${taskId}"]`;
  const focus = `${selector} input`;
  const previousToast = toast;
  if (toast?.taskId === taskId) toast = null;

  if (!dispatch({ type: 'task.toggle', columnId, taskId }, { focus, message: t.taskReopened })) {
    toast = previousToast;
    const check = app.querySelector(focus);
    if (check) check.checked = true;
    return;
  }
  animateTaskStatus(app.querySelector(selector), false);
}

function toggleTask(task, completed, keyboard) {
  const { task: taskId, columnId } = task.dataset;
  const column = current()?.columns.find(col => col.id === columnId);
  if (!column?.tasks.some(item => item.id === taskId)) return;
  if (!completed) return reopenTask(columnId, taskId);

  const peers = [...task.parentElement.querySelectorAll('[data-task]')];
  const index = peers.indexOf(task);
  const nextId = peers[index + 1]?.dataset.task;
  const adjacent = nextId || peers[index - 1]?.dataset.task;
  const height = reduce.matches ? 0 : task.offsetHeight;
  const fallback = height && !column.tasks.some(item => item.done) ? '[data-action="task.add"]' : '.completed-toggle';
  const focus = keyboard ? '#toast [data-action="task.undo-completion"]'
    : adjacent ? `[data-task="${adjacent}"] input` : `[data-column="${columnId}"] ${fallback}`;

  const previousToast = toast;
  toast = { message: t.taskCompleted, undoAction: 'task.undo-completion', taskId };
  if (!dispatch({ type: 'task.toggle', columnId, taskId }, { focus, message: t.taskCompletedWithUndo })) {
    toast = previousToast;
    task.querySelector('input').checked = false;
    return;
  }
  pulse();
  if (height) animateCompletion(task, columnId, nextId, height);
}

function undoCompletion() {
  const taskId = toast?.taskId;
  if (!taskId) return;
  const column = current()?.columns.find(col => col.tasks.some(task => task.id === taskId && task.done));
  if (column) return reopenTask(column.id, taskId);
  toast = null;
  renderApp();
}

function undo() {
  const deleted = state.trash.at(-1); if (!deleted) return;
  toast = { message: p.restored(deleted.entity.name || deleted.entity.title), undoAction: 'undo' };
  dispatch({ type: 'undo' }, { message: toast.message }); pulse();
  const restored = deleted.kind === 'task' && document.querySelector(`[data-task="${deleted.entity.id}"]`);
  const closed = restored && restored.closest('.completed-section:not([open])');
  const focus = deleted.kind === 'task' ? (closed ? closed.querySelector('summary') : restored?.querySelector('[data-field="title"]')) : deleted.kind === 'column' ? document.querySelector(`[data-column="${deleted.entity.id}"] [data-action="column.menu"]`) : null;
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
  if (menu && target !== menu.trigger && !menu.element.contains(event.target)) closeMenu(false);
  if (!target) return;
  dragController?.cancel();
  if (categoryManager.open) categoryManagerDrag?.cancel();
  const action = target.dataset.action;
  const id = target.dataset.id;
  const task = target.closest('[data-task]');
  switch (action) {
    case 'category.select': selectCategory(id); break;
    case 'category.add': nameDialog('category'); break;
    case 'category.manage': editCategories(); break;
    case 'category.manage-close': categoryManager.close(); break;
    case 'category.rename': nameDialog('category', id, target); break;
    case 'column.add': nameDialog('column'); break;
    case 'column.rename': nameDialog('column', id); break;
    case 'column.undo-move': undoColumnMove(); break;
    case 'category.menu': showMenu('category', id, target); break;
    case 'column.menu': showMenu('column', id, target); break;
    case 'category.delete': removeEntity('category', id, target); break;
    case 'column.delete': removeEntity('column', id); break;
    case 'task.add': addTask(id); break;
    case 'task.inline': editTaskField(target, { hideOutline: event.detail > 0 }); break;
    case 'task.toggle': toggleTask(task, target.checked, event.detail === 0); break;
    case 'task.undo-completion': undoCompletion(); break;
    case 'undo': undo(); break;
    case 'toast.close':
      toast = null;
      renderToast();
      document.querySelector('.topbar [data-action="category.menu"]')?.focus();
      break;
    case 'backup.export': exportBackup(); break;
    case 'backup.restore': restoreBackup(); break;
    case 'sync':
      activeInlineEdit?.();
      showSyncDialog({
        sync, workspace: state, dialog, open: openDialog, close: closeDialog, download: downloadBackup, returnTo: target,
        pair: () => showPairingCode({ client: account.client, sync, dialog, open: html => openDialog(html, target), close: closeDialog, announce }),
      });
      break;
    case 'pair.scan':
      activeInlineEdit?.();
      showPairingScanner({ dialog, open: openDialog, close: closeDialog, approve: account.showPairingApproval });
      break;
    case 'settings': settings(); break;
    case 'account.signOut': signOut(); break;
    case 'dialog.close': closeDialog(); break;
    case 'dialog.keep': dialog.querySelector('.discard-prompt')?.remove(); dialog.querySelector('input,textarea')?.focus(); break;
    case 'dialog.discard': closeDialog(true); break;
    case 'retry': persist(); announce(storageError || t.saved); break;
  }
});
document.addEventListener('keydown', event => {
  if (dialog.open && (event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); dialog.querySelector('form')?.requestSubmit(); }
  if (!dialog.open && !dragController?.isDragging() && event.target.matches('.category-tab')
      && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
    event.preventDefault();
    showMenu('category', event.target.dataset.id, event.target);
  } else if (menu) {
    const items = [...menu.element.querySelectorAll('button:not(:disabled)')]; const index = items.indexOf(document.activeElement);
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault(); items[event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
    } else if (event.key === 'Escape' || event.key === 'Tab') { if (event.key === 'Escape') event.preventDefault(); closeMenu(); }
  } else if (!dialog.open && event.target.matches('.category-tab') && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
    event.preventDefault();
    const index = state.categories.findIndex(c => c.id === event.target.dataset.id);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? state.categories.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + state.categories.length) % state.categories.length;
    selectCategory(state.categories[next].id);
  }
});
dialog.addEventListener('cancel', event => { event.preventDefault(); closeDialog(); });
categoryManager.addEventListener('close', () => {
  categoryManagerDrag?.cancel();
  categoryManagerDrag = null;
  document.querySelector('[data-action="category.menu"]')?.focus({ preventScroll: true });
});
window.addEventListener('pagehide', () => activeInlineEdit?.());
document.addEventListener('visibilitychange', () => {
  if (document.hidden) activeInlineEdit?.();
});
window.addEventListener('resize', () => { dragController?.cancel(); categoryManagerDrag?.cancel(); closeMenu(false); });
document.addEventListener('scroll', () => { if (menu) closeMenu(false); }, true);
window.addEventListener('storage', event => {
  if (event.storageArea !== storage) return;
  const keys = sync ? [sync.storageKey, sync.legacyKey] : [STORAGE_KEY];
  if (event.key !== null && !keys.includes(event.key)) return;
  if (sync) sync.stale();
  else loaded.readOnly = true;
  storageError = STORAGE_CONFLICT;
  refreshStatus();
  announce(storageError);
});
renderApp();
if (loaded?.fresh) persist();
if (sync) {
  account.closeWorkspace = () => { activeInlineEdit?.(); sync.stop(); };
  sync.start();
  account.showPairingApproval = request => {
    const activeDialog = dialog.open ? dialog : categoryManager.open ? categoryManager : null;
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

window.noticasBack = () => {
  if (dragController?.isDragging()) dragController.cancel();
  else if (categoryManagerDrag?.isDragging()) categoryManagerDrag.cancel();
  else if (dialog.open) closeDialog();
  else if (categoryManager.open) categoryManager.close();
  else if (menu) closeMenu();
  else if (activeInlineEdit) activeInlineEdit({ focus: true });
  else return false;
  return true;
};

readyForShares(showSharedTask);

function showSharedTask(text, finishShare) {
  const activeDialog = dialog.open ? dialog : categoryManager.open ? categoryManager : null;
  if (activeDialog) {
    activeDialog.addEventListener('close', () => showSharedTask(text, finishShare), { once: true });
    return;
  }
  activeInlineEdit?.();
  const { title, body } = sharedTask(text);
  const groups = state.categories.filter(category => category.columns.length);
  const firstDestination = (current()?.columns.length ? current() : groups[0])?.columns[0]?.id;
  const destinations = groups.flatMap(category => category.columns.map(column => ({ categoryId: category.id, columnId: column.id })));
  const destinationPicker = destinations.length
    ? `<label class="field-label" for="share-destination">Save to</label>
      <select id="share-destination" name="destination">${groups.map(category => `<optgroup label="${e(category.name)}">${category.columns.map(column =>
        `<option value="${e(column.id)}"${column.id === firstDestination ? ' selected' : ''}>${e(column.name)}</option>`).join('')}</optgroup>`).join('')}</select>`
    : `${state.categories.length ? '' : '<label class="field-label" for="share-category">New category</label><input id="share-category" name="categoryName" maxlength="100" value="Inbox" required>'}
      <label class="field-label" for="share-column">New column${current() ? ` in ${e(current().name)}` : ''}</label>
      <input id="share-column" name="columnName" maxlength="100" value="To do" required>`;
  openDialog(`${dialogHeading('panel')}<h2 id="dialog-title">Add shared task</h2>
    <form class="share-form">
      <label class="field-label" for="share-title">Title</label>
      <input id="share-title" name="title" value="${e(title)}" maxlength="300" required>
      <label class="field-label" for="share-body">Description</label>
      <textarea id="share-body" name="body" maxlength="10000" rows="3">${e(body)}</textarea>
      ${destinationPicker}
      <p class="danger-text" role="alert"></p>
      <div class="dialog-actions">${button('dialog.close', t.cancel, null, 'secondary-button')}<button type="submit" class="primary-button">Add task</button></div>
    </form>`);
  const form = dialog.querySelector('form');
  const alert = form.querySelector('[role="alert"]');
  dialog.querySelector('[data-action="dialog.close"]').focus();
  const initial = new FormData(form);
  dialogDirty = () => [...new FormData(form)].some(([name, value]) => value !== initial.get(name));
  dialog.addEventListener('close', finishShare, { once: true });
  form.onsubmit = event => {
    event.preventDefault();
    try {
      const fields = new FormData(form);
      const target = destinations.find(item => item.columnId === fields.get('destination'));
      let next = state;
      let categoryId = target?.categoryId ?? current()?.id;
      const columnId = target?.columnId ?? uid();
      if (!categoryId) {
        categoryId = uid();
        next = transition(next, { type: 'category.add', id: categoryId, name: fields.get('categoryName') });
      }
      if (!target) next = transition(next, { type: 'column.add', categoryId, id: columnId, name: fields.get('columnName') });
      const id = uid();
      next = transition(next, { type: 'task.add', id, categoryId, columnId, title: fields.get('title'), body: fields.get('body') });
      next = transition(next, { type: 'category.select', categoryId });
      const result = writeWorkspace(next);
      if (!result.ok) {
        alert.textContent = result.error || 'The task could not be saved. Try again.';
        return;
      }
      state = next;
      storageError = '';
      closeDialog(true);
      renderApp();
      const card = document.querySelector(`[data-task="${id}"]`);
      card?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      card?.focus({ preventScroll: true });
      announce('Task added.');
    } catch (error) {
      alert.textContent = error.message;
    }
  };
}
