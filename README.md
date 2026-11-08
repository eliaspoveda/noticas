# Noticas

A working local web prototype for plain-text tasks and ideas, organized into categories and columns. Built from the brief at `/tmp/notes-app-prompt-en.txt`.

The interface follows the supplied dark Tasks reference: charcoal canvas, rounded near-black lists, circular checkboxes, pale blue actions, and grey menus. Categories remain in the top bar. Each column has a blue **+** to add a task, immediately left of its vertical three-dot menu. Tasks without descriptions show only their title, with no empty description field on hover, keyboard focus, or touch devices.

**Use fictional information only.** This version stores unencrypted data in this browser. It has no account, backend, encryption, synchronization, deployment, or Android application.

## Run locally

Requires Node.js 20 or newer. There are no packages to install and no external runtime dependencies.

```bash
cd /home/elias/Work/noticas
npm run dev
```

Open **http://127.0.0.1:4173/**. Stop the server with `Ctrl+C`. The server binds only to `127.0.0.1`; it is not exposed to your network. Reload the browser after source edits.

```bash
npm test         # Model, storage, URL handling, and drag controller regression tests
npm run build   # Produce the static app in dist/
npm run preview # Serve dist/ on the same local address; stop dev first
```

If that port is occupied, use `PORT=4174 npm run dev`. Each hostname/port is a separate browser storage origin; use the same address to retain the same notes.

## Using the app

- Select a category tab in the top bar. Each category has its own columns and tasks. Use the **…** menu at the right end of the top bar for **New category**, **Edit categories**, **Preferences**, and **Undo last deletion** when available. The menu remains available when there are no categories.
- Open **Edit categories** to rename or delete any category, or drag a category by its handle to reorder the tabs. With the keyboard, focus the handle and press Space or Enter, then use Up / Down to move it. Press Enter to place it or Escape to cancel. Changes save as you go.
- Right-click any category tab for **Rename** and **Delete category**. You can also open that menu by focusing the tab and pressing Shift+F10 or the Menu key.
- Use Left / Right arrow keys, Home, or End while focused on a category tab to switch categories. On narrow screens, the tabs scroll horizontally; the category controls remain visible.
- Drag a category tab to reorder it. On touch, hold the tab before moving it. With the keyboard, press Shift+Space on a tab, move it with Left / Right, then press Enter to save or Escape to cancel.
- Use **Add column**, then the blue **+** beside the column's vertical three-dot menu to start a task. A draft row appears at the top of the column with **Untitled task** focused and selected, ready to replace by typing. The task is saved only after you enter a title and click away or press `Ctrl+Enter` / `Cmd+Enter`. Leaving the title unchanged or blank discards the draft; `Escape` also discards a new draft. Tasks have a required title and optional notes. Click a saved task's title or existing description to type directly in the row. Empty descriptions have no field. Click away or press `Ctrl+Enter` / `Cmd+Enter` to save; `Escape` cancels that field's edit. Checking a task moves it to **Completed** at the bottom of its column. Expand that section and uncheck the task to return it to the active list.
- Explicit `https://`, `http://`, and `www.` website URLs become clickable after saving. Text is escaped, not interpreted as HTML. Links request a separate tab and use `noopener noreferrer`.
- Press and drag anywhere in a column's title area. The whole column follows the pointer, the reserved position is outlined, and adjacent columns move aside. Holding near the board edge scrolls it. Release to place; `Escape` cancels. The title has no separate drag icon.
- For keyboard reordering, focus a column title and press `Space` or `Enter`, use `Left` / `Right`, then `Enter` to place. `Escape` or `Tab` cancels. Feedback announces the new position. The column menu contains **Rename** and **Delete column**.
- Populated category/column deletions show the affected scope before confirmation. **Undo** appears in a persistent notification and the top bar’s **…** menu; the last 20 deletions can be recovered even after reloading. Undo restores the deleted entity without discarding subsequent edits.
- `Ctrl+Enter` / `Cmd+Enter` also saves category/column creation and rename dialogs. Canceling a changed dialog asks whether to discard edits. Menus support arrow keys, Home, End, and Escape. Dialogs contain keyboard focus.
- **Preferences** contains an opt-in haptic feedback toggle. Haptics are optional and never the only feedback. Motion follows the operating system's reduced-motion setting.

## Storage and boundaries

State lives under `still.local.v1` in localStorage: categories, names, columns and their order, task titles/bodies/completion, selection, haptic preference, and the last 20 deleted entities. The legacy sidebar preference remains in the stored format for compatibility and no longer changes the layout. Examples are seeded only if no saved state exists. An intentionally empty workspace stays empty.

The application makes no upload, analytics, remote font, or service requests. Following a website link is ordinary browser navigation to that website. Clearing site data deletes the local workspace, including undo history. Browser storage is **not an encrypted vault** and this prototype is unsuitable for sensitive notes.

Storage write failures show a persistent warning and a retry control; the UI never reports them as saved. Invalid or unreadable saved data is left untouched, and the current session becomes temporary. Changes from another tab similarly suspend writes until reload, avoiding silent overwrites. Multi-tab merging is outside this prototype.

## Structure

| File | Responsibility |
| --- | --- |
| `src/model.js` | Pure category/column/task transitions, validation, fictional examples, scoped deletion recovery |
| `src/storage.js` | Versioned localStorage adapter and explicit failure results |
| `src/app.js` | Interface, forms, focus, actions, local save feedback |
| `src/drag.js` | Pointer/keyboard preview, edge scrolling, cancellation, drop and motion |
| `src/task-drag.js` | Note ordering and moves between columns, preview, keyboard controls and cancellation |
| `src/text.js` | English copy, contextual messages, text escaping and safe URL rendering |
| `src/styles.css` | Responsive design, interaction states, reduced motion, forced colors |
| `scripts/` | Dependency-free loopback server and static build |
| `tests/` | Regression tests; the drag tests use a small DOM contract double |
| `evidence/` | Browser screenshots and recorded verification output |

UI actions use the model and persistence adapter rather than embedding storage operations into task cards. This leaves a clear boundary for an asynchronous encrypted repository later. This is deliberately not a speculative synchronization or cryptography framework.

## Verification and handover

See [VERIFICATION.md](VERIFICATION.md) for the checked flows, browser observations, exact limits, and evidence. [PROGRESS.md](PROGRESS.md) records the main decisions and refinements.

Physical haptics, real touch gestures, a real phone keyboard, and Safari/Firefox remain unverified. A reduced-height viewport was used for the editor; it is not a physical keyboard test. Reduced-motion logic is covered by controller tests and source review; the browser tool does not expose operating-system media emulation.

The next stage is your local design review. Before any real notes or synchronization, define a threat model and key lifecycle: creation/unlocking, protected local storage, adding another device, recovery, and conflicts involving edits, deletions, and reordering. Select established cryptographic tools and a reviewed protocol; encrypt private content **and organization/order metadata on the device before upload**. The server must not hold decryption keys. Document operational metadata that remains visible. HTTPS or server disk encryption alone is not end-to-end encryption. No cryptographic security is claimed by this prototype.

### Moving notes

Drag a note's card to reorder it within its group or move it to another column, including an empty one. On a touch screen, press and hold the card before moving it. A completed note moves into the destination's **Completed** section. The placeholder marks the drop position. Holding near the board edges scrolls horizontally or vertically. Release to save. Escape or releasing outside the board cancels.

For keyboard moves, focus the note card and press Space or Enter. Up / Down reorders within a column and Left / Right moves between columns. Enter or Space saves. Escape or Tab cancels. Clicking a title or description edits it, and checkboxes and links keep their usual behavior.
