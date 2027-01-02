<div align="center">
  <img src="src-tauri/icons/source/fettle-icon.svg" width="128" height="128" alt="">
  <h1>Fettle</h1>
  <p>A fast, keyboard-driven Mac app for Jira Cloud. Free and open source.</p>
  <p><a href="https://fettle.sprotte.dev">fettle.sprotte.dev</a></p>
  <p><a href="https://fettle.sprotte.dev/demo/">Try it in your browser</a> with made-up data.</p>
</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/window-dark.png">
  <img src="docs/screenshots/window-light.png" alt="The window of Fettle: a sidebar, a list of issues grouped by status, and an open issue with its fields, description and attachments">
</picture>

- **Fast:** every action takes [less than 50 ms](docs/development.md#speed).
- **Offline:** read, search, edit and comment without a connection.
- **Keyboard first:** most actions take [a single key](docs/manual.md#keys). The mouse works as well.
- **Direct:** no server in between, and your login stays in the Keychain of your Mac.

### Inbox

What others have done, with one row for each issue.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/inbox-dark.png">
  <img src="docs/screenshots/inbox-light.png" alt="The inbox: each row has an issue and a sentence that says who has done what, for example that Sam Potter assigned it to you">
</picture>

### Dashboards

Several lists on one page.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/dashboard-dark.png">
  <img src="docs/screenshots/dashboard-light.png" alt="A dashboard with five lists in two columns">
</picture>

### Boards

Your boards from Jira, and one for every project that has none.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/board-dark.png">
  <img src="docs/screenshots/board-light.png" alt="A board with the columns To do, In progress, In review and Done">
</picture>

### Releases

What is planned, how far it is, and all of its issues.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/release-dark.png">
  <img src="docs/screenshots/release-light.png" alt="A release with its planned date, a bar that shows how many issues are done, and its issues grouped by status">
</picture>

## Install

Fettle is in early development. It needs macOS 26 or later and runs on Macs with Apple Silicon and with Intel.

1. Download [Fettle.dmg](https://github.com/sprotte-dev/fettle/releases/latest/download/Fettle.dmg), open it and drag Fettle into Applications.
2. Open Fettle. macOS refuses, because Fettle has no certificate from Apple yet. Choose "Done".
3. Open System Settings, Privacy & Security, scroll down and choose "Open Anyway" next to Fettle. macOS asks for the password of your Mac. This is only needed once.
4. Log in with your Jira site, your email and an [API token](https://id.atlassian.com/manage-profile/security/api-tokens) without scopes.

Fettle looks for new versions once a day and [installs them](docs/manual.md#updates) when you want.

### Build it yourself

You need [Rust](https://rustup.rs), [Bun](https://bun.sh) and the Xcode Command Line Tools:

```sh
git clone https://github.com/sprotte-dev/fettle
cd fettle
bun run install-app
```

To update, quit Fettle, then run `git pull` and the last line again.

## More

- [Manual](docs/manual.md): all keys and features, the command line and updates
- [Development](docs/development.md): running, testing and measuring Fettle
- [Plan](PLAN.md): goals, architecture and next steps

[MIT license](LICENSE), except for the [fonts of the marketing page](site/public/fonts/OFL.txt). Fettle is not affiliated with Atlassian. Jira is a trademark of Atlassian. The issues and people in the pictures are made up.
