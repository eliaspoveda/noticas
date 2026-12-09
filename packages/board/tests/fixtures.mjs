import { emptyState, initialState } from '../../core/src/model.js';

// A new account's board starts with tasks that teach it. Tests that want an account's board as it is before anything
// is added leave them out: by title, as each account's starter tasks have IDs of their own.
export const starterLessons = new Set(initialState().categories.flatMap(category => category.lists.flatMap(list => list.tasks.map(item => item.title))));
export const withoutLessons = items => items.filter(item => !starterLessons.has(item.title));

/** The starter workspace with its lists emptied. */
export function blankStarter(owner) {
  const workspace = initialState(owner);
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
