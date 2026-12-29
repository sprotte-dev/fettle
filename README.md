<div align="center">
  <img src="src-tauri/icons/source/fettle-icon.svg" width="128" height="128" alt="">
  <h1>Fettle</h1>
  <p>A fast, keyboard-driven Mac app for Jira Cloud. Free and open source.</p>
</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/window-dark.png">
  <img src="docs/screenshots/window-light.png" alt="The window of Fettle: a sidebar, a list of issues grouped by status, and an open issue with its fields, description and attachments">
</picture>

Fettle keeps your issues on your Mac, so you do not wait for Jira.

- **Fast:** every action takes less than 50 ms, [measured](#speed) with 10,000 issues.
- **Works offline:** read, search, edit and comment without a connection. Fettle sends your changes once you are back online.
- **Made for the keyboard:** S changes the status, C writes a comment, Cmd+K finds everything. The mouse works as well, and tooltips show you [the keys](#desktop-app).
- **Careful:** if someone else has changed the same field, Fettle asks you instead of overwriting it.
- **Direct:** Fettle talks to Jira without a server in between and keeps your login in the Keychain of your Mac.

Fettle is in early development. There is no finished download yet, but you can [build it yourself](#install). [PLAN.md](PLAN.md) has the goals, the architecture and the next steps.

### Inbox

See what others have done, with one row for each issue. Mentions, assignments and news about your own issues come first.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/inbox-dark.png">
  <img src="docs/screenshots/inbox-light.png" alt="The inbox: each row has an issue and a sentence that says who has done what, for example that Sam Potter assigned it to you">
</picture>

### Dashboards

Put several lists on one page: your issues, projects, boards and filters. Fettle can start with it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/dashboard-dark.png">
  <img src="docs/screenshots/dashboard-light.png" alt="A dashboard with five lists in two columns">
</picture>

### Boards

Your boards have the same columns as in Jira. Drag a card, or move it with Shift and an arrow key. Projects without a board in Jira can have one here.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/board-dark.png">
  <img src="docs/screenshots/board-light.png" alt="A board with the columns To do, In progress, In review and Done">
</picture>

The issues and people in the pictures are made up.

## Install

Requires [Rust](https://rustup.rs), [Bun](https://bun.sh) and the Xcode Command Line Tools.

```sh
git clone https://github.com/sprotte-dev/fettle
cd fettle
bun run install-app    # builds Fettle, puts it into /Applications and installs fettle-cli
```

Then open Fettle and log in with your Jira site, your email and an [API token](https://id.atlassian.com/manage-profile/security/api-tokens) without scopes. Fettle then asks which projects you want to see, those with your issues first. To update, quit Fettle and run `bun run install-app` again.

### Updates without questions

The login is in the macOS Keychain, which only lets known programs read it. Without a certificate, every update is a new program for macOS, and it asks whether Fettle may use the login. A certificate of your own avoids that. It costs nothing and is only valid on this Mac:

```sh
bun run create-certificate    # once: macOS asks for your password
bun run install-app           # signs Fettle with it from now on
```

When you open Fettle after that, macOS asks one last time: choose "Always Allow". Every later update asks for the password of your Mac once, in the terminal, because the Keychain also remembers the exact build of a program without a certificate from Apple. If you leave that out, macOS asks when Fettle starts, as before. To undo it, delete "Fettle Code Signing" in the app Keychain Access.

A certificate from Apple's paid developer program would make even the password unnecessary.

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

Linked worktrees now use their full path to keep their logins and databases separate. If you have drafts or queued changes from the older folder-based ID, quit other development copies first. Run `bun run app --recover-worktree` from the original worktree to open the old data and finish those changes. Worktrees with the same folder name could share that login, so check the site and user before sending anything. Normal launches leave the old data in place.

GitHub Actions runs the tests, format and lint checks and a debug build for every pull request and every push to `main`.

### Desktop app

The app checks Jira every 60 seconds and whenever its window gets focus. The bottom right corner shows the time of the last sync and what went wrong if one failed. The saved issues stay available offline, and also when Jira does not accept the login any more.

The settings (Cmd+,) switch the account, log out, choose light or dark colors and show where the data is. Unsent changes, unfinished texts, saved filters and dashboards belong to their account. They stay on this Mac when you leave it, and Fettle only sends them after you return.

| Key | Action |
|---|---|
| ↑ ↓ or J K | Move through the list. An open issue follows. |
| Enter | Open the issue next to the list. The arrow keys then scroll it, J K still move on. |
| Space | Preview the issue |
| Esc | Close the issue, the preview or the filter. On a board, it also cancels a move. |
| ← → | On a board or dashboard: move between the columns |
| Shift+← Shift+→ | On a board: move the card to the next column. On a dashboard: move the list. |
| Shift+↑ Shift+↓ | On a dashboard: move the list up or down |
| M | On a dashboard: rename, resize, move or remove the list |
| Shift+D | Add the list to a dashboard, or lists to the dashboard you are on |
| I | Inbox: what others have done lately |
| R | In the inbox: mark the issue as read or unread |
| Shift+R | In the inbox: mark all as read |
| Cmd+1 | My issues |
| Cmd+2 | Current sprint: all issues of running sprints that contain one of yours |
| Cmd+3 | Recently opened: the last 50 issues |
| Cmd+P | Choose the projects that the sidebar shows |
| Shift+Cmd+P | Choose filters from Jira, which become lists in the sidebar |
| Cmd+B | Show or hide the sidebar |
| ? | Show all keys |
| Cmd+K | Find issues and actions. Saved issues come first, then those from all of Jira. A pasted key or link opens the issue. |
| F | Filter the list by text, status, assignee, priority, type or label |
| Cmd+S | Save the filter of a list or board under a name |
| V | Sort the list by last update, priority, key or due date, and group it by status, assignee or priority. Every list remembers its own choice. |
| B | In a project: switch between list and board |
| N | Create an issue. Cmd+Enter sends it. |
| Shift+N | Create a subtask of the issue |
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
| Shift+A | Attach files to the open issue |
| Shift+L | Link the open issue: choose how, then find the other one |
| Y | Copy the key |
| Shift+Y | Copy the link |
| O | Open in Jira |

The mouse works as well: click a value, the summary or the description to change it, right-click an issue for its menu, and rest on its summary for a preview. Drag the edge of the sidebar to change its width, a double-click resets it. Tooltips show the keys.

The inbox has one row for every issue in which others have done something, however much it was. "For you" contains mentions, issues that were assigned to you or taken from you, and comments and status changes on issues that you work on or have reported. "Also changed" has the rest: other changes on issues that you follow, and new issues in your projects. What you do yourself never appears, and neither does technical noise such as a new order on a board. You follow an issue when it is assigned to you, when you have reported it or when you watch it in Jira. A mention counts everywhere.

Opening an issue marks it as read, and the top of the issue says what is new. It returns when something else happens. Writing a comment also marks everything before it as read, no matter where you write it. The numbers next to "Inbox" and on the Dock icon count the unread issues. After a break, Fettle catches up with the last 30 days. Read news disappear after the same time, unread ones after 90 days.

For mentions and new assignments, macOS shows a notification unless you are looking at Fettle. A click on it opens the issue. Closing the window keeps Fettle running for that, and a click on the Dock icon brings the window back as you left it. Cmd+Q quits Fettle, and then nothing arrives. macOS asks for permission when the first one arrives.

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

Every project can be a list or a board, chosen at the top right, whether or not it has a board in Jira. This board has one column per status, V sorts it, and Fettle remembers the choice. The boards from Jira appear below their project in the sidebar.

Boards from Jira show the columns of Jira. On every board, drag a card to another column to change its status. Columns that Jira does not allow are dimmed. If a column has several statuses, Fettle asks which one. On a Scrum board with several active sprints, choose one at the top right. The order inside their columns comes from Jira.

A saved filter appears in the sidebar and always opens as it was saved. After changing it, Cmd+S with the same name updates it. Right-click it to rename or delete it. Filters from Jira load up to 5,000 issues, in the order of Jira.

A dashboard shows several lists at once: My issues, the current sprint, projects, boards and all kinds of filters. Create one with the plus next to "Dashboards" in the sidebar, then add lists there or from the page of any list. Drag a list by its header to move it, click its name to open the whole list, and choose in its menu how many issues it shows. The issues have the same order as on the page of the list, without its groups. A board shows the issues of all its running sprints, begun ones first and done ones last, both in the order of the board. The menu of a dashboard makes it the page that Fettle starts with. Dashboards from Jira do not appear, and neither do charts.

People appear with their picture from Jira, or with their initials until it is loaded. Like Jira itself, Fettle gets these pictures from Atlassian or Gravatar.

The page of an issue also shows its attachments, subtasks, linked issues and comments. A click on an image shows it large. Other files open with their default app, except for everything that could be a program, which Fettle only shows in the Finder. To attach files, drop them on the page or paste them. If an upload fails, only you can start it again. If Fettle is closed during an upload, it names the file at the next start, because the file may or may not have arrived. Attachments, links and older comments need a connection, but files you have looked at stay on this Mac, up to 500 MB. An image that Fettle cannot match with certainty shows its name and opens Jira instead.

Esc leaves a text without losing it. An unfinished summary, description or comment stays with its issue, also after closing the app, until you send or discard it. "Unsent text" next to the key leads back to it.

A new issue shows the fields that Jira offers for its project and type. Its description has the same formatting and mentions as a comment. If a type requires something Fettle cannot fill in, Fettle says so and opens the project in Jira. Creating needs a connection. An unfinished issue stays after closing the dialog or the app, and a dot on the plus button reminds you of it. If Jira's answer gets lost, Fettle never sends the issue again on its own: it says that it does not know, and you can let it look for the issue in Jira.

Changes show immediately and reach Jira in the background. Without a connection they wait, also after a restart, and the bottom right corner shows how many are left. If Jira refuses a change, or someone else has changed the same field in the meantime, Fettle shows what Jira has and explains why. You can then try again, edit a text once more, choose the resolution that Jira asks for, or dismiss the message.

### Speed

Every action should respond in under 50 ms. `bun run measure` builds the optimized app, fills a temporary database with 10,000 made-up issues, presses keys and waits for the result to be drawn. Half of the issues are in "My issues", the others in a project whose board shows 1,000 of them. Each action runs 30 times. The time macOS needs to deliver a real key press is not included. On the 144 Hz screen used here, the app draws a frame every 14 ms, so 14 ms means the result was ready for the next frame. The screen must not be locked, because the window draws nothing then.

The last row is the time between two frames while the list scrolls and all 10,000 issues change 10 times in a row, far more than a normal sync. No frame was dropped.

| Action | Median | Slowest |
|---|---|---|
| Move the selection | 11 ms | 13 ms |
| Open an issue | 15 ms | 16 ms |
| Switch to the next issue | 14 ms | 16 ms |
| Back to the list | 14 ms | 15 ms |
| Open the search | 41 ms | 43 ms |
| Search | 14 ms | 15 ms |
| Open the status choices | 14 ms | 15 ms |
| Change the status | 31 ms | 32 ms |
| Filter a list | 14 ms | 15 ms |
| Open a board | 14 ms | 14 ms |
| Move to the next column | 13 ms | 14 ms |
| Move a card | 15 ms | 16 ms |
| Open a project | 14 ms | 16 ms |
| Scroll during a sync | 14 ms | 15 ms |

Measured on 2026-12-28 on an Apple M5 Pro.

### Command-line program

```sh
fettle-cli login         # check your Jira login and save it
fettle-cli fetch         # sync once, without the app
fettle-cli list          # list them, also offline
fettle-cli search kettle # search by key and summary, also offline
```

In development, use `cargo run -p fettle-cli` instead of `fettle-cli`. It shares its data with `bun run app` in the main checkout, not in worktrees.

`login` does the same as logging in inside the app. If Fettle is open, restart it afterwards. Issues are saved in `~/Library/Application Support/dev.sprotte.fettle/fettle.db` and files of attachments and pictures of people in `~/Library/Caches/dev.sprotte.fettle/files`. Logging out and switching the account remove both.

For scripts, `fetch` and the app use `FETTLE_SITE`, `FETTLE_EMAIL` and `FETTLE_TOKEN` instead of the Keychain when all three are set.

## Layout

| Path | Purpose |
|---|---|
| `crates/fettle-core` | Jira client, storage, sync, unsent changes and demo data |
| `crates/fettle-cli` | Command-line program |
| `src-tauri` | Desktop shell |
| `src` | React UI: `shell` (window, sidebar, search), `setup` (login, settings), `lists`, `board`, `issue`, `create` and what they share |

## License

[MIT](LICENSE). The fonts of the marketing page have [their own license](site/public/fonts/OFL.txt).

Fettle is an independent project and is not affiliated with Atlassian. Jira is a trademark of Atlassian.
