import { isAndroid } from './platform.js';
import { icon } from './icons.js';

// English copy lives here so another locale can be added without changing the data model.
export const copy = {
  newCategory: 'New category', addList: 'Add list', newList: 'New list', defaultCategory: 'Inbox', defaultList: 'My list', listName: 'List name', addItem: 'Add', addItemLabel: 'Add task or note', 
  addNote: 'Add note', deleteNote: 'Delete note', noteTitle: 'Title', noteText: 'Description', notePlaceholder: 'Note',
  kindTask: 'Task', kindNote: 'Note', createList: 'Create list', completedRestored: 'Completed tasks put back.', checkbox: 'Checkbox', addCheckbox: 'Add checkbox', removeCheckbox: 'Remove checkbox', addCheckboxes: 'Add checkboxes', removeCheckboxes: 'Remove checkboxes',
  turnIntoNoteTitle: 'Turn into a note?', turnIntoNote: 'Turn into note', turnIntoNotesTitle: 'Turn into notes?', turnIntoNotes: 'Turn into notes',
  noteAdded: 'Note added.', noteSaved: 'Note saved.', noteDiscarded: 'Empty note discarded.',
  scrollTasks: 'Scroll tasks',
  taskOptions: 'Task options', noteOptions: 'Note options',
  addReminder: 'Add reminder', editReminder: 'Change reminder', reminderDone: 'Reminder done', deleteTask: 'Delete task', moveToList: 'Move to', moveTo: 'Move to…', addTo: 'Add to',
  showMore: 'Show more', moreCompletedShown: 'More completed tasks shown.',
  deleteCompleted: 'Delete completed tasks', deleteCompletedTitle: 'Delete completed tasks?',
  searchTasks: 'Search tasks and notes', searchPlaceholder: 'Search',
  searchScopeLabel: 'Search in', searchAllCategories: 'All categories',
  searchEmpty: 'Nothing matches.', searchCompleted: 'Completed', searchArchived: 'Archived',
  recentSearches: 'Recent searches', clearRecentSearches: 'Clear all', clearRecentSearchesLabel: 'Clear all recent searches', removeRecentSearch: 'Remove recent search',
  categories: 'Categories', collapseSidebar: 'Collapse sidebar', expandSidebar: 'Expand sidebar', collapse: 'Collapse', resizeSidebar: 'Sidebar width', moveToCategory: 'Move to category', moveToCategoryMenu: 'Move to category…',
  manageCategories: 'Manage categories', categoryOptions: 'Category options', categoryIcon: 'Icon', categoryIconTitle: 'Category icon',
  searchIcons: 'Search for an icon', noMatchingIcons: 'No matching icons.',
  archiveCategory: 'Archive category', archiveList: 'Archive list', unarchive: 'Unarchive', archivedCategories: 'Archived',
  archivedCategoriesTitle: 'Archived', archivedCategoriesHeading: 'Categories', archivedListsHeading: 'Lists',
  noArchivedCategories: 'Nothing archived.',
  categoryArchivedTitle: 'Archived', categoryArchivedBanner: 'Reminders here won’t go off until you unarchive it.',
  // @generated:category-icons:start
  categoryIcons: {
    folder: 'Folder', tick: 'Tick', idea: 'Light bulb', inbox: 'Inbox', home: 'Home', briefcase: 'Briefcase', cart: 'Shopping cart', bag: 'Shopping bag',
    book: 'Book', sparkle: 'Sparkle', star: 'Star', heart: 'Heart', smile: 'Smiling face', baby: 'Baby', suitcase: 'Suitcase', car: 'Car',
    train: 'Train', plane: 'Airplane', bike: 'Bicycle', compass: 'Compass', map: 'Map', globe: 'Globe', mountain: 'Mountain', tent: 'Tent',
    umbrella: 'Umbrella', anchor: 'Anchor', dumbbell: 'Dumbbell', ball: 'Ball', food: 'Fork and knife', coffee: 'Coffee cup', cake: 'Cake', wine: 'Wine glass',
    music: 'Music note', headphones: 'Headphones', mic: 'Microphone', camera: 'Camera', image: 'Picture', film: 'Film', game: 'Game controller', puzzle: 'Puzzle piece',
    ticket: 'Ticket', gift: 'Gift', balloon: 'Balloon', trophy: 'Trophy', crown: 'Crown', diamond: 'Diamond', money: 'Banknote', wallet: 'Wallet',
    school: 'Graduation cap', flask: 'Flask', code: 'Code', monitor: 'Computer', palette: 'Paint palette', brush: 'Paintbrush', scissors: 'Scissors', leaf: 'Leaf',
    flower: 'Flower', tree: 'Tree', paw: 'Paw print', wrench: 'Wrench', hammer: 'Hammer', broom: 'Broom', shirt: 'Shirt', bed: 'Bed',
    box: 'Box', archive: 'Archive', calendar: 'Calendar', clock: 'Clock', bell: 'Bell', health: 'Medical cross', pill: 'Pill', flag: 'Flag',
    target: 'Target', rocket: 'Rocket', mail: 'Envelope', phone: 'Phone', chat: 'Speech bubble', megaphone: 'Megaphone', tag: 'Price tag', chart: 'Bar chart',
    clipboard: 'Clipboard', file: 'Document', pencil: 'Pencil', bookmark: 'Bookmark', pin: 'Pin', lock: 'Padlock', key: 'Key', shield: 'Shield',
    gear: 'Gear', cloud: 'Cloud', droplet: 'Water drop', snowflake: 'Snowflake', bolt: 'Lightning bolt', flame: 'Flame', sun: 'Sun', moon: 'Moon',
  },
  // @generated:category-icons:end
  // Words in a category's name that suggest its icon, until one is picked. A word matches when it starts with one of
  // these, so "groceries" matches "grocer".
  // @generated:category-icon-words:start
  categoryIconWords: {
    tick: ['tick', 'check', 'checkmark', 'done', 'complete', 'verified'],
    idea: ['idea', 'brainstorm', 'inspiration', 'thought'],
    inbox: ['inbox', 'incoming', 'triage', 'unsorted'],
    home: ['home', 'house', 'personal', 'chore', 'household', 'apartment'],
    briefcase: ['work', 'job', 'office', 'business', 'client', 'career', 'meeting', 'team'],
    cart: ['shop', 'grocer', 'errand', 'buy', 'store'],
    bag: ['bag', 'retail', 'mall', 'boutique', 'purchase'],
    book: ['read', 'book', 'study', 'learn', 'library'],
    sparkle: ['sparkle', 'magic', 'highlight', 'special', 'ai'],
    star: ['favorite', 'favourite', 'important', 'wish', 'priority'],
    heart: ['love', 'relationship', 'wedding', 'dating', 'partner', 'self-care'],
    smile: ['friend', 'social', 'people', 'fun', 'hangout'],
    baby: ['family', 'kid', 'children', 'child', 'baby', 'parent'],
    suitcase: ['travel', 'trip', 'vacation', 'holiday', 'packing'],
    car: ['car', 'drive', 'driving', 'commute', 'vehicle'],
    train: ['train', 'transit', 'metro', 'subway', 'rail'],
    plane: ['flight', 'fly', 'airport', 'plane'],
    bike: ['bike', 'bicycle', 'cycling', 'ride'],
    compass: ['compass', 'navigation', 'direction', 'adventure', 'guide'],
    map: ['map', 'route', 'places', 'visit', 'explore', 'sightseeing'],
    globe: ['world', 'language', 'abroad', 'international', 'spanish', 'english', 'french', 'german'],
    mountain: ['hike', 'hiking', 'mountain', 'climb', 'ski', 'skiing'],
    tent: ['camping', 'tent'],
    umbrella: ['beach', 'summer', 'weather', 'rain'],
    anchor: ['boat', 'sail', 'anchor', 'cruise', 'fishing'],
    dumbbell: ['fitness', 'gym', 'workout', 'exercise', 'sport', 'training', 'running'],
    ball: ['ball', 'soccer', 'football', 'basketball', 'tennis', 'match'],
    food: ['food', 'recipe', 'cook', 'meal', 'restaurant', 'dinner', 'lunch'],
    coffee: ['coffee', 'cafe', 'café', 'tea'],
    cake: ['birthday', 'cake', 'bake', 'baking', 'anniversary'],
    wine: ['wine', 'drink', 'drinks', 'bar', 'cocktail', 'pub'],
    music: ['music', 'song', 'band', 'playlist', 'album'],
    headphones: ['podcast', 'audio', 'listen', 'audiobook', 'headphone'],
    mic: ['mic', 'microphone', 'voice', 'speak', 'recording', 'karaoke'],
    camera: ['photo', 'camera', 'picture'],
    image: ['image', 'gallery', 'wallpaper', 'screenshot', 'album'],
    film: ['movie', 'film', 'watch', 'tv', 'show', 'series'],
    game: ['game', 'gaming', 'play'],
    puzzle: ['puzzle', 'hobby', 'hobbies'],
    ticket: ['ticket', 'concert', 'theater', 'theatre', 'cinema', 'pass', 'booking'],
    gift: ['gift', 'christmas', 'present'],
    balloon: ['party', 'celebrat', 'festival', 'balloon'],
    trophy: ['win', 'award', 'competition', 'achievement', 'trophy', 'tournament'],
    crown: ['crown', 'vip', 'king', 'queen', 'leadership'],
    diamond: ['diamond', 'jewel', 'gem', 'luxury', 'valuable'],
    money: ['money', 'financ', 'budget', 'bill', 'tax', 'bank', 'expense', 'invest'],
    wallet: ['wallet', 'spending', 'payment', 'card', 'cash'],
    school: ['school', 'class', 'college', 'university', 'homework', 'course', 'exam'],
    flask: ['science', 'lab', 'chemistry', 'experiment', 'research', 'flask'],
    code: ['code', 'coding', 'dev', 'programming', 'software', 'app'],
    monitor: ['computer', 'desktop', 'monitor', 'screen', 'tech', 'hardware', 'setup'],
    palette: ['art', 'design', 'draw', 'creative', 'paint'],
    brush: ['brush', 'paintbrush', 'decor', 'studio', 'remodel'],
    scissors: ['craft', 'sewing', 'haircut', 'scissor'],
    leaf: ['garden', 'plant', 'nature', 'outdoor'],
    flower: ['flower', 'bloom', 'spring', 'florist'],
    tree: ['tree', 'forest', 'woods'],
    paw: ['pet', 'dog', 'cat', 'puppy', 'vet'],
    wrench: ['repair', 'fix', 'diy', 'maintenance', 'tool', 'renovation'],
    hammer: ['hammer', 'build', 'construction', 'woodwork', 'carpentry'],
    broom: ['clean', 'cleaning', 'tidy', 'declutter', 'broom'],
    shirt: ['clothes', 'clothing', 'fashion', 'wardrobe', 'outfit', 'laundry'],
    bed: ['bed', 'bedroom', 'nap'],
    box: ['move', 'moving', 'package', 'delivery', 'shipping', 'storage', 'box'],
    archive: ['archive', 'old', 'history', 'vault', 'record'],
    calendar: ['event', 'plan', 'schedule', 'appointment', 'week', 'today'],
    clock: ['time', 'deadline', 'urgent', 'soon', 'later', 'waiting'],
    bell: ['bell', 'reminder', 'alert', 'notification', 'alarm'],
    health: ['health', 'doctor', 'medical', 'medicine', 'dentist', 'therapy'],
    pill: ['pill', 'medication', 'pharmacy', 'prescription', 'vitamin'],
    flag: ['goal', 'project', 'someday', 'resolution', 'milestone'],
    target: ['target', 'focus', 'objective', 'okr'],
    rocket: ['launch', 'startup', 'rocket', 'release'],
    mail: ['email', 'mail', 'message', 'letter'],
    phone: ['phone', 'call', 'mobile', 'contact'],
    chat: ['chat', 'talk', 'conversation', 'discuss', 'feedback', 'question'],
    megaphone: ['megaphone', 'marketing', 'announce', 'campaign', 'promo', 'news'],
    tag: ['sale', 'sell', 'price', 'deal', 'tag'],
    chart: ['stats', 'report', 'analytics', 'metric', 'growth', 'sales'],
    clipboard: ['todo', 'to-do', 'checklist', 'list', 'admin', 'paperwork'],
    file: ['file', 'document', 'doc', 'contract', 'form', 'resume'],
    pencil: ['write', 'writing', 'draft', 'journal', 'blog', 'note'],
    bookmark: ['bookmark', 'saved', 'reference', 'link', 'article'],
    pin: ['pin', 'pinned', 'notice', 'board', 'location'],
    lock: ['private', 'secret', 'password', 'security'],
    key: ['key', 'rent', 'landlord', 'estate', 'property'],
    shield: ['insurance', 'warranty', 'safety', 'protect', 'shield'],
    gear: ['gear', 'setting', 'system', 'config', 'ops', 'automation'],
    cloud: ['cloud', 'server', 'hosting', 'backup'],
    droplet: ['water', 'droplet', 'hydration', 'swim', 'pool', 'plumbing'],
    snowflake: ['snow', 'snowflake', 'winter', 'cold', 'ice', 'freeze'],
    bolt: ['quick', 'energy', 'power', 'electric'],
    flame: ['hot', 'fire', 'streak', 'burn'],
    sun: ['morning', 'sun', 'daily', 'routine', 'habit'],
    moon: ['night', 'evening', 'sleep', 'dream'],
  },
  // @generated:category-icon-words:end
  categoryMoveHelp: 'Press Space or Enter to pick up this category. Use Up or Down to move it, then Enter to place or Escape to cancel.',
  noCategoriesToEdit: 'No categories to edit.',
  noListsToEdit: 'No lists to edit.',
  manageLists: 'Manage lists',
  reorderLists: 'Reorder lists',
  reorderListsHelp: 'Press Space or Enter on a handle to pick up a list. Use Up or Down to move it, then Enter to place or Escape to cancel.',
  reorderSubtasksHelp: 'Press Space or Enter on a handle to pick up a subtask. Use Up or Down to move it, then Enter to place or Escape to cancel.',
  saved: isAndroid ? 'Saved on this device' : 'Saved in this browser',
  workspaceUpdatedInAnotherTab: 'This tab is out of date',
  unsavedTabChanges: 'Your workspace changed in another tab. Reload to keep working. Edits made here won’t be saved.',
  reloadWorkspace: 'Reload', reloadToEdit: 'This tab is out of date. Reload it to make changes.', retrySave: 'Try saving again',
  create: 'Create', save: 'Save changes', saveTask: 'Save', newTask: 'New task', newNote: 'New note', cancel: 'Cancel', done: 'Done', renameCategory: 'Edit category', renameList: 'Rename list',
  categoryName: 'Category name', titlePlaceholder: 'Title', taskTitlePlaceholder: 'Task', details: 'Details', description: 'Description', addDescription: 'Add description', links: 'Links',
  inlineHelp: 'Edit in place. Press Control+Enter or Escape, or click away, to save, or Enter in a title. Enter in a description starts a new line.',
  taskMoveHelp: 'Press Space or Enter to pick up this task. Use Up or Down to reorder and Left or Right to change lists. Use Shift and Left or Right to change indentation. Press Enter to place or Escape to cancel.',
  listMoveHelp: 'Press Space or Enter to pick up this list. Use Left or Right to move it. Press Enter to place or Escape to cancel. Press F2 to rename it.',
  taskTitleRequired: 'Enter a title before saving.',
  listNameNeedsText: 'Include at least one character besides emojis.',
  inlineTitleKept: 'Title is required. The previous title was kept.', inlineCancelled: 'Edit cancelled.',
  taskCompleted: 'Task completed.', taskReopened: 'Task reopened.',
  subtasks: 'Subtasks', completedSubtasks: 'Completed subtasks', addSubtask: 'Add subtask', subtaskTitle: 'Subtask title', subtaskAdded: 'Subtask added.', subtaskMoved: 'Subtask moved.', subtasksAdded: 'Subtasks added.',
  subtaskInputHelp: 'Press Enter to move to the next subtask. Press Enter on the last empty row, Escape, or click away to save the task.',
  firstTaskHint: 'Nothing here yet. Add a task or note to get started.',
  undo: 'Undo', dismiss: 'Dismiss notification', delete: 'Delete', settings: 'Settings',
  undoLatestListMove: 'Undo the most recent move for this list first.',
  undoListMoveMissingCategory: 'Restore the original category before undoing this move.',
  undoListMoveMissingList: 'The list must be in the category it was moved to before you can undo this move.',
  about: 'About', aboutNoticas: 'About Noticas', version: 'Version', madeBy: 'Made by', license: 'License', price: 'Price',
  noticasLicense: 'GNU AGPL-3.0', sourceCode: 'Source code', sourceCodeLink: 'github.com/eliaspoveda/noticas',
  priceNow: 'Free',
  account: 'Noticas account', accountTitle: 'Account',
  accountSessionExpired: 'This session has ended. Sign in again to use this account.',
  reviewChanges: 'Review changes',
  syncReviewNotice: 'Edits from another device need review.',
  syncOlderCloudNotice: 'The cloud has an older copy of your workspace.',
  syncOfflineNotice: 'Saved on this device. Changes will sync when you reconnect.',
  dismissOfflineNotice: 'Dismiss offline notice',
  reloadToUpdate: 'Reload this page to update.',
  reload: 'Reload',
  // The Android app, when the download page has a newer version than the one installed.
  androidUpdateDownload: 'Download', newVersion: 'New version', newVersionAvailable: 'new version available',
  whatsNew: "What's new", whatsNewNotice: 'Noticas has been updated.', whatsNewTag: 'New',
  dismissWhatsNew: "Dismiss what's new notice", whatsNewDismissed: "Dismissed. What's new is in Settings, About.",
  syncPausedReload: 'Sync is paused because another device uses a newer version of Noticas. Reload to update — your changes here are kept.',
  syncPausedWaiting: 'Sync is paused because another device uses a newer version of Noticas. Sync will resume once this page updates — try reloading, or keep working here safely.',
  saveBeforeReload: 'Couldn’t save your latest change, so Noticas didn’t reload. Try again in a moment.',
  reloadToRetry: 'Reload this page to try again.', reopenToRetry: 'Close Noticas and open it again to try again.',
  browserError: 'Browser error',
  refreshingLists: 'Refreshing lists…', listsRefreshed: 'Lists refreshed.',
  syncChangesArrived: 'Lists updated from another device.', hasOverdueReminders: 'Has overdue reminders', categoriesHaveOverdueReminders: 'Some categories have overdue reminders',
  loadingLists: 'Loading your lists…',
  loadingListsRetry: 'Can’t reach Noticas right now. Your lists will load when it connects.',
  loadingListsOffline: 'You’re offline. Your lists will load when you reconnect.',
  mode: 'Mode', modes: { light: 'Light', dark: 'Dark', auto: 'Auto' },
  corners: 'Corners', cornerModes: { theme: 'Default', sharp: 'Sharp', rounded: 'Rounded', rounder: 'Rounder' },
  cornersSaveFailed: 'This choice could not be saved. It applies until you close or reload Noticas.',
  font: 'Font', fontModes: { theme: 'Default', mono: 'Mono', sans: 'Sans' },
  fontSaveFailed: 'This choice could not be saved. It applies until you close or reload Noticas.',
  matchFavicon: 'Match favicon to theme',
  faviconSaveFailed: 'This choice could not be saved. It applies until you close or reload Noticas.',
  appearance: 'Appearance', themes: 'Themes', omarchyThemes: 'Omarchy themes',
  dateTime: 'Date & time',
  weekStart: 'Week starts on', weekStarts: { monday: 'Mon', sunday: 'Sun' },
  weekStartSaveFailed: 'This choice could not be saved. It applies until you close or reload Noticas.',
  timeFormat: 'Time format', timeFormats: { '12h': '12h', '24h': '24h' },
  timeFormatNames: { '12h': '12-hour clock', '24h': '24-hour clock' }, timeFormatExamples: { '12h': '9:30 PM', '24h': '21:30' },
  timeFormatSaveFailed: 'This choice could not be saved. It applies until you close or reload Noticas.',
  listWidth: 'List width', listWidths: { small: 'Standard', normal: 'Wide' },
  listWidthSaveFailed: 'This choice could not be saved. It applies until you close or reload Noticas.',
  // @generated:theme-labels:start
  colorThemes: {
    'noticas-light': 'Noticas Light', 'catppuccin-latte': 'Catppuccin Latte', 'rose-pine': 'Rose Pine', 'flexoki-light': 'Flexoki Light',
    lupine: 'Lupine', white: 'White', 'miri-rosa': 'Rosa Miri', 'violet-light': 'Violet Light',
    'poppy-light': 'Poppy Light', 'noticas-dark': 'Noticas Dark', 'violet-dark': 'Violet Dark', 'poppy-dark': 'Poppy Dark',
    'tokyo-night': 'Tokyo Night', gruvbox: 'Gruvbox', kanagawa: 'Kanagawa', 'anduril-bluechip': 'Anduril Bluechip',
    catppuccin: 'Catppuccin', ethereal: 'Ethereal', everforest: 'Everforest', hackerman: 'Hackerman',
    'jade-horse': 'Jade Horse', 'last-horizon': 'Last Horizon', lumon: 'Lumon', 'matte-black': 'Matte Black',
    miasma: 'Miasma', nord: 'Nord', 'retro-82': 'Retro 82', ristretto: 'Ristretto',
    solitude: 'Solitude', starship: 'Starship', vantablack: 'Vantablack',
  },
  // @generated:theme-labels:end
  themeSaveFailed: 'The theme could not be saved. It applies until you close or reload Noticas.',
  sounds: 'Sound effects',
  soundsOn: 'Sound effects on.', soundsOff: 'Sound effects off.',
  soundsSaveFailed: 'This choice could not be saved. It applies until you close or reload Noticas.',
  showIds: 'Show IDs on right click',
  showIdsOn: 'Show IDs on right click on.', showIdsOff: 'Show IDs on right click off.',
  showIdsSaveFailed: 'This choice could not be saved. It applies until you close or reload Noticas.',
  copyId: 'Copy ID', copyIds: 'Copy IDs',
  copyIdFailed: 'Couldn’t copy ID.',
  categoryTabs: 'Category tabs',
  categoryTabsPositions: { top: 'Top', side: 'Side' },
  categoryTabsMoved: { top: 'Category tabs moved to the top.', side: 'Category tabs moved to the side.' },
  moveTabsToTop: 'Move tabs to top', moveTabsToSide: 'Move tabs to side',
  compactTabs: 'Compact tabs', showTabNames: 'Show tab names',
  categoryTabsCompact: { compact: 'Compact tabs on.', full: 'Compact tabs off.' },
  categoryTabsSaveFailed: 'This choice could not be saved. It applies until you close or reload Noticas.',
  haptics: 'Haptic feedback',
  back: 'Back', close: 'Close',
  recoveryCopies: 'Recovery copies',
  recoveryListHelp: 'Saved automatically on this device and removed after 30 days. Download a copy as a backup to keep it permanently. A copy of a shared list can go back on your board as a list of your own.',
  recoveryWorkspaceHelp: 'Saved automatically on this device after a sync conflict or replay issue, and removed after 30 days. Restore a copy to replace your current workspace, or download it as a backup to keep it permanently.',
  recoveryWorkspaceHelpToo: 'For a device or cloud copy, restore it directly to replace your current workspace, or download it as a backup file.',
  recoveryRestoreTitle: 'Restore recovery copy?',
  recoveryRestoreButton: 'Restore recovery copy',
  recoveryReasons: {
    'conflict-cloud': 'Saved when you kept the cloud copy',
    'conflict-device': 'Saved when you kept this device’s copy',
    'conflict-merge': 'Saved before merging a sync conflict',
    'sync-replay': 'Saved when an edit during sync couldn’t be applied',
  },
  recoveryAddList: 'Add to my lists', recoveryShow: 'Show', recoveryRemoved: 'Recovery copy removed.',
  syncConflictResolved: 'Sync conflict resolved.',
  recoveryNoCategory: 'Add a category first, then add this list to it.',
  recoveryAddFailed: 'Couldn’t add this list. Try again.',
  recentlyDeleted: 'Recently deleted', restore: 'Restore', deleteForever: 'Delete forever', deleteAllForever: 'Delete all forever', emptyRecentlyDeleted: 'Empty Recently deleted',
  trashEmptied: 'Recently deleted is empty.', trashEmptiedOwn: 'Your items are deleted forever.', trashEmpty: 'Nothing deleted recently.',
  trashTask: 'Task', trashNote: 'Note', trashList: 'List', trashCategory: 'Category',
  trashContainerGone: 'Its list is no longer kept, so it can’t come back.', trashShared: 'Shared list',
  dataAndBackups: 'Storage & backups',
  backups: 'Backups', backup: 'Backup', otherApps: 'Other apps',
  // The Export backup row's value: when this device or browser last exported one.
  lastExport: (/** @type {string | null | undefined} */ when) => when ? `Last: ${when}` : 'Not yet',
  exportBackup: 'Export backup', restoreFromBackup: 'Restore from backup', restoreBackup: 'Restore backup',
  restoreWarning: 'Replaces your current workspace', moveAndShare: 'Move and share', moveOut: 'Move out',
  restoreConfirmTitle: 'Replace your workspace?',
  restoreConfirmBody: (/** @type {string} */ summary, /** @type {string} */ target) => `This backup holds ${summary.replaceAll(' · ', ', ')}. ${target}, including its undo history, will be replaced, and this can’t be undone.`,
  restoreDetail: (/** @type {string} */ target) => `${target}, including its undo history, will be replaced. Export a backup first if you want to keep a copy.`,
  restoreTarget: (/** @type {string | null | undefined} */ email) => email ? `The workspace for ${email}` : `The workspace ${isAndroid ? 'on this device' : 'in this browser'}`,
  chooseBackupFile: 'Choose backup file', backupFileHint: 'A .json or .zip file exported from Noticas',
  backupTooLarge: 'Choose a backup file of 128 MB or smaller.',
  backupExportFailed: 'The backup couldn’t be made. Try again.',
  chooseAnotherFile: 'Choose another file',
  backupUnreadable: 'The backup file could not be read. Choose it again or try another backup.',
  backupExportUnavailable: 'The saved workspace is unavailable. No backup was exported.',
  restoreFailed: `The backup could not be saved ${isAndroid ? 'on this device' : 'in this browser'}. Your current workspace is still open.`,
  backupDownloaded: 'Backup exported.', backupRestored: 'Workspace restored.',
  googleTasks: 'Import from Google Tasks',
  exportMarkdown: 'Export as Markdown', exportMarkdownButton: 'Export',
  markdownHint: 'Markdown is for Obsidian, Notion, Bear and other apps. Noticas can’t restore from it.',
  markdownDetail: 'Saves your tasks and notes as Markdown files, with their images, in a .zip that Obsidian, Notion, Bear and other apps can import.',
  markdownNotBackup: 'Noticas can’t restore from it. For a copy you can bring back, export a backup.',
  markdownDownloaded: 'Markdown exported.',
  markdownFailed: 'The Markdown files couldn’t be made. Try again.',
  markdownUnavailable: 'The saved workspace is unavailable. Nothing was exported.',
  googleTasksDetail: 'Adds your Google Tasks lists to a new category. Nothing in your workspace is replaced.',
  googleTasksTakeout: 'Google Takeout', googleTasksStep1: 'Open', googleTasksStep1End: ', select only Tasks and create an export.',
  googleTasksStep2: 'Download the .zip file when it’s ready and choose it here. You don’t need to unzip it.',
  chooseGoogleTasksFile: 'Choose Google Takeout file', googleTasksFileHint: 'The .zip from Google Takeout, or Tasks.json',
  googleTasksUnreadable: 'The file could not be read. Choose it again or download a new export.',
  importGoogleTasks: 'Import',
  googleTasksLeftOut: (/** @type {number} */ n) => `To fit Noticas’s limits, ${n === 1 ? 'the oldest completed task' : `the ${n.toLocaleString('en')} oldest completed tasks`} won’t be imported.`,
  googleTasksFailed: 'Google Tasks could not be imported. Your workspace hasn’t changed.',
  googleTasksImported: (/** @type {string} */ lists, /** @type {string} */ tasks) => `Imported ${lists} (${tasks}).`,
  googleKeep: 'Import from Google Keep',
  googleKeepDetail: 'Adds your Google Keep notes, checklists and images to a new category. Nothing in your workspace is replaced.',
  googleKeepTakeout: 'Google Takeout', googleKeepStep1: 'Open', googleKeepStep1End: ', select only Keep and create an export.',
  googleKeepStep2: 'Download the .zip file when it’s ready and choose it here. You don’t need to unzip it.',
  chooseGoogleKeepFile: 'Choose Google Takeout file', googleKeepFileHint: 'The .zip from Google Takeout, or a Keep .json file',
  googleKeepUnreadable: 'The file could not be read. Choose it again or download a new export.',
  importGoogleKeep: 'Import',
  googleKeepPreparingImages: (/** @type {number} */ done, /** @type {number} */ total) => `Preparing images (${done.toLocaleString('en')} of ${total.toLocaleString('en')})…`,
  googleKeepLeftOut: (/** @type {number} */ n) => `To fit Noticas’s limits, ${n === 1 ? 'the oldest completed task' : `the ${n.toLocaleString('en')} oldest completed tasks`} won’t be imported.`,
  googleKeepSkippedAttachments: (/** @type {number} */ n) => `${n === 1 ? '1 attachment' : `${n.toLocaleString('en')} attachments`} (such as audio or images past 10 per note) won’t be imported.`,
  googleKeepFailed: 'Google Keep could not be imported. Your workspace hasn’t changed.',
  googleKeepImported: (/** @type {string} */ lists, /** @type {string} */ items) => `Imported ${lists} (${items}).`,
  signedInAs: 'Signed in as',
  accountEmail: 'Email', accountNameNotSet: 'Not set',
  recoveryCodeNotSetUp: 'Not set up',
  accountNameTitle: 'Name', accountNameAdd: 'Add your name', accountNameChange: 'Change name', accountNameLabel: 'Name',
  accountNameHint: 'Optional. It is shown in place of your email address.', accountNameSave: 'Save',
  accountNameSaved: 'Name saved.', accountNameRemoved: 'Name removed.',
  accountNamePrompt: 'What’s your name?', accountNameLater: 'Not now',
  nameInvalid: 'Use a name of up to 50 characters, without links, email addresses or phone numbers.',
  nameOffline: 'Connect to the internet to save your name.', nameFailed: 'Couldn’t save your name. Try again.',
  shareYourName: 'Your name (optional)',
  signOut: 'Sign out', signOutTitle: 'Sign out?', signOutDetail: 'You’ll need to sign in again to see your tasks and notes.',
  signOutUnsynced: 'Some changes on this device haven’t synced yet. They stay on this device and sync when you sign in here again. Until then your other devices won’t have them.',
  signOutAnyway: 'Sign out anyway',
  signOutFailed: 'Couldn’t sign out', signOutRetry: 'Check your connection and try again.',
  accountSaveBeforeSignOut: 'Save your changes before signing out. If saving still fails, export a backup from Settings.',
  deleteAccount: 'Delete account', deleteAccountTitle: 'Delete account?', deletingAccount: 'Deleting…',
  deleteAccountDetail: 'Your account, tasks and notes will be permanently deleted.', deleteAccountExport: 'Export a backup first',
  deleteAccountOffline: 'Connect to the internet to delete your account.',
  deleteAccountExpired: 'Sign in again before deleting your account.',
  deleteAccountPasswordChanged: 'Your password changed in the last 24 hours. To protect your account, it can be deleted a day after its password changes.',
  passwordRejected: 'Incorrect password.',
  deleteAccountFailed: 'Couldn’t confirm account deletion. Check your connection and try again.',
  changePassword: 'Change password', currentPassword: 'Current password',
  changePasswordDetail: 'Your tasks and notes stay encrypted with the same key. Other devices will be signed out and need your new password.',
  changePasswordOffline: 'Connect to the internet to change your password.',
  resetPasswordNotesKept: 'This device can unlock your tasks and notes, so you won’t need your recovery code.',
  resetPasswordNotesLocked: 'To keep access to your tasks and notes, you’ll need your recovery code or a device that can still open them.',
  changePasswordExpired: 'Sign in again before changing your password.',
  changePasswordFailed: 'Couldn’t change your password. Check your connection and try again.',
  passwordChanged: 'Password changed. Other devices will need your new password.',
  changeEmail: 'Change email', newEmail: 'New email', sendCodes: 'Send codes', confirmEmail: 'Confirm email',
  changeEmailDetail: 'You’ll get a code at your current and your new email. Other devices will be signed out and need your new email.',
  changeEmailOffline: 'Connect to the internet to change your email.',
  changeEmailExpired: 'Sign in again before changing your email.',
  changeEmailFailed: 'Couldn’t change your email. Check your connection and try again.',
  sameEmail: 'Enter a different email from your current one.',
  emailCodeConfirmed: 'Confirmed',
  emailChanged: 'Email changed. Sign in with your new email on other devices.',
  finishEmailChange: 'Finish email change',
  finishEmailChangeDetail: 'Your email changed, but the sign-in details for it weren’t saved. Enter your password to finish, or you won’t be able to sign in on other devices.',
  accountDeletedTitle: 'Account deleted',
  accountDeletedDetail: 'Your account, tasks and notes have been permanently deleted. Thanks for using Noticas.',
  accountDeletedLocalError: 'Your Noticas account was deleted. Clear Noticas app or site data on this device to remove any remaining local copy.',
  backToNoticas: 'Back to Noticas',
  // The middle part is highlighted. On the web landing page it is typed out in turn as each of landingWords, and
  // landingHeadlineText is what screen readers hear in its place. The web page breaks the line at \n.
  landingHeadline: ['A ', 'private', ' board\nfor tasks and notes.'],
  landingWords: ['private', 'beautiful', 'fun'],
  landingHeadlineText: 'A private, beautiful and fun board for tasks and notes.',
  // A sample board on the landing page that plays itself. Visitors watch it but can't use it.
  landingDemo: {
    label: 'A Noticas board with lists of tasks and notes.',
    // A button under the board for turning its sounds off and on again. Sound starts on.
    // Shown beside the speaker icon, which says what is turned on or off; screen readers hear the full name.
    soundOn: 'Turn on', soundOff: 'Turn off', soundOnName: 'Turn on sound', soundOffName: 'Turn off sound',
    // Under the board, which waits still until the visitor plays it.
    play: 'Play', pause: 'Pause',
    // Typed into the first list of the first and third categories while the board plays itself. Ana's birthday is
    // ticked, which completes its two open subtasks with it, Renew passport and Buy travel insurance are
    // selected and carried together from Home to Trip, a packing item is deleted, and Work's Today list is cleared in a
    // quick run. A task with subtasks lists the open ones; `done` counts every completed task in the list, subtasks
    // included, such as the birthday's Book a table. Garden and Ideas have `notes` too, which the script leaves alone:
    // lists are named after what they are about, and one can hold tasks, notes or both.
    typed: ['Pick up dry cleaning', 'Book airport taxi'],
    categories: [
      { name: 'Home', icon: 'home', lists: [
        { name: 'This week', done: 2, tasks: [
          'Renew passport',
          { title: 'Plan Ana’s birthday', subtasks: ['Order the cake', 'Buy a card'] },
          'Buy travel insurance',
        ] },
        { name: 'Garden', tasks: ['Buy tomato seedlings', 'Fix the hose', 'Sharpen the shears'], notes: [
          { title: 'Planting plan', text: 'Tomatoes along the south wall, herbs by the kitchen door.' },
          { title: 'From Grandma', text: 'Water early in the morning, never at noon.' },
        ] },
        { name: 'Errands', tasks: ['Return library books', 'Call Grandma', 'Drop off parcel', 'Fix the leaky tap'] },
      ] },
      { name: 'Work', icon: 'briefcase', lists: [
        { name: 'Today', done: 2, tasks: ['Reply to Marta', 'Review Q3 budget', 'Draft slides for Monday', 'Prep 1:1 notes'] },
        { name: 'Later', tasks: ['Book flights for offsite', 'Update team wiki', 'Plan Q4 roadmap', 'Renew software licences'] },
        { name: 'Ideas', notes: [
          { title: 'Weekly demo day', text: 'Friday afternoons, ten minutes each. Half-finished work welcome.' },
          { title: 'Shorter standups', text: 'Blockers only. Updates go in the chat.' },
          { title: 'Shared reading list', text: 'One article a week, picked in turn.' },
        ] },
      ] },
      { name: 'Trip', icon: 'plane', lists: [
        { name: 'Before we go', tasks: ['Hold the mail', 'Print boarding passes', 'Ask Leo to feed the cat', 'Exchange some euros'] },
        { name: 'Packing', tasks: ['Phone charger', 'Sunscreen', 'Sunglasses', 'Walking shoes', 'Travel adapter'] },
        { name: 'In Lisbon', tasks: ['Tram 28', 'Pastéis de nata', 'Sunset at Miradouro', 'Day trip to Sintra'] },
      ] },
    ],
  },
  landingPoints: ['Encrypted', 'Open source', 'Cloud or self-hosted'],
  // The download page at /download.
  getTheApp: 'Get the app',
  needsJavaScript: 'Noticas needs JavaScript. Turn it on in your browser to sign in or create an account.',
  download: {
    title: 'Get Noticas',
    openNoticas: 'Open Noticas',
    comingSoon: 'Coming soon',
    downloadApk: 'Download APK',
    version: (/** @type {string} */ version) => `Version ${version}`,
    groups: { mobile: 'Mobile', desktop: 'Desktop' },
    platforms: { android: 'Android', ios: 'iPhone and iPad', macos: 'macOS', windows: 'Windows', linux: 'Linux' },
  },
  signIn: 'Sign in', signingIn: 'Signing in…',
  email: 'Email', password: 'Password', signInRejected: 'Sign-in failed. Check your email and password.',
  showPassword: 'Show password', hidePassword: 'Hide password',
  signInUnavailable: 'Couldn’t reach Noticas sign-in. Check your connection and try again.',
  createAccount: 'Create account', createAccountContinue: 'Continue', newToNoticas: 'New to Noticas?', haveAccount: 'Already have an account?', noticasHome: 'Noticas home', forgotPassword: 'Forgot password?', backToSignIn: 'Back to sign in',
  useWithoutAccount: 'Use without an account',
  backToLocalWorkspace: 'Back to your board',
  localMergeHint: 'Your local board will be combined with your account.',
  localWorkspace: 'Account',
  localWorkspaceValue: 'Not signed in',
  localWorkspaceDetail: 'Your tasks, notes and pictures are saved only in this browser. Clearing browser data will remove them, so export a backup or create an account to keep them safe.',
  localDeleteData: 'Delete local data',
  localDeleteConfirmTitle: 'Delete local data?',
  localDeleteConfirmBody: 'Everything saved in this browser, including pictures and recently deleted items, will be permanently removed.',
  localBackupReminder: 'Your notes are saved only in this browser. Export a backup or create an account to keep them safe.',
  localBackupAction: 'Back up',
  dismissLocalBackupReminder: 'Dismiss local storage reminder',
  verifyEmail: 'Verify your email', verifyCode: 'Verify code', emailCode: 'Code from the email', resendCode: 'Resend code',
  verificationCodeHint: 'Check your spam folder if it doesn’t arrive. If you already have an account, no code is sent — sign in or reset your password instead.',
  resetPassword: 'Reset your password', sendResetCode: 'Send reset code', newPassword: 'New password',
  savePassword: 'Save new password',
  accountWorking: 'Please wait…', sendingCode: 'Sending code…', verifyingCode: 'Verifying…', creatingAccount: 'Creating account…', savingPassword: 'Saving password…', accountRequestFailed: 'Something went wrong. Try again.',
  codeRateLimit: 'Too many requests. Wait a moment and try again.',
  codeRejected: 'This code is incorrect or has expired. Check the code or request a new one.',
  codeResent: 'Check your inbox for a new code.',
  confirmPassword: 'Confirm password', passwordMismatch: 'The passwords don’t match.', passwordsMatch: 'The passwords match',
  emailRequired: 'Enter your email address.', emailInvalid: 'Enter a valid email address, like name@example.com.',
  passwordRequired: 'Enter your password.', confirmPasswordRequired: 'Enter the password again to confirm it.',
  codeRequired: 'Enter the code from the email.', codeInvalid: 'Enter the whole code from the email, digits only.',
  passwordTooWeak: 'Choose a stronger password.', samePassword: 'Choose a different password from your current one.',
  resetSessionExpired: 'This password reset has expired. Return to sign in and request a new code.',
  emailVerified: 'Email verified. Sign in to open your workspace.',
  emailVerifiedTitle: 'Email verified',
  choosePassword: 'Choose your password',
  signUpUnfinished: 'Couldn’t finish creating your account. Check your connection and try again.',
  passwordUpdated: 'Password updated. Sign in with your new password.',
  newPasswordTrustedIntro: 'This device can recover your tasks and notes when you reset your password.',
  newPasswordRecoveryIntro: 'Your tasks and notes are encrypted, so this device needs your recovery code to unlock them with your new password.',
  noRecoveryCodeTitle: 'Don’t have your recovery code?',
  noRecoveryCodeDetail: 'Reset your password on a device where you can already open Noticas, or delete your account and start over.',
  deleteAccountStartOver: 'Delete account and start over',
  accountNotesLocked: 'Your tasks and notes are still locked. Choose Forgot password? and use a recovery code or a device that can open them.',
  accountKeyStorageFailed: 'Noticas couldn’t save your encryption key on this device. Check that app or site storage is available and try again.',
  recoveryCode: 'Recovery code',
  shareList: 'Share list', sharing: 'Sharing', shareButton: 'Share', shareInvite: 'Invite',
  shareCategory: 'Share category', categoryDeletedLists: 'Recently deleted lists',
  shareCategoryIntro: 'Everyone you invite can see and change every list in this category.',
  shareCategoryRepeatCaveat: 'Repeating reminders in it will stop repeating.',
  shareCategoryMoreIntro: 'Everyone here sees every list in this category and can change them.',
  shareCategoryAddress: 'Add someone by email',
  categoryLeaveMenu: 'Leave category',
  categoryLeaveConfirm: 'Leave category', categoryDeleteEveryoneConfirm: 'Delete for everyone',
  categoryDeleteEveryoneChecking: 'Checking that its lists fit in Recently deleted…',
  categoryLeft: 'You left the category. Everyone else still has it.',
  categoryDeletedNone: 'No lists have been deleted in this category in the last 30 days.',
  categoryRestore: 'Restore', categoryPurge: 'Delete forever',
  categoryInviteAcceptedEarly: 'Accepted. The category will appear on your board once the person who invited you next opens Noticas.',
  shareEmailLabel: 'Their email address', shareEmailPlaceholder: 'name@example.com',
  shareIntro: 'You can both see and change everything in it.',
  shareMoreIntro: 'Everyone on this list can see and change everything in it.',
  shareOwnerOnly: 'Only the owner can add or remove people.',
  shareYou: 'You', shareOwnerRole: 'Owner',
  shareStopSharing: 'Stop sharing…', shareStopSharingTitle: 'Stop sharing?', shareStopSharingConfirm: 'Stop sharing',
  sharePeople: 'People on this list', shareLoadingPeople: 'Loading…', shareNobodyYet: 'Nobody else yet.',
  shareInCategory: 'In the category', shareNotInCategory: 'Not in the category', sharePeopleCategory: 'People in this category',
  shareStateAccepted: 'On the list', shareStateInvited: 'Invited', shareStateMissing: 'Not on the list', shareStateRemoving: 'Being removed…', shareStatePending: 'Not on Noticas yet',
  shareRemove: 'Remove',
  shareRemoving: 'Removing access…', shareRemoveTitle: 'Remove this person?', shareRemoved: 'Removed from the list.', shareRemovedLast: 'Removed. The list is no longer shared with anyone.',
  shareRemovedCategory: 'Removed from the category.', shareRemovedLastCategory: 'Removed. The category is no longer shared with anyone.',
  shareRemoveWaits: 'They will be removed as soon as this device can reach Noticas.',
  listLeave: 'Delete list', listLeaveMenu: 'Leave list', listLeaveConfirm: 'Leave list', sharedLeft: 'You left the list. Everyone else still has it.',
  listHandOverHeading: 'Hand over and leave', listDeleteEveryoneHeading: 'Or delete for everyone',
  listHandOverLoading: 'Checking who can take over the list…',
  listHandOverNobody: 'Nobody else can take over this list right now, so it can only be deleted for everyone. Someone can take it over once they have accepted the list and can edit it.',
  listHandOverIntro: 'You shared this list. To delete it for you alone, ask someone on it to take it over. Once they say yes, it goes from your board on all your devices, nothing of it is kept, and it is theirs: everyone else keeps it. Until then it stays yours.',
  listHandOverPick: 'Who to ask', listHandOverAsk: 'Ask to take over', listHandOverCancel: 'Cancel request',
  listHandOverWithdrawn: 'Request cancelled. The list is still yours.',
  listHandOverEveryone: 'Or delete it for everyone it is shared with.',
  listHandOverUnknown: 'You can still delete it for everyone it is shared with.',
  sharedWithYou: 'This list was shared with you.', sharedList: 'Shared list', sharedCategory: 'Shared category',
  shareDeleteForEveryone: 'Delete for everyone…', shareDeleteTitle: 'Delete this list for everyone?', shareDeleteConfirm: 'Delete for everyone',
  // Deleting an account that shares lists: someone can be asked to take over each list it owns first.
  accountDeleteNobody: 'Nobody else can take it over, so it is deleted with your account for everyone on it.',
  accountDeleteUnread: 'This device can’t open it right now, so nobody can be asked to take it over.',
  accountDeleteHandOverLoading: 'Checking who can take it over…',
  startOverNoPassOn: 'Nobody can be asked to take them over from here. To do that, go back and reset your password with your recovery code, or reset it on a device that can still open your tasks and notes, then ask from Delete account in Settings.',
  startOverUnknown: 'Any lists and categories you share with others will be deleted for everyone on them, and you will be taken off those others share with you.',
  // Deleting a category that holds shared lists: what happens to each of them is chosen first.
  categoryDeleteSharedIntro: 'Shared lists don’t come back with Undo, so first choose what happens to each one.',
  categoryDeleteConfirm: 'Delete category', categoryDeleteMove: 'Move to', categoryDeleteForMe: 'Leave list', categoryDeleteHandOver: 'Hand it over', categoryDeleteForEveryone: 'Delete for everyone',
  categoryDeleteMoveScope: 'Nothing changes for the people it is shared with.',
  categoryDeleteLeaveScope: 'It goes from your board. Everyone else keeps it.',
  categoryDeleteHandOverLoading: 'Checking who can take it over…',
  categoryDeleteHandOverNobody: 'Nobody else can take it over right now.',
  categoryDeleteHandOverUnknown: 'Couldn’t check who can take it over.',
  categoryDeleteEveryoneScope: 'It is gone for everyone it is shared with, and they keep no copy. You can restore it from Recently deleted for 30 days, as a list of your own.',
  categoryDeleteEveryoneScopeUnread: 'It is gone for everyone it is shared with, and nobody keeps a copy. This can’t be undone.',
  categoryDeleteSharedByYou: 'You shared it', categoryDeleteSharedWithYou: 'Shared with you',
  categoryDeleteUnread: 'This device can’t open it right now.',
  categoryDeleteChoose: 'Choose what happens to each shared list first.',
  categoryDeleteStillHere: 'The category is still here.',
  categoryDeleteOnlyUnread: 'This device can’t open it right now, so it can be moved or deleted for everyone, but not handed over.',
  categoryDeleteOnlyNoOther: 'It is your only category, so the list can only be deleted for everyone here. To hand it over, add another category for it to wait in until someone says yes.',
  sharedDeleted: 'List deleted for everyone.', sharedDeletedKept: 'List deleted for everyone. You can restore it from Recently deleted.', shareInvited: 'Invite sent.', shareInvitedPending: 'Invited. They are not on Noticas yet: once they sign up with this address, the list reaches them.',
  shareInvitedEmailed: 'Invited. They are not on Noticas yet, so Noticas emailed them how to sign up. The list reaches them once they do.',
  shareInvitedPendingCategory: 'Invited. They are not on Noticas yet: once they sign up with this address, the category reaches them.',
  shareInvitedEmailedCategory: 'Invited. They are not on Noticas yet, so Noticas emailed them how to sign up. The category reaches them once they do.',
  inviteAccept: 'Accept', inviteAcceptMenu: 'Accept ▾', inviteAcceptTo: 'Add to category', inviteDecline: 'Decline', inviteBlock: 'Block', inviteShow: 'Show',
  inviteTakeOver: 'Take over', inviteNoThanks: 'No thanks', takeOverDeclined: 'Declined. The list stays with the person who asked.',
  takeOverWaiting: 'Thanks. The list becomes yours as soon as the person who asked opens Noticas.',
  inviteDeclined: 'Invite declined.', inviteBlocked: 'Sender blocked. They can no longer invite you.',
  blockedPeopleTitle: 'Blocked people', blockedPeopleIntro: 'People you blocked can’t invite you to shared lists or categories.',
  blockedPeopleEmpty: 'No blocked people.', blockedPeopleLoading: 'Loading…', unblock: 'Unblock',
  personUnblocked: 'Person unblocked.',
  sharedUnavailable: 'This shared list isn’t available right now.', sharedLoading: 'Loading this shared list…',
  sharedClash: 'This shared list can’t be shown beside another one of your shared lists.',
  clashReview: 'Review', clashShow: 'Show', clashYours: 'Yours', clashTheirs: 'Theirs', clashBoth: 'Keep both',
  clashBothTitle: 'Keep both: the other title goes at the top of the details', clashApply: 'Apply',
  clashTitle: 'Title', clashDetails: 'Details', clashEmpty: 'Empty', clashShown: 'in the list now', trashReplaced: 'Replaced text',
  clashIntro: 'You and someone else on this list changed the same text before either of you had seen the other’s change. Choose what to keep. Until you do, the text that is not in the list waits in Recently deleted.',
  clashSettled: 'These changes have already been settled.',
  // The link in an invite email that stops further ones.
  inviteStopTitle: 'Stop invite emails?', inviteStopConfirm: 'Stop emails',
  inviteStopScope: 'The address this link was sent to will get no more emails from Noticas when someone invites it to a list. Nobody is told.',
  inviteStopDone: 'Done. Noticas will send no more invite emails to that address.',
  inviteStopInvalid: 'This link doesn’t work. Open the link at the end of the invite email again.',
  inviteStopFailed: 'Couldn’t stop the emails. Check your connection and try again.',
  sharingErrors: {
    offline: 'Couldn’t reach Noticas. Check your connection and try again.',
    missing: 'That list is no longer here.',
    'too-large': 'This list is too large to share. Move some of its items to another list first.',
    'list-limit': 'You have reached the limit of 20 shared lists.',
    'no-room': 'You don’t have room for the pictures in this list. Delete some of your own pictures, then try again.',
    'not-owner': 'Only the person who shared this list can do that.',
    'owner-stays': 'You shared this list, so it can only be deleted for everyone.',
    'not-ready': 'This list has just become yours. Wait a moment, then try again.',
    'not-now': 'The list is being changed right now. Try again in a moment.',
    'no-heir': 'Nobody else can take over this list right now.',
    'heir-changed': 'That person can’t take over the list now. Check below, then try again.',
    'no-account': 'Nobody uses Noticas with that address yet. Ask them to create an account first.',
    already: 'That person is already on this list.',
    full: 'This list already has as many people as a shared list can have.',
    'invite-limit': 'You have sent as many invites as one day allows. Try again tomorrow.',
    blocked: 'This person isn’t accepting invites from you.',
    'block-limit': 'You have reached the limit on blocked people.',
    'key-changed': 'That person’s account has changed since you last shared with them, so the invite was not sent.',
    'joined-limit': 'You are on as many shared lists as one account can join.',
    'category-full': 'This category has no room for another list. Accept it into another category.',
    'category-lists-full': 'This shared category already has as many lists as it can hold.',
    'category-limit': 'You have reached the limit of 5 shared categories.',
    'deleted-full': 'This category’s Recently deleted is full. Ask its owner to delete some lists there forever.',
    'record-behind': 'This device doesn’t know everyone in this category yet, so its key wasn’t changed. Wait a moment, then try again.',
    'has-shared': 'This category holds a list that is shared on its own. Move that list to another category first.',
    'will-lose': 'What fits in Recently deleted has changed. Check which lists would be gone for good, then delete again.',
    closed: 'That invite or request is no longer open.',
    'not-saved': 'Couldn’t save the change on this device.',
    unsent: 'Your latest changes haven’t reached this list yet. Try again once you’re online.',
    'unsent-stuck': 'Your latest changes to this list can’t be sent. Choose Leave list again to leave without them.',
    'categories-full': 'You already have 25 categories, which is as many as Noticas holds. Delete one, then accept the invite again.',
    'category-unsent': 'Your latest changes haven’t reached this category yet. Try again once you’re online.',
    'category-unsent-stuck': 'Your latest changes in this category can’t be sent. Choose Leave category again to leave without them.',
    failed: 'Sharing didn’t work. Try again.',
  },
  recoveryReminder: 'Your tasks and notes are encrypted with your password. If you forget it, a recovery code is the only way to get them back.',
  recoveryReminderAction: 'Create recovery code', dismissRecoveryReminder: 'Dismiss recovery code reminder',
  notificationPrompt: 'You have reminders set. Turn on notifications to get them in this browser.',
  notificationPromptAction: 'Turn on', dismissNotificationPrompt: 'Dismiss notifications prompt',
  welcomeTitle: 'Welcome to Noticas',
  welcomeThemeLead: 'Pick a look that feels right.',
  welcomeImportTitle: 'Coming from another app?',
  welcomeGoogleTasks: 'Import from Google Tasks',
  welcomeGoogleTasksDetail: 'Bring your lists and tasks.',
  welcomeGoogleKeep: 'Import from Google Keep',
  welcomeGoogleKeepDetail: 'Bring your notes, checklists and images.',
  welcomeImportLater: 'You can also import anytime later in Settings.',
  welcomeContinue: 'Continue',
  welcomeStartBoard: 'Go to my board',
  welcomeSkip: 'Skip',
  recoveryCodeRejected: 'That recovery code couldn’t unlock your tasks and notes. Check the code and try again.',
  recoveryRequired: 'Enter your recovery code.',
  recoveryUnavailable: 'Couldn’t check your recovery code. Check your connection and try again.',
  discardTitle: 'Discard these changes?', discardBody: 'Your unsaved edits will be lost.', discard: 'Discard', keepEditing: 'Keep editing',
  discardRefusedBody: 'It couldn’t be saved, so discarding it loses what you typed.',
  discardTaskTitle: 'Discard current task?', discardNoteTitle: 'Discard current note?', discardTaskBody: 'Are you sure that you want to discard the current draft?', discardTask: 'Discard',
  addImage: 'Add image', takePhoto: 'Take photo', chooseImages: 'Choose images', downloadImage: 'Download image', imageDownloadShort: 'Download', removeImage: 'Remove image', imageRemoveShort: 'Remove', imageEditShort: 'Edit', imageRemoved: 'Image removed.', undoRemoveImage: 'Undo remove image', imageRestored: 'Image restored.', imageAdded: 'Image added.', imageViewer: 'Image',
  editImage: 'Edit image', imageEdited: 'Image saved.', imageEditor: 'Edit image', rotateImage: 'Rotate left', cropImage: 'Crop', applyCrop: 'Apply crop', drawOnImage: 'Draw',
  undoImageEdit: 'Undo', saveImage: 'Save', penColor: 'Pen colour', imageSaving: 'Saving…',
  penRed: 'Red', penYellow: 'Yellow', penGreen: 'Green', penBlue: 'Blue', penBlack: 'Black', penWhite: 'White',
  dropNewTask: 'New task', dropNewNote: 'New note', dropOnTask: 'Add to this task', dropOnNote: 'Add to this note',
  moveToTask: 'Move to this task', moveToNote: 'Move to this note', imageMoved: 'Image moved.',
  previousImage: 'Previous image', nextImage: 'Next image', imageLoading: 'Loading the image…',
  imageUnavailable: 'This image isn’t on this device yet. It shows once Noticas can download it.',
  imageUnreadable: 'Noticas couldn’t read that file as a picture.', imageFailed: 'The image couldn’t be added. Try again.',
  imageLimit: 'A note or task can have up to 10 images.',
  imagesFullShared: 'The image storage of this shared list’s owner is full. New images stay on this device until the owner frees space.',
  imagesFull: 'Image storage is full. New images stay on this device until you remove others from your notes and tasks. A removed image frees its space once it leaves Recently deleted.',
  imageStorage: 'Images', imageUsageUnknown: 'Shows when online', storage: 'Storage', spaceUsed: 'Space used', storageTasks: 'Tasks and notes',
  storageParts: { completed: 'Completed', open: 'Open', deleted: 'Recently deleted' },
  storageTasksDetail: 'When Noticas is full, it makes room by permanently deleting the oldest items in Recently deleted first.',
  storageImagesDetail: 'Removed images free space once they leave Recently deleted.',
};
// Megabytes as people read them: one decimal below 10, whole numbers above, and never 0 for something stored.
/** @param {number} bytes */
const megabytes = bytes => {
  const value = bytes / (1024 * 1024);
  if (value === 0) return '0 MB';
  if (value < 0.1) return '0.1 MB';
  return `${value < 10 ? Math.round(value * 10) / 10 : Math.round(value)} MB`;
};

export const phrases = {
  androidUpdate: (/** @type {string} */ version) => `Download Noticas ${version}`,
  backupGathering: (/** @type {number} */ done, /** @type {number} */ total) => `Gathering images: ${done} of ${total}`,
  backupImagesMissing: (/** @type {number} */ count, { offline = false } = {}) => offline
    ? `${count === 1 ? '1 image isn’t' : `${count} images aren’t`} in this backup because you’re offline. Connect and export again.`
    : `${count === 1 ? '1 image isn’t' : `${count} images aren’t`} in this backup: ${count === 1 ? 'it couldn’t be downloaded, or hasn’t' : 'they couldn’t be downloaded, or haven’t'} uploaded from the device ${count === 1 ? 'it was' : 'they were'} added on yet. Open Noticas there to finish uploading, then export again.`,
  markdownSharedMissing: (/** @type {number} */ count) => `${count === 1 ? '1 shared list isn’t' : `${count} shared lists aren’t`} in this export: ${count === 1 ? 'it hasn’t' : 'they haven’t'} loaded. Connect and export again.`,
  markdownImagesMissing: (/** @type {number} */ count, { offline = false } = {}) => offline
    ? `${count === 1 ? '1 image isn’t' : `${count} images aren’t`} in this export because you’re offline. Connect and export again.`
    : `${count === 1 ? '1 image isn’t' : `${count} images aren’t`} in this export: ${count === 1 ? 'it couldn’t be downloaded, or hasn’t' : 'they couldn’t be downloaded, or haven’t'} uploaded from the device ${count === 1 ? 'it was' : 'they were'} added on yet. Open Noticas there to finish uploading, then export again.`,
  backupRestoredShared: (/** @type {number} */ added, /** @type {number} */ skipped) => [
    'Workspace restored.',
    added ? `${added === 1 ? '1 shared list is' : `${added} shared lists are`} back as ${added === 1 ? 'a list' : 'lists'} of your own, marked “from backup”.` : '',
    skipped ? `${skipped === 1 ? '1 shared list didn’t' : `${skipped} shared lists didn’t`} fit. Make room and restore again to bring ${skipped === 1 ? 'it' : 'them'} back.` : '',
  ].filter(Boolean).join(' '),
  backupLacksImages: (/** @type {number} */ count) => `${count === 1 ? '1 image isn’t' : `${count} images aren’t`} in this file. ${count === 1 ? 'It shows' : 'They show'} only if Noticas still keeps ${count === 1 ? 'it' : 'them'}.`,
  openImage: (/** @type {number} */ index, /** @type {number} */ total) => total > 1 ? `Open image ${index} of ${total}` : 'Open image',
  removeImage: (/** @type {number} */ index, /** @type {number} */ total) => total > 1 ? `Remove image ${index} of ${total}` : 'Remove image',
  imageCount: (/** @type {number} */ index, /** @type {number} */ total) => `${index} / ${total}`, imagesAdded: (/** @type {number} */ count) => count === 1 ? 'Image added.' : `${count} images added.`,
  passwordLength: (/** @type {number} */ count, /** @type {number} */ minimum) => !count ? `Use at least ${minimum} characters.`
    : count < minimum ? `${count} of ${minimum} characters` : 'Long enough',
  passwordTooShort: (/** @type {number} */ count, /** @type {number} */ minimum) => `Use at least ${minimum} characters. This one has ${count}.`,
  signUpStep: (/** @type {number} */ step, /** @type {number} */ total) => `Step ${step} of ${total}`,
  resetPasswordSignOut: (/** @type {string} */ email) => `We’ll email a reset code to ${email} and sign you out on this device. Enter the code to choose a new password.`,
  removeRecentSearch: (/** @type {string} */ query) => `Remove “${query}” from recent searches`,
  verificationCodeSent: (/** @type {string} */ email) => `Enter the 8-digit code sent to ${email}.`,
  verificationCodeFromSignIn: (/** @type {string} */ email) => `Your email isn’t verified yet. Enter the code sent to ${email}, or resend a new one.`,
  resendCodeWait: (/** @type {number} */ seconds) => `Resend code (${seconds}s)`,
  resetCodeSent: (/** @type {string} */ email) => `If an account exists for ${email}, you’ll receive a password reset code.`,
  emailChangeCodesSent: (/** @type {string} */ current, /** @type {string} */ next) => `Enter the codes sent to ${current} and ${next}. If ${next} is already used by another account, no code is sent to it.`,
  emailChangeCode: (/** @type {string} */ email) => `Code sent to ${email}`,
  taskCount: (/** @type {number} */ n) => `${n} ${n === 1 ? 'task' : 'tasks'}`,
  subtaskOf: (/** @type {string} */ title) => `Subtask of ${title}`,
  completedTaskCount: (/** @type {number} */ n) => `${n} completed ${n === 1 ? 'task' : 'tasks'}`,
  listCount: (/** @type {number} */ n) => `${n} ${n === 1 ? 'list' : 'lists'}`,
  noteCount: (/** @type {number} */ n) => `${n} ${n === 1 ? 'note' : 'notes'}`,
  // A list's or category's items: both kinds when both are there, otherwise the one that is.
  itemCount: (/** @type {{ tasks: number, notes: number }} */ { tasks, notes }) => tasks && notes ? `${phrases.taskCount(tasks)} and ${phrases.noteCount(notes)}`
    : notes ? phrases.noteCount(notes) : phrases.taskCount(tasks),
  subtaskCount: (/** @type {number} */ n) => `${n} ${n === 1 ? 'subtask' : 'subtasks'}`,
  restoreFirst: (/** @type {string} */ name) => `Restore “${name}” first`,
  restoreItem: (/** @type {string} */ name) => `Restore “${name}”`,
  restored: (/** @type {string} */ name) => `“${name}” restored.`,
  deleteForeverItem: (/** @type {string} */ name) => `Delete “${name}” forever`,
  deleteForeverTitle: (/** @type {string} */ name) => `Delete “${name}” forever?`,
  deleteAllForeverTitle: (/** @type {number} */ count) => count === 1 ? 'Delete 1 item forever?' : `Delete ${count} items forever?`,
  deleteForeverBody: (/** @type {boolean} */ images) => `It can’t be restored afterwards, on any of your devices.${images ? ' Its images stop counting toward your image storage.' : ''}`,
  deleteAllForeverBody: (/** @type {boolean} */ images) => `They can’t be restored afterwards, on any of your devices.${images ? ' Their images stop counting toward your image storage.' : ''}`,
  deletedForever: (/** @type {string} */ name) => `“${name}” deleted forever.`,
  trashDetail: (/** @type {number} */ days, /** @type {number} */ limit) => `Deleted items are kept for ${days} days, up to your last ${limit}. Older ones are gone for good.`,
  trashCount: (/** @type {number} */ n) => n ? String(n) : '',
  pasteCut: (/** @type {number} */ limit) => `Only the first ${limit.toLocaleString('en')} characters fit here. The rest of what you pasted was left out.`,
  spaceUsage: (/** @type {number} */ share) => share < 0.01 ? 'Less than 1%' : `${Math.min(100, Math.round(share * 100))}%`,
  nearlyFull: (/** @type {number} */ share) => `Noticas is almost full: ${phrases.spaceUsage(share)} of its space is used. When it’s full, the oldest items in Recently deleted are deleted for good to make room. Delete completed tasks or notes you no longer need.`,
  imageUsage: (/** @type {number} */ used, /** @type {number} */ quota) => `${megabytes(used)} of ${megabytes(quota)}`,
  imagesNearlyFull: (/** @type {number} */ used, /** @type {number} */ quota) => `Image storage is almost full: ${megabytes(used)} of ${megabytes(quota)} used. Remove images you no longer need to make room.`,
  completed: (/** @type {number} */ n) => `Completed tasks (${n})`,
  deleteTitle: (/** @type {string} */ kind, /** @type {string} */ name) => `Delete ${kind} “${name}”?`,
  deleteScope: (/** @type {string} */ kind, /** @type {number} */ lists, /** @type {{ tasks: number, notes: number }} */ items) => kind === 'category' && !lists ? 'This will remove the category. You can undo this deletion.' : kind === 'category' ? `This will remove the category, its ${phrases.listCount(lists)}, and ${phrases.itemCount(items)}. You can undo this deletion.` : `This will remove the list and ${phrases.itemCount(items)} inside it. You can undo this deletion.`,
  deleted: (/** @type {string} */ name) => `“${name}” deleted.`,
  copiedId: (/** @type {string} */ id) => `Copied ID ${id}`,
  copiedIds: (/** @type {number} */ count) => `Copied ${count} IDs`,
  archived: (/** @type {string} */ name, /** @type {number} */ reminders) => `“${name}” archived. ${reminders ? `${reminders === 1 ? '1 reminder' : `${reminders} reminders`} won’t go off while it’s archived. ` : ''}Find it in Archived.`,
  unarchived: (/** @type {string} */ name) => `“${name}” unarchived.`,
  archiveName: (/** @type {string} */ name) => `Archive ${name}`, unarchiveName: (/** @type {string} */ name) => `Unarchive ${name}`, openName: (/** @type {string} */ name) => `Open ${name}`,
  shareTitle: (/** @type {string} */ list) => `Share “${list}”`,
  shareTitleShared: (/** @type {string} */ list) => `Sharing “${list}”`,
  // Someone else, where it matters who they are: the name they chose, with the address that was checked.
  person: (/** @type {string | null | undefined} */ name, /** @type {string | null | undefined} */ email) => name && email ? `${name} (${email})` : name || email || '',
  personUnblocked: (/** @type {string} */ who) => `${who} unblocked.`,
  sharedBy: (/** @type {string} */ who) => `${who} shared this list with you.`,
  // A list that changed hands since is owned by someone who may not be the one who shared it.
  sharedOwnedBy: (/** @type {string} */ who) => `This list is shared with you. ${who} owns it.`,
  /**
   * The line on the Share page of a list someone else owns: `who` is the owner, with their address when it is
   * known, and `handedOver` says the list changed hands since this person got it.
   */
  sharedFrom: (/** @type {string | null | undefined} */ who, /** @type {boolean} */ handedOver = false) => !who ? copy.sharedWithYou : handedOver ? phrases.sharedOwnedBy(who) : phrases.sharedBy(who),
  shareDeleteScope: (/** @type {string} */ list) => `“${list}” will be gone for everyone it is shared with, and they keep no copy. For 30 days you can restore it from Recently deleted, as a list of your own.`,
  shareDeleteScopeUnread: (/** @type {string} */ list) => `“${list}” and everything in it will be gone for everyone it is shared with, and nobody keeps a copy. This can’t be undone.`,
  invited: (/** @type {string | null | undefined} */ from, /** @type {string} */ list) => from ? `${from} shared “${list}” with you.` : `Someone shared “${list}” with you.`,
  invitesWaiting: (/** @type {number} */ count) => `${count} more ${count === 1 ? 'invite' : 'invites'} after this one.`,
  inviteAccepted: (/** @type {string} */ list) => `“${list}” is now on your board.`,
  inviteAcceptedIn: (/** @type {string} */ list, /** @type {string} */ category) => `“${list}” is now in “${category}”.`,
  invitedUnnamed: (/** @type {string | null | undefined} */ from) => `${from || 'Someone'} invited you to a shared list.`,
  invitedCategory: (/** @type {string | null | undefined} */ from, /** @type {string | null | undefined} */ category, /** @type {number | null | undefined} */ lists) => category ? `${from || 'Someone'} shared the category “${category}” with you${typeof lists === 'number' && Number.isInteger(lists) ? `, with ${phrases.listCount(lists)}` : ''}.`
    : `${from || 'Someone'} shared a category with you.`,
  categoryAccepted: (/** @type {string} */ category) => `“${category}” is now on your board.`,
  categoryAdded: (/** @type {string} */ category) => `“${category}” is now on your board.`,
  categoryGone: (/** @type {string} */ category, /** @type {string | undefined} */ reason) => reason === 'removed' ? `“${category}” is no longer shared with you.`
    : reason === 'owner_deleted' ? `“${category}” is gone, because the person who shared it deleted their account.`
    : `“${category}” was deleted by the person who shared it.`,
  sharedCategoryRestored: (/** @type {string} */ category, /** @type {string[]} */ cancelled = []) => `“${category}”, a category you share, had gone missing from your board. It is back.${cancelled.length
    ? ` Your ${cancelled.length === 1 ? 'invite' : 'invites'} to ${cancelled.join(', ')} ${cancelled.length === 1 ? 'was' : 'were'} cancelled. Invite them again if you still want them in it.` : ''}`,
  sharedCategoryRestoreBlocked: (/** @type {string} */ category) => `“${category}”, a category you share, has gone missing from your board. It can’t come back while you have 25 categories, which is as many as Noticas holds. Delete one and it comes back by itself.`,
  categoryTakenBack: (/** @type {string} */ category) => `Nobody else is in “${category}” any more, so it is your own again.`,
  // A category nobody else is in that is too large to become its owner's own again: why, and by how much.
  shareCategoryTooLarge: (/** @type {string[]} */ lists) => lists.length === 1 ? `“${lists[0]}” is too large to share. Move some of its items to another list first.`
    : `These lists are too large to share: ${lists.map(name => `“${name}”`).join(', ')}. Move some of their items to other lists first.`,
  categoryNoRoom: (/** @type {string} */ category, /** @type {string | undefined} */ reason, /** @type {number} */ over = 0) => `Nobody else is in “${category}” any more, but it can’t become your own again yet: ${
    reason === 'tasks' ? `you would have ${over.toLocaleString('en')} more open tasks and notes than the 2,000 Noticas holds. Complete or delete some, delete lists from it, or delete the category.`
    : reason === 'size' ? `Noticas would be ${Math.max(1, Math.ceil(over / 1024)).toLocaleString('en')} KB too full. Delete tasks, notes or lists, or delete the category.`
    : reason === 'pictures' ? 'your storage has no room for its pictures. Delete some pictures or lists, or delete the category.'
    : 'it doesn’t fit beside your own lists. Delete lists from it, or delete the category.'}`,
  // A list of the person's own that was on its way into a shared category which filled up first.
  categoryListAside: (/** @type {string} */ category, /** @type {string} */ list, /** @type {string | null | undefined} */ to, /** @type {boolean} */ left = false) => `${left ? `“${list}” had not been shared in “${category}” when you left it, so it is still yours.` : `“${category}” already holds 30 lists, so “${list}” wasn’t shared.`} ${
    to ? `It is in “${to}” now.` : left ? 'It is in Recently deleted.' : 'It is in Recently deleted, where you can restore it once the category has room.'}`,
  // Delete for everyone when Recently deleted has no room for every list: which ones would be gone for good.
  categoryDeleteEveryoneLost: (/** @type {string[]} */ kept, /** @type {string[]} */ lost) => `${kept.length ? `Your Recently deleted has room for ${kept.length === 1 ? 'one of its lists' : `${kept.length} of its lists`}, not for all of them.` : 'Your Recently deleted has no room for its lists.'} ${
    lost.length === 1 ? `“${lost[0]}” will be gone for good.` : `These will be gone for good: ${lost.map(name => `“${name}”`).join(', ')}.`}`,
  categoryDeletedForEveryone: (/** @type {string} */ category, /** @type {boolean} */ kept) => kept ? `“${category}” was deleted for everyone. You can restore it from Recently deleted.` : `“${category}” was deleted for everyone.`,
  categoryChangeFailed: (/** @type {string} */ category) => `Your change to “${category}” couldn’t be saved. It is back as everyone else sees it.`,
  shareCategoryTitle: (/** @type {string} */ category) => `Share “${category}”`,
  shareCategoryTitleShared: (/** @type {string} */ category) => `Sharing “${category}”`,
  sharedWithCategory: (/** @type {string} */ category) => `Shared with “${category}”`,
  shareCategoryOwnedBy: (/** @type {string} */ who) => `${who} shared this category with you.`,
  categoryLeaveTitle: (/** @type {string} */ category) => `Leave “${category}”?`,
  categoryLeaveScope: (/** @type {string} */ category) => `“${category}” and its lists will go from your board. Everyone else still has them, and you can come back only if you are invited again.`,
  categoryDeleteEveryoneTitle: (/** @type {string} */ category) => `Delete “${category}” for everyone?`,
  categoryDeleteEveryoneScope: (/** @type {string} */ category) => `“${category}” will be gone for everyone you shared it with, and they keep no copy. Its lists go to your Recently deleted as a category of your own, where you can restore them for 30 days.`,
  categoryListDeleteScope: (/** @type {string} */ list, /** @type {string} */ category) => `“${list}” will be deleted for everyone in “${category}”. Anyone in it can restore it from Recently deleted lists for 30 days.`,
  categoryListDeleted: (/** @type {string} */ list, /** @type {string} */ category) => `“${list}” was deleted for everyone in “${category}”. Anyone in it can restore it from Recently deleted lists.`,
  categoryDeletedTitle: (/** @type {string} */ category) => `Recently deleted in “${category}”`,
  categoryRestored: (/** @type {string} */ list) => `“${list}” is back.`,
  moveIntoSharedCategoryTitle: (/** @type {string[]} */ names, /** @type {string} */ category) => names.length === 1 ? `Share “${names[0]}” with “${category}”?` : `Share ${names.length} lists with “${category}”?`,
  moveBetweenSharedCategoriesTitle: (/** @type {string[]} */ names, /** @type {string} */ from, /** @type {string} */ to) => names.length === 1 ? `Move “${names[0]}” from “${from}” to “${to}”?` : `Move ${names.length} lists from “${from}” to “${to}”?`,
  moveBetweenSharedCategoriesBody: (/** @type {number} */ count, /** @type {string} */ from, /** @type {string} */ to) => `Everyone in “${to}” will be able to see and change ${count === 1 ? 'it' : 'them'}. ${count === 1 ? 'It is' : 'They are'} deleted in “${from}” for everyone in it, who can restore their copy from Recently deleted lists for 30 days. Undo can’t take this back.`,
  movedBetweenSharedCategories: (/** @type {string} */ list, /** @type {string} */ from, /** @type {string} */ to) => `“${list}” is now in “${to}”, where everyone it is shared with can see and change it. It was deleted in “${from}”, where the others can restore their copy from Recently deleted lists for 30 days.`,
  sharedListNotYours: (/** @type {string} */ list, /** @type {string} */ to) => `“${list}” is shared with you by someone else, so only they can move it into “${to}”.`,
  // A list, or several, that this person shares on its own, going into a shared category: `people` are those on it
  // who aren't in the category, and `sure` whether this person can see that they aren't.
  moveOwnSharedBody: (/** @type {number} */ count, /** @type {string} */ category, /** @type {string[]} */ people, /** @type {boolean} */ sure) => {
    const [it, is] = count === 1 ? ['it', 'It is'] : ['them', 'They are'];
    const lost = count === 1 ? it : 'the ones shared with them now';
    const who = people.length > 1 ? `${people.slice(0, -1).join(', ')} and ${people.at(-1)}` : people[0];
    const gone = !people.length ? `Everyone ${it === 'it' ? 'it is' : 'they are'} shared with now is in “${category}” already, so nobody loses ${it}.`
      : sure ? `${who} ${people.length === 1 ? 'isn’t' : 'aren’t'} in “${category}” and will lose ${lost}, with no way to restore ${it}.`
        : `${who} will lose ${lost}, with no way to restore ${it}, unless they are in “${category}”. Only its owner can see everyone in it.`;
    return `Everyone in “${category}” will be able to see and change ${it}. ${is} then shared only through “${category}”. ${gone} Undo can’t take this back.`;
  },
  moveIntoSharedCategoryBody: (/** @type {number} */ count, /** @type {string} */ category) => `Everyone in “${category}” will be able to see and change ${count === 1 ? 'it' : 'them'}. Undo can’t take this back.`,
  moveOutOfSharedCategoryTitle: (/** @type {string[]} */ names, /** @type {string} */ category) => names.length === 1 ? `Move “${names[0]}” out of “${category}”?` : `Move ${names.length} lists out of “${category}”?`,
  moveOutOfSharedCategoryBody: (/** @type {number} */ count, /** @type {string} */ category, /** @type {string} */ to) => `${count === 1 ? 'It becomes a list' : 'They become lists'} of your own in “${to}”, and ${count === 1 ? 'is' : 'are'} deleted in “${category}” for everyone in it. They can restore their copy from Recently deleted lists for 30 days. Undo can’t take this back.`,
  movedIntoSharedCategory: (/** @type {string} */ list, /** @type {string} */ category, /** @type {number} */ count = 1) => `${count === 1 ? `“${list}” is` : `${count} lists are`} now in “${category}”, where everyone it is shared with can see and change ${count === 1 ? 'it' : 'them'}.`,
  movedOutOfSharedCategory: (/** @type {string} */ list, /** @type {string} */ category) => `“${list}” is now a list of your own. It was deleted in “${category}”, where the others can restore their copy from Recently deleted lists for 30 days.`,
  categoryPurgeBody: (/** @type {string} */ category) => `It will be gone for everyone in “${category}”, and can’t be restored.`,
  categoryPurged: (/** @type {string} */ list) => `“${list}” was deleted forever.`,
  inviteAcceptedEarly: (/** @type {string | null | undefined} */ from) => `Accepted. The list will appear on your board once ${from || 'the person who invited you'} next opens Noticas.`,
  inviteArrived: (/** @type {string | null | undefined} */ from, /** @type {string} */ list) => from ? `“${list}” from ${from} is now on your board.` : `“${list}” is now on your board.`,
  sharedRestored: (/** @type {string} */ list, /** @type {string[]} */ cancelled = []) => `“${list}”, a list you share, had gone missing from your board. It is back.${cancelled.length
    ? ` Your ${cancelled.length === 1 ? 'invite' : 'invites'} to ${cancelled.join(', ')} ${cancelled.length === 1 ? 'was' : 'were'} cancelled. Invite them again if you still want them on it.` : ''}`,
  sharedGone: (/** @type {string} */ list, /** @type {boolean} */ kept = false, /** @type {boolean} */ unsent = false) => `You no longer have access to “${list}”.${!kept ? '' : unsent
    ? ' A copy with the changes this device had not sent is in Recovery copies.' : ' A copy is in Recovery copies.'}`,
  recoveryListAdded: (/** @type {string} */ list) => `“${list}” is on your board again, as a list of your own.`,
  sharedDeletedByOwner: (/** @type {string} */ list) => `“${list}” was deleted by the person who shared it.`,
  sharedMovedInto: (/** @type {string} */ list, /** @type {string} */ category) => `“${list}” moved into “${category}”, which is shared with you too.`,
  sharedRemovedFrom: (/** @type {string} */ list) => `“${list}” is no longer shared with you.`,
  sharedOwnerGone: (/** @type {string} */ list) => `“${list}” is gone, because the person who shared it deleted their account.`,
  shareRemoveLabel: (/** @type {string} */ who) => `Remove ${who}`,
  shareAlready: (/** @type {string} */ who, /** @type {string} */ state) => state === 'accepted' ? `${who} is already on this list.`
    : state === 'pending' ? `${who} is already invited. They are not on Noticas yet: once they sign up with this address, the list reaches them.`
    : `${who} is already invited. The list reaches them once they accept.`,
  shareAlreadyCategory: (/** @type {string} */ who, /** @type {string} */ state) => state === 'accepted' ? `${who} is already in this category.`
    : state === 'pending' ? `${who} is already invited. They are not on Noticas yet: once they sign up with this address, the category reaches them.`
    : `${who} is already invited. The category reaches them once they accept.`,
  shareStopSharingListScope: (/** @type {string} */ list) => `Everyone else will lose access to “${list}”, and it will become your own list again.`,
  shareStopSharingCategoryScope: (/** @type {string} */ category) => `Everyone else will lose access to “${category}” and every list in it, and it will become your own category again.`,
  shareCancelScope: (/** @type {string} */ email, /** @type {string} */ list) => `The invite to “${list}” for ${email} will be cancelled. They are not told.`,
  shareRemoveDeclinedScope: (/** @type {string} */ who, /** @type {string} */ list) => `Remove ${who} from the sharing list for “${list}”? They are not told.`,
  shareRemoveCategoryScope: (/** @type {string} */ who, /** @type {string} */ category) => `${who} will lose access to “${category}” and every list in it, and they will go from their board.`,
  shareRemoveScope: (/** @type {string} */ who, /** @type {string} */ list) => `${who} will lose access to “${list}”, and it will go from their board. They are told that it is no longer shared with them.`,
  listLeaveTitle: (/** @type {string} */ list) => `Leave “${list}”?`,
  listDeleteOwnedTitle: (/** @type {string} */ list) => `Delete “${list}”?`,
  listHandOverLongest: (/** @type {string} */ who) => `${who} · on it longest`,
  listHandOverWaiting: (/** @type {string} */ who, /** @type {string} */ until) => `Waiting for ${who} to answer. If they say yes by ${until}, the list goes from your board and is theirs. Until then it stays yours.`,
  listHandOverAccepted: (/** @type {string} */ who) => `${who} said yes. The list passes to them as soon as this device has finished with it.`,
  listHandOverAsked: (/** @type {string} */ who) => `Asked ${who}. The list stays yours until they say yes.`,
  sharedTaken: (/** @type {string} */ list, /** @type {string | null | undefined} */ who, /** @type {boolean} */ kept = false) => `${who || 'Someone'} took over “${list}”, so it is no longer on your board.${kept ? ' A copy with the changes this device had not sent is in Recovery copies.' : ''}`,
  handoverDeclined: (/** @type {string} */ list, /** @type {string | null | undefined} */ who) => `${who || 'The person you asked'} said no to taking over “${list}”. It is still yours.`,
  handoverExpired: (/** @type {string} */ list, /** @type {string | null | undefined} */ who) => `${who || 'The person you asked'} didn’t answer in time about taking over “${list}”. It is still yours.`,
  sharedOwnedNoRoom: (/** @type {string} */ list) => `“${list}” is yours now, but Noticas is too full to note who it is shared with, so you can’t invite or remove anyone yet. Delete some tasks or notes, or empty Recently deleted, to make room.`,
  sharedOwned: (/** @type {string} */ list, /** @type {string | null | undefined} */ from) => `${from ? `${from} handed “${list}” over to you, so the list is yours now.` : `“${list}” is yours now.`} You decide who it is shared with.`,
  invitedTakeOver: (/** @type {string | null | undefined} */ from, /** @type {string} */ list) => `${from || 'Someone'} asks you to take over “${list}”. If you say yes, it is yours, and you decide who it is shared with.`,
  takenOver: (/** @type {string} */ list) => `“${list}” is yours now.`,
  takeOverBlocked: (/** @type {string} */ list, /** @type {string | undefined} */ reason) => `You said yes to taking over “${list}”, but ${reason === 'no-room' ? 'you don’t have room for the pictures in it' : 'you have reached the limit of 20 shared lists'}. Make room, and it becomes yours while the request lasts.`,
  accountDeleteOwned: (/** @type {number} */ n) => n === 1 ? 'The list you share with others will be deleted for everyone on it, unless someone takes it over first. Ask below, and come back once they have said yes.'
    : `The ${n} lists you share with others will be deleted for everyone on them, except those someone takes over first. Ask below, and come back once they have said yes.`,
  accountDeleteJoined: (/** @type {number} */ n) => n === 1 ? 'You will be taken off the list someone else shares with you. Everyone else on it keeps it.'
    : `You will be taken off the ${n} lists other people share with you. Everyone else on them keeps them.`,
  accountDeleteAsk: (/** @type {string} */ who) => `Ask ${who} to take it over`,
  accountDeleteWaiting: (/** @type {string} */ who, /** @type {string} */ until) => `Waiting for ${who} to say yes, until ${until}. Until they do, it is deleted with your account.`,
  accountDeleteAccepted: (/** @type {string} */ who) => `${who} said yes. It passes to them in a moment.`,
  accountDeleteMoreOwned: (/** @type {number} */ handed, /** @type {number} */ offBoard = 0) => {
    const n = handed + offBoard;
    const them = n === 1 ? 'it' : 'them';
    const said = [
      handed ? `${handed === 1 ? 'A shared list was' : `${handed} shared lists were`} handed over to you on another device, so you own ${handed === 1 ? 'it' : 'them'} now.` : '',
      offBoard ? `You own ${offBoard === 1 ? 'a shared list that isn’t' : `${offBoard} shared lists that aren’t`} on your board on this device.` : '',
    ].filter(Boolean).join(' ');
    return `${said} Deleting your account deletes ${them} for everyone on ${them}. Choose Delete account again to go ahead${handed ? `, or ask someone to take ${them} over first` : ''}.`;
  },
  accountDeleteHeld: (/** @type {string} */ list, /** @type {string} */ who) => `${who} said yes to taking over “${list}”, and it passes to them in a moment. Try again then, so that it isn’t deleted with your account.`,
  startOverOwned: (/** @type {number} */ lists, /** @type {number} */ people) => `${lists === 1 ? 'The list you share' : `The ${lists} lists you share`} will be deleted${!people ? '.'
    : ` for everyone on ${lists === 1 ? 'it' : 'them'}: ${people === 1 ? '1 person' : `${people} people`}, who keep no copy.`}`,
  startOverOwnedCategories: (/** @type {number} */ categories, /** @type {number} */ people) => `${categories === 1 ? 'The category you share' : `The ${categories} categories you share`} will be deleted with ${categories === 1 ? 'its' : 'their'} lists${!people ? '.'
    : ` for everyone in ${categories === 1 ? 'it' : 'them'}: ${people === 1 ? '1 person, who keeps no copy' : `${people} people, who keep no copy`}.`}`,
  startOverJoinedCategories: (/** @type {number} */ n) => n === 1 ? 'You will be taken out of the category someone else shares with you.' : `You will be taken out of the ${n} categories other people share with you.`,
  accountDeleteOwnedCategories: (/** @type {string[]} */ names) => names.length === 1 ? `The category “${names[0]}” that you share with others will be deleted for everyone in it, with its lists. A category can’t be handed over.`
    : `The ${names.length} categories you share with others (${names.map(name => `“${name}”`).join(', ')}) will be deleted for everyone in them, with their lists. A category can’t be handed over.`,
  accountDeleteJoinedCategories: (/** @type {number} */ n) => n === 1 ? 'You will be taken out of the category someone else shares with you. Everyone else in it keeps it.'
    : `You will be taken out of the ${n} categories other people share with you. Everyone else in them keeps them.`,
  startOverJoined: (/** @type {number} */ n) => n === 1 ? 'You will be taken off the list someone else shares with you.' : `You will be taken off the ${n} lists other people share with you.`,
  categoryDeleteOwnScope: (/** @type {number} */ lists, /** @type {{ tasks: number, notes: number }} */ items) => `Its ${phrases.listCount(lists)} and ${phrases.itemCount(items)} are deleted with it, and Undo brings them back.`,
  categoryDeleteHandOverScope: (/** @type {string} */ who, /** @type {string} */ category) => `It moves to “${category}”, and ${who}, who has been on it longest, is asked to take it over. It stays yours until they say yes.`,
  categoryDeleteAskNamed: (/** @type {string} */ who) => `Ask ${who} to take it over`,
  categoryDeleteMoveTo: (/** @type {string} */ list) => `Move “${list}” to`,
  categoryDeleteMoveNamed: (/** @type {string} */ category) => `Move to “${category}”`,
  categoryDeleteOnly: (/** @type {string} */ list, /** @type {string} */ category) => `“${list}”, the only list in “${category}”, is shared, so it can’t come back with Undo.`,
  categoryDeleteOnlyMove: (/** @type {string} */ category) => `Moving it to “${category}” changes nothing for the people it is shared with.`,
  categoryDeleteNoRoom: (/** @type {string} */ category) => `“${category}” has no room for more lists. Choose another category.`,
  categoryDeleteFailed: (/** @type {string} */ list, /** @type {string} */ choice) => choice === 'move' ? `Couldn’t move “${list}”.` : choice === 'everyone' ? `Couldn’t delete “${list}” for everyone.`
    : choice === 'hand-over' ? `Couldn’t ask anyone to take over “${list}”. It was moved, and it is still yours.` : `Couldn’t delete “${list}” for you.`,
  deletedCategoryShared: (/** @type {string} */ name) => `“${name}” deleted. Undo brings it back without its shared lists.`,
  listLeaveScope: 'The list goes from your board on all your devices, and nothing of it is kept. Everyone else keeps it. You would need a new invite to get it back.',
  sharedGoneNoRoom: (/** @type {string} */ list) => `You no longer have access to “${list}”. This device has no room to keep a copy of it, so the list stays on this device until it has: free some storage, then open Noticas again.`,
  sharedReplaced: (/** @type {string} */ list) => `Your edit in “${list}” was replaced by a newer one. You can get it back.`,
  sharedClashed: (/** @type {string} */ list) => `You and someone else edited the same text at the same time, in “${list}”.`,
  clashBothLabel: (/** @type {string} */ item) => `Both versions of the details of “${item}”`,
  sharedOverflow: (/** @type {string} */ list, /** @type {number} */ count, /** @type {boolean} */ placed) => placed
    ? `“${list}” is full. ${count === 1 ? 'The item you added is' : `The ${count} items you added are`} in a list of your own next to it.`
    : `“${list}” is full. What you added is in Recovery copies.`,
  sharedViewOnly: (/** @type {string} */ list) => `“${list}” was shared with you to view only, so it can’t be changed. Your own reminders on its items can.`,
  sharedLost: (/** @type {string} */ list) => `Your changes to “${list}” couldn’t be combined with the others’. Your version is in Recovery copies.`,
  movedIntoShared: (/** @type {string} */ list, /** @type {boolean} */ repeat = false) => `Everyone on “${list}” can see it now.${repeat ? ' Its reminder no longer repeats.' : ''}`,
  movedOutOfShared: (/** @type {string} */ list) => `It was removed from “${list}” for everyone on it.`,
  addedToShared: (/** @type {string} */ list) => `Everyone on “${list}” can see it.`,
  sharedEmptied: (/** @type {string} */ list) => `Many items were removed from “${list}”. A copy from before is in Recovery copies.`,
  deleteCompletedScope: (/** @type {number} */ count, /** @type {string} */ list) => `This permanently deletes ${phrases.completedTaskCount(count)} from “${list}”.`,
  deletedCompleted: (/** @type {number} */ count) => `Deleted ${phrases.completedTaskCount(count)}.`,
  deleteAllCompletedScope: (/** @type {number} */ count) => `This permanently deletes ${phrases.completedTaskCount(count)}.`,
  position: (/** @type {string} */ name, /** @type {number} */ index, /** @type {number} */ total) => `${name} moved to position ${index + 1} of ${total}.`,
  listMoved: (/** @type {string} */ list, /** @type {string} */ category) => `“${list}” moved to “${category}”.`,
  editField: (/** @type {string | undefined} */ field, /** @type {string} */ title) => `Edit ${field === 'title' ? 'title' : 'details'}: ${title}`,
  openTask: (/** @type {string} */ title) => `Open task: ${title}`,
  openNote: (/** @type {string} */ name) => `Open note: ${name}`, dragNote: (/** @type {string} */ name) => `Move note: ${name}`,
  checkboxAdded: (/** @type {string} */ name) => `Checkbox added to “${name}”.`, checkboxRemoved: (/** @type {string} */ name) => `Checkbox removed from “${name}”.`,
  checkboxesAdded: (/** @type {number} */ count) => count === 1 ? 'Checkbox added to 1 note.' : `Checkboxes added to ${count} notes.`,
  checkboxesRemoved: (/** @type {number} */ count) => count === 1 ? 'Checkbox removed from 1 task.' : `Checkboxes removed from ${count} tasks.`,
  // Taking the checkbox off a task that has subtasks, which a note can't keep.
  removeCheckboxBody: (/** @type {number} */ subtasks) => `Notes can’t have subtasks, so its ${phrases.subtaskCount(subtasks)} will become ${subtasks === 1 ? 'a separate task' : 'separate tasks'} in this list. You can undo this.`,
  removeCheckboxesBody: (/** @type {number} */ subtasks) => `Notes can’t have subtasks, so ${subtasks === 1 ? '1 subtask will become a separate task' : `${subtasks} subtasks will become separate tasks`} in this list. You can undo this.`,
  nextReminder: (/** @type {string} */ when) => `Next reminder: ${when}.`,
  complete: (/** @type {string} */ title) => `Complete task: ${title}`, reopen: (/** @type {string} */ title) => `Reopen task: ${title}`,
  completeTasks: (/** @type {number} */ count) => count === 1 ? 'Complete 1 task' : `Complete ${count} tasks`,
  reopenTasks: (/** @type {number} */ count) => count === 1 ? 'Reopen 1 task' : `Reopen ${count} tasks`,
  tasksCompleted: (/** @type {number} */ count) => count === 1 ? copy.taskCompleted : `${count} tasks completed.`,
  tasksReopened: (/** @type {number} */ count) => count === 1 ? copy.taskReopened : `${count} tasks reopened.`,
  menu: (/** @type {string} */ name) => `Options for ${name}`, drag: (/** @type {string} */ name) => `Drag ${name} to reorder`,
  dragTask: (/** @type {string} */ title) => `Move task: ${title}`,
  taskGroupPickedUp: (/** @type {number} */ count) => `Task picked up with ${count} child ${count === 1 ? 'task' : 'tasks'}. Use arrows to move. Enter to place. Escape cancels.`,
  taskMoved: (/** @type {string} */ list) => `Task moved to ${list}.`,
  tasksMoved: (/** @type {number} */ count, /** @type {string} */ list, /** @type {number} */ notes = 0, /** @type {number} */ tasks = count) => `${count} ${itemsNoun(notes, tasks)} moved to “${list}”.`,
  tasksMovedToCategory: (/** @type {number} */ count, /** @type {string} */ list, /** @type {string} */ category, /** @type {number} */ notes = 0, /** @type {number} */ tasks = count) => `${count} ${itemsNoun(notes, tasks)} moved to “${list}” in “${category}”.`,
  moveTasksTo: (/** @type {number} */ count, /** @type {number} */ notes = 0, /** @type {number} */ tasks = count) => `Move ${count} ${itemsNoun(notes, tasks)} to…`,
  selectedItems: (/** @type {number} */ count, /** @type {number} */ notes, /** @type {number} */ tasks) => `Options for ${count} selected ${itemsNoun(notes, tasks)}`,
  deleteItems: (/** @type {number} */ count, /** @type {number} */ notes, /** @type {number} */ tasks) => `Delete ${count} ${itemsNoun(notes, tasks)}`,
  itemsDeleted: (/** @type {number} */ count, /** @type {number} */ notes, /** @type {number} */ tasks) => `${count} ${itemsNoun(notes, tasks)} deleted.`,
  itemsRestored: (/** @type {number} */ count) => count === 1 ? 'Restored.' : `${count} restored.`,
  noteMoved: (/** @type {string} */ list) => `Note moved to “${list}”.`,
  noteMovedToCategory: (/** @type {string} */ list, /** @type {string} */ category) => `Note moved to “${list}” in “${category}”.`,
  taskMovedToCategory: (/** @type {string} */ list, /** @type {string} */ category) => `Task moved to “${list}” in “${category}”.`,
  taskAddedToCategory: (/** @type {number} */ count, /** @type {string} */ list, /** @type {string} */ category) => `${count > 1 ? 'Tasks' : 'Task'} added to “${list}” in “${category}”.`,
  noteAddedToCategory: (/** @type {number} */ count, /** @type {string} */ list, /** @type {string} */ category) => `${count > 1 ? 'Notes' : 'Note'} added to “${list}” in “${category}”.`,
  taskPosition: (/** @type {string} */ list, /** @type {number} */ index, /** @type {number} */ total) => `Task moved to ${list}, position ${index + 1} of ${total}.`,
  selected: (/** @type {string} */ name) => `${name} selected.`, created: (/** @type {string} */ name) => `“${name}” created.`, renamed: (/** @type {string} */ name) => `Renamed to “${name}”.`, iconChanged: (/** @type {string} */ name) => `Changed the icon for “${name}”.`, emptyList: (/** @type {string} */ name) => `No tasks or notes in “${name}” yet.`,
};
// Several tasks, several notes, or a mix of the two.
/** @param {number} notes @param {number} tasks */
function itemsNoun(notes, tasks) { return !notes ? 'tasks' : !tasks ? 'notes' : 'items'; }
/** @type {Record<string, string>} */
const htmlEscapes = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
/** @param {unknown} v */
export const escapeHTML = v => String(v).replace(/[&<>"']/g, ch => htmlEscapes[ch]);
// A link's site and path without scheme, leading www., query, or fragment; appends an ellipsis when query/fragment were dropped.
/** @param {URL} parsed */
function linkDisplay(parsed) {
  const host = parsed.hostname.replace(/^www\./i, '');
  let path = parsed.pathname.replace(/\/+$/, '');
  try { path = decodeURI(path); } catch { /* keep it encoded */ }
  const full = host + path;
  return parsed.search || parsed.hash ? `${full}…` : full;
}
const LINK_LABEL_LIMIT = 40;
// A link shows its site and path, not the whole address: the query and fragment are dropped, and a long path is cut.
/** @param {URL} parsed */
export function linkLabel(parsed) {
  const host = parsed.hostname.replace(/^www\./i, '');
  let path = parsed.pathname.replace(/\/+$/, '');
  try { path = decodeURI(path); } catch { /* keep it encoded */ }
  const full = host + path;
  const cut = full.length > LINK_LABEL_LIMIT;
  const label = cut ? full.slice(0, LINK_LABEL_LIMIT - 1).replace(/[/\-_.]+$/, '') : full;
  return cut || parsed.search || parsed.hash ? `${label}…` : label;
}
/** @param {string} url @returns {URL | null} */
function websiteAddress(url) {
  try {
    const parsed = new URL(/^www\./i.test(url) ? `https://${url}` : url);
    return ['http:', 'https:'].includes(parsed.protocol) && parsed.hostname.includes('.') && !parsed.username && !parsed.password ? parsed : null;
  } catch { return null; }
}

// The website addresses in a text: only explicit HTTP(S) and www ones, never HTML or executable protocols. Each is
// where it starts, how long it is as written, and the address it opens, or null when it isn't one after all.
/** @param {string} value */
function* findLinks(value) {
  const pattern = /(?:https?:\/\/|www\.)[^\s<>"]+/gi;
  const trailing = /[.,!?:;'"”’»…*_~`]+$/;
  for (const match of value.matchAll(pattern)) {
    let url = match[0];
    for (;;) {
      const prev = url;
      url = url.replace(trailing, '');
      while (/[)\]}]$/.test(url) && (url.match(/[)\]}]/g)?.length || 0) > (url.match(/[([{]/g)?.length || 0)) url = url.slice(0, -1);
      if (url === prev) break;
    }
    if (url) yield { index: match.index, url, parsed: websiteAddress(url) };
  }
}

// In running text the icon is tied to the address's first character, so a line never breaks between them.
/** @param {URL} parsed @param {string} url @param {string} [className] */
const linkHTML = (parsed, url, className = '') => {
  const label = linkLabel(parsed);
  const [first = ''] = label;
  return `<a${className ? ` class="${className}"` : ''} href="${escapeHTML(parsed.href)}" title="${escapeHTML(url)}" target="_blank" rel="noopener noreferrer" aria-label="${escapeHTML(label)} (opens in ${isAndroid ? 'your browser' : 'a new tab'})">${className ? icon('link') + escapeHTML(label) : `<span class="link-start">${icon('link')}${escapeHTML(first)}</span>${escapeHTML(label.slice(first.length))}`}</a>`;
};

/** @param {string} value */
export function linkify(value) {
  let output = '', cursor = 0;
  for (const { index, url, parsed } of findLinks(value)) {
    output += escapeHTML(value.slice(cursor, index)) + (parsed ? linkHTML(parsed, url) : escapeHTML(url));
    cursor = index + url.length;
  }
  return output + escapeHTML(value.slice(cursor));
}

// Replaces explicit website addresses with a single-line truncating label as plain text (non-clickable), for list-view
// cards where tapping the card opens the item and dedicated link pills open each address.
/** @param {string} value */
export function plainLinkify(value) {
  let output = '', cursor = 0;
  for (const { index, url, parsed } of findLinks(value)) {
    output += escapeHTML(value.slice(cursor, index))
      + (parsed ? `<span class="link-text">${escapeHTML(linkDisplay(parsed))}</span>` : escapeHTML(url));
    cursor = index + url.length;
  }
  return output + escapeHTML(value.slice(cursor));
}

// Just the website's main host without a leading www., for compact link pills.
/** @param {URL} parsed */
export function linkDomain(parsed) {
  return parsed.hostname.replace(/^www\./i, '');
}

const CARD_LINK_PILL_LIMIT = 3;

/** @param {URL} parsed @param {string} url @param {string} [extraClass] */
const linkPillHTML = (parsed, url, extraClass = '') => {
  const domain = linkDomain(parsed);
  const cls = extraClass ? `task-link-pill ${extraClass}` : 'task-link-pill';
  return `<li><a class="${cls}" href="${escapeHTML(parsed.href)}" title="${escapeHTML(url)}" target="_blank" rel="noopener noreferrer" aria-label="${escapeHTML(domain)} (opens in ${isAndroid ? 'your browser' : 'a new tab'})">${icon('link')}<span>${escapeHTML(domain)}</span></a></li>`;
};

// Compact clickable link pills for a task or note card in list view (up to 3 distinct addresses, plus +N when more).
/** @param {...(string | null | undefined)} values */
export function cardLinkPillsHTML(...values) {
  const seen = new Set();
  const links = [];
  for (const value of values) {
    if (!value) continue;
    for (const { url, parsed } of findLinks(value)) {
      if (parsed && !seen.has(parsed.href)) {
        seen.add(parsed.href);
        links.push({ parsed, url });
      }
    }
  }
  if (!links.length) return '';
  const shown = links.slice(0, CARD_LINK_PILL_LIMIT);
  const extra = links.length - shown.length;
  const items = shown.map(({ parsed, url }) => linkPillHTML(parsed, url)).join('');
  const more = extra > 0 ? `<li class="task-link-more" aria-hidden="true">+${extra}</li>` : '';
  return `<ul class="task-links" aria-label="${copy.links}">${items}${more}</ul>`;
}

// The links in an item's texts as compact domain pills, once each, for its full-screen page, where its text is being
// edited and can't open them.
/** @param {...string} values */
export function linkButtonsHTML(...values) {
  const seen = new Set();
  return values.flatMap(value => [...findLinks(value)]).filter(entry => {
    if (!entry.parsed || seen.has(entry.parsed.href)) return false;
    seen.add(entry.parsed.href);
    return true;
  }).map(({ parsed, url }) => linkPillHTML(/** @type {URL} */ (parsed), url, 'item-link')).join('');
}
