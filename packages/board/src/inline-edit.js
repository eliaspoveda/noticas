// Editing a task in place on the board: its title and details become text fields, a reminder row opens under them,
// and on wider screens a field for new subtasks opens below its group. Leaving the fields saves the edit.
import { TITLE_LIMIT, groupTasks, parentForNewSubtasks, taskChildren, uid } from './core.js';
import { copy as t, phrases as p } from './text.js';
import {
  attachCheckboxTool, inlineEditToolsHTML, showCheckboxTool, taskHTML, taskFieldHTML, inlineSubtasksHTML, inlineDoneSubtaskHTML, taskSubtaskPromptHTML, taskToggleLabel, resizeTaskInput, showTaskTitleRequired,
  watchUntitledDraftUnload,
} from './view.js';
import { focusQuietly, focusSubtaskInput, syncPromptValue } from './focus.js';
import {
  animateClosedInlineDetails, animateClosedInlineTitle, animateInlineDetails, animateInlineTitle, animateTaskRows, collapseInlinePanel, inlineDetailsLayout,
  inlineEditCloseTiming, inlineEditTiming, growInSubtaskRow, reduce, reminderPill, holdReminderRow, glideFrom,
} from './board-motion.js';
import { reminderPickerOpen, showReminderPicker } from './reminder-picker.js';
import { askToDiscardDraft, draftDiscardOpen } from './draft-discard.js';
import { formatReminder, isOverdue, reminderChipHTML } from './reminder-format.js';
import { attachBullets } from './bullets.js';
import { imageViewerOpen } from './image-views.js';

export function updateTaskLabels(card, task) {
  card.querySelector('[data-action="task.toggle"]').setAttribute('aria-label', taskToggleLabel(task));
  const menuButton = card.querySelector('[data-action="task.menu"]');
  menuButton.setAttribute('aria-label', p.menu(task.title));
  for (const trigger of card.querySelectorAll('[data-action="task.inline"]')) {
    trigger.setAttribute('aria-label', p.editField(trigger.dataset.field, task.title));
  }
  card.querySelector('[data-action="task.open"]')?.setAttribute('aria-label', p.openTask(task.title));
  card.setAttribute('aria-label', p.dragTask(task.title));
}
export function watchInlineEdit(inputs, finish, onEnter) {
  const events = new AbortController();
  const { signal } = events;
  const fields = new Set();
  let outsidePointer = null, controlPointer = null;
  const capture = { capture: true, signal };
  // A press on one of the edit's own controls, or on an icon inside one. Safari and Firefox on
  // macOS don't focus a clicked button, so focus alone can't tell.
  const owns = node => [...fields].some(field => field === node || field.contains?.(node));
  const finishIfBlurred = () => { if (!owns(document.activeElement)) return finish(); };
  // Keep the fields in place until an outside click has reached its target.
  document.addEventListener('pointerdown', event => {
    if (!event.isPrimary) return;
    if (owns(event.target)) controlPointer = event.pointerId;
    else outsidePointer = event.pointerId;
  }, capture);
  const releasePointer = event => {
    if (event.pointerId === controlPointer) setTimeout(() => { controlPointer = null; }, 0);
    if (event.pointerId !== outsidePointer) return;
    setTimeout(() => {
      outsidePointer = null;
      finishIfBlurred();
    }, 0);
  };
  document.addEventListener('pointerup', releasePointer, capture);
  document.addEventListener('pointercancel', releasePointer, capture);
  document.addEventListener('click', event => {
    if (owns(event.target)) return;
    if (finishIfBlurred() === false) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, capture);
  function addInput(input, onEnter) {
    fields.add(input);
    input.addEventListener('blur', event => {
      if (outsidePointer === null && controlPointer === null && !owns(event.relatedTarget)) finish();
    }, { signal });
    input.addEventListener('keydown', event => {
      if (event.isComposing || (event.key !== 'Escape' && event.key !== 'Enter')) return;
      // Control+Enter, or Command+Enter, saves from any field, as it submits a dialog.
      const done = event.key === 'Enter' && (event.ctrlKey || event.metaKey);
      // A field for longer text, like a note's, keeps Enter for new lines.
      if (event.key === 'Enter' && !done && input.dataset?.multiline !== undefined) return;
      event.preventDefault();
      event.stopPropagation();
      // Escape saves like clicking away, then keeps focus on what was edited.
      if (event.key === 'Escape') finish({ escape: true });
      else if (done || !onEnter?.()) finish({ submit: true });
    }, { signal });
  }
  for (const input of inputs) addInput(input, onEnter);
  // A control that belongs to the edit, so moving focus to it keeps the edit open.
  const addControl = control => {
    fields.add(control);
    if (!control || control.matches?.('dialog')) return;
    control.addEventListener?.('keydown', event => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      finish({ escape: true });
    }, { signal });
    control.addEventListener?.('focusout', () => setTimeout(() => {
      if (outsidePointer === null && controlPointer === null && !owns(document.activeElement)) finish();
    }, 0), { signal });
  };
  return { signal, addInput, addControl, abort: () => events.abort() };
}
export function watchSubtaskInputs(group, events) {
  const inputs = [];
  function addInput(animate = false) {
    group.insertAdjacentHTML('beforeend', taskSubtaskPromptHTML());
    const row = group.lastElementChild;
    const input = row.querySelector('textarea');
    const index = inputs.length;
    inputs.push(input);
    input.removeAttribute('aria-describedby');
    input.setAttribute('aria-description', t.subtaskInputHelp);
    events.addInput(input, () => {
      const next = inputs[index + 1];
      if (!next && !input.value.trim()) return false;
      focusSubtaskInput(next ?? addInput(true));
      return true;
    });
    input.addEventListener('input', () => {
      resizeTaskInput(input);
      if (input === inputs.at(-1) && input.value.trim()) addInput(true);
    }, { signal: events.signal });
    resizeTaskInput(input);
    if (animate) growInSubtaskRow(row);
    return input;
  }
  group.replaceChildren();
  addInput();
  const read = () => inputs.map(input => input.value.trim()).filter(Boolean).map(title => ({ title }));
  read.clear = () => {
    inputs.length = 0;
    group.replaceChildren();
    addInput();
  };
  return read;
}
function taskEditInput(task, field) {
  const input = document.createElement('textarea');
  input.className = 'task-inline-input';
  input.rows = 1;
  input.maxLength = field === 'title' ? TITLE_LIMIT : 10000;
  input.required = field === 'title';
  input.value = task[field];
  input.placeholder = field === 'details' ? t.addDescription : t.titlePlaceholder;
  input.setAttribute('aria-label', p.editField(field, task.title));
  input.setAttribute('aria-describedby', 'inline-edit-help');
  // A description, like a note's text, keeps Enter for new lines.
  if (field === 'details') input.dataset.multiline = '';
  input.setAttribute('aria-keyshortcuts', field === 'details' ? 'Control+Enter Meta+Enter Escape' : 'Enter Control+Enter Meta+Enter Escape');
  return input;
}

// Shared toolbar controller for desktop inline editing (new drafts, saved tasks, and saved notes):
// wires Checkbox, Add image, and Add/Change/Remove reminder with consistent Escape/blur handling.
export function attachInlineEditTools({
  tools, events, finish, isInside, isKeepingOpen, isActive = () => true,
  canTurn = true, onToggleKind,
  canAddImages = () => true, onPickImages,
  reminderTitle, getReminder, reminderHint, onSaveReminder,
  getLastField,
}) {
  const { signal } = events;
  const checkboxTool = /** @type {HTMLButtonElement} */ (tools.querySelector('.checkbox-tool'));
  const imageButton = /** @type {HTMLButtonElement} */ (tools.querySelector('.image-field-add'));
  const reminderButton = /** @type {HTMLButtonElement} */ (tools.querySelector('.task-inline-reminder'));
  const reminderClear = /** @type {HTMLButtonElement} */ (tools.querySelector('.task-inline-reminder-clear'));

  checkboxTool.hidden = !canTurn;
  events.addControl(checkboxTool);
  attachCheckboxTool(checkboxTool, keyboard => onToggleKind(keyboard), signal);

  const showImageButton = () => { imageButton.hidden = !canAddImages(); };
  showImageButton();
  imageButton.addEventListener('click', async event => {
    event.stopPropagation();
    const focused = getLastField();
    await onPickImages(imageButton);
    if (!isActive()) return;
    showImageButton();
    focused?.focus({ preventScroll: true });
  }, { signal });

  const renderReminder = (value = getReminder()) => renderReminderButton(reminderButton, value, reminderClear);
  renderReminder();
  reminderButton.addEventListener('click', event => {
    event.stopPropagation();
    showReminderPicker({
      trigger: reminderButton, title: reminderTitle(), reminder: getReminder(), hint: reminderHint(),
      save(next) {
        if (!onSaveReminder(next)) return false;
        renderReminder(next);
        return true;
      },
    });
  }, { signal });
  reminderClear.addEventListener('click', event => {
    event.stopPropagation();
    if (!onSaveReminder(null)) return;
    renderReminder(null);
    reminderButton.focus({ preventScroll: true });
  }, { signal });

  for (const control of [imageButton, reminderButton, reminderClear]) {
    events.addControl(control);
    control.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      finish({ escape: true });
    }, { signal });
    control.addEventListener('blur', () => setTimeout(() => {
      if (!isKeepingOpen() && !isInside(document.activeElement)) finish();
    }, 0), { signal });
  }

  return { checkboxTool, imageButton, reminderButton, reminderClear, showImageButton, renderReminder };
}

// While a card is edited, a row of its tools sits under its description and above subtasks: its checkbox, Add image
// and Add reminder, as icons, the reminder's date beside its bell once one is set.
function showInlineReminderRow(card, task) {
  let row = card.querySelector(':scope>.task-reminder-prompt');
  if (!row) {
    card.insertAdjacentHTML('beforeend', `<div class="task-reminder-prompt"><div>${inlineEditToolsHTML(true)}</div></div>`);
    row = card.lastElementChild;
  }
  renderReminderButton(row.querySelector('.task-inline-reminder'), task.reminder, row.querySelector('.task-inline-reminder-clear'));
  return row;
}
// A saved draft's empty reminder row folds away with its details, as when an edit closes, instead of vanishing at once.
export function foldSavedReminderRow(card, task, height) {
  showInlineReminderRow(card, task);
  const prompt = card.querySelector(':scope>.task-reminder-prompt');
  prompt.inert = true;
  const open = { height: `${height}px`, opacity: 1, visibility: 'visible', gridTemplateRows: 'minmax(0,1fr)' };
  const fold = prompt.animate([open, { ...open, height: '0px', opacity: 0 }], inlineEditCloseTiming);
  const done = () => {
    // Editing the task again before the fold ends keeps the row for that edit.
    if (card.classList.contains('task-editing')) prompt.inert = false;
    else prompt.remove();
  };
  fold.finished.then(done, done);
}
// A set reminder shows a remove button right after it.
export function renderReminderButton(button, reminder, clear) {
  const label = reminder ? formatReminder(reminder) : 'Add reminder';
  button.querySelector('span').textContent = label;
  button.classList.toggle('has-value', Boolean(reminder));
  button.classList.toggle('is-overdue', isOverdue({ reminder }));
  button.setAttribute('aria-label', reminder ? `Reminder ${label}. Change reminder` : 'Add reminder');
  if (clear) clear.hidden = !reminder;
  // In a card's row of tool icons the bell has no words of its own, so a pointer resting on it names it, as Add image
  // does; its remove button too.
  if (button.closest?.('.task-edit-tools')) {
    button.dataset.tooltip = reminder ? 'Change reminder' : 'Add reminder';
    if (clear) clear.dataset.tooltip = 'Remove reminder';
  }
}

// The rows that read as one panel with the inline subtask editor: the parent task and its
// subtasks down to the editor. A row shown apart from its group keeps its own highlight.
function inlineEditPanelRows(card, parentId, anchor) {
  const parent = card.dataset.task === parentId ? card : card.parentElement.querySelector(`:scope>[data-task="${parentId}"]`);
  const rows = [];
  for (let row = parent; row; row = row.nextElementSibling) {
    rows.push(row);
    if (row === anchor) return rows.includes(card) ? rows : [card];
    if (row !== parent && row.dataset.parentTask !== parentId) break;
  }
  return [card];
}

function insertSubtaskCards(list, subtasks, listElement, editor) {
  const { active, parents } = groupTasks(list.tasks);
  const subtaskId = subtasks[0].id;
  const index = active.findIndex(task => task.id === subtaskId);
  if (index < 0) return [];
  const group = listElement.querySelector('.task-list');
  const end = index + subtasks.length;
  const next = active[end];
  const nextCard = next ? group.querySelector(`[data-task="${next.id}"]`) : null;
  const insertionPoint = editor?.parentElement === group && editor.nextElementSibling === nextCard ? editor : nextCard;
  const rows = active.slice(index, end).map(task => taskHTML(task, list.id, parents.get(task.id))).join('');
  if (insertionPoint) insertionPoint.insertAdjacentHTML('beforebegin', rows);
  else group.insertAdjacentHTML('beforeend', rows);
  return subtasks.map(({ id }) => group.querySelector(`[data-task="${id}"]`));
}

/**
 * The board's inline editor. `state` reads the current workspace, and `activeEdit`/`setActiveEdit` share the open
 * edit's finish function with the rest of the board, which closes it before acting.
 */
export function createInlineEditing({
  state, activeEdit, setActiveEdit, dispatch, announce, closeMenu, narrow, reminderHint, reminderSaved, reminderOptions,
  refreshSortedTaskCards, imagesFull, pickImagesFor, canTurn, turnItem,
}) {
  let editedField = null;

  function editTaskField(trigger) {
    activeEdit()?.();
    if (activeEdit()) return;
    const card = trigger.closest('[data-task]');
    const listId = card.dataset.listId, taskId = card.dataset.task, categoryId = state().selectedId;
    const findList = () => state().categories.find(c => c.id === categoryId)?.lists.find(list => list.id === listId);
    const findTask = () => findList()?.tasks.find(task => task.id === taskId);
    const task = findTask(), field = trigger.dataset.field;
    if (!task) return;
    const subtaskParentId = parentForNewSubtasks(task, findList().tasks)?.id;
    closeMenu(false);
    // Where the reminder chip's bell was, for the reminder row to glide from.
    const chipBefore = !reduce.matches && card.querySelector('.reminder-chip>svg')?.getBoundingClientRect();
    const titleField = card.querySelector('.task-title>.task-field');
    const prompt = card.querySelector('.task-details-prompt');
    const detailsField = prompt || card.querySelector('.task-text>p.task-field');
    const titleInput = taskEditInput(task, 'title');
    const detailsInput = prompt?.querySelector('textarea') || taskEditInput(task, 'details');
    const input = field === 'title' ? titleInput : detailsInput;
    const titleBefore = !reduce.matches && titleField.getBoundingClientRect().height;
    const detailsBefore = !prompt && !reduce.matches && inlineDetailsLayout(detailsField);
    if (prompt) {
      detailsInput.value = '';
      syncPromptValue(detailsInput);
    }
    if (!reduce.matches) {
      titleField.getAnimations().find(animation => animation.id === inlineEditCloseTiming.id)?.cancel();
      detailsField.getAnimations().find(animation => animation.id === inlineEditCloseTiming.id)?.cancel();
    }
    let subtaskAnchor = card;
    let subtaskEditor, readSubtasks;
    if (!narrow.matches && subtaskParentId) {
      // A completed subtask can be shown apart from the rest of its group.
      if (task.done && subtaskParentId !== taskId && card.dataset.parentTask !== subtaskParentId) {
        const parentCard = card.closest('.list').querySelector(`[data-task="${subtaskParentId}"]:not([hidden])`);
        if (parentCard && !parentCard.closest('.completed-section:not([open])')) subtaskAnchor = parentCard;
      }
      while (subtaskAnchor.nextElementSibling?.dataset.parentTask === subtaskParentId) {
        subtaskAnchor = subtaskAnchor.nextElementSibling;
      }
      if (!subtaskAnchor.nextElementSibling?.matches('.task-inline-subtasks[inert]')) {
        subtaskAnchor.insertAdjacentHTML('afterend', inlineSubtasksHTML);
      }
      subtaskEditor = subtaskAnchor.nextElementSibling;
    }
    // A task highlights with its subtasks and the subtask editor as one panel, but an edited subtask stands alone.
    const editingSubtask = Boolean(card.dataset.parentTask);
    subtaskEditor?.classList.toggle('task-inline-subtasks-apart', editingSubtask);
    const panelRows = subtaskEditor && !editingSubtask ? inlineEditPanelRows(card, subtaskParentId, subtaskAnchor) : [];
    const toolsPrompt = showInlineReminderRow(card, task);
    holdReminderRow(card, Boolean(chipBefore));
    const clearError = () => {
      card.querySelector('.inline-edit-error')?.remove();
      titleInput.removeAttribute('aria-invalid');
      titleInput.setAttribute('aria-describedby', 'inline-edit-help');
    };
    const showError = message => {
      clearError();
      const error = document.createElement('small');
      error.className = 'inline-edit-error';
      error.id = `inline-error-${taskId}`;
      error.textContent = message;
      titleField.after(error);
      titleInput.setAttribute('aria-invalid', 'true');
      titleInput.setAttribute('aria-describedby', `inline-edit-help ${error.id}`);
      announce(message);
    };
    let pickingImages = false, refused = false, noteMode = false;
    function finish({ cancel = false, focus = false, submit = false, escape = false, flush = false } = {}) {
      if (activeEdit() !== finish) return;
      // Choosing a reminder moves focus into its picker, and pictures into the file picker or viewer; the edit stays open meanwhile.
      const keepingOpen = reminderPickerOpen() || pickingImages || imageViewerOpen();
      if (!flush && keepingOpen) return;
      if (flush && keepingOpen) {
        const latest = findTask();
        if (!latest || cancel || refused) return false;
        const value = titleInput.value.trim();
        const details = detailsInput.value.trim();
        const subtasks = readSubtasks?.() ?? [];
        const title = value || latest.title;
        const newSubtasks = subtasks.map(fields => ({ ...fields, id: uid() }));
        if (title !== latest.title || details !== latest.details || newSubtasks.length) {
          const message = newSubtasks.length > 1 ? t.subtasksAdded : newSubtasks.length ? t.subtaskAdded : 'Task updated.';
          if (!dispatch({ type: 'task.edit', categoryId, listId, taskId, title, details, subtasks: newSubtasks, subtaskParentId },
            { render: false, message })) {
            refused = true;
            return false;
          }
          if (newSubtasks.length && subtaskEditor) {
            insertSubtaskCards(findList(), newSubtasks, card.closest('.list'), subtaskEditor);
            readSubtasks.clear?.();
          }
          updateTaskLabels(card, findTask());
        }
        return false;
      }
      if (draftDiscardOpen()) return false;
      const latest = findTask();
      if (!latest) return;
      const value = titleInput.value.trim();
      const invalid = !cancel && !noteMode && !value;
      const details = detailsInput.value.trim();
      const subtasks = cancel || noteMode ? [] : readSubtasks?.() ?? [];
      // Escape with the title cleared keeps the previous title, so it can always close the edit.
      if (invalid && !escape && (focus || submit || details !== latest.details || subtasks.length)) {
        showTaskTitleRequired(titleInput, announce);
        return false;
      }
      clearError();
      const title = noteMode ? value : (value || latest.title);
      const newSubtasks = subtasks.map(fields => ({ ...fields, id: uid() }));
      if (!cancel && (title !== latest.title || details !== latest.details || newSubtasks.length)) {
        // Once Noticas refuses the change, leaving the edit asks whether to discard it; Enter tries again.
        if (refused && !submit) {
          askToDiscardDraft(events, {
            title: t.discardTitle, discard: () => finish({ cancel: true, focus: true }), keep: () => titleInput.focus({ preventScroll: true }),
          });
          return false;
        }
        const message = newSubtasks.length > 1 ? t.subtasksAdded : newSubtasks.length ? t.subtaskAdded : 'Task updated.';
        if (!dispatch({ type: 'task.edit', categoryId, listId, taskId, title, details, subtasks: newSubtasks, subtaskParentId },
          { render: false, message })) {
          refused = true;
          return false;
        }
      }
      setActiveEdit(null);
      editedField = null;
      events.abort();
      card.classList.remove('is-note');
      if (!cancel && noteMode) {
        card.classList.remove('task-editing');
        for (const row of panelRows) row.classList.remove('task-edit-panel');
        subtaskEditor?.remove();
        turnItem(taskId);
        return;
      }
      const animate = !reduce.matches;
      // A set reminder glides from the reminder row back to its chip while the toolbar collapses smoothly.
      const pillBefore = animate && reminderPill(card)?.querySelector('svg').getBoundingClientRect();
      holdReminderRow(card, false);
      card.classList.remove('task-editing');
      for (const row of panelRows) row.classList.remove('task-edit-panel');
      if (invalid) showError(t.inlineTitleKept);
      const updated = findTask();
      const titleLeaving = animate && titleInput.getBoundingClientRect().height;
      const detailsLeaving = animate && inlineDetailsLayout(prompt?.querySelector('p') ?? detailsField, detailsInput);
      if (detailsLeaving && prompt) {
        const height = prompt.getBoundingClientRect().height - parseFloat(detailsLeaving.marginBlockStart);
        detailsLeaving.height = `${Math.max(0, height)}px`;
      }
      titleField.outerHTML = taskFieldHTML(updated, 'title');
      if (titleLeaving) animateClosedInlineTitle(card, titleLeaving);
      if (!prompt || updated.details) {
        detailsField.outerHTML = taskFieldHTML(updated, 'details');
        if (detailsLeaving) animateClosedInlineDetails(card, detailsLeaving);
      } else {
        collapseInlinePanel(prompt, () => {
          detailsInput.value = '';
          syncPromptValue(detailsInput);
          resizeTaskInput(detailsInput);
        });
      }
      updateTaskLabels(card, updated);
      const childCards = newSubtasks.length ? insertSubtaskCards(findList(), newSubtasks, card.closest('.list'), subtaskEditor) : [];
      const [childCard] = childCards;
      if (subtaskEditor) {
        if (animate && childCard) animateTaskRows(childCards, true, 0, inlineEditTiming);
        collapseInlinePanel(subtaskEditor, () => subtaskEditor.remove());
      }
      refreshSortedTaskCards(listId);
      const chip = pillBefore && card.querySelector('.reminder-chip');
      if (chip) glideFrom(chip, pillBefore, chip.querySelector('svg'));
      if (submit && childCard) childCard.querySelector('[data-field="title"]')?.focus();
      else if (escape) focusQuietly(card.querySelector(`[data-field="${field}"]`) || card.querySelector('[data-field="title"]'));
      else if (focus) (card.querySelector(`[data-field="${field}"]`) || card.querySelector('[data-field="title"]'))?.focus({ preventScroll: true });
      if (cancel) announce(t.inlineCancelled);
    }
    clearError();
    setActiveEdit(finish);
    titleField.classList.add('is-editing');
    if (!reduce.matches) toolsPrompt.getBoundingClientRect();
    card.classList.add('task-editing');
    for (const row of panelRows) row.classList.add('task-edit-panel');
    titleField.replaceChildren(titleInput);
    if (!prompt) {
      detailsField.classList.add('is-editing');
      detailsField.replaceChildren(detailsInput);
    }
    resizeTaskInput(titleInput);
    resizeTaskInput(detailsInput);
    const events = watchInlineEdit([titleInput, detailsInput], finish, () => {
      if (!subtaskEditor || card.dataset.parentTask !== subtaskParentId || subtaskAnchor !== card || !titleInput.value.trim()) return false;
      focusSubtaskInput(subtaskEditor.querySelector('textarea'));
      return true;
    });
    const stopTitleMotion = animateInlineTitle(titleInput, titleBefore);
    titleInput.addEventListener('input', () => { stopTitleMotion(); clearError(); resizeTaskInput(titleInput); }, { signal: events.signal });
    attachBullets(detailsInput, events.signal);
    // The field last typed in gets the focus back once pictures are chosen or viewed.
    let lastField = input;
    editedField = target => target === card ? lastField : null;
    for (const field of [titleInput, detailsInput]) field.addEventListener('focus', () => { lastField = field; }, { signal: events.signal });
    const { checkboxTool } = attachInlineEditTools({
      tools: toolsPrompt, events, finish,
      isInside: focused => card.contains(focused) || Boolean(focused?.closest('.task-inline-subtasks')),
      isKeepingOpen: () => pickingImages || reminderPickerOpen() || imageViewerOpen(),
      isActive: () => activeEdit() === finish,
      canTurn: canTurn(findList()),
      onToggleKind(keyboard) {
        if (activeEdit() !== finish) return;
        const hasSubtasks = taskChildren(findList()?.tasks ?? [], taskId).length > 0;
        if (!noteMode && hasSubtasks) {
          finish({ submit: true });
          if (activeEdit() !== finish) turnItem(taskId);
          return;
        }
        noteMode = !noteMode;
        card.classList.toggle('is-note', noteMode);
        titleInput.required = !noteMode;
        if (noteMode) clearError();
        showCheckboxTool(checkboxTool, !noteMode);
        if (subtaskEditor) subtaskEditor.inert = noteMode;
        if (!keyboard) lastField.focus({ preventScroll: true });
      },
      canAddImages: () => !imagesFull(findTask()),
      async onPickImages(button) {
        pickingImages = true;
        await pickImagesFor(card, button);
        pickingImages = false;
      },
      reminderTitle: () => titleInput.value.trim() || findTask()?.title || '',
      getReminder: () => findTask()?.reminder ?? null,
      reminderHint,
      onSaveReminder(next) {
        if (!dispatch({ type: 'task.reminder', categoryId, listId, taskId, reminder: next },
          reminderOptions(taskId, next, { render: false }))) return false;
        card.querySelector('.reminder-chip-row')?.remove();
        const latest = findTask();
        if (latest) card.querySelector('.task-text').insertAdjacentHTML('beforeend', reminderChipHTML(latest));
        if (next) reminderSaved(next);
        return true;
      },
      getLastField: () => lastField,
    });
    const taskText = titleField.closest?.('.task-text');
    if (taskText) {
      events.addControl(taskText);
      taskText.addEventListener('click', event => {
        if (!event.target.closest('a, button, input, label, textarea')) lastField.focus({ preventScroll: true });
      }, { signal: events.signal });
    }
    const stopDetailsMotion = animateInlineDetails(detailsField, detailsInput, detailsBefore);
    detailsInput.addEventListener('input', () => {
      stopDetailsMotion();
      resizeTaskInput(detailsInput);
    }, { signal: events.signal });
    if (subtaskEditor) {
      readSubtasks = watchSubtaskInputs(subtaskEditor.querySelector('.task-subtask-inputs'), events);
      if (!reduce.matches) subtaskEditor.getBoundingClientRect();
      subtaskEditor.inert = false;
      if (!reduce.matches) {
        subtaskEditor.getAnimations().find(animation => animation.id === inlineEditCloseTiming.id)?.cancel();
      }
      showDoneSubtasks(subtaskEditor.querySelector('.task-done-subtasks'),
        editingSubtask || task.done ? [] : findList().tasks.filter(child => child.parentId === subtaskParentId && child.done));
      subtaskEditor.addEventListener?.('focusin', event => {
        if (event.target instanceof HTMLTextAreaElement) lastField = event.target;
      }, { signal: events.signal });
      if (subtaskAnchor !== card) {
        // Existing subtasks have their own controls between these two editor fields.
        const firstSubtaskInput = subtaskEditor.querySelector('.task-done-subtasks:not([hidden]) input, textarea');
        const lastCardStop = () => [...toolsPrompt.querySelectorAll('button:not([hidden])')].at(-1) ?? detailsInput;
        toolsPrompt.addEventListener('keydown', event => {
          if (event.key !== 'Tab' || event.shiftKey || event.target !== lastCardStop()) return;
          event.preventDefault();
          firstSubtaskInput.focus();
        }, { signal: events.signal });
        firstSubtaskInput.addEventListener('keydown', event => {
          if (event.key !== 'Tab' || !event.shiftKey) return;
          event.preventDefault();
          lastCardStop().focus();
        }, { signal: events.signal });
      }
    }
    // A task's completed subtasks show in its edit, ticked; unticking one saves the edit and puts the subtask back
    // under its task, as unticking it in Completed does.
    function showDoneSubtasks(group, subtasks) {
      group.innerHTML = subtasks.map(inlineDoneSubtaskHTML).join('');
      group.hidden = !subtasks.length;
      for (const row of group.children) {
        const check = row.querySelector('input');
        const subtaskId = row.dataset.doneSubtask;
        events.addControl(row);
        events.addControl(check);
        check.addEventListener('change', () => {
          if (!dispatch({ type: 'task.toggle', categoryId, listId, taskId: subtaskId },
            { focus: `[data-task="${subtaskId}"] input`, message: t.taskReopened })) check.checked = true;
        }, { signal: events.signal });
        check.addEventListener('keydown', event => {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          event.stopPropagation();
          finish({ escape: true });
        }, { signal: events.signal });
        check.addEventListener('blur', () => setTimeout(() => {
          const focused = document.activeElement;
          if (!reminderPickerOpen() && !imageViewerOpen() && !card.contains(focused) && !focused?.closest('.task-inline-subtasks')) finish();
        }, 0), { signal: events.signal });
      }
    }
    let editScope = card;
    if (subtaskEditor) editScope = card.parentElement === subtaskAnchor.parentElement ? card.parentElement : card.closest('.list');
    watchUntitledDraftUnload(editScope, titleInput,
      () => detailsInput.value.trim() !== task.details || readSubtasks?.().length, events.signal);
    if (prompt) prompt.inert = false;
    const pill = chipBefore && reminderPill(card);
    if (pill) glideFrom(pill, chipBefore, pill.querySelector('svg'));
    input.focus({ preventScroll: true });
    input.setSelectionRange(input.value.length, input.value.length);
  }

  return { editTaskField, editedTaskField: card => editedField?.(card) ?? null };
}
