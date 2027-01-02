// Inline draft editor for creating a new task or note directly in a list on desktop, sharing the same DOM structure,
// toolbar controller, and keyboard/blur lifecycle primitives as saved-item inline editing in `inline-edit.js`.
import { MAX_IMAGES_PER_ITEM, isSortedList, newTaskFields, normalizeNoteFields, uid } from './core.js';
import { copy as t, phrases as p } from './text.js';
import {
  resizeTaskInput, showCheckboxTool, showTaskTitleRequired, syncItemPlaceholders, syncListCards, taskDraftHTML, taskHTML, watchUntitledDraftUnload,
} from './view.js';
import { focusQuietly, focusSubtaskInput, syncPromptValue } from './focus.js';
import { animateClosedInlineDetails, collapseInlinePanel, inlineDetailsLayout, reduce } from './board-motion.js';
import { captureNoteField, glideNoteIntoCard } from './note-motion.js';
import { attachInlineEditTools, foldSavedReminderRow, watchInlineEdit } from './inline-edit.js';
import { reminderPickerOpen } from './reminder-picker.js';
import { askToDiscardDraft, draftDiscardOpen } from './draft-discard.js';
import { attachBullets } from './bullets.js';
import { closestTo, find, part } from './dom.js';
import { createImageAddQueue, imageViewerOpen, imagesHTML, pickImages, showImageViewer } from './image-views.js';

/**
 * @typedef {import('./core.js').ImageRef} ImageRef
 * @typedef {import('./board-store.js').Item} Item
 * @typedef {import('./board-store.js').FinishInlineEdit} FinishInlineEdit
 * @typedef {import('./reminder-format.js').Reminder} Reminder
 * @typedef {{ title: string, details: string, reminder: Reminder | null }} DraftFields
 *
 * @typedef {object} InlineDraftDeps
 * @property {HTMLElement} app
 * @property {() => import('./board-store.js').Workspace} state
 * @property {() => import('./board-store.js').Category | undefined} current
 * @property {import('./image-library.js').ImageLibrary} images
 * @property {() => FinishInlineEdit | null} activeEdit
 * @property {(finish: FinishInlineEdit | null) => void} setActiveEdit
 * @property {import('./board-dispatch.js').Dispatch} dispatch
 * @property {(focus: string | null, options: { listIds: string[] }) => void} renderApp
 * @property {(text: string) => void} announce
 * @property {(restoreFocus?: boolean) => void} closeMenu
 * @property {() => string} reminderHint
 * @property {(reminder: Reminder) => void} reminderSaved
 * @property {(listId: string) => void} refreshSortedTaskCards
 * @property {(ids: string[], options?: { saved?: boolean }) => void} markAddedTasks
 * @property {(card: HTMLElement) => void} revealTask
 * @property {(kind: string) => void} pulse
 * @property {(name: 'add' | 'delete' | 'image') => void} playSound
 * @property {(listId: string) => string} addKindKey
 * @property {(key: string) => 'note' | 'task'} lastKind
 * @property {(key: string, kind: 'note' | 'task') => void} rememberKind
 * @property {(listId: string) => string} addTaskSelector
 * @property {() => string} taskOpenSelector
 */

// Where a task added right after `after` goes in its list: just below it and its subtasks.
/** @param {readonly Item[]} tasks @param {string} after @returns {{ before?: string, last?: true }} */
function placeAfterTask(tasks, after) {
  const index = tasks.findIndex(task => task.id === after);
  if (index < 0) return {};
  let next = index + 1;
  while (tasks[next]?.parentId === after) next += 1;
  return next < tasks.length ? { before: tasks[next].id } : { last: true };
}

// A draft opened below other tasks grows downward from no height, so the list can't scroll to it at once. The list
// follows its card's lower edge while it opens, so a run of tasks that reaches the bottom of the screen, or the notice
// floating there, keeps the fields in view.
/** @param {HTMLElement} draft @param {HTMLElement} card @param {() => boolean} open */
function followOpeningDraft(draft, card, open) {
  const body = draft.closest('.list-body');
  if (!body) return;
  const until = performance.now() + 600;
  /** @param {number} now */
  const follow = now => {
    if (!open() || !draft.isConnected) return;
    const bottom = body.getBoundingClientRect().bottom - (parseFloat(getComputedStyle(body).scrollPaddingBottom) || 0);
    const overflow = card.getBoundingClientRect().bottom - bottom;
    if (overflow > .5) body.scrollTop += overflow;
    if (now < until) requestAnimationFrame(follow);
  };
  requestAnimationFrame(follow);
}

/** @param {InlineDraftDeps} deps */
export function createInlineDraft({
  app, state, current, images, activeEdit, setActiveEdit, dispatch, renderApp, announce, closeMenu,
  reminderHint, reminderSaved, refreshSortedTaskCards, markAddedTasks, revealTask, pulse, playSound,
  addKindKey, lastKind, rememberKind, addTaskSelector, taskOpenSelector,
}) {
  // Adds pictures to the new item draft open on the board, while there is one.
  /** @type {((files: File[]) => void) | null} */
  let taskDraftImages = null;

  // A new task or note, typed into a draft in the list. It starts with a checkbox or without one, as the item last added
  // to this list, and a button shows or hides it: with one it is a task, without one a note.
  // `after` is the task Enter just saved: the next one opens below it, so a run of tasks reads top to bottom, as typed,
  // at the top of the list. A sorted list places each task by its order instead, so its new task opens at the top.
  /** @param {string} listId @param {{ after?: string }} [options] */
  function addTask(listId, { after = '' } = {}) {
    const list = current()?.lists.find(c => c.id === listId);
    if (!list) return;
    activeEdit()?.();
    if (activeEdit()) return;
    closeMenu(false);
    const id = uid(), categoryId = state().selectedId ?? undefined;
    const activeTasks = part(document, `[data-list="${listId}"] .task-list`);
    let anchor = after && !isSortedList(list) ? find(activeTasks, `[data-task="${after}"]`) : null;
    while (anchor?.nextElementSibling?.matches(`[data-parent-task="${after}"]`)) anchor = /** @type {HTMLElement} */ (anchor.nextElementSibling);
    /** @type {HTMLElement} */
    let draft;
    if (anchor) {
      anchor.insertAdjacentHTML('afterend', taskDraftHTML());
      draft = /** @type {HTMLElement} */ (anchor.nextElementSibling);
      syncListCards(activeTasks);
    } else {
      // Reopen a collapsing draft in place when Add is clicked again.
      // A row still ticking off is inert too, but it isn't a draft.
      const collapsing = find(activeTasks, '.task-draft[inert]');
      if (!collapsing) activeTasks.insertAdjacentHTML('afterbegin', taskDraftHTML());
      draft = collapsing ?? /** @type {HTMLElement} */ (activeTasks.firstElementChild);
      if (!collapsing) syncListCards(activeTasks);
    }
    const placement = anchor ? () => placeAfterTask(current()?.lists.find(item => item.id === listId)?.tasks ?? [], after) : () => ({});
    // The new task stays highlighted while it's open, like a task being edited.
    const draftCard = /** @type {HTMLElement} */ (draft.firstElementChild);
    /** @type {HTMLTextAreaElement} */
    const titleInput = part(draft, '[name="title"]');
    /** @type {HTMLTextAreaElement} */
    const detailsInput = part(draft, '[name="details"]');
    const imageStrip = part(draft, '.task-draft-images');
    const imageError = part(draft, '.image-field-error');
    const checkboxTool = part(draft, '.checkbox-tool');
    const tools = part(draft, '.task-edit-tools');
    const imageButton = part(tools, '.image-field-add');
    let noteDraft = !after && lastKind(addKindKey(listId)) === 'note';
    /** @type {Reminder | null} */
    let reminder = null;
    // Images picked for the new task are kept on this device and saved with it.
    /** @type {ImageRef[]} */
    let pictures = [];
    /** @type {Map<string, string>} */
    const pictureNames = new Map();
    let pickingImages = false;
    // Once Noticas refuses the new task, leaving it asks whether to discard it; Enter tries again.
    let refused = false, savedDraft = false;
    const showKind = () => {
      draft.classList.toggle('is-note', noteDraft);
      draftCard.setAttribute('aria-label', noteDraft ? t.newNote : t.newTask);
      titleInput.required = !noteDraft;
      syncItemPlaceholders(titleInput, detailsInput, noteDraft);
      resizeTaskInput(titleInput);
      showCheckboxTool(checkboxTool, !noteDraft, savedDraft);
    };
    // What would be saved now. An untitled task draft with a description promotes its first line to the title,
    // matching `toTask`, and one with only pictures uses the image name.
    /** @returns {DraftFields} */
    const draftFields = () => {
      const details = detailsInput.value.trim();
      if (noteDraft) return { ...normalizeNoteFields(titleInput.value, details, pictures.length), reminder };
      const onlyName = pictures.length === 1 ? pictureNames.get(pictures[0].id) ?? '' : '';
      return { ...newTaskFields(titleInput.value, details, pictures.length, onlyName), reminder };
    };
    /** @param {DraftFields} fields */
    const canSave = ({ title, details }) => Boolean(title || details || pictures.length);
    /** @param {DraftFields} fields */
    function addDraft({ title, details, reminder: at }) {
      const kind = noteDraft ? 'note' : 'task';
      const added = noteDraft ? { kind: /** @type {const} */ ('note'), title, details } : { title, details };
      if (!dispatch({ type: 'task.add', categoryId, listId, id, ...added, ...(at ? { reminder: at } : {}), ...(pictures.length ? { images: pictures } : {}), ...placement() },
        { render: false, message: noteDraft ? t.noteAdded : 'Task added.' })) return false;
      rememberKind(addKindKey(listId), kind);
      return true;
    }
    // The draft was saved while something kept it open, and may have been typed in since.
    /** @param {Item} saved @param {DraftFields} fields */
    function updateDraft(saved, { title, details }) {
      if (title === saved.title && details === saved.details) return true;
      return dispatch({ type: 'task.edit', categoryId, listId, taskId: id, title, details },
        { render: false, message: noteDraft ? t.noteSaved : 'Task updated.' });
    }
    /** @type {FinishInlineEdit} */
    function finish({ cancel = false, focus = false, submit = false, escape = false, flush = false } = {}) {
      if (activeEdit() !== finish) return;
      // Choosing a reminder or images moves focus away; the draft stays open until that's done.
      const keepingOpen = reminderPickerOpen() || pickingImages || imageViewerOpen();
      if (!flush && keepingOpen) return;
      const findSaved = () => (savedDraft ? current()?.lists.find(list => list.id === listId)?.tasks.find(task => task.id === id) : null);
      if (flush && keepingOpen) {
        const fields = draftFields();
        if (!cancel && !refused && canSave(fields)) {
          const saved = findSaved();
          if (savedDraft ? saved && !updateDraft(saved, fields) : !addDraft(fields)) {
            refused = true;
            return false;
          }
          savedDraft = true;
          showKind();
        }
        return false;
      }
      if (draftDiscardOpen()) return false;
      const fields = draftFields(), { title, details } = fields;
      // Escape on an untitled draft closes it, as there is nothing to save without a title, and so does Enter on one
      // left empty: that ends a run of tasks added one after another.
      const empty = !title && !details && !fields.reminder;
      if (!noteDraft && !cancel && !escape && !title && !(submit && empty) && (submit || details)) {
        showTaskTitleRequired(titleInput, announce);
        return false;
      }
      const existingSaved = findSaved();
      const saveDraft = !cancel && canSave(fields);
      if (saveDraft && refused && !submit) {
        askToDiscardDraft(events, {
          title: noteDraft ? t.discardNoteTitle : t.discardTaskTitle, discard: () => finish({ cancel: true, focus: true }),
          keep: () => titleInput.focus({ preventScroll: true }),
        });
        return false;
      }
      if (saveDraft && (savedDraft ? existingSaved && !updateDraft(existingSaved, fields) : !addDraft(fields))) {
        refused = true;
        return false;
      }
      if (saveDraft && (!savedDraft || existingSaved)) { pulse('confirm'); playSound('add'); }
      setActiveEdit(null);
      taskDraftImages = null;
      events.abort();
      if (noteDraft && (saveDraft || existingSaved)) {
        const demotedTitle = Boolean(titleInput.value.trim() && !detailsInput.value.trim() && !pictures.length);
        const textInput = demotedTitle ? titleInput : detailsInput;
        const fieldText = captureNoteField(textInput.parentElement, textInput);
        const toolsHeight = !reduce.matches && !reminder && draft.getBoundingClientRect().height
          ? tools.getBoundingClientRect().height + parseFloat(getComputedStyle(tools).marginBlockStart)
          : 0;
        renderApp(null, { listIds: [listId] });
        const saved = find(app, `[data-task="${CSS.escape(id)}"]`);
        const savedItem = current()?.lists.find(item => item.id === listId)?.tasks.find(item => item.id === id);
        if (saved && savedItem && toolsHeight) foldSavedReminderRow(saved, savedItem, toolsHeight, false);
        glideNoteIntoCard(saved, fieldText);
        if (saved) {
          revealTask(saved);
          markAddedTasks([id], { saved: true });
          if (escape) focusQuietly(saved);
          else if (focus || submit) saved.focus({ preventScroll: true });
        }
      } else if (saveDraft || existingSaved) {
        const task = current()?.lists.find(list => list.id === listId)?.tasks.find(added => added.id === id);
        // Another tab deleted the task after it was saved, so the board is drawn without it, as for a note.
        if (!task) {
          renderApp(null, { listIds: [listId] });
          return;
        }
        const before = !reduce.matches && draft.getBoundingClientRect().height ? {
          details: detailsInput.parentElement ? inlineDetailsLayout(detailsInput.parentElement, detailsInput) : null,
          // A set reminder turns into the chip in about the same space, so only a row without one folds away.
          tools: reminder ? 0 : tools.getBoundingClientRect().height + parseFloat(getComputedStyle(tools).marginBlockStart),
        } : null;
        draft.outerHTML = taskHTML(task, listId);
        if (before) {
          const card = part(activeTasks, `[data-task="${id}"]`);
          if (before.tools) foldSavedReminderRow(card, task, before.tools, true);
          if (before.details) animateClosedInlineDetails(card, before.details);
        }
        refreshSortedTaskCards(listId);
        markAddedTasks([id]);
        const savedCard = find(activeTasks, `[data-task="${id}"]`);
        const saved = savedCard && find(savedCard, taskOpenSelector());
        // Enter saves the task and starts the next one.
        if (submit) addTask(listId, { after: id });
        else {
          if (savedCard && isSortedList(current()?.lists.find(item => item.id === listId))) revealTask(savedCard);
          if (escape) focusQuietly(saved);
          else if (focus) saved?.focus({ preventScroll: true });
        }
      } else {
        draftCard.classList.remove('task-editing', 'task-edit-panel');
        collapseInlinePanel(draft, () => {
          draft.remove();
          syncListCards(activeTasks);
        });
        const addButton = find(document, addTaskSelector(listId));
        if (escape) focusQuietly(addButton);
        else if (focus || submit) addButton?.focus({ preventScroll: true });
        if (cancel) announce(t.inlineCancelled);
      }
    }
    setActiveEdit(finish);
    draftCard.classList.add('task-editing', 'task-edit-panel');
    showKind();
    const inputs = [titleInput, detailsInput];
    const events = watchInlineEdit(inputs, finish, () => {
      // A note's title moves on to its text, where Enter starts new lines.
      if (!noteDraft || document.activeElement !== titleInput) return false;
      focusSubtaskInput(detailsInput, { preventScroll: true });
      return true;
    }, { isInsideFocus: focused => draft.contains(focused) });
    attachBullets(detailsInput, events.signal);
    titleInput.removeAttribute('aria-invalid');
    titleInput.addEventListener('input', () => {
      if (titleInput.value.trim()) titleInput.removeAttribute('aria-invalid');
    }, { signal: events.signal });
    for (const input of inputs) {
      input.value = '';
      syncPromptValue(input);
      resizeTaskInput(input);
      input.addEventListener('input', () => resizeTaskInput(input), { signal: events.signal });
    }
    /** @type {(() => void) | null} */
    let updateUnloadGuard = null;
    // Pictures still being prepared show as placeholders after the others.
    function renderPictures(list = pictures, waiting = 0) {
      imageStrip.innerHTML = imagesHTML(list, waiting, true);
      imageButton.hidden = list.length + waiting >= MAX_IMAGES_PER_ITEM;
      updateUnloadGuard?.();
    }
    const addPictures = createImageAddQueue({
      library: images,
      getImages: () => pictures,
      isActive: () => activeEdit() === finish,
      onWaiting: (list, waiting) => renderPictures(list, waiting),
      onError(nextError) {
        imageError.textContent = nextError;
        imageError.hidden = !nextError;
      },
      onCommit(merged, appendable, names) {
        for (const item of appendable) {
          const name = names.get(item.id);
          if (name) pictureNames.set(item.id, name);
        }
        if (appendable.length) {
          pictures = merged;
          if (savedDraft) {
            dispatch({ type: 'task.images', categoryId, listId, taskId: id, images: pictures }, { render: false });
          }
        }
        renderPictures();
        if (appendable.length) {
          announce(p.imagesAdded(appendable.length));
          playSound('image');
        }
        return true;
      },
    });
    taskDraftImages = files => void addPictures(files);
    renderPictures();
    let lastField = noteDraft ? detailsInput : titleInput;
    for (const input of inputs) input.addEventListener('focus', () => { lastField = input; }, { signal: events.signal });
    attachInlineEditTools({
      tools, events,
      isActive: () => activeEdit() === finish,
      onToggleKind(keyboard) {
        if (activeEdit() !== finish) return;
        noteDraft = !noteDraft;
        titleInput.removeAttribute('aria-invalid');
        showKind();
        updateUnloadGuard?.();
        if (!titleInput.value.trim() && !detailsInput.value.trim()) {
          lastField = noteDraft ? detailsInput : titleInput;
        }
        if (!keyboard) lastField.focus({ preventScroll: true });
      },
      canAddImages: () => pictures.length + addPictures.waiting() < MAX_IMAGES_PER_ITEM,
      async onPickImages() {
        pickingImages = true;
        const files = await pickImages();
        pickingImages = false;
        if (activeEdit() !== finish) return;
        await addPictures(files);
      },
      reminderTitle: () => titleInput.value.trim() || (noteDraft ? t.newNote : t.newTask),
      getReminder: () => reminder,
      reminderHint,
      onSaveReminder(next) {
        if (savedDraft && !dispatch({ type: 'task.reminder', categoryId, listId, taskId: id, reminder: next }, { render: false })) return false;
        reminder = next;
        updateUnloadGuard?.();
        if (next) reminderSaved(next);
        return true;
      },
      getLastField: () => lastField,
    });
    imageStrip.addEventListener('click', event => {
      // The new task isn't saved yet, so a picture taken off it just goes, like words deleted from it.
      const removeButton = closestTo(event.target, '[data-remove-image]');
      if (removeButton) {
        event.stopPropagation();
        const next = pictures.filter(image => image.id !== removeButton.dataset.removeImage);
        if (savedDraft && !dispatch({ type: 'task.images', categoryId, listId, taskId: id, images: next }, { render: false })) return;
        pictures = next;
        renderPictures();
        announce(t.imageRemoved);
        playSound('delete');
        lastField.focus({ preventScroll: true });
        return;
      }
      const tile = closestTo(event.target, '.task-image[data-image-id]');
      if (!tile) return;
      event.stopPropagation();
      const fromKeyboard = event.detail === 0;
      const imageId = tile.dataset.imageId ?? '';
      showImageViewer({
        library: images, images: [...pictures], index: pictures.findIndex(image => image.id === imageId),
        returnTo: () => fromKeyboard
          ? find(imageStrip, `.task-image[data-image-id="${CSS.escape(imageId)}"]`)
            ?? find(imageStrip, '.task-image[data-image-id]') ?? lastField
          : lastField,
        remove(image) {
          const next = pictures.filter(kept => kept.id !== image.id);
          if (savedDraft && !dispatch({ type: 'task.images', categoryId, listId, taskId: id, images: next }, { render: false })) return false;
          pictures = next;
          renderPictures();
          return true;
        },
        replace(image, edited) {
          if (activeEdit() !== finish || !pictures.some(kept => kept.id === image.id)) return false;
          const name = pictureNames.get(image.id);
          if (name) pictureNames.set(edited.id, name);
          const next = pictures.map(kept => kept.id === image.id ? edited : kept);
          if (savedDraft && !dispatch({ type: 'task.images', categoryId, listId, taskId: id, images: next }, { render: false })) return false;
          pictures = next;
          renderPictures();
          return true;
        },
      });
    }, { signal: events.signal });
    events.addControl(imageStrip);
    // Only a draft with a reminder and no title, description, or images still needs a leave warning.
    updateUnloadGuard = watchUntitledDraftUnload(draft, titleInput,
      () => !noteDraft && !detailsInput.value.trim() && !pictures.length && Boolean(reminder), events.signal);
    // Measure the collapsed layout before starting the first transition.
    if (!reduce.matches) draft.getBoundingClientRect();
    draft.inert = false;
    if (!anchor) {
      const body = draft.closest('.list-body');
      if (body) body.scrollTop = 0;
    }
    draftCard.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    if (anchor) followOpeningDraft(draft, draftCard, () => activeEdit() === finish);
    // The open card is highlighted, so its title needs no focus ring as well, after Enter saved the last task included.
    focusSubtaskInput(noteDraft ? detailsInput : titleInput, { preventScroll: true });
  }

  return {
    addTask,
    getTaskDraftImages: () => taskDraftImages,
  };
}
