// Editing a saved task or note in place on the board: its title and description become text fields, a shared tool row
// opens under them via CSS grid-template-rows, and on wider screens a subtask editor opens below the item when it has
// a checkbox. Leaving the fields saves the edit.
import { TITLE_LIMIT, groupTasks, isNote, itemName, normalizeNoteFields, parentForNewSubtasks, taskChildren, uid } from './core.js';
import { cardLinkPillsHTML, copy as t, phrases as p } from './text.js';
import {
  attachCheckboxTool, inlineEditToolsHTML, noteDetailsHTML, noteTitleRowHTML, setFieldPlaceholder, showCheckboxTool, syncItemPlaceholders, syncListCards, taskCheckHTML,
  taskHTML, taskFieldHTML, inlineSubtasksHTML, inlineDoneSubtaskHTML, taskSubtaskPromptHTML, taskToggleLabel,
  resizeTaskInput, showTaskTitleRequired, watchUntitledDraftUnload,
} from './view.js';
import { focusQuietly, focusSubtaskInput, syncPromptValue } from './focus.js';
import {
  animateClosedInlineDetails, animateClosedInlineTitle, animateInlineDetails, animateInlineTitle, animateTaskRows,
  collapseInlinePanel, inlineDetailsLayout, inlineEditCloseTiming, inlineEditTiming, growInSubtaskRow, reduce,
  reminderPill, holdReminderRow, glideFrom,
} from './board-motion.js';
import { captureNoteCard, captureNoteField, glideNoteIntoCard, glideNoteIntoField } from './note-motion.js';
import { reminderPickerOpen, showReminderPicker } from './reminder-picker.js';
import { askToDiscardDraft, draftDiscardOpen } from './draft-discard.js';
import { formatReminder, isOverdue, reminderChipHTML } from './reminder-format.js';
import { attachBullets, showBullets } from './bullets.js';
import { imageViewerOpen } from './image-views.js';
import { closestTo, find, findAll, part } from './dom.js';

/**
 * @typedef {import('./board-store.js').Workspace} Workspace
 * @typedef {import('./board-store.js').List} List
 * @typedef {import('./board-store.js').Item} Item
 * @typedef {import('./board-store.js').FinishInlineEdit} FinishInlineEdit
 * @typedef {import('./board-dispatch.js').Dispatch} Dispatch
 * @typedef {import('./board-dispatch.js').DispatchOptions} DispatchOptions
 * @typedef {import('./reminder-format.js').Reminder} Reminder
 * @typedef {'title' | 'details'} ItemField
 * @typedef {{ id: string, title: string }} NewSubtask
 * @typedef {ReturnType<typeof watchInlineEdit>} InlineEditEvents
 * @typedef {(id: string, newSubtasks?: NewSubtask[], options?: { morph?: boolean }) => void} TurnItem
 *
 * @typedef {object} InlineEditingDeps
 * @property {HTMLElement} app
 * @property {() => Workspace} state Reads the current workspace.
 * @property {() => FinishInlineEdit | null} activeEdit
 * @property {(finish: FinishInlineEdit | null) => void} setActiveEdit
 * @property {Dispatch} dispatch
 * @property {(text: string) => void} announce
 * @property {(restoreFocus?: boolean) => void} closeMenu
 * @property {Pick<MediaQueryList, 'matches'>} narrow
 * @property {() => string} reminderHint
 * @property {(reminder: Reminder) => void} reminderSaved
 * @property {(taskId: string, reminder: Reminder | null, options: DispatchOptions) => DispatchOptions} reminderOptions
 * @property {(listId: string) => void} refreshSortedTaskCards
 * @property {(item: Item | undefined) => boolean} imagesFull
 * @property {(card: HTMLElement, button: HTMLElement) => Promise<unknown>} pickImagesFor
 * @property {(categoryId: string, listId: string, taskId: string, imageId: string) => void} removeEditedCardImage
 * @property {(taskId: string, item: Item) => void} refreshCardImages
 * @property {(list: List) => boolean} canTurn
 * @property {TurnItem} turnItem
 * @property {(card: HTMLElement) => void} deleteTask
 * @property {(list: Element | null) => void} [clampNotes]
 * @property {(card: HTMLElement) => void} [revealTask]
 * @property {() => boolean} [hasActiveOverlay]
 * @property {() => void} [wakeSync]
 * @property {(listId: string) => string} addTaskSelector
 */

const DELETED_ELSEWHERE = 'This item was deleted in another tab, so your changes couldn’t be saved.';

/** @param {HTMLElement} card @param {Item} task */
export function updateTaskLabels(card, task) {
  card.querySelector('[data-action="task.toggle"]')?.setAttribute('aria-label', taskToggleLabel(task));
  const menuButton = card.querySelector('[data-action="task.menu"]');
  menuButton?.setAttribute('aria-label', p.menu(task.title));
  for (const trigger of findAll(card, '[data-action="task.inline"]')) {
    trigger.setAttribute('aria-label', p.editField(trigger.dataset.field, task.title));
  }
  card.querySelector('[data-action="task.open"]')?.setAttribute('aria-label', p.openTask(task.title));
  card.setAttribute('aria-label', p.dragTask(task.title));
}

/**
 * @param {HTMLElement[]} inputs
 * @param {FinishInlineEdit} finish
 * @param {(() => boolean | void) | null} [onEnter] Moves Enter on to another field, or returns false to save.
 * @param {{ isInsideFocus?: (focused: Element | null) => boolean }} [options]
 */
export function watchInlineEdit(inputs, finish, onEnter, { isInsideFocus } = {}) {
  const events = new AbortController();
  const { signal } = events;
  /** @type {Set<HTMLElement>} */
  const fields = new Set();
  /** @type {number | null} */
  let outsidePointer = null;
  /** @type {number | null} */
  let controlPointer = null;
  const capture = { capture: true, signal };
  // A press on one of the edit's own controls, or on an icon inside one. Safari and Firefox on
  // macOS don't focus a clicked button, so focus alone can't tell.
  /** @param {EventTarget | null} node */
  const owns = node => [...fields].some(field => field === node || field.contains?.(/** @type {Node | null} */ (node)));
  const finishIfBlurred = () => { if (!owns(document.activeElement)) return finish(); };
  // Keep the fields in place until an outside click has reached its target.
  document.addEventListener('pointerdown', event => {
    if (!event.isPrimary) return;
    if (owns(event.target)) controlPointer = event.pointerId;
    else outsidePointer = event.pointerId;
  }, capture);
  /** @param {PointerEvent} event */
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
  /** @param {HTMLElement} input @param {(() => boolean | void) | null} [onEnter] */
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
  /** @param {HTMLElement} control */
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
      if (outsidePointer === null && controlPointer === null && !owns(document.activeElement) && !isInsideFocus?.(document.activeElement)) finish();
    }, 0), { signal });
  };
  return { signal, addInput, addControl, abort: () => events.abort() };
}

/** @param {HTMLElement} group @param {InlineEditEvents} events */
function watchSubtaskInputs(group, events) {
  /** @type {HTMLTextAreaElement[]} */
  const inputs = [];
  function pruneTrailingEmpty() {
    while (inputs.length >= 2) {
      const last = inputs.at(-1);
      const prev = inputs.at(-2);
      if (!last || !prev || last.value.trim() || prev.value.trim() || last === document.activeElement) break;
      inputs.pop();
      last.closest('.task-subtask-prompt')?.remove();
    }
  }
  /** @returns {HTMLTextAreaElement} */
  function addInput(animate = false) {
    group.insertAdjacentHTML('beforeend', taskSubtaskPromptHTML());
    const row = /** @type {HTMLElement} */ (group.lastElementChild);
    /** @type {HTMLTextAreaElement} */
    const input = part(row, 'textarea');
    inputs.push(input);
    input.removeAttribute('aria-describedby');
    input.setAttribute('aria-description', t.subtaskInputHelp);
    events.addInput(input, () => {
      const index = inputs.indexOf(input);
      const next = inputs[index + 1];
      if (!next && !input.value.trim()) return false;
      focusSubtaskInput(next ?? addInput(true));
      return true;
    });
    input.addEventListener('input', () => {
      resizeTaskInput(input);
      if (input === inputs.at(-1) && input.value.trim()) addInput(true);
      else pruneTrailingEmpty();
    }, { signal: events.signal });
    input.addEventListener('blur', pruneTrailingEmpty, { signal: events.signal });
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

/** @param {Item} item @param {ItemField} field @param {boolean} asNote */
function itemEditInput(item, field, asNote) {
  const input = document.createElement('textarea');
  input.className = 'task-inline-input';
  input.name = field;
  input.rows = 1;
  input.maxLength = field === 'title' ? TITLE_LIMIT : 10000;
  input.required = field === 'title' && !asNote;
  input.value = field === 'details' && asNote ? showBullets(item.details) : item[field];
  input.placeholder = field === 'details'
    ? (asNote ? t.notePlaceholder : t.addDescription)
    : (asNote ? t.noteTitle : t.taskTitlePlaceholder);
  input.setAttribute('aria-label', asNote
    ? (field === 'details' ? t.description : t.noteTitle)
    : p.editField(field, item.title));
  input.setAttribute('aria-describedby', 'inline-edit-help');
  // A description, like a note's text, keeps Enter for new lines.
  if (field === 'details') input.dataset.multiline = '';
  input.setAttribute('aria-keyshortcuts', field === 'details' ? 'Control+Enter Meta+Enter Escape' : 'Enter Control+Enter Meta+Enter Escape');
  return input;
}

/** @param {string} className @param {HTMLElement} child @param {boolean} [inert] */
function wrapPrompt(className, child, inert = true) {
  const prompt = document.createElement('div');
  prompt.className = className;
  prompt.inert = inert;
  const inner = document.createElement('div');
  inner.append(child);
  prompt.append(inner);
  return prompt;
}

// Shared toolbar controller for desktop inline editing (new drafts, saved tasks, and saved notes):
// wires Checkbox, Add image, and Add/Change/Remove reminder with consistent Escape/blur handling.
/**
 * @param {{
 *   tools: HTMLElement, events: InlineEditEvents, isActive?: () => boolean,
 *   canTurn?: boolean, onToggleKind: (keyboard: boolean) => void,
 *   canAddImages?: () => boolean, onPickImages: (button: HTMLElement) => Promise<unknown>,
 *   reminderTitle: () => string, getReminder: () => Reminder | null, reminderHint: () => string,
 *   onSaveReminder: (reminder: Reminder | null) => boolean,
 *   getLastField: () => HTMLElement | null,
 * }} options
 */
export function attachInlineEditTools({
  tools, events, isActive = () => true,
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
  attachCheckboxTool(checkboxTool, (/** @type {boolean} */ keyboard) => onToggleKind(keyboard), signal);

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
  }

  return { checkboxTool, imageButton, reminderButton, reminderClear, showImageButton, renderReminder };
}

// While a card is edited, a row of its tools sits under its description and above subtasks: its checkbox, Add image
// and Add reminder, as icons, the reminder's date beside its bell once one is set.
/** @param {HTMLElement} card @param {Item} task @param {boolean} [checked] */
function showInlineReminderRow(card, task, checked = true) {
  let row = find(card, ':scope>.task-reminder-prompt');
  if (!row) {
    card.insertAdjacentHTML('beforeend', `<div class="task-reminder-prompt"><div>${inlineEditToolsHTML(checked)}</div></div>`);
    row = /** @type {HTMLElement} */ (card.lastElementChild);
  } else {
    row.inert = false;
    const checkboxTool = row.querySelector('.checkbox-tool');
    if (checkboxTool) showCheckboxTool(checkboxTool, checked);
  }
  renderReminderButton(part(row, '.task-inline-reminder'), task.reminder, part(row, '.task-inline-reminder-clear'));
  return row;
}

// A saved draft's empty reminder row folds away with its details, as when an edit closes, instead of vanishing at once.
/** @param {HTMLElement} card @param {Item} task @param {number} height @param {boolean} [checked] */
export function foldSavedReminderRow(card, task, height, checked = true) {
  const prompt = showInlineReminderRow(card, task, checked);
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
/** @param {HTMLElement} button @param {Reminder | null | undefined} reminder @param {HTMLElement | null} [clear] */
function renderReminderButton(button, reminder, clear) {
  const label = reminder ? formatReminder(reminder) : t.addReminder;
  part(button, 'span').textContent = label;
  button.classList.toggle('has-value', Boolean(reminder));
  button.classList.toggle('is-overdue', isOverdue({ reminder: reminder ?? undefined }));
  button.setAttribute('aria-label', reminder ? `Reminder ${label}. Change reminder` : t.addReminder);
  if (clear) clear.hidden = !reminder;
  // In a card's row of tool icons the bell has no words of its own, so a pointer resting on it names it, as Add image
  // does; its remove button too.
  if (button.closest?.('.task-edit-tools')) {
    button.dataset.tooltip = reminder ? 'Change reminder' : t.addReminder;
    if (clear) clear.dataset.tooltip = 'Remove reminder';
  }
}

// The rows that read as one panel with the inline subtask editor: the parent task and its
// subtasks down to the editor. A row shown apart from its group keeps its own highlight.
/** @param {HTMLElement} card @param {string} parentId @param {HTMLElement} anchor */
function inlineEditPanelRows(card, parentId, anchor) {
  const parent = card.dataset.task === parentId ? card : find(/** @type {HTMLElement} */ (card.parentElement), `:scope>[data-task="${parentId}"]`);
  /** @type {HTMLElement[]} */
  const rows = [];
  for (let row = parent; row; row = /** @type {HTMLElement | null} */ (row.nextElementSibling)) {
    rows.push(row);
    if (row === anchor) return rows.includes(card) ? rows : [card];
    if (row !== parent && row.dataset.parentTask !== parentId) break;
  }
  return [card];
}

/**
 * @param {List} list @param {NewSubtask[]} subtasks @param {Element} listElement @param {HTMLElement | null} editor
 * @returns {HTMLElement[]}
 */
function insertSubtaskCards(list, subtasks, listElement, editor) {
  const { active, parents } = groupTasks(list.tasks);
  const subtaskId = subtasks[0].id;
  const index = active.findIndex(task => task.id === subtaskId);
  if (index < 0) return [];
  const group = part(listElement, '.task-list');
  const end = index + subtasks.length;
  const next = active[end];
  const nextCard = next ? group.querySelector(`[data-task="${next.id}"]`) : null;
  const insertionPoint = editor && group.contains(editor) ? editor : nextCard;
  const rows = active.slice(index, end).map(task => taskHTML(task, list.id, parents.get(task.id))).join('');
  if (insertionPoint) insertionPoint.insertAdjacentHTML('beforebegin', rows);
  else group.insertAdjacentHTML('beforeend', rows);
  syncListCards(group);
  return subtasks.map(({ id }) => part(group, `[data-task="${id}"]`));
}

/**
 * Unified saved-item inline editor for desktop tasks and notes.
 * `state` reads the current workspace, and `activeEdit`/`setActiveEdit` share the open edit's finish function.
 * @param {InlineEditingDeps} deps
 */
export function createInlineEditing({
  app, state, activeEdit, setActiveEdit, dispatch, announce, closeMenu, narrow,
  reminderHint, reminderSaved, reminderOptions, refreshSortedTaskCards,
  imagesFull, pickImagesFor, removeEditedCardImage, refreshCardImages,
  canTurn, turnItem, deleteTask, clampNotes, revealTask,
  hasActiveOverlay, wakeSync, addTaskSelector,
}) {
  /** @type {((target: HTMLElement) => HTMLElement | null) | null} */
  let editedField = null;

  /** @param {{ card: HTMLElement | null, field?: ItemField }} options */
  function editSavedItem({ card, field = 'title' }) {
    if (hasActiveOverlay?.()) return false;
    activeEdit()?.();
    if (activeEdit()) return false;
    closeMenu(false);
    // A click on this item that also ended the edit of another may have redrawn the list under it.
    if (card && card.isConnected === false) {
      card = find(app, `[data-task="${CSS.escape(card.dataset.task ?? '')}"]`);
    }
    if (!card) return false;
    const { listId, task: taskId } = card.dataset, categoryId = state().selectedId;
    if (!listId || !taskId || !categoryId) return false;
    const list = state().categories.find(c => c.id === categoryId)?.lists.find(candidate => candidate.id === listId);
    const item = list?.tasks.find(task => task.id === taskId);
    if (!list || !item) return false;
    return editCard({ card, field, categoryId, listId, taskId, openedList: list, item });
  }

  /**
   * @param {{ card: HTMLElement, field: ItemField, categoryId: string, listId: string, taskId: string, openedList: List, item: Item }} options
   */
  function editCard({ card, field, categoryId, listId, taskId, openedList, item }) {
    const findList = () => state().categories.find(c => c.id === categoryId)?.lists.find(list => list.id === listId);
    const findTask = () => findList()?.tasks.find(task => task.id === taskId);
    const startedAsNote = isNote(item);
    let noteMode = startedAsNote;
    const subtaskParentId = startedAsNote ? taskId : parentForNewSubtasks(item, openedList.tasks)?.id;

    // Where the reminder chip's bell was, for the reminder row to glide from.
    const chipBefore = !reduce.matches && card.querySelector('.reminder-chip>svg')?.getBoundingClientRect();
    const noteBefore = startedAsNote ? captureNoteCard(card) : null;

    /** @type {HTMLElement} */
    let titleField;
    /** @type {HTMLElement} */
    let titleRow;
    /** @type {HTMLElement | null} */
    let titlePrompt = null;
    /** @type {HTMLElement} */
    let detailsField;
    /** @type {HTMLElement | null} */
    let detailsPrompt = null;
    /** @type {HTMLTextAreaElement} */
    let titleInput;
    /** @type {HTMLTextAreaElement} */
    let detailsInput;
    /** @type {number | false} */
    let titleBefore = false;
    /** @type {ReturnType<typeof inlineDetailsLayout> | false} */
    let detailsBefore = false;

    const textNode = part(card, '.task-text');
    if (startedAsNote) {
      titleInput = itemEditInput(item, 'title', true);
      detailsInput = itemEditInput(item, 'details', true);
      titleRow = document.createElement('div');
      titleRow.className = 'task-title';
      titleField = document.createElement('h3');
      titleField.className = 'task-field is-editing';
      titleField.append(titleInput);
      titleRow.append(titleField);
      if (!item.title) titlePrompt = wrapPrompt('task-title-prompt', titleRow, true);

      detailsField = document.createElement('p');
      detailsField.className = 'task-field is-editing';
      detailsField.append(detailsInput);
      if (!item.details) detailsPrompt = wrapPrompt('task-details-prompt', detailsField, true);

      const strip = textNode.querySelector(':scope > .task-images') ?? card.querySelector('.task-images');
      const chipRow = card.querySelector('.reminder-chip-row');
      textNode.replaceChildren(
        titlePrompt ?? titleRow,
        detailsPrompt ?? detailsField,
        ...(strip ? [strip] : []),
        ...(chipRow ? [chipRow] : []),
      );
      if (!card.querySelector(':scope>.task-check')) textNode.insertAdjacentHTML('beforebegin', taskCheckHTML());
      // Commit the collapsed checkbox column before adding `.task-editing` so opening a note never flashes or slides.
      card.classList.add('note-editing', 'is-note');
      if (!reduce.matches) card.getBoundingClientRect();
    } else {
      titleField = part(card, '.task-title>.task-field');
      detailsPrompt = find(card, '.task-details-prompt');
      detailsField = detailsPrompt || part(card, '.task-text>p.task-field');
      titleInput = itemEditInput(item, 'title', false);
      detailsInput = detailsPrompt?.querySelector('textarea') || itemEditInput(item, 'details', false);
      if (detailsPrompt) {
        detailsInput.name = 'details';
        detailsInput.value = '';
        syncPromptValue(detailsInput);
      }
      titleBefore = !reduce.matches && titleField.getBoundingClientRect().height;
      detailsBefore = !detailsPrompt && !reduce.matches && inlineDetailsLayout(detailsField);
      if (!reduce.matches) {
        titleField.getAnimations().find(animation => animation.id === inlineEditCloseTiming.id)?.cancel();
        detailsField.getAnimations().find(animation => animation.id === inlineEditCloseTiming.id)?.cancel();
      }
    }

    const input = startedAsNote
      ? (item.title && (field === 'title' || !item.details) ? titleInput : detailsInput)
      : (field === 'title' ? titleInput : detailsInput);

    const cardList = () => /** @type {HTMLElement} */ (card.closest('.list'));
    /** @param {Element} row */
    const rowAfter = row => /** @type {HTMLElement | null} */ (row.nextElementSibling);
    let subtaskAnchor = card;
    /** @type {HTMLElement | null} */
    let subtaskEditor = null;
    /** @type {ReturnType<typeof watchSubtaskInputs> | null} */
    let readSubtasks = null;
    const editingSubtask = Boolean(card.dataset.parentTask);
    /** @type {HTMLElement[]} */
    let panelRows = [];

    function createSubtaskEditor() {
      if (narrow.matches || !subtaskParentId || subtaskEditor) return;
      subtaskAnchor = card;
      // A completed subtask can be shown apart from the rest of its group.
      if (!startedAsNote && item.done && subtaskParentId !== taskId && card.dataset.parentTask !== subtaskParentId) {
        const parentCard = find(cardList(), `[data-task="${subtaskParentId}"]:not([hidden])`);
        if (parentCard && !parentCard.closest('.completed-section:not([open])')) subtaskAnchor = parentCard;
      }
      let next = rowAfter(subtaskAnchor);
      while (next && next.dataset.parentTask === subtaskParentId) {
        subtaskAnchor = next;
        next = rowAfter(subtaskAnchor);
      }
      if (!next?.matches?.('.task-inline-subtasks[inert]')) {
        subtaskAnchor.insertAdjacentHTML('afterend', inlineSubtasksHTML);
      }
      subtaskEditor = rowAfter(subtaskAnchor);
      subtaskEditor?.classList.toggle('task-inline-subtasks-apart', editingSubtask);
      panelRows = subtaskEditor && !editingSubtask ? inlineEditPanelRows(card, subtaskParentId, subtaskAnchor) : [];
      for (const row of panelRows) row.classList.add('task-edit-panel');
    }

    function wireSubtaskEditor() {
      if (!subtaskEditor || readSubtasks) return;
      readSubtasks = watchSubtaskInputs(part(subtaskEditor, '.task-subtask-inputs'), events);
      if (!reduce.matches) subtaskEditor.getBoundingClientRect();
      subtaskEditor.inert = false;
      if (!reduce.matches) {
        subtaskEditor.getAnimations?.().find(animation => animation.id === inlineEditCloseTiming.id)?.cancel();
      }
      showDoneSubtasks(part(subtaskEditor, '.task-done-subtasks'),
        startedAsNote || editingSubtask || item.done
          ? [] : (findList()?.tasks ?? []).filter(child => child.parentId === subtaskParentId && child.done));
      subtaskEditor.addEventListener?.('focusin', event => {
        if (event.target instanceof HTMLTextAreaElement) lastField = event.target;
      }, { signal: events.signal });
      if (subtaskAnchor !== card) {
        // Existing subtasks have their own controls between these two editor fields.
        const firstSubtaskInput = part(subtaskEditor, '.task-done-subtasks:not([hidden]) input, textarea');
        const lastCardStop = () => [...findAll(toolsPrompt, 'button:not([hidden])')].at(-1) ?? detailsInput;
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

    if (!startedAsNote) createSubtaskEditor();

    const toolsPrompt = showInlineReminderRow(card, item, !noteMode);
    holdReminderRow(card, Boolean(chipBefore));

    const clearError = () => {
      card.querySelector('.inline-edit-error')?.remove();
      titleInput.removeAttribute('aria-invalid');
      titleInput.setAttribute('aria-describedby', 'inline-edit-help');
    };
    /** @param {string} message */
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

    // What opened the edit, to focus once it closes.
    const fieldTrigger = () => find(card, `[data-field="${field}"]`) || find(card, '[data-field="title"]');

    let pickingImages = false, refused = false, discarded = false;

    /** @type {FinishInlineEdit} */
    function finish({ cancel = false, focus = false, submit = false, escape = false, flush = false } = {}) {
      if (activeEdit() !== finish) return;
      // Choosing a reminder moves focus into its picker, and pictures into the file picker or viewer; the edit stays open meanwhile.
      const keepingOpen = reminderPickerOpen() || pickingImages || imageViewerOpen();
      if (!flush && keepingOpen) return;

      const latest = findTask();
      const rawTitle = titleInput.value.trim();
      const rawDetails = detailsInput.value.trim();

      if (startedAsNote) {
        const empty = !rawTitle && !rawDetails && !latest?.images?.length;
        const rawChanged = !latest || rawTitle !== latest.title || (rawDetails !== latest.details && rawDetails !== showBullets(latest.details));
        const { title: noteTitle, details: noteDetails } = noteMode && rawChanged
          ? normalizeNoteFields(rawTitle, rawDetails, latest?.images?.length ?? 0)
          : { title: rawTitle, details: rawDetails };
        const changed = !discarded && !empty && rawChanged && (!latest || noteTitle !== latest.title || (noteDetails !== latest.details && noteDetails !== showBullets(latest.details)));
        if (flush && keepingOpen) {
          if (changed && !refused) {
            if (!latest) {
              if (!dispatch({ type: 'task.add', kind: 'note', categoryId, listId, id: taskId, title: noteTitle, details: noteDetails },
                { render: false, message: t.noteAdded })) refused = true;
            } else if (!dispatch({ type: 'task.edit', categoryId, listId, taskId, title: noteTitle, details: noteDetails },
              { render: false, message: t.noteSaved })) {
              refused = true;
            }
          }
          return false;
        }
        if (draftDiscardOpen()) return false;
        if (changed && refused) {
          askToDiscardDraft(events, {
            title: latest ? t.discardTitle : t.discardNoteTitle,
            discard: () => {
              discarded = true;
              titleInput.value = latest?.title ?? '';
              detailsInput.value = latest ? showBullets(latest.details) : '';
              finish({ escape });
            },
            keep: () => detailsInput.focus({ preventScroll: true }),
          });
          return false;
        }
        if (changed && !latest) {
          if (!dispatch({ type: 'task.add', kind: 'note', categoryId, listId, id: taskId, title: noteTitle, details: noteDetails },
            { render: false, message: t.noteAdded })) { refused = true; return false; }
        } else if (changed && latest) {
          const patch = {
            ...(noteTitle !== latest.title && { title: noteTitle }),
            ...(noteDetails !== latest.details && noteDetails !== showBullets(latest.details) && { details: noteDetails }),
          };
          if (!dispatch({ type: 'task.edit', categoryId, listId, taskId, ...patch },
            { render: false, message: t.noteSaved })) { refused = true; return false; }
          if (!findTask()) {
            showError(DELETED_ELSEWHERE);
            refused = true;
            return false;
          }
        }
        setActiveEdit(null);
        editedField = null;
        events.abort();
        const newSubtasks = !noteMode ? (readSubtasks?.() ?? []).map(fields => ({ ...fields, id: uid() })) : [];
        if (categoryId !== state().selectedId) {
          toolsPrompt.remove();
          subtaskEditor?.remove();
          return;
        }
        if (!noteMode && !empty) {
          toolsPrompt.remove();
          subtaskEditor?.remove();
          card.querySelector(':scope>span.task-check')?.remove();
          card.classList.remove('task-editing', 'note-editing', 'is-note', 'task-edit-panel');
          turnItem(taskId, newSubtasks, { morph: false });
          wakeSync?.();
          return;
        }
        if (latest && empty) {
          toolsPrompt.remove();
          subtaskEditor?.remove();
          card.querySelector(':scope>span.task-check')?.remove();
          card.classList.remove('task-editing', 'note-editing', 'is-note', 'task-edit-panel');
          deleteTask(card);
          if (escape) focusQuietly(find(app, addTaskSelector(listId)));
          wakeSync?.();
          return;
        }
        // Close the note in place using the same CSS grid-template-rows collapse mechanism as tasks.
        const animate = !reduce.matches;
        const pillBefore = animate && reminderPill(card)?.querySelector('svg')?.getBoundingClientRect();
        const noteFieldBefore = animate ? captureNoteField(detailsField, detailsInput) : null;
        const updated = findTask() ?? { ...item, title: rawTitle, details: rawDetails };
        const closingTitle = !updated.title
          ? (titlePrompt ?? (animate ? wrapPrompt('task-title-prompt', titleRow, false) : null))
          : null;
        const closingDetails = !updated.details
          ? (detailsPrompt ?? (animate ? wrapPrompt('task-details-prompt', detailsField, false) : null))
          : null;
        const strip = textNode.querySelector(':scope > .task-images') ?? card.querySelector('.task-images');

        holdReminderRow(card, false);
        card.classList.remove('task-editing', 'note-editing', 'is-note', 'task-edit-panel');
        card.querySelector(':scope>span.task-check')?.remove();

        textNode.replaceChildren();
        if (closingTitle) textNode.append(closingTitle);
        textNode.insertAdjacentHTML('beforeend', noteTitleRowHTML(updated));
        if (closingDetails) textNode.append(closingDetails);
        else if (updated.title && updated.details) textNode.insertAdjacentHTML('beforeend', noteDetailsHTML(updated));
        if (strip && updated.images?.length) textNode.append(strip);
        const extras = `${cardLinkPillsHTML(updated.title, updated.details)}${reminderChipHTML(updated)}`;
        if (extras) textNode.insertAdjacentHTML('beforeend', extras);
        if (updated.images?.length) refreshCardImages(taskId, updated);
        card.setAttribute('aria-label', p.dragNote(itemName(updated)));

        if (animate && (closingTitle || closingDetails)) textNode.getBoundingClientRect();
        if (closingTitle) collapseInlinePanel(closingTitle, () => closingTitle.remove());
        if (closingDetails) collapseInlinePanel(closingDetails, () => closingDetails.remove());
        collapseInlinePanel(toolsPrompt, () => {
          if (!card.classList.contains('task-editing')) toolsPrompt.remove();
        });
        const closingEditor = subtaskEditor;
        if (closingEditor) collapseInlinePanel(closingEditor, () => closingEditor.remove());

        clampNotes?.(card.closest('.list'));
        if (noteFieldBefore) glideNoteIntoCard(card, noteFieldBefore);
        refreshSortedTaskCards(listId);
        const chip = pillBefore && card.querySelector('.reminder-chip');
        if (chip) glideFrom(chip, pillBefore, chip.querySelector('svg'));
        if (escape) focusQuietly(card);
        wakeSync?.();
        return;
      }

      // Saved task path.
      if (flush && keepingOpen) {
        if (!latest || cancel || refused) return false;
        const subtasks = readSubtasks?.() ?? [];
        const title = rawTitle || latest.title;
        const newSubtasks = subtasks.map(fields => ({ ...fields, id: uid() }));
        if (title !== latest.title || rawDetails !== latest.details || newSubtasks.length) {
          const message = newSubtasks.length > 1 ? t.subtasksAdded : newSubtasks.length ? t.subtaskAdded : 'Task updated.';
          const patch = {
            ...(title !== latest.title && { title }),
            ...(rawDetails !== latest.details && rawDetails !== showBullets(latest.details) && { details: rawDetails }),
          };
          if (!dispatch({ type: 'task.edit', categoryId, listId, taskId, ...patch, subtasks: newSubtasks, subtaskParentId },
            { render: false, message })) {
            refused = true;
            return false;
          }
          const savedList = findList(), saved = findTask();
          if (!savedList || !saved) {
            showError(DELETED_ELSEWHERE);
            refused = true;
            return false;
          }
          if (newSubtasks.length && subtaskEditor) {
            insertSubtaskCards(savedList, newSubtasks, cardList(), subtaskEditor);
            readSubtasks?.clear();
          }
          updateTaskLabels(card, saved);
        }
        return false;
      }
      if (draftDiscardOpen()) return false;
      if (!latest) {
        // Another tab deleted the task, so there is nothing to save to. If the edit changed anything, leaving asks
        // whether to discard it; otherwise it closes cleanly and the next catch-up draws the board without the task.
        const edited = rawTitle !== item.title
          || (rawDetails !== item.details && rawDetails !== showBullets(item.details))
          || noteMode
          || Boolean(readSubtasks?.().length);
        if (!cancel && edited) {
          if (submit || flush) showError(DELETED_ELSEWHERE);
          else askToDiscardDraft(events, {
            title: t.discardTitle, discard: () => finish({ cancel: true }), keep: () => titleInput.focus({ preventScroll: true }),
          });
          return false;
        }
        setActiveEdit(null);
        editedField = null;
        events.abort();
        for (const row of panelRows) row.classList.remove('task-edit-panel');
        subtaskEditor?.remove();
        const taskGroup = card.parentElement;
        card.remove();
        syncListCards(taskGroup);
        wakeSync?.();
        return;
      }
      const invalid = !cancel && !noteMode && !rawTitle;
      const subtasks = cancel || noteMode ? [] : readSubtasks?.() ?? [];
      // Escape with the title cleared keeps the previous title, so it can always close the edit.
      if (invalid && !escape && (focus || submit || rawDetails !== latest.details || subtasks.length)) {
        showTaskTitleRequired(titleInput, announce);
        return false;
      }
      clearError();
      const title = noteMode ? rawTitle : (rawTitle || latest.title);
      const newSubtasks = subtasks.map(fields => ({ ...fields, id: uid() }));
      const needsEdit = !cancel && (title !== latest.title || rawDetails !== latest.details || newSubtasks.length);
      // A task converted to a note with its title cleared only validates once its kind is 'note'.
      const deferEditForNote = needsEdit && noteMode && !rawTitle && (rawDetails || latest.images?.length);
      if (needsEdit && !deferEditForNote) {
        // Once Noticas refuses the change, leaving the edit asks whether to discard it; Enter tries again.
        if (refused && !submit) {
          askToDiscardDraft(events, {
            title: t.discardTitle, discard: () => finish({ cancel: true, focus: true }), keep: () => titleInput.focus({ preventScroll: true }),
          });
          return false;
        }
        const message = newSubtasks.length > 1 ? t.subtasksAdded : newSubtasks.length ? t.subtaskAdded : 'Task updated.';
        const patch = {
          ...(title !== latest.title && { title }),
          ...(rawDetails !== latest.details && rawDetails !== showBullets(latest.details) && { details: rawDetails }),
        };
        if (!dispatch({ type: 'task.edit', categoryId, listId, taskId, ...patch, subtasks: newSubtasks, subtaskParentId },
          { render: false, message })) {
          refused = true;
          return false;
        }
        if (!findTask()) {
          showError(DELETED_ELSEWHERE);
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
        toolsPrompt.remove();
        subtaskEditor?.remove();
        turnItem(taskId, [], { morph: false });
        if (deferEditForNote) {
          dispatch({ type: 'task.edit', categoryId, listId, taskId, title, details: rawDetails, subtasks: [], subtaskParentId },
            { message: 'Note updated.' });
        }
        return;
      }
      const animate = !reduce.matches;
      // A set reminder glides from the reminder row back to its chip while the toolbar collapses smoothly.
      const pillBefore = animate && reminderPill(card)?.querySelector('svg')?.getBoundingClientRect();
      holdReminderRow(card, false);
      card.classList.remove('task-editing');
      for (const row of panelRows) row.classList.remove('task-edit-panel');
      if (invalid) showError(t.inlineTitleKept);
      const updated = findTask() ?? latest;
      const titleLeaving = animate && titleInput.getBoundingClientRect().height;
      const detailsLeaving = animate && inlineDetailsLayout(detailsPrompt?.querySelector('p') ?? detailsField, detailsInput);
      if (detailsLeaving && detailsPrompt) {
        const height = detailsPrompt.getBoundingClientRect().height - parseFloat(detailsLeaving.marginBlockStart);
        detailsLeaving.height = `${Math.max(0, height)}px`;
      }
      titleField.outerHTML = taskFieldHTML(updated, 'title');
      if (titleLeaving) animateClosedInlineTitle(card, titleLeaving);
      if (!detailsPrompt || updated.details) {
        detailsField.outerHTML = taskFieldHTML(updated, 'details');
        if (detailsLeaving) animateClosedInlineDetails(card, detailsLeaving);
      } else {
        collapseInlinePanel(detailsPrompt, () => {
          detailsInput.value = '';
          setFieldPlaceholder(detailsInput, t.addDescription);
          syncPromptValue(detailsInput);
          resizeTaskInput(detailsInput);
        });
      }
      collapseInlinePanel(toolsPrompt, () => {
        if (!card.classList.contains('task-editing')) toolsPrompt.remove();
      });
      if (updated.images?.length) refreshCardImages(taskId, updated);
      updateTaskLabels(card, updated);
      const savedList = findList();
      const childCards = newSubtasks.length && savedList ? insertSubtaskCards(savedList, newSubtasks, cardList(), subtaskEditor) : [];
      const [childCard] = childCards;
      const closingEditor = subtaskEditor;
      if (closingEditor) {
        if (animate && childCard) animateTaskRows(childCards, true, 0, inlineEditTiming);
        collapseInlinePanel(closingEditor, () => closingEditor.remove());
      }
      refreshSortedTaskCards(listId);
      const chip = pillBefore && card.querySelector('.reminder-chip');
      if (chip) glideFrom(chip, pillBefore, chip.querySelector('svg'));
      if (submit && childCard) find(childCard, '[data-field="title"]')?.focus();
      else if (escape) focusQuietly(fieldTrigger());
      else if (focus) fieldTrigger()?.focus({ preventScroll: true });
      if (cancel) announce(t.inlineCancelled);
    }

    clearError();
    setActiveEdit(finish);
    if (!startedAsNote) {
      titleField.classList.add('is-editing');
      titleField.replaceChildren(titleInput);
      if (!detailsPrompt) {
        detailsField.classList.add('is-editing');
        detailsField.replaceChildren(detailsInput);
      }
    }
    if (!reduce.matches) toolsPrompt.getBoundingClientRect();
    card.classList.add('task-editing');
    if (item.images?.length) refreshCardImages(taskId, item);
    resizeTaskInput(titleInput);
    resizeTaskInput(detailsInput);

    const events = watchInlineEdit([titleInput, detailsInput], finish, () => {
      if (startedAsNote || noteMode) {
        if (document.activeElement !== titleInput) return false;
        focusSubtaskInput(detailsInput, { preventScroll: true });
        return true;
      }
      if (!subtaskEditor || card.dataset.parentTask !== subtaskParentId || subtaskAnchor !== card || !titleInput.value.trim()) return false;
      focusSubtaskInput(part(subtaskEditor, 'textarea'));
      return true;
    }, { isInsideFocus: focused => card.contains(focused) || Boolean(focused?.closest('.task-inline-subtasks')) });

    const stopTitleMotion = !startedAsNote ? animateInlineTitle(titleInput, titleBefore) : () => {};
    titleInput.addEventListener('input', () => { stopTitleMotion(); clearError(); resizeTaskInput(titleInput); }, { signal: events.signal });
    attachBullets(detailsInput, events.signal);
    const stopDetailsMotion = !startedAsNote ? animateInlineDetails(detailsField, detailsInput, detailsBefore) : () => {};
    detailsInput.addEventListener('input', () => { stopDetailsMotion(); resizeTaskInput(detailsInput); }, { signal: events.signal });

    // The field last typed in gets the focus back once pictures are chosen or viewed.
    let lastField = input;
    editedField = target => target === card ? lastField : null;
    for (const f of [titleInput, detailsInput]) f.addEventListener('focus', () => { lastField = f; }, { signal: events.signal });

    const { checkboxTool, showImageButton } = attachInlineEditTools({
      tools: toolsPrompt, events,
      isActive: () => activeEdit() === finish,
      canTurn: canTurn(openedList),
      onToggleKind(keyboard) {
        if (activeEdit() !== finish) return;
        const hasSubtasks = !startedAsNote
          && (taskChildren(findList()?.tasks ?? [], taskId).length > 0 || (readSubtasks?.() ?? []).length > 0);
        if (!noteMode && hasSubtasks) {
          finish({ submit: true });
          if (activeEdit() !== finish) turnItem(taskId);
          return;
        }
        noteMode = !noteMode;
        card.classList.toggle('is-note', noteMode);
        titleInput.required = !startedAsNote && !noteMode;
        syncItemPlaceholders(titleInput, detailsInput, noteMode);
        if (noteMode) clearError();
        resizeTaskInput(titleInput);
        showCheckboxTool(checkboxTool, !noteMode);
        if (!narrow.matches) {
          if (!noteMode && !subtaskEditor) {
            createSubtaskEditor();
            wireSubtaskEditor();
          } else if (subtaskEditor) {
            subtaskEditor.inert = noteMode;
          }
        }
        if (!keyboard) lastField.focus({ preventScroll: true });
      },
      canAddImages: () => !imagesFull(findTask()),
      async onPickImages(button) {
        pickingImages = true;
        await pickImagesFor(card, button);
        pickingImages = false;
      },
      reminderTitle: () => titleInput.value.trim() || itemName(findTask() ?? item),
      getReminder: () => findTask()?.reminder ?? null,
      reminderHint,
      onSaveReminder(next) {
        if (!dispatch({ type: 'task.reminder', categoryId, listId, taskId, reminder: next },
          reminderOptions(taskId, next, { render: false }))) return false;
        card.querySelector('.reminder-chip-row')?.remove();
        const latest = findTask();
        if (latest) part(card, '.task-text').insertAdjacentHTML('beforeend', reminderChipHTML(latest));
        if (next) reminderSaved(next);
        return true;
      },
      getLastField: () => lastField,
    });

    // A press on the card/text around the fields keeps the edit open; removing an image updates the toolbar.
    const editSurface = startedAsNote ? card : textNode;
    if (editSurface) {
      events.addControl(editSurface);
      editSurface.addEventListener('click', event => {
        const removeButton = closestTo(event.target, '[data-remove-image]');
        if (removeButton) {
          event.stopPropagation();
          const focused = lastField;
          removeEditedCardImage(categoryId, listId, taskId, removeButton.dataset.removeImage ?? '');
          if (activeEdit() === finish) {
            showImageButton();
            focused.focus({ preventScroll: true });
          }
          return;
        }
        if (!startedAsNote && !closestTo(event.target, 'a, button, input, label, textarea')) {
          lastField.focus({ preventScroll: true });
        }
      }, { signal: events.signal });
    }

    if (subtaskEditor) wireSubtaskEditor();

    // A task's completed subtasks show in its edit, ticked; unticking one saves the edit and puts the subtask back
    // under its task, as unticking it in Completed does.
    /** @param {HTMLElement} group @param {Item[]} subtasks */
    function showDoneSubtasks(group, subtasks) {
      group.innerHTML = subtasks.map(inlineDoneSubtaskHTML).join('');
      group.hidden = !subtasks.length;
      for (const row of /** @type {Iterable<HTMLElement>} */ (group.children)) {
        /** @type {HTMLInputElement} */
        const check = part(row, 'input');
        const subtaskId = row.dataset.doneSubtask ?? '';
        events.addControl(row);
        events.addControl(check);
        check.addEventListener('change', () => {
          if (!dispatch({ type: 'task.toggle', categoryId, listId, taskId: subtaskId },
            { focus: `[data-task="${subtaskId}"] input`, message: t.taskReopened })) check.checked = true;
        }, { signal: events.signal });
      }
    }

    if (!startedAsNote) {
      let editScope = card;
      if (subtaskEditor) editScope = card.parentElement && card.parentElement === subtaskAnchor.parentElement ? card.parentElement : cardList();
      watchUntitledDraftUnload(editScope, titleInput,
        () => detailsInput.value.trim() !== item.details || readSubtasks?.().length, events.signal);
    }

    if (titlePrompt) titlePrompt.inert = false;
    if (detailsPrompt) detailsPrompt.inert = false;
    if (startedAsNote) {
      revealTask?.(card);
      glideNoteIntoField(detailsField, detailsInput, noteBefore);
    }
    const pill = chipBefore && reminderPill(card);
    if (pill) glideFrom(pill, chipBefore, pill.querySelector('svg'));
    input.focus({ preventScroll: true });
    input.setSelectionRange(input.value.length, input.value.length);
    return true;
  }

  return {
    /** @param {HTMLElement} trigger */
    editTaskField: trigger => editSavedItem({ card: closestTo(trigger, '[data-task]'), field: trigger.dataset.field === 'details' ? 'details' : 'title' }),
    /** @param {{ card: HTMLElement | null, atTitle?: boolean }} options */
    editNoteInline: ({ card, atTitle = false }) => editSavedItem({ card, field: atTitle ? 'title' : 'details' }),
    /** @param {HTMLElement} card */
    editedTaskField: card => editedField?.(card) ?? null,
    clearEditedField: () => { editedField = null; },
  };
}
