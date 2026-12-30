// Bullet lists in a note's text or a task's description. The text stays plain: a bullet is a "• " at the start of a line, so it reads the same
// in every app, in search, in backups and on the command line. In the editor, "- " or "* " at the start of a line
// becomes a bullet, Enter on a bulleted line starts the next one, Enter on an empty one ends the list, and Backspace
// right after a bullet takes it away. Control+Shift+8 turns the selected lines into a list, or back.

const BULLET = '• ';

// The card shows lines written as Markdown lists ("- " or "* ") with the same bullet, so notes from elsewhere match.
/** @param {string} text */
export const showBullets = text => text.replace(/^(\s*)[-*] /gm, `$1${BULLET}`);

/**
 * @param {string} value
 * @param {number} position
 */
function lineAt(value, position) {
  const start = value.lastIndexOf('\n', position - 1) + 1;
  const newline = value.indexOf('\n', position);
  return { start, end: newline === -1 ? value.length : newline };
}

// Replaces part of the field's text the way typing would, so the browser's own undo can take it back.
/**
 * @param {HTMLTextAreaElement} field
 * @param {number} start
 * @param {number} end
 * @param {string} text
 * @param {number} [caret]
 */
function replace(field, start, end, text, caret = start + text.length) {
  field.focus({ preventScroll: true });
  field.setSelectionRange(start, end);
  if (!document.execCommand?.('insertText', false, text)) {
    field.setRangeText(text, start, end, 'end');
    field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
  }
  field.setSelectionRange(caret, caret);
}

/** @param {HTMLTextAreaElement} field */
function toggleLines(field) {
  const { value, selectionStart, selectionEnd } = field;
  const start = lineAt(value, selectionStart).start;
  const end = lineAt(value, Math.max(selectionStart, selectionEnd - (selectionEnd > selectionStart && value[selectionEnd - 1] === '\n' ? 1 : 0))).end;
  const lines = value.slice(start, end).split('\n');
  const filled = lines.filter(line => line.trim());
  const remove = filled.length > 0 && filled.every(line => line.trimStart().startsWith(BULLET));
  const next = lines.map(line => {
    if (remove) return line.replace(/^(\s*)• /, '$1');
    if (!line.trim() && lines.length > 1) return line;
    return line.replace(/^(\s*)(?:[-*•] )?/, `$1${BULLET}`);
  }).join('\n');
  // One line keeps the caret at its end; several stay selected, to toggle back.
  replace(field, start, end, next);
  if (lines.length > 1) field.setSelectionRange(start, start + next.length);
}

/**
 * @param {HTMLTextAreaElement} field
 * @param {AbortSignal} [signal]
 */
export function attachBullets(field, signal) {
  field.addEventListener('keydown', event => {
    if (event.isComposing || event.altKey) return;
    const { value, selectionStart, selectionEnd } = field;
    if ((event.ctrlKey || event.metaKey) && event.shiftKey && (event.code === 'Digit8' || event.key === '*' || event.key === '8')) {
      event.preventDefault();
      toggleLines(field);
      return;
    }
    if (event.ctrlKey || event.metaKey || selectionStart !== selectionEnd) return;
    const { start, end } = lineAt(value, selectionStart);
    const match = value.slice(start, end).match(/^(\s*)• /);
    if (!match) return;
    const bulletEnd = start + match[0].length;
    if (selectionStart < bulletEnd) return;
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      // An empty bullet ends the list, leaving an empty line where it was.
      if (!value.slice(bulletEnd, end).trim()) replace(field, start, end, '');
      else replace(field, selectionStart, selectionStart, `\n${match[1]}${BULLET}`);
    } else if (event.key === 'Backspace' && selectionStart === bulletEnd) {
      event.preventDefault();
      replace(field, start + match[1].length, bulletEnd, '');
    }
  }, { signal });
  // Typing "- " or "* " at the start of a line makes it a bullet.
  field.addEventListener('input', event => {
    const inputEvent = /** @type {InputEvent} */ (event);
    if (inputEvent.inputType !== 'insertText' || !inputEvent.data?.includes(' ') || field.selectionStart !== field.selectionEnd) return;
    const caret = field.selectionStart;
    const { start } = lineAt(field.value, caret);
    const match = field.value.slice(start, caret).match(/^(\s*)[-*] /);
    // Only when this typing finished the marker, not when text is typed later on a line that starts with one.
    if (match && start + match[0].length > caret - inputEvent.data.length) {
      const offset = caret - (start + match[0].length);
      replace(field, start + match[1].length, start + match[0].length, BULLET);
      field.setSelectionRange(start + match[1].length + BULLET.length + offset, start + match[1].length + BULLET.length + offset);
    }
  }, { signal });
}
