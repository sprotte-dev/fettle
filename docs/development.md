# Development

```sh
bun install
bun run app                # desktop app
bun run demo               # the same with made-up data, without login and network
cargo run -p fettle-cli    # command-line program, see the manual
bun run test               # TypeScript tests
bun run lint               # oxlint, `bun run lint --fix` corrects what it can
bun run format             # oxfmt
cargo test                 # Rust tests
```

Most TypeScript tests use the whole window with a made-up backend (`src/testing.tsx`). `src/commands.test.ts` compares the calls in `src/backend.ts` with the commands in `src-tauri/src`, because nothing else notices when their names or arguments differ. `.oxlintrc.json` says why some rules are off. Lint and formatting also cover `site`, the tests do not. The marketing page has its own dependencies and commands, see `site/README.md`.

Versions in development never touch the data of the installed app. They have their own database and login, and every Git worktree has its own again. `bun run app` also picks a free port, so several versions can run at once.

Linked worktrees now use their full path to keep their logins and databases separate. If you have drafts or queued changes from the older folder-based ID, quit other development copies first. Run `bun run app --recover-worktree` from the original worktree to open the old data and finish those changes. Worktrees with the same folder name could share that login, so check the site and user before sending anything. Normal launches leave the old data in place.

GitHub Actions runs the tests, format and lint checks and a debug build for every pull request and every push to `main`. The Mac job uses GitHub's free Macs, and often none is available. It therefore only runs for pull requests that change code for macOS, and on `main` after every change to Rust. If it never started, run it again. When `site` changes, it also checks and builds the marketing page.

## Windows

To try a change on a Windows PC, open its run of the workflow "CI" on GitHub and download the artifact `fettle-windows-debug`. It has an installer for "Fettle Dev", which stays apart from an installed Fettle, and `fettle.exe`, which runs without being installed. With made-up data, in PowerShell:

```powershell
$env:FETTLE_DEMO = "1"
.\fettle.exe
```

The scripts for `bun run app` and `bun run demo` are for the Mac. To build on Windows, install Rust with the Visual Studio C++ build tools and Bun, then run `bun install` and `bunx tauri dev`.

The installer comes from Tauri's template for NSIS. It needs no administrator and puts Fettle into `%LOCALAPPDATA%\Fettle`, next to the folder with the data. `src-tauri/installer.nsh` adds what the uninstaller has to clean up. Only this artifact uses it, because users get Fettle from the Microsoft Store.

### The package for the Microsoft Store

`bun scripts/pack-msix.js target/release/fettle.exe target/Fettle.msix` packs a built Fettle on Windows, with `src-tauri/msix/AppxManifest.xml`. The Store signs it, so it needs no certificate. In a package, a few things are different:

- Windows moves the data to `%LOCALAPPDATA%\Packages\<package>\LocalCache\Local\dev.sprotte.fettle` and deletes it with the app. Fettle uses this path itself, because other programs cannot find files under the normal one.
- Notifications belong to the ID of the package. Name and icon come from the manifest.
- The Store does the updates. Fettle does not look for any, because the build has no key for them.
- The Store accepts no version that starts with 0, so the package counts one higher: 0.6.0 becomes 1.6.0.

Windows only installs a package with a signature. To try one without the Store, sign it with a certificate of your own for the `publisher` in `scripts/pack-msix.js` that this PC trusts, and use `--dev`, which gives the package a name of its own. Build Fettle without `FETTLE_APP_ID` for that, because this ID decides which login it uses.

## Linux

Nobody gets Fettle for Linux yet, but it builds and runs there, and CI keeps it that way. Besides Rust and Bun, it needs `build-essential`, `pkg-config`, `libwebkit2gtk-4.1-dev` and `lsof` (the names on Debian and Ubuntu). Then `bun run app` and `bun run demo` work as on the Mac. `fettle-core` and `fettle-cli` need none of these libraries:

```sh
cargo test -p fettle-core -p fettle-cli
```

The data is in `~/.local/share` and `~/.cache`, or where `XDG_DATA_HOME` and `XDG_CACHE_HOME` say. Only the user can read it. The login needs a desktop with a keyring, such as GNOME Keyring or KWallet. Without one, set `FETTLE_SITE`, `FETTLE_EMAIL` and `FETTLE_TOKEN`. What is missing is in the [plan](../PLAN.md#linux).

WebKitGTK draws the window in one of two ways, and they differ in details such as what lies on top of what. Check changes to scrolling, dialogs and menus in both: the second one is `WEBKIT_DISABLE_DMABUF_RENDERER=1 bun run demo`, which people use when their graphics driver causes problems.

Closing the window keeps Fettle running if the desktop has a tray (`src-tauri/src/window/linux.rs`). KDE and Ubuntu have one, GNOME on its own does not, and closing the window quits Fettle there. On GNOME, the icon opens its menu with a click and Fettle with a double click. Ctrl+Q always quits.

On Wayland, a window only comes to the front with a token from the desktop. Programs that the user starts from the desktop get one, those from a terminal often do not. When Fettle is already running, the second one hands over its token and ends.

## Updates

Fettle finds new versions through `latest.json` of the latest release on GitHub (`src-tauri/src/commands/updates.rs`, `src/setup/updates.ts`). It only looks when `plugins.updater.pubkey` has a key. `tauri.conf.json` has none, so versions in development and self-built ones never look. Only the build of a release adds the key, with `--config src-tauri/release.conf.json`. The window has no permission for the updater itself.

To try an update without a release, use a throwaway key, an identifier of its own and made-up data, never the installed app:

1. `bunx tauri signer generate -w <folder>/test.key --ci -p ""` creates the key.
2. Build two versions with `bunx tauri build --debug --bundles app --config <file>`. The file sets `version`, `productName`, `identifier`, `bundle.createUpdaterArtifacts` and, in `plugins.updater`, `pubkey`, a local address in `endpoints` and `dangerousInsecureTransportProtocol`. `FETTLE_APP_ID` has to be the same as the identifier, and `TAURI_SIGNING_PRIVATE_KEY` contains the key. `dangerousInsecureTransportProtocol` must never get into a release.
3. Serve `latest.json` with `version`, `notes` and, under `platforms`, the `url` and `signature` (the content of the `.sig` file) for `darwin-aarch64`.
4. Put the older version into Applications and start it with `open --env FETTLE_DEMO=1`.

On Windows, build with `--bundles nsis`, sign the installer itself with `bunx tauri signer sign --app-version <version>`, and name the platform `windows-x86_64`. The installer starts the new version without the variables of the old one, so set `FETTLE_DEMO` for the whole user.

Fettle asks once a day, and after a failure again within an hour. To make it ask again, delete the folder of the test identifier in `~/Library/WebKit`.

## Releases

1. In a pull request, raise the version in `Cargo.toml`, run `cargo update --workspace` and describe the news in `CHANGELOG.md`. Fettle shows this text before the update on the Mac, and it is also the text for the Store: say "On the Mac" or "On Windows" where it matters.
2. After the merge, start the workflow "Release" (`.github/workflows/release.yml`) on `main`. When the Mac app is built, GitHub asks for an approval, because the next job gets the key for updates.
3. The result is a draft. Download `Fettle.dmg` from it with a browser and try it. If something is wrong, fix it and start the workflow again: it replaces the draft.
4. Publish the draft. Only this creates the tag, and Fettle offers the update from then on. GitHub can name the previous release for about two minutes longer, and until then "Check now" says "This is the latest version".
5. For Windows, download the artifact `microsoft-store` from the run of the workflow and upload `Fettle.msix` in [Partner Center](https://partner.microsoft.com/dashboard). Microsoft checks it before users get it.

Never withdraw a published release: installed versions do not go back. Publish a better one instead.

## The log

People publish the log when they report a problem (`crates/fettle-core/src/log.rs`). It therefore takes only fixed texts, numbers and the known parts of an address, never a text that is cleaned afterwards:

- An error gets in as a `Cause`, which has no text. A new kind of error needs a `From` for it. Never put the message of an error, a path or an ID into the log.
- Requests to Jira go through `execute` in `jira.rs`, which logs them. An address that comes from Jira, such as the one of a file, is not ours and does not get in at all. A part of an address that is not in `KNOWN_PARTS` appears as `*`, so add the new ones of an endpoint there.
- The window sends the kind of an error and the places in its own files (`src/shared/errors.ts`), and Rust checks both once more.

`crates/fettle-core/tests/log.rs` lets everything fail with secrets in it and compares every line.

## Speed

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
| Select one more, 100 in total | 14 ms | 16 ms |
| Open the people for 100 selected issues | 15 ms | 17 ms |
| Assign 100 selected issues | 41 ms | 43 ms |
| Scroll during a sync | 14 ms | 15 ms |

Measured on 2026-12-28 on an Apple M5 Pro, the three rows with 100 issues on 2027-01-01.

## Layout

| Path | Purpose |
|---|---|
| `crates/fettle-core` | Jira client, storage, sync, unsent changes and demo data |
| `crates/fettle-cli` | Command-line program |
| `src-tauri` | Desktop shell |
| `src` | React UI: `shell` (window, sidebar, search), `setup` (login, settings), `lists`, `board`, `issue`, `create` and what they share |
