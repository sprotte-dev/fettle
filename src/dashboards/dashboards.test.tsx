// @vitest-environment jsdom
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import type { Dashboard, Issue, Source } from "../backend";
import { NO_FILTER } from "../shared/filter";
import { backend, finishSync, issue, ISSUES, renderApp, selected, useBackend } from "../testing";

useBackend();

const TEA = { ...issue(11, "Order tea", "toDo"), isMine: false };
const POT = { ...issue(12, "Warm the pot", "toDo"), isMine: false };
const KITCHEN: Source = { kind: "project", id: "1" };
const KETTLES: Source = { kind: "saved", id: 7 };

const dashboard = (...columns: Source[][]): Dashboard => ({
  id: "1",
  name: "Today",
  columns: columns.map((sources) => sources.map((source) => ({ source, rows: 5 }))),
});

beforeEach(() => {
  backend.issues = [...ISSUES, TEA, POT];
  backend.lists = { "project:1": ["11", "12"] };
  backend.projects = [
    { id: "1", key: "KITCHEN", name: "Kitchen", isChosen: true, boards: [], releases: [] },
  ];
  backend.savedFilters = [
    {
      id: 7,
      name: "Kettles",
      view: {
        list: { kind: "mine" },
        filter: { ...NO_FILTER, text: "kettle" },
        arrangement: { sort: "key", group: "none" },
        names: {},
      },
    },
  ];
  backend.dashboards = [dashboard([{ kind: "mine" }, KETTLES], [KITCHEN])];
});

const sidebar = () => screen.getByRole("navigation", { name: "Lists" });
/** The sidebar has a section with the name of every project as well. */
const tile = (name: string) => within(screen.getByRole("main")).getByRole("region", { name });
const names = () =>
  [...document.querySelectorAll(".dashboard-column")].map((column) =>
    [...column.querySelectorAll("h2")].map((title) => title.textContent),
  );
const rows = (name: string) =>
  within(tile(name))
    .queryAllByRole("option")
    .map((row) => row.querySelector(".key")!.textContent);
const focused = () => document.activeElement!.getAttribute("aria-label");
const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key, shiftKey: true });

async function openToday() {
  const user = await renderApp();
  await user.click(await within(sidebar()).findByRole("button", { name: "Today" }));
  await waitFor(() => expect(rows("Kitchen")).toHaveLength(2));
  return user;
}

test("shows several lists, each in its own order, and keeps all of them up to date", async () => {
  await openToday();
  expect(names()).toEqual([["My issues", "Kettles"], ["Kitchen"]]);
  const kettles = (backend.issues as Issue[]).filter(({ summary }) => /kettle/i.test(summary));
  expect(rows("Kettles")).toEqual(kettles.map(({ key }) => key).sort());
  within(tile("Kettles")).getByText("Filter on My issues");
  expect(backend.visible).toEqual(["mine", "project:1"]);

  backend.lists = { "project:1": ["11"] };
  await finishSync({ changed: { lists: [{ kind: "project", id: "1" }] } });
  await waitFor(() => expect(rows("Kitchen")).toEqual(["DEMO-11"]));
});

test("shows as many issues as chosen and leads to the whole list", async () => {
  const many = Array.from({ length: 8 }, (_, index) => ({ ...TEA, id: `${50 + index}` }));
  backend.issues = [...ISSUES, ...many];
  backend.lists = { "project:1": many.map(({ id }) => id) };
  const user = await renderApp();
  await user.click(await within(sidebar()).findByRole("button", { name: "Today" }));
  await waitFor(() => expect(rows("Kitchen")).toHaveLength(5));

  await user.click(within(tile("Kitchen")).getByRole("button", { name: "Options of Kitchen" }));
  await user.click(screen.getByRole("menuitem", { name: "Show 10 issues" }));
  await waitFor(() => expect(rows("Kitchen")).toHaveLength(8));
  expect(backend.dashboards![0].columns[1][0].rows).toBe(10);

  await user.click(within(tile("Kettles")).getByRole("button", { name: "Kettles" }));
  await screen.findByRole("heading", { name: "Kettles", level: 1 });
  expect(backend.visible).toEqual(["mine"]);
});

test("the arrow keys go from list to list and an open issue follows", async () => {
  const user = await openToday();
  const mine = rows("My issues");
  expect(selected()).toContain(mine[0]);
  for (const _ of mine) await user.keyboard("j");
  expect(selected()).toContain(rows("Kettles")[0]);
  expect(document.activeElement!.getAttribute("aria-label")).toBe("Kettles");
  await user.keyboard("k");
  expect(selected()).toContain(mine.at(-1)!);

  await user.keyboard("{ArrowRight}");
  expect(selected()).toContain("Order tea");
  await user.keyboard("{Enter}");
  await screen.findByText("Description 11");
  await user.keyboard("{Escape}");
  await user.click(within(tile("Kitchen")).getByText("Order tea"));
  await user.keyboard("j");
  await screen.findByText("Description 12");
  expect(selected()).toContain("Warm the pot");
});

test("moves, renames and removes a list with the keyboard", async () => {
  const user = await openToday();
  press("ArrowDown");
  await waitFor(() => expect(names()).toEqual([["Kettles", "My issues"], ["Kitchen"]]));
  expect(focused()).toBe("My issues");
  // Before the first move is saved.
  press("ArrowRight");
  press("ArrowUp");
  await waitFor(() => expect(names()).toEqual([["Kettles"], ["My issues", "Kitchen"]]));
  // Another column has another element for it.
  expect(focused()).toBe("My issues");
  press("ArrowUp");
  press("ArrowRight");

  await user.keyboard("m");
  const items = screen.getAllByRole("menuitem").map((item) => item.textContent);
  expect(items.filter((name) => name.startsWith("Move"))).toEqual(["Move down ⇧↓", "Move left ⇧←"]);
  await user.click(screen.getByRole("menuitem", { name: "Rename" }));
  await user.keyboard("Mine{Enter}");
  await waitFor(() => expect(names()[1]).toEqual(["Mine", "Kitchen"]));
  within(tile("Mine")).getByText("My issues");

  await user.keyboard("m");
  await user.click(screen.getByRole("menuitem", { name: "Remove from dashboard" }));
  await waitFor(() => expect(names()).toEqual([["Kettles"], ["Kitchen"]]));
  expect(backend.dashboards).toEqual([dashboard([KETTLES], [KITCHEN])]);
  // The one that takes its place is next, not the first one.
  expect(focused()).toBe("Kitchen");
  expect(selected()).toContain("Order tea");
});

test("goes on with the list above when the last one is unticked", async () => {
  backend.dashboards = [dashboard([{ kind: "mine" }], [KITCHEN, KETTLES])];
  const user = await openToday();
  await user.keyboard("{ArrowRight}");
  expect(focused()).toBe("Kettles");
  await user.keyboard("{Shift>}d{/Shift}");
  await user.keyboard("kettles{Enter}");
  await waitFor(() => expect(names()).toEqual([["My issues"], ["Kitchen"]]));
  fireEvent(screen.getByRole("dialog"), new Event("cancel"));
  await waitFor(() => expect(focused()).toBe("Kitchen"));
});

test("an open issue that is followed into another list takes the focus along", async () => {
  const user = await openToday();
  await user.click(within(tile("Kettles")).getAllByRole("option")[0]);
  await user.keyboard("k");
  expect(selected()).toContain(rows("My issues").at(-1)!);
  // It would select the other list again when the window gets the focus back.
  expect(tile("Kettles").contains(document.activeElement)).toBe(false);
});

test("shows a board in its own order, begun issues first", async () => {
  const cards = [
    { ...issue(21, "Later", "toDo"), updated: "2026-12-09T10:00:00Z" },
    { ...issue(22, "Begun", "inProgress"), updated: "2026-12-01T10:00:00Z" },
    { ...issue(23, "Begun after it", "inProgress"), updated: "2026-12-05T10:00:00Z" },
    { ...issue(24, "Finished", "done"), updated: "2026-12-08T10:00:00Z" },
  ];
  backend.issues = [...ISSUES, TEA, POT, ...cards];
  backend.lists = { "project:1": ["11", "12"], "board:5": ["24", "21", "22", "23"] };
  backend.projects[0].boards = [
    {
      id: "5",
      name: "Service",
      projectId: "1",
      kind: "kanban",
      columns: null,
      sprints: [],
      swimlanes: null,
    },
  ];
  backend.dashboards = [dashboard([{ kind: "board", id: "5" }], [KITCHEN])];
  await openToday();
  await waitFor(() =>
    expect(rows("Service")).toEqual(["DEMO-22", "DEMO-23", "DEMO-21", "DEMO-24"]),
  );
});

test("drags a list by its header without opening it", async () => {
  Element.prototype.setPointerCapture = () => {};
  await openToday();
  // jsdom has no layout, so every gap says where it is.
  for (const gap of document.querySelectorAll<HTMLElement>("[data-gap]")) {
    const [column, index] = gap.dataset.gap!.split("/").map(Number);
    gap.getBoundingClientRect = () => new DOMRect(column * 400, index * 100, 390, 12);
  }
  const header = within(tile("My issues")).getByRole("button", { name: "My issues" });
  fireEvent.pointerDown(header, { button: 0, clientX: 10, clientY: 10 });
  fireEvent.pointerMove(header, { buttons: 1, clientX: 500, clientY: 90 });
  expect(document.querySelector("[data-over]")!.getAttribute("data-gap")).toBe("1/1");
  fireEvent.pointerUp(window, { clientX: 500, clientY: 90 });
  fireEvent.click(header);
  await waitFor(() => expect(names()).toEqual([["Kettles"], ["Kitchen", "My issues"]]));
  screen.getByRole("heading", { name: "Today", level: 1 });
});

test("creates a dashboard and adds lists to it", async () => {
  backend.dashboards = null;
  const user = await renderApp();
  await user.click(within(sidebar()).getByRole("button", { name: "New dashboard" }));
  await user.keyboard("Morning{Enter}");
  await user.click(await screen.findByRole("button", { name: /^Add to dashboard .+/ }));
  await user.keyboard("kitch{Enter}");
  await waitFor(() => expect(names()).toEqual([["Kitchen"], []]));
  await user.clear(screen.getByRole("combobox"));
  await user.keyboard("kettles{Enter}");
  await waitFor(() => expect(names()).toEqual([["Kitchen"], ["Kettles"]]));
  fireEvent(screen.getByRole("dialog"), new Event("cancel"));

  // From a list, and once more to take it away again.
  await user.keyboard("{Meta>}1{/Meta}");
  await screen.findByRole("heading", { name: "My issues", level: 1 });
  await user.keyboard("{Shift>}d{/Shift}");
  await user.click(await screen.findByRole("option", { name: "Morning" }));
  await screen.findByText("Added to Morning");
  const sources = () => backend.dashboards![0].columns.flat().map(({ source }) => source);
  expect(sources()).toContainEqual({ kind: "mine" });
  await user.keyboard("{Shift>}d{/Shift}");
  await user.click(await screen.findByRole("option", { name: /Morning/ }));
  await waitFor(() => expect(sources()).toEqual([KITCHEN, KETTLES]));
});

test("adds a list to the first dashboard and says that a filter is not part of it", async () => {
  backend.dashboards = null;
  const user = await renderApp();
  await user.keyboard("fkettle{Enter}{Shift>}d{/Shift}");
  await screen.findByText(
    "Without your unsaved changes. To add them as well, save the filter first.",
  );
  await user.keyboard("{Enter}");
  await user.type(await screen.findByLabelText("Name"), "Morning{Enter}");
  await screen.findByRole("heading", { name: "Morning", level: 1 });
  await waitFor(() => expect(names()).toEqual([["My issues"], []]));
});

test("starts with the chosen dashboard until it is deleted", async () => {
  localStorage.setItem("me example.atlassian.net start", "1");
  const user = await renderApp();
  screen.getByRole("heading", { name: "Today", level: 1 });

  fireEvent.contextMenu(within(sidebar()).getByRole("button", { name: "Today" }));
  await user.click(screen.getByRole("menuitem", { name: "Delete" }));
  await user.click(screen.getByRole("button", { name: "Delete" }));
  await screen.findByRole("heading", { name: "My issues", level: 1 });
  expect(backend.dashboards).toEqual([]);
  expect(localStorage.getItem("me example.atlassian.net start")).toBe("");
});

test("chooses the start page", async () => {
  const user = await openToday();
  await user.click(screen.getByRole("button", { name: "Dashboard options" }));
  await user.click(screen.getByRole("menuitem", { name: "Start with this dashboard" }));
  await screen.findByText("Fettle now starts with Today");
  expect(localStorage.getItem("me example.atlassian.net start")).toBe("1");
  await user.click(screen.getByRole("button", { name: "Dashboard options" }));
  await user.click(screen.getByRole("menuitem", { name: "Start with My issues again" }));
  expect(localStorage.getItem("me example.atlassian.net start")).toBe("");
});

test("keeps the place of a removed project and forgets a deleted filter", async () => {
  backend.projects[0].isChosen = false;
  const user = await renderApp();
  await user.click(await within(sidebar()).findByRole("button", { name: "Today" }));
  await screen.findByText(/Not in your sidebar any more/);
  expect(names()).toEqual([["My issues", "Kettles"], ["Kitchen"]]);
  expect(backend.visible).toEqual(["mine"]);

  fireEvent.contextMenu(within(sidebar()).getByRole("button", { name: "Kettles" }));
  await user.click(screen.getByRole("menuitem", { name: "Delete" }));
  await user.click(screen.getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(names()).toEqual([["My issues"], ["Kitchen"]]));
  expect(backend.dashboards).toEqual([dashboard([{ kind: "mine" }], [KITCHEN])]);
});

test("says why a list has no issues", async () => {
  const never = { synced: null, isLoading: false, error: null, isShortened: false };
  backend.dashboards = [dashboard([{ kind: "mine" }, KETTLES], [{ kind: "sprint" }, KITCHEN])];
  backend.savedFilters[0].view.filter = { ...NO_FILTER, text: "nothing like this" };
  backend.states = { sprint: never, "project:1": { ...never, error: "Jira said no" } };
  backend.lists = {};
  backend.status = { lastSync: null, error: "There is no connection" };
  const user = await renderApp();
  await user.click(await within(sidebar()).findByRole("button", { name: "Today" }));
  await within(tile("Current sprint")).findByText("There is no connection");
  within(tile("Kitchen")).getByText("Jira said no");
  backend.states = {};
  backend.status = { lastSync: "2026-12-01T10:00:00Z", error: null };
  const lists = [{ kind: "sprint" as const }, { kind: "mine" as const }];
  await finishSync({ changed: { lists } });
  await within(tile("Current sprint")).findByText("No current sprint");
  within(tile("Kettles")).getByText("No issue matches the filter");
});

test("says when a change cannot be saved and saves the next one", async () => {
  await openToday();
  backend.onSave = () => {
    throw "The disk is full";
  };
  press("ArrowDown");
  await screen.findByText("The dashboards could not be saved: The disk is full");
  backend.onSave = () => undefined;
  press("ArrowRight");
  await waitFor(() =>
    expect(backend.dashboards).toEqual([dashboard([KETTLES], [KITCHEN, { kind: "mine" }])]),
  );
});

test("tries again to save what has failed, before the user leaves", async () => {
  const user = await openToday();
  backend.onSave = () => {
    throw "The disk is full";
  };
  press("ArrowRight");
  await screen.findByText("The dashboards could not be saved: The disk is full");

  await user.click(within(sidebar()).getByRole("button", { name: "Settings" }));
  await user.click(screen.getByRole("button", { name: "Log out" }));
  const dialog = await screen.findByRole("dialog", { name: "Log out?" });
  await user.click(within(dialog).getByRole("button", { name: "Log out" }));
  await within(dialog).findByText("The dashboards could not be saved: The disk is full");
  expect(backend.session.account).not.toBeNull();

  backend.onSave = () => undefined;
  fireEvent.blur(window);
  await waitFor(() =>
    expect(backend.dashboards).toEqual([dashboard([KETTLES], [{ kind: "mine" }, KITCHEN])]),
  );
});

test("says why a dashboard cannot be created", async () => {
  backend.dashboardsError = "The disk is broken";
  const user = await renderApp();
  await user.click(within(sidebar()).getByRole("button", { name: "New dashboard" }));
  await screen.findByText("The dashboards could not be loaded: The disk is broken");
});
