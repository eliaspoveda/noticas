let finishFlight;

function taskCardBounds(card) {
  if (!card?.isConnected || card.closest('.completed-section:not([open])')) return;
  const bounds = card.getBoundingClientRect();
  const list = card.closest('.list-body').getBoundingClientRect();
  const board = card.closest('.board').getBoundingClientRect();
  const top = Math.max(0, bounds.top, list.top, board.top);
  const right = Math.min(innerWidth, bounds.right, list.right, board.right);
  const bottom = Math.min(innerHeight, bounds.bottom, list.bottom, board.bottom);
  const left = Math.max(0, bounds.left, list.left, board.left);
  if (right > left && bottom > top) return { top, right, bottom, left };
}

function textCopy(element) {
  const copy = document.createElement('div');
  const style = getComputedStyle(element);
  for (const property of ['color', 'fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing',
    'whiteSpace', 'overflowWrap', 'wordBreak', 'textAlign', 'direction']) {
    copy.style[property] = style[property];
  }
  copy.textContent = element.value ?? element.textContent;
  if (element.matches('p') && element.querySelector('a')) {
    copy.replaceChildren();
    for (const child of element.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) copy.append(child.cloneNode());
      else if (child.nodeName === 'A') {
        const link = document.createElement('span');
        const { color, textDecoration } = getComputedStyle(child);
        Object.assign(link.style, { color, textDecoration });
        link.textContent = child.textContent;
        copy.append(link);
      }
    }
  }
  return copy;
}

function lineBreaks(copy) {
  const text = copy.firstChild;
  if (!text) return '';
  const range = document.createRange();
  range.selectNodeContents(copy);
  if (range.getClientRects().length < 2) return '';

  const breaks = [];
  let previousTop;
  for (let i = 0; i < text.length; i++) {
    range.setStart(text, i);
    range.setEnd(text, i + 1);
    const { top } = range.getBoundingClientRect();
    if (i && top !== previousTop) breaks.push(i);
    previousTop = top;
  }
  return breaks.join(',');
}

function place(copy, bounds) {
  Object.assign(copy.style, {
    position: 'absolute', top: `${bounds.top}px`, left: `${bounds.left}px`,
    width: `${bounds.width}px`, transformOrigin: 'top left',
  });
}

function contains(clip, rect) {
  return rect.width > 0 && rect.height > 0 && rect.top >= clip.top && rect.left >= clip.left
    && rect.bottom <= clip.bottom && rect.right <= clip.right;
}

function textBounds(field) {
  const bounds = field.getBoundingClientRect();
  const style = getComputedStyle(field);
  const top = bounds.top + parseFloat(style.paddingTop);
  const bottom = bounds.bottom - parseFloat(style.paddingBottom);
  return { top, bottom, left: bounds.left, right: bounds.right, width: bounds.width, height: bottom - top };
}

function textClip(clip, rect) {
  if (contains(clip, rect)) return '';
  if (Math.min(clip.right, rect.right) <= Math.max(clip.left, rect.left)
      || Math.min(clip.bottom, rect.bottom) <= Math.max(clip.top, rect.top)) return null;
  const insets = [clip.top - rect.top, rect.right - clip.right, rect.bottom - clip.bottom, clip.left - rect.left];
  return `inset(${insets.map(inset => `${Math.max(0, inset)}px`).join(' ')})`;
}

export function animateTaskScreenFields(dialog, card, opening) {
  finishFlight?.();
  if (!card?.isConnected || matchMedia('(prefers-reduced-motion: reduce)').matches || !dialog.animate) return;

  const panel = dialog.querySelector('.task-screen-panel');
  const panelBounds = panel.getBoundingClientRect();
  const screenClip = {
    top: panel.querySelector('header').getBoundingClientRect().bottom,
    right: panelBounds.right, bottom: panelBounds.bottom, left: panelBounds.left,
  };
  const layer = document.createElement('div');
  layer.className = 'task-screen-flight';
  layer.inert = true;
  dialog.append(layer);
  const animations = [];
  const hidden = [];
  const options = { duration: opening ? 220 : 175, easing: opening ? 'cubic-bezier(.2,.8,.2,1)' : 'ease-in', fill: 'both' };
  function play(element, from, to) {
    animations.push(element.animate(opening ? [from, to] : [to, from], options));
  }

  function animateText(cardText, screenText, cardClip) {
    const from = cardText.getBoundingClientRect();
    const to = textBounds(screenText);
    const cardCrop = textClip(cardClip, from);
    const screenCrop = textClip(screenClip, to);
    if (cardCrop == null || screenCrop == null || (opening && (cardCrop || screenCrop))) return false;

    const cardCopy = textCopy(cardText);
    const screenCopy = textCopy(screenText);
    place(cardCopy, from);
    place(screenCopy, to);
    cardCopy.style.clipPath = cardCrop;
    screenCopy.style.clipPath = screenCrop;
    layer.append(cardCopy, screenCopy);
    // Move both layouts when cropping or text wrapping differs, so each end matches its own view.
    const crossfade = cardText.matches('p') || cardCrop || screenCrop
      || cardCopy.textContent !== screenCopy.textContent || lineBreaks(cardCopy) !== lineBreaks(screenCopy);
    const scale = parseFloat(cardCopy.style.fontSize) / parseFloat(screenCopy.style.fontSize);
    const cardLineHeight = parseFloat(cardCopy.style.lineHeight);
    const screenLineHeight = parseFloat(screenCopy.style.lineHeight);
    const x = from.left - to.left;
    const y = from.top - to.top;
    play(screenCopy,
      { transform: `translate(${x}px,${y + (cardLineHeight - screenLineHeight * scale) / 2}px) scale(${scale})`, opacity: crossfade ? 0 : 1 },
      { transform: 'none', opacity: 1 });
    if (crossfade) {
      play(cardCopy, { transform: 'none', opacity: 1 },
        { transform: `translate(${-x}px,${-y + (screenLineHeight - cardLineHeight / scale) / 2}px) scale(${1 / scale})`, opacity: 0 });
    } else {
      cardCopy.remove();
    }
    hidden.push(cardText.querySelector('.task-title-text') ?? cardText, screenText);
    return true;
  }

  function animateCheck(cardRow, screenRow, cardClip) {
    const cardCheck = cardRow.querySelector('.task-check > span');
    const screenCheck = screenRow.querySelector('.task-check > span');
    const from = cardCheck.getBoundingClientRect();
    const to = screenCheck.getBoundingClientRect();
    if (!contains(cardClip, from) || !contains(screenClip, to)) return;
    const check = cardCheck.parentElement.cloneNode(true);
    place(check, from);
    check.style.setProperty('--task-circle-size', `${from.width}px`);
    layer.append(check);
    play(check, { transform: 'none' }, { transform:
      `translate(${to.left - from.left}px,${to.top - from.top}px) scale(${to.width / from.width})` });
    hidden.push(cardCheck, screenCheck);
  }

  const cardClip = taskCardBounds(card);
  if (cardClip) {
    const titleRow = panel.querySelector('.task-screen-title');
    const titleMoves = animateText(card.querySelector('h3'), titleRow.querySelector('textarea'), cardClip);
    if (titleMoves || !opening) animateCheck(card, titleRow, cardClip);
    const details = card.querySelector('p.task-field:has([data-field="details"])');
    if (!opening && details) animateText(details, panel.querySelector('[name="details"]'), cardClip);
  }
  const subtaskRows = opening ? [] : panel.querySelectorAll('.task-screen-subtask');
  if (subtaskRows.length) {
    // Completed subtasks can appear as standalone board rows, with the same task ID.
    const children = new Map(Array.from(card.closest('.list').querySelectorAll(
      '.task[data-task]'), row => [row.dataset.task, row]));
    for (const row of subtaskRows) {
      const child = children.get(row.dataset.taskId);
      const childClip = taskCardBounds(child);
      if (!childClip) continue;
      animateText(child.querySelector('h3'), row.querySelector('textarea'), childClip);
      animateCheck(child, row, childClip);
    }
  }
  if (!animations.length) {
    layer.remove();
    return;
  }

  for (const element of hidden) element.setAttribute('data-task-flight-hidden', '');
  function finish() {
    if (finishFlight !== finish) return;
    finishFlight = null;
    layer.remove();
    for (const animation of animations) animation.cancel();
    for (const element of hidden) element.removeAttribute('data-task-flight-hidden');
  }
  finishFlight = finish;
  void Promise.allSettled(animations.map(animation => animation.finished)).then(finish);
  return finish;
}

