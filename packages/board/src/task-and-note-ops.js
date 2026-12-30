// Task and note operations: drag/drop & batch moves, completion cascade & cleared-list celebration,
// task <-> note conversion & morphing, task/note deletion, inline editing/draft/image wiring,
// and opening #task-screen.
import {
  MAX_IMAGES_PER_ITEM, WorkspaceLimitError, completedTasks, groupTasks, isNote, isSortedList,
  itemName, previewTaskGroupMove, sortOrderOf, sortedTaskGroups, taskChildren, uid,
} from './core.js';
import { copy as t, phrases as p } from './text.js';
import { insertBeforeItem, syncListCards, taskToggleLabel } from './view.js';
import { limitMessage, partialMoveMessage } from './limit-messages.js';
import { showTaskScreen } from './task-screen.js';
import { cardPageSettled } from './card-page-motion.js';
import { confirmOver, dismissOnBackdrop, positionFullScreenDialog } from './dialogs.js';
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
  captureConvertingCard, conversionTiming, morphConvertedCard,
} from './conversion-motion.js';
import { choosingImages, pickImages } from './image-views.js';
import { findTaskIn } from './board-store.js';
import { find, findAll, part } from './dom.js';

const TASK_ADDED_DURATION = 420;
const TASK_SAVED_DURATION = 1400;
const CASCADE_STEP = 70;
const CASCADE_MAX = 400;

/**
 * @typedef {import('./core.js').ItemAction} ItemAction
 * @typedef {import('./board-store.js').Category} Category
 * @typedef {import('./board-store.js').List} List
 * @typedef {import('./board-store.js').Item} Item
 * @typedef {import('./board-store.js').LocatedItem} LocatedItem
 * @typedef {import('./toasts.js').Toast} Toast
 * @typedef {import('./toasts.js').TaskMoveBack} TaskMoveBack
 * @typedef {import('./toasts.js').ItemsRestore} ItemsRestore
 * @typedef {import('./task-drag.js').CarriedTask} CarriedTask
 * @typedef {import('./inline-edit.js').NewSubtask} NewSubtask
 * @typedef {import('./reminders-and-shares-bridge.js').ItemKind} ItemKind
 * @typedef {import('./reminders-and-shares-bridge.js').SharePrefill} SharePrefill
 * @typedef {import('./reminders-and-shares-bridge.js').FinishShare} FinishShare
 * @typedef {ReturnType<typeof import('./core.js').groupTasks>} TaskGroups
 * @typedef {Extract<ItemAction, { type: 'task.move' }>} TaskMove
 * @typedef {{ card: HTMLElement, id: string, nextId: string | undefined }} MovingRow A card changing sections, and the one that follows it.
 * @typedef {{ taskIds: string[], listIds: string[], banner: Toast | null, morph?: boolean }} PendingConversion
 *
 * @typedef {object} TurnOptions
 * @property {boolean} [confirmed]
 * @property {() => boolean} [before] Runs just before the change, and returns false to stop it.
 * @property {(kind: ItemKind, banner: Toast | null) => void} [after]
 * @property {boolean} [quiet] Shows no notice, unless subtasks changed too.
 * @property {boolean} [morph]
 *
 * @typedef {object} OpenScreenOptions
 * @property {HTMLElement} [addButton] The button that asked for a new item.
 * @property {SharePrefill} [prefill] What another app shared, for a new item.
 * @property {FinishShare} [onClosed]
 * @property {boolean} [fromHistory]
 *
 * @typedef {object} TaskAndNoteOpsDeps
 * @property {Document} [doc]
 * @property {Window} [win]
 * @property {HTMLElement} app
 * @property {HTMLDialogElement} taskScreen
 * @property {boolean} isAndroid
 * @property {Pick<import('./platform.js').AndroidPlatform, 'overlayKeyboard'> | null} android
 * @property {MediaQueryList} narrow
 * @property {import('./board-store.js').BoardStore} store
 * @property {ReturnType<typeof import('./undo-history.js').createUndoHistory>} undoHistory
 * @property {import('./image-library.js').ImageLibrary} images
 * @property {import('./toasts.js').Toasts} toasts
 * @property {ReturnType<typeof import('./board-selection.js').createBoardSelection>} selection
 * @property {ReturnType<typeof import('./overlay-history.js').createOverlayHistory>} overlayHistory
 * @property {import('./board-dispatch.js').Dispatch} dispatch
 * @property {(banner: Toast | null | undefined) => void} undo
 * @property {(message: string) => void} showActionError
 * @property {(button: HTMLElement) => void} showMoreCompleted
 * @property {(list: List) => void} settleCompleted
 * @property {(card: HTMLElement) => void} revealTask
 * @property {(restoreFocus?: boolean, options?: { animate?: boolean }) => void} closeMenu
 * @property {(trigger: Element) => HTMLElement | null} taskMenuCard The card whose menu a button opens.
 * @property {(list: List) => boolean} canTurnItems
 * @property {() => { isTracking: () => boolean, resumeTask: (carried: CarriedTask) => boolean } | null} getDragController
 * @property {() => import('./board-store.js').Sync | null} getSync
 * @property {() => import('./reminders-and-shares-bridge.js').RemindersAndSharesBridge} getRemindersBridge
 * @property {() => (options: import('./dialogs.js').ConfirmActionOptions) => void} getConfirmAction
 * @property {() => () => boolean} getTakeSharedLists
 * @property {() => boolean} behindOtherTab
 * @property {() => boolean} takeOtherTabWorkspace
 * @property {import('./board-store.js').RenderApp} renderApp
 * @property {() => void} refreshStatus
 * @property {import('./board-store.js').SelectCategory} selectCategory
 * @property {import('./board-store.js').ShowList} showList
 * @property {(listId: string) => string} addTaskSelector
 * @property {() => string} taskOpenSelector
 * @property {() => string | null | undefined} visibleListId
 * @property {import('./drag.js').DragFeedback} dragFeedback
 * @property {(text: string) => void} announce
 * @property {import('./board-store.js').Pulse} pulse
 */

/** The IDs every card on the board carries. @param {HTMLElement} card */
const idsOf = card => /** @type {{ task: string, listId: string }} */ (/** @type {unknown} */ (card.dataset));

/** @param {string} id */
const cardSelector = id => `[data-task="${CSS.escape(id)}"]`;

/** @param {TaskAndNoteOpsDeps} deps */
export function createTaskAndNoteOps(deps) {
  const {
    doc = document, win = window, app, taskScreen, isAndroid, android, narrow,
    store, undoHistory, images, toasts, selection, overlayHistory,
    dispatch, undo, showActionError, showMoreCompleted, settleCompleted, revealTask,
    closeMenu, taskMenuCard, canTurnItems, getDragController,
    getSync, getRemindersBridge, getConfirmAction, getTakeSharedLists,
    behindOtherTab, takeOtherTabWorkspace, renderApp, refreshStatus, selectCategory, showList,
    addTaskSelector, taskOpenSelector, visibleListId, dragFeedback, announce, pulse,
  } = deps;

  /** Finishes the last completion or reopening that is still moving. @type {ReturnType<typeof animateTaskStatusTransition>} */
  let settleTaskStatus = null;
  /** @type {PendingConversion | null} */
  let pendingConversion = null;
  /** @type {WeakMap<Element, AbortController>} */
  const clearedListEnds = new WeakMap();

  /** @type {ReturnType<typeof createActivePulseTracker<{ startedAt: number, duration: number, saved: boolean }>>} */
  const taskPulses = createActivePulseTracker({
    findCard: id => app.querySelector(cardSelector(id)),
    isApplied: card => card.classList.contains('task-added'),
    apply(card, _id, { saved }, elapsed, clear) {
      const settle = saved ? ['task-saved-settle', 'task-saved-block-settle'] : ['task-added-settle', 'task-added-block-settle'];
      card.classList.add('task-added');
      card.classList.toggle('task-saved', saved);
      const highlight = find(card, ':scope > .task-highlight');
      const check = find(card, '.task-check > span');
      if (elapsed > 0) {
        if (highlight) highlight.style.animationDelay = `-${elapsed}ms`;
        if (check) check.style.animationDelay = saved ? `calc(var(--duration-quick) - ${elapsed}ms)` : `-${elapsed}ms`;
      }
      card.addEventListener('animationend', function done(event) {
        if (!settle.includes(/** @type {AnimationEvent} */ (event).animationName)) return;
        card.classList.remove('task-added', 'task-saved');
        if (highlight) highlight.style.animationDelay = '';
        if (check) check.style.animationDelay = '';
        clear();
        card.removeEventListener('animationend', done);
      });
    },
  });

  /** @param {string[]} ids @param {{ saved?: boolean }} [options] */
  const markAddedTasks = (ids, { saved = false } = {}) =>
    taskPulses.mark(ids, { saved, duration: saved ? TASK_SAVED_DURATION : TASK_ADDED_DURATION });
  const restoreAddedTaskPulses = () => taskPulses.restore();

  /** @param {string} listId */
  function refreshSortedTaskCards(listId) {
    const list = store.current()?.lists.find(item => item.id === listId);
    if (!list || !isSortedList(list)) return;
    const element = app.querySelector(`[data-list="${CSS.escape(listId)}"]`);
    if (!element) return;
    const groups = sortedTaskGroups(list.tasks, sortOrderOf(list));
    for (const [selector, tasks] of /** @type {[string, Item[]][]} */ ([['.task-list', groups.active], ['.completed-task-list', groups.completed]])) {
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

  /**
   * Puts subtasks' cards where their list has them. In a preview they only stand there.
   * @param {string} listId @param {TaskGroups} groups @param {Map<string, HTMLElement | null>} children @param {boolean} [preview]
   */
  function placeChildCards(listId, { active, completed, parents }, children, preview = false) {
    const listElement = app.querySelector(`[data-list="${CSS.escape(listId)}"]`);
    if (!listElement) return;
    const cards = new Map([...findAll(listElement, '[data-task]')].map(card => [idsOf(card).task, card]));
    for (const [selector, orderedTasks] of /** @type {[string, Item[]][]} */ ([['.task-list', active], ['.completed-task-list', completed]])) {
      const group = listElement.querySelector(selector);
      if (!group) continue;
      /** @type {HTMLElement | null} */
      let next = null;
      for (let index = orderedTasks.length - 1; index >= 0; index--) {
        const task = orderedTasks[index];
        const child = children.get(task.id);
        if (child) {
          child.dataset.listId = listId;
          /** @type {HTMLInputElement | null} */
          const checkbox = find(child, '[data-action="task.toggle"]');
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
        next = child ?? cards.get(task.id) ?? null;
      }
      if (selector === '.task-list') syncListCards(group);
    }
  }

  /** @param {Item[]} rest @param {number} index @param {Item | undefined} after @param {Map<string, string>} parents @param {boolean} done */
  function afterCompletedChildren(rest, index, after, parents, done) {
    if (!after || done) return index;
    const root = parents.get(after.id) ?? after.id;
    while (rest[index]?.done && rest[index].parentId === root) index += 1;
    return index;
  }

  /** @param {string} taskId @param {string} listId @param {string} toListId @param {number} index @param {boolean} done @param {string | null} parentId */
  function taskDrop(taskId, listId, toListId, index, done, parentId) {
    const lists = store.current()?.lists ?? [];
    const destination = lists.find(list => list.id === toListId);
    const source = lists.find(list => list.id === listId);
    const task = source?.tasks.find(entry => entry.id === taskId);
    if (!source || !destination || !task || isSortedList(source) || isSortedList(destination)) return null;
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
    /** @type {TaskMove} */
    const action = {
      type: 'task.move', taskId, listId, toListId, index: savedIndex, done, parentId,
      completedIndex: done ? index : undefined, withSubtasks: childIds.size > 0,
    };
    return { source, destination, task, action, changesStatus, peers, childIds };
  }

  /**
   * @param {string} taskId @param {string} listId @param {string} toListId @param {number} index @param {boolean} done
   * @param {Map<string, HTMLElement>} children
   */
  function previewTaskChildren(taskId, listId, toListId, index, done, children) {
    const drop = taskDrop(taskId, listId, toListId, index, done, null);
    if (!drop) return false;
    const preview = previewTaskGroupMove(drop.source, drop.destination, drop.action);
    placeChildCards(preview.id, groupTasks(preview.tasks), children, true);
    return true;
  }

  /**
   * @param {string} taskId @param {string} listId @param {string} toListId @param {number} index @param {boolean} done
   * @param {string | null} parentId @param {string[]} [batch]
   */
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
    if (pendingBatch && pendingBatch.primaryId === taskId) pendingBatch.historyToken = undoHistory.lastToken();
    if (isNote(task)) {
      const card = find(app, cardSelector(taskId));
      if (card) delete card.dataset.parentTask;
      return true;
    }
    for (const list of store.current()?.lists ?? []) {
      if (list.id !== listId && list.id !== toListId) continue;
      const groups = groupTasks(list.tasks);
      if (list.id === toListId && childIds.size) {
        const children = new Map([...childIds].map(id => [id, find(app, cardSelector(id))]));
        placeChildCards(list.id, groups, children);
      }
      for (const card of findAll(app, `[data-list="${CSS.escape(list.id)}"] [data-task]`)) {
        const cardParent = groups.parents.get(idsOf(card).task);
        if (cardParent) card.dataset.parentTask = cardParent;
        else delete card.dataset.parentTask;
        card.setAttribute('aria-describedby', cardParent ? 'task-move-help task-child-help' : 'task-move-help');
      }
      if (childIds.size) settleCompleted(list);
    }
    if (!changesStatus) return true;
    const card = find(app, cardSelector(taskId));
    if (card) {
      card.classList.toggle('completed', done);
      /** @type {HTMLInputElement | null} */
      const toggle = find(card, '[data-action="task.toggle"]');
      if (toggle) toggle.checked = done;
      updateTaskLabels(card, { ...task, done });
    }
    return true;
  }

  /** @param {Category} category @param {List} list @param {Item} task @returns {TaskMoveBack} */
  function taskOrigin(category, list, task) {
    const done = Boolean(task.done);
    return {
      taskId: task.id, categoryId: category.id, listId: list.id, index: list.tasks.indexOf(task), done,
      parentId: task.parentId ?? null, completedIndex: done ? completedTasks(list.tasks).indexOf(task) : undefined,
      withSubtasks: taskChildren(list.tasks, task.id).length > 0,
    };
  }

  /**
   * Moves a task or note next to another. Returns the lists it touched, or null when it stayed.
   * @param {string} taskId @param {string} anchorId @param {boolean} before @param {Category | undefined} [fromCategory]
   * @param {TaskMoveBack[] | null} [record] Collects where each came from.
   */
  function placeTaskBeside(taskId, anchorId, before, fromCategory = store.current(), record = null) {
    const target = store.current();
    const from = findTaskIn(fromCategory, taskId), to = findTaskIn(target, anchorId);
    if (!fromCategory || !target || !from || !to || from.task === to.task) return null;
    const { list: source, task } = from, { list: destination } = to;
    const childIds = new Set(taskChildren(source.tasks, taskId).map(child => child.id));
    const { parents } = groupTasks(destination.tasks);
    let anchor = to.task;
    if ((childIds.size || isNote(task)) && parents.has(anchor.id)) {
      anchor = destination.tasks.find(peer => peer.id === parents.get(anchor.id)) ?? anchor;
    }
    if (isNote(task) && anchor.done) {
      const lastOpen = destination.tasks.filter(peer => !peer.done && peer !== task && !parents.has(peer.id)).at(-1);
      if (!lastOpen) {
        const crossing = fromCategory.id !== target.id;
        const origin = record && taskOrigin(fromCategory, source, task);
        if (!dispatch({
          type: 'task.move', taskId, listId: source.id, toListId: destination.id, index: 0, done: false, parentId: null, withSubtasks: false,
          ...(crossing && { categoryId: fromCategory.id, toCategoryId: target.id }),
        }, { render: false })) return null;
        if (origin) record?.push(origin);
        return [source.id, destination.id];
      }
      anchor = lastOpen;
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
    if (origin) record?.push(origin);
    return [source.id, destination.id];
  }

  /** @param {string} primaryId @param {TaskMoveBack[] | null} [record] @returns {string[]} */
  function placeTaskBatch(primaryId, record = null) {
    const batch = selection.takePendingTaskBatch();
    if (!batch || batch.primaryId !== primaryId) return [];
    const index = batch.order.indexOf(primaryId);
    /** @type {Set<string>} */
    const touched = new Set();
    const movedIds = [primaryId];
    let anchor = primaryId, moved = 0;
    /** @param {string} taskId @param {string} anchorId @param {boolean} before */
    const place = (taskId, anchorId, before) => {
      const fromCategory = store.state.categories.find(cat => cat.id === batch.categoryId);
      const lists = placeTaskBeside(taskId, anchorId, before, findTaskIn(fromCategory, taskId) ? fromCategory : store.current(), record);
      if (!lists) return false;
      lists.forEach(id => touched.add(id));
      movedIds.push(taskId);
      moved += 1;
      return true;
    };
    for (const taskId of batch.order.slice(index + 1)) if (place(taskId, anchor, false)) anchor = taskId;
    for (const taskId of batch.order.slice(0, index)) place(taskId, primaryId, true);
    if (moved) {
      const items = movedIds.flatMap(id => store.locateTask(id)?.task ?? []);
      const noun = items.length && items.every(isNote) ? 'notes' : items.length && items.every(item => !isNote(item)) ? 'tasks' : 'items';
      announce(`${moved + 1} ${noun} moved.`);
    }
    return [...touched];
  }

  /** @param {string} primaryId */
  function dropTaskBatch(primaryId) {
    const token = selection.getPendingTaskBatch()?.historyToken ?? null;
    const lists = undoHistory.extendLastBatch(token, 'Move items', () => placeTaskBatch(primaryId));
    if (!lists.length) return;
    const onBoard = new Set(store.current()?.lists.map(list => list.id));
    const listIds = lists.filter(id => onBoard.has(id));
    slideTaskRows(app, listIds, () => renderApp(null, { listIds }));
  }

  /** @param {string} categoryId @param {CarriedTask} carried */
  function carryTaskToCategory(categoryId, carried) {
    carried.categoryId ??= store.state.selectedId;
    let resumed = false;
    selectCategory(categoryId, () => { resumed = getDragController()?.resumeTask(carried) ?? false; });
    if (resumed) blinkCategory(categoryId);
    return resumed;
  }

  /** @param {CarriedTask} carried @param {string} toListId @param {number} index @param {boolean} done @param {string | null} parentId */
  function dropTaskFromCategory(carried, toListId, index, done, parentId) {
    const source = store.state.categories.find(cat => cat.id === carried.categoryId);
    const sourceList = source?.lists.find(list => list.id === carried.listId);
    const task = sourceList?.tasks.find(entry => entry.id === carried.taskId);
    const target = store.current();
    const destination = target?.lists.find(list => list.id === toListId);
    if (!source || !sourceList || !task || !target || !destination || source === target) return null;
    if (isSortedList(destination)) { announce('Choose My order to move tasks.'); pulse('reject'); return null; }
    if (isNote(task) && (done || parentId)) return null;
    const childIds = new Set(taskChildren(sourceList.tasks, task.id).map(child => child.id));
    const peers = done ? completedTasks(destination.tasks) : sortedTaskGroups(destination.tasks, sortOrderOf(destination)).active;
    const before = peers[index], after = peers[index - 1];
    const savedIndex = before ? destination.tasks.indexOf(before) : after ? destination.tasks.indexOf(after) + 1 : destination.tasks.length;
    /** @type {TaskMove} */
    const action = {
      type: 'task.move', categoryId: source.id, listId: sourceList.id, taskId: task.id, toCategoryId: target.id, toListId,
      index: savedIndex, done, parentId, completedIndex: done ? index : undefined, withSubtasks: childIds.size > 0,
    };
    const moves = [taskOrigin(source, sourceList, task)];
    /** @type {Toast} */
    const banner = { message: '', undoAction: 'task.undo-move', taskMoves: moves, wrap: true };
    /** @type {string[]} */
    let batchLists = [];
    const moved = undoHistory.batch('Move items', () => {
      if (!dispatch(action)) return false;
      if (carried.batch?.length) batchLists = placeTaskBatch(task.id, moves).filter(id => target.lists.some(list => list.id === id));
      return true;
    });
    if (!moved) return null;
    banner.historyToken = undoHistory.lastToken();
    if (batchLists.length) slideTaskRows(app, batchLists, () => renderApp(null, { listIds: batchLists }));
    const movedNotes = moves.filter(entry => isNote(store.locateTask(entry.taskId)?.task)).length;
    const message = moves.length > 1
      ? p.tasksMovedToCategory(moves.length, destination.name, target.name, movedNotes, moves.length - movedNotes)
      : (isNote(task) ? p.noteMovedToCategory : p.taskMovedToCategory)(destination.name, target.name);
    banner.message = message;
    toasts.stage(banner);
    toasts.reveal(banner);
    announce(`${message} Undo is available.`);
    const list = app.querySelector(`#board [data-list="${CSS.escape(toListId)}"]`);
    const cards = list ? [...findAll(list, '[data-task]')] : [];
    const element = cards.find(card => card.dataset.task === task.id);
    return element ? { element, children: cards.filter(card => childIds.has(idsOf(card).task)) } : null;
  }

  /** @param {string} taskId @param {string} toCategoryId @param {string} toListId */
  function moveTaskToList(taskId, toCategoryId, toListId) {
    const from = store.locateTask(taskId);
    const target = store.state.categories.find(cat => cat.id === toCategoryId);
    const destination = target?.lists.find(list => list.id === toListId);
    if (!from || !target || !destination || destination === from.list) return;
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

  /** @param {string[]} taskIds @param {string} toCategoryId @param {string} toListId */
  function moveTasksToList(taskIds, toCategoryId, toListId) {
    const target = store.state.categories.find(cat => cat.id === toCategoryId);
    const destination = target?.lists.find(list => list.id === toListId);
    if (!target || !destination) return;
    /** @type {TaskMoveBack[]} */
    const moves = [];
    let tried = 0, movedNotes = 0;
    /** What was refused, the first one first. @type {{ error: unknown, action: TaskMove, before: import('./core.js').Workspace }[]} */
    const refusals = [];
    /** @type {Toast} */
    const banner = { message: '', undoAction: 'task.undo-move', taskMoves: moves, wrap: true };
    undoHistory.batch('Move items', () => {
      for (const taskId of [...taskIds].reverse()) {
        const from = store.locateTask(taskId);
        if (!from) continue;
        const origin = taskOrigin(from.category, from.list, from.task);
        const note = isNote(from.task);
        /** @type {TaskMove} */
        const action = {
          type: 'task.move', categoryId: from.category.id, listId: from.list.id, taskId, toListId, index: 0, withSubtasks: true,
          ...(from.category !== target && { toCategoryId }),
        };
        tried++;
        if (dispatch(action, { render: false, refused: (error, before) => { refusals.push({ error, action, before }); } })) {
          moves.push(origin);
          if (note) movedNotes++;
        }
      }
    });
    if (moves.length) banner.historyToken = undoHistory.lastToken();
    const [refusal] = refusals;
    selection.clearSelection();
    renderApp();
    if (!moves.length) {
      if (refusal?.error instanceof WorkspaceLimitError) showActionError(limitMessage(refusal.error, refusal.action, refusal.before));
      else if (refusal) showActionError(/** @type {Error} */ (refusal.error).message);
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

  /** @param {Toast | null | undefined} banner */
  function undoTaskMove(banner) {
    const moves = banner?.taskMoves;
    if (!banner || !moves?.length) return;
    let restored = 0;
    /** @type {string[]} */
    const restoredIds = [];
    undoHistory.withoutRecording(() => {
      for (const { taskId, categoryId, listId, ...origin } of [...moves].reverse()) {
        const from = store.locateTask(taskId);
        const home = store.state.categories.find(cat => cat.id === categoryId)?.lists.find(list => list.id === listId);
        if (!from || !home) continue;
        const { restore, ...slot } = origin;
        if (dispatch(restore ? { type: 'task.restore', categoryId, listId, ...restore } : {
          type: 'task.move', taskId, categoryId: from.category.id, listId: from.list.id, toCategoryId: categoryId, toListId: listId, ...slot,
        }, { render: false, dismissBanner: banner, recordHistory: false })) {
          restored++;
          restoredIds.push(taskId);
        }
      }
    });
    if (!restored) return showActionError('Those items are no longer where they were moved to.');
    undoHistory.reconcileToastUndo(banner.historyToken);
    const homeId = /** @type {string} */ (moves[0].categoryId);
    const reveal = () => {
      const card = find(app, `#board ${cardSelector(moves[0].taskId)}`);
      if (!card) return;
      showList(idsOf(card).listId);
      card.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    };
    if (homeId !== store.state.selectedId) selectCategory(homeId, reveal);
    else { renderApp(); reveal(); }
    const restoredItems = restoredIds.flatMap(id => store.locateTask(id)?.task ?? []);
    const allNotes = restoredItems.length > 0 && restoredItems.every(isNote);
    const allTasks = restoredItems.length > 0 && restoredItems.every(item => !isNote(item));
    announce(restored > 1
      ? `${restored} ${allNotes ? 'notes' : allTasks ? 'tasks' : 'items'} moved back.`
      : allNotes ? 'Note moved back.' : 'Task moved back.');
    pulse('confirm');
    playSound('undo');
  }

  // ---- Task completion & cleared-list celebration ----

  /** @param {MovingRow[]} rows @param {Set<string>} childIds */
  function subtaskCascade(rows, childIds) {
    const opening = rows.filter(({ card, id }) => {
      if (!childIds.has(id)) return false;
      /** @type {HTMLInputElement} */
      const checkbox = part(card, '[data-action="task.toggle"]');
      return !checkbox.checked;
    });
    const step = Math.min(CASCADE_STEP, CASCADE_MAX / Math.max(opening.length, 1));
    return opening.map((row, index) => ({ id: row.id, delay: Math.round((index + 1) * step) }));
  }

  /** @param {string} listId */
  function isListCleared(listId) {
    const list = store.current()?.lists.find(item => item.id === listId);
    return Boolean(list?.tasks.length) && !list?.tasks.some(item => !item.done);
  }

  /** @param {string} listId */
  const celebrateClearedList = listId => celebrateClearedListOnBoard(app, listId, clearedListEnds);

  /** @param {HTMLElement} task Its card. @param {boolean} completed */
  function toggleTask(task, completed) {
    const { task: taskId, listId } = idsOf(task);
    const group = /** @type {HTMLElement} */ (task.closest('.task-list, .completed-task-list'));
    const holding = completed && settleTaskStatus?.holds?.(listId, group) ? settleTaskStatus : null;
    if (!holding) settleTaskStatus?.();
    const list = store.current()?.lists.find(entry => entry.id === listId);
    const item = list?.tasks.find(entry => entry.id === taskId);
    if (!list || !item) return;

    const reopenedParentId = completed ? undefined : list.tasks.find(entry => entry.id === item.parentId && entry.done)?.id;
    const childIds = new Set(taskChildren(list.tasks, taskId).map(child => child.id));
    /** @param {HTMLElement} card */
    const rowId = card => /** @type {string} */ (card.dataset.task ?? card.dataset.heldTask);
    /** @param {HTMLElement[]} cards @param {(card: HTMLElement) => boolean} moves @returns {MovingRow[]} */
    const rowsOf = (cards, moves) => cards.flatMap((card, index) => moves(card) ? [{
      card, id: rowId(card), nextId: cards[index + 1] ? rowId(cards[index + 1]) : undefined,
    }] : []);
    const peers = [...findAll(group, ':is([data-task],[data-held-task])')];
    /** @param {HTMLElement} card */
    const moving = card => card === task || childIds.has(idsOf(card).task) || Boolean(reopenedParentId && card.dataset.task === reopenedParentId)
      || Boolean(holding && card.dataset.heldTask);
    const rows = rowsOf(peers, moving);
    const completedPeers = completed
      ? [...findAll(/** @type {HTMLElement} */ (task.closest('[data-list]')), '.completed-task-list > :is([data-task],[data-held-task])')] : [];
    const relocating = rowsOf(completedPeers, card => Boolean(holding && card.dataset.heldTask));
    const animate = !reduce.matches && (completed || task.closest('.completed-section[open]'));
    const { scrollTop } = /** @type {HTMLElement} */ (task.closest('.list-body'));
    let focus = animate ? null : `[data-task="${CSS.escape(taskId)}"] input`;
    if (completed) {
      const index = peers.indexOf(task);
      /** @param {HTMLElement} card */
      const staysActive = card => !moving(card);
      const adjacent = peers.slice(index + 1).find(staysActive) || peers.slice(0, index).findLast(staysActive);
      focus = adjacent ? `${cardSelector(rowId(adjacent))} input`
        : animate && !list.tasks.some(entry => entry.done) ? addTaskSelector(listId) : `[data-list="${CSS.escape(listId)}"] .completed-toggle`;
    }

    const cascade = completed ? subtaskCascade(rows, childIds) : [];
    const delays = new Map(cascade.map(({ id, delay }) => [id, delay]));
    if (!dispatch({ type: 'task.toggle', listId, taskId }, { focus, message: completed ? t.taskCompleted : t.taskReopened })) {
      /** @type {HTMLInputElement} */
      const checkbox = part(task, 'input');
      checkbox.checked = !completed;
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
      extendTaskMotion: (/** @type {number} */ until) => store.extendTaskMotion(until),
      onClearSettle: (/** @type {unknown} */ s) => { if (settleTaskStatus === s) settleTaskStatus = null; },
    });
    if (cleared) setTimeout(() => celebrateClearedList(listId), celebrateAt);
  }

  /** @param {string[]} itemIds @param {boolean} completed */
  function toggleTasks(itemIds, completed) {
    settleTaskStatus?.();
    const { selectedId } = store.state;
    const targets = itemIds.flatMap(id => {
      const found = store.locateTask(id);
      return found && found.category.id === selectedId && !isNote(found.task) && canTurnItems(found.list) ? [found] : [];
    });
    const changing = targets.filter(({ task }) => Boolean(task.done) !== completed);
    if (!changing.length) return;
    /** @type {Set<string>} */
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

  /** @param {List} list @param {Item} task */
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
    /** @param {string} id */
    const card = id => app.querySelector(`#board ${cardSelector(id)}`);
    const before = reduce.matches || pending.morph === false ? null : pending.taskIds.map(id => ({ id, snapshot: captureConvertingCard(card(id)) }));
    slideTaskRows(app, pending.listIds, () => renderApp(null, { listIds: pending.listIds }), conversionTiming);
    if (before) for (const { id, snapshot } of before) morphConvertedCard(card(id), snapshot);
  }

  /** @param {string} id */
  const canTurnOnScreen = id => {
    const place = store.locateTask(id);
    return Boolean(place && place.category.id === store.state.selectedId && canTurnItems(place.list));
  };

  /** @param {string} id */
  function isItemOpenOnScreen(id) {
    const { activeTaskScreen } = store;
    return Boolean(activeTaskScreen && !activeTaskScreen.isDraft && activeTaskScreen.taskId === id);
  }

  /** @param {string} id */
  function syncOpenItemKind(id) {
    if (!isItemOpenOnScreen(id)) return;
    const found = store.locateTask(id);
    if (!found) return;
    store.activeTaskScreen?.setKind(
      isNote(found.task) ? 'note' : 'task',
      found.task,
      taskChildren(found.list.tasks, id),
    );
  }

  /** @param {HTMLElement} card @param {HTMLElement} returnTo @param {TurnOptions} [options] */
  function turnItemKind(card, returnTo, { confirmed = false, before, after, quiet = false, morph = true } = {}) {
    const itemId = idsOf(card).task;
    const read = () => {
      const found = store.locateTask(itemId);
      if (!found || found.category.id !== store.state.selectedId) return { list: null, item: null, categoryId: '' };
      return { list: found.list, item: found.task, categoryId: found.category.id };
    };
    const shown = read();
    if (!shown.item || !shown.list) return;
    /** @type {ItemKind} */
    const kind = isNote(shown.item) ? 'task' : 'note';
    const subtasks = kind === 'note' ? taskChildren(shown.list.tasks, itemId).length : 0;
    if (kind === 'note' && !confirmed && subtasks) {
      getConfirmAction()({
        id: 'turn-item-kind', title: t.turnIntoNoteTitle, body: p.removeCheckboxBody(subtasks),
        confirmLabel: t.turnIntoNote, danger: false, returnTo,
        onConfirm: () => turnItemKind(card, returnTo, { confirmed: true, before, after, quiet, morph }),
      });
      return;
    }
    if (before && !before()) return;
    const { list, item, categoryId } = read();
    if (!item || !list) return;
    const listId = list.id;
    const name = itemName(item);
    const message = kind === 'note' ? p.checkboxRemoved(name) : p.checkboxAdded(name);
    /** @type {Toast | null} */
    const banner = quiet && !subtasks ? null : {
      message, undoAction: 'note.undo-convert', undoMessage: 'Put back.', wrap: true,
      restore: { categoryId, listId, ...savedItems(list, item) },
    };
    if (!dispatch({ type: 'task.kind', listId, taskId: item.id, kind }, { render: false, message: '' })) return;
    if (banner) banner.historyToken = undoHistory.lastToken();
    pendingConversion = { taskIds: [item.id], listIds: [listId], banner, morph };
    finishConversion();
    if (!banner) announce(message);
    after?.(kind, banner);
  }

  /** @param {string[]} itemIds @param {ItemKind} kind @param {HTMLElement | undefined} returnTo @param {{ confirmed?: boolean }} [options] */
  function turnItemsKind(itemIds, kind, returnTo, { confirmed = false } = {}) {
    const { selectedId } = store.state;
    const targets = itemIds.flatMap(id => {
      const found = store.locateTask(id);
      return found && found.category.id === selectedId && canTurnItems(found.list) ? [found] : [];
    });
    const changing = targets.filter(({ task }) => kind === 'note' ? !isNote(task) : isNote(task));
    if (!selectedId || !changing.length) return;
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
    /** @type {Map<string, { list: List, items: Map<string, Item> }>} */
    const restoresByList = new Map();
    for (const { list, task } of [...changing, ...detached]) {
      let entry = restoresByList.get(list.id);
      if (!entry) { entry = { list, items: new Map() }; restoresByList.set(list.id, entry); }
      entry.items.set(task.id, task);
    }
    /** @type {ItemsRestore[]} */
    const restores = [];
    for (const { list, items } of restoresByList.values()) {
      for (const item of [...items.values()].sort((a, b) => list.tasks.indexOf(a) - list.tasks.indexOf(b))) {
        restores.push({ categoryId: selectedId, listId: list.id, index: list.tasks.indexOf(item), items: [structuredClone(item)] });
      }
    }
    /** @type {string[]} */
    const changedIds = [];
    /** @type {Set<string>} */
    const listIds = new Set();
    /** @type {Toast} */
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

  /** @param {Toast | null | undefined} banner */
  function undoConversion(banner) {
    const restores = banner?.restores ?? (banner?.restore ? [banner.restore] : null);
    if (!banner || !restores?.length) return;
    const id = !banner.restores ? restores[0].items?.[0]?.id : null;
    const openOnScreen = Boolean(id && isItemOpenOnScreen(id));
    if (openOnScreen && !store.activeTaskScreen?.save()) return;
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
    if (openOnScreen && id) syncOpenItemKind(id);
    pulse('confirm');
    playSound('undo');
  }

  /** @param {string} id */
  function turnOpenItem(id) {
    if (!isItemOpenOnScreen(id)) return;
    const card = find(app, `#board ${cardSelector(id)}`);
    if (!card) return;
    turnItemKind(card, find(taskScreen, '.checkbox-tool') ?? card, {
      quiet: true,
      morph: false,
      before() { return Boolean(store.activeTaskScreen?.save()); },
      after(_kind, banner) {
        syncOpenItemKind(id);
        if (!banner) return;
        banner.host = taskScreen;
        toasts.render();
      },
    });
  }

  /** @param {string} taskId @param {NewSubtask[]} [newSubtasks] @param {{ morph?: boolean }} [options] */
  function turnCardWhenShown(taskId, newSubtasks = [], { morph = true } = {}) {
    const card = find(app, cardSelector(taskId));
    if (!card) return;
    const { listId } = idsOf(card);
    turnItemKind(card, find(card, taskOpenSelector()) ?? card, {
      quiet: true, morph,
      after(kind) {
        if (kind !== 'task' || !newSubtasks.length) return;
        const task = store.current()?.lists.find(list => list.id === listId)?.tasks.find(item => item.id === taskId);
        if (!task) return;
        if (dispatch({
          type: 'task.edit', categoryId: store.state.selectedId ?? undefined, listId, taskId,
          title: task.title, details: task.details, subtasks: newSubtasks, subtaskParentId: taskId,
        }, { render: false, message: newSubtasks.length > 1 ? t.subtasksAdded : t.subtaskAdded })) {
          renderApp(null, { listIds: [listId] });
        }
      },
    });
  }

  // ---- Task & Note page screens ----

  /** @param {() => void} then */
  const afterCardPage = then => {
    void cardPageSettled().then(() => (reduce.matches ? then() : setTimeout(then, taskDeleteAfterPage)));
  };

  /** @param {{ categoryId: string, listId: string, itemId: string, destination: List, withSubtasks?: boolean }} move */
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

  /**
   * Opens an item's page, or a new item's when a button or a share asks for one. Returns false when it can't.
   * @param {HTMLElement | null} card @param {OpenScreenOptions} [options]
   */
  function openTaskScreen(card, { addButton, prefill, onClosed, fromHistory = false } = {}) {
    if ((!card && !addButton && !prefill) || taskScreen.open || store.activeTaskScreen) return false;
    store.activeInlineEdit?.();
    closeMenu(false);
    const reminders = getRemindersBridge(), category = store.current();
    const requestedListId = addButton?.dataset.id ?? card?.dataset.listId ?? prefill?.listId
      ?? visibleListId() ?? store.activeLists.get(category?.id ?? '');
    const isNew = Boolean(addButton || prefill);
    let list = category?.lists.find(entry => entry.id === requestedListId) ?? (prefill ? category?.lists[0] : undefined);
    /** A list made for a share on a board without one, until the item is saved. @type {List | null} */
    let pendingList = null;
    if (!list && prefill) list = pendingList = { id: uid(), name: t.defaultList, tasks: [] };
    if (!list) return false;
    const listId = list.id;
    /** @type {Item | undefined} */
    const task = isNew ? { id: uid(), title: prefill?.title ?? '', details: prefill?.details ?? '', done: false }
      : list.tasks.find(item => item.id === card?.dataset.task);
    if (!task) return false;
    const noteMode = isNew ? (prefill ? prefill.kind : reminders.lastKind(reminders.addKindKey(listId))) === 'note' : isNote(task);
    const taskId = task.id;
    /** @type {string | null} */
    let addedId = null;
    let categoryId = category?.id ?? uid(), activeListId = listId, addedElsewhere = 0, addedNote = false;
    const keyboardRide = android && addButton ? new AbortController() : null;
    if (keyboardRide) android?.overlayKeyboard(true);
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
      reminderHint: reminders.reminderHint(), onReminderSet: reminders.reminderSaved, note: noteMode,
      defaultNoteForList: isNew && !prefill ? (/** @type {string} */ id) => reminders.lastKind(reminders.addKindKey(id)) === 'note' : null,
      canTurn: () => canTurnOnScreen(taskId), turn: () => turnOpenItem(taskId), library: images, addImages: prefill?.images,
      card: () => (categoryId === store.state.selectedId ? find(app, cardSelector(taskId)) : null),
      place: () => positionFullScreenDialog(taskScreen),
      create: isNew && ((destination, fields) => {
        if (!createPendingList()) return false;
        const id = addedId ? uid() : taskId;
        categoryId = store.state.categories.find(cat => cat.lists.some(item => item.id === destination.id))?.id ?? categoryId;
        const asNote = fields.kind === 'note';
        /** @type {import('./task-screen.js').NewItemFields} */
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
      update: (action, message = 'Task updated.') => {
        const ok = dispatch({ ...action, categoryId, listId: activeListId },
          action.type === 'task.reminder' ? reminders.reminderOptions(action.taskId, action.reminder, { render: false, host: taskScreen })
            : { render: false, message });
        if (!ok) return false;
        if (action.type === 'task.edit' && !store.locateTask(action.taskId)) {
          const inTrash = store.state.trash.some(entry => entry.entity?.id === action.taskId);
          if (inTrash) {
            confirmOver(taskScreen, {
              id: 'task-deleted-elsewhere',
              title: noteMode ? 'This note was deleted in another tab' : 'This task was deleted in another tab',
              body: 'Restore it and save your changes, or discard what you typed?',
              confirmLabel: 'Restore and save',
              cancelLabel: t.discard,
              danger: false,
              onConfirm: () => {
                if (dispatch({ type: 'undo', deletedId: action.taskId }, { render: false })) {
                  const loc = store.locateTask(action.taskId);
                  if (loc) {
                    categoryId = loc.category.id;
                    activeListId = loc.list.id;
                    dispatch({ ...action, categoryId, listId: activeListId }, { render: false, message });
                  }
                  renderApp();
                }
                if (action.taskId === taskId) store.activeTaskScreen?.close('discard');
              },
              onCancel: () => {
                renderApp();
                if (action.taskId === taskId) store.activeTaskScreen?.close('discard');
              },
            });
          } else {
            toasts.show({ message: 'This item was deleted in another tab, so your changes couldn’t be saved.', timed: true, wrap: true, host: taskScreen });
          }
          return false;
        }
        return true;
      },
      dragFeedback,
      reorderSubtask(subtaskId, beforeId) {
        const tasks = store.state.categories.find(cat => cat.id === categoryId)?.lists.find(item => item.id === activeListId)?.tasks ?? [];
        const subtask = tasks.find(item => item.id === subtaskId);
        if (!subtask?.parentId) return false;
        const rest = tasks.filter(item => item !== subtask);
        const siblings = rest.filter(item => item.parentId === subtask.parentId);
        const before = beforeId ? siblings.find(item => item.id === beforeId) : null;
        const anchor = before ?? siblings.at(-1) ?? rest.find(item => item.id === subtask.parentId);
        const index = before ? rest.indexOf(before) : anchor ? rest.indexOf(anchor) + 1 : 0;
        return dispatch({
          type: 'task.move', categoryId, listId: activeListId, taskId: subtaskId, toListId: activeListId, index, parentId: subtask.parentId,
        }, { render: false, message: t.subtaskMoved });
      },
      move(destination) {
        const current = store.locateTask(taskId)?.task;
        const moved = moveScreenItem({ categoryId, listId: activeListId, itemId: taskId, destination, withSubtasks: !isNote(current) });
        if (!moved) return false;
        if (moved.elsewhere) categoryId = moved.target.id;
        activeListId = destination.id;
        return true;
      },
      restoreBoard(edited) {
        closeMenu(false, { animate: false });
        if (edited) renderApp();
        const restored = find(app, cardSelector(addedId ?? taskId));
        if (restored && isNew) revealTask(restored);
        return restored;
      },
      onClose({ restored, action, fromHistory: closedFromHistory }) {
        store.activeTaskScreen = null;
        toasts.render();
        if (keyboardRide) { keyboardRide.abort(); android?.overlayKeyboard(false); }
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
        else if (action === 'toggle' && restored) toggleTask(restored, !task.done);
        else if (parentId) { /* The parent opens below. */ }
        else if (isNew) {
          if (action === 'save' && restored && addedId) { revealTask(restored); markAddedTasks([addedId], { saved: true }); }
          (addButton?.isConnected ? addButton : find(app, addTaskSelector(restored?.dataset.listId ?? listId)))?.focus({ preventScroll: true });
        } else if (restored) find(restored, `[data-action="note.open"], ${taskOpenSelector()}`)?.focus({ preventScroll: true });
        if (!android && !overlayHistory.isHistoryBackPending()) {
          if (!closedFromHistory && win.history.state?.noticasTask === taskId) overlayHistory.backFromScreen();
          else overlayHistory.restoreTaskScreen();
        }
        if (parentId) {
          const parentCard = find(app, cardSelector(parentId));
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
          if (movedCat) toasts.show({ message: (isNote(moved) ? p.noteMovedToCategory : p.taskMovedToCategory)(movedList?.name ?? '', movedCat.name), timed: true, wrap: true });
        }
        onClosed?.(addedTo ? { listId: addedTo.id, listName: addedTo.name, kind: addedNote ? 'note' : 'task' } : null);
      },
    });
    store.activeTaskScreen = { ...screen, taskId, trackHistoryAfterBack: overlayHistory.isHistoryBackPending() && !fromHistory };
    const surface = /** @type {HTMLElement | null} */ (taskScreen.querySelector('.task-screen-surface'));
    if (keyboardRide && surface) {
      rideKeyboard(taskScreen, surface, {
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

  /** @param {Parameters<typeof editNoteInline>[0]} options */
  const openNote = options => (!isAndroid && !narrow.matches ? editNoteInline(options) : openTaskScreen(options.card));

  // ---- Task deletion ----

  /** @param {string[]} taskIds */
  function deleteTasks(taskIds) {
    const items = taskIds.flatMap(id => store.locateTask(id) ?? []);
    if (!items.length) return;
    const notes = items.filter(({ task }) => isNote(task)).length;
    const message = p.itemsDeleted(items.length, notes, items.length - notes);
    /** @type {Toast} */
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
      find(app, '.toast-undo')?.focus({ preventScroll: true });
    };
    pulse();
    playSound('delete');
    closeMenu(false);
    const cards = items.flatMap(({ list, task }) => [task, ...taskChildren(list.tasks, task.id)])
      .flatMap(task => find(app, `#board ${cardSelector(task.id)}`) ?? [])
      .filter(card => card.getClientRects().length);
    if (reduce.matches || !cards.length) return remove();
    const fades = cards.map(card => {
      card.classList.add('task-deleting');
      card.inert = true;
      return card.animate({ opacity: [1, 0], translate: ['0 0', getComputedStyle(card).direction === 'rtl' ? '-28px 0' : '28px 0'] },
        { ...taskDeleteFade, fill: 'forwards' });
    });
    fades[0].finished.then(remove, remove);
  }

  /** @param {HTMLElement | null | undefined} card */
  function deleteTask(card) {
    if (!card) return;
    const { task: taskId, listId } = idsOf(card);
    const list = store.current()?.lists.find(item => item.id === listId);
    const task = list?.tasks.find(item => item.id === taskId);
    if (!list || !task) return;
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
    const listElement = /** @type {HTMLElement} */ (card.closest('.list'));
    listElement.classList.add('layout-settling');
    const cards = [card, ...taskChildren(list.tasks, taskId)
      .flatMap(child => find(listElement, cardSelector(child.id)) ?? [])
      .filter(element => element.getClientRects().length)];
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
    pickImagesFor: async (card, btn) => addImagesTo(store.state.selectedId, idsOf(card).listId, idsOf(card).task, await pickImages(btn)),
    removeEditedCardImage: (...args) => removeEditedCardImage(...args), refreshCardImages: (...args) => refreshCardImages(...args),
    deleteTask, clampNotes: list => { const body = list && find(list, '.list-body'); if (body) updateNoteClamps([body]); },
    revealTask, hasActiveOverlay: () => Boolean(taskScreen.open),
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
    findTask: (/** @type {string} */ listId, /** @type {string} */ taskId) => store.findTask(listId, taskId), dispatch, renderApp, closeMenu, deleteTask,
    openNote, openTaskScreen, showActionError, behindOtherTab, takeOtherTabWorkspace,
    takeSharedLists: () => getTakeSharedLists()(), editTaskField, editedTaskField,
  });

  /**
   * Runs a click's action, and returns false for one that isn't about tasks or notes.
   * @param {string} action @param {string} id @param {HTMLElement} target @param {MouseEvent} event
   * @param {{ pulseFab: (button: HTMLElement) => void }} tools
   */
  function handleAction(action, id, target, event, { pulseFab }) {
    /** @type {HTMLElement | null} */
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
        else if (activeMenu?.batch) deleteTasks(activeMenu.batch);
        else deleteTask(activeMenu?.trigger.closest('[data-task]'));
        return true;
      case 'task.move-to': {
        const card = activeMenu && taskMenuCard(activeMenu.trigger), batch = activeMenu?.batch;
        closeMenu();
        if (batch) moveTasksToList(batch, target.dataset.categoryId ?? '', id);
        else if (card?.isConnected) moveTaskToList(idsOf(card).task, target.dataset.categoryId ?? '', id);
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
        const trigger = activeMenu?.trigger, batch = activeMenu?.batch;
        const kind = /** @type {ItemKind | undefined} */ (target.dataset.kind);
        if (batch && kind) {
          const ids = selection.selectedTaskIdsInOrder();
          closeMenu(true);
          turnItemsKind(ids.length ? ids : batch, kind, trigger);
          return true;
        }
        const card = trigger && taskMenuCard(trigger);
        closeMenu(true);
        if (trigger && card?.isConnected) turnItemKind(card, trigger);
        return true;
      }
      case 'task.reminder': reminders.openReminderPicker(task, target); return true;
      case 'task.reminder-clear': reminders.clearReminder(task); return true;
      case 'task.undo-reminder': reminders.restoreReminder(toasts.forTarget(target)); return true;
      case 'task.inline': editTaskField(target); return true;
      case 'task.toggle': if (task) toggleTask(task, /** @type {HTMLInputElement} */ (target).checked); return true;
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
