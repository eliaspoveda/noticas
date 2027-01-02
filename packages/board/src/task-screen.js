import { TITLE_LIMIT, isSortedList, newTaskFields, normalizeNoteFields, parentForNewSubtasks, taskChildren, uid } from './core.js';
import { copy as t, escapeHTML as e, phrases as p } from './text.js';
import { focusSubtaskInput, syncPromptValue, focusQuietly } from './focus.js';
import { attachBullets, showBullets } from './bullets.js';
import { growInSubtaskRow } from './board-motion.js';
import { moveCardPage, onScreen } from './card-page-motion.js';
import { attachListPicker, listPickerHTML } from './list-picker.js';
import { closeReminderPicker, showReminderPicker } from './reminder-picker.js';
import { attachSubtaskDrag } from './drag.js';
import { attachImageField, imageAddHTML, imageFieldHTML } from './image-views.js';
import { attachSheetSwipe } from './sheet-swipe.js';
import { confirmOver } from './dialogs.js';
import { isOverdue } from './reminder-format.js';
import {
  attachCheckboxTool, bindAutoResizeFallback, bindCtrlEnterSubmit, bindLiveLinks, button, checkboxToolHTML, iconButton, pageReminderHTML, placeHTML, reorderHandleHTML, resizeTaskInput,
  showCheckboxTool, showPageReminder, showTaskTitleRequired, storageWarningHTML, syncItemPlaceholders, taskCheckHTML, taskToggleLabel, watchUntitledDraftUnload, workspaceLimitHTML,
} from './view.js';
import { prefersReducedMotion } from './motion.js';
import { find, part } from './dom.js';

/**
 * @typedef {import('./core.js').ImageRef} ImageRef
 * @typedef {import('./board-store.js').Item} Item
 * @typedef {import('./board-store.js').List} List
 * @typedef {import('./reminder-format.js').Reminder} Reminder
 *
 * @typedef {{ taskId: string } & (
 *   | { type: 'task.edit', title?: string, details?: string }
 *   | { type: 'task.images', images: ImageRef[] }
 *   | { type: 'task.reminder', reminder: Reminder | null }
 *   | { type: 'task.toggle' }
 *   | { type: 'task.subtask.add', id: string, title: string, details: string, done: boolean }
 * )} ScreenChange A change to the open item or one of its subtasks; the board adds where the item is.
 * @typedef {{ kind?: 'note', title: string, details: string, reminder?: Reminder, images?: ImageRef[] }} NewItemFields
 * @typedef {'save' | 'discard' | 'delete' | 'parent' | 'toggle'} CloseAction
 *
 * @typedef {object} TaskScreenOptions
 * @property {HTMLDialogElement} dialog
 * @property {List} list
 * @property {Item} task The saved item, or a new one's first title and details.
 * @property {List[]} lists
 * @property {{ id: string, name: string, category?: import('./core.js').Category, lists: List[] }[] | null} [listGroups]
 * @property {((list: List, fields: NewItemFields) => boolean) | false | null} [create] Saves a new item; only a draft has it.
 * @property {(change: ScreenChange, message?: string) => boolean} update
 * @property {(destination: List) => boolean} move
 * @property {(edited: boolean) => HTMLElement | null} restoreBoard Returns the item's card.
 * @property {(closed: { restored: HTMLElement | null, action: CloseAction | undefined, fromHistory: boolean }) => void} onClose
 * @property {typeof import('./dialogs.js').dismissOnBackdrop} dismissOnBackdrop
 * @property {string} [reminderHint]
 * @property {(reminder: Reminder | null) => void} [onReminderSet]
 * @property {boolean} [note]
 * @property {((listId: string) => boolean) | null} [defaultNoteForList]
 * @property {() => boolean} [canTurn]
 * @property {() => void} [turn]
 * @property {(subtaskId: string, beforeId: string | null) => boolean} reorderSubtask
 * @property {import('./drag.js').DragFeedback} dragFeedback
 * @property {import('./image-library.js').ImageLibrary} library
 * @property {File[]} [addImages]
 * @property {() => HTMLElement | null} [card]
 * @property {() => void} [place]
 *
 * @typedef {ReturnType<typeof showTaskScreen>} TaskScreen
 */

/** @param {TaskScreenOptions} options */
export function showTaskScreen({
  dialog, list, task, lists, listGroups, create, update, move, restoreBoard, onClose, dismissOnBackdrop,
  reminderHint = '', onReminderSet, note = false, defaultNoteForList = null, canTurn = () => false, turn, reorderSubtask, dragFeedback, library, addImages = [], card, place,
}) {
  const isDraft = Boolean(create);
  // An item without a checkbox is a note, whose title may be left empty. `canTurn` says whether a saved item's
  // checkbox can be toggled here, and `turn` persists the change so the screen switches in place. Subtasks are added
  // once a task is saved.
  let asNote = Boolean(note);
  let kindPicked = false;
  // A task can go to a list in any category, so its picker groups every list under its category.
  const groups = listGroups?.length ? listGroups : null;
  const choosable = groups ? groups.flatMap(group => group.lists) : lists;
  // The picker names the list's category too, as the list may be in another category than the board behind.
  /** @param {{ id: string, name: string }} list */
  const placeOf = ({ id, name }) => {
    const group = groups?.find(item => item.lists.some(entry => entry.id === id));
    return placeHTML(group?.category ?? group?.name, name);
  };
  // Subtasks stay in their parent's list and can't have subtasks of their own.
  const parent = isDraft ? null : list.tasks.find(item => item.id === task.parentId);
  let subtaskParentId = parent ? undefined : parentForNewSubtasks(task, list.tasks)?.id;
  // Subtasks are put in order by their handles, except in a sorted list, where the order isn't kept.
  const reorderable = !isSortedList(list);
  dialog.inert = false;
  // Tasks open as a bottom sheet over the board: a short one above the keyboard for a new task,
  // and a full-height one for a saved task.
  dialog.classList.add('task-sheet');
  dialog.classList.toggle('task-sheet-full', !isDraft);
  // A saved task's page has its list beside Back, saving a row above the title; a new task's sheet has no header, so
  // its list sits above the title. A subtask's page links to its parent there instead, as its title may be long.
  const listPicker = button('task.pick-list', list.name, 'chevron-down', 'task-screen-list',
    'aria-haspopup="dialog" aria-controls="task-list-picker" aria-expanded="false"')
    .replace(`<span>${e(list.name)}</span>`, () => `<span>${placeOf(list)}</span>`);
  const sheetHeader = isDraft ? `<div class="task-screen-sheet-header">${listPicker}</div>` : '';
  const toolsHTML = `<div class="task-sheet-tools">${checkboxToolHTML(!asNote)}${imageAddHTML}${pageReminderHTML}</div>`;
  dialog.innerHTML = `
    <div class="task-screen-surface">
      ${sheetHeader}
      <div class="task-screen-panel">
        ${isDraft ? '' : `<header>
          ${iconButton('task.screen-back', t.back, 'back', '', null)}
          ${parent ? '' : listPicker}
          ${iconButton('task.screen-menu', asNote ? t.noteOptions : t.taskOptions, 'dots', 'aria-haspopup="menu" aria-expanded="false"', null)}
        </header>`}
        ${parent
    ? button('task.open-parent', p.subtaskOf(parent.title), 'chevron-left', 'task-screen-list task-screen-parent')
    : ''}
        <div class="task-screen-title">
          ${isDraft ? taskCheckHTML() : taskCheckHTML(task)}
          <textarea name="title" aria-label="${t.titlePlaceholder}" rows="1" maxlength="${TITLE_LIMIT}" enterkeyhint="${asNote ? 'next' : 'done'}"${asNote ? '' : ' required'} placeholder="${asNote ? t.noteTitle : t.taskTitlePlaceholder}"${isDraft && !asNote ? ' autofocus' : ''}></textarea>
        </div>
        <label class="task-screen-details">
          <textarea name="details" aria-label="${t.description}" placeholder="${asNote ? t.notePlaceholder : t.addDescription}" rows="1" maxlength="10000"${isDraft && asNote ? ' autofocus' : ''}></textarea>
        </label>
        ${isDraft ? '' : `<ul class="item-links" aria-label="${t.links}" hidden></ul>`}
        ${imageFieldHTML}
        ${isDraft ? '' : toolsHTML}
        <div class="task-screen-subtask-group"${parent || isDraft || asNote ? ' hidden' : ''}>
          <ul class="task-screen-subtasks${reorderable ? '' : ' is-sorted'}" aria-label="${t.subtasks}"></ul>
          <p class="sr-only" id="task-screen-subtask-help">${t.reorderSubtasksHelp}</p>
          <label class="task-screen-subtask-draft" hidden>
            ${taskCheckHTML()}
            <textarea aria-label="${t.subtaskTitle}" placeholder="${t.addSubtask}" rows="1" maxlength="${TITLE_LIMIT}" enterkeyhint="done"></textarea>
          </label>
          <button type="button" data-action="task.subtask.add" class="task-screen-add-subtask"${subtaskParentId ? '' : ' hidden'}>
            ${taskCheckHTML()}<span>${e(t.addSubtask)}</span>
          </button>
          <ul class="task-screen-subtasks task-screen-done-subtasks is-sorted" aria-label="${t.completedSubtasks}" hidden></ul>
        </div>
        <span class="sr-only" data-title-error role="status"></span>
        ${workspaceLimitHTML}
      </div>
      ${storageWarningHTML('task-screen-warning')}
      ${isDraft ? `<div class="task-screen-footer">
        ${toolsHTML}
        ${button('task.save', t.saveTask, null, 'fullscreen-primary-action')}
      </div>` : ''}
    </div>
    ${listPickerHTML('task-list-picker', isDraft ? t.addTo : t.moveToList)}`;

  /** @type {HTMLTextAreaElement} */
  const title = part(dialog, '[name="title"]');
  const surface = part(dialog, '.task-screen-surface');
  /** @type {HTMLInputElement | null} */
  const completion = find(dialog, '.task-screen-title input');
  /** @type {HTMLTextAreaElement} */
  const details = part(dialog, '[name="details"]');
  /** @type {HTMLDialogElement} */
  const picker = part(dialog, '#task-list-picker');
  // Only a new task has a Save button: saved tasks keep their edits as they go and close with Back.
  /** @type {HTMLButtonElement | null} */
  const saveButton = find(dialog, '.fullscreen-primary-action');
  const titleError = part(dialog, '[data-title-error]');
  const trigger = find(dialog, '[data-action="task.pick-list"]');
  const parentLink = find(dialog, '[data-action="task.open-parent"]');
  const subtasks = part(dialog, '.task-screen-subtasks');
  const doneSubtasks = part(dialog, '.task-screen-done-subtasks');
  const addSubtask = part(dialog, '[data-action="task.subtask.add"]');
  const draftRow = part(dialog, '.task-screen-subtask-draft');
  /** @type {HTMLTextAreaElement} */
  const draft = part(draftRow, 'textarea');
  /** @type {(() => boolean)[]} */
  const subtaskEdits = [];
  const reminderButton = part(dialog, '.task-screen-reminder-button');
  const reminderRow = part(dialog, '.task-screen-reminder');
  const checkboxTool = part(dialog, '.checkbox-tool');
  const menuButton = find(dialog, '[data-action="task.screen-menu"]');
  const subtaskGroup = part(dialog, '.task-screen-subtask-group');
  let draftSaved = false;
  const removeReminder = part(dialog, '[data-action="task.remove-reminder"]');
  /** @type {Reminder | null} */
  let reminder = isDraft ? null : task.reminder ?? null;
  const autoSize = CSS.supports('field-sizing: content');
  title.value = task.title;
  details.value = asNote ? showBullets(task.details) : task.details;
  let saved = { title: task.title, details: details.value.trim() };
  // Shows the screen as a note's or a task's, for both drafts and saved items toggled in place.
  const showKind = () => {
    dialog.classList.toggle('task-sheet-note', asNote);
    dialog.setAttribute('aria-label', asNote
      ? (isDraft ? t.newNote : saved.title || t.noteText)
      : (isDraft ? t.newTask : saved.title || task.title));
    title.enterKeyHint = asNote ? 'next' : 'done';
    title.required = !asNote;
    syncItemPlaceholders(title, details, asNote);
    showCheckboxTool(checkboxTool, !asNote, isDraft && draftSaved);
    menuButton?.setAttribute('aria-label', asNote ? t.noteOptions : t.taskOptions);
    if (!isDraft && subtaskGroup) subtaskGroup.hidden = Boolean(parent) || asNote;
  };
  showKind();
  const showTurnable = () => { if (!isDraft) checkboxTool.hidden = !canTurn(); };
  showTurnable();
  const persisted = () => !isDraft || draftSaved;
  let edited = false;
  let restoreSubtaskFocus = false;
  let closing = false;
  const events = new AbortController();
  const { signal } = events;
  // A saved task's links, which its text can't open while it is being edited, show as buttons under it.
  bindLiveLinks(find(dialog, '.item-links'), title, details, signal);
  attachBullets(details, signal);
  // A saved task's images are stored as they change; a new one's wait to be saved with it.
  /** @type {HTMLButtonElement | null} */
  const imageButton = find(dialog, '.image-field-add');
  const imageField = attachImageField({
    field: part(dialog, '.image-field'), addButton: imageButton, scope: dialog, library, images: isDraft ? [] : task.images ?? [], signal,
    change(images) {
      if (!persisted()) {
        queueMicrotask(() => {
          updateSaveButton();
          updateUnloadGuard?.();
        });
        return true;
      }
      if (asNote && !images.length && !title.value.trim() && !details.value.trim()) {
        queueMicrotask(() => close('delete'));
        return false;
      }
      if (asNote && !images.length && !commitTask()) return false;
      return apply({ type: 'task.images', taskId: task.id, images }, images.length > imageField.images().length ? t.imageAdded
        : images.length < imageField.images().length ? t.imageRemoved : t.imageEdited);
    },
  });
  // Pictures shared to Noticas start a new task or note holding them.
  if (isDraft && addImages.length) void imageField.add(addImages);

  // Only a draft with a reminder but no title, description, or images still needs a leave warning.
  const updateUnloadGuard = isDraft ? watchUntitledDraftUnload(dialog, title, () => !closing && !draftSaved && !asNote && !details.value.trim() && !imageField.images().length && Boolean(reminder), signal) : null;

  /** @param {ScreenChange} action @param {string} [message] */
  function apply(action, message) {
    if (!update(action, message)) return false;
    edited = true;
    return true;
  }

  function commitTask() {
    const rawTitle = title.value.trim();
    const rawDetails = details.value.trim();
    if (asNote && rawTitle === saved.title && rawDetails === saved.details) return true;
    const next = asNote
      ? normalizeNoteFields(rawTitle, rawDetails, imageField.images().length)
      : { title: rawTitle || saved.title, details: rawDetails };
    if (asNote && !next.title && !next.details && !imageField.images().length) return true;
    const patch = {
      ...(next.title !== saved.title && { title: next.title }),
      ...(next.details !== saved.details && { details: next.details }),
    };
    if (!Object.keys(patch).length) return true;
    if (!apply({ type: 'task.edit', taskId: task.id, ...patch })) return false;
    saved = next;
    dialog.setAttribute('aria-label', next.title || (asNote ? t.noteText : task.title));
    completion?.setAttribute('aria-label', taskToggleLabel({ ...task, title: next.title }));
    return true;
  }

  function renderReminder() {
    showPageReminder(reminderRow, reminder, isOverdue({ ...task, reminder: reminder ?? undefined }));
  }

  /** @param {Reminder | null} next */
  function setReminder(next) {
    if (persisted() && !apply({ type: 'task.reminder', taskId: task.id, reminder: next }, next ? 'Reminder set.' : 'Reminder removed.')) return false;
    reminder = next;
    renderReminder();
    onReminderSet?.(next);
    updateUnloadGuard?.();
    return true;
  }

  // While subtasks are added one after another, the line being typed in stays in sight with room to spare below
  // it, clear of the panel's faded bottom edge and of a keyboard laid over the page. New lines grow in and the
  // keyboard slides up after the line is chosen, so the panel follows each change in size while the person is
  // still adding subtasks.
  /** @type {HTMLElement | null} */
  let subtaskLine = null;
  // The line itself has focus, or the one above it while a typed subtask adds the line below.
  /** @param {HTMLElement} row */
  const addingAt = row => row.contains(document.activeElement)
    || Boolean(row.previousElementSibling?.matches('li') && row.previousElementSibling.contains(document.activeElement));
  // Scrolls the panel so a line ending at `lineBottom` sits clear of its faded bottom edge and of the keyboard.
  /** @param {Element} panel @param {number} lineBottom */
  function keepAboveFade(panel, lineBottom) {
    const viewport = window.visualViewport;
    const lift = parseFloat(dialog.style.getPropertyValue('--keyboard-lift')) || 0;
    let bottom = panel.getBoundingClientRect().bottom;
    if (viewport) bottom = Math.min(bottom, viewport.offsetTop + viewport.height - lift);
    const room = Math.max(32, parseFloat(getComputedStyle(panel).paddingBottom) || 0);
    const overflow = lineBottom + room - bottom;
    if (overflow > 0) panel.scrollTop += overflow;
  }
  function revealSubtaskLine(row = subtaskLine) {
    subtaskLine = row;
    const panel = row?.closest('.task-screen-panel');
    if (!panel || !row?.isConnected || row.hidden || !addingAt(row)) return;
    keepAboveFade(panel, row.getBoundingClientRect().bottom);
  }
  // The same for the line being typed in a title or details: the browser only scrolls the caret to the panel's
  // edge, where the fade would hide it.
  /** @param {HTMLTextAreaElement} field */
  function revealCaret(field) {
    const panel = field.closest('.task-screen-panel');
    if (!panel || document.activeElement !== field || field.selectionEnd == null) return;
    keepAboveFade(panel, caretBottom(field));
  }
  const panel = dialog.querySelector('.task-screen-panel');
  const syncPanelOverflow = () => {
    if (isDraft && panel) panel.toggleAttribute('data-overflowing', panel.scrollHeight > panel.clientHeight + 1);
  };
  dialog.addEventListener('input', event => {
    const { target } = event;
    if (target instanceof HTMLTextAreaElement) requestAnimationFrame(() => revealCaret(target));
  }, { signal });
  const subtaskResize = new ResizeObserver(() => {
    revealSubtaskLine();
    syncPanelOverflow();
  });
  subtaskResize.observe(subtasks);
  if (isDraft && panel) {
    for (const node of [panel, title, details, dialog.querySelector('.image-field')]) {
      if (node) subtaskResize.observe(node);
    }
  }
  window.visualViewport?.addEventListener('resize', () => {
    revealSubtaskLine();
    syncPanelOverflow();
  }, { signal });
  signal.addEventListener('abort', () => subtaskResize.disconnect(), { once: true });

  // A lone subtask has nothing to be put in order with, so its handle stays out of sight until there's a second.
  function updateOrderable() {
    subtasks.classList.toggle('is-single', subtasks.querySelectorAll(':scope > [data-subtask-row]').length < 2);
  }

  /** @param {Item} subtask */
  function addSubtaskRow(subtask) {
    const row = document.createElement('li');
    row.className = 'task-screen-subtask';
    row.dataset.taskId = subtask.id;
    row.innerHTML = `${taskCheckHTML(subtask)}
      <textarea aria-label="${t.subtaskTitle}" rows="1" maxlength="${TITLE_LIMIT}" enterkeyhint="done"></textarea>
      ${reorderHandleHTML(subtask.title || t.subtaskTitle, 'task-screen-subtask-handle', 'task-screen-subtask-help')}`;
    /** @type {HTMLTextAreaElement} */
    const field = part(row, 'textarea');
    const check = row.querySelector('input');
    const handle = part(row, '[data-drag]');
    // Only an active subtask with a title takes part in the order: completed ones sit below Add subtask, and an empty
    // line being typed stays last.
    const updateHandle = () => {
      const named = Boolean(field.value.trim());
      if (named && !saved.done) row.dataset.subtaskRow = subtask.id;
      else delete row.dataset.subtaskRow;
      handle.hidden = !named || saved.done;
      handle.setAttribute('aria-label', p.drag(field.value.trim() || t.subtaskTitle));
      updateOrderable();
    };
    field.value = subtask.title;
    const saved = { ...subtask };
    const commitTitle = () => {
      const title = field.value.trim() || saved.title;
      if (title !== saved.title) {
        if (!apply({ type: 'task.edit', taskId: saved.id, title })) return false;
        saved.title = title;
        check?.setAttribute('aria-label', taskToggleLabel(saved));
      }
      if (field.value !== title) {
        field.value = title;
        if (!autoSize) resizeTaskInput(field);
      }
      updateHandle();
      return true;
    };
    subtaskEdits.push(commitTitle);
    field.addEventListener('change', commitTitle, { signal });
    field.addEventListener('keydown', event => {
      if (event.key !== 'Enter' || event.isComposing) return;
      event.preventDefault();
      if (!commitTitle()) return;
      if (!saved.done && !row.nextElementSibling && subtaskParentId) {
        addSubtask.hidden = true;
        draftRow.hidden = false;
        if (!autoSize) resizeTaskInput(draft);
        focusSubtaskInput(draft);
        revealSubtaskLine(draftRow);
      } else field.blur();
    }, { signal });
    check?.addEventListener('change', () => {
      const message = check.checked ? t.taskCompleted : t.taskReopened;
      if (!apply({ type: 'task.toggle', taskId: saved.id }, message)) {
        check.checked = saved.done;
        return;
      }
      saved.done = check.checked;
      check.setAttribute('aria-label', taskToggleLabel(saved));
      const wasFocused = document.activeElement === check;
      if (saved.done) doneSubtasks.append(row);
      else subtasks.append(row);
      doneSubtasks.hidden = !doneSubtasks.childElementCount;
      updateHandle();
      if (wasFocused) check.focus({ preventScroll: true });
      // The tick sounds and draws itself as it does on the board.
      dragFeedback?.pulse(saved.done ? 'confirm' : 'tick', saved.done ? 'complete' : 'reopen');
      if (dragFeedback?.reducedMotion()) return;
      row.classList.remove('task-completing', 'task-reopening');
      void row.offsetWidth;
      row.classList.add(saved.done ? 'task-completing' : 'task-reopening');
    }, { signal });
    if (saved.done) {
      doneSubtasks.append(row);
      doneSubtasks.hidden = false;
    } else {
      subtasks.append(row);
    }
    updateHandle();
    if (!autoSize && dialog.open) resizeTaskInput(field);
  }

  for (const child of taskChildren(list.tasks, subtaskParentId ?? task.id)) {
    if (child.id !== task.id) addSubtaskRow(child);
  }

  const subtaskDrag = attachSubtaskDrag({
    ...dragFeedback, list: subtasks, dialog, scroller: part(dialog, '.task-screen-panel'),
    canStart: () => reorderable && !closing,
    onDrop(id) {
      const next = /** @type {HTMLElement | null | undefined} */ (find(subtasks, `[data-subtask-row="${CSS.escape(id)}"]`)?.nextElementSibling);
      if (reorderSubtask(id, next?.dataset.subtaskRow ?? null)) edited = true;
    },
  });
  signal.addEventListener('abort', () => subtaskDrag.cancel(), { once: true });

  // Once the subtask being typed has a title, Add subtask grows in under it for the next, and hides again if the
  // title is erased so two empty "Add subtask" rows never stack.
  function syncDraftAdd() {
    if (draftRow.hidden || !subtaskParentId) return;
    if (draft.value.trim()) {
      if (!addSubtask.hidden) return;
      addSubtask.hidden = false;
      growInSubtaskRow(addSubtask);
    } else if (!addSubtask.hidden) {
      addSubtask.hidden = true;
    }
  }

  function clearDraft() {
    draft.value = '';
    draft.enterKeyHint = 'done';
    syncPromptValue(draft);
    // The next subtask is typed in this line again, so the Add subtask that waited under it goes.
    if (!draftRow.hidden) addSubtask.hidden = true;
    if (!autoSize) resizeTaskInput(draft);
    updateUnloadGuard?.();
  }

  function closeDraft() {
    clearDraft();
    draftRow.hidden = true;
    addSubtask.hidden = false;
  }

  // `keepOpen` leaves the field open and empty for the next subtask, like Enter in the inline editor.
  function commitDraft({ keepOpen = false } = {}) {
    if (draftRow.hidden) return true;
    const title = draft.value.trim();
    if (title && subtaskParentId) {
      const subtask = { id: uid(), title, details: '', done: false };
      if (!apply({ type: 'task.subtask.add', taskId: subtaskParentId, ...subtask }, t.subtaskAdded)) return false;
      addSubtaskRow(subtask);
    }
    if (keepOpen && title) {
      clearDraft();
      revealSubtaskLine(draftRow);
    } else closeDraft();
    return true;
  }

  function commitSubtasks() {
    return subtaskEdits.every(save => save()) && commitDraft();
  }

  function commit() {
    return commitTask() && commitSubtasks();
  }

  /** @returns {NewItemFields} */
  function draftFields() {
    const currentImages = imageField.images();
    const images = currentImages.length ? { images: currentImages } : {};
    const at = reminder ? { reminder } : {};
    if (asNote) return { kind: 'note', ...normalizeNoteFields(title.value, details.value, currentImages.length), ...at, ...images };
    const onlyName = currentImages.length === 1 ? imageField.nameOf(currentImages[0].id) : '';
    return {
      ...newTaskFields(title.value, details.value, currentImages.length, onlyName),
      ...at,
      ...images,
    };
  }

  function showTitleError() {
    showTaskTitleRequired(title, (/** @type {string} */ message) => { titleError.textContent = message; });
  }

  function clearTitleError() {
    title.removeAttribute('aria-invalid');
    titleError.textContent = '';
  }

  function saveDraft() {
    if (!canSave()) return true;
    const fields = draftFields();
    if (!create || !create(list, fields)) return false;
    draftSaved = true;
    showKind();
    saved = { title: fields.title, details: fields.details };
    edited = true;
    updateUnloadGuard?.();
    return true;
  }

  /** @param {CloseAction} [action] @param {{ fromHistory?: boolean }} [options] @returns {boolean} */
  function close(action, { fromHistory = false } = {}) {
    if (closing) return true;
    closeReminderPicker();
    if (picker.open && fromHistory) {
      picker.close();
      return false;
    }
    if (isDraft && !draftSaved) {
      if (action === 'save' && !canSave()) {
        if (asNote) title.focus({ preventScroll: true });
        else showTitleError();
        return false;
      }
      if (action !== 'discard' && canSave()) {
        if (!saveDraft()) return false;
        action = 'save';
      } else if (action !== 'discard' && !canSave() && reminder) {
        confirmOver(dialog, {
          id: 'task-discard-confirmation',
          title: asNote ? t.discardNoteTitle : t.discardTaskTitle,
          body: t.discardTaskBody,
          cancelLabel: t.keepEditing,
          confirmLabel: t.discardTask,
          onConfirm: () => close('discard'),
          onCancel: () => title.focus({ preventScroll: true }),
        });
        return false;
      }
    } else if (isDraft && action === 'save' && !canSave()) {
      if (asNote) title.focus({ preventScroll: true });
      else showTitleError();
      return false;
    } else if (!isDraft && asNote && action !== 'delete' && action !== 'discard' && !title.value.trim() && !details.value.trim() && !imageField.images().length) {
      action = 'delete';
    } else if (action !== 'delete' && action !== 'discard' && !commit()) return false;
    closing = true;
    updateUnloadGuard?.();
    if (picker.open) picker.close();
    const restored = restoreBoard(edited);
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      events.abort();
      dialog.close();
      dialog.classList.remove('task-screen-closing');
      dialog.replaceChildren();
      onClose({ restored, action, fromHistory });
    };
    if (prefersReducedMotion()) {
      finish();
      return true;
    }
    // A saved task's page goes back into its row, or, with the task deleted or moved off the board, sinks away.
    if (!isDraft) {
      surface.inert = true;
      moveCardPage(finish, surface, () => (action === 'delete' ? null : onScreen(restored)), { closing: true, under: () => restored });
      return true;
    }
    // Keep the dialog in the top layer until the sheet has slid away.
    surface.inert = true;
    dialog.classList.add('task-screen-closing');
    const animations = surface.getAnimations();
    void Promise.allSettled(animations.map(animation => animation.finished)).then(finish);
    // A slide that never gets a frame to start, such as in a hidden page, still closes the sheet.
    setTimeout(finish, 500);
    return true;
  }
  const back = () => {
    if (picker.open) picker.close();
    else close();
  };
  // A new task's or note's sheet can be swiped down to close it, as Back would.
  if (isDraft) attachSheetSwipe(dialog, surface, { signal, dismiss: back });

  // A new task or note saves whenever it has a title, description, or image; Save stays disabled while completely empty.
  function canSave() { return Boolean(title.value.trim() || details.value.trim() || imageField.images().length); }
  function updateSaveButton() { if (saveButton) saveButton.disabled = !canSave(); }
  updateSaveButton();
  title.addEventListener('input', () => {
    if (title.value.trim()) clearTitleError();
    updateSaveButton();
  }, { signal });
  if (isDraft) details.addEventListener('input', updateSaveButton, { signal });
  saveButton?.addEventListener('click', () => close('save'), { signal });
  dialog.querySelector('[data-action="task.screen-back"]')?.addEventListener('click', back, { signal });
  // Tapping the dimmed board above the sheet: drafts work like Back, saved tasks keep their edits.
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    if (isDraft) back();
    else close('save');
  }, { signal });
  if (!isDraft) {
    // The space under a short note belongs to its text.
    panel?.addEventListener('click', event => {
      if (asNote && event.target === panel) details.focus({ preventScroll: true });
    }, { signal });
    title.addEventListener('blur', () => {
      if (!asNote && !title.value.trim()) title.value = saved.title;
      clearTitleError();
    }, { signal });
    title.addEventListener('change', commitTask, { signal });
    details.addEventListener('change', commitTask, { signal });
  }
  title.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      // A note's title moves on to its description.
      if (asNote) details.focus({ preventScroll: true });
      // The keyboard's Done saves a new task and closes the sheet, so the task is seen landing on the board.
      else if (isDraft) close('save');
      else if (!title.value.trim()) showTitleError();
      else title.blur();
    }
  }, { signal });
  // Pressed under a subtask being typed, Add subtask keeps the field focused, and a phone its keyboard, rather than
  // letting it blur and close; the click then saves that subtask and opens the next.
  addSubtask.addEventListener('pointerdown', event => {
    if (!draftRow.hidden) event.preventDefault();
  }, { signal });
  addSubtask.addEventListener('click', event => {
    if (!draftRow.hidden) {
      if (draft.value.trim() && !commitDraft({ keepOpen: true })) return;
      focusSubtaskInput(draft);
      return;
    }
    restoreSubtaskFocus = event.detail === 0;
    addSubtask.hidden = true;
    draftRow.hidden = false;
    if (!autoSize) resizeTaskInput(draft);
    draft.focus();
    revealSubtaskLine(draftRow);
  }, { signal });
  draft.addEventListener('blur', () => commitDraft(), { signal });
  // The keyboard's Enter key reads Next while there's a subtask to add.
  draft.addEventListener('input', () => {
    draft.enterKeyHint = draft.value.trim() ? 'next' : 'done';
    syncDraftAdd();
  }, { signal });
  draft.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      // A typed subtask opens the next one; Enter on an empty field ends the run.
      const typed = Boolean(draft.value.trim());
      if (!commitDraft({ keepOpen: typed })) return;
      if (typed) return;
      if (restoreSubtaskFocus) addSubtask.focus();
      else draft.blur();
    } else if (event.key === 'Escape') {
      // Escape keeps a typed subtask, like leaving the field.
      event.preventDefault();
      if (!commitDraft()) return;
      focusQuietly(addSubtask);
    }
  }, { signal });
  // Toggles the checkbox in place: drafts flip locally, saved items persist through `turn` and update in place.
  attachCheckboxTool(checkboxTool, () => {
    if (!isDraft) {
      turn?.();
      return;
    }
    asNote = !asNote;
    kindPicked = true;
    if (asNote) clearTitleError();
    showKind();
    updateSaveButton();
    updateUnloadGuard?.();
    if (!title.value.trim() && !details.value.trim()) {
      (asNote ? details : title).focus({ preventScroll: true });
    }
  }, signal);
  parentLink?.addEventListener('click', () => { close('parent'); }, { signal });
  reminderButton.addEventListener('click', () => {
    showReminderPicker({
      trigger: reminderButton, title: title.value.trim() || saved.title || t.newTask, reminder, hint: reminderHint, save: setReminder,
      repeats: !list?.sharedId,
    });
  }, { signal });
  removeReminder.addEventListener('click', () => {
    if (setReminder(null)) reminderButton.focus();
  }, { signal });
  renderReminder();
  dialog.addEventListener('cancel', event => { event.preventDefault(); back(); }, { signal });
  // Control+Enter, or Command+Enter, in any of the page's fields saves and closes it, as Save or Back would. It
  // listens first, before the fields' own Enter.
  bindCtrlEnterSubmit(surface, () => close('save'), signal);
  completion?.addEventListener('change', () => {
    if (!close('toggle')) completion.checked = task.done;
  }, { signal });
  if (trigger) attachListPicker({
    picker, trigger, dismissOnBackdrop, signal,
    groups: () => groups ?? [{ id: '', name: '', lists: choosable }],
    currentId: () => list.id,
    choose(destination) {
      if (persisted()) {
        if (asNote && !title.value.trim() && !details.value.trim() && !imageField.images().length) return true;
        if (!commit() || !move(destination)) return false;
        if (subtaskParentId !== task.id) {
          // The moved task is now a root, so its former siblings stay in the original list.
          subtaskParentId = task.id;
          subtasks.replaceChildren();
          doneSubtasks.replaceChildren();
          doneSubtasks.hidden = true;
          subtaskEdits.length = 0;
          for (const child of taskChildren(list.tasks, task.id)) addSubtaskRow(child);
        }
        addSubtask.hidden = false;
        edited = true;
        showTurnable();
      }
      list = destination;
      if (isDraft && !persisted() && !kindPicked && defaultNoteForList) {
        asNote = Boolean(defaultNoteForList(destination.id));
        if (asNote) clearTitleError();
        showKind();
        updateSaveButton();
        updateUnloadGuard?.();
      }
      part(trigger, 'span').innerHTML = placeOf(list);
      return true;
    },
  });
  const open = () => {
    if (closing) return;
    dialog.showModal();
    place?.();
    const resize = bindAutoResizeFallback(
      () => dialog.querySelectorAll('textarea:not([hidden] *)'),
      signal,
      { target: dialog, onResizeEvents: true },
    );
    resize();
    if (!CSS.supports('field-sizing: content')) title.addEventListener('blur', resize, { signal });
  };
  // A saved item's page grows out of its row a frame later, once the row has been captured; a new item's sheet slides
  // up at once. Closed before then, the page never shows.
  if (isDraft) open();
  else moveCardPage(open, onScreen(card?.()), () => surface, { closing: false, under: () => card?.() ?? null });
  // Undo of a reminder removed here puts it back on the open page too.
  /** @param {Reminder | null} next */
  const showReminder = next => {
    reminder = next;
    edited = true;
    renderReminder();
  };
  /** @param {'note' | 'task'} kind @param {Item | null} [nextItem] @param {Item[] | null} [nextSubtasks] */
  const setKind = (kind, nextItem = null, nextSubtasks = null) => {
    asNote = kind === 'note';
    if (nextItem) {
      const nextTitle = nextItem.title ?? '';
      const nextDetails = asNote ? showBullets(nextItem.details ?? '') : (nextItem.details ?? '');
      if (title.value !== nextTitle) title.value = nextTitle;
      if (details.value !== nextDetails) details.value = nextDetails;
      saved = { title: title.value.trim(), details: details.value.trim() };
      if (completion) {
        completion.checked = Boolean(nextItem.done);
        completion.setAttribute('aria-label', taskToggleLabel(nextItem));
      }
    }
    if (!isDraft) {
      subtasks.replaceChildren();
      doneSubtasks.replaceChildren();
      doneSubtasks.hidden = true;
      subtaskEdits.length = 0;
      if (!asNote && nextSubtasks) {
        for (const child of nextSubtasks) {
          if (child.id !== task.id) addSubtaskRow(child);
        }
      }
      if (!asNote && !parent) {
        subtaskParentId = task.id;
        addSubtask.hidden = false;
      }
    }
    edited = true;
    showKind();
    if (!autoSize) {
      resizeTaskInput(title);
      resizeTaskInput(details);
    }
  };
  return {
    back, close, isDraft,
    save: () => (closing ? true : isDraft && !draftSaved ? saveDraft() : commit()),
    showReminder, setKind,
  };
}

// Where the line holding a text field's caret ends on screen, measured with a copy of the field's text up to the caret,
// laid out with the field's own font and width.
/** @param {HTMLTextAreaElement} field */
function caretBottom(field) {
  const style = getComputedStyle(field);
  const mirror = document.createElement('div');
  for (const name of /** @type {const} */ (['boxSizing', 'width', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth',
    'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'borderStyle', 'fontFamily', 'fontSize', 'fontWeight',
    'fontStyle', 'letterSpacing', 'lineHeight', 'textTransform', 'wordSpacing', 'tabSize', 'direction'])) mirror.style[name] = style[name];
  Object.assign(mirror.style, { position: 'fixed', top: '0', left: '-9999px', visibility: 'hidden', whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere', wordBreak: style.wordBreak });
  mirror.textContent = field.value.slice(0, field.selectionEnd);
  const marker = document.createElement('span');
  marker.textContent = '\u200b';
  mirror.append(marker);
  document.body.append(mirror);
  const line = marker.offsetTop + marker.offsetHeight;
  mirror.remove();
  return field.getBoundingClientRect().top + line - field.scrollTop;
}
