const indicatorFor = tab => tab.querySelector('.list-tab-indicator');
const listFor = tab => document.getElementById(tab.getAttribute('aria-controls'));
const mix = (start, end, progress) => start + (end - start) * progress;
const repeatDelay = 250;
const repeatInterval = 25;
const isEditing = target => target?.isContentEditable || target?.closest('input, textarea, select, #task-search');
const hasModifier = event => event.altKey || event.ctrlKey || event.metaKey || event.shiftKey;

export function attachBoardNavigation(board, controls, reducedMotion, canUseArrowKeys) {
  const [previous, next] = controls.children;
  const keyButtons = new Map([['ArrowLeft', previous], ['ArrowRight', next]]);
  const pressEvents = new AbortController();
  const { signal } = pressEvents;
  let pointerPress;
  let repeatInput;
  let repeatTimer;
  const scrollLimit = () => board.scrollWidth - board.clientWidth;
  const canScroll = () => board.clientWidth > 0 && scrollLimit() > 0;
  const clamp = position => Math.max(0, Math.min(scrollLimit(), position));
  let motion;

  function sync() {
    if (board.classList.contains('drag-active')) return;
    const limit = scrollLimit();
    const position = motion?.destination ?? board.scrollLeft;
    controls.hidden = limit <= 0;
    previous.setAttribute('aria-disabled', position <= .5);
    next.setAttribute('aria-disabled', position >= limit - .5);
  }

  function cancel() {
    if (!motion) return;
    cancelAnimationFrame(motion.frame);
    motion = null;
    sync();
  }

  function move(direction) {
    const first = board.firstElementChild;
    const step = first.nextElementSibling.offsetLeft - first.offsetLeft;
    // Count repeated steps from the pending destination, even while the board is moving.
    const from = motion?.destination ?? board.scrollLeft;
    const destination = clamp(from + step * direction);
    if (destination !== from) scrollTo(destination);
  }

  function reveal(list) {
    const padding = parseFloat(getComputedStyle(board).scrollPaddingRight);
    const overflow = list.getBoundingClientRect().right - (board.getBoundingClientRect().right - padding);
    if (overflow > 0) scrollTo(clamp(board.scrollLeft + overflow));
  }

  function scrollTo(destination) {
    const start = board.scrollLeft;
    cancel();
    if (reducedMotion() || destination === start) {
      board.scrollLeft = destination;
      sync();
      return;
    }

    const started = performance.now();
    let position = start;
    function animate(now) {
      if (board.scrollLeft !== position) return cancel();
      const time = reducedMotion() ? 1 : Math.min(1, Math.max(0, (now - started) / 240));
      board.scrollLeft = mix(start, destination, 1 - (1 - time) ** 3);
      position = board.scrollLeft;
      if (time === 1) cancel();
      else motion.frame = requestAnimationFrame(animate);
    }
    motion = { destination, frame: requestAnimationFrame(animate) };
    sync();
  }

  function handleKey(event) {
    const button = keyButtons.get(event.key);
    if (!button || event.defaultPrevented || event.isComposing || hasModifier(event) || isEditing(event.target)
        || !canScroll() || board.classList.contains('drag-active')) return;
    event.preventDefault();
    if (event.repeat || button.getAttribute('aria-disabled') === 'true') return;
    button.classList.add('key-pressed');
    startRepeat(button, event.key);
  }

  function handleClick(event, button) {
    // Pointer presses already scroll on pointerdown. Keep keyboard and assistive activation.
    if (!event.detail) move(Number(button.dataset.direction));
  }

  function stopRepeat(input = repeatInput) {
    if (input !== repeatInput) return;
    clearTimeout(repeatTimer);
    repeatInput = undefined;
  }

  function startRepeat(button, input) {
    stopRepeat();
    repeatInput = input;
    const direction = Number(button.dataset.direction);
    function repeat() {
      const canRepeat = keyButtons.has(input)
        ? canScroll() && canUseArrowKeys() && !isEditing(document.activeElement)
        : controls.clientWidth;
      if (!canRepeat || board.classList.contains('drag-active')) {
        stopRepeat(input);
        return;
      }
      move(direction);
      if (button.getAttribute('aria-disabled') === 'true') stopRepeat(input);
      else repeatTimer = setTimeout(repeat, repeatInterval);
    }
    move(direction);
    repeatTimer = setTimeout(repeat, repeatDelay);
  }

  function releasePointer() {
    if (!pointerPress) return;
    stopRepeat(pointerPress.id);
    pointerPress.button.classList.remove('pointer-pressed');
    pointerPress = null;
  }

  function releaseKeys() {
    if (keyButtons.has(repeatInput)) stopRepeat();
    previous.classList.remove('key-pressed');
    next.classList.remove('key-pressed');
  }

  function releasePresses() {
    releasePointer();
    releaseKeys();
  }

  controls.addEventListener('pointerdown', event => {
    const button = event.target.closest('[data-direction]');
    if (!event.isPrimary || event.button !== 0 || !button
        || board.classList.contains('drag-active')) return;
    releasePointer();
    if (button.getAttribute('aria-disabled') === 'true') return;

    pointerPress = { button, id: event.pointerId };
    button.classList.add('pointer-pressed');
    startRepeat(button, event.pointerId);
  }, { signal });
  for (const type of ['pointerup', 'pointercancel']) {
    window.addEventListener(type, event => {
      if (event.pointerId === pointerPress?.id) releasePointer();
    }, { capture: true, signal });
  }
  window.addEventListener('keyup', event => {
    stopRepeat(event.key);
    keyButtons.get(event.key)?.classList.remove('key-pressed');
  }, { capture: true, signal });
  window.addEventListener('keydown', event => {
    if (hasModifier(event) || event.isComposing) releaseKeys();
  }, { capture: true, signal });
  window.addEventListener('blur', releasePresses, { signal });

  board.addEventListener('scroll', () => {
    if (!motion) sync();
  }, { passive: true, signal });
  board.addEventListener('pointerdown', cancel, { capture: true, passive: true });
  board.addEventListener('wheel', event => {
    if (event.deltaX || event.shiftKey) cancel();
  }, { passive: true });
  function dispose() {
    pressEvents.abort();
    releasePresses();
    cancel();
  }

  return { cancel, dispose, reveal, sync, handleClick, handleKey };
}

// onStep runs when a swipe lands on another list, or carrying a task across the board brings another list into view.
export function attachListNavigation(board, strip, reducedMotion, onReorder, onSelect, onStep = () => {}) {
  const tabs = [...strip.querySelectorAll('.list-tab')];
  const tabsById = new Map(tabs.map(tab => [tab.dataset.id, tab]));
  const tabShifts = new WeakMap();
  let motion;
  let transformedIndicator;
  let dragTab;
  let press;
  let reorderedTab;
  let stripWidth = strip.clientWidth;
  const currentTab = () => strip.querySelector('[aria-current]');
  const scrollLimit = () => board.scrollWidth - board.clientWidth;
  const offset = tab => listFor(tab).offsetLeft - board.firstElementChild.offsetLeft;
  const fadeDistance = 36;

  function updateEdges() {
    const { scrollLeft, scrollWidth, clientWidth } = strip;
    // Allow for fractional scroll positions against rounded layout widths.
    const edgeAlpha = distance => 1 - Math.min(1, Math.max(0, distance - 1) / (fadeDistance - 1));
    strip.style.setProperty('--tab-fade-left', edgeAlpha(clientWidth ? scrollLeft : 0));
    strip.style.setProperty('--tab-fade-right', edgeAlpha(clientWidth ? scrollWidth - clientWidth - scrollLeft : 0));
  }

  const edgeObserver = new ResizeObserver(updateEdges);
  edgeObserver.observe(strip);
  for (const tab of tabs) edgeObserver.observe(tab);
  strip.addEventListener('scroll', updateEdges, { passive: true });
  updateEdges();

  function markCurrent(tab, remember = true) {
    const previous = currentTab();
    if (previous !== tab) {
      previous?.removeAttribute('aria-current');
      tab.setAttribute('aria-current', 'true');
      if (remember) onSelect(tab.dataset.id);
    }
  }

  function transformIndicator(indicator, shift, scale) {
    if (transformedIndicator && transformedIndicator !== indicator) transformedIndicator.style.transform = '';
    transformedIndicator = indicator;
    if (indicator) indicator.style.transform = `translateX(${shift}px) scaleX(${scale})`;
  }

  function centeredPosition(left, right) {
    const viewportCenter = document.documentElement.clientWidth / 2;
    const shift = (left + right) / 2 - viewportCenter;
    return Math.max(0, Math.min(strip.scrollLeft + shift, strip.scrollWidth - strip.clientWidth));
  }

  function centeredTabPosition(tab) {
    const { left, right } = tab.getBoundingClientRect();
    return centeredPosition(left, right);
  }

  function markDragTab(tab) {
    if (dragTab === tab) return;
    dragTab?.removeAttribute('data-drag-current');
    dragTab = tab;
    if (tab) tab.setAttribute('data-drag-current', '');
    strip.toggleAttribute('data-drag-preview', Boolean(tab));
  }

  function syncPosition(scroll, limit, preview = false) {
    const previous = preview ? dragTab ?? currentTab() : currentTab();
    let before, after;
    let start = -Infinity, end = Infinity;
    for (const tab of tabs) {
      const position = Math.min(offset(tab), limit);
      // Wide Android boards can share the same final offset across several tabs.
      if (position <= scroll && (position > start || (position === start && tab === previous))) {
        before = tab;
        start = position;
      }
      if (position >= scroll && (position < end || (position === end && tab === previous))) {
        after = tab;
        end = position;
      }
    }
    const between = before && after && start < scroll && scroll < end;
    const progress = between ? (scroll - start) / (end - start) : 0;
    const nearest = progress > 0.5 || (progress === 0.5 && after === previous) ? after : before ?? after;
    if (preview && previous && nearest && nearest !== previous) onStep();
    if (preview) markDragTab(nearest);
    else markCurrent(nearest);

    if (between && !reducedMotion()) {
      const first = indicatorFor(before);
      const second = indicatorFor(after);
      const from = before.getBoundingClientRect();
      const to = after.getBoundingClientRect();
      const firstLeft = from.left + first.offsetLeft;
      const secondLeft = to.left + second.offsetLeft;
      const firstWidth = first.offsetWidth;
      const secondWidth = second.offsetWidth;
      const left = mix(firstLeft, secondLeft, progress);
      const width = mix(firstWidth, secondWidth, progress);
      const center = centeredPosition(mix(from.left, to.left, progress), mix(from.right, to.right, progress));
      if (nearest === before) transformIndicator(first, left - firstLeft, width / firstWidth);
      else transformIndicator(second, left - secondLeft, width / secondWidth);
      if (strip.scrollLeft !== center) strip.scrollLeft = center;
    } else {
      transformIndicator();
      if (nearest !== previous) strip.scrollLeft = centeredTabPosition(nearest);
    }
  }

  function sync() {
    if (motion || strip.inert || !strip.clientWidth
        || board.classList.contains('drag-active') || strip.classList.contains('drag-active')) return;
    syncPosition(board.scrollLeft, scrollLimit());
  }

  function previewTask(listId, distance) {
    if (strip.inert || !strip.clientWidth) return;
    // The pointer and edge scrolling both contribute to the trip between lists.
    // Use each list's actual offset, even if the board cannot scroll that far.
    syncPosition(offset(tabsById.get(listId)) + distance, Infinity, true);
  }

  function previewOrder(listId, index) {
    const tab = tabsById.get(listId);
    const order = [...strip.children];
    const changed = order.indexOf(tab) !== index;
    const visible = !strip.inert && strip.clientWidth;
    const animate = changed && visible && !reducedMotion();
    const before = animate ? tabs.map(peer => peer.getBoundingClientRect().left + strip.scrollLeft) : [];
    if (changed) {
      const peers = order.filter(peer => peer !== tab);
      strip.insertBefore(tab, peers[index]);
    }
    if (!visible || (!changed && dragTab === tab)) return;
    if (changed) {
      for (const peer of tabs) tabShifts.get(peer)?.cancel();
    }
    transformIndicator();
    markDragTab(tab);
    strip.scrollLeft = centeredTabPosition(tab);
    if (!animate) return;
    const shifts = tabs.map((peer, i) => before[i] - peer.getBoundingClientRect().left - strip.scrollLeft);
    for (const [i, peer] of tabs.entries()) {
      if (!shifts[i]) continue;
      tabShifts.set(peer, peer.animate({ translate: [`${shifts[i]}px`, '0px'] }, {
        duration: 190, easing: 'cubic-bezier(.2,.8,.2,1)',
      }));
    }
  }

  function finishDrag() {
    if (!dragTab) return;
    markDragTab(null);
    sync();
    const selected = currentTab();
    if (selected && !transformedIndicator && !strip.inert && strip.clientWidth) {
      strip.scrollLeft = centeredTabPosition(selected);
    }
  }

  function cancel() {
    cancelPress();
    transformIndicator();
    if (!motion) return;
    cancelAnimationFrame(motion.frame);
    motion = null;
    board.classList.remove('list-switching');
  }

  function interrupt() {
    if (!motion) return;
    cancel();
    sync();
  }

  function show(tab, { animate = false, reveal = true, remember = true, scroll = true } = {}) {
    const width = strip.clientWidth;
    const center = reveal || width !== stripWidth;
    stripWidth = width;
    if (!width) return;
    if (!scroll) {
      markCurrent(tab, remember);
      return;
    }
    swipeFrom = null;
    const previous = currentTab();
    const animateSelection = animate && !reducedMotion() && previous;
    if (animateSelection && previous === tab && motion) return;
    const from = animateSelection && previous !== tab ? indicatorFor(previous).getBoundingClientRect() : null;
    cancel();
    if (!from) {
      board.classList.remove('list-switching');
      board.scrollTo({ left: offset(tab), behavior: 'instant' });
      markCurrent(tab, remember);
      if (center) strip.scrollLeft = centeredTabPosition(tab);
      return;
    }

    // Own the scroll position until the target is reached. Native snapping
    // would otherwise catch the board at each intermediate list.
    board.classList.add('list-switching');
    const boardStart = board.scrollLeft;
    const boardEnd = Math.min(offset(tab), scrollLimit());
    const stripStart = strip.scrollLeft;
    const stripEnd = centeredTabPosition(tab);
    markCurrent(tab, remember);
    const indicator = indicatorFor(tab);
    const to = indicator.getBoundingClientRect();
    const duration = Math.min(310, 190 + 45 * Math.abs(boardEnd - boardStart) / board.clientWidth);
    const started = performance.now();
    motion = {};

    function move(now) {
      const time = reducedMotion() ? 1 : Math.min(1, Math.max(0, (now - started) / duration));
      const progress = 1 - (1 - time) ** 3;
      board.scrollLeft = mix(boardStart, boardEnd, progress);
      if (center) strip.scrollLeft = mix(stripStart, stripEnd, progress);
      const shift = mix(from.left - to.left, 0, progress);
      const scale = mix(from.width / to.width, 1, progress);
      transformIndicator(indicator, shift, scale);
      if (time === 1) cancel();
      else motion.frame = requestAnimationFrame(move);
    }
    move(started);
  }

  // On phones a touch swipe moves the board itself instead of native scroll snapping, which settles
  // slowly. The board follows the finger, then glides to the next list, and onStep runs as it lands.
  const phone = matchMedia('(max-width:720px)');
  const flickSpeed = .3;
  let swipe;
  let swipeFrom = null;
  let suppressClick = false;
  const listPositions = () => {
    const limit = scrollLimit();
    return tabs.map(tab => Math.min(offset(tab), limit));
  };
  const nearestIndex = (positions, scroll) => positions.reduce((best, position, index) =>
    Math.abs(position - scroll) < Math.abs(positions[best] - scroll) ? index : best, 0);

  function startSwipe(event) {
    swipe = null;
    if (!phone.matches || event.pointerType === 'mouse' || !event.isPrimary || tabs.length < 2
        || strip.inert || board.classList.contains('drag-active')) return;
    const positions = listPositions();
    // A swipe that catches a gliding board still counts from the list it left.
    const caught = swipeFrom !== null;
    const from = swipeFrom ?? nearestIndex(positions, board.scrollLeft);
    swipe = { id: event.pointerId, x: event.clientX, y: event.clientY, from, positions, caught, active: false, samples: [] };
    // Keep scroll snapping from pulling a caught board to a list while the finger rests on it.
    if (caught) board.classList.add('list-swiping');
  }

  function moveSwipe(event) {
    if (!swipe || event.pointerId !== swipe.id) return;
    if (!swipe.active) {
      const dx = event.clientX - swipe.x;
      if (Math.abs(dx) < 8 || Math.abs(dx) <= Math.abs(event.clientY - swipe.y)
          || board.classList.contains('drag-active')) return;
      swipe.active = true;
      swipe.x = event.clientX;
      swipe.scroll = board.scrollLeft;
      board.classList.add('list-swiping');
    }
    const { positions, from } = swipe;
    // One swipe moves at most one list, as scroll-snap-stop did.
    const min = positions[Math.max(0, from - 1)];
    const max = positions[Math.min(positions.length - 1, from + 1)];
    board.scrollLeft = Math.max(min, Math.min(max, swipe.scroll - (event.clientX - swipe.x)));
    swipe.samples.push({ time: event.timeStamp, x: event.clientX });
    while (swipe.samples.length > 2 && event.timeStamp - swipe.samples[0].time > 100) swipe.samples.shift();
  }

  function endSwipe(event) {
    if (!swipe || event.pointerId !== swipe.id) return;
    const ended = swipe;
    swipe = null;
    if (!ended.active) {
      // A board caught mid-glide and let go without a swipe settles on the nearest list.
      if (ended.caught) glide(ended.from, nearestIndex(ended.positions, board.scrollLeft), 0);
      return;
    }
    if (event.type === 'pointerup') {
      suppressClick = true;
      setTimeout(() => { suppressClick = false; }, 0);
    }
    const { positions, from, samples } = ended;
    const first = samples[0];
    const last = samples.at(-1);
    const elapsed = last && last.time - first.time;
    // Positive when the board moves toward later lists.
    const velocity = elapsed > 0 && event.timeStamp - last.time < 100 ? (first.x - last.x) / elapsed : 0;
    const moved = board.scrollLeft - positions[from];
    let target = from;
    if (Math.abs(velocity) > flickSpeed) {
      if (Math.sign(velocity) === Math.sign(moved)) target = from + Math.sign(velocity);
    } else if (Math.abs(moved) > board.clientWidth * .3) {
      target = from + Math.sign(moved);
    }
    target = Math.max(0, Math.min(positions.length - 1, target));
    glide(from, target, velocity);
  }

  function land(from, target) {
    swipeFrom = null;
    cancel();
    board.classList.remove('list-swiping');
    sync();
    if (tabs[target] !== tabs[from]) onStep();
  }

  function glide(from, target, velocity) {
    const end = listPositions()[target];
    const start = board.scrollLeft;
    const distance = end - start;
    if (!distance || reducedMotion()) {
      board.scrollLeft = end;
      return land(from, target);
    }
    // Carry on at the release speed when it heads the same way: an ease-out cubic starts at 3 × distance / duration.
    const speed = Math.sign(velocity) === Math.sign(distance) ? Math.abs(velocity) : 0;
    const duration = Math.max(90, Math.min(180, speed ? 3 * Math.abs(distance) / speed : 180));
    const started = performance.now();
    swipeFrom = from;
    board.classList.add('list-switching');
    board.classList.remove('list-swiping');
    motion = {};
    function step(now) {
      const time = Math.min(1, Math.max(0, (now - started) / duration));
      board.scrollLeft = mix(start, end, 1 - (1 - time) ** 3);
      if (time === 1) return land(from, target);
      syncPosition(board.scrollLeft, scrollLimit());
      motion.frame = requestAnimationFrame(step);
    }
    motion.frame = requestAnimationFrame(step);
  }

  board.addEventListener('scroll', sync, { passive: true });
  board.addEventListener('pointerdown', interrupt, { capture: true, passive: true });
  board.addEventListener('pointerdown', startSwipe, { passive: true });
  board.addEventListener('pointermove', moveSwipe, { passive: true });
  board.addEventListener('pointerup', endSwipe, { passive: true });
  board.addEventListener('pointercancel', endSwipe, { passive: true });
  board.addEventListener('click', event => {
    if (!suppressClick) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  strip.addEventListener('touchmove', interrupt, { passive: true });
  for (const element of [board, strip]) element.addEventListener('wheel', interrupt, { passive: true });

  function cancelPress(event) {
    if (!press || (event?.pointerId !== undefined && event.pointerId !== press.id)) return;
    clearTimeout(press.timer);
    press = null;
  }

  strip.addEventListener('pointerdown', event => {
    cancelPress();
    reorderedTab = null;
    const tab = event.target.closest('.list-tab');
    if (!tab || event.pointerType !== 'touch' || !event.isPrimary || event.button !== 0) return;
    const { pointerId: id, clientX: x, clientY: y } = event;
    press = { id, x, y, timer: setTimeout(() => {
      press = null;
      if (tab.isConnected && !document.hidden && onReorder(tab)) reorderedTab = tab;
    }, 400) };
  });
  strip.addEventListener('pointermove', event => {
    if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 8) cancelPress(event);
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture', 'scroll']) {
    strip.addEventListener(type, cancelPress);
  }
  strip.addEventListener('contextmenu', event => {
    if (press || reorderedTab || event.pointerType === 'touch') event.preventDefault();
  });
  strip.addEventListener('click', event => {
    if (!reorderedTab || !event.detail || reorderedTab !== event.target.closest('.list-tab')) return;
    event.preventDefault();
    event.stopPropagation();
    reorderedTab = null;
  }, true);
  strip.addEventListener('keydown', event => {
    const tab = event.target.closest('.list-tab');
    if (tab && event.shiftKey && event.key === ' ' && !event.repeat && onReorder(tab)) event.preventDefault();
  });
  function dispose() {
    edgeObserver.disconnect();
    strip.removeEventListener('scroll', updateEdges);
    cancel();
  }

  return { cancel, dispose, interrupt, show, sync, previewTask, previewOrder, finishDrag };
}
