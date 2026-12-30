import { copy as t, phrases as p, escapeHTML as e } from './text.js';
import { isNote, itemName, TRASH_DAYS, TRASH_LIMIT } from './core.js';
import { button, categoryIconHTML, compactDialogHTML, iconButton } from './view.js';
import { icon } from './icons.js';

/**
 * @typedef {import('./core.js').Workspace} Workspace
 * @typedef {import('./core.js').Category} Category
 * @typedef {import('./core.js').List} List
 * @typedef {import('./core.js').TrashEntry} TrashEntry
 * @typedef {import('./core.js').DeletedItem} DeletedItem
 */

// Recently deleted shows what the undo history keeps, newest first, so a deletion whose toast is gone can still be
// brought back. It is the same history Undo uses: restoring here is an undo of that one deletion.

// Every list and category an entry may name: those in the workspace, then those waiting in the trash, deleted
// lists inside deleted categories included.
/** @param {Workspace} state @returns {Category[]} */
function allCategories(state) {
  return [...state.categories, ...state.trash.flatMap(entry => entry.kind === 'category' ? [entry.entity] : [])];
}
/** @param {Workspace} state @returns {List[]} */
function allLists(state) {
  return [...allCategories(state).flatMap(category => category.lists),
    ...state.trash.flatMap(entry => entry.kind === 'list' ? [entry.entity] : [])];
}

// Why an entry can't come back yet: what holds it is deleted too, and comes back first, or is gone for good.
/** @param {Workspace} state @param {TrashEntry} entry */
function blockedReason(state, entry) {
  if (entry.kind === 'category') return '';
  const category = state.categories.find(cat => cat.id === entry.categoryId);
  const list = entry.kind === 'task' ? category?.lists.find(list => list.id === entry.listId) : null;
  if (category && (entry.kind === 'list' || list)) return '';
  const container = state.trash.find(other => other !== entry && (other.kind === 'category'
    ? other.entity.id === entry.categoryId : other.kind === 'list' && other.entity.id === entry.listId));
  return container && container.kind !== 'task' ? p.restoreFirst(container.entity.name) : t.trashContainerGone;
}

// A replaced text is named by the text itself, its first line when it is long.
/** @param {DeletedItem & { replaced: NonNullable<DeletedItem['replaced']> }} entry */
const replacedName = entry => String(entry.entity[entry.replaced.field] ?? '').trim().split('\n')[0].slice(0, 120) || itemName(entry.entity);

/** @param {Workspace} state @param {TrashEntry} entry */
export function trashEntryDetails(state, entry) {
  const blocked = blockedReason(state, entry);
  const categoryName = allCategories(state).find(category => category.id === entry.categoryId)?.name;
  if (entry.kind === 'category') {
    return { kind: t.trashCategory, name: entry.entity.name, where: p.listCount(entry.entity.lists.length), blocked, category: entry.entity };
  }
  if (entry.kind === 'list') {
    const notes = entry.entity.tasks.filter(isNote).length;
    return {
      kind: t.trashList, name: entry.entity.name, blocked,
      where: [categoryName, p.itemCount({ tasks: entry.entity.tasks.length - notes, notes })].filter(Boolean).join(' · '),
    };
  }
  const list = allLists(state).find(list => list.id === entry.listId);
  const note = isNote(entry.entity) || (!entry.entity.title && Boolean(entry.entity.details));
  const subtasks = entry.children?.length ? p.subtaskCount(entry.children.length) : '';
  // A deletion from a shared list is shown under that list's name, and marked as everyone's. A text that lost
  // to a newer edit there is shown as what it is: restoring it puts it back into its task or note.
  return {
    kind: entry.replaced ? t.trashReplaced : note ? t.trashNote : t.trashTask, name: entry.replaced ? replacedName({ ...entry, replaced: entry.replaced }) : itemName(entry.entity), blocked,
    where: [[categoryName, list?.name].filter(Boolean).join(' › '), entry.shared ? t.trashShared : '', subtasks].filter(Boolean).join(' · '),
  };
}

/**
 * What Recently deleted shows: not what was deleted in a list someone else owns, which only they can delete for good
 * and which takes none of this person's space. A replaced text stays: it may be this person's, and its notice leads here.
 * @param {Workspace} state @param {Set<string>} owned the shared lists this account owns
 */
export const shownTrash = (state, owned) => state.trash.filter(entry => !entry.shared || owned.has(entry.shared) || (entry.kind === 'task' && entry.replaced));

/** @param {Workspace} state @param {Set<string>} [owned] the shared lists this account owns: only their deletions can be deleted for good here */
export function trashHTML(state, owned = new Set()) {
  const entries = shownTrash(state, owned).reverse();
  /** @param {TrashEntry} entry */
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
