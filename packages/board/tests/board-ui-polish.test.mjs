import assert from 'node:assert/strict';
import test from 'node:test';
import { account } from '../src/account.js';
import { syncCategoryManagerActions } from '../src/category-dialog-position.js';
import { categoryPanelHTML, listHTML, workspaceHTML } from '../src/view.js';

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

test('shared categories show a clickable shared-category indicator below Add list when signed in', () => {
  const previousId = account.id;
  account.id = 'owner-1';
  try {
    const sharedWithLists = {
      id: 'cat-shared',
      name: 'Shared',
      sharedCategoryId: 'sc-1',
      lists: [{ id: 'list-1', name: 'Tasks', tasks: [] }],
    };
    const withListsHtml = categoryPanelHTML(sharedWithLists, new Map());
    assert.match(
      withListsHtml,
      /<div class="board-end-actions">.*?class="board-add-list".*?data-action="category\.share" class="board-shared-category" data-id="cat-shared" aria-haspopup="dialog".*?<\/div>/s,
    );

    const sharedEmpty = { id: 'cat-empty', name: 'Empty Shared', sharedCategoryId: 'sc-2', lists: [] };
    const emptyHtml = categoryPanelHTML(sharedEmpty, new Map());
    assert.match(
      emptyHtml,
      /<div class="board-end-empty">.*?class="empty-list-slot".*?data-action="category\.share" class="board-shared-category" data-id="cat-empty" aria-haspopup="dialog".*?<\/div>/s,
    );

    const ownCategory = { id: 'cat-own', name: 'Own', lists: [{ id: 'list-2', name: 'Tasks', tasks: [] }] };
    assert.doesNotMatch(categoryPanelHTML(ownCategory, new Map()), /board-shared-category/);

    account.id = null;
    assert.doesNotMatch(categoryPanelHTML(sharedWithLists, new Map()), /board-shared-category/);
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
    /<div class="category-navigation">.*?id="category-heading"[^>]*>Personal<\/h1>.*?id="category-menu"[^>]*data-id="cat-1".*?data-action="search".*?data-action="settings".*?<\/div>/s,
  );
  const sidebarHtml = html.slice(html.indexOf('<div class="sidebar">'), html.indexOf('<div class="category-navigation">'));
  assert.doesNotMatch(sidebarHtml, /data-action="(?:search|settings)"/);
});
