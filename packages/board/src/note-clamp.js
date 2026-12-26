// Dynamic clamping for the notes in a list: when a list has room, notes show more lines (or all of their text)
// and single-image notes show more of their picture (up to the card cap) instead of staying clamped at the
// default limit and leaving empty space below them.

/**
 * @typedef {{ kind: 'text', height: number } | { kind: 'image', height: number, minHeight: number }} ClampBlock
 * @typedef {{ kind: 'text', el: HTMLElement } | { kind: 'image', el: HTMLElement, minHeight: number }} ClampEntry
 */

/**
 * Distributes the vertical space available in a list with notes across its flexible note blocks
 * (text blocks and single-image blocks). Short blocks stay unclamped (`null`); taller blocks share
 * the remaining budget equally down to their minimum (`minLines` for text, `minHeight` px for images).
 * If everything fits unclamped, every block gets `null`.
 * @param {{
 *   budget: number,
 *   totalHeight: number,
 *   blocks: ClampBlock[],
 *   lineHeight: number,
 *   minLines: number,
 * }} input
 * @returns {Array<number | null>}
 */
export function allocateNoteBlocks({ budget, totalHeight, blocks, lineHeight, minLines }) {
  if (!blocks.length) return [];
  const minFor = (/** @type {ClampBlock} */ block) => (block.kind === 'image' ? block.minHeight : minLines);
  if (budget <= 0 || lineHeight <= 0) return blocks.map(minFor);
  if (totalHeight <= budget) return blocks.map(() => null);

  let totalFlexible = 0;
  for (const block of blocks) totalFlexible += block.height;
  let remainingBudget = budget - (totalHeight - totalFlexible);
  if (remainingBudget <= 0) return blocks.map(minFor);

  const sorted = blocks
    .map((block, index) => ({ block, index }))
    .sort((a, b) => a.block.height - b.block.height);
  /** @type {Array<number | null>} */
  const allocations = new Array(blocks.length).fill(null);
  let remainingCount = sorted.length;

  for (let i = 0; i < sorted.length; i++) {
    const { block, index } = sorted[i];
    const fairShare = remainingBudget / remainingCount;
    if (block.height <= fairShare) {
      allocations[index] = null;
      remainingBudget -= block.height;
      remainingCount--;
    } else {
      for (let j = i; j < sorted.length; j++) {
        const target = sorted[j];
        allocations[target.index] = target.block.kind === 'image'
          ? Math.max(target.block.minHeight, Math.floor(fairShare))
          : Math.max(minLines, Math.floor(fairShare / lineHeight));
      }
      break;
    }
  }
  return allocations;
}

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
  return allocateNoteBlocks({
    budget,
    totalHeight,
    blocks: notes.map(note => ({ kind: 'text', height: note.height })),
    lineHeight,
    minLines,
  });
}

/**
 * Applies `allocations` to `.note-text-lines` and single-image `.task-image` elements,
 * returning whether any element changed.
 * @param {ClampEntry[]} entries
 * @param {Array<number | null>} allocations
 */
function applyNoteBlocks(entries, allocations) {
  let changed = false;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const el = entry.el;
    const limit = allocations[i];
    if (entry.kind === 'image') {
      if (limit === null) {
        if (el.style.getPropertyValue('--note-image-height')) {
          el.style.removeProperty('--note-image-height');
          changed = true;
        }
        if (!el.hasAttribute('data-unclamped')) {
          el.setAttribute('data-unclamped', '');
          changed = true;
        }
      } else if (limit <= entry.minHeight) {
        if (el.hasAttribute('data-unclamped')) {
          el.removeAttribute('data-unclamped');
          changed = true;
        }
        if (el.style.getPropertyValue('--note-image-height')) {
          el.style.removeProperty('--note-image-height');
          changed = true;
        }
      } else {
        if (el.hasAttribute('data-unclamped')) {
          el.removeAttribute('data-unclamped');
          changed = true;
        }
        const next = `${limit}px`;
        if (el.style.getPropertyValue('--note-image-height') !== next) {
          el.style.setProperty('--note-image-height', next);
          changed = true;
        }
      }
      continue;
    }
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
 * Measures all eligible lists with notes in one batched pass, then applies per-note text and
 * single-image clamps so lists use available vertical room without forcing scroll. Returns the
 * set of `.list-content` elements whose clamp styles actually changed.
 * @param {HTMLElement[]} bodies
 * @returns {Set<HTMLElement>}
 */
export function updateNoteClamps(bodies) {
  /** @type {Set<HTMLElement>} */
  const changedContents = new Set();
  if (!bodies.length || document.body.classList.contains('has-task-drag-ghost')) return changedContents;

  /** @type {Array<{ list: HTMLElement, body: HTMLElement, content: HTMLElement, textElements: HTMLElement[], imageElements: HTMLElement[] }>} */
  const targets = [];
  for (const body of bodies) {
    const list = body.parentElement;
    // Only a list holding notes has notes to clamp.
    if (!list?.querySelector('.task-list .note')) continue;
    if (list.querySelector('.note-editing, .task-draft')) continue;
    const content = /** @type {HTMLElement | null} */ (body.querySelector('.list-content'));
    if (!content) continue;
    const textElements = /** @type {HTMLElement[]} */ (
      [...content.querySelectorAll('.task.note:not(.task-drop-placeholder) .note-text-lines')]
        .filter(el => el.childElementCount > 0)
    );
    const imageElements = /** @type {HTMLElement[]} */ (
      [...content.querySelectorAll('.task.note:not(.task-drop-placeholder) .task-images[data-count="1"] .task-image')]
    );
    if (!textElements.length && !imageElements.length) continue;
    targets.push({ list, body, content, textElements, imageElements });
  }
  if (!targets.length) return changedContents;

  // Phase 0: fast-path bailout when a list already overflows its budget while every flexible
  // note block is already at its minimum clamp. Unclamping cannot change any allocation.
  const measureTargets = [];
  for (const target of targets) {
    const { body, content, textElements, imageElements } = target;
    const bodyStyle = getComputedStyle(body);
    const endGap = parseFloat(bodyStyle.getPropertyValue('--list-end-gap')) || 0;
    const paddingBottom = Math.max(0, parseFloat(bodyStyle.paddingBottom) - endGap);
    const budget = body.clientHeight - paddingBottom;
    if (content.offsetHeight > budget) {
      const card = (textElements[0] ?? imageElements[0]).closest('.task.note');
      const cardStyle = card ? getComputedStyle(card) : null;
      const minLines = (cardStyle && parseInt(cardStyle.getPropertyValue('--note-text-lines'), 10)) || 6;
      const allTextAtMin = textElements.every(el => {
        if (el.hasAttribute('data-unclamped')) return false;
        const inline = el.style.getPropertyValue('--note-text-lines');
        return !inline || parseInt(inline, 10) <= minLines;
      });
      const allImagesAtMin = imageElements.every(el =>
        !el.hasAttribute('data-unclamped') && !el.style.getPropertyValue('--note-image-height')
      );
      if (allTextAtMin && allImagesAtMin) continue;
    }
    measureTargets.push(target);
  }
  if (!measureTargets.length) return changedContents;

  // Pass 1: unclamp all target lists together so we pay only one layout to measure natural heights.
  for (const { list } of measureTargets) list.classList.add('notes-measuring');
  const measurements = measureTargets.map(target => {
    const { body, content, textElements, imageElements } = target;
    const bodyStyle = getComputedStyle(body);
    const endGap = parseFloat(bodyStyle.getPropertyValue('--list-end-gap')) || 0;
    const paddingBottom = Math.max(0, parseFloat(bodyStyle.paddingBottom) - endGap);
    const budget = body.clientHeight - paddingBottom;
    const totalHeight = content.offsetHeight;
    const card = (textElements[0] ?? imageElements[0]).closest('.task.note');
    const cardStyle = card ? getComputedStyle(card) : null;
    const detailLineHeight = (cardStyle && parseFloat(cardStyle.getPropertyValue('--task-detail-line-height'))) || 16;
    const lineHeight = textElements.length
      ? (parseFloat(getComputedStyle(textElements[0]).lineHeight) || detailLineHeight)
      : detailLineHeight;
    const minLines = (cardStyle && parseInt(cardStyle.getPropertyValue('--note-text-lines'), 10)) || 6;
    const minImageHeight = Math.round(6 * detailLineHeight);
    /** @type {ClampEntry[]} */
    const entries = [];
    /** @type {ClampBlock[]} */
    const blocks = [];
    for (const el of textElements) {
      entries.push({ kind: 'text', el });
      blocks.push({ kind: 'text', height: el.offsetHeight });
    }
    for (const el of imageElements) {
      entries.push({ kind: 'image', el, minHeight: minImageHeight });
      blocks.push({ kind: 'image', height: el.offsetHeight, minHeight: minImageHeight });
    }
    return { ...target, budget, totalHeight, lineHeight, minLines, entries, blocks };
  });
  for (const { list } of measureTargets) list.classList.remove('notes-measuring');

  // Pass 2: compute and apply allocations.
  /** @type {Array<{ content: HTMLElement, entries: ClampEntry[], blocks: ClampBlock[], allocations: Array<number | null>, budget: number, lineHeight: number, minLines: number }>} */
  const trimCandidates = [];
  for (const item of measurements) {
    const allocations = allocateNoteBlocks(item);
    if (applyNoteBlocks(item.entries, allocations)) changedContents.add(item.content);
    const hasTrimmable = allocations.some((limit, index) => {
      if (limit === null) return false;
      const entry = item.entries[index];
      return limit > (entry.kind === 'image' ? entry.minHeight : item.minLines);
    });
    if (hasTrimmable) {
      trimCandidates.push({
        content: item.content,
        entries: item.entries,
        blocks: item.blocks,
        allocations,
        budget: item.budget,
        lineHeight: item.lineHeight,
        minLines: item.minLines,
      });
    }
  }

  // Pass 3: multi-paragraph notes have extra paragraph gaps inside their clamped lines, which can
  // overshoot `budget` by a few pixels. Trim clamped blocks above their minimum until the list fits.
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
        const entry = item.entries[j];
        const min = entry.kind === 'image' ? entry.minHeight : item.minLines;
        if (limit !== null && limit > min) clamped.push(j);
      }
      if (!clamped.length) {
        trimCandidates.splice(i, 1);
        continue;
      }
      if (overflow <= item.lineHeight && clamped.length > 1) {
        // Trim one step from the tallest clamped block to clear a small overshoot.
        let tallest = clamped[0];
        for (const index of clamped) {
          if (item.blocks[index].height > item.blocks[tallest].height) tallest = index;
        }
        const entry = item.entries[tallest];
        const current = /** @type {number} */ (item.allocations[tallest]);
        item.allocations[tallest] = entry.kind === 'image'
          ? Math.max(entry.minHeight, current - Math.ceil(overflow))
          : current - 1;
      } else {
        const perBlockPx = Math.ceil(overflow / clamped.length);
        for (const index of clamped) {
          const entry = item.entries[index];
          const current = /** @type {number} */ (item.allocations[index]);
          if (entry.kind === 'image') {
            item.allocations[index] = Math.max(entry.minHeight, current - perBlockPx);
          } else {
            const step = Math.max(1, Math.ceil(perBlockPx / item.lineHeight));
            item.allocations[index] = Math.max(item.minLines, current - step);
          }
        }
      }
      if (applyNoteBlocks(item.entries, item.allocations)) {
        changedContents.add(item.content);
        anyTrimmed = true;
      }
    }
    if (!anyTrimmed) break;
  }

  return changedContents;
}
