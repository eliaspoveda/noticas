const inlinePadding = element => {
  const style = getComputedStyle(element);
  return parseFloat(style.paddingInlineStart) + parseFloat(style.paddingInlineEnd);
};
const EASING = 'cubic-bezier(.2,.8,.2,1)';

// Fits the phone category bar to its width. Each category gets an equal slot for its icon, as does More at the end;
// those that don't fit go behind More, while the open one always keeps a place, in the last slot if need be.
// One highlight sits under the open tab's icon and slides to the next one when the selection changes.
export function attachCategoryBar(bar, { onChange }) {
  const tabs = [...bar.querySelectorAll('.category-bar-tab')];
  const more = bar.querySelector('#category-bar-more');
  const indicator = bar.querySelector('.category-bar-indicator');
  let hiddenIds = new Set();

  const selectedTab = () => tabs.find(tab => tab.hasAttribute('aria-current'));

  // Where the highlight goes: the open tab's icon box, measured from the bar's inline start.
  function indicatorBox() {
    const content = selectedTab()?.firstElementChild;
    if (!content || content.offsetParent === null) return null;
    const barBox = bar.getBoundingClientRect();
    const box = content.getBoundingClientRect();
    return { x: getComputedStyle(bar).direction === 'rtl' ? box.right - barBox.right : box.left - barBox.left, width: box.width };
  }

  function placeIndicator() {
    const box = indicatorBox();
    indicator.hidden = !box;
    if (!box) return;
    indicator.style.width = `${box.width}px`;
    indicator.style.transform = `translateX(${box.x}px)`;
  }

  function fit() {
    const slot = parseFloat(getComputedStyle(bar).getPropertyValue('--category-bar-slot')) || 56;
    const available = bar.clientWidth - inlinePadding(bar);
    if (available <= 0) return;
    const selected = selectedTab();
    // More always takes one of the slots.
    const slots = Math.floor(available / slot) - 1;
    let shown = tabs;
    if (tabs.length > slots) {
      const count = Math.max(1, slots);
      shown = tabs.slice(0, count);
      if (selected && !shown.includes(selected)) shown = [...shown.slice(0, count - 1), selected];
    }
    const visible = new Set(shown);
    const focused = document.activeElement;
    for (const tab of tabs) tab.hidden = !visible.has(tab);
    if (focused?.hidden && bar.contains(focused)) more.focus({ preventScroll: true });
    placeIndicator();
    const nextHidden = new Set(tabs.filter(tab => tab.hidden).map(tab => tab.dataset.id));
    const changed = nextHidden.size !== hiddenIds.size || [...nextHidden].some(id => !hiddenIds.has(id));
    hiddenIds = nextHidden;
    if (changed) onChange();
  }

  // With `animate`, the highlight slides from the old tab to the new one. A tab that comes out from behind More
  // fades in where it lands.
  function select(id, { animate = false } = {}) {
    const from = animate && !indicator.hidden ? indicatorBox() : null;
    const wasShown = new Set(tabs.filter(tab => !tab.hidden));
    for (const tab of tabs) {
      if (tab.dataset.id === id) tab.setAttribute('aria-current', 'true');
      else tab.removeAttribute('aria-current');
    }
    fit();
    if (!animate) return;
    const to = indicatorBox();
    if (from && to) {
      indicator.animate([
        { transform: `translateX(${from.x}px)`, width: `${from.width}px` },
        { transform: `translateX(${to.x}px)`, width: `${to.width}px` },
      ], { duration: 260, easing: EASING });
    }
    for (const tab of tabs) {
      if (!tab.hidden && !wasShown.has(tab)) tab.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: 'ease-out' });
    }
  }

  let connected = true;
  const observer = new ResizeObserver(fit);
  observer.observe(bar);
  fit();
  // The icons settle once the web font has loaded and the bar's height is final.
  document.fonts?.ready.then(() => { if (connected) fit(); });
  return {
    get hiddenIds() { return hiddenIds; },
    shown: () => bar.offsetWidth > 0,
    tab: id => tabs.find(tab => tab.dataset.id === id && !tab.hidden),
    more,
    select,
    disconnect() {
      connected = false;
      observer.disconnect();
    },
  };
}
