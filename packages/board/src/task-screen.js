import { TITLE_LIMIT, isSortedList, newTaskTitle, parentForNewSubtasks, taskChildren, uid } from './core.js';
import { copy as t, escapeHTML as e, linkButtonsHTML, phrases as p } from './text.js';
import { focusSubtaskInput, syncPromptValue, focusQuietly } from './focus.js';
import { icon } from './icons.js';
import { attachBullets } from './bullets.js';
import { growInSubtaskRow } from './board-motion.js';
import { moveCardPage, onScreen } from './card-page-motion.js';
import { attachListPicker, listPickerHTML } from './list-picker.js';
import { closeReminderPicker, showReminderPicker } from './reminder-picker.js';
import { attachSubtaskDrag } from './drag.js';
import { attachImageField, imageAddHTML, imageFieldHTML } from './image-views.js';
import { attachSheetSwipe } from './sheet-swipe.js';
import { describeRepeat, formatReminder, isOverdue } from './reminder-format.js';
import {
  button, compactDialogHTML, iconButton, placeHTML, reorderHandleHTML, resizeTaskInput, showTaskTitleRequired,
  storageWarningHTML, taskCheckHTML, taskToggleLabel, watchUntitledDraftUnload, workspaceLimitHTML,
} from './view.js';
import { prefersReducedMotion } from './motion.js';

export function showTaskScreen({
  dialog, list, task, lists, listGroups, create, update, move, restoreBoard, onClose, dismissOnBackdrop,
  reminderHint = '', onReminderSet, note = false, chooseKind = false, reorderSubtask, dragFeedback, library, addImages = [], card, place,
}) {
  const isDraft = Boolean(create);
  // A new note: a title that may be left empty and a description, with no completion, reminder or subtasks. A new
  // item's sheet asks whether it is a task or a note, and becomes the other's when the other is picked.
  let noteDraft = isDraft && note;
  // A task can go to a list in any category, so its picker groups every list under its category.
  const groups = listGroups?.length ? listGroups : null;
  const choosable = groups ? groups.flatMap(group => group.lists) : lists;
  // The picker names the list's category too, as the list may be in another category than the board behind.
  const placeOf = ({ id, name }) => placeHTML(groups?.find(group => group.lists.some(item => item.id === id))?.name, name);
  // Subtasks stay in their parent's list and can't have subtasks of their own.
  const parent = isDraft ? null : list.tasks.find(item => item.id === task.parentId);
  let subtaskParentId = parent ? undefined : parentForNewSubtasks(task, list.tasks)?.id;
  // A new task keeps an empty subtask line below the last one, like the inline draft on desktop.
  const spareSubtask = isDraft && !noteDraft && Boolean(subtaskParentId);
  const blankSubtask = () => ({ id: uid(), title: '', details: '', done: false });
  // Subtasks are put in order by their handles, except in a sorted list, where the order isn't kept.
  const reorderable = isDraft || !isSortedList(list);
  dialog.inert = false;
  // Tasks open as a bottom sheet over the board: a short one above the keyboard for a new task,
  // and a full-height one for a saved task.
  dialog.classList.add('task-sheet');
  dialog.classList.toggle('task-sheet-full', !isDraft);
  // The reminder sits under the description after Add image, on a new task's sheet as on a saved task's page; a new
  // note has none.
  const reminderHTML = `
        <div class="task-screen-reminder"${noteDraft ? ' hidden' : ''}>
          <button type="button" class="task-screen-reminder-button" aria-haspopup="dialog" aria-expanded="false">
            ${icon('bell')}<span class="task-screen-reminder-label"></span>${icon('repeat')}
          </button>
          ${iconButton('task.remove-reminder', 'Remove reminder', 'close', 'hidden', null)}
        </div>`;
  // A saved task's page has its list beside Back, saving a row above the title; a new task's sheet has no header, so
  // its list sits above the title. A subtask's page links to its parent there instead, as its title may be long.
  const listPicker = button('task.pick-list', list.name, 'chevron-down', 'task-screen-list',
    'aria-haspopup="dialog" aria-controls="task-list-picker" aria-expanded="false"')
    .replace(`<span>${e(list.name)}</span>`, `<span>${placeOf(list)}</span>`);
  const kindToggle = isDraft && chooseKind && !parent ? `<div class="task-kind-toggle" role="radiogroup" aria-label="Item type">
    <button type="button" role="radio" data-draft-kind="task" aria-checked="${!noteDraft}">Task</button>
    <button type="button" role="radio" data-draft-kind="note" aria-checked="${noteDraft}">Note</button>
  </div>` : '';
  const sheetHeader = isDraft && !parent ? `<div class="task-screen-sheet-header">${listPicker}${kindToggle}</div>` : '';
  dialog.innerHTML = `
    <div class="task-screen-surface">
      ${sheetHeader}
      <div class="task-screen-panel">
        ${isDraft ? '' : `<header>
          ${iconButton('task.screen-back', t.back, 'back', '', null)}
          ${parent ? '' : listPicker}
          ${iconButton('task.screen-menu', t.taskOptions, 'dots', 'aria-haspopup="menu" aria-expanded="false"', null)}
        </header>`}
        ${parent
    ? button('task.open-parent', p.subtaskOf(parent.title), 'chevron-left', 'task-screen-list task-screen-parent')
    : ''}
        <div class="task-screen-title">
          ${taskCheckHTML(isDraft ? null : task)}
          <textarea name="title" aria-label="Title" rows="1" maxlength="${TITLE_LIMIT}" enterkeyhint="${noteDraft ? 'next' : 'done'}"${noteDraft ? '' : ' required'}${isDraft ? ` placeholder="Title"${noteDraft ? '' : ' autofocus'}` : ''}></textarea>
        </div>
        <label class="task-screen-details">
          ${icon('notes')}
          <textarea name="details" aria-label="${t.description}" placeholder="${t.addDescription}" rows="1" maxlength="10000"${noteDraft ? ' autofocus' : ''}></textarea>
        </label>
        ${isDraft ? '' : `<ul class="item-links" aria-label="${t.links}" hidden></ul>`}
        ${imageFieldHTML}
        <div class="task-sheet-tools">${imageAddHTML}${reminderHTML}</div>
        <div class="task-screen-subtask-group"${parent || noteDraft ? ' hidden' : ''}>
          <ul class="task-screen-subtasks${reorderable ? '' : ' is-sorted'}" aria-label="${t.subtasks}"></ul>
          <p class="sr-only" id="task-screen-subtask-help">${t.reorderSubtasksHelp}</p>
          <label class="task-screen-subtask-draft" hidden>
            ${taskCheckHTML()}
            <textarea aria-label="${t.subtaskTitle}" placeholder="${t.addSubtask}" rows="1" maxlength="${TITLE_LIMIT}" enterkeyhint="done"></textarea>
          </label>
          <button type="button" data-action="task.subtask.add" class="task-screen-add-subtask"${subtaskParentId && !spareSubtask ? '' : ' hidden'}>
            ${taskCheckHTML()}<span>${e(t.addSubtask)}</span>
          </button>
        </div>
        <span class="sr-only" data-title-error role="status"></span>
        ${workspaceLimitHTML}
      </div>
      ${storageWarningHTML('task-screen-warning')}
      ${isDraft ? `<div class="task-screen-footer">
        ${button('task.save', t.saveTask, null, 'primary-button fullscreen-primary-action')}
      </div>` : ''}
    </div>
    ${listPickerHTML('task-list-picker', isDraft ? t.addTo : t.moveToList)}
    ${isDraft ? `<dialog id="task-discard-confirmation" role="alertdialog" aria-labelledby="task-discard-title" aria-describedby="task-discard-description">
      ${compactDialogHTML('',
        `<p id="task-discard-description" class="dialog-description">${t.discardTaskBody}</p>`, `
          <button type="button" data-keep-task autofocus>${t.cancel}</button>
          <button type="button" class="danger-text" data-discard-task>${t.discardTask}</button>`,
        { titleId: 'task-discard-title' })}
    </dialog>` : ''}`;

  const title = dialog.querySelector('[name="title"]');
  const surface = dialog.querySelector('.task-screen-surface');
  const completion = dialog.querySelector('.task-screen-title input');
  const details = dialog.querySelector('[name="details"]');
  const picker = dialog.querySelector('#task-list-picker');
  const confirmation = dialog.querySelector('#task-discard-confirmation');
  // Only a new task has a Save button: saved tasks keep their edits as they go and close with Back.
  const saveButton = dialog.querySelector('.fullscreen-primary-action');
  const titleError = dialog.querySelector('[data-title-error]');
  const trigger = dialog.querySelector('[data-action="task.pick-list"]');
  const parentLink = dialog.querySelector('[data-action="task.open-parent"]');
  const subtasks = dialog.querySelector('.task-screen-subtasks');
  const addSubtask = dialog.querySelector('[data-action="task.subtask.add"]');
  const draftRow = dialog.querySelector('.task-screen-subtask-draft');
  const draft = draftRow.querySelector('textarea');
  const subtaskEdits = [];
  const draftSubtasks = [];
  const reminderButton = dialog.querySelector('.task-screen-reminder-button');
  const subtaskGroup = dialog.querySelector('.task-screen-subtask-group');
  // Shows the sheet as a new note's or a new task's; a saved task's page is always a task's.
  const showKind = () => {
    dialog.classList.toggle('task-sheet-note', noteDraft);
    dialog.setAttribute('aria-label', noteDraft ? t.addNote : isDraft ? t.newTask : task.title);
    const discardTitle = dialog.querySelector('#task-discard-title');
    if (discardTitle) discardTitle.textContent = noteDraft ? t.discardNoteTitle : t.discardTaskTitle;
    if (!isDraft) return;
    dialog.querySelector('.task-screen-reminder').hidden = noteDraft;
    if (!parent) subtaskGroup.hidden = noteDraft;
    title.enterKeyHint = noteDraft ? 'next' : 'done';
    title.required = !noteDraft;
    for (const button of dialog.querySelectorAll('[data-draft-kind]')) {
      button.setAttribute('aria-checked', String((button.dataset.draftKind === 'note') === noteDraft));
    }
  };
  showKind();
  const removeReminder = dialog.querySelector('[data-action="task.remove-reminder"]');
  let reminder = isDraft ? null : task.reminder ?? null;
  const autoSize = CSS.supports('field-sizing: content');
  title.value = task.title;
  details.value = task.details;
  let saved = { title: task.title, details: task.details };
  let draftSaved = false;
  const persistedSubtasks = new Set();
  const persisted = () => !isDraft || draftSaved;
  let edited = false;
  let restoreSubtaskFocus = false;
  let closing = false;
  const events = new AbortController();
  const { signal } = events;
  // A saved task's links, which its text can't open while it is being edited, show as buttons under it.
  const links = dialog.querySelector('.item-links');
  const showLinks = () => {
    if (!links) return;
    links.innerHTML = linkButtonsHTML(title.value, details.value);
    links.hidden = !links.childElementCount;
  };
  showLinks();
  title.addEventListener('input', showLinks, { signal });
  details.addEventListener('input', showLinks, { signal });
  attachBullets(details, signal);
  // A saved task's images are stored as they change; a new one's wait to be saved with it.
  const imageField = attachImageField({
    field: dialog.querySelector('.image-field'), addButton: dialog.querySelector('.task-screen-panel .image-field-add'), scope: dialog, library, images: isDraft ? [] : task.images ?? [], signal,
    change(images) {
      if (!persisted()) {
        queueMicrotask(() => {
          updateSaveButton();
          updateUnloadGuard?.();
        });
        return true;
      }
      return apply({ type: 'task.images', taskId: task.id, images }, images.length > imageField.images().length ? t.imageAdded
        : images.length < imageField.images().length ? t.imageRemoved : t.imageEdited);
    },
  });
  // Pictures shared to Noticas start a new task or note holding them.
  if (isDraft && addImages.length) void imageField.add(addImages);

  // One with a picture can be saved without a title, so it needs no warning.
  const updateUnloadGuard = isDraft ? watchUntitledDraftUnload(dialog, title, () => !closing && !draftSaved && !imageField.images().length && (
    details.value.trim() || draft.value.trim() || [...subtasks.querySelectorAll('textarea')].some(field => field.value.trim())
    || reminder
  ), signal) : null;

  function apply(action, message) {
    if (!update(action, message)) return false;
    edited = true;
    return true;
  }

  function commitTask() {
    const next = { title: title.value.trim() || saved.title, details: details.value.trim() };
    if (next.title === saved.title && next.details === saved.details) return true;
    if (!apply({ type: 'task.edit', taskId: task.id, ...next })) return false;
    saved = next;
    dialog.setAttribute('aria-label', next.title);
    completion?.setAttribute('aria-label', taskToggleLabel({ ...task, title: next.title }));
    return true;
  }

  function renderReminder() {
    const label = reminderButton.querySelector('.task-screen-reminder-label');
    label.textContent = reminder ? formatReminder(reminder) : 'Add reminder';
    const repeat = reminder?.repeat ? describeRepeat(reminder.repeat) : '';
    reminderButton.classList.toggle('has-value', Boolean(reminder));
    reminderButton.classList.toggle('is-overdue', Boolean(reminder) && isOverdue({ ...task, reminder }));
    reminderButton.querySelector('svg:last-child').style.display = repeat ? '' : 'none';
    reminderButton.setAttribute('aria-label', reminder
      ? `Reminder ${label.textContent}${repeat ? `, repeats ${repeat.toLowerCase()}` : ''}. Change reminder` : 'Add reminder');
    removeReminder.hidden = !reminder;
  }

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
  let subtaskLine = null;
  // The line itself has focus, or the one above it while a typed subtask adds the line below.
  const addingAt = row => row.contains(document.activeElement)
    || Boolean(row.previousElementSibling?.matches('li') && row.previousElementSibling.contains(document.activeElement));
  // Scrolls the panel so a line ending at `lineBottom` sits clear of its faded bottom edge and of the keyboard.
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
    if (!panel || !row.isConnected || row.hidden || !addingAt(row)) return;
    keepAboveFade(panel, row.getBoundingClientRect().bottom);
  }
  // The same for the line being typed in a title or details: the browser only scrolls the caret to the panel's
  // edge, where the fade would hide it.
  function revealCaret(field) {
    const panel = field.closest('.task-screen-panel');
    if (!panel || document.activeElement !== field || field.selectionEnd == null) return;
    keepAboveFade(panel, caretBottom(field));
  }
  dialog.addEventListener('input', event => {
    if (event.target instanceof HTMLTextAreaElement) requestAnimationFrame(() => revealCaret(event.target));
  }, { signal });
  const subtaskResize = new ResizeObserver(() => revealSubtaskLine());
  subtaskResize.observe(subtasks);
  window.visualViewport?.addEventListener('resize', () => revealSubtaskLine(), { signal });
  signal.addEventListener('abort', () => subtaskResize.disconnect(), { once: true });

  // A lone subtask has nothing to be put in order with, so its handle stays out of sight until there's a second.
  function updateOrderable() {
    subtasks.classList.toggle('is-single', subtasks.querySelectorAll(':scope > [data-subtask-row]').length < 2);
  }

  function addSubtaskRow(subtask, { animate = false } = {}) {
    const row = document.createElement('li');
    row.className = spareSubtask ? 'task-screen-subtask task-screen-subtask-prompt' : 'task-screen-subtask';
    row.dataset.taskId = subtask.id;
    // Subtasks of a new task can't be completed before it's saved.
    row.innerHTML = `${taskCheckHTML(spareSubtask ? undefined : subtask)}
      <textarea aria-label="${t.subtaskTitle}" rows="1" maxlength="${TITLE_LIMIT}" enterkeyhint="done"${isDraft ? ` placeholder="${t.addSubtask}"` : ''}></textarea>
      ${reorderHandleHTML(subtask.title || t.subtaskTitle, 'task-screen-subtask-handle', 'task-screen-subtask-help')}`;
    const field = row.querySelector('textarea');
    const check = row.querySelector('input');
    const handle = row.querySelector('[data-drag]');
    // Only a subtask with a title takes part in the order: an empty line being typed stays last.
    const updateHandle = () => {
      const named = Boolean(field.value.trim());
      if (named) row.dataset.subtaskRow = subtask.id;
      else delete row.dataset.subtaskRow;
      handle.hidden = !named;
      handle.setAttribute('aria-label', p.drag(field.value.trim() || t.subtaskTitle));
      updateOrderable();
    };
    field.value = subtask.title;
    const saved = { ...subtask };
    if (isDraft) draftSubtasks.push(saved);
    const commitTitle = () => {
      const already = persistedSubtasks.has(saved.id);
      const title = field.value.trim() || (!isDraft || already ? saved.title : '');
      if (title !== saved.title) {
        if (persisted()) {
          const action = already
            ? { type: 'task.edit', taskId: saved.id, title, details: saved.details }
            : { type: 'task.subtask.add', taskId: subtaskParentId, id: saved.id, title, details: saved.details, done: false };
          if (!apply(action, already ? undefined : t.subtaskAdded)) return false;
          persistedSubtasks.add(saved.id);
        }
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
      if (spareSubtask) {
        const next = row.nextElementSibling?.querySelector('textarea');
        if (next && field.value) {
          focusSubtaskInput(next);
          revealSubtaskLine(next.closest('li'));
        } else field.blur();
      } else if (!row.nextElementSibling && subtaskParentId) {
        addSubtask.hidden = true;
        draftRow.hidden = false;
        if (!autoSize) resizeTaskInput(draft);
        focusSubtaskInput(draft);
        revealSubtaskLine(draftRow);
      } else field.blur();
    }, { signal });
    if (spareSubtask) {
      field.addEventListener('input', updateHandle, { signal });
      field.addEventListener('input', () => {
        // The keyboard's Enter key reads Next while there's a subtask to add.
        field.enterKeyHint = field.value.trim() ? 'next' : 'done';
        if (!row.nextElementSibling && field.value.trim()) {
          addSubtaskRow(blankSubtask(), { animate: true });
          revealSubtaskLine(subtasks.lastElementChild);
        }
      }, { signal });
    }
    check?.addEventListener('change', () => {
      const message = check.checked ? t.taskCompleted : t.taskReopened;
      if (!isDraft && !apply({ type: 'task.toggle', taskId: saved.id }, message)) {
        check.checked = saved.done;
        return;
      }
      saved.done = check.checked;
      check.setAttribute('aria-label', taskToggleLabel(saved));
      // The tick sounds and draws itself as it does on the board.
      if (isDraft) return;
      dragFeedback?.pulse(saved.done ? 'confirm' : 'tick', saved.done ? 'complete' : 'reopen');
      if (dragFeedback?.reducedMotion()) return;
      row.classList.remove('task-completing', 'task-reopening');
      void row.offsetWidth;
      row.classList.add(saved.done ? 'task-completing' : 'task-reopening');
    }, { signal });
    subtasks.append(row);
    updateHandle();
    if (!autoSize && dialog.open) resizeTaskInput(field);
    if (animate) growInSubtaskRow(row);
  }

  for (const child of taskChildren(list.tasks, subtaskParentId ?? task.id)) {
    if (child.id !== task.id) addSubtaskRow(child);
  }
  if (spareSubtask) addSubtaskRow(blankSubtask());

  const subtaskDrag = attachSubtaskDrag({
    ...dragFeedback, list: subtasks, dialog, scroller: dialog.querySelector('.task-screen-panel'),
    canStart: () => reorderable && !closing,
    onDrop(id) {
      const row = subtasks.querySelector(`[data-subtask-row="${CSS.escape(id)}"]`);
      if (!persisted()) {
        // A new task's subtasks are saved with it, in the order shown.
        const order = [...subtasks.children].map(item => item.dataset.taskId);
        draftSubtasks.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
      } else if (persistedSubtasks.has(id) && reorderSubtask(id, row?.nextElementSibling?.dataset.subtaskRow ?? null)) edited = true;
    },
  });
  signal.addEventListener('abort', () => subtaskDrag.cancel(), { once: true });

  // Once the subtask being typed has a title, Add subtask grows in under it for the next, as in the inline editor,
  // and stays there, as the inline editor's line does, if the title is erased again.
  function showDraftAdd() {
    if (draftRow.hidden || spareSubtask || !subtaskParentId || !addSubtask.hidden || !draft.value.trim()) return;
    addSubtask.hidden = false;
    growInSubtaskRow(addSubtask);
  }

  function clearDraft() {
    draft.value = '';
    draft.enterKeyHint = 'done';
    syncPromptValue(draft);
    // The next subtask is typed in this line again, so the Add subtask that waited under it goes.
    if (!draftRow.hidden && !spareSubtask) addSubtask.hidden = true;
    if (!autoSize) resizeTaskInput(draft);
    updateUnloadGuard?.();
  }

  function closeDraft() {
    clearDraft();
    draftRow.hidden = true;
    // A new task's sheet keeps an empty subtask line instead of the button.
    addSubtask.hidden = spareSubtask;
  }

  // `keepOpen` leaves the field open and empty for the next subtask, like Enter in the inline editor.
  function commitDraft({ keepOpen = false } = {}) {
    if (draftRow.hidden) return true;
    const title = draft.value.trim();
    if (title) {
      const subtask = { id: uid(), title, details: '', done: false };
      if (persisted()) {
        if (!apply({ type: 'task.subtask.add', taskId: subtaskParentId, ...subtask }, t.subtaskAdded)) return false;
        persistedSubtasks.add(subtask.id);
      }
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

  function draftFields() {
    commitSubtasks();
    const images = imageField.images().length ? { images: imageField.images() } : {};
    // A note keeps what is typed in its title and text; the reminder and subtasks wait in case it becomes a task again.
    if (noteDraft) return { kind: 'note', title: title.value.trim(), details: details.value.trim(), subtasks: [], ...images };
    return {
      title: newTaskTitle(title.value, imageField.images().length > 0), details: details.value.trim(),
      subtasks: draftSubtasks.filter(subtask => subtask.title),
      ...(reminder ? { reminder } : {}),
      ...images,
    };
  }

  function showTitleError() {
    showTaskTitleRequired(title, message => { titleError.textContent = message; });
  }

  function clearTitleError() {
    title.removeAttribute('aria-invalid');
    titleError.textContent = '';
  }

  function saveDraft() {
    if (!canSave()) return true;
    const fields = draftFields();
    if (!create(list, fields)) return false;
    draftSaved = true;
    saved = { title: fields.title, details: fields.details };
    for (const sub of fields.subtasks) persistedSubtasks.add(sub.id);
    edited = true;
    updateUnloadGuard?.();
    return true;
  }

  function close(action, { fromHistory = false } = {}) {
    if (closing) return true;
    closeReminderPicker();
    if (picker.open && fromHistory) {
      picker.close();
      return false;
    }
    if (isDraft && !draftSaved) {
      if (action === 'save' && !canSave()) {
        if (noteDraft) details.focus({ preventScroll: true });
        else showTitleError();
        return false;
      }
      if (action !== 'discard') {
        const fields = draftFields();
        if (action === 'save') {
          if (!create(list, fields)) return false;
          edited = true;
        } else if (fields.title || fields.details || fields.subtasks.length || fields.reminder || fields.images) {
          if (confirmation.open) confirmation.close();
          else confirmation.showModal();
          return false;
        }
      }
    } else if (isDraft && action === 'save' && !canSave()) {
      if (noteDraft) details.focus({ preventScroll: true });
      else showTitleError();
      return false;
    } else if (!commit()) return false;
    closing = true;
    updateUnloadGuard?.();
    if (picker.open) picker.close();
    if (confirmation?.open) confirmation.close();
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
    if (confirmation?.open) confirmation.close();
    else if (picker.open) picker.close();
    else close();
  };
  // A new task's or note's sheet can be swiped down to close it, as Back would.
  if (isDraft) attachSheetSwipe(dialog, surface, { signal, dismiss: back });

  // A new task can't be saved without a title, nor a new note without a title or description, so Save stays
  // disabled until one is typed. Either can also be only an image.
  function canSave() { return Boolean(title.value.trim() || imageField.images().length || (noteDraft && details.value.trim())); }
  function updateSaveButton() { if (isDraft) saveButton.disabled = !canSave(); }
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
  if (isDraft) {
    confirmation.querySelector('[data-keep-task]').addEventListener('click', () => confirmation.close(), { signal });
    confirmation.querySelector('[data-discard-task]').addEventListener('click', () => close('discard'), { signal });
    dismissOnBackdrop(confirmation, () => confirmation.close(), () => true);
  } else {
    title.addEventListener('blur', () => {
      if (!title.value.trim()) title.value = saved.title;
      clearTitleError();
    }, { signal });
    title.addEventListener('change', commitTask, { signal });
    details.addEventListener('change', commitTask, { signal });
  }
  title.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      // A note's title moves on to its description.
      if (noteDraft) details.focus({ preventScroll: true });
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
    showDraftAdd();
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
  for (const button of dialog.querySelectorAll('[data-draft-kind]')) {
    button.addEventListener('click', () => {
      const nextNote = button.dataset.draftKind === 'note';
      if (nextNote === noteDraft) return;
      noteDraft = nextNote;
      if (noteDraft) clearTitleError();
      showKind();
      updateSaveButton();
    }, { signal });
  }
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
  surface.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.isComposing
        || !(event.target instanceof HTMLTextAreaElement)) return;
    event.preventDefault();
    event.stopPropagation();
    close('save');
  }, { signal, capture: true });
  completion?.addEventListener('change', () => {
    if (!close('toggle')) completion.checked = task.done;
  }, { signal });
  if (trigger) attachListPicker({
    picker, trigger, dismissOnBackdrop, signal,
    groups: () => groups ?? [{ id: '', name: '', lists: choosable }],
    currentId: () => list.id,
    choose(destination) {
      if (persisted()) {
        if (!commit() || !move(destination)) return false;
        if (subtaskParentId !== task.id) {
          // The moved task is now a root, so its former siblings stay in the original list.
          subtaskParentId = task.id;
          subtasks.replaceChildren();
          subtaskEdits.length = 0;
          for (const child of taskChildren(list.tasks, task.id)) addSubtaskRow(child);
        }
        addSubtask.hidden = false;
        edited = true;
      }
      list = destination;
      trigger.querySelector('span').innerHTML = placeOf(list);
      return true;
    },
  });
  const open = () => {
    if (closing) return;
    dialog.showModal();
    place?.();
    if (!autoSize) {
      const resize = () => {
        for (const field of dialog.querySelectorAll('textarea:not([hidden] *)')) resizeTaskInput(field);
      };
      resize();
      title.addEventListener('blur', resize, { signal });
      dialog.addEventListener('input', event => {
        if (event.target.matches('textarea')) resizeTaskInput(event.target);
      }, { signal });
      window.addEventListener('resize', resize, { signal });
    }
  };
  // A saved task's page grows out of its row a frame later, once the row has been captured; a new task's sheet slides
  // up at once. Closed before then, the page never shows.
  if (isDraft) open();
  else moveCardPage(open, onScreen(card?.()), () => surface, { closing: false, under: () => card?.() ?? null });
  // Undo of a reminder removed here puts it back on the open page too.
  const showReminder = next => {
    reminder = next;
    edited = true;
    renderReminder();
  };
  return { back, close, isDraft, save: () => (isDraft && !draftSaved ? saveDraft() : commit()), showReminder };
}

// Where the line holding a text field's caret ends on screen, measured with a copy of the field's text up to the caret,
// laid out with the field's own font and width.
function caretBottom(field) {
  const style = getComputedStyle(field);
  const mirror = document.createElement('div');
  for (const name of ['boxSizing', 'width', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth',
    'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'borderStyle', 'fontFamily', 'fontSize', 'fontWeight',
    'fontStyle', 'letterSpacing', 'lineHeight', 'textTransform', 'wordSpacing', 'tabSize', 'direction']) mirror.style[name] = style[name];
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
