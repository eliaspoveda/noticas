import { isAndroid } from './platform.js';

// English copy lives here so another locale can be added without changing the data model.
export const copy = {
  newCategory: 'New category', addList: 'Add list', newList: 'New list', listName: 'List name', addTask: 'Add a task',
  scrollLists: 'Scroll lists', previousList: 'Previous list', nextList: 'Next list',
  listArrowKeys: 'Use the Left and Right keys on your keyboard.',
  taskOptions: 'Task Options', deleteTask: 'Delete task', moveTaskTo: 'Move task to',
  deleteCompleted: 'Delete completed tasks', deleteCompletedTitle: 'Delete completed tasks?',
  searchTasks: 'Search tasks', searchPlaceholder: 'Search',
  searchEmpty: 'No matching tasks.', searchCompleted: 'Completed',
  categories: 'Categories', more: 'More', moreCategories: 'More categories', moveToCategory: 'Move to category',
  editCategories: 'Edit categories', editCategoriesHelp: 'Drag the handles to reorder categories. Changes save as you go.',
  categoryMoveHelp: 'Press Space or Enter to pick up this category. Use Up or Down to move it, then Enter to place or Escape to cancel.',
  noCategoriesToEdit: 'No categories to edit.',
  reorderLists: 'Reorder lists',
  reorderListsHelp: 'Press Space or Enter on a handle to pick up a list. Use Up or Down to move it, then Enter to place or Escape to cancel.',
  saved: isAndroid ? 'Saved on this device' : 'Saved in this browser',
  create: 'Create', save: 'Save changes', saveTask: 'Save', newTask: 'New task', cancel: 'Cancel', done: 'Done', renameCategory: 'Rename category',
  categoryName: 'Category name', titlePlaceholder: 'What’s on your mind?', details: 'Details', addDetails: 'Add details', detailsPlaceholder: 'Add details, or paste a website link…',
  inlineHelp: 'Edit in place. Press Enter or click away to save. Escape cancels.',
  taskMoveHelp: 'Press Space or Enter to pick up this task. Use Up or Down to reorder and Left or Right to change lists. Use Shift and Left or Right to change indentation. Press Enter to place or Escape to cancel.',
  listMoveHelp: 'Press Space or Enter to pick up this list. Use Left or Right to move it. Press Enter to place or Escape to cancel.',
  inlineTitleRequired: 'Please enter a title.', inlineTitleKept: 'Title is required. The previous title was kept.', inlineCancelled: 'Edit cancelled.',
  taskCompleted: 'Task completed.', taskCompletedWithUndo: 'Task completed. Undo is available.', taskReopened: 'Task reopened.',
  markCompleted: 'Mark completed', completeTask: 'Complete task', reopenTask: 'Reopen task',
  undo: 'Undo', dismiss: 'Dismiss notification', delete: 'Delete', settings: 'Settings',
  about: 'About', aboutNoticas: 'About Noticas', version: 'Version', madeBy: 'Made by', license: 'License',
  noticasLicense: 'PolyForm Noncommercial License 1.0.0',
  appearance: 'Appearance', syncAndBackups: 'Sync & backups', backups: 'Backups', accountSettings: 'Account', deviceSettings: 'Device',
  account: 'Noticas account', switchAccount: 'Switch account', addAccount: 'Add account',
  currentAccount: 'Current account', savedAccounts: 'Saved accounts',
  accountSessionExpired: 'This session has ended. Sign in again to use this account.',
  accountSwitchFailed: 'Couldn’t switch accounts. Try again.',
  accountSaveBeforeSwitch: 'Your latest changes are only in memory. Save them before switching accounts.',
  syncDetails: 'Sync details', reviewSyncChanges: 'Review sync changes', scanPairingCode: 'Scan pairing code',
  theme: 'Theme', themes: { light: 'Light', dark: 'Dark', auto: 'Auto' },
  themeSaveFailed: 'The theme could not be saved. It applies until you close or reload Noticas.',
  avatarColour: 'Avatar colour',
  avatarSaveFailed: 'The avatar colour could not be saved. It applies until you close or reload Noticas.',
  highlightColour: 'Highlight colour',
  colours: { yellow: 'Honey', blue: 'Sky', green: 'Mint', purple: 'Lavender', rose: 'Rose', slate: 'Slate' },
  highlightSaveFailed: 'The highlight colour could not be saved. It applies until you close or reload Noticas.',
  haptics: 'Haptic feedback', hapticsDetail: 'Vibrate when you complete a task, drop an item or undo a deletion.',
  back: 'Back', close: 'Close',
  exportBackup: 'Export backup', restoreFromBackup: 'Restore from backup', restoreBackup: 'Restore backup', backupFile: 'Noticas backup file',
  restoreDetail: 'Restoring replaces this workspace and its undo history. Export a backup first if you want to keep a copy.',
  backupUnreadable: 'The backup file could not be read. Choose it again or try another backup.',
  restoreFailed: `The backup could not be saved ${isAndroid ? 'on this device' : 'in this browser'}. Your current workspace is still open.`,
  backupDownloaded: 'Backup download started.', backupRestored: 'Workspace restored.',
  signOut: 'Sign out', signOutTitle: 'Sign out?', signOutDetail: 'You’ll need to sign in again to access this workspace.',
  signOutFailed: 'Couldn’t sign out', signOutRetry: 'Check your connection and try again.',
  deleteAccount: 'Delete account', deleteAccountTitle: 'Delete your account?', deletingAccount: 'Deleting…',
  deleteAccountDetail: 'This permanently deletes your Noticas account, synced workspace and saved workspace on this device. To keep your tasks, export a backup from Sync & backups in Settings first.',
  deleteAccountCopies: 'Downloaded backups and local copies on other devices may still be available.',
  deleteAccountOffline: 'Connect to the internet to delete your account.',
  deleteAccountExpired: 'Sign in again before deleting your account.',
  deleteAccountFailed: 'Couldn’t confirm account deletion. Check your connection and try again.',
  accountDeleted: 'Your Noticas account was deleted.',
  accountDeletedLocalError: 'Your Noticas account was deleted. Clear Noticas app or site data on this device to remove any remaining local copy.',
  signInTitle: 'Sign in to Noticas', signIn: 'Sign in', signingIn: 'Signing in…',
  email: 'Email', password: 'Password', signInRejected: 'Sign-in failed. Check your email and password.',
  showPassword: 'Show password', hidePassword: 'Hide password',
  signInUnavailable: 'Couldn’t reach Noticas sign-in. Check your connection and try again.',
  createAccount: 'Create account', forgotPassword: 'Forgot password?', backToSignIn: 'Back to sign in',
  verifyEmail: 'Verify your email', verifyCode: 'Verify code', emailCode: '6-digit code', resendCode: 'Resend code',
  resetPassword: 'Reset your password', sendResetCode: 'Send reset code', newPassword: 'New password',
  savePassword: 'Save new password',
  accountWorking: 'Please wait…', accountRequestFailed: 'Something went wrong. Try again.',
  codeRateLimit: 'Too many requests. Wait a moment and try again.',
  codeRejected: 'This code is incorrect or has expired. Check the code or request a new one.',
  codeResent: 'Check your inbox for a new code.',
  passwordTooWeak: 'Choose a stronger password.', samePassword: 'Choose a different password from your current one.',
  resetSessionExpired: 'This password reset has expired. Return to sign in and request a new code.',
  emailVerified: 'Email verified. Sign in to open your workspace.',
  passwordUpdated: 'Password updated. Sign in with your new password.',
  passwordUpdatedNotesLocked: 'Your sign-in password changed. To recover your notes, reset your password from a device that can still open them or use your recovery code.',
  accountNeedsRecreation: 'This test account uses the previous sign-in system. Create a new account to use password-protected sync.',
  accountNotesLocked: 'Your notes are still locked. Choose Forgot password? and use a recovery code or a device that can open your notes.',
  accountKeyStorageFailed: 'Noticas couldn’t save your encryption key on this device. Check that app or site storage is available and try again.',
  recoveryCode: 'Recovery code',
  recoveryCodeRejected: 'That recovery code couldn’t unlock your notes. Check the code and try again.',
  recoveryRequired: 'Enter your recovery code or choose to reset sign-in only.',
  recoveryUnavailable: 'Couldn’t check your recovery code. Check your connection and try again.',
  discardTitle: 'Discard these changes?', discardBody: 'Your unsaved edits will be lost.', discard: 'Discard changes', keepEditing: 'Keep editing',
  discardTaskTitle: 'Discard current task?', discardTaskBody: 'Are you sure that you want to discard the current draft?', discardTask: 'Discard',
};
export const phrases = {
  verificationCodeSent: email => `Enter the verification code sent to ${email}.`,
  resetCodeSent: email => `If an account exists for ${email}, you’ll receive a password reset code.`,
  taskCount: n => `${n} ${n === 1 ? 'task' : 'tasks'}`,
  completedTaskCount: n => `${n} completed ${n === 1 ? 'task' : 'tasks'}`,
  listCount: n => `${n} ${n === 1 ? 'list' : 'lists'}`,
  listShortcut: (label, arrow) => `${label} (${arrow} on keyboard)`,
  completed: n => `Completed (${n})`,
  deleteTitle: (kind, name) => `Delete ${kind} “${name}”?`,
  deleteScope: (kind, lists, tasks) => kind === 'category' ? `This will remove the category, its ${phrases.listCount(lists)}, and ${phrases.taskCount(tasks)}. You can undo this deletion.` : `This will remove the list and ${phrases.taskCount(tasks)} inside it. You can undo this deletion.`,
  deleted: name => `“${name}” deleted.`, restored: name => `“${name}” restored.`,
  deleteCompletedScope: (count, list) => `This permanently deletes ${phrases.completedTaskCount(count)} from “${list}”.`,
  deletedCompleted: count => `Deleted ${phrases.completedTaskCount(count)}.`,
  position: (name, index, total) => `${name} moved to position ${index + 1} of ${total}.`,
  listMoved: (list, category) => `“${list}” moved to “${category}”.`,
  editField: (field, title) => `Edit ${field === 'title' ? 'title' : 'details'}: ${title}`,
  openTask: title => `Open task: ${title}`,
  complete: title => `Complete task: ${title}`, reopen: title => `Reopen task: ${title}`,
  menu: name => `Options for ${name}`, drag: name => `Drag ${name} to reorder`,
  dragTask: title => `Move task: ${title}`,
  taskMoved: list => `Task moved to ${list}.`,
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
      output += `<a href="${escapeHTML(parsed.href)}" target="_blank" rel="noopener noreferrer" aria-label="${escapeHTML(url)} (opens in ${isAndroid ? 'your browser' : 'a new tab'})">${escapeHTML(url)}</a>`;
    } catch { output += escapeHTML(url); }
    cursor = match.index + url.length;
  }
  return output + escapeHTML(value.slice(cursor));
}
