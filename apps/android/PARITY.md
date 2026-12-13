# Android native UI: parity with the old WebView app

The native Java UI replaced the WebView, which ran the web board (`packages/board/src`) in its phone layout. This list
tracks where the native app still differs from that, found by comparing the two code bases and screens side by side.
W = `packages/board/src`, N = `apps/android/app/src/main/java/com/grupico/noticas`. [x] done, [~] partly, [ ] open.

## P0: bugs and lost data
- [x] Editor fields: MULTI_LINE input gave a newline key, so Done/Next never fire (new-task title saves, note title →
      text, "Add subtask" on a saved task can't add). No title/details length limits (N TaskAndNoteScreens borderlessInput).
- [x] Tap outside the new-task sheet discarded the draft silently; web asks "Discard current task?".
- [x] Repeat reminders: native wrote `days`, core reads `weekdays`; no `repeat.start`, no "Ends: On date"
      (N ReminderPickerDialog:624, W reminder-picker.js:94-111, 370-397).
- [x] Full-screen dialogs (settings, search, new list, manager, task page) drew under the status and navigation bars.
- [x] Board ignored the list's sort order (By name / By reminder) and Completed's most-recent-first order
      (W core/model.js sortedTaskGroups; N BoardAdapter:362).
- [x] Import from Google Tasks: not a bug; the native import detects Takeout files (crates/noticas-android import_backup_impl).
- [x] Wrong wording that says the opposite of what happens: sign-out ("discard unsynced changes"), Delete completed
      ("move to Recently deleted").
- [x] Notification permission asked at launch; web asks when the first reminder is set.

## P1: missing motion and feedback
- [x] Sound effects (Sounds.java mirrors sounds.js) and the first-run "Play sound effects?" notice; off by default.
- [x] Sounds wired: addOpen (+ button), completedOpen/Close, searchOpen/Close, bladeOpen/Close (settings,
      category manager), switchOn/Off, choose, themeReveal, shareInvite, undo.
- [x] Ticking a task: check-pop 380ms, tick draws at 34ms (200ms), square ripple 400ms, 3 sparks 360ms, row glow 540ms,
      hold 600ms, collapse 260ms into Completed; subtask cascade; reopen check-return 340ms (W styles.css:1912-1966,
      app.js:4006-4200).
- [x] Cleared list celebration: light band 480ms, edge glow 700ms at 244ms (W .list-cleared).
- [x] Themed toasts with Undo (6s undo / 3s timed, rise-in 260ms, above the + button) for task/note/list/category
      delete, delete completed, move, kind change, image and reminder removal. Native has system Toasts only.
- [x] New task highlighted after saving (task-added: 22% accent glow 1400ms, box pop 1.12).
- [x] New-task sheet: slides down 200ms cubic(.3,0,1,1), swipe-down with the dim following, and rides the keyboard
      (keyboard-sheet.js): a full-height window, the sheet waits below the screen and follows the IME inset frame by
      frame, 400ms fallback, Back hiding the keyboard closes it. The board behind keeps its size while the sheet is
      open, as the old app's overlay did (it used to jump up under the dim). Checked with a full docked keyboard.
- [x] Card-to-page morph for saved tasks/notes (card-page-motion.js, 340ms cubic(.3,0,.1,1)): the page grows out of
      its card and shrinks back into it on Back, its checkbox, title and text each travelling and scaling between their
      place on the card and on the page (a note with pictures keeps its text in the face).
- [x] List picker and category manager slide up from the bottom (200ms/260ms --ease).
- [x] Drag and drop: done: ghost 1.04 + 2px accent outline, rows move 160ms, pickup/slot haptics, subtask handles on
      the task page, a parent carries its subtasks drawn under it, sideways indent (40px) / outdent (20px) with the
      row snapping to the subtask indent, and the web's nesting rule (dropped inside a group it joins it; a parent stays
      top level and goes past another's subtasks), the nesting arrow (muted, fading in at the parent's check column), a 350ms hold to pick up whatever the phone's long-press
      delay, the slot it will land in kept in the card's surface (.task-drop-placeholder). A completed task dragged up
      out of Completed is reopened where it is let go (a completed parent with subtasks stays put). A task dragged past its list's Completed header
      (step haptic) is completed where it is let go. A card let go over another list's tab (lit with the hover
      highlight) goes to the top of that list. Held there 500ms the list opens, held over another category 500ms that
      category opens, and held within 65px of the board's side the next list turns into view (again every 650ms while
      held): the card then floats on above the board, the list under it opens an empty slot where it will land, and it
      lands there at the top level (onListOpen, onCategoryOpen, frame's paging). Let go over a category it never
      opened, or cancelled, it stays where it was. List tabs are draggable: a 350ms hold lifts a tab, the others make way in 190ms, and a hold that
      never moves opens Reorder lists (drag.js onTabHold). After any list reorder the open list stays open (it used to
      jump to whichever list took its place), and a page given another list redraws (an off-screen page kept showing
      the old list's rows).
- [x] Tapping a list tab glides straight to it (190-310ms); native passed every list.
- [x] Swipe between lists: 30% or 0.3px/ms fling, one list at most; step haptic on landing.
- [x] Completed section opens 300ms cubic(.2,0,0,1) / closes 240ms, triangle rotates, "Show more" after 100.
- [x] Category bar pulse and pressed --hover on the other tabs: highlight .6→1.08→1 with fade, icon 1→1.16→1 (340ms); pressed --hover on other tabs.
- [x] Banners: the sound question; the share invite floats 8px under the list tabs as the web's #share-invite
      (panel colour, 2px accent ring, slides down 12px, pulses twice with the shareInvite chime 260ms in), says who
      shared what and how many more wait, Accept asks "Add to category" when there is more than one, Decline, Take
      over / No thanks for a handover; the answer then shows for 6s with Show. The recovery code reminder comes a week
      after sign-up while the server has no code, opens Recovery code, and stays dismissed. What's new never shows while
      the web changelog is empty, and the web shows no notification prompt on Android.
- [x] Popover menus: --ease interpolator, pivot at anchor edge, 105ms ease-in exit. Dialogs: dialog-in 200ms.
- [x] Settings page push/pop 260ms cubic(.2,.75,.25,1) both ways with outgoing page; panel slides in from right 260ms,
      out 200ms. Theme change: growing square reveal 1200ms.
- [x] Search: fade in 150ms, field opens 120ms, recents fade in.
- [x] Pressed states: icon buttons --hover square, + button --primary-fill-pressed.

## P2: different flows and layout
- [x] Rename list inline at the top of the list, not a dialog (Enter or a tap elsewhere keeps it, Back cancels). While it is typed in, the category bar goes and Add task fades out, as the web does for any field on the board.
- [x] Delete list/category: empty ones at once; "Delete list “X”?" / "This will remove the list and N tasks inside it.
      You can undo this deletion."; filled red Delete; compact dialog paddings 16/16/12, 3/16/16, actions 12/16 with
      a 1px --panel-line top border.
- [x] Manage categories: title, separators, 13px names, muted icons, trash always, drag from handle, refresh in place
      (native closes and reopens the dialog), New category button with plus icon, floats only on overflow.
- [x] New/Edit category dialog: above the keyboard, auto-fill icon grid 40px/4px gap/20px icons, "Save changes",
      discard prompt, no "Share category…" in it. The manager now redraws when the core has answered, not after 140ms.
- [x] New list page: 17px/500 header, no placeholder, auto-width kind options, Create disabled until a name, discard
      wording "Discard these changes?", arrival animation.
- [x] Search: placeholder "Search", "Nothing matches.", no hint/heading/clock icons, flat result rows with separators,
      Enter opens first result, save query on close only with matches, keep 10 case-insensitively.
- [x] Settings root: no section headers (1px lines), profile row (avatar muted, name-or-email 15px), Appearance value
      theme name + swatches on the right, no category count, rows 56px/15px with pressed highlight, body padding
      8/20/24, sub-page header back chevron only, 17px/500, no divider, no close X.
- [x] Date & time: label left, small Mon/Sun and 12h/24h pickers right.
- [x] Appearance: show only the theme set(s) in use, sun/moon headings, card preview as the web, theme names
      ("Rose Pine", "Catppuccin").
- [x] About: list (Version, New version, Made by Grupico, Price Free, License, Source code); root row "About".
- [x] Recently deleted wording, kind labels, newest first, blocked restore.
- [x] Data & backups layout and wording; last export line; storage section (1 MB, as the web). Recovery copies row not added (native keeps no recovery copies yet).
- [x] Signed-out landing (checked against main's Android board on a local test backend): the web's 21.4px page
      padding, brand block (72px mark, 20px, 39.6px title, 12px, one-line 23.8px tagline) centred above the buttons,
      and the footer "© year Grupico · Appearance · About" (16px apart, text buttons 6px padded). Appearance and About
      open as the web's bordered dialogs over the landing (12px from the edges, 2px accent ring, 44% backdrop that
      closes on a tap, About 350px wide), not a full-screen settings page.
- [x] Account (seen on the emulator against a local Supabase stack): the web's rows (Name, Email, Change password,
      Recovery code, Sign out, Delete account) open its pages: name; email change with a code to each address; change
      password with Forgot password? → reset code → recovery code; recovery code create, "I saved" check and saved
      card; delete with password and "Export a backup first". Sign-up, sign-in, email codes (resumed for 10 minutes
      after leaving the app), forgot password and the recovery screens as the web's, password fields masked, new
      passwords 15 characters with the live hint. Text is drawn with the WebView's unrounded glyph widths, so lines
      wrap where the old app's did.
- [x] Sharing: Share list as the web's compact page (people with On the list / Invited / Not on Noticas yet and
      Remove, the email field, "Invite sent." with the person's row lit, Delete for everyone… / Done / Invite wrapping
      as in a 350px dialog), no role picker and no "Stop sharing (keep for me)"; the recipient's page says who shared it.
      Delete list… asks "Delete for me" for a list shared with you, and its owner who to ask to take it over, the
      request that waits, or Delete for everyone. Share category uses the same page (the web's phone layout opens it
      only from the keyboard's category menu, so neither app shows it on a phone). Discard, delete-forever and Sign out
      ask with the web's .discard-confirmation (red words, no fill).
- [x] Task/note page: description one 44px line that grows, title on 28.6px lines with no cap, 38px text
      indent, list name 600 and a note's place muted, long reminder format, date-only overdue at 09:00, repeat summary
      with weekdays, bullets on the soft keyboard ("- " → "• ", Enter continues or ends, Backspace takes the bullet),
      subtask drag handles, reminder picker Back to the date view, the sheet's compact 36px Save and 4/12/16/20 footer.
      Links (16px apart) and image tiles (8px gap)
      wrap as on the web. The task page and sheet fade their cut-off bottom over
      32px. "Add subtask" on a saved task saves what's typed when it loses focus or the page closes, and a
      second Add subtask grows in under it once it has text (task-screen.js showDraftAdd).
- [x] Board: description clamp 6 lines, reminder chip opens the picker, image opens the viewer, single image
      keeps its shape, subtask indent only under its parent; the empty-list hint is centred on phones as on the web; an
      empty category shows the dashed "+ Add list" slot; notes share the list's height as note-clamp.js does; untitled
      note text at 13px in ink; the tab strip's 48px tabs, gap under the title, 12px right inset and edge fade.
- [x] Editing a picture (image-editor.js): Edit in the viewer opens ImageEditor (rotate left, crop with corner
      handles, draw in six colours, Undo, Save); the edited copy is kept as a new image (nativeStoreImage) and takes
      the old one's place with task.images, and the board redraws a card whose pictures changed by ID.
- [x] Haptics: confirm only on complete; step (SEGMENT_TICK) on list landing and category change; pickup and slot
      in drags, as the WebView bridge mapped them.
- [x] Back button order (W app.js:7239-7256): with nothing open, Back sends the app to the background (moveTaskToBack)
      as the WebView app did, instead of closing it; a list's rename takes Back first; pages, dialogs, menus, the
      reminder picker, search and the category editor's dirty check each handle their own Back. Back during a task
      drag, a list tab's drag or a category's drag in the manager cancels it, everything staying where it was
      (noticasBack). On the auth screens: Forgot password → Sign in → landing, Create account → landing.

## Also fixed on the way
- Actions the Rust core rejected, so the change silently did nothing: `haptics.set` (now `haptics`), `list.sort` with
  `order` (now `sortOrder`), `category.icon` (now `category.rename` with `icon`), `trash.restore` / `trash.forget` /
  `trash.empty` (now `undo` / `trash.purge`), `task.clearCompleted` (now `list.delete-completed`), Data & backups'
  Delete completed (now one `workspace.delete-completed`). The core gained `list.restore-completed` for its Undo.
- Recently deleted read fields that trash entries don't have, so every row was "(untitled)" and Restore did nothing.
- Date-only reminders turn overdue at 09:00 as on the web, not at midnight; the task page shows the long date
  ("Fri, 18 Dec") and the repeat summary names its weekdays.
- Completed shows "Show more" past 100 instead of cutting the list off.
- Search read fields the core doesn't send, so excerpts never showed and note results opened as tasks.

- Deleting a shared list for everyone (or a shared category) pushed every other shared list empty: the workspace
  upload strips shared lists' tasks from the store, and the snapshot of local edits was taken after it. Now taken
  before (crates/noticas-android sharing.rs, sync_and_return_board_from).
- A change from the core while a row cross-faded could crash the board (RecyclerView "Tmp detached view"); rows now
  redraw in place, as the web's do.

- Any sync that changed something about shared lists (one gone, a handover, a new key) uploaded the workspace again
  and left every shared list without its tasks on the device; the next sync read that as everything deleted and
  saved the lists empty for everyone. The device's copy now keeps shared lists' tasks and deleted items through the
  workspace row (lib.rs, carry_shared_contents, with a test).
- Sign-out with unsynced changes keeps them on the device, as on the web, and they sync at the next sign-in with the
  same account; the warning uses the web's words.
- Delete account lists the shared lists and categories, says what happens to each, and asks who takes each owned
  list over (Ask / Waiting until… / said yes / nobody), as the web's page does.
- After accepting an invite, someone with no name is asked once for one, as on the web.
- A shared list whose record is gone (handed over, deleted by its owner, removed from it) leaves the board with the
  web's message; before, it stayed as an empty list.
- Delete list's Who to ask uses the web's radio, row height and rule.

- Recovery copies: a list of your own that goes from the board (taken over, or deleted or taken back elsewhere)
  while this device had unsent changes to it is kept as a recovery copy. The notice says so and its Show opens
  Recovery copies (in Data & backups while there are some), with Add to my lists, Download and Remove, as on the web.
- A single hardware Enter on the new task page saved the task twice.
- Sync conflicts are asked about as on the web. When this device's unsent workspace and the cloud's both changed,
  the device merges what it can; what it can't shows the web's banner (Edits from another device need review, or
  The cloud has an older copy of your workspace) with Review changes. The dialog offers a choice per change with a
  combined version for details, or, with no common base, Use this device / Use cloud workspace with the
  differences listed and Export device copy / Export cloud copy. The version not kept is saved in Recovery copies.
- Recovery copies also hold Device and Cloud copies, with Restore (Restore recovery copy? and the web's warning) in
  place of Add to my lists, and the web's help text for each mix.
- Shared lists: a clash with someone else's edit gives the web's notice with Review (Yours / Theirs / Keep both),
  an edit of yours that a newer one replaced gives its notice with Show (Recently deleted), a list that is full
  puts what you added in a list of your own beside it, a change that can't be merged and one that removes more than
  the trash holds keep a recovery copy, each with the web's words.
- While in view, the app looks for other devices' changes every 20 s, as the web does; before, only on opening.
- Recently deleted shows deletions made in shared lists after a sync, as on the web. Before, the phone dropped them,
  and its next upload of that list removed them from the list's Recently deleted for everyone.

## Matches by being absent, as on the web
- Share category: main's web in Android mode opens it only from a category's right-click or keyboard menu on the
  sidebar's tabs, which the phone layout doesn't draw, and hides the board's Shared category button; the native app
  has no entry either. A category shared with you arrives and is accepted as on the web.
- Toasts show on the board; ones raised inside a full-screen page (task page, category manager) show once it closes.
