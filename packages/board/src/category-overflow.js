function fittingTabs(tabs, budget, widths, gap) {
  const visible = [];
  for (const tab of tabs) {
    budget -= widths.get(tab) + (visible.length ? gap : 0);
    if (budget < 0) break;
    visible.push(tab);
  }
  return visible;
}

export function attachCategoryOverflow(strip, picker, { promotedId, canFit, onChange }) {
  const navigation = strip.parentElement;
  const actions = picker.parentElement;
  const label = picker.querySelector('.category-overflow-label');
  const optionsLabel = picker.getAttribute('aria-label');
  const tabsById = new Map([...strip.children].map(tab => [tab.dataset.id, tab]));
  let tabs = [...tabsById.values()];
  let widths;
  let visible = tabs;
  let hiddenIds = new Set();

  function fit() {
    const available = navigation.getBoundingClientRect().width;
    if (!available || !canFit()) {
      // With none hidden, every tab shows in its current order, so a reorder still reaches the visible ones.
      if (!hiddenIds.size) visible = tabs;
      return;
    }
    const focused = document.activeElement;
    if (!widths) {
      for (const tab of tabs) tab.hidden = false;
      widths = new Map(tabs.map(tab => [tab, tab.getBoundingClientRect().width]));
    }
    const { paddingInlineStart, paddingInlineEnd, columnGap } = getComputedStyle(strip);
    const gap = parseFloat(columnGap) || 0;
    const budget = available - parseFloat(paddingInlineStart) - parseFloat(paddingInlineEnd);
    label.hidden = true;
    let next = fittingTabs(tabs, budget - actions.getBoundingClientRect().width, widths, gap);
    if (next.length < tabs.length) {
      label.hidden = false;
      const moreBudget = budget - actions.getBoundingClientRect().width;
      const selected = tabs.find(tab => tab.getAttribute('aria-selected') === 'true');
      next = fittingTabs(tabs, moreBudget, widths, gap);
      if (selected && (!next.includes(selected) || selected.dataset.id === promotedId())) {
        next = fittingTabs(tabs.filter(tab => tab !== selected), moreBudget - widths.get(selected) - gap, widths, gap);
        next.push(selected);
      }
    }

    const shown = new Set(next);
    const overflow = tabs.filter(tab => !shown.has(tab));
    const nextHidden = new Set(overflow.map(tab => tab.dataset.id));
    const changed = hiddenIds.size !== nextHidden.size || [...nextHidden].some(id => !hiddenIds.has(id));
    visible = next;
    hiddenIds = nextHidden;
    // A class instead of `:has(.category-overflow-label:not([hidden]))`, which makes Chrome
    // restyle the whole page whenever any element is inserted, such as a task moved while dragging.
    picker.classList.toggle('has-overflow-label', !label.hidden);
    picker.setAttribute('aria-label', label.hidden ? optionsLabel : label.dataset.menuLabel);
    if (label.hidden) picker.dataset.tooltip = optionsLabel;
    else delete picker.dataset.tooltip;
    for (const [index, tab] of [...visible, ...overflow].entries()) {
      if (strip.children[index] !== tab) strip.insertBefore(tab, strip.children[index] ?? null);
      tab.hidden = !shown.has(tab);
    }
    if (changed) onChange();
    if (focused && tabsById.get(focused.dataset?.id) === focused && (focused.hidden || focused !== document.activeElement)) {
      (focused.hidden ? picker : focused).focus({ preventScroll: true });
    }
  }

  const observer = new ResizeObserver(fit);
  observer.observe(navigation);
  fit();
  return {
    get visible() { return visible; },
    get hiddenIds() { return hiddenIds; },
    fit,
    resize() { widths = undefined; fit(); },
    reorder(categories) { tabs = categories.map(({ id }) => tabsById.get(id)); fit(); },
    disconnect() { observer.disconnect(); },
  };
}
