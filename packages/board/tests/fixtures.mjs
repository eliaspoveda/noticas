import { boardFromContent, emptyState, initialState } from '../../core/src/model.js';
import sampleContent from './sample-board.json' with { type: 'json' };

/**
 * A board with content, for tests that need one but not the one new accounts start with: it stays the same when that
 * changes. @param {string} [owner]
 */
export const sampleBoard = owner => boardFromContent(sampleContent, owner);

// A new account's board starts with tasks and notes that show it in use. Tests that want an account's board as it is
// before anything is added leave them out. Given the account's ID, by ID: the starter's titles, such as Milk and
// Bread, are ones tests use too. Without one, as for a board kept on one device only, by title.
const starterItems = workspace => workspace.categories.flatMap(category => category.lists.flatMap(list => list.tasks));
export const starterLessons = new Set(starterItems(initialState()).map(item => item.title));
/** @param {{ id: string, title: string }[]} items @param {string} [owner] */
export const withoutLessons = (items, owner) => {
  if (!owner) return items.filter(item => !starterLessons.has(item.title));
  const ids = new Set(starterItems(initialState(owner)).map(item => item.id));
  return items.filter(item => !ids.has(item.id));
};

/** The sample board with its lists emptied. */
export function blankBoard(owner) {
  const workspace = sampleBoard(owner);
  for (const category of workspace.categories) for (const list of category.lists) list.tasks = [];
  return workspace;
}

export function exampleWorkspace() {
  return {
    ...emptyState(),
    selectedId: 'work',
    categories: [
      { id: 'work', name: 'Work', lists: [
        { id: 'today', name: 'Today', tasks: [
          { id: 'draft', title: 'Draft the brief', details: 'Start with the outline', done: false },
          { id: 'review', title: 'Review the brief', details: '', done: true },
        ] },
        { id: 'ideas', name: 'Ideas', tasks: [{ id: 'sketch', title: 'Sketch a direction', details: '', done: false }] },
        { id: 'later', name: 'Later', tasks: [] },
      ] },
      { id: 'personal', name: 'Personal', lists: [{ id: 'home', name: 'Home', tasks: [] }] },
    ],
  };
}
