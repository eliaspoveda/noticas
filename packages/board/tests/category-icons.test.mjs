import test from 'node:test';
import assert from 'node:assert/strict';
import { exampleWorkspace, sampleBoard } from './fixtures.mjs';
import { initialState, transition as act, validateState, serializeBackup, parseBackup } from '../src/core.js';
import { mergeWorkspace } from '../../core/src/workspace-merge.js';
import { CATEGORY_ICONS, DEFAULT_CATEGORY_ICON, categoryIcon, suggestCategoryIcon } from '../src/category-icons.js';
import { icon } from '../src/icons.js';

test('the starter categories come with icons Noticas has', () => {
  for (const { name, icon } of initialState().categories) assert.ok(CATEGORY_ICONS.includes(icon), name);
});

test('a new category keeps the icon it was given, and one added without an icon has none', () => {
  let state = act(sampleBoard(), { type: 'category.add', name: 'Gym', icon: 'dumbbell' });
  assert.equal(state.categories.at(-1).icon, 'dumbbell');
  state = act(state, { type: 'category.add', name: 'Later' });
  assert.equal(Object.hasOwn(state.categories.at(-1), 'icon'), false);
  assert.ok(validateState(state));
});

test('editing a category changes its icon only when one is given', () => {
  let state = sampleBoard();
  state = act(state, { type: 'category.rename', name: 'Home', icon: 'smile' });
  assert.equal(state.categories[0].icon, 'smile');
  state = act(state, { type: 'category.rename', name: 'Family' });
  assert.deepEqual([state.categories[0].name, state.categories[0].icon], ['Family', 'smile']);
});

test('an icon must be a plain name, but one this version lacks still loads', () => {
  assert.throws(() => act(sampleBoard(), { type: 'category.add', name: 'Bad', icon: '<svg>' }));
  const newer = sampleBoard();
  newer.categories[0].icon = 'spaceship';
  assert.ok(validateState(newer));
  assert.equal(categoryIcon(newer.categories[0]), DEFAULT_CATEGORY_ICON);
  newer.categories[0].icon = 'Not an icon';
  assert.equal(validateState(newer), false);
});

test('icons survive backups and merge like any other field', () => {
  const base = exampleWorkspace();
  const id = base.categories[0].id;
  const restored = parseBackup(serializeBackup(act(base, { type: 'category.rename', categoryId: id, name: base.categories[0].name, icon: 'star' })));
  assert.equal(restored.categories[0].icon, 'star');
  const device = act(base, { type: 'category.rename', categoryId: id, name: base.categories[0].name, icon: 'star' });
  const cloud = act(base, { type: 'category.rename', categoryId: id, name: 'Renamed elsewhere' });
  const { workspace } = mergeWorkspace(base, device, cloud);
  assert.deepEqual([workspace.categories[0].name, workspace.categories[0].icon], ['Renamed elsewhere', 'star']);
});

test('a name suggests its icon, and a category without one shows the suggestion', () => {
  assert.equal(suggestCategoryIcon('Work'), 'briefcase');
  assert.equal(suggestCategoryIcon('Weekly groceries'), 'cart');
  assert.equal(suggestCategoryIcon('Taxes'), 'money');
  assert.equal(suggestCategoryIcon('Done'), 'tick');
  assert.equal(suggestCategoryIcon('Inbox'), 'inbox');
  assert.equal(suggestCategoryIcon('Cartoons'), DEFAULT_CATEGORY_ICON);
  assert.equal(suggestCategoryIcon(''), DEFAULT_CATEGORY_ICON);
  assert.equal(categoryIcon({ name: 'Dog walks' }), 'paw');
});

test('every icon in the set has a drawing, including the tick', () => {
  assert.equal(CATEGORY_ICONS[1], 'tick');
  assert.equal(CATEGORY_ICONS[2], 'idea');
  for (const name of CATEGORY_ICONS) assert.match(icon(name), /<(path|circle)/, name);
});

test('the people icon, which looks like the shared mark, is no longer offered, and a category that had it shows its name\'s icon', () => {
  assert.equal(CATEGORY_ICONS.includes('people'), false);
  assert.equal(categoryIcon({ name: 'Family', icon: 'people' }), 'baby');
  assert.equal(categoryIcon({ name: 'Misc', icon: 'people' }), DEFAULT_CATEGORY_ICON);
  assert.equal(suggestCategoryIcon('Friends'), 'smile');
});

test('every icon is offered once, with folder, the fallback, first', () => {
  assert.equal(new Set(CATEGORY_ICONS).size, CATEGORY_ICONS.length);
  assert.equal(CATEGORY_ICONS[0], DEFAULT_CATEGORY_ICON);
});
