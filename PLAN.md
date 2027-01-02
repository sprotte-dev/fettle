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
- **The Jira login** (site, email and API token) is in the macOS Keychain, the Windows Credential Manager or the keyring of a Linux desktop (service `dev.sprotte.fettle`, versions in development use their own). `logins.rs` knows how several are saved: the one for `fettle.db` stays where an older version looks for it. On the Mac, all others are in the same item, on Windows and Linux each in an entry of its own. The token never reaches the UI, the database, logs or git.
- **The database** is `~/Library/Application Support/dev.sprotte.fettle/fettle.db`, on Windows `%LOCALAPPDATA%\dev.sprotte.fettle\fettle.db` and on Linux `~/.local/share/dev.sprotte.fettle/fettle.db`.
- **The list of accounts** is `accounts.json` next to it (`accounts.rs`). It says which account has which database, whether it is logged in, and which one was shown last, without an email address or a token. The first account has `fettle.db`, every other one gets a numbered file (`fettle-2.db`) that keeps the name of its owner in `settings`, also after logging out. The app opens the database of an account when a command names it for the first time, each behind its own lock (`src-tauri/src/local_store.rs`). Nobody can have a second account yet, see [#186](https://github.com/sprotte-dev/fettle/issues/186).

Planned layout (a Cargo workspace):

| Path | Purpose |
|---|---|
| `crates/fettle-core` | Jira client, storage, sync. Knows nothing about Tauri. |
| `crates/fettle-cli` | Command-line program for steps 1 and 2 |
| `src-tauri` | Thin desktop shell around `fettle-core` |
| `src` | React UI |

## Steps

Each step is usable on its own. Steps 1 to 5 are done, [the road to daily use](#the-road-to-daily-use) follows.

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

## The road to daily use

Steps 1 to 5 built the base: fast, local, safe to edit offline. Steps 6 to 8 make Fettle good enough to replace the browser. Tracks with a letter run at the same time, each in its own worktree and pull request.

```text
Step 6: Base     6A Installed app -> 6B Contract -> 6C Data | 6D Window
Step 7: Work     7A Jira data | 7B Lists | 7C Board | 7D Issue page   ->  try it out
Step 8: Replace  8A Create | 8B Content | 8C Writing | 8D Your setup  ->  a week of real work
Step 9: Inbox    9A Inbox | 9B Dashboards  ->  the rest is decided by that week
```

### Step 6: Base

Nothing here is a big new feature. It lets the tracks of step 7 work without blocking each other.

**6A Installed app** (first)

- [x] `bun run install-app` builds Fettle and puts it into /Applications, so that daily use no longer runs in the checkout where agents work. It also installs the CLI, which is still needed for the login.
- [x] Development versions, including the CLI, use their own app ID, database folder, Keychain item and port. They never touch real data, and several can run at once.

**6B Contract** (short, by the coordinating agent)

- [x] Migration 5, tested with a filled version 4 database including waiting and rejected changes. It only adds, keeps the `sync` row, fills the lists "My issues" and "Current sprint" from the saved issues, and makes the next sync a full one.
- [x] New for issues: type, labels, parent, due date, reporter, created, project, priority ID. New tables: lists and their issues, projects, boards, priorities, labels, drafts.
- [x] A status change can carry a resolution, because the work Jira requires one to finish an issue. A transition says which fields it requires and which resolutions are possible.
- [x] All types, commands and events of steps 6 and 7 in `backend.ts` and Rust. They always read the database, so later tracks only fill it. The old commands stay until 6D is merged.
- [x] Demo mode: a development version whose database is filled with made-up data, without login or network. It includes the hard cases: details not loaded, a list that is loading or has failed, board columns with several statuses or none, a rejected change.

**6C Data** (Rust)

- [x] The sync loads the new fields
- [x] Every issue records which version its details belong to. "Not loaded" is never the same as "empty", and loading a list never erases details. A field can be edited once its own value is loaded: a card can move without the description. After an offline upgrade, saved issues stay readable and only the new fields wait for the first sync.
- [x] An issue stays saved while a list, a waiting or rejected change, a draft or an open view needs it. The list "Recently opened" keeps the last 50 issues found by search, key or link.
- [x] After a switch to another Jira account, everything loaded from Jira is cleared, because two sites can use the same issue IDs. Changes, drafts and chosen projects are kept per account and work again after switching back.
- [x] `Edit` also covers summary, description, priority, labels, due date and parent, everywhere: queue, overlay and conflict check. The stored format of the first three stays.
- [x] The value from the moment editing began decides whether there is a conflict, also for drafts after a restart. Labels are kept as additions and removals, and several label edits add up. A rejected text is never thrown away.
- [x] Queue rows are matched by a revision number. Matching them by their JSON text would repeat a row forever once the format changes.
- [x] An answer that Jira sent before a change can never undo that change. From then on, answers with an earlier update time are ignored. After sending, Fettle also loads the issue once more.
- [x] Commands read one list instead of all issues, and the sync event names what changed
- [x] Split by feature: `jira/`, `sync/{load,send}.rs`, `store/{issues,lists,queue}.rs`, `commands/{lists,board,issue}.rs` and the simulated Jira of the tests

**6D Window** (UI, against demo data)

- [x] Sidebar, routes, and the issue as a side panel next to a list or board
- [x] One registry of actions (name, key, when allowed) for keyboard, right-click menu, tooltips and Cmd+K
- [x] Shared parts, built once: popover, right-click menu, tooltip, pickers for status (with the resolution when Jira requires one), person and priority, issue preview, filter bar with one filter function
- [x] Split by feature, including tests and styles: `src/{shell,lists,board,issue,shared}`

**Done when:** everything from steps 1 to 5 works in the installed app, a version 4 database with unsent changes survives the upgrade, also when started offline, and two demo versions run side by side.

### Step 7: Projects, board, editing, mouse

Every UI track brings its own mouse support: hover, click, right-click menu, and tooltips that show the key.

**7A Jira data** (`sync/{lists,lookup}.rs`, `store/lists.rs`, `jira/{search,board}.rs`, `commands/{lists,board}.rs`, `src-tauri/src/sync.rs`). It also loads the details of single issues.

- [x] What to choose from: all projects, their boards, priorities, labels
- [x] Chosen projects load light, meaning only what a list shows: everything open plus 30 days of finished issues, newest first, at most 5,000 per project with a notice. My issues and the current sprint load completely, for working offline.
- [x] Details of a light issue load when it is opened or previewed, or when its status picker opens. They stay saved.
- [x] First the complete ID list, then blocks of 100, four at a time. Loading continues after an interruption, and edits go out in between.
- [x] Every list has its own state. Issues leave a list only after a complete ID list. A list that fails never affects the others.
- [x] The visible list syncs every minute, others every 10 minutes, a daily full load in blocks
- [x] Boards: columns, the saved filter plus the kanban sub-filter in board order, for Scrum the active sprints of this board with all their issues, for Kanban only finished issues of the last 14 days. Cards load light plus their allowed status changes, at most 1,000 with a notice. The limit only shortens the first column.
- [x] Status changes with the fields they require. A form without required fields no longer counts as needing the browser. Jira names the fields only for single issues, so they are looked up ahead for the user's own issues and on demand for others.
- [x] Find in all of Jira, and open an issue by key or link
- [x] Check a team-managed project: lists, subtasks and creating issues work. The test site has no team-managed project with a board, so that part is not checked.

**7B Lists** (`src/lists`, `src/shell`)

- [x] Choose projects (Cmd+P). The sidebar shows them with their issues and boards.
- [x] Filter (F) by status, assignee, priority, type, label and text. Sort and group (V), remembered for each list.
- [x] Cmd+K: saved issues at once, then results from all of Jira. Accepts keys and links.
- [x] Click the status, priority or person in a row to change it. Preview with Space and on hover, which reacts only to real mouse movement.

**7C Board** (`src/board`)

- [x] Columns and cards, only visible cards rendered, with the shared filter bar and preview
- [x] Move with the arrows, move the card with Shift+arrows, or drag it. Dragging uses pointer events, because Tauri intercepts HTML5 drag and drop, and the card may leave the rendered area.
- [x] While dragging, columns that Jira does not allow are dimmed, several possible statuses open a choice, and updates wait. The card moves at once.
- [x] Scrum boards: choice between several active sprints, and a message when there is none
- [x] Only the column counts. Jira decides the position until ranking exists.

**7D Issue page** (`src/issue`, `change.rs`, `store/queue.rs`, `sync/send.rs`, `jira/edit.rs`, `commands/issue.rs`)

- [x] Click or key for every field: summary, status, priority, assignee, labels, due date, parent
- [x] Description as text when it is empty or survives the conversion to text and back unchanged. Otherwise "Edit in Jira" until 8C.
- [x] If Jira refuses a status change because the resolution is missing, Fettle asks for it. (7A already sends it with the status.)
- [x] Copy key and link, open in Jira
- [x] Unfinished texts survive closing the issue and the app

**Merge order:** 7A, 7D, 7B, 7C, then one check of the whole app.

**Done when:** Tony can choose a project, filter it, move a card on a Kanban and a Scrum board with mouse and keyboard, preview an issue on hover, use the right-click menu, finish an issue that requires a resolution, and edit every listed field on the test site. Every action stays under 50 ms with 10,000 saved issues, also during a sync.

### Step 8: Fewer trips to the browser

- [x] The coordinating agent first adds the tables this step needs and separates showing comments from writing them.

**8A Create** (`src/create`, `jira/create.rs`, `commands/create.rs`)

- [x] Create an issue with N: project, type, summary, description with formatting and mentions, assignee, priority, labels, parent, also for subtasks. Needs a connection.
- [x] Types with required fields that Fettle cannot fill in open the project in Jira. A link to the filled create page is not documented for Jira Cloud.
- [x] An unfinished new issue survives closing the dialog and the app (table `settings`).

**8B Content** (`src/issue/{Comments,Attachments,Links}.tsx`, `src/shared/RichText.tsx`, `jira/files.rs`, `commands/files.rs`)

- [x] Images in descriptions and comments
- [x] Attachments: see, open and add
- [x] Linked issues and subtasks (column `issue_details.content`)
- [x] All comments instead of the latest 20
- [x] Pictures of people, with their initials until one is loaded (`src/shared/Avatar.tsx`, table `pictures`)

**8C Writing** (`src/editor`, `src/issue/{CommentForm,Description,useText}.tsx`, `change.rs`, `sync/send.rs`)

- [x] Rich text for descriptions and comments with @mentions. Parts Fettle does not know are kept unchanged.
- [x] A clear hint when customers can see a comment. Only the team can, unless the user chooses otherwise.

**8D Your setup** (`src/setup`, `credentials.rs`, `commands/setup.rs`, `sync/lists.rs`, `scripts`)

- [x] Login and settings in the app. Switching the account closes open issues.
- [x] Saved filters (table `views`) and Jira's own filters (table `filters`) in the sidebar
- [x] A stable signature with a certificate of your own, so that macOS does not ask about the Keychain again. Every update needs the password of the Mac once.

**After trying it out**

- [x] A board for every project, with one column per status (column `projects.statuses`). Jira offers boards to other apps only for software projects.
- [x] Hide columns of a board (`src/board/useHiddenColumns.ts`), because the work Jira has more of them than needed. The choice is kept per account and board in the window's storage, like the order of a list, so the database stays the same.
- [x] Collapse groups of a list (`src/lists/useCollapsed.ts`), so that a long backlog is out of the way. The choice is kept like the hidden columns.

**Done when:** a week of real work needs the browser only for exceptions, and every exception is written down.

### Step 9: decided by that week

**9A Inbox** (`src/inbox`, `inbox.rs`, `sync/inbox.rs`, `store/inbox.rs`, `jira/history.rs`, `notifications.rs`)

- [x] One row per issue for everything that others have done (table `events`), with what is meant for the user first
- [x] Read and unread per account, also after a restart, and marks for new comments inside the issue
- [x] Notifications of macOS for mentions and new assignments only, and the number of unread issues on the Dock icon
- [x] From a row or a notification straight to the comment it is about, which the preview shows as well (`src/issue/useSpot.ts`)
- [x] Closing the window keeps Fettle running, so that notifications still arrive (`window.rs`)

**9B Dashboards** (`src/dashboards`)

- [x] Several lists on one page, in two columns that the user arranges with the mouse or the keyboard (setting `dashboards`)
- [x] All lists on the screen sync every minute, not only one
- [x] A dashboard can be the page that Fettle starts with

**9C Order of the statuses** (`src/lists/{statusOrder,useStatusOrder,StatusOrderDialog}`, `store/statuses.rs`)

- [x] A better default than the alphabet: the columns of the boards from Jira, then the age of a status. A backlog counts as open, also when Jira says that it is in progress.
- [x] The user can put the statuses in order with the mouse or the keyboard, once for all lists, filters and boards of projects (setting `statusOrder`)

**9D History** (`src/issue/{Activity,Change,useHistory}`, `jira/history.rs`)

- [x] Who has changed what in an issue, on its own or in one order with the comments. It is loaded when the user wants to see it and is not saved.

Candidates: ranking, backlog and sprint planning, changing several issues at once, creating issues offline.

### Step 10: All fields

Every field of Jira, including custom fields such as a reviewer or a QA engineer. Fettle knows the types of fields, never single fields: people, choices, texts, numbers, dates, versions and so on. What it cannot show or change safely says so and leads to Jira.

**10A Show** (`fields.rs`, `jira/fields.rs`, `src/issue/MoreFields.tsx`, column `issue_details.content`)

- [x] The issue page shows all filled fields with their names in Jira, people first. Empty ones appear on request.
- [x] They load with the issues of the user and the current sprint, for all others when an issue is opened. Lists stay as small as they are.

**10B Change** (`change.rs`, `sync/send.rs`, `jira/edit.rs`, `store/fields.rs`, `src/shared/valuePickers.tsx`)

- [x] Change every field whose type Fettle knows with the mouse or the keyboard, also offline, with the same rules for conflicts as before
- [x] Fields with several values send what was added and removed, so that the additions of others stay
- [x] Choices and rights come from Jira for every issue, and the choices of a project and type are saved for work without a connection

**10C Forms** (`create.rs`, `jira/create.rs`, `src/shared/FormFields.tsx`, `src/shared/StatusForm.tsx`, `src/shared/ValueInput.tsx`)

- [x] Fill in required fields when creating an issue, and optional ones on request
- [x] The same for status changes that require more than a resolution. Fettle only asks for what the issue does not have yet, because Jira keeps the rest. The fields belong to the change of the status, take part in the conflict check and are sent on their own when the status does not ask for them.
- [x] The form also offers the optional fields that Fettle can fill in and the issue does not have yet. A status that requires nothing, or only a resolution, does not show the form unasked: "More fields" (Shift+Enter) in the picker opens it.

**10D Find** (`store/list_fields.rs`, `sync/lists.rs`, `src/shared/{listFields,filter}.ts`, `src/lists`, `src/board`)

- [x] Choose fields that lists and boards know (setting `listFields`), once for all lists. Only these load with every list, into `others` of the column `issues.fields`, so the database stays the same. A missing value is not loaded yet, and `null` is empty.
- [x] Filter, group and sort by them, and show them in rows and on cards. A click there changes them.

**10E Inbox** (`sync/inbox.rs`, `inbox.rs`)

- [x] Being entered in a field for people, such as a reviewer, appears under "For you", with a notification. One search covers all of these fields.
- [x] Changes of the fields that the user has chosen for lists appear under "Also changed". All other fields stay out, because they would only be noise. An issue with the user in one of the chosen fields counts as followed.

**Done when:** Tony can find everything they review, change the reviewer and the QA engineer, and create an issue in every project of the test site without opening the browser.

### Step 11: Several things at once

Work on several issues and lists at the same time, without losing the place in any of them. One pull request each, in this order.

- [x] **11A Full view:** an issue can cover its list, with the fields next to the texts. The layout follows the width of the page, not of the window, so that it also fits into half of a split.
- [x] **11B Back and forward:** following a link to another issue no longer loses the first one, and going back finds the place in it
- [x] **11C Tabs:** issues and lists in tabs, which come back after a restart. The bar only appears with a second tab.
- [x] **11D Split view:** a tab can hold two of them side by side. The keys belong to the one that is active.

**Done when:** two issues can be compared, and a third one stays open meanwhile, without the browser.

### Rules for parallel work

- Every track works in its own worktree with demo data and changes only its own files. The coordinating agent owns everything shared, including database migrations. Additions to shared files stay small and are named in the pull request.
- Before a merge: deslop, /simplify, one review, screenshots, green CI. The coordinating agent merges.

## Releases and updates

Until now, everyone has to build Fettle. The goal: download it, drag it into Applications, start it. After that, Fettle finds new versions itself and installs them when the user wants to. The login, the saved issues and unsent changes stay.

**Status:** decided by Tony on 2026-12-29: releases start without an Apple account, the account comes before the download button on the website, and Fettle looks for updates once a day. Points marked "Tony decides" are open. The key of the updater exists since the same day. The first release is 0.2.0, published by Tony on the same day. There is no certificate from Apple yet.

### The signature

macOS treats a download by who has signed it. Checked on 2026-12-29 for macOS 27:

| | Without an Apple account | With one (99 USD a year) |
|---|---|---|
| First start | macOS [refuses](https://support.apple.com/en-us/102445). The user has to open System Settings, Privacy & Security, click "Open Anyway" within an hour and enter their password. The Control-click of earlier versions [no longer works](https://developer.apple.com/news/?id=saqachfa). | One question: open this app from the internet? |
| Update by Fettle | Works, because Tauri's updater checks [its own signature](https://v2.tauri.app/plugin/updater/). The update from 0.2.0 to 0.3.0 on macOS 27 went through. | Works |
| Login after an update | macOS asks for the password of the Mac, after every update | No question |
| Name that macOS shows | None | The legal name. Apple only accepts a one-person business [as an individual](https://developer.apple.com/support/enrollment/). |

The last but one row is about the Keychain. It notes for each login which programs may read it: those of a team with an Apple certificate, or else exactly one build. "Always Allow" only adds the build that has asked. A self-made certificate does not help, as `bun run install-app` already shows with its question for the password. Another Tauri app has [traced this](https://github.com/sunerpy/voltip/pull/38) to Apple's source code and avoids the question for free: the old version hands the login to the new one while it restarts. That is a lot of security-critical code for one missing certificate, it does not help when somebody installs a version by hand, and the first start stays as bad as it is.

**Decision:** free at first, while only few people use Fettle. An app that asks for an API token should not greet everyone with a security warning, so the account comes before the website offers the download. The next version is then signed with it, macOS asks about the login one last time, and no data moves. There is no cheaper way: Apple's [fee waiver](https://developer.apple.com/help/account/membership/fee-waivers/) excludes individuals and one-person businesses.

If the membership ends, installed versions [keep working](https://developer.apple.com/support/certificates/), only new ones cannot be signed. Apple says that the certificate [must be renewed every year](https://developer.apple.com/news/?id=w4atic4c), and that a new one has to come from the "G2 Sub-CA".

### How a release happens

1. A pull request raises the version in `Cargo.toml` and describes the news in `CHANGELOG.md`, in words for users.
2. After the merge, somebody starts the workflow "Release" on GitHub. It builds the app, waits for Tony's approval, signs the update and creates a **draft** that only the team can see. Later, it also has Apple check the app.
3. Tony tries the draft and publishes it with one click. Only then do the tag and the public download exist, and Fettle offers the update. Before that, everyone with a GitHub account can already get the files from the page of the run, because the repository is public.

- **One download for all Macs:** a universal `.dmg` for Apple Silicon and Intel. macOS 27 only runs on Apple Silicon, but Intel Macs with macOS 26 are still in use. It costs a larger file and a longer build, and nobody has to know which chip they have. The Intel half has been started with Rosetta, not on a real Intel Mac. Fettle needs macOS 15. Checked on 2027-01-02 with 15.7.7 and 15.8.5 in virtual machines on Apple Silicon ([#188](https://github.com/sprotte-dev/fettle/issues/188)). Apps on macOS 15 keep the WebKit of Safari 18.6, even after an update to a newer Safari, so the window cannot rely on anything newer.
- **Windows comes from the Microsoft Store:** the workflow also builds `Fettle.msix` for x64, which Windows on ARM can run as well. It is not part of the draft: Tony uploads it to the Store by hand. If its build fails, the Mac release still goes ahead.
- **One version number:** in the `Cargo.toml` of the workspace. Everything else takes it from there. The first release is 0.2.0, because 0.1.0 is what people have built themselves.
- **Secrets** belong to a GitHub environment "release" that only works on `main` and that Tony has to approve for each run. The workflow has no other trigger than the button, so pull requests and forks never get near it. The job with the secrets runs none of the code that the app is made of and cannot write to the repository. No job uses a cache that others could have filled.
- **`fettle-cli` is not part of the download.** It would be a second program with its own Keychain question. Whoever needs it can still build it.

### How Fettle updates itself

- Fettle asks GitHub for `latest.json` of the latest release once a day, and after a failure again within an hour. A new version appears as one quiet line in the sidebar. A click shows the news and "Update and restart". Nothing is installed without that click.
- Asking GitHub, checking the signature and installing run in Rust. The window gets commands of our own and no permission of the updater, and the address is fixed in the app.
- The request contains the name "Fettle" and, as with every request, the IP address. Nothing about the user, their Jira or their version of Fettle. A setting turns the check off. The privacy policy of the website has a section about this request.
- Before an update, Fettle saves unfinished texts. While a file is uploading, it does not install the update and says so.
- If Fettle cannot replace itself, it says so and links to the download. If macOS runs it from a hidden, read-only place, as it does with a new download that nobody has moved, it asks the user to move it to Applications.
- Only the download looks for updates. The workflow adds the public key when it builds, with `--config src-tauri/release.conf.json`. It never goes into `tauri.conf.json`, because then versions in development and self-built ones would look too.

**The key of the updater:** every update carries a signature that installed versions check. If its private key gets lost, they never accept an update again, and everyone has to download Fettle by hand. It therefore exists twice: as a secret on GitHub, which nobody can read back, and with its password in Tony's password manager.

### The database

- A new version upgrades the database at its first start. Either the whole upgrade works or nothing changes.
- Before that, Fettle makes a copy next to it (`fettle.before-update.db`), one at a time. Logging out or switching the account deletes it, because it contains issues.
- An older version cannot open a newer database and says so. The updater never installs an older version, and a bad release is followed by a better one instead of being withdrawn. Going back by hand works with the copy, without what has changed since. The copy is from the last update that tried to change the database, which can be several versions ago. Only versions that know its format can open it.

### From the self-built app to the download

The workflow builds with `FETTLE_APP_ID=dev.sprotte.fettle`, like `scripts/install-app.sh`. Without it, the download would use the data of versions in development. With it, it finds the same database and login. Quit Fettle, drag the new app over the old one, and choose "Always Allow" when macOS asks about the login. Without an Apple certificate, it asks again after every update. Unsent changes stay. `bun run install-app` remains for everyone who builds Fettle.

### Steps

- [x] One version number, and a copy of the database before every upgrade
- [x] The updater, tested from one version to the next with its own identifier, a throwaway key and made-up data
- [x] The workflow for releases, tested up to a draft
- [x] Key of the updater, environment "release"
- [x] Section about updates in the privacy policy
- [x] First release, after Tony has approved it
- [x] README, manual and development docs, after the download exists
- [x] The first update from GitHub, from 0.2.0 to 0.3.0
- [ ] Tony: Apple account and certificate. Then a signed release and the button on the website.

**Done when:** with the certificate, a Mac that has never seen Fettle runs it after a download without Terminal and System Settings, and the next version arrives with one click, with the same login, issues and unsent changes.

## Windows

Same codebase, in three steps. Code for only one system lives in files named `mac.rs`, `windows.rs` or `linux.rs`, and in `mac_menu.rs`. Don't build Mac paths or key names into new features.

**It runs**

- [x] Store the Jira login in the Windows Credential Manager
- [x] Keep the database and files in `%LOCALAPPDATA%`. The Mac paths stay the same.
- [x] Let the window load the app and its images, which have other addresses on Windows
- [x] Attachments: file names that Windows allows, and the mark that a file comes from the internet
- [x] Build and test on Windows with GitHub Actions. Every run has a `fettle.exe` to try.

**It feels right**

- [x] Keep running in the tray after the window is closed, and start only once
- [x] Notifications that open an issue, and the number of unread issues on the taskbar and the tray icon
- [x] Open Fettle after the login to the computer, as a setting that is off at first, also on the Mac
- [x] Texts that say "Keychain", "Finder" or "this Mac"
- [x] Decide between the title bar of Windows and one of our own: it stays the one of Windows, in the colors of Fettle's theme
- [ ] Check layout, rich text, scrolling and the 50 ms target on a real Windows PC, because Windows renders with WebView2 instead of WebKit

**It ships**

- [x] Installer, updates and the release workflow, tried from one version to the next on GitHub's Windows with made-up data
- [x] Tony decides on code signing: the Microsoft Store
- [x] The package for the Store, tried on GitHub's Windows with made-up data
- [x] Account in Partner Center and the name "Fettle"
- [ ] Page in the Store: description, screenshots, a demo account on the test site for Microsoft's check
- [ ] First release in the Store, public right away. Then README and website.
- [x] Tony tries it on a real PC

### The signature on Windows

**Decision:** Fettle for Windows comes from the Microsoft Store. Microsoft signs it, which costs nothing, and it is the only way without a [warning](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation) before the first start.

What it means:

- Fettle is packed as MSIX, and the Store updates it. Microsoft checks every version first.
- The first submission is public, without a private test before. A public app [cannot become private](https://learn.microsoft.com/en-us/windows/apps/publish/publish-your-app/msix/visibility-options) later.
- The Store [accepts no version that starts with 0](https://learn.microsoft.com/en-us/windows/apps/publish/publish-your-app/msix/app-package-requirements), so the package counts one higher: 0.6.0 becomes 1.6.0.
- A [workflow could upload updates](https://learn.microsoft.com/en-us/windows/apps/publish/msstore-dev-cli/github-actions), but only after the first version is public and with another account at Microsoft (Entra). Until then, Tony uploads the package.
- A few PCs with Windows 10 lack WebView2, which Fettle needs. A package cannot install it.

The other ways, checked on 2026-12-30:

| Way | Cost | Why not |
|---|---|---|
| None | Free | Windows says "Windows protected your PC", and "Run anyway" is behind "More info". Every version starts again without a reputation. Where [Smart App Control](https://support.microsoft.com/en-us/topic/what-is-smart-app-control-285ea03d-fa88-4d56-882e-6698afdb7003) is on, Fettle may not start at all. |
| [SignPath Foundation](https://signpath.org/terms) | Free for open source | Only for projects that have already released what it signs, and it has [turned down](https://github.com/wslkit/skrog/issues/358) others that few people know |
| [Certum Open Source](https://shop.certum.eu/open-source-code-signing-on-simplysign.html) | About 49 EUR | The warning stays until enough people have installed Fettle, which can take weeks and hundreds of installs |
| [Azure Artifact Signing](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart) | About 10 USD a month | The same warning. Individuals only in the USA and Canada |

The installer (`Fettle-Setup.exe`) and its updates work, but nobody gets them. They stay for trying changes from CI, and in case the Store does not work out.

**Done when:** all tests pass on both systems, and the "Done when" checks of steps 1 to 5 also pass on Windows.

## Linux

The same three steps as for Windows. The second and the third one start after the first release in the Microsoft Store.

**It runs**

- [x] Store the Jira login in the keyring of the desktop (Secret Service)
- [x] Keep the database and files where the XDG Base Directory Specification puts them
- [x] Start only once, and use Ctrl, the title bar and the words of the system
- [x] Build and test on Linux with GitHub Actions
- Until the next step, closing the window quits Fettle, and there are no notifications.

**It feels right**

- [ ] Keep running in the tray after the window is closed. Tauri only reports clicks on the icon with its feature `linux-ksni`. GNOME shows no tray without an extension, so a second start has to bring the window back.
- [ ] Notifications that open an issue, and the number of unread issues where the desktop can show it
- [ ] Open Fettle after the login to the computer
- [x] The scroll bar of a list shines through dialogs on top of it
- [ ] Check layout, rich text, scrolling and the 50 ms target on real PCs, at least with GNOME and KDE, because Linux renders with WebKitGTK. Attached PDF files open on Ubuntu 24.04, but not every distribution may include the viewer.

**It ships**

- [ ] An AppImage with updates, built on an old distribution so that it also runs there
- [ ] README, website and privacy policy

## Not planned

- OAuth: it needs a small backend to protect the client secret, the admins of a site see it as a connected app and can block it, and all users would share one request limit
- Managing Jira: workflows, boards, permissions

## Jira details to remember

- The older `/rest/api/3/search` endpoint [has been removed](https://confluence.atlassian.com/display/JIRAKB/Run+JQL+search+query+using+Jira+Cloud+REST+API), although many tutorials still use it.
- Search results [can lag behind recent changes](https://developer.atlassian.com/cloud/jira/platform/search-and-reconcile/). `reconcileIssues` requests up-to-date results for specific issues.
- The search also answers anonymous requests, so a wrong token can look like "no issues". Fettle checks the login with `/rest/api/3/myself` first.
- Status names arrive in the user's language ("In Arbeit", "Fertig"), so never compare them in code. Use the status ID or category. The only exception is a backlog, which has no category of its own.
- After a change, the search returned the old value for a while. Every search therefore names the issues Fettle has just changed in `reconcileIssues` (at most 50).
- The search sends the latest 20 comments of an issue and, with `expand=transitions`, the status changes Jira allows.
- A reply to a comment has a `parentId`, a number that Jira does not document. `/rest/api/3/issue/{id}/comment` and `/rest/api/3/comment/list` (up to 1,000 IDs) send it, but it is missing in the comments that come with an issue or a search. Checked against a real Jira on 2026-12-30.
- `POST /rest/api/3/issue/{id}/comment` accepts `parentId`, which is not documented either. It has to be the first comment of a thread: the ID of a reply gets 400, but a deleted comment that still has replies works. A reply does not inherit who can see it. Below an internal comment, it is public unless the request has the property `sd.public.comment`. With it, `jsdPublic` is `false` from the start, also in the answer. The documented way for internal comments refuses `parentId`, and `PUT` ignores it. In projects without customers, `jsdPublic` is always `true`. Checked against a real Jira on 2026-12-31.
- `PUT /rest/api/3/issue/{id}/comment/{id}` with only a `body` changes nothing else: the thread, who can see the comment and its properties stay. `DELETE` answers with 204, and both answer with 404 when the comment is gone. The replies to a deleted comment stay. `/rest/api/3/mypermissions` with `issueId` says whether the user can do that with their own comments (`EDIT_OWN_COMMENTS`, `DELETE_OWN_COMMENTS`), and the permissions for all comments include them. Checked against a real Jira on 2026-12-31.
- Comments from Fettle carry a hidden property, `dev.sprotte.fettle`. After a lost response, Fettle looks for it instead of posting the comment again. Reading it with `expand=properties` works but is not documented for this request.
- `/rest/api/3/issue/createmeta/{project}/issuetypes` and `.../{type}` say what a new issue can have. The older request for everything at once is deprecated.
- The fields for a new issue come with `hasDefaultValue`. On the test site, Jira also sent `defaultValue` for options, priorities and security levels, but not for people. Fettle has not seen the format for dates, texts and other types there, and ignores what it cannot read.
- When a new issue leaves a field out or sends `null`, Jira fills in its default value. Only `{ "id": "-1" }` keeps an option or a security level empty, which is not documented. A priority cannot be empty. Checked against a real Jira.
- The field `project` of this form has the project in its `allowedValues`, with its `projectTypeKey`. That tells whether customers can see a new issue, without another request. Checked against a real Jira on 2027-01-02.
- New issues from Fettle carry the same property. JQL only finds properties that an app has declared, so after a lost response Fettle asks for the user's latest issues in the project with `properties` and compares the mark itself. Checked against a real Jira. The search only knows a new issue after a moment.
- In Jira Service Management projects, comments are visible to customers by default. The only [documented way](https://developer.atlassian.com/cloud/jira/service-desk/rest/api-group-request/) to add an internal one takes plain text. Fettle uses it and then adds the formatting with the normal API, together with the property `sd.public.comment`, which keeps it internal and is not part of the reference. If the second step fails, the comment is internal but plain. Checked against a real Jira: the comment is internal from its first moment, stays internal after the second step, and customers do not see it. Issues that nobody has requested in the portal refuse the first step, so the normal API adds the comment there, with the same property.
- Fettle only trusts the project types `software`, `business` and `product_discovery` to have no customers. For all others, a comment without a choice is internal.
- Jira may add numbers (`localId`), reorder marks or drop empty parts of a description. Fettle ignores these when it looks for conflicts, everything else counts.
- Webhooks need a public server, so Fettle has to poll.
- `/rest/agile/1.0/board/{id}/configuration` has the columns with their status IDs, the saved filter and the kanban sub-filter. A column can hold many statuses or none.
- No documented endpoint has the swimlanes of a board (JRACLOUD-94725). `/rest/greenhopper/1.0/xboard/work/allData.json?rapidViewId=<ID>`, which the page of a board in Jira uses, has `swimlanesData` with the strategy (`custom` stands for queries) and, for queries, the lanes with the IDs of their cards. A login with an API token is enough. Checked on the test site for `custom`, `parentChild` and `none`, the other names come from the documentation for creating boards. Jira can change it at any time, so a board has no swimlanes without it.
- The endpoints that list the issues of a board or sprint [are being removed](https://developer.atlassian.com/cloud/jira/software/rest/api-group-board/). The search with `filter = <id> ORDER BY Rank ASC` gives the same issues in board order, up to 5,000 IDs at once.
- `/rest/api/3/issue/bulkfetch` leaves out issues that the user cannot see. `issueErrors` has the IDs of those that it could not send because of an error that can go away, so these must not count as deleted.
- Loading is slow for full issues (1 to 3 seconds per 100) and fast for list fields: 400 issues in four parallel blocks took 0.9 seconds. Page tokens only allow one page after the other, blocks of IDs load in parallel.
- API tokens with scopes do not work with the address of the site (JRACLOUD-94545), so the login asks for one without them.
- API tokens are only limited per second (free sites: 25 reading requests per endpoint) and per issue (20 changes in 2 seconds). The header `RateLimit-Reason: jira-per-issue-on-write` marks the limit per issue, and [everything else may go on](https://developer.atlassian.com/cloud/jira/platform/rate-limiting/).
- Jira answers changes of fields, the assignee and the status with 204 and no content. Any other success does not come from Jira, so Fettle looks at the issue. Checked against a real Jira.
- `editmeta` never names the resolution, but `PUT` changes it for finished issues all the same, also where no screen has it. It cannot be emptied that way. Checked on the test site as an admin on 2026-12-31. Fettle therefore just tries it and shows what Jira says.
- On the test site, only service desk projects ask for more information when the status changes.
- Descriptions and comments use the Atlassian Document Format (JSON), not Markdown or HTML.
- Jira's own emojis, such as the check mark, come without a character: `text` is only the name, `:check_mark:`, and the ID begins with `atlassian-`. [The whole set](https://api-private.atlassian.com/emoji/atlassian) is public, but this address is not documented.
- Images in texts only carry an ID of Atlassian's media service, not the ID of the attachment. `/rest/api/3/attachment/content/{id}` redirects to an address that contains this ID (`https://api.media.atlassian.com/file/<ID>/binary`). Atlassian does not document that. Checked against a real Jira.
- A new picture in a text is a `mediaSingle` with a `media` of the type `file`, this ID and an empty `collection`. Without `width` and `height`, Jira leaves the space empty. Jira's own HTML mixes up files with the same name. An ID that Jira does not know leads to a 400 with `ATTACHMENT_VALIDATION_ERROR`, and nothing of the text is saved. Jira replaces characters such as `:` in the names of files. Checked against a real Jira on 2027-01-01.
- Attachments are on another server, so Fettle follows their redirect without the token.
- `DELETE /rest/api/3/attachment/{id}` answers with 204, and moves the `updated` time of the issue. It answers with 404 when the file is gone, also to someone who cannot see the issue, and with 403 when the user is not allowed to delete it. `/rest/api/3/mypermissions` has `DELETE_OWN_ATTACHMENTS` and `DELETE_ALL_ATTACHMENTS`. The texts that use the file stay as they are. Checked against a real Jira on 2027-01-01.
- Pictures of people are on a server of Atlassian or on Gravatar and need no token.
- On the page of an issue, `outwardIssue` is the issue to which it does what the type calls `outward`. When creating a link, `inwardIssue` is therefore the one that "blocks". Checked against a real Jira.
- Jira has no official API for the notifications behind its bell, so Fettle works out the news itself: from the comments, and from `/rest/api/3/changelog/bulkfetch`, which has the changes of up to 10 fields for many issues at once. New links are missing there, because they are not a field.
- `/rest/api/3/issue/bulkfetch` leaves out deleted issues without a word. Without a valid login, it answers 200 with no issues at all, and a single issue answers 404. Fettle therefore only removes news after a 404 and a successful `/rest/api/3/myself`. Checked against a real Jira on 2026-12-31.
- Editing a comment also moves the `updated` time of its issue, but nothing says which comment it was, and Jira sorts comments only by `created`. Checked against a real Jira on 2026-12-31.
- With the property `sd.public.comment` in the same `PUT`, an internal comment becomes public or a public one internal, and the other properties and the thread stay. Others can publish a comment, so Fettle asks before it sends a text for the team into a public one, and sends such a text with `internal: true`, in case that happens right before. Projects without customers ignore it. Checked against a real Jira on 2026-12-31.
- The search `text ~ currentUser()` finds mentions in descriptions and comments of the whole site, also old ones. In the history of a description, a mention is `[~accountid:<ID>]`. Checked against a real Jira.
- The field `watches` of an issue, also in the search and in `bulkfetch`, says how many people watch it and whether the user does. `POST /rest/api/3/issue/{id}/watchers` with the account ID and `DELETE` with `?accountId=` answer with 204, also when nothing changes. Only a real change moves the `updated` time. Creating an issue and commenting on it make Jira watch it for the user, an edit did not. The search `watcher = currentUser()` lags behind for a second or two, unless `reconcileIssues` names the issue. `watchingEnabled` in `/rest/api/3/configuration` says whether the site has watching at all. Checked against a real Jira on 2027-01-01 as an admin, but not with watching turned off.
- Deleting a link answers 404 both when it is gone and when the user is not allowed to delete it.
- Links to other websites have an endpoint of their own, `/rest/api/3/issue/{id}/remotelink`, and come in no order. Only those from apps have an `application` and a `relationship`. Confluence calls nearly all of its pages "Page", and then the address only has their ID. Adding or removing a link moves the `updated` time of the issue. Without a `globalId` (at most 255 characters), sending a link twice creates two, with the same one Jira updates the first. Jira takes only `http` and `https`, and a title of 1 to 255 characters. Checked against a real Jira on 2027-01-01. According to the documentation, it answers 403 when links are turned off.
- `/rest/api/3/field` lists every field of the site with its type. Names are in the user's language and can occur several times, IDs differ between sites. Only `schema.custom` tells what kind of field it is.
- The flag for an impediment is a field that Jira Software adds, with checkboxes and the only option "Impediment". Its ID differs between sites and its name is in the user's language, but `/rest/api/3/field` also sends `untranslatedName`, which stays "Flagged". Atlassian's help also names a type of its own, `customfieldtypes:flagged`. `editmeta` of an issue has the ID of the option and says whether the user can change the field, and nothing else does without being an admin. It is the same field and option in team-managed projects. `PUT` with `add` or `remove` for the option answers with 204, also when nothing changes, and only a real change moves the `updated` time. It adds no comment. Where the field is not on the screen, Jira answers with 400 ("cannot be set. It is not on the appropriate screen, or unknown"), and for a locked issue, `editmeta` is empty. Checked against a real Jira on 2027-01-01 as an admin, with a team-managed business project, but without a team-managed software project and without further options.
- `expand=editmeta` on a single issue says which fields the user can change there, with the possible choices.
- The REST API only tells admins the tabs of a screen. `/secure/QuickEditIssue!default.jspa?issueId=<ID>&decorator=none`, which Jira's own dialog for editing an issue uses, tells everyone who can edit the issue: every field has a `tab` with its name and position. It is not documented and takes 0.3 to 0.8 seconds, so nothing waits for it, and the page has no tabs without it. The documented way in Atlassian's GraphQL API, `jira.issueContainersByType`, named the tabs of a software project but left them empty. Checked against a real Jira.
- An issue has around 270 fields on the test site, of which 20 to 40 are filled. Loading all of them for one issue takes about 0.6 instead of 0.4 seconds. The search describes them once per page with `expand=names,schema`.
- Jira fills fields with their default value even in projects whose issues do not show them. Only `editmeta` tells them apart from those in use, so Fettle hides what it does not name. The search can send it too, but then takes 3.4 seconds for 50 issues.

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
| 2026-12-27 | Status changes that need more information open in the browser. Since 2026-12-28, Fettle asks for the resolution itself, and since 2026-12-29 for all fields that it can fill in. | Their forms differ in every project, but the work Jira requires a resolution to finish an issue |
| 2026-12-28 | More features come before the week of real work | Without boards, projects, filters and editing, Fettle cannot replace the browser |
| 2026-12-28 | Boards are built from Jira's saved filter and column settings | The direct endpoints are being removed |
| 2026-12-28 | Every project can also be shown as a board with one column per status | Service desks and business projects have no board that other apps can read |
| 2026-12-28 | Projects load only what a list shows, details follow on demand | Full issues would take minutes for a large project |
| 2026-12-28 | An issue opens in a panel next to the list or board, full width in small windows | The list or board stays visible |
| 2026-12-28 | Agents merge pull requests themselves once CI passes | Parallel tracks do not wait for each other |
| 2026-12-28 | Only `bun run install-app` builds a version that can use the real data | Unfinished versions ran on the real database during step 5 |
| 2026-12-28 | Mouse support belongs to every track instead of being its own | It touches the same files as the list, the board and the issue page |
| 2026-12-28 | A self-made certificate signs Fettle | It costs nothing. One from Apple would also save the password at every update, but needs a paid account. |
| 2026-12-28 | Lists load their issues through Jira's bulk request instead of the search | It is never outdated, leaves out deleted issues, and 5,000 issues take about 12 seconds |
| 2026-12-28 | ProseMirror for writing, without Atlassian's own editor | Its documents have the same structure as Jira's, it handles input methods and pasting, and it brings no look of its own. |
| 2026-12-28 | What the editor does not know stays in the text as one block with the original inside | Saving can never destroy it. Every document is converted back and compared before it can be edited. |
| 2026-12-28 | Comments in service projects are internal unless the user chooses the customers | A mistake can then never publish an internal text |
| 2026-12-28 | An image is only shown when its media ID matches an attachment. A name that only one attachment has is enough only if Jira tells no IDs at all. | A wrong image is worse than none |
| 2026-12-28 | Only file types on a short list are opened, all others are shown in the Finder | New kinds of programs and scripts appear with every version of macOS |
| 2026-12-28 | Images reach the window through an address of their own (`fettle-file`) | The token stays in Rust, and the window can load nothing else |
| 2026-12-29 | The first login leads to the choice of projects, empty lists name the next step, and ? shows all keys. No guided tour. | Projects and boards were hard to find, and a tour is in the way of everyone else |
| 2026-12-29 | The inbox has one row per issue and leaves out what the user does | Jira's own notifications have one entry per event, which nobody can follow |
| 2026-12-29 | A list on a dashboard shows its first 5, 10 or 20 issues and does not scroll itself | A page with lists that scroll on their own catches the mouse wheel all the time |
| 2026-12-29 | Only mentions and new assignments interrupt | Everything else can wait for the next look at Fettle |
| 2026-12-29 | Hidden columns are listed at the end of the board, and Shift+arrows skip them | They stay easy to find and to drop a card on, and a card never disappears because of a key that only moves it sideways |
| 2026-12-29 | A hidden column is recognized by its name and statuses | Jira gives columns no ID. When in doubt, the column is visible. |
| 2026-12-29 | Closing the window only hides it, Cmd+Q quits | Notifications need a running app, and the window returns at once and unchanged |
| 2026-12-29 | Jira's own emojis are shown as characters from a built-in table, Jira's logos keep their names | It works offline and copies no artwork of Atlassian |
| 2026-12-29 | A row of the inbox leads to the comment that it quotes, also together with other changes | What the user reads in the row is what they expect to see. The top of the issue still lists everything new |
| 2026-12-29 | Releases start without an Apple certificate, which comes before the download button on the website | It costs 99 USD a year, and only few people use Fettle so far |
| 2026-12-29 | All fields of Jira are supported, by their type. This replaces the earlier plan to leave out custom fields. | Without them, Fettle is of no use to many teams, and special solutions for single fields would never end |
| 2026-12-29 | Values and forms of fields are saved in the existing JSON columns, without a new version of the database | Older versions of Fettle can still open it, and unsent changes stay as they are |
| 2026-12-29 | One order of the statuses for the whole account instead of one per list | "My issues" mixes projects, and the same statuses return in most lists |
| 2026-12-29 | The board of a project uses that order only within open, begun and done | Work moves to the right on a board, but begun work belongs to the top of a list |
| 2026-12-30 | A split is a tab with two halves, not a feature of its own | There is one way to open something elsewhere, and combining or separating tabs loses nothing |
| 2026-12-30 | No second window | Every window would have its own copy of unfinished texts, and they could overwrite each other |
| 2026-12-30 | On Windows, Fettle keeps the title bar of the system | Snapping windows, the menu of the title bar and high contrast work without code of our own |
| 2026-12-30 | Fettle for Windows comes from the Microsoft Store instead of a download with a certificate | It is free, and the only way without a security warning at the first start |
| 2026-12-30 | Swimlanes come from an endpoint of Jira that is not documented | There is no other way, and boards work without it |
| 2026-12-30 | The login stays with API tokens and gets shorter instead of using OAuth | Fettle is only another interface for Jira. An app that companies have to approve would be too official |
| 2026-12-30 | The user tells Fettle the last day of a token | Jira does not tell it to an app, and a reminder is better than a login that stops working |
| 2026-12-30 | Jira's swimlanes are on by default, and every board can turn them off or have other lanes | A board looks like in Jira at first, and the choice only concerns Fettle |
| 2026-12-30 | Optional fields of a status only appear on request when Jira requires nothing or only a resolution | Changing a status has to stay one step, and an unfinished form still opens by itself, so nothing gets lost |
| 2026-12-31 | Fettle asks macOS (`SMAppService`) and Windows (`StartupTask`) itself to open it after the login, without the plugin of Tauri | Both show Fettle in their own settings that way, and the plugin does not know apps from the Microsoft Store |
| 2026-12-31 | A change that does not get through only holds up later changes of the same issue. Timeouts count as failures too, but no failure counts while Jira does not work at all. | One change must not stop all others and the news, and an outage must not use up the attempts |
| 2026-12-31 | The log only takes fixed texts, numbers and known parts of addresses instead of removing private data from messages | People publish it, and nobody can foresee what a message of Jira, SQLite or the system quotes |
| 2027-01-01 | Web links load when an issue is opened, not with the sync | They take a request for every issue |
| 2027-01-01 | Attachments are deleted in Jira at once instead of through the queue, like uploads | Nobody can bring the file back, so the answer has to come while the user is looking |
| 2027-01-01 | An unfinished text refers to a new picture by the name of its file, which is unique, and Fettle looks for that name in Jira | This also works after a restart or a lost answer, without a second upload and without another queue |
| 2027-01-01 | New pictures do not go into the texts of service projects, also when Fettle does not know whether it is one | Nobody has checked what customers would see |
| 2027-01-02 | Fettle also runs on Linux, which was not planned before. It is not released there yet. | Windows has already separated the code of the systems, and the shared code can then be built and tested without a Mac |
| 2027-01-02 | A saved JQL query is a saved filter on a list whose ID is the query | It needs no table and no name of its own, and filters, order, groups and dashboards work with it |
| 2027-01-02 | Jira checks a query before its list opens | The last result stays when a query has a mistake. Suggestions while typing can come later. |
| 2027-01-02 | The description of a new issue gets its pictures right after Jira has the issue. Until then, it is an unfinished description of that issue. | A picture can only belong to an issue that exists. If something fails, everything that helps with unfinished texts is already there. |
| 2027-01-02 | Until the issue is created, its pictures are only in the window and do not survive a restart | Every other place for them has to be cleaned up, also after logging out. Fettle says so and refuses an update or another login until then. |
| 2027-01-02 | A link to another Jira site leads to no issue and no query here, also when it contains the whole query | Two sites can use the same keys, and a wrong issue is worse than one more step in the browser |
| 2027-01-02 | One database for each account, and a list of them in a file of its own | Two sites can use the same issue IDs, and a query that forgets the account cannot mix them. `fettle.db` keeps its format, so an older version can still open it. |
| 2027-01-02 | The databases decide, and the list follows them at every start | An older version, a crash or a deleted file can make the list wrong at any time, and it can then be made again |
| 2027-01-02 | On the Mac, all logins are in one item of the Keychain, on Windows and Linux each has an entry of its own | Without a certificate, macOS asks for every item after an update. An entry on Windows only has room for a few logins, and nobody is asked there. |
| 2027-01-02 | After an update, the saved login stays as it is and only gets the name of its account with the next login | On a Mac, saving it could be one more question. Until then, Jira says whose it is, as before. |
