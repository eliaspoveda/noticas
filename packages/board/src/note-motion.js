// A note's card shows its blank lines as small gaps between paragraphs, while its text field, as it is edited in
// place, shows them as written. As one becomes the other the paragraphs glide apart or together and the text
// grows or shrinks to its new height, so the lines are followed rather than jumping.
import { inlineEditCloseTiming, inlineEditTiming, reduce } from './board-motion.js';

const BLANK_LINES = /(\n(?:[ \t]*\n)+)/;

// A copy of the field's text laid out as the field lays it out, with each paragraph the card shows in a box of its
// own, so where each starts can be measured and moved.
function layOutLikeField(field, input) {
  const style = getComputedStyle(input);
  const lineHeight = parseFloat(style.lineHeight);
  const copy = document.createElement('div');
  copy.setAttribute('aria-hidden', 'true');
  copy.className = 'note-text-glide';
  const fieldBox = field.getBoundingClientRect(), inputBox = input.getBoundingClientRect();
  Object.assign(copy.style, {
    position: 'absolute', insetBlockStart: `${inputBox.top - fieldBox.top - field.clientTop}px`,
    insetInlineStart: `${inputBox.left - fieldBox.left - field.clientLeft}px`, inlineSize: `${inputBox.width}px`,
    boxSizing: 'border-box', margin: '0', pointerEvents: 'none', whiteSpace: 'pre-wrap',
    font: style.font, letterSpacing: style.letterSpacing, wordSpacing: style.wordSpacing, tabSize: style.tabSize,
    overflowWrap: style.overflowWrap, wordBreak: style.wordBreak, color: style.color,
    paddingBlock: style.paddingBlock, paddingInline: style.paddingInline,
    borderStyle: 'solid', borderColor: 'transparent', borderWidth: style.borderWidth,
  });
  const paragraphs = [];
  input.value.split(BLANK_LINES).forEach((part, index) => {
    const box = document.createElement('div');
    if (index % 2) {
      // The line break that ends the paragraph before, then one line for each blank line.
      box.style.blockSize = `${(part.split('\n').length - 2) * lineHeight}px`;
    } else {
      box.style.minBlockSize = `${lineHeight}px`;
      box.textContent = part;
      if (part.trim()) paragraphs.push(box);
    }
    copy.append(box);
  });
  field.append(copy);
  return { copy, paragraphs };
}

const topsFrom = (elements, origin) => elements.map(element => element.getBoundingClientRect().top - origin);

const cardText = card => card?.querySelector('.task-text>.note-text, .task-title>.note-text');
const offset = (element, card) => element.getBoundingClientRect().top - card.getBoundingClientRect().top;

// Where the note's images start, or its fields end when it has none: what is above may change height as the note
// opens or closes, and this is where the difference shows.
function contentEnd(card) {
  const text = card.querySelector('.task-text');
  const strip = text.querySelector(':scope>.task-images');
  return (strip ? strip.getBoundingClientRect().top : text.getBoundingClientRect().bottom) - card.getBoundingClientRect().top;
}

// What is under the note's images, as the tools while it is edited.
function spaceBelowImages(card) {
  const text = card.querySelector('.task-text');
  const strip = text.querySelector(':scope>.task-images');
  return strip ? text.getBoundingClientRect().bottom - strip.getBoundingClientRect().bottom : 0;
}

// A moment's space that closes up, put before `next` in the note's text, or at its end.
function shrinkSpace(text, gap, next = null, timing = inlineEditTiming) {
  const spacer = document.createElement('div');
  spacer.setAttribute('aria-hidden', 'true');
  text.insertBefore(spacer, next);
  const remove = () => spacer.remove();
  spacer.animate({ blockSize: [`${gap}px`, '0px'] }, timing).finished.then(remove, remove);
}

// Space that went at once, such as a field left empty, stays for a moment above the images and closes up, so they
// and the card's edge move instead of jumping. Measured after the other animations have started.
function closeGap(card, before, timing = inlineEditTiming) {
  const gap = before - contentEnd(card);
  const text = card.querySelector('.task-text');
  if (gap >= .5) shrinkSpace(text, gap, text.querySelector(':scope>.task-images'), timing);
}

// The same for space that went from under the images, as the tools do as an edit closes.
function closeGapBelow(card, before, timing = inlineEditTiming) {
  const gap = before - spaceBelowImages(card);
  if (gap >= .5) shrinkSpace(card.querySelector('.task-text'), gap, null, timing);
}

// Where a note's card shows its title and paragraphs, before it becomes fields.
export function captureNoteCard(card) {
  if (reduce.matches) return null;
  const text = cardText(card);
  return {
    end: contentEnd(card),
    hadTitle: !!card.querySelector('.task-title>h3'),
    text: text && text.querySelector('.note-paragraph') ? {
      top: offset(text, card), height: text.getBoundingClientRect().height,
      margin: parseFloat(getComputedStyle(text).marginBlockStart),
      tops: topsFrom([...text.querySelectorAll('.note-paragraph')], text.getBoundingClientRect().top),
    } : null,
  };
}

// Where the fields show the note, before it goes back to its card.
export function captureNoteField(card, field, input) {
  if (reduce.matches) return null;
  const tools = card.querySelector(':scope>.task-edit-tools');
  const toolsHeight = tools
    ? tools.getBoundingClientRect().height + parseFloat(getComputedStyle(tools).marginBlockStart)
    : 0;
  const toolsGhost = tools && toolsHeight >= 0.5 ? tools.cloneNode(true) : null;
  const before = { end: contentEnd(card), below: spaceBelowImages(card), toolsHeight, toolsGhost, text: null };
  if (input.value.trim()) {
    const { copy, paragraphs } = layOutLikeField(field, input);
    before.text = {
      top: offset(field, card), height: field.getBoundingClientRect().height,
      tops: topsFrom(paragraphs, field.getBoundingClientRect().top),
    };
    copy.remove();
  }
  return before;
}

// A paragraph with no place to come from, cut off below the card's last line, moves with the last that had one.
function shifts(from, to) {
  let last = 0;
  return to.map((top, index) => {
    if (index < from.length) last = from[index] - top;
    return last;
  });
}

function growField(field, from, timing) {
  const to = field.getBoundingClientRect().height;
  if (Math.abs(from - to) < .5) return null;
  return field.animate([{ blockSize: `${from}px`, overflow: 'clip' }, { blockSize: `${to}px`, overflow: 'clip' }], timing);
}

// A field the card didn't show, a title, description or toolbar, expands smoothly and then gently fades in once open.
function openField(field) {
  const { blockSize, marginBlockStart } = getComputedStyle(field);
  const expand = field.animate([
    { blockSize: '0px', marginBlockStart: '0px', overflow: 'clip' },
    { blockSize, marginBlockStart, overflow: 'clip' },
  ], { duration: 220, easing: inlineEditTiming.easing });
  const fade = field.animate([
    { opacity: 0 },
    { opacity: 1 },
  ], { duration: 150, delay: 90, easing: 'ease-in-out', fill: 'backwards' });
  return { cancel() { expand.cancel(); fade.cancel(); } };
}

// The card has become fields. One the card didn't show opens out, moving what is below it along. The text field's
// paragraphs glide from where the card showed them: a copy of the field's text glides into place over the field,
// which shows its own text, and its caret, once the copy has arrived. Typing ends the glide at once.
export function glideNoteIntoField(card, titleField, field, input, before) {
  if (!before || reduce.matches) return;
  const animations = [];
  if (!before.hadTitle) animations.push(openField(titleField));
  // The tools under the fields, Add image, open out the same way, so the card grows to them instead of jumping.
  const tools = card.querySelector(':scope>.task-edit-tools');
  if (tools) animations.push(openField(tools));
  if (!before.text) {
    animations.push(openField(field));
    closeGap(card, before.end);
    return;
  }
  const margin = parseFloat(getComputedStyle(field).marginBlockStart);
  if (Math.abs(margin - before.text.margin) >= .5) {
    animations.push(field.animate({ marginBlockStart: [`${before.text.margin}px`, `${margin}px`] }, inlineEditTiming));
  }
  const { copy, paragraphs } = layOutLikeField(field, input);
  const moves = shifts(before.text.tops, topsFrom(paragraphs, field.getBoundingClientRect().top));
  const glides = paragraphs.map((paragraph, index) => Math.abs(moves[index]) >= .5
    && paragraph.animate({ translate: [`0 ${moves[index]}px`, '0 0'] }, inlineEditTiming)).filter(Boolean);
  const grow = growField(field, before.text.height, inlineEditTiming);
  if (grow) glides.push(grow);
  closeGap(card, before.end);
  if (!glides.length) {
    copy.remove();
    return;
  }
  const caretColor = getComputedStyle(input).caretColor;
  glides.push(input.animate({ color: ['transparent', 'transparent'], caretColor: [caretColor, caretColor] }, inlineEditTiming));
  const end = () => {
    for (const animation of glides) animation.cancel();
    copy.remove();
    input.removeEventListener('input', end);
  };
  input.addEventListener('input', end);
  void Promise.all(glides.map(animation => animation.finished)).then(end, () => {});
}

// A new note's words start at the left edge its draft showed them at.
export function glideTextAcross(card, left) {
  if (reduce.matches) return;
  const text = card.querySelector('.task-text');
  const shift = left - text.getBoundingClientRect().left;
  if (Math.abs(shift) >= .5) text.animate({ translate: [`${shift}px 0`, '0 0'] }, inlineEditCloseTiming);
}

// The fields have gone back to the card: its paragraphs glide together from where the field showed them, the text
// shrinks to the lines the card shows, and the space of a field left empty, a title or a description, closes up
// above the note's images.
export function glideNoteIntoCard(card, before) {
  if (!card || !before || reduce.matches) return;
  const text = cardText(card);
  if (text && before.text) {
    const paragraphs = [...text.querySelectorAll('.note-paragraph')];
    const moves = shifts(before.text.tops, topsFrom(paragraphs, text.getBoundingClientRect().top));
    paragraphs.forEach((paragraph, index) => {
      if (Math.abs(moves[index]) >= .5) paragraph.animate({ translate: [`0 ${moves[index]}px`, '0 0'] }, inlineEditCloseTiming);
    });
    // Text that loses the title above it starts where it was and moves up into the title's place.
    const margin = parseFloat(getComputedStyle(text).marginBlockStart);
    const drop = before.text.top - offset(text, card);
    if (Math.abs(drop) >= .5) text.animate({ marginBlockStart: [`${margin + drop}px`, `${margin}px`] }, inlineEditCloseTiming);
    // The lines past the card's last one stay in view until the text has shrunk past them.
    const lines = text.querySelector('.note-text-lines');
    if (growField(text, before.text.height, inlineEditCloseTiming) && lines) {
      lines.animate({ overflow: ['visible', 'visible'] }, inlineEditCloseTiming);
    }
  }
  closeGap(card, before.end, inlineEditCloseTiming);
  closeGapBelow(card, before.below, inlineEditCloseTiming);
  if (before.toolsHeight >= 0.5) {
    const spacer = document.createElement('div');
    spacer.setAttribute('aria-hidden', 'true');
    Object.assign(spacer.style, { gridColumn: '1 / -1', overflow: 'clip', pointerEvents: 'none' });
    if (before.toolsGhost) {
      before.toolsGhost.setAttribute('inert', '');
      spacer.append(before.toolsGhost);
      before.toolsGhost.animate({ opacity: [1, 0] }, { duration: 120, easing: 'ease-in', fill: 'forwards' });
    }
    card.append(spacer);
    const remove = () => spacer.remove();
    spacer.animate({ blockSize: [`${before.toolsHeight}px`, '0px'] },
      { duration: 220, easing: inlineEditTiming.easing }).finished.then(remove, remove);
  }
}
