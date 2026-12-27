# Fettle: plan

A fast, keyboard-driven Mac client for Jira Cloud. Jira stays the source of truth, Fettle is a quicker and cleaner way to work with it.

## Goals

1. **Learn Rust** by building the sync engine by hand.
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
- **The API token** lives in the macOS Keychain (service `dev.sprotte.fettle`). It never reaches the UI, the database, logs or git.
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

**Rust topics:** structs, `Option` and `Result`, JSON with `serde`, async

- [x] Create the workspace with `fettle-core` and `fettle-cli`
- [ ] Read the site URL, email and API token without storing them in the project
- [ ] Load assigned issues from `/rest/api/3/search/jql`
- [ ] Follow `nextPageToken` until all pages are loaded
- [ ] Turn the JSON into typed Rust structs, including missing fields such as no priority
- [ ] Show clear errors for a wrong token, no network and rate limiting
- [ ] Test the parsing with saved sample responses (made-up data)

**Done when:** `cargo run -p fettle-cli` prints key, status and summary for every assigned issue.

### Step 2: Store

Issues are saved in SQLite and can be read without a network connection.

**Rust topics:** ownership and borrowing, error types, modules, tests

- [ ] Choose a SQLite library (`rusqlite` or `sqlx`) and note the reason under Decisions
- [ ] Create the schema with versioned migrations
- [ ] Insert new issues and update existing ones without duplicates
- [ ] Add local search by key and summary
- [ ] Move the token into the Keychain
- [ ] Test storage against a temporary database

**Done when:** after one fetch, the CLI lists and searches issues with Wi-Fi turned off.

### Step 3: Show

The Tauri window shows the local issues instantly.

**Rust topics:** Tauri commands, shared state, passing data between Rust and TypeScript

- [ ] Connect `src-tauri` to `fettle-core`
- [ ] Add commands for listing, reading and searching issues
- [ ] Build the issue list and render only visible rows
- [ ] Build the detail view with read-only rich text
- [ ] Add Cmd+K search and full keyboard navigation
- [ ] Measure the time from key press to visible result

**Done when:** opening, searching and switching issues works by keyboard alone and stays under 50 ms.

### Step 4: Sync

The data stays current in the background.

**Rust topics:** tasks, channels, cancellation

- [ ] Fetch only issues changed since the last sync, with some overlap so none are missed
- [ ] Detect issues that were deleted, reassigned or moved out of the sprint
- [ ] Add the current sprint to the synced data
- [ ] Slow down and retry on errors and rate limits
- [ ] Tell the UI what changed so it updates without a reload
- [ ] Show the last sync time and any sync error

**Done when:** a change made in the browser appears in Fettle without a manual refresh, and scrolling stays smooth during a sync.

### Step 5: Change

Edits show immediately and also work offline.

**Rust topics:** enums as state machines, transactions

- [ ] Save changes in a local queue that survives a restart
- [ ] Change status using the transitions Jira allows for that issue
- [ ] Assign issues
- [ ] Add plain-text comments
- [ ] Keep pending changes visible when an older sync result arrives
- [ ] Undo a rejected change in the UI and explain why
- [ ] Decide what happens when someone else changed the same field
- [ ] Test the queue: offline, restart, rejection, conflict and a lost response (no duplicate comments)

**Done when:** a status change made offline shows instantly, survives a restart and reaches Jira once the connection is back.

## Checkpoint after step 5

Use Fettle for a week of real work. If it doesn't replace the browser for everyday tasks, find out why before adding features.

## Not in the first version

- Boards with drag and drop
- Creating issues and custom fields
- Rich text editing
- Transitions that need extra input: open these in the browser
- OAuth: it needs a small backend to protect the client secret
- Windows and Linux

## Jira details to remember

- The older `/rest/api/3/search` endpoint [has been removed](https://confluence.atlassian.com/display/JIRAKB/Run+JQL+search+query+using+Jira+Cloud+REST+API), although many tutorials still use it.
- Search results [can lag behind recent changes](https://developer.atlassian.com/cloud/jira/platform/search-and-reconcile/). `reconcileIssues` requests up-to-date results for specific issues.
- Webhooks need a public server, so Fettle has to poll.
- Descriptions and comments use the Atlassian Document Format (JSON), not Markdown or HTML.

## Working rules

- Develop against a free Jira site with made-up issues. Screenshots and demos use only that data.
- Connect the work Jira only after the employer has approved it. Also check who owns side projects under the contract.
- Keep "Jira" out of the app name. "A Mac client for Jira Cloud" is fine as a description.

## Decisions

| Date | Decision | Reason |
|---|---|---|
| 2026-12-27 | Tauri 2 instead of SwiftUI or Electron | Learning Rust, small app, web tools for rich text |
| 2026-12-27 | Name Fettle, identifier `dev.sprotte.fettle` | No Mac app with that name found in a US App Store search |
| 2026-12-27 | API token before OAuth | No backend needed for personal use |
