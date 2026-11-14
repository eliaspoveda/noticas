let finishFlight;

export function taskCardBounds(card) {
  if (!card?.isConnected) return;
  const bounds = card.getBoundingClientRect();
  const list = card.closest('.list-body').getBoundingClientRect();
  const board = card.closest('.board').getBoundingClientRect();
  const top = Math.max(0, bounds.top, list.top, board.top);
  const right = Math.min(innerWidth, bounds.right, list.right, board.right);
  const bottom = Math.min(innerHeight, bounds.bottom, list.bottom, board.bottom);
  const left = Math.max(0, bounds.left, list.left, board.left);
  if (right > left && bottom > top) return { top, right, bottom, left };
}

function titleCopy(element) {
  const copy = document.createElement('div');
  const style = getComputedStyle(element);
  for (const property of ['color', 'fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing',
    'whiteSpace', 'overflowWrap', 'wordBreak', 'textAlign', 'direction']) {
    copy.style[property] = style[property];
  }
  copy.textContent = element.value ?? element.textContent;
  return copy;
}

function lineBreaks(title) {
  const text = title.firstChild;
  if (!text) return '';
  const range = document.createRange();
  range.selectNodeContents(title);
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

export function animateTaskScreenFields(dialog, card, screenTitle, screenCheck, opening) {
  finishFlight?.();
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || !dialog.animate) return;
  const cardClip = taskCardBounds(card);
  if (!cardClip) return;

  const cardTitle = card.querySelector('h3');
  const cardCheck = card.querySelector('.task-check > span');
  const cardTitleBounds = cardTitle.getBoundingClientRect();
  const screenTitleBounds = screenTitle.getBoundingClientRect();
  const panel = screenTitle.closest('.task-screen-panel');
  const panelBounds = panel.getBoundingClientRect();
  const screenClip = {
    top: panel.querySelector('header').getBoundingClientRect().bottom,
    right: panelBounds.right, bottom: panelBounds.bottom, left: panelBounds.left,
  };
  if (!contains(cardClip, cardTitleBounds) || !contains(screenClip, screenTitleBounds)) return;

  const layer = document.createElement('div');
  layer.className = 'task-screen-flight';
  layer.inert = true;
  const cardCopy = titleCopy(cardTitle);
  const screenCopy = titleCopy(screenTitle);
  place(cardCopy, cardTitleBounds);
  place(screenCopy, screenTitleBounds);
  layer.append(cardCopy, screenCopy);
  dialog.append(layer);

  // Keep each text layout intact as it moves. Only blend between them when their text or line breaks differ.
  const crossfade = cardCopy.textContent !== screenCopy.textContent || lineBreaks(cardCopy) !== lineBreaks(screenCopy);
  const scale = parseFloat(cardCopy.style.fontSize) / parseFloat(screenCopy.style.fontSize);
  const x = cardTitleBounds.left - screenTitleBounds.left;
  const cardLineHeight = parseFloat(cardCopy.style.lineHeight);
  const screenLineHeight = parseFloat(screenCopy.style.lineHeight);
  const y = cardTitleBounds.top - screenTitleBounds.top;
  const options = { duration: opening ? 220 : 175, easing: opening ? 'cubic-bezier(.2,.8,.2,1)' : 'ease-in', fill: 'both' };
  const play = (element, from, to) => element.animate(opening ? [from, to] : [to, from], options);
  const animations = [play(screenCopy,
    { transform: `translate(${x}px,${y + (cardLineHeight - screenLineHeight * scale) / 2}px) scale(${scale})`, opacity: crossfade ? 0 : 1 },
    { transform: 'none', opacity: 1 })];
  if (crossfade) {
    animations.push(play(cardCopy, { transform: 'none', opacity: 1 },
      { transform: `translate(${-x}px,${-y + (screenLineHeight - cardLineHeight / scale) / 2}px) scale(${1 / scale})`, opacity: 0 }));
  } else {
    cardCopy.remove();
  }

  const checkBounds = cardCheck.getBoundingClientRect();
  const editorCheckBounds = screenCheck.getBoundingClientRect();
  const hidden = [cardTitle.querySelector('.task-title-text'), screenTitle];
  if (contains(cardClip, checkBounds) && contains(screenClip, editorCheckBounds)) {
    const check = cardCheck.parentElement.cloneNode(true);
    place(check, checkBounds);
    check.style.setProperty('--task-circle-size', `${checkBounds.width}px`);
    layer.append(check);
    animations.push(play(check, { transform: 'none' }, { transform:
      `translate(${editorCheckBounds.left - checkBounds.left}px,${editorCheckBounds.top - checkBounds.top}px)
        scale(${editorCheckBounds.width / checkBounds.width})` }));
    hidden.push(cardCheck, screenCheck);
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

