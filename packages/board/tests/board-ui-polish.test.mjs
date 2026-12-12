import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { account } from '../src/account.js';
import { syncCategoryManagerActions } from '../src/category-dialog-position.js';
import { categoryPanelHTML, workspaceHTML } from '../src/view.js';

const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');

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

test('styles.css fixes the Settings blade backdrop, secondary-page close, and bottom task draft spacing', () => {
  assert.ok(css.includes('dialog.account-panel-dialog.beside.page-moving { background:var(--surface) }'));
  assert.ok(!css.includes('dialog.account-panel-dialog.beside.dialog-navigating { background:var(--surface) }'));
  assert.ok(css.includes('dialog.account-panel-dialog::backdrop { background-color:rgb(0 0 0 / 44%) }'));
  assert.ok(css.includes('box-sizing:border-box; padding-left:var(--account-panel-left,0px); background-clip:content-box'));
  assert.ok(!css.includes('dialog.account-panel-dialog.beside::backdrop { inset:0 0 0 var(--account-panel-left,0px) }'));
  assert.ok(css.includes('dialog.account-panel-dialog.beside[open]:not(.dialog-closing,.dialog-navigating)::backdrop {\n    animation:fade-in var(--duration-slower) cubic-bezier(.16,1,.3,1)\n  }'));
  assert.ok(css.includes('dialog.account-panel-dialog.beside[open].dialog-closing::backdrop {\n    transition:background-color 180ms var(--ease-exit)\n  }'));
  assert.ok(css.includes('.list:not([data-kind="notes"]) .task-list>.task-draft:nth-last-child(1 of :not([hidden]))>.task>.task-highlight::after'));
  assert.ok(css.includes('.task-list>.task-draft:nth-last-child(1 of :not([hidden]))>.task):is(.task-editing,.task-edit-panel)'));
});

test('the mobile category bar is omitted when there is only one category and rendered with two or more', () => {
  const first = { id: 'cat-1', name: 'Personal', icon: 'home', lists: [{ id: 'list-1', name: 'Tasks', tasks: [] }] };
  const second = { id: 'cat-2', name: 'Work', icon: 'briefcase', lists: [{ id: 'list-2', name: 'Tasks', tasks: [] }] };

  const single = workspaceHTML({ categories: [first], selectedId: first.id }, first, new Map());
  assert.doesNotMatch(single, /class="category-bar"/);

  const multiple = workspaceHTML({ categories: [first, second], selectedId: first.id }, first, new Map());
  assert.match(multiple, /class="category-bar"/);
});

test('the mobile list tabs divider spans edge to edge and the default sidebar width fits the brand title', () => {
  assert.match(css, /\.list-navigation \{[^}]*background:linear-gradient\(var\(--panel-line\),var\(--panel-line\)\) no-repeat\s+left bottom \/ 100% 1px/);
  assert.match(css, /\.list-tabs-outgoing \{[^}]*background:linear-gradient\(var\(--panel-line\),var\(--panel-line\)\) no-repeat\s+left bottom \/ 100% 1px,var\(--paper\)/);
  assert.ok(css.includes('--sidebar-width:min(var(--sidebar-chosen-width,170px),100vw / 3);'));
});

test('Android phones hide the category picker dropdown and Manage categories only slides up on bottom-bar hold', () => {
  const androidCss = readFileSync(new URL('../../../apps/android/web/src/android.css', import.meta.url), 'utf8');
  assert.match(androidCss, /@media \(width <= 720px\), \(\(pointer:coarse\) and \(height <= 540px\)\)\s*\{\s*\.category-picker \{ display:none \}\s*\}/);
  assert.ok(css.includes('#category-manager[data-full-screen][data-slide-up][open] { animation:category-manager-slide-in var(--duration-slow) var(--ease) }'));
  assert.ok(!css.includes('#category-manager[data-full-screen][open] { animation:category-manager-slide-in'));
  assert.ok(css.includes('body.category-manager-slide-up .category-bar {'));
  assert.ok(!css.includes('body.category-manager-full-screen .category-bar {'));
  assert.ok(css.includes('#category-manager:not(.account-panel-dialog)[open] { animation-name:fade-in }'));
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

  assert.match(css, /#category-manager:is\(\[data-full-screen\],\.account-panel-dialog\) \.compact-dialog-body \{\s*flex:0 1 auto; padding-inline:var\(--space-5\); padding-bottom:0\s*\}/);
  assert.match(css, /#category-manager:is\(\[data-full-screen\],\.account-panel-dialog\)\[data-actions-floating\] \.dialog-actions \{\s*position:absolute; inset:auto 0 0; z-index:2; background:transparent; pointer-events:none\s*\}/);
});
