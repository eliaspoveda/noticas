# Verification — 4 November 2026

## Result

The local implementation starts and builds. Required category, column, task, completion, sidebar, deletion recovery, reorder, and reload flows passed the checks below. Desktop and narrow mobile layouts were inspected in the connected Chromium-based in-app browser. Remaining verification limitations are listed explicitly; this is a fictional-data local prototype.

## Automated checks

- `npm test`: 13 tests across `tests/model.test.mjs` and `tests/drag.test.mjs`, passing.
- Pure model checks: category lifecycle and selection fallback; category isolation; column rename/delete/reorder; task edit/delete/complete/reopen; undo without reverting later edits; nested deletion recovery across reload; persistence of content/order/preferences; empty workspace not reseeded; malformed/blocked storage; plain-text escaping and safe website URL parsing; invalid blank input rejection.
- Drag controller checks using a minimal DOM contract double: transient previews do not commit; Escape/pointercancel/Tab/window blur restore the original order; movement threshold avoids accidental drag; successful drop commits once; floating representation follows pointer coordinates; edge scrolling; motion calls for normal behavior; **zero animation calls with reduced motion enabled**; focus restoration and listener cleanup.
- JavaScript syntax checks and `npm run build` passed. Built assets matched current source. `npm run preview` served `dist/` on loopback port 4174; the browser loaded Work, its three columns and eight tasks, saved status, and Preferences with no console errors. The preview required the available host execution permission because the sandbox initially denied listening on a second port.
- The dev server returned HTTP 200 at `http://127.0.0.1:4173/`. A sandboxed curl could not reach loopback; the permitted host check succeeded. Browser access worked throughout.

The tests do not establish actual tactile feedback, physical touch behavior, browser paint quality, or screen-reader announcements. Those need separate testing.

## Browser flows checked

| Area | Observed result |
| --- | --- |
| Categories | Created “Weekend lab,” renamed it “Weekend studio,” selected Work/Personal, deleted the populated test category, verified fallback to Personal, and restored it with undo. Work and Personal content remained isolated. |
| Columns | Created/renamed “Small experiments” → “Experiments,” created seven columns, exercised empty-column state, canceled a populated deletion, confirmed its scope, deleted it, and restored its tasks with undo. |
| Tasks | Added title/body, edited both, completed and reopened, deleted through the editor, restored via undo after reload, and confirmed readable completed state in the original column. |
| Plain text and URLs | Literal `<script>…</script>` remained text. HTTP(S)/www anchors preserved URL content and had safe target/rel attributes. Clicking a link did not open the task editor. The in-app browser did not expose a new destination tab; external destination loading is not claimed as tested. |
| Deletion recovery | Category warning showed one column and one task; column warning showed its task count. Cancel preserved data. Task, column, and category undo restored their content. The last 20 deletions persist. |
| Empty workspace | Deleted both remaining example categories, reloaded, and observed zero categories and the first-category empty state. Examples did not return. Undo restored Work and Personal. |
| Sidebar | Desktop collapse survived reload, expansion worked, current category stayed visible. Mobile drawer opened, selected a category, closed on Escape, restored trigger focus, and wrapped forward/backward Tab navigation. |
| Menu reordering | Move right changed Work order, retained focus on the moved column menu, and survived reload. Personal order was unaffected. |
| Pointer reordering | Dragged between columns; observed floating full-column representation, placeholder, neighbor movement, final order and no leftover floating/placeholder elements. Escape during a live pointer drag restored the prior order. |
| Keyboard reordering | Space → arrows → Enter committed and survived reload; Space → arrows → Escape canceled without a saved change. A column moved across all seven positions, including offscreen destinations. Focus returned to its handle. |
| Edge scrolling and motion | During a live pointer drag, 25 sampled frames included a floating column and placeholder. Floating x changed from about 60 px onward; the neighbor changed slots; board scrollLeft advanced from 0 to 56.25 px near the right edge. Drop settled into the reserved slot. This is interaction evidence, not a frame-rate benchmark. |
| Long content | A 154-character title, 1,131-character body including a 440-character URL, a 95-character category name, and a long column name wrapped within their containers. Seven columns produced intentional board overflow without document horizontal overflow. Mobile category headings are limited to three visual lines; full names remain in the heading's accessible text and editor. |
| Keyboard editing | Fields received focus, keyboard save worked through the same form path, changed-editor cancellation presented Keep editing / Discard changes, and focus returned sensibly after deletion and reordering. |
| Haptic setting | Enabling the preference persisted after reload, and it could be disabled. The Vibration API was present; **no physical vibration was tested**. Final preference is off. |
| Error checks | Browser console inspection found no app errors. Storage failures and corrupt payload handling were exercised in adapter tests; browser storage quota/permission failures were not induced. |

## Visual and interaction review

Reviewed desktop at 1440 × 1000 and 1440 × 960; mobile at 390 × 844 and 320 × 640. Checked the editor at 390 × 430 to approximate reduced available height: it scrolled, fields stayed editable, and Save remained reachable. Deliberate horizontal board scrolling is part of the design. No unintended document horizontal clipping or blocking issue was observed at these sizes.

Refinements made after inspection:

- Increased task/secondary text size and darkened low-contrast text and functional controls.
- Checked representative contrast ratios: task body 5.02:1; add-task text 4.78:1; edit icon 5.24:1; input/checkbox boundary 3.40:1; footer text 4.70:1; primary button text 7.46:1. This is a targeted contrast check, not an independent accessibility audit.
- Made edit actions visible without hover and enlarged narrow-screen controls.
- Restored focus after the floating column settles; used stable layout positions for drag thresholds so neighbor animation cannot shift the insertion decision.
- Added keyboard lift/move/drop/cancel behavior as well as the column-menu alternative.
- Animated surviving entities into the space left by deletion and inserted entities on undo, without delaying state updates.
- Kept column accent colors stable across reorder and reload.
- Added a visible unencrypted-prototype note to the main footer, including when the sidebar is closed.
- Limited very long mobile headings and protected unsaved form edits from accidental dismissal.

Evidence: `evidence/desktop.jpg`, `evidence/mobile.jpg`, `evidence/drag.jpg`, `evidence/verification.txt`, and `evidence/drag-samples.json`.

## Limits and remaining verification

- No physical Android or iOS device was available. Touch drag, native on-screen keyboard resize/focus behavior, tactile feel, and device haptics remain unverified. A desktop pointer at a mobile viewport is not a real touch test.
- Browser tooling exposes viewport sizing, but no reduced-motion or forced-colors emulation. Reduced-motion controller behavior passed automated tests; CSS/JS guards and forced-colors rules were reviewed in source. Full browser interaction with those OS preferences still needs testing.
- Only the connected Chromium-based browser was inspected. Safari, Firefox, browser zoom, screen-reader output, and multi-tab conflict UX were not independently tested. No cross-browser or full WCAG conformance claim is made.
- Frame samples verify motion is occurring and order settles; they do not quantify dropped frames or establish performance on low-end hardware.
- External link destination loading was not confirmed through the in-app browser, although valid href/target/rel attributes, literal text handling, and editor separation were checked.
- The haptic API cannot prove hardware support or felt vibration. It is opt-in and failure-tolerant. User activation is required and device settings can suppress vibration. See [MDN’s vibrate() reference](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/vibrate). Current engine support is limited; see the [W3C implementation report](https://w3c.github.io/vibration/reports/implementation.html). Native Android haptic refinement remains later work.
- No known unresolved functional defect was observed in the tested flows. No encryption, cross-device sync, deployment, or Android work was performed.

## Review handover

The example Work and Personal categories are restored in the inspected local browser, with Work selected. Temporary stress-test content was deleted and remains recoverable in undo history. Fresh browsers get only the fictional starter examples. The development and build-preview processes are stopped at handover; use `npm run dev` to run the app again.

Start with the local design/interaction review, then test on real devices. Design and review the encrypted storage/key-management/sync protocol before allowing real notes.

## Requested interface cleanup

After the initial review, removed the workspace footer strip, “Yours to arrange,” the sidebar tagline and demo notice, the logo subtitle, and the visible Categories heading. Storage failure feedback remains in its dedicated alert. The original functional verification above predates this cosmetic cleanup; its footer-specific observations are historical.

The cleanup was rechecked at 1440 × 960 and 390 × 844: all six removed UI selectors were absent, the three columns and eight Work tasks remained present, document width matched the viewport, and no browser console warnings/errors appeared. Desktop, mobile, and drag screenshots were refreshed. Build and both regression test files passed after the cleanup.

## Category tabs — 5 November 2026

The large category introduction and category sidebar have been removed. Categories now appear as top-bar tabs; the earlier heading/sidebar/drawer observations above describe the previous interface.

Checked the updated interface in Chromium at 1440 × 960, 390 × 844, and 320 × 740. Work and Personal switched to their own columns, arrow-key and Home navigation retained focus on the selected tab, and the sidebar was absent. A long test category scrolled into view, stayed selected and visible after reload, and supported creation, rename, deletion, and undo through the new controls. Document width matched the viewport on desktop and both narrow layouts; the category controls remained within the viewport. No browser warnings or errors were reported.

Interaction checks used a separate loopback origin on port 4183 to avoid changing the user's notes. The normal preview on port 4173 was then inspected with the existing Work data. Existing model/storage/drag tests, JavaScript syntax checks, and the static build passed. Browser checks do not verify physical touch, screen-reader output, or OS forced-colors/reduced-motion rendering.

## Direct editing and column counts — 5 November 2026

The dialog-based field editing below is superseded by the inline editing checks in the next section.

Clicking a task title or description opens the existing editor with that field focused. Checked title save, description save with Ctrl+Enter, persistence after reload, keyboard activation, the unsaved-edit discard prompt, and focus returning to the description after cancellation. Column headers have no task-count badge. Moving a task to another column with the keyboard still commits successfully, and clicking a saved link leaves the editor closed. Browser console checks returned no warnings or errors.

Checks ran on the separate loopback origin at port 4185. The existing model/storage/drag test files, JavaScript syntax check, and static build passed. Screenshot: `evidence/direct-editing.png`. Physical touch and screen-reader output were not tested.

## Inline editing — 5 November 2026

Existing titles and descriptions now become textareas in the card, without opening a dialog. Pencil buttons are removed. Task creation still uses its form dialog, and deletion is available through a trash button with Undo.

Verified in the separate browser origin on port 4185:

- Switching from title to description saved the title without interrupting the next click. Ctrl+Enter saved a multiline description, and both changes survived reload.
- Reloading during an active description edit saved the draft through the page-exit handler.
- Keyboard activation and Tab navigation worked. Escape canceled an edit and returned focus to its field control.
- An empty title showed an inline validation message on Ctrl+Enter. Leaving a blank title restored the previous title and explained why.
- Plain HTML-like text remained literal text, with no HTML elements created. Website links retained their URL and safe target/rel attributes.
- Created a note with an empty description, added its description in place, deleted it with the trash button, and restored its updated content with Undo.
- The final view had one inline textarea, zero open dialogs, zero pencil actions on notes, and zero column-count badges. No browser warnings or errors appeared in the checked flows.

All three existing model/storage/column-drag/task-drag test files, the JavaScript syntax check, the static build, and diff whitespace checks passed. Screenshot: `evidence/inline-editing.png`. Physical touch, screen-reader output, and other browser engines were not tested.

## Note drag and drop — 5 November 2026

Added note reordering within a column and insertion into any column in the selected category, including empty columns. Moves preserve title, body, completion, identity and other categories; ordering is saved through the existing storage adapter. Pointer previews and keyboard previews remain transient until drop. Escape, Tab (keyboard), pointer cancellation, window blur and releases outside the board restore the source position. The board scrolls on both axes near its edges.

Browser checks used the separate test origin `http://127.0.0.1:4183/`. A note was dragged within its column and into another column; reload preserved the destination and position. Keyboard moves reached a fourth empty column, cancellation returned the note to its source, and a committed move hid the destination's empty state. Clicking the moved description opened the editor with the correct destination breadcrumb and focused description field. The sample note was restored to its original position and the temporary empty column was deleted. No browser warnings or errors were observed.

The drag handle is hidden at rest, shown on note hover or keyboard-visible focus, and remains available on devices with a coarse pointer and no hover. Mouse dragging also works on the title/description edit surfaces while simple clicks retain editing. Checkboxes, separate edit buttons and links are excluded as drag origins. Real touch devices and OS-level media preference rendering remain unverified.

`npm test`, all 21 individual checks with `node --test --test-isolation=none --test-reporter=spec tests/*.test.mjs`, JavaScript syntax checks, `git diff --check`, and the static build passed. New checks cover same-column and cross-column moves, empty and invalid destinations, reload persistence, cancellation, pointer thresholds, excluded controls, touch-handle initiation, scrolling and reduced-motion behavior.

## Column title dragging — 5 November 2026

Removed the separate grip beside each column title. Pressing and dragging the title button or surrounding header space now reorders the column; the options button is excluded. The title remains keyboard focusable with Space/Enter, Left/Right and Escape controls.

On the separate test origin, a column was dragged from its title into the second position and retained that order after reload. The options button still opened Rename/Delete, and keyboard movement returned the column to its original position. DOM inspection confirmed all three column headers had a title drag target and no separate grip. The latest inline description editor also opened correctly after moving a note between columns; its textarea remained editable. All 22 regression checks and the static build passed.

## Inline task creation — 5 November 2026

Add task now immediately creates a card in that column and opens its title editor. “Untitled task” is selected and focused so typing replaces it. This supersedes the task-creation dialog described in the earlier checks. Leaving the title unchanged or canceling its edit retains the new card with that default title.

Checked in Chromium on the separate loopback origin at port 4187:

- Pointer activation added exactly one card, opened zero dialogs, and focused its title textarea with selection spanning the entire default title.
- Typing immediately replaced the selected title. Clicking its description saved the title and opened the inline description editor. Ctrl+Enter saved the description; both fields survived reload.
- Keyboard activation of Add task in another column created the card in that column and selected its title. Escape canceled a typed title and restored “Untitled task” with focus on its title control.
- No browser warnings or errors appeared in the checked flows.

`npm test` passed all three test files; the static build, JavaScript syntax check, and diff whitespace check passed. Screenshot: `evidence/inline-task-creation.png`. Real touch/phone keyboard behavior and other browser engines remain unverified. The temporary test server was stopped after verification.

## Dark Tasks reference — 5 November 2026

Restyled the local app from the two supplied Tasks screenshots. The canvas is `#1b1b1b`, the list panels are `#131314`, menus use `#36373a`, and actions/links use `#a8c7fa`. Columns now contain unboxed task rows, circular completion controls, larger regular-weight headings, and Add a task immediately below the title. Category tabs remain in the top bar. Dialogs, feedback, drag placeholders, favicon and focus states follow the dark palette. Existing stored content and identifiers are unchanged.

The user story is: select a category, create/edit/complete/reorder tasks and columns, then reload to recover the saved browser-local state. No API, backend, environment credentials or remote service is involved. Browser interactions used the separate loopback origin `http://127.0.0.1:4189/`, so the normal `4173` workspace was not edited.

Verified in the browser:

- Desktop at 1440 × 960, and compact layouts at 390 × 844 and 320 × 740. Document width matched the viewport and category controls remained inside it. The board scrolls horizontally.
- Add a task created an immediate inline title editor. Title and multiline description edits saved; website links retained `_blank` and `noopener noreferrer`.
- Completion, cross-column keyboard movement, pointer insertion at the first position, and reload preserved task content, completion and destination.
- Task deletion and Undo restored the moved task, including its edited content, after reload. The existing task-deletion model action is reachable through a trash control on hover/focus, with a touch-device fallback. Its accessible label follows title edits.
- Category creation, Arrow/Home switching, column creation/rename/deletion/Undo, and populated-category deletion confirmation worked. Pointer and keyboard column reordering worked; a subsequent reload retained the final order.
- Tab navigation revealed the empty-description control; Enter opened its editor and Escape canceled. The Preferences dialog remained usable in the 320px layout.
- Menus used the reference grey surface and remained keyboard accessible. No browser warnings/errors were recorded in the checked flows.

`npm test`, all 22 individual regression checks, the static build, JavaScript syntax checks and diff whitespace checks passed. Reduced-motion and forced-colors fallbacks remain in the stylesheet; controller regressions cover reduced motion. Actual OS media rendering, physical touch/haptics, screen-reader output and other browser engines were not tested. The temporary browser viewport override was reset and the verification server stopped.

Evidence: `evidence/dark-tasks-desktop.png`, `evidence/dark-tasks-mobile.png`, and `evidence/dark-tasks-menu.png`.
