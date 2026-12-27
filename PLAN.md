# Fettle: plan

A fast, keyboard-driven Mac client for Jira Cloud. Jira stays the source of truth, Fettle is a quicker and cleaner way to work with it.

## Goals

1. **Get into the Rust ecosystem** by shipping a real app with it. AI writes the code, Tony makes the product and architecture decisions.
2. **Use it daily** for real work issues instead of the browser.
3. **Show it as a portfolio project**: local-first sync, offline changes, measured speed.

Target: every action responds in under 50 ms, because the UI reads local data and never waits for Jira.

## Architecture

```text
React UI  ->  Tauri commands  ->  fettle-core (Rust)  ->  SQLite
                                        |
                                        +-- background sync  <->  Jira Cloud
```

- **Rust** owns Jira requests, SQLite, sync and the offline queue.
- **TypeScript** only handles display and keyboard control. All backend calls go through one small interface (for example `listIssues()`, `updateStatus()`).
- **The Jira login** (site, email and API token) lives in one macOS Keychain item (service `dev.sprotte.fettle`). The token never reaches the UI, the database, logs or git.
- **The database** is `~/Library/Application Support/dev.sprotte.fettle/fettle.db`.

Planned layout (a Cargo workspace):

| Path | Purpose |
|---|---|
| `crates/fettle-core` | Jira client, storage, sync. Knows nothing about Tauri. |
| `crates/fettle-cli` | Command-line program for steps 1 and 2 |
| `src-tauri` | Thin desktop shell around `fettle-core` |
| `src` | React UI |

## Steps

Each step is usable on its own. Finish one before starting the next.

### Step 1: Fetch

A command-line program that prints your assigned issues. No Tauri yet.

**Be able to explain:** why the Jira client is separate from the app, and how errors are handled

- [x] Create the workspace with `fettle-core` and `fettle-cli`
- [x] Read the site URL, email and API token without storing them in the project
- [x] Load assigned issues from `/rest/api/3/search/jql`
- [x] Follow `nextPageToken` until all pages are loaded
- [x] Turn the JSON into typed Rust structs, including missing fields such as no priority
- [x] Show clear errors for a wrong token, no network and rate limiting
- [x] Test the parsing with saved sample responses (made-up data)
- [x] Check it against the Jira test site

**Done when:** `cargo run -p fettle-cli` prints key, status and summary for every assigned issue.

### Step 2: Store

Issues are saved in SQLite and can be read without a network connection.

**Be able to explain:** why the data is stored locally, and how the schema can change safely

- [x] Choose a SQLite library (`rusqlite` or `sqlx`) and note the reason under Decisions
- [x] Create the schema with versioned migrations
- [x] Insert new issues and update existing ones without duplicates
- [x] Add local search by key and summary
- [x] Move the token into the Keychain
- [x] Test storage against a temporary database

**Done when:** after one fetch, the CLI lists and searches issues with Wi-Fi turned off.

### Step 3: Show

The Tauri window shows the local issues instantly.

**Be able to explain:** what runs in Rust, what runs in the UI, and why it feels instant

- [x] Connect `src-tauri` to `fettle-core`
- [x] Add commands for listing, reading and searching issues
- [x] Build the issue list and render only visible rows
- [x] Build the detail view with read-only rich text
- [x] Add Cmd+K search and full keyboard navigation
- [x] Measure the time from key press to visible result

**Done when:** opening, searching and switching issues works by keyboard alone and stays under 50 ms.

### Step 4: Sync

The data stays current in the background.

**Be able to explain:** how Fettle finds changes and deletions without loading everything again

- [x] Fetch only issues changed since the last sync, with some overlap so none are missed
- [x] Detect issues that were deleted, reassigned or moved out of the sprint
- [x] Add the current sprint to the synced data
- [x] Slow down and retry on errors and rate limits
- [x] Tell the UI what changed so it updates without a reload
- [x] Show the last sync time and any sync error

**Done when:** a change made in the browser appears in Fettle without a manual refresh, and scrolling stays smooth during a sync.

### Step 5: Change

Edits show immediately and also work offline.

**Be able to explain:** what happens to a change made offline, from key press to Jira

- [x] Save changes in a local queue that survives a restart
- [x] Change status using the transitions Jira allows for that issue
- [x] Assign issues
- [x] Add plain-text comments
- [x] Keep pending changes visible when an older sync result arrives
- [x] Undo a rejected change in the UI and explain why
- [x] Decide what happens when someone else changed the same field
- [x] Test the queue: offline, restart, rejection, conflict and a lost response (no duplicate comments)

**Done when:** a status change made offline shows instantly, survives a restart and reaches Jira once the connection is back.

## Checkpoint after step 5

Use Fettle for a week of real work. If it doesn't replace the browser for everyday tasks, find out why before adding features.

## Later: Windows

Mac comes first. Windows starts after the checkpoint above, from the same codebase.

**Keep it easy until then:** put new Mac-only code in one place instead of spreading it, and don't build Mac paths or key names into new features.

- [ ] Store the Jira login in the Windows Credential Manager. `credentials.rs` uses Apple's `security-framework` directly, so it needs a Windows version or a library that covers both, such as `keyring`.
- [ ] Choose the database folder per system. `store.rs` has the Mac path built in. The Mac path must stay the same so existing data is still found.
- [ ] Use Ctrl+K instead of Cmd+K, and show the right key in the UI
- [ ] Adapt the window: the title bar overlay is Mac-only, and the UI needs a Windows font
- [ ] Make the CLI tests work without the `HOME` variable, which Windows doesn't use for the home folder
- [ ] Build and test on Windows and macOS with GitHub Actions
- [ ] Check layout, rich text, scrolling and the 50 ms target on a real Windows PC, because Windows renders with WebView2 instead of WebKit
- [ ] Create an installer and decide on code signing. Without it, Windows will probably warn users.

**Done when:** all tests pass on both systems, and the "Done when" checks of steps 1 to 5 also pass on Windows.

## Not in the first version

- Boards with drag and drop
- Creating issues and custom fields
- Rich text editing
- Transitions that need extra input: open these in the browser
- OAuth: it needs a small backend to protect the client secret
- Windows (see [Later: Windows](#later-windows)) and Linux

## Jira details to remember

- The older `/rest/api/3/search` endpoint [has been removed](https://confluence.atlassian.com/display/JIRAKB/Run+JQL+search+query+using+Jira+Cloud+REST+API), although many tutorials still use it.
- Search results [can lag behind recent changes](https://developer.atlassian.com/cloud/jira/platform/search-and-reconcile/). `reconcileIssues` requests up-to-date results for specific issues.
- The search also answers anonymous requests, so a wrong token can look like "no issues". Fettle checks the login with `/rest/api/3/myself` first.
- Status names arrive in the user's language ("In Arbeit", "Fertig"), so never compare them in code. Use the status ID or category.
- After a change, the search returned the old value for a while. Every search therefore names the issues Fettle has just changed in `reconcileIssues` (at most 50).
- The search sends the latest 20 comments of an issue and, with `expand=transitions`, the status changes Jira allows.
- Comments from Fettle carry a hidden property, `dev.sprotte.fettle`. After a lost response, Fettle looks for it instead of posting the comment again. Reading it with `expand=properties` works but is not documented for this request.
- In Jira Service Management projects, comments from Fettle are visible to customers. Internal notes need another API.
- Webhooks need a public server, so Fettle has to poll.
- Descriptions and comments use the Atlassian Document Format (JSON), not Markdown or HTML.

## Working rules

- AI writes the code, so every behavior needs an automated test. A step is finished only when its "Done when" check also passes in the real app.
- Develop against a free Jira site with made-up issues. Screenshots and demos use only that data.
- Connect the work Jira only after the employer has approved it. Also check who owns side projects under the contract.
- Keep "Jira" out of the app name. "A Mac client for Jira Cloud" is fine as a description.

## Decisions

| Date | Decision | Reason |
|---|---|---|
| 2026-12-27 | Tauri 2 instead of SwiftUI or Electron | Rust ecosystem, small app, web tools for rich text |
| 2026-12-27 | Name Fettle, identifier `dev.sprotte.fettle` | No Mac app with that name found in a US App Store search |
| 2026-12-27 | API token before OAuth | No backend needed for personal use |
| 2026-12-27 | AI writes the code | The goal is to ship with Rust, not to learn writing it by hand |
| 2026-12-27 | `rusqlite` instead of `sqlx` | Smaller and simpler for one local file, ships its own SQLite |
| 2026-12-27 | Issues are stored under Jira's internal ID | The key changes when an issue moves to another project |
| 2026-12-27 | Search runs in Rust, not in SQL | SQLite ignores case only for ASCII, so umlauts would not match |
| 2026-12-27 | Compact and quiet look, like Linear | Suits a keyboard-driven app and shows many issues at once |
| 2026-12-27 | Migrations may empty the issue table | It is a copy of Jira, so fetching again is safer than showing outdated guesses |
| 2026-12-27 | Mac first, Windows after the checkpoint | One system keeps the first version small, and Tauri supports both |
| 2026-12-27 | Only `*.atlassian.net` sites are accepted | The token must never go to a lookalike address |
| 2026-12-27 | Sync every 60 seconds and when the window gets focus | Jira Cloud cannot notify a desktop app, and this keeps the data fresh with few requests |
| 2026-12-27 | "Current sprint" means every running sprint that contains one of your issues | Works without choosing a board first |
| 2026-12-27 | Every sync compares the list of issue IDs | Deleted and reassigned issues never show up as changed |
| 2026-12-27 | Load everything again once a day | Some changes, such as a renamed status, do not count as an update of the issue |
| 2026-12-27 | Unsent changes are kept apart from the saved issues and laid over them when reading | A sync can never overwrite them, and undoing one means deleting it |
| 2026-12-27 | If someone else changed the same field, their change stays and Fettle tells the user | Nobody's work is replaced unnoticed. One click applies the own change anyway |
| 2026-12-27 | Only the latest unsent value of a field is sent | Colleagues do not get notifications about steps in between |
| 2026-12-27 | A change that fails five times because of an error in Jira is given up | It would block all changes behind it |
| 2026-12-27 | Status changes that need more information open in the browser | Their forms differ in every project |
