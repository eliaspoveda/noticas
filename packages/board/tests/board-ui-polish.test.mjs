import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { account } from '../src/account.js';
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
