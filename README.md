# Noticas

Noticas is a local browser app for organizing tasks into categories and columns.

## Run locally

With Node.js 20 or newer, run `npm run dev` from the project folder. There are no dependencies to install. Open [http://127.0.0.1:4173/](http://127.0.0.1:4173/).

If the port is busy, use `PORT=4174 npm run dev`. Keep using the same browser address to access your saved workspace.

## Use Noticas

- **Categories.** Use the top-right **⋯** menu to create a category or open **Edit categories** to rename, delete, or reorder categories. You can also drag a tab to reorder it or right-click it for rename and delete.
- **Columns.** Use **Add column**, drag a column by its title to reorder it, or open its **⋮** menu to rename or delete it.
- **Tasks.** Click a column’s **+**, replace **Untitled task**, and click away to save. A blank or unchanged draft is discarded. Click a task’s title or existing description to edit it. Drag tasks within or between columns, and check them to move them to **Completed**.
- **Undo.** Choose **Undo last deletion** in the top-right menu. The last 20 deletions are saved across reloads.

### Keyboard shortcuts

- Switch tabs with **Left**, **Right**, **Home**, or **End**. Open the focused tab’s menu with **Shift+F10** or the **Menu** key.
- To reorder, press **Shift+Space** on a top-bar tab or **Space** or **Enter** on a category handle, column title, or task card. Move with the arrow keys, then press **Enter** to drop or **Escape** to cancel.
- Save edits with **Ctrl+Enter** or **Cmd+Enter**. Press **Escape** to cancel an inline edit.

## Storage

Noticas saves your workspace in this browser’s local storage as plain text. Use fictional data only. Clearing site data removes the workspace and undo history.

## Development

- `npm test` runs the regression tests.
- `npm run build` writes the static app to `dist/`.
- `npm run preview` serves that build locally. Stop the dev server first or use a different port.

Earlier screenshots and test output are in [evidence/](evidence/).
