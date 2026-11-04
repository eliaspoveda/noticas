# Still — tasks & ideas

A working local web prototype for plain-text tasks and ideas, organized into categories and columns. Built from the brief at `/tmp/notes-app-prompt-en.txt`.

**Use fictional information only.** This version stores unencrypted data in this browser. It has no account, backend, encryption, synchronization, deployment, or Android application.

## Run locally

Requires Node.js 20 or newer. There are no packages to install and no external runtime dependencies.

```bash
cd /home/elias/Work/notes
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

- Use **New category** in the sidebar. Each category has its own columns and tasks. Category and column menus contain Rename and Delete.
- Collapse the desktop sidebar using its top button. On a narrow screen, the top-left button opens a dismissible drawer. The current category stays visible in the heading and top bar.
- Use **Add column**, then **Add task**. Tasks have a required title and optional notes. Use the pencil button to edit; check or uncheck the completion box to complete or reopen a task. Completed tasks stay in their column.
- Explicit `https://`, `http://`, and `www.` website URLs become clickable after saving. Text is escaped, not interpreted as HTML. Links request a separate tab and use `noopener noreferrer`.
- Drag a column's six-dot handle. The whole column follows the pointer, the reserved position is outlined, and adjacent columns move aside. Holding near the board edge scrolls it. Release to place; `Escape` cancels.
- For keyboard reordering, focus a handle and press `Space` or `Enter`, use `Left` / `Right`, then `Enter` to place. `Escape` or `Tab` cancels. Alternatively, use **Move left** / **Move right** in the column menu. Feedback announces the new position.
- Populated category/column deletions show the affected scope before confirmation. Task deletion is immediate. **Undo** appears in a persistent notification and the top bar; the last 20 deletions can be recovered even after reloading. Undo restores the deleted entity without discarding subsequent edits.
- `Ctrl+Enter` / `Cmd+Enter` saves an editor. Canceling a changed editor asks whether to discard edits. Menus support arrow keys, Home, End, and Escape. Dialogs and the mobile drawer contain keyboard focus.
- **Preferences** contains an opt-in haptic feedback toggle. Haptics are optional and never the only feedback. Motion follows the operating system's reduced-motion setting.

## Storage and boundaries

State lives under `still.local.v1` in localStorage: categories, names, columns and their order, task titles/bodies/completion, selection, desktop sidebar preference, haptic preference, and the last 20 deleted entities. Examples are seeded only if no saved state exists. An intentionally empty workspace stays empty.

The application makes no upload, analytics, remote font, or service requests. Following a website link is ordinary browser navigation to that website. Clearing site data deletes the local workspace, including undo history. Browser storage is **not an encrypted vault** and this prototype is unsuitable for sensitive notes.

Storage write failures show a persistent warning and a retry control; the UI never reports them as saved. Invalid or unreadable saved data is left untouched, and the current session becomes temporary. Changes from another tab similarly suspend writes until reload, avoiding silent overwrites. Multi-tab merging is outside this prototype.

## Structure

| File | Responsibility |
| --- | --- |
| `src/model.js` | Pure category/column/task transitions, validation, fictional examples, scoped deletion recovery |
| `src/storage.js` | Versioned localStorage adapter and explicit failure results |
| `src/app.js` | Interface, forms, focus, actions, local save feedback |
| `src/drag.js` | Pointer/keyboard preview, edge scrolling, cancellation, drop and motion |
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
