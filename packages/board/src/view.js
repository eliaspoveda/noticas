import { copy as t, phrases as p, escapeHTML as e, linkify } from './text.js';
import { icon } from './icons.js';
import { account } from './account.js';
import { completedTasks, taskParents } from './core.js';

export function button(action, label, glyph, className = '', attrs = '') {
  return `<button type="button" data-action="${action}" class="${className}" ${attrs}>${glyph ? icon(glyph) : ''}<span>${e(label)}</span></button>`;
}

export function iconButton(action, label, glyph, attrs = '', tooltip = label) {
  const tooltipAttr = tooltip ? ` data-tooltip="${e(tooltip)}"` : '';
  return button(action, label, glyph, 'icon-button', `aria-label="${e(label)}"${tooltipAttr} ${attrs}`);
}

export function storageWarningHTML(id) {
  return `<div id="${id}" class="storage-warning" hidden>
    <div role="alert">
      <strong hidden>${t.workspaceUpdatedInAnotherTab}</strong>
      <span id="${id}-detail"></span>
    </div>
    ${button('retry', t.retrySave, null, 'text-button', 'hidden')}
    ${button('workspace.reload', t.reloadWorkspace, null, 'primary-button', `aria-describedby="${id}-detail" hidden`)}
  </div>`;
}

export function accountAvatarHTML() {
  return `<span class="account-avatar" aria-hidden="true">${account.initial ? e(account.initial) : icon('person')}</span>`;
}

function accountButtonHTML(dialogAttrs) {
  if (!account.id) return '';
  return `<button type="button" class="icon-button" data-action="account.menu" ${dialogAttrs}
    aria-label="${t.account}" data-tooltip="${e(account.email || t.account)}">${accountAvatarHTML()}</button>`;
}

function categoryNavigationHTML({ categories }, cat) {
  const tabs = categories.map(({ id, name }) => {
    const selected = id === cat?.id;
    const label = e(name);
    return `<button type="button" id="category-tab-${id}" class="category-tab" role="tab"
      aria-selected="${selected}" aria-controls="category-panel" aria-haspopup="menu" aria-expanded="false"
      aria-keyshortcuts="Shift+Space Shift+F10 ContextMenu" tabindex="${selected ? 0 : -1}"
      data-action="category.select" data-id="${id}" data-category="${id}"><span class="category-tab-content">
        ${selected ? '<span class="category-tab-indicator" aria-hidden="true"></span>' : ''}
        <span class="category-name">${label}</span>
      </span></button>`;
  }).join('');
  const dialogAttrs = 'aria-haspopup="dialog" aria-controls="editor"';
  const pickerAttrs = 'class="category-picker-control" data-action="category.picker" aria-haspopup="menu" aria-expanded="false"';
  return `<div class="category-navigation">
    <div class="desktop-category-navigation">
      <div class="category-tabs" role="tablist" aria-label="Categories">${tabs}</div>
      <div class="category-tab-actions">
        ${iconButton('category.add', t.newCategory, 'plus', dialogAttrs)}
        <button type="button" id="desktop-category-picker" class="category-picker-control" data-action="category.manage"
          aria-label="${t.manageCategories}" data-tooltip="${t.manageCategories}" aria-haspopup="dialog">${icon('edit')}<span class="category-overflow-label"
          data-menu-label="${t.moreCategories}" hidden>${t.more}${icon('chevron-down')}</span></button>
      </div>
    </div>
    <div class="category-picker">
      <button type="button" id="active-category" ${pickerAttrs}><span class="category-picker-label">
        <span class="category-name">${e(cat?.name ?? t.categories)}</span>${icon('chevron-down')}
      </span></button>
    </div>
    <div class="category-actions">
      ${iconButton('search', t.searchTasks, 'search', 'aria-controls="task-search" aria-expanded="false" aria-keyshortcuts="Control+K Meta+K"', null)}
      <form id="task-search" class="task-search" role="search" inert>
        <div class="search-field">
          ${iconButton('search.close', t.back, 'chevron-left', '', null)}
          <input type="search" aria-label="${t.searchTasks}" placeholder="${t.searchPlaceholder}" maxlength="10000" autocomplete="off" spellcheck="false" enterkeyhint="go">
        </div>
        <div class="search-panel" hidden>
          <div class="search-history-heading" hidden>
            <h2>${t.recentSearches}</h2>
            ${button('search.clear-recent', t.clearRecentSearches, null)}
          </div>
          <p class="search-status" role="status" hidden>${t.searchEmpty}</p>
          <ul class="search-results" role="list" hidden></ul>
        </div>
      </form>
      ${iconButton('settings', t.settings, 'gear', dialogAttrs, null)}
      ${accountButtonHTML(dialogAttrs)}
    </div>
  </div>`;
}

function listNavigationHTML(lists) {
  const tabs = lists.map(({ id, name }) =>
    `<button type="button" class="list-tab" data-action="list.select" data-id="${id}"
      aria-controls="board-list-${id}"${lists.length > 1 ? ' aria-keyshortcuts="Shift+Space"' : ''}><span class="list-tab-name">${e(name)}</span><span class="list-tab-indicator" aria-hidden="true"></span></button>`
  ).join('');
  return `<nav class="list-navigation" aria-label="Lists">
    <div class="list-tabs">${tabs}</div>
    ${iconButton('list.add', t.addList, 'plus')}
  </nav>`;
}

export function taskFieldHTML(task, field) {
  if (field === 'details' && !task.details) {
    return `<div class="task-details-prompt" inert><div>${taskPromptFieldHTML('details', t.detailsPlaceholder)}</div></div>`;
  }
  const tag = field === 'title' ? 'h3' : 'p';
  const content = linkify(task[field]);
  const text = field === 'title' ? `<span class="task-title-text">${content}</span>` : content;
  const open = field === 'title'
    ? `<button type="button" class="task-field-edit" data-action="task.open" aria-haspopup="dialog" aria-label="${e(p.openTask(task.title))}"></button>` : '';
  const edit = `<button type="button" class="task-field-edit" data-action="task.inline" data-field="${field}" aria-label="${e(p.editField(field, task.title))}"></button>`;
  return `<${tag} class="task-field">${text}${open}${edit}</${tag}>`;
}

export function resizeTaskInput(input) {
  input.style.height = '0';
  input.style.height = `${input.scrollHeight}px`;
}

export function taskToggleLabel(task) {
  return task.done ? p.reopen(task.title) : p.complete(task.title);
}

export function taskHTML(task, listId, parentId) {
  return `<article class="task ${task.done ? 'completed' : ''}" data-task="${task.id}" data-list-id="${listId}"${parentId ? ` data-parent-task="${parentId}"` : ''}
    tabindex="0" aria-label="${e(p.dragTask(task.title))}" aria-describedby="task-move-help${parentId ? ' task-child-help' : ''}">
    <label class="task-check">
      <input type="checkbox" data-action="task.toggle" ${task.done ? 'checked' : ''} aria-label="${e(taskToggleLabel(task))}">
      <span>${icon('task-check')}</span>
    </label>
    <div class="task-text">
      <span class="task-highlight" aria-hidden="true"></span>
      <div class="task-title">
        ${taskFieldHTML(task, 'title')}
        ${iconButton('task.menu', p.menu(task.title), 'dots', 'aria-haspopup="menu" aria-expanded="false"', null)}
      </div>
      ${taskFieldHTML(task, 'details')}
    </div>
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
  return `<div class="task-draft" inert>
    <article class="task" aria-label="New task">
      <span class="task-check" aria-hidden="true"><span>${icon('task-check')}</span></span>
      <div class="task-text">
        <span class="task-highlight" aria-hidden="true"></span>
        ${taskPromptFieldHTML('title', 'Title')}${taskPromptFieldHTML('details', t.detailsPlaceholder)}
      </div>
    </article>
  </div>`;
}

function listHTML(list, expanded) {
  const parents = taskParents(list.tasks);
  const active = list.tasks.filter(task => !task.done);
  const completed = completedTasks(list.tasks);
  const attrs = `data-id="${list.id}"`;
  return `<section id="board-list-${list.id}" class="list" data-list="${list.id}" aria-label="${e(list.name)}">
    <header class="list-head">
      <h2><button type="button" class="list-title-drag" data-drag
        aria-label="${e(p.drag(list.name))}" aria-describedby="list-move-help">${e(list.name)}</button></h2>
      ${iconButton('list.menu', p.menu(list.name), 'dots', `${attrs} aria-haspopup="menu" aria-expanded="false"`, null)}
      ${iconButton('task.add', t.addTask, 'plus', attrs, '')}
    </header>
    <div class="list-body">
      <div class="list-scrollbar-track">
        <input class="list-scrollbar" type="range" min="0" aria-orientation="vertical" aria-label="${t.scrollTasks}" hidden>
      </div>
      <div class="list-content">
        <div class="task-list">${active.map(task => taskHTML(task, list.id, parents.get(task.id))).join('')}</div>
        <div class="completed-section-container">
          <details class="completed-section" ${completed.length && expanded ? 'open' : ''}>
            <summary class="completed-toggle"><span class="completed-label">${p.completed(completed.length)}</span></summary>
            <div class="completed-task-list">${completed.map(task => taskHTML(task, list.id, parents.get(task.id))).join('')}</div>
          </details>
        </div>
      </div>
    </div>
  </section>`;
}

export function categoryPanelHTML(cat, expandedCompleted) {
  const hasLists = Boolean(cat?.lists.length);
  let contents;
  if (hasLists) {
    contents = cat.lists.map(list => listHTML(list, expandedCompleted.has(list.id))).join('')
      + button('list.add', t.addList, 'plus', 'board-add-list');
  } else if (cat) {
    contents = button('list.add', t.addList, 'plus', 'primary-button empty-board-button');
  } else {
    contents = button('category.add', t.newCategory, 'plus', 'primary-button empty-board-button');
  }
  const panelAttrs = cat ? '' : 'role="group" aria-label="Your space"';
  return `<div id="category-panel" class="category-panel" ${panelAttrs}>
      <div id="sync-notice" hidden>
        <span></span>
        ${button('sync', t.reviewChanges, null, '', 'aria-haspopup="dialog" hidden')}
      </div>
      ${storageWarningHTML('storage-warning')}
      ${hasLists ? listNavigationHTML(cat.lists) : ''}
      <div id="board" class="board ${hasLists ? '' : 'board-empty'}" role="region" aria-label="${e(cat?.name || 'Your')} lists" tabindex="0">
        ${contents}
      </div>
      ${cat?.lists.length > 1 ? `<div class="board-scroll-controls">
        <div class="board-scrollbar" role="scrollbar" tabindex="0" aria-label="${t.scrollLists}"
          aria-controls="board" aria-orientation="horizontal" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" hidden>
          <span class="board-scrollbar-thumb"></span>
        </div>
        <div class="board-navigation" role="group" aria-label="${t.scrollLists}" hidden>
          ${iconButton('board.scroll', t.previousList, 'chevron-left', 'aria-controls="board" aria-describedby="board-navigation-help" aria-keyshortcuts="ArrowLeft" data-direction="-1"', p.listShortcut(t.previousList, '←'))}
          ${iconButton('board.scroll', t.nextList, 'chevron-right', 'aria-controls="board" aria-describedby="board-navigation-help" aria-keyshortcuts="ArrowRight" data-direction="1"', p.listShortcut(t.nextList, '→'))}
          <span id="board-navigation-help" class="sr-only">${t.listArrowKeys}</span>
        </div>
      </div>` : ''}
    </div>`;
}

export function workspaceHTML(state, cat, expandedCompleted) {
  return `<main id="main" tabindex="-1" aria-label="Noticas, tasks and ideas">
    <header class="topbar">${categoryNavigationHTML(state, cat)}</header>
    ${categoryPanelHTML(cat, expandedCompleted)}
  </main>`;
}

function searchHighlightHTML(text, ranges) {
  let html = '', cursor = 0;
  for (const [start, end] of ranges) {
    html += `${e(text.slice(cursor, start))}<mark>${e(text.slice(start, end))}</mark>`;
    cursor = end;
  }
  return html + e(text.slice(cursor));
}

export function searchResultsHTML(results) {
  return results.map(({ category, list, task, excerpt, titleMatches, excerptMatches }) => `<li>
    <button type="button" class="search-result" data-action="search.open" data-id="${task.id}" data-category-id="${category.id}">
      <span class="search-result-title">${searchHighlightHTML(task.title.normalize(), titleMatches)}</span>
      ${excerpt ? `<span class="search-result-excerpt">${searchHighlightHTML(excerpt, excerptMatches)}</span>` : ''}
      <span class="search-result-meta">${e(category.name)} <span aria-hidden="true">›</span> ${e(list.name)}${task.done ? ` · ${t.searchCompleted}` : ''}</span>
    </button>
  </li>`).join('');
}

export function recentSearchesHTML(queries) {
  return queries.map(query => {
    const attrs = `data-query="${e(query)}"`;
    return `<li class="search-history-row">
      ${button('search.use-recent', query, null, 'search-result', attrs)}
      ${iconButton('search.remove-recent', p.removeRecentSearch(query), 'close', attrs, t.removeRecentSearch)}
    </li>`;
  }).join('');
}

export function toastHTML(toast, hasDeletions) {
  return `<span${toast.limit ? ' class="workspace-limit-message"' : toast.listMove ? ' class="list-move-message"' : ''}>${e(toast.message)}</span>
    ${toast.undoAction && (toast.undoAction !== 'undo' || hasDeletions) ? button(toast.undoAction, t.undo, null, 'toast-undo') : ''}
    ${iconButton('toast.close', t.dismiss, 'close', '', null)}`;
}

export function compactDialogHTML(title, body, actions, {
  wide = false, form = false, titleId = 'dialog-title', headerBack = false, headerClose = false, hideTitle = false,
} = {}) {
  const tag = form ? 'form' : 'div';
  const heading = `<h2 id="${titleId}" tabindex="-1"${hideTitle ? ' class="sr-only"' : ''}>${e(title)}</h2>`;
  const back = headerBack ? iconButton('dialog.back', t.back, 'chevron-left', 'data-dialog-control="back"', null) : '';
  const close = headerClose ? iconButton('dialog.close', t.close, 'close', 'data-dialog-control="close"', null) : '';
  return `<${tag} class="compact-dialog${wide ? ' compact-dialog-wide' : ''}">
    ${back || close ? `<div class="compact-dialog-heading">${back}${heading}${close}</div>` : heading}
    <div class="compact-dialog-body">${body}</div>
    ${actions ? `<div class="dialog-actions">${actions}</div>` : ''}
  </${tag}>`;
}
