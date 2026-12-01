import { emptyState } from '../../core/src/model.js';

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
