// Dynamic line clamping for the notes in a list: when a list has room, notes show more lines (or all of their text)
// instead of staying clamped at the default limit and leaving empty space below them.

/**
 * Distributes the vertical space available in a list with notes across its note cards' text blocks.
 * Short notes stay unclamped (`null`); taller notes share the remaining budget equally down to `minLines`.
 * If everything fits unclamped, every note gets `null`.
 * @param {{
 *   budget: number,
 *   totalHeight: number,
 *   notes: Array<{ height: number }>,
 *   lineHeight: number,
 *   minLines: number,
 * }} input
 * @returns {Array<number | null>}
 */
export function allocateNoteLines({ budget, totalHeight, notes, lineHeight, minLines }) {
  if (!notes.length) return [];
  if (budget <= 0 || lineHeight <= 0) return notes.map(() => minLines);
  if (totalHeight <= budget) return notes.map(() => null);

  let totalText = 0;
  for (const note of notes) totalText += note.height;
  let remainingBudget = budget - (totalHeight - totalText);
  if (remainingBudget <= 0) return notes.map(() => minLines);

  const sorted = notes
    .map((note, index) => ({ height: note.height, index }))
    .sort((a, b) => a.height - b.height);
  /** @type {Array<number | null>} */
  const allocations = new Array(notes.length).fill(null);
  let remainingCount = sorted.length;

  for (let i = 0; i < sorted.length; i++) {
    const note = sorted[i];
    const fairShare = remainingBudget / remainingCount;
    if (note.height <= fairShare) {
      allocations[note.index] = null;
      remainingBudget -= note.height;
      remainingCount--;
    } else {
      const limit = Math.max(minLines, Math.floor(fairShare / lineHeight));
      for (let j = i; j < sorted.length; j++) allocations[sorted[j].index] = limit;
      break;
    }
  }
  return allocations;
}

/**
 * Applies `allocations` to `.note-text-lines` elements and returns whether any element changed.
 * @param {HTMLElement[]} elements
 * @param {Array<number | null>} allocations
 */
function applyNoteLines(elements, allocations) {
  let changed = false;
  for (let i = 0; i < elements.length; i++) {
    const el = elements[i];
    const limit = allocations[i];
    if (limit === null) {
      if (el.style.getPropertyValue('--note-text-lines')) {
        el.style.removeProperty('--note-text-lines');
        changed = true;
      }
      if (!el.hasAttribute('data-unclamped')) {
        el.setAttribute('data-unclamped', '');
        changed = true;
      }
    } else {
      if (el.hasAttribute('data-unclamped')) {
        el.removeAttribute('data-unclamped');
        changed = true;
      }
      const next = String(limit);
      if (el.style.getPropertyValue('--note-text-lines') !== next) {
        el.style.setProperty('--note-text-lines', next);
        changed = true;
      }
    }
  }
  return changed;
}

/**
 * Measures all eligible lists with notes in one batched pass, then applies per-note line clamps so
 * lists use available vertical room without forcing scroll. Returns the set of `.list-content`
 * elements whose clamp styles actually changed.
 * @param {HTMLElement[]} bodies
 * @returns {Set<HTMLElement>}
 */
export function updateNoteClamps(bodies) {
  /** @type {Set<HTMLElement>} */
  const changedContents = new Set();
  if (!bodies.length || document.body.classList.contains('has-task-drag-ghost')) return changedContents;

  /** @type {Array<{ list: HTMLElement, body: HTMLElement, content: HTMLElement, elements: HTMLElement[] }>} */
  const targets = [];
  for (const body of bodies) {
    const list = body.parentElement;
    // Only a list holding notes has notes to clamp.
    if (!list?.querySelector('.task-list > .note')) continue;
    if (list.querySelector('.note-editing, .task-draft')) continue;
    const content = /** @type {HTMLElement | null} */ (body.querySelector('.list-content'));
    if (!content) continue;
    const elements = /** @type {HTMLElement[]} */ (
      [...content.querySelectorAll('.task.note:not(.task-drop-placeholder) .note-text-lines')]
        .filter(el => el.childElementCount > 0)
    );
    if (!elements.length) continue;
    targets.push({ list, body, content, elements });
  }
  if (!targets.length) return changedContents;

  // Pass 1: unclamp all target lists together so we pay only one layout to measure natural heights.
  for (const { list } of targets) list.classList.add('notes-measuring');
  const measurements = targets.map(target => {
    const { body, content, elements } = target;
    const bodyStyle = getComputedStyle(body);
    const endGap = parseFloat(bodyStyle.getPropertyValue('--list-end-gap')) || 0;
    const paddingBottom = Math.max(0, parseFloat(bodyStyle.paddingBottom) - endGap);
    const budget = body.clientHeight - paddingBottom;
    const totalHeight = content.offsetHeight;
    const first = elements[0];
    const lineHeight = parseFloat(getComputedStyle(first).lineHeight) || 16;
    const card = first.closest('.task.note');
    const minLines = (card && parseInt(getComputedStyle(card).getPropertyValue('--note-text-lines'), 10)) || 6;
    const notes = elements.map(el => ({ height: el.offsetHeight }));
    return { ...target, budget, totalHeight, lineHeight, minLines, notes };
  });
  for (const { list } of targets) list.classList.remove('notes-measuring');

  // Pass 2: compute and apply allocations.
  /** @type {Array<{ content: HTMLElement, elements: HTMLElement[], allocations: Array<number | null>, budget: number, lineHeight: number, minLines: number, notes: Array<{ height: number }> }>} */
  const trimCandidates = [];
  for (const item of measurements) {
    const allocations = allocateNoteLines(item);
    if (applyNoteLines(item.elements, allocations)) changedContents.add(item.content);
    if (allocations.some(limit => limit !== null && limit > item.minLines)) {
      trimCandidates.push({
        content: item.content,
        elements: item.elements,
        allocations,
        budget: item.budget,
        lineHeight: item.lineHeight,
        minLines: item.minLines,
        notes: item.notes,
      });
    }
  }

  // Pass 3: multi-paragraph notes have extra paragraph gaps inside their clamped lines, which can
  // overshoot `budget` by a few pixels. Trim clamped notes above `minLines` until the list fits.
  for (let pass = 0; pass < 3 && trimCandidates.length; pass++) {
    const overflows = trimCandidates.map(item => item.content.offsetHeight - item.budget);
    let anyTrimmed = false;
    for (let i = trimCandidates.length - 1; i >= 0; i--) {
      const overflow = overflows[i];
      if (overflow <= 0) {
        trimCandidates.splice(i, 1);
        continue;
      }
      const item = trimCandidates[i];
      const clamped = [];
      for (let j = 0; j < item.allocations.length; j++) {
        const limit = item.allocations[j];
        if (limit !== null && limit > item.minLines) clamped.push(j);
      }
      if (!clamped.length) {
        trimCandidates.splice(i, 1);
        continue;
      }
      if (overflow <= item.lineHeight && clamped.length > 1) {
        // Trim one line from the tallest clamped note to clear a small paragraph-gap overshoot.
        let tallest = clamped[0];
        for (const index of clamped) {
          if (item.notes[index].height > item.notes[tallest].height) tallest = index;
        }
        item.allocations[tallest] = /** @type {number} */ (item.allocations[tallest]) - 1;
      } else {
        const step = Math.max(1, Math.ceil(overflow / (clamped.length * item.lineHeight)));
        for (const index of clamped) {
          item.allocations[index] = Math.max(item.minLines, /** @type {number} */ (item.allocations[index]) - step);
        }
      }
      if (applyNoteLines(item.elements, item.allocations)) {
        changedContents.add(item.content);
        anyTrimmed = true;
      }
    }
    if (!anyTrimmed) break;
  }

  return changedContents;
}
