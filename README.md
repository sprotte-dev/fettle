# Fettle

A fast, keyboard-driven Mac client for Jira Cloud, built with Tauri, Rust and React.

Fettle is in early development. It keeps your assigned issues and the current sprint up to date and searchable. You can change the status, assign issues and comment, also offline. The goals, architecture and next steps are in [PLAN.md](PLAN.md).

## Development

Requires [Rust](https://rustup.rs), [Bun](https://bun.sh) and the Xcode Command Line Tools.

```sh
bun install
bun run tauri dev          # desktop app
cargo run -p fettle-cli    # command-line program, see below
bun run test               # interface tests
cargo test                 # Rust tests
```

GitHub Actions runs the tests, format and lint checks and a debug build for every pull request and every push to `main`.

### Desktop app

Log in once with `cargo run -p fettle-cli login` (see below), then start the app. macOS asks whether Fettle may use the saved login: choose "Always Allow".

The app checks Jira every 60 seconds and whenever its window gets focus. The bottom right corner shows the time of the last sync and what went wrong if one failed. The saved issues stay available offline. After you log in with a different account, restart the app.

| Key | Action |
|---|---|
| ↑ ↓ or J K | Move through the list |
| Enter | Open the issue |
| J K | Next or previous issue while one is open |
| Esc | Back to the list |
| Cmd+1 | Issues assigned to you |
| Cmd+2 | Current sprint: all issues of running sprints that contain one of yours |
| Cmd+K | Search |
| S | Change the status |
| A | Assign to someone |
| C | Write a comment on the open issue, Cmd+Enter sends it |

Changes show immediately and reach Jira in the background. Without a connection they wait, also after a restart, and the bottom right corner shows how many are left. If Jira refuses a change, or someone else has changed the same field in the meantime, Fettle shows what Jira has and explains why. You can then try again or dismiss the message.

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
cargo run -p fettle-cli login         # check your Jira login and save it
cargo run -p fettle-cli fetch         # sync once, without the app
cargo run -p fettle-cli list          # list them, also offline
cargo run -p fettle-cli search kettle # search by key and summary, also offline
```

`login` asks for your Jira site, email and [API token](https://id.atlassian.com/manage-profile/security/api-tokens) and saves them in the macOS Keychain. Issues are saved in `~/Library/Application Support/dev.sprotte.fettle/fettle.db`.

For scripts, `fetch` and the app use `FETTLE_SITE`, `FETTLE_EMAIL` and `FETTLE_TOKEN` instead of the Keychain when all three are set.

## Layout

| Path | Purpose |
|---|---|
| `crates/fettle-core` | Jira client, storage, sync and unsent changes |
| `crates/fettle-cli` | Command-line program |
| `src-tauri` | Desktop shell |
| `src` | React UI |

Fettle is an independent project and is not affiliated with Atlassian. Jira is a trademark of Atlassian.
