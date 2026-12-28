// @vitest-environment jsdom
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { expect, test } from "vitest";
import type { ProjectChoice } from "../backend";
import {
  backend,
  finishSync,
  issue,
  ISSUES,
  makeNarrow,
  renderApp,
  STATUSES,
  SYNCED,
  useBackend,
} from "../testing";

useBackend();

async function openOnlyResult(user: UserEvent, query: string) {
  await user.keyboard("{Meta>}k{/Meta}");
  await user.type(screen.getByRole("combobox"), query);
  const dialog = screen.getByRole("dialog");
  await waitFor(() => expect(within(dialog).getAllByRole("option")).toHaveLength(1));
  await user.keyboard("{Enter}");
}

const project = (id: string, name: string, isChosen: boolean): ProjectChoice => ({
  id,
  key: name.toUpperCase(),
  name,
  isChosen,
  boards: [
    { id, name: `${name} board`, projectId: id, kind: "kanban", columns: null, sprints: [] },
  ],
});

test("shows the chosen projects with their boards and opens them", async () => {
  backend.projects = [project("1", "Kitchen", true), project("2", "Attic", false)];
  backend.lists = { "project:1": ["3"] };
  const user = await renderApp();

  const sidebar = screen.getByRole("navigation", { name: "Lists" });
  await within(sidebar).findByRole("button", { name: "Kitchen" });
  expect(within(sidebar).queryByRole("button", { name: "Attic" })).toBeNull();

  await user.click(within(sidebar).getByRole("button", { name: "Kitchen" }));
  await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(1));
  await user.click(within(sidebar).getByRole("button", { name: "Kitchen board" }));
  screen.getByRole("heading", { name: "Kitchen board" });
  await screen.findByText("This board is no longer in Jira");
});

test("marks lists in the sidebar that are loading or have failed", async () => {
  backend.states = {
    sprint: { ...SYNCED, isLoading: true },
    recent: { ...SYNCED, error: "Jira is busy" },
  };
  await renderApp();

  await screen.findByRole("button", { name: /Current sprint ?Loading/ });
  screen.getByRole("button", { name: /Recently opened ?Jira is busy/ });

  backend.states = {};
  await finishSync({ changed: { issues: [], lists: [{ kind: "sprint" }] } });
  await screen.findByRole("button", { name: "Current sprint" });
});

test("reads the projects again when the sync finds others", async () => {
  await renderApp();

  backend.projects = [project("1", "Kitchen", true)];
  await finishSync({ changed: { issues: [], lists: [], projects: true } });

  await screen.findByRole("button", { name: "Kitchen" });
});

test("hides the sidebar, and lays it over the list in a small window", async () => {
  const user = await renderApp();
  await user.keyboard("{Meta>}b{/Meta}");
  expect(screen.queryByRole("navigation")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Show or hide the sidebar" }));
  screen.getByRole("navigation");
});

test("closes the sidebar of a small window after choosing a list", async () => {
  makeNarrow();
  const user = await renderApp();
  expect(screen.queryByRole("navigation")).toBeNull();

  await user.keyboard("{Meta>}b{/Meta}");
  expect(document.activeElement?.textContent).toBe("My issues");
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("navigation")).toBeNull();

  await user.keyboard("{Meta>}b{/Meta}");
  await user.click(screen.getByRole("button", { name: "Current sprint" }));
  await screen.findByText("No current sprint");
  expect(screen.queryByRole("navigation")).toBeNull();
});

test("finds an issue with Cmd+K and opens it", async () => {
  const user = await renderApp();

  await user.keyboard("{Meta>}k{/Meta}");
  const dialog = screen.getByRole("dialog");
  await user.type(within(dialog).getByRole("combobox"), "kettle");
  await waitFor(() => expect(within(dialog).getAllByRole("option")).toHaveLength(2));
  await user.keyboard("{ArrowDown}{Enter}");

  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("heading", { name: "Descale the kettle" })).toBeTruthy();
});

test("says when no issue matches", async () => {
  const user = await renderApp();

  await user.keyboard("{Meta>}k{/Meta}");
  await user.type(screen.getByRole("combobox"), "coffee");

  await screen.findByText("Nothing matches");
});

test("does not open an old result while a new search is running", async () => {
  const user = await renderApp();
  await user.keyboard("{Meta>}k{/Meta}");
  const dialog = screen.getByRole("dialog");
  await within(dialog).findAllByRole("option");

  fireEvent.change(within(dialog).getByRole("combobox"), { target: { value: "tea tins" } });
  await user.type(within(dialog).getByRole("combobox"), "{Enter}");
  await user.click(within(dialog).getAllByRole("option")[0]);

  expect(screen.queryByRole("article")).toBeNull();
});

test("starts at the top for every new search", async () => {
  const user = await renderApp();
  await user.keyboard("{Meta>}k{/Meta}");
  const dialog = screen.getByRole("dialog");
  await within(dialog).findAllByRole("option");
  const results = within(dialog).getByRole("listbox");
  results.scrollTop = 500;

  await user.type(within(dialog).getByRole("combobox"), "k");

  expect(results.scrollTop).toBe(0);
});

test("updates an open search when the window gets focus", async () => {
  const user = await renderApp();
  await user.keyboard("{Meta>}k{/Meta}");
  const dialog = screen.getByRole("dialog");
  await waitFor(() => expect(within(dialog).getAllByRole("option")).toHaveLength(4));

  backend.issues = ISSUES.slice(0, 1);
  fireEvent.focus(window);

  await waitFor(() => expect(within(dialog).getAllByRole("option")).toHaveLength(1));
});

test("opens a found issue that the list does not have yet", async () => {
  const user = await renderApp();
  backend.issues = [...ISSUES, issue(99, "Polish the spoons", "toDo")];

  await openOnlyResult(user, "spoons");

  await screen.findByRole("heading", { name: "Polish the spoons" });
});

test("recovers after a failed search", async () => {
  const user = await renderApp();
  await user.keyboard("{Meta>}k{/Meta}");
  const input = screen.getByRole("combobox");

  fireEvent.change(input, { target: { value: "broken" } });
  await screen.findByText("The search failed: The disk is full");
  fireEvent.change(input, { target: { value: "kettle" } });

  await waitFor(() =>
    expect(within(screen.getByRole("dialog")).getAllByRole("option")).toHaveLength(2),
  );
});

test("shows when the last sync was and why the latest one failed", async () => {
  await renderApp();
  await screen.findByText("Synced 1 Dec");

  const error = "Could not reach Jira.";
  await finishSync({ status: { ...backend.status, error } });

  await screen.findByText("Could not reach Jira. Synced 1 Dec");
});

test("leaves Enter to a focused button", async () => {
  const user = await renderApp();

  screen.getByRole("button", { name: /Search/ }).focus();
  await user.keyboard("{Enter}");

  expect(screen.getByRole("dialog")).toBeTruthy();
  expect(screen.queryByRole("article")).toBeNull();
});

test("opens a found issue that is in neither list", async () => {
  backend.issues = [...ISSUES, { ...issue(6, "Fix the spout", "toDo"), isMine: false }];
  const user = await renderApp();

  await openOnlyResult(user, "spout");
  await screen.findByRole("heading", { name: "Fix the spout" });
  await user.keyboard("a");
  await screen.findByRole("dialog", { name: "Assign DEMO-6" });
});

test("explains rejected changes one after another", async () => {
  backend.changes = {
    waiting: 2,
    rejected: [
      {
        id: 7,
        issueId: "2",
        issueKey: "DEMO-2",
        edit: { field: "status", value: STATUSES[2] },
        reason: "Someone else changed the status to To Do.",
        isConflict: true,
      },
      {
        id: 8,
        issueId: "3",
        issueKey: "DEMO-3",
        edit: { field: "comment", value: "Hello" },
        reason: "Jira says no.",
        isConflict: false,
      },
    ],
  };
  const user = await renderApp();
  await screen.findByText(/2 changes waiting/);
  await screen.findByText("DEMO-2: Status not changed to Done.");

  await user.click(screen.getByRole("button", { name: "Change anyway" }));
  await screen.findByText('DEMO-3: Comment not added: "Hello".');
  await user.click(screen.getByRole("button", { name: "Dismiss" }));

  await waitFor(() => expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull());
  expect(backend.requests).toEqual([
    ["retry_change", 7],
    ["discard_change", 8],
  ]);
});

test("finds actions with Cmd+K and runs them on the selected issue", async () => {
  backend.projects = [project("1", "Kitchen", true)];
  const user = await renderApp();
  await screen.findByRole("button", { name: "Kitchen" });

  await user.keyboard("{Meta>}k{/Meta}assign");
  const dialog = screen.getByRole("dialog");
  within(dialog).getByRole("option", { name: /^Assign ?A$/ });
  await user.keyboard("{Enter}");
  await screen.findByRole("dialog", { name: "Assign DEMO-2" });
  await user.click(screen.getByRole("dialog"));

  // There is no open issue to comment on.
  await user.keyboard("{Meta>}k{/Meta}comment");
  await screen.findByText("Nothing matches");
  await user.clear(screen.getByRole("combobox"));
  await user.keyboard("kitchen board{Enter}");
  screen.getByRole("heading", { name: "Kitchen board" });
});

test("leaves the covered list alone and gives the focus back in a small window", async () => {
  makeNarrow();
  const user = await renderApp();
  await user.keyboard("{Enter}");
  const article = await screen.findByRole("article");
  expect(document.activeElement).toBe(article);

  await user.keyboard("f");
  expect(screen.queryByRole("search")).toBeNull();
  await user.keyboard("{Meta>}b{/Meta}{Escape}");
  expect(document.activeElement).toBe(article);
});
