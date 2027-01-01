# Changelog

What is new in each version, in words for users. Fettle shows these texts before an update, so they only use paragraphs and lists with `-`.

## 0.8.0

- Select several issues in a list and change them at once: status, assignee, priority, labels, sprint, components and releases. Click the box in front of a row, or press T, Shift+↑ and Shift+↓. Fettle says beforehand which issues cannot change, and asks only once for what Jira requires.
- On the page of a release, Shift+V moves an issue, or all selected ones, to another release.
- Paste or drop a picture into a description or a comment, and it appears right there in the text, in Fettle and in Jira. In a service project, a picture stays a normal attachment, and while you create an issue, this does not work yet.
- Issues show their web links, such as pages in Confluence or designs. Open them with a click, add new ones, and remove wrong ones.
- Flag an issue as an impediment, or remove the flag, with X.
- Watch an issue, or stop watching it, with Shift+S or the eye at its top. Your inbox follows your choice.
- Delete attachments with a right-click, if Jira allows it. This also removes the copy that Fettle keeps on your computer.
- Copy a name for a Git branch, such as `TEA-12-order-more-tea`, with Shift+B.
- Trying a refused change again, or editing it, no longer replaces a newer text that is still waiting to be sent.

On the Mac, the system asks for your password after the update, because Fettle has no certificate from Apple yet. Choose "Always Allow".

## 0.7.0

- Reply to comments, and edit or delete your own, also without a connection. In a service project, a reply is only for your team unless you choose otherwise. Press Shift+C to reply and Shift+M to edit.
- "Releases" below a project shows all of its releases and their issues. You can create, change and finish releases there, and add issues to them.
- "Report a problem" at the end of the settings shows what went wrong lately. You can copy it into a report on GitHub. It contains no login, names, issues or texts, and Fettle sends nothing on its own.
- Fettle can open by itself after you log in to your computer. The setting is off at first.
- To log in, you only paste a token from Atlassian. Two weeks before it ends, Fettle reminds you to renew it. For a token from an older version, it cannot do that.
- On Windows, the icon next to the clock shows the number of unread issues.
- The inbox no longer misses mentions in comments that someone has edited, and issues that were deleted leave it.
- A change that Jira does not accept no longer holds up your other changes or the news.
- When you change a status, Fettle asks before it replaces what someone else has filled in, and nothing that you have chosen gets lost.
- If something in the window fails, the rest of Fettle keeps working, and you can try again.
- Lists and the inbox also load completely when Jira is slow.

On the Mac, the system asks for your password after the update, because Fettle has no certificate from Apple yet. Choose "Always Allow".

## 0.6.0

- Attachments open in Fettle: text, CSV files as a table, Markdown, JSON and PDF. This also works for links to them in a comment.
- Boards show their swimlanes from Jira. Press V to group the cards by assignee, priority, epic or another field instead.
- Replies are below the comment they answer.
- In the side panel, the description comes right after the main fields. "Choose main fields" decides which ones these are, and "All fields" shows the others.
- The inbox can show only what is unread. Click "Unread" at the top or press Shift+U.
- Issues that are flagged as an impediment have a flag.
- When you change a status, you can also fill in the optional fields that Jira offers for it. Choose "More fields" or press Shift+Enter.

On the Mac, the system asks for your password after the update, because Fettle has no certificate from Apple yet. Choose "Always Allow".

## 0.5.0

- See the history of an issue: who has changed what, with the value before and after. Press Shift+H to switch between comments, history and both.
- Issues show the same tabs for their fields as in Jira.
- On large screens, the comments are next to the description.
- Go back and forward with the side buttons of your mouse.
- The Dock icon shows the number of unread issues, even if nobody has mentioned you. For that, macOS asks whether Fettle may send you notifications. Choose "Allow".
- A tab has the name of the issue that is open in it.
- The full view of an issue has only one scrollbar, and long names no longer run past the edge.

After the update, macOS asks for the password of your Mac, because Fettle has no certificate from Apple yet. Choose "Always Allow".

## 0.4.0

- Tabs keep several issues and lists open. Cmd+click or Cmd+Enter opens one in a new tab.
- See two tabs side by side. Press Shift+Enter on an issue, or drag a tab onto the left or right half of the window.
- An issue can cover its list, with its fields next to the texts. Press Z, or Enter a second time.
- Go back and forward with Cmd+← and Cmd+→, or with the arrows at the top of the sidebar.
- Links to issues on your Jira site open in Fettle instead of the browser.
- When you choose a version, the unreleased ones come first.
- Every comment has a box of its own, so you can see where it starts and ends.
- A click on a link in a description no longer starts editing it.

After the update, macOS asks for the password of your Mac, because Fettle has no certificate from Apple yet. Choose "Always Allow".

## 0.3.0

- Collapse groups in lists, such as a long backlog. Click the title of a group, or press G.
- Change the reporter of an issue, where Jira allows it.
- A new issue already shows the default values from Jira.
- What you fill in for a new status stays when you close the form. Choose the same status again to go on.
- The settings now also let you choose the fields of your lists.
- The menu for sorting and grouping has sections.
- Fettle loads less data from Jira.

After the update, macOS asks for the password of your Mac, because Fettle has no certificate from Apple yet. Choose "Always Allow".

## 0.2.0

The first version to download. You no longer have to build Fettle yourself.

- Fettle looks for new versions once a day and installs them when you want. You can turn this off in the settings.
- One download for Macs with Apple Silicon and with Intel.
