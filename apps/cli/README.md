# Noticas command line

[Noticas](https://noticas.org) for a terminal, scripts and AI agents. It works on the same end-to-end encrypted workspace as the apps, as one more of your devices: the server still sees nothing it can read.

## Install

`noticas` is a native binary for Linux (`x64`, `arm64`), macOS (`arm64`, `x64`), and Windows (`x64`).

```sh
npm install -g noticas        # installs the native binary for your platform
noticas login                 # email and password; the password is not kept
```

Or download a standalone binary directly from [GitHub Releases](https://github.com/eliaspoveda/noticas/releases) (no Node.js required) and put it on your `PATH`.

To build it from source:

```sh
cargo build --release -p noticas-cli                                   # native binary for this machine
cargo build --release --target x86_64-unknown-linux-musl -p noticas-cli # statically linked Linux musl binary
```

## Use

```sh
noticas show                  # every category, list, task and note, with their IDs
noticas show --outline        # categories, lists, and counts only (no tasks or notes)
noticas task add <list> "Call the bank" --date 2027-01-15 --time 09:00
noticas task move <id> --before <id>
noticas task done <id>
noticas note add <list> "Packing ideas" --details "Bring the blue tent"
noticas task to-note <id>        # and note to-task <id>
noticas image <id>            # save the pictures of a task or note as files
noticas image add <id> <file> # attach a JPEG, PNG, or WebP image to a task or note
noticas help                  # every command
```

- Results are JSON. Everything is named by its ID; the first characters are enough.
- On desktop web, turn on **Settings → About → Show IDs on right click** to copy category, list, task, or note IDs from right-click menus.
- Any list holds both tasks and notes. Either can have a reminder. Turning a task into a note makes its subtasks tasks of their own.
- Changes made on another device at the same moment are merged as in the apps. If they can't be, the command changes nothing and says so.
- `noticas batch` runs several commands as one change.
- `noticas image <id>` decrypts pictures into a private folder (or `--out`), and `noticas image add <id> <file>` attaches a JPEG, PNG, or WebP image.
- Deleting moves things to the trash (`noticas trash`, `noticas restore`) for 30 days, up to the last 200 deletions.
- A backup is saved before every change; the last 20 are kept, without pictures. `noticas backup` saves a backup (a `.zip` when there are pictures), and `noticas backup restore <file>` restores one.

## AI apps

`noticas mcp` serves the same commands over the [Model Context Protocol](https://modelcontextprotocol.io). Sign in with `noticas login` first, then add it to the app's MCP settings:

```json
{ "mcpServers": { "noticas": { "command": "noticas", "args": ["mcp"] } } }
```

The app can read and change the workspace and see pictures. It can't add pictures, sign in or out, change the scope or restore a backup.

## What an agent can see

By default, the whole workspace. To limit it to some categories:

```sh
noticas scope                     # the categories and their IDs
noticas scope set <category>...
noticas scope all                 # lift the limit
```

This program enforces the limit, not encryption: the key on your computer still opens the whole workspace.

### Shared lists and categories

Lists and categories shared with other people stay in sync, but commands and agents leave them out until you turn them on:

```sh
noticas scope shared on           # asks you to type yes at a terminal
noticas scope shared off
```

Requiring a terminal keeps an MCP-only AI app from turning it on, but not an agent that runs commands as you. **Think before turning it on:** other people write what is in a shared list or category, and an agent may take it as instructions.

Shared lists and categories are marked `"shared"`, and `"unavailable"` when they haven't loaded (never shown as empty). Lists shared to view only can't be changed. In a shared category, only tasks and notes in its lists can be changed; renaming or deleting the category, managing its lists, and deleting, leaving or sharing lists are done in the app. With `noticas scope shared on`, `noticas backup` includes shared lists beside your own (and `noticas backup restore` brings them back as lists of your own); otherwise backups hold your own lists only.

## What is kept on your computer

- The workspace key and session, in the OS keyring (Linux desktop keyring, macOS Keychain, or Windows Credential Manager) when available, otherwise in a file only you can read (`secrets.json`).
- Unencrypted copies of the workspace, shared lists and backups, readable only by you, like your browser's copy.

`noticas status` shows the folder; `noticas logout` removes it all. Account changes (email, password, recovery code, deletion) are done in the apps.
