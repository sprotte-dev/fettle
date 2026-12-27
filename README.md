# Fettle

A fast, keyboard-driven Mac client for Jira Cloud, built with Tauri, Rust and React.

Fettle is in early development and not usable yet. The goals, architecture and next steps are in [PLAN.md](PLAN.md).

## Development

Requires [Rust](https://rustup.rs), [Bun](https://bun.sh) and the Xcode Command Line Tools.

```sh
bun install
bun run tauri dev          # desktop app
cargo run -p fettle-cli    # command-line program
cargo test -p fettle-core  # core tests
```

## Layout

| Path | Purpose |
|---|---|
| `crates/fettle-core` | Jira client, storage and sync |
| `crates/fettle-cli` | Command-line program |
| `src-tauri` | Desktop shell |
| `src` | React UI |

Fettle is an independent project and is not affiliated with Atlassian. Jira is a trademark of Atlassian.
