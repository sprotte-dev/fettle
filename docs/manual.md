# Manual

Everything Fettle can do. The short version is in the [README](../README.md).

The app checks Jira every 60 seconds and whenever its window gets focus. The bottom right corner shows the time of the last sync and what went wrong if one failed. The saved issues stay available offline, and also when Jira does not accept the login any more.

The settings (Cmd+,) switch the account, log out, choose the fields of your lists and light or dark colors, and show where the data is. Unsent changes, unfinished texts, saved filters, dashboards, the order of the statuses, the fields of your lists and the main fields of issues belong to their account. They stay on your computer when you leave it, and Fettle only sends them after you return.

## Login

1. Enter the address of your Jira site and your email. A link to any page of the site works as well.
2. Open the token page and create an API token without scopes. If you choose another expiration date than Fettle suggests, tell Fettle.
3. Paste the token. Fettle recognizes it and logs you in right away. Otherwise, choose "Log in".

Atlassian lets a token live for at most a year. In the last two weeks, "Renew your login" appears at the bottom of the sidebar and in the settings. It only asks for the next token, and everything else stays as it is. Fettle cannot remind you of a token from an older version, `fettle-cli login` or the environment, because it does not know its last day.

## Keys

| Key | Action |
|---|---|
| ↑ ↓ or J K | Move through the list. An open issue follows. |
| Enter | Open the issue next to the list. The arrow keys then scroll it, J K still move on. Another Enter opens it in the full view. |
| Z | Full view: the issue covers the list. Again, or Esc, shows both next to each other. |
| Space | Preview the issue |
| T | In a list: select the issue, or deselect it. See [several issues at once](#several-issues-at-once). |
| Cmd+A | In a list: select all issues |
| Esc | Leave the full view, then close the issue, the preview, the selection or the filter. On a board, it also cancels a move. |
| ← → | On a board or dashboard: move between the columns |
| Shift+← Shift+→ | On a board: move the card to the next column that is not hidden. On a dashboard: move the list. |
| Shift+↑ Shift+↓ | In a list: select more issues or fewer. On a dashboard: move the list up or down. |
| M | On a dashboard: rename, resize, move or remove the list |
| Shift+D | Add the list to a dashboard, or lists to the dashboard you are on |
| I | Inbox: what others have done lately |
| R | In the inbox: mark the issue as read or unread |
| Shift+R | In the inbox: mark all as read |
| Shift+U | In the inbox: switch between all issues and only the unread ones |
| Cmd+1 | My issues |
| Cmd+2 | Current sprint: all issues of running sprints that contain one of yours |
| Cmd+3 | Recently opened: the last 50 issues |
| Cmd+P | Choose the projects that the sidebar shows |
| Shift+Cmd+P | Choose filters from Jira, which become lists in the sidebar |
| Cmd+B | Show or hide the sidebar |
| ? | Show all keys |
| Cmd+K | Find issues and actions. Saved issues come first, then those from all of Jira. A pasted key or link opens the issue, and a link to another Jira site opens in the browser. |
| Q | Search with JQL, or change the query on the screen |
| F | Filter the list by text, status, assignee, priority, type, label or one of your fields |
| Cmd+S | Save the filter of a list or board under a name |
| V | Sort the list by last update, priority, key or due date, and group it by status, assignee or priority. Every list remembers its own choice. On a board, it chooses the lanes, and on the board of a project also the order. |
| B | In a project: switch between list and board |
| H | On a board: show or hide columns |
| G | In a list with groups or on a board with lanes: collapse or expand them |
| Cmd+← Cmd+→ | Go back and forward, also with Cmd+[ and Cmd+] or the buttons at the side of the mouse. In a text, Cmd with an arrow moves the cursor. |
| Cmd+Enter or Cmd+click | Open an issue or a list in a new tab, also from the search and the sidebar |
| Cmd+T | New tab with the page that Fettle starts with |
| Ctrl+Tab Shift+Ctrl+Tab | Next and previous tab |
| Cmd+W | Close the tab, or one half of a split view. When there is nothing else to show, it closes the window. |
| Shift+Enter | Open an issue side by side with what is on the screen |
| W | Go to the other half of a split view |
| Shift+W | Turn a split view into two tabs |
| N | Create an issue. Cmd+Enter sends it. |
| Shift+N | Create a subtask of the issue |
| S | Change the status. Fettle asks for the resolution and the fields that Jira requires for it. If a status also has optional fields, "More fields" next to it or Shift+Enter shows them. |
| A | Assign to someone |
| P | Change the priority |
| L | Choose labels or add new ones |
| D | Change the due date: click a day or type one, such as "fri", "31 jan" or "in 2 weeks" |
| Shift+P | Change the parent |
| Shift+V | On the page of a release: move the issue to another release |
| Shift+S | Watch the issue, or stop watching it |
| X | Flag the issue as an impediment, or remove the flag |
| U | Open the parent |
| E | Edit the summary of the open issue. Enter saves it. |
| Shift+E | Edit the description, Cmd+Enter saves it |
| C | Write a comment on the open issue, Cmd+Enter sends it |
| Shift+C | Reply to a comment: choose it, the latest one is first |
| Shift+M | Edit one of your comments: choose it, Cmd+Enter saves it |
| Shift+H | Switch between the comments, the history and both |
| Shift+A | Attach files to the open issue |
| Shift+L | Link the open issue: choose how, then find the other one |
| Y | Copy the key |
| Shift+Y | Copy the link |
| Shift+B | Copy a name for a Git branch, such as `TEA-12-order-more-tea` |
| O | Open in Jira |

The mouse works as well: click a value, the summary or the description to change it, right-click an issue for its menu, and rest on its summary for a preview. Drag the edge of the sidebar to change its width, a double-click resets it. Tooltips show the keys.

## Inbox

The inbox has one row for every issue in which others have done something, however much it was. "For you" contains mentions, issues that were assigned to you or taken from you, issues where someone has added you to a field for people such as a reviewer, and comments and status changes on issues that you work on or have reported. "Also changed" has the rest: other changes on issues that you follow, and new issues in your projects. What you do yourself never appears, and neither does technical noise such as a new order on a board. You follow an issue when it is assigned to you, when you have reported it or when you watch it. A mention counts everywhere, and so does being added to a field.

So you decide what lands here: press Shift+S on an issue to watch it or to stop, and the inbox follows with the next sync. News that are already there stay. An issue that is assigned to you or that you have reported stays in the inbox even if you do not watch it. Jira can also start watching for you, for example when you create an issue or write a comment.

The fields that you have chosen for your lists matter here as well: "Also changed" tells you when someone changes one of them (except the parent) on an issue that you follow, and you also follow every issue that has you in one of them. With Reviewer in your lists, you hear about everything that you review.

If a row quotes a comment, its preview shows the comment above the description, and opening the issue goes straight to it and highlights it for a moment. Of several new comments, it is the one that the row quotes: a mention first, or else the latest. The others are marked as new. J and K go to the comment of the next row. A comment that is older than the latest 20 is loaded first, which needs a connection. All other news open the issue at the top.

Opening an issue marks it as read, and the top of the issue says what is new. It returns when something else happens. Writing a comment also marks everything before it as read, no matter where you write it. The numbers next to "Inbox" and on the Dock icon count the unread issues. After a break, Fettle catches up with the last 30 days. Read news disappear after the same time, unread ones after 90 days. An issue that was deleted, or that you may not see any more, leaves the inbox within a few minutes.

"Unread" at the top of the inbox, or Shift+U, leaves out everything under "Earlier". What you read while you go through the list stays in its place until you leave the inbox or switch again. Fettle remembers your choice.

For mentions, new assignments and being added to a field for people, macOS shows a notification unless you are looking at Fettle. A click on it opens the issue, at the comment if it is about one. Closing the window keeps Fettle running for that, and a click on the Dock icon brings the window back as you left it. Cmd+Q quits Fettle, and then nothing arrives. macOS asks for permission when you have the first unread issue. Without it, the Dock icon shows no number either.

On Windows, the number is on the button in the taskbar. After you close the window, Fettle stays in the notification area next to the clock, and its icon there shows the number as well: a click on it brings the window back, and a right click offers "Quit Fettle". Windows puts new icons behind the arrow next to the clock. Drag the one of Fettle onto the taskbar to always see it.

Fettle can open on its own when you log in to your computer, so that you miss nothing after a restart. Turn on "Open Fettle when you log in" in the settings. It then waits in the Dock or next to the clock, without its window. If you turn it off in the settings of macOS or Windows instead, you can only turn it on again there.

## Writing

Descriptions and comments have formatting, which you can type like in Markdown or choose below the text:

| Type or press | What it does |
|---|---|
| `**bold**` `*italic*` `~~struck~~` `` `code` `` | Cmd+B, Cmd+I, Cmd+Shift+S and Cmd+Shift+M do the same, Cmd+U underlines |
| `# ` to `###### ` | Heading, also with Cmd+Option+1 to 6. Cmd+Option+0 makes it normal text again. |
| `- `, `1. `, `[] ` | Bullets, numbers and tasks, also with Cmd+Shift+8, 7 and 6. Tab and Shift+Tab change the level. |
| `> `, ```` ``` ````, `---` | Quote (Cmd+Shift+9), code block, line. Three times Enter leaves a code block. |
| `[text](address)` | Link. Cmd+K does it for selected text and changes the link at the cursor. Addresses become links on their own. Cmd+click opens one: an issue in a new tab, but in the browser while you create an issue. |
| `@` | Mention someone who can see the issue |
| Backspace | Right after typing one of these, it brings back the characters |

While you write, Cmd+B always means bold, not the sidebar. Cmd+K still opens the search when no text is selected and the cursor is not in a link.

Fettle cannot edit pictures, tables, panels, macros and whatever else Jira knows. It shows them in the text, you can delete them, and it sends them back exactly as they were.

To put a picture into a description or a comment, paste it while you write, and it appears at the cursor. Or drop it on the text, and a line shows where it goes. Fettle attaches it to the issue. You can send the text when that is done. If it fails, your text stays, and you can try again or remove the picture, so this needs a connection. Removing a picture from a text or discarding the text does not delete the attachment. In service projects and in other long texts, a picture does not go into the text, because customers might see it. On the page of an issue, Fettle attaches it like any other file.

The description of a new issue takes pictures as well, but no other files. Fettle first creates the issue, then attaches its pictures and puts them into the description, which takes a moment. If that fails, the text with its pictures waits on the page of the issue, where you can continue with it. Until you create the issue, its pictures are only in the window: they stay when you close the dialog, but not when you quit Fettle.

In a service project, a comment is only for your team unless you choose "Customers can see this" below it. The next comment starts with your team again. The same goes for a reply. If the first comment of a thread is internal, so is every reply in it, because customers cannot see what it is about. The same goes for a thread whose first comment Fettle has not loaded.

## Lists and boards

Every project can be a list or a board, chosen at the top right, whether or not it has a board in Jira. This board has one column per status, V sorts it, and Fettle remembers the choice. The boards from Jira appear below their project in the sidebar.

Lists that are grouped by status start with what is begun, then come the open issues and the done ones. Among those, the statuses follow the columns of the boards from Jira that you have opened, and the others their age. To choose another order, press V and then "Arrange statuses", which Cmd+K finds as well. Drag a status, or select it and press Shift+↑ or Shift+↓. "Reset" goes back to the default. The order belongs to Fettle and changes nothing in Jira. It is the same for all lists, for the statuses in the filter and for the boards of projects, except that these boards always lead from open to done. A new status appears next to similar ones, and one that is gone for a while keeps its place.

Click the title of a group to collapse it, such as a long backlog, or press G to choose groups with the keyboard. Its title stays with the number of issues, the arrow keys skip them, and another click expands it. Every list remembers this, also for its saved filters and after a restart, and separately for each way to group. Fettle says so when an issue moves into a collapsed group. On a dashboard, a list still shows all of its issues.

Boards from Jira show the columns of Jira. On every board, drag a card to another column to change its status. Columns that Jira does not allow are dimmed. If a column has several statuses, Fettle asks which one. If Jira requires a resolution or other fields for the new status, Fettle asks for them too. Below them are the optional fields that the issue does not have yet, such as a reason for waiting. If Jira requires nothing or only a resolution, the optional fields do not get in the way: choose the status with S and press Shift+Enter to fill them in. Only a required field that Fettle cannot fill in opens Jira. What you have filled in is never lost: it is saved even if you choose another status before the next sync, or if someone else sets the same one first. If someone else has filled in one of these fields, Fettle keeps their value and asks you. On a Scrum board with several active sprints, choose one at the top right. The order inside their columns comes from Jira.

Lists can also show the fields of your Jira, such as a reviewer or story points. Press V and then "Choose fields", click the plus in the filter, open the settings (Cmd+,), or find "Choose fields for lists" with Cmd+K. The chosen fields appear in every row and on every card where they are filled, a click changes them, and you can filter, sort and group by them. To always have the issues that you review at hand, filter a project by the reviewer and save the filter. The choice is the same for all lists. Fettle only loads chosen fields with its lists, so a few of them keep it fast. After you choose one, the values of issues that you have never opened arrive with the next sync. Long texts and the fields of other apps are only on the page of an issue. If a saved filter uses a field that you have removed, Fettle says so instead of showing too much.

Issues that someone has flagged as an impediment have an orange flag: in lists, dashboards and the inbox, in the preview and on their page. On a board, the whole card is orange as well. Press X to flag an issue or to remove the flag, also without a connection. The right-click menu, Cmd+K and the flag next to the key on the page of an issue do the same. If your Jira has added more options to the field for flags, Fettle only changes "Impediment", and the issue keeps its orange flag as long as another one is chosen. Fettle does not offer any of this where Jira does not let you change the field, or while it does not know for certain which field or option is the right one. For an issue that Jira has locked, for example because it is closed, it may only find that out when you open the issue or when Jira refuses the flag. Fettle never adds the comment that Jira's own dialog offers. To filter or group by it, choose the field for your lists. It is called "Flagged", or what Jira calls it in your language.

Columns that you don't need can be hidden: press H, or rest on the header of a column and click the crossed-out eye. This only changes what Fettle shows, nothing in Jira. The top right then says how many are hidden, and the end of the board lists them with their number of cards. A click there shows a column again, and a card dropped there moves into it. The keys skip hidden columns, but S still offers every status, and Fettle says so when a card moves into a hidden column. Each board remembers its own choice, also for its saved filters. When columns change in Jira, new ones are visible, and renamed ones stay hidden. Only a column that gets a new name and new statuses at once counts as new.

If a board in Jira has swimlanes, Fettle shows the same ones as rows across the columns: by queries, assignees, stories, epics or projects. Press V to turn them off for this board with "None", to come back to "Swimlanes from Jira", or to group the cards by something else: by assignee, priority, epic or one of the fields that you have chosen for your lists. The boards of projects have no swimlanes in Jira, but can be grouped the same way. Click the title of a lane to collapse it, or press G. ↑ and ↓ go on to the next lane, ← and → go to the next column and stay in the lane if it has a card there. Dragging a card changes its status, wherever in the other column you drop it. Each board remembers its own choice, also for its saved filters, and it changes nothing in Jira. Lanes without a visible card are left out, and so are all lanes from Jira while their queries find no card. Only Jira knows which cards belong to a query, so a changed card can move to another lane with the next sync.

A saved filter appears in the sidebar and opens from there as it was saved. Going back to it (Cmd+←) keeps what you have changed since. After changing it, Cmd+S with the same name updates it. Right-click it to rename or delete it. Filters from Jira load up to 5,000 issues, in the order of Jira.

To search with JQL, press Q or click the plus next to "Saved filters" in the sidebar. Type a query and press Enter, or Shift+Enter for a new line. A pasted link to a search in Jira works as well, also in Cmd+K. If it leads to another Jira site, Fettle says so and offers the browser instead, because that site has other issues. The result is a list like every other, with up to 5,000 issues in the order of the query, or the last updated first. If Jira does not accept a query, its answer appears below it and the last issues stay. Cmd+S saves the query under a name together with its filter, order and groups. It then appears below "Saved filters", stays up to date and can be on a dashboard. To change it, press Q, run the new query and press Cmd+S again. A query that you do not save only loads while it is on the screen, and its issues leave your computer a week or ten other queries later. A new query needs a connection.

## Several issues at once

In a list, rest on a row and click the box in front of it to select the issue. Shift+click selects everything up to a row, and Shift+↑ and Shift+↓ do it with the keyboard. T selects or deselects a single issue, and Cmd+A selects all. Cmd+click still opens a tab. Selected issues have a tick and a green background, and the one that the arrow keys have reached is darker. Esc clears the selection, and so does another list. Boards, dashboards and the inbox have no selection.

The bar below the list says how many issues are selected and what can change in all of them: the status, the assignee, the priority, labels, and with "Other field" the sprint, fix versions, affected versions and components. The keys, a click on a value in a selected row and the right-click menu do the same, and every picker repeats the number. What works only for one issue, such as the due date or the parent, says so instead of changing one of them. A click in an issue that is open next to the list is only for that issue.

For a field with several values, a ✓ marks what all of them have, and "3 of 10" what only some have. A click adds a value to those that do not have it. A click on a ✓ removes it from all of them, and "Remove" or Shift+Enter does so for what only some have. All other values stay. Versions and components belong to a project, so issues of several projects only get what exists in all of them, no matter if something has the same name elsewhere. Fettle names the issues in which a field cannot change.

Jira decides for every issue which status it can get. If some cannot get one, the list of statuses says "2 of 8 cannot", and Fettle names these issues and why before anything changes. They stay as they are, and so does an issue for which you have begun to fill in this status on its own, until you finish or discard that. What Jira requires for the new status, such as a resolution, you fill in once, and only the issues that need it get it. One that has a resolution already keeps it. Fettle asks Jira if it does not know that, and without a connection such an issue stays as it is. The resolutions, people and other choices are those that fit for all of them. Optional fields do not appear here: for those, change the status of a single issue. Fettle asks Jira once if it does not know the statuses of an issue yet, which needs a connection.

What a filter or a collapsed group hides stays as it is, and the bar says how many that are. While it hides all selected issues, the keys change nothing. An issue that leaves the list because of your own change stays selected, so that you can go on with the next field. "No longer shown here" in the bar lists these issues and deselects them one by one.

Every issue gets a change of its own, which works without a connection like every other. Either the changes of all issues are saved or none.

## Releases

"Releases" below a project in the sidebar shows all of its releases, which Jira also calls versions: first those that are planned, the next one at the top, then the released and the archived ones. Each has its dates and how many of its issues are done. ↑ and ↓ or J and K go through them, and Enter opens one.

The page of a release shows its issues, that is all issues that have it as a fix version, however long ago they were done. It works like every other list: search, filter, group and sort it, or put it on a dashboard. "Add issues" finds issues of the project, by key or by words, also those that only Jira has. Every click or Enter adds one at once and keeps its other fix versions. This works without a connection too, like every change to an issue, and only an archived release does not offer it. To take an issue out, change its fix versions, for example with Shift+F. "Move to another release" in the right-click menu, or Shift+V, does both at once: it takes the issue, or all selected ones, out of this release and puts them into the other one. Their other fix versions stay. A new issue that you create there starts with the project of the release and with the release as its fix version, which you can remove or change. An archived release is not filled in, and neither is one that the type of the issue has no field for. A click on a fix version of an open issue leads to the page of its release, and Cmd+← back to the issue.

"New release" creates one. The page of a release and a right-click in the overview have everything else: change its name, description and dates, release it, archive it or delete it. Before Fettle releases it, it asks for the day and says how many issues are not resolved yet. They can stay, or move to another release that is still planned. "Unrelease" and "Unarchive" undo these steps. All of this happens in Jira at once, for everyone, so it needs a connection and the right to administer the project.

## Dashboards

A dashboard shows several lists at once: My issues, the current sprint, projects, boards, releases that are still planned and all kinds of filters. Create one with the plus next to "Dashboards" in the sidebar, then add lists there or from the page of any list. Drag a list by its header to move it, click its name to open the whole list, and choose in its menu how many issues it shows. The issues have the same order as on the page of the list, without its groups. A board shows the issues of all its running sprints, in the order of your statuses and then of the board. The menu of a dashboard makes it the page that Fettle starts with. Dashboards from Jira do not appear, and neither do charts.

## Issues

People appear with their picture from Jira, or with their initials until it is loaded. Like Jira itself, Fettle gets these pictures from Atlassian or Gravatar.

In the full view, an issue has the whole width. Press Z, or Enter twice, or click the arrows at the top right. With enough space, its fields are to the right of the texts, where they stay in sight. If they are higher than the window, they scroll with the texts until their end is in sight. On a large screen, the activity is between the description and the fields. J and K still move through the list behind it, and a click on the name of the list goes back to it at once. In a small window, every issue covers its list.

Tabs keep several issues and lists open. A tab has the name of the open issue, or else of its list. The new one waits behind the current one, or Fettle goes to the tab that already has the same. An issue has its tab for itself: J, K and Esc do nothing there, and a list from the sidebar replaces it until you go back. Every tab has its own way back and finds the focus where you left it. The bar with the tabs only appears when there are at least two, and those come back after a restart. The same list in two tabs has the same filter in both. A right-click on a tab closes the others. When an issue is gone from Jira, so is its tab.

A split view shows two tabs side by side, for example a list and an issue, or two issues. Press Shift+Enter on an issue, drag a tab onto the left or right half of the window, or right-click it. The bar shows both as one tab, and Ctrl+Tab switches them together. The keys belong to the half with the line at the top, and W or a click goes to the other one. In both halves, an open issue covers its list, and Esc goes back to it. Shift+Enter again replaces what the other half shows. Drag the line in the middle to change the widths, or double-click it to make them equal. The two halves never show the same list or issue: opening it again leads to the half that has it. In a small window, only the half with the keys is on the screen.

The parent, a linked issue, a link to an issue in a text or a search result opens instead of the issue on the screen. Cmd+← or the arrow at the top of the sidebar goes back to it, where you have scrolled to. It also reopens an issue that you have closed, and returns to the last list. Issues that you only pass on the way through a list, with J and K or a click on another row, are left out, and so is everything that is gone by then.

A link in a text that leads to an issue of your Jira opens in Fettle, at the comment if it names one. A right-click on it offers Jira instead. A link to an attachment of the open issue shows the file. All other links open in the browser, also those to files of other issues.

The page of an issue also shows its attachments, subtasks, linked issues and comments. A click on one shows it in Fettle: images, PDF files, CSV files as a table, Markdown with its formatting (up to 500,000 characters), and everything else that is text, such as logs or JSON (in color), up to 5 MB (50 MB for a PDF). From there, or with a right-click on the attachment, save the file in Downloads or open it in its default app. That is also what Fettle offers for files without a preview. Everything that could be a program is never opened, Fettle only shows it in its folder. To attach files, drop them on the page or paste them. If an upload fails, only you can start it again. If Fettle is closed during an upload, it names the file at the next start, because the file may or may not have arrived. Attachments, links, older comments and the history need a connection, but files you have looked at stay on your computer, up to 500 MB. An image that Fettle cannot match with certainty shows its name and opens Jira instead.

"Web links" are the links of an issue to other websites, such as a document, a design or a page in Confluence. Each has its title and, on the right, the website in its address, whatever the title says. A click opens it in the browser. To copy its address, right-click it and choose "Copy address". The tooltip shows the address as well. Links from an app can also say what the page has to do with the issue. Confluence often calls its pages just "Page", and then Fettle does not know their titles either. Fettle loads nothing from these websites, also no icon, so nobody there learns that you read the issue. The links load when you open an issue and stay on your computer, so you see them without a connection the next time.

To add a web link, use "Add a web link" above the comments or with Cmd+K. It takes the address of a website and, if you like, a title. Without one, the address is the title. An address that the issue already links to is not added twice. To remove a link, click the X next to it, or right-click it and choose "Remove link". Fettle asks first, and it leaves the link alone if someone else has changed it in the meantime. Links from an app, such as Confluence, can only be removed in Jira. Adding and removing need a connection, and everyone in Jira sees the change.

To delete an attachment, right-click it and choose "Delete", or use "Delete an attachment" with Cmd+K. Both only appear if Jira allows it: some people can delete all attachments of an issue, others only their own. Fettle asks first, because nobody can bring the file back, and says whether the description, another long text or a comment uses it. Deleting needs a connection. It also removes the copies that Fettle keeps on your computer. On Windows, a copy that another app has open goes soon after it is closed. What you have saved in Downloads stays.

The eye at the top shows how many people watch the issue, and it is colored when you are one of them. A click or Shift+S changes that, and so does the right-click menu in lists and on boards. Whoever watches an issue gets Jira's own notifications about it, and [your inbox](#inbox) follows it too. If the administrators of your Jira have turned off watching, Fettle shows nothing of this.

Below that, "Activity" has the comments. "History" shows who has changed what since the issue was created, with the value before and after, and "All" puts both in one order. The latest is at the bottom, where you write a comment. Replies are below the comment that they reply to, as in Jira, so a new one can be further up. To write one, rest on a comment and click "Reply", or press Shift+C and choose the comment. A reply to a reply goes into the same thread, because Jira has only one level. You can reply to your own new comment as soon as Jira has it.

Your own comments also have "Edit" and "Delete", if Jira allows you that in the issue. Shift+M asks which one to edit, and "Delete a comment" with Cmd+K which one to delete. Fettle asks before it deletes a comment, because nobody can bring it back. The replies to it stay. An edited comment says "Edited", and its tooltip when that was. Who can see a comment stays the same when you edit it. If a comment for your team has become visible to customers in the meantime, Fettle asks before it sends your text. A comment that is not sent yet has neither of them, so wait until Jira has it.

Shift+H switches between them, and Fettle remembers the choice for all issues. A long history begins with its latest 20 changes, and a changed description opens with a click. Fettle leaves out what Jira only notes for itself, such as a new order on a board. The work log and approvals are only in Jira.

Without enough space for its fields next to the texts, an issue shows its main fields in a line below its title. These are the status, the priority, the assignee and the due date, until you choose others: click "All fields" and then "Choose main fields", open the settings (Cmd+,), or find "Choose main fields of issues" with Cmd+K. They appear in the order in which you choose them, in as many rows as they need. The choice is the same for all issues and changes nothing in your lists, and "Back to the standard" undoes it. A value that is too long for one row is cut off, and its tooltip has all of it. Only several fix versions take more rows. An empty field says "None", and one that the issue does not have is left out.

"All fields" opens the list with the others below the line, in two columns if there is space, and it stays open when you move on to the next issue. The key of the parent is at the top, in front of the key of the issue, and a click opens it. To change the parent, press Shift+P or use the list.

An issue also shows every other field that is filled in Jira, under its name there: the fields that your team has added, such as a reviewer, and those of Jira itself, such as components or the time tracking. People come first, long texts below the description. "Show more fields" (or "All fields") adds the empty ones and those that you cannot fill in this issue: Jira gives some fields a default value even in projects that do not use them. Some fields of other apps can only be shown there, and a click on them opens the issue. Fields that are only there for Jira itself, such as the position on a board, do not appear.

If Jira spreads the fields of an issue over several tabs, Fettle shows the same tabs above the description. The first one has the description, every other one has its own fields instead, also the empty ones. Attachments, links, comments and all fields that are in no other tab stay where they are. The tab stays when you move on to an issue that has it too. A tab in which you cannot see any field is left out. Fettle learns the tabs when you open the first issue of a project and type that you are allowed to change, and remembers them for work without a connection.

Click a value to change it, or press Shift+F and type the name of the field, which works in lists and on boards as well. A click on a link or a fix version opens it instead, and the pencil next to it changes the field. Fix versions only open when Fettle has their release, so not those of a project that you have not chosen. Affected versions never open, because the page of a release only shows the issues that have it as a fix version. In a field with several values, such as reviewers or components, every click adds or removes one, and what others add in the meantime stays. Emptying a text removes the value. Fettle offers the choices that Jira allows for the issue and remembers them for work without a connection. Versions that are not released yet come first. Labels, groups, teams and people that it does not know yet need one. A value that you are not allowed to change, or that Fettle cannot change safely, is no button. That includes the reporter, which some projects let only a few people change. It can only be removed where Jira does not require one.

Esc leaves a text without losing it. An unfinished summary, description, comment, reply or change to a comment stays with its issue, each on its own, also after closing the app, until you send or discard it. "Unsent text" next to the key leads back to it. What you have filled in for a new status stays too: choose the same status again to go on, or "Discard" to start over. If someone else fills in one of its fields in the meantime, the form keeps your value, and Fettle asks before it replaces theirs.

A new issue shows the fields that Jira offers for its project and type. Its description has the same formatting and mentions as a comment. Fields that Jira requires have a star, and "More fields" has all others, such as components, a due date or fields that your team has added. Default values from Jira are already filled in, as far as Jira tells them, and you can change them. If a type requires something Fettle cannot fill in, such as a field of another app, Fettle says so and opens the project in Jira. Creating needs a connection. An unfinished issue stays after closing the dialog or the app, and a dot on the plus button reminds you of it. If Jira's answer gets lost, Fettle never sends the issue again on its own: it says that it does not know, and you can let it look for the issue in Jira.

## Changes

Changes show immediately and reach Jira in the background. Without a connection they wait, also after a restart, and the bottom right corner shows how many are left. If Jira refuses a change, or someone else has changed the same field in the meantime, Fettle shows what Jira has and explains why. The same change to several issues is one message that names them. You can also go through them one by one. You can then try again, edit a text once more, fill in what Jira asks for, or dismiss the message. This also goes for the resolution of a finished issue: if Jira already has another one, Fettle asks before it replaces that. If you have changed the same text again and that is still waiting, Jira has to get it before you can try the refused one again or edit it, even if you have filled in one of them for a status.

If Jira does not answer a change properly, Fettle tries it again a few times over about 15 minutes. Meanwhile, only later changes to the same issue wait for it. After that, Fettle tells you and leaves the decision to you. If Fettle cannot tell whether a comment has arrived, it asks you before sending it again. One exception: an internal comment can arrive twice if the connection breaks while it is sent and someone rewrites or deletes it in Jira right after that.

## If something goes wrong

If Fettle cannot show a list, a board or an issue because of an error of its own, it says so in that place. Everything else keeps working. "Try again" loads the place once more, without filters that are not saved, and the message is gone as soon as you go somewhere else. If the error affects the whole window, you can also go to "My issues", which closes the other tabs, or reload Fettle. Unsent texts are saved before that, and Fettle does not reload while it cannot save one.

If the sync stops because of an error, the bottom right corner says so. It starts again on its own, after a minute at first and later after up to 15 minutes, or when you come back to the window.

A setting of the view that is damaged or comes from a newer version, such as the order of a list, goes back to the default.

### Report a problem

"Report a problem" is at the end of the settings (Cmd+,) and on the message that appears when Fettle cannot show a list, a board, an issue or the whole window. It shows the diagnostics: the version of Fettle and of your system, the size of the database and the latest part of the log. "Copy diagnostics" copies exactly this text, and "Open GitHub" opens an empty form in the browser. Paste the text there and describe what happened. Fettle sends nothing on its own. Everyone can read a report, so leave out names, issues and everything else from your Jira, also in screenshots.

The log only knows what Fettle itself does:

- when it was started, with its version and your system
- every sync, with how long it took and what kind of error stopped it
- every request to Jira and for its files, with its status and how long it took, but only the fixed parts of its address: `/rest/api/3/issue/*/comment`
- errors of the database, of files, of the saved login and in the window: only their kind, their number and the place in the code of Fettle

It never contains your login, the address of your site, names, keys of issues or anything that somebody has written. The messages of errors are not in it either, because they can quote all of that. The times are in UTC.

The log is the file `fettle.log`, next to the database whose place the settings show. When it reaches 500 kB, it becomes `fettle.old.log` and a new one begins, so both together never need more than 1 MB. They stay when you log out, and you can delete them at any time. If the log cannot be written, for example because the disk is full, Fettle works as before.

## Command-line program

```sh
fettle-cli login         # check your Jira login and save it
fettle-cli fetch         # sync once, without the app
fettle-cli list          # list them, also offline
fettle-cli search kettle # search by key and summary, also offline
```

In development, use `cargo run -p fettle-cli` instead of `fettle-cli`. It shares its data with `bun run app` in the main checkout, not in worktrees.

`login` does the same as logging in inside the app. If Fettle is open, restart it afterwards. Issues are saved in `~/Library/Application Support/dev.sprotte.fettle/fettle.db` and files of attachments and pictures of people in `~/Library/Caches/dev.sprotte.fettle/files`. Logging out and switching the account remove both.

For scripts, `fetch` and the app use `FETTLE_SITE`, `FETTLE_EMAIL` and `FETTLE_TOKEN` instead of the saved login when all three are set.

## Updates

On the Mac, a downloaded Fettle asks GitHub once a day whether there is a new version, and shows it at the bottom of the sidebar. A click on it shows what is new. "Update and restart" installs it, and nothing is installed without that. In the settings, you can look for a new version at any time or turn the daily check off.

The login is in the macOS Keychain, which only lets known programs read it. Fettle has no certificate from Apple yet, so every update is a new program for macOS. It asks for the password of your Mac before Fettle may use the login: choose "Always Allow". Versions up to 0.8.0 only know one login. If you go back to one of them and log in or out there, the logins of your other accounts are gone. A newer Fettle then asks for them again. Your unsent changes stay.

On Windows, the Microsoft Store installs new versions, so Fettle has no settings for that. The Store shows a higher number than Fettle: 1.6.0 there is 0.6.0. The login is in the Credential Manager, which does not ask.

To remove Fettle from Windows, log out in the settings first, because Windows keeps the login otherwise. Then open the Start menu, right-click Fettle and choose "Uninstall". This deletes your issues from the PC, also changes that are not in Jira yet.

### If you build Fettle yourself

A version that you have built does not look for updates. Quit Fettle, get the new version with `git pull` and run `bun run install-app` again. To switch to the download, quit Fettle and drag the downloaded one over it. Your login, issues and unsent changes stay.

A certificate of your own avoids the question about the login. It costs nothing and is only valid on this Mac:

```sh
bun run create-certificate    # once: macOS asks for your password
bun run install-app           # signs Fettle with it from now on
```

When you open Fettle after that, macOS asks one last time: choose "Always Allow". Every later update asks for the password of your Mac once, in the terminal, because the Keychain also remembers the exact build of a program without a certificate from Apple. If you leave that out, macOS asks when Fettle starts, as before. To undo it, delete "Fettle Code Signing" in the app Keychain Access.

A certificate from Apple's paid developer program would make even the password unnecessary.

## Going back to an older version

An older version cannot open the database of a newer one. Before a new version changes the database, it therefore keeps a copy next to it, `fettle.before-update.db`. There is only the latest one, and logging out or switching the account deletes it.

This only works on the Mac, because the Microsoft Store has just the latest version. To go back, quit Fettle and install the older version. All versions are on the [page of the releases](https://github.com/sprotte-dev/fettle/releases). If it opens your data, you are done. Only if it says that the database was created by a newer version, quit it again and use the copy:

1. In `~/Library/Application Support/dev.sprotte.fettle`, move `fettle.db`, `fettle.db-wal` and `fettle.db-shm` to another folder, as far as they exist.
2. Rename `fettle.before-update.db` to `fettle.db`.

The copy is from the last update that tried to change the database, which can be several versions ago. Only versions that know its format can open it. What you have written since then and what is not in Jira yet is only in the files you have moved. Changes that were waiting at that time are waiting again, so a comment can arrive in Jira twice. The moved files contain issues, and logging out does not delete them: do that yourself when you no longer need them.
