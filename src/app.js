import { transition, taskCount } from './model.js';
import { load, save } from './storage.js';
import { copy as t, phrases as p, escapeHTML as e, linkify } from './text.js';
import { icon } from './icons.js';
import { attachColumnDrag } from './drag.js';

let storage;
try { storage = window.localStorage; } catch { storage = { getItem() { throw new Error(); } }; }
const loaded = load(storage);
let state = loaded.state;
let storageError = loaded.error || '';
let mobileOpen = false;
let menu = null;
let toast = '';
let dialogReturn = null;
let dialogDirty = () => false;
let dragController;
const mobile = matchMedia('(max-width: 720px)');
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
const app = document.querySelector('#app');
const dialog = document.querySelector('#editor');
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
  const layoutSelector = action.type === 'task.delete' || (action.type === 'undo' && state.trash.at(-1)?.kind === 'task') ? '[data-task]' : action.type === 'column.delete' || (action.type === 'undo' && state.trash.at(-1)?.kind === 'column') ? '.column' : action.type === 'category.delete' || action.type === 'undo' ? '.category-row' : null;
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
function sidebarHTML() {
  return `<aside id="sidebar" class="sidebar" aria-label="Categories">
    <div class="brand-row"><a class="brand" href="#" aria-label="Still, tasks and ideas"><span class="brand-icon">${icon('mark')}</span><span class="brand-name">${t.brand}</span></a>${iconButton('sidebar', mobile.matches ? 'Close categories' : 'Collapse sidebar', 'panel', 'aria-controls="sidebar" aria-expanded="true"')}</div>
    <nav aria-label="Categories">${state.categories.map(c => `<div class="category-row ${c.id === state.selectedId ? 'selected' : ''}" data-category="${c.id}">
      <button class="category-select" data-action="category.select" data-id="${c.id}" ${c.id === state.selectedId ? 'aria-current="page"' : ''}>${icon(categoryIcon(c))}<span>${e(c.name)}</span><small>${taskCount(c)}</small></button>
      ${iconButton('category.menu', p.menu(c.name), 'dots', `data-id="${c.id}" aria-haspopup="menu" aria-expanded="false"`)}
    </div>`).join('')}</nav>
    ${button('category.add', t.newCategory, 'plus', 'new-category')}
    <div class="sidebar-bottom">${button('settings', t.settings, 'settings', 'settings-button')}</div>
  </aside>`;
}
function taskHTML(task, colId) {
  return `<article class="task ${task.done ? 'completed' : ''}" data-task="${task.id}" data-column-id="${colId}">
    <label class="task-check" title="${e(task.done ? p.reopen(task.title) : p.complete(task.title))}"><input type="checkbox" data-action="task.toggle" ${task.done ? 'checked' : ''} aria-label="${e(task.done ? p.reopen(task.title) : p.complete(task.title))}"><span>${icon('check')}</span></label>
    <div class="task-text"><h3>${linkify(task.title)}</h3>${task.body ? `<p>${linkify(task.body)}</p>` : ''}${task.done ? `<small class="done-label">${icon('check')} Completed</small>` : ''}</div>
    ${iconButton('task.edit', p.edit(task.title), 'edit')}
  </article>`;
}
function columnHTML(col) {
  const tone = [...col.id].reduce((total, char) => total + char.charCodeAt(0), 0) % 3;
  const pending = col.tasks.filter(task => !task.done).length;
  return `<section class="column tone-${tone}" data-column="${col.id}" aria-labelledby="col-${col.id}">
    <header class="column-head"><button type="button" class="drag-handle icon-button" data-drag="${col.id}" data-action="column.menu" data-id="${col.id}" aria-haspopup="menu" aria-expanded="false" aria-label="${e(p.drag(col.name))}" title="Drag to reorder. Or press Space, then arrow keys, Enter to place, Escape to cancel.">${icon('grip')}</button><h2 id="col-${col.id}">${e(col.name)}</h2><span class="column-count" aria-label="${pending} incomplete tasks">${pending}</span>${iconButton('column.menu', p.menu(col.name), 'dots', `data-id="${col.id}" aria-haspopup="menu" aria-expanded="false"`)}</header>
    <div class="task-list">${col.tasks.length ? col.tasks.map(task => taskHTML(task, col.id)).join('') : `<div class="empty-column">${icon('sprout')}<p>${t.emptyTasks}</p><small>${t.emptyTasksBody}</small></div>`}</div>
    ${button('task.add', t.addTask, 'plus', 'add-task', `data-id="${col.id}"`)}
  </section>`;
}
function renderApp(focus = null) {
  const boardScroll = document.querySelector('#board')?.scrollLeft || 0;
  const boardTop = document.querySelector('#board')?.scrollTop || 0;
  closeMenu(false);
  const cat = current();
  const tasks = cat?.columns.flatMap(c => c.tasks) || [];
  const isCollapsed = !mobile.matches && state.sidebarCollapsed;
  app.className = `${isCollapsed ? 'sidebar-collapsed' : ''} ${mobileOpen ? 'drawer-open' : ''}`;
  app.innerHTML = `${sidebarHTML()}<button class="drawer-backdrop" data-action="sidebar" aria-label="Close categories" tabindex="-1"></button>
    <main id="main" tabindex="-1">
      <div class="topbar"><div class="breadcrumb">${iconButton('sidebar', 'Open categories', 'panel', 'id="sidebar-open" aria-controls="sidebar" aria-expanded="false"')}<span>Your space</span><span class="breadcrumb-slash">/</span><span class="breadcrumb-current">${e(cat?.name || 'Welcome')}</span></div><div class="topbar-right"><span class="local-badge"><span></span>${t.local}</span>${state.trash.length ? iconButton('undo', 'Undo last deletion', 'undo') : ''}${iconButton('settings', t.settings, 'settings')}</div></div>
      <div id="storage-warning" role="alert" hidden></div>
      <section class="board-intro"><div class="board-title"><span class="category-emblem">${icon(cat ? categoryIcon(cat) : 'sprout')}</span><div><div class="eyebrow">A LITTLE ORDER. A LITTLE POSSIBILITY.</div><h1>${e(cat?.name || 'Your space')}</h1></div></div><div class="intro-lower"><p>${cat ? t.boardHint : t.emptyCategoriesBody}</p>${cat ? button('column.add', t.addColumn, 'plus', 'primary-button') : ''}</div></section>
      <div class="board-meta"><span>${cat ? `${p.columnCount(cat.columns.length)}<i></i>${p.taskCount(tasks.filter(x => !x.done).length)} open${tasks.some(x => x.done) ? `<i></i>${p.completed(tasks.filter(x => x.done).length)}` : ''}` : 'Ready when you are'}</span></div>
      <div id="board" class="board ${!cat?.columns.length ? 'board-empty' : ''}" role="region" aria-label="${e(cat?.name || 'Your')} columns" tabindex="0">
        ${cat?.columns.length ? cat.columns.map(columnHTML).join('') + button('column.add', t.addColumn, 'plus', 'add-column-tile') : `<div class="empty-board"><span class="empty-symbol">${icon('sprout')}</span><h2>${cat ? t.emptyColumns : t.emptyCategories}</h2><p>${cat ? t.emptyColumnsBody : t.emptyCategoriesBody}</p>${button(cat ? 'column.add' : 'category.add', cat ? t.addColumn : t.newCategory, 'plus', 'primary-button')}</div>`}
      </div>
    </main><div id="toast" class="toast" ${toast ? '' : 'hidden'}><span>${e(toast)}</span>${state.trash.length ? button('undo', t.undo, 'undo', 'toast-undo') : ''}${iconButton('toast.close', t.dismiss, 'close')}</div>`;
  const board = document.querySelector('#board');
  board.scrollLeft = boardScroll; board.scrollTop = boardTop;
  dragController = attachColumnDrag({ board, reducedMotion: () => reduce.matches, announce, pulse, onDrop: (columnId, index) => {
    const col = current()?.columns.find(c => c.id === columnId);
    if (col) dispatch({ type: 'column.move', columnId, index }, { render: false, message: p.position(col.name, index, current().columns.length) });
  } });
  updateDrawer();
  refreshStatus();
  if (focus) requestAnimationFrame(() => document.querySelector(focus)?.focus({ preventScroll: true }));
}
function updateDrawer() {
  const sidebar = document.querySelector('#sidebar');
  const main = document.querySelector('main');
  if (!sidebar) return;
  sidebar.inert = mobile.matches ? !mobileOpen : state.sidebarCollapsed;
  main.inert = mobile.matches && mobileOpen;
  document.querySelector('#sidebar-open')?.setAttribute('aria-expanded', String(mobile.matches ? mobileOpen : !state.sidebarCollapsed));
  if (mobile.matches && mobileOpen) { sidebar.setAttribute('role', 'dialog'); sidebar.setAttribute('aria-modal', 'true'); }
  else { sidebar.removeAttribute('role'); sidebar.removeAttribute('aria-modal'); }
}
function toggleSidebar() {
  if (mobile.matches) {
    mobileOpen = !mobileOpen;
    app.classList.toggle('drawer-open', mobileOpen);
  } else {
    dispatch({ type: 'sidebar', collapsed: !state.sidebarCollapsed }, { render: false });
    app.classList.toggle('sidebar-collapsed', state.sidebarCollapsed);
  }
  updateDrawer();
  const open = mobile.matches ? mobileOpen : !state.sidebarCollapsed;
  (open ? document.querySelector('.sidebar [data-action="sidebar"]') : document.querySelector('#sidebar-open'))?.focus();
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
  const col = current()?.columns.find(c => c.id === id);
  const index = current()?.columns.indexOf(col);
  const el = document.createElement('div'); el.className = 'popover-menu'; el.setAttribute('role', 'menu');
  el.setAttribute('aria-label', `${kind === 'category' ? 'Category' : 'Column'} options`);
  el.innerHTML = button(`${kind}.rename`, 'Rename', 'edit', '', `role="menuitem" data-id="${id}"`) + (kind === 'column' ? button('column.left', 'Move left', 'left', '', `role="menuitem" data-id="${id}" ${index === 0 ? 'disabled' : ''}`) + button('column.right', 'Move right', 'right', '', `role="menuitem" data-id="${id}" ${index === current().columns.length - 1 ? 'disabled' : ''}`) : '') + '<div class="menu-divider"></div>' + button(`${kind}.delete`, `Delete ${kind}`, 'trash', 'danger-text', `role="menuitem" data-id="${id}"`);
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
  else document.querySelector(mobile.matches && mobileOpen ? '.new-category' : '#main')?.focus({ preventScroll: true });
}
function nameDialog(kind, id = null) {
  const entity = kind === 'category' ? state.categories.find(c => c.id === id) : current()?.columns.find(c => c.id === id);
  const original = entity?.name || '';
  const trigger = menu?.trigger || document.activeElement;
  const heading = entity ? (kind === 'category' ? t.renameCategory : t.renameColumn) : (kind === 'category' ? t.newCategory : t.addColumn);
  openDialog(`<form id="name-form"><div class="dialog-heading"><span class="dialog-icon">${icon(kind === 'category' ? 'folder' : 'panel')}</span>${iconButton('dialog.close', t.close, 'close')}</div><h2 id="dialog-title">${heading}</h2><label class="field-label" for="name">${t.name}</label><input id="name" name="name" required maxlength="100" value="${e(original)}" autocomplete="off" placeholder="${kind === 'category' ? 'e.g. A side project' : 'e.g. Things to explore'}"><div class="dialog-actions">${button('dialog.close', t.cancel, null, 'secondary-button')}<button class="primary-button" type="submit">${entity ? t.save : heading}</button></div></form>`, trigger);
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
      if (mobileOpen) { mobileOpen = false; app.classList.remove('drawer-open'); updateDrawer(); }
      document.querySelector('#main').focus({ preventScroll: true });
    } else {
      const targetId = id || current().columns.at(-1).id;
      document.querySelector(`[data-column="${targetId}"] [data-action="column.menu"]`)?.focus();
    }
  };
  input.oninput = () => input.setCustomValidity('');
}
function taskDialog(colId, taskId = null) {
  const col = current()?.columns.find(c => c.id === colId);
  const task = col?.tasks.find(task => task.id === taskId);
  if (!col) return;
  const categoryId = state.selectedId;
  openDialog(`<form id="task-form"><div class="dialog-heading"><span class="dialog-breadcrumb">${e(current().name)}<span>/</span>${e(col.name)}</span>${iconButton('dialog.close', t.close, 'close')}</div><h2 id="dialog-title">${task ? t.editTask : t.addTask}</h2><label class="field-label" for="task-title">${t.title}</label><textarea id="task-title" name="title" rows="2" required maxlength="300" placeholder="${t.titlePlaceholder}">${e(task?.title || '')}</textarea><label class="field-label" for="task-body">${t.notes}<span>${t.optional}</span></label><textarea id="task-body" name="body" rows="5" maxlength="10000" placeholder="${t.bodyPlaceholder}">${e(task?.body || '')}</textarea><p class="field-hint">${t.fieldHint}</p><div class="dialog-actions">${task ? button('task.delete', 'Delete task', 'trash', 'icon-button danger-text', `data-column-id="${colId}" data-task-id="${taskId}" aria-label="Delete task" title="Delete task"`) : ''}<span class="action-spacer"></span>${button('dialog.close', t.cancel, null, 'secondary-button')}<button class="primary-button" type="submit">${task ? t.save : t.addTask}</button></div><p class="keyboard-hint">${t.shortcut}</p></form>`);
  const title = dialog.querySelector('#task-title'); const body = dialog.querySelector('#task-body');
  title.focus();
  dialogDirty = () => title.value !== (task?.title || '') || body.value !== (task?.body || '');
  title.oninput = () => title.setCustomValidity('');
  dialog.querySelector('form').onsubmit = event => {
    event.preventDefault();
    if (!title.value.trim()) { title.setCustomValidity('Please add a task title.'); title.reportValidity(); return; }
    const value = { title: title.value, body: body.value };
    closeDialog(true);
    dispatch({ type: task ? 'task.edit' : 'task.add', columnId: colId, taskId, categoryId, ...value }, { message: task ? 'Task updated.' : 'Task added.' });
    const target = taskId || current()?.columns.find(c => c.id === colId)?.tasks.at(-1).id;
    const card = document.querySelector(`[data-task="${target}"]`);
    card?.querySelector('[data-action="task.edit"]')?.focus({ preventScroll: true });
    card?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: reduce.matches ? 'instant' : 'smooth' });
    if (!reduce.matches) card?.animate([{ opacity: .4, transform: 'translateY(7px)' }, { opacity: 1, transform: 'translateY(0)' }], { duration: 220 });
  };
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
    const next = kind === 'task' ? `[data-column="${col.id}"] [data-action="task.add"]` : kind === 'column' ? '.intro-lower [data-action="column.add"]' : mobile.matches && mobileOpen ? '.new-category' : '#main';
    document.querySelector(next)?.focus({ preventScroll: true });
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
function moveColumn(id, offset) {
  const cat = current(); const col = cat.columns.find(c => c.id === id); const from = cat.columns.indexOf(col); const index = Math.max(0, Math.min(cat.columns.length - 1, from + offset));
  closeMenu(false);
  const before = new Map([...document.querySelectorAll('.column')].map(el => [el.dataset.column, el.getBoundingClientRect()]));
  dispatch({ type: 'column.move', columnId: id, index }, { message: p.position(col.name, index, cat.columns.length) });
  if (!reduce.matches) for (const el of document.querySelectorAll('.column')) {
    const old = before.get(el.dataset.column); const now = el.getBoundingClientRect();
    if (old && old.left !== now.left) el.animate([{ transform: `translateX(${old.left - now.left}px)` }, { transform: 'translateX(0)' }], { duration: 200, easing: 'ease-out' });
  }
  const trigger = document.querySelector(`[data-column="${id}"] [data-action="column.menu"]`);
  trigger?.focus({ preventScroll: true }); trigger?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: reduce.matches ? 'instant' : 'smooth' });
}
function undo() {
  const deleted = state.trash.at(-1); if (!deleted) return;
  toast = p.restored(deleted.entity.name || deleted.entity.title);
  dispatch({ type: 'undo' }, { message: toast }); pulse();
  const focus = deleted.kind === 'task' ? `[data-task="${deleted.entity.id}"] [data-action="task.edit"]` : deleted.kind === 'column' ? `[data-column="${deleted.entity.id}"] [data-action="column.menu"]` : '#main';
  document.querySelector(focus)?.focus();
}
document.addEventListener('click', event => {
  const target = event.target.closest('[data-action]');
  if (!target) { if (menu && !menu.element.contains(event.target)) closeMenu(false); return; }
  if (dragController?.isDragging()) dragController.cancel();
  const action = target.dataset.action;
  const id = target.dataset.id;
  const task = target.closest('[data-task]');
  switch (action) {
    case 'sidebar': toggleSidebar(); closeMenu(false); break;
    case 'category.select': {
      dragController?.cancel(); mobileOpen = false; toast = '';
      dispatch({ type: action, categoryId: id }, { message: p.selected(state.categories.find(c => c.id === id).name) });
      const board = document.querySelector('#board'); board.scrollLeft = 0; board.scrollTop = 0;
      if (!reduce.matches) board.animate([{ opacity: .3, transform: 'translateY(5px)' }, { opacity: 1, transform: 'translateY(0)' }], { duration: 180 });
      document.querySelector(mobile.matches ? '#main' : `[data-category="${id}"] .category-select`)?.focus({ preventScroll: true }); break;
    }
    case 'category.add': nameDialog('category'); break;
    case 'category.rename': nameDialog('category', id); break;
    case 'column.add': nameDialog('column'); break;
    case 'column.rename': nameDialog('column', id); break;
    case 'category.menu': showMenu('category', id, target); break;
    case 'column.menu': showMenu('column', id, target); break;
    case 'column.left': moveColumn(id, -1); break;
    case 'column.right': moveColumn(id, 1); break;
    case 'category.delete': removeEntity('category', id); break;
    case 'column.delete': removeEntity('column', id); break;
    case 'task.add': taskDialog(id); break;
    case 'task.edit': taskDialog(task.dataset.columnId, task.dataset.task); break;
    case 'task.toggle': {
      const taskId = task.dataset.task; const columnId = task.dataset.columnId;
      dispatch({ type: action, columnId, taskId }, { focus: `[data-task="${taskId}"] input`, message: target.checked ? 'Task completed.' : 'Task reopened.' });
      if (target.checked) pulse();
      const card = document.querySelector(`[data-task="${taskId}"]`);
      if (!reduce.matches) card.animate([{ transform: 'scale(.985)' }, { transform: 'scale(1)' }], { duration: 180 });
      break;
    }
    case 'task.delete': removeEntity('task', target.dataset.taskId, target.dataset.columnId); break;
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
  } else if (event.key === 'Escape' && mobileOpen && !dialog.open && !dragController?.isDragging()) { event.preventDefault(); toggleSidebar(); }
  if (event.key === 'Tab' && mobile.matches && mobileOpen && !dialog.open && !menu) {
    const items = [...document.querySelectorAll('#sidebar a, #sidebar button')];
    const first = items[0], last = items.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }
});
dialog.addEventListener('cancel', event => { event.preventDefault(); closeDialog(); });
mobile.addEventListener('change', () => { dragController?.cancel(); mobileOpen = false; renderApp(); });
window.addEventListener('resize', () => { dragController?.cancel(); closeMenu(false); });
document.addEventListener('scroll', () => { if (menu) closeMenu(false); }, true);
// Avoid silent cross-tab overwrites: another tab's write makes this tab read-only until reload.
window.addEventListener('storage', event => {
  if (event.storageArea === storage) { loaded.readOnly = true; storageError = 'Saved data changed in another tab. Reload this tab before making further changes; this session will not overwrite it.'; refreshStatus(); announce(storageError); }
});
renderApp();
if (loaded.fresh) persist();
