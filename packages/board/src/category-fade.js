// Switching categories fades the old content out, then the new content in (120ms each half, ease-in-out), matching
// Android's CategoryFade. Outgoing copies stay at their starting opacity and incoming content waits at opacity 0 until
// the next animation frame (after layout and layer promotion finish, like Android's OneShotPreDrawListener), so no
// frames of the fade are lost to DOM replacement or paint.
import { categoryFadeInTiming, categoryFadeOutTiming } from './board-motion.js';

export function stripElementIds(element) {
  element.removeAttribute('id');
  element.querySelectorAll?.('[id]').forEach(child => child.removeAttribute('id'));
}

function visibleBox(element, minSize = 0) {
  if (!element || element.hidden) return null;
  const bounds = element.getBoundingClientRect();
  if (bounds.width <= minSize || bounds.height <= minSize) return null;
  const opacity = Number(getComputedStyle(element).opacity);
  return opacity > 0 ? { bounds, opacity } : null;
}

function isCategoryMenuShown(part, doc = document) {
  const rootClasses = doc.documentElement.classList;
  if (!rootClasses.contains('menus-on-hover') || part.getAttribute('aria-expanded') === 'true') return true;
  const nav = part.closest('.category-navigation');
  return (rootClasses.contains('mouse-hover') && Boolean(nav?.matches(':hover')))
    || (!rootClasses.contains('pointer-focus') && Boolean(nav?.matches(':focus-within')));
}

export function createCategoryFade({
  app,
  reducedMotion,
  placeOutgoingBoard,
  placeOutgoingSurface,
  doc = document,
  scheduleFrame = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : cb => { cb(); return 0; },
  cancelFrame = typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame : () => {},
}) {
  const leaving = new Set();
  const arriving = new Set();
  const pendingOutgoing = new Set();
  const pendingIncoming = new Set();
  let pendingRaf = 0;

  function clearPendingIncoming() {
    if (pendingRaf) {
      cancelFrame(pendingRaf);
      pendingRaf = 0;
    }
    for (const element of pendingIncoming) {
      element.style.opacity = '';
      element.style.willChange = '';
    }
    pendingIncoming.clear();
  }

  function cancelArriving() {
    clearPendingIncoming();
    for (const entry of arriving) {
      entry.animation.cancel();
      entry.element.style.willChange = '';
    }
    arriving.clear();
  }

  function settle() {
    cancelArriving();
    for (const entry of pendingOutgoing) entry.element.remove();
    pendingOutgoing.clear();
    for (const entry of leaving) {
      entry.animation.cancel();
      entry.element.remove();
    }
    leaving.clear();
  }

  function capture({ outgoing, boardScroll, listScroll, previousListTabs, listTabsScroll, nextHasLists }) {
    const panel = doc.querySelector('#category-panel');
    const boardBox = visibleBox(outgoing);
    const board = boardBox ? {
      element: outgoing,
      bounds: boardBox.bounds,
      opacity: boardBox.opacity,
      scrollLeft: boardScroll,
      listScroll,
      paddingBlockEnd: getComputedStyle(outgoing).paddingBlockEnd,
      hasFab: Boolean(panel?.querySelector(':scope > .add-task-fab')),
      safeAreaBottom: panel ? getComputedStyle(panel).getPropertyValue('--safe-area-bottom') : '',
    } : null;

    const prevNav = previousListTabs?.closest('.list-navigation') ?? null;
    const prevNavBounds = prevNav?.getBoundingClientRect();
    const prevHasLists = Boolean(prevNav && prevNavBounds && prevNavBounds.width > 0 && prevNavBounds.height > 0);
    /** @type {any} */
    let tabs = null;
    if (prevHasLists) {
      const isFullNav = !nextHasLists;
      const source = isFullNav ? prevNav : previousListTabs;
      const box = visibleBox(source);
      if (box) tabs = { element: source, bounds: box.bounds, opacity: box.opacity, scrollLeft: listTabsScroll, isFullNav };
    }

    /** @type {any} */
    let title = null;
    const nav = doc.querySelector('.category-navigation');
    const navBounds = nav?.getBoundingClientRect();
    const trigger = /** @type {HTMLElement | null} */ (nav?.querySelector('.category-title-trigger') ?? null);
    const headingBox = visibleBox(/** @type {HTMLElement | null} */ (doc.querySelector('#category-heading')), 1);
    if (nav && navBounds && navBounds.width > 0 && navBounds.height > 0 && trigger && headingBox) {
      const wrapper = doc.createElement('div');
      wrapper.className = 'category-navigation';
      const triggerClone = /** @type {HTMLElement} */ (trigger.cloneNode(true));
      stripElementIds(triggerClone);
      triggerClone.style.width = `${trigger.getBoundingClientRect().width}px`;
      const menuBtn = /** @type {HTMLElement | null} */ (doc.querySelector('#category-menu'));
      const menuVisible = Boolean(visibleBox(menuBtn, 1) && isCategoryMenuShown(menuBtn, doc));
      if (!menuVisible) triggerClone.querySelector('.category-menu-button')?.remove();
      wrapper.append(triggerClone);
      const shareBtn = /** @type {HTMLElement | null} */ (doc.querySelector('#category-share'));
      if (shareBtn && visibleBox(shareBtn)) {
        const shareClone = /** @type {HTMLElement} */ (shareBtn.cloneNode(true));
        stripElementIds(shareClone);
        wrapper.append(shareClone);
      }
      title = { element: wrapper, bounds: navBounds, opacity: headingBox.opacity };
    }

    /** @type {any} */
    let fab = null;
    if (prevHasLists && !nextHasLists) {
      const prevFab = /** @type {HTMLElement | null} */ (panel?.querySelector(':scope > .add-task-fab') ?? null);
      const fabBox = visibleBox(prevFab);
      if (prevFab && fabBox) {
        const fabClone = /** @type {HTMLElement} */ (prevFab.cloneNode(true));
        stripElementIds(fabClone);
        fab = { element: fabClone, bounds: fabBox.bounds, opacity: fabBox.opacity };
      }
    }

    // Cancel any still-running fade-in from a quick previous switch; already-leaving copies finish fading out on their own.
    cancelArriving();
    return { board, tabs, title, fab, prevHasLists, nextHasLists };
  }

  function play(captured, { board, listTabs }) {
    if (!captured || reducedMotion()) return;
    const queueOutgoing = (element, opacity) => {
      element.style.opacity = String(opacity);
      element.style.willChange = 'opacity';
      pendingOutgoing.add({ element, opacity });
    };

    if (captured.board) {
      const { element, bounds, scrollLeft, listScroll, opacity, paddingBlockEnd, hasFab, safeAreaBottom } = captured.board;
      element.style.paddingBlockEnd = paddingBlockEnd;
      if (hasFab) element.dataset.hasFab = '';
      if (safeAreaBottom) element.style.setProperty('--safe-area-bottom', safeAreaBottom);
      placeOutgoingBoard(element, bounds, scrollLeft, listScroll);
      element.classList.add('category-fade-outgoing');
      queueOutgoing(element, opacity);
    }
    if (captured.tabs) {
      const { element, bounds, scrollLeft, opacity, isFullNav } = captured.tabs;
      stripElementIds(element);
      placeOutgoingSurface(element, bounds, isFullNav ? 'list-nav-outgoing' : 'list-tabs-outgoing');
      if (!isFullNav) element.classList.add('category-fade-outgoing');
      const strip = isFullNav ? element.querySelector('.list-tabs') : element;
      if (strip) strip.scrollLeft = scrollLeft;
      queueOutgoing(element, opacity);
    }
    if (captured.title) {
      placeOutgoingSurface(captured.title.element, captured.title.bounds, 'category-title-outgoing');
      queueOutgoing(captured.title.element, captured.title.opacity);
    }
    if (captured.fab) {
      placeOutgoingSurface(captured.fab.element, captured.fab.bounds, 'fab-outgoing');
      queueOutgoing(captured.fab.element, captured.fab.opacity);
    }

    const incoming = [];
    if (board) incoming.push(board);
    if (captured.nextHasLists && listTabs) {
      const listNav = listTabs.closest('.list-navigation');
      if (listNav && listNav.getBoundingClientRect().height > 0) {
        incoming.push(captured.prevHasLists ? listTabs : listNav);
      }
    }
    if (!captured.prevHasLists && captured.nextHasLists) {
      const fab = app.querySelector('.add-task-fab');
      if (fab && fab.getBoundingClientRect().width > 0) incoming.push(fab);
    }
    for (const part of /** @type {NodeListOf<HTMLElement>} */ (doc.querySelectorAll('#category-share,#category-heading,#category-menu'))) {
      if (part.hidden) continue;
      const rect = part.getBoundingClientRect();
      if (part.id === 'category-heading' && (rect.width <= 1 || rect.height <= 1)) continue;
      if (part.id === 'category-share' && (rect.width <= 0 || rect.height <= 0)) continue;
      if (part.id === 'category-menu' && (rect.width <= 1 || rect.height <= 1 || !isCategoryMenuShown(part, doc))) continue;
      incoming.push(part);
    }
    for (const element of incoming) {
      element.style.opacity = '0';
      element.style.willChange = 'opacity';
      pendingIncoming.add(element);
    }

    // Start both halves on the next animation frame once layout and compositor layer promotion have settled.
    pendingRaf = scheduleFrame(() => {
      pendingRaf = 0;
      const outBatch = [...pendingOutgoing];
      pendingOutgoing.clear();
      for (const { element, opacity } of outBatch) {
        element.style.opacity = '';
        const animation = element.animate([{ opacity }, { opacity: 0 }], categoryFadeOutTiming);
        const entry = { element, animation };
        leaving.add(entry);
        const cleanup = () => {
          leaving.delete(entry);
          element.remove();
        };
        animation.finished.then(cleanup, cleanup);
      }
      const inBatch = [...pendingIncoming];
      pendingIncoming.clear();
      for (const element of inBatch) {
        element.style.opacity = '';
        const animation = element.animate([{ opacity: 0 }, { opacity: 1 }], categoryFadeInTiming);
        const entry = { element, animation };
        arriving.add(entry);
        const cleanup = () => {
          arriving.delete(entry);
          element.style.willChange = '';
        };
        animation.finished.then(cleanup, cleanup);
      }
    });
  }

  return { capture, play, settle };
}
