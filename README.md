# Fettle

A fast, keyboard-driven Mac client for Jira Cloud, built with Tauri, Rust and React.

Fettle is in early development. It keeps your assigned issues, the current sprint and the projects you choose up to date and searchable. You can change every field of an issue and comment, also offline. The goals, architecture and next steps are in [PLAN.md](PLAN.md).

## Install

Requires [Rust](https://rustup.rs), [Bun](https://bun.sh) and the Xcode Command Line Tools.

```sh
bun run install-app    # builds Fettle, puts it into /Applications and installs fettle-cli
fettle-cli login       # once, see below
```

Then open Fettle. macOS asks whether it may use the saved login: choose "Always Allow". It asks again after every update. To update, quit Fettle and run `bun run install-app` again.

## Development

```sh
bun install
bun run app                # desktop app
bun run demo               # the same with made-up data, without login and network
cargo run -p fettle-cli    # command-line program, see below
bun run test               # interface tests
cargo test                 # Rust tests
```

Versions in development never touch the data of the installed app. They have their own database and login, and every Git worktree has its own again. `bun run app` also picks a free port, so several versions can run at once.

GitHub Actions runs the tests, format and lint checks and a debug build for every pull request and every push to `main`.

### Desktop app

The app checks Jira every 60 seconds and whenever its window gets focus. The bottom right corner shows the time of the last sync and what went wrong if one failed. The saved issues stay available offline. After you log in with a different account, restart the app.

| Key | Action |
|---|---|
| ↑ ↓ or J K | Move through the list. An open issue follows. |
| Enter | Open the issue next to the list. The arrow keys then scroll it, J K still move on. |
| Space | Preview the issue |
| Esc | Close the issue, the preview or the filter. On a board, it also cancels a move. |
| ← → | On a board: move between the columns |
| Shift+← Shift+→ | On a board: move the card to the next column |
| Cmd+1 | My issues |
| Cmd+2 | Current sprint: all issues of running sprints that contain one of yours |
| Cmd+3 | Recently opened: the last 50 issues |
| Cmd+P | Choose the projects that the sidebar shows |
| Cmd+B | Show or hide the sidebar |
| Cmd+K | Find issues and actions. Saved issues come first, then those from all of Jira. A pasted key or link opens the issue. |
| F | Filter the list by text, status, assignee, priority, type or label |
| V | Sort the list by last update, priority, key or due date, and group it by status, assignee or priority. Every list remembers its own choice. |
| S | Change the status. Fettle asks for a resolution when Jira requires one. |
| A | Assign to someone |
| P | Change the priority |
| L | Choose labels or add new ones |
| D | Change the due date: click a day or type one, such as "fri", "31 jan" or "in 2 weeks" |
| Shift+P | Change the parent |
| U | Open the parent |
| E | Edit the summary of the open issue. Enter saves it. |
| Shift+E | Edit the description, Cmd+Enter saves it |
| C | Write a comment on the open issue, Cmd+Enter sends it |
| Y | Copy the key |
| Shift+Y | Copy the link |
| O | Open in Jira |

The mouse works as well: click a value, the summary or the description to change it, right-click an issue for its menu, and rest on its summary for a preview. Tooltips show the keys.

Descriptions and comments have formatting, which you can type like in Markdown or choose below the text:

| Type or press | What it does |
|---|---|
| `**bold**` `*italic*` `~~struck~~` `` `code` `` | Cmd+B, Cmd+I, Cmd+Shift+S and Cmd+Shift+M do the same, Cmd+U underlines |
| `# ` to `###### ` | Heading, also with Cmd+Option+1 to 6. Cmd+Option+0 makes it normal text again. |
| `- `, `1. `, `[] ` | Bullets, numbers and tasks, also with Cmd+Shift+8, 7 and 6. Tab and Shift+Tab change the level. |
| `> `, ```` ``` ````, `---` | Quote (Cmd+Shift+9), code block, line. Three times Enter leaves a code block. |
| `[text](address)` | Link. Cmd+K does it for selected text and changes the link at the cursor. Addresses become links on their own. Cmd+click opens one. |
| `@` | Mention someone who can see the issue |
| Backspace | Right after typing one of these, it brings back the characters |

While you write, Cmd+B always means bold, not the sidebar. Cmd+K still opens the search when no text is selected and the cursor is not in a link.

Fettle cannot edit pictures, tables, panels, macros and whatever else Jira knows. It shows them in the text, you can delete them, and it sends them back exactly as they were.

In a service project, a comment is only for your team unless you choose "Customers can see this" below it. The next comment starts with your team again.

Boards show the columns of Jira. Drag a card to another column to change its status. Columns that Jira does not allow are dimmed. If a column has several statuses, Fettle asks which one. On a Scrum board with several active sprints, choose one at the top right. The order inside a column comes from Jira.

Esc leaves a text without losing it. An unfinished summary, description or comment stays with its issue, also after closing the app, until you send or discard it. "Unsent text" next to the key leads back to it.

Changes show immediately and reach Jira in the background. Without a connection they wait, also after a restart, and the bottom right corner shows how many are left. If Jira refuses a change, or someone else has changed the same field in the meantime, Fettle shows what Jira has and explains why. You can then try again, edit a text once more, choose the resolution that Jira asks for, or dismiss the message.

### Speed

Every action should respond in under 50 ms. `bun run measure` builds the optimized app, fills a temporary database with 5,000 made-up issues, presses keys and waits for the result to be drawn. Each action runs 30 times. The time macOS needs to deliver a real key press is not included. On the 144 Hz screen used here, the app draws a frame every 14 ms, so 14 ms means the result was ready for the next frame.

The last row is the time between two frames while the list scrolls and all 5,000 issues change 10 times in a row, far more than a normal sync. No frame was dropped.

| Action | Median | Slowest |
|---|---|---|
| Move the selection | 12 ms | 13 ms |
| Open an issue | 14 ms | 15 ms |
| Switch to the next issue | 14 ms | 15 ms |
| Back to the list | 13 ms | 14 ms |
| Open the search | 28 ms | 29 ms |
| Search | 14 ms | 14 ms |
| Open the status choices | 14 ms | 15 ms |
| Change the status | 16 ms | 17 ms |
| Scroll during a sync | 14 ms | 15 ms |

Measured on 2026-12-27 on an Apple M5 Pro.

### Command-line program

```sh
fettle-cli login         # check your Jira login and save it
fettle-cli fetch         # sync once, without the app
fettle-cli list          # list them, also offline
fettle-cli search kettle # search by key and summary, also offline
```

In development, use `cargo run -p fettle-cli` instead of `fettle-cli`. It shares its data with `bun run app` in the main checkout, not in worktrees.

`login` asks for your Jira site, email and [API token](https://id.atlassian.com/manage-profile/security/api-tokens) and saves them in the macOS Keychain. Issues are saved in `~/Library/Application Support/dev.sprotte.fettle/fettle.db`.

For scripts, `fetch` and the app use `FETTLE_SITE`, `FETTLE_EMAIL` and `FETTLE_TOKEN` instead of the Keychain when all three are set.

## Layout

| Path | Purpose |
|---|---|
| `crates/fettle-core` | Jira client, storage, sync, unsent changes and demo data |
| `crates/fettle-cli` | Command-line program |
| `src-tauri` | Desktop shell |
| `src` | React UI: `shell` (window, sidebar, search), `lists`, `board`, `issue` and what they share |

Fettle is an independent project and is not affiliated with Atlassian. Jira is a trademark of Atlassian.
