// Task and note operations: drag/drop & batch moves, completion cascade & cleared-list celebration,
// task <-> note conversion & morphing, task/note deletion, inline editing/draft/image wiring,
// and opening #task-screen & #note-screen.
import {
  MAX_IMAGES_PER_ITEM, WorkspaceLimitError, completedTasks, groupTasks, isNote, isSortedList,
  itemName, previewTaskGroupMove, sortOrderOf, sortedTaskGroups, taskChildren, uid,
} from './core.js';
import { copy as t, phrases as p } from './text.js';
import { insertBeforeItem, syncListCards, taskToggleLabel } from './view.js';
import { limitMessage, partialMoveMessage } from './limit-messages.js';
import { showTaskScreen } from './task-screen.js';
import { showNoteScreen } from './note-screen.js';
import { cardPageSettled } from './card-page-motion.js';
import { dismissOnBackdrop, positionFullScreenDialog } from './dialogs.js';
import { createInlineEditing, updateTaskLabels } from './inline-edit.js';
import { createInlineDraft } from './inline-draft.js';
import { createCardImagesController } from './card-images-controller.js';
import { updateNoteClamps } from './note-clamp.js';
import { rideKeyboard } from './keyboard-sheet.js';
import { blinkCategory } from './category-carry.js';
import { CLEARED_LENGTH, CLEARED_PAUSE, playSound } from './sounds.js';
import { pulseElement } from './motion.js';
import {
  animateTaskStatusTransition, celebrateClearedListOnBoard, createActivePulseTracker, reduce,
  slideTaskRows, taskDeleteAfterPage, taskDeleteFade, taskDeleteGap, taskDeleteSlide,
} from './board-motion.js';
import {
  animateTurnedPage, captureConvertingCard, conversionTiming, morphConvertedCard, turnedPagePlaces,
} from './conversion-motion.js';
import { showReminderPicker } from './reminder-picker.js';
import { choosingImages, pickImages } from './image-views.js';
import { findTaskIn } from './board-store.js';

const TASK_ADDED_DURATION = 420;
const TASK_SAVED_DURATION = 1400;
const CASCADE_STEP = 70;
const CASCADE_MAX = 400;

export function createTaskAndNoteOps(deps) {
  const {
    doc = document, win = window, app, taskScreen, noteScreen, isAndroid, android, narrow,
    store, undoHistory, images, toasts, selection, overlayHistory,
    dispatch, undo, showActionError, showMoreCompleted, settleCompleted, revealTask,
    closeMenu, taskMenuCard, canTurnItems, getDragController,
    getSync, getRemindersBridge, getConfirmAction, getTakeSharedLists,
    behindOtherTab, takeOtherTabWorkspace, renderApp, refreshStatus, selectCategory, showList,
    addTaskSelector, taskOpenSelector, visibleListId, dragFeedback, announce, pulse,
  } = deps;

  let settleTaskStatus = null;
  let pendingConversion = null;
  const clearedListEnds = new WeakMap();

  const taskPulses = createActivePulseTracker({
    findCard: id => app.querySelector(`[data-task="${CSS.escape(id)}"]`),
    isApplied: card => card.classList.contains('task-added'),
    apply(card, _id, { saved }, elapsed, clear) {
      const settle = saved ? ['task-saved-settle', 'task-saved-block-settle'] : ['task-added-settle', 'task-added-block-settle'];
      card.classList.add('task-added');
      card.classList.toggle('task-saved', saved);
      const highlight = card.querySelector(':scope > .task-highlight');
      const check = card.querySelector('.task-check > span');
      if (elapsed > 0) {
        if (highlight) highlight.style.animationDelay = `-${elapsed}ms`;
        if (check) check.style.animationDelay = saved ? `calc(var(--duration-quick) - ${elapsed}ms)` : `-${elapsed}ms`;
      }
      card.addEventListener('animationend', function done(event) {
        if (!settle.includes(event.animationName)) return;
        card.classList.remove('task-added', 'task-saved');
        if (highlight) highlight.style.animationDelay = '';
        if (check) check.style.animationDelay = '';
        clear();
        card.removeEventListener('animationend', done);
      });
    },
  });

  const markAddedTasks = (ids, { saved = false } = {}) =>
    taskPulses.mark(ids, { saved, duration: saved ? TASK_SAVED_DURATION : TASK_ADDED_DURATION });
  const restoreAddedTaskPulses = () => taskPulses.restore();

  function refreshSortedTaskCards(listId) {
    const list = store.current()?.lists.find(item => item.id === listId);
    if (!isSortedList(list)) return;
    const element = app.querySelector(`[data-list="${CSS.escape(listId)}"]`);
    if (!element) return;
    const groups = sortedTaskGroups(list.tasks, sortOrderOf(list));
    for (const [selector, tasks] of [['.task-list', groups.active], ['.completed-task-list', groups.completed]]) {
      const container = element.querySelector(selector);
      if (!container) continue;
      for (const task of tasks) {
        const card = container.querySelector(`[data-task="${CSS.escape(task.id)}"]`);
        if (card) container.append(card);
      }
      if (selector === '.task-list') syncListCards(container);
    }
  }

  // ---- Task moves & batch task drops ----

  function placeChildCards(listId, { active, completed, parents }, children, preview = false) {
    const listElement = app.querySelector(`[data-list="${CSS.escape(listId)}"]`);
    if (!listElement) return;
    const cards = new Map([...listElement.querySelectorAll('[data-task]')].map(card => [card.dataset.task, card]));
    for (const [selector, orderedTasks] of [['.task-list', active], ['.completed-task-list', completed]]) {
      const group = listElement.querySelector(selector);
      if (!group) continue;
      let next = null;
      for (let index = orderedTasks.length - 1; index >= 0; index--) {
        const task = orderedTasks[index];
        const child = children.get(task.id);
        if (child) {
          child.dataset.listId = listId;
          const checkbox = child.querySelector('[data-action="task.toggle"]');
          if (!preview && checkbox && checkbox.checked !== task.done) {
            checkbox.checked = task.done;
            child.classList.toggle('completed', task.done);
            checkbox.setAttribute('aria-label', taskToggleLabel(task));
          }
          if (preview) {
            const parentId = parents.get(task.id);
            if (parentId) child.dataset.parentTask = parentId;
            else delete child.dataset.parentTask;
          }
          if (child.parentElement !== (next?.parentElement ?? group) || child.nextElementSibling !== next) {
            insertBeforeItem(group, child, next);
          }
        }
        next = child ?? cards.get(task.id);
      }
      if (selector === '.task-list') syncListCards(group);
    }
  }

  function afterCompletedChildren(rest, index, after, parents, done) {
    if (!after || done) return index;
    const root = parents.get(after.id) ?? after.id;
    while (rest[index]?.done && rest[index].parentId === root) index += 1;
    return index;
  }

  function taskDrop(taskId, listId, toListId, index, done, parentId) {
    const lists = store.current()?.lists ?? [];
    const destination = lists.find(list => list.id === toListId);
    const source = lists.find(list => list.id === listId);
    const task = source?.tasks.find(entry => entry.id === taskId);
    if (!destination || !task || isSortedList(source) || isSortedList(destination)) return null;
    const childIds = new Set(taskChildren(source.tasks, taskId).map(child => child.id));
    const changesStatus = task.done !== done;
    const shown = sortedTaskGroups(destination.tasks, sortOrderOf(destination));
    const destinationGroup = (done ? completedTasks(destination.tasks) : shown.active).filter(peer => !childIds.has(peer.id));
    if (!changesStatus && (task.parentId ?? null) === parentId && source === destination && destinationGroup.indexOf(task) === index) return null;

    const rest = destination.tasks.filter(peer => peer !== task && !childIds.has(peer.id));
    const peers = destinationGroup.filter(peer => peer !== task);
    const before = peers[index], after = peers[index - 1];
    const savedIndex = before ? rest.indexOf(before)
      : after ? afterCompletedChildren(rest, rest.indexOf(after) + 1, after, shown.parents, done) : rest.length;
    const action = {
      type: 'task.move', taskId, listId, toListId, index: savedIndex, done, parentId,
      completedIndex: done ? index : undefined, withSubtasks: childIds.size > 0,
    };
    return { source, destination, task, action, changesStatus, peers, childIds };
  }

  function previewTaskChildren(taskId, listId, toListId, index, done, children) {
    const drop = taskDrop(taskId, listId, toListId, index, done, null);
    if (!drop) return false;
    const preview = previewTaskGroupMove(drop.source, drop.destination, drop.action);
    placeChildCards(preview.id, groupTasks(preview.tasks), children, true);
    return true;
  }

  function moveTask(taskId, listId, toListId, index, done, parentId, batch = []) {
    if (store.current()?.lists.some(list => (list.id === listId || list.id === toListId) && isSortedList(list))) {
      announce('Choose My order to move tasks.');
      pulse('reject');
      return false;
    }
    const drop = taskDrop(taskId, listId, toListId, index, done, parentId);
    if (!drop) return batch.length > 0;
    const { destination, task, action, changesStatus, peers, childIds } = drop;
    if (isNote(task) && (done || parentId)) return false;
    const parent = peers.find(peer => peer.id === parentId);
    const message = changesStatus ? (done ? t.taskCompleted : t.taskReopened)
      : parent ? `Child task of ${parent.title}.` : p.taskPosition(destination.name, index, peers.length + 1);
    const pendingBatch = selection.getPendingTaskBatch();
    const run = () => dispatch(action, { render: false, message });
    const moved = pendingBatch?.primaryId === taskId ? undoHistory.batch('Move items', run) : run();
    if (!moved) return false;
    if (pendingBatch?.primaryId === taskId) pendingBatch.historyToken = undoHistory.lastToken();
    if (isNote(task)) {
      delete app.querySelector(`[data-task="${CSS.escape(taskId)}"]`)?.dataset.parentTask;
      return true;
    }
    for (const list of store.current().lists) {
      if (list.id !== listId && list.id !== toListId) continue;
      const groups = groupTasks(list.tasks);
      if (list.id === toListId && childIds.size) {
        const children = new Map([...childIds].map(id => [id, app.querySelector(`[data-task="${CSS.escape(id)}"]`)]));
        placeChildCards(list.id, groups, children);
      }
      for (const card of app.querySelectorAll(`[data-list="${CSS.escape(list.id)}"] [data-task]`)) {
        const cardParent = groups.parents.get(card.dataset.task);
        if (cardParent) card.dataset.parentTask = cardParent;
        else delete card.dataset.parentTask;
        card.setAttribute('aria-describedby', cardParent ? 'task-move-help task-child-help' : 'task-move-help');
      }
      if (childIds.size) settleCompleted(list);
    }
    if (!changesStatus) return true;
    const card = app.querySelector(`[data-task="${CSS.escape(taskId)}"]`);
    if (card) {
      card.classList.toggle('completed', done);
      const toggle = card.querySelector('[data-action="task.toggle"]');
      if (toggle) toggle.checked = done;
      updateTaskLabels(card, { ...task, done });
    }
    return true;
  }

  function taskOrigin(category, list, task) {
    const done = Boolean(task.done);
    return {
      taskId: task.id, categoryId: category.id, listId: list.id, index: list.tasks.indexOf(task), done,
      parentId: task.parentId ?? null, completedIndex: done ? completedTasks(list.tasks).indexOf(task) : undefined,
      withSubtasks: taskChildren(list.tasks, task.id).length > 0,
    };
  }

  function placeTaskBeside(taskId, anchorId, before, fromCategory = store.current(), record = null) {
    const target = store.current();
    const from = findTaskIn(fromCategory, taskId), to = findTaskIn(target, anchorId);
    if (!from || !to || from.task === to.task) return null;
    const { list: source, task } = from, { list: destination } = to;
    const childIds = new Set(taskChildren(source.tasks, taskId).map(child => child.id));
    const { parents } = groupTasks(destination.tasks);
    let anchor = to.task;
    if ((childIds.size || isNote(task)) && parents.has(anchor.id)) {
      anchor = destination.tasks.find(peer => peer.id === parents.get(anchor.id)) ?? anchor;
    }
    if (isNote(task) && anchor.done) {
      anchor = destination.tasks.filter(peer => !peer.done && peer !== task && !parents.has(peer.id)).at(-1);
      if (!anchor) {
        const crossing = fromCategory.id !== target.id;
        const origin = record && taskOrigin(fromCategory, source, task);
        if (!dispatch({
          type: 'task.move', taskId, listId: source.id, toListId: destination.id, index: 0, done: false, parentId: null, withSubtasks: false,
          ...(crossing && { categoryId: fromCategory.id, toCategoryId: target.id }),
        }, { render: false })) return null;
        record?.push(origin);
        return [source.id, destination.id];
      }
      before = false;
    }
    const done = anchor.done;
    const group = (done ? completedTasks(destination.tasks) : destination.tasks.filter(peer => !peer.done))
      .filter(peer => peer !== task && !childIds.has(peer.id));
    let at = group.indexOf(anchor);
    if (at < 0) return null;
    if (!before) {
      at += 1;
      while (group[at] && parents.get(group[at].id) === anchor.id) at += 1;
    }
    const parentId = childIds.size || isNote(task) ? null : parents.get(anchor.id) ?? null;
    const rest = destination.tasks.filter(peer => peer !== task && !childIds.has(peer.id));
    const next = group[at], previous = group[at - 1];
    const index = next ? rest.indexOf(next)
      : previous ? afterCompletedChildren(rest, rest.indexOf(previous) + 1, previous, parents, done) : rest.length;
    const crossing = fromCategory.id !== target.id;
    const origin = record && taskOrigin(fromCategory, source, task);
    if (!dispatch({
      type: 'task.move', taskId, listId: source.id, toListId: destination.id, index, done, parentId,
      completedIndex: done ? at : undefined, withSubtasks: childIds.size > 0,
      ...(crossing && { categoryId: fromCategory.id, toCategoryId: target.id }),
    }, { render: false })) return null;
    record?.push(origin);
    return [source.id, destination.id];
  }

  function placeTaskBatch(primaryId, record = null) {
    const batch = selection.takePendingTaskBatch();
    if (!batch || batch.primaryId !== primaryId) return [];
    const index = batch.order.indexOf(primaryId);
    const touched = new Set();
    let anchor = primaryId, moved = 0;
    const place = (taskId, anchorId, before) => {
      const fromCategory = store.state.categories.find(cat => cat.id === batch.categoryId);
      const lists = placeTaskBeside(taskId, anchorId, before, findTaskIn(fromCategory, taskId) ? fromCategory : store.current(), record);
      if (!lists) return false;
      lists.forEach(id => touched.add(id));
      moved += 1;
      return true;
    };
    for (const taskId of batch.order.slice(index + 1)) if (place(taskId, anchor, false)) anchor = taskId;
    for (const taskId of batch.order.slice(0, index)) place(taskId, primaryId, true);
    if (moved) announce(`${moved + 1} tasks moved.`);
    return [...touched];
  }

  function dropTaskBatch(primaryId) {
    const token = selection.getPendingTaskBatch()?.historyToken ?? null;
    const lists = undoHistory.extendLastBatch(token, 'Move items', () => placeTaskBatch(primaryId));
    if (!lists.length) return;
    const onBoard = new Set(store.current()?.lists.map(list => list.id));
    const listIds = lists.filter(id => onBoard.has(id));
    slideTaskRows(app, listIds, () => renderApp(null, { listIds }));
  }

  function carryTaskToCategory(categoryId, carried) {
    carried.categoryId ??= store.state.selectedId;
    let resumed = false;
    selectCategory(categoryId, () => { resumed = getDragController()?.resumeTask(carried) ?? false; });
    if (resumed) blinkCategory(categoryId);
    return resumed;
  }

  function dropTaskFromCategory(carried, toListId, index, done, parentId) {
    const source = store.state.categories.find(cat => cat.id === carried.categoryId);
    const sourceList = source?.lists.find(list => list.id === carried.listId);
    const task = sourceList?.tasks.find(entry => entry.id === carried.taskId);
    const target = store.current();
    const destination = target?.lists.find(list => list.id === toListId);
    if (!task || !destination || source === target) return null;
    if (isSortedList(destination)) { announce('Choose My order to move tasks.'); pulse('reject'); return null; }
    if (isNote(task) && (done || parentId)) return null;
    const childIds = new Set(taskChildren(sourceList.tasks, task.id).map(child => child.id));
    const peers = done ? completedTasks(destination.tasks) : sortedTaskGroups(destination.tasks, sortOrderOf(destination)).active;
    const before = peers[index], after = peers[index - 1];
    const savedIndex = before ? destination.tasks.indexOf(before) : after ? destination.tasks.indexOf(after) + 1 : destination.tasks.length;
    const action = {
      type: 'task.move', categoryId: source.id, listId: sourceList.id, taskId: task.id, toCategoryId: target.id, toListId,
      index: savedIndex, done, parentId, completedIndex: done ? index : undefined, withSubtasks: childIds.size > 0,
    };
    const moves = [taskOrigin(source, sourceList, task)];
    const banner = { message: '', undoAction: 'task.undo-move', taskMoves: moves, wrap: true };
    let batchLists = [];
    const moved = undoHistory.batch('Move items', () => {
      if (!dispatch(action)) return false;
      if (carried.batch?.length) batchLists = placeTaskBatch(task.id, moves).filter(id => target.lists.some(list => list.id === id));
      return true;
    });
    if (!moved) return null;
    banner.historyToken = undoHistory.lastToken();
    if (batchLists.length) slideTaskRows(app, batchLists, () => renderApp(null, { listIds: batchLists }));
    const message = moves.length > 1 ? `${moves.length} tasks moved to “${target.name}”.` : p.taskMovedToCategory(destination.name, target.name);
    banner.message = message;
    toasts.stage(banner);
    toasts.reveal(banner);
    announce(`${message} Undo is available.`);
    const list = app.querySelector(`#board [data-list="${CSS.escape(toListId)}"]`);
    const cards = list ? [...list.querySelectorAll('[data-task]')] : [];
    const element = cards.find(card => card.dataset.task === task.id);
    return element ? { element, children: cards.filter(card => childIds.has(card.dataset.task)) } : null;
  }

  function moveTaskToList(taskId, toCategoryId, toListId) {
    const from = store.locateTask(taskId);
    const target = store.state.categories.find(cat => cat.id === toCategoryId);
    const destination = target?.lists.find(list => list.id === toListId);
    if (!from || !destination || destination === from.list) return;
    const crossing = target !== from.category;
    const origin = taskOrigin(from.category, from.list, from.task);
    const message = isNote(from.task)
      ? (crossing ? p.noteMovedToCategory(destination.name, target.name) : p.noteMoved(destination.name))
      : crossing ? p.taskMovedToCategory(destination.name, target.name) : p.taskMoved(destination.name);
    const banner = { message, undoAction: 'task.undo-move', taskMoves: [origin], wrap: true };
    if (dispatch({
      type: 'task.move', categoryId: from.category.id, listId: from.list.id, taskId, toListId, index: 0, withSubtasks: true,
      ...(crossing && { toCategoryId }),
    }, { banner })) announce(`${message} Undo is available.`);
  }

  function moveTasksToList(taskIds, toCategoryId, toListId) {
    const target = store.state.categories.find(cat => cat.id === toCategoryId);
    const destination = target?.lists.find(list => list.id === toListId);
    if (!destination) return;
    const moves = [];
    let tried = 0, movedNotes = 0, refusal = null;
    const banner = { message: '', undoAction: 'task.undo-move', taskMoves: moves, wrap: true };
    undoHistory.batch('Move items', () => {
      for (const taskId of [...taskIds].reverse()) {
        const from = store.locateTask(taskId);
        if (!from) continue;
        const origin = taskOrigin(from.category, from.list, from.task);
        const note = isNote(from.task);
        const action = {
          type: 'task.move', categoryId: from.category.id, listId: from.list.id, taskId, toListId, index: 0, withSubtasks: true,
          ...(from.category !== target && { toCategoryId }),
        };
        tried++;
        if (dispatch(action, { render: false, refused: (error, before) => { refusal ??= { error, action, before }; } })) {
          moves.push(origin);
          if (note) movedNotes++;
        }
      }
    });
    if (moves.length) banner.historyToken = undoHistory.lastToken();
    selection.clearSelection();
    renderApp();
    if (!moves.length) {
      if (refusal?.error instanceof WorkspaceLimitError) showActionError(limitMessage(refusal.error, refusal.action, refusal.before));
      else if (refusal) showActionError(refusal.error.message);
      return;
    }
    const movedTasks = moves.length - movedNotes;
    const message = refusal
      ? partialMoveMessage(moves.length, tried, refusal.error instanceof WorkspaceLimitError ? refusal.error : null, destination.name)
      : target.id === store.state.selectedId ? p.tasksMoved(moves.length, destination.name, movedNotes, movedTasks)
      : p.tasksMovedToCategory(moves.length, destination.name, target.name, movedNotes, movedTasks);
    banner.message = message;
    toasts.stage(banner);
    toasts.reveal(banner);
    announce(`${message} Undo is available.`);
  }

  function undoTaskMove(banner) {
    const moves = banner?.taskMoves;
    if (!moves?.length) return;
    let restored = 0;
    undoHistory.withoutRecording(() => {
      for (const { taskId, categoryId, listId, ...origin } of [...moves].reverse()) {
        const from = store.locateTask(taskId);
        const home = store.state.categories.find(cat => cat.id === categoryId)?.lists.find(list => list.id === listId);
        if (!from || !home) continue;
        const { restore, ...slot } = origin;
        if (dispatch(restore ? { type: 'task.restore', categoryId, listId, ...restore } : {
          type: 'task.move', taskId, categoryId: from.category.id, listId: from.list.id, toCategoryId: categoryId, toListId: listId, ...slot,
        }, { render: false, dismissBanner: banner, recordHistory: false })) restored++;
      }
    });
    if (!restored) return showActionError('Those tasks are no longer where they were moved to.');
    undoHistory.reconcileToastUndo(banner.historyToken);
    const homeId = moves[0].categoryId;
    const reveal = () => {
      const card = app.querySelector(`#board [data-task="${CSS.escape(moves[0].taskId)}"]`);
      if (!card) return;
      showList(card.closest('[data-list]')?.dataset.list);
      card.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    };
    if (homeId !== store.state.selectedId) selectCategory(homeId, reveal);
    else { renderApp(); reveal(); }
    announce(restored > 1 ? `${restored} tasks moved back.` : 'Task moved back.');
    pulse('confirm');
    playSound('undo');
  }

  // ---- Task completion & cleared-list celebration ----

  function subtaskCascade(rows, childIds) {
    const opening = rows.filter(({ card, id }) => childIds.has(id) && !card.querySelector('[data-action="task.toggle"]').checked);
    const step = Math.min(CASCADE_STEP, CASCADE_MAX / Math.max(opening.length, 1));
    return opening.map((row, index) => ({ id: row.id, delay: Math.round((index + 1) * step) }));
  }

  function isListCleared(listId) {
    const list = store.current()?.lists.find(item => item.id === listId);
    return Boolean(list?.tasks.length) && !list.tasks.some(item => !item.done);
  }

  const celebrateClearedList = listId => celebrateClearedListOnBoard(app, listId, clearedListEnds);

  function toggleTask(task, completed) {
    const { task: taskId, listId } = task.dataset;
    const group = task.closest('.task-list, .completed-task-list');
    const holding = completed && settleTaskStatus?.holds?.(listId, group) ? settleTaskStatus : null;
    if (!holding) settleTaskStatus?.();
    const list = store.current()?.lists.find(entry => entry.id === listId);
    const item = list?.tasks.find(entry => entry.id === taskId);
    if (!item) return;

    const reopenedParentId = completed ? undefined : list.tasks.find(entry => entry.id === item.parentId && entry.done)?.id;
    const childIds = new Set(taskChildren(list.tasks, taskId).map(child => child.id));
    const rowId = card => card.dataset.task ?? card.dataset.heldTask;
    const rowsOf = (cards, moves) => cards.flatMap((card, index) => moves(card) ? [{
      card, id: rowId(card), nextId: cards[index + 1] && rowId(cards[index + 1]),
    }] : []);
    const peers = [...group.querySelectorAll(':is([data-task],[data-held-task])')];
    const moving = card => card === task || childIds.has(card.dataset.task) || (reopenedParentId && card.dataset.task === reopenedParentId)
      || Boolean(holding && card.dataset.heldTask);
    const rows = rowsOf(peers, moving);
    const completedPeers = completed
      ? [...task.closest('[data-list]').querySelectorAll('.completed-task-list > :is([data-task],[data-held-task])')] : [];
    const relocating = rowsOf(completedPeers, card => Boolean(holding && card.dataset.heldTask));
    const animate = !reduce.matches && (completed || task.closest('.completed-section[open]'));
    const scrollTop = task.closest('.list-body').scrollTop;
    let focus = animate ? null : `[data-task="${CSS.escape(taskId)}"] input`;
    if (completed) {
      const index = peers.indexOf(task);
      const staysActive = card => !moving(card);
      const adjacent = peers.slice(index + 1).find(staysActive) || peers.slice(0, index).findLast(staysActive);
      focus = adjacent ? `[data-task="${CSS.escape(adjacent.dataset.task)}"] input`
        : animate && !list.tasks.some(entry => entry.done) ? addTaskSelector(listId) : `[data-list="${CSS.escape(listId)}"] .completed-toggle`;
    }

    const cascade = completed ? subtaskCascade(rows, childIds) : [];
    const delays = new Map(cascade.map(({ id, delay }) => [id, delay]));
    if (!dispatch({ type: 'task.toggle', listId, taskId }, { focus, message: completed ? t.taskCompleted : t.taskReopened })) {
      task.querySelector('input').checked = !completed;
      holding?.();
      return;
    }
    holding?.keep();
    if (completed) pulse('confirm');
    const cleared = completed && isListCleared(listId);
    if (!completed) playSound('reopen');
    else { playSound('complete'); for (const row of cascade) playSound('chime', row.delay); }
    const celebrateAt = Math.max(0, ...delays.values()) + CLEARED_PAUSE;
    if (cleared) playSound('clearedRun', celebrateAt);
    if (!animate) return;
    settleTaskStatus = animateTaskStatusTransition({
      doc, app, rows, listId, taskId, completed, scrollTop,
      delays, run: Boolean(holding), relocating, hold: cleared ? celebrateAt + CLEARED_LENGTH : 0,
      extendTaskMotion: until => store.extendTaskMotion(until),
      onClearSettle: s => { if (settleTaskStatus === s) settleTaskStatus = null; },
    });
    if (cleared) setTimeout(() => celebrateClearedList(listId), celebrateAt);
  }

  function toggleTasks(itemIds, completed) {
    settleTaskStatus?.();
    const { selectedId } = store.state;
    const targets = itemIds.map(id => {
      const found = store.locateTask(id);
      return found && found.category.id === selectedId && !isNote(found.task) && canTurnItems(found.list) ? found : null;
    }).filter(Boolean);
    const changing = targets.filter(({ task }) => Boolean(task.done) !== completed);
    if (!changing.length) return;
    const listIds = new Set();
    undoHistory.batch(completed ? 'Complete tasks' : 'Reopen tasks', () => {
      for (const { list, task } of changing) {
        const latest = store.findTask(list.id, task.id);
        if (!latest || isNote(latest) || Boolean(latest.done) === completed) continue;
        if (dispatch({ type: 'task.toggle', listId: list.id, taskId: task.id }, { render: false, message: '' })) {
          listIds.add(list.id);
        }
      }
    });
    if (!listIds.size) return;
    const changed = changing.filter(({ list, task }) => Boolean(store.findTask(list.id, task.id)?.done) === completed).length;
    const firstListId = [...listIds][0];
    const firstReopened = !completed ? changing.find(({ list, task }) => !store.findTask(list.id, task.id)?.done)?.task.id : null;
    const focus = firstReopened ? `[data-task="${CSS.escape(firstReopened)}"]`
      : firstListId ? `[data-list="${CSS.escape(firstListId)}"] .completed-toggle` : null;
    selection.clearSelection();
    renderApp(focus, { listIds: [...listIds] });
    announce(completed ? p.tasksCompleted(changed) : p.tasksReopened(changed));
    if (completed) pulse('confirm');
    playSound(completed ? 'complete' : 'reopen');
    if (completed) {
      const cleared = [...listIds].filter(listId => isListCleared(listId));
      if (cleared.length) {
        playSound('clearedRun', CLEARED_PAUSE);
        for (const listId of cleared) setTimeout(() => celebrateClearedList(listId), CLEARED_PAUSE);
      }
    }
  }

  // ---- Task <-> Note conversion ----

  const savedItems = (list, task) => ({
    index: list.tasks.indexOf(task),
    items: structuredClone([task, ...taskChildren(list.tasks, task.id)]),
  });

  function finishConversion() {
    const pending = pendingConversion;
    if (!pending) return;
    if (pending.banner) {
      toasts.stage(pending.banner);
      toasts.reveal(pending.banner);
      announce(`${pending.banner.message} Undo is available.`);
      pending.banner = null;
    }
    if (getDragController()?.isTracking()) return;
    pendingConversion = null;
    const card = id => app.querySelector(`#board [data-task="${CSS.escape(id)}"]`);
    const before = reduce.matches || pending.morph === false ? null : pending.taskIds.map(id => [id, captureConvertingCard(card(id))]);
    slideTaskRows(app, pending.listIds, () => renderApp(null, { listIds: pending.listIds }), conversionTiming);
    if (before) for (const [id, snapshot] of before) morphConvertedCard(card(id), snapshot);
  }

  const canTurnOnScreen = id => {
    const place = store.locateTask(id);
    return place?.category.id === store.state.selectedId && canTurnItems(place.list);
  };

  function openPageOf(id) {
    const { activeTaskScreen } = store;
    if (activeTaskScreen && !activeTaskScreen.isDraft && activeTaskScreen.taskId === id) return taskScreen;
    return store.activeNote && store.activeNoteId === id ? noteScreen : null;
  }

  const closePageForTurn = page => page === taskScreen
    ? Boolean(store.activeTaskScreen?.close('kind', { swap: true }))
    : Boolean(store.activeNote?.close({ swap: true }));

  function openTurnedPage(id, kind, places) {
    const card = app.querySelector(`#board [data-task="${CSS.escape(id)}"]`);
    if (!card) return null;
    const page = kind === 'note' ? noteScreen : taskScreen;
    if (!(kind === 'note' ? openNoteScreen({ card, swap: true }) : openTaskScreen(card, { swap: true }))) return null;
    return animateTurnedPage(page, places);
  }

  function turnItemKind(card, returnTo, { confirmed = false, before, after, quiet = false, morph = true } = {}) {
    const { listId, task: itemId } = card.dataset;
    const find = () => {
      const list = store.current()?.lists.find(each => each.id === listId);
      return { list, item: list?.tasks.find(each => each.id === itemId) };
    };
    let { list, item } = find();
    if (!item) return;
    const kind = isNote(item) ? 'task' : 'note';
    const subtasks = kind === 'note' ? taskChildren(list.tasks, item.id).length : 0;
    if (kind === 'note' && !confirmed && subtasks) {
      getConfirmAction()({
        id: 'turn-item-kind', title: t.turnIntoNoteTitle, body: p.removeCheckboxBody(subtasks),
        confirmLabel: t.turnIntoNote, danger: false, returnTo,
        onConfirm: () => turnItemKind(card, returnTo, { confirmed: true, before, after, quiet, morph }),
      });
      return;
    }
    if (before && !before()) return;
    ({ list, item } = find());
    if (!item) return;
    const name = itemName(item);
    const message = kind === 'note' ? p.checkboxRemoved(name) : p.checkboxAdded(name);
    const banner = quiet && !subtasks ? null : {
      message, undoAction: 'note.undo-convert', undoMessage: 'Put back.', wrap: true,
      restore: { categoryId: store.state.selectedId, listId, ...savedItems(list, item) },
    };
    if (!dispatch({ type: 'task.kind', listId, taskId: item.id, kind }, { render: false, message: '' })) return;
    if (banner) banner.historyToken = undoHistory.lastToken();
    pendingConversion = { taskIds: [item.id], listIds: [listId], banner, morph };
    finishConversion();
    if (!banner) announce(message);
    after?.(kind, banner);
  }

  function turnItemsKind(itemIds, kind, returnTo, { confirmed = false } = {}) {
    const { selectedId } = store.state;
    const targets = itemIds.map(id => {
      const found = store.locateTask(id);
      return found && found.category.id === selectedId && canTurnItems(found.list) ? found : null;
    }).filter(Boolean);
    const changing = targets.filter(({ task }) => kind === 'note' ? !isNote(task) : isNote(task));
    if (!changing.length) return;
    const turningIds = new Set(changing.map(({ task }) => task.id));
    const detached = kind === 'note'
      ? changing.flatMap(({ list, task }) =>
        taskChildren(list.tasks, task.id).filter(child => !turningIds.has(child.id)).map(child => ({ list, task: child }))) : [];
    if (kind === 'note' && !confirmed && detached.length) {
      getConfirmAction()({
        id: 'turn-items-kind', title: t.turnIntoNotesTitle, body: p.removeCheckboxesBody(detached.length),
        confirmLabel: t.turnIntoNotes, danger: false, returnTo,
        onConfirm: () => turnItemsKind(itemIds, kind, returnTo, { confirmed: true }),
      });
      return;
    }
    const restoresByList = new Map();
    for (const { list, task } of [...changing, ...detached]) {
      let entry = restoresByList.get(list.id);
      if (!entry) { entry = { list, items: new Map() }; restoresByList.set(list.id, entry); }
      entry.items.set(task.id, task);
    }
    const restores = [];
    for (const { list, items } of restoresByList.values()) {
      for (const item of [...items.values()].sort((a, b) => list.tasks.indexOf(a) - list.tasks.indexOf(b))) {
        restores.push({ categoryId: selectedId, listId: list.id, index: list.tasks.indexOf(item), items: [structuredClone(item)] });
      }
    }
    const changedIds = [], listIds = new Set();
    const banner = { message: '', undoAction: 'note.undo-convert', undoMessage: 'Put back.', wrap: true, restores };
    undoHistory.batch(kind === 'note' ? 'Convert to notes' : 'Convert to tasks', () => {
      for (const { list, task } of changing) {
        if (dispatch({ type: 'task.kind', listId: list.id, taskId: task.id, kind }, { render: false, message: '' })) {
          changedIds.push(task.id);
          listIds.add(list.id);
        }
      }
    });
    if (!changedIds.length) return;
    banner.historyToken = undoHistory.lastToken();
    banner.message = kind === 'note' ? p.checkboxesRemoved(changedIds.length) : p.checkboxesAdded(changedIds.length);
    pendingConversion = { taskIds: changedIds, listIds: [...listIds], banner };
    finishConversion();
  }

  function undoConversion(banner) {
    const restores = banner?.restores ?? (banner?.restore ? [banner.restore] : null);
    if (!restores?.length) return;
    const id = !banner.restores ? restores[0].items?.[0]?.id : null;
    const page = id ? openPageOf(id) : null;
    const places = page ? turnedPagePlaces(page, doc) : null;
    if (page && !closePageForTurn(page)) return;
    if (banner.restores) {
      let restored = 0;
      undoHistory.withoutRecording(() => {
        for (const restore of restores) {
          if (dispatch({ type: 'task.restore', ...restore }, { render: false, dismissBanner: banner, recordHistory: false })) restored++;
        }
      });
      if (!restored) return;
      undoHistory.reconcileToastUndo(banner.historyToken);
      renderApp();
      announce(banner.undoMessage ?? 'Put back.');
    } else {
      const restored = undoHistory.withoutRecording(() => dispatch(
        { type: 'task.restore', ...restores[0] },
        { dismissBanner: banner, message: banner.undoMessage ?? 'Moved back.', recordHistory: false },
      ));
      if (!restored) return;
      undoHistory.reconcileToastUndo(banner.historyToken);
    }
    if (page && places) openTurnedPage(id, page === taskScreen ? 'note' : 'task', places);
    pulse('confirm');
    playSound('undo');
  }

  function turnOpenItem(id) {
    const page = openPageOf(id);
    const card = app.querySelector(`#board [data-task="${CSS.escape(id)}"]`);
    if (!page || !card) return;
    let places = null;
    turnItemKind(card, page.querySelector('.checkbox-tool') ?? card, {
      quiet: true,
      before() { places = turnedPagePlaces(page, doc); return closePageForTurn(page); },
      after(kind, banner) {
        const opened = openTurnedPage(id, kind, places);
        if (!opened || !banner) return;
        banner.host = opened;
        toasts.render();
      },
    });
  }

  function turnCardWhenShown(taskId, newSubtasks = [], { morph = true } = {}) {
    const card = app.querySelector(`[data-task="${CSS.escape(taskId)}"]`);
    if (!card) return;
    const { listId } = card.dataset;
    turnItemKind(card, card.querySelector(taskOpenSelector()) ?? card, {
      quiet: true, morph,
      after(kind) {
        if (kind !== 'task' || !newSubtasks.length) return;
        const task = store.current()?.lists.find(list => list.id === listId)?.tasks.find(item => item.id === taskId);
        if (!task) return;
        if (dispatch({
          type: 'task.edit', categoryId: store.state.selectedId, listId, taskId,
          title: task.title, details: task.details, subtasks: newSubtasks, subtaskParentId: taskId,
        }, { render: false, message: newSubtasks.length > 1 ? t.subtasksAdded : t.subtaskAdded })) {
          renderApp(null, { listIds: [listId] });
        }
      },
    });
  }

  // ---- Task & Note page screens ----

  const afterCardPage = then => {
    void cardPageSettled().then(() => (reduce.matches ? then() : setTimeout(then, taskDeleteAfterPage)));
  };

  function moveScreenItem({ categoryId, listId, itemId, destination, withSubtasks = false }) {
    const { state } = store;
    const item = state.categories.find(cat => cat.id === categoryId)?.lists.find(l => l.id === listId)
      ?.tasks.find(task => task.id === itemId);
    const target = state.categories.find(cat => cat.lists.some(other => other.id === destination.id));
    if (!item || !target) return null;
    const elsewhere = target.id !== categoryId;
    const message = withSubtasks
      ? (elsewhere ? p.taskMovedToCategory(destination.name, target.name) : p.taskMoved(destination.name))
      : (elsewhere ? p.noteMovedToCategory(destination.name, target.name) : p.noteMoved(destination.name));
    if (!dispatch({
      type: 'task.move', categoryId, listId, taskId: itemId, toListId: destination.id, index: 0,
      ...(withSubtasks && { withSubtasks: true }), ...(elsewhere && { toCategoryId: target.id }),
    }, { render: false, message })) return null;
    return { target, elsewhere, message };
  }

  function openTaskScreen(card, { addButton, prefill, onClosed, fromHistory = false, swap = false } = {}) {
    if ((!card && !addButton && !prefill) || taskScreen.open || store.activeTaskScreen) return false;
    store.activeInlineEdit?.();
    closeMenu(false);
    const reminders = getRemindersBridge(), category = store.current();
    const requestedListId = addButton?.dataset.id ?? card?.dataset.listId ?? prefill?.listId
      ?? visibleListId() ?? store.activeLists.get(category?.id);
    const isNew = Boolean(addButton || prefill);
    let list = category?.lists.find(entry => entry.id === requestedListId) ?? (prefill ? category?.lists[0] : undefined);
    let pendingList = null;
    if (card && isNote(list?.tasks.find(item => item.id === card.dataset.task))) return false;
    if (!list && prefill) list = pendingList = { id: uid(), name: t.defaultList, tasks: [] };
    if (!list) return false;
    const listId = list.id;
    const noteDraft = isNew && (prefill ? prefill.kind : reminders.lastKind(reminders.addKindKey(listId))) === 'note';
    const task = isNew ? { id: uid(), title: prefill?.title ?? '', details: prefill?.details ?? '' }
      : list.tasks.find(item => item.id === card.dataset.task);
    if (!task) return false;
    const taskId = task.id;
    let categoryId = category?.id ?? uid(), activeListId = listId, addedId = null, addedElsewhere = 0, addedNote = false;
    const keyboardRide = android && addButton ? new AbortController() : null;
    if (keyboardRide) android.overlayKeyboard(true);
    const createPendingList = () => {
      if (!pendingList) return true;
      if (!category && !dispatch({ type: 'category.add', id: categoryId, name: t.defaultCategory }, { render: false })) return false;
      if (!dispatch({ type: 'list.add', categoryId, id: pendingList.id, name: pendingList.name }, { render: false })) return false;
      pendingList = null;
      return true;
    };
    const screen = showTaskScreen({
      dialog: taskScreen, list, task, lists: category?.lists.length ? category.lists : [list], dismissOnBackdrop,
      listGroups: !pendingList ? store.destinationListGroups(categoryId, activeListId) : null,
      reminderHint: reminders.reminderHint(), onReminderSet: reminders.reminderSaved, note: noteDraft,
      defaultNoteForList: isNew && !prefill ? id => reminders.lastKind(reminders.addKindKey(id)) === 'note' : null,
      canTurn: () => canTurnOnScreen(taskId), turn: () => turnOpenItem(taskId), swap, library: images, addImages: prefill?.images,
      card: () => (categoryId === store.state.selectedId ? app.querySelector(`[data-task="${CSS.escape(taskId)}"]`) : null),
      place: () => positionFullScreenDialog(taskScreen),
      create: isNew && ((destination, fields) => {
        if (!createPendingList()) return false;
        const id = addedId ? uid() : taskId;
        categoryId = store.state.categories.find(cat => cat.lists.some(item => item.id === destination.id))?.id ?? categoryId;
        const asNote = fields.kind === 'note';
        const added = asNote ? { kind: 'note', title: fields.title, details: fields.details, images: fields.images, reminder: fields.reminder } : fields;
        addedNote = asNote;
        if (!dispatch({ type: 'task.add', categoryId, listId: destination.id, id, ...added },
          { render: false, message: asNote ? t.noteAdded : 'Task added.' })) return false;
        if (!prefill) reminders.rememberKind(reminders.addKindKey(destination.id), asNote ? 'note' : 'task');
        if (prefill && destination.sharedId) toasts.show({ message: p.addedToShared(destination.name), wrap: true, timed: true });
        pulse('confirm');
        playSound('add');
        addedId = id;
        addedElsewhere = categoryId === store.state.selectedId ? 0 : (destination.id === activeListId ? addedElsewhere : 0) + 1;
        activeListId = destination.id;
        return true;
      }),
      update: (action, message = 'Task updated.') => dispatch({ ...action, categoryId, listId: activeListId },
        action.type === 'task.reminder' ? reminders.reminderOptions(action.taskId, action.reminder, { render: false, host: taskScreen })
          : { render: false, message }),
      dragFeedback,
      reorderSubtask(subtaskId, beforeId) {
        const tasks = store.state.categories.find(cat => cat.id === categoryId)?.lists.find(item => item.id === activeListId)?.tasks ?? [];
        const subtask = tasks.find(item => item.id === subtaskId);
        if (!subtask?.parentId) return false;
        const rest = tasks.filter(item => item !== subtask);
        const siblings = rest.filter(item => item.parentId === subtask.parentId);
        const before = beforeId ? siblings.find(item => item.id === beforeId) : null;
        const anchor = before ?? siblings.at(-1) ?? rest.find(item => item.id === subtask.parentId);
        const index = before ? rest.indexOf(before) : rest.indexOf(anchor) + 1;
        return dispatch({
          type: 'task.move', categoryId, listId: activeListId, taskId: subtaskId, toListId: activeListId, index, parentId: subtask.parentId,
        }, { render: false, message: t.subtaskMoved });
      },
      move(destination) {
        const moved = moveScreenItem({ categoryId, listId: activeListId, itemId: taskId, destination, withSubtasks: true });
        if (!moved) return false;
        if (moved.elsewhere) categoryId = moved.target.id;
        activeListId = destination.id;
        return true;
      },
      restoreBoard(edited) {
        closeMenu(false, { animate: false });
        if (edited) renderApp();
        const restored = app.querySelector(`[data-task="${CSS.escape(addedId ?? taskId)}"]`);
        if (restored && isNew) revealTask(restored);
        return restored;
      },
      onClose({ restored, action, fromHistory: closedFromHistory }) {
        store.activeTaskScreen = null;
        toasts.render();
        if (keyboardRide) { keyboardRide.abort(); android.overlayKeyboard(false); }
        const { state } = store;
        const parentId = action === 'parent' ? task.parentId : null;
        const movedAway = !isNew && categoryId !== state.selectedId;
        const movedList = !movedAway ? null : state.categories.find(cat => cat.id === categoryId)?.lists.find(item => item.id === activeListId);
        const moved = movedList?.tasks.find(item => item.id === taskId);
        if (restored && activeListId !== listId) revealTask(restored);
        if (moved && action === 'delete') afterCardPage(() => {
          const banner = { message: p.deleted(moved.title), undoAction: 'undo', deletedId: taskId };
          if (dispatch({ type: 'task.delete', categoryId, listId: activeListId, taskId }, { message: banner.message, banner, focus: '.toast-undo' }) !== false) {
            pulse(); playSound('delete');
          }
        });
        else if (moved && action === 'toggle') {
          if (dispatch({ type: 'task.toggle', categoryId, listId: activeListId, taskId }, { message: moved.done ? t.taskReopened : t.taskCompleted })) {
            if (!moved.done) pulse('confirm');
            playSound(moved.done ? 'reopen' : 'complete');
          }
        } else if (action === 'delete') afterCardPage(() => deleteTask(restored));
        else if (action === 'kind') { /* The note's page takes this one's place. */ }
        else if (action === 'toggle' && restored) toggleTask(restored, !task.done);
        else if (parentId) { /* The parent opens below. */ }
        else if (isNew) {
          if (action === 'save' && restored && addedId) { revealTask(restored); markAddedTasks([addedId], { saved: true }); }
          (addButton?.isConnected ? addButton : app.querySelector(addTaskSelector(restored?.dataset.listId ?? listId)))?.focus({ preventScroll: true });
        } else restored?.querySelector(taskOpenSelector())?.focus({ preventScroll: true });
        if (!android && !overlayHistory.isHistoryBackPending()) {
          if (action === 'kind' && win.history.state?.noticasTask === taskId) {
            const { noticasTask: _turned, ...entry } = win.history.state;
            win.history.replaceState({ ...entry, noticasOverlay: true }, '');
            overlayHistory.releaseOverlayHistory();
          } else if (!closedFromHistory && win.history.state?.noticasTask === taskId) overlayHistory.backFromScreen();
          else overlayHistory.restoreTaskScreen();
        }
        if (parentId) {
          const parentCard = app.querySelector(`[data-task="${CSS.escape(parentId)}"]`);
          if (parentCard) { revealTask(parentCard); openTaskScreen(parentCard); }
        }
        getSync()?.wake();
        const latestState = store.state;
        const addedTo = addedId && latestState.categories.flatMap(cat => cat.lists).find(entry => entry.id === activeListId);
        const addedCategory = addedElsewhere && latestState.categories.find(cat => cat.id === categoryId);
        if (addedTo && addedCategory && categoryId !== latestState.selectedId) {
          const message = (addedNote ? p.noteAddedToCategory : p.taskAddedToCategory)(addedElsewhere, addedTo.name, addedCategory.name);
          toasts.show({ message, timed: true, wrap: true });
          announce(message);
        } else if (moved && action !== 'delete') {
          const movedCat = latestState.categories.find(cat => cat.id === categoryId);
          if (movedCat) toasts.show({ message: p.taskMovedToCategory(movedList.name, movedCat.name), timed: true, wrap: true });
        }
        onClosed?.(addedTo ? { listId: addedTo.id, listName: addedTo.name, kind: addedNote ? 'note' : 'task' } : null);
      },
    });
    store.activeTaskScreen = { ...screen, taskId, trackHistoryAfterBack: overlayHistory.isHistoryBackPending() && !fromHistory };
    if (keyboardRide) {
      rideKeyboard(taskScreen, taskScreen.querySelector('.task-screen-surface'), {
        signal: keyboardRide.signal,
        onLift: () => positionFullScreenDialog(taskScreen),
        onDismiss: () => { if (!choosingImages()) store.activeTaskScreen?.back(); },
      });
    }
    positionFullScreenDialog(taskScreen);
    if (!android && !fromHistory && !overlayHistory.isHistoryBackPending()) overlayHistory.trackTaskHistory(taskId);
    refreshStatus();
    return true;
  }

  const openNote = options => (!isAndroid && !narrow.matches ? editNoteInline(options) : openNoteScreen(options));

  function openNoteScreen({ card, listId: newListId, swap = false }) {
    if (store.activeNote || taskScreen.open) return false;
    store.activeInlineEdit?.();
    if (store.activeInlineEdit) return false;
    closeMenu(false);
    const reminders = getRemindersBridge();
    let categoryId = store.state.selectedId, listId = card?.dataset.listId ?? newListId;
    const list = store.current()?.lists.find(item => item.id === listId);
    const existing = card ? list?.tasks.find(item => item.id === card.dataset.task) : null;
    if (!list || (card && !existing)) return false;
    const id = existing?.id ?? uid(), homeListId = listId;
    let movedNotice = '';
    store.activeNoteId = existing?.id ?? null;
    store.activeNote = showNoteScreen({
      listId,
      listGroups: () => store.destinationListGroups(categoryId, listId).map(({ id: groupId, name, lists }) => ({ id: groupId, name, lists })),
      move(destination) {
        const moved = moveScreenItem({ categoryId, listId, itemId: id, destination });
        if (!moved) return false;
        movedNotice = moved.elsewhere ? moved.message : '';
        categoryId = moved.target.id;
        listId = destination.id;
        return true;
      },
      dialog: noteScreen, categoryName: store.current()?.name, listName: list.name, note: existing ?? { title: '', details: '' }, isNew: !existing,
      focusText: !existing || !(isAndroid || narrow.matches), library: images,
      place: () => positionFullScreenDialog(noteScreen),
      card: () => (categoryId === store.state.selectedId ? app.querySelector(`[data-task="${CSS.escape(id)}"]`) : null),
      save: (fields, { create }) => dispatch(create ? { type: 'task.add', kind: 'note', categoryId, listId, id, ...fields }
        : { type: 'task.edit', categoryId, listId, taskId: id, ...fields }, { render: false, message: create ? t.noteAdded : t.noteSaved }),
      saveImages: next => dispatch({ type: 'task.images', categoryId, listId, taskId: id, images: next }, { render: false, message: t.noteSaved }),
      saveReminder: reminder => dispatch({ type: 'task.reminder', categoryId, listId, taskId: id, reminder },
        reminders.reminderOptions(id, reminder, { render: false, host: noteScreen })),
      pickReminder: ({ save, ...options }) => showReminderPicker({
        ...options, hint: reminders.reminderHint(),
        repeats: !store.state.categories.find(cat => cat.id === categoryId)?.lists.find(item => item.id === listId)?.sharedId,
        save(next) { if (!save(next)) return false; reminders.reminderSaved(next); return true; },
      }),
      canTurn: () => canTurnOnScreen(id), turn: () => turnOpenItem(id), swap,
      closing({ saved, remove }) { if (saved && !remove && !existing) { pulse('confirm'); playSound('add'); } },
      onClose({ saved, edited, remove, swap: swapping }) {
        store.activeNote = null;
        store.activeNoteId = null;
        const { selectedId } = store.state;
        const moved = listId !== homeListId;
        if (moved) renderApp();
        else if (edited && categoryId === selectedId) renderApp(null, { listIds: [listId] });
        const restored = categoryId === selectedId ? app.querySelector(`[data-task="${CSS.escape(id)}"]`) : null;
        if (moved && restored) revealTask(restored);
        if (movedNotice) toasts.show({ message: movedNotice, timed: true, wrap: true });
        if (remove) afterCardPage(() => deleteTask(restored));
        else if (restored && !existing) { revealTask(restored); markAddedTasks([id], { saved: true }); }
        else if (!saved && !existing) announce(t.noteDiscarded);
        const focus = remove || swapping ? null : restored?.querySelector('[data-action="note.open"]') ?? app.querySelector(addTaskSelector(listId));
        focus?.focus({ preventScroll: true });
        overlayHistory.releaseOverlayHistory();
        getSync()?.wake();
      },
    });
    overlayHistory.trackOverlayHistory();
    return true;
  }

  dismissOnBackdrop(noteScreen, () => store.activeNote?.close(), () => true);

  // ---- Task deletion ----

  function deleteTasks(taskIds) {
    const items = taskIds.map(id => store.locateTask(id)).filter(Boolean);
    if (!items.length) return;
    const notes = items.filter(({ task }) => isNote(task)).length;
    const message = p.itemsDeleted(items.length, notes, items.length - notes);
    const banner = { message, undoAction: 'undo', deletedIds: items.map(({ task }) => task.id) };
    const listIds = [...new Set(items.map(({ list }) => list.id))];
    const remove = () => {
      let removed = 0;
      slideTaskRows(app, listIds, () => {
        undoHistory.batch('Delete items', () => {
          for (const { list, task } of items) {
            if (dispatch({ type: 'task.delete', listId: list.id, taskId: task.id }, { render: false })) removed++;
          }
        });
        if (removed) banner.historyToken = undoHistory.lastToken();
        selection.clearSelection();
        renderApp();
      }, taskDeleteSlide);
      if (!removed) return;
      toasts.stage(banner);
      toasts.reveal(banner);
      announce(`${message} Undo is available.`);
      app.querySelector('.toast-undo')?.focus({ preventScroll: true });
    };
    pulse();
    playSound('delete');
    closeMenu(false);
    const cards = items.flatMap(({ list, task }) => [task, ...taskChildren(list.tasks, task.id)])
      .map(task => app.querySelector(`#board [data-task="${CSS.escape(task.id)}"]`))
      .filter(card => card?.getClientRects().length);
    if (reduce.matches || !cards.length) return remove();
    const fades = cards.map(card => {
      card.classList.add('task-deleting');
      card.inert = true;
      return card.animate({ opacity: [1, 0], translate: ['0 0', getComputedStyle(card).direction === 'rtl' ? '-28px 0' : '28px 0'] },
        { ...taskDeleteFade, fill: 'forwards' });
    });
    fades[0].finished.then(remove, remove);
  }

  function deleteTask(card) {
    if (!card) return;
    const { task: taskId, listId } = card.dataset;
    const list = store.current()?.lists.find(item => item.id === listId);
    const task = list?.tasks.find(item => item.id === taskId);
    if (!task) return;
    const banner = { message: p.deleted(itemName(task)), undoAction: 'undo', deletedId: taskId };
    const remove = () => dispatch({ type: 'task.delete', listId, taskId }, { message: banner.message, banner, focus: '.toast-undo' });
    if (reduce.matches || !card.isConnected || !card.getClientRects().length) {
      if (remove() !== false) { pulse(); playSound('delete'); }
      return;
    }
    if (card.classList.contains('task-deleting')) return;
    pulse();
    playSound('delete');
    if (card.classList.contains('task-menu-open')) card.classList.add('task-delete-held');
    closeMenu(false);
    const listElement = card.closest('.list');
    listElement.classList.add('layout-settling');
    const cards = [card, ...taskChildren(list.tasks, taskId)
      .map(child => listElement.querySelector(`[data-task="${CSS.escape(child.id)}"]`))
      .filter(element => element?.getClientRects().length)];
    const swipe = getComputedStyle(card).direction === 'rtl' ? '-28px 0' : '28px 0';
    const fades = cards.map(element => {
      element.classList.add('task-deleting');
      element.inert = true;
      return element.animate({ opacity: [1, 0], translate: ['0 0', swipe] }, { ...taskDeleteFade, fill: 'forwards' });
    });
    const restore = () => {
      listElement.classList.remove('layout-settling');
      for (const [index, element] of cards.entries()) {
        fades[index].cancel();
        element.inert = false;
        element.classList.remove('task-deleting', 'task-delete-held');
      }
    };
    fades[0].finished.then(() => setTimeout(() => {
      if (remove() === false) { if (card.isConnected) restore(); return; }
      const settled = app.querySelector(`[data-list="${CSS.escape(listId)}"]`);
      if (!settled) return;
      settled.classList.add('layout-settling');
      const slides = [...settled.querySelectorAll('[data-task],.completed-section-container')].flatMap(element => element.getAnimations());
      void Promise.allSettled(slides.map(animation => animation.finished))
        .then(() => settled.classList.remove('layout-settling'));
    }, taskDeleteGap), restore);
  }

  // ---- Inline editing, inline draft, and card images ----

  const { editTaskField, editNoteInline, editedTaskField, clearEditedField } = createInlineEditing({
    app, canTurn: canTurnItems, turnItem: (id, subs = [], opts) => turnCardWhenShown(id, subs, opts),
    state: () => store.state, activeEdit: () => store.activeInlineEdit, setActiveEdit: finish => { store.activeInlineEdit = finish; },
    dispatch, announce, closeMenu, narrow,
    reminderHint: () => getRemindersBridge().reminderHint(), reminderSaved: rem => getRemindersBridge().reminderSaved(rem),
    reminderOptions: (id, rem, opts) => getRemindersBridge().reminderOptions(id, rem, opts),
    refreshSortedTaskCards, imagesFull: task => (task?.images?.length ?? 0) >= MAX_IMAGES_PER_ITEM,
    pickImagesFor: async (card, btn) => addImagesTo(store.state.selectedId, card.dataset.listId, card.dataset.task, await pickImages(btn)),
    removeEditedCardImage: (...args) => removeEditedCardImage(...args), refreshCardImages: (...args) => refreshCardImages(...args),
    deleteTask, clampNotes: list => { const body = list?.querySelector?.('.list-body'); if (body) updateNoteClamps([body]); },
    revealTask, hasActiveOverlay: () => Boolean(store.activeNote || taskScreen.open),
    wakeSync: () => getSync()?.wake(), addTaskSelector,
  });

  const { addTask, getTaskDraftImages } = createInlineDraft({
    app, state: () => store.state, current: () => store.current(), images,
    activeEdit: () => store.activeInlineEdit, setActiveEdit: finish => { store.activeInlineEdit = finish; },
    dispatch, renderApp, announce, closeMenu,
    reminderHint: () => getRemindersBridge().reminderHint(), reminderSaved: rem => getRemindersBridge().reminderSaved(rem),
    refreshSortedTaskCards, markAddedTasks, revealTask, pulse, playSound,
    addKindKey: listId => getRemindersBridge().addKindKey(listId), lastKind: key => getRemindersBridge().lastKind(key),
    rememberKind: (key, kind) => getRemindersBridge().rememberKind(key, kind), addTaskSelector, taskOpenSelector,
  });

  const {
    refreshCardImages, restoreCardImage, addImagesTo, removeEditedCardImage, openCard, openCardImage, undoPictureMove,
  } = createCardImagesController({
    app, toasts, images, getState: () => store.state, getSync, getActiveInlineEdit: () => store.activeInlineEdit,
    getDragController, getNarrow: () => narrow, getTaskDraftImages,
    findTask: (listId, taskId) => store.findTask(listId, taskId), dispatch, renderApp, closeMenu, deleteTask,
    openNote, openTaskScreen, showActionError, behindOtherTab, takeOtherTabWorkspace,
    takeSharedLists: () => getTakeSharedLists()(), editTaskField, editedTaskField,
  });

  function handleAction(action, id, target, event, { pulseFab }) {
    const task = target.closest('[data-task]');
    const activeMenu = store.menu;
    const reminders = getRemindersBridge();
    switch (action) {
      case 'completed.more': showMoreCompleted(target); return true;
      case 'task.undo-move': undoTaskMove(toasts.forTarget(target)); return true;
      case 'task.add': {
        toasts.dismissUndo();
        playSound('addOpen');
        if (target.classList.contains('add-task-fab')) pulseFab(target);
        if (isAndroid || narrow.matches) openTaskScreen(null, { addButton: target });
        else if (id) addTask(id);
        if (target.classList.contains('task-add-button')) {
          const addButton = target.isConnected ? target : id ? app.querySelector(addTaskSelector(id)) : null;
          pulseElement(addButton?.querySelector('svg'));
        }
        return true;
      }
      case 'task.delete':
        if (activeMenu?.trigger.closest('#task-screen')) { closeMenu(); store.activeTaskScreen?.close('delete'); }
        else if (activeMenu?.trigger.closest('#note-screen')) { closeMenu(false); store.activeNote?.close({ remove: true }); }
        else if (activeMenu?.batch) deleteTasks(activeMenu.batch);
        else deleteTask(activeMenu?.trigger.closest('[data-task]'));
        return true;
      case 'task.move-to': {
        const card = activeMenu && taskMenuCard(activeMenu.trigger), batch = activeMenu?.batch;
        closeMenu();
        if (batch) moveTasksToList(batch, target.dataset.categoryId, id);
        else if (card?.isConnected) moveTaskToList(card.dataset.task, target.dataset.categoryId, id);
        return true;
      }
      case 'task.menu-reminder-done': {
        const card = activeMenu && taskMenuCard(activeMenu.trigger);
        closeMenu(true);
        if (card?.isConnected) reminders.finishNoteReminder(card);
        return true;
      }
      case 'image.open':
        if (task?.classList.contains('task-editing')) openCardImage(task, target.dataset.imageId, event);
        else openCard(task);
        return true;
      case 'task.open': openTaskScreen(task); return true;
      case 'note.open': openNote({ card: task, atTitle: event.detail > 0 && Boolean(target.closest('h3')) }); return true;
      case 'note.undo-convert': undoConversion(toasts.forTarget(target)); return true;
      case 'task.menu-toggle': {
        const batch = activeMenu?.batch;
        const ids = selection.selectedTaskIdsInOrder();
        closeMenu(false);
        if (batch) toggleTasks(ids.length ? ids : batch, target.dataset.done === 'true');
        return true;
      }
      case 'task.menu-kind': {
        const trigger = activeMenu?.trigger, batch = activeMenu?.batch, kind = target.dataset.kind;
        if (batch && kind) {
          const ids = selection.selectedTaskIdsInOrder();
          closeMenu(true);
          turnItemsKind(ids.length ? ids : batch, kind, trigger);
          return true;
        }
        const card = trigger && taskMenuCard(trigger);
        closeMenu(true);
        if (card?.isConnected) turnItemKind(card, trigger);
        return true;
      }
      case 'task.reminder': reminders.openReminderPicker(task, target); return true;
      case 'task.reminder-clear': reminders.clearReminder(task); return true;
      case 'task.undo-reminder': reminders.restoreReminder(toasts.forTarget(target)); return true;
      case 'task.inline': editTaskField(target); return true;
      case 'task.toggle': toggleTask(task, target.checked); return true;
      case 'undo': undo(toasts.forTarget(target)); return true;
      case 'image.undo-remove': restoreCardImage(toasts.forTarget(target)); return true;
      case 'image.undo-move': undoPictureMove(toasts.forTarget(target)); return true;
      default: return false;
    }
  }

  return {
    handleAction, settleTaskStatus: () => settleTaskStatus?.(), getArrivingDestinations: () => settleTaskStatus?.destinations,
    clearEditedField, markAddedTasks, restoreAddedTaskPulses,
    moveTask, previewTaskChildren, dropTaskBatch, carryTaskToCategory, dropTaskFromCategory, finishConversion,
    isListCleared, celebrateClearedList, moveTaskToList, moveTasksToList, undoTaskMove, toggleTask, toggleTasks,
    turnItemKind, turnItemsKind, undoConversion, openTaskScreen, openNote, deleteTask, deleteTasks,
    editTaskField, addTask, openCard, openCardImage, restoreCardImage, undoPictureMove,
  };
}
