// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { expect, onTestFinished, test, vi } from "vitest";
import * as commands from "../backend";
import * as pictures from "../shared/Avatar";
import type {
  Edit,
  FilledField,
  Issue,
  ProjectChoice,
  RejectedChange,
  Transition,
} from "../backend";
import { App } from "./App";
import {
  backend,
  EMPTY_CONTENT,
  finishSync,
  issue,
  ISSUES,
  makeNarrow,
  plain,
  renderApp,
  SAM,
  STATUSES,
  SYNCED,
  useBackend,
} from "../testing";

useBackend();

async function openOnlyResult(user: UserEvent, query: string) {
  const dialog = await search(user, query);
  await waitFor(() => expect(dialog.getAllByRole("option")).toHaveLength(1));
  await user.keyboard("{Enter}");
}

const project = (id: string, name: string, isChosen: boolean): ProjectChoice => ({
  id,
  key: name.toUpperCase(),
  name,
  isChosen,
  boards: [
    {
      id,
      name: `${name} board`,
      projectId: id,
      kind: "kanban",
      columns: null,
      sprints: [],
      swimlanes: null,
    },
  ],
  releases: [],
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
  await finishSync({ changed: { lists: [{ kind: "project", id: "1" }], projects: true } });

  await screen.findByRole("button", { name: "Kitchen" });
});

test("toggles the sidebar in a wide window with Cmd+B and the toolbar button", async () => {
  const user = await renderApp();
  await user.keyboard("{Meta>}b{/Meta}");
  expect(screen.queryByRole("navigation")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Show or hide the sidebar" }));
  screen.getByRole("navigation");
});

test("changes the width of the sidebar and remembers it", async () => {
  // jsdom has no layout.
  const offsetWidth = vi
    .spyOn(HTMLElement.prototype, "offsetWidth", "get")
    .mockImplementation(function (this: HTMLElement) {
      return Math.min(parseInt(this.style.width) || 200, 400);
    });
  onTestFinished(() => offsetWidth.mockRestore());
  Element.prototype.setPointerCapture = () => {};
  const user = await renderApp();
  const sidebar = () => screen.getByRole("navigation", { name: "Lists" });
  const edge = () => sidebar().querySelector(".edge")!;
  function drag(from: number, to: number) {
    fireEvent.pointerDown(edge(), { clientX: from });
    fireEvent.pointerMove(edge(), { clientX: to });
    fireEvent.lostPointerCapture(edge());
  }

  drag(202, 302);
  fireEvent.pointerMove(edge(), { clientX: 350 });
  expect(sidebar().style.width).toBe("300px");
  await user.keyboard("{Meta>}b{/Meta}");
  await user.keyboard("{Meta>}b{/Meta}");
  expect(sidebar().style.width).toBe("300px");

  drag(300, 900);
  expect(sidebar().style.width).toBe("400px");

  fireEvent.doubleClick(edge());
  expect(sidebar().style.width).toBe("");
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
  screen.getByRole("heading", { name: "Descale the kettle" });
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

test("shows the Jira result selected by Enter even if the local search fails", async () => {
  backend.jira = [issue(70, "Broken mug", "toDo")];
  const user = await renderApp();
  const dialog = await search(user, "broken");
  await dialog.findByText("The search failed: The disk is full");
  await dialog.findByText("1 more in all of Jira");
  expect(dialog.getByRole("option", { selected: true }).textContent).toContain("Broken mug");
  await user.keyboard("{Enter}");
  await screen.findByRole("article", { name: "DEMO-70" });
});

test("keeps actions usable and skips cached issues after a failed search refresh", async () => {
  backend.issues = [...ISSUES, issue(70, "Assign a mug", "toDo")];
  const user = await renderApp();
  const dialog = await search(user, "assign");
  await dialog.findByText("Assign a mug");
  const read = vi.spyOn(commands, "searchIssues").mockRejectedValueOnce("Disk full");
  onTestFinished(() => read.mockRestore());

  await finishSync({ changed: { issues: ["70"] } });
  await dialog.findByText("The search failed: Disk full");
  expect(dialog.queryByText("Assign a mug")).toBeNull();
  await user.keyboard("{ArrowDown}{Enter}");
  await screen.findByRole("dialog", { name: "Assign DEMO-2" });
});

test("retries a key if its issue vanished before it could be read", async () => {
  const user = await renderApp();
  const dialog = await search(user, "demo-2");
  const read = vi.spyOn(commands, "readIssue").mockResolvedValueOnce(null);
  onTestFinished(() => read.mockRestore());

  await user.keyboard("{Enter}");
  await dialog.findByText("DEMO-2 is no longer saved. Try again.");
  await user.keyboard("{Enter}");
  await screen.findByRole("article", { name: "DEMO-2" });
});

test("keeps the newest sync status when an earlier inbox read finishes late", async () => {
  await renderApp();
  const retry = vi.spyOn(pictures, "retryPictures");
  onTestFinished(() => retry.mockRestore());
  let finish!: () => void;
  backend.onReadInbox = () => new Promise<void>((resolve) => (finish = resolve));
  await finishSync({ changed: { lists: [{ kind: "inbox" }] } });
  await finishSync({ status: { lastSync: null, error: "Jira is offline." } });
  await screen.findByText("Jira is offline.");
  await act(async () => finish());

  screen.getByText("Jira is offline.");
  expect(retry).not.toHaveBeenCalled();
});

test("retries listening for syncs and reads changes missed before registration", async () => {
  const listen = vi.spyOn(commands, "onSync").mockRejectedValueOnce("Listener unavailable");
  onTestFinished(() => listen.mockRestore());
  const user = userEvent.setup();
  render(<App />);
  await screen.findByText("Listener unavailable");

  backend.projects = [project("1", "Kitchen", true)];
  await user.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByRole("button", { name: "Kitchen" });
  await finishSync({ status: { lastSync: null, error: "Jira is offline." } });
  await screen.findByText("Jira is offline.");
});

test("shows when the last sync was and why the latest one failed", async () => {
  vi.setSystemTime(new Date(2026, 11, 29));
  onTestFinished(() => {
    vi.useRealTimers();
  });
  backend.status.lastSync = new Date(2026, 11, 1, 11).toISOString();
  await renderApp();
  await screen.findByText("Synced 1 Dec");

  const error = "Could not reach Jira.";
  await finishSync({ status: { ...backend.status, error } });

  await screen.findByText("Could not reach Jira. Synced 1 Dec");
});

test("leaves Enter to a focused button", async () => {
  const user = await renderApp();

  screen.getByRole("button", { name: "Search" }).focus();
  await user.keyboard("{Enter}");

  screen.getByRole("dialog");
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
        ...rejection(
          { field: "status", value: STATUSES[2] },
          "Someone else changed the status to To Do.",
        ),
        isConflict: true,
      },
      {
        ...rejection({ field: "comment", value: { body: plain("Hello") } }, "Jira says no."),
        id: 8,
        issueId: "3",
        issueKey: "DEMO-3",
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

test("explains the same rejected change of several issues together", async () => {
  const value = { id: "2", name: "Winter" };
  const edit: Edit = {
    field: "entries",
    value: {
      id: "fixVersions",
      name: "Fix versions",
      type: "versions",
      added: [value],
      removed: [],
    },
  };
  const ids = [1, 2, 3, 4, 5, 6, 7, 8];
  const changes = ids.map((id) => ({
    ...rejection(edit, id === 3 ? "The issue is locked." : "The release is archived."),
    id,
    issueId: String(id),
    issueKey: `DEMO-${id}`,
  }));
  const other = {
    ...rejection({ field: "labels", value: { added: ["hot"], removed: [] } }, "No"),
    id: 9,
  };
  backend.changes = { waiting: 0, rejected: [...changes, other] };
  const user = await renderApp();
  const alert = within(await screen.findByRole("alert"));
  alert.getByText("DEMO-1, DEMO-2, DEMO-3, DEMO-4, DEMO-5 and 3 more: Fix versions not changed.");
  alert.getByText("DEMO-3: The issue is locked.");
  alert.getByText("1 of 2");

  await user.click(alert.getByRole("button", { name: "Try again" }));
  await screen.findByText(/Labels not changed/);
  expect(backend.requests).toEqual([["retry_changes", ids]]);
});

test("names every kind of rejected change", async () => {
  const field = { id: "7", name: "Severity" };
  const chosen = { id: "1", name: "High" };
  const expected: [Edit, string][] = [
    [{ field: "assignee", value: SAM }, "Not assigned to Sam Potter."],
    [{ field: "assignee", value: null }, "Assignee not removed."],
    [{ field: "summary", value: "Tea" }, 'Summary not changed to "Tea".'],
    [{ field: "description", value: plain("Tea") }, "Description not changed."],
    [{ field: "priority", value: chosen }, "Priority not changed to High."],
    [{ field: "priority", value: null }, "Priority not removed."],
    [{ field: "labels", value: { added: ["tea"], removed: [] } }, "Labels not changed."],
    [{ field: "due", value: "2027-01-31" }, "Due date not changed to 2027-01-31."],
    [{ field: "due", value: null }, "Due date not removed."],
    [{ field: "parent", value: { id: "9", key: "DEMO-9", summary: "" } }, "Not moved to DEMO-9."],
    [{ field: "parent", value: null }, "Parent not removed."],
    [
      { field: "entries", value: { ...field, type: "choices", added: [chosen], removed: [] } },
      "Severity not changed.",
    ],
    [{ field: "field", value: { ...field, type: "choice", value: null } }, "Severity not emptied."],
    [
      {
        field: "field",
        value: { ...field, type: "choice", value: { kind: "choices", content: [chosen] } },
      },
      "Severity not changed to High.",
    ],
  ];
  backend.changes = {
    waiting: 0,
    rejected: expected.map(([edit], id) => ({ ...rejection(edit, "No"), id })),
  };
  const user = await renderApp();

  for (const [, text] of expected) {
    await screen.findByText(`DEMO-2: ${text}`);
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
  }
  await waitFor(() => expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull());
});

test("keeps a rejected change when its issue or the draft of it cannot be saved", async () => {
  const value = { id: "7", name: "Notes", type: "longText" as const };
  const notes = { kind: "longText" as const, content: plain("Mind the steam") };
  const edit: Edit = { field: "field", value: { ...value, value: notes } };
  backend.changes = {
    waiting: 0,
    rejected: [{ ...rejection(edit, "No"), issueId: "404", issueKey: "DEMO-404" }],
  };
  const user = await renderApp();
  await screen.findByText("DEMO-404: Notes not changed.");
  await user.click(screen.getByRole("button", { name: "Edit" }));
  await screen.findByText("The issue is not saved any more.");

  backend.changes = { waiting: 0, rejected: [rejection(edit, "No")] };
  await finishSync({});
  await screen.findByText("DEMO-2: Notes not changed.");
  backend.onSaveDraft = () => Promise.reject("The disk is full");
  await user.click(screen.getByRole("button", { name: "Edit" }));
  await screen.findByText("The disk is full");
  expect(backend.requests).toEqual([]);
});

const rejection = (edit: Edit, reason: string, isIncomplete = false): RejectedChange => ({
  id: 7,
  issueId: "2",
  issueKey: "DEMO-2",
  edit,
  before: null,
  reason,
  isConflict: false,
  isIncomplete,
  hasArrived: false,
});
const NEEDS_RESOLUTION = rejection(
  { field: "status", value: STATUSES[2] },
  "Jira needs a resolution for this.",
  true,
);

test("lets the user fill in one by one what several issues need", async () => {
  const edit: Edit = { field: "status", value: STATUSES[2] };
  const rejected = ["1", "2"].map((issueId, index) => ({
    ...rejection(edit, "Jira needs a resolution for this.", true),
    id: index + 1,
    issueId,
    issueKey: `DEMO-${issueId}`,
  }));
  backend.changes = { waiting: 0, rejected };
  const user = await renderApp();
  const alert = () => within(screen.getByRole("alert"));
  alert().getByText(/^DEMO-1, DEMO-2: /);
  expect(alert().queryByRole("button", { name: "Try again" })).toBeNull();
  await user.click(alert().getByRole("button", { name: "Fill in one by one" }));
  alert().getByText(/^DEMO-1: /);
  alert().getByText("1 of 2");
  alert().getByRole("button", { name: "Fill in" });

  // The next time, it is one message again.
  const again = rejected.map((change) => ({ ...change, id: change.id + 2 }));
  backend.changes = { waiting: 0, rejected: again };
  await finishSync({});
  await screen.findByText(/^DEMO-1, DEMO-2: /);
});

test("lets the user decide one by one when others have changed several issues", async () => {
  const edit: Edit = { field: "status", value: STATUSES[2] };
  const rejected = ["1", "2"].map((issueId, index) => ({
    ...rejection(edit, "Someone else changed the status to To Do."),
    isConflict: true,
    id: index + 1,
    issueId,
    issueKey: `DEMO-${issueId}`,
  }));
  backend.changes = { waiting: 0, rejected };
  const user = await renderApp();
  const alert = () => within(screen.getByRole("alert"));
  alert().getByRole("button", { name: "Change anyway" });
  await user.click(alert().getByRole("button", { name: "Decide one by one" }));
  alert().getByText(/^DEMO-1: /);
  await user.click(alert().getByRole("button", { name: "Dismiss" }));
  await screen.findByText(/^DEMO-2: /);
  expect(backend.requests).toEqual([["discard_change", 1]]);
});

test("counts rejected changes at logout and explains that they need attention", async () => {
  backend.changes = { waiting: 0, rejected: [NEEDS_RESOLUTION] };
  const user = await renderApp();
  await user.keyboard("{Meta>},{/Meta}");
  await user.click(await screen.findByRole("button", { name: "Log out" }));

  const dialog = within(screen.getByRole("dialog", { name: "Log out?" }));
  dialog.getByText(/1 change is not in Jira yet.*Rejected changes need your attention/);
});

test("asks for a resolution when Jira has refused a status without one", async () => {
  backend.changes = { waiting: 0, rejected: [NEEDS_RESOLUTION] };
  // Fettle did not know about it before.
  backend.onLoad = () => {
    const resolutions = [{ id: "10", name: "Fixed" }];
    backend.transitions = [
      {
        to: STATUSES[2],
        needsInput: false,
        resolutions,
        fields: [],
        optional: [],
        hasUnknownForm: false,
      },
    ];
  };
  const user = await renderApp();

  await user.click(await screen.findByRole("button", { name: "Fill in" }));
  await screen.findByRole("dialog", { name: "Resolution for Done" });
  await user.keyboard("fix{Enter}");

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(backend.requests).toEqual([
    ["2", { field: "status", value: { ...STATUSES[2], resolution: { id: "10", name: "Fixed" } } }],
    ["discard_change", 7],
  ]);
});

test("asks again for what Jira still misses and keeps what was filled in", async () => {
  const reviewer = { id: "11", name: "Reviewer", type: "text" } as const;
  const severity = { id: "12", name: "Severity", type: "text" } as const;
  const given: FilledField = { ...reviewer, value: { kind: "text", content: "Robin" } };
  backend.changes = {
    waiting: 0,
    rejected: [
      rejection(
        { field: "status", value: { ...STATUSES[2], fields: [given] } },
        "Jira needs Severity for this.",
        true,
      ),
    ],
  };
  backend.transitions = [
    {
      to: STATUSES[2],
      needsInput: false,
      resolutions: [],
      fields: [reviewer, severity].map((field) => ({ ...field, isRequired: true })),
      optional: [],
      hasUnknownForm: false,
    },
  ];
  const user = await renderApp();

  await user.click(await screen.findByRole("button", { name: "Fill in" }));
  await screen.findByRole("button", { name: "Reviewer: Robin" });
  await user.click(screen.getByRole("button", { name: "Severity: not set, required" }));
  await user.keyboard("High{Enter}");
  await user.click(screen.getByRole("button", { name: /^Change status/ }));

  await waitFor(() => expect(backend.requests).toHaveLength(2));
  expect(backend.requests).toMatchObject([
    ["2", { value: { fields: [given, { id: "12", value: { content: "High" } }] } }],
    ["discard_change", 7],
  ]);
});

/** Like the ones that some workflows have from every status. */
const ASKS_FOR_NOTHING: Transition = {
  to: STATUSES[2],
  needsInput: false,
  resolutions: [],
  fields: [],
  optional: [],
  hasUnknownForm: false,
};

test.each([
  ["no way", []],
  ["a way without a resolution", [ASKS_FOR_NOTHING]],
])("a finished issue with %s to its status keeps what was filled in", async (_, transitions) => {
  const notes = { id: "11", name: "Notes", type: "text" } as const;
  const given: FilledField = { ...notes, value: { kind: "text", content: "Ok" } };
  const resolution = { id: "12", name: "Duplicate" };
  const edit: Edit = { field: "status", value: { ...STATUSES[2], resolution, fields: [given] } };
  backend.changes = { waiting: 0, rejected: [rejection(edit, "The notes are too short.")] };
  // The user has not heard of what is in Jira now.
  const before: Edit = { field: "status", value: STATUSES[0] };
  backend.changes.rejected[0].before = before;
  backend.contents["2"] = { ...EMPTY_CONTENT, fields: [given] };
  // Someone else has finished the issue already, which only the next answer tells.
  backend.onLoad = () => {
    backend.issues = ISSUES.map((issue) =>
      issue.id === "2" ? { ...issue, status: STATUSES[2] } : issue,
    );
  };
  backend.transitions = transitions;
  const user = await renderApp();

  await screen.findByText(/Status Done with resolution Duplicate, Notes not saved/);
  await user.click(screen.getByRole("button", { name: "Edit" }));
  await user.click(await screen.findByRole("button", { name: "Notes: Ok" }));
  await user.keyboard("Tested{Enter}");
  await user.click(screen.getByRole("button", { name: /^Change status/ }));

  await waitFor(() => expect(backend.requests).toHaveLength(2));
  expect(backend.requests).toMatchObject([
    [
      "2",
      { value: { id: STATUSES[2].id, resolution, fields: [{ value: { content: "Tested" } }] } },
    ],
    ["discard_change", 7],
  ]);
  expect(backend.before).toEqual([{ ...before, value: { ...STATUSES[0], fields: [] } }]);
});

test("keeps what a rejected status contains when there is an unfinished form as well", async () => {
  const text = (id: string, name: string, content: string): FilledField => ({
    id,
    name,
    type: "text",
    value: { kind: "text", content },
  });
  const [notes, reviewer] = [text("11", "Notes", "Ok"), text("12", "Reviewer", "Robin")];
  const edit: Edit = { field: "status", value: { ...STATUSES[2], fields: [notes, reviewer] } };
  backend.changes = { waiting: 0, rejected: [rejection(edit, "The notes are too short.")] };
  backend.transitions = [];
  // Jira has asked for a number for a while.
  const count: FilledField = { ...reviewer, type: "number", value: { kind: "number", content: 2 } };
  const newer = { ...STATUSES[2], fields: [text("11", "Notes", "Newer"), count] };
  backend.drafts[`status:${STATUSES[2].id} 2`] = { text: "", status: newer, before: null };
  const user = await renderApp();

  await user.click(await screen.findByRole("button", { name: "Edit" }));
  await screen.findByRole("button", { name: "Reviewer: Robin" });
  await user.click(screen.getByRole("button", { name: "Notes: Newer" }));
  await user.keyboard("Tested{Enter}");
  await user.click(screen.getByRole("button", { name: "Cancel" }));

  await user.click(await screen.findByRole("button", { name: "Edit" }));
  await screen.findByRole("button", { name: "Notes: Tested" });
  screen.getByRole("button", { name: "Reviewer: Robin" });
});

test.each([
  ["only the form has", false],
  ["both have", true],
])("an unfinished form knows a field better that %s", async (_, isInBoth) => {
  const text = (id: string, name: string, content: string): FilledField => ({
    id,
    name,
    type: "text",
    value: { kind: "text", content },
  });
  const status = (...fields: FilledField[]) => ({ ...STATUSES[2], fields });
  const given = [text("11", "Notes", "Ok")];
  if (isInBoth) given.push(text("12", "Remark", "Old"));
  const edit: Edit = { field: "status", value: status(...given) };
  const before: Edit = { field: "status", value: status(text("12", "Remark", "Older")) };
  backend.changes = { waiting: 0, rejected: [{ ...rejection(edit, "No"), before }] };
  backend.transitions = [];
  const base = [text("12", "Remark", "Newer")];
  backend.contents["2"] = { ...EMPTY_CONTENT, fields: base };
  backend.drafts[`status:${STATUSES[2].id} 2`] = {
    text: "",
    status: status(text("12", "Remark", "Mine")),
    before: null,
    base,
  };
  const user = await renderApp();
  await user.click(await screen.findByRole("button", { name: "Edit" }));
  await screen.findByRole("button", { name: "Remark: Mine" });
  await user.click(screen.getByRole("button", { name: /^Change status/ }));
  await waitFor(() => expect(backend.before).toEqual([{ ...before, value: status(...base) }]));
});

test("leaves out what Jira does not ask for any more after a rejected status", async () => {
  const text = (id: string, name: string): FilledField => ({
    id,
    name,
    type: "text",
    value: { kind: "text", content: "Ok" },
  });
  const value = {
    ...STATUSES[2],
    resolution: { id: "10", name: "Fixed" },
    fields: [text("11", "Notes"), text("12", "Effort"), text("13", "Reviewer")],
  };
  backend.changes = { waiting: 0, rejected: [rejection({ field: "status", value }, "No")] };
  backend.transitions = [
    {
      to: STATUSES[2],
      needsInput: false,
      optional: [],
      hasUnknownForm: false,
      resolutions: [{ id: "11", name: "Won't do" }],
      // It has got another type since then.
      fields: [{ id: "12", name: "Effort", type: "number", isRequired: true }],
    },
  ];
  const user = await renderApp();

  await user.click(await screen.findByRole("button", { name: "Edit" }));
  await screen.findByRole("button", { name: "Resolution: not set, required" });
  screen.getByRole("button", { name: "Effort: not set, required" });
  screen.getByRole("button", { name: "Reviewer: Ok" });

  // The same values are no change, in whatever order they were filled in.
  await user.click(screen.getByRole("button", { name: "Notes: Ok" }));
  await user.keyboard("{Meta>}a{/Meta}Tested{Enter}");
  await screen.findByRole("button", { name: "Discard" });
  await user.click(screen.getByRole("button", { name: /^Notes: / }));
  await user.clear(screen.getByRole("textbox"));
  await user.keyboard("Ok{Enter}");
  await screen.findByRole("button", { name: "Notes: Ok" });
  expect(screen.queryByRole("button", { name: "Discard" })).toBeNull();
});

test("tries again when nothing is missing for a status any more", async () => {
  backend.changes = { waiting: 0, rejected: [NEEDS_RESOLUTION] };
  const user = await renderApp();

  await user.click(await screen.findByRole("button", { name: "Fill in" }));
  await waitFor(() => expect(backend.requests).toEqual([["retry_change", 7]]));
});

test("offers Jira when it does not allow a rejected status any more", async () => {
  backend.changes = { waiting: 0, rejected: [NEEDS_RESOLUTION] };
  backend.transitions = [];
  const user = await renderApp();

  await user.click(await screen.findByRole("button", { name: "Fill in" }));
  await screen.findByText(/does not allow this status any more/);
  await user.click(screen.getByRole("button", { name: "Open in Jira" }));

  await waitFor(() =>
    expect(backend.opened).toEqual(["https://example.atlassian.net/browse/DEMO-2"]),
  );
});

test("offers Jira when a rejected status now needs more than a resolution", async () => {
  backend.changes = { waiting: 0, rejected: [NEEDS_RESOLUTION] };
  backend.onLoad = () => {
    backend.transitions = [
      {
        to: STATUSES[2],
        needsInput: true,
        resolutions: [{ id: "10", name: "Fixed" }],
        fields: [],
        optional: [],
        hasUnknownForm: false,
      },
    ];
  };
  const user = await renderApp();

  await user.click(await screen.findByRole("button", { name: "Fill in" }));
  await screen.findByText(/only works there/);
  await user.click(screen.getByRole("button", { name: "Open in Jira" }));
  expect(backend.opened).toEqual(["https://example.atlassian.net/browse/DEMO-2"]);
  expect(backend.requests).toEqual([]);
});

test("turns a rejected text into a draft again instead of losing it", async () => {
  const edit: Edit = { field: "summary", value: "Far too long" };
  // Someone else has changed it since then, which must not get lost.
  const before: Edit = { field: "summary", value: "Kettle is loud" };
  backend.changes = { waiting: 0, rejected: [{ ...rejection(edit, "Too long"), before }] };
  const user = await renderApp();

  await user.click(await screen.findByRole("button", { name: "Edit" }));
  await user.click(await screen.findByRole("button", { name: "Continue" }));

  expect(screen.getByRole("textbox", { name: "Summary" })).toHaveProperty("value", "Far too long");
  expect(backend.requests).toEqual([["discard_change", 7]]);
  expect(backend.drafts["summary 2"]).toEqual({
    text: "Far too long",
    before,
  });
});

test.each<[string, Edit]>([
  ["text", { field: "summary", value: "Older" }],
  [
    "status",
    {
      field: "status",
      value: {
        ...STATUSES[2],
        fields: [
          { id: "11", name: "Notes", type: "text", value: { kind: "text", content: "Older" } },
        ],
      },
    },
  ],
])("does not edit a rejected %s while a newer text waits", async (_, edit) => {
  backend.changes = { waiting: 1, rejected: [rejection(edit, "No")] };
  backend.transitions = [];
  backend.textWaiting = "Another change to this text is still waiting to be sent.";
  const user = await renderApp();

  await user.click(await screen.findByRole("button", { name: "Edit" }));

  await screen.findByText(backend.textWaiting);
  expect(screen.queryByRole("button", { name: /^Change status/ })).toBeNull();
  expect(backend.drafts).toEqual({});
  expect(backend.requests).toEqual([]);
});

test("keeps a rejected text while there is another unsent one", async () => {
  backend.drafts["comment 2"] = { text: "Newer", before: null };
  backend.changes = {
    waiting: 0,
    rejected: [rejection({ field: "comment", value: { body: plain("Older") } }, "No")],
  };
  const user = await renderApp();

  await user.click(await screen.findByRole("button", { name: "Edit" }));

  await screen.findByText("Finish the other unsent comment first.");
  // The reason still counts for the other buttons.
  screen.getByText("No");
  expect(backend.drafts["comment 2"].text).toBe("Newer");
  expect(backend.requests).toEqual([]);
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

test("chooses several projects with Cmd+P and leaves one that is no longer chosen", async () => {
  backend.projects = [
    project("1", "Kitchen", false),
    project("2", "Attic", false),
    project("3", "Garden", true),
  ];
  const user = await renderApp();
  const sidebar = screen.getByRole("navigation", { name: "Lists" });
  await within(sidebar).findByRole("button", { name: "Garden" });

  await user.keyboard("{Meta>}p{/Meta}");
  const dialog = screen.getByRole("dialog", { name: "Choose projects" });
  const names = within(dialog)
    .getAllByRole("option")
    .map((option) => option.textContent);
  expect(names).toEqual(["GardenGARDEN✓", "KitchenKITCHEN", "AtticATTIC"]);
  await user.keyboard("kitch{Enter}");
  await within(sidebar).findByRole("button", { name: "Kitchen" });
  await user.clear(within(dialog).getByRole("combobox"));
  await user.keyboard("attic{Enter}");
  await within(sidebar).findByRole("button", { name: "Attic" });
  await user.keyboard("{Meta>}p{/Meta}");
  expect(screen.queryByRole("dialog")).toBeNull();

  await user.click(within(sidebar).getByRole("button", { name: "Attic" }));
  screen.getByRole("heading", { name: "Attic" });
  await user.click(within(sidebar).getByRole("button", { name: "Choose projects" }));
  await user.keyboard("attic{Enter}");
  await screen.findByRole("heading", { name: "My issues" });

  await user.keyboard("{Meta>}p{/Meta}");
  await waitFor(() => expect(document.activeElement?.role).toBe("listbox"));
});

test("keeps initially chosen projects first when the picker opens before they load", async () => {
  const list = vi.spyOn(commands, "listProjects").mockImplementation(() => new Promise(() => {}));
  onTestFinished(() => list.mockRestore());
  const user = await renderApp();
  await user.keyboard("{Meta>}p{/Meta}");
  const dialog = within(screen.getByRole("dialog"));
  list.mockRestore();
  backend.projects = [project("1", "Attic", false), project("2", "Kitchen", true)];
  await finishSync({ changed: { projects: true } });

  const names = () => dialog.getAllByRole("option").map(({ textContent }) => textContent);
  expect(names()).toEqual(["KitchenKITCHEN✓", "AtticATTIC"]);
  await user.keyboard("{Enter}");
  await waitFor(() => expect(names()).toEqual(["KitchenKITCHEN", "AtticATTIC"]));
});

test("shows that a chosen project is loading, or why it cannot", async () => {
  backend.projects = [project("1", "Kitchen", true)];
  const NEW = { ...SYNCED, synced: null };
  backend.states = { "project:1": NEW };
  const user = await renderApp();

  await user.click(await screen.findByRole("button", { name: /Kitchen ?Loading/ }));
  await screen.findByText("Loading issues");

  const status = { lastSync: null, error: "Could not reach Jira." };
  await finishSync({ status });
  await screen.findByRole("button", { name: /Kitchen ?Could not reach Jira/ });
});

async function search(user: UserEvent, query: string) {
  await user.keyboard("{Meta>}k{/Meta}");
  await user.type(screen.getByRole("combobox"), query);
  return within(screen.getByRole("dialog"));
}

test("adds what only Jira has below the saved issues", async () => {
  backend.jira = [ISSUES[2], issue(70, "Return the kettle", "toDo")];
  const user = await renderApp();

  const dialog = await search(user, "kettle");
  await waitFor(() => expect(dialog.getAllByRole("option")).toHaveLength(2));
  await user.keyboard("{ArrowDown}");
  dialog.getByText("Searching all of Jira");
  await dialog.findByText("1 more in all of Jira");
  expect(dialog.getByRole("option", { selected: true }).textContent).toContain("DEMO-3");
  dialog.getByText("More from Jira");

  await user.keyboard("{ArrowDown}{Enter}");
  await screen.findByRole("article", { name: "DEMO-70" });
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("keeps the chosen result when a sync puts another one above it", async () => {
  const user = await renderApp();
  const dialog = await search(user, "kettle");
  await waitFor(() => expect(dialog.getAllByRole("option")).toHaveLength(2));

  backend.issues = [issue(8, "Fill the kettle", "toDo"), ...ISSUES];
  await finishSync({ changed: { issues: ["8"], lists: [] } });

  await dialog.findByText("Fill the kettle");
  expect(dialog.getByRole("option", { selected: true }).textContent).toContain("DEMO-2");
});

test("selects the first result of Jira, also when a sync comes before it", async () => {
  let answer = () => {};
  backend.jira = new Promise<Issue[]>((resolve) => {
    answer = () =>
      resolve([issue(70, "Return the mug", "toDo"), issue(71, "Wash the mug", "toDo")]);
  });
  const user = await renderApp();
  const dialog = await search(user, "mug");
  await dialog.findByText("No saved issue matches");
  await finishSync({ changed: { issues: ["1"] } });

  await act(async () => answer());
  await dialog.findByText("Return the mug");
  expect(dialog.getByRole("option", { selected: true }).textContent).toContain("DEMO-70");
});

test("opens a pasted link that only Jira knows", async () => {
  backend.jira = [issue(70, "Return the kettle", "toDo")];
  const user = await renderApp();

  await search(user, "https://example.atlassian.net/browse/DEMO-70");
  await user.keyboard("{Enter}");

  await screen.findByRole("article", { name: "DEMO-70" });
});

test.each([
  ["demo-2", "Open DEMO-2"],
  ["https://example.atlassian.net/browse/DEMO-2", "Open DEMO-2"],
  ["https://example.atlassian.net.example.com/browse/DEMO-2", "Open DEMO-2"],
  ["https://example.atlassian.net/issues/?filter=10001", "Search with JQL: filter = 10001"],
  [
    'https://example.atlassian.net/issues/?jql=text ~ "see https://pot.atlassian.net/browse/DEMO-2"',
    'Search with JQL: text ~ "see https://pot.atlassian.net/browse/DEMO-2"',
  ],
])("the search still opens %s here", async (text, name) => {
  const user = await renderApp();
  const dialog = await search(user, text);
  await dialog.findByRole("option", { name });
  expect(dialog.queryByText(/another Jira site/)).toBeNull();
});

test.each(["browse/DEMO-2", "issues/?jql=key%20=%20DEMO-2", "issues/?filter=10001"])(
  "the search opens %s of another site in the browser",
  async (path) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => void vi.useRealTimers());
    const asked = ["findInJira", "checkQuery", "openIssue"] as const;
    const requests = asked.map((name) => vi.spyOn(commands, name));
    const user = await renderApp();

    await user.keyboard("{Meta>}k{/Meta}");
    await user.click(screen.getByRole("combobox"));
    await user.paste(`https://pot.atlassian.net/${path}`);
    const dialog = within(screen.getByRole("dialog"));
    await dialog.findByText("This link leads to another Jira site, pot.atlassian.net.");
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(dialog.getAllByRole("option").map(({ textContent }) => textContent)).toEqual([
      "Open link in browser",
    ]);

    await user.keyboard("{Enter}");
    expect(backend.opened).toEqual([`https://pot.atlassian.net/${path}`]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("article")).toBeNull();
    for (const request of requests) expect(request).not.toHaveBeenCalled();
  },
);

test("says why a key cannot be opened", async () => {
  const user = await renderApp();

  const dialog = await search(user, "demo-404");
  await user.keyboard("{Enter}");

  await dialog.findByText("DEMO-404 does not exist, or you are not allowed to see it.");
});

test("still finds saved issues when Jira cannot be reached", async () => {
  backend.jira = new Error("Could not reach Jira.");
  const user = await renderApp();

  const dialog = await search(user, "kettle");

  await dialog.findByText("All of Jira is not available: Could not reach Jira.");
  expect(dialog.getAllByRole("option")).toHaveLength(2);
});

test("shows every shortcut with a question mark, but not while writing", async () => {
  const user = await renderApp();
  const footer = screen.getByRole("contentinfo");
  within(footer).getByText("⌘K");

  await user.keyboard("?");
  const dialog = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
  within(dialog).getByText("Change status");
  await user.keyboard("?");
  expect(screen.queryByRole("dialog")).toBeNull();

  await user.keyboard("f?");
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("leads from an empty list to the projects or the search", async () => {
  backend.issues = [];
  backend.projects = [project("1", "Kitchen", false)];
  const user = userEvent.setup();
  render(<App />);

  await user.click(
    await within(await screen.findByRole("main")).findByRole("button", { name: /Choose projects/ }),
  );
  await user.keyboard("kitch{Enter}{Meta>}p{/Meta}");
  await screen.findByText("New issues appear here by themselves.");
  expect(
    within(screen.getByRole("main")).queryByRole("button", { name: /Choose projects/ }),
  ).toBeNull();

  await user.keyboard("{Meta>}3{/Meta}");
  await screen.findByText("Every issue you open appears here.");
  await user.click(screen.getByRole("button", { name: /^Search ⌘K/ }));
  screen.getByRole("dialog", { name: "Search" });
});
