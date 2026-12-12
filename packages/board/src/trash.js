import { copy as t, phrases as p, escapeHTML as e } from './text.js';
import { isNotesList, itemName, TRASH_DAYS, TRASH_LIMIT } from './core.js';
import { button, categoryIconHTML, compactDialogHTML, iconButton } from './view.js';
import { icon } from './icons.js';

// Recently deleted shows what the undo history keeps, newest first, so a deletion whose toast is gone can still be
// brought back. It is the same history Undo uses: restoring here is an undo of that one deletion.

// Every list and category an entry may name: those in the workspace, then those waiting in the trash, deleted
// lists inside deleted categories included.
function allCategories(state) {
  return [...state.categories, ...state.trash.filter(entry => entry.kind === 'category').map(entry => entry.entity)];
}
function allLists(state) {
  return [...allCategories(state).flatMap(category => category.lists),
    ...state.trash.filter(entry => entry.kind === 'list').map(entry => entry.entity)];
}

// Why an entry can't come back yet: what holds it is deleted too, and comes back first, or is gone for good.
function blockedReason(state, entry) {
  if (entry.kind === 'category') return '';
  const category = state.categories.find(cat => cat.id === entry.categoryId);
  const list = entry.kind === 'task' ? category?.lists.find(list => list.id === entry.listId) : null;
  if (category && (entry.kind === 'list' || list)) return '';
  const container = state.trash.find(other => other !== entry && (other.kind === 'category'
    ? other.entity.id === entry.categoryId : other.kind === 'list' && other.entity.id === entry.listId));
  return container ? p.restoreFirst(container.entity.name) : t.trashContainerGone;
}

// A replaced text is named by the text itself, its first line when it is long.
const replacedName = entry => String(entry.entity[entry.replaced.field] ?? '').trim().split('\n')[0].slice(0, 120) || itemName(entry.entity);

export function trashEntryDetails(state, entry) {
  const blocked = blockedReason(state, entry);
  const categoryName = allCategories(state).find(category => category.id === entry.categoryId)?.name;
  if (entry.kind === 'category') {
    return { kind: t.trashCategory, name: entry.entity.name, where: p.listCount(entry.entity.lists.length), blocked, category: entry.entity };
  }
  if (entry.kind === 'list') {
    const count = entry.entity.tasks.length;
    const notes = isNotesList(entry.entity);
    return {
      kind: notes ? t.trashNotesList : t.trashList, name: entry.entity.name, blocked,
      where: [categoryName, notes ? p.noteCount(count) : p.taskCount(count)].filter(Boolean).join(' · '),
    };
  }
  const list = allLists(state).find(list => list.id === entry.listId);
  const note = isNotesList(list) || (!entry.entity.title && Boolean(entry.entity.details));
  const subtasks = entry.children?.length ? p.subtaskCount(entry.children.length) : '';
  // A deletion from a shared list is shown under that list's name, and marked as everyone's. A text that lost
  // to a newer edit there is shown as what it is: restoring it puts it back into its task or note.
  return {
    kind: entry.replaced ? t.trashReplaced : note ? t.trashNote : t.trashTask, name: entry.replaced ? replacedName(entry) : itemName(entry.entity), blocked,
    where: [[categoryName, list?.name].filter(Boolean).join(' › '), entry.shared ? t.trashShared : '', subtasks].filter(Boolean).join(' · '),
  };
}

/** @param {any} state @param {Set<string>} [owned] the shared lists this account owns: only their deletions can be deleted for good here */
export function trashHTML(state, owned = new Set()) {
  const entries = [...state.trash].reverse();
  const mine = entry => !entry.shared || owned.has(entry.shared);
  const rows = entries.map(entry => {
    const { kind, name, where, blocked, category } = trashEntryDetails(state, entry);
    const id = e(entry.entity.id);
    const glyph = category ? categoryIconHTML(category) : icon(entry.kind === 'list' ? 'notes' : kind === t.trashNote ? 'file' : 'check');
    return `<li class="trash-entry" data-trash-entry="${id}">
      <span class="trash-entry-icon" aria-hidden="true">${glyph}</span>
      <span class="trash-entry-text" id="trash-entry-${id}">
        <strong>${e(name)}</strong>
        <small>${e(kind)}${where ? ` · ${e(where)}` : ''}</small>
        ${blocked ? `<small class="trash-entry-blocked" id="trash-entry-blocked-${id}">${e(blocked)}</small>` : ''}
      </span>
      <button type="button" class="secondary-button trash-restore" data-action="trash.restore" data-id="${id}"
        aria-label="${e(p.restoreItem(name))}"${blocked ? ` disabled aria-describedby="trash-entry-blocked-${id}"` : ''}>${t.restore}</button>
      ${mine(entry) ? iconButton('trash.purge', p.deleteForeverItem(name), 'trash', `data-id="${id}"`, t.deleteForever).replace('class="icon-button"', 'class="icon-button trash-purge"') : ''}
    </li>`;
  }).join('');
  const content = `<div class="settings-page trash-page">
    <p class="dialog-description">${p.trashDetail(TRASH_DAYS, TRASH_LIMIT)}</p>
    ${entries.length ? `<div class="trash-header">${entries.some(mine) ? button('trash.purgeAll', t.emptyRecentlyDeleted, null, 'secondary-button danger-text', 'aria-haspopup="dialog"') : ''}</div>
    <ul class="trash-entries" role="list">${rows}</ul>`
    : `<p class="trash-empty">${t.trashEmpty}</p>`}
    <div class="sr-only" role="status" aria-live="polite" aria-atomic="true"></div>
  </div>`;
  return compactDialogHTML(t.recentlyDeleted, content, null, { headerBack: true });
}
