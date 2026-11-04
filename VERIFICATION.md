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
