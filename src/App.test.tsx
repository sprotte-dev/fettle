// @vitest-environment jsdom
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import { App } from "./App";
import type { Issue } from "./backend";

function issue(id: number, summary: string, statusCategory: Issue["statusCategory"]): Issue {
  return {
    id: String(id),
    key: `DEMO-${id}`,
    summary,
    status: statusCategory,
    statusCategory,
    priority: "High",
    updated: "2026-12-01T10:00:00Z",
  };
}

const ISSUES = [
  issue(1, "Order more tea", "done"),
  issue(2, "Kettle does not whistle", "inProgress"),
  issue(3, "Descale the kettle", "toDo"),
  issue(4, "Label the tea tins", "inProgress"),
];

let saved: Issue[] | Error;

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
  mockIPC((command, payload) => {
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
  });
});

afterEach(() => {
  cleanup();
  clearMocks();
});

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

  await user.keyboard("{Meta>}k{/Meta}");
  await user.type(screen.getByRole("combobox"), "spoons");
  const dialog = screen.getByRole("dialog");
  await waitFor(() => expect(within(dialog).getAllByRole("option")).toHaveLength(1));
  await user.keyboard("{Enter}");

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

test("explains how to load issues when none are saved, then shows them on return", async () => {
  saved = [];
  render(<App />);
  await screen.findByText("No issues saved");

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
