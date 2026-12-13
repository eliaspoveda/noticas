# Android native UI: parity with the old WebView app

The native Java UI replaced the WebView, which ran the web board (`packages/board/src`) in its phone layout. This list
tracks where the native app still differs from that, found by comparing the two code bases and screens side by side.
W = `packages/board/src`, N = `apps/android/app/src/main/java/com/grupico/noticas`. [x] done, [ ] open.

## P0: bugs and lost data
- [ ] Editor fields: MULTI_LINE input gives a newline key, so Done/Next never fire (new-task title saves, note title →
      text, "Add subtask" on a saved task can't add). No title/details length limits (N TaskAndNoteScreens borderlessInput).
- [ ] Tap outside the new-task sheet discards the draft silently; web asks "Discard current task?".
- [ ] Repeat reminders: native writes `days`, core reads `weekdays`; no `repeat.start`, no "Ends: On date"
      (N ReminderPickerDialog:624, W reminder-picker.js:94-111, 370-397).
- [x] Full-screen dialogs (settings, search, new list, manager, task page) drew under the status and navigation bars.
- [ ] Board ignores the list's sort order (By name / By reminder) and Completed's most-recent-first order
      (W core/model.js sortedTaskGroups; N BoardAdapter:362).
- [ ] Import from Google Tasks calls the backup restore (N SettingsAndScreens:1109).
- [ ] Wrong wording that says the opposite of what happens: sign-out ("discard unsynced changes"), Delete completed
      ("move to Recently deleted").
- [ ] Notification permission asked at launch; web asks when the first reminder is set.

## P1: missing motion and feedback
- [x] Sound effects (Sounds.java mirrors sounds.js) and the first-run "Play sound effects?" notice; off by default.
- [ ] Sounds not wired yet: addOpen (+ button), completedOpen/Close, searchOpen/Close, bladeOpen/Close (settings,
      category manager), switchOn/Off, choose, themeReveal, shareInvite, undo.
- [ ] Ticking a task: check-pop 380ms, tick draws at 34ms (200ms), square ripple 400ms, 3 sparks 360ms, row glow 540ms,
      hold 600ms, collapse 260ms into Completed; subtask cascade; reopen check-return 340ms (W styles.css:1912-1966,
      app.js:4006-4200).
- [ ] Cleared list celebration: light band 480ms, edge glow 700ms at 244ms (W .list-cleared).
- [ ] Themed toasts with Undo (6s undo / 3s timed, rise-in 260ms, above the + button) for task/note/list/category
      delete, delete completed, move, kind change, image and reminder removal. Native has system Toasts only.
- [ ] New task highlighted after saving (task-added: 22% accent glow 1400ms, box pop 1.12).
- [ ] New-task sheet: slides up with the keyboard (keyboard-sheet.js), slides down 200ms cubic(.3,0,1,1); backdrop fade;
      swipe down to dismiss (sheet-swipe.js: 10px start, close past 30% or 0.4px/ms); Back with keyboard open closes.
- [ ] Card-to-page morph for saved tasks/notes (card-page-motion.js, 340ms cubic(.3,0,.1,1)).
- [ ] List picker and category manager slide up from the bottom (200ms/260ms --ease).
- [ ] Drag and drop: 350ms hold, ghost 1.04 + 2px accent outline, placeholder gap, rows move 160ms, parent carries
      subtasks, sideways indent/outdent, drop into/out of Completed, hold over a tab/category 500ms to open it, edge
      paging 650ms; haptics pickup/slot/confirm. List tabs draggable (tabs shift 190ms).
- [ ] Tapping a list tab glides straight to it (190-310ms) with the indicator morphing; native passes every list.
- [ ] Swipe between lists: 30% or 0.3px/ms fling; native needs ~50%. Step haptic on landing.
- [ ] Completed section opens 300ms cubic(.2,0,0,1) / closes 240ms, triangle rotates, "Show more" after 100.
- [ ] Category bar pulse: highlight .6→1.08→1 with fade, icon 1→1.16→1 (340ms); pressed --hover on other tabs.
- [ ] Banners: share invite at the top under the tabs with Accept/Decline, pulse + chime; recovery reminder,
      What's new, notification prompt, storage warning, sync/update notices.
- [ ] Popover menus: --ease interpolator, pivot at anchor edge, 105ms ease-in exit. Dialogs: dialog-in 200ms.
- [ ] Settings page push/pop 260ms cubic(.2,.75,.25,1) both ways with outgoing page; panel slides in from right 260ms,
      out 200ms. Theme change: growing square reveal 1200ms.
- [ ] Search: fade in 150ms, field opens 120ms, recents fade in.
- [ ] Pressed states: icon buttons --hover square, + button --primary-fill-pressed.

## P2: different flows and layout
- [ ] Rename list inline at the top of the list, not a dialog.
- [ ] Delete list/category: empty ones at once; "Delete list “X”?" / "This will remove the list and N tasks inside it.
      You can undo this deletion."; filled red Delete; compact dialog paddings 16/16/12, 3/16/16, actions 12/16 with
      a 1px --panel-line top border.
- [ ] Manage categories: title, separators, 13px names, muted icons, trash always, drag from handle, refresh in place
      (native closes and reopens the dialog), New category button with plus icon, floats only on overflow.
- [ ] New/Edit category dialog: above the keyboard, auto-fill icon grid 40px/4px gap/20px icons, "Save changes",
      discard prompt, no "Share category…" in it.
- [ ] New list page: 17px/500 header, no placeholder, auto-width kind options, Create disabled until a name, discard
      wording "Discard these changes?", arrival animation.
- [ ] Search: placeholder "Search", "Nothing matches.", no hint/heading/clock icons, flat result rows with separators,
      Enter opens first result, save query on close only with matches, keep 10 case-insensitively.
- [ ] Settings root: no section headers (1px lines), profile row (avatar muted, name-or-email 15px), Appearance value
      theme name + swatches on the right, no category count, rows 56px/15px with pressed highlight, body padding
      8/20/24, sub-page header back chevron only, 17px/500, no divider, no close X.
- [ ] Date & time: label left, small Mon/Sun and 12h/24h pickers right.
- [ ] Appearance: show only the theme set(s) in use, sun/moon headings, card preview as the web, theme names
      ("Rose Pine", "Catppuccin").
- [ ] About: list (Version, New version, Made by Grupico, Price Free, License, Source code); root row "About".
- [ ] Recently deleted wording, kind labels, newest first, blocked restore.
- [ ] Data & backups layout and wording; recovery copies; last export line; storage section.
- [ ] Account: rows that open pages (Name, Email change, Change password, Recovery code), sign-out dialog text,
      delete account page with password; password minimum 15 with live hint and confirm field; sign-up email code;
      Forgot password flow; recovery code create/confirm-saved flow.
- [ ] Sharing: invite banner, compact share dialog wording, no role picker / "Stop sharing (keep for me)".
- [ ] Task/note page: description single 44px line that grows, title no line cap, text indent 38px, list name 600,
      note place muted, Save 36px/20px padding, footer 4/12/16/20, Add image 48px, bottom fade, links wrap,
      image tiles wrap (88px), long reminder format ("Fri, 18 Dec"), date-only overdue at 09:00, repeat summary with
      weekdays, reminder picker Back returns to the date view, bullets ("- " → "• "), subtask reorder handles,
      "Add subtask" draft line.
- [ ] Board: description clamp 6 lines; notes clamp per note-clamp.js; untitled note text 13px; tap reminder chip opens
      picker, tap image opens viewer; single image keeps its shape; empty category dashed "+ Add list"; empty list
      hint left-aligned 13px; subtask indent only under its parent; tab strip edge fade and 4px top margin.
- [ ] Haptics: confirm only on complete; step (SEGMENT_TICK) on list landing.
- [ ] Back button order (W app.js:7239-7256): cancel drag, dialog dirty check, sign-in → landing.
