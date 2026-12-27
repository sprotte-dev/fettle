# Fettle

A fast, keyboard-driven Mac client for Jira Cloud, built with Tauri, Rust and React.

Fettle is in early development. It can show and search your assigned issues, but not change them yet. The goals, architecture and next steps are in [PLAN.md](PLAN.md).

## Development

Requires [Rust](https://rustup.rs), [Bun](https://bun.sh) and the Xcode Command Line Tools.

```sh
bun install
bun run tauri dev          # desktop app
cargo run -p fettle-cli    # command-line program, see below
bun run test               # interface tests
cargo test                 # Rust tests
```

### Desktop app

The app shows the issues saved by `fettle-cli fetch` (see below) and loads them again whenever its window gets focus.

| Key | Action |
|---|---|
| ↑ ↓ or J K | Move through the list |
| Enter | Open the issue |
| J K | Next or previous issue while one is open |
| Esc | Back to the list |
| Cmd+K | Search |

### Speed

Every action should respond in under 50 ms. `bun run measure` builds the optimized app, fills a temporary database with 5,000 made-up issues, presses keys and waits for the result to be drawn. Each action runs 30 times. The time macOS needs to deliver a real key press is not included. On a 60 Hz screen, about 15 ms means the result was ready for the next frame.

| Action | Median | Slowest |
|---|---|---|
| Move the selection | 14 ms | 15 ms |
| Open an issue | 14 ms | 15 ms |
| Switch to the next issue | 14 ms | 15 ms |
| Back to the list | 13 ms | 14 ms |
| Open the search | 28 ms | 31 ms |
| Search | 14 ms | 15 ms |

Measured on 2026-12-27 on an Apple M5 Pro.

### Command-line program

```sh
cargo run -p fettle-cli login         # check your Jira login and save it
cargo run -p fettle-cli fetch         # load your assigned issues
cargo run -p fettle-cli list          # list them, also offline
cargo run -p fettle-cli search kettle # search by key and summary, also offline
```

`login` asks for your Jira site, email and [API token](https://id.atlassian.com/manage-profile/security/api-tokens) and saves them in the macOS Keychain. Issues are saved in `~/Library/Application Support/dev.sprotte.fettle/fettle.db`.

For scripts, `fetch` uses `FETTLE_SITE`, `FETTLE_EMAIL` and `FETTLE_TOKEN` instead of the Keychain when all three are set.

## Layout

| Path | Purpose |
|---|---|
| `crates/fettle-core` | Jira client, storage and sync |
| `crates/fettle-cli` | Command-line program |
| `src-tauri` | Desktop shell |
| `src` | React UI |

Fettle is an independent project and is not affiliated with Atlassian. Jira is a trademark of Atlassian.
