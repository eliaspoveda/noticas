// Animation helpers for the board. They only measure and animate the elements they are given,
// so they hold no board state.
import { ease, easeMove } from './motion.js';
import { phrases as p } from './text.js';
import { insertBeforeItem, syncListCards } from './view.js';

export const reduce = matchMedia('(prefers-reduced-motion: reduce)');
// Switching categories fades the old content out, then the new content in (120ms each half, ease-in-out) —
// matching Android's CategoryFade and DefaultItemAnimator.
export const categoryFadeOutDuration = 120;
export const categoryFadeInDuration = 120;
export const categoryFadeEasing = 'ease-in-out';
/** @type {KeyframeAnimationOptions} */
export const categoryFadeOutTiming = { duration: categoryFadeOutDuration, easing: categoryFadeEasing, fill: 'forwards' };
/** @type {KeyframeAnimationOptions} */
export const categoryFadeInTiming = { delay: categoryFadeOutDuration, duration: categoryFadeInDuration, easing: categoryFadeEasing, fill: 'backwards' };
export const listFadeDuration = 180;
export const listSlideTiming = { duration: 300, easing: easeMove };
export const inlineEditTiming = { duration: 200, easing: ease };
// Collapsing an inline edit resizes the card back to its resting shape on the board, so it eases at both ends.
export const inlineEditCloseTiming = { duration: 220, easing: easeMove, id: 'inline-edit-close' };
// A deleted task fades out, its space briefly breathes, and then the tasks below slide up into it.
// A deleted task's row slides away and fades; the delete sound in sounds.js lasts as long.
export const taskDeleteFade = { duration: 220, easing: 'ease-out' };
export const taskDeleteGap = 40;
export const taskDeleteSlide = { duration: 260, easing: ease };
// Deleted from its open page on a phone, a task or note waits for the page to close and the list to be seen for a
// moment before its row goes, so the two don't happen at once.
export const taskDeleteAfterPage = 120;
const TASK_MOVE_DURATION = 220;
/** @type {KeyframeAnimationOptions} */
export const taskMoveTiming = { duration: TASK_MOVE_DURATION, easing: easeMove, fill: 'both' };

// A new subtask line grows in from nothing, so its editor gets taller smoothly instead of jumping. Its min-height is
// lifted while it grows, so a line with one, such as Add subtask on a task's page, grows too instead of popping in.
/** @param {Element} row */
export function growInSubtaskRow(row) {
  if (reduce.matches) return;
  const height = row.getBoundingClientRect().height;
  row.animate([
    { height: '0px', minHeight: '0px', paddingBlock: '0px', borderBlockWidth: '0px', opacity: 0, overflow: 'hidden' },
    { height: `${height}px`, minHeight: '0px', opacity: 1, overflow: 'hidden' },
  ], inlineEditTiming);
}

// Add list ends the tab row and slides along with the tabs. Tapping it gives it the open list's id, so it goes by its
// action instead.
/** @param {HTMLElement} button */
const stripKey = button => button.matches('.list-tab') ? button.dataset.id : button.dataset.action;

/** @param {Element} strip */
export function captureListTabs(strip) {
  const selected = /** @type {HTMLElement | null} */ (strip.querySelector('.list-tab[aria-current]'));
  const indicator = selected?.querySelector('.list-tab-indicator');
  return {
    bounds: strip.getBoundingClientRect(),
    scrollLeft: strip.scrollLeft,
    indicator: indicator?.getBoundingClientRect(),
    selectedId: selected?.dataset.id,
    indicatorOpacity: indicator && selected ? Number(getComputedStyle(indicator).opacity) * Number(getComputedStyle(selected).opacity) : undefined,
    buttons: new Map(Array.from(/** @type {HTMLCollectionOf<HTMLElement>} */ (strip.children), button => [stripKey(button), button.getBoundingClientRect().left])),
  };
}

/**
 * @param {Element} strip
 * @param {ReturnType<typeof captureListTabs>} before
 * @param {string | null | undefined} [restoringId]
 * @param {string | null | undefined} [fadedTabId]
 */
export function slideListTabs(strip, before, restoringId, fadedTabId) {
  const selected = strip.querySelector('.list-tab[aria-current]');
  const marker = selected?.querySelector('.list-tab-indicator');
  const target = marker?.getBoundingClientRect();
  /** @type {Animation[]} */
  const animations = [];
  let moved = false;
  let selectedShift = 0;
  for (const button of /** @type {HTMLCollectionOf<HTMLElement>} */ (strip.children)) {
    const oldLeft = before.buttons.get(stripKey(button));
    if (oldLeft === undefined || stripKey(button) === restoringId) continue;
    const shift = oldLeft - button.getBoundingClientRect().left;
    if (button === selected) selectedShift = shift;
    if (shift) {
      animations.push(button.animate({ translate: [`${shift}px`, '0px'] }, listSlideTiming));
      moved = true;
    }
  }
  if (before.indicator?.width && target?.width && marker) {
    // The selected tab may be sliding under the indicator at the same time.
    const shift = before.indicator.left - target.left - selectedShift;
    const scale = before.indicator.width / target.width;
    const opacity = before.selectedId === fadedTabId ? 0 : (before.indicatorOpacity ?? 1);
    const moves = shift !== 0 || scale !== 1;
    if (moves || opacity !== 1) animations.push(marker.animate({
      transform: [`translateX(${shift}px) scaleX(${scale})`, 'none'],
      opacity: [opacity, 1],
    }, moves || fadedTabId ? listSlideTiming : { duration: listFadeDuration, easing: 'ease-in' }));
    moved ||= moves;
  }
  return { moved, animations };
}

/** @param {Element} input @param {number | false | null | undefined} beforeHeight */
export function animateInlineTitle(input, beforeHeight) {
  if (!beforeHeight) return () => {};
  const afterHeight = input.getBoundingClientRect().height;
  if (Math.abs(beforeHeight - afterHeight) < .5) return () => {};
  const motion = input.animate([
    { height: `${beforeHeight}px`, overflow: 'clip' },
    { height: `${afterHeight}px`, overflow: 'clip' },
  ], inlineEditTiming);
  return () => motion.cancel();
}

/** @param {Element} card @param {number} beforeHeight */
export function animateClosedInlineTitle(card, beforeHeight) {
  const title = card.querySelector('.task-title>h3.task-field');
  if (!title || !beforeHeight) return;
  const afterHeight = title.getBoundingClientRect().height;
  if (Math.abs(beforeHeight - afterHeight) < .5) return;
  title.animate([
    { height: `${beforeHeight}px`, overflow: 'clip' },
    { height: `${afterHeight}px`, overflow: 'clip' },
  ], inlineEditCloseTiming);
  const text = title.querySelector('.task-title-text');
  if (text) text.animate({ overflow: ['visible', 'visible'] }, inlineEditCloseTiming);
}

/** @param {Element} field @param {Element} [text] */
export function inlineDetailsLayout(field, text = field) {
  const { marginBlockStart } = getComputedStyle(field);
  const { fontSize, lineHeight, height, paddingBlock } = getComputedStyle(text);
  return { marginBlockStart, fontSize, lineHeight, height, paddingBlock };
}

/** @typedef {ReturnType<typeof inlineDetailsLayout>} InlineDetailsLayout */

/** @param {Element} field @param {Element} input @param {InlineDetailsLayout | false | null | undefined} before */
export function animateInlineDetails(field, input, before) {
  if (!before) return () => {};
  const { marginBlockStart, ...textStyle } = before;
  // Animate the occupied space so the rows and list edge below follow the field.
  const spacing = field.animate([{ marginBlockStart }, {}], inlineEditTiming);
  const text = input.animate([textStyle, {}], inlineEditTiming);
  return () => { spacing.cancel(); text.cancel(); };
}

/** @param {Element} panel @param {number} height */
function animateClosingInlinePanel(panel, height) {
  const track = 'minmax(0,1fr)';
  return panel.animate([
    { height: `${height}px`, opacity: 1, gridTemplateRows: track },
    { height: '0px', opacity: 0, gridTemplateRows: track },
  ], inlineEditCloseTiming);
}

/** @param {Element} card @param {InlineDetailsLayout} before */
export function animateClosedInlineDetails(card, before) {
  const details = card.querySelector('.task-text>p.task-field');
  if (details) {
    const after = inlineDetailsLayout(details);
    details.animate([{ ...before, overflow: 'clip' }, { ...after, overflow: 'clip' }], inlineEditCloseTiming);
    const lines = details.querySelector('.note-text-lines');
    if (lines && Math.abs(parseFloat(before.height) - parseFloat(after.height)) >= .5) {
      lines.animate({ overflow: ['visible', 'visible'] }, inlineEditCloseTiming);
    }
  } else {
    const height = parseFloat(before.height) + parseFloat(before.marginBlockStart);
    const prompt = card.querySelector('.task-details-prompt');
    if (prompt) animateClosingInlinePanel(prompt, height);
  }
}

// While a card is edited its reminder shows in the reminder row; otherwise as a chip under the
// text. The two glide into each other's place, bell to bell, and the row skips its own open and
// close motion, because the chip already took about the same space.
/** @param {Element | null | undefined} container */
export function reminderPill(container) {
  const row = container?.querySelector('.task-edit-tools .task-reminder-row')
    ?? container?.querySelector(':scope>.task-reminder-prompt .task-reminder-row');
  return row?.querySelector(':scope>.has-value') ? row : null;
}

/** @param {Element} card @param {boolean} hold */
export function holdReminderRow(card, hold) {
  card.querySelector(':scope>.task-reminder-prompt')?.classList.toggle('is-instant', hold);
}

/**
 * Moves `element` from where `anchor`, inside it, was at `before`.
 * @param {Element | null | undefined} element
 * @param {DOMRect | null | undefined} before
 * @param {Element | null | undefined} [anchor]
 */
export function glideFrom(element, before, anchor = element) {
  if (!element || !before || !anchor) return;
  const after = anchor.getBoundingClientRect();
  const x = before.left - after.left, y = before.top - after.top;
  if (Math.abs(x) < .5 && Math.abs(y) < .5) return;
  element.animate({ translate: [`${x}px ${y}px`, '0 0'] }, inlineEditTiming);
}

/** @param {HTMLElement} panel @param {() => void} onCollapsed */
export function collapseInlinePanel(panel, onCollapsed) {
  panel.inert = true;
  if (!reduce.matches) panel.getBoundingClientRect();
  const gridTransition = () => panel.getAnimations().find(animation => /** @type {CSSTransition} */ (animation).transitionProperty === 'grid-template-rows');
  const collapse = !reduce.matches && gridTransition();
  const finish = () => { if (panel.inert) onCollapsed(); };
  if (collapse) collapse.finished.then(finish, () => { if (!gridTransition()) finish(); });
  else finish();
}

/**
 * @param {Element[]} cards
 * @param {boolean} entering
 * @param {number} [delay]
 * @param {KeyframeAnimationOptions} [timing]
 */
export function animateTaskRows(cards, entering, delay = 0, timing = taskMoveTiming) {
  const heights = cards.map(card => card.getBoundingClientRect().height);
  return cards.map((card, index) => {
    // Change the occupied space, clip, and fade the row together so it never reads as a hard guillotine cut.
    const collapsed = { marginBlockEnd: `-${heights[index]}px`, clipPath: 'inset(0 0 100%)', opacity: 0 };
    const expanded = { marginBlockEnd: '0px', clipPath: 'inset(0)', opacity: 1 };
    const frames = entering ? [collapsed, expanded] : [expanded, collapsed];
    return card.animate(frames, { ...timing, delay });
  });
}

/**
 * Tracks active landing/creation pulses by item ID so a board re-render or sync redraw can resume an in-flight
 * CSS pulse animation at its elapsed offset instead of cutting it short.
 * @template {{ startedAt: number, duration: number }} TPulse
 * @param {{
 *   findCard: (id: string) => Element | null,
 *   isApplied: (card: Element) => boolean,
 *   apply: (card: Element, id: string, pulse: TPulse, elapsed: number, clear: () => void) => void,
 * }} options
 */
export function createActivePulseTracker({ findCard, isApplied, apply }) {
  /** @type {Map<string, TPulse>} */
  const pulses = new Map();

  /**
   * @param {Iterable<string>} ids
   * @param {Omit<TPulse, 'startedAt'>} spec
   */
  function mark(ids, spec) {
    if (reduce.matches) return;
    const now = performance.now();
    for (const id of ids) {
      const pulse = /** @type {TPulse} */ ({ ...spec, startedAt: now });
      pulses.set(id, pulse);
      const card = findCard(id);
      if (card) apply(card, id, pulse, 0, () => { if (pulses.get(id) === pulse) pulses.delete(id); });
    }
  }

  function restore() {
    if (reduce.matches || !pulses.size) return;
    const now = performance.now();
    for (const [id, pulse] of [...pulses]) {
      const elapsed = now - pulse.startedAt;
      if (elapsed >= pulse.duration) {
        pulses.delete(id);
        continue;
      }
      const card = findCard(id);
      if (card && !isApplied(card)) {
        apply(card, id, pulse, elapsed, () => { if (pulses.get(id) === pulse) pulses.delete(id); });
      }
    }
  }

  return { mark, restore, clear: () => pulses.clear() };
}

const RUN_HOLD = 1000;

/**
 * @param {ParentNode} app
 * @param {string[]} listIds
 * @param {() => void} change
 * @param {KeyframeAnimationOptions} [timing]
 */
export function slideTaskRows(app, listIds, change, timing = { duration: 200, easing: ease }) {
  const selector = listIds.map(id => `[data-list="${CSS.escape(id)}"] :is([data-task],.completed-section)`).join(',');
  const key = (/** @type {HTMLElement} */ el) =>
    el.dataset.task ?? `completed-${/** @type {HTMLElement} */ (el.closest('[data-list]')).dataset.list}`;
  const before = selector && !reduce.matches ? new Map(
    /** @type {HTMLElement[]} */ ([...app.querySelectorAll(selector)]).filter(el => el.getClientRects().length).map(el => [key(el), el.getBoundingClientRect()]),
  ) : null;
  const listElement = (/** @type {string} */ id) => /** @type {HTMLElement | null} */ (app.querySelector(`#board [data-list="${CSS.escape(id)}"]`));
  const heights = before ? new Map(listIds.map(id => [id, listElement(id)?.offsetHeight])) : null;
  change();
  if (!before || !heights) return;
  for (const [id, height] of heights) {
    const list = listElement(id);
    if (!list || !height || list.offsetHeight === height) continue;
    const body = /** @type {HTMLElement | null} */ (list.querySelector('.list-body'));
    const content = /** @type {HTMLElement | null} */ (body?.querySelector('.list-content') ?? null);
    const fits = Boolean(body && content && content.offsetHeight + parseFloat(getComputedStyle(body).paddingBottom) <= body.clientHeight + 0.5);
    if (body) {
      const viewport = { minHeight: `${body.offsetHeight}px`, ...(fits && { overflow: 'visible' }) };
      body.animate([viewport, viewport], timing);
    }
    list.animate({ height: [`${height}px`, `${list.offsetHeight}px`] }, timing);
  }
  for (const el of /** @type {HTMLElement[]} */ ([...app.querySelectorAll(selector)])) {
    if (!el.getClientRects().length) continue;
    const old = before.get(key(el)), rect = el.getBoundingClientRect();
    if (!old) el.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], timing);
    else if (old.top !== rect.top || old.left !== rect.left) {
      el.animate([{ transform: `translate(${old.left - rect.left}px, ${old.top - rect.top}px)` }, { transform: 'none' }], timing);
    }
  }
}

/**
 * @param {ParentNode} app
 * @param {string} listId
 * @param {WeakMap<Element, AbortController>} clearedListEnds
 */
export function celebrateClearedListOnBoard(app, listId, clearedListEnds) {
  const list = /** @type {HTMLElement | null} */ (app.querySelector(`[data-list="${CSS.escape(listId)}"]`));
  if (!list) return;
  const cards = /** @type {HTMLElement[]} */ ([...list.querySelectorAll('.task-list > .list-card')]);
  list.classList.remove('list-cleared');
  for (const card of cards) card.classList.remove('cleared-card');
  void list.offsetWidth;
  const showing = cards.filter(card => card.offsetHeight > 0);
  if (!showing.length) return;
  for (const card of showing) card.classList.add('cleared-card');
  list.classList.add('list-cleared');
  clearedListEnds.get(list)?.abort();
  const ending = new AbortController();
  clearedListEnds.set(list, ending);
  list.addEventListener('animationend', (/** @type {AnimationEvent} */ event) => {
    if (event.animationName !== 'list-cleared-surface' || !(event.target instanceof Element) || !event.target.classList.contains('cleared-card')) return;
    ending.abort();
    list.classList.remove('list-cleared');
    for (const card of showing) card.classList.remove('cleared-card');
  }, { signal: ending.signal });
}

/**
 * @typedef {{ card: HTMLElement, id: string, nextId?: string | null }} TransitionRow
 * @param {{
 *   doc?: Document,
 *   app: ParentNode,
 *   rows: TransitionRow[],
 *   listId: string,
 *   taskId: string,
 *   completed: boolean,
 *   scrollTop: number,
 *   delays?: Map<string, number>,
 *   run?: boolean,
 *   relocating?: TransitionRow[],
 *   hold?: number,
 *   extendTaskMotion?: (until: number) => void,
 *   onClearSettle?: (settle: unknown) => void,
 * }} options
 */
export function animateTaskStatusTransition({
  doc = document, app, rows, listId, taskId, completed, scrollTop,
  delays = new Map(), run = false, relocating = [], hold = 0, extendTaskMotion, onClearSettle,
}) {
  const list = /** @type {HTMLElement | null} */ (app.querySelector(`[data-list="${CSS.escape(listId)}"]`));
  if (!list) return null;
  const section = /** @type {HTMLDetailsElement} */ (list.querySelector('.completed-section'));
  const container = /** @type {HTMLElement} */ (section.parentElement);
  const activeList = /** @type {HTMLElement} */ (list.querySelector('.task-list'));
  const completedList = /** @type {HTMLElement} */ (section.querySelector('.completed-task-list'));
  const source = completed ? activeList : completedList;
  const target = completed ? completedList : activeList;
  const anchors = new Map(
    /** @type {HTMLElement[]} */ ([...source.querySelectorAll('[data-task]')]).map(card => [card.dataset.task, card]),
  );
  const destinations = rows
    .map(({ id }) => /** @type {HTMLElement | null} */ (target.querySelector(`[data-task="${CSS.escape(id)}"]`)))
    .filter((/** @type {HTMLElement | null} */ el) => Boolean(el));
  const typedDestinations = /** @type {HTMLElement[]} */ (destinations);
  const completedCount = completedList.childElementCount + Number(section.dataset.undrawn ?? 0);
  const previousCount = completedCount + (completed ? -rows.length : rows.length);
  const firstCompletion = completed && previousCount === 0;
  const lastReopening = !completed && completedCount === 0;
  const label = /** @type {HTMLElement} */ (section.querySelector('.completed-label'));

  for (const destination of typedDestinations) destination.hidden = !firstCompletion;
  if (!completed) section.open = true;
  if (!firstCompletion) label.textContent = p.completed(previousCount);
  const now = performance.now();
  for (const { card, id, nextId } of rows.toReversed()) {
    card.removeAttribute('data-task');
    card.dataset.heldTask = id;
    card.inert = true;
    card.classList.remove('task-completing', 'task-reopening');
    card.classList.add(completed ? 'task-completing' : 'task-reopening');
    card.dataset.tickAt ??= String(now + (delays.get(id) ?? 0));
    card.style.setProperty('--cascade', `${Number(card.dataset.tickAt) - now}ms`);
    const checkbox = /** @type {HTMLInputElement | null} */ (card.querySelector('[data-action="task.toggle"]'));
    if (checkbox) checkbox.checked = completed;
    insertBeforeItem(source, card, (nextId ? anchors.get(nextId) : null) ?? null);
    anchors.set(id, card);
  }
  const relocated = relocating
    .map(({ id }) => /** @type {HTMLElement | null} */ (completedList.querySelector(`[data-task="${CSS.escape(id)}"]`)))
    .filter((/** @type {HTMLElement | null} */ el) => Boolean(el));
  for (const card of /** @type {HTMLElement[]} */ (relocated)) {
    card.hidden = true;
    typedDestinations.push(card);
  }
  const completedAnchors = new Map(
    /** @type {HTMLElement[]} */ ([...completedList.children]).map(card => [card.dataset.task, card]),
  );
  for (const { card, id, nextId } of relocating.toReversed()) {
    card.removeAttribute('data-task');
    card.dataset.heldTask = id;
    card.inert = true;
    completedList.insertBefore(card, (nextId ? completedAnchors.get(nextId) : null) ?? null);
    completedAnchors.set(id, card);
  }

  const tickDelay = 600 + Math.max(0, ...delays.values());
  const delay = Math.max(run ? Math.max(tickDelay, RUN_HOLD) : tickDelay, hold);
  const moveAt = now + delay;
  extendTaskMotion?.(moveAt + 2 * TASK_MOVE_DURATION);
  const outgoing = [...rows, ...relocating].map(({ card }) => card);
  const animations = lastReopening
    ? outgoing.map(card => card.animate([{ opacity: 1 }, { opacity: 0 }], { ...taskMoveTiming, delay }))
    : animateTaskRows(outgoing, false, delay);
  const showsOpen = () => Boolean(activeList.querySelector('[data-task]:not([hidden]),.task-draft'));
  const emptying = completed && !showsOpen();
  const filling = !completed && !showsOpen();
  const emptyingCards = /** @type {HTMLElement[]} */ ([...activeList.querySelectorAll(':scope > .list-card-tasks')])
    .filter(card => !card.querySelector('[data-task]:not([hidden]),.task-draft'));
  for (const card of completed ? emptyingCards : []) {
    animations.push(card.animate([{ paddingBlock: getComputedStyle(card).paddingBlock }, { paddingBlock: '0px' }],
      { ...taskMoveTiming, delay }));
  }
  if (emptying && !firstCompletion) {
    animations.push(container.animate([{ marginTop: getComputedStyle(container).marginTop }, { marginTop: '0px' }],
      { ...taskMoveTiming, delay }));
  }
  if (firstCompletion || lastReopening) {
    container.classList.add('is-moving');
    const expanded = { gridTemplateRows: 'minmax(0,1fr)', marginTop: emptying ? '0px' : getComputedStyle(container).marginTop };
    const collapsed = { gridTemplateRows: 'minmax(0,0fr)', marginTop: '0px' };
    animations.push(container.animate(firstCompletion ? [collapsed, expanded] : [expanded, collapsed], { ...taskMoveTiming, delay }));
  }
  const listBody = /** @type {HTMLElement} */ (list.querySelector('.list-body'));
  listBody.scrollTop = scrollTop;

  let active = true;
  function placeDestinations() {
    for (const card of outgoing) card.remove();
    syncListCards(activeList);
    for (const card of typedDestinations) card.hidden = false;
    label.textContent = p.completed(completedCount);
    if (lastReopening) section.open = false;
    container.classList.remove('is-moving');
  }
  const settle = () => {
    if (!active) return;
    active = false;
    onClearSettle?.(settle);
    placeDestinations();
    for (const animation of animations) animation.cancel();
  };
  settle.holds = (/** @type {string} */ id, /** @type {Element | null} */ parent) =>
    completed && id === listId && parent === source && source.isConnected && performance.now() < moveAt;
  settle.keep = () => {
    if (!active) return;
    active = false;
    onClearSettle?.(settle);
    for (const animation of animations) animation.cancel();
  };
  settle.destinations = typedDestinations;

  void Promise.allSettled(animations.map(animation => animation.finished)).then(async () => {
    if (!active) return;
    placeDestinations();
    if ((!completed || section.open) && !firstCompletion && !reduce.matches) {
      const arriving = animateTaskRows(typedDestinations, true);
      if (filling) {
        const fillingCards = new Set(typedDestinations.map(card => card.closest('.list-card-tasks')).filter(Boolean));
        for (const card of /** @type {Set<HTMLElement>} */ (fillingCards)) {
          arriving.push(card.animate([{ paddingBlock: '0px' }, { paddingBlock: getComputedStyle(card).paddingBlock }], taskMoveTiming));
        }
        if (!lastReopening) {
          arriving.push(container.animate([{ marginTop: '0px' }, { marginTop: getComputedStyle(container).marginTop }], taskMoveTiming));
        }
      }
      animations.push(...arriving);
      await Promise.allSettled(arriving.map(animation => animation.finished));
    }
    if (!active) return;
    settle();
    if (!completed && doc.activeElement === doc.body) {
      const checkbox = /** @type {HTMLElement | null} */ (target.querySelector(`[data-task="${CSS.escape(taskId)}"] input`));
      if (checkbox) {
        checkbox.focus({ preventScroll: true });
        checkbox.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: reduce.matches ? 'instant' : 'smooth' });
      }
    }
  });
  return settle;
}
