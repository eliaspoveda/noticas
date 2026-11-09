// English copy lives here so another locale can be added without changing the data model.
export const copy = {
  newCategory: 'New category', addList: 'Add list', newList: 'New list', listName: 'List name', addTask: 'Add a task',
  deleteTask: 'Delete task', addDeadline: 'Add a deadline',
  editCategories: 'Edit categories', editCategoriesHelp: 'Drag the handles to reorder the tabs. Changes save as you go.',
  categoryMoveHelp: 'Press Space or Enter to pick up this category. Use Up or Down to move it, then Enter to place or Escape to cancel.',
  noCategoriesToEdit: 'No categories to edit.',
  saved: 'Saved in this browser', local: 'Local prototype',
  emptyCategories: 'Make room for something.', emptyCategoriesBody: 'Create your first category, then give your tasks and ideas a home.',
  create: 'Create', save: 'Save changes', cancel: 'Cancel', done: 'Done', renameCategory: 'Rename category',
  name: 'Name', titlePlaceholder: 'What’s on your mind?', bodyPlaceholder: 'Add a little detail, or paste a website link…',
  inlineHelp: 'Edit in place. Press Enter or click away to save. Escape cancels.',
  taskMoveHelp: 'Press Space or Enter to pick up this task. Use Up or Down to reorder and Left or Right to change lists. Press Enter to place or Escape to cancel.',
  listMoveHelp: 'Press Space to pick up this list. Use Left or Right to move it. Press Enter to place or Escape to cancel.',
  inlineTitleRequired: 'Please enter a title.', inlineTitleKept: 'Title is required. The previous title was kept.', inlineCancelled: 'Edit cancelled.',
  taskCompleted: 'Task completed.', taskCompletedWithUndo: 'Task completed. Undo is available.', taskReopened: 'Task reopened.',
  undo: 'Undo', dismiss: 'Dismiss notification', delete: 'Delete', settings: 'Preferences',
  highlightColour: 'Highlight colour',
  highlightColours: { yellow: 'Yellow', blue: 'Blue', green: 'Green', purple: 'Purple' },
  highlightSaveFailed: 'The highlight colour could not be saved. It applies until you close or reload Noticas.',
  haptics: 'Haptic feedback', hapticsDetail: 'Brief vibration for completing a task, dropping a task or list, or undoing a deletion. Requires a compatible device; the browser cannot confirm the hardware.',
  hapticsUnavailable: 'This browser does not expose the Vibration API. All actions still have visual feedback.',
  motion: 'Motion follows your device’s Reduce motion preference.',
  localDetail: 'Noticas saves your workspace in this browser in plain text. Clearing site data removes the workspace. Backup files are also plain text. Use fictional information while encryption and synchronization are being designed.',
  undoDetail: 'The last 20 deletions can be undone, including after a reload.', close: 'Close',
  backup: 'Backup', exportBackup: 'Export backup', restoreBackup: 'Restore backup', backupFile: 'Noticas backup file',
  backupExportTitle: 'Export', backupRestoreTitle: 'Restore',
  exportDetail: 'Save a plain-text JSON copy of your workspace.',
  restoreDetail: 'Restoring replaces your current workspace and its undo history. Export a backup first if you want to keep a copy of this workspace.',
  backupUnreadable: 'The backup file could not be read. Choose it again or try another backup.',
  restoreFailed: 'The backup could not be saved in this browser. Your current workspace is still open.',
  backupDownloaded: 'Backup download started.', backupRestored: 'Workspace restored.',
  signOut: 'Sign out', signOutFailed: 'Couldn’t sign out', signOutRetry: 'Check your connection and try again.',
  signInTitle: 'Sign in to Noticas', signIn: 'Sign in', signingIn: 'Signing in…', checkingSession: 'Checking your Noticas session…',
  email: 'Email', password: 'Password', signInRejected: 'Sign-in failed. Check your email and password.',
  signInUnavailable: 'Couldn’t reach Noticas sign-in. Check your connection and try again.',
  discardTitle: 'Discard these changes?', discardBody: 'Your unsaved edits will be lost.', discard: 'Discard changes', keepEditing: 'Keep editing',
};
export const phrases = {
  taskCount: n => `${n} ${n === 1 ? 'task' : 'tasks'}`,
  listCount: n => `${n} ${n === 1 ? 'list' : 'lists'}`,
  completed: n => `Completed (${n})`,
  deleteTitle: (kind, name) => `Delete ${kind} “${name}”?`,
  deleteScope: (kind, lists, tasks) => kind === 'category' ? `This will remove the category, its ${phrases.listCount(lists)}, and ${phrases.taskCount(tasks)}. You can undo this deletion.` : `This will remove the list and ${phrases.taskCount(tasks)} inside it. You can undo this deletion.`,
  deleted: name => `“${name}” deleted.`, restored: name => `“${name}” restored.`,
  position: (name, index, total) => `${name} moved to position ${index + 1} of ${total}.`,
  listMoved: (list, category) => `“${list}” moved to “${category}”.`,
  editField: (field, title) => `Edit ${field === 'title' ? 'title' : 'description'}: ${title}`,
  complete: title => `Complete task: ${title}`, reopen: title => `Reopen task: ${title}`,
  menu: name => `Options for ${name}`, drag: name => `Drag ${name} to reorder`,
  dragTask: title => `Move task: ${title}`,
  taskPosition: (list, index, total) => `Task moved to ${list}, position ${index + 1} of ${total}.`,
  selected: name => `${name} selected.`, created: name => `“${name}” created.`, renamed: name => `Renamed to “${name}”.`,
};
export const escapeHTML = v => String(v).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
export function linkify(value) {
  // Only explicit HTTP(S) and www website URLs. Never interpret HTML or executable protocols.
  const pattern = /(?:https?:\/\/|www\.)[^\s<>"']+/gi;
  let output = '', cursor = 0;
  for (const match of value.matchAll(pattern)) {
    let url = match[0].replace(/[.,!?:;]+$/, '');
    while (/[)\]}]$/.test(url) && (url.match(/[)\]}]/g)?.length || 0) > (url.match(/[(\[{]/g)?.length || 0)) url = url.slice(0, -1);
    output += escapeHTML(value.slice(cursor, match.index));
    try {
      const parsed = new URL(/^www\./i.test(url) ? `https://${url}` : url);
      if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname.includes('.') || parsed.username || parsed.password) throw new Error();
      output += `<a href="${escapeHTML(parsed.href)}" target="_blank" rel="noopener noreferrer" aria-label="${escapeHTML(url)} (opens in a new tab)">${escapeHTML(url)}</a>`;
    } catch { output += escapeHTML(url); }
    cursor = match.index + url.length;
  }
  return output + escapeHTML(value.slice(cursor));
}
