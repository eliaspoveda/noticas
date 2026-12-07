# Noticas command line

[Noticas](https://noticas.grupico.com) keeps your tasks and notes in an end-to-end encrypted workspace. This is Noticas for a terminal, for scripts and for AI agents: it works on the same workspace as the apps.

It is one more of your devices. It signs in with your email and password, keeps the workspace key on your computer and syncs the encrypted workspace, so the server still sees nothing it can read.

## Install

Requires Node.js 22 or later.

```sh
npm install -g noticas
noticas login
```

`login` asks for your email and password. The password opens your workspace key and is not kept.

## Use

```sh
noticas show                  # every category, list, task and note, with their IDs
noticas task add <list> "Call the bank" --date 2027-01-15 --time 09:00
noticas task move <id> --before <id>
noticas task done <id>
noticas image <id>            # save the pictures of a task or note as files
noticas help                  # every command
```

- Results are JSON. Everything is named by its ID, and the first characters of one are enough.
- Each command downloads the workspace, makes its change and uploads it. A change made on another device at the same moment is combined with it, as in the apps. If the two can't be combined, the command changes nothing and says so.
- `noticas batch` runs several commands as one change.
- Pictures are kept encrypted on the server, apart from the workspace. `noticas show <id>` of a task or note lists its pictures, and `noticas image <id>` downloads and decrypts them into a new folder only you can open (or the one given with `--out`) and prints where they are, so an agent that runs commands can look at them. Pictures are added in the apps.
- Deleting moves things to the trash (`noticas trash`, `noticas restore`), which keeps them for 30 days, up to the last 200 deletions.
- Before every change, a backup that Noticas can restore is saved on your computer. The last 20 are kept. These hold the tasks and notes, not the pictures in them; `noticas backup` saves a `.zip` with the pictures too.

## AI apps

`noticas mcp` serves the same commands over the [Model Context Protocol](https://modelcontextprotocol.io), for apps such as Claude Desktop and Cursor. Sign in with `noticas login` first, then add the server to the app's MCP settings:

```json
{ "mcpServers": { "noticas": { "command": "noticas", "args": ["mcp"] } } }
```

The app can read the workspace and change it. When it shows one task or note, it gets the pictures in it as well, so the model can look at them. It can't add pictures, sign in or out, change which categories or lists it sees or restore a backup.

## What an agent can see

An agent you give this to can read and change your whole workspace. `noticas login` and `noticas status` tell you so, and how to change it. To limit it to some categories:

```sh
noticas scope                     # the categories and their IDs
noticas scope set <category>...
noticas scope all                 # lift the limit
```

The limit is enforced by this program, not by encryption: the key on your computer still opens the whole workspace.

### Lists you share with other people

Lists you share with other people are kept in sync on this computer, so the reminders on their tasks stay right, but commands and agents don't show or change them until you turn that on:

```sh
noticas scope shared on           # asks you to type yes at a terminal
noticas scope shared off
```

It asks you at a terminal and is refused without one, which keeps an AI app that has only the Noticas tools (`noticas mcp`) from turning it on. It can't keep out an agent that runs commands or changes files as you on this computer: that one can turn it on itself, as it could read the workspace key kept here. Think before you turn it on. What is in a shared list is written by other people, and an agent that reads it may take it as instructions and change anything in your workspace.

With it on, shared lists show where they are on your board, marked `"shared"`, with who owns them when that is known. A list that hasn't loaded on this computer is marked `"unavailable"` and is never shown as empty. Tasks and notes in a shared list can be changed unless it was shared with you to view only, and your own reminders on its tasks can always be set, without a repeat. Deleting or leaving a shared list, deleting a category that holds one, and sharing, inviting or removing people are done in the app. Backups hold your own lists only, as the app's do.

## What is kept on your computer

- The workspace key and your session, in the desktop keyring on Linux when there is one, and otherwise in a file only you can read.
- A copy of the workspace, of the lists shared with you and of the backups, as files only you can read. They are not encrypted, like the copy your browser keeps.

`noticas status` shows the folder. `noticas logout` removes all of it; your other devices are not affected.

Changing your email or password, creating a recovery code and deleting your account are done in the apps.
