// @vitest-environment jsdom
import { emit } from "@tauri-apps/api/event";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import { App } from "./App";
import type { Issue, SyncEvent, SyncStatus } from "./backend";

function issue(id: number, summary: string, statusCategory: Issue["statusCategory"]): Issue {
  return {
    id: String(id),
    key: `DEMO-${id}`,
    summary,
    status: statusCategory,
    statusCategory,
    priority: "High",
    assignee: "Sam Potter",
    updated: "2026-12-01T10:00:00Z",
    isMine: true,
    inSprint: false,
  };
}

const ISSUES = [
  issue(1, "Order more tea", "done"),
  issue(2, "Kettle does not whistle", "inProgress"),
  issue(3, "Descale the kettle", "toDo"),
  issue(4, "Label the tea tins", "inProgress"),
];

let saved: Issue[] | Error;
let status: SyncStatus;

beforeAll(() => {
  // jsdom has no layout and no dialogs.
  Object.defineProperty(Element.prototype, "clientHeight", { value: 600 });
  Object.defineProperty(Element.prototype, "clientWidth", { value: 800 });
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});

beforeEach(() => {
  saved = ISSUES;
  status = { lastSync: "2026-12-01T10:00:00Z", error: null };
  mockIPC((command, payload) => {
    if (command === "sync_status") return status;
    if (saved instanceof Error) throw saved.message;
    const { id, query } = (payload ?? {}) as { id?: string; query?: string };
    switch (command) {
      case "list_issues":
        return saved;
      case "read_issue":
        return {
          ...saved.find((issue) => issue.id === id),
          description: {
            type: "doc",
            content: [
              { type: "paragraph", content: [{ type: "text", text: `Description ${id}` }] },
            ],
          },
        };
      case "search_issues":
        if (query === "broken") throw "The disk is full";
        if (query === "tea tins") return new Promise(() => {});
        return saved.filter((issue) => issue.summary.toLowerCase().includes(query!));
    }
  }, { shouldMockEvents: true });
});

afterEach(async () => {
  cleanup();
  // Lets the app stop listening for events before the backend is gone.
  await new Promise((resolve) => setTimeout(resolve));
  clearMocks();
});

const finishSync = (event: Partial<SyncEvent>) =>
  act(() => emit("sync", { status, changed: false, ...event }));

async function openOnlyResult(user: UserEvent, query: string) {
  await user.keyboard("{Meta>}k{/Meta}");
  await user.type(screen.getByRole("combobox"), query);
  const dialog = screen.getByRole("dialog");
  await waitFor(() => expect(within(dialog).getAllByRole("option")).toHaveLength(1));
  await user.keyboard("{Enter}");
}

const selected = () => screen.getByRole("option", { selected: true }).textContent;

async function renderApp() {
  const user = userEvent.setup();
  render(<App />);
  await screen.findAllByRole("option");
  return user;
}

test("groups issues by status with work in progress first", async () => {
  await renderApp();

  const rows = screen.getAllByRole("option").map((row) => row.textContent);
  expect(rows.map((row) => row?.match(/DEMO-\d/)?.[0])).toEqual([
    "DEMO-2",
    "DEMO-4",
    "DEMO-3",
    "DEMO-1",
  ]);
  expect(screen.getByText("In progress").textContent).toBe("In progress 2");
});

test("moves through the list by keyboard and stops at both ends", async () => {
  const user = await renderApp();
  expect(selected()).toContain("DEMO-2");

  await user.keyboard("{ArrowDown}j");
  expect(selected()).toContain("DEMO-3");
  await user.keyboard("{End}{ArrowDown}");
  expect(selected()).toContain("DEMO-1");
  await user.keyboard("{Home}k");
  expect(selected()).toContain("DEMO-2");
});

test("opens an issue, switches to the next one and returns to it in the list", async () => {
  const user = await renderApp();

  await user.keyboard("{Enter}");
  expect(screen.getByRole("heading", { name: "Kettle does not whistle" })).toBeTruthy();
  await screen.findByText("Description 2");

  await user.keyboard("j");
  expect(screen.getByRole("heading", { name: "Label the tea tins" })).toBeTruthy();
  await screen.findByText("Description 4");

  await user.keyboard("{Escape}");
  expect(screen.queryByRole("article")).toBeNull();
  expect(selected()).toContain("DEMO-4");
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

  await screen.findByText("No issue matches");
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

  saved = ISSUES.slice(0, 1);
  fireEvent.focus(window);

  await waitFor(() => expect(within(dialog).getAllByRole("option")).toHaveLength(1));
});

test("opens a found issue that the list does not have yet", async () => {
  const user = await renderApp();
  saved = [...ISSUES, issue(99, "Polish the spoons", "toDo")];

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

test("shows changes from a sync without losing the place in the list", async () => {
  const user = await renderApp();
  expect(selected()).toContain("DEMO-2");

  saved = [issue(5, "Boil the water", "inProgress"), ...ISSUES];
  await finishSync({ changed: true });

  await screen.findByText("Boil the water");
  expect(selected()).toContain("DEMO-2");
  await user.keyboard("k");
  expect(selected()).toContain("DEMO-5");
});

test("shows when the last sync was and why the latest one failed", async () => {
  await renderApp();
  await screen.findByText("Synced 1 Dec");

  const error = "Could not reach Jira.";
  await finishSync({ status: { ...status, error } });

  await screen.findByText("Could not reach Jira. Synced 1 Dec");
});

test("switches to the current sprint and back, keeping each selection", async () => {
  const sprint = [
    { ...issue(6, "Fix the spout", "toDo"), isMine: false, inSprint: true, assignee: null },
    { ...issue(7, "Warm the pot", "toDo"), isMine: false, inSprint: true, assignee: "Alex Mug" },
  ];
  saved = [...ISSUES, ...sprint];
  const user = await renderApp();
  expect(screen.getAllByRole("option")).toHaveLength(4);
  await user.keyboard("j");

  await user.keyboard("{Meta>}2{/Meta}j");
  expect(screen.getAllByRole("option")).toHaveLength(2);
  expect(selected()).toContain("Alex Mug");
  await user.keyboard("{Meta>}1{/Meta}");
  expect(selected()).toContain("DEMO-4");
  await user.keyboard("{Meta>}2{/Meta}");
  expect(selected()).toContain("DEMO-7");
});

test("opens a found issue from the other list", async () => {
  saved = [...ISSUES, { ...issue(6, "Fix the spout", "toDo"), isMine: false, inSprint: true }];
  const user = await renderApp();

  await openOnlyResult(user, "spout");

  await screen.findByRole("heading", { name: "Fix the spout" });
  expect(screen.getByRole("button", { name: /‹ Current sprint/ })).toBeTruthy();
});

test("explains why there are no issues", async () => {
  saved = [];
  status = { lastSync: null, error: null };
  const user = userEvent.setup();
  render(<App />);
  await screen.findByText("Loading your issues");

  status = { lastSync: null, error: "You are not logged in." };
  await finishSync({ status });
  await screen.findByRole("heading", { name: "No issues yet" });

  status = { lastSync: "2026-12-01T10:00:00Z", error: null };
  await finishSync({ status });
  await screen.findByText("Nothing assigned to you");
  await user.keyboard("{Meta>}2{/Meta}");
  await screen.findByText("No current sprint");
});

test("shows issues that the CLI fetched when the window gets focus", async () => {
  saved = [];
  render(<App />);
  await screen.findByText("Nothing assigned to you");

  saved = ISSUES;
  fireEvent.focus(window);

  expect(await screen.findAllByRole("option")).toHaveLength(4);
});

test("closes an open issue that is no longer saved", async () => {
  const user = await renderApp();
  await user.keyboard("{Enter}");

  saved = ISSUES.filter((issue) => issue.id !== "2");
  fireEvent.focus(window);

  await waitFor(() => expect(screen.queryByRole("article")).toBeNull());
  await user.keyboard("{ArrowDown}");
  expect(screen.queryByRole("article")).toBeNull();
});

test("leaves Enter to a focused button", async () => {
  const user = await renderApp();

  screen.getByRole("button", { name: /Search/ }).focus();
  await user.keyboard("{Enter}");

  expect(screen.getByRole("dialog")).toBeTruthy();
  expect(screen.queryByRole("article")).toBeNull();
});

test("shows why the issues could not be loaded", async () => {
  saved = new Error("The local database could not be used");
  render(<App />);

  await screen.findByText("The local database could not be used");
});
