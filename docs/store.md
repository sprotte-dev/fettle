# The page in the Microsoft Store

What Partner Center asks for, to copy. The package comes from the workflow "Release", see [Releases](development.md#releases).

## First submission

| Page | What to choose |
|---|---|
| Pricing and availability | All markets, free, public audience. Once an app has been public, it cannot become private. |
| Properties | Category "Productivity". Privacy policy `https://fettle.sprotte.dev/privacy.html`, website `https://fettle.sprotte.dev`, support `https://github.com/sprotte-dev/fettle/issues`. It uses personal information: the login and what Jira contains. No backups to OneDrive. |
| Age ratings | A questionnaire. Fettle is a tool for work. It shows what the user's own team writes in Jira. |
| Packages | `Fettle.msix`, only for desktop PCs |
| Submission options | The two texts below. Publish only by hand. |

### Why it needs `runFullTrust`

> Fettle is a classic desktop app (Win32, built with Tauri and WebView2) in an MSIX package. It needs runFullTrust to run as a normal desktop process. It keeps running in the notification area, saves the login in the Windows Credential Manager and opens attachments with the user's default apps. It needs no administrator rights and installs no drivers or services.

### Notes for certification

Create a new API token for the demo account before each submission and enter it only in Partner Center, never here. The account only sees made-up issues on the test site.

> Fettle is a client for Jira Cloud and needs an account there. To log in, enter this demo account in the first window:
>
> Jira site: ...
> Email: ...
> API token: ...
>
> All issues there are made up, and you may change them. After you close the window, Fettle stays in the notification area: right-click its icon to quit. The Store installs all updates, the app itself downloads none.

## Listing (English)

**Short description**

> A fast, keyboard-driven client for Jira Cloud. Free and open source.

**Description**

> Fettle shows your Jira issues in a fast window of its own instead of a browser tab.
>
> Fettle saves your lists and issues on your PC, so they open right away. You can also read and edit these saved issues without a connection. What you change shows immediately and reaches Jira in the background.
>
> Most actions take a single key: change the status, assign, comment, search. The mouse works as well.
>
> The inbox shows what others have done, and a notification tells you when somebody mentions you. Your boards, filters and all fields from Jira are there too.
>
> Fettle talks directly to your Jira site. There is no server in between, no account with us and no tracking. Your login stays in the Windows Credential Manager.
>
> You need a Jira Cloud site and an API token, which you create in your Atlassian account. Jira Data Center is not supported.
>
> Fettle is open source under the MIT license: https://github.com/sprotte-dev/fettle
>
> Fettle is an independent project. It is not made or endorsed by Atlassian. Jira is a trademark of Atlassian.

**Product features**

- Read, search, edit and comment without a connection
- A single key for most actions
- An inbox with everything that others have changed
- Lists, boards and your saved filters from Jira
- Several lists on one dashboard
- Tabs, also two side by side
- Light and dark theme

**Search terms** (at most seven): `jira`, `issue tracker`, `tickets`, `kanban`, `scrum`, `offline`, `keyboard`

**What's new:** the text of the version in `CHANGELOG.md`, without what is only about the Mac. Leave it empty for the first version.

**Screenshots:** in this order, with made-up data from `FETTLE_DEMO`. The Store wants PNG files with 1366 x 768 px or more.

1. [issue.png](store/issue.png): Your issues, with their details next to the list
2. [board.png](store/board.png): The boards of your team
3. [inbox.png](store/inbox.png): What others have done
4. [dashboard.png](store/dashboard.png): Several lists on one page
