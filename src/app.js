import { transition, taskCount } from './model.js';
import { load, save } from './storage.js';
import { copy as t, phrases as p, escapeHTML as e, linkify } from './text.js';
import { icon } from './icons.js';
import { attachColumnDrag } from './drag.js';
import { attachTaskDrag } from './task-drag.js';

let storage;
try { storage = window.localStorage; } catch { storage = { getItem() { throw new Error(); } }; }
const loaded = load(storage);
let state = loaded.state;
let storageError = loaded.error || '';
let menu = null;
let toast = '';
let dialogReturn = null;
let dialogDirty = () => false;
let dragController;
let activeInlineEdit = null;
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
const app = document.querySelector('#app');
const dialog = document.querySelector('#editor');
document.querySelector('#inline-edit-help').textContent = t.inlineHelp;
const current = () => state.categories.find(c => c.id === state.selectedId);
const button = (action, label, glyph, cls = '', attrs = '') => `<button type="button" data-action="${action}" class="${cls}" ${attrs}>${glyph ? icon(glyph) : ''}<span>${e(label)}</span></button>`;
const iconButton = (action, label, glyph, attrs = '') => button(action, label, glyph, 'icon-button', `aria-label="${e(label)}" title="${e(label)}" ${attrs}`);
let announceTimer;
function announce(text) {
  const live = document.querySelector('#announcer');
  live.textContent = '';
  clearTimeout(announceTimer);
  announceTimer = setTimeout(() => { live.textContent = text; }, 35);
}
function pulse(ms = 10) {
  if (state.haptics && typeof navigator.vibrate === 'function' && document.visibilityState === 'visible') {
    try { navigator.vibrate(ms); } catch { /* Haptics are never required for an interaction. */ }
  }
}
function persist() {
  if (!loaded.readOnly) {
    const result = save(storage, state);
    storageError = result.ok ? '' : result.error;
  }
  refreshStatus();
}
function dispatch(action, { render = true, message = '', focus = null } = {}) {
  const layoutSelector = action.type === 'task.delete' || (action.type === 'undo' && state.trash.at(-1)?.kind === 'task') ? '[data-task]' : action.type === 'column.delete' || (action.type === 'undo' && state.trash.at(-1)?.kind === 'column') ? '.column' : action.type === 'category.delete' || action.type === 'undo' ? '.category-tab' : null;
  const before = new Map(layoutSelector && !reduce.matches ? [...document.querySelectorAll(layoutSelector)].map(el => [el.dataset.task || el.dataset.column || el.dataset.category, el.getBoundingClientRect()]) : []);
  try { state = transition(state, action); persist(); }
  catch (error) { announce(error.message); return false; }
  if (render) renderApp(focus);
  if (render && layoutSelector && !reduce.matches) for (const el of document.querySelectorAll(layoutSelector)) {
    const old = before.get(el.dataset.task || el.dataset.column || el.dataset.category);
    const rect = el.getBoundingClientRect();
    if (!old) el.animate([{ opacity: .4, transform: 'translateY(6px)' }, { opacity: 1, transform: 'translateY(0)' }], { duration: 200 });
    else if (old.top !== rect.top || old.left !== rect.left) el.animate([{ transform: `translate(${old.left - rect.left}px, ${old.top - rect.top}px)` }, { transform: 'translate(0,0)' }], { duration: 200, easing: 'cubic-bezier(.2,.8,.2,1)' });
  }
  if (message) announce(storageError ? `${message} ${storageError}` : message);
  return true;
}
function categoryIcon(category) {
  return category.name.toLowerCase() === 'work' ? 'work' : category.name.toLowerCase() === 'personal' ? 'personal' : 'folder';
}
function refreshStatus() {
  const warning = document.querySelector('#storage-warning');
  if (warning) { warning.hidden = !storageError; warning.innerHTML = `<span>${e(storageError)}</span>${loaded.readOnly ? '' : button('retry', 'Try saving again', null, 'text-button')}`; }
}
function categoryTabsHTML() {
  return `<div class="category-navigation">
    <div class="category-tabs" role="tablist" aria-label="Categories">${state.categories.map(c => `<button type="button" id="category-tab-${c.id}" class="category-tab" role="tab" aria-selected="${c.id === state.selectedId}" aria-controls="category-panel" tabindex="${c.id === state.selectedId ? 0 : -1}" data-action="category.select" data-id="${c.id}" data-category="${c.id}" title="${e(c.name)}">${icon(categoryIcon(c))}<span class="category-name">${e(c.name)}</span><small aria-label="${e(p.taskCount(taskCount(c)))}">${taskCount(c)}</small></button>`).join('')}</div>
    <div class="category-actions">${iconButton('category.add', t.newCategory, 'plus')}${current() ? iconButton('category.menu', p.menu(current().name), 'dots', `data-id="${state.selectedId}" aria-haspopup="menu" aria-expanded="false"`) : ''}</div>
  </div>`;
}
function focusCategory(id = state.selectedId) {
  const tab = document.querySelector(`#category-tab-${id}`);
  if (tab) {
    tab.focus({ preventScroll: true });
    tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  } else document.querySelector('[data-action="category.add"]')?.focus({ preventScroll: true });
}
function selectCategory(id) {
  if (id === state.selectedId) { focusCategory(id); return; }
  const cat = state.categories.find(c => c.id === id);
  if (!cat) return;
  dragController?.cancel(); toast = '';
  dispatch({ type: 'category.select', categoryId: id }, { message: p.selected(cat.name) });
  const board = document.querySelector('#board'); board.scrollLeft = 0; board.scrollTop = 0;
  if (!reduce.matches) board.animate([{ opacity: .3, transform: 'translateY(5px)' }, { opacity: 1, transform: 'translateY(0)' }], { duration: 180 });
  focusCategory(id);
}
function taskFieldHTML(task, field) {
  const tag = field === 'title' ? 'h3' : 'p';
  const label = p.editField(field, task.title);
  const content = task[field] ? linkify(task[field]) : `<span class="task-field-placeholder">${t.addDescription}</span>`;
  return `<${tag} class="task-field">${content}<button type="button" class="task-field-edit" data-action="task.inline" data-field="${field}" aria-label="${e(label)}" title="${e(label)}"></button></${tag}>`;
}
function updateTaskLabels(card, task) {
  const toggleLabel = task.done ? p.reopen(task.title) : p.complete(task.title);
  card.querySelector('.task-check').title = toggleLabel;
  card.querySelector('[data-action="task.toggle"]').setAttribute('aria-label', toggleLabel);
  for (const trigger of card.querySelectorAll('[data-action="task.inline"]')) {
    const label = p.editField(trigger.dataset.field, task.title);
    trigger.setAttribute('aria-label', label);
    trigger.title = label;
  }
  card.querySelector('[data-task-drag]').setAttribute('aria-label', p.dragTask(task.title));
  card.querySelector('[data-action="task.delete"]').setAttribute('aria-label', `Delete task: ${task.title}`);
}
function editTaskField(trigger, { select = false } = {}) {
  const card = trigger.closest('[data-task]');
  const columnId = card.dataset.columnId, taskId = card.dataset.task, categoryId = state.selectedId;
  const findTask = () => state.categories.find(c => c.id === categoryId)?.columns.find(c => c.id === columnId)?.tasks.find(task => task.id === taskId);
  const task = findTask(), field = trigger.dataset.field;
  if (!task) return;
  closeMenu(false);
  const element = trigger.closest('.task-field');
  const input = document.createElement('textarea');
  input.className = 'task-inline-input';
  input.rows = 1;
  input.maxLength = field === 'title' ? 300 : 10000;
  input.required = field === 'title';
  input.value = task[field];
  input.placeholder = field === 'body' ? t.addDescription : t.titlePlaceholder;
  input.setAttribute('aria-label', p.editField(field, task.title));
  input.setAttribute('aria-describedby', 'inline-edit-help');
  input.setAttribute('aria-keyshortcuts', 'Control+Enter Meta+Enter Escape');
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
  const resize = () => { input.style.height = '0'; input.style.height = `${input.scrollHeight}px`; };
  let finished = false;
  function finish({ cancel = false, focus = false } = {}) {
    if (finished) return;
    const latest = findTask();
    if (!latest) return;
    const value = input.value.trim();
    const invalid = !cancel && field === 'title' && !value;
    if (invalid && focus) { showError(t.inlineTitleRequired); return; }
    clearError();
    if (!cancel && !invalid && value !== latest[field]) {
      if (!dispatch({ type: 'task.edit', categoryId, columnId, taskId, title: latest.title, body: latest.body, [field]: value }, { render: false, message: 'Task updated.' })) return;
    }
    finished = true;
    if (activeInlineEdit === finish) activeInlineEdit = null;
    if (invalid) showError(t.inlineTitleKept);
    const updated = findTask();
    element.outerHTML = taskFieldHTML(updated, field);
    updateTaskLabels(card, updated);
    if (focus) card.querySelector(`[data-field="${field}"]`)?.focus({ preventScroll: true });
    if (cancel) announce(t.inlineCancelled);
  }
  clearError();
  activeInlineEdit = finish;
  element.classList.add('is-editing');
  element.replaceChildren(input);
  resize();
  input.focus({ preventScroll: true });
  if (select) input.select();
  else input.setSelectionRange(input.value.length, input.value.length);
  input.addEventListener('input', () => { clearError(); resize(); });
  input.addEventListener('blur', () => finish());
  input.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'Escape' || (event.key === 'Enter' && (event.ctrlKey || event.metaKey))) {
      event.preventDefault(); event.stopPropagation();
      finish({ cancel: event.key === 'Escape', focus: true });
    }
  });
}
function taskHTML(task, colId) {
  return `<article class="task ${task.done ? 'completed' : ''}" data-task="${task.id}" data-column-id="${colId}">
    <label class="task-check" title="${e(task.done ? p.reopen(task.title) : p.complete(task.title))}"><input type="checkbox" data-action="task.toggle" ${task.done ? 'checked' : ''} aria-label="${e(task.done ? p.reopen(task.title) : p.complete(task.title))}"><span>${icon('check')}</span></label>
    <div class="task-text">${taskFieldHTML(task, 'title')}${taskFieldHTML(task, 'body')}${task.done ? `<small class="done-label">${icon('check')} Completed</small>` : ''}</div>
    <button type="button" class="icon-button task-drag-handle" data-task-drag aria-label="${e(p.dragTask(task.title))}" title="Drag to move. Or press Space, use Up/Down to reorder and Left/Right to change columns, then Enter to place; Escape cancels.">${icon('grip')}</button>
    ${button('task.delete', 'Delete task', 'trash', 'icon-button task-delete', `aria-label="Delete task: ${e(task.title)}" title="Delete task"`)}
  </article>`;
}
function columnHTML(col) {
  const tone = [...col.id].reduce((total, char) => total + char.charCodeAt(0), 0) % 3;
  return `<section class="column tone-${tone}" data-column="${col.id}" aria-labelledby="col-${col.id}">
    <header class="column-head"><h2 id="col-${col.id}"><button type="button" class="column-title-drag" data-drag="${col.id}" aria-label="${e(p.drag(col.name))}" title="Drag this title area to reorder. Or press Space, then arrow keys, Enter to place, Escape to cancel.">${e(col.name)}</button></h2>${iconButton('column.menu', p.menu(col.name), 'dots', `data-id="${col.id}" aria-haspopup="menu" aria-expanded="false"`)}</header>
    ${button('task.add', 'Add a task', 'taskAdd', 'add-task', `data-id="${col.id}"`)}
    <div class="task-list">${col.tasks.map(task => taskHTML(task, col.id)).join('')}<div class="empty-column" ${col.tasks.length ? 'hidden' : ''}>${icon('sprout')}<p>${t.emptyTasks}</p><small>${t.emptyTasksBody}</small></div></div>
  </section>`;
}
function renderApp(focus = null) {
  dragController?.cancel();
  const boardScroll = document.querySelector('#board')?.scrollLeft || 0;
  const boardTop = document.querySelector('#board')?.scrollTop || 0;
  const tabsScroll = document.querySelector('.category-tabs')?.scrollLeft || 0;
  const previousCategory = document.querySelector('.category-tab[aria-selected="true"]')?.dataset.id;
  closeMenu(false);
  const cat = current();
  app.innerHTML = `<main id="main" tabindex="-1" aria-label="Tasks and ideas">
      <header class="topbar"><a class="brand" href="#" aria-label="Still, tasks and ideas"><span class="brand-icon">${icon('mark')}</span><span class="brand-name">${t.brand}</span></a>${categoryTabsHTML()}<div class="topbar-right"><span class="local-badge"><span></span>${t.local}</span>${state.trash.length ? iconButton('undo', 'Undo last deletion', 'undo') : ''}${iconButton('settings', t.settings, 'settings')}</div></header>
      <div id="category-panel" class="category-panel" ${cat ? `role="tabpanel" aria-labelledby="category-tab-${cat.id}"` : 'aria-label="Your space"'}>
      <div id="storage-warning" role="alert" hidden></div>
      <div id="board" class="board ${!cat?.columns.length ? 'board-empty' : ''}" role="region" aria-label="${e(cat?.name || 'Your')} columns" tabindex="0">
        ${cat?.columns.length ? cat.columns.map(columnHTML).join('') + button('column.add', t.addColumn, 'plus', 'add-column-tile') : `<div class="empty-board"><span class="empty-symbol">${icon('sprout')}</span><h2>${cat ? t.emptyColumns : t.emptyCategories}</h2><p>${cat ? t.emptyColumnsBody : t.emptyCategoriesBody}</p>${button(cat ? 'column.add' : 'category.add', cat ? t.addColumn : t.newCategory, 'plus', 'primary-button')}</div>`}
      </div>
      </div>
    </main><div id="toast" class="toast" ${toast ? '' : 'hidden'}><span>${e(toast)}</span>${state.trash.length ? button('undo', t.undo, 'undo', 'toast-undo') : ''}${iconButton('toast.close', t.dismiss, 'close')}</div>`;
  const board = document.querySelector('#board');
  board.scrollLeft = boardScroll; board.scrollTop = boardTop;
  const columnDrag = attachColumnDrag({ board, reducedMotion: () => reduce.matches, announce, pulse, onDrop: (columnId, index) => {
    const col = current()?.columns.find(c => c.id === columnId);
    if (col) dispatch({ type: 'column.move', columnId, index }, { render: false, message: p.position(col.name, index, current().columns.length) });
  } });
  const taskDrag = attachTaskDrag({ board, reducedMotion: () => reduce.matches, announce, pulse, canStart: () => !columnDrag.isDragging(), onStart: () => closeMenu(false), onDrop: (taskId, columnId, toColumnId, index) => {
    const destination = current()?.columns.find(c => c.id === toColumnId);
    if (!destination) return;
    dispatch({ type: 'task.move', taskId, columnId, toColumnId, index }, { render: false, message: p.taskPosition(destination.name, index, destination.tasks.length + (columnId === toColumnId ? 0 : 1)) });
  } });
  dragController = { cancel() { columnDrag.cancel(); taskDrag.cancel(); }, isDragging: () => columnDrag.isDragging() || taskDrag.isDragging() };
  document.querySelector('.category-tabs').scrollLeft = tabsScroll;
  if (state.selectedId !== previousCategory) document.querySelector(`#category-tab-${state.selectedId}`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  refreshStatus();
  if (focus) requestAnimationFrame(() => document.querySelector(focus)?.focus({ preventScroll: true }));
}
function closeMenu(restoreFocus = true) {
  if (!menu) return;
  menu.element.remove(); menu.trigger.setAttribute('aria-expanded', 'false');
  if (restoreFocus && menu.trigger.isConnected) menu.trigger.focus();
  menu = null;
}
function showMenu(kind, id, trigger) {
  if (menu?.trigger === trigger) return closeMenu();
  closeMenu(false);
  const el = document.createElement('div'); el.className = 'popover-menu'; el.setAttribute('role', 'menu');
  el.setAttribute('aria-label', `${kind === 'category' ? 'Category' : 'Column'} options`);
  el.innerHTML = button(`${kind}.rename`, 'Rename', null, '', `role="menuitem" data-id="${id}"`) + '<div class="menu-divider"></div>' + button(`${kind}.delete`, `Delete ${kind}`, null, 'danger-text', `role="menuitem" data-id="${id}"`);
  document.body.append(el);
  const rect = trigger.getBoundingClientRect();
  el.style.left = `${Math.max(8, Math.min(innerWidth - el.offsetWidth - 8, rect.right - el.offsetWidth))}px`;
  el.style.top = `${Math.max(8, Math.min(innerHeight - el.offsetHeight - 8, rect.bottom + 6))}px`;
  menu = { element: el, trigger };
  trigger.setAttribute('aria-expanded', 'true');
  el.querySelector('button:not(:disabled)')?.focus();
}
function openDialog(content, returnTo) {
  closeMenu(false);
  dialogReturn = returnTo || document.activeElement;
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
function nameDialog(kind, id = null) {
  const entity = kind === 'category' ? state.categories.find(c => c.id === id) : current()?.columns.find(c => c.id === id);
  const original = entity?.name || '';
  const trigger = menu?.trigger || document.activeElement;
  const heading = entity ? (kind === 'category' ? t.renameCategory : t.renameColumn) : (kind === 'category' ? t.newCategory : t.addColumn);
  const compact = kind === 'column' && !entity;
  openDialog(`<form id="name-form"${compact ? ' class="compact-name-form"' : ''}><div class="dialog-heading">${compact ? '' : `<span class="dialog-icon">${icon(kind === 'category' ? 'folder' : 'panel')}</span>`}${iconButton('dialog.close', t.close, 'close')}</div><h2 id="dialog-title"${compact ? ' class="sr-only"' : ''}>${heading}</h2><label class="field-label" for="name">${t.name}</label><input id="name" name="name" required maxlength="100" value="${e(original)}" autocomplete="off" placeholder="${kind === 'category' ? 'e.g. A side project' : 'e.g. Things to explore'}"><div class="dialog-actions">${button('dialog.close', t.cancel, null, 'secondary-button')}<button class="primary-button" type="submit">${entity ? t.save : heading}</button></div></form>`, trigger);
  const input = dialog.querySelector('#name'); input.focus(); input.select();
  dialogDirty = () => input.value !== original;
  dialog.querySelector('form').onsubmit = event => {
    event.preventDefault();
    if (!input.value.trim()) { input.setCustomValidity('Please enter a name.'); input.reportValidity(); return; }
    const name = input.value.trim();
    closeDialog(true);
    const catId = kind === 'category' ? id : state.selectedId;
    dispatch({ type: `${kind}.${entity ? 'rename' : 'add'}`, name, categoryId: catId, columnId: id }, { message: entity ? p.renamed(name) : p.created(name) });
    if (kind === 'category') {
      focusCategory();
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
  if (!dispatch({ type: 'task.add', columnId: colId, title: t.untitledTask }, { message: 'Task added.' })) return;
  const taskId = current().columns.find(c => c.id === colId).tasks.at(-1).id;
  const card = document.querySelector(`[data-task="${taskId}"]`);
  card.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  editTaskField(card.querySelector('[data-field="title"]'), { select: true });
}
function removeEntity(kind, id, colId) {
  const cat = kind === 'category' ? state.categories.find(c => c.id === id) : current();
  const col = cat?.columns.find(c => c.id === (kind === 'column' ? id : colId));
  const entity = kind === 'category' ? cat : kind === 'column' ? col : col?.tasks.find(task => task.id === id);
  if (!entity) return;
  const doRemove = () => {
    if (dialog.open) closeDialog(true);
    toast = p.deleted(entity.name || entity.title);
    dispatch({ type: `${kind}.delete`, categoryId: cat.id, columnId: col?.id, taskId: id }, { message: toast });
    const next = kind === 'task' ? `[data-column="${col.id}"] [data-action="task.add"]` : kind === 'column' ? '[data-action="column.add"]' : state.selectedId ? `#category-tab-${state.selectedId}` : '[data-action="category.add"]';
    if (kind === 'category') focusCategory();
    else document.querySelector(next)?.focus({ preventScroll: true });
  };
  if (kind === 'task' || (kind === 'column' ? col.tasks.length === 0 : cat.columns.length === 0)) return doRemove();
  const trigger = menu?.trigger || document.activeElement;
  openDialog(`<div class="dialog-heading"><span class="dialog-icon warning">${icon('trash')}</span>${iconButton('dialog.close', t.close, 'close')}</div><h2 id="dialog-title">${e(p.deleteTitle(kind, entity.name))}</h2><p class="dialog-description">${p.deleteScope(kind, cat.columns.length, kind === 'category' ? taskCount(cat) : col.tasks.length)}</p><div class="dialog-actions">${button('dialog.close', t.cancel, null, 'secondary-button')}<button type="button" class="danger-button" id="confirm-delete">Delete ${kind}</button></div>`, trigger);
  dialog.querySelector('[data-action="dialog.close"]').focus();
  dialog.querySelector('#confirm-delete').onclick = doRemove;
}
function settings() {
  openDialog(`<div class="dialog-heading"><span class="dialog-icon">${icon('settings')}</span>${iconButton('dialog.close', t.close, 'close')}</div><h2 id="dialog-title">${t.settings}</h2><p class="dialog-description">${t.preferencesBody}</p><label class="preference"><span><strong id="haptics-label">${t.haptics}</strong><small id="haptics-description">${typeof navigator.vibrate === 'function' ? t.hapticsDetail : t.hapticsUnavailable}</small></span><input type="checkbox" id="haptics-toggle" aria-labelledby="haptics-label" aria-describedby="haptics-description" ${state.haptics ? 'checked' : ''} ${typeof navigator.vibrate === 'function' ? '' : 'disabled'}></label><p class="settings-motion">${t.motion}</p><div class="settings-local"><strong>${t.local}</strong><p>${t.localDetail}</p><p>${t.undoDetail}</p></div><div class="dialog-actions">${button('dialog.close', t.close, null, 'primary-button')}</div>`);
  dialog.querySelector('#haptics-toggle').onchange = event => {
    dispatch({ type: 'haptics', enabled: event.target.checked }, { render: false, message: event.target.checked ? 'Haptic feedback enabled where supported.' : 'Haptic feedback disabled.' });
    if (event.target.checked) pulse();
  };
}
function undo() {
  const deleted = state.trash.at(-1); if (!deleted) return;
  toast = p.restored(deleted.entity.name || deleted.entity.title);
  dispatch({ type: 'undo' }, { message: toast }); pulse();
  const focus = deleted.kind === 'task' ? `[data-task="${deleted.entity.id}"] [data-field="title"]` : deleted.kind === 'column' ? `[data-column="${deleted.entity.id}"] [data-action="column.menu"]` : `#category-tab-${state.selectedId}`;
  if (deleted.kind === 'category') focusCategory();
  else document.querySelector(focus)?.focus();
}
document.addEventListener('click', event => {
  const target = event.target.closest('[data-action]');
  if (!target) { if (menu && !menu.element.contains(event.target)) closeMenu(false); return; }
  if (dragController?.isDragging()) dragController.cancel();
  const action = target.dataset.action;
  const id = target.dataset.id;
  const task = target.closest('[data-task]');
  switch (action) {
    case 'category.select': selectCategory(id); break;
    case 'category.add': nameDialog('category'); break;
    case 'category.rename': nameDialog('category', id); break;
    case 'column.add': nameDialog('column'); break;
    case 'column.rename': nameDialog('column', id); break;
    case 'category.menu': showMenu('category', id, target); break;
    case 'column.menu': showMenu('column', id, target); break;
    case 'category.delete': removeEntity('category', id); break;
    case 'column.delete': removeEntity('column', id); break;
    case 'task.add': addTask(id); break;
    case 'task.delete': removeEntity('task', task.dataset.task, task.dataset.columnId); break;
    case 'task.inline': editTaskField(target); break;
    case 'task.toggle': {
      const taskId = task.dataset.task; const columnId = task.dataset.columnId;
      dispatch({ type: action, columnId, taskId }, { focus: `[data-task="${taskId}"] input`, message: target.checked ? 'Task completed.' : 'Task reopened.' });
      if (target.checked) pulse();
      const card = document.querySelector(`[data-task="${taskId}"]`);
      if (!reduce.matches) card.animate([{ transform: 'scale(.985)' }, { transform: 'scale(1)' }], { duration: 180 });
      break;
    }
    case 'undo': undo(); break;
    case 'toast.close': toast = ''; document.querySelector('#toast').hidden = true; document.querySelector('.topbar [data-action="undo"]')?.focus(); break;
    case 'settings': settings(); break;
    case 'dialog.close': closeDialog(); break;
    case 'dialog.keep': dialog.querySelector('.discard-prompt')?.remove(); dialog.querySelector('input,textarea')?.focus(); break;
    case 'dialog.discard': closeDialog(true); break;
    case 'retry': persist(); announce(storageError || t.saved); break;
  }
});
document.addEventListener('keydown', event => {
  if (dialog.open && (event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); dialog.querySelector('form')?.requestSubmit(); }
  if (menu) {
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
window.addEventListener('pagehide', () => activeInlineEdit?.());
window.addEventListener('resize', () => { dragController?.cancel(); closeMenu(false); });
document.addEventListener('scroll', () => { if (menu) closeMenu(false); }, true);
// Avoid silent cross-tab overwrites: another tab's write makes this tab read-only until reload.
window.addEventListener('storage', event => {
  if (event.storageArea === storage) { loaded.readOnly = true; storageError = 'Saved data changed in another tab. Reload this tab before making further changes; this session will not overwrite it.'; refreshStatus(); announce(storageError); }
});
renderApp();
if (loaded.fresh) persist();
