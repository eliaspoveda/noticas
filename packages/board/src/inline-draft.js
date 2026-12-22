// Inline draft editor for creating a new task or note directly in a list on desktop, sharing the same DOM structure,
// toolbar controller, and keyboard/blur lifecycle primitives as saved-item inline editing in `inline-edit.js`.
import { MAX_IMAGES_PER_ITEM, isSortedList, newTaskTitle, uid } from './core.js';
import { copy as t, phrases as p } from './text.js';
import {
  resizeTaskInput, showCheckboxTool, showTaskTitleRequired, taskDraftHTML, taskHTML, watchUntitledDraftUnload,
} from './view.js';
import { focusQuietly, focusSubtaskInput, syncPromptValue } from './focus.js';
import { animateClosedInlineDetails, collapseInlinePanel, inlineDetailsLayout, reduce } from './board-motion.js';
import { captureNoteField, glideNoteIntoCard } from './note-motion.js';
import { attachInlineEditTools, foldSavedReminderRow, watchInlineEdit } from './inline-edit.js';
import { reminderPickerOpen } from './reminder-picker.js';
import { askToDiscardDraft, draftDiscardOpen } from './draft-discard.js';
import { attachBullets } from './bullets.js';
import { addImageFiles, imageViewerOpen, imagesHTML, pickImages, showImageViewer } from './image-views.js';

// Where a task added right after `after` goes in its list: just below it and its subtasks.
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
function followOpeningDraft(draft, card, open) {
  const body = draft.closest('.list-body');
  if (!body) return;
  const until = performance.now() + 600;
  const follow = now => {
    if (!open() || !draft.isConnected) return;
    const bottom = body.getBoundingClientRect().bottom - (parseFloat(getComputedStyle(body).scrollPaddingBottom) || 0);
    const overflow = card.getBoundingClientRect().bottom - bottom;
    if (overflow > .5) body.scrollTop += overflow;
    if (now < until) requestAnimationFrame(follow);
  };
  requestAnimationFrame(follow);
}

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
  function addTask(listId, { after = '' } = {}) {
    const list = current()?.lists.find(c => c.id === listId);
    if (!list) return;
    activeEdit()?.();
    if (activeEdit()) return;
    closeMenu(false);
    const id = uid(), categoryId = state().selectedId;
    const activeTasks = document.querySelector(`[data-list="${listId}"] .task-list`);
    let anchor = after && !isSortedList(list) ? activeTasks.querySelector(`:scope>[data-task="${after}"]`) : null;
    while (anchor?.nextElementSibling?.matches(`[data-parent-task="${after}"]`)) anchor = anchor.nextElementSibling;
    if (anchor) anchor.insertAdjacentHTML('afterend', taskDraftHTML());
    // Reopen a collapsing draft in place when Add is clicked again.
    // A row still ticking off is inert too, but it isn't a draft.
    else if (!activeTasks.firstElementChild?.matches('.task-draft[inert]')) activeTasks.insertAdjacentHTML('afterbegin', taskDraftHTML());
    const draft = anchor ? anchor.nextElementSibling : activeTasks.firstElementChild;
    const placement = anchor ? () => placeAfterTask(current().lists.find(item => item.id === listId)?.tasks ?? [], after) : () => ({});
    // The new task stays highlighted while it's open, like a task being edited.
    const draftCard = draft.firstElementChild;
    const titleInput = draft.querySelector('[name="title"]');
    const detailsInput = draft.querySelector('[name="details"]');
    const imageStrip = draft.querySelector('.task-draft-images');
    const imageError = draft.querySelector('.image-field-error');
    const checkboxTool = draft.querySelector('.checkbox-tool');
    const tools = draft.querySelector('.task-edit-tools');
    const imageButton = tools.querySelector('.image-field-add');
    let noteDraft = !after && lastKind(addKindKey(listId)) === 'note';
    let reminder = null;
    // Images picked for the new task are kept on this device and saved with it.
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
      showCheckboxTool(checkboxTool, !noteDraft, savedDraft);
    };
    // What would be saved now. A note needs no title, and one with only pictures needs no words.
    const draftFields = () => {
      const details = detailsInput.value.trim();
      if (noteDraft) return { title: titleInput.value.trim(), details, reminder };
      const onlyName = pictures.length === 1 ? pictureNames.get(pictures[0].id) ?? '' : '';
      return { title: newTaskTitle(titleInput.value, pictures.length, onlyName), details, reminder };
    };
    const canSave = ({ title, details }) => Boolean(title || (noteDraft && (details || pictures.length)));
    function addDraft({ title, details, reminder: at }) {
      const kind = noteDraft ? 'note' : 'task';
      const added = noteDraft ? { kind, title, details } : { title, details };
      if (!dispatch({ type: 'task.add', categoryId, listId, id, ...added, ...(at ? { reminder: at } : {}), ...(pictures.length ? { images: pictures } : {}), ...placement() },
        { render: false, message: noteDraft ? t.noteAdded : 'Task added.' })) return false;
      rememberKind(addKindKey(listId), kind);
      return true;
    }
    // The draft was saved while something kept it open, and may have been typed in since.
    function updateDraft(saved, { title, details }) {
      if (title === saved.title && details === saved.details) return true;
      return dispatch({ type: 'task.edit', categoryId, listId, taskId: id, title, details },
        { render: false, message: noteDraft ? t.noteSaved : 'Task updated.' });
    }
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
      if (saveDraft) { pulse('confirm'); playSound('add'); }
      setActiveEdit(null);
      taskDraftImages = null;
      events.abort();
      if (noteDraft && (saveDraft || existingSaved)) {
        const fieldText = captureNoteField(detailsInput.parentElement, detailsInput);
        const toolsHeight = !reduce.matches && !reminder && draft.getBoundingClientRect().height
          ? tools.getBoundingClientRect().height + parseFloat(getComputedStyle(tools).marginBlockStart)
          : 0;
        renderApp(null, { listIds: [listId] });
        const saved = app.querySelector(`[data-task="${CSS.escape(id)}"]`);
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
        const { tasks } = current().lists.find(list => list.id === listId);
        const task = tasks.find(added => added.id === id);
        const before = !reduce.matches && draft.getBoundingClientRect().height ? {
          details: inlineDetailsLayout(detailsInput.parentElement, detailsInput),
          // A set reminder turns into the chip in about the same space, so only a row without one folds away.
          tools: reminder ? 0 : tools.getBoundingClientRect().height + parseFloat(getComputedStyle(tools).marginBlockStart),
        } : null;
        draft.outerHTML = taskHTML(task, listId);
        if (before) {
          const card = activeTasks.querySelector(`[data-task="${id}"]`);
          if (before.tools) foldSavedReminderRow(card, task, before.tools, true);
          animateClosedInlineDetails(card, before.details);
        }
        refreshSortedTaskCards(listId);
        markAddedTasks([id]);
        const savedCard = activeTasks.querySelector(`[data-task="${id}"]`);
        const saved = savedCard?.querySelector(taskOpenSelector());
        // Enter saves the task and starts the next one.
        if (submit) addTask(listId, { after: id });
        else {
          if (savedCard && isSortedList(current()?.lists.find(item => item.id === listId))) revealTask(savedCard);
          if (escape) focusQuietly(saved);
          else if (focus) saved?.focus({ preventScroll: true });
        }
      } else {
        draftCard.classList.remove('task-editing', 'task-edit-panel');
        collapseInlinePanel(draft, () => draft.remove());
        const addButton = document.querySelector(addTaskSelector(listId));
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
    });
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
    let updateUnloadGuard = null;
    // Pictures still being prepared show as placeholders after the others.
    function renderPictures(list = pictures, waiting = 0) {
      imageStrip.innerHTML = imagesHTML(list, waiting, true);
      imageButton.hidden = list.length + waiting >= MAX_IMAGES_PER_ITEM;
      updateUnloadGuard?.();
    }
    let activePictureAdds = 0;
    let queuedPictureFiles = 0;
    let pictureQueue = Promise.resolve();
    async function addPictures(files) {
      if (!files.length) return;
      const queued = files.length;
      activePictureAdds++;
      queuedPictureFiles += queued;
      imageError.hidden = true;
      renderPictures(pictures, Math.min(queuedPictureFiles, Math.max(0, MAX_IMAGES_PER_ITEM - pictures.length)));
      const run = async () => {
        queuedPictureFiles = Math.max(0, queuedPictureFiles - queued);
        if (activeEdit() !== finish) return;
        const before = [...pictures];
        const result = await addImageFiles(images, files, before, (list, waiting) => {
          if (activeEdit() === finish) {
            renderPictures(list, Math.min(waiting + queuedPictureFiles, Math.max(0, MAX_IMAGES_PER_ITEM - list.length)));
          }
        });
        if (activeEdit() !== finish) return;
        const added = result.images.slice(before.length);
        let nextError = result.error;
        let addedCount = 0;
        if (added.length) {
          const existingIds = new Set(pictures.map(item => item.id));
          const room = Math.max(0, MAX_IMAGES_PER_ITEM - pictures.length);
          const appendable = added.filter(item => !existingIds.has(item.id)).slice(0, room);
          addedCount = appendable.length;
          for (const item of appendable) {
            const name = result.names.get(item.id);
            if (name) pictureNames.set(item.id, name);
          }
          if (appendable.length < added.length && !nextError) nextError = t.imageLimit;
          pictures = [...pictures, ...appendable];
          if (savedDraft && addedCount) {
            dispatch({ type: 'task.images', categoryId, listId, taskId: id, images: pictures }, { render: false });
          }
        }
        renderPictures();
        imageError.textContent = nextError;
        imageError.hidden = !nextError;
        if (addedCount) {
          announce(p.imagesAdded(addedCount));
          playSound('image');
        }
      };
      const pending = pictureQueue.then(run, run);
      pictureQueue = pending;
      try {
        await pending;
      } finally {
        activePictureAdds--;
        if (activePictureAdds === 0 && activeEdit() === finish) renderPictures();
      }
    }
    taskDraftImages = files => void addPictures(files);
    renderPictures();
    let lastField = titleInput;
    for (const input of inputs) input.addEventListener('focus', () => { lastField = input; }, { signal: events.signal });
    attachInlineEditTools({
      tools, events, finish,
      isInside: focused => draft.contains(focused),
      isKeepingOpen: () => pickingImages || reminderPickerOpen() || imageViewerOpen(),
      isActive: () => activeEdit() === finish,
      onToggleKind(keyboard) {
        if (activeEdit() !== finish) return;
        noteDraft = !noteDraft;
        titleInput.removeAttribute('aria-invalid');
        showKind();
        updateUnloadGuard?.();
        if (!keyboard) lastField.focus({ preventScroll: true });
      },
      canAddImages: () => pictures.length + queuedPictureFiles < MAX_IMAGES_PER_ITEM,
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
      const removeButton = event.target.closest('[data-remove-image]');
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
      const tile = event.target.closest('.task-image[data-image-id]');
      if (!tile) return;
      event.stopPropagation();
      const fromKeyboard = event.detail === 0;
      const imageId = tile.dataset.imageId;
      showImageViewer({
        library: images, images: [...pictures], index: pictures.findIndex(image => image.id === imageId),
        returnTo: () => fromKeyboard
          ? imageStrip.querySelector(`.task-image[data-image-id="${CSS.escape(imageId)}"]`)
            ?? imageStrip.querySelector('.task-image[data-image-id]') ?? lastField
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
    // A note, or one with a picture, can be saved without a title, so it needs no warning.
    updateUnloadGuard = watchUntitledDraftUnload(draft, titleInput,
      () => !noteDraft && !pictures.length && (detailsInput.value.trim() || reminder), events.signal);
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
    focusSubtaskInput(titleInput, { preventScroll: true });
  }

  return {
    addTask,
    getTaskDraftImages: () => taskDraftImages,
    clearTaskDraftImages: () => { taskDraftImages = null; },
  };
}
