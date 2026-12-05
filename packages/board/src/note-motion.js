// A note's card shows its blank lines as small gaps between paragraphs, while its text field, as it is edited in
// place, shows them as written. As one becomes the other the paragraphs glide apart or together and the text
// grows or shrinks to its new height, so the lines are followed rather than jumping.
import { inlineEditTiming, reduce } from './board-motion.js';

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

// Where a note's card shows its title and paragraphs, before it becomes fields.
export function captureNoteCard(card) {
  if (reduce.matches) return null;
  const text = cardText(card);
  return {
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
  const before = { height: card.getBoundingClientRect().height, text: null };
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

// A field the card didn't show, a title or a description, opens out from nothing and fades in.
function openField(field) {
  const { blockSize, marginBlockStart } = getComputedStyle(field);
  return field.animate([
    { blockSize: '0px', marginBlockStart: '0px', opacity: 0, overflow: 'clip' },
    { blockSize, marginBlockStart, opacity: 1, overflow: 'clip' },
  ], inlineEditTiming);
}

// The card has become fields. One the card didn't show opens out, moving what is below it along. The text field's
// paragraphs glide from where the card showed them: a copy of the field's text glides into place over the field,
// which shows its own text, and its caret, once the copy has arrived. Typing ends the glide at once.
export function glideNoteIntoField(card, titleField, field, input, before) {
  if (!before || reduce.matches) return;
  const animations = [];
  if (!before.hadTitle) animations.push(openField(titleField));
  if (!before.text) {
    animations.push(openField(field));
    return;
  }
  const margin = parseFloat(getComputedStyle(field).marginBlockStart);
  if (Math.abs(margin - before.text.margin) >= .5) {
    animations.push(field.animate({ marginBlockStart: [`${before.text.margin}px`, `${margin}px`] }, inlineEditTiming));
  }
  const { copy, paragraphs } = layOutLikeField(field, input);
  const moves = shifts(before.text.tops, topsFrom(paragraphs, field.getBoundingClientRect().top));
  const glides = paragraphs.map((paragraph, index) => moves[index]
    && paragraph.animate({ translate: [`0 ${moves[index]}px`, '0 0'] }, inlineEditTiming)).filter(Boolean);
  const grow = growField(field, before.text.height, inlineEditTiming);
  if (grow) glides.push(grow);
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

// The fields have gone back to the card: its paragraphs glide together from where the field showed them, the text
// shrinks to the lines the card shows, and the space of a field left empty, a title or a description, closes up.
export function glideNoteIntoCard(card, before) {
  if (!card || !before || reduce.matches) return;
  const text = cardText(card);
  if (text && before.text) {
    const paragraphs = [...text.querySelectorAll('.note-paragraph')];
    const moves = shifts(before.text.tops, topsFrom(paragraphs, text.getBoundingClientRect().top));
    paragraphs.forEach((paragraph, index) => {
      if (moves[index]) paragraph.animate({ translate: [`0 ${moves[index]}px`, '0 0'] }, inlineEditTiming);
    });
    // Text that loses the title above it starts where it was and moves up into the title's place.
    const margin = parseFloat(getComputedStyle(text).marginBlockStart);
    const drop = before.text.top - offset(text, card);
    if (Math.abs(drop) >= .5) text.animate({ marginBlockStart: [`${margin + drop}px`, `${margin}px`] }, inlineEditTiming);
    // The lines past the card's last one stay in view until the text has shrunk past them.
    const lines = text.querySelector('.note-text-lines');
    if (growField(text, before.text.height, inlineEditTiming) && lines) {
      lines.animate({ overflow: ['visible', 'visible'] }, inlineEditTiming);
    }
  }
  // An empty description's space closes up under the card's last line.
  const left = before.height - card.getBoundingClientRect().height;
  if (left >= .5) {
    const padding = parseFloat(getComputedStyle(card).paddingBlockEnd);
    card.animate({ paddingBlockEnd: [`${padding + left}px`, `${padding}px`] }, inlineEditTiming);
  }
}
