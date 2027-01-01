import { prefersReducedMotion, pulseDuration, pulseElement, pulseOut, pulsePeak, pulseSettle } from './motion.js';

/** @param {Element} element */
const inlinePadding = element => {
  const style = getComputedStyle(element);
  return parseFloat(style.paddingInlineStart) + parseFloat(style.paddingInlineEnd);
};
// The selection pulse, on the tab's icon: a quick swell to its peak, then a slower settle back to rest. The haptic tick fires as the
// swell starts and is over in a few tens of milliseconds, so the peak comes soon after (90ms in) and the eye reads
// the tick and the swell as one beat; the settle that follows is what the finger no longer feels.
const PULSE_DURATION = pulseDuration;
const PULSE_PEAK = pulsePeak;
const PULSE_OUT = pulseOut;
const PULSE_SETTLE = pulseSettle;

// Fits the phone category bar to its width. Each category gets an equal slot for its icon. When they don't all fit,
// More takes the last slot and the rest go behind it, while the open one always keeps a place, in the last slot left
// if need be. When they all fit, More is hidden: holding a category opens Manage categories, as More's menu does.
// One highlight sits under the open tab's icon. When the selection changes it leaves the old tab at once and shows on
// the new one, rather than travelling across the tabs in between, while the new tab's icon pulses. A tap on the open
// category pulses its icon too, so every tap on a category is answered.
// A long press on a category (a touch that stays put for HOLD_DELAY) calls onHold instead of opening it.
const HOLD_DELAY = 500;
const HOLD_SLOP = 10;

// Opening the More menu gives the same pulse as a newly opened category: one haptic tick (onMore) as its highlight
// swells in and its icon grows, both peaking together, then settling.
/** @param {HTMLElement} bar @param {{ onChange: () => void, onSelect?: () => void, onHold?: (tab: HTMLElement) => boolean | void, onMore?: () => void }} options */
export function attachCategoryBar(bar, { onChange, onSelect, onHold = () => {}, onMore = () => {} }) {
  const tabs = /** @type {HTMLElement[]} */ ([...bar.querySelectorAll('.category-bar-tab')]);
  const more = /** @type {HTMLElement} */ (bar.querySelector('#category-bar-more'));
  const indicator = /** @type {HTMLElement} */ (bar.querySelector('.category-bar-indicator'));
  /** @type {Set<string>} */
  let hiddenIds = new Set();

  const selectedTab = () => tabs.find(tab => tab.hasAttribute('aria-current'));

  // Where the highlight goes: the open tab's icon box, measured from the bar's inline start.
  function indicatorBox() {
    const content = /** @type {HTMLElement | null} */ (selectedTab()?.firstElementChild ?? null);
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
    // More shows only when some categories don't fit, and then takes one of the slots.
    const slots = Math.floor(available / slot);
    const overflow = tabs.length > slots;
    more.hidden = !overflow;
    let shown = tabs;
    if (overflow) {
      const count = Math.max(1, slots - 1);
      shown = tabs.slice(0, count);
      if (selected && !shown.includes(selected)) shown = [...shown.slice(0, count - 1), selected];
    }
    const visible = new Set(shown);
    const focused = /** @type {HTMLElement | null} */ (document.activeElement);
    for (const tab of tabs) tab.hidden = !visible.has(tab);
    if (focused?.hidden && bar.contains(focused)) (more.hidden ? selected : more)?.focus({ preventScroll: true });
    placeIndicator();
    const nextHidden = new Set(tabs.filter(tab => tab.hidden).map(tab => tab.dataset.id ?? ''));
    const changed = nextHidden.size !== hiddenIds.size || [...nextHidden].some(id => !hiddenIds.has(id));
    hiddenIds = nextHidden;
    if (changed) onChange();
  }

  // A change of category is felt as one haptic tick, with reduced motion too. With `animate`, the new tab's icon also
  // gives one pulse in step with it, growing just past full size, then settling; its highlight shows at once. The icon
  // starts from its resting size so nothing jumps on the first frame. A tab that comes out from behind More fades in
  // where it lands.
  /** @param {string} id */
  function select(id, { animate = false } = {}) {
    const previous = selectedTab();
    const wasShown = new Set(tabs.filter(tab => !tab.hidden));
    for (const tab of tabs) {
      if (tab.dataset.id === id) tab.setAttribute('aria-current', 'true');
      else tab.removeAttribute('aria-current');
    }
    fit();
    const current = selectedTab();
    if (!current || current === previous || !bar.offsetWidth) return;
    onSelect?.();
    if (!animate) return;
    pulseIcon(current.querySelector('.category-icon'));
    for (const tab of tabs) {
      if (!tab.hidden && !wasShown.has(tab)) tab.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: 'ease-out' });
    }
  }

  /** @param {Element | null} icon */
  function pulseIcon(icon) {
    pulseElement(icon);
  }

  // Runs before the menu opens, so aria-expanded still says whether this tap opens it or closes it.
  const moreClick = () => {
    if (more.getAttribute('aria-expanded') === 'true') return;
    onMore();
    if (prefersReducedMotion()) return;
    more.animate([
      { transform: 'scale(.6)', opacity: 0, easing: PULSE_OUT },
      { transform: 'scale(1.08)', opacity: 1, offset: PULSE_PEAK, easing: PULSE_SETTLE },
      { transform: 'scale(1)', opacity: 1 },
    ], { duration: PULSE_DURATION, pseudoElement: '::after' });
    pulseIcon(more.querySelector('svg'));
  };

  /** @type {{ id: number, x: number, y: number, timer: ReturnType<typeof setTimeout> } | null} */
  let press = null;
  let suppressClick = false;
  const endPress = () => {
    if (!press) return;
    clearTimeout(press.timer);
    press = null;
  };
  /** @param {PointerEvent} event */
  const pointerDown = event => {
    endPress();
    const tab = /** @type {HTMLElement | null} */ (/** @type {Element | null} */ (event.target)?.closest?.('.category-bar-tab') ?? null);
    if (!tab || event.pointerType !== 'touch' || !event.isPrimary) return;
    suppressClick = false;
    press = {
      id: event.pointerId, x: event.clientX, y: event.clientY,
      timer: setTimeout(() => {
        press = null;
        if (onHold(tab) !== false) suppressClick = true;
      }, HOLD_DELAY),
    };
  };
  /** @param {PointerEvent} event */
  const pointerMove = event => {
    if (press && press.id === event.pointerId
      && Math.hypot(event.clientX - press.x, event.clientY - press.y) > HOLD_SLOP) endPress();
  };
  // The tap that ends a hold doesn't also open the category, and the browser's own long-press menu stays away.
  // A tap on the open category, which has nothing to open, gives the tick and the icon's pulse a change would.
  /** @param {MouseEvent} event */
  const click = event => {
    if (!suppressClick) {
      const tab = /** @type {Element | null} */ (event.target)?.closest?.('.category-bar-tab');
      if (tab?.hasAttribute('aria-current')) {
        onSelect?.();
        if (!prefersReducedMotion()) pulseIcon(tab.querySelector('.category-icon'));
      }
      return;
    }
    suppressClick = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  /** @param {PointerEvent} event */
  const contextMenu = event => {
    if ((event.pointerType === 'touch' || press) && /** @type {Element | null} */ (event.target)?.closest?.('.category-bar-tab')) event.preventDefault();
  };
  bar.addEventListener('pointerdown', pointerDown);
  bar.addEventListener('pointermove', pointerMove);
  bar.addEventListener('pointerup', endPress);
  bar.addEventListener('pointercancel', endPress);
  bar.addEventListener('click', click, true);
  bar.addEventListener('contextmenu', contextMenu);
  more.addEventListener('click', moreClick);

  let connected = true;
  const observer = new ResizeObserver(fit);
  observer.observe(bar);
  fit();
  // The icons settle once the web font has loaded and the bar's height is final.
  document.fonts?.ready.then(() => { if (connected) fit(); });
  function pulseSelected() {
    const current = selectedTab();
    if (!current || !bar.offsetWidth) return;
    onSelect?.();
    if (!prefersReducedMotion()) pulseIcon(current.querySelector('.category-icon'));
  }

  return {
    get hiddenIds() { return hiddenIds; },
    shown: () => bar.offsetWidth > 0,
    /** @param {string | null} id */
    tab: id => tabs.find(tab => tab.dataset.id === id && !tab.hidden),
    more,
    select,
    pulseSelected,
    disconnect() {
      connected = false;
      observer.disconnect();
      endPress();
      bar.removeEventListener('pointerdown', pointerDown);
      bar.removeEventListener('pointermove', pointerMove);
      bar.removeEventListener('pointerup', endPress);
      bar.removeEventListener('pointercancel', endPress);
      bar.removeEventListener('click', click, true);
      bar.removeEventListener('contextmenu', contextMenu);
      more.removeEventListener('click', moreClick);
    },
  };
}
