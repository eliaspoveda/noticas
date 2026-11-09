import { copy as t, phrases as p, escapeHTML as e, linkify } from './text.js';
import { icon } from './icons.js';

export function button(action, label, glyph, className = '', attrs = '') {
  return `<button type="button" data-action="${action}" class="${className}" ${attrs}>${glyph ? icon(glyph) : ''}<span>${e(label)}</span></button>`;
}

export function iconButton(action, label, glyph, attrs = '') {
  const escapedLabel = e(label);
  return button(action, label, glyph, 'icon-button', `aria-label="${escapedLabel}" title="${escapedLabel}" ${attrs}`);
}

export function highlightPickerHTML(selected) {
  const options = Object.entries(t.highlightColours).map(([colour, label]) => `<label class="highlight-option" data-highlight="${colour}">
    <input type="radio" class="sr-only" name="highlight-colour" value="${colour}"
      aria-label="${e(label)}"${colour === selected ? ' checked' : ''}>
    <span class="highlight-swatch" aria-hidden="true">${icon('check')}</span>
  </label>`).join('');
  return `<div class="highlight-picker">
    <div class="highlight-row" role="radiogroup" aria-labelledby="highlight-colour-label">
      <span id="highlight-colour-label">${t.highlightColour}</span>
      <div class="highlight-options">${options}</div>
    </div>
    <p class="highlight-status danger-text" role="status"></p>
  </div>`;
}

function categoryNavigationHTML({ categories }, cat, hosted) {
  const tabs = categories.map(({ id, name }) => {
    const selected = id === cat?.id;
    return `<button type="button" id="category-tab-${id}" class="category-tab" role="tab"
      aria-selected="${selected}" aria-controls="category-panel" aria-haspopup="menu" aria-expanded="false"
      aria-keyshortcuts="Shift+Space Shift+F10 ContextMenu" tabindex="${selected ? 0 : -1}"
      data-action="category.select" data-id="${id}" data-category="${id}"><span class="category-tab-content"><span class="category-tab-pill"><span class="category-name">${e(name)}</span></span></span></button>`;
  }).join('');
  return `<div class="category-navigation">
    <div class="category-tabs" role="tablist" aria-label="Categories">${tabs}</div>
    ${hosted ? '<button type="button" class="sync-status" data-action="sync" aria-haspopup="dialog"><span role="status"></span><span aria-hidden="true">›</span></button>' : ''}
    <div class="category-actions">
      ${iconButton('search', t.searchTasks, 'search', 'aria-controls="task-search" aria-expanded="false"')}
      <form id="task-search" class="task-search" role="search" inert>
        <div class="search-field">
          <input type="search" aria-label="${t.searchTasks}" placeholder="${t.searchPlaceholder}" maxlength="10000" autocomplete="off" spellcheck="false" enterkeyhint="go">
        </div>
        <div class="search-panel" hidden>
          <p class="search-status" role="status" hidden>${t.searchEmpty}</p>
          <ul class="search-results" role="list" hidden></ul>
        </div>
      </form>
      ${iconButton('category.menu', 'Options', 'dots', 'aria-haspopup="menu" aria-expanded="false"')}
    </div>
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
    <div class="task-text">
      <div class="task-title">
        ${taskFieldHTML(task, 'title')}
        ${iconButton('task.menu', p.menu(task.title), 'dots', 'aria-haspopup="menu" aria-expanded="false"')}
      </div>
      ${taskFieldHTML(task, 'body')}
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
      <h2 id="list-${list.id}"><button type="button" class="list-title-drag" data-drag="${list.id}" data-action="list.title"
        aria-label="${e(p.editField('title', list.name))}" aria-describedby="list-move-help">${e(list.name)}</button></h2>
      ${iconButton('task.add', t.addTask, 'plus', attrs)}
      ${iconButton('list.menu', p.menu(list.name), 'dots', `${attrs} aria-haspopup="menu" aria-expanded="false"`)}
    </header>
    <div class="list-body">
      <div class="task-list">${active.map(task => taskHTML(task, list.id)).join('')}</div>
      <details class="completed-section" ${completed.length && expanded ? 'open' : ''}>
        <summary class="completed-toggle"><span class="completed-label">${p.completed(completed.length)}</span></summary>
        <div class="completed-task-list">${completed.map(task => taskHTML(task, list.id)).join('')}</div>
      </details>
    </div>
  </section>`;
}

export function workspaceHTML(state, cat, expandedCompleted, hosted = false) {
  const hasLists = Boolean(cat?.lists.length);
  let contents;
  if (hasLists) {
    contents = cat.lists.map(list => listHTML(list, expandedCompleted.has(list.id))).join('');
  } else if (cat) {
    contents = button('list.add', t.addList, 'plus', 'primary-button empty-list-button');
  } else {
    contents = `<div class="empty-board">
      <span class="empty-symbol">${icon('sprout')}</span>
      <h2>${t.emptyCategories}</h2>
      <p>${t.emptyCategoriesBody}</p>
      ${button('category.add', t.newCategory, 'plus', 'primary-button')}
    </div>`;
  }
  const panelAttrs = cat ? `role="tabpanel" aria-labelledby="category-tab-${cat.id}"` : 'aria-label="Your space"';
  return `<main id="main" tabindex="-1" aria-label="Noticas, tasks and ideas">
    <header class="topbar">${categoryNavigationHTML(state, cat, hosted)}</header>
    <div id="category-panel" class="category-panel" ${panelAttrs}>
      <div id="storage-warning" role="alert" hidden></div>
      <div id="board" class="board ${hasLists ? '' : 'board-empty'}" role="region" aria-label="${e(cat?.name || 'Your')} lists" tabindex="0">
        ${contents}
      </div>
    </div>
  </main>`;
}

export function searchResultsHTML(results) {
  return results.map(({ category, list, task, excerpt }) => `<li>
    <button type="button" class="search-result" data-action="search.open" data-id="${task.id}" data-category-id="${category.id}">
      <span class="search-result-meta">${e(category.name)} <span aria-hidden="true">›</span> ${e(list.name)}${task.done ? ` · ${t.searchCompleted}` : ''}</span>
      <span class="search-result-title">${e(task.title)}</span>
      ${excerpt ? `<span class="search-result-excerpt">${e(excerpt)}</span>` : ''}
    </button>
  </li>`).join('');
}

export function toastHTML(toast, hasDeletions) {
  return `<span${toast.listMove ? ' class="list-move-message"' : ''}>${e(toast.message)}</span>
    ${toast.undoAction !== 'undo' || hasDeletions ? button(toast.undoAction, t.undo, null, 'toast-undo') : ''}
    ${toast.taskId ? '' : iconButton('toast.close', t.dismiss, 'close')}`;
}

export function compactDialogHTML(title, body, actions, { wide = false, form = false, titleId = 'dialog-title', headerClose = false } = {}) {
  const tag = form ? 'form' : 'div';
  const heading = `<h2 id="${titleId}" tabindex="-1">${e(title)}</h2>`;
  return `<${tag} class="compact-dialog${wide ? ' compact-dialog-wide' : ''}">
    ${headerClose ? `<div class="compact-dialog-heading">${heading}${iconButton('dialog.close', t.close, 'close')}</div>` : heading}
    <div class="compact-dialog-body">${body}</div>
    ${actions ? `<div class="dialog-actions">${actions}</div>` : ''}
  </${tag}>`;
}

export function dialogHeading(glyph) {
  const symbol = glyph ? `<span class="dialog-icon">${icon(glyph)}</span>` : '';
  return `<div class="dialog-heading">${symbol}${iconButton('dialog.close', t.close, 'close')}</div>`;
}
