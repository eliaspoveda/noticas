// A note's card shows its blank lines as small gaps between paragraphs, while its text field, as it is edited in
// place, shows them as written. As one becomes the other the paragraphs glide apart or together and the text
// grows or shrinks to its new height, so the lines are followed rather than jumping.
// Field and toolbar open/close motion is handled uniformly by CSS grid-template-rows transitions.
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

// Where a note's card shows its paragraphs, before it becomes fields.
export function captureNoteCard(card) {
  if (reduce.matches) return null;
  const text = cardText(card);
  if (!text?.querySelector('.note-paragraph')) return null;
  return {
    height: text.getBoundingClientRect().height,
    tops: topsFrom([...text.querySelectorAll('.note-paragraph')], text.getBoundingClientRect().top),
  };
}

// Where the text field shows the note's paragraphs, before it goes back to its card.
export function captureNoteField(field, input) {
  if (reduce.matches || !input.value.trim()) return null;
  const { copy, paragraphs } = layOutLikeField(field, input);
  const before = {
    height: field.getBoundingClientRect().height,
    tops: topsFrom(paragraphs, field.getBoundingClientRect().top),
  };
  copy.remove();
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

// The text field's paragraphs glide from where the card showed them: a copy of the field's text glides into place
// over the field, which shows its own text, and its caret, once the copy has arrived. Typing ends the glide at once.
export function glideNoteIntoField(field, input, before) {
  if (!before || reduce.matches) return;
  const { copy, paragraphs } = layOutLikeField(field, input);
  const moves = shifts(before.tops, topsFrom(paragraphs, field.getBoundingClientRect().top));
  const glides = paragraphs.map((paragraph, index) => Math.abs(moves[index]) >= .5
    && paragraph.animate({ translate: [`0 ${moves[index]}px`, '0 0'] }, inlineEditTiming)).filter(Boolean);
  const grow = growField(field, before.height, inlineEditTiming);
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

// The fields have gone back to the card: its paragraphs glide together from where the field showed them and the text
// shrinks to the lines the card shows.
export function glideNoteIntoCard(card, before) {
  if (!card || !before || reduce.matches) return;
  const text = cardText(card);
  if (!text) return;
  const paragraphs = [...text.querySelectorAll('.note-paragraph')];
  const moves = shifts(before.tops, topsFrom(paragraphs, text.getBoundingClientRect().top));
  paragraphs.forEach((paragraph, index) => {
    if (Math.abs(moves[index]) >= .5) paragraph.animate({ translate: [`0 ${moves[index]}px`, '0 0'] }, inlineEditCloseTiming);
  });
  // The lines past the card's last one stay in view until the text has shrunk past them.
  const lines = text.querySelector('.note-text-lines');
  if (growField(text, before.height, inlineEditCloseTiming) && lines) {
    lines.animate({ overflow: ['visible', 'visible'] }, inlineEditCloseTiming);
  }
}
