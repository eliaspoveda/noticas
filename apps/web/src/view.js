import { copy as t, phrases as p, escapeHTML as e, linkify } from './text.js';
import { icon } from './icons.js';

export function button(action, label, glyph, className = '', attrs = '') {
  return `<button type="button" data-action="${action}" class="${className}" ${attrs}>${glyph ? icon(glyph) : ''}<span>${e(label)}</span></button>`;
}

export function iconButton(action, label, glyph, attrs = '') {
  const escapedLabel = e(label);
  return button(action, label, glyph, 'icon-button', `aria-label="${escapedLabel}" title="${escapedLabel}" ${attrs}`);
}

function categoryTabsHTML({ categories, selectedId }, hosted) {
  const tabs = categories.map(({ id, name }) => {
    const selected = id === selectedId;
    return `<button type="button" id="category-tab-${id}" class="category-tab" role="tab"
      aria-selected="${selected}" aria-controls="category-panel" aria-haspopup="menu" aria-expanded="false"
      aria-keyshortcuts="Shift+Space Shift+F10 ContextMenu" tabindex="${selected ? 0 : -1}"
      data-action="category.select" data-id="${id}" data-category="${id}"><span class="category-tab-content"><span class="category-name">${e(name)}</span>${selected ? '<span class="category-underline" aria-hidden="true"></span>' : ''}</span></button>`;
  }).join('');
  return `<div class="category-navigation">
    <div class="category-tabs" role="tablist" aria-label="Categories">${tabs}</div>
    ${hosted ? '<button type="button" class="sync-status" data-action="sync" aria-haspopup="dialog"><span role="status"></span><span aria-hidden="true">›</span></button>' : ''}
    ${iconButton('category.menu', 'Options', 'dots', 'aria-haspopup="menu" aria-expanded="false"')}
  </div>`;
}

export function taskFieldHTML(task, field) {
  if (field === 'body' && !task.body) {
    return `<div class="task-description-prompt" inert><div>${taskPromptFieldHTML('body', 'Description')}</div></div>`;
  }
  const tag = field === 'title' ? 'h3' : 'p';
  const label = p.editField(field, task.title);
  const content = linkify(task[field]);
  const text = field === 'title' ? `<span class="task-title-text">${content}</span>` : content;
  return `<${tag} class="task-field">${text}<button type="button" class="task-field-edit" data-action="task.inline" data-field="${field}" aria-label="${e(label)}"></button></${tag}>`;
}

export function taskToggleLabel(task) {
  return task.done ? p.reopen(task.title) : p.complete(task.title);
}

export function taskHTML(task, listId) {
  const toggleLabel = e(taskToggleLabel(task));
  return `<article class="task ${task.done ? 'completed' : ''}" data-task="${task.id}" data-list-id="${listId}"
    tabindex="0" aria-label="${e(p.dragTask(task.title))}" aria-describedby="task-move-help">
    <label class="task-check" title="${toggleLabel}">
      <input type="checkbox" data-action="task.toggle" ${task.done ? 'checked' : ''} aria-label="${toggleLabel}">
      <span>${icon('check')}</span>
    </label>
    <div class="task-text">${taskFieldHTML(task, 'title')}${taskFieldHTML(task, 'body')}</div>
  </article>`;
}

function taskPromptFieldHTML(field, hint) {
  const tag = field === 'title' ? 'h3' : 'p';
  const limits = field === 'title' ? 'maxlength="300" required' : 'maxlength="10000"';
  return `<${tag} class="task-field"><textarea class="task-prompt-input"
    name="${field}" rows="1" ${limits} placeholder="${hint}" aria-label="${hint}"
    aria-describedby="inline-edit-help" aria-keyshortcuts="Enter Escape"></textarea><span
    class="task-input-hint" aria-hidden="true">${hint}</span></${tag}>`;
}

export function taskDraftHTML() {
  return `<article class="task task-draft" aria-label="New task">
    <span class="task-check" aria-hidden="true"><span></span></span>
    <div class="task-text">${taskPromptFieldHTML('title', 'Title')}${taskPromptFieldHTML('body', 'Description')}</div>
  </article>`;
}

function listHTML(list, expanded) {
  const active = list.tasks.filter(task => !task.done);
  const completed = list.tasks.filter(task => task.done);
  const attrs = `data-id="${list.id}"`;
  return `<section class="list" data-list="${list.id}" aria-labelledby="list-${list.id}">
    <header class="list-head">
      <h2 id="list-${list.id}"><button type="button" class="list-title-drag" data-drag="${list.id}"
        aria-label="${e(p.drag(list.name))}" aria-describedby="list-move-help">${e(list.name)}</button></h2>
      ${iconButton('task.add', t.addTask, 'plus', attrs)}
      ${iconButton('list.menu', p.menu(list.name), 'dots', `${attrs} aria-haspopup="menu" aria-expanded="false"`)}
    </header>
    <div class="task-list">${active.map(task => taskHTML(task, list.id)).join('')}</div>
    <details class="completed-section" ${completed.length && expanded ? 'open' : ''}>
      <summary class="completed-toggle"><span class="completed-label">${p.completed(completed.length)}</span></summary>
      <div class="completed-task-list">${completed.map(task => taskHTML(task, list.id)).join('')}</div>
    </details>
  </section>`;
}

export function workspaceHTML(state, cat, expandedCompleted, hosted = false) {
  const hasLists = Boolean(cat?.lists.length);
  const contents = hasLists
    ? cat.lists.map(list => listHTML(list, expandedCompleted.has(list.id))).join('') + button('list.add', t.addList, 'plus', 'add-list-tile')
    : `<div class="empty-board">
        <span class="empty-symbol">${icon('sprout')}</span>
        <h2>${cat ? t.emptyLists : t.emptyCategories}</h2>
        <p>${cat ? t.emptyListsBody : t.emptyCategoriesBody}</p>
        ${button(cat ? 'list.add' : 'category.add', cat ? t.addList : t.newCategory, 'plus', 'primary-button')}
      </div>`;
  const panelAttrs = cat ? `role="tabpanel" aria-labelledby="category-tab-${cat.id}"` : 'aria-label="Your space"';
  return `<main id="main" tabindex="-1" aria-label="Noticas, tasks and ideas">
    <header class="topbar">${categoryTabsHTML(state, hosted)}</header>
    <div id="category-panel" class="category-panel" ${panelAttrs}>
      <div id="storage-warning" role="alert" hidden></div>
      <div id="board" class="board ${hasLists ? '' : 'board-empty'}" role="region" aria-label="${e(cat?.name || 'Your')} lists" tabindex="0">
        ${contents}
      </div>
    </div>
  </main>`;
}

export function toastHTML(toast, hasDeletions) {
  return `<span${toast.listMove ? ' class="list-move-message"' : ''}>${e(toast.message)}</span>
    ${toast.undoAction !== 'undo' || hasDeletions ? button(toast.undoAction, t.undo, null, 'toast-undo') : ''}
    ${toast.taskId ? '' : iconButton('toast.close', t.dismiss, 'close')}`;
}

export function dialogHeading(glyph, warning = false) {
  const symbol = glyph ? `<span class="dialog-icon${warning ? ' warning' : ''}">${icon(glyph)}</span>` : '';
  return `<div class="dialog-heading">${symbol}${iconButton('dialog.close', t.close, 'close')}</div>`;
}
