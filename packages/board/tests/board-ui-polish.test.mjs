import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { account } from '../src/account.js';
import { syncCategoryManagerActions } from '../src/category-dialog-position.js';
import { attachBoardNavigation } from '../src/list-navigation.js';
import { revealOpenedCompleted } from '../src/list-scroll.js';
import { ease, easeMove, pressDownDuration, pressElement, pressOvershoot, pressPulseDuration, pressReleaseDuration, pressScale, pulseDuration, pulseElement, pulseOut, pulsePeak, pulseScale, pulseSettle, revealScreen, screenRevealTiming } from '../src/motion.js';
import { categoryPanelHTML, listHTML, searchResultsHTML, workspaceHTML } from '../src/view.js';

test('lists in a shared category omit the shared icon while individually shared lists keep it', () => {
  const ownShared = { id: 'list-1', name: 'Groceries', sharedId: 'sl-1', shared: { owner: 'owner-1' }, tasks: [] };
  const ownHtml = listHTML(ownShared, 0);
  assert.match(ownHtml, /data-shared/);
  assert.match(ownHtml, /data-action="list\.share".*?class="icon-button list-share-button"/);

  const inSharedCategory = {
    id: 'list-2',
    name: 'Trips',
    sharedId: 'sl-2',
    shared: { owner: 'owner-1', category: 'sc-1' },
    tasks: [],
  };
  const catListHtml = listHTML(inSharedCategory, 0);
  assert.match(catListHtml, /data-shared/);
  assert.doesNotMatch(catListHtml, /list-share-button/);
});

test('shared categories omit the sidebar shared icon and the duplicate board-end button', () => {
  const previousId = account.id;
  account.id = 'owner-1';
  try {
    const sharedWithLists = {
      id: 'cat-shared',
      name: 'Shared',
      sharedCategoryId: 'sc-1',
      lists: [{ id: 'list-1', name: 'Tasks', tasks: [] }],
    };
    const ownCategory = { id: 'cat-own', name: 'Own', lists: [{ id: 'list-2', name: 'Tasks', tasks: [] }] };
    const ws = workspaceHTML({ categories: [sharedWithLists, ownCategory], selectedId: sharedWithLists.id }, sharedWithLists, new Map());
    assert.doesNotMatch(ws, /category-shared-badge/);
    assert.doesNotMatch(ws, /category-tab-shared/);
    assert.doesNotMatch(categoryPanelHTML(sharedWithLists, new Map()), /board-shared-category/);

    account.id = null;
    const signedOutWs = workspaceHTML({ categories: [sharedWithLists, ownCategory], selectedId: sharedWithLists.id }, sharedWithLists, new Map());
    assert.doesNotMatch(signedOutWs, /category-shared-badge/);
    assert.doesNotMatch(signedOutWs, /category-tab-shared/);
  } finally {
    account.id = previousId;
  }
});

test('the mobile category bar is omitted when there is only one category and rendered with two or more', () => {
  const first = { id: 'cat-1', name: 'Personal', icon: 'home', lists: [{ id: 'list-1', name: 'Tasks', tasks: [] }] };
  const second = { id: 'cat-2', name: 'Work', icon: 'briefcase', lists: [{ id: 'list-2', name: 'Tasks', tasks: [] }] };

  const single = workspaceHTML({ categories: [first], selectedId: first.id }, first, new Map());
  assert.doesNotMatch(single, /class="category-bar"/);

  const multiple = workspaceHTML({ categories: [first, second], selectedId: first.id }, first, new Map());
  assert.match(multiple, /class="category-bar"/);
});

test('category manager New category button stays below the last category until the list overflows, then floats at the bottom', () => {
  const previousGetComputedStyle = globalThis.getComputedStyle;
  const styles = new WeakMap();
  globalThis.getComputedStyle = element => styles.get(element) ?? {};
  try {
    function makeManager({ open = true, fullScreen = true, accountPanel = false, panelHeight = 600, headingHeight = 56, actionsHeight = 76, listContentHeight = 200, listPaddingBottom = 0, warningHeight = 0 } = {}) {
      const attrs = new Set(fullScreen ? ['data-full-screen'] : []);
      const classes = new Set(accountPanel ? ['account-panel-dialog'] : []);
      const styleMap = new Map();
      const warning = {
        classList: { contains: () => false },
        hidden: warningHeight === 0,
        offsetHeight: warningHeight,
      };
      const categoriesWrap = {
        classList: { contains: name => name === 'category-manager-categories' },
        hidden: false,
        offsetHeight: listContentHeight,
      };
      const list = {
        scrollHeight: listContentHeight + listPaddingBottom,
      };
      const heading = { offsetHeight: headingHeight };
      const actions = { offsetHeight: actionsHeight };
      const body = {
        children: [warning, categoriesWrap],
        querySelector: selector => (selector === '.managed-categories' ? list : null),
      };
      const panel = {
        clientHeight: panelHeight,
        querySelector: selector => ({
          ':scope > .compact-dialog-heading': heading,
          ':scope > .compact-dialog-body': body,
          ':scope > .dialog-actions': actions,
        }[selector] ?? null),
      };
      styles.set(body, { paddingTop: '3px', paddingBottom: '0px', rowGap: '12px' });
      styles.set(list, { paddingBottom: `${listPaddingBottom}px` });
      styles.set(warning, { marginTop: '8px', marginBottom: '0px' });
      return {
        open,
        list,
        styleMap,
        classList: { contains: name => classes.has(name) },
        hasAttribute: name => attrs.has(name),
        removeAttribute: name => attrs.delete(name),
        toggleAttribute: (name, force) => (force ? attrs.add(name) : attrs.delete(name)),
        style: {
          setProperty: (name, value) => styleMap.set(name, value),
          removeProperty: name => styleMap.delete(name),
        },
        querySelector: selector => (selector === ':scope > .compact-dialog' ? panel : null),
      };
    }

    // Short list fits on screen: button stays inline below the last category.
    const shortManager = makeManager({ panelHeight: 600, listContentHeight: 208 });
    assert.equal(syncCategoryManagerActions(shortManager), false);
    assert.equal(shortManager.hasAttribute('data-actions-floating'), false);
    assert.equal(shortManager.styleMap.has('--category-manager-floating-clearance'), false);

    // Long list overflows screen: button pins to the bottom as a floating button.
    const longManager = makeManager({ panelHeight: 600, listContentHeight: 520, actionsHeight: 76 });
    assert.equal(syncCategoryManagerActions(longManager), true);
    assert.equal(longManager.hasAttribute('data-actions-floating'), true);
    assert.equal(longManager.styleMap.get('--category-manager-floating-clearance'), '84px');

    // Re-measuring with the floating clearance padding applied stays stable without oscillating.
    styles.set(longManager.list, { paddingBottom: '84px' });
    longManager.list.scrollHeight = 520 + 84;
    assert.equal(syncCategoryManagerActions(longManager), true);

    // Shrinking the list so it fits again returns the button inline below the last category.
    longManager.list.scrollHeight = 208 + 84;
    assert.equal(syncCategoryManagerActions(longManager), false);
    assert.equal(longManager.hasAttribute('data-actions-floating'), false);
    assert.equal(longManager.styleMap.has('--category-manager-floating-clearance'), false);

    // Settings Manage categories panel uses the same overflow behavior.
    const settingsManager = makeManager({ fullScreen: false, accountPanel: true, panelHeight: 500, listContentHeight: 450 });
    assert.equal(syncCategoryManagerActions(settingsManager), true);
    assert.equal(settingsManager.hasAttribute('data-actions-floating'), true);

    // Compact modal dialog does not switch to floating actions.
    const modalManager = makeManager({ fullScreen: false, accountPanel: false, panelHeight: 500, listContentHeight: 600 });
    assert.equal(syncCategoryManagerActions(modalManager), false);
    assert.equal(modalManager.hasAttribute('data-actions-floating'), false);
  } finally {
    globalThis.getComputedStyle = previousGetComputedStyle;
  }
});

test('workspace renders categories and Archived in the sidebar and title, Search, and Settings in the top bar', () => {
  const active = { id: 'cat-1', name: 'Personal', icon: 'home', lists: [{ id: 'list-1', name: 'Tasks', tasks: [] }] };
  const archived = { id: 'cat-2', name: 'Old', icon: 'archive', archivedAt: 1700000000000, lists: [] };
  const html = workspaceHTML({ categories: [active, archived], selectedId: active.id }, active, new Map());

  assert.match(
    html,
    /<div class="sidebar">.*?<div class="desktop-category-navigation">.*?id="desktop-category-archived".*?class="sidebar-resize".*?<\/div>\s*<div class="category-navigation">/s,
  );
  assert.doesNotMatch(html, /id="sidebar-category-manage"/);
  assert.match(
    html,
    /<div class="category-navigation">.*?<div class="category-title-trigger"><h1 id="category-heading"[^>]*>Personal<\/h1>.*?id="category-menu"[^>]*data-id="cat-1".*?<\/div>.*?data-action="search".*?data-action="settings".*?<\/div>/s,
  );
  const sidebarHtml = html.slice(html.indexOf('<div class="sidebar">'), html.indexOf('<div class="category-navigation">'));
  assert.match(sidebarHtml, /id="desktop-sidebar-search"[^>]*class="[^"]*sidebar-search-row[^"]*"[^>]*data-action="search"/);
  assert.match(sidebarHtml, /id="desktop-sidebar-settings"[^>]*class="[^"]*sidebar-settings-row[^"]*"[^>]*data-action="settings"/);

  const loadCss = url => readFileSync(url, 'utf8')
    .replace(/@import\s+['"]([^'"]+)['"]\s*;/g, (_, rel) => loadCss(new URL(rel, url)));
  const allCss = loadCss(new URL('../src/styles.css', import.meta.url));
  assert.match(
    allCss,
    /\.category-title-trigger:not\(:has\(>input\.category-title-input\)\)>?\.category-menu-button:not\(\[hidden\]\)/,
  );
  // Search, Archived and Settings show their labels at rest when the sidebar is open, fading out only when collapsed.
  assert.match(
    allCss,
    /\[data-sidebar="collapsed"\]\s*:is\(\.category-tab,\.category-archived-row,\.sidebar-search-row,\.sidebar-settings-row\)\s*\.category-name\s*\{\s*opacity:0\s*\}/,
  );
  assert.match(
    allCss,
    /\[data-category-tabs="side"\]\s*\.sidebar>\.sidebar-search-row/,
  );
  assert.match(
    allCss,
    /\[data-category-tabs="side"\]\s*\.sidebar>\.sidebar-settings-row/,
  );
  assert.doesNotMatch(
    allCss,
    /\.category-add-row\s*\.category-name\s*\{\s*opacity:0\s*\}/,
  );
  // Keep New category visible in the sidebar while dragging tasks, notes, or lists.
  assert.doesNotMatch(allCss, /\.board\.drag-active\)\s*\.category-tab-actions/);
  assert.doesNotMatch(allCss, /\.has-(?:task|list)-drag-ghost[^{]*\.category-tab-actions/);
  // Chromium/WebKit must reset scrollbar-width/color after desktop.css sets scrollbar-width:thin
  // and scope the negative-margin gutter to ::-webkit-scrollbar so Firefox doesn't stretch category
  // hover highlights into the sidebar's right padding when overlay or thin scrollbars are used.
  const thinScrollbarIndex = allCss.indexOf('scrollbar-width:thin; scrollbar-color:var(--list-scrollbar-thumb) transparent');
  const webkitResetMatch = allCss.match(
    /@supports selector\(::-webkit-scrollbar-thumb\)\s*\{\s*:root\[data-category-tabs="side"\]\s*\.category-tabs\s*\{\s*scrollbar-gutter:stable;\s*scrollbar-width:auto;\s*scrollbar-color:auto;\s*margin-inline-end:calc\(-1 \* var\(--sidebar-padding\)\);\s*padding-inline-end:max\(0px,calc\(var\(--sidebar-padding\) - var\(--list-scrollbar-width\)\)\)\s*\}\s*\}/,
  );
  assert.ok(thinScrollbarIndex >= 0 && webkitResetMatch && webkitResetMatch.index > thinScrollbarIndex);
  // Keep the resize handle flush inside the sidebar so Gecko/WebRender never leaves an unrepainted overhang strip.
  assert.match(allCss, /\.sidebar\s*\{[^}]*overflow:clip;/s);
  assert.doesNotMatch(allCss, /\.sidebar\s*\{[^}]*container-type:/s);
  assert.match(allCss, /\.sidebar-resize\s*\{[^}]*inset-inline-end:0;/s);
  // Sidebar keeps its hairline divider and casts a drop shadow while the board scrolls sideways,
  // disabled on Omarchy themes (default transparent) and enabled on Noticas's own themes.
  assert.match(allCss, /--scroll-shadow-color:var\(--theme-scroll-shadow-color,transparent\);/);
  assert.match(allCss, /\[data-palette="noticas-light"\][^}]*--theme-scroll-shadow-color:rgb\(0 0 0 \/ 7%\)/s);
  assert.match(allCss, /\[data-palette="noticas-dark"\][^}]*--theme-scroll-shadow-color:rgb\(0 0 0 \/ 25%\)/s);
  assert.doesNotMatch(allCss, /\[data-palette="tokyo-night"\][^}]*--theme-scroll-shadow-color:/s);
  // Lists on wider screens keep a fixed gap under Add, and each card fades its own rows there, in every theme.
  assert.match(
    allCss,
    /\.list-head::after\s*\{[^}]*box-shadow:0 0 0 20px var\(--paper\);\s*clip-path:inset\(-1px 0 0\)/s,
  );
  assert.match(allCss, /:is\(\.list-card,\.completed-section-container\)::before\s*\{[^}]*position:sticky;[^}]*background:linear-gradient\(var\(--surface-fill\) 25%,transparent\);/s);
  assert.match(allCss, /\.list-card:has\(>\.task\.task-drop-placeholder\.task-drop-alone:not\(\.note\),>\.note\.task-drop-placeholder\)::before\s*\{\s*display:none\s*\}/);
  assert.match(
    allCss,
    /\.sidebar\s*\{[^}]*box-shadow:inset -1px 0 var\(--panel-line\),1px 0 4px color-mix\(in srgb,var\(--scroll-shadow-color\) calc\(100% \* var\(--sidebar-shadow,0\)\),transparent\);/s,
  );
  // Desktop top bar and sidebar share one sidebar-colour rule, and #task-search sits outside <header class="topbar">
  // so the floating search palette always keeps the page's colours.
  assert.match(html, /<\/header>\s*<form id="task-search"/);
  assert.match(
    allCss,
    /:root:not\(\[data-category-tabs="side"\]\)\s*\.topbar,\s*:root\[data-category-tabs="side"\]\s*\.sidebar\s*\{[^}]*--ink:var\(--sidebar-ink\);[^}]*background:var\(--sidebar-fill\);/s,
  );
  // Compact horizontal desktop tabs collapse inactive label columns to 0fr in normal flex flow (keeping accessible names
  // intact and avoiding mid-transition ellipsis) and transition grid-template-columns under reduced-motion:no-preference.
  assert.match(
    allCss,
    /:root:not\(\[data-category-tabs="side"\]\)\[data-category-tabs-compact="compact"\]\s*\.category-tab\[aria-selected="false"\]:has\(\.category-icon\)\s*\.category-tab-content\s*\{\s*grid-template-columns:auto 0fr;\s*column-gap:0;\s*min-width:var\(--control-sm\);\s*padding:var\(--space-1-5\) var\(--space-2\)\s*\}/,
  );
  assert.match(
    allCss,
    /:root:not\(\[data-category-tabs="side"\]\)\[data-category-tabs-compact="compact"\]\s*\.category-tab\[aria-selected="false"\]:has\(\.category-icon\)\s*\.category-name\s*\{\s*opacity:0;\s*text-overflow:clip\s*\}/,
  );
  assert.match(
    allCss,
    /:root:not\(\[data-category-tabs="side"\]\)\s*\.category-tab\[aria-selected="true"\]:has\(\.category-icon\)\s*\.category-tab-content\s*\{\s*transition:grid-template-columns var\(--duration-medium\) var\(--ease-move\),column-gap var\(--duration-medium\) var\(--ease-move\),padding-inline var\(--duration-medium\) var\(--ease-move\)\s*\}/,
  );
  // Phone top bar and bottom category bar scroll shadows stay subtle.
  assert.match(
    allCss,
    /main:has\(\.add-task-fab\) \.board > \.list::before\s*\{[^}]*box-shadow:0 1px 4px var\(--scroll-shadow-color\);/s,
  );
  assert.match(
    allCss,
    /main:has\(\.category-bar\) \.board > \.list::after\s*\{[^}]*box-shadow:0 -1px 4px var\(--scroll-shadow-color\);/s,
  );
  // Desktop sidebar notice offset must appear after base #board-notices in the cascade.
  const baseNoticeIdx = allCss.indexOf('#board-notices {\n  position:fixed;');
  const desktopNoticeIdx = allCss.indexOf('#board-notices { --notice-left:var(--sidebar-width) }');
  assert.ok(baseNoticeIdx >= 0 && desktopNoticeIdx > baseNoticeIdx, 'desktop #board-notices override follows base rule');
});

test('board background drag-pan works on list padding and gaps while ignoring cards and native scrollbars', async () => {
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  const previousGetComputedStyle = globalThis.getComputedStyle;
  const styles = new WeakMap();

  function makeEventTarget() {
    const listeners = new Map();
    return {
      addEventListener(type, fn, options) {
        const list = listeners.get(type) ?? [];
        const entry = { fn, once: Boolean(options?.once) };
        list.push(entry);
        listeners.set(type, list);
        options?.signal?.addEventListener('abort', () => {
          const current = listeners.get(type);
          if (current) listeners.set(type, current.filter(item => item !== entry));
        });
      },
      removeEventListener(type, fn) {
        const current = listeners.get(type);
        if (current) listeners.set(type, current.filter(item => item.fn !== fn));
      },
      dispatch(type, event) {
        const current = [...(listeners.get(type) ?? [])];
        for (const entry of current) {
          if (entry.once) this.removeEventListener(type, entry.fn);
          entry.fn(event);
        }
      },
    };
  }

  function makeClassList(initial = []) {
    const set = new Set(initial);
    return {
      add: name => set.add(name),
      remove: name => set.delete(name),
      contains: name => set.has(name),
    };
  }

  function makeElement(classes = [], extra = {}) {
    const classList = makeClassList(classes);
    return {
      classList,
      matches: selector => selector.split(',').some(part => {
        const name = part.trim();
        return name.startsWith('.') && classList.contains(name.slice(1));
      }),
      ...extra,
    };
  }

  const fakeWindow = makeEventTarget();
  const fakeDocument = makeEventTarget();
  globalThis.window = fakeWindow;
  globalThis.document = fakeDocument;
  globalThis.getComputedStyle = element => styles.get(element) ?? { direction: 'ltr' };

  try {
    const captured = new Set();
    const board = {
      ...makeEventTarget(),
      classList: makeClassList(['board']),
      scrollWidth: 1200,
      clientWidth: 600,
      scrollLeft: 100,
      setPointerCapture: id => captured.add(id),
      hasPointerCapture: id => captured.has(id),
      releasePointerCapture: id => captured.delete(id),
    };
    const nav = attachBoardNavigation(board, () => false, () => true);

    function drag(target, { startX = 200, endX = 140 } = {}) {
      const before = board.scrollLeft;
      board.dispatch('pointerdown', { target, pointerType: 'mouse', button: 0, isPrimary: true, pointerId: 1, clientX: startX });
      board.dispatch('pointermove', { target, pointerType: 'mouse', pointerId: 1, clientX: endX });
      board.dispatch('pointerup', { type: 'pointerup', target, pointerType: 'mouse', pointerId: 1, clientX: endX });
      return board.scrollLeft - before;
    }

    // Direct board background and transparent list layout containers pan the board.
    assert.equal(drag(board), 60);
    assert.equal(drag(makeElement(['list'])), 60);
    assert.equal(drag(makeElement(['list-content'])), 60);
    assert.equal(drag(makeElement(['task-list'])), 60);
    assert.equal(drag(makeElement(['board-end-actions'])), 60);

    // Non-overflowing list-body (including its 64px bottom padding and empty gutter) pans the board.
    const shortBody = makeElement(['list-body'], {
      scrollHeight: 200,
      clientHeight: 200,
      clientLeft: 0,
      clientWidth: 304,
      getBoundingClientRect: () => ({ left: 100, width: 316 }),
    });
    assert.equal(drag(shortBody, { startX: 250, endX: 200 }), 50);
    assert.equal(drag(shortBody, { startX: 410, endX: 360 }), 50);

    // Overflowing list-body pans in its main area (e.g. 64px bottom padding), but not on its native scrollbar.
    const longBody = makeElement(['list-body'], {
      scrollHeight: 900,
      clientHeight: 400,
      clientLeft: 0,
      clientWidth: 304,
      getBoundingClientRect: () => ({ left: 100, width: 316 }),
    });
    assert.equal(drag(longBody, { startX: 250, endX: 200 }), 50);
    assert.equal(drag(longBody, { startX: 404, endX: 350 }), 0);

    // RTL overflowing list-body excludes the left-side native scrollbar.
    const rtlBody = makeElement(['list-body'], {
      scrollHeight: 900,
      clientHeight: 400,
      clientLeft: 12,
      clientWidth: 304,
      getBoundingClientRect: () => ({ left: 100, width: 316 }),
    });
    styles.set(rtlBody, { direction: 'rtl' });
    assert.equal(drag(rtlBody, { startX: 106, endX: 60 }), 0);
    assert.equal(drag(rtlBody, { startX: 200, endX: 160 }), 40);

    // Cards, completed toggle, and Firefox custom scrollbar never start board panning.
    assert.equal(drag(makeElement(['completed-toggle'])), 0);
    assert.equal(drag(makeElement(['task'])), 0);
    assert.equal(drag(makeElement(['list-scrollbar'])), 0);

    nav.dispose();
    await new Promise(resolve => setTimeout(resolve, 0));
  } finally {
    globalThis.window = previousWindow;
    globalThis.document = previousDocument;
    globalThis.getComputedStyle = previousGetComputedStyle;
  }
});

test('search results show category icons alongside category names unless scoped to one category', () => {
  const category = { id: 'cat-1', name: 'Noticas', icon: 'bulb', lists: [] };
  const archivedCategory = { id: 'cat-2', name: 'Old', icon: 'home', archivedAt: 1700000000000, lists: [] };
  const list = { id: 'list-1', name: 'Now', tasks: [] };
  const task = { id: 't-1', title: 'Ship icons', details: '', done: false };

  const unscoped = searchResultsHTML([{ category, list, task, excerpt: '', titleMatches: [], excerptMatches: [] }]);
  assert.match(unscoped, /class="search-result-meta"><svg class="category-icon"[\s\S]*?Noticas/);

  const archived = searchResultsHTML([{ category: archivedCategory, list, task, excerpt: '', titleMatches: [], excerptMatches: [] }]);
  assert.match(archived, /class="search-result-archived"[\s\S]*?<svg class="category-icon"[\s\S]*?Old/);

  const scoped = searchResultsHTML([{ category, list, task, excerpt: '', titleMatches: [], excerptMatches: [] }], { scopedToCategory: true });
  assert.doesNotMatch(scoped, /class="category-icon"/);
});

test('expanding completed tasks scrolls the list down without pushing the toggle header off the top', () => {
  const previousMatchMedia = globalThis.matchMedia;
  globalThis.matchMedia = () => ({ matches: false });
  try {
    let scrolledBy = null;
    const body = {
      isConnected: true,
      getBoundingClientRect: () => ({ top: 100, bottom: 500 }),
      scrollBy: options => { scrolledBy = options; },
    };
    const toggle = { getBoundingClientRect: () => ({ top: 460, bottom: 500 }) };
    const section = {
      open: true,
      isConnected: true,
      classList: { contains: () => false },
      closest: selector => (selector === '.list-body' ? body : null),
      querySelector: selector => (selector === ':scope > .completed-toggle' ? toggle : null),
      getBoundingClientRect: () => ({ top: 460, bottom: 680 }),
    };

    revealOpenedCompleted(section);
    assert.deepEqual(scrolledBy, { top: 180, behavior: 'smooth' });

    // When the expanded section is taller than the remaining space above the header, cap scroll so the header stays visible.
    scrolledBy = null;
    section.getBoundingClientRect = () => ({ top: 460, bottom: 1200 });
    revealOpenedCompleted(section);
    assert.deepEqual(scrolledBy, { top: 360, behavior: 'smooth' });
  } finally {
    globalThis.matchMedia = previousMatchMedia;
  }
});

test('revealScreen fades a newly loaded screen in and skips animation under reduced motion', () => {
  const previousMatchMedia = globalThis.matchMedia;
  let reduced = false;
  globalThis.matchMedia = () => ({ matches: reduced });
  try {
    const calls = [];
    const animation = { cancel() {} };
    const main = {
      animate(keyframes, options) {
        calls.push({ keyframes, options });
        return animation;
      },
    };

    assert.equal(revealScreen(main), animation);
    assert.deepEqual(calls, [{ keyframes: [{ opacity: 0 }, { opacity: 1 }], options: screenRevealTiming }]);

    reduced = true;
    assert.equal(revealScreen(main), null);
    assert.equal(calls.length, 1);

    reduced = false;
    assert.equal(revealScreen(null), null);
    assert.equal(revealScreen({}), null);
  } finally {
    globalThis.matchMedia = previousMatchMedia;
  }
});

test('pressElement dips down quickly, snaps back past rest, and skips animation under reduced motion', () => {
  const previousMatchMedia = globalThis.matchMedia;
  let reduced = false;
  globalThis.matchMedia = () => ({ matches: reduced });
  try {
    const calls = [];
    const animation = { cancel() {} };
    const button = {
      animate(keyframes, options) {
        calls.push({ keyframes, options });
        return animation;
      },
    };

    assert.equal(pressElement(button), animation);
    assert.deepEqual(calls, [{
      keyframes: [
        { transform: 'scale(1)', easing: pulseOut },
        { transform: `scale(${pressScale})`, offset: pressDownDuration / pressPulseDuration, easing: ease },
        { transform: `scale(${pressOvershoot})`, offset: (pressDownDuration + pressReleaseDuration * 0.55) / pressPulseDuration, easing: easeMove },
        { transform: 'scale(1)' },
      ],
      options: { duration: pressPulseDuration },
    }]);

    reduced = true;
    assert.equal(pressElement(button), null);
    assert.equal(calls.length, 1);

    reduced = false;
    assert.equal(pressElement(null), null);
    assert.equal(pressElement({}), null);
  } finally {
    globalThis.matchMedia = previousMatchMedia;
  }
});

test('pulseElement swells to pulseScale, settles back to rest, and skips animation under reduced motion', () => {
  const previousMatchMedia = globalThis.matchMedia;
  let reduced = false;
  globalThis.matchMedia = () => ({ matches: reduced });
  try {
    const calls = [];
    const animation = { cancel() {} };
    const icon = {
      animate(keyframes, options) {
        calls.push({ keyframes, options });
        return animation;
      },
    };

    assert.equal(pulseElement(icon), animation);
    assert.deepEqual(calls, [{
      keyframes: [
        { transform: 'scale(1)', easing: pulseOut },
        { transform: `scale(${pulseScale})`, offset: pulsePeak, easing: pulseSettle },
        { transform: 'scale(1)' },
      ],
      options: { duration: pulseDuration },
    }]);

    reduced = true;
    assert.equal(pulseElement(icon), null);
    assert.equal(calls.length, 1);

    reduced = false;
    assert.equal(pulseElement(null), null);
    assert.equal(pulseElement({}), null);
  } finally {
    globalThis.matchMedia = previousMatchMedia;
  }
});

test('list Add button pulses its plus icon on click using the same pulse as sidebar category icons', () => {
  const appJs = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  const opsJs = readFileSync(new URL('../src/task-and-note-ops.js', import.meta.url), 'utf8');
  const androidBoard = readFileSync(new URL('../../../apps/android/app/src/main/java/com/grupico/noticas/BoardAdapter.java', import.meta.url), 'utf8');
  const androidStyle = readFileSync(new URL('../../../apps/android/app/src/main/java/com/grupico/noticas/UiStyle.java', import.meta.url), 'utf8');
  assert.match(appJs, /function pulseSidebarTab\(id\)\s*\{\s*pulseElement\(/);
  assert.match(opsJs, /target\.classList\.contains\('task-add-button'\)[\s\S]*?pulseElement\(addButton\?\.querySelector\('svg'\)\)/);
  assert.match(androidBoard, /private LinearLayout addButton\([\s\S]*?UiStyle\.pulseIcon\(plus\);/);
  assert.match(androidStyle, /static void pulseIcon\(View icon\)[\s\S]*?scaleX\(1\.16f\)\.scaleY\(1\.16f\)\.setDuration\(90\)[\s\S]*?setDuration\(250\)/);
});

test('category switch fade on web and Android shares two-phase timing, curves, FAB exit, and reduced-motion guards', async () => {
  const previousMatchMedia = globalThis.matchMedia;
  globalThis.matchMedia = () => ({ matches: false });
  try {
    const { categoryFadeOutDuration, categoryFadeInDuration, categoryFadeEasing, categoryFadeOutTiming, categoryFadeInTiming } = await import('../src/board-motion.js');
    const androidFade = readFileSync(new URL('../../../apps/android/app/src/main/java/com/grupico/noticas/CategoryFade.java', import.meta.url), 'utf8');
    const outMatch = androidFade.match(/static final long OUT_MS = (\d+)L;/);
    const inMatch = androidFade.match(/static final long IN_MS = (\d+)L;/);
    assert.ok(outMatch && inMatch, 'Android CategoryFade OUT_MS and IN_MS constants should exist');
    const androidOut = Number(outMatch[1]);
    const androidIn = Number(inMatch[1]);

    assert.equal(categoryFadeOutDuration, androidOut);
    assert.equal(categoryFadeInDuration, androidIn);
    assert.deepEqual(categoryFadeOutTiming, { duration: androidOut, easing: categoryFadeEasing, fill: 'forwards' });
    assert.deepEqual(categoryFadeInTiming, { delay: androidOut, duration: androidIn, easing: categoryFadeEasing, fill: 'backwards' });
    assert.match(androidFade, /ValueAnimator\.areAnimatorsEnabled\(\)/);

    const chromeCss = readFileSync(new URL('../src/styles/chrome.css', import.meta.url), 'utf8');
    const dialogsCss = readFileSync(new URL('../src/styles/dialogs.css', import.meta.url), 'utf8');
    assert.match(chromeCss, /\.board-outgoing\.category-fade-outgoing,\.list-tabs-outgoing\.category-fade-outgoing/);
    assert.match(chromeCss, /\.category-navigation\.category-title-outgoing/);
    assert.match(chromeCss, /\.add-task-fab\.fab-outgoing/);
    assert.match(dialogsCss, /\.board-outgoing\[data-has-fab\]/);
    assert.match(dialogsCss, /\.board-outgoing,\.list-tabs-outgoing,\.list-nav-outgoing,\.category-title-outgoing,\.fab-outgoing\s*\{\s*display:none\s*\}/);
  } finally {
    globalThis.matchMedia = previousMatchMedia;
  }
});

test('createCategoryFade fades outgoing copies out, fades incoming elements in, handles empty-category FAB exit, and settles cleanly', async () => {
  const previousMatchMedia = globalThis.matchMedia;
  const previousGetComputedStyle = globalThis.getComputedStyle;
  globalThis.matchMedia = () => ({ matches: false });
  const styles = new WeakMap();
  globalThis.getComputedStyle = el => styles.get(el) ?? { opacity: '1', paddingBlockEnd: '0px', getPropertyValue: () => '' };
  try {
    const { categoryFadeOutTiming, categoryFadeInTiming } = await import('../src/board-motion.js');
    const { createCategoryFade } = await import('../src/category-fade.js');

    const makeEl = ({ id = '', rect = { left: 0, top: 0, width: 100, height: 40 }, opacity = 1, hidden = false, parent = null } = {}) => {
      const classes = new Set();
      const animations = [];
      let removed = false;
      const el = {
        id,
        hidden,
        dataset: {},
        style: { setProperty() {} },
        classList: { add: name => classes.add(name), contains: name => classes.has(name) },
        getBoundingClientRect: () => rect,
        getAttribute: () => null,
        removeAttribute: name => { if (name === 'id') el.id = ''; },
        querySelector: () => null,
        querySelectorAll: () => [],
        closest: sel => (sel === '.list-navigation' ? parent : null),
        cloneNode: () => makeEl({ id, rect, opacity, hidden }),
        append: () => {},
        remove: () => { removed = true; },
        get removed() { return removed; },
        get classes() { return classes; },
        get animations() { return animations; },
        animate(keyframes, timing) {
          let resolveFinished;
          const finished = new Promise(resolve => { resolveFinished = resolve; });
          const anim = {
            keyframes,
            timing,
            cancelled: false,
            finished,
            cancel() { anim.cancelled = true; resolveFinished(); },
            finish() { resolveFinished(); },
          };
          animations.push(anim);
          return anim;
        },
      };
      styles.set(el, { opacity: String(opacity), paddingBlockEnd: '12px', getPropertyValue: () => '0px' });
      return el;
    };

    const oldNav = makeEl({ rect: { left: 0, top: 52, width: 390, height: 44 } });
    const oldTabs = makeEl({ rect: { left: 0, top: 52, width: 390, height: 44 }, parent: oldNav });
    const oldFab = makeEl({ id: 'old-fab', rect: { left: 310, top: 720, width: 56, height: 56 } });
    const oldBoard = makeEl({ id: 'board', rect: { left: 0, top: 96, width: 390, height: 680 } });
    const panel = {
      querySelector: sel => (sel === ':scope > .add-task-fab' ? oldFab : null),
    };
    styles.set(panel, { getPropertyValue: () => '0px' });
    const heading = makeEl({ id: 'category-heading', rect: { left: 12, top: 4, width: 80, height: 44 } });
    const trigger = makeEl({ rect: { left: 12, top: 4, width: 80, height: 44 } });
    const nav = {
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 390, height: 52 }),
      querySelector: sel => (sel === '.category-title-trigger' ? trigger : null),
    };

    const placed = [];
    const doc = {
      documentElement: { classList: { contains: () => false } },
      createElement: () => makeEl({ rect: { left: 0, top: 0, width: 390, height: 52 } }),
      querySelector: sel => ({
        '#category-panel': panel,
        '.category-navigation': nav,
        '#category-heading': heading,
        '#category-menu': null,
        '#category-share': null,
      }[sel] ?? null),
      querySelectorAll: sel => (sel === '#category-share,#category-heading,#category-menu' ? [heading] : []),
    };
    const app = { querySelector: () => null };
    const fade = createCategoryFade({
      app,
      reducedMotion: () => false,
      placeOutgoingBoard: (el, bounds) => placed.push({ kind: 'board', el, bounds }),
      placeOutgoingSurface: (el, bounds, className) => placed.push({ kind: className, el, bounds }),
      doc,
    });

    // Switching from a category with lists to an empty category fades out board, full list-navigation, title, and FAB.
    const captured = fade.capture({
      outgoing: oldBoard, boardScroll: 0, listScroll: new Map(),
      previousListTabs: oldTabs, listTabsScroll: 0, nextHasLists: false,
    });
    const newBoard = makeEl({ id: 'board', rect: { left: 0, top: 52, width: 390, height: 724 } });
    fade.play(captured, { board: newBoard, listTabs: null });

    assert.deepEqual(placed.map(p => p.kind), ['board', 'list-nav-outgoing', 'category-title-outgoing', 'fab-outgoing']);
    assert.equal(oldBoard.dataset.hasFab, '');
    assert.deepEqual(oldBoard.animations[0].timing, categoryFadeOutTiming);
    assert.deepEqual(oldNav.animations[0].timing, categoryFadeOutTiming);
    assert.deepEqual(newBoard.animations[0].timing, categoryFadeInTiming);
    assert.deepEqual(heading.animations[0].timing, categoryFadeInTiming);

    // Settling cancels all active animations and removes outgoing copies immediately.
    fade.settle();
    assert.equal(oldBoard.removed, true);
    assert.equal(oldNav.removed, true);
    assert.equal(newBoard.animations[0].cancelled, true);
    assert.equal(heading.animations[0].cancelled, true);
  } finally {
    globalThis.matchMedia = previousMatchMedia;
    globalThis.getComputedStyle = previousGetComputedStyle;
  }
});

test('overdue dot follows rounded corners, list kebab shows on list hover, list tabs omit kebab, and sound prompt is gone', () => {
  const chromeCss = readFileSync(new URL('../src/styles/chrome.css', import.meta.url), 'utf8');
  const dialogsCss = readFileSync(new URL('../src/styles/dialogs.css', import.meta.url), 'utf8');
  const viewJs = readFileSync(new URL('../src/view.js', import.meta.url), 'utf8');
  const androidTabs = readFileSync(new URL('../../../apps/android/app/src/main/java/com/grupico/noticas/ListTabBarView.java', import.meta.url), 'utf8');
  const androidMain = readFileSync(new URL('../../../apps/android/app/src/main/java/com/grupico/noticas/MainActivity.java', import.meta.url), 'utf8');

  assert.match(chromeCss, /\.overdue-dot\s*\{[^}]*border-radius:var\(--radius-check\)/);
  assert.match(chromeCss, /\.list:hover>\.list-head>\[data-action="list\.menu"\]/);
  assert.equal((chromeCss.match(/\.list:not\(\.drag-ghost\)>\.list-head>\[data-action="list\.menu"\]/g) ?? []).length, 2);
  assert.doesNotMatch(chromeCss, /\.list-tab-menu/);
  assert.doesNotMatch(viewJs, /list-tab-menu/);
  assert.doesNotMatch(viewJs, /id="sound-prompt"/);
  assert.match(dialogsCss, /\.reminder-calendar\s*\{[^}]*touch-action:pan-y/);
  assert.doesNotMatch(androidTabs, /dots-vertical/);
  assert.doesNotMatch(androidTabs, /onMoveList/);
  assert.doesNotMatch(androidMain, /soundPromptDue/);
});

test('consecutive same-direction swipes keep heading to the target, completion focus avoids scroll, reminder pill avoids extra margin, and staged Android images open viewer/editor', () => {
  const listNavJs = readFileSync(new URL('../src/list-navigation.js', import.meta.url), 'utf8');
  const appJs = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  const mediaCss = readFileSync(new URL('../src/styles/media.css', import.meta.url), 'utf8');
  const dialogsCss = readFileSync(new URL('../src/styles/dialogs.css', import.meta.url), 'utf8');
  const snapHelper = readFileSync(new URL('../../../apps/android/app/src/main/java/com/grupico/noticas/ListSnapHelper.java', import.meta.url), 'utf8');
  const taskScreens = readFileSync(new URL('../../../apps/android/app/src/main/java/com/grupico/noticas/TaskAndNoteScreens.java', import.meta.url), 'utf8');

  assert.match(listNavJs, /caughtTarget/);
  assert.match(listNavJs, /boosted:\s*true/);
  assert.match(snapHelper, /caughtTarget/);
  assert.match(snapHelper, /boosted = true/);
  assert.match(appJs, /find\(document, focus\)\?\.focus\(\{\s*preventScroll:\s*true\s*\}\)/);
  assert.doesNotMatch(mediaCss, /\.task-sheet-tools \.task-screen-reminder-button\.has-value\s*\{[^}]*margin-inline-start/);
  assert.match(dialogsCss, /#task-screen\.task-sheet \.task-screen-footer > \.task-sheet-tools\s*\{[^}]*gap:var\(--space-1\)/);
  assert.match(taskScreens, /showStagedImageViewer\(/);
  assert.doesNotMatch(taskScreens, /if \(compactIconOnly\) pillLp\.leftMargin/);
  assert.match(dialogsCss, /dialog\.account-panel-dialog:not\(\.dialog-closing\):has\(\.appearance-page\)::backdrop\s*\{[^}]*rgb\(0 0 0 \/ 24%\)/);
  assert.match(dialogsCss, /\.task-screen-reminder-button\s*\{[^}]*color:var\(--quiet-icon\)/);
  const selfServiceAuthJs = readFileSync(new URL('../src/self-service-auth.js', import.meta.url), 'utf8');
  assert.match(selfServiceAuthJs, /danger \? 'danger-button' : 'primary-button is-solid'/);
});

test('item field prompts stay styled across tasks and notes (Option A: primary upright, optional italic) and note body matches title size', () => {
  const boardCss = readFileSync(new URL('../src/styles/board.css', import.meta.url), 'utf8');
  const dialogsCss = readFileSync(new URL('../src/styles/dialogs.css', import.meta.url), 'utf8');
  const taskScreens = readFileSync(new URL('../../../apps/android/app/src/main/java/com/grupico/noticas/TaskAndNoteScreens.java', import.meta.url), 'utf8');

  assert.match(boardCss, /\.task h3\.task-field>textarea::placeholder\s*\{[^}]*font-style:normal/);
  assert.match(boardCss, /\.task h3\.task-field>\.task-input-hint\s*\{[^}]*font-style:normal/);
  assert.match(boardCss, /\.task p\.task-field>\.task-inline-input::placeholder\s*\{[^}]*font-style:italic/);
  assert.match(boardCss, /:is\(\.task-draft\.is-note,\.note-editing\.is-note,\.task-editing\.is-note\) h3\.task-field>textarea::placeholder,\s*:is\(\.task-draft\.is-note,\.note-editing\.is-note,\.task-editing\.is-note\) h3\.task-field>\.task-input-hint\s*\{[^}]*font-style:italic/);
  assert.match(boardCss, /:is\(\.task-draft\.is-note,\.note-editing\.is-note,\.task-editing\.is-note\) p\.task-field>\.task-inline-input::placeholder\s*\{[^}]*color:var\(--muted\); font-style:normal/);
  assert.match(boardCss, /:is\(\.task-draft\.is-note,\.note-editing\.is-note,\.task-editing\.is-note\) p\.task-field>\.task-input-hint\s*\{[^}]*color:var\(--muted\); font-style:normal/);
  assert.match(boardCss, /\.task-subtask-prompt \.task-input-hint\s*\{[^}]*font-style:italic/);

  assert.match(dialogsCss, /#task-screen\.task-sheet-note textarea\[name="details"\]\s*\{[^}]*font-size:var\(--text-xl\); line-height:26px/);
  assert.match(dialogsCss, /#task-screen textarea:not\(\[name="title"\]\)::placeholder\s*\{[^}]*color:var\(--subtle\); font-style:italic/);
  assert.match(dialogsCss, /#task-screen textarea\[name="title"\]::placeholder\s*\{[^}]*font-style:normal/);
  assert.match(dialogsCss, /#task-screen\.task-sheet-note textarea\[name="title"\]::placeholder\s*\{[^}]*color:var\(--subtle\); font-style:italic/);
  assert.match(dialogsCss, /#task-screen\.task-sheet-note textarea\[name="details"\]::placeholder\s*\{[^}]*color:var\(--muted\); font-style:normal/);
  assert.match(dialogsCss, /\.task-screen-add-subtask:not\(\[hidden\]\)\s*\{[^}]*font-style:italic/);

  assert.match(taskScreens, /return isNote \? "Title" : "Task";/);
  assert.match(taskScreens, /return isNote \? "Note" : "Add description";/);
  assert.match(taskScreens, /return isNote \? 17 : 15;/);
  assert.match(taskScreens, /return isNote \? 26f : 24f;/);
  assert.match(taskScreens, /isNote \? italicHint\(titleHint\(true\)\) : titleHint\(false\)/);
  assert.match(taskScreens, /isNote \? detailsHint\(true\) : italicHint\(detailsHint\(false\)\)/);
  assert.match(taskScreens, /italicHint\("Add subtask"\)/);
  assert.doesNotMatch(taskScreens, /Title \(optional\)|Write a note/);
  assert.match(taskScreens, /nText\.setTypeface\(fonts\.regular,\s*Typeface\.ITALIC\)/);
  assert.match(taskScreens, /nextRow\.addView\(nText,\s*new LinearLayout\.LayoutParams\(0,\s*ViewGroup\.LayoutParams\.WRAP_CONTENT,\s*1f\)\)/);
});

test('hover-revealed scrollbars fade smoothly in CSS for Firefox and inline via rAF for WebKit/Blink', async () => {
  const chromeCss = readFileSync(new URL('../src/styles/chrome.css', import.meta.url), 'utf8');
  const desktopCss = readFileSync(new URL('../src/styles/desktop.css', import.meta.url), 'utf8');
  const appJs = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');

  assert.match(chromeCss, /@media \(forced-colors:none\) and \(prefers-reduced-motion:no-preference\)\s*\{\s*\.list-body\s*\{\s*transition:--list-scrollbar-opacity var\(--duration-medium\) ease\s*\}\s*\}/);
  assert.match(desktopCss, /@media \(forced-colors:none\) and \(prefers-reduced-motion:no-preference\)\s*\{\s*:root\[data-category-tabs="side"\]\s*\.category-tabs\s*\{\s*transition:--list-scrollbar-opacity var\(--duration-medium\) ease\s*\}/);
  assert.match(chromeCss, /\.list-body,\.category-tabs,:root \.list>\.list-body\.completed-collapsing\s*\{\s*transition:none\s*\}/);
  assert.match(chromeCss, /\.list>\.list-body:hover/);
  assert.doesNotMatch(chromeCss, /\.list:hover>\.list-body/);
  assert.match(appJs, /observeHoverScrollbars\(document\)/);

  const prevCSS = globalThis.CSS;
  const prevMatchMedia = globalThis.matchMedia;
  const prevRAF = globalThis.requestAnimationFrame;
  const prevCancelRAF = globalThis.cancelAnimationFrame;
  const prevPerf = globalThis.performance;
  const prevElement = globalThis.Element;
  const prevNode = globalThis.Node;

  let now = 0;
  let nextId = 1;
  const callbacks = new Map();
  let reducedMotion = false;

  class FakeNode {}
  class FakeElement extends FakeNode {
    constructor(classes = [], parent = null) {
      super();
      this.classes = new Set(classes);
      this.parent = parent;
      this.children = [];
      this.isConnected = true;
      this.scrollHeight = 500;
      this.clientHeight = 200;
      this.hovered = false;
      this.focused = false;
      this.styleMap = new Map();
      this.ownerDocument = null;
      this.classList = {
        contains: name => this.classes.has(name),
      };
      this.style = {
        setProperty: (k, v) => this.styleMap.set(k, String(v)),
        removeProperty: k => this.styleMap.delete(k),
        getPropertyValue: k => this.styleMap.get(k) ?? '',
      };
    }
    append(child) {
      child.parent = this;
      child.ownerDocument = this.ownerDocument;
      this.children.push(child);
    }
    contains(node) {
      let cur = node;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parent;
      }
      return false;
    }
    closest(selector) {
      let cur = this;
      while (cur) {
        if (cur.matches?.(selector)) return cur;
        cur = cur.parent;
      }
      return null;
    }
    querySelector(selector) {
      const targetClass = selector.replace(/^:scope\s*>\s*\./, '').replace(/^\./, '');
      return this.children.find(c => c.classes.has(targetClass)) ?? null;
    }
    matches(selector) {
      if (selector === ':hover') return this.hovered;
      if (selector === ':has(:focus-visible)') return this.focused;
      if (selector.startsWith('.')) return this.classes.has(selector.slice(1));
      return false;
    }
  }

  const root = new FakeElement(['mouse-hover']);
  const listeners = new Map();
  const doc = {
    documentElement: root,
    addEventListener(type, fn) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    removeEventListener(type, fn) {
      listeners.set(type, (listeners.get(type) ?? []).filter(item => item !== fn));
    },
    dispatch(type, event) {
      for (const fn of listeners.get(type) ?? []) fn(event);
    },
  };
  root.ownerDocument = doc;

  const list = new FakeElement(['list']);
  const head = new FakeElement(['list-head']);
  const body = new FakeElement(['list-body']);
  const card = new FakeElement(['task']);
  list.ownerDocument = doc;
  list.append(head);
  list.append(body);
  body.append(card);

  const sidebar = new FakeElement(['sidebar']);
  const tabs = new FakeElement(['category-tabs']);
  sidebar.ownerDocument = doc;
  sidebar.append(tabs);

  const flush = dt => {
    now += dt;
    const pending = [...callbacks.values()];
    callbacks.clear();
    for (const cb of pending) cb(now);
  };

  try {
    globalThis.Node = FakeNode;
    globalThis.Element = FakeElement;
    globalThis.CSS = { supports: q => q.includes('webkit-scrollbar-thumb') };
    globalThis.matchMedia = query => ({
      matches: query.includes('reduced-motion') ? reducedMotion : true,
    });
    globalThis.performance = { now: () => now };
    globalThis.requestAnimationFrame = cb => {
      const id = nextId++;
      callbacks.set(id, cb);
      return id;
    };
    globalThis.cancelAnimationFrame = id => callbacks.delete(id);

    const { observeHoverScrollbars } = await import(`../src/list-scroll.js?hover-test=${Date.now()}`);
    const dispose = observeHoverScrollbars(/** @type {any} */ (doc));

    // Hovering the header, where the wheel doesn't scroll the list, leaves the scrollbar hidden.
    list.hovered = true;
    doc.dispatch('pointerover', { pointerType: 'mouse', target: head, relatedTarget: null });
    assert.equal(body.styleMap.has('--list-scrollbar-opacity'), false);

    // Moving from the header onto the cards: fades in from 0 toward 1.
    body.hovered = true;
    doc.dispatch('pointermove', { pointerType: 'mouse', target: card });
    assert.equal(body.styleMap.get('--list-scrollbar-opacity'), '0.000');
    flush(75);
    const midIn = Number(body.styleMap.get('--list-scrollbar-opacity'));
    assert.ok(midIn > 0.3 && midIn < 0.7, `expected eased mid-fade-in opacity, got ${midIn}`);

    // Moving to another child inside the same list does not restart the fade.
    doc.dispatch('pointerover', { pointerType: 'mouse', target: body, relatedTarget: card });
    assert.equal(Number(body.styleMap.get('--list-scrollbar-opacity')), midIn);

    // Finish fade-in: stays explicitly at 1 while hovered so CSS cannot snap it back to 0.
    flush(100);
    assert.equal(body.styleMap.get('--list-scrollbar-opacity'), '1');

    // Move back to the header, still inside the list: fades out from 1 toward 0.
    body.hovered = false;
    doc.dispatch('pointermove', { pointerType: 'mouse', target: head });
    assert.equal(body.styleMap.get('--list-scrollbar-opacity'), '1.000');
    flush(100);
    const midOut = Number(body.styleMap.get('--list-scrollbar-opacity'));
    assert.ok(midOut > 0.3 && midOut < 0.7, `expected eased mid-fade-out opacity, got ${midOut}`);

    // Re-enter mid-fade: reverses from current opacity instead of snapping to 0.
    body.hovered = true;
    doc.dispatch('pointermove', { pointerType: 'mouse', target: body });
    assert.equal(Number(body.styleMap.get('--list-scrollbar-opacity')), midOut);

    // Non-overflowing sidebar tabs skip animation completely.
    tabs.scrollHeight = 100;
    tabs.clientHeight = 200;
    sidebar.hovered = true;
    doc.dispatch('pointerover', { pointerType: 'mouse', target: tabs, relatedTarget: null });
    assert.equal(tabs.styleMap.has('--list-scrollbar-opacity'), false);

    // Overflowing sidebar tabs fade in smoothly.
    tabs.scrollHeight = 400;
    sidebar.hovered = false;
    doc.dispatch('pointerout', { pointerType: 'mouse', target: tabs, relatedTarget: null });
    sidebar.hovered = true;
    doc.dispatch('pointerover', { pointerType: 'mouse', target: tabs, relatedTarget: null });
    assert.equal(tabs.styleMap.get('--list-scrollbar-opacity'), '0.000');

    // Reduced motion skips rAF animation and clears inline style.
    reducedMotion = true;
    sidebar.hovered = false;
    doc.dispatch('pointerout', { pointerType: 'mouse', target: tabs, relatedTarget: null });
    assert.equal(tabs.styleMap.has('--list-scrollbar-opacity'), false);

    dispose();
  } finally {
    globalThis.CSS = prevCSS;
    globalThis.matchMedia = prevMatchMedia;
    globalThis.requestAnimationFrame = prevRAF;
    globalThis.cancelAnimationFrame = prevCancelRAF;
    globalThis.performance = prevPerf;
    globalThis.Element = prevElement;
    globalThis.Node = prevNode;
  }
});

test('dragging a list fades its scrollbar out and fades it back in on drop only if hovered', async () => {
  const chromeCss = readFileSync(new URL('../src/styles/chrome.css', import.meta.url), 'utf8');
  assert.match(chromeCss, /:root \.list\.drop-placeholder>\.list-body\s*\{\s*--list-scrollbar-opacity:0;\s*transition:none\s*\}/);

  const prevCSS = globalThis.CSS;
  const prevMatchMedia = globalThis.matchMedia;
  const prevRAF = globalThis.requestAnimationFrame;
  const prevCancelRAF = globalThis.cancelAnimationFrame;
  const prevPerf = globalThis.performance;
  const prevComputed = globalThis.getComputedStyle;
  const prevElement = globalThis.Element;
  const prevNode = globalThis.Node;

  let now = 0;
  let nextId = 1;
  const callbacks = new Map();
  const reducedMotion = false;

  class FakeNode {}
  class FakeElement extends FakeNode {
    constructor(classes = [], parent = null) {
      super();
      this.classes = new Set(classes);
      this.parent = parent;
      this.children = [];
      this.isConnected = true;
      this.scrollHeight = 500;
      this.clientHeight = 200;
      this.hovered = false;
      this.focused = false;
      this.styleMap = new Map();
      this.ownerDocument = null;
      this.classList = {
        contains: name => this.classes.has(name),
        add: (...names) => names.forEach(n => this.classes.add(n)),
        remove: (...names) => names.forEach(n => this.classes.delete(n)),
      };
      this.style = {
        setProperty: (k, v) => this.styleMap.set(k, String(v)),
        removeProperty: k => this.styleMap.delete(k),
        getPropertyValue: k => this.styleMap.get(k) ?? '',
      };
    }
    append(child) {
      child.parent = this;
      child.ownerDocument = this.ownerDocument;
      this.children.push(child);
    }
    contains(node) {
      let cur = node;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parent;
      }
      return false;
    }
    closest(selector) {
      let cur = this;
      while (cur) {
        if (cur.matches?.(selector)) return cur;
        cur = cur.parent;
      }
      return null;
    }
    querySelector(selector) {
      const targetClass = selector.replace(/^:scope\s*>\s*\./, '').replace(/^\./, '');
      return this.children.find(c => c.classes.has(targetClass)) ?? null;
    }
    matches(selector) {
      if (selector === ':hover') return this.hovered;
      if (selector === ':has(:focus-visible)') return this.focused;
      if (selector.startsWith('.')) return this.classes.has(selector.slice(1));
      return false;
    }
  }

  const flush = dt => {
    now += dt;
    const pending = [...callbacks.values()];
    callbacks.clear();
    for (const cb of pending) cb(now);
  };

  try {
    globalThis.Node = FakeNode;
    globalThis.Element = FakeElement;
    globalThis.matchMedia = query => ({
      matches: query.includes('reduced-motion') ? reducedMotion : true,
    });
    globalThis.performance = { now: () => now };
    globalThis.requestAnimationFrame = cb => {
      const id = nextId++;
      callbacks.set(id, cb);
      return id;
    };
    globalThis.cancelAnimationFrame = id => callbacks.delete(id);

    // 1. WebKit/Blink path: rAF fade-out on ghost, reset on source, fade-in on drop only when hovered.
    globalThis.CSS = { supports: q => q.includes('webkit-scrollbar-thumb') };
    const webkitMod = await import(`../src/list-scroll.js?drag-webkit=${Date.now()}`);

    const root = new FakeElement(['mouse-hover']);
    const list = new FakeElement(['list']);
    const body = new FakeElement(['list-body']);
    const ghost = new FakeElement(['list', 'drag-ghost', 'list-drag-ghost']);
    const ghostBody = new FakeElement(['list-body']);
    const doc = {
      documentElement: root,
      querySelector: sel => (sel === '.list:hover' && list.hovered ? list : null),
    };
    root.ownerDocument = doc;
    list.ownerDocument = doc;
    list.append(body);
    ghost.ownerDocument = doc;
    ghost.append(ghostBody);

    // Simulate list already hovered with scrollbar at 1 before pickup.
    body.style.setProperty('--list-scrollbar-opacity', '1');
    ghostBody.style.setProperty('--list-scrollbar-opacity', '1');
    webkitMod.fadeOutListDragScrollbar(list, ghost);
    assert.equal(body.styleMap.has('--list-scrollbar-opacity'), false, 'hidden source list resets to 0');

    // Pause mouse-hover as createDragGhost does.
    root.classList.remove('mouse-hover');
    list.classList.add('drop-placeholder');
    assert.equal(ghostBody.styleMap.get('--list-scrollbar-opacity'), '1.000');
    flush(100);
    const midOut = Number(ghostBody.styleMap.get('--list-scrollbar-opacity'));
    assert.ok(midOut > 0.3 && midOut < 0.7, `expected ghost scrollbar mid-fade-out, got ${midOut}`);
    flush(120);
    assert.equal(ghostBody.styleMap.has('--list-scrollbar-opacity'), false, 'ghost scrollbar finishes at 0');

    // Drop while NOT hovering: stays hidden.
    root.classList.add('mouse-hover');
    list.classList.remove('drop-placeholder');
    list.hovered = false;
    webkitMod.syncDroppedListScrollbar(list);
    flush(16);
    flush(16);
    assert.equal(body.styleMap.has('--list-scrollbar-opacity'), false);

    // Drop while cursor IS hovering (becomes :hover on next frame after visibility:hidden is removed): fades in.
    webkitMod.syncDroppedListScrollbar(list);
    assert.equal(body.styleMap.has('--list-scrollbar-opacity'), false);
    list.hovered = true;
    body.hovered = true;
    flush(16);
    assert.equal(body.styleMap.get('--list-scrollbar-opacity'), '0.000');
    flush(75);
    const midIn = Number(body.styleMap.get('--list-scrollbar-opacity'));
    assert.ok(midIn > 0.3 && midIn < 0.7, `expected dropped list scrollbar mid-fade-in, got ${midIn}`);
    flush(100);
    assert.equal(body.styleMap.get('--list-scrollbar-opacity'), '1');

    // 2. Firefox path: ghost starts at source computed opacity and removes inline override after paint to transition to 0.
    callbacks.clear();
    globalThis.CSS = { supports: q => q.includes('moz-range-thumb') };
    globalThis.getComputedStyle = el => ({
      getPropertyValue: prop => (prop === '--list-scrollbar-opacity' && el === ffBody ? '1' : '0'),
    });
    const ffMod = await import(`../src/list-scroll.js?drag-ff=${Date.now()}`);
    const ffList = new FakeElement(['list']);
    const ffBody = new FakeElement(['list-body']);
    const ffGhost = new FakeElement(['list', 'drag-ghost', 'list-drag-ghost']);
    const ffGhostBody = new FakeElement(['list-body']);
    ffList.append(ffBody);
    ffGhost.append(ffGhostBody);

    ffMod.fadeOutListDragScrollbar(ffList, ffGhost);
    assert.equal(ffGhostBody.styleMap.get('--list-scrollbar-opacity'), '1.000');
    flush(16);
    assert.equal(ffGhostBody.styleMap.get('--list-scrollbar-opacity'), '1.000', 'holds starting opacity for first painted frame');
    flush(16);
    assert.equal(ffGhostBody.styleMap.has('--list-scrollbar-opacity'), false, 'releases inline opacity so CSS transitions to 0');
  } finally {
    globalThis.CSS = prevCSS;
    globalThis.matchMedia = prevMatchMedia;
    globalThis.requestAnimationFrame = prevRAF;
    globalThis.cancelAnimationFrame = prevCancelRAF;
    globalThis.performance = prevPerf;
    globalThis.getComputedStyle = prevComputed;
    globalThis.Element = prevElement;
    globalThis.Node = prevNode;
  }
});

test('renaming a list keeps its Add button visible while new-list setup hides it, and the landing nesting arrow does not shift left', () => {
  const chromeCss = readFileSync(new URL('../src/styles/chrome.css', import.meta.url), 'utf8');
  const boardCss = readFileSync(new URL('../src/styles/board.css', import.meta.url), 'utf8');

  assert.match(chromeCss, /\.list-head:where\(:has\(\.list-title-input\)\)>\[data-action="list\.menu"\]\s*\{\s*display:none\s*\}/);
  assert.doesNotMatch(chromeCss, /\.list-head:where\(:has\(\.list-title-input\)\)[^>]*\.task-add-button/);
  assert.match(boardCss, /\.list:has\(\.new-list-setup\)\s+\.list-head>\.task-add-button\s*\{\s*display:none\s*\}/);
  assert.match(boardCss, /\.task-drop-nesting-arrow:not\(\.is-confirmed,\.task-drop-nesting-arrow-landing\)\s*\{[^}]*transform:translateX\(-4px\)/);
});

test('#app is pinned to the viewport edges instead of height:100dvh so the mobile bottom bar stays visible', () => {
  const landingAuthCss = readFileSync(new URL('../src/styles/landing-auth.css', import.meta.url), 'utf8');

  assert.match(landingAuthCss, /^#app\s*\{\s*position:fixed;\s*inset:0;\s*overflow:auto\s*\}$/m);
  assert.doesNotMatch(landingAuthCss, /^#app\s*\{[^}]*height:\s*100dvh/m);
});

test('list scrollbars stay within the vertical bounds of the first and last cards', async () => {
  const dialogsCss = readFileSync(new URL('../src/styles/dialogs.css', import.meta.url), 'utf8');
  const chromeCss = readFileSync(new URL('../src/styles/chrome.css', import.meta.url), 'utf8');

  // A list that can't be shown says why on every screen, though an empty one says nothing on a wide one.
  assert.match(dialogsCss, /\.list-empty-hint:not\(\[data-first-task\],\[data-unavailable\] \*\) \{ display:none \}/);
  assert.match(dialogsCss, /\.list-body\s*\{\s*isolation:isolate\s*\}/);
  assert.match(dialogsCss, /:is\(main:has\(\.add-task-fab\),\.board-outgoing\[data-has-fab\]\)\s+\.list-body\s*\{\s*--list-body-start:var\(--space-4\);\s*margin-block-start:0\s*\}/);
  assert.match(dialogsCss, /:is\(main:has\(\.add-task-fab\),\.board-outgoing\[data-has-fab\]\)\s+\.list\[data-overflowing\]\s+\.list-body\s*\{\s*--list-body-end:calc\(max\(var\(--fab-clearance\),var\(--list-bottom-clearance,0px\)\) \+ var\(--list-end-gap,0px\)\);\s*padding-bottom:var\(--list-body-end\);/);
  assert.match(chromeCss, /\.list-scrollbar-track\s*\{[^}]*inset-block-start:var\(--list-body-start,0px\)/);
  assert.match(chromeCss, /\.list-body::-webkit-scrollbar-track\s*\{\s*margin-block:var\(--list-body-start,0px\) var\(--list-body-end\)\s*\}/);
  assert.match(chromeCss, /\.list-body::-webkit-scrollbar-thumb\s*\{\s*border-block-width:0\s*\}/);
  // Touch and mobile web scrollbars sit outside the list cards in the right gutter, matching Android.
  assert.match(chromeCss, /\.list-body\s*\{\s*scrollbar-width:none;\s*scrollbar-gutter:auto;\s*padding-inline-end:var\(--list-scrollbar-width\)\s*\}/);
  assert.match(chromeCss, /\.list-scrollbar-track\s*\{[^}]*margin-inline-end:calc\(-1 \* var\(--list-scrollbar-width\)\)/);
  assert.match(dialogsCss, /\.board\s*\{\s*--board-side-padding:0px;\s*touch-action:pan-y pinch-zoom\s*\}/);
  assert.match(dialogsCss, /\.list>\.list-body\s*\{\s*touch-action:pan-y pinch-zoom;\s*margin-inline:calc\(-1 \* var\(--list-inset\)\);\s*padding-inline:var\(--board-gutter\)\s*\}/);
  assert.match(dialogsCss, /\.list-scrollbar-track\s*\{\s*margin-inline-end:calc\(-1 \* var\(--board-gutter\)\)\s*\}/);
  assert.match(dialogsCss, /\.list-touch-scrollbar\s*\{\s*inset-inline-end:3px\s*\}/);

  const prevCSS = globalThis.CSS;
  const prevMatchMedia = globalThis.matchMedia;
  const prevComputed = globalThis.getComputedStyle;
  const prevResizeObserver = globalThis.ResizeObserver;
  const prevDocument = globalThis.document;
  try {
    const makeStyle = () => {
      const map = new Map();
      return {
        map,
        getPropertyValue: prop => map.get(prop) ?? '',
        setProperty: (prop, value) => map.set(prop, String(value)),
        removeProperty: prop => map.delete(prop),
      };
    };

    // 1. Firefox custom scrollbar: trackTop + --list-scrollbar-height must not exceed clientHeight - paddingBottom.
    globalThis.CSS = { supports: q => q.includes('-moz-range-thumb') };
    globalThis.matchMedia = () => ({ matches: false });
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };

    const track = { parentElement: null };
    const control = {
      parentElement: track,
      hidden: true,
      max: '',
      value: '',
      valueAsNumber: 0,
      style: makeStyle(),
      addEventListener() {},
    };
    const content = { offsetHeight: 1060, offsetWidth: 306 };
    const body = {
      parentElement: null,
      clientHeight: 770,
      scrollHeight: 1124,
      scrollTop: 0,
      offsetWidth: 316,
      classList: { contains: () => false },
      style: makeStyle(),
      getBoundingClientRect: () => ({ top: 88, bottom: 858, height: 770 }),
      querySelector: sel => (sel === '.list-scrollbar' ? control : null),
    };
    content.parentElement = body;
    const list = {
      dataset: { list: 'l1' },
      style: makeStyle(),
      toggleAttribute() {},
      querySelector: sel => (sel === '.list-content' ? content : null),
    };
    body.parentElement = list;
    const notices = { getBoundingClientRect: () => ({ top: 800, bottom: 800, height: 0 }) };
    const board = {
      getBoundingClientRect: () => ({ top: 0, bottom: 858, height: 858 }),
      querySelectorAll: () => [list],
    };
    globalThis.document = {
      body: { style: makeStyle() },
      querySelector: sel => (sel === '#board-notices' ? notices : null),
    };
    globalThis.getComputedStyle = el => {
      if (el === board) return { paddingBottom: '0px', getPropertyValue: () => '' };
      if (el === body) return { paddingBottom: '64px', getPropertyValue: () => '' };
      if (el === track) return { top: '14px', getPropertyValue: () => '' };
      return { paddingBottom: '0px', top: '0px', getPropertyValue: () => '' };
    };

    const ffMod = await import(`../src/list-scroll.js?bounds-ff=${Date.now()}`);
    const handle = ffMod.observeListPadding(board, { narrow: { matches: false } });
    // trackTop = 14, clientHeight = 770, paddingBottom = 64 -> trackHeight = 770 - 64 - 14 = 692.
    assert.equal(control.hidden, false);
    assert.equal(control.style.map.get('--list-scrollbar-height'), '692px');
    handle?.dispose();

    // 2. Touch scrollbar: thumb stays between first card top (paddingTop) and last card bottom (clientHeight - paddingBottom).
    globalThis.CSS = { supports: () => false };
    globalThis.matchMedia = q => ({ matches: q.includes('any-hover: none') });
    const touchTrack = {};
    const touchThumb = { parentElement: touchTrack, style: makeStyle() };
    const touchContent = {};
    const touchList = {
      style: makeStyle(),
      hasAttribute: () => false,
    };
    const touchBody = {
      parentElement: touchList,
      clientHeight: 700,
      scrollHeight: 1200,
      scrollTop: 0,
      classList: { add() {}, remove() {}, contains: () => false },
      querySelector: sel => (sel === '.list-touch-scrollbar' ? touchThumb : sel === '.list-content' ? touchContent : null),
    };
    globalThis.getComputedStyle = el => {
      if (el === touchBody) return { paddingBottom: '96px', getPropertyValue: () => '' };
      if (el === touchTrack) return { top: '16px', getPropertyValue: () => '' };
      if (el === touchContent) return { paddingTop: '16px', getPropertyValue: () => '' };
      return { paddingBottom: '0px', paddingTop: '0px', top: '0px', getPropertyValue: () => '' };
    };

    const touchMod = await import(`../src/list-scroll.js?bounds-touch=${Date.now()}`);
    touchMod.updateListScroll(touchBody);
    const thumbTopAtStart = parseFloat(touchThumb.style.map.get('--touch-thumb-top'));
    const thumbHeight = parseFloat(touchThumb.style.map.get('--touch-thumb-height'));
    // Relative to touchTrack (at y = 16): thumb starts flush at 0 (screen y === 16 = first card top).
    assert.equal(thumbTopAtStart, 0, `expected thumb top === 0 inside track, got ${thumbTopAtStart}`);

    touchBody.scrollTop = 500;
    touchMod.updateListScroll(touchBody);
    const thumbTopAtEnd = parseFloat(touchThumb.style.map.get('--touch-thumb-top'));
    // Screen y of thumb bottom: 16 + thumbTopAtEnd + thumbHeight === 700 - 96 = 604 (last card bottom).
    assert.ok(Math.abs(16 + thumbTopAtEnd + thumbHeight - (700 - 96)) < 0.001,
      `thumb bottom (${16 + thumbTopAtEnd + thumbHeight}) must align with last card (${700 - 96})`);
  } finally {
    globalThis.CSS = prevCSS;
    globalThis.matchMedia = prevMatchMedia;
    globalThis.getComputedStyle = prevComputed;
    globalThis.ResizeObserver = prevResizeObserver;
    globalThis.document = prevDocument;
  }
});

test('updateBoardScroll scales --sidebar-shadow with horizontal board scroll and resets when empty', async () => {
  const prevDocument = globalThis.document;
  try {
    const props = new Map();
    const sidebar = {
      style: {
        getPropertyValue: name => props.get(name) ?? '',
        setProperty: (name, value) => props.set(name, String(value)),
      },
    };
    globalThis.document = {
      querySelector: selector => (selector === '.sidebar' ? sidebar : null),
    };
    const { updateBoardScroll } = await import(`../src/list-scroll.js?sidebar-shadow=${Date.now()}`);

    const board = { scrollLeft: 0 };
    updateBoardScroll(board);
    assert.equal(props.get('--sidebar-shadow') ?? '0', '0');

    board.scrollLeft = 9;
    updateBoardScroll(board);
    assert.equal(props.get('--sidebar-shadow'), '0.5');

    board.scrollLeft = 18;
    updateBoardScroll(board);
    assert.equal(props.get('--sidebar-shadow'), '1');

    board.scrollLeft = 120;
    updateBoardScroll(board);
    assert.equal(props.get('--sidebar-shadow'), '1');

    updateBoardScroll(null);
    assert.equal(props.get('--sidebar-shadow'), '0');
  } finally {
    globalThis.document = prevDocument;
  }
});

test('fullscreen task and note views share one #task-screen on web and one showTaskScreen on Android without layout shift', () => {
  const indexHtml = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const dialogsCss = readFileSync(new URL('../src/styles/dialogs.css', import.meta.url), 'utf8');
  const mediaCss = readFileSync(new URL('../src/styles/media.css', import.meta.url), 'utf8');
  const taskScreens = readFileSync(new URL('../../../apps/android/app/src/main/java/com/grupico/noticas/TaskAndNoteScreens.java', import.meta.url), 'utf8');
  const mainActivity = readFileSync(new URL('../../../apps/android/app/src/main/java/com/grupico/noticas/MainActivity.java', import.meta.url), 'utf8');
  const uiStyle = readFileSync(new URL('../../../apps/android/app/src/main/java/com/grupico/noticas/UiStyle.java', import.meta.url), 'utf8');
  const checkboxView = readFileSync(new URL('../../../apps/android/app/src/main/java/com/grupico/noticas/TaskCheckboxView.java', import.meta.url), 'utf8');

  // Web uses one unified #task-screen dialog (no #note-screen) and scopes header icon sizing to the header.
  assert.doesNotMatch(indexHtml, /id="note-screen"/);
  assert.doesNotMatch(dialogsCss, /#note-screen/);
  assert.doesNotMatch(mediaCss, /#note-screen/);
  assert.match(dialogsCss, /\.task-screen-panel>header \.icon-button\s*\{[^}]*height:var\(--control-xl\)/);
  assert.match(dialogsCss, /\.task-sheet \.task-screen-title\s*\{[^}]*transition:grid-template-columns/);

  // Android unifies showTaskScreen (no showNoteScreen or cross-dialog swap plumbing) and keeps titleRow at 44dp.
  assert.doesNotMatch(taskScreens, /void showNoteScreen\(/);
  assert.doesNotMatch(taskScreens, /\bcblp\.topMargin\s*=/);
  assert.doesNotMatch(mainActivity, /void swapPage\(/);
  assert.doesNotMatch(uiStyle, /void passPageOn\(/);
  assert.match(checkboxView, /resolveSize\(Math\.round\(40f \* density\), widthMeasureSpec\)/);
});

test('notes match task-title typography for descriptions and stay regular weight when title-only on web and Android', () => {
  const boardCss = readFileSync(new URL('../src/styles/board.css', import.meta.url), 'utf8');
  const boardAdapter = readFileSync(new URL('../../../apps/android/app/src/main/java/com/grupico/noticas/BoardAdapter.java', import.meta.url), 'utf8');

  // Web: note bodies align with task titles; bold title only when description or images are present (or while editing).
  assert.match(boardCss, /:is\(\.task\.note:not\(\.note-editing\),\.task\.is-note,\.task-draft\.is-note>\.task\) \{\s*--task-detail-size:var\(--task-title-size\);\s*--task-detail-line-height:var\(--task-title-line-height\)\s*\}/);
  assert.match(boardCss, /:is\(\.task\.note:not\(\.note-editing\):has\(\.note-text,\.task-images\),\.is-note\) h3 \{ font-weight:700 \}/);

  // Android: note bodies and titles share 15sp/22sp task-title sizing; title-only notes stay regular weight.
  assert.match(boardAdapter, /boolean titleOnly = !row\.title\.isEmpty\(\) && row\.details\.isEmpty\(\) && !hasImages;/);
  assert.match(boardAdapter, /h\.title\.setTypeface\(titleOnly \? fonts\.regular : fonts\.bold\);/);
  assert.match(boardAdapter, /title\.setTextSize\(TypedValue\.COMPLEX_UNIT_SP, 15\);\s*UiStyle\.cssLines\(title, 22f\);/);
  assert.match(boardAdapter, /body\.setTextSize\(TypedValue\.COMPLEX_UNIT_SP, 15\);\s*UiStyle\.cssLines\(body, 22f\);/);
});
