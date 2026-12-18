// Animation helpers for the board. They only measure and animate the elements they are given,
// so they hold no board state.
import { inlineSubtasksHTML } from './view.js';
import { ease, easeMove } from './motion.js';

export const reduce = matchMedia('(prefers-reduced-motion: reduce)');
export const listFadeDuration = 180;
export const listSlideTiming = { duration: 460, easing: 'ease-in-out' };
export const inlineEditTiming = { duration: 200, easing: ease };
// Collapsing an inline edit resizes the card back to its resting shape on the board, so it eases at both ends.
export const inlineEditCloseTiming = { duration: 220, easing: easeMove, id: 'inline-edit-close' };
// A deleted task fades out, its space stays empty for a moment, and then the tasks below slide up into it.
// A deleted task's row slides away and fades; the delete sound in sounds.js lasts as long.
export const taskDeleteFade = { duration: 220, easing: 'ease-out' };
export const taskDeleteGap = 160;
export const taskDeleteSlide = { duration: 320, easing: ease };
// Deleted from its open page on a phone, a task or note waits for the page to close and the list to be seen for a
// moment before its row goes, so the two don't happen at once.
export const taskDeleteAfterPage = 120;
export const taskMoveTiming = { duration: 260, easing: easeMove, fill: 'both' };

// A new subtask line grows in from nothing, so its editor gets taller smoothly instead of jumping. Its min-height is
// lifted while it grows, so a line with one, such as Add subtask on a task's page, grows too instead of popping in.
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
const stripKey = button => button.matches('.list-tab') ? button.dataset.id : button.dataset.action;

export function captureListTabs(strip) {
  const selected = strip.querySelector('.list-tab[aria-current]');
  const indicator = selected?.querySelector('.list-tab-indicator');
  return {
    bounds: strip.getBoundingClientRect(),
    scrollLeft: strip.scrollLeft,
    indicator: indicator?.getBoundingClientRect(),
    selectedId: selected?.dataset.id,
    indicatorOpacity: indicator && Number(getComputedStyle(indicator).opacity) * Number(getComputedStyle(selected).opacity),
    buttons: new Map(Array.from(strip.children, button => [stripKey(button), button.getBoundingClientRect().left])),
  };
}

export function slideListTabs(strip, before, restoringId, fadedTabId) {
  const selected = strip.querySelector('.list-tab[aria-current]');
  const marker = selected?.querySelector('.list-tab-indicator');
  const target = marker?.getBoundingClientRect();
  const animations = [];
  let moved = false;
  let selectedShift = 0;
  for (const button of strip.children) {
    const oldLeft = before.buttons.get(stripKey(button));
    if (oldLeft === undefined || stripKey(button) === restoringId) continue;
    const shift = oldLeft - button.getBoundingClientRect().left;
    if (button === selected) selectedShift = shift;
    if (shift) {
      animations.push(button.animate({ translate: [`${shift}px`, '0px'] }, listSlideTiming));
      moved = true;
    }
  }
  if (before.indicator?.width && target?.width) {
    // The selected tab may be sliding under the indicator at the same time.
    const shift = before.indicator.left - target.left - selectedShift;
    const scale = before.indicator.width / target.width;
    const opacity = before.selectedId === fadedTabId ? 0 : before.indicatorOpacity;
    const moves = shift !== 0 || scale !== 1;
    if (moves || opacity !== 1) animations.push(marker.animate({
      transform: [`translateX(${shift}px) scaleX(${scale})`, 'none'],
      opacity: [opacity, 1],
    }, moves || fadedTabId ? listSlideTiming : { duration: listFadeDuration, easing: 'ease-in' }));
    moved ||= moves;
  }
  return { moved, animations };
}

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

export function inlineDetailsLayout(field, text = field) {
  const { marginBlockStart } = getComputedStyle(field);
  const { fontSize, lineHeight, height, paddingBlock } = getComputedStyle(text);
  return { marginBlockStart, fontSize, lineHeight, height, paddingBlock };
}

export function animateInlineDetails(field, input, before) {
  if (!before) return () => {};
  const { marginBlockStart, ...textStyle } = before;
  // Animate the occupied space so the rows and list edge below follow the field.
  const spacing = field.animate([{ marginBlockStart }, {}], inlineEditTiming);
  const text = input.animate([textStyle, {}], inlineEditTiming);
  return () => { spacing.cancel(); text.cancel(); };
}

function animateClosingInlinePanel(panel, height) {
  const track = 'minmax(0,1fr)';
  return panel.animate([
    { height: `${height}px`, opacity: 1, gridTemplateRows: track },
    { height: '0px', opacity: 0, gridTemplateRows: track },
  ], inlineEditCloseTiming);
}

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
    animateClosingInlinePanel(card.querySelector('.task-details-prompt'), height);
  }
}

// While a card is edited its reminder shows in the reminder row; otherwise as a chip under the
// text. The two glide into each other's place, bell to bell, and the row skips its own open and
// close motion, because the chip already took about the same space.
export function reminderPill(card) {
  const row = card.querySelector(':scope>.task-reminder-prompt .task-reminder-row');
  return row?.querySelector(':scope>.has-value') ? row : null;
}

export function holdReminderRow(card, hold) {
  card.querySelector(':scope>.task-reminder-prompt')?.classList.toggle('is-instant', hold);
}

/** Moves `element` from where `anchor`, inside it, was at `before`. */
export function glideFrom(element, before, anchor = element) {
  if (!element || !before) return;
  const after = anchor.getBoundingClientRect();
  const x = before.left - after.left, y = before.top - after.top;
  if (Math.abs(x) < .5 && Math.abs(y) < .5) return;
  element.animate({ translate: [`${x}px ${y}px`, '0 0'] }, inlineEditTiming);
}

export function collapseInlinePanel(panel, onCollapsed) {
  panel.inert = true;
  const gridTransition = () => panel.getAnimations().find(animation => animation.transitionProperty === 'grid-template-rows');
  const collapse = !reduce.matches && gridTransition();
  const finish = () => { if (panel.inert) onCollapsed(); };
  if (collapse) collapse.finished.then(finish, () => { if (!gridTransition()) finish(); });
  else finish();
}

export function animateSavedTaskDraft(card, last, before) {
  animateClosedInlineDetails(card, before.details);
  if (card !== last) {
    const firstChild = card.nextElementSibling;
    const firstChildTop = firstChild.querySelector('h3').getBoundingClientRect().top;
    const shift = before.firstChildTop - firstChildTop;
    if (shift > 0) card.animate({ marginBlockEnd: [`${shift}px`, '0px'] }, inlineEditTiming);
  }
  const savedHeight = last.getBoundingClientRect().bottom - card.getBoundingClientRect().top;
  const remaining = before.height - savedHeight;
  if (remaining < .5) return;
  // The saved rows are already in place. Collapse only the remaining draft space.
  last.insertAdjacentHTML('afterend', inlineSubtasksHTML);
  const panel = last.nextElementSibling;
  panel.inert = true;
  panel.querySelector('.task-subtask-inputs').append(before.sparePrompt);
  const closing = animateClosingInlinePanel(panel, remaining);
  const shift = before.spareTop - before.sparePrompt.getBoundingClientRect().top;
  before.sparePrompt.animate({ translate: [`0 ${shift}px`, 'none'] }, inlineEditTiming);
  const remove = () => { if (panel.inert) panel.remove(); };
  void closing.finished.then(remove, remove);
}

export function animateTaskRows(cards, entering, delay = 0, timing = taskMoveTiming) {
  const heights = cards.map(card => card.getBoundingClientRect().height);
  return cards.map((card, index) => {
    // Change the occupied space and clip the row at the same rate.
    const collapsed = { marginBlockEnd: `-${heights[index]}px`, clipPath: 'inset(0 0 100%)' };
    const expanded = { marginBlockEnd: '0px', clipPath: 'inset(0)' };
    const frames = entering ? [collapsed, expanded] : [expanded, collapsed];
    return card.animate(frames, { ...timing, delay });
  });
}
