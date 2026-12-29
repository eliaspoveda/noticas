// Shows another device's changes on the board as they arrive: new rows fade in, removed rows fade out
// while the rows around them close the gap, moved rows slide to their new place, and new or edited
// rows keep a brief tint. It only measures and animates the elements it is given.
import { reduce } from './board-motion.js';
import { ease } from './motion.js';

const moveTiming = { duration: 280, easing: ease };
const enterTiming = { duration: 220, easing: ease, fill: 'backwards' };
const exitTiming = { duration: 200, easing: 'ease-out', fill: 'forwards' };
// Past this many visible changes the tints stop helping the eye find anything.
const cueLimit = 24;

const hasSize = rect => rect.width > 0 && rect.height > 0;

/** Measures the board before a sync redraws it. The old elements are kept to fade out removed rows. */
export function captureSyncLayout(app) {
  const tasks = new Map();
  const lists = new Map();
  for (const element of app.querySelectorAll('.list[data-list]')) {
    lists.set(element.dataset.list, { element, rect: element.getBoundingClientRect() });
  }
  for (const element of app.querySelectorAll('.list [data-task]')) {
    tasks.set(element.dataset.task, { element, rect: element.getBoundingClientRect(), listId: element.dataset.listId });
  }
  return { tasks, lists };
}

function addCue(host, onCue) {
  const cue = document.createElement('span');
  cue.className = 'sync-change-cue';
  cue.setAttribute('aria-hidden', 'true');
  host.append(cue);
  const fade = cue.animate({ opacity: [1, 0] }, {
    delay: 1400, duration: reduce.matches ? 0 : 700, fill: 'backwards', easing: 'ease-out',
  });
  onCue?.(cue);
  const remove = () => cue.remove();
  fade.finished.then(remove, remove);
}

function detach(element) {
  element.removeAttribute('id');
  element.querySelectorAll('[id]').forEach(child => child.removeAttribute('id'));
  element.setAttribute('aria-hidden', 'true');
  element.inert = true;
}

// A removed row stays where it was inside its list while it fades, so the list clips it as it scrolls.
function fadeOutTask(app, { element, rect, listId }) {
  const content = app.querySelector(`.list[data-list="${CSS.escape(listId)}"] .list-content`);
  if (!content || !hasSize(rect)) return null;
  const bounds = content.getBoundingClientRect();
  detach(element);
  element.classList.add('sync-outgoing-task');
  element.getAnimations({ subtree: true }).forEach(animation => animation.cancel());
  Object.assign(element.style, {
    left: `${rect.left - bounds.left}px`, top: `${rect.top - bounds.top}px`, width: `${rect.width}px`,
  });
  content.classList.add('holds-sync-outgoing');
  content.append(element);
  const fade = element.animate({ opacity: [1, 0] }, exitTiming);
  const remove = () => {
    element.remove();
    if (!content.querySelector('.sync-outgoing-task')) content.classList.remove('holds-sync-outgoing');
  };
  fade.finished.then(remove, remove);
  return fade;
}

function fadeOutList(app, { element, rect }) {
  const viewport = { width: innerWidth, height: innerHeight };
  if (!hasSize(rect) || rect.right <= 0 || rect.left >= viewport.width || rect.bottom <= 0 || rect.top >= viewport.height) return null;
  detach(element);
  element.classList.add('sync-outgoing-list');
  Object.assign(element.style, {
    left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`,
  });
  app.after(element);
  const fade = element.animate({ opacity: [1, 0] }, exitTiming);
  const remove = () => element.remove();
  fade.finished.then(remove, remove);
  return fade;
}

/**
 * Animates the redrawn board from the layout measured before the sync.
 * @param {HTMLElement} app
 * @param {ReturnType<typeof captureSyncLayout>} before
 * @param {import('./sync-changes.js').WorkspaceChanges} changes
 * @param {{ onCue?: (cue: HTMLElement) => void }} [options]
 * @returns {Promise<unknown>[]} The animations that move or fade elements.
 */
export function animateSyncChanges(app, before, changes, { onCue } = {}) {
  const motion = !reduce.matches;
  const animations = [];
  const listShift = new Map();
  const board = app.querySelector('#board');

  for (const element of /** @type {NodeListOf<HTMLElement>} */ (app.querySelectorAll('.list[data-list]'))) {
    const id = element.dataset.list;
    if (!id) continue;
    const old = before.lists.get(id);
    if (!motion) continue;
    if (!old) {
      if (changes.addedLists.has(id)) animations.push(element.animate({ opacity: [0, 1] }, /** @type {KeyframeAnimationOptions} */ (enterTiming)));
      continue;
    }
    const rect = element.getBoundingClientRect();
    const dx = old.rect.left - rect.left, dy = old.rect.top - rect.top;
    if (!hasSize(old.rect) || (Math.abs(dx) < .5 && Math.abs(dy) < .5)) continue;
    listShift.set(id, { dx, dy });
    animations.push(element.animate({ transform: [`translate(${dx}px,${dy}px)`, 'none'] }, moveTiming));
  }

  let cues = 0;
  const cue = host => { if (cues++ < cueLimit) addCue(host, onCue); };
  for (const element of /** @type {NodeListOf<HTMLElement>} */ (app.querySelectorAll('.list [data-task]'))) {
    const id = element.dataset.task;
    if (!id) continue;
    const old = before.tasks.get(id);
    const rect = element.getBoundingClientRect();
    if (changes.addedTasks.has(id)) {
      if (motion && hasSize(rect)) {
        animations.push(element.animate({ opacity: [0, 1], transform: ['translateY(4px)', 'none'] }, /** @type {KeyframeAnimationOptions} */ (enterTiming)));
      }
      cue(element);
      continue;
    }
    if (changes.editedTasks.has(id)) cue(element);
    if (!motion || !old || !hasSize(old.rect) || !hasSize(rect)) continue;
    // A row inside a list that slides moves with it, so it only adds its own change of place.
    const shift = listShift.get(element.dataset.listId) ?? { dx: 0, dy: 0 };
    const dx = old.rect.left - rect.left - shift.dx, dy = old.rect.top - rect.top - shift.dy;
    if (Math.abs(dx) < .5 && Math.abs(dy) < .5) continue;
    animations.push(element.animate({ transform: [`translate(${dx}px,${dy}px)`, 'none'] }, moveTiming));
  }

  for (const id of changes.renamedLists) {
    const head = app.querySelector(`.list[data-list="${CSS.escape(id)}"] .list-head`);
    if (head) cue(head);
  }

  if (motion) {
    for (const id of changes.removedTasks) {
      const old = before.tasks.get(id);
      // A row whose whole list went away leaves with the list.
      if (old && !changes.removedLists.has(old.listId)) animations.push(fadeOutTask(app, old));
    }
    for (const id of changes.removedLists) {
      const old = before.lists.get(id);
      if (old) animations.push(fadeOutList(app, old));
    }
  }

  const running = animations.filter(Boolean);
  // Keep scroll snap from using the lists' translated positions as snap points.
  if (board && listShift.size) {
    board.classList.add('list-layout-moving');
    Promise.allSettled(running.map(animation => animation.finished)).then(() => board.classList.remove('list-layout-moving'));
  }
  return running.map(animation => animation.finished);
}
