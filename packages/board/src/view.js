import { copy as t, phrases as p, escapeHTML as e, plainLinkify, cardLinkPillsHTML, linkButtonsHTML } from './text.js';
import { icon } from './icons.js';
import { account } from './account.js';
import { TITLE_LIMIT, archivedCategories, archivedLists, isArchivedCategory, isArchivedList, isNote, isSharedCategory, itemName, shownCategories, shownLists, listTabLabel, sortOrderOf, sortedTaskGroups, taskCount } from './core.js';
import { describeRepeat, formatReminder, reminderChipHTML } from './reminder-format.js';
import { categoryIcon } from './category-icons.js';
import { showBullets } from './bullets.js';
import { sidebarWidths } from './sidebar.js';
import { categoryTabsPosition } from './category-tabs.js';
import { imageAddHTML, imagesHTML } from './image-views.js';
import { prefersReducedMotion } from './motion.js';
import { isAndroid } from './platform.js';
import { button, compactDialogHTML, iconButton } from './dialog-shell.js';
export { button, compactDialogHTML, iconButton };

/**
 * @typedef {import('./core.js').Workspace} Workspace
 * @typedef {import('./core.js').Category} Category
 * @typedef {import('./core.js').List} List
 * @typedef {import('./core.js').Item} Item
 * @typedef {import('../../core/src/reminders.js').Reminder} Reminder
 * @typedef {{ category: Category, list: List, task: Item, excerpt: string, titleMatches: Array<[number, number]>, excerptMatches: Array<[number, number]> }} SearchResult
 */

/** @param {Category} category */
export const categoryIconHTML = category => icon(categoryIcon(category)).replace('<svg ', '<svg class="category-icon" ');

// Shown in empty lists until the workspace has its first task, then never again unless every task is gone.
/** @param {Workspace} state */
export const firstTaskHint = state => state.categories.some(cat => taskCount(cat)) ? '' : t.firstTaskHint;

// Where an item is: its category (with icon), quieter, then its list. Screen readers hear "Home, This week".
/** @param {Category | string | null | undefined} category @param {string} list */
export const placeHTML = (category, list) => {
  const name = typeof category === 'string' ? category : category?.name;
  const iconHTML = category && typeof category !== 'string' ? categoryIconHTML(category) : '';
  return name
    ? `<span class="place-category">${iconHTML}${e(name)}</span><span class="place-separator" aria-hidden="true"> / </span><span class="sr-only">, </span>${e(list)}`
    : e(list);
};

// When sync pauses for a newer Noticas, the Android app links to the newer APK, which the browser downloads.
/** @param {string} attrs */
const androidDownloadHTML = attrs => `<a class="banner-action" href="" data-android-download ${attrs}><span>${t.androidUpdateDownload}</span></a>`;

/** @param {string} name @param {string} className @param {string} helpId @param {boolean} [disabled] */
export function reorderHandleHTML(name, className, helpId, disabled = false) {
  return `<button type="button" class="icon-button ${className}" data-drag aria-label="${e(p.drag(name))}"
    aria-describedby="${helpId}"${disabled ? ' disabled' : ''}>${icon('grip')}</button>`;
}

export const workspaceLimitHTML = '<p class="danger-text" data-workspace-limit role="alert" hidden></p>';

/** @param {string} id */
export function storageWarningHTML(id) {
  return `<div id="${id}" class="storage-warning banner-warning" hidden>
    <div class="storage-warning-copy" role="alert">
      <strong hidden>${t.workspaceUpdatedInAnotherTab}</strong>
      <span id="${id}-detail"></span>
    </div>
    ${button('retry', t.retrySave, null, 'banner-action', 'hidden')}
    ${button('workspace.reload', t.reloadWorkspace, null, 'primary-button', `aria-describedby="${id}-detail" hidden`)}
  </div>`;
}

// While a signed-in device waits for its first lists, only Settings can be used.
// An archived category shows in the sidebar and the bar only while it is open, at the end, marked as archived.
/** @param {Workspace} state @param {Category | undefined} cat @param {boolean} [loading] */
function categoryNavigationHTML(state, cat, loading = false) {
  const waiting = loading ? ' inert' : '';
  const tabs = shownCategories(state).map(category => {
    const { id, name } = category;
    const selected = id === cat?.id;
    const label = e(name);
    const archived = isArchivedCategory(category);
    return `<button type="button" id="category-tab-${id}" class="category-tab${archived ? ' category-tab-archived' : ''}" role="tab"
      aria-selected="${selected}" aria-controls="category-panel" aria-haspopup="menu" aria-expanded="false"
      aria-keyshortcuts="Shift+Space Shift+F10 ContextMenu" tabindex="${selected ? 0 : -1}"
      data-action="category.select" data-id="${id}" data-category="${id}"><span class="category-tab-content">
        ${selected ? '<span class="category-tab-indicator" aria-hidden="true"></span>' : ''}
        ${categoryIconHTML(category)}<span class="category-name" data-label="${label}">${label}</span>${archived ? `<span class="sr-only">, ${t.searchArchived}</span>` : ''}
      </span></button>`;
  }).join('');
  // A row between Search and Settings opens the archived categories and lists, when there are any. It is as quiet as
  // they are, and always shows its name too.
  const hasArchived = archivedCategories(state).length || archivedLists(state).length;
  const archivedRow = hasArchived ? `<button type="button" id="desktop-category-archived" class="category-add-row category-archived-row" data-action="category.archived"
      aria-label="${t.archivedCategoriesTitle}" aria-haspopup="dialog"><span class="category-tab-content">${icon('archive')}<span class="category-name" aria-hidden="true">${t.archivedCategories}</span></span></button>` : '';
  const dialogAttrs = 'aria-haspopup="dialog" aria-controls="editor"';
  // A shared category says so with the people icon after its name, which opens who it is shared with. It
  // is always there, hidden for a category that isn't shared, so switching categories only has to show or hide it.
  const shared = Boolean(cat && account.id && isSharedCategory(cat));
  const shareButton = button('category.share', t.sharedCategory, 'people', 'icon-button category-share-button',
    `id="category-share" data-id="${cat?.id ?? ''}" aria-label="${t.sharedCategory}" data-tooltip="${t.sharedCategory}" aria-haspopup="dialog"${shared ? '' : ' hidden'}`);
  const categoryMenuButton = button('category.menu', t.categoryOptions, 'chevron-down', 'icon-button category-menu-button',
    `id="category-menu" data-id="${cat?.id ?? ''}" aria-label="${t.categoryOptions}" data-tooltip="${t.categoryOptions}" aria-haspopup="menu" aria-expanded="false"${waiting}${cat ? '' : ' hidden'}`);
  return `<div class="sidebar">
    <div class="desktop-category-navigation"${waiting}>
      <div id="category-tabs" class="category-tabs" role="tablist" aria-label="Categories" aria-orientation="${categoryTabsPosition() === 'side' ? 'vertical' : 'horizontal'}">${tabs}</div>
      <div class="category-tab-actions">
        <button type="button" id="desktop-category-add" class="category-add-row" data-action="category.add"
          aria-label="${t.newCategory}" aria-haspopup="dialog"><span class="category-tab-content">${icon('plus')}<span class="category-name" aria-hidden="true">${t.newCategory}</span></span></button>
      </div>
    </div>
    <button type="button" id="desktop-sidebar-search" class="category-add-row sidebar-search-row" data-action="search"
      aria-label="${t.searchTasks}" aria-controls="task-search" aria-expanded="false" aria-keyshortcuts="Control+K Meta+K"${waiting}><span class="category-tab-content">${icon('search')}<span class="category-name" aria-hidden="true">${t.searchPlaceholder}</span></span></button>
    ${archivedRow}
    <button type="button" id="desktop-sidebar-settings" class="category-add-row sidebar-settings-row" data-action="settings"
      aria-label="${t.settings}" ${dialogAttrs}><span class="category-tab-content">${icon('gear')}<span class="category-name" aria-hidden="true">${t.settings}</span></span></button>
    <div class="sidebar-resize" role="separator" tabindex="0" aria-orientation="vertical" aria-label="${t.resizeSidebar}"
      aria-controls="category-tabs" aria-valuemin="${sidebarWidths.collapsed}"></div>
  </div>
  <div class="category-navigation">
    <div class="category-title-trigger"><h1 id="category-heading" class="category-heading sr-only">${e(cat?.name ?? t.categories)}</h1>${categoryMenuButton}</div>${shareButton}
    <div class="category-actions">
      ${button('search', t.searchPlaceholder, 'search', 'icon-button', `aria-label="${t.searchTasks}" data-tooltip="${t.searchPlaceholder}" aria-controls="task-search" aria-expanded="false" aria-keyshortcuts="Control+K Meta+K"${waiting}`)}
    </div>
    ${iconButton('settings', t.settings, 'gear', dialogAttrs)}
  </div>`;
}

function taskSearchHTML() {
  return `<form id="task-search" class="task-search" role="search" inert>
    <div class="search-field">
      ${iconButton('search.close', t.back, 'back', '', null)}
      <span class="search-field-icon" aria-hidden="true">${icon('search')}</span>
      <input type="search" aria-label="${t.searchTasks}" placeholder="${t.searchTasks}" maxlength="10000" autocomplete="off" spellcheck="false" enterkeyhint="go">
      ${iconButton('search.clear', 'Clear search', 'close', '', 'hidden')}
    </div>
    <div class="search-panel" hidden>
      <div class="search-scope" role="group" aria-label="${t.searchScopeLabel}" hidden>
        <button type="button" class="search-scope-option" data-action="search.scope" data-scope="all" aria-pressed="true">${t.searchAllCategories}</button>
        <button type="button" class="search-scope-option" data-action="search.scope" data-scope="current" aria-pressed="false"></button>
      </div>
      <p class="search-status" role="status" hidden>${t.searchEmpty}</p>
      <div class="search-history-head" hidden>
        <span>${t.recentSearches}</span>
        ${button('search.clear-recent', t.clearRecentSearches, null, '', `aria-label="${t.clearRecentSearchesLabel}"`)}
      </div>
      <ul class="search-results" role="list" hidden></ul>
    </div>
  </form>`;
}

// Phones switch categories from a bar of icons along the bottom of the screen, where the thumb rests. Hidden when
// there is only one category, since Settings also opens Manage categories. category-bar.js hides the categories that
// don't fit behind More, which leads to Manage categories too and shows only when needed.
/** @param {Workspace} state @param {Category | undefined} cat @param {boolean} [loading] */
function categoryBarHTML(state, cat, loading = false) {
  const categories = shownCategories(state);
  if (categories.length < 2) return '';
  // Each tab shows its icon; the names are for screen readers, since the title above names the open category.
  const tabs = categories.map(category => `<button type="button" class="category-bar-tab${isArchivedCategory(category) ? ' category-bar-tab-archived' : ''}" data-action="category.select"
      data-id="${category.id}" aria-label="${e(category.name)}"${category.id === cat?.id ? ' aria-current="true"' : ''}><span class="category-bar-tab-content">
      ${categoryIconHTML(category)}<span class="category-name">${e(category.name)}</span></span></button>`).join('');
  return `<nav class="category-bar" aria-label="${t.categories}"${loading ? ' inert' : ''}>
    <span class="category-bar-indicator" aria-hidden="true" hidden></span>
    ${tabs}
    ${button('category.picker', t.categoryOptions, 'dots', 'icon-button category-bar-end',
      `id="category-bar-more" aria-label="${t.categoryOptions}" aria-haspopup="menu" aria-expanded="false"`)}
  </nav>`;
}

/** @param {List[]} lists */
function listNavigationHTML(lists) {
  const tabs = lists.map(list => {
    const { id, name } = list;
    const archived = isArchivedList(list);
    return `<button type="button" class="list-tab${archived ? ' list-tab-archived' : ''}" data-action="list.select" data-id="${id}"
      aria-controls="board-list-${id}"${lists.length > 1 ? ' aria-keyshortcuts="Shift+Space"' : ''}><span class="list-tab-name">${e(listTabLabel(name))}</span>${archived ? `<span class="sr-only">, ${t.searchArchived}</span>` : ''}<span class="list-tab-indicator" aria-hidden="true"></span></button>`;
  }).join('');
  return `<nav class="list-navigation" aria-label="Lists">
    <div class="list-tabs">${tabs}${iconButton('list.add', t.addList, 'plus')}</div>
  </nav>`;
}

/** @param {Item} task @param {'title' | 'details'} field */
export function taskFieldHTML(task, field) {
  if (field === 'details' && !task.details) {
    return `<div class="task-details-prompt" inert><div>${taskPromptFieldHTML('details', t.addDescription, t.description)}</div></div>`;
  }
  const tag = field === 'title' ? 'h3' : 'p';
  const content = plainLinkify(task[field]);
  // A long title or description shows its first lines on the card, as a note's text does; editing shows all of it.
  const text = `<span class="${field === 'title' ? 'task-title-text' : 'note-text-lines'}">${content}</span>`;
  const open = field === 'title'
    ? `<button type="button" class="task-field-trigger" data-action="task.open" aria-haspopup="dialog" aria-label="${e(p.openTask(task.title))}"></button>` : '';
  const edit = `<button type="button" class="task-field-trigger" data-action="task.inline" data-field="${field}" aria-label="${e(p.editField(field, task.title))}"></button>`;
  return `<${tag} class="task-field">${text}${open}${edit}</${tag}>`;
}

/** @param {HTMLElement} input */
export function resizeTaskInput(input) {
  input.style.height = '0';
  input.style.height = `${input.scrollHeight}px`;
}

/**
 * @param {EventTarget} scope
 * @param {HTMLInputElement | HTMLTextAreaElement} title
 * @param {() => unknown} hasContent
 * @param {AbortSignal} signal
 */
export function watchUntitledDraftUnload(scope, title, hasContent, signal) {
  const needsConfirmation = () => !title.value.trim() && hasContent();
  /** @param {BeforeUnloadEvent} event */
  const confirmUnload = event => {
    if (!needsConfirmation()) return;
    event.preventDefault();
    event.returnValue = true;
  };
  function update() {
    if (needsConfirmation()) window.addEventListener('beforeunload', confirmUnload, { signal });
    else window.removeEventListener('beforeunload', confirmUnload);
  }
  scope.addEventListener('input', update, { signal });
  scope.addEventListener('change', update, { signal });
  update();
  return update;
}

/** @param {HTMLElement} input @param {(message: string) => void} announce */
export function showTaskTitleRequired(input, announce) {
  input.setAttribute('aria-invalid', 'true');
  input.focus();
  announce(t.taskTitleRequired);
  const row = input.parentElement;
  if (!row?.animate) return;
  const circle = input.closest('.task')?.querySelector(':scope > .task-check');
  const parts = circle ? [row, circle] : [row];
  const reducedMotion = prefersReducedMotion();
  const fadeDuration = 240;
  const holdDuration = 4000;
  const duration = holdDuration + 2 * fadeDuration;
  const tints = parts.map(part => {
    for (const animation of part.getAnimations()) {
      if (animation.id === 'task-title-shake' || animation.id === 'task-title-tint') animation.cancel();
    }
    const tint = part.animate([
      { '--task-title-tint': '0%' },
      { '--task-title-tint': '100%', offset: fadeDuration / duration },
      { '--task-title-tint': '100%', offset: 1 - fadeDuration / duration },
      { '--task-title-tint': '0%' },
    ], { id: 'task-title-tint', duration });
    if (!reducedMotion) {
      part.animate({ translate: ['0', '-4px', '4px', '-3px', '2px', '0'] },
        { id: 'task-title-shake', duration: fadeDuration });
    }
    return tint;
  });
  const typing = new AbortController();
  input.addEventListener('input', () => {
    for (const tint of tints) {
      if (tint.playState === 'idle' || tint.playState === 'finished') continue;
      const part = /** @type {KeyframeEffect | null} */ (tint.effect)?.target;
      if (!part) continue;
      const currentTint = getComputedStyle(part).getPropertyValue('--task-title-tint');
      tint.cancel();
      part.animate([{ '--task-title-tint': currentTint }, { '--task-title-tint': '0%' }],
        { id: 'task-title-tint', duration: fadeDuration });
    }
  }, { once: true, signal: typing.signal });
  void Promise.allSettled(tints.map(tint => tint.finished)).then(() => typing.abort());
}

/** @param {Item} task */
export function taskToggleLabel(task) {
  return task.done ? p.reopen(task.title) : p.complete(task.title);
}

/** @param {Item | null} [task] @param {string | null} [action] */
export function taskCheckHTML(task, action) {
  const mark = `<span>${icon('task-check')}</span>`;
  if (!task) return `<span class="task-check" aria-hidden="true">${mark}</span>`;
  return `<label class="task-check">
    <input type="checkbox"${action ? ` data-action="${action}"` : ''} ${task.done ? 'checked' : ''} aria-label="${e(taskToggleLabel(task))}">
    ${mark}
  </label>`;
}

/** @param {Item} task @param {string} listId @param {string} [parentId] */
export function taskHTML(task, listId, parentId) {
  return `<article class="task ${task.done ? 'completed' : ''}" data-task="${task.id}" data-list-id="${listId}"${parentId ? ` data-parent-task="${parentId}"` : ''}
    tabindex="0" aria-label="${e(p.dragTask(task.title))}" aria-describedby="task-move-help${parentId ? ' task-child-help' : ''}">
    <span class="task-highlight" aria-hidden="true"></span>
    ${taskCheckHTML(task, 'task.toggle')}
    <div class="task-text">
      <div class="task-title">
        ${taskFieldHTML(task, 'title')}
        ${iconButton('task.menu', p.menu(task.title), 'dots', 'aria-haspopup="menu" aria-expanded="false"', null)}
      </div>
      ${taskFieldHTML(task, 'details')}
      ${imagesHTML(task.images)}
      ${cardLinkPillsHTML(task.title, task.details)}
      ${reminderChipHTML(task)}
    </div>
  </article>`;
}

// On the board a clamped note collapses blank lines into a small gap between paragraphs so its lines go to text;
// when a note has room to show whole, `--blank-lines` restores each blank-line gap at full line height.
/** @param {string} details */
export function noteTextHTML(details) {
  const parts = details.split(/(\n(?:[ \t]*\n)+)/);
  /** @type {string[]} */
  const html = [];
  let pendingBlankLines = 0;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (i % 2) {
      if (html.length) pendingBlankLines += part.split('\n').length - 2;
      continue;
    }
    if (!part.trim()) continue;
    const text = part.replace(/^(?:[ \t]*\n)+|(?:\n[ \t]*)+$/g, '');
    const style = html.length && pendingBlankLines > 1 ? ` style="--blank-lines:${pendingBlankLines}"` : '';
    html.push(`<span class="note-paragraph"${style}>${plainLinkify(showBullets(text))}</span>`);
    pendingBlankLines = 0;
  }
  return html.join('');
}

/** @param {Item} note */
export function noteTitleRowHTML(note) {
  const name = itemName(note);
  const open = `<button type="button" class="task-field-trigger" data-action="note.open" aria-haspopup="dialog" aria-label="${e(p.openNote(name))}"></button>`;
  const text = `<p class="task-field note-text"><span class="note-text-lines">${noteTextHTML(note.details)}</span>${open}</p>`;
  return `<div class="task-title">
    ${note.title ? `<h3 class="task-field"><span class="task-title-text">${plainLinkify(note.title)}</span>${open}</h3>` : text}
    ${iconButton('task.menu', p.menu(name), 'dots', 'aria-haspopup="menu" aria-expanded="false"', null)}
  </div>`;
}

/** @param {Item} note */
export function noteDetailsHTML(note) {
  return note.title && note.details
    ? `<p class="task-field note-text"><span class="note-text-lines">${noteTextHTML(note.details)}</span></p>`
    : '';
}

// A note shows its title, if it has one, and the start of its text. The whole card opens the note.
/** @param {Item} note @param {string} listId */
export function noteHTML(note, listId) {
  const name = itemName(note);
  return `<article class="task note" data-task="${note.id}" data-list-id="${listId}"
    tabindex="0" aria-label="${e(p.dragNote(name))}" aria-describedby="task-move-help">
    <span class="task-highlight" aria-hidden="true"></span>
    <div class="task-text">
      ${noteTitleRowHTML(note)}
      ${noteDetailsHTML(note)}
      ${imagesHTML(note.images)}
      ${cardLinkPillsHTML(note.title, note.details)}
      ${reminderChipHTML(note)}
    </div>
  </article>`;
}

/** @param {string} field @param {string} hint @param {string} [label] */
function taskPromptFieldHTML(field, hint, label = hint) {
  const tag = field === 'title' ? 'h3' : field === 'details' ? 'p' : 'div';
  const limits = field === 'details' ? 'maxlength="10000"' : `maxlength="${TITLE_LIMIT}"${field === 'title' ? ' required' : ''}`;
  return `<${tag} class="task-field"><textarea class="task-prompt-input"
    name="${field}" rows="1" ${limits} placeholder="${hint}" aria-label="${label}"
    aria-describedby="inline-edit-help" ${field === 'details' ? 'data-multiline aria-keyshortcuts="Control+Enter Meta+Enter Escape"' : 'aria-keyshortcuts="Enter Control+Enter Meta+Enter Escape"'}></textarea><span
    class="task-input-hint" aria-hidden="true">${hint}</span></${tag}>`;
}

export function taskSubtaskPromptHTML() {
  return `<div class="task-subtask-prompt">
    ${taskCheckHTML()}${taskPromptFieldHTML('subtask', t.addSubtask, t.subtaskTitle)}
  </div>`;
}

// A task edited in place lists its completed subtasks below the field for new ones, as its page does on phones;
// on the board they show only in Completed.
export const inlineSubtasksHTML = `<div class="task-inline-subtasks" inert><div>
  <div class="task task-subtask-editor"><div class="task-text task-subtask-inputs"></div><div class="task-done-subtasks" hidden></div></div>
</div></div>`;

/** @param {Item} task */
export function inlineDoneSubtaskHTML(task) {
  return `<div class="task-subtask-prompt task-done-subtask" data-done-subtask="${task.id}">
    ${taskCheckHTML(task)}<span class="task-field">${e(task.title)}</span>
  </div>`;
}

// First in the row of an item's tools, before Add image and Add reminder, where it never moves, a button shows or hides the checkbox before an item's title: an item with one is
// a task, and one without a note.
/** @param {boolean} on */
export function checkboxToolHTML(on) {
  return `<button type="button" class="icon-button checkbox-tool" aria-label="${t.checkbox}" aria-pressed="${on}"
    data-tooltip="${on ? t.removeCheckbox : t.addCheckbox}">${icon('checkbox')}</button>`;
}
// Shared bottom-left toolbar for desktop inline editing (new drafts, saved tasks, and saved notes).
/** @param {boolean} checked */
export function inlineEditToolsHTML(checked) {
  return `<div class="task-edit-tools">${checkboxToolHTML(checked)}${imageAddHTML}<div class="task-reminder-row">
      <button type="button" class="task-inline-reminder" data-action="task.reminder" aria-haspopup="dialog" aria-expanded="false">
        ${icon('bell')}<span></span></button>
      <button type="button" class="icon-button task-inline-reminder-clear" aria-label="Remove reminder" hidden>${icon('close')}</button></div></div>`;
}
// `locked` once a draft has been saved, as leaving the page does: from then on its card's menu changes it.
/** @param {Element} tool @param {boolean} on @param {boolean} [locked] */
export function showCheckboxTool(tool, on, locked = false) {
  const button = /** @type {HTMLButtonElement} */ (tool);
  button.setAttribute('aria-pressed', String(on));
  button.dataset.tooltip = on ? t.removeCheckbox : t.addCheckbox;
  button.disabled = locked;
}
// `press` hears whether the keyboard pressed it. A tap leaves the focus, and a phone's keyboard, with the field being
// typed in.
/** @param {HTMLElement} tool @param {(keyboard: boolean) => void} press @param {AbortSignal} signal */
export function attachCheckboxTool(tool, press, signal) {
  for (const type of ['pointerdown', 'mousedown']) tool.addEventListener(type, event => event.preventDefault(), { signal });
  tool.addEventListener('click', event => {
    event.stopPropagation();
    press(event.detail === 0);
  }, { signal });
}

// The reminder among the tools of a task's or note's page: a bell, with the date beside it and a button to remove it
// once one is set.
export const pageReminderHTML = `
  <div class="task-screen-reminder">
    <button type="button" class="task-screen-reminder-button" aria-haspopup="dialog" aria-expanded="false">
      ${icon('bell')}<span class="task-screen-reminder-label"></span>${icon('repeat')}
    </button>
    ${iconButton('task.remove-reminder', 'Remove reminder', 'close', 'hidden', null)}
  </div>`;
/** @param {Element} row @param {Reminder | null | undefined} reminder @param {boolean} overdue */
export function showPageReminder(row, reminder, overdue) {
  const button = /** @type {HTMLElement} */ (row.querySelector('.task-screen-reminder-button'));
  const label = /** @type {HTMLElement} */ (button.querySelector('.task-screen-reminder-label'));
  label.textContent = reminder ? formatReminder(reminder) : t.addReminder;
  const repeat = reminder?.repeat ? describeRepeat(reminder.repeat) : '';
  button.classList.toggle('has-value', Boolean(reminder));
  button.classList.toggle('is-overdue', Boolean(reminder) && overdue);
  /** @type {SVGElement} */ (button.querySelector('svg:last-child')).style.display = repeat ? '' : 'none';
  button.setAttribute('aria-label', reminder
    ? `Reminder ${label.textContent}${repeat ? `, repeats ${repeat.toLowerCase()}` : ''}. Change reminder` : t.addReminder);
  /** @type {HTMLElement} */ (row.querySelector('[data-action="task.remove-reminder"]')).hidden = !reminder;
}

/**
 * Keeps an `.item-links` container synced to the URLs inside `title` and `details` fields.
 * @param {HTMLElement | null} container
 * @param {HTMLInputElement | HTMLTextAreaElement} title
 * @param {HTMLInputElement | HTMLTextAreaElement} details
 * @param {AbortSignal} signal
 */
export function bindLiveLinks(container, title, details, signal) {
  if (!container) return;
  const showLinks = () => {
    container.innerHTML = linkButtonsHTML(title.value, details.value);
    container.hidden = !container.childElementCount;
  };
  showLinks();
  title.addEventListener('input', showLinks, { signal });
  details.addEventListener('input', showLinks, { signal });
}

/**
 * Capture-phase Ctrl+Enter / Cmd+Enter submit handler for textareas inside a page dialog surface.
 * @param {HTMLElement} surface
 * @param {() => void} onSubmit
 * @param {AbortSignal} signal
 */
export function bindCtrlEnterSubmit(surface, onSubmit, signal) {
  surface.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.isComposing
        || !(event.target instanceof HTMLTextAreaElement)) return;
    event.preventDefault();
    event.stopPropagation();
    onSubmit();
  }, { signal, capture: true });
}

/**
 * Fallback textarea auto-sizing for browsers without `CSS.supports('field-sizing: content')`.
 * @param {() => Iterable<HTMLTextAreaElement>} getFields
 * @param {AbortSignal} signal
 * @param {{ target?: EventTarget | null, onResizeEvents?: boolean }} [options]
 */
export function bindAutoResizeFallback(getFields, signal, { target = null, onResizeEvents = false } = {}) {
  if (CSS.supports('field-sizing: content')) return () => {};
  const resize = () => {
    for (const field of getFields()) resizeTaskInput(field);
  };
  if (target) {
    target.addEventListener('input', event => {
      if (event.target instanceof HTMLTextAreaElement) resizeTaskInput(event.target);
    }, { signal });
  } else {
    for (const field of getFields()) {
      field.addEventListener('input', () => resizeTaskInput(field), { signal });
    }
  }
  if (onResizeEvents) window.addEventListener('resize', resize, { signal });
  return resize;
}

/** @param {HTMLInputElement | HTMLTextAreaElement} input @param {string} placeholder */
export function setFieldPlaceholder(input, placeholder) {
  input.placeholder = placeholder;
  const hint = input.nextElementSibling;
  if (hint?.classList?.contains?.('task-input-hint')) hint.textContent = placeholder;
}

/** @param {HTMLInputElement | HTMLTextAreaElement} titleInput @param {HTMLInputElement | HTMLTextAreaElement} detailsInput @param {boolean} asNote */
export function syncItemPlaceholders(titleInput, detailsInput, asNote) {
  setFieldPlaceholder(titleInput, asNote ? t.noteTitle : t.taskTitlePlaceholder);
  setFieldPlaceholder(detailsInput, asNote ? t.notePlaceholder : t.addDescription);
}

// A new item's draft. Its subtasks are added once it is saved.
export function taskDraftHTML() {
  return `<div class="task-draft" inert>
    <article class="task" aria-label="New task">
      <span class="task-highlight" aria-hidden="true"></span>
      ${taskCheckHTML()}
      <div class="task-text">
        ${taskPromptFieldHTML('title', t.taskTitlePlaceholder, t.titlePlaceholder)}
        ${taskPromptFieldHTML('details', t.addDescription, t.description)}
        <div class="task-draft-images"></div>
        <p class="danger-text image-field-error" role="alert" hidden></p>
      </div>
      ${inlineEditToolsHTML(true)}
    </article>
  </div>`;
}

// How many completed tasks an open Completed section draws at first, and how many more each "Show more" adds.
export const COMPLETED_BATCH = 100;

// The cards of a list's first `count` completed tasks, as its Completed section shows them, with how many were drawn
// and how many left out. Subtasks stay with their parent, so a few more than `count` can be drawn. `from` leaves out
// the cards of the first ones, for adding to a section that already shows those.
/**
 * @param {List} list
 * @param {number} count
 * @param {{ completed: Item[], parents: Map<string, string> }} [groups]
 * @param {number} [from]
 */
export function completedCards(list, count, { completed, parents } = sortedTaskGroups(list.tasks, sortOrderOf(list)), from = 0) {
  let drawn = Math.max(0, Math.min(count, completed.length));
  while (drawn > 0 && drawn < completed.length && parents.has(completed[drawn].id)) drawn++;
  return {
    html: completed.slice(from, drawn).map(task => taskHTML(task, list.id, parents.get(task.id))).join(''),
    drawn, undrawn: completed.length - drawn,
  };
}

// A list holds tasks and notes in one order. Consecutive tasks share a .list-card.list-card-tasks container,
// and each standalone note gets its own .list-card.list-card-note container.
/** @param {Item[]} active @param {string} listId @param {Map<string, string>} parents */
export function activeCardsHTML(active, listId, parents) {
  let html = '';
  let taskRun = '';
  const flushTasks = () => {
    if (!taskRun) return;
    html += `<div class="list-card list-card-tasks">${taskRun}</div>`;
    taskRun = '';
  };
  for (const item of active) {
    if (isNote(item)) {
      flushTasks();
      html += `<div class="list-card list-card-note">${noteHTML(item, listId)}</div>`;
    } else {
      taskRun += taskHTML(item, listId, parents.get(item.id));
    }
  }
  flushTasks();
  return html;
}

// Re-groups items inside .task-list into .list-card containers so every standalone note has its own
// .list-card.list-card-note and every maximal run of non-note items shares one .list-card.list-card-tasks.
// Reuses existing .list-card elements in place and performs no DOM writes when already grouped.
/** @param {Element | null | undefined} taskList */
export function syncListCards(taskList) {
  if (!taskList?.classList?.contains?.('task-list')) return;
  const raw = [];
  const existing = [];
  for (const child of [...taskList.children]) {
    if (child.classList?.contains('list-card')) {
      existing.push(child);
      for (const item of [...child.children]) raw.push(item);
    } else {
      raw.push(child);
    }
  }
  /** @type {Array<{ kind: 'gap', item: Element } | { kind: 'note' | 'tasks', items: Element[] }>} */
  const blocks = [];
  /** @type {{ kind: 'tasks', items: Element[] } | null} */
  let currentTasks = null;
  for (const item of raw) {
    if (item.classList?.contains('image-drop-gap')) {
      currentTasks = null;
      blocks.push({ kind: 'gap', item });
    } else if (item.classList?.contains('note')) {
      currentTasks = null;
      blocks.push({ kind: 'note', items: [item] });
    } else if (item.classList?.contains('task-inline-subtasks') && blocks.at(-1)?.kind === 'note') {
      const prev = blocks.at(-1);
      if (prev && prev.kind === 'note') prev.items.push(item);
    } else {
      if (!currentTasks) {
        currentTasks = { kind: 'tasks', items: [] };
        blocks.push(currentTasks);
      }
      currentTasks.items.push(item);
    }
  }
  const used = new Set();
  const desired = blocks.map(block => {
    if (block.kind === 'gap') return block.item;
    const className = block.kind === 'note' ? 'list-card list-card-note' : 'list-card list-card-tasks';
    let card = block.items.map(item => item.parentElement).find(parent => parent?.classList?.contains('list-card') && !used.has(parent));
    if (!card) {
      card = document.createElement('div');
    }
    used.add(card);
    if (card.className !== className) card.className = className;
    for (let i = 0; i < block.items.length; i++) {
      const item = block.items[i];
      if (card.children[i] !== item) card.insertBefore(item, card.children[i] ?? null);
    }
    return card;
  });
  for (const card of existing) {
    if (!used.has(card)) card.remove();
  }
  for (let i = 0; i < desired.length; i++) {
    const node = desired[i];
    if (taskList.children[i] !== node) taskList.insertBefore(node, taskList.children[i] ?? null);
  }
}

/**
 * @param {Element} container
 * @param {Element} element
 * @param {Element | null} [reference]
 */
export function insertBeforeItem(container, element, reference = null) {
  if (reference && container.contains?.(reference)) reference.parentElement?.insertBefore(element, reference);
  else if (container.append) container.append(element);
  else container.insertBefore(element, reference);
  if (container.classList?.contains?.('task-list')) syncListCards(container);
}

// A list can have thousands of completed tasks, and building a card for each made every change on the board slow. A
// closed Completed section holds no cards, and an open one its first `expanded` (true for the first batch);
// `data-undrawn` says how many were left out. The app draws them when the section opens or more are asked for
// (drawCompleted in app.js).
/** @param {import('./core.js').List} list @param {number | boolean} expanded @param {string} [emptyHint] */
export function listHTML(list, expanded, emptyHint = '') {
  const groups = sortedTaskGroups(list.tasks, sortOrderOf(list));
  const { active, completed, parents } = groups;
  const cards = completedCards(list, expanded === true ? COMPLETED_BATCH : Number(expanded) || 0, groups);
  const attrs = `data-id="${list.id}"`;
  // One that can't be shown now says why where its items would be.
  const unavailable = !list.unavailable ? '' : list.unavailable === 'loading' ? t.sharedLoading : list.unavailable === 'clash' ? t.sharedClash : t.sharedUnavailable;
  // A list shared on its own says so with a people button right beside its title, matching shared categories. Lists in
  // a shared category omit it because every list in the category is shared and the category title already shows the icon.
  const inCategory = typeof list.shared?.category === 'string';
  const sharedButton = list.sharedId && !inCategory ? button('list.share', t.sharedList, 'people', 'icon-button list-share-button',
    `aria-label="${t.sharedList}" data-tooltip="${t.sharedList}" ${attrs} aria-haspopup="dialog"${unavailable ? ' disabled' : ''}`) : '';
  return `<section id="board-list-${list.id}" class="list${isArchivedList(list) ? ' list-archived' : ''}" data-list="${list.id}" data-sort-order="${sortOrderOf(list)}"${list.sharedId ? ' data-shared' : ''}${isArchivedList(list) ? ' data-archived' : ''}${unavailable ? ' data-unavailable' : ''} aria-label="${e(list.name)}">
    <header class="list-head">
      <h2><button type="button" class="list-title-drag" data-drag
        aria-label="${e(p.drag(list.name))}" aria-describedby="list-move-help">${e(list.name)}</button>${sharedButton}</h2>
      ${iconButton('list.menu', p.menu(list.name), 'dots', `${attrs} aria-haspopup="menu" aria-expanded="false"`, null)}
      ${button('task.add', t.addItem, 'plus', 'task-add-button', `${attrs} aria-label="${t.addItemLabel}"${unavailable ? ' disabled' : ''}`)}
    </header>
    <div class="list-body">
      <div class="list-scrollbar-track">
        <input class="list-scrollbar" type="range" min="0" aria-orientation="vertical" aria-label="${t.scrollTasks}" hidden>
        <span class="list-touch-scrollbar" aria-hidden="true"></span>
      </div>
      <div class="list-content">
        <div class="task-list">${activeCardsHTML(active, list.id, parents)}</div>
        ${unavailable ? `<p class="list-empty-hint">${e(unavailable)}</p>`
    : list.tasks.length ? '' : `<p class="list-empty-hint"${emptyHint ? ' data-first-task' : ''}>${e(emptyHint || p.emptyList(list.name))}</p>`}
        <div class="completed-section-container">
          <details class="completed-section"${cards.drawn ? ' open' : ''}${cards.undrawn ? ` data-undrawn="${cards.undrawn}"` : ''}>
            <summary class="completed-toggle"><span class="completed-label">${p.completed(completed.length)}</span></summary>
            <div class="completed-task-list">${cards.html}</div>
            <button type="button" class="completed-more" data-action="completed.more"${cards.undrawn ? '' : ' hidden'}>${t.showMore}</button>
          </details>
        </div>
      </div>
    </div>
  </section>`;
}

// `loading` is the status shown instead of an empty board until the first sync brings the lists. `expandedCompleted`
// maps each list whose Completed section is open to how many of its completed tasks to draw.
/**
 * @param {import('./core.js').Category | undefined} cat
 * @param {Map<string, number>} expandedCompleted
 * @param {string} [loading]
 * @param {string} [emptyHint]
 * @param {string | null} [openArchivedListId]
 */
export function categoryPanelHTML(cat, expandedCompleted, loading = '', emptyHint = '', openArchivedListId = null) {
  const lists = shownLists(cat, openArchivedListId);
  const openArchivedList = !isArchivedCategory(cat) && openArchivedListId
    ? lists.find(list => list.id === openArchivedListId && isArchivedList(list)) ?? null : null;
  const hasLists = Boolean(lists.length);
  let contents;
  if (loading) {
    contents = `<p class="board-loading" role="status">${e(loading)}</p>`;
  } else if (hasLists) {
    contents = lists.map(list => listHTML(list, expandedCompleted.get(list.id) ?? 0, emptyHint)).join('')
      + `<div class="board-end-actions">${button('list.add', t.addList, 'plus', 'board-add-list')}</div>`;
  } else if (cat) {
    // Sits where the first list will appear, so the new list lands under the pointer.
    contents = button('list.add', t.addList, 'plus', 'empty-list-slot');
  } else {
    contents = button('category.add', t.newCategory, 'plus', 'primary-button empty-board-button');
  }
  const panelAttrs = cat ? '' : 'role="group" aria-label="Your space"';
  // Notices float in one corner over the board, one at a time: the first shown in this order is the one on screen.
  return `<div id="category-panel" class="category-panel" ${panelAttrs}>
      <div id="board-notices">
        ${storageWarningHTML('storage-warning')}
        <div id="sync-notice" class="banner banner-warning" hidden>
          <span></span>
          ${button('sync', t.reviewChanges, null, 'banner-action', 'aria-haspopup="dialog" hidden')}
          ${button('release.reload', t.reload, null, 'banner-action', 'hidden')}
          ${isAndroid ? androidDownloadHTML('hidden') : ''}
          ${iconButton('syncNotice.dismiss', t.dismissOfflineNotice, 'close', 'hidden')}
        </div>
        <div id="recovery-reminder" class="banner" role="note" hidden>
          <span id="recovery-reminder-text">${t.recoveryReminder}</span>
          ${button('recoveryReminder.create', t.recoveryReminderAction, null, 'banner-action', 'aria-haspopup="dialog" aria-describedby="recovery-reminder-text"')}
          ${iconButton('recoveryReminder.dismiss', t.dismissRecoveryReminder, 'close', 'aria-describedby="recovery-reminder-text"')}
        </div>
        <div id="local-backup-reminder" class="banner" role="note" hidden>
          <span id="local-backup-reminder-text">${t.localBackupReminder}</span>
          ${button('localBackup.export', t.localBackupAction, null, 'banner-action', 'aria-haspopup="dialog" aria-describedby="local-backup-reminder-text"')}
          ${button('localBackup.createAccount', t.createAccount, null, 'banner-action', 'aria-describedby="local-backup-reminder-text"')}
          ${iconButton('localBackup.dismiss', t.dismissLocalBackupReminder, 'close', 'aria-describedby="local-backup-reminder-text"')}
        </div>
        <div id="whats-new-notice" class="banner" role="note" hidden>
          <span id="whats-new-notice-text">${t.whatsNewNotice}</span>
          ${button('whatsNew.open', t.whatsNew, null, 'banner-action', 'aria-haspopup="dialog" aria-describedby="whats-new-notice-text"')}
          ${iconButton('whatsNew.dismiss', t.dismissWhatsNew, 'close', 'aria-describedby="whats-new-notice-text"')}
        </div>
        <div id="notification-prompt" class="banner" role="note" hidden>
          <span id="notification-prompt-text">${t.notificationPrompt}</span>
          ${button('notificationPrompt.enable', t.notificationPromptAction, null, 'banner-action', 'aria-describedby="notification-prompt-text"')}
          ${iconButton('notificationPrompt.dismiss', t.dismissNotificationPrompt, 'close', 'aria-describedby="notification-prompt-text"')}
        </div>
        ${cat && isArchivedCategory(cat) && !loading ? `<div id="archived-banner" class="banner banner-question" role="note">
          <span id="archived-banner-text"><strong>${icon('archive')}${t.categoryArchivedTitle}</strong> ${t.categoryArchivedBanner}</span>
          ${button('category.unarchive', t.unarchive, null, 'banner-action', `data-id="${cat.id}" aria-describedby="archived-banner-text"`)}
        </div>` : openArchivedList && !loading ? `<div id="archived-banner" class="banner banner-question" role="note">
          <span id="archived-banner-text"><strong>${icon('archive')}${e(openArchivedList.name)} · ${t.categoryArchivedTitle}</strong> ${t.categoryArchivedBanner}</span>
          ${button('list.unarchive', t.unarchive, null, 'banner-action', `data-id="${openArchivedList.id}" aria-describedby="archived-banner-text"`)}
        </div>` : ''}
      </div>
      <div id="share-invite" class="banner banner-question banner-raised" role="note" tabindex="-1" hidden>
        <span id="share-invite-text"></span>
        ${button('shareInvite.accept', t.inviteAccept, null, 'banner-action', 'aria-describedby="share-invite-text"')}
        ${button('shareInvite.decline', t.inviteDecline, null, 'banner-action', 'aria-describedby="share-invite-text"')}
        ${button('shareInvite.block', t.inviteBlock, null, 'banner-action', 'aria-describedby="share-invite-text" hidden')}
        ${button('shareInvite.show', t.inviteShow, null, 'banner-action', 'aria-describedby="share-invite-text" hidden')}
      </div>
      ${hasLists ? listNavigationHTML(lists) : ''}
      <div id="board" class="board ${!hasLists && (loading || !cat) ? 'board-empty' : ''}" role="region" aria-label="${e(cat?.name || 'Your')} lists"
        tabindex="0"${loading ? ' aria-busy="true"' : ''}>
        ${contents}
      </div>
      ${hasLists && !loading ? `<button type="button" data-action="task.add" class="add-task-fab" aria-label="${t.addItemLabel}">${icon('plus')}</button>` : ''}
    </div>`;
}

/**
 * @param {import('./core.js').Workspace} state
 * @param {import('./core.js').Category | undefined} cat
 * @param {Map<string, number>} expandedCompleted
 * @param {string} [loading]
 * @param {string | null} [openArchivedListId]
 */
export function workspaceHTML(state, cat, expandedCompleted, loading = '', openArchivedListId = null) {
  return `<main id="main" tabindex="-1" aria-label="Noticas, tasks and ideas"${loading ? ' class="workspace-loading"' : ''}>
    <header class="topbar">${categoryNavigationHTML(state, cat, Boolean(loading))}</header>
    ${taskSearchHTML()}
    ${categoryPanelHTML(cat, expandedCompleted, loading, firstTaskHint(state), openArchivedListId)}
    ${categoryBarHTML(state, cat, Boolean(loading))}
  </main>`;
}

/** @param {string} text @param {Array<[number, number]>} ranges */
function searchHighlightHTML(text, ranges) {
  let html = '', cursor = 0;
  for (const [start, end] of ranges) {
    html += `${e(text.slice(cursor, start))}<mark>${e(text.slice(start, end))}</mark>`;
    cursor = end;
  }
  return html + e(text.slice(cursor));
}

/** @param {Category} category */
export function searchScopeCurrentHTML(category) {
  return `${categoryIconHTML(category)}<span class="search-scope-name">${e(category.name)}</span>`;
}

/**
 * @param {SearchResult[]} results
 * @param {{ scopedToCategory?: boolean, totalCount?: number, shownCount?: number }} [options]
 */
export function searchResultsHTML(results, { scopedToCategory = false, totalCount = results.length, shownCount = results.length } = {}) {
  const rows = results.map(({ category, list, task, excerpt, titleMatches, excerptMatches }) => `<li>
    <button type="button" class="search-result" data-action="search.open" data-id="${task.id}" data-category-id="${category.id}">
      <span class="search-result-title">${task.title ? searchHighlightHTML(task.title.normalize(), titleMatches) : e(itemName(task))}</span>
      ${excerpt ? `<span class="search-result-excerpt">${searchHighlightHTML(excerpt, excerptMatches)}</span>` : ''}
      <span class="search-result-meta">${isArchivedCategory(category) || isArchivedList(list) ? `<span class="search-result-archived" title="${e(t.searchArchived)}">${icon('archive')}<span class="sr-only">${e(t.searchArchived)}</span></span>` : ''}${scopedToCategory ? '' : `${categoryIconHTML(category)}${e(category.name)} <span aria-hidden="true">›</span> `}${e(list.name)}${task.done ? ` · ${t.searchCompleted}` : ''}</span>
    </button>
  </li>`).join('');
  if (totalCount <= shownCount) return rows;
  return `${rows}<li class="search-results-more">
    <button type="button" class="search-more-button" data-action="search.more">Show more (${shownCount} of ${totalCount})</button>
  </li>`;
}

/** @param {string[]} queries */
export function recentSearchesHTML(queries) {
  return queries.map(query => {
    const attrs = `data-query="${e(query)}"`;
    return `<li class="search-history-row">
      ${button('search.use-recent', query, 'clock', 'search-result', attrs)}
      ${iconButton('search.remove-recent', p.removeRecentSearch(query), 'close', attrs, t.removeRecentSearch)}
    </li>`;
  }).join('');
}
